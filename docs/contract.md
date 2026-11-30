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
	KindMD   = "md"
)

// Doc is what the frontend receives when a file is opened.
type Doc struct {
	Kind     string  `json:"kind"`
	Name     string  `json:"name"`               // file base name
	Path     string  `json:"path"`               // absolute path; "" if opened via drag-drop import
	Sheets   []Sheet `json:"sheets,omitempty"`   // xlsx / csv
	Blocks   []Block `json:"blocks,omitempty"`   // docx
	Markdown string  `json:"markdown,omitempty"` // md
}

type Sheet struct {
	Name        string   `json:"name"`              // name at load time; "" = sheet added in UI
	NewName     string   `json:"newName,omitempty"` // rename target on save
	Cells       [][]Cell `json:"cells"`             // dense grid [row][col], trimmed to used range, min 1x1
	Merges      []Merge  `json:"merges,omitempty"`
	ColWidths   []int    `json:"colWidths,omitempty"` // px per column
	FreezeRow   int      `json:"freezeRow,omitempty"` // number of frozen top rows
	FreezeCol   int      `json:"freezeCol,omitempty"`
	ClearFreeze bool     `json:"clearFreeze,omitempty"` // explicitly clear freeze panes on save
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

// Docx block. For save, frontend returns blocks with same shape; "p" blocks carry
// rich Segs (b/i/u/s/sz/c/bg) plus Style/Align/List/ListType/Level/LineHeight/Hr,
// or plain Text fallback.
type Block struct {
	Orig       int        `json:"orig"`               // index into original Blocks; -1 = new block inserted by user
	Type       string     `json:"type"`               // "p" | "table"
	Style      string     `json:"style,omitempty"`    // paragraph style name, e.g. "Heading1", "Title", "Normal", "Quote"
	Align      string     `json:"align,omitempty"`    // paragraph alignment ("left"|"center"|"right"|"both")
	Level      int        `json:"level,omitempty"`    // list or paragraph indent level
	List       bool       `json:"list,omitempty"`     // paragraph has numbering
	ListType   string     `json:"listType,omitempty"` // "bullet" | "ordered"
	LineHeight float64    `json:"lh,omitempty"`       // e.g. 1.0, 1.15, 1.5, 2.0
	Hr         bool       `json:"hr,omitempty"`       // horizontal rule paragraph
	Text       string     `json:"text,omitempty"`     // plain text fallback
	Segs       []Seg      `json:"segs,omitempty"`     // styled runs (load & save)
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
```

## Go API surface (package `office`)

```go
// Load reads a file by path. kind is inferred from extension (.xlsx .docx .csv .md .markdown). Errors for .xls/.doc/other.
func Load(path string) (*Doc, error)

// LoadBytes reads uploaded/dropped bytes; name carries the extension.
func LoadBytes(name string, data []byte) (*Doc, error)

// Save persists edits.
// xlsx: applies SheetSave values onto the workbook, preserving existing cell
// styles/merges; writes back to doc.Path (or savePath if Path == "").
// docx: rewrites paragraph runs (Segs/Text), pStyle/jc/numPr, and table cells
// inside word/document.xml in place (falling back to minimal blankOOXML when new).
// csv: writes [][]string.
// md: writes Markdown text atomically (preserving existing file permissions).
func Save(doc *Doc, savePath string) error

func BlankXLSX() *Doc
func BlankDOCX() *Doc
func BlankMD() *Doc
```

For xlsx save the frontend sends `Sheet{Name, NewName, Cells}` where `Name` = the name the sheet had when loaded ("" for sheets added in the UI), `NewName` = current display name if renamed ("" = unchanged), `Cells` = dense `[row][col]` of `{v, s?}`.

- Loading xlsx: iterate `GetRows`/`GetCols` per sheet; value via `GetCellValue` (formatted); style via `GetCellStyle`→`GetStyle` map to CellStyle subset (skip when style is default/empty); merges via `GetMergeCells`; col widths via `GetCols` (chars→px ≈ `w*7+5`); freeze via `GetPanes`.
- Saving xlsx, sheet resolution per payload Sheet:
  1. `s.Name != ""` and sheet exists → if `s.NewName != "" && != s.Name` call `SetSheetName` then work under NewName.
  2. else (`s.Name == ""` or not found) → `NewSheet(prefer NewName, else Name)`.
- Cell writes: `SetCellValue` — strings starting with `=` (`len > 1`) write formulas via `SetCellFormula` (with `UpdateLinkedValue()` called before save); when `s.NumFmt` is set (and not `"General"`), formatted numbers (stripping `¥`/`$`/`€`/`,`/whitespace and dividing trailing `%` by 100) are parsed as floats; else parse float when matching `^-?\d+(\.\d+)?([eE][+-]?\d+)?$`, else string; "" clears value. **Formula preservation**: before writing a cell, if the existing cell has a formula (`GetCellFormula != ""`) AND payload `v` equals `"="+formula` or the existing cell's `GetCellValue` display string → skip the write (keeps formula + cache). If `v` differs (user edited) → write (drops formula or writes the new formula).
- **Style persistence**: when payload cell `s != nil`, patch the cell's existing excelize style: `GetCellStyle`→`GetStyle`→overwrite managed fields (`Font.Bold/Italic/Underline/Strike/Size/Color`, `Fill.Type="pattern"+Pattern=1+Color=[bg]` or cleared when bg absent, `Alignment.Horizontal/Vertical/WrapText`, `Border` when `bd != ""` or cleared when `bd == "none"`, `NumFmt`/`CustomNumFmt` when `nf != ""` or reset when `nf == "General"`), keeping unmanaged fields (Protection, font family, and `Border`/`NumFmt` when empty in `s`). Dedup `NewStyle` via a serialized-style→id map. `s == nil` → don't touch style at all.
- **Freeze panes**: when `freezeRow > 0 || freezeCol > 0`, persist via `SetPanes(..., Freeze: true, ...)`; when both are 0 and `clearFreeze: true`, clear via `SetPanes(..., Freeze: false, Split: false)`.
- **Merge replace**: when payload `merges` is present (including `[]`), the sheet's whole merge set is replaced — `UnmergeCell` every existing merge not in payload, `MergeCell` every payload merge not already present. Field absent → merges untouched.
- **Col widths**: when payload `colWidths` is present, apply per-column `SetColWidth` (px → chars ≈ `(px-5)/7`; non-positive/too-narrow skipped). Field absent → widths untouched.
- Original sheets absent from payload → `DeleteSheet`.
- **New-file save**: no source file exists (doc.Path=="" and nothing imported and savePath doesn't exist) → `excelize.NewFile()`, rename "Sheet1" to first payload sheet's name, then proceed. (Enables 新建按钮 → save-as.)
- Then `SaveAs(savePath)`/`Save`.
- docx load: unzip `word/document.xml` (and `word/numbering.xml` / `word/styles.xml`), etree-parse `w:body` children in order → Blocks. `w:p`: pStyle from `w:pPr/w:pStyle/@w:val`, List + ListType (`"bullet"`/`"ordered"`) from `w:numPr`, non-list paragraph indent `Level` from `w:ind/@w:left`, `LineHeight` from `w:spacing/@w:line`, `Hr` from empty paragraph with `w:pBdr/w:bottom`, Segs from `w:r` runs (`w:rPr` b/i/u/strike/sz/color/shd/highlight + `w:t` text, `w:br` → "\n", `w:tab` → "\t"). `w:tbl`: `w:tr`→`w:tc`→concat paragraph texts per cell.
- docx save: same zip out (or minimal in-memory `.docx` package when saving a brand-new blank docx, ensuring `word/numbering.xml` has ordered `numId="2"` when `listType=="ordered"` is used); for each top-level `w:p`/`w:tbl` matched by `Orig` index to payload blocks: keep existing `w:pPr`, update `w:pStyle`/`w:jc`/`w:numPr`/`w:ind`/`w:spacing`/`w:pBdr`, replace `w:r` runs from `Segs` (preserving unmanaged base `w:rPr` while setting `w:b`/`w:i`/`w:u`/`w:strike`/`w:sz`/`w:szCs`/`w:color`/`w:shd`, falling back to single-run `Text` when `Segs` is empty). Blocks with `Orig:-1` append new `<w:p>` / `<w:tbl>` with applied style/runs/borders. Original blocks missing from payload → remove element. Tables: update/add/remove `w:tr` and `w:tc` cells to match payload `Rows`. `w:sectPr` always stays last in body.
- md load/save (`.md` / `.markdown`): load strips leading UTF-8 BOM (`\xEF\xBB\xBF`) and normalizes `\r\n` and `\r` to `\n` into `Doc.Markdown`; save writes `Doc.Markdown` atomically via temp file + chmod (preserving existing file mode, default `0o644`) + rename.

## HTTP API (package `server` in `internal/server`)

All under same origin as the embedded UI. JSON in/out. Errors: `{"error":"msg"}` + 400/500.

| Method | Path | Body → Response |
|---|---|---|
| GET | `/api/state` | → `Doc \| {doc:null}` — currently open doc |
| GET | `/api/pending-opens` | → `{"paths":[...]}` — atomically drains OS open-document paths queued by macOS Finder launch/reopen |
| GET | `/api/prefs` | → `{theme, zoom, recent}` — user prefs & existing recent files (max 20) |
| POST | `/api/prefs` | `{theme?, zoom?}` → updated `Prefs` |
| POST | `/api/recent/remove` | `{path?, all?}` → updated `Prefs` |
| POST | `/api/reveal` | `{path}` → `{}` — reveals local file in OS file manager |
| POST | `/api/title` | `{title}` → `{}` — updates native window title via `hooks.SetTitle` |
| POST | `/api/spawn` | `{path}` or `{import:true,path}` or `{blank:true,kind?:"xlsx"\|"docx"\|"md"}` → `{}` — launches a NEW app instance/window (multi-window = multi-process). Headless → `{url:"/"}` for `window.open`. |
| POST | `/api/import-temp?name=x` | raw bytes → `{path}` — writes dropped-file bytes to temp dir so another instance can open them (`--import` flag ⇒ opened with Path "" ⇒ save-as required) |
| POST | `/api/dialog-open` | `{pickOnly?:bool}` — runs NSOpenPanel on the UI thread (webview `Dispatch`). Default: loads chosen file → `Doc`. pickOnly → `{path}` without loading. `{cancelled:true}` on cancel |
| POST | `/api/open` | `{path}` → `Doc` |
| POST | `/api/open-bytes?name=x.xlsx` | raw bytes → `Doc` (Path:"" ⇒ save requires save-as) |
| POST | `/api/dialog-save-as?name=x.xlsx` | → `{path}` or `{cancelled:true}` |
| POST | `/api/save` | full `Doc` payload → `{name, path}`; uses known Path, else `{needPath:true}` |
| POST | `/api/save-to` | `{path, doc}` → `{name, path}` |
| GET | `/api/clipboard` | → `{text}` via `pbpaste` |
| POST | `/api/clipboard` | `{text}` via `pbcopy` |
| POST | `/api/quit` | → terminate app |

Server keeps `state{kind, path}` for the open doc and persists prefs/recents in `UserConfigDir()/goffice/prefs.json`. Server constructor takes `dispatch func(func())` so dialogs run on the GUI thread (pass `w.Dispatch`; for `--serve` headless mode pass direct-run func and make dialogs return `{error:"no window"}` — but in serve mode dialog-open can instead accept `{path}` already provided by frontend).

`main.go`: flags `--serve :PORT` (dev: server only, print URL); `--new` → start with a blank xlsx doc (`office.BlankXLSX()`); `--new-docx` → start with a blank docx doc (`office.BlankDOCX()`); `--new-md` → start with a blank markdown doc (`office.BlankMD()`); `--import PATH` → load PATH but set `Doc.Path=""` (temp-imported file, save-as required); else first non-flag arg = path to open. Normal mode: server on `127.0.0.1:0`, webview (title "GOffice", ~1280x840), `Navigate`, `Run()`. `server.New` takes the already-built `*office.Doc` (or nil). Embed `web/dist` with `embed.FS`.

Spawn rules (server): find enclosing `.app` bundle by walking up from `os.Executable()` (dir containing `Contents/Info.plist`); bundle found → `open -na <bundle> --args <argv>`; else `exec` self with same argv. argv: blank+docx→`--new-docx`; blank+md→`--new-md`; blank→`--new`; import→`--import <path>`; plain→`<path>`.

Multi-tab rule (frontend): 打开/拖入/新建/历史打开文件 open documents as tabs inside the current window, deduplicating by file path (opening an already-open path switches to its existing tab); `+`/`⌘T` may open multiple `"新标签页"` Start Tabs (opening a file replaces only the active Start Tab); closing the last tab returns to the welcome screen (`/api/spawn` remains available on the backend).

## Frontend ↔ backend notes

- Open flow: button/Cmd+O → `/api/dialog-open` → render Doc. Drag-drop a file → FileReader bytes → `/api/open-bytes?name=...`.
- xlsx render: per-sheet tab bar; jspreadsheet instance rebuilt on tab switch: `data` = `Cells.map(r=>r.map(c=>c.v))`, `style` map `"A1":"css"` from CellStyle, `mergeCells` `{A1:[cs,rs]}`, `colWidths`, freeze via `freezeRows/freezeColumns` opts if supported else skip. Mark dirty on `onchange`.
- xlsx save: for each touched sheet collect `getData()` → `Doc{kind,path,sheets:[{name,cells:[[{v}]]}]}` → `/api/save` (or save-as when path=="").
- Clipboard: Cmd+C builds TSV of jspreadsheet selection → `/api/clipboard` POST; Cmd+V → GET text → TSV-parse → `setValue` cells from selected cell. `e.preventDefault()` both. (WKWebView may lack Edit menu; `⌘A` is bridged in JS alongside `⌘C/X/V`.)
- docx render: one contenteditable container; p blocks → `<h1..h6>`/`<p>` (map style: `Heading1..6`, `Title`), `data-orig=N`; segs → `<b>/<i>/<u>` spans; tables → contenteditable `<table>`; list=true → CSS bullet. Save: walk children → Blocks (`orig` from attr, -1 if absent; text=innerText; table rows from cells).
- .xls/.doc → backend returns error; frontend shows it in a toast/status line.
