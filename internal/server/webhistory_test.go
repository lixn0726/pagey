package server

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
	"time"
)

func TestWebHistoryStoreRecordAndDedup(t *testing.T) {
	loc := time.FixedZone("CST", 8*3600)
	curTime := time.Date(2026, 12, 7, 10, 0, 0, 0, loc)

	path := filepath.Join(t.TempDir(), "webhistory.json")
	store := NewWebHistoryStore(path, 7)
	store.nowFunc = func() time.Time { return curTime }

	// Invalid URL returns error.
	if _, _, _, err := store.Record(RecordWebHistoryReq{URL: "javascript:alert(1)"}); err == nil {
		t.Fatalf("expected error for invalid URL")
	}

	// Transient/auth URL is skipped without persisting.
	entry, ret, skipped, err := store.Record(RecordWebHistoryReq{URL: "https://login.feishu.cn/oauth2"})
	if err != nil || !skipped || entry != nil || ret != 7 {
		t.Fatalf("transient record = (%+v, %d, %v, %v), want (nil, 7, true, nil)", entry, ret, skipped, err)
	}

	// First visit on day 1 with placeholder title falls back to host.
	e1, ret, skipped, err := store.Record(RecordWebHistoryReq{
		URL:   "https://docs.qq.com/sheet/abc?utm_source=wx",
		Title: "加载中...",
	})
	if err != nil || skipped || e1 == nil || ret != 7 {
		t.Fatalf("first record = (%+v, %d, %v, %v)", e1, ret, skipped, err)
	}
	if e1.Day != "2026-12-07" || e1.VisitCount != 1 || e1.Title != "docs.qq.com" || e1.Provider != "tencent" {
		t.Fatalf("unexpected first entry: %+v", e1)
	}

	// UpdateTitleOnly backfills title without incrementing VisitCount or changing VisitedAt.
	firstVisitedAt := e1.VisitedAt
	curTime = curTime.Add(5 * time.Minute)
	e1Title, _, skipped, err := store.Record(RecordWebHistoryReq{
		URL:             "https://docs.qq.com/sheet/abc/",
		Title:           "Q4 Budget Sheet",
		UpdateTitleOnly: true,
	})
	if err != nil || skipped || e1Title == nil {
		t.Fatalf("title backfill = (%+v, %v, %v)", e1Title, skipped, err)
	}
	if e1Title.ID != e1.ID || e1Title.Title != "Q4 Budget Sheet" || e1Title.VisitCount != 1 || e1Title.VisitedAt != firstVisitedAt {
		t.Fatalf("unexpected title-only update: %+v (want VisitCount=1 VisitedAt=%d)", e1Title, firstVisitedAt)
	}

	// Second real visit on same day increments VisitCount and updates VisitedAt, keeps real title if new title is placeholder.
	curTime = curTime.Add(10 * time.Minute)
	e1Again, _, skipped, err := store.Record(RecordWebHistoryReq{
		URL:   "docs.qq.com/sheet/abc?from=timeline",
		Title: "Loading...",
	})
	if err != nil || skipped || e1Again == nil {
		t.Fatalf("second visit = (%+v, %v, %v)", e1Again, skipped, err)
	}
	if e1Again.ID != e1.ID || e1Again.VisitCount != 2 || e1Again.Title != "Q4 Budget Sheet" || e1Again.VisitedAt != curTime.UnixMilli() {
		t.Fatalf("unexpected second visit entry: %+v", e1Again)
	}

	// UpdateTitleOnly when entry does not exist on that day creates a new entry with VisitCount=1.
	eCreatedByTitle, _, skipped, err := store.Record(RecordWebHistoryReq{
		URL:             "https://acme.feishu.cn/docx/xyz",
		Title:           "Architecture Spec",
		UpdateTitleOnly: true,
	})
	if err != nil || skipped || eCreatedByTitle == nil {
		t.Fatalf("UpdateTitleOnly create = (%+v, %v, %v)", eCreatedByTitle, skipped, err)
	}
	if eCreatedByTitle.VisitCount != 1 || eCreatedByTitle.Title != "Architecture Spec" || eCreatedByTitle.Provider != "feishu" {
		t.Fatalf("unexpected UpdateTitleOnly created entry: %+v", eCreatedByTitle)
	}

	// Same URL on next calendar day creates a distinct per-day entry with VisitCount=1.
	curTime = curTime.Add(24 * time.Hour)
	eNextDay, _, skipped, err := store.Record(RecordWebHistoryReq{
		URL:   "https://docs.qq.com/sheet/abc",
		Title: "Q4 Budget Sheet",
	})
	if err != nil || skipped || eNextDay == nil {
		t.Fatalf("next day visit = (%+v, %v, %v)", eNextDay, skipped, err)
	}
	if eNextDay.Day != "2026-12-08" || eNextDay.ID == e1.ID || eNextDay.VisitCount != 1 {
		t.Fatalf("unexpected next-day entry: %+v (day1 ID=%s)", eNextDay, e1.ID)
	}

	snap := store.Get()
	if len(snap.Entries) != 3 {
		t.Fatalf("len(Entries) = %d, want 3", len(snap.Entries))
	}
}

