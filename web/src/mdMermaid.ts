import { collectCodeBody } from "./mdDomRenderer";

export interface MermaidPaletteTokens {
  bg: string;
  fg: string;
  fgSecondary: string;
  codeBg: string;
  border: string;
  accent: string;
  font: string;
  isAscii: boolean;
}

export interface MermaidDisplaySize {
  cssWidth: string;
  maxWidth: string;
  scrollable: boolean;
}

export interface MermaidRootOptions {
  onHeightChange?: (codeBlock: HTMLElement) => void;
}

interface MermaidGlobal {
  initialize(cfg: Record<string, unknown>): void;
  render(
    id: string,
    text: string,
    container?: Element
  ): Promise<{ svg: string; bindFunctions?: (el: Element) => void }>;
}

interface CachedSvg {
  svg: string;
  baseId: string;
  vbW: number;
  vbH: number;
}

interface InFlightRender {
  themeKey: string;
  code: string;
}

const MERMAID_SCRIPT_SRC = "mermaid.min.js";
const SVG_CACHE_LIMIT = 128;
const EDIT_DEBOUNCE_MS = 240;
const MIN_CANVAS_WIDTH = 240;
const MEDIUM_SCALE_THRESHOLD = 1.45;
const LIGHTBOX_MIN_SCALE = 0.25;
const LIGHTBOX_MAX_SCALE = 4.0;

const LIGHT_DEFAULTS = {
  bg: "#ffffff",
  fg: "#1e2430",
  fgSecondary: "#4a5568",
  codeBg: "#f1f3f7",
  border: "#d7dce5",
  accent: "#7c3aed",
} as const;

const DARK_DEFAULTS = {
  bg: "#262b35",
  fg: "#e5e9f0",
  fgSecondary: "#b4bccb",
  codeBg: "#1b1f27",
  border: "#394150",
  accent: "#a78bfa",
} as const;

export function isMermaidLang(lang: string): boolean {
  const token = lang.trim().split(/\s+/, 1)[0] ?? "";
  return token.toLowerCase() === "mermaid";
}

export function scopeSvgIds(svgMarkup: string, oldId: string, newId: string): string {
  if (!oldId || oldId === newId) return svgMarkup;
  return svgMarkup.split(oldId).join(newId);
}

export function parseSvgViewBox(svgMarkup: string): { width: number; height: number } | null {
  const tagMatch = /<svg\b([^>]*)>/i.exec(svgMarkup);
  if (!tagMatch) return null;
  const attrs = tagMatch[1] ?? "";

  const vbMatch =
    /\bviewBox\s*=\s*["']\s*([+-]?[\d.]+)[,\s]+([+-]?[\d.]+)[,\s]+([+-]?[\d.]+)[,\s]+([+-]?[\d.]+)\s*["']/i.exec(
      attrs
    );
  if (vbMatch) {
    const w = parseFloat(vbMatch[3] ?? "");
    const h = parseFloat(vbMatch[4] ?? "");
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { width: w, height: h };
    }
  }

  const wMatch = /\bwidth\s*=\s*["']([+-]?[\d.]+)(?:px)?["']/i.exec(attrs);
  const hMatch = /\bheight\s*=\s*["']([+-]?[\d.]+)(?:px)?["']/i.exec(attrs);
  if (wMatch && hMatch) {
    const w = parseFloat(wMatch[1] ?? "");
    const h = parseFloat(hMatch[1] ?? "");
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { width: w, height: h };
    }
  }

  return null;
}

