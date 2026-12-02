import type { OutlineItem } from "./docx";
import type { FindTarget } from "./find";
import { mdImagePreviewUrl } from "./api";
import {
  registerCodeHighlightRoot,
  scheduleCodeHighlight,
  unregisterCodeHighlightRoot,
} from "./codeHighlight";
import {
  computeMdStats,
  extractOutlineFast,
  extractOutlineFromBlocks,
  extractOutlineFromRawBlocks,
  isLargeMarkdownText,
  parseMarkdown,
  sanitizeMdUrl,
  serializeMarkdown,
  splitRawMarkdownBlocks,
  type MdAlign,
  type MdBlock,
  type MdInline,
  type MdStats,
  type MdViewMode,
  type RawMdBlock,
} from "./mdCodec";
import {
  clampLevel,
  collectCodeBody,
  createCodeBlockElement,
  createEmptyTableElement,
  createHrElement,
  createLinkElement,
  extractInlinePlainText,
  hasNonEmptyCodeContent,
  isCodeBlock,
  isCodeBodyEmpty,
  isHrBlock,
  isHttpOrMailtoUrl,
  isListItem,
  isNonTextBlock,
  isPlainParagraph,
  listKindOfBlock,
  renderBlock,
  renderInlineNode,
  renumberOrderedLists,
  stripZwsp,
  syncCodeTrailingSentinel,
} from "./mdDomRenderer";
import { MdHistory, type MdCaretState, type SavedEndpoint } from "./mdHistory";
import type { MdOpenLinkOptions } from "./mdLinks";
import {
  registerMermaidRoot,
  relayoutMermaidDiagrams,
  revealMermaidSource,
  scheduleMermaidRender,
  unregisterMermaidRoot,
} from "./mdMermaid";
import { syncDomTableColumnHints } from "./mdTableLayout";
import { createMdSourceEditor, type MdSourceEditor } from "./mdSourceEditor";
import { createMdVirtualPreview, type MdVirtualPreview } from "./mdVirtualPreview";
import { createPaperBlockCache, type PaperBlockCache } from "./mdBlockCache";
import { syncPaperSelectionHighlight } from "./paperSelection";

export type MdBlockKind = "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "quote";

export interface MdFormatState {
  block: MdBlockKind;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: boolean;
  listKind: "none" | "ul" | "ol" | "task";
  inCodeBlock: boolean;
  inTable: boolean;
  sourceMode: boolean;
  viewMode: MdViewMode;
  largeFile?: boolean;
  readOnlyPreview?: boolean;
}

export type { MdStats, MdViewMode } from "./mdCodec";

export interface MdContextInfo {
  inTable: boolean;
  inCodeBlock: boolean;
  inTask: boolean;
  sourceMode: boolean;
  linkHref?: string;
}

export interface MdHooks {
  docPath?: string;
  onMutate(): void;
  onStats(stats: MdStats): void;
  onSelectionChange(state: MdFormatState): void;
  onOutlineChange(items: OutlineItem[]): void;
  onNotify?(msg: string, kind?: "info" | "error" | "success"): void;
  onContextMenu?(e: MouseEvent, ctx: MdContextInfo): void;
  onCopyCode?(code: string): void;
  onOpenLink?(href: string, opts?: MdOpenLinkOptions): void;
  onRequestLink?(initial: { text: string; url: string }): Promise<{ text: string; url: string } | null>;
  onPasteImageFiles?(files: File[]): void;
}

export interface MdHandle extends FindTarget {
  collect(): string;
  isSourceMode(): boolean;
  setSourceMode(on: boolean): void;
  toggleSourceMode(): void;
  getViewMode(): MdViewMode;
  setViewMode(mode: MdViewMode): void;
  toggleSplitPreview(): void;
  setBlock(kind: MdBlockKind): void;
  toggleInline(kind: "bold" | "italic" | "strike" | "code"): void;
  insertLink(text: string, url: string): void;
  promptAndInsertLink(): Promise<void>;
  insertImage(src: string, alt?: string): void;
  insertImages(items: Array<{ src: string; alt?: string }>): void;
  updateDocContext(docPath: string, imageRewrites?: Record<string, string>): void;
  toggleList(kind: "ul" | "ol" | "task"): void;
  toggleTaskChecked(): void;
  changeIndent(delta: 1 | -1): void;
  insertCodeBlock(lang?: string): void;
  insertHr(): void;
  insertTable(rows?: number, cols?: number): void;
  tableOp(op: "addRow" | "addCol" | "delRow" | "delCol" | "delTable"): void;
  pasteText(text: string): void;
  appendMarkdown(snippet: string): { undo: () => void };
  undo(): void;
  redo(): void;
  selectAll(): void;
  scrollToBlock(blockIndex: number): void;
  focus(): void;
  isLargeFile(): boolean;
  isSourceFocused(): boolean;
  getSelection(): string;
  replaceSelection(text: string): void;
  getScrollTop(): number;
  setScrollTop(top: number): void;
  destroy(): void;
}

type InlineKind = "bold" | "italic" | "strike" | "code";

interface TextSlice {
  tn: Text;
  startOff: number;
  endOff: number;
}

interface FenceInterval {
  start: number;
  end: number;
}

const DEBOUNCE_INPUT_MS = 350;
const DEBOUNCE_WYSIWYG_STATS_MS = 200;
const DEBOUNCE_SOURCE_STATS_MS = 120;
const DEBOUNCE_LARGE_SOURCE_STATS_MS = 450;
const DEBOUNCE_SPLIT_PREVIEW_MS = 80;
const DEBOUNCE_LARGE_SPLIT_PREVIEW_MS = 280;
const DEBOUNCE_SPLIT_SOURCE_MS = 100;
const SPLIT_SCROLL_GUARD_MS = 60;
const SPLIT_RATIO_MIN = 25;
const SPLIT_RATIO_MAX = 75;
const COPY_BADGE_MS = 1400;
const FLASH_DURATION_MS = 1200;

const HEADING_TAG_RE = /^H([1-6])$/;
const BLOCK_HEADING_PREFIX_RE = /^(#{1,6})\s$/;
const BLOCK_QUOTE_PREFIX_RE = /^>\s$/;
const BLOCK_TASK_PREFIX_RE = /^(?:[-*+]\s+)?\[([ xX]?)\]\s$/;
const BLOCK_UL_TASK_UPGRADE_RE = /^\[([ xX]?)\]\s$/;
const BLOCK_UL_PREFIX_RE = /^[-*+]\s$/;
const BLOCK_OL_PREFIX_RE = /^\d+[.)]\s$/;

const FENCE_OPEN_DETAIL_RE = /^(`{3,}|~{3,})\s*([a-zA-Z0-9_+#.-]*)\s*$/;
const FENCE_CLOSE_ONLY_RE = /^(`{3,}|~{3,})\s*$/;
const FENCE_LINE_START_RE = /^\s*(?:`{3,}|~{3,})/;
const ENTER_HR_RE = /^(?:---+|\*\*\*+|___+)$/;

const INLINE_DBL_CODE_RE = /(^|[^`])``([^\n]+?)``$/;
const INLINE_CODE_RE = /(^|[^`])`([^`\n]+)`$/;
const INLINE_BOLD_STAR_RE = /\*\*([^*\n]+)\*\*$/;
const INLINE_BOLD_US_RE = /(^|[^A-Za-z0-9_])__([^_\n]+)__$/;
const INLINE_STRIKE_RE = /~~([^~\n]+)~~$/;
const INLINE_ITALIC_STAR_RE = /(^|[^*])\*([^*\s](?:[^*\n]*[^*\s])?)\*$/;
const INLINE_ITALIC_US_RE = /(^|[^A-Za-z0-9_])_([^_\s](?:[^_\n]*[^_\s])?)_$/;
const INLINE_LINK_RE = /\[([^\]]+)\]\(([^)\s]+)\)$/;

const PAPER_BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "TABLE"]);

function parseFenceOpenLine(raw: string): { char: "`" | "~"; len: number; lang: string } | null {
  const m = FENCE_OPEN_DETAIL_RE.exec(raw.trim());
  if (!m) return null;
  const ticks = m[1] ?? "";
  if (ticks.length < 3) return null;
  const char = ticks.charAt(0) === "~" ? "~" : "`";
  return { char, len: ticks.length, lang: m[2] ?? "" };
}

function parseFenceCloseLine(raw: string): { char: "`" | "~"; len: number } | null {
  const m = FENCE_CLOSE_ONLY_RE.exec(raw.trim());
  if (!m) return null;
  const ticks = m[1] ?? "";
  if (ticks.length < 3) return null;
  const char = ticks.charAt(0) === "~" ? "~" : "`";
  return { char, len: ticks.length };
}

function blockPlainTextClean(el: HTMLElement): string {
  return stripZwsp(el.textContent ?? "").replace(/\u00A0/g, " ").trim();
}

function collectCodeFromPlainSibling(sibling: HTMLElement): string {
  return stripZwsp(sibling.textContent ?? "").replace(/\u00A0/g, " ");
}

function isPlainFenceCandidate(el: Element | null): el is HTMLElement {
  return el instanceof HTMLElement && isPlainParagraph(el) && !el.querySelector("img, a, strong, em, del");
}

function hasNonEmptyCodeNode(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) {
    const val = node.nodeValue ?? "";
    for (let i = 0; i < val.length; i++) {
      if (val.charCodeAt(i) !== 0x200b) return true;
    }
    return false;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as HTMLElement;
  if (el.tagName === "BR") return el.dataset.mdTrailing !== "1";
  let child = el.firstChild;
  while (child) {
    if (hasNonEmptyCodeNode(child)) return true;
    child = child.nextSibling;
  }
  return false;
}

function isBlockEmpty(block: HTMLElement): boolean {
  if (block.querySelector("table, img")) return false;
  if (isCodeBlock(block)) {
    const body = block.querySelector(".md-code-body");
    return !body || isCodeBodyEmpty(body);
  }
  return stripZwsp(block.textContent ?? "") === "";
}

function isImageOnlyParagraph(blk: HTMLElement): boolean {
  if (!isPlainParagraph(blk)) return false;
  let hasImg = false;
  for (let i = 0; i < blk.childNodes.length; i++) {
    const child = blk.childNodes[i];
    if (!child) continue;
    if (child.nodeType === Node.TEXT_NODE) {
      if (stripZwsp(child.nodeValue ?? "") !== "") return false;
      continue;
    }
    if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as HTMLElement;
      if (el.tagName === "IMG") {
        hasImg = true;
        continue;
      }
      if (el.tagName === "BR" && el.dataset.mdTrailing === "1") {
        continue;
      }
      return false;
    }
    return false;
  }
  return hasImg;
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

function isCaretAtStart(range: Range, root: Node): boolean {
  if (!range.collapsed) return false;
  if (range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset > 0) {
    const s = (range.startContainer as Text).data;
    for (let i = 0; i < range.startOffset; i++) {
      if (s.charCodeAt(i) !== 0x200b) return false;
    }
  }
  const before = document.createRange();
  before.setStart(root, 0);
  before.setEnd(range.startContainer, range.startOffset);
  return (
    stripZwsp(before.toString()) === "" &&
    !before.cloneContents().querySelector("br, img")
  );
}

function isCaretAtEnd(range: Range, root: Node): boolean {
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
  after.setEnd(root, root.childNodes.length);
  if (stripZwsp(after.toString()) !== "") return false;
  const frag = after.cloneContents();
  if (frag.querySelector("img")) return false;
  const brs = frag.querySelectorAll("br");
  for (const br of Array.from(brs)) {
    if ((br as HTMLElement).dataset.mdTrailing !== "1") return false;
  }
  return true;
}

function hasMeaningfulContent(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue ?? "").length > 0;
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
    return false;
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const tag = (node as HTMLElement).tagName;
    if (tag === "BR" || tag === "IMG") return true;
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
    } else if (ch.nodeType === Node.TEXT_NODE && (ch.nodeValue ?? "").length === 0) {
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

function unwrapElement(elem: HTMLElement): void {
  const parent = elem.parentNode;
  if (!parent) return;
  while (elem.firstChild) {
    parent.insertBefore(elem.firstChild, elem);
  }
  parent.removeChild(elem);
}

function pushInlineMerged(out: MdInline[], item: MdInline): void {
  if (item.type === "text") {
    if (item.text === "") return;
    const prev = out[out.length - 1];
    if (prev && prev.type === "text") {
      prev.text += item.text;
      return;
    }
  }
  out.push(item);
}

function styleFlagsFromElement(el: HTMLElement): { bold: boolean; italic: boolean; strike: boolean } {
  const st = el.style;
  let bold = false;
  let italic = false;
  let strike = false;
  if (!st) return { bold, italic, strike };
  const fw = st.fontWeight.trim().toLowerCase();
  if (fw === "bold" || fw === "bolder") bold = true;
  else if (fw !== "" && fw !== "normal" && fw !== "lighter") {
    const n = parseInt(fw, 10);
    if (!Number.isNaN(n) && n >= 600) bold = true;
  }
  const fs = st.fontStyle.trim().toLowerCase();
  if (fs === "italic" || fs === "oblique") italic = true;
  const td = (st.textDecorationLine || st.textDecoration || "").toLowerCase();
  if (td.includes("line-through")) strike = true;
  return { bold, italic, strike };
}

function wrapCollectedInlines(
  items: MdInline[],
  flags: { bold: boolean; italic: boolean; strike: boolean }
): MdInline[] {
  let cur = items;
  if (flags.strike) cur = [{ type: "strike", children: cur }];
  if (flags.italic) cur = [{ type: "italic", children: cur }];
  if (flags.bold) cur = [{ type: "bold", children: cur }];
  return cur;
}

function collectInlines(root: HTMLElement): MdInline[] {
  const walkList = (container: Node): MdInline[] => {
    const out: MdInline[] = [];
    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = stripZwsp(child.nodeValue ?? "");
        if (text !== "") pushInlineMerged(out, { type: "text", text });
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as HTMLElement;
      const tag = el.tagName;

      if (tag === "BR") {
        if (el.dataset.mdTrailing !== "1") {
          pushInlineMerged(out, { type: "br" });
        }
        continue;
      }
      if (tag === "IMG") {
        const src = el.dataset.mdSrc ?? el.getAttribute("src") ?? "";
        const alt = el.getAttribute("alt") ?? "";
        const title = el.getAttribute("title");
        pushInlineMerged(
          out,
          title !== null ? { type: "image", src, alt, title } : { type: "image", src, alt }
        );
        continue;
      }
      if (tag === "CODE") {
        const code = extractInlinePlainText(el);
        if (code !== "") pushInlineMerged(out, { type: "code", code });
        continue;
      }
      if (tag === "MARK") {
        for (const inner of walkList(el)) pushInlineMerged(out, inner);
        continue;
      }
      if (tag === "A") {
        const children = walkList(el);
        if (children.length === 0) continue;
        const href = el.getAttribute("href") ?? "";
        const title = el.getAttribute("title");
        pushInlineMerged(
          out,
          title !== null
            ? { type: "link", href, title, children }
            : { type: "link", href, children }
        );
        continue;
      }
      if (tag === "STRONG" || tag === "B") {
        const children = walkList(el);
        if (children.length > 0) pushInlineMerged(out, { type: "bold", children });
        continue;
      }
      if (tag === "EM" || tag === "I") {
        const children = walkList(el);
        if (children.length > 0) pushInlineMerged(out, { type: "italic", children });
        continue;
      }
      if (tag === "DEL" || tag === "S" || tag === "STRIKE") {
        const children = walkList(el);
        if (children.length > 0) pushInlineMerged(out, { type: "strike", children });
        continue;
      }
      if (tag === "SPAN") {
        const children = walkList(el);
        if (children.length === 0) continue;
        const wrapped = wrapCollectedInlines(children, styleFlagsFromElement(el));
        for (const item of wrapped) pushInlineMerged(out, item);
        continue;
      }
      if ((tag === "DIV" || tag === "P") && out.length > 0) {
        const last = out[out.length - 1];
        if (last && last.type !== "br") {
          pushInlineMerged(out, { type: "br" });
        }
      }
      for (const inner of walkList(el)) pushInlineMerged(out, inner);
    }
    return out;
  };

  const result = walkList(root);
  // Drop a single browser sentinel <br> at the very end of a block.
  const last = result[result.length - 1];
  if (last && last.type === "br") {
    result.pop();
  }
  return result;
}

function collectBlock(child: HTMLElement): MdBlock | null {
  if (isHrBlock(child)) return { type: "hr" };

  if (isCodeBlock(child)) {
    const langInput = child.querySelector("input.md-code-lang") as HTMLInputElement | null;
    const lang = (langInput?.value ?? child.dataset.lang ?? "").trim();
    const body = child.querySelector(".md-code-body");
    const code = body ? collectCodeBody(body) : "";
    return { type: "code", lang, code };
  }

  if (child.tagName === "TABLE") {
    const table = child as HTMLTableElement;
    const allRows = Array.from(table.rows);
    if (allRows.length === 0) return null;
    const theadRow = table.tHead?.rows[0] ?? allRows[0]!;
    const headerCells = Array.from(theadRow.cells);
    const colCount = headerCells.length;
    if (colCount === 0) return null;

    const aligns: MdAlign[] = headerCells.map((cell) => {
      const al = cell.dataset.align;
      return al === "left" || al === "center" || al === "right" ? al : null;
    });
    const headers: MdInline[][] = headerCells.map((cell) => collectInlines(cell));
    const bodyTrs = table.tHead
      ? Array.from(table.tBodies).flatMap((tb) => Array.from(tb.rows))
      : allRows.slice(1);
    const rows: MdInline[][][] = bodyTrs.map((tr) => {
      const cells: MdInline[][] = [];
      for (let c = 0; c < colCount; c++) {
        const cell = tr.cells[c];
        cells.push(cell ? collectInlines(cell) : []);
      }
      return cells;
    });
    return { type: "table", aligns, headers, rows };
  }

  const headingMatch = HEADING_TAG_RE.exec(child.tagName);
  if (headingMatch) {
    const level = Number(headingMatch[1]) as 1 | 2 | 3 | 4 | 5 | 6;
    return { type: "heading", level, inlines: collectInlines(child) };
  }

  if (child.tagName === "P") {
    if (child.classList.contains("md-quote")) {
      return { type: "quote", inlines: collectInlines(child) };
    }
    const lk = listKindOfBlock(child);
    if (lk !== "none") {
      const level = clampLevel(parseInt(child.dataset.level ?? "0", 10));
      const inlines = collectInlines(child);
      if (lk === "task") {
        return {
          type: "list_item",
          listKind: "task",
          level,
          checked: child.dataset.checked === "1",
          inlines,
        };
      }
      return { type: "list_item", listKind: lk, level, inlines };
    }
  }

  return { type: "paragraph", inlines: collectInlines(child) };
}

function collectBlocksFromPaper(paper: HTMLElement): MdBlock[] {
  const blocks: MdBlock[] = [];
  let child = paper.firstElementChild;
  while (child) {
    if (child instanceof HTMLElement) {
      const blk = collectBlock(child);
      if (blk) blocks.push(blk);
    }
    child = child.nextElementSibling;
  }
  return blocks;
}

function isTableSeparatorLine(line: string): boolean {
  let s = line.trim();
  if (s === "") return false;
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  if (s === "") return false;
  const cells = s.split("|");
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]!.trim();
    if (c.length < 3) return false;
    const start = c.charCodeAt(0) === 58 /* : */ ? 1 : 0;
    const end = c.charCodeAt(c.length - 1) === 58 /* : */ ? c.length - 1 : c.length;
    if (end - start < 3) return false;
    for (let k = start; k < end; k++) {
      if (c.charCodeAt(k) !== 45 /* - */) return false;
    }
  }
  return true;
}

function extractOutlineFromPaper(paper: HTMLElement): OutlineItem[] {
  const items: OutlineItem[] = [];
  const children = paper.children;
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    if (!(child instanceof HTMLElement)) continue;
    const m = HEADING_TAG_RE.exec(child.tagName);
    if (!m) continue;
    const level = Number(m[1]) - 1;
    const text = extractInlinePlainText(child).trim();
    if (text) items.push({ index, level, text });
  }
  return items;
}

