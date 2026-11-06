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

// "B2" -> [col, row] (0-based) or null
export function parseCellName(s: string): [number, number] | null {
  const m = /^([A-Za-z]{1,3})([0-9]{1,7})$/.exec(s.trim());
  if (!m) return null;
  let x = 0;
  for (const ch of m[1]!.toUpperCase()) x = x * 26 + (ch.charCodeAt(0) - 64);
  const y = parseInt(m[2]!, 10);
  if (y < 1) return null;
  return [x - 1, y - 1];
}

const NUMERIC = /^-?[\d,.]+%?$/;
export const looksNumeric = (v: string): boolean => NUMERIC.test(v.trim());

export function styleCss(s: CellStyle): string {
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

// inverse of styleCss: parse an inline css string back into a CellStyle
export function cssToCellStyle(css: string): CellStyle | undefined {
  const s: CellStyle = {};
  for (const part of css.split(";")) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    const v = part.slice(i + 1).trim();
    if (!v) continue;
    switch (k) {
      case "font-weight":
        if (v === "bold" || v === "bolder" || (/^\d+$/.test(v) && +v >= 600)) s.b = true;
        break;
      case "font-style":
        if (v !== "normal") s.i = true;
        break;
      case "text-decoration":
      case "text-decoration-line":
        if (v.includes("underline")) s.u = true;
        break;
      case "font-size": {
        const m = /^([\d.]+)(pt|px)$/.exec(v);
        if (m) s.sz = m[2] === "px" ? Math.round(+m[1]! * 75) / 100 : +m[1]!;
        break;
      }
      case "color":
        s.c = v;
        break;
      case "background-color":
        if (v !== "transparent" && !/^rgba\(0,\s*0,\s*0,\s*0\)$/.test(v)) s.bg = v;
        break;
      case "text-align":
        if (v === "left" || v === "center" || v === "right") s.al = v;
        break;
      case "white-space":
        if (v === "pre-wrap") s.w = true;
        break;
    }
  }
  return Object.keys(s).length ? s : undefined;
}

// display css for a cell: CellStyle props + auto right-align for numbers that
// have no explicit alignment (display only — never written to store.sheetStyle)
function cellCss(cs: CellStyle | undefined, v: string, full: boolean): string {
  let c = full
    ? `font-weight:${cs?.b ? "bold" : ""};font-style:${cs?.i ? "italic" : ""};` +
      `text-decoration:${cs?.u ? "underline" : ""};color:${cs?.c ?? ""};` +
      `background-color:${cs?.bg ?? ""};` +
      `text-align:${cs?.al ?? (looksNumeric(v) ? "right" : "")};`
    : styleCss(cs ?? {});
  if (!full && cs?.al === undefined && looksNumeric(v)) c += "text-align:right;";
  if (full) {
    if (cs?.sz) c += `font-size:${cs.sz}pt;`;
    if (cs?.w) c += "white-space:pre-wrap;";
  }
  return c;
}

export function cellStyleAt(sheet: number, r: number, c: number): CellStyle | undefined {
  return store.sheetStyle[sheet]?.[r]?.[c];
}

function writeStyle(sheet: number, r: number, c: number, cs: CellStyle | undefined): void {
  const grid = store.sheetStyle[sheet];
  if (!grid) return;
  while (grid.length <= r) grid.push([]);
  const row = grid[r]!;
  while (row.length <= c) row.push(undefined);
  row[c] = cs;
}

export interface SheetHooks {
  onMutate(): void;
  onSelect(x1: number, y1: number, x2: number, y2: number): void;
  // selection style state may have changed without a selection move
  onStyleSync(): void;
}

export interface SheetHandle {
  inst: Inst;
  applyStyle(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    patch: Partial<CellStyle>
  ): void;
  sync(): void;
  destroy(): void;
}

// normalized current selection [x1,y1,x2,y2]
export function selRange(inst: Inst): [number, number, number, number] | null {
  const s = inst.selectedCell;
  if (!s) return null;
  const a = [+s[0], +s[1], +s[2], +s[3]];
  return [
    Math.min(a[0]!, a[2]!),
    Math.min(a[1]!, a[3]!),
    Math.max(a[0]!, a[2]!),
    Math.max(a[1]!, a[3]!),
  ];
}

