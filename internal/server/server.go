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

const (
	maxUploadBytes   = 100 << 20 // 100 MB
	maxSaveBodyBytes = 256 << 20 // 256 MB
)

// ClipboardImage holds raw image bytes read from the system pasteboard.
type ClipboardImage struct {
	Name string
	Ext  string
	Data []byte
}

// Hooks wires GUI-thread capabilities (native dialogs, quit) into the
// server. In headless mode (no window) pass the zero value — the affected
// endpoints then return {"error":"no window"}.
type Hooks struct {
	// Dispatch runs a function on the GUI thread (webview.Dispatch).
	Dispatch func(func())
	// OpenDialog shows a file-open panel; "" means cancelled.
	OpenDialog func() (string, error)
	// OpenFolderDialog shows a folder-open panel; "" means cancelled.
	OpenFolderDialog func() (string, error)
	// OpenImageDialog shows an image-picker panel; nil/empty means cancelled.
	OpenImageDialog func() ([]string, error)
	// SaveDialog shows a save-as panel seeded with a file name; "" means cancelled.
	SaveDialog func(name string) (string, error)
	// SetTitle updates the native window title.
	SetTitle func(string)
	// Quit terminates the app.
	Quit func()
	// DrainPendingOpens atomically returns and clears file paths queued by OS
	// document-open events (e.g. Finder double-click on macOS).
	DrainPendingOpens func() []string
	// ReadClipboardImage reads image data from the system pasteboard if present.
	ReadClipboardImage func() (*ClipboardImage, error)
	// ReadClipboardImagePaths reads copied image file paths from the system pasteboard if present.
	ReadClipboardImagePaths func() ([]string, error)
	// ConvertImageToPNG converts an image file on disk to PNG bytes.
	ConvertImageToPNG func(path string) ([]byte, error)
	// ListSystemFonts returns installed font family names for the font picker.
	ListSystemFonts func() []string
	// ResolveFontFaces resolves local font files for a font family name.
	ResolveFontFaces func(family string) []FontFace
	// OpenSingleImageDialog shows a single-image picker panel; "" means cancelled.
	OpenSingleImageDialog func() (string, error)
	// SetWindowOpacity updates the native window opacity.
	SetWindowOpacity func(opacity float64)
	// SetWindowCornerRadius updates the native window corner radius in points.
	SetWindowCornerRadius func(radius float64)
	// RevealFile reveals path in the OS file manager (e.g. Finder on macOS).
	RevealFile func(path string) error
	// DrainPendingWebOpens atomically returns and clears pending pagey:// URL
	// opens queued by OS URL-scheme events.
	DrainPendingWebOpens func() []PendingWebOpen
	// OpenExternalURL opens an http/https URL in the OS default browser.
	OpenExternalURL func(string) error
	// WebTabs wires embedded native WebTab child webviews into the server.
	WebTabs *WebTabHooks
}

// PendingWebOpen represents a queued external web URL open (e.g. from pagey://).
type PendingWebOpen struct {
	URL   string `json:"url"`
	Group string `json:"group,omitempty"`
	Title string `json:"title,omitempty"`
}

