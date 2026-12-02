package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"

	"goffice/internal/office"
)

func writeTempFile(t *testing.T, dir, name, content string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func doJSONReq(t *testing.T, h http.Handler, method, target string, payload any) *httptest.ResponseRecorder {
	t.Helper()
	var bodyReader *bytes.Reader
	if payload == nil {
		bodyReader = bytes.NewReader(nil)
	} else if raw, ok := payload.(string); ok {
		bodyReader = bytes.NewReader([]byte(raw))
	} else {
		b, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		bodyReader = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, target, bodyReader)
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestPrefsStoreDefaults(t *testing.T) {
	prefsPath := filepath.Join(t.TempDir(), "nested", "prefs.json")
	store := newPrefsStore(prefsPath)

	got := store.Get()
	if got.Theme != "system" {
		t.Fatalf("Theme = %q, want %q", got.Theme, "system")
	}
	if got.Zoom != 100 {
		t.Fatalf("Zoom = %d, want 100", got.Zoom)
	}
	if got.Recent == nil || len(got.Recent) != 0 {
		t.Fatalf("Recent = %#v, want non-nil empty slice", got.Recent)
	}
	b, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"recent":[]`) {
		t.Fatalf("JSON %s must encode recent as [] not null", string(b))
	}
}

func TestPrefsStoreLoadNormalization(t *testing.T) {
	dir := t.TempDir()

	// Invalid theme, zero zoom, null recent.
	p1 := writeTempFile(t, dir, "p1.json", `{"theme":"neon","zoom":0,"recent":null}`)
	s1 := newPrefsStore(p1)
	g1 := s1.Get()
	if g1.Theme != "system" || g1.Zoom != 100 || g1.Recent == nil || len(g1.Recent) != 0 {
		t.Fatalf("normalized p1 = %+v", g1)
	}

	// Out-of-range zoom.
	p2 := writeTempFile(t, dir, "p2.json", `{"theme":"light","zoom":500}`)
	s2 := newPrefsStore(p2)
	g2 := s2.Get()
	if g2.Theme != "light" || g2.Zoom != 100 || g2.Recent == nil {
		t.Fatalf("normalized p2 = %+v", g2)
	}

	// Malformed JSON falls back to defaults.
	p3 := writeTempFile(t, dir, "p3.json", `{not-json`)
	s3 := newPrefsStore(p3)
	g3 := s3.Get()
	if g3.Theme != "system" || g3.Zoom != 100 || g3.Recent == nil {
		t.Fatalf("normalized p3 = %+v", g3)
	}
}

func TestPrefsStoreUpdateAndPersist(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "pagey", "prefs.json")
	store := newPrefsStore(prefsPath)

	dark := "dark"
	z125 := 125
	got := store.Update(&dark, &z125)
	if got.Theme != "dark" || got.Zoom != 125 {
		t.Fatalf("Update dark/125 = %+v", got)
	}

	// Invalid theme ignored, zoom clamped to min/max.
	bogus := "sepia"
	zLow := 20
	got = store.Update(&bogus, &zLow)
	if got.Theme != "dark" || got.Zoom != 75 {
		t.Fatalf("Update bogus/20 = %+v, want dark/75", got)
	}

	zHigh := 300
	got = store.Update(nil, &zHigh)
	if got.Theme != "dark" || got.Zoom != 150 {
		t.Fatalf("Update nil/300 = %+v, want dark/150", got)
	}

	// Verify persistence on reload.
	reloaded := newPrefsStore(prefsPath).Get()
	if reloaded.Theme != "dark" || reloaded.Zoom != 150 {
		t.Fatalf("reloaded = %+v, want dark/150", reloaded)
	}

	// Verify returned slice is a copy.
	f := writeTempFile(t, dir, "a.csv", "a,b\n")
	store.AddRecent(&office.Doc{Path: f, Name: "a.csv", Kind: office.KindCSV})
	c := store.Get()
	c.Recent[0].Name = "mutated"
	if store.Get().Recent[0].Name != "a.csv" {
		t.Fatalf("Get() returned shared slice reference")
	}
}

func TestPrefsStoreAddRecentDedupAndCap(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	store := newPrefsStore(prefsPath)

	// Nil and empty-path docs are ignored.
	store.AddRecent(nil)
	store.AddRecent(&office.Doc{Path: "", Name: "blank.xlsx", Kind: office.KindXLSX})
	if got := store.Get().Recent; len(got) != 0 {
		t.Fatalf("expected 0 recent items, got %d", len(got))
	}

	var paths []string
	for i := 0; i < 22; i++ {
		name := fmt.Sprintf("f%02d.csv", i)
		p := writeTempFile(t, dir, name, "x\n")
		paths = append(paths, p)
		store.AddRecent(&office.Doc{Path: p, Name: name, Kind: office.KindCSV})
	}

	got := store.Get()
	if len(got.Recent) != 20 {
		t.Fatalf("len(Recent) = %d, want 20", len(got.Recent))
	}
	if got.Recent[0].Path != paths[21] || got.Recent[19].Path != paths[2] {
		t.Fatalf("unexpected recent order: first=%s last=%s", got.Recent[0].Path, got.Recent[19].Path)
	}
	if got.Recent[0].OpenedAt <= 0 {
		t.Fatalf("expected positive OpenedAt, got %d", got.Recent[0].OpenedAt)
	}

	// Re-adding paths[4] moves it to index 0 without duplicating or changing cap.
	store.AddRecent(&office.Doc{Path: paths[4], Name: "f04.csv", Kind: office.KindCSV})
	got = store.Get()
	if len(got.Recent) != 20 {
		t.Fatalf("len(Recent) after dedup = %d, want 20", len(got.Recent))
	}
	if got.Recent[0].Path != paths[4] {
		t.Fatalf("Recent[0] = %s, want %s", got.Recent[0].Path, paths[4])
	}
	seen := map[string]int{}
	for _, it := range got.Recent {
		seen[it.Path]++
		if seen[it.Path] > 1 {
			t.Fatalf("duplicate path %s in recent", it.Path)
		}
	}

	// Reload from disk preserves order and items.
	reloaded := newPrefsStore(prefsPath).Get()
	if !reflect.DeepEqual(got.Recent, reloaded.Recent) {
		t.Fatalf("reloaded recent mismatch:\ngot:  %+v\nwant: %+v", reloaded.Recent, got.Recent)
	}
}

func TestPrefsStorePruneMissingAndDir(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	store := newPrefsStore(prefsPath)

	fKeep := writeTempFile(t, dir, "keep.csv", "1\n")
	fGone := writeTempFile(t, dir, "gone.csv", "2\n")
	subDir := filepath.Join(dir, "folder")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}

	store.AddRecent(&office.Doc{Path: fKeep, Name: "keep.csv", Kind: office.KindCSV})
	store.AddRecent(&office.Doc{Path: fGone, Name: "gone.csv", Kind: office.KindCSV})
	store.AddRecent(&office.Doc{Path: subDir, Name: "folder", Kind: office.KindCSV})

	if err := os.Remove(fGone); err != nil {
		t.Fatal(err)
	}

	got := store.Get()
	if len(got.Recent) != 1 || got.Recent[0].Path != fKeep {
		t.Fatalf("pruned Recent = %+v, want only %s", got.Recent, fKeep)
	}

	// Ensure pruned list was saved back to disk.
	reloaded := newPrefsStore(prefsPath).Get()
	if len(reloaded.Recent) != 1 || reloaded.Recent[0].Path != fKeep {
		t.Fatalf("reloaded after prune = %+v, want only %s", reloaded.Recent, fKeep)
	}
}

func TestPrefsStoreRemoveRecent(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	store := newPrefsStore(prefsPath)

	f1 := writeTempFile(t, dir, "one.csv", "1\n")
	f2 := writeTempFile(t, dir, "two.csv", "2\n")
	f3 := writeTempFile(t, dir, "three.csv", "3\n")
	store.AddRecent(&office.Doc{Path: f1, Name: "one.csv", Kind: office.KindCSV})
	store.AddRecent(&office.Doc{Path: f2, Name: "two.csv", Kind: office.KindCSV})
	store.AddRecent(&office.Doc{Path: f3, Name: "three.csv", Kind: office.KindCSV})

	got := store.RemoveRecent(f2, false)
	if len(got.Recent) != 2 || got.Recent[0].Path != f3 || got.Recent[1].Path != f1 {
		t.Fatalf("after remove f2 = %+v", got.Recent)
	}

	got = store.RemoveRecent("", true)
	if got.Recent == nil || len(got.Recent) != 0 {
		t.Fatalf("after remove all = %#v, want empty non-nil slice", got.Recent)
	}

	reloaded := newPrefsStore(prefsPath).Get()
	if len(reloaded.Recent) != 0 {
		t.Fatalf("reloaded after clear = %+v", reloaded.Recent)
	}
}

func TestPrefsStoreEmptyPathFallback(t *testing.T) {
	store := newPrefsStore("")
	light := "light"
	z := 110
	got := store.Update(&light, &z)
	if got.Theme != "light" || got.Zoom != 110 {
		t.Fatalf("empty-path Update = %+v", got)
	}
	f := writeTempFile(t, t.TempDir(), "x.csv", "a\n")
	store.AddRecent(&office.Doc{Path: f, Name: "x.csv", Kind: office.KindCSV})
	if len(store.Get().Recent) != 1 {
		t.Fatalf("expected 1 recent item in memory")
	}
	if len(store.RemoveRecent("", true).Recent) != 0 {
		t.Fatalf("expected 0 recent items after clear")
	}
}

func TestPrefsStoreCrossInstanceReload(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	f1 := writeTempFile(t, dir, "one.csv", "1\n")
	f2 := writeTempFile(t, dir, "two.csv", "2\n")

	s1 := newPrefsStore(prefsPath)
	s2 := newPrefsStore(prefsPath)

	s1.AddRecent(&office.Doc{Path: f1, Name: "one.csv", Kind: office.KindCSV})
	s2.AddRecent(&office.Doc{Path: f2, Name: "two.csv", Kind: office.KindCSV})

	got := s1.Get()
	if len(got.Recent) != 2 || got.Recent[0].Path != f2 || got.Recent[1].Path != f1 {
		t.Fatalf("s1.Get() after s2.AddRecent = %+v, want [%s, %s]", got.Recent, f2, f1)
	}

	dark := "dark"
	updated := s1.Update(&dark, nil)
	if updated.Theme != "dark" || len(updated.Recent) != 2 || updated.Recent[0].Path != f2 || updated.Recent[1].Path != f1 {
		t.Fatalf("s1.Update(&dark, nil) = %+v, want theme=dark and recent=[%s, %s]", updated, f2, f1)
	}

	s2.RemoveRecent(f1, false)
	afterRemove := s1.Get()
	if afterRemove.Theme != "dark" || len(afterRemove.Recent) != 1 || afterRemove.Recent[0].Path != f2 {
		t.Fatalf("s1.Get() after s2.RemoveRecent = %+v, want theme=dark and recent=[%s]", afterRemove, f2)
	}
}

func TestHTTPPrefsAndRecentEndpoints(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	// GET /api/prefs defaults
	rec := doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs status = %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"recent":[]`) {
		t.Fatalf("expected empty array in JSON, got %s", rec.Body.String())
	}
	var p Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.Theme != "system" || p.Zoom != 100 {
		t.Fatalf("prefs = %+v", p)
	}

	// POST /api/prefs
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{
		"theme": "dark",
		"zoom":  130,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.Theme != "dark" || p.Zoom != 130 {
		t.Fatalf("updated prefs = %+v", p)
	}

	// POST /api/prefs clamps zoom and preserves theme
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"zoom": 10})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs clamp status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.Theme != "dark" || p.Zoom != 75 {
		t.Fatalf("clamped prefs = %+v", p)
	}

	// Bad JSON returns 400
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", "{bad")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("bad JSON status = %d, want 400", rec.Code)
	}

	// Opening files adds them to recent
	f1 := writeTempFile(t, dir, "first.csv", "a,b\n1,2\n")
	f2 := writeTempFile(t, dir, "second.csv", "c,d\n3,4\n")
	if r := doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": f1}); r.Code != http.StatusOK {
		t.Fatalf("open f1 status = %d: %s", r.Code, r.Body.String())
	}
	if r := doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": f2}); r.Code != http.StatusOK {
		t.Fatalf("open f2 status = %d: %s", r.Code, r.Body.String())
	}

	rec = doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if len(p.Recent) != 2 || p.Recent[0].Path != f2 || p.Recent[1].Path != f1 {
		t.Fatalf("recent after open = %+v", p.Recent)
	}

	// POST /api/recent/remove one
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/remove", map[string]any{"path": f1})
	if rec.Code != http.StatusOK {
		t.Fatalf("remove one status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if len(p.Recent) != 1 || p.Recent[0].Path != f2 {
		t.Fatalf("recent after remove one = %+v", p.Recent)
	}

	// POST /api/recent/remove all
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/remove", map[string]any{"all": true})
	if rec.Code != http.StatusOK {
		t.Fatalf("remove all status = %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"recent":[]`) {
		t.Fatalf("expected recent:[] after clear, got %s", rec.Body.String())
	}
}

func TestHTTPInitialDocAddsRecent(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	csvPath := writeTempFile(t, dir, "init.csv", "h1,h2\n")
	doc, err := office.Load(csvPath)
	if err != nil {
		t.Fatal(err)
	}
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, doc, Hooks{}, prefsPath)

	rec := doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var p Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if len(p.Recent) != 1 || p.Recent[0].Path != csvPath || p.Recent[0].Name != "init.csv" {
		t.Fatalf("recent = %+v", p.Recent)
	}
}

