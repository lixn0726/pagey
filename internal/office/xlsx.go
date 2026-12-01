package office

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/xuri/excelize/v2"
)

var numRe = regexp.MustCompile(`^-?\d+(\.\d+)?([eE][+-]?\d+)?$`)

var fmtCleanReplacer = strings.NewReplacer("¥", "", "￥", "", "$", "", "€", "", ",", "", " ", "", "\t", "")

var builtinNumFmtByID = map[int]string{
	1:  "0",
	2:  "0.00",
	3:  "#,##0",
	4:  "#,##0.00",
	9:  "0%",
	10: "0.00%",
	14: "yyyy-mm-dd",
}

var builtinNumFmtToID = map[string]int{
	"0":          1,
	"0.00":       2,
	"#,##0":      3,
	"#,##0.00":   4,
	"0%":         9,
	"0.00%":      10,
	"yyyy-mm-dd": 14,
}

const maxImportedBytes = 8

// Bytes of files opened via drag-drop import (Path == ""), keyed by file
// base name, so Save can still rewrite the original workbook/package.
var imported = struct {
	sync.Mutex
	m     map[string][]byte
	order []string
}{m: make(map[string][]byte)}

func recordImported(name string, data []byte) {
	rawCopy := bytes.Clone(data)
	imported.Lock()
	defer imported.Unlock()
	if _, exists := imported.m[name]; !exists {
		for len(imported.m) >= maxImportedBytes && len(imported.order) > 0 {
			oldest := imported.order[0]
			imported.order = imported.order[1:]
			delete(imported.m, oldest)
		}
		imported.order = append(imported.order, name)
	} else {
		for i, n := range imported.order {
			if n == name {
				imported.order = append(imported.order[:i], imported.order[i+1:]...)
				break
			}
		}
		imported.order = append(imported.order, name)
	}
	imported.m[name] = rawCopy
}

func lookupImported(name string) ([]byte, bool) {
	imported.Lock()
	b, ok := imported.m[name]
	imported.Unlock()
	return b, ok
}

func deleteImported(name string) {
	imported.Lock()
	if _, ok := imported.m[name]; ok {
		delete(imported.m, name)
		for i, n := range imported.order {
			if n == name {
				imported.order = append(imported.order[:i], imported.order[i+1:]...)
				break
			}
		}
	}
	imported.Unlock()
}

func extOf(name string) string { return strings.ToLower(filepath.Ext(name)) }

// KindForExt resolves a file name or extension (e.g. "report.xlsx" or ".xlsx")
// to its document Kind.
func KindForExt(nameOrExt string) (string, bool) {
	ext := strings.ToLower(filepath.Ext(nameOrExt))
	if ext == "" && strings.HasPrefix(nameOrExt, ".") {
		ext = strings.ToLower(nameOrExt)
	}
	switch ext {
	case ".xlsx":
		return KindXLSX, true
	case ".csv":
		return KindCSV, true
	case ".docx":
		return KindDOCX, true
	case ".md", ".markdown":
		return KindMD, true
	default:
		if _, ok := TextLangForExt(ext); ok {
			return KindText, true
		}
		return "", false
	}
}

func extErr(name string) error {
	switch extOf(name) {
	case ".xls", ".doc":
		return fmt.Errorf("格式不支持，请另存为 .xlsx/.docx 后重试")
	default:
		return fmt.Errorf("不支持的文件格式: %s", extOf(name))
	}
}

// Load reads a file by path. kind is inferred from extension (.xlsx .docx .csv .md .markdown .yaml .yml .json .xml .sql .txt). Errors for .xls/.doc/other.
func Load(path string) (*Doc, error) {
	return loadFile(path, false)
}

// LoadEmbed reads a file by path for embedded mode, allowing code languages and UTF-8 text fallback.
func LoadEmbed(path string) (*Doc, error) {
	return loadFile(path, true)
}

func loadFile(path string, allowAnyText bool) (*Doc, error) {
	name := filepath.Base(path)
	ext := extOf(path)
	switch ext {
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
	case ".md", ".markdown":
		return loadMD(path, name)
	case ".xls", ".doc":
		return nil, extErr(path)
	default:
		if _, ok := TextLangForExt(ext); ok {
			return loadText(path, name)
		}
		if allowAnyText {
			return loadEmbedText(path, name)
		}
		return nil, extErr(path)
	}
}

