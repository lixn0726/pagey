export type SplitSide = "left" | "right";

export interface TabDragCallbacks {
  canSplit(tabId: string): boolean;
  onReorder(tabId: string, targetIndex: number): void;
  onSplit(tabId: string, side: SplitSide): void;
  onDragStateChange?(active: boolean): void;
}

export interface TabDragHandle {
  attachTab(el: HTMLElement, tabId: string): void;
  destroy(): void;
}

type DropTarget =
  | { kind: "reorder"; targetIndex: number }
  | { kind: "split"; side: SplitSide }
  | null;

interface TabRectEntry {
  el: HTMLElement;
  left: number;
  right: number;
  midX: number;
  idx: number;
}

interface DragSession {
  tabId: string;
  sourceEl: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  active: boolean;
  rafId: number;
  ghostEl: HTMLDivElement | null;
  indicatorEl: HTMLDivElement | null;
  dropTarget: DropTarget;
  barRect: DOMRect | null;
  wsRect: DOMRect | null;
  tabRects: TabRectEntry[];
  sourceIdx: number;
  splitBadgeEl: HTMLElement | null;
  indicatorHeight: number;
  indicatorVisible: boolean;
  splitPreviewSide: SplitSide | null;
}

const DRAG_THRESHOLD_PX = 6;