// WebTabBounds positions and shows/hides an embedded native WebTab view.
type WebTabBounds struct {
	TabID   string  `json:"tabId"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	Width   float64 `json:"width"`
	Height  float64 `json:"height"`
	Visible bool    `json:"visible"`
}

// WebTabOpenReq opens an embedded native WebTab view with optional initial bounds.
type WebTabOpenReq struct {
	TabID     string  `json:"tabId"`
	URL       string  `json:"url"`
	HasBounds bool    `json:"hasBounds,omitempty"`
	X         float64 `json:"x,omitempty"`
	Y         float64 `json:"y,omitempty"`
	Width     float64 `json:"width,omitempty"`
	Height    float64 `json:"height,omitempty"`
	Visible   bool    `json:"visible,omitempty"`
}

// WebTabAction triggers an imperative action on an embedded native WebTab view.
type WebTabAction struct {
	TabID     string  `json:"tabId"`
	Action    string  `json:"action"`
	URL       string  `json:"url,omitempty"`
	Zoom      float64 `json:"zoom,omitempty"`
	Query     string  `json:"query,omitempty"`
	Backwards bool    `json:"backwards,omitempty"`
}

// WebTabSelection holds captured text/HTML/metadata from an embedded WebTab view.
type WebTabSelection struct {
	Text          string `json:"text"`
	HTML          string `json:"html,omitempty"`
	URL           string `json:"url"`
	Title         string `json:"title"`
	FromClipboard bool   `json:"fromClipboard,omitempty"`
}

// WebTabHooks provides native WebTab lifecycle and control callbacks.
type WebTabHooks struct {
	Open             func(req WebTabOpenReq) error
	SetBounds        func(bounds WebTabBounds) error
	Action           func(act WebTabAction) error
	SetSuspend       func(suspended bool) (map[string]string, error)
	SetExcerptMenu   func(menuJSON string) error
	CaptureSelection func(tabID string, clipboardFallback bool) (*WebTabSelection, error)
}

type server struct {
	mu  sync.Mutex
	cur *office.Doc

	headless     bool
	embedMode    bool
	validatePath func(path string, write bool) error
	hooks        Hooks
	prefs        *PrefsStore
	webdocs      *WebDocsStore
	webhistory   *WebHistoryStore
	excerpts     *excerptUndoStore
}

// Options configures a GOffice HTTP server instance.
type Options struct {
	Headless         bool
	Initial          *office.Doc
	Hooks            Hooks
	PrefsPath        string
	DisablePrefsFile bool
	EmbedMode        bool
	ValidatePath     func(path string, write bool) error
}

// New returns an http.Handler serving /api/* plus the embedded frontend in
// dist ("/" → index.html). initial is the already-built doc this instance
// opens with (built by main from the launch flags); nil = welcome screen.
func New(dist fs.FS, headless bool, initial *office.Doc, hooks Hooks) http.Handler {
	return newWithPrefs(dist, headless, initial, hooks, defaultPrefsPath())
}

func newWithPrefs(dist fs.FS, headless bool, initial *office.Doc, hooks Hooks, prefsPath string) http.Handler {
	return NewWithOptions(dist, Options{
		Headless:  headless,
		Initial:   initial,
		Hooks:     hooks,
		PrefsPath: prefsPath,
	})
}

// NewWithOptions returns an http.Handler configured via opts.
func NewWithOptions(dist fs.FS, opts Options) http.Handler {
	prefsPath := ""
	if !opts.DisablePrefsFile {
		if opts.PrefsPath != "" {
			prefsPath = opts.PrefsPath
		} else {
			prefsPath = defaultPrefsPath()
		}
	}
	prefs := newPrefsStore(prefsPath)
	webdocsPath := ""
	webhistoryPath := ""
	if prefsPath != "" {
		webdocsPath = filepath.Join(filepath.Dir(prefsPath), "webdocs.json")
		webhistoryPath = filepath.Join(filepath.Dir(prefsPath), "webhistory.json")
	}
	webdocs := NewWebDocsStore(webdocsPath)
	webhistory := NewWebHistoryStore(webhistoryPath, prefs.WebHistoryRetentionDays())
	if opts.Initial != nil && opts.Initial.Path != "" {
		prefs.AddRecent(opts.Initial)
	}
	s := &server{
		headless:     opts.Headless,
		embedMode:    opts.EmbedMode,
		validatePath: opts.ValidatePath,
		hooks:        opts.Hooks,
		cur:          opts.Initial,
		prefs:        prefs,
		webdocs:      webdocs,
		webhistory:   webhistory,
		excerpts:     newExcerptUndoStore(),
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("GET /api/pending-opens", s.handlePendingOpens)
	mux.HandleFunc("GET /api/prefs", s.handlePrefsGet)
	mux.HandleFunc("POST /api/prefs", s.handlePrefsUpdate)
	mux.HandleFunc("GET /api/fonts", s.handleFontsList)
	mux.HandleFunc("GET /api/font-css", s.handleFontCSS)
	mux.HandleFunc("GET /api/font-file", s.handleFontFile)
	mux.HandleFunc("GET /api/bg-image", s.handleBgImageGet)
	mux.HandleFunc("POST /api/bg-image", s.handleBgImageUpload)
	mux.HandleFunc("POST /api/bg-image-pick", s.handleBgImagePick)
	mux.HandleFunc("DELETE /api/bg-image", s.handleBgImageDelete)
	mux.HandleFunc("POST /api/recent/remove", s.handleRecentRemove)
	mux.HandleFunc("POST /api/recent/group", s.handleRecentGroup)
	mux.HandleFunc("POST /api/recent/groups/create", s.handleRecentGroupCreate)
	mux.HandleFunc("POST /api/recent/groups/update", s.handleRecentGroupUpdate)
	mux.HandleFunc("POST /api/recent/groups/delete", s.handleRecentGroupDelete)
	mux.HandleFunc("POST /api/recent-folders/remove", s.handleRecentFoldersRemove)
	mux.HandleFunc("POST /api/recent-folders/group", s.handleRecentFolderGroup)
	mux.HandleFunc("POST /api/recent-folders/groups/create", s.handleRecentFolderGroupCreate)
	mux.HandleFunc("POST /api/recent-folders/groups/update", s.handleRecentFolderGroupUpdate)
	mux.HandleFunc("POST /api/recent-folders/groups/delete", s.handleRecentFolderGroupDelete)
	mux.HandleFunc("POST /api/rename", s.handleRename)
	mux.HandleFunc("POST /api/reveal", s.handleReveal)
	mux.HandleFunc("POST /api/title", s.handleTitle)
	mux.HandleFunc("POST /api/dialog-open", s.handleDialogOpen)
	mux.HandleFunc("POST /api/dialog-open-folder", s.handleDialogOpenFolder)
	mux.HandleFunc("POST /api/folder/list", s.handleFolderList)
	mux.HandleFunc("POST /api/spawn", s.handleSpawn)
	mux.HandleFunc("POST /api/import-temp", s.handleImportTemp)
	mux.HandleFunc("POST /api/open", s.handleOpen)
	mux.HandleFunc("POST /api/open-bytes", s.handleOpenBytes)
	mux.HandleFunc("POST /api/dialog-save-as", s.handleDialogSaveAs)
	mux.HandleFunc("POST /api/save", s.handleSave)
	mux.HandleFunc("POST /api/save-to", s.handleSaveTo)
	mux.HandleFunc("GET /api/md-image", s.handleMdImageGet)
	mux.HandleFunc("POST /api/md-image", s.handleMdImageUpload)
	mux.HandleFunc("POST /api/md-paste", s.handleMdPaste)
	mux.HandleFunc("POST /api/md-image-pick", s.handleMdImagePick)
	mux.HandleFunc("GET /api/clipboard", s.handleClipboardGet)
	mux.HandleFunc("POST /api/clipboard", s.handleClipboardSet)
	mux.HandleFunc("GET /api/webdocs", s.handleWebDocsGet)
	mux.HandleFunc("POST /api/webdocs/visit", s.handleWebDocsVisit)
	mux.HandleFunc("POST /api/webdocs/update", s.handleWebDocsUpdate)
	mux.HandleFunc("POST /api/webdocs/delete", s.handleWebDocsDelete)
	mux.HandleFunc("POST /api/webdocs/groups/create", s.handleWebDocsGroupCreate)
	mux.HandleFunc("POST /api/webdocs/groups/update", s.handleWebDocsGroupUpdate)
	mux.HandleFunc("POST /api/webdocs/groups/delete", s.handleWebDocsGroupDelete)
	mux.HandleFunc("GET /api/webhistory", s.handleWebHistoryGet)
	mux.HandleFunc("POST /api/webhistory/visit", s.handleWebHistoryVisit)
	mux.HandleFunc("POST /api/webhistory/delete", s.handleWebHistoryDelete)
	mux.HandleFunc("POST /api/open-external", s.handleOpenExternal)
	mux.HandleFunc("GET /api/webtab/capabilities", s.handleWebTabCapabilities)
	mux.HandleFunc("POST /api/webtab/open", s.handleWebTabOpen)
	mux.HandleFunc("POST /api/webtab/bounds", s.handleWebTabBounds)
	mux.HandleFunc("POST /api/webtab/action", s.handleWebTabAction)
	mux.HandleFunc("POST /api/webtab/suspend", s.handleWebTabSuspend)
	mux.HandleFunc("POST /api/webtab/excerpt-menu", s.handleWebTabExcerptMenu)
	mux.HandleFunc("POST /api/webtab/capture-selection", s.handleWebTabCaptureSelection)
	mux.HandleFunc("POST /api/excerpt/ensure-book", s.handleExcerptEnsureBook)
	mux.HandleFunc("POST /api/excerpt/append", s.handleExcerptAppend)
	mux.HandleFunc("POST /api/excerpt/undo", s.handleExcerptUndo)
	mux.HandleFunc("POST /api/quit", s.handleQuit)
	if dist != nil {
		mux.Handle("/", http.FileServerFS(dist))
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

func writeBodyReadErr(w http.ResponseWriter, err error, tooLargeMsg string) {
	var mbe *http.MaxBytesError
	if errors.As(err, &mbe) {
		writeErrMsg(w, http.StatusRequestEntityTooLarge, tooLargeMsg)
		return
	}
	writeErr(w, http.StatusBadRequest, err)
}

func (s *server) setCur(doc *office.Doc) {
	s.mu.Lock()
	s.cur = doc
	s.mu.Unlock()
}

func (s *server) checkPath(w http.ResponseWriter, path string, write bool) bool {
	if s.validatePath != nil {
		if err := s.validatePath(path, write); err != nil {
			writeErr(w, http.StatusForbidden, err)
			return false
		}
	}
	return true
}

func (s *server) rejectEmbed(w http.ResponseWriter) bool {
	if s.embedMode {
		writeErrMsg(w, http.StatusForbidden, "disabled in embedded mode")
		return true
	}
	return false
}

// openPath loads path via office.Load and makes it the current doc.
func (s *server) openPath(w http.ResponseWriter, path string) {
	if path == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing path")
		return
	}
	if !s.embedMode && strings.HasPrefix(path, "~/") {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			path = filepath.Join(home, filepath.FromSlash(path[2:]))
		}
	}
	if !filepath.IsAbs(path) {
		writeErrMsg(w, http.StatusBadRequest, "path must be absolute")
		return
	}
	path = filepath.Clean(path)
	if !s.checkPath(w, path, false) {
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

// --- handlers ---

// GET /api/prefs → Prefs
func (s *server) handlePrefsGet(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.prefs.Get())
}

// POST /api/prefs {theme?, zoom?, toolbarPos?, mdBg?, mdWidth?, uiStyle?, uiFont?, monoFont?, bgOpacity?, bgImageOpacity?, sidebarSide?, sidebarWidth?, outlineWidth?, sidebarOpen?, sidebarMode?, webHistoryRetentionDays?} → Prefs
func (s *server) handlePrefsUpdate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Theme                   *string  `json:"theme"`
		Zoom                    *int     `json:"zoom"`
		ToolbarPos              *string  `json:"toolbarPos"`
		MdBg                    *string  `json:"mdBg"`
		MdWidth                 *int     `json:"mdWidth"`
		UiStyle                 *string  `json:"uiStyle"`
		UiFont                  *string  `json:"uiFont"`
		MonoFont                *string  `json:"monoFont"`
		BgOpacity               *float64 `json:"bgOpacity"`
		BgImageOpacity          *float64 `json:"bgImageOpacity"`
		SidebarSide             *string  `json:"sidebarSide"`
		SidebarWidth            *int     `json:"sidebarWidth"`
		OutlineWidth            *int     `json:"outlineWidth"`
		SidebarOpen             *bool    `json:"sidebarOpen"`
		SidebarMode             *string  `json:"sidebarMode"`
		WebHistoryRetentionDays *int     `json:"webHistoryRetentionDays"`
		ExcerptBookPath         *string  `json:"excerptBookPath"`
		ExcerptPlainText        *bool    `json:"excerptPlainText"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	updated := s.prefs.UpdatePatch(PrefsPatch{
		Theme:                   body.Theme,
		Zoom:                    body.Zoom,
		ToolbarPos:              body.ToolbarPos,
		MdBg:                    body.MdBg,
		MdWidth:                 body.MdWidth,
		UiStyle:                 body.UiStyle,
		UiFont:                  body.UiFont,
		MonoFont:                body.MonoFont,
		BgOpacity:               body.BgOpacity,
		BgImageOpacity:          body.BgImageOpacity,
		SidebarSide:             body.SidebarSide,
		SidebarWidth:            body.SidebarWidth,
		OutlineWidth:            body.OutlineWidth,
		SidebarOpen:             body.SidebarOpen,
		SidebarMode:             body.SidebarMode,
		WebHistoryRetentionDays: body.WebHistoryRetentionDays,
		ExcerptBookPath:         body.ExcerptBookPath,
		ExcerptPlainText:        body.ExcerptPlainText,
	})
	if body.WebHistoryRetentionDays != nil && s.webhistory != nil {
		s.webhistory.SetRetentionDays(updated.WebHistoryRetentionDays)
	}
	if body.BgOpacity != nil && !s.headless && s.hooks.SetWindowOpacity != nil {
		op := effectiveBgOpacity(updated.BgOpacity)
		if s.hooks.Dispatch != nil {
			s.hooks.Dispatch(func() { s.hooks.SetWindowOpacity(op) })
		} else {
			s.hooks.SetWindowOpacity(op)
		}
	}
	if body.UiStyle != nil && !s.headless && s.hooks.SetWindowCornerRadius != nil {
		radius := WindowCornerRadiusForStyle(updated.UiStyle)
		if s.hooks.Dispatch != nil {
			s.hooks.Dispatch(func() { s.hooks.SetWindowCornerRadius(radius) })
		} else {
			s.hooks.SetWindowCornerRadius(radius)
		}
	}
	writeJSON(w, http.StatusOK, updated)
}