export function computeMermaidDisplayWidth(
  vbWidth: number,
  containerWidth: number,
  docZoom = 1
): MermaidDisplaySize {
  const safeVbW = Number.isFinite(vbWidth) && vbWidth > 0 ? vbWidth : 600;
  const clampedZoom = Number.isFinite(docZoom) ? Math.max(0.75, Math.min(1.5, docZoom)) : 1;
  const scaledW = Math.max(1, Math.round(safeVbW * clampedZoom));
  const availW = Math.max(
    MIN_CANVAS_WIDTH,
    Math.floor(Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 760)
  );

  if (scaledW <= availW) {
    return { cssWidth: `${scaledW}px`, maxWidth: "100%", scrollable: false };
  }
  if (scaledW <= availW * MEDIUM_SCALE_THRESHOLD) {
    return { cssWidth: "100%", maxWidth: `${scaledW}px`, scrollable: false };
  }
  return { cssWidth: `${scaledW}px`, maxWidth: "none", scrollable: true };
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function byteToHex(n: number): string {
  return clampByte(n).toString(16).padStart(2, "0");
}

function normalizeHexWithAlpha(hex: string): { hex: string; alpha: number } | null {
  const m = /^#([0-9a-f]+)$/i.exec(hex.trim());
  if (!m) return null;
  const body = m[1]!.toLowerCase();
  if (body.length === 3) {
    const r = body[0]!;
    const g = body[1]!;
    const b = body[2]!;
    return { hex: `#${r}${r}${g}${g}${b}${b}`, alpha: 1 };
  }
  if (body.length === 4) {
    const r = body[0]!;
    const g = body[1]!;
    const b = body[2]!;
    const a = parseInt(`${body[3]!}${body[3]!}`, 16) / 255;
    return { hex: `#${r}${r}${g}${g}${b}${b}`, alpha: a };
  }
  if (body.length === 6) {
    return { hex: `#${body}`, alpha: 1 };
  }
  if (body.length === 8) {
    const a = parseInt(body.slice(6, 8), 16) / 255;
    return { hex: `#${body.slice(0, 6)}`, alpha: a };
  }
  return null;
}

function normalizeSixHex(hex: string): string | null {
  const parsed = normalizeHexWithAlpha(hex);
  return parsed ? parsed.hex : null;
}

function compositeChannel(fg: number, bg: number, alpha: number): number {
  const a = Math.max(0, Math.min(1, alpha));
  return bg * (1 - a) + fg * a;
}

function compositeHex(fgHex: string, bgHex: string, alpha: number): string {
  const [fr, fg, fb] = hexToRgb(fgHex);
  const [br, bg, bb] = hexToRgb(bgHex);
  return `#${byteToHex(compositeChannel(fr, br, alpha))}${byteToHex(compositeChannel(fg, bg, alpha))}${byteToHex(compositeChannel(fb, bb, alpha))}`;
}

export function parseCssRgbToHex(
  cssColor: string,
  fallback: string,
  compositeOverHex?: string
): string {
  const safeFallback = normalizeSixHex(fallback) ?? "#000000";
  const baseHex = compositeOverHex ? normalizeSixHex(compositeOverHex) : null;
  const trimmed = cssColor.trim();
  if (!trimmed) return safeFallback;

  const asHex = normalizeHexWithAlpha(trimmed);
  if (asHex) {
    if (asHex.alpha < 1 && baseHex) {
      return compositeHex(asHex.hex, baseHex, asHex.alpha);
    }
    return asHex.hex;
  }

  const rgbMatch =
    /^rgba?\(\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(
      trimmed
    );
  if (!rgbMatch) return safeFallback;

  const toChannel = (valStr: string, pctFlag: string): number => {
    const num = parseFloat(valStr);
    if (!Number.isFinite(num)) return 0;
    return pctFlag === "%" ? (num * 255) / 100 : num;
  };

  let r = toChannel(rgbMatch[1]!, rgbMatch[2]!);
  let g = toChannel(rgbMatch[3]!, rgbMatch[4]!);
  let b = toChannel(rgbMatch[5]!, rgbMatch[6]!);

  if (rgbMatch[7] !== undefined) {
    const rawAlpha = parseFloat(rgbMatch[7]);
    const alpha = Number.isFinite(rawAlpha)
      ? Math.max(0, Math.min(1, rgbMatch[8] === "%" ? rawAlpha / 100 : rawAlpha))
      : 1;
    if (alpha < 1 && baseHex) {
      const [br, bg, bb] = hexToRgb(baseHex);
      r = compositeChannel(r, br, alpha);
      g = compositeChannel(g, bg, alpha);
      b = compositeChannel(b, bb, alpha);
    }
  }

  return `#${byteToHex(r)}${byteToHex(g)}${byteToHex(b)}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const norm = normalizeSixHex(hex) ?? "#000000";
  return [
    parseInt(norm.slice(1, 3), 16),
    parseInt(norm.slice(3, 5), 16),
    parseInt(norm.slice(5, 7), 16),
  ];
}

export function isDarkHex(hex: string): boolean {
  const [r, g, b] = hexToRgb(hex);
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum < 0.35;
}

function mixHex(hexA: string, hexB: string, ratioB: number): string {
  const t = Math.max(0, Math.min(1, ratioB));
  const [ar, ag, ab] = hexToRgb(hexA);
  const [br, bg, bb] = hexToRgb(hexB);
  const r = ar + (br - ar) * t;
  const g = ag + (bg - ag) * t;
  const b = ab + (bb - ab) * t;
  return `#${byteToHex(r)}${byteToHex(g)}${byteToHex(b)}`;
}

export function buildMermaidThemeConfig(tokens: MermaidPaletteTokens): Record<string, unknown> {
  const bgHex = parseCssRgbToHex(tokens.bg, LIGHT_DEFAULTS.bg);
  const darkMode = isDarkHex(bgHex);
  const fallback = darkMode ? DARK_DEFAULTS : LIGHT_DEFAULTS;

  const fgHex = parseCssRgbToHex(tokens.fg, fallback.fg);
  const fgSecHex = parseCssRgbToHex(tokens.fgSecondary, fallback.fgSecondary);
  const codeBgHex = parseCssRgbToHex(tokens.codeBg, fallback.codeBg);
  const borderHex = parseCssRgbToHex(tokens.border, fallback.border);
  const accentHex = parseCssRgbToHex(tokens.accent, fallback.accent);

  const primaryColor = mixHex(codeBgHex, accentHex, darkMode ? 0.18 : 0.11);
  const primaryBorderColor = mixHex(bgHex, accentHex, darkMode ? 0.68 : 0.56);
  const secondaryColor = mixHex(bgHex, codeBgHex, 0.88);
  const secondaryBorderColor = mixHex(borderHex, fgSecHex, darkMode ? 0.36 : 0.34);
  const tertiaryColor = mixHex(bgHex, codeBgHex, 0.62);
  const tertiaryBorderColor = mixHex(borderHex, fgSecHex, darkMode ? 0.28 : 0.28);
  const lineColor = mixHex(bgHex, fgSecHex, darkMode ? 0.76 : 0.72);
  const clusterBkg = mixHex(bgHex, codeBgHex, 0.65);
  const clusterBorder = mixHex(borderHex, fgSecHex, darkMode ? 0.32 : 0.3);
  const edgeLabelBackground = mixHex(bgHex, codeBgHex, 0.55);
  const noteBkgColor = mixHex(codeBgHex, accentHex, darkMode ? 0.14 : 0.08);
  const noteBorderColor = mixHex(bgHex, accentHex, darkMode ? 0.48 : 0.42);
  const fontFamily = tokens.font.trim() || "sans-serif";

  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    fontFamily,
    flowchart: {
      htmlLabels: true,
      useMaxWidth: false,
      curve: tokens.isAscii ? "linear" : "basis",
    },
    sequence: { useMaxWidth: false },
    gantt: { useMaxWidth: false },
    class: { useMaxWidth: false },
    state: { useMaxWidth: false },
    er: { useMaxWidth: false },
    journey: { useMaxWidth: false },
    timeline: { useMaxWidth: false },
    mindmap: { useMaxWidth: false },
    gitGraph: { useMaxWidth: false },
    darkMode,
    themeVariables: {
      darkMode,
      background: bgHex,
      fontFamily,
      fontSize: "14px",
      primaryColor,
      primaryTextColor: fgHex,
      primaryBorderColor,
      secondaryColor,
      secondaryTextColor: fgHex,
      secondaryBorderColor,
      tertiaryColor,
      tertiaryTextColor: fgHex,
      tertiaryBorderColor,
      lineColor,
      textColor: fgHex,
      mainBkg: primaryColor,
      nodeBkg: primaryColor,
      nodeBorder: primaryBorderColor,
      clusterBkg,
      clusterBorder,
      defaultLinkColor: lineColor,
      titleColor: fgHex,
      edgeLabelBackground,
      labelTextColor: fgHex,
      actorBkg: primaryColor,
      actorBorder: primaryBorderColor,
      actorTextColor: fgHex,
      actorLineColor: lineColor,
      signalColor: lineColor,
      signalTextColor: fgHex,
      labelBoxBkgColor: secondaryColor,
      labelBoxBorderColor: secondaryBorderColor,
      labelColor: fgHex,
      loopTextColor: fgHex,
      noteBkgColor,
      noteBorderColor,
      noteTextColor: fgHex,
      activationBkgColor: secondaryColor,
      activationBorderColor: primaryBorderColor,
    },
  };
}

/* ---- Runtime state (DOM-only, lazy-loaded) ---- */

const roots = new Map<HTMLElement, MermaidRootOptions>();
const svgCache = new Map<string, CachedSvg>();
const renderedBlockSvgs = new WeakMap<HTMLElement, CachedSvg>();
const inFlightRenders = new WeakMap<HTMLElement, InFlightRender>();
const blockTimers = new WeakMap<HTMLElement, number>();

let bulkRafId = 0;
let bulkTimerId = 0;
let themeRefreshRafId = 0;
let renderSeq = 0;
let instanceSeq = 0;
let lastInitThemeKey = "";
let mermaidLoadPromise: Promise<MermaidGlobal> | null = null;
let renderChain: Promise<void> = Promise.resolve();
let sandboxEl: HTMLDivElement | null = null;
let colorProbeEl: HTMLSpanElement | null = null;

function nextBaseId(): string {
  renderSeq += 1;
  return `pagey-mmd-${renderSeq}`;
}

function nextInstanceId(): string {
  instanceSeq += 1;
  return `pagey-mmd-i-${instanceSeq}`;
}

function getColorProbe(): HTMLSpanElement | null {
  if (typeof document === "undefined" || !document.body) return null;
  if (!colorProbeEl || !colorProbeEl.isConnected) {
    colorProbeEl = document.createElement("span");
    colorProbeEl.setAttribute("aria-hidden", "true");
    colorProbeEl.style.position = "fixed";
    colorProbeEl.style.left = "-99999px";
    colorProbeEl.style.top = "0";
    colorProbeEl.style.width = "0";
    colorProbeEl.style.height = "0";
    colorProbeEl.style.visibility = "hidden";
    colorProbeEl.style.pointerEvents = "none";
    document.body.appendChild(colorProbeEl);
  }
  return colorProbeEl;
}

function syncProbeVars(root: HTMLElement): HTMLSpanElement | null {
  const probe = getColorProbe();
  if (!probe) return null;
  const cs = getComputedStyle(root);
  for (const name of ["--md-bg", "--md-fg", "--md-fg-secondary", "--md-code-bg", "--md-border", "--doc-accent"]) {
    const val = cs.getPropertyValue(name).trim();
    if (val) {
      probe.style.setProperty(name, val);
    } else {
      probe.style.removeProperty(name);
    }
  }
  return probe;
}

function resolveCssColor(
  probe: HTMLSpanElement | null,
  cssVarName: string,
  fallback: string,
  compositeOverHex?: string
): string {
  if (!probe) return fallback;
  probe.style.color = `var(${cssVarName})`;
  const resolved = getComputedStyle(probe).color;
  return parseCssRgbToHex(resolved, fallback, compositeOverHex);
}

function readPaletteForRoot(root: HTMLElement): { themeKey: string; tokens: MermaidPaletteTokens } {
  const cs = getComputedStyle(root);
  const probe = syncProbeVars(root);
  const bg = resolveCssColor(probe, "--md-bg", LIGHT_DEFAULTS.bg);
  const dark = isDarkHex(bg);
  const d = dark ? DARK_DEFAULTS : LIGHT_DEFAULTS;
  const fg = resolveCssColor(probe, "--md-fg", d.fg, bg);
  const fgSecondary = resolveCssColor(probe, "--md-fg-secondary", d.fgSecondary, bg);
  const codeBg = resolveCssColor(probe, "--md-code-bg", d.codeBg, bg);
  const border = resolveCssColor(probe, "--md-border", d.border, bg);
  const accent = resolveCssColor(probe, "--doc-accent", d.accent, bg);
  const font = cs.fontFamily || "sans-serif";
  const isAscii = document.documentElement.dataset.uiStyle === "ascii";
  const tokens: MermaidPaletteTokens = {
    bg,
    fg,
    fgSecondary,
    codeBg,
    border,
    accent,
    font,
    isAscii,
  };
  const themeKey = `${bg}|${fg}|${fgSecondary}|${codeBg}|${border}|${accent}|${font}|${isAscii ? "1" : "0"}`;
  return { themeKey, tokens };
}

function readDocZoom(): number {
  if (typeof document === "undefined") return 1;
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--doc-zoom");
  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function getSandbox(): HTMLDivElement {
  if (sandboxEl && sandboxEl.isConnected) return sandboxEl;
  const el = document.createElement("div");
  el.className = "md-mermaid-sandbox";
  el.setAttribute("aria-hidden", "true");
  el.style.position = "fixed";
  el.style.left = "-99999px";
  el.style.top = "0";
  el.style.width = "1px";
  el.style.height = "1px";
  el.style.overflow = "hidden";
  el.style.visibility = "hidden";
  el.style.pointerEvents = "none";
  document.body.appendChild(el);
  sandboxEl = el;
  return el;
}

function loadMermaid(): Promise<MermaidGlobal> {
  const existing = (window as unknown as { mermaid?: MermaidGlobal }).mermaid;
  if (existing && typeof existing.render === "function") {
    return Promise.resolve(existing);
  }
  if (mermaidLoadPromise) return mermaidLoadPromise;

  mermaidLoadPromise = new Promise<MermaidGlobal>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = MERMAID_SCRIPT_SRC;
    script.async = true;
    script.onload = () => {
      const m = (window as unknown as { mermaid?: MermaidGlobal }).mermaid;
      if (m && typeof m.render === "function") {
        resolve(m);
      } else {
        mermaidLoadPromise = null;
        reject(new Error("Mermaid 运行时加载失败：未找到全局对象"));
      }
    };
    script.onerror = () => {
      mermaidLoadPromise = null;
      script.remove();
      reject(new Error("无法加载本地 Mermaid 脚本 (mermaid.min.js)"));
    };
    document.head.appendChild(script);
  });

  return mermaidLoadPromise;
}