// LoadBytes reads uploaded/dropped bytes; name carries the extension.
func LoadBytes(name string, data []byte) (*Doc, error) {
	return loadBytes(name, data, false)
}

// LoadBytesEmbed reads uploaded/dropped bytes for embedded mode, allowing code languages and UTF-8 text fallback.
func LoadBytesEmbed(name string, data []byte) (*Doc, error) {
	return loadBytes(name, data, true)
}

func loadBytes(name string, data []byte, allowAnyText bool) (*Doc, error) {
	var doc *Doc
	var err error
	ext := extOf(name)
	switch ext {
	case ".xlsx":
		var f *excelize.File
		if f, err = excelize.OpenReader(bytes.NewReader(data)); err == nil {
			doc, err = loadXLSX(f, name, "")
		}
	case ".csv":
		doc, err = loadCSV(bytes.NewReader(data), name, "")
	case ".docx":
		doc, err = loadDOCX(bytes.NewReader(data), int64(len(data)), name, "")
	case ".md", ".markdown":
		doc, err = loadMDBytes(name, data, "")
	case ".xls", ".doc":
		return nil, extErr(name)
	default:
		if _, ok := TextLangForExt(ext); ok {
			doc, err = loadTextBytes(name, data, "")
		} else if allowAnyText {
			doc, err = loadEmbedTextBytes(name, data, "")
		} else {
			return nil, extErr(name)
		}
	}
	if err != nil {
		return nil, err
	}
	if doc.Kind == KindXLSX || doc.Kind == KindDOCX {
		recordImported(doc.Name, data)
	}
	return doc, nil
}

// Save persists edits; dispatches on doc.Kind.
func Save(doc *Doc, savePath string) error {
	if savePath == "" {
		savePath = doc.Path
	}
	var err error
	switch doc.Kind {
	case KindXLSX:
		err = saveXLSX(doc, savePath)
	case KindCSV:
		return saveCSVFile(doc, savePath)
	case KindDOCX:
		err = saveDOCX(doc, savePath)
	case KindMD:
		return saveMD(doc, savePath)
	case KindText:
		return saveText(doc, savePath)
	default:
		return fmt.Errorf("不支持的文档类型: %s", doc.Kind)
	}
	if err == nil && doc.Path == "" {
		deleteImported(doc.Name)
	}
	return err
}

func loadXLSX(f *excelize.File, name, path string) (*Doc, error) {
	defer f.Close()
	doc := &Doc{Kind: KindXLSX, Name: name, Path: path}
	styleCache := map[int]*CellStyle{}
	for _, sname := range f.GetSheetList() {
		sh, err := loadSheet(f, sname, styleCache)
		if err != nil {
			return nil, err
		}
		doc.Sheets = append(doc.Sheets, *sh)
	}
	return doc, nil
}

