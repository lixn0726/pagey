// Shared UI primitives: crisp inline SVG icons, toasts, modals, color picker, context menu.

const svg = (body: string): string =>
  `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS = {
  themeSystem: svg(
    `<rect x="2" y="2.8" width="12" height="8.4" rx="1.5"/><path d="M5.5 13.5h5M8 11.2v2.3"/>`
  ),
  themeSun: svg(
    `<circle cx="8" cy="8" r="2.8"/><path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1"/>`
  ),
  themeMoon: svg(
    `<path d="M12.6 9.8A5.2 5.2 0 0 1 6.2 3.4a5.2 5.2 0 1 0 6.4 6.4z"/>`
  ),
  styleAscii: svg(
    `<rect x="2" y="2.8" width="12" height="10.4" rx="1.2"/><path d="M5 6.4l2 1.8-2 1.8M8.5 10h2.8"/>`
  ),
  styleMacos: svg(
    `<rect x="2" y="2.8" width="12" height="10.4" rx="2.8"/><path d="M2 6h12"/><circle cx="4.6" cy="4.4" r="0.55" fill="currentColor" stroke="none"/><circle cx="6.7" cy="4.4" r="0.55" fill="currentColor" stroke="none"/>`
  ),
  appearance: svg(
    `<path d="M2.5 4.2h11M2.5 8h11M2.5 11.8h11"/><circle cx="5.5" cy="4.2" r="1.4" fill="currentColor" stroke="none"/><circle cx="10.5" cy="8" r="1.4" fill="currentColor" stroke="none"/><circle cx="6.8" cy="11.8" r="1.4" fill="currentColor" stroke="none"/>`
  ),
  close: svg(`<path d="M4 4l8 8M12 4l-8 8"/>`),
  check: svg(`<path d="M3.2 8.4l3.1 3.1 6.5-6.8"/>`),
  warn: svg(
    `<path d="M8 2.3L14 13H2L8 2.3z"/><path d="M8 6.4v3"/><circle cx="8" cy="11.2" r="0.7" fill="currentColor" stroke="none"/>`
  ),
  error: svg(
    `<circle cx="8" cy="8" r="5.8"/><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4"/>`
  ),
  info: svg(
    `<circle cx="8" cy="8" r="5.8"/><path d="M8 7.5v3.6"/><circle cx="8" cy="5.1" r="0.7" fill="currentColor" stroke="none"/>`
  ),
  search: svg(`<circle cx="7" cy="7" r="4.3"/><path d="M10.2 10.2l3.3 3.3"/>`),
  replace: svg(
    `<path d="M2.5 5.2h8.3M8.8 3l2.2 2.2-2.2 2.2M13.5 10.8H5.2M7.2 8.6L5 10.8 7.2 13"/>`
  ),
  chevronUp: svg(`<path d="M4 10l4-4 4 4"/>`),
  chevronDown: svg(`<path d="M4 6l4 4 4-4"/>`),
  chevronLeft: svg(`<path d="M10 4l-4 4 4 4"/>`),
  chevronRight: svg(`<path d="M6 4l4 4-4 4"/>`),
  file: svg(
    `<path d="M4 2.2h5.2L12.5 5.5v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z"/><path d="M9 2.2v3.5h3.5"/>`
  ),
  sheet: svg(
    `<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><path d="M2.5 6.2h11M2.5 9.8h11M6.5 6.2v7.3"/>`
  ),
  doc: svg(
    `<path d="M4 2.2h5.2L12.5 5.5v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z"/><path d="M9 2.2v3.5h3.5M5.2 8.2h5.6M5.2 10.8h4"/>`
  ),
  md: svg(
    `<rect x="1.8" y="3.2" width="12.4" height="9.6" rx="1.6"/><path d="M4.2 10.2V5.8l2 2.4 2-2.4v4.4M11.6 5.8v4.2M10 8.5l1.6 1.7 1.6-1.7"/>`
  ),
  code: svg(
    `<path d="M5.5 4.5 2.2 8l3.3 3.5M10.5 4.5 13.8 8l-3.3 3.5"/>`
  ),
  codeBlock: svg(
    `<rect x="2" y="2.5" width="12" height="11" rx="1.6"/><path d="M6.2 6.2 4.3 8l1.9 1.8M9.8 6.2 11.7 8l-1.9 1.8"/>`
  ),
  link: svg(
    `<path d="M6.8 9.2 9.2 6.8M5.2 10.8a2.5 2.5 0 0 1 0-3.5l1.3-1.3a2.5 2.5 0 0 1 3.5 0M10.8 5.2a2.5 2.5 0 0 1 0 3.5L9.5 10a2.5 2.5 0 0 1-3.5 0"/>`
  ),
  task: svg(
    `<rect x="2.5" y="3" width="4.2" height="4.2" rx="0.9"/><path d="M3.6 5.1l.8.8 1.5-1.6M8.8 5.1h4.7"/><rect x="2.5" y="9" width="4.2" height="4.2" rx="0.9"/><path d="M8.8 11.1h4.7"/>`
  ),
  trash: svg(
    `<path d="M3 4.5h10M6 4.5V3a.8.8 0 0 1 .8-.8h2.4a.8.8 0 0 1 .8.8v1.5M4.5 4.5l.6 8.3a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.3M6.8 7v4.2M9.2 7v4.2"/>`
  ),
  plus: svg(`<path d="M8 3.2v9.6M3.2 8h9.6"/>`),
  copy: svg(
    `<rect x="5.5" y="5.5" width="7.8" height="8.2" rx="1.2"/><path d="M10.5 5.5V3.5a1.2 1.2 0 0 0-1.2-1.2H3.8a1.2 1.2 0 0 0-1.2 1.2v6.7a1.2 1.2 0 0 0 1.2 1.2h1.7"/>`
  ),
  edit: svg(
    `<path d="M10.8 2.8l2.4 2.4-7.4 7.4H3.4v-2.4l7.4-7.4z"/><path d="M9.4 4.2l2.4 2.4"/>`
  ),
  clock: svg(`<circle cx="8" cy="8" r="5.75"/><path d="M8 4.75V8l2.25 1.5"/>`),
  home: svg(
    `<path d="M2.5 7.2 8 2.5l5.5 4.7"/><path d="M4 6.2v6.3a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V6.2"/>`
  ),
  sortAsc: svg(
    `<path d="M3 6.8 4.75 2.8l1.75 4M3.5 5.6h2.5"/><path d="M3.2 9.2h3.1l-3.1 4h3.1"/><path d="M11.5 2.8v10.4M9.4 11.1 11.5 13.2l2.1-2.1"/>`
  ),
  sortDesc: svg(
    `<path d="M3.2 2.8h3.1l-3.1 4h3.1"/><path d="M3 13.2 4.75 9.2l1.75 4M3.5 12h2.5"/><path d="M11.5 2.8v10.4M9.4 11.1 11.5 13.2l2.1-2.1"/>`
  ),
  border: svg(
    `<rect x="2.5" y="2.5" width="11" height="11" rx="1.2"/><path d="M8 2.5v11M2.5 8h11"/>`
  ),
  freeze: svg(
    `<path d="M2.5 6h11V3.9a1.4 1.4 0 0 0-1.4-1.4H3.9A1.4 1.4 0 0 0 2.5 3.9V6z" fill="currentColor" fill-opacity="0.2" stroke="none"/><rect x="2.5" y="2.5" width="11" height="11" rx="1.4"/><path d="M2.5 6h11M6.5 2.5v11"/>`
  ),
  sum: svg(`<path d="M12 4.5V3.5H4.5L9 8l-4.5 4.5H12v-1"/>`),
  clear: svg(
    `<path d="m7 12.5 6.2-6.2a1.4 1.4 0 0 0 0-2L11.7 2.8a1.4 1.4 0 0 0-2 0L2.8 9.7a1.4 1.4 0 0 0 0 2l1.8 1.8H13"/><path d="m5.3 7.2 3.5 3.5"/>`
  ),
  painter: svg(
    `<rect x="2.5" y="2.5" width="9" height="4" rx="1"/><path d="M11.5 4.5H13a1 1 0 0 1 1 1v1.5a1 1 0 0 1-1 1H8.2a1 1 0 0 0-1 1v1"/><rect x="6" y="10" width="2.4" height="3.8" rx="1"/>`
  ),
  indent: svg(
    `<path d="M2.5 3.5h11M7.5 6.5h6M7.5 9.5h6M2.5 12.5h11"/><path d="M2.5 6 5 8l-2.5 2"/>`
  ),
  outdent: svg(
    `<path d="M2.5 3.5h11M7.5 6.5h6M7.5 9.5h6M2.5 12.5h11"/><path d="M5 6 2.5 8 5 10"/>`
  ),
  hr: svg(
    `<path d="M2.5 8h11"/><path d="M4.5 4.2h7M4.5 11.8h7" stroke-opacity="0.38"/>`
  ),
  spacing: svg(
    `<path d="M4 3.5v9M2.3 5.2 4 3.5l1.7 1.7M2.3 10.8 4 12.5l1.7-1.7"/><path d="M8 4.5h5.5M8 8h5.5M8 11.5h5.5"/>`
  ),
  swap: svg(
    `<path d="M2.5 5.2h9.5M9.5 3l2.5 2.2-2.5 2.2M13.5 10.8H4M6.5 8.6 4 10.8 6.5 13"/>`
  ),
  split: svg(
    `<rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.4"/><path d="M8 2.8v10.4"/>`
  ),
  grip: svg(
    `<circle cx="5.75" cy="3.8" r="1.05" fill="currentColor" stroke="none"/><circle cx="10.25" cy="3.8" r="1.05" fill="currentColor" stroke="none"/><circle cx="5.75" cy="8" r="1.05" fill="currentColor" stroke="none"/><circle cx="10.25" cy="8" r="1.05" fill="currentColor" stroke="none"/><circle cx="5.75" cy="12.2" r="1.05" fill="currentColor" stroke="none"/><circle cx="10.25" cy="12.2" r="1.05" fill="currentColor" stroke="none"/>`
  ),
  palette: svg(
    `<path d="M8 2.2a5.8 5.8 0 0 0 0 11.6c1.2 0 1.6-.9 1.3-1.8-.3-.9.3-1.85 1.3-1.85h1.05A2.15 2.15 0 0 0 13.8 8 5.8 5.8 0 0 0 8 2.2z"/><circle cx="5.3" cy="6.2" r="0.95" fill="currentColor" stroke="none"/><circle cx="8" cy="4.7" r="0.95" fill="currentColor" stroke="none"/><circle cx="10.7" cy="6.2" r="0.95" fill="currentColor" stroke="none"/><circle cx="5.2" cy="9.4" r="0.95" fill="currentColor" stroke="none"/>`
  ),
  splitView: svg(
    `<rect x="2" y="2.6" width="12" height="10.8" rx="1.5"/><path d="M8 2.6v10.8M4.1 5.8h1.8M4.1 8h1.8M4.1 10.2h1.4M10.1 5.8h1.8M10.1 8h1.8M10.1 10.2h1.8"/>`
  ),
  image: svg(
    `<rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.5"/><circle cx="5.7" cy="6.1" r="1.1"/><path d="M2.6 11.4l3-3 2.3 2.2 2.2-2.6 3.3 3.4"/>`
  ),
  codeFile: svg(
    `<path d="M4 2.2h5.2L12.5 5.5v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z"/><path d="M9 2.2v3.5h3.5M6.3 8.2L4.9 9.6l1.4 1.4M9.7 8.2l1.4 1.4-1.4 1.4"/>`
  ),
  format: svg(`<path d="M2.5 3.5h11M5 6.5h8.5M5 9.5h6.5M2.5 12.5h11"/>`),
  minify: svg(`<path d="M2.5 8h11M5 3.5 8 6l3-2.5M5 12.5 8 10l3 2.5"/>`),
  fold: svg(`<path d="M5 4l3 3 3-3M5 12l3-3 3 3"/>`),
  unfold: svg(`<path d="M5 6l3-3 3 3M5 10l3 3 3-3"/>`),
  wrap: svg(
    `<path d="M2.5 4h11M2.5 8h8a2 2 0 0 1 0 4H8.2"/><path d="M9.7 10.5 8.2 12l1.5 1.5M2.5 12h3.2"/>`
  ),
  lock: svg(
    `<rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>`
  ),
  unlock: svg(
    `<rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 4.7-1.2"/>`
  ),
  reveal: svg(
    `<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.3 1.5h4.9A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12z"/><path d="M6.8 9.2h3.7M8.9 7.4l1.8 1.8-1.8 1.8"/>`
  ),
  folder: svg(
    `<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.3 1.5h4.9A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12z"/>`
  ),
  folderOpen: svg(
    `<path d="M2 12V4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.3 1.5h4.6a1.3 1.3 0 0 1 1.3 1.3V7"/><path d="M2 12.2l1.6-5h10.2a1 1 0 0 1 .96 1.28l-1.15 4a1.3 1.3 0 0 1-1.25.92H3.3A1.3 1.3 0 0 1 2 12.2z"/>`
  ),
  refresh: svg(
    `<path d="M13.5 8a5.5 5.5 0 1 1-1.45-3.73"/><path d="M13.5 2.5v2.8h-2.8"/>`
  ),
  sidebarLeft: svg(
    `<rect x="2" y="2.6" width="12" height="10.8" rx="1.5"/><path d="M6 2.6v10.8"/>`
  ),
  sidebarRight: svg(
    `<rect x="2" y="2.6" width="12" height="10.8" rx="1.5"/><path d="M10 2.6v10.8"/>`
  ),
  globe: svg(
    `<circle cx="8" cy="8" r="5.8"/><ellipse cx="8" cy="8" rx="2.7" ry="5.8"/><path d="M2.5 6.2h11M2.5 9.8h11"/>`
  ),
  externalLink: svg(
    `<path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12.5 9.2v3.3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1h3.3"/>`
  ),
  star: svg(
    `<path d="M8 2.2l1.75 3.55 3.92.57-2.83 2.76.67 3.9L8 11.14l-3.51 1.84.67-3.9-2.83-2.76 3.92-.57L8 2.2z"/>`
  ),
  starFilled: svg(
    `<path d="M8 2.2l1.75 3.55 3.92.57-2.83 2.76.67 3.9L8 11.14l-3.51 1.84.67-3.9-2.83-2.76 3.92-.57L8 2.2z" fill="currentColor"/>`
  ),
  tag: svg(
    `<path d="M2.5 8.2V3.5a1 1 0 0 1 1-1h4.7l5.3 5.3a1 1 0 0 1 0 1.4l-4.3 4.3a1 1 0 0 1-1.4 0L2.5 8.2z"/><circle cx="5.5" cy="5.5" r="0.85" fill="currentColor" stroke="none"/>`
  ),
  arrowLeft: svg(`<path d="M12.8 8H3.4M7.2 4.2L3.4 8l3.8 3.8"/>`),
  arrowRight: svg(`<path d="M3.2 8h9.4M8.8 4.2L12.6 8l-3.8 3.8"/>`),
  bookmark: svg(
    `<path d="M4 2.5h8a1 1 0 0 1 1 1v10.3l-5-3.1-5 3.1V3.5a1 1 0 0 1 1-1z"/>`
  ),
  pin: svg(
    `<path d="M9.8 2.4l3.8 3.8-1.3 1.3-.9-.4-2.6 2.6.4 1.8-1.2 1.2-2.2-2.2-2.8 2.8-.7-.7 2.8-2.8-2.2-2.2 1.2-1.2 1.8.4 2.6-2.6-.4-.9 1.3-1.3z"/>`
  ),
  stop: svg(`<rect x="4" y="4" width="8" height="8" rx="1.2" fill="currentColor"/>`),
  excerpt: svg(
    `<path d="M4 2.2h5.2L12.5 5.5v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z"/><path d="M9 2.2v3.5h3.5M5.2 8.2h5.6M5.2 11h3.2M11 9.6v2.8M9.6 11h2.8"/>`
  ),
} as const;

