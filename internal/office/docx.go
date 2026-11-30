package office

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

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
	edoc, _, err := readZipXML(zr, "word/document.xml")
	if err != nil {
		return nil, err
	}
	var body *etree.Element
	if root := edoc.Root(); root != nil {
		body = root.SelectElement("w:body")
	}
	if body == nil {
		return nil, fmt.Errorf("word/document.xml 缺少 w:body")
	}
	doc := &Doc{Kind: KindDOCX, Name: name, Path: path}
	names := styleNames(zr)
	_, numTypes, _ := parseNumbering(zr)
	for _, ch := range body.ChildElements() {
		if ch.Space != "w" {
			continue
		}
		switch ch.Tag {
		case "p":
			doc.Blocks = append(doc.Blocks, paraBlock(ch, names, numTypes))
		case "tbl":
			doc.Blocks = append(doc.Blocks, tableBlock(ch))
		}
	}
	for i := range doc.Blocks {
		doc.Blocks[i].Orig = i
	}
	return doc, nil
}

func openZipEntry(zr *zip.Reader, name string) (io.ReadCloser, error) {
	for _, f := range zr.File {
		if f.Name == name {
			return f.Open()
		}
	}
	return nil, fmt.Errorf("不是有效的 docx: 缺少 %s", name)
}

func readZipEntry(zr *zip.Reader, name string) ([]byte, error) {
	rc, err := openZipEntry(zr, name)
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
}

func readZipXML(zr *zip.Reader, name string) (*etree.Document, bool, error) {
	rc, err := openZipEntry(zr, name)
	if err != nil {
		return nil, false, err
	}
	defer rc.Close()
	doc := etree.NewDocument()
	if _, err := doc.ReadFrom(rc); err != nil {
		return nil, true, err
	}
	return doc, true, nil
}

func stylesDoc(zr *zip.Reader) *etree.Document {
	sd, _, err := readZipXML(zr, "word/styles.xml")
	if err != nil {
		return nil
	}
	return sd
}

// styleNames maps paragraph style ids to style names from word/styles.xml
// (e.g. Chinese Word uses styleId "1" for style name "标题 1"). Nil when the
// styles part is missing or unparseable.
func styleNames(zr *zip.Reader) map[string]string {
	sd := stylesDoc(zr)
	if sd == nil || sd.Root() == nil {
		return nil
	}
	m := map[string]string{}
	for _, s := range sd.Root().ChildElements() {
		if s.Space != "w" || s.Tag != "style" {
			continue
		}
		id := s.SelectAttrValue("w:styleId", "")
		nm := s.SelectElement("w:name")
		if id == "" || nm == nil {
			continue
		}
		if v := nm.SelectAttrValue("w:val", ""); v != "" {
			m[id] = v
		}
	}
	return m
}

// styleIds maps lowercased style names and styleIds (plus common heading/title
// aliases) to their canonical w:styleId from word/styles.xml. Nil when the
// styles part is missing or unparseable.
func styleIds(zr *zip.Reader) map[string]string {
	sd := stylesDoc(zr)
	if sd == nil || sd.Root() == nil {
		return nil
	}
	m := map[string]string{}
	for _, s := range sd.Root().ChildElements() {
		if s.Space != "w" || s.Tag != "style" {
			continue
		}
		if t := s.SelectAttrValue("w:type", ""); t != "" && t != "paragraph" {
			continue
		}
		id := s.SelectAttrValue("w:styleId", "")
		if id == "" {
			continue
		}
		m[strings.ToLower(id)] = id
		if nm := s.SelectElement("w:name"); nm != nil {
			if v := nm.SelectAttrValue("w:val", ""); v != "" {
				m[strings.ToLower(v)] = id
			}
		}
	}
	setIfAbsent := func(k, v string) {
		if _, ok := m[k]; !ok {
			m[k] = v
		}
	}
	for n := '1'; n <= '6'; n++ {
		d := string(n)
		if id, ok := m["heading "+d]; ok {
			setIfAbsent("heading"+d, id)
		} else if id, ok := m["heading"+d]; ok {
			setIfAbsent("heading "+d, id)
		}
		if id, ok := m["标题 "+d]; ok {
			setIfAbsent("标题"+d, id)
		} else if id, ok := m["标题"+d]; ok {
			setIfAbsent("标题 "+d, id)
		}
		for _, k := range []string{"heading" + d, "heading " + d, "标题 " + d, "标题" + d} {
			if id, ok := m[k]; ok {
				setIfAbsent("heading"+d, id)
				setIfAbsent("heading "+d, id)
				setIfAbsent("标题 "+d, id)
				setIfAbsent("标题"+d, id)
				break
			}
		}
	}
	if id, ok := m["title"]; ok {
		setIfAbsent("标题", id)
	} else if id, ok := m["标题"]; ok {
		setIfAbsent("title", id)
	}
	return m
}

