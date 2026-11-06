// Package server implements the GOffice HTTP API and serves the embedded
// frontend. See docs/contract.md for the endpoint contract.
package server

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"goffice/internal/office"
)

const maxUploadBytes = 100 << 20 // 100 MB

// Hooks wires GUI-thread capabilities (native dialogs, quit) into the
// server. In headless mode (no window) pass the zero value — the affected
// endpoints then return {"error":"no window"}.
type Hooks struct {
	// Dispatch runs a function on the GUI thread (webview.Dispatch).
	Dispatch func(func())
	// OpenDialog shows a file-open panel; "" means cancelled.
	OpenDialog func() (string, error)
	// SaveDialog shows a save-as panel seeded with a file name; "" means cancelled.
	SaveDialog func(name string) (string, error)
	// Quit terminates the app.
	Quit func()
}

type server struct {
	mu  sync.Mutex
	cur *office.Doc

	headless bool
	hooks    Hooks
}

// New returns an http.Handler serving /api/* plus the embedded frontend in
// dist ("/" → index.html). If initialPath is non-empty it is loaded
// asynchronously in the background and becomes the current doc once ready.
func New(dist fs.FS, headless bool, initialPath string, hooks Hooks) http.Handler {
	s := &server{headless: headless, hooks: hooks}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("POST /api/dialog-open", s.handleDialogOpen)
	mux.HandleFunc("POST /api/open", s.handleOpen)
	mux.HandleFunc("POST /api/open-bytes", s.handleOpenBytes)
	mux.HandleFunc("POST /api/dialog-save-as", s.handleDialogSaveAs)
	mux.HandleFunc("POST /api/save", s.handleSave)
	mux.HandleFunc("POST /api/save-to", s.handleSaveTo)
	mux.HandleFunc("GET /api/clipboard", s.handleClipboardGet)
	mux.HandleFunc("POST /api/clipboard", s.handleClipboardSet)
	mux.HandleFunc("POST /api/quit", s.handleQuit)
	mux.Handle("/", http.FileServerFS(dist))

	if initialPath != "" {
		go func() {
			doc, err := office.Load(initialPath)
			if err != nil {
				log.Printf("goffice: initial open %q failed: %v", initialPath, err)
				return
			}
			s.mu.Lock()
			s.cur = doc
			s.mu.Unlock()
			log.Printf("goffice: opened %s", initialPath)
		}()
	}

	return mux
}

// --- helpers ---

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("goffice: encode response: %v", err)
	}
}

func writeErr(w http.ResponseWriter, code int, err error) {
	writeJSON(w, code, map[string]any{"error": err.Error()})
}

func writeErrMsg(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": msg})
}

func (s *server) setCur(doc *office.Doc) {
	s.mu.Lock()
	s.cur = doc
	s.mu.Unlock()
}

// openPath loads path via office.Load and makes it the current doc.
func (s *server) openPath(w http.ResponseWriter, path string) {
	if path == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing path")
		return
	}
	if !filepath.IsAbs(path) {
		writeErrMsg(w, http.StatusBadRequest, "path must be absolute")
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
	doc, err := office.Load(path)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.setCur(doc)
	writeJSON(w, http.StatusOK, doc)
}

// --- handlers ---

// GET /api/state → Doc | {"doc":null}
func (s *server) handleState(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	doc := s.cur
	s.mu.Unlock()
	if doc == nil {
		writeJSON(w, http.StatusOK, map[string]any{"doc": nil})
		return
	}
	writeJSON(w, http.StatusOK, doc)
}

// POST /api/dialog-open → Doc | {"cancelled":true}
// Headless dev mode: accepts {"path":...} in the body as a fallback.
func (s *server) handleDialogOpen(w http.ResponseWriter, r *http.Request) {
	if s.headless || s.hooks.OpenDialog == nil {
		var body struct {
			Path string `json:"path"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.Path == "" {
			writeErrMsg(w, http.StatusBadRequest, "no window")
			return
		}
		s.openPath(w, body.Path)
		return
	}
	path, err := s.hooks.OpenDialog()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	if path == "" {
		writeJSON(w, http.StatusOK, map[string]any{"cancelled": true})
		return
	}
	s.openPath(w, path)
}

// POST /api/open {"path"} → Doc
func (s *server) handleOpen(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.openPath(w, body.Path)
}

// POST /api/open-bytes?name=x.xlsx → Doc (body = raw file bytes)
func (s *server) handleOpenBytes(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("name")
	if name == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing name query param")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxUploadBytes))
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeErrMsg(w, http.StatusRequestEntityTooLarge, "file exceeds 100MB limit")
			return
		}
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	doc, err := office.LoadBytes(name, data)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.setCur(doc)
	writeJSON(w, http.StatusOK, doc)
}

// POST /api/dialog-save-as?name=x.xlsx → {"path"} | {"cancelled":true}
func (s *server) handleDialogSaveAs(w http.ResponseWriter, r *http.Request) {
	if s.headless || s.hooks.SaveDialog == nil {
		writeErrMsg(w, http.StatusBadRequest, "no window")
		return
	}
	name := r.URL.Query().Get("name")
	path, err := s.hooks.SaveDialog(name)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	if path == "" {
		writeJSON(w, http.StatusOK, map[string]any{"cancelled": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": path})
}

// POST /api/save (body = Doc) → {} | {"needPath":true}
func (s *server) handleSave(w http.ResponseWriter, r *http.Request) {
	var doc office.Doc
	if err := json.NewDecoder(r.Body).Decode(&doc); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	path := doc.Path
	if path == "" {
		s.mu.Lock()
		if s.cur != nil {
			path = s.cur.Path
		}
		s.mu.Unlock()
	}
	if path == "" {
		writeJSON(w, http.StatusOK, map[string]any{"needPath": true})
		return
	}
	if err := office.Save(&doc, path); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	doc.Path = path
	s.setCur(&doc)
	writeJSON(w, http.StatusOK, map[string]any{})
}

// POST /api/save-to {"path","doc"} → {}
func (s *server) handleSaveTo(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string     `json:"path"`
		Doc  office.Doc `json:"doc"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if body.Path == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing path")
		return
	}
	if !filepath.IsAbs(body.Path) {
		writeErrMsg(w, http.StatusBadRequest, "path must be absolute")
		return
	}
	if err := office.Save(&body.Doc, body.Path); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	body.Doc.Path = body.Path
	s.setCur(&body.Doc)
	writeJSON(w, http.StatusOK, map[string]any{})
}

// GET /api/clipboard → {"text"} via pbpaste
func (s *server) handleClipboardGet(w http.ResponseWriter, r *http.Request) {
	out, err := exec.Command("pbpaste").Output()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"text": string(out)})
}

// POST /api/clipboard {"text"} → {} via pbcopy
func (s *server) handleClipboardSet(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	cmd := exec.Command("pbcopy")
	cmd.Stdin = strings.NewReader(body.Text)
	if err := cmd.Run(); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

// POST /api/quit → {} then terminates the app (GUI mode only).
func (s *server) handleQuit(w http.ResponseWriter, r *http.Request) {
	if s.headless || s.hooks.Quit == nil {
		writeErrMsg(w, http.StatusBadRequest, "no window")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{})
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	// Quit on the GUI thread after the response has been flushed.
	time.AfterFunc(100*time.Millisecond, func() {
		if s.hooks.Dispatch != nil {
			s.hooks.Dispatch(s.hooks.Quit)
			return
		}
		s.hooks.Quit()
	})
}
