import type { Block, Seg } from "./api";
import type { FindTarget } from "./find";
import { syncPaperSelectionHighlight } from "./paperSelection";

export interface DocxInlineStyle {
  b: boolean;
  i: boolean;
  u: boolean;
  s: boolean;
  sz?: number;
  c?: string;
  bg?: string;
}

export interface DocxFormatState {
  b: boolean;
  i: boolean;
  u: boolean;
  s: boolean;
  sz: number | null;
  c: string | null;
  bg: string | null;
  style: string; // "Normal" | "Title" | "Heading1" | "Heading2" | "Heading3" | "Quote"
  align: string; // "left" | "center" | "right" | "justify"
  listType: "none" | "bullet" | "ordered";
  level: number;
  lh: number | null;
  inTable: boolean;
}

export interface OutlineItem {
  index: number;
  level: number;
  text: string;
}

export interface DocxStats {
  chars: number;
  paragraphs: number;
  readMins: number;
}

export interface DocxHooks {
  onMutate(): void;
  onStats(stats: DocxStats): void;
  onSelectionChange(state: DocxFormatState): void;
  onOutlineChange(items: OutlineItem[]): void;
  onContextMenu?(e: MouseEvent, inTable: boolean): void;
  onMouseUp?(): void;
}

export interface DocxHandle extends FindTarget {
  collect(): Block[];
  toggleInline(flag: "b" | "i" | "u" | "s"): void;
  setFontSize(pt: number | undefined): void;
  setTextColor(hex: string | undefined): void;
  setHighlightColor(hex: string | undefined): void;
  getInlineStyle(): DocxInlineStyle;
  applyInlineStyle(style: DocxInlineStyle): void;
  clearFormat(): void;
  setBlockStyle(style: string): void;
  setAlign(align: "left" | "center" | "right" | "justify"): void;
  toggleList(kind?: "bullet" | "ordered"): void;
  changeIndent(delta: 1 | -1): void;
  setLineHeight(lh: number | undefined): void;
  insertHr(): void;
  insertTable(rows?: number, cols?: number): void;
  tableOp(op: "addRow" | "addCol" | "delRow" | "delCol" | "delTable"): void;
  setPainterCursor(active: boolean): void;
  appendBlocks(newBlocks: Block[]): { undo: () => void };
  undo(): void;
  redo(): void;
  selectAll(): void;
  scrollToBlock(blockIndex: number): void;
  focus(): void;
  destroy(): void;
}

interface InlineFlags {
  b: boolean;
  i: boolean;
  u: boolean;
  s: boolean;
  sz?: number;
  c?: string;
  bg?: string;
}

interface SpanPatch {
  fontSize?: string | null;
  color?: string | null;
  backgroundColor?: string | null;
}

interface TextSlice {
  tn: Text;
  startOff: number;
  endOff: number;
}

interface SavedEndpoint {
  blockIdx: number;
  charOff: number;
}

const DEBOUNCE_STATS_OUTLINE_MS = 200;
const WS_OR_ZWSP_RE = /[\s\u200B]/;
const HEADING = /^(?:heading\s*|标题\s*)([1-6])$/i;
const TITLE = /^(?:title|标题)$/i;
const NORMAL = /^(?:normal|正文)$/i;
const QUOTE = /^(?:quote|引用|intense\s*quote|明显引用)$/i;
const BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "TABLE"]);
const INLINE_FMT_TAGS = new Set([
  "B",
  "STRONG",
  "I",
  "EM",
  "U",
  "S",
  "STRIKE",
  "DEL",
  "SPAN",
  "FONT",
]);

const trimEnd = (s: string): string => s.replace(/\n+$/, "");

function isHrBlock(el: Element | null): boolean {
  return (
    !!el &&
    (el.classList.contains("docx-hr") ||
      (el as HTMLElement).dataset?.hr === "1")
  );
}

function parseColor(c: string): [number, number, number] | null {
  let s = c.trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith("#")) {
    s = s.slice(1);
    if (s.length === 4 && s[3] === "0") return null;
    if (s.length === 3 || s.length === 4) {
      s = s
        .slice(0, 3)
        .split("")
        .map((ch) => ch + ch)
        .join("");
    }
    if (s.length === 8) {
      if (s.slice(6, 8) === "00") return null;
      s = s.slice(0, 6);
    }
    if (s.length !== 6 || /[^0-9a-f]/.test(s)) return null;
    return [
      parseInt(s.slice(0, 2), 16),
      parseInt(s.slice(2, 4), 16),
      parseInt(s.slice(4, 6), 16),
    ];
  }
  const m =
    /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(
      s
    );
  if (!m) return null;
  if (m[4] !== undefined) {
    const a = m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    if (!Number.isNaN(a) && a <= 0) return null;
  }
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function normColor(c: string | undefined): string | undefined {
  if (!c) return undefined;
  const trimmed = c.trim().toLowerCase();
  if (
    !trimmed ||
    trimmed === "inherit" ||
    trimmed === "initial" ||
    trimmed === "unset" ||
    trimmed === "currentcolor" ||
    trimmed === "transparent"
  ) {
    return undefined;
  }
  const p = parseColor(trimmed);
  if (p) {
    return (
      "#" +
      p
        .map((v) =>
          Math.max(0, Math.min(255, Math.round(v)))
            .toString(16)
            .padStart(2, "0")
        )
        .join("")
    );
  }
  return trimmed;
}

function parseFontSize(v: string): number | undefined {
  const m = /^([\d.]+)\s*(pt|px)$/i.exec(v.trim());
  if (!m) return undefined;
  const num = parseFloat(m[1]!);
  if (Number.isNaN(num) || num <= 0) return undefined;
  return m[2]!.toLowerCase() === "px"
    ? Math.round(num * 75) / 100
    : Math.round(num * 100) / 100;
}

function wrapSegNode(
  node: Node,
  fmt: {
    b?: boolean;
    i?: boolean;
    u?: boolean;
    s?: boolean;
    sz?: number;
    c?: string;
    bg?: string;
  }
): Node {
  let n: Node = node;
  if (fmt.s) {
    const el = document.createElement("s");
    el.appendChild(n);
    n = el;
  }
  if (fmt.u) {
    const el = document.createElement("u");
    el.appendChild(n);
    n = el;
  }
  if (fmt.i) {
    const el = document.createElement("i");
    el.appendChild(n);
    n = el;
  }
  if (fmt.b) {
    const el = document.createElement("b");
    el.appendChild(n);
    n = el;
  }
  if (fmt.sz || fmt.c || fmt.bg) {
    const span = document.createElement("span");
    if (fmt.sz) span.style.fontSize = `${fmt.sz}pt`;
    if (fmt.c) span.style.color = fmt.c;
    if (fmt.bg) span.style.backgroundColor = fmt.bg;
    span.appendChild(n);
    n = span;
  }
  return n;
}

function segEl(s: Seg): Node {
  return wrapSegNode(document.createTextNode(s.t), s);
}

function renderBlock(b: Block): HTMLElement {
  if (b.type === "table") {
    const t = document.createElement("table");
    if (b.orig >= 0) t.dataset.orig = String(b.orig);
    for (const row of b.rows ?? []) {
      const tr = document.createElement("tr");
      for (const c of row) {
        const td = document.createElement("td");
        td.textContent = c;
        tr.appendChild(td);
      }
      t.appendChild(tr);
    }
    return t;
  }
  if (b.hr) {
    const hr = document.createElement("p");
    hr.className = "docx-hr";
    hr.dataset.hr = "1";
    if (b.orig >= 0) hr.dataset.orig = String(b.orig);
    return hr;
  }
  const style = b.style?.trim() ?? "";
  const hm = style ? HEADING.exec(style) : null;
  const isTitle = !!style && TITLE.test(style);
  const tag = isTitle ? "h1" : hm ? `h${hm[1]}` : "p";
  const p = document.createElement(tag);
  if (b.orig >= 0) p.dataset.orig = String(b.orig);
  if (isTitle) p.className = "title";
  else if (style && !hm && !NORMAL.test(style)) p.dataset.style = style;
  if (b.listType === "ordered") {
    p.classList.add("ol");
    p.dataset.list = "1";
    p.dataset.listType = "ordered";
  } else if (b.list || b.listType === "bullet") {
    p.classList.add("li");
    p.dataset.list = "1";
    p.dataset.listType = "bullet";
  }
  if (b.level) p.style.marginLeft = `${b.level * 1.5}em`;
  if (b.lh) p.style.lineHeight = String(b.lh);
  if (b.align === "left" || b.align === "center" || b.align === "right") {
    p.style.textAlign = b.align;
  } else if (b.align === "both" || b.align === "distribute") {
    p.style.textAlign = "justify";
  }
  if (b.segs?.length) {
    for (const s of b.segs) {
      if (s.t !== "") p.appendChild(segEl(s));
    }
  } else if (b.text) {
    p.textContent = b.text;
  }
  return p;
}

function makeEmptyTable(rows: number, cols: number): HTMLTableElement {
  const rCount = Math.max(1, Math.floor(rows));
  const cCount = Math.max(1, Math.floor(cols));
  const table = document.createElement("table");
  for (let r = 0; r < rCount; r++) {
    const tr = document.createElement("tr");
    for (let c = 0; c < cCount; c++) {
      tr.appendChild(document.createElement("td"));
    }
    table.appendChild(tr);
  }
  return table;
}

function queryCmdState(cmd: string): boolean {
  try {
    return document.queryCommandState(cmd);
  } catch {
    return false;
  }
}

