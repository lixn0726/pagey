import { closePopovers, getActivePopoverTag, ICONS, openMenu } from "./ui";

export type DockPosition = "top" | "bottom" | "left" | "right" | "float";
type DockEdge = "top" | "bottom" | "left" | "right";

export interface ToolbarDockHandle {
  setPosition(pos: DockPosition, coords?: { x: number; y: number }): void;
  getPosition(): DockPosition;
  clamp(): void;
  syncSelectLabels(): void;
  refresh(): void;
  hideTip(): void;
  destroy(): void;
}

interface SafeBounds {
  headerBottom: number;
  statusTop: number;
  leftEdge: number;
  rightEdge: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  offsetX: number;
  offsetY: number;
  startPos: DockPosition;
  startFloatX: number;
  startFloatY: number;
  startBarRect: DOMRect;
  active: boolean;
  rafId: number;
  snapEdge: DockEdge | null;
  previewEl: HTMLDivElement | null;
  menuWasOpen: boolean;
}

const DRAG_THRESHOLD_PX = 6;
const SNAP_THRESHOLD = 46;
const DOCK_MENU_TAG = "toolbar-dock";

const DOCK_OPTIONS: ReadonlyArray<{ edge: DockEdge; label: string }> = [
  { edge: "top", label: "停靠顶部" },
  { edge: "bottom", label: "停靠底部" },
  { edge: "left", label: "停靠左侧" },
  { edge: "right", label: "停靠右侧" },
];

function safeBounds(): SafeBounds {
  const headerRect = document.getElementById("header")?.getBoundingClientRect();
  const headerBottom = headerRect && headerRect.height > 0 ? headerRect.bottom : 84;

  const statusRect = document.getElementById("status")?.getBoundingClientRect();
  const statusTop =
    statusRect && statusRect.height > 0 ? statusRect.top : window.innerHeight - 28;

  let leftEdge = 0;
  let rightEdge = window.innerWidth;

  if (document.body.dataset.folderSidebar === "1") {
    const fsRect = document.getElementById("folder-sidebar")?.getBoundingClientRect();
    if (document.body.dataset.sidebarSide === "right") {
      rightEdge = Math.min(
        rightEdge,
        fsRect && fsRect.width > 0 ? fsRect.left : window.innerWidth - 248
      );
    } else {
      leftEdge = Math.max(leftEdge, fsRect && fsRect.width > 0 ? fsRect.right : 248);
    }
  }

  if (document.body.dataset.outline === "1") {
    const outlineRect = document.getElementById("outline-panel")?.getBoundingClientRect();
    const resizerRect = document.getElementById("outline-resizer")?.getBoundingClientRect();
    const outlineRight =
      resizerRect && resizerRect.width > 0
        ? resizerRect.right
        : outlineRect && outlineRect.width > 0
          ? outlineRect.right
          : 236;
    leftEdge = Math.max(leftEdge, outlineRight);
  }

  return {
    headerBottom,
    statusTop,
    leftEdge,
    rightEdge,
  };
}

function detectSnapEdge(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  bounds: SafeBounds
): DockEdge | null {
  if (rect.top <= bounds.headerBottom + SNAP_THRESHOLD || clientY <= bounds.headerBottom + 28) {
    return "top";
  }
  if (rect.bottom >= bounds.statusTop - SNAP_THRESHOLD || clientY >= bounds.statusTop - 28) {
    return "bottom";
  }
  if (rect.left <= bounds.leftEdge + SNAP_THRESHOLD || clientX <= bounds.leftEdge + 36) {
    return "left";
  }
  if (rect.right >= bounds.rightEdge - SNAP_THRESHOLD || clientX >= bounds.rightEdge - 36) {
    return "right";
  }
  return null;
}

