import {
  registerCodeHighlightRoot,
  scheduleCodeHighlight,
  unregisterCodeHighlightRoot,
} from "./codeHighlight";
import {
  registerMermaidRoot,
  relayoutMermaidDiagrams,
  scheduleMermaidRender,
  unregisterMermaidRoot,
} from "./mdMermaid";
import {
  findRawBlockAtOffset,
  parseSingleRawBlock,
  sanitizeMdUrl,
  type RawMdBlock,
} from "./mdCodec";
import {
  collectCodeBody,
  isHttpOrMailtoUrl,
  renderBlock,
} from "./mdDomRenderer";
import type { MdOpenLinkOptions } from "./mdLinks";
import { syncPaperSelectionHighlight } from "./paperSelection";

export interface MdVirtualPreviewOptions {
  scrollEl: HTMLElement;
  initialMd: string;
  initialRawBlocks: RawMdBlock[];
  resolveImg: (raw: string) => string;
  onCopyCode?: (code: string) => void;
  onFlash?: (el: HTMLElement) => void;
  onOpenLink?: (href: string, opts?: MdOpenLinkOptions) => void;
}

export interface MdVirtualPreview {
  updateMarkdown(nextMd: string, nextRawBlocks: RawMdBlock[]): void;
  refreshImageUrls(resolveImg: (raw: string) => string): void;
  scrollToBlock(blockIndex: number, opts?: { flash?: boolean }): void;
  find(query: string, matchCase: boolean): number;
  goto(index: number): void;
  clearFind(): void;
  getSelectionText(): string;
  selectAll(): void;
  focus(): void;
  renderNow(): void;
  destroy(): void;
}

const OVERSCAN_PX = 900;
const COPY_BADGE_MS = 1400;

function estimateBlockHeight(md: string, raw: RawMdBlock): number {
  const charLen = Math.max(0, raw.endOffset - raw.startOffset);
  const lines = Math.max(1, raw.endLine - raw.startLine + 1);
  switch (raw.type) {
    case "heading": {
      const lvl = raw.headingLevel ?? 2;
      if (lvl === 1) return 68;
      if (lvl === 2) return 54;
      return 44;
    }
    case "hr":
      return 30;
    case "code":
      return 58 + Math.max(1, lines - 2) * 22;
    case "table":
      return 48 + Math.max(1, lines - 1) * 38;
    case "quote":
      return 34 + lines * 27;
    case "list_item":
      return 12 + Math.max(1, Math.ceil(charLen / 72)) * 27;
    case "paragraph":
      return 16 + Math.max(1, Math.ceil(charLen / 75)) * 27;
  }
}

