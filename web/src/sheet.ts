import jspreadsheet from "jspreadsheet-ce";
import type { CellStyle, Merge } from "./api";
import type { FindTarget } from "./find";
import type { DocTab } from "./store";
import {
  LARGE_SHEET_ROW_THRESHOLD,
  SHEET_PAGE_SIZE,
  compareSortValues,
  createSheetPager,
  maxRowWidth,
  sortSheetRows,
  type PagerHandle,
} from "./sheetWindow";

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

const NUMERIC = /^[¥$€]?-?[¥$€]?\s*(?:\d[\d,.]*|\.\d+)%?$/;
export const looksNumeric = (v: string): boolean => NUMERIC.test(v.trim());

/* ---- auto contrast (display only — never written to tab.sheetStyle) ---- */
// Cells authored on a white Excel canvas arrive without font color (implicit
// black) or without fill (implicit white). Rendering them on a themed canvas
// — especially a dark one — produces invisible text: white fill + light theme
// fg, dark font + dark cells. For display we therefore substitute the missing
// half of the fg/bg pair, picking whichever side keeps the authored color.
const AUTO_TXT_DARK = "#1f2328";
const AUTO_TXT_LIGHT = "#f4f4f6";
const AUTO_BG_LIGHT = "#ffffff";
const AUTO_BG_DARK = "#34343a";
const MIN_CONTRAST = 2.5;

function parseColor(c: string): [number, number, number] | null {
  let s = c.trim().toLowerCase();
  if (s.startsWith("#")) {
    s = s.slice(1);
    if (s.length === 3)
      s = s
        .split("")
        .map((ch) => ch + ch)
        .join("");
    if (s.length === 8) s = s.slice(0, 6); // #rrggbbaa → drop alpha
    if (s.length !== 6 || /[^0-9a-f]/.test(s)) return null;
    return [
      parseInt(s.slice(0, 2), 16),
      parseInt(s.slice(2, 4), 16),
      parseInt(s.slice(4, 6), 16),
    ];
  }
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(s);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// "#rrggbb" canonical form for comparing authored vs injected colors
function normColor(c: string | undefined): string | undefined {
  if (!c) return undefined;
  const p = parseColor(c);
  return p
    ? "#" + p.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")
    : c.toLowerCase();
}

function luminance([r, g, b]: [number, number, number]): number {
  const f = (v: number): number => {
    const u = v / 255;
    return u <= 0.03928 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

const CONTRAST_CACHE_MAX = 512;
const contrastCache = new Map<string, number>();
const readableFgCache = new Map<string, string>();
const readableBgCache = new Map<string, string>();

function getThemeCacheKey(): string {
  if (typeof document === "undefined") return "";
  const root = document.documentElement;
  return `${root.getAttribute("data-theme") ?? ""}|${root.className}`;
}

function setCappedCache<V>(map: Map<string, V>, key: string, val: V): V {
  if (map.size >= CONTRAST_CACHE_MAX) map.clear();
  map.set(key, val);
  return val;
}

export function contrastRatio(a: string, b: string): number {
  const key = `${a}|${b}`;
  const cached = contrastCache.get(key);
  if (cached !== undefined) return cached;
  const pa = parseColor(a);
  const pb = parseColor(b);
  if (!pa || !pb) return setCappedCache(contrastCache, key, 21);
  const la = luminance(pa);
  const lb = luminance(pb);
  return setCappedCache(
    contrastCache,
    key,
    (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
  );
}

// text color for a filled cell whose font color is unset
export function readableFg(bg: string): string {
  const key = `${getThemeCacheKey()}|${bg}`;
  const cached = readableFgCache.get(key);
  if (cached !== undefined) return cached;
  const val =
    contrastRatio(AUTO_TXT_LIGHT, bg) > contrastRatio(AUTO_TXT_DARK, bg)
      ? AUTO_TXT_LIGHT
      : AUTO_TXT_DARK;
  return setCappedCache(readableFgCache, key, val);
}

// fill for colored text that would be unreadable on the canvas
function readableBg(fg: string): string {
  const key = `${getThemeCacheKey()}|${fg}`;
  const cached = readableBgCache.get(key);
  if (cached !== undefined) return cached;
  const val =
    contrastRatio(AUTO_BG_LIGHT, fg) >= contrastRatio(AUTO_BG_DARK, fg)
      ? AUTO_BG_LIGHT
      : AUTO_BG_DARK;
  return setCappedCache(readableBgCache, key, val);
}

export type BorderPreset = "all" | "none" | "bottom" | "thick-bottom" | "outer";
export type NumFmtAction =
  | "general"
  | "comma0"
  | "comma2"
  | "percent1"
  | "currency2"
  | "inc-dec"
  | "dec-dec";
export type AutoSumFn = "SUM" | "AVERAGE" | "COUNT" | "MAX" | "MIN";

const USER_BORDER_1 = "1px solid var(--grid-user-border)";
const USER_BORDER_2 = "2px solid var(--grid-user-border)";

type SideKey = "t" | "r" | "b" | "l";
const SIDE_KEYS: readonly SideKey[] = ["t", "r", "b", "l"];

function textDecorationValue(u?: boolean, st?: boolean): string {
  if (u && st) return "underline line-through";
  if (u) return "underline";
  if (st) return "line-through";
  return "";
}

function normVa(va: string | undefined): string {
  if (va === "center") return "middle";
  if (va === "top" || va === "middle" || va === "bottom") return va;
  return "";
}

function borderCss(bd: string | undefined, full: boolean): string {
  const active = bd && bd !== "none" ? bd : "";
  const hasT = active.includes("t");
  const hasBThick = active.includes("B");
  const hasB = hasBThick || active.includes("b");
  const hasL = active.includes("l");
  const hasR = active.includes("r");

  let css = "";
  if (hasT) css += `border-top:${USER_BORDER_1};`;
  else if (full) css += "border-top:;";

  if (hasR) css += `border-right:${USER_BORDER_1};`;
  else if (full) css += "border-right:;";

  if (hasBThick) css += `border-bottom:${USER_BORDER_2};`;
  else if (hasB) css += `border-bottom:${USER_BORDER_1};`;
  else if (full) css += "border-bottom:;";

  if (hasL) css += `border-left:${USER_BORDER_1};`;
  else if (full) css += "border-left:;";

  return css;
}

function expandBox4(v: string): [string, string, string, string] {
  const parts = v.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const a = parts[0] ?? "";
  const b = parts[1] ?? a;
  const c = parts[2] ?? a;
  const d = parts[3] ?? b;
  return [a, b, c, d];
}

function isBorderNoneVal(v: string): boolean {
  const lv = v.trim().toLowerCase();
  if (!lv || lv === "none" || lv === "hidden" || lv === "0" || lv === "0px") {
    return true;
  }
  return lv
    .split(/\s+/)
    .some((t) => t === "none" || t === "hidden" || t === "0" || t === "0px" || t === "0pt");
}

function isZeroWidthVal(v: string): boolean {
  const lv = v.trim().toLowerCase();
  return lv === "0" || lv === "0px" || lv === "0pt";
}

function isThickBorderVal(v: string): boolean {
  const lv = v.trim().toLowerCase();
  for (const tok of lv.split(/\s+/)) {
    if (tok === "thick") return true;
    const m = /^(\d+(?:\.\d+)?)(px|pt)$/.exec(tok);
    if (m) {
      const n = Number(m[1]);
      if ((m[2] === "px" && n >= 2) || (m[2] === "pt" && n >= 1.5)) return true;
    }
  }
  return false;
}

function mergeBd(existing: string | undefined, add: string, remove = ""): string {
  const cur = existing && existing !== "none" ? existing : "";
  const chars = new Set(cur.split(""));
  for (const ch of remove) chars.delete(ch);
  for (const ch of add) chars.add(ch);
  let out = "";
  if (chars.has("t")) out += "t";
  if (chars.has("B")) out += "B";
  else if (chars.has("b")) out += "b";
  if (chars.has("l")) out += "l";
  if (chars.has("r")) out += "r";
  return out;
}

function parseNumericValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("=")) return null;
  const isPct = trimmed.endsWith("%");
  const body = (isPct ? trimmed.slice(0, -1) : trimmed).replace(/[¥$€,\s]/g, "");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(body)) return null;
  const n = Number(body);
  if (!Number.isFinite(n)) return null;
  return isPct ? n / 100 : n;
}

function cleanZero(n: number, decimals: number): number {
  if (n === 0) return 0;
  return Math.abs(Number(n.toFixed(decimals))) === 0 ? 0 : n;
}

const NUM_FMT_CACHE = new Map<string, Intl.NumberFormat>();

function getNumFormatter(decimals: number, useComma: boolean): Intl.NumberFormat {
  const key = `${decimals}|${useComma ? 1 : 0}`;
  let fmt = NUM_FMT_CACHE.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping: useComma,
    });
    NUM_FMT_CACHE.set(key, fmt);
  }
  return fmt;
}

function formatWithSpec(
  num: number,
  decimals: number,
  prefix: string,
  useComma: boolean,
  isPct: boolean
): string {
  const scaled = isPct ? num * 100 : num;
  const val = cleanZero(scaled, decimals);
  const sign = val < 0 ? "-" : "";
  const abs = Math.abs(val);
  const formatted = getNumFormatter(decimals, useComma).format(abs);
  return `${sign}${prefix}${formatted}${isPct ? "%" : ""}`;
}