function setCacheEntry(key: string, entry: CachedSvg): void {
  if (svgCache.has(key)) {
    svgCache.delete(key);
  } else if (svgCache.size >= SVG_CACHE_LIMIT) {
    const oldestKey = svgCache.keys().next().value;
    if (oldestKey !== undefined) svgCache.delete(oldestKey);
  }
  svgCache.set(key, entry);
}

function renderWithQueue(
  code: string,
  themeKey: string,
  tokens: MermaidPaletteTokens
): Promise<CachedSvg> {
  const cacheKey = `${themeKey}\0${code}`;
  const cached = svgCache.get(cacheKey);
  if (cached) {
    setCacheEntry(cacheKey, cached);
    return Promise.resolve(cached);
  }

  const runTask = async (): Promise<CachedSvg> => {
    const hit = svgCache.get(cacheKey);
    if (hit) {
      setCacheEntry(cacheKey, hit);
      return hit;
    }
    const mermaid = await loadMermaid();
    if (lastInitThemeKey !== themeKey) {
      mermaid.initialize(buildMermaidThemeConfig(tokens));
      lastInitThemeKey = themeKey;
    }

    const baseId = nextBaseId();
    const sandbox = getSandbox();
    try {
      const result = await mermaid.render(baseId, code, sandbox);
      const vb = parseSvgViewBox(result.svg);
      const entry: CachedSvg = {
        svg: result.svg,
        baseId,
        vbW: vb?.width ?? 640,
        vbH: vb?.height ?? 320,
      };
      setCacheEntry(cacheKey, entry);
      return entry;
    } finally {
      sandbox.replaceChildren();
      document.getElementById(`d${baseId}`)?.remove();
      document.getElementById(baseId)?.remove();
    }
  };

  const next = renderChain.then(runTask, runTask);
  renderChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const firstLines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("at "))
    .slice(0, 4)
    .join("\n");
  const clean = firstLines || "语法解析失败";
  return clean.length > 280 ? `${clean.slice(0, 277)}...` : clean;
}