// parseNumbering parses word/numbering.xml once and extracts the w:numId ->
// "ordered"|"bullet" mapping alongside the parsed document.
func parseNumbering(zr *zip.Reader) (*etree.Document, map[string]string, bool) {
	nd, hasEntry, err := readZipXML(zr, "word/numbering.xml")
	if err != nil || nd == nil || nd.Root() == nil {
		return nil, nil, hasEntry
	}
	root := nd.Root()
	absType := map[string]string{}
	for _, ch := range root.ChildElements() {
		if ch.Space != "w" || ch.Tag != "abstractNum" {
			continue
		}
		absID := ch.SelectAttrValue("w:abstractNumId", "")
		if absID == "" {
			continue
		}
		var lvl0 *etree.Element
		for _, lv := range ch.ChildElements() {
			if lv.Space != "w" || lv.Tag != "lvl" {
				continue
			}
			if lv.SelectAttrValue("w:ilvl", "") == "0" {
				lvl0 = lv
				break
			}
			if lvl0 == nil {
				lvl0 = lv
			}
		}
		if lvl0 == nil {
			continue
		}
		if nf := lvl0.SelectElement("w:numFmt"); nf != nil {
			val := nf.SelectAttrValue("w:val", "")
			if val == "bullet" {
				absType[absID] = "bullet"
			} else if val != "" {
				absType[absID] = "ordered"
			}
		}
	}
	m := map[string]string{}
	for _, ch := range root.ChildElements() {
		if ch.Space != "w" || ch.Tag != "num" {
			continue
		}
		numID := ch.SelectAttrValue("w:numId", "")
		absRef := ch.SelectElement("w:abstractNumId")
		if numID == "" || absRef == nil {
			continue
		}
		absID := absRef.SelectAttrValue("w:val", "")
		if t := absType[absID]; t != "" {
			m[numID] = t
		}
	}
	return nd, m, true
}

// numberingTypes parses word/numbering.xml and maps w:numId to "ordered" or
// "bullet" based on the referenced abstractNum's level-0 numFmt.
func numberingTypes(zr *zip.Reader) map[string]string {
	_, m, _ := parseNumbering(zr)
	return m
}

var wordHighlightColors = map[string]string{
	"yellow":      "#ffff00",
	"green":       "#00ff00",
	"cyan":        "#00ffff",
	"magenta":     "#ff00ff",
	"blue":        "#0000ff",
	"red":         "#ff0000",
	"darkblue":    "#000080",
	"darkcyan":    "#008080",
	"darkgreen":   "#008000",
	"darkmagenta": "#800080",
	"darkred":     "#800000",
	"darkyellow":  "#808000",
	"darkgray":    "#808080",
	"lightgray":   "#d3d3d3",
	"black":       "#000000",
	"white":       "#ffffff",
}

func paraBlock(p *etree.Element, names, numTypes map[string]string) Block {
	b := Block{Type: "p"}
	var botEl, spEl, npEl, indEl *etree.Element
	if ppr := p.SelectElement("w:pPr"); ppr != nil {
		for _, ch := range ppr.ChildElements() {
			if ch.Space != "w" {
				continue
			}
			switch ch.Tag {
			case "pStyle":
				b.Style = ch.SelectAttrValue("w:val", "")
				if n, ok := names[b.Style]; ok {
					b.Style = n
				}
			case "jc":
				b.Align = ch.SelectAttrValue("w:val", "")
			case "pBdr":
				botEl = ch.SelectElement("w:bottom")
			case "spacing":
				spEl = ch
			case "numPr":
				npEl = ch
			case "ind":
				indEl = ch
			}
		}
	}
	if botEl != nil {
		if val := botEl.SelectAttrValue("w:val", ""); val != "" && val != "none" && val != "nil" && isParaEmpty(p) {
			b.Hr = true
			return b
		}
	}
	if spEl != nil {
		if lineStr := spEl.SelectAttrValue("w:line", ""); lineStr != "" {
			if lr := spEl.SelectAttrValue("w:lineRule", ""); lr == "" || lr == "auto" {
				if n, err := strconv.Atoi(lineStr); err == nil && n > 0 {
					lh := math.Round((float64(n)/240.0)*100) / 100
					if lh >= 0.5 && lh <= 4.0 {
						b.LineHeight = lh
					}
				}
			}
		}
	}
	if npEl != nil {
		b.List = true
		if il := npEl.SelectElement("w:ilvl"); il != nil {
			b.Level, _ = strconv.Atoi(il.SelectAttrValue("w:val", "0"))
		}
		numID := ""
		if nid := npEl.SelectElement("w:numId"); nid != nil {
			numID = nid.SelectAttrValue("w:val", "")
		}
		if lt := numTypes[numID]; lt != "" {
			b.ListType = lt
		} else {
			b.ListType = "bullet"
		}
	} else if indEl != nil {
		if leftStr := indEl.SelectAttrValue("w:left", ""); leftStr != "" {
			if twips, err := strconv.Atoi(leftStr); err == nil && twips > 0 {
				lvl := twips / 720
				if lvl > 4 {
					lvl = 4
				}
				b.Level = lvl
			}
		}
	}
	var runs []*etree.Element
	collectRuns(p, &runs)
	if len(runs) > 0 {
		b.Segs = make([]Seg, 0, len(runs))
		for _, r := range runs {
			seg := Seg{T: runText(r)}
			parseRunProps(r.SelectElement("w:rPr"), &seg)
			b.Segs = append(b.Segs, seg)
		}
	}
	return b
}

