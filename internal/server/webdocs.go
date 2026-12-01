package server

import (
	"crypto/rand"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const maxUncategorizedWebDocs = 300

var (
	ErrInvalidWebURL  = errors.New("invalid http/https URL")
	ErrTransientURL   = errors.New("transient or auth URL is not recorded")
	ErrWebDocNotFound = errors.New("web doc not found")
	ErrGroupNotFound  = errors.New("web doc group not found")
	ErrGroupExists    = errors.New("web doc group already exists")
	ErrInvalidGroup   = errors.New("invalid web doc group")
	ErrInvalidColor   = errors.New("invalid web doc group color")
)

var bareHostPathRe = regexp.MustCompile(`^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(/.*)?$`)

var trackingQueryParams = map[string]struct{}{
	"from":           {},
	"fromscene":      {},
	"share_source":   {},
	"share_token":    {},
	"source":         {},
	"spm":            {},
	"timestamp":      {},
	"nonce":          {},
	"_t":             {},
	"ref":            {},
	"cb":             {},
	"login_redirect": {},
	"code":           {},
	"state":          {},
}

var validGroupColors = map[string]struct{}{
	"":       {},
	"blue":   {},
	"green":  {},
	"amber":  {},
	"purple": {},
	"rose":   {},
	"slate":  {},
}

// WebDocGroup organizes saved web documents into user-defined folders/groups.
type WebDocGroup struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Color     string `json:"color,omitempty"`
	CreatedAt int64  `json:"createdAt"`
	Order     int    `json:"order"`
}

// WebDocItem represents an online document or web page recorded in the library.
type WebDocItem struct {
	ID             string   `json:"id"`
	URL            string   `json:"url"`
	CanonicalURL   string   `json:"canonicalUrl"`
	Title          string   `json:"title"`
	Alias          string   `json:"alias,omitempty"`
	Provider       string   `json:"provider"`
	GroupID        string   `json:"groupId,omitempty"`
	Tags           []string `json:"tags"`
	Note           string   `json:"note,omitempty"`
	Pinned         bool     `json:"pinned,omitempty"`
	VisitCount     int      `json:"visitCount"`
	FirstVisitedAt int64    `json:"firstVisitedAt"`
	LastVisitedAt  int64    `json:"lastVisitedAt"`
}

// WebDocsLibrary holds all persisted groups and web doc items.
type WebDocsLibrary struct {
	Groups []WebDocGroup `json:"groups"`
	Items  []WebDocItem  `json:"items"`
}

// VisitWebDocReq describes a visit or title update for a web document.
type VisitWebDocReq struct {
	URL             string   `json:"url"`
	Title           string   `json:"title,omitempty"`
	Alias           string   `json:"alias,omitempty"`
	GroupID         string   `json:"groupId,omitempty"`
	GroupName       string   `json:"groupName,omitempty"`
	Tags            []string `json:"tags,omitempty"`
	Note            string   `json:"note,omitempty"`
	Pinned          bool     `json:"pinned,omitempty"`
	UpdateTitleOnly bool     `json:"updateTitleOnly,omitempty"`
}

// UpdateWebDocReq specifies pointer fields to patch on an existing WebDocItem.
type UpdateWebDocReq struct {
	ID      string    `json:"id"`
	Title   *string   `json:"title,omitempty"`
	Alias   *string   `json:"alias,omitempty"`
	GroupID *string   `json:"groupId,omitempty"`
	Tags    *[]string `json:"tags,omitempty"`
	Note    *string   `json:"note,omitempty"`
	Pinned  *bool     `json:"pinned,omitempty"`
}