function rootEl(id: string): HTMLElement {
  const existing = document.getElementById(id);
  if (existing) return existing;
  const el = document.createElement("div");
  el.id = id;
  document.body.appendChild(el);
  return el;
}

/* ---- Toast notifications ---- */

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export function toast(
  msg: string,
  kind: "info" | "success" | "error" = "info",
  ms?: number,
  actions?: ToastAction[]
): void {
  const duration = ms ?? (actions?.length ? 5200 : 3200);
  const host = rootEl("toasts");
  while (host.children.length >= 3) {
    host.firstElementChild?.remove();
  }

  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  el.setAttribute("role", kind === "error" ? "alert" : "status");

  const icon = document.createElement("span");
  icon.className = "toast-icon";
  icon.innerHTML =
    kind === "success" ? ICONS.check : kind === "error" ? ICONS.error : ICONS.info;

  const text = document.createElement("span");
  text.className = "toast-msg";
  text.textContent = msg;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.innerHTML = ICONS.close;

  let closed = false;
  let timer = 0;
  const dismiss = (): void => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    el.classList.add("closing");
    el.addEventListener("animationend", () => el.remove(), { once: true });
    // Fallback removal if CSS animation is absent or reduced-motion is active
    window.setTimeout(() => el.remove(), 260);
  };

  if (actions && actions.length > 0) {
    const actionsEl = document.createElement("span");
    actionsEl.className = "toast-actions";
    for (const action of actions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toast-action";
      btn.textContent = action.label;
      btn.onclick = () => {
        dismiss();
        action.onClick();
      };
      actionsEl.appendChild(btn);
    }
    el.append(icon, text, actionsEl, closeBtn);
  } else {
    el.append(icon, text, closeBtn);
  }
  host.appendChild(el);

  closeBtn.onclick = dismiss;
  if (duration > 0) timer = window.setTimeout(dismiss, duration);
}