export function createTabDragController(
  tabBarEl: HTMLElement,
  tabsScrollEl: HTMLElement,
  splitHostEl: HTMLElement,
  splitPreviewEl: HTMLElement,
  callbacks: TabDragCallbacks
): TabDragHandle {
  const tabIds = new WeakMap<HTMLElement, string>();
  let destroyed = false;
  let session: DragSession | null = null;
  let clickBlockActive = false;
  let clickBlockTimer: ReturnType<typeof setTimeout> | null = null;
  let cancelledReleasePointerId: number | null = null;

  function onCaptureClick(e: MouseEvent): void {
    if (!clickBlockActive) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    clearClickBlocker();
  }

  function clearClickBlocker(): void {
    if (clickBlockTimer !== null) {
      clearTimeout(clickBlockTimer);
      clickBlockTimer = null;
    }
    if (clickBlockActive) {
      clickBlockActive = false;
      window.removeEventListener("click", onCaptureClick, true);
    }
  }

  function armAndScheduleClickBlocker(): void {
    if (clickBlockTimer !== null) {
      clearTimeout(clickBlockTimer);
      clickBlockTimer = null;
    }
    if (!clickBlockActive) {
      clickBlockActive = true;
      window.addEventListener("click", onCaptureClick, true);
    }
    clickBlockTimer = setTimeout(() => {
      clearClickBlocker();
    }, 0);
  }

  function clearCancelledReleaseWatcher(): void {
    if (cancelledReleasePointerId === null) return;
    cancelledReleasePointerId = null;
    window.removeEventListener("pointerup", onCancelledPointerRelease, true);
    window.removeEventListener("pointercancel", onCancelledPointerRelease, true);
  }

  function onCancelledPointerRelease(e: PointerEvent): void {
    if (cancelledReleasePointerId === null || e.pointerId !== cancelledReleasePointerId) {
      return;
    }
    clearCancelledReleaseWatcher();
    armAndScheduleClickBlocker();
  }

  function findAttachedTab(
    target: EventTarget | null
  ): { el: HTMLElement; tabId: string } | null {
    let node: Element | null = target instanceof Element ? target : null;
    while (node && node !== tabsScrollEl) {
      if (node instanceof HTMLElement) {
        const tabId = tabIds.get(node);
        if (tabId !== undefined) return { el: node, tabId };
      }
      node = node.parentElement;
    }
    return null;
  }

  function createGhost(sourceEl: HTMLElement, x: number, y: number): HTMLDivElement {
    const ghost = document.createElement("div");
    ghost.className = "tab-drag-ghost";
    for (const cls of sourceEl.classList) {
      if (cls.startsWith("kind-")) ghost.classList.add(cls);
    }
    const iconEl = sourceEl.querySelector(".doc-tab-icon");
    const titleEl = sourceEl.querySelector(".doc-tab-title");
    if (iconEl) ghost.appendChild(iconEl.cloneNode(true));
    if (titleEl) ghost.appendChild(titleEl.cloneNode(true));
    ghost.style.position = "fixed";
    ghost.style.left = "0";
    ghost.style.top = "0";
    ghost.style.transform = `translate3d(${x + 12}px, ${y + 12}px, 0)`;
    ghost.style.pointerEvents = "none";
    ghost.style.zIndex = "2000";
    document.body.appendChild(ghost);
    return ghost;
  }

  function createDropIndicator(height: number): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "tab-drop-indicator hidden";
    el.style.position = "fixed";
    el.style.left = "0";
    el.style.top = "0";
    el.style.height = `${height}px`;
    el.style.pointerEvents = "none";
    el.style.zIndex = "2000";
    el.style.display = "none";
    document.body.appendChild(el);
    return el;
  }

  function hideDropIndicator(s: DragSession): void {
    const el = s.indicatorEl;
    if (!el || !s.indicatorVisible) return;
    s.indicatorVisible = false;
    el.classList.add("hidden");
    el.style.display = "none";
  }

  function showDropIndicator(
    s: DragSession,
    x: number,
    top: number,
    targetIndex: number
  ): void {
    if (
      s.dropTarget?.kind === "reorder" &&
      s.dropTarget.targetIndex === targetIndex
    ) {
      return;
    }
    const el = s.indicatorEl;
    if (!el) return;
    if (!s.indicatorVisible) {
      s.indicatorVisible = true;
      el.classList.remove("hidden");
      el.style.display = "block";
    }
    el.style.transform = `translate3d(${x}px, ${top}px, 0)`;
  }

  function hideSplitPreview(s?: DragSession): void {
    if (s) {
      if (s.splitPreviewSide === null) return;
      s.splitPreviewSide = null;
    }
    splitPreviewEl.classList.add("hidden");
  }

  function showSplitPreview(s: DragSession, side: SplitSide): void {
    if (
      s.dropTarget?.kind === "split" &&
      s.dropTarget.side === side &&
      s.splitPreviewSide === side
    ) {
      return;
    }
    if (s.splitPreviewSide === null) {
      splitPreviewEl.classList.remove("hidden");
      splitPreviewEl.style.width = "calc(50% - 12px)";
    }
    if (s.splitPreviewSide !== side) {
      s.splitPreviewSide = side;
      splitPreviewEl.style.left = side === "left" ? "8px" : "calc(50% + 4px)";
      if (s.splitBadgeEl) {
        s.splitBadgeEl.textContent =
          side === "left" ? "放到左侧分屏" : "放到右侧分屏";
      }
    }
  }

  function updateDropTarget(s: DragSession, clientX: number, clientY: number): void {
    const barRect = s.barRect;
    if (!barRect) return;
    if (clientY <= barRect.bottom + 24) {
      hideSplitPreview(s);
      const { tabRects, sourceIdx } = s;
      if (sourceIdx === -1 || tabRects.length === 0) {
        hideDropIndicator(s);
        s.dropTarget = null;
        return;
      }
      let insertDomSlot = tabRects.length;
      for (let i = 0; i < tabRects.length; i++) {
        const r = tabRects[i];
        if (r && clientX < r.midX) {
          insertDomSlot = i;
          break;
        }
      }
      const targetIndex =
        sourceIdx < insertDomSlot
          ? Math.max(0, insertDomSlot - 1)
          : insertDomSlot;
      if (targetIndex === sourceIdx) {
        hideDropIndicator(s);
        s.dropTarget = null;
        return;
      }
      if (
        s.dropTarget?.kind === "reorder" &&
        s.dropTarget.targetIndex === targetIndex
      ) {
        return;
      }
      let lineX = 0;
      if (insertDomSlot === 0) {
        lineX = (tabRects[0]?.left ?? 0) - 2;
      } else if (insertDomSlot === tabRects.length) {
        lineX = (tabRects[tabRects.length - 1]?.right ?? 0) + 2;
      } else {
        const prevRect = tabRects[insertDomSlot - 1];
        const nextRect = tabRects[insertDomSlot];
        lineX = ((prevRect?.right ?? 0) + (nextRect?.left ?? 0)) / 2;
      }
      showDropIndicator(s, lineX, barRect.top + 6, targetIndex);
      s.dropTarget = { kind: "reorder", targetIndex };
      return;
    }

    hideDropIndicator(s);
    if (callbacks.canSplit(s.tabId) && s.wsRect) {
      const wsRect = s.wsRect;
      if (
        clientY >= wsRect.top - 16 &&
        clientX >= wsRect.left &&
        clientX <= wsRect.right
      ) {
        const side: SplitSide =
          clientX < wsRect.left + wsRect.width / 2 ? "left" : "right";
        showSplitPreview(s, side);
        s.dropTarget = { kind: "split", side };
        return;
      }
    }
    hideSplitPreview(s);
    s.dropTarget = null;
  }

  function beginDrag(s: DragSession, clientX: number, clientY: number): void {
    s.active = true;
    callbacks.onDragStateChange?.(true);
    s.sourceEl.classList.add("is-dragging");
    const barRect = tabBarEl.getBoundingClientRect();
    s.barRect = barRect;
    s.wsRect = splitHostEl.getBoundingClientRect();
    const tabEls = tabsScrollEl.querySelectorAll<HTMLElement>(".doc-tab");
    const tabRects: TabRectEntry[] = [];
    let sourceIdx = -1;
    for (let i = 0; i < tabEls.length; i++) {
      const el = tabEls[i]!;
      if (el === s.sourceEl) sourceIdx = i;
      const r = el.getBoundingClientRect();
      tabRects.push({
        el,
        left: r.left,
        right: r.right,
        midX: r.left + r.width / 2,
        idx: i,
      });
    }
    s.tabRects = tabRects;
    s.sourceIdx = sourceIdx;
    s.splitBadgeEl = splitPreviewEl.querySelector<HTMLElement>(".split-drop-badge");
    s.indicatorHeight = Math.max(0, barRect.height - 12);
    s.ghostEl = createGhost(s.sourceEl, clientX, clientY);
    s.indicatorEl = createDropIndicator(s.indicatorHeight);
    updateDropTarget(s, clientX, clientY);
  }

  function endDrag(): void {
    const s = session;
    session = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("blur", onWindowBlur);
    if (!s) return;
    if (s.rafId !== 0) {
      cancelAnimationFrame(s.rafId);
      s.rafId = 0;
    }
    s.sourceEl.classList.remove("is-dragging");
    s.ghostEl?.remove();
    s.indicatorEl?.remove();
    hideSplitPreview();
    if (s.active) callbacks.onDragStateChange?.(false);
  }

  function flushDragFrame(): void {
    const s = session;
    if (!s) return;
    s.rafId = 0;
    if (!s.active) return;
    if (s.ghostEl) {
      s.ghostEl.style.transform = `translate3d(${s.lastX + 12}px, ${s.lastY + 12}px, 0)`;
    }
    updateDropTarget(s, s.lastX, s.lastY);
  }

  function onPointerMove(e: PointerEvent): void {
    const s = session;
    if (!s || e.pointerId !== s.pointerId) return;
    s.lastX = e.clientX;
    s.lastY = e.clientY;
    if (!s.active) {
      const dx = e.clientX - s.startX;
      const dy = e.clientY - s.startY;
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      beginDrag(s, e.clientX, e.clientY);
      return;
    }
    if (s.rafId === 0) {
      s.rafId = requestAnimationFrame(flushDragFrame);
    }
  }

  function onPointerUp(e: PointerEvent): void {
    if (!session || e.pointerId !== session.pointerId) return;
    if (
      session.active &&
      (session.rafId !== 0 ||
        e.clientX !== session.lastX ||
        e.clientY !== session.lastY)
    ) {
      if (session.rafId !== 0) {
        cancelAnimationFrame(session.rafId);
        session.rafId = 0;
      }
      updateDropTarget(session, e.clientX, e.clientY);
    }
    const { active, tabId, dropTarget } = session;
    endDrag();
    if (!active) return;
    armAndScheduleClickBlocker();
    if (dropTarget?.kind === "reorder") {
      callbacks.onReorder(tabId, dropTarget.targetIndex);
    } else if (dropTarget?.kind === "split") {
      callbacks.onSplit(tabId, dropTarget.side);
    }
  }

  function onPointerCancel(e: PointerEvent): void {
    if (!session || e.pointerId !== session.pointerId) return;
    endDrag();
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!session || e.key !== "Escape") return;
    const wasActive = session.active;
    const pointerId = session.pointerId;
    if (wasActive) e.preventDefault();
    endDrag();
    if (wasActive) {
      clearCancelledReleaseWatcher();
      cancelledReleasePointerId = pointerId;
      window.addEventListener("pointerup", onCancelledPointerRelease, true);
      window.addEventListener("pointercancel", onCancelledPointerRelease, true);
    }
  }

  function onWindowBlur(): void {
    if (!session) return;
    endDrag();
  }

  function onPointerDown(e: PointerEvent): void {
    if (destroyed || e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest(".doc-tab-close")) return;
    if (document.getElementById("modal-root")?.childElementCount) return;
    const hit = findAttachedTab(e.target);
    if (!hit) return;

    clearCancelledReleaseWatcher();
    if (session) endDrag();

    session = {
      tabId: hit.tabId,
      sourceEl: hit.el,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      active: false,
      rafId: 0,
      ghostEl: null,
      indicatorEl: null,
      dropTarget: null,
      barRect: null,
      wsRect: null,
      tabRects: [],
      sourceIdx: -1,
      splitBadgeEl: null,
      indicatorHeight: 0,
      indicatorVisible: false,
      splitPreviewSide: null,
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onWindowBlur);
  }

  tabsScrollEl.addEventListener("pointerdown", onPointerDown);

  return {
    attachTab(el: HTMLElement, tabId: string): void {
      if (destroyed) return;
      tabIds.set(el, tabId);
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      tabsScrollEl.removeEventListener("pointerdown", onPointerDown);
      endDrag();
      clearCancelledReleaseWatcher();
      clearClickBlocker();
    },
  };
}
