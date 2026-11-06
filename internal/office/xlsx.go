package office

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/xuri/excelize/v2"
)

var numRe = regexp.MustCompile(`^-?\d+(\.\d+)?([eE][+-]?\d+)?$`)

// Bytes of files opened via drag-drop import (Path == ""), keyed by file
// base name, so Save can still rewrite the original workbook/package.
var imported = struct {
	sync.Mutex
	m map[string][]byte
}{m: make(map[string][]byte)}

func extOf(name string) string { return strings.ToLower(filepath.Ext(name)) }

func extErr(name string) error {
	switch extOf(name) {
	case ".xls", ".doc":
		return fmt.Errorf("格式不支持，请另存为 .xlsx/.docx 后重试")
	default:
		return fmt.Errorf("不支持的文件格式: %s", extOf(name))
	}
}

// Load reads a file by path. kind is inferred from extension (.xlsx .docx .csv). Errors for .xls/.doc/other.
func Load(path string) (*Doc, error) {
	name := filepath.Base(path)
	switch extOf(path) {
	case ".xlsx":
		f, err := excelize.OpenFile(path)
		if err != nil {
			return nil, err
		}
		return loadXLSX(f, name, path)
	case ".csv":
		fp, err := os.Open(path)
		if err != nil {
			return nil, err
		}
		defer fp.Close()
		return loadCSV(fp, name, path)
	case ".docx":
		return loadDOCXFile(path, name)
	default:
		return nil, extErr(path)
	}
}

// LoadBytes reads uploaded/dropped bytes; name carries the extension.
func LoadBytes(name string, data []byte) (*Doc, error) {
	var doc *Doc
	var err error
	switch extOf(name) {
	case ".xlsx":
		var f *excelize.File
		if f, err = excelize.OpenReader(bytes.NewReader(data)); err == nil {
			doc, err = loadXLSX(f, name, "")
		}
	case ".csv":
		doc, err = loadCSV(bytes.NewReader(data), name, "")
	case ".docx":
		doc, err = loadDOCX(bytes.NewReader(data), int64(len(data)), name, "")
	default:
		return nil, extErr(name)
	}
	if err != nil {
		return nil, err
	}
	imported.Lock()
	imported.m[name] = data
	imported.Unlock()
	return doc, nil
}

// Save persists edits; dispatches on doc.Kind.
func Save(doc *Doc, savePath string) error {
	if savePath == "" {
		savePath = doc.Path
	}
	switch doc.Kind {
	case KindXLSX:
		return saveXLSX(doc, savePath)
	case KindCSV:
		return saveCSVFile(doc, savePath)
	case KindDOCX:
		return saveDOCX(doc, savePath)
	default:
		return fmt.Errorf("不支持的文档类型: %s", doc.Kind)
	}
}

func loadXLSX(f *excelize.File, name, path string) (*Doc, error) {
	defer f.Close()
	doc := &Doc{Kind: KindXLSX, Name: name, Path: path}
	for _, sname := range f.GetSheetList() {
		sh, err := loadSheet(f, sname)
		if err != nil {
			return nil, err
		}
		doc.Sheets = append(doc.Sheets, *sh)
	}
	return doc, nil
}

func loadSheet(f *excelize.File, sname string) (*Sheet, error) {
	rows, err := f.GetRows(sname)
	if err != nil {
		return nil, err
	}
	sh := &Sheet{Name: sname}

	merges, err := f.GetMergeCells(sname)
	if err != nil {
		return nil, err
	}
	nr, nc := len(rows), 0
	for _, r := range rows {
		if len(r) > nc {
			nc = len(r)
		}
	}
	for _, mc := range merges {
		m, err := convMerge(mc)
		if err != nil {
			return nil, err
		}
		sh.Merges = append(sh.Merges, m)
		if m.R+m.RS > nr {
			nr = m.R + m.RS
		}
		if m.C+m.CS > nc {
			nc = m.C + m.CS
		}
	}
	if nr == 0 {
		nr = 1
	}
	if nc == 0 {
		nc = 1
	}

	sh.Cells = make([][]Cell, nr)
	styleCache := map[int]*CellStyle{}
	for r := 0; r < nr; r++ {
		row := make([]Cell, nc)
		for c := 0; c < nc; c++ {
			cellName, _ := excelize.CoordinatesToCellName(c+1, r+1)
			v, _ := f.GetCellValue(sname, cellName)
			row[c].V = v
			if idx, err := f.GetCellStyle(sname, cellName); err == nil && idx != 0 {
				cs, ok := styleCache[idx]
				if !ok {
					cs = mapStyle(f, idx)
					styleCache[idx] = cs
				}
				row[c].S = cs
			}
		}
		sh.Cells[r] = row
	}

	sh.ColWidths = make([]int, nc)
	for c := 1; c <= nc; c++ {
		col, _ := excelize.ColumnNumberToName(c)
		w, _ := f.GetColWidth(sname, col)
		sh.ColWidths[c-1] = int(w*7 + 5)
	}

	if panes, err := f.GetPanes(sname); err == nil && panes.Freeze {
		sh.FreezeRow = panes.YSplit
		sh.FreezeCol = panes.XSplit
	}
	return sh, nil
}

