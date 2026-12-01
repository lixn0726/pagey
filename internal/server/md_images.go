package server

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	maxImageUploadBytes = 32 << 20 // 32 MB
	mdImageStageSubdir  = "goffice-md-images"
)

var allowedServeImageExt = map[string]bool{
	".png":  true,
	".jpg":  true,
	".jpeg": true,
	".gif":  true,
	".webp": true,
	".bmp":  true,
	".avif": true,
	".ico":  true,
}

type badRequestError struct {
	err error
}

func (e badRequestError) Error() string { return e.err.Error() }
func (e badRequestError) Unwrap() error { return e.err }

func writeStoreErr(w http.ResponseWriter, err error) {
	var bre badRequestError
	if errors.As(err, &bre) {
		writeErr(w, http.StatusBadRequest, bre.err)
		return
	}
	writeErr(w, http.StatusInternalServerError, err)
}

// mdImageStageDir returns the canonical staging directory for unsaved Markdown
// images, resolving symlinks on os.TempDir() when possible (e.g. macOS /var → /private/var).
func mdImageStageDir() string {
	tmp := os.TempDir()
	if resolved, err := filepath.EvalSymlinks(tmp); err == nil && resolved != "" {
		tmp = resolved
	}
	return filepath.Join(filepath.Clean(tmp), mdImageStageSubdir)
}

func mdImageStagePrefixes() []string {
	candidates := []string{
		mdImageStageDir(),
		filepath.Join(filepath.Clean(os.TempDir()), mdImageStageSubdir),
	}
	seen := make(map[string]bool, len(candidates))
	var out []string
	for _, dir := range candidates {
		if dir == "" {
			continue
		}
		prefix := dir + string(filepath.Separator)
		if !seen[prefix] {
			seen[prefix] = true
			out = append(out, prefix)
		}
	}
	return out
}

// detectImageExt inspects leading magic bytes and returns the normalized
// extension (without leading dot) and whether the bytes are a supported image.
func detectImageExt(data []byte) (string, bool) {
	switch {
	case len(data) >= 8 && bytes.Equal(data[:8], []byte("\x89PNG\r\n\x1a\n")):
		return "png", true
	case len(data) >= 3 && data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff:
		return "jpg", true
	case len(data) >= 6 && (bytes.Equal(data[:6], []byte("GIF87a")) || bytes.Equal(data[:6], []byte("GIF89a"))):
		return "gif", true
	case len(data) >= 12 && bytes.Equal(data[:4], []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WEBP")):
		return "webp", true
	case len(data) >= 2 && data[0] == 'B' && data[1] == 'M':
		return "bmp", true
	case len(data) >= 12 && (bytes.Equal(data[4:12], []byte("ftypavif")) || bytes.Equal(data[4:12], []byte("ftypavis"))):
		return "avif", true
	default:
		return "", false
	}
}

func sanitizeImageStem(origName string) string {
	base := strings.TrimSpace(origName)
	if idx := strings.LastIndexAny(base, `/\`); idx >= 0 {
		base = base[idx+1:]
	}
	if ext := filepath.Ext(base); ext != "" {
		base = strings.TrimSuffix(base, ext)
	}
	var b strings.Builder
	b.Grow(len(base))
	for _, r := range base {
		switch {
		case r < 0x20 || r == 0x7f:
			// Strip ASCII control characters including \r, \n, \t, \x00.
		case strings.ContainsRune(`/\:*?"<>|`, r):
			b.WriteByte('-')
		default:
			b.WriteRune(r)
		}
	}
	stem := strings.Trim(b.String(), " .")
	if stem == "" || stem == "." || stem == ".." {
		return ""
	}
	return stem
}

func isGenericImageStem(stem string) bool {
	switch strings.ToLower(stem) {
	case "", "image", "blob", "clipboard", "paste", "untitled":
		return true
	default:
		return false
	}
}