function updateSnapPreview(
  previewEl: HTMLDivElement,
  edge: DockEdge | null,
  bounds: SafeBounds
): void {
  if (edge === null) {
    previewEl.classList.add("hidden");
    delete previewEl.dataset.edge;
    return;
  }

  const hBand = 44;
  const vBand = 42;
  const availW = Math.max(80, bounds.rightEdge - bounds.leftEdge - 24);
  const availH = Math.max(80, bounds.statusTop - bounds.headerBottom - 16);

  let left: number;
  let top: number;
  let width: number;
  let height: number;

  if (edge === "top") {
    left = bounds.leftEdge + 12;
    top = bounds.headerBottom + 8;
    width = availW;
    height = hBand;
  } else if (edge === "bottom") {
    left = bounds.leftEdge + 12;
    top = Math.max(bounds.headerBottom + 8, bounds.statusTop - 8 - hBand);
    width = availW;
    height = hBand;
  } else if (edge === "left") {
    left = bounds.leftEdge + 8;
    top = bounds.headerBottom + 8;
    width = vBand;
    height = availH;
  } else {
    left = Math.max(8, bounds.rightEdge - 8 - vBand);
    top = bounds.headerBottom + 8;
    width = vBand;
    height = availH;
  }

  previewEl.dataset.edge = edge;
  previewEl.style.left = `${Math.round(left)}px`;
  previewEl.style.top = `${Math.round(top)}px`;
  previewEl.style.width = `${Math.round(width)}px`;
  previewEl.style.height = `${Math.round(height)}px`;
  previewEl.classList.remove("hidden");
}

function isFormControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("input, select, textarea") !== null;
}

const TEXT_LANG_LABELS = new Map<string, string>([
  ["yaml", "YML"],
  ["json", "JSN"],
  ["jsonl", "JSL"],
  ["xml", "XML"],
  ["sql", "SQL"],
  ["txt", "TXT"],
  ["java", "JAV"],
  ["go", "GO"],
  ["rust", "RS"],
  ["typescript", "TS"],
  ["tsx", "TSX"],
  ["javascript", "JS"],
  ["jsx", "JSX"],
]);

const MD_BLOCK_LABELS = new Map<string, string>([
  ["p", "T"],
  ["h1", "H1"],
  ["h2", "H2"],
  ["h3", "H3"],
  ["h4", "H4"],
  ["h5", "H5"],
  ["h6", "H6"],
  ["quote", "”"],
]);

const DOCX_STYLE_LABELS = new Map<string, string>([
  ["Normal", "T"],
  ["Title", "Ti"],
  ["Heading1", "H1"],
  ["Heading2", "H2"],
  ["Heading3", "H3"],
  ["Quote", "”"],
]);

function shortLabelForSelect(sel: HTMLSelectElement): string {
  if (sel.id === "text-lang") {
    return TEXT_LANG_LABELS.get(sel.value) ?? ((sel.value || "").toUpperCase().slice(0, 3) || "TXT");
  }
  if (sel.id === "md-block") {
    return MD_BLOCK_LABELS.get(sel.value) ?? "T";
  }
  if (sel.id === "docx-style") {
    return DOCX_STYLE_LABELS.get(sel.value) ?? "T";
  }
  if (sel.id === "fmt-size" || sel.id === "docx-size") {
    return sel.value ? sel.value : "Aa";
  }
  return sel.value || "T";
}

