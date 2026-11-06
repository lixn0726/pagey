package office

import (
	"archive/zip"
	"os"
	"path/filepath"
	"testing"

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
