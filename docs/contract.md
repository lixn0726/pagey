# GOffice MVP — shared contract

Go module name: `goffice`. Go 1.26, darwin/arm64. Frontend is bundled by esbuild into `web/dist/`, embedded via `go:embed` and served by the Go HTTP server on `http://127.0.0.1:<port>`.

## Libraries (already decided — do not substitute)

- `github.com/xuri/excelize/v2` — xlsx read/write
- `github.com/beevik/etree` — docx XML manipulation (preserves `w:` prefixes)
- `github.com/webview/webview_go` — native WKWebView window (CGO). Import path is `webview "github.com/webview/webview_go"`.
- Frontend: `jspreadsheet-ce` (+ `jsuites` css), bundled with esbuild. No framework.

## Data model (Go, package `office` in `internal/office/model.go`)

```go
package office

// Kind of document.
const (
	KindXLSX = "xlsx"
	KindDOCX = "docx"
	KindCSV  = "csv"
)

// Doc is what the frontend receives when a file is opened.
type Doc struct {
	Kind   string  `json:"kind"`
	Name   string  `json:"name"`           // file base name
	Path   string  `json:"path"`           // absolute path; "" if opened via drag-drop import
	Sheets []Sheet `json:"sheets,omitempty"` // xlsx / csv
	Blocks []Block `json:"blocks,omitempty"` // docx
}

type Sheet struct {
	Name      string   `json:"name"`              // name at load time; "" = sheet added in UI
	NewName   string   `json:"newName,omitempty"` // rename target on save
	Cells     [][]Cell `json:"cells"`     // dense grid [row][col], trimmed to used range, min 1x1
	Merges    []Merge  `json:"merges,omitempty"`
	ColWidths []int    `json:"colWidths,omitempty"` // px per column
	FreezeRow int      `json:"freezeRow,omitempty"` // number of frozen top rows
	FreezeCol int      `json:"freezeCol,omitempty"`
}

type Cell struct {
	V string     `json:"v"`
	S *CellStyle `json:"s,omitempty"`
}

type CellStyle struct {
	Bold      bool    `json:"b,omitempty"`
	Italic    bool    `json:"i,omitempty"`
	Underline bool    `json:"u,omitempty"`
	Size      float64 `json:"sz,omitempty"`           // pt
	Color     string  `json:"c,omitempty"`            // "#rrggbb" font color
	Bg        string  `json:"bg,omitempty"`           // "#rrggbb" solid fill
	Align     string  `json:"al,omitempty"`           // "left"|"center"|"right"
	Wrap      bool    `json:"w,omitempty"`
}

type Merge struct {
	R int `json:"r"`  // top-left row, 0-based
	C int `json:"c"`  // top-left col, 0-based
	RS int `json:"rs"` // rowspan
	CS int `json:"cs"` // colspan
}

// Docx block. For save, frontend returns blocks with same shape; for "p"
// Segs is flattened to a single Seg (or use Text — see DocxSave below).
type Block struct {
	Orig  int        `json:"orig"`           // index into original Blocks; -1 = new block inserted by user
	Type  string     `json:"type"`           // "p" | "table"
	Style string     `json:"style,omitempty"`// paragraph style id, e.g. "Heading1", "Title"
	List  bool       `json:"list,omitempty"` // paragraph has numbering (bullet)
	Text  string     `json:"text,omitempty"` // plain text (used on save)
	Segs  []Seg      `json:"segs,omitempty"` // styled runs (load only)
	Rows  [][]string `json:"rows,omitempty"` // table cell texts (row x col)
}

type Seg struct {
	T string `json:"t"`
	B bool   `json:"b,omitempty"`
	I bool   `json:"i,omitempty"`
	U bool   `json:"u,omitempty"`
}
```

## Go API surface (package `office`)

