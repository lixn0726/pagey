package office

// Kind of document.
const (
	KindXLSX = "xlsx"
	KindDOCX = "docx"
	KindCSV  = "csv"
	KindMD   = "md"
	KindText = "text"
)

// Doc is what the frontend receives when a file is opened.
type Doc struct {
	Kind     string  `json:"kind"`
	Name     string  `json:"name"`               // file base name
	Path     string  `json:"path"`               // absolute path; "" if opened via drag-drop import
	Sheets   []Sheet `json:"sheets,omitempty"`   // xlsx / csv
	Blocks   []Block `json:"blocks,omitempty"`   // docx
	Markdown string  `json:"markdown,omitempty"` // md
	Text     string  `json:"text,omitempty"`     // text
	Lang     string  `json:"lang,omitempty"`     // text language: yaml | xml | json | sql | txt
	EOL      string  `json:"eol,omitempty"`      // text line ending: lf | crlf
	BOM      bool    `json:"bom,omitempty"`      // text had UTF-8 BOM
}

type Sheet struct {
	Name        string   `json:"name"`              // name at load time; "" = sheet added in UI
	NewName     string   `json:"newName,omitempty"` // rename target on save
	Cells       [][]Cell `json:"cells"`             // dense grid [row][col], trimmed to used range, min 1x1
	Merges      []Merge  `json:"merges,omitempty"`
	ColWidths   []int    `json:"colWidths,omitempty"` // px per column
	FreezeRow   int      `json:"freezeRow,omitempty"` // number of frozen top rows
	FreezeCol   int      `json:"freezeCol,omitempty"`
	ClearFreeze bool     `json:"clearFreeze,omitempty"`
}

type Cell struct {
	V string     `json:"v"`
	S *CellStyle `json:"s,omitempty"`
}

type CellStyle struct {
	Bold      bool    `json:"b,omitempty"`
	Italic    bool    `json:"i,omitempty"`
	Underline bool    `json:"u,omitempty"`
	Strike    bool    `json:"st,omitempty"`
	Size      float64 `json:"sz,omitempty"` // pt
	Color     string  `json:"c,omitempty"`  // "#rrggbb" font color
	Bg        string  `json:"bg,omitempty"` // "#rrggbb" solid fill
	Align     string  `json:"al,omitempty"` // "left"|"center"|"right"
	VAlign    string  `json:"va,omitempty"` // "top"|"middle"|"bottom"
	Wrap      bool    `json:"w,omitempty"`
	Border    string  `json:"bd,omitempty"` // subset of "t","b","B","l","r", or "none"
	NumFmt    string  `json:"nf,omitempty"` // "General", "#,##0", "#,##0.00", "0.0%", "¥#,##0.00", etc.
}

type Merge struct {
	R  int `json:"r"`  // top-left row, 0-based
	C  int `json:"c"`  // top-left col, 0-based
	RS int `json:"rs"` // rowspan
	CS int `json:"cs"` // colspan
}

// Docx block. For save, frontend returns blocks with same shape; for "p"
// Segs is flattened to a single Seg (or use Text — see DocxSave below).
type Block struct {
	Orig       int        `json:"orig"`               // index into original Blocks; -1 = new block inserted by user
	Type       string     `json:"type"`               // "p" | "table"
	Style      string     `json:"style,omitempty"`    // paragraph style name, e.g. "Heading1", "heading 1", "标题 1"
	Align      string     `json:"align,omitempty"`    // paragraph alignment from w:jc
	Level      int        `json:"level,omitempty"`    // list or paragraph indent level
	List       bool       `json:"list,omitempty"`     // paragraph has numbering
	ListType   string     `json:"listType,omitempty"` // "bullet" | "ordered"
	LineHeight float64    `json:"lh,omitempty"`       // e.g. 1.0, 1.15, 1.5, 2.0
	Hr         bool       `json:"hr,omitempty"`       // horizontal rule paragraph
	Text       string     `json:"text,omitempty"`     // plain text (used on save)
	Segs       []Seg      `json:"segs,omitempty"`     // styled runs
	Rows       [][]string `json:"rows,omitempty"`     // table cell texts (row x col)
}

type Seg struct {
	T  string  `json:"t"`
	B  bool    `json:"b,omitempty"`
	I  bool    `json:"i,omitempty"`
	U  bool    `json:"u,omitempty"`
	S  bool    `json:"s,omitempty"`
	Sz float64 `json:"sz,omitempty"`
	C  string  `json:"c,omitempty"`
	Bg string  `json:"bg,omitempty"`
}