func TestWebHistoryRetentionPruning(t *testing.T) {
	loc := time.FixedZone("CST", 8*3600)
	base := time.Date(2026, 12, 1, 9, 0, 0, 0, loc)
	curTime := base

	path := filepath.Join(t.TempDir(), "webhistory.json")
	store := NewWebHistoryStore(path, 7)
	store.nowFunc = func() time.Time { return curTime }

	// Record one visit per day for 8 consecutive days: Dec 1 .. Dec 8.
	for d := 0; d < 8; d++ {
		curTime = base.AddDate(0, 0, d)
		_, _, _, err := store.Record(RecordWebHistoryReq{
			URL:   "https://example.com/day",
			Title: curTime.Format("2006-01-02"),
		})
		if err != nil {
			t.Fatalf("day %d record error: %v", d, err)
		}
	}

	// On Dec 8 with 7-day retention: Dec 2..Dec 8 (7 days) kept, Dec 1 pruned.
	snap := store.Get()
	if snap.RetentionDays != 7 || len(snap.Entries) != 7 {
		t.Fatalf("7-day snap = (retention=%d, len=%d), want (7, 7)", snap.RetentionDays, len(snap.Entries))
	}
	if snap.Entries[0].Day != "2026-12-08" || snap.Entries[len(snap.Entries)-1].Day != "2026-12-02" {
		t.Fatalf("7-day range = [%s .. %s], want [2026-12-08 .. 2026-12-02]",
			snap.Entries[0].Day, snap.Entries[len(snap.Entries)-1].Day)
	}

	// Switching to 3-day retention prunes immediately: keeps Dec 6, Dec 7, Dec 8.
	snap3 := store.SetRetentionDays(3)
	if snap3.RetentionDays != 3 || len(snap3.Entries) != 3 {
		t.Fatalf("3-day snap = (retention=%d, len=%d), want (3, 3)", snap3.RetentionDays, len(snap3.Entries))
	}
	wantDays := []string{"2026-12-08", "2026-12-07", "2026-12-06"}
	for i, want := range wantDays {
		if snap3.Entries[i].Day != want {
			t.Fatalf("entry[%d].Day = %s, want %s", i, snap3.Entries[i].Day, want)
		}
	}

	// Reload from disk with retention=3 verifies pruning was persisted.
	reloaded := NewWebHistoryStore(path, 3)
	reloaded.nowFunc = func() time.Time { return curTime }
	snapReload := reloaded.Get()
	if len(snapReload.Entries) != 3 {
		t.Fatalf("reloaded len = %d, want 3", len(snapReload.Entries))
	}
}