func TestHTTPTitleEndpoint(t *testing.T) {
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	// Headless mode ignores SetTitle hook but returns 200 {}.
	called := false
	hHeadless := newWithPrefs(dist, true, nil, Hooks{
		SetTitle: func(string) { called = true },
	}, "")
	rec := doJSONReq(t, hHeadless, http.MethodPost, "/api/title", map[string]string{"title": "Ignored"})
	if rec.Code != http.StatusOK || called {
		t.Fatalf("headless title: code=%d called=%v", rec.Code, called)
	}

	// GUI mode dispatches SetTitle via Dispatch hook when provided.
	var dispatched bool
	var gotTitle string
	hDispatch := newWithPrefs(dist, false, nil, Hooks{
		Dispatch: func(fn func()) {
			dispatched = true
			fn()
		},
		SetTitle: func(title string) {
			gotTitle = title
		},
	}, "")
	rec = doJSONReq(t, hDispatch, http.MethodPost, "/api/title", map[string]string{"title": "Budget.xlsx — GOffice"})
	if rec.Code != http.StatusOK || !dispatched || gotTitle != "Budget.xlsx — GOffice" {
		t.Fatalf("dispatched title: code=%d dispatched=%v title=%q", rec.Code, dispatched, gotTitle)
	}

	// GUI mode without Dispatch calls SetTitle directly.
	gotTitle = ""
	hDirect := newWithPrefs(dist, false, nil, Hooks{
		SetTitle: func(title string) {
			gotTitle = title
		},
	}, "")
	rec = doJSONReq(t, hDirect, http.MethodPost, "/api/title", map[string]string{"title": "Direct"})
	if rec.Code != http.StatusOK || gotTitle != "Direct" {
		t.Fatalf("direct title: code=%d title=%q", rec.Code, gotTitle)
	}

	// Bad JSON returns 400.
	rec = doJSONReq(t, hDirect, http.MethodPost, "/api/title", "{bad")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("bad JSON status = %d, want 400", rec.Code)
	}
}

func TestHTTPSaveAndSaveTo(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, office.BlankXLSX(), Hooks{}, prefsPath)

	// /api/save without Path returns needPath:true.
	blank := office.BlankXLSX()
	rec := doJSONReq(t, h, http.MethodPost, "/api/save", blank)
	if rec.Code != http.StatusOK {
		t.Fatalf("save needPath status = %d", rec.Code)
	}
	var needResp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &needResp); err != nil {
		t.Fatal(err)
	}
	if needResp["needPath"] != true {
		t.Fatalf("expected needPath:true, got %+v", needResp)
	}

	// /api/save-to saves blank workbook, returns {name, path}, and adds recent.
	savePath := filepath.Join(dir, "saved-book.xlsx")
	blank.Sheets[0].Cells = [][]office.Cell{{{V: "hello"}}}
	rec = doJSONReq(t, h, http.MethodPost, "/api/save-to", map[string]any{
		"path": savePath,
		"doc":  blank,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("save-to status = %d: %s", rec.Code, rec.Body.String())
	}
	var saveResp struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &saveResp); err != nil {
		t.Fatal(err)
	}
	if saveResp.Name != "saved-book.xlsx" || saveResp.Path != savePath {
		t.Fatalf("save-to resp = %+v", saveResp)
	}

	// /api/save using s.cur.Path saves subsequent edits and returns {name, path}.
	blank.Path = "" // rely on s.cur.Path set by save-to
	blank.Sheets[0].Cells = [][]office.Cell{{{V: "updated"}}}
	rec = doJSONReq(t, h, http.MethodPost, "/api/save", blank)
	if rec.Code != http.StatusOK {
		t.Fatalf("save status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &saveResp); err != nil {
		t.Fatal(err)
	}
	if saveResp.Name != "saved-book.xlsx" || saveResp.Path != savePath {
		t.Fatalf("save resp = %+v", saveResp)
	}

	loaded, err := office.Load(savePath)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Sheets[0].Cells[0][0].V != "updated" {
		t.Fatalf("saved cell = %q, want updated", loaded.Sheets[0].Cells[0][0].V)
	}

	// Confirm recent recorded saved-book.xlsx.
	rec = doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	var p Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if len(p.Recent) != 1 || p.Recent[0].Path != savePath || p.Recent[0].Name != "saved-book.xlsx" {
		t.Fatalf("recent after save = %+v", p.Recent)
	}
}