func loadSheet(f *excelize.File, sname string, styleCache map[int]*CellStyle) (*Sheet, error) {
	rows, err := f.GetRows(sname)
	if err != nil {
		return nil, err
	}
	sh := &Sheet{Name: sname}

	merges, err := f.GetMergeCells(sname, true)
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

	colNames := make([]string, nc)
	for c := 0; c < nc; c++ {
		colNames[c], _ = excelize.ColumnNumberToName(c + 1)
	}

	flat := make([]Cell, nr*nc)
	sh.Cells = make([][]Cell, nr)
	for r := 0; r < nr; r++ {
		row := flat[r*nc : (r+1)*nc]
		sh.Cells[r] = row
		rowStr := strconv.Itoa(r + 1)
		var srcRow []string
		if r < len(rows) {
			srcRow = rows[r]
		}
		for c := 0; c < nc; c++ {
			if c < len(srcRow) {
				row[c].V = srcRow[c]
			}
			cellName := colNames[c] + rowStr
			if idx, err := f.GetCellStyle(sname, cellName); err == nil && idx != 0 {
				cs, ok := styleCache[idx]
				if !ok {
					cs = mapStyle(f, idx)
					styleCache[idx] = cs
				}
				row[c].S = cs
			}
		}
	}

	for _, m := range sh.Merges {
		if m.R < 0 || m.C < 0 || m.R >= nr || m.C >= nc {
			continue
		}
		v := sh.Cells[m.R][m.C].V
		if v == "" {
			continue
		}
		rEnd := min(m.R+m.RS, nr)
		cEnd := min(m.C+m.CS, nc)
		for r := m.R; r < rEnd; r++ {
			for c := m.C; c < cEnd; c++ {
				if sh.Cells[r][c].V == "" {
					sh.Cells[r][c].V = v
				}
			}
		}
	}

	sh.ColWidths = make([]int, nc)
	for c := 0; c < nc; c++ {
		w, _ := f.GetColWidth(sname, colNames[c])
		sh.ColWidths[c] = int(w*7 + 5)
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

func isHex(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

// hex6 normalizes an ARGB/RGB hex string to lowercase rrggbb; "" if invalid.
func hex6(s string) string {
	s = strings.TrimPrefix(s, "#")
	if len(s) == 8 {
		s = s[2:]
	}
	if len(s) != 6 || !isHex(s) {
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
		cs.Strike = st.Font.Strike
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
		switch st.Alignment.Vertical {
		case "top":
			cs.VAlign = "top"
		case "center":
			cs.VAlign = "middle"
		case "bottom":
			cs.VAlign = "bottom"
		}
		cs.Wrap = st.Alignment.WrapText
	}
	if len(st.Border) > 0 {
		var hasTop, hasLeft, hasRight bool
		var bottomStyle int
		for _, b := range st.Border {
			if b.Style <= 0 {
				continue
			}
			switch b.Type {
			case "top":
				hasTop = true
			case "bottom":
				bottomStyle = b.Style
			case "left":
				hasLeft = true
			case "right":
				hasRight = true
			}
		}
		var bd strings.Builder
		if hasTop {
			bd.WriteByte('t')
		}
		if bottomStyle == 2 {
			bd.WriteByte('B')
		} else if bottomStyle > 0 {
			bd.WriteByte('b')
		}
		if hasLeft {
			bd.WriteByte('l')
		}
		if hasRight {
			bd.WriteByte('r')
		}
		cs.Border = bd.String()
	}
	if st.CustomNumFmt != nil && *st.CustomNumFmt != "" && *st.CustomNumFmt != "General" {
		cs.NumFmt = *st.CustomNumFmt
	} else if st.NumFmt > 0 {
		cs.NumFmt = builtinNumFmtByID[st.NumFmt]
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
	if b, ok := lookupImported(doc.Name); ok {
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
// creating as needed, and returns the name to write under and whether it
// was newly created.
func resolveSheet(f *excelize.File, sh Sheet) (name string, created bool, err error) {
	if sh.Name != "" && sheetExists(f, sh.Name) {
		if sh.NewName != "" && sh.NewName != sh.Name {
			if err := f.SetSheetName(sh.Name, sh.NewName); err != nil {
				return "", false, err
			}
			return sh.NewName, false, nil
		}
		return sh.Name, false, nil
	}
	name = workName(sh)
	if sheetExists(f, name) {
		return name, false, nil
	}
	if _, err := f.NewSheet(name); err != nil {
		return "", false, err
	}
	return name, true, nil
}

// keepFormula reports whether the existing cell holds a formula whose
// display value equals v (or v explicitly repeats "=formula") — the write
// is then skipped, keeping the formula plus its cached value.
func keepFormula(f *excelize.File, sheet, cell, v string) bool {
	formula, err := f.GetCellFormula(sheet, cell)
	if err != nil || formula == "" {
		return false
	}
	if v == "="+formula {
		return true
	}
	dv, err := f.GetCellValue(sheet, cell)
	return err == nil && dv == v
}

func setCellValue(f *excelize.File, sheet, cell, v string, cs *CellStyle) (wroteFormula bool) {
	if v == "" {
		// Nil clears the cell cleanly instead of writing "" into sharedStrings.
		_ = f.SetCellValue(sheet, cell, nil)
		return false
	}
	if strings.HasPrefix(v, "=") && len(v) > 1 {
		if err := f.SetCellFormula(sheet, cell, v[1:]); err == nil {
			return true
		}
	}
	if cs != nil && cs.NumFmt != "" && cs.NumFmt != "General" {
		clean := fmtCleanReplacer.Replace(strings.TrimSpace(v))
		isPct := strings.HasSuffix(clean, "%")
		if isPct {
			clean = strings.TrimSuffix(clean, "%")
		}
		if numRe.MatchString(clean) {
			if fv, err := strconv.ParseFloat(clean, 64); err == nil {
				if isPct {
					fv /= 100
				}
				_ = f.SetCellValue(sheet, cell, fv)
				return false
			}
		}
	}
	if numRe.MatchString(v) {
		if fv, err := strconv.ParseFloat(v, 64); err == nil {
			_ = f.SetCellValue(sheet, cell, fv)
			return false
		}
	}
	_ = f.SetCellValue(sheet, cell, v)
	return false
}

// rgb6 converts "#rrggbb" to excelize's "RRGGBB" style color form
// (excelize adds the FF alpha itself when serializing); "" if invalid.
func rgb6(s string) string {
	s = strings.TrimPrefix(s, "#")
	if len(s) == 8 { // tolerate ARGB input by dropping alpha
		s = s[2:]
	}
	if len(s) != 6 || !isHex(s) {
		return ""
	}
	return strings.ToUpper(s)
}

type stylePatchKey struct {
	baseIdx int
	cs      CellStyle
}

func applyCellStyle(st *excelize.Style, cs *CellStyle) {
	font := excelize.Font{}
	if st.Font != nil {
		font = *st.Font
	}
	font.Bold = cs.Bold
	font.Italic = cs.Italic
	font.Strike = cs.Strike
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
	switch cs.VAlign {
	case "top":
		align.Vertical = "top"
	case "middle":
		align.Vertical = "center"
	case "bottom":
		align.Vertical = "bottom"
	case "":
		align.Vertical = ""
	}
	align.WrapText = cs.Wrap
	st.Alignment = &align

	if cs.Border == "none" {
		st.Border = nil
	} else if cs.Border != "" {
		var borders []excelize.Border
		if strings.ContainsRune(cs.Border, 't') {
			borders = append(borders, excelize.Border{Type: "top", Color: "475569", Style: 1})
		}
		if strings.ContainsRune(cs.Border, 'B') {
			borders = append(borders, excelize.Border{Type: "bottom", Color: "475569", Style: 2})
		} else if strings.ContainsRune(cs.Border, 'b') {
			borders = append(borders, excelize.Border{Type: "bottom", Color: "475569", Style: 1})
		}
		if strings.ContainsRune(cs.Border, 'l') {
			borders = append(borders, excelize.Border{Type: "left", Color: "475569", Style: 1})
		}
		if strings.ContainsRune(cs.Border, 'r') {
			borders = append(borders, excelize.Border{Type: "right", Color: "475569", Style: 1})
		}
		st.Border = borders
	}

	if cs.NumFmt == "General" {
		st.NumFmt = 0
		st.CustomNumFmt = nil
	} else if cs.NumFmt != "" {
		if id, ok := builtinNumFmtToID[cs.NumFmt]; ok {
			st.NumFmt = id
			st.CustomNumFmt = nil
		} else {
			nf := cs.NumFmt
			st.CustomNumFmt = &nf
			st.NumFmt = 0
		}
	}
}

// resolvePatchedStyleID applies the managed CellStyle fields onto the cell's
// existing excelize style, preserving unmanaged fields (Protection, font
// family, and Border/NumFmt when empty in cs), and returns the target style ID
// plus the cell's existing baseIdx.
func resolvePatchedStyleID(
	f *excelize.File,
	sheet, cellName string,
	cs *CellStyle,
	isSheetNew bool,
	baseStyleCache map[int]*excelize.Style,
	patchCache map[stylePatchKey]int,
	styleIDs map[string]int,
) (targetID, baseIdx int, err error) {
	if !isSheetNew {
		baseIdx, err = f.GetCellStyle(sheet, cellName)
		if err != nil {
			baseIdx = 0
		}
	}
	pkey := stylePatchKey{baseIdx: baseIdx, cs: *cs}
	if id, ok := patchCache[pkey]; ok {
		return id, baseIdx, nil
	}

	baseSt, ok := baseStyleCache[baseIdx]
	if !ok {
		if cur, err := f.GetStyle(baseIdx); err == nil {
			baseSt = cur
		}
		baseStyleCache[baseIdx] = baseSt
	}

	var st excelize.Style
	if baseSt != nil {
		st = *baseSt
	}
	applyCellStyle(&st, cs)

	key, _ := json.Marshal(&st)
	id, ok := styleIDs[string(key)]
	if !ok {
		if id, err = f.NewStyle(&st); err != nil {
			return 0, baseIdx, err
		}
		styleIDs[string(key)] = id
	}
	patchCache[pkey] = id
	return id, baseIdx, nil
}

func saveSheetMerges(f *excelize.File, name string, merges []Merge, isSheetNew bool) {
	if isSheetNew && len(merges) == 0 {
		return
	}
	want := make(map[string]bool, len(merges))
	for _, m := range merges {
		// Merge is 0-based + span; coords are 1-based, so end = base+span.
		start, err1 := excelize.CoordinatesToCellName(m.C+1, m.R+1)
		end, err2 := excelize.CoordinatesToCellName(m.C+m.CS, m.R+m.RS)
		if err1 != nil || err2 != nil {
			continue // skip invalid coordinates
		}
		want[start+":"+end] = true
	}
	if isSheetNew {
		for key := range want {
			if start, end, ok := strings.Cut(key, ":"); ok {
				_ = f.MergeCell(name, start, end)
			}
		}
		return
	}
	existing, err := f.GetMergeCells(name, true)
	have := make(map[string]bool, len(existing))
	if err == nil {
		for _, mc := range existing {
			have[mc.GetStartAxis()+":"+mc.GetEndAxis()] = true
		}
	}
	same := err == nil && len(have) == len(want)
	if same {
		for k := range have {
			if !want[k] {
				same = false
				break
			}
		}
	}
	if same {
		return
	}
	for key := range have {
		if !want[key] {
			if start, end, ok := strings.Cut(key, ":"); ok {
				_ = f.UnmergeCell(name, start, end)
			}
		}
	}
	for key := range want {
		if !have[key] {
			if start, end, ok := strings.Cut(key, ":"); ok {
				_ = f.MergeCell(name, start, end)
			}
		}
	}
}

func saveSheetColWidths(f *excelize.File, name string, colWidths []int, colNames []string, isSheetNew bool) {
	colNameAt := func(i int) string {
		if i < len(colNames) {
			return colNames[i]
		}
		col, err := excelize.ColumnNumberToName(i + 1)
		if err != nil {
			return ""
		}
		return col
	}
	type colRun struct {
		start int
		end   int
		chars float64
	}
	var runs []colRun
	for i, w := range colWidths {
		chars := float64(w-5) / 7
		if chars < 1 {
			continue
		}
		col := colNameAt(i)
		if col == "" {
			continue
		}
		if !isSheetNew {
			if curW, err := f.GetColWidth(name, col); err == nil && math.Abs(curW-chars) < 1e-6 {
				continue
			}
		}
		if n := len(runs); n > 0 && runs[n-1].end == i-1 && runs[n-1].chars == chars {
			runs[n-1].end = i
		} else {
			runs = append(runs, colRun{start: i, end: i, chars: chars})
		}
	}
	for _, run := range runs {
		startCol := colNameAt(run.start)
		endCol := colNameAt(run.end)
		if startCol != "" && endCol != "" {
			_ = f.SetColWidth(name, startCol, endCol, run.chars)
		}
	}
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
	seenSheet := map[string]bool{}
	styleIDs := map[string]int{}
	patchCache := map[stylePatchKey]int{}
	baseStyleCache := map[int]*excelize.Style{}
	hasFormula := false

	for _, sh := range doc.Sheets {
		name, created, err := resolveSheet(f, sh)
		if err != nil {
			return err
		}
		keep[name] = true
		isSheetNew := (isNew || created) && !seenSheet[name]
		seenSheet[name] = true

		maxCols := 0
		for _, row := range sh.Cells {
			if len(row) > maxCols {
				maxCols = len(row)
			}
		}
		colNames := make([]string, maxCols)
		for c := 0; c < maxCols; c++ {
			col, err := excelize.ColumnNumberToName(c + 1)
			if err != nil {
				return err
			}
			colNames[c] = col
		}

		var origRows [][]string
		var origRowsOK bool
		if !isSheetNew {
			if rows, err := f.GetRows(name); err == nil {
				origRows = rows
				origRowsOK = true
			}
		}

		for r, row := range sh.Cells {
			rowStr := strconv.Itoa(r + 1)
			runStart, runEnd, runID := -1, -1, 0
			flushStyleRun := func() error {
				if runStart >= 0 {
					if err := f.SetCellStyle(name, colNames[runStart]+rowStr, colNames[runEnd]+rowStr, runID); err != nil {
						return err
					}
					runStart = -1
				}
				return nil
			}
			for c, cell := range row {
				cellName := colNames[c] + rowStr
				if cell.V == "" {
					origEmpty := isSheetNew || (origRowsOK && (r >= len(origRows) || c >= len(origRows[r]) || origRows[r][c] == ""))
					if !origEmpty && !keepFormula(f, name, cellName, cell.V) {
						if setCellValue(f, name, cellName, cell.V, cell.S) {
							hasFormula = true
						}
					}
				} else if isSheetNew || !keepFormula(f, name, cellName, cell.V) {
					if setCellValue(f, name, cellName, cell.V, cell.S) {
						hasFormula = true
					}
				}

				needSetStyle := false
				targetID := 0
				if cell.S != nil {
					var baseIdx int
					targetID, baseIdx, err = resolvePatchedStyleID(f, name, cellName, cell.S, isSheetNew, baseStyleCache, patchCache, styleIDs)
					if err != nil {
						return err
					}
					if targetID != baseIdx {
						needSetStyle = true
					}
				}
				if needSetStyle {
					if runStart >= 0 && runID == targetID && runEnd == c-1 {
						runEnd = c
					} else {
						if err := flushStyleRun(); err != nil {
							return err
						}
						runStart = c
						runEnd = c
						runID = targetID
					}
				} else if runStart >= 0 {
					if err := flushStyleRun(); err != nil {
						return err
					}
				}
			}
			if err := flushStyleRun(); err != nil {
				return err
			}
		}
		if sh.Merges != nil {
			// field present (even as []) → replace the sheet's whole merge set;
			// field absent (nil) → leave existing merges untouched.
			saveSheetMerges(f, name, sh.Merges, isSheetNew)
		}
		if sh.ColWidths != nil {
			// field present → apply per-column widths; px → chars ≈ (px-5)/7
			// (inverse of load's int(w*7+5)). w<=0 / chars<1 → skip the column.
			saveSheetColWidths(f, name, sh.ColWidths, colNames, isSheetNew)
		}
		if sh.FreezeRow > 0 || sh.FreezeCol > 0 {
			topLeft, _ := excelize.CoordinatesToCellName(sh.FreezeCol+1, sh.FreezeRow+1)
			activePane := "bottomLeft"
			if sh.FreezeRow > 0 && sh.FreezeCol > 0 {
				activePane = "bottomRight"
			} else if sh.FreezeCol > 0 {
				activePane = "topRight"
			}
			_ = f.SetPanes(name, &excelize.Panes{
				Freeze:      true,
				XSplit:      sh.FreezeCol,
				YSplit:      sh.FreezeRow,
				TopLeftCell: topLeft,
				ActivePane:  activePane,
			})
		} else if sh.ClearFreeze {
			_ = f.SetPanes(name, &excelize.Panes{Freeze: false, Split: false})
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
	if hasFormula {
		_ = f.UpdateLinkedValue()
	}
	return f.SaveAs(savePath)
}