function findSourceLineRange(src: string, targetBlockIdx: number): { start: number; end: number; lineNum: number } | null {
  const lines = src.replace(/\r\n|\r/g, "\n").split("\n");
  const lineOffsets: number[] = [];
  let acc = 0;
  for (const line of lines) {
    lineOffsets.push(acc);
    acc += line.length + 1;
  }

  let blockIdx = 0;
  let i = 0;
  const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
  const FENCE_CLOSE_RE = /^\s{0,3}(`+|~+)\s*$/;
  const HEADING_RE = /^\s{0,3}(#{1,6})(?:\s+(.*))?$/;
  const HR_RE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
  const QUOTE_RE = /^\s{0,3}> ?(.*)$/;
  const LIST_RE = /^\s*(?:[-*+]\s+(?:\[[ xX]\]\s*)?|\d+[.)]\s+)/;

  const isTableAt = (idx: number): boolean => {
    const l0 = lines[idx];
    const l1 = lines[idx + 1];
    return !!l0 && !!l1 && l0.includes("|") && l1.includes("|") && isTableSeparatorLine(l1);
  };

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    const startLine = i;
    const fence = FENCE_RE.exec(line);
    if (fence && !(fence[1]!.startsWith("`") && (fence[2] ?? "").includes("`"))) {
      const char = fence[1]!.charAt(0);
      const len = fence[1]!.length;
      i++;
      while (i < lines.length) {
        const cm = FENCE_CLOSE_RE.exec(lines[i]!);
        if (cm && cm[1]!.charAt(0) === char && cm[1]!.length >= len) {
          i++;
          break;
        }
        i++;
      }
    } else if (HEADING_RE.test(line) || HR_RE.test(line)) {
      i++;
    } else if (isTableAt(i)) {
      i += 2;
      while (
        i < lines.length &&
        lines[i]!.trim() !== "" &&
        lines[i]!.includes("|") &&
        !HEADING_RE.test(lines[i]!) &&
        !HR_RE.test(lines[i]!) &&
        !QUOTE_RE.test(lines[i]!) &&
        !LIST_RE.test(lines[i]!)
      ) {
        i++;
      }
    } else if (QUOTE_RE.test(line)) {
      i++;
      while (i < lines.length && QUOTE_RE.test(lines[i]!)) i++;
    } else if (LIST_RE.test(line)) {
      i++;
    } else {
      i++;
      while (
        i < lines.length &&
        lines[i]!.trim() !== "" &&
        !FENCE_RE.test(lines[i]!) &&
        !HEADING_RE.test(lines[i]!) &&
        !HR_RE.test(lines[i]!) &&
        !isTableAt(i) &&
        !QUOTE_RE.test(lines[i]!) &&
        !LIST_RE.test(lines[i]!)
      ) {
        i++;
      }
    }

    if (blockIdx === targetBlockIdx) {
      const start = lineOffsets[startLine] ?? 0;
      const endLine = Math.max(startLine, i - 1);
      const end = (lineOffsets[endLine] ?? start) + (lines[endLine]?.length ?? 0);
      return { start, end, lineNum: startLine };
    }
    blockIdx++;
  }
  return null;
}

/* ---- Source-mode line manipulation helpers ---- */

function sourceLineBounds(text: string, selStart: number, selEnd: number): { lineStart: number; lineEnd: number } {
  const lineStart = text.lastIndexOf("\n", Math.max(0, selStart - 1)) + 1;
  const searchFrom = selEnd > selStart && selEnd > 0 && text.charAt(selEnd - 1) === "\n" ? selEnd - 1 : selEnd;
  const nextNl = text.indexOf("\n", searchFrom);
  const lineEnd = nextNl === -1 ? text.length : nextNl;
  return { lineStart, lineEnd };
}

function stripSourceBlockPrefix(line: string): string {
  return line
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s{0,3}>\s?/, "")
    .replace(/^(\s*)(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/, "$1");
}

const SRC_FENCE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const SRC_FENCE_CLOSE_RE = /^\s{0,3}(`+|~+)\s*$/;

function hasLeadingFenceCandidate(text: string, start: number, end: number): boolean {
  let p = start;
  const limit = Math.min(end, start + 4);
  while (p < limit) {
    const c = text.charCodeAt(p);
    if (c === 96 /* ` */ || c === 126 /* ~ */) return true;
    if (c !== 32 && c !== 9 && c !== 11 && c !== 12 && c !== 160) return false;
    p++;
  }
  return false;
}

function buildFenceIntervals(text: string): FenceInterval[] {
  const intervals: FenceInterval[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let intervalStart = 0;
  let lineStart = 0;
  const n = text.length;
  const hasCr = text.indexOf("\r") !== -1;

  while (lineStart <= n) {
    const nl = text.indexOf("\n", lineStart);
    const rawEnd = nl === -1 ? n : nl;
    let lineEnd = rawEnd;
    let nextLineStart = nl === -1 ? n + 1 : nl + 1;
    if (hasCr) {
      for (let k = lineStart; k < rawEnd; k++) {
        if (text.charCodeAt(k) === 13) {
          lineEnd = k;
          nextLineStart = k + 1 < n && text.charCodeAt(k + 1) === 10 ? k + 2 : k + 1;
          break;
        }
      }
    }

    if (hasLeadingFenceCandidate(text, lineStart, lineEnd)) {
      const ln = text.slice(lineStart, lineEnd);
      if (!inFence) {
        const m = SRC_FENCE_OPEN_RE.exec(ln);
        if (m && !(m[1]!.startsWith("`") && (m[2] ?? "").includes("`"))) {
          inFence = true;
          fenceChar = m[1]!.charAt(0);
          fenceLen = m[1]!.length;
          intervalStart = nextLineStart;
        }
      } else {
        const cm = SRC_FENCE_CLOSE_RE.exec(ln);
        if (cm && cm[1]!.charAt(0) === fenceChar && cm[1]!.length >= fenceLen) {
          if (intervalStart <= lineStart) {
            intervals.push({ start: intervalStart, end: lineStart });
          }
          inFence = false;
        }
      }
    }

    if (nextLineStart > n) break;
    lineStart = nextLineStart;
  }

  if (inFence && intervalStart <= n) {
    intervals.push({ start: intervalStart, end: n });
  }
  return intervals;
}

function isLineInFence(intervals: readonly FenceInterval[], lineStart: number): boolean {
  let lo = 0;
  let hi = intervals.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const iv = intervals[mid]!;
    if (lineStart < iv.start) {
      hi = mid - 1;
    } else if (lineStart > iv.end) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

function sourceStateAtCursorWithIntervals(
  text: string,
  pos: number,
  intervals: readonly FenceInterval[]
): {
  block: MdBlockKind;
  listKind: "none" | "ul" | "ol" | "task";
  inCodeBlock: boolean;
} {
  let lineStart = pos > 0 ? text.lastIndexOf("\n", pos - 1) + 1 : 0;
  let nextNl = text.indexOf("\n", pos);
  if (text.indexOf("\r") !== -1 && pos > 0) {
    const cr = text.lastIndexOf("\r", pos - 1);
    if (cr >= lineStart) lineStart = cr + 1;
    const nextCr = text.indexOf("\r", pos);
    if (nextCr !== -1 && (nextNl === -1 || nextCr < nextNl)) nextNl = nextCr;
  }

  if (isLineInFence(intervals, lineStart)) {
    return { block: "p", listKind: "none", inCodeBlock: true };
  }

  const curLine = text.slice(lineStart, nextNl === -1 ? text.length : nextNl);
  const hm = /^\s{0,3}(#{1,6})(?:\s|$)/.exec(curLine);
  if (hm) {
    return {
      block: `h${hm[1]!.length}` as MdBlockKind,
      listKind: "none",
      inCodeBlock: false,
    };
  }
  if (/^\s{0,3}>/.test(curLine)) {
    return { block: "quote", listKind: "none", inCodeBlock: false };
  }
  if (/^\s*[-*+]\s+\[[ xX]\]\s/.test(curLine)) {
    return { block: "p", listKind: "task", inCodeBlock: false };
  }
  if (/^\s*[-*+]\s+/.test(curLine)) {
    return { block: "p", listKind: "ul", inCodeBlock: false };
  }
  if (/^\s*\d+[.)]\s+/.test(curLine)) {
    return { block: "p", listKind: "ol", inCodeBlock: false };
  }
  return { block: "p", listKind: "none", inCodeBlock: false };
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

function formatStateEqual(a: MdFormatState, b: MdFormatState): boolean {
  return (
    a.block === b.block &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strike === b.strike &&
    a.code === b.code &&
    a.link === b.link &&
    a.listKind === b.listKind &&
    a.inCodeBlock === b.inCodeBlock &&
    a.inTable === b.inTable &&
    a.sourceMode === b.sourceMode &&
    a.viewMode === b.viewMode &&
    !!a.largeFile === !!b.largeFile &&
    !!a.readOnlyPreview === !!b.readOnlyPreview
  );
}

function isCaretAtCodeBodyStart(codeBody: HTMLElement, range: Range): boolean {
  if (!range.collapsed || !codeBody.contains(range.startContainer)) return false;
  if (range.startContainer.nodeType === Node.TEXT_NODE) {
    const tn = range.startContainer as Text;
    if (range.startOffset > 0) {
      const s = tn.data;
      for (let i = 0; i < range.startOffset; i++) {
        if (s.charCodeAt(i) !== 0x200b) return false;
      }
    }
    let cur: Node | null = tn;
    while (cur && cur !== codeBody) {
      let prev = cur.previousSibling;
      while (prev) {
        if (hasNonEmptyCodeContent(prev)) return false;
        prev = prev.previousSibling;
      }
      cur = cur.parentNode;
    }
    return true;
  }
  if (range.startContainer === codeBody && range.startOffset === 0) return true;
  const kids = range.startContainer.childNodes;
  for (let i = 0; i < range.startOffset; i++) {
    const ch = kids[i];
    if (ch && hasNonEmptyCodeContent(ch)) return false;
  }
  let cur: Node | null = range.startContainer;
  while (cur && cur !== codeBody) {
    let prev = cur.previousSibling;
    while (prev) {
      if (hasNonEmptyCodeContent(prev)) return false;
      prev = prev.previousSibling;
    }
    cur = cur.parentNode;
  }
  return true;
}

function isCaretAtCodeBodyEnd(codeBody: HTMLElement, range: Range): boolean {
  if (!range.collapsed || !codeBody.contains(range.endContainer)) return false;
  if (range.endContainer.nodeType === Node.TEXT_NODE) {
    const tn = range.endContainer as Text;
    const len = tn.length;
    if (range.endOffset < len) {
      const s = tn.data;
      for (let i = range.endOffset; i < len; i++) {
        if (s.charCodeAt(i) !== 0x200b) return false;
      }
    }
    let cur: Node | null = tn;
    while (cur && cur !== codeBody) {
      let next = cur.nextSibling;
      while (next) {
        if (hasNonEmptyCodeContent(next)) return false;
        next = next.nextSibling;
      }
      cur = cur.parentNode;
    }
    return true;
  }
  const kids = range.endContainer.childNodes;
  for (let i = range.endOffset; i < kids.length; i++) {
    const ch = kids[i];
    if (ch && hasNonEmptyCodeContent(ch)) return false;
  }
  let cur: Node | null = range.endContainer;
  while (cur && cur !== codeBody) {
    let next = cur.nextSibling;
    while (next) {
      if (hasNonEmptyCodeContent(next)) return false;
      next = next.nextSibling;
    }
    cur = cur.parentNode;
  }
  return true;
}

function sourceLinkAtCursor(text: string, selStart: number, selEnd: number): { text: string; url: string } {
  const selected = text.slice(selStart, selEnd);
  if (selected !== "") {
    const m = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(selected.trim());
    if (m) return { text: m[1] ?? "", url: m[2] ?? "" };
    return { text: selected, url: "" };
  }
  const lineStart = text.lastIndexOf("\n", Math.max(0, selStart - 1)) + 1;
  const nl = text.indexOf("\n", selStart);
  const lineEnd = nl === -1 ? text.length : nl;
  const line = text.slice(lineStart, lineEnd);
  const rel = selStart - lineStart;
  const re = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line)) !== null) {
    if (rel >= match.index && rel <= match.index + match[0].length) {
      return { text: match[1] ?? "", url: match[2] ?? "" };
    }
  }
  return { text: "", url: "" };
}

function createTableBodyRow(table: HTMLTableElement, cols?: number): HTMLTableRowElement {
  const headerRow = table.tHead?.rows[0] ?? table.rows[0];
  const colCount = cols ?? headerRow?.cells.length ?? 1;
  const tr = document.createElement("tr");
  for (let c = 0; c < colCount; c++) {
    const td = document.createElement("td");
    const align = headerRow?.cells[c]?.dataset.align;
    if (align) td.dataset.align = align;
    tr.appendChild(td);
  }
  return tr;
}

function indentLinesInText(
  text: string,
  startOff: number,
  endOff: number,
  outdent: boolean
): {
  lineStart: number;
  lineEnd: number;
  updatedChunk: string;
  newStart: number;
  newEnd: number;
} {
  const { lineStart, lineEnd } = sourceLineBounds(text, startOff, endOff);
  const lines = text.slice(lineStart, lineEnd).split("\n");
  let firstDelta = 0;
  let totalDelta = 0;
  const updatedLines = lines.map((ln, idx) => {
    if (!outdent) {
      if (idx === 0) firstDelta = 2;
      totalDelta += 2;
      return `  ${ln}`;
    }
    let rem = 0;
    if (ln.startsWith("  ")) rem = 2;
    else if (ln.startsWith("\t") || ln.startsWith(" ")) rem = 1;
    if (idx === 0) firstDelta = -rem;
    totalDelta -= rem;
    return ln.slice(rem);
  });
  const newStart = Math.max(lineStart, startOff + firstDelta);
  const newEnd = Math.max(newStart, endOff + totalDelta);
  return { lineStart, lineEnd, updatedChunk: updatedLines.join("\n"), newStart, newEnd };
}

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|tiff?|heic|heif)$/i;

function isClipboardImageFile(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_FILE_EXT_RE.test(file.name);
}

function extractClipboardImageFiles(cd: DataTransfer | null): File[] {
  if (!cd) return [];
  const files: File[] = [];
  const seen = new Set<string>();
  const pushUnique = (f: File | null): void => {
    if (!f || !isClipboardImageFile(f)) return;
    const key = `${f.name}\0${f.size}\0${f.type}\0${f.lastModified}`;
    if (seen.has(key)) return;
    seen.add(key);
    files.push(f);
  };
  if (cd.items) {
    for (const item of Array.from(cd.items)) {
      if (item.kind === "file") {
        pushUnique(item.getAsFile());
      }
    }
  }
  if (cd.files) {
    for (const f of Array.from(cd.files)) {
      pushUnique(f);
    }
  }
  return files;
}