function isBlockReadOnly(cb: HTMLElement): boolean {
  const body = cb.querySelector("code.md-code-body") as HTMLElement | null;
  return body ? body.contentEditable === "false" : true;
}

function syncToggleLabel(cb: HTMLElement, btn: HTMLButtonElement): void {
  const showingSource = cb.classList.contains("md-mermaid-show-source");
  if (showingSource) {
    btn.textContent = isBlockReadOnly(cb) ? "图表" : "收起源码";
    btn.classList.add("is-active");
  } else {
    btn.textContent = "源码";
    btn.classList.remove("is-active");
  }
}

function ensureActionsContainer(head: HTMLElement): HTMLElement {
  let actions = head.querySelector<HTMLElement>(".md-code-actions");
  if (actions) return actions;
  actions = document.createElement("div");
  actions.className = "md-code-actions";
  const copyBtn = head.querySelector("button.md-code-copy");
  if (copyBtn) {
    head.insertBefore(actions, copyBtn);
    actions.appendChild(copyBtn);
  } else {
    head.appendChild(actions);
  }
  return actions;
}

function notifyBlockHeight(cb: HTMLElement, root: HTMLElement): void {
  const opts = roots.get(root);
  opts?.onHeightChange?.(cb);
}

function ensureMermaidControls(
  cb: HTMLElement,
  root: HTMLElement
): { toggleBtn: HTMLButtonElement; zoomBtn: HTMLButtonElement; stage: HTMLElement } | null {
  const head = cb.querySelector<HTMLElement>(".md-code-head");
  if (!head) return null;

  const actions = ensureActionsContainer(head);
  const copyBtn = actions.querySelector("button.md-code-copy");

  let toggleBtn = actions.querySelector<HTMLButtonElement>("button.md-mermaid-toggle");
  if (!toggleBtn) {
    toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "md-code-action md-mermaid-toggle";
    toggleBtn.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const willShow = !cb.classList.contains("md-mermaid-show-source");
      cb.classList.toggle("md-mermaid-show-source", willShow);
      syncToggleLabel(cb, toggleBtn!);
      if (willShow && !isBlockReadOnly(cb)) {
        const body = cb.querySelector<HTMLElement>("code.md-code-body");
        if (body) {
          body.focus({ preventScroll: true });
          const sel = document.getSelection();
          if (sel) {
            const r = document.createRange();
            r.selectNodeContents(body);
            r.collapse(false);
            sel.removeAllRanges();
            sel.addRange(r);
          }
        }
      }
      notifyBlockHeight(cb, root);
    });
    if (copyBtn) actions.insertBefore(toggleBtn, copyBtn);
    else actions.appendChild(toggleBtn);
  }

  let zoomBtn = actions.querySelector<HTMLButtonElement>("button.md-mermaid-zoom");
  if (!zoomBtn) {
    zoomBtn = document.createElement("button");
    zoomBtn.type = "button";
    zoomBtn.className = "md-code-action md-mermaid-zoom";
    zoomBtn.textContent = "放大";
    zoomBtn.disabled = true;
    zoomBtn.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || zoomBtn!.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      openMermaidLightbox(cb);
    });
    if (copyBtn) actions.insertBefore(zoomBtn, copyBtn);
    else actions.appendChild(zoomBtn);
  }

  let stage = cb.querySelector<HTMLElement>(".md-mermaid-stage");
  if (!stage) {
    stage = document.createElement("div");
    stage.className = "md-mermaid-stage";
    stage.contentEditable = "false";
    const pre = cb.querySelector(".md-code-pre");
    if (pre) cb.insertBefore(stage, pre);
    else cb.appendChild(stage);
  }

  syncToggleLabel(cb, toggleBtn);
  return { toggleBtn, zoomBtn, stage };
}