// POST /api/recent/remove {path?, all?} → Prefs
func (s *server) handleRecentRemove(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
		All  bool   `json:"all"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, s.prefs.RemoveRecent(body.Path, body.All))
}

// POST /api/recent/group {path, groupId, name?, kind?} → Prefs
func (s *server) handleRecentGroup(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path    string `json:"path"`
		GroupID string `json:"groupId"`
		Name    string `json:"name"`
		Kind    string `json:"kind"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	path := strings.TrimSpace(body.Path)
	groupID := strings.TrimSpace(body.GroupID)
	if path == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing path")
		return
	}
	if !filepath.IsAbs(path) {
		writeErrMsg(w, http.StatusBadRequest, "path must be absolute")
		return
	}
	path = filepath.Clean(path)
	if !s.checkPath(w, path, false) {
		return
	}
	if groupID != "" && !s.prefs.HasRecentGroup(groupID) {
		writeWebDocsErr(w, ErrGroupNotFound)
		return
	}

	var fallback *office.Doc
	if !s.prefs.hasRecent(path) {
		info, err := os.Stat(path)
		if err != nil {
			if os.IsNotExist(err) {
				writeErrMsg(w, http.StatusNotFound, "文件不存在")
				return
			}
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		if info.IsDir() {
			writeErrMsg(w, http.StatusBadRequest, "path is a directory")
			return
		}
		name := strings.TrimSpace(body.Name)
		if name == "" {
			name = filepath.Base(path)
		}
		kind := strings.TrimSpace(body.Kind)
		if kind == "" {
			kind, _ = office.KindForExt(path)
		}
		fallback = &office.Doc{
			Path: path,
			Name: name,
			Kind: kind,
		}
	}

	updated := s.prefs.SetRecentGroup(path, groupID, fallback)
	writeJSON(w, http.StatusOK, updated)
}

