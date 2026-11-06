// Package server implements the GOffice HTTP API and serves the embedded
// frontend. See docs/contract.md for the endpoint contract.
package server

import (
	"encoding/json"
	"errors"
	"fmt"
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
// dist ("/" → index.html). initial is the already-built doc this instance
// opens with (built by main from the launch flags); nil = welcome screen.
func New(dist fs.FS, headless bool, initial *office.Doc, hooks Hooks) http.Handler {
	s := &server{headless: headless, hooks: hooks, cur: initial}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("POST /api/dialog-open", s.handleDialogOpen)
	mux.HandleFunc("POST /api/spawn", s.handleSpawn)
	mux.HandleFunc("POST /api/import-temp", s.handleImportTemp)
	mux.HandleFunc("POST /api/open", s.handleOpen)
	mux.HandleFunc("POST /api/open-bytes", s.handleOpenBytes)
	mux.HandleFunc("POST /api/dialog-save-as", s.handleDialogSaveAs)
	mux.HandleFunc("POST /api/save", s.handleSave)
	mux.HandleFunc("POST /api/save-to", s.handleSaveTo)
	mux.HandleFunc("GET /api/clipboard", s.handleClipboardGet)
	mux.HandleFunc("POST /api/clipboard", s.handleClipboardSet)
	mux.HandleFunc("POST /api/quit", s.handleQuit)
	mux.Handle("/", http.FileServerFS(dist))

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

// POST /api/dialog-open {pickOnly?} → Doc | {"path"} | {"cancelled":true}
// pickOnly: return the chosen path without loading (frontend hands it to
// /api/spawn). Headless dev mode: {"path":...} in the body stands in for
// the dialog result — pickOnly echoes it back, otherwise it is loaded.
func (s *server) handleDialogOpen(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path     string `json:"path"`
		PickOnly bool   `json:"pickOnly"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if s.headless || s.hooks.OpenDialog == nil {
		if body.Path == "" {
			writeErrMsg(w, http.StatusBadRequest, "no window")
			return
		}
		if body.PickOnly {
			writeJSON(w, http.StatusOK, map[string]any{"path": body.Path})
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
	if body.PickOnly {
		writeJSON(w, http.StatusOK, map[string]any{"path": path})
		return
	}
	s.openPath(w, path)
}

// POST /api/spawn {path?, import?, blank?} → {} — launches a NEW app
// instance/window (multi-window = multi-process). Headless mode can't
// spawn; returns {"url":"/"} so the frontend can window.open instead.
func (s *server) handleSpawn(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path   string `json:"path"`
		Import bool   `json:"import"`
		Blank  bool   `json:"blank"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if s.headless {
		writeJSON(w, http.StatusOK, map[string]any{"url": "/"})
		return
	}
	var argv []string
	switch {
	case body.Blank:
		argv = []string{"--new"}
	case body.Import && body.Path != "":
		argv = []string{"--import", body.Path}
	case body.Path != "":
		argv = []string{body.Path}
	}
	if err := spawnSelf(argv); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

// POST /api/import-temp?name=x → {"path"} — writes dropped-file bytes to a
// temp file so another instance can open them via --import (Path "" ⇒
// save-as required).
func (s *server) handleImportTemp(w http.ResponseWriter, r *http.Request) {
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
	dir := filepath.Join(os.TempDir(), "goffice-import")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	path := filepath.Join(dir, fmt.Sprintf("%d-%s", os.Getpid(), sanitize(name)))
	if err := os.WriteFile(path, data, 0o644); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": path})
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

// spawnSelf launches a new app instance (multi-window = multi-process).
// Inside a .app bundle it uses `open -na` so macOS spawns a separate
// process; otherwise it re-execs the current binary. The child is not
// waited on — it outlives this call independently.
func spawnSelf(argv []string) error {
	exe, _ := os.Executable()
	if bundle := enclosingBundle(exe); bundle != "" {
		args := append([]string{"-na", bundle, "--args"}, argv...)
		return exec.Command("open", args...).Run()
	}
	cmd := exec.Command(exe, argv...)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	return cmd.Start()
}

// enclosingBundle walks up from exe (…/GOffice.app/Contents/MacOS/goffice)
// looking for the directory containing Contents/Info.plist — i.e. the .app
// bundle root. "" when the binary is not inside a bundle.
func enclosingBundle(exe string) string {
	dir := filepath.Dir(exe)
	for i := 0; i < 5; i++ {
		if _, err := os.Stat(filepath.Join(dir, "Contents", "Info.plist")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return ""
}

// sanitize reduces a client-supplied file name to its base element so the
// temp path can't escape the import dir.
func sanitize(name string) string {
	base := filepath.Base(name)
	if base == "." || base == "/" || base == `\` {
		return "file"
	}
	return base
}
