package server

import (
	"crypto/rand"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"path/filepath"
	"sort"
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
	maxGroupedRecentItems          = 200
	maxRecentFolders               = 15
	maxGroupedRecentFolders        = 200
	minSidebarWidth                = 180
	maxSidebarWidth                = 480
	minOutlineWidth                = 160
	maxOutlineWidth                = 480
	defaultWebHistoryRetentionDays = 7
	configDirName                  = "pagey"
	legacyConfigDirName            = "goffice"
)

// RecentDocGroup organizes local recent documents into user-defined folders/groups.
type RecentDocGroup struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Color     string `json:"color,omitempty"`
	CreatedAt int64  `json:"createdAt"`
	Order     int    `json:"order"`
}

// RecentItem records a recently opened or saved document.
type RecentItem struct {
	Path     string `json:"path"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	OpenedAt int64  `json:"openedAt"`
	GroupID  string `json:"groupId,omitempty"`
}

// RecentFolder records a recently opened folder.
type RecentFolder struct {
	Path     string `json:"path"`
	Name     string `json:"name"`
	OpenedAt int64  `json:"openedAt"`
	GroupID  string `json:"groupId,omitempty"`
}

// Prefs holds persisted user preferences and recent files.
type Prefs struct {
	Theme                   string           `json:"theme"`                             // "system" | "light" | "dark"
	Zoom                    int              `json:"zoom"`                              // 75..150, default 100
	ToolbarPos              string           `json:"toolbarPos,omitempty"`              // "top" | "bottom" | "left" | "right"
	MdBg                    string           `json:"mdBg,omitempty"`                    // "" | "default" | "warm" | "sage" | "sepia" | "mist" | "ink" | "#rrggbb"
	MdWidth                 int              `json:"mdWidth,omitempty"`                 // 0 (default 1180px) or 40..100 (percent)
	UiStyle                 string           `json:"uiStyle,omitempty"`                 // "" | "macos" | "ascii"
	UiFont                  string           `json:"uiFont,omitempty"`                  // custom UI font family
	MonoFont                string           `json:"monoFont,omitempty"`                // custom monospace font family
	BgOpacity               float64          `json:"bgOpacity,omitempty"`               // 0 (opaque) or 0.45..0.99
	BgImage                 string           `json:"bgImage,omitempty"`                 // filename inside prefs dir
	BgImageOpacity          float64          `json:"bgImageOpacity,omitempty"`          // 0 (unset) or 0.05..1.0
	Recent                  []RecentItem     `json:"recent"`                            // never nil in JSON (use []RecentItem{})
	RecentGroups            []RecentDocGroup `json:"recentGroups"`                      // never nil in JSON (use []RecentDocGroup{})
	RecentFolders           []RecentFolder   `json:"recentFolders"`                     // never nil in JSON (use []RecentFolder{})
	RecentFolderGroups      []RecentDocGroup `json:"recentFolderGroups"`                // never nil in JSON (use []RecentDocGroup{})
	SidebarSide             string           `json:"sidebarSide,omitempty"`             // "" | "left" | "right"
	SidebarWidth            int              `json:"sidebarWidth,omitempty"`            // 0 (default 248) or 180..480
	OutlineWidth            int              `json:"outlineWidth,omitempty"`            // 0 (default 236) or 160..480
	SidebarOpen             bool             `json:"sidebarOpen,omitempty"`             // persisted sidebar open state
	SidebarMode             string           `json:"sidebarMode,omitempty"`             // "" | "files" | "folders" | "web"
	WebHistoryRetentionDays int              `json:"webHistoryRetentionDays,omitempty"` // 3 or 7, default 7
	ExcerptBookPath         string           `json:"excerptBookPath,omitempty"`         // custom excerpt target file path
	DefaultExcerptBookPath  string           `json:"defaultExcerptBookPath,omitempty"`  // computed read-only default path
	ExcerptPlainText        bool             `json:"excerptPlainText,omitempty"`        // true = plain text excerpt mode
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
	OutlineWidth            *int
	SidebarOpen             *bool
	SidebarMode             *string
	WebHistoryRetentionDays *int
	ExcerptBookPath         *string
	ExcerptPlainText        *bool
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

func clampWidthOrZero(w, minW, maxW int) int {
	if w <= 0 {
		return 0
	}
	if w < minW {
		return minW
	}
	if w > maxW {
		return maxW
	}
	return w
}

func normalizeSidebarWidth(w int) int {
	return clampWidthOrZero(w, minSidebarWidth, maxSidebarWidth)
}

func normalizeOutlineWidth(w int) int {
	return clampWidthOrZero(w, minOutlineWidth, maxOutlineWidth)
}

func normalizeSidebarMode(mode string) (string, bool) {
	norm := strings.ToLower(strings.TrimSpace(mode))
	switch norm {
	case "", "files", "folders", "web":
		return norm, true
	case "folder":
		return "folders", true
	default:
		return "", false
	}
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

func normalizeExcerptBookPath(p string) (string, bool) {
	p = strings.TrimSpace(p)
	if p == "" {
		return "", true
	}
	if !filepath.IsAbs(p) {
		return "", false
	}
	clean := filepath.Clean(p)
	switch strings.ToLower(filepath.Ext(clean)) {
	case ".md", ".markdown", ".txt", ".docx":
		return clean, true
	default:
		return "", false
	}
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

func newPrefGroupID(prefix, name string) string {
	var b [6]byte
	if _, err := rand.Read(b[:]); err == nil {
		return prefix + hex.EncodeToString(b[:])
	}
	sum := sha1.Sum([]byte(fmt.Sprintf("%s-%d", name, time.Now().UnixNano())))
	return prefix + hex.EncodeToString(sum[:])[:12]
}

func findPrefGroupIndex(groups []RecentDocGroup, id string) int {
	for i, g := range groups {
		if g.ID == id {
			return i
		}
	}
	return -1
}

func createPrefGroup(groups *[]RecentDocGroup, prefix, name, color string) (RecentDocGroup, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return RecentDocGroup{}, ErrInvalidGroup
	}
	color = strings.TrimSpace(color)
	if !validGroupColor(color) {
		return RecentDocGroup{}, ErrInvalidColor
	}

	maxOrder := -1
	for _, g := range *groups {
		if strings.EqualFold(g.Name, name) {
			return RecentDocGroup{}, ErrGroupExists
		}
		if g.Order > maxOrder {
			maxOrder = g.Order
		}
	}
	grp := RecentDocGroup{
		ID:        newPrefGroupID(prefix, name),
		Name:      name,
		Color:     color,
		CreatedAt: time.Now().UnixMilli(),
		Order:     maxOrder + 1,
	}
	*groups = append(*groups, grp)
	return grp, nil
}

func updatePrefGroup(groups *[]RecentDocGroup, id string, name, color *string) (RecentDocGroup, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return RecentDocGroup{}, ErrGroupNotFound
	}
	idx := findPrefGroupIndex(*groups, id)
	if idx < 0 {
		return RecentDocGroup{}, ErrGroupNotFound
	}

	grp := (*groups)[idx]
	if name != nil {
		trimmed := strings.TrimSpace(*name)
		if trimmed == "" {
			return RecentDocGroup{}, ErrInvalidGroup
		}
		for i, g := range *groups {
			if i != idx && strings.EqualFold(g.Name, trimmed) {
				return RecentDocGroup{}, ErrGroupExists
			}
		}
		grp.Name = trimmed
	}
	if color != nil {
		c := strings.TrimSpace(*color)
		if !validGroupColor(c) {
			return RecentDocGroup{}, ErrInvalidColor
		}
		grp.Color = c
	}

	(*groups)[idx] = grp
	return grp, nil
}

func deletePrefGroup(groups *[]RecentDocGroup, id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return ErrGroupNotFound
	}
	idx := findPrefGroupIndex(*groups, id)
	if idx < 0 {
		return ErrGroupNotFound
	}
	*groups = append((*groups)[:idx], (*groups)[idx+1:]...)
	return nil
}

func validGroupIDSet(groups []RecentDocGroup) map[string]struct{} {
	ids := make(map[string]struct{}, len(groups))
	for _, g := range groups {
		ids[g.ID] = struct{}{}
	}
	return ids
}

func sortRecentGroups(groups []RecentDocGroup) {
	sort.SliceStable(groups, func(i, j int) bool {
		if groups[i].Order != groups[j].Order {
			return groups[i].Order < groups[j].Order
		}
		if groups[i].CreatedAt != groups[j].CreatedAt {
			return groups[i].CreatedAt < groups[j].CreatedAt
		}
		return groups[i].ID < groups[j].ID
	})
}

func normalizeRecentGroups(groups []RecentDocGroup) []RecentDocGroup {
	if len(groups) == 0 {
		return []RecentDocGroup{}
	}
	seenID := make(map[string]struct{}, len(groups))
	out := make([]RecentDocGroup, 0, len(groups))
	for _, g := range groups {
		g.ID = strings.TrimSpace(g.ID)
		g.Name = strings.TrimSpace(g.Name)
		g.Color = strings.TrimSpace(g.Color)
		if g.ID == "" || g.Name == "" {
			continue
		}
		if _, dup := seenID[g.ID]; dup {
			continue
		}
		seenID[g.ID] = struct{}{}
		if !validGroupColor(g.Color) {
			g.Color = ""
		}
		out = append(out, g)
	}
	sortRecentGroups(out)
	for i := range out {
		out[i].Order = i
	}
	return out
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
	p.RecentGroups = normalizeRecentGroups(p.RecentGroups)
	if p.Recent == nil {
		p.Recent = []RecentItem{}
	}
	validGroupIDs := validGroupIDSet(p.RecentGroups)
	for i := range p.Recent {
		gid := strings.TrimSpace(p.Recent[i].GroupID)
		if _, ok := validGroupIDs[gid]; !ok {
			p.Recent[i].GroupID = ""
		} else {
			p.Recent[i].GroupID = gid
		}
	}
	p.RecentFolderGroups = normalizeRecentGroups(p.RecentFolderGroups)
	if p.RecentFolders == nil {
		p.RecentFolders = []RecentFolder{}
	}
	validFolderGroupIDs := validGroupIDSet(p.RecentFolderGroups)
	for i := range p.RecentFolders {
		gid := strings.TrimSpace(p.RecentFolders[i].GroupID)
		if _, ok := validFolderGroupIDs[gid]; !ok {
			p.RecentFolders[i].GroupID = ""
		} else {
			p.RecentFolders[i].GroupID = gid
		}
	}
	p.SidebarSide, _ = normalizeSidebarSide(p.SidebarSide)
	p.SidebarWidth = normalizeSidebarWidth(p.SidebarWidth)
	p.OutlineWidth = normalizeOutlineWidth(p.OutlineWidth)
	p.SidebarMode, _ = normalizeSidebarMode(p.SidebarMode)
	p.WebHistoryRetentionDays = normalizeWebHistoryRetentionDays(p.WebHistoryRetentionDays)
	p.ExcerptBookPath, _ = normalizeExcerptBookPath(p.ExcerptBookPath)
	p.DefaultExcerptBookPath = ""
}

// Dir returns the directory holding the persisted prefs file, or "" if unbacked.
func (s *PrefsStore) Dir() string {
	if s == nil || s.filePath == "" {
		return ""
	}
	return filepath.Dir(s.filePath)
}

func (s *PrefsStore) defaultExcerptBookPathLocked() string {
	if s == nil || s.filePath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(s.filePath), "摘抄本.md")
}

// DefaultExcerptBookPath returns the default excerpt book path inside the prefs directory, or "" if unbacked.
func (s *PrefsStore) DefaultExcerptBookPath() string {
	if s == nil {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.defaultExcerptBookPathLocked()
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
			RecentGroups:            []RecentDocGroup{},
			RecentFolders:           []RecentFolder{},
			RecentFolderGroups:      []RecentDocGroup{},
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
	if patch.OutlineWidth != nil {
		s.data.OutlineWidth = normalizeOutlineWidth(*patch.OutlineWidth)
	}
	if patch.SidebarOpen != nil {
		s.data.SidebarOpen = *patch.SidebarOpen
	}
	if patch.SidebarMode != nil {
		if mode, ok := normalizeSidebarMode(*patch.SidebarMode); ok {
			s.data.SidebarMode = mode
		}
	}
	if patch.WebHistoryRetentionDays != nil && validWebHistoryRetentionDays(*patch.WebHistoryRetentionDays) {
		s.data.WebHistoryRetentionDays = *patch.WebHistoryRetentionDays
	}
	if patch.ExcerptBookPath != nil {
		if norm, ok := normalizeExcerptBookPath(*patch.ExcerptBookPath); ok {
			s.data.ExcerptBookPath = norm
		}
	}
	if patch.ExcerptPlainText != nil {
		s.data.ExcerptPlainText = *patch.ExcerptPlainText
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

func capRecentItems(items []RecentItem) []RecentItem {
	kept := make([]RecentItem, 0, len(items))
	grouped := 0
	ungrouped := 0
	for _, item := range items {
		if item.GroupID != "" {
			if grouped >= maxGroupedRecentItems {
				continue
			}
			grouped++
			kept = append(kept, item)
			continue
		}
		if ungrouped >= maxRecentItems {
			continue
		}
		ungrouped++
		kept = append(kept, item)
	}
	return kept
}

// AddRecent records doc at the top of Recent (deduped by Path, preserving any
// GroupID, capped at maxRecentItems ungrouped and maxGroupedRecentItems grouped)
// and persists the updated preferences.
func (s *PrefsStore) AddRecent(doc *office.Doc) {
	if s == nil || doc == nil || doc.Path == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	existingGroupID := ""
	for _, item := range s.data.Recent {
		if item.Path == doc.Path {
			existingGroupID = item.GroupID
			break
		}
	}

	recent := make([]RecentItem, 0, len(s.data.Recent)+1)
	recent = append(recent, RecentItem{
		Path:     doc.Path,
		Name:     doc.Name,
		Kind:     doc.Kind,
		OpenedAt: time.Now().UnixMilli(),
		GroupID:  existingGroupID,
	})
	for _, item := range s.data.Recent {
		if item.Path == doc.Path {
			continue
		}
		recent = append(recent, item)
	}
	s.data.Recent = capRecentItems(recent)
	s.persistLocked()
}

func (s *PrefsStore) hasRecent(path string) bool {
	if s == nil || path == "" {
		return false
	}
	clean := filepath.Clean(path)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()
	for _, item := range s.data.Recent {
		if item.Path == clean {
			return true
		}
	}
	return false
}

// SetRecentGroup updates the GroupID of the recent item matching path, or
// prepends fallback with groupID if not yet in Recent.
func (s *PrefsStore) SetRecentGroup(path, groupID string, fallback *office.Doc) Prefs {
	if s == nil {
		return Prefs{}
	}
	path = strings.TrimSpace(path)
	groupID = strings.TrimSpace(groupID)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()
	if path == "" {
		return s.copyLocked()
	}
	path = filepath.Clean(path)

	for i := range s.data.Recent {
		if s.data.Recent[i].Path == path {
			s.data.Recent[i].GroupID = groupID
			s.data.Recent = capRecentItems(s.data.Recent)
			s.persistLocked()
			return s.copyLocked()
		}
	}

	if fallback != nil && filepath.Clean(fallback.Path) == path {
		name := fallback.Name
		if name == "" {
			name = filepath.Base(path)
		}
		recent := make([]RecentItem, 0, len(s.data.Recent)+1)
		recent = append(recent, RecentItem{
			Path:     path,
			Name:     name,
			Kind:     fallback.Kind,
			OpenedAt: time.Now().UnixMilli(),
			GroupID:  groupID,
		})
		recent = append(recent, s.data.Recent...)
		s.data.Recent = capRecentItems(recent)
		s.persistLocked()
	}
	return s.copyLocked()
}

func (s *PrefsStore) hasGroup(groupsFn func(*Prefs) *[]RecentDocGroup, id string) bool {
	if s == nil {
		return false
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()
	return findPrefGroupIndex(*groupsFn(&s.data), id) >= 0
}

func (s *PrefsStore) createGroup(groupsFn func(*Prefs) *[]RecentDocGroup, prefix, name, color string) (RecentDocGroup, Prefs, error) {
	if s == nil {
		return RecentDocGroup{}, Prefs{}, ErrInvalidGroup
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	grp, err := createPrefGroup(groupsFn(&s.data), prefix, name, color)
	if err != nil {
		return RecentDocGroup{}, Prefs{}, err
	}
	s.persistLocked()
	return grp, s.copyLocked(), nil
}

func (s *PrefsStore) updateGroup(groupsFn func(*Prefs) *[]RecentDocGroup, id string, name, color *string) (RecentDocGroup, Prefs, error) {
	if s == nil {
		return RecentDocGroup{}, Prefs{}, ErrGroupNotFound
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	grp, err := updatePrefGroup(groupsFn(&s.data), id, name, color)
	if err != nil {
		return RecentDocGroup{}, Prefs{}, err
	}
	s.persistLocked()
	return grp, s.copyLocked(), nil
}

func recentGroupsPtr(p *Prefs) *[]RecentDocGroup {
	return &p.RecentGroups
}

func recentFolderGroupsPtr(p *Prefs) *[]RecentDocGroup {
	return &p.RecentFolderGroups
}

// HasRecentGroup reports whether a local document group with id exists.
func (s *PrefsStore) HasRecentGroup(id string) bool {
	return s.hasGroup(recentGroupsPtr, id)
}

// CreateRecentGroup creates a new local RecentDocGroup with a "dg-" ID.
func (s *PrefsStore) CreateRecentGroup(name, color string) (RecentDocGroup, Prefs, error) {
	return s.createGroup(recentGroupsPtr, "dg-", name, color)
}

// UpdateRecentGroup renames or recolors an existing RecentDocGroup.
func (s *PrefsStore) UpdateRecentGroup(id string, name, color *string) (RecentDocGroup, Prefs, error) {
	return s.updateGroup(recentGroupsPtr, id, name, color)
}

// DeleteRecentGroup removes a local group and clears GroupID on matching recent items.
func (s *PrefsStore) DeleteRecentGroup(id string) (Prefs, error) {
	if s == nil {
		return Prefs{}, ErrGroupNotFound
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return Prefs{}, ErrGroupNotFound
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	if err := deletePrefGroup(&s.data.RecentGroups, id); err != nil {
		return Prefs{}, err
	}
	for i := range s.data.Recent {
		if s.data.Recent[i].GroupID == id {
			s.data.Recent[i].GroupID = ""
		}
	}
	s.persistLocked()
	return s.copyLocked(), nil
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

func capRecentFolders(folders []RecentFolder) []RecentFolder {
	kept := make([]RecentFolder, 0, len(folders))
	grouped := 0
	ungrouped := 0
	for _, f := range folders {
		if f.GroupID != "" {
			if grouped >= maxGroupedRecentFolders {
				continue
			}
			grouped++
			kept = append(kept, f)
			continue
		}
		if ungrouped >= maxRecentFolders {
			continue
		}
		ungrouped++
		kept = append(kept, f)
	}
	return kept
}

// AddRecentFolder records path at the top of RecentFolders (deduped by clean Path,
// preserving any GroupID, capped at maxRecentFolders ungrouped and
// maxGroupedRecentFolders grouped) and persists the updated preferences.
func (s *PrefsStore) AddRecentFolder(path string) {
	if s == nil || path == "" {
		return
	}
	clean := filepath.Clean(path)
	name := filepath.Base(clean)

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	existingGroupID := ""
	for _, f := range s.data.RecentFolders {
		if f.Path == clean {
			existingGroupID = f.GroupID
			break
		}
	}

	folders := make([]RecentFolder, 0, len(s.data.RecentFolders)+1)
	folders = append(folders, RecentFolder{
		Path:     clean,
		Name:     name,
		OpenedAt: time.Now().UnixMilli(),
		GroupID:  existingGroupID,
	})
	for _, f := range s.data.RecentFolders {
		if f.Path == clean {
			continue
		}
		folders = append(folders, f)
	}
	s.data.RecentFolders = capRecentFolders(folders)
	s.persistLocked()
}

func (s *PrefsStore) hasRecentFolder(path string) bool {
	if s == nil || path == "" {
		return false
	}
	clean := filepath.Clean(path)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()
	for _, f := range s.data.RecentFolders {
		if f.Path == clean {
			return true
		}
	}
	return false
}

// SetRecentFolderGroup updates the GroupID of the recent folder matching path,
// or prepends a new RecentFolder with groupID if absent.
func (s *PrefsStore) SetRecentFolderGroup(path, groupID string) Prefs {
	if s == nil {
		return Prefs{}
	}
	path = strings.TrimSpace(path)
	groupID = strings.TrimSpace(groupID)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()
	if path == "" {
		return s.copyLocked()
	}
	clean := filepath.Clean(path)

	for i := range s.data.RecentFolders {
		if s.data.RecentFolders[i].Path == clean {
			s.data.RecentFolders[i].GroupID = groupID
			s.data.RecentFolders = capRecentFolders(s.data.RecentFolders)
			s.persistLocked()
			return s.copyLocked()
		}
	}

	folders := make([]RecentFolder, 0, len(s.data.RecentFolders)+1)
	folders = append(folders, RecentFolder{
		Path:     clean,
		Name:     filepath.Base(clean),
		OpenedAt: time.Now().UnixMilli(),
		GroupID:  groupID,
	})
	folders = append(folders, s.data.RecentFolders...)
	s.data.RecentFolders = capRecentFolders(folders)
	s.persistLocked()
	return s.copyLocked()
}

// HasRecentFolderGroup reports whether a local folder group with id exists.
func (s *PrefsStore) HasRecentFolderGroup(id string) bool {
	return s.hasGroup(recentFolderGroupsPtr, id)
}

// CreateRecentFolderGroup creates a new local folder RecentDocGroup with an "fg-" ID.
func (s *PrefsStore) CreateRecentFolderGroup(name, color string) (RecentDocGroup, Prefs, error) {
	return s.createGroup(recentFolderGroupsPtr, "fg-", name, color)
}

// UpdateRecentFolderGroup renames or recolors an existing folder group.
func (s *PrefsStore) UpdateRecentFolderGroup(id string, name, color *string) (RecentDocGroup, Prefs, error) {
	return s.updateGroup(recentFolderGroupsPtr, id, name, color)
}

// DeleteRecentFolderGroup removes a folder group, clears GroupID on matching
// recent folders, re-caps RecentFolders, and persists.
func (s *PrefsStore) DeleteRecentFolderGroup(id string) (Prefs, error) {
	if s == nil {
		return Prefs{}, ErrGroupNotFound
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return Prefs{}, ErrGroupNotFound
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	if err := deletePrefGroup(&s.data.RecentFolderGroups, id); err != nil {
		return Prefs{}, err
	}
	for i := range s.data.RecentFolders {
		if s.data.RecentFolders[i].GroupID == id {
			s.data.RecentFolders[i].GroupID = ""
		}
	}
	s.data.RecentFolders = capRecentFolders(s.data.RecentFolders)
	s.persistLocked()
	return s.copyLocked(), nil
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
	recentGroups := make([]RecentDocGroup, len(s.data.RecentGroups))
	copy(recentGroups, s.data.RecentGroups)
	sortRecentGroups(recentGroups)
	recentFolders := make([]RecentFolder, len(s.data.RecentFolders))
	copy(recentFolders, s.data.RecentFolders)
	recentFolderGroups := make([]RecentDocGroup, len(s.data.RecentFolderGroups))
	copy(recentFolderGroups, s.data.RecentFolderGroups)
	sortRecentGroups(recentFolderGroups)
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
		RecentGroups:            recentGroups,
		RecentFolders:           recentFolders,
		RecentFolderGroups:      recentFolderGroups,
		SidebarSide:             s.data.SidebarSide,
		SidebarWidth:            s.data.SidebarWidth,
		OutlineWidth:            s.data.OutlineWidth,
		SidebarOpen:             s.data.SidebarOpen,
		SidebarMode:             s.data.SidebarMode,
		WebHistoryRetentionDays: s.data.WebHistoryRetentionDays,
		ExcerptBookPath:         s.data.ExcerptBookPath,
		DefaultExcerptBookPath:  s.defaultExcerptBookPathLocked(),
		ExcerptPlainText:        s.data.ExcerptPlainText,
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
	if s.data.RecentGroups == nil {
		s.data.RecentGroups = []RecentDocGroup{}
	}
	if s.data.RecentFolders == nil {
		s.data.RecentFolders = []RecentFolder{}
	}
	if s.data.RecentFolderGroups == nil {
		s.data.RecentFolderGroups = []RecentDocGroup{}
	}
	persisted := s.data
	persisted.DefaultExcerptBookPath = ""
	b, err := json.MarshalIndent(persisted, "", "  ")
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