// POST /api/recent/groups/create {"name", "color"?} → {"group", "prefs"}
func (s *server) handleRecentGroupCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name  string `json:"name"`
		Color string `json:"color"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	grp, prefs, err := s.prefs.CreateRecentGroup(body.Name, body.Color)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"group": grp,
		"prefs": prefs,
	})
}

// POST /api/recent/groups/update {"id", "name"?, "color"?} → {"group", "prefs"}
func (s *server) handleRecentGroupUpdate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID    string  `json:"id"`
		Name  *string `json:"name"`
		Color *string `json:"color"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	grp, prefs, err := s.prefs.UpdateRecentGroup(body.ID, body.Name, body.Color)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"group": grp,
		"prefs": prefs,
	})
}

// POST /api/recent/groups/delete {"id"} → Prefs
func (s *server) handleRecentGroupDelete(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	prefs, err := s.prefs.DeleteRecentGroup(body.ID)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, prefs)
}

func isValidRenameTarget(name string) bool {
	if name == "" || name == "." || name == ".." {
		return false
	}
	return !strings.ContainsAny(name, "/\\\x00")
}

// POST /api/rename {path, newName} → {path, name}
func (s *server) handleRename(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path    string `json:"path"`
		NewName string `json:"newName"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	oldPath := strings.TrimSpace(body.Path)
	newName := strings.TrimSpace(body.NewName)
	if oldPath == "" || !isValidRenameTarget(newName) {
		writeErrMsg(w, http.StatusBadRequest, "文件名无效")
		return
	}
	if !filepath.IsAbs(oldPath) {
		writeErrMsg(w, http.StatusBadRequest, "path must be absolute")
		return
	}
	if !s.checkPath(w, oldPath, true) {
		return
	}
	newPath := filepath.Join(filepath.Dir(oldPath), newName)
	if !s.checkPath(w, newPath, true) {
		return
	}
	info, err := os.Stat(oldPath)
	if err != nil {
		if os.IsNotExist(err) {
			writeErrMsg(w, http.StatusNotFound, "文件不存在")
			return
		}
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if info.IsDir() {
		writeErrMsg(w, http.StatusBadRequest, "不能重命名目录")
		return
	}
	if newPath == oldPath {
		writeJSON(w, http.StatusOK, map[string]string{
			"path": oldPath,
			"name": filepath.Base(oldPath),
		})
		return
	}
	if !strings.EqualFold(oldPath, newPath) {
		if _, err := os.Stat(newPath); err == nil {
			writeErrMsg(w, http.StatusConflict, "目标文件名已存在")
			return
		} else if !os.IsNotExist(err) {
			writeErr(w, http.StatusInternalServerError, err)
			return
		}
	}
	if err := os.Rename(oldPath, newPath); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	s.mu.Lock()
	if s.cur != nil && s.cur.Path == oldPath {
		updated := *s.cur
		updated.Path = newPath
		updated.Name = newName
		s.cur = &updated
	}
	s.mu.Unlock()
	s.prefs.RenameRecent(oldPath, newPath, newName)
	writeJSON(w, http.StatusOK, map[string]string{
		"path": newPath,
		"name": newName,
	})
}

// POST /api/reveal {"path", "allowDir"?} → {}
func (s *server) handleReveal(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path     string `json:"path"`
		AllowDir bool   `json:"allowDir"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	path := strings.TrimSpace(body.Path)
	if path == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing path")
		return
	}
	if !filepath.IsAbs(path) {
		writeErrMsg(w, http.StatusBadRequest, "path must be absolute")
		return
	}
	if !s.checkPath(w, path, false) {
		return
	}
	info, err := os.Stat(path)
	if err != nil {
		if os.IsNotExist(err) {
			writeErrMsg(w, http.StatusNotFound, "文件不存在")
			return
		}
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if info.IsDir() && !body.AllowDir {
		writeErrMsg(w, http.StatusBadRequest, "path is a directory")
		return
	}
	if s.hooks.RevealFile == nil {
		writeErrMsg(w, http.StatusBadRequest, "no window")
		return
	}
	if err := s.hooks.RevealFile(path); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

// POST /api/title {"title"} → {}
func (s *server) handleTitle(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Title string `json:"title"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if !s.headless && s.hooks.SetTitle != nil {
		title := body.Title
		if s.hooks.Dispatch != nil {
			s.hooks.Dispatch(func() { s.hooks.SetTitle(title) })
		} else {
			s.hooks.SetTitle(title)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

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

// GET /api/pending-opens → {"paths":[...], "urls":[...]}
func (s *server) handlePendingOpens(w http.ResponseWriter, r *http.Request) {
	var paths []string
	if s.hooks.DrainPendingOpens != nil {
		paths = s.hooks.DrainPendingOpens()
	}
	if paths == nil {
		paths = []string{}
	}
	var urls []PendingWebOpen
	if s.hooks.DrainPendingWebOpens != nil {
		urls = s.hooks.DrainPendingWebOpens()
	}
	if urls == nil {
		urls = []PendingWebOpen{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"paths": paths, "urls": urls})
}

// POST /api/dialog-open {pickOnly?} → Doc | {"path"} | {"cancelled":true}
// pickOnly: return the chosen path without loading (frontend hands it to
// /api/spawn). Headless dev mode: {"path":...} in the body stands in for
// the dialog result — pickOnly echoes it back, otherwise it is loaded.
func (s *server) handleDialogOpen(w http.ResponseWriter, r *http.Request) {
	if s.rejectEmbed(w) {
		return
	}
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

// POST /api/spawn {path?, import?, blank?, kind?} → {} — launches a NEW app
// instance/window (multi-window = multi-process). Headless mode can't
// spawn; returns {"url":"/"} so the frontend can window.open instead.
func (s *server) handleSpawn(w http.ResponseWriter, r *http.Request) {
	if s.rejectEmbed(w) {
		return
	}
	var body struct {
		Path   string `json:"path"`
		Import bool   `json:"import"`
		Blank  bool   `json:"blank"`
		Kind   string `json:"kind"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if s.headless {
		writeJSON(w, http.StatusOK, map[string]any{"url": "/"})
		return
	}
	argv := spawnArgv(body.Path, body.Import, body.Blank, body.Kind)
	if err := spawnSelf(argv); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

func spawnArgv(path string, isImport, blank bool, kind string) []string {
	switch {
	case blank:
		switch kind {
		case office.KindDOCX:
			return []string{"--new-docx"}
		case office.KindMD:
			return []string{"--new-md"}
		default:
			return []string{"--new"}
		}
	case isImport && path != "":
		return []string{"--import", path}
	case path != "":
		return []string{path}
	default:
		return nil
	}
}

// POST /api/import-temp?name=x → {"path"} — writes dropped-file bytes to a
// temp file so another instance can open them via --import (Path "" ⇒
// save-as required).
func (s *server) handleImportTemp(w http.ResponseWriter, r *http.Request) {
	if s.rejectEmbed(w) {
		return
	}
	name := r.URL.Query().Get("name")
	if name == "" {
		writeErrMsg(w, http.StatusBadRequest, "missing name query param")
		return
	}
	dir := filepath.Join(os.TempDir(), "goffice-import")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	tmp, err := os.CreateTemp(dir, importTempPattern(name))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	tmpPath := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}

	n, err := io.Copy(tmp, http.MaxBytesReader(w, r.Body, maxUploadBytes))
	if err != nil {
		cleanup()
		writeBodyReadErr(w, err, "file exceeds 100MB limit")
		return
	}
	if n == 0 {
		cleanup()
		writeErrMsg(w, http.StatusBadRequest, "empty upload")
		return
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": tmpPath})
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
		writeBodyReadErr(w, err, "file exceeds 100MB limit")
		return
	}
	var doc *office.Doc
	if s.embedMode {
		doc, err = office.LoadBytesEmbed(name, data)
	} else {
		doc, err = office.LoadBytes(name, data)
	}
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.setCur(doc)
	writeJSON(w, http.StatusOK, doc)
}

// POST /api/dialog-save-as?name=x.xlsx → {"path"} | {"cancelled":true}
func (s *server) handleDialogSaveAs(w http.ResponseWriter, r *http.Request) {
	if s.rejectEmbed(w) {
		return
	}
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

func (s *server) finishSave(w http.ResponseWriter, doc *office.Doc, path string, imageRewrites map[string]string) {
	doc.Path = path
	doc.Name = filepath.Base(path)
	s.setCur(doc)
	s.prefs.AddRecent(doc)
	resp := map[string]any{"name": doc.Name, "path": doc.Path}
	if len(imageRewrites) > 0 {
		resp["imageRewrites"] = imageRewrites
	}
	writeJSON(w, http.StatusOK, resp)
}

// POST /api/save (body = Doc) → {"name","path","imageRewrites"?} | {"needPath":true}
func (s *server) handleSave(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxSaveBodyBytes)
	var doc office.Doc
	if err := json.NewDecoder(r.Body).Decode(&doc); err != nil {
		writeBodyReadErr(w, err, "request body exceeds 256MB limit")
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
	if !filepath.IsAbs(path) {
		writeErrMsg(w, http.StatusBadRequest, "path must be absolute")
		return
	}
	if !s.checkPath(w, path, true) {
		return
	}
	var rewrites map[string]string
	if doc.Kind == office.KindMD {
		rewritten, rw, err := migrateStagedMdImages(doc.Markdown, path)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err)
			return
		}
		doc.Markdown = rewritten
		rewrites = rw
	}
	if err := office.Save(&doc, path); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	s.finishSave(w, &doc, path, rewrites)
}