function inlineFlagsFromStyle(el: HTMLElement, cur: InlineFlags): InlineFlags {
  const next: InlineFlags = { ...cur };
  const tag = el.tagName;
  if (tag === "B" || tag === "STRONG") next.b = true;
  if (tag === "I" || tag === "EM") next.i = true;
  if (tag === "U") next.u = true;
  if (tag === "S" || tag === "STRIKE" || tag === "DEL") next.s = true;
  if (tag === "FONT") {
    const fc = el.getAttribute("color");
    if (fc) {
      const nc = normColor(fc);
      if (nc) next.c = nc;
    }
  }

  const st = el.style;
  if (st) {
    const fw = st.fontWeight.trim().toLowerCase();
    if (fw === "bold" || fw === "bolder") next.b = true;
    else if (fw === "normal" || fw === "lighter") next.b = false;
    else if (fw !== "") {
      const n = parseInt(fw, 10);
      if (!Number.isNaN(n)) next.b = n >= 600;
    }

    const fs = st.fontStyle.trim().toLowerCase();
    if (fs === "italic" || fs === "oblique") next.i = true;
    else if (fs === "normal") next.i = false;

    const td = (st.textDecorationLine || st.textDecoration || "").toLowerCase();
    if (td.includes("underline")) next.u = true;
    if (td.includes("line-through")) next.s = true;
    if (td === "none") {
      next.u = false;
      next.s = false;
    }

    const fsz = st.fontSize.trim().toLowerCase();
    if (fsz === "initial" || fsz === "unset") {
      delete next.sz;
    } else if (fsz) {
      const pt = parseFontSize(fsz);
      if (pt !== undefined) next.sz = pt;
    }

    const col = st.color.trim().toLowerCase();
    if (col === "initial" || col === "unset") {
      delete next.c;
    } else if (col && col !== "inherit") {
      const nc = normColor(col);
      if (nc) next.c = nc;
    }

    const bg = st.backgroundColor.trim().toLowerCase();
    if (
      bg === "transparent" ||
      bg === "initial" ||
      bg === "unset" ||
      /^rgba\(\s*0[\s,]+0[\s,]+0[\s,]+0(?:\.0+)?\s*\)$/.test(bg)
    ) {
      delete next.bg;
    } else if (bg && bg !== "inherit") {
      const nbg = normColor(bg);
      if (nbg) next.bg = nbg;
    }
  }
  return next;
}

function collectSegs(root: HTMLElement): Seg[] {
  const segs: Seg[] = [];

  const pushText = (raw: string, fmt: InlineFlags) => {
    const t = raw.replace(/\u200B/g, "");
    if (!t) return;
    const prev = segs[segs.length - 1];
    if (
      prev &&
      !!prev.b === fmt.b &&
      !!prev.i === fmt.i &&
      !!prev.u === fmt.u &&
      !!prev.s === fmt.s &&
      prev.sz === fmt.sz &&
      prev.c === fmt.c &&
      prev.bg === fmt.bg
    ) {
      prev.t += t;
      return;
    }
    const seg: Seg = { t };
    if (fmt.b) seg.b = true;
    if (fmt.i) seg.i = true;
    if (fmt.u) seg.u = true;
    if (fmt.s) seg.s = true;
    if (fmt.sz !== undefined) seg.sz = fmt.sz;
    if (fmt.c !== undefined) seg.c = fmt.c;
    if (fmt.bg !== undefined) seg.bg = fmt.bg;
    segs.push(seg);
  };

  const walk = (node: Node, fmt: InlineFlags) => {
    if (node.nodeType === Node.TEXT_NODE) {
      pushText(node.nodeValue ?? "", fmt);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName;
    if (tag === "BR") {
      pushText("\n", fmt);
      return;
    }
    if ((tag === "DIV" || tag === "P") && segs.length > 0) {
      const prev = segs[segs.length - 1];
      if (prev && !prev.t.endsWith("\n")) pushText("\n", fmt);
    }
    // Transparently descend into <mark class="docx-find"> and inline wrappers.
    const nextFmt = tag === "MARK" ? fmt : inlineFlagsFromStyle(el, fmt);
    for (const child of Array.from(el.childNodes)) {
      walk(child, nextFmt);
    }
  };

  for (const child of Array.from(root.childNodes)) {
    walk(child, { b: false, i: false, u: false, s: false });
  }

  while (segs.length > 0) {
    const last = segs[segs.length - 1]!;
    last.t = trimEnd(last.t);
    if (last.t === "") segs.pop();
    else break;
  }
  return segs;
}

function blockStyleName(block: HTMLElement | null): string {
  if (!block || block.tagName === "TABLE" || isHrBlock(block)) return "Normal";
  if (block.tagName === "H1") {
    return block.classList.contains("title") ? "Title" : "Heading1";
  }
  if (block.tagName === "H2") return "Heading2";
  if (block.tagName === "H3") return "Heading3";
  const ds = block.dataset.style?.trim() ?? "";
  if (ds && QUOTE.test(ds)) return "Quote";
  return "Normal";
}

function blockListType(
  block: HTMLElement | null
): "none" | "bullet" | "ordered" {
  if (!block || block.tagName === "TABLE" || isHrBlock(block)) return "none";
  if (block.classList.contains("ol") || block.dataset.listType === "ordered") {
    return "ordered";
  }
  if (
    block.classList.contains("li") ||
    block.dataset.list === "1" ||
    block.dataset.listType === "bullet"
  ) {
    return "bullet";
  }
  return "none";
}

function blockLevel(block: HTMLElement | null): number {
  if (!block || block.tagName === "TABLE" || isHrBlock(block)) return 0;
  if (!block.style.marginLeft) return 0;
  const ml = parseFloat(block.style.marginLeft);
  if (Number.isNaN(ml) || ml <= 0) return 0;
  return Math.max(0, Math.min(4, Math.round(ml / 1.5)));
}

function blockLineHeight(block: HTMLElement | null): number | null {
  if (!block || block.tagName === "TABLE" || isHrBlock(block)) return null;
  if (!block.style.lineHeight) return null;
  const lh = parseFloat(block.style.lineHeight);
  if (Number.isNaN(lh) || lh <= 0) return null;
  return Math.round(lh * 100) / 100;
}

function isBlockEmpty(block: HTMLElement): boolean {
  if (block.querySelector("table")) return false;
  return (block.textContent ?? "").replace(/\u200B/g, "") === "";
}

function findEdgeText(node: Node, fromEnd: boolean): Text | null {
  if (node.nodeType === Node.TEXT_NODE) {
    const t = node as Text;
    return t.length > 0 ? t : null;
  }
  const kids = node.childNodes;
  if (fromEnd) {
    for (let i = kids.length - 1; i >= 0; i--) {
      const k = kids[i];
      if (!k) continue;
      const hit = findEdgeText(k, true);
      if (hit) return hit;
    }
  } else {
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (!k) continue;
      const hit = findEdgeText(k, false);
      if (hit) return hit;
    }
  }
  return null;
}

function countNonWsAndLines(root: HTMLElement): { chars: number; paragraphs: number } {
  const paragraphs = root.children.length;
  const text = root.textContent ?? "";
  let chars = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 32) {
      if (c === 32 || (c >= 9 && c <= 13)) continue;
      chars++;
    } else if (c < 128) {
      chars++;
    } else if (c >= 0x4e00 && c <= 0x9fff) {
      chars++;
    } else if (c === 0x200b || c === 0x00a0 || c === 0xfeff || c === 0x3000) {
      continue;
    } else if (!WS_OR_ZWSP_RE.test(text.charAt(i))) {
      chars++;
    }
  }
  return { chars, paragraphs };
}

function extractCellPlainText(cell: HTMLElement): string {
  const first = cell.firstChild;
  if (!first) return "";
  if (first === cell.lastChild && first.nodeType === Node.TEXT_NODE) {
    const val = first.nodeValue ?? "";
    return trimEnd(val.indexOf("\u200B") !== -1 ? val.replace(/\u200B/g, "") : val);
  }
  let out = "";
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const val = node.nodeValue ?? "";
      out += val.indexOf("\u200B") !== -1 ? val.replace(/\u200B/g, "") : val;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const elem = node as HTMLElement;
    const tag = elem.tagName;
    if (tag === "BR") {
      out += "\n";
      return;
    }
    if ((tag === "DIV" || tag === "P") && out !== "" && !out.endsWith("\n")) {
      out += "\n";
    }
    let ch = elem.firstChild;
    while (ch) {
      walk(ch);
      ch = ch.nextSibling;
    }
  };
  let ch: ChildNode | null = first;
  while (ch) {
    walk(ch);
    ch = ch.nextSibling;
  }
  return trimEnd(out);
}

function outlineEqual(a: readonly OutlineItem[], b: readonly OutlineItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.index !== y.index || x.level !== y.level || x.text !== y.text) {
      return false;
    }
  }
  return true;
}

function docxFormatStateEqual(a: DocxFormatState, b: DocxFormatState): boolean {
  return (
    a.b === b.b &&
    a.i === b.i &&
    a.u === b.u &&
    a.s === b.s &&
    a.sz === b.sz &&
    a.c === b.c &&
    a.bg === b.bg &&
    a.style === b.style &&
    a.align === b.align &&
    a.listType === b.listType &&
    a.level === b.level &&
    a.lh === b.lh &&
    a.inTable === b.inTable
  );
}

function isCaretAtStart(range: Range, block: HTMLElement): boolean {
  if (!range.collapsed) return false;
  if (range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset > 0) {
    const s = (range.startContainer as Text).data;
    for (let i = 0; i < range.startOffset; i++) {
      if (s.charCodeAt(i) !== 0x200b) return false;
    }
  }
  const before = document.createRange();
  before.setStart(block, 0);
  before.setEnd(range.startContainer, range.startOffset);
  return (
    before.toString().replace(/\u200B/g, "") === "" &&
    !before.cloneContents().querySelector("br")
  );
}

function isCaretAtEnd(range: Range, block: HTMLElement): boolean {
  if (!range.collapsed) return false;
  if (range.endContainer.nodeType === Node.TEXT_NODE) {
    const tn = range.endContainer as Text;
    const len = tn.length;
    if (range.endOffset < len) {
      const s = tn.data;
      for (let i = range.endOffset; i < len; i++) {
        if (s.charCodeAt(i) !== 0x200b) return false;
      }
    }
  }
  const after = document.createRange();
  after.setStart(range.endContainer, range.endOffset);
  after.setEnd(block, block.childNodes.length);
  return after.toString().replace(/\u200B/g, "") === "";
}

function hasMeaningfulContent(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").length > 0;
  if (
    node.nodeType !== Node.ELEMENT_NODE &&
    node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE
  ) {
    return false;
  }
  if (
    node.nodeType === Node.ELEMENT_NODE &&
    (node as HTMLElement).tagName === "BR"
  ) {
    return true;
  }
  for (const ch of Array.from(node.childNodes)) {
    if (hasMeaningfulContent(ch)) return true;
  }
  return false;
}

function pruneEmptyInline(root: Node): void {
  for (const ch of Array.from(root.childNodes)) {
    if (ch.nodeType === Node.ELEMENT_NODE) {
      pruneEmptyInline(ch);
      if (!hasMeaningfulContent(ch)) {
        ch.parentNode?.removeChild(ch);
      }
    } else if (
      ch.nodeType === Node.TEXT_NODE &&
      (ch.nodeValue ?? "").length === 0
    ) {
      ch.parentNode?.removeChild(ch);
    }
  }
}