// NormalizeWebURL validates and normalizes raw into a cleaned URL and a
// deterministic canonical URL suitable for deduplication.
func NormalizeWebURL(raw string) (cleaned, canonical string, err error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", "", ErrInvalidWebURL
	}
	if !strings.Contains(s, "://") && bareHostPathRe.MatchString(s) {
		s = "https://" + s
	}

	u, err := url.Parse(s)
	if err != nil {
		return "", "", ErrInvalidWebURL
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", "", ErrInvalidWebURL
	}
	hostname := strings.ToLower(u.Hostname())
	if hostname == "" {
		return "", "", ErrInvalidWebURL
	}

	cleanU := *u
	cleanU.Scheme = scheme
	cleanU.Host = formatHostPort(hostname, u.Port())
	cleaned = cleanU.String()

	canonU := *u
	canonU.Scheme = scheme
	port := u.Port()
	if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
		port = ""
	}
	canonU.Host = formatHostPort(hostname, port)
	if canonU.Path != "/" {
		canonU.Path = strings.TrimRight(canonU.Path, "/")
		if canonU.RawPath != "" && canonU.RawPath != "/" {
			canonU.RawPath = strings.TrimRight(canonU.RawPath, "/")
		}
	}

	if canonU.RawQuery != "" {
		origQuery := canonU.Query()
		filtered := make(url.Values)
		for k, vals := range origQuery {
			lk := strings.ToLower(k)
			if strings.HasPrefix(lk, "utm_") {
				continue
			}
			if _, drop := trackingQueryParams[lk]; drop {
				continue
			}
			copied := make([]string, len(vals))
			copy(copied, vals)
			filtered[k] = copied
		}
		canonU.RawQuery = filtered.Encode()
	}

	if !strings.HasPrefix(canonU.Fragment, "/") {
		canonU.Fragment = ""
		canonU.RawFragment = ""
	}

	canonical = canonU.String()
	return cleaned, canonical, nil
}

func formatHostPort(hostname, port string) string {
	if strings.Contains(hostname, ":") {
		hostname = "[" + hostname + "]"
	}
	if port != "" {
		return hostname + ":" + port
	}
	return hostname
}

// DetectWebProvider identifies known online doc providers from a URL's host.
func DetectWebProvider(rawURL string) string {
	s := strings.TrimSpace(rawURL)
	if s == "" {
		return "web"
	}
	if !strings.Contains(s, "://") && bareHostPathRe.MatchString(s) {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil {
		return "web"
	}
	host := strings.ToLower(u.Hostname())
	if host == "" {
		return "web"
	}

	switch {
	case hasHostSuffix(host, "kdocs.cn", "wps.cn", "wps.com"):
		return "kdocs"
	case hasHostSuffix(host, "feishu.cn", "feishu.net", "larksuite.com", "larkoffice.com"):
		return "feishu"
	case hasHostSuffix(host, "dingtalk.com"):
		return "dingtalk"
	case hasHostSuffix(host, "docs.qq.com", "doc.weixin.qq.com"):
		return "tencent"
	case hasHostSuffix(host, "notion.so", "notion.site"):
		return "notion"
	case hasHostSuffix(host, "yuque.com"):
		return "yuque"
	case hasHostSuffix(host, "docs.google.com", "sheets.google.com", "slides.google.com", "drive.google.com"):
		return "google"
	default:
		return "web"
	}
}

func hasHostSuffix(host string, suffixes ...string) bool {
	for _, s := range suffixes {
		if host == s || strings.HasSuffix(host, "."+s) {
			return true
		}
	}
	return false
}

// IsAuthOrTransientURL reports whether rawURL is a transient blank/auth/SSO URL
// that should not be persisted into the online docs library.
func IsAuthOrTransientURL(rawURL string) bool {
	s := strings.TrimSpace(rawURL)
	if s == "" {
		return false
	}
	lower := strings.ToLower(s)
	if strings.HasPrefix(lower, "about:") {
		return true
	}
	u, err := url.Parse(s)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	if host == "open.weixin.qq.com" {
		return true
	}
	for _, prefix := range []string{"account.", "accounts.", "login.", "passport.", "sso.", "auth.", "oauth."} {
		if strings.HasPrefix(host, prefix) {
			return true
		}
	}
	path := strings.ToLower(u.Path)
	for _, seg := range []string{"/passport/", "/singlesign", "/singlesso", "/oauth/authorize"} {
		if strings.Contains(path, seg) {
			return true
		}
	}
	return false
}

// IsPlaceholderTitle reports whether title is empty, a raw URL, or a generic
// browser loading/login placeholder.
func IsPlaceholderTitle(title string) bool {
	t := strings.TrimSpace(title)
	if t == "" {
		return true
	}
	lower := strings.ToLower(t)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		return true
	}
	if lower == "about:blank" {
		return true
	}
	base := strings.TrimSpace(strings.TrimRight(lower, ".…"))
	switch base {
	case "", "about:blank", "加载中", "loading", "登录", "安全验证", "跳转中", "sign in":
		return true
	default:
		return false
	}
}

