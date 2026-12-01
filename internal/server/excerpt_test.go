package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"

	"goffice/internal/office"
)

func TestPrefsExcerptRoundTripAndPersistence(t *testing.T) {
	dir := t.TempDir()
	prefsDir := filepath.Join(dir, "cfg")
	prefsPath := filepath.Join(prefsDir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	store := newPrefsStore(prefsPath)
	wantDefault := filepath.Join(prefsDir, "摘抄本.md")
	if got := store.DefaultExcerptBookPath(); got != wantDefault {
		t.Fatalf("DefaultExcerptBookPath() = %q, want %q", got, wantDefault)
	}
	if got := newPrefsStore("").DefaultExcerptBookPath(); got != "" {
		t.Fatalf("unbacked DefaultExcerptBookPath() = %q, want empty", got)
	}

	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	// Initial GET exposes computed defaultExcerptBookPath.
	rec := doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs status = %d", rec.Code)
	}
	var initial Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	if initial.DefaultExcerptBookPath != wantDefault {
		t.Fatalf("initial DefaultExcerptBookPath = %q, want %q", initial.DefaultExcerptBookPath, wantDefault)
	}
	if initial.ExcerptBookPath != "" || initial.ExcerptPlainText {
		t.Fatalf("unexpected initial excerpt prefs: %+v", initial)
	}

	// Update excerptBookPath (cleaned) and excerptPlainText.
	customRaw := filepath.Join(dir, "notes", "..", "notes", "clip.docx")
	wantCustom := filepath.Join(dir, "notes", "clip.docx")
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{
		"excerptBookPath":  "  " + customRaw + "  ",
		"excerptPlainText": true,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs status = %d: %s", rec.Code, rec.Body.String())
	}
	var updated Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.ExcerptBookPath != wantCustom || !updated.ExcerptPlainText || updated.DefaultExcerptBookPath != wantDefault {
		t.Fatalf("updated prefs = %+v", updated)
	}

	// prefs.json on disk must persist excerptBookPath and excerptPlainText, but NEVER defaultExcerptBookPath.
	rawPrefs, err := os.ReadFile(prefsPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawPrefs), "defaultExcerptBookPath") {
		t.Fatalf("prefs.json leaked defaultExcerptBookPath: %s", string(rawPrefs))
	}
	if !strings.Contains(string(rawPrefs), wantCustom) || !strings.Contains(string(rawPrefs), `"excerptPlainText": true`) {
		t.Fatalf("prefs.json missing expected excerpt fields: %s", string(rawPrefs))
	}

	// Invalid excerptBookPath (relative or unsupported ext) is ignored on update.
	for _, bad := range []string{"relative/clip.md", filepath.Join(dir, "bad.xlsx")} {
		rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"excerptBookPath": bad})
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /api/prefs invalid path status = %d", rec.Code)
		}
		var afterBad Prefs
		if err := json.Unmarshal(rec.Body.Bytes(), &afterBad); err != nil {
			t.Fatal(err)
		}
		if afterBad.ExcerptBookPath != wantCustom {
			t.Fatalf("invalid excerptBookPath %q overwrote %q with %q", bad, wantCustom, afterBad.ExcerptBookPath)
		}
	}

	// Empty string resets excerptBookPath back to "".
	rec = doJSONReq(t, h, http.MethodPost, "/api/prefs", map[string]any{"excerptBookPath": "   "})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /api/prefs reset status = %d", rec.Code)
	}
	var reset Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &reset); err != nil {
		t.Fatal(err)
	}
	if reset.ExcerptBookPath != "" || reset.DefaultExcerptBookPath != wantDefault {
		t.Fatalf("after reset = %+v", reset)
	}

	// Loading prefs.json with invalid excerptBookPath or injected defaultExcerptBookPath normalizes cleanly.
	tampered := fmt.Sprintf(`{"theme":"dark","zoom":100,"excerptBookPath":"relative.md","defaultExcerptBookPath":"/tmp/evil.md","excerptPlainText":true}`)
	if err := os.WriteFile(prefsPath, []byte(tampered), 0o644); err != nil {
		t.Fatal(err)
	}
	reloaded := newPrefsStore(prefsPath).Get()
	if reloaded.ExcerptBookPath != "" || reloaded.DefaultExcerptBookPath != wantDefault || !reloaded.ExcerptPlainText {
		t.Fatalf("reloaded normalized = %+v", reloaded)
	}
}