function isolateAroundText(anc: HTMLElement, target: Text): void {
  const parent = anc.parentNode;
  if (!parent) return;

  const beforeRange = document.createRange();
  beforeRange.setStart(anc, 0);
  beforeRange.setEnd(target, 0);
  const beforeFrag = beforeRange.extractContents();
  pruneEmptyInline(beforeFrag);
  if (hasMeaningfulContent(beforeFrag)) {
    const beforeClone = anc.cloneNode(false) as HTMLElement;
    beforeClone.appendChild(beforeFrag);
    parent.insertBefore(beforeClone, anc);
  }

  const afterRange = document.createRange();
  afterRange.setStart(target, target.length);
  afterRange.setEnd(anc, anc.childNodes.length);
  const afterFrag = afterRange.extractContents();
  pruneEmptyInline(afterFrag);
  if (hasMeaningfulContent(afterFrag)) {
    const afterClone = anc.cloneNode(false) as HTMLElement;
    afterClone.appendChild(afterFrag);
    parent.insertBefore(afterClone, anc.nextSibling);
  }
}

function copyStyleProps(from: HTMLElement, to: HTMLElement): void {
  for (let i = 0; i < from.style.length; i++) {
    const prop = from.style[i];
    if (!prop) continue;
    to.style.setProperty(
      prop,
      from.style.getPropertyValue(prop),
      from.style.getPropertyPriority(prop)
    );
  }
}

function applySpanPatchToEl(span: HTMLElement, patch: SpanPatch): void {
  if (patch.fontSize !== undefined) {
    span.style.fontSize = patch.fontSize ?? "";
  }
  if (patch.color !== undefined) {
    span.style.color = patch.color ?? "";
  }
  if (patch.backgroundColor !== undefined) {
    span.style.backgroundColor = patch.backgroundColor ?? "";
  }
}

function unwrapElement(elem: HTMLElement): void {
  const parent = elem.parentNode;
  if (!parent) return;
  while (elem.firstChild) {
    parent.insertBefore(elem.firstChild, elem);
  }
  parent.removeChild(elem);
}