func convMerge(mc excelize.MergeCell) (Merge, error) {
	var m Merge
	ref := mc.GetStartAxis() + ":" + mc.GetEndAxis()
	parts := strings.Split(ref, ":")
	c1, r1, err := excelize.CellNameToCoordinates(parts[0])
	if err != nil {
		return m, err
	}
	c2, r2, err := excelize.CellNameToCoordinates(parts[1])
	if err != nil {
		return m, err
	}
	return Merge{R: r1 - 1, C: c1 - 1, RS: r2 - r1 + 1, CS: c2 - c1 + 1}, nil
}

// hex6 normalizes an ARGB/RGB hex string to lowercase rrggbb; "" if invalid.
func hex6(s string) string {
	if len(s) == 8 {
		s = s[2:]
	}
	if len(s) != 6 {
		return ""
	}
	return strings.ToLower(s)
}

func mapStyle(f *excelize.File, idx int) *CellStyle {
	st, err := f.GetStyle(idx)
	if err != nil || st == nil {
		return nil
	}
	var cs CellStyle
	if st.Font != nil {
		cs.Bold = st.Font.Bold
		cs.Italic = st.Font.Italic
		cs.Underline = st.Font.Underline != ""
		cs.Size = st.Font.Size
		if c := hex6(st.Font.Color); c != "" && c != "000000" {
			cs.Color = "#" + c
		}
	}
	if st.Fill.Type == "pattern" && st.Fill.Pattern == 1 && len(st.Fill.Color) > 0 {
		if c := hex6(st.Fill.Color[0]); c != "" {
			cs.Bg = "#" + c
		}
	}
	if st.Alignment != nil {
		switch st.Alignment.Horizontal {
		case "left", "center", "right":
			cs.Align = st.Alignment.Horizontal
		}
		cs.Wrap = st.Alignment.WrapText
	}
	if cs == (CellStyle{}) {
		return nil
	}
	return &cs
}

func fileExists(p string) bool {
	if p == "" {
		return false
	}
	_, err := os.Stat(p)
	return err == nil
}

func openWorkbook(doc *Doc, savePath string) (*excelize.File, error) {
	for _, p := range []string{savePath, doc.Path} {
		if fileExists(p) {
			return excelize.OpenFile(p)
		}
	}
	imported.Lock()
	b, ok := imported.m[doc.Name]
	imported.Unlock()
	if ok {
		return excelize.OpenReader(bytes.NewReader(b))
	}
	return nil, fmt.Errorf("找不到原始文件，无法保存")
}

func saveXLSX(doc *Doc, savePath string) error {
	f, err := openWorkbook(doc, savePath)
	if err != nil {
		return err
	}
	defer f.Close()

	existing := map[string]bool{}
	for _, n := range f.GetSheetList() {
		existing[n] = true
	}
	payload := map[string]bool{}
	for _, sh := range doc.Sheets {
		payload[sh.Name] = true
		if !existing[sh.Name] {
			if _, err := f.NewSheet(sh.Name); err != nil {
				return err
			}
		}
		for r, row := range sh.Cells {
			for c, cell := range row {
				cellName, err := excelize.CoordinatesToCellName(c+1, r+1)
				if err != nil {
					return err
				}
				v := cell.V
				if numRe.MatchString(v) {
					if fv, err := strconv.ParseFloat(v, 64); err == nil {
						_ = f.SetCellValue(sh.Name, cellName, fv)
						continue
					}
				}
				_ = f.SetCellValue(sh.Name, cellName, v)
			}
		}
	}
	for _, n := range f.GetSheetList() {
		if !payload[n] {
			_ = f.DeleteSheet(n)
		}
	}
	return f.SaveAs(savePath)
}
