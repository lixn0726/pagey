package server

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"goffice/internal/office"
)

const (
	maxExcerptUndoEntries = 32
	maxExcerptMenuBytes   = 1 << 20
)

type excerptUndoEntry struct {
	path      string
	existed   bool
	prevBytes []byte
	afterHash [32]byte
}

type excerptUndoStore struct {
	mu      sync.Mutex
	entries map[string]excerptUndoEntry
	order   []string
}

func newExcerptUndoStore() *excerptUndoStore {
	return &excerptUndoStore{
		entries: make(map[string]excerptUndoEntry),
	}
}

func (s *excerptUndoStore) record(entry excerptUndoEntry) (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	token := hex.EncodeToString(raw[:])

	var prevCopy []byte
	if entry.prevBytes != nil {
		prevCopy = make([]byte, len(entry.prevBytes))
		copy(prevCopy, entry.prevBytes)
	}
	entry.prevBytes = prevCopy

	s.mu.Lock()
	defer s.mu.Unlock()
	for len(s.order) >= maxExcerptUndoEntries {
		oldest := s.order[0]
		s.order = s.order[1:]
		delete(s.entries, oldest)
	}
	s.entries[token] = entry
	s.order = append(s.order, token)
	return token, nil
}

func (s *excerptUndoStore) take(token string) (excerptUndoEntry, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.entries[token]
	if !ok {
		return excerptUndoEntry{}, false
	}
	delete(s.entries, token)
	for i, t := range s.order {
		if t == token {
			s.order = append(s.order[:i], s.order[i+1:]...)
			break
		}
	}
	return entry, true
}

type excerptAppendReq struct {
	Path            string         `json:"path"`
	CreateIfMissing bool           `json:"createIfMissing"`
	Markdown        string         `json:"markdown"`
	Text            string         `json:"text"`
	Blocks          []office.Block `json:"blocks"`
}

func excerptKindForExt(ext string) (string, bool) {
	switch strings.ToLower(ext) {
	case ".md", ".markdown":
		return "md", true
	case ".txt":
		return "txt", true
	case ".docx":
		return "docx", true
	default:
		return "", false
	}
}

func buildExcerptDoc(path, respKind string, existed bool, req excerptAppendReq) (*office.Doc, error) {
	if !existed {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return nil, err
		}
	}
	switch respKind {
	case "md":
		if !existed {
			doc := office.BlankMD()
			trimmed := strings.TrimLeft(req.Markdown, "\r\n")
			if trimmed != "" {
				doc.Markdown = "# Pagey 摘抄本\n\n" + trimmed
			} else {
				doc.Markdown = "# Pagey 摘抄本\n"
			}
			return doc, nil
		}
		doc, err := office.Load(path)
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(doc.Markdown) == "" {
			doc.Markdown = req.Markdown
		} else {
			doc.Markdown = strings.TrimRight(doc.Markdown, " \t\r\n") + "\n\n" + req.Markdown
		}
		return doc, nil

	case "txt":
		if !existed {
			doc := office.BlankText("txt")
			doc.Text = req.Text
			return doc, nil
		}
		doc, err := office.Load(path)
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(doc.Text) == "" {
			doc.Text = req.Text
		} else {
			doc.Text = strings.TrimRight(doc.Text, " \t\r\n") + "\n\n" + req.Text
		}
		return doc, nil

	case "docx":
		var doc *office.Doc
		if !existed {
			doc = office.BlankDOCX()
		} else {
			var err error
			doc, err = office.Load(path)
			if err != nil {
				return nil, err
			}
		}
		incoming := make([]office.Block, len(req.Blocks))
		copy(incoming, req.Blocks)
		for i := range incoming {
			incoming[i].Orig = -1
		}
		if len(doc.Blocks) == 1 && isBlankDocxParagraph(doc.Blocks[0]) {
			doc.Blocks = incoming
		} else {
			doc.Blocks = append(doc.Blocks, incoming...)
		}
		return doc, nil
	}
	return nil, os.ErrInvalid
}

func isBlankDocxParagraph(b office.Block) bool {
	if b.Type != "p" || b.Hr || strings.TrimSpace(b.Text) != "" {
		return false
	}
	for _, seg := range b.Segs {
		if strings.TrimSpace(seg.T) != "" {
			return false
		}
	}
	return true
}

func writeAtomicBytes(path string, data []byte, mode os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".pagey-undo-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmpPath, mode); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func (s *server) resolveExcerptPath(w http.ResponseWriter, rawPath string) (string, string, bool) {
	path := strings.TrimSpace(rawPath)
	if path == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing path")
		return "", "", false
	}
	if !filepath.IsAbs(path) {
		writeErrMsg(w, http.StatusBadRequest, "path must be absolute")
		return "", "", false
	}
	path = filepath.Clean(path)
	if !s.checkPath(w, path, true) {
		return "", "", false
	}
	respKind, ok := excerptKindForExt(filepath.Ext(path))
	if !ok {
		writeErrMsg(w, http.StatusBadRequest, "仅支持 .md / .markdown / .txt / .docx 格式")
		return "", "", false
	}
	return path, respKind, true
}