func TestSpawnArgv(t *testing.T) {
	cases := []struct {
		name     string
		path     string
		isImport bool
		blank    bool
		kind     string
		want     []string
	}{
		{name: "blank default", blank: true, want: []string{"--new"}},
		{name: "blank xlsx", blank: true, kind: "xlsx", want: []string{"--new"}},
		{name: "blank docx", blank: true, kind: "docx", want: []string{"--new-docx"}},
		{name: "blank md", blank: true, kind: office.KindMD, want: []string{"--new-md"}},
		{name: "import", path: "/tmp/a.xlsx", isImport: true, want: []string{"--import", "/tmp/a.xlsx"}},
		{name: "open path", path: "/tmp/a.docx", want: []string{"/tmp/a.docx"}},
		{name: "empty", want: nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := spawnArgv(tc.path, tc.isImport, tc.blank, tc.kind)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}

func TestPendingOpensEndpoint(t *testing.T) {
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	// Nil DrainPendingOpens hook returns 200 {"paths":[],"urls":[]}.
	hNil := newWithPrefs(dist, true, nil, Hooks{}, "")
	rec := doJSONReq(t, hNil, http.MethodGet, "/api/pending-opens", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("nil hook status = %d: %s", rec.Code, rec.Body.String())
	}
	if strings.TrimSpace(rec.Body.String()) != `{"paths":[],"urls":[]}` {
		t.Fatalf("nil hook body = %s, want {\"paths\":[],\"urls\":[]}", rec.Body.String())
	}
	var nilResp struct {
		Paths []string         `json:"paths"`
		URLs  []PendingWebOpen `json:"urls"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &nilResp); err != nil {
		t.Fatal(err)
	}
	if nilResp.Paths == nil || len(nilResp.Paths) != 0 {
		t.Fatalf("nil hook Paths = %#v, want empty non-nil slice", nilResp.Paths)
	}
	if nilResp.URLs == nil || len(nilResp.URLs) != 0 {
		t.Fatalf("nil hook URLs = %#v, want empty non-nil slice", nilResp.URLs)
	}

	// Populated DrainPendingOpens returns queued paths once, then empty.
	pending := []string{"/tmp/a.xlsx", "/tmp/b.docx"}
	hDrain := newWithPrefs(dist, false, nil, Hooks{
		DrainPendingOpens: func() []string {
			out := pending
			pending = nil
			return out
		},
	}, "")

	rec = doJSONReq(t, hDrain, http.MethodGet, "/api/pending-opens", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("first drain status = %d: %s", rec.Code, rec.Body.String())
	}
	var firstResp struct {
		Paths []string         `json:"paths"`
		URLs  []PendingWebOpen `json:"urls"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &firstResp); err != nil {
		t.Fatal(err)
	}
	want := []string{"/tmp/a.xlsx", "/tmp/b.docx"}
	if !reflect.DeepEqual(firstResp.Paths, want) {
		t.Fatalf("first drain Paths = %#v, want %#v", firstResp.Paths, want)
	}

	rec = doJSONReq(t, hDrain, http.MethodGet, "/api/pending-opens", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("second drain status = %d: %s", rec.Code, rec.Body.String())
	}
	if strings.TrimSpace(rec.Body.String()) != `{"paths":[],"urls":[]}` {
		t.Fatalf("second drain body = %s, want {\"paths\":[],\"urls\":[]}", rec.Body.String())
	}
	var secondResp struct {
		Paths []string         `json:"paths"`
		URLs  []PendingWebOpen `json:"urls"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &secondResp); err != nil {
		t.Fatal(err)
	}
	if secondResp.Paths == nil || len(secondResp.Paths) != 0 {
		t.Fatalf("second drain Paths = %#v, want empty non-nil slice", secondResp.Paths)
	}
	if secondResp.URLs == nil || len(secondResp.URLs) != 0 {
		t.Fatalf("second drain URLs = %#v, want empty non-nil slice", secondResp.URLs)
	}
}

func TestHTTPMarkdownRoundtrip(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	mdPath := writeTempFile(t, dir, "note.md", "\xEF\xBB\xBF# Title\r\n\r\nBody\rLine2")

	// POST /api/open loads markdown with BOM stripped and line endings normalized.
	rec := doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": mdPath})
	if rec.Code != http.StatusOK {
		t.Fatalf("open .md status = %d: %s", rec.Code, rec.Body.String())
	}
	var opened office.Doc
	if err := json.Unmarshal(rec.Body.Bytes(), &opened); err != nil {
		t.Fatal(err)
	}
	if opened.Kind != office.KindMD || opened.Name != "note.md" || opened.Path != mdPath || opened.Markdown != "# Title\n\nBody\nLine2" {
		t.Fatalf("opened = %+v", opened)
	}

	// POST /api/save persists updated markdown content to disk.
	opened.Markdown = "# Updated\n\nSaved content\n"
	rec = doJSONReq(t, h, http.MethodPost, "/api/save", &opened)
	if rec.Code != http.StatusOK {
		t.Fatalf("save .md status = %d: %s", rec.Code, rec.Body.String())
	}
	var saveResp struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &saveResp); err != nil {
		t.Fatal(err)
	}
	if saveResp.Name != "note.md" || saveResp.Path != mdPath {
		t.Fatalf("save resp = %+v", saveResp)
	}
	reloaded, err := office.Load(mdPath)
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.Markdown != "# Updated\n\nSaved content\n" {
		t.Fatalf("reloaded markdown = %q", reloaded.Markdown)
	}

	// POST /api/open-bytes?name=drop.md loads bytes with Path == "".
	req := httptest.NewRequest(http.MethodPost, "/api/open-bytes?name=drop.md", strings.NewReader("\xEF\xBB\xBFhello\r\nworld\r!"))
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("open-bytes .md status = %d: %s", rec.Code, rec.Body.String())
	}
	var dropped office.Doc
	if err := json.Unmarshal(rec.Body.Bytes(), &dropped); err != nil {
		t.Fatal(err)
	}
	if dropped.Kind != office.KindMD || dropped.Name != "drop.md" || dropped.Path != "" || dropped.Markdown != "hello\nworld\n!" {
		t.Fatalf("dropped = %+v", dropped)
	}

	// Saving an imported doc with Path == "" asks for a target path.
	rec = doJSONReq(t, h, http.MethodPost, "/api/save", &dropped)
	if rec.Code != http.StatusOK {
		t.Fatalf("save imported .md status = %d: %s", rec.Code, rec.Body.String())
	}
	var needResp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &needResp); err != nil {
		t.Fatal(err)
	}
	if needResp["needPath"] != true {
		t.Fatalf("expected needPath:true, got %+v", needResp)
	}

	// POST /api/save-to saves imported markdown to a new path.
	saveAsPath := filepath.Join(dir, "saved.markdown")
	dropped.Markdown = "# Saved As\n"
	rec = doJSONReq(t, h, http.MethodPost, "/api/save-to", map[string]any{
		"path": saveAsPath,
		"doc":  dropped,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("save-to .markdown status = %d: %s", rec.Code, rec.Body.String())
	}
	reloadedAs, err := office.Load(saveAsPath)
	if err != nil {
		t.Fatal(err)
	}
	if reloadedAs.Kind != office.KindMD || reloadedAs.Markdown != "# Saved As\n" {
		t.Fatalf("reloadedAs = %+v", reloadedAs)
	}
}

func TestPrefsToolbarAndMdBg(t *testing.T) {
	dir := t.TempDir()

	// Load normalization: valid hex is lowercased, invalid values reset to "".
	pHex := writeTempFile(t, dir, "hex.json", `{"theme":"dark","zoom":110,"toolbarPos":"right","mdBg":"#A1B2C3"}`)
	gHex := newPrefsStore(pHex).Get()
	if gHex.ToolbarPos != "right" || gHex.MdBg != "#a1b2c3" {
		t.Fatalf("loaded hex prefs = %+v, want toolbarPos=right mdBg=#a1b2c3", gHex)
	}

	for _, tc := range []struct {
		name string
		raw  string
	}{
		{"invalid toolbarPos", `{"theme":"light","zoom":100,"toolbarPos":"floating","mdBg":"warm"}`},
		{"invalid mdBg preset", `{"theme":"light","zoom":100,"toolbarPos":"bottom","mdBg":"neon"}`},
		{"short hex", `{"theme":"light","zoom":100,"toolbarPos":"left","mdBg":"#fff"}`},
		{"bad hex chars", `{"theme":"light","zoom":100,"toolbarPos":"top","mdBg":"#12345g"}`},
		{"missing hash", `{"theme":"light","zoom":100,"toolbarPos":"top","mdBg":"112233"}`},
	} {
		t.Run("normalize/"+tc.name, func(t *testing.T) {
			p := writeTempFile(t, dir, strings.ReplaceAll(tc.name, " ", "_")+".json", tc.raw)
			got := newPrefsStore(p).Get()
			if tc.name == "invalid toolbarPos" {
				if got.ToolbarPos != "" || got.MdBg != "warm" {
					t.Fatalf("got = %+v, want toolbarPos=\"\" mdBg=warm", got)
				}
			} else if got.MdBg != "" {
				t.Fatalf("got.MdBg = %q, want \"\"", got.MdBg)
			}
		})
	}

	// UpdatePatch persistence, invalid filtering, and Get() preservation across all paths.
	prefsPath := filepath.Join(dir, "persist", "prefs.json")
	store := newPrefsStore(prefsPath)

	for _, pos := range []string{"top", "bottom", "left", "right", ""} {
		p := pos
		got := store.UpdatePatch(PrefsPatch{ToolbarPos: &p})
		if got.ToolbarPos != pos {
			t.Fatalf("UpdatePatch ToolbarPos=%q -> %q", pos, got.ToolbarPos)
		}
	}
	for _, tc := range []struct {
		in   string
		want string
	}{
		{"default", "default"},
		{"warm", "warm"},
		{"sage", "sage"},
		{"sepia", "sepia"},
		{"mist", "mist"},
		{"ink", "ink"},
		{"#ABCDEF", "#abcdef"},
		{"", ""},
	} {
		in := tc.in
		got := store.UpdatePatch(PrefsPatch{MdBg: &in})
		if got.MdBg != tc.want {
			t.Fatalf("UpdatePatch MdBg=%q -> %q, want %q", tc.in, got.MdBg, tc.want)
		}
	}

	posLeft := "left"
	bgHex := "#0F1E2D"
	got := store.UpdatePatch(PrefsPatch{ToolbarPos: &posLeft, MdBg: &bgHex})
	if got.ToolbarPos != "left" || got.MdBg != "#0f1e2d" {
		t.Fatalf("UpdatePatch left/#0F1E2D = %+v", got)
	}

	// Bogus values must be ignored while leaving existing values untouched.
	badPos := "center"
	badBg := "#12345z"
	got = store.UpdatePatch(PrefsPatch{ToolbarPos: &badPos, MdBg: &badBg})
	if got.ToolbarPos != "left" || got.MdBg != "#0f1e2d" {
		t.Fatalf("UpdatePatch bogus = %+v, want left/#0f1e2d", got)
	}

	// Path 1: Get() with empty Recent preserves ToolbarPos and MdBg.
	if g := store.Get(); g.ToolbarPos != "left" || g.MdBg != "#0f1e2d" {
		t.Fatalf("Get() empty recent = %+v", g)
	}

	// Path 2: Get() with valid non-empty Recent preserves ToolbarPos and MdBg.
	keep := writeTempFile(t, dir, "keep.md", "# hi\n")
	gone := writeTempFile(t, dir, "gone.md", "# bye\n")
	store.AddRecent(&office.Doc{Path: keep, Name: "keep.md", Kind: office.KindMD})
	store.AddRecent(&office.Doc{Path: gone, Name: "gone.md", Kind: office.KindMD})
	if g := store.Get(); g.ToolbarPos != "left" || g.MdBg != "#0f1e2d" || len(g.Recent) != 2 {
		t.Fatalf("Get() valid recent = %+v", g)
	}

	// Path 3: Get() pruning missing recent preserves ToolbarPos and MdBg.
	if err := os.Remove(gone); err != nil {
		t.Fatal(err)
	}
	if g := store.Get(); g.ToolbarPos != "left" || g.MdBg != "#0f1e2d" || len(g.Recent) != 1 {
		t.Fatalf("Get() pruned recent = %+v", g)
	}

	// Reload from disk.
	reloaded := newPrefsStore(prefsPath).Get()
	if reloaded.ToolbarPos != "left" || reloaded.MdBg != "#0f1e2d" {
		t.Fatalf("reloaded = %+v, want left/#0f1e2d", reloaded)
	}

	// HTTP endpoints: POST /api/prefs and GET /api/prefs.
	httpPrefsPath := filepath.Join(dir, "http-prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, httpPrefsPath)

	rec := doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{
		"toolbarPos": "bottom",
		"mdBg":       "#1122AA",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs status = %d: %s", rec.Code, rec.Body.String())
	}
	var p Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.ToolbarPos != "bottom" || p.MdBg != "#1122aa" {
		t.Fatalf("POST /api/prefs = %+v", p)
	}

	// Bogus HTTP patch ignored, valid values preserved.
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{
		"toolbarPos": "sideways",
		"mdBg":       "invalid",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs bogus status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.ToolbarPos != "bottom" || p.MdBg != "#1122aa" {
		t.Fatalf("POST /api/prefs after bogus = %+v", p)
	}

	rec = doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.ToolbarPos != "bottom" || p.MdBg != "#1122aa" {
		t.Fatalf("GET /api/prefs = %+v", p)
	}
}

func TestPrefsUiStyle(t *testing.T) {
	dir := t.TempDir()

	// (a) Load normalization: invalid "retro" resets to "", valid "ascii" is preserved.
	pInvalid := writeTempFile(t, dir, "invalid_uistyle.json", `{"theme":"light","zoom":100,"uiStyle":"retro"}`)
	if got := newPrefsStore(pInvalid).Get(); got.UiStyle != "" {
		t.Fatalf("invalid uiStyle normalized = %q, want \"\"", got.UiStyle)
	}
	pValid := writeTempFile(t, dir, "valid_uistyle.json", `{"theme":"dark","zoom":100,"uiStyle":"ascii"}`)
	if got := newPrefsStore(pValid).Get(); got.UiStyle != "ascii" {
		t.Fatalf("valid uiStyle loaded = %q, want %q", got.UiStyle, "ascii")
	}

	// (b) UpdatePatch persistence + reload from disk via newPrefsStore(prefsPath).Get().
	prefsPath := filepath.Join(dir, "persist", "prefs.json")
	store := newPrefsStore(prefsPath)

	for _, style := range []string{"macos", "ascii", ""} {
		s := style
		got := store.UpdatePatch(PrefsPatch{UiStyle: &s})
		if got.UiStyle != style {
			t.Fatalf("UpdatePatch UiStyle=%q -> %q", style, got.UiStyle)
		}
	}

	ascii := "ascii"
	if got := store.UpdatePatch(PrefsPatch{UiStyle: &ascii}); got.UiStyle != "ascii" {
		t.Fatalf("UpdatePatch UiStyle=ascii -> %q", got.UiStyle)
	}
	bogus := "retro"
	if got := store.UpdatePatch(PrefsPatch{UiStyle: &bogus}); got.UiStyle != "ascii" {
		t.Fatalf("UpdatePatch bogus UiStyle=retro -> %q, want %q", got.UiStyle, "ascii")
	}

	reloaded := newPrefsStore(prefsPath).Get()
	if reloaded.UiStyle != "ascii" {
		t.Fatalf("reloaded UiStyle = %q, want %q", reloaded.UiStyle, "ascii")
	}

	// (c) HTTP POST /api/prefs setting ascii, ignoring retro, toggling back to macos, and verifying via GET /api/prefs.
	httpPrefsPath := filepath.Join(dir, "http-uistyle.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, httpPrefsPath)

	rec := doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"uiStyle": "ascii"})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs ascii status = %d: %s", rec.Code, rec.Body.String())
	}
	var p Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.UiStyle != "ascii" {
		t.Fatalf("POST /api/prefs ascii = %+v", p)
	}

	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"uiStyle": "retro"})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs retro status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.UiStyle != "ascii" {
		t.Fatalf("POST /api/prefs retro = %+v, want ascii preserved", p)
	}

	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"uiStyle": "macos"})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs macos status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.UiStyle != "macos" {
		t.Fatalf("POST /api/prefs macos = %+v", p)
	}

	rec = doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.UiStyle != "macos" {
		t.Fatalf("GET /api/prefs = %+v, want macos", p)
	}
}

func TestPrefsStoreRenameRecent(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	store := newPrefsStore(prefsPath)

	f1 := writeTempFile(t, dir, "one.md", "1\n")
	f2 := writeTempFile(t, dir, "two.md", "2\n")
	f3 := writeTempFile(t, dir, "three.md", "3\n")
	store.AddRecent(&office.Doc{Path: f1, Name: "one.md", Kind: office.KindMD})
	store.AddRecent(&office.Doc{Path: f2, Name: "two.md", Kind: office.KindMD})
	store.AddRecent(&office.Doc{Path: f3, Name: "three.md", Kind: office.KindMD})

	// Rename f2 onto f1's path (simulating pre-existing duplicate of newPath):
	// f2 stays at index 1 with updated path/name and duplicate f1 is dropped.
	store.RenameRecent(f2, f1, "one.md")

	got := newPrefsStore(prefsPath).Get()
	if len(got.Recent) != 2 {
		t.Fatalf("len(Recent) = %d, want 2: %+v", len(got.Recent), got.Recent)
	}
	if got.Recent[0].Path != f3 || got.Recent[1].Path != f1 || got.Recent[1].Name != "one.md" {
		t.Fatalf("unexpected Recent after rename dedup = %+v", got.Recent)
	}
}

func TestHTTPRenameEndpoint(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	otherPath := writeTempFile(t, dir, "other.md", "# other\n")
	oldPath := writeTempFile(t, dir, "draft.md", "# hello\n")
	conflictPath := writeTempFile(t, dir, "existing.md", "# taken\n")

	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	// Open other.md then draft.md so both are in Recent and draft.md is s.cur.
	if rec := doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": otherPath}); rec.Code != http.StatusOK {
		t.Fatalf("open other status = %d: %s", rec.Code, rec.Body.String())
	}
	if rec := doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": oldPath}); rec.Code != http.StatusOK {
		t.Fatalf("open draft status = %d: %s", rec.Code, rec.Body.String())
	}

	// Happy path: trims whitespace, renames on disk, updates s.cur and Recent.
	newPath := filepath.Join(dir, "final.md")
	rec := doJSONReq(t, h, http.MethodPost, "/api/rename", map[string]string{
		"path":    "  " + oldPath + " ",
		"newName": " final.md ",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("rename happy status = %d: %s", rec.Code, rec.Body.String())
	}
	var renameResp struct {
		Path string `json:"path"`
		Name string `json:"name"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &renameResp); err != nil {
		t.Fatal(err)
	}
	if renameResp.Path != newPath || renameResp.Name != "final.md" {
		t.Fatalf("rename resp = %+v, want path=%q name=%q", renameResp, newPath, "final.md")
	}
	if _, err := os.Stat(oldPath); !os.IsNotExist(err) {
		t.Fatalf("oldPath still exists or unexpected err: %v", err)
	}
	raw, err := os.ReadFile(newPath)
	if err != nil || string(raw) != "# hello\n" {
		t.Fatalf("newPath read = %q, err=%v", string(raw), err)
	}

	// Verify s.cur updated via GET /api/state.
	rec = doJSONReq(t, h, http.MethodGet, "/api/state", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/state status = %d", rec.Code)
	}
	var curDoc office.Doc
	if err := json.Unmarshal(rec.Body.Bytes(), &curDoc); err != nil {
		t.Fatal(err)
	}
	if curDoc.Path != newPath || curDoc.Name != "final.md" {
		t.Fatalf("state doc = %+v, want path=%q name=final.md", curDoc, newPath)
	}

	// Verify Recent updated via GET /api/prefs.
	rec = doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs status = %d", rec.Code)
	}
	var prefs Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &prefs); err != nil {
		t.Fatal(err)
	}
	if len(prefs.Recent) != 2 || prefs.Recent[0].Path != newPath || prefs.Recent[0].Name != "final.md" || prefs.Recent[1].Path != otherPath {
		t.Fatalf("recent after rename = %+v", prefs.Recent)
	}

	// Same-name no-op returns 200.
	rec = doJSONReq(t, h, http.MethodPost, "/api/rename", map[string]string{
		"path":    newPath,
		"newName": "final.md",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("rename noop status = %d: %s", rec.Code, rec.Body.String())
	}

	// 409 conflict when target already exists.
	rec = doJSONReq(t, h, http.MethodPost, "/api/rename", map[string]string{
		"path":    newPath,
		"newName": filepath.Base(conflictPath),
	})
	if rec.Code != http.StatusConflict {
		t.Fatalf("rename conflict status = %d, want 409: %s", rec.Code, rec.Body.String())
	}

	// 400 invalid names and invalid requests.
	for _, badName := range []string{"", "   ", ".", "..", "../x", "a/b", `a\b`, "a\x00b"} {
		rec = doJSONReq(t, h, http.MethodPost, "/api/rename", map[string]string{
			"path":    newPath,
			"newName": badName,
		})
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("rename badName=%q status = %d, want 400: %s", badName, rec.Code, rec.Body.String())
		}
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/rename", map[string]string{
		"path":    "",
		"newName": "ok.md",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("rename empty path status = %d, want 400", rec.Code)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/rename", map[string]string{
		"path":    dir,
		"newName": "renamed-dir",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("rename dir status = %d, want 400: %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/rename", "{bad")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("rename bad json status = %d, want 400", rec.Code)
	}

	// 404 missing path.
	rec = doJSONReq(t, h, http.MethodPost, "/api/rename", map[string]string{
		"path":    filepath.Join(dir, "missing.md"),
		"newName": "new.md",
	})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("rename missing status = %d, want 404: %s", rec.Code, rec.Body.String())
	}
}