func TestExcerptAppendMarkdown(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	// Create new .md inside nested directory.
	mdPath := filepath.Join(dir, "nested", "book.md")
	rec := doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":            mdPath,
		"createIfMissing": true,
		"markdown":        "\r\n> Quote one\n\nFrom [Example](https://example.com)",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create md status = %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Path      string `json:"path"`
		Name      string `json:"name"`
		Kind      string `json:"kind"`
		Created   bool   `json:"created"`
		UndoToken string `json:"undoToken"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Path != mdPath || resp.Name != "book.md" || resp.Kind != "md" || !resp.Created || resp.UndoToken == "" {
		t.Fatalf("unexpected create md resp = %+v", resp)
	}
	gotBytes, err := os.ReadFile(mdPath)
	if err != nil {
		t.Fatal(err)
	}
	wantFirst := "# Pagey 摘抄本\n\n> Quote one\n\nFrom [Example](https://example.com)"
	if string(gotBytes) != wantFirst {
		t.Fatalf("created md = %q, want %q", string(gotBytes), wantFirst)
	}

	// Verify Recent was updated.
	prefsRec := doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	var prefs Prefs
	if err := json.Unmarshal(prefsRec.Body.Bytes(), &prefs); err != nil {
		t.Fatal(err)
	}
	if len(prefs.Recent) == 0 || prefs.Recent[0].Path != mdPath || prefs.Recent[0].Kind != office.KindMD {
		t.Fatalf("recent after md append = %+v", prefs.Recent)
	}

	// Create new .markdown with empty markdown content.
	emptyCreatePath := filepath.Join(dir, "empty-new.markdown")
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":            emptyCreatePath,
		"createIfMissing": true,
		"markdown":        "",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create empty markdown status = %d: %s", rec.Code, rec.Body.String())
	}
	gotEmptyCreate, err := os.ReadFile(emptyCreatePath)
	if err != nil {
		t.Fatal(err)
	}
	if string(gotEmptyCreate) != "# Pagey 摘抄本\n" {
		t.Fatalf("created empty md = %q, want %q", string(gotEmptyCreate), "# Pagey 摘抄本\n")
	}

	// Append to existing empty .md replaces content without extra leading blank lines.
	emptyExistingPath := writeTempFile(t, dir, "blank.md", "   \n\t\n")
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":     emptyExistingPath,
		"markdown": "First entry",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("append empty md status = %d: %s", rec.Code, rec.Body.String())
	}
	if got, _ := os.ReadFile(emptyExistingPath); string(got) != "First entry" {
		t.Fatalf("append to blank md = %q, want %q", string(got), "First entry")
	}

	// Append to non-empty .md trims trailing whitespace/newlines and joins with \n\n.
	if err := os.WriteFile(mdPath, []byte("# Title\n\nExisting   \n\n\t "), 0o644); err != nil {
		t.Fatal(err)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":     mdPath,
		"markdown": "Second entry",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("append existing md status = %d: %s", rec.Code, rec.Body.String())
	}
	if got, _ := os.ReadFile(mdPath); string(got) != "# Title\n\nExisting\n\nSecond entry" {
		t.Fatalf("appended md = %q", string(got))
	}
}

func TestExcerptAppendTextPreservesCRLFAndBOM(t *testing.T) {
	dir := t.TempDir()
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, filepath.Join(dir, "prefs.json"))

	// Create new .txt.
	newTxt := filepath.Join(dir, "notes.txt")
	rec := doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":            newTxt,
		"createIfMissing": true,
		"text":            "hello txt",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create txt status = %d: %s", rec.Code, rec.Body.String())
	}
	var createResp struct {
		Kind    string `json:"kind"`
		Created bool   `json:"created"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &createResp); err != nil {
		t.Fatal(err)
	}
	if createResp.Kind != "txt" || !createResp.Created {
		t.Fatalf("create txt resp = %+v", createResp)
	}
	if got, _ := os.ReadFile(newTxt); string(got) != "hello txt" {
		t.Fatalf("new txt = %q", string(got))
	}

	// Existing .txt with UTF-8 BOM + CRLF preserves both BOM and CRLF.
	bomCRLFPath := filepath.Join(dir, "win.txt")
	orig := append([]byte("\xEF\xBB\xBF"), []byte("Line 1\r\nLine 2\r\n")...)
	if err := os.WriteFile(bomCRLFPath, orig, 0o644); err != nil {
		t.Fatal(err)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path": bomCRLFPath,
		"text": "Line 3\nLine 4",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("append bom crlf txt status = %d: %s", rec.Code, rec.Body.String())
	}
	got, err := os.ReadFile(bomCRLFPath)
	if err != nil {
		t.Fatal(err)
	}
	want := append([]byte("\xEF\xBB\xBF"), []byte("Line 1\r\nLine 2\r\n\r\nLine 3\r\nLine 4")...)
	if !bytes.Equal(got, want) {
		t.Fatalf("bom+crlf txt = %q, want %q", got, want)
	}

	// Existing empty .txt with BOM + CRLF preserves BOM when filled.
	emptyBOMPath := filepath.Join(dir, "empty-bom.txt")
	if err := os.WriteFile(emptyBOMPath, []byte("\xEF\xBB\xBF  \r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path": emptyBOMPath,
		"text": "First\nSecond",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("append empty bom txt status = %d", rec.Code)
	}
	gotEmpty, _ := os.ReadFile(emptyBOMPath)
	wantEmpty := append([]byte("\xEF\xBB\xBF"), []byte("First\r\nSecond")...)
	if !bytes.Equal(gotEmpty, wantEmpty) {
		t.Fatalf("empty bom+crlf txt = %q, want %q", gotEmpty, wantEmpty)
	}
}

