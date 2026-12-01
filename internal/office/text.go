package office

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const (
	maxTextBytes      = 20 * 1024 * 1024
	textSniffMaxBytes = 8192
)

var (
	utf8BOM          = []byte("\xEF\xBB\xBF")
	bplistHeader     = []byte("bplist00")
	textLineReplacer = strings.NewReplacer("\r\n", "\n", "\r", "\n")
)

var textLangByExt = map[string]string{
	".yaml":   "yaml",
	".yml":    "yaml",
	".xml":    "xml",
	".json":   "json",
	".jsonl":  "jsonl",
	".ndjson": "jsonl",
	".sql":    "sql",
	".txt":    "txt",
}

var embedCodeLangByExt = map[string]string{
	".java": "java",
	".go":   "go",
	".rs":   "rust",
	".ts":   "typescript",
	".mts":  "typescript",
	".cts":  "typescript",
	".tsx":  "tsx",
	".js":   "javascript",
	".mjs":  "javascript",
	".cjs":  "javascript",
	".jsx":  "jsx",
}

// TextLangForExt maps a file extension (e.g. ".yaml") to its text language identifier.
func TextLangForExt(ext string) (string, bool) {
	lang, ok := textLangByExt[strings.ToLower(ext)]
	return lang, ok
}

// EmbedTextLangForExt maps a file extension to its text or code language identifier in embed mode.
func EmbedTextLangForExt(ext string) (string, bool) {
	lower := strings.ToLower(ext)
	if lang, ok := textLangByExt[lower]; ok {
		return lang, true
	}
	lang, ok := embedCodeLangByExt[lower]
	return lang, ok
}

func readTextFile(path string) ([]byte, error) {
	if info, err := os.Stat(path); err == nil && info.Size() > maxTextBytes {
		return nil, fmt.Errorf("文件超过 20 MB，暂不支持直接打开")
	}
	return os.ReadFile(path)
}

func loadText(path, name string) (*Doc, error) {
	raw, err := readTextFile(path)
	if err != nil {
		return nil, err
	}
	return loadTextBytes(name, raw, path)
}

func loadTextBytes(name string, raw []byte, path string) (*Doc, error) {
	lang, ok := TextLangForExt(extOf(name))
	if !ok {
		return nil, extErr(name)
	}
	return parseTextBytes(name, lang, raw, path)
}

func loadEmbedText(path, name string) (*Doc, error) {
	raw, err := readTextFile(path)
	if err != nil {
		return nil, err
	}
	return loadEmbedTextBytes(name, raw, path)
}

func loadEmbedTextBytes(name string, raw []byte, path string) (*Doc, error) {
	lang, ok := EmbedTextLangForExt(extOf(name))
	if !ok {
		lang = "txt"
	}
	return parseTextBytes(name, lang, raw, path)
}

func parseTextBytes(name, lang string, raw []byte, path string) (*Doc, error) {
	if len(raw) > maxTextBytes {
		return nil, fmt.Errorf("文件超过 20 MB，暂不支持直接打开")
	}

	hasBOM := bytes.HasPrefix(raw, utf8BOM)
	rawNoBOM := raw
	if hasBOM {
		rawNoBOM = raw[len(utf8BOM):]
	}

	sniff := rawNoBOM[:min(len(rawNoBOM), textSniffMaxBytes)]
	if bytes.IndexByte(sniff, 0) >= 0 || bytes.HasPrefix(rawNoBOM, bplistHeader) || !utf8.Valid(rawNoBOM) {
		return nil, fmt.Errorf("文件包含二进制内容或非 UTF-8 编码，无法作为文本打开")
	}

	crlfCount := bytes.Count(rawNoBOM, []byte("\r\n"))
	bareLFCount := bytes.Count(rawNoBOM, []byte("\n")) - crlfCount
	eol := "lf"
	if crlfCount > 0 && crlfCount >= bareLFCount {
		eol = "crlf"
	}

	var text string
	if bytes.IndexByte(rawNoBOM, '\r') < 0 {
		text = string(rawNoBOM)
	} else {
		text = textLineReplacer.Replace(string(rawNoBOM))
	}

	return &Doc{
		Kind: KindText,
		Name: name,
		Path: path,
		Text: text,
		Lang: lang,
		EOL:  eol,
		BOM:  hasBOM,
	}, nil
}

func saveText(doc *Doc, savePath string) error {
	if doc == nil {
		return fmt.Errorf("nil doc")
	}
	if savePath == "" {
		return fmt.Errorf("missing save path")
	}
	mode := os.FileMode(0o644)
	if info, err := os.Stat(savePath); err == nil {
		mode = info.Mode().Perm()
	}

	out := doc.Text
	if doc.EOL == "crlf" {
		if strings.ContainsRune(out, '\r') {
			out = textLineReplacer.Replace(out)
		}
		out = strings.ReplaceAll(out, "\n", "\r\n")
	}

	tmp, err := os.CreateTemp(filepath.Dir(savePath), ".pagey-txt-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			os.Remove(tmpPath)
		}
	}()

	if doc.BOM {
		if _, err := tmp.Write(utf8BOM); err != nil {
			tmp.Close()
			return err
		}
	}
	if _, err := tmp.WriteString(out); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmpPath, mode); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, savePath); err != nil {
		return err
	}
	cleanup = false
	return nil
}