var testPNGBytes = []byte{
	0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n',
	0x00, 0x00, 0x00, 0x0d, 'I', 'H', 'D', 'R',
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
	0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
	0x00, 0x00, 0x00, 0x0a, 'I', 'D', 'A', 'T',
	0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
	0x0d, 0x0a, 0x2d, 0xb4,
	0x00, 0x00, 0x00, 0x00, 'I', 'E', 'N', 'D',
	0xae, 0x42, 0x60, 0x82,
}

func TestDetectImageExt(t *testing.T) {
	cases := []struct {
		name string
		data []byte
		ext  string
		ok   bool
	}{
		{"png", testPNGBytes, "png", true},
		{"jpeg", []byte{0xff, 0xd8, 0xff, 0xe0, 0x00}, "jpg", true},
		{"gif87a", []byte("GIF87a..."), "gif", true},
		{"gif89a", []byte("GIF89a..."), "gif", true},
		{"webp", []byte("RIFF\x00\x00\x00\x00WEBP"), "webp", true},
		{"bmp", []byte("BM\x00\x00"), "bmp", true},
		{"avif", []byte("\x00\x00\x00\x1cftypavif\x00\x00"), "avif", true},
		{"avis", []byte("\x00\x00\x00\x1cftypavis\x00\x00"), "avif", true},
		{"invalid", []byte("not-an-image"), "", false},
		{"empty", nil, "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ext, ok := detectImageExt(tc.data)
			if ext != tc.ext || ok != tc.ok {
				t.Fatalf("detectImageExt() = (%q, %v), want (%q, %v)", ext, ok, tc.ext, tc.ok)
			}
		})
	}
}