func TestExcerptAppendDOCX(t *testing.T) {
	dir := t.TempDir()
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, filepath.Join(dir, "prefs.json"))

	// Create new .docx; incoming blocks should replace the blank placeholder paragraph and force Orig=-1.
	docxPath := filepath.Join(dir, "clip.docx")
	rec := doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":            docxPath,
		"createIfMissing": true,
		"blocks": []office.Block{
			{Orig: 5, Type: "p", Style: "Heading1", Segs: []office.Seg{{T: "Title", B: true}}},
			{Orig: 9, Type: "p", Segs: []office.Seg{{T: "Body text"}}},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create docx status = %d: %s", rec.Code, rec.Body.String())
	}
	var createResp struct {
		Kind    string `json:"kind"`
		Created bool   `json:"created"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &createResp); err != nil {
		t.Fatal(err)
	}
	if createResp.Kind != "docx" || !createResp.Created {
		t.Fatalf("create docx resp = %+v", createResp)
	}

	loaded, err := office.Load(docxPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(loaded.Blocks) != 2 || loaded.Blocks[0].Segs[0].T != "Title" || loaded.Blocks[1].Segs[0].T != "Body text" {
		t.Fatalf("loaded created docx blocks = %+v", loaded.Blocks)
	}

	// Append to existing non-empty .docx preserves existing blocks and appends new ones.
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path": docxPath,
		"blocks": []office.Block{
			{Orig: 0, Type: "p", Text: "Appended paragraph"},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("append docx status = %d: %s", rec.Code, rec.Body.String())
	}
	loaded2, err := office.Load(docxPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(loaded2.Blocks) != 3 ||
		loaded2.Blocks[0].Segs[0].T != "Title" ||
		loaded2.Blocks[1].Segs[0].T != "Body text" ||
		loaded2.Blocks[2].Segs[0].T != "Appended paragraph" {
		t.Fatalf("loaded appended docx blocks = %+v", loaded2.Blocks)
	}

	// Existing blank .docx (single empty paragraph) replaces that paragraph rather than leaving a leading blank line.
	blankDocxPath := filepath.Join(dir, "blank.docx")
	blankDoc := office.BlankDOCX()
	if err := office.Save(blankDoc, blankDocxPath); err != nil {
		t.Fatal(err)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path": blankDocxPath,
		"blocks": []office.Block{
			{Type: "p", Text: "Only paragraph"},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("append blank docx status = %d: %s", rec.Code, rec.Body.String())
	}
	loadedBlank, err := office.Load(blankDocxPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(loadedBlank.Blocks) != 1 || loadedBlank.Blocks[0].Segs[0].T != "Only paragraph" {
		t.Fatalf("loaded blank docx after append = %+v", loadedBlank.Blocks)
	}
}

func TestExcerptAppendValidationAndEmbedMode(t *testing.T) {
	dir := t.TempDir()
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	allowedDir := filepath.Join(dir, "allowed")
	if err := os.MkdirAll(allowedDir, 0o755); err != nil {
		t.Fatal(err)
	}

	h := NewWithOptions(dist, Options{
		Headless:  true,
		EmbedMode: true,
		PrefsPath: filepath.Join(dir, "prefs.json"),
		ValidatePath: func(path string, write bool) error {
			if !strings.HasPrefix(path, allowedDir+string(filepath.Separator)) {
				return fmt.Errorf("outside workspace")
			}
			return nil
		},
	})

	// Unsupported extensions -> 400.
	for _, ext := range []string{".xlsx", ".json", ".csv", ""} {
		p := filepath.Join(allowedDir, "bad"+ext)
		rec := doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
			"path":            p,
			"createIfMissing": true,
			"text":            "x",
		})
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("ext %q status = %d, want 400: %s", ext, rec.Code, rec.Body.String())
		}
	}

	// Relative path -> 400.
	rec := doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":            "relative/notes.md",
		"createIfMissing": true,
		"markdown":        "x",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("relative path status = %d, want 400", rec.Code)
	}

	// Missing file with createIfMissing=false -> 404.
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":            filepath.Join(allowedDir, "missing.md"),
		"createIfMissing": false,
		"markdown":        "x",
	})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing file createIfMissing=false status = %d, want 404", rec.Code)
	}

	// Directory path -> 400.
	subDir := filepath.Join(allowedDir, "dir.md")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":     subDir,
		"markdown": "x",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("directory path status = %d, want 400", rec.Code)
	}

	// EmbedMode ValidatePath rejection -> 403.
	forbiddenPath := filepath.Join(dir, "outside.md")
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":            forbiddenPath,
		"createIfMissing": true,
		"markdown":        "x",
	})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("embed ValidatePath reject status = %d, want 403: %s", rec.Code, rec.Body.String())
	}
}

func TestExcerptUndoRestoreRemoveConflictAndEviction(t *testing.T) {
	dir := t.TempDir()
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, filepath.Join(dir, "prefs.json"))

	// 1. Undo on newly created file removes the file.
	createdPath := filepath.Join(dir, "new-clip.md")
	rec := doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path":            createdPath,
		"createIfMissing": true,
		"markdown":        "Hello",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("append created status = %d", rec.Code)
	}
	var appendResp struct {
		UndoToken string `json:"undoToken"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &appendResp); err != nil {
		t.Fatal(err)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/undo", map[string]string{"token": appendResp.UndoToken})
	if rec.Code != http.StatusOK {
		t.Fatalf("undo created status = %d: %s", rec.Code, rec.Body.String())
	}
	var undoResp struct {
		Path    string `json:"path"`
		Removed bool   `json:"removed"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &undoResp); err != nil {
		t.Fatal(err)
	}
	if undoResp.Path != createdPath || !undoResp.Removed {
		t.Fatalf("undo created resp = %+v", undoResp)
	}
	if _, err := os.Stat(createdPath); !os.IsNotExist(err) {
		t.Fatalf("expected %s to be removed after undo, stat err = %v", createdPath, err)
	}

	// Reusing consumed token returns 404.
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/undo", map[string]string{"token": appendResp.UndoToken})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("reused token status = %d, want 404", rec.Code)
	}

	// 2. Undo on existing file restores exact previous bytes and file mode.
	existingPath := filepath.Join(dir, "existing.txt")
	prevBytes := []byte("original content\n")
	if err := os.WriteFile(existingPath, prevBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path": existingPath,
		"text": "new line",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("append existing status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &appendResp); err != nil {
		t.Fatal(err)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/undo", map[string]string{"token": appendResp.UndoToken})
	if rec.Code != http.StatusOK {
		t.Fatalf("undo existing status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &undoResp); err != nil {
		t.Fatal(err)
	}
	if undoResp.Path != existingPath || undoResp.Removed {
		t.Fatalf("undo existing resp = %+v", undoResp)
	}
	restored, err := os.ReadFile(existingPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(restored, prevBytes) {
		t.Fatalf("restored bytes = %q, want %q", restored, prevBytes)
	}
	info, err := os.Stat(existingPath)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("restored mode = %o, want 0600", info.Mode().Perm())
	}

	// 3. External modification after append causes 409 Conflict.
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
		"path": existingPath,
		"text": "second line",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("append before conflict status = %d", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &appendResp); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(existingPath, []byte("externally modified"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/undo", map[string]string{"token": appendResp.UndoToken})
	if rec.Code != http.StatusConflict {
		t.Fatalf("undo after external edit status = %d, want 409: %s", rec.Code, rec.Body.String())
	}

	// 4. FIFO eviction after 32 entries.
	var tokens []string
	for i := 0; i < maxExcerptUndoEntries+1; i++ {
		p := filepath.Join(dir, fmt.Sprintf("fifo-%02d.md", i))
		rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/append", map[string]any{
			"path":            p,
			"createIfMissing": true,
			"markdown":        fmt.Sprintf("item %d", i),
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("fifo append %d status = %d", i, rec.Code)
		}
		var r struct {
			UndoToken string `json:"undoToken"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &r); err != nil {
			t.Fatal(err)
		}
		tokens = append(tokens, r.UndoToken)
	}
	// First token was evicted -> 404.
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/undo", map[string]string{"token": tokens[0]})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("evicted token status = %d, want 404", rec.Code)
	}
	// Second token is still present -> 200.
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/undo", map[string]string{"token": tokens[1]})
	if rec.Code != http.StatusOK {
		t.Fatalf("retained token status = %d, want 200: %s", rec.Code, rec.Body.String())
	}
}

