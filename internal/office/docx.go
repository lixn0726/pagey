package office

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/beevik/etree"
)

func loadDOCXFile(path, name string) (*Doc, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	return loadDOCX(f, st.Size(), name, path)
}

func loadDOCX(r io.ReaderAt, size int64, name, path string) (*Doc, error) {
	zr, err := zip.NewReader(r, size)
	if err != nil {
		return nil, fmt.Errorf("不是有效的 docx: %w", err)
	}
	data, err := readZipEntry(zr, "word/document.xml")
	if err != nil {
		return nil, err
	}
	edoc := etree.NewDocument()
	if err := edoc.ReadFromBytes(data); err != nil {
		return nil, err
	}
	body := edoc.FindElement("//w:body")
	if body == nil {
		return nil, fmt.Errorf("word/document.xml 缺少 w:body")
	}
	doc := &Doc{Kind: KindDOCX, Name: name, Path: path}
	for _, ch := range body.ChildElements() {
		switch ch.FullTag() {
		case "w:p":
			doc.Blocks = append(doc.Blocks, paraBlock(ch))
		case "w:tbl":
			doc.Blocks = append(doc.Blocks, tableBlock(ch))
		}
	}
	for i := range doc.Blocks {
		doc.Blocks[i].Orig = i
	}
	return doc, nil
}

func readZipEntry(zr *zip.Reader, name string) ([]byte, error) {
	for _, f := range zr.File {
		if f.Name == name {
			rc, err := f.Open()
			if err != nil {
				return nil, err
			}
			defer rc.Close()
			return io.ReadAll(rc)
		}
	}
	return nil, fmt.Errorf("不是有效的 docx: 缺少 %s", name)
}

func paraBlock(p *etree.Element) Block {
	b := Block{Type: "p"}
	if st := p.FindElement("w:pPr/w:pStyle"); st != nil {
		b.Style = st.SelectAttrValue("w:val", "")
	}
	b.List = p.FindElement("w:pPr/w:numPr") != nil
	for _, r := range p.FindElements(".//w:r") {
		b.Segs = append(b.Segs, Seg{
			T: runText(r),
			B: runOn(r, "w:b"),
			I: runOn(r, "w:i"),
			U: runOn(r, "w:u"),
		})
	}
	return b
}

func tableBlock(tbl *etree.Element) Block {
	b := Block{Type: "table"}
	for _, tr := range tbl.FindElements("w:tr") {
		var row []string
		for _, tc := range tr.FindElements("w:tc") {
			var ps []string
			for _, p := range tc.FindElements("w:p") {
				ps = append(ps, paraText(p))
			}
			row = append(row, strings.Join(ps, "\n"))
		}
		b.Rows = append(b.Rows, row)
	}
	return b
}

// runOn reports whether run r's rPr turns property tag (w:b/w:i/w:u) on.
func runOn(r *etree.Element, tag string) bool {
	el := r.FindElement("w:rPr/" + tag)
	if el == nil {
		return false
	}
	switch v := el.SelectAttrValue("w:val", ""); v {
	case "false", "0", "off", "none":
		return false
	}
	return true
}

func runText(r *etree.Element) string {
	s := ""
	for _, ch := range r.ChildElements() {
		switch ch.FullTag() {
		case "w:t":
			s += ch.Text()
		case "w:br", "w:cr":
			s += "\n"
		case "w:tab":
			s += "\t"
		}
	}
	return s
}

func paraText(p *etree.Element) string {
	s := ""
	for _, r := range p.FindElements(".//w:r") {
		s += runText(r)
	}
	return s
}

// setParaText rewrites a w:p to a single run carrying text, keeping w:pPr
// and cloning the first original run's w:rPr.
func setParaText(p *etree.Element, text string) {
	var rpr *etree.Element
	if first := p.FindElement(".//w:r"); first != nil {
		if rp := first.FindElement("w:rPr"); rp != nil {
			rpr = rp.Copy()
		}
	}
	for _, r := range p.FindElements(".//w:r") {
		if par := r.Parent(); par != nil {
			par.RemoveChild(r)
		}
	}
	nr := etree.NewElement("w:r")
	if rpr != nil {
		nr.AddChild(rpr)
	}
	nr.AddChild(newText(text))
	p.AddChild(nr)
}

func newText(s string) *etree.Element {
	t := etree.NewElement("w:t")
	t.CreateAttr("xml:space", "preserve")
	t.SetText(s)
	return t
}

func newPara(text string) *etree.Element {
	p := etree.NewElement("w:p")
	setParaText(p, text)
	return p
}

