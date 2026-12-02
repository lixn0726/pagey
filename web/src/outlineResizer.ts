export const DEFAULT_OUTLINE_WIDTH = 236;
export const MIN_OUTLINE_WIDTH = 160;
export const MAX_OUTLINE_WIDTH = 480;

export function clampOutlineWidth(w: number): number {
  if (!Number.isFinite(w) || w <= 0) return DEFAULT_OUTLINE_WIDTH;
  return Math.round(Math.max(MIN_OUTLINE_WIDTH, Math.min(MAX_OUTLINE_WIDTH, w)));
}

export function computeDraggedOutlineWidth(
  startWidth: number,
  startX: number,
  currentX: number
): number {
  return clampOutlineWidth(startWidth + (currentX - startX));
}

export interface OutlineResizerOptions {
  panelEl: HTMLElement;
  resizerEl: HTMLElement;
  workspaceEl: HTMLElement;
  initialWidth?: number;
  onDragStart?: () => void;
  onDragMove?: (width: number) => void;
  onResizeCommit: (width: number) => void;
  onDragCancel?: () => void;
}

export interface OutlineResizerHandle {
  setWidth(width: number): void;
  getWidth(): number;
  destroy(): void;
}

export function bindOutlineResizer(
  opts: OutlineResizerOptions
): OutlineResizerHandle {
  const { panelEl, resizerEl, workspaceEl } = opts;
  let currentWidth = clampOutlineWidth(opts.initialWidth ?? DEFAULT_OUTLINE_WIDTH);
  let destroyed = false;
  let dragPointerId: number | null = null;
  let dragStartX = 0;
  let dragStartWidth = currentWidth;

  function applyWidth(width: number): number {
    const clamped = clampOutlineWidth(width);
    currentWidth = clamped;
    workspaceEl.style.setProperty("--outline-panel-w", `${clamped}px`);
    return clamped;
  }

  function cleanupDrag(): number | null {
    if (dragPointerId === null) return null;
    const pid = dragPointerId;
    dragPointerId = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("keydown", onDragKeyDown, true);
    window.removeEventListener("blur", onWindowBlur);
    resizerEl.classList.remove("dragging");
    document.body.classList.remove("fs-resizing");
    try {
      if (resizerEl.hasPointerCapture?.(pid)) {
        resizerEl.releasePointerCapture(pid);
      }
    } catch {
      // Ignore release errors on synthetic or detached pointers
    }
    return pid;
  }

  function commitDrag(): void {
    if (cleanupDrag() === null) return;
    opts.onResizeCommit(currentWidth);
  }

  function cancelDrag(): void {
    if (cleanupDrag() === null) return;
    applyWidth(dragStartWidth);
    opts.onDragCancel?.();
  }

  function onPointerMove(e: PointerEvent): void {
    if (dragPointerId === null || e.pointerId !== dragPointerId) return;
    const w = computeDraggedOutlineWidth(dragStartWidth, dragStartX, e.clientX);
    applyWidth(w);
    opts.onDragMove?.(w);
  }

  function onPointerUp(e: PointerEvent): void {
    if (e.pointerId !== dragPointerId) return;
    commitDrag();
  }

  function onPointerCancel(e: PointerEvent): void {
    if (e.pointerId !== dragPointerId) return;
    commitDrag();
  }

  function onDragKeyDown(e: KeyboardEvent): void {
    if (dragPointerId === null || e.key !== "Escape") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    cancelDrag();
  }

  function onWindowBlur(): void {
    commitDrag();
  }

  function onPointerDown(e: PointerEvent): void {
    if (destroyed || e.button !== 0) return;
    e.preventDefault();
    dragPointerId = e.pointerId;
    dragStartX = e.clientX;
    const rectW = panelEl.getBoundingClientRect().width;
    dragStartWidth = clampOutlineWidth(rectW > 0 ? rectW : currentWidth);
    resizerEl.classList.add("dragging");
    document.body.classList.add("fs-resizing");
    try {
      resizerEl.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture errors
    }
    opts.onDragStart?.();
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onDragKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
  }

  function onDblClick(e: MouseEvent): void {
    if (destroyed) return;
    e.preventDefault();
    const w = applyWidth(DEFAULT_OUTLINE_WIDTH);
    opts.onResizeCommit(w);
  }

  applyWidth(currentWidth);
  resizerEl.addEventListener("pointerdown", onPointerDown);
  resizerEl.addEventListener("dblclick", onDblClick);

  return {
    setWidth(width: number): void {
      if (destroyed) return;
      applyWidth(width);
    },
    getWidth(): number {
      return currentWidth;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      cleanupDrag();
      resizerEl.removeEventListener("pointerdown", onPointerDown);
      resizerEl.removeEventListener("dblclick", onDblClick);
    },
  };
}