func TestWebTabExcerptMenuAndCaptureSelection(t *testing.T) {
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}

	// Headless mode fallback.
	hHeadless := newWithPrefs(dist, true, nil, Hooks{}, "")
	rec := doJSONReq(t, hHeadless, http.MethodPost, "/api/webtab/excerpt-menu", map[string]any{
		"items": []string{"a", "b"},
	})
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != "{}" {
		t.Fatalf("headless excerpt-menu = %d %s", rec.Code, rec.Body.String())
	}

	rec = doJSONReq(t, hHeadless, http.MethodPost, "/api/webtab/capture-selection", map[string]any{
		"tabId":             "t1",
		"clipboardFallback": true,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("headless capture-selection status = %d: %s", rec.Code, rec.Body.String())
	}
	var emptyCap map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &emptyCap); err != nil {
		t.Fatal(err)
	}
	wantEmpty := map[string]any{
		"text":          "",
		"html":          "",
		"url":           "",
		"title":         "",
		"fromClipboard": false,
	}
	if !reflect.DeepEqual(emptyCap, wantEmpty) {
		t.Fatalf("headless capture-selection = %#v, want %#v", emptyCap, wantEmpty)
	}

	// Wired GUI mode passthrough & validation.
	var gotMenuJSON string
	var gotTabID string
	var gotFallback bool
	hWired := newWithPrefs(dist, false, nil, Hooks{
		WebTabs: &WebTabHooks{
			SetExcerptMenu: func(menuJSON string) error {
				gotMenuJSON = menuJSON
				return nil
			},
			CaptureSelection: func(tabID string, clipboardFallback bool) (*WebTabSelection, error) {
				gotTabID = tabID
				gotFallback = clipboardFallback
				return &WebTabSelection{
					Text:          "selected text",
					HTML:          "<p>selected text</p>",
					URL:           "https://example.com/article",
					Title:         "Article",
					FromClipboard: false,
				}, nil
			},
		},
	}, "")

	// Invalid JSON bodies rejected with 400.
	for _, bad := range []string{"{bad", "[]", "null", `"str"`} {
		rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/excerpt-menu", bad)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("bad excerpt-menu %s status = %d, want 400", bad, rec.Code)
		}
	}

	menuPayload := `{"enabled":true,"target":"摘抄本.md"}`
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/excerpt-menu", menuPayload)
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != "{}" {
		t.Fatalf("wired excerpt-menu = %d %s", rec.Code, rec.Body.String())
	}
	if gotMenuJSON != menuPayload {
		t.Fatalf("SetExcerptMenu got %q, want %q", gotMenuJSON, menuPayload)
	}

	// Missing tabId -> 400.
	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/capture-selection", map[string]any{"tabId": "  "})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("missing tabId status = %d, want 400", rec.Code)
	}

	rec = doJSONReq(t, hWired, http.MethodPost, "/api/webtab/capture-selection", map[string]any{
		"tabId":             "tab-42",
		"clipboardFallback": true,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("wired capture-selection status = %d: %s", rec.Code, rec.Body.String())
	}
	if gotTabID != "tab-42" || !gotFallback {
		t.Fatalf("CaptureSelection called with (%q, %v)", gotTabID, gotFallback)
	}
	var sel WebTabSelection
	if err := json.Unmarshal(rec.Body.Bytes(), &sel); err != nil {
		t.Fatal(err)
	}
	if sel.Text != "selected text" || sel.HTML != "<p>selected text</p>" || sel.URL != "https://example.com/article" || sel.Title != "Article" {
		t.Fatalf("wired capture-selection resp = %+v", sel)
	}
}