function detectDecState(
  curNf: string | undefined,
  curText: string
): { decimals: number; prefix: string; useComma: boolean; isPct: boolean } {
  const nf = curNf ?? "";
  const trimmed = curText.trim();
  const isGeneralOrEmpty = !nf || nf.toLowerCase() === "general";

  const prefix = nf.includes("¥")
    ? "¥"
    : nf.includes("$")
      ? "$"
      : nf.includes("€")
        ? "€"
        : isGeneralOrEmpty
          ? (/[¥$€]/.exec(trimmed)?.[0] ?? "")
          : "";
  const isPct = nf.includes("%") || (isGeneralOrEmpty && trimmed.endsWith("%"));
  const useComma =
    nf.includes(",") || (isGeneralOrEmpty && trimmed.includes(","));

  let decimals: number;
  if (!isGeneralOrEmpty) {
    const m = /\.([0#]+)/.exec(nf);
    if (m) {
      decimals = m[1]!.length;
    } else if (/[0#]/.test(nf)) {
      decimals = 0;
    } else {
      decimals = isPct ? 1 : 2;
    }
  } else {
    const body = (trimmed.endsWith("%") ? trimmed.slice(0, -1) : trimmed).replace(
      /[¥$€,\s]/g,
      ""
    );
    const dot = body.indexOf(".");
    if (dot >= 0) {
      const frac = body.slice(dot + 1).replace(/[eE].*$/, "");
      decimals = frac.length;
    } else if (/^[+-]?\d+$/.test(body)) {
      decimals = 0;
    } else {
      decimals = isPct ? 1 : 2;
    }
  }
  return {
    decimals: Math.max(0, Math.min(6, decimals)),
    prefix,
    useComma,
    isPct,
  };
}

function buildNfPattern(
  decimals: number,
  prefix: string,
  useComma: boolean,
  isPct: boolean
): string {
  const intPart = useComma ? "#,##0" : "0";
  const fracPart = decimals > 0 ? "." + "0".repeat(decimals) : "";
  return `${prefix}${intPart}${fracPart}${isPct ? "%" : ""}`;
}

export function styleCss(s: CellStyle): string {
  let c = "";
  if (s.b) c += "font-weight:bold;";
  if (s.i) c += "font-style:italic;";
  const td = textDecorationValue(s.u, s.st);
  if (td) c += `text-decoration:${td};`;
  if (s.sz) c += `font-size:${s.sz}pt;`;
  if (s.c) c += `color:${s.c};`;
  if (s.bg) c += `background-color:${s.bg};`;
  if (s.al) c += `text-align:${s.al};`;
  const va = normVa(s.va);
  if (va) c += `vertical-align:${va};`;
  if (s.w) c += "white-space:pre-wrap;";
  c += borderCss(s.bd, false);
  return c;
}

// inverse of styleCss: parse an inline css string back into a CellStyle
export function cssToCellStyle(css: string): CellStyle | undefined {
  const s: CellStyle = {};
  const sideDirect: Partial<Record<SideKey, { active: boolean; thick: boolean }>> = {};
  const sideStyle: Partial<Record<SideKey, string>> = {};
  const sideWidth: Partial<Record<SideKey, string>> = {};

  for (const part of css.split(";")) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    const v = part.slice(i + 1).trim();
    if (!v) continue;
    const lv = v.toLowerCase();
    switch (k) {
      case "font-weight":
        if (lv === "bold" || lv === "bolder" || (/^\d+$/.test(lv) && +lv >= 600))
          s.b = true;
        break;
      case "font-style":
        if (lv !== "normal") s.i = true;
        break;
      case "text-decoration":
      case "text-decoration-line":
        if (lv.includes("underline")) s.u = true;
        if (lv.includes("line-through")) s.st = true;
        break;
      case "font-size": {
        const m = /^([\d.]+)(pt|px)$/.exec(lv);
        if (m) s.sz = m[2] === "px" ? Math.round(+m[1]! * 75) / 100 : +m[1]!;
        break;
      }
      case "color":
        s.c = normColor(v) ?? v;
        break;
      case "background-color":
        if (lv !== "transparent" && !/^rgba\(0,\s*0,\s*0,\s*0\)$/.test(lv))
          s.bg = normColor(v) ?? v;
        break;
      case "text-align":
        if (lv === "left" || lv === "center" || lv === "right") s.al = lv;
        break;
      case "vertical-align":
        if (lv === "top" || lv === "middle" || lv === "bottom") s.va = lv;
        else if (lv === "center") s.va = "middle";
        break;
      case "white-space":
        if (lv === "pre-wrap") s.w = true;
        break;
      case "border": {
        const info = { active: !isBorderNoneVal(v), thick: isThickBorderVal(v) };
        for (const sk of SIDE_KEYS) {
          sideDirect[sk] = { ...info };
          delete sideStyle[sk];
          delete sideWidth[sk];
        }
        break;
      }
      case "border-top":
      case "border-right":
      case "border-bottom":
      case "border-left": {
        const sk: SideKey =
          k === "border-top"
            ? "t"
            : k === "border-right"
              ? "r"
              : k === "border-bottom"
                ? "b"
                : "l";
        sideDirect[sk] = { active: !isBorderNoneVal(v), thick: isThickBorderVal(v) };
        delete sideStyle[sk];
        delete sideWidth[sk];
        break;
      }
      case "border-style": {
        const vals = expandBox4(v);
        SIDE_KEYS.forEach((sk, idx) => {
          sideStyle[sk] = vals[idx]!;
        });
        break;
      }
      case "border-width": {
        const vals = expandBox4(v);
        SIDE_KEYS.forEach((sk, idx) => {
          sideWidth[sk] = vals[idx]!;
        });
        break;
      }
      case "border-top-style":
        sideStyle.t = lv;
        break;
      case "border-right-style":
        sideStyle.r = lv;
        break;
      case "border-bottom-style":
        sideStyle.b = lv;
        break;
      case "border-left-style":
        sideStyle.l = lv;
        break;
      case "border-top-width":
        sideWidth.t = lv;
        break;
      case "border-right-width":
        sideWidth.r = lv;
        break;
      case "border-bottom-width":
        sideWidth.b = lv;
        break;
      case "border-left-width":
        sideWidth.l = lv;
        break;
    }
  }

  const activeSide = (sk: SideKey): { active: boolean; thick: boolean } => {
    let active = sideDirect[sk]?.active ?? false;
    let thick = sideDirect[sk]?.thick ?? false;
    const st = sideStyle[sk];
    if (st !== undefined) active = st !== "none" && st !== "hidden";
    const sw = sideWidth[sk];
    if (sw !== undefined) {
      if (isZeroWidthVal(sw)) {
        active = false;
        thick = false;
      } else {
        thick = isThickBorderVal(sw);
      }
    }
    return { active, thick };
  };

  const t = activeSide("t");
  const b = activeSide("b");
  const l = activeSide("l");
  const r = activeSide("r");
  let bd = "";
  if (t.active) bd += "t";
  if (b.active) bd += b.thick ? "B" : "b";
  if (l.active) bd += "l";
  if (r.active) bd += "r";
  if (bd) s.bd = bd;

  return Object.keys(s).length ? s : undefined;
}

// display css for a cell: CellStyle props + auto right-align for numbers that
// have no explicit alignment (display only — never written to tab.sheetStyle)
function cellCss(
  cs: CellStyle | undefined,
  v: string,
  full: boolean,
  patch?: Partial<CellStyle>
): string {
  if (patch && !full) {
    let c = "";
    if ("b" in patch) c += `font-weight:${cs?.b ? "bold" : ""};`;
    if ("i" in patch) c += `font-style:${cs?.i ? "italic" : ""};`;
    if ("u" in patch || "st" in patch) {
      c += `text-decoration:${textDecorationValue(cs?.u, cs?.st)};`;
    }
    if ("sz" in patch) c += `font-size:${cs?.sz ? `${cs.sz}pt` : ""};`;
    if ("al" in patch) {
      c += `text-align:${cs?.al ?? (looksNumeric(v) ? "right" : "")};`;
    }
    if ("va" in patch) c += `vertical-align:${normVa(cs?.va)};`;
    if ("w" in patch) c += `white-space:${cs?.w ? "pre-wrap" : ""};`;
    if ("bd" in patch) c += borderCss(cs?.bd, true);
    return c;
  }
  if (!full) {
    let c = styleCss(cs ?? {});
    if (cs?.al === undefined && looksNumeric(v)) c += "text-align:right;";
    return c;
  }
  const va = normVa(cs?.va);
  return (
    `font-weight:${cs?.b ? "bold" : ""};` +
    `font-style:${cs?.i ? "italic" : ""};` +
    `text-decoration:${textDecorationValue(cs?.u, cs?.st)};` +
    `font-size:${cs?.sz ? `${cs.sz}pt` : ""};` +
    `color:${cs?.c ?? ""};` +
    `background-color:${cs?.bg ?? ""};` +
    `text-align:${cs?.al ?? (looksNumeric(v) ? "right" : "")};` +
    `vertical-align:${va};` +
    `white-space:${cs?.w ? "pre-wrap" : ""};` +
    borderCss(cs?.bd, true)
  );
}

export function cellStyleAt(
  tab: DocTab,
  sheet: number,
  r: number,
  c: number
): CellStyle | undefined {
  return tab.sheetStyle[sheet]?.[r]?.[c];
}

function writeStyle(
  tab: DocTab,
  sheet: number,
  r: number,
  c: number,
  cs: CellStyle | undefined
): void {
  const grid = tab.sheetStyle[sheet];
  if (!grid) return;
  while (grid.length <= r) grid.push([]);
  const row = grid[r]!;
  while (row.length <= c) row.push(undefined);
  row[c] = cs;
}

function sheetPages(tab: DocTab): number[] {
  const t = tab as DocTab & { sheetPage?: number[] };
  if (!t.sheetPage) t.sheetPage = [];
  return t.sheetPage;
}

const GRID_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif';
let measureCtx: CanvasRenderingContext2D | null | undefined;

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx === undefined) {
    measureCtx = document.createElement("canvas").getContext("2d");
  }
  return measureCtx;
}

const MAX_SHEET_HISTORY = 50;

function trimHistory(target: Inst | null): void {
  if (!target) return;
  const h = target.history;
  if (!Array.isArray(h) || h.length <= MAX_SHEET_HISTORY) return;
  const excess = h.length - MAX_SHEET_HISTORY;
  h.splice(0, excess);
  target.historyIndex = Math.max(-1, target.historyIndex - excess);
}

const escapeRegExp = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface SheetHooks {
  onMutate(): void;
  onSelect(x1: number, y1: number, x2: number, y2: number): void;
  // selection style state may have changed without a selection move
  onStyleSync(): void;
  onCopy(): void;
  onCut(): void;
  onPaste(): void;
  onMergeToggle(): void;
  onClearFormat(): void;
}

export interface SheetHandle extends FindTarget {
  inst: Inst;
  readonly isWindowed: boolean;
  getRowOffset(): number;
  getCellValue(col: number, globalRow: number): string;
  setCellValue(col: number, globalRow: number, val: string): void;
  selectGlobalRange(x1: number, y1: number, x2: number, y2: number): void;
  goToPage(page: number): void;
  jumpToRow(row1Based: number): void;
  applyStyle(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    patch: Partial<CellStyle>
  ): void;
  applyBorder(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    preset: BorderPreset | (string & {})
  ): void;
  applyNumFmt(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    action: NumFmtAction | (string & {})
  ): void;
  clearStyle(x1: number, y1: number, x2: number, y2: number): void;
  setFreeze(row: number, col: number): void;
  getFreeze(): { row: number; col: number };
  sync(): void;
  // resize the grid viewport to the container height (window resized)
  fit(h: number): void;
  undo(): void;
  redo(): void;
  selectAll(): void;
  insertRowHere(before?: boolean): void;
  insertColHere(before?: boolean): void;
  deleteRowHere(): void;
  deleteColHere(): void;
  sortColumn(desc: boolean): void;
  autoSum(fn: AutoSumFn): void;
  setPainterCursor(active: boolean): void;
  autoFitColumn(col?: number): void;
  dimensions(): { rows: number; cols: number };
  destroy(opts?: { skipSync?: boolean }): void;
}

// normalized current selection [x1,y1,x2,y2]
export function selRange(inst: Inst): [number, number, number, number] | null {
  const s = inst.selectedCell;
  if (!s || s[0] == null || s[1] == null) return null;
  const x1 = +s[0];
  const y1 = +s[1];
  const x2 = s[2] != null ? +s[2] : x1;
  const y2 = s[3] != null ? +s[3] : y1;
  if ([x1, y1, x2, y2].some((n) => Number.isNaN(n))) return null;
  return [
    Math.min(x1, x2),
    Math.min(y1, y2),
    Math.max(x1, x2),
    Math.max(y1, y2),
  ];
}

function themeVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return v || fallback;
}