export function createMdVirtualPreview(opts: MdVirtualPreviewOptions): MdVirtualPreview {
  const { scrollEl } = opts;
  let sourceMd = opts.initialMd;
  let rawBlocks = opts.initialRawBlocks;
  let resolveImg = opts.resolveImg;
  let destroyed = false;

  const paper = document.createElement("div");
  paper.className = "md-paper md-virtual-paper";
  paper.contentEditable = "false";
  paper.tabIndex = -1;

  const topSpacer = document.createElement("div");
  topSpacer.className = "md-virtual-spacer";
  topSpacer.setAttribute("aria-hidden", "true");

  const itemsEl = document.createElement("div");
  itemsEl.className = "md-virtual-items";

  const bottomSpacer = document.createElement("div");
  bottomSpacer.className = "md-virtual-spacer";
  bottomSpacer.setAttribute("aria-hidden", "true");

  paper.append(topSpacer, itemsEl, bottomSpacer);
  scrollEl.appendChild(paper);
  registerCodeHighlightRoot(itemsEl);

  let heights = new Float64Array(rawBlocks.length);
  let measured = new Uint8Array(rawBlocks.length);
  let offsets = new Float64Array(rawBlocks.length + 1);
  let dirtyOffsetFrom = 0;

  const mounted = new Map<number, HTMLElement>();
  let mountedStart = 0;
  let mountedEnd = -1;
  let scrollRafId = 0;
  let resizeRafId = 0;
  let lastClientWidth = paper.clientWidth || scrollEl.clientWidth;
  const copyTimers = new Set<number>();

  // Virtual Find state
  let findQuery = "";
  let findMatchCase = false;
  let matchBlockIndices: number[] = [];
  let matchLocalIndices: number[] = [];
  let activeMatchIdx = -1;

  function remeasureBlock(codeBlock: HTMLElement): void {
    if (destroyed) return;
    const wrapper = codeBlock.closest<HTMLElement>(".md-vblock");
    if (!wrapper) return;
    const idx = Number(wrapper.dataset.blockIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= rawBlocks.length) return;
    if (mounted.get(idx) !== wrapper) return;

    const h = wrapper.offsetHeight;
    if (h <= 0) return;
    const prev = heights[idx]!;
    measured[idx] = 1;
    if (Math.abs(h - prev) <= 0.5) return;

    const viewTop = scrollEl.scrollTop;
    const anchorBlock = findFirstBlockAtY(viewTop);
    const delta = h - prev;
    heights[idx] = h;
    dirtyOffsetFrom = Math.min(dirtyOffsetFrom, idx);
    ensureOffsetsUpTo(rawBlocks.length);

    topSpacer.style.height = `${offsets[mountedStart] ?? 0}px`;
    const totalHeight = offsets[rawBlocks.length] ?? 0;
    const afterEnd = mountedEnd >= 0 ? (offsets[mountedEnd + 1] ?? totalHeight) : 0;
    bottomSpacer.style.height = `${Math.max(0, totalHeight - afterEnd)}px`;

    if (idx < anchorBlock && viewTop > 0) {
      scrollEl.scrollTop = Math.max(0, viewTop + delta);
    }
  }

  registerMermaidRoot(itemsEl, { onHeightChange: remeasureBlock });

  function initEstimates(reuseHeights?: Float64Array, reuseMeasured?: Uint8Array): void {
    const count = rawBlocks.length;
    heights = new Float64Array(count);
    measured = new Uint8Array(count);
    offsets = new Float64Array(count + 1);
    for (let i = 0; i < count; i++) {
      if (reuseHeights && reuseMeasured && i < reuseHeights.length && reuseMeasured[i] === 1) {
        heights[i] = reuseHeights[i]!;
        measured[i] = 1;
      } else {
        heights[i] = estimateBlockHeight(sourceMd, rawBlocks[i]!);
      }
    }
    dirtyOffsetFrom = 0;
  }

  function ensureOffsetsUpTo(targetIdxInclusive: number): void {
    const limit = Math.min(rawBlocks.length, Math.max(0, targetIdxInclusive));
    if (dirtyOffsetFrom > limit) return;
    let acc = dirtyOffsetFrom === 0 ? 0 : offsets[dirtyOffsetFrom]!;
    offsets[dirtyOffsetFrom] = acc;
    for (let i = dirtyOffsetFrom; i < limit; i++) {
      acc += heights[i]!;
      offsets[i + 1] = acc;
    }
    dirtyOffsetFrom = limit + 1;
  }

  function findFirstBlockAtY(y: number): number {
    const n = rawBlocks.length;
    if (n === 0) return 0;
    ensureOffsetsUpTo(n);
    let lo = 0;
    let hi = n - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid + 1]! <= y) {
        ans = mid + 1;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return Math.min(ans, n - 1);
  }

  function findLastBlockAtY(y: number, minIdx: number): number {
    const n = rawBlocks.length;
    if (n === 0) return -1;
    ensureOffsetsUpTo(n);
    let lo = Math.max(0, minIdx);
    let hi = n - 1;
    let ans = lo;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid]! <= y) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function unwrapMarksInRoot(root: HTMLElement): void {
    const marks = root.querySelectorAll("mark.md-find");
    if (marks.length === 0) return;
    const parents = new Set<Node>();
    for (const mark of Array.from(marks)) {
      const p = mark.parentNode;
      if (!p) continue;
      parents.add(p);
      while (mark.firstChild) p.insertBefore(mark.firstChild, mark);
      p.removeChild(mark);
    }
    for (const p of parents) p.normalize();
  }

  function highlightMatchesInWrapper(
    wrapper: HTMLElement,
    blockIdx: number,
    query: string,
    matchCase: boolean,
    targetLocalIdx: number | null
  ): HTMLElement | null {
    if (!query) return null;
    const textNodes: Text[] = [];
    const walker = document.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT);
    let cur = walker.nextNode();
    while (cur) {
      const tn = cur as Text;
      if (
        tn.length > 0 &&
        tn.nodeValue !== "\u200B" &&
        !tn.parentElement?.closest(".md-code-head, .md-mermaid-stage")
      ) {
        textNodes.push(tn);
      }
      cur = walker.nextNode();
    }

    const needle = matchCase ? query : query.toLowerCase();
    const step = Math.max(1, query.length);
    let localCounter = 0;
    let activeEl: HTMLElement | null = null;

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
        if (targetLocalIdx !== null && localCounter === targetLocalIdx) {
          mark.classList.add("md-find-active");
          activeEl = mark;
        }
        mark.textContent = text.slice(pos, pos + query.length);
        frag.appendChild(mark);
        localCounter++;
        cursor = pos + step;
        pos = hay.indexOf(needle, cursor);
      }
      if (cursor < text.length) {
        frag.appendChild(document.createTextNode(text.slice(cursor)));
      }
      tn.replaceWith(frag);
    }

    // If raw markdown hit was inside syntax chars, fall back to activating first mark in that block.
    if (targetLocalIdx !== null && !activeEl && localCounter > 0) {
      const firstMark = wrapper.querySelector<HTMLElement>("mark.md-find");
      if (firstMark) {
        firstMark.classList.add("md-find-active");
        activeEl = firstMark;
      }
    }
    void blockIdx;
    return activeEl;
  }

  function applyFindToMounted(): HTMLElement | null {
    let activeEl: HTMLElement | null = null;
    const activeBlock = activeMatchIdx >= 0 ? matchBlockIndices[activeMatchIdx] : undefined;
    const activeLocal = activeMatchIdx >= 0 ? matchLocalIndices[activeMatchIdx] : undefined;

    for (const [idx, wrapper] of mounted) {
      unwrapMarksInRoot(wrapper);
      if (findQuery) {
        const targetLocal =
          activeBlock === idx && activeLocal !== undefined ? activeLocal : null;
        const hit = highlightMatchesInWrapper(
          wrapper,
          idx,
          findQuery,
          findMatchCase,
          targetLocal
        );
        if (hit) activeEl = hit;
      }
    }
    syncPaperSelectionHighlight();
    return activeEl;
  }

  function buildBlockWrapper(idx: number): HTMLElement {
    const raw = rawBlocks[idx]!;
    const block = parseSingleRawBlock(sourceMd, raw);
    const dom = renderBlock(block, resolveImg, { readOnly: true, olNum: raw.olNum });

    const wrapper = document.createElement("div");
    wrapper.className = "md-vblock";
    wrapper.dataset.blockIdx = String(idx);
    wrapper.appendChild(dom);

    if (findQuery) {
      const activeBlock = activeMatchIdx >= 0 ? matchBlockIndices[activeMatchIdx] : undefined;
      const activeLocal = activeMatchIdx >= 0 ? matchLocalIndices[activeMatchIdx] : undefined;
      highlightMatchesInWrapper(
        wrapper,
        idx,
        findQuery,
        findMatchCase,
        activeBlock === idx && activeLocal !== undefined ? activeLocal : null
      );
    }
    return wrapper;
  }

  function renderViewport(): void {
    if (destroyed) return;
    const n = rawBlocks.length;
    if (n === 0) {
      itemsEl.replaceChildren();
      mounted.clear();
      mountedStart = 0;
      mountedEnd = -1;
      topSpacer.style.height = "0px";
      bottomSpacer.style.height = "0px";
      syncPaperSelectionHighlight();
      return;
    }

    ensureOffsetsUpTo(n);
    const viewTop = scrollEl.scrollTop;
    const viewH = scrollEl.clientHeight || 800;
    const anchorBlock = findFirstBlockAtY(viewTop);
    const startIdx = findFirstBlockAtY(Math.max(0, viewTop - OVERSCAN_PX));
    const endIdx = findLastBlockAtY(viewTop + viewH + OVERSCAN_PX, startIdx);

    // Unmount out-of-range blocks
    for (const [idx, el] of mounted) {
      if (idx < startIdx || idx > endIdx) {
        el.remove();
        mounted.delete(idx);
      }
    }

    // Mount missing blocks in ascending order
    let hasNewCodeBlock = false;

    if (mounted.size === 0 || endIdx < mountedStart || startIdx > mountedEnd) {
      const frag = document.createDocumentFragment();
      for (let i = startIdx; i <= endIdx; i++) {
        const wrapper = buildBlockWrapper(i);
        mounted.set(i, wrapper);
        if (rawBlocks[i]!.type === "code") hasNewCodeBlock = true;
        frag.appendChild(wrapper);
      }
      itemsEl.replaceChildren(frag);
    } else {
      // Prepend any blocks before previous mountedStart
      if (startIdx < mountedStart) {
        const frag = document.createDocumentFragment();
        const firstExisting = itemsEl.firstChild;
        for (let i = startIdx; i < mountedStart; i++) {
          if (mounted.has(i)) continue;
          const wrapper = buildBlockWrapper(i);
          mounted.set(i, wrapper);
          if (rawBlocks[i]!.type === "code") hasNewCodeBlock = true;
          frag.appendChild(wrapper);
        }
        itemsEl.insertBefore(frag, firstExisting);
      }
      // Append any blocks after previous mountedEnd
      if (endIdx > mountedEnd) {
        const frag = document.createDocumentFragment();
        for (let i = Math.max(startIdx, mountedEnd + 1); i <= endIdx; i++) {
          if (mounted.has(i)) continue;
          const wrapper = buildBlockWrapper(i);
          mounted.set(i, wrapper);
          if (rawBlocks[i]!.type === "code") hasNewCodeBlock = true;
          frag.appendChild(wrapper);
        }
        itemsEl.appendChild(frag);
      }
    }

    mountedStart = startIdx;
    mountedEnd = endIdx;

    // Measure mounted blocks & anchor scroll position if blocks above anchor changed height.
    let anchorDelta = 0;
    let firstChanged = n;
    for (let i = startIdx; i <= endIdx; i++) {
      if (measured[i] === 1) continue;
      const el = mounted.get(i);
      if (!el) continue;
      const h = el.offsetHeight;
      if (h > 0) {
        const prev = heights[i]!;
        if (Math.abs(h - prev) > 0.5) {
          heights[i] = h;
          if (i < anchorBlock) anchorDelta += h - prev;
          if (i < firstChanged) firstChanged = i;
        }
        measured[i] = 1;
      }
    }

    if (firstChanged < n) {
      dirtyOffsetFrom = Math.min(dirtyOffsetFrom, firstChanged);
    }
    ensureOffsetsUpTo(n);

    topSpacer.style.height = `${offsets[startIdx]!}px`;
    const totalHeight = offsets[n]!;
    const afterEnd = offsets[endIdx + 1]!;
    bottomSpacer.style.height = `${Math.max(0, totalHeight - afterEnd)}px`;

    if (anchorDelta !== 0 && viewTop > 0) {
      scrollEl.scrollTop = Math.max(0, viewTop + anchorDelta);
    }

    if (hasNewCodeBlock) {
      scheduleCodeHighlight();
      scheduleMermaidRender(undefined, { immediate: true });
    }
    syncPaperSelectionHighlight();
  }

  function onScroll(): void {
    if (destroyed || scrollRafId !== 0) return;
    if (typeof requestAnimationFrame === "function") {
      scrollRafId = requestAnimationFrame(() => {
        scrollRafId = 0;
        renderViewport();
      });
    } else {
      renderViewport();
    }
  }

  function closestAnchor(target: EventTarget | null): HTMLAnchorElement | null {
    const el =
      target instanceof Element
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
    const a = el?.closest("a") ?? null;
    return a && paper.contains(a) ? a : null;
  }

  function onMouseDown(e: MouseEvent): void {
    if (e.button === 0 && (e.metaKey || e.ctrlKey) && closestAnchor(e.target)) {
      e.preventDefault();
      return;
    }
    const target = e.target as Element | null;
    if (!target) return;
    const copyBtn = target.closest("button.md-code-copy") as HTMLButtonElement | null;
    if (e.button === 0 && copyBtn && paper.contains(copyBtn)) {
      e.preventDefault();
      e.stopPropagation();
      const cb = copyBtn.closest(".md-code-block");
      const body = cb?.querySelector(".md-code-body");
      const code = body ? collectCodeBody(body) : "";
      opts.onCopyCode?.(code);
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

  function onClick(e: MouseEvent): void {
    const a = closestAnchor(e.target);
    if (a) {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) {
        const rawHref = (a.getAttribute("href") ?? "").trim();
        if (!rawHref) return;
        if (opts.onOpenLink) {
          opts.onOpenLink(rawHref, { inSplit: e.altKey });
        } else {
          const safe = sanitizeMdUrl(rawHref);
          if (safe !== "" && isHttpOrMailtoUrl(safe)) {
            window.open(safe, "_blank", "noopener,noreferrer");
          }
        }
      }
    }
  }

  scrollEl.addEventListener("scroll", onScroll);
  paper.addEventListener("mousedown", onMouseDown);
  paper.addEventListener("click", onClick);

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      if (destroyed) return;
      const w = paper.clientWidth || scrollEl.clientWidth;
      if (Math.abs(w - lastClientWidth) < 2) return;
      lastClientWidth = w;
      if (resizeRafId) return;
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = 0;
        if (destroyed) return;
        measured.fill(0);
        dirtyOffsetFrom = 0;
        renderViewport();
        relayoutMermaidDiagrams();
      });
    });
    resizeObserver.observe(scrollEl);
    resizeObserver.observe(paper);
  }

  initEstimates();
  renderViewport();

  return {
    updateMarkdown(nextMd: string, nextRawBlocks: RawMdBlock[]): void {
      if (destroyed) return;
      sourceMd = nextMd;
      rawBlocks = nextRawBlocks;
      mounted.clear();
      itemsEl.replaceChildren();
      mountedStart = 0;
      mountedEnd = -1;
      initEstimates();
      renderViewport();
      if (findQuery) {
        this.find(findQuery, findMatchCase);
      }
    },

    refreshImageUrls(nextResolveImg: (raw: string) => string): void {
      if (destroyed) return;
      resolveImg = nextResolveImg;
      for (const img of Array.from(itemsEl.querySelectorAll<HTMLImageElement>("img.md-img"))) {
        const mdSrc = img.dataset.mdSrc ?? "";
        const nextUrl = resolveImg(mdSrc);
        if (nextUrl !== (img.getAttribute("src") ?? "") || img.classList.contains("md-img-broken")) {
          img.classList.remove("md-img-broken");
          img.src = nextUrl;
        }
      }
    },

    scrollToBlock(blockIndex: number, scrollOpts?: { flash?: boolean }): void {
      if (destroyed || rawBlocks.length === 0) return;
      const idx = Math.max(0, Math.min(blockIndex, rawBlocks.length - 1));
      ensureOffsetsUpTo(rawBlocks.length);
      const targetOffset = offsets[idx]!;
      const viewH = scrollEl.clientHeight || 800;
      scrollEl.scrollTop = Math.max(0, targetOffset - viewH * 0.35);
      renderViewport();
      const wrapper = mounted.get(idx);
      const targetEl = (wrapper?.firstElementChild as HTMLElement | null) ?? wrapper;
      if (targetEl) {
        targetEl.scrollIntoView({ block: "center", inline: "nearest" });
        if (scrollOpts?.flash) {
          opts.onFlash?.(targetEl);
        }
      }
    },

    find(query: string, matchCase: boolean): number {
      if (destroyed) return 0;
      findQuery = query;
      findMatchCase = matchCase;
      matchBlockIndices = [];
      matchLocalIndices = [];
      activeMatchIdx = -1;

      if (!query) {
        applyFindToMounted();
        return 0;
      }

      const hay = matchCase ? sourceMd : sourceMd.toLowerCase();
      const needle = matchCase ? query : query.toLowerCase();
      const step = Math.max(1, query.length);
      let pos = hay.indexOf(needle);
      let lastBlock = -1;
      let localCounter = 0;

      while (pos !== -1) {
        const blkIdx = findRawBlockAtOffset(rawBlocks, pos);
        if (blkIdx >= 0) {
          if (blkIdx !== lastBlock) {
            lastBlock = blkIdx;
            localCounter = 0;
          } else {
            localCounter++;
          }
          matchBlockIndices.push(blkIdx);
          matchLocalIndices.push(localCounter);
        }
        pos = hay.indexOf(needle, pos + step);
      }

      applyFindToMounted();
      return matchBlockIndices.length;
    },

    goto(index: number): void {
      if (destroyed || matchBlockIndices.length === 0) return;
      if (index < 0 || index >= matchBlockIndices.length) return;
      activeMatchIdx = index;
      const blkIdx = matchBlockIndices[index]!;
      this.scrollToBlock(blkIdx, { flash: false });
      const activeMark = applyFindToMounted();
      if (activeMark) {
        activeMark.scrollIntoView({ block: "center", inline: "nearest" });
      }
    },

    clearFind(): void {
      if (destroyed) return;
      findQuery = "";
      matchBlockIndices = [];
      matchLocalIndices = [];
      activeMatchIdx = -1;
      applyFindToMounted();
    },

    getSelectionText(): string {
      const sel = document.getSelection();
      if (!sel || sel.rangeCount === 0) return "";
      const r = sel.getRangeAt(0);
      if (!paper.contains(r.commonAncestorContainer)) return "";
      return sel.toString();
    },

    selectAll(): void {
      if (destroyed) return;
      paper.focus({ preventScroll: true });
      const sel = document.getSelection();
      if (!sel) return;
      const r = document.createRange();
      r.selectNodeContents(itemsEl);
      sel.removeAllRanges();
      sel.addRange(r);
    },

    focus(): void {
      if (destroyed) return;
      paper.focus({ preventScroll: true });
    },

    renderNow(): void {
      renderViewport();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (scrollRafId) cancelAnimationFrame(scrollRafId);
      if (resizeRafId) cancelAnimationFrame(resizeRafId);
      for (const t of Array.from(copyTimers)) {
        clearTimeout(t);
      }
      copyTimers.clear();
      resizeObserver?.disconnect();
      scrollEl.removeEventListener("scroll", onScroll);
      paper.removeEventListener("mousedown", onMouseDown);
      paper.removeEventListener("click", onClick);
      unregisterCodeHighlightRoot(itemsEl);
      unregisterMermaidRoot(itemsEl);
      mounted.clear();
      matchBlockIndices = [];
      matchLocalIndices = [];
      paper.remove();
      syncPaperSelectionHighlight();
    },
  };
}