func TestRecentItemGroupLifecycle(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	// 0. Default prefs serializes recentGroups as [] (never null).
	rec := doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs status = %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"recentGroups":[]`) {
		t.Fatalf("expected non-null empty recentGroups in JSON, got %s", rec.Body.String())
	}

	// 1. Create a local doc group via POST /api/recent/groups/create.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/groups/create", map[string]any{
		"name":  "Research",
		"color": "blue",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create recent group status = %d: %s", rec.Code, rec.Body.String())
	}
	var createGrpResp struct {
		Group RecentDocGroup `json:"group"`
		Prefs Prefs          `json:"prefs"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &createGrpResp); err != nil {
		t.Fatal(err)
	}
	groupID := createGrpResp.Group.ID
	if !strings.HasPrefix(groupID, "dg-") {
		t.Fatalf("expected dg- prefix for local group ID, got %q", groupID)
	}
	if len(createGrpResp.Prefs.RecentGroups) != 1 || createGrpResp.Prefs.RecentGroups[0].ID != groupID {
		t.Fatalf("prefs.recentGroups = %+v", createGrpResp.Prefs.RecentGroups)
	}

	// Duplicate name (case-insensitive) -> 409; invalid color -> 400; empty name -> 400.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/groups/create", map[string]any{"name": "research"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate recent group status = %d, want 409", rec.Code)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/groups/create", map[string]any{"name": "Other", "color": "neon"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid color status = %d, want 400", rec.Code)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/groups/create", map[string]any{"name": "   "})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("empty name status = %d, want 400", rec.Code)
	}

	// Update local doc group via POST /api/recent/groups/update.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/groups/update", map[string]any{
		"id":    groupID,
		"name":  "Local Research",
		"color": "green",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("update recent group status = %d: %s", rec.Code, rec.Body.String())
	}
	var updateGrpResp struct {
		Group RecentDocGroup `json:"group"`
		Prefs Prefs          `json:"prefs"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &updateGrpResp); err != nil {
		t.Fatal(err)
	}
	if updateGrpResp.Group.Name != "Local Research" || updateGrpResp.Group.Color != "green" {
		t.Fatalf("updated group = %+v", updateGrpResp.Group)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/groups/update", map[string]any{"id": "dg-missing", "name": "X"})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("update missing group status = %d, want 404", rec.Code)
	}

	// 2. Create two web groups via /api/webdocs/groups/create so we can verify strict isolation.
	rec = doJSONReq(t, h, http.MethodPost, "/api/webdocs/groups/create", map[string]any{
		"name":  "Web Only",
		"color": "amber",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create web group status = %d: %s", rec.Code, rec.Body.String())
	}
	var createWebGrpResp struct {
		Group WebDocGroup `json:"group"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &createWebGrpResp); err != nil {
		t.Fatal(err)
	}
	webGroupID := createWebGrpResp.Group.ID
	if !strings.HasPrefix(webGroupID, "wg-") {
		t.Fatalf("expected wg- prefix for web group ID, got %q", webGroupID)
	}

	rec = doJSONReq(t, h, http.MethodPost, "/api/webdocs/groups/create", map[string]any{
		"name":  "Web Kept",
		"color": "purple",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create second web group status = %d: %s", rec.Code, rec.Body.String())
	}
	var createWebGrp2Resp struct {
		Group WebDocGroup `json:"group"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &createWebGrp2Resp); err != nil {
		t.Fatal(err)
	}
	keptWebGroupID := createWebGrp2Resp.Group.ID

	// 3. Create a .md file, verify wg- assignment fails with 404, then assign dg- group via POST /api/recent/group.
	groupedPath := writeTempFile(t, dir, "grouped-note.md", "# Grouped Note\n")
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/group", map[string]any{
		"path":    groupedPath,
		"groupId": webGroupID,
	})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("assign wg- group to local file status = %d, want 404: %s", rec.Code, rec.Body.String())
	}

	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/group", map[string]any{
		"path":    groupedPath,
		"groupId": groupID,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("set recent group status = %d: %s", rec.Code, rec.Body.String())
	}
	var prefs Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &prefs); err != nil {
		t.Fatal(err)
	}
	if len(prefs.Recent) != 1 || prefs.Recent[0].Path != groupedPath || prefs.Recent[0].GroupID != groupID {
		t.Fatalf("recent after group assign = %+v", prefs.Recent)
	}

	// 4. Re-open the grouped file and open 22 ungrouped temp files; grouped file must keep its GroupID and not be evicted.
	rec = doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": groupedPath})
	if rec.Code != http.StatusOK {
		t.Fatalf("reopen grouped file status = %d: %s", rec.Code, rec.Body.String())
	}
	for i := 0; i < 22; i++ {
		p := writeTempFile(t, dir, fmt.Sprintf("ungrouped-%02d.md", i), fmt.Sprintf("# %d\n", i))
		rec = doJSONReq(t, h, http.MethodPost, "/api/open", map[string]string{"path": p})
		if rec.Code != http.StatusOK {
			t.Fatalf("open ungrouped %d status = %d: %s", i, rec.Code, rec.Body.String())
		}
	}

	rec = doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs status = %d", rec.Code)
	}
	var afterOpen Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &afterOpen); err != nil {
		t.Fatal(err)
	}
	if len(afterOpen.Recent) != maxRecentItems+1 {
		t.Fatalf("len(Recent) = %d, want %d (20 ungrouped + 1 grouped)", len(afterOpen.Recent), maxRecentItems+1)
	}
	foundGrouped := false
	for _, it := range afterOpen.Recent {
		if it.Path == groupedPath {
			foundGrouped = true
			if it.GroupID != groupID {
				t.Fatalf("grouped item lost GroupID: got %q, want %q", it.GroupID, groupID)
			}
		}
	}
	if !foundGrouped {
		t.Fatalf("grouped item %s was evicted from Recent", groupedPath)
	}

	// 5. Non-existent groupId returns 404.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/group", map[string]any{
		"path":    groupedPath,
		"groupId": "dg-does-not-exist",
	})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("non-existent groupId status = %d, want 404: %s", rec.Code, rec.Body.String())
	}

	// 6. Deleting a web group via POST /api/webdocs/groups/delete must NOT alter prefs.recent or prefs.recentGroups.
	rec = doJSONReq(t, h, http.MethodPost, "/api/webdocs/groups/delete", map[string]string{
		"id": webGroupID,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("delete web group status = %d: %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs after web group delete status = %d", rec.Code)
	}
	var afterWebDelete Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &afterWebDelete); err != nil {
		t.Fatal(err)
	}
	if len(afterWebDelete.RecentGroups) != 1 || afterWebDelete.RecentGroups[0].ID != groupID {
		t.Fatalf("prefs.recentGroups altered by web group delete: %+v", afterWebDelete.RecentGroups)
	}
	foundStillGrouped := false
	for _, it := range afterWebDelete.Recent {
		if it.Path == groupedPath && it.GroupID == groupID {
			foundStillGrouped = true
		}
	}
	if !foundStillGrouped {
		t.Fatalf("expected %s to keep GroupID %q after web group delete", groupedPath, groupID)
	}

	// 7. Delete local doc group via POST /api/recent/groups/delete -> Recent item GroupID cleared to "" and webdocs.groups untouched.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/groups/delete", map[string]string{
		"id": groupID,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("delete recent group status = %d: %s", rec.Code, rec.Body.String())
	}
	var afterDelete Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &afterDelete); err != nil {
		t.Fatal(err)
	}
	if afterDelete.RecentGroups == nil || len(afterDelete.RecentGroups) != 0 {
		t.Fatalf("expected empty non-nil recentGroups after delete, got %#v", afterDelete.RecentGroups)
	}
	foundCleared := false
	for _, it := range afterDelete.Recent {
		if it.Path == groupedPath {
			foundCleared = true
			if it.GroupID != "" {
				t.Fatalf("expected GroupID cleared after recent group delete, got %q", it.GroupID)
			}
		}
	}
	if !foundCleared {
		t.Fatalf("expected %s to remain in Recent with empty GroupID after group delete", groupedPath)
	}

	rec = doJSONReq(t, h, http.MethodGet, "/api/webdocs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/webdocs status = %d", rec.Code)
	}
	var webLib WebDocsLibrary
	if err := json.Unmarshal(rec.Body.Bytes(), &webLib); err != nil {
		t.Fatal(err)
	}
	if len(webLib.Groups) != 1 || webLib.Groups[0].ID != keptWebGroupID {
		t.Fatalf("expected webdocs.groups untouched (%q), got %+v", keptWebGroupID, webLib.Groups)
	}

	// 8. normalizePrefs strips orphaned / legacy wg- groupIds and normalizes recentGroups on load.
	rawPrefs := Prefs{
		Theme: "dark",
		Zoom:  100,
		RecentGroups: []RecentDocGroup{
			{ID: "dg-b", Name: " Beta ", Color: "invalid-color", CreatedAt: 20, Order: 5},
			{ID: "dg-a", Name: " Alpha ", Color: "blue", CreatedAt: 10, Order: 1},
			{ID: "dg-a", Name: "Dup Alpha", Color: "green", CreatedAt: 30, Order: 0},
		},
		Recent: []RecentItem{
			{Path: groupedPath, Name: "grouped-note.md", Kind: office.KindMD, GroupID: "wg-legacy-123"},
			{Path: writeTempFile(t, dir, "valid-group.md", "# V\n"), Name: "valid-group.md", Kind: office.KindMD, GroupID: "dg-a"},
			{Path: writeTempFile(t, dir, "orphan-group.md", "# O\n"), Name: "orphan-group.md", Kind: office.KindMD, GroupID: "dg-missing"},
		},
	}
	b, err := json.MarshalIndent(rawPrefs, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	legacyPrefsPath := filepath.Join(dir, "legacy-prefs.json")
	if err := os.WriteFile(legacyPrefsPath, b, 0o600); err != nil {
		t.Fatal(err)
	}
	reloaded := newPrefsStore(legacyPrefsPath).Get()
	if len(reloaded.RecentGroups) != 2 {
		t.Fatalf("normalized recentGroups len = %d, want 2: %+v", len(reloaded.RecentGroups), reloaded.RecentGroups)
	}
	if reloaded.RecentGroups[0].ID != "dg-a" || reloaded.RecentGroups[0].Name != "Alpha" || reloaded.RecentGroups[0].Order != 0 {
		t.Fatalf("normalized recentGroups[0] = %+v", reloaded.RecentGroups[0])
	}
	if reloaded.RecentGroups[1].ID != "dg-b" || reloaded.RecentGroups[1].Name != "Beta" || reloaded.RecentGroups[1].Color != "" || reloaded.RecentGroups[1].Order != 1 {
		t.Fatalf("normalized recentGroups[1] = %+v", reloaded.RecentGroups[1])
	}
	if reloaded.Recent[0].GroupID != "" {
		t.Fatalf("expected legacy wg- GroupID stripped, got %q", reloaded.Recent[0].GroupID)
	}
	if reloaded.Recent[1].GroupID != "dg-a" {
		t.Fatalf("expected valid dg-a GroupID kept, got %q", reloaded.Recent[1].GroupID)
	}
	if reloaded.Recent[2].GroupID != "" {
		t.Fatalf("expected orphaned dg-missing GroupID stripped, got %q", reloaded.Recent[2].GroupID)
	}
}

func TestExcerptEnsureBook(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	// 1. Non-existent .md path auto-created and returned as valid Doc.
	mdPath := filepath.Join(dir, "books", "摘抄本.md")
	rec := doJSONReq(t, h, http.MethodPost, "/api/excerpt/ensure-book", map[string]string{"path": mdPath})
	if rec.Code != http.StatusOK {
		t.Fatalf("ensure-book .md status = %d: %s", rec.Code, rec.Body.String())
	}
	var mdDoc office.Doc
	if err := json.Unmarshal(rec.Body.Bytes(), &mdDoc); err != nil {
		t.Fatal(err)
	}
	if mdDoc.Kind != office.KindMD || mdDoc.Path != mdPath || mdDoc.Name != "摘抄本.md" || mdDoc.Markdown != "# Pagey 摘抄本\n" {
		t.Fatalf("unexpected .md doc = %+v", mdDoc)
	}

	// 2. Non-existent .txt path auto-created and returned as valid Doc.
	txtPath := filepath.Join(dir, "books", "clips.txt")
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/ensure-book", map[string]string{"path": txtPath})
	if rec.Code != http.StatusOK {
		t.Fatalf("ensure-book .txt status = %d: %s", rec.Code, rec.Body.String())
	}
	var txtDoc office.Doc
	if err := json.Unmarshal(rec.Body.Bytes(), &txtDoc); err != nil {
		t.Fatal(err)
	}
	if txtDoc.Kind != office.KindText || txtDoc.Path != txtPath || txtDoc.Name != "clips.txt" || txtDoc.Lang != "txt" {
		t.Fatalf("unexpected .txt doc = %+v", txtDoc)
	}

	// 3. Non-existent .docx path auto-created and returned as valid Doc.
	docxPath := filepath.Join(dir, "books", "clips.docx")
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/ensure-book", map[string]string{"path": docxPath})
	if rec.Code != http.StatusOK {
		t.Fatalf("ensure-book .docx status = %d: %s", rec.Code, rec.Body.String())
	}
	var docxDoc office.Doc
	if err := json.Unmarshal(rec.Body.Bytes(), &docxDoc); err != nil {
		t.Fatal(err)
	}
	if docxDoc.Kind != office.KindDOCX || docxDoc.Path != docxPath || docxDoc.Name != "clips.docx" || len(docxDoc.Blocks) == 0 {
		t.Fatalf("unexpected .docx doc = %+v", docxDoc)
	}

	// 4. Existing .md preserves contents without overwriting.
	existingContent := "# Custom Title\n\nExisting excerpt.\n"
	if err := os.WriteFile(mdPath, []byte(existingContent), 0o644); err != nil {
		t.Fatal(err)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/ensure-book", map[string]string{"path": mdPath})
	if rec.Code != http.StatusOK {
		t.Fatalf("ensure-book existing .md status = %d: %s", rec.Code, rec.Body.String())
	}
	var existingDoc office.Doc
	if err := json.Unmarshal(rec.Body.Bytes(), &existingDoc); err != nil {
		t.Fatal(err)
	}
	if existingDoc.Markdown != existingContent {
		t.Fatalf("existing .md overwritten: got %q, want %q", existingDoc.Markdown, existingContent)
	}

	// 5. Invalid .xlsx returns 400.
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/ensure-book", map[string]string{
		"path": filepath.Join(dir, "bad.xlsx"),
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid .xlsx status = %d, want 400: %s", rec.Code, rec.Body.String())
	}

	// 6. Relative path returns 400.
	rec = doJSONReq(t, h, http.MethodPost, "/api/excerpt/ensure-book", map[string]string{
		"path": "relative/book.md",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("relative path status = %d, want 400: %s", rec.Code, rec.Body.String())
	}
}
