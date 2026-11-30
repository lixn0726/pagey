import type { MdInline } from "./mdCodec";
import { extractInlinePlainText } from "./mdDomRenderer";

export type MdTableColKind = "compact" | "wide" | "empty";

export const TABLE_COMPACT_MAX_WIDTH = 14;

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0x3247) ||
    (cp >= 0x3250 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6b) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function isZeroWidthCodePoint(cp: number): boolean {
  return (
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0xfeff ||
    (cp >= 0xfe00 && cp <= 0xfe0f)
  );
}

function charVisualWidth(cp: number): number {
  if (isZeroWidthCodePoint(cp)) return 0;
  return isWideCodePoint(cp) ? 2 : 1;
}

class LineWidthAccumulator {
  maxWidth = 0;
  private curWidth = 0;
  private hasVisible = false;
  private pendingWs = 0;

  pushText(raw: string): void {
    for (const ch of raw) {
      if (ch === "\n") {
        this.flushLine();
        continue;
      }
      if (ch === "\r") continue;
      const cp = ch.codePointAt(0)!;
      if (isZeroWidthCodePoint(cp)) continue;
      if (ch === " " || ch === "\t" || ch === "\u00a0") {
        if (this.hasVisible) this.pendingWs += 1;
        continue;
      }
      this.curWidth += this.pendingWs + charVisualWidth(cp);
      this.pendingWs = 0;
      this.hasVisible = true;
    }
  }

  pushFixed(width: number): void {
    if (width <= 0) return;
    this.curWidth += this.pendingWs + width;
    this.pendingWs = 0;
    this.hasVisible = true;
  }

  flushLine(): void {
    if (this.curWidth > this.maxWidth) {
      this.maxWidth = this.curWidth;
    }
    this.curWidth = 0;
    this.hasVisible = false;
    this.pendingWs = 0;
  }

  finish(): number {
    this.flushLine();
    return this.maxWidth;
  }
}

export function measurePlainVisualWidth(text: string): number {
  const acc = new LineWidthAccumulator();
  acc.pushText(text);
  return acc.finish();
}

function walkInlines(acc: LineWidthAccumulator, inlines: readonly MdInline[]): void {
  for (const node of inlines) {
    switch (node.type) {
      case "text":
        acc.pushText(node.text);
        break;
      case "code": {
        const innerWidth = measurePlainVisualWidth(node.code);
        acc.pushFixed(innerWidth + 2);
        break;
      }
      case "bold":
      case "italic":
      case "strike":
      case "link":
        walkInlines(acc, node.children);
        break;
      case "image":
        acc.pushFixed(16);
        break;
      case "br":
        acc.flushLine();
        break;
    }
  }
}

export function measureInlinesVisualWidth(inlines: readonly MdInline[]): number {
  const acc = new LineWidthAccumulator();
  walkInlines(acc, inlines);
  return acc.finish();
}

export function classifyColumnWidths(colMaxWidths: readonly number[]): MdTableColKind[] {
  return colMaxWidths.map((w) => {
    if (w <= 0) return "empty";
    return w <= TABLE_COMPACT_MAX_WIDTH ? "compact" : "wide";
  });
}

export function classifyTableColumns(
  headers: readonly MdInline[][],
  rows: readonly MdInline[][][]
): MdTableColKind[] {
  const colCount = Math.max(1, headers.length);
  const maxWidths = new Array<number>(colCount).fill(0);

  for (let c = 0; c < headers.length; c++) {
    const w = measureInlinesVisualWidth(headers[c] ?? []);
    if (w > maxWidths[c]!) maxWidths[c] = w;
  }

  for (const row of rows) {
    for (let c = 0; c < colCount; c++) {
      const cell = row[c];
      if (!cell) continue;
      const w = measureInlinesVisualWidth(cell);
      if (w > maxWidths[c]!) maxWidths[c] = w;
    }
  }

  return classifyColumnWidths(maxWidths);
}

function walkDomCell(acc: LineWidthAccumulator, node: Node): void {
  if (node.nodeType === Node.TEXT_NODE) {
    acc.pushText(node.nodeValue ?? "");
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as HTMLElement;
  const tag = el.tagName;
  if (tag === "BR") {
    if (el.dataset.mdTrailing !== "1") acc.flushLine();
    return;
  }
  if (tag === "IMG") {
    acc.pushFixed(16);
    return;
  }
  if (tag === "CODE") {
    const innerWidth = measurePlainVisualWidth(extractInlinePlainText(el));
    acc.pushFixed(innerWidth + 2);
    return;
  }
  for (const child of Array.from(el.childNodes)) {
    walkDomCell(acc, child);
  }
}

function measureDomCellVisualWidth(cell: HTMLElement): number {
  const acc = new LineWidthAccumulator();
  for (const child of Array.from(cell.childNodes)) {
    walkDomCell(acc, child);
  }
  return acc.finish();
}

export function syncDomTableColumnHints(table: HTMLTableElement): void {
  const rows = Array.from(table.rows);
  if (rows.length === 0) return;

  let colCount = 1;
  for (const row of rows) {
    if (row.cells.length > colCount) colCount = row.cells.length;
  }

  const maxWidths = new Array<number>(colCount).fill(0);
  for (const row of rows) {
    for (let c = 0; c < row.cells.length; c++) {
      const cell = row.cells[c];
      if (!cell) continue;
      const w = measureDomCellVisualWidth(cell);
      if (w > maxWidths[c]!) maxWidths[c] = w;
    }
  }

  const kinds = classifyColumnWidths(maxWidths);
  for (const row of rows) {
    for (let c = 0; c < row.cells.length; c++) {
      const cell = row.cells[c];
      if (!cell) continue;
      const kind = kinds[c] ?? "empty";
      const desired = kind === "empty" ? undefined : kind;
      if (cell.dataset.col !== desired) {
        if (desired === undefined) {
          delete cell.dataset.col;
        } else {
          cell.dataset.col = desired;
        }
      }
    }
  }
}