```go
// Load reads a file by path. kind is inferred from extension (.xlsx .docx .csv). Errors for .xls/.doc/other.
func Load(path string) (*Doc, error)

// LoadBytes reads uploaded/dropped bytes; name carries the extension.
func LoadBytes(name string, data []byte) (*Doc, error)

// Save persists edits.
// xlsx: applies SheetSave values onto the workbook, preserving existing cell
// styles/merges; writes back to doc.Path (or savePath if Path == "").
// docx: rewrites paragraph/table text inside word/document.xml in place
// (keeps pPr/styles; runs collapsed to first-run formatting).
// csv: writes [][]string.
func Save(doc *Doc, savePath string) error
```

For xlsx save the frontend sends `Sheet{Name, NewName, Cells}` where `Name` = the name the sheet had when loaded ("" for sheets added in the UI), `NewName` = current display name if renamed ("" = unchanged), `Cells` = dense `[row][col]` of `{v, s?}`.

- Loading xlsx: iterate `GetRows`/`GetCols` per sheet; value via `GetCellValue` (formatted); style via `GetCellStyle`→`GetStyle` map to CellStyle subset (skip when style is default/empty); merges via `GetMergeCells`; col widths via `GetCols` (chars→px ≈ `w*7+5`); freeze via `GetPanes`.
- Saving xlsx, sheet resolution per payload Sheet:
  1. `s.Name != ""` and sheet exists → if `s.NewName != "" && != s.Name` call `SetSheetName` then work under NewName.
  2. else (`s.Name == ""` or not found) → `NewSheet(prefer NewName, else Name)`.