func TestWebHistoryDeleteAndReloadPersistence(t *testing.T) {
	loc := time.FixedZone("CST", 8*3600)
	day1 := time.Date(2026, 12, 6, 11, 0, 0, 0, loc)
	day2 := time.Date(2026, 12, 7, 11, 0, 0, 0, loc)
	curTime := day1

	path := filepath.Join(t.TempDir(), "webhistory.json")
	store := NewWebHistoryStore(path, 7)
	store.nowFunc = func() time.Time { return curTime }

	e1, _, _, err := store.Record(RecordWebHistoryReq{URL: "https://example.com/1", Title: "One"})
	if err != nil {
		t.Fatal(err)
	}
	curTime = day1.Add(time.Minute)
	e2, _, _, err := store.Record(RecordWebHistoryReq{URL: "https://example.com/2", Title: "Two"})
	if err != nil {
		t.Fatal(err)
	}
	curTime = day2
	e3, _, _, err := store.Record(RecordWebHistoryReq{URL: "https://example.com/3", Title: "Three"})
	if err != nil {
		t.Fatal(err)
	}
	curTime = day2.Add(time.Minute)
	if _, _, _, err := store.Record(RecordWebHistoryReq{URL: "https://example.com/4", Title: "Four"}); err != nil {
		t.Fatal(err)
	}

	// Delete single entry.
	snap := store.Delete(e1.ID, "", false)
	if len(snap.Entries) != 3 {
		t.Fatalf("after single delete len = %d, want 3", len(snap.Entries))
	}
	for _, e := range snap.Entries {
		if e.ID == e1.ID {
			t.Fatalf("deleted entry %s still present", e1.ID)
		}
	}

	// Delete entire day (day2 -> removes e3 and e4, leaves e2 on day1).
	snap = store.Delete("", "2026-12-07", false)
	if len(snap.Entries) != 1 || snap.Entries[0].ID != e2.ID || snap.Entries[0].ID == e3.ID {
		t.Fatalf("after day delete entries = %+v, want only %s", snap.Entries, e2.ID)
	}

	// Verify persistence across reload.
	reloaded := NewWebHistoryStore(path, 7)
	reloaded.nowFunc = func() time.Time { return curTime }
	snapReload := reloaded.Get()
	if len(snapReload.Entries) != 1 || snapReload.Entries[0].ID != e2.ID {
		t.Fatalf("reloaded after day delete = %+v", snapReload.Entries)
	}

	// Clear all and verify persistence across reload.
	snap = reloaded.Delete("", "", true)
	if len(snap.Entries) != 0 {
		t.Fatalf("after clear all len = %d, want 0", len(snap.Entries))
	}
	reloaded2 := NewWebHistoryStore(path, 7)
	reloaded2.nowFunc = func() time.Time { return curTime }
	if got := reloaded2.Get(); len(got.Entries) != 0 || got.Entries == nil {
		t.Fatalf("reloaded after clear all = %+v", got)
	}

	// Defensive backfill when Day is empty on disk.
	raw, err := json.Marshal(webHistoryFile{
		Entries: []WebHistoryEntry{
			{
				ID:           "wh-backfill",
				URL:          "https://example.com/backfill",
				CanonicalURL: "https://example.com/backfill",
				Title:        "Backfill",
				Provider:     "web",
				VisitedAt:    day2.UnixMilli(),
				VisitCount:   1,
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	backfilled := NewWebHistoryStore(path, 7)
	backfilled.nowFunc = func() time.Time { return curTime }
	got := backfilled.Get()
	if len(got.Entries) != 1 || got.Entries[0].Day != "2026-12-07" {
		t.Fatalf("backfilled entries = %+v", got.Entries)
	}
}

func TestWebHistoryAndPrefsRetentionHTTPEndpoints(t *testing.T) {
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	historyPath := filepath.Join(dir, "webhistory.json")

	// Pre-populate webhistory.json with entries from 5 days ago and today so
	// switching prefs retentionDays=3 via POST /api/prefs immediately prunes the older entry.
	now := time.Now()
	fiveDaysAgo := now.AddDate(0, 0, -5)
	seed := webHistoryFile{
		Entries: []WebHistoryEntry{
			{
				ID:           webHistoryEntryID(fiveDaysAgo.Format("2006-01-02"), "https://example.com/old"),
				Day:          fiveDaysAgo.Format("2006-01-02"),
				URL:          "https://example.com/old",
				CanonicalURL: "https://example.com/old",
				Title:        "Old Doc",
				Provider:     "web",
				VisitedAt:    fiveDaysAgo.UnixMilli(),
				VisitCount:   1,
			},
		},
	}
	raw, err := json.Marshal(seed)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(historyPath, raw, 0o644); err != nil {
		t.Fatal(err)
	}

	h := newWithPrefs(dist, false, nil, Hooks{}, prefsPath)

	// Default prefs retention is 7, so 5-day-old entry is visible.
	rec := doJSONReq(t, h, http.MethodGet, "/api/webhistory", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/webhistory = %d %s", rec.Code, rec.Body.String())
	}
	var snap WebHistorySnapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if snap.RetentionDays != 7 || len(snap.Entries) != 1 {
		t.Fatalf("initial snap = %+v", snap)
	}

	// Visit transient URL -> skipped: true.
	rec = doJSONReq(t, h, http.MethodPost, "/api/webhistory/visit", RecordWebHistoryReq{
		URL: "https://sso.example.com/login",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("transient visit = %d %s", rec.Code, rec.Body.String())
	}
	var visitResp struct {
		Entry         *WebHistoryEntry `json:"entry"`
		Skipped       bool             `json:"skipped"`
		RetentionDays int              `json:"retentionDays"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &visitResp); err != nil {
		t.Fatal(err)
	}
	if !visitResp.Skipped || visitResp.Entry != nil || visitResp.RetentionDays != 7 {
		t.Fatalf("transient visit resp = %+v", visitResp)
	}

	// Invalid URL -> 400.
	rec = doJSONReq(t, h, http.MethodPost, "/api/webhistory/visit", RecordWebHistoryReq{URL: "file:///etc/passwd"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid visit status = %d, want 400", rec.Code)
	}

	// Visit real URL -> recorded.
	rec = doJSONReq(t, h, http.MethodPost, "/api/webhistory/visit", RecordWebHistoryReq{
		URL:   "https://www.notion.so/roadmap?utm_medium=share",
		Title: "Product Roadmap",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("visit = %d %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &visitResp); err != nil {
		t.Fatal(err)
	}
	if visitResp.Skipped || visitResp.Entry == nil || visitResp.Entry.Provider != "notion" || visitResp.Entry.Title != "Product Roadmap" {
		t.Fatalf("visit resp = %+v", visitResp)
	}

	// Invalid webHistoryRetentionDays (e.g. 5) is ignored, stays 7.
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"webHistoryRetentionDays": 5})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs invalid retention = %d %s", rec.Code, rec.Body.String())
	}
	var prefsResp Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &prefsResp); err != nil {
		t.Fatal(err)
	}
	if prefsResp.WebHistoryRetentionDays != 7 {
		t.Fatalf("prefs retention after invalid update = %d, want 7", prefsResp.WebHistoryRetentionDays)
	}

	// Valid webHistoryRetentionDays=3 persists in prefs AND immediately prunes 5-day-old history entry.
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"webHistoryRetentionDays": 3})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs retention=3 = %d %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &prefsResp); err != nil {
		t.Fatal(err)
	}
	if prefsResp.WebHistoryRetentionDays != 3 {
		t.Fatalf("prefs retention = %d, want 3", prefsResp.WebHistoryRetentionDays)
	}

	rec = doJSONReq(t, h, http.MethodGet, "/api/webhistory", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/webhistory after retention=3 = %d %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if snap.RetentionDays != 3 || len(snap.Entries) != 1 || snap.Entries[0].ID != visitResp.Entry.ID {
		t.Fatalf("snap after retention=3 = %+v", snap)
	}

	// Delete via POST /api/webhistory/delete.
	rec = doJSONReq(t, h, http.MethodPost, "/api/webhistory/delete", map[string]any{
		"id": visitResp.Entry.ID,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/webhistory/delete = %d %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if len(snap.Entries) != 0 || snap.RetentionDays != 3 {
		t.Fatalf("snap after delete = %+v", snap)
	}

	// Recreate server from same prefsPath to verify both prefs retention=3 and pruned webhistory persisted.
	h2 := newWithPrefs(dist, false, nil, Hooks{}, prefsPath)
	rec = doJSONReq(t, h2, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs = %d %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &prefsResp); err != nil {
		t.Fatal(err)
	}
	if prefsResp.WebHistoryRetentionDays != 3 {
		t.Fatalf("reloaded prefs retention = %d, want 3", prefsResp.WebHistoryRetentionDays)
	}
	rec = doJSONReq(t, h2, http.MethodGet, "/api/webhistory", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/webhistory reloaded = %d %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil {
		t.Fatal(err)
	}
	if snap.RetentionDays != 3 || len(snap.Entries) != 0 {
		t.Fatalf("reloaded webhistory = %+v", snap)
	}
}
