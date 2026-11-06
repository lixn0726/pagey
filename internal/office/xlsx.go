package office

import (
	"bytes"
	"encoding/json"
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

// openWorkbook resolves the source workbook for save. isNew is true when no
// source exists at all (savePath missing, doc.Path missing/empty, nothing
// imported) and a fresh workbook was created.
func openWorkbook(doc *Doc, savePath string) (f *excelize.File, isNew bool, err error) {
	for _, p := range []string{savePath, doc.Path} {
		if fileExists(p) {
			f, err = excelize.OpenFile(p)
			return f, false, err
		}
	}
	imported.Lock()
	b, ok := imported.m[doc.Name]
	imported.Unlock()
	if ok {
		f, err = excelize.OpenReader(bytes.NewReader(b))
		return f, false, err
	}
	return excelize.NewFile(), true, nil
}

// workName is the name a payload sheet should be written under:
// NewName if set, else Name, else "Sheet".
func workName(sh Sheet) string {
	if sh.NewName != "" {
		return sh.NewName
	}
	if sh.Name != "" {
		return sh.Name
	}
	return "Sheet"
}

func sheetExists(f *excelize.File, name string) bool {
	for _, n := range f.GetSheetList() {
		if n == name {
			return true
		}
	}
	return false
}

// resolveSheet maps a payload sheet to a workbook sheet, renaming or
// creating as needed, and returns the name to write under.
func resolveSheet(f *excelize.File, sh Sheet) (string, error) {
	if sh.Name != "" && sheetExists(f, sh.Name) {
		if sh.NewName != "" && sh.NewName != sh.Name {
			if err := f.SetSheetName(sh.Name, sh.NewName); err != nil {
				return "", err
			}
			return sh.NewName, nil
		}
		return sh.Name, nil
	}
	name := workName(sh)
	if sheetExists(f, name) {
		return name, nil
	}
	if _, err := f.NewSheet(name); err != nil {
		return "", err
	}
	return name, nil
}

// keepFormula reports whether the existing cell holds a formula whose
// display value equals v — the write is then skipped, keeping the
// formula plus its cached value.
func keepFormula(f *excelize.File, sheet, cell, v string) bool {
	formula, err := f.GetCellFormula(sheet, cell)
	if err != nil || formula == "" {
		return false
	}
	dv, err := f.GetCellValue(sheet, cell)
	return err == nil && dv == v
}

func setCellValue(f *excelize.File, sheet, cell, v string) {
	if numRe.MatchString(v) {
		if fv, err := strconv.ParseFloat(v, 64); err == nil {
			_ = f.SetCellValue(sheet, cell, fv)
			return
		}
	}
	_ = f.SetCellValue(sheet, cell, v)
}

// rgb6 converts "#rrggbb" to excelize's "RRGGBB" style color form
// (excelize adds the FF alpha itself when serializing); "" if invalid.
func rgb6(s string) string {
	s = strings.TrimPrefix(s, "#")
	if len(s) == 8 { // tolerate ARGB input by dropping alpha
		s = s[2:]
	}
	if len(s) != 6 {
		return ""
	}
	return strings.ToUpper(s)
}

// patchCellStyle applies the managed CellStyle fields onto the cell's
// existing excelize style, preserving everything else (NumFmt, Border,
// Protection, font family…). dedup avoids duplicate NewStyle calls.
func patchCellStyle(f *excelize.File, sheet, cell string, cs *CellStyle, dedup map[string]int) error {
	idx, err := f.GetCellStyle(sheet, cell)
	if err != nil {
		idx = 0
	}
	var st excelize.Style
	if cur, err := f.GetStyle(idx); err == nil && cur != nil {
		st = *cur
	}

	font := excelize.Font{}
	if st.Font != nil {
		font = *st.Font
	}
	font.Bold = cs.Bold
	font.Italic = cs.Italic
	font.Size = cs.Size
	if cs.Underline {
		font.Underline = "single"
	} else {
		font.Underline = ""
	}
	font.Color = rgb6(cs.Color)
	st.Font = &font

	if bg := rgb6(cs.Bg); bg != "" {
		st.Fill = excelize.Fill{Type: "pattern", Pattern: 1, Color: []string{bg}}
	} else {
		st.Fill = excelize.Fill{}
	}

	align := excelize.Alignment{}
	if st.Alignment != nil {
		align = *st.Alignment
	}
	align.Horizontal = cs.Align
	align.WrapText = cs.Wrap
	st.Alignment = &align

	key, _ := json.Marshal(&st)
	id, ok := dedup[string(key)]
	if !ok {
		if id, err = f.NewStyle(&st); err != nil {
			return err
		}
		dedup[string(key)] = id
	}
	return f.SetCellStyle(sheet, cell, cell, id)
}

func saveXLSX(doc *Doc, savePath string) error {
	f, isNew, err := openWorkbook(doc, savePath)
	if err != nil {
		return err
	}
	defer f.Close()

	if isNew && len(doc.Sheets) > 0 {
		if err := f.SetSheetName(f.GetSheetList()[0], workName(doc.Sheets[0])); err != nil {
			return err
		}
	}

	keep := map[string]bool{} // resolved sheet names to retain
	styleIDs := map[string]int{}
	for _, sh := range doc.Sheets {
		name, err := resolveSheet(f, sh)
		if err != nil {
			return err
		}
		keep[name] = true
		for r, row := range sh.Cells {
			for c, cell := range row {
				cellName, err := excelize.CoordinatesToCellName(c+1, r+1)
				if err != nil {
					return err
				}
				if !keepFormula(f, name, cellName, cell.V) {
					setCellValue(f, name, cellName, cell.V)
				}
				if cell.S != nil {
					if err := patchCellStyle(f, name, cellName, cell.S, styleIDs); err != nil {
						return err
					}
				}
			}
		}
	}
	if len(keep) == 0 { // nothing in payload — leave sheets alone (also keeps a fresh file valid)
		return f.SaveAs(savePath)
	}
	for _, n := range f.GetSheetList() {
		if !keep[n] {
			_ = f.DeleteSheet(n)
		}
	}
	return f.SaveAs(savePath)
}