func tableBlock(tbl *etree.Element) Block {
	b := Block{Type: "table"}
	for _, tr := range tbl.ChildElements() {
		if tr.Space != "w" || tr.Tag != "tr" {
			continue
		}
		var row []string
		for _, tc := range tr.ChildElements() {
			if tc.Space != "w" || tc.Tag != "tc" {
				continue
			}
			var cellBuf strings.Builder
			pCount := 0
			for _, p := range tc.ChildElements() {
				if p.Space != "w" || p.Tag != "p" {
					continue
				}
				if pCount > 0 {
					cellBuf.WriteByte('\n')
				}
				writeParaText(&cellBuf, p)
				pCount++
			}
			row = append(row, cellBuf.String())
		}
		b.Rows = append(b.Rows, row)
	}
	return b
}

func attrBoolOn(el *etree.Element) bool {
	switch el.SelectAttrValue("w:val", "") {
	case "false", "0", "off", "none":
		return false
	}
	return true
}

func parseRunProps(rpr *etree.Element, seg *Seg) {
	if rpr == nil {
		return
	}
	var highlight string
	for _, ch := range rpr.ChildElements() {
		if ch.Space != "w" {
			continue
		}
		switch ch.Tag {
		case "b":
			seg.B = attrBoolOn(ch)
		case "i":
			seg.I = attrBoolOn(ch)
		case "u":
			seg.U = attrBoolOn(ch)
		case "strike":
			seg.S = attrBoolOn(ch)
		case "sz":
			if v, err := strconv.Atoi(ch.SelectAttrValue("w:val", "")); err == nil && v > 0 {
				seg.Sz = float64(v) / 2.0
			}
		case "color":
			if val := ch.SelectAttrValue("w:val", ""); val != "" && !strings.EqualFold(val, "auto") {
				if h := hex6(val); h != "" {
					seg.C = "#" + h
				}
			}
		case "shd":
			shdVal := ch.SelectAttrValue("w:val", "")
			fill := ch.SelectAttrValue("w:fill", "")
			if shdVal != "nil" && shdVal != "none" && fill != "" && !strings.EqualFold(fill, "auto") {
				if h := hex6(fill); h != "" {
					seg.Bg = "#" + h
				}
			}
		case "highlight":
			if c, ok := wordHighlightColors[strings.ToLower(ch.SelectAttrValue("w:val", ""))]; ok {
				highlight = c
			}
		}
	}
	if seg.Bg == "" && highlight != "" {
		seg.Bg = highlight
	}
}

func collectRuns(el *etree.Element, out *[]*etree.Element) {
	for _, t := range el.Child {
		c, ok := t.(*etree.Element)
		if !ok {
			continue
		}
		if c.Space == "w" && c.Tag == "r" {
			*out = append(*out, c)
			continue
		}
		collectRuns(c, out)
	}
}

func writeRunText(b *strings.Builder, r *etree.Element) {
	for _, ch := range r.ChildElements() {
		if ch.Space != "w" {
			continue
		}
		switch ch.Tag {
		case "t":
			b.WriteString(ch.Text())
		case "br", "cr":
			b.WriteByte('\n')
		case "tab":
			b.WriteByte('\t')
		}
	}
}

func runText(r *etree.Element) string {
	var b strings.Builder
	writeRunText(&b, r)
	return b.String()
}