func TestMdImageUploadAndGet(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	docPath := writeTempFile(t, dir, "note.md", "# Note\n")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	upload := func(name string, body []byte) *httptest.ResponseRecorder {
		u := "/api/md-image?doc=" + url.QueryEscape(docPath) + "&name=" + url.QueryEscape(name)
		req := httptest.NewRequest(http.MethodPost, u, bytes.NewReader(body))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// First upload writes to <dir>/assets/diagram.png.
	rec := upload("diagram.png", testPNGBytes)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload 1 status = %d: %s", rec.Code, rec.Body.String())
	}
	var up1 struct {
		Src string `json:"src"`
		Alt string `json:"alt"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &up1); err != nil {
		t.Fatal(err)
	}
	if up1.Src != "assets/diagram.png" || up1.Alt != "diagram" {
		t.Fatalf("upload 1 = %+v", up1)
	}
	disk1, err := os.ReadFile(filepath.Join(dir, "assets", "diagram.png"))
	if err != nil || !bytes.Equal(disk1, testPNGBytes) {
		t.Fatalf("disk1 mismatch: err=%v", err)
	}

	// Collision creates -2 suffix.
	rec = upload("diagram.png", testPNGBytes)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload 2 status = %d: %s", rec.Code, rec.Body.String())
	}
	var up2 struct {
		Src string `json:"src"`
		Alt string `json:"alt"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &up2); err != nil {
		t.Fatal(err)
	}
	if up2.Src != "assets/diagram-2.png" || up2.Alt != "diagram" {
		t.Fatalf("upload 2 = %+v", up2)
	}

	// Filename with spaces works both directly and via %20 percent-encoding.
	rec = upload("my shot.png", testPNGBytes)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload space status = %d: %s", rec.Code, rec.Body.String())
	}
	var upSpace struct {
		Src string `json:"src"`
		Alt string `json:"alt"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &upSpace); err != nil {
		t.Fatal(err)
	}
	if upSpace.Src != "assets/my shot.png" || upSpace.Alt != "my shot" {
		t.Fatalf("upload space = %+v", upSpace)
	}

	// GET /api/md-image serves relative assets/...
	getImg := func(src string) *httptest.ResponseRecorder {
		u := "/api/md-image?src=" + url.QueryEscape(src) + "&doc=" + url.QueryEscape(docPath)
		req := httptest.NewRequest(http.MethodGet, u, nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	rec = getImg("assets/diagram.png")
	if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), testPNGBytes) {
		t.Fatalf("GET relative status=%d len=%d", rec.Code, rec.Body.Len())
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing nosniff header: %q", rec.Header().Get("X-Content-Type-Options"))
	}

	// GET /api/md-image serves %20 percent-encoded filename.
	rec = getImg("assets/my%20shot.png")
	if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), testPNGBytes) {
		t.Fatalf("GET %%20 status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Rejects .svg / .txt with 403 (even if file exists).
	_ = writeTempFile(t, filepath.Join(dir, "assets"), "evil.svg", "<svg/>")
	_ = writeTempFile(t, filepath.Join(dir, "assets"), "secret.txt", "secret")
	if r := getImg("assets/evil.svg"); r.Code != http.StatusForbidden {
		t.Fatalf("GET .svg status = %d, want 403", r.Code)
	}
	if r := getImg("assets/secret.txt"); r.Code != http.StatusForbidden {
		t.Fatalf("GET .txt status = %d, want 403", r.Code)
	}

	// Rejects remote/data URIs with 400 and missing files with 404.
	if r := getImg("https://example.com/a.png"); r.Code != http.StatusBadRequest {
		t.Fatalf("GET https status = %d, want 400", r.Code)
	}
	if r := getImg("data:image/png;base64,AAA"); r.Code != http.StatusBadRequest {
		t.Fatalf("GET data URI status = %d, want 400", r.Code)
	}
	if r := getImg("assets/missing.png"); r.Code != http.StatusNotFound {
		t.Fatalf("GET missing status = %d, want 404", r.Code)
	}

	// Rejects corrupt bytes with 400.
	if r := upload("corrupt.png", []byte("not-a-valid-png")); r.Code != http.StatusBadRequest {
		t.Fatalf("upload corrupt status = %d, want 400: %s", r.Code, r.Body.String())
	}

	// Rejects oversized body (>32MB) with 413.
	tooBig := bytes.Repeat([]byte("A"), maxImageUploadBytes+1)
	if r := upload("huge.png", tooBig); r.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("upload >32MB status = %d, want 413: %s", r.Code, r.Body.String())
	}
}

func TestMdImageUnsavedAndSaveMigration(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	// Upload with empty doc stages to temp dir.
	req := httptest.NewRequest(http.MethodPost, "/api/md-image?name=shot.png", bytes.NewReader(testPNGBytes))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("staged upload status = %d: %s", rec.Code, rec.Body.String())
	}
	var up struct {
		Src string `json:"src"`
		Alt string `json:"alt"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &up); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(up.Src) })

	if !filepath.IsAbs(up.Src) || !strings.HasPrefix(up.Src, mdImageStageDir()+string(filepath.Separator)) {
		t.Fatalf("staged src = %q, want under %q", up.Src, mdImageStageDir())
	}
	if up.Alt != "shot" {
		t.Fatalf("staged alt = %q, want shot", up.Alt)
	}

	// GET /api/md-image serves staged absolute path without doc param.
	getReq := httptest.NewRequest(http.MethodGet, "/api/md-image?src="+url.QueryEscape(up.Src), nil)
	getRec := httptest.NewRecorder()
	h.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK || !bytes.Equal(getRec.Body.Bytes(), testPNGBytes) {
		t.Fatalf("GET staged status=%d len=%d", getRec.Code, getRec.Body.Len())
	}

	// POST /api/save-to on Markdown doc containing staged image migrates it to <targetDir>/assets/.
	targetDir := filepath.Join(dir, "saved-doc")
	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	targetMD := filepath.Join(targetDir, "doc.md")
	doc := office.Doc{
		Kind:     office.KindMD,
		Name:     "Untitled.md",
		Markdown: fmt.Sprintf("# Hello\n\n![shot](%s)\n\nAgain: ![shot2](%s)\n", up.Src, up.Src),
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/save-to", map[string]any{
		"path": targetMD,
		"doc":  doc,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("save-to status = %d: %s", rec.Code, rec.Body.String())
	}
	var saveResp struct {
		Name          string            `json:"name"`
		Path          string            `json:"path"`
		ImageRewrites map[string]string `json:"imageRewrites"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &saveResp); err != nil {
		t.Fatal(err)
	}
	rewrittenRel, ok := saveResp.ImageRewrites[up.Src]
	if !ok || !strings.HasPrefix(rewrittenRel, "assets/") {
		t.Fatalf("imageRewrites = %+v, want mapping for %q", saveResp.ImageRewrites, up.Src)
	}

	migratedBytes, err := os.ReadFile(filepath.Join(targetDir, filepath.FromSlash(rewrittenRel)))
	if err != nil || !bytes.Equal(migratedBytes, testPNGBytes) {
		t.Fatalf("migrated file read err=%v len=%d", err, len(migratedBytes))
	}

	savedMDBytes, err := os.ReadFile(targetMD)
	if err != nil {
		t.Fatal(err)
	}
	wantMD := fmt.Sprintf("# Hello\n\n![shot](%s)\n\nAgain: ![shot2](%s)\n", rewrittenRel, rewrittenRel)
	if string(savedMDBytes) != wantMD {
		t.Fatalf("saved .md = %q, want %q", string(savedMDBytes), wantMD)
	}

	// Saving again without staged images omits imageRewrites.
	rec = doJSONReq(t, h, http.MethodPost, "/api/save", &office.Doc{
		Kind:     office.KindMD,
		Path:     targetMD,
		Markdown: wantMD,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("resave status = %d: %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "imageRewrites") {
		t.Fatalf("expected imageRewrites to be omitted when empty, got %s", rec.Body.String())
	}

	// POST /api/save also migrates staged references (including <...> and <img src="...">).
	req2 := httptest.NewRequest(http.MethodPost, "/api/md-image?name=angle+pic.png", bytes.NewReader(append(append([]byte(nil), testPNGBytes...), 0x00)))
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("staged upload 2 status = %d: %s", rec2.Code, rec2.Body.String())
	}
	var up2 struct {
		Src string `json:"src"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &up2); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(up2.Src) })

	rec = doJSONReq(t, h, http.MethodPost, "/api/save", &office.Doc{
		Kind:     office.KindMD,
		Path:     targetMD,
		Markdown: fmt.Sprintf("![a](<%s>)\n<img src=\"%s\">\n", up2.Src, up2.Src),
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("save with staged status = %d: %s", rec.Code, rec.Body.String())
	}
	var saveResp2 struct {
		ImageRewrites map[string]string `json:"imageRewrites"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &saveResp2); err != nil {
		t.Fatal(err)
	}
	if rel2, ok := saveResp2.ImageRewrites[up2.Src]; !ok || !strings.HasPrefix(rel2, "assets/") {
		t.Fatalf("save imageRewrites = %+v, want mapping for %q", saveResp2.ImageRewrites, up2.Src)
	}
}

func TestMdPasteImageAndTextFallback(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	docPath := writeTempFile(t, dir, "paste.md", "# Paste\n")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	// Mock ReadClipboardImage returning PNG bytes -> writes under assets/ and returns kind:"image".
	hImg := newWithPrefs(dist, false, nil, Hooks{
		ReadClipboardImage: func() (*ClipboardImage, error) {
			return &ClipboardImage{Name: "clipboard.png", Ext: "png", Data: testPNGBytes}, nil
		},
	}, prefsPath)

	rec := doJSONReq(t, hImg, http.MethodPost, "/api/md-paste", map[string]string{"doc": docPath})
	if rec.Code != http.StatusOK {
		t.Fatalf("md-paste image status = %d: %s", rec.Code, rec.Body.String())
	}
	var imgResp struct {
		Kind string `json:"kind"`
		Src  string `json:"src"`
		Alt  string `json:"alt"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &imgResp); err != nil {
		t.Fatal(err)
	}
	if imgResp.Kind != "image" || !strings.HasPrefix(imgResp.Src, "assets/image-") || !strings.HasSuffix(imgResp.Src, ".png") || imgResp.Alt != "image" {
		t.Fatalf("md-paste image resp = %+v", imgResp)
	}
	diskData, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(imgResp.Src)))
	if err != nil || !bytes.Equal(diskData, testPNGBytes) {
		t.Fatalf("pasted file read err=%v", err)
	}

	// When ReadClipboardImage returns nil -> falls back cleanly without panicking.
	hNil := newWithPrefs(dist, false, nil, Hooks{
		ReadClipboardImage: func() (*ClipboardImage, error) {
			return nil, nil
		},
	}, prefsPath)
	rec = doJSONReq(t, hNil, http.MethodPost, "/api/md-paste", map[string]string{"doc": docPath})
	if rec.Code == http.StatusOK {
		var textResp struct {
			Kind string `json:"kind"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &textResp); err != nil {
			t.Fatal(err)
		}
		if textResp.Kind != "text" {
			t.Fatalf("fallback kind = %q, want text", textResp.Kind)
		}
	} else if rec.Code != http.StatusInternalServerError {
		// On systems without pbpaste, 500 matches handleClipboardGet.
		t.Fatalf("unexpected fallback status = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestMdPasteMultipleImagePaths(t *testing.T) {
	srcDir := t.TempDir()
	subDir := filepath.Join(srcDir, "sub")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}

	pngA1 := append(append([]byte(nil), testPNGBytes...), 0x01)
	pngB := append(append([]byte(nil), testPNGBytes...), 0x02)
	pngA2 := append(append([]byte(nil), testPNGBytes...), 0x03)

	pathA1 := filepath.Join(srcDir, "a.png")
	pathB := filepath.Join(srcDir, "b.png")
	pathA2 := filepath.Join(subDir, "a.png")
	for _, item := range []struct {
		path string
		data []byte
	}{
		{pathA1, pngA1},
		{pathB, pngB},
		{pathA2, pngA2},
	} {
		if err := os.WriteFile(item.path, item.data, 0o644); err != nil {
			t.Fatal(err)
		}
	}

	docDir := t.TempDir()
	prefsPath := filepath.Join(docDir, "prefs.json")
	docPath := writeTempFile(t, docDir, "paste-multi.md", "# Paste Multi\n")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	h := newWithPrefs(dist, false, nil, Hooks{
		ReadClipboardImagePaths: func() ([]string, error) {
			return []string{pathA1, pathB, pathA2}, nil
		},
	}, prefsPath)

	rec := doJSONReq(t, h, http.MethodPost, "/api/md-paste", map[string]string{"doc": docPath})
	if rec.Code != http.StatusOK {
		t.Fatalf("md-paste multi image status = %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Kind   string `json:"kind"`
		Src    string `json:"src"`
		Alt    string `json:"alt"`
		Images []struct {
			Src string `json:"src"`
			Alt string `json:"alt"`
		} `json:"images"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Kind != "image" {
		t.Fatalf("kind = %q, want image", resp.Kind)
	}
	if len(resp.Images) != 3 {
		t.Fatalf("len(images) = %d, want 3: %+v", len(resp.Images), resp.Images)
	}
	if resp.Src != resp.Images[0].Src || resp.Alt != resp.Images[0].Alt {
		t.Fatalf("top-level src/alt (%q, %q) != images[0] (%+v)", resp.Src, resp.Alt, resp.Images[0])
	}

	want := []struct {
		src  string
		alt  string
		data []byte
	}{
		{"assets/a.png", "a", pngA1},
		{"assets/b.png", "b", pngB},
		{"assets/a-2.png", "a", pngA2},
	}
	for i, w := range want {
		got := resp.Images[i]
		if got.Src != w.src || got.Alt != w.alt {
			t.Fatalf("images[%d] = %+v, want {Src:%q Alt:%q}", i, got, w.src, w.alt)
		}
		diskData, err := os.ReadFile(filepath.Join(docDir, filepath.FromSlash(got.Src)))
		if err != nil {
			t.Fatalf("read %s: %v", got.Src, err)
		}
		if !bytes.Equal(diskData, w.data) {
			t.Fatalf("disk data mismatch for %s", got.Src)
		}
	}
}

func TestMdImagePick(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	docPath := writeTempFile(t, dir, "pick.md", "# Pick\n")
	srcPNG := filepath.Join(dir, "picked-photo.png")
	if err := os.WriteFile(srcPNG, testPNGBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	// Headless returns 400.
	hHeadless := newWithPrefs(dist, true, nil, Hooks{
		OpenImageDialog: func() ([]string, error) { return []string{srcPNG}, nil },
	}, prefsPath)
	rec := doJSONReq(t, hHeadless, http.MethodPost, "/api/md-image-pick", map[string]string{"doc": docPath})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("headless pick status = %d, want 400: %s", rec.Code, rec.Body.String())
	}

	// Cancelled returns 200 {"cancelled":true}.
	hCancel := newWithPrefs(dist, false, nil, Hooks{
		OpenImageDialog: func() ([]string, error) { return nil, nil },
	}, prefsPath)
	rec = doJSONReq(t, hCancel, http.MethodPost, "/api/md-image-pick", map[string]string{"doc": docPath})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"cancelled":true`) {
		t.Fatalf("cancelled pick = %d %s", rec.Code, rec.Body.String())
	}

	// Chosen PNG path copies to assets/ and returns images.
	hPick := newWithPrefs(dist, false, nil, Hooks{
		OpenImageDialog: func() ([]string, error) { return []string{srcPNG}, nil },
	}, prefsPath)
	rec = doJSONReq(t, hPick, http.MethodPost, "/api/md-image-pick", map[string]string{"doc": docPath})
	if rec.Code != http.StatusOK {
		t.Fatalf("pick status = %d: %s", rec.Code, rec.Body.String())
	}
	var pickResp struct {
		Images []struct {
			Src string `json:"src"`
			Alt string `json:"alt"`
		} `json:"images"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &pickResp); err != nil {
		t.Fatal(err)
	}
	if len(pickResp.Images) != 1 || pickResp.Images[0].Src != "assets/picked-photo.png" || pickResp.Images[0].Alt != "picked-photo" {
		t.Fatalf("pickResp = %+v", pickResp)
	}
	copied, err := os.ReadFile(filepath.Join(dir, "assets", "picked-photo.png"))
	if err != nil || !bytes.Equal(copied, testPNGBytes) {
		t.Fatalf("copied picked image err=%v", err)
	}

	// HEIC uses ConvertImageToPNG hook when available, or returns 400 when missing.
	srcHEIC := writeTempFile(t, dir, "live.heic", "heic-placeholder")
	hConvert := newWithPrefs(dist, false, nil, Hooks{
		OpenImageDialog:   func() ([]string, error) { return []string{srcHEIC}, nil },
		ConvertImageToPNG: func(string) ([]byte, error) { return testPNGBytes, nil },
	}, prefsPath)
	rec = doJSONReq(t, hConvert, http.MethodPost, "/api/md-image-pick", map[string]string{"doc": docPath})
	if rec.Code != http.StatusOK {
		t.Fatalf("pick heic convert status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &pickResp); err != nil {
		t.Fatal(err)
	}
	if len(pickResp.Images) != 1 || pickResp.Images[0].Src != "assets/live.png" {
		t.Fatalf("pick heic resp = %+v", pickResp)
	}

	hNoConvert := newWithPrefs(dist, false, nil, Hooks{
		OpenImageDialog: func() ([]string, error) { return []string{srcHEIC}, nil },
	}, prefsPath)
	rec = doJSONReq(t, hNoConvert, http.MethodPost, "/api/md-image-pick", map[string]string{"doc": docPath})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("pick heic without converter status = %d, want 400: %s", rec.Code, rec.Body.String())
	}
}