export function mountDocx(
  container: HTMLElement,
  blocks: Block[],
  hooks: DocxHooks
): DocxHandle {
  const wrap = document.createElement("div");
  wrap.className = "docx-scroll";
  const el = document.createElement("div");
  el.className = "docx-paper";
  el.contentEditable = "true";
  el.spellcheck = false;

  if (blocks.length === 0) {
    el.appendChild(document.createElement("p"));
  } else {
    const frag = document.createDocumentFragment();
    for (const b of blocks) frag.appendChild(renderBlock(b));
    el.appendChild(frag);
  }
  wrap.appendChild(el);
  container.appendChild(wrap);

  let lastRange: Range | null = null;
  let lastBlock: HTMLElement | null = null;
  let marks: HTMLElement[] = [];
  let activeMarkIdx = -1;
  let lastQuery = "";
  let lastMatchCase = false;
  let composing = false;
  let destroyed = false;
  let flashTimer = 0;
  let flashEl: HTMLElement | null = null;
  let statsOutlineTimer = 0;
  let pendingStats = false;
  let pendingOutline = false;
  let selectionRafId = 0;
  let lastEmittedFormatState: DocxFormatState | null = null;
  let lastEmittedOutline: OutlineItem[] | null = null;

  function isSelectionInEditor(): boolean {
    const sel = document.getSelection();
    return !!(sel && sel.rangeCount > 0 && sel.anchorNode && el.contains(sel.anchorNode));
  }

  function blockOf(node: Node | null, offset?: number): HTMLElement | null {
    if (!node || !el.contains(node)) return null;
    if (node === el) {
      const count = el.children.length;
      if (count === 0) return null;
      const idx =
        offset !== undefined ? Math.min(Math.max(0, offset), count - 1) : 0;
      const child = el.children[idx];
      return child instanceof HTMLElement ? child : null;
    }
    let cur: Node | null = node;
    while (cur && cur.parentNode !== el) {
      cur = cur.parentNode;
    }
    return cur instanceof HTMLElement ? cur : null;
  }

  function cellOf(node: Node | null): HTMLTableCellElement | null {
    if (!node || !el.contains(node)) return null;
    const elem =
      node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const cell = elem?.closest("td, th");
    if (cell && el.contains(cell)) return cell as HTMLTableCellElement;
    return null;
  }

  function syncTrackedSelection(): void {
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !el.contains(sel.anchorNode)) {
      return;
    }
    const r = sel.getRangeAt(0);
    lastRange = r.cloneRange();
    lastBlock = blockOf(r.startContainer, r.startOffset);
  }

  function placeCaret(target: HTMLElement, atEnd: boolean): void {
    const sel = document.getSelection();
    if (!sel) return;
    const r = document.createRange();
    const text = findEdgeText(target, atEnd);
    if (text) {
      r.setStart(text, atEnd ? text.length : 0);
    } else {
      r.setStart(target, 0);
    }
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    lastRange = r.cloneRange();
    lastBlock = blockOf(r.startContainer, r.startOffset);
  }

  function restoreSelection(): boolean {
    if (isSelectionInEditor()) {
      syncTrackedSelection();
      return true;
    }
    const sel = document.getSelection();
    if (!sel) return false;
    if (
      lastRange &&
      el.contains(lastRange.startContainer) &&
      el.contains(lastRange.endContainer)
    ) {
      sel.removeAllRanges();
      sel.addRange(lastRange);
      lastBlock = blockOf(lastRange.startContainer, lastRange.startOffset);
      return true;
    }
    if (lastBlock && el.contains(lastBlock)) {
      placeCaret(lastBlock, true);
      return true;
    }
    const first = el.firstElementChild;
    if (first instanceof HTMLElement) {
      placeCaret(first, false);
      return true;
    }
    return false;
  }

  function focusAndRestore(): void {
    const saved = isSelectionInEditor()
      ? document.getSelection()!.getRangeAt(0).cloneRange()
      : lastRange &&
          el.contains(lastRange.startContainer) &&
          el.contains(lastRange.endContainer)
        ? lastRange.cloneRange()
        : null;
    el.focus({ preventScroll: true });
    if (saved) {
      const sel = document.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(saved);
        lastRange = saved.cloneRange();
        lastBlock = blockOf(saved.startContainer, saved.startOffset);
        return;
      }
    }
    restoreSelection();
  }

  function activeBlock(): HTMLElement | null {
    if (isSelectionInEditor()) {
      const sel = document.getSelection()!;
      const r = sel.getRangeAt(0);
      return blockOf(r.startContainer, r.startOffset);
    }
    if (lastRange && el.contains(lastRange.startContainer)) {
      return blockOf(lastRange.startContainer, lastRange.startOffset);
    }
    if (lastBlock && el.contains(lastBlock)) return lastBlock;
    return null;
  }

  function activeNode(): Node | null {
    if (isSelectionInEditor()) {
      return document.getSelection()!.anchorNode;
    }
    if (lastRange && el.contains(lastRange.startContainer)) {
      return lastRange.startContainer;
    }
    if (lastBlock && el.contains(lastBlock)) return lastBlock;
    return null;
  }

  function scopeOf(node: Node): HTMLElement {
    return cellOf(node) ?? blockOf(node) ?? el;
  }

  function selectedBlocks(): HTMLElement[] {
    const r = isSelectionInEditor()
      ? document.getSelection()!.getRangeAt(0)
      : lastRange &&
          el.contains(lastRange.startContainer) &&
          el.contains(lastRange.endContainer)
        ? lastRange
        : null;
    if (!r || r.collapsed) {
      const b = activeBlock();
      return b ? [b] : [];
    }
    const children = Array.from(el.children).filter(
      (c): c is HTMLElement => c instanceof HTMLElement
    );
    if (children.length === 0) return [];
    const startBlk = blockOf(r.startContainer, r.startOffset);
    const endBlk =
      r.endContainer === el
        ? children[Math.min(Math.max(0, r.endOffset - 1), children.length - 1)] ??
          null
        : blockOf(r.endContainer, r.endOffset);
    if (!startBlk || !endBlk) {
      const b = activeBlock();
      return b ? [b] : [];
    }
    let si = children.indexOf(startBlk);
    let ei = children.indexOf(endBlk);
    if (si < 0 || ei < 0) return [];
    if (si > ei) [si, ei] = [ei, si];
    if (ei > si && r.endContainer !== el) {
      const probe = document.createRange();
      probe.setStart(children[ei]!, 0);
      probe.setEnd(r.endContainer, r.endOffset);
      if (
        probe.toString() === "" &&
        !probe.cloneContents().querySelector("br, table")
      ) {
        ei--;
      }
    }
    return children.slice(si, ei + 1);
  }

  function isSelectableEditorText(tn: Text): boolean {
    return (
      tn.length > 0 &&
      tn.nodeValue !== "\u200B" &&
      !tn.parentElement?.closest("mark")
    );
  }

  function initRangeTextWalker(
    range: Range,
    root: Node
  ): { walker: TreeWalker; firstNode: Node | null } {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    if (!root.contains(range.startContainer)) {
      return { walker, firstNode: walker.nextNode() };
    }
    let firstNode: Node | null = null;
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      firstNode = range.startContainer;
      walker.currentNode = firstNode;
    } else if (range.startOffset < range.startContainer.childNodes.length) {
      const child = range.startContainer.childNodes[range.startOffset]!;
      walker.currentNode = child;
      firstNode = child.nodeType === Node.TEXT_NODE ? child : walker.nextNode();
    } else {
      let last: Node = range.startContainer;
      while (last.lastChild) last = last.lastChild;
      walker.currentNode = last;
      firstNode = walker.nextNode();
    }
    return { walker, firstNode };
  }

  function sliceBoundsForTextNode(
    tn: Text,
    range: Range
  ): { startOff: number; endOff: number; pastEnd: boolean } {
    const len = tn.length;
    if (tn === range.startContainer && tn === range.endContainer) {
      return { startOff: range.startOffset, endOff: range.endOffset, pastEnd: false };
    }
    if (tn === range.startContainer) {
      return { startOff: range.startOffset, endOff: len, pastEnd: false };
    }
    if (tn === range.endContainer) {
      return { startOff: 0, endOff: range.endOffset, pastEnd: false };
    }
    try {
      const cmp = range.comparePoint(tn, 0);
      if (cmp > 0) return { startOff: 0, endOff: 0, pastEnd: true };
      if (cmp === 0 && range.comparePoint(tn, len) === 0) {
        return { startOff: 0, endOff: len, pastEnd: false };
      }
    } catch {
      // Ignore cross-boundary nodes.
    }
    return { startOff: 0, endOff: 0, pastEnd: false };
  }

  function findFirstSelectedTextNode(range: Range): Text | null {
    if (range.collapsed) return null;
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      const tn = range.startContainer as Text;
      const endOff = tn === range.endContainer ? range.endOffset : tn.length;
      if (endOff > range.startOffset && isSelectableEditorText(tn)) {
        return tn;
      }
    }
    const common = range.commonAncestorContainer;
    if (common.nodeType === Node.TEXT_NODE || !el.contains(common)) {
      return null;
    }
    const { walker, firstNode } = initRangeTextWalker(range, common);
    let node = firstNode;
    if (node === range.startContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
      node = walker.nextNode();
    }
    while (node) {
      const tn = node as Text;
      const { startOff, endOff, pastEnd } = sliceBoundsForTextNode(tn, range);
      if (pastEnd) break;
      if (endOff > startOff && isSelectableEditorText(tn)) {
        return tn;
      }
      node = walker.nextNode();
    }
    return null;
  }

  function collectSelectedSlices(range: Range): TextSlice[] {
    if (range.collapsed) return [];
    if (
      range.startContainer === range.endContainer &&
      range.startContainer.nodeType === Node.TEXT_NODE
    ) {
      const tn = range.startContainer as Text;
      if (range.endOffset > range.startOffset && isSelectableEditorText(tn)) {
        return [{ tn, startOff: range.startOffset, endOff: range.endOffset }];
      }
      return [];
    }

    const common = range.commonAncestorContainer;
    if (common.nodeType === Node.TEXT_NODE) return [];
    const root = el.contains(common) ? common : el;
    const slices: TextSlice[] = [];
    const { walker, firstNode } = initRangeTextWalker(range, root);
    let node = firstNode;
    while (node) {
      const tn = node as Text;
      const { startOff, endOff, pastEnd } = sliceBoundsForTextNode(tn, range);
      if (pastEnd) break;
      if (endOff > startOff && isSelectableEditorText(tn)) {
        slices.push({ tn, startOff, endOff });
      }
      node = walker.nextNode();
    }
    return slices;
  }

  function splitSlice(slice: TextSlice): Text {
    let target = slice.tn;
    if (slice.endOff < target.length) {
      target.splitText(slice.endOff);
    }
    if (slice.startOff > 0) {
      target = target.splitText(slice.startOff);
    }
    return target;
  }

  function selectTextBounds(first: Text, last: Text): void {
    const sel = document.getSelection();
    if (!sel) return;
    const r = document.createRange();
    r.setStart(first, 0);
    r.setEnd(last, last.length);
    sel.removeAllRanges();
    sel.addRange(r);
    lastRange = r.cloneRange();
    lastBlock = blockOf(r.startContainer, r.startOffset);
  }

  function applySpanPatchOnTarget(
    target: Text,
    scope: HTMLElement,
    patch: SpanPatch
  ): void {
    const spanAncestors: HTMLElement[] = [];
    let cur = target.parentElement;
    while (cur && cur !== scope && cur !== el) {
      if (cur.tagName === "SPAN") spanAncestors.push(cur);
      cur = cur.parentElement;
    }
    for (const sp of spanAncestors) {
      isolateAroundText(sp, target);
    }
    if (spanAncestors.length > 0) {
      const innerSpan = spanAncestors[0]!;
      if (spanAncestors.length > 1) {
        const merged = document.createElement("span");
        for (let k = spanAncestors.length - 1; k >= 0; k--) {
          copyStyleProps(spanAncestors[k]!, merged);
        }
        innerSpan.removeAttribute("style");
        copyStyleProps(merged, innerSpan);
        for (let k = 1; k < spanAncestors.length; k++) {
          unwrapElement(spanAncestors[k]!);
        }
      }
      applySpanPatchToEl(innerSpan, patch);
      if (innerSpan.style.length === 0) {
        unwrapElement(innerSpan);
      }
      return;
    }
    const span = document.createElement("span");
    applySpanPatchToEl(span, patch);
    if (span.style.length > 0 && target.parentNode) {
      target.parentNode.insertBefore(span, target);
      span.appendChild(target);
    }
  }

  function stripInlineOnTarget(target: Text, scope: HTMLElement): void {
    const fmtAncestors: HTMLElement[] = [];
    let cur = target.parentElement;
    while (cur && cur !== scope && cur !== el) {
      if (INLINE_FMT_TAGS.has(cur.tagName)) fmtAncestors.push(cur);
      cur = cur.parentElement;
    }
    for (const anc of fmtAncestors) {
      isolateAroundText(anc, target);
    }
    for (const anc of fmtAncestors) {
      unwrapElement(anc);
    }
  }

  function inlineFlagsAt(node: Node | null): InlineFlags {
    let flags: InlineFlags = { b: false, i: false, u: false, s: false };
    if (!node || !el.contains(node)) return flags;
    const chain: HTMLElement[] = [];
    let cur: HTMLElement | null =
      node.nodeType === Node.ELEMENT_NODE
        ? (node as HTMLElement)
        : node.parentElement;
    while (cur && cur !== el) {
      chain.push(cur);
      cur = cur.parentElement;
    }
    for (let idx = chain.length - 1; idx >= 0; idx--) {
      const elem = chain[idx]!;
      if (elem.tagName !== "MARK" && !BLOCK_TAGS.has(elem.tagName)) {
        flags = inlineFlagsFromStyle(elem, flags);
      }
    }
    return flags;
  }

  function clearStatsOutlineTimer(): void {
    if (statsOutlineTimer) {
      clearTimeout(statsOutlineTimer);
      statsOutlineTimer = 0;
    }
    pendingStats = false;
    pendingOutline = false;
  }

  function clearSelectionRaf(): void {
    if (selectionRafId) {
      cancelAnimationFrame(selectionRafId);
      selectionRafId = 0;
    }
  }

  function emitStats(): void {
    pendingStats = false;
    if (!pendingOutline && statsOutlineTimer) {
      clearTimeout(statsOutlineTimer);
      statsOutlineTimer = 0;
    }
    if (destroyed) return;
    const { chars, paragraphs } = countNonWsAndLines(el);
    const readMins = chars === 0 ? 0 : Math.max(1, Math.ceil(chars / 400));
    hooks.onStats({ chars, paragraphs, readMins });
  }

  function computeOutline(): OutlineItem[] {
    const items: OutlineItem[] = [];
    const children = el.children;
    for (let index = 0; index < children.length; index++) {
      const child = children[index];
      if (!(child instanceof HTMLElement)) continue;
      let level = -1;
      if (child.tagName === "H1") {
        level = child.classList.contains("title") ? 0 : 1;
      } else if (child.tagName === "H2") {
        level = 2;
      } else if (child.tagName === "H3") {
        level = 3;
      }
      if (level < 0) continue;
      const text = trimEnd((child.textContent ?? "").replace(/\u200B/g, "")).trim();
      if (text) items.push({ index, level, text });
    }
    return items;
  }

  function emitOutline(): void {
    pendingOutline = false;
    if (!pendingStats && statsOutlineTimer) {
      clearTimeout(statsOutlineTimer);
      statsOutlineTimer = 0;
    }
    if (destroyed) return;
    const items = computeOutline();
    if (lastEmittedOutline && outlineEqual(lastEmittedOutline, items)) {
      return;
    }
    lastEmittedOutline = items;
    hooks.onOutlineChange(items);
  }

  function scheduleStatsAndOutline(): void {
    if (destroyed) return;
    pendingStats = true;
    pendingOutline = true;
    if (statsOutlineTimer) clearTimeout(statsOutlineTimer);
    statsOutlineTimer = window.setTimeout(() => {
      statsOutlineTimer = 0;
      const runStats = pendingStats;
      const runOutline = pendingOutline;
      pendingStats = false;
      pendingOutline = false;
      if (destroyed) return;
      if (runStats) emitStats();
      if (runOutline) emitOutline();
    }, DEBOUNCE_STATS_OUTLINE_MS);
  }

  function getInlineStyle(): DocxInlineStyle {
    const inEditor = isSelectionInEditor();
    const r = inEditor
      ? document.getSelection()!.getRangeAt(0)
      : lastRange && el.contains(lastRange.startContainer)
        ? lastRange
        : null;
    let inspectNode: Node | null = r ? r.startContainer : activeNode();
    if (r && !r.collapsed) {
      const firstTn = findFirstSelectedTextNode(r);
      if (firstTn) {
        inspectNode = firstTn;
      }
    }
    const flags = inlineFlagsAt(inspectNode);
    if (inEditor) {
      flags.b = queryCmdState("bold");
      flags.i = queryCmdState("italic");
      flags.u = queryCmdState("underline");
      flags.s = queryCmdState("strikeThrough");
    }
    const out: DocxInlineStyle = {
      b: flags.b,
      i: flags.i,
      u: flags.u,
      s: flags.s,
    };
    if (flags.sz !== undefined) out.sz = flags.sz;
    if (flags.c !== undefined) out.c = flags.c;
    if (flags.bg !== undefined) out.bg = flags.bg;
    return out;
  }

  function emitSelectionState(): void {
    clearSelectionRaf();
    if (destroyed) return;
    const node = activeNode();
    const blk = activeBlock();
    const st = getInlineStyle();
    const style = blockStyleName(blk);
    const ta =
      blk && blk.tagName !== "TABLE" && !isHrBlock(blk)
        ? blk.style.textAlign
        : "";
    const align =
      ta === "center" || ta === "right" || ta === "justify" ? ta : "left";
    const listType = blockListType(blk);
    const level = blockLevel(blk);
    const lh = blockLineHeight(blk);
    const inTable = !!cellOf(node);
    const next: DocxFormatState = {
      b: st.b,
      i: st.i,
      u: st.u,
      s: st.s,
      sz: st.sz ?? null,
      c: st.c ?? null,
      bg: st.bg ?? null,
      style,
      align,
      listType,
      level,
      lh,
      inTable,
    };
    if (lastEmittedFormatState && docxFormatStateEqual(lastEmittedFormatState, next)) {
      return;
    }
    lastEmittedFormatState = next;
    hooks.onSelectionChange(next);
  }

  function scheduleSelectionState(): void {
    if (destroyed || selectionRafId) return;
    if (typeof requestAnimationFrame === "function") {
      selectionRafId = requestAnimationFrame(() => {
        selectionRafId = 0;
        emitSelectionState();
      });
    } else {
      emitSelectionState();
    }
  }

  function needsNormalize(): boolean {
    let node = el.firstChild;
    if (!node) return true;
    while (node) {
      if (node.nodeType !== Node.ELEMENT_NODE) return true;
      if (!BLOCK_TAGS.has((node as Element).tagName)) return true;
      node = node.nextSibling;
    }
    return false;
  }

  function normalizeDom(): void {
    if (!needsNormalize()) return;

    const inEditor = isSelectionInEditor();
    const sel = inEditor ? document.getSelection()! : null;
    const anchorNode = sel?.anchorNode ?? null;
    const anchorOffset = sel?.anchorOffset ?? 0;
    const focusNode = sel?.focusNode ?? null;
    const focusOffset = sel?.focusOffset ?? 0;
    const remap = new Map<Node, Node>();

    // Flatten any <div> that wraps block children (e.g. from HTML paste) first.
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const child of Array.from(el.childNodes)) {
        if (
          child.nodeType === Node.ELEMENT_NODE &&
          (child as Element).tagName === "DIV" &&
          (child as Element).querySelector("p, div, h1, h2, h3, h4, h5, h6, table, ul, ol, hr")
        ) {
          const frag = document.createDocumentFragment();
          while (child.firstChild) frag.appendChild(child.firstChild);
          child.replaceWith(frag);
          expanded = true;
        }
      }
    }

    let pendingP: HTMLParagraphElement | null = null;
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const elem = node as HTMLElement;
        const tag = elem.tagName;
        if (BLOCK_TAGS.has(tag)) {
          pendingP = null;
          continue;
        }
        if (tag === "HR") {
          pendingP = null;
          const hr = document.createElement("p");
          hr.className = "docx-hr";
          hr.dataset.hr = "1";
          remap.set(elem, hr);
          elem.replaceWith(hr);
          continue;
        }
        if (tag === "DIV") {
          pendingP = null;
          const p = document.createElement("p");
          if (elem.style.textAlign) p.style.textAlign = elem.style.textAlign;
          if (elem.style.marginLeft) p.style.marginLeft = elem.style.marginLeft;
          if (elem.style.lineHeight) p.style.lineHeight = elem.style.lineHeight;
          while (elem.firstChild) p.appendChild(elem.firstChild);
          remap.set(elem, p);
          elem.replaceWith(p);
          continue;
        }
        if (tag === "UL" || tag === "OL") {
          pendingP = null;
          const isOrdered = tag === "OL";
          const cls = isOrdered ? "ol" : "li";
          const listType = isOrdered ? "ordered" : "bullet";
          const items = Array.from(elem.querySelectorAll(":scope > li"));
          const frag = document.createDocumentFragment();
          if (items.length === 0) {
            const p = document.createElement("p");
            p.classList.add(cls);
            p.dataset.list = "1";
            p.dataset.listType = listType;
            while (elem.firstChild) p.appendChild(elem.firstChild);
            remap.set(elem, p);
            frag.appendChild(p);
          } else {
            for (const li of items) {
              const p = document.createElement("p");
              p.classList.add(cls);
              p.dataset.list = "1";
              p.dataset.listType = listType;
              while (li.firstChild) p.appendChild(li.firstChild);
              remap.set(li, p);
              frag.appendChild(p);
            }
            if (items[0]) remap.set(elem, remap.get(items[0])!);
          }
          elem.replaceWith(frag);
          continue;
        }
      }

      if (
        node.nodeType === Node.TEXT_NODE &&
        !(node.nodeValue ?? "").trim() &&
        anchorNode !== node &&
        focusNode !== node &&
        el.children.length > 0
      ) {
        node.remove();
        continue;
      }

      if (!pendingP) {
        pendingP = document.createElement("p");
        el.insertBefore(pendingP, node);
      }
      pendingP.appendChild(node);
    }

    if (el.children.length === 0) {
      const p = document.createElement("p");
      el.appendChild(p);
      if (inEditor) placeCaret(p, false);
      return;
    }

    if (inEditor && sel && anchorNode && focusNode) {
      const aNode = remap.get(anchorNode) ?? anchorNode;
      const fNode = remap.get(focusNode) ?? focusNode;
      if (aNode !== el && fNode !== el && el.contains(aNode) && el.contains(fNode)) {
        try {
          sel.setBaseAndExtent(aNode, anchorOffset, fNode, focusOffset);
          syncTrackedSelection();
          return;
        } catch {
          // Fall through to safe caret placement below.
        }
      }
      const fallback =
        (aNode === el
          ? blockOf(el, anchorOffset)
          : blockOf(aNode, anchorOffset)) ??
        (el.firstElementChild as HTMLElement | null);
      if (fallback) placeCaret(fallback, false);
    }
  }

  function rangeBeforeText(root: Node, node: Node, offset: number): string {
    const tmp = document.createRange();
    tmp.setStart(root, 0);
    const maxOff =
      node.nodeType === Node.TEXT_NODE
        ? (node as Text).length
        : node.childNodes.length;
    tmp.setEnd(node, Math.min(Math.max(0, offset), maxOff));
    return tmp.toString();
  }

  function charOffsetIn(root: Node, node: Node, offset: number): number {
    return rangeBeforeText(root, node, offset).length;
  }

  function resolveCharOffset(
    root: Node,
    charOff: number
  ): { node: Node; offset: number } {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let rem = charOff;
    let lastText: Text | null = null;
    let cur = walker.nextNode();
    while (cur) {
      const tn = cur as Text;
      lastText = tn;
      if (rem <= tn.length) {
        return { node: tn, offset: rem };
      }
      rem -= tn.length;
      cur = walker.nextNode();
    }
    if (lastText) return { node: lastText, offset: lastText.length };
    return { node: root, offset: 0 };
  }

  function saveEndpoint(node: Node, offset: number): SavedEndpoint {
    const count = el.children.length;
    if (count === 0) return { blockIdx: 0, charOff: 0 };
    if (node === el) {
      if (offset >= el.childNodes.length) {
        return { blockIdx: count - 1, charOff: Number.MAX_SAFE_INTEGER };
      }
      return { blockIdx: Math.min(Math.max(0, offset), count - 1), charOff: 0 };
    }
    const blk = blockOf(node, offset);
    if (!blk) return { blockIdx: 0, charOff: 0 };
    const blockIdx = Math.max(0, Array.prototype.indexOf.call(el.children, blk));
    return { blockIdx, charOff: charOffsetIn(blk, node, offset) };
  }

  function resolveEndpoint(ep: SavedEndpoint): { node: Node; offset: number } {
    const count = el.children.length;
    if (count === 0) return { node: el, offset: 0 };
    const blk = el.children[Math.min(Math.max(0, ep.blockIdx), count - 1)];
    if (!blk) return { node: el, offset: 0 };
    return resolveCharOffset(blk, ep.charOff);
  }

  function withPreservedCaret(fn: () => void): void {
    const inEditor = isSelectionInEditor();
    const srcRange = inEditor
      ? document.getSelection()!.getRangeAt(0)
      : lastRange &&
          el.contains(lastRange.startContainer) &&
          el.contains(lastRange.endContainer)
        ? lastRange
        : null;
    const startEp = srcRange ? saveEndpoint(srcRange.startContainer, srcRange.startOffset) : null;
    const endEp = srcRange ? saveEndpoint(srcRange.endContainer, srcRange.endOffset) : null;

    fn();

    if (startEp && endEp) {
      const s = resolveEndpoint(startEp);
      const e = resolveEndpoint(endEp);
      const r = document.createRange();
      r.setStart(s.node, s.offset);
      r.setEnd(e.node, e.offset);
      lastRange = r.cloneRange();
      lastBlock = blockOf(r.startContainer, r.startOffset);
      if (inEditor) {
        const sel = document.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(r);
        }
      }
    }
  }

  function unwrapMarks(): void {
    const active = el.querySelectorAll("mark.docx-find");
    if (active.length === 0 && marks.length === 0) return;
    const parents = new Set<Node>();
    for (const mark of Array.from(active)) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parents.add(parent);
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
    }
    for (const parent of parents) {
      parent.normalize();
    }
    marks = [];
    activeMarkIdx = -1;
  }

  function onCompositionStart(): void {
    composing = true;
  }

  function onCompositionEnd(): void {
    composing = false;
    normalizeDom();
    syncTrackedSelection();
    scheduleStatsAndOutline();
    scheduleSelectionState();
  }

  function onInput(): void {
    if (!composing) normalizeDom();
    syncTrackedSelection();
    hooks.onMutate();
    scheduleStatsAndOutline();
    scheduleSelectionState();
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.isComposing || composing) return;

    if (el.children.length === 0) {
      const p = document.createElement("p");
      el.appendChild(p);
      placeCaret(p, false);
    }

    if (
      e.key.length === 1 &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      const sel = document.getSelection();
      if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
        const range = sel.getRangeAt(0);
        const blk = blockOf(range.startContainer, range.startOffset);
        if (blk && isHrBlock(blk)) {
          let next = blk.nextElementSibling as HTMLElement | null;
          if (!next || next.tagName === "TABLE" || isHrBlock(next)) {
            next = document.createElement("p");
            blk.after(next);
          }
          placeCaret(next, false);
        }
      }
    }

    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      const sel = document.getSelection();
      if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
        const range = sel.getRangeAt(0);
        const blk = blockOf(range.startContainer, range.startOffset);
        if (blk && isHrBlock(blk)) {
          e.preventDefault();
          const p = document.createElement("p");
          blk.after(p);
          placeCaret(p, false);
          hooks.onMutate();
          emitStats();
          emitOutline();
          emitSelectionState();
          return;
        }
        if (blk && /^H[1-6]$/.test(blk.tagName) && isCaretAtEnd(range, blk)) {
          e.preventDefault();
          const p = document.createElement("p");
          blk.after(p);
          placeCaret(p, false);
          hooks.onMutate();
          emitStats();
          emitOutline();
          emitSelectionState();
          return;
        }
        if (blk && blockListType(blk) !== "none" && isBlockEmpty(blk)) {
          e.preventDefault();
          blk.classList.remove("li", "ol");
          delete blk.dataset.list;
          delete blk.dataset.listType;
          blk.style.marginLeft = "";
          placeCaret(blk, false);
          hooks.onMutate();
          emitStats();
          emitOutline();
          emitSelectionState();
          return;
        }
      }
    }

    if (
      (e.key === "Backspace" || e.key === "Delete") &&
      !e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      const sel = document.getSelection();
      if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
        const range = sel.getRangeAt(0);
        const blk = blockOf(range.startContainer, range.startOffset);
        if (blk && isHrBlock(blk)) {
          e.preventDefault();
          removeBlockAndFocus(blk, e.key === "Backspace");
          hooks.onMutate();
          emitStats();
          emitOutline();
          emitSelectionState();
          return;
        }
        if (
          e.key === "Backspace" &&
          blk &&
          isHrBlock(blk.previousElementSibling) &&
          isCaretAtStart(range, blk)
        ) {
          e.preventDefault();
          blk.previousElementSibling?.remove();
          hooks.onMutate();
          emitStats();
          emitOutline();
          emitSelectionState();
          return;
        }
        if (
          e.key === "Delete" &&
          blk &&
          isHrBlock(blk.nextElementSibling) &&
          isCaretAtEnd(range, blk)
        ) {
          e.preventDefault();
          blk.nextElementSibling?.remove();
          hooks.onMutate();
          emitStats();
          emitOutline();
          emitSelectionState();
          return;
        }
      }
    }

    if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const sel = document.getSelection();
      const cell = cellOf(sel?.anchorNode ?? null);
      if (cell) {
        e.preventDefault();
        const table = cell.closest("table");
        if (table && el.contains(table)) {
          const cells = Array.from(table.rows).flatMap((r) => Array.from(r.cells));
          const idx = cells.indexOf(cell);
          if (idx >= 0) {
            const nextIdx = e.shiftKey ? idx - 1 : idx + 1;
            const target = cells[nextIdx];
            if (target) {
              placeCaret(target, true);
              emitSelectionState();
            }
          }
        }
      } else if (selectedBlocks().some((b) => blockListType(b) !== "none")) {
        e.preventDefault();
        changeIndent(e.shiftKey ? -1 : 1);
      }
    }
  }

  function onSelectionChange(): void {
    if (!isSelectionInEditor()) return;
    syncTrackedSelection();
    scheduleSelectionState();
  }

  function onContextMenu(e: MouseEvent): void {
    hooks.onContextMenu?.(e, !!cellOf(e.target as Node | null));
  }

  function onMouseUp(): void {
    syncTrackedSelection();
    hooks.onMouseUp?.();
  }

  el.addEventListener("compositionstart", onCompositionStart);
  el.addEventListener("compositionend", onCompositionEnd);
  el.addEventListener("input", onInput);
  el.addEventListener("keydown", onKeyDown);
  el.addEventListener("contextmenu", onContextMenu);
  el.addEventListener("mouseup", onMouseUp);
  document.addEventListener("selectionchange", onSelectionChange);

  emitStats();
  emitOutline();
  emitSelectionState();

  function collect(): Block[] {
    const out: Block[] = [];
    let child = el.firstElementChild;
    while (child) {
      if (child instanceof HTMLElement) {
        const parsedOrig =
          child.dataset.orig !== undefined ? parseInt(child.dataset.orig, 10) : -1;
        const orig = Number.isNaN(parsedOrig) ? -1 : parsedOrig;

        if (child.tagName === "TABLE") {
          const rows = Array.from((child as HTMLTableElement).rows).map((tr) =>
            Array.from(tr.cells).map((td) => extractCellPlainText(td))
          );
          out.push({ orig, type: "table", rows });
        } else if (isHrBlock(child)) {
          out.push({ orig, type: "p", hr: true });
        } else {
          const segs = collectSegs(child);
          const text = segs.map((s) => s.t).join("");
          const h = /^H([1-6])$/.exec(child.tagName);
          const style = h
            ? child.classList.contains("title")
              ? "Title"
              : `Heading${h[1]}`
            : child.dataset.style || "Normal";

          const blk: Block = { orig, type: "p", style, text, segs };

          const ta = child.style.textAlign;
          if (ta === "left" || ta === "center" || ta === "right") {
            blk.align = ta;
          } else if (ta === "justify") {
            blk.align = "both";
          }

          const lt = blockListType(child);
          if (lt !== "none") {
            blk.list = true;
            blk.listType = lt;
          }

          if (child.style.marginLeft) {
            const ml = parseFloat(child.style.marginLeft);
            if (!Number.isNaN(ml) && ml > 0) {
              const lvl = Math.round(ml / 1.5);
              if (lvl > 0) blk.level = lvl;
            }
          }

          const lh = blockLineHeight(child);
          if (lh !== null) blk.lh = lh;

          out.push(blk);
        }
      }
      child = child.nextElementSibling;
    }
    return out;
  }

  function toggleInline(flag: "b" | "i" | "u" | "s"): void {
    focusAndRestore();
    const cmd =
      flag === "b"
        ? "bold"
        : flag === "i"
          ? "italic"
          : flag === "u"
            ? "underline"
            : "strikeThrough";
    document.execCommand(cmd);
    syncTrackedSelection();
    hooks.onMutate();
    emitStats();
    emitSelectionState();
  }

  function getEditorRange(): { sel: Selection; range: Range } | null {
    focusAndRestore();
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) {
      return null;
    }
    return { sel, range };
  }

  function applyInlineSpanPatch(patch: SpanPatch): void {
    const ctx = getEditorRange();
    if (!ctx) return;
    const { sel, range } = ctx;

    if (range.collapsed) {
      const blk = blockOf(range.startContainer, range.startOffset);
      if (!blk || isHrBlock(blk)) return;

      const scope = scopeOf(range.startContainer);
      let zwsp: Text | null = null;
      if (
        range.startContainer.nodeType === Node.TEXT_NODE &&
        range.startContainer.nodeValue === "\u200B" &&
        range.startContainer.parentElement?.tagName === "SPAN" &&
        range.startContainer.parentElement.childNodes.length === 1
      ) {
        zwsp = range.startContainer as Text;
      } else if (
        range.startContainer.nodeType === Node.ELEMENT_NODE &&
        (range.startContainer as HTMLElement).tagName === "SPAN" &&
        range.startContainer.textContent === "\u200B" &&
        range.startContainer.childNodes.length === 1 &&
        range.startContainer.firstChild?.nodeType === Node.TEXT_NODE
      ) {
        zwsp = range.startContainer.firstChild as Text;
      }

      if (!zwsp) {
        let hasSpanAncestor = false;
        let cur =
          range.startContainer.nodeType === Node.ELEMENT_NODE
            ? (range.startContainer as HTMLElement)
            : range.startContainer.parentElement;
        while (cur && cur !== scope && cur !== el) {
          if (cur.tagName === "SPAN") {
            hasSpanAncestor = true;
            break;
          }
          cur = cur.parentElement;
        }
        const hasNonNull =
          patch.fontSize != null ||
          patch.color != null ||
          patch.backgroundColor != null;
        if (!hasSpanAncestor && !hasNonNull) return;
        zwsp = document.createTextNode("\u200B");
        range.insertNode(zwsp);
      }

      applySpanPatchOnTarget(zwsp, scope, patch);
      const r = document.createRange();
      r.setStart(zwsp, 1);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      syncTrackedSelection();
      hooks.onMutate();
      emitSelectionState();
      return;
    }

    const slices = collectSelectedSlices(range);
    if (slices.length === 0) return;
    const targets = slices.map(splitSlice);
    for (const target of targets) {
      applySpanPatchOnTarget(target, scopeOf(target), patch);
    }
    selectTextBounds(targets[0]!, targets[targets.length - 1]!);
    hooks.onMutate();
    emitStats();
    emitSelectionState();
  }

  function setFontSize(pt: number | undefined): void {
    applyInlineSpanPatch({
      fontSize: pt !== undefined && pt > 0 ? `${pt}pt` : null,
    });
  }

  function setTextColor(hex: string | undefined): void {
    applyInlineSpanPatch({ color: hex ? hex : null });
  }

  function setHighlightColor(hex: string | undefined): void {
    applyInlineSpanPatch({ backgroundColor: hex ? hex : null });
  }

  function applyInlineStyle(style: DocxInlineStyle): void {
    const ctx = getEditorRange();
    if (!ctx || ctx.range.collapsed) return;
    const slices = collectSelectedSlices(ctx.range);
    if (slices.length === 0) return;
    const targets = slices.map(splitSlice);
    for (const target of targets) {
      stripInlineOnTarget(target, scopeOf(target));
      const parent = target.parentNode;
      const next = target.nextSibling;
      if (parent) {
        const wrapped = wrapSegNode(target, style);
        parent.insertBefore(wrapped, next);
      }
    }
    selectTextBounds(targets[0]!, targets[targets.length - 1]!);
    hooks.onMutate();
    emitStats();
    emitSelectionState();
  }

  function clearFormat(): void {
    const ctx = getEditorRange();
    if (!ctx) return;
    const { sel, range } = ctx;

    const resetBlockFormat = (blk: HTMLElement): HTMLElement => {
      if (blk.tagName !== "P") {
        const targetBlk = document.createElement("p");
        if (blk.dataset.orig !== undefined) targetBlk.dataset.orig = blk.dataset.orig;
        while (blk.firstChild) targetBlk.appendChild(blk.firstChild);
        blk.replaceWith(targetBlk);
        return targetBlk;
      }
      blk.classList.remove("title", "li", "ol");
      delete blk.dataset.style;
      delete blk.dataset.list;
      delete blk.dataset.listType;
      blk.style.textAlign = "";
      blk.style.marginLeft = "";
      blk.style.lineHeight = "";
      return blk;
    };

    const rangeCoversBlock = (r: Range, blk: HTMLElement): boolean => {
      try {
        const blkRange = document.createRange();
        blkRange.selectNodeContents(blk);
        if (r.compareBoundaryPoints(Range.END_TO_START, blkRange) >= 0) return false;
        if (r.compareBoundaryPoints(Range.START_TO_END, blkRange) <= 0) return false;
        const inter = document.createRange();
        if (r.compareBoundaryPoints(Range.START_TO_START, blkRange) <= 0) {
          inter.setStart(blkRange.startContainer, blkRange.startOffset);
        } else {
          inter.setStart(r.startContainer, r.startOffset);
        }
        if (r.compareBoundaryPoints(Range.END_TO_END, blkRange) >= 0) {
          inter.setEnd(blkRange.endContainer, blkRange.endOffset);
        } else {
          inter.setEnd(r.endContainer, r.endOffset);
        }
        const clean = (s: string) => s.replace(/\u200B/g, "").trim();
        const full = clean(blk.textContent ?? "");
        if (full === "") return true;
        return clean(inter.toString()) === full;
      } catch {
        return false;
      }
    };

    if (!range.collapsed) {
      const blks = selectedBlocks();
      const blocksToReset = blks.filter(
        (b) =>
          b.tagName !== "TABLE" &&
          !isHrBlock(b) &&
          (blks.length > 1 || rangeCoversBlock(range, b))
      );
      const slices = collectSelectedSlices(range);
      if (slices.length === 0 && blocksToReset.length === 0) return;
      const targets = slices.map(splitSlice);
      for (const target of targets) {
        stripInlineOnTarget(target, scopeOf(target));
      }
      const resetResults = blocksToReset.map(resetBlockFormat);
      if (targets.length > 0) {
        selectTextBounds(targets[0]!, targets[targets.length - 1]!);
      } else if (resetResults.length > 0) {
        const nr = document.createRange();
        nr.setStart(resetResults[0]!, 0);
        nr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nr);
        lastRange = nr.cloneRange();
      }
      hooks.onMutate();
      emitStats();
      emitOutline();
      emitSelectionState();
      return;
    }

    const unwrapAllInline = (root: HTMLElement): number => {
      const charOff = rangeBeforeText(
        root,
        range.startContainer,
        range.startOffset
      ).replace(/\u200B/g, "").length;
      const elems = Array.from(root.querySelectorAll("*")).reverse();
      for (const elem of elems) {
        if (elem instanceof HTMLElement && INLINE_FMT_TAGS.has(elem.tagName)) {
          unwrapElement(elem);
        }
      }
      const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const toFix: Text[] = [];
      let n = tw.nextNode();
      while (n) {
        if ((n.nodeValue ?? "").includes("\u200B")) toFix.push(n as Text);
        n = tw.nextNode();
      }
      for (const tn of toFix) {
        const cleaned = (tn.nodeValue ?? "").replace(/\u200B/g, "");
        if (cleaned) tn.nodeValue = cleaned;
        else tn.remove();
      }
      root.normalize();
      return charOff;
    };

    const restoreLocalCaret = (root: HTMLElement, charOff: number): void => {
      const pos = resolveCharOffset(root, charOff);
      const r = document.createRange();
      r.setStart(pos.node, pos.offset);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      syncTrackedSelection();
    };

    const cell = cellOf(range.startContainer);
    if (cell) {
      const charOff = unwrapAllInline(cell);
      restoreLocalCaret(cell, charOff);
      hooks.onMutate();
      emitStats();
      emitSelectionState();
      return;
    }

    const blk = activeBlock();
    if (!blk || blk.tagName === "TABLE" || isHrBlock(blk)) return;
    const charOff = unwrapAllInline(blk);
    const targetBlk = resetBlockFormat(blk);
    restoreLocalCaret(targetBlk, charOff);
    hooks.onMutate();
    emitStats();
    emitOutline();
    emitSelectionState();
  }

  function setBlockStyle(style: string): void {
    focusAndRestore();
    const sel = document.getSelection();
    const hadRange =
      sel && sel.rangeCount > 0 && sel.anchorNode && el.contains(sel.anchorNode)
        ? sel.getRangeAt(0).cloneRange()
        : null;

    const blk = hadRange
      ? blockOf(hadRange.startContainer, hadRange.startOffset)
      : activeBlock();
    if (!blk || blk.tagName === "TABLE" || isHrBlock(blk)) return;

    const trimmed = style.trim();
    const isTitle = TITLE.test(trimmed);
    const hm = HEADING.exec(trimmed);
    const isNormal = !trimmed || NORMAL.test(trimmed);
    const targetTag = isTitle ? "h1" : hm ? `h${hm[1]}` : "p";

    const aNode = hadRange?.startContainer ?? null;
    const aOff = hadRange?.startOffset ?? 0;
    const fNode = hadRange?.endContainer ?? null;
    const fOff = hadRange?.endOffset ?? 0;

    let target: HTMLElement;
    if (blk.tagName.toLowerCase() === targetTag) {
      target = blk;
    } else {
      target = document.createElement(targetTag);
      if (blk.dataset.orig !== undefined) target.dataset.orig = blk.dataset.orig;
      if (blk.classList.contains("li")) target.classList.add("li");
      if (blk.classList.contains("ol")) target.classList.add("ol");
      if (blk.dataset.list !== undefined) target.dataset.list = blk.dataset.list;
      if (blk.dataset.listType !== undefined) {
        target.dataset.listType = blk.dataset.listType;
      }
      if (blk.style.marginLeft) target.style.marginLeft = blk.style.marginLeft;
      if (blk.style.textAlign) target.style.textAlign = blk.style.textAlign;
      if (blk.style.lineHeight) target.style.lineHeight = blk.style.lineHeight;
      while (blk.firstChild) target.appendChild(blk.firstChild);
      blk.replaceWith(target);
    }

    target.classList.toggle("title", isTitle);
    if (!isTitle && !hm && !isNormal) {
      target.dataset.style = trimmed;
    } else {
      delete target.dataset.style;
    }

    el.focus({ preventScroll: true });
    if (sel && aNode && fNode) {
      const nextA = aNode === blk ? target : aNode;
      const nextF = fNode === blk ? target : fNode;
      if (el.contains(nextA) && el.contains(nextF)) {
        const r = document.createRange();
        try {
          r.setStart(nextA, aOff);
          r.setEnd(nextF, fOff);
          sel.removeAllRanges();
          sel.addRange(r);
          lastRange = r.cloneRange();
          lastBlock = target;
        } catch {
          placeCaret(target, true);
        }
      } else {
        placeCaret(target, true);
      }
    } else {
      placeCaret(target, true);
    }

    hooks.onMutate();
    emitOutline();
    emitSelectionState();
  }

  function setAlign(align: "left" | "center" | "right" | "justify"): void {
    focusAndRestore();
    const blks = selectedBlocks().filter(
      (b) => b.tagName !== "TABLE" && !isHrBlock(b)
    );
    if (blks.length === 0) return;
    for (const blk of blks) {
      blk.style.textAlign = align === "left" ? "" : align;
    }
    syncTrackedSelection();
    hooks.onMutate();
    emitSelectionState();
  }

  function toggleList(kind: "bullet" | "ordered" = "bullet"): void {
    focusAndRestore();
    const blks = selectedBlocks().filter(
      (b) => b.tagName !== "TABLE" && !isHrBlock(b)
    );
    if (blks.length === 0) return;

    const allSame = blks.every((b) => blockListType(b) === kind);
    for (const blk of blks) {
      if (allSame) {
        blk.classList.remove("li", "ol");
        delete blk.dataset.list;
        delete blk.dataset.listType;
        blk.style.marginLeft = "";
      } else if (kind === "ordered") {
        blk.classList.remove("li");
        blk.classList.add("ol");
        blk.dataset.list = "1";
        blk.dataset.listType = "ordered";
      } else {
        blk.classList.remove("ol");
        blk.classList.add("li");
        blk.dataset.list = "1";
        blk.dataset.listType = "bullet";
      }
    }
    syncTrackedSelection();
    hooks.onMutate();
    emitSelectionState();
  }

  function changeIndent(delta: 1 | -1): void {
    focusAndRestore();
    const blks = selectedBlocks().filter(
      (b) => b.tagName !== "TABLE" && !isHrBlock(b)
    );
    if (blks.length === 0) return;
    for (const blk of blks) {
      const next = Math.max(0, Math.min(4, blockLevel(blk) + delta));
      blk.style.marginLeft = next > 0 ? `${next * 1.5}em` : "";
    }
    syncTrackedSelection();
    hooks.onMutate();
    emitSelectionState();
  }

  function setLineHeight(lh: number | undefined): void {
    focusAndRestore();
    const blks = selectedBlocks().filter(
      (b) => b.tagName !== "TABLE" && !isHrBlock(b)
    );
    if (blks.length === 0) return;
    const val = lh && lh > 0 ? String(lh) : "";
    for (const blk of blks) {
      blk.style.lineHeight = val;
    }
    syncTrackedSelection();
    hooks.onMutate();
    emitSelectionState();
  }

  function insertHr(): void {
    focusAndRestore();
    const blk = activeBlock();
    const hr = document.createElement("p");
    hr.className = "docx-hr";
    hr.dataset.hr = "1";
    if (blk && blk.parentElement === el) {
      blk.after(hr);
    } else {
      el.appendChild(hr);
    }
    let next = hr.nextElementSibling as HTMLElement | null;
    if (!next || next.tagName === "TABLE" || isHrBlock(next)) {
      next = document.createElement("p");
      hr.after(next);
    }
    placeCaret(next, false);
    hooks.onMutate();
    emitStats();
    emitOutline();
    emitSelectionState();
  }

  function insertTable(rows = 3, cols = 3): void {
    focusAndRestore();
    const blk = activeBlock();
    const table = makeEmptyTable(rows, cols);
    if (blk && blk.parentElement === el) {
      blk.after(table);
    } else {
      el.appendChild(table);
    }
    const firstCell = table.rows[0]?.cells[0];
    if (firstCell) placeCaret(firstCell, false);
    hooks.onMutate();
    emitStats();
    emitOutline();
    emitSelectionState();
  }

  function removeBlockAndFocus(blk: HTMLElement, preferPrev = false): void {
    const fallback = (
      preferPrev
        ? blk.previousElementSibling ?? blk.nextElementSibling
        : blk.nextElementSibling ?? blk.previousElementSibling
    ) as HTMLElement | null;
    const atEnd = preferPrev && fallback === blk.previousElementSibling;
    blk.remove();
    if (el.children.length === 0) {
      const p = document.createElement("p");
      el.appendChild(p);
      placeCaret(p, false);
      return;
    }
    if (fallback && el.contains(fallback)) {
      if (fallback.tagName === "TABLE") {
        const tbl = fallback as HTMLTableElement;
        const lastRow = tbl.rows[tbl.rows.length - 1];
        const cell = atEnd
          ? lastRow?.cells[Math.max(0, lastRow.cells.length - 1)]
          : tbl.rows[0]?.cells[0];
        if (cell) placeCaret(cell, atEnd);
      } else {
        placeCaret(fallback, atEnd);
      }
    } else if (el.firstElementChild instanceof HTMLElement) {
      placeCaret(el.firstElementChild, false);
    }
  }

  function removeTableAndFocus(table: HTMLTableElement): void {
    removeBlockAndFocus(table, false);
  }

  function tableOp(
    op: "addRow" | "addCol" | "delRow" | "delCol" | "delTable"
  ): void {
    focusAndRestore();
    const cell = cellOf(activeNode());
    if (!cell) return;
    const tr = cell.closest("tr");
    const table = tr?.closest("table");
    if (!tr || !table || !el.contains(table)) return;

    const colIdx = cell.cellIndex;
    const rowIdx = tr.rowIndex;

    if (op === "delTable") {
      removeTableAndFocus(table);
    } else if (op === "addRow") {
      const cols = tr.cells.length || table.rows[0]?.cells.length || 1;
      const newTr = document.createElement("tr");
      for (let c = 0; c < cols; c++) {
        newTr.appendChild(document.createElement("td"));
      }
      tr.after(newTr);
      const firstCell = newTr.cells[0];
      if (firstCell) placeCaret(firstCell, false);
    } else if (op === "addCol") {
      for (const row of Array.from(table.rows)) {
        const td = document.createElement("td");
        const ref = row.cells[colIdx];
        if (ref) ref.after(td);
        else row.appendChild(td);
      }
      const targetCell = tr.cells[colIdx + 1] ?? tr.cells[tr.cells.length - 1];
      if (targetCell) placeCaret(targetCell, false);
    } else if (op === "delRow") {
      if (table.rows.length <= 1) {
        removeTableAndFocus(table);
      } else {
        tr.remove();
        const nextRow = table.rows[Math.min(rowIdx, table.rows.length - 1)];
        const targetCell =
          nextRow?.cells[Math.min(colIdx, Math.max(0, nextRow.cells.length - 1))];
        if (targetCell) placeCaret(targetCell, false);
      }
    } else if (op === "delCol") {
      if (tr.cells.length <= 1) {
        removeTableAndFocus(table);
      } else {
        for (const row of Array.from(table.rows)) {
          row.cells[colIdx]?.remove();
        }
        const targetCell = tr.cells[Math.min(colIdx, Math.max(0, tr.cells.length - 1))];
        if (targetCell) placeCaret(targetCell, false);
      }
    }

    hooks.onMutate();
    emitStats();
    emitOutline();
    emitSelectionState();
  }

  function setPainterCursor(active: boolean): void {
    el.classList.toggle("painter-active", active);
  }

  function undo(): void {
    focusAndRestore();
    document.execCommand("undo");
    normalizeDom();
    syncTrackedSelection();
    emitStats();
    emitOutline();
    emitSelectionState();
  }

  function redo(): void {
    focusAndRestore();
    document.execCommand("redo");
    normalizeDom();
    syncTrackedSelection();
    emitStats();
    emitOutline();
    emitSelectionState();
  }

  function selectAll(): void {
    el.focus({ preventScroll: true });
    const sel = document.getSelection();
    if (!sel) return;
    const r = document.createRange();
    r.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(r);
    syncTrackedSelection();
    emitSelectionState();
  }

  function triggerFlash(target: HTMLElement): void {
    if (flashEl) {
      flashEl.classList.remove("docx-flash");
    }
    clearTimeout(flashTimer);
    target.classList.remove("docx-flash");
    void target.offsetWidth;
    target.classList.add("docx-flash");
    flashEl = target;
    flashTimer = window.setTimeout(() => {
      target.classList.remove("docx-flash");
      if (flashEl === target) flashEl = null;
    }, 1200);
  }

  function appendBlocks(newBlocks: Block[]): { undo: () => void } {
    if (destroyed || newBlocks.length === 0) return { undo: () => {} };

    let replacedBlank = false;
    if (el.children.length === 1) {
      const firstChild = el.firstElementChild;
      if (
        firstChild &&
        firstChild.tagName !== "TABLE" &&
        !isHrBlock(firstChild) &&
        (firstChild.textContent ?? "").replace(/\u200B/g, "").trim() === ""
      ) {
        firstChild.remove();
        replacedBlank = true;
      }
    }

    const appended: HTMLElement[] = [];
    const frag = document.createDocumentFragment();
    for (const b of newBlocks) {
      const node = renderBlock(b);
      appended.push(node);
      frag.appendChild(node);
    }
    el.appendChild(frag);

    hooks.onMutate();
    emitStats();
    emitOutline();

    wrap.scrollTop = wrap.scrollHeight;
    if (appended[0]) {
      triggerFlash(appended[0]);
    }

    return {
      undo: () => {
        if (destroyed) return;
        for (const node of appended) {
          if (node.parentElement === el) {
            node.remove();
          }
        }
        if (el.children.length === 0 || (replacedBlank && el.children.length === 0)) {
          el.appendChild(document.createElement("p"));
        }
        hooks.onMutate();
        emitStats();
        emitOutline();
      },
    };
  }

  function scrollToBlock(blockIndex: number): void {
    const target = el.children[blockIndex];
    if (!(target instanceof HTMLElement)) return;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    triggerFlash(target);
  }

  function focus(): void {
    focusAndRestore();
    emitSelectionState();
  }

  function clear(): void {
    withPreservedCaret(unwrapMarks);
    syncPaperSelectionHighlight();
  }

  function find(query: string, matchCase: boolean): number {
    lastQuery = query;
    lastMatchCase = matchCase;
    let count = 0;

    withPreservedCaret(() => {
      unwrapMarks();
      if (!query) return;

      const textNodes: Text[] = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        textNodes.push(node as Text);
        node = walker.nextNode();
      }

      const needle = matchCase ? query : query.toLowerCase();
      for (const tn of textNodes) {
        const text = tn.nodeValue ?? "";
        if (!text) continue;
        const hay = matchCase ? text : text.toLowerCase();
        let pos = hay.indexOf(needle);
        if (pos === -1) continue;

        const frag = document.createDocumentFragment();
        let cursor = 0;
        while (pos !== -1) {
          if (pos > cursor) {
            frag.appendChild(document.createTextNode(text.slice(cursor, pos)));
          }
          const mark = document.createElement("mark");
          mark.className = "docx-find";
          mark.textContent = text.slice(pos, pos + query.length);
          frag.appendChild(mark);
          marks.push(mark);
          cursor = pos + query.length;
          pos = hay.indexOf(needle, cursor);
        }
        if (cursor < text.length) {
          frag.appendChild(document.createTextNode(text.slice(cursor)));
        }
        tn.replaceWith(frag);
      }
      count = marks.length;
    });
    syncPaperSelectionHighlight();

    return count;
  }

  function goto(index: number): void {
    if (activeMarkIdx >= 0) {
      marks[activeMarkIdx]?.classList.remove("docx-find-active");
    }
    if (index < 0 || index >= marks.length) {
      activeMarkIdx = -1;
      return;
    }
    const mark = marks[index];
    if (!mark || !el.contains(mark)) {
      activeMarkIdx = -1;
      return;
    }
    activeMarkIdx = index;
    mark.classList.add("docx-find-active");
    mark.scrollIntoView({ block: "center", inline: "nearest" });
  }

  function replace(index: number, replacement: string): number {
    const mark = marks[index];
    if (!mark || !mark.parentNode) return marks.length;
    let canIncremental = false;
    withPreservedCaret(() => {
      const parent = mark.parentNode;
      if (!parent) return;
      const prevText =
        mark.previousSibling?.nodeType === Node.TEXT_NODE
          ? (mark.previousSibling.nodeValue ?? "")
          : "";
      const nextText =
        mark.nextSibling?.nodeType === Node.TEXT_NODE
          ? (mark.nextSibling.nodeValue ?? "")
          : "";
      const combined = prevText + replacement + nextText;
      const hay = lastMatchCase ? combined : combined.toLowerCase();
      const needle = lastMatchCase ? lastQuery : lastQuery.toLowerCase();
      canIncremental = needle !== "" && hay.indexOf(needle) === -1;

      if (activeMarkIdx >= 0) {
        marks[activeMarkIdx]?.classList.remove("docx-find-active");
      }
      mark.replaceWith(document.createTextNode(replacement));
      parent.normalize();
      marks.splice(index, 1);
      activeMarkIdx = -1;
    });

    const count = canIncremental ? marks.length : find(lastQuery, lastMatchCase);
    syncPaperSelectionHighlight();
    hooks.onMutate();
    emitStats();
    emitOutline();
    return count;
  }

  function replaceAll(replacement: string): number {
    const count = marks.length;
    if (count === 0) return 0;
    withPreservedCaret(() => {
      const parents = new Set<Node>();
      for (const mark of marks) {
        const parent = mark.parentNode;
        if (!parent) continue;
        parents.add(parent);
        mark.replaceWith(document.createTextNode(replacement));
      }
      for (const parent of parents) {
        parent.normalize();
      }
      marks = [];
      activeMarkIdx = -1;
    });
    syncPaperSelectionHighlight();
    hooks.onMutate();
    emitStats();
    emitOutline();
    return count;
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(flashTimer);
    clearStatsOutlineTimer();
    clearSelectionRaf();
    if (flashEl) {
      flashEl.classList.remove("docx-flash");
      flashEl = null;
    }
    el.removeEventListener("compositionstart", onCompositionStart);
    el.removeEventListener("compositionend", onCompositionEnd);
    el.removeEventListener("input", onInput);
    el.removeEventListener("keydown", onKeyDown);
    el.removeEventListener("contextmenu", onContextMenu);
    el.removeEventListener("mouseup", onMouseUp);
    document.removeEventListener("selectionchange", onSelectionChange);
    lastRange = null;
    lastBlock = null;
    lastEmittedFormatState = null;
    lastEmittedOutline = null;
    marks = [];
    activeMarkIdx = -1;
    wrap.remove();
    syncPaperSelectionHighlight();
  }

  return {
    collect,
    toggleInline,
    setFontSize,
    setTextColor,
    setHighlightColor,
    getInlineStyle,
    applyInlineStyle,
    clearFormat,
    setBlockStyle,
    setAlign,
    toggleList,
    changeIndent,
    setLineHeight,
    insertHr,
    insertTable,
    tableOp,
    setPainterCursor,
    appendBlocks,
    undo,
    redo,
    selectAll,
    scrollToBlock,
    focus,
    destroy,
    find,
    goto,
    replace,
    replaceAll,
    clear,
  };
}