function teardownMermaidBlock(cb: HTMLElement, root: HTMLElement): void {
  if (!cb.classList.contains("md-mermaid-block")) return;
  cb.classList.remove("md-mermaid-block", "md-mermaid-show-source", "md-mermaid-has-error");
  cb.querySelector(".md-mermaid-stage")?.remove();
  cb.querySelector("button.md-mermaid-toggle")?.remove();
  cb.querySelector("button.md-mermaid-zoom")?.remove();
  renderedBlockSvgs.delete(cb);
  inFlightRenders.delete(cb);
  notifyBlockHeight(cb, root);
}

function applySvgSizing(canvas: HTMLElement, svg: SVGElement, entry: CachedSvg): void {
  const containerW = canvas.clientWidth || Math.max(MIN_CANVAS_WIDTH, canvas.parentElement?.clientWidth ? canvas.parentElement.clientWidth - 40 : 760);
  const sizing = computeMermaidDisplayWidth(entry.vbW, containerW, readDocZoom());
  svg.style.width = sizing.cssWidth;
  svg.style.maxWidth = sizing.maxWidth;
  svg.style.height = "auto";
  svg.removeAttribute("height");
  canvas.classList.toggle("is-scrollable", sizing.scrollable);
}

function injectCachedSvg(
  cb: HTMLElement,
  stage: HTMLElement,
  zoomBtn: HTMLButtonElement,
  entry: CachedSvg
): void {
  const canvas = document.createElement("div");
  canvas.className = "md-mermaid-canvas";
  canvas.innerHTML = scopeSvgIds(entry.svg, entry.baseId, nextInstanceId());
  for (const script of Array.from(canvas.querySelectorAll("script"))) {
    script.remove();
  }

  stage.replaceChildren(canvas);
  cb.classList.remove("md-mermaid-has-error");
  renderedBlockSvgs.set(cb, entry);
  zoomBtn.disabled = false;

  const svg = canvas.querySelector("svg");
  if (svg instanceof SVGElement) {
    applySvgSizing(canvas, svg, entry);
  }
}

