package server

import (
	"encoding/json"
	"log"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"goffice/internal/office"
)

const (
	defaultTheme                   = "system"
	defaultZoom                    = 100
	minZoom                        = 75
	maxZoom                        = 150
	minMdWidth                     = 40
	maxMdWidth                     = 100
	maxRecentItems                 = 20
	maxRecentFolders               = 15
	minSidebarWidth                = 180
	maxSidebarWidth                = 480
	defaultWebHistoryRetentionDays = 7
	configDirName                  = "pagey"
	legacyConfigDirName            = "goffice"
)

// RecentItem records a recently opened or saved document.
type RecentItem struct {
	Path     string `json:"path"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	OpenedAt int64  `json:"openedAt"`
}

// RecentFolder records a recently opened folder.
type RecentFolder struct {
	Path     string `json:"path"`
	Name     string `json:"name"`
	OpenedAt int64  `json:"openedAt"`
}

// Prefs holds persisted user preferences and recent files.
type Prefs struct {
	Theme                   string         `json:"theme"`                             // "system" | "light" | "dark"
	Zoom                    int            `json:"zoom"`                              // 75..150, default 100
	ToolbarPos              string         `json:"toolbarPos,omitempty"`              // "top" | "bottom" | "left" | "right"
	MdBg                    string         `json:"mdBg,omitempty"`                    // "" | "default" | "warm" | "sage" | "sepia" | "mist" | "ink" | "#rrggbb"
	MdWidth                 int            `json:"mdWidth,omitempty"`                 // 0 (default 1180px) or 40..100 (percent)
	UiStyle                 string         `json:"uiStyle,omitempty"`                 // "" | "macos" | "ascii"
	UiFont                  string         `json:"uiFont,omitempty"`                  // custom UI font family
	MonoFont                string         `json:"monoFont,omitempty"`                // custom monospace font family
	BgOpacity               float64        `json:"bgOpacity,omitempty"`               // 0 (opaque) or 0.45..0.99
	BgImage                 string         `json:"bgImage,omitempty"`                 // filename inside prefs dir
	BgImageOpacity          float64        `json:"bgImageOpacity,omitempty"`          // 0 (unset) or 0.05..1.0
	Recent                  []RecentItem   `json:"recent"`                            // never nil in JSON (use []RecentItem{})
	RecentFolders           []RecentFolder `json:"recentFolders"`                     // never nil in JSON (use []RecentFolder{})
	SidebarSide             string         `json:"sidebarSide,omitempty"`             // "" | "left" | "right"
	SidebarWidth            int            `json:"sidebarWidth,omitempty"`            // 0 (default 248) or 180..480
	WebHistoryRetentionDays int            `json:"webHistoryRetentionDays,omitempty"` // 3 or 7, default 7
}

// PrefsPatch specifies optional fields to update via PrefsStore.UpdatePatch.
type PrefsPatch struct {
	Theme                   *string
	Zoom                    *int
	ToolbarPos              *string
	MdBg                    *string
	MdWidth                 *int
	UiStyle                 *string
	UiFont                  *string
	MonoFont                *string
	BgOpacity               *float64
	BgImage                 *string
	BgImageOpacity          *float64
	SidebarSide             *string
	SidebarWidth            *int
	WebHistoryRetentionDays *int
}

// PrefsStore manages concurrency-safe read/write access to Prefs on disk.
type PrefsStore struct {
	mu          sync.Mutex
	filePath    string
	data        Prefs
	lastModTime time.Time
	lastSize    int64
	loaded      bool
}

func migrateLegacyConfigDir(configRoot string) {
	if configRoot == "" {
		return
	}
	legacyDir := filepath.Join(configRoot, legacyConfigDirName)
	newDir := filepath.Join(configRoot, configDirName)

	legacyInfo, err := os.Stat(legacyDir)
	if err != nil || !legacyInfo.IsDir() {
		return
	}

	if _, err := os.Stat(newDir); os.IsNotExist(err) {
		if err := os.Rename(legacyDir, newDir); err == nil {
			return
		}
	}

	if err := os.MkdirAll(newDir, 0o755); err != nil {
		return
	}
	entries, err := os.ReadDir(legacyDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() || !entry.Type().IsRegular() {
			continue
		}
		dstPath := filepath.Join(newDir, entry.Name())
		if _, err := os.Stat(dstPath); err == nil {
			continue
		}
		data, err := os.ReadFile(filepath.Join(legacyDir, entry.Name()))
		if err != nil {
			continue
		}
		_ = os.WriteFile(dstPath, data, 0o600)
	}
}

func defaultPrefsPath() string {
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		return ""
	}
	migrateLegacyConfigDir(dir)
	return filepath.Join(dir, configDirName, "prefs.json")
}

func validTheme(t string) bool {
	return t == "system" || t == "light" || t == "dark"
}

func clampZoom(z int) int {
	if z < minZoom {
		return minZoom
	}
	if z > maxZoom {
		return maxZoom
	}
	return z
}

func normalizeToolbarPos(pos string) (string, bool) {
	switch pos {
	case "", "top", "bottom", "left", "right":
		return pos, true
	default:
		return "", false
	}
}

func normalizeMdBg(bg string) (string, bool) {
	switch bg {
	case "", "default", "warm", "sage", "sepia", "mist", "ink":
		return bg, true
	}
	if isHexColor(bg) {
		return strings.ToLower(bg), true
	}
	return "", false
}

func normalizeMdWidth(w int) int {
	if w <= 0 {
		return 0
	}
	if w < minMdWidth {
		return minMdWidth
	}
	if w > maxMdWidth {
		return maxMdWidth
	}
	return w
}

func normalizeUiStyle(style string) (string, bool) {
	switch style {
	case "", "macos", "ascii":
		return style, true
	default:
		return "", false
	}
}

func normalizeSidebarSide(side string) (string, bool) {
	switch side {
	case "", "left", "right":
		return side, true
	default:
		return "", false
	}
}

func normalizeSidebarWidth(w int) int {
	if w <= 0 {
		return 0
	}
	if w < minSidebarWidth {
		return minSidebarWidth
	}
	if w > maxSidebarWidth {
		return maxSidebarWidth
	}
	return w
}

func normalizeWebHistoryRetentionDays(days int) int {
	if days == 3 {
		return 3
	}
	return defaultWebHistoryRetentionDays
}

func validWebHistoryRetentionDays(days int) bool {
	return days == 3 || days == 7
}

func normalizeFontName(s string) (string, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", true
	}
	if len(s) > 128 || strings.ContainsAny(s, ";{}\"'\\<>()") {
		return "", false
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return "", false
		}
	}
	return s, true
}

func normalizeBgOpacity(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 || v >= 0.995 {
		return 0
	}
	if v < 0.45 {
		v = 0.45
	}
	return math.Round(v*100) / 100
}

func effectiveBgOpacity(stored float64) float64 {
	if math.IsNaN(stored) || math.IsInf(stored, 0) || stored <= 0 || stored >= 0.995 {
		return 1.0
	}
	if stored < 0.45 {
		return 0.45
	}
	return stored
}

func normalizeBgImageOpacity(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
		return 0
	}
	if v < 0.05 {
		v = 0.05
	}
	if v > 1.0 {
		v = 1.0
	}
	return math.Round(v*100) / 100
}

func normalizeBgImageName(name string) string {
	if name == "" || strings.ContainsAny(name, "/\\\x00") || strings.Contains(name, "..") {
		return ""
	}
	if !strings.HasPrefix(name, "bg-image-") {
		return ""
	}
	if !allowedServeImageExt[filepath.Ext(name)] {
		return ""
	}
	return name
}

func isHexColor(s string) bool {
	if len(s) != 7 || s[0] != '#' {
		return false
	}
	for i := 1; i < 7; i++ {
		c := s[i]
		isDigit := c >= '0' && c <= '9'
		isLower := c >= 'a' && c <= 'f'
		isUpper := c >= 'A' && c <= 'F'
		if !isDigit && !isLower && !isUpper {
			return false
		}
	}
	return true
}

func normalizePrefs(p *Prefs) {
	if !validTheme(p.Theme) {
		p.Theme = defaultTheme
	}
	if p.Zoom < minZoom || p.Zoom > maxZoom {
		p.Zoom = defaultZoom
	}
	p.ToolbarPos, _ = normalizeToolbarPos(p.ToolbarPos)
	p.MdBg, _ = normalizeMdBg(p.MdBg)
	p.MdWidth = normalizeMdWidth(p.MdWidth)
	p.UiStyle, _ = normalizeUiStyle(p.UiStyle)
	p.UiFont, _ = normalizeFontName(p.UiFont)
	p.MonoFont, _ = normalizeFontName(p.MonoFont)
	p.BgOpacity = normalizeBgOpacity(p.BgOpacity)
	p.BgImage = normalizeBgImageName(p.BgImage)
	p.BgImageOpacity = normalizeBgImageOpacity(p.BgImageOpacity)
	if p.Recent == nil {
		p.Recent = []RecentItem{}
	}
	if p.RecentFolders == nil {
		p.RecentFolders = []RecentFolder{}
	}
	p.SidebarSide, _ = normalizeSidebarSide(p.SidebarSide)
	p.SidebarWidth = normalizeSidebarWidth(p.SidebarWidth)
	p.WebHistoryRetentionDays = normalizeWebHistoryRetentionDays(p.WebHistoryRetentionDays)
}

// Dir returns the directory holding the persisted prefs file, or "" if unbacked.
func (s *PrefsStore) Dir() string {
	if s == nil || s.filePath == "" {
		return ""
	}
	return filepath.Dir(s.filePath)
}

// DefaultInitialBgOpacity reads the default prefs file without pruning recents
// and returns the effective initial window opacity in [0.45, 1.0].
func DefaultInitialBgOpacity() float64 {
	path := defaultPrefsPath()
	if path == "" {
		return 1.0
	}
	s := newPrefsStore(path)
	s.mu.Lock()
	op := effectiveBgOpacity(s.data.BgOpacity)
	s.mu.Unlock()
	return op
}

// DefaultInitialUiStyle reads the default prefs file without pruning recents
// and returns the initial UI style ("ascii" or "macos").
func DefaultInitialUiStyle() string {
	path := defaultPrefsPath()
	if path == "" {
		return "macos"
	}
	s := newPrefsStore(path)
	s.mu.Lock()
	style := s.data.UiStyle
	s.mu.Unlock()
	if style == "ascii" {
		return "ascii"
	}
	return "macos"
}

// WindowCornerRadiusForStyle returns the native window corner radius in points
// for the given UI style.
func WindowCornerRadiusForStyle(uiStyle string) float64 {
	if uiStyle == "ascii" {
		return 0
	}
	return 10
}

func newPrefsStore(path string) *PrefsStore {
	s := &PrefsStore{
		filePath: path,
		data: Prefs{
			Theme:                   defaultTheme,
			Zoom:                    defaultZoom,
			Recent:                  []RecentItem{},
			RecentFolders:           []RecentFolder{},
			WebHistoryRetentionDays: defaultWebHistoryRetentionDays,
		},
	}
	s.reloadLocked()
	return s
}

// WebHistoryRetentionDays returns the configured web history retention period
// (3 or 7 days) without statting recent files.
func (s *PrefsStore) WebHistoryRetentionDays() int {
	if s == nil {
		return defaultWebHistoryRetentionDays
	}
	s.mu.Lock()
	s.reloadLocked()
	days := s.data.WebHistoryRetentionDays
	s.mu.Unlock()
	return normalizeWebHistoryRetentionDays(days)
}

func (s *PrefsStore) reloadLocked() {
	if s.filePath == "" {
		return
	}
	info, err := os.Stat(s.filePath)
	if err != nil {
		return
	}
	if s.loaded && info.ModTime().Equal(s.lastModTime) && info.Size() == s.lastSize {
		return
	}
	raw, err := os.ReadFile(s.filePath)
	if err != nil {
		return
	}
	var loaded Prefs
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return
	}
	normalizePrefs(&loaded)
	s.data = loaded
	s.lastModTime = info.ModTime()
	s.lastSize = info.Size()
	s.loaded = true
}

func findInvalidPaths(paths []string, valid func(os.FileInfo) bool) map[string]struct{} {
	if len(paths) == 0 {
		return nil
	}
	keep := make([]bool, len(paths))
	var wg sync.WaitGroup
	wg.Add(len(paths))
	for i, path := range paths {
		go func(idx int, p string) {
			defer wg.Done()
			info, err := os.Stat(p)
			keep[idx] = err == nil && valid(info)
		}(i, path)
	}
	wg.Wait()

	var invalid map[string]struct{}
	for i, ok := range keep {
		if !ok {
			if invalid == nil {
				invalid = make(map[string]struct{})
			}
			invalid[paths[i]] = struct{}{}
		}
	}
	return invalid
}

func findInvalidRecentPaths(items []RecentItem) map[string]struct{} {
	paths := make([]string, len(items))
	for i, item := range items {
		paths[i] = item.Path
	}
	return findInvalidPaths(paths, func(info os.FileInfo) bool {
		return !info.IsDir()
	})
}

func findInvalidRecentFolderPaths(folders []RecentFolder) map[string]struct{} {
	paths := make([]string, len(folders))
	for i, f := range folders {
		paths[i] = f.Path
	}
	return findInvalidPaths(paths, func(info os.FileInfo) bool {
		return info.IsDir()
	})
}

// Get prunes missing or invalid recent items and recent folders, persists if
// pruned, and returns a deep copy of the current preferences.
func (s *PrefsStore) Get() Prefs {
	s.mu.Lock()
	s.reloadLocked()
	snap := s.copyLocked()
	s.mu.Unlock()

	if len(snap.Recent) == 0 && len(snap.RecentFolders) == 0 {
		return snap
	}

	// Stat recent paths concurrently outside s.mu so slow/remote paths do not
	// block other store operations or serialize behind each other.
	var invalidFiles, invalidFolders map[string]struct{}
	var wg sync.WaitGroup
	if len(snap.Recent) > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			invalidFiles = findInvalidRecentPaths(snap.Recent)
		}()
	}
	if len(snap.RecentFolders) > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			invalidFolders = findInvalidRecentFolderPaths(snap.RecentFolders)
		}()
	}
	wg.Wait()

	if len(invalidFiles) == 0 && len(invalidFolders) == 0 {
		return snap
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()
	pruned := false
	if len(invalidFiles) > 0 {
		kept := make([]RecentItem, 0, len(s.data.Recent))
		prunedFiles := false
		for _, item := range s.data.Recent {
			if _, bad := invalidFiles[item.Path]; bad {
				prunedFiles = true
				continue
			}
			kept = append(kept, item)
		}
		if prunedFiles {
			s.data.Recent = kept
			pruned = true
		}
	}
	if len(invalidFolders) > 0 {
		keptFolders := make([]RecentFolder, 0, len(s.data.RecentFolders))
		prunedFolders := false
		for _, folder := range s.data.RecentFolders {
			if _, bad := invalidFolders[folder.Path]; bad {
				prunedFolders = true
				continue
			}
			keptFolders = append(keptFolders, folder)
		}
		if prunedFolders {
			s.data.RecentFolders = keptFolders
			pruned = true
		}
	}
	if pruned {
		s.persistLocked()
	}
	return s.copyLocked()
}

// UpdatePatch validates and applies non-nil preference fields, persists, and returns a copy.
func (s *PrefsStore) UpdatePatch(patch PrefsPatch) Prefs {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	if patch.Theme != nil && validTheme(*patch.Theme) {
		s.data.Theme = *patch.Theme
	}
	if patch.Zoom != nil {
		s.data.Zoom = clampZoom(*patch.Zoom)
	}
	if patch.ToolbarPos != nil {
		if pos, ok := normalizeToolbarPos(*patch.ToolbarPos); ok {
			s.data.ToolbarPos = pos
		}
	}
	if patch.MdBg != nil {
		if bg, ok := normalizeMdBg(*patch.MdBg); ok {
			s.data.MdBg = bg
		}
	}
	if patch.MdWidth != nil {
		s.data.MdWidth = normalizeMdWidth(*patch.MdWidth)
	}
	if patch.UiStyle != nil {
		if style, ok := normalizeUiStyle(*patch.UiStyle); ok {
			s.data.UiStyle = style
		}
	}
	if patch.UiFont != nil {
		if font, ok := normalizeFontName(*patch.UiFont); ok {
			s.data.UiFont = font
		}
	}
	if patch.MonoFont != nil {
		if font, ok := normalizeFontName(*patch.MonoFont); ok {
			s.data.MonoFont = font
		}
	}
	if patch.BgOpacity != nil {
		s.data.BgOpacity = normalizeBgOpacity(*patch.BgOpacity)
	}
	if patch.BgImage != nil {
		s.data.BgImage = normalizeBgImageName(*patch.BgImage)
	}
	if patch.BgImageOpacity != nil {
		s.data.BgImageOpacity = normalizeBgImageOpacity(*patch.BgImageOpacity)
	}
	if patch.SidebarSide != nil {
		if side, ok := normalizeSidebarSide(*patch.SidebarSide); ok {
			s.data.SidebarSide = side
		}
	}
	if patch.SidebarWidth != nil {
		s.data.SidebarWidth = normalizeSidebarWidth(*patch.SidebarWidth)
	}
	if patch.WebHistoryRetentionDays != nil && validWebHistoryRetentionDays(*patch.WebHistoryRetentionDays) {
		s.data.WebHistoryRetentionDays = *patch.WebHistoryRetentionDays
	}
	s.persistLocked()
	return s.copyLocked()
}

// Update validates theme, clamps zoom to 75..150, persists, and returns a copy.
func (s *PrefsStore) Update(theme *string, zoom *int) Prefs {
	return s.UpdatePatch(PrefsPatch{
		Theme: theme,
		Zoom:  zoom,
	})
}

// AddRecent records doc at the top of Recent (deduped by Path, capped at 20)
// and persists the updated preferences.
func (s *PrefsStore) AddRecent(doc *office.Doc) {
	if s == nil || doc == nil || doc.Path == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	recent := make([]RecentItem, 0, len(s.data.Recent)+1)
	recent = append(recent, RecentItem{
		Path:     doc.Path,
		Name:     doc.Name,
		Kind:     doc.Kind,
		OpenedAt: time.Now().UnixMilli(),
	})
	for _, item := range s.data.Recent {
		if item.Path == doc.Path {
			continue
		}
		recent = append(recent, item)
		if len(recent) >= maxRecentItems {
			break
		}
	}
	s.data.Recent = recent
	s.persistLocked()
}

// RemoveRecent deletes either all recent entries (when all is true) or entries
// matching path, persists, and returns a copy.
func (s *PrefsStore) RemoveRecent(path string, all bool) Prefs {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	if all {
		s.data.Recent = []RecentItem{}
	} else {
		kept := make([]RecentItem, 0, len(s.data.Recent))
		for _, item := range s.data.Recent {
			if item.Path != path {
				kept = append(kept, item)
			}
		}
		s.data.Recent = kept
	}
	s.persistLocked()
	return s.copyLocked()
}

// AddRecentFolder records path at the top of RecentFolders (deduped by clean Path,
// capped at maxRecentFolders) and persists the updated preferences.
func (s *PrefsStore) AddRecentFolder(path string) {
	if s == nil || path == "" {
		return
	}
	clean := filepath.Clean(path)
	name := filepath.Base(clean)

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	folders := make([]RecentFolder, 0, len(s.data.RecentFolders)+1)
	folders = append(folders, RecentFolder{
		Path:     clean,
		Name:     name,
		OpenedAt: time.Now().UnixMilli(),
	})
	for _, f := range s.data.RecentFolders {
		if f.Path == clean {
			continue
		}
		folders = append(folders, f)
		if len(folders) >= maxRecentFolders {
			break
		}
	}
	s.data.RecentFolders = folders
	s.persistLocked()
}

// RemoveRecentFolder deletes either all recent folder entries (when all is true)
// or entries matching path, persists, and returns a copy.
func (s *PrefsStore) RemoveRecentFolder(path string, all bool) Prefs {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	if all {
		s.data.RecentFolders = []RecentFolder{}
	} else {
		clean := ""
		if path != "" {
			clean = filepath.Clean(path)
		}
		kept := make([]RecentFolder, 0, len(s.data.RecentFolders))
		for _, f := range s.data.RecentFolders {
			if f.Path != path && (clean == "" || f.Path != clean) {
				kept = append(kept, f)
			}
		}
		s.data.RecentFolders = kept
	}
	s.persistLocked()
	return s.copyLocked()
}

// RenameRecent updates any recent entry matching oldPath to newPath/newName,
// drops any pre-existing duplicate of newPath, and persists the changes.
func (s *PrefsStore) RenameRecent(oldPath, newPath, newName string) {
	if s == nil || oldPath == "" || newPath == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	hasOld := false
	for _, item := range s.data.Recent {
		if item.Path == oldPath {
			hasOld = true
			break
		}
	}
	if !hasOld {
		return
	}

	updated := make([]RecentItem, 0, len(s.data.Recent))
	placed := false
	for _, item := range s.data.Recent {
		if item.Path == oldPath {
			if placed {
				continue
			}
			item.Path = newPath
			item.Name = newName
			updated = append(updated, item)
			placed = true
			continue
		}
		if item.Path == newPath {
			continue
		}
		updated = append(updated, item)
	}
	s.data.Recent = updated
	s.persistLocked()
}

func (s *PrefsStore) copyLocked() Prefs {
	recent := make([]RecentItem, len(s.data.Recent))
	copy(recent, s.data.Recent)
	recentFolders := make([]RecentFolder, len(s.data.RecentFolders))
	copy(recentFolders, s.data.RecentFolders)
	return Prefs{
		Theme:                   s.data.Theme,
		Zoom:                    s.data.Zoom,
		ToolbarPos:              s.data.ToolbarPos,
		MdBg:                    s.data.MdBg,
		MdWidth:                 s.data.MdWidth,
		UiStyle:                 s.data.UiStyle,
		UiFont:                  s.data.UiFont,
		MonoFont:                s.data.MonoFont,
		BgOpacity:               s.data.BgOpacity,
		BgImage:                 s.data.BgImage,
		BgImageOpacity:          s.data.BgImageOpacity,
		Recent:                  recent,
		RecentFolders:           recentFolders,
		SidebarSide:             s.data.SidebarSide,
		SidebarWidth:            s.data.SidebarWidth,
		WebHistoryRetentionDays: s.data.WebHistoryRetentionDays,
	}
}

func (s *PrefsStore) persistLocked() {
	if s.filePath == "" {
		return
	}
	dir := filepath.Dir(s.filePath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		log.Printf("goffice: mkdir prefs %q: %v", dir, err)
		return
	}
	if s.data.Recent == nil {
		s.data.Recent = []RecentItem{}
	}
	if s.data.RecentFolders == nil {
		s.data.RecentFolders = []RecentFolder{}
	}
	b, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		log.Printf("goffice: marshal prefs: %v", err)
		return
	}
	tmp, err := os.CreateTemp(dir, "prefs-*.tmp")
	if err != nil {
		log.Printf("goffice: create temp prefs: %v", err)
		return
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(tmpPath)
		log.Printf("goffice: write temp prefs: %v", err)
		return
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpPath)
		log.Printf("goffice: close temp prefs: %v", err)
		return
	}
	// Stat the closed temp file before Rename so our cached stat matches what
	// we wrote even if another instance overwrites s.filePath right after.
	info, statErr := os.Stat(tmpPath)
	if err := os.Rename(tmpPath, s.filePath); err != nil {
		os.Remove(tmpPath)
		log.Printf("goffice: rename prefs: %v", err)
		return
	}
	if statErr == nil {
		s.lastModTime = info.ModTime()
		s.lastSize = info.Size()
		s.loaded = true
	}
}