export function mountSheet(
  container: HTMLElement,
  tab: DocTab,
  idx: number,
  hooks: SheetHooks
): SheetHandle {
  const sheet = tab.doc?.sheets?.[idx];
  if (!tab.sheetData[idx]) tab.sheetData[idx] = [];
  if (!tab.sheetStyle[idx]) tab.sheetStyle[idx] = [];
  if (!tab.sheetMerges[idx]) {
    tab.sheetMerges[idx] = (sheet?.merges ?? []).map((m) => ({ ...m }));
  }
  if (!tab.sheetWidths[idx]) tab.sheetWidths[idx] = [];

  const isWindowed = (tab.sheetData[idx]?.length ?? 0) > LARGE_SHEET_ROW_THRESHOLD;

  // theme canvas colors: cells without an explicit fill paint on these
  const canvasBg = themeVar("--grid-cell-bg", "#ffffff");

  // injected contrast colors per cell name — stripped back out by pullStyles
  const autoInjected = new Map<string, { c?: string; bg?: string }>();

  function computeAutoContrast(
    cs: CellStyle | undefined
  ): { c?: string; bg?: string } {
    const auto: { c?: string; bg?: string } = {};
    if (cs?.bg && !cs.c) {
      auto.c = readableFg(cs.bg);
    } else if (cs?.c && !cs.bg && contrastRatio(cs.c, canvasBg) < MIN_CONTRAST) {
      auto.bg = readableBg(cs.c);
    }
    return auto;
  }

  function displayCss(
    name: string,
    cs: CellStyle | undefined,
    v: string,
    full: boolean,
    patch?: Partial<CellStyle>
  ): string {
    if (patch && !full) {
      let css = cellCss(cs, v, false, patch);
      if ("c" in patch || "bg" in patch) {
        const auto = computeAutoContrast(cs);
        if (auto.c || auto.bg) autoInjected.set(name, auto);
        else autoInjected.delete(name);
        css += `color:${cs?.c ?? auto.c ?? ""};background-color:${cs?.bg ?? auto.bg ?? ""};`;
      }
      return css;
    }
    let css = cellCss(cs, v, full);
    const auto = computeAutoContrast(cs);
    if (auto.c) css += `color:${auto.c};`;
    if (auto.bg) css += `background-color:${auto.bg};`;
    if (auto.c || auto.bg) autoInjected.set(name, auto);
    else autoInjected.delete(name);
    return css;
  }

  const el = document.createElement("div");
  el.className = "sheet-mount";
  if (isWindowed) el.classList.add("is-windowed");
  container.appendChild(el);

  let gridHost: HTMLDivElement = el;
  let pager: PagerHandle | null = null;
  if (isWindowed) {
    gridHost = document.createElement("div");
    gridHost.className = "sheet-grid-host";
    el.appendChild(gridHost);
    pager = createSheetPager({
      onPage: (page) => goToPage(page),
      onJumpRow: (row1Based) => jumpToRow(row1Based),
    });
    el.appendChild(pager.el);
  }

  let inst: Inst | null = null;
  let windowStart = 0;
  let currentPage = 0;
  let loadedSliceLen = 0;
  let cachedMaxCols = maxRowWidth(tab.sheetData[idx] ?? []);
  let ready = false; // formula eval etc. fire change events during init; ignore until onload
  let readyTimer = 0;
  let freezeRafId = 0;
  let prevFrozenRows: HTMLTableRowElement[] = [];
  let destroyed = false;
  let applying = 0; // >0 while our own setStyle calls run (grid already updated)
  let suppressMutate = 0; // >0 during batch replaceAll so mutate() runs once at the end
  let syncedInHistoryEvent = false;
  let mutatedInResizeEvent = false;

  // find & replace state (coordinates are always global [col, globalRow])
  let lastQuery = "";
  let lastMatchCase = false;
  let matches: Array<[number, number]> = [];
  let highlightedTds: HTMLTableCellElement[] = [];
  let activeTd: HTMLTableCellElement | null = null;

  function visibleRowCount(): number {
    if (!inst) return 0;
    return isWindowed ? loadedSliceLen : inst.rows.length;
  }

  function setDataCell(globalRow: number, col: number, val: string): void {
    const fullData = tab.sheetData[idx] ?? (tab.sheetData[idx] = []);
    while (fullData.length <= globalRow) fullData.push([]);
    const row = fullData[globalRow]!;
    while (row.length <= col) row.push("");
    row[col] = val;
    if (col + 1 > cachedMaxCols) cachedMaxCols = col + 1;
  }

  function parseCellCss(name: string, css: string): CellStyle | undefined {
    const parsed = cssToCellStyle(css);
    if (!parsed) return undefined;
    // colors we injected for contrast aren't authored — drop them again
    const auto = autoInjected.get(name);
    if (auto) {
      if (auto.c && normColor(parsed.c) === normColor(auto.c)) delete parsed.c;
      if (auto.bg && normColor(parsed.bg) === normColor(auto.bg)) delete parsed.bg;
    }
    return Object.keys(parsed).length ? parsed : undefined;
  }

  // re-read a changed cell's inline css back into tab.sheetStyle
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
      const globalR = windowStart + pos[1];
      try {
        const css = (inst!.getStyle(name) as string) ?? "";
        const prev = cellStyleAt(tab, idx, globalR, pos[0]);
        let next = parseCellCss(name, css);
        if (prev?.nf) next = { ...(next ?? {}), nf: prev.nf };
        if (prev?.bd === "none" && !next?.bd) {
          next = { ...(next ?? {}), bd: "none" };
        }
        writeStyle(tab, idx, globalR, pos[0], next);
      } catch {
        /* cell outside current grid */
      }
    }
  }

  function resyncAllStyles(): void {
    if (!inst) return;
    const prevGrid = tab.sheetStyle[idx] ?? [];
    const raw = inst.getStyle();
    const styles = raw && typeof raw === "object" ? raw : {};

    if (!isWindowed) {
      const next: (CellStyle | undefined)[][] = [];
      tab.sheetStyle[idx] = next;
      for (const [name, css] of Object.entries(styles)) {
        if (!css) continue;
        const pos = parseCellName(name);
        if (!pos) continue;
        const cs = parseCellCss(name, css);
        if (cs) writeStyle(tab, idx, pos[1], pos[0], cs);
      }
      for (let r = 0; r < prevGrid.length; r++) {
        const row = prevGrid[r];
        if (!row) continue;
        for (let c = 0; c < row.length; c++) {
          const prev = row[c];
          if (!prev) continue;
          const cur = next[r]?.[c];
          let merged = cur;
          if (prev.nf && !cur?.nf) {
            merged = { ...(merged ?? {}), nf: prev.nf };
          }
          if (prev.bd === "none" && !cur?.bd) {
            merged = { ...(merged ?? {}), bd: "none" };
          }
          if (merged !== cur) writeStyle(tab, idx, r, c, merged);
        }
      }
      return;
    }

    const pageEnd = windowStart + inst.rows.length;
    const grid = tab.sheetStyle[idx] ?? (tab.sheetStyle[idx] = []);
    const oldSliceCount = Math.max(0, Math.min(pageEnd, grid.length) - windowStart);
    const oldPageSlice = new Array<(CellStyle | undefined)[] | undefined>(oldSliceCount);
    for (let i = 0; i < oldSliceCount; i++) {
      oldPageSlice[i] = grid[windowStart + i];
      grid[windowStart + i] = [];
    }

    for (const [name, css] of Object.entries(styles)) {
      if (!css) continue;
      const pos = parseCellName(name);
      if (!pos) continue;
      const cs = parseCellCss(name, css);
      if (cs) writeStyle(tab, idx, windowStart + pos[1], pos[0], cs);
    }

    for (let i = 0; i < oldSliceCount; i++) {
      const row = oldPageSlice[i];
      if (!row) continue;
      const r = windowStart + i;
      for (let c = 0; c < row.length; c++) {
        const prev = row[c];
        if (!prev) continue;
        const cur = grid[r]?.[c];
        let merged = cur;
        if (prev.nf && !cur?.nf) {
          merged = { ...(merged ?? {}), nf: prev.nf };
        }
        if (prev.bd === "none" && !cur?.bd) {
          merged = { ...(merged ?? {}), bd: "none" };
        }
        if (merged !== cur) writeStyle(tab, idx, r, c, merged);
      }
    }
  }

  function autoFitColumn(col?: number): void {
    if (!inst) return;
    const totalCols = inst.headers.length;
    if (totalCols <= 0) return;

    let targets: number[];
    if (col !== undefined) {
      targets = [col];
    } else {
      const r = selRange(inst);
      if (r) {
        targets = [];
        for (let c = r[0]; c <= r[2]; c++) targets.push(c);
      } else {
        targets = [0];
      }
    }
    targets = targets.filter((c) => Number.isInteger(c) && c >= 0 && c < totalCols);
    if (!targets.length) return;

    sync();
    const rows = tab.sheetData[idx] ?? [];
    const styles = tab.sheetStyle[idx] ?? [];
    const multiColMerges = new Set<string>();
    for (const m of tab.sheetMerges[idx] ?? []) {
      if (m.cs > 1) multiColMerges.add(`${m.c},${m.r}`);
    }

    const ctx = getMeasureCtx();
    const fontFamily = themeVar("--font", GRID_FONT_FAMILY);
    let lastFont = "";
    const measure = (text: string, font: string): number => {
      if (!ctx) return text.length * 8;
      if (font !== lastFont) {
        ctx.font = font;
        lastFont = font;
      }
      if (!text.includes("\n")) {
        return ctx.measureText(text).width;
      }
      let max = 0;
      for (const line of text.split(/\r?\n/)) {
        const w = ctx.measureText(line).width;
        if (w > max) max = w;
      }
      return max;
    };

    const hasMultiColMerges = multiColMerges.size > 0;
    const widths: number[] = [];
    for (const c of targets) {
      const headerText = inst.getHeader(c) || colName(c);
      let maxW = measure(headerText, `600 12px ${fontFamily}`);
      for (let r = 0; r < rows.length; r++) {
        const val = rows[r]?.[c];
        if (!val) continue;
        if (hasMultiColMerges && multiColMerges.has(`${c},${r}`)) continue;
        const cs = styles[r]?.[c];
        const px = cs?.sz ? Math.round((cs.sz * 4) / 3) : 13;
        if (val.length * px * 1.1 <= maxW) continue;
        const weight = cs?.b ? "600 " : "";
        const w = measure(val, `${weight}${px}px ${fontFamily}`);
        if (w > maxW) {
          maxW = w;
          if (maxW >= 336) break;
        }
      }
      widths.push(Math.max(64, Math.min(360, Math.ceil(maxW + 24))));
    }

    mutatedInResizeEvent = false;
    if (targets.length === 1) {
      inst.setWidth(targets[0]!, widths[0]!);
    } else {
      inst.setWidth(targets, widths);
    }
    if (!mutatedInResizeEvent) {
      syncWidths();
      hooks.onMutate();
    }
  }

  type MenuItem =
    | { type: "line" }
    | {
        title: string;
        shortcut?: string;
        disabled?: boolean;
        onclick: () => void;
      };

  const clampDeleteCount = (total: number, count: number): number =>
    total <= 1 ? 0 : Math.min(count, total - 1);

  const deleteColsSafe = (obj: Inst, start: number, count: number): void => {
    const n = clampDeleteCount(obj.headers.length, count);
    if (n > 0) obj.deleteColumn(start, n);
  };

  const deleteRowsSafe = (obj: Inst, start: number, count: number): void => {
    const n = clampDeleteCount(obj.rows.length, count);
    if (n > 0) obj.deleteRow(start, n);
  };

  function applyFreezeRows(): void {
    if (!inst) return;
    const fr =
      windowStart === 0
        ? Math.max(0, tab.sheetFreeze[idx]?.row ?? sheet?.freezeRow ?? 0)
        : 0;
    const rows = (inst as unknown as RawJspreadsheet).rows;
    const count = Math.min(fr, rows.length);

    let theadH = 28;
    const heights: number[] = [];
    if (count > 0) {
      const thead =
        (inst as unknown as { thead?: HTMLTableSectionElement }).thead ??
        el.querySelector<HTMLTableSectionElement>(".jexcel > thead");
      theadH = Math.round(thead?.getBoundingClientRect().height ?? 0) || 28;
      for (let i = 0; i < count; i++) {
        const tr = rows[i];
        heights.push(tr ? Math.round(tr.getBoundingClientRect().height) || 28 : 28);
      }
    }

    for (const tr of prevFrozenRows) {
      tr.classList.remove("frozen-row", "frozen-row-edge");
      for (const td of tr.children) {
        if (td instanceof HTMLElement && td.style.top) td.style.top = "";
      }
    }
    prevFrozenRows = [];

    if (count === 0) return;

    let top = theadH;
    for (let i = 0; i < count; i++) {
      const tr = rows[i];
      if (!tr) continue;
      tr.classList.add("frozen-row");
      tr.classList.toggle("frozen-row-edge", i === count - 1);
      for (const td of tr.children) {
        if (td instanceof HTMLElement) td.style.top = `${top}px`;
      }
      prevFrozenRows.push(tr);
      top += heights[i] ?? 28;
    }
  }

  function scheduleFreezeRows(): void {
    if (freezeRafId !== 0) return;
    freezeRafId = requestAnimationFrame(() => {
      freezeRafId = 0;
      if (!destroyed) applyFreezeRows();
    });
  }

  type HistRec = { action: string; [key: string]: unknown };

  function hasNonEmptyRecord(v: unknown): boolean {
    if (!v || typeof v !== "object") return false;
    for (const _ in v as Record<string, unknown>) return true;
    return false;
  }

  function shouldResyncStylesForHistory(record: HistRec | undefined): boolean {
    if (!record) return true;
    const act = record.action;
    if (
      act === "setWidth" ||
      act === "setHeight" ||
      act === "setHeader" ||
      act === "setComments"
    ) {
      return false;
    }
    if (act === "setValue") {
      return (
        hasNonEmptyRecord(record.oldStyle) ||
        hasNonEmptyRecord(record.newStyle)
      );
    }
    return true;
  }

  function shiftOffPageColumnsForInsert(at: number, count: number): void {
    if (!isWindowed || count <= 0) return;
    const fullData = tab.sheetData[idx] ?? [];
    const pageEnd = windowStart + loadedSliceLen;
    const blanks = count > 1 ? new Array<string>(count).fill("") : null;
    for (let r = 0; r < fullData.length; r++) {
      if (r >= windowStart && r < pageEnd) continue;
      const row = fullData[r];
      if (row && row.length > at) {
        if (count === 1) row.splice(at, 0, "");
        else row.splice(at, 0, ...blanks!);
      }
    }
    for (const m of tab.sheetMerges[idx] ?? []) {
      if (m.r + m.rs <= windowStart || m.r >= pageEnd) {
        if (m.c >= at) m.c += count;
        else if (m.c + m.cs > at) m.cs += count;
      }
    }
  }

  function shiftOffPageColumnsForDelete(at: number, count: number): void {
    if (!isWindowed || count <= 0) return;
    const fullData = tab.sheetData[idx] ?? [];
    const pageEnd = windowStart + loadedSliceLen;
    for (let r = 0; r < fullData.length; r++) {
      if (r >= windowStart && r < pageEnd) continue;
      const row = fullData[r];
      if (row && row.length > at) row.splice(at, count);
    }
    const delEnd = at + count;
    const nextMerges: Merge[] = [];
    for (const m of tab.sheetMerges[idx] ?? []) {
      if (m.r + m.rs <= windowStart || m.r >= pageEnd) {
        const mEnd = m.c + m.cs;
        if (mEnd <= at) {
          nextMerges.push(m);
        } else if (m.c >= delEnd) {
          nextMerges.push({ ...m, c: m.c - count });
        } else {
          const newC = Math.min(m.c, at);
          const overlap = Math.min(mEnd, delEnd) - Math.max(m.c, at);
          const newCs = m.cs - overlap;
          if (newCs > 1 || (newCs === 1 && m.rs > 1)) {
            nextMerges.push({ ...m, c: newC, cs: newCs });
          }
        }
      } else {
        nextMerges.push(m);
      }
    }
    tab.sheetMerges[idx] = nextMerges;
  }

  function syncStyleGridForHistory(
    record: HistRec | undefined,
    isUndo: boolean
  ): void {
    if (!record) return;
    const g = tab.sheetStyle[idx];
    if (!g) return;
    const act = record.action;
    if (act === "orderBy" && Array.isArray(record.rows)) {
      const rows = record.rows as number[];
      const perm = isUndo
        ? (() => {
            const inv: number[] = [];
            for (let i = 0; i < rows.length; i++) inv[rows[i]!] = i;
            return inv;
          })()
        : rows;
      if (isWindowed) {
        const sliceCopy = perm.map((src) => g[windowStart + src] ?? []);
        while (g.length < windowStart + sliceCopy.length) g.push([]);
        for (let i = 0; i < sliceCopy.length; i++) {
          g[windowStart + i] = sliceCopy[i]!;
        }
      } else {
        const next: (CellStyle | undefined)[][] = [];
        for (let i = 0; i < perm.length; i++) {
          next[i] = g[perm[i]!] ?? [];
        }
        tab.sheetStyle[idx] = next;
      }
    } else if (act === "insertRow") {
      const at =
        windowStart +
        (record.insertBefore
          ? Number(record.rowNumber)
          : Number(record.rowNumber) + 1);
      const n = Number(record.numOfRows) || 0;
      if (isUndo) {
        if (at < g.length) g.splice(at, n);
      } else {
        while (g.length < at) g.push([]);
        g.splice(at, 0, ...Array.from({ length: n }, () => []));
      }
    } else if (act === "deleteRow") {
      const at = windowStart + Number(record.rowNumber);
      const n = Number(record.numOfRows) || 0;
      if (isUndo) {
        while (g.length < at) g.push([]);
        g.splice(at, 0, ...Array.from({ length: n }, () => []));
      } else if (at < g.length) {
        g.splice(at, n);
      }
    } else if (act === "insertColumn") {
      const at = record.insertBefore
        ? Number(record.columnNumber)
        : Number(record.columnNumber) + 1;
      const n = Number(record.numOfColumns) || 0;
      const pad = n > 1 ? new Array<undefined>(n).fill(undefined) : null;
      for (const row of g) {
        if (isUndo) {
          if (row.length > at) row.splice(at, n);
        } else if (row.length > at) {
          if (n === 1) row.splice(at, 0, undefined);
          else if (n > 1) row.splice(at, 0, ...pad!);
        }
      }
      if (isUndo) shiftOffPageColumnsForDelete(at, n);
      else shiftOffPageColumnsForInsert(at, n);
    } else if (act === "deleteColumn") {
      const at = Number(record.columnNumber);
      const n = Number(record.numOfColumns) || 0;
      const pad = n > 1 ? new Array<undefined>(n).fill(undefined) : null;
      for (const row of g) {
        if (isUndo) {
          if (row.length > at) {
            if (n === 1) row.splice(at, 0, undefined);
            else if (n > 1) row.splice(at, 0, ...pad!);
          }
        } else if (row.length > at) {
          row.splice(at, n);
        }
      }
      if (isUndo) shiftOffPageColumnsForInsert(at, n);
      else shiftOffPageColumnsForDelete(at, n);
    }
  }

  function afterHistoryOrSort(record?: HistRec): void {
    if (shouldResyncStylesForHistory(record)) {
      resyncAllStyles();
    }
    scheduleFreezeRows();
    hooks.onStyleSync();
    mutate();
    const cur = inst ? selRange(inst) : null;
    if (cur) {
      hooks.onSelect(
        cur[0],
        windowStart + cur[1],
        cur[2],
        windowStart + cur[3]
      );
    }
  }

  // jspreadsheet expands selections across any intersecting merged cell; keep
  // full-column / full-row selections anchored to the requested col/row span
  // instead of widening to unrelated columns/rows that share a merge.
  interface RawJspreadsheet {
    rows: HTMLTableRowElement[];
    headers: HTMLTableCellElement[];
    records: HTMLTableCellElement[][];
    colgroup: HTMLTableColElement[];
    options: { columns?: Array<{ type?: string }> };
    highlighted: HTMLTableCellElement[];
    selectedCell:
      | null
      | [number, number, number, number]
      | [string, string, string, string];
    selectedContainer: null | [number, number, number, number];
    resetSelection: (blur?: boolean) => 0 | 1;
    removeCopyingSelection: () => void;
    updateCornerPosition: () => void;
    dispatch: (event: string, ...rest: unknown[]) => unknown;
    updateSelectionFromCoords: Inst["updateSelectionFromCoords"];
  }

  function patchSelectionMergeBehavior(
    targetInst: Inst,
    hostEl: HTMLElement
  ): void {
    const origUpdateSelectionFromCoords =
      targetInst.updateSelectionFromCoords.bind(targetInst);
    targetInst.updateSelectionFromCoords = ((
      x1: unknown,
      y1?: unknown,
      x2?: unknown,
      y2?: unknown,
      origin?: unknown
    ): void => {
      const raw = targetInst as unknown as RawJspreadsheet;
      const rowsCount = raw.rows.length;
      const colsCount = raw.headers.length;
      if (rowsCount === 0 || colsCount === 0) {
        origUpdateSelectionFromCoords(
          x1 as number,
          y1 as number | undefined,
          x2 as number | undefined,
          y2 as number | undefined,
          origin
        );
        return;
      }

      const x1Raw: unknown = x1;
      const y1Raw: unknown = y1;
      const x2Raw: unknown = x2;
      const y2Raw: unknown = y2;

      let rx1: unknown;
      let ry1: unknown;
      let rx2: unknown;
      let ry2: unknown;
      if (x1Raw == null && y1Raw != null) {
        rx1 = 0;
        rx2 = colsCount - 1;
        ry1 = y1Raw;
        ry2 = y2Raw ?? y1Raw;
      } else if (y1Raw == null && x1Raw != null) {
        rx1 = x1Raw;
        rx2 = x2Raw ?? x1Raw;
        ry1 = 0;
        ry2 = rowsCount - 1;
      } else {
        rx1 = x1Raw;
        ry1 = y1Raw;
        rx2 = x2Raw ?? x1Raw;
        ry2 = y2Raw ?? y1Raw;
      }

      const parseCoord = (v: unknown): number =>
        v == null ? NaN : parseInt(String(v), 10);
      const parsedX1 = parseCoord(rx1);
      const parsedY1 = parseCoord(ry1);
      const parsedX2 = parseCoord(rx2);
      const parsedY2 = parseCoord(ry2);
      if (
        Number.isNaN(parsedX1) ||
        Number.isNaN(parsedY1) ||
        Number.isNaN(parsedX2) ||
        Number.isNaN(parsedY2)
      ) {
        origUpdateSelectionFromCoords(
          x1 as number,
          y1 as number | undefined,
          x2 as number | undefined,
          y2 as number | undefined,
          origin
        );
        return;
      }

      const clamp = (n: number, max: number): number =>
        n < 0 ? 0 : n > max ? max : n;
      const px1 = clamp(parsedX1, colsCount - 1);
      const py1 = clamp(parsedY1, rowsCount - 1);
      const px2 = clamp(parsedX2, colsCount - 1);
      const py2 = clamp(parsedY2, rowsCount - 1);

      const minX = Math.min(px1, px2);
      const maxX = Math.max(px1, px2);
      const minY = Math.min(py1, py2);
      const maxY = Math.max(py1, py2);

      const isFullCol =
        minY === 0 &&
        maxY === rowsCount - 1 &&
        !(minX === 0 && maxX === colsCount - 1);
      const isFullRow =
        minX === 0 &&
        maxX === colsCount - 1 &&
        !(minY === 0 && maxY === rowsCount - 1);
      if (!isFullCol && !isFullRow) {
        origUpdateSelectionFromCoords(px1, py1, px2, py2, origin);
        return;
      }

      const tdBounds = (
        td: HTMLTableCellElement,
        fallbackX: number,
        fallbackY: number
      ): { x: number; y: number; xEnd: number; yEnd: number } => {
        const dx = parseInt(td.getAttribute("data-x") ?? "", 10);
        const dy = parseInt(td.getAttribute("data-y") ?? "", 10);
        const x = Number.isNaN(dx) ? fallbackX : dx;
        const y = Number.isNaN(dy) ? fallbackY : dy;
        const cs = Math.max(
          1,
          parseInt(td.getAttribute("colspan") ?? "1", 10) || 1
        );
        const rs = Math.max(
          1,
          parseInt(td.getAttribute("rowspan") ?? "1", 10) || 1
        );
        return { x, y, xEnd: x + cs - 1, yEnd: y + rs - 1 };
      };

      const hadPrev = raw.resetSelection();
      raw.selectedCell = [px1, py1, px2, py2];

      const anchor = raw.records[py1]?.[px1];
      if (anchor) {
        const b = tdBounds(anchor, px1, py1);
        if (b.x >= minX && b.xEnd <= maxX && b.y >= minY && b.yEnd <= maxY) {
          anchor.classList.add("highlight-selected");
        }
      }

      let firstRowNum: number | null = null;
      let lastRowNum: number | null = null;
      for (let f = minY; f <= maxY; f++) {
        if (raw.rows[f] && raw.rows[f]!.style.display !== "none") {
          if (firstRowNum === null) firstRowNum = f;
          lastRowNum = f;
        }
      }
      const firstRow = firstRowNum ?? minY;
      const lastRow = lastRowNum ?? maxY;

      const highlightedSet = new Set<HTMLTableCellElement>();
      let firstColNum: number | null = null;
      let lastColNum: number | null = null;
      for (let c = minX; c <= maxX; c++) {
        for (let f = minY; f <= maxY; f++) {
          const rowEl = raw.rows[f];
          const td = raw.records[f]?.[c];
          if (
            rowEl &&
            rowEl.style.display !== "none" &&
            td &&
            td.style.display !== "none"
          ) {
            td.classList.add("highlight");
            highlightedSet.add(td);
          }
        }
        if (raw.options.columns?.[c]?.type !== "hidden") {
          if (firstColNum === null) firstColNum = c;
          lastColNum = c;
        }
      }
      raw.highlighted = Array.from(highlightedSet);
      const firstCol = firstColNum ?? minX;
      const lastCol = lastColNum ?? maxX;

      for (let c = firstCol; c <= lastCol; c++) {
        if (
          raw.options.columns?.[c]?.type !== "hidden" &&
          raw.colgroup[c]?.style.display !== "none"
        ) {
          const topTd = raw.records[firstRow]?.[c];
          if (topTd && tdBounds(topTd, c, firstRow).y === firstRow) {
            topTd.classList.add("highlight-top");
          }
          const botTd = raw.records[lastRow]?.[c];
          if (botTd && tdBounds(botTd, c, lastRow).yEnd === lastRow) {
            botTd.classList.add("highlight-bottom");
          }
          raw.headers[c]?.classList.add("selected");
        }
      }

      for (let f = firstRow; f <= lastRow; f++) {
        const rowEl = raw.rows[f];
        if (rowEl && rowEl.style.display !== "none") {
          const leftTd = raw.records[f]?.[firstCol];
          if (leftTd && tdBounds(leftTd, firstCol, f).x === firstCol) {
            leftTd.classList.add("highlight-left");
          }
          const rightTd = raw.records[f]?.[lastCol];
          if (rightTd && tdBounds(rightTd, lastCol, f).xEnd === lastCol) {
            rightTd.classList.add("highlight-right");
          }
          rowEl.classList.add("selected");
        }
      }

      raw.selectedContainer = [firstCol, firstRow, lastCol, lastRow];
      if (!hadPrev) {
        raw.dispatch("onfocus", hostEl);
        raw.removeCopyingSelection();
      }
      raw.dispatch("onselection", hostEl, firstCol, firstRow, lastCol, lastRow, origin);
      raw.updateCornerPosition();
    }) as Inst["updateSelectionFromCoords"];
  }

  function sortCol(col: number, desc: boolean): void {
    if (!inst) return;
    if (!isWindowed) {
      inst.orderBy(col, desc ? 1 : 0);
      return;
    }
    sync();
    const fullData = tab.sheetData[idx] ?? (tab.sheetData[idx] = []);
    const styleGrid = tab.sheetStyle[idx] ?? (tab.sheetStyle[idx] = []);
    while (styleGrid.length < fullData.length) styleGrid.push([]);
    if (tab.sheetMerges[idx]?.length) tab.sheetMerges[idx] = [];
    sortSheetRows(fullData, styleGrid, col, desc);
    mountWindowPage(currentPage, [col, 0, col, 0], true);
    hooks.onStyleSync();
    hooks.onMutate();
  }

  function insertRowAt(localRow: number, before: boolean, colForSel = 0): void {
    if (!inst) return;
    if (!isWindowed) {
      inst.insertRow(1, localRow, before ? 1 : 0);
      return;
    }
    sync();
    const fullData = tab.sheetData[idx] ?? (tab.sheetData[idx] = []);
    const styleGrid = tab.sheetStyle[idx] ?? (tab.sheetStyle[idx] = []);
    const ncols = maxRowWidth(fullData);
    const globalRow = windowStart + localRow;
    const insertAt = Math.max(0, Math.min(fullData.length, before ? globalRow : globalRow + 1));

    fullData.splice(insertAt, 0, new Array<string>(ncols).fill(""));
    while (styleGrid.length < insertAt) styleGrid.push([]);
    styleGrid.splice(insertAt, 0, []);
    for (const m of tab.sheetMerges[idx] ?? []) {
      if (m.r >= insertAt) m.r += 1;
      else if (m.r + m.rs > insertAt) m.rs += 1;
    }

    const totalPages = Math.max(1, Math.ceil(fullData.length / SHEET_PAGE_SIZE));
    const nextPage = Math.max(0, Math.min(totalPages - 1, currentPage));
    const nextStart = nextPage * SHEET_PAGE_SIZE;
    const nextPageLen = Math.max(
      1,
      Math.min(SHEET_PAGE_SIZE, Math.max(0, fullData.length - nextStart))
    );
    const selLocalRow = Math.max(0, Math.min(nextPageLen - 1, insertAt - nextStart));
    mountWindowPage(nextPage, [colForSel, selLocalRow, colForSel, selLocalRow], true);
    hooks.onMutate();
  }

  function deleteRowsAt(
    localStart: number,
    requestedCount: number,
    colForSel = 0
  ): void {
    if (!inst) return;
    if (!isWindowed) {
      deleteRowsSafe(inst, localStart, requestedCount);
      return;
    }
    sync();
    const fullData = tab.sheetData[idx] ?? [];
    const styleGrid = tab.sheetStyle[idx] ?? [];
    const total = fullData.length;
    if (total <= 1) return;

    const startGlobal = Math.max(0, windowStart + localStart);
    const count = Math.min(
      requestedCount,
      total - 1,
      Math.max(0, total - startGlobal)
    );
    if (count <= 0) return;

    fullData.splice(startGlobal, count);
    if (startGlobal < styleGrid.length) styleGrid.splice(startGlobal, count);

    const delEnd = startGlobal + count;
    const nextMerges: Merge[] = [];
    for (const m of tab.sheetMerges[idx] ?? []) {
      const mEnd = m.r + m.rs;
      if (mEnd <= startGlobal) {
        nextMerges.push(m);
      } else if (m.r >= delEnd) {
        nextMerges.push({ ...m, r: m.r - count });
      } else {
        const newStart = Math.min(m.r, startGlobal);
        const overlap = Math.min(mEnd, delEnd) - Math.max(m.r, startGlobal);
        const newRs = m.rs - overlap;
        if (newRs > 1 || (newRs === 1 && m.cs > 1)) {
          nextMerges.push({ ...m, r: newStart, rs: newRs });
        }
      }
    }
    tab.sheetMerges[idx] = nextMerges;

    const totalPages = Math.max(1, Math.ceil(fullData.length / SHEET_PAGE_SIZE));
    const nextPage = Math.max(0, Math.min(totalPages - 1, currentPage));
    const nextStart = nextPage * SHEET_PAGE_SIZE;
    const nextPageLen = Math.max(
      1,
      Math.min(SHEET_PAGE_SIZE, Math.max(0, fullData.length - nextStart))
    );
    const selLocalRow = Math.max(0, Math.min(nextPageLen - 1, startGlobal - nextStart));
    mountWindowPage(nextPage, [colForSel, selLocalRow, colForSel, selLocalRow], true);
    hooks.onMutate();
  }

  function mountWindowPage(
    targetPage: number,
    localSel?: [number, number, number, number],
    skipSync = false
  ): void {
    const hostHeight = gridHost.clientHeight || container.clientHeight || 400;
    if (freezeRafId !== 0) {
      cancelAnimationFrame(freezeRafId);
      freezeRafId = 0;
    }
    prevFrozenRows = [];
    highlightedTds = [];
    activeTd = null;
    if (inst) {
      if (!skipSync) sync();
      clearTimeout(readyTimer);
      ready = false;
      const jss = jspreadsheet as unknown as { current: unknown };
      if (jss.current === inst) jss.current = null;
      const prevInst = inst;
      inst = null;
      prevInst.destroy();
      const rawPrev = prevInst as unknown as {
        history?: unknown[];
        records?: unknown[];
        rows?: unknown[];
        headers?: unknown[];
        highlighted?: unknown[];
      };
      rawPrev.history = [];
      rawPrev.records = [];
      rawPrev.rows = [];
      rawPrev.headers = [];
      rawPrev.highlighted = [];
      if (gridHost !== el) {
        const fresh = document.createElement("div");
        fresh.className = gridHost.className;
        gridHost.replaceWith(fresh);
        gridHost = fresh;
      }
    }
    autoInjected.clear();

    const fullData = tab.sheetData[idx] ?? (tab.sheetData[idx] = []);
    const grid = tab.sheetStyle[idx] ?? (tab.sheetStyle[idx] = []);
    const ncols = maxRowWidth(fullData);
    cachedMaxCols = ncols;

    let data: string[][];
    let nrows: number;
    let rowHeaders: Record<number, { title: string }> | undefined;

    if (isWindowed) {
      const totalRows = fullData.length;
      const totalPages = Math.max(1, Math.ceil(totalRows / SHEET_PAGE_SIZE));
      const pages = sheetPages(tab);
      while (pages.length <= idx) pages.push(0);
      currentPage = Math.max(0, Math.min(totalPages - 1, Math.floor(targetPage)));
      pages[idx] = currentPage;
      windowStart = currentPage * SHEET_PAGE_SIZE;

      const rawSlice = fullData.slice(windowStart, windowStart + SHEET_PAGE_SIZE);
      data = rawSlice.map((row) => {
        const copy = row.slice();
        while (copy.length < ncols) copy.push("");
        return copy;
      });
      if (data.length === 0) {
        data.push(new Array<string>(ncols).fill(""));
        loadedSliceLen = 0;
      } else {
        loadedSliceLen = data.length;
      }
      nrows = data.length;

      rowHeaders = {};
      for (let ly = 0; ly < data.length; ly++) {
        rowHeaders[ly] = { title: String(windowStart + ly + 1) };
      }

      if (pager) {
        pager.update({
          page: currentPage,
          totalPages,
          startRow: totalRows === 0 ? 0 : windowStart + 1,
          endRow: totalRows === 0 ? 0 : windowStart + loadedSliceLen,
          totalRows,
        });
      }
    } else {
      windowStart = 0;
      currentPage = 0;
      data = fullData.map((r) => r.slice());
      nrows = Math.max(data.length, 1);
      loadedSliceLen = data.length;
    }

    const colNames = new Array<string>(ncols);
    for (let c = 0; c < ncols; c++) colNames[c] = colName(c);
    const getColName = (c: number): string => {
      let name = colNames[c];
      if (name === undefined) {
        name = colName(c);
        colNames[c] = name;
      }
      return name;
    };

    const sliceEnd = windowStart + data.length;
    const style: Record<string, string> = {};
    for (let ly = 0; ly < data.length; ly++) {
      const globalR = windowStart + ly;
      const row = data[ly]!;
      const styleRow = grid[globalR];
      const rowCols = Math.max(row.length, styleRow?.length ?? 0);
      const rowNumStr = String(ly + 1);
      for (let c = 0; c < rowCols; c++) {
        const cs = styleRow?.[c];
        const val = row[c] ?? "";
        if (!cs && !val) continue;
        const localName = `${getColName(c)}${rowNumStr}`;
        const css = displayCss(localName, cs, val, false);
        if (css) style[localName] = css;
      }
    }
    if (!isWindowed) {
      for (let r = data.length; r < grid.length; r++) {
        const styleRow = grid[r];
        if (!styleRow) continue;
        const rowNumStr = String(r + 1);
        for (let c = 0; c < styleRow.length; c++) {
          const cs = styleRow[c];
          if (!cs) continue;
          const name = `${getColName(c)}${rowNumStr}`;
          if (!style[name]) {
            const css = displayCss(name, cs, "", false);
            if (css) style[name] = css;
          }
        }
      }
    }

    const mergeCells: Record<string, [number, number]> = {};
    for (const m of tab.sheetMerges[idx] ?? sheet?.merges ?? []) {
      if (m.cs <= 1 && m.rs <= 1) continue;
      if (isWindowed) {
        if (m.r >= windowStart && m.r + m.rs <= sliceEnd) {
          mergeCells[`${colName(m.c)}${m.r - windowStart + 1}`] = [m.cs, m.rs];
        }
      } else {
        mergeCells[`${colName(m.c)}${m.r + 1}`] = [m.cs, m.rs];
      }
    }

    // live widths (user resizes) win over the originally loaded ones
    const liveWidths = tab.sheetWidths[idx]?.length
      ? tab.sheetWidths[idx]
      : sheet?.colWidths;

    const colFreeze = tab.sheetFreeze[idx]?.col ?? sheet?.freezeCol ?? 0;
    let selectionInitialized = false;

    inst = jspreadsheet(gridHost, {
      data,
      minDimensions: isWindowed
        ? [Math.max(ncols, 26), Math.max(1, data.length)]
        : [Math.max(ncols, 26), Math.max(nrows, 100)],
      ...(rowHeaders ? { rows: rowHeaders } : {}),
      ...(isWindowed ? { columnSorting: false } : {}),
      lazyLoading: false,
      tableOverflow: true,
      tableWidth: "100%",
      tableHeight: `${hostHeight}px`,
      mergeCells,
      style,
      // NOTE: jspreadsheet copies options via hasOwnProperty — passing an
      // explicit undefined overwrites the default and crashes; omit instead
      ...(liveWidths?.length ? { colWidths: liveWidths } : {}),
      freezeColumns: colFreeze, // CE: no freezeRows option
      about: false,
      sorting: (order) => (a, b) => compareSortValues(a[1], b[1], !!order),
      rowResize: true,
      defaultColWidth: 108,
      defaultRowHeight: 28,
      defaultColAlign: "left",
      textOverflow: true, // overflow into empty neighbors, like Excel
      allowInsertRow: true,
      allowInsertColumn: true,
      allowDeleteRow: true,
      allowDeleteColumn: true,
      allowRenameColumn: false,
      text: {
        copy: "复制",
        paste: "粘贴",
        insertANewRowBefore: "在上方插入行",
        insertANewRowAfter: "在下方插入行",
        deleteSelectedRows: "删除选中行",
        insertANewColumnBefore: "在左侧插入列",
        insertANewColumnAfter: "在右侧插入列",
        deleteSelectedColumns: "删除选中列",
        orderAscending: "升序排列",
        orderDescending: "降序排列",
        renameThisColumn: "重命名列",
        comments: "批注",
        addComments: "添加批注",
        editComments: "编辑批注",
        clearComments: "清除批注",
        areYouSureToDeleteTheSelectedRows: "确定删除选中的行吗？",
        areYouSureToDeleteTheSelectedColumns: "确定删除选中的列吗？",
        thisActionWillDestroyAnyExistingMergedCellsAreYouSure:
          "此操作将取消受影响的合并单元格，确定继续吗？",
        thisActionWillClearYourSearchResultsAreYouSure:
          "此操作将清除当前搜索结果，确定继续吗？",
        cellAlreadyMerged: "单元格已合并",
        invalidMergeProperties: "无法合并单个单元格",
        thereIsAConflictWithAnotherMergedCell: "与其他合并单元格冲突",
        columnName: "列名",
        noCellsSelected: "未选中单元格",
        search: "查找",
        noRecordsFound: "未找到匹配记录",
        saveAs: "另存为",
        about: "关于",
      },
      contextMenu: (obj, x, y, _e) => {
        const items: MenuItem[] = [];
        if (y === null && x !== null) {
          const colNum = parseInt(x, 10);
          if (Number.isNaN(colNum) || colNum < 0) return null;
          const cur = selRange(obj);
          if (
            !cur ||
            cur[1] !== 0 ||
            cur[3] !== obj.rows.length - 1 ||
            colNum < cur[0] ||
            colNum > cur[2]
          ) {
            obj.updateSelectionFromCoords(
              colNum,
              0,
              colNum,
              Math.max(0, obj.rows.length - 1)
            );
          }
          items.push(
            {
              title: "在左侧插入列",
              onclick: () => obj.insertColumn(1, colNum, true),
            },
            {
              title: "在右侧插入列",
              onclick: () => obj.insertColumn(1, colNum, false),
            },
            {
              title: "删除此列",
              disabled: obj.headers.length <= 1,
              onclick: () => deleteColsSafe(obj, colNum, 1),
            },
            { type: "line" },
            {
              title: "自适应列宽",
              onclick: () => autoFitColumn(colNum),
            },
            { type: "line" },
            {
              title: "升序排列 (A→Z)",
              onclick: () => sortCol(colNum, false),
            },
            {
              title: "降序排列 (Z→A)",
              onclick: () => sortCol(colNum, true),
            }
          );
          return items;
        }

        if (x === null && y !== null) {
          const rowNum = parseInt(y, 10);
          if (Number.isNaN(rowNum) || rowNum < 0) return null;
          const cur = selRange(obj);
          if (
            !cur ||
            cur[0] !== 0 ||
            cur[2] !== obj.headers.length - 1 ||
            rowNum < cur[1] ||
            rowNum > cur[3]
          ) {
            obj.updateSelectionFromCoords(
              0,
              rowNum,
              Math.max(0, obj.headers.length - 1),
              rowNum
            );
          }
          const singleRowDisabled = isWindowed
            ? (tab.sheetData[idx]?.length ?? 0) <= 1
            : obj.rows.length <= 1;
          items.push(
            {
              title: "在上方插入行",
              onclick: () => insertRowAt(rowNum, true, 0),
            },
            {
              title: "在下方插入行",
              onclick: () => insertRowAt(rowNum, false, 0),
            },
            {
              title: "删除此行",
              disabled: singleRowDisabled,
              onclick: () => deleteRowsAt(rowNum, 1, 0),
            }
          );
          return items;
        }

        if (x === null || y === null) return null;
        const colNum = parseInt(x, 10);
        const rowNum = parseInt(y, 10);
        if (Number.isNaN(colNum) || Number.isNaN(rowNum)) return null;

        const cur = selRange(obj);
        if (
          !cur ||
          colNum < cur[0] ||
          colNum > cur[2] ||
          rowNum < cur[1] ||
          rowNum > cur[3]
        ) {
          obj.updateSelectionFromCoords(colNum, rowNum, colNum, rowNum);
        }

        const deleteDisabled = isWindowed
          ? (tab.sheetData[idx]?.length ?? 0) <= 1
          : obj.rows.length <= 1;

        items.push(
          {
            title: "剪切",
            shortcut: "⌘X",
            onclick: () => hooks.onCut(),
          },
          {
            title: "复制",
            shortcut: "⌘C",
            onclick: () => hooks.onCopy(),
          },
          {
            title: "粘贴",
            shortcut: "⌘V",
            onclick: () => hooks.onPaste(),
          },
          { type: "line" },
          {
            title: "在上方插入行",
            onclick: () => {
              const r = selRange(obj);
              insertRowAt(r ? r[1] : rowNum, true, r ? r[0] : colNum);
            },
          },
          {
            title: "在下方插入行",
            onclick: () => {
              const r = selRange(obj);
              insertRowAt(r ? r[3] : rowNum, false, r ? r[0] : colNum);
            },
          },
          {
            title: "删除选中行",
            disabled: deleteDisabled,
            onclick: () => {
              const r = selRange(obj);
              if (r) deleteRowsAt(r[1], r[3] - r[1] + 1, r[0]);
              else deleteRowsAt(rowNum, 1, colNum);
            },
          },
          { type: "line" },
          {
            title: "在左侧插入列",
            onclick: () => {
              const r = selRange(obj);
              obj.insertColumn(1, r ? r[0] : colNum, true);
            },
          },
          {
            title: "在右侧插入列",
            onclick: () => {
              const r = selRange(obj);
              obj.insertColumn(1, r ? r[2] : colNum, false);
            },
          },
          {
            title: "删除选中列",
            disabled: obj.headers.length <= 1,
            onclick: () => {
              const r = selRange(obj);
              if (r) deleteColsSafe(obj, r[0], r[2] - r[0] + 1);
              else deleteColsSafe(obj, colNum, 1);
            },
          },
          { type: "line" },
          {
            title: "合并 / 拆分单元格",
            onclick: () => hooks.onMergeToggle(),
          },
          {
            title: "清除内容",
            onclick: () => clearSelection(obj),
          },
          {
            title: "清除格式",
            onclick: () => hooks.onClearFormat(),
          },
          { type: "line" },
          {
            title: "自适应列宽",
            onclick: () => autoFitColumn(colNum),
          },
          {
            title: "升序排列 (A→Z)",
            onclick: () => sortCol(colNum, false),
          },
          {
            title: "降序排列 (Z→A)",
            onclick: () => sortCol(colNum, true),
          }
        );
        return items;
      },
      onload: () => {
        scheduleFreezeRows();
        // onchangestyle etc. still fire synchronously after onload during init
        readyTimer = window.setTimeout(() => {
          if (destroyed) return;
          ready = true;
          if (!selectionInitialized) {
            const selTarget = localSel ?? [0, 0, 0, 0];
            inst?.updateSelectionFromCoords(
              selTarget[0],
              selTarget[1],
              selTarget[2],
              selTarget[3]
            );
          }
        }, 0);
      },
      onselection: (_el, x1, y1, x2, y2) => {
        selectionInitialized = true;
        hooks.onSelect(+x1, windowStart + +y1, +x2, windowStart + +y2);
      },
      onchangestyle: (ref) => {
        if (!ready) return;
        if (applying) {
          hooks.onStyleSync();
          return;
        }
        pullStyles(ref);
        hooks.onStyleSync();
        trimHistory(inst);
        hooks.onMutate();
      },
      onafterchanges: (_el, records) => {
        if (!ready || suppressMutate > 0) return;
        if (!Array.isArray(records) || records.length === 0) return;
        const fullData = tab.sheetData[idx] ?? (tab.sheetData[idx] = []);
        let touched = false;
        const rowLimit = inst?.rows.length ?? 0;
        for (const rec of records) {
          if (!rec || !("newValue" in rec)) continue;
          const x = Number(rec.x);
          const y = Number(rec.y);
          if (Number.isNaN(x) || Number.isNaN(y) || x < 0 || y < 0) continue;
          const globalR = windowStart + y;
          while (fullData.length <= globalR) fullData.push([]);
          const row = fullData[globalR]!;
          while (row.length <= x) row.push("");
          row[x] =
            rec.newValue === null || rec.newValue === undefined
              ? ""
              : String(rec.newValue);
          if (x + 1 > cachedMaxCols) cachedMaxCols = x + 1;
          if (isWindowed && y + 1 > loadedSliceLen && y < rowLimit) {
            loadedSliceLen = y + 1;
          }
          touched = true;
        }
        if (!touched) return;
        trimHistory(inst);
        hooks.onMutate();
      },
      oninsertrow: (_el, rowIndex, n, _cells, insertBefore) => {
        // keep tab.sheetStyle rows aligned with the grid (sheetData re-syncs itself)
        const g = tab.sheetStyle[idx];
        const at = windowStart + (insertBefore ? +rowIndex : +rowIndex + 1);
        if (g) {
          while (g.length < at) g.push([]);
          g.splice(at, 0, ...Array.from({ length: +n }, () => []));
        }
        applyFreezeRows();
        mutate();
      },
      ondeleterow: (_el, rowIndex, n) => {
        const g = tab.sheetStyle[idx];
        const at = windowStart + +rowIndex;
        if (g && at < g.length) g.splice(at, +n);
        applyFreezeRows();
        mutate();
      },
      oninsertcolumn: (_el, colIndex, n, _cells, insertBefore) => {
        const at = insertBefore ? +colIndex : +colIndex + 1;
        const count = +n;
        const pad = count > 1 ? new Array<undefined>(count).fill(undefined) : null;
        for (const row of tab.sheetStyle[idx] ?? []) {
          if (row.length > at) {
            if (count === 1) row.splice(at, 0, undefined);
            else if (count > 1) row.splice(at, 0, ...pad!);
          }
        }
        cachedMaxCols = Math.max(
          cachedMaxCols + count,
          inst?.headers.length ?? 1
        );
        shiftOffPageColumnsForInsert(at, count);
        mutate();
      },
      ondeletecolumn: (_el, colIndex, n) => {
        const at = +colIndex;
        const count = +n;
        for (const row of tab.sheetStyle[idx] ?? []) {
          if (row.length > at) row.splice(at, count);
        }
        cachedMaxCols = Math.max(1, cachedMaxCols - count);
        shiftOffPageColumnsForDelete(at, count);
        mutate();
      },
      onmoverow: (_el, from, to) => {
        const g = tab.sheetStyle[idx];
        const gFrom = windowStart + +from;
        const gTo = windowStart + +to;
        if (g && (gFrom < g.length || gTo < g.length)) {
          while (g.length <= Math.max(gFrom, gTo)) g.push([]);
          const [r] = g.splice(gFrom, 1);
          g.splice(gTo, 0, r ?? []);
        }
        applyFreezeRows();
        mutate();
      },
      onmovecolumn: (_el, from, to) => {
        const f = +from;
        const t = +to;
        for (const row of tab.sheetStyle[idx] ?? []) {
          if (f < row.length) {
            const [c] = row.splice(f, 1);
            row.splice(t, 0, c);
          }
        }
        if (isWindowed) {
          const fullData = tab.sheetData[idx] ?? [];
          const pageEnd = windowStart + loadedSliceLen;
          for (let r = 0; r < fullData.length; r++) {
            if (r >= windowStart && r < pageEnd) continue;
            const row = fullData[r];
            if (row && (f < row.length || t < row.length)) {
              while (row.length <= Math.max(f, t)) row.push("");
              const [c] = row.splice(f, 1);
              row.splice(t, 0, c ?? "");
            }
          }
        }
        mutate();
      },
      onsort: () => {
        const rec = inst?.history?.[inst.historyIndex] as HistRec | undefined;
        syncStyleGridForHistory(rec, false);
        afterHistoryOrSort(rec);
      },
      onundo: (_el, record) => {
        if (!record) return;
        syncedInHistoryEvent = true;
        const rec = record as HistRec;
        syncStyleGridForHistory(rec, true);
        afterHistoryOrSort(rec);
      },
      onredo: (_el, record) => {
        if (!record) return;
        syncedInHistoryEvent = true;
        const rec = record as HistRec;
        syncStyleGridForHistory(rec, false);
        afterHistoryOrSort(rec);
      },
      onmerge: (_el, mergeInitialCell, colspan, rowspan) => {
        if (!ready) return;
        const pos = parseCellName(mergeInitialCell);
        if (pos) {
          const [c0, r0] = pos;
          const fullData = tab.sheetData[idx];
          if (fullData) {
            for (let dr = 0; dr < rowspan; dr++) {
              const row = fullData[windowStart + r0 + dr];
              if (!row) continue;
              for (let dc = 0; dc < colspan; dc++) {
                if (dr === 0 && dc === 0) continue;
                if (dc < row.length && row[dc] !== "") row[dc] = "";
              }
            }
          }
        }
        syncMerges();
        trimHistory(inst);
        hooks.onMutate();
      },
      onresizecolumn: (_el, col, newWidth) => {
        mutatedInResizeEvent = true;
        if (!ready) return;
        const widths = tab.sheetWidths[idx] ?? (tab.sheetWidths[idx] = []);
        if (
          !Array.isArray(col) &&
          !Array.isArray(newWidth) &&
          widths.length >= (inst?.headers.length ?? 0)
        ) {
          const c =
            typeof col === "number"
              ? col
              : typeof col === "string"
                ? parseInt(col, 10)
                : NaN;
          const w = Math.max(0, Math.round(parseFloat(String(newWidth))) || 0);
          if (!Number.isNaN(c) && c >= 0) {
            widths[c] = w;
          } else {
            syncWidths();
          }
        } else {
          syncWidths();
        }
        trimHistory(inst);
        hooks.onMutate();
      },
      onresizerow: () => {
        applyFreezeRows();
        if (!ready) return;
        trimHistory(inst);
        hooks.onMutate();
      },
    });

    patchSelectionMergeBehavior(inst, gridHost);
  }

  const initialPages = sheetPages(tab);
  while (initialPages.length <= idx) initialPages.push(0);
  mountWindowPage(isWindowed ? (initialPages[idx] ?? 0) : 0);

  // double-click right border of column header to auto-fit column width
  const onHeaderDblClick = (e: MouseEvent): void => {
    const target = e.target as HTMLElement | null;
    const td = target?.closest<HTMLTableCellElement>("thead > tr > td");
    if (!td || !el.contains(td)) return;
    const xAttr = td.getAttribute("data-x");
    if (xAttr === null) return;
    const colIndex = parseInt(xAttr, 10);
    if (Number.isNaN(colIndex) || colIndex < 0) return;
    const rect = td.getBoundingClientRect();
    if (rect.right - e.clientX <= 8) {
      e.preventDefault();
      e.stopPropagation();
      autoFitColumn(colIndex);
    }
  };
  el.addEventListener("dblclick", onHeaderDblClick);

  // live merges of the mounted grid → Merge[] for the save payload
  function liveMerges(): Merge[] {
    const m = inst?.getMerge();
    const out: Merge[] = [];
    if (m && typeof m === "object" && !Array.isArray(m)) {
      for (const [name, span] of Object.entries(m)) {
        const pos = parseCellName(name);
        if (pos) out.push({ r: pos[1], c: pos[0], cs: +span[0], rs: +span[1] });
      }
    }
    return out;
  }

  function syncWidths(): void {
    if (!inst) return;
    const w = inst.getWidth();
    if (Array.isArray(w)) {
      tab.sheetWidths[idx] = w.map((x) =>
        Math.max(0, Math.round(parseFloat(String(x))) || 0)
      );
    }
  }

  function syncMerges(): void {
    if (!inst) return;
    if (!isWindowed) {
      tab.sheetMerges[idx] = liveMerges();
      return;
    }
    const prevEnd = windowStart + loadedSliceLen;
    const preservedMerges = (tab.sheetMerges[idx] ?? []).filter(
      (m) => m.r + m.rs <= windowStart || m.r >= prevEnd
    );
    const pageMerges = liveMerges().map((m) => ({
      ...m,
      r: m.r + windowStart,
    }));
    tab.sheetMerges[idx] = [...preservedMerges, ...pageMerges];
  }

  function sync(): void {
    if (!inst) return;
    const pageData = inst
      .getData()
      .map((r) => r.map((v) => (v === null || v === undefined ? "" : String(v))));
    syncMerges();
    if (!isWindowed) {
      tab.sheetData[idx] = pageData;
      cachedMaxCols = maxRowWidth(pageData);
    } else {
      if (!tab.sheetData[idx]) tab.sheetData[idx] = [];
      const fullData = tab.sheetData[idx]!;
      fullData.splice(windowStart, loadedSliceLen, ...pageData);
      loadedSliceLen = pageData.length;
      const pageMaxCols = maxRowWidth(pageData);
      if (pageMaxCols > cachedMaxCols) cachedMaxCols = pageMaxCols;
    }
    syncWidths();
  }

  function mutate(): void {
    if (!ready) return;
    sync();
    hooks.onMutate();
  }

  // apply a CellStyle patch to every cell in the range; grid is source of
  // truth, only patched css properties (plus auto-contrast when c/bg changes)
  // are pushed in one call
  function applyStyle(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    patch: Partial<CellStyle>
  ): void {
    if (!inst) return;
    const r1 = Math.min(y1, y2);
    const r2 = Math.max(y1, y2);
    const c1 = Math.min(x1, x2);
    const c2 = Math.max(x1, x2);
    const visCount = visibleRowCount();
    const cssMap: Record<string, string> = {};
    for (let r = r1; r <= r2; r++) {
      const localR = r - windowStart;
      const inPage = localR >= 0 && localR < visCount;
      for (let c = c1; c <= c2; c++) {
        const next: CellStyle = { ...(cellStyleAt(tab, idx, r, c) ?? {}), ...patch };
        for (const k of Object.keys(next) as (keyof CellStyle)[]) {
          const v = next[k];
          if (v === undefined || v === false || v === "") delete next[k];
        }
        writeStyle(tab, idx, r, c, Object.keys(next).length ? next : undefined);
        if (inPage) {
          const name = `${colName(c)}${localR + 1}`;
          const raw = inst.getValueFromCoords(c, localR);
          const val =
            raw === null || raw === undefined
              ? (tab.sheetData[idx]?.[r]?.[c] ?? "")
              : String(raw);
          const css = displayCss(name, next, val, false, patch);
          if (css) cssMap[name] = css;
        }
      }
    }
    if (Object.keys(cssMap).length > 0) {
      applying++;
      try {
        inst.setStyle(cssMap, null, null, true);
      } finally {
        applying--;
      }
      trimHistory(inst);
    }
  }

  function applyBorder(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    preset: BorderPreset | (string & {})
  ): void {
    if (!inst) return;
    const r1 = Math.min(y1, y2);
    const r2 = Math.max(y1, y2);
    const c1 = Math.min(x1, x2);
    const c2 = Math.max(x1, x2);
    const visCount = visibleRowCount();
    const cssMap: Record<string, string> = {};
    let changed = false;

    for (let r = r1; r <= r2; r++) {
      const localR = r - windowStart;
      const inPage = localR >= 0 && localR < visCount;
      for (let c = c1; c <= c2; c++) {
        const prev = cellStyleAt(tab, idx, r, c);
        let nextBd: string;
        if (preset === "all") {
          nextBd = "tblr";
        } else if (preset === "none") {
          nextBd = "none";
        } else if (preset === "bottom") {
          nextBd = mergeBd(prev?.bd, "b", "B");
        } else if (preset === "thick-bottom") {
          nextBd = mergeBd(prev?.bd, "B", "b");
        } else if (preset === "outer") {
          let add = "";
          if (r === r1) add += "t";
          if (r === r2) add += "b";
          if (c === c1) add += "l";
          if (c === c2) add += "r";
          if (!add) continue;
          nextBd = mergeBd(prev?.bd, add);
        } else {
          continue;
        }
        const next: CellStyle = { ...(prev ?? {}), bd: nextBd };
        writeStyle(tab, idx, r, c, next);
        changed = true;
        if (inPage) {
          const name = `${colName(c)}${localR + 1}`;
          cssMap[name] = borderCss(next.bd, true);
        }
      }
    }

    if (Object.keys(cssMap).length > 0) {
      applying++;
      try {
        inst.setStyle(cssMap, null, null, true);
      } finally {
        applying--;
      }
    }
    if (changed) {
      trimHistory(inst);
      if (ready) hooks.onMutate();
      hooks.onStyleSync();
    }
  }

  function applyNumFmt(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    action: NumFmtAction | (string & {})
  ): void {
    if (!inst) return;
    const r1 = Math.min(y1, y2);
    const r2 = Math.max(y1, y2);
    const c1 = Math.min(x1, x2);
    const c2 = Math.max(x1, x2);
    const visCount = visibleRowCount();
    const updates: { x: number; y: number; newValue: string }[] = [];
    let offPageValueChanged = false;
    let styleChanged = false;
    const isIncDec = action === "inc-dec" || action === "dec-dec";

    const explicitNf =
      action === "general"
        ? "General"
        : action === "comma0"
          ? "#,##0"
          : action === "comma2"
            ? "#,##0.00"
            : action === "percent1"
              ? "0.0%"
              : action === "currency2"
                ? "¥#,##0.00"
                : null;

    for (let r = r1; r <= r2; r++) {
      const localR = r - windowStart;
      const inPage = localR >= 0 && localR < visCount;
      for (let c = c1; c <= c2; c++) {
        const raw = inPage
          ? inst.getValueFromCoords(c, localR)
          : tab.sheetData[idx]?.[r]?.[c];
        const curText = raw === null || raw === undefined ? "" : String(raw);
        if (curText.trim() === "") continue;
        const curStyle = cellStyleAt(tab, idx, r, c);

        if (curText.trim().startsWith("=")) {
          if (explicitNf !== null && curStyle?.nf !== explicitNf) {
            writeStyle(tab, idx, r, c, { ...(curStyle ?? {}), nf: explicitNf });
            styleChanged = true;
          }
          continue;
        }

        const num = parseNumericValue(curText);
        if (num === null) {
          if (explicitNf !== null && curStyle?.nf !== explicitNf) {
            writeStyle(tab, idx, r, c, { ...(curStyle ?? {}), nf: explicitNf });
            styleChanged = true;
          }
          continue;
        }

        let newNf: string;
        let newText: string;
        if (action === "general") {
          newNf = "General";
          const clean = Number(num.toPrecision(12));
          newText = String(Object.is(clean, -0) ? 0 : clean);
        } else if (action === "comma0") {
          newNf = "#,##0";
          newText = formatWithSpec(num, 0, "", true, false);
        } else if (action === "comma2") {
          newNf = "#,##0.00";
          newText = formatWithSpec(num, 2, "", true, false);
        } else if (action === "percent1") {
          newNf = "0.0%";
          newText = formatWithSpec(num, 1, "", false, true);
        } else if (action === "currency2") {
          newNf = "¥#,##0.00";
          newText = formatWithSpec(num, 2, "¥", true, false);
        } else if (isIncDec) {
          const st = detectDecState(curStyle?.nf, curText);
          const nextDec = Math.max(
            0,
            Math.min(6, st.decimals + (action === "inc-dec" ? 1 : -1))
          );
          newNf = buildNfPattern(nextDec, st.prefix, st.useComma, st.isPct);
          newText = formatWithSpec(num, nextDec, st.prefix, st.useComma, st.isPct);
        } else {
          continue;
        }

        if (newText !== curText) {
          if (inPage) {
            updates.push({ x: c, y: localR, newValue: newText });
          } else {
            setDataCell(r, c, newText);
            offPageValueChanged = true;
          }
        }
        if (curStyle?.nf !== newNf) {
          writeStyle(tab, idx, r, c, { ...(curStyle ?? {}), nf: newNf });
          styleChanged = true;
        }
      }
    }

    if (updates.length > 0) {
      suppressMutate++;
      try {
        inst.setValue(updates);
      } finally {
        suppressMutate--;
      }
    }
    if (updates.length > 0 || offPageValueChanged || styleChanged) {
      mutate();
      hooks.onStyleSync();
      const cur = selRange(inst);
      if (cur) {
        hooks.onSelect(
          cur[0],
          windowStart + cur[1],
          cur[2],
          windowStart + cur[3]
        );
      }
    }
  }

  function clearStyle(x1: number, y1: number, x2: number, y2: number): void {
    if (!inst) return;
    const r1 = Math.min(y1, y2);
    const r2 = Math.max(y1, y2);
    const c1 = Math.min(x1, x2);
    const c2 = Math.max(x1, x2);
    const visCount = visibleRowCount();
    const cssMap: Record<string, string> = {};
    for (let r = r1; r <= r2; r++) {
      const localR = r - windowStart;
      const inPage = localR >= 0 && localR < visCount;
      for (let c = c1; c <= c2; c++) {
        const cleared: CellStyle = { bd: "none", nf: "General" };
        writeStyle(tab, idx, r, c, cleared);
        if (inPage) {
          const name = `${colName(c)}${localR + 1}`;
          const raw = inst.getValueFromCoords(c, localR);
          const val =
            raw === null || raw === undefined
              ? (tab.sheetData[idx]?.[r]?.[c] ?? "")
              : String(raw);
          cssMap[name] = displayCss(name, cleared, val, true);
        }
      }
    }
    if (Object.keys(cssMap).length > 0) {
      applying++;
      try {
        inst.setStyle(cssMap, null, null, true);
      } finally {
        applying--;
      }
    }
    trimHistory(inst);
    if (ready) hooks.onMutate();
    hooks.onStyleSync();
  }

  function setFreeze(row: number, col: number): void {
    const nextRow = Math.max(0, Math.floor(row));
    const nextCol = Math.max(0, Math.floor(col));
    while (tab.sheetFreeze.length <= idx) {
      tab.sheetFreeze.push({ row: 0, col: 0 });
    }
    tab.sheetFreeze[idx] = {
      row: nextRow,
      col: nextCol,
      cleared: nextRow === 0 && nextCol === 0,
    };
    if (inst) {
      for (const node of el.querySelectorAll<HTMLElement>(".jexcel_freezed")) {
        node.classList.remove("jexcel_freezed");
        node.style.left = "";
      }
      inst.options.freezeColumns = nextCol;
      (
        inst as unknown as { updateFreezePosition?: () => void }
      ).updateFreezePosition?.();
      applyFreezeRows();
    }
    hooks.onMutate();
    hooks.onStyleSync();
  }

  function getFreeze(): { row: number; col: number } {
    return {
      row: tab.sheetFreeze[idx]?.row ?? sheet?.freezeRow ?? 0,
      col: tab.sheetFreeze[idx]?.col ?? sheet?.freezeCol ?? 0,
    };
  }

  function isNumericCellAt(c: number, localR: number): boolean {
    if (!inst) return false;
    const raw = inst.getValueFromCoords(c, localR);
    const str = raw === null || raw === undefined ? "" : String(raw);
    if (!str.trim()) return false;
    if (str.trim().startsWith("=")) {
      const shown = tdAt(c, localR)?.textContent ?? "";
      return parseNumericValue(shown) !== null;
    }
    return parseNumericValue(str) !== null;
  }

  function autoSum(fn: AutoSumFn): void {
    if (!inst) return;
    const r = selRange(inst);
    if (!r) return;
    const [x1, y1, x2, y2] = r;
    const updates: { x: number; y: number; newValue: string }[] = [];
    let selOut: [number, number, number, number];

    if (x1 !== x2 || y1 !== y2) {
      if (y2 > y1) {
        const targetRow = y2 + 1;
        if (!isWindowed) {
          if (targetRow >= inst.rows.length) {
            inst.insertRow(1, inst.rows.length - 1, 0);
          }
          for (let c = x1; c <= x2; c++) {
            updates.push({
              x: c,
              y: targetRow,
              newValue: `=${fn}(${colName(c)}${y1 + 1}:${colName(c)}${y2 + 1})`,
            });
          }
          selOut = [x1, targetRow, x2, targetRow];
        } else if (targetRow < inst.rows.length) {
          for (let c = x1; c <= x2; c++) {
            updates.push({
              x: c,
              y: targetRow,
              newValue: `=${fn}(${colName(c)}${y1 + windowStart + 1}:${colName(c)}${y2 + windowStart + 1})`,
            });
          }
          selOut = [x1, targetRow, x2, targetRow];
        } else {
          sync();
          const targetGlobalRow = windowStart + targetRow;
          const fullData = tab.sheetData[idx] ?? (tab.sheetData[idx] = []);
          const width = maxRowWidth(fullData);
          while (fullData.length <= targetGlobalRow) {
            fullData.push(new Array<string>(width).fill(""));
          }
          for (let c = x1; c <= x2; c++) {
            setDataCell(
              targetGlobalRow,
              c,
              `=${fn}(${colName(c)}${y1 + windowStart + 1}:${colName(c)}${y2 + windowStart + 1})`
            );
          }
          hooks.onMutate();
          selectGlobalRange(x1, targetGlobalRow, x2, targetGlobalRow);
          return;
        }
      } else {
        const targetCol = x2 + 1;
        if (targetCol >= inst.headers.length) {
          inst.insertColumn(1, inst.headers.length - 1, false);
        }
        updates.push({
          x: targetCol,
          y: y1,
          newValue: `=${fn}(${colName(x1)}${y1 + windowStart + 1}:${colName(x2)}${y1 + windowStart + 1})`,
        });
        selOut = [targetCol, y1, targetCol, y1];
      }
    } else {
      let top = -1;
      for (let row = y1 - 1; row >= 0; row--) {
        if (!isNumericCellAt(x1, row)) break;
        top = row;
      }
      let formula: string;
      if (top !== -1) {
        formula = `=${fn}(${colName(x1)}${top + windowStart + 1}:${colName(x1)}${y1 + windowStart})`;
      } else {
        let left = -1;
        for (let col = x1 - 1; col >= 0; col--) {
          if (!isNumericCellAt(col, y1)) break;
          left = col;
        }
        if (left !== -1) {
          formula = `=${fn}(${colName(left)}${y1 + windowStart + 1}:${colName(x1 - 1)}${y1 + windowStart + 1})`;
        } else {
          formula = `=${fn}()`;
        }
      }
      updates.push({ x: x1, y: y1, newValue: formula });
      selOut = [x1, y1, x1, y1];
    }

    suppressMutate++;
    try {
      inst.setValue(updates);
    } finally {
      suppressMutate--;
    }
    mutate();
    inst.updateSelectionFromCoords(selOut[0], selOut[1], selOut[2], selOut[3]);
    hooks.onSelect(
      selOut[0],
      windowStart + selOut[1],
      selOut[2],
      windowStart + selOut[3]
    );
  }

  /* ---- Find & Replace ---- */

  function clearFindClasses(): void {
    for (const td of highlightedTds) {
      td.classList.remove("find-match", "find-active");
    }
    highlightedTds = [];
    if (activeTd) {
      activeTd.classList.remove("find-active");
      activeTd = null;
    }
  }

  function tdAt(col: number, localRow: number): HTMLTableCellElement | null {
    if (!inst || localRow < 0 || col < 0) return null;
    return (inst as unknown as RawJspreadsheet).records[localRow]?.[col] ?? null;
  }

  function applyVisibleFindMarks(): void {
    clearFindClasses();
    if (matches.length === 0) return;
    const visEnd = windowStart + visibleRowCount();
    let lo = 0;
    let hi = matches.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (matches[mid]![1] < windowStart) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < matches.length; i++) {
      const m = matches[i]!;
      if (m[1] >= visEnd) break;
      const td = tdAt(m[0], m[1] - windowStart);
      if (td) {
        td.classList.add("find-match");
        highlightedTds.push(td);
      }
    }
  }

  function find(query: string, matchCase: boolean): number {
    clearFindClasses();
    matches = [];
    lastQuery = query;
    lastMatchCase = matchCase;
    if (!inst || !query) return 0;

    const needle = matchCase ? query : query.toLowerCase();
    const gridData = tab.sheetData[idx] ?? [];
    const visEnd = windowStart + visibleRowCount();
    for (let r = 0; r < gridData.length; r++) {
      const row = gridData[r];
      if (!row) continue;
      for (let c = 0; c < row.length; c++) {
        const raw = row[c];
        const str = raw === null || raw === undefined ? "" : String(raw);
        if (!str) continue;
        const hay = matchCase ? str : str.toLowerCase();
        if (hay.includes(needle)) {
          matches.push([c, r]);
          if (r >= windowStart && r < visEnd) {
            const td = tdAt(c, r - windowStart);
            if (td) {
              td.classList.add("find-match");
              highlightedTds.push(td);
            }
          }
        }
      }
    }
    return matches.length;
  }

  function goto(index: number): void {
    if (activeTd) {
      activeTd.classList.remove("find-active");
      activeTd = null;
    }
    const match = matches[index];
    if (!match || !inst) return;
    const [c, globalR] = match;
    if (
      isWindowed &&
      (globalR < windowStart || globalR >= windowStart + loadedSliceLen)
    ) {
      mountWindowPage(Math.max(0, Math.floor(globalR / SHEET_PAGE_SIZE)));
      applyVisibleFindMarks();
    }
    const localR = globalR - windowStart;
    const td = tdAt(c, localR);
    if (td) {
      td.classList.add("find-active");
      activeTd = td;
      td.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    inst?.updateSelectionFromCoords(c, localR, c, localR);
  }

  function replace(index: number, replacement: string): number {
    if (!inst || !lastQuery) return 0;
    const match = matches[index];
    if (!match) return matches.length;
    const [c, globalR] = match;
    const inPage =
      globalR >= windowStart && globalR < windowStart + visibleRowCount();
    const raw = inPage
      ? inst.getValueFromCoords(c, globalR - windowStart)
      : tab.sheetData[idx]?.[globalR]?.[c];
    const cur = raw === null || raw === undefined ? "" : String(raw);
    const re = new RegExp(escapeRegExp(lastQuery), lastMatchCase ? "" : "i");
    const nextVal = cur.replace(re, () => replacement);
    if (nextVal !== cur) {
      setDataCell(globalR, c, nextVal);
      if (inPage) {
        suppressMutate++;
        try {
          inst.setValueFromCoords(c, globalR - windowStart, nextVal);
        } finally {
          suppressMutate--;
        }
      }
      trimHistory(inst);
      if (ready) hooks.onMutate();
    }
    const needle = lastMatchCase ? lastQuery : lastQuery.toLowerCase();
    const hay = lastMatchCase ? nextVal : nextVal.toLowerCase();
    if (!hay.includes(needle)) {
      matches.splice(index, 1);
      if (inPage) {
        const td = tdAt(c, globalR - windowStart);
        if (td) {
          td.classList.remove("find-match", "find-active");
          const hIdx = highlightedTds.indexOf(td);
          if (hIdx !== -1) highlightedTds.splice(hIdx, 1);
          if (activeTd === td) activeTd = null;
        }
      }
    }
    return matches.length;
  }

  function replaceAll(replacement: string): number {
    if (!inst || !lastQuery || matches.length === 0) return 0;
    const re = new RegExp(escapeRegExp(lastQuery), lastMatchCase ? "g" : "gi");
    const visibleUpdates: { x: number; y: number; newValue: string }[] = [];
    let offPageChanged = false;
    let count = 0;
    const visCount = visibleRowCount();

    for (const [c, globalR] of matches) {
      const inPage = globalR >= windowStart && globalR < windowStart + visCount;
      const raw = inPage
        ? inst.getValueFromCoords(c, globalR - windowStart)
        : tab.sheetData[idx]?.[globalR]?.[c];
      const cur = raw === null || raw === undefined ? "" : String(raw);
      let hits = 0;
      const nextVal = cur.replace(re, () => {
        hits++;
        return replacement;
      });
      if (hits > 0) {
        count += hits;
        if (nextVal !== cur) {
          setDataCell(globalR, c, nextVal);
          if (inPage) {
            visibleUpdates.push({
              x: c,
              y: globalR - windowStart,
              newValue: nextVal,
            });
          } else {
            offPageChanged = true;
          }
        }
      }
    }
    if (visibleUpdates.length > 0) {
      suppressMutate++;
      try {
        inst.setValue(visibleUpdates);
      } finally {
        suppressMutate--;
      }
    }
    if (visibleUpdates.length > 0 || offPageChanged) {
      trimHistory(inst);
      if (ready) hooks.onMutate();
    }
    return count;
  }

  function clear(): void {
    lastQuery = "";
    lastMatchCase = false;
    matches = [];
    clearFindClasses();
  }

  function selectGlobalRange(
    x1: number,
    y1: number,
    x2: number,
    y2: number
  ): void {
    if (!inst) return;
    if (isWindowed) {
      if (y1 < windowStart || y1 >= windowStart + loadedSliceLen) {
        mountWindowPage(Math.max(0, Math.floor(y1 / SHEET_PAGE_SIZE)));
        if (matches.length > 0) applyVisibleFindMarks();
      }
      if (!inst) return;
      const ly1 = Math.max(0, y1 - windowStart);
      const ly2 = Math.min(
        Math.max(0, loadedSliceLen - 1),
        Math.max(0, y2 - windowStart)
      );
      inst.updateSelectionFromCoords(x1, ly1, x2, ly2);
    } else {
      inst.updateSelectionFromCoords(x1, y1, x2, y2);
    }
  }

  function goToPage(page: number): void {
    if (!isWindowed || !inst) return;
    const totalRows = tab.sheetData[idx]?.length ?? 0;
    const totalPages = Math.max(1, Math.ceil(totalRows / SHEET_PAGE_SIZE));
    const target = Math.max(0, Math.min(totalPages - 1, Math.floor(page)));
    if (target === currentPage) {
      pager?.update({
        page: currentPage,
        totalPages,
        startRow: totalRows === 0 ? 0 : windowStart + 1,
        endRow: totalRows === 0 ? 0 : windowStart + loadedSliceLen,
        totalRows,
      });
      return;
    }
    mountWindowPage(target);
    if (matches.length > 0) applyVisibleFindMarks();
  }

  function jumpToRow(row1Based: number): void {
    const totalRows = tab.sheetData[idx]?.length ?? 0;
    if (totalRows <= 0) return;
    const clamped = Math.max(1, Math.min(totalRows, Math.floor(row1Based)));
    const globalRow = clamped - 1;
    selectGlobalRange(0, globalRow, 0, globalRow);
    const localRow = globalRow - windowStart;
    tdAt(0, localRow)?.scrollIntoView({ block: "center", inline: "nearest" });
  }

  function getCellValue(col: number, globalRow: number): string {
    if (
      inst &&
      globalRow >= windowStart &&
      globalRow < windowStart + visibleRowCount()
    ) {
      const raw = inst.getValueFromCoords(col, globalRow - windowStart);
      return raw === null || raw === undefined ? "" : String(raw);
    }
    return tab.sheetData[idx]?.[globalRow]?.[col] ?? "";
  }

  function setCellValue(col: number, globalRow: number, val: string): void {
    if (col < 0 || globalRow < 0) return;
    if (
      inst &&
      globalRow >= windowStart &&
      globalRow < windowStart + visibleRowCount()
    ) {
      inst.setValueFromCoords(col, globalRow - windowStart, val);
      return;
    }
    setDataCell(globalRow, col, val);
    hooks.onMutate();
  }

  return {
    get inst() {
      return inst!;
    },
    isWindowed,
    getRowOffset() {
      return windowStart;
    },
    getCellValue,
    setCellValue,
    selectGlobalRange,
    goToPage,
    jumpToRow,
    sync,
    applyStyle,
    applyBorder,
    applyNumFmt,
    clearStyle,
    setFreeze,
    getFreeze,
    fit(_h: number) {
      scheduleFreezeRows();
    },
    undo() {
      if (!inst || inst.historyIndex < 0) return;
      syncedInHistoryEvent = false;
      inst.undo();
      if (!syncedInHistoryEvent) afterHistoryOrSort();
    },
    redo() {
      if (!inst || inst.historyIndex >= inst.history.length - 1) return;
      syncedInHistoryEvent = false;
      inst.redo();
      if (!syncedInHistoryEvent) afterHistoryOrSort();
    },
    selectAll() {
      inst?.selectAll();
    },
    insertRowHere(before = false) {
      if (!inst) return;
      const r = selRange(inst);
      const lastRow = Math.max(0, inst.rows.length - 1);
      const rowNum = r ? (before ? r[1] : r[3]) : before ? 0 : lastRow;
      insertRowAt(rowNum, before, r ? r[0] : 0);
    },
    insertColHere(before = false) {
      if (!inst) return;
      const r = selRange(inst);
      const lastCol = Math.max(0, inst.headers.length - 1);
      const colNum = r ? (before ? r[0] : r[2]) : before ? 0 : lastCol;
      inst.insertColumn(1, colNum, before);
    },
    deleteRowHere() {
      if (!inst) return;
      if (!isWindowed && inst.rows.length <= 1) return;
      const r = selRange(inst);
      if (!r) return;
      deleteRowsAt(r[1], r[3] - r[1] + 1, r[0]);
    },
    deleteColHere() {
      if (!inst || inst.headers.length <= 1) return;
      const r = selRange(inst);
      if (!r) return;
      deleteColsSafe(inst, r[0], r[2] - r[0] + 1);
    },
    sortColumn(desc: boolean) {
      if (!inst) return;
      const r = selRange(inst);
      const col = r ? r[0] : 0;
      sortCol(col, desc);
    },
    autoSum,
    setPainterCursor(active: boolean) {
      el.classList.toggle("painter-active", active);
    },
    autoFitColumn,
    dimensions() {
      return {
        rows: tab.sheetData[idx]?.length ?? 0,
        cols: cachedMaxCols,
      };
    },
    find,
    goto,
    replace,
    replaceAll,
    clear,
    destroy(opts?: { skipSync?: boolean }) {
      destroyed = true;
      clearTimeout(readyTimer);
      if (freezeRafId !== 0) {
        cancelAnimationFrame(freezeRafId);
        freezeRafId = 0;
      }
      prevFrozenRows = [];
      el.removeEventListener("dblclick", onHeaderDblClick);
      clearFindClasses();
      if (!opts?.skipSync) sync();
      if (inst) {
        const jss = jspreadsheet as unknown as { current: unknown };
        if (jss.current === inst) jss.current = null;
        const prevInst = inst;
        inst = null;
        prevInst.destroy();
        const rawPrev = prevInst as unknown as {
          history?: unknown[];
          records?: unknown[];
          rows?: unknown[];
          headers?: unknown[];
          highlighted?: unknown[];
        };
        rawPrev.history = [];
        rawPrev.records = [];
        rawPrev.rows = [];
        rawPrev.headers = [];
        rawPrev.highlighted = [];
      }
      pager?.destroy();
      pager = null;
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
  const sr = selRange(inst);
  if (!sr) return null;
  const sc = inst.selectedContainer;
  const bounds = sc && sc.length === 4 ? sc : sr;
  const x1 = Math.max(0, Math.min(bounds[0], bounds[2]));
  const y1 = Math.max(0, Math.min(bounds[1], bounds[3]));
  const x2 = Math.max(bounds[0], bounds[2]);
  const y2 = Math.max(bounds[1], bounds[3]);

  const rows = inst.rows ?? [];
  const maxR = rows.length;
  const maxC = inst.headers?.length ?? 0;
  const columns = inst.options?.columns ?? [];
  const lines: string[] = [];

  for (let r = y1; r <= y2 && r < maxR; r++) {
    if (rows[r]?.style.display === "none") continue;
    const cells: string[] = [];
    for (let c = x1; c <= x2 && c < maxC; c++) {
      if (columns[c]?.type === "hidden") continue;
      cells.push(tsvCell(inst.getValueFromCoords(c, r)));
    }
    if (cells.length > 0) lines.push(cells.join("\t"));
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

export function clearSelection(inst: Inst): void {
  const r = selRange(inst);
  if (!r) return;
  const cells: { x: number; y: number; newValue: string }[] = [];
  for (let y = r[1]; y <= r[3]; y++)
    for (let x = r[0]; x <= r[2]; x++) cells.push({ x, y, newValue: "" });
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
  const r = selRange(inst);
  if (!r) return;
  const [x0, y0] = r;
  const maxY = inst.rows?.length ?? 0;
  const maxX = inst.headers?.length ?? 0;
  const cells = parseTSV(text).flatMap((row, dy) =>
    row
      .map((v, dx) => ({ x: x0 + dx, y: y0 + dy, newValue: v }))
      .filter((c) => c.x < maxX && c.y < maxY)
  );
  if (cells.length) inst.setValue(cells);
}