// WebDocsStore manages concurrency-safe read/write access to WebDocsLibrary on disk.
type WebDocsStore struct {
	mu          sync.Mutex
	filePath    string
	data        WebDocsLibrary
	lastModTime time.Time
	lastSize    int64
	loaded      bool
}

// NewWebDocsStore creates a WebDocsStore backed by path (or in-memory if empty).
func NewWebDocsStore(path string) *WebDocsStore {
	s := &WebDocsStore{
		filePath: path,
		data: WebDocsLibrary{
			Groups: []WebDocGroup{},
			Items:  []WebDocItem{},
		},
	}
	s.reloadLocked()
	return s
}

func webDocItemID(canonicalURL string) string {
	sum := sha1.Sum([]byte(canonicalURL))
	return "wd-" + hex.EncodeToString(sum[:])[:12]
}

func newWebDocGroupID(name string) string {
	var b [6]byte
	if _, err := rand.Read(b[:]); err == nil {
		return "wg-" + hex.EncodeToString(b[:])
	}
	sum := sha1.Sum([]byte(fmt.Sprintf("%s-%d", name, time.Now().UnixNano())))
	return "wg-" + hex.EncodeToString(sum[:])[:12]
}

func validGroupColor(color string) bool {
	_, ok := validGroupColors[color]
	return ok
}

func normalizeTags(tags []string) []string {
	if len(tags) == 0 {
		return []string{}
	}
	seen := make(map[string]struct{}, len(tags))
	out := make([]string, 0, len(tags))
	for _, raw := range tags {
		t := strings.TrimSpace(raw)
		if t == "" {
			continue
		}
		if _, dup := seen[t]; dup {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
	}
	return out
}

func mergeTags(existing, extra []string) []string {
	if len(extra) == 0 {
		return normalizeTags(existing)
	}
	combined := make([]string, 0, len(existing)+len(extra))
	combined = append(combined, existing...)
	combined = append(combined, extra...)
	return normalizeTags(combined)
}

func normalizeWebDocsLibrary(lib *WebDocsLibrary) {
	if lib.Groups == nil {
		lib.Groups = []WebDocGroup{}
	}
	groupIDs := make(map[string]struct{}, len(lib.Groups))
	for i := range lib.Groups {
		if !validGroupColor(lib.Groups[i].Color) {
			lib.Groups[i].Color = ""
		}
		groupIDs[lib.Groups[i].ID] = struct{}{}
	}
	if lib.Items == nil {
		lib.Items = []WebDocItem{}
	}
	for i := range lib.Items {
		lib.Items[i].Tags = normalizeTags(lib.Items[i].Tags)
		if lib.Items[i].GroupID != "" {
			if _, ok := groupIDs[lib.Items[i].GroupID]; !ok {
				lib.Items[i].GroupID = ""
			}
		}
	}
}

func isUncategorizedWebDoc(item WebDocItem) bool {
	return item.GroupID == "" && !item.Pinned && len(item.Tags) == 0 && item.Note == ""
}

func defaultTitleForURL(cleaned string) string {
	u, err := url.Parse(cleaned)
	if err != nil || u.Host == "" {
		return cleaned
	}
	return u.Host
}

func (s *WebDocsStore) reloadLocked() {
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
	var loaded WebDocsLibrary
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return
	}
	normalizeWebDocsLibrary(&loaded)
	s.data = loaded
	s.lastModTime = info.ModTime()
	s.lastSize = info.Size()
	s.loaded = true
}

