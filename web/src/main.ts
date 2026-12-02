import "jspreadsheet-ce/dist/jspreadsheet.css";
import "../app.css";

import * as api from "./api";
import type {
  CellStyle,
  Doc,
  MdImageRef,
  PendingWebOpen,
  Prefs,
  RecentDocGroup,
  RecentFolder,
  RecentFolderGroup,
  RecentItem,
  Sheet,
  SidebarMode,
  SidebarSide,
  TextLang,
  ThemeMode,
  ToolbarPos,
  UiStyle,
  WebDocGroup,
  WebDocItem,
  WebDocsLibrary,
  WebGroupColor,
  WebTabEvent,
} from "./api";
import { createToolbarDock } from "./toolbarDock";
import {
  store,
  getActiveTab,
  getPaneTab,
  findPaneByTabId,
  isSplit,
  setActivePane,
  setSplitRatio,
  createTab,
  createStartTab,
  createWebTab,
  replaceTabDoc,
  replaceTabWithWeb,
  setActiveTabId,
  findTabByPath,
  findTabByWebUrl,
  findTabById,
  findNestedTabByParent,
  openLinkedSplit,
  removeTab,
  reorderTab,
  splitWithTab,
  swapSplitPanes,
  closeSplitPane,
  hasAnyDirtyTab,
  uniqueUntitledName,
  type DocTab,
  type NestedBreadcrumbFrame,
  type WebTabState,
} from "./store";
import { pageyLogoSvg, pageyToolLogoSvg } from "./brand";
import { createTabDragController, type SplitSide } from "./tabDrag";
import { maxRowWidth } from "./sheetWindow";
import { refreshMermaidDiagrams, relayoutMermaidDiagrams } from "./mdMermaid";
import {
  mountSheet,
  selectionTSV,
  pasteTSV,
  clearSelection,
  colName,
  parseCellName,
  cellStyleAt,
  type SheetHandle,
  type SheetHooks,
} from "./sheet";
import {
  mountDocx,
  type DocxFormatState,
  type DocxHandle,
  type DocxInlineStyle,
  type DocxStats,
  type OutlineItem,
} from "./docx";
import {
  mountMarkdown,
  type MdBlockKind,
  type MdContextInfo,
  type MdFormatState,
  type MdHandle,
  type MdStats,
  type MdViewMode,
} from "./markdown";
import {
  findHeadingBlockByAnchor,
  resolveMdLinkTarget,
  type MdOpenLinkOptions,
} from "./mdLinks";
import {
  mountTextEditor,
  type TextHandle,
  type TextStats,
  type TextToolbarState,
} from "./textEditor";
import {
  CODE_LANG_ORDER,
  TEXT_FORMATS,
  inferTextLang,
  isTextExt,
} from "./textFormats";
import {
  type JsonNodeHit,
  type NestedJsonEntry,
  encodeContainerWriteBack,
  encodeNestedJsonWriteBack,
  findJsonNodeByPath,
  formatJsonLossless,
  formatNestedBadgeSummary,
  tryUnescapeSelectionToJson,
  unwrapNestedJsonString,
} from "./nestedJson";
import {
  ICONS,
  closeActiveModal,
  closePopovers,
  confirmDialog,
  getActivePopoverTag,
  hasOpenModal,
  hasOpenPopover,
  openColorPicker,
  openMenu,
  openPopover,
  promptLinkDialog,
  setOverlayChangeListener,
  showShortcutsModal,
  toast,
  type MenuItem,
} from "./ui";
import { badgeKind, openRecentPopover } from "./recent";
import { createFilesSidebar } from "./filesSidebar";
import {
  clampSidebarWidth,
  createFolderSidebar,
  DEFAULT_SIDEBAR_WIDTH,
} from "./folderSidebar";
import { openAppearancePopover } from "./appearance";
import { renderWelcome } from "./welcome";
import { DEFAULT_NEW_FORMAT, type NewDocFormat } from "./docFormats";
import { openNewDocModal } from "./newDocModal";
import { createFindBar, type FindTarget } from "./find";
import {
  initPaperSelectionHighlight,
  syncPaperSelectionHighlight,
} from "./paperSelection";
import {
  detectWebProvider,
  displayWebDocTitle,
  formatWebUrlHost,
  isPlaceholderWebTitle,
  isTransientWebUrl,
  normalizeInputWebUrl,
  WEB_PROVIDERS,
} from "./webDocs";
import { createWebTabManager } from "./webTabController";
import {
  createWebDocsSidebar,
  openGroupPromptModal,
  openWebDocEditModal,
  openWebUrlModal,
} from "./webDocsSidebar";
import { openWebHistoryModal } from "./webHistoryModal";
import {
  buildExcerptTargets,
  buildNativeExcerptMenuSpec,
  effectiveExcerptBookPath,
  formatExcerptForTarget,
  isWritableExcerptDoc,
  joinTextWithBlankLine,
  type ExcerptPayload,
  type ExcerptSource,
  type ExcerptTarget,
  type WritableExcerptKind,
} from "./excerpt";
import { openExcerptModal, type ExcerptBookUpdateResult } from "./excerptModal";
import {
  DEFAULT_OUTLINE_WIDTH,
  bindOutlineResizer,
  clampOutlineWidth,
} from "./outlineResizer";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const urlParams = new URLSearchParams(window.location.search);
const EMBED_MODE = urlParams.get("embed") === "1";
const EMBED_CHROME: "compact" | "workspace" =
  urlParams.get("chrome") === "workspace" ? "workspace" : "compact";
let embedReadOnly = false;

if (EMBED_MODE) {
  document.documentElement.dataset.embed = "1";
  document.body.dataset.embed = "1";
  document.documentElement.dataset.embedChrome = EMBED_CHROME;
  document.body.dataset.embedChrome = EMBED_CHROME;
}

function postToParent(payload: Record<string, unknown>): void {
  if (EMBED_MODE && window.parent && window.parent !== window) {
    window.parent.postMessage(payload, window.location.origin);
  }
}

function setEmbedReadOnly(ro: boolean): void {
  embedReadOnly = ro;
  if (ro) {
    document.documentElement.dataset.embedReadonly = "1";
  } else {
    delete document.documentElement.dataset.embedReadonly;
  }
  if (store.doc?.kind === "text") {
    activeText()?.setReadOnly(ro);
  }
}

function mustQuery<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`Missing element: ${selector}`);
  return el;
}

const paneTabsEl = (idx: 0 | 1): HTMLElement => $(idx === 0 ? "tabs" : "tabs-1");

const appBgLayer = $("app-bg-layer");
const workspaceEl = $("workspace");
const folderSidebarEl = $("folder-sidebar");
const folderResizerEl = $("folder-resizer");
const main = $("main");
const splitResizer = $("split-resizer");
const splitDropPreview = $("split-drop-preview");
const brandLogo = $<HTMLButtonElement>("brand-logo");
const brandLogoSvg = $("brand-logo-svg");
const brandTabCount = $("brand-tab-count");
const btnToolbar = $<HTMLButtonElement>("btn-toolbar");
const btnToolbarSvg = $("btn-toolbar-svg");
const docTabsEl = $("doc-tabs");
const btnTabAdd = $<HTMLButtonElement>("doc-tab-add");
const btnFolderSidebar = $<HTMLButtonElement>("btn-folder-sidebar");
const welcomeSidebar = $<HTMLButtonElement>("welcome-sidebar");
const docBadge = $("doc-badge");
const docMeta = $("doc-meta");
const nameText = $("name-text");
const btnReveal = $<HTMLButtonElement>("btn-reveal");
const mdBgBtn = $<HTMLButtonElement>("md-bg-btn");
const mdBgDot = $("md-bg-dot");
const dirtyPill = $("dirty-pill");
const dirtyDot = $("dirty-dot");
const btnSave = $<HTMLButtonElement>("btn-save");
const btnRecent = $<HTMLButtonElement>("btn-recent");
const btnFind = $<HTMLButtonElement>("btn-find");
const btnOutline = $<HTMLButtonElement>("btn-outline");
const btnAppear = $<HTMLButtonElement>("btn-appear");
const welcomeAppear = $<HTMLButtonElement>("welcome-appear");
const btnTheme = $<HTMLButtonElement>("btn-theme");
const welcomeTheme = $<HTMLButtonElement>("welcome-theme");
const btnStyle = $<HTMLButtonElement>("btn-style");
const welcomeStyle = $<HTMLButtonElement>("welcome-style");
const outlinePanel = $("outline-panel");
const outlineResizerEl = $("outline-resizer");
const outlineList = $("outline-list");
const findHost = $("find-bar");
const namebox = $<HTMLInputElement>("namebox");
const fxInput = $<HTMLInputElement>("fx-input");
const fxActions = $("fx-actions");
const colorBar = $("fmt-color-bar");
const bgBar = $("fmt-bg-bar");
const statusLeft = $("status-left");
const statusAgg = $<HTMLButtonElement>("status-agg");
const zoomResetBtn = $<HTMLButtonElement>("zoom-reset");
const dropOverlay = $("drop-overlay");
const dropTitle = $("drop-title");
const dropSub = $("drop-sub");
const docxStyleSel = $<HTMLSelectElement>("docx-style");
const docxTableTools = $("docx-table-tools");
const mdBlockSel = $<HTMLSelectElement>("md-block");
const mdTableTools = $("md-table-tools");
const textLangSel = $<HTMLSelectElement>("text-lang");
if (EMBED_MODE) {
  for (const lang of CODE_LANG_ORDER) {
    const opt = document.createElement("option");
    opt.value = lang;
    opt.textContent = TEXT_FORMATS[lang].label;
    textLangSel.appendChild(opt);
  }
}
const textLintBtn = $<HTMLButtonElement>("text-lint");
const textFormatBtn = $<HTMLButtonElement>("text-format");
const textMinifyBtn = $<HTMLButtonElement>("text-minify");
const textNestedBtn = $<HTMLButtonElement>("text-nested");
const textNestedLabel = $("text-nested-label");
const textFoldBtn = $<HTMLButtonElement>("text-fold");
const textUnfoldBtn = $<HTMLButtonElement>("text-unfold");
const textWrapBtn = $<HTMLButtonElement>("text-wrap");
const textReadOnlyBtn = $<HTMLButtonElement>("text-readonly");

const fmtEls = {
  b: $("fmt-b"),
  i: $("fmt-i"),
  u: $("fmt-u"),
  s: $("fmt-s"),
  wrap: $("fmt-wrap"),
  al: $("fmt-al"),
  ac: $("fmt-ac"),
  ar: $("fmt-ar"),
  merge: $("fmt-merge"),
  border: $("fmt-border-btn"),
  valign: $("fmt-valign-btn"),
  numfmt: $("fmt-numfmt-btn"),
  freeze: $("fmt-freeze-btn"),
  size: $<HTMLSelectElement>("fmt-size"),
};

const docxEls = {
  b: $("docx-b"),
  i: $("docx-i"),
  u: $("docx-u"),
  s: $("docx-s"),
  al: $("docx-al"),
  ac: $("docx-ac"),
  ar: $("docx-ar"),
  aj: $("docx-aj"),
  list: $("docx-list"),
  olist: $("docx-olist"),
  spacing: $("docx-spacing-btn"),
  size: $<HTMLSelectElement>("docx-size"),
  colorBar: $("docx-color-bar"),
  bgBar: $("docx-bg-bar"),
};

const mdEls = {
  b: $("md-b"),
  i: $("md-i"),
  s: $("md-s"),
  code: $("md-code"),
  link: $("md-link"),
  ul: $("md-ul"),
  ol: $("md-ol"),
  task: $("md-task"),
  codeblock: $("md-codeblock"),
  source: $("md-source"),
  split: $<HTMLButtonElement>("md-split"),
};

interface PaneRuntime {
  idx: 0 | 1;
  paneEl: HTMLElement;
  headerEl: HTMLElement;
  bodyEl: HTMLElement;
  tabsEl: HTMLElement;
  mountedTabId: string | null;
  mountedDocRef: Doc | null;
  mountedSheetIdx: number;
  sheet: SheetHandle | null;
  docx: DocxHandle | null;
  md: MdHandle | null;
  text: TextHandle | null;
  sel: [number, number, number, number] | null;
  docxStats: DocxStats | null;
  docxState: DocxFormatState | null;
  docxOutline: OutlineItem[] | null;
  mdStats: MdStats | null;
  mdState: MdFormatState | null;
  mdOutline: OutlineItem[] | null;
  textStats: TextStats | null;
  textState: TextToolbarState | null;
  textOutline: OutlineItem[] | null;
}

function createPaneRuntime(idx: 0 | 1): PaneRuntime {
  const paneEl = $(idx === 0 ? "pane-0" : "pane-1");
  return {
    idx,
    paneEl,
    headerEl: mustQuery(paneEl, ".pane-header"),
    bodyEl: mustQuery(paneEl, ".pane-body"),
    tabsEl: paneTabsEl(idx),
    mountedTabId: null,
    mountedDocRef: null,
    mountedSheetIdx: 0,
    sheet: null,
    docx: null,
    md: null,
    text: null,
    sel: null,
    docxStats: null,
    docxState: null,
    docxOutline: null,
    mdStats: null,
    mdState: null,
    mdOutline: null,
    textStats: null,
    textState: null,
    textOutline: null,
  };
}

const panesRt: [PaneRuntime, PaneRuntime] = [
  createPaneRuntime(0),
  createPaneRuntime(1),
];

const activePaneRt = (): PaneRuntime => panesRt[store.activePane];
const activeSheet = (): SheetHandle | null => activePaneRt().sheet;
const activeDocx = (): DocxHandle | null => activePaneRt().docx;
const activeMd = (): MdHandle | null => activePaneRt().md;
const activeText = (): TextHandle | null => activePaneRt().text;
const activeFindTarget = (): FindTarget | null => {
  const tab = getActiveTab();
  if (tab?.doc?.kind === "web") {
    return createWebFindTarget(tab.id);
  }
  return activeSheet() ?? activeDocx() ?? activeMd() ?? activeText();
};
const activeSel = (): [number, number, number, number] | null => activePaneRt().sel;
const setActiveSel = (v: [number, number, number, number] | null): void => {
  activePaneRt().sel = v;
};

function findPaneRtByTabId(tabId: string): PaneRuntime | null {
  for (const rt of panesRt) {
    if (rt.mountedTabId === tabId) return rt;
  }
  return null;
}

brandLogoSvg.innerHTML = pageyLogoSvg(24, "tabbar");
btnToolbarSvg.innerHTML = pageyToolLogoSvg(22);
docTabsEl.addEventListener(
  "wheel",
  (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      docTabsEl.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  },
  { passive: false }
);

type PageyWindowApi = Window & {
  __pageyStartDrag?: () => void;
  __pageyZoomWindow?: () => void;
  __pageyMinimizeWindow?: () => void;
  __pageyCloseWindow?: () => void;
  __pageyToggleFullScreen?: () => void;
  __pageyFocusWindow?: () => void;
  __pageyMenuAction?: (action: string) => void;
  __pageyWebTabEvent?: (ev: WebTabEvent) => void;
};

function bindNativeWindowDrag(el: HTMLElement | null): void {
  if (!el) return;
  el.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const target = e.target as Element | null;
    if (
      target?.closest(
        "button, a, input, select, .doc-tab, .doc-tab-close, .doc-tab-add, #welcome-utils, #win-controls"
      )
    ) {
      return;
    }
    const win = window as PageyWindowApi;
    if (e.detail === 2) {
      e.preventDefault();
      win.__pageyZoomWindow?.();
    } else if (e.detail === 1) {
      win.__pageyStartDrag?.();
    }
  });
}

bindNativeWindowDrag(document.getElementById("titlebar-drag"));
bindNativeWindowDrag(document.getElementById("doc-tabs-bar"));

const ZOOM_STEPS = [75, 85, 90, 100, 110, 125, 140, 150] as const;

let lastAggCopy = "";
let dragDepth = 0;
let sheetPainter: { style: CellStyle; locked: boolean } | null = null;
let docxPainter: { style: DocxInlineStyle; locked: boolean } | null = null;
let paintingSheet = false;
let curDocxState: DocxFormatState | null = null;

// Formula bar edit state (fixes silent-discard-on-blur bug)
let fxEditing: [number, number] | null = null;
let fxDirty = false;
let fxCancelled = false;

function resetFxEditState(): void {
  fxEditing = null;
  fxDirty = false;
  fxCancelled = false;
  fxActions.classList.add("hidden");
}

function cancelPainters(): void {
  sheetPainter = null;
  docxPainter = null;
  panesRt[0].sheet?.setPainterCursor(false);
  panesRt[1].sheet?.setPainterCursor(false);
  panesRt[0].docx?.setPainterCursor(false);
  panesRt[1].docx?.setPainterCursor(false);
  $("fmt-painter").classList.remove("active");
  $("docx-painter").classList.remove("active");
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const sheetLabel = (s: Sheet, i: number): string =>
  s.newName || s.name || `Sheet${i + 1}`;
const isSheet = (): boolean =>
  !!store.doc && (store.doc.kind === "xlsx" || store.doc.kind === "csv");

function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function paneKindOf(
  tab: DocTab | null
): "none" | "docx" | "md" | "xlsx" | "csv" | "text" | "web" {
  if (!tab?.doc) return "none";
  if (tab.doc.kind === "web") return "web";
  if (tab.doc.kind === "docx") return "docx";
  if (tab.doc.kind === "md") return "md";
  if (tab.doc.kind === "csv") return "csv";
  if (tab.doc.kind === "text") return "text";
  return "xlsx";
}

/* ---- web tabs & online docs manager ---- */

const SUPPORTED_DOWNLOAD_EXTS = new Set([
  ".xlsx",
  ".docx",
  ".csv",
  ".md",
  ".markdown",
  ".yaml",
  ".yml",
  ".json",
  ".jsonl",
  ".ndjson",
  ".xml",
  ".sql",
  ".txt",
]);

const webFindAdapters = new Map<string, FindTarget>();

function createWebFindTarget(tabId: string): FindTarget {
  const cached = webFindAdapters.get(tabId);
  if (cached) return cached;
  let lastQuery = "";
  let lastIdx = -1;
  const target: FindTarget = {
    find(query: string): number {
      lastQuery = query;
      lastIdx = -1;
      return query ? 1000 : 0;
    },
    goto(nextIdx: number): void {
      if (!lastQuery) return;
      const backwards =
        lastIdx >= 0 && (nextIdx - lastIdx + 1000) % 1000 > 500;
      lastIdx = nextIdx;
      webTabMgr.find(tabId, lastQuery, backwards);
    },
    replace(): number {
      return lastQuery ? 1000 : 0;
    },
    replaceAll(): number {
      return 0;
    },
    clear(): void {
      lastQuery = "";
      lastIdx = -1;
      webTabMgr.clearFind(tabId);
    },
  };
  webFindAdapters.set(tabId, target);
  return target;
}

const pendingTitleVisitSync = new Map<string, { url: string; title: string }>();
const titleSyncInFlight = new Set<string>();
const lastRecordedCanonicalByTab = new Map<string, string>();
const metaSyncTimers = new Map<string, number>();
const lastSyncedMetaByTab = new Map<
  string,
  { canonicalUrl: string; title: string }
>();
const lastHistoryMetaByTab = new Map<
  string,
  { canonicalUrl: string; title: string }
>();

function seedWebTabHistoryMeta(tabId: string, canonicalUrl: string, title?: string): void {
  const cleanTitle = title?.trim() ?? "";
  lastHistoryMetaByTab.set(tabId, {
    canonicalUrl,
    title: cleanTitle && !isPlaceholderWebTitle(cleanTitle, canonicalUrl) ? cleanTitle : "",
  });
}

function scheduleWebTabMetaSync(tabId: string): void {
  const existing = metaSyncTimers.get(tabId);
  if (existing !== undefined) {
    window.clearTimeout(existing);
  }
  const timerId = window.setTimeout(() => {
    metaSyncTimers.delete(tabId);
    void flushWebTabMetaSync(tabId);
  }, 600);
  metaSyncTimers.set(tabId, timerId);
}

async function openExternalUrl(url: string): Promise<void> {
  try {
    await api.openExternal(url);
  } catch (e) {
    const msg = errMsg(e);
    if (msg === "no window") {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    toast(msg, "error");
  }
}

async function flushWebTabMetaSync(tabId: string): Promise<void> {
  if (titleSyncInFlight.has(tabId)) return;
  titleSyncInFlight.add(tabId);
  try {
    while (pendingTitleVisitSync.has(tabId)) {
      const next = pendingTitleVisitSync.get(tabId)!;
      pendingTitleVisitSync.delete(tabId);
      const tab = findTabById(tabId);
      if (!tab?.web || isTransientWebUrl(next.url)) continue;
      const norm = normalizeInputWebUrl(next.url);
      if (!norm) continue;
      if (tab.web.canonicalUrl !== norm.canonicalUrl) {
        tab.web.canonicalUrl = norm.canonicalUrl;
        if (tab.doc) tab.doc.path = norm.canonicalUrl;
      }
      const hasRealTitle = !isPlaceholderWebTitle(next.title, next.url);
      const prevHist = lastHistoryMetaByTab.get(tabId);
      const sameHistCanon = prevHist?.canonicalUrl === norm.canonicalUrl;
      if (!sameHistCanon || (hasRealTitle && prevHist?.title !== next.title)) {
        const histRes = await api
          .recordWebHistory({
            url: next.url,
            title: hasRealTitle ? next.title : undefined,
            updateTitleOnly: sameHistCanon,
          })
          .catch(() => null);
        if (histRes) {
          lastHistoryMetaByTab.set(tabId, {
            canonicalUrl: histRes.entry?.canonicalUrl ?? norm.canonicalUrl,
            title: hasRealTitle
              ? next.title
              : sameHistCanon
                ? (prevHist?.title ?? "")
                : "",
          });
        }
      }

      // Only update titles for links already in the curated online-docs library.
      // Navigating away within a tab never implicitly creates new library entries.
      const existingLibItem = store.webDocs.items.find(
        (it) => it.canonicalUrl === norm.canonicalUrl
      );
      if (!existingLibItem) {
        const hadDocBinding =
          Boolean(tab.web.docId) || lastRecordedCanonicalByTab.has(tabId);
        tab.web.docId = undefined;
        lastRecordedCanonicalByTab.delete(tabId);
        lastSyncedMetaByTab.delete(tabId);
        if (hadDocBinding) {
          webTabMgr.refreshTabChrome(tabId);
        }
        continue;
      }

      tab.web.docId = existingLibItem.id;
      lastRecordedCanonicalByTab.set(tabId, existingLibItem.canonicalUrl);
      const lastSynced = lastSyncedMetaByTab.get(tabId);
      if (
        !hasRealTitle ||
        existingLibItem.title === next.title ||
        (lastSynced?.canonicalUrl === existingLibItem.canonicalUrl &&
          lastSynced.title === next.title)
      ) {
        webTabMgr.refreshTabChrome(tabId);
        continue;
      }

      const res = await api
        .visitWebDoc({
          url: next.url,
          title: next.title,
          updateTitleOnly: true,
        })
        .catch(() => null);
      if (!res) continue;
      if (res.item) {
        if (tab.web) tab.web.docId = res.item.id;
        lastRecordedCanonicalByTab.set(tabId, res.item.canonicalUrl);
      }
      lastSyncedMetaByTab.set(tabId, {
        canonicalUrl: res.item?.canonicalUrl ?? existingLibItem.canonicalUrl,
        title: next.title,
      });
      store.webDocs = res.library;
      renderWebDocsSidebar();
      webTabMgr.refreshTabChrome(tabId);
      refreshOpenWelcomes();
    }
  } finally {
    titleSyncInFlight.delete(tabId);
  }
}

let webTabsSupported = false;

const webTabMgr = createWebTabManager({
  getTabById: (tabId) => findTabById(tabId),
  getLibrary: () => store.webDocs,
  onOpenCategorize: (tab) => {
    void openCategorizeForWebTab(tab);
  },
  onRequestExcerpt: (tab) => {
    void openExcerptPickerForWebTab(tab);
  },
  onNativeExcerpt: (ev) => {
    void handleNativeWebTabExcerpt(ev);
  },
  onToggleExcerptPlain: () => {
    void toggleExcerptPlainPref();
  },
  onCopyUrl: (url) => {
    api
      .setClipboard(url)
      .then(() => toast("已复制链接", "success"))
      .catch((e) => toast(errMsg(e), "error"));
  },
  onOpenExternal: (url) => {
    void openExternalUrl(url);
  },
  onLoadError: (_tabId, msg) => {
    toast(`页面加载失败：${msg}`, "error");
  },
  onTabLoadingChange: (tabId, loading) => {
    for (const el of docTabsEl.querySelectorAll<HTMLElement>(".doc-tab")) {
      if (el.dataset.tabId === tabId) {
        el.classList.toggle("is-loading", loading);
      }
    }
  },
  onTabMetaChange: (tabId, meta) => {
    const tab = findTabById(tabId);
    if (!tab?.web || !tab.doc || tab.doc.kind !== "web") return;
    const prevName = tab.doc.name;
    const prevProvider = tab.web.provider;
    if (meta.url) {
      tab.web.url = meta.url;
      tab.web.provider = detectWebProvider(meta.url);
    }
    const cleanTitle = meta.title.trim();
    if (cleanTitle && !isPlaceholderWebTitle(cleanTitle, tab.web.url)) {
      tab.web.title = cleanTitle;
      tab.doc.name = cleanTitle;
    }
    if (tab.doc.name !== prevName || tab.web.provider !== prevProvider) {
      renderDocTabs();
      if (tabId === store.activeTabId) refreshTitle();
      const rt = findPaneRtByTabId(tabId);
      if (rt && isSplit()) renderPaneHeader(rt, tab, true);
    }
    if (!isTransientWebUrl(tab.web.url)) {
      pendingTitleVisitSync.set(tabId, {
        url: tab.web.url,
        title: tab.web.title,
      });
      scheduleWebTabMetaSync(tabId);
    }
  },
  onOpenNewWebTab: (url) => {
    void openWebUrl(url, { recordToLibrary: false });
  },
  onFocusTab: (tabId) => {
    const paneIdx = findPaneByTabId(tabId);
    if (paneIdx !== null && isSplit() && store.activePane !== paneIdx) {
      focusPane(paneIdx);
    }
  },
  onDownloadFinished: (path, filename) => {
    const ext = extOf(filename || path);
    if (SUPPORTED_DOWNLOAD_EXTS.has(ext)) {
      void (async () => {
        try {
          const doc = await api.open(path);
          openDocInTab(doc);
          void refreshPrefs();
          toast(`已下载并打开 ${filename}`, "success");
        } catch {
          toast(`已下载到 ${filename}`, "info");
        }
      })();
    } else {
      toast(`已下载到 ${filename}`, "info");
    }
  },
});

setOverlayChangeListener((open) => {
  webTabMgr.setSuspendedReason("overlay", open);
});

(window as PageyWindowApi).__pageyWebTabEvent = (ev: WebTabEvent) => {
  webTabMgr.handleNativeEvent(ev);
};

/* ---- tab drag & split resizer ---- */

const tabDrag = createTabDragController(
  $("doc-tabs-bar"),
  docTabsEl,
  main,
  splitDropPreview,
  {
    canSplit: () => store.tabs.length >= 2,
    onReorder: (tabId, targetIdx) => {
      if (reorderTab(tabId, targetIdx)) renderDocTabs();
    },
    onSplit: (tabId, side) => {
      splitIntoPane(tabId, side);
    },
    onDragStateChange: (active) => {
      webTabMgr.setSuspendedReason("tab-drag", active);
    },
  }
);

function fitAllMountedSheets(): void {
  panesRt[0].sheet?.fit(0);
  panesRt[1].sheet?.fit(0);
}

let resizingSplit = false;
let splitMainRect: DOMRect | null = null;
let splitRafId = 0;
let splitPendingClientX = 0;

function applySplitRatioStyle(): void {
  main.style.setProperty("--split-ratio", `${store.splitRatio * 100}%`);
}

function flushSplitPointerMove(): void {
  splitRafId = 0;
  if (!resizingSplit || !splitMainRect || splitMainRect.width <= 0) return;
  setSplitRatio((splitPendingClientX - splitMainRect.left) / splitMainRect.width);
  applySplitRatioStyle();
}

function onSplitPointerMove(e: PointerEvent): void {
  if (!resizingSplit) return;
  splitPendingClientX = e.clientX;
  if (splitRafId === 0) {
    splitRafId = requestAnimationFrame(flushSplitPointerMove);
  }
}

function stopSplitResize(): void {
  if (!resizingSplit) return;
  resizingSplit = false;
  if (splitRafId !== 0) {
    cancelAnimationFrame(splitRafId);
    splitRafId = 0;
    if (splitMainRect && splitMainRect.width > 0) {
      setSplitRatio(
        (splitPendingClientX - splitMainRect.left) / splitMainRect.width
      );
      applySplitRatioStyle();
    }
  }
  splitMainRect = null;
  splitResizer.classList.remove("dragging");
  window.removeEventListener("pointermove", onSplitPointerMove);
  window.removeEventListener("pointerup", stopSplitResize);
  window.removeEventListener("pointercancel", stopSplitResize);
  window.removeEventListener("blur", stopSplitResize);
  fitAllMountedSheets();
  webTabMgr.setSuspendedReason("resizer", false);
}

function startSplitResize(e: PointerEvent): void {
  if (e.button !== 0 || !isSplit()) return;
  e.preventDefault();
  resizingSplit = true;
  webTabMgr.setSuspendedReason("resizer", true);
  splitMainRect = main.getBoundingClientRect();
  splitPendingClientX = e.clientX;
  splitResizer.classList.add("dragging");
  window.addEventListener("pointermove", onSplitPointerMove);
  window.addEventListener("pointerup", stopSplitResize);
  window.addEventListener("pointercancel", stopSplitResize);
  window.addEventListener("blur", stopSplitResize);
}

splitResizer.addEventListener("pointerdown", startSplitResize);

splitResizer.addEventListener("dblclick", () => {
  if (!isSplit()) return;
  setSplitRatio(0.5);
  main.style.setProperty("--split-ratio", "50%");
  fitAllMountedSheets();
});

const shouldFocusPaneOnPointerDown = (e: PointerEvent): boolean =>
  !(e.target instanceof Element && e.target.closest(".pane-actions"));
panesRt[0].paneEl.addEventListener(
  "pointerdown",
  (e) => {
    if (shouldFocusPaneOnPointerDown(e)) focusPane(0);
  },
  true
);
panesRt[1].paneEl.addEventListener(
  "pointerdown",
  (e) => {
    if (shouldFocusPaneOnPointerDown(e)) focusPane(1);
  },
  true
);

/* ---- find bar ---- */

const findBar = createFindBar(
  findHost,
  activeFindTarget,
  () => {
    (activeDocx() ?? activeMd() ?? activeText())?.focus();
  }
);

function syncFindButton(): void {
  btnFind.classList.toggle("active", findBar.isOpen());
}

function toggleFind(withReplace = false): void {
  if (!store.doc) return;
  if (findBar.isOpen() && !withReplace) {
    findBar.close();
  } else {
    findBar.open(withReplace);
  }
  syncFindButton();
}

// Keep btnFind active state in sync whenever findBar closes internally (Esc / ×)
new MutationObserver(syncFindButton).observe(findHost, {
  subtree: true,
  attributes: true,
  attributeFilter: ["class"],
});

/* ---- toolbar dock ---- */

const isDockedPos = (pos: string): pos is ToolbarPos =>
  pos === "top" || pos === "bottom" || pos === "left" || pos === "right";

const toolbarDock = createToolbarDock({
  dockEl: $("fmt-dock"),
  barEl: $("fmt-bar"),
  handleEl: $("fmt-drag-handle"),
  onDockChange: (pos) => {
    if (isDockedPos(pos)) {
      store.prefs.toolbarPos = pos;
      void api.setPrefs({ toolbarPos: pos }).catch(() => {});
    }
  },
});

let clampToolbarRaf = 0;
let lastToolbarClampLayout = "";

function scheduleFloatingToolbarClamp(): void {
  if (toolbarDock.getPosition() !== "float" || clampToolbarRaf !== 0) return;
  clampToolbarRaf = requestAnimationFrame(() => {
    clampToolbarRaf = 0;
    if (toolbarDock.getPosition() === "float") {
      toolbarDock.clamp();
    }
  });
}

function syncToolbarClampLayout(): void {
  const next = `${document.body.dataset.kind ?? ""}|${document.body.dataset.split ?? ""}|${document.body.dataset.outline ?? ""}|${document.body.dataset.folderSidebar ?? ""}|${document.body.dataset.sidebarSide ?? ""}`;
  if (next !== lastToolbarClampLayout) {
    lastToolbarClampLayout = next;
    scheduleFloatingToolbarClamp();
  }
}

/* ---- markdown paper background ---- */

const MD_BG_PRESETS = [
  { id: "default", label: "默认纸白", color: "#ffffff" },
  { id: "warm", label: "暖纸米黄", color: "#faf6ee" },
  { id: "sage", label: "护眼绿", color: "#eef5ef" },
  { id: "sepia", label: "羊皮纸", color: "#f4ecd8" },
  { id: "mist", label: "雾蓝灰", color: "#eef3f9" },
  { id: "ink", label: "深邃夜墨", color: "#1b1f27" },
] as const;

const MD_BG_CUSTOM_VARS = [
  "--md-bg",
  "--md-fg",
  "--md-fg-secondary",
  "--md-fg-tertiary",
  "--md-border",
  "--md-code-bg",
] as const;

let currentMdBg = "default";

function clearMdBgCustomVars(): void {
  for (const prop of MD_BG_CUSTOM_VARS) {
    document.body.style.removeProperty(prop);
  }
}

function hexRelativeLuminance(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const lin = (c: number) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function applyMdBg(val: string, persist: boolean): void {
  const clean = val.trim() || "default";
  clearMdBgCustomVars();

  const preset = MD_BG_PRESETS.find((p) => p.id === clean);
  let nextVal = "default";

  if (preset) {
    nextVal = preset.id;
    if (preset.id === "default") {
      delete document.body.dataset.mdBg;
      mdBgDot.style.removeProperty("--md-bg-swatch");
      mdBgDot.style.removeProperty("background");
    } else {
      document.body.dataset.mdBg = preset.id;
      mdBgDot.style.setProperty("--md-bg-swatch", preset.color);
      mdBgDot.style.background = preset.color;
    }
  } else if (/^#[0-9a-fA-F]{6}$/.test(clean)) {
    const hex = clean.toLowerCase();
    nextVal = hex;
    const isDark = hexRelativeLuminance(hex) < 0.35;
    document.body.dataset.mdBg = "custom";
    document.body.style.setProperty("--md-bg", hex);
    if (isDark) {
      document.body.style.setProperty("--md-fg", "#e5e9f0");
      document.body.style.setProperty("--md-fg-secondary", "#b4becc");
      document.body.style.setProperty("--md-fg-tertiary", "#7f8b9d");
      document.body.style.setProperty("--md-border", "hsla(220,30%,90%,0.12)");
      document.body.style.setProperty("--md-code-bg", "rgba(255,255,255,0.06)");
    } else {
      document.body.style.setProperty("--md-fg", "#1b2230");
      document.body.style.setProperty("--md-fg-secondary", "#4a5568");
      document.body.style.setProperty("--md-fg-tertiary", "#718096");
      document.body.style.setProperty("--md-border", "hsla(220,25%,18%,0.10)");
      document.body.style.setProperty("--md-code-bg", "rgba(15,23,42,0.055)");
    }
    mdBgDot.style.setProperty("--md-bg-swatch", hex);
    mdBgDot.style.background = hex;
  } else {
    delete document.body.dataset.mdBg;
    mdBgDot.style.removeProperty("--md-bg-swatch");
    mdBgDot.style.removeProperty("background");
  }

  currentMdBg = nextVal;
  refreshMermaidDiagrams();
  if (persist) {
    store.prefs.mdBg = nextVal;
    void api.setPrefs({ mdBg: nextVal }).catch(() => {});
  }
}

function toggleMdBgPopover(): void {
  if (getActivePopoverTag() === "md-bg") {
    closePopovers();
    return;
  }

  const pop = document.createElement("div");
  pop.className = "popover md-bg-popover";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "纸张背景");

  const grid = document.createElement("div");
  grid.className = "md-bg-grid";

  const presetBtns: Array<{ id: string; btn: HTMLButtonElement; checkEl: HTMLElement }> = [];
  for (const preset of MD_BG_PRESETS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "md-bg-swatch" + (currentMdBg === preset.id ? " active" : "");
    btn.dataset.bg = preset.id;

    const tile = document.createElement("span");
    tile.className = "md-bg-tile";
    tile.style.backgroundColor = preset.color;

    const label = document.createElement("span");
    label.className = "md-bg-label";
    label.textContent = preset.label;

    const checkEl = document.createElement("span");
    checkEl.className = "md-bg-check";
    if (currentMdBg === preset.id) checkEl.innerHTML = ICONS.check;

    btn.append(tile, label, checkEl);
    btn.onclick = () => {
      applyMdBg(preset.id, true);
      closePopovers();
    };
    grid.appendChild(btn);
    presetBtns.push({ id: preset.id, btn, checkEl });
  }

  const currentHex = /^#[0-9a-fA-F]{6}$/.test(currentMdBg)
    ? currentMdBg.toLowerCase()
    : (MD_BG_PRESETS.find((p) => p.id === currentMdBg)?.color ?? "#ffffff");

  const customBtn = document.createElement("button");
  customBtn.type = "button";
  customBtn.className = "color-custom md-bg-custom";

  const preview = document.createElement("span");
  preview.className = "color-custom-preview";
  preview.style.backgroundColor = currentHex;

  const customLabel = document.createElement("span");
  customLabel.textContent = "自定义背景色…";

  const colorInput = document.createElement("input");
  colorInput.type = "color";
  colorInput.value = currentHex;
  colorInput.setAttribute("aria-label", "自定义纸张背景色");

  const syncPopoverActive = (activeVal: string): void => {
    for (const item of presetBtns) {
      const isMatch = item.id === activeVal;
      item.btn.classList.toggle("active", isMatch);
      item.checkEl.innerHTML = isMatch ? ICONS.check : "";
    }
    const isCustom = /^#[0-9a-fA-F]{6}$/.test(activeVal);
    customBtn.classList.toggle("active", isCustom);
    if (isCustom) {
      preview.style.backgroundColor = activeVal;
    }
  };

  colorInput.oninput = () => {
    preview.style.backgroundColor = colorInput.value;
    applyMdBg(colorInput.value, false);
    syncPopoverActive(colorInput.value.toLowerCase());
  };
  colorInput.onchange = () => {
    preview.style.backgroundColor = colorInput.value;
    applyMdBg(colorInput.value, true);
    syncPopoverActive(colorInput.value.toLowerCase());
  };
  customBtn.onclick = (e) => {
    if (e.target !== colorInput) colorInput.click();
  };
  customBtn.append(preview, customLabel, colorInput);
  syncPopoverActive(currentMdBg);

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "color-reset";
  resetBtn.textContent = "恢复默认";
  resetBtn.onclick = () => {
    applyMdBg("default", true);
    closePopovers();
  };

  pop.append(grid, customBtn, resetBtn);

  mdBgBtn.classList.add("active");
  mdBgBtn.setAttribute("aria-expanded", "true");
  openPopover(mdBgBtn, pop, {
    gap: 6,
    tag: "md-bg",
    onClose: () => {
      mdBgBtn.classList.remove("active");
      mdBgBtn.setAttribute("aria-expanded", "false");
    },
  });
}

async function revealFile(path?: string, allowDir = false): Promise<void> {
  if (path === undefined && store.doc?.kind === "web") {
    const url = getActiveTab()?.web?.url || store.doc.path;
    if (url) {
      await openExternalUrl(url);
    }
    return;
  }
  const target = (path ?? store.doc?.path ?? "").trim();
  if (!target) {
    toast("当前文档尚未保存到本地", "info");
    return;
  }
  try {
    await api.reveal(target, allowDir);
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

/* ---- inline document rename ---- */

let activeRenameTabId: string | null = null;
let activeRenameCancel: (() => void) | null = null;
let renamingInFlight = false;

function cancelActiveInlineRename(): void {
  activeRenameCancel?.();
}

function docTextLang(doc: Doc): TextLang {
  return doc.lang && doc.lang in TEXT_FORMATS
    ? doc.lang
    : inferTextLang(doc.name, doc.lang);
}

function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

function syncRenamedTextLang(
  tab: DocTab,
  doc: Doc,
  prevName: string,
  nextName: string
): void {
  if (doc.kind !== "text") return;
  if (extOf(nextName) === extOf(prevName)) return;
  const nextLang = inferTextLang(nextName);
  doc.lang = nextLang;
  findPaneRtByTabId(tab.id)?.text?.setLang(nextLang);
}

function defaultDocExt(kind: string, doc?: Doc): string {
  if (kind === "md") return ".md";
  if (kind === "docx") return ".docx";
  if (kind === "csv") return ".csv";
  if (kind === "text") {
    return TEXT_FORMATS[doc ? docTextLang(doc) : "txt"].defaultExt;
  }
  return ".xlsx";
}

function isAllowedDocExt(ext: string, kind: string): boolean {
  const lower = ext.toLowerCase();
  if (kind === "md") return lower === ".md" || lower === ".markdown";
  if (kind === "docx") return lower === ".docx";
  if (kind === "csv") return lower === ".csv";
  if (kind === "text") return isTextExt(lower);
  return lower === ".xlsx";
}

function normalizeDocFilename(raw: string, doc: Doc): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "." || trimmed === ".." || /[/\\\0]/.test(trimmed)) {
    return "";
  }
  const defExt = defaultDocExt(doc.kind, doc);
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0) {
    return `${trimmed}${defExt}`;
  }
  if (dot === trimmed.length - 1) {
    return "";
  }
  const ext = trimmed.slice(dot);
  if (isAllowedDocExt(ext, doc.kind)) {
    return trimmed;
  }
  return `${trimmed}${defExt}`;
}

function refreshRenamedDocChrome(targetTab: DocTab): void {
  lastTitleState = null;
  refreshTitle();
  renderDocTabs();
  if (isSplit()) {
    const rt = findPaneRtByTabId(targetTab.id);
    if (rt) renderPaneHeader(rt, targetTab, true);
  }
}

function startInlineRename(): void {
  const tab = getActiveTab();
  const doc = tab?.doc;
  if (!tab || !doc || renamingInFlight) return;
  if (docMeta.querySelector(".doc-name-input")) return;

  closePopovers();

  const targetTab = tab;
  const targetDoc = doc;
  const prevName = targetDoc.name;
  const prevPath = targetDoc.path;
  const prevLang = targetDoc.lang;

  const input = document.createElement("input");
  input.type = "text";
  input.className = "doc-name-input";
  input.value = prevName;
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("aria-label", "重命名文档");

  nameText.classList.add("hidden");
  btnReveal.classList.add("hidden");
  nameText.insertAdjacentElement("afterend", input);
  input.focus();
  const dot = prevName.lastIndexOf(".");
  if (dot > 0) input.setSelectionRange(0, dot);
  else input.select();

  let finished = false;
  activeRenameTabId = targetTab.id;

  const cleanup = (): void => {
    activeRenameTabId = null;
    activeRenameCancel = null;
    input.remove();
    nameText.classList.remove("hidden");
    btnReveal.classList.toggle("hidden", !store.doc?.path);
  };

  const cancel = (): void => {
    if (finished) return;
    finished = true;
    cleanup();
  };
  activeRenameCancel = cancel;

  const commit = async (): Promise<void> => {
    if (finished) return;
    finished = true;
    const rawVal = input.value;
    cleanup();

    const next = normalizeDocFilename(rawVal, targetDoc);
    if (!next) {
      toast("文件名无效", "error");
      return;
    }
    if (next === prevName) {
      return;
    }

    if (prevPath === "") {
      targetDoc.name = next;
      syncRenamedTextLang(targetTab, targetDoc, prevName, next);
      refreshRenamedDocChrome(targetTab);
      toast(`已重命名为 ${next}`, "success");
      return;
    }

    if (store.doc === targetDoc) {
      nameText.textContent = next;
    }
    renamingInFlight = true;
    try {
      const res = await api.rename(prevPath, next);
      targetDoc.path = res.path;
      targetDoc.name = res.name;
      syncRenamedTextLang(targetTab, targetDoc, prevName, res.name);
      syncSavedMdImageContext(targetTab, targetDoc);
      refreshRenamedDocChrome(targetTab);
      syncFolderSidebarTabs();
      maybeRefreshFolderForPath(res.path);
      void refreshPrefs();
      toast(`已重命名为 ${res.name}`, "success");
    } catch (e) {
      targetDoc.path = prevPath;
      targetDoc.name = prevName;
      targetDoc.lang = prevLang;
      refreshRenamedDocChrome(targetTab);
      toast(errMsg(e), "error");
    } finally {
      renamingInFlight = false;
    }
  };

  input.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void commit();
    }
  };
  input.onblur = () => {
    void commit();
  };
  input.onclick = (e) => e.stopPropagation();
}

/* ---- theme & zoom ---- */

function themeMeta(mode: ThemeMode): { icon: string; tip: string } {
  if (mode === "light") return { icon: ICONS.themeSun, tip: "主题：浅色（点击切换）" };
  if (mode === "dark") return { icon: ICONS.themeMoon, tip: "主题：深色（点击切换）" };
  return { icon: ICONS.themeSystem, tip: "主题：跟随系统（点击切换）" };
}

function remountMountedSheets(): void {
  let remountedAny = false;
  for (const rt of panesRt) {
    if (!rt.sheet || !rt.mountedTabId) continue;
    const tab = findTabById(rt.mountedTabId);
    if (!tab?.doc || (tab.doc.kind !== "xlsx" && tab.doc.kind !== "csv")) continue;
    remountedAny = true;
    const prevSel = rt.sel
      ? ([...rt.sel] as [number, number, number, number])
      : null;
    const jc = rt.bodyEl.querySelector<HTMLElement>(".jexcel_content");
    const scrollTop = jc?.scrollTop ?? 0;
    const scrollLeft = jc?.scrollLeft ?? 0;
    mountPaneSheet(rt, tab, tab.sheetIdx);
    requestAnimationFrame(() => {
      const nextJc = rt.bodyEl.querySelector<HTMLElement>(".jexcel_content");
      if (nextJc) {
        nextJc.scrollTop = scrollTop;
        nextJc.scrollLeft = scrollLeft;
      }
    });
    if (prevSel) {
      setTimeout(() => {
        rt.sheet?.selectGlobalRange(
          prevSel[0],
          prevSel[1],
          prevSel[2],
          prevSel[3]
        );
      }, 0);
    }
  }
  if (remountedAny && findBar.isOpen() && isSheet()) {
    findBar.refresh();
  }
}

function applyTheme(mode: ThemeMode, persist = false): void {
  store.prefs.theme = mode;
  if (mode === "system") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.dataset.theme = mode;
  }
  const meta = themeMeta(mode);
  btnTheme.innerHTML = meta.icon;
  btnTheme.dataset.tip = meta.tip;
  welcomeTheme.innerHTML = meta.icon;
  welcomeTheme.dataset.tip = meta.tip;

  if (persist) {
    api.setPrefs({ theme: mode }).then((p) => (store.prefs = p)).catch(() => {});
  }
  remountMountedSheets();
  refreshMermaidDiagrams();
}

function cycleTheme(): void {
  const order: ThemeMode[] = ["system", "light", "dark"];
  const idx = order.indexOf(store.prefs.theme);
  const next = order[(idx + 1) % order.length] ?? "system";
  applyTheme(next, true);
}

function styleMeta(style: UiStyle): { icon: string; tip: string } {
  if (style === "ascii") {
    return { icon: ICONS.styleAscii, tip: "风格：Modern ASCII（点击切回 macOS）" };
  }
  return { icon: ICONS.styleMacos, tip: "风格：macOS 柔润（点击切换 ASCII）" };
}

function applyUiStyle(style: UiStyle, persist = false): void {
  store.prefs.uiStyle = style;
  if (style === "ascii") {
    document.documentElement.dataset.uiStyle = "ascii";
  } else {
    document.documentElement.removeAttribute("data-ui-style");
  }
  const meta = styleMeta(style);
  const isAscii = style === "ascii";
  for (const btn of [btnStyle, welcomeStyle]) {
    btn.innerHTML = meta.icon;
    btn.dataset.tip = meta.tip;
    btn.classList.toggle("active", isAscii);
    btn.setAttribute("aria-pressed", String(isAscii));
  }
  if (persist) {
    api.setPrefs({ uiStyle: style }).then((p) => (store.prefs = p)).catch(() => {});
  }
  refreshMermaidDiagrams();
}

function toggleUiStyle(): void {
  const next: UiStyle = store.prefs.uiStyle === "ascii" ? "macos" : "ascii";
  applyUiStyle(next, true);
}

function quoteCssFont(name: string): string {
  return name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function syncCustomFontStylesheet(families: string[]): void {
  const existing = document.getElementById("pagey-custom-fonts") as HTMLLinkElement | null;
  if (families.length === 0) {
    existing?.remove();
    return;
  }
  const href = api.apiUrl(
    "/api/font-css?" + families.map((f) => "family=" + encodeURIComponent(f)).join("&")
  );
  if (existing) {
    if (existing.getAttribute("href") !== href) existing.href = href;
    return;
  }
  const link = document.createElement("link");
  link.id = "pagey-custom-fonts";
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
}

function applyAppearance(prefs: Prefs): void {
  const uiFont = prefs.uiFont?.trim();
  const monoFont = prefs.monoFont?.trim();
  const families = Array.from(
    new Set([uiFont, monoFont].filter((f): f is string => Boolean(f)))
  );
  syncCustomFontStylesheet(families);

  if (uiFont) {
    const uiStack =
      monoFont && monoFont !== uiFont
        ? `"${quoteCssFont(uiFont)}", "${quoteCssFont(monoFont)}", -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif`
        : `"${quoteCssFont(uiFont)}", -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif`;
    document.documentElement.style.setProperty("--font", uiStack);
    document.documentElement.style.setProperty("--font-ui-ascii", "var(--font)");
  } else {
    document.documentElement.style.removeProperty("--font");
    document.documentElement.style.removeProperty("--font-ui-ascii");
  }

  if (monoFont) {
    const monoValue =
      uiFont && uiFont !== monoFont
        ? `"${quoteCssFont(monoFont)}", "${quoteCssFont(uiFont)}", ui-monospace, "SF Mono", Menlo, monospace`
        : `"${quoteCssFont(monoFont)}", ui-monospace, "SF Mono", Menlo, monospace`;
    document.documentElement.style.setProperty("--font-mono", monoValue);
  } else {
    document.documentElement.style.removeProperty("--font-mono");
  }

  const op =
    prefs.bgOpacity && prefs.bgOpacity > 0
      ? Math.max(0.45, Math.min(1, prefs.bgOpacity))
      : 1;
  document.documentElement.style.setProperty("--bg-opacity", String(op));
  if (op < 0.995) {
    document.documentElement.dataset.translucent = "1";
  } else {
    delete document.documentElement.dataset.translucent;
  }

  const imgOp =
    prefs.bgImageOpacity && prefs.bgImageOpacity > 0
      ? Math.max(0.05, Math.min(1, prefs.bgImageOpacity))
      : 0.35;
  document.documentElement.style.setProperty("--bg-image-opacity", String(imgOp));

  if (prefs.bgImage) {
    appBgLayer.style.backgroundImage = `url("${api.bgImageUrl(prefs.bgImage)}")`;
    document.documentElement.dataset.hasBgImage = "1";
  } else {
    appBgLayer.style.backgroundImage = "";
    delete document.documentElement.dataset.hasBgImage;
  }

  const mdWidth =
    prefs.mdWidth && prefs.mdWidth > 0
      ? Math.max(40, Math.min(100, Math.round(prefs.mdWidth)))
      : 0;
  if (mdWidth > 0) {
    document.documentElement.style.setProperty("--md-max-width", `${mdWidth}%`);
  } else {
    document.documentElement.style.removeProperty("--md-max-width");
  }

  const hasCustom = Boolean(uiFont || monoFont || op < 0.995 || prefs.bgImage || mdWidth > 0);
  btnAppear.classList.toggle("active", hasCustom);
  welcomeAppear.classList.toggle("active", hasCustom);
  refreshMermaidDiagrams();
  requestAnimationFrame(relayoutMermaidDiagrams);
}

let appearancePersistSeq = 0;

function updateAppearancePrefs(
  patch: {
    uiFont?: string;
    monoFont?: string;
    mdWidth?: number;
    bgOpacity?: number;
    bgImageOpacity?: number;
    webHistoryRetentionDays?: 3 | 7;
    excerptPlainText?: boolean;
  },
  persist: boolean
): void {
  const seq = ++appearancePersistSeq;
  if (patch.uiFont !== undefined) store.prefs.uiFont = patch.uiFont;
  if (patch.monoFont !== undefined) store.prefs.monoFont = patch.monoFont;
  if (patch.mdWidth !== undefined) {
    store.prefs.mdWidth =
      patch.mdWidth <= 0 ? 0 : Math.max(40, Math.min(100, Math.round(patch.mdWidth)));
  }
  if (patch.bgOpacity !== undefined) {
    store.prefs.bgOpacity = patch.bgOpacity >= 0.995 ? 0 : patch.bgOpacity;
  }
  if (patch.bgImageOpacity !== undefined) {
    store.prefs.bgImageOpacity = patch.bgImageOpacity;
  }
  if (patch.webHistoryRetentionDays !== undefined) {
    store.prefs.webHistoryRetentionDays = patch.webHistoryRetentionDays;
  }
  if (patch.excerptPlainText !== undefined) {
    store.prefs.excerptPlainText = patch.excerptPlainText;
    scheduleSyncNativeExcerptMenu();
  }
  applyAppearance(store.prefs);
  if (persist) {
    api
      .setPrefs(patch)
      .then((p) => {
        if (seq !== appearancePersistSeq) return;
        store.prefs = p;
        applyAppearance(p);
        scheduleSyncNativeExcerptMenu();
      })
      .catch(() => {});
  }
}

function toggleAppearancePopover(anchor: HTMLButtonElement): void {
  if (getActivePopoverTag() === "appearance") {
    closePopovers();
    return;
  }
  anchor.setAttribute("aria-expanded", "true");
  openAppearancePopover(anchor, {
    getPrefs: () => store.prefs,
    onUpdatePrefs: updateAppearancePrefs,
    onBgImageChanged: (p) => {
      store.prefs = p;
      applyAppearance(p);
    },
    onPickExcerptBook: async () => {
      const path = await pickExistingExcerptBookPath();
      if (!path) return;
      await applyExcerptBookPath(path);
      toast("已更新默认摘抄本路径", "success");
    },
    onSaveAsExcerptBook: async () => {
      const path = await saveAsExcerptBookPath();
      if (!path) return;
      await applyExcerptBookPath(path);
      toast("已更新默认摘抄本路径", "success");
    },
    onOpenExcerptBook: async () => {
      const bookPath = effectiveExcerptBookPath(store.prefs);
      if (!bookPath) return;
      const doc = await api.ensureExcerptBook(bookPath);
      closePopovers();
      openDocInTab(doc);
      void refreshPrefs();
    },
    onResetExcerptBook: async () => {
      await applyExcerptBookPath("");
      toast("已恢复默认摘抄本路径", "info");
    },
    onResetAll: async () => {
      const seq = ++appearancePersistSeq;
      let p = store.prefs;
      if (p.bgImage) p = await api.clearBgImage();
      p = await api.setPrefs({
        uiFont: "",
        monoFont: "",
        mdWidth: 0,
        bgOpacity: 1,
        bgImageOpacity: 0.35,
      });
      if (seq !== appearancePersistSeq) return;
      store.prefs = p;
      applyAppearance(p);
    },
    onClose: () => {
      anchor.setAttribute("aria-expanded", "false");
    },
  });
}

function applyZoom(pct: number, persist = false): void {
  const clamped = Math.max(75, Math.min(150, Math.round(pct)));
  store.prefs.zoom = clamped;
  const factor = String(clamped / 100);
  document.documentElement.style.setProperty("--sheet-zoom", factor);
  document.documentElement.style.setProperty("--doc-zoom", factor);
  zoomResetBtn.textContent = `${clamped}%`;
  webTabMgr.setZoom(clamped);
  if (persist) {
    api.setPrefs({ zoom: clamped }).then((p) => (store.prefs = p)).catch(() => {});
  }
  requestAnimationFrame(() => {
    fitAllMountedSheets();
    relayoutMermaidDiagrams();
    webTabMgr.syncAllBounds();
  });
}

function stepZoom(dir: 1 | -1): void {
  const cur = store.prefs.zoom;
  if (dir > 0) {
    const next = ZOOM_STEPS.find((z) => z > cur) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
    applyZoom(next, true);
  } else {
    const next =
      [...ZOOM_STEPS].reverse().find((z) => z < cur) ?? ZOOM_STEPS[0]!;
    applyZoom(next, true);
  }
}

/* ---- title & dirty state ---- */

let lastTitleState: {
  winTitle: string;
  name: string;
  path: string;
  dirty: boolean;
  kind: string;
  textLang: TextLang | null;
} | null = null;

function refreshTitle(): void {
  const tab = getActiveTab();
  const n = store.doc?.name ?? "";
  const path = store.doc?.path || "";
  const kind = store.doc?.kind ?? "none";
  const textLang: TextLang | null =
    kind === "text" && store.doc ? docTextLang(store.doc) : null;
  const dirty = store.dirty;
  const prefix = dirty ? "* " : "";
  const winTitle = n
    ? `${prefix}${n} — Pagey`
    : tab
      ? "新标签页 — Pagey"
      : "Pagey";

  const prev = lastTitleState;
  if (
    prev &&
    prev.winTitle === winTitle &&
    prev.name === n &&
    prev.path === path &&
    prev.dirty === dirty &&
    prev.kind === kind &&
    prev.textLang === textLang
  ) {
    return;
  }

  if (!prev || prev.name !== n) nameText.textContent = n;
  if (!prev || prev.path !== path) {
    nameText.title = path;
    btnReveal.classList.toggle("hidden", !path || activeRenameTabId !== null);
  }
  if (!prev || prev.dirty !== dirty) {
    dirtyDot.classList.toggle("on", dirty);
    dirtyPill.classList.toggle("on", dirty);
    btnSave.classList.toggle("is-dirty", dirty);
    document.body.classList.toggle("is-dirty", dirty);
  }
  if (!prev || prev.kind !== kind || prev.textLang !== textLang) {
    if (kind === "text" && textLang) {
      docBadge.className = `doc-badge tip-left ${textLang}`;
      docBadge.innerHTML = ICONS.codeFile;
      docBadge.dataset.tip = TEXT_FORMATS[textLang].tip;
    } else if (kind === "web") {
      const prov = tab?.web?.provider ?? "web";
      const provMeta = WEB_PROVIDERS[prov] ?? WEB_PROVIDERS.web;
      docBadge.className = "doc-badge tip-left web";
      docBadge.innerHTML = ICONS.globe;
      docBadge.dataset.tip =
        provMeta.label === "网页" ? "网页" : `${provMeta.label}网页`;
    } else {
      const bKind = store.doc ? badgeKind(kind, n) : "none";
      docBadge.className =
        "doc-badge tip-left" + (bKind !== "none" ? ` ${bKind}` : "");
      if (kind === "docx") {
        docBadge.innerHTML = ICONS.doc;
        docBadge.dataset.tip = "Word 文档 (.docx)";
      } else if (kind === "md") {
        docBadge.innerHTML = ICONS.md;
        docBadge.dataset.tip = "Markdown 文档 (.md)";
      } else if (kind === "xlsx") {
        docBadge.innerHTML = ICONS.sheet;
        docBadge.dataset.tip = "Excel 工作簿 (.xlsx)";
      } else if (kind === "csv") {
        docBadge.innerHTML = ICONS.sheet;
        docBadge.dataset.tip = "CSV 表格 (.csv)";
      } else {
        docBadge.innerHTML = "";
        docBadge.dataset.tip = "";
      }
    }
  }
  if (!prev || prev.winTitle !== winTitle) {
    document.title = winTitle;
    if (!EMBED_MODE) {
      api.setTitle(winTitle).catch(() => {});
    }
  }
  if (
    EMBED_MODE &&
    (!prev || prev.dirty !== dirty || prev.path !== path || prev.name !== n)
  ) {
    postToParent({ type: "pagey:dirty", dirty, path, name: n });
  }
  lastTitleState = { winTitle, name: n, path, dirty, kind, textLang };
}

function markTabDirty(tab: DocTab, paneIdx?: 0 | 1): void {
  if (!tab.doc) return;
  if (!tab.dirty) {
    tab.dirty = true;
    if (tab.id === store.activeTabId) refreshTitle();
    if (isSplit()) {
      const idx = paneIdx ?? findPaneByTabId(tab.id);
      if (idx !== null) renderPaneHeader(panesRt[idx], tab, true);
    }
    renderDocTabs();
    syncFolderSidebarTabs();
  }
}

function clearTabDirty(tab: DocTab, paneIdx?: 0 | 1): void {
  if (!tab.dirty) return;
  tab.dirty = false;
  if (tab.id === store.activeTabId) refreshTitle();
  if (isSplit()) {
    const idx = paneIdx ?? findPaneByTabId(tab.id);
    if (idx !== null) renderPaneHeader(panesRt[idx], tab, true);
  }
  renderDocTabs();
  syncFolderSidebarTabs();
}

/* ---- status bar & selection helpers ---- */

const rangeName = (x1: number, y1: number, x2: number, y2: number): string =>
  x1 === x2 && y1 === y2
    ? `${colName(x1)}${y1 + 1}`
    : `${colName(x1)}${y1 + 1}:${colName(x2)}${y2 + 1}`;

const cellValue = (r: number, c: number): string =>
  activeSheet()?.getCellValue(c, r) ??
  (store.sheetData[store.sheetIdx]?.[r]?.[c] ?? "");

function numOf(v: string): number {
  let t = v.trim();
  if (!t) return NaN;
  if (t.includes(",")) t = t.replace(/,/g, "");
  if (t.endsWith("%")) t = t.slice(0, -1);
  if (!t) return NaN;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

function aggregate(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): { label: string; copy: string } | null {
  const totalCells = (x2 - x1 + 1) * (y2 - y1 + 1);
  if (totalCells > 200_000) return null;
  const tab = getActiveTab();
  const grid = tab?.sheetData[tab.sheetIdx];
  let sum = 0;
  let nums = 0;
  let nonEmpty = 0;
  for (let r = y1; r <= y2; r++) {
    const row = grid?.[r];
    if (!row) continue;
    for (let c = x1; c <= x2; c++) {
      const v = row[c] ?? "";
      if (v === "") continue;
      const n = numOf(v);
      if (!Number.isNaN(n)) {
        nonEmpty++;
        sum += n;
        nums++;
      } else if (v.trim() !== "") {
        nonEmpty++;
      }
    }
  }
  const fmt = (n: number) =>
    n.toLocaleString(undefined, { maximumFractionDigits: 4 });
  if (nums > 0 && (totalCells > 1 || nums === 1)) {
    if (totalCells === 1) {
      return null;
    }
    return {
      label: `求和 ${fmt(sum)} · 平均 ${fmt(sum / nums)} · 计数 ${nums}`,
      copy: String(Number(sum.toFixed(6))),
    };
  }
  if (totalCells > 1 && nonEmpty > 0) {
    return {
      label: `计数 ${nonEmpty}`,
      copy: String(nonEmpty),
    };
  }
  return null;
}

let statusRafId = 0;

function cancelScheduledSheetStatus(): void {
  if (statusRafId !== 0) {
    cancelAnimationFrame(statusRafId);
    statusRafId = 0;
  }
}

function scheduleSheetStatus(): void {
  if (statusRafId !== 0) return;
  statusRafId = requestAnimationFrame(() => {
    statusRafId = 0;
    updateSheetStatus();
  });
}

function updateSheetStatus(): void {
  cancelScheduledSheetStatus();
  const tab = getActiveTab();
  const s = activeSheet();
  const sel = activeSel();
  if (!s || !tab?.doc) return;
  const curSheet = tab.doc.sheets?.[tab.sheetIdx];
  const label = curSheet ? sheetLabel(curSheet, tab.sheetIdx) : "Sheet1";
  const dims = s.dimensions();
  let selInfo = "";
  if (sel) {
    const cols = sel[2] - sel[0] + 1;
    const rows = sel[3] - sel[1] + 1;
    if (cols > 1 || rows > 1) selInfo = ` · 已选 ${rows}×${cols}`;
  }
  statusLeft.textContent = `${label} · ${dims.rows} 行 × ${dims.cols} 列${selInfo}${s.isWindowed ? " · 分页渲染" : ""}`;

  const agg = sel ? aggregate(...sel) : null;
  if (agg) {
    statusAgg.textContent = agg.label;
    lastAggCopy = agg.copy;
    statusAgg.classList.remove("hidden");
  } else {
    statusAgg.textContent = "";
    lastAggCopy = "";
    statusAgg.classList.add("hidden");
  }
}

function anchorMerged(): boolean {
  const s = activeSheet();
  const sel = activeSel();
  if (!s || !sel) return false;
  const localR = sel[1] - s.getRowOffset();
  if (localR < 0) return false;
  try {
    return !!s.inst.getMerge(`${colName(sel[0])}${localR + 1}`);
  } catch {
    return false;
  }
}

let lastFmtState: {
  b: boolean;
  i: boolean;
  u: boolean;
  st: boolean;
  w: boolean;
  al: CellStyle["al"];
  merged: boolean;
  bd: boolean;
  va: boolean;
  nf: boolean;
  frozen: boolean;
  sz: string;
  c: string;
  bg: string;
} | null = null;

function syncFmtButtons(): void {
  const tab = getActiveTab();
  const sel = activeSel();
  const s = activeSheet();
  const cs = tab && sel ? cellStyleAt(tab, tab.sheetIdx, sel[1], sel[0]) : undefined;
  const b = !!cs?.b;
  const i = !!cs?.i;
  const u = !!cs?.u;
  const st = !!cs?.st;
  const w = !!cs?.w;
  const al = cs?.al;
  const merged = anchorMerged();
  const bd = !!cs?.bd && cs.bd !== "none";
  const va = !!cs?.va;
  const nf = !!cs?.nf && cs.nf !== "General";
  const fr = s?.getFreeze();
  const frozen = !!fr && (fr.row > 0 || fr.col > 0);
  const sz = cs?.sz ? String(cs.sz) : "";
  const c = cs?.c ?? "var(--text-primary)";
  const bg = cs?.bg ?? "transparent";

  const prev = lastFmtState;
  if (
    prev &&
    prev.b === b &&
    prev.i === i &&
    prev.u === u &&
    prev.st === st &&
    prev.w === w &&
    prev.al === al &&
    prev.merged === merged &&
    prev.bd === bd &&
    prev.va === va &&
    prev.nf === nf &&
    prev.frozen === frozen &&
    prev.sz === sz &&
    fmtEls.size.value === sz &&
    prev.c === c &&
    prev.bg === bg
  ) {
    return;
  }

  if (!prev || prev.b !== b) fmtEls.b.classList.toggle("active", b);
  if (!prev || prev.i !== i) fmtEls.i.classList.toggle("active", i);
  if (!prev || prev.u !== u) fmtEls.u.classList.toggle("active", u);
  if (!prev || prev.st !== st) fmtEls.s.classList.toggle("active", st);
  if (!prev || prev.w !== w) fmtEls.wrap.classList.toggle("active", w);
  if (!prev || prev.al !== al) {
    fmtEls.al.classList.toggle("active", al === "left");
    fmtEls.ac.classList.toggle("active", al === "center");
    fmtEls.ar.classList.toggle("active", al === "right");
  }
  if (!prev || prev.merged !== merged) fmtEls.merge.classList.toggle("active", merged);
  if (!prev || prev.bd !== bd) fmtEls.border.classList.toggle("active", bd);
  if (!prev || prev.va !== va) fmtEls.valign.classList.toggle("active", va);
  if (!prev || prev.nf !== nf) fmtEls.numfmt.classList.toggle("active", nf);
  if (!prev || prev.frozen !== frozen) fmtEls.freeze.classList.toggle("active", frozen);
  if (!prev || prev.sz !== sz || fmtEls.size.value !== sz) {
    fmtEls.size.value = sz;
    toolbarDock.syncSelectLabels();
  }
  if (!prev || prev.c !== c) colorBar.style.background = c;
  if (!prev || prev.bg !== bg) bgBar.style.background = bg;

  lastFmtState = { b, i, u, st, w, al, merged, bd, va, nf, frozen, sz, c, bg };
}

function handlePaneSelect(
  rt: PaneRuntime,
  tab: DocTab,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): void {
  const nextSel: [number, number, number, number] = [
    Math.min(x1, x2),
    Math.min(y1, y2),
    Math.max(x1, x2),
    Math.max(y1, y2),
  ];
  rt.sel = nextSel;
  if (rt.idx !== store.activePane) return;

  if (rt.sheet && sheetPainter && !paintingSheet) {
    paintingSheet = true;
    try {
      const ps = sheetPainter.style;
      const patch: Partial<CellStyle> = {
        b: ps.b,
        i: ps.i,
        u: ps.u,
        st: ps.st,
        sz: ps.sz,
        c: ps.c,
        bg: ps.bg,
        al: ps.al,
        va: ps.va,
        w: ps.w,
        bd: ps.bd ?? "none",
        nf: ps.nf ?? "General",
      };
      rt.sheet.applyStyle(nextSel[0], nextSel[1], nextSel[2], nextSel[3], patch);
      markTabDirty(tab, rt.idx);
      if (!sheetPainter.locked) {
        cancelPainters();
      }
    } finally {
      paintingSheet = false;
    }
  }
  if (document.activeElement !== namebox) {
    namebox.value = rangeName(...nextSel);
  }
  if (document.activeElement !== fxInput) {
    fxInput.value = cellValue(nextSel[1], nextSel[0]);
  }
  syncFmtButtons();
  scheduleSheetStatus();
}

function clearSelPanel(): void {
  cancelScheduledSheetStatus();
  setActiveSel(null);
  resetFxEditState();
  namebox.value = "";
  fxInput.value = "";
  statusLeft.textContent = "";
  statusAgg.textContent = "";
  statusAgg.classList.add("hidden");
  lastAggCopy = "";
  syncFmtButtons();
}

/* ---- sheet fmt toolbar ---- */

function applyPatch(patch: Partial<CellStyle>): void {
  const rt = activePaneRt();
  const tab = getPaneTab(rt.idx);
  if (!rt.sheet || !rt.sel || !tab) return;
  rt.sheet.applyStyle(rt.sel[0], rt.sel[1], rt.sel[2], rt.sel[3], patch);
  markTabDirty(tab, rt.idx);
  syncFmtButtons();
}

function toggleFlag(k: "b" | "i" | "u" | "st" | "w"): void {
  const tab = getActiveTab();
  const s = activeSheet();
  const sel = activeSel();
  if (!tab || !s || !sel) return;
  const cur = cellStyleAt(tab, tab.sheetIdx, sel[1], sel[0])?.[k];
  applyPatch({ [k]: cur ? undefined : true });
}

function toggleMerge(
  rt: PaneRuntime = activePaneRt(),
  tab: DocTab | null = getPaneTab(rt.idx)
): void {
  const s = rt.sheet;
  const sel = rt.sel;
  if (!s || !sel || !tab) return;
  const offset = s.getRowOffset();
  const localR1 = sel[1] - offset;
  const localR2 = sel[3] - offset;
  if (localR1 < 0) return;
  const anchor = `${colName(sel[0])}${localR1 + 1}`;
  try {
    if (s.inst.getMerge(anchor)) {
      s.inst.removeMerge(anchor);
    } else if (sel[0] !== sel[2] || sel[1] !== sel[3]) {
      const maxLocalRow = Math.max(0, s.inst.rows.length - 1);
      const clampedR2 = Math.min(maxLocalRow, localR2);
      s.inst.setMerge(anchor, sel[2] - sel[0] + 1, clampedR2 - localR1 + 1);
    } else {
      toast("请先选中多个单元格再合并", "info");
      return;
    }
    markTabDirty(tab, rt.idx);
    if (rt.idx === store.activePane) syncFmtButtons();
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

function clearFormat(
  rt: PaneRuntime = activePaneRt(),
  tab: DocTab | null = getPaneTab(rt.idx)
): void {
  if (!rt.sheet || !rt.sel || !tab) return;
  rt.sheet.clearStyle(rt.sel[0], rt.sel[1], rt.sel[2], rt.sel[3]);
  markTabDirty(tab, rt.idx);
  if (rt.idx === store.activePane) syncFmtButtons();
}

/* ---- docx toolbar & outline ---- */

const KNOWN_DOCX_STYLES = new Set([
  "Normal",
  "Title",
  "Heading1",
  "Heading2",
  "Heading3",
  "Quote",
]);

let lastDocxToolbarState: {
  b: boolean;
  i: boolean;
  u: boolean;
  s: boolean;
  align: string;
  listType: DocxFormatState["listType"];
  hasLh: boolean;
  sz: string;
  c: string;
  bg: string;
  inTable: boolean;
  style: string;
} | null = null;

function syncDocxToolbar(st: DocxFormatState): void {
  curDocxState = st;
  const hasLh = st.lh !== null;
  const sz = st.sz ? String(Math.round(st.sz)) : "";
  const c = st.c ?? "var(--text-primary)";
  const bg = st.bg ?? "transparent";
  const style = KNOWN_DOCX_STYLES.has(st.style) ? st.style : "Normal";

  const prev = lastDocxToolbarState;
  if (
    prev &&
    prev.b === st.b &&
    prev.i === st.i &&
    prev.u === st.u &&
    prev.s === st.s &&
    prev.align === st.align &&
    prev.listType === st.listType &&
    prev.hasLh === hasLh &&
    prev.sz === sz &&
    docxEls.size.value === sz &&
    prev.c === c &&
    prev.bg === bg &&
    prev.inTable === st.inTable &&
    prev.style === style &&
    docxStyleSel.value === style
  ) {
    return;
  }

  if (!prev || prev.b !== st.b) docxEls.b.classList.toggle("active", st.b);
  if (!prev || prev.i !== st.i) docxEls.i.classList.toggle("active", st.i);
  if (!prev || prev.u !== st.u) docxEls.u.classList.toggle("active", st.u);
  if (!prev || prev.s !== st.s) docxEls.s.classList.toggle("active", st.s);
  if (!prev || prev.align !== st.align) {
    docxEls.al.classList.toggle("active", st.align === "left");
    docxEls.ac.classList.toggle("active", st.align === "center");
    docxEls.ar.classList.toggle("active", st.align === "right");
    docxEls.aj.classList.toggle("active", st.align === "justify");
  }
  if (!prev || prev.listType !== st.listType) {
    docxEls.list.classList.toggle("active", st.listType === "bullet");
    docxEls.olist.classList.toggle("active", st.listType === "ordered");
  }
  if (!prev || prev.hasLh !== hasLh) docxEls.spacing.classList.toggle("active", hasLh);
  if (!prev || prev.sz !== sz || docxEls.size.value !== sz) {
    docxEls.size.value = sz;
    toolbarDock.syncSelectLabels();
  }
  if (!prev || prev.c !== c) docxEls.colorBar.style.background = c;
  if (!prev || prev.bg !== bg) docxEls.bgBar.style.background = bg;
  if (!prev || prev.inTable !== st.inTable) {
    docxTableTools.classList.toggle("hidden", !st.inTable);
  }
  if (!prev || prev.style !== style || docxStyleSel.value !== style) {
    docxStyleSel.value = style;
    toolbarDock.syncSelectLabels();
  }

  lastDocxToolbarState = {
    b: st.b,
    i: st.i,
    u: st.u,
    s: st.s,
    align: st.align,
    listType: st.listType,
    hasLh,
    sz,
    c,
    bg,
    inTable: st.inTable,
    style,
  };
}

function renderDocxStats(st: DocxStats): void {
  statusLeft.textContent = `共 ${st.chars.toLocaleString()} 字 · ${st.paragraphs} 段 · 约 ${st.readMins} 分钟阅读`;
  statusAgg.classList.add("hidden");
}

const KNOWN_MD_BLOCKS: readonly MdBlockKind[] = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "quote",
];

let lastMdToolbarState: {
  block: MdBlockKind;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: boolean;
  listKind: MdFormatState["listKind"];
  inCodeBlock: boolean;
  viewMode: MdViewMode;
  hideTable: boolean;
} | null = null;

function syncMdToolbar(st: MdFormatState): void {
  const block: MdBlockKind = KNOWN_MD_BLOCKS.includes(st.block) ? st.block : "p";
  const hideTable = !st.inTable || st.viewMode === "source";

  const prev = lastMdToolbarState;
  if (
    prev &&
    prev.block === block &&
    mdBlockSel.value === block &&
    prev.bold === st.bold &&
    prev.italic === st.italic &&
    prev.strike === st.strike &&
    prev.code === st.code &&
    prev.link === st.link &&
    prev.listKind === st.listKind &&
    prev.inCodeBlock === st.inCodeBlock &&
    prev.viewMode === st.viewMode &&
    prev.hideTable === hideTable
  ) {
    return;
  }

  if (!prev || prev.block !== block || mdBlockSel.value !== block) {
    mdBlockSel.value = block;
    toolbarDock.syncSelectLabels();
  }
  if (!prev || prev.bold !== st.bold) mdEls.b.classList.toggle("active", st.bold);
  if (!prev || prev.italic !== st.italic) mdEls.i.classList.toggle("active", st.italic);
  if (!prev || prev.strike !== st.strike) mdEls.s.classList.toggle("active", st.strike);
  if (!prev || prev.code !== st.code) mdEls.code.classList.toggle("active", st.code);
  if (!prev || prev.link !== st.link) mdEls.link.classList.toggle("active", st.link);
  if (!prev || prev.listKind !== st.listKind) {
    mdEls.ul.classList.toggle("active", st.listKind === "ul");
    mdEls.ol.classList.toggle("active", st.listKind === "ol");
    mdEls.task.classList.toggle("active", st.listKind === "task");
  }
  if (!prev || prev.inCodeBlock !== st.inCodeBlock) {
    mdEls.codeblock.classList.toggle("active", st.inCodeBlock);
  }
  if (!prev || prev.viewMode !== st.viewMode) {
    const isSource = st.viewMode === "source";
    const isSplitView = st.viewMode === "split";
    mdEls.source.classList.toggle("active", isSource);
    mdEls.source.setAttribute("aria-pressed", String(isSource));
    mdEls.split.classList.toggle("active", isSplitView);
    mdEls.split.setAttribute("aria-pressed", String(isSplitView));
  }
  if (!prev || prev.hideTable !== hideTable) {
    mdTableTools.classList.toggle("hidden", hideTable);
  }

  lastMdToolbarState = {
    block,
    bold: st.bold,
    italic: st.italic,
    strike: st.strike,
    code: st.code,
    link: st.link,
    listKind: st.listKind,
    inCodeBlock: st.inCodeBlock,
    viewMode: st.viewMode,
    hideTable,
  };
}

function renderMdStats(st: MdStats): void {
  const modeLabel = st.largeFile
    ? st.viewMode === "split"
      ? "大文档 · 双栏对照"
      : st.viewMode === "source" || st.sourceMode
        ? "大文档 · 源码模式"
        : "大文档 · 预览只读"
    : st.viewMode === "split"
      ? "双栏对照"
      : st.viewMode === "source" || st.sourceMode
        ? "源码模式"
        : "实时预览";
  statusLeft.textContent = `共 ${st.chars.toLocaleString()} 字 · ${st.words.toLocaleString()} 词 · ${st.lines} 行 · 约 ${st.readMins} 分钟阅读 · ${modeLabel}`;
  statusAgg.classList.add("hidden");
}

function syncTextToolbar(st: TextToolbarState): void {
  textLangSel.value = st.lang;
  toolbarDock.syncSelectLabels();
  textLintBtn.classList.toggle("hidden", !st.canLint);
  if (st.canLint) {
    const ok = st.errorCount === 0;
    const mark = document.createElement("span");
    mark.className = "lint-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = ok ? "✓" : "✕";
    const full = document.createElement("span");
    full.className = "lint-text";
    full.textContent = ok ? "语法有效" : `${st.errorCount} 处错误`;
    const short = document.createElement("span");
    short.className = "lint-short";
    short.setAttribute("aria-hidden", "true");
    short.textContent = ok ? "✓" : `✕${st.errorCount}`;
    textLintBtn.replaceChildren(mark, full, short);
    textLintBtn.classList.toggle("is-ok", ok);
    textLintBtn.classList.toggle("is-err", !ok);
    textLintBtn.dataset.tip = st.firstError
      ? `第 ${st.firstError.line} 行: ${st.firstError.message}（点击跳转）`
      : "语法校验通过";
  }
  textFormatBtn.classList.toggle("hidden", !st.canFormat);
  textFormatBtn.disabled = st.readOnly;
  textMinifyBtn.classList.toggle("hidden", !st.canMinify);
  textMinifyBtn.disabled = st.readOnly;
  textNestedBtn.classList.toggle("hidden", st.nestedJsonCount === 0);
  textNestedLabel.textContent =
    st.nestedJsonCount > 0 ? `嵌套 (${st.nestedJsonCount})` : "嵌套";
  textWrapBtn.classList.toggle("active", st.wordWrap);
  textWrapBtn.setAttribute("aria-pressed", String(st.wordWrap));
  textReadOnlyBtn.classList.toggle("active", st.readOnly);
  textReadOnlyBtn.setAttribute("aria-pressed", String(st.readOnly));
}

function renderTextStats(st: TextStats): void {
  statusLeft.textContent = `第 ${st.cursorLine} 行, 第 ${st.cursorCol} 列 · 共 ${st.lines} 行 · ${st.chars} 字符 · ${TEXT_FORMATS[st.lang].label} · UTF-8 · ${st.eol.toUpperCase()}${st.readOnly ? " · 只读" : ""}${st.largeFile ? " · 大文件模式" : ""}`;
  statusAgg.classList.add("hidden");
}

function runTextFormat(
  mode: "pretty" | "minify",
  editor: TextHandle | null = activeText()
): void {
  if (!editor) return;
  const res = editor.format(mode);
  if (!res.ok) {
    toast(res.error || (mode === "minify" ? "压缩失败" : "格式化失败"), "error");
  }
}

let lastOutlineItems: OutlineItem[] | null = null;
let lastOutlineEmptyText = "";

function sameOutline(
  a: readonly OutlineItem[],
  b: readonly OutlineItem[]
): boolean {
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

outlineList.addEventListener("click", (e) => {
  const btn =
    e.target instanceof Element
      ? e.target.closest<HTMLButtonElement>(".outline-item")
      : null;
  if (!btn || !outlineList.contains(btn)) return;
  const idxStr = btn.dataset.blockIdx;
  if (idxStr === undefined) return;
  const blockIdx = Number(idxStr);
  if (!Number.isFinite(blockIdx)) return;
  outlineList
    .querySelectorAll(".outline-item.active")
    .forEach((el) => el.classList.remove("active"));
  btn.classList.add("active");
  (activeDocx() ?? activeMd() ?? activeText())?.scrollToBlock(blockIdx);
});

function renderOutline(items: OutlineItem[]): void {
  if (!store.outlineOpen) return;
  const emptyText =
    store.doc?.kind === "text" ? "当前文档暂无结构大纲" : "文档暂无标题";
  if (
    lastOutlineItems !== null &&
    outlineList.childElementCount > 0 &&
    sameOutline(items, lastOutlineItems) &&
    (items.length > 0 || lastOutlineEmptyText === emptyText)
  ) {
    return;
  }
  lastOutlineItems = items.map((it) => ({
    index: it.index,
    level: it.level,
    text: it.text,
  }));

  if (items.length === 0) {
    lastOutlineEmptyText = emptyText;
    const empty = document.createElement("div");
    empty.className = "outline-empty";
    empty.textContent = emptyText;
    outlineList.replaceChildren(empty);
    return;
  }
  lastOutlineEmptyText = "";

  const frag = document.createDocumentFragment();
  for (const item of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `outline-item level-${Math.min(3, Math.max(0, item.level))}`;
    btn.textContent = item.text;
    btn.title = item.text;
    btn.dataset.blockIdx = String(item.index);
    frag.appendChild(btn);
  }
  outlineList.replaceChildren(frag);
}

function hideOutlineChrome(): void {
  outlinePanel.classList.add("hidden");
  outlineResizerEl.classList.add("hidden");
  btnOutline.classList.remove("active");
  document.body.dataset.outline = "0";
}

function setOutlineOpen(open: boolean): void {
  store.outlineOpen = open;
  outlinePanel.classList.toggle("hidden", !open);
  outlineResizerEl.classList.toggle("hidden", !open);
  btnOutline.classList.toggle("active", open);
  document.body.dataset.outline = open ? "1" : "0";
  if (open) {
    const rt = activePaneRt();
    const tab = getActiveTab();
    const items =
      tab?.doc?.kind === "docx"
        ? (rt.docxOutline ?? [])
        : tab?.doc?.kind === "md"
          ? (rt.mdOutline ?? [])
          : tab?.doc?.kind === "text"
            ? (rt.textOutline ?? [])
            : null;
    if (items) renderOutline(items);
  }
  syncToolbarClampLayout();
  scheduleSidebarLayoutRefresh();
}

/* ---- unified workspace sidebar (files, folders, web) ---- */

folderSidebarEl.innerHTML = "";
const sbTopbarEl = document.createElement("div");
sbTopbarEl.className = "sb-topbar";

const sbModeSwitchEl = document.createElement("div");
sbModeSwitchEl.className = "sb-mode-switch";

const sbModeFilesBtn = document.createElement("button");
sbModeFilesBtn.type = "button";
sbModeFilesBtn.className = "sb-mode-btn is-active";
sbModeFilesBtn.textContent = "文件";

const sbModeFoldersBtn = document.createElement("button");
sbModeFoldersBtn.type = "button";
sbModeFoldersBtn.className = "sb-mode-btn";
sbModeFoldersBtn.textContent = "文件夹";

const sbModeWebBtn = document.createElement("button");
sbModeWebBtn.type = "button";
sbModeWebBtn.className = "sb-mode-btn";
sbModeWebBtn.textContent = "网页";

sbModeSwitchEl.append(sbModeFilesBtn, sbModeFoldersBtn, sbModeWebBtn);

const sbTopbarActionsEl = document.createElement("div");
sbTopbarActionsEl.className = "sb-topbar-actions";

const sbSideBtn = document.createElement("button");
sbSideBtn.type = "button";
sbSideBtn.className = "fs-icon-btn";
sbSideBtn.innerHTML = ICONS.sidebarRight;
sbSideBtn.title = "移至右侧";
sbSideBtn.dataset.tip = "移至右侧";
sbSideBtn.onclick = () => toggleFolderSidebarSide();

const sbCloseBtn = document.createElement("button");
sbCloseBtn.type = "button";
sbCloseBtn.className = "fs-icon-btn";
sbCloseBtn.innerHTML = ICONS.close;
sbCloseBtn.title = "收起侧边栏 (⌘\\)";
sbCloseBtn.dataset.tip = "收起侧边栏 (⌘\\)";
sbCloseBtn.onclick = () => setSidebarOpen(false);
sbTopbarActionsEl.append(sbSideBtn, sbCloseBtn);

sbTopbarEl.append(sbModeSwitchEl, sbTopbarActionsEl);

const sbFilesPaneEl = document.createElement("div");
sbFilesPaneEl.className = "sb-pane";
const sbFolderPaneEl = document.createElement("div");
sbFolderPaneEl.className = "sb-pane hidden";
const sbWebPaneEl = document.createElement("div");
sbWebPaneEl.className = "sb-pane hidden";

folderSidebarEl.append(
  sbTopbarEl,
  sbFilesPaneEl,
  sbFolderPaneEl,
  sbWebPaneEl
);

sbModeFilesBtn.onclick = () => setSidebarMode("files");
sbModeFoldersBtn.onclick = () => setSidebarMode("folders");
sbModeWebBtn.onclick = () => setSidebarMode("web");

let sidebarLayoutRaf = 0;

function scheduleSidebarLayoutRefresh(): void {
  if (sidebarLayoutRaf !== 0) return;
  sidebarLayoutRaf = requestAnimationFrame(() => {
    sidebarLayoutRaf = 0;
    fitAllMountedSheets();
    relayoutMermaidDiagrams();
    toolbarDock.refresh();
    webTabMgr.syncAllBounds();
  });
}

function getSidebarSide(): SidebarSide {
  return store.prefs.sidebarSide === "right" ? "right" : "left";
}

function getSidebarWidth(): number {
  return clampSidebarWidth(store.prefs.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH);
}

function normalizeClientSidebarMode(mode: string | undefined): SidebarMode {
  if (mode === "web") return "web";
  if (mode === "folders" || (mode as string) === "folder") return "folders";
  return "files";
}

function persistSidebarPrefs(patch: {
  sidebarOpen?: boolean;
  sidebarMode?: SidebarMode;
}): void {
  if (EMBED_MODE) return;
  api
    .setPrefs(patch)
    .then((p) => {
      store.prefs = p;
    })
    .catch(() => {
      /* ignore */
    });
}

function setSidebarMode(mode: SidebarMode, persist = true): void {
  store.sidebarMode = mode;
  if (mode === "web") {
    void refreshWebDocs();
  }
  applySidebarLayout();
  if (persist) {
    persistSidebarPrefs({ sidebarMode: mode });
  }
}

function setSidebarOpen(open: boolean, persist = true): void {
  store.folderSidebarOpen = open;
  if (open && store.sidebarMode === "web") {
    void refreshWebDocs();
  }
  applySidebarLayout();
  if (persist) {
    persistSidebarPrefs({ sidebarOpen: open });
  }
}

function applySidebarLayout(): void {
  const open = store.folderSidebarOpen;
  const side = getSidebarSide();
  const width = getSidebarWidth();
  const mode = store.sidebarMode;
  folderSidebar.setSide(side);
  folderSidebar.setWidth(width);
  folderSidebar.setOpen(open);
  folderSidebarEl.dataset.side = side;
  folderSidebarEl.classList.toggle("hidden", !open);
  folderResizerEl.classList.toggle("hidden", !open);
  sbFilesPaneEl.classList.toggle("hidden", !open || mode !== "files");
  sbFolderPaneEl.classList.toggle("hidden", !open || mode !== "folders");
  sbWebPaneEl.classList.toggle("hidden", !open || mode !== "web");
  sbModeFilesBtn.classList.toggle("is-active", mode === "files");
  sbModeFoldersBtn.classList.toggle("is-active", mode === "folders");
  sbModeWebBtn.classList.toggle("is-active", mode === "web");
  const sideTip = side === "left" ? "移至右侧" : "移至左侧";
  sbSideBtn.innerHTML = side === "left" ? ICONS.sidebarRight : ICONS.sidebarLeft;
  sbSideBtn.title = sideTip;
  sbSideBtn.dataset.tip = sideTip;
  document.body.dataset.folderSidebar = open ? "1" : "0";
  document.body.dataset.sidebarSide = side;
  document.body.dataset.sidebarMode = mode;
  for (const btn of [btnFolderSidebar, welcomeSidebar]) {
    btn.classList.toggle("active", open);
    btn.setAttribute("aria-expanded", String(open));
  }
  syncToolbarClampLayout();
  scheduleSidebarLayoutRefresh();
}

function syncFolderSidebarTabs(): void {
  const openPaths = new Set<string>();
  const dirtyPaths = new Set<string>();
  for (const t of store.tabs) {
    if (t.doc?.kind === "web") continue;
    const p = t.doc?.path;
    if (!p) continue;
    openPaths.add(p);
    if (t.dirty) dirtyPaths.add(p);
  }
  const tabState = {
    activePath: store.doc?.kind === "web" ? null : store.doc?.path || null,
    openPaths,
    dirtyPaths,
  };
  folderSidebar.syncTabs(tabState);
  filesSidebar.syncTabs(tabState);
  const activeTab = getActiveTab();
  webDocsSidebar.setActiveUrl(
    activeTab?.doc?.kind === "web"
      ? (activeTab.web?.canonicalUrl ?? activeTab.doc.path)
      : null
  );
}

function syncSidebarLists(): void {
  filesSidebar.render(store.prefs.recent, store.prefs.recentGroups ?? []);
  folderSidebar.setRecentFolders(
    store.prefs.recentFolders,
    store.prefs.recentFolderGroups ?? []
  );
}

function isPathInsideFolder(filePath: string, folderPath: string): boolean {
  if (!filePath || !folderPath) return false;
  const cleanDir = folderPath.endsWith("/") ? folderPath.slice(0, -1) : folderPath;
  return filePath === cleanDir || filePath.startsWith(cleanDir + "/");
}

function maybeRefreshFolderForPath(filePath: string): void {
  if (store.folder && isPathInsideFolder(filePath, store.folder.path)) {
    void refreshCurrentFolder(true);
  }
}

async function openFolderDialog(): Promise<void> {
  try {
    const r = await api.dialogOpenFolder();
    if ("cancelled" in r) return;
    store.folder = r;
    store.sidebarMode = "folders";
    store.folderSidebarOpen = true;
    persistSidebarPrefs({ sidebarOpen: true, sidebarMode: "folders" });
    await refreshPrefs();
    folderSidebar.setListing(
      r,
      store.prefs.recentFolders,
      store.prefs.recentFolderGroups ?? []
    );
    syncFolderSidebarTabs();
    applySidebarLayout();
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

async function openFolderPath(path: string): Promise<void> {
  try {
    const listing = await api.listFolder(path, true);
    store.folder = listing;
    store.sidebarMode = "folders";
    store.folderSidebarOpen = true;
    persistSidebarPrefs({ sidebarOpen: true, sidebarMode: "folders" });
    await refreshPrefs();
    folderSidebar.setListing(
      listing,
      store.prefs.recentFolders,
      store.prefs.recentFolderGroups ?? []
    );
    syncFolderSidebarTabs();
    applySidebarLayout();
  } catch (e) {
    toast(errMsg(e), "error");
    void refreshPrefs();
  }
}

async function refreshCurrentFolder(silent = false): Promise<void> {
  if (!store.folder) return;
  try {
    const listing = await api.listFolder(store.folder.path, false);
    store.folder = listing;
    folderSidebar.setListing(
      listing,
      store.prefs.recentFolders,
      store.prefs.recentFolderGroups ?? []
    );
    syncFolderSidebarTabs();
  } catch (e) {
    if (!silent) toast(errMsg(e), "error");
  }
}

function closeCurrentFolder(): void {
  store.folder = null;
  folderSidebar.setListing(
    null,
    store.prefs.recentFolders,
    store.prefs.recentFolderGroups ?? []
  );
  applySidebarLayout();
}

function toggleFolderSidebar(): void {
  setSidebarOpen(!store.folderSidebarOpen);
}

function toggleWebSidebar(): void {
  if (store.folderSidebarOpen && store.sidebarMode === "web") {
    setSidebarOpen(false);
    return;
  }
  store.sidebarMode = "web";
  store.folderSidebarOpen = true;
  void refreshWebDocs();
  applySidebarLayout();
  persistSidebarPrefs({ sidebarOpen: true, sidebarMode: "web" });
  requestAnimationFrame(() => webDocsSidebar.focusSearch());
}

function toggleFolderSidebarSide(): void {
  const next: SidebarSide = getSidebarSide() === "right" ? "left" : "right";
  store.prefs.sidebarSide = next;
  applySidebarLayout();
  api
    .setPrefs({ sidebarSide: next })
    .then((p) => {
      store.prefs = p;
    })
    .catch((e) => toast(errMsg(e), "error"));
}

async function openFileFromSidebar(path: string, inSplit = false): Promise<void> {
  if (!inSplit) {
    await openRecentFile(path);
    return;
  }
  const hasRealTab = store.tabs.some((t) => t.doc !== null);
  if (!hasRealTab) {
    await openRecentFile(path);
    return;
  }
  let target = findTabByPath(path);
  if (!target) {
    try {
      const doc = await api.open(path);
      openDocInTab(doc);
      target = findTabByPath(path);
      void refreshPrefs();
    } catch (e) {
      toast(errMsg(e), "error");
      return;
    }
  }
  if (target && store.tabs.length >= 2) {
    splitIntoPane(target.id, "right");
  }
}

function applyLocalLinkAnchor(
  targetTab: DocTab,
  line?: number,
  fragment?: string
): void {
  if (!line && !fragment) return;
  requestAnimationFrame(() => {
    const targetRt = findPaneRtByTabId(targetTab.id);
    if (!targetRt) return;
    if (line && targetTab.doc?.kind === "text") {
      targetRt.text?.scrollToLine(line);
      return;
    }
    if (fragment && targetTab.doc?.kind === "md") {
      const blk = findHeadingBlockByAnchor(targetRt.mdOutline ?? [], fragment);
      if (blk !== null) {
        targetRt.md?.scrollToBlock(blk);
      }
    }
  });
}

async function openMarkdownLink(
  sourceRt: PaneRuntime,
  sourceTab: DocTab,
  rawHref: string,
  opts?: MdOpenLinkOptions
): Promise<void> {
  const target = resolveMdLinkTarget(rawHref, sourceTab.doc?.path ?? "");
  switch (target.kind) {
    case "invalid":
      toast("无效的链接地址", "error");
      return;
    case "unresolved-relative":
      toast("当前文档尚未保存，无法解析相对路径链接", "info");
      return;
    case "hash": {
      const blk = findHeadingBlockByAnchor(sourceRt.mdOutline ?? [], target.fragment);
      if (blk !== null) {
        sourceRt.md?.scrollToBlock(blk);
      } else {
        toast(`未找到标题: #${target.fragment}`, "info");
      }
      return;
    }
    case "mailto":
      window.open(target.url, "_blank", "noopener,noreferrer");
      return;
    case "web":
      if (!EMBED_MODE && webTabsSupported) {
        await openWebUrl(target.url, {
          inSplit: opts?.inSplit,
          recordToLibrary: false,
        });
      } else {
        await openExternalUrl(target.url);
      }
      return;
    case "local": {
      const inSplit = Boolean(opts?.inSplit) && !EMBED_MODE;
      let targetTab = target.path.startsWith("/")
        ? findTabByPath(target.path)
        : undefined;
      if (targetTab) {
        if (inSplit && store.tabs.length >= 2 && targetTab.id !== sourceTab.id) {
          splitIntoPane(targetTab.id, "right");
        } else if (targetTab.id !== store.activeTabId) {
          const cur = getActiveTab();
          switchDocTab(targetTab.id);
          if (cur && cur.doc === null && cur.id !== targetTab.id) {
            removeTab(cur.id);
            reconcilePanes();
          }
        } else if (!target.line && !target.fragment) {
          toast("当前标签页已打开该文件", "info");
        }
        applyLocalLinkAnchor(targetTab, target.line, target.fragment);
        return;
      }

      try {
        const doc = await api.open(target.path);
        const existing = doc.path ? findTabByPath(doc.path) : undefined;
        if (inSplit && store.tabs.some((t) => t.doc !== null)) {
          if (existing) {
            targetTab = existing;
          } else {
            if (tabsCollapsed) setTabsCollapsed(false, true);
            if (fxDirty) commitFx();
            resetFxEditState();
            cancelPainters();
            closePopovers();
            findBar.close();
            snapshotPane(activePaneRt());
            targetTab = createTab(doc);
            document.body.dataset.hasTabs = "1";
          }
          if (store.tabs.length >= 2 && targetTab.id !== sourceTab.id) {
            splitIntoPane(targetTab.id, "right");
          } else {
            switchDocTab(targetTab.id);
          }
        } else {
          openDocInTab(doc);
          if (EMBED_MODE && embedReadOnly && doc.kind === "text") {
            activeText()?.setReadOnly(true);
          }
          targetTab =
            (doc.path ? findTabByPath(doc.path) : undefined) ??
            getActiveTab() ??
            undefined;
        }
        if (!EMBED_MODE) void refreshPrefs();
        if (targetTab) {
          applyLocalLinkAnchor(targetTab, target.line, target.fragment);
        }
      } catch (e) {
        const msg = errMsg(e);
        const canReveal = !EMBED_MODE && target.path.startsWith("/");
        if (msg === "path is a directory") {
          toast(
            "链接指向文件夹，无法作为文档打开",
            "info",
            5200,
            canReveal
              ? [
                  {
                    label: "打开文件夹",
                    onClick: () => void openFolderPath(target.path),
                  },
                  {
                    label: "在访达中显示",
                    onClick: () => void revealFile(target.path, true),
                  },
                ]
              : undefined
          );
          return;
        }
        if (/no such file or directory|cannot find the file|ENOENT/i.test(msg)) {
          toast(`未找到链接文档: ${target.rawTarget}`, "error");
          return;
        }
        if (msg.includes("不支持的文件格式") || msg.includes("格式不支持")) {
          toast(
            msg,
            "error",
            5200,
            canReveal
              ? [
                  {
                    label: "在访达中显示",
                    onClick: () => void revealFile(target.path, true),
                  },
                ]
              : undefined
          );
          return;
        }
        toast(msg, "error");
      }
      return;
    }
  }
}

const filesSidebar = createFilesSidebar({
  containerEl: sbFilesPaneEl,
  onOpenFile: (path, inSplit) => void openFileFromSidebar(path, inSplit),
  onOpenFileDialog: () => void openDialog(),
  onNewFile: () => openNewDocPicker(),
  onReveal: (path) => void revealFile(path, false),
  onCopyPath: (path) => {
    api
      .setClipboard(path)
      .then(() => toast("已复制文件路径", "success"))
      .catch((err) => toast(errMsg(err), "error"));
  },
  onRemove: (path) => void removeRecentItem(path),
  onClearRecent: () => void clearAllRecent(),
  onSetGroup: (path, groupId) => void setDocGroup(path, groupId),
  onCreateGroup: () => void promptCreateScopedGroup("files"),
  onRenameGroup: (group) => void promptRenameScopedGroup("files", group),
  onRecolorGroup: (group, color) => void recolorScopedGroup("files", group, color),
  onDeleteGroup: (group) => void confirmDeleteScopedGroup("files", group),
});

const folderSidebar = createFolderSidebar({
  hostSidebarEl: folderSidebarEl,
  sidebarEl: sbFolderPaneEl,
  resizerEl: folderResizerEl,
  workspaceEl,
  onOpenFile: (path, inSplit) => void openFileFromSidebar(path, inSplit),
  onOpenFolderDialog: () => void openFolderDialog(),
  onSelectRecentFolder: (path) => void openFolderPath(path),
  onRefresh: () => void refreshCurrentFolder(),
  onCloseFolder: () => closeCurrentFolder(),
  onReveal: (path, isDir) => void revealFile(path, isDir),
  onCopyPath: (path, isDir) => {
    api
      .setClipboard(path)
      .then(() => toast(isDir ? "已复制文件夹路径" : "已复制文件路径", "success"))
      .catch((err) => toast(errMsg(err), "error"));
  },
  onSetFolderGroup: (path, groupId) => void setFolderGroup(path, groupId),
  onRemoveRecentFolder: (path) => void removeRecentFolderItem(path),
  onClearRecentFolders: () => void clearAllRecentFolders(),
  onCreateGroup: () => void promptCreateScopedGroup("folders"),
  onRenameGroup: (group) => void promptRenameScopedGroup("folders", group),
  onRecolorGroup: (group, color) => void recolorScopedGroup("folders", group, color),
  onDeleteGroup: (group) => void confirmDeleteScopedGroup("folders", group),
  onResizeEnd: (width) => {
    webTabMgr.setSuspendedReason("resizer", false);
    const clamped = clampSidebarWidth(width);
    store.prefs.sidebarWidth = clamped;
    scheduleSidebarLayoutRefresh();
    api
      .setPrefs({ sidebarWidth: clamped })
      .then((p) => {
        store.prefs = p;
      })
      .catch((e) => toast(errMsg(e), "error"));
  },
  onLayoutChange: () => {
    webTabMgr.syncAllBounds();
  },
});

folderResizerEl.addEventListener("pointerdown", () => {
  webTabMgr.setSuspendedReason("resizer", true);
});
const endFolderResizerSuspend = (): void => {
  webTabMgr.setSuspendedReason("resizer", false);
};
window.addEventListener("pointerup", endFolderResizerSuspend);
window.addEventListener("pointercancel", endFolderResizerSuspend);
window.addEventListener("blur", endFolderResizerSuspend);

const outlineResizer = bindOutlineResizer({
  panelEl: outlinePanel,
  resizerEl: outlineResizerEl,
  workspaceEl,
  initialWidth: DEFAULT_OUTLINE_WIDTH,
  onDragStart: () => {
    webTabMgr.setSuspendedReason("resizer", true);
  },
  onDragMove: () => {
    webTabMgr.syncAllBounds();
  },
  onDragCancel: () => {
    webTabMgr.setSuspendedReason("resizer", false);
    syncToolbarClampLayout();
    scheduleSidebarLayoutRefresh();
  },
  onResizeCommit: (width) => {
    webTabMgr.setSuspendedReason("resizer", false);
    const clamped = clampOutlineWidth(width);
    store.prefs.outlineWidth = clamped;
    syncToolbarClampLayout();
    scheduleSidebarLayoutRefresh();
    if (!EMBED_MODE) {
      api
        .setPrefs({ outlineWidth: clamped })
        .then((p) => {
          store.prefs = p;
        })
        .catch((e) => toast(errMsg(e), "error"));
    }
  },
});

function renderWebDocsSidebar(): void {
  const activeTab = getActiveTab();
  const activeUrl =
    activeTab?.doc?.kind === "web"
      ? (activeTab.web?.canonicalUrl ?? activeTab.doc.path)
      : null;
  webDocsSidebar.render(store.webDocs, activeUrl);
}

function refreshAllWebChrome(): void {
  renderWebDocsSidebar();
  refreshOpenWelcomes();
  for (const t of store.tabs) {
    if (t.doc?.kind === "web") {
      webTabMgr.refreshTabChrome(t.id);
    }
  }
}

async function refreshWebDocs(): Promise<void> {
  try {
    store.webDocs = await api.getWebDocs();
    refreshAllWebChrome();
  } catch {
    /* ignore */
  }
}

async function openWebUrl(
  rawUrl: string,
  opts?: {
    groupId?: string;
    groupName?: string;
    tags?: string[];
    note?: string;
    title?: string;
    inSplit?: boolean;
    recordToLibrary?: boolean;
  }
): Promise<void> {
  const norm = normalizeInputWebUrl(rawUrl);
  if (!norm) {
    toast("请输入有效的 http:// 或 https:// 网址", "error");
    return;
  }

  const transient = isTransientWebUrl(norm.url);
  const cachedItem = !transient
    ? (store.webDocs.items.find(
        (it) => it.canonicalUrl === norm.canonicalUrl
      ) ?? null)
    : null;

  if (!transient) {
    void api
      .recordWebHistory({
        url: norm.url,
        title:
          (cachedItem && !isPlaceholderWebTitle(cachedItem.title, norm.url)
            ? cachedItem.title
            : opts?.title) || undefined,
      })
      .catch(() => {});
  }

  const canonical = cachedItem?.canonicalUrl ?? norm.canonicalUrl;
  const existing = findTabByWebUrl(canonical);
  let targetTabId = "";

  if (existing) {
    targetTabId = existing.id;
    if (cachedItem) {
      lastRecordedCanonicalByTab.set(existing.id, canonical);
      lastSyncedMetaByTab.set(existing.id, {
        canonicalUrl: canonical,
        title: cachedItem.title || "",
      });
    }
    seedWebTabHistoryMeta(existing.id, canonical, opts?.title ?? cachedItem?.title);
    if (opts?.inSplit && store.tabs.length >= 2) {
      splitIntoPane(existing.id, "right");
    } else {
      const cur = getActiveTab();
      switchDocTab(existing.id);
      if (cur && cur.doc === null && cur.id !== existing.id) {
        removeTab(cur.id);
        reconcilePanes();
      }
    }
  } else {
    if (tabsCollapsed) setTabsCollapsed(false, true);
    const title =
      (cachedItem && displayWebDocTitle(cachedItem)) ||
      opts?.title?.trim() ||
      formatWebUrlHost(norm.url) ||
      norm.url;

    const webState: WebTabState = {
      url: norm.url,
      canonicalUrl: canonical,
      title,
      provider: cachedItem?.provider ?? detectWebProvider(norm.url),
      loading: true,
      committed: false,
      progress: 0.12,
      canGoBack: false,
      canGoForward: false,
      docId: cachedItem?.id,
    };

    if (opts?.inSplit && store.tabs.some((t) => t.doc !== null)) {
      if (fxDirty) commitFx();
      resetFxEditState();
      cancelPainters();
      closePopovers();
      findBar.close();
      snapshotPane(activePaneRt());
      const tab = createWebTab(webState);
      targetTabId = tab.id;
      if (cachedItem) {
        lastRecordedCanonicalByTab.set(tab.id, canonical);
        lastSyncedMetaByTab.set(tab.id, {
          canonicalUrl: canonical,
          title: cachedItem.title || "",
        });
      }
      seedWebTabHistoryMeta(tab.id, canonical, title);
      document.body.dataset.hasTabs = "1";
      splitIntoPane(tab.id, "right");
    } else {
      const cur = getActiveTab();
      if (cur && cur.doc === null) {
        closePopovers();
        findBar.close();
        replaceTabWithWeb(cur.id, webState);
        targetTabId = cur.id;
        if (cachedItem) {
          lastRecordedCanonicalByTab.set(cur.id, canonical);
          lastSyncedMetaByTab.set(cur.id, {
            canonicalUrl: canonical,
            title: cachedItem.title || "",
          });
        }
        seedWebTabHistoryMeta(cur.id, canonical, title);
        document.body.dataset.hasTabs = "1";
        reconcilePanes();
      } else {
        if (fxDirty) commitFx();
        resetFxEditState();
        cancelPainters();
        closePopovers();
        findBar.close();
        snapshotPane(activePaneRt());
        const tab = createWebTab(webState);
        targetTabId = tab.id;
        if (cachedItem) {
          lastRecordedCanonicalByTab.set(tab.id, canonical);
          lastSyncedMetaByTab.set(tab.id, {
            canonicalUrl: canonical,
            title: cachedItem.title || "",
          });
        }
        seedWebTabHistoryMeta(tab.id, canonical, title);
        setActiveTabId(tab.id);
        document.body.dataset.hasTabs = "1";
        reconcilePanes();
      }
    }
  }

  if (!transient && opts?.recordToLibrary !== false) {
    void api
      .visitWebDoc({
        url: norm.url,
        title: opts?.title,
        groupId: opts?.groupId,
        groupName: opts?.groupName,
        tags: opts?.tags,
        note: opts?.note,
      })
      .then((res) => {
        store.webDocs = res.library;
        if (res.item) {
          const liveTab = findTabById(targetTabId);
          if (liveTab?.web && liveTab.web.canonicalUrl === canonical) {
            liveTab.web.docId = res.item.id;
            lastRecordedCanonicalByTab.set(targetTabId, res.item.canonicalUrl);
            lastSyncedMetaByTab.set(targetTabId, {
              canonicalUrl: res.item.canonicalUrl,
              title: res.item.title || "",
            });
            const nextTitle = displayWebDocTitle(res.item);
            if (
              nextTitle &&
              !isPlaceholderWebTitle(nextTitle, liveTab.web.url) &&
              isPlaceholderWebTitle(liveTab.web.title, liveTab.web.url)
            ) {
              liveTab.web.title = nextTitle;
              if (liveTab.doc) liveTab.doc.name = nextTitle;
              renderDocTabs();
              if (targetTabId === store.activeTabId) refreshTitle();
              const rt = findPaneRtByTabId(targetTabId);
              if (rt && isSplit()) renderPaneHeader(rt, liveTab, true);
            }
          }
        }
        refreshAllWebChrome();
      })
      .catch(() => {
        /* still allow opening even if library persistence fails */
      });
  }
}

async function setDocGroup(
  path: string,
  groupId: string,
  meta?: { name?: string; kind?: string }
): Promise<RecentItem[]> {
  try {
    store.prefs = await api.setRecentGroup({
      path,
      groupId,
      name: meta?.name,
      kind: meta?.kind,
    });
    syncSidebarLists();
    refreshOpenWelcomes();
    scheduleSyncNativeExcerptMenu();
    toast(groupId ? "已归入分组" : "已移出分组", "success", 1800);
  } catch (e) {
    toast(errMsg(e), "error");
  }
  return store.prefs.recent;
}

async function setFolderGroup(
  path: string,
  groupId: string
): Promise<RecentFolder[]> {
  try {
    store.prefs = await api.setRecentFolderGroup({ path, groupId });
    syncSidebarLists();
    refreshOpenWelcomes();
    toast(groupId ? "已归入分组" : "已移出分组", "success", 1800);
  } catch (e) {
    toast(errMsg(e), "error");
  }
  return store.prefs.recentFolders;
}

async function createWebDocGroupAndRefresh(
  name: string,
  color?: WebGroupColor
): Promise<{ group: WebDocGroup; library: WebDocsLibrary }> {
  const res = await api.createWebDocGroup({ name, color });
  store.webDocs = res.library;
  refreshAllWebChrome();
  return res;
}

async function renameWebDocGroupAndRefresh(
  id: string,
  name: string
): Promise<WebDocGroup[]> {
  const res = await api.updateWebDocGroup({ id, name });
  store.webDocs = res.library;
  refreshAllWebChrome();
  return store.webDocs.groups;
}

async function recolorWebDocGroupAndRefresh(
  id: string,
  color: WebGroupColor
): Promise<WebDocGroup[]> {
  const res = await api.updateWebDocGroup({ id, color });
  store.webDocs = res.library;
  refreshAllWebChrome();
  return store.webDocs.groups;
}

async function deleteWebDocGroupAndRefresh(
  id: string
): Promise<{ groups: WebDocGroup[] }> {
  store.webDocs = await api.deleteWebDocGroup(id);
  refreshAllWebChrome();
  return { groups: store.webDocs.groups };
}

async function createDocGroupAndRefresh(
  name: string,
  color?: WebGroupColor
): Promise<{ group: RecentDocGroup; prefs: Prefs }> {
  const res = await api.createRecentGroup({ name, color });
  store.prefs = res.prefs;
  syncSidebarLists();
  refreshOpenWelcomes();
  scheduleSyncNativeExcerptMenu();
  return res;
}

async function renameDocGroupAndRefresh(
  id: string,
  name: string
): Promise<RecentDocGroup[]> {
  const res = await api.updateRecentGroup({ id, name });
  store.prefs = res.prefs;
  syncSidebarLists();
  refreshOpenWelcomes();
  scheduleSyncNativeExcerptMenu();
  return store.prefs.recentGroups ?? [];
}

async function recolorDocGroupAndRefresh(
  id: string,
  color: WebGroupColor
): Promise<RecentDocGroup[]> {
  const res = await api.updateRecentGroup({ id, color });
  store.prefs = res.prefs;
  syncSidebarLists();
  refreshOpenWelcomes();
  return store.prefs.recentGroups ?? [];
}

async function deleteDocGroupAndRefresh(
  id: string
): Promise<{ groups: RecentDocGroup[]; items: RecentItem[] }> {
  store.prefs = await api.deleteRecentGroup(id);
  syncSidebarLists();
  refreshOpenWelcomes();
  scheduleSyncNativeExcerptMenu();
  return {
    groups: store.prefs.recentGroups ?? [],
    items: store.prefs.recent,
  };
}

async function createFolderGroupAndRefresh(
  name: string,
  color?: WebGroupColor
): Promise<{ group: RecentFolderGroup; prefs: Prefs }> {
  const res = await api.createRecentFolderGroup({ name, color });
  store.prefs = res.prefs;
  syncSidebarLists();
  refreshOpenWelcomes();
  return res;
}

async function renameFolderGroupAndRefresh(
  id: string,
  name: string
): Promise<RecentFolderGroup[]> {
  const res = await api.updateRecentFolderGroup({ id, name });
  store.prefs = res.prefs;
  syncSidebarLists();
  refreshOpenWelcomes();
  return store.prefs.recentFolderGroups ?? [];
}

async function recolorFolderGroupAndRefresh(
  id: string,
  color: WebGroupColor
): Promise<RecentFolderGroup[]> {
  const res = await api.updateRecentFolderGroup({ id, color });
  store.prefs = res.prefs;
  syncSidebarLists();
  refreshOpenWelcomes();
  return store.prefs.recentFolderGroups ?? [];
}

async function deleteFolderGroupAndRefresh(
  id: string
): Promise<{ groups: RecentFolderGroup[]; folders: RecentFolder[] }> {
  store.prefs = await api.deleteRecentFolderGroup(id);
  syncSidebarLists();
  refreshOpenWelcomes();
  return {
    groups: store.prefs.recentFolderGroups ?? [],
    folders: store.prefs.recentFolders,
  };
}

type GroupScope = "files" | "folders" | "web";

function groupsForScope(scope: GroupScope): WebDocGroup[] {
  if (scope === "files") return store.prefs.recentGroups ?? [];
  if (scope === "folders") return store.prefs.recentFolderGroups ?? [];
  return store.webDocs.groups;
}

function findGroupInScope(
  scope: GroupScope,
  groupId: string
): WebDocGroup | undefined {
  return groupsForScope(scope).find((g) => g.id === groupId);
}

function runGroupPromptModal(opts: {
  title: string;
  confirmLabel: string;
  initialName?: string;
  initialColor?: WebGroupColor;
  showColorPicker?: boolean;
  showNameInput?: boolean;
  onConfirm: (
    name: string,
    color: WebGroupColor
  ) => Promise<WebDocGroup[] | void>;
}): Promise<WebDocGroup[] | void> {
  return new Promise((resolve) => {
    let result: WebDocGroup[] | void = undefined;
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    openGroupPromptModal({
      title: opts.title,
      confirmLabel: opts.confirmLabel,
      initialName: opts.initialName,
      initialColor: opts.initialColor,
      showColorPicker: opts.showColorPicker,
      showNameInput: opts.showNameInput,
      onConfirm: async (name, color) => {
        result = await opts.onConfirm(name, color);
      },
    });
    const modalRoot = document.getElementById("modal-root");
    const backdrop = modalRoot?.lastElementChild ?? null;
    if (!modalRoot || !backdrop) {
      finish();
      return;
    }
    const obs = new MutationObserver(() => {
      if (!backdrop.isConnected) {
        obs.disconnect();
        finish();
      }
    });
    obs.observe(modalRoot, { childList: true });
  });
}

async function promptCreateScopedGroup(
  scope: GroupScope,
  assignToDoc?: {
    path: string;
    name?: string;
    kind?: string;
  }
): Promise<WebDocGroup[] | void> {
  const title =
    scope === "files"
      ? "新建文档分组"
      : scope === "folders"
        ? "新建文件夹分组"
        : "新建网页分组";
  return runGroupPromptModal({
    title,
    confirmLabel: "创建",
    onConfirm: async (name, color) => {
      try {
        if (scope === "files") {
          const res = await createDocGroupAndRefresh(name, color);
          if (assignToDoc) {
            await setDocGroup(assignToDoc.path, res.group.id, {
              name: assignToDoc.name,
              kind: assignToDoc.kind,
            });
          } else {
            toast(`已创建分组“${res.group.name}”`, "success");
          }
          return store.prefs.recentGroups ?? [];
        }
        if (scope === "folders") {
          const res = await createFolderGroupAndRefresh(name, color);
          toast(`已创建分组“${res.group.name}”`, "success");
          return store.prefs.recentFolderGroups ?? [];
        }
        const res = await createWebDocGroupAndRefresh(name, color);
        toast(`已创建分组“${res.group.name}”`, "success");
        return store.webDocs.groups;
      } catch (e) {
        toast(errMsg(e), "error");
      }
    },
  });
}

async function promptRenameScopedGroup(
  scope: GroupScope,
  group: WebDocGroup
): Promise<WebDocGroup[] | void> {
  return runGroupPromptModal({
    title: "重命名分组",
    confirmLabel: "保存",
    initialName: group.name,
    showColorPicker: false,
    onConfirm: async (name) => {
      try {
        if (scope === "files") {
          return await renameDocGroupAndRefresh(group.id, name);
        }
        if (scope === "folders") {
          return await renameFolderGroupAndRefresh(group.id, name);
        }
        return await renameWebDocGroupAndRefresh(group.id, name);
      } catch (e) {
        toast(errMsg(e), "error");
      }
    },
  });
}

async function recolorScopedGroup(
  scope: GroupScope,
  group: WebDocGroup,
  color: WebGroupColor
): Promise<WebDocGroup[] | void> {
  try {
    if (scope === "files") {
      return await recolorDocGroupAndRefresh(group.id, color);
    }
    if (scope === "folders") {
      return await recolorFolderGroupAndRefresh(group.id, color);
    }
    return await recolorWebDocGroupAndRefresh(group.id, color);
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

async function confirmDeleteScopedGroup(
  scope: GroupScope,
  group: WebDocGroup
): Promise<
  { groups: WebDocGroup[]; items?: RecentItem[]; folders?: RecentFolder[] } | void
> {
  const targetLabel =
    scope === "files" ? "文档" : scope === "folders" ? "文件夹" : "网页";
  const resDlg = await confirmDialog({
    title: "删除分组",
    message: `确定删除分组“${group.name}”吗？其中的${targetLabel}记录将保留在“未分组”中。`,
    confirmLabel: "删除",
    cancelLabel: "取消",
    danger: true,
  });
  if (resDlg !== "confirm") return;
  try {
    if (scope === "files") return await deleteDocGroupAndRefresh(group.id);
    if (scope === "folders") return await deleteFolderGroupAndRefresh(group.id);
    return await deleteWebDocGroupAndRefresh(group.id);
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

function buildDocGroupSubmenuItems(
  path: string,
  name: string,
  kind: string
): MenuItem[] {
  const currentGroupId =
    store.prefs.recent.find((r) => r.path === path)?.groupId ?? "";
  const items: MenuItem[] = (store.prefs.recentGroups ?? []).map((g) => ({
    label: g.name,
    checked: currentGroupId === g.id,
    onSelect: () => void setDocGroup(path, g.id, { name, kind }),
  }));
  if (currentGroupId) {
    if (items.length > 0) items.push({ type: "sep" });
    items.push({
      label: "移出分组",
      onSelect: () => void setDocGroup(path, "", { name, kind }),
    });
  }
  if (items.length > 0) items.push({ type: "sep" });
  items.push({
    label: "新建分组…",
    icon: ICONS.plus,
    onSelect: () => void promptCreateScopedGroup("files", { path, name, kind }),
  });
  return items;
}

async function openWebUrlDialog(initialUrl?: string): Promise<void> {
  closePopovers();
  let prefill = initialUrl;
  if (!prefill) {
    try {
      const clip = await api.getClipboard();
      const candidate = clip.text.trim();
      if (
        candidate &&
        !/\s/.test(candidate) &&
        /^https?:\/\//i.test(candidate) &&
        normalizeInputWebUrl(candidate)
      ) {
        prefill = candidate;
      }
    } catch {
      /* ignore */
    }
  }
  void refreshWebDocs();
  openWebUrlModal({
    library: store.webDocs,
    initialUrl: prefill,
    onOpen: (req) => {
      void openWebUrl(req.url, {
        groupId: req.groupId,
        groupName: req.groupName,
        tags: req.tags,
        note: req.note,
      });
    },
    onCreateGroup: async (name, color) => {
      try {
        const res = await createWebDocGroupAndRefresh(name, color);
        return res.group;
      } catch (e) {
        toast(errMsg(e), "error");
        return null;
      }
    },
  });
}

function openEditWebDocModal(item: WebDocItem): void {
  openWebDocEditModal({
    item,
    library: store.webDocs,
    onSave: async (patch) => {
      try {
        const res = await api.updateWebDoc(patch);
        store.webDocs = res.library;
        refreshAllWebChrome();
        toast("已更新网页归类", "success");
      } catch (e) {
        toast(errMsg(e), "error");
      }
    },
    onCreateGroup: async (name, color) => {
      try {
        const res = await createWebDocGroupAndRefresh(name, color);
        return res.group;
      } catch (e) {
        toast(errMsg(e), "error");
        return null;
      }
    },
  });
}

async function openWebHistoryDialog(): Promise<void> {
  closePopovers();
  let snapshot: api.WebHistorySnapshot;
  try {
    snapshot = await api.getWebHistory();
  } catch (e) {
    toast(errMsg(e), "error");
    return;
  }
  openWebHistoryModal({
    snapshot,
    bookmarkedUrls: new Set(
      store.webDocs.items.map((it) => it.canonicalUrl)
    ),
    onOpenUrl: (url, opts) => {
      void openWebUrl(url, {
        recordToLibrary: false,
        inSplit: opts?.inSplit,
        title: opts?.title,
      });
    },
    onBookmark: (entry) => {
      const existing = store.webDocs.items.find(
        (it) => it.canonicalUrl === entry.canonicalUrl
      );
      if (existing) {
        openEditWebDocModal(existing);
        return;
      }
      void (async () => {
        try {
          const res = await api.visitWebDoc({
            url: entry.url,
            title: isPlaceholderWebTitle(entry.title, entry.url)
              ? undefined
              : entry.title,
          });
          store.webDocs = res.library;
          refreshAllWebChrome();
          if (res.item) {
            openEditWebDocModal(res.item);
          }
        } catch (e) {
          toast(errMsg(e), "error");
        }
      })();
    },
    onCopyUrl: (url) => {
      api
        .setClipboard(url)
        .then(() => toast("已复制链接", "success"))
        .catch((e) => toast(errMsg(e), "error"));
    },
    onChangeRetention: async (days) => {
      const p = await api.setPrefs({ webHistoryRetentionDays: days });
      store.prefs = p;
      return await api.getWebHistory();
    },
    onDeleteEntry: (entry) => api.deleteWebHistory({ id: entry.id }),
    onClearDay: (day) => api.deleteWebHistory({ day }),
    onClearAll: () => api.deleteWebHistory({ all: true }),
  });
}

async function openCategorizeForWebTab(tab: DocTab): Promise<void> {
  const web = tab.web;
  if (!web) return;
  let item =
    (web.docId && store.webDocs.items.find((it) => it.id === web.docId)) ||
    store.webDocs.items.find(
      (it) => it.canonicalUrl === web.canonicalUrl || it.url === web.url
    );
  if (!item) {
    try {
      const res = await api.visitWebDoc({
        url: web.url,
        title: isPlaceholderWebTitle(web.title, web.url) ? undefined : web.title,
      });
      if (!res.item) {
        toast("当前页面无法归类（可能是登录跳转页）", "info");
        return;
      }
      item = res.item;
      web.docId = item.id;
      lastRecordedCanonicalByTab.set(tab.id, item.canonicalUrl);
      lastSyncedMetaByTab.set(tab.id, {
        canonicalUrl: item.canonicalUrl,
        title: item.title || "",
      });
      store.webDocs = res.library;
      refreshAllWebChrome();
    } catch (e) {
      toast(errMsg(e), "error");
      return;
    }
  }
  openEditWebDocModal(item);
}

/* ---- excerpt to document workflow ---- */

let excerptMenuSyncTimer = 0;
let lastExcerptMenuKey = "";

function syncNativeExcerptMenuNow(): void {
  if (EMBED_MODE) return;
  const activeTab = getActiveTab();
  const targets = buildExcerptTargets({
    tabs: store.tabs,
    panes: store.panes,
    activePane: store.activePane,
    recent: store.prefs.recent,
    prefs: store.prefs,
    sourceTabId: activeTab?.doc?.kind === "web" ? activeTab.id : undefined,
  });
  const spec = buildNativeExcerptMenuSpec(
    targets,
    Boolean(store.prefs.excerptPlainText)
  );
  const key = JSON.stringify(spec);
  if (key === lastExcerptMenuKey) return;
  lastExcerptMenuKey = key;
  api.webTabSetExcerptMenu(spec).catch(() => {});
}

function scheduleSyncNativeExcerptMenu(): void {
  if (EMBED_MODE) return;
  window.clearTimeout(excerptMenuSyncTimer);
  excerptMenuSyncTimer = window.setTimeout(() => {
    excerptMenuSyncTimer = 0;
    syncNativeExcerptMenuNow();
  }, 80);
}

function serializeSelectionHtml(containerRoot?: HTMLElement | null): string {
  const sel = document.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return "";
  const range = sel.getRangeAt(0);
  if (containerRoot && !containerRoot.contains(range.commonAncestorContainer)) {
    return "";
  }
  const div = document.createElement("div");
  div.appendChild(range.cloneContents());
  for (const el of div.querySelectorAll("script, style, noscript")) {
    el.remove();
  }
  const html = div.innerHTML;
  return html.length > 200_000 ? html.slice(0, 200_000) : html;
}

function captureLocalTabSelection(
  tab: DocTab,
  rt: PaneRuntime
): { text: string; html?: string } | null {
  if (!tab.doc || tab.doc.kind === "web") return null;
  if (tab.doc.kind === "md") {
    const raw = rt.md?.getSelection() ?? "";
    const text = sanitizePaperClipboardText(raw);
    const html =
      !rt.md?.isSourceFocused() && !rt.md?.isSourceMode()
        ? serializeSelectionHtml(rt.bodyEl)
        : undefined;
    return { text, html: html || undefined };
  }
  if (tab.doc.kind === "docx") {
    const sel = document.getSelection();
    const raw =
      sel && !sel.isCollapsed && rt.bodyEl.contains(sel.anchorNode)
        ? sel.toString()
        : "";
    const text = sanitizePaperClipboardText(raw);
    const html = text ? serializeSelectionHtml(rt.bodyEl) : undefined;
    return { text, html: html || undefined };
  }
  if (tab.doc.kind === "text") {
    const text = rt.text?.getSelection() ?? "";
    return { text };
  }
  if (tab.doc.kind === "xlsx" || tab.doc.kind === "csv") {
    const f = editField();
    if (f && rt.bodyEl.contains(f)) {
      const start = f.selectionStart ?? 0;
      const end = f.selectionEnd ?? 0;
      return { text: f.value.slice(start, end) };
    }
    const tsv = rt.sheet ? (selectionTSV(rt.sheet.inst) ?? "") : "";
    return { text: tsv };
  }
  return { text: "" };
}

function buildSourceForTab(tab: DocTab): ExcerptSource {
  if (tab.doc?.kind === "web") {
    return {
      kind: "web",
      url: tab.web?.url ?? tab.doc.path ?? "",
      title: tab.web?.title || tab.doc.name || "",
      tabId: tab.id,
    };
  }
  return {
    kind: "doc",
    name: tab.doc?.name ?? "未命名",
    path: tab.doc?.path ?? "",
    docKind: tab.doc?.kind ?? "text",
    lang: tab.doc?.lang,
    tabId: tab.id,
  };
}

async function toggleExcerptPlainPref(
  explicitNext?: boolean,
  silent = false
): Promise<void> {
  const nextPlain = explicitNext ?? !Boolean(store.prefs.excerptPlainText);
  store.prefs.excerptPlainText = nextPlain;
  scheduleSyncNativeExcerptMenu();
  if (!silent) {
    toast(
      nextPlain ? "已切换为仅纯文本摘抄" : "已开启附带来源出处",
      "info",
      2200
    );
  }
  try {
    store.prefs = await api.setPrefs({ excerptPlainText: nextPlain });
    scheduleSyncNativeExcerptMenu();
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

async function toggleExcerptPlainPrefFromModal(nextPlain: boolean): Promise<void> {
  await toggleExcerptPlainPref(nextPlain, true);
}

function validateExcerptBookPath(path?: string): string | null {
  if (!path) return null;
  if (!isWritableExcerptDoc("", path)) {
    toast("仅支持 .md、.docx 或 .txt 格式作为默认摘抄本", "error");
    return null;
  }
  return path;
}

async function pickExistingExcerptBookPath(): Promise<string | null> {
  const r = await api.dialogPick();
  if (r.cancelled) return null;
  return validateExcerptBookPath(r.path);
}

async function saveAsExcerptBookPath(): Promise<string | null> {
  const r = await api.saveAs("摘抄本.md");
  if ("cancelled" in r) return null;
  return validateExcerptBookPath(r.path);
}

async function applyExcerptBookPath(path: string): Promise<void> {
  store.prefs = await api.setPrefs({ excerptBookPath: path });
  scheduleSyncNativeExcerptMenu();
}

function openExcerptModalForPayload(
  initialPayload: ExcerptPayload,
  sourceTab?: DocTab
): void {
  const computeModalState = (): ExcerptBookUpdateResult => {
    const targets = buildExcerptTargets({
      tabs: store.tabs,
      panes: store.panes,
      activePane: store.activePane,
      recent: store.prefs.recent,
      prefs: store.prefs,
      sourceTabId: sourceTab?.id,
      sourcePath: sourceTab?.doc?.kind !== "web" ? sourceTab?.doc?.path : undefined,
    });
    return {
      targets,
      hasCustomBook: Boolean(store.prefs.excerptBookPath?.trim()),
    };
  };

  const state = computeModalState();
  openExcerptModal({
    payload: initialPayload,
    targets: state.targets,
    plainText: Boolean(store.prefs.excerptPlainText),
    hasCustomBook: state.hasCustomBook,
    onSelectTarget: (target, plain, p) => executeExcerptToTarget(p, target, plain),
    onCreateNew: (kind, plain, p) => executeExcerptToNewDoc(p, kind, plain),
    onTogglePlainText: (nextPlain) => toggleExcerptPlainPrefFromModal(nextPlain),
    onReadClipboard: async () => {
      try {
        const { text } = await api.getClipboard();
        if (!text.trim()) return null;
        return { ...initialPayload, text, html: undefined };
      } catch {
        return null;
      }
    },
    onPickExistingExcerptBook: async () => {
      try {
        const p = await pickExistingExcerptBookPath();
        if (!p) return null;
        await applyExcerptBookPath(p);
        return computeModalState();
      } catch (e) {
        toast(errMsg(e), "error");
        return null;
      }
    },
    onChangeExcerptBook: async () => {
      try {
        const p = await saveAsExcerptBookPath();
        if (!p) return null;
        await applyExcerptBookPath(p);
        return computeModalState();
      } catch (e) {
        toast(errMsg(e), "error");
        return null;
      }
    },
    onResetExcerptBook: async () => {
      try {
        await applyExcerptBookPath("");
        return computeModalState();
      } catch (e) {
        toast(errMsg(e), "error");
        return null;
      }
    },
  });
}

async function openExcerptPickerForWebTab(tab: DocTab): Promise<void> {
  if (!tab.web) return;
  let text = "";
  let html: string | undefined;
  let url = tab.web.url || tab.doc?.path || "";
  let title = tab.web.title || tab.doc?.name || "";
  try {
    const sel = await api.webTabCaptureSelection(tab.id, true);
    text = sel.text ?? "";
    html = sel.html || undefined;
    if (sel.url) url = sel.url;
    if (sel.title) title = sel.title;
  } catch {
    /* empty fallback lets user click "从剪贴板读取" in modal */
  }
  const payload: ExcerptPayload = {
    text,
    html,
    source: {
      kind: "web",
      url,
      title,
      tabId: tab.id,
    },
  };
  openExcerptModalForPayload(payload, tab);
}

function triggerExcerptFromActiveTab(): void {
  const tab = getActiveTab();
  if (!tab?.doc) return;
  if (tab.doc.kind === "web") {
    void openExcerptPickerForWebTab(tab);
    return;
  }
  const sel = captureLocalTabSelection(tab, activePaneRt());
  if (!sel || !sel.text.trim()) {
    toast("请先选中要摘抄的文本", "info");
    return;
  }
  openExcerptModalForPayload(
    {
      text: sel.text,
      html: sel.html,
      source: buildSourceForTab(tab),
    },
    tab
  );
}

async function handleNativeWebTabExcerpt(
  ev: Extract<WebTabEvent, { type: "excerpt" }>
): Promise<void> {
  const sourceTab = findTabById(ev.tabId);
  const payload: ExcerptPayload = {
    text: ev.text,
    html: ev.html || undefined,
    source: {
      kind: "web",
      url: ev.url || sourceTab?.web?.url || "",
      title: ev.title || sourceTab?.web?.title || sourceTab?.doc?.name || "",
      tabId: ev.tabId,
    },
  };
  const plainText = Boolean(store.prefs.excerptPlainText);

  if (ev.action === "picker" || !ev.text.trim()) {
    openExcerptModalForPayload(payload, sourceTab);
    return;
  }
  if (ev.action === "new-md") {
    executeExcerptToNewDoc(payload, "md", plainText);
    return;
  }
  if (ev.action === "tab" && ev.tabTargetId) {
    const targetTab = findTabById(ev.tabTargetId);
    const targetKind = targetTab?.doc
      ? isWritableExcerptDoc(
          targetTab.doc.kind,
          targetTab.doc.path || targetTab.doc.name,
          targetTab.doc.lang
        )
      : null;
    if (targetTab && targetKind) {
      const oppositeIdx: 0 | 1 = store.activePane === 0 ? 1 : 0;
      const target: ExcerptTarget = {
        id: `tab:${targetTab.id}`,
        kind: "tab",
        docKind: targetKind,
        label: targetTab.doc?.name || "未命名",
        tabId: targetTab.id,
        path: targetTab.doc?.path || undefined,
        isOppositeSplit: isSplit() && store.panes[oppositeIdx] === targetTab.id,
      };
      await executeExcerptToTarget(payload, target, plainText);
      return;
    }
    if (ev.path) {
      const diskKind = isWritableExcerptDoc("", ev.path);
      if (diskKind) {
        await executeExcerptToTarget(
          payload,
          {
            id: `recent:${ev.path}`,
            kind: "recent",
            docKind: diskKind,
            label: ev.path,
            path: ev.path,
          },
          plainText
        );
        return;
      }
    }
    openExcerptModalForPayload(payload, sourceTab);
    return;
  }
  if (ev.action === "default-book") {
    const bookPath = ev.path || effectiveExcerptBookPath(store.prefs);
    if (!bookPath) {
      openExcerptModalForPayload(payload, sourceTab);
      return;
    }
    const bookKind = isWritableExcerptDoc("", bookPath) ?? "md";
    await executeExcerptToTarget(
      payload,
      {
        id: `default-book:${bookPath}`,
        kind: "default-book",
        docKind: bookKind,
        label: bookPath,
        path: bookPath,
        isDefaultBook: true,
        createIfMissing: true,
      },
      plainText
    );
    return;
  }
  if (ev.action === "recent" && ev.path) {
    const recentKind = isWritableExcerptDoc("", ev.path);
    if (!recentKind) {
      openExcerptModalForPayload(payload, sourceTab);
      return;
    }
    await executeExcerptToTarget(
      payload,
      {
        id: `recent:${ev.path}`,
        kind: "recent",
        docKind: recentKind,
        label: ev.path,
        path: ev.path,
      },
      plainText
    );
    return;
  }
  openExcerptModalForPayload(payload, sourceTab);
}

async function executeExcerptToTarget(
  payload: ExcerptPayload,
  target: ExcerptTarget,
  plainText: boolean
): Promise<void> {
  const openTab =
    (target.tabId ? findTabById(target.tabId) : undefined) ??
    (target.path ? findTabByPath(target.path) : undefined);

  if (openTab?.doc) {
    const docKind = isWritableExcerptDoc(
      openTab.doc.kind,
      openTab.doc.path || openTab.doc.name,
      openTab.doc.lang
    );
    if (!docKind) {
      toast("目标文档格式不支持摘抄写入", "error");
      return;
    }
    const formatted = formatExcerptForTarget(payload, docKind, { plainText });
    const targetRt = findPaneRtByTabId(openTab.id);
    const prevDirty = openTab.dirty;
    let undoFn: () => void;

    if (targetRt) {
      let undoHandle: { undo: () => void } | null = null;
      if (docKind === "md") {
        if (!targetRt.md) {
          toast("目标 Markdown 编辑器未就绪", "error");
          return;
        }
        undoHandle = targetRt.md.appendMarkdown(formatted.markdown ?? "");
      } else if (docKind === "docx") {
        if (!targetRt.docx) {
          toast("目标 Word 编辑器未就绪", "error");
          return;
        }
        undoHandle = targetRt.docx.appendBlocks(formatted.blocks ?? []);
      } else {
        if (!targetRt.text) {
          toast("目标文本编辑器未就绪", "error");
          return;
        }
        undoHandle = targetRt.text.appendText(formatted.text ?? "");
        if (undoHandle === null) {
          toast("目标文档当前为只读模式，无法摘抄写入", "error");
          return;
        }
      }
      markTabDirty(openTab, targetRt.idx);

      let undone = false;
      undoFn = () => {
        if (undone) return;
        undone = true;
        if (!findTabById(openTab.id)) return;
        if (findPaneRtByTabId(openTab.id) === targetRt) {
          undoHandle?.undo();
          if (!prevDirty) clearTabDirty(openTab, targetRt.idx);
          toast(`已撤销对 ${openTab.doc?.name ?? "文档"} 的摘抄`, "info");
        } else {
          switchDocTab(openTab.id);
          toast("标签页已切换，请在编辑器中按 ⌘Z 撤销", "info");
        }
      };
    } else {
      let restoreSnapshot: () => void;
      if (docKind === "md") {
        const prevMd = openTab.doc.markdown ?? "";
        openTab.doc.markdown = joinTextWithBlankLine(
          prevMd,
          formatted.markdown ?? ""
        );
        restoreSnapshot = () => {
          if (openTab.doc) openTab.doc.markdown = prevMd;
        };
      } else if (docKind === "txt") {
        const prevText = openTab.doc.text ?? "";
        openTab.doc.text = joinTextWithBlankLine(prevText, formatted.text ?? "");
        restoreSnapshot = () => {
          if (openTab.doc) openTab.doc.text = prevText;
        };
      } else {
        const prevBlocks = openTab.doc.blocks ?? [];
        const newBlocks = formatted.blocks ?? [];
        const isSingleBlank =
          prevBlocks.length === 1 &&
          prevBlocks[0]?.type !== "table" &&
          !prevBlocks[0]?.hr &&
          !(prevBlocks[0]?.text ?? "").replace(/\u200B/g, "").trim() &&
          !(prevBlocks[0]?.segs ?? []).some(
            (s) => s.t.replace(/\u200B/g, "").trim() !== ""
          );
        openTab.doc.blocks =
          isSingleBlank && newBlocks.length > 0
            ? [...newBlocks]
            : [...prevBlocks, ...newBlocks];
        restoreSnapshot = () => {
          if (openTab.doc) openTab.doc.blocks = prevBlocks;
        };
      }
      markTabDirty(openTab);

      let undone = false;
      undoFn = () => {
        if (undone) return;
        undone = true;
        if (!findTabById(openTab.id) || !openTab.doc) return;
        if (findPaneRtByTabId(openTab.id)) {
          switchDocTab(openTab.id);
          toast("标签页已切换，请在编辑器中按 ⌘Z 撤销", "info");
          return;
        }
        restoreSnapshot();
        if (!prevDirty) clearTabDirty(openTab);
        toast(`已撤销对 ${openTab.doc.name} 的摘抄`, "info");
      };
    }

    const oppositeIdx: 0 | 1 = store.activePane === 0 ? 1 : 0;
    if (isSplit() && store.panes[oppositeIdx] === openTab.id) {
      const sideLabel = store.activePane === 0 ? "右侧" : "左侧";
      toast(`已摘抄到${sideLabel} ${openTab.doc.name}`, "success", 4500, [
        { label: "撤销", onClick: undoFn },
      ]);
    } else {
      toast(`已摘抄到 ${openTab.doc.name}`, "success", 5200, [
        { label: "查看", onClick: () => switchDocTab(openTab.id) },
        { label: "撤销", onClick: undoFn },
      ]);
    }
    return;
  }

  if (!target.path) {
    toast("目标文档路径无效", "error");
    return;
  }

  const formatted = formatExcerptForTarget(payload, target.docKind, { plainText });
  try {
    const res = await api.excerptAppend({
      path: target.path,
      createIfMissing: Boolean(
        target.createIfMissing || target.kind === "default-book"
      ),
      ...formatted,
    });
    void refreshPrefs();
    toast(`已摘抄到 ${res.name}`, "success", 5200, [
      {
        label: "打开",
        onClick: () => {
          void api
            .open(res.path)
            .then((doc) => {
              openDocInTab(doc);
              void refreshPrefs();
            })
            .catch((e) => toast(errMsg(e), "error"));
        },
      },
      {
        label: "撤销",
        onClick: () => {
          const nowOpen = findTabByPath(res.path);
          if (nowOpen) {
            toast("文件已在标签页打开，请在编辑器中撤销", "info");
            return;
          }
          void api
            .excerptUndo(res.undoToken)
            .then(() => {
              void refreshPrefs();
              toast(`已撤销对 ${res.name} 的摘抄`, "info");
            })
            .catch((e) => toast(errMsg(e), "error"));
        },
      },
    ]);
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

function executeExcerptToNewDoc(
  payload: ExcerptPayload,
  kind: WritableExcerptKind,
  plainText: boolean
): void {
  const formatted = formatExcerptForTarget(payload, kind, { plainText });
  const name = uniqueUntitledName(kind);
  const doc: Doc =
    kind === "md"
      ? { kind: "md", name, path: "", markdown: formatted.markdown ?? "" }
      : kind === "docx"
        ? {
            kind: "docx",
            name,
            path: "",
            blocks: formatted.blocks ?? [{ orig: -1, type: "p", text: "" }],
          }
        : {
            kind: "text",
            name,
            path: "",
            text: formatted.text ?? "",
            lang: "txt",
            eol: "lf",
          };
  openDocInTab(doc);
  const t = getActiveTab();
  if (t) markTabDirty(t, store.activePane);
  if (kind === "md") activeMd()?.focus();
  else if (kind === "docx") activeDocx()?.focus();
  else activeText()?.focus();
  toast(`已新建 ${name} 并写入摘抄`, "success");
}

function iconForWritableExcerptKind(kind: WritableExcerptKind): string {
  if (kind === "md") return ICONS.md;
  if (kind === "docx") return ICONS.doc;
  return ICONS.codeFile;
}

function buildLocalExcerptMenuItems(
  sourceTab: DocTab,
  selText: string,
  selHtml?: string
): MenuItem[] {
  if (!selText.trim()) return [];
  const payload: ExcerptPayload = {
    text: selText,
    html: selHtml || undefined,
    source: buildSourceForTab(sourceTab),
  };
  const targets = buildExcerptTargets({
    tabs: store.tabs,
    panes: store.panes,
    activePane: store.activePane,
    recent: store.prefs.recent,
    prefs: store.prefs,
    sourceTabId: sourceTab.id,
    sourcePath: sourceTab.doc?.path,
  });
  const plainText = Boolean(store.prefs.excerptPlainText);
  const openTargets = targets.filter((t) => t.kind === "tab");
  const bookTargets = targets.filter((t) => t.kind === "default-book");
  const recentTargets = targets.filter((t) => t.kind === "recent").slice(0, 6);

  const children: MenuItem[] = [];
  for (const t of openTargets) {
    children.push({
      label: t.badge ? `${t.label}（${t.badge}）` : t.label,
      icon: iconForWritableExcerptKind(t.docKind),
      title: t.path,
      onSelect: () => {
        void executeExcerptToTarget(payload, t, Boolean(store.prefs.excerptPlainText));
      },
    });
  }
  if (openTargets.length > 0 && (bookTargets.length > 0 || recentTargets.length > 0)) {
    children.push({ type: "sep" });
  }
  for (const t of bookTargets) {
    children.push({
      label: t.badge ? `${t.label}（${t.badge}）` : t.label,
      icon: iconForWritableExcerptKind(t.docKind),
      title: t.path,
      onSelect: () => {
        void executeExcerptToTarget(payload, t, Boolean(store.prefs.excerptPlainText));
      },
    });
  }
  if (bookTargets.length > 0 && recentTargets.length > 0) {
    children.push({ type: "sep" });
  }
  for (const t of recentTargets) {
    children.push({
      label: t.label,
      icon: iconForWritableExcerptKind(t.docKind),
      title: t.path,
      onSelect: () => {
        void executeExcerptToTarget(payload, t, Boolean(store.prefs.excerptPlainText));
      },
    });
  }
  if (openTargets.length > 0 || bookTargets.length > 0 || recentTargets.length > 0) {
    children.push({ type: "sep" });
  }
  children.push(
    {
      label: "新建 Markdown 并写入",
      icon: ICONS.md,
      onSelect: () => {
        executeExcerptToNewDoc(payload, "md", plainText);
      },
    },
    {
      label: "更多目标…",
      icon: ICONS.excerpt,
      onSelect: () => {
        openExcerptModalForPayload(payload, sourceTab);
      },
    },
    { type: "sep" },
    {
      label: "附带来源出处",
      checked: !store.prefs.excerptPlainText,
      onSelect: () => {
        void toggleExcerptPlainPref();
      },
    }
  );

  return [{ type: "sep" }, { label: "摘抄到", icon: ICONS.excerpt, children }];
}

const webDocsSidebar = createWebDocsSidebar({
  containerEl: sbWebPaneEl,
  onOpenUrl: (url, opts) =>
    void openWebUrl(url, { inSplit: opts?.inSplit, title: opts?.title }),
  onOpenNewUrlModal: () => void openWebUrlDialog(),
  onCreateGroup: async (name, color) => {
    try {
      const res = await createWebDocGroupAndRefresh(name, color);
      toast(`已创建分组“${res.group.name}”`, "success");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  },
  onRenameGroup: async (group, name) => {
    try {
      await renameWebDocGroupAndRefresh(group.id, name);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  },
  onRecolorGroup: async (group, color) => {
    await recolorScopedGroup("web", group, color);
  },
  onDeleteGroup: async (group) => {
    await confirmDeleteScopedGroup("web", group);
  },
  onEditItem: (item) => openEditWebDocModal(item),
  onTogglePin: async (item) => {
    try {
      const res = await api.updateWebDoc({ id: item.id, pinned: !item.pinned });
      store.webDocs = res.library;
      refreshAllWebChrome();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  },
  onDeleteItem: async (item) => {
    try {
      store.webDocs = await api.deleteWebDoc({ id: item.id });
      refreshAllWebChrome();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  },
  onClearHistory: async () => {
    const resDlg = await confirmDialog({
      title: "清空未归类历史",
      message: "仅清理未分组、未置顶、无标签且无备注的浏览留痕，已归类文档会完整保留。",
      confirmLabel: "清空",
      cancelLabel: "取消",
      danger: true,
    });
    if (resDlg !== "confirm") return;
    try {
      store.webDocs = await api.deleteWebDoc({ clearHistory: true });
      refreshAllWebChrome();
      toast("已清空未归类浏览历史", "info");
    } catch (e) {
      toast(errMsg(e), "error");
    }
  },
  onCopyUrl: (url) => {
    api
      .setClipboard(url)
      .then(() => toast("已复制链接", "success"))
      .catch((e) => toast(errMsg(e), "error"));
  },
  onOpenExternal: (url) => {
    void openExternalUrl(url);
  },
  onRefresh: () => refreshWebDocs(),
});

/* ---- sheet tabs ---- */

function renderSheetTabs(rt: PaneRuntime, tab: DocTab): void {
  const tabsEl = rt.tabsEl;
  tabsEl.innerHTML = "";
  const d = tab.doc;
  if (!d || (d.kind !== "xlsx" && d.kind !== "csv")) return;
  const multi = d.kind === "xlsx";
  (d.sheets ?? []).forEach((s, i) => {
    const t = document.createElement("div");
    t.className = "tab" + (i === tab.sheetIdx ? " active" : "");
    t.onclick = () => {
      if (i !== tab.sheetIdx) switchPaneSheet(rt, tab, i);
    };
    const label = document.createElement("span");
    label.className = "tab-label";
    label.textContent = sheetLabel(s, i);
    if (multi) {
      label.ondblclick = (e) => {
        e.stopPropagation();
        renameSheetTab(rt, tab, t, s);
      };
    }
    t.appendChild(label);

    if (multi) {
      t.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isSplit() && store.activePane !== rt.idx) focusPane(rt.idx);
        const canDelete = (d.sheets?.length ?? 0) > 1;
        openMenu({ x: e.clientX, y: e.clientY }, [
          {
            label: "重命名",
            icon: ICONS.edit,
            onSelect: () => {
              if (i !== tab.sheetIdx) switchPaneSheet(rt, tab, i);
              const tabEl = tabsEl.querySelectorAll<HTMLElement>(".tab")[i];
              if (tabEl) renameSheetTab(rt, tab, tabEl, s);
            },
          },
          {
            label: "复制工作表",
            icon: ICONS.copy,
            onSelect: () => duplicatePaneSheet(rt, tab, i),
          },
          { type: "sep" },
          {
            label: "删除工作表",
            icon: ICONS.trash,
            danger: true,
            disabled: !canDelete,
            onSelect: () => void deletePaneSheet(rt, tab, i),
          },
        ]);
      };
    }

    if (multi && (d.sheets?.length ?? 0) > 1) {
      const x = document.createElement("span");
      x.className = "tab-x";
      x.innerHTML = ICONS.close;
      x.title = "删除工作表";
      x.onclick = (e) => {
        e.stopPropagation();
        void deletePaneSheet(rt, tab, i);
      };
      t.appendChild(x);
    }
    tabsEl.appendChild(t);
  });

  if (multi) {
    const add = document.createElement("button");
    if (rt.idx === 0) add.id = "tab-add";
    add.className = "tab-add";
    add.type = "button";
    add.innerHTML = ICONS.plus;
    add.dataset.tip = "新建工作表";
    add.setAttribute("aria-label", "新建工作表");
    add.onclick = () => addPaneSheet(rt, tab);
    tabsEl.appendChild(add);
  }
}

function renameSheetTab(
  rt: PaneRuntime,
  tab: DocTab,
  tabEl: HTMLElement,
  s: Sheet
): void {
  const label = tabEl.querySelector(".tab-label") as HTMLElement | null;
  if (!label) return;
  const cur = s.newName || s.name;
  const input = document.createElement("input");
  input.className = "tab-edit";
  input.value = cur;
  label.replaceWith(input);
  input.focus();
  input.select();
  const taken = new Set(
    (tab.doc?.sheets ?? []).filter((o) => o !== s).map((o) => o.newName || o.name)
  );
  let done = false;
  const commit = (save: boolean): void => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v && v !== cur) {
      if (taken.has(v)) toast("工作表名称已存在", "error");
      else {
        s.newName = v === s.name ? undefined : v;
        markTabDirty(tab, rt.idx);
      }
    }
    renderSheetTabs(rt, tab);
    if (rt.idx === store.activePane) updateSheetStatus();
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Enter") commit(true);
    else if (e.key === "Escape") commit(false);
  };
  input.onblur = () => commit(true);
  input.onclick = (e) => e.stopPropagation();
}

function uniqueSheetName(doc: Doc, prefix = "Sheet"): string {
  const taken = new Set((doc.sheets ?? []).map((s) => s.newName || s.name));
  if (prefix !== "Sheet" && !taken.has(prefix)) return prefix;
  for (let n = 1; ; n++) {
    const name = prefix === "Sheet" ? `Sheet${n}` : `${prefix} ${n}`;
    if (!taken.has(name)) return name;
  }
}

const emptyGrid = (rows: number, cols: number) =>
  Array.from({ length: rows }, () => Array.from({ length: cols }, () => ""));

function addPaneSheet(rt: PaneRuntime, tab: DocTab): void {
  const d = tab.doc;
  if (!d || d.kind !== "xlsx") return;
  d.sheets!.push({ name: "", newName: uniqueSheetName(d), cells: [] });
  tab.sheetData.push(emptyGrid(50, 10));
  tab.sheetStyle.push(
    Array.from({ length: 50 }, () => Array.from({ length: 10 }, () => undefined))
  );
  tab.sheetMerges.push([]);
  tab.sheetWidths.push([]);
  tab.sheetFreeze.push({ row: 0, col: 0 });
  tab.sheetPage.push(0);
  markTabDirty(tab, rt.idx);
  renderSheetTabs(rt, tab);
  switchPaneSheet(rt, tab, d.sheets!.length - 1);
}

function duplicatePaneSheet(rt: PaneRuntime, tab: DocTab, i: number): void {
  const d = tab.doc;
  if (!d || d.kind !== "xlsx") return;
  if (rt.sheet && i === tab.sheetIdx) rt.sheet.sync();
  const srcSheet = d.sheets?.[i];
  if (!srcSheet) return;
  const baseNameStr = sheetLabel(srcSheet, i);
  const newName = uniqueSheetName(d, `${baseNameStr} 副本`);

  const dataCopy = (tab.sheetData[i] ?? [[]]).map((r) => r.slice());
  const styleCopy = (tab.sheetStyle[i] ?? []).map((r) =>
    r.map((c) => (c ? { ...c } : undefined))
  );
  const mergesCopy = (tab.sheetMerges[i] ?? []).map((m) => ({ ...m }));
  const widthsCopy = (tab.sheetWidths[i] ?? []).slice();
  const freezeCopy = { ...(tab.sheetFreeze[i] ?? { row: 0, col: 0 }) };

  const insertAt = i + 1;
  d.sheets!.splice(insertAt, 0, {
    name: "",
    newName,
    cells: [],
    merges: mergesCopy,
    colWidths: widthsCopy.length ? widthsCopy : undefined,
    freezeCol: freezeCopy.col || undefined,
    freezeRow: freezeCopy.row || undefined,
  });
  tab.sheetData.splice(insertAt, 0, dataCopy);
  tab.sheetStyle.splice(insertAt, 0, styleCopy);
  tab.sheetMerges.splice(insertAt, 0, mergesCopy);
  tab.sheetWidths.splice(insertAt, 0, widthsCopy);
  tab.sheetFreeze.splice(insertAt, 0, freezeCopy);
  tab.sheetPage.splice(insertAt, 0, 0);

  markTabDirty(tab, rt.idx);
  renderSheetTabs(rt, tab);
  switchPaneSheet(rt, tab, insertAt);
  toast(`已复制为 ${newName}`, "success");
}

async function deletePaneSheet(
  rt: PaneRuntime,
  tab: DocTab,
  i: number
): Promise<void> {
  const d = tab.doc;
  if (!d || d.kind !== "xlsx") return;
  if ((d.sheets?.length ?? 0) <= 1) {
    toast("最后一个工作表不能删除", "error");
    return;
  }
  const name = sheetLabel(d.sheets![i]!, i);
  const res = await confirmDialog({
    title: "删除工作表",
    message: `确定删除工作表“${name}”吗？此操作无法撤销。`,
    confirmLabel: "删除",
    danger: true,
  });
  if (res !== "confirm") return;

  const liveRt = findPaneRtByTabId(tab.id) ?? rt;
  if (liveRt.sheet) {
    liveRt.sheet.destroy();
    liveRt.sheet = null;
  }
  d.sheets!.splice(i, 1);
  tab.sheetData.splice(i, 1);
  tab.sheetStyle.splice(i, 1);
  tab.sheetMerges.splice(i, 1);
  tab.sheetWidths.splice(i, 1);
  tab.sheetFreeze.splice(i, 1);
  tab.sheetPage.splice(i, 1);
  markTabDirty(tab, liveRt.idx);
  toast(`已删除 ${name}`, "info");
  const nextIdx =
    i < tab.sheetIdx
      ? tab.sheetIdx - 1
      : i === tab.sheetIdx
        ? Math.min(i, d.sheets!.length - 1)
        : tab.sheetIdx;
  renderSheetTabs(liveRt, tab);
  switchPaneSheet(liveRt, tab, nextIdx);
}

/* ---- pane lifecycle & split reconciliation ---- */

function makeSheetHooks(rt: PaneRuntime, tab: DocTab): SheetHooks {
  return {
    onMutate: () => {
      markTabDirty(tab, rt.idx);
      if (rt.idx === store.activePane) scheduleSheetStatus();
    },
    onSelect: (x1, y1, x2, y2) => handlePaneSelect(rt, tab, x1, y1, x2, y2),
    onStyleSync: () => {
      if (rt.idx === store.activePane) syncFmtButtons();
    },
    onCopy: () => {
      if (!rt.sheet) return;
      const tsv = selectionTSV(rt.sheet.inst);
      if (tsv !== null) {
        api.setClipboard(tsv).catch((e) => toast(errMsg(e), "error"));
      }
    },
    onCut: () => {
      if (!rt.sheet) return;
      const tsv = selectionTSV(rt.sheet.inst);
      if (tsv !== null) {
        api
          .setClipboard(tsv)
          .then(() => {
            if (rt.sheet) clearSelection(rt.sheet.inst);
          })
          .catch((e) => toast(errMsg(e), "error"));
      }
    },
    onPaste: () => {
      if (!rt.sheet) return;
      api
        .getClipboard()
        .then(({ text }) => {
          if (rt.sheet) pasteTSV(rt.sheet.inst, text);
        })
        .catch((e) => toast(errMsg(e), "error"));
    },
    onMergeToggle: () => toggleMerge(rt, tab),
    onClearFormat: () => clearFormat(rt, tab),
  };
}

function snapshotPane(rt: PaneRuntime): void {
  if (!rt.mountedTabId) return;
  const tab = findTabById(rt.mountedTabId);
  if (rt.docx && tab?.doc?.kind === "docx") {
    tab.doc.blocks = rt.docx.collect();
    const sc = rt.bodyEl.querySelector<HTMLElement>(".docx-scroll");
    tab.scrollTop = sc?.scrollTop ?? 0;
  }
  if (rt.md && tab?.doc?.kind === "md") {
    tab.doc.markdown = rt.md.collect();
    tab.scrollTop = rt.md.getScrollTop();
  }
  if (rt.text && tab?.doc?.kind === "text") {
    tab.doc.text = rt.text.collect();
    tab.doc.lang = rt.text.getState().lang;
    tab.scrollTop = rt.text.getScrollTop();
  }
  if (rt.sheet) {
    rt.sheet.sync();
    if (tab) {
      const jc = rt.bodyEl.querySelector<HTMLElement>(".jexcel_content");
      tab.scrollTop = jc?.scrollTop ?? 0;
      tab.scrollLeft = jc?.scrollLeft ?? 0;
    }
  }
}

function snapshotAllMounted(): void {
  snapshotPane(panesRt[0]);
  snapshotPane(panesRt[1]);
}

function teardownPane(rt: PaneRuntime, opts?: { skipSync?: boolean }): void {
  if (rt.idx === store.activePane) cancelPainters();
  webTabMgr.unmount(rt.idx);
  if (rt.sheet) {
    rt.sheet.destroy(opts);
    rt.sheet = null;
  }
  if (rt.docx) {
    rt.docx.destroy();
    rt.docx = null;
  }
  if (rt.md) {
    if (rt.mountedTabId) {
      const mountedTab = findTabById(rt.mountedTabId);
      if (mountedTab?.doc?.kind === "md" && mountedTab.doc.markdown === undefined) {
        mountedTab.doc.markdown = rt.md.collect();
      }
    }
    rt.md.destroy();
    rt.md = null;
  }
  if (rt.text) {
    rt.text.destroy();
    rt.text = null;
  }
  rt.sel = null;
  rt.docxStats = null;
  rt.docxState = null;
  rt.docxOutline = null;
  rt.mdStats = null;
  rt.mdState = null;
  rt.mdOutline = null;
  rt.textStats = null;
  rt.textState = null;
  rt.textOutline = null;
  rt.mountedTabId = null;
  rt.mountedDocRef = null;
  rt.mountedSheetIdx = 0;
  rt.bodyEl.innerHTML = "";
  rt.tabsEl.innerHTML = "";
  syncPaperSelectionHighlight();
}

function renderWelcomeInto(container: HTMLElement, paneIdx: 0 | 1): void {
  const focusIfSplit = (): void => {
    if (isSplit() && store.activePane !== paneIdx) {
      setActivePane(paneIdx);
    }
  };
  renderWelcome(container, {
    recent: store.prefs.recent,
    recentFolders: store.prefs.recentFolders,
    docGroups: store.prefs.recentGroups ?? [],
    folderGroups: store.prefs.recentFolderGroups ?? [],
    webDocs: store.webDocs.items,
    webGroups: store.webDocs.groups,
    onOpen: () => {
      focusIfSplit();
      void openDialog();
    },
    onOpenFolder: () => {
      focusIfSplit();
      void openFolderDialog();
    },
    onOpenWebUrl: () => {
      focusIfSplit();
      void openWebUrlDialog();
    },
    onOpenWebSidebar: () => {
      focusIfSplit();
      store.sidebarMode = "web";
      store.folderSidebarOpen = true;
      void refreshWebDocs();
      applySidebarLayout();
      persistSidebarPrefs({ sidebarOpen: true, sidebarMode: "web" });
      requestAnimationFrame(() => webDocsSidebar.focusSearch());
    },
    onNew: () => openNewDocPicker(paneIdx),
    onOpenRecent: (path) => {
      focusIfSplit();
      void openRecentFile(path);
    },
    onOpenRecentFolder: (path) => {
      focusIfSplit();
      void openFolderPath(path);
    },
    onOpenWebDoc: (url) => {
      focusIfSplit();
      void openWebUrl(url);
    },
    onEditWebDoc: (item) => openEditWebDocModal(item),
    onRemoveWebDoc: (id) => {
      void api
        .deleteWebDoc({ id })
        .then((lib) => {
          store.webDocs = lib;
          refreshAllWebChrome();
        })
        .catch((e) => toast(errMsg(e), "error"));
    },
    onClearWebHistory: () => {
      void api
        .deleteWebDoc({ clearHistory: true })
        .then((lib) => {
          store.webDocs = lib;
          refreshAllWebChrome();
          toast("已清空未归类网页", "info");
        })
        .catch((e) => toast(errMsg(e), "error"));
    },
    onOpenExternalWebDoc: (url) => {
      void openExternalUrl(url);
    },
    onRevealRecent: (path) => void revealFile(path, false),
    onRevealRecentFolder: (path) => void revealFile(path, true),
    onCopyRecentPath: (path) => {
      api
        .setClipboard(path)
        .then(() => toast("已复制路径", "success"))
        .catch((err) => toast(errMsg(err), "error"));
    },
    onRemoveRecent: (path) => void removeRecentItem(path),
    onRemoveRecentFolder: (path) => void removeRecentFolderItem(path),
    onClearRecent: () => void clearAllRecent(),
    onClearRecentFolders: () => void clearAllRecentFolders(),
    onSetRecentGroup: (path, groupId) => {
      void setDocGroup(path, groupId);
    },
    onSetRecentFolderGroup: (path, groupId) => {
      void setFolderGroup(path, groupId);
    },
    onCreateGroup: (scope) => {
      void promptCreateScopedGroup(scope);
    },
    onRenameGroup: (scope, groupId) => {
      const group = findGroupInScope(scope, groupId);
      if (group) void promptRenameScopedGroup(scope, group);
    },
    onRecolorGroup: (scope, groupId, color) => {
      const group = findGroupInScope(scope, groupId);
      if (group) void recolorScopedGroup(scope, group, color);
    },
    onDeleteGroup: (scope, groupId) => {
      const group = findGroupInScope(scope, groupId);
      if (group) void confirmDeleteScopedGroup(scope, group);
    },
  });
}

function refreshOpenWelcomes(): void {
  if (store.tabs.length === 0) {
    renderWelcomeInto(panesRt[0].bodyEl, 0);
    return;
  }
  for (const rt of panesRt) {
    if (rt.mountedTabId && rt.mountedDocRef === null) {
      renderWelcomeInto(rt.bodyEl, rt.idx);
    }
  }
}

function renderNestedPaneHeader(
  rt: PaneRuntime,
  tab: DocTab,
  split: boolean
): void {
  const link = tab.nestedLink!;
  const parentTab = findTabById(link.parentTabId);
  const stack = link.stack;
  const topFrame = stack[stack.length - 1]!;

  const crumbWrap = document.createElement("div");
  crumbWrap.className = "nested-breadcrumb";

  const rootBtn = document.createElement("button");
  rootBtn.type = "button";
  rootBtn.className = "nested-crumb";
  rootBtn.textContent = parentTab?.doc?.name ?? "原文件";
  rootBtn.title = "返回并聚焦原文件";
  rootBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  rootBtn.onclick = (e) => {
    e.stopPropagation();
    void navigateNestedBreadcrumb(tab, -1);
  };
  crumbWrap.appendChild(rootBtn);

  stack.forEach((frame, idx) => {
    const sep = document.createElement("span");
    sep.className = "nested-crumb-sep";
    sep.textContent = "›";
    crumbWrap.appendChild(sep);

    const isLast = idx === stack.length - 1;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "nested-crumb" + (isLast ? " is-current" : "");
    btn.textContent = frame.label;
    btn.title = frame.path;
    btn.disabled = isLast;
    btn.addEventListener("pointerdown", (e) => e.stopPropagation());
    if (!isLast) {
      btn.onclick = (e) => {
        e.stopPropagation();
        void navigateNestedBreadcrumb(tab, idx);
      };
    }
    crumbWrap.appendChild(btn);
  });

  const modePill = document.createElement("span");
  modePill.className = "nested-kind-pill";
  modePill.textContent =
    topFrame.sourceMode === "nested-string"
      ? "JSON 字符串"
      : topFrame.sourceMode === "container"
        ? "节点"
        : "选区";
  crumbWrap.appendChild(modePill);

  const actions = document.createElement("div");
  actions.className = "pane-actions";

  const stopDown = (el: HTMLElement): void => {
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
  };

  if (link.hasPendingEdits) {
    const dirtyBadge = document.createElement("span");
    dirtyBadge.className = "nested-state-badge is-dirty";
    dirtyBadge.textContent = "已修改";
    actions.appendChild(dirtyBadge);

    if (topFrame.sourceMode !== "container") {
      const styleBtn = document.createElement("button");
      styleBtn.type = "button";
      styleBtn.className = "nested-pill-btn";
      styleBtn.textContent =
        link.writeBackStyle === "minify" ? "压缩写回" : "缩进写回";
      styleBtn.title = "切换写回字符串时的 JSON 格式";
      stopDown(styleBtn);
      styleBtn.onclick = (e) => {
        e.stopPropagation();
        link.writeBackStyle =
          link.writeBackStyle === "minify" ? "pretty" : "minify";
        renderPaneHeader(rt, tab, split);
      };
      actions.appendChild(styleBtn);
    }

    const writeBtn = document.createElement("button");
    writeBtn.type = "button";
    writeBtn.className = "nested-pill-btn is-primary";
    writeBtn.textContent = "写回原字段";
    writeBtn.title = "校验并写回原文档对应字段 (⌘S)";
    stopDown(writeBtn);
    writeBtn.onclick = (e) => {
      e.stopPropagation();
      void applyNestedWriteBack(tab);
    };

    const discardBtn = document.createElement("button");
    discardBtn.type = "button";
    discardBtn.className = "nested-pill-btn";
    discardBtn.textContent = "放弃";
    discardBtn.title = "放弃未写回的修改并恢复只读预览";
    stopDown(discardBtn);
    discardBtn.onclick = (e) => {
      e.stopPropagation();
      discardNestedEdits(tab);
    };

    actions.append(writeBtn, discardBtn);
  } else {
    const modeBadge = document.createElement("span");
    modeBadge.className = "nested-state-badge";
    modeBadge.textContent = link.editable ? "编辑中" : "只读";
    actions.appendChild(modeBadge);

    if (!link.editable) {
      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "nested-pill-btn";
      editBtn.textContent = "编辑";
      editBtn.title = "解锁编辑此嵌套 JSON";
      stopDown(editBtn);
      editBtn.onclick = (e) => {
        e.stopPropagation();
        link.editable = true;
        rt.text?.setReadOnly(false);
        rt.text?.focus();
        renderPaneHeader(rt, tab, split);
      };
      actions.appendChild(editBtn);
    }

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "nested-pill-btn";
    copyBtn.textContent = "复制";
    copyBtn.title = "复制当前格式化 JSON";
    stopDown(copyBtn);
    copyBtn.onclick = (e) => {
      e.stopPropagation();
      const content = rt.text?.collect() ?? tab.doc?.text ?? "";
      api
        .setClipboard(content)
        .then(() => toast("已复制 JSON", "success"))
        .catch((err) => toast(errMsg(err), "error"));
    };

    const detachBtn = document.createElement("button");
    detachBtn.type = "button";
    detachBtn.className = "nested-pill-btn";
    detachBtn.textContent = "独立标签";
    detachBtn.title = "脱离联动，转为独立 JSON 标签页";
    stopDown(detachBtn);
    detachBtn.onclick = (e) => {
      e.stopPropagation();
      detachNestedTab(tab);
    };

    actions.append(copyBtn, detachBtn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "pane-action-btn";
  closeBtn.title = "关闭此嵌套视图";
  closeBtn.setAttribute("aria-label", "关闭此嵌套视图");
  closeBtn.innerHTML = ICONS.close;
  stopDown(closeBtn);
  closeBtn.onclick = (e) => {
    e.stopPropagation();
    void closeDocTab(tab.id);
  };
  actions.appendChild(closeBtn);

  rt.headerEl.append(crumbWrap, actions);
}

function renderPaneHeader(
  rt: PaneRuntime,
  tab: DocTab | null,
  split: boolean
): void {
  const showHeader = !!tab && (split || !!tab.nestedLink);
  rt.headerEl.classList.toggle("hidden", !showHeader);
  rt.headerEl.classList.toggle("is-nested", !!tab?.nestedLink);
  if (!showHeader || !tab) {
    rt.headerEl.innerHTML = "";
    return;
  }

  rt.headerEl.innerHTML = "";
  if (tab.nestedLink) {
    renderNestedPaneHeader(rt, tab, split);
    return;
  }

  const doc = tab.doc;
  const kind = paneKindOf(tab);

  const titleWrap = document.createElement("div");
  titleWrap.className = "pane-title-wrap";

  const iconEl = document.createElement("span");
  iconEl.className = "pane-icon";
  iconEl.innerHTML =
    kind === "none"
      ? ICONS.home
      : kind === "web"
        ? ICONS.globe
        : kind === "text"
          ? ICONS.codeFile
          : kind === "md"
            ? ICONS.md
            : kind === "docx"
              ? ICONS.doc
              : ICONS.sheet;

  const titleEl = document.createElement("span");
  titleEl.className = "pane-title";
  titleEl.textContent = doc ? doc.name : "新标签页";
  titleEl.title = doc ? doc.path || doc.name : "新标签页";

  titleWrap.append(iconEl, titleEl);

  if (tab.dirty) {
    const dot = document.createElement("span");
    dot.className = "pane-dirty-dot is-dirty";
    dot.setAttribute("aria-label", "未保存");
    titleWrap.appendChild(dot);
  }

  const actions = document.createElement("div");
  actions.className = "pane-actions";

  if (doc?.kind === "web" && tab.web?.url) {
    const webUrl = tab.web.url;
    const extBtn = document.createElement("button");
    extBtn.type = "button";
    extBtn.className = "pane-action-btn";
    extBtn.title = "在外部浏览器打开";
    extBtn.setAttribute("aria-label", "在外部浏览器打开");
    extBtn.innerHTML = ICONS.externalLink;
    extBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    extBtn.onclick = (e) => {
      e.stopPropagation();
      void openExternalUrl(webUrl);
    };
    actions.appendChild(extBtn);
  } else if (doc?.path) {
    const docPath = doc.path;
    const revealPaneBtn = document.createElement("button");
    revealPaneBtn.type = "button";
    revealPaneBtn.className = "pane-action-btn";
    revealPaneBtn.title = "打开文件所在位置";
    revealPaneBtn.setAttribute("aria-label", "打开文件所在位置");
    revealPaneBtn.innerHTML = ICONS.reveal;
    revealPaneBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    revealPaneBtn.onclick = (e) => {
      e.stopPropagation();
      void revealFile(docPath);
    };
    actions.appendChild(revealPaneBtn);
  }

  const swapBtn = document.createElement("button");
  swapBtn.type = "button";
  swapBtn.className = "pane-action-btn";
  swapBtn.title = "交换分屏位置";
  swapBtn.textContent = "⇄";
  swapBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  swapBtn.onclick = (e) => {
    e.stopPropagation();
    if (fxDirty) commitFx();
    resetFxEditState();
    cancelPainters();
    closePopovers();
    if (findBar.isOpen()) activeFindTarget()?.clear();
    snapshotAllMounted();
    if (swapSplitPanes()) {
      reconcilePanes();
      if (findBar.isOpen()) {
        if (getActiveTab()?.doc) findBar.refresh();
        else findBar.close();
      }
    }
  };

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "pane-action-btn";
  closeBtn.title = "关闭此分屏";
  closeBtn.setAttribute("aria-label", "关闭此分屏");
  closeBtn.innerHTML = ICONS.close;
  closeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  closeBtn.onclick = (e) => {
    e.stopPropagation();
    if (fxDirty) commitFx();
    resetFxEditState();
    cancelPainters();
    closePopovers();
    if (findBar.isOpen()) activeFindTarget()?.clear();
    snapshotAllMounted();
    if (closeSplitPane(rt.idx)) {
      reconcilePanes();
      if (findBar.isOpen()) {
        if (getActiveTab()?.doc) findBar.refresh();
        else findBar.close();
      }
    }
  };

  actions.append(swapBtn, closeBtn);
  rt.headerEl.append(titleWrap, actions);
}

function mountPaneSheet(
  rt: PaneRuntime,
  tab: DocTab,
  sheetIdx: number
): void {
  const count = tab.doc?.sheets?.length ?? 0;
  const nextIdx = count > 0 ? Math.max(0, Math.min(count - 1, sheetIdx)) : 0;
  tab.sheetIdx = nextIdx;
  rt.mountedSheetIdx = nextIdx;

  if (rt.idx === store.activePane) cancelPainters();
  if (rt.sheet) {
    rt.sheet.destroy();
    rt.sheet = null;
  }
  rt.sel = null;
  rt.tabsEl
    .querySelectorAll(".tab")
    .forEach((c, j) => c.classList.toggle("active", j === nextIdx));

  if (rt.idx === store.activePane) clearSelPanel();
  rt.sheet = mountSheet(rt.bodyEl, tab, nextIdx, makeSheetHooks(rt, tab));
  requestAnimationFrame(() => {
    rt.sheet?.fit(0);
    if (rt.idx === store.activePane) updateSheetStatus();
  });
}

function openMdContextMenu(
  rt: PaneRuntime,
  tab: DocTab,
  e: MouseEvent,
  ctx: MdContextInfo
): void {
  const isSourceCtx = ctx.sourceMode;
  const codeLangInput =
    !isSourceCtx &&
    e.target instanceof HTMLInputElement &&
    e.target.classList.contains("md-code-lang")
      ? e.target
      : null;
  const readOnlyLargePreview = Boolean(rt.md?.isLargeFile() && !isSourceCtx);
  const selText = isSourceCtx
    ? (rt.md?.getSelection() ?? "")
    : codeLangInput
      ? codeLangInput.value.slice(
          codeLangInput.selectionStart ?? 0,
          codeLangInput.selectionEnd ?? 0
        )
      : (document.getSelection()?.toString() ?? "");

  const items: MenuItem[] = [];
  if (ctx.linkHref) {
    const linkHref = ctx.linkHref;
    const resolvedLink = resolveMdLinkTarget(linkHref, tab.doc?.path ?? "");
    if (resolvedLink.kind !== "invalid") {
      items.push({
        label: resolvedLink.kind === "hash" ? "跳转到标题" : "在新标签页打开链接",
        shortcut: "⌘点击",
        icon: ICONS.link,
        onSelect: () => void openMarkdownLink(rt, tab, linkHref),
      });
      if (resolvedLink.kind === "local" && !EMBED_MODE) {
        items.push({
          label: "在右侧分屏打开",
          shortcut: "⌥⌘点击",
          onSelect: () => void openMarkdownLink(rt, tab, linkHref, { inSplit: true }),
        });
      }
      if (resolvedLink.kind === "web" && !EMBED_MODE && webTabsSupported) {
        items.push({
          label: "在默认浏览器中打开",
          onSelect: () => void openExternalUrl(resolvedLink.url),
        });
      }
      if (
        resolvedLink.kind === "local" &&
        resolvedLink.path.startsWith("/") &&
        !EMBED_MODE
      ) {
        items.push({
          label: "在访达中显示",
          onSelect: () => void revealFile(resolvedLink.path, true),
        });
      }
      items.push({
        label: "复制链接地址",
        icon: ICONS.copy,
        onSelect: () => {
          api
            .setClipboard(linkHref)
            .then(() => toast("已复制链接地址", "success"))
            .catch((err) => toast(errMsg(err), "error"));
        },
      });
      items.push({ type: "sep" });
    }
  }
  items.push(
    {
      label: "剪切",
      shortcut: "⌘X",
      disabled: !selText || readOnlyLargePreview,
      onSelect: () => {
        if (isSourceCtx) {
          rt.md?.focus();
          const s = rt.md?.getSelection() || selText;
          if (s) {
            api.setClipboard(s).catch((err) => toast(errMsg(err), "error"));
            rt.md?.replaceSelection("");
            markTabDirty(tab, rt.idx);
          }
          return;
        }
        if (codeLangInput) {
          codeLangInput.focus({ preventScroll: true });
          const s = codeLangInput.selectionStart ?? 0;
          const end = codeLangInput.selectionEnd ?? 0;
          const selected = codeLangInput.value.slice(s, end) || selText;
          if (selected) {
            api.setClipboard(selected).catch((err) => toast(errMsg(err), "error"));
            if (s !== end) {
              codeLangInput.setRangeText("", s, end, "start");
              codeLangInput.dispatchEvent(new Event("input", { bubbles: true }));
            }
          }
          markTabDirty(tab, rt.idx);
          return;
        }
        rt.md?.focus();
        const s = sanitizePaperClipboardText(document.getSelection()?.toString() || selText);
        if (s) api.setClipboard(s).catch((err) => toast(errMsg(err), "error"));
        document.execCommand("delete");
        markTabDirty(tab, rt.idx);
      },
    },
    {
      label: "复制",
      shortcut: "⌘C",
      icon: ICONS.copy,
      disabled: !selText,
      onSelect: () => {
        if (isSourceCtx) {
          rt.md?.focus();
          const s = rt.md?.getSelection() || selText;
          if (s) api.setClipboard(s).catch((err) => toast(errMsg(err), "error"));
          return;
        }
        if (codeLangInput) {
          codeLangInput.focus({ preventScroll: true });
          const s =
            codeLangInput.value.slice(
              codeLangInput.selectionStart ?? 0,
              codeLangInput.selectionEnd ?? 0
            ) || selText;
          if (s) api.setClipboard(s).catch((err) => toast(errMsg(err), "error"));
          return;
        }
        const s = sanitizePaperClipboardText(
          rt.md?.getSelection() || document.getSelection()?.toString() || selText
        );
        if (s) api.setClipboard(s).catch((err) => toast(errMsg(err), "error"));
      },
    },
    {
      label: "粘贴",
      shortcut: "⌘V",
      disabled: readOnlyLargePreview,
      onSelect: () => {
        if (codeLangInput) {
          api
            .getClipboard()
            .then(({ text }) => {
              codeLangInput.focus({ preventScroll: true });
              codeLangInput.setRangeText(
                text,
                codeLangInput.selectionStart ?? 0,
                codeLangInput.selectionEnd ?? 0,
                "end"
              );
              codeLangInput.dispatchEvent(new Event("input", { bubbles: true }));
              markTabDirty(tab, rt.idx);
            })
            .catch((err) => toast(errMsg(err), "error"));
          return;
        }
        pasteIntoMd(rt.md, tab, rt.idx);
      },
    },
    { type: "sep" },
    {
      label: "切换源码 / 实时预览",
      shortcut: "⌥⌘M",
      icon: ICONS.code,
      onSelect: () => rt.md?.toggleSourceMode(),
    },
    {
      label: "插入链接",
      shortcut: "⌘K",
      icon: ICONS.link,
      onSelect: () => void rt.md?.promptAndInsertLink(),
    },
    {
      label: "插入图片",
      shortcut: "⌥⌘I",
      icon: ICONS.image,
      onSelect: () => void pickAndInsertMdImages(rt.md, tab, rt.idx),
    },
    {
      label: "插入代码块",
      icon: ICONS.codeBlock,
      onSelect: () => rt.md?.insertCodeBlock(),
    },
    {
      label: "插入表格",
      icon: ICONS.sheet,
      onSelect: () => rt.md?.insertTable(3, 3),
    }
  );
  if (ctx.inTask) {
    items.push(
      { type: "sep" },
      {
        label: "切换完成状态",
        icon: ICONS.task,
        onSelect: () => rt.md?.toggleTaskChecked(),
      }
    );
  }
  if (ctx.inTable) {
    items.push(
      { type: "sep" },
      {
        label: "在下方插入行",
        icon: ICONS.plus,
        onSelect: () => rt.md?.tableOp("addRow"),
      },
      {
        label: "在右侧插入列",
        onSelect: () => rt.md?.tableOp("addCol"),
      },
      {
        label: "删除当前行",
        onSelect: () => rt.md?.tableOp("delRow"),
      },
      {
        label: "删除当前列",
        onSelect: () => rt.md?.tableOp("delCol"),
      },
      {
        label: "删除表格",
        icon: ICONS.trash,
        danger: true,
        onSelect: () => rt.md?.tableOp("delTable"),
      }
    );
  }
  const excerptSelHtml =
    !isSourceCtx && !codeLangInput ? serializeSelectionHtml(rt.bodyEl) : undefined;
  items.push(
    ...buildLocalExcerptMenuItems(
      tab,
      sanitizePaperClipboardText(selText),
      excerptSelHtml || undefined
    )
  );
  openMenu({ x: e.clientX, y: e.clientY }, items);
}

function openTextContextMenu(
  rt: PaneRuntime,
  tab: DocTab,
  e: MouseEvent
): void {
  const t = rt.text;
  if (!t) return;
  const st = t.getState();
  const selText = t.getSelection();
  const items: MenuItem[] = [];

  if (st.lang === "json" || st.lang === "jsonl") {
    const pos = t.posAtCoords({ x: e.clientX, y: e.clientY });
    const hit = t.findJsonNodeAt(pos ?? undefined);
    if (hit?.type === "nested-string") {
      items.push(
        {
          label: `解析嵌套 JSON (${hit.entry.label})`,
          shortcut: "⌥Enter",
          onSelect: () => {
            void openNestedJsonFromTab(tab, rt, hit);
          },
        },
        {
          label: "复制反转义 JSON",
          icon: ICONS.copy,
          onSelect: () => {
            const rawSlice = t.getText().slice(hit.entry.from, hit.entry.to);
            const res = unwrapNestedJsonString(rawSlice);
            if (!res.ok) {
              toast(res.error, "error");
              return;
            }
            api
              .setClipboard(res.prettyText)
              .then(() => toast("已复制反转义 JSON", "success"))
              .catch((err) => toast(errMsg(err), "error"));
          },
        },
        { type: "sep" }
      );
    } else if (hit?.type === "container") {
      items.push(
        {
          label: `聚焦提取节点 (${hit.node.label})`,
          shortcut: "⌥Enter",
          onSelect: () => {
            void openNestedJsonFromTab(tab, rt, hit);
          },
        },
        { type: "sep" }
      );
    }
  }

  if (selText && tryUnescapeSelectionToJson(selText).ok) {
    items.push(
      {
        label: "反转义选中内容为 JSON 查看",
        onSelect: () => {
          void openUnescapedSelectionFromTab(tab, rt, selText);
        },
      },
      { type: "sep" }
    );
  }

  items.push(
    {
      label: "剪切",
      shortcut: "⌘X",
      disabled: !selText || st.readOnly,
      onSelect: () => {
        const cur = t.getSelection() || selText;
        if (!cur) return;
        api.setClipboard(cur).catch((err) => toast(errMsg(err), "error"));
        t.replaceSelection("");
        t.focus();
      },
    },
    {
      label: "复制",
      shortcut: "⌘C",
      icon: ICONS.copy,
      disabled: !selText,
      onSelect: () => {
        const cur = t.getSelection() || selText;
        if (cur) api.setClipboard(cur).catch((err) => toast(errMsg(err), "error"));
        t.focus();
      },
    },
    {
      label: "粘贴",
      shortcut: "⌘V",
      disabled: st.readOnly,
      onSelect: () => {
        api
          .getClipboard()
          .then(({ text }) => {
            t.replaceSelection(text);
            t.focus();
          })
          .catch((err) => toast(errMsg(err), "error"));
      },
    },
    { type: "sep" },
    {
      label: "格式化",
      shortcut: "⇧⌥F",
      icon: ICONS.format,
      disabled: !st.canFormat || st.readOnly,
      onSelect: () => {
        runTextFormat("pretty", t);
        t.focus();
      },
    },
    {
      label: "折叠全部",
      icon: ICONS.fold,
      onSelect: () => {
        t.foldAll();
        t.focus();
      },
    },
    {
      label: "展开全部",
      icon: ICONS.unfold,
      onSelect: () => {
        t.unfoldAll();
        t.focus();
      },
    },
    { type: "sep" },
    {
      label: st.readOnly ? "退出只读" : "切换只读",
      icon: st.readOnly ? ICONS.unlock : ICONS.lock,
      onSelect: () => {
        t.setReadOnly(!t.getState().readOnly);
        t.focus();
      },
    }
  );
  items.push(...buildLocalExcerptMenuItems(tab, selText));
  openMenu({ x: e.clientX, y: e.clientY }, items);
}

function mountPane(rt: PaneRuntime, tab: DocTab | null): void {
  rt.paneEl.dataset.kind = paneKindOf(tab);
  if (!tab) {
    teardownPane(rt);
    return;
  }
  if (!tab.doc) {
    teardownPane(rt);
    rt.mountedTabId = tab.id;
    rt.mountedDocRef = null;
    rt.mountedSheetIdx = 0;
    renderWelcomeInto(rt.bodyEl, rt.idx);
    if (rt.idx === store.activePane) void refreshPrefs();
    return;
  }

  rt.mountedTabId = tab.id;
  rt.mountedDocRef = tab.doc;

  if (tab.doc.kind === "web") {
    rt.mountedSheetIdx = 0;
    rt.tabsEl.innerHTML = "";
    webTabMgr.mount(rt.idx, rt.bodyEl, tab);
    return;
  }

  if (tab.doc.kind === "docx") {
    rt.mountedSheetIdx = 0;
    rt.tabsEl.innerHTML = "";
    rt.docx = mountDocx(rt.bodyEl, tab.doc.blocks ?? [], {
      onMutate: () => markTabDirty(tab, rt.idx),
      onStats: (st) => {
        rt.docxStats = st;
        if (rt.idx === store.activePane) renderDocxStats(st);
      },
      onSelectionChange: (st) => {
        rt.docxState = st;
        if (rt.idx === store.activePane) syncDocxToolbar(st);
      },
      onOutlineChange: (items) => {
        rt.docxOutline = items;
        if (rt.idx === store.activePane) renderOutline(items);
      },
      onMouseUp: () => {
        if (rt.idx !== store.activePane || !rt.docx || !docxPainter) return;
        const selection = document.getSelection();
        if (!selection || selection.isCollapsed) return;
        rt.docx.applyInlineStyle(docxPainter.style);
        if (!docxPainter.locked) cancelPainters();
      },
      onContextMenu: (e, inTable) => {
        e.preventDefault();
        if (isSplit() && store.activePane !== rt.idx) focusPane(rt.idx);
        const selText = document.getSelection()?.toString() ?? "";
        const items: MenuItem[] = [
          {
            label: "剪切",
            shortcut: "⌘X",
            disabled: !selText,
            onSelect: () => {
              rt.docx?.focus();
              const s = sanitizePaperClipboardText(document.getSelection()?.toString() || selText);
              if (s) api.setClipboard(s).catch((err) => toast(errMsg(err), "error"));
              document.execCommand("delete");
              markTabDirty(tab, rt.idx);
            },
          },
          {
            label: "复制",
            shortcut: "⌘C",
            icon: ICONS.copy,
            disabled: !selText,
            onSelect: () => {
              const s = sanitizePaperClipboardText(document.getSelection()?.toString() || selText);
              if (s) api.setClipboard(s).catch((err) => toast(errMsg(err), "error"));
            },
          },
          {
            label: "粘贴",
            shortcut: "⌘V",
            onSelect: () => pasteIntoDocx(rt.docx, tab, rt.idx),
          },
          { type: "sep" },
          {
            label: "清除格式",
            icon: ICONS.clear,
            onSelect: () => rt.docx?.clearFormat(),
          },
        ];
        if (inTable) {
          items.push(
            { type: "sep" },
            {
              label: "在下方插入行",
              icon: ICONS.plus,
              onSelect: () => rt.docx?.tableOp("addRow"),
            },
            {
              label: "在右侧插入列",
              onSelect: () => rt.docx?.tableOp("addCol"),
            },
            {
              label: "删除当前行",
              onSelect: () => rt.docx?.tableOp("delRow"),
            },
            {
              label: "删除当前列",
              onSelect: () => rt.docx?.tableOp("delCol"),
            },
            {
              label: "删除表格",
              icon: ICONS.trash,
              danger: true,
              onSelect: () => rt.docx?.tableOp("delTable"),
            }
          );
        }
        const excerptSelHtml = serializeSelectionHtml(rt.bodyEl);
        items.push(
          ...buildLocalExcerptMenuItems(
            tab,
            sanitizePaperClipboardText(selText),
            excerptSelHtml || undefined
          )
        );
        openMenu({ x: e.clientX, y: e.clientY }, items);
      },
    });
    const top = tab.scrollTop;
    requestAnimationFrame(() => {
      const sc = rt.bodyEl.querySelector<HTMLElement>(".docx-scroll");
      if (sc) sc.scrollTop = top;
    });
    return;
  }

  if (tab.doc.kind === "md") {
    rt.mountedSheetIdx = 0;
    rt.tabsEl.innerHTML = "";
    const initialMd = tab.doc.markdown ?? "";
    rt.md = mountMarkdown(rt.bodyEl, initialMd, {
      docPath: tab.doc.path,
      onMutate: () => markTabDirty(tab, rt.idx),
      onNotify: (msg, kind) => toast(msg, kind),
      onStats: (st) => {
        rt.mdStats = st;
        if (rt.idx === store.activePane) renderMdStats(st);
      },
      onSelectionChange: (st) => {
        rt.mdState = st;
        if (rt.idx === store.activePane) syncMdToolbar(st);
      },
      onOutlineChange: (items) => {
        rt.mdOutline = items;
        if (rt.idx === store.activePane) renderOutline(items);
      },
      onCopyCode: (code) => {
        api
          .setClipboard(code)
          .then(() => toast("已复制代码", "success"))
          .catch((err) => toast(errMsg(err), "error"));
      },
      onOpenLink: (href, opts) => {
        void openMarkdownLink(rt, tab, href, opts);
      },
      onRequestLink: (init) => promptLinkDialog(init),
      onPasteImageFiles: (files) => {
        void uploadAndInsertMdImages(files, rt.md, tab, rt.idx);
      },
      onContextMenu: (e, ctx) => {
        e.preventDefault();
        if (isSplit() && store.activePane !== rt.idx) focusPane(rt.idx);
        openMdContextMenu(rt, tab, e, ctx);
      },
    });
    // Release duplicate full-text copy while mounted (restored on snapshotPane / teardownPane).
    tab.doc.markdown = undefined;
    const top = tab.scrollTop;
    requestAnimationFrame(() => {
      rt.md?.setScrollTop(top);
    });
    return;
  }

  if (tab.doc.kind === "text") {
    rt.mountedSheetIdx = 0;
    rt.tabsEl.innerHTML = "";
    const lang = docTextLang(tab.doc);
    tab.doc.lang = lang;
    rt.text = mountTextEditor(rt.bodyEl, tab.doc.text ?? "", {
      lang,
      eol: tab.doc.eol,
      readOnly: tab.nestedLink
        ? !tab.nestedLink.editable
        : EMBED_MODE && embedReadOnly,
      onMutate: () => {
        if (tab.nestedLink) {
          if (!tab.nestedLink.hasPendingEdits) {
            tab.nestedLink.hasPendingEdits = true;
            renderPaneHeader(rt, tab, isSplit());
          }
          markTabDirty(tab, rt.idx);
          return;
        }
        markTabDirty(tab, rt.idx);
      },
      onStats: (st) => {
        rt.textStats = st;
        if (rt.idx === store.activePane) renderTextStats(st);
      },
      onStateChange: (st) => {
        rt.textState = st;
        if (tab.nestedLink) {
          const nextEditable = !st.readOnly;
          if (tab.nestedLink.editable !== nextEditable) {
            tab.nestedLink.editable = nextEditable;
            renderPaneHeader(rt, tab, isSplit());
          }
        }
        if (tab.doc && tab.doc.lang !== st.lang) {
          tab.doc.lang = st.lang;
          if (rt.idx === store.activePane) refreshTitle();
          if (isSplit() || tab.nestedLink) renderPaneHeader(rt, tab, isSplit());
          renderDocTabs();
        }
        if (rt.idx === store.activePane) syncTextToolbar(st);
      },
      onOutlineChange: (items) => {
        rt.textOutline = items;
        if (rt.idx === store.activePane) renderOutline(items);
      },
      onOpenNestedJson: (entry) => {
        void openNestedJsonFromTab(tab, rt, { type: "nested-string", entry });
      },
      onOpenNodeAtCursor: (hit) => {
        void openNestedJsonFromTab(tab, rt, hit);
      },
      onContextMenu: (e) => {
        e.preventDefault();
        if (isSplit() && store.activePane !== rt.idx) focusPane(rt.idx);
        openTextContextMenu(rt, tab, e);
      },
    });
    const top = tab.scrollTop;
    requestAnimationFrame(() => rt.text?.setScrollTop(top));
    return;
  }

  renderSheetTabs(rt, tab);
  mountPaneSheet(rt, tab, tab.sheetIdx);
  const top = tab.scrollTop;
  const left = tab.scrollLeft;
  requestAnimationFrame(() => {
    const jc = rt.bodyEl.querySelector<HTMLElement>(".jexcel_content");
    if (jc) {
      jc.scrollTop = top;
      jc.scrollLeft = left;
    }
  });
}

function syncChrome(): void {
  try {
    const tab = getActiveTab();
    const rt = activePaneRt();
    const doc = tab?.doc ?? null;
    if (activeRenameTabId !== null && activeRenameTabId !== (tab?.id ?? null)) {
      cancelActiveInlineRename();
    }
    document.body.dataset.kind = paneKindOf(tab);
    refreshTitle();

    const split = isSplit();
    const p0 = getPaneTab(0);
    const p1 = getPaneTab(1);
    renderPaneHeader(panesRt[0], split || p0?.nestedLink ? p0 : null, split);
    renderPaneHeader(panesRt[1], split ? p1 : null, split);

    if (!doc) {
      clearSelPanel();
      curDocxState = null;
      hideOutlineChrome();
      return;
    }

    if (doc.kind === "web") {
      clearSelPanel();
      curDocxState = null;
      hideOutlineChrome();
      return;
    }

    if (doc.kind === "docx") {
      clearSelPanel();
      setOutlineOpen(tab!.outlineOpen);
      if (rt.docxStats) renderDocxStats(rt.docxStats);
      if (rt.docxState) syncDocxToolbar(rt.docxState);
      if (rt.docxOutline) renderOutline(rt.docxOutline);
      return;
    }

    if (doc.kind === "md") {
      clearSelPanel();
      curDocxState = null;
      setOutlineOpen(tab!.outlineOpen);
      if (rt.mdStats) renderMdStats(rt.mdStats);
      if (rt.mdState) syncMdToolbar(rt.mdState);
      if (rt.mdOutline) renderOutline(rt.mdOutline);
      return;
    }

    if (doc.kind === "text") {
      clearSelPanel();
      curDocxState = null;
      setOutlineOpen(tab!.outlineOpen);
      if (rt.textStats) renderTextStats(rt.textStats);
      if (rt.textState) syncTextToolbar(rt.textState);
      if (rt.textOutline) renderOutline(rt.textOutline);
      return;
    }

    curDocxState = null;
    hideOutlineChrome();
    if (rt.sel && rt.sheet) {
      namebox.value = rangeName(...rt.sel);
      fxInput.value = rt.sheet.getCellValue(rt.sel[0], rt.sel[1]);
    } else {
      namebox.value = "";
      fxInput.value = "";
    }
    resetFxEditState();
    syncFmtButtons();
    updateSheetStatus();
  } finally {
    syncToolbarClampLayout();
  }
}

function reconcilePanes(): void {
  const split = isSplit();
  if (split) document.body.dataset.split = "1";
  else delete document.body.dataset.split;

  main.style.setProperty("--split-ratio", `${store.splitRatio * 100}%`);
  splitResizer.classList.toggle("hidden", !split);
  panesRt[1].paneEl.classList.toggle("hidden", !split);

  for (const rt of panesRt) {
    const target = rt.idx === 0 || split ? getPaneTab(rt.idx) : null;
    if (!target) {
      teardownPane(rt, { skipSync: true });
      rt.paneEl.dataset.kind = "none";
      continue;
    }

    const targetIsSheet =
      !!target.doc && (target.doc.kind === "xlsx" || target.doc.kind === "csv");
    const targetIsDocx = !!target.doc && target.doc.kind === "docx";
    const targetIsMd = !!target.doc && target.doc.kind === "md";
    const targetIsText = !!target.doc && target.doc.kind === "text";
    const targetIsWeb = !!target.doc && target.doc.kind === "web";
    const unchanged =
      rt.mountedTabId === target.id &&
      rt.mountedDocRef === target.doc &&
      (!targetIsSheet || (rt.sheet !== null && rt.mountedSheetIdx === target.sheetIdx)) &&
      (!targetIsDocx || rt.docx !== null) &&
      (!targetIsMd || rt.md !== null) &&
      (!targetIsText || rt.text !== null) &&
      !targetIsWeb;

    if (unchanged) {
      rt.paneEl.dataset.kind = paneKindOf(target);
      if (rt.sheet) {
        requestAnimationFrame(() => rt.sheet?.fit(0));
      }
    } else if (
      targetIsWeb &&
      rt.mountedTabId === target.id &&
      rt.mountedDocRef === target.doc
    ) {
      rt.paneEl.dataset.kind = "web";
      webTabMgr.syncAllBounds();
    } else {
      teardownPane(rt, { skipSync: true });
      mountPane(rt, target);
    }
  }

  panesRt[0].paneEl.classList.toggle("active-pane", store.activePane === 0);
  panesRt[1].paneEl.classList.toggle("active-pane", store.activePane === 1);
  syncChrome();
  renderDocTabs();
  syncFolderSidebarTabs();
  scheduleSyncNativeExcerptMenu();
}

function focusPane(paneIdx: 0 | 1): void {
  if (!isSplit() || store.activePane === paneIdx || !getPaneTab(paneIdx)) return;
  if (fxDirty) commitFx();
  resetFxEditState();
  cancelPainters();
  closePopovers();
  if (findBar.isOpen()) {
    activeFindTarget()?.clear();
  }
  setActivePane(paneIdx);
  panesRt[0].paneEl.classList.toggle("active-pane", store.activePane === 0);
  panesRt[1].paneEl.classList.toggle("active-pane", store.activePane === 1);
  syncChrome();
  renderDocTabs();
  if (findBar.isOpen()) {
    if (getActiveTab()?.doc) findBar.refresh();
    else findBar.close();
  }
}

function splitIntoPane(tabId: string, side: SplitSide): void {
  if (!findTabById(tabId) || store.tabs.length < 2) return;
  if (fxDirty) commitFx();
  resetFxEditState();
  cancelPainters();
  closePopovers();
  if (findBar.isOpen()) {
    activeFindTarget()?.clear();
  }
  const prevActivePane = store.activePane;
  snapshotAllMounted();
  const changed = splitWithTab(tabId, side);
  if (changed || store.activePane !== prevActivePane) {
    reconcilePanes();
  }
  if (findBar.isOpen()) {
    if (getActiveTab()?.doc) findBar.refresh();
    else findBar.close();
  }
}

/* ---- doc tabs & document lifecycle ---- */

let tabsCollapsed = false;
let logoAnimTimer = 0;

function syncBrandLogoDrawer(): void {
  const count = store.tabs.length;
  const collapsed = tabsCollapsed && count > 0;
  const dirty = hasAnyDirtyTab();
  document.body.dataset.tabsCollapsed = collapsed ? "1" : "0";
  brandLogo.setAttribute("aria-expanded", String(!collapsed));
  brandLogo.classList.toggle("is-collapsed", collapsed);
  brandLogo.classList.toggle("has-dirty", dirty);
  brandLogo.dataset.tip =
    count === 0
      ? "Pagey"
      : collapsed
        ? `展开标签栏（${count} 个标签页）`
        : "收起标签栏";
  brandTabCount.textContent = count > 0 ? String(count) : "";
  brandTabCount.classList.toggle("has-dirty", dirty);
}

function triggerBrandLogoAnim(cls: "is-gulping" | "is-popping"): void {
  window.clearTimeout(logoAnimTimer);
  brandLogo.classList.remove("is-gulping", "is-popping");
  void brandLogo.offsetWidth;
  brandLogo.classList.add(cls);
  logoAnimTimer = window.setTimeout(() => {
    brandLogo.classList.remove("is-gulping", "is-popping");
    logoAnimTimer = 0;
  }, 520);
}

function setTabsCollapsed(next: boolean, animate = true): void {
  const effective = store.tabs.length === 0 ? false : next;
  if (effective === tabsCollapsed) {
    syncBrandLogoDrawer();
    return;
  }
  tabsCollapsed = effective;
  syncBrandLogoDrawer();
  if (animate) {
    triggerBrandLogoAnim(effective ? "is-gulping" : "is-popping");
  }
}

const TOOLBAR_AUTO_COLLAPSE_MS = 6000;
const fmtDockEl = $("fmt-dock");
let toolbarOpen = false;
let toolbarAnimTimer = 0;
let toolbarAutoCollapseTimer = 0;
let toolbarHovered = false;

function cancelToolbarAutoCollapse(): void {
  window.clearTimeout(toolbarAutoCollapseTimer);
  toolbarAutoCollapseTimer = 0;
}

function isToolbarBusy(): boolean {
  return (
    toolbarHovered ||
    fmtDockEl.contains(document.activeElement) ||
    hasOpenPopover() ||
    document.body.classList.contains("fmt-dragging")
  );
}

function scheduleToolbarAutoCollapse(): void {
  cancelToolbarAutoCollapse();
  if (!toolbarOpen) return;
  toolbarAutoCollapseTimer = window.setTimeout(() => {
    toolbarAutoCollapseTimer = 0;
    if (!toolbarOpen) return;
    if (isToolbarBusy()) {
      scheduleToolbarAutoCollapse();
      return;
    }
    setToolbarOpen(false, true);
  }, TOOLBAR_AUTO_COLLAPSE_MS);
}

function syncToolbarDrawer(): void {
  document.body.dataset.toolbarOpen = toolbarOpen ? "1" : "0";
  btnToolbar.setAttribute("aria-expanded", String(toolbarOpen));
  btnToolbar.classList.toggle("is-collapsed", !toolbarOpen);
  btnToolbar.classList.toggle("is-open", toolbarOpen);
  btnToolbar.dataset.tip = toolbarOpen ? "收起工具栏" : "展开工具栏";
}

function triggerToolbarToggleAnim(cls: "is-gulping" | "is-popping"): void {
  window.clearTimeout(toolbarAnimTimer);
  btnToolbar.classList.remove("is-gulping", "is-popping");
  void btnToolbar.offsetWidth;
  btnToolbar.classList.add(cls);
  toolbarAnimTimer = window.setTimeout(() => {
    btnToolbar.classList.remove("is-gulping", "is-popping");
    toolbarAnimTimer = 0;
  }, 520);
}

function setToolbarOpen(next: boolean, animate = true): void {
  if (next === toolbarOpen) {
    syncToolbarDrawer();
    if (toolbarOpen) scheduleToolbarAutoCollapse();
    return;
  }
  toolbarOpen = next;
  syncToolbarDrawer();
  if (!toolbarOpen) {
    cancelToolbarAutoCollapse();
    toolbarDock.hideTip();
    closePopovers();
    requestAnimationFrame(fitAllMountedSheets);
  } else {
    scheduleToolbarAutoCollapse();
    requestAnimationFrame(() => {
      toolbarDock.refresh();
      fitAllMountedSheets();
    });
  }
  if (animate) {
    triggerToolbarToggleAnim(toolbarOpen ? "is-popping" : "is-gulping");
  }
}

fmtDockEl.addEventListener("pointerenter", () => {
  toolbarHovered = true;
  cancelToolbarAutoCollapse();
});
fmtDockEl.addEventListener("pointerleave", () => {
  toolbarHovered = false;
  if (toolbarOpen) scheduleToolbarAutoCollapse();
});
for (const evName of ["pointerdown", "click", "change", "focusin", "focusout"] as const) {
  fmtDockEl.addEventListener(evName, () => {
    if (toolbarOpen) scheduleToolbarAutoCollapse();
  });
}

function renderDocTabs(): void {
  docTabsEl.innerHTML = "";
  const split = isSplit();
  for (const tab of store.tabs) {
    const doc = tab.doc;
    const kind = !doc
      ? "home"
      : doc.kind === "web"
        ? "web"
        : doc.kind === "text"
          ? docTextLang(doc)
          : doc.kind === "docx"
            ? "docx"
            : doc.kind === "md"
              ? "md"
              : doc.kind === "csv"
                ? "csv"
                : "xlsx";
    const tabName = doc ? doc.name : "新标签页";
    const isActive = tab.id === store.activeTabId;
    const paneIdx = findPaneByTabId(tab.id);
    const inSplit = split && paneIdx !== null && paneIdx !== store.activePane;

    const el = document.createElement("div");
    el.className =
      `doc-tab kind-${kind}` +
      (isActive ? " active" : "") +
      (inSplit ? " in-split" : "") +
      (tab.dirty ? " is-dirty" : "") +
      (tab.web?.loading ? " is-loading" : "");
    el.dataset.tabId = tab.id;
    el.setAttribute("role", "tab");
    el.setAttribute("aria-selected", String(isActive));
    el.title = doc ? tab.web?.url || doc.path || doc.name : "新标签页";

    const icon = document.createElement("span");
    icon.className = "doc-tab-icon";
    icon.innerHTML =
      kind === "home"
        ? ICONS.home
        : kind === "web"
          ? ICONS.globe
          : doc?.kind === "text"
            ? ICONS.codeFile
            : kind === "md"
              ? ICONS.md
              : kind === "docx"
                ? ICONS.doc
                : ICONS.sheet;

    const title = document.createElement("span");
    title.className = "doc-tab-title";
    title.textContent = tabName;

    const indicator = document.createElement("span");
    indicator.className = "doc-tab-indicator";

    const dirtyDotEl = document.createElement("span");
    dirtyDotEl.className = "doc-tab-dirty";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "doc-tab-close";
    closeBtn.title = "关闭标签页 (⌘W)";
    closeBtn.setAttribute("aria-label", `关闭 ${tabName}`);
    closeBtn.innerHTML = ICONS.close;
    closeBtn.onclick = (e) => {
      e.stopPropagation();
      void closeDocTab(tab.id);
    };

    indicator.append(dirtyDotEl, closeBtn);
    el.append(icon, title, indicator);
    tabDrag.attachTab(el, tab.id);

    el.onclick = () => switchDocTab(tab.id);
    el.onauxclick = (e) => {
      if (e.button === 1) {
        e.preventDefault();
        void closeDocTab(tab.id);
      }
    };
    el.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const idx = store.tabs.findIndex((t) => t.id === tab.id);
      const hasOthers = store.tabs.length > 1;
      const hasRight = idx >= 0 && idx < store.tabs.length - 1;
      const curPaneIdx = findPaneByTabId(tab.id);
      const items: MenuItem[] = [
        {
          label: "关闭标签页",
          shortcut: "⌘W",
          icon: ICONS.close,
          onSelect: () => void closeDocTab(tab.id),
        },
        {
          label: "关闭其他标签页",
          disabled: !hasOthers,
          onSelect: () => void closeOtherTabs(tab.id),
        },
        {
          label: "关闭右侧标签页",
          disabled: !hasRight,
          onSelect: () => void closeTabsToRight(tab.id),
        },
      ];
      if (store.tabs.length >= 2 || isSplit()) {
        items.push({ type: "sep" });
        if (store.tabs.length >= 2 && curPaneIdx !== 1) {
          items.push({
            label: "在右侧分屏打开",
            onSelect: () => splitIntoPane(tab.id, "right"),
          });
        }
        if (isSplit() && curPaneIdx !== 0) {
          items.push({
            label: "在左侧分屏打开",
            onSelect: () => splitIntoPane(tab.id, "left"),
          });
        }
        if (isSplit()) {
          items.push(
            {
              label: "交换分屏位置",
              onSelect: () => {
                if (fxDirty) commitFx();
                resetFxEditState();
                cancelPainters();
                closePopovers();
                if (findBar.isOpen()) activeFindTarget()?.clear();
                snapshotAllMounted();
                if (swapSplitPanes()) {
                  reconcilePanes();
                  if (findBar.isOpen()) {
                    if (getActiveTab()?.doc) findBar.refresh();
                    else findBar.close();
                  }
                }
              },
            },
            {
              label: "退出分屏",
              onSelect: () => {
                const closeIdx: 0 | 1 =
                  curPaneIdx === 1 ? 0 : curPaneIdx === 0 ? 1 : store.activePane === 0 ? 1 : 0;
                if (fxDirty) commitFx();
                resetFxEditState();
                cancelPainters();
                closePopovers();
                if (findBar.isOpen()) activeFindTarget()?.clear();
                snapshotAllMounted();
                if (closeSplitPane(closeIdx)) {
                  reconcilePanes();
                  if (findBar.isOpen()) {
                    if (getActiveTab()?.doc) findBar.refresh();
                    else findBar.close();
                  }
                }
              },
            }
          );
        }
      }
      if (doc) {
        if (doc.kind === "web" && tab.web) {
          const webUrl = tab.web.url;
          items.push(
            { type: "sep" },
            {
              label: "归类与编辑",
              icon: ICONS.star,
              onSelect: () => void openCategorizeForWebTab(tab),
            },
            {
              label: "在外部浏览器打开",
              icon: ICONS.externalLink,
              onSelect: () => void openExternalUrl(webUrl),
            },
            {
              label: "复制链接",
              icon: ICONS.copy,
              onSelect: () => {
                api
                  .setClipboard(webUrl)
                  .then(() => toast("已复制链接", "success"))
                  .catch((err) => toast(errMsg(err), "error"));
              },
            }
          );
        } else {
          items.push(
            { type: "sep" },
            {
              label: "保存",
              shortcut: "⌘S",
              onSelect: () => {
                if (tab.id !== store.activeTabId) switchDocTab(tab.id);
                void saveDoc(false);
              },
            }
          );
          if (doc.path) {
            items.push(
              {
                label: "打开文件所在位置",
                shortcut: tab.id === store.activeTabId ? "⌥⌘R" : undefined,
                icon: ICONS.reveal,
                onSelect: () => void revealFile(doc.path),
              },
              {
                label: "复制文件路径",
                icon: ICONS.copy,
                onSelect: () => {
                  api
                    .setClipboard(doc.path)
                    .then(() => toast("已复制文件路径", "success"))
                    .catch((err) => toast(errMsg(err), "error"));
                },
              },
              { type: "sep" },
              {
                label: "归类到分组",
                icon: ICONS.tag,
                children: buildDocGroupSubmenuItems(doc.path, doc.name, doc.kind),
              }
            );
          }
        }
      }
      openMenu({ x: e.clientX, y: e.clientY }, items);
    };

    docTabsEl.appendChild(el);
    if (isActive) {
      requestAnimationFrame(() => {
        el.scrollIntoView({ inline: "nearest", block: "nearest" });
      });
    }
  }
  syncBrandLogoDrawer();
  scheduleSyncNativeExcerptMenu();
}

function openNewStartTab(): void {
  if (store.tabs.length === 0) {
    void refreshPrefs();
    return;
  }
  if (tabsCollapsed) setTabsCollapsed(false, true);
  if (fxDirty) commitFx();
  resetFxEditState();
  cancelPainters();
  closePopovers();
  findBar.close();
  snapshotPane(activePaneRt());
  const tab = createStartTab();
  setActiveTabId(tab.id);
  document.body.dataset.hasTabs = "1";
  reconcilePanes();
}

function openDocInTab(doc: Doc): void {
  if (tabsCollapsed) setTabsCollapsed(false, true);
  const cur = getActiveTab();
  const curIsStart = !!cur && cur.doc === null;
  if (doc.path) {
    const existing = findTabByPath(doc.path);
    if (existing) {
      switchDocTab(existing.id);
      if (curIsStart && cur && cur.id !== existing.id) {
        removeTab(cur.id);
        reconcilePanes();
      }
      return;
    }
  }
  if (curIsStart && cur) {
    closePopovers();
    findBar.close();
    replaceTabDoc(cur.id, doc);
    document.body.dataset.hasTabs = "1";
    reconcilePanes();
    return;
  }
  if (fxDirty) commitFx();
  resetFxEditState();
  cancelPainters();
  closePopovers();
  findBar.close();
  snapshotPane(activePaneRt());
  const tab = createTab(doc);
  setActiveTabId(tab.id);
  document.body.dataset.hasTabs = "1";
  reconcilePanes();
}

function replaceTabsWithDoc(doc: Doc): void {
  if (tabsCollapsed) setTabsCollapsed(false, true);
  cancelActiveInlineRename();
  if (fxDirty) commitFx();
  resetFxEditState();
  cancelPainters();
  closePopovers();
  findBar.close();
  if (isSplit()) {
    closeSplitPane(1);
  }
  store.tabs = [];
  store.panes = [null, null];
  store.activePane = 0;
  const tab = createTab(doc);
  tab.dirty = false;
  setActiveTabId(tab.id);
  document.body.dataset.hasTabs = "1";
  reconcilePanes();
  if (EMBED_MODE && embedReadOnly && doc.kind === "text") {
    activeText()?.setReadOnly(true);
  }
}

function firstFileInEntries(entries: api.FolderEntry[]): string | null {
  for (const e of entries) {
    if (!e.isDir) return e.path;
  }
  for (const e of entries) {
    if (e.isDir && e.children?.length) {
      const nested = firstFileInEntries(e.children);
      if (nested) return nested;
    }
  }
  return null;
}

function firstFolderFilePath(entries: api.FolderEntry[]): string | null {
  const readme = entries.find(
    (e) => !e.isDir && e.name.toLowerCase() === "readme.md"
  );
  if (readme) return readme.path;
  return firstFileInEntries(entries);
}

function switchDocTab(tabId: string): void {
  if (!findTabById(tabId)) return;
  if (isSplit()) {
    const existingPane = findPaneByTabId(tabId);
    if (existingPane !== null) {
      focusPane(existingPane);
      return;
    }
  }
  if (tabId === store.activeTabId) return;
  if (fxDirty) commitFx();
  resetFxEditState();
  cancelPainters();
  closePopovers();
  findBar.close();
  snapshotPane(activePaneRt());
  setActiveTabId(tabId);
  reconcilePanes();
}

async function openNestedFrameInLinkedView(
  sourceTab: DocTab,
  sourceRt: PaneRuntime,
  frame: NestedBreadcrumbFrame,
  prettyText: string
): Promise<void> {
  if (sourceTab.nestedLink) {
    if (sourceTab.nestedLink.hasPendingEdits) {
      const res = await confirmDialog({
        title: "当前嵌套视图有未写回的修改",
        message: "继续下钻前，是否先将修改写回当前层级？",
        confirmLabel: "写回并下钻",
        altLabel: "放弃并下钻",
        cancelLabel: "取消",
      });
      if (res === "cancel") return;
      if (res === "confirm") {
        const ok = await applyNestedWriteBack(sourceTab);
        if (!ok) return;
      } else {
        discardNestedEdits(sourceTab);
        if (frame.sourceMode !== "selection") {
          const revertedText =
            sourceRt.text?.collect() ?? sourceTab.doc?.text ?? "";
          const reloc = findJsonNodeByPath(
            revertedText,
            frame.path,
            frame.sourceMode,
            frame.parentLang === "jsonl" ? "jsonl" : "json"
          );
          if (!reloc) {
            toast("放弃修改后，原位置已不存在该节点", "error");
            return;
          }
          frame.from = reloc.from;
          frame.to = reloc.to;
          frame.parentText = revertedText;
          frame.parentSnapshot = revertedText.slice(reloc.from, reloc.to);
        }
      }
    }
    sourceTab.nestedLink.stack.push(frame);
    sourceTab.nestedLink.editable = false;
    sourceTab.nestedLink.hasPendingEdits = false;
    sourceTab.nestedLink.writeBackStyle = frame.wasPretty ? "pretty" : "minify";
    if (sourceTab.doc) {
      sourceTab.doc.text = prettyText;
      sourceTab.doc.name = `${frame.label}.json`;
    }
    sourceTab.dirty = false;
    sourceTab.scrollTop = 0;
    sourceRt.text?.setReadOnly(true);
    sourceRt.text?.setText(prettyText, { silent: true });
    sourceRt.text?.scrollToOffset(0);
    renderPaneHeader(sourceRt, sourceTab, isSplit());
    renderDocTabs();
    if (sourceRt.idx === store.activePane) refreshTitle();
    return;
  }

  const existing = findNestedTabByParent(sourceTab.id);
  if (existing?.nestedLink) {
    if (existing.nestedLink.hasPendingEdits) {
      const res = await confirmDialog({
        title: "嵌套视图有未写回的修改",
        message: "切换查看其他字段前，是否先将当前修改写回原字段？",
        confirmLabel: "写回并切换",
        altLabel: "放弃并切换",
        cancelLabel: "取消",
      });
      if (res === "cancel") return;
      if (res === "confirm") {
        const ok = await applyNestedWriteBack(existing);
        if (!ok) return;
      }
    }
    existing.nestedLink.stack = [frame];
    existing.nestedLink.editable = false;
    existing.nestedLink.hasPendingEdits = false;
    existing.nestedLink.writeBackStyle = frame.wasPretty ? "pretty" : "minify";
    if (existing.doc) {
      existing.doc.text = prettyText;
      existing.doc.name = `${frame.label}.json`;
    }
    existing.dirty = false;
    existing.scrollTop = 0;
    const exRt = findPaneRtByTabId(existing.id);
    if (exRt?.text) {
      exRt.text.setReadOnly(true);
      exRt.text.setText(prettyText, { silent: true });
      exRt.text.scrollToOffset(0);
    }
    openLinkedSplit(sourceTab.id, existing.id);
    reconcilePanes();
    panesRt[1].text?.focus();
    return;
  }

  const nestedTab = createTab({
    kind: "text",
    name: `${frame.label}.json`,
    path: "",
    lang: "json",
    eol: "lf",
    text: prettyText,
  });
  nestedTab.nestedLink = {
    parentTabId: sourceTab.id,
    stack: [frame],
    editable: false,
    hasPendingEdits: false,
    writeBackStyle: frame.wasPretty ? "pretty" : "minify",
  };
  openLinkedSplit(sourceTab.id, nestedTab.id);
  reconcilePanes();
  panesRt[1].text?.focus();
}

async function openNestedJsonFromTab(
  sourceTab: DocTab,
  sourceRt: PaneRuntime,
  hit: JsonNodeHit
): Promise<void> {
  if (!sourceTab.doc) return;
  const parentText = sourceRt.text?.collect() ?? sourceTab.doc.text ?? "";
  const parentLang = docTextLang(sourceTab.doc) === "jsonl" ? "jsonl" : "json";

  if (hit.type === "nested-string") {
    const rawSlice = parentText.slice(hit.entry.from, hit.entry.to);
    const res = unwrapNestedJsonString(rawSlice);
    if (!res.ok) {
      toast(res.error, "error");
      return;
    }
    await openNestedFrameInLinkedView(
      sourceTab,
      sourceRt,
      {
        sourceMode: "nested-string",
        label: hit.entry.label,
        path: hit.entry.path,
        from: hit.entry.from,
        to: hit.entry.to,
        parentSnapshot: rawSlice,
        parentText,
        wasPretty: res.wasPretty,
        parentLang,
      },
      res.prettyText
    );
    return;
  }

  const rawSlice = parentText.slice(hit.node.from, hit.node.to);
  const formatted = formatJsonLossless(rawSlice);
  if (!formatted.ok) {
    toast(formatted.error, "error");
    return;
  }
  await openNestedFrameInLinkedView(
    sourceTab,
    sourceRt,
    {
      sourceMode: "container",
      label: hit.node.label,
      path: hit.node.path,
      from: hit.node.from,
      to: hit.node.to,
      parentSnapshot: rawSlice,
      parentText,
      wasPretty: rawSlice.includes("\n"),
      parentLang,
    },
    formatted.text
  );
}

async function openUnescapedSelectionFromTab(
  sourceTab: DocTab,
  sourceRt: PaneRuntime,
  selText: string
): Promise<void> {
  if (!sourceTab.doc) return;
  const res = tryUnescapeSelectionToJson(selText);
  if (!res.ok) {
    toast(res.error, "error");
    return;
  }
  const parentText = sourceRt.text?.collect() ?? sourceTab.doc.text ?? "";
  const idx = parentText.indexOf(selText);
  const from = idx >= 0 ? idx : 0;
  const to = idx >= 0 ? idx + selText.length : 0;
  await openNestedFrameInLinkedView(
    sourceTab,
    sourceRt,
    {
      sourceMode: "selection",
      label: "选区 JSON",
      path: "selection",
      from,
      to,
      parentSnapshot: selText,
      parentText,
      wasPretty: false,
      parentLang: "other",
    },
    res.text
  );
}

async function navigateNestedBreadcrumb(
  tab: DocTab,
  targetDepth: number
): Promise<void> {
  const link = tab.nestedLink;
  if (!link) return;
  if (targetDepth === -1) {
    const parentPane = findPaneByTabId(link.parentTabId);
    if (isSplit() && parentPane !== null) {
      focusPane(parentPane);
      const firstFrame = link.stack[0];
      if (firstFrame) panesRt[parentPane].text?.scrollToOffset(firstFrame.from);
    } else if (findTabById(link.parentTabId)) {
      switchDocTab(link.parentTabId);
    }
    return;
  }
  if (targetDepth < 0 || targetDepth >= link.stack.length - 1) return;
  if (link.hasPendingEdits) {
    const res = await confirmDialog({
      title: "当前嵌套视图有未写回的修改",
      message: "跳转层级前，是否先将修改写回当前层级？",
      confirmLabel: "写回并跳转",
      altLabel: "放弃并返回",
      cancelLabel: "取消",
    });
    if (res === "cancel") return;
    if (res === "confirm") {
      const ok = await applyNestedWriteBack(tab);
      if (!ok) return;
    }
  }
  const nextChild = link.stack[targetDepth + 1]!;
  const targetFrame = link.stack[targetDepth]!;
  const restoredText = nextChild.parentText;
  link.stack.length = targetDepth + 1;
  link.editable = false;
  link.hasPendingEdits = false;
  link.writeBackStyle = targetFrame.wasPretty ? "pretty" : "minify";
  if (tab.doc) {
    tab.doc.text = restoredText;
    tab.doc.name = `${targetFrame.label}.json`;
  }
  tab.dirty = false;
  const rt = findPaneRtByTabId(tab.id);
  if (rt?.text) {
    rt.text.setReadOnly(true);
    rt.text.setText(restoredText, { silent: true });
    rt.text.scrollToOffset(0);
    renderPaneHeader(rt, tab, isSplit());
  }
  renderDocTabs();
  if (tab.id === store.activeTabId) refreshTitle();
}

function encodeFrameWriteBack(
  frame: NestedBreadcrumbFrame,
  editedText: string,
  parentText: string,
  from: number,
  style: "minify" | "pretty"
): { ok: true; replacement: string } | { ok: false; error: string } {
  if (frame.sourceMode === "container") {
    return encodeContainerWriteBack(editedText, parentText, from);
  }
  const res = encodeNestedJsonWriteBack(editedText, style);
  if (!res.ok) return res;
  if (frame.sourceMode === "selection") {
    const trimmedSnap = frame.parentSnapshot.trim();
    if (!(trimmedSnap.startsWith('"') && trimmedSnap.endsWith('"'))) {
      return { ok: true, replacement: res.rawLiteral.slice(1, -1) };
    }
  }
  return { ok: true, replacement: res.rawLiteral };
}

function hasSemanticJsonDrift(
  currentSlice: string,
  snapshotSlice: string,
  sourceMode: NestedBreadcrumbFrame["sourceMode"]
): boolean {
  if (currentSlice === snapshotSlice) return false;
  if (sourceMode === "nested-string") {
    const cur = unwrapNestedJsonString(currentSlice);
    const snap = unwrapNestedJsonString(snapshotSlice);
    if (cur.ok && snap.ok) return cur.prettyText !== snap.prettyText;
    return true;
  }
  if (sourceMode === "container") {
    const cur = formatJsonLossless(currentSlice);
    const snap = formatJsonLossless(snapshotSlice);
    if (cur.ok && snap.ok) return cur.text !== snap.text;
    return true;
  }
  return true;
}

async function applyNestedWriteBack(tab: DocTab): Promise<boolean> {
  const link = tab.nestedLink;
  if (!link || link.stack.length === 0) return false;
  const rt = findPaneRtByTabId(tab.id);
  const editedText = rt?.text?.collect() ?? tab.doc?.text ?? "";

  const syntaxCheck = formatJsonLossless(editedText);
  if (!syntaxCheck.ok) {
    const diags = rt?.text?.validate() ?? [];
    const first = diags[0];
    if (first) {
      rt?.text?.scrollToLine(first.line);
      toast(`第 ${first.line} 行: ${first.message}`, "error");
    } else {
      toast(`JSON 语法错误，无法写回: ${syntaxCheck.error}`, "error");
    }
    return false;
  }

  let curText = editedText;
  for (let i = link.stack.length - 1; i > 0; i--) {
    const frame = link.stack[i]!;
    const style = frame.wasPretty ? "pretty" : "minify";
    const encoded = encodeFrameWriteBack(
      frame,
      curText,
      frame.parentText,
      frame.from,
      style
    );
    if (!encoded.ok) {
      toast(encoded.error, "error");
      return false;
    }
    const nextParent =
      frame.parentText.slice(0, frame.from) +
      encoded.replacement +
      frame.parentText.slice(frame.to);
    frame.parentText = nextParent;
    frame.to = frame.from + encoded.replacement.length;
    frame.parentSnapshot = encoded.replacement;
    curText = nextParent;
  }

  const rootFrame = link.stack[0]!;
  const parentTab = findTabById(link.parentTabId);
  if (!parentTab?.doc) {
    toast("找不到原文档标签页，可使用「另存为」导出保存", "error");
    return false;
  }
  const parentRt = findPaneRtByTabId(parentTab.id);
  if (parentRt?.text?.isReadOnly()) {
    toast("原文档当前处于只读模式，请先取消只读再写回", "error");
    return false;
  }

  const parentText = parentRt?.text?.collect() ?? parentTab.doc.text ?? "";
  let targetFrom = rootFrame.from;
  let targetTo = rootFrame.to;

  if (parentText.slice(targetFrom, targetTo) !== rootFrame.parentSnapshot) {
    if (rootFrame.sourceMode === "selection") {
      if (targetTo <= targetFrom || parentText.slice(targetFrom, targetTo) !== rootFrame.parentSnapshot) {
        const res = await confirmDialog({
          title: "原文档选区已变化",
          message: "原文档内容在打开后发生过变动，是否仍按当前内容写回？",
          confirmLabel: "覆盖写回",
          cancelLabel: "取消",
        });
        if (res !== "confirm") return false;
      }
    } else {
      const loc = findJsonNodeByPath(
        parentText,
        rootFrame.path,
        rootFrame.sourceMode,
        rootFrame.parentLang === "jsonl" ? "jsonl" : "json"
      );
      if (!loc) {
        toast("原文档中已找不到该字段，可使用「另存为」导出保存", "error");
        return false;
      }
      targetFrom = loc.from;
      targetTo = loc.to;
      const liveSlice = parentText.slice(targetFrom, targetTo);
      if (
        hasSemanticJsonDrift(
          liveSlice,
          rootFrame.parentSnapshot,
          rootFrame.sourceMode
        )
      ) {
        const res = await confirmDialog({
          title: "原字段内容已变更",
          message: `原文档中的「${rootFrame.label}」已被修改，是否仍用当前内容覆盖写回？`,
          confirmLabel: "覆盖写回",
          cancelLabel: "取消",
        });
        if (res !== "confirm") return false;
      }
    }
  }

  const encodedRoot = encodeFrameWriteBack(
    rootFrame,
    curText,
    parentText,
    targetFrom,
    link.writeBackStyle
  );
  if (!encodedRoot.ok) {
    toast(encodedRoot.error, "error");
    return false;
  }

  if (parentRt?.text) {
    parentRt.text.replaceRange(targetFrom, targetTo, encodedRoot.replacement);
  } else {
    parentTab.doc.text =
      parentText.slice(0, targetFrom) +
      encodedRoot.replacement +
      parentText.slice(targetTo);
    markTabDirty(parentTab);
  }

  rootFrame.from = targetFrom;
  rootFrame.to = targetFrom + encodedRoot.replacement.length;
  rootFrame.parentSnapshot = encodedRoot.replacement;
  rootFrame.parentText =
    parentRt?.text?.collect() ?? parentTab.doc.text ?? parentText;

  if (tab.doc) tab.doc.text = editedText;
  link.hasPendingEdits = false;
  tab.dirty = false;
  if (rt) renderPaneHeader(rt, tab, isSplit());
  renderDocTabs();
  if (tab.id === store.activeTabId) refreshTitle();
  toast(`已写回「${rootFrame.label}」（原文件尚未保存到磁盘）`, "success");
  return true;
}

function discardNestedEdits(tab: DocTab): void {
  const link = tab.nestedLink;
  if (!link || link.stack.length === 0) return;
  const topFrame = link.stack[link.stack.length - 1]!;
  let restored = "";
  if (topFrame.sourceMode === "nested-string") {
    const res = unwrapNestedJsonString(topFrame.parentSnapshot);
    if (!res.ok) return;
    restored = res.prettyText;
  } else if (topFrame.sourceMode === "container") {
    const res = formatJsonLossless(topFrame.parentSnapshot);
    if (!res.ok) return;
    restored = res.text;
  } else {
    const res = tryUnescapeSelectionToJson(topFrame.parentSnapshot);
    if (!res.ok) return;
    restored = res.text;
  }
  if (tab.doc) tab.doc.text = restored;
  link.hasPendingEdits = false;
  link.editable = false;
  tab.dirty = false;
  const rt = findPaneRtByTabId(tab.id);
  if (rt?.text) {
    rt.text.setReadOnly(true);
    rt.text.setText(restored, { silent: true });
    renderPaneHeader(rt, tab, isSplit());
  }
  renderDocTabs();
  if (tab.id === store.activeTabId) refreshTitle();
}

function detachNestedTab(tab: DocTab): void {
  if (!tab.nestedLink) return;
  const wasPending = tab.nestedLink.hasPendingEdits;
  tab.nestedLink = undefined;
  tab.dirty = wasPending;
  const rt = findPaneRtByTabId(tab.id);
  if (rt?.text) {
    rt.text.setReadOnly(false);
    renderPaneHeader(rt, tab, isSplit());
  }
  renderDocTabs();
  if (tab.id === store.activeTabId) refreshTitle();
  toast("已独立为新标签页", "success");
}

const closingTabs = new Set<string>();

async function closeDocTab(tabId: string): Promise<boolean> {
  if (closingTabs.has(tabId)) return false;
  const tab = findTabById(tabId);
  if (!tab) return true;
  closingTabs.add(tabId);
  try {
    if (tab.nestedLink?.hasPendingEdits) {
      if (store.activeTabId !== tabId) switchDocTab(tabId);
      const res = await confirmDialog({
        title: "嵌套视图有未写回的修改",
        message: `关闭前是否将“${tab.doc?.name ?? "嵌套 JSON"}”的修改写回原字段？`,
        confirmLabel: "写回并关闭",
        altLabel: "放弃并关闭",
        cancelLabel: "取消",
      });
      if (res === "cancel") return false;
      if (res === "confirm") {
        const ok = await applyNestedWriteBack(tab);
        if (!ok) return false;
      }
    } else if (tab.dirty && tab.doc && !tab.nestedLink) {
      if (store.activeTabId !== tabId) switchDocTab(tabId);
      const res = await confirmDialog({
        title: "有未保存的更改",
        message: `是否保存对“${tab.doc.name}”的更改后再关闭？`,
        confirmLabel: "保存并关闭",
        altLabel: "不保存关闭",
        cancelLabel: "取消",
      });
      if (res === "cancel") return false;
      if (res === "confirm") {
        const ok = await saveDoc(false);
        if (!ok) return false;
      }
    }
    const linkedChild = !tab.nestedLink ? findNestedTabByParent(tabId) : undefined;
    if (linkedChild?.nestedLink) {
      if (linkedChild.nestedLink.hasPendingEdits) {
        linkedChild.nestedLink = undefined;
        linkedChild.dirty = true;
      } else {
        const childRt = findPaneRtByTabId(linkedChild.id);
        if (childRt) teardownPane(childRt, { skipSync: true });
        removeTab(linkedChild.id);
      }
    }
    const mountedRt = findPaneRtByTabId(tabId);
    if (mountedRt) {
      if (mountedRt.idx === store.activePane) {
        if (fxDirty) commitFx();
        resetFxEditState();
        cancelPainters();
        closePopovers();
        findBar.close();
      }
      if (isSplit()) {
        const otherIdx: 0 | 1 = mountedRt.idx === 0 ? 1 : 0;
        snapshotPane(panesRt[otherIdx]);
      }
      teardownPane(mountedRt, { skipSync: true });
    }
    if (tab.doc?.kind === "web") {
      const metaTimer = metaSyncTimers.get(tabId);
      if (metaTimer !== undefined) {
        window.clearTimeout(metaTimer);
        metaSyncTimers.delete(tabId);
      }
      webTabMgr.closeTab(tabId);
      webFindAdapters.delete(tabId);
      pendingTitleVisitSync.delete(tabId);
      lastSyncedMetaByTab.delete(tabId);
      lastRecordedCanonicalByTab.delete(tabId);
      lastHistoryMetaByTab.delete(tabId);
    }
    const { wasActive, collapsedSplit, nextTab } = removeTab(tabId);
    if (store.tabs.length === 0 || !nextTab) {
      welcome();
    } else if (wasActive || collapsedSplit || mountedRt) {
      reconcilePanes();
    } else {
      renderDocTabs();
    }
    return true;
  } finally {
    closingTabs.delete(tabId);
  }
}

async function closeOtherTabs(keepId: string): Promise<void> {
  const targets = store.tabs.filter((t) => t.id !== keepId).map((t) => t.id);
  for (const id of targets) {
    if (!(await closeDocTab(id))) break;
  }
}

async function closeTabsToRight(fromId: string): Promise<void> {
  const idx = store.tabs.findIndex((t) => t.id === fromId);
  if (idx < 0) return;
  const targets = store.tabs.slice(idx + 1).map((t) => t.id);
  for (const id of targets) {
    if (!(await closeDocTab(id))) break;
  }
}

function stepDocTab(delta: 1 | -1): void {
  if (store.tabs.length <= 1 || !store.activeTabId) return;
  const idx = store.tabs.findIndex((t) => t.id === store.activeTabId);
  if (idx < 0) return;
  const next = store.tabs[(idx + delta + store.tabs.length) % store.tabs.length];
  if (next) switchDocTab(next.id);
}

function switchPaneSheet(rt: PaneRuntime, tab: DocTab, i: number): void {
  if (isSplit() && store.activePane !== rt.idx) {
    focusPane(rt.idx);
  }
  if (fxDirty) commitFx();
  resetFxEditState();
  tab.scrollTop = 0;
  tab.scrollLeft = 0;
  mountPaneSheet(rt, tab, i);
  if (rt.idx === store.activePane && findBar.isOpen()) {
    findBar.refresh();
  }
}

function welcome(): void {
  cancelActiveInlineRename();
  resetFxEditState();
  cancelPainters();
  curDocxState = null;
  closePopovers();
  findBar.close();
  teardownPane(panesRt[0], { skipSync: true });
  teardownPane(panesRt[1], { skipSync: true });
  setActiveTabId(null);
  delete document.body.dataset.hasTabs;
  delete document.body.dataset.split;
  document.body.dataset.kind = "none";
  main.style.setProperty("--split-ratio", "50%");
  splitResizer.classList.add("hidden");
  panesRt[1].paneEl.classList.add("hidden");
  panesRt[0].paneEl.classList.add("active-pane");
  panesRt[1].paneEl.classList.remove("active-pane");
  panesRt[0].paneEl.dataset.kind = "none";
  panesRt[1].paneEl.dataset.kind = "none";
  renderPaneHeader(panesRt[0], null, false);
  renderPaneHeader(panesRt[1], null, false);
  hideOutlineChrome();
  docTabsEl.innerHTML = "";
  clearSelPanel();
  renderWelcomeInto(panesRt[0].bodyEl, 0);
  if (store.tabs.length === 0) setTabsCollapsed(false, false);
  else syncBrandLogoDrawer();
  refreshTitle();
  syncFolderSidebarTabs();
  syncToolbarClampLayout();
}

async function refreshPrefs(): Promise<void> {
  try {
    const prev = JSON.stringify({
      recent: store.prefs.recent,
      recentFolders: store.prefs.recentFolders,
      recentGroups: store.prefs.recentGroups ?? [],
      recentFolderGroups: store.prefs.recentFolderGroups ?? [],
    });
    store.prefs = await api.getPrefs();
    applyAppearance(store.prefs);
    syncSidebarLists();
    scheduleSyncNativeExcerptMenu();
    const next = JSON.stringify({
      recent: store.prefs.recent,
      recentFolders: store.prefs.recentFolders,
      recentGroups: store.prefs.recentGroups ?? [],
      recentFolderGroups: store.prefs.recentFolderGroups ?? [],
    });
    if (next !== prev) {
      refreshOpenWelcomes();
    }
  } catch {
    /* ignore */
  }
}

async function toggleRecentPopover(fromKeyboard = false): Promise<void> {
  if (getActivePopoverTag() === "recent") {
    closePopovers();
    return;
  }
  const prev = JSON.stringify({
    recent: store.prefs.recent,
    recentFolders: store.prefs.recentFolders,
    recentGroups: store.prefs.recentGroups ?? [],
    recentFolderGroups: store.prefs.recentFolderGroups ?? [],
  });
  try {
    const [prefsRes, webDocsRes] = await Promise.all([
      api.getPrefs(),
      api.getWebDocs().catch(() => null),
    ]);
    store.prefs = prefsRes;
    syncSidebarLists();
    if (webDocsRes) {
      store.webDocs = webDocsRes;
      renderWebDocsSidebar();
    }
  } catch {
    /* fall back to cached store.prefs */
  }
  if (!store.doc && !isSplit()) {
    const next = JSON.stringify({
      recent: store.prefs.recent,
      recentFolders: store.prefs.recentFolders,
      recentGroups: store.prefs.recentGroups ?? [],
      recentFolderGroups: store.prefs.recentFolderGroups ?? [],
    });
    if (next !== prev) {
      refreshOpenWelcomes();
    }
    const firstItem = panesRt[0].bodyEl.querySelector<HTMLElement>(".w-recent-item");
    if (firstItem) firstItem.focus();
    else toast("暂无历史记录", "info");
    return;
  }

  btnRecent.classList.add("active");
  btnRecent.setAttribute("aria-expanded", "true");
  const activeWebTab = getActiveTab();
  openRecentPopover(btnRecent, {
    items: store.prefs.recent,
    folders: store.prefs.recentFolders,
    docGroups: store.prefs.recentGroups ?? [],
    folderGroups: store.prefs.recentFolderGroups ?? [],
    webDocs: store.webDocs.items,
    webGroups: store.webDocs.groups,
    currentPath: store.doc?.kind === "web" ? undefined : store.doc?.path || undefined,
    currentFolderPath: store.folder?.path || undefined,
    currentWebUrl:
      activeWebTab?.doc?.kind === "web"
        ? (activeWebTab.web?.canonicalUrl ?? activeWebTab.doc.path)
        : undefined,
    openPaths: new Set(
      store.tabs
        .filter((t) => t.doc?.kind !== "web")
        .map((t) => t.doc?.path)
        .filter((p): p is string => Boolean(p))
    ),
    openWebUrls: new Set(
      store.tabs
        .filter((t) => t.doc?.kind === "web")
        .map((t) => t.web?.canonicalUrl ?? t.doc?.path)
        .filter((u): u is string => Boolean(u))
    ),
    inEditor: true,
    autoFocus: fromKeyboard,
    onOpen: (path) => void openRecentFile(path),
    onOpenFolder: (path) => void openFolderPath(path),
    onOpenWebDoc: (url) => void openWebUrl(url),
    onOpenExternalWebDoc: (url) => void openExternalUrl(url),
    onOpenWebUrlDialog: () => void openWebUrlDialog(),
    onReveal: (path) => void revealFile(path, false),
    onRevealFolder: (path) => void revealFile(path, true),
    onRemove: async (path) => {
      try {
        store.prefs = await api.removeRecent({ path });
        syncSidebarLists();
      } catch (e) {
        toast(errMsg(e), "error");
      }
      return store.prefs.recent;
    },
    onRemoveFolder: async (path) => {
      try {
        store.prefs = await api.removeRecentFolder({ path });
        syncSidebarLists();
      } catch (e) {
        toast(errMsg(e), "error");
      }
      return store.prefs.recentFolders;
    },
    onRemoveWebDoc: async (id) => {
      try {
        store.webDocs = await api.deleteWebDoc({ id });
        refreshAllWebChrome();
      } catch (e) {
        toast(errMsg(e), "error");
      }
      return store.webDocs.items;
    },
    onClear: async () => {
      try {
        store.prefs = await api.removeRecent({ all: true });
        syncSidebarLists();
        toast("已清空历史打开文件", "info");
      } catch (e) {
        toast(errMsg(e), "error");
      }
      return store.prefs.recent;
    },
    onClearFolders: async () => {
      try {
        store.prefs = await api.removeRecentFolder({ all: true });
        syncSidebarLists();
        toast("已清空历史文件夹", "info");
      } catch (e) {
        toast(errMsg(e), "error");
      }
      return store.prefs.recentFolders;
    },
    onClearWebHistory: async () => {
      try {
        store.webDocs = await api.deleteWebDoc({ clearHistory: true });
        refreshAllWebChrome();
        toast("已清空未归类网页", "info");
      } catch (e) {
        toast(errMsg(e), "error");
      }
      return store.webDocs.items;
    },
    onOpenDialog: () => void openDialog(),
    onOpenFolderDialog: () => void openFolderDialog(),
    onSetRecentGroup: (path, groupId) => setDocGroup(path, groupId),
    onSetRecentFolderGroup: (path, groupId) => setFolderGroup(path, groupId),
    onCreateGroup: (scope) => promptCreateScopedGroup(scope),
    onRenameGroup: (scope, group) => promptRenameScopedGroup(scope, group),
    onRecolorGroup: (scope, group, color) =>
      recolorScopedGroup(scope, group, color),
    onDeleteGroup: (scope, group) => confirmDeleteScopedGroup(scope, group),
    onClose: () => {
      btnRecent.classList.remove("active");
      btnRecent.setAttribute("aria-expanded", "false");
    },
  });
}

async function openRecentFile(path: string): Promise<void> {
  const existing = findTabByPath(path);
  if (existing) {
    const cur = getActiveTab();
    if (existing.id === store.activeTabId) {
      toast("当前标签页已打开该文件", "info");
    } else {
      switchDocTab(existing.id);
      if (cur && cur.doc === null && cur.id !== existing.id) {
        removeTab(cur.id);
        reconcilePanes();
      }
      toast("已切换到已打开的标签页", "info");
    }
    return;
  }
  try {
    const doc = await api.open(path);
    openDocInTab(doc);
    void refreshPrefs();
  } catch (e) {
    toast(errMsg(e), "error");
    void refreshPrefs();
  }
}

async function removeRecentItem(path: string): Promise<void> {
  try {
    store.prefs = await api.removeRecent({ path });
    syncSidebarLists();
    refreshOpenWelcomes();
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

async function clearAllRecent(): Promise<void> {
  try {
    store.prefs = await api.removeRecent({ all: true });
    syncSidebarLists();
    refreshOpenWelcomes();
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

async function removeRecentFolderItem(path: string): Promise<void> {
  try {
    store.prefs = await api.removeRecentFolder({ path });
    syncSidebarLists();
    refreshOpenWelcomes();
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

async function clearAllRecentFolders(): Promise<void> {
  try {
    store.prefs = await api.removeRecentFolder({ all: true });
    syncSidebarLists();
    refreshOpenWelcomes();
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

async function openDialog(): Promise<void> {
  try {
    const r = await api.dialogPick();
    if (r.cancelled || !r.path) return;
    const existing = findTabByPath(r.path);
    if (existing) {
      const cur = getActiveTab();
      switchDocTab(existing.id);
      if (cur && cur.doc === null && cur.id !== existing.id) {
        removeTab(cur.id);
        reconcilePanes();
      }
      toast("已切换到已打开的文档", "info");
      return;
    }
    const doc = await api.open(r.path);
    openDocInTab(doc);
    void refreshPrefs();
  } catch (e) {
    toast(errMsg(e), "error");
  }
}

async function newDoc(kind: NewDocFormat): Promise<void> {
  const name = uniqueUntitledName(kind);
  if (kind === "docx") {
    openDocInTab({
      kind: "docx",
      name,
      path: "",
      blocks: [{ orig: -1, type: "p", text: "" }],
    });
    activeDocx()?.focus();
    toast("已新建空白文档，保存时选择路径", "info");
    return;
  }
  if (kind === "md") {
    openDocInTab({
      kind: "md",
      name,
      path: "",
      markdown: "",
    });
    activeMd()?.focus();
    toast("已新建空白 Markdown，保存时选择路径", "info");
    return;
  }
  if (kind === "xlsx" || kind === "csv") {
    const cells = emptyGrid(50, 10).map((r) => r.map((v) => ({ v })));
    openDocInTab({
      kind,
      name,
      path: "",
      sheets: [
        {
          name: kind === "csv" ? "Sheet1" : "",
          newName: kind === "csv" ? undefined : "Sheet1",
          cells,
        },
      ],
    });
    toast(
      kind === "csv"
        ? "已新建空白 CSV 表格，保存时选择路径"
        : "已新建空白工作簿，保存时选择路径",
      "info"
    );
    return;
  }
  openDocInTab({
    kind: "text",
    name,
    path: "",
    text: "",
    lang: kind,
    eol: "lf",
  });
  activeText()?.focus();
  toast(`已新建空白 ${TEXT_FORMATS[kind].label}，保存时选择路径`, "info");
}

function openNewDocPicker(focusPaneIdx?: 0 | 1): void {
  closePopovers();
  if (focusPaneIdx !== undefined && isSplit() && store.activePane !== focusPaneIdx) {
    setActivePane(focusPaneIdx);
  }
  openNewDocModal({
    defaultFormat: DEFAULT_NEW_FORMAT,
    onCreate: (fmt) => {
      if (focusPaneIdx !== undefined && isSplit() && store.activePane !== focusPaneIdx) {
        setActivePane(focusPaneIdx);
      }
      void newDoc(fmt);
    },
  });
}

/* ---- save ---- */

function collectDoc(targetTab: DocTab = getActiveTab()!): Doc {
  const d = targetTab.doc!;
  const rt = findPaneRtByTabId(targetTab.id);
  if (d.kind === "docx") {
    const blocks = rt?.docx ? rt.docx.collect() : (d.blocks ?? []);
    if (rt?.docx) d.blocks = blocks;
    return { kind: d.kind, name: d.name, path: d.path, blocks };
  }
  if (d.kind === "md") {
    const markdown = rt?.md ? rt.md.collect() : (d.markdown ?? "");
    if (!rt?.md) d.markdown = markdown;
    return { kind: d.kind, name: d.name, path: d.path, markdown };
  }
  if (d.kind === "text") {
    const text = rt?.text ? rt.text.collect() : (d.text ?? "");
    const lang = rt?.text ? rt.text.getState().lang : docTextLang(d);
    if (rt?.text) {
      d.text = text;
      d.lang = lang;
    }
    return {
      kind: d.kind,
      name: d.name,
      path: d.path,
      text,
      lang,
      eol: d.eol ?? "lf",
      bom: d.bom,
    };
  }
  if (rt?.sheet) rt.sheet.sync();
  return {
    kind: d.kind,
    name: d.name,
    path: d.path,
    sheets: d.sheets!.map((s, i) => {
      const vals = targetTab.sheetData[i]!;
      const grid = targetTab.sheetStyle[i] ?? [];
      const merges = targetTab.sheetMerges[i] ?? [];
      let mergeR = 0;
      let mergeC = 0;
      for (const m of merges) {
        if (m.r + m.rs > mergeR) mergeR = m.r + m.rs;
        if (m.c + m.cs > mergeC) mergeC = m.c + m.cs;
      }
      const hasStyle = (cs: CellStyle | undefined): boolean =>
        !!cs &&
        !!(
          cs.b ||
          cs.i ||
          cs.u ||
          cs.st ||
          cs.sz ||
          cs.c ||
          cs.bg ||
          cs.al ||
          cs.va ||
          cs.w ||
          (cs.bd && cs.bd !== "none") ||
          (cs.nf && cs.nf !== "General")
        );
      const used = (r: number, c: number) =>
        (vals[r]?.[c] ?? "") !== "" || hasStyle(grid[r]?.[c]);
      let rows = Math.max(vals.length, grid.length);
      const rowUsed = (r: number) =>
        (vals[r] ?? []).some((_, c) => used(r, c)) ||
        (grid[r] ?? []).some((cs) => hasStyle(cs));
      while (rows > Math.max(1, mergeR) && !rowUsed(rows - 1)) rows--;
      let cols = Math.max(
        1,
        maxRowWidth(vals.slice(0, rows)),
        maxRowWidth(grid.slice(0, rows))
      );
      const colUsed = (c: number): boolean => {
        for (let ri = 0; ri < rows; ri++) {
          if (used(ri, c)) return true;
        }
        return false;
      };
      while (cols > Math.max(1, mergeC) && !colUsed(cols - 1)) cols--;
      const fr = targetTab.sheetFreeze[i];
      const widths = targetTab.sheetWidths[i];
      return {
        name: s.name,
        newName: s.newName,
        cells: Array.from({ length: rows }, (_, ri) =>
          Array.from({ length: cols }, (_, ci) => {
            const st = grid[ri]?.[ci];
            const v = vals[ri]?.[ci] ?? "";
            return st ? { v, s: st } : { v };
          })
        ),
        merges,
        colWidths: widths?.length ? widths : undefined,
        freezeRow: fr?.row || 0,
        freezeCol: fr?.col || 0,
        clearFreeze: fr?.cleared || undefined,
      };
    }),
  };
}

function syncSavedMdImageContext(
  targetTab: DocTab,
  doc: Doc,
  imageRewrites?: Record<string, string>
): void {
  if (doc.kind !== "md") return;
  const mounted = findPaneRtByTabId(targetTab.id)?.md;
  if (mounted) {
    mounted.updateDocContext(doc.path, imageRewrites);
  } else if (imageRewrites && doc.markdown) {
    let md = doc.markdown;
    for (const [from, to] of Object.entries(imageRewrites)) {
      if (from && from !== to) md = md.split(from).join(to);
    }
    doc.markdown = md;
  }
}

async function saveViaDialog(targetTab: DocTab, payload: Doc): Promise<boolean> {
  const doc = targetTab.doc!;
  const prevName = doc.name;
  const r = await api.saveAs(doc.name);
  if (r.cancelled || !r.path) return false;
  payload.path = r.path;
  const saved = await api.saveTo(r.path, payload);
  doc.path = saved.path || r.path;
  doc.name = saved.name || baseName(r.path);
  syncRenamedTextLang(targetTab, doc, prevName, doc.name);
  syncSavedMdImageContext(targetTab, doc, saved.imageRewrites);
  return true;
}

async function saveDoc(
  forceAs = false,
  targetTab: DocTab | null = getActiveTab()
): Promise<boolean> {
  if (EMBED_MODE && embedReadOnly) {
    toast("只读预览模式，不可保存", "info");
    return false;
  }
  const d = targetTab?.doc;
  if (!targetTab || !d) {
    toast("没有打开的文档", "error");
    return false;
  }
  if (d.kind === "web") {
    void openCategorizeForWebTab(targetTab);
    return true;
  }
  if (!forceAs && targetTab.nestedLink) {
    return await applyNestedWriteBack(targetTab);
  }
  try {
    const payload = collectDoc(targetTab);
    let ok: boolean;
    if (forceAs || !d.path) {
      ok = await saveViaDialog(targetTab, payload);
    } else {
      const r = await api.save(payload);
      if ("needPath" in r) {
        ok = await saveViaDialog(targetTab, payload);
      } else {
        if (r.path) d.path = r.path;
        if (r.name) d.name = r.name;
        syncSavedMdImageContext(targetTab, d, r.imageRewrites);
        ok = true;
      }
    }
    if (!ok) return false;
    targetTab.dirty = false;
    if (targetTab.id === store.activeTabId) refreshTitle();
    if (isSplit()) {
      const rt = findPaneRtByTabId(targetTab.id);
      if (rt) renderPaneHeader(rt, targetTab, true);
    }
    renderDocTabs();
    syncFolderSidebarTabs();
    if (d.path) maybeRefreshFolderForPath(d.path);
    void refreshPrefs();
    if (EMBED_MODE) {
      postToParent({ type: "pagey:saved", path: d.path || "", name: d.name || "" });
      postToParent({
        type: "pagey:dirty",
        dirty: false,
        path: d.path || "",
        name: d.name || "",
      });
    }
    toast("已保存", "success");
    return true;
  } catch (e) {
    toast(errMsg(e), "error");
    return false;
  }
}

let quitInProgress = false;

async function quitApp(): Promise<void> {
  if (quitInProgress) return;
  quitInProgress = true;
  let quitting = false;
  try {
    const dirtyTabs = store.tabs.filter((t) => t.dirty && t.doc);
    if (dirtyTabs.length > 0) {
      (window as PageyWindowApi).__pageyFocusWindow?.();
    }
    if (dirtyTabs.length === 1) {
      const t = dirtyTabs[0]!;
      if (store.activeTabId !== t.id) switchDocTab(t.id);
      const res = await confirmDialog({
        title: "有未保存的更改",
        message: `是否保存对“${t.doc!.name}”的更改后再退出？`,
        confirmLabel: "保存并退出",
        altLabel: "不保存退出",
        cancelLabel: "取消",
      });
      if (res === "cancel") return;
      if (res === "confirm") {
        const ok = await saveDoc(false);
        if (!ok) return;
      }
    } else if (dirtyTabs.length > 1) {
      const names = dirtyTabs.map((t) => `“${t.doc!.name}”`).join("、");
      const res = await confirmDialog({
        title: `有 ${dirtyTabs.length} 个文档未保存`,
        message: `${names} 存在未保存的更改，是否逐个保存后再退出？`,
        confirmLabel: "逐个保存并退出",
        altLabel: "全部放弃并退出",
        cancelLabel: "取消",
      });
      if (res === "cancel") return;
      if (res === "confirm") {
        for (const t of dirtyTabs) {
          if (store.activeTabId !== t.id) switchDocTab(t.id);
          const ok = await saveDoc(false);
          if (!ok) return;
        }
      }
    }
    try {
      await api.quit();
      quitting = true;
    } catch {
      // Headless --serve mode has no native window to quit.
    }
  } finally {
    if (!quitting) quitInProgress = false;
  }
}

function handleCloseTabOrWindow(): void {
  if (quitInProgress) return;
  if (closeActiveModal()) return;
  if (store.tabs.length > 0 && store.activeTabId) {
    void closeDocTab(store.activeTabId);
  } else if (!EMBED_MODE) {
    void quitApp();
  }
}

/* ---- clipboard bridge (WKWebView has no Edit menu) ---- */

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "color",
]);

function editField(): HTMLTextAreaElement | HTMLInputElement | null {
  const ae = document.activeElement;
  if (ae instanceof HTMLTextAreaElement) return ae;
  if (
    ae instanceof HTMLInputElement &&
    !NON_TEXT_INPUT_TYPES.has(ae.type.toLowerCase())
  ) {
    return ae;
  }
  return null;
}

function textClipboard(k: string, el: HTMLTextAreaElement | HTMLInputElement): void {
  const s = el.selectionStart ?? 0;
  const t = el.selectionEnd ?? 0;
  if (k === "v") {
    api
      .getClipboard()
      .then(({ text }) => {
        el.setRangeText(text, el.selectionStart ?? 0, el.selectionEnd ?? 0, "end");
        el.dispatchEvent(new Event("input", { bubbles: true }));
      })
      .catch((e) => toast(errMsg(e), "error"));
  } else if (s !== t) {
    api.setClipboard(el.value.slice(s, t)).catch((e) => toast(errMsg(e), "error"));
    if (k === "x") {
      el.setRangeText("", s, t, "start");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
}

const isMdSourceField = (
  el: HTMLTextAreaElement | HTMLInputElement | null
): boolean => !!el && el.classList.contains("md-source");

function pasteIntoDocx(
  targetDocx: DocxHandle | null = activeDocx(),
  targetTab: DocTab | null = getActiveTab(),
  paneIdx: 0 | 1 = store.activePane
): void {
  api
    .getClipboard()
    .then(({ text }) => {
      targetDocx?.focus();
      document.execCommand("insertText", false, text);
      if (targetTab) markTabDirty(targetTab, paneIdx);
    })
    .catch((err) => toast(errMsg(err), "error"));
}

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif)$/i;
const isImageFile = (f: File): boolean =>
  f.type.startsWith("image/") || IMAGE_FILE_EXT_RE.test(f.name);

async function uploadAndInsertMdImages(
  files: File[],
  targetMd: MdHandle | null = activeMd(),
  targetTab: DocTab | null = getActiveTab(),
  paneIdx: 0 | 1 = store.activePane
): Promise<void> {
  const imageFiles = files.filter(isImageFile);
  if (imageFiles.length === 0 || !targetMd || !targetTab?.doc) return;
  const docPath = targetTab.doc.path || "";
  const refs: MdImageRef[] = [];
  let uploadErr: unknown = null;
  try {
    for (const file of imageFiles) {
      const buf = await file.arrayBuffer();
      const ref = await api.mdUploadImage(docPath, file.name || "image.png", buf);
      refs.push(ref);
    }
  } catch (err) {
    uploadErr = err;
  }
  if (refs.length > 0) {
    targetMd.insertImages(refs);
    markTabDirty(targetTab, paneIdx);
  }
  if (uploadErr !== null) {
    toast(errMsg(uploadErr), "error");
  }
}

function openHtmlImagePicker(
  targetMd: MdHandle,
  targetTab: DocTab,
  paneIdx: 0 | 1
): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*,.heic,.heif,.tiff,.tif,.bmp";
  input.multiple = true;
  input.style.display = "none";
  input.onchange = () => {
    const files = Array.from(input.files ?? []);
    input.remove();
    if (files.length > 0) {
      void uploadAndInsertMdImages(files, targetMd, targetTab, paneIdx);
    }
  };
  input.addEventListener("cancel", () => input.remove());
  document.body.appendChild(input);
  input.click();
}

async function pickAndInsertMdImages(
  targetMd: MdHandle | null = activeMd(),
  targetTab: DocTab | null = getActiveTab(),
  paneIdx: 0 | 1 = store.activePane
): Promise<void> {
  if (!targetMd || !targetTab?.doc) return;
  try {
    const res = await api.mdPickImages(targetTab.doc.path || "");
    if ("images" in res && res.images?.length) {
      targetMd.insertImages(res.images);
      markTabDirty(targetTab, paneIdx);
    }
  } catch (e) {
    if (errMsg(e).includes("no window")) {
      openHtmlImagePicker(targetMd, targetTab, paneIdx);
    } else {
      toast(errMsg(e), "error");
    }
  }
}

function pasteIntoMd(
  targetMd: MdHandle | null = activeMd(),
  targetTab: DocTab | null = getActiveTab(),
  paneIdx: 0 | 1 = store.activePane
): void {
  if (!targetMd) return;
  api
    .mdPaste(targetTab?.doc?.path || "")
    .then((res) => {
      if (res.kind === "image") {
        const imgs = res.images?.length
          ? res.images
          : res.src
            ? [{ src: res.src, alt: res.alt ?? "image" }]
            : [];
        if (imgs.length > 0) {
          targetMd.insertImages(imgs);
          if (targetTab) markTabDirty(targetTab, paneIdx);
        }
      } else {
        targetMd.pasteText(res.text);
        if (targetTab) markTabDirty(targetTab, paneIdx);
      }
    })
    .catch((err) => toast(errMsg(err), "error"));
}

// Strips internal zero-width space sentinels used by WYSIWYG editors before writing to clipboard.
const sanitizePaperClipboardText = (text: string): string => text.replace(/\u200b/g, "");

function clipboardKey(k: string, e?: KeyboardEvent): void {
  const d = store.doc;
  const f = editField();
  if (f) {
    if (isMdSourceField(f) && k === "v" && d?.kind === "md") {
      e?.preventDefault();
      e?.stopImmediatePropagation();
      pasteIntoMd();
      return;
    }
    e?.preventDefault();
    e?.stopImmediatePropagation();
    textClipboard(k, f);
    return;
  }
  if (!d) {
    if (k === "c") {
      const sel = document.getSelection()?.toString() ?? "";
      if (sel) {
        e?.preventDefault();
        e?.stopImmediatePropagation();
        api.setClipboard(sel).catch((err) => toast(errMsg(err), "error"));
      }
    }
    return;
  }
  if (d.kind === "docx") {
    if (k === "v") {
      e?.preventDefault();
      e?.stopImmediatePropagation();
      pasteIntoDocx();
    } else if (k === "c" || k === "x") {
      const sel = sanitizePaperClipboardText(document.getSelection()?.toString() ?? "");
      if (!sel) return;
      e?.preventDefault();
      e?.stopImmediatePropagation();
      api.setClipboard(sel).catch((err) => toast(errMsg(err), "error"));
      if (k === "x") {
        document.execCommand("delete");
        const tab = getActiveTab();
        if (tab) markTabDirty(tab, store.activePane);
      }
    }
    return;
  }
  if (d.kind === "md") {
    const md = activeMd();
    if (!md) return;
    if (k === "v") {
      e?.preventDefault();
      e?.stopImmediatePropagation();
      pasteIntoMd();
    } else if ((k === "c" || k === "x") && (md.isSourceMode() || md.isSourceFocused())) {
      const sel = md.getSelection();
      if (!sel) return;
      e?.preventDefault();
      e?.stopImmediatePropagation();
      api.setClipboard(sel).catch((err) => toast(errMsg(err), "error"));
      if (k === "x") {
        md.replaceSelection("");
        const tab = getActiveTab();
        if (tab) markTabDirty(tab, store.activePane);
      }
    } else if (k === "c") {
      const sel = sanitizePaperClipboardText(md.getSelection());
      if (!sel) return;
      e?.preventDefault();
      e?.stopImmediatePropagation();
      api.setClipboard(sel).catch((err) => toast(errMsg(err), "error"));
    } else if (k === "x" && !md.isLargeFile()) {
      const sel = sanitizePaperClipboardText(md.getSelection());
      if (!sel) return;
      e?.preventDefault();
      e?.stopImmediatePropagation();
      api.setClipboard(sel).catch((err) => toast(errMsg(err), "error"));
      document.execCommand("delete");
      const tab = getActiveTab();
      if (tab) markTabDirty(tab, store.activePane);
    }
    return;
  }
  if (d.kind === "text") {
    const t = activeText();
    if (!t) return;
    if (k === "c" || k === "x") {
      const sel = t.getSelection();
      if (!sel) return;
      e?.preventDefault();
      e?.stopImmediatePropagation();
      api.setClipboard(sel).catch((err) => toast(errMsg(err), "error"));
      if (k === "x" && !t.getState().readOnly) {
        t.replaceSelection("");
      }
    } else {
      if (t.getState().readOnly) return;
      e?.preventDefault();
      e?.stopImmediatePropagation();
      api
        .getClipboard()
        .then(({ text }) => t.replaceSelection(text))
        .catch((err) => toast(errMsg(err), "error"));
    }
    return;
  }
  const s = activeSheet();
  if (!s) return;
  const inst = s.inst;
  if (k === "c" || k === "x") {
    const tsv = selectionTSV(inst);
    if (tsv === null) return;
    e?.preventDefault();
    e?.stopImmediatePropagation();
    api.setClipboard(tsv).catch((err) => toast(errMsg(err), "error"));
    if (k === "x") clearSelection(inst);
  } else {
    e?.preventDefault();
    e?.stopImmediatePropagation();
    api
      .getClipboard()
      .then(({ text }) => pasteTSV(inst, text))
      .catch((err) => toast(errMsg(err), "error"));
  }
}

function selectAllActive(e?: KeyboardEvent): void {
  const f = editField();
  if (f) {
    if (!e || !isMac || e.metaKey) {
      e?.preventDefault();
      e?.stopImmediatePropagation();
      f.select();
    }
    return;
  }
  if (e && isMac && !e.metaKey) return;
  const curSheet = activeSheet();
  if (store.doc?.kind === "docx") {
    e?.preventDefault();
    e?.stopImmediatePropagation();
    activeDocx()?.selectAll();
  } else if (store.doc?.kind === "md") {
    e?.preventDefault();
    e?.stopImmediatePropagation();
    activeMd()?.selectAll();
  } else if (store.doc?.kind === "text") {
    e?.preventDefault();
    e?.stopImmediatePropagation();
    activeText()?.selectAll();
  } else if (curSheet && isSheet()) {
    e?.preventDefault();
    e?.stopImmediatePropagation();
    curSheet.selectAll();
  }
}

/* ---- name box & formula bar ---- */

function commitFx(): void {
  const s = activeSheet();
  if (!s || !fxEditing || !fxDirty) {
    fxDirty = false;
    return;
  }
  const [c, r] = fxEditing;
  fxDirty = false;
  s.setCellValue(c, r, fxInput.value);
}

namebox.addEventListener("keydown", (e) => {
  e.stopPropagation();
  const s = activeSheet();
  const sel = activeSel();
  if (e.key === "Enter") {
    const m = /^([A-Za-z]{1,3}\d{1,7})(?::([A-Za-z]{1,3}\d{1,7}))?$/.exec(
      namebox.value.trim()
    );
    const a = m ? parseCellName(m[1]!) : null;
    const b = m && m[2] ? parseCellName(m[2]) : a;
    if (s && a && b) {
      try {
        s.selectGlobalRange(a[0], a[1], b[0], b[1]);
      } catch {
        /* out of range */
      }
    } else if (sel) {
      namebox.value = rangeName(...sel);
    }
    namebox.blur();
  } else if (e.key === "Escape") {
    if (sel) namebox.value = rangeName(...sel);
    namebox.blur();
  }
});

fxInput.addEventListener("focus", () => {
  const sel = activeSel();
  fxEditing = sel ? [sel[0], sel[1]] : null;
  fxDirty = false;
  fxCancelled = false;
  if (fxEditing) fxActions.classList.remove("hidden");
});

fxInput.addEventListener("input", () => {
  fxDirty = true;
});

fxInput.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (!activeSheet() || !fxEditing) return;
  if (e.key === "Enter") {
    e.preventDefault();
    commitFx();
    fxInput.blur();
  } else if (e.key === "Escape") {
    e.preventDefault();
    fxCancelled = true;
    fxDirty = false;
    fxInput.value = cellValue(fxEditing[1], fxEditing[0]);
    fxInput.blur();
  }
});

fxInput.addEventListener("blur", () => {
  if (!fxCancelled && fxDirty) {
    commitFx();
  }
  resetFxEditState();
  const sel = activeSel();
  if (sel && isSheet()) fxInput.value = cellValue(sel[1], sel[0]);
});

$("fx-cancel").addEventListener("mousedown", (e) => e.preventDefault());
$("fx-cancel").onclick = () => {
  fxCancelled = true;
  fxDirty = false;
  const sel = activeSel();
  if (fxEditing) fxInput.value = cellValue(fxEditing[1], fxEditing[0]);
  else if (sel) fxInput.value = cellValue(sel[1], sel[0]);
  fxInput.blur();
};

$("fx-commit").addEventListener("mousedown", (e) => e.preventDefault());
$("fx-commit").onclick = () => {
  commitFx();
  fxInput.blur();
};

/* ---- prevent toolbar buttons from stealing docx/sheet focus ---- */

$("fmt-bar").addEventListener("mousedown", (e) => {
  if (e.target instanceof Element && e.target.closest("button")) {
    e.preventDefault();
    e.stopPropagation();
  }
});

/* ---- shared undo / redo ---- */

function activeUndo(): void {
  if (store.doc?.kind === "docx") activeDocx()?.undo();
  else if (store.doc?.kind === "md") activeMd()?.undo();
  else if (store.doc?.kind === "text") activeText()?.undo();
  else activeSheet()?.undo();
}

function activeRedo(): void {
  if (store.doc?.kind === "docx") activeDocx()?.redo();
  else if (store.doc?.kind === "md") activeMd()?.redo();
  else if (store.doc?.kind === "text") activeText()?.redo();
  else activeSheet()?.redo();
}

/* ---- wire header & toolbars ---- */

nameText.onclick = startInlineRename;
nameText.oncontextmenu = (e) => {
  const doc = store.doc;
  if (!doc) return;
  e.preventDefault();
  e.stopPropagation();
  const items: MenuItem[] = [
    {
      label: "重命名",
      icon: ICONS.edit,
      onSelect: () => startInlineRename(),
    },
  ];
  if (doc.path) {
    items.push(
      { type: "sep" },
      {
        label: "打开文件所在位置",
        shortcut: "⌥⌘R",
        icon: ICONS.reveal,
        onSelect: () => void revealFile(doc.path),
      },
      {
        label: "复制文件路径",
        icon: ICONS.copy,
        onSelect: () => {
          api
            .setClipboard(doc.path)
            .then(() => toast("已复制文件路径", "success"))
            .catch((err) => toast(errMsg(err), "error"));
        },
      }
    );
    if (doc.kind !== "web") {
      items.push({
        label: "归类到分组",
        icon: ICONS.tag,
        children: buildDocGroupSubmenuItems(doc.path, doc.name, doc.kind),
      });
    }
  }
  openMenu({ x: e.clientX, y: e.clientY }, items);
};
btnReveal.onclick = () => void revealFile(store.doc?.path);
btnFolderSidebar.onclick = () => toggleFolderSidebar();
welcomeSidebar.onclick = () => toggleFolderSidebar();
$("btn-open").onclick = () => void openDialog();
$("btn-open-web").onclick = () => void openWebUrlDialog();
btnRecent.onclick = () => void toggleRecentPopover(false);
$("btn-new").onclick = () => openNewDocPicker();
btnTabAdd.onclick = () => openNewStartTab();
btnFind.onclick = () => toggleFind(false);
btnOutline.onclick = () => {
  if (
    store.doc?.kind === "docx" ||
    store.doc?.kind === "md" ||
    store.doc?.kind === "text"
  ) {
    setOutlineOpen(!store.outlineOpen);
  }
};
$("outline-close").onclick = () => {
  if (
    store.doc?.kind === "docx" ||
    store.doc?.kind === "md" ||
    store.doc?.kind === "text"
  ) {
    setOutlineOpen(false);
  }
};
brandLogo.onclick = () => setTabsCollapsed(!tabsCollapsed, true);
btnToolbar.onclick = () => setToolbarOpen(!toolbarOpen, true);
btnAppear.onclick = () => toggleAppearancePopover(btnAppear);
welcomeAppear.onclick = () => toggleAppearancePopover(welcomeAppear);
$("btn-web-history").onclick = () => void openWebHistoryDialog();
$("welcome-web-history").onclick = () => void openWebHistoryDialog();
btnTheme.onclick = cycleTheme;
welcomeTheme.onclick = cycleTheme;
btnStyle.onclick = toggleUiStyle;
welcomeStyle.onclick = toggleUiStyle;
$("btn-help").onclick = () => showShortcutsModal();
$("welcome-help").onclick = () => showShortcutsModal();
$("btn-saveas").onclick = () => void saveDoc(true);
btnSave.onclick = () => void saveDoc(false);
$("win-close").onclick = () => void quitApp();
$("win-min").onclick = () => (window as PageyWindowApi).__pageyMinimizeWindow?.();
$("win-zoom").onclick = () => (window as PageyWindowApi).__pageyZoomWindow?.();

$("fmt-undo").onclick = activeUndo;
$("fmt-redo").onclick = activeRedo;

function wirePainterButton(
  id: string,
  isActive: () => boolean,
  activate: (locked: boolean) => void,
  lock: () => void
): void {
  const btn = $(id);
  btn.onclick = (e) => {
    if (isActive()) {
      if (e.detail >= 2) return;
      cancelPainters();
      return;
    }
    activate(false);
  };
  btn.ondblclick = () => {
    if (isActive()) lock();
    else activate(true);
    if (isActive()) toast("格式刷已锁定（按 Esc 取消）", "info");
  };
}

function startSheetPainter(locked: boolean): void {
  const tab = getActiveTab();
  const s = activeSheet();
  const sel = activeSel();
  if (!tab || !s || !sel) return;
  const cur = cellStyleAt(tab, tab.sheetIdx, sel[1], sel[0]);
  const style: CellStyle = {
    b: cur?.b,
    i: cur?.i,
    u: cur?.u,
    st: cur?.st,
    sz: cur?.sz,
    c: cur?.c,
    bg: cur?.bg,
    al: cur?.al,
    va: cur?.va,
    w: cur?.w,
    bd: cur?.bd,
    nf: cur?.nf,
  };
  sheetPainter = { style, locked };
  $("fmt-painter").classList.add("active");
  s.setPainterCursor(true);
}

function startDocxPainter(locked: boolean): void {
  const d = activeDocx();
  if (!d) return;
  docxPainter = { style: d.getInlineStyle(), locked };
  $("docx-painter").classList.add("active");
  d.setPainterCursor(true);
}

function openSortMenu(anchor: HTMLElement): void {
  openMenu(anchor, [
    {
      label: "升序排列 (A→Z)",
      icon: ICONS.sortAsc,
      onSelect: () => activeSheet()?.sortColumn(false),
    },
    {
      label: "降序排列 (Z→A)",
      icon: ICONS.sortDesc,
      onSelect: () => activeSheet()?.sortColumn(true),
    },
  ]);
}

function applyFreeze(targetR: number, targetC: number): void {
  const rt = activePaneRt();
  const tab = getPaneTab(rt.idx);
  const s = rt.sheet;
  if (!s || !tab) return;
  const prev = s.getFreeze();
  const savedSel = rt.sel
    ? ([...rt.sel] as [number, number, number, number])
    : null;
  s.setFreeze(targetR, targetC);
  if (targetC !== prev.col) {
    switchPaneSheet(rt, tab, tab.sheetIdx);
    if (savedSel) {
      setTimeout(() => {
        rt.sheet?.selectGlobalRange(
          savedSel[0],
          savedSel[1],
          savedSel[2],
          savedSel[3]
        );
      }, 0);
    }
  }
  markTabDirty(tab, rt.idx);
  syncFmtButtons();
}

// XLSX toolbar
wirePainterButton(
  "fmt-painter",
  () => !!sheetPainter,
  startSheetPainter,
  () => {
    if (sheetPainter) sheetPainter.locked = true;
  }
);
$("fmt-b").onclick = () => toggleFlag("b");
$("fmt-i").onclick = () => toggleFlag("i");
$("fmt-u").onclick = () => toggleFlag("u");
$("fmt-s").onclick = () => toggleFlag("st");
$("fmt-wrap").onclick = () => toggleFlag("w");
$("fmt-al").onclick = () => applyPatch({ al: "left" });
$("fmt-ac").onclick = () => applyPatch({ al: "center" });
$("fmt-ar").onclick = () => applyPatch({ al: "right" });
$("fmt-valign-btn").onclick = () => {
  const tab = getActiveTab();
  const sel = activeSel();
  const cur = tab && sel ? cellStyleAt(tab, tab.sheetIdx, sel[1], sel[0])?.va : undefined;
  openMenu($("fmt-valign-btn"), [
    {
      label: "顶端对齐",
      icon: cur === "top" ? ICONS.check : undefined,
      onSelect: () => applyPatch({ va: "top" }),
    },
    {
      label: "垂直居中",
      icon: cur === "middle" ? ICONS.check : undefined,
      onSelect: () => applyPatch({ va: "middle" }),
    },
    {
      label: "底端对齐",
      icon: cur === "bottom" ? ICONS.check : undefined,
      onSelect: () => applyPatch({ va: "bottom" }),
    },
  ]);
};
$("fmt-border-btn").onclick = () => {
  const applyBd = (
    preset: "all" | "outer" | "bottom" | "thick-bottom" | "none"
  ) => {
    const rt = activePaneRt();
    const tab = getPaneTab(rt.idx);
    if (!rt.sheet || !rt.sel || !tab) return;
    rt.sheet.applyBorder(rt.sel[0], rt.sel[1], rt.sel[2], rt.sel[3], preset);
    markTabDirty(tab, rt.idx);
    syncFmtButtons();
  };
  openMenu($("fmt-border-btn"), [
    { label: "全部框线", icon: ICONS.border, onSelect: () => applyBd("all") },
    { label: "外侧框线", onSelect: () => applyBd("outer") },
    { label: "下框线", onSelect: () => applyBd("bottom") },
    { label: "粗下框线", onSelect: () => applyBd("thick-bottom") },
    { type: "sep" },
    { label: "清除框线", icon: ICONS.clear, onSelect: () => applyBd("none") },
  ]);
};
$("fmt-numfmt-btn").onclick = () => {
  const applyNf = (
    action:
      | "general"
      | "comma0"
      | "comma2"
      | "percent1"
      | "currency2"
      | "inc-dec"
      | "dec-dec"
  ) => {
    const rt = activePaneRt();
    const tab = getPaneTab(rt.idx);
    if (!rt.sheet || !rt.sel || !tab) return;
    rt.sheet.applyNumFmt(rt.sel[0], rt.sel[1], rt.sel[2], rt.sel[3], action);
    markTabDirty(tab, rt.idx);
    syncFmtButtons();
  };
  openMenu($("fmt-numfmt-btn"), [
    { label: "常规", onSelect: () => applyNf("general") },
    { label: "千分位整数 (1,234)", onSelect: () => applyNf("comma0") },
    { label: "两位小数 (1,234.56)", onSelect: () => applyNf("comma2") },
    { label: "百分比 (12.3%)", onSelect: () => applyNf("percent1") },
    { label: "人民币 (¥1,234.56)", onSelect: () => applyNf("currency2") },
    { type: "sep" },
    { label: "增加小数位", onSelect: () => applyNf("inc-dec") },
    { label: "减少小数位", onSelect: () => applyNf("dec-dec") },
  ]);
};
$("fmt-autosum").onclick = () => {
  openMenu($("fmt-autosum"), [
    { label: "求和 (SUM)", icon: ICONS.sum, onSelect: () => activeSheet()?.autoSum("SUM") },
    { label: "平均值 (AVERAGE)", onSelect: () => activeSheet()?.autoSum("AVERAGE") },
    { label: "计数 (COUNT)", onSelect: () => activeSheet()?.autoSum("COUNT") },
    { label: "最大值 (MAX)", onSelect: () => activeSheet()?.autoSum("MAX") },
    { label: "最小值 (MIN)", onSelect: () => activeSheet()?.autoSum("MIN") },
  ]);
};
$("fmt-sort-btn").onclick = () => openSortMenu($("fmt-sort-btn"));
$("fmt-freeze-btn").onclick = () => {
  const s = activeSheet();
  if (!s) return;
  const cur = s.getFreeze();
  const hasFreeze = cur.row > 0 || cur.col > 0;
  openMenu($("fmt-freeze-btn"), [
    {
      label: "冻结首行",
      icon: cur.row === 1 && cur.col === 0 ? ICONS.check : ICONS.freeze,
      onSelect: () => applyFreeze(1, 0),
    },
    {
      label: "冻结首列",
      icon: cur.row === 0 && cur.col === 1 ? ICONS.check : undefined,
      onSelect: () => applyFreeze(0, 1),
    },
    {
      label: "冻结至当前单元格",
      onSelect: () => {
        const sel = activeSel();
        const targetR = sel ? sel[1] : 1;
        const targetC = sel ? sel[0] : 0;
        if (targetR === 0 && targetC === 0) {
          toast("请先选中第 2 行或第 B 列之后的单元格", "info");
          return;
        }
        applyFreeze(targetR, targetC);
      },
    },
    { type: "sep" },
    {
      label: "取消冻结",
      disabled: !hasFreeze,
      onSelect: () => applyFreeze(0, 0),
    },
  ]);
};
$("fmt-merge").onclick = () => toggleMerge();
$("fmt-clear").onclick = () => clearFormat();
$("fmt-ins-row").onclick = () => activeSheet()?.insertRowHere(false);
$("fmt-ins-col").onclick = () => activeSheet()?.insertColHere(false);
$("fmt-del-row").onclick = () => activeSheet()?.deleteRowHere();
$("fmt-del-col").onclick = () => activeSheet()?.deleteColHere();
$("fmt-autofit").onclick = () => activeSheet()?.autoFitColumn();

$<HTMLSelectElement>("fmt-size").onchange = (e) => {
  const v = (e.target as HTMLSelectElement).value;
  applyPatch({ sz: v ? +v : undefined });
};

$("fmt-color-btn").onclick = () => {
  const tab = getActiveTab();
  const sel = activeSel();
  const cur = tab && sel ? cellStyleAt(tab, tab.sheetIdx, sel[1], sel[0])?.c : undefined;
  openColorPicker($("fmt-color-btn"), {
    mode: "fg",
    current: cur,
    onPick: (hex) => applyPatch({ c: hex }),
  });
};

$("fmt-bg-btn").onclick = () => {
  const tab = getActiveTab();
  const sel = activeSel();
  const cur = tab && sel ? cellStyleAt(tab, tab.sheetIdx, sel[1], sel[0])?.bg : undefined;
  openColorPicker($("fmt-bg-btn"), {
    mode: "bg",
    current: cur,
    onPick: (hex) => applyPatch({ bg: hex }),
  });
};

// CSV toolbar
$("csv-ins-row").onclick = () => activeSheet()?.insertRowHere(false);
$("csv-ins-col").onclick = () => activeSheet()?.insertColHere(false);
$("csv-del-row").onclick = () => activeSheet()?.deleteRowHere();
$("csv-del-col").onclick = () => activeSheet()?.deleteColHere();
$("csv-autofit").onclick = () => activeSheet()?.autoFitColumn();
$("csv-sort-btn").onclick = () => openSortMenu($("csv-sort-btn"));

// DOCX toolbar
wirePainterButton(
  "docx-painter",
  () => !!docxPainter,
  startDocxPainter,
  () => {
    if (docxPainter) docxPainter.locked = true;
  }
);
docxStyleSel.onchange = () => {
  activeDocx()?.setBlockStyle(docxStyleSel.value);
};
$<HTMLSelectElement>("docx-size").onchange = (e) => {
  const v = (e.target as HTMLSelectElement).value;
  activeDocx()?.setFontSize(v ? +v : undefined);
};
$("docx-b").onclick = () => activeDocx()?.toggleInline("b");
$("docx-i").onclick = () => activeDocx()?.toggleInline("i");
$("docx-u").onclick = () => activeDocx()?.toggleInline("u");
$("docx-s").onclick = () => activeDocx()?.toggleInline("s");
$("docx-color-btn").onclick = () => {
  openColorPicker($("docx-color-btn"), {
    mode: "fg",
    current: curDocxState?.c ?? activeDocx()?.getInlineStyle().c,
    onPick: (hex) => activeDocx()?.setTextColor(hex),
  });
};
$("docx-bg-btn").onclick = () => {
  openColorPicker($("docx-bg-btn"), {
    mode: "bg",
    current: curDocxState?.bg ?? activeDocx()?.getInlineStyle().bg,
    onPick: (hex) => activeDocx()?.setHighlightColor(hex),
  });
};
$("docx-clear").onclick = () => activeDocx()?.clearFormat();
$("docx-al").onclick = () => activeDocx()?.setAlign("left");
$("docx-ac").onclick = () => activeDocx()?.setAlign("center");
$("docx-ar").onclick = () => activeDocx()?.setAlign("right");
$("docx-aj").onclick = () => activeDocx()?.setAlign("justify");
$("docx-spacing-btn").onclick = () => {
  const curLh = curDocxState?.lh ?? null;
  const isLh = (v: number) => curLh !== null && Math.abs(curLh - v) < 0.01;
  openMenu($("docx-spacing-btn"), [
    {
      label: "1.0 倍行距",
      icon: isLh(1.0) ? ICONS.check : ICONS.spacing,
      onSelect: () => activeDocx()?.setLineHeight(1.0),
    },
    {
      label: "1.15 倍行距",
      icon: isLh(1.15) ? ICONS.check : undefined,
      onSelect: () => activeDocx()?.setLineHeight(1.15),
    },
    {
      label: "1.5 倍行距",
      icon: isLh(1.5) ? ICONS.check : undefined,
      onSelect: () => activeDocx()?.setLineHeight(1.5),
    },
    {
      label: "2.0 倍行距",
      icon: isLh(2.0) ? ICONS.check : undefined,
      onSelect: () => activeDocx()?.setLineHeight(2.0),
    },
    { type: "sep" },
    {
      label: "默认行距",
      icon: curLh === null ? ICONS.check : undefined,
      onSelect: () => activeDocx()?.setLineHeight(undefined),
    },
  ]);
};
$("docx-list").onclick = () => activeDocx()?.toggleList("bullet");
$("docx-olist").onclick = () => activeDocx()?.toggleList("ordered");
$("docx-outdent").onclick = () => activeDocx()?.changeIndent(-1);
$("docx-indent").onclick = () => activeDocx()?.changeIndent(1);
$("docx-hr").onclick = () => activeDocx()?.insertHr();
$("docx-table").onclick = () => activeDocx()?.insertTable(3, 3);
$("docx-t-addrow").onclick = () => activeDocx()?.tableOp("addRow");
$("docx-t-addcol").onclick = () => activeDocx()?.tableOp("addCol");
$("docx-t-delrow").onclick = () => activeDocx()?.tableOp("delRow");
$("docx-t-delcol").onclick = () => activeDocx()?.tableOp("delCol");
$("docx-t-deltable").onclick = () => activeDocx()?.tableOp("delTable");

// Markdown toolbar
mdBlockSel.onchange = () => {
  activeMd()?.setBlock(mdBlockSel.value as MdBlockKind);
};
$("md-b").onclick = () => activeMd()?.toggleInline("bold");
$("md-i").onclick = () => activeMd()?.toggleInline("italic");
$("md-s").onclick = () => activeMd()?.toggleInline("strike");
$("md-code").onclick = () => activeMd()?.toggleInline("code");
$("md-link").onclick = () => void activeMd()?.promptAndInsertLink();
$("md-image").onclick = () => void pickAndInsertMdImages();
$("md-ul").onclick = () => activeMd()?.toggleList("ul");
$("md-ol").onclick = () => activeMd()?.toggleList("ol");
$("md-task").onclick = () => activeMd()?.toggleList("task");
$("md-codeblock").onclick = () => activeMd()?.insertCodeBlock();
$("md-hr").onclick = () => activeMd()?.insertHr();
$("md-table").onclick = () => activeMd()?.insertTable(3, 3);
$("md-t-addrow").onclick = () => activeMd()?.tableOp("addRow");
$("md-t-addcol").onclick = () => activeMd()?.tableOp("addCol");
$("md-t-delrow").onclick = () => activeMd()?.tableOp("delRow");
$("md-t-delcol").onclick = () => activeMd()?.tableOp("delCol");
$("md-t-deltable").onclick = () => activeMd()?.tableOp("delTable");
$("md-source").onclick = () => activeMd()?.toggleSourceMode();
$("md-split").onclick = () => activeMd()?.toggleSplitPreview();
mdBgBtn.onclick = toggleMdBgPopover;

// Text toolbar
textLangSel.onchange = () => {
  activeText()?.setLang(textLangSel.value as TextLang);
};
textLintBtn.onclick = () => {
  const t = activeText();
  if (!t) return;
  const diags = t.validate();
  const firstErr =
    t.getState().firstError ??
    diags.find((d) => d.severity === "error") ??
    diags[0] ??
    null;
  if (firstErr) {
    t.scrollToLine(firstErr.line);
    toast(`第 ${firstErr.line} 行: ${firstErr.message}`, "error");
  } else {
    t.focus();
    toast("语法校验通过", "success");
  }
};
textFormatBtn.onclick = () => {
  runTextFormat("pretty");
};
textMinifyBtn.onclick = () => {
  runTextFormat("minify");
};
textNestedBtn.onclick = () => {
  const tab = getActiveTab();
  const rt = activePaneRt();
  const t = rt.text;
  if (!tab || !t) return;
  const entries = t.getNestedJsonEntries();
  if (entries.length === 0) {
    toast("当前文档没有检测到嵌套 JSON 字符串", "info");
    return;
  }
  const items: MenuItem[] = entries.map((entry) => ({
    label: `${entry.label} · 第 ${entry.line} 行`,
    shortcut: formatNestedBadgeSummary(entry),
    title: entry.path,
    onSelect: () => {
      t.scrollToOffset(entry.from);
      void openNestedJsonFromTab(tab, rt, { type: "nested-string", entry });
    },
  }));
  openMenu(textNestedBtn, items, { trigger: textNestedBtn, tag: "nested-json" });
};
textFoldBtn.onclick = () => {
  activeText()?.foldAll();
};
textUnfoldBtn.onclick = () => {
  activeText()?.unfoldAll();
};
textWrapBtn.onclick = () => {
  const t = activeText();
  if (!t) return;
  const st = t.getState();
  t.setWordWrap(!st.wordWrap);
};
textReadOnlyBtn.onclick = () => {
  const t = activeText();
  if (!t) return;
  const st = t.getState();
  t.setReadOnly(!st.readOnly);
};

// Status bar
statusAgg.onclick = () => {
  if (!lastAggCopy) return;
  api
    .setClipboard(lastAggCopy)
    .then(() => toast(`已复制：${lastAggCopy}`, "success"))
    .catch((e) => toast(errMsg(e), "error"));
};
$("zoom-out").onclick = () => stepZoom(-1);
$("zoom-in").onclick = () => stepZoom(1);
zoomResetBtn.onclick = () => applyZoom(100, true);

/* ---- global keyboard shortcuts ---- */

const isMac = /Mac|iPhone|iPad|iPod/i.test(
  navigator.platform || navigator.userAgent
);

const CODE_TO_KEY: Record<string, string> = {
  Equal: "=",
  Minus: "-",
  Slash: "/",
  BracketLeft: "[",
  BracketRight: "]",
};

function normalizeShortcutKey(e: KeyboardEvent): string {
  const lower = e.key.toLowerCase();
  if (
    lower &&
    lower !== "process" &&
    lower !== "unidentified" &&
    lower !== "dead" &&
    lower.length === 1 &&
    lower.charCodeAt(0) < 128
  ) {
    return lower;
  }
  const code = e.code;
  if (code.startsWith("Key") && code.length === 4) {
    return code.slice(3).toLowerCase();
  }
  if (code.startsWith("Digit") && code.length === 6) {
    return code.slice(5);
  }
  return CODE_TO_KEY[code] ?? lower;
}

window.addEventListener(
  "keydown",
  (e) => {
    const primaryMod = isMac
      ? e.metaKey && !e.ctrlKey
      : e.ctrlKey && !e.metaKey;
    const k = normalizeShortcutKey(e);

    if (
      isMac &&
      e.metaKey &&
      e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      k === "f"
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      (window as PageyWindowApi).__pageyToggleFullScreen?.();
      return;
    }

    if (primaryMod) {
      if (k === "q" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!EMBED_MODE) void quitApp();
        return;
      }
      if (isMac && k === "m" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        (window as PageyWindowApi).__pageyMinimizeWindow?.();
        return;
      }
      if (k === "w" && e.shiftKey && !e.altKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!EMBED_MODE) void quitApp();
        return;
      }
      if (k === "w" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!(EMBED_MODE && EMBED_CHROME === "compact")) {
          handleCloseTabOrWindow();
        }
        return;
      }
    }

    if (hasOpenModal()) {
      if (primaryMod && !e.altKey && !e.shiftKey) {
        const mf = editField();
        if (mf && (k === "c" || k === "v" || k === "x")) {
          e.preventDefault();
          e.stopImmediatePropagation();
          textClipboard(k, mf);
        } else if (mf && k === "a") {
          e.preventDefault();
          e.stopImmediatePropagation();
          mf.select();
        } else if (!mf && k === "c") {
          const sel = document.getSelection()?.toString() ?? "";
          if (sel) {
            e.preventDefault();
            e.stopImmediatePropagation();
            api.setClipboard(sel).catch((err) => toast(errMsg(err), "error"));
          }
        }
      }
      return;
    }

    const f = editField();
    const inEdit = !!f;
    const inNonSourceEdit = !!f && !isMdSourceField(f);

    if (
      e.key === "Escape" &&
      !(e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) &&
      !inEdit &&
      !hasOpenPopover() &&
      (sheetPainter || docxPainter)
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      cancelPainters();
      return;
    }

    if (
      EMBED_MODE &&
      e.key === "Escape" &&
      !(e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) &&
      !hasOpenModal() &&
      !hasOpenPopover() &&
      !findBar.isOpen() &&
      activeRenameTabId === null
    ) {
      postToParent({ type: "pagey:escape" });
      return;
    }

    const curSheet = activeSheet();
    if (
      (e.key === "Backspace" || e.key === "Delete") &&
      !(e.metaKey || e.ctrlKey || e.altKey) &&
      !inEdit &&
      !getActivePopoverTag() &&
      !hasOpenPopover() &&
      curSheet &&
      isSheet() &&
      !(curSheet.inst as unknown as { edition?: unknown }).edition
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      clearSelection(curSheet.inst);
      return;
    }

    if (
      e.shiftKey &&
      e.altKey &&
      !(e.metaKey || e.ctrlKey) &&
      (e.key.toLowerCase() === "f" || e.code === "KeyF") &&
      !inEdit &&
      store.doc?.kind === "text"
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const t = activeText();
      if (t) {
        const st = t.getState();
        if (st.canFormat && !st.readOnly) runTextFormat("pretty", t);
      }
      return;
    }

    if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Tab") {
      if (store.tabs.length > 1) {
        e.preventDefault();
        e.stopImmediatePropagation();
        stepDocTab(e.shiftKey ? -1 : 1);
      }
      return;
    }

    if (!primaryMod) return;

    if (e.altKey && !e.shiftKey && (k === "o" || e.code === "KeyO")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!EMBED_MODE) void openFolderDialog();
    } else if (!e.altKey && (k === "l" || e.code === "KeyL")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (EMBED_MODE) return;
      if (e.shiftKey) toggleWebSidebar();
      else void openWebUrlDialog();
    } else if (!e.altKey && e.shiftKey && (k === "h" || e.code === "KeyH")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (EMBED_MODE) return;
      void openWebHistoryDialog();
    } else if (k === "o") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (EMBED_MODE) return;
      if (e.shiftKey) void toggleRecentPopover(true);
      else void openDialog();
    } else if (!e.altKey && !e.shiftKey && (e.key === "\\" || e.code === "Backslash")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!(EMBED_MODE && EMBED_CHROME === "compact")) {
        toggleFolderSidebar();
      }
    } else if (k === "s") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (EMBED_MODE && e.shiftKey) return;
      void saveDoc(e.shiftKey);
    } else if (e.altKey && !e.shiftKey && (k === "r" || e.code === "KeyR")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void revealFile();
    } else if (k === "n" || (e.altKey && !e.shiftKey && e.code === "KeyN")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (EMBED_MODE) return;
      if (e.altKey && !e.shiftKey) void newDoc("md");
      else if (e.shiftKey) void newDoc("docx");
      else openNewDocPicker();
    } else if (
      e.altKey &&
      !e.shiftKey &&
      (k === "m" || e.code === "KeyM") &&
      store.doc?.kind === "md"
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      activeMd()?.toggleSourceMode();
    } else if (
      e.altKey &&
      !e.shiftKey &&
      (k === "p" || e.code === "KeyP") &&
      store.doc?.kind === "md"
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      activeMd()?.toggleSplitPreview();
    } else if (
      e.altKey &&
      !e.shiftKey &&
      (k === "t" || e.code === "KeyT") &&
      !inNonSourceEdit &&
      store.doc?.kind === "md"
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      activeMd()?.insertTable(3, 3);
    } else if (
      e.altKey &&
      !e.shiftKey &&
      (k === "i" || e.code === "KeyI") &&
      !inNonSourceEdit &&
      store.doc?.kind === "md"
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void pickAndInsertMdImages();
    } else if (k === "t" && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!(EMBED_MODE && EMBED_CHROME === "compact")) {
        openNewStartTab();
      }
    } else if (
      e.shiftKey &&
      !e.altKey &&
      (e.code === "BracketLeft" || e.key === "[" || e.key === "{")
    ) {
      if (store.tabs.length > 1) {
        e.preventDefault();
        e.stopImmediatePropagation();
        stepDocTab(-1);
      }
    } else if (
      e.shiftKey &&
      !e.altKey &&
      (e.code === "BracketRight" || e.key === "]" || e.key === "}")
    ) {
      if (store.tabs.length > 1) {
        e.preventDefault();
        e.stopImmediatePropagation();
        stepDocTab(1);
      }
    } else if (!e.shiftKey && !e.altKey && k >= "1" && k <= "9") {
      if (store.tabs.length > 1) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const targetIdx =
          k === "9"
            ? store.tabs.length - 1
            : Math.min(Number(k) - 1, store.tabs.length - 1);
        const target = store.tabs[targetIdx];
        if (target) switchDocTab(target.id);
      }
    } else if (k === "f" && !e.shiftKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleFind(e.altKey);
    } else if (k === "h" && !e.shiftKey && !isMac) {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleFind(true);
    } else if (k === "/") {
      e.preventDefault();
      e.stopImmediatePropagation();
      showShortcutsModal();
    } else if (k === "=" || k === "+") {
      e.preventDefault();
      e.stopImmediatePropagation();
      stepZoom(1);
    } else if (k === "-") {
      e.preventDefault();
      e.stopImmediatePropagation();
      stepZoom(-1);
    } else if (k === "0") {
      e.preventDefault();
      e.stopImmediatePropagation();
      applyZoom(100, true);
    } else if (k === "e" && e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void triggerExcerptFromActiveTab();
    } else if (
      k === "e" &&
      !e.shiftKey &&
      !e.altKey &&
      !inNonSourceEdit &&
      store.doc?.kind === "md"
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      activeMd()?.toggleInline("code");
    } else if (
      k === "k" &&
      !e.shiftKey &&
      !e.altKey &&
      !inNonSourceEdit &&
      store.doc?.kind === "md"
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void activeMd()?.promptAndInsertLink();
    } else if (k === "x" && e.shiftKey && !e.altKey) {
      if (!inEdit && curSheet && isSheet()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleFlag("st");
      } else if (!inEdit && store.doc?.kind === "docx") {
        e.preventDefault();
        e.stopImmediatePropagation();
        activeDocx()?.toggleInline("s");
      } else if (!inNonSourceEdit && store.doc?.kind === "md") {
        e.preventDefault();
        e.stopImmediatePropagation();
        activeMd()?.toggleInline("strike");
      }
    } else if (
      (k === "c" && !e.shiftKey && !e.altKey) ||
      (k === "v" && !e.altKey) ||
      (k === "x" && !e.shiftKey && !e.altKey)
    ) {
      clipboardKey(k, e);
    } else if (k === "a" && !e.shiftKey && !e.altKey) {
      selectAllActive(e);
    } else if (
      k === "z" &&
      (store.doc?.kind === "md" ? !inNonSourceEdit : !inEdit) &&
      store.doc
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.shiftKey) activeRedo();
      else activeUndo();
    } else if (
      k === "y" &&
      (store.doc?.kind === "md" ? !inNonSourceEdit : !inEdit) &&
      store.doc
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      activeRedo();
    } else if (!e.shiftKey && (k === "b" || k === "i" || k === "u")) {
      if (!inEdit && curSheet && isSheet()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleFlag(k as "b" | "i" | "u");
      } else if (!inEdit && store.doc?.kind === "docx") {
        e.preventDefault();
        e.stopImmediatePropagation();
        activeDocx()?.toggleInline(k as "b" | "i" | "u");
      } else if (
        !e.altKey &&
        !inNonSourceEdit &&
        store.doc?.kind === "md" &&
        (k === "b" || k === "i")
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        activeMd()?.toggleInline(k === "b" ? "bold" : "italic");
      }
    }
  },
  true
);

(window as PageyWindowApi).__pageyMenuAction = (action: string) => {
  switch (action) {
    case "quit":
    case "close-window":
      void quitApp();
      return;
    case "close-tab":
      handleCloseTabOrWindow();
      return;
    case "shortcuts":
      showShortcutsModal();
      return;
    case "cut":
    case "copy":
    case "paste": {
      const k = action === "cut" ? "x" : action === "copy" ? "c" : "v";
      if (hasOpenModal()) {
        const mf = editField();
        if (mf) textClipboard(k, mf);
        return;
      }
      clipboardKey(k);
      return;
    }
    case "select-all":
      if (hasOpenModal()) {
        editField()?.select();
        return;
      }
      selectAllActive();
      return;
  }
  if (hasOpenModal()) return;
  switch (action) {
    case "new":
      openNewDocPicker();
      break;
    case "new-docx":
      void newDoc("docx");
      break;
    case "new-md":
      void newDoc("md");
      break;
    case "new-tab":
      openNewStartTab();
      break;
    case "open":
      void openDialog();
      break;
    case "open-folder":
      void openFolderDialog();
      break;
    case "open-web-url":
      void openWebUrlDialog();
      break;
    case "toggle-folder-sidebar":
      toggleFolderSidebar();
      break;
    case "toggle-web-sidebar":
      toggleWebSidebar();
      break;
    case "web-history":
      void openWebHistoryDialog();
      break;
    case "excerpt":
      triggerExcerptFromActiveTab();
      break;
    case "recent":
      void toggleRecentPopover(true);
      break;
    case "save":
      void saveDoc(false);
      break;
    case "save-as":
      void saveDoc(true);
      break;
    case "reveal":
      void revealFile();
      break;
    case "find":
      toggleFind(false);
      break;
    case "replace":
      toggleFind(true);
      break;
    case "zoom-in":
      stepZoom(1);
      break;
    case "zoom-out":
      stepZoom(-1);
      break;
    case "zoom-reset":
      applyZoom(100, true);
      break;
    case "prev-tab":
      if (store.tabs.length > 1) stepDocTab(-1);
      break;
    case "next-tab":
      if (store.tabs.length > 1) stepDocTab(1);
      break;
    case "undo":
      activeUndo();
      break;
    case "redo":
      activeRedo();
      break;
  }
};

document.addEventListener("copy", () => {
  if (store.doc?.kind === "text") {
    const s = activeText()?.getSelection();
    if (s) api.setClipboard(s).catch(() => {});
    return;
  }
  if (store.doc?.kind !== "docx" && store.doc?.kind !== "md") return;
  const f = editField();
  const raw = f
    ? f.value.slice(f.selectionStart ?? 0, f.selectionEnd ?? 0)
    : document.getSelection()?.toString();
  const s = raw ? (f ? raw : sanitizePaperClipboardText(raw)) : "";
  if (s) api.setClipboard(s).catch(() => {});
});

/* ---- drag & drop overlay ---- */

const hasFiles = (e: DragEvent): boolean =>
  !!e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes("Files");

window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  if (store.doc?.kind === "md") {
    dropTitle.textContent = "松开以打开文档或插入图片";
    dropSub.textContent = "图片将直接插入当前 Markdown，文档将在新标签页打开";
  } else {
    dropTitle.textContent =
      store.tabs.length > 0 ? "松开以在新标签页打开" : "松开以打开文档";
    dropSub.textContent =
      "支持 .xlsx、.csv、.docx、.md、.yaml、.json、.jsonl、.xml、.sql、.txt";
  }
  dropOverlay.classList.remove("hidden");
  webTabMgr.setSuspendedReason("file-drop", true);
});

window.addEventListener("dragover", (e) => {
  if (hasFiles(e)) e.preventDefault();
});

window.addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dropOverlay.classList.add("hidden");
    webTabMgr.setSuspendedReason("file-drop", false);
  }
});

window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.add("hidden");
  webTabMgr.setSuspendedReason("file-drop", false);
  const files = Array.from(e.dataTransfer?.files ?? []);
  if (files.length === 0) return;
  const allowMdImg = store.doc?.kind === "md";
  const imageFiles: File[] = [];
  const docFiles: File[] = [];
  for (const f of files) {
    if (allowMdImg && isImageFile(f)) imageFiles.push(f);
    else docFiles.push(f);
  }
  if (imageFiles.length > 0) {
    void uploadAndInsertMdImages(imageFiles);
  }
  if (docFiles.length > 0) {
    void (async () => {
      for (const f of docFiles) {
        try {
          const buf = await f.arrayBuffer();
          const doc = await api.openBytes(f.name, buf);
          openDocInTab(doc);
        } catch (err) {
          toast(`${f.name}: ${errMsg(err)}`, "error");
        }
      }
    })();
  }
});

window.addEventListener("beforeunload", (e) => {
  if (!EMBED_MODE && hasAnyDirtyTab()) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// System theme flip (when theme === "system"): remount sheet so contrast colors match
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (store.prefs.theme === "system") {
    remountMountedSheets();
    refreshMermaidDiagrams();
  }
});

let resizeRaf = 0;
window.addEventListener("resize", () => {
  if (resizeRaf !== 0) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    fitAllMountedSheets();
    relayoutMermaidDiagrams();
    webTabMgr.syncAllBounds();
  });
});

window.addEventListener("blur", () => {
  document.documentElement.dataset.winInactive = "1";
});

window.addEventListener("focus", () => {
  delete document.documentElement.dataset.winInactive;
  if (
    store.tabs.length === 0 ||
    panesRt.some((rt) => rt.mountedTabId && rt.mountedDocRef === null)
  ) {
    void refreshPrefs();
  }
});

/* ---- macOS Finder open-document queue ---- */

let drainingOpens = false;
let drainOpensAgain = false;

async function openPendingPath(path: string): Promise<void> {
  const existing = findTabByPath(path);
  if (existing) {
    await openRecentFile(path);
    return;
  }
  try {
    const doc = await api.open(path);
    openDocInTab(doc);
    void refreshPrefs();
  } catch (e) {
    const msg = errMsg(e);
    if (msg === "path is a directory") {
      await openFolderPath(path);
      return;
    }
    toast(msg, "error");
    void refreshPrefs();
  }
}

async function openPendingUrl(item: PendingWebOpen): Promise<void> {
  if (!item.url) return;
  await openWebUrl(item.url, {
    groupName: item.group || undefined,
    title: item.title || undefined,
  });
}

async function drainPendingOpens(): Promise<void> {
  if (drainingOpens) {
    drainOpensAgain = true;
    return;
  }
  drainingOpens = true;
  try {
    do {
      drainOpensAgain = false;
      const { paths, urls } = await api
        .pendingOpens()
        .catch(() => ({ paths: [], urls: [] as PendingWebOpen[] }));
      for (const p of paths) {
        await openPendingPath(p);
      }
      for (const u of urls ?? []) {
        await openPendingUrl(u);
      }
    } while (drainOpensAgain);
  } finally {
    drainingOpens = false;
  }
}

(window as unknown as { __gofficeDrainOpens?: () => void }).__gofficeDrainOpens =
  () => {
    void drainPendingOpens();
  };

/* ---- embedded postMessage bridge ---- */

if (EMBED_MODE) {
  window.addEventListener("message", (ev) => {
    if (ev.origin !== window.location.origin) return;
    const msg = ev.data as Record<string, unknown> | null;
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;
    switch (msg.type) {
      case "pagey:theme": {
        if (
          msg.theme === "system" ||
          msg.theme === "light" ||
          msg.theme === "dark"
        ) {
          applyTheme(msg.theme, false);
        }
        if (msg.uiStyle === "macos" || msg.uiStyle === "ascii") {
          applyUiStyle(msg.uiStyle, false);
        }
        if (typeof msg.uiFont === "string" || typeof msg.monoFont === "string") {
          const nextPrefs: Prefs = {
            ...store.prefs,
            ...(typeof msg.uiFont === "string" ? { uiFont: msg.uiFont } : {}),
            ...(typeof msg.monoFont === "string" ? { monoFont: msg.monoFont } : {}),
          };
          store.prefs = nextPrefs;
          applyAppearance(nextPrefs);
        }
        break;
      }
      case "pagey:open": {
        const path = typeof msg.path === "string" ? msg.path : "";
        if (!path) {
          postToParent({ type: "pagey:error", message: "missing path" });
          return;
        }
        const readOnly = Boolean(msg.readOnly);
        const replaceTabs = Boolean(msg.replaceTabs);
        const targetLine =
          typeof msg.line === "number" &&
          Number.isFinite(msg.line) &&
          msg.line >= 1
            ? Math.floor(msg.line)
            : null;
        void (async () => {
          try {
            setEmbedReadOnly(readOnly);
            const doc = await api.open(path);
            if (replaceTabs) {
              replaceTabsWithDoc(doc);
            } else {
              openDocInTab(doc);
              if (embedReadOnly && doc.kind === "text") {
                activeText()?.setReadOnly(true);
              }
            }
            if (targetLine !== null && doc.kind === "text") {
              requestAnimationFrame(() => activeText()?.scrollToLine(targetLine));
            }
            postToParent({
              type: "pagey:loaded",
              path: doc.path || path,
              name: doc.name || "",
              kind: doc.kind,
              ...(doc.lang ? { lang: doc.lang } : {}),
              readOnly: embedReadOnly,
            });
          } catch (e) {
            postToParent({ type: "pagey:error", path, message: errMsg(e) });
          }
        })();
        break;
      }
      case "pagey:reload": {
        const reqPath = typeof msg.path === "string" ? msg.path : "";
        const force = Boolean(msg.force);
        const targetLine =
          typeof msg.line === "number" &&
          Number.isFinite(msg.line) &&
          msg.line >= 1
            ? Math.floor(msg.line)
            : null;
        const targetTab = reqPath ? findTabByPath(reqPath) : getActiveTab();
        if (!targetTab || !targetTab.doc?.path) {
          postToParent({
            type: "pagey:reloaded",
            path: reqPath,
            status: "not_open",
          });
          return;
        }
        const targetPath = targetTab.doc.path;
        if (targetTab.dirty && !force) {
          toast("文件已在外部修改，当前有未保存改动，未自动覆盖", "info");
          postToParent({
            type: "pagey:reload-skipped",
            path: targetPath,
            name: targetTab.doc.name || "",
            reason: "dirty",
          });
          return;
        }
        void (async () => {
          try {
            const fresh = await api.open(targetPath);
            if (!store.tabs.includes(targetTab) || !targetTab.doc) {
              postToParent({
                type: "pagey:reloaded",
                path: targetPath,
                status: "not_open",
              });
              return;
            }
            if (targetTab.dirty && !force) {
              toast("文件已在外部修改，当前有未保存改动，未自动覆盖", "info");
              postToParent({
                type: "pagey:reload-skipped",
                path: targetPath,
                name: targetTab.doc.name || "",
                reason: "dirty",
              });
              return;
            }
            const wasDirty = targetTab.dirty;
            if (fresh.kind === "text" && targetTab.doc.kind === "text") {
              const rt = findPaneRtByTabId(targetTab.id);
              targetTab.doc.text = fresh.text;
              targetTab.doc.eol = fresh.eol;
              targetTab.doc.bom = fresh.bom;
              targetTab.doc.lang = fresh.lang;
              targetTab.doc.name = fresh.name;
              if (rt?.text) {
                const prevScroll = rt.text.getScrollTop();
                const textHandle = rt.text;
                textHandle.setText(fresh.text ?? "", { silent: true });
                const nextLang = docTextLang(fresh);
                if (textHandle.getLang() !== nextLang) {
                  textHandle.setLang(nextLang);
                }
                requestAnimationFrame(() => {
                  if (targetLine !== null) {
                    textHandle.scrollToLine(targetLine);
                  } else {
                    textHandle.setScrollTop(prevScroll);
                  }
                });
              }
              targetTab.dirty = false;
              if (targetTab.id === store.activeTabId) refreshTitle();
              if (rt && (isSplit() || targetTab.nestedLink)) {
                renderPaneHeader(rt, targetTab, isSplit());
              }
              renderDocTabs();
              syncFolderSidebarTabs();
            } else {
              replaceTabDoc(targetTab.id, fresh);
              targetTab.dirty = false;
              reconcilePanes();
              if (embedReadOnly && fresh.kind === "text") {
                findPaneRtByTabId(targetTab.id)?.text?.setReadOnly(true);
              }
              if (targetLine !== null && fresh.kind === "text") {
                requestAnimationFrame(() =>
                  findPaneRtByTabId(targetTab.id)?.text?.scrollToLine(targetLine)
                );
              }
              if (targetTab.id === store.activeTabId) refreshTitle();
              renderDocTabs();
              syncFolderSidebarTabs();
            }
            if (wasDirty) {
              postToParent({
                type: "pagey:dirty",
                dirty: false,
                path: fresh.path || targetPath,
                name: fresh.name || "",
              });
            }
            postToParent({
              type: "pagey:reloaded",
              path: fresh.path || targetPath,
              name: fresh.name || "",
              kind: fresh.kind,
              ...(fresh.lang ? { lang: fresh.lang } : {}),
              status: "reloaded",
            });
          } catch (e) {
            postToParent({
              type: "pagey:error",
              path: targetPath,
              message: errMsg(e),
            });
          }
        })();
        break;
      }
      case "pagey:open-content": {
        const name = typeof msg.name === "string" ? msg.name : "";
        const content = typeof msg.content === "string" ? msg.content : "";
        if (!name) {
          postToParent({ type: "pagey:error", message: "missing name" });
          return;
        }
        const readOnly = Boolean(msg.readOnly);
        void (async () => {
          try {
            setEmbedReadOnly(readOnly);
            const buf = new TextEncoder().encode(content).buffer;
            const doc = await api.openBytes(name, buf);
            replaceTabsWithDoc(doc);
            postToParent({
              type: "pagey:loaded",
              path: doc.path || "",
              name: doc.name || name,
              kind: doc.kind,
              readOnly: embedReadOnly,
            });
          } catch (e) {
            postToParent({ type: "pagey:error", message: errMsg(e) });
          }
        })();
        break;
      }
      case "pagey:open-folder": {
        const path = typeof msg.path === "string" ? msg.path : "";
        if (!path) {
          postToParent({ type: "pagey:error", message: "missing path" });
          return;
        }
        const openFirstDoc = Boolean(msg.openFirstDoc);
        void (async () => {
          try {
            const listing = await api.listFolder(path, false);
            store.folder = listing;
            store.sidebarMode = "folders";
            store.folderSidebarOpen = true;
            folderSidebar.setListing(listing, [], []);
            syncFolderSidebarTabs();
            applySidebarLayout();
            if (openFirstDoc) {
              const curPath = store.doc?.path || "";
              const hasDocInside =
                curPath !== "" && isPathInsideFolder(curPath, listing.path);
              if (!hasDocInside) {
                const firstPath = firstFolderFilePath(listing.entries);
                if (firstPath) {
                  const doc = await api.open(firstPath);
                  openDocInTab(doc);
                  if (embedReadOnly && doc.kind === "text") {
                    activeText()?.setReadOnly(true);
                  }
                  postToParent({
                    type: "pagey:loaded",
                    path: doc.path || firstPath,
                    name: doc.name || "",
                    kind: doc.kind,
                    readOnly: embedReadOnly,
                  });
                }
              }
            }
          } catch (e) {
            postToParent({ type: "pagey:error", path, message: errMsg(e) });
          }
        })();
        break;
      }
      case "pagey:save": {
        void saveDoc(false);
        break;
      }
      case "pagey:set-md-mode": {
        const mode = msg.mode;
        const md = activeMd();
        if (
          md &&
          (mode === "preview" ||
            mode === "source" ||
            mode === "split" ||
            mode === "wysiwyg")
        ) {
          const target: MdViewMode = mode === "wysiwyg" ? "preview" : mode;
          md.setViewMode(target);
        }
        break;
      }
    }
  });
}

/* ---- bootstrap ---- */

initPaperSelectionHighlight();

Promise.all([
  api
    .getPrefs()
    .catch(
      (): Prefs => ({
        theme: "system",
        zoom: 100,
        recent: [],
        recentGroups: [],
        recentFolders: [],
        recentFolderGroups: [],
      })
    ),
  api.state(),
  EMBED_MODE
    ? Promise.resolve({ paths: [] as string[], urls: [] as PendingWebOpen[] })
    : api
        .pendingOpens()
        .catch(() => ({ paths: [] as string[], urls: [] as PendingWebOpen[] })),
  EMBED_MODE
    ? Promise.resolve({ groups: [], items: [] } as WebDocsLibrary)
    : api.getWebDocs().catch((): WebDocsLibrary => ({ groups: [], items: [] })),
  EMBED_MODE
    ? Promise.resolve({ supported: false })
    : api.webTabCapabilities().catch(() => ({ supported: false })),
])
  .then(async ([prefs, doc, pending, webDocs, webCaps]) => {
    store.prefs = prefs;
    store.webDocs = webDocs;
    store.sidebarMode = normalizeClientSidebarMode(prefs.sidebarMode);
    store.folderSidebarOpen = !EMBED_MODE && Boolean(prefs.sidebarOpen);
    webTabsSupported = Boolean(webCaps.supported);
    webTabMgr.setSupported(webCaps.supported);
    folderSidebar.setListing(
      store.folder,
      prefs.recentFolders,
      prefs.recentFolderGroups ?? []
    );
    syncSidebarLists();
    renderWebDocsSidebar();
    applySidebarLayout();
    outlineResizer.setWidth(
      clampOutlineWidth(prefs.outlineWidth ?? DEFAULT_OUTLINE_WIDTH)
    );
    applyTheme(prefs.theme, false);
    applyUiStyle(prefs.uiStyle === "ascii" ? "ascii" : "macos", false);
    applyZoom(prefs.zoom, false);
    applyAppearance(prefs);
    toolbarDock.setPosition(
      prefs.toolbarPos && isDockedPos(prefs.toolbarPos) ? prefs.toolbarPos : "top"
    );
    syncToolbarDrawer();
    applyMdBg(prefs.mdBg ?? "default", false);
    if (EMBED_MODE) {
      if (doc) openDocInTab(doc);
      if (EMBED_CHROME === "workspace" && store.tabs.length === 0 && !store.folder) {
        welcome();
      }
      postToParent({ type: "pagey:ready" });
      return;
    }
    if (doc) openDocInTab(doc);
    for (const p of pending.paths) await openPendingPath(p);
    for (const u of pending.urls ?? []) await openPendingUrl(u);
    if (store.tabs.length === 0) welcome();
    scheduleSyncNativeExcerptMenu();
    void drainPendingOpens();
  })
  .catch((e) => {
    applyTheme("system", false);
    applyUiStyle("macos", false);
    applyZoom(100, false);
    applyAppearance(store.prefs);
    toolbarDock.setPosition("top");
    syncToolbarDrawer();
    applyMdBg("default", false);
    if (EMBED_MODE) {
      if (EMBED_CHROME === "workspace" && store.tabs.length === 0 && !store.folder) {
        welcome();
      }
      toast(errMsg(e), "error");
      postToParent({ type: "pagey:ready" });
      return;
    }
    if (store.tabs.length === 0) welcome();
    toast(errMsg(e), "error");
  });