func writeParaText(b *strings.Builder, el *etree.Element) {
	for _, t := range el.Child {
		c, ok := t.(*etree.Element)
		if !ok {
			continue
		}
		if c.Space == "w" && c.Tag == "r" {
			writeRunText(b, c)
			continue
		}
		writeParaText(b, c)
	}
}

func isParaEmpty(el *etree.Element) bool {
	for _, t := range el.Child {
		c, ok := t.(*etree.Element)
		if !ok {
			continue
		}
		if c.Space == "w" && c.Tag == "r" {
			for _, rc := range c.ChildElements() {
				if rc.Space != "w" {
					continue
				}
				switch rc.Tag {
				case "t":
					if rc.Text() != "" {
						return false
					}
				case "br", "cr", "tab":
					return false
				}
			}
			continue
		}
		if !isParaEmpty(c) {
			return false
		}
	}
	return true
}

// popRunsBaseRPr captures a copy of the first run's w:rPr and removes all
// existing w:r elements (including nested ones) from p.
func popRunsBaseRPr(p *etree.Element) *etree.Element {
	var runs []*etree.Element
	collectRuns(p, &runs)
	var rpr *etree.Element
	if len(runs) > 0 {
		if rp := runs[0].SelectElement("w:rPr"); rp != nil {
			rpr = rp.Copy()
		}
		for i := len(runs) - 1; i >= 0; i-- {
			if par := runs[i].Parent(); par != nil {
				par.RemoveChild(runs[i])
			}
		}
	}
	return rpr
}

func appendRunText(r *etree.Element, text string) {
	parts := strings.Split(text, "\n")
	for i, part := range parts {
		if part != "" || len(parts) == 1 {
			r.AddChild(newText(part))
		}
		if i < len(parts)-1 {
			r.CreateElement("w:br")
		}
	}
}

// setParaText rewrites a w:p to a single run carrying text, keeping w:pPr
// and cloning the first original run's w:rPr.
func setParaText(p *etree.Element, text string) {
	rpr := popRunsBaseRPr(p)
	nr := etree.NewElement("w:r")
	if rpr != nil {
		nr.AddChild(rpr)
	}
	appendRunText(nr, text)
	p.AddChild(nr)
}

func ensurePPr(p *etree.Element) *etree.Element {
	if ppr := p.SelectElement("w:pPr"); ppr != nil {
		return ppr
	}
	ppr := etree.NewElement("w:pPr")
	p.InsertChildAt(0, ppr)
	return ppr
}

func stripManagedRPr(rpr *etree.Element) {
	if rpr == nil {
		return
	}
	for i := len(rpr.Child) - 1; i >= 0; i-- {
		ch, ok := rpr.Child[i].(*etree.Element)
		if !ok || ch.Space != "w" {
			continue
		}
		switch ch.Tag {
		case "b", "i", "u", "strike", "sz", "szCs", "color", "shd", "highlight":
			rpr.RemoveChildAt(i)
		}
	}
}

// segRPr builds a run's w:rPr from an already-stripped base w:rPr plus seg.
func segRPr(base *etree.Element, seg Seg) *etree.Element {
	color := rgb6(seg.C)
	bg := rgb6(seg.Bg)
	var rpr *etree.Element
	if base != nil {
		rpr = base.Copy()
	} else if seg.B || seg.I || seg.U || seg.S || seg.Sz > 0 || color != "" || bg != "" {
		rpr = etree.NewElement("w:rPr")
	} else {
		return nil
	}
	if seg.B {
		rpr.CreateElement("w:b")
	}
	if seg.I {
		rpr.CreateElement("w:i")
	}
	if seg.S {
		rpr.CreateElement("w:strike")
	}
	if color != "" {
		rpr.CreateElement("w:color").CreateAttr("w:val", color)
	}
	if seg.Sz > 0 {
		hps := strconv.Itoa(int(math.Round(seg.Sz * 2)))
		rpr.CreateElement("w:sz").CreateAttr("w:val", hps)
		rpr.CreateElement("w:szCs").CreateAttr("w:val", hps)
	}
	if seg.U {
		rpr.CreateElement("w:u").CreateAttr("w:val", "single")
	}
	if bg != "" {
		shd := rpr.CreateElement("w:shd")
		shd.CreateAttr("w:val", "clear")
		shd.CreateAttr("w:color", "auto")
		shd.CreateAttr("w:fill", bg)
	}
	if len(rpr.ChildElements()) == 0 {
		return nil
	}
	return rpr
}

func removePPrChild(p *etree.Element, tag string) {
	if ppr := p.SelectElement("w:pPr"); ppr != nil {
		if el := ppr.SelectElement(tag); el != nil {
			ppr.RemoveChild(el)
		}
	}
}

