import {
  getHighlightApi,
  type HighlightRegistry,
  type StaticRangeCtor,
} from "./codeHighlight";

const HL_MD_SEL = "pagey-md-sel";
const HL_DOCX_SEL = "pagey-docx-sel";
const EXCLUDED_PARENT_SELECTOR = ".md-code-head, .md-mermaid-stage, button, input, textarea, select";
const MAX_SELECTION_RANGES = 8192;

let initialized = false;

function clearHighlights(registry: HighlightRegistry): void {
  registry.delete(HL_MD_SEL);
  registry.delete(HL_DOCX_SEL);
}

function hasNonZwspChars(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (text.charCodeAt(i) !== 0x200b) return true;
  }
  return false;
}

function isSelectableTextSlice(tn: Text, startOff: number, endOff: number): boolean {
  if (endOff <= startOff) return false;
  if (tn.parentElement?.closest(EXCLUDED_PARENT_SELECTOR)) return false;
  return hasNonZwspChars(tn.nodeValue ?? "", startOff, endOff);
}

function createTextRange(
  tn: Text,
  startOffset: number,
  endOffset: number,
  StaticRangeCtor: StaticRangeCtor | null
): AbstractRange {
  if (StaticRangeCtor) {
    return new StaticRangeCtor({
      startContainer: tn,
      startOffset,
      endContainer: tn,
      endOffset,
    });
  }
  const r = document.createRange();
  r.setStart(tn, startOffset);
  r.setEnd(tn, endOffset);
  return r;
}

function sliceSelectionToTextRanges(
  range: Range,
  StaticRangeCtor: StaticRangeCtor | null
): AbstractRange[] {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  if (startContainer === endContainer && startContainer.nodeType === Node.TEXT_NODE) {
    const tn = startContainer as Text;
    if (!isSelectableTextSlice(tn, startOffset, endOffset)) return [];
    return [createTextRange(tn, startOffset, endOffset, StaticRangeCtor)];
  }

  const out: AbstractRange[] = [];
  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  let cur = walker.nextNode();
  while (cur) {
    const tn = cur as Text;
    if (tn.length > 0) {
      if (range.comparePoint(tn, tn.length) < 0) {
        cur = walker.nextNode();
        continue;
      }
      if (range.comparePoint(tn, 0) > 0) {
        break;
      }
      const sOff = tn === startContainer ? startOffset : 0;
      const eOff = tn === endContainer ? endOffset : tn.length;
      if (isSelectableTextSlice(tn, sOff, eOff)) {
        out.push(createTextRange(tn, sOff, eOff, StaticRangeCtor));
        if (out.length >= MAX_SELECTION_RANGES) break;
      }
    }
    cur = walker.nextNode();
  }
  return out;
}

/**
 * Syncs the active DOM selection inside `.md-paper` or `.docx-paper` into
 * CSS Custom Highlight API ranges so WebKit renders glyph-hugging selections.
 */
export function syncPaperSelectionHighlight(): void {
  if (typeof document === "undefined") return;
  const api = getHighlightApi();
  if (!api) return;

  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    clearHighlights(api.registry);
    return;
  }

  try {
    const range = sel.getRangeAt(0);
    const anc = range.commonAncestorContainer;
    const ancEl = anc.nodeType === Node.ELEMENT_NODE ? (anc as Element) : anc.parentElement;
    const paper = ancEl?.closest(".md-paper, .docx-paper");
    if (
      !(paper instanceof HTMLElement) ||
      !paper.isConnected ||
      paper.closest(".hidden") ||
      paper.getClientRects().length === 0
    ) {
      clearHighlights(api.registry);
      return;
    }

    const activeEl = document.activeElement;
    if (
      (activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        activeEl instanceof HTMLSelectElement) &&
      paper.contains(activeEl)
    ) {
      clearHighlights(api.registry);
      return;
    }

    const ranges = sliceSelectionToTextRanges(range, api.StaticRangeCtor);
    if (ranges.length === 0) {
      clearHighlights(api.registry);
      return;
    }

    const isDocx = paper.classList.contains("docx-paper");
    const targetName = isDocx ? HL_DOCX_SEL : HL_MD_SEL;
    api.registry.delete(isDocx ? HL_MD_SEL : HL_DOCX_SEL);

    const hl = new api.HighlightCtor(...ranges) as { priority?: number };
    hl.priority = 2;
    api.registry.set(targetName, hl);
  } catch {
    clearHighlights(api.registry);
  }
}

/**
 * Enables tight glyph-only selection highlights when CSS.highlights is supported.
 */
export function initPaperSelectionHighlight(): void {
  if (initialized || typeof document === "undefined") return;
  const api = getHighlightApi();
  if (!api) return;
  initialized = true;
  document.documentElement.dataset.customSel = "1";
  document.addEventListener("selectionchange", syncPaperSelectionHighlight);
  document.addEventListener("focusin", syncPaperSelectionHighlight);
}
