package office

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const maxMDBytes = 100 * 1024 * 1024 // 100 MB (matches maxUploadBytes)

var mdLineReplacer = strings.NewReplacer("\r\n", "\n", "\r", "\n")

func loadMD(path, name string) (*Doc, error) {
	if info, err := os.Stat(path); err == nil && info.Size() > maxMDBytes {
		return nil, fmt.Errorf("Markdown 文件超过 100 MB，暂不支持直接打开")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return loadMDBytes(name, raw, path)
}

func loadMDBytes(name string, raw []byte, path string) (*Doc, error) {
	if len(raw) > maxMDBytes {
		return nil, fmt.Errorf("Markdown 文件超过 100 MB，暂不支持直接打开")
	}
	raw = bytes.TrimPrefix(raw, []byte("\xEF\xBB\xBF"))
	var text string
	if bytes.IndexByte(raw, '\r') < 0 {
		text = string(raw)
	} else {
		text = mdLineReplacer.Replace(string(raw))
	}
	return &Doc{
		Kind:     KindMD,
		Name:     name,
		Path:     path,
		Markdown: text,
	}, nil
}

func saveMD(doc *Doc, savePath string) error {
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

	tmp, err := os.CreateTemp(filepath.Dir(savePath), ".pagey-md-*")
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

	if _, err := tmp.WriteString(doc.Markdown); err != nil {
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
