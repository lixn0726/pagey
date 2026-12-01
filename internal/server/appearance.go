package server

import (
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	maxBgImageBytes    = 20 << 20 // 20 MB
	maxFontCSSFamilies = 8
)

// FontFace describes a resolved local font file belonging to a macOS font family.
type FontFace struct {
	Weight int
	Italic bool
	Path   string
}

func fontFormatAndMIME(path string) (cssFormat string, mimeType string, ok bool) {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".otf":
		return "opentype", "font/otf", true
	case ".ttf":
		return "truetype", "font/ttf", true
	case ".ttc":
		return "truetype", "font/collection", true
	case ".woff2":
		return "woff2", "font/woff2", true
	case ".woff":
		return "woff", "font/woff", true
	default:
		return "", "", false
	}
}

func quoteCSSString(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`)
	return `"` + r.Replace(s) + `"`
}

// GET /api/fonts → {"fonts":[...]}
func (s *server) handleFontsList(w http.ResponseWriter, r *http.Request) {
	var fonts []string
	if s.hooks.ListSystemFonts != nil {
		fonts = s.hooks.ListSystemFonts()
	}
	if fonts == nil {
		fonts = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"fonts": fonts})
}

// GET /api/font-css?family=... → text/css @font-face rules for resolved local fonts
func (s *server) handleFontCSS(w http.ResponseWriter, r *http.Request) {
	seen := make(map[string]struct{}, maxFontCSSFamilies)
	var families []string
	for _, raw := range r.URL.Query()["family"] {
		family, ok := normalizeFontName(raw)
		if !ok || family == "" {
			continue
		}
		if _, dup := seen[family]; dup {
			continue
		}
		seen[family] = struct{}{}
		families = append(families, family)
		if len(families) >= maxFontCSSFamilies {
			break
		}
	}

	var buf strings.Builder
	if s.hooks.ResolveFontFaces != nil {
		for _, family := range families {
			faces := s.hooks.ResolveFontFaces(family)
			quotedFamily := quoteCSSString(family)
			escapedQuery := url.QueryEscape(family)
			for idx, face := range faces {
				cssFormat, _, ok := fontFormatAndMIME(face.Path)
				if !ok {
					continue
				}
				weightCSS := "100 900"
				if face.Weight > 0 {
					weightCSS = strconv.Itoa(face.Weight)
				}
				style := "normal"
				if face.Italic {
					style = "italic"
				}
				fmt.Fprintf(&buf,
					"@font-face {\n  font-family: %s;\n  src: url('font-file?family=%s&i=%d') format('%s');\n  font-weight: %s;\n  font-style: %s;\n  font-display: swap;\n}\n",
					quotedFamily, escapedQuery, idx, cssFormat, weightCSS, style,
				)
			}
		}
	}

	w.Header().Set("Content-Type", "text/css; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, buf.String())
}

// GET /api/font-file?family=...&i=<idx> → raw font bytes
func (s *server) handleFontFile(w http.ResponseWriter, r *http.Request) {
	family, ok := normalizeFontName(r.URL.Query().Get("family"))
	idx, err := strconv.Atoi(r.URL.Query().Get("i"))
	if !ok || family == "" || err != nil || idx < 0 || s.hooks.ResolveFontFaces == nil {
		http.NotFound(w, r)
		return
	}
	faces := s.hooks.ResolveFontFaces(family)
	if idx >= len(faces) {
		http.NotFound(w, r)
		return
	}
	fontPath := faces[idx].Path
	_, mimeType, ok := fontFormatAndMIME(fontPath)
	if !ok {
		http.NotFound(w, r)
		return
	}
	info, err := os.Stat(fontPath)
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("Cache-Control", "public, max-age=3600")
	http.ServeFile(w, r, fontPath)
}

// GET /api/bg-image → raw background image bytes
func (s *server) handleBgImageGet(w http.ResponseWriter, r *http.Request) {
	name := normalizeBgImageName(s.prefs.Get().BgImage)
	dir := s.prefs.Dir()
	if name == "" || dir == "" {
		http.NotFound(w, r)
		return
	}
	full := filepath.Join(dir, name)
	info, err := os.Stat(full)
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if ct := mime.TypeByExtension(filepath.Ext(name)); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	http.ServeFile(w, r, full)
}

// POST /api/bg-image?name=... (body = raw image bytes) → Prefs
func (s *server) handleBgImageUpload(w http.ResponseWriter, r *http.Request) {
	if s.rejectEmbed(w) {
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxBgImageBytes+1))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if len(raw) > maxBgImageBytes {
		writeErrMsg(w, http.StatusRequestEntityTooLarge, "图片不能超过 20 MB")
		return
	}
	updated, err := s.storeBgImageBytes(raw, r.URL.Query().Get("name"))
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// POST /api/bg-image-pick → {"prefs": Prefs} | {"cancelled": true}
func (s *server) handleBgImagePick(w http.ResponseWriter, r *http.Request) {
	if s.rejectEmbed(w) {
		return
	}
	if s.headless || s.hooks.OpenSingleImageDialog == nil {
		writeErrMsg(w, http.StatusBadRequest, "no window")
		return
	}
	path, err := s.hooks.OpenSingleImageDialog()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	if path == "" {
		writeJSON(w, http.StatusOK, map[string]any{"cancelled": true})
		return
	}
	info, err := os.Stat(path)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if info.IsDir() {
		writeErrMsg(w, http.StatusBadRequest, "path is a directory")
		return
	}
	if info.Size() > maxBgImageBytes {
		writeErrMsg(w, http.StatusBadRequest, "图片不能超过 20 MB")
		return
	}
	f, err := os.Open(path)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxBgImageBytes+1))
	_ = f.Close()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	if len(raw) > maxBgImageBytes {
		writeErrMsg(w, http.StatusBadRequest, "图片不能超过 20 MB")
		return
	}
	updated, err := s.storeBgImageBytes(raw, filepath.Base(path))
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"prefs": updated})
}

// DELETE /api/bg-image → Prefs
func (s *server) handleBgImageDelete(w http.ResponseWriter, r *http.Request) {
	if s.rejectEmbed(w) {
		return
	}
	if dir := s.prefs.Dir(); dir != "" {
		removeOtherBgImages(dir, "")
	}
	empty := ""
	updated := s.prefs.UpdatePatch(PrefsPatch{BgImage: &empty})
	writeJSON(w, http.StatusOK, updated)
}

func (s *server) storeBgImageBytes(raw []byte, origName string) (Prefs, error) {
	if len(raw) == 0 {
		return Prefs{}, badRequestError{errors.New("empty image upload")}
	}
	if len(raw) > maxBgImageBytes {
		return Prefs{}, badRequestError{errors.New("图片不能超过 20 MB")}
	}
	dir := s.prefs.Dir()
	if dir == "" {
		return Prefs{}, errors.New("prefs directory unavailable")
	}
	data, ext, err := s.detectOrConvertBgImage(raw, origName)
	if err != nil {
		return Prefs{}, err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Prefs{}, err
	}
	oldName := s.prefs.Get().BgImage
	filename := nextBgImageFilename(dir, oldName, ext)
	if err := writeFileAtomically(dir, filename, data); err != nil {
		return Prefs{}, err
	}
	removeOtherBgImages(dir, filename)
	return s.prefs.UpdatePatch(PrefsPatch{BgImage: &filename}), nil
}

func (s *server) detectOrConvertBgImage(raw []byte, origName string) ([]byte, string, error) {
	if ext, ok := detectImageExt(raw); ok {
		return raw, ext, nil
	}
	origExt := strings.ToLower(filepath.Ext(origName))
	switch origExt {
	case ".heic", ".heif", ".tif", ".tiff":
		if s.hooks.ConvertImageToPNG != nil {
			tmp, err := os.CreateTemp("", "goffice-bg-convert-*"+origExt)
			if err != nil {
				return nil, "", err
			}
			tmpPath := tmp.Name()
			defer os.Remove(tmpPath)
			if _, err := tmp.Write(raw); err != nil {
				_ = tmp.Close()
				return nil, "", err
			}
			if err := tmp.Close(); err != nil {
				return nil, "", err
			}
			converted, err := s.hooks.ConvertImageToPNG(tmpPath)
			if err != nil {
				return nil, "", badRequestError{err}
			}
			if len(converted) > maxBgImageBytes {
				return nil, "", badRequestError{errors.New("图片不能超过 20 MB")}
			}
			if ext, ok := detectImageExt(converted); ok {
				return converted, ext, nil
			}
		}
	}
	return nil, "", badRequestError{errors.New("不支持的图片格式")}
}

func nextBgImageFilename(dir, oldName, ext string) string {
	ts := time.Now().UnixMilli()
	for {
		candidate := fmt.Sprintf("bg-image-%d.%s", ts, ext)
		if candidate != oldName {
			if _, err := os.Stat(filepath.Join(dir, candidate)); os.IsNotExist(err) {
				return candidate
			}
		}
		ts++
	}
}

func writeFileAtomically(dir, filename string, data []byte) error {
	tmp, err := os.CreateTemp(dir, ".bg-image-tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, filepath.Join(dir, filename)); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func removeOtherBgImages(dir, keepName string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, "bg-image-") && name != keepName {
			_ = os.Remove(filepath.Join(dir, name))
		}
	}
}