export function mountSheet(
  container: HTMLElement,
  idx: number,
  hooks: SheetHooks
): SheetHandle {
  const sheet = store.doc!.sheets![idx]!;
  const data = store.sheetData[idx]!.map((r) => r.slice());
  const grid = store.sheetStyle[idx]!;
  const nrows = Math.max(data.length, 1);
  const ncols = Math.max(1, ...data.map((r) => r.length));

  const style: Record<string, string> = {};
  data.forEach((row, r) =>
    row.forEach((v, c) => {
      const css = cellCss(grid[r]?.[c], v, false);
      if (css) style[`${colName(c)}${r + 1}`] = css;
    })
  );
  grid.forEach((row, r) =>
    row.forEach((cs, c) => {
      if (cs && !style[`${colName(c)}${r + 1}`]) {
        const css = cellCss(cs, data[r]?.[c] ?? "", false);
        if (css) style[`${colName(c)}${r + 1}`] = css;
      }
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
  let applying = 0; // >0 while our own setStyle calls run (grid already updated)

  // re-read a changed cell's inline css back into store.sheetStyle
  function pullStyles(
    ref: string | Record<string, string | string[]> | HTMLTableCellElement[]
  ): void {
    const names = new Set<string>();
    if (typeof ref === "string") names.add(ref);
    else if (Array.isArray(ref)) {
      for (const td of ref) {
        const x = td.getAttribute("data-x");
        const y = td.getAttribute("data-y");
        if (x !== null && y !== null) names.add(`${colName(+x)}${+y + 1}`);
      }
    } else if (ref && typeof ref === "object") {
      for (const k of Object.keys(ref)) names.add(k);
    }
    for (const name of names) {
      const pos = parseCellName(name);
      if (!pos) continue;
      try {
        const css = (inst!.getStyle(name) as string) ?? "";
        writeStyle(idx, pos[1], pos[0], cssToCellStyle(css));
      } catch {
        /* cell outside current grid */
      }
    }
  }

  inst = jspreadsheet(el, {
    data,
    minDimensions: [Math.max(ncols, 26), Math.max(nrows, 100)],
    lazyLoading: false,
    tableOverflow: true,
    tableWidth: "100%",
    tableHeight: `${container.clientHeight || 400}px`,
    mergeCells,
    style,
    // NOTE: jspreadsheet copies options via hasOwnProperty — passing an
    // explicit undefined overwrites the default and crashes; omit instead
    ...(sheet.colWidths ? { colWidths: sheet.colWidths } : {}),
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
        inst?.updateSelectionFromCoords(0, 0, 0, 0);
      }, 0);
    },
    onselection: (_el, x1, y1, x2, y2) => {
      hooks.onSelect(+x1, +y1, +x2, +y2);
    },
    onchangestyle: (ref) => {
      if (!ready) return;
      if (applying) {
        hooks.onStyleSync();
        return;
      }
      pullStyles(ref);
      hooks.onStyleSync();
      mutate();
    },
    onchange: mutate,
    onpaste: mutate,
    oninsertrow: (_el, rowIndex, n, _cells, insertBefore) => {
      // keep store.sheetStyle rows aligned with the grid (sheetData re-syncs itself)
      const g = store.sheetStyle[idx];
      const at = insertBefore ? +rowIndex : +rowIndex + 1;
      if (g) g.splice(at, 0, ...Array.from({ length: +n }, () => []));
      mutate();
    },
    ondeleterow: (_el, rowIndex, n) => {
      const g = store.sheetStyle[idx];
      if (g) g.splice(+rowIndex, +n);
      mutate();
    },
    oninsertcolumn: (_el, colIndex, n, _cells, insertBefore) => {
      const at = insertBefore ? +colIndex : +colIndex + 1;
      for (const row of store.sheetStyle[idx] ?? [])
        row.splice(at, 0, ...Array.from({ length: +n }, () => undefined));
      mutate();
    },
    ondeletecolumn: (_el, colIndex, n) => {
      for (const row of store.sheetStyle[idx] ?? []) row.splice(+colIndex, +n);
      mutate();
    },
    onmoverow: (_el, from, to) => {
      const g = store.sheetStyle[idx];
      if (g) {
        const [r] = g.splice(+from, 1);
        if (r) g.splice(+to, 0, r);
      }
      mutate();
    },
    onmovecolumn: (_el, from, to) => {
      for (const row of store.sheetStyle[idx] ?? []) {
        if (+from < row.length) {
          const [c] = row.splice(+from, 1);
          row.splice(+to, 0, c);
        }
      }
      mutate();
    },
    onsort: mutate,
    onundo: mutate,
    onredo: mutate,
    onmerge: mutate,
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
    hooks.onMutate();
  }

  // apply a CellStyle patch to every cell in the range; grid is source of
  // truth, full managed css (with empties to clear) is pushed in one call
  function applyStyle(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    patch: Partial<CellStyle>
  ): void {
    if (!inst) return;
    const cssMap: Record<string, string> = {};
    for (let r = Math.min(y1, y2); r <= Math.max(y1, y2); r++) {
      for (let c = Math.min(x1, x2); c <= Math.max(x1, x2); c++) {
        const next: CellStyle = { ...(cellStyleAt(idx, r, c) ?? {}), ...patch };
        for (const k of Object.keys(next) as (keyof CellStyle)[]) {
          const v = next[k];
          if (v === undefined || v === false || v === "") delete next[k];
        }
        writeStyle(idx, r, c, Object.keys(next).length ? next : undefined);
        cssMap[`${colName(c)}${r + 1}`] = cellCss(
          next,
          store.sheetData[idx]?.[r]?.[c] ?? "",
          true
        );
      }
    }
    applying++;
    try {
      inst.setStyle(cssMap, null, null, true);
    } finally {
      applying--;
    }
  }

  return {
    get inst() {
      return inst!;
    },
    sync,
    applyStyle,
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
