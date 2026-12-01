package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestNormalizeWebURL(t *testing.T) {
	cases := []struct {
		name      string
		raw       string
		wantClean string
		wantCanon string
		wantErr   bool
	}{
		{
			name:      "bare host prepends https",
			raw:       "  docs.qq.com/sheet/abc/  ",
			wantClean: "https://docs.qq.com/sheet/abc/",
			wantCanon: "https://docs.qq.com/sheet/abc",
		},
		{
			name:      "lowercase scheme and host, strip default ports and tracking params",
			raw:       "HTTPS://Docs.QQ.COM:443/doc/xyz/?b=2&utm_source=share&FROM=timeline&fromScene=1&share_source=wx&share_token=tok&source=app&spm=1&timestamp=123&nonce=abc&_t=99&ref=x&cb=1&login_redirect=y&code=c&state=s&a=1#heading",
			wantClean: "https://docs.qq.com:443/doc/xyz/?b=2&utm_source=share&FROM=timeline&fromScene=1&share_source=wx&share_token=tok&source=app&spm=1&timestamp=123&nonce=abc&_t=99&ref=x&cb=1&login_redirect=y&code=c&state=s&a=1#heading",
			wantCanon: "https://docs.qq.com/doc/xyz?a=1&b=2",
		},
		{
			name:      "preserve http non-default port and spa hash route",
			raw:       "http://Wiki.Example.com:8080/#/page/42",
			wantClean: "http://wiki.example.com:8080/#/page/42",
			wantCanon: "http://wiki.example.com:8080/#/page/42",
		},
		{
			name:      "strip http port 80 and keep root slash",
			raw:       "http://example.com:80/",
			wantClean: "http://example.com:80/",
			wantCanon: "http://example.com/",
		},
		{
			name:    "reject empty",
			raw:     "   ",
			wantErr: true,
		},
		{
			name:    "reject javascript scheme",
			raw:     "javascript:alert(1)",
			wantErr: true,
		},
		{
			name:    "reject file scheme",
			raw:     "file:///etc/passwd",
			wantErr: true,
		},
		{
			name:    "reject about blank",
			raw:     "about:blank",
			wantErr: true,
		},
		{
			name:    "reject missing host",
			raw:     "https:///only/path",
			wantErr: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			clean, canon, err := NormalizeWebURL(tc.raw)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error for %q, got clean=%q canon=%q", tc.raw, clean, canon)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error for %q: %v", tc.raw, err)
			}
			if clean != tc.wantClean {
				t.Fatalf("clean = %q, want %q", clean, tc.wantClean)
			}
			if canon != tc.wantCanon {
				t.Fatalf("canon = %q, want %q", canon, tc.wantCanon)
			}
		})
	}
}

func TestDetectWebProvider(t *testing.T) {
	tests := []struct {
		url  string
		want string
	}{
		{"https://www.kdocs.cn/l/abc", "kdocs"},
		{"https://drive.wps.cn/view", "kdocs"},
		{"https://www.wps.com/doc", "kdocs"},
		{"https://acme.feishu.cn/docx/123", "feishu"},
		{"https://feishu.net/sheets/1", "feishu"},
		{"https://larksuite.com/wiki/1", "feishu"},
		{"https://team.larkoffice.com/base/1", "feishu"},
		{"https://alidocs.dingtalk.com/i/nodes/1", "dingtalk"},
		{"https://docs.qq.com/sheet/123", "tencent"},
		{"https://doc.weixin.qq.com/doc/123", "tencent"},
		{"https://www.notion.so/my-page", "notion"},
		{"https://team.notion.site/handbook", "notion"},
		{"https://www.yuque.com/org/book/doc", "yuque"},
		{"https://docs.google.com/document/d/1", "google"},
		{"https://sheets.google.com/spreadsheets/d/1", "google"},
		{"https://slides.google.com/presentation/d/1", "google"},
		{"https://drive.google.com/file/d/1", "google"},
		{"https://myfeishu.cn/fake", "web"},
		{"https://github.com/org/repo", "web"},
		{"", "web"},
	}
	for _, tc := range tests {
		if got := DetectWebProvider(tc.url); got != tc.want {
			t.Errorf("DetectWebProvider(%q) = %q, want %q", tc.url, got, tc.want)
		}
	}
}