- Cell writes: `SetCellValue` — parse float when the string matches `^-?\d+(\.\d+)?([eE][+-]?\d+)?$`, else string; "" clears value. **Formula preservation**: before writing a cell, if the existing cell has a formula (`GetCellFormula != ""`) AND payload `v` equals the existing cell's `GetCellValue` display string → skip the write (keeps formula + cache). If `v` differs (user edited) → write (drops formula, intended).
- **Style persistence**: when payload cell `s != nil`, patch the cell's existing excelize style: `GetCellStyle`→`GetStyle`→overwrite ONLY managed fields (Font.Bold/Italic/Underline/Size/Color, Fill.Type="pattern"+Pattern=1+Color=[bg] or cleared when bg absent, Alignment.Horizontal, Alignment.WrapText), keep everything else (NumFmt, Border, Protection, font family…). Absent fields in `s` = cleared. New cells (no prior style) → `NewStyle` from `s`. Dedup `NewStyle` via a serialized-style→id map. `s == nil` → don't touch style at all.
- Original sheets absent from payload → `DeleteSheet`.
- **New-file save**: no source file exists (doc.Path=="" and nothing imported and savePath doesn't exist) → `excelize.NewFile()`, rename "Sheet1" to first payload sheet's name, then proceed. (Enables 新建按钮 → save-as.)
- Then `SaveAs(savePath)`/`Save`.
- docx load: unzip `word/document.xml`, etree-parse `w:body` children in order → Blocks. `w:p`: pStyle from `w:pPr/w:pStyle/@w:val`, List if `w:numPr` present, Segs from `w:r` runs (`w:rPr` b/i/u + `w:t` text, `w:br` → "\n", `w:tab` → "\t"). `w:tbl`: `w:tr`→`w:tc`→concat paragraph texts per cell.
- docx save: same zip out; for each top-level `w:p`/`w:tbl` matched by `Orig` index to payload blocks: keep `w:pPr`, drop all `w:r`, append one `w:r` with cloned first-run's `w:rPr` and single `w:t` (xml:space="preserve" when needed). Blocks with `Orig:-1` → insert new minimal `<w:p><w:r><w:t>` (copy `w:pPr` from nearest previous block if heading? — no, keep minimal; apply nothing). Original blocks missing from payload → remove element. Tables: update each `w:tc` first paragraph text the same way. `w:sectPr` always stays last in body.

## HTTP API (package `server` in `internal/server`)

All under same origin as the embedded UI. JSON in/out. Errors: `{"error":"msg"}` + 400/500.

| Method | Path | Body → Response |
|---|---|---|
| GET | `/api/state` | → `Doc \| {doc:null}` — currently open doc |
| POST | `/api/spawn` | `{path}` or `{import:true,path}` or `{blank:true}` → `{}` — launches a NEW app instance/window (multi-window = multi-process). Headless → `{url:"/"}` for `window.open`. |
| POST | `/api/import-temp?name=x` | raw bytes → `{path}` — writes dropped-file bytes to temp dir so another instance can open them (`--import` flag ⇒ opened with Path "" ⇒ save-as required) |
| POST | `/api/dialog-open` | `{pickOnly?:bool}` — runs NSOpenPanel on the UI thread (webview `Dispatch`). Default: loads chosen file → `Doc`. pickOnly → `{path}` without loading. `{cancelled:true}` on cancel |
| POST | `/api/open` | `{path}` → `Doc` |
| POST | `/api/open-bytes?name=x.xlsx` | raw bytes → `Doc` (Path:"" ⇒ save requires save-as) |
| POST | `/api/dialog-save-as?name=x.xlsx` | → `{path}` or `{cancelled:true}` |
| POST | `/api/save` | full `Doc` payload → `{}`; uses known Path, else `{needPath:true}` |
| POST | `/api/save-to` | `{path, doc}` → `{}` |
| GET | `/api/clipboard` | → `{text}` via `pbpaste` |
| POST | `/api/clipboard` | `{text}` via `pbcopy` |
| POST | `/api/quit` | → terminate app |

Server keeps `state{kind, path}` for the open doc. Server constructor takes `dispatch func(func())` so dialogs run on the GUI thread (pass `w.Dispatch`; for `--serve` headless mode pass direct-run func and make dialogs return `{error:"no window"}` — but in serve mode dialog-open can instead accept `{path}` already provided by frontend).

`main.go`: flags `--serve :PORT` (dev: server only, print URL); `--new` → start with a blank xlsx doc (`office.BlankXLSX()`); `--import PATH` → load PATH but set `Doc.Path=""` (temp-imported file, save-as required); else first non-flag arg = path to open. Normal mode: server on `127.0.0.1:0`, webview (title "GOffice", ~1200x800), `Navigate`, `Run()`. `server.New` takes the already-built `*office.Doc` (or nil). Embed `web/dist` with `embed.FS`.

Spawn rules (server): find enclosing `.app` bundle by walking up from `os.Executable()` (dir containing `Contents/Info.plist`); bundle found → `open -na <bundle> --args <argv>`; else `exec` self with same argv. argv: blank→`--new`; import→`--import <path>`; plain→`<path>`.

Multi-window rule (frontend): when the current window already shows a doc, 打开/拖入/新建 spawn a new instance instead of replacing it; an empty welcome window loads in place.

## Frontend ↔ backend notes

- Open flow: button/Cmd+O → `/api/dialog-open` → render Doc. Drag-drop a file → FileReader bytes → `/api/open-bytes?name=...`.
- xlsx render: per-sheet tab bar; jspreadsheet instance rebuilt on tab switch: `data` = `Cells.map(r=>r.map(c=>c.v))`, `style` map `"A1":"css"` from CellStyle, `mergeCells` `{A1:[cs,rs]}`, `colWidths`, freeze via `freezeRows/freezeColumns` opts if supported else skip. Mark dirty on `onchange`.
- xlsx save: for each touched sheet collect `getData()` → `Doc{kind,path,sheets:[{name,cells:[[{v}]]}]}` → `/api/save` (or save-as when path=="").
- Clipboard: Cmd+C builds TSV of jspreadsheet selection → `/api/clipboard` POST; Cmd+V → GET text → TSV-parse → `setValue` cells from selected cell. `e.preventDefault()` both. (WKWebView may lack Edit menu.)
- docx render: one contenteditable container; p blocks → `<h1..h6>`/`<p>` (map style: `Heading1..6`, `Title`), `data-orig=N`; segs → `<b>/<i>/<u>` spans; tables → contenteditable `<table>`; list=true → CSS bullet. Save: walk children → Blocks (`orig` from attr, -1 if absent; text=innerText; table rows from cells).
- .xls/.doc → backend returns error; frontend shows it in a toast/status line.
