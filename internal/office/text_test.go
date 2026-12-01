package office

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTextLangForExtAndBlankText(t *testing.T) {
	cases := []struct {
		ext      string
		wantLang string
		wantOK   bool
	}{
		{".yaml", "yaml", true},
		{".yml", "yaml", true},
		{".YAML", "yaml", true},
		{".xml", "xml", true},
		{".json", "json", true},
		{".jsonl", "jsonl", true},
		{".ndjson", "jsonl", true},
		{".JSONL", "jsonl", true},
		{".sql", "sql", true},
		{".txt", "txt", true},
		{".md", "", false},
		{".csv", "", false},
		{"", "", false},
	}
	for _, tc := range cases {
		lang, ok := TextLangForExt(tc.ext)
		if lang != tc.wantLang || ok != tc.wantOK {
			t.Fatalf("TextLangForExt(%q) = (%q, %v), want (%q, %v)", tc.ext, lang, ok, tc.wantLang, tc.wantOK)
		}
	}

	for _, lang := range []string{"yaml", "xml", "json", "jsonl", "sql", "txt"} {
		doc := BlankText(lang)
		if doc.Kind != KindText || doc.Lang != lang || doc.EOL != "lf" || doc.Name != "未命名."+lang || doc.Path != "" || doc.Text != "" || doc.BOM {
			t.Fatalf("BlankText(%q) = %+v", lang, doc)
		}
	}
	for _, invalid := range []string{"", "md", "python"} {
		doc := BlankText(invalid)
		if doc.Kind != KindText || doc.Lang != "txt" || doc.EOL != "lf" || doc.Name != "未命名.txt" || doc.Path != "" || doc.Text != "" {
			t.Fatalf("BlankText(%q) fallback = %+v", invalid, doc)
		}
	}
}

func TestTextAllExtensionsLoadAndLoadBytes(t *testing.T) {
	dir := t.TempDir()
	cases := []struct {
		filename string
		wantLang string
		content  string
	}{
		{"config.yaml", "yaml", "app: pagey\n"},
		{"compose.yml", "yaml", "version: '3'\n"},
		{"data.json", "json", "{\"ok\":true}\n"},
		{"events.jsonl", "jsonl", "{\"id\":1}\n{\"id\":2}\n"},
		{"stream.ndjson", "jsonl", "{\"ok\":true}\n"},
		{"layout.xml", "xml", "<root><item/></root>\n"},
		{"query.sql", "sql", "SELECT 1;\n"},
		{"notes.txt", "txt", "hello world\n"},
	}
	for _, tc := range cases {
		t.Run(tc.filename, func(t *testing.T) {
			p := filepath.Join(dir, tc.filename)
			if err := os.WriteFile(p, []byte(tc.content), 0o644); err != nil {
				t.Fatal(err)
			}
			doc, err := Load(p)
			if err != nil {
				t.Fatalf("Load(%s): %v", tc.filename, err)
			}
			if doc.Kind != KindText || doc.Lang != tc.wantLang || doc.Name != tc.filename || doc.Path != p || doc.EOL != "lf" || doc.BOM || doc.Text != tc.content {
				t.Fatalf("Load(%s) = %+v", tc.filename, doc)
			}

			bdoc, err := LoadBytes(tc.filename, []byte(tc.content))
			if err != nil {
				t.Fatalf("LoadBytes(%s): %v", tc.filename, err)
			}
			if bdoc.Kind != KindText || bdoc.Lang != tc.wantLang || bdoc.Name != tc.filename || bdoc.Path != "" || bdoc.EOL != "lf" || bdoc.BOM || bdoc.Text != tc.content {
				t.Fatalf("LoadBytes(%s) = %+v", tc.filename, bdoc)
			}
			if _, ok := lookupImported(tc.filename); ok {
				t.Fatalf("KindText %s unexpectedly recorded in imported", tc.filename)
			}
		})
	}
}