// POST /api/excerpt/ensure-book {path} → Doc
func (s *server) handleExcerptEnsureBook(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	path, respKind, ok := s.resolveExcerptPath(w, body.Path)
	if !ok {
		return
	}

	info, err := os.Stat(path)
	if err == nil {
		if info.IsDir() {
			writeErrMsg(w, http.StatusBadRequest, "path is a directory")
			return
		}
	} else if os.IsNotExist(err) {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			writeErr(w, http.StatusInternalServerError, err)
			return
		}
		var blank *office.Doc
		switch respKind {
		case "md":
			blank = &office.Doc{
				Kind:     office.KindMD,
				Name:     filepath.Base(path),
				Path:     path,
				Markdown: "# Pagey 摘抄本\n",
			}
		case "txt":
			blank = office.BlankText("txt")
			blank.Path = path
			blank.Name = filepath.Base(path)
		case "docx":
			blank = office.BlankDOCX()
			blank.Path = path
			blank.Name = filepath.Base(path)
		}
		if err := office.Save(blank, path); err != nil {
			writeErr(w, http.StatusInternalServerError, err)
			return
		}
	} else {
		writeErr(w, http.StatusBadRequest, err)
		return
	}

	var doc *office.Doc
	if s.embedMode {
		doc, err = office.LoadEmbed(path)
	} else {
		doc, err = office.Load(path)
	}
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.setCur(doc)
	s.prefs.AddRecent(doc)
	writeJSON(w, http.StatusOK, doc)
}

// POST /api/excerpt/append {path, createIfMissing, markdown, text, blocks}
func (s *server) handleExcerptAppend(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxSaveBodyBytes)
	var body excerptAppendReq
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeBodyReadErr(w, err, "request body exceeds 256MB limit")
		return
	}
	path, respKind, ok := s.resolveExcerptPath(w, body.Path)
	if !ok {
		return
	}

	var existed bool
	var prevBytes []byte
	info, err := os.Stat(path)
	if err != nil {
		if os.IsNotExist(err) {
			if !body.CreateIfMissing {
				writeErrMsg(w, http.StatusNotFound, "文件不存在")
				return
			}
			existed = false
		} else {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
	} else {
		if info.IsDir() {
			writeErrMsg(w, http.StatusBadRequest, "path is a directory")
			return
		}
		existed = true
		prevBytes, err = os.ReadFile(path)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err)
			return
		}
	}

	doc, err := buildExcerptDoc(path, respKind, existed, body)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if err := office.Save(doc, path); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}

	savedBytes, err := os.ReadFile(path)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	token, err := s.excerpts.record(excerptUndoEntry{
		path:      path,
		existed:   existed,
		prevBytes: prevBytes,
		afterHash: sha256.Sum256(savedBytes),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}

	doc.Path = path
	doc.Name = filepath.Base(path)
	s.prefs.AddRecent(doc)

	writeJSON(w, http.StatusOK, map[string]any{
		"path":      path,
		"name":      doc.Name,
		"kind":      respKind,
		"created":   !existed,
		"undoToken": token,
	})
}

// POST /api/excerpt/undo {token} → {path, removed}
func (s *server) handleExcerptUndo(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	token := strings.TrimSpace(body.Token)
	if token == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing token")
		return
	}
	entry, ok := s.excerpts.take(token)
	if !ok {
		writeErrMsg(w, http.StatusNotFound, "撤销记录不存在或已过期")
		return
	}
	if !s.checkPath(w, entry.path, true) {
		return
	}

	curBytes, err := os.ReadFile(entry.path)
	if err != nil {
		if os.IsNotExist(err) {
			writeErrMsg(w, http.StatusConflict, "文件已被外部修改，无法自动撤销")
			return
		}
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	if sha256.Sum256(curBytes) != entry.afterHash {
		writeErrMsg(w, http.StatusConflict, "文件已被外部修改，无法自动撤销")
		return
	}

	if !entry.existed {
		if err := os.Remove(entry.path); err != nil {
			writeErr(w, http.StatusInternalServerError, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"path":    entry.path,
			"removed": true,
		})
		return
	}

	mode := os.FileMode(0o644)
	if info, err := os.Stat(entry.path); err == nil {
		mode = info.Mode().Perm()
	}
	if err := writeAtomicBytes(entry.path, entry.prevBytes, mode); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"path":    entry.path,
		"removed": false,
	})
}

// POST /api/webtab/excerpt-menu <JSON object> → {}
func (s *server) handleWebTabExcerptMenu(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxExcerptMenuBytes))
	if err != nil {
		writeBodyReadErr(w, err, "request body exceeds 1MB limit")
		return
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil || obj == nil {
		writeErrMsg(w, http.StatusBadRequest, "invalid JSON object")
		return
	}
	if !s.webTabsSupported() || s.hooks.WebTabs.SetExcerptMenu == nil {
		writeJSON(w, http.StatusOK, map[string]any{})
		return
	}
	if err := s.hooks.WebTabs.SetExcerptMenu(string(raw)); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

// POST /api/webtab/capture-selection {tabId, clipboardFallback} → WebTabSelection
func (s *server) handleWebTabCaptureSelection(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TabID             string `json:"tabId"`
		ClipboardFallback bool   `json:"clipboardFallback"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	body.TabID = strings.TrimSpace(body.TabID)
	if body.TabID == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing tabId")
		return
	}
	if !s.webTabsSupported() || s.hooks.WebTabs.CaptureSelection == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"text":          "",
			"html":          "",
			"url":           "",
			"title":         "",
			"fromClipboard": false,
		})
		return
	}
	sel, err := s.hooks.WebTabs.CaptureSelection(body.TabID, body.ClipboardFallback)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	if sel == nil {
		sel = &WebTabSelection{}
	}
	writeJSON(w, http.StatusOK, sel)
}
