package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"goffice/internal/office"
)

const (
	maxFolderEntries     = 2000
	maxFolderDepth       = 10
	maxFolderDirsVisited = 1000
)

var ignoredFolderNames = map[string]struct{}{
	"node_modules": {},
	"vendor":       {},
	"dist":         {},
	"build":        {},
	"target":       {},
	"__pycache__":  {},
	"venv":         {},
}

var bundleDirSuffixes = []string{
	".app",
	".framework",
	".plugin",
	".xcodeproj",
	".xcworkspace",
	".bundle",
	".pkg",
}

// FolderEntry represents a supported file or non-empty subdirectory inside a scanned folder.
type FolderEntry struct {
	Name     string        `json:"name"`
	Path     string        `json:"path"`
	RelPath  string        `json:"relPath"`
	IsDir    bool          `json:"isDir"`
	Kind     string        `json:"kind,omitempty"`
	Size     int64         `json:"size,omitempty"`
	ModTime  int64         `json:"modTime,omitempty"`
	Children []FolderEntry `json:"children,omitempty"`
}

// FolderListing is the hierarchical supported-file listing for a root directory.
type FolderListing struct {
	Path      string        `json:"path"`
	Name      string        `json:"name"`
	Entries   []FolderEntry `json:"entries"` // never nil
	FileCount int           `json:"fileCount"`
	Truncated bool          `json:"truncated,omitempty"`
}

type folderScanner struct {
	root        string
	fileCount   int
	dirsVisited int
	truncated   bool
	validate    func(string) error
}

func isIgnoredDirName(name string) bool {
	lower := strings.ToLower(name)
	if _, ok := ignoredFolderNames[lower]; ok {
		return true
	}
	for _, suffix := range bundleDirSuffixes {
		if strings.HasSuffix(lower, suffix) {
			return true
		}
	}
	return false
}

func sortFolderEntries(entries []FolderEntry) {
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		li := strings.ToLower(entries[i].Name)
		lj := strings.ToLower(entries[j].Name)
		if li != lj {
			return li < lj
		}
		return entries[i].Name < entries[j].Name
	})
}

func (sc *folderScanner) relSlash(fullPath string) string {
	rel, err := filepath.Rel(sc.root, fullPath)
	if err != nil {
		return filepath.ToSlash(fullPath)
	}
	return filepath.ToSlash(rel)
}

func (sc *folderScanner) scanDir(dirPath string, depth int) ([]FolderEntry, error) {
	dirEntries, err := os.ReadDir(dirPath)
	if err != nil {
		return nil, err
	}

	out := make([]FolderEntry, 0)
	for _, entry := range dirEntries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		fullPath := filepath.Join(dirPath, name)

		if entry.IsDir() {
			if isIgnoredDirName(name) || depth >= maxFolderDepth {
				continue
			}
			if sc.fileCount >= maxFolderEntries || sc.dirsVisited >= maxFolderDirsVisited {
				sc.truncated = true
				if sc.fileCount >= maxFolderEntries {
					break
				}
				continue
			}
			sc.dirsVisited++
			children, err := sc.scanDir(fullPath, depth+1)
			if err != nil || len(children) == 0 {
				continue
			}
			out = append(out, FolderEntry{
				Name:     name,
				Path:     fullPath,
				RelPath:  sc.relSlash(fullPath),
				IsDir:    true,
				Children: children,
			})
			continue
		}

		kind, ok := office.KindForExt(name)
		if !ok {
			continue
		}

		var info os.FileInfo
		if entry.Type()&os.ModeSymlink != 0 {
			if sc.validate != nil {
				resolved, err := filepath.EvalSymlinks(fullPath)
				if err != nil || sc.validate(resolved) != nil {
					continue
				}
			}
			info, err = os.Stat(fullPath)
			if err != nil || info.IsDir() || !info.Mode().IsRegular() {
				continue
			}
		} else {
			info, err = entry.Info()
			if err != nil || !info.Mode().IsRegular() {
				continue
			}
		}

		if sc.fileCount >= maxFolderEntries {
			sc.truncated = true
			break
		}
		sc.fileCount++
		out = append(out, FolderEntry{
			Name:    name,
			Path:    fullPath,
			RelPath: sc.relSlash(fullPath),
			IsDir:   false,
			Kind:    kind,
			Size:    info.Size(),
			ModTime: info.ModTime().UnixMilli(),
		})
	}

	sortFolderEntries(out)
	return out, nil
}

// scanFolder recursively scans rootPath for supported documents up to the
// configured depth, directory, and entry limits.
func scanFolder(rootPath string) (*FolderListing, error) {
	return scanFolderWithValidate(rootPath, nil)
}