func generatedImageStem() string {
	var buf [2]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "image-" + time.Now().Format("20060102-150405") + "-0000"
	}
	return "image-" + time.Now().Format("20060102-150405") + "-" + hex.EncodeToString(buf[:])
}

func allocateImageStemAndAlt(origName string) (stem, alt string) {
	cleanStem := sanitizeImageStem(origName)
	if isGenericImageStem(cleanStem) {
		return generatedImageStem(), "image"
	}
	return cleanStem, cleanStem
}

func writeUniqueImageFile(targetDir, stem, ext string, data []byte) (string, error) {
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return "", err
	}
	for i := 1; ; i++ {
		name := stem + "." + ext
		if i > 1 {
			name = fmt.Sprintf("%s-%d.%s", stem, i, ext)
		}
		dst := filepath.Join(targetDir, name)
		f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if err != nil {
			if os.IsExist(err) {
				continue
			}
			return "", err
		}
		_, writeErr := f.Write(data)
		closeErr := f.Close()
		if writeErr != nil {
			_ = os.Remove(dst)
			return "", writeErr
		}
		if closeErr != nil {
			_ = os.Remove(dst)
			return "", closeErr
		}
		return name, nil
	}
}

func storeMdImage(docPath, origName, hintExt string, data []byte) (mdSrc, alt string, err error) {
	if len(data) == 0 {
		return "", "", badRequestError{err: errors.New("empty image upload")}
	}
	if len(data) > maxImageUploadBytes {
		return "", "", badRequestError{err: errors.New("image exceeds 32MB limit")}
	}
	ext, ok := detectImageExt(data)
	if !ok {
		return "", "", badRequestError{err: errors.New("unsupported or invalid image data")}
	}
	_ = hintExt

	stem, alt := allocateImageStemAndAlt(origName)
	if docPath == "" {
		stageDir := mdImageStageDir()
		finalName, err := writeUniqueImageFile(stageDir, stem, ext, data)
		if err != nil {
			return "", "", err
		}
		return filepath.Join(stageDir, finalName), alt, nil
	}
	if !filepath.IsAbs(docPath) {
		return "", "", badRequestError{err: errors.New("doc path must be absolute")}
	}
	assetsDir := filepath.Join(filepath.Dir(docPath), "assets")
	finalName, err := writeUniqueImageFile(assetsDir, stem, ext, data)
	if err != nil {
		return "", "", err
	}
	return "assets/" + finalName, alt, nil
}

// GET /api/md-image?src=...&doc=...
func (s *server) handleMdImageGet(w http.ResponseWriter, r *http.Request) {
	src := strings.TrimSpace(r.URL.Query().Get("src"))
	doc := strings.TrimSpace(r.URL.Query().Get("doc"))

	src = strings.TrimPrefix(src, "<")
	src = strings.TrimSuffix(src, ">")
	src = strings.TrimSpace(src)
	if src == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing src query param")
		return
	}

	lower := strings.ToLower(src)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") || strings.HasPrefix(lower, "data:") {
		writeErrMsg(w, http.StatusBadRequest, "remote or data URI not supported")
		return
	}

	decodedSrc := src
	if unescaped, err := url.PathUnescape(src); err == nil {
		decodedSrc = unescaped
	}

	var targetPath string
	if filepath.IsAbs(decodedSrc) {
		targetPath = filepath.Clean(decodedSrc)
	} else {
		if doc == "" || !filepath.IsAbs(doc) {
			writeErrMsg(w, http.StatusBadRequest, "doc path must be absolute for relative image src")
			return
		}
		targetPath = filepath.Clean(filepath.Join(filepath.Dir(doc), filepath.FromSlash(decodedSrc)))
	}

	ext := strings.ToLower(filepath.Ext(targetPath))
	if !allowedServeImageExt[ext] {
		writeErrMsg(w, http.StatusForbidden, "image extension not allowed")
		return
	}

	if !isStagedMdImagePath(targetPath) {
		if !s.checkPath(w, targetPath, false) {
			return
		}
	}

	info, err := os.Stat(targetPath)
	if err != nil || info.IsDir() {
		writeErrMsg(w, http.StatusNotFound, "image not found")
		return
	}

	f, err := os.Open(targetPath)
	if err != nil {
		writeErrMsg(w, http.StatusNotFound, "image not found")
		return
	}
	defer f.Close()

	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func isStagedMdImagePath(targetPath string) bool {
	for _, prefix := range mdImageStagePrefixes() {
		if strings.HasPrefix(targetPath, prefix) {
			return true
		}
	}
	return false
}