/* ---- Modals ---- */

let activeModalClose: (() => void) | null = null;
let overlayChangeListener: ((open: boolean) => void) | null = null;
let lastOverlayOpen = false;
let overlayTransitionDepth = 0;

function isOverlayActive(): boolean {
  return activeModalClose !== null || popoverCleanup !== null;
}

function notifyOverlayChange(): void {
  if (overlayTransitionDepth > 0) return;
  const open = isOverlayActive();
  if (open === lastOverlayOpen) return;
  lastOverlayOpen = open;
  overlayChangeListener?.(open);
}

function runOverlayTransition<T>(fn: () => T): T {
  overlayTransitionDepth++;
  try {
    return fn();
  } finally {
    overlayTransitionDepth--;
    notifyOverlayChange();
  }
}

export function setOverlayChangeListener(cb: ((open: boolean) => void) | null): void {
  overlayChangeListener = cb;
}

export function hasOpenModal(): boolean {
  return activeModalClose !== null;
}

export function closeActiveModal(): boolean {
  if (!activeModalClose) return false;
  runOverlayTransition(() => {
    activeModalClose?.();
  });
  return true;
}

export function mountModal(
  card: HTMLElement,
  opts: {
    ariaLabel: string;
    onKey?: (e: KeyboardEvent) => void;
    onEscape?: () => boolean;
    onClose?: () => void;
  }
): { close: () => void } {
  return runOverlayTransition(() => {
    activeModalClose?.();
    const root = rootEl("modal-root");
    const prevFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.setAttribute("role", "presentation");

    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-label", opts.ariaLabel);

    backdrop.appendChild(card);
    root.appendChild(backdrop);

    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      runOverlayTransition(() => {
        window.removeEventListener("keydown", onKey, true);
        backdrop.remove();
        if (activeModalClose === close) activeModalClose = null;
        if (prevFocus?.isConnected) prevFocus.focus();
        opts.onClose?.();
      });
    };
    activeModalClose = close;

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        if (opts.onEscape?.()) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
        return;
      }
      trapFocus(card, e);
      opts.onKey?.(e);
    };

    window.addEventListener("keydown", onKey, true);

    let downOnBackdrop = false;
    backdrop.onmousedown = (e) => {
      downOnBackdrop = e.target === backdrop;
    };
    backdrop.onclick = (e) => {
      if (downOnBackdrop && e.target === backdrop) close();
    };

    return { close };
  });
}