func newTable(rows [][]string) *etree.Element {
	tbl := etree.NewElement("w:tbl")
	for _, row := range rows {
		tr := tbl.CreateElement("w:tr")
		for _, cell := range row {
			tc := tr.CreateElement("w:tc")
			setParaText(tc.CreateElement("w:p"), cell)
		}
	}
	return tbl
}

func updateTable(tbl *etree.Element, rows [][]string) {
	trs := tbl.FindElements("w:tr")
	for i := 0; i < len(trs) && i < len(rows); i++ {
		tcs := trs[i].FindElements("w:tc")
		for j := 0; j < len(tcs) && j < len(rows[i]); j++ {
			p := tcs[j].FindElement("w:p")
			if p == nil {
				p = tcs[j].CreateElement("w:p")
			}
			setParaText(p, rows[i][j])
		}
	}
}

func saveDOCX(doc *Doc, savePath string) error {
	var src io.ReaderAt
	var size int64
	var f *os.File
	for _, p := range []string{doc.Path, savePath} {
		if fileExists(p) {
			fp, err := os.Open(p)
			if err != nil {
				return err
			}
			st, err := fp.Stat()
			if err != nil {
				fp.Close()
				return err
			}
			f, src, size = fp, fp, st.Size()
			break
		}
	}
	if src == nil {
		imported.Lock()
		b, ok := imported.m[doc.Name]
		imported.Unlock()
		if !ok {
			return fmt.Errorf("找不到原始文件，无法保存")
		}
		src, size = bytes.NewReader(b), int64(len(b))
	}
	if f != nil {
		defer f.Close()
	}
	zr, err := zip.NewReader(src, size)
	if err != nil {
		return fmt.Errorf("不是有效的 docx: %w", err)
	}

	data, err := readZipEntry(zr, "word/document.xml")
	if err != nil {
		return err
	}
	edoc := etree.NewDocument()
	if err := edoc.ReadFromBytes(data); err != nil {
		return err
	}
	body := edoc.FindElement("//w:body")
	if body == nil {
		return fmt.Errorf("word/document.xml 缺少 w:body")
	}

	var originals []*etree.Element
	for _, ch := range body.ChildElements() {
		if t := ch.FullTag(); t == "w:p" || t == "w:tbl" {
			originals = append(originals, ch)
		}
	}
	for _, el := range originals {
		body.RemoveChild(el)
	}
	sectPr := body.FindElement("w:sectPr")
	if sectPr != nil {
		body.RemoveChild(sectPr)
	}

	used := map[int]bool{}
	for _, blk := range doc.Blocks {
		if blk.Orig >= 0 && blk.Orig < len(originals) {
			el := originals[blk.Orig]
			if used[blk.Orig] {
				el = el.Copy()
			}
			used[blk.Orig] = true
			switch el.FullTag() {
			case "w:p":
				setParaText(el, blk.Text)
			case "w:tbl":
				updateTable(el, blk.Rows)
			}
			body.AddChild(el)
		} else if blk.Type == "table" {
			body.AddChild(newTable(blk.Rows))
		} else {
			body.AddChild(newPara(blk.Text))
		}
	}
	if sectPr != nil {
		body.AddChild(sectPr)
	}

	out, err := edoc.WriteToBytes()
	if err != nil {
		return err
	}
	return repackZip(zr, out, savePath)
}

// repackZip copies every entry of zr verbatim except word/document.xml,
// which is replaced by docXML; writes the result to savePath.
func repackZip(zr *zip.Reader, docXML []byte, savePath string) error {
	type entry struct {
		h    zip.FileHeader
		data []byte
	}
	var entries []entry
	for _, ef := range zr.File {
		rc, err := ef.Open()
		if err != nil {
			return err
		}
		b, err := io.ReadAll(rc)
		rc.Close()
		if err != nil {
			return err
		}
		if ef.Name == "word/document.xml" {
			b = docXML
		}
		entries = append(entries, entry{h: ef.FileHeader, data: b})
	}
	fp, err := os.Create(savePath)
	if err != nil {
		return err
	}
	zw := zip.NewWriter(fp)
	for _, e := range entries {
		w, err := zw.CreateHeader(&e.h)
		if err != nil {
			zw.Close()
			fp.Close()
			return err
		}
		if _, err := w.Write(e.data); err != nil {
			zw.Close()
			fp.Close()
			return err
		}
	}
	if err := zw.Close(); err != nil {
		fp.Close()
		return err
	}
	return fp.Close()
}