func applyParaBlock(p *etree.Element, blk Block, ids, numTypes map[string]string) {
	if blk.Hr {
		ppr := ensurePPr(p)
		removePPrChild(p, "w:pStyle")
		removePPrChild(p, "w:numPr")
		pBdr := ppr.SelectElement("w:pBdr")
		if pBdr == nil {
			pBdr = ppr.CreateElement("w:pBdr")
		}
		bot := pBdr.SelectElement("w:bottom")
		if bot == nil {
			bot = pBdr.CreateElement("w:bottom")
		}
		bot.CreateAttr("w:val", "single")
		bot.CreateAttr("w:sz", "6")
		bot.CreateAttr("w:space", "1")
		bot.CreateAttr("w:color", "CBD5E1")
		popRunsBaseRPr(p)
		return
	} else if blk.Segs != nil {
		removePPrChild(p, "w:pBdr")
	}

	// Style
	if blk.Style == "Normal" {
		removePPrChild(p, "w:pStyle")
	} else if blk.Style != "" {
		val := ids[strings.ToLower(blk.Style)]
		if val == "" {
			val = blk.Style
		}
		ppr := ensurePPr(p)
		if st := ppr.SelectElement("w:pStyle"); st != nil {
			st.CreateAttr("w:val", val)
		} else {
			st := etree.NewElement("w:pStyle")
			st.CreateAttr("w:val", val)
			ppr.InsertChildAt(0, st)
		}
	}

	// List or non-list indent
	if blk.List || blk.ListType != "" {
		ppr := ensurePPr(p)
		np := ppr.SelectElement("w:numPr")
		if np == nil {
			np = etree.NewElement("w:numPr")
			if jc := ppr.SelectElement("w:jc"); jc != nil {
				ppr.InsertChildAt(jc.Index(), np)
			} else {
				ppr.AddChild(np)
			}
		}
		lvl := blk.Level
		if lvl < 0 {
			lvl = 0
		}
		ilvl := np.SelectElement("w:ilvl")
		if ilvl == nil {
			ilvl = etree.NewElement("w:ilvl")
			np.InsertChildAt(0, ilvl)
		}
		ilvl.CreateAttr("w:val", strconv.Itoa(lvl))
		numID := np.SelectElement("w:numId")
		curID := ""
		if numID != nil {
			curID = numID.SelectAttrValue("w:val", "")
		} else {
			numID = np.CreateElement("w:numId")
		}
		var wantID string
		if blk.ListType == "ordered" {
			if curID != "" && numTypes[curID] == "ordered" {
				wantID = curID
			} else {
				wantID = "2"
			}
		} else {
			if curID != "" && numTypes[curID] != "ordered" {
				wantID = curID
			} else {
				wantID = "1"
			}
		}
		numID.CreateAttr("w:val", wantID)
	} else {
		if blk.Segs != nil {
			removePPrChild(p, "w:numPr")
		}
		if blk.Level > 0 {
			ppr := ensurePPr(p)
			ind := ppr.SelectElement("w:ind")
			if ind == nil {
				ind = ppr.CreateElement("w:ind")
			}
			ind.CreateAttr("w:left", strconv.Itoa(blk.Level*720))
		} else if blk.Segs != nil {
			if ppr := p.SelectElement("w:pPr"); ppr != nil {
				if ind := ppr.SelectElement("w:ind"); ind != nil {
					ind.RemoveAttr("w:left")
					if len(ind.Attr) == 0 {
						ppr.RemoveChild(ind)
					}
				}
			}
		}
	}

	// Line spacing
	if blk.LineHeight > 0 {
		ppr := ensurePPr(p)
		sp := ppr.SelectElement("w:spacing")
		if sp == nil {
			sp = ppr.CreateElement("w:spacing")
		}
		sp.CreateAttr("w:line", strconv.Itoa(int(math.Round(blk.LineHeight*240))))
		sp.CreateAttr("w:lineRule", "auto")
	} else if blk.Segs != nil {
		if ppr := p.SelectElement("w:pPr"); ppr != nil {
			if sp := ppr.SelectElement("w:spacing"); sp != nil {
				sp.RemoveAttr("w:line")
				sp.RemoveAttr("w:lineRule")
				if len(sp.Attr) == 0 {
					ppr.RemoveChild(sp)
				}
			}
		}
	}

	// Align
	if blk.Align != "" {
		al := blk.Align
		if al == "justify" {
			al = "both"
		}
		ppr := ensurePPr(p)
		jc := ppr.SelectElement("w:jc")
		if jc == nil {
			jc = ppr.CreateElement("w:jc")
		}
		jc.CreateAttr("w:val", al)
	} else if blk.Segs != nil {
		removePPrChild(p, "w:jc")
	}

	// Runs
	if len(blk.Segs) == 0 {
		setParaText(p, blk.Text)
		return
	}
	baseRPr := popRunsBaseRPr(p)
	stripManagedRPr(baseRPr)
	if baseRPr != nil && len(baseRPr.ChildElements()) == 0 {
		baseRPr = nil
	}
	for _, seg := range blk.Segs {
		nr := etree.NewElement("w:r")
		if rpr := segRPr(baseRPr, seg); rpr != nil {
			nr.AddChild(rpr)
		}
		appendRunText(nr, seg.T)
		p.AddChild(nr)
	}
}