function trapFocus(card: HTMLElement, e: KeyboardEvent): void {
  if (e.key !== "Tab") return;
  const focusables = Array.from(
    card.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  );
  if (focusables.length === 0) return;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !card.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !card.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

export function confirmDialog(opts: {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  altLabel?: string;
}): Promise<"confirm" | "alt" | "cancel"> {
  return runOverlayTransition(() => {
    activeModalClose?.();
    const root = rootEl("modal-root");
    const prevFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    return new Promise((resolve) => {
      const backdrop = document.createElement("div");
      backdrop.className = "modal-backdrop";
      backdrop.setAttribute("role", "presentation");

      const card = document.createElement("div");
      card.className = "modal-card";
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "true");
      const titleId = "goffice-modal-title";
      card.setAttribute("aria-labelledby", titleId);

      const title = document.createElement("h3");
      title.className = "modal-title";
      title.id = titleId;
      title.textContent = opts.title;

      const msg = document.createElement("p");
      msg.className = "modal-msg";
      msg.textContent = opts.message;

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "modal-btn";
      cancelBtn.textContent = opts.cancelLabel ?? "取消";

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = `modal-btn primary${opts.danger ? " danger" : ""}`;
      confirmBtn.textContent = opts.confirmLabel;

      let altBtn: HTMLButtonElement | null = null;
      if (opts.altLabel) {
        altBtn = document.createElement("button");
        altBtn.type = "button";
        altBtn.className = "modal-btn modal-btn-alt";
        altBtn.textContent = opts.altLabel;
        actions.append(altBtn, cancelBtn, confirmBtn);
      } else {
        actions.append(cancelBtn, confirmBtn);
      }

      card.append(title, msg, actions);
      backdrop.appendChild(card);
      root.appendChild(backdrop);

      let done = false;
      const finish = (result: "confirm" | "alt" | "cancel"): void => {
        if (done) return;
        done = true;
        runOverlayTransition(() => {
          window.removeEventListener("keydown", onKey, true);
          backdrop.remove();
          if (activeModalClose === cancelNow) activeModalClose = null;
          if (result === "cancel" && prevFocus?.isConnected) prevFocus.focus();
          resolve(result);
        });
      };

      const cancelNow = (): void => finish("cancel");
      activeModalClose = cancelNow;

      const onKey = (e: KeyboardEvent): void => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopImmediatePropagation();
          finish("cancel");
          return;
        }
        trapFocus(card, e);
      };

      window.addEventListener("keydown", onKey, true);

      let downOnBackdrop = false;
      backdrop.onmousedown = (e) => {
        downOnBackdrop = e.target === backdrop;
      };
      backdrop.onclick = (e) => {
        if (downOnBackdrop && e.target === backdrop) finish("cancel");
      };

      cancelBtn.onclick = () => finish("cancel");
      confirmBtn.onclick = () => finish("confirm");
      if (altBtn) altBtn.onclick = () => finish("alt");

      confirmBtn.focus();
    });
  });
}

export function promptLinkDialog(initial?: {
  text?: string;
  url?: string;
}): Promise<{ text: string; url: string } | null> {
  return runOverlayTransition(() => {
    activeModalClose?.();
    const root = rootEl("modal-root");
    const prevFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    return new Promise((resolve) => {
      const backdrop = document.createElement("div");
      backdrop.className = "modal-backdrop";
      backdrop.setAttribute("role", "presentation");

      const card = document.createElement("div");
      card.className = "modal-card";
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "true");
      const titleId = "goffice-link-modal-title";
      card.setAttribute("aria-labelledby", titleId);

      const title = document.createElement("h3");
      title.className = "modal-title";
      title.id = titleId;
      title.textContent = "插入链接";

      const textField = document.createElement("div");
      textField.className = "modal-field";
      const textLabel = document.createElement("label");
      textLabel.className = "modal-label";
      textLabel.htmlFor = "goffice-link-text";
      textLabel.textContent = "显示文本";
      const textInput = document.createElement("input");
      textInput.className = "modal-input";
      textInput.id = "goffice-link-text";
      textInput.type = "text";
      textInput.placeholder = "可选，留空则使用链接地址";
      textInput.autocomplete = "off";
      textInput.spellcheck = false;
      textInput.value = initial?.text ?? "";
      textField.append(textLabel, textInput);

      const urlField = document.createElement("div");
      urlField.className = "modal-field";
      const urlLabel = document.createElement("label");
      urlLabel.className = "modal-label";
      urlLabel.htmlFor = "goffice-link-url";
      urlLabel.textContent = "链接地址";
      const urlInput = document.createElement("input");
      urlInput.className = "modal-input";
      urlInput.id = "goffice-link-url";
      urlInput.type = "text";
      urlInput.placeholder = "https://example.com";
      urlInput.autocomplete = "off";
      urlInput.spellcheck = false;
      urlInput.value = initial?.url || "https://";
      urlField.append(urlLabel, urlInput);

      const actions = document.createElement("div");
      actions.className = "modal-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "modal-btn";
      cancelBtn.textContent = "取消";

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "modal-btn primary";
      confirmBtn.textContent = "确定";

      actions.append(cancelBtn, confirmBtn);
      card.append(title, textField, urlField, actions);
      backdrop.appendChild(card);
      root.appendChild(backdrop);

      let done = false;
      const finish = (result: { text: string; url: string } | null): void => {
        if (done) return;
        done = true;
        runOverlayTransition(() => {
          window.removeEventListener("keydown", onKey, true);
          backdrop.remove();
          if (activeModalClose === cancelNow) activeModalClose = null;
          if (result === null && prevFocus?.isConnected) prevFocus.focus();
          resolve(result);
        });
      };

      const cancelNow = (): void => finish(null);
      activeModalClose = cancelNow;

      const submit = (): void => {
        const text = textInput.value.trim();
        const url = urlInput.value.trim();
        finish(url ? { text, url } : null);
      };

      const onKey = (e: KeyboardEvent): void => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopImmediatePropagation();
          finish(null);
          return;
        }
        if (e.key === "Enter") {
          if (document.activeElement === cancelBtn) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          submit();
          return;
        }
        trapFocus(card, e);
      };

      window.addEventListener("keydown", onKey, true);

      let downOnBackdrop = false;
      backdrop.onmousedown = (e) => {
        downOnBackdrop = e.target === backdrop;
      };
      backdrop.onclick = (e) => {
        if (downOnBackdrop && e.target === backdrop) finish(null);
      };

      cancelBtn.onclick = () => finish(null);
      confirmBtn.onclick = submit;

      if (initial?.text) {
        urlInput.focus();
        urlInput.select();
      } else {
        textInput.focus();
      }
    });
  });
}

