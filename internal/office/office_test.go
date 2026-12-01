package office

import (
	"archive/zip"
	"bytes"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/beevik/etree"
	"github.com/xuri/excelize/v2"
)

func blockText(b Block) string {
	s := ""
	for _, sg := range b.Segs {
		s += sg.T
	}
	return s
}

func TestXLSX(t *testing.T) {
	path := filepath.Join(os.TempDir(), "goffice_test.xlsx")
	f := excelize.NewFile()
	f.SetCellValue("Sheet1", "A1", "hello")
	f.SetCellValue("Sheet1", "B2", 42)
	f.SetCellValue("Sheet1", "C1", "x")
	sid, err := f.NewStyle(&excelize.Style{
		Font:      &excelize.Font{Bold: true, Size: 14, Color: "FF0000"},
		Fill:      excelize.Fill{Type: "pattern", Pattern: 1, Color: []string{"FFFF00"}},
		Alignment: &excelize.Alignment{Horizontal: "center", WrapText: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.SetCellStyle("Sheet1", "A1", "A1", sid); err != nil {
		t.Fatal(err)
	}
	if err := f.MergeCell("Sheet1", "C1", "D2"); err != nil {
		t.Fatal(err)
	}
	if err := f.SaveAs(path); err != nil {
		t.Fatal(err)
	}
	f.Close()
	defer os.Remove(path)

	doc, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if doc.Kind != KindXLSX || doc.Name != "goffice_test.xlsx" || doc.Path != path {
		t.Fatalf("bad doc meta: %+v", doc)
	}
	if len(doc.Sheets) != 1 {
		t.Fatalf("sheets=%d", len(doc.Sheets))
	}
	sh := doc.Sheets[0]
	if len(sh.Cells) != 2 || len(sh.Cells[0]) != 4 {
		t.Fatalf("grid=%dx%d", len(sh.Cells), len(sh.Cells[0]))
	}
	if sh.Cells[0][0].V != "hello" || sh.Cells[1][1].V != "42" || sh.Cells[0][2].V != "x" {
		t.Fatalf("values: %q %q %q", sh.Cells[0][0].V, sh.Cells[1][1].V, sh.Cells[0][2].V)
	}
	s := sh.Cells[0][0].S
	if s == nil || !s.Bold || !s.Wrap || s.Align != "center" || s.Size != 14 || s.Color != "#ff0000" || s.Bg != "#ffff00" {
		t.Fatalf("style: %+v", s)
	}
	if sh.Cells[1][0].S != nil {
		t.Fatalf("unexpected style on empty cell: %+v", sh.Cells[1][0].S)
	}
	if len(sh.Merges) != 1 || sh.Merges[0] != (Merge{R: 0, C: 2, RS: 2, CS: 2}) {
		t.Fatalf("merges: %+v", sh.Merges)
	}
	if len(sh.ColWidths) != 4 || sh.ColWidths[0] <= 0 {
		t.Fatalf("colWidths: %v", sh.ColWidths)
	}
}

const docxXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hello</w:t></w:r><w:r><w:t>World</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>b</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>c</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>d</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:sectPr/>
</w:body>
</w:document>`

func writeDocx(t *testing.T, path string) {
	t.Helper()
	fp, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(fp)
	w, err := zw.Create("[Content_Types].xml")
	if err != nil {
		t.Fatal(err)
	}
	w.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`))
	w, err = zw.Create("word/document.xml")
	if err != nil {
		t.Fatal(err)
	}
	w.Write([]byte(docxXML))
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := fp.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestDOCX(t *testing.T) {
	path := filepath.Join(os.TempDir(), "goffice_test.docx")
	writeDocx(t, path)
	defer os.Remove(path)

	doc, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if doc.Kind != KindDOCX || len(doc.Blocks) != 3 {
		t.Fatalf("kind=%s blocks=%d", doc.Kind, len(doc.Blocks))
	}
	b0 := doc.Blocks[0]
	if b0.Type != "p" || b0.Style != "Heading1" || b0.Orig != 0 || blockText(b0) != "Title" {
		t.Fatalf("block0: %+v", b0)
	}
	b1 := doc.Blocks[1]
	if b1.Orig != 1 || len(b1.Segs) != 2 || !b1.Segs[0].B || b1.Segs[0].T != "Hello" || b1.Segs[1].T != "World" {
		t.Fatalf("block1: %+v", b1)
	}
	b2 := doc.Blocks[2]
	if b2.Type != "table" || len(b2.Rows) != 2 || b2.Rows[0][0] != "a" || b2.Rows[1][1] != "d" {
		t.Fatalf("block2: %+v", b2)
	}

	out := &Doc{Kind: KindDOCX, Name: doc.Name, Path: path, Blocks: []Block{
		{Orig: 0, Type: "p", Text: "Title2"},
		{Orig: 1, Type: "p", Text: "Changed"},
		{Orig: -1, Type: "p", Text: "Inserted"},
		{Orig: 2, Type: "table", Rows: [][]string{{"a", "b"}, {"c", "d2"}}},
	}}
	if err := Save(out, path); err != nil {
		t.Fatal(err)
	}
	doc2, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(doc2.Blocks) != 4 {
		t.Fatalf("after save blocks=%d", len(doc2.Blocks))
	}
	if got := blockText(doc2.Blocks[0]); got != "Title2" {
		t.Fatalf("block0 text=%q", got)
	}
	if got := blockText(doc2.Blocks[1]); got != "Changed" {
		t.Fatalf("block1 text=%q", got)
	}
	if got := blockText(doc2.Blocks[2]); got != "Inserted" {
		t.Fatalf("block2 text=%q", got)
	}
	if doc2.Blocks[3].Type != "table" || doc2.Blocks[3].Rows[1][1] != "d2" {
		t.Fatalf("block3: %+v", doc2.Blocks[3])
	}
	if doc2.Blocks[0].Style != "Heading1" {
		t.Fatalf("style lost: %+v", doc2.Blocks[0])
	}
}

func TestXLSXSaveFormulaAndStyle(t *testing.T) {
	path := filepath.Join(os.TempDir(), "goffice_test_save.xlsx")
	f := excelize.NewFile()
	sid, err := f.NewStyle(&excelize.Style{
		Font:   &excelize.Font{Bold: true, Family: "Courier", Size: 12},
		NumFmt: 4, // unmanaged field — must survive the style patch
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.SetCellValue("Sheet1", "A1", "hello"); err != nil {
		t.Fatal(err)
	}
	if err := f.SetCellStyle("Sheet1", "A1", "A1", sid); err != nil {
		t.Fatal(err)
	}
	f.SetCellValue("Sheet1", "B1", "plain")
	f.SetCellValue("Sheet1", "C2", 3)
	f.SetCellValue("Sheet1", "D2", 4)
	if err := f.SetCellFormula("Sheet1", "E2", "C2*D2"); err != nil {
		t.Fatal(err)
	}
	if err := f.SaveAs(path); err != nil {
		t.Fatal(err)
	}
	f.Close()
	defer os.Remove(path)

	doc, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	doc.Sheets[0].Cells[0][1].V = "changed"                             // B1
	doc.Sheets[0].Cells[0][3].V = "styled"                              // D1
	doc.Sheets[0].Cells[0][3].S = &CellStyle{Bold: true, Bg: "#ff0000"} // D1 new style
	if err := Save(doc, path); err != nil {
		t.Fatal(err)
	}

	g, err := excelize.OpenFile(path)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()

	if fm, _ := g.GetCellFormula("Sheet1", "E2"); fm != "C2*D2" {
		t.Fatalf("formula lost: %q", fm)
	}
	if v, _ := g.GetCellValue("Sheet1", "B1"); v != "changed" {
		t.Fatalf("B1=%q", v)
	}
	if v, _ := g.GetCellValue("Sheet1", "D1"); v != "styled" {
		t.Fatalf("D1=%q", v)
	}
	// new style applied on previously unstyled D1
	idx, err := g.GetCellStyle("Sheet1", "D1")
	if err != nil {
		t.Fatal(err)
	}
	st, err := g.GetStyle(idx)
	if err != nil || st == nil {
		t.Fatalf("D1 style: %v", err)
	}
	if st.Font == nil || !st.Font.Bold {
		t.Fatalf("D1 font: %+v", st.Font)
	}
	if st.Fill.Type != "pattern" || len(st.Fill.Color) == 0 || hex6(st.Fill.Color[0]) != "ff0000" {
		t.Fatalf("D1 fill: %+v", st.Fill)
	}
	// A1's style was patched from payload s — unmanaged fields preserved
	idx, err = g.GetCellStyle("Sheet1", "A1")
	if err != nil {
		t.Fatal(err)
	}
	st, err = g.GetStyle(idx)
	if err != nil || st == nil {
		t.Fatalf("A1 style: %v", err)
	}
	if st.Font == nil || !st.Font.Bold || st.Font.Family != "Courier" {
		t.Fatalf("A1 font: %+v", st.Font)
	}
	if st.NumFmt != 4 {
		t.Fatalf("A1 numFmt=%d", st.NumFmt)
	}
}

func TestXLSXSheetRename(t *testing.T) {
	path := filepath.Join(os.TempDir(), "goffice_test_rename.xlsx")
	f := excelize.NewFile()
	f.SetCellValue("Sheet1", "A1", "v")
	if _, err := f.NewSheet("Second"); err != nil {
		t.Fatal(err)
	}
	f.SetCellValue("Second", "A1", "w")
	if err := f.SaveAs(path); err != nil {
		t.Fatal(err)
	}
	f.Close()
	defer os.Remove(path)

	doc, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(doc.Sheets) != 2 {
		t.Fatalf("sheets=%d", len(doc.Sheets))
	}
	doc.Sheets[0].NewName = "Renamed"
	if err := Save(doc, path); err != nil {
		t.Fatal(err)
	}

	g, err := excelize.OpenFile(path)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()
	names := g.GetSheetList()
	if len(names) != 2 || names[0] != "Renamed" || names[1] != "Second" {
		t.Fatalf("sheets=%v", names)
	}
	if v, _ := g.GetCellValue("Renamed", "A1"); v != "v" {
		t.Fatalf("Renamed!A1=%q", v)
	}
	if v, _ := g.GetCellValue("Second", "A1"); v != "w" {
		t.Fatalf("Second!A1=%q", v)
	}
}

func TestCSV(t *testing.T) {
	path := filepath.Join(os.TempDir(), "goffice_test.csv")
	if err := os.WriteFile(path, []byte("a,b,c\n1,2,3\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(path)
	doc, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if doc.Kind != KindCSV || len(doc.Sheets) != 1 || doc.Sheets[0].Cells[1][2].V != "3" {
		t.Fatalf("csv doc: %+v", doc)
	}
	out := filepath.Join(os.TempDir(), "goffice_test_out.csv")
	defer os.Remove(out)
	doc.Sheets[0].Cells[0][0].V = "z"
	if err := Save(doc, out); err != nil {
		t.Fatal(err)
	}
	doc2, err := Load(out)
	if err != nil {
		t.Fatal(err)
	}
	if doc2.Sheets[0].Cells[0][0].V != "z" {
		t.Fatalf("csv roundtrip: %q", doc2.Sheets[0].Cells[0][0].V)
	}
}

func TestXLSXSaveMergesAndWidths(t *testing.T) {
	path := filepath.Join(os.TempDir(), "goffice_test_merges.xlsx")
	f := excelize.NewFile()
	f.SetCellValue("Sheet1", "A1", "v")
	if err := f.MergeCell("Sheet1", "C1", "D2"); err != nil {
		t.Fatal(err)
	}
	if err := f.MergeCell("Sheet1", "A4", "B4"); err != nil {
		t.Fatal(err)
	}
	if err := f.SetColWidth("Sheet1", "B", "B", 14); err != nil {
		t.Fatal(err)
	}
	if err := f.SaveAs(path); err != nil {
		t.Fatal(err)
	}
	f.Close()
	defer os.Remove(path)

	doc, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	// drop C1:D2, keep A4:B4, add E1:E2 (0-based + span)
	doc.Sheets[0].Merges = []Merge{
		{R: 3, C: 0, RS: 1, CS: 2}, // A4:B4
		{R: 0, C: 4, RS: 2, CS: 1}, // E1:E2
	}
	doc.Sheets[0].ColWidths = []int{100, 50}
	if err := Save(doc, path); err != nil {
		t.Fatal(err)
	}

	g, err := excelize.OpenFile(path)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()

	mcs, err := g.GetMergeCells("Sheet1")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, mc := range mcs {
		got[mc.GetStartAxis()+":"+mc.GetEndAxis()] = true
	}
	want := map[string]bool{"A4:B4": true, "E1:E2": true}
	if len(got) != len(want) {
		t.Fatalf("merges=%v", got)
	}
	for k := range want {
		if !got[k] {
			t.Fatalf("missing merge %s in %v", k, got)
		}
	}

	w, err := g.GetColWidth("Sheet1", "B")
	if err != nil {
		t.Fatal(err)
	}
	if exp := float64(50-5) / 7; w < exp-0.01 || w > exp+0.01 {
		t.Fatalf("colB width=%v want≈%v", w, exp)
	}
}

func TestBlankDOCXSaveAndReload(t *testing.T) {
	doc := BlankDOCX()
	if doc.Kind != KindDOCX || doc.Name != "未命名.docx" || doc.Path != "" {
		t.Fatalf("unexpected blank docx meta: %+v", doc)
	}
	if len(doc.Blocks) != 1 || doc.Blocks[0].Orig != -1 || doc.Blocks[0].Type != "p" {
		t.Fatalf("unexpected blank docx blocks: %+v", doc.Blocks)
	}

	doc.Blocks = []Block{
		{Orig: -1, Type: "p", Style: "Title", Align: "center", Segs: []Seg{{T: "Project Plan", B: true}}},
		{Orig: -1, Type: "p", Style: "Heading1", Segs: []Seg{{T: "Section 1"}}},
		{Orig: -1, Type: "p", List: true, Level: 1, Segs: []Seg{{T: "Bullet item"}}},
		{Orig: -1, Type: "table", Rows: [][]string{{"Col1", "Col2"}, {"v1", "v2"}}},
	}

	out := filepath.Join(t.TempDir(), "blank_out.docx")
	if err := Save(doc, out); err != nil {
		t.Fatalf("Save blank docx: %v", err)
	}

	zr, err := zip.OpenReader(out)
	if err != nil {
		t.Fatalf("open saved zip: %v", err)
	}
	defer zr.Close()

	for _, entry := range []string{
		"[Content_Types].xml",
		"_rels/.rels",
		"word/_rels/document.xml.rels",
		"word/styles.xml",
		"word/numbering.xml",
		"word/document.xml",
	} {
		if _, err := readZipEntry(&zr.Reader, entry); err != nil {
			t.Fatalf("missing zip entry %s: %v", entry, err)
		}
	}

	ids := styleIds(&zr.Reader)
	for _, wantStyle := range []string{"normal", "title", "heading1", "heading2", "heading3", "subtitle", "quote"} {
		if ids[wantStyle] == "" {
			t.Fatalf("styles.xml missing %q in %v", wantStyle, ids)
		}
	}

	docBytes, err := readZipEntry(&zr.Reader, "word/document.xml")
	if err != nil {
		t.Fatal(err)
	}
	edoc := etree.NewDocument()
	if err := edoc.ReadFromBytes(docBytes); err != nil {
		t.Fatal(err)
	}
	tblPr := edoc.FindElement("//w:tbl/w:tblPr")
	if tblPr == nil || tblPr.FindElement("w:tblW") == nil || tblPr.FindElement("w:tblBorders/w:top") == nil {
		t.Fatalf("newTable missing tblPr/tblW/tblBorders")
	}
	if top := tblPr.FindElement("w:tblBorders/w:top"); top.SelectAttrValue("w:val", "") != "single" ||
		top.SelectAttrValue("w:sz", "") != "4" ||
		top.SelectAttrValue("w:color", "") != "D0D7DE" {
		t.Fatalf("unexpected border attrs: %+v", top.Attr)
	}

	reloaded, err := Load(out)
	if err != nil {
		t.Fatalf("reload blank docx: %v", err)
	}
	if len(reloaded.Blocks) != 4 {
		t.Fatalf("reloaded blocks=%d, want 4", len(reloaded.Blocks))
	}
	if reloaded.Blocks[0].Style != "Title" || reloaded.Blocks[0].Align != "center" ||
		!reflect.DeepEqual(reloaded.Blocks[0].Segs, []Seg{{T: "Project Plan", B: true}}) {
		t.Fatalf("block0=%+v", reloaded.Blocks[0])
	}
	if !strings.EqualFold(reloaded.Blocks[1].Style, "heading 1") && reloaded.Blocks[1].Style != "Heading1" {
		t.Fatalf("block1 style=%q", reloaded.Blocks[1].Style)
	}
	if !reloaded.Blocks[2].List || reloaded.Blocks[2].Level != 1 || blockText(reloaded.Blocks[2]) != "Bullet item" {
		t.Fatalf("block2=%+v", reloaded.Blocks[2])
	}
	wantRows := [][]string{{"Col1", "Col2"}, {"v1", "v2"}}
	if reloaded.Blocks[3].Type != "table" || !reflect.DeepEqual(reloaded.Blocks[3].Rows, wantRows) {
		t.Fatalf("block3=%+v", reloaded.Blocks[3])
	}
}

func TestDOCXRichSegsAndStylesRoundtrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rich_styles.docx")
	fp, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(fp)
	files := map[string]string{
		"[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
</Types>`,
		"_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
		"word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
</Relationships>`,
		"word/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="1"><w:name w:val="标题 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="2"><w:name w:val="标题 2"/></w:style>
</w:styles>`,
		"word/numbering.xml": blankNumberingXML,
		"word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
  <w:p>
    <w:pPr><w:pStyle w:val="1"/><w:jc w:val="center"/></w:pPr>
    <w:r><w:rPr><w:rFonts w:ascii="Georgia"/><w:b/></w:rPr><w:t>Old Heading</w:t></w:r>
  </w:p>
  <w:p>
    <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr>
    <w:r><w:t>Old Bullet</w:t></w:r>
  </w:p>
  <w:p><w:r><w:t>Plain</w:t></w:r></w:p>
  <w:tbl>
    <w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>
    <w:tr>
      <w:tc><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>b</w:t></w:r></w:p></w:tc>
    </w:tr>
    <w:tr>
      <w:tc><w:p><w:r><w:t>c</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>d</w:t></w:r></w:p></w:tc>
    </w:tr>
  </w:tbl>
  <w:sectPr/>
</w:body>
</w:document>`,
	}
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := fp.Close(); err != nil {
		t.Fatal(err)
	}

	doc, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if doc.Blocks[0].Style != "标题 1" || doc.Blocks[0].Align != "center" || !doc.Blocks[0].Segs[0].B {
		t.Fatalf("initial block0=%+v", doc.Blocks[0])
	}
	if !doc.Blocks[1].List || doc.Blocks[1].Level != 0 {
		t.Fatalf("initial block1=%+v", doc.Blocks[1])
	}

	// Edit: Heading1 -> Normal, clear Align, toggle List on/off, rich B/I/U Segs with \n,
	// resolve "Heading1" -> styleId "1", justify -> both, insert "标题 2", grow table 2x2 -> 3x3.
	edited := &Doc{
		Kind: KindDOCX,
		Name: doc.Name,
		Path: path,
		Blocks: []Block{
			{
				Orig:  0,
				Type:  "p",
				Style: "Normal",
				Align: "",
				List:  true,
				Level: 2,
				Segs: []Seg{
					{T: "plain"},
					{T: "bold", B: true},
					{T: "biu\nline2", B: true, I: true, U: true},
				},
			},
			{
				Orig:  1,
				Type:  "p",
				Style: "Heading1",
				Align: "justify",
				List:  false,
				Segs:  []Seg{{T: "Now Heading", I: true, U: true}},
			},
			{
				Orig:  2,
				Type:  "p",
				Align: "right",
				List:  true,
				Level: 1,
				Segs:  []Seg{{T: "Right List"}},
			},
			{
				Orig:  -1,
				Type:  "p",
				Style: "标题 2",
				Segs:  []Seg{{T: "Inserted H2"}},
			},
			{
				Orig: 3,
				Type: "table",
				Rows: [][]string{
					{"a1", "b1", "x1"},
					{"c1", "d1\nd2", "x2"},
					{"r3a", "r3b", "r3c"},
				},
			},
		},
	}
	if err := Save(edited, path); err != nil {
		t.Fatalf("Save edited: %v", err)
	}

	doc2, err := Load(path)
	if err != nil {
		t.Fatalf("Load after grow: %v", err)
	}
	if len(doc2.Blocks) != 5 {
		t.Fatalf("blocks=%d want 5", len(doc2.Blocks))
	}
	b0 := doc2.Blocks[0]
	wantSegs0 := []Seg{
		{T: "plain"},
		{T: "bold", B: true},
		{T: "biu\nline2", B: true, I: true, U: true},
	}
	if b0.Style != "" || b0.Align != "" || !b0.List || b0.Level != 2 || !reflect.DeepEqual(b0.Segs, wantSegs0) {
		t.Fatalf("b0=%+v", b0)
	}
	b1 := doc2.Blocks[1]
	if b1.Style != "标题 1" || b1.Align != "both" || b1.List ||
		!reflect.DeepEqual(b1.Segs, []Seg{{T: "Now Heading", I: true, U: true}}) {
		t.Fatalf("b1=%+v", b1)
	}
	b2 := doc2.Blocks[2]
	if !b2.List || b2.Level != 1 || b2.Align != "right" || blockText(b2) != "Right List" {
		t.Fatalf("b2=%+v", b2)
	}
	b3 := doc2.Blocks[3]
	if b3.Style != "标题 2" || blockText(b3) != "Inserted H2" {
		t.Fatalf("b3=%+v", b3)
	}
	wantTable := [][]string{
		{"a1", "b1", "x1"},
		{"c1", "d1\nd2", "x2"},
		{"r3a", "r3b", "r3c"},
	}
	if !reflect.DeepEqual(doc2.Blocks[4].Rows, wantTable) {
		t.Fatalf("table after grow=%+v", doc2.Blocks[4].Rows)
	}

	// Verify base rPr (Georgia font) was preserved on block 0's plain run.
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	rawDoc, err := readZipEntry(&zr.Reader, "word/document.xml")
	zr.Close()
	if err != nil {
		t.Fatal(err)
	}
	edoc := etree.NewDocument()
	if err := edoc.ReadFromBytes(rawDoc); err != nil {
		t.Fatal(err)
	}
	ps := edoc.FindElements("//w:body/w:p")
	if len(ps) < 1 {
		t.Fatal("missing paragraphs")
	}
	rFonts := ps[0].FindElement("w:r/w:rPr/w:rFonts")
	if rFonts == nil || rFonts.SelectAttrValue("w:ascii", "") != "Georgia" {
		t.Fatalf("base rFonts lost on block 0")
	}
	// Verify block 1 preserved existing numPr when toggled off? No, it should be removed.
	if ps[1].FindElement("w:pPr/w:numPr") != nil {
		t.Fatalf("block 1 numPr not removed")
	}

	// Also verify existing numId="5" preservation when keeping List=true and changing Level,
	// plus shrinking table rows & columns (3x3 -> 1x2).
	doc2.Blocks[2].Level = 0
	doc2.Blocks[4].Rows = [][]string{{"only1", "only2"}}
	if err := Save(doc2, path); err != nil {
		t.Fatalf("Save shrink: %v", err)
	}
	doc3, err := Load(path)
	if err != nil {
		t.Fatalf("Load after shrink: %v", err)
	}
	if !reflect.DeepEqual(doc3.Blocks[4].Rows, [][]string{{"only1", "only2"}}) {
		t.Fatalf("table after shrink=%+v", doc3.Blocks[4].Rows)
	}

	zr2, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	rawDoc2, err := readZipEntry(&zr2.Reader, "word/document.xml")
	zr2.Close()
	if err != nil {
		t.Fatal(err)
	}
	edoc2 := etree.NewDocument()
	if err := edoc2.ReadFromBytes(rawDoc2); err != nil {
		t.Fatal(err)
	}
	gridCols := edoc2.FindElements("//w:tbl/w:tblGrid/w:gridCol")
	if len(gridCols) != 2 {
		t.Fatalf("tblGrid cols=%d, want 2", len(gridCols))
	}
}

func TestXLSXNewFormattingAndFreezeRoundtrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "fmt_freeze.xlsx")
	f := excelize.NewFile()
	f.SetCellValue("Sheet1", "A1", 10)
	f.SetCellValue("Sheet1", "A2", 20)
	if err := f.SaveAs(path); err != nil {
		t.Fatal(err)
	}
	f.Close()

	doc, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	doc.Sheets[0].FreezeRow = 2
	doc.Sheets[0].FreezeCol = 1
	doc.Sheets[0].Cells = [][]Cell{
		{
			{V: "100", S: &CellStyle{Strike: true, VAlign: "top", Border: "tblr", NumFmt: "#,##0.00"}},
			{V: "¥1,234.50", S: &CellStyle{NumFmt: "¥#,##0.00"}},
		},
		{
			{V: "25%", S: &CellStyle{VAlign: "middle", Border: "b", NumFmt: "0.0%"}},
			{V: "clear-me", S: &CellStyle{Border: "tblr", NumFmt: "#,##0"}},
		},
		{
			{V: "=SUM(A1:A2)", S: &CellStyle{Bold: true, VAlign: "bottom", Border: "B", NumFmt: "#,##0.00"}},
			{},
		},
	}
	if err := Save(doc, path); err != nil {
		t.Fatal(err)
	}

	g, err := excelize.OpenFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if fm, _ := g.GetCellFormula("Sheet1", "A3"); fm != "SUM(A1:A2)" {
		t.Fatalf("A3 formula=%q, want SUM(A1:A2)", fm)
	}
	if raw, _ := g.GetCellValue("Sheet1", "B1", excelize.Options{RawCellValue: true}); raw != "1234.5" {
		t.Fatalf("B1 raw=%q, want 1234.5", raw)
	}
	if ct, _ := g.GetCellType("Sheet1", "B1"); ct != excelize.CellTypeUnset && ct != excelize.CellTypeNumber {
		t.Fatalf("B1 type=%v, want numeric (unset/number)", ct)
	}
	if calc, err := g.CalcCellValue("Sheet1", "A3"); err != nil || calc != "100.25" {
		t.Fatalf("A3 calc=%q err=%v, want 100.25", calc, err)
	}
	if raw, _ := g.GetCellValue("Sheet1", "A2", excelize.Options{RawCellValue: true}); raw != "0.25" {
		t.Fatalf("A2 raw=%q, want 0.25", raw)
	}
	panes, err := g.GetPanes("Sheet1")
	if err != nil || !panes.Freeze || panes.YSplit != 2 || panes.XSplit != 1 || panes.TopLeftCell != "B3" || panes.ActivePane != "bottomRight" {
		t.Fatalf("panes=%+v err=%v", panes, err)
	}
	g.Close()

	doc2, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	sh := &doc2.Sheets[0]
	if sh.FreezeRow != 2 || sh.FreezeCol != 1 {
		t.Fatalf("reloaded freeze=%d,%d", sh.FreezeRow, sh.FreezeCol)
	}
	sA1 := sh.Cells[0][0].S
	if sA1 == nil || !sA1.Strike || sA1.VAlign != "top" || sA1.Border != "tblr" || sA1.NumFmt != "#,##0.00" {
		t.Fatalf("A1 style=%+v", sA1)
	}
	sA2 := sh.Cells[1][0].S
	if sA2 == nil || sA2.VAlign != "middle" || sA2.Border != "b" || sA2.NumFmt != "0.0%" || sh.Cells[1][0].V != "25.0%" {
		t.Fatalf("A2 cell=%+v style=%+v", sh.Cells[1][0], sA2)
	}
	sA3 := sh.Cells[2][0].S
	if sA3 == nil || !sA3.Bold || sA3.VAlign != "bottom" || sA3.Border != "B" || sA3.NumFmt != "#,##0.00" {
		t.Fatalf("A3 style=%+v", sA3)
	}
	if sB1 := sh.Cells[0][1].S; sB1 == nil || sB1.NumFmt != "¥#,##0.00" {
		t.Fatalf("B1 style=%+v", sB1)
	}

	// Clear Border ("none"), NumFmt ("General"), keep formula via "=SUM(A1:A2)", and ClearFreeze.
	sh.Cells[1][1].S = &CellStyle{Border: "none", NumFmt: "General"}
	sh.Cells[2][0].V = "=SUM(A1:A2)"
	sh.FreezeRow = 0
	sh.FreezeCol = 0
	sh.ClearFreeze = true
	if err := Save(doc2, path); err != nil {
		t.Fatal(err)
	}

	g2, err := excelize.OpenFile(path)
	if err != nil {
		t.Fatal(err)
	}
	defer g2.Close()
	if fm, _ := g2.GetCellFormula("Sheet1", "A3"); fm != "SUM(A1:A2)" {
		t.Fatalf("A3 formula after resave=%q", fm)
	}
	panes2, err := g2.GetPanes("Sheet1")
	if err != nil || panes2.Freeze {
		t.Fatalf("panes after clear=%+v err=%v", panes2, err)
	}
	b2Idx, _ := g2.GetCellStyle("Sheet1", "B2")
	b2St, _ := g2.GetStyle(b2Idx)
	if b2St != nil && (len(b2St.Border) != 0 || b2St.NumFmt != 0 || b2St.CustomNumFmt != nil) {
		t.Fatalf("B2 not cleared: %+v", b2St)
	}

	doc3, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if doc3.Sheets[0].FreezeRow != 0 || doc3.Sheets[0].FreezeCol != 0 {
		t.Fatalf("reloaded freeze after clear=%d,%d", doc3.Sheets[0].FreezeRow, doc3.Sheets[0].FreezeCol)
	}
	if doc3.Sheets[0].Cells[1][1].S != nil {
		t.Fatalf("B2 style after clear=%+v, want nil", doc3.Sheets[0].Cells[1][1].S)
	}
}

func TestDOCXRichEditingRoundtrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rich_editing.docx")
	fp, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(fp)
	// Existing numbering.xml only defines bullet numId="1" (lacks numId="2").
	onlyBulletNumbering := `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>`
	files := map[string]string{
		"[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
</Types>`,
		"_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
		"word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
</Relationships>`,
		"word/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>`,
		"word/numbering.xml": onlyBulletNumbering,
		"word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
  <w:p>
    <w:pPr><w:spacing w:before="120" w:line="276" w:lineRule="auto"/></w:pPr>
    <w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Highlighted</w:t></w:r>
  </w:p>
  <w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr></w:pPr></w:p>
  <w:sectPr/>
</w:body>
</w:document>`,
	}
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := fp.Close(); err != nil {
		t.Fatal(err)
	}

	doc, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(doc.Blocks) != 2 {
		t.Fatalf("blocks=%d, want 2", len(doc.Blocks))
	}
	if doc.Blocks[0].LineHeight != 1.15 || doc.Blocks[0].Segs[0].Bg != "#ffff00" {
		t.Fatalf("initial block0=%+v", doc.Blocks[0])
	}
	if !doc.Blocks[1].Hr {
		t.Fatalf("initial block1=%+v, want Hr=true", doc.Blocks[1])
	}

	// Save rich Segs, ordered list (triggering numId="2" injection), indented paragraph, lineHeight, and HR.
	doc.Blocks = []Block{
		{
			Orig:       0,
			Type:       "p",
			Level:      2,
			LineHeight: 1.5,
			Segs: []Seg{
				{T: "Styled", S: true, Sz: 10.5, C: "#e11d48", Bg: "#fef08a"},
			},
		},
		{
			Orig:     -1,
			Type:     "p",
			List:     true,
			ListType: "ordered",
			Level:    1,
			Segs:     []Seg{{T: "Ordered item"}},
		},
		{
			Orig: 1,
			Type: "p",
			Hr:   true,
		},
		{
			Orig: -1,
			Type: "p",
			Hr:   true,
		},
	}
	if err := Save(doc, path); err != nil {
		t.Fatalf("Save rich editing: %v", err)
	}

	doc2, err := Load(path)
	if err != nil {
		t.Fatalf("Load after rich editing: %v", err)
	}
	if len(doc2.Blocks) != 4 {
		t.Fatalf("blocks=%d want 4", len(doc2.Blocks))
	}
	b0 := doc2.Blocks[0]
	wantSeg0 := Seg{T: "Styled", S: true, Sz: 10.5, C: "#e11d48", Bg: "#fef08a"}
	if b0.Level != 2 || b0.LineHeight != 1.5 || b0.List || !reflect.DeepEqual(b0.Segs, []Seg{wantSeg0}) {
		t.Fatalf("b0=%+v", b0)
	}
	b1 := doc2.Blocks[1]
	if !b1.List || b1.ListType != "ordered" || b1.Level != 1 || blockText(b1) != "Ordered item" {
		t.Fatalf("b1=%+v", b1)
	}
	if !doc2.Blocks[2].Hr || !doc2.Blocks[3].Hr {
		t.Fatalf("hr blocks=%+v %+v", doc2.Blocks[2], doc2.Blocks[3])
	}

	// Verify XML details: w:ind w:left="1440", w:spacing w:before="120" preserved, w:sz w:val="21", w:numId w:val="2".
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	rawDoc, err := readZipEntry(&zr.Reader, "word/document.xml")
	rawNum, err2 := readZipEntry(&zr.Reader, "word/numbering.xml")
	zr.Close()
	if err != nil || err2 != nil {
		t.Fatalf("read zip entries: %v / %v", err, err2)
	}
	edoc := etree.NewDocument()
	if err := edoc.ReadFromBytes(rawDoc); err != nil {
		t.Fatal(err)
	}
	ps := edoc.FindElements("//w:body/w:p")
	if len(ps) != 4 {
		t.Fatalf("p count=%d", len(ps))
	}
	if ind := ps[0].FindElement("w:pPr/w:ind"); ind == nil || ind.SelectAttrValue("w:left", "") != "1440" {
		t.Fatalf("b0 w:ind=%v", ind)
	}
	if sp := ps[0].FindElement("w:pPr/w:spacing"); sp == nil || sp.SelectAttrValue("w:before", "") != "120" || sp.SelectAttrValue("w:line", "") != "360" {
		t.Fatalf("b0 w:spacing=%v", sp)
	}
	if sz := ps[0].FindElement("w:r/w:rPr/w:sz"); sz == nil || sz.SelectAttrValue("w:val", "") != "21" {
		t.Fatalf("b0 w:sz=%v", sz)
	}
	if nid := ps[1].FindElement("w:pPr/w:numPr/w:numId"); nid == nil || nid.SelectAttrValue("w:val", "") != "2" {
		t.Fatalf("b1 w:numId=%v", nid)
	}
	if len(ps[3].FindElements(".//w:r")) != 0 {
		t.Fatalf("HR paragraph should have no runs")
	}

	ndoc := etree.NewDocument()
	if err := ndoc.ReadFromBytes(rawNum); err != nil {
		t.Fatal(err)
	}
	hasNum2 := false
	for _, n := range ndoc.FindElements("//w:num") {
		if n.SelectAttrValue("w:numId", "") == "2" {
			hasNum2 = true
		}
	}
	if !hasNum2 {
		t.Fatalf("word/numbering.xml missing numId=2")
	}

	// Now clear indent, lineHeight (preserving w:before="120"), and convert HR block[2] back to text.
	doc2.Blocks[0].Level = 0
	doc2.Blocks[0].LineHeight = 0
	doc2.Blocks[2] = Block{Orig: 2, Type: "p", Hr: false, Segs: []Seg{{T: "No longer HR"}}}
	if err := Save(doc2, path); err != nil {
		t.Fatal(err)
	}
	doc3, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if doc3.Blocks[0].Level != 0 || doc3.Blocks[0].LineHeight != 0 {
		t.Fatalf("b0 after clear=%+v", doc3.Blocks[0])
	}
	if doc3.Blocks[2].Hr || blockText(doc3.Blocks[2]) != "No longer HR" {
		t.Fatalf("b2 after clear HR=%+v", doc3.Blocks[2])
	}

	zr2, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	rawDoc2, _ := readZipEntry(&zr2.Reader, "word/document.xml")
	zr2.Close()
	edoc2 := etree.NewDocument()
	if err := edoc2.ReadFromBytes(rawDoc2); err != nil {
		t.Fatal(err)
	}
	ps2 := edoc2.FindElements("//w:body/w:p")
	if sp := ps2[0].FindElement("w:pPr/w:spacing"); sp == nil || sp.SelectAttrValue("w:before", "") != "120" || sp.SelectAttrValue("w:line", "") != "" {
		t.Fatalf("b0 spacing after clear=%v", sp)
	}
	if ps2[0].FindElement("w:pPr/w:ind") != nil {
		t.Fatalf("b0 ind not removed after clear")
	}

	// Also verify adding ordered list to a minimal docx that completely lacks word/numbering.xml.
	minPath := filepath.Join(t.TempDir(), "no_numbering.docx")
	writeDocx(t, minPath)
	minDoc, err := Load(minPath)
	if err != nil {
		t.Fatal(err)
	}
	minDoc.Blocks = append(minDoc.Blocks, Block{Orig: -1, Type: "p", List: true, ListType: "ordered", Segs: []Seg{{T: "First ordered"}}})
	if err := Save(minDoc, minPath); err != nil {
		t.Fatalf("Save minimal docx with ordered list: %v", err)
	}
	minDoc2, err := Load(minPath)
	if err != nil {
		t.Fatal(err)
	}
	last := minDoc2.Blocks[len(minDoc2.Blocks)-1]
	if !last.List || last.ListType != "ordered" || blockText(last) != "First ordered" {
		t.Fatalf("minimal docx ordered list=%+v", last)
	}
}

func TestMDRoundtrip(t *testing.T) {
	blank := BlankMD()
	if blank.Kind != KindMD || blank.Name != "未命名.md" || blank.Path != "" || blank.Markdown != "" {
		t.Fatalf("unexpected blank md: %+v", blank)
	}
	if err := Save(blank, ""); err == nil {
		t.Fatalf("expected error saving blank md without path")
	}

	dir := t.TempDir()

	// Save BlankMD to a new .md path and reload.
	blankOut := filepath.Join(dir, "blank.md")
	blank.Markdown = "# Blank\n\nHello markdown"
	if err := Save(blank, blankOut); err != nil {
		t.Fatalf("Save blank md: %v", err)
	}
	reloadedBlank, err := Load(blankOut)
	if err != nil {
		t.Fatalf("Load saved blank md: %v", err)
	}
	if reloadedBlank.Kind != KindMD || reloadedBlank.Name != "blank.md" || reloadedBlank.Path != blankOut || reloadedBlank.Markdown != blank.Markdown {
		t.Fatalf("reloaded blank md mismatch: %+v", reloadedBlank)
	}

	// Load .md with UTF-8 BOM + CRLF + lone CR normalization, and preserve permissions on Save.
	mdPath := filepath.Join(dir, "notes.md")
	rawMD := []byte("\xEF\xBB\xBF# 标题\r\nline1\rline2\nline3\r\n")
	if err := os.WriteFile(mdPath, rawMD, 0o750); err != nil {
		t.Fatal(err)
	}
	doc, err := Load(mdPath)
	if err != nil {
		t.Fatalf("Load .md: %v", err)
	}
	wantText := "# 标题\nline1\nline2\nline3\n"
	if doc.Kind != KindMD || doc.Name != "notes.md" || doc.Path != mdPath || doc.Markdown != wantText {
		t.Fatalf("loaded .md mismatch: %+v", doc)
	}

	doc.Markdown = "# 更新\nbody\n"
	if err := Save(doc, ""); err != nil {
		t.Fatalf("Save .md: %v", err)
	}
	info, err := os.Stat(mdPath)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o750 {
		t.Fatalf("permissions = %o, want 0750", info.Mode().Perm())
	}
	savedRaw, err := os.ReadFile(mdPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(savedRaw) != "# 更新\nbody\n" {
		t.Fatalf("saved .md content = %q", string(savedRaw))
	}

	// Verify no leftover temp files in dir.
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".pagey-md-") {
			t.Fatalf("leftover temp file %q", e.Name())
		}
	}

	// Load .markdown extension via Load and LoadBytes.
	markdownPath := filepath.Join(dir, "readme.MARKDOWN")
	if err := os.WriteFile(markdownPath, []byte("\xEF\xBB\xBFalpha\r\nbeta\rgamma"), 0o644); err != nil {
		t.Fatal(err)
	}
	docMarkdown, err := Load(markdownPath)
	if err != nil {
		t.Fatalf("Load .markdown: %v", err)
	}
	if docMarkdown.Kind != KindMD || docMarkdown.Name != "readme.MARKDOWN" || docMarkdown.Path != markdownPath || docMarkdown.Markdown != "alpha\nbeta\ngamma" {
		t.Fatalf("loaded .markdown mismatch: %+v", docMarkdown)
	}

	bytesDoc, err := LoadBytes("dropped.md", []byte("\xEF\xBB\xBFone\r\ntwo\rthree"))
	if err != nil {
		t.Fatalf("LoadBytes .md: %v", err)
	}
	if bytesDoc.Kind != KindMD || bytesDoc.Name != "dropped.md" || bytesDoc.Path != "" || bytesDoc.Markdown != "one\ntwo\nthree" {
		t.Fatalf("LoadBytes .md mismatch: %+v", bytesDoc)
	}

	bytesMarkdownDoc, err := LoadBytes("dropped.markdown", []byte("plain\r\ntext"))
	if err != nil {
		t.Fatalf("LoadBytes .markdown: %v", err)
	}
	if bytesMarkdownDoc.Kind != KindMD || bytesMarkdownDoc.Name != "dropped.markdown" || bytesMarkdownDoc.Path != "" || bytesMarkdownDoc.Markdown != "plain\ntext" {
		t.Fatalf("LoadBytes .markdown mismatch: %+v", bytesMarkdownDoc)
	}

	lfDoc, err := LoadBytes("lf.md", []byte("no\ncarriage\nreturns"))
	if err != nil {
		t.Fatalf("LoadBytes lf.md: %v", err)
	}
	if lfDoc.Markdown != "no\ncarriage\nreturns" {
		t.Fatalf("lf.md mismatch: %q", lfDoc.Markdown)
	}

	// Oversized .md file (> 100 MB) is rejected before reading.
	tooBigPath := filepath.Join(dir, "huge.md")
	if err := os.WriteFile(tooBigPath, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(tooBigPath, maxMDBytes+1); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(tooBigPath); err == nil {
		t.Fatalf("expected error loading > 100 MB .md file")
	}
}

func TestXLSXMergePropagationClearAndColWidthBatching(t *testing.T) {
	path := filepath.Join(t.TempDir(), "merge_clear_widths.xlsx")
	f := excelize.NewFile()
	f.SetCellValue("Sheet1", "A1", "keep")
	f.SetCellValue("Sheet1", "B1", "clear-me")
	f.SetCellValue("Sheet1", "C1", "merged-val")
	f.SetCellValue("Sheet1", "D3", 10)
	if err := f.SetCellFormula("Sheet1", "E1", "10+20"); err != nil {
		t.Fatal(err)
	}
	if err := f.MergeCell("Sheet1", "C1", "D2"); err != nil {
		t.Fatal(err)
	}
	// Simulate Excel's trailing <col min="1" max="16384" .../> column range.
	if err := f.SetColWidth("Sheet1", "A", "XFD", 12); err != nil {
		t.Fatal(err)
	}
	if err := f.SaveAs(path); err != nil {
		t.Fatal(err)
	}
	f.Close()

	doc, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	sh := &doc.Sheets[0]
	// Verify merge propagation into covered cells.
	for _, rc := range [][2]int{{0, 2}, {0, 3}, {1, 2}, {1, 3}} {
		if got := sh.Cells[rc[0]][rc[1]].V; got != "merged-val" {
			t.Fatalf("cell[%d][%d]=%q, want merged-val", rc[0], rc[1], got)
		}
	}

	// Clear B1, apply uniform horizontal style run across A1:C1, batch A:D widths,
	// and keep E at 89px (12 chars) unchanged.
	sh.Cells[0][1].V = ""
	runStyle := &CellStyle{Bold: true, Bg: "#00ff00"}
	sh.Cells[0][0].S = runStyle
	sh.Cells[0][1].S = runStyle
	sh.Cells[0][2].S = runStyle
	sh.ColWidths = []int{100, 100, 100, 100, 89}

	if err := Save(doc, path); err != nil {
		t.Fatalf("Save: %v", err)
	}

	g, err := excelize.OpenFile(path)
	if err != nil {
		t.Fatal(err)
	}
	defer g.Close()

	if v, _ := g.GetCellValue("Sheet1", "A1"); v != "keep" {
		t.Fatalf("A1=%q, want keep", v)
	}
	if v, _ := g.GetCellValue("Sheet1", "B1"); v != "" {
		t.Fatalf("B1=%q, want empty", v)
	}
	if fm, _ := g.GetCellFormula("Sheet1", "E1"); fm != "10+20" {
		t.Fatalf("E1 formula=%q, want 10+20", fm)
	}
	for _, cell := range []string{"A1", "B1", "C1"} {
		idx, err := g.GetCellStyle("Sheet1", cell)
		if err != nil {
			t.Fatal(err)
		}
		st, err := g.GetStyle(idx)
		if err != nil || st == nil || st.Font == nil || !st.Font.Bold || len(st.Fill.Color) == 0 || hex6(st.Fill.Color[0]) != "00ff00" {
			t.Fatalf("%s style unexpected: %+v err=%v", cell, st, err)
		}
	}
	wantW := float64(100-5) / 7
	for _, col := range []string{"A", "B", "C", "D"} {
		w, err := g.GetColWidth("Sheet1", col)
		if err != nil || math.Abs(w-wantW) > 0.01 {
			t.Fatalf("col %s width=%v, want %v (err=%v)", col, w, wantW, err)
		}
	}
	wE, err := g.GetColWidth("Sheet1", "E")
	if err != nil || math.Abs(wE-12) > 0.01 {
		t.Fatalf("col E width=%v, want 12 (err=%v)", wE, err)
	}

	// Verify cleared B1 did not emit t="s" in sheet1.xml.
	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	sheetXML, err := readZipEntry(&zr.Reader, "xl/worksheets/sheet1.xml")
	if err != nil {
		t.Fatal(err)
	}
	sdoc := etree.NewDocument()
	if err := sdoc.ReadFromBytes(sheetXML); err != nil {
		t.Fatal(err)
	}
	for _, cEl := range sdoc.FindElements("//c") {
		if cEl.SelectAttrValue("r", "") == "B1" {
			if tAttr := cEl.SelectAttrValue("t", ""); tAttr == "s" {
				t.Fatalf("cleared cell B1 unexpectedly has t=\"s\" in sheet1.xml")
			}
		}
	}
}

func TestDOCXSavePreservesMediaAndAtomicTempCleanup(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "media_preserve.docx")
	mediaBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0x00, 0x01, 0xff, 0xfe, 0x7f, 0x80}

	fp, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(fp)
	textFiles := map[string]string{
		"[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
		"_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
		"word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
		"word/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>`,
		"word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
  <w:p><w:r><w:t>Intro</w:t></w:r></w:p>
  <w:sectPr/>
</w:body>
</w:document>`,
	}
	for name, content := range textFiles {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	mw, err := zw.CreateHeader(&zip.FileHeader{Name: "word/media/test.png", Method: zip.Store})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := mw.Write(mediaBytes); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := fp.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o640); err != nil {
		t.Fatal(err)
	}

	doc, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	doc.Blocks[0] = Block{Orig: 0, Type: "p", Segs: []Seg{{T: "Updated", B: true}, {T: " text"}}}
	doc.Blocks = append(doc.Blocks, Block{Orig: -1, Type: "p", List: true, ListType: "ordered", Segs: []Seg{{T: "Item 1"}}})
	if err := Save(doc, path); err != nil {
		t.Fatalf("Save: %v", err)
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o640 {
		t.Fatalf("permissions=%o, want 0640", info.Mode().Perm())
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".pagey-docx-") {
			t.Fatalf("leftover temp file %q", e.Name())
		}
	}

	zr, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	gotMedia, err := readZipEntry(&zr.Reader, "word/media/test.png")
	zr.Close()
	if err != nil {
		t.Fatalf("missing word/media/test.png: %v", err)
	}
	if !bytes.Equal(gotMedia, mediaBytes) {
		t.Fatalf("media bytes corrupted: got %x want %x", gotMedia, mediaBytes)
	}

	reloaded, err := Load(path)
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if len(reloaded.Blocks) != 2 || blockText(reloaded.Blocks[0]) != "Updated text" || !reloaded.Blocks[1].List || reloaded.Blocks[1].ListType != "ordered" {
		t.Fatalf("reloaded=%+v", reloaded.Blocks)
	}
}

func TestImportedBytesCleanupAndCSVJagged(t *testing.T) {
	// Ensure CSV and MD never pollute imported.m.
	deleteImported("drop-test.csv")
	deleteImported("drop-test.md")
	if _, err := LoadBytes("drop-test.csv", []byte("a,b\n1\n")); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadBytes("drop-test.md", []byte("hello\n")); err != nil {
		t.Fatal(err)
	}
	if _, ok := lookupImported("drop-test.csv"); ok {
		t.Fatalf("CSV unexpectedly recorded in imported")
	}
	if _, ok := lookupImported("drop-test.md"); ok {
		t.Fatalf("MD unexpectedly recorded in imported")
	}

	// Ensure XLSX LoadBytes records then Save deletes imported entry.
	f := excelize.NewFile()
	f.SetCellValue("Sheet1", "A1", "imported")
	var buf bytes.Buffer
	if err := f.Write(&buf); err != nil {
		t.Fatal(err)
	}
	f.Close()

	xdoc, err := LoadBytes("imported_cleanup.xlsx", buf.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := lookupImported(xdoc.Name); !ok {
		t.Fatalf("XLSX not recorded in imported")
	}
	outX := filepath.Join(t.TempDir(), "saved_import.xlsx")
	if err := Save(xdoc, outX); err != nil {
		t.Fatal(err)
	}
	if _, ok := lookupImported(xdoc.Name); ok {
		t.Fatalf("XLSX imported entry not deleted after Save")
	}

	// Jagged CSV rows normalize to maxCols and roundtrip cleanly.
	csvDoc, err := loadCSV(strings.NewReader("a,b,c\n1\nx,y\n"), "jagged.csv", "")
	if err != nil {
		t.Fatal(err)
	}
	cells := csvDoc.Sheets[0].Cells
	if len(cells) != 3 || len(cells[0]) != 3 || len(cells[1]) != 3 || len(cells[2]) != 3 {
		t.Fatalf("jagged CSV not normalized: %+v", cells)
	}
	if cells[1][0].V != "1" || cells[1][1].V != "" || cells[1][2].V != "" {
		t.Fatalf("row1=%+v", cells[1])
	}
	outCSV := filepath.Join(t.TempDir(), "jagged_out.csv")
	if err := Save(csvDoc, outCSV); err != nil {
		t.Fatal(err)
	}
	reloadedCSV, err := Load(outCSV)
	if err != nil {
		t.Fatal(err)
	}
	if len(reloadedCSV.Sheets[0].Cells) != 3 || reloadedCSV.Sheets[0].Cells[2][1].V != "y" {
		t.Fatalf("reloaded CSV=%+v", reloadedCSV.Sheets[0].Cells)
	}
}

func TestKindForExt(t *testing.T) {
	cases := []struct {
		in     string
		want   string
		wantOK bool
	}{
		// Supported filenames (lowercase & uppercase)
		{"report.xlsx", KindXLSX, true},
		{"REPORT.XLSX", KindXLSX, true},
		{"/tmp/dir/data.csv", KindCSV, true},
		{"DATA.CSV", KindCSV, true},
		{"memo.docx", KindDOCX, true},
		{"Memo.DocX", KindDOCX, true},
		{"notes.md", KindMD, true},
		{"README.MD", KindMD, true},
		{"guide.markdown", KindMD, true},
		{"GUIDE.MARKDOWN", KindMD, true},
		{"config.yaml", KindText, true},
		{"config.YML", KindText, true},
		{"feed.xml", KindText, true},
		{"data.json", KindText, true},
		{"events.jsonl", KindText, true},
		{"stream.ndjson", KindText, true},
		{"query.sql", KindText, true},
		{"readme.txt", KindText, true},
		{"README.TXT", KindText, true},

		// Bare extensions
		{".xlsx", KindXLSX, true},
		{".XLSX", KindXLSX, true},
		{".csv", KindCSV, true},
		{".docx", KindDOCX, true},
		{".md", KindMD, true},
		{".MARKDOWN", KindMD, true},
		{".yaml", KindText, true},
		{".yml", KindText, true},
		{".xml", KindText, true},
		{".json", KindText, true},
		{".jsonl", KindText, true},
		{".ndjson", KindText, true},
		{".sql", KindText, true},
		{".txt", KindText, true},

		// Unsupported
		{"image.png", "", false},
		{".png", "", false},
		{"doc.pdf", "", false},
		{".pdf", "", false},
		{"legacy.xls", "", false},
		{".xls", "", false},
		{"legacy.doc", "", false},
		{".doc", "", false},
		{"", "", false},
		{".", "", false},
		{"noext", "", false},
	}

	for _, tc := range cases {
		got, ok := KindForExt(tc.in)
		if got != tc.want || ok != tc.wantOK {
			t.Errorf("KindForExt(%q) = (%q, %v), want (%q, %v)", tc.in, got, ok, tc.want, tc.wantOK)
		}
	}
}
