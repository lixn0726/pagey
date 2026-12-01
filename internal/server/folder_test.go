package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"goffice/internal/office"
)

func TestScanFolderFilteringAndSorting(t *testing.T) {
	root := t.TempDir()

	// Supported files at root (mixed case names to test case-insensitive + tie-breaker sort).
	writeTempFile(t, root, "zeta.txt", "z")
	writeTempFile(t, root, "Alpha.md", "# a")
	writeTempFile(t, root, "alpha.csv", "a,b\n")
	writeTempFile(t, root, "Beta.json", "{}")
	writeTempFile(t, root, "beta.yaml", "k: v\n")

	// Unsupported and hidden files at root.
	writeTempFile(t, root, "photo.png", "png")
	writeTempFile(t, root, "legacy.doc", "doc")
	writeTempFile(t, root, ".DS_Store", "ds")
	writeTempFile(t, root, ".hidden.md", "hidden")

	// Hidden dir with supported file -> skipped.
	gitDir := filepath.Join(root, ".git")
	if err := os.MkdirAll(gitDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeTempFile(t, gitDir, "config.txt", "git")

	// Ignored noisy dirs (exact & mixed case) -> skipped.
	for _, d := range []string{"node_modules", "Vendor", "dist", "build", "target", "__pycache__", "venv"} {
		p := filepath.Join(root, d)
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
		writeTempFile(t, p, "inside.json", "{}")
	}

	// macOS bundle dirs -> skipped.
	for _, d := range []string{"MyApp.app", "Core.framework", "Test.xcodeproj"} {
		p := filepath.Join(root, d)
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
		writeTempFile(t, p, "Info.xml", "<plist/>")
	}

	// Empty dir and dir with only unsupported/hidden files -> pruned.
	if err := os.MkdirAll(filepath.Join(root, "emptyDir"), 0o755); err != nil {
		t.Fatal(err)
	}
	onlyUnsupported := filepath.Join(root, "assets")
	if err := os.MkdirAll(onlyUnsupported, 0o755); err != nil {
		t.Fatal(err)
	}
	writeTempFile(t, onlyUnsupported, "logo.png", "png")
	writeTempFile(t, onlyUnsupported, ".keep.md", "hidden")

	// Valid subdirectories (including nested pruning).
	subB := filepath.Join(root, "subB")
	subA := filepath.Join(root, "SubA")
	nested := filepath.Join(subA, "inner")
	if err := os.MkdirAll(subB, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(subA, "emptyChild"), 0o755); err != nil {
		t.Fatal(err)
	}
	writeTempFile(t, subB, "notes.markdown", "md")
	writeTempFile(t, nested, "query.sql", "SELECT 1;")

	// Case tie-breaker files inside subB: "Same.md" and "same.md" on case-sensitive FS.
	// On case-insensitive macOS APFS they'd collide, so test different prefixes with same lower name via subdir/files?
	// We already have Alpha.md < alpha.csv and Beta.json < beta.yaml; test "item.txt" vs "Item.md".
	writeTempFile(t, subB, "Item.md", "1")
	writeTempFile(t, subB, "item.txt", "2")

	// Symlinks: symlinked dir (cyclic) skipped; symlinked supported file allowed; broken symlink skipped.
	outsideDir := t.TempDir()
	outsideFile := writeTempFile(t, outsideDir, "linked.xlsx", "fake-xlsx")
	if err := os.Symlink(root, filepath.Join(root, "loopDir")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if err := os.Symlink(outsideDir, filepath.Join(root, "extDir")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideFile, filepath.Join(root, "linked.xlsx")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outsideDir, "missing.md"), filepath.Join(root, "broken.md")); err != nil {
		t.Fatal(err)
	}

	listing, err := scanFolder(root)
	if err != nil {
		t.Fatalf("scanFolder: %v", err)
	}
	if listing.Path != filepath.Clean(root) || listing.Name != filepath.Base(root) {
		t.Fatalf("meta mismatch: path=%q name=%q", listing.Path, listing.Name)
	}
	if listing.Truncated {
		t.Fatalf("expected Truncated=false")
	}
	if listing.FileCount != 10 {
		t.Fatalf("FileCount = %d, want 10", listing.FileCount)
	}

	// Verify directory-first case-insensitive order at root:
	// Dirs: SubA, subB
	// Files: alpha.csv, Alpha.md, Beta.json, beta.yaml, linked.xlsx, zeta.txt
	wantRootNames := []string{"SubA", "subB", "alpha.csv", "Alpha.md", "Beta.json", "beta.yaml", "linked.xlsx", "zeta.txt"}
	if len(listing.Entries) != len(wantRootNames) {
		var got []string
		for _, e := range listing.Entries {
			got = append(got, e.Name)
		}
		t.Fatalf("root entries = %v, want %v", got, wantRootNames)
	}
	for i, want := range wantRootNames {
		if listing.Entries[i].Name != want {
			t.Fatalf("root entry[%d] = %q, want %q", i, listing.Entries[i].Name, want)
		}
	}

	// Check SubA -> inner -> query.sql relPath and metadata.
	eSubA := listing.Entries[0]
	if !eSubA.IsDir || len(eSubA.Children) != 1 || eSubA.Children[0].Name != "inner" {
		t.Fatalf("SubA children = %+v", eSubA.Children)
	}
	qSQL := eSubA.Children[0].Children[0]
	if qSQL.IsDir || qSQL.Kind != office.KindText || qSQL.RelPath != "SubA/inner/query.sql" || qSQL.Size <= 0 || qSQL.ModTime <= 0 {
		t.Fatalf("query.sql entry = %+v", qSQL)
	}

	// Check symlinked file metadata.
	var linked *FolderEntry
	for i := range listing.Entries {
		if listing.Entries[i].Name == "linked.xlsx" {
			linked = &listing.Entries[i]
			break
		}
	}
	if linked == nil || linked.IsDir || linked.Kind != office.KindXLSX || linked.Size != int64(len("fake-xlsx")) {
		t.Fatalf("linked.xlsx entry = %+v", linked)
	}
}

func TestScanFolderEmptyAndErrors(t *testing.T) {
	emptyRoot := t.TempDir()
	listing, err := scanFolder(emptyRoot)
	if err != nil {
		t.Fatalf("scanFolder empty: %v", err)
	}
	if listing.Entries == nil || len(listing.Entries) != 0 || listing.FileCount != 0 {
		t.Fatalf("empty listing = %+v", listing)
	}
	b, err := json.Marshal(listing)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"entries":[]`) {
		t.Fatalf("JSON %s must encode entries as []", string(b))
	}

	filePath := writeTempFile(t, emptyRoot, "file.md", "hi")
	if _, err := scanFolder(filePath); err == nil {
		t.Fatalf("expected error scanning non-directory file")
	}
	if _, err := scanFolder(filepath.Join(emptyRoot, "does-not-exist")); err == nil {
		t.Fatalf("expected error scanning missing directory")
	}
}

func TestScanFolderDepthAndEntryLimits(t *testing.T) {
	// Depth limit: root children at depth 0; do not descend past depth >= maxFolderDepth (10).
	depthRoot := t.TempDir()
	cur := depthRoot
	for d := 0; d <= maxFolderDepth+1; d++ {
		writeTempFile(t, cur, fmt.Sprintf("f%02d.md", d), "x")
		cur = filepath.Join(cur, fmt.Sprintf("d%02d", d))
		if err := os.MkdirAll(cur, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	// Extra deep file beyond maxFolderDepth.
	writeTempFile(t, cur, "too_deep.md", "x")

	depthListing, err := scanFolder(depthRoot)
	if err != nil {
		t.Fatalf("scanFolder depth: %v", err)
	}
	// Root has f00.md (depth 0), d00 -> f01.md (depth 1), ..., d09 -> f10.md (depth 10).
	// d10 is at depth 10 >= maxFolderDepth so it is NOT descended into.
	if depthListing.FileCount != maxFolderDepth+1 {
		t.Fatalf("depth FileCount = %d, want %d", depthListing.FileCount, maxFolderDepth+1)
	}

	// Entry cap: 2005 supported files should truncate at 2000.
	capRoot := t.TempDir()
	for i := 0; i < maxFolderEntries+5; i++ {
		writeTempFile(t, capRoot, fmt.Sprintf("file_%04d.txt", i), "x")
	}
	capListing, err := scanFolder(capRoot)
	if err != nil {
		t.Fatalf("scanFolder cap: %v", err)
	}
	if capListing.FileCount != maxFolderEntries || !capListing.Truncated {
		t.Fatalf("cap FileCount=%d Truncated=%v, want %d/true", capListing.FileCount, capListing.Truncated, maxFolderEntries)
	}

	// Directory visit cap: > maxFolderDirsVisited (1000) should mark Truncated=true.
	dirsRoot := t.TempDir()
	for i := 0; i < maxFolderDirsVisited+2; i++ {
		d := filepath.Join(dirsRoot, fmt.Sprintf("d_%04d", i))
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
		writeTempFile(t, d, "a.md", "a")
	}
	dirsListing, err := scanFolder(dirsRoot)
	if err != nil {
		t.Fatalf("scanFolder dirs cap: %v", err)
	}
	if dirsListing.FileCount != maxFolderDirsVisited || !dirsListing.Truncated {
		t.Fatalf("dirs cap FileCount=%d Truncated=%v, want %d/true", dirsListing.FileCount, dirsListing.Truncated, maxFolderDirsVisited)
	}
}

func TestPrefsStoreFolderHistoryAndSidebar(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	store := newPrefsStore(prefsPath)

	// Default JSON has recentFolders: [].
	got := store.Get()
	if got.RecentFolders == nil || len(got.RecentFolders) != 0 {
		t.Fatalf("default RecentFolders = %#v, want non-nil empty", got.RecentFolders)
	}
	raw, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"recentFolders":[]`) {
		t.Fatalf("JSON %s missing \"recentFolders\":[]", string(raw))
	}

	// Nil / empty path ignored.
	store.AddRecentFolder("")
	var nilStore *PrefsStore
	nilStore.AddRecentFolder(dir)
	if len(store.Get().RecentFolders) != 0 {
		t.Fatalf("expected 0 folders after empty AddRecentFolder")
	}

	// Add 17 folders -> capped at 15, newest first, deduped on clean path.
	var folders []string
	for i := 0; i < 17; i++ {
		fd := filepath.Join(dir, fmt.Sprintf("folder-%02d", i))
		if err := os.MkdirAll(fd, 0o755); err != nil {
			t.Fatal(err)
		}
		folders = append(folders, fd)
		store.AddRecentFolder(fd)
	}
	got = store.Get()
	if len(got.RecentFolders) != maxRecentFolders {
		t.Fatalf("len(RecentFolders) = %d, want %d", len(got.RecentFolders), maxRecentFolders)
	}
	if got.RecentFolders[0].Path != folders[16] || got.RecentFolders[14].Path != folders[2] {
		t.Fatalf("order mismatch: first=%s last=%s", got.RecentFolders[0].Path, got.RecentFolders[14].Path)
	}

	// Re-add folder[5] with trailing slash / dot -> deduped via filepath.Clean and moved to top.
	store.AddRecentFolder(folders[5] + string(filepath.Separator) + ".")
	got = store.Get()
	if len(got.RecentFolders) != maxRecentFolders || got.RecentFolders[0].Path != folders[5] {
		t.Fatalf("dedup failed: len=%d first=%s want=%s", len(got.RecentFolders), got.RecentFolders[0].Path, folders[5])
	}

	// Independent pruning of Recent (files) vs RecentFolders (dirs):
	// Remove folders[5] and turn folders[6] into a file, while keeping a valid Recent file.
	validFile := writeTempFile(t, dir, "keep.csv", "a\n")
	goneFile := writeTempFile(t, dir, "gone.csv", "b\n")
	store.AddRecent(&office.Doc{Path: validFile, Name: "keep.csv", Kind: office.KindCSV})
	store.AddRecent(&office.Doc{Path: goneFile, Name: "gone.csv", Kind: office.KindCSV})

	if err := os.RemoveAll(folders[5]); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(folders[6]); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(folders[6], []byte("now-a-file"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(goneFile); err != nil {
		t.Fatal(err)
	}

	got = store.Get()
	if len(got.Recent) != 1 || got.Recent[0].Path != validFile {
		t.Fatalf("pruned Recent = %+v, want only %s", got.Recent, validFile)
	}
	if len(got.RecentFolders) != maxRecentFolders-2 {
		t.Fatalf("pruned RecentFolders len = %d, want %d", len(got.RecentFolders), maxRecentFolders-2)
	}
	for _, f := range got.RecentFolders {
		if f.Path == folders[5] || f.Path == folders[6] {
			t.Fatalf("invalid folder %s was not pruned", f.Path)
		}
	}

	// RemoveRecentFolder single + all.
	target := got.RecentFolders[1].Path
	got = store.RemoveRecentFolder(target, false)
	for _, f := range got.RecentFolders {
		if f.Path == target {
			t.Fatalf("folder %s should have been removed", target)
		}
	}
	got = store.RemoveRecentFolder("", true)
	if got.RecentFolders == nil || len(got.RecentFolders) != 0 {
		t.Fatalf("RemoveRecentFolder(all=true) = %#v, want empty non-nil", got.RecentFolders)
	}

	// SidebarSide & SidebarWidth normalization & persistence.
	right := "right"
	wSmall := 100
	got = store.UpdatePatch(PrefsPatch{SidebarSide: &right, SidebarWidth: &wSmall})
	if got.SidebarSide != "right" || got.SidebarWidth != 180 {
		t.Fatalf("sidebar patch small = (%q, %d), want (right, 180)", got.SidebarSide, got.SidebarWidth)
	}
	badSide := "center"
	wLarge := 900
	got = store.UpdatePatch(PrefsPatch{SidebarSide: &badSide, SidebarWidth: &wLarge})
	if got.SidebarSide != "right" || got.SidebarWidth != 480 {
		t.Fatalf("sidebar patch large = (%q, %d), want (right, 480)", got.SidebarSide, got.SidebarWidth)
	}
	left := "left"
	wValid := 300
	got = store.UpdatePatch(PrefsPatch{SidebarSide: &left, SidebarWidth: &wValid})
	if got.SidebarSide != "left" || got.SidebarWidth != 300 {
		t.Fatalf("sidebar patch valid = (%q, %d), want (left, 300)", got.SidebarSide, got.SidebarWidth)
	}
	reloaded := newPrefsStore(prefsPath).Get()
	if reloaded.SidebarSide != "left" || reloaded.SidebarWidth != 300 {
		t.Fatalf("reloaded sidebar = (%q, %d), want (left, 300)", reloaded.SidebarSide, reloaded.SidebarWidth)
	}
	wZero := 0
	emptySide := ""
	got = store.UpdatePatch(PrefsPatch{SidebarSide: &emptySide, SidebarWidth: &wZero})
	if got.SidebarSide != "" || got.SidebarWidth != 0 {
		t.Fatalf("sidebar reset = (%q, %d), want (\"\", 0)", got.SidebarSide, got.SidebarWidth)
	}
}

func TestHTTPFolderAndSidebarEndpoints(t *testing.T) {
	dir := t.TempDir()
	folderA := filepath.Join(dir, "projA")
	folderB := filepath.Join(dir, "projB")
	if err := os.MkdirAll(folderA, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(folderB, 0o755); err != nil {
		t.Fatal(err)
	}
	fileInA := writeTempFile(t, folderA, "readme.md", "# A")
	writeTempFile(t, folderB, "data.csv", "a,b\n")

	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	prefsPath := filepath.Join(dir, "prefs.json")

	// 1. GUI mode /api/dialog-open-folder: select, cancel, error.
	var picked string
	var pickErr error
	var revealed string
	hGUI := newWithPrefs(dist, false, nil, Hooks{
		OpenFolderDialog: func() (string, error) {
			return picked, pickErr
		},
		RevealFile: func(path string) error {
			revealed = path
			return nil
		},
	}, prefsPath)

	// Cancel -> {"cancelled": true}
	picked = ""
	rec := doJSONReq(t, hGUI, http.MethodPost, "/api/dialog-open-folder", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"cancelled":true`) {
		t.Fatalf("dialog cancel = %d %s", rec.Code, rec.Body.String())
	}

	// Select folderA -> 200 FolderListing + recorded in prefs.
	picked = folderA
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/dialog-open-folder", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("dialog select = %d %s", rec.Code, rec.Body.String())
	}
	var listing FolderListing
	if err := json.Unmarshal(rec.Body.Bytes(), &listing); err != nil {
		t.Fatal(err)
	}
	if listing.Path != folderA || listing.FileCount != 1 {
		t.Fatalf("dialog select listing = %+v", listing)
	}

	// Error -> 500.
	pickErr = fmt.Errorf("dialog failed")
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/dialog-open-folder", nil)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("dialog err = %d %s", rec.Code, rec.Body.String())
	}

	// 2. Headless mode /api/dialog-open-folder.
	hHeadless := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)
	rec = doJSONReq(t, hHeadless, http.MethodPost, "/api/dialog-open-folder", map[string]string{})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "no window") {
		t.Fatalf("headless no path = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hHeadless, http.MethodPost, "/api/dialog-open-folder", map[string]string{"path": folderB})
	if rec.Code != http.StatusOK {
		t.Fatalf("headless with path = %d %s", rec.Code, rec.Body.String())
	}

	// Check both folderA and folderB were recorded.
	rec = doJSONReq(t, hGUI, http.MethodGet, "/api/prefs", nil)
	var prefs Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &prefs); err != nil {
		t.Fatal(err)
	}
	if len(prefs.RecentFolders) != 2 || prefs.RecentFolders[0].Path != folderB || prefs.RecentFolders[1].Path != folderA {
		t.Fatalf("recentFolders after dialog opens = %+v", prefs.RecentFolders)
	}

	// 3. /api/folder/list validation and recordRecent true / false / omitted.
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/folder/list", map[string]string{})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "missing path") {
		t.Fatalf("missing path = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/folder/list", map[string]string{"path": "relative/dir"})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "path must be absolute") {
		t.Fatalf("relative path = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/folder/list", map[string]string{"path": filepath.Join(dir, "missing")})
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "文件夹不存在") {
		t.Fatalf("missing dir = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/folder/list", map[string]string{"path": fileInA})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "路径不是文件夹") {
		t.Fatalf("file as dir = %d %s", rec.Code, rec.Body.String())
	}

	// recordRecent: false does not reorder or add folderC.
	folderC := filepath.Join(dir, "projC")
	if err := os.MkdirAll(folderC, 0o755); err != nil {
		t.Fatal(err)
	}
	writeTempFile(t, folderC, "c.md", "c")
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/folder/list", map[string]any{"path": folderC, "recordRecent": false})
	if rec.Code != http.StatusOK {
		t.Fatalf("folder/list recordRecent=false = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hGUI, http.MethodGet, "/api/prefs", nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &prefs)
	if len(prefs.RecentFolders) != 2 {
		t.Fatalf("expected folderC not recorded, got %+v", prefs.RecentFolders)
	}

	// recordRecent omitted (default true) records folderC.
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/folder/list", map[string]any{"path": folderC})
	if rec.Code != http.StatusOK {
		t.Fatalf("folder/list default = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hGUI, http.MethodGet, "/api/prefs", nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &prefs)
	if len(prefs.RecentFolders) != 3 || prefs.RecentFolders[0].Path != folderC {
		t.Fatalf("expected folderC at index 0, got %+v", prefs.RecentFolders)
	}

	// 4. /api/recent-folders/remove single + all.
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/recent-folders/remove", map[string]any{"path": folderB})
	if rec.Code != http.StatusOK {
		t.Fatalf("remove single = %d %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &prefs)
	if len(prefs.RecentFolders) != 2 || prefs.RecentFolders[0].Path != folderC || prefs.RecentFolders[1].Path != folderA {
		t.Fatalf("after remove folderB = %+v", prefs.RecentFolders)
	}
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/recent-folders/remove", map[string]any{"all": true})
	if rec.Code != http.StatusOK {
		t.Fatalf("remove all = %d %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &prefs)
	if prefs.RecentFolders == nil || len(prefs.RecentFolders) != 0 {
		t.Fatalf("after remove all = %#v", prefs.RecentFolders)
	}

	// 5. /api/prefs sidebarSide & sidebarWidth.
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/prefs", map[string]any{"sidebarSide": "right", "sidebarWidth": 320})
	if rec.Code != http.StatusOK {
		t.Fatalf("prefs sidebar update = %d %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &prefs)
	if prefs.SidebarSide != "right" || prefs.SidebarWidth != 320 {
		t.Fatalf("prefs sidebar = (%q, %d), want (right, 320)", prefs.SidebarSide, prefs.SidebarWidth)
	}

	// 6. /api/reveal with allowDir: true on dir vs omitted on dir.
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/reveal", map[string]any{"path": folderA})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "path is a directory") {
		t.Fatalf("reveal dir without allowDir = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/reveal", map[string]any{"path": folderA, "allowDir": true})
	if rec.Code != http.StatusOK || revealed != folderA {
		t.Fatalf("reveal dir with allowDir = %d %s revealed=%q", rec.Code, rec.Body.String(), revealed)
	}
}
