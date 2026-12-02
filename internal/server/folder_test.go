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

	// Default JSON has recentFolders: [] and recentFolderGroups: [].
	got := store.Get()
	if got.RecentFolders == nil || len(got.RecentFolders) != 0 {
		t.Fatalf("default RecentFolders = %#v, want non-nil empty", got.RecentFolders)
	}
	if got.RecentFolderGroups == nil || len(got.RecentFolderGroups) != 0 {
		t.Fatalf("default RecentFolderGroups = %#v, want non-nil empty", got.RecentFolderGroups)
	}
	raw, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"recentFolders":[]`) {
		t.Fatalf("JSON %s missing \"recentFolders\":[]", string(raw))
	}
	if !strings.Contains(string(raw), `"recentFolderGroups":[]`) {
		t.Fatalf("JSON %s missing \"recentFolderGroups\":[]", string(raw))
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

	// SidebarSide, SidebarWidth, SidebarOpen & SidebarMode normalization & persistence.
	right := "right"
	wSmall := 100
	openTrue := true
	legacyMode := " FoLdEr "
	got = store.UpdatePatch(PrefsPatch{SidebarSide: &right, SidebarWidth: &wSmall, SidebarOpen: &openTrue, SidebarMode: &legacyMode})
	if got.SidebarSide != "right" || got.SidebarWidth != 180 || !got.SidebarOpen || got.SidebarMode != "folders" {
		t.Fatalf("sidebar patch small = (%q, %d, %v, %q), want (right, 180, true, folders)", got.SidebarSide, got.SidebarWidth, got.SidebarOpen, got.SidebarMode)
	}
	badSide := "center"
	wLarge := 900
	badMode := "bookmarks"
	got = store.UpdatePatch(PrefsPatch{SidebarSide: &badSide, SidebarWidth: &wLarge, SidebarMode: &badMode})
	if got.SidebarSide != "right" || got.SidebarWidth != 480 || !got.SidebarOpen || got.SidebarMode != "folders" {
		t.Fatalf("sidebar patch large = (%q, %d, %v, %q), want (right, 480, true, folders)", got.SidebarSide, got.SidebarWidth, got.SidebarOpen, got.SidebarMode)
	}
	for _, tc := range []struct {
		in   string
		want string
	}{
		{"files", "files"},
		{"  FOLDERS ", "folders"},
		{"WeB", "web"},
		{"", ""},
	} {
		mode := tc.in
		got = store.UpdatePatch(PrefsPatch{SidebarMode: &mode})
		if got.SidebarMode != tc.want {
			t.Fatalf("sidebarMode(%q) = %q, want %q", tc.in, got.SidebarMode, tc.want)
		}
	}
	left := "left"
	wValid := 300
	webMode := "web"
	got = store.UpdatePatch(PrefsPatch{SidebarSide: &left, SidebarWidth: &wValid, SidebarOpen: &openTrue, SidebarMode: &webMode})
	if got.SidebarSide != "left" || got.SidebarWidth != 300 || !got.SidebarOpen || got.SidebarMode != "web" {
		t.Fatalf("sidebar patch valid = (%q, %d, %v, %q), want (left, 300, true, web)", got.SidebarSide, got.SidebarWidth, got.SidebarOpen, got.SidebarMode)
	}
	reloaded := newPrefsStore(prefsPath).Get()
	if reloaded.SidebarSide != "left" || reloaded.SidebarWidth != 300 || !reloaded.SidebarOpen || reloaded.SidebarMode != "web" {
		t.Fatalf("reloaded sidebar = (%q, %d, %v, %q), want (left, 300, true, web)", reloaded.SidebarSide, reloaded.SidebarWidth, reloaded.SidebarOpen, reloaded.SidebarMode)
	}

	// Reload normalization for legacy "folder" and invalid values stored on disk.
	rawDisk, err := os.ReadFile(prefsPath)
	if err != nil {
		t.Fatal(err)
	}
	var diskMap map[string]any
	if err := json.Unmarshal(rawDisk, &diskMap); err != nil {
		t.Fatal(err)
	}
	diskMap["sidebarMode"] = "folder"
	diskBytes, err := json.Marshal(diskMap)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(prefsPath, diskBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if reloadedLegacy := newPrefsStore(prefsPath).Get(); reloadedLegacy.SidebarMode != "folders" {
		t.Fatalf("reloaded legacy sidebarMode = %q, want folders", reloadedLegacy.SidebarMode)
	}
	diskMap["sidebarMode"] = "invalid-mode"
	diskBytes, err = json.Marshal(diskMap)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(prefsPath, diskBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	if reloadedInvalid := newPrefsStore(prefsPath).Get(); reloadedInvalid.SidebarMode != "" {
		t.Fatalf("reloaded invalid sidebarMode = %q, want \"\"", reloadedInvalid.SidebarMode)
	}

	wZero := 0
	emptySide := ""
	openFalse := false
	emptyMode := ""
	got = store.UpdatePatch(PrefsPatch{SidebarSide: &emptySide, SidebarWidth: &wZero, SidebarOpen: &openFalse, SidebarMode: &emptyMode})
	if got.SidebarSide != "" || got.SidebarWidth != 0 || got.SidebarOpen || got.SidebarMode != "" {
		t.Fatalf("sidebar reset = (%q, %d, %v, %q), want (\"\", 0, false, \"\")", got.SidebarSide, got.SidebarWidth, got.SidebarOpen, got.SidebarMode)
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

	// 5. /api/prefs sidebarSide, sidebarWidth, sidebarOpen & sidebarMode.
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/prefs", map[string]any{
		"sidebarSide":  "right",
		"sidebarWidth": 320,
		"sidebarOpen":  true,
		"sidebarMode":  "folder",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("prefs sidebar update = %d %s", rec.Code, rec.Body.String())
	}
	prefs = Prefs{}
	_ = json.Unmarshal(rec.Body.Bytes(), &prefs)
	if prefs.SidebarSide != "right" || prefs.SidebarWidth != 320 || !prefs.SidebarOpen || prefs.SidebarMode != "folders" {
		t.Fatalf("prefs sidebar = (%q, %d, %v, %q), want (right, 320, true, folders)", prefs.SidebarSide, prefs.SidebarWidth, prefs.SidebarOpen, prefs.SidebarMode)
	}
	// Invalid sidebarMode is ignored while valid modes ("files", "web") apply and persist across reload.
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/prefs", map[string]any{"sidebarMode": "unknown"})
	if rec.Code != http.StatusOK {
		t.Fatalf("prefs invalid sidebarMode = %d %s", rec.Code, rec.Body.String())
	}
	prefs = Prefs{}
	_ = json.Unmarshal(rec.Body.Bytes(), &prefs)
	if prefs.SidebarMode != "folders" || !prefs.SidebarOpen {
		t.Fatalf("invalid sidebarMode altered state = (%v, %q), want (true, folders)", prefs.SidebarOpen, prefs.SidebarMode)
	}
	for _, mode := range []string{"files", "web"} {
		rec = doJSONReq(t, hGUI, http.MethodPost, "/api/prefs", map[string]any{"sidebarMode": mode})
		if rec.Code != http.StatusOK {
			t.Fatalf("prefs sidebarMode=%s = %d %s", mode, rec.Code, rec.Body.String())
		}
		prefs = Prefs{}
		_ = json.Unmarshal(rec.Body.Bytes(), &prefs)
		if prefs.SidebarMode != mode {
			t.Fatalf("prefs sidebarMode = %q, want %q", prefs.SidebarMode, mode)
		}
	}
	// Verify reload persistence via fresh handler backed by same prefsPath.
	hReloaded := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)
	rec = doJSONReq(t, hReloaded, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("reloaded GET /api/prefs = %d %s", rec.Code, rec.Body.String())
	}
	prefs = Prefs{}
	_ = json.Unmarshal(rec.Body.Bytes(), &prefs)
	if !prefs.SidebarOpen || prefs.SidebarMode != "web" || prefs.SidebarSide != "right" || prefs.SidebarWidth != 320 {
		t.Fatalf("reloaded HTTP prefs sidebar = (%q, %d, %v, %q), want (right, 320, true, web)", prefs.SidebarSide, prefs.SidebarWidth, prefs.SidebarOpen, prefs.SidebarMode)
	}
	rec = doJSONReq(t, hGUI, http.MethodPost, "/api/prefs", map[string]any{"sidebarOpen": false, "sidebarMode": "folders"})
	if rec.Code != http.StatusOK {
		t.Fatalf("prefs sidebar close = %d %s", rec.Code, rec.Body.String())
	}
	prefs = Prefs{}
	_ = json.Unmarshal(rec.Body.Bytes(), &prefs)
	if prefs.SidebarOpen || prefs.SidebarMode != "folders" {
		t.Fatalf("prefs sidebar close = (%v, %q), want (false, folders)", prefs.SidebarOpen, prefs.SidebarMode)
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

func TestRecentFolderGroupLifecycle(t *testing.T) {
	dir := t.TempDir()
	prefsPath := filepath.Join(dir, "prefs.json")
	dist := fstest.MapFS{"index.html": {Data: []byte("ok")}}
	h := newWithPrefs(dist, true, nil, Hooks{}, prefsPath)

	rec := doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs status = %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"recentFolderGroups":[]`) {
		t.Fatalf("expected non-null empty recentFolderGroups in JSON, got %s", rec.Body.String())
	}

	// 1. CRUD via /api/recent-folders/groups/{create,update,delete}.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/groups/create", map[string]any{
		"name":  "Workspaces",
		"color": "blue",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create folder group status = %d: %s", rec.Code, rec.Body.String())
	}
	var createResp struct {
		Group RecentDocGroup `json:"group"`
		Prefs Prefs          `json:"prefs"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &createResp); err != nil {
		t.Fatal(err)
	}
	folderGroupID := createResp.Group.ID
	if !strings.HasPrefix(folderGroupID, "fg-") {
		t.Fatalf("expected fg- prefix for folder group ID, got %q", folderGroupID)
	}
	if len(createResp.Prefs.RecentFolderGroups) != 1 || createResp.Prefs.RecentFolderGroups[0].ID != folderGroupID {
		t.Fatalf("prefs.recentFolderGroups = %+v", createResp.Prefs.RecentFolderGroups)
	}

	// Validation: duplicate name (case-insensitive) -> 409, invalid color -> 400, empty name -> 400.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/groups/create", map[string]any{"name": "workspaces"})
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate folder group status = %d, want 409", rec.Code)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/groups/create", map[string]any{"name": "Other", "color": "neon"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid color status = %d, want 400", rec.Code)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/groups/create", map[string]any{"name": "   "})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("empty name status = %d, want 400", rec.Code)
	}

	// Update group + missing ID -> 404 + duplicate name on update -> 409.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/groups/update", map[string]any{
		"id":    folderGroupID,
		"name":  "Client Work",
		"color": "green",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("update folder group status = %d: %s", rec.Code, rec.Body.String())
	}
	var updateResp struct {
		Group RecentDocGroup `json:"group"`
		Prefs Prefs          `json:"prefs"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &updateResp); err != nil {
		t.Fatal(err)
	}
	if updateResp.Group.Name != "Client Work" || updateResp.Group.Color != "green" {
		t.Fatalf("updated folder group = %+v", updateResp.Group)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/groups/update", map[string]any{"id": "fg-missing", "name": "X"})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("update missing folder group status = %d, want 404", rec.Code)
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/groups/delete", map[string]any{"id": "fg-missing"})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("delete missing folder group status = %d, want 404", rec.Code)
	}

	// 2. Create a doc group (dg-) and a web group (wg-) to verify strict cross-tab isolation.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/groups/create", map[string]any{
		"name":  "Doc Group",
		"color": "amber",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create doc group status = %d: %s", rec.Code, rec.Body.String())
	}
	var docGrpResp struct {
		Group RecentDocGroup `json:"group"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &docGrpResp); err != nil {
		t.Fatal(err)
	}
	docGroupID := docGrpResp.Group.ID

	rec = doJSONReq(t, h, http.MethodPost, "/api/webdocs/groups/create", map[string]any{
		"name":  "Web Group",
		"color": "purple",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("create web group status = %d: %s", rec.Code, rec.Body.String())
	}
	var webGrpResp struct {
		Group WebDocGroup `json:"group"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &webGrpResp); err != nil {
		t.Fatal(err)
	}
	webGroupID := webGrpResp.Group.ID

	// 3. Validate /api/recent-folders/group path checks & cross-group isolation.
	groupedFolder := filepath.Join(dir, "grouped-proj")
	if err := os.MkdirAll(groupedFolder, 0o755); err != nil {
		t.Fatal(err)
	}
	docFile := writeTempFile(t, dir, "note.md", "# Note\n")

	// Assigning dg- or wg- to folder -> 404.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/group", map[string]any{
		"path":    groupedFolder,
		"groupId": docGroupID,
	})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("assign dg- group to folder status = %d, want 404: %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/group", map[string]any{
		"path":    groupedFolder,
		"groupId": webGroupID,
	})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("assign wg- group to folder status = %d, want 404: %s", rec.Code, rec.Body.String())
	}

	// Assigning fg- to local doc via /api/recent/group -> 404.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/group", map[string]any{
		"path":    docFile,
		"groupId": folderGroupID,
	})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("assign fg- group to local file status = %d, want 404: %s", rec.Code, rec.Body.String())
	}

	// Missing folder -> 404; file path -> 400 "path is not a directory".
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/group", map[string]any{
		"path":    filepath.Join(dir, "does-not-exist"),
		"groupId": folderGroupID,
	})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing folder status = %d, want 404: %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/group", map[string]any{
		"path":    docFile,
		"groupId": folderGroupID,
	})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "path is not a directory") {
		t.Fatalf("file as folder status = %d, body = %s", rec.Code, rec.Body.String())
	}

	// Assign valid fg- group to folder.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/group", map[string]any{
		"path":    groupedFolder,
		"groupId": folderGroupID,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("assign fg- group status = %d: %s", rec.Code, rec.Body.String())
	}
	var prefs Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &prefs); err != nil {
		t.Fatal(err)
	}
	if len(prefs.RecentFolders) != 1 || prefs.RecentFolders[0].Path != groupedFolder || prefs.RecentFolders[0].GroupID != folderGroupID {
		t.Fatalf("recentFolders after group assign = %+v", prefs.RecentFolders)
	}

	// 4. Reopen grouped folder via /api/folder/list (calls AddRecentFolder) and open 17 ungrouped folders;
	// grouped folder must keep its GroupID and survive ungrouped eviction.
	rec = doJSONReq(t, h, http.MethodPost, "/api/folder/list", map[string]any{"path": groupedFolder})
	if rec.Code != http.StatusOK {
		t.Fatalf("reopen grouped folder status = %d: %s", rec.Code, rec.Body.String())
	}
	for i := 0; i < maxRecentFolders+2; i++ {
		uf := filepath.Join(dir, fmt.Sprintf("ungrouped-dir-%02d", i))
		if err := os.MkdirAll(uf, 0o755); err != nil {
			t.Fatal(err)
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/folder/list", map[string]any{"path": uf})
		if rec.Code != http.StatusOK {
			t.Fatalf("open ungrouped folder %d status = %d: %s", i, rec.Code, rec.Body.String())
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
	if len(afterOpen.RecentFolders) != maxRecentFolders+1 {
		t.Fatalf("len(RecentFolders) = %d, want %d (%d ungrouped + 1 grouped)", len(afterOpen.RecentFolders), maxRecentFolders+1, maxRecentFolders)
	}
	foundGrouped := false
	for _, f := range afterOpen.RecentFolders {
		if f.Path == groupedFolder {
			foundGrouped = true
			if f.GroupID != folderGroupID {
				t.Fatalf("grouped folder lost GroupID: got %q, want %q", f.GroupID, folderGroupID)
			}
		}
	}
	if !foundGrouped {
		t.Fatalf("grouped folder %s was evicted from RecentFolders", groupedFolder)
	}

	// 5. Deleting doc group & web group must NOT touch recentFolders or recentFolderGroups.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/groups/delete", map[string]string{"id": docGroupID})
	if rec.Code != http.StatusOK {
		t.Fatalf("delete doc group status = %d: %s", rec.Code, rec.Body.String())
	}
	rec = doJSONReq(t, h, http.MethodPost, "/api/webdocs/groups/delete", map[string]string{"id": webGroupID})
	if rec.Code != http.StatusOK {
		t.Fatalf("delete web group status = %d: %s", rec.Code, rec.Body.String())
	}

	rec = doJSONReq(t, h, http.MethodGet, "/api/prefs", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/prefs status = %d", rec.Code)
	}
	var afterOtherDeletes Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &afterOtherDeletes); err != nil {
		t.Fatal(err)
	}
	if len(afterOtherDeletes.RecentFolderGroups) != 1 || afterOtherDeletes.RecentFolderGroups[0].ID != folderGroupID {
		t.Fatalf("recentFolderGroups altered by doc/web deletes: %+v", afterOtherDeletes.RecentFolderGroups)
	}
	foundStillGrouped := false
	for _, f := range afterOtherDeletes.RecentFolders {
		if f.Path == groupedFolder && f.GroupID == folderGroupID {
			foundStillGrouped = true
		}
	}
	if !foundStillGrouped {
		t.Fatalf("grouped folder lost GroupID after doc/web deletes")
	}

	// Re-create doc group and web group to confirm deleting folder group leaves them intact.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent/groups/create", map[string]any{"name": "Doc Kept", "color": "blue"})
	if rec.Code != http.StatusOK {
		t.Fatalf("create kept doc group status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &docGrpResp); err != nil {
		t.Fatal(err)
	}
	keptDocGroupID := docGrpResp.Group.ID

	rec = doJSONReq(t, h, http.MethodPost, "/api/webdocs/groups/create", map[string]any{"name": "Web Kept", "color": "rose"})
	if rec.Code != http.StatusOK {
		t.Fatalf("create kept web group status = %d: %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &webGrpResp); err != nil {
		t.Fatal(err)
	}
	keptWebGroupID := webGrpResp.Group.ID

	// 6. Delete folder group -> clears recentFolders[i].groupId and re-caps ungrouped count (maxRecentFolders=15),
	// while leaving recentGroups and webdocs.groups intact.
	rec = doJSONReq(t, h, http.MethodPost, "/api/recent-folders/groups/delete", map[string]string{"id": folderGroupID})
	if rec.Code != http.StatusOK {
		t.Fatalf("delete folder group status = %d: %s", rec.Code, rec.Body.String())
	}
	var afterFolderDelete Prefs
	if err := json.Unmarshal(rec.Body.Bytes(), &afterFolderDelete); err != nil {
		t.Fatal(err)
	}
	if afterFolderDelete.RecentFolderGroups == nil || len(afterFolderDelete.RecentFolderGroups) != 0 {
		t.Fatalf("expected empty non-nil recentFolderGroups after delete, got %#v", afterFolderDelete.RecentFolderGroups)
	}
	if len(afterFolderDelete.RecentFolders) != maxRecentFolders {
		t.Fatalf("expected RecentFolders re-capped to %d after group delete, got %d", maxRecentFolders, len(afterFolderDelete.RecentFolders))
	}
	for _, f := range afterFolderDelete.RecentFolders {
		if f.GroupID != "" {
			t.Fatalf("expected all folder GroupIDs cleared, found %+v", f)
		}
	}
	if len(afterFolderDelete.RecentGroups) != 1 || afterFolderDelete.RecentGroups[0].ID != keptDocGroupID {
		t.Fatalf("recentGroups altered by folder group delete: %+v", afterFolderDelete.RecentGroups)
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
		t.Fatalf("webdocs.groups altered by folder group delete: %+v", webLib.Groups)
	}

	// 7. normalizePrefs strips orphaned / dg- / wg- groupIds on RecentFolders on reload.
	validFolder := filepath.Join(dir, "norm-valid")
	dgFolder := filepath.Join(dir, "norm-dg")
	wgFolder := filepath.Join(dir, "norm-wg")
	orphanFolder := filepath.Join(dir, "norm-orphan")
	for _, p := range []string{validFolder, dgFolder, wgFolder, orphanFolder} {
		if err := os.MkdirAll(p, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	rawPrefs := Prefs{
		Theme: "dark",
		Zoom:  100,
		RecentGroups: []RecentDocGroup{
			{ID: "dg-1", Name: "Docs", Color: "blue", CreatedAt: 10, Order: 0},
		},
		RecentFolderGroups: []RecentDocGroup{
			{ID: "fg-b", Name: " Beta ", Color: "invalid-color", CreatedAt: 20, Order: 5},
			{ID: "fg-a", Name: " Alpha ", Color: "blue", CreatedAt: 10, Order: 1},
			{ID: "fg-a", Name: "Dup Alpha", Color: "green", CreatedAt: 30, Order: 0},
		},
		RecentFolders: []RecentFolder{
			{Path: validFolder, Name: "norm-valid", GroupID: " fg-a "},
			{Path: dgFolder, Name: "norm-dg", GroupID: "dg-1"},
			{Path: wgFolder, Name: "norm-wg", GroupID: "wg-legacy-1"},
			{Path: orphanFolder, Name: "norm-orphan", GroupID: "fg-missing"},
		},
	}
	b, err := json.MarshalIndent(rawPrefs, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	legacyPrefsPath := filepath.Join(dir, "norm-folder-prefs.json")
	if err := os.WriteFile(legacyPrefsPath, b, 0o600); err != nil {
		t.Fatal(err)
	}
	reloaded := newPrefsStore(legacyPrefsPath).Get()
	if len(reloaded.RecentFolderGroups) != 2 {
		t.Fatalf("normalized recentFolderGroups len = %d, want 2: %+v", len(reloaded.RecentFolderGroups), reloaded.RecentFolderGroups)
	}
	if reloaded.RecentFolderGroups[0].ID != "fg-a" || reloaded.RecentFolderGroups[0].Name != "Alpha" || reloaded.RecentFolderGroups[0].Order != 0 {
		t.Fatalf("normalized recentFolderGroups[0] = %+v", reloaded.RecentFolderGroups[0])
	}
	if reloaded.RecentFolderGroups[1].ID != "fg-b" || reloaded.RecentFolderGroups[1].Name != "Beta" || reloaded.RecentFolderGroups[1].Color != "" || reloaded.RecentFolderGroups[1].Order != 1 {
		t.Fatalf("normalized recentFolderGroups[1] = %+v", reloaded.RecentFolderGroups[1])
	}
	if len(reloaded.RecentFolders) != 4 {
		t.Fatalf("reloaded RecentFolders len = %d, want 4", len(reloaded.RecentFolders))
	}
	if reloaded.RecentFolders[0].GroupID != "fg-a" {
		t.Fatalf("expected trimmed valid fg-a GroupID kept, got %q", reloaded.RecentFolders[0].GroupID)
	}
	if reloaded.RecentFolders[1].GroupID != "" {
		t.Fatalf("expected dg-1 GroupID stripped from RecentFolders, got %q", reloaded.RecentFolders[1].GroupID)
	}
	if reloaded.RecentFolders[2].GroupID != "" {
		t.Fatalf("expected wg-legacy-1 GroupID stripped from RecentFolders, got %q", reloaded.RecentFolders[2].GroupID)
	}
	if reloaded.RecentFolders[3].GroupID != "" {
		t.Fatalf("expected orphaned fg-missing GroupID stripped from RecentFolders, got %q", reloaded.RecentFolders[3].GroupID)
	}
}