func TestHTTPTextRoundtrip(t *testing.T) {
	cases := []struct {
		ext         string
		wantLang    string
		initialRaw  string
		wantText    string
		wantEOL     string
		wantBOM     bool
		updatedText string
		wantSaved   string
		dropName    string
		dropRaw     string
		dropText    string
		saveAsName  string
		renameTo    string
	}{
		{
			ext:         ".yaml",
			wantLang:    "yaml",
			initialRaw:  "\xEF\xBB\xBFname: pagey\r\ncount: 1\r\n",
			wantText:    "name: pagey\ncount: 1\n",
			wantEOL:     "crlf",
			wantBOM:     true,
			updatedText: "name: pagey\ncount: 2\n",
			wantSaved:   "\xEF\xBB\xBFname: pagey\r\ncount: 2\r\n",
			dropName:    "drop.yml",
			dropRaw:     "k: v\n",
			dropText:    "k: v\n",
			saveAsName:  "saved.yaml",
			renameTo:    "renamed.yaml",
		},
		{
			ext:         ".json",
			wantLang:    "json",
			initialRaw:  "{\n  \"ok\": true\n}\n",
			wantText:    "{\n  \"ok\": true\n}\n",
			wantEOL:     "lf",
			wantBOM:     false,
			updatedText: "{\n  \"ok\": false\n}\n",
			wantSaved:   "{\n  \"ok\": false\n}\n",
			dropName:    "drop.json",
			dropRaw:     "\xEF\xBB\xBF{\"x\":1}\r\n",
			dropText:    "{\"x\":1}\n",
			saveAsName:  "saved.json",
			renameTo:    "renamed.json",
		},
		{
			ext:         ".jsonl",
			wantLang:    "jsonl",
			initialRaw:  "\xEF\xBB\xBF{\"id\":1}\r\n{\"id\":2}\r\n",
			wantText:    "{\"id\":1}\n{\"id\":2}\n",
			wantEOL:     "crlf",
			wantBOM:     true,
			updatedText: "{\"id\":1}\n{\"id\":3}\n",
			wantSaved:   "\xEF\xBB\xBF{\"id\":1}\r\n{\"id\":3}\r\n",
			dropName:    "drop.jsonl",
			dropRaw:     "{\"a\":1}\n{\"a\":2}\n",
			dropText:    "{\"a\":1}\n{\"a\":2}\n",
			saveAsName:  "saved.jsonl",
			renameTo:    "renamed.jsonl",
		},
		{
			ext:         ".ndjson",
			wantLang:    "jsonl",
			initialRaw:  "{\"ev\":\"start\"}\n{\"ev\":\"end\"}\n",
			wantText:    "{\"ev\":\"start\"}\n{\"ev\":\"end\"}\n",
			wantEOL:     "lf",
			wantBOM:     false,
			updatedText: "{\"ev\":\"start\"}\n{\"ev\":\"done\"}\n",
			wantSaved:   "{\"ev\":\"start\"}\n{\"ev\":\"done\"}\n",
			dropName:    "drop.ndjson",
			dropRaw:     "\xEF\xBB\xBF{\"x\":1}\r\n",
			dropText:    "{\"x\":1}\n",
			saveAsName:  "saved.ndjson",
			renameTo:    "renamed.ndjson",
		},
		{
			ext:         ".xml",
			wantLang:    "xml",
			initialRaw:  "<root>\r\n  <a/>\r\n</root>\r\n",
			wantText:    "<root>\n  <a/>\n</root>\n",
			wantEOL:     "crlf",
			wantBOM:     false,
			updatedText: "<root>\n  <b/>\n</root>\n",
			wantSaved:   "<root>\r\n  <b/>\r\n</root>\r\n",
			dropName:    "drop.xml",
			dropRaw:     "<x/>\n",
			dropText:    "<x/>\n",
			saveAsName:  "saved.xml",
			renameTo:    "renamed.xml",
		},
		{
			ext:         ".sql",
			wantLang:    "sql",
			initialRaw:  "\xEF\xBB\xBFSELECT 1;\n",
			wantText:    "SELECT 1;\n",
			wantEOL:     "lf",
			wantBOM:     true,
			updatedText: "SELECT 2;\n",
			wantSaved:   "\xEF\xBB\xBFSELECT 2;\n",
			dropName:    "drop.sql",
			dropRaw:     "SELECT 3;\r\n",
			dropText:    "SELECT 3;\n",
			saveAsName:  "saved.sql",
			renameTo:    "renamed.sql",
		},
		{
			ext:         ".txt",
			wantLang:    "txt",
			initialRaw:  "line1\nline2\n",
			wantText:    "line1\nline2\n",
			wantEOL:     "lf",
			wantBOM:     false,
			updatedText: "line1\nline3\n",
			wantSaved:   "line1\nline3\n",
			dropName:    "drop.txt",
			dropRaw:     "\xEF\xBB\xBFhi\r\nthere",
			dropText:    "hi\nthere",
			saveAsName:  "saved.txt",
			renameTo:    "renamed.txt",
		},
	}

	for _, tc := range cases {
		t.Run(tc.ext, func(t *testing.T) {
			dir := t.TempDir()
			prefsPath := filepath.Join(dir, "prefs.json")
			dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
			h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

			filePath := writeTempFile(t, dir, "sample"+tc.ext, tc.initialRaw)

			// POST /api/open
			rec := doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": filePath})
			if rec.Code != http.StatusOK {
				t.Fatalf("open %s status = %d: %s", tc.ext, rec.Code, rec.Body.String())
			}
			var opened office.Doc
			if err := json.Unmarshal(rec.Body.Bytes(), &opened); err != nil {
				t.Fatal(err)
			}
			if opened.Kind != office.KindText || opened.Lang != tc.wantLang || opened.EOL != tc.wantEOL || opened.BOM != tc.wantBOM || opened.Text != tc.wantText {
				t.Fatalf("opened = %+v", opened)
			}

			// POST /api/save
			opened.Text = tc.updatedText
			rec = doJSONReq(t, h, http.MethodPost, "/api/save", &opened)
			if rec.Code != http.StatusOK {
				t.Fatalf("save %s status = %d: %s", tc.ext, rec.Code, rec.Body.String())
			}
			diskBytes, err := os.ReadFile(filePath)
			if err != nil {
				t.Fatal(err)
			}
			if string(diskBytes) != tc.wantSaved {
				t.Fatalf("saved %s = %q, want %q", tc.ext, string(diskBytes), tc.wantSaved)
			}

			// POST /api/rename
			rec = doJSONReq(t, h, http.MethodPost, "/api/rename", map[string]string{
				"path":    filePath,
				"newName": tc.renameTo,
			})
			if rec.Code != http.StatusOK {
				t.Fatalf("rename %s status = %d: %s", tc.ext, rec.Code, rec.Body.String())
			}
			renamedPath := filepath.Join(dir, tc.renameTo)
			if _, err := os.Stat(filePath); !os.IsNotExist(err) {
				t.Fatalf("old path still exists after rename: %v", err)
			}
			if raw, err := os.ReadFile(renamedPath); err != nil || string(raw) != tc.wantSaved {
				t.Fatalf("renamed file read = %q, err=%v", string(raw), err)
			}

			// POST /api/open-bytes
			req := httptest.NewRequest(http.MethodPost, "/api/open-bytes?name="+url.QueryEscape(tc.dropName), strings.NewReader(tc.dropRaw))
			rec = httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("open-bytes %s status = %d: %s", tc.dropName, rec.Code, rec.Body.String())
			}
			var dropped office.Doc
			if err := json.Unmarshal(rec.Body.Bytes(), &dropped); err != nil {
				t.Fatal(err)
			}
			if dropped.Kind != office.KindText || dropped.Lang != tc.wantLang || dropped.Path != "" || dropped.Text != tc.dropText {
				t.Fatalf("dropped = %+v", dropped)
			}

			// POST /api/save-to
			saveAsPath := filepath.Join(dir, tc.saveAsName)
			dropped.Text = tc.updatedText
			rec = doJSONReq(t, h, http.MethodPost, "/api/save-to", map[string]any{
				"path": saveAsPath,
				"doc":  dropped,
			})
			if rec.Code != http.StatusOK {
				t.Fatalf("save-to %s status = %d: %s", tc.saveAsName, rec.Code, rec.Body.String())
			}
			reloaded, err := office.Load(saveAsPath)
			if err != nil {
				t.Fatal(err)
			}
			if reloaded.Kind != office.KindText || reloaded.Lang != tc.wantLang || reloaded.Text != tc.updatedText {
				t.Fatalf("reloaded after save-to = %+v", reloaded)
			}
		})
	}
}

func TestAppearancePrefsNormalization(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	store := newPrefsStore(prefsPath)

	if store.Dir() != dir {
		t.Fatalf("Dir() = %q, want %q", store.Dir(), dir)
	}
	if (*PrefsStore)(nil).Dir() != "" || newPrefsStore("").Dir() != "" {
		t.Fatalf("expected empty Dir() for nil/unbacked store")
	}

	// Valid fonts are trimmed and persisted; CSS injection / control chars / >128 chars are rejected.
	ui := "  PingFang SC  "
	mono := "JetBrains Mono"
	got := store.UpdatePatch(PrefsPatch{UiFont: &ui, MonoFont: &mono})
	if got.UiFont != "PingFang SC" || got.MonoFont != "JetBrains Mono" {
		t.Fatalf("valid fonts = %+v", got)
	}

	for _, bad := range []string{
		"Inter; color: red",
		"Inter{x}",
		`Inter"bad`,
		"Inter'bad",
		`Inter\bad`,
		"Inter<script>",
		"Inter>bad",
		"url(foo)",
		"Inter\nbad",
		"Inter\x00bad",
		"Inter\x7fbad",
		strings.Repeat("a", 129),
	} {
		b := bad
		after := store.UpdatePatch(PrefsPatch{UiFont: &b, MonoFont: &b})
		if after.UiFont != "PingFang SC" || after.MonoFont != "JetBrains Mono" {
			t.Fatalf("bad font %q mutated prefs to %+v", bad, after)
		}
	}

	// Empty / whitespace resets font to "".
	empty := "   "
	got = store.UpdatePatch(PrefsPatch{UiFont: &empty, MonoFont: &empty})
	if got.UiFont != "" || got.MonoFont != "" {
		t.Fatalf("reset fonts = %+v, want empty", got)
	}

	// BgOpacity clamping and normalization.
	for _, tc := range []struct {
		in      float64
		want    float64
		wantEff float64
	}{
		{0.2, 0.45, 0.45},
		{0.45, 0.45, 0.45},
		{0.754, 0.75, 0.75},
		{0.995, 0, 1.0},
		{1.0, 0, 1.0},
		{0, 0, 1.0},
		{-0.3, 0, 1.0},
		{math.NaN(), 0, 1.0},
		{math.Inf(1), 0, 1.0},
	} {
		v := tc.in
		p := store.UpdatePatch(PrefsPatch{BgOpacity: &v})
		if p.BgOpacity != tc.want {
			t.Fatalf("BgOpacity(%v) = %v, want %v", tc.in, p.BgOpacity, tc.want)
		}
		if eff := effectiveBgOpacity(p.BgOpacity); eff != tc.wantEff {
			t.Fatalf("effectiveBgOpacity(%v) = %v, want %v", p.BgOpacity, eff, tc.wantEff)
		}
	}
	if eff := effectiveBgOpacity(0.2); eff != 0.45 {
		t.Fatalf("effectiveBgOpacity(0.2) = %v, want 0.45", eff)
	}

	// BgImageOpacity clamping and normalization.
	for _, tc := range []struct {
		in   float64
		want float64
	}{
		{0.01, 0.05},
		{0.5, 0.5},
		{0.556, 0.56},
		{2.0, 1.0},
		{0, 0},
		{-0.5, 0},
		{math.NaN(), 0},
		{math.Inf(-1), 0},
	} {
		v := tc.in
		p := store.UpdatePatch(PrefsPatch{BgImageOpacity: &v})
		if p.BgImageOpacity != tc.want {
			t.Fatalf("BgImageOpacity(%v) = %v, want %v", tc.in, p.BgImageOpacity, tc.want)
		}
	}

	// normalizeBgImageName validation.
	if normalizeBgImageName("bg-image-12345.png") != "bg-image-12345.png" {
		t.Fatalf("valid bg-image name rejected")
	}
	for _, bad := range []string{
		"",
		"other.png",
		"../bg-image-1.png",
		"sub/bg-image-1.png",
		`sub\bg-image-1.png`,
		"bg-image-..1.png",
		"bg-image-1.PNG",
		"bg-image-1.svg",
	} {
		if gotName := normalizeBgImageName(bad); gotName != "" {
			t.Fatalf("normalizeBgImageName(%q) = %q, want empty", bad, gotName)
		}
	}

	// Reload normalization sanitizes bad persisted JSON values.
	badJSON := `{"theme":"dark","zoom":100,"mdWidth":12,"uiFont":"Bad;font","monoFont":"SF Mono","bgOpacity":0.2,"bgImage":"../evil.png","bgImageOpacity":5.0}`
	badPath := writeTempFile(t, dir, "bad_appearance.json", badJSON)
	loaded := newPrefsStore(badPath).Get()
	if loaded.MdWidth != 40 || loaded.UiFont != "" || loaded.MonoFont != "SF Mono" || loaded.BgOpacity != 0.45 || loaded.BgImage != "" || loaded.BgImageOpacity != 1.0 {
		t.Fatalf("loaded normalized prefs = %+v", loaded)
	}
}

func TestPrefsMdWidth(t *testing.T) {
	dir := t.TempDir()
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, filepath.Join(dir, "prefs.json"))

	// Default mdWidth is 0 (unset).
	rec := doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs status = %d", rec.Code)
	}
	var p Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.MdWidth != 0 {
		t.Fatalf("default MdWidth = %d, want 0", p.MdWidth)
	}

	// Clamps low positive values to 40, high values to 100, negative to 0.
	for _, tc := range []struct {
		in   int
		want int
	}{
		{15, 40},
		{82, 82},
		{150, 100},
		{-10, 0},
		{100, 100},
		{0, 0},
	} {
		rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"mdWidth": tc.in})
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /api/prefs mdWidth=%d status=%d", tc.in, rec.Code)
		}
		p = Prefs{}
		if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		if p.MdWidth != tc.want {
			t.Fatalf("POST mdWidth=%d -> got %d, want %d", tc.in, p.MdWidth, tc.want)
		}
	}

	// Updating an unrelated field preserves MdWidth and persists across reload.
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"mdWidth": 88})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST mdWidth=88 status=%d", rec.Code)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"zoom": 125})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST zoom=125 status=%d", rec.Code)
	}
	reloaded := newPrefsStore(filepath.Join(dir, "prefs.json")).Get()
	if reloaded.MdWidth != 88 || reloaded.Zoom != 125 {
		t.Fatalf("reloaded prefs = %+v, want MdWidth=88 Zoom=125", reloaded)
	}
}

func TestUTF8CmdEnv(t *testing.T) {
	base := []string{
		"PATH=/usr/bin:/bin",
		"LC_ALL=C",
		"LC_CTYPE=POSIX",
		"LANG=C",
		"__CF_USER_TEXT_ENCODING=0x1F5:0x19:0x34",
	}
	got := utf8CmdEnv(base)
	m := make(map[string]string, len(got))
	for _, kv := range got {
		k, v, ok := strings.Cut(kv, "=")
		if !ok {
			t.Fatalf("malformed env entry %q", kv)
		}
		if k == "LC_ALL" {
			t.Fatalf("LC_ALL should be stripped, got %v", got)
		}
		m[k] = v
	}
	if m["PATH"] != "/usr/bin:/bin" {
		t.Fatalf("PATH lost: %v", got)
	}
	if m["__CF_USER_TEXT_ENCODING"] != "0x1F5:0x19:0x34" {
		t.Fatalf("unrelated env var lost: %v", got)
	}
	if m["LANG"] != "en_US.UTF-8" || m["LC_CTYPE"] != "UTF-8" {
		t.Fatalf("expected UTF-8 locale, got LANG=%q LC_CTYPE=%q", m["LANG"], m["LC_CTYPE"])
	}
}