function renderErrorInStage(
  cb: HTMLElement,
  stage: HTMLElement,
  zoomBtn: HTMLButtonElement,
  message: string
): void {
  const box = document.createElement("div");
  box.className = "md-mermaid-error";

  const title = document.createElement("div");
  title.className = "md-mermaid-error-title";
  title.textContent = "Mermaid 渲染失败";

  const detail = document.createElement("pre");
  detail.className = "md-mermaid-error-msg";
  detail.textContent = message;

  box.append(title, detail);
  stage.replaceChildren(box);
  cb.classList.add("md-mermaid-has-error");
  renderedBlockSvgs.delete(cb);
  zoomBtn.disabled = true;
}

function processMermaidBlock(cb: HTMLElement, root: HTMLElement, forceReapply = false): void {
  if (!cb.isConnected || !root.contains(cb)) return;
  const lang = cb.dataset.lang ?? "";
  if (!isMermaidLang(lang)) {
    teardownMermaidBlock(cb, root);
    return;
  }

  cb.classList.add("md-mermaid-block");
  const controls = ensureMermaidControls(cb, root);
  if (!controls) return;
  const { toggleBtn, zoomBtn, stage } = controls;

  const codeBody = cb.querySelector("code.md-code-body");
  const code = codeBody ? collectCodeBody(codeBody) : "";

  if (code.trim() === "") {
    cb.classList.add("md-mermaid-show-source");
    cb.classList.remove("md-mermaid-has-error");
    stage.replaceChildren();
    renderedBlockSvgs.delete(cb);
    inFlightRenders.delete(cb);
    zoomBtn.disabled = true;
    syncToggleLabel(cb, toggleBtn);
    notifyBlockHeight(cb, root);
    return;
  }

  const { themeKey, tokens } = readPaletteForRoot(root);
  const fullKey = `${themeKey}\0${code}`;
  if (!forceReapply && cb.dataset.mermaidKey === fullKey && stage.querySelector("svg")) {
    const cached = renderedBlockSvgs.get(cb);
    const canvas = stage.querySelector<HTMLElement>(".md-mermaid-canvas");
    const svg = canvas?.querySelector("svg");
    if (cached && canvas && svg instanceof SVGElement) {
      applySvgSizing(canvas, svg, cached);
    }
    return;
  }

  const cached = svgCache.get(fullKey);
  if (cached) {
    cb.dataset.mermaidKey = fullKey;
    injectCachedSvg(cb, stage, zoomBtn, cached);
    syncToggleLabel(cb, toggleBtn);
    notifyBlockHeight(cb, root);
    return;
  }

  const existingFlight = inFlightRenders.get(cb);
  if (existingFlight && existingFlight.themeKey === themeKey && existingFlight.code === code) {
    return;
  }

  inFlightRenders.set(cb, { themeKey, code });
  if (!stage.querySelector("svg")) {
    const loading = document.createElement("div");
    loading.className = "md-mermaid-loading";
    loading.textContent = "正在渲染图表…";
    stage.replaceChildren(loading);
    zoomBtn.disabled = true;
  }

  void renderWithQueue(code, themeKey, tokens)
    .then((entry) => {
      const latestFlight = inFlightRenders.get(cb);
      if (latestFlight && latestFlight.themeKey === themeKey && latestFlight.code === code) {
        inFlightRenders.delete(cb);
      }
      if (!cb.isConnected || !root.isConnected || !isMermaidLang(cb.dataset.lang ?? "")) {
        return;
      }
      const latestBody = cb.querySelector("code.md-code-body");
      const latestCode = latestBody ? collectCodeBody(latestBody) : "";
      if (latestCode !== code) return;

      const latestTheme = readPaletteForRoot(root).themeKey;
      if (latestTheme !== themeKey) {
        processMermaidBlock(cb, root, true);
        return;
      }

      cb.dataset.mermaidKey = fullKey;
      injectCachedSvg(cb, stage, zoomBtn, entry);
      syncToggleLabel(cb, toggleBtn);
      notifyBlockHeight(cb, root);
    })
    .catch((err) => {
      const latestFlight = inFlightRenders.get(cb);
      if (latestFlight && latestFlight.themeKey === themeKey && latestFlight.code === code) {
        inFlightRenders.delete(cb);
      }
      if (!cb.isConnected || !root.isConnected || !isMermaidLang(cb.dataset.lang ?? "")) {
        return;
      }
      const latestBody = cb.querySelector("code.md-code-body");
      const latestCode = latestBody ? collectCodeBody(latestBody) : "";
      if (latestCode !== code) return;

      delete cb.dataset.mermaidKey;
      renderErrorInStage(cb, stage, zoomBtn, sanitizeErrorMessage(err));
      syncToggleLabel(cb, toggleBtn);
      notifyBlockHeight(cb, root);
    });
}

