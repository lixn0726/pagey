package server

import (
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const maxWebHistoryEntries = 2000

// WebHistoryEntry records a visited URL grouped by calendar day.
type WebHistoryEntry struct {
	ID           string `json:"id"`
	Day          string `json:"day"`
	URL          string `json:"url"`
	CanonicalURL string `json:"canonicalUrl"`
	Title        string `json:"title"`
	Provider     string `json:"provider"`
	VisitedAt    int64  `json:"visitedAt"`
	VisitCount   int    `json:"visitCount"`
}

// WebHistorySnapshot represents the current retention window and sorted history entries.
type WebHistorySnapshot struct {
	RetentionDays int               `json:"retentionDays"`
	Entries       []WebHistoryEntry `json:"entries"`
}

// RecordWebHistoryReq describes a web history visit or title-only backfill.
type RecordWebHistoryReq struct {
	URL             string `json:"url"`
	Title           string `json:"title,omitempty"`
	UpdateTitleOnly bool   `json:"updateTitleOnly,omitempty"`
}

type webHistoryFile struct {
	Entries []WebHistoryEntry `json:"entries"`
}

// WebHistoryStore manages concurrency-safe read/write access to daily web browsing history.
type WebHistoryStore struct {
	mu            sync.Mutex
	filePath      string
	retentionDays int
	entries       []WebHistoryEntry
	lastModTime   time.Time
	lastSize      int64
	loaded        bool
	nowFunc       func() time.Time
}

// NewWebHistoryStore creates a WebHistoryStore backed by path (or in-memory if empty).
func NewWebHistoryStore(path string, retentionDays int) *WebHistoryStore {
	s := &WebHistoryStore{
		filePath:      path,
		retentionDays: normalizeWebHistoryRetentionDays(retentionDays),
		entries:       []WebHistoryEntry{},
		nowFunc:       time.Now,
	}
	s.reloadLocked()
	if s.pruneLocked(s.now()) {
		s.persistLocked()
	}
	return s
}

func webHistoryEntryID(day, canonicalURL string) string {
	sum := sha1.Sum([]byte(day + "\n" + canonicalURL))
	return "wh-" + day + "-" + hex.EncodeToString(sum[:])[:10]
}

func (s *WebHistoryStore) now() time.Time {
	if s.nowFunc != nil {
		return s.nowFunc()
	}
	return time.Now()
}

func (s *WebHistoryStore) reloadLocked() {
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
	var loaded webHistoryFile
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return
	}
	if loaded.Entries == nil {
		loaded.Entries = []WebHistoryEntry{}
	}
	s.entries = loaded.Entries
	s.lastModTime = info.ModTime()
	s.lastSize = info.Size()
	s.loaded = true
}

func (s *WebHistoryStore) persistLocked() {
	if s.entries == nil {
		s.entries = []WebHistoryEntry{}
	}
	if s.filePath == "" {
		return
	}
	dir := filepath.Dir(s.filePath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		log.Printf("goffice: mkdir webhistory %q: %v", dir, err)
		return
	}
	b, err := json.MarshalIndent(webHistoryFile{Entries: s.entries}, "", "  ")
	if err != nil {
		log.Printf("goffice: marshal webhistory: %v", err)
		return
	}
	tmp, err := os.CreateTemp(dir, "webhistory-*.tmp")
	if err != nil {
		log.Printf("goffice: create temp webhistory: %v", err)
		return
	}
	tmpPath := tmp.Name()
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		os.Remove(tmpPath)
		log.Printf("goffice: write temp webhistory: %v", err)
		return
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpPath)
		log.Printf("goffice: close temp webhistory: %v", err)
		return
	}
	info, statErr := os.Stat(tmpPath)
	if err := os.Rename(tmpPath, s.filePath); err != nil {
		os.Remove(tmpPath)
		log.Printf("goffice: rename webhistory: %v", err)
		return
	}
	if statErr == nil {
		s.lastModTime = info.ModTime()
		s.lastSize = info.Size()
		s.loaded = true
	}
}