interface ShortcutEntry {
  keys: string[];
  label: string;
}

const GENERAL_SHORTCUTS: ShortcutEntry[] = [
  { keys: ["⌘O"], label: "打开" },
  { keys: ["⌥⌘O"], label: "打开文件夹" },
  { keys: ["⌘L"], label: "打开网页" },
  { keys: ["⇧⌘L"], label: "网页侧边栏" },
  { keys: ["⇧⌘H"], label: "网页浏览历史" },
  { keys: ["⇧⌘O"], label: "历史打开文件" },
  { keys: ["⌘S"], label: "保存" },
  { keys: ["⇧⌘S"], label: "另存为" },
  { keys: ["⌥⌘R"], label: "打开文件所在位置" },
  { keys: ["⌘N"], label: "新建文件（选择格式）" },
  { keys: ["⇧⌘N"], label: "新建文档" },
  { keys: ["⌥⌘N"], label: "新建 Markdown" },
  { keys: ["⌘T"], label: "新建标签页" },
  { keys: ["⌘W"], label: "关闭标签页 / 窗口" },
  { keys: ["⇧⌘W"], label: "关闭窗口" },
  { keys: ["⇧⌘[", "⇧⌘]"], label: "切换标签页" },
  { keys: ["⌘\\"], label: "切换文件侧边栏" },
  { keys: ["拖拽标签"], label: "排序 / 拖入分屏" },
  { keys: ["⌘F"], label: "查找" },
  { keys: ["⌥⌘F"], label: "查找替换" },
  { keys: ["⇧⌘E"], label: "摘抄选中内容" },
  { keys: ["⌘=", "⌘-", "⌘0"], label: "缩放" },
  { keys: ["⌃⌘F"], label: "切换全屏" },
  { keys: ["⌘M"], label: "最小化窗口" },
  { keys: ["⌘H"], label: "隐藏应用" },
  { keys: ["⌘/"], label: "快捷键" },
  { keys: ["⌘Q"], label: "退出" },
];

const EDITOR_SHORTCUTS: ShortcutEntry[] = [
  { keys: ["⌘Z", "⇧⌘Z"], label: "撤销重做" },
  { keys: ["⌘B", "⌘I", "⌘U", "⇧⌘X"], label: "样式与删除线" },
  { keys: ["⌘E", "⌘K"], label: "行内代码 / 插入链接" },
  { keys: ["⌥⌘T"], label: "Markdown 插入表格" },
  { keys: ["⌥⌘I"], label: "Markdown 插入图片" },
  { keys: ["⌥⌘M"], label: "Markdown 源码模式" },
  { keys: ["⌥⌘P"], label: "Markdown 双栏对照" },
  { keys: ["⇧⌥F"], label: "格式化文档" },
  { keys: ["⌥Enter"], label: "展开嵌套 JSON / 节点" },
  { keys: ["⌘C", "⌘X", "⌘V"], label: "剪贴板" },
  { keys: ["⌘A"], label: "全选" },
  { keys: ["Enter", "Esc"], label: "编辑栏确认取消" },
  { keys: ["Tab", "⇧Tab"], label: "列表缩进 / 表格切换" },
  { keys: ["双击工作表标签"], label: "重命名" },
  { keys: ["双击列头右缘"], label: "自适应列宽" },
];

function renderShortcutCol(heading: string, entries: ShortcutEntry[]): HTMLElement {
  const col = document.createElement("div");
  col.className = "shortcuts-col";

  const h4 = document.createElement("h4");
  h4.className = "shortcuts-heading";
  h4.textContent = heading;
  col.appendChild(h4);

  for (const entry of entries) {
    const row = document.createElement("div");
    row.className = "shortcut-row";

    const label = document.createElement("span");
    label.className = "shortcut-label";
    label.textContent = entry.label;

    const keysWrap = document.createElement("span");
    keysWrap.className = "shortcut-keys";
    entry.keys.forEach((combo, idx) => {
      if (idx > 0) keysWrap.appendChild(document.createTextNode(" / "));
      const kbd = document.createElement("kbd");
      kbd.className = "kbd";
      kbd.textContent = combo;
      keysWrap.appendChild(kbd);
    });

    row.append(label, keysWrap);
    col.appendChild(row);
  }
  return col;
}