func TestIsAuthOrTransientURLAndPlaceholderTitle(t *testing.T) {
	transient := []string{
		"about:blank",
		"about:srcdoc",
		"https://account.wps.cn/login",
		"https://accounts.feishu.cn/accounts/page/login",
		"https://login.dingtalk.com/oauth2",
		"https://passport.feishu.cn/suite/passport/page/login",
		"https://sso.example.com/auth",
		"https://auth.example.com/step",
		"https://oauth.example.com/token",
		"https://open.weixin.qq.com/connect/qrconnect",
		"https://example.com/passport/login",
		"https://example.com/app/singlesign?x=1",
		"https://example.com/app/singlesso",
		"https://example.com/oauth/authorize?client_id=1",
	}
	for _, u := range transient {
		if !IsAuthOrTransientURL(u) {
			t.Errorf("IsAuthOrTransientURL(%q) = false, want true", u)
		}
	}
	normal := []string{
		"https://docs.qq.com/sheet/123",
		"https://acme.feishu.cn/docx/abc",
	}
	for _, u := range normal {
		if IsAuthOrTransientURL(u) {
			t.Errorf("IsAuthOrTransientURL(%q) = true, want false", u)
		}
	}

	placeholders := []string{
		"",
		"   ",
		"https://docs.qq.com/sheet/123",
		"http://example.com",
		"about:blank",
		"加载中",
		"加载中...",
		"加载中…",
		"Loading",
		"Loading...",
		"登录",
		"安全验证",
		"跳转中...",
		"Sign in",
	}
	for _, title := range placeholders {
		if !IsPlaceholderTitle(title) {
			t.Errorf("IsPlaceholderTitle(%q) = false, want true", title)
		}
	}
	realTitles := []string{"Q4 OKR 规划", "Architecture Spec", "Sign in guide"}
	for _, title := range realTitles {
		if IsPlaceholderTitle(title) {
			t.Errorf("IsPlaceholderTitle(%q) = true, want false", title)
		}
	}
}