func TestTextCRLFAndBOMRoundtrip(t *testing.T) {
	dir := t.TempDir()

	cases := []struct {
		name     string
		filename string
		raw      []byte
		wantText string
		wantEOL  string
		wantBOM  bool
	}{
		{
			name:     "crlf with bom",
			filename: "win-bom.yaml",
			raw:      []byte("\xEF\xBB\xBFkey: val\r\narr:\r\n  - 中文\r\n"),
			wantText: "key: val\narr:\n  - 中文\n",
			wantEOL:  "crlf",
			wantBOM:  true,
		},
		{
			name:     "crlf without bom",
			filename: "win.sql",
			raw:      []byte("SELECT 1;\r\nSELECT 2;\r\n"),
			wantText: "SELECT 1;\nSELECT 2;\n",
			wantEOL:  "crlf",
			wantBOM:  false,
		},
		{
			name:     "lf with bom",
			filename: "unix-bom.json",
			raw:      []byte("\xEF\xBB\xBF{\"a\":1}\n"),
			wantText: "{\"a\":1}\n",
			wantEOL:  "lf",
			wantBOM:  true,
		},
		{
			name:     "lf without bom",
			filename: "unix.xml",
			raw:      []byte("<a/>\n<b/>\n"),
			wantText: "<a/>\n<b/>\n",
			wantEOL:  "lf",
			wantBOM:  false,
		},
		{
			name:     "jsonl crlf with bom",
			filename: "events.jsonl",
			raw:      []byte("\xEF\xBB\xBF{\"id\":1}\r\n{\"id\":2}\r\n"),
			wantText: "{\"id\":1}\n{\"id\":2}\n",
			wantEOL:  "crlf",
			wantBOM:  true,
		},
		{
			name:     "ndjson lf without bom",
			filename: "stream.ndjson",
			raw:      []byte("{\"ev\":\"a\"}\n{\"ev\":\"b\"}\n"),
			wantText: "{\"ev\":\"a\"}\n{\"ev\":\"b\"}\n",
			wantEOL:  "lf",
			wantBOM:  false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := filepath.Join(dir, tc.filename)
			if err := os.WriteFile(p, tc.raw, 0o644); err != nil {
				t.Fatal(err)
			}
			doc, err := Load(p)
			if err != nil {
				t.Fatalf("Load: %v", err)
			}
			if doc.Text != tc.wantText || doc.EOL != tc.wantEOL || doc.BOM != tc.wantBOM {
				t.Fatalf("loaded = {Text:%q EOL:%q BOM:%v}, want {Text:%q EOL:%q BOM:%v}", doc.Text, doc.EOL, doc.BOM, tc.wantText, tc.wantEOL, tc.wantBOM)
			}
			if err := Save(doc, ""); err != nil {
				t.Fatalf("Save: %v", err)
			}
			saved, err := os.ReadFile(p)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(saved, tc.raw) {
				t.Fatalf("roundtrip mismatch:\ngot:  %q\nwant: %q", saved, tc.raw)
			}
		})
	}

	// Mixed line endings: crlfCount >= bareLFCount picks crlf; fewer crlf than bare LF picks lf.
	mixedCRLF, err := LoadBytes("m1.txt", []byte("a\r\nb\nc\r\n"))
	if err != nil || mixedCRLF.EOL != "crlf" || mixedCRLF.Text != "a\nb\nc\n" {
		t.Fatalf("mixedCRLF = %+v, err=%v", mixedCRLF, err)
	}
	mixedLF, err := LoadBytes("m2.txt", []byte("a\nb\nc\r\n"))
	if err != nil || mixedLF.EOL != "lf" || mixedLF.Text != "a\nb\nc\n" {
		t.Fatalf("mixedLF = %+v, err=%v", mixedLF, err)
	}

	// Saving with EOL="crlf" never doubles \r\r\n even if doc.Text contains \r\n or \r.
	doubleGuardPath := filepath.Join(dir, "guard.txt")
	doc := &Doc{
		Kind: KindText,
		Lang: "txt",
		EOL:  "crlf",
		BOM:  true,
		Text: "one\r\ntwo\rthree\nfour",
	}
	if err := Save(doc, doubleGuardPath); err != nil {
		t.Fatalf("Save double-guard: %v", err)
	}
	got, err := os.ReadFile(doubleGuardPath)
	if err != nil {
		t.Fatal(err)
	}
	want := []byte("\xEF\xBB\xBFone\r\ntwo\r\nthree\r\nfour")
	if !bytes.Equal(got, want) {
		t.Fatalf("double-guard saved = %q, want %q", got, want)
	}
}