export function showShortcutsModal(): void {
  runOverlayTransition(() => {
    activeModalClose?.();
    const root = rootEl("modal-root");
    const prevFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.setAttribute("role", "presentation");

    const card = document.createElement("div");
    card.className = "modal-card shortcuts-modal";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-labelledby", "shortcuts-modal-title");

    const head = document.createElement("div");
    head.className = "modal-head";

    const title = document.createElement("h3");
    title.className = "modal-title";
    title.id = "shortcuts-modal-title";
    title.textContent = "键盘快捷键";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "modal-close";
    closeBtn.setAttribute("aria-label", "关闭");
    closeBtn.innerHTML = ICONS.close;
    head.append(title, closeBtn);

    const grid = document.createElement("div");
    grid.className = "shortcuts-grid";
    grid.append(
      renderShortcutCol("通用", GENERAL_SHORTCUTS),
      renderShortcutCol("表格与文档", EDITOR_SHORTCUTS)
    );

    card.append(head, grid);
    backdrop.appendChild(card);
    root.appendChild(backdrop);

    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      runOverlayTransition(() => {
        window.removeEventListener("keydown", onKey, true);
        backdrop.remove();
        if (activeModalClose === close) activeModalClose = null;
        if (prevFocus?.isConnected) prevFocus.focus();
      });
    };
    activeModalClose = close;

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
        return;
      }
      trapFocus(card, e);
    };

    window.addEventListener("keydown", onKey, true);
    closeBtn.onclick = close;

    let downOnBackdrop = false;
    backdrop.onmousedown = (e) => {
      downOnBackdrop = e.target === backdrop;
    };
    backdrop.onclick = (e) => {
      if (downOnBackdrop && e.target === backdrop) close();
    };

    closeBtn.focus();
  });
}

/* ---- Popovers (Color Picker + Context Menu) ---- */

let popoverCleanup: (() => void) | null = null;
let activePopoverTag: string | null = null;
let activePopoverOnClose: (() => void) | null = null;

export function hasOpenPopover(): boolean {
  return popoverCleanup !== null;
}

export function getActivePopoverTag(): string | null {
  return activePopoverTag;
}

export function closePopovers(): void {
  runOverlayTransition(() => {
    if (popoverCleanup) {
      const fn = popoverCleanup;
      popoverCleanup = null;
      fn();
    }
    const root = document.getElementById("popover-root");
    if (root) root.innerHTML = "";
    const onClose = activePopoverOnClose;
    activePopoverOnClose = null;
    activePopoverTag = null;
    onClose?.();
  });
}

interface AnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function mountPopover(
  pop: HTMLElement,
  anchor: AnchorRect,
  gap: number,
  onKeyExtra?: (e: KeyboardEvent) => void,
  opts?: {
    trigger?: HTMLElement;
    tag?: string;
    onClose?: () => void;
    onEscape?: () => boolean;
    isInside?: (target: Node) => boolean;
    onCleanup?: () => void;
  }
): void {
  runOverlayTransition(() => {
    activePopoverTag = opts?.tag ?? null;
    activePopoverOnClose = opts?.onClose ?? null;

    const root = rootEl("popover-root");
    pop.style.position = "fixed";
    pop.style.left = "0px";
    pop.style.top = "0px";
    root.appendChild(pop);
    pop.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      const t = e.target;
      if (
        !(
          t instanceof HTMLInputElement ||
          t instanceof HTMLTextAreaElement ||
          t instanceof HTMLSelectElement
        )
      ) {
        e.preventDefault();
      }
    });

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;
    const pw = pop.offsetWidth || 220;
    const ph = pop.offsetHeight || 180;

    let left = anchor.left;
    let top = anchor.bottom + gap;
    if (top + ph > vh - pad && anchor.top - gap - ph >= pad) {
      top = anchor.top - gap - ph;
    }
    left = Math.max(pad, Math.min(left, Math.max(pad, vw - pw - pad)));
    top = Math.max(pad, Math.min(top, Math.max(pad, vh - ph - pad)));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;

    const onOutside = (e: MouseEvent): void => {
      if (
        e.target instanceof Node &&
        (pop.contains(e.target) ||
          opts?.trigger?.contains(e.target) ||
          opts?.isInside?.(e.target))
      ) {
        return;
      }
      closePopovers();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (opts?.onEscape?.()) return;
        closePopovers();
        return;
      }
      onKeyExtra?.(e);
    };
    const onResize = (): void => closePopovers();

    // Defer mousedown registration past the originating click/contextmenu event
    const armTimer = window.setTimeout(() => {
      document.addEventListener("mousedown", onOutside, true);
    }, 0);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onResize);

    popoverCleanup = () => {
      clearTimeout(armTimer);
      document.removeEventListener("mousedown", onOutside, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onResize);
      opts?.onCleanup?.();
    };
  });
}