func (s *WebDocsStore) persistLocked() {
	normalizeWebDocsLibrary(&s.data)
	if s.filePath == "" {
		return
	}
	dir := filepath.Dir(s.filePath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		log.Printf("goffice: mkdir webdocs %q: %v", dir, err)
		return
	}
	b, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		log.Printf("goffice: marshal webdocs: %v", err)
		return
	}
	tmp, err := os.CreateTemp(dir, "webdocs-*.tmp")
	if err != nil {
		log.Printf("goffice: create temp webdocs: %v", err)
		return
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(tmpPath)
		log.Printf("goffice: write temp webdocs: %v", err)
		return
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpPath)
		log.Printf("goffice: close temp webdocs: %v", err)
		return
	}
	info, statErr := os.Stat(tmpPath)
	if err := os.Rename(tmpPath, s.filePath); err != nil {
		os.Remove(tmpPath)
		log.Printf("goffice: rename webdocs: %v", err)
		return
	}
	if statErr == nil {
		s.lastModTime = info.ModTime()
		s.lastSize = info.Size()
		s.loaded = true
	}
}

func copyWebDocItem(it WebDocItem) WebDocItem {
	tags := make([]string, len(it.Tags))
	copy(tags, it.Tags)
	it.Tags = tags
	return it
}

func (s *WebDocsStore) copyLocked() WebDocsLibrary {
	groups := make([]WebDocGroup, len(s.data.Groups))
	copy(groups, s.data.Groups)
	sort.SliceStable(groups, func(i, j int) bool {
		if groups[i].Order != groups[j].Order {
			return groups[i].Order < groups[j].Order
		}
		if groups[i].CreatedAt != groups[j].CreatedAt {
			return groups[i].CreatedAt < groups[j].CreatedAt
		}
		return groups[i].ID < groups[j].ID
	})

	items := make([]WebDocItem, len(s.data.Items))
	for i, it := range s.data.Items {
		items[i] = copyWebDocItem(it)
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Pinned != items[j].Pinned {
			return items[i].Pinned
		}
		if items[i].LastVisitedAt != items[j].LastVisitedAt {
			return items[i].LastVisitedAt > items[j].LastVisitedAt
		}
		return items[i].ID < items[j].ID
	})

	return WebDocsLibrary{
		Groups: groups,
		Items:  items,
	}
}

func (s *WebDocsStore) findGroupIndexLocked(id string) int {
	for i, g := range s.data.Groups {
		if g.ID == id {
			return i
		}
	}
	return -1
}

func (s *WebDocsStore) findItemIndexLocked(id string) int {
	for i, it := range s.data.Items {
		if it.ID == id {
			return i
		}
	}
	return -1
}

func (s *WebDocsStore) pruneUncategorizedLocked() {
	var uncatIdx []int
	for i, it := range s.data.Items {
		if isUncategorizedWebDoc(it) {
			uncatIdx = append(uncatIdx, i)
		}
	}
	excess := len(uncatIdx) - maxUncategorizedWebDocs
	if excess <= 0 {
		return
	}
	sort.Slice(uncatIdx, func(i, j int) bool {
		a := s.data.Items[uncatIdx[i]]
		b := s.data.Items[uncatIdx[j]]
		if a.LastVisitedAt != b.LastVisitedAt {
			return a.LastVisitedAt < b.LastVisitedAt
		}
		return a.ID < b.ID
	})
	drop := make(map[int]struct{}, excess)
	for i := 0; i < excess; i++ {
		drop[uncatIdx[i]] = struct{}{}
	}
	kept := make([]WebDocItem, 0, len(s.data.Items)-excess)
	for i, it := range s.data.Items {
		if _, remove := drop[i]; remove {
			continue
		}
		kept = append(kept, it)
	}
	s.data.Items = kept
}

// Get returns a sorted deep copy of the web docs library.
func (s *WebDocsStore) Get() WebDocsLibrary {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()
	return s.copyLocked()
}