// POST /api/save-to {"path","doc"} → {"name","path","imageRewrites"?}
func (s *server) handleSaveTo(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxSaveBodyBytes)
	var body struct {
		Path string     `json:"path"`
		Doc  office.Doc `json:"doc"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeBodyReadErr(w, err, "request body exceeds 256MB limit")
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
	if !s.checkPath(w, body.Path, true) {
		return
	}
	var rewrites map[string]string
	if body.Doc.Kind == office.KindMD {
		rewritten, rw, err := migrateStagedMdImages(body.Doc.Markdown, body.Path)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err)
			return
		}
		body.Doc.Markdown = rewritten
		rewrites = rw
	}
	if err := office.Save(&body.Doc, body.Path); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	s.finishSave(w, &body.Doc, body.Path, rewrites)
}

// utf8CmdEnv returns a copy of base environment variables with locale forced to
// UTF-8 so macOS pbcopy/pbpaste preserve non-ASCII text even when Pagey.app is
// launched from Finder/Dock (where LANG/LC_CTYPE are unset or POSIX/C).
func utf8CmdEnv(base []string) []string {
	out := make([]string, 0, len(base)+2)
	for _, kv := range base {
		if strings.HasPrefix(kv, "LC_ALL=") || strings.HasPrefix(kv, "LC_CTYPE=") || strings.HasPrefix(kv, "LANG=") {
			continue
		}
		out = append(out, kv)
	}
	return append(out, "LANG=en_US.UTF-8", "LC_CTYPE=UTF-8")
}

func readSystemClipboardText() (string, error) {
	cmd := exec.Command("pbpaste")
	cmd.Env = utf8CmdEnv(os.Environ())
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return string(out), nil
}

func writeSystemClipboardText(text string) error {
	cmd := exec.Command("pbcopy")
	cmd.Env = utf8CmdEnv(os.Environ())
	cmd.Stdin = strings.NewReader(text)
	return cmd.Run()
}

// GET /api/clipboard → {"text"} via pbpaste
func (s *server) handleClipboardGet(w http.ResponseWriter, r *http.Request) {
	text, err := readSystemClipboardText()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"text": text})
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
	if err := writeSystemClipboardText(body.Text); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

// POST /api/quit → {} then terminates the app (GUI mode only).
func (s *server) handleQuit(w http.ResponseWriter, r *http.Request) {
	if s.rejectEmbed(w) {
		return
	}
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
	if err := cmd.Start(); err != nil {
		return err
	}
	// Reap the non-bundle child asynchronously so exited windows don't leave zombies.
	go func() { _ = cmd.Wait() }()
	return nil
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

func importTempPattern(name string) string {
	base := sanitize(name)
	rawExt := filepath.Ext(base)
	ext := strings.ReplaceAll(rawExt, "*", "_")
	stem := strings.ReplaceAll(strings.TrimSuffix(base, rawExt), "*", "_")
	if stem == "" {
		stem = "file"
	}
	return fmt.Sprintf("%d-%s-*%s", os.Getpid(), stem, ext)
}

// sanitize reduces a client-supplied file name to its base element so the
// temp path can't escape the import dir.
func sanitize(name string) string {
	base := filepath.Base(name)
	if base == "." || base == ".." || base == "/" || base == `\` {
		return "file"
	}
	return base
}