export function openPopover(
  anchor: HTMLElement,
  pop: HTMLElement,
  opts?: {
    gap?: number;
    tag?: string;
    onKey?: (e: KeyboardEvent) => void;
    onClose?: () => void;
  }
): void {
  runOverlayTransition(() => {
    closePopovers();
    const r = anchor.getBoundingClientRect();
    mountPopover(
      pop,
      { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
      opts?.gap ?? 6,
      opts?.onKey,
      { trigger: anchor, tag: opts?.tag, onClose: opts?.onClose }
    );
  });
}

// 4x8 Office palette: grayscale, soft tints, vivid accents, deep shades
const COLOR_PALETTE: readonly string[] = [
  "#ffffff", "#e5e5ea", "#c7c7cc", "#aeaeb2", "#8e8e93", "#636366", "#3a3a3c", "#000000",
  "#fee2e2", "#ffedd5", "#fef3c7", "#dcfce7", "#d1fae5", "#dbeafe", "#e0e7ff", "#f3e8ff",
  "#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#6366f1", "#a855f7",
  "#991b1b", "#9a3412", "#854d0e", "#166534", "#115e59", "#1e40af", "#3730a3", "#6b21a8",
];

function normalizeHex(c?: string): string | undefined {
  if (!c) return undefined;
  const s = c.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(s);
  if (!m) return undefined;
  const hex = (v: string | undefined): string =>
    Math.max(0, Math.min(255, Number(v ?? 0)))
      .toString(16)
      .padStart(2, "0");
  return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}`;
}

export function openColorPicker(
  anchor: HTMLElement,
  opts: {
    current?: string;
    mode: "fg" | "bg";
    onPick: (hex: string | undefined) => void;
  }
): void {
  runOverlayTransition(() => {
    closePopovers();

    const pop = document.createElement("div");
  pop.className = "popover color-popover";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", opts.mode === "fg" ? "字体颜色" : "填充颜色");

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "color-reset";
  resetBtn.textContent = opts.mode === "fg" ? "恢复默认黑色" : "无填充色";
  resetBtn.onclick = () => {
    opts.onPick(undefined);
    closePopovers();
  };

  const grid = document.createElement("div");
  grid.className = "color-grid";
  const currentHex = normalizeHex(opts.current);

  for (const hex of COLOR_PALETTE) {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "color-swatch" + (currentHex === hex ? " active" : "");
    swatch.style.backgroundColor = hex;
    swatch.dataset.color = hex;
    swatch.title = hex;
    swatch.setAttribute("aria-label", hex);
    swatch.onclick = () => {
      opts.onPick(hex);
      closePopovers();
    };
    grid.appendChild(swatch);
  }

  const customBtn = document.createElement("button");
  customBtn.type = "button";
  customBtn.className = "color-custom";

  const preview = document.createElement("span");
  preview.className = "color-custom-preview";
  const initialColor = currentHex ?? (opts.mode === "fg" ? "#000000" : "#ffffff");
  preview.style.backgroundColor = initialColor;

  const customLabel = document.createElement("span");
  customLabel.textContent = "自定义颜色…";

  const input = document.createElement("input");
  input.type = "color";
  input.value = initialColor;
  input.setAttribute("aria-label", "自定义颜色");
  input.oninput = () => {
    preview.style.backgroundColor = input.value;
  };
  input.onchange = () => {
    opts.onPick(input.value);
    closePopovers();
  };

  customBtn.onclick = (e) => {
    if (e.target !== input) input.click();
  };
  customBtn.append(preview, customLabel, input);

  pop.append(resetBtn, grid, customBtn);

  const r = anchor.getBoundingClientRect();
  mountPopover(pop, { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, 6);
  });
}

export type MenuItem =
  | { type: "sep" }
  | {
      label: string;
      shortcut?: string;
      title?: string;
      icon?: string;
      checked?: boolean;
      danger?: boolean;
      disabled?: boolean;
      children?: MenuItem[];
      onSelect?: () => void;
    };

interface MenuPanelLevel {
  depth: number;
  pop: HTMLElement;
  buttons: HTMLButtonElement[];
  trigger?: HTMLButtonElement;
  subTriggers: Map<HTMLButtonElement, MenuItem[]>;
}

export function openMenu(
  anchorOrPoint: HTMLElement | { x: number; y: number },
  items: MenuItem[],
  opts?: { trigger?: HTMLElement; tag?: string; onClose?: () => void }
): void {
  runOverlayTransition(() => {
    closePopovers();

    const submenuStack: MenuPanelLevel[] = [];
    let closeSubmenuTimer = 0;

    const clearCloseTimer = (): void => {
      if (closeSubmenuTimer) {
        clearTimeout(closeSubmenuTimer);
        closeSubmenuTimer = 0;
      }
    };

    const closeSubmenusFrom = (fromIndex: number): void => {
      clearCloseTimer();
      while (submenuStack.length > fromIndex) {
        const removed = submenuStack.pop();
        if (!removed) break;
        removed.trigger?.setAttribute("aria-expanded", "false");
        removed.pop.remove();
      }
    };

    const scheduleCloseFrom = (fromIndex: number): void => {
      clearCloseTimer();
      closeSubmenuTimer = window.setTimeout(() => {
        closeSubmenuTimer = 0;
        closeSubmenusFrom(fromIndex);
      }, 140);
    };

    const openSubmenu = (
      depth: number,
      trigger: HTMLButtonElement,
      childItems: MenuItem[],
      focusFirst: boolean
    ): void => {
      clearCloseTimer();
      const existing = submenuStack[depth];
      if (existing && existing.trigger === trigger) {
        if (focusFirst) existing.buttons[0]?.focus();
        return;
      }
      closeSubmenusFrom(depth);

      const level = buildMenuPanel(childItems, depth + 1);
      level.trigger = trigger;
      trigger.setAttribute("aria-expanded", "true");
      submenuStack.push(level);

      const root = rootEl("popover-root");
      level.pop.style.position = "fixed";
      level.pop.style.left = "0px";
      level.pop.style.top = "0px";
      root.appendChild(level.pop);

      const r = trigger.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const pad = 8;
      const sw = level.pop.offsetWidth || 208;
      const sh = level.pop.offsetHeight || 160;

      let left = r.right + 2;
      if (left + sw > vw - pad && r.left - 2 - sw >= pad) {
        left = r.left - 2 - sw;
      }
      left = Math.max(pad, Math.min(left, Math.max(pad, vw - sw - pad)));

      let top = r.top - 5;
      if (top + sh > vh - pad) {
        top = Math.max(pad, r.bottom + 5 - sh);
      }
      top = Math.max(pad, Math.min(top, Math.max(pad, vh - sh - pad)));

      level.pop.style.left = `${Math.round(left)}px`;
      level.pop.style.top = `${Math.round(top)}px`;

      level.pop.addEventListener("mouseenter", () => clearCloseTimer());
      level.pop.addEventListener("mouseleave", () => scheduleCloseFrom(depth));
      level.pop.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
      });

      if (focusFirst) {
        level.buttons[0]?.focus();
      }
    };

    const buildMenuPanel = (
      menuItems: MenuItem[],
      depth: number
    ): MenuPanelLevel => {
      const pop = document.createElement("div");
      pop.className = depth > 0 ? "popover ctx-menu ctx-submenu" : "popover ctx-menu";
      pop.setAttribute("role", "menu");

      const hasIcons = menuItems.some(
        (it) => !("type" in it) && (Boolean(it.icon) || it.checked !== undefined)
      );
      const buttons: HTMLButtonElement[] = [];
      const subTriggers = new Map<HTMLButtonElement, MenuItem[]>();

      for (const item of menuItems) {
        if ("type" in item) {
          const sep = document.createElement("div");
          sep.className = "menu-sep";
          sep.setAttribute("role", "separator");
          pop.appendChild(sep);
          continue;
        }

        const hasChildren = Boolean(item.children && item.children.length > 0);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className =
          "menu-item" +
          (item.danger ? " danger" : "") +
          (hasChildren ? " has-submenu" : "");
        btn.setAttribute("role", "menuitem");
        if (item.title) btn.title = item.title;
        if (item.checked !== undefined) {
          btn.setAttribute("aria-checked", String(item.checked));
        }
        if (hasChildren) {
          btn.setAttribute("aria-haspopup", "menu");
          btn.setAttribute("aria-expanded", "false");
        }
        if (item.disabled) {
          btn.disabled = true;
          btn.setAttribute("aria-disabled", "true");
        }

        if (hasIcons) {
          const iconSpan = document.createElement("span");
          iconSpan.className = "menu-icon";
          if (item.checked) {
            iconSpan.innerHTML = ICONS.check;
          } else if (item.icon) {
            iconSpan.innerHTML = item.icon;
          }
          btn.appendChild(iconSpan);
        }

        const labelSpan = document.createElement("span");
        labelSpan.className = "menu-label";
        labelSpan.textContent = item.label;
        btn.appendChild(labelSpan);

        if (item.shortcut) {
          const scSpan = document.createElement("span");
          scSpan.className = "menu-shortcut";
          scSpan.textContent = item.shortcut;
          btn.appendChild(scSpan);
        }

        if (hasChildren && item.children) {
          const arrowSpan = document.createElement("span");
          arrowSpan.className = "menu-submenu-arrow";
          arrowSpan.innerHTML = ICONS.chevronRight;
          btn.appendChild(arrowSpan);
          const children = item.children;
          subTriggers.set(btn, children);

          btn.addEventListener("mouseenter", () => {
            if (item.disabled) return;
            openSubmenu(depth, btn, children, false);
          });
          btn.addEventListener("mouseleave", () => {
            if (item.disabled) return;
            scheduleCloseFrom(depth);
          });
          btn.onclick = () => {
            if (item.disabled) return;
            openSubmenu(depth, btn, children, true);
          };
        } else {
          btn.addEventListener("mouseenter", () => {
            closeSubmenusFrom(depth);
          });
          btn.onclick = () => {
            if (item.disabled) return;
            closePopovers();
            item.onSelect?.();
          };
        }

        pop.appendChild(btn);
        if (!item.disabled) buttons.push(btn);
      }

      return { depth, pop, buttons, subTriggers };
    };

    const rootLevel = buildMenuPanel(items, 0);

    const onMenuKey = (e: KeyboardEvent): void => {
      const activeLevel = submenuStack[submenuStack.length - 1] ?? rootLevel;
      const { buttons, subTriggers } = activeLevel;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (buttons.length === 0) return;
        e.preventDefault();
        const cur = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const nextIdx =
          cur === -1
            ? delta > 0
              ? 0
              : buttons.length - 1
            : (cur + delta + buttons.length) % buttons.length;
        buttons[nextIdx]?.focus();
        return;
      }

      if (e.key === "ArrowRight" || e.key === "Enter") {
        const activeBtn = document.activeElement;
        if (activeBtn instanceof HTMLButtonElement) {
          const children = subTriggers.get(activeBtn);
          if (children) {
            e.preventDefault();
            openSubmenu(activeLevel.depth, activeBtn, children, true);
          }
        }
        return;
      }

      if (e.key === "ArrowLeft" && submenuStack.length > 0) {
        e.preventDefault();
        const top = submenuStack[submenuStack.length - 1];
        const trigger = top?.trigger;
        closeSubmenusFrom(submenuStack.length - 1);
        trigger?.focus();
      }
    };

    const menuOpts = {
      ...opts,
      onEscape: () => {
        if (submenuStack.length === 0) return false;
        const top = submenuStack[submenuStack.length - 1];
        const trigger = top?.trigger;
        closeSubmenusFrom(submenuStack.length - 1);
        trigger?.focus();
        return true;
      },
      isInside: (target: Node) =>
        submenuStack.some((level) => level.pop.contains(target)),
      onCleanup: () => {
        closeSubmenusFrom(0);
      },
    };

    if ("x" in anchorOrPoint) {
      mountPopover(
        rootLevel.pop,
        {
          left: anchorOrPoint.x,
          top: anchorOrPoint.y,
          right: anchorOrPoint.x,
          bottom: anchorOrPoint.y,
        },
        0,
        onMenuKey,
        menuOpts
      );
    } else {
      const r = anchorOrPoint.getBoundingClientRect();
      mountPopover(
        rootLevel.pop,
        { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        6,
        onMenuKey,
        menuOpts
      );
    }
  });
}

/* ---- Hover Marquee ---- */

export interface HoverMarqueeHandle {
  refresh: () => void;
  setText: (next: string) => void;
  destroy: () => void;
}

export function attachHoverMarquee(
  container: HTMLElement,
  opts?: { hoverTarget?: HTMLElement; text?: string }
): HoverMarqueeHandle {
  const currentText = opts?.text ?? container.textContent ?? "";
  const textEl = document.createElement("span");
  textEl.className = "marquee-text";
  textEl.textContent = currentText;

  container.classList.add("marquee-box");
  container.replaceChildren(textEl);
  container.title = currentText;

  const hoverTarget = opts?.hoverTarget ?? container;
  let destroyed = false;
  let rafId = 0;

  const cancelScheduledMeasure = (): void => {
    if (rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const measure = (): void => {
    if (destroyed) return;
    const overflow = Math.ceil(container.scrollWidth - container.clientWidth);
    if (overflow > 2 && container.clientWidth > 0) {
      container.classList.add("is-overflowing");
      const shift = overflow + 14;
      const duration = Math.max(2.6, Math.min(14, shift / 42 + 1.8));
      container.style.setProperty("--marquee-shift", `-${shift}px`);
      container.style.setProperty("--marquee-duration", `${duration.toFixed(2)}s`);
    } else {
      container.classList.remove("is-overflowing", "is-marquee-active");
      container.style.removeProperty("--marquee-shift");
      container.style.removeProperty("--marquee-duration");
    }
  };

  const scheduleMeasure = (): void => {
    cancelScheduledMeasure();
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        measure();
      });
    }
  };

  const onMouseEnter = (): void => {
    measure();
    if (container.classList.contains("is-overflowing")) {
      container.classList.add("is-marquee-active");
    }
  };

  const onMouseLeave = (): void => {
    container.classList.remove("is-marquee-active");
  };

  hoverTarget.addEventListener("mouseenter", onMouseEnter);
  hoverTarget.addEventListener("mouseleave", onMouseLeave);

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => measure());
    resizeObserver.observe(container);
  }

  scheduleMeasure();

  return {
    refresh: measure,
    setText(next: string): void {
      if (destroyed) return;
      textEl.textContent = next;
      container.title = next;
      container.classList.remove("is-marquee-active");
      measure();
      scheduleMeasure();
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      hoverTarget.removeEventListener("mouseenter", onMouseEnter);
      hoverTarget.removeEventListener("mouseleave", onMouseLeave);
      cancelScheduledMeasure();
      resizeObserver?.disconnect();
      resizeObserver = null;
    },
  };
}