func (s *WebHistoryStore) pruneLocked(now time.Time) bool {
	loc := now.Location()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	cutoffDay := today.AddDate(0, 0, -(s.retentionDays - 1)).Format("2006-01-02")

	beforeCount := len(s.entries)
	kept := make([]WebHistoryEntry, 0, beforeCount)
	for _, entry := range s.entries {
		if entry.Day == "" {
			entry.Day = time.UnixMilli(entry.VisitedAt).In(loc).Format("2006-01-02")
		}
		if entry.Day >= cutoffDay {
			kept = append(kept, entry)
		}
	}

	sort.SliceStable(kept, func(i, j int) bool {
		if kept[i].VisitedAt != kept[j].VisitedAt {
			return kept[i].VisitedAt > kept[j].VisitedAt
		}
		return kept[i].ID < kept[j].ID
	})
	if len(kept) > maxWebHistoryEntries {
		kept = kept[:maxWebHistoryEntries]
	}

	s.entries = kept
	return len(kept) < beforeCount
}

func (s *WebHistoryStore) snapshotLocked() WebHistorySnapshot {
	entries := make([]WebHistoryEntry, len(s.entries))
	copy(entries, s.entries)
	return WebHistorySnapshot{
		RetentionDays: s.retentionDays,
		Entries:       entries,
	}
}

func (s *WebHistoryStore) findEntryIndexLocked(id string) int {
	for i, entry := range s.entries {
		if entry.ID == id {
			return i
		}
	}
	return -1
}

// Get prunes expired history entries, persists if pruned, and returns a snapshot.
func (s *WebHistoryStore) Get() WebHistorySnapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()
	if s.pruneLocked(s.now()) {
		s.persistLocked()
	}
	return s.snapshotLocked()
}

// SetRetentionDays updates the retention window, prunes expired entries, and persists if pruned.
func (s *WebHistoryStore) SetRetentionDays(days int) WebHistorySnapshot {
	days = normalizeWebHistoryRetentionDays(days)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()
	s.retentionDays = days
	if s.pruneLocked(s.now()) {
		s.persistLocked()
	}
	return s.snapshotLocked()
}

// Record records a URL visit or title backfill for the current calendar day.
func (s *WebHistoryStore) Record(req RecordWebHistoryReq) (*WebHistoryEntry, int, bool, error) {
	cleaned, canonical, err := NormalizeWebURL(req.URL)
	if err != nil {
		return nil, 0, false, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if IsAuthOrTransientURL(cleaned) {
		return nil, s.retentionDays, true, nil
	}
	s.reloadLocked()

	now := s.now()
	day := now.Format("2006-01-02")
	id := webHistoryEntryID(day, canonical)
	idx := s.findEntryIndexLocked(id)

	var entry WebHistoryEntry
	if idx >= 0 {
		entry = s.entries[idx]
		entry.URL = cleaned
		entry.CanonicalURL = canonical
		entry.Provider = DetectWebProvider(cleaned)
		if !IsPlaceholderTitle(req.Title) {
			entry.Title = strings.TrimSpace(req.Title)
		}
		if !req.UpdateTitleOnly {
			entry.VisitCount++
			entry.VisitedAt = now.UnixMilli()
		}
		s.entries[idx] = entry
	} else {
		title := strings.TrimSpace(req.Title)
		if IsPlaceholderTitle(title) {
			title = defaultTitleForURL(cleaned)
		}
		entry = WebHistoryEntry{
			ID:           id,
			Day:          day,
			URL:          cleaned,
			CanonicalURL: canonical,
			Title:        title,
			Provider:     DetectWebProvider(cleaned),
			VisitedAt:    now.UnixMilli(),
			VisitCount:   1,
		}
		s.entries = append(s.entries, entry)
	}

	s.pruneLocked(now)
	s.persistLocked()
	return &entry, s.retentionDays, false, nil
}

// Delete removes entries matching all, day, or id, prunes expired entries, and returns the updated snapshot.
func (s *WebHistoryStore) Delete(id, day string, all bool) WebHistorySnapshot {
	id = strings.TrimSpace(id)
	day = strings.TrimSpace(day)

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reloadLocked()

	changed := false
	if all {
		changed = len(s.entries) > 0
		s.entries = []WebHistoryEntry{}
	} else if day != "" {
		kept := make([]WebHistoryEntry, 0, len(s.entries))
		for _, e := range s.entries {
			if e.Day == day {
				changed = true
				continue
			}
			kept = append(kept, e)
		}
		s.entries = kept
	} else if id != "" {
		kept := make([]WebHistoryEntry, 0, len(s.entries))
		for _, e := range s.entries {
			if e.ID == id {
				changed = true
				continue
			}
			kept = append(kept, e)
		}
		s.entries = kept
	}

	if s.pruneLocked(s.now()) || changed {
		s.persistLocked()
	}
	return s.snapshotLocked()
}