export function createToolbarDock(opts: {
  dockEl: HTMLElement;
  barEl: HTMLElement;
  handleEl: HTMLElement;
  onDockChange: (pos: "top" | "bottom" | "left" | "right") => void;
}): ToolbarDockHandle {
  const { barEl, handleEl, onDockChange } = opts;

  let currentPos: DockPosition = "top";
  let floatX = 0;
  let floatY = 0;
  let destroyed = false;
  let resizeRafId = 0;
  let scrollSyncRafId = 0;
  let suppressNextClick = false;
  let clickSuppressTimer = 0;
  let drag: DragState | null = null;
  let railTipEl: HTMLDivElement | null = null;

  function isVertical(): boolean {
    return currentPos === "left" || currentPos === "right";
  }

  function syncVerticalScrollState(): void {
    if (!isVertical()) {
      barEl.classList.remove("is-scroll-top", "is-scroll-bottom");
      return;
    }
    barEl.classList.toggle("is-scroll-top", barEl.scrollTop > 2);
    barEl.classList.toggle(
      "is-scroll-bottom",
      barEl.scrollTop + barEl.clientHeight < barEl.scrollHeight - 2
    );
  }

  function scheduleVerticalScrollSync(): void {
    if (scrollSyncRafId !== 0) cancelAnimationFrame(scrollSyncRafId);
    scrollSyncRafId = requestAnimationFrame(() => {
      scrollSyncRafId = 0;
      if (!destroyed) syncVerticalScrollState();
    });
  }

  function hideRailTip(): void {
    railTipEl?.classList.remove("is-visible");
  }

  function findTipTarget(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    const tipEl = target.closest("[data-tip]");
    if (!(tipEl instanceof HTMLElement) || !barEl.contains(tipEl)) return null;
    if (!tipEl.dataset.tip || tipEl.getAttribute("aria-expanded") === "true") return null;
    return tipEl;
  }

  function showRailTip(tipEl: HTMLElement): void {
    if (destroyed || !isVertical() || drag?.active) {
      hideRailTip();
      return;
    }
    const text = tipEl.dataset.tip;
    if (!text) {
      hideRailTip();
      return;
    }
    if (!railTipEl) {
      railTipEl = document.createElement("div");
      railTipEl.id = "fmt-rail-tip";
      railTipEl.className = "fmt-rail-tip";
      railTipEl.setAttribute("role", "tooltip");
      document.body.appendChild(railTipEl);
    }
    const rect = tipEl.getBoundingClientRect();
    railTipEl.textContent = text;
    railTipEl.dataset.side = currentPos === "left" ? "right" : "left";
    railTipEl.style.top = `${Math.round(rect.top + rect.height / 2)}px`;
    railTipEl.style.left = `${Math.round(currentPos === "left" ? rect.right + 10 : rect.left - 10)}px`;
    railTipEl.classList.add("is-visible");
  }

  function applyClampedCoords(): void {
    const bounds = safeBounds();
    const rect = barEl.getBoundingClientRect();
    const barW = rect.width || barEl.offsetWidth;
    const barH = rect.height || barEl.offsetHeight;

    const minX = Math.max(8, bounds.leftEdge + 8);
    const maxX = Math.max(minX, bounds.rightEdge - barW - 8);
    const minY = bounds.headerBottom + 6;
    const maxY = Math.max(minY, bounds.statusTop - barH - 6);

    floatX = Math.round(Math.max(minX, Math.min(floatX, maxX)));
    floatY = Math.round(Math.max(minY, Math.min(floatY, maxY)));

    barEl.style.setProperty("--fmt-x", `${floatX}px`);
    barEl.style.setProperty("--fmt-y", `${floatY}px`);
  }

  function syncSelectLabels(): void {
    if (destroyed) return;
    const labels = barEl.querySelectorAll<HTMLElement>(".select-rail-label");
    for (const label of labels) {
      const wrap = label.closest(".size-wrap, .style-wrap");
      const sel = wrap?.querySelector("select");
      if (sel instanceof HTMLSelectElement) {
        const next = shortLabelForSelect(sel);
        if (label.textContent !== next) {
          label.textContent = next;
        }
      }
    }
  }

  function setPosition(pos: DockPosition, coords?: { x: number; y: number }): void {
    if (destroyed) return;
    hideRailTip();
    currentPos = pos;
    document.body.dataset.fmtPos = pos;
    if (pos === "float") {
      if (coords) {
        floatX = coords.x;
        floatY = coords.y;
      }
      applyClampedCoords();
    } else {
      barEl.style.removeProperty("--fmt-x");
      barEl.style.removeProperty("--fmt-y");
    }
    if (isVertical()) {
      scheduleVerticalScrollSync();
    } else {
      if (scrollSyncRafId !== 0) {
        cancelAnimationFrame(scrollSyncRafId);
        scrollSyncRafId = 0;
      }
      syncVerticalScrollState();
    }
    syncSelectLabels();
  }

  function openDockMenu(anchor: HTMLElement | { x: number; y: number }): void {
    openMenu(
      anchor,
      DOCK_OPTIONS.map(({ edge, label }) => ({
        label,
        icon: currentPos === edge ? ICONS.check : undefined,
        onSelect: () => {
          setPosition(edge);
          onDockChange(edge);
        },
      })),
      { tag: DOCK_MENU_TAG }
    );
  }

  function clearClickSuppress(): void {
    if (clickSuppressTimer !== 0) {
      window.clearTimeout(clickSuppressTimer);
      clickSuppressTimer = 0;
    }
    suppressNextClick = false;
  }

  function armClickSuppress(): void {
    clearClickSuppress();
    suppressNextClick = true;
    clickSuppressTimer = window.setTimeout(() => {
      suppressNextClick = false;
      clickSuppressTimer = 0;
    }, 0);
  }

  function cleanupDrag(): void {
    const d = drag;
    drag = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("blur", onWindowBlur);
    document.body.classList.remove("fmt-dragging");
    if (!d) return;
    if (d.rafId !== 0) {
      cancelAnimationFrame(d.rafId);
      d.rafId = 0;
    }
    d.previewEl?.remove();
    try {
      if (handleEl.hasPointerCapture?.(d.pointerId)) {
        handleEl.releasePointerCapture(d.pointerId);
      }
    } catch {
      // Ignore capture release errors on detached or synthetic pointers
    }
  }

  function updateDrag(d: DragState, clientX: number, clientY: number): void {
    setPosition("float", { x: clientX - d.offsetX, y: clientY - d.offsetY });
    const rect = barEl.getBoundingClientRect();
    const bounds = safeBounds();
    const edge = detectSnapEdge(clientX, clientY, rect, bounds);
    d.snapEdge = edge;
    if (d.previewEl) updateSnapPreview(d.previewEl, edge, bounds);
  }

  function beginDrag(d: DragState, clientX: number, clientY: number): void {
    d.active = true;
    hideRailTip();
    if (getActivePopoverTag() === DOCK_MENU_TAG) closePopovers();

    const wasVertical = d.startPos === "left" || d.startPos === "right";
    document.body.classList.add("fmt-dragging");
    setPosition("float", { x: clientX - d.offsetX, y: clientY - d.offsetY });

    // Re-measure after switching to horizontal float pill so cursor stays naturally on the bar
    const newRect = barEl.getBoundingClientRect();
    const newW = newRect.width || barEl.offsetWidth;
    const newH = newRect.height || barEl.offsetHeight;
    if (wasVertical && d.startPos === "right" && newW > 0) {
      const distFromRight = Math.max(0, d.startBarRect.right - d.startX);
      d.offsetX = Math.max(0, newW - distFromRight);
    }
    if (newW > 0 && d.offsetX > newW) d.offsetX = newW / 2;
    if (newH > 0 && d.offsetY > newH) d.offsetY = newH / 2;

    const preview = document.createElement("div");
    preview.className = "fmt-snap-preview hidden";
    preview.style.position = "fixed";
    preview.style.pointerEvents = "none";
    document.body.appendChild(preview);
    d.previewEl = preview;

    updateDrag(d, clientX, clientY);
  }

  function onPointerMove(e: PointerEvent): void {
    const d = drag;
    if (!d || e.pointerId !== d.pointerId) return;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    if (!d.active) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < DRAG_THRESHOLD_PX) {
        return;
      }
      beginDrag(d, e.clientX, e.clientY);
      return;
    }
    if (d.rafId === 0) {
      d.rafId = requestAnimationFrame(() => {
        if (drag !== d) return;
        d.rafId = 0;
        if (d.active) updateDrag(d, d.lastX, d.lastY);
      });
    }
  }

  function finishPointer(e: PointerEvent, cancelled: boolean): void {
    const d = drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!cancelled && d.active && (d.rafId !== 0 || e.clientX !== d.lastX || e.clientY !== d.lastY)) {
      if (d.rafId !== 0) {
        cancelAnimationFrame(d.rafId);
        d.rafId = 0;
      }
      updateDrag(d, e.clientX, e.clientY);
    }
    const { active, snapEdge, menuWasOpen } = d;
    cleanupDrag();
    if (!active) {
      if (!cancelled && !menuWasOpen) openDockMenu(handleEl);
      return;
    }
    armClickSuppress();
    if (snapEdge !== null) {
      setPosition(snapEdge);
      onDockChange(snapEdge);
    }
  }

  function onPointerUp(e: PointerEvent): void {
    finishPointer(e, false);
  }

  function onPointerCancel(e: PointerEvent): void {
    finishPointer(e, true);
  }

  function onKeyDown(e: KeyboardEvent): void {
    const d = drag;
    if (!d || e.key !== "Escape") return;
    const wasActive = d.active;
    const { startPos, startFloatX, startFloatY } = d;
    cleanupDrag();
    if (wasActive) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setPosition(
        startPos,
        startPos === "float" ? { x: startFloatX, y: startFloatY } : undefined
      );
    }
  }

  function onWindowBlur(): void {
    if (drag) cleanupDrag();
  }

  function onPointerDown(e: PointerEvent): void {
    if (destroyed || e.button !== 0) return;
    if (document.getElementById("modal-root")?.childElementCount) return;

    cleanupDrag();
    clearClickSuppress();

    const barRect = barEl.getBoundingClientRect();
    drag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      offsetX: e.clientX - barRect.left,
      offsetY: e.clientY - barRect.top,
      startPos: currentPos,
      startFloatX: floatX,
      startFloatY: floatY,
      startBarRect: barRect,
      active: false,
      rafId: 0,
      snapEdge: null,
      previewEl: null,
      menuWasOpen: getActivePopoverTag() === DOCK_MENU_TAG,
    };

    try {
      handleEl.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic/non-active pointer capture errors
    }

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
  }

  function onHandleClick(e: MouseEvent): void {
    if (suppressNextClick) {
      clearClickSuppress();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.detail === 0 && !destroyed) {
      if (getActivePopoverTag() === DOCK_MENU_TAG) closePopovers();
      else openDockMenu(handleEl);
    }
  }

  function onHandleDblClick(e: MouseEvent): void {
    if (destroyed) return;
    e.preventDefault();
    closePopovers();
    setPosition("top");
    onDockChange("top");
  }

  function onBarContextMenu(e: MouseEvent): void {
    if (destroyed || isFormControl(e.target)) return;
    e.preventDefault();
    openDockMenu({ x: e.clientX, y: e.clientY });
  }

  function onBarTipTrigger(e: Event): void {
    if (destroyed || !isVertical() || drag?.active) {
      hideRailTip();
      return;
    }
    const tipEl = findTipTarget(e.target);
    if (!tipEl) {
      hideRailTip();
      return;
    }
    showRailTip(tipEl);
  }

  function onBarScroll(): void {
    hideRailTip();
    if (!destroyed) syncVerticalScrollState();
  }

  function onBarChange(e: Event): void {
    if (!destroyed && e.target instanceof HTMLSelectElement) {
      syncSelectLabels();
    }
  }

  function onWindowResize(): void {
    if (destroyed || resizeRafId !== 0) return;
    if (currentPos !== "float" && !isVertical()) return;
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = 0;
      if (destroyed) return;
      if (currentPos === "float") applyClampedCoords();
      else if (isVertical()) syncVerticalScrollState();
    });
  }

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          if (!destroyed) syncVerticalScrollState();
        })
      : null;

  setPosition("top");
  syncSelectLabels();
  handleEl.addEventListener("pointerdown", onPointerDown);
  handleEl.addEventListener("click", onHandleClick);
  handleEl.addEventListener("dblclick", onHandleDblClick);
  barEl.addEventListener("contextmenu", onBarContextMenu);
  barEl.addEventListener("scroll", onBarScroll);
  barEl.addEventListener("change", onBarChange);
  barEl.addEventListener("pointerover", onBarTipTrigger);
  barEl.addEventListener("pointerleave", hideRailTip);
  barEl.addEventListener("focusin", onBarTipTrigger);
  barEl.addEventListener("focusout", hideRailTip);
  barEl.addEventListener("pointerdown", hideRailTip);
  window.addEventListener("resize", onWindowResize);
  resizeObserver?.observe(barEl);

  return {
    setPosition,
    getPosition: () => currentPos,
    clamp: () => {
      if (!destroyed && currentPos === "float") applyClampedCoords();
    },
    syncSelectLabels,
    refresh: () => {
      if (destroyed) return;
      syncSelectLabels();
      syncVerticalScrollState();
      if (currentPos === "float") applyClampedCoords();
    },
    hideTip: () => {
      hideRailTip();
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      handleEl.removeEventListener("pointerdown", onPointerDown);
      handleEl.removeEventListener("click", onHandleClick);
      handleEl.removeEventListener("dblclick", onHandleDblClick);
      barEl.removeEventListener("contextmenu", onBarContextMenu);
      barEl.removeEventListener("scroll", onBarScroll);
      barEl.removeEventListener("change", onBarChange);
      barEl.removeEventListener("pointerover", onBarTipTrigger);
      barEl.removeEventListener("pointerleave", hideRailTip);
      barEl.removeEventListener("focusin", onBarTipTrigger);
      barEl.removeEventListener("focusout", hideRailTip);
      barEl.removeEventListener("pointerdown", hideRailTip);
      window.removeEventListener("resize", onWindowResize);
      resizeObserver?.disconnect();
      if (resizeRafId !== 0) {
        cancelAnimationFrame(resizeRafId);
        resizeRafId = 0;
      }
      if (scrollSyncRafId !== 0) {
        cancelAnimationFrame(scrollSyncRafId);
        scrollSyncRafId = 0;
      }
      hideRailTip();
      railTipEl?.remove();
      railTipEl = null;
      clearClickSuppress();
      cleanupDrag();
    },
  };
}