func TestHTTPPrefsSetWindowOpacity(t *testing.T) {
	dir := t.TempDir()
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	// Non-headless triggers SetWindowOpacity via Dispatch with effective opacity.
	var calls []float64
	dispatched := false
	h := newWithPrefs(dist, false, nil, Hooks{
		Dispatch: func(fn func()) {
			dispatched = true
			fn()
		},
		SetWindowOpacity: func(op float64) {
			calls = append(calls, op)
		},
	}, filepath.Join(dir, "prefs.json"))

	rec := doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"bgOpacity": 0.2})
	if rec.Code != http.StatusOK || !dispatched {
		t.Fatalf("status=%d dispatched=%v body=%s", rec.Code, dispatched, rec.Body.String())
	}
	if len(calls) != 1 || calls[0] != 0.45 {
		t.Fatalf("opacity calls = %v, want [0.45]", calls)
	}

	// Updating to 1.0 passes effective 1.0 while storing 0.
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"bgOpacity": 1.0})
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d", rec.Code)
	}
	var p Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.BgOpacity != 0 {
		t.Fatalf("stored BgOpacity = %v, want 0", p.BgOpacity)
	}
	if len(calls) != 2 || calls[1] != 1.0 {
		t.Fatalf("opacity calls = %v, want [0.45 1.0]", calls)
	}

	// Updating unrelated field does not invoke SetWindowOpacity.
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"uiFont": "Helvetica"})
	if rec.Code != http.StatusOK || len(calls) != 2 {
		t.Fatalf("unexpected opacity call on uiFont update: status=%d calls=%v", rec.Code, calls)
	}

	// Headless never invokes SetWindowOpacity.
	var headlessCalls int
	hHeadless := newWithPrefs(dist, true, nil, Hooks{
		SetWindowOpacity: func(float64) { headlessCalls++ },
	}, filepath.Join(dir, "headless.json"))
	rec = doJSONReq(t, hHeadless, http.MethodPost, "/api/prefs", map[string]any{"bgOpacity": 0.6})
	if rec.Code != http.StatusOK || headlessCalls != 0 {
		t.Fatalf("headless calls = %d, want 0", headlessCalls)
	}
}

func TestHTTPFontsListEndpoint(t *testing.T) {
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	// Nil hook returns empty JSON array (not null).
	hNil := newWithPrefs(dist, true, nil, Hooks{}, "")
	rec := doJSONReq(t, hNil, http.MethodGet, "/api/fonts", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("nil hook status = %d", rec.Code)
	}
	if strings.TrimSpace(rec.Body.String()) != `{"fonts":[]}` {
		t.Fatalf("nil hook body = %s, want {\"fonts\":[]}", rec.Body.String())
	}

	// Hook returning nil slice also encodes as [].
	hEmpty := newWithPrefs(dist, true, nil, Hooks{
		ListSystemFonts: func() []string { return nil },
	}, "")
	rec = doJSONReq(t, hEmpty, http.MethodGet, "/api/fonts", nil)
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"fonts":[]}` {
		t.Fatalf("empty hook body = %d %s", rec.Code, rec.Body.String())
	}

	// Populated hook returns fonts list.
	hFonts := newWithPrefs(dist, false, nil, Hooks{
		ListSystemFonts: func() []string { return []string{"Menlo", "PingFang SC"} },
	}, "")
	rec = doJSONReq(t, hFonts, http.MethodGet, "/api/fonts", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("fonts hook status = %d", rec.Code)
	}
	var resp struct {
		Fonts []string `json:"fonts"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(resp.Fonts, []string{"Menlo", "PingFang SC"}) {
		t.Fatalf("fonts = %v", resp.Fonts)
	}
}

func TestHTTPBgImageUploadGetReplaceDelete(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, false, nil, Hooks{
		ConvertImageToPNG: func(string) ([]byte, error) { return testPNGBytes, nil },
	}, prefsPath)

	// Initial GET returns 404.
	rec := doJSONReq(t, h, http.MethodGet, "/api/bg-image", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("initial GET /api/bg-image status = %d, want 404", rec.Code)
	}

	// Non-image upload returns 400.
	reqBad := httptest.NewRequest(http.MethodPost, "/api/bg-image?name=bad.txt", strings.NewReader("not-an-image"))
	recBad := httptest.NewRecorder()
	h.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("bad upload status = %d, want 400: %s", recBad.Code, recBad.Body.String())
	}

	// Upload valid PNG.
	png1 := append(append([]byte(nil), testPNGBytes...), 0x01)
	req1 := httptest.NewRequest(http.MethodPost, "/api/bg-image?name=wallpaper.png", bytes.NewReader(png1))
	rec1 := httptest.NewRecorder()
	h.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("upload 1 status = %d: %s", rec1.Code, rec1.Body.String())
	}
	var p1 Prefs
	if err := json.Unmarshal(rec1.Body.Bytes(), &p1); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(p1.BgImage, "bg-image-") || !strings.HasSuffix(p1.BgImage, ".png") {
		t.Fatalf("unexpected BgImage = %q", p1.BgImage)
	}

	// GET serves uploaded PNG with Cache-Control: no-store.
	get1 := doJSONReq(t, h, http.MethodGet, "/api/bg-image", nil)
	if get1.Code != http.StatusOK {
		t.Fatalf("GET 1 status = %d", get1.Code)
	}
	if get1.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", get1.Header().Get("Cache-Control"))
	}
	if !bytes.Equal(get1.Body.Bytes(), png1) {
		t.Fatalf("GET 1 body mismatch")
	}

	// Replace with second PNG cleans up old bg-image-* file.
	png2 := append(append([]byte(nil), testPNGBytes...), 0x02)
	req2 := httptest.NewRequest(http.MethodPost, "/api/bg-image?name=wallpaper2.png", bytes.NewReader(png2))
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("upload 2 status = %d: %s", rec2.Code, rec2.Body.String())
	}
	var p2 Prefs
	if err := json.Unmarshal(rec2.Body.Bytes(), &p2); err != nil {
		t.Fatal(err)
	}
	if p2.BgImage == p1.BgImage {
		t.Fatalf("expected new BgImage filename, still %q", p2.BgImage)
	}
	if _, err := os.Stat(filepath.Join(dir, p1.BgImage)); !os.IsNotExist(err) {
		t.Fatalf("old bg image %q still exists: %v", p1.BgImage, err)
	}
	get2 := doJSONReq(t, h, http.MethodGet, "/api/bg-image", nil)
	if get2.Code != http.StatusOK || !bytes.Equal(get2.Body.Bytes(), png2) {
		t.Fatalf("GET 2 status=%d body mismatch", get2.Code)
	}

	// HEIC upload converts via ConvertImageToPNG hook.
	reqHEIC := httptest.NewRequest(http.MethodPost, "/api/bg-image?name=wall.heic", strings.NewReader("heic-bytes"))
	recHEIC := httptest.NewRecorder()
	h.ServeHTTP(recHEIC, reqHEIC)
	if recHEIC.Code != http.StatusOK {
		t.Fatalf("heic upload status = %d: %s", recHEIC.Code, recHEIC.Body.String())
	}

	// DELETE removes file, clears BgImage, and subsequent GET returns 404.
	delRec := doJSONReq(t, h, http.MethodDelete, "/api/bg-image", nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE status = %d: %s", delRec.Code, delRec.Body.String())
	}
	var pDel Prefs
	if err := json.Unmarshal(delRec.Body.Bytes(), &pDel); err != nil {
		t.Fatal(err)
	}
	if pDel.BgImage != "" {
		t.Fatalf("BgImage after DELETE = %q, want empty", pDel.BgImage)
	}
	matches, _ := filepath.Glob(filepath.Join(dir, "bg-image-*"))
	if len(matches) != 0 {
		t.Fatalf("leftover bg-image files after DELETE: %v", matches)
	}
	getAfterDel := doJSONReq(t, h, http.MethodGet, "/api/bg-image", nil)
	if getAfterDel.Code != http.StatusNotFound {
		t.Fatalf("GET after DELETE status = %d, want 404", getAfterDel.Code)
	}
}

func TestHTTPBgImagePickEndpoint(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	srcPNG := filepath.Join(dir, "picked-bg.png")
	if err := os.WriteFile(srcPNG, testPNGBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	// Headless returns 400.
	hHeadless := newWithPrefs(dist, true, nil, Hooks{
		OpenSingleImageDialog: func() (string, error) { return srcPNG, nil },
	}, prefsPath)
	rec := doJSONReq(t, hHeadless, http.MethodPost, "/api/bg-image-pick", nil)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("headless pick status = %d, want 400", rec.Code)
	}

	// Cancelled returns 200 {"cancelled":true}.
	hCancel := newWithPrefs(dist, false, nil, Hooks{
		OpenSingleImageDialog: func() (string, error) { return "", nil },
	}, prefsPath)
	rec = doJSONReq(t, hCancel, http.MethodPost, "/api/bg-image-pick", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"cancelled":true`) {
		t.Fatalf("cancelled pick = %d %s", rec.Code, rec.Body.String())
	}

	// Valid pick stores image and returns {"prefs": Prefs}.
	hPick := newWithPrefs(dist, false, nil, Hooks{
		OpenSingleImageDialog: func() (string, error) { return srcPNG, nil },
	}, prefsPath)
	rec = doJSONReq(t, hPick, http.MethodPost, "/api/bg-image-pick", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("valid pick status = %d: %s", rec.Code, rec.Body.String())
	}
	var pickResp struct {
		Prefs Prefs `json:"prefs"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &pickResp); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(pickResp.Prefs.BgImage, "bg-image-") || !strings.HasSuffix(pickResp.Prefs.BgImage, ".png") {
		t.Fatalf("picked BgImage = %q", pickResp.Prefs.BgImage)
	}
	getRec := doJSONReq(t, hPick, http.MethodGet, "/api/bg-image", nil)
	if getRec.Code != http.StatusOK || !bytes.Equal(getRec.Body.Bytes(), testPNGBytes) {
		t.Fatalf("GET after pick status=%d", getRec.Code)
	}
}

func TestWindowCornerRadiusForStyleAndPrefsHook(t *testing.T) {
	if got := WindowCornerRadiusForStyle("ascii"); got != 0 {
		t.Fatalf("WindowCornerRadiusForStyle(ascii) = %v, want 0", got)
	}
	if got := WindowCornerRadiusForStyle("macos"); got != 10 {
		t.Fatalf("WindowCornerRadiusForStyle(macos) = %v, want 10", got)
	}
	if got := WindowCornerRadiusForStyle(""); got != 10 {
		t.Fatalf("WindowCornerRadiusForStyle(\"\") = %v, want 10", got)
	}

	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	var gotRadii []float64
	var dispatched int
	h := newWithPrefs(dist, false, nil, Hooks{
		Dispatch: func(fn func()) {
			dispatched++
			fn()
		},
		SetWindowCornerRadius: func(radius float64) {
			gotRadii = append(gotRadii, radius)
		},
	}, "")

	rec := doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"uiStyle": "ascii"})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs ascii status = %d: %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"uiStyle": "macos"})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs macos status = %d: %s", rec.Code, rec.Body.String())
	}
	if dispatched != 2 || !reflect.DeepEqual(gotRadii, []float64{0, 10}) {
		t.Fatalf("dispatched=%d gotRadii=%v, want dispatched=2 [0 10]", dispatched, gotRadii)
	}

	// Headless mode must not invoke SetWindowCornerRadius.
	var headlessCalls int
	hHeadless := newWithPrefs(dist, true, nil, Hooks{
		SetWindowCornerRadius: func(float64) { headlessCalls++ },
	}, "")
	rec = doJSONReq(t, hHeadless, http.MethodPost, "/api/prefs", map[string]any{"uiStyle": "ascii"})
	if rec.Code != http.StatusOK {
		t.Fatalf("headless POST /api/prefs status = %d", rec.Code)
	}
	if headlessCalls != 0 {
		t.Fatalf("headlessCalls = %d, want 0", headlessCalls)
	}
}

