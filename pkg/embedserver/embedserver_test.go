package embedserver

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func doJSON(t *testing.T, h http.Handler, method, target string, payload any) *httptest.ResponseRecorder {
	t.Helper()
	var body []byte
	if payload != nil {
		var err error
		body, err = json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, target, bytes.NewReader(body))
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestEmbedServerHandlerAndGuards(t *testing.T) {
	allowedRoot := t.TempDir()
	outsideRoot := t.TempDir()

	allowedMD := filepath.Join(allowedRoot, "note.md")
	if err := os.WriteFile(allowedMD, []byte("# Hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	outsideMD := filepath.Join(outsideRoot, "secret.md")
	if err := os.WriteFile(outsideMD, []byte("# Secret\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Symlink inside allowedRoot pointing outside -> should be skipped in folder/list.
	_ = os.Symlink(outsideMD, filepath.Join(allowedRoot, "escape.md"))

	h, err := NewHandler(Options{
		DisablePrefsFile: true,
		ValidatePath: func(path string, write bool) error {
			cleanAllowed := filepath.Clean(allowedRoot)
			cleanPath := filepath.Clean(path)
			if cleanPath == cleanAllowed || strings.HasPrefix(cleanPath, cleanAllowed+string(filepath.Separator)) {
				return nil
			}
			return errors.New("path not allowed")
		},
	})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}

	// GET / -> 200 HTML
	rootReq := httptest.NewRequest(http.MethodGet, "/", nil)
	rootRec := httptest.NewRecorder()
	h.ServeHTTP(rootRec, rootReq)
	if rootRec.Code != http.StatusOK || !strings.Contains(rootRec.Body.String(), "<html") {
		t.Fatalf("GET / status=%d bodyLen=%d", rootRec.Code, rootRec.Body.Len())
	}

	// /api/open allowed (200) vs disallowed (403)
	rec := doJSON(t, h, http.MethodPost, "/api/open", map[string]string{"path": allowedMD})
	if rec.Code != http.StatusOK {
		t.Fatalf("open allowed status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPost, "/api/open", map[string]string{"path": outsideMD})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("open disallowed status=%d, want 403: %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPost, "/api/open", map[string]string{"path": "~/foo.md"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("open ~/foo.md in embed mode status=%d, want 400: %s", rec.Code, rec.Body.String())
	}

	// /api/save disallowed (403)
	rec = doJSON(t, h, http.MethodPost, "/api/save", map[string]any{
		"kind":     "md",
		"name":     "secret.md",
		"path":     outsideMD,
		"markdown": "# Modified",
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("save disallowed status=%d, want 403: %s", rec.Code, rec.Body.String())
	}

	// /api/folder/list allowed (200, skipping symlink outside allowedRoot) vs disallowed (403)
	rec = doJSON(t, h, http.MethodPost, "/api/folder/list", map[string]any{"path": allowedRoot, "recordRecent": false})
	if rec.Code != http.StatusOK {
		t.Fatalf("folder/list allowed status=%d body=%s", rec.Code, rec.Body.String())
	}
	var listing struct {
		Entries []struct {
			Name string `json:"name"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listing); err != nil {
		t.Fatal(err)
	}
	for _, entry := range listing.Entries {
		if entry.Name == "escape.md" {
			t.Fatalf("symlink pointing outside allowedRoot should have been skipped")
		}
	}

	rec = doJSON(t, h, http.MethodPost, "/api/folder/list", map[string]any{"path": outsideRoot})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("folder/list disallowed status=%d, want 403: %s", rec.Code, rec.Body.String())
	}

	// /api/rename disallowed (403)
	rec = doJSON(t, h, http.MethodPost, "/api/rename", map[string]string{
		"path":    outsideMD,
		"newName": "other.md",
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("rename disallowed status=%d, want 403: %s", rec.Code, rec.Body.String())
	}

	// /api/open-bytes?name=test.md (200)
	reqBytes := httptest.NewRequest(http.MethodPost, "/api/open-bytes?name=test.md", strings.NewReader("# In-memory"))
	recBytes := httptest.NewRecorder()
	h.ServeHTTP(recBytes, reqBytes)
	if recBytes.Code != http.StatusOK {
		t.Fatalf("open-bytes status=%d body=%s", recBytes.Code, recBytes.Body.String())
	}

	// /api/quit + /api/spawn (403 in embed mode)
	for _, ep := range []struct {
		path string
		body any
	}{
		{"/api/quit", nil},
		{"/api/spawn", map[string]any{"blank": true}},
		{"/api/dialog-open", map[string]any{}},
		{"/api/dialog-open-folder", map[string]any{}},
		{"/api/dialog-save-as?name=x.md", nil},
	} {
		rec = doJSON(t, h, http.MethodPost, ep.path, ep.body)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s status=%d, want 403: %s", ep.path, rec.Code, rec.Body.String())
		}
	}

	// Code files & UTF-8 text fallback open + save round-trip in embed mode,
	// while folder/list keeps standalone supported-doc filtering.
	codeFiles := []struct {
		name     string
		body     string
		updated  string
		wantLang string
	}{
		{"main.go", "package main\n", "package main\nfunc hi() {}\n", "go"},
		{"App.java", "class App {}\n", "class App { int x; }\n", "java"},
		{"lib.rs", "fn a() {}\n", "fn a() { let _ = 1; }\n", "rust"},
		{"index.ts", "export const a = 1;\n", "export const a = 2;\n", "typescript"},
		{"Makefile", "all:\n\techo hi\n", "all:\n\techo bye\n", "txt"},
	}
	for _, cf := range codeFiles {
		p := filepath.Join(allowedRoot, cf.name)
		if err := os.WriteFile(p, []byte(cf.body), 0o644); err != nil {
			t.Fatal(err)
		}
		rec = doJSON(t, h, http.MethodPost, "/api/open", map[string]string{"path": p})
		if rec.Code != http.StatusOK {
			t.Fatalf("embed open %s status=%d body=%s", cf.name, rec.Code, rec.Body.String())
		}
		var opened struct {
			Kind string `json:"kind"`
			Lang string `json:"lang"`
			Text string `json:"text"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &opened); err != nil {
			t.Fatal(err)
		}
		if opened.Kind != "text" || opened.Lang != cf.wantLang || opened.Text != cf.body {
			t.Fatalf("embed open %s = %+v, want lang=%s", cf.name, opened, cf.wantLang)
		}

		// /api/open-bytes
		reqB := httptest.NewRequest(http.MethodPost, "/api/open-bytes?name="+cf.name, strings.NewReader(cf.body))
		recB := httptest.NewRecorder()
		h.ServeHTTP(recB, reqB)
		if recB.Code != http.StatusOK {
			t.Fatalf("embed open-bytes %s status=%d body=%s", cf.name, recB.Code, recB.Body.String())
		}

		// /api/save
		rec = doJSON(t, h, http.MethodPost, "/api/save", map[string]any{
			"kind": "text",
			"name": cf.name,
			"path": p,
			"lang": opened.Lang,
			"eol":  "lf",
			"text": cf.updated,
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("embed save %s status=%d body=%s", cf.name, rec.Code, rec.Body.String())
		}
		savedBytes, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		if string(savedBytes) != cf.updated {
			t.Fatalf("saved %s = %q, want %q", cf.name, string(savedBytes), cf.updated)
		}
	}

	// Binary file returns 400 in embed mode.
	binPath := filepath.Join(allowedRoot, "blob.bin")
	if err := os.WriteFile(binPath, []byte{0x00, 0x01, 0x02, 0xff}, 0o644); err != nil {
		t.Fatal(err)
	}
	rec = doJSON(t, h, http.MethodPost, "/api/open", map[string]string{"path": binPath})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("embed open binary status=%d, want 400: %s", rec.Code, rec.Body.String())
	}

	// folder/list still omits .go and Makefile.
	rec = doJSON(t, h, http.MethodPost, "/api/folder/list", map[string]any{"path": allowedRoot, "recordRecent": false})
	if rec.Code != http.StatusOK {
		t.Fatalf("folder/list status=%d body=%s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listing); err != nil {
		t.Fatal(err)
	}
	for _, entry := range listing.Entries {
		if entry.Name == "main.go" || entry.Name == "Makefile" {
			t.Fatalf("folder/list should still omit %s", entry.Name)
		}
	}
}