// POST /api/md-image?doc=...&name=... (body = raw image bytes) → {"src","alt"}
func (s *server) handleMdImageUpload(w http.ResponseWriter, r *http.Request) {
	docPath := strings.TrimSpace(r.URL.Query().Get("doc"))
	name := r.URL.Query().Get("name")
	if docPath != "" {
		if !filepath.IsAbs(docPath) {
			writeErrMsg(w, http.StatusBadRequest, "doc path must be absolute")
			return
		}
		if !s.checkPath(w, docPath, true) {
			return
		}
	}

	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxImageUploadBytes+1))
	if err != nil {
		writeBodyReadErr(w, err, "image exceeds 32MB limit")
		return
	}
	if len(data) > maxImageUploadBytes {
		writeErrMsg(w, http.StatusRequestEntityTooLarge, "image exceeds 32MB limit")
		return
	}

	mdSrc, alt, err := storeMdImage(docPath, name, "", data)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"src": mdSrc, "alt": alt})
}

func decodeOptionalDocJSON(r *http.Request) (string, error) {
	var body struct {
		Doc string `json:"doc"`
	}
	if r.Body == nil {
		return "", nil
	}
	err := json.NewDecoder(r.Body).Decode(&body)
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	return strings.TrimSpace(body.Doc), nil
}

// POST /api/md-paste {"doc"} → {"kind":"image","images":[{"src","alt"}],"src","alt"} | {"kind":"text","text"}
func (s *server) handleMdPaste(w http.ResponseWriter, r *http.Request) {
	docPath, err := decodeOptionalDocJSON(r)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if docPath != "" {
		if !filepath.IsAbs(docPath) {
			writeErrMsg(w, http.StatusBadRequest, "doc path must be absolute")
			return
		}
		if !s.checkPath(w, docPath, true) {
			return
		}
	}

	if s.hooks.ReadClipboardImagePaths != nil {
		paths, err := s.hooks.ReadClipboardImagePaths()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err)
			return
		}
		if len(paths) > 0 {
			images, status, err := s.storeImagePaths(docPath, paths)
			if err != nil {
				writeErr(w, status, err)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"kind":   "image",
				"images": images,
				"src":    images[0]["src"],
				"alt":    images[0]["alt"],
			})
			return
		}
	}

	if s.hooks.ReadClipboardImage != nil {
		img, err := s.hooks.ReadClipboardImage()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err)
			return
		}
		if img != nil && len(img.Data) > 0 {
			mdSrc, alt, err := storeMdImage(docPath, img.Name, img.Ext, img.Data)
			if err != nil {
				writeStoreErr(w, err)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"kind":   "image",
				"images": []map[string]any{{"src": mdSrc, "alt": alt}},
				"src":    mdSrc,
				"alt":    alt,
			})
			return
		}
	}

	text, err := readSystemClipboardText()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"kind": "text",
		"text": text,
	})
}

// POST /api/md-image-pick {"doc"} → {"images":[{"src","alt"}]} | {"cancelled":true}
func (s *server) handleMdImagePick(w http.ResponseWriter, r *http.Request) {
	if s.rejectEmbed(w) {
		return
	}
	docPath, err := decodeOptionalDocJSON(r)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if s.headless || s.hooks.OpenImageDialog == nil {
		writeErrMsg(w, http.StatusBadRequest, "no window")
		return
	}

	paths, err := s.hooks.OpenImageDialog()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	if len(paths) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"cancelled": true})
		return
	}

	images, status, err := s.storeImagePaths(docPath, paths)
	if err != nil {
		writeErr(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"images": images})
}