func newText(s string) *etree.Element {
	t := etree.NewElement("w:t")
	t.CreateAttr("xml:space", "preserve")
	t.SetText(s)
	return t
}

func newPara(blk Block, ids, numTypes map[string]string) *etree.Element {
	p := etree.NewElement("w:p")
	applyParaBlock(p, blk, ids, numTypes)
	return p
}

func newTable(rows [][]string) *etree.Element {
	tbl := etree.NewElement("w:tbl")
	tblPr := tbl.CreateElement("w:tblPr")
	tblW := tblPr.CreateElement("w:tblW")
	tblW.CreateAttr("w:w", "5000")
	tblW.CreateAttr("w:type", "pct")
	borders := tblPr.CreateElement("w:tblBorders")
	for _, side := range []string{"w:top", "w:left", "w:bottom", "w:right", "w:insideH", "w:insideV"} {
		b := borders.CreateElement(side)
		b.CreateAttr("w:val", "single")
		b.CreateAttr("w:sz", "4")
		b.CreateAttr("w:space", "0")
		b.CreateAttr("w:color", "D0D7DE")
	}
	maxCols := 0
	for _, row := range rows {
		if len(row) > maxCols {
			maxCols = len(row)
		}
	}
	if maxCols > 0 {
		grid := tbl.CreateElement("w:tblGrid")
		colW := strconv.Itoa(9000 / maxCols)
		for range maxCols {
			grid.CreateElement("w:gridCol").CreateAttr("w:w", colW)
		}
	}
	for _, row := range rows {
		tr := tbl.CreateElement("w:tr")
		for _, cell := range row {
			tc := tr.CreateElement("w:tc")
			setParaText(tc.CreateElement("w:p"), cell)
		}
	}
	return tbl
}

func setCellText(tc *etree.Element, text string) {
	ps := tc.SelectElements("w:p")
	var p *etree.Element
	if len(ps) == 0 {
		p = tc.CreateElement("w:p")
	} else {
		p = ps[0]
		for i := len(ps) - 1; i >= 1; i-- {
			tc.RemoveChild(ps[i])
		}
	}
	setParaText(p, text)
}

