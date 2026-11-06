import jspreadsheet from "jspreadsheet-ce";
import type { CellStyle } from "./api";
import { store } from "./store";

export type Inst = jspreadsheet.JspreadsheetInstance;

// 0 -> "A", 26 -> "AA"
export function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  }
  return s;
}

function styleCss(s: CellStyle): string {
  let c = "";
  if (s.b) c += "font-weight:bold;";
  if (s.i) c += "font-style:italic;";
  if (s.u) c += "text-decoration:underline;";
  if (s.sz) c += `font-size:${s.sz}pt;`;
  if (s.c) c += `color:${s.c};`;
  if (s.bg) c += `background-color:${s.bg};`;
  if (s.al) c += `text-align:${s.al};`;
  if (s.w) c += "white-space:pre-wrap;";
  return c;
}

export interface SheetHandle {
  inst: Inst;
  sync(): void;
  destroy(): void;
}

export function mountSheet(
  container: HTMLElement,
  idx: number,
  onMutate: () => void
): SheetHandle {
  const sheet = store.doc!.sheets![idx]!;
  const data = store.sheetData[idx]!.map((r) => r.slice());
  const nrows = Math.max(data.length, 1);
  const ncols = Math.max(1, ...data.map((r) => r.length));

  const style: Record<string, string> = {};
  sheet.cells.forEach((row, r) =>
    row.forEach((cell, c) => {
      const css = cell?.s ? styleCss(cell.s) : "";
      if (css) style[`${colName(c)}${r + 1}`] = css;
    })
  );

  const mergeCells: Record<string, [number, number]> = {};
  for (const m of sheet.merges ?? []) {
    if (m.cs > 1 || m.rs > 1) mergeCells[`${colName(m.c)}${m.r + 1}`] = [m.cs, m.rs];
  }

  const el = document.createElement("div");
  el.className = "sheet-mount";
  container.appendChild(el);

  let inst: Inst | null = null;
  let ready = false; // formula eval etc. fire change events during init; ignore until onload
  inst = jspreadsheet(el, {
    data,
    minDimensions: [Math.max(ncols, 10), Math.max(nrows, 50)],
    tableOverflow: true,
    tableWidth: "100%",
    tableHeight: `${container.clientHeight || 400}px`,
    mergeCells,
    style,
    colWidths: sheet.colWidths,
    freezeColumns: sheet.freezeCol || 0, // CE: no freezeRows option
    defaultColWidth: 80,
    defaultColAlign: "left",
    textOverflow: true,
    allowInsertRow: true,
    allowInsertColumn: true,
    allowDeleteRow: true,
    allowDeleteColumn: true,
    // contextMenu: omitted -> built-in default menu
    onload: () => {
      // onchangestyle etc. still fire synchronously after onload during init
      setTimeout(() => {
        ready = true;
      }, 0);
    },
    onchange: mutate,
    onpaste: mutate,
    oninsertrow: mutate,
    ondeleterow: mutate,
    oninsertcolumn: mutate,
    ondeletecolumn: mutate,
    onmoverow: mutate,
    onmovecolumn: mutate,
    onsort: mutate,
    onundo: mutate,
    onredo: mutate,
    onmerge: mutate,
    onchangestyle: mutate,
  });

  function sync(): void {
    if (!inst) return;
    store.sheetData[idx] = inst
      .getData()
      .map((r) => r.map((v) => (v === null || v === undefined ? "" : String(v))));
  }

  function mutate(): void {
    if (!ready) return;
    sync();
    onMutate();
  }

  return {
    get inst() {
      return inst!;
    },
    sync,
    destroy() {
      sync();
      inst?.destroy();
      el.remove();
    },
  };
}

/* ---- clipboard TSV helpers ---- */

function tsvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /["\t\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function selectionTSV(inst: Inst): string | null {
  if (!inst.selectedCell) return null;
  const d = inst.getData(true);
  if (!d.length) return null;
  return d.map((r) => r.map(tsvCell).join("\t")).join("\n");
}

export function clearSelection(inst: Inst): void {
  const sel = inst.selectedCell;
  if (!sel) return;
  const cells: { x: number; y: number; newValue: string }[] = [];
  for (let y = +sel[1]; y <= +sel[3]; y++)
    for (let x = +sel[0]; x <= +sel[2]; x++) cells.push({ x, y, newValue: "" });
  if (cells.length) inst.setValue(cells);
}

export function parseTSV(text: string): string[][] {
  const rows: string[][] = [[]];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQ = false;
      } else cur += ch;
    } else if (ch === '"' && cur === "") inQ = true;
    else if (ch === "\t") {
      rows[rows.length - 1]!.push(cur);
      cur = "";
    } else if (ch === "\n") {
      rows[rows.length - 1]!.push(cur);
      cur = "";
      rows.push([]);
    } else if (ch !== "\r") cur += ch;
  }
  rows[rows.length - 1]!.push(cur);
  if (rows.length > 1 && rows[rows.length - 1]!.every((v) => v === "")) rows.pop();
  return rows;
}

export function pasteTSV(inst: Inst, text: string): void {
  const sel = inst.selectedCell;
  if (!sel) return;
  const x0 = +sel[0];
  const y0 = +sel[1];
  const cells = parseTSV(text).flatMap((r, dy) =>
    r.map((v, dx) => ({ x: x0 + dx, y: y0 + dy, newValue: v }))
  );
  if (cells.length) inst.setValue(cells);
}