// RecordVisit records a visit or title-only update for a web document.
func (s *WebDocsStore) RecordVisit(req VisitWebDocReq) (WebDocItem, WebDocsLibrary, error) {
	cleaned, canonical, err := NormalizeWebURL(req.URL)
	if err != nil {
		return WebDocItem{}, WebDocsLibrary{}, err
	}
	if IsAuthOrTransientURL(cleaned) {
		return WebDocItem{}, WebDocsLibrary{}, ErrTransientURL
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	id := webDocItemID(canonical)
	idx := s.findItemIndexLocked(id)

	if req.UpdateTitleOnly {
		if idx < 0 {
			return WebDocItem{}, s.copyLocked(), ErrWebDocNotFound
		}
		s.data.Items[idx].URL = cleaned
		s.data.Items[idx].Provider = DetectWebProvider(cleaned)
		if !IsPlaceholderTitle(req.Title) {
			s.data.Items[idx].Title = strings.TrimSpace(req.Title)
		}
		s.persistLocked()
		return copyWebDocItem(s.data.Items[idx]), s.copyLocked(), nil
	}

	groupID := strings.TrimSpace(req.GroupID)
	if groupID != "" {
		if s.findGroupIndexLocked(groupID) < 0 {
			return WebDocItem{}, WebDocsLibrary{}, ErrGroupNotFound
		}
	} else if groupName := strings.TrimSpace(req.GroupName); groupName != "" {
		for _, g := range s.data.Groups {
			if strings.EqualFold(g.Name, groupName) {
				groupID = g.ID
				break
			}
		}
		if groupID == "" {
			grp := s.appendGroupLocked(groupName, "")
			groupID = grp.ID
		}
	}

	now := time.Now().UnixMilli()
	title := strings.TrimSpace(req.Title)
	alias := strings.TrimSpace(req.Alias)
	note := strings.TrimSpace(req.Note)
	tags := normalizeTags(req.Tags)

	if idx >= 0 {
		it := s.data.Items[idx]
		it.URL = cleaned
		it.CanonicalURL = canonical
		it.Provider = DetectWebProvider(cleaned)
		it.VisitCount++
		it.LastVisitedAt = now
		if !IsPlaceholderTitle(title) {
			it.Title = title
		}
		if alias != "" {
			it.Alias = alias
		}
		if groupID != "" {
			it.GroupID = groupID
		}
		if len(tags) > 0 {
			it.Tags = mergeTags(it.Tags, tags)
		}
		if note != "" {
			it.Note = note
		}
		if req.Pinned {
			it.Pinned = true
		}
		s.data.Items[idx] = it
		s.pruneUncategorizedLocked()
		s.persistLocked()
		return copyWebDocItem(it), s.copyLocked(), nil
	}

	if IsPlaceholderTitle(title) {
		title = defaultTitleForURL(cleaned)
	}
	it := WebDocItem{
		ID:             id,
		URL:            cleaned,
		CanonicalURL:   canonical,
		Title:          title,
		Alias:          alias,
		Provider:       DetectWebProvider(cleaned),
		GroupID:        groupID,
		Tags:           tags,
		Note:           note,
		Pinned:         req.Pinned,
		VisitCount:     1,
		FirstVisitedAt: now,
		LastVisitedAt:  now,
	}
	s.data.Items = append(s.data.Items, it)
	s.pruneUncategorizedLocked()
	s.persistLocked()
	return copyWebDocItem(it), s.copyLocked(), nil
}

// UpdateItem applies partial updates to an existing WebDocItem.
func (s *WebDocsStore) UpdateItem(req UpdateWebDocReq) (WebDocItem, WebDocsLibrary, error) {
	id := strings.TrimSpace(req.ID)
	if id == "" {
		return WebDocItem{}, WebDocsLibrary{}, ErrWebDocNotFound
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	idx := s.findItemIndexLocked(id)
	if idx < 0 {
		return WebDocItem{}, WebDocsLibrary{}, ErrWebDocNotFound
	}

	it := s.data.Items[idx]
	if req.Title != nil {
		t := strings.TrimSpace(*req.Title)
		if t == "" {
			it.Title = defaultTitleForURL(it.URL)
		} else {
			it.Title = t
		}
	}
	if req.Alias != nil {
		it.Alias = strings.TrimSpace(*req.Alias)
	}
	if req.GroupID != nil {
		gid := strings.TrimSpace(*req.GroupID)
		if gid != "" && s.findGroupIndexLocked(gid) < 0 {
			return WebDocItem{}, WebDocsLibrary{}, ErrGroupNotFound
		}
		it.GroupID = gid
	}
	if req.Tags != nil {
		it.Tags = normalizeTags(*req.Tags)
	}
	if req.Note != nil {
		it.Note = strings.TrimSpace(*req.Note)
	}
	if req.Pinned != nil {
		it.Pinned = *req.Pinned
	}

	s.data.Items[idx] = it
	s.pruneUncategorizedLocked()
	s.persistLocked()
	return copyWebDocItem(it), s.copyLocked(), nil
}

// DeleteItem removes a single item by ID.
func (s *WebDocsStore) DeleteItem(id string) (WebDocsLibrary, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return WebDocsLibrary{}, ErrWebDocNotFound
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	idx := s.findItemIndexLocked(id)
	if idx < 0 {
		return WebDocsLibrary{}, ErrWebDocNotFound
	}
	s.data.Items = append(s.data.Items[:idx], s.data.Items[idx+1:]...)
	s.persistLocked()
	return s.copyLocked(), nil
}

// ClearUncategorizedHistory removes only uncategorized, unpinned, untagged,
// unnoted items while preserving curated items.
func (s *WebDocsStore) ClearUncategorizedHistory() (WebDocsLibrary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	kept := make([]WebDocItem, 0, len(s.data.Items))
	for _, it := range s.data.Items {
		if isUncategorizedWebDoc(it) {
			continue
		}
		kept = append(kept, it)
	}
	s.data.Items = kept
	s.persistLocked()
	return s.copyLocked(), nil
}

func (s *WebDocsStore) appendGroupLocked(name, color string) WebDocGroup {
	maxOrder := -1
	for _, g := range s.data.Groups {
		if g.Order > maxOrder {
			maxOrder = g.Order
		}
	}
	grp := WebDocGroup{
		ID:        newWebDocGroupID(name),
		Name:      name,
		Color:     color,
		CreatedAt: time.Now().UnixMilli(),
		Order:     maxOrder + 1,
	}
	s.data.Groups = append(s.data.Groups, grp)
	return grp
}

// CreateGroup creates a new WebDocGroup.
func (s *WebDocsStore) CreateGroup(name, color string) (WebDocGroup, WebDocsLibrary, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return WebDocGroup{}, WebDocsLibrary{}, ErrInvalidGroup
	}
	color = strings.TrimSpace(color)
	if !validGroupColor(color) {
		return WebDocGroup{}, WebDocsLibrary{}, ErrInvalidColor
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	for _, g := range s.data.Groups {
		if strings.EqualFold(g.Name, name) {
			return WebDocGroup{}, WebDocsLibrary{}, ErrGroupExists
		}
	}
	grp := s.appendGroupLocked(name, color)
	s.persistLocked()
	return grp, s.copyLocked(), nil
}

// UpdateGroup renames or recolors an existing WebDocGroup.
func (s *WebDocsStore) UpdateGroup(id string, name, color *string) (WebDocGroup, WebDocsLibrary, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return WebDocGroup{}, WebDocsLibrary{}, ErrGroupNotFound
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	idx := s.findGroupIndexLocked(id)
	if idx < 0 {
		return WebDocGroup{}, WebDocsLibrary{}, ErrGroupNotFound
	}

	grp := s.data.Groups[idx]
	if name != nil {
		trimmed := strings.TrimSpace(*name)
		if trimmed == "" {
			return WebDocGroup{}, WebDocsLibrary{}, ErrInvalidGroup
		}
		for i, g := range s.data.Groups {
			if i != idx && strings.EqualFold(g.Name, trimmed) {
				return WebDocGroup{}, WebDocsLibrary{}, ErrGroupExists
			}
		}
		grp.Name = trimmed
	}
	if color != nil {
		c := strings.TrimSpace(*color)
		if !validGroupColor(c) {
			return WebDocGroup{}, WebDocsLibrary{}, ErrInvalidColor
		}
		grp.Color = c
	}

	s.data.Groups[idx] = grp
	s.persistLocked()
	return grp, s.copyLocked(), nil
}

// DeleteGroup removes a group and clears GroupID on its member items without
// deleting the items themselves.
func (s *WebDocsStore) DeleteGroup(id string) (WebDocsLibrary, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return WebDocsLibrary{}, ErrGroupNotFound
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	idx := s.findGroupIndexLocked(id)
	if idx < 0 {
		return WebDocsLibrary{}, ErrGroupNotFound
	}
	s.data.Groups = append(s.data.Groups[:idx], s.data.Groups[idx+1:]...)
	for i := range s.data.Items {
		if s.data.Items[i].GroupID == id {
			s.data.Items[i].GroupID = ""
		}
	}
	s.persistLocked()
	return s.copyLocked(), nil
}