func updateTable(tbl *etree.Element, rows [][]string) {
	trs := tbl.SelectElements("w:tr")
	var tmplRow *etree.Element
	if len(trs) > 0 {
		tmplRow = trs[len(trs)-1].Copy()
	}
	for i := len(trs) - 1; i >= len(rows); i-- {
		tbl.RemoveChild(trs[i])
	}
	trs = trs[:min(len(trs), len(rows))]
	for len(trs) < len(rows) {
		var tr *etree.Element
		if tmplRow != nil {
			tr = tmplRow.Copy()
		} else {
			tr = etree.NewElement("w:tr")
		}
		tbl.AddChild(tr)
		trs = append(trs, tr)
	}

	maxCols := 0
	var tmplCell *etree.Element
	for i, row := range rows {
		if len(row) > maxCols {
			maxCols = len(row)
		}
		tr := trs[i]
		tcs := tr.SelectElements("w:tc")
		if tmplCell == nil && len(tcs) > 0 {
			tmplCell = tcs[len(tcs)-1].Copy()
		}
		for j := len(tcs) - 1; j >= len(row); j-- {
			tr.RemoveChild(tcs[j])
		}
		tcs = tcs[:min(len(tcs), len(row))]
		for len(tcs) < len(row) {
			var tc *etree.Element
			if len(tcs) > 0 {
				tc = tcs[len(tcs)-1].Copy()
			} else if tmplCell != nil {
				tc = tmplCell.Copy()
			} else {
				tc = etree.NewElement("w:tc")
			}
			tr.AddChild(tc)
			tcs = append(tcs, tc)
		}
		for j, cell := range row {
			setCellText(tcs[j], cell)
		}
	}

	if grid := tbl.SelectElement("w:tblGrid"); grid != nil {
		cols := grid.SelectElements("w:gridCol")
		for j := len(cols) - 1; j >= maxCols; j-- {
			grid.RemoveChild(cols[j])
		}
		cols = cols[:min(len(cols), maxCols)]
		for len(cols) < maxCols {
			var gc *etree.Element
			if len(cols) > 0 {
				gc = cols[len(cols)-1].Copy()
			} else {
				gc = etree.NewElement("w:gridCol")
				gc.CreateAttr("w:w", "2000")
			}
			grid.AddChild(gc)
			cols = append(cols, gc)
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
		b, ok := lookupImported(doc.Name)
		if !ok {
			b = blankDOCXBytes()
		}
		src, size = bytes.NewReader(b), int64(len(b))
	}
	closeSrc := func() {
		if f != nil {
			_ = f.Close()
			f = nil
		}
	}
	defer closeSrc()

	zr, err := zip.NewReader(src, size)
	if err != nil {
		return fmt.Errorf("不是有效的 docx: %w", err)
	}
	ids := styleIds(zr)
	numDoc, numTypes, hasNum := parseNumbering(zr)

	edoc, _, err := readZipXML(zr, "word/document.xml")
	if err != nil {
		return err
	}
	var body *etree.Element
	if root := edoc.Root(); root != nil {
		body = root.SelectElement("w:body")
	}
	if body == nil {
		return fmt.Errorf("word/document.xml 缺少 w:body")
	}

	var originals []*etree.Element
	for _, ch := range body.ChildElements() {
		if ch.Space == "w" && (ch.Tag == "p" || ch.Tag == "tbl") {
			originals = append(originals, ch)
		}
	}
	for i := len(originals) - 1; i >= 0; i-- {
		body.RemoveChild(originals[i])
	}
	sectPr := body.SelectElement("w:sectPr")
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
			if el.Space == "w" {
				switch el.Tag {
				case "p":
					applyParaBlock(el, blk, ids, numTypes)
				case "tbl":
					updateTable(el, blk.Rows)
				}
			}
			body.AddChild(el)
		} else if blk.Type == "table" {
			body.AddChild(newTable(blk.Rows))
		} else {
			body.AddChild(newPara(blk, ids, numTypes))
		}
	}
	if sectPr != nil {
		body.AddChild(sectPr)
	}

	extra := ensureOrderedNumbering(zr, numDoc, hasNum, doc.Blocks)
	return repackZip(zr, edoc, savePath, extra, closeSrc)
}