function flushAllRoots(forceReapply = false): void {
  if (typeof document === "undefined") return;
  for (const root of Array.from(roots.keys())) {
    if (!root.isConnected) {
      roots.delete(root);
      continue;
    }
    if (root.closest(".hidden")) continue;
    const blocks = root.querySelectorAll<HTMLElement>(".md-code-block");
    for (const cb of Array.from(blocks)) {
      processMermaidBlock(cb, root, forceReapply);
    }
  }
}

function findOwnerRoot(cb: HTMLElement): HTMLElement | null {
  for (const root of roots.keys()) {
    if (root.isConnected && root.contains(cb)) return root;
  }
  return null;
}

export function registerMermaidRoot(root: HTMLElement, opts?: MermaidRootOptions): void {
  roots.set(root, opts ?? {});
  scheduleMermaidRender(undefined, { immediate: true });
}

export function unregisterMermaidRoot(root: HTMLElement): void {
  roots.delete(root);
}

export function scheduleMermaidRender(
  dirtyCodeBlock?: HTMLElement,
  opts?: { immediate?: boolean }
): void {
  if (typeof document === "undefined") return;

  if (dirtyCodeBlock !== undefined) {
    const prevTimer = blockTimers.get(dirtyCodeBlock);
    if (prevTimer !== undefined) {
      clearTimeout(prevTimer);
      blockTimers.delete(dirtyCodeBlock);
    }

    if (opts?.immediate) {
      const owner = findOwnerRoot(dirtyCodeBlock);
      if (owner) processMermaidBlock(dirtyCodeBlock, owner);
      return;
    }

    const tid = window.setTimeout(() => {
      blockTimers.delete(dirtyCodeBlock);
      const owner = findOwnerRoot(dirtyCodeBlock);
      if (owner) processMermaidBlock(dirtyCodeBlock, owner);
    }, EDIT_DEBOUNCE_MS);
    blockTimers.set(dirtyCodeBlock, tid);
    return;
  }

  if (bulkRafId !== 0 || bulkTimerId !== 0) return;
  if (typeof requestAnimationFrame === "function") {
    bulkRafId = requestAnimationFrame(() => {
      bulkRafId = 0;
      flushAllRoots(false);
    });
  } else {
    bulkTimerId = window.setTimeout(() => {
      bulkTimerId = 0;
      flushAllRoots(false);
    }, 16);
  }
}

export function refreshMermaidDiagrams(): void {
  if (typeof document === "undefined" || roots.size === 0) return;
  if (themeRefreshRafId !== 0) return;
  const run = (): void => {
    themeRefreshRafId = 0;
    flushAllRoots(true);
  };
  if (typeof requestAnimationFrame === "function") {
    themeRefreshRafId = requestAnimationFrame(run);
  } else {
    themeRefreshRafId = window.setTimeout(run, 16);
  }
}

export function relayoutMermaidDiagrams(): void {
  if (typeof document === "undefined" || roots.size === 0) return;
  for (const root of Array.from(roots.keys())) {
    if (!root.isConnected || root.closest(".hidden")) continue;
    const blocks = root.querySelectorAll<HTMLElement>(".md-code-block.md-mermaid-block");
    for (const cb of Array.from(blocks)) {
      const entry = renderedBlockSvgs.get(cb);
      const canvas = cb.querySelector<HTMLElement>(".md-mermaid-canvas");
      const svg = canvas?.querySelector("svg");
      if (entry && canvas && svg instanceof SVGElement) {
        applySvgSizing(canvas, svg, entry);
        notifyBlockHeight(cb, root);
      }
    }
  }
}

export function revealMermaidSource(codeBlock: Element): void {
  if (!(codeBlock instanceof HTMLElement)) return;
  if (!codeBlock.classList.contains("md-mermaid-block")) return;
  const wasShown = codeBlock.classList.contains("md-mermaid-show-source");
  codeBlock.classList.add("md-mermaid-show-source");
  const toggleBtn = codeBlock.querySelector<HTMLButtonElement>("button.md-mermaid-toggle");
  if (toggleBtn) {
    syncToggleLabel(codeBlock, toggleBtn);
  }
  if (!wasShown) {
    const owner = findOwnerRoot(codeBlock);
    if (owner) notifyBlockHeight(codeBlock, owner);
  }
}

/* ---- Interactive Lightbox Modal ---- */