func scanFolderWithValidate(rootPath string, validate func(string) error) (*FolderListing, error) {
	root := filepath.Clean(rootPath)
	info, err := os.Stat(root)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("路径不是文件夹")
	}

	sc := &folderScanner{root: root, validate: validate}
	entries, err := sc.scanDir(root, 0)
	if err != nil {
		return nil, err
	}
	if entries == nil {
		entries = []FolderEntry{}
	}
	return &FolderListing{
		Path:      root,
		Name:      filepath.Base(root),
		Entries:   entries,
		FileCount: sc.fileCount,
		Truncated: sc.truncated,
	}, nil
}

func (s *server) scanAndRespondFolder(w http.ResponseWriter, path string, recordRecent bool) {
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
			writeErrMsg(w, http.StatusNotFound, "文件夹不存在")
			return
		}
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if !info.IsDir() {
		writeErrMsg(w, http.StatusBadRequest, "路径不是文件夹")
		return
	}
	var validate func(string) error
	if s.validatePath != nil {
		validate = func(p string) error {
			return s.validatePath(p, false)
		}
	}
	listing, err := scanFolderWithValidate(path, validate)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	if recordRecent {
		s.prefs.AddRecentFolder(listing.Path)
	}
	writeJSON(w, http.StatusOK, listing)
}

// POST /api/dialog-open-folder {path?} → FolderListing | {"cancelled":true}
func (s *server) handleDialogOpenFolder(w http.ResponseWriter, r *http.Request) {
	if s.rejectEmbed(w) {
		return
	}
	var body struct {
		Path string `json:"path"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if s.headless || s.hooks.OpenFolderDialog == nil {
		if body.Path == "" {
			writeErrMsg(w, http.StatusBadRequest, "no window")
			return
		}
		s.scanAndRespondFolder(w, body.Path, true)
		return
	}
	path, err := s.hooks.OpenFolderDialog()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	if path == "" {
		writeJSON(w, http.StatusOK, map[string]any{"cancelled": true})
		return
	}
	s.scanAndRespondFolder(w, path, true)
}

// POST /api/folder/list {path, recordRecent?} → FolderListing
func (s *server) handleFolderList(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path         string `json:"path"`
		RecordRecent *bool  `json:"recordRecent"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	record := true
	if body.RecordRecent != nil {
		record = *body.RecordRecent
	}
	s.scanAndRespondFolder(w, body.Path, record)
}

// POST /api/recent-folders/remove {path?, all?} → Prefs
func (s *server) handleRecentFoldersRemove(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
		All  bool   `json:"all"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, s.prefs.RemoveRecentFolder(body.Path, body.All))
}

// POST /api/recent-folders/group {path, groupId} → Prefs
func (s *server) handleRecentFolderGroup(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path    string `json:"path"`
		GroupID string `json:"groupId"`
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
	if groupID != "" && !s.prefs.HasRecentFolderGroup(groupID) {
		writeWebDocsErr(w, ErrGroupNotFound)
		return
	}

	if !s.prefs.hasRecentFolder(path) {
		info, err := os.Stat(path)
		if err != nil {
			if os.IsNotExist(err) {
				writeErrMsg(w, http.StatusNotFound, "文件夹不存在")
				return
			}
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		if !info.IsDir() {
			writeErrMsg(w, http.StatusBadRequest, "path is not a directory")
			return
		}
	}

	writeJSON(w, http.StatusOK, s.prefs.SetRecentFolderGroup(path, groupID))
}

// POST /api/recent-folders/groups/create {"name", "color"?} → {"group", "prefs"}
func (s *server) handleRecentFolderGroupCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name  string `json:"name"`
		Color string `json:"color"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	grp, prefs, err := s.prefs.CreateRecentFolderGroup(body.Name, body.Color)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"group": grp,
		"prefs": prefs,
	})
}

// POST /api/recent-folders/groups/update {"id", "name"?, "color"?} → {"group", "prefs"}
func (s *server) handleRecentFolderGroupUpdate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID    string  `json:"id"`
		Name  *string `json:"name"`
		Color *string `json:"color"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	grp, prefs, err := s.prefs.UpdateRecentFolderGroup(body.ID, body.Name, body.Color)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"group": grp,
		"prefs": prefs,
	})
}

// POST /api/recent-folders/groups/delete {"id"} → Prefs
func (s *server) handleRecentFolderGroupDelete(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	prefs, err := s.prefs.DeleteRecentFolderGroup(body.ID)
	if err != nil {
		writeWebDocsErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, prefs)
}