func ensureOrderedNumbering(zr *zip.Reader, nd *etree.Document, hasNum bool, blocks []Block) map[string][]byte {
	needsOrdered := false
	for _, blk := range blocks {
		if blk.ListType == "ordered" {
			needsOrdered = true
			break
		}
	}
	if !needsOrdered {
		return nil
	}
	if !hasNum {
		extra := map[string][]byte{"word/numbering.xml": []byte(blankNumberingXML)}
		if ctDoc, _, err := readZipXML(zr, "[Content_Types].xml"); err == nil && ctDoc.Root() != nil {
			hasOverride := false
			for _, ov := range ctDoc.Root().SelectElements("Override") {
				if ov.SelectAttrValue("PartName", "") == "/word/numbering.xml" {
					hasOverride = true
					break
				}
			}
			if !hasOverride {
				ov := ctDoc.Root().CreateElement("Override")
				ov.CreateAttr("PartName", "/word/numbering.xml")
				ov.CreateAttr("ContentType", "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml")
				if b, err := ctDoc.WriteToBytes(); err == nil {
					extra["[Content_Types].xml"] = b
				}
			}
		}
		if rDoc, _, err := readZipXML(zr, "word/_rels/document.xml.rels"); err == nil && rDoc.Root() != nil {
			hasRel := false
			usedIDs := map[string]bool{}
			for _, rel := range rDoc.Root().SelectElements("Relationship") {
				usedIDs[rel.SelectAttrValue("Id", "")] = true
				if strings.HasSuffix(rel.SelectAttrValue("Type", ""), "/numbering") {
					hasRel = true
				}
			}
			if !hasRel {
				n := 1
				for usedIDs[fmt.Sprintf("rId%d", n)] {
					n++
				}
				rel := rDoc.Root().CreateElement("Relationship")
				rel.CreateAttr("Id", fmt.Sprintf("rId%d", n))
				rel.CreateAttr("Type", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering")
				rel.CreateAttr("Target", "numbering.xml")
				if b, err := rDoc.WriteToBytes(); err == nil {
					extra["word/_rels/document.xml.rels"] = b
				}
			}
		} else {
			extra["word/_rels/document.xml.rels"] = []byte(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
</Relationships>`)
		}
		return extra
	}
	if nd == nil || nd.Root() == nil {
		return nil
	}
	root := nd.Root()
	var firstNum *etree.Element
	usedAbs := map[string]bool{}
	for _, ch := range root.ChildElements() {
		if ch.Space != "w" {
			continue
		}
		switch ch.Tag {
		case "num":
			if firstNum == nil {
				firstNum = ch
			}
			if ch.SelectAttrValue("w:numId", "") == "2" {
				return nil
			}
		case "abstractNum":
			if id := ch.SelectAttrValue("w:abstractNumId", ""); id != "" {
				usedAbs[id] = true
			}
		}
	}
	absIDNum := 1
	for usedAbs[strconv.Itoa(absIDNum)] {
		absIDNum++
	}
	absID := strconv.Itoa(absIDNum)

	absEl := etree.NewElement("w:abstractNum")
	absEl.CreateAttr("w:abstractNumId", absID)
	absEl.CreateElement("w:multiLevelType").CreateAttr("w:val", "hybridMultilevel")
	levels := []struct {
		ilvl, fmt, text, left string
	}{
		{"0", "decimal", "%1.", "720"},
		{"1", "lowerLetter", "%2.", "1440"},
		{"2", "lowerRoman", "%3.", "2160"},
	}
	for _, lv := range levels {
		lel := absEl.CreateElement("w:lvl")
		lel.CreateAttr("w:ilvl", lv.ilvl)
		lel.CreateElement("w:start").CreateAttr("w:val", "1")
		lel.CreateElement("w:numFmt").CreateAttr("w:val", lv.fmt)
		lel.CreateElement("w:lvlText").CreateAttr("w:val", lv.text)
		lel.CreateElement("w:lvlJc").CreateAttr("w:val", "left")
		ind := lel.CreateElement("w:pPr").CreateElement("w:ind")
		ind.CreateAttr("w:left", lv.left)
		ind.CreateAttr("w:hanging", "360")
	}

	if firstNum != nil {
		root.InsertChildAt(firstNum.Index(), absEl)
	} else {
		root.AddChild(absEl)
	}
	numEl := root.CreateElement("w:num")
	numEl.CreateAttr("w:numId", "2")
	numEl.CreateElement("w:abstractNumId").CreateAttr("w:val", absID)

	b, err := nd.WriteToBytes()
	if err != nil {
		return nil
	}
	return map[string][]byte{"word/numbering.xml": b}
}

// repackZip raw-copies every unchanged entry of zr while streaming
// word/document.xml and any entries overridden/added in extra, writing
// atomically via a temp file rename.
func repackZip(zr *zip.Reader, edoc *etree.Document, savePath string, extra map[string][]byte, closeSrc func()) error {
	mode := os.FileMode(0o644)
	if info, err := os.Stat(savePath); err == nil {
		mode = info.Mode().Perm()
	}
	tmp, err := os.CreateTemp(filepath.Dir(savePath), ".pagey-docx-*")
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

	zw := zip.NewWriter(tmp)
	for _, ef := range zr.File {
		if ef.Name == "word/document.xml" {
			continue
		}
		if _, over := extra[ef.Name]; over {
			continue
		}
		if err := zw.Copy(ef); err != nil {
			zw.Close()
			tmp.Close()
			return err
		}
	}
	now := time.Now()
	w, err := zw.CreateHeader(&zip.FileHeader{
		Name:     "word/document.xml",
		Method:   zip.Deflate,
		Modified: now,
	})
	if err != nil {
		zw.Close()
		tmp.Close()
		return err
	}
	if _, err := edoc.WriteTo(w); err != nil {
		zw.Close()
		tmp.Close()
		return err
	}
	if len(extra) > 0 {
		names := make([]string, 0, len(extra))
		for name := range extra {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			ew, err := zw.CreateHeader(&zip.FileHeader{
				Name:     name,
				Method:   zip.Deflate,
				Modified: now,
			})
			if err != nil {
				zw.Close()
				tmp.Close()
				return err
			}
			if _, err := ew.Write(extra[name]); err != nil {
				zw.Close()
				tmp.Close()
				return err
			}
		}
	}
	if err := zw.Close(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if closeSrc != nil {
		closeSrc()
	}
	if err := os.Rename(tmpPath, savePath); err != nil {
		return err
	}
	cleanup = false
	return nil
}