export function openMermaidLightbox(cb: HTMLElement): void {
  const entry = renderedBlockSvgs.get(cb);
  if (!entry || typeof document === "undefined") return;

  const modalRoot = document.getElementById("modal-root") ?? document.body;
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop md-mermaid-modal-backdrop";

  const dialog = document.createElement("div");
  dialog.className = "md-mermaid-modal";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", "Mermaid 图表预览");

  const head = document.createElement("div");
  head.className = "md-mermaid-modal-head";

  const title = document.createElement("span");
  title.className = "md-mermaid-modal-title";
  title.textContent = "Mermaid 图表预览";

  const tools = document.createElement("div");
  tools.className = "md-mermaid-modal-tools";

  const btnZoomOut = document.createElement("button");
  btnZoomOut.type = "button";
  btnZoomOut.className = "md-mermaid-modal-btn";
  btnZoomOut.textContent = "−";
  btnZoomOut.setAttribute("aria-label", "缩小");

  const btnZoomPct = document.createElement("button");
  btnZoomPct.type = "button";
  btnZoomPct.className = "md-mermaid-modal-btn md-mermaid-modal-pct";
  btnZoomPct.title = "重置为 100%";

  const btnZoomIn = document.createElement("button");
  btnZoomIn.type = "button";
  btnZoomIn.className = "md-mermaid-modal-btn";
  btnZoomIn.textContent = "+";
  btnZoomIn.setAttribute("aria-label", "放大");

  const btnFit = document.createElement("button");
  btnFit.type = "button";
  btnFit.className = "md-mermaid-modal-btn";
  btnFit.textContent = "适应窗口";

  const btnClose = document.createElement("button");
  btnClose.type = "button";
  btnClose.className = "modal-close";
  btnClose.textContent = "×";
  btnClose.setAttribute("aria-label", "关闭预览");

  tools.append(btnZoomOut, btnZoomPct, btnZoomIn, btnFit, btnClose);
  head.append(title, tools);

  const viewport = document.createElement("div");
  viewport.className = "md-mermaid-modal-viewport";

  const stage = document.createElement("div");
  stage.className = "md-mermaid-modal-stage";
  stage.innerHTML = scopeSvgIds(entry.svg, entry.baseId, nextInstanceId());
  for (const script of Array.from(stage.querySelectorAll("script"))) {
    script.remove();
  }
  const svgEl = stage.querySelector("svg");
  if (svgEl instanceof SVGElement) {
    svgEl.style.width = `${entry.vbW}px`;
    svgEl.style.height = `${entry.vbH}px`;
    svgEl.style.maxWidth = "none";
  }

  viewport.appendChild(stage);
  dialog.append(head, viewport);
  backdrop.appendChild(dialog);
  modalRoot.appendChild(backdrop);

  let scale = 1;
  let tx = 0;
  let ty = 0;
  let dragging = false;
  let dragPointerId = -1;
  let startX = 0;
  let startY = 0;
  let baseTx = 0;
  let baseTy = 0;

  const applyTransform = (): void => {
    stage.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px) scale(${scale.toFixed(3)})`;
    btnZoomPct.textContent = `${Math.round(scale * 100)}%`;
  };

  const fitToViewport = (): void => {
    const vpW = Math.max(200, viewport.clientWidth - 48);
    const vpH = Math.max(200, viewport.clientHeight - 48);
    const fit = Math.min(vpW / entry.vbW, vpH / entry.vbH);
    scale = Math.max(LIGHTBOX_MIN_SCALE, Math.min(1.5, fit));
    tx = 0;
    ty = 0;
    applyTransform();
  };

  const stepScale = (factor: number): void => {
    scale = Math.max(LIGHTBOX_MIN_SCALE, Math.min(LIGHTBOX_MAX_SCALE, scale * factor));
    applyTransform();
  };

  const close = (): void => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerUp);
    backdrop.remove();
    prevFocus?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      stepScale(1.15);
    } else if (e.key === "-") {
      e.preventDefault();
      stepScale(1 / 1.15);
    } else if (e.key === "0") {
      e.preventDefault();
      scale = 1;
      tx = 0;
      ty = 0;
      applyTransform();
    }
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (!dragging || (e.pointerId ?? 0) !== dragPointerId) return;
    tx = baseTx + (e.clientX - startX);
    ty = baseTy + (e.clientY - startY);
    applyTransform();
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (!dragging || (e.pointerId ?? 0) !== dragPointerId) return;
    dragging = false;
    viewport.classList.remove("is-dragging");
  };

  viewport.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    dragPointerId = e.pointerId ?? 0;
    startX = e.clientX;
    startY = e.clientY;
    baseTx = tx;
    baseTy = ty;
    viewport.classList.add("is-dragging");
  });

  viewport.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      stepScale(factor);
    },
    { passive: false }
  );

  btnZoomOut.onclick = () => stepScale(1 / 1.2);
  btnZoomIn.onclick = () => stepScale(1.2);
  btnZoomPct.onclick = () => {
    scale = 1;
    tx = 0;
    ty = 0;
    applyTransform();
  };
  btnFit.onclick = fitToViewport;
  btnClose.onclick = close;
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) close();
  });

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerUp);

  requestAnimationFrame(fitToViewport);
  btnClose.focus({ preventScroll: true });
}