func TestHTTPFontCSSAndFontFile(t *testing.T) {
	dir := t.TempDir()
	otfBytes := []byte("OTTO-dummy-font-data")
	otfPath := filepath.Join(dir, "TestFont-Regular.otf")
	if err := os.WriteFile(otfPath, otfBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	woff2Path := filepath.Join(dir, "TestFont-BoldItalic.woff2")
	if err := os.WriteFile(woff2Path, []byte("wOF2-dummy"), 0o644); err != nil {
		t.Fatal(err)
	}
	varPath := filepath.Join(dir, "TestFont-Variable.ttf")
	if err := os.WriteFile(varPath, []byte("ttf-variable-dummy"), 0o644); err != nil {
		t.Fatal(err)
	}
	unsupportedPath := filepath.Join(dir, "TestFont.txt")
	if err := os.WriteFile(unsupportedPath, []byte("ignore"), 0o644); err != nil {
		t.Fatal(err)
	}

	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	var resolved []string
	h := newWithPrefs(dist, false, nil, Hooks{
		ResolveFontFaces: func(family string) []FontFace {
			resolved = append(resolved, family)
			if family == "JetBrains Mono" {
				return []FontFace{
					{Weight: 400, Italic: false, Path: otfPath},
					{Weight: 700, Italic: true, Path: woff2Path},
					{Weight: 400, Italic: false, Path: unsupportedPath},
				}
			}
			if family == "Variable Sans" {
				return []FontFace{
					{Weight: 0, Italic: false, Path: varPath},
				}
			}
			return nil
		},
	}, "")

	// Valid family + duplicate + injection string should emit valid @font-face and ignore invalid inputs.
	req := httptest.NewRequest(
		http.MethodGet,
		"/api/font-css?family=JetBrains+Mono&family=JetBrains+Mono&family=bad%3B%7Bcolor%3Ared%7D&family=",
		nil,
	)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/font-css status = %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/css; charset=utf-8" {
		t.Fatalf("Content-Type = %q, want text/css; charset=utf-8", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}
	if !reflect.DeepEqual(resolved, []string{"JetBrains Mono"}) {
		t.Fatalf("resolved families = %v, want [JetBrains Mono]", resolved)
	}
	css := rec.Body.String()
	if strings.Contains(css, "color:red") {
		t.Fatalf("injection leaked into CSS: %s", css)
	}
	if !strings.Contains(css, `font-family: "JetBrains Mono";`) {
		t.Fatalf("missing font-family in CSS: %s", css)
	}
	if !strings.Contains(css, `src: url('font-file?family=JetBrains+Mono&i=0') format('opentype');`) {
		t.Fatalf("missing otf src in CSS: %s", css)
	}
	if !strings.Contains(css, `font-weight: 400;`) || !strings.Contains(css, `font-style: normal;`) {
		t.Fatalf("missing regular weight/style in CSS: %s", css)
	}
	if !strings.Contains(css, `src: url('font-file?family=JetBrains+Mono&i=1') format('woff2');`) ||
		!strings.Contains(css, `font-weight: 700;`) ||
		!strings.Contains(css, `font-style: italic;`) {
		t.Fatalf("missing bold-italic woff2 rule in CSS: %s", css)
	}
	if strings.Contains(css, "i=2") {
		t.Fatalf("unsupported extension unexpectedly emitted in CSS: %s", css)
	}

	// Variable font face with Weight == 0 emits full variable weight range 100 900.
	reqVar := httptest.NewRequest(http.MethodGet, "/api/font-css?family=Variable+Sans", nil)
	recVar := httptest.NewRecorder()
	h.ServeHTTP(recVar, reqVar)
	if recVar.Code != http.StatusOK {
		t.Fatalf("GET /api/font-css?family=Variable+Sans status = %d", recVar.Code)
	}
	varCSS := recVar.Body.String()
	if !strings.Contains(varCSS, `font-family: "Variable Sans";`) ||
		!strings.Contains(varCSS, `src: url('font-file?family=Variable+Sans&i=0') format('truetype');`) ||
		!strings.Contains(varCSS, `font-weight: 100 900;`) ||
		!strings.Contains(varCSS, `font-style: normal;`) {
		t.Fatalf("unexpected variable font CSS: %s", varCSS)
	}

	// GET /api/font-file serves valid local font bytes with font/otf.
	recFile := doJSONReq(t, h, http.MethodGet, "/api/font-file?family=JetBrains+Mono&i=0", nil)
	if recFile.Code != http.StatusOK {
		t.Fatalf("GET /api/font-file status = %d", recFile.Code)
	}
	if ct := recFile.Header().Get("Content-Type"); ct != "font/otf" {
		t.Fatalf("font-file Content-Type = %q, want font/otf", ct)
	}
	if cc := recFile.Header().Get("Cache-Control"); cc != "public, max-age=3600" {
		t.Fatalf("font-file Cache-Control = %q, want public, max-age=3600", cc)
	}
	if !bytes.Equal(recFile.Body.Bytes(), otfBytes) {
		t.Fatalf("font-file body mismatch: got %q", recFile.Body.String())
	}

	// Invalid family, negative index, out-of-range index, and unsupported face return 404.
	badURLs := []string{
		"/api/font-file?family=bad%3B&i=0",
		"/api/font-file?family=&i=0",
		"/api/font-file?family=Unknown&i=0",
		"/api/font-file?family=JetBrains+Mono&i=-1",
		"/api/font-file?family=JetBrains+Mono&i=3",
		"/api/font-file?family=JetBrains+Mono&i=2",
		"/api/font-file?family=JetBrains+Mono&i=abc",
	}
	for _, u := range badURLs {
		recBad := doJSONReq(t, h, http.MethodGet, u, nil)
		if recBad.Code != http.StatusNotFound {
			t.Fatalf("GET %s status = %d, want 404", u, recBad.Code)
		}
	}
}

func TestHTTPRevealEndpoint(t *testing.T) {
	dir := t.TempDir()
	filePath := writeTempFile(t, dir, "report.md", "# Report\n")
	subDir := filepath.Join(dir, "sub")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	var revealedPath string
	var revealErr error
	h := newWithPrefs(dist, false, nil, Hooks{
		RevealFile: func(path string) error {
			revealedPath = path
			return revealErr
		},
	}, "")

	assertErrCode := func(t *testing.T, rec *httptest.ResponseRecorder, wantCode int, wantSubstr string) {
		t.Helper()
		if rec.Code != wantCode {
			t.Fatalf("status = %d, want %d; body = %s", rec.Code, wantCode, rec.Body.String())
		}
		var errBody struct {
			Error string `json:"error"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &errBody); err != nil {
			t.Fatalf("unmarshal error body %q: %v", rec.Body.String(), err)
		}
		if wantSubstr != "" && !strings.Contains(errBody.Error, wantSubstr) {
			t.Fatalf("error = %q, want substring %q", errBody.Error, wantSubstr)
		}
	}

	// Valid existing file calls Hooks.RevealFile with exact trimmed path and returns 200 {}.
	rec := doJSONReq(t, h, http.MethodPost, "/api/reveal", map[string]string{"path": "  " + filePath + "  "})
	if rec.Code != http.StatusOK {
		t.Fatalf("valid reveal status = %d: %s", rec.Code, rec.Body.String())
	}
	if revealedPath != filePath {
		t.Fatalf("revealedPath = %q, want %q", revealedPath, filePath)
	}
	if strings.TrimSpace(rec.Body.String()) != "{}" {
		t.Fatalf("reveal body = %q, want {}", rec.Body.String())
	}

	// Bad JSON, missing/empty path, relative path, and directory path -> 400.
	assertErrCode(t, doJSONReq(t, h, http.MethodPost, "/api/reveal", "{bad"), http.StatusBadRequest, "")
	assertErrCode(t, doJSONReq(t, h, http.MethodPost, "/api/reveal", map[string]string{}), http.StatusBadRequest, "missing path")
	assertErrCode(t, doJSONReq(t, h, http.MethodPost, "/api/reveal", map[string]string{"path": "   "}), http.StatusBadRequest, "missing path")
	assertErrCode(t, doJSONReq(t, h, http.MethodPost, "/api/reveal", map[string]string{"path": "relative/report.md"}), http.StatusBadRequest, "path must be absolute")
	assertErrCode(t, doJSONReq(t, h, http.MethodPost, "/api/reveal", map[string]string{"path": subDir}), http.StatusBadRequest, "path is a directory")

	// Non-existent file -> 404 "文件不存在".
	missingPath := filepath.Join(dir, "missing.md")
	assertErrCode(t, doJSONReq(t, h, http.MethodPost, "/api/reveal", map[string]string{"path": missingPath}), http.StatusNotFound, "文件不存在")

	// Nil RevealFile hook -> 400 "no window".
	hNoHook := newWithPrefs(dist, true, nil, Hooks{}, "")
	assertErrCode(t, doJSONReq(t, hNoHook, http.MethodPost, "/api/reveal", map[string]string{"path": filePath}), http.StatusBadRequest, "no window")

	// RevealFile returning an error -> 500.
	revealErr = fmt.Errorf("finder launch failed")
	assertErrCode(t, doJSONReq(t, h, http.MethodPost, "/api/reveal", map[string]string{"path": filePath}), http.StatusInternalServerError, "finder launch failed")
}

func TestStandaloneServerRejectsCodeAndUnknownText(t *testing.T) {
	dir := t.TempDir()
	goPath := writeTempFile(t, dir, "main.go", "package main\n")
	mkPath := writeTempFile(t, dir, "Makefile", "all:\n\techo ok\n")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	h := newWithPrefs(dist, true, nil, Hooks{}, "")
	for _, p := range []string{goPath, mkPath} {
		rec := doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": p})
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("standalone /api/open %s status=%d, want 400: %s", p, rec.Code, rec.Body.String())
		}
	}

	for _, tc := range []struct {
		name string
		body string
	}{
		{"main.go", "package main\n"},
		{"Makefile", "all:\n"},
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/open-bytes?name="+tc.name, strings.NewReader(tc.body))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("standalone /api/open-bytes %s status=%d, want 400: %s", tc.name, rec.Code, rec.Body.String())
		}
	}
}

func TestOpenPathCanonicalizeAndHomeExpansion(t *testing.T) {
	homeDir := t.TempDir()
	t.Setenv("HOME", homeDir)

	subDir := filepath.Join(homeDir, "notes", "sub")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}
	targetFile := writeTempFile(t, filepath.Join(homeDir, "notes"), "01.req.json", `{"ok":true}`)
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, "")

	// 1. Absolute path with .. and . segments returns cleaned canonical Doc.Path.
	dirtyAbs := filepath.Join(subDir, "..", ".", "01.req.json")
	rec := doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": dirtyAbs})
	if rec.Code != http.StatusOK {
		t.Fatalf("open dirtyAbs status=%d: %s", rec.Code, rec.Body.String())
	}
	var doc office.Doc
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	if doc.Path != targetFile {
		t.Fatalf("doc.Path=%q, want canonical %q", doc.Path, targetFile)
	}

	// 2. ~/... expands in standalone mode.
	rec = doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": "~/notes/01.req.json"})
	if rec.Code != http.StatusOK {
		t.Fatalf("open ~/notes/01.req.json status=%d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	if doc.Path != targetFile {
		t.Fatalf("doc.Path=%q, want expanded %q", doc.Path, targetFile)
	}

	// 3. Plain relative path still rejected with 400 "path must be absolute".
	rec = doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": "relative/a.json"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "path must be absolute") {
		t.Fatalf("open relative path status=%d body=%s, want 400 path must be absolute", rec.Code, rec.Body.String())
	}
}

func TestOutlineWidthPrefsPersistence(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	postWidth := func(w int) Prefs {
		rec := doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"outlineWidth": w})
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /api/prefs outlineWidth=%d status=%d: %s", w, rec.Code, rec.Body.String())
		}
		var out Prefs
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	if got := postWidth(100); got.OutlineWidth != 160 {
		t.Fatalf("outlineWidth=100 clamped to %d, want 160", got.OutlineWidth)
	}
	if got := postWidth(999); got.OutlineWidth != 480 {
		t.Fatalf("outlineWidth=999 clamped to %d, want 480", got.OutlineWidth)
	}
	if got := postWidth(310); got.OutlineWidth != 310 {
		t.Fatalf("outlineWidth=310 got %d, want 310", got.OutlineWidth)
	}

	hReloaded := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)
	rec := doJSONReq(t, hReloaded, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("reloaded GET /api/prefs status=%d: %s", rec.Code, rec.Body.String())
	}
	var reloaded Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &reloaded); err != nil {
		t.Fatal(err)
	}
	if reloaded.OutlineWidth != 310 {
		t.Fatalf("reloaded OutlineWidth=%d, want 310", reloaded.OutlineWidth)
	}

	if got := postWidth(0); got.OutlineWidth != 0 {
		t.Fatalf("outlineWidth=0 got %d, want 0", got.OutlineWidth)
	}
}
