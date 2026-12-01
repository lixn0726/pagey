package server

import (
	"os"
	"path/filepath"
	"testing"
)

func TestMigrateLegacyConfigDirRename(t *testing.T) {
	root := t.TempDir()
	legacyDir := filepath.Join(root, legacyConfigDirName)
	if err := os.MkdirAll(legacyDir, 0o755); err != nil {
		t.Fatalf("mkdir legacy: %v", err)
	}

	files := map[string]string{
		"prefs.json":      `{"theme":"dark","webHistoryRetentionDays":3}`,
		"webdocs.json":    `{"groups":[],"items":[{"id":"wd-1"}]}`,
		"webhistory.json": `{"entries":[{"id":"wh-1"}]}`,
		"bg-image-1.png":  "png-bytes",
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(legacyDir, name), []byte(body), 0o600); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}

	migrateLegacyConfigDir(root)

	newDir := filepath.Join(root, configDirName)
	for name, want := range files {
		got, err := os.ReadFile(filepath.Join(newDir, name))
		if err != nil {
			t.Fatalf("read migrated %s: %v", name, err)
		}
		if string(got) != want {
			t.Fatalf("%s = %q, want %q", name, string(got), want)
		}
	}
	if _, err := os.Stat(legacyDir); !os.IsNotExist(err) {
		t.Fatalf("expected legacy dir %s to be renamed away, stat err=%v", legacyDir, err)
	}
}

func TestMigrateLegacyConfigDirMergeWithoutOverwrite(t *testing.T) {
	root := t.TempDir()
	legacyDir := filepath.Join(root, legacyConfigDirName)
	newDir := filepath.Join(root, configDirName)
	if err := os.MkdirAll(legacyDir, 0o755); err != nil {
		t.Fatalf("mkdir legacy: %v", err)
	}
	if err := os.MkdirAll(newDir, 0o755); err != nil {
		t.Fatalf("mkdir new: %v", err)
	}

	if err := os.WriteFile(filepath.Join(legacyDir, "prefs.json"), []byte(`{"theme":"light"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacyDir, "webdocs.json"), []byte(`{"items":["from-legacy"]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(newDir, "prefs.json"), []byte(`{"theme":"dark"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	migrateLegacyConfigDir(root)

	gotPrefs, err := os.ReadFile(filepath.Join(newDir, "prefs.json"))
	if err != nil {
		t.Fatal(err)
	}
	if string(gotPrefs) != `{"theme":"dark"}` {
		t.Fatalf("new prefs overwritten: got %q", string(gotPrefs))
	}

	gotDocs, err := os.ReadFile(filepath.Join(newDir, "webdocs.json"))
	if err != nil {
		t.Fatal(err)
	}
	if string(gotDocs) != `{"items":["from-legacy"]}` {
		t.Fatalf("missing webdocs merge: got %q", string(gotDocs))
	}
}

func TestMigrateLegacyConfigDirNoLegacy(t *testing.T) {
	root := t.TempDir()
	migrateLegacyConfigDir(root)
	if _, err := os.Stat(filepath.Join(root, configDirName)); !os.IsNotExist(err) {
		t.Fatalf("expected %s not to be created when no legacy dir exists", configDirName)
	}
}