func (s *server) storeImagePaths(docPath string, paths []string) ([]map[string]any, int, error) {
	images := make([]map[string]any, 0, len(paths))
	for _, p := range paths {
		data, status, err := s.readPickedImageBytes(p)
		if err != nil {
			return nil, status, err
		}
		ext := strings.TrimPrefix(strings.ToLower(filepath.Ext(p)), ".")
		mdSrc, alt, err := storeMdImage(docPath, filepath.Base(p), ext, data)
		if err != nil {
			var bre badRequestError
			if errors.As(err, &bre) {
				return nil, http.StatusBadRequest, bre.err
			}
			return nil, http.StatusInternalServerError, err
		}
		images = append(images, map[string]any{
			"src": mdSrc,
			"alt": alt,
		})
	}
	return images, http.StatusOK, nil
}

func (s *server) readPickedImageBytes(path string) ([]byte, int, error) {
	ext := strings.ToLower(filepath.Ext(path))
	switch ext {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		return readLimitedImageFile(path)
	case ".bmp", ".tif", ".tiff", ".heic", ".heif":
		if s.hooks.ConvertImageToPNG != nil {
			data, err := s.hooks.ConvertImageToPNG(path)
			if err != nil {
				return nil, http.StatusBadRequest, err
			}
			if len(data) > maxImageUploadBytes {
				return nil, http.StatusRequestEntityTooLarge, errors.New("image exceeds 32MB limit")
			}
			return data, http.StatusOK, nil
		}
		if ext == ".bmp" {
			return readLimitedImageFile(path)
		}
		return nil, http.StatusBadRequest, fmt.Errorf("cannot convert %s image without converter", ext)
	default:
		return nil, http.StatusBadRequest, fmt.Errorf("unsupported image extension: %s", ext)
	}
}

func readLimitedImageFile(path string) ([]byte, int, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, http.StatusBadRequest, err
	}
	defer f.Close()

	data, err := io.ReadAll(io.LimitReader(f, maxImageUploadBytes+1))
	if err != nil {
		return nil, http.StatusInternalServerError, err
	}
	if len(data) > maxImageUploadBytes {
		return nil, http.StatusRequestEntityTooLarge, errors.New("image exceeds 32MB limit")
	}
	return data, http.StatusOK, nil
}