export function mountMarkdown(
  container: HTMLElement,
  initialMd: string,
  hooks: MdHooks
): MdHandle {
  const largeMode = isLargeMarkdownText(initialMd);

  const root = document.createElement("div");
  root.className = "md-root";

  const scroll = document.createElement("div");
  scroll.className = "md-scroll";

  const paper = document.createElement("div");
  paper.className = "md-paper";
  if (!largeMode) {
    paper.contentEditable = "true";
    paper.spellcheck = true;
    scroll.appendChild(paper);
  }

  const sourceWrap = document.createElement("div");
  sourceWrap.className = "md-source-wrap hidden";

  const splitDivider = document.createElement("div");
  splitDivider.className = "md-split-divider hidden";
  splitDivider.setAttribute("role", "separator");
  splitDivider.setAttribute("aria-orientation", "vertical");
  splitDivider.setAttribute("aria-label", "调整源码与预览比例");

  let largeBanner: HTMLDivElement | null = null;
  if (largeMode) {
    largeBanner = document.createElement("div");
    largeBanner.className = "md-large-banner";

    const msg = document.createElement("span");
    msg.textContent = "大文档高性能模式 · 预览只读";

    const actions = document.createElement("div");
    actions.className = "md-large-banner-actions";

    const btnSrc = document.createElement("button");
    btnSrc.type = "button";
    btnSrc.className = "md-large-banner-btn";
    btnSrc.textContent = "源码编辑";
    btnSrc.onclick = () => setViewMode("source");

    const btnSplit = document.createElement("button");
    btnSplit.type = "button";
    btnSplit.className = "md-large-banner-btn";
    btnSplit.textContent = "双栏对照";
    btnSplit.onclick = () => setViewMode("split");

    actions.append(btnSrc, btnSplit);
    largeBanner.append(msg, actions);
    root.appendChild(largeBanner);
  }

  root.appendChild(sourceWrap);
  root.appendChild(splitDivider);
  root.appendChild(scroll);
  container.appendChild(root);

  let viewMode: MdViewMode = "preview";
  let sourceMode = false;
  let activeSplitSide: "source" | "preview" = "source";
  let composing = false;
  let destroyed = false;
  let currentDocPath = hooks.docPath ?? "";
  const resolveImgSrc = (raw: string): string => mdImagePreviewUrl(raw, currentDocPath);

  let sourceEditor: MdSourceEditor | null = null;
  let virtualPreview: MdVirtualPreview | null = null;
  let paperCache: PaperBlockCache | null = null;
  let mdHistory: MdHistory | null = null;

  let largeSourceText = largeMode ? initialMd : "";
  let largeRawBlocks: RawMdBlock[] = [];

  let lastRange: Range | null = null;
  let lastBlock: HTMLElement | null = null;

  let marks: HTMLElement[] = [];
  let activeMarkIdx = -1;
  let lastQuery = "";
  let lastMatchCase = false;

  let flashTimer = 0;
  let flashEl: HTMLElement | null = null;
  let debounceSnapshotTimer = 0;
  let sourceStatsTimer = 0;
  let wysiwygStatsTimer = 0;
  let pendingWysiwygOutline = false;
  let langSnapshotTimer = 0;
  let splitPreviewSyncTimer = 0;
  let splitSourceSyncTimer = 0;
  let ignoreScrollSide: "source" | "preview" | "both" | null = null;
  let ignoreScrollTimer = 0;
  let scrollSyncRafId = 0;
  let pendingScrollSyncFrom: "source" | "preview" | null = null;
  let draggingDivider = false;
  let dividerPointerId = -1;
  let dividerRafId = 0;
  let pendingDividerClientX = 0;
  let selectionRafId = 0;
  let dirtySinceSnapshot = false;
  let lastEmittedFormatState: MdFormatState | null = null;
  let lastEmittedOutline: OutlineItem[] | null = null;
  let cachedFenceDocRef: unknown = null;
  let cachedFenceIntervals: FenceInterval[] = [];
  let suppressEnterBeforeInput = false;
  let suppressEnterTimer = 0;
  const copyTimers = new Set<number>();

  function isUsingSource(): boolean {
    return viewMode === "source" || (viewMode === "split" && activeSplitSide === "source");
  }

  function isLargeFile(): boolean {
    return largeMode;
  }

  function guardWritablePreview(): boolean {
    if (!largeMode || isUsingSource()) return true;
    hooks.onNotify?.("大文档预览为只读，请切换到源码或双栏模式编辑", "info");
    return false;
  }

  function updateLargeBannerVisibility(): void {
    if (!largeBanner) return;
    largeBanner.classList.toggle("hidden", viewMode !== "preview");
  }

  function clearSuppressEnterBeforeInput(): void {
    suppressEnterBeforeInput = false;
    if (suppressEnterTimer) {
      clearTimeout(suppressEnterTimer);
      suppressEnterTimer = 0;
    }
  }

  function armSuppressEnterBeforeInput(): void {
    clearSuppressEnterBeforeInput();
    suppressEnterBeforeInput = true;
    suppressEnterTimer = window.setTimeout(() => {
      suppressEnterBeforeInput = false;
      suppressEnterTimer = 0;
    }, 150);
  }

  function ensureSourceEditor(seedText: string): MdSourceEditor {
    if (sourceEditor) return sourceEditor;
    sourceEditor = createMdSourceEditor(sourceWrap, {
      initialText: seedText,
      useNativeHistory: largeMode,
      onInput: onSourceInput,
      onSelectionChange: onSourceSelectionChange,
      onFocus: onSourceFocusIn,
      onScroll: onSourcePaneScroll,
      onPasteImageFiles: (files) => hooks.onPasteImageFiles?.(files),
      onKeyDown: onSourceEditorKeyDown,
      onOpenLink: (href, opts) => hooks.onOpenLink?.(href, opts),
    });
    if (largeMode) {
      largeSourceText = "";
    }
    return sourceEditor;
  }

  function getSourceText(): string {
    if (sourceEditor) return sourceEditor.getText();
    if (largeMode) return largeSourceText;
    return mdHistory?.getCurrentMd() ?? "";
  }

  function renderBlocksToPaper(blocks: MdBlock[]): void {
    if (largeMode) return;
    const frag = document.createDocumentFragment();
    if (blocks.length === 0) {
      frag.appendChild(document.createElement("p"));
    } else {
      for (const b of blocks) {
        frag.appendChild(renderBlock(b, resolveImgSrc));
      }
    }
    paper.replaceChildren(frag);
    paperCache?.clear();
    renumberOrderedLists(paper);
    scheduleCodeHighlight();
    scheduleMermaidRender(undefined, { immediate: true });
    syncPaperSelectionHighlight();
  }

  let initialStatsMd = "";
  if (largeMode) {
    largeRawBlocks = splitRawMarkdownBlocks(initialMd);
    virtualPreview = createMdVirtualPreview({
      scrollEl: scroll,
      initialMd,
      initialRawBlocks: largeRawBlocks,
      resolveImg: resolveImgSrc,
      onCopyCode: (code) => hooks.onCopyCode?.(code),
      onFlash: triggerFlash,
      onOpenLink: (href, opts) => hooks.onOpenLink?.(href, opts),
    });
    initialStatsMd = initialMd;
  } else {
    paperCache = createPaperBlockCache(paper, collectBlock);
    const initialBlocks = parseMarkdown(initialMd);
    renderBlocksToPaper(initialBlocks);
    registerCodeHighlightRoot(paper);
    registerMermaidRoot(paper);
    const initialSerialized = paperCache.collectMarkdown();
    mdHistory = new MdHistory(initialSerialized, {
      source: false,
      caret: { blockIdx: 0, charOff: 0 },
    });
    initialStatsMd = initialSerialized;
  }

  /* ---- DOM query helpers ---- */

  function isSelectionInPaper(): boolean {
    if (largeMode) return false;
    const sel = document.getSelection();
    return !!(sel && sel.rangeCount > 0 && sel.anchorNode && paper.contains(sel.anchorNode));
  }

  function blockOf(node: Node | null, offset?: number): HTMLElement | null {
    if (!node || !paper.contains(node)) return null;
    if (node === paper) {
      const count = paper.children.length;
      if (count === 0) return null;
      const idx = offset !== undefined ? Math.min(Math.max(0, offset), count - 1) : 0;
      const child = paper.children[idx];
      return child instanceof HTMLElement ? child : null;
    }
    let cur: Node | null = node;
    while (cur && cur.parentNode !== paper) {
      cur = cur.parentNode;
    }
    return cur instanceof HTMLElement ? cur : null;
  }

  function closestCodeBlock(node: Node | null): HTMLElement | null {
    if (!node || !paper.contains(node)) return null;
    const elem = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const cb = elem?.closest(".md-code-block");
    return cb && paper.contains(cb) ? (cb as HTMLElement) : null;
  }

  function closestCodeBody(node: Node | null): HTMLElement | null {
    if (!node || !paper.contains(node)) return null;
    const elem = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const body = elem?.closest(".md-code-body");
    return body && paper.contains(body) ? (body as HTMLElement) : null;
  }

  function cellOf(node: Node | null): HTMLTableCellElement | null {
    if (!node || !paper.contains(node)) return null;
    const elem = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const cell = elem?.closest("td, th");
    return cell && paper.contains(cell) ? (cell as HTMLTableCellElement) : null;
  }

  function scopeOf(node: Node): HTMLElement {
    return cellOf(node) ?? closestCodeBody(node) ?? blockOf(node) ?? paper;
  }

  function activeNode(): Node | null {
    if (isSelectionInPaper()) {
      return document.getSelection()!.anchorNode;
    }
    if (lastRange && paper.contains(lastRange.startContainer)) {
      return lastRange.startContainer;
    }
    if (lastBlock && paper.contains(lastBlock)) return lastBlock;
    return null;
  }

  function activeBlock(): HTMLElement | null {
    if (isSelectionInPaper()) {
      const r = document.getSelection()!.getRangeAt(0);
      return blockOf(r.startContainer, r.startOffset);
    }
    if (lastRange && paper.contains(lastRange.startContainer)) {
      return blockOf(lastRange.startContainer, lastRange.startOffset);
    }
    if (lastBlock && paper.contains(lastBlock)) return lastBlock;
    return null;
  }

  function syncTrackedSelection(): void {
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !paper.contains(sel.anchorNode)) {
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

  function focusEditableTarget(node: Node): void {
    const cbBody = closestCodeBody(node);
    if (cbBody) {
      const cb = cbBody.closest(".md-code-block");
      if (cb) revealMermaidSource(cb);
      cbBody.focus({ preventScroll: true });
    } else {
      paper.focus({ preventScroll: true });
    }
  }

  function restoreSelection(): boolean {
    if (isSelectionInPaper()) {
      syncTrackedSelection();
      return true;
    }
    const sel = document.getSelection();
    if (!sel) return false;
    if (
      lastRange &&
      paper.contains(lastRange.startContainer) &&
      paper.contains(lastRange.endContainer)
    ) {
      focusEditableTarget(lastRange.startContainer);
      sel.removeAllRanges();
      sel.addRange(lastRange);
      lastBlock = blockOf(lastRange.startContainer, lastRange.startOffset);
      return true;
    }
    if (lastBlock && paper.contains(lastBlock)) {
      const target = isCodeBlock(lastBlock)
        ? (lastBlock.querySelector(".md-code-body") as HTMLElement | null) ?? lastBlock
        : lastBlock;
      focusEditableTarget(target);
      placeCaret(target, true);
      return true;
    }
    const first = paper.firstElementChild;
    if (first instanceof HTMLElement) {
      const target = isCodeBlock(first)
        ? (first.querySelector(".md-code-body") as HTMLElement | null) ?? first
        : first;
      focusEditableTarget(target);
      placeCaret(target, false);
      return true;
    }
    return false;
  }

  function focusAndRestore(): void {
    if (isUsingSource()) {
      ensureSourceEditor(getSourceText()).focus();
      return;
    }
    if (largeMode) {
      virtualPreview?.focus();
      return;
    }
    const saved = isSelectionInPaper()
      ? document.getSelection()!.getRangeAt(0).cloneRange()
      : lastRange &&
          paper.contains(lastRange.startContainer) &&
          paper.contains(lastRange.endContainer)
        ? lastRange.cloneRange()
        : null;
    if (saved) {
      focusEditableTarget(saved.startContainer);
      const sel = document.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(saved);
        lastRange = saved.cloneRange();
        lastBlock = blockOf(saved.startContainer, saved.startOffset);
        return;
      }
    }
    paper.focus({ preventScroll: true });
    restoreSelection();
  }

  function selectedBlocks(): HTMLElement[] {
    const r = isSelectionInPaper()
      ? document.getSelection()!.getRangeAt(0)
      : lastRange &&
          paper.contains(lastRange.startContainer) &&
          paper.contains(lastRange.endContainer)
        ? lastRange
        : null;
    if (!r || r.collapsed) {
      const b = activeBlock();
      return b ? [b] : [];
    }
    const children = Array.from(paper.children).filter(
      (c): c is HTMLElement => c instanceof HTMLElement
    );
    if (children.length === 0) return [];
    const startBlk = blockOf(r.startContainer, r.startOffset);
    const endBlk =
      r.endContainer === paper
        ? children[Math.min(Math.max(0, r.endOffset - 1), children.length - 1)] ?? null
        : blockOf(r.endContainer, r.endOffset);
    if (!startBlk || !endBlk) {
      const b = activeBlock();
      return b ? [b] : [];
    }
    let si = children.indexOf(startBlk);
    let ei = children.indexOf(endBlk);
    if (si < 0 || ei < 0) return [];
    if (si > ei) [si, ei] = [ei, si];
    if (ei > si && r.endContainer !== paper) {
      const probe = document.createRange();
      probe.setStart(children[ei]!, 0);
      probe.setEnd(r.endContainer, r.endOffset);
      if (probe.toString() === "" && !probe.cloneContents().querySelector("br, table, img")) {
        ei--;
      }
    }
    return children.slice(si, ei + 1);
  }

  /* ---- Caret / offset preservation ---- */

  function rangeBeforeText(rootNode: Node, node: Node, offset: number): string {
    const tmp = document.createRange();
    tmp.setStart(rootNode, 0);
    const maxOff =
      node.nodeType === Node.TEXT_NODE ? (node as Text).length : node.childNodes.length;
    tmp.setEnd(node, Math.min(Math.max(0, offset), maxOff));
    return tmp.toString();
  }

  function charOffsetIn(rootNode: Node, node: Node, offset: number): number {
    return rangeBeforeText(rootNode, node, offset).length;
  }

  function resolveCharOffset(rootNode: Node, charOff: number): { node: Node; offset: number } {
    const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
    let rem = Math.max(0, charOff);
    let lastText: Text | null = null;
    let cur = walker.nextNode();
    while (cur) {
      const tn = cur as Text;
      if (!tn.parentElement?.closest(".md-code-head, .md-mermaid-stage")) {
        lastText = tn;
        if (rem <= tn.length) {
          return { node: tn, offset: rem };
        }
        rem -= tn.length;
      }
      cur = walker.nextNode();
    }
    if (lastText) return { node: lastText, offset: lastText.length };
    if (rootNode instanceof HTMLElement && isCodeBlock(rootNode)) {
      const body = rootNode.querySelector(".md-code-body");
      if (body) return { node: body, offset: 0 };
    }
    return { node: rootNode, offset: 0 };
  }

  function saveEndpoint(node: Node, offset: number): SavedEndpoint {
    const count = paper.children.length;
    if (count === 0) return { blockIdx: 0, charOff: 0 };
    if (node === paper) {
      if (offset >= paper.childNodes.length) {
        return { blockIdx: count - 1, charOff: Number.MAX_SAFE_INTEGER };
      }
      return { blockIdx: Math.min(Math.max(0, offset), count - 1), charOff: 0 };
    }
    const blk = blockOf(node, offset);
    if (!blk) return { blockIdx: 0, charOff: 0 };
    const blockIdx = Math.max(0, Array.prototype.indexOf.call(paper.children, blk));
    return { blockIdx, charOff: charOffsetIn(blk, node, offset) };
  }

  function resolveEndpoint(ep: SavedEndpoint): { node: Node; offset: number } {
    const count = paper.children.length;
    if (count === 0) return { node: paper, offset: 0 };
    const blk = paper.children[Math.min(Math.max(0, ep.blockIdx), count - 1)];
    if (!blk) return { node: paper, offset: 0 };
    return resolveCharOffset(blk, ep.charOff);
  }

  function currentPaperCaret(): SavedEndpoint | undefined {
    const r = isSelectionInPaper()
      ? document.getSelection()!.getRangeAt(0)
      : lastRange && paper.contains(lastRange.startContainer)
        ? lastRange
        : null;
    return r ? saveEndpoint(r.startContainer, r.startOffset) : undefined;
  }

  function withPreservedCaret(fn: () => void): void {
    const inPaper = isSelectionInPaper();
    const srcRange = inPaper
      ? document.getSelection()!.getRangeAt(0)
      : lastRange &&
          paper.contains(lastRange.startContainer) &&
          paper.contains(lastRange.endContainer)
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
      if (inPaper) {
        const sel = document.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(r);
        }
      }
    }
  }

  /* ---- Incremental Patch Undo / Redo ---- */

  function captureCaretState(): MdCaretState {
    if (isUsingSource()) {
      return {
        source: true,
        sourceSel: sourceEditor ? sourceEditor.getSelectionRange() : [0, 0],
      };
    }
    return {
      source: false,
      caret: currentPaperCaret(),
    };
  }

  function updateCurrentCaretInHistory(): void {
    if (largeMode || !mdHistory) return;
    mdHistory.updateCurrentCaret(captureCaretState());
  }

  function clearSnapshotTimers(): void {
    if (debounceSnapshotTimer) {
      clearTimeout(debounceSnapshotTimer);
      debounceSnapshotTimer = 0;
    }
    if (langSnapshotTimer) {
      clearTimeout(langSnapshotTimer);
      langSnapshotTimer = 0;
    }
  }

  function clearSplitPreviewTimer(): void {
    if (splitPreviewSyncTimer) {
      clearTimeout(splitPreviewSyncTimer);
      splitPreviewSyncTimer = 0;
    }
  }

  function clearSplitSourceTimer(): void {
    if (splitSourceSyncTimer) {
      clearTimeout(splitSourceSyncTimer);
      splitSourceSyncTimer = 0;
    }
  }

  function clearSplitSyncTimers(): void {
    clearSplitPreviewTimer();
    clearSplitSourceTimer();
  }

  function clearIgnoreScrollTimer(): void {
    if (ignoreScrollTimer) {
      clearTimeout(ignoreScrollTimer);
      ignoreScrollTimer = 0;
    }
  }

  function clearScrollSyncState(): void {
    if (scrollSyncRafId) {
      cancelAnimationFrame(scrollSyncRafId);
      scrollSyncRafId = 0;
    }
    clearIgnoreScrollTimer();
    ignoreScrollSide = null;
    pendingScrollSyncFrom = null;
  }

  function clearStatsTimers(): void {
    if (wysiwygStatsTimer) {
      clearTimeout(wysiwygStatsTimer);
      wysiwygStatsTimer = 0;
    }
    pendingWysiwygOutline = false;
    if (sourceStatsTimer) {
      clearTimeout(sourceStatsTimer);
      sourceStatsTimer = 0;
    }
  }

  function clearSelectionRaf(): void {
    if (selectionRafId) {
      cancelAnimationFrame(selectionRafId);
      selectionRafId = 0;
    }
  }

  function commitSnapshot(force = false): string {
    clearSnapshotTimers();
    if (largeMode || !mdHistory) {
      return getSourceText();
    }
    if (!force && !dirtySinceSnapshot) {
      updateCurrentCaretInHistory();
      return mdHistory.getCurrentMd();
    }
    dirtySinceSnapshot = false;
    const caret = captureCaretState();
    const md = isUsingSource()
      ? (sourceEditor ? sourceEditor.getText() : mdHistory.getCurrentMd())
      : (paperCache ? paperCache.collectMarkdown() : serializeMarkdown(collectBlocksFromPaper(paper)));
    mdHistory.commit(md, caret);
    return mdHistory.getCurrentMd();
  }

  function scheduleSnapshotCommit(): void {
    if (largeMode) return;
    if (debounceSnapshotTimer) clearTimeout(debounceSnapshotTimer);
    debounceSnapshotTimer = window.setTimeout(() => {
      debounceSnapshotTimer = 0;
      if (!destroyed) commitSnapshot(false);
    }, DEBOUNCE_INPUT_MS);
  }

  function flushPendingSnapshot(): void {
    if (largeMode) return;
    if (dirtySinceSnapshot || debounceSnapshotTimer || langSnapshotTimer) {
      commitSnapshot(false);
    } else {
      updateCurrentCaretInHistory();
    }
  }

  function applyHistoryResult(
    res: { md: string; caret: MdCaretState; diff: { start: number; removed: string; inserted: string } },
    dir: "undo" | "redo"
  ): void {
    clearSnapshotTimers();
    clearStatsTimers();
    clearSplitSyncTimers();
    dirtySinceSnapshot = false;

    if (isUsingSource()) {
      const ed = ensureSourceEditor(res.md);
      const from = res.diff.start;
      const to =
        dir === "undo"
          ? from + res.diff.inserted.length
          : from + res.diff.removed.length;
      const insert = dir === "undo" ? res.diff.removed : res.diff.inserted;
      const sel = res.caret.sourceSel ?? [res.md.length, res.md.length];
      ed.applyDiff(from, to, insert, sel, { silent: true });
      ed.focus();
      if (viewMode === "split") {
        marks = [];
        activeMarkIdx = -1;
        lastRange = null;
        lastBlock = null;
        renderBlocksToPaper(parseMarkdown(res.md));
      }
    } else {
      marks = [];
      activeMarkIdx = -1;
      const blocks = parseMarkdown(res.md);
      renderBlocksToPaper(blocks);
      const targetEp = res.caret.caret ?? { blockIdx: 0, charOff: 0 };
      const pos = resolveEndpoint(targetEp);
      focusEditableTarget(pos.node);
      const sel = document.getSelection();
      if (sel) {
        const r = document.createRange();
        r.setStart(pos.node, pos.offset);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
        syncTrackedSelection();
      }
      if (viewMode === "split" && sourceEditor) {
        const prevTop = sourceEditor.getScrollTop();
        sourceEditor.setText(res.md, { silent: true });
        sourceEditor.setScrollTop(prevTop);
      }
    }
    emitAllChangeHooks(res.md);
  }

  function undo(): void {
    if (largeMode) {
      if (isUsingSource() && sourceEditor) {
        sourceEditor.undo();
      }
      return;
    }
    flushPendingSnapshot();
    if (!mdHistory) return;
    const res = mdHistory.undo();
    if (res) applyHistoryResult(res, "undo");
  }

  function redo(): void {
    if (largeMode) {
      if (isUsingSource() && sourceEditor) {
        sourceEditor.redo();
      }
      return;
    }
    clearSnapshotTimers();
    dirtySinceSnapshot = false;
    if (!mdHistory) return;
    const res = mdHistory.redo();
    if (res) applyHistoryResult(res, "redo");
  }

  /* ---- Format state & emitters ---- */

  function collect(): string {
    if (largeMode) {
      return getSourceText();
    }
    if (
      viewMode === "source" ||
      (viewMode === "split" && (activeSplitSide === "source" || splitPreviewSyncTimer !== 0))
    ) {
      return sourceEditor ? sourceEditor.getText() : (mdHistory?.getCurrentMd() ?? "");
    }
    return paperCache
      ? paperCache.collectMarkdown()
      : serializeMarkdown(collectBlocksFromPaper(paper));
  }

  function sourceStateAtCursor(text: string, pos: number, docRef?: unknown): {
    block: MdBlockKind;
    listKind: "none" | "ul" | "ol" | "task";
    inCodeBlock: boolean;
  } {
    if (docRef !== undefined) {
      if (cachedFenceDocRef !== docRef) {
        cachedFenceDocRef = docRef;
        cachedFenceIntervals = buildFenceIntervals(text);
      }
    } else if (cachedFenceDocRef !== text) {
      cachedFenceDocRef = text;
      cachedFenceIntervals = buildFenceIntervals(text);
    }
    return sourceStateAtCursorWithIntervals(text, pos, cachedFenceIntervals);
  }

  function computeFormatState(): MdFormatState {
    if (isUsingSource()) {
      const ed = sourceEditor;
      const text = ed ? ed.getText() : getSourceText();
      const pos = ed ? ed.getSelectionRange()[0] : 0;
      const st = sourceStateAtCursor(text, pos, ed?.getDocRef());
      return {
        block: st.block,
        bold: false,
        italic: false,
        strike: false,
        code: false,
        link: false,
        listKind: st.listKind,
        inCodeBlock: st.inCodeBlock,
        inTable: false,
        sourceMode: viewMode === "source",
        viewMode,
        largeFile: largeMode,
        readOnlyPreview: false,
      };
    }

    if (largeMode) {
      return {
        block: "p",
        bold: false,
        italic: false,
        strike: false,
        code: false,
        link: false,
        listKind: "none",
        inCodeBlock: false,
        inTable: false,
        sourceMode: false,
        viewMode,
        largeFile: true,
        readOnlyPreview: true,
      };
    }

    const node = activeNode();
    const blk = activeBlock();
    const inCode = !!closestCodeBlock(node);
    const inTable = !!cellOf(node);
    const listKind = listKindOfBlock(blk);

    let block: MdBlockKind = "p";
    if (!inCode && !inTable && blk && !isHrBlock(blk)) {
      const hm = HEADING_TAG_RE.exec(blk.tagName);
      if (hm) block = `h${hm[1]}` as MdBlockKind;
      else if (blk.classList.contains("md-quote")) block = "quote";
    }

    let bold = false;
    let italic = false;
    let strike = false;
    let code = false;
    let link = false;

    if (!inCode) {
      const r = isSelectionInPaper()
        ? document.getSelection()!.getRangeAt(0)
        : lastRange && paper.contains(lastRange.startContainer)
          ? lastRange
          : null;
      let inspect: Node | null = r ? r.startContainer : node;
      if (r && !r.collapsed) {
        const firstTn = findFirstSelectedTextNode(r);
        if (firstTn) inspect = firstTn;
      }
      const stopRoot = blk ? scopeOf(inspect ?? blk) : paper;
      let cur: HTMLElement | null =
        inspect?.nodeType === Node.ELEMENT_NODE
          ? (inspect as HTMLElement)
          : inspect?.parentElement ?? null;
      while (cur && cur !== paper) {
        const tag = cur.tagName;
        if (tag === "STRONG" || tag === "B") bold = true;
        else if (tag === "EM" || tag === "I") italic = true;
        else if (tag === "DEL" || tag === "S" || tag === "STRIKE") strike = true;
        else if (tag === "CODE") code = true;
        else if (tag === "A") link = true;
        if (cur === stopRoot) break;
        cur = cur.parentElement;
      }
    }

    return {
      block,
      bold,
      italic,
      strike,
      code,
      link,
      listKind,
      inCodeBlock: inCode,
      inTable,
      sourceMode: false,
      viewMode,
      largeFile: false,
      readOnlyPreview: false,
    };
  }

  function emitStats(precollectedMd?: string): void {
    if (destroyed) return;
    if (largeMode) {
      const md = precollectedMd !== undefined ? precollectedMd : getSourceText();
      hooks.onStats({ ...computeMdStats(md, sourceMode, viewMode), largeFile: true });
      return;
    }
    if (!isUsingSource() && precollectedMd === undefined && paperCache) {
      hooks.onStats(paperCache.computeStats(sourceMode, viewMode));
      return;
    }
    const md = precollectedMd !== undefined ? precollectedMd : collect();
    hooks.onStats(computeMdStats(md, sourceMode, viewMode));
  }

  function emitOutline(precollectedBlocks?: MdBlock[]): void {
    if (destroyed) return;
    let items: OutlineItem[];
    if (largeMode) {
      items = extractOutlineFromRawBlocks(getSourceText(), largeRawBlocks);
    } else if (viewMode === "source") {
      items = precollectedBlocks
        ? extractOutlineFromBlocks(precollectedBlocks)
        : extractOutlineFast(getSourceText());
    } else {
      items = extractOutlineFromPaper(paper);
    }
    if (lastEmittedOutline && outlineEqual(lastEmittedOutline, items)) {
      return;
    }
    lastEmittedOutline = items;
    hooks.onOutlineChange(items);
  }

  function emitSelectionState(): void {
    clearSelectionRaf();
    if (destroyed) return;
    const next = computeFormatState();
    if (lastEmittedFormatState && formatStateEqual(lastEmittedFormatState, next)) {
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

  function emitAllChangeHooks(precollectedMd?: string): void {
    clearStatsTimers();
    hooks.onMutate();
    emitStats(precollectedMd);
    emitOutline();
    emitSelectionState();
  }

  function scheduleWysiwygStatsAndOutline(skipOutline = false): void {
    if (largeMode) return;
    if (!skipOutline) pendingWysiwygOutline = true;
    if (wysiwygStatsTimer) clearTimeout(wysiwygStatsTimer);
    wysiwygStatsTimer = window.setTimeout(() => {
      wysiwygStatsTimer = 0;
      const shouldOutline = pendingWysiwygOutline;
      pendingWysiwygOutline = false;
      if (destroyed || isUsingSource()) return;
      emitStats();
      if (shouldOutline) emitOutline();
    }, DEBOUNCE_WYSIWYG_STATS_MS);
  }

  function scheduleSourceStatsAndOutline(): void {
    if (sourceStatsTimer) clearTimeout(sourceStatsTimer);
    const delay = largeMode ? DEBOUNCE_LARGE_SOURCE_STATS_MS : DEBOUNCE_SOURCE_STATS_MS;
    sourceStatsTimer = window.setTimeout(() => {
      sourceStatsTimer = 0;
      if (destroyed || viewMode !== "source") return;
      const text = getSourceText();
      if (largeMode) {
        largeRawBlocks = splitRawMarkdownBlocks(text);
      }
      emitStats(text);
      emitOutline();
    }, delay);
  }

  /* ---- DOM normalization ---- */

  function needsNormalize(): boolean {
    let node = paper.firstChild;
    if (!node) return true;
    while (node) {
      if (node.nodeType !== Node.ELEMENT_NODE) return true;
      const el = node as Element;
      if (!PAPER_BLOCK_TAGS.has(el.tagName) && !isCodeBlock(el) && !isHrBlock(el)) {
        return true;
      }
      node = node.nextSibling;
    }
    return false;
  }

  function remapEndpointBeforeUnwrap(
    node: Node | null,
    offset: number,
    el: HTMLElement
  ): { node: Node | null; offset: number; changed: boolean } {
    if (!node) return { node, offset, changed: false };
    const parent = el.parentNode;
    if (!parent) return { node, offset, changed: false };
    const elIdx = Math.max(0, Array.prototype.indexOf.call(parent.childNodes, el));
    const childCount = el.childNodes.length;

    if (node === el) {
      if (childCount === 0) {
        if (el.previousSibling && el.previousSibling.nodeType === Node.TEXT_NODE) {
          const prevText = el.previousSibling as Text;
          return { node: prevText, offset: prevText.length, changed: true };
        }
        return { node: parent, offset: elIdx, changed: true };
      }
      const clamped = Math.max(0, Math.min(offset, childCount));
      if (clamped < childCount) {
        const child = el.childNodes[clamped];
        if (child && child.nodeType === Node.TEXT_NODE) {
          return { node: child, offset: 0, changed: true };
        }
      } else {
        const lastChild = el.childNodes[childCount - 1];
        if (lastChild && lastChild.nodeType === Node.TEXT_NODE) {
          return { node: lastChild, offset: (lastChild as Text).length, changed: true };
        }
      }
      return { node: parent, offset: elIdx + clamped, changed: true };
    }

    if (node === parent && offset > elIdx) {
      return {
        node,
        offset: Math.max(elIdx, offset + childCount - 1),
        changed: true,
      };
    }

    return { node, offset, changed: false };
  }

  function stripStrayFormattingInPaper(scope: HTMLElement = paper): void {
    const strayEls = scope.querySelectorAll("span, font");
    if (strayEls.length > 0) {
      const sel = isSelectionInPaper() ? document.getSelection() : null;
      const activeSel = sel && sel.rangeCount > 0 && sel.anchorNode && sel.focusNode ? sel : null;
      let anchorNode: Node | null = activeSel ? activeSel.anchorNode : null;
      let anchorOffset = activeSel ? activeSel.anchorOffset : 0;
      let focusNode: Node | null = activeSel ? activeSel.focusNode : null;
      let focusOffset = activeSel ? activeSel.focusOffset : 0;
      let unwrappedAny = false;
      let touchedSel = false;

      for (let i = 0; i < strayEls.length; i++) {
        const node = strayEls[i];
        if (!(node instanceof HTMLElement) || node.closest(".md-code-block")) continue;
        if (activeSel) {
          if (anchorNode && node.contains(anchorNode)) touchedSel = true;
          if (focusNode && node.contains(focusNode)) touchedSel = true;
          const aRes = remapEndpointBeforeUnwrap(anchorNode, anchorOffset, node);
          if (aRes.changed) {
            anchorNode = aRes.node;
            anchorOffset = aRes.offset;
            touchedSel = true;
          }
          const fRes = remapEndpointBeforeUnwrap(focusNode, focusOffset, node);
          if (fRes.changed) {
            focusNode = fRes.node;
            focusOffset = fRes.offset;
            touchedSel = true;
          }
        }
        unwrapElement(node);
        unwrappedAny = true;
      }

      if (
        unwrappedAny &&
        touchedSel &&
        activeSel &&
        anchorNode &&
        focusNode &&
        paper.contains(anchorNode) &&
        paper.contains(focusNode)
      ) {
        try {
          activeSel.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
          syncTrackedSelection();
        } catch {
          // Ignore invalid selection restoration.
        }
      }
    }

    if (scope !== paper && scope.hasAttribute("style") && !scope.closest(".md-code-block")) {
      scope.removeAttribute("style");
    }
    const styledEls = scope.querySelectorAll("[style]");
    for (let i = 0; i < styledEls.length; i++) {
      const el = styledEls[i];
      if (el && !el.closest(".md-code-block")) {
        el.removeAttribute("style");
      }
    }
  }

  function normalizeDom(fullClean = true, prevBlk: HTMLElement | null = null): void {
    if (!needsNormalize()) {
      if (fullClean) {
        stripStrayFormattingInPaper(paper);
        renumberOrderedLists(paper);
      } else {
        const blk = activeBlock();
        stripStrayFormattingInPaper(blk ?? paper);
        if (!blk || isListItem(blk) || (prevBlk !== null && prevBlk !== blk)) {
          renumberOrderedLists(paper);
        }
      }
      return;
    }

    stripStrayFormattingInPaper(paper);

    const inPaper = isSelectionInPaper();
    const sel = inPaper ? document.getSelection()! : null;
    const anchorNode = sel?.anchorNode ?? null;
    const anchorOffset = sel?.anchorOffset ?? 0;
    const focusNode = sel?.focusNode ?? null;
    const focusOffset = sel?.focusOffset ?? 0;
    const remap = new Map<Node, Node>();

    // Unwrap arbitrary <div> wrappers that hold block children (e.g. browser paste).
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const child of Array.from(paper.childNodes)) {
        if (
          child.nodeType === Node.ELEMENT_NODE &&
          (child as Element).tagName === "DIV" &&
          !isCodeBlock(child as Element) &&
          !isHrBlock(child as Element) &&
          (child as Element).querySelector("p, div, h1, h2, h3, h4, h5, h6, table, ul, ol, hr, blockquote")
        ) {
          const frag = document.createDocumentFragment();
          while (child.firstChild) frag.appendChild(child.firstChild);
          child.replaceWith(frag);
          expanded = true;
        }
      }
    }

    let pendingP: HTMLParagraphElement | null = null;
    for (const node of Array.from(paper.childNodes)) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const elem = node as HTMLElement;
        const tag = elem.tagName;
        if (PAPER_BLOCK_TAGS.has(tag) || isCodeBlock(elem) || isHrBlock(elem)) {
          if (tag === "HR") {
            pendingP = null;
            const hr = createHrElement();
            remap.set(elem, hr);
            elem.replaceWith(hr);
            continue;
          }
          pendingP = null;
          continue;
        }
        if (tag === "DIV") {
          pendingP = null;
          const p = document.createElement("p");
          while (elem.firstChild) p.appendChild(elem.firstChild);
          remap.set(elem, p);
          elem.replaceWith(p);
          continue;
        }
        if (tag === "BLOCKQUOTE") {
          pendingP = null;
          const p = document.createElement("p");
          p.className = "md-quote";
          while (elem.firstChild) p.appendChild(elem.firstChild);
          remap.set(elem, p);
          elem.replaceWith(p);
          continue;
        }
        if (tag === "UL" || tag === "OL") {
          pendingP = null;
          const cls = tag === "OL" ? "md-ol" : "md-ul";
          const items = Array.from(elem.querySelectorAll(":scope > li"));
          const frag = document.createDocumentFragment();
          if (items.length === 0) {
            const p = document.createElement("p");
            p.className = `md-li ${cls}`;
            p.dataset.level = "0";
            while (elem.firstChild) p.appendChild(elem.firstChild);
            remap.set(elem, p);
            frag.appendChild(p);
          } else {
            for (const li of items) {
              const p = document.createElement("p");
              p.className = `md-li ${cls}`;
              p.dataset.level = "0";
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
        paper.children.length > 0
      ) {
        node.remove();
        continue;
      }

      if (!pendingP) {
        pendingP = document.createElement("p");
        paper.insertBefore(pendingP, node);
      }
      pendingP.appendChild(node);
    }

    if (paper.children.length === 0) {
      const p = document.createElement("p");
      paper.appendChild(p);
      if (inPaper) placeCaret(p, false);
      return;
    }

    renumberOrderedLists(paper);

    if (inPaper && sel && anchorNode && focusNode) {
      const aNode = remap.get(anchorNode) ?? anchorNode;
      const fNode = remap.get(focusNode) ?? focusNode;
      if (aNode !== paper && fNode !== paper && paper.contains(aNode) && paper.contains(fNode)) {
        try {
          sel.setBaseAndExtent(aNode, anchorOffset, fNode, focusOffset);
          syncTrackedSelection();
          return;
        } catch {
          // Fall back below.
        }
      }
      const fallback =
        (aNode === paper ? blockOf(paper, anchorOffset) : blockOf(aNode, anchorOffset)) ??
        (paper.firstElementChild as HTMLElement | null);
      if (fallback) placeCaret(fallback, false);
    }
  }

  /* ---- Inline selection slices & formatting ---- */

  function isSelectablePaperText(tn: Text): boolean {
    return (
      tn.length > 0 &&
      tn.nodeValue !== "\u200B" &&
      !tn.parentElement?.closest("mark.md-find, .md-code-block")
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

  function sliceBoundsForTextNode(tn: Text, range: Range): { startOff: number; endOff: number; pastEnd: boolean } {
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
      if (endOff > range.startOffset && isSelectablePaperText(tn)) {
        return tn;
      }
    }
    const common = range.commonAncestorContainer;
    if (common.nodeType === Node.TEXT_NODE || !paper.contains(common)) {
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
      if (endOff > startOff && isSelectablePaperText(tn)) {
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
      if (range.endOffset > range.startOffset && isSelectablePaperText(tn)) {
        return [{ tn, startOff: range.startOffset, endOff: range.endOffset }];
      }
      return [];
    }

    const common = range.commonAncestorContainer;
    if (common.nodeType === Node.TEXT_NODE) return [];
    const root = paper.contains(common) ? common : paper;
    const slices: TextSlice[] = [];
    const { walker, firstNode } = initRangeTextWalker(range, root);
    let node = firstNode;
    while (node) {
      const tn = node as Text;
      const { startOff, endOff, pastEnd } = sliceBoundsForTextNode(tn, range);
      if (pastEnd) break;
      if (endOff > startOff && isSelectablePaperText(tn)) {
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

  function findInlineAncestor(node: Node, scope: HTMLElement, tagNames: string[]): HTMLElement | null {
    let cur = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    while (cur && cur !== scope && cur !== paper) {
      if (tagNames.includes(cur.tagName)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function tagNamesForInlineKind(kind: InlineKind): string[] {
    switch (kind) {
      case "bold":
        return ["STRONG", "B"];
      case "italic":
        return ["EM", "I"];
      case "strike":
        return ["DEL", "S", "STRIKE"];
      case "code":
        return ["CODE"];
    }
  }

  function tagElNameForInlineKind(kind: InlineKind): string {
    switch (kind) {
      case "bold":
        return "strong";
      case "italic":
        return "em";
      case "strike":
        return "del";
      case "code":
        return "code";
    }
  }

  /* ---- Typora Real-Time Triggers ---- */

  function cleanZwspInActiveTextNode(tn: Text, caretOffset: number): number {
    const val = tn.data;
    if (val.length <= 1 || !val.includes("\u200B")) return caretOffset;
    let newOff = 0;
    let out = "";
    for (let i = 0; i < val.length; i++) {
      if (val.charAt(i) === "\u200B") {
        continue;
      }
      out += val.charAt(i);
      if (i < caretOffset) newOff++;
    }
    tn.data = out;
    const sel = document.getSelection();
    if (sel) {
      const r = document.createRange();
      r.setStart(tn, newOff);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      syncTrackedSelection();
    }
    return newOff;
  }

  function replaceBlockTag(blk: HTMLElement, newTag: string): HTMLElement {
    const next = document.createElement(newTag);
    while (blk.firstChild) next.appendChild(blk.firstChild);
    blk.replaceWith(next);
    return next;
  }

  function focusCodeBody(codeBlock: Element, atEnd: boolean): void {
    revealMermaidSource(codeBlock);
    const body = codeBlock.querySelector(".md-code-body") as HTMLElement | null;
    if (body) {
      body.focus({ preventScroll: true });
      placeCaret(body, atEnd);
    }
  }

  function finalizeCodeBlockInsertion(codeBlock: HTMLElement, caretAtEnd: boolean): void {
    ensureFollowingEditableBlock(codeBlock);
    renumberOrderedLists(paper);
    focusCodeBody(codeBlock, caretAtEnd);
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
    scheduleCodeHighlight();
    scheduleMermaidRender(codeBlock, { immediate: true });
  }

  function tryFoldClosingFenceBlock(closingBlk: HTMLElement): boolean {
    if (!isPlainFenceCandidate(closingBlk)) return false;
    const close = parseFenceCloseLine(blockPlainTextClean(closingBlk));
    if (!close) return false;

    const bodySiblings: HTMLElement[] = [];
    let openBlk: HTMLElement | null = null;
    let openLang = "";
    let cur = closingBlk.previousElementSibling;
    for (let steps = 0; steps < 60 && cur; steps++) {
      if (!isPlainFenceCandidate(cur)) break;
      const open = parseFenceOpenLine(blockPlainTextClean(cur));
      if (open && open.char === close.char && close.len >= open.len) {
        openBlk = cur;
        openLang = open.lang;
        break;
      }
      bodySiblings.push(cur);
      cur = cur.previousElementSibling;
    }
    if (!openBlk) return false;

    bodySiblings.reverse();
    const codeText = bodySiblings.map(collectCodeFromPlainSibling).join("\n");

    flushPendingSnapshot();
    commitSnapshot(false);
    const codeBlock = createCodeBlockElement(openLang, codeText);
    openBlk.replaceWith(codeBlock);
    for (const sib of bodySiblings) sib.remove();
    closingBlk.remove();

    finalizeCodeBlockInsertion(codeBlock, true);
    return true;
  }

  function charBeforeRangeInBlock(blk: HTMLElement, range: Range): string {
    const sc = range.startContainer;
    const so = range.startOffset;
    if (sc.nodeType === Node.TEXT_NODE) {
      if (so > 0) return (sc as Text).data.charAt(so - 1);
      let cur: Node | null = sc;
      while (cur && cur !== blk) {
        let prev = cur.previousSibling;
        while (prev) {
          const edge = findEdgeText(prev, true);
          if (edge) return edge.data.charAt(edge.length - 1);
          prev = prev.previousSibling;
        }
        cur = cur.parentNode;
      }
      return "";
    }
    if (so > 0) {
      const prevChild = sc.childNodes[so - 1];
      if (prevChild) {
        const edge = findEdgeText(prevChild, true);
        if (edge) return edge.data.charAt(edge.length - 1);
      }
    }
    return "";
  }

  function tryBlockInputTrigger(blk: HTMLElement, range: Range): boolean {
    if (!range.collapsed) return false;
    const charBefore = charBeforeRangeInBlock(blk, range);
    if (
      charBefore !== " " &&
      charBefore !== "\u00A0" &&
      charBefore !== "`" &&
      charBefore !== "~"
    ) {
      return false;
    }

    const isUl = isListItem(blk) && blk.classList.contains("md-ul");
    const isPlainP = isPlainParagraph(blk);
    if (charBefore === "`" || charBefore === "~") {
      return isPlainP && isCaretAtEnd(range, blk) && tryFoldClosingFenceBlock(blk);
    }
    if (!isUl && !isPlainP) return false;

    let rawBefore: string;
    let beforeRange: Range | null = null;
    if (
      range.startContainer.nodeType === Node.TEXT_NODE &&
      range.startContainer.parentNode === blk &&
      !range.startContainer.previousSibling
    ) {
      const s = (range.startContainer as Text).data;
      if (range.startOffset > 24) return false;
      rawBefore = stripZwsp(s.slice(0, range.startOffset)).replace(/\u00A0/g, " ");
    } else {
      beforeRange = document.createRange();
      beforeRange.setStart(blk, 0);
      beforeRange.setEnd(range.startContainer, range.startOffset);
      if (beforeRange.cloneContents().querySelector("br, img, code, a, strong, em, del")) {
        return false;
      }
      rawBefore = stripZwsp(beforeRange.toString()).replace(/\u00A0/g, " ");
    }

    if (
      isPlainP &&
      FENCE_LINE_START_RE.test(rawBefore) &&
      isCaretAtEnd(range, blk) &&
      tryFoldClosingFenceBlock(blk)
    ) {
      return true;
    }

    const deleteBeforeRange = (): void => {
      if (!beforeRange) {
        beforeRange = document.createRange();
        beforeRange.setStart(blk, 0);
        beforeRange.setEnd(range.startContainer, range.startOffset);
      }
      beforeRange.deleteContents();
    };

    // Task upgrade inside existing ul item (`[] ` or `[x] `).
    if (isUl) {
      const tm = BLOCK_UL_TASK_UPGRADE_RE.exec(rawBefore);
      if (!tm) return false;
      commitSnapshot(false);
      deleteBeforeRange();
      blk.classList.remove("md-ul");
      blk.classList.add("md-task");
      blk.dataset.checked = (tm[1] ?? "").toLowerCase() === "x" ? "1" : "0";
      placeCaret(blk, false);
      renumberOrderedLists(paper);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return true;
    }

    if (!isPlainP) return false;

    const hm = BLOCK_HEADING_PREFIX_RE.exec(rawBefore);
    if (hm) {
      commitSnapshot(false);
      deleteBeforeRange();
      const target = replaceBlockTag(blk, `h${hm[1]!.length}`);
      placeCaret(target, false);
      renumberOrderedLists(paper);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return true;
    }

    if (BLOCK_QUOTE_PREFIX_RE.test(rawBefore)) {
      commitSnapshot(false);
      deleteBeforeRange();
      blk.className = "md-quote";
      placeCaret(blk, false);
      renumberOrderedLists(paper);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return true;
    }

    const taskM = BLOCK_TASK_PREFIX_RE.exec(rawBefore);
    if (taskM) {
      commitSnapshot(false);
      deleteBeforeRange();
      blk.className = "md-li md-task";
      blk.dataset.level = "0";
      blk.dataset.checked = (taskM[1] ?? "").toLowerCase() === "x" ? "1" : "0";
      placeCaret(blk, false);
      renumberOrderedLists(paper);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return true;
    }

    if (BLOCK_UL_PREFIX_RE.test(rawBefore)) {
      commitSnapshot(false);
      deleteBeforeRange();
      blk.className = "md-li md-ul";
      blk.dataset.level = "0";
      placeCaret(blk, false);
      renumberOrderedLists(paper);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return true;
    }

    if (BLOCK_OL_PREFIX_RE.test(rawBefore)) {
      commitSnapshot(false);
      deleteBeforeRange();
      blk.className = "md-li md-ol";
      blk.dataset.level = "0";
      placeCaret(blk, false);
      renumberOrderedLists(paper);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return true;
    }

    return false;
  }

  function applyInlineMatch(
    tn: Text,
    matchStart: number,
    matchEnd: number,
    createdEl: HTMLElement
  ): boolean {
    const parent = tn.parentNode;
    if (!parent) return false;

    commitSnapshot(false);

    const prefix = tn.data.slice(0, matchStart);
    const suffix = tn.data.slice(matchEnd);

    const frag = document.createDocumentFragment();
    if (prefix !== "") frag.appendChild(document.createTextNode(prefix));
    frag.appendChild(createdEl);

    let exitNode: Text;
    let exitOffset: number;
    if (suffix !== "") {
      exitNode = document.createTextNode(suffix);
      exitOffset = 0;
    } else {
      exitNode = document.createTextNode("\u200B");
      exitOffset = 1;
    }
    frag.appendChild(exitNode);
    parent.replaceChild(frag, tn);

    const sel = document.getSelection();
    if (sel) {
      const r = document.createRange();
      r.setStart(exitNode, exitOffset);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      syncTrackedSelection();
    }

    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
    return true;
  }

  function tryInlineInputTrigger(tn: Text, offset: number): boolean {
    if (offset <= 0) return false;
    const ch = tn.data.charAt(offset - 1);
    if (ch !== "`" && ch !== "*" && ch !== "_" && ch !== "~" && ch !== ")") {
      return false;
    }
    const parentEl = tn.parentElement;
    if (!parentEl || parentEl.closest(".md-code-block, code, a")) return false;
    const blk = blockOf(tn, offset);
    if (
      blk &&
      isPlainParagraph(blk) &&
      FENCE_LINE_START_RE.test(stripZwsp(blk.textContent ?? "").replace(/\u00A0/g, " "))
    ) {
      return false;
    }
    const before = tn.data.slice(0, offset).replace(/\u00A0/g, " ");
    if (before === "") return false;

    // 1. Double-backtick inline code
    const dblCode = INLINE_DBL_CODE_RE.exec(before);
    if (dblCode) {
      const lead = dblCode[1] ?? "";
      let inner = dblCode[2] ?? "";
      if (!inner.startsWith("`") && !inner.endsWith("`") && /[^`]/.test(inner)) {
        if (inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && /[^ ]/.test(inner)) {
          inner = inner.slice(1, -1);
        }
        const el = document.createElement("code");
        el.textContent = inner;
        return applyInlineMatch(tn, dblCode.index + lead.length, offset, el);
      }
    }

    // 2. Single-backtick inline code
    const sglCode = INLINE_CODE_RE.exec(before);
    if (sglCode) {
      const lead = sglCode[1] ?? "";
      const inner = sglCode[2] ?? "";
      const el = document.createElement("code");
      el.textContent = inner;
      return applyInlineMatch(tn, sglCode.index + lead.length, offset, el);
    }

    // 3. Bold (**...**)
    if (!parentEl.closest("strong, b")) {
      const boldStar = INLINE_BOLD_STAR_RE.exec(before);
      if (boldStar && (boldStar[1] ?? "").trim() !== "") {
        const el = document.createElement("strong");
        el.textContent = boldStar[1]!;
        return applyInlineMatch(tn, boldStar.index, offset, el);
      }

      const boldUs = INLINE_BOLD_US_RE.exec(before);
      if (boldUs && (boldUs[2] ?? "").trim() !== "") {
        const lead = boldUs[1] ?? "";
        const el = document.createElement("strong");
        el.textContent = boldUs[2]!;
        return applyInlineMatch(tn, boldUs.index + lead.length, offset, el);
      }
    }

    // 4. Strike (~~...~~)
    if (!parentEl.closest("del, s, strike")) {
      const strike = INLINE_STRIKE_RE.exec(before);
      if (strike && (strike[1] ?? "").trim() !== "") {
        const el = document.createElement("del");
        el.textContent = strike[1]!;
        return applyInlineMatch(tn, strike.index, offset, el);
      }
    }

    // 5. Italic (*...* / _..._)
    if (!parentEl.closest("em, i")) {
      const itStar = INLINE_ITALIC_STAR_RE.exec(before);
      if (itStar) {
        const lead = itStar[1] ?? "";
        const el = document.createElement("em");
        el.textContent = itStar[2]!;
        return applyInlineMatch(tn, itStar.index + lead.length, offset, el);
      }

      const itUs = INLINE_ITALIC_US_RE.exec(before);
      if (itUs) {
        const lead = itUs[1] ?? "";
        const el = document.createElement("em");
        el.textContent = itUs[2]!;
        return applyInlineMatch(tn, itUs.index + lead.length, offset, el);
      }
    }

    // 6. Link ([label](url))
    const linkM = INLINE_LINK_RE.exec(before);
    if (linkM) {
      const startIdx = linkM.index;
      // Avoid breaking `![alt](url)` image syntax.
      if (startIdx > 0 && before.charAt(startIdx - 1) === "!") {
        return false;
      }
      const safeUrl = sanitizeMdUrl(linkM[2] ?? "");
      if (safeUrl !== "") {
        const a = createLinkElement(linkM[1] ?? "", safeUrl);
        return applyInlineMatch(tn, startIdx, offset, a);
      }
    }

    return false;
  }

  /* ---- Ensure trailing editable paragraph after non-text blocks ---- */

  function ensureFollowingEditableBlock(anchor: HTMLElement): HTMLElement {
    const next = anchor.nextElementSibling;
    if (next instanceof HTMLElement && !isNonTextBlock(next)) {
      return next;
    }
    const p = document.createElement("p");
    anchor.after(p);
    return p;
  }

  function removeBlockAndFocus(blk: HTMLElement, preferPrev = false): void {
    const fallback = (
      preferPrev
        ? blk.previousElementSibling ?? blk.nextElementSibling
        : blk.nextElementSibling ?? blk.previousElementSibling
    ) as HTMLElement | null;
    const atEnd = preferPrev && fallback === blk.previousElementSibling;
    blk.remove();
    if (paper.children.length === 0) {
      const p = document.createElement("p");
      paper.appendChild(p);
      placeCaret(p, false);
      return;
    }
    if (fallback && paper.contains(fallback)) {
      if (fallback.tagName === "TABLE") {
        const tbl = fallback as HTMLTableElement;
        const row = atEnd ? tbl.rows[tbl.rows.length - 1] : tbl.rows[0];
        const cell = row?.cells[atEnd ? Math.max(0, row.cells.length - 1) : 0];
        if (cell) {
          paper.focus({ preventScroll: true });
          placeCaret(cell, atEnd);
        }
      } else if (isCodeBlock(fallback)) {
        revealMermaidSource(fallback);
        const body = fallback.querySelector(".md-code-body") as HTMLElement | null;
        if (body) {
          body.focus({ preventScroll: true });
          placeCaret(body, atEnd);
        }
      } else if (isHrBlock(fallback)) {
        const next = ensureFollowingEditableBlock(fallback);
        paper.focus({ preventScroll: true });
        placeCaret(next, false);
      } else {
        paper.focus({ preventScroll: true });
        placeCaret(fallback, atEnd);
      }
    } else if (paper.firstElementChild instanceof HTMLElement) {
      paper.focus({ preventScroll: true });
      placeCaret(paper.firstElementChild, false);
    }
  }

  /* ---- Mode switching & Split View ---- */

  function scrollMax(el: HTMLElement): number {
    return Math.max(0, el.scrollHeight - el.clientHeight);
  }

  function getSourceScrollTarget(): HTMLElement {
    return sourceEditor ? sourceEditor.getScrollDOM() : sourceWrap;
  }

  function armIgnoreScroll(
    side: "source" | "preview" | "both",
    durationMs = SPLIT_SCROLL_GUARD_MS
  ): void {
    ignoreScrollSide = side;
    clearIgnoreScrollTimer();
    ignoreScrollTimer = window.setTimeout(() => {
      ignoreScrollTimer = 0;
      ignoreScrollSide = null;
    }, durationMs);
  }

  function syncPreviewFromSourceNow(): void {
    clearSplitPreviewTimer();
    const md = getSourceText();
    if (largeMode) {
      largeRawBlocks = splitRawMarkdownBlocks(md);
      virtualPreview?.updateMarkdown(md, largeRawBlocks);
      emitStats(md);
      emitOutline();
      return;
    }
    const blocks = parseMarkdown(md);
    lastRange = null;
    lastBlock = null;
    marks = [];
    activeMarkIdx = -1;
    renderBlocksToPaper(blocks);
    emitStats(md);
    emitOutline();
  }

  function syncSourceFromPreviewNow(): void {
    clearSplitSourceTimer();
    if (largeMode) return;
    const mdStr = paperCache
      ? paperCache.collectMarkdown()
      : serializeMarkdown(collectBlocksFromPaper(paper));
    const ed = ensureSourceEditor(mdStr);
    const prevTop = ed.getScrollTop();
    if (ed.getText() !== mdStr) {
      ed.setText(mdStr, { silent: true });
    }
    ed.setScrollTop(prevTop);
    emitStats(mdStr);
    emitOutline();
  }

  function scheduleSplitPreviewSync(): void {
    clearSplitPreviewTimer();
    const delay = largeMode ? DEBOUNCE_LARGE_SPLIT_PREVIEW_MS : DEBOUNCE_SPLIT_PREVIEW_MS;
    splitPreviewSyncTimer = window.setTimeout(() => {
      splitPreviewSyncTimer = 0;
      if (destroyed || viewMode !== "split") return;
      syncPreviewFromSourceNow();
    }, delay);
  }

  function scheduleSplitSourceSync(): void {
    if (largeMode) return;
    clearSplitSourceTimer();
    splitSourceSyncTimer = window.setTimeout(() => {
      splitSourceSyncTimer = 0;
      if (destroyed || viewMode !== "split") return;
      if (sourceEditor?.hasFocus()) return;
      syncSourceFromPreviewNow();
    }, DEBOUNCE_SPLIT_SOURCE_MS);
  }

  function flushScrollSync(sourceOverride?: HTMLElement): void {
    scrollSyncRafId = 0;
    const from = pendingScrollSyncFrom;
    pendingScrollSyncFrom = null;
    if (destroyed || viewMode !== "split" || !from) return;

    if (from === "source") {
      const srcEl = sourceOverride ?? getSourceScrollTarget();
      const maxS = scrollMax(srcEl);
      const frac = maxS > 0 ? srcEl.scrollTop / maxS : 0;
      const nextTop = Math.round(frac * scrollMax(scroll));
      if (Math.abs(scroll.scrollTop - nextTop) >= 1) {
        armIgnoreScroll("preview");
        scroll.scrollTop = nextTop;
      }
      return;
    }

    const maxP = scrollMax(scroll);
    const frac = maxP > 0 ? scroll.scrollTop / maxP : 0;
    const srcEl = getSourceScrollTarget();
    const nextTop = Math.round(frac * scrollMax(srcEl));
    if (Math.abs(srcEl.scrollTop - nextTop) >= 1) {
      armIgnoreScroll("source");
      srcEl.scrollTop = nextTop;
    }
  }

  function scheduleScrollSync(from: "source" | "preview", sourceEl?: HTMLElement): void {
    pendingScrollSyncFrom = from;
    if (scrollSyncRafId) return;
    if (typeof requestAnimationFrame === "function") {
      scrollSyncRafId = requestAnimationFrame(() => flushScrollSync(sourceEl));
    } else {
      flushScrollSync(sourceEl);
    }
  }

  function applySplitRatioFromClientX(clientX: number): void {
    const rect = root.getBoundingClientRect();
    const cs = getComputedStyle(root);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const innerW = rect.width - padL - padR;
    if (innerW <= 0) return;
    const rawPct = ((clientX - rect.left - padL) / innerW) * 100;
    const clampedPct = Math.max(SPLIT_RATIO_MIN, Math.min(SPLIT_RATIO_MAX, rawPct));
    const rounded = Math.round(clampedPct * 100) / 100;
    root.style.setProperty("--md-split-ratio", `${rounded}%`);
  }

  function stopDividerDrag(): void {
    if (!draggingDivider) return;
    draggingDivider = false;
    splitDivider.classList.remove("dragging");
    if (dividerRafId) {
      cancelAnimationFrame(dividerRafId);
      dividerRafId = 0;
    }
    if (dividerPointerId !== -1) {
      try {
        if (splitDivider.hasPointerCapture?.(dividerPointerId)) {
          splitDivider.releasePointerCapture(dividerPointerId);
        }
      } catch {
        // Ignore release errors in unsupported environments.
      }
      dividerPointerId = -1;
    }
    window.removeEventListener("pointermove", onDividerPointerMove);
    window.removeEventListener("pointerup", onDividerPointerUp);
    window.removeEventListener("pointercancel", onDividerPointerUp);
  }

  function onDividerPointerMove(e: PointerEvent): void {
    const pid = e.pointerId ?? 0;
    if (!draggingDivider || pid !== dividerPointerId) return;
    pendingDividerClientX = e.clientX;
    if (typeof requestAnimationFrame !== "function") {
      applySplitRatioFromClientX(pendingDividerClientX);
      return;
    }
    if (dividerRafId) return;
    dividerRafId = requestAnimationFrame(() => {
      dividerRafId = 0;
      if (destroyed || !draggingDivider) return;
      applySplitRatioFromClientX(pendingDividerClientX);
    });
  }

  function onDividerPointerUp(e: PointerEvent): void {
    const pid = e.pointerId ?? 0;
    if (!draggingDivider || pid !== dividerPointerId) return;
    applySplitRatioFromClientX(e.clientX);
    stopDividerDrag();
    relayoutMermaidDiagrams();
  }

  function onDividerPointerDown(e: PointerEvent): void {
    if (viewMode !== "split" || e.button !== 0) return;
    e.preventDefault();
    draggingDivider = true;
    dividerPointerId = e.pointerId ?? 0;
    splitDivider.classList.add("dragging");
    try {
      splitDivider.setPointerCapture(dividerPointerId);
    } catch {
      // Ignore if pointer capture is unsupported in test environments.
    }
    window.addEventListener("pointermove", onDividerPointerMove);
    window.addEventListener("pointerup", onDividerPointerUp);
    window.addEventListener("pointercancel", onDividerPointerUp);
  }

  function onDividerDblClick(e: MouseEvent): void {
    if (viewMode !== "split") return;
    e.preventDefault();
    root.style.setProperty("--md-split-ratio", "50%");
    relayoutMermaidDiagrams();
  }

  function isSourceMode(): boolean {
    return viewMode === "source";
  }

  function getViewMode(): MdViewMode {
    return viewMode;
  }

  function setViewMode(nextMode: MdViewMode): void {
    if (nextMode === viewMode) return;
    const prevMode = viewMode;
    const hadPendingPreviewSync = splitPreviewSyncTimer !== 0;
    const hadPendingSourceSync = splitSourceSyncTimer !== 0;

    flushPendingSnapshot();
    clearStatsTimers();
    clearSplitSyncTimers();
    clearScrollSyncState();
    stopDividerDrag();
    clear();

    const readFromSource =
      prevMode === "source" || (prevMode === "split" && activeSplitSide === "source");
    const activeScroller = readFromSource ? getSourceScrollTarget() : scroll;
    const activeMax = scrollMax(activeScroller);
    const frac = activeMax > 0 ? activeScroller.scrollTop / activeMax : 0;

    let syncedBlocks: MdBlock[] | undefined;
    let sourceReplaced = false;
    let paperReplaced = false;

    if (largeMode) {
      if (prevMode === "preview") {
        const hadEditor = sourceEditor !== null;
        ensureSourceEditor(largeSourceText);
        sourceReplaced = !hadEditor;
      } else if (prevMode === "source" || (prevMode === "split" && hadPendingPreviewSync)) {
        const text = getSourceText();
        largeRawBlocks = splitRawMarkdownBlocks(text);
        virtualPreview?.updateMarkdown(text, largeRawBlocks);
        paperReplaced = true;
      }
    } else {
      if (prevMode === "preview") {
        const mdStr = paperCache
          ? paperCache.collectMarkdown()
          : serializeMarkdown(collectBlocksFromPaper(paper));
        const hadEditor = sourceEditor !== null;
        const ed = ensureSourceEditor(mdStr);
        if (hadEditor && ed.getText() !== mdStr) {
          ed.setText(mdStr, { silent: true });
        }
        sourceReplaced = true;
      } else if (prevMode === "source") {
        const mdStr = getSourceText();
        const blocks = parseMarkdown(mdStr);
        renderBlocksToPaper(blocks);
        syncedBlocks = blocks;
        paperReplaced = true;
      } else {
        if (nextMode === "preview" && (activeSplitSide === "source" || hadPendingPreviewSync)) {
          const blocks = parseMarkdown(getSourceText());
          renderBlocksToPaper(blocks);
          syncedBlocks = blocks;
          paperReplaced = true;
        } else if (nextMode === "source" && (activeSplitSide === "preview" || hadPendingSourceSync)) {
          const mdStr = paperCache
            ? paperCache.collectMarkdown()
            : serializeMarkdown(collectBlocksFromPaper(paper));
          const ed = ensureSourceEditor(mdStr);
          if (ed.getText() !== mdStr) {
            ed.setText(mdStr, { silent: true });
          }
          sourceReplaced = true;
        }
      }
    }

    viewMode = nextMode;
    sourceMode = viewMode === "source";
    if (viewMode === "split") {
      activeSplitSide = "source";
    }

    root.classList.toggle("md-split-mode", viewMode === "split");
    sourceWrap.classList.toggle("hidden", viewMode === "preview");
    splitDivider.classList.toggle("hidden", viewMode !== "split");
    scroll.classList.toggle("hidden", viewMode === "source");
    updateLargeBannerVisibility();

    if (viewMode === "source") {
      const ed = ensureSourceEditor(getSourceText());
      ed.requestMeasure();
      ed.focus();
      if (sourceReplaced) {
        ed.setSelectionRange(0, 0);
      }
      const applyScroll = (): void => {
        if (destroyed || viewMode !== "source") return;
        ed.requestMeasure();
        const target = ed.getScrollDOM();
        target.scrollTop = Math.round(frac * scrollMax(target));
      };
      applyScroll();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(applyScroll);
      }
    } else if (viewMode === "preview") {
      if (largeMode) {
        virtualPreview?.renderNow();
        virtualPreview?.focus();
      } else if (paperReplaced) {
        lastRange = null;
        lastBlock = (paper.firstElementChild as HTMLElement | null) ?? null;
        paper.focus({ preventScroll: true });
        if (lastBlock) {
          const focusEl = isCodeBlock(lastBlock)
            ? (lastBlock.querySelector(".md-code-body") as HTMLElement | null) ?? lastBlock
            : lastBlock;
          placeCaret(focusEl, false);
        }
      } else {
        focusAndRestore();
      }
      const applyScroll = (): void => {
        if (destroyed || viewMode !== "preview") return;
        scroll.scrollTop = Math.round(frac * scrollMax(scroll));
        if (largeMode) virtualPreview?.renderNow();
      };
      applyScroll();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(applyScroll);
      }
    } else {
      const ed = ensureSourceEditor(getSourceText());
      ed.requestMeasure();
      if (!largeMode && paperReplaced) {
        lastRange = null;
        lastBlock = (paper.firstElementChild as HTMLElement | null) ?? null;
      }
      ed.focus();
      if (sourceReplaced) {
        ed.setSelectionRange(0, 0);
      }
      const applyScroll = (): void => {
        if (destroyed || viewMode !== "split") return;
        armIgnoreScroll("both");
        ed.requestMeasure();
        const target = ed.getScrollDOM();
        target.scrollTop = Math.round(frac * scrollMax(target));
        scroll.scrollTop = Math.round(frac * scrollMax(scroll));
        if (largeMode) virtualPreview?.renderNow();
      };
      applyScroll();
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(applyScroll);
      }
    }

    scheduleCodeHighlight();
    scheduleMermaidRender(undefined, { immediate: true });
    const committedMd = largeMode ? getSourceText() : commitSnapshot(true);
    emitStats(committedMd);
    emitOutline(syncedBlocks);
    emitSelectionState();
    syncPaperSelectionHighlight();
  }

  function setSourceMode(on: boolean): void {
    setViewMode(on ? "source" : "preview");
  }

  function toggleSourceMode(): void {
    setViewMode(viewMode === "source" ? "preview" : "source");
  }

  function toggleSplitPreview(): void {
    setViewMode(viewMode === "split" ? "preview" : "split");
  }

  /* ---- Block & List & Inline formatting operations ---- */

  function setBlock(kind: MdBlockKind): void {
    if (!guardWritablePreview()) return;
    flushPendingSnapshot();
    if (isUsingSource()) {
      const ed = ensureSourceEditor(getSourceText());
      const val = ed.getText();
      const [s, e] = ed.getSelectionRange();
      const { lineStart, lineEnd } = sourceLineBounds(val, s, e);
      const chunk = val.slice(lineStart, lineEnd);
      const lines = chunk.split("\n");
      const prefix =
        kind === "p"
          ? ""
          : kind === "quote"
            ? "> "
            : `${"#".repeat(Number(kind.slice(1)))} `;
      const allSame = lines.every((ln) => {
        if (kind === "p") return stripSourceBlockPrefix(ln) === ln;
        if (kind === "quote") return /^\s{0,3}>/.test(ln);
        return new RegExp(`^\\s{0,3}#{${kind.slice(1)}}(?:\\s|$)`).test(ln);
      });
      const updated = lines
        .map((ln) => {
          const stripped = stripSourceBlockPrefix(ln);
          if (allSame && kind !== "p") return stripped;
          return `${prefix}${stripped}`;
        })
        .join("\n");
      ed.replaceRange(lineStart, lineEnd, updated, "select");
      ed.focus();
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    focusAndRestore();
    const blks = selectedBlocks().filter((b) => !isNonTextBlock(b));
    if (blks.length === 0) return;

    commitSnapshot(false);
    withPreservedCaret(() => {
      for (const blk of blks) {
        if (kind === "quote") {
          const target = blk.tagName === "P" ? blk : replaceBlockTag(blk, "p");
          target.className = "md-quote";
          delete target.dataset.level;
          delete target.dataset.num;
          delete target.dataset.checked;
        } else if (kind === "p") {
          const target = blk.tagName === "P" ? blk : replaceBlockTag(blk, "p");
          target.className = "";
          delete target.dataset.level;
          delete target.dataset.num;
          delete target.dataset.checked;
        } else {
          const target = blk.tagName.toLowerCase() === kind ? blk : replaceBlockTag(blk, kind);
          target.className = "";
          delete target.dataset.level;
          delete target.dataset.num;
          delete target.dataset.checked;
        }
      }
      renumberOrderedLists(paper);
    });
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  function toggleInlineSource(kind: InlineKind): void {
    const ed = ensureSourceEditor(getSourceText());
    const [s, e] = ed.getSelectionRange();
    const marker =
      kind === "bold" ? "**" : kind === "italic" ? "*" : kind === "strike" ? "~~" : "`";
    const placeholder = kind === "code" ? "代码" : "文本";

    if (s === e) {
      const snippet = `${marker}${placeholder}${marker}`;
      ed.replaceRange(snippet.length ? s : s, s, snippet, "select");
      ed.setSelectionRange(s + marker.length, s + marker.length + placeholder.length);
    } else {
      const selected = ed.sliceDoc(s, e);
      // Unwrap if selection itself or immediate surroundings carry matching markers.
      const beforeMarker = ed.sliceDoc(Math.max(0, s - marker.length), s);
      const afterMarker = ed.sliceDoc(e, e + marker.length);
      const charBefore2 = s >= 2 ? ed.sliceDoc(s - 2, s - 1) : "";
      const charAfter1 = ed.sliceDoc(e + 1, e + 2);
      if (
        beforeMarker === marker &&
        afterMarker === marker &&
        !(kind === "italic" && (charBefore2 === "*" || charAfter1 === "*"))
      ) {
        ed.replaceRange(s - marker.length, e + marker.length, selected, "select");
      } else if (
        selected.length > marker.length * 2 &&
        selected.startsWith(marker) &&
        selected.endsWith(marker)
      ) {
        const inner = selected.slice(marker.length, selected.length - marker.length);
        ed.replaceRange(s, e, inner, "select");
      } else {
        ed.replaceRange(s, e, `${marker}${selected}${marker}`, "select");
        ed.setSelectionRange(s + marker.length, e + marker.length);
      }
    }
    ed.focus();
    if (viewMode === "split") syncPreviewFromSourceNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  function toggleInline(kind: InlineKind): void {
    if (!guardWritablePreview()) return;
    flushPendingSnapshot();
    if (isUsingSource()) {
      toggleInlineSource(kind);
      return;
    }

    focusAndRestore();
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!paper.contains(range.startContainer) || !paper.contains(range.endContainer)) return;
    if (closestCodeBlock(range.startContainer) || closestCodeBlock(range.endContainer)) return;
    const startBlk = blockOf(range.startContainer, range.startOffset);
    if (!startBlk || isHrBlock(startBlk)) return;

    const tags = tagNamesForInlineKind(kind);
    const createTagName = tagElNameForInlineKind(kind);

    if (range.collapsed) {
      const scope = scopeOf(range.startContainer);
      const anc = findInlineAncestor(range.startContainer, scope, tags);
      commitSnapshot(false);

      if (anc) {
        if (stripZwsp(anc.textContent ?? "") === "") {
          const exitNode = document.createTextNode("\u200B");
          anc.replaceWith(exitNode);
          const nr = document.createRange();
          nr.setStart(exitNode, 1);
          nr.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nr);
          syncTrackedSelection();
        } else if (isCaretAtEnd(range, anc)) {
          const exitNode = document.createTextNode("\u200B");
          anc.after(exitNode);
          const nr = document.createRange();
          nr.setStart(exitNode, 1);
          nr.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nr);
          syncTrackedSelection();
        } else if (isCaretAtStart(range, anc)) {
          const exitNode = document.createTextNode("\u200B");
          anc.before(exitNode);
          const nr = document.createRange();
          nr.setStart(exitNode, 1);
          nr.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nr);
          syncTrackedSelection();
        } else {
          // Split ancestor at caret so user exits inline formatting at current position.
          const afterR = document.createRange();
          afterR.setStart(range.startContainer, range.startOffset);
          afterR.setEnd(anc, anc.childNodes.length);
          const afterFrag = afterR.extractContents();
          pruneEmptyInline(afterFrag);
          const exitNode = document.createTextNode("\u200B");
          anc.after(exitNode);
          if (hasMeaningfulContent(afterFrag)) {
            const clone = anc.cloneNode(false) as HTMLElement;
            clone.appendChild(afterFrag);
            exitNode.after(clone);
          }
          const nr = document.createRange();
          nr.setStart(exitNode, 1);
          nr.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nr);
          syncTrackedSelection();
        }
      } else {
        const wrapper = document.createElement(createTagName);
        const zwsp = document.createTextNode("\u200B");
        wrapper.appendChild(zwsp);
        if (
          range.startContainer.nodeType === Node.TEXT_NODE &&
          range.startContainer.nodeValue === "\u200B"
        ) {
          range.startContainer.parentNode?.replaceChild(wrapper, range.startContainer);
        } else {
          range.insertNode(wrapper);
        }
        const nr = document.createRange();
        nr.setStart(zwsp, 1);
        nr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nr);
        syncTrackedSelection();
      }

      const md = commitSnapshot(true);
      if (viewMode === "split") syncSourceFromPreviewNow();
      emitAllChangeHooks(md);
      return;
    }

    const slices = collectSelectedSlices(range);
    if (slices.length === 0) return;

    commitSnapshot(false);
    const allActive = slices.every((s) => !!findInlineAncestor(s.tn, scopeOf(s.tn), tags));
    const targets = slices.map(splitSlice);

    for (const target of targets) {
      const scope = scopeOf(target);
      const anc = findInlineAncestor(target, scope, tags);
      if (allActive) {
        if (anc) {
          isolateAroundText(anc, target);
          unwrapElement(anc);
        }
      } else if (!anc && target.parentNode) {
        const wrapper = document.createElement(createTagName);
        target.parentNode.insertBefore(wrapper, target);
        wrapper.appendChild(target);
      }
    }

    selectTextBounds(targets[0]!, targets[targets.length - 1]!);
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  function insertSourceBlockSnippet(
    ed: MdSourceEditor,
    snippet: string,
    caretBackFromSnippetEnd = 0
  ): void {
    const [s, e] = ed.getSelectionRange();
    const docLen = ed.getLength();
    const prev2 = ed.sliceDoc(Math.max(0, s - 2), s);
    const next2 = ed.sliceDoc(e, Math.min(docLen, e + 2));
    const atLineStart = s === 0 || prev2.endsWith("\n");
    const prefix =
      s === 0 ? "" : atLineStart && prev2 === "\n\n" ? "" : atLineStart ? "\n" : "\n\n";
    const suffix =
      e >= docLen ? "" : next2 === "\n\n" ? "" : next2.startsWith("\n") ? "\n" : "\n\n";
    const inserted = `${prefix}${snippet}${suffix}`;
    ed.replaceRange(s, e, inserted, "end");
    const targetPos =
      caretBackFromSnippetEnd > 0
        ? s + prefix.length + Math.max(0, snippet.length - caretBackFromSnippetEnd)
        : s + inserted.length;
    ed.setSelectionRange(targetPos, targetPos, true);
    ed.focus();
  }

  function insertLink(text: string, url: string): void {
    if (!guardWritablePreview()) return;
    const safeUrl = sanitizeMdUrl(url);
    if (safeUrl === "") return;
    flushPendingSnapshot();

    if (isUsingSource()) {
      const ed = ensureSourceEditor(getSourceText());
      const [s, e] = ed.getSelectionRange();
      const label = text.trim() || ed.sliceDoc(s, e).trim() || safeUrl;
      const mdLink = `[${label}](${safeUrl})`;
      ed.replaceRange(s, e, mdLink, "end");
      ed.focus();
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    focusAndRestore();
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!paper.contains(range.startContainer) || closestCodeBlock(range.startContainer)) return;
    const blk = blockOf(range.startContainer, range.startOffset);
    if (!blk || isHrBlock(blk)) return;

    commitSnapshot(false);

    const existingA = findInlineAncestor(range.startContainer, scopeOf(range.startContainer), ["A"]) as
      | HTMLAnchorElement
      | null;
    if (range.collapsed && existingA) {
      existingA.href = safeUrl;
      existingA.target = "_blank";
      existingA.rel = "noopener noreferrer";
      if (text.trim() !== "") existingA.textContent = text;
      placeCaret(existingA, true);
      if (viewMode === "split") syncSourceFromPreviewNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    const selectedText = range.collapsed ? "" : stripZwsp(range.toString());
    const label = text.trim() || selectedText || safeUrl;
    if (!range.collapsed) range.deleteContents();

    const a = createLinkElement(label, safeUrl);
    const exitNode = document.createTextNode("\u200B");
    range.insertNode(exitNode);
    range.insertNode(a);

    const nr = document.createRange();
    nr.setStart(exitNode, 1);
    nr.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nr);
    syncTrackedSelection();

    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  async function promptAndInsertLink(): Promise<void> {
    if (!hooks.onRequestLink) return;
    if (!isUsingSource() && largeMode) {
      guardWritablePreview();
      return;
    }
    let initial = { text: "", url: "" };

    if (isUsingSource()) {
      const ed = sourceEditor;
      const [s, e] = ed ? ed.getSelectionRange() : [0, 0];
      initial = sourceLinkAtCursor(getSourceText(), s, e);
    } else {
      const r = isSelectionInPaper()
        ? document.getSelection()!.getRangeAt(0)
        : lastRange && paper.contains(lastRange.startContainer)
          ? lastRange
          : null;
      if (r) {
        const existingA = findInlineAncestor(r.startContainer, scopeOf(r.startContainer), ["A"]) as
          | HTMLAnchorElement
          | null;
        if (existingA) {
          initial = {
            text: stripZwsp(existingA.textContent ?? ""),
            url: existingA.getAttribute("href") ?? "",
          };
        } else if (!r.collapsed) {
          const selText = stripZwsp(r.toString()).trim();
          initial = {
            text: selText,
            url: isHttpOrMailtoUrl(selText) ? selText : "",
          };
        }
      }
    }

    const res = await hooks.onRequestLink(initial);
    if (!res || destroyed) return;
    insertLink(res.text, res.url);
  }

  function insertImages(items: Array<{ src: string; alt?: string }>): void {
    if (!guardWritablePreview()) return;
    const normalized = items
      .map((item) => {
        const safeSrc = sanitizeMdUrl(item.src);
        if (safeSrc === "") return null;
        const cleanAlt = (item.alt?.trim() || "image").replace(/[\r\n]+/g, " ");
        return { safeSrc, cleanAlt };
      })
      .filter((x): x is { safeSrc: string; cleanAlt: string } => x !== null);
    if (normalized.length === 0) return;

    flushPendingSnapshot();

    if (isUsingSource()) {
      const snippet = normalized
        .map(({ safeSrc, cleanAlt }) => {
          const formattedSrc = /[\s<>]/.test(safeSrc) ? `<${safeSrc}>` : safeSrc;
          const safeAlt = cleanAlt.replace(/([[\]])/g, "\\$1");
          return `![${safeAlt}](${formattedSrc})`;
        })
        .join("\n\n");
      const ed = ensureSourceEditor(getSourceText());
      const [s, e] = ed.getSelectionRange();
      ed.replaceRange(s, e, snippet, "end");
      ed.focus();
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    focusAndRestore();
    const sel = document.getSelection();
    if (!sel) return;
    if (sel.rangeCount === 0 || !paper.contains(sel.getRangeAt(0).startContainer)) {
      let last = paper.lastElementChild as HTMLElement | null;
      if (!last) {
        last = document.createElement("p");
        paper.appendChild(last);
      }
      const target = isCodeBlock(last)
        ? (last.querySelector(".md-code-body") as HTMLElement | null) ?? last
        : last;
      placeCaret(target, true);
    }
    if (sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!paper.contains(range.startContainer)) return;

    commitSnapshot(false);
    const blk = blockOf(range.startContainer, range.startOffset);

    const buildImg = (it: { safeSrc: string; cleanAlt: string }): HTMLImageElement =>
      renderInlineNode(
        { type: "image", src: it.safeSrc, alt: it.cleanAlt },
        resolveImgSrc
      ) as HTMLImageElement;

    const ensureEmptyNextParagraph = (anchor: HTMLElement): HTMLElement => {
      const next = anchor.nextElementSibling;
      if (next instanceof HTMLElement && isPlainParagraph(next) && isBlockEmpty(next)) {
        return next;
      }
      const p = document.createElement("p");
      anchor.after(p);
      return p;
    };

    if (cellOf(range.startContainer)) {
      if (!range.collapsed) range.deleteContents();
      const frag = document.createDocumentFragment();
      normalized.forEach((it, idx) => {
        if (idx > 0) frag.appendChild(document.createTextNode(" "));
        frag.appendChild(buildImg(it));
      });
      const exitNode = document.createTextNode("\u200B");
      frag.appendChild(exitNode);
      range.insertNode(frag);
      const nr = document.createRange();
      nr.setStart(exitNode, 1);
      nr.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nr);
      syncTrackedSelection();
    } else if (
      normalized.length === 1 &&
      blk &&
      !isNonTextBlock(blk) &&
      !isBlockEmpty(blk) &&
      !isImageOnlyParagraph(blk)
    ) {
      if (!range.collapsed) range.deleteContents();
      const imgEl = buildImg(normalized[0]!);
      const exitNode = document.createTextNode("\u200B");
      range.insertNode(imgEl);
      imgEl.after(exitNode);
      const nr = document.createRange();
      nr.setStart(exitNode, 1);
      nr.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nr);
      syncTrackedSelection();
    } else {
      let anchor: HTMLElement;
      const firstImg = buildImg(normalized[0]!);
      if (blk && isPlainParagraph(blk) && isBlockEmpty(blk)) {
        blk.appendChild(firstImg);
        anchor = blk;
      } else {
        const firstImgP = document.createElement("p");
        firstImgP.appendChild(firstImg);
        if (blk && blk.parentElement === paper) {
          blk.after(firstImgP);
        } else {
          paper.appendChild(firstImgP);
        }
        anchor = firstImgP;
      }
      for (let i = 1; i < normalized.length; i++) {
        const imgP = document.createElement("p");
        imgP.appendChild(buildImg(normalized[i]!));
        anchor.after(imgP);
        anchor = imgP;
      }
      const nextP = ensureEmptyNextParagraph(anchor);
      paper.focus({ preventScroll: true });
      placeCaret(nextP, false);
    }

    normalizeDom(true);
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  function insertImage(src: string, alt = "image"): void {
    insertImages([{ src, alt }]);
  }

  function updateDocContext(newDocPath: string, imageRewrites?: Record<string, string>): void {
    currentDocPath = newDocPath;
    if (imageRewrites) {
      const entries = Object.entries(imageRewrites);
      if (entries.length > 0) {
        if (sourceEditor) {
          let cur = sourceEditor.getText();
          let changed = false;
          for (const [oldSrc, newSrc] of entries) {
            if (cur.includes(oldSrc)) {
              cur = cur.split(oldSrc).join(newSrc);
              changed = true;
            }
          }
          if (changed) {
            const prevTop = sourceEditor.getScrollTop();
            sourceEditor.setText(cur, { silent: true });
            sourceEditor.setScrollTop(prevTop);
          }
        } else if (largeMode && largeSourceText !== "") {
          for (const [oldSrc, newSrc] of entries) {
            if (largeSourceText.includes(oldSrc)) {
              largeSourceText = largeSourceText.split(oldSrc).join(newSrc);
            }
          }
        }
        if (largeMode) {
          const text = getSourceText();
          largeRawBlocks = splitRawMarkdownBlocks(text);
          virtualPreview?.updateMarkdown(text, largeRawBlocks);
        } else {
          mdHistory?.rewriteSubstrings(imageRewrites);
          let imgChanged = false;
          for (const img of Array.from(paper.querySelectorAll<HTMLImageElement>("img.md-img"))) {
            const curMdSrc = img.dataset.mdSrc ?? "";
            const rewritten = Object.prototype.hasOwnProperty.call(imageRewrites, curMdSrc)
              ? imageRewrites[curMdSrc]
              : undefined;
            if (rewritten !== undefined) {
              img.dataset.mdSrc = rewritten;
              imgChanged = true;
            }
          }
          if (imgChanged) {
            paperCache?.clear();
          }
        }
      }
    }
    if (largeMode) {
      virtualPreview?.refreshImageUrls(resolveImgSrc);
      return;
    }
    for (const img of Array.from(paper.querySelectorAll<HTMLImageElement>("img.md-img"))) {
      const mdSrc = img.dataset.mdSrc ?? "";
      const nextUrl = resolveImgSrc(mdSrc);
      if (nextUrl !== (img.getAttribute("src") ?? "") || img.classList.contains("md-img-broken")) {
        img.classList.remove("md-img-broken");
        img.src = nextUrl;
      }
    }
  }

  function sourceSelectedLineSpan(ed: MdSourceEditor): { lineStart: number; lineEnd: number; chunk: string } {
    const [s, e] = ed.getSelectionRange();
    const startLine = ed.getLineAtOffset(s);
    const endProbe = e > s && ed.sliceDoc(e - 1, e) === "\n" ? e - 1 : e;
    const endLine = ed.getLineAtOffset(Math.max(s, endProbe));
    return {
      lineStart: startLine.from,
      lineEnd: endLine.to,
      chunk: ed.sliceDoc(startLine.from, endLine.to),
    };
  }

  function toggleList(kind: "ul" | "ol" | "task"): void {
    if (!guardWritablePreview()) return;
    flushPendingSnapshot();
    if (isUsingSource()) {
      const ed = ensureSourceEditor(getSourceText());
      const { lineStart, lineEnd, chunk } = sourceSelectedLineSpan(ed);
      const lines = chunk.split("\n");
      const matchesKind = (ln: string): boolean => {
        if (kind === "task") return /^\s*[-*+]\s+\[[ xX]\]\s+/.test(ln);
        if (kind === "ol") return /^\s*\d+[.)]\s+/.test(ln);
        return /^\s*[-*+]\s+(?!\[[ xX]\])/.test(ln);
      };
      const allSame = lines.every(matchesKind);
      let olIdx = 1;
      const updated = lines
        .map((ln) => {
          const indentMatch = /^(\s*)/.exec(ln);
          const indent = indentMatch ? indentMatch[1]! : "";
          const stripped = stripSourceBlockPrefix(ln).slice(indent.length);
          if (allSame) return `${indent}${stripped}`;
          const prefix = kind === "task" ? "- [ ] " : kind === "ol" ? `${olIdx++}. ` : "- ";
          return `${indent}${prefix}${stripped}`;
        })
        .join("\n");
      ed.replaceRange(lineStart, lineEnd, updated, "select");
      ed.focus();
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    focusAndRestore();
    const blks = selectedBlocks().filter((b) => !isNonTextBlock(b));
    if (blks.length === 0) return;

    commitSnapshot(false);
    const allSame = blks.every((b) => listKindOfBlock(b) === kind);
    withPreservedCaret(() => {
      for (const blk of blks) {
        const target = blk.tagName === "P" ? blk : replaceBlockTag(blk, "p");
        target.classList.remove("md-quote");
        if (allSame) {
          target.classList.remove("md-li", "md-ul", "md-ol", "md-task");
          delete target.dataset.level;
          delete target.dataset.num;
          delete target.dataset.checked;
        } else {
          target.classList.remove("md-ul", "md-ol", "md-task");
          target.classList.add("md-li", `md-${kind}`);
          if (target.dataset.level === undefined) target.dataset.level = "0";
          if (kind === "task") {
            if (target.dataset.checked !== "1") target.dataset.checked = "0";
          } else {
            delete target.dataset.checked;
          }
          if (kind !== "ol") delete target.dataset.num;
        }
      }
      renumberOrderedLists(paper);
    });
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  function toggleTaskChecked(): void {
    if (!guardWritablePreview()) return;
    flushPendingSnapshot();
    if (isUsingSource()) {
      const ed = ensureSourceEditor(getSourceText());
      const { lineStart, lineEnd, chunk } = sourceSelectedLineSpan(ed);
      const lines = chunk.split("\n");
      let changed = false;
      const updated = lines
        .map((ln) => {
          const m = /^(\s*[-*+]\s+\[)([ xX])(\]\s*.*)$/.exec(ln);
          if (!m) return ln;
          changed = true;
          const nextMark = m[2] === " " ? "x" : " ";
          return `${m[1]}${nextMark}${m[3]}`;
        })
        .join("\n");
      if (!changed) return;
      ed.replaceRange(lineStart, lineEnd, updated, "select");
      ed.focus();
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    focusAndRestore();
    const tasks = selectedBlocks().filter((b) => listKindOfBlock(b) === "task");
    if (tasks.length === 0) return;

    commitSnapshot(false);
    for (const task of tasks) {
      task.dataset.checked = task.dataset.checked === "1" ? "0" : "1";
    }
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  function changeIndent(delta: 1 | -1): void {
    if (!guardWritablePreview()) return;
    flushPendingSnapshot();
    if (isUsingSource()) {
      const ed = ensureSourceEditor(getSourceText());
      const { lineStart, lineEnd, chunk } = sourceSelectedLineSpan(ed);
      const lines = chunk.split("\n");
      const updated = lines
        .map((ln) => {
          if (delta === 1) return `  ${ln}`;
          if (ln.startsWith("  ")) return ln.slice(2);
          if (ln.startsWith("\t") || ln.startsWith(" ")) return ln.slice(1);
          return ln;
        })
        .join("\n");
      if (updated === chunk) return;
      ed.replaceRange(lineStart, lineEnd, updated, "select");
      ed.focus();
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    focusAndRestore();
    const listItems = selectedBlocks().filter((b) => isListItem(b));
    if (listItems.length === 0) return;

    commitSnapshot(false);
    let changed = false;
    for (const li of listItems) {
      const cur = clampLevel(parseInt(li.dataset.level ?? "0", 10));
      const next = clampLevel(cur + delta);
      if (next !== cur) {
        li.dataset.level = String(next);
        changed = true;
      }
    }
    if (!changed) return;
    renumberOrderedLists(paper);
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  function insertCodeBlock(lang = ""): void {
    if (!guardWritablePreview()) return;
    flushPendingSnapshot();
    const cleanLang = lang.trim();
    if (isUsingSource()) {
      const ed = ensureSourceEditor(getSourceText());
      const open = `\`\`\`${cleanLang}`;
      const snippet = `${open}\n\n\`\`\``;
      insertSourceBlockSnippet(ed, snippet, 4);
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    focusAndRestore();
    const sel = document.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const r = sel.getRangeAt(0);
      const inCodeOrTable =
        !!closestCodeBlock(r.startContainer) ||
        !!closestCodeBlock(r.endContainer) ||
        !!cellOf(r.startContainer) ||
        !!cellOf(r.endContainer);
      if (!inCodeOrTable && paper.contains(r.startContainer) && paper.contains(r.endContainer)) {
        const selBlks = selectedBlocks();
        const firstBlk = selBlks[0];
        if (firstBlk && selBlks.every((b) => !isNonTextBlock(b))) {
          const selectedText =
            selBlks.length > 1
              ? selBlks.map(collectCodeFromPlainSibling).join("\n")
              : stripZwsp(r.toString()).replace(/\u00A0/g, " ");
          commitSnapshot(false);
          const codeBlock = createCodeBlockElement(cleanLang, selectedText);
          if (selBlks.length > 1) {
            firstBlk.replaceWith(codeBlock);
            for (const extra of selBlks.slice(1)) extra.remove();
          } else {
            const fullText = collectCodeFromPlainSibling(firstBlk);
            if (selectedText.trim() === fullText.trim()) {
              firstBlk.replaceWith(codeBlock);
            } else {
              r.deleteContents();
              pruneEmptyInline(firstBlk);
              if (isBlockEmpty(firstBlk)) {
                firstBlk.replaceWith(codeBlock);
              } else {
                firstBlk.after(codeBlock);
              }
            }
          }
          finalizeCodeBlockInsertion(codeBlock, selectedText !== "");
          if (viewMode === "split") syncSourceFromPreviewNow();
          return;
        }
      }
    }

    commitSnapshot(false);
    const blk = activeBlock();
    const codeBlock = createCodeBlockElement(cleanLang, "");
    if (blk && isPlainParagraph(blk) && isBlockEmpty(blk)) {
      blk.replaceWith(codeBlock);
    } else if (blk && blk.parentElement === paper) {
      blk.after(codeBlock);
    } else {
      paper.appendChild(codeBlock);
    }
    finalizeCodeBlockInsertion(codeBlock, false);
    if (viewMode === "split") syncSourceFromPreviewNow();
  }

  function insertHr(): void {
    if (!guardWritablePreview()) return;
    flushPendingSnapshot();
    if (isUsingSource()) {
      const ed = ensureSourceEditor(getSourceText());
      insertSourceBlockSnippet(ed, "---");
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    focusAndRestore();
    commitSnapshot(false);
    const blk = activeBlock();
    const hr = createHrElement();
    if (blk && isPlainParagraph(blk) && isBlockEmpty(blk)) {
      blk.replaceWith(hr);
    } else if (blk && blk.parentElement === paper) {
      blk.after(hr);
    } else {
      paper.appendChild(hr);
    }
    const next = ensureFollowingEditableBlock(hr);
    renumberOrderedLists(paper);
    paper.focus({ preventScroll: true });
    placeCaret(next, false);
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  function insertTable(rows = 3, cols = 3): void {
    if (!guardWritablePreview()) return;
    flushPendingSnapshot();
    const rCount = Math.max(2, Math.floor(rows));
    const cCount = Math.max(1, Math.floor(cols));

    if (isUsingSource()) {
      const header = `| ${Array.from({ length: cCount }, (_, i) => `列 ${i + 1}`).join(" | ")} |`;
      const sep = `| ${Array.from({ length: cCount }, () => "---").join(" | ")} |`;
      const bodyRow = `| ${Array.from({ length: cCount }, () => "").join(" | ")} |`;
      const bodyLines = Array.from({ length: rCount - 1 }, () => bodyRow);
      const snippet = [header, sep, ...bodyLines].join("\n");
      const ed = ensureSourceEditor(getSourceText());
      insertSourceBlockSnippet(ed, snippet);
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    focusAndRestore();
    commitSnapshot(false);
    const blk = activeBlock();
    const table = createEmptyTableElement(rCount, cCount);
    if (blk && isPlainParagraph(blk) && isBlockEmpty(blk)) {
      blk.replaceWith(table);
    } else if (blk && blk.parentElement === paper) {
      blk.after(table);
    } else {
      paper.appendChild(table);
    }
    ensureFollowingEditableBlock(table);
    renumberOrderedLists(paper);

    const firstCell = table.rows[0]?.cells[0];
    if (firstCell) {
      paper.focus({ preventScroll: true });
      placeCaret(firstCell, false);
    }
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  function tableOp(op: "addRow" | "addCol" | "delRow" | "delCol" | "delTable"): void {
    if (isUsingSource() || !guardWritablePreview()) return;
    flushPendingSnapshot();
    focusAndRestore();
    const cell = cellOf(activeNode());
    if (!cell) return;
    const tr = cell.closest("tr");
    const table = tr?.closest("table");
    if (!tr || !table || !paper.contains(table)) return;

    const colIdx = cell.cellIndex;
    const rowIdx = tr.rowIndex;
    commitSnapshot(false);

    if (op === "delTable") {
      removeBlockAndFocus(table, false);
    } else if (op === "addRow") {
      const cols = tr.cells.length || table.rows[0]?.cells.length || 1;
      const newTr = createTableBodyRow(table, cols);
      if (tr.parentElement?.tagName === "THEAD") {
        const tbody = table.tBodies[0] ?? table.appendChild(document.createElement("tbody"));
        tbody.insertBefore(newTr, tbody.firstChild);
      } else {
        tr.after(newTr);
      }
      const targetCell = newTr.cells[colIdx] ?? newTr.cells[0];
      if (targetCell) placeCaret(targetCell, false);
    } else if (op === "addCol") {
      for (const row of Array.from(table.rows)) {
        const isHead = row.parentElement?.tagName === "THEAD";
        const newCell = document.createElement(isHead ? "th" : "td");
        const ref = row.cells[colIdx];
        if (ref) ref.after(newCell);
        else row.appendChild(newCell);
      }
      const targetCell = tr.cells[colIdx + 1] ?? tr.cells[tr.cells.length - 1];
      if (targetCell) placeCaret(targetCell, false);
    } else if (op === "delRow") {
      if (table.rows.length <= 1) {
        removeBlockAndFocus(table, false);
      } else if (tr.parentElement?.tagName === "THEAD") {
        const tbody = table.tBodies[0];
        const firstBodyRow = tbody?.rows[0];
        if (firstBodyRow) {
          const promoted = document.createElement("tr");
          for (const td of Array.from(firstBodyRow.cells)) {
            const th = document.createElement("th");
            if (td.dataset.align) th.dataset.align = td.dataset.align;
            while (td.firstChild) th.appendChild(td.firstChild);
            promoted.appendChild(th);
          }
          tr.replaceWith(promoted);
          firstBodyRow.remove();
          const targetCell = promoted.cells[Math.min(colIdx, Math.max(0, promoted.cells.length - 1))];
          if (targetCell) placeCaret(targetCell, false);
        } else {
          removeBlockAndFocus(table, false);
        }
      } else {
        tr.remove();
        const nextRow = table.rows[Math.min(rowIdx, table.rows.length - 1)];
        const targetCell =
          nextRow?.cells[Math.min(colIdx, Math.max(0, nextRow.cells.length - 1))];
        if (targetCell) placeCaret(targetCell, false);
      }
    } else if (op === "delCol") {
      if (tr.cells.length <= 1) {
        removeBlockAndFocus(table, false);
      } else {
        for (const row of Array.from(table.rows)) {
          row.cells[colIdx]?.remove();
        }
        const targetCell = tr.cells[Math.min(colIdx, Math.max(0, tr.cells.length - 1))];
        if (targetCell) placeCaret(targetCell, false);
      }
    }

    if (op !== "delTable" && table.isConnected) {
      syncDomTableColumnHints(table);
    }
    renumberOrderedLists(paper);
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
  }

  /* ---- Smart Paste ---- */

  function insertPlainTextAtRange(range: Range, text: string): void {
    const sel = document.getSelection();
    if (!sel) return;
    if (!range.collapsed) range.deleteContents();
    const tn = document.createTextNode(text);
    range.insertNode(tn);
    const nr = document.createRange();
    nr.setStart(tn, tn.length);
    nr.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nr);
    syncTrackedSelection();
  }

  function pasteText(text: string): void {
    if (!guardWritablePreview()) return;
    flushPendingSnapshot();
    const normalized = text.replace(/\r\n|\r/g, "\n");

    if (isUsingSource()) {
      const ed = ensureSourceEditor(getSourceText());
      const [s, e] = ed.getSelectionRange();
      ed.replaceRange(s, e, normalized, "end");
      ed.focus();
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    focusAndRestore();
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!paper.contains(range.startContainer)) return;

    const codeBody = closestCodeBody(range.startContainer);
    if (codeBody) {
      commitSnapshot(false);
      insertPlainTextAtRange(range, normalized);
      syncCodeTrailingSentinel(codeBody);
      if (viewMode === "split") syncSourceFromPreviewNow();
      const md = commitSnapshot(true);
      clearStatsTimers();
      hooks.onMutate();
      emitStats(md);
      emitSelectionState();
      const cb = codeBody.closest(".md-code-block") as HTMLElement | null;
      scheduleCodeHighlight(cb ?? undefined);
      scheduleMermaidRender(cb ?? undefined, { immediate: true });
      return;
    }

    const pasteCell = cellOf(range.startContainer);
    if (pasteCell) {
      commitSnapshot(false);
      const cellText = normalized.replace(/\n+/g, " ");
      insertPlainTextAtRange(range, cellText);
      const tbl = pasteCell.closest("table");
      if (tbl) syncDomTableColumnHints(tbl);
      if (viewMode === "split") syncSourceFromPreviewNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    const blk = blockOf(range.startContainer, range.startOffset);
    if (!blk || isHrBlock(blk) || isCodeBlock(blk)) return;

    commitSnapshot(false);
    if (!range.collapsed) range.deleteContents();

    if (normalized.trim() === "") {
      insertPlainTextAtRange(range, normalized);
      if (viewMode === "split") syncSourceFromPreviewNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    const parsed = parseMarkdown(normalized);
    const firstParsed = parsed[0];

    // Single paragraph paste: insert rendered inlines inline at caret.
    if (parsed.length === 1 && firstParsed?.type === "paragraph") {
      const frag = document.createDocumentFragment();
      let lastNode: Node | null = null;
      for (const inline of firstParsed.inlines) {
        const dom = renderInlineNode(inline, resolveImgSrc);
        if (dom) {
          lastNode = dom;
          frag.appendChild(dom);
        }
      }
      range.insertNode(frag);
      if (lastNode) {
        const nr = document.createRange();
        if (lastNode.nodeType === Node.TEXT_NODE) {
          nr.setStart(lastNode, (lastNode as Text).length);
        } else {
          nr.setStartAfter(lastNode);
        }
        nr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nr);
        syncTrackedSelection();
      }
      normalizeDom(true);
      if (viewMode === "split") syncSourceFromPreviewNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return;
    }

    // Multi-block or structured block paste via DocumentFragment.
    const frag = document.createDocumentFragment();
    let lastRendered: HTMLElement | null = null;
    for (const b of parsed) {
      const el = renderBlock(b, resolveImgSrc);
      frag.appendChild(el);
      lastRendered = el;
    }

    const tailRange = document.createRange();
    tailRange.setStart(range.startContainer, range.startOffset);
    tailRange.setEnd(blk, blk.childNodes.length);
    const tailFrag = tailRange.extractContents();
    pruneEmptyInline(tailFrag);

    const replaceEmptyBlk = isPlainParagraph(blk) && isBlockEmpty(blk) && !hasMeaningfulContent(tailFrag);
    let insertAnchor: HTMLElement = lastRendered ?? blk;

    if (hasMeaningfulContent(tailFrag)) {
      if (lastRendered && !isNonTextBlock(lastRendered)) {
        lastRendered.appendChild(tailFrag);
      } else {
        const p = document.createElement("p");
        p.appendChild(tailFrag);
        frag.appendChild(p);
        insertAnchor = p;
      }
    }

    if (replaceEmptyBlk) {
      blk.replaceWith(frag);
    } else {
      blk.after(frag);
    }

    if (isNonTextBlock(insertAnchor)) {
      ensureFollowingEditableBlock(insertAnchor);
    }

    renumberOrderedLists(paper);
    const focusEl = isCodeBlock(insertAnchor)
      ? (insertAnchor.querySelector(".md-code-body") as HTMLElement | null) ?? insertAnchor
      : insertAnchor.tagName === "TABLE"
        ? ((insertAnchor as HTMLTableElement).rows[0]?.cells[0] ?? insertAnchor)
        : insertAnchor;
    focusEditableTarget(focusEl);
    placeCaret(focusEl, true);

    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
    scheduleCodeHighlight();
    scheduleMermaidRender(undefined, { immediate: true });
  }

  function applyMarkdownContent(
    targetMd: string,
    seedMd: string,
    opts: { scrollToEnd: boolean; flashLast: boolean }
  ): void {
    clearStatsTimers();
    clearSplitSyncTimers();

    if (largeMode) {
      largeSourceText = targetMd;
      largeRawBlocks = splitRawMarkdownBlocks(targetMd);
      if (sourceEditor) {
        sourceEditor.setText(targetMd, { silent: true });
        if (opts.scrollToEnd) {
          sourceEditor.requestMeasure();
          sourceEditor.setScrollTop(Number.MAX_SAFE_INTEGER);
        }
      }
      if (virtualPreview) {
        virtualPreview.updateMarkdown(targetMd, largeRawBlocks);
        if (opts.scrollToEnd) {
          scroll.scrollTop = scroll.scrollHeight;
          virtualPreview.renderNow();
        }
      }
      emitAllChangeHooks(targetMd);
      return;
    }

    if (viewMode === "source") {
      const ed = ensureSourceEditor(seedMd);
      flushPendingSnapshot();
      commitSnapshot(false);
      ed.setText(targetMd, { silent: true });
      if (opts.scrollToEnd) {
        ed.requestMeasure();
        ed.setScrollTop(Number.MAX_SAFE_INTEGER);
      }
      commitSnapshot(true);
      emitAllChangeHooks(targetMd);
      return;
    }

    flushPendingSnapshot();
    commitSnapshot(false);
    marks = [];
    activeMarkIdx = -1;
    lastRange = null;
    lastBlock = null;
    renderBlocksToPaper(parseMarkdown(targetMd));
    if (viewMode === "split" && sourceEditor) {
      sourceEditor.setText(targetMd, { silent: true });
      if (opts.scrollToEnd) {
        sourceEditor.requestMeasure();
        sourceEditor.setScrollTop(Number.MAX_SAFE_INTEGER);
      }
    }
    commitSnapshot(true);
    emitAllChangeHooks(targetMd);
    if (opts.scrollToEnd) {
      if (viewMode === "split") armIgnoreScroll("both");
      scroll.scrollTop = scroll.scrollHeight;
    }
    if (opts.flashLast) {
      const lastEl = paper.lastElementChild;
      if (lastEl instanceof HTMLElement) {
        triggerFlash(lastEl);
      }
    }
  }

  function appendMarkdown(snippet: string): { undo: () => void } {
    if (destroyed) return { undo: () => {} };
    const prevMd = collect();
    const nextMd =
      prevMd.trim().length === 0
        ? snippet
        : `${prevMd.replace(/[ \t\r\n]+$/, "")}\n\n${snippet}`;
    applyMarkdownContent(nextMd, prevMd, { scrollToEnd: true, flashLast: true });
    const afterMd = collect();
    return {
      undo: () => {
        if (destroyed) return;
        const cur = collect();
        if (cur !== nextMd && cur !== afterMd) return;
        applyMarkdownContent(prevMd, cur, { scrollToEnd: false, flashLast: false });
      },
    };
  }

  /* ---- Select All / Scroll To / Focus ---- */

  function selectAll(): void {
    if (isUsingSource()) {
      ensureSourceEditor(getSourceText()).selectAll();
      emitSelectionState();
      return;
    }
    if (largeMode) {
      virtualPreview?.selectAll();
      emitSelectionState();
      return;
    }

    const activeBody = closestCodeBody(document.activeElement);
    if (activeBody && !isCodeBodyEmpty(activeBody)) {
      const sel = document.getSelection();
      if (!sel) return;
      const r = document.createRange();
      r.selectNodeContents(activeBody);
      sel.removeAllRanges();
      sel.addRange(r);
      syncTrackedSelection();
      emitSelectionState();
      return;
    }

    paper.focus({ preventScroll: true });
    const sel = document.getSelection();
    if (!sel) return;
    const r = document.createRange();
    r.selectNodeContents(paper);
    sel.removeAllRanges();
    sel.addRange(r);
    syncTrackedSelection();
    emitSelectionState();
  }

  function triggerFlash(target: HTMLElement): void {
    if (flashEl) flashEl.classList.remove("md-flash");
    clearTimeout(flashTimer);
    target.classList.remove("md-flash");
    void target.offsetWidth;
    target.classList.add("md-flash");
    flashEl = target;
    flashTimer = window.setTimeout(() => {
      target.classList.remove("md-flash");
      if (flashEl === target) flashEl = null;
    }, FLASH_DURATION_MS);
  }

  function scrollToBlock(blockIndex: number): void {
    if (largeMode) {
      const raw = largeRawBlocks[blockIndex];
      if (viewMode === "source") {
        if (!raw) return;
        const ed = ensureSourceEditor(getSourceText());
        ed.scrollToOffset(raw.startOffset, raw.endOffset);
        ed.focus();
        triggerFlash(ed.getScrollDOM());
        return;
      }
      if (viewMode === "split") {
        armIgnoreScroll("both", 450);
        if (raw) {
          const ed = ensureSourceEditor(getSourceText());
          ed.scrollToOffset(raw.startOffset, raw.endOffset);
        }
        virtualPreview?.scrollToBlock(blockIndex, { flash: true });
        return;
      }
      virtualPreview?.scrollToBlock(blockIndex, { flash: true });
      return;
    }

    if (viewMode === "source") {
      const ed = ensureSourceEditor(getSourceText());
      const hit = findSourceLineRange(ed.getText(), blockIndex);
      if (!hit) return;
      ed.scrollToOffset(hit.start, hit.end);
      ed.focus();
      triggerFlash(ed.getScrollDOM());
      return;
    }

    if (viewMode === "split") {
      armIgnoreScroll("both", 450);
      const ed = ensureSourceEditor(getSourceText());
      const hit = findSourceLineRange(ed.getText(), blockIndex);
      if (hit) {
        ed.scrollToOffset(hit.start, hit.end);
      }
      const target = paper.children[blockIndex];
      if (target instanceof HTMLElement) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        triggerFlash(target);
      } else if (hit) {
        triggerFlash(ed.getScrollDOM());
      }
      return;
    }

    const target = paper.children[blockIndex];
    if (!(target instanceof HTMLElement)) return;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    triggerFlash(target);
  }

  function focus(): void {
    focusAndRestore();
    emitSelectionState();
  }

  /* ---- Find & Replace ---- */

  function unwrapMarks(): void {
    const active = paper.querySelectorAll("mark.md-find");
    if (active.length === 0 && marks.length === 0) return;
    const parents = new Set<Node>();
    for (const mark of Array.from(active)) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parents.add(parent);
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
    }
    for (const parent of parents) parent.normalize();
    marks = [];
    activeMarkIdx = -1;
  }

  function clear(): void {
    lastQuery = "";
    sourceEditor?.clearFind();
    if (largeMode) {
      virtualPreview?.clearFind();
      return;
    }
    if (isUsingSource()) {
      unwrapMarks();
      syncPaperSelectionHighlight();
      return;
    }
    withPreservedCaret(unwrapMarks);
    syncPaperSelectionHighlight();
  }

  function find(query: string, matchCase: boolean): number {
    lastQuery = query;
    lastMatchCase = matchCase;
    if (isUsingSource()) {
      unwrapMarks();
      syncPaperSelectionHighlight();
      return ensureSourceEditor(getSourceText()).find(query, matchCase);
    }
    if (largeMode) {
      return virtualPreview ? virtualPreview.find(query, matchCase) : 0;
    }

    let count = 0;
    withPreservedCaret(() => {
      unwrapMarks();
      if (!query) return;

      const textNodes: Text[] = [];
      const walker = document.createTreeWalker(paper, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const tn = node as Text;
        if (
          tn.length > 0 &&
          tn.nodeValue !== "\u200B" &&
          !tn.parentElement?.closest(".md-code-head, .md-mermaid-stage")
        ) {
          textNodes.push(tn);
        }
        node = walker.nextNode();
      }

      const needle = matchCase ? query : query.toLowerCase();
      for (const tn of textNodes) {
        const text = tn.nodeValue ?? "";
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
          mark.className = "md-find";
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
    if (isUsingSource()) {
      sourceEditor?.goto(index);
      return;
    }
    if (largeMode) {
      virtualPreview?.goto(index);
      return;
    }

    if (activeMarkIdx >= 0) {
      marks[activeMarkIdx]?.classList.remove("md-find-active");
    }
    if (index < 0 || index >= marks.length) {
      activeMarkIdx = -1;
      return;
    }
    const mark = marks[index];
    if (!mark || !paper.contains(mark)) {
      activeMarkIdx = -1;
      return;
    }
    activeMarkIdx = index;
    const mermaidCb = mark.closest(".md-code-block.md-mermaid-block");
    if (mermaidCb) revealMermaidSource(mermaidCb);
    mark.classList.add("md-find-active");
    mark.scrollIntoView({ block: "center", inline: "nearest" });
  }

  function replace(index: number, replacement: string): number {
    if (!guardWritablePreview()) return 0;
    flushPendingSnapshot();
    if (isUsingSource()) {
      commitSnapshot(false);
      const count = ensureSourceEditor(getSourceText()).replace(index, replacement);
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      return count;
    }

    const mark = marks[index];
    if (!mark || !mark.parentNode) return marks.length;
    const touchedCb = mark.closest(".md-code-block") as HTMLElement | null;
    commitSnapshot(false);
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
        marks[activeMarkIdx]?.classList.remove("md-find-active");
      }
      mark.replaceWith(document.createTextNode(replacement));
      parent.normalize();
      marks.splice(index, 1);
      activeMarkIdx = -1;
    });

    const count = canIncremental ? marks.length : find(lastQuery, lastMatchCase);
    if (touchedCb) scheduleMermaidRender(touchedCb, { immediate: true });
    syncPaperSelectionHighlight();
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
    return count;
  }

  function replaceAll(replacement: string): number {
    if (!guardWritablePreview()) return 0;
    flushPendingSnapshot();
    if (isUsingSource()) {
      commitSnapshot(false);
      const count = ensureSourceEditor(getSourceText()).replaceAll(replacement);
      if (count > 0) {
        if (viewMode === "split") syncPreviewFromSourceNow();
        const md = commitSnapshot(true);
        emitAllChangeHooks(md);
      }
      return count;
    }

    const count = marks.length;
    if (count === 0) return 0;
    const touchedCbs = new Set<HTMLElement>();
    commitSnapshot(false);
    withPreservedCaret(() => {
      const parents = new Set<Node>();
      for (const mark of marks) {
        const cb = mark.closest(".md-code-block") as HTMLElement | null;
        if (cb) touchedCbs.add(cb);
        const parent = mark.parentNode;
        if (!parent) continue;
        parents.add(parent);
        mark.replaceWith(document.createTextNode(replacement));
      }
      for (const parent of parents) parent.normalize();
      marks = [];
      activeMarkIdx = -1;
    });
    for (const cb of touchedCbs) {
      scheduleMermaidRender(cb, { immediate: true });
    }
    syncPaperSelectionHighlight();
    if (viewMode === "split") syncSourceFromPreviewNow();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
    return count;
  }

  /* ---- Event handlers ---- */

  function onCompositionStart(): void {
    composing = true;
  }

  function runInputTriggersIfCollapsed(): boolean {
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed || !paper.contains(sel.anchorNode)) {
      return false;
    }
    const range = sel.getRangeAt(0);
    if (closestCodeBody(range.startContainer)) return false;
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      const tn = range.startContainer as Text;
      const cleanOff = cleanZwspInActiveTextNode(tn, range.startOffset);
      const refreshedRange = sel.rangeCount > 0 ? sel.getRangeAt(0) : range;
      const blk = blockOf(refreshedRange.startContainer, refreshedRange.startOffset);
      if (blk && tryBlockInputTrigger(blk, refreshedRange)) {
        return true;
      }
      if (tryInlineInputTrigger(tn, cleanOff)) {
        return true;
      }
      return false;
    }
    const blk = blockOf(range.startContainer, range.startOffset);
    return !!(blk && tryBlockInputTrigger(blk, range));
  }

  function onCompositionEnd(): void {
    composing = false;
    dirtySinceSnapshot = true;
    const activeBody = closestCodeBody(document.activeElement);
    if (activeBody) {
      syncCodeTrailingSentinel(activeBody);
      syncTrackedSelection();
      scheduleSnapshotCommit();
      scheduleWysiwygStatsAndOutline(true);
      scheduleSelectionState();
      const cb = activeBody.closest(".md-code-block") as HTMLElement | null;
      scheduleCodeHighlight(cb ?? undefined);
      scheduleMermaidRender(cb ?? undefined);
      if (viewMode === "split") scheduleSplitSourceSync();
      return;
    }
    normalizeDom(true);
    if (runInputTriggersIfCollapsed()) {
      if (viewMode === "split") scheduleSplitSourceSync();
      return;
    }
    const compCell = cellOf(activeNode());
    const compTable = compCell?.closest("table");
    if (compTable) syncDomTableColumnHints(compTable);
    syncTrackedSelection();
    scheduleSnapshotCommit();
    scheduleWysiwygStatsAndOutline(false);
    scheduleSelectionState();
    if (viewMode === "split") scheduleSplitSourceSync();
  }

  function onPaperInput(e: Event): void {
    const target = e.target as HTMLElement | null;

    // Language input inside `.md-code-block`
    if (target instanceof HTMLInputElement && target.classList.contains("md-code-lang")) {
      const cb = target.closest(".md-code-block") as HTMLElement | null;
      if (cb) {
        dirtySinceSnapshot = true;
        cb.dataset.lang = target.value.trim();
        paperCache?.invalidateBlock(cb);
        scheduleCodeHighlight(cb);
        scheduleMermaidRender(cb, { immediate: true });
        hooks.onMutate();
        if (langSnapshotTimer) clearTimeout(langSnapshotTimer);
        langSnapshotTimer = window.setTimeout(() => {
          langSnapshotTimer = 0;
          if (!destroyed) {
            const md = commitSnapshot(true);
            emitStats(md);
          }
        }, DEBOUNCE_INPUT_MS);
        if (viewMode === "split") scheduleSplitSourceSync();
      }
      return;
    }

    // Edits inside `.md-code-body`
    const cbBody = closestCodeBody(target);
    if (cbBody) {
      dirtySinceSnapshot = true;
      syncCodeTrailingSentinel(cbBody);
      syncTrackedSelection();
      scheduleSnapshotCommit();
      hooks.onMutate();
      scheduleWysiwygStatsAndOutline(true);
      scheduleSelectionState();
      const cb = cbBody.closest(".md-code-block") as HTMLElement | null;
      scheduleCodeHighlight(cb ?? undefined);
      scheduleMermaidRender(cb ?? undefined);
      if (viewMode === "split") scheduleSplitSourceSync();
      return;
    }

    const prevBlk = lastBlock;
    dirtySinceSnapshot = true;
    if (!composing) {
      normalizeDom(false, prevBlk);
      if (runInputTriggersIfCollapsed()) {
        if (viewMode === "split") scheduleSplitSourceSync();
        return;
      }
    }

    const inputCell = cellOf(target ?? activeNode());
    const inputTable = inputCell?.closest("table");
    if (inputTable) syncDomTableColumnHints(inputTable);
    syncTrackedSelection();
    scheduleSnapshotCommit();
    hooks.onMutate();
    scheduleWysiwygStatsAndOutline(false);
    scheduleSelectionState();
    if (viewMode === "split") scheduleSplitSourceSync();
  }

  function handleCodeBodyKeyDown(e: KeyboardEvent, codeBody: HTMLElement): boolean {
    const codeBlock = codeBody.closest(".md-code-block") as HTMLElement | null;
    if (!codeBlock) return false;
    const mod = e.metaKey || e.ctrlKey;

    if (mod && !e.altKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) redo();
      else undo();
      return true;
    }
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "y") {
      e.preventDefault();
      e.stopPropagation();
      redo();
      return true;
    }
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      e.stopPropagation();
      if (!isCodeBodyEmpty(codeBody)) {
        selectAll();
      } else {
        paper.focus({ preventScroll: true });
        const sel = document.getSelection();
        if (sel) {
          const r = document.createRange();
          r.selectNodeContents(paper);
          sel.removeAllRanges();
          sel.addRange(r);
          syncTrackedSelection();
          emitSelectionState();
        }
      }
      return true;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      armSuppressEnterBeforeInput();
      if (mod) {
        const next = ensureFollowingEditableBlock(codeBlock);
        paper.focus({ preventScroll: true });
        placeCaret(next, false);
        emitSelectionState();
        return true;
      }
      flushPendingSnapshot();
      commitSnapshot(false);
      const sel = document.getSelection();
      if (sel && sel.rangeCount > 0) {
        const r = sel.getRangeAt(0);
        if (codeBody.contains(r.startContainer)) {
          insertPlainTextAtRange(r, "\n");
        }
      }
      syncCodeTrailingSentinel(codeBody);
      const md = commitSnapshot(true);
      hooks.onMutate();
      emitStats(md);
      emitSelectionState();
      scheduleCodeHighlight(codeBlock);
      scheduleMermaidRender(codeBlock);
      if (viewMode === "split") scheduleSplitSourceSync();
      return true;
    }

    if (e.key === "ArrowDown" && !mod && !e.altKey && !e.shiftKey) {
      const sel = document.getSelection();
      if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
        const r = sel.getRangeAt(0);
        if (isCaretAtCodeBodyEnd(codeBody, r)) {
          e.preventDefault();
          e.stopPropagation();
          const next = ensureFollowingEditableBlock(codeBlock);
          paper.focus({ preventScroll: true });
          placeCaret(next, false);
          emitSelectionState();
          return true;
        }
      }
    }

    if (e.key === "ArrowUp" && !mod && !e.altKey && !e.shiftKey) {
      const sel = document.getSelection();
      if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
        const r = sel.getRangeAt(0);
        if (isCaretAtCodeBodyStart(codeBody, r)) {
          e.preventDefault();
          e.stopPropagation();
          const prev = codeBlock.previousElementSibling;
          if (prev instanceof HTMLElement) {
            if (isCodeBlock(prev)) {
              focusCodeBody(prev, true);
            } else if (prev.tagName === "TABLE") {
              const tbl = prev as HTMLTableElement;
              const lastRow = tbl.rows[tbl.rows.length - 1];
              const lastCell = lastRow?.cells[Math.max(0, lastRow.cells.length - 1)];
              if (lastCell) {
                paper.focus({ preventScroll: true });
                placeCaret(lastCell, true);
              }
            } else {
              paper.focus({ preventScroll: true });
              placeCaret(prev, true);
            }
            emitSelectionState();
          } else {
            const langInput = codeBlock.querySelector("input.md-code-lang") as HTMLInputElement | null;
            langInput?.focus({ preventScroll: true });
          }
          return true;
        }
      }
    }

    if (e.key === "Backspace" && !mod && !e.altKey && !e.shiftKey) {
      const sel = document.getSelection();
      if (sel && sel.rangeCount > 0 && sel.isCollapsed && isCodeBodyEmpty(codeBody)) {
        e.preventDefault();
        e.stopPropagation();
        flushPendingSnapshot();
        commitSnapshot(false);
        const p = document.createElement("p");
        codeBlock.replaceWith(p);
        renumberOrderedLists(paper);
        paper.focus({ preventScroll: true });
        placeCaret(p, false);
        const md = commitSnapshot(true);
        emitAllChangeHooks(md);
        scheduleCodeHighlight();
        scheduleMermaidRender(undefined, { immediate: true });
        if (viewMode === "split") scheduleSplitSourceSync();
        return true;
      }
    }

    if (e.key === "Tab" && !mod && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      flushPendingSnapshot();
      commitSnapshot(false);

      const sel = document.getSelection();
      if (!sel || sel.rangeCount === 0) return true;
      const r = sel.getRangeAt(0);
      if (!codeBody.contains(r.startContainer)) return true;

      const text = collectCodeBody(codeBody);
      const startOff = charOffsetIn(codeBody, r.startContainer, r.startOffset);
      const endOff = charOffsetIn(codeBody, r.endContainer, r.endOffset);

      if (r.collapsed && !e.shiftKey) {
        const nextText = `${text.slice(0, startOff)}  ${text.slice(startOff)}`;
        codeBody.textContent = nextText;
        syncCodeTrailingSentinel(codeBody);
        const pos = resolveCharOffset(codeBody, startOff + 2);
        const nr = document.createRange();
        nr.setStart(pos.node, pos.offset);
        nr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nr);
        syncTrackedSelection();
      } else {
        const res = indentLinesInText(text, startOff, endOff, e.shiftKey);
        codeBody.textContent = `${text.slice(0, res.lineStart)}${res.updatedChunk}${text.slice(res.lineEnd)}`;
        syncCodeTrailingSentinel(codeBody);
        const pStart = resolveCharOffset(codeBody, res.newStart);
        const pEnd = resolveCharOffset(codeBody, res.newEnd);
        const nr = document.createRange();
        nr.setStart(pStart.node, pStart.offset);
        nr.setEnd(pEnd.node, pEnd.offset);
        sel.removeAllRanges();
        sel.addRange(nr);
        syncTrackedSelection();
      }

      const md = commitSnapshot(true);
      hooks.onMutate();
      emitStats(md);
      emitSelectionState();
      scheduleCodeHighlight(codeBlock);
      scheduleMermaidRender(codeBlock);
      if (viewMode === "split") scheduleSplitSourceSync();
      return true;
    }

    return false;
  }

  function handleShortcutKeyDown(e: KeyboardEvent): boolean {
    if (e.isComposing || composing) return false;
    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return false;
    const k = e.key.toLowerCase();

    if (e.altKey && !e.shiftKey && (k === "m" || e.code === "KeyM")) {
      e.preventDefault();
      e.stopPropagation();
      toggleSourceMode();
      return true;
    }
    if (e.altKey && !e.shiftKey && (k === "p" || e.code === "KeyP")) {
      e.preventDefault();
      e.stopPropagation();
      toggleSplitPreview();
      return true;
    }
    if (e.altKey && !e.shiftKey && (k === "t" || e.code === "KeyT")) {
      e.preventDefault();
      e.stopPropagation();
      insertTable(3, 3);
      return true;
    }
    if (e.altKey) return false;

    if (k === "z") {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) redo();
      else undo();
      return true;
    }
    if (k === "y" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      redo();
      return true;
    }
    if (k === "b" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      toggleInline("bold");
      return true;
    }
    if (k === "i" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      toggleInline("italic");
      return true;
    }
    if (k === "x" && e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      toggleInline("strike");
      return true;
    }
    if (k === "e" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      toggleInline("code");
      return true;
    }
    if (k === "k" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      void promptAndInsertLink();
      return true;
    }
    return false;
  }

  function insertSoftBreak(sel: Selection, range: Range): void {
    flushPendingSnapshot();
    commitSnapshot(false);
    if (!range.collapsed) range.deleteContents();
    const br = document.createElement("br");
    const zwsp = document.createTextNode("\u200B");
    range.insertNode(zwsp);
    range.insertNode(br);
    const nr = document.createRange();
    nr.setStart(zwsp, 1);
    nr.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nr);
    syncTrackedSelection();
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
    if (viewMode === "split") scheduleSplitSourceSync();
  }

  function handleTableEnter(e: KeyboardEvent, sel: Selection, range: Range, cell: HTMLTableCellElement): void {
    const tr = cell.closest("tr");
    const table = tr?.closest("table");
    if (!tr || !table) return;
    e.preventDefault();
    if (e.shiftKey) {
      insertSoftBreak(sel, range);
      return;
    }
    const colIdx = cell.cellIndex;
    const rows = Array.from(table.rows);
    const nextRow = rows[rows.indexOf(tr) + 1];
    if (nextRow) {
      const targetCell = nextRow.cells[Math.min(colIdx, Math.max(0, nextRow.cells.length - 1))];
      if (targetCell) placeCaret(targetCell, false);
      emitSelectionState();
      return;
    }
    flushPendingSnapshot();
    commitSnapshot(false);
    const cols = tr.cells.length || table.rows[0]?.cells.length || 1;
    const newTr = createTableBodyRow(table, cols);
    const tbody = table.tBodies[0] ?? table.appendChild(document.createElement("tbody"));
    tbody.appendChild(newTr);
    syncDomTableColumnHints(table);
    const targetCell = newTr.cells[Math.min(colIdx, cols - 1)];
    if (targetCell) placeCaret(targetCell, false);
    const md = commitSnapshot(true);
    emitAllChangeHooks(md);
    if (viewMode === "split") scheduleSplitSourceSync();
  }

  function handlePaperEnter(e: KeyboardEvent, sel: Selection, range: Range): boolean {
    const cell = cellOf(range.startContainer);
    if (cell) {
      handleTableEnter(e, sel, range, cell);
      return true;
    }

    const blk = blockOf(range.startContainer, range.startOffset);
    if (!blk) return false;

    if (isHrBlock(blk)) {
      e.preventDefault();
      flushPendingSnapshot();
      commitSnapshot(false);
      const p = document.createElement("p");
      blk.after(p);
      renumberOrderedLists(paper);
      placeCaret(p, false);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      if (viewMode === "split") scheduleSplitSourceSync();
      return true;
    }

    // Enter triggers in plain `<p>` (code fence or HR)
    if (!e.shiftKey && isPlainParagraph(blk)) {
      const trimmed = blockPlainTextClean(blk);
      const atEndOrFull = range.collapsed && (isCaretAtEnd(range, blk) || trimmed !== "");
      if (atEndOrFull && isPlainFenceCandidate(blk)) {
        if (parseFenceCloseLine(trimmed) && tryFoldClosingFenceBlock(blk)) {
          e.preventDefault();
          if (viewMode === "split") scheduleSplitSourceSync();
          return true;
        }
        const open = parseFenceOpenLine(trimmed);
        if (open) {
          e.preventDefault();
          flushPendingSnapshot();
          commitSnapshot(false);

          const intermediate: HTMLElement[] = [];
          let closingBlk: HTMLElement | null = null;
          let cur = blk.nextElementSibling;
          for (let steps = 0; steps < 60 && cur; steps++) {
            if (!isPlainFenceCandidate(cur)) break;
            const curText = blockPlainTextClean(cur);
            const close = parseFenceCloseLine(curText);
            if (close && close.char === open.char && close.len >= open.len) {
              closingBlk = cur;
              break;
            }
            const curOpen = parseFenceOpenLine(curText);
            if (curOpen && curOpen.lang !== "") break;
            intermediate.push(cur);
            cur = cur.nextElementSibling;
          }

          const codeText = closingBlk
            ? intermediate.map(collectCodeFromPlainSibling).join("\n")
            : "";
          const codeBlock = createCodeBlockElement(open.lang, codeText);
          blk.replaceWith(codeBlock);
          if (closingBlk) {
            for (const sib of intermediate) sib.remove();
            closingBlk.remove();
          }

          finalizeCodeBlockInsertion(codeBlock, codeText !== "");
          if (viewMode === "split") scheduleSplitSourceSync();
          return true;
        }
        if (!blk.querySelector("code") && ENTER_HR_RE.test(trimmed)) {
          e.preventDefault();
          flushPendingSnapshot();
          commitSnapshot(false);
          const hr = createHrElement();
          blk.replaceWith(hr);
          const next = ensureFollowingEditableBlock(hr);
          renumberOrderedLists(paper);
          placeCaret(next, false);
          const md = commitSnapshot(true);
          emitAllChangeHooks(md);
          if (viewMode === "split") scheduleSplitSourceSync();
          return true;
        }
      }
    }

    // Headings: Enter at end creates a fresh `<p>`
    if (!e.shiftKey && HEADING_TAG_RE.test(blk.tagName) && isCaretAtEnd(range, blk)) {
      e.preventDefault();
      flushPendingSnapshot();
      commitSnapshot(false);
      const p = document.createElement("p");
      blk.after(p);
      renumberOrderedLists(paper);
      placeCaret(p, false);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      if (viewMode === "split") scheduleSplitSourceSync();
      return true;
    }

    // List item Enter
    if (!e.shiftKey && isListItem(blk)) {
      e.preventDefault();
      flushPendingSnapshot();
      commitSnapshot(false);
      if (isBlockEmpty(blk)) {
        const curLevel = clampLevel(parseInt(blk.dataset.level ?? "0", 10));
        if (curLevel > 0) {
          blk.dataset.level = String(curLevel - 1);
        } else {
          blk.classList.remove("md-li", "md-ul", "md-ol", "md-task");
          delete blk.dataset.level;
          delete blk.dataset.num;
          delete blk.dataset.checked;
        }
        renumberOrderedLists(paper);
        placeCaret(blk, false);
      } else {
        if (!range.collapsed) range.deleteContents();
        const afterR = document.createRange();
        afterR.setStart(range.endContainer, range.endOffset);
        afterR.setEnd(blk, blk.childNodes.length);
        const afterFrag = afterR.extractContents();
        pruneEmptyInline(afterFrag);

        const lk = listKindOfBlock(blk);
        const nextLi = document.createElement("p");
        nextLi.className = `md-li md-${lk === "none" ? "ul" : lk}`;
        nextLi.dataset.level = String(clampLevel(parseInt(blk.dataset.level ?? "0", 10)));
        if (lk === "task") nextLi.dataset.checked = "0";
        nextLi.appendChild(afterFrag);
        blk.after(nextLi);
        renumberOrderedLists(paper);
        placeCaret(nextLi, false);
      }
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      if (viewMode === "split") scheduleSplitSourceSync();
      return true;
    }

    // Blockquote Enter
    if (blk.classList.contains("md-quote")) {
      e.preventDefault();
      if (e.shiftKey) {
        insertSoftBreak(sel, range);
        return true;
      }
      flushPendingSnapshot();
      commitSnapshot(false);
      if (isBlockEmpty(blk)) {
        blk.classList.remove("md-quote");
        placeCaret(blk, false);
      } else {
        if (!range.collapsed) range.deleteContents();
        const afterR = document.createRange();
        afterR.setStart(range.endContainer, range.endOffset);
        afterR.setEnd(blk, blk.childNodes.length);
        const afterFrag = afterR.extractContents();
        pruneEmptyInline(afterFrag);
        const nextQ = document.createElement("p");
        nextQ.className = "md-quote";
        nextQ.appendChild(afterFrag);
        blk.after(nextQ);
        placeCaret(nextQ, false);
      }
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      if (viewMode === "split") scheduleSplitSourceSync();
      return true;
    }

    // Plain `<p>` Enter while caret is at end inside inline `<code>` or `<a>`
    if (
      !e.shiftKey &&
      isPlainParagraph(blk) &&
      isCaretAtEnd(range, blk) &&
      findInlineAncestor(range.startContainer, blk, ["CODE", "A"])
    ) {
      e.preventDefault();
      flushPendingSnapshot();
      commitSnapshot(false);
      const p = document.createElement("p");
      blk.after(p);
      placeCaret(p, false);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      if (viewMode === "split") scheduleSplitSourceSync();
      return true;
    }

    return false;
  }

  function handlePaperDeleteBackspace(e: KeyboardEvent, sel: Selection, range: Range): boolean {
    if (!range.collapsed) return false;

    // Step past standalone `\u200B` exit text node on Backspace so single Backspace deletes real text.
    const prevSibling = range.startContainer.previousSibling;
    if (
      e.key === "Backspace" &&
      range.startContainer.nodeType === Node.TEXT_NODE &&
      range.startContainer.nodeValue === "\u200B" &&
      range.startOffset === 1 &&
      prevSibling
    ) {
      const zwsp = range.startContainer as Text;
      const edge = findEdgeText(prevSibling, true);
      if (edge) {
        const nr = document.createRange();
        nr.setStart(edge, edge.length);
        nr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nr);
        zwsp.remove();
        syncTrackedSelection();
      }
    }

    const curRange = sel.getRangeAt(0);
    const blk = blockOf(curRange.startContainer, curRange.startOffset);
    if (blk && isHrBlock(blk)) {
      e.preventDefault();
      flushPendingSnapshot();
      commitSnapshot(false);
      removeBlockAndFocus(blk, e.key === "Backspace");
      renumberOrderedLists(paper);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      if (viewMode === "split") scheduleSplitSourceSync();
      return true;
    }

    if (e.key === "Backspace" && blk && !cellOf(curRange.startContainer) && isCaretAtStart(curRange, blk)) {
      if (HEADING_TAG_RE.test(blk.tagName) || blk.classList.contains("md-quote")) {
        e.preventDefault();
        flushPendingSnapshot();
        commitSnapshot(false);
        if (blk.classList.contains("md-quote")) {
          blk.classList.remove("md-quote");
          placeCaret(blk, false);
        } else {
          const p = replaceBlockTag(blk, "p");
          placeCaret(p, false);
        }
        const md = commitSnapshot(true);
        emitAllChangeHooks(md);
        if (viewMode === "split") scheduleSplitSourceSync();
        return true;
      }

      if (isListItem(blk)) {
        e.preventDefault();
        flushPendingSnapshot();
        commitSnapshot(false);
        const lvl = clampLevel(parseInt(blk.dataset.level ?? "0", 10));
        if (lvl > 0) {
          blk.dataset.level = String(lvl - 1);
        } else {
          blk.classList.remove("md-li", "md-ul", "md-ol", "md-task");
          delete blk.dataset.level;
          delete blk.dataset.num;
          delete blk.dataset.checked;
        }
        renumberOrderedLists(paper);
        placeCaret(blk, false);
        const md = commitSnapshot(true);
        emitAllChangeHooks(md);
        if (viewMode === "split") scheduleSplitSourceSync();
        return true;
      }

      const prev = blk.previousElementSibling;
      if (isPlainParagraph(blk) && isHrBlock(prev)) {
        e.preventDefault();
        flushPendingSnapshot();
        commitSnapshot(false);
        prev?.remove();
        renumberOrderedLists(paper);
        const md = commitSnapshot(true);
        emitAllChangeHooks(md);
        if (viewMode === "split") scheduleSplitSourceSync();
        return true;
      }

      if (prev && (isCodeBlock(prev) || prev.tagName === "TABLE")) {
        e.preventDefault();
        if (isBlockEmpty(blk)) {
          flushPendingSnapshot();
          commitSnapshot(false);
          removeBlockAndFocus(blk, true);
          renumberOrderedLists(paper);
          const md = commitSnapshot(true);
          emitAllChangeHooks(md);
          if (viewMode === "split") scheduleSplitSourceSync();
        } else if (isCodeBlock(prev)) {
          revealMermaidSource(prev);
          const body = prev.querySelector(".md-code-body") as HTMLElement | null;
          if (body) {
            body.focus({ preventScroll: true });
            placeCaret(body, true);
          }
        } else if (prev.tagName === "TABLE") {
          const tbl = prev as HTMLTableElement;
          const lastRow = tbl.rows[tbl.rows.length - 1];
          const lastCell = lastRow?.cells[Math.max(0, lastRow.cells.length - 1)];
          if (lastCell) placeCaret(lastCell, true);
        }
        return true;
      }
    }

    if (
      e.key === "Delete" &&
      blk &&
      isHrBlock(blk.nextElementSibling) &&
      !cellOf(curRange.startContainer) &&
      isCaretAtEnd(curRange, blk)
    ) {
      e.preventDefault();
      flushPendingSnapshot();
      commitSnapshot(false);
      blk.nextElementSibling?.remove();
      renumberOrderedLists(paper);
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
      if (viewMode === "split") scheduleSplitSourceSync();
      return true;
    }

    return false;
  }

  function handlePaperTab(e: KeyboardEvent, range: Range): void {
    const cell = cellOf(range.startContainer);
    if (cell) {
      e.preventDefault();
      const table = cell.closest("table");
      if (table && paper.contains(table)) {
        const cells = Array.from(table.rows).flatMap((r) => Array.from(r.cells));
        const idx = cells.indexOf(cell);
        if (idx >= 0) {
          const targetCell = cells[e.shiftKey ? idx - 1 : idx + 1];
          if (targetCell) {
            placeCaret(targetCell, true);
            emitSelectionState();
          } else if (!e.shiftKey && idx === cells.length - 1) {
            flushPendingSnapshot();
            commitSnapshot(false);
            const newTr = createTableBodyRow(table);
            const tbody = table.tBodies[0] ?? table.appendChild(document.createElement("tbody"));
            tbody.appendChild(newTr);
            syncDomTableColumnHints(table);
            const firstNew = newTr.cells[0];
            if (firstNew) placeCaret(firstNew, false);
            const md = commitSnapshot(true);
            emitAllChangeHooks(md);
            if (viewMode === "split") scheduleSplitSourceSync();
          }
        }
      }
      return;
    }

    if (selectedBlocks().some((b) => isListItem(b))) {
      e.preventDefault();
      changeIndent(e.shiftKey ? -1 : 1);
    }
  }

  function onPaperKeyPress(e: KeyboardEvent): void {
    if (suppressEnterBeforeInput && (e.key === "Enter" || e.charCode === 13)) {
      e.preventDefault();
    }
  }

  function onPaperBeforeInput(e: InputEvent): void {
    if (
      suppressEnterBeforeInput &&
      (e.inputType === "insertParagraph" ||
        e.inputType === "insertLineBreak" ||
        (e.inputType === "insertText" && (e.data === "\n" || e.data === "\r")))
    ) {
      e.preventDefault();
      clearSuppressEnterBeforeInput();
    }
  }

  function onPaperKeyUp(e: KeyboardEvent): void {
    if (e.key === "Enter") {
      clearSuppressEnterBeforeInput();
    }
  }

  function onPaperKeyDown(e: KeyboardEvent): void {
    clearSuppressEnterBeforeInput();
    if (e.isComposing || composing) return;

    const target = e.target as Node | null;
    if (target instanceof HTMLInputElement && target.classList.contains("md-code-lang")) {
      if (
        e.key === "Enter" ||
        e.key === "Escape" ||
        e.key === "ArrowDown" ||
        (e.key === "Tab" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey)
      ) {
        e.preventDefault();
        const cb = target.closest(".md-code-block");
        if (cb) {
          focusCodeBody(cb, false);
          emitSelectionState();
        }
      }
      return;
    }

    const cbBody = closestCodeBody(target ?? activeNode());
    if (cbBody && handleCodeBodyKeyDown(e, cbBody)) return;
    if (handleShortcutKeyDown(e)) return;

    if (paper.children.length === 0) {
      const p = document.createElement("p");
      paper.appendChild(p);
      placeCaret(p, false);
    }

    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!paper.contains(range.startContainer)) return;

    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === "Enter") {
      if (listKindOfBlock(blockOf(range.startContainer, range.startOffset)) === "task") {
        e.preventDefault();
        toggleTaskChecked();
      }
      return;
    }

    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && range.collapsed) {
      const blk = blockOf(range.startContainer, range.startOffset);
      if (blk && isHrBlock(blk)) {
        placeCaret(ensureFollowingEditableBlock(blk), false);
      }
    }

    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (handlePaperEnter(e, sel, range)) {
        armSuppressEnterBeforeInput();
      }
      return;
    }

    if ((e.key === "Backspace" || e.key === "Delete") && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      handlePaperDeleteBackspace(e, sel, range);
      return;
    }

    if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      handlePaperTab(e, range);
    }
  }

  function closestPaperAnchor(target: EventTarget | null): HTMLAnchorElement | null {
    const el =
      target instanceof Element
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
    const a = el?.closest("a") ?? null;
    return a && paper.contains(a) ? a : null;
  }

  function onPaperMouseDown(e: MouseEvent): void {
    if (e.button === 0 && (e.metaKey || e.ctrlKey) && closestPaperAnchor(e.target)) {
      e.preventDefault();
      return;
    }

    const target = e.target as Element | null;
    if (!target) return;

    // Task checkbox click detection
    const taskEl = target.closest("p.md-task") as HTMLElement | null;
    if (e.button === 0 && taskEl && paper.contains(taskEl)) {
      const rect = taskEl.getBoundingClientRect();
      const padLeft = parseFloat(getComputedStyle(taskEl).paddingLeft) || 0;
      const relX = e.clientX - rect.left;
      if (relX >= padLeft - 28 && relX <= padLeft - 2) {
        e.preventDefault();
        flushPendingSnapshot();
        commitSnapshot(false);
        taskEl.dataset.checked = taskEl.dataset.checked === "1" ? "0" : "1";
        const md = commitSnapshot(true);
        emitAllChangeHooks(md);
        if (viewMode === "split") scheduleSplitSourceSync();
        return;
      }
    }

    // Copy code block button
    const copyBtn = target.closest("button.md-code-copy") as HTMLButtonElement | null;
    if (e.button === 0 && copyBtn && paper.contains(copyBtn)) {
      e.preventDefault();
      e.stopPropagation();
      const cb = copyBtn.closest(".md-code-block");
      const body = cb?.querySelector(".md-code-body");
      const code = body ? collectCodeBody(body) : "";
      hooks.onCopyCode?.(code);
      copyBtn.textContent = "已复制";
      copyBtn.classList.add("copied");
      const timer = window.setTimeout(() => {
        copyTimers.delete(timer);
        if (!destroyed) {
          copyBtn.textContent = "复制";
          copyBtn.classList.remove("copied");
        }
      }, COPY_BADGE_MS);
      copyTimers.add(timer);
    }
  }

  function onPaperClick(e: MouseEvent): void {
    const a = closestPaperAnchor(e.target);
    if (a) {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) {
        const rawHref = (a.getAttribute("href") ?? "").trim();
        if (!rawHref) return;
        if (hooks.onOpenLink) {
          hooks.onOpenLink(rawHref, { inSplit: e.altKey });
        } else {
          const safe = sanitizeMdUrl(rawHref);
          if (safe !== "" && isHttpOrMailtoUrl(safe)) {
            window.open(safe, "_blank", "noopener,noreferrer");
          }
        }
      }
      return;
    }

    const target = e.target as Element | null;
    if (!target) return;

    // Clicking padding around `.md-code-pre` focuses `.md-code-body`
    const pre = target.closest(".md-code-pre");
    if (pre && target === pre) {
      const body = pre.querySelector(".md-code-body") as HTMLElement | null;
      if (body) {
        body.focus({ preventScroll: true });
        placeCaret(body, true);
        emitSelectionState();
      }
    }
  }

  function onScrollAreaMouseDown(e: MouseEvent): void {
    if (viewMode === "source" || e.button !== 0) return;
    const last = paper.lastElementChild as HTMLElement | null;
    const clickedScrollBg = e.target === scroll;
    const clickedBelowLast =
      e.target === paper && last !== null && e.clientY > last.getBoundingClientRect().bottom;
    if (!clickedScrollBg && !clickedBelowLast) return;

    e.preventDefault();
    if (!last || isNonTextBlock(last)) {
      const p = document.createElement("p");
      paper.appendChild(p);
      paper.focus({ preventScroll: true });
      placeCaret(p, false);
      emitSelectionState();
      return;
    }
    paper.focus({ preventScroll: true });
    placeCaret(last, true);
    emitSelectionState();
  }

  function onPaperPaste(e: ClipboardEvent): void {
    const target = e.target as Element | null;
    if (target instanceof HTMLInputElement && target.classList.contains("md-code-lang")) {
      return;
    }
    const imgFiles = extractClipboardImageFiles(e.clipboardData);
    if (imgFiles.length > 0 && hooks.onPasteImageFiles) {
      e.preventDefault();
      hooks.onPasteImageFiles(imgFiles);
      return;
    }
    const plain = e.clipboardData?.getData("text/plain");
    if (plain === undefined) return;
    e.preventDefault();
    pasteText(plain);
  }

  function onPaperMouseUp(): void {
    syncTrackedSelection();
    scheduleSelectionState();
  }

  function onSourceInput(): void {
    dirtySinceSnapshot = true;
    hooks.onMutate();
    if (viewMode === "split") {
      scheduleSplitPreviewSync();
    } else {
      scheduleSourceStatsAndOutline();
    }
    scheduleSnapshotCommit();
    scheduleSelectionState();
  }

  function onSourceEditorKeyDown(e: KeyboardEvent): boolean {
    if (e.isComposing || composing) return false;
    return handleShortcutKeyDown(e);
  }

  function onSourceFocusIn(): void {
    activeSplitSide = "source";
    if (viewMode === "split") {
      if (!largeMode && splitSourceSyncTimer !== 0) {
        syncSourceFromPreviewNow();
      }
      scheduleSelectionState();
    }
  }

  function onPaperFocusIn(): void {
    if (largeMode) return;
    activeSplitSide = "preview";
    if (viewMode === "split") {
      if (splitPreviewSyncTimer !== 0) {
        syncPreviewFromSourceNow();
      }
      syncTrackedSelection();
      scheduleSelectionState();
    }
  }

  function onSourcePaneScroll(): void {
    if (destroyed || viewMode !== "split") return;
    if (ignoreScrollSide === "source" || ignoreScrollSide === "both") return;
    scheduleScrollSync("source", getSourceScrollTarget());
  }

  function onPreviewPaneScroll(): void {
    if (destroyed || viewMode !== "split") return;
    if (ignoreScrollSide === "preview" || ignoreScrollSide === "both") return;
    scheduleScrollSync("preview");
  }

  function onSourceSelectionChange(): void {
    if (isUsingSource()) scheduleSelectionState();
  }

  function onDocumentSelectionChange(): void {
    if (viewMode === "source" || largeMode) return;
    if (viewMode === "split" && sourceEditor?.hasFocus()) {
      activeSplitSide = "source";
      scheduleSelectionState();
      return;
    }
    if (!isSelectionInPaper()) return;
    if (
      viewMode === "split" &&
      activeSplitSide === "source" &&
      !paper.contains(document.activeElement)
    ) {
      return;
    }
    syncTrackedSelection();
    scheduleSelectionState();
  }

  function onRootContextMenu(e: MouseEvent): void {
    const targetNode = e.target instanceof Node ? e.target : null;
    const inSourcePane =
      viewMode === "source" ||
      (viewMode === "split" &&
        ((targetNode !== null && sourceWrap.contains(targetNode)) ||
          (activeSplitSide === "source" && !(targetNode !== null && scroll.contains(targetNode)))));

    if (inSourcePane) {
      if (viewMode === "split") activeSplitSide = "source";
      const linkHref = sourceEditor?.getLinkAtCoords(e.clientX, e.clientY) ?? undefined;
      hooks.onContextMenu?.(e, {
        inTable: false,
        inCodeBlock: false,
        inTask: false,
        sourceMode: true,
        ...(linkHref ? { linkHref } : {}),
      });
      return;
    }
    if (viewMode === "split" && targetNode !== null && scroll.contains(targetNode)) {
      activeSplitSide = "preview";
    }
    const targetEl =
      targetNode instanceof Element
        ? targetNode
        : (targetNode?.parentElement ?? null);
    const anchor = targetEl?.closest("a") ?? null;
    const linkHref =
      anchor && scroll.contains(anchor)
        ? (anchor.getAttribute("href") ?? "").trim() || undefined
        : undefined;
    if (largeMode) {
      hooks.onContextMenu?.(e, {
        inTable: false,
        inCodeBlock: false,
        inTask: false,
        sourceMode: false,
        ...(linkHref ? { linkHref } : {}),
      });
      return;
    }
    const node = targetNode ?? activeNode();
    const blk = blockOf(node);
    hooks.onContextMenu?.(e, {
      inTable: !!cellOf(node),
      inCodeBlock: !!closestCodeBlock(node),
      inTask: listKindOfBlock(blk) === "task",
      sourceMode: false,
      ...(linkHref ? { linkHref } : {}),
    });
  }

  if (!largeMode) {
    paper.addEventListener("compositionstart", onCompositionStart);
    paper.addEventListener("compositionend", onCompositionEnd);
    paper.addEventListener("beforeinput", onPaperBeforeInput, true);
    paper.addEventListener("input", onPaperInput);
    paper.addEventListener("keydown", onPaperKeyDown);
    paper.addEventListener("keypress", onPaperKeyPress, true);
    paper.addEventListener("keyup", onPaperKeyUp, true);
    paper.addEventListener("mousedown", onPaperMouseDown);
    paper.addEventListener("click", onPaperClick);
    paper.addEventListener("paste", onPaperPaste);
    paper.addEventListener("mouseup", onPaperMouseUp);
    paper.addEventListener("focusin", onPaperFocusIn);
    scroll.addEventListener("mousedown", onScrollAreaMouseDown);
  }
  scroll.addEventListener("scroll", onPreviewPaneScroll);

  splitDivider.addEventListener("pointerdown", onDividerPointerDown);
  splitDivider.addEventListener("dblclick", onDividerDblClick);

  root.addEventListener("contextmenu", onRootContextMenu);
  document.addEventListener("selectionchange", onDocumentSelectionChange);

  emitStats(initialStatsMd);
  emitOutline();
  emitSelectionState();

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(flashTimer);
    clearSuppressEnterBeforeInput();
    clearSnapshotTimers();
    clearStatsTimers();
    clearSplitSyncTimers();
    clearScrollSyncState();
    stopDividerDrag();
    clearSelectionRaf();
    for (const t of Array.from(copyTimers)) {
      clearTimeout(t);
    }
    copyTimers.clear();
    if (flashEl) {
      flashEl.classList.remove("md-flash");
      flashEl = null;
    }

    if (!largeMode) {
      paper.removeEventListener("compositionstart", onCompositionStart);
      paper.removeEventListener("compositionend", onCompositionEnd);
      paper.removeEventListener("beforeinput", onPaperBeforeInput, true);
      paper.removeEventListener("input", onPaperInput);
      paper.removeEventListener("keydown", onPaperKeyDown);
      paper.removeEventListener("keypress", onPaperKeyPress, true);
      paper.removeEventListener("keyup", onPaperKeyUp, true);
      paper.removeEventListener("mousedown", onPaperMouseDown);
      paper.removeEventListener("click", onPaperClick);
      paper.removeEventListener("paste", onPaperPaste);
      paper.removeEventListener("mouseup", onPaperMouseUp);
      paper.removeEventListener("focusin", onPaperFocusIn);
      scroll.removeEventListener("mousedown", onScrollAreaMouseDown);
      unregisterCodeHighlightRoot(paper);
      unregisterMermaidRoot(paper);
    }
    scroll.removeEventListener("scroll", onPreviewPaneScroll);

    splitDivider.removeEventListener("pointerdown", onDividerPointerDown);
    splitDivider.removeEventListener("dblclick", onDividerDblClick);

    root.removeEventListener("contextmenu", onRootContextMenu);
    document.removeEventListener("selectionchange", onDocumentSelectionChange);

    sourceEditor?.destroy();
    sourceEditor = null;
    virtualPreview?.destroy();
    virtualPreview = null;
    paperCache?.destroy();
    paperCache = null;
    mdHistory?.clear();
    mdHistory = null;
    largeSourceText = "";
    largeRawBlocks = [];
    largeBanner?.remove();
    largeBanner = null;

    lastRange = null;
    lastBlock = null;
    lastEmittedFormatState = null;
    lastEmittedOutline = null;
    marks = [];
    activeMarkIdx = -1;
    cachedFenceDocRef = null;
    cachedFenceIntervals = [];
    root.remove();
    syncPaperSelectionHighlight();
  }

  return {
    collect,
    isSourceMode,
    setSourceMode,
    toggleSourceMode,
    getViewMode,
    setViewMode,
    toggleSplitPreview,
    isLargeFile,
    isSourceFocused: () => !!sourceEditor?.hasFocus(),
    getSelection: () => {
      if (viewMode === "source" || sourceEditor?.hasFocus()) {
        return sourceEditor?.getSelectedText() ?? "";
      }
      if (largeMode) {
        const virtualSel = virtualPreview?.getSelectionText() ?? "";
        if (virtualSel) return virtualSel;
      }
      const domSel = document.getSelection()?.toString() ?? "";
      if (domSel) return domSel;
      if (viewMode === "split") {
        return sourceEditor?.getSelectedText() ?? "";
      }
      return "";
    },
    replaceSelection: (text: string) => {
      if (!isUsingSource()) return;
      const ed = ensureSourceEditor(getSourceText());
      flushPendingSnapshot();
      commitSnapshot(false);
      ed.replaceSelection(text);
      if (viewMode === "split") syncPreviewFromSourceNow();
      const md = commitSnapshot(true);
      emitAllChangeHooks(md);
    },
    getScrollTop: () => {
      if (isUsingSource()) return sourceEditor?.getScrollTop() ?? 0;
      return scroll.scrollTop;
    },
    setScrollTop: (top: number) => {
      if (isUsingSource()) {
        sourceEditor?.setScrollTop(top);
        return;
      }
      scroll.scrollTop = Math.max(0, top);
      if (largeMode && viewMode !== "source") {
        virtualPreview?.renderNow();
      }
    },
    setBlock,
    toggleInline,
    insertLink,
    promptAndInsertLink,
    insertImage,
    insertImages,
    updateDocContext,
    toggleList,
    toggleTaskChecked,
    changeIndent,
    insertCodeBlock,
    insertHr,
    insertTable,
    tableOp,
    pasteText,
    appendMarkdown,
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