func TestWebDocsStoreLifecycleAndPersistence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "webdocs.json")
	s := NewWebDocsStore(path)

	// Empty JSON encodes [] not null.
	empty := s.Get()
	raw, err := json.Marshal(empty)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"groups":[]`) || !strings.Contains(string(raw), `"items":[]`) {
		t.Fatalf("empty JSON = %s, want non-nil empty slices", raw)
	}

	// Reject transient URL.
	if _, _, err := s.RecordVisit(VisitWebDocReq{URL: "https://passport.wps.cn/login"}); !errors.Is(err, ErrTransientURL) {
		t.Fatalf("transient err = %v, want ErrTransientURL", err)
	}

	// Record visit with GroupName auto-creates group, tags, note, and non-nil tags.
	it1, lib1, err := s.RecordVisit(VisitWebDocReq{
		URL:       "https://docs.qq.com/sheet/abc/?utm_source=wechat",
		Title:     "Q4 Budget",
		GroupName: "Finance",
		Tags:      []string{"budget", " q4 ", "budget"},
		Note:      "FY26 budget",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(it1.ID, "wd-") || len(it1.ID) != 15 {
		t.Fatalf("item ID = %q, want wd-<12hex>", it1.ID)
	}
	if it1.Provider != "tencent" || it1.VisitCount != 1 {
		t.Fatalf("item = %+v", it1)
	}
	if !reflect.DeepEqual(it1.Tags, []string{"budget", "q4"}) {
		t.Fatalf("tags = %#v", it1.Tags)
	}
	if len(lib1.Groups) != 1 || lib1.Groups[0].Name != "Finance" || !strings.HasPrefix(lib1.Groups[0].ID, "wg-") {
		t.Fatalf("groups = %+v", lib1.Groups)
	}

	// Revisit same canonical URL with case-insensitive groupName and placeholder title.
	it2, _, err := s.RecordVisit(VisitWebDocReq{
		URL:       "https://DOCS.QQ.COM:443/sheet/abc?from=share",
		Title:     "加载中...",
		GroupName: "finance",
	})
	if err != nil {
		t.Fatal(err)
	}
	if it2.ID != it1.ID || it2.VisitCount != 2 || it2.Title != "Q4 Budget" {
		t.Fatalf("revisit item = %+v", it2)
	}
	if len(s.Get().Groups) != 1 {
		t.Fatalf("expected existing Finance group reuse, got %+v", s.Get().Groups)
	}

	// UpdateTitleOnly updates title without incrementing VisitCount.
	it3, _, err := s.RecordVisit(VisitWebDocReq{
		URL:             "https://docs.qq.com/sheet/abc",
		Title:           "Q4 Budget Final",
		UpdateTitleOnly: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if it3.VisitCount != 2 || it3.Title != "Q4 Budget Final" {
		t.Fatalf("title-only update = %+v", it3)
	}

	// UpdateTitleOnly on unknown URL does not create an item.
	if _, _, err := s.RecordVisit(VisitWebDocReq{
		URL:             "https://feishu.cn/docx/missing",
		Title:           "Ghost",
		UpdateTitleOnly: true,
	}); !errors.Is(err, ErrWebDocNotFound) {
		t.Fatalf("missing title-only err = %v, want ErrWebDocNotFound", err)
	}

	// UpdateItem pointer semantics: omitted fields preserved, explicit clears applied.
	emptyStr := ""
	emptyTags := []string{}
	pinnedTrue := true
	pinnedFalse := false
	alias := "Budget Sheet"
	updated, _, err := s.UpdateItem(UpdateWebDocReq{
		ID:     it1.ID,
		Alias:  &alias,
		Pinned: &pinnedTrue,
	})
	if err != nil || updated.Alias != "Budget Sheet" || !updated.Pinned || updated.Note != "FY26 budget" {
		t.Fatalf("partial update = %+v, err=%v", updated, err)
	}
	cleared, _, err := s.UpdateItem(UpdateWebDocReq{
		ID:      it1.ID,
		Alias:   &emptyStr,
		GroupID: &emptyStr,
		Tags:    &emptyTags,
		Note:    &emptyStr,
		Pinned:  &pinnedFalse,
	})
	if err != nil {
		t.Fatal(err)
	}
	if cleared.Alias != "" || cleared.GroupID != "" || cleared.Note != "" || cleared.Pinned || cleared.Tags == nil || len(cleared.Tags) != 0 {
		t.Fatalf("cleared item = %+v", cleared)
	}

	// Reload from disk in a fresh store instance.
	s2 := NewWebDocsStore(path)
	got2 := s2.Get()
	if len(got2.Items) != 1 || got2.Items[0].Title != "Q4 Budget Final" || len(got2.Groups) != 1 {
		t.Fatalf("reloaded library = %+v", got2)
	}

	// DeleteGroup clears member GroupID without deleting item.
	grp2, _, err := s2.CreateGroup("Product", "blue")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s2.UpdateItem(UpdateWebDocReq{ID: it1.ID, GroupID: &grp2.ID}); err != nil {
		t.Fatal(err)
	}
	libAfterDelGrp, err := s2.DeleteGroup(grp2.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(libAfterDelGrp.Items) != 1 || libAfterDelGrp.Items[0].GroupID != "" {
		t.Fatalf("items after DeleteGroup = %+v", libAfterDelGrp.Items)
	}

	// ClearUncategorizedHistory only clears uncategorized/unpinned/untagged/unnoted items.
	_, _, err = s2.RecordVisit(VisitWebDocReq{
		URL:    "https://notion.so/keep-me",
		Title:  "Keep Pinned",
		Pinned: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	libCleared, err := s2.ClearUncategorizedHistory()
	if err != nil {
		t.Fatal(err)
	}
	if len(libCleared.Items) != 1 || libCleared.Items[0].Title != "Keep Pinned" {
		t.Fatalf("items after ClearUncategorizedHistory = %+v", libCleared.Items)
	}
}

func TestWebDocsStorePrunesUncategorizedAt300(t *testing.T) {
	s := NewWebDocsStore(filepath.Join(t.TempDir(), "webdocs.json"))

	// Seed 1 pinned item that should never be pruned.
	pinnedItem, _, err := s.RecordVisit(VisitWebDocReq{
		URL:    "https://docs.qq.com/doc/pinned-oldest",
		Title:  "Pinned Oldest",
		Pinned: true,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Insert 305 uncategorized items directly with deterministic timestamps so
	// pruning order is strictly testable without sleeping.
	s.mu.Lock()
	base := time.Now().UnixMilli()
	for i := 0; i < 305; i++ {
		canon := fmt.Sprintf("https://example.com/doc/%03d", i)
		s.data.Items = append(s.data.Items, WebDocItem{
			ID:             webDocItemID(canon),
			URL:            canon,
			CanonicalURL:   canon,
			Title:          fmt.Sprintf("Doc %03d", i),
			Provider:       "web",
			Tags:           []string{},
			VisitCount:     1,
			FirstVisitedAt: base + int64(i),
			LastVisitedAt:  base + int64(i),
		})
	}
	s.pruneUncategorizedLocked()
	s.persistLocked()
	s.mu.Unlock()

	lib := s.Get()
	if len(lib.Items) != 301 {
		t.Fatalf("len(Items) = %d, want 301 (300 uncategorized + 1 pinned)", len(lib.Items))
	}
	hasPinned := false
	hasOldestUncat := false
	oldestID := webDocItemID("https://example.com/doc/000")
	for _, it := range lib.Items {
		if it.ID == pinnedItem.ID {
			hasPinned = true
		}
		if it.ID == oldestID {
			hasOldestUncat = true
		}
	}
	if !hasPinned {
		t.Fatalf("pinned item was pruned unexpectedly")
	}
	if hasOldestUncat {
		t.Fatalf("oldest uncategorized item should have been pruned")
	}
}

func TestWebDocsAndWebTabHTTPEndpoints(t *testing.T) {
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	prefsPath := filepath.Join(t.TempDir(), "prefs.json")

	// 1. Headless mode checks for /api/webtab/* and /api/open-external.
	hHeadless := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	rec := doJSONReq(t, hHeadless, http.MethodGet, "/api/webtab/capabilities", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"supported":false`) {
		t.Fatalf("headless capabilities = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hHeadless, http.MethodPost, "/api/webtab/open", map[string]string{"tabId": "t1", "url": "https://docs.qq.com"})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"supported":false`) {
		t.Fatalf("headless webtab/open = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hHeadless, http.MethodPost, "/api/webtab/bounds", WebTabBounds{TabID: "t1", Width: 800, Height: 600, Visible: true})
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{}` {
		t.Fatalf("headless webtab/bounds = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hHeadless, http.MethodPost, "/api/webtab/action", WebTabAction{TabID: "t1", Action: "reload"})
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{}` {
		t.Fatalf("headless webtab/action = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hHeadless, http.MethodPost, "/api/webtab/suspend", map[string]bool{"suspended": true})
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"snapshots":{}}` {
		t.Fatalf("headless webtab/suspend = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hHeadless, http.MethodPost, "/api/open-external", map[string]string{"url": "https://docs.qq.com"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("headless open-external status = %d, want 400", rec.Code)
	}

	// 2. Wired GUI hooks + webdocs CRUD + pending-opens URLs.
	var openedExternal string
	var openedReq WebTabOpenReq
	var gotBounds WebTabBounds
	var gotAct WebTabAction
	pendingURLs := []PendingWebOpen{{URL: "https://feishu.cn/docx/1", Group: "Work", Title: "Spec"}}

	hWired := newWithPrefs(dist, false, nil, Hooks{
		DrainPendingWebOpens: func() []PendingWebOpen {
			out := pendingURLs
			pendingURLs = nil
			return out
		},
		OpenExternalURL: func(u string) error {
			openedExternal = u
			return nil
		},
		WebTabs: &WebTabHooks{
			Open: func(req WebTabOpenReq) error {
				openedReq = req
				return nil
			},
			SetBounds: func(b WebTabBounds) error {
				gotBounds = b
				return nil
			},
			Action: func(a WebTabAction) error {
				gotAct = a
				return nil
			},
			SetSuspend: func(suspended bool) (map[string]string, error) {
				if suspended {
					return map[string]string{"t1": "data:image/png;base64,abc"}, nil
				}
				return nil, nil
			},
		},
	}, prefsPath)

	// /api/pending-opens returns paths and urls.
	rec = doJSONReq(t, hWired, http.MethodGet, "/api/pending-opens", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("pending-opens = %d %s", rec.Code, rec.Body.String())
	}
	var pendResp struct {
		Paths []string         `json:"paths"`
		Urls  []PendingWebOpen `json:"urls"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &pendResp); err != nil {
		t.Fatal(err)
	}
	if pendResp.Paths == nil || len(pendResp.Paths) != 0 || len(pendResp.Urls) != 1 || pendResp.Urls[0].URL != "https://feishu.cn/docx/1" {
		t.Fatalf("pending-opens resp = %+v", pendResp)
	}

	// /api/open-external validation and dispatch.
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/open-external", map[string]string{"url": "file:///etc/passwd"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid open-external status = %d, want 400", rec.Code)
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/open-external", map[string]string{"url": "https://feishu.cn/docx/1"})
	if rec.Code != http.StatusOK || openedExternal != "https://feishu.cn/docx/1" {
		t.Fatalf("wired open-external = %d %q", rec.Code, openedExternal)
	}

	// Wired /api/webtab/* endpoints.
	rec = doJSONReq(t, hWired, http.MethodGet, "/api/webtab/capabilities", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"supported":true`) {
		t.Fatalf("wired capabilities = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/open", map[string]string{"tabId": "t1", "url": "docs.qq.com/sheet/1"})
	if rec.Code != http.StatusOK || openedReq.TabID != "t1" || openedReq.URL != "https://docs.qq.com/sheet/1" || openedReq.HasBounds {
		t.Fatalf("wired webtab/open = %d req=%+v body=%s", rec.Code, openedReq, rec.Body.String())
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/open", map[string]any{
		"tabId":   "t2",
		"url":     "feishu.cn/docx/2",
		"x":       12,
		"y":       34,
		"width":   800,
		"height":  600,
		"visible": true,
	})
	if rec.Code != http.StatusOK ||
		openedReq.TabID != "t2" ||
		openedReq.URL != "https://feishu.cn/docx/2" ||
		!openedReq.HasBounds ||
		!openedReq.Visible ||
		openedReq.X != 12 ||
		openedReq.Y != 34 ||
		openedReq.Width != 800 ||
		openedReq.Height != 600 {
		t.Fatalf("wired webtab/open with bounds = %d req=%+v body=%s", rec.Code, openedReq, rec.Body.String())
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/open", map[string]any{
		"tabId":  "t3",
		"url":    "https://docs.qq.com/sheet/1",
		"width":  -10,
		"height": 200,
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("negative width webtab/open status = %d, want 400", rec.Code)
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/open", map[string]any{
		"tabId":  "t3",
		"url":    "https://docs.qq.com/sheet/1",
		"width":  200,
		"height": -5,
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("negative height webtab/open status = %d, want 400", rec.Code)
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/bounds", WebTabBounds{TabID: "t1", X: 10, Y: 20, Width: 900, Height: 700, Visible: true})
	if rec.Code != http.StatusOK || gotBounds.Width != 900 || !gotBounds.Visible {
		t.Fatalf("wired webtab/bounds = %d %+v", rec.Code, gotBounds)
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/action", WebTabAction{TabID: "t1", Action: "invalid-op"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid action status = %d, want 400", rec.Code)
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/action", WebTabAction{TabID: "t1", Action: "navigate", URL: "javascript:alert(1)"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid navigate url status = %d, want 400", rec.Code)
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/action", WebTabAction{TabID: "t1", Action: "navigate", URL: "yuque.com/org/book"})
	if rec.Code != http.StatusOK || gotAct.Action != "navigate" || gotAct.URL != "https://yuque.com/org/book" {
		t.Fatalf("wired webtab/action = %d %+v", rec.Code, gotAct)
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/suspend", map[string]bool{"suspended": true})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"t1":"data:image/png;base64,abc"`) {
		t.Fatalf("wired webtab/suspend true = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/suspend", map[string]bool{"suspended": false})
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"snapshots":{}}` {
		t.Fatalf("wired webtab/suspend false = %d %s", rec.Code, rec.Body.String())
	}

	// /api/webdocs CRUD flow.
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webdocs/groups/create", map[string]string{"name": "Docs", "color": "invalid"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid group color status = %d, want 400", rec.Code)
	}
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webdocs/groups/create", map[string]string{"name": "Docs", "color": "green"})
	if rec.Code != http.StatusOK {
		t.Fatalf("create group = %d %s", rec.Code, rec.Body.String())
	}
	var grpResp struct {
		Group WebDocGroup `json:"group"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &grpResp); err != nil {
		t.Fatal(err)
	}

	// Transient URL is skipped cleanly without recording.
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webdocs/visit", VisitWebDocReq{URL: "https://login.feishu.cn/auth"})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"skipped":true`) {
		t.Fatalf("transient visit = %d %s", rec.Code, rec.Body.String())
	}

	// Visit, update, group update/delete, item delete.
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webdocs/visit", VisitWebDocReq{
		URL:     "https://acme.feishu.cn/docx/xyz?utm_campaign=x",
		Title:   "Design Doc",
		GroupID: grpResp.Group.ID,
		Tags:    []string{"spec"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("visit = %d %s", rec.Code, rec.Body.String())
	}
	var visitResp struct {
		Item    WebDocItem     `json:"item"`
		Library WebDocsLibrary `json:"library"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &visitResp); err != nil {
		t.Fatal(err)
	}
	if visitResp.Item.Provider != "feishu" || len(visitResp.Library.Items) != 1 {
		t.Fatalf("visitResp = %+v", visitResp)
	}

	newAlias := "Main Spec"
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webdocs/update", UpdateWebDocReq{
		ID:    visitResp.Item.ID,
		Alias: &newAlias,
	})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"alias":"Main Spec"`) {
		t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
	}

	newColor := "purple"
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webdocs/groups/update", map[string]any{
		"id":    grpResp.Group.ID,
		"color": newColor,
	})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"color":"purple"`) {
		t.Fatalf("group update = %d %s", rec.Code, rec.Body.String())
	}

	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webdocs/groups/delete", map[string]string{"id": grpResp.Group.ID})
	if rec.Code != http.StatusOK {
		t.Fatalf("group delete = %d %s", rec.Code, rec.Body.String())
	}

	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webdocs/delete", map[string]string{"id": visitResp.Item.ID})
	if rec.Code != http.StatusOK {
		t.Fatalf("item delete = %d %s", rec.Code, rec.Body.String())
	}

	rec = doJSONReq(t, hWired, http.MethodGet, "/api/webdocs", nil)
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"groups":[],"items":[]}` {
		t.Fatalf("final GET /api/webdocs = %d %s", rec.Code, rec.Body.String())
	}
}