func TestTextRejections(t *testing.T) {
	dir := t.TempDir()

	// NUL byte within sniff window.
	if _, err := LoadBytes("nul.txt", []byte("abc\x00def")); err == nil {
		t.Fatalf("expected error for NUL byte")
	}
	// bplist00 binary plist header.
	if _, err := LoadBytes("plist.xml", []byte("bplist00\x01\x02")); err == nil {
		t.Fatalf("expected error for bplist00 header")
	}
	// Invalid UTF-8.
	if _, err := LoadBytes("badutf8.json", []byte{0xff, 0xfe, 0x00}); err == nil {
		t.Fatalf("expected error for invalid UTF-8 with NUL")
	}
	if _, err := LoadBytes("badutf8-2.yaml", []byte("a: \xff\xfe\n")); err == nil {
		t.Fatalf("expected error for invalid UTF-8")
	}
	// NUL byte on disk via Load.
	nulPath := filepath.Join(dir, "nul.sql")
	if err := os.WriteFile(nulPath, []byte("SELECT 1;\x00"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(nulPath); err == nil {
		t.Fatalf("expected error for NUL file on disk")
	}

	// > 20 MB rejection via LoadBytes and Load.
	tooBig := bytes.Repeat([]byte("a"), maxTextBytes+1)
	if _, err := LoadBytes("big.txt", tooBig); err == nil {
		t.Fatalf("expected error for >20MB LoadBytes")
	}
	bigPath := filepath.Join(dir, "big.txt")
	if err := os.WriteFile(bigPath, tooBig, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(bigPath); err == nil {
		t.Fatalf("expected error for >20MB Load")
	}

	// Exactly maxTextBytes succeeds.
	exactOK := bytes.Repeat([]byte("a"), maxTextBytes)
	if doc, err := LoadBytes("exact.txt", exactOK); err != nil || len(doc.Text) != maxTextBytes {
		t.Fatalf("exact maxTextBytes failed: doc=%v err=%v", doc != nil, err)
	}
}

func TestTextSavePermissionsAndValidation(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "script.sql")
	if err := os.WriteFile(p, []byte("SELECT 1;\n"), 0o750); err != nil {
		t.Fatal(err)
	}
	doc, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	doc.Text = "SELECT 2;\n"
	if err := Save(doc, ""); err != nil {
		t.Fatalf("Save: %v", err)
	}
	info, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o750 {
		t.Fatalf("perm = %v, want 0750", info.Mode().Perm())
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".pagey-txt-") {
			t.Fatalf("leftover temp file: %s", e.Name())
		}
	}

	if err := saveText(nil, p); err == nil {
		t.Fatalf("expected error on nil doc")
	}
	if err := Save(BlankText("yaml"), ""); err == nil {
		t.Fatalf("expected error saving BlankText without path")
	}
}

func TestEmbedTextLoadingAndStandaloneIsolation(t *testing.T) {
	dir := t.TempDir()

	codeCases := []struct {
		name     string
		content  string
		wantLang string
	}{
		{"Main.java", "public class Main {}\n", "java"},
		{"main.go", "package main\nfunc main() {}\n", "go"},
		{"lib.rs", "pub fn hello() {}\n", "rust"},
		{"app.ts", "export const x: number = 1;\n", "typescript"},
		{"mod.mts", "export const m = 1;\n", "typescript"},
		{"mod.cts", "export = 1;\n", "typescript"},
		{"App.tsx", "export const App = () => <div />;\n", "tsx"},
		{"index.js", "export default 42;\n", "javascript"},
		{"index.mjs", "export const x = 1;\n", "javascript"},
		{"index.cjs", "module.exports = {};\n", "javascript"},
		{"App.jsx", "export const App = () => <span />;\n", "jsx"},
		{"Makefile", "all:\n\tgo test ./...\n", "txt"},
		{"Cargo.toml", "[package]\nname = \"demo\"\n", "txt"},
		{"build.sh", "#!/usr/bin/env bash\necho ok\n", "txt"},
		{".env", "PORT=8080\n", "txt"},
		{"empty", "", "txt"},
	}

	for _, tc := range codeCases {
		p := filepath.Join(dir, tc.name)
		if err := os.WriteFile(p, []byte(tc.content), 0o644); err != nil {
			t.Fatal(err)
		}

		// Standalone APIs MUST still reject code and unknown text extensions.
		if _, err := Load(p); err == nil {
			t.Fatalf("standalone Load(%q) unexpectedly succeeded", tc.name)
		}
		if _, err := LoadBytes(tc.name, []byte(tc.content)); err == nil {
			t.Fatalf("standalone LoadBytes(%q) unexpectedly succeeded", tc.name)
		}
		if _, ok := KindForExt(tc.name); ok {
			t.Fatalf("KindForExt(%q) unexpectedly returned true", tc.name)
		}

		// Embed APIs MUST load them as KindText with expected Lang.
		doc, err := LoadEmbed(p)
		if err != nil {
			t.Fatalf("LoadEmbed(%q): %v", tc.name, err)
		}
		if doc.Kind != KindText || doc.Lang != tc.wantLang || doc.Text != tc.content {
			t.Fatalf("LoadEmbed(%q) = {kind:%q lang:%q text:%q}, want lang %q", tc.name, doc.Kind, doc.Lang, doc.Text, tc.wantLang)
		}

		docB, err := LoadBytesEmbed(tc.name, []byte(tc.content))
		if err != nil {
			t.Fatalf("LoadBytesEmbed(%q): %v", tc.name, err)
		}
		if docB.Kind != KindText || docB.Lang != tc.wantLang || docB.Text != tc.content {
			t.Fatalf("LoadBytesEmbed(%q) = {kind:%q lang:%q}, want lang %q", tc.name, docB.Kind, docB.Lang, tc.wantLang)
		}
	}

	// Binary & legacy Office rejections in embed mode.
	binCases := []struct {
		name string
		data []byte
	}{
		{"image.png", []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")},
		{"nul.go", []byte("package main\x00")},
		{"bad.rs", []byte{0xff, 0xfe, 0xfd}},
		{"legacy.xls", []byte("not-xlsx")},
		{"legacy.doc", []byte("not-docx")},
	}
	for _, bc := range binCases {
		p := filepath.Join(dir, bc.name)
		if err := os.WriteFile(p, bc.data, 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := LoadEmbed(p); err == nil {
			t.Fatalf("LoadEmbed(%q) should fail", bc.name)
		}
		if _, err := LoadBytesEmbed(bc.name, bc.data); err == nil {
			t.Fatalf("LoadBytesEmbed(%q) should fail", bc.name)
		}
	}
}