// migrateStagedMdImages scans markdown for references to files inside the
// staging temp directory, copies each existing regular file into
// <targetDocDir>/assets/ with a collision-free name, and rewrites the references.
func migrateStagedMdImages(markdown, targetDocPath string) (string, map[string]string, error) {
	if markdown == "" {
		return markdown, nil, nil
	}
	prefixes := mdImageStagePrefixes()
	if len(prefixes) == 0 {
		return markdown, nil, nil
	}

	var out strings.Builder
	rewrites := make(map[string]string)
	byHash := make(map[[32]byte]string)
	byDiskPath := make(map[string]string)

	pos := 0
	for pos < len(markdown) {
		idx := findNextStagePrefix(markdown, pos, prefixes)
		if idx < 0 {
			out.WriteString(markdown[pos:])
			break
		}
		out.WriteString(markdown[pos:idx])

		rawMatch, end := scanStagedMatch(markdown, idx)
		if rawMatch == "" {
			out.WriteByte(markdown[idx])
			pos = idx + 1
			continue
		}

		if rel, ok := rewrites[rawMatch]; ok {
			out.WriteString(rel)
			pos = end
			continue
		}

		diskPath := rawMatch
		if unescaped, err := url.PathUnescape(rawMatch); err == nil {
			diskPath = unescaped
		}
		diskPath = filepath.Clean(diskPath)

		canonicalDiskPath := diskPath
		if resolved, err := filepath.EvalSymlinks(diskPath); err == nil && resolved != "" {
			canonicalDiskPath = resolved
		}

		if rel, ok := byDiskPath[canonicalDiskPath]; ok {
			rewrites[rawMatch] = rel
			out.WriteString(rel)
			pos = end
			continue
		}

		info, err := os.Stat(diskPath)
		if err != nil || !info.Mode().IsRegular() {
			out.WriteString(rawMatch)
			pos = end
			continue
		}

		if !filepath.IsAbs(targetDocPath) {
			return "", nil, errors.New("target doc path must be absolute")
		}

		data, err := os.ReadFile(diskPath)
		if err != nil {
			return "", nil, err
		}
		sum := sha256.Sum256(data)
		if rel, ok := byHash[sum]; ok {
			rewrites[rawMatch] = rel
			byDiskPath[canonicalDiskPath] = rel
			out.WriteString(rel)
			pos = end
			continue
		}

		ext, ok := detectImageExt(data)
		if !ok {
			rawExt := strings.ToLower(filepath.Ext(diskPath))
			if !allowedServeImageExt[rawExt] {
				out.WriteString(rawMatch)
				pos = end
				continue
			}
			ext = strings.TrimPrefix(rawExt, ".")
			if ext == "jpeg" {
				ext = "jpg"
			}
		}

		stem, _ := allocateImageStemAndAlt(filepath.Base(diskPath))
		assetsDir := filepath.Join(filepath.Dir(targetDocPath), "assets")
		finalName, err := writeUniqueImageFile(assetsDir, stem, ext, data)
		if err != nil {
			return "", nil, err
		}
		rel := "assets/" + finalName
		rewrites[rawMatch] = rel
		byDiskPath[canonicalDiskPath] = rel
		byHash[sum] = rel
		out.WriteString(rel)
		pos = end
	}

	if len(rewrites) == 0 {
		return markdown, nil, nil
	}
	return out.String(), rewrites, nil
}

func findNextStagePrefix(s string, start int, prefixes []string) int {
	best := -1
	for _, p := range prefixes {
		if idx := strings.Index(s[start:], p); idx >= 0 {
			abs := start + idx
			if best < 0 || abs < best {
				best = abs
			}
		}
	}
	return best
}

func scanStagedMatch(markdown string, idx int) (string, int) {
	var opener byte
	if idx > 0 {
		opener = markdown[idx-1]
	}

	switch opener {
	case '<':
		end := scanUntilAny(markdown, idx, ">\r\n\"'")
		return markdown[idx:end], end
	case '"', '\'':
		end := idx
		for end < len(markdown) {
			ch := markdown[end]
			if ch == opener || ch == '\r' || ch == '\n' {
				break
			}
			end++
		}
		return markdown[idx:end], end
	default:
		end := scanUntilAny(markdown, idx, ")<>\"' \t\r\n")
		cand := markdown[idx:end]
		if !stagedPathExists(cand) {
			// Handle unescaped spaces inside Markdown (...my shot.png) when no quote/angle wrapper was used.
			parenEnd := scanUntilAny(markdown, idx, ")<>\"'\t\r\n")
			if parenEnd > end && stagedPathExists(markdown[idx:parenEnd]) {
				return markdown[idx:parenEnd], parenEnd
			}
		}
		return cand, end
	}
}

func scanUntilAny(s string, start int, stopChars string) int {
	i := start
	for i < len(s) {
		if strings.IndexByte(stopChars, s[i]) >= 0 {
			break
		}
		i++
	}
	return i
}

func stagedPathExists(raw string) bool {
	if raw == "" {
		return false
	}
	p := raw
	if u, err := url.PathUnescape(raw); err == nil {
		p = u
	}
	info, err := os.Stat(filepath.Clean(p))
	return err == nil && info.Mode().IsRegular()
}
