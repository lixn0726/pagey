import type {
  CellStyle,
  Doc,
  FolderListing,
  Merge,
  Prefs,
  SidebarMode,
  WebDocsLibrary,
  WebProvider,
} from "./api";
import type { NewDocFormat } from "./docFormats";

export interface NestedBreadcrumbFrame {
  sourceMode: "nested-string" | "container" | "selection";
  label: string;
  path: string;
  from: number;
  to: number;
  parentSnapshot: string;
  parentText: string;
  wasPretty: boolean;
  parentLang: "json" | "jsonl" | "other";
}

export interface NestedLinkState {
  parentTabId: string;
  stack: NestedBreadcrumbFrame[];
  editable: boolean;
  hasPendingEdits: boolean;
  writeBackStyle: "minify" | "pretty";
}

export interface WebTabState {
  url: string;
  canonicalUrl: string;
  title: string;
  provider: WebProvider;
  loading: boolean;
  committed?: boolean;
  progress: number;
  canGoBack: boolean;
  canGoForward: boolean;
  docId?: string;
}

export interface DocTab {
  id: string;
  doc: Doc | null;
  sheetData: string[][][];
  sheetStyle: (CellStyle | undefined)[][][];
  sheetMerges: Merge[][];
  sheetWidths: number[][];
  sheetFreeze: Array<{ row: number; col: number; cleared?: boolean }>;
  sheetPage: number[];
  sheetIdx: number;
  dirty: boolean;
  outlineOpen: boolean;
  scrollTop: number;
  scrollLeft: number;
  nestedLink?: NestedLinkState;
  web?: WebTabState;
}

let nextTabSeq = 0;

export const store = {
  tabs: [] as DocTab[],
  panes: [null, null] as [string | null, string | null],
  activePane: 0 as 0 | 1,
  splitRatio: 0.5,
  folder: null as FolderListing | null,
  folderSidebarOpen: false,
  sidebarMode: "files" as SidebarMode,
  webDocs: { groups: [], items: [] } as WebDocsLibrary,
  prefs: {
    theme: "system",
    zoom: 100,
    recent: [],
    recentFolders: [],
    recentGroups: [],
    recentFolderGroups: [],
  } as Prefs,

  get activeTabId(): string | null {
    return this.panes[this.activePane] ?? null;
  },
  set activeTabId(id: string | null) {
    this.panes[this.activePane] = id;
    if (id === null) {
      this.panes[0] = null;
      this.panes[1] = null;
      this.activePane = 0;
    }
  },

  get doc(): Doc | null {
    return getActiveTab()?.doc ?? null;
  },
  // live value grid per sheet (values only); synced from jspreadsheet on change
  get sheetData(): string[][][] {
    return getActiveTab()?.sheetData ?? [];
  },
  // live style grid per sheet: [sheet][row][col] -> CellStyle (copy of loaded
  // cell.s plus this session's edits; written to payload cell s on save)
  get sheetStyle(): (CellStyle | undefined)[][][] {
    return getActiveTab()?.sheetStyle ?? [];
  },
  // live merges per sheet; synced from jspreadsheet, sent on save (replaces all)
  get sheetMerges(): Merge[][] {
    return getActiveTab()?.sheetMerges ?? [];
  },
  // live column widths (px) per sheet; sent on save
  get sheetWidths(): number[][] {
    return getActiveTab()?.sheetWidths ?? [];
  },
  // live freeze panes per sheet; sent on save
  get sheetFreeze(): Array<{ row: number; col: number; cleared?: boolean }> {
    return getActiveTab()?.sheetFreeze ?? [];
  },
  get sheetIdx(): number {
    return getActiveTab()?.sheetIdx ?? 0;
  },
  set sheetIdx(v: number) {
    const t = getActiveTab();
    if (t) t.sheetIdx = v;
  },
  get dirty(): boolean {
    return getActiveTab()?.dirty ?? false;
  },
  set dirty(v: boolean) {
    const t = getActiveTab();
    if (t) t.dirty = v;
  },
  get outlineOpen(): boolean {
    return getActiveTab()?.outlineOpen ?? false;
  },
  set outlineOpen(v: boolean) {
    const t = getActiveTab();
    if (t) t.outlineOpen = v;
  },
};

export function getActiveTab(): DocTab | null {
  if (!store.activeTabId) return null;
  return findTabById(store.activeTabId) ?? null;
}

function initSheetArrays(doc: Doc): Pick<
  DocTab,
  | "sheetData"
  | "sheetStyle"
  | "sheetMerges"
  | "sheetWidths"
  | "sheetFreeze"
  | "sheetPage"
> {
  const sheets = doc.sheets ?? [];
  const sheetData = sheets.map((s) =>
    (s.cells ?? []).map((row) => row.map((c) => c?.v ?? ""))
  );
  const sheetStyle = sheets.map((s) =>
    (s.cells ?? []).map((row) => {
      let lastStyled = -1;
      for (let i = 0; i < row.length; i++) {
        if (row[i]?.s) lastStyled = i;
      }
      if (lastStyled === -1) return [];
      const out: (CellStyle | undefined)[] = new Array(lastStyled + 1);
      for (let i = 0; i <= lastStyled; i++) {
        const st = row[i]?.s;
        out[i] = st ? { ...st } : undefined;
      }
      return out;
    })
  );
  const sheetMerges = sheets.map((s) => (s.merges ?? []).map((m) => ({ ...m })));
  const sheetWidths = sheets.map((s) => (s.colWidths ?? []).slice());
  const sheetFreeze = sheets.map((s) => ({
    row: s.freezeRow ?? 0,
    col: s.freezeCol ?? 0,
  }));
  const sheetPage = sheets.map(() => 0);
  // Release raw load cells once copied into sheetData/sheetStyle to avoid duplicate tab memory.
  for (const s of sheets) {
    s.cells = [];
  }
  return {
    sheetData,
    sheetStyle,
    sheetMerges,
    sheetWidths,
    sheetFreeze,
    sheetPage,
  };
}

export function createTab(doc: Doc): DocTab {
  const tab: DocTab = {
    id: `tab-${++nextTabSeq}`,
    doc,
    ...initSheetArrays(doc),
    sheetIdx: 0,
    dirty: false,
    outlineOpen: false,
    scrollTop: 0,
    scrollLeft: 0,
  };
  store.tabs.push(tab);
  return tab;
}

export function createStartTab(): DocTab {
  const tab: DocTab = {
    id: `tab-${++nextTabSeq}`,
    doc: null,
    sheetData: [],
    sheetStyle: [],
    sheetMerges: [],
    sheetWidths: [],
    sheetFreeze: [],
    sheetPage: [],
    sheetIdx: 0,
    dirty: false,
    outlineOpen: false,
    scrollTop: 0,
    scrollLeft: 0,
  };
  store.tabs.push(tab);
  return tab;
}

export function replaceTabDoc(id: string, doc: Doc): DocTab | null {
  const tab = findTabById(id);
  if (!tab) return null;
  const arrays = initSheetArrays(doc);
  tab.doc = doc;
  tab.sheetData = arrays.sheetData;
  tab.sheetStyle = arrays.sheetStyle;
  tab.sheetMerges = arrays.sheetMerges;
  tab.sheetWidths = arrays.sheetWidths;
  tab.sheetFreeze = arrays.sheetFreeze;
  tab.sheetPage = arrays.sheetPage;
  tab.sheetIdx = 0;
  tab.dirty = false;
  tab.outlineOpen = false;
  tab.scrollTop = 0;
  tab.scrollLeft = 0;
  tab.web = undefined;
  return tab;
}

function makeWebDoc(state: WebTabState): Doc {
  return {
    kind: "web",
    name: state.title || state.url,
    path: state.canonicalUrl || state.url,
  };
}

export function createWebTab(state: WebTabState): DocTab {
  const tab: DocTab = {
    id: `tab-${++nextTabSeq}`,
    doc: makeWebDoc(state),
    sheetData: [],
    sheetStyle: [],
    sheetMerges: [],
    sheetWidths: [],
    sheetFreeze: [],
    sheetPage: [],
    sheetIdx: 0,
    dirty: false,
    outlineOpen: false,
    scrollTop: 0,
    scrollLeft: 0,
    web: { ...state },
  };
  store.tabs.push(tab);
  return tab;
}

export function replaceTabWithWeb(id: string, state: WebTabState): DocTab | null {
  const tab = findTabById(id);
  if (!tab) return null;
  tab.doc = makeWebDoc(state);
  tab.sheetData = [];
  tab.sheetStyle = [];
  tab.sheetMerges = [];
  tab.sheetWidths = [];
  tab.sheetFreeze = [];
  tab.sheetPage = [];
  tab.sheetIdx = 0;
  tab.dirty = false;
  tab.outlineOpen = false;
  tab.scrollTop = 0;
  tab.scrollLeft = 0;
  tab.nestedLink = undefined;
  tab.web = { ...state };
  return tab;
}

export function isSplit(): boolean {
  return store.panes[0] !== null && store.panes[1] !== null;
}

export function getPaneTab(paneIdx: 0 | 1): DocTab | null {
  const id = store.panes[paneIdx];
  return id !== null ? (findTabById(id) ?? null) : null;
}

export function findPaneByTabId(tabId: string): 0 | 1 | null {
  if (store.panes[0] === tabId) return 0;
  if (store.panes[1] === tabId) return 1;
  return null;
}

export function setActivePane(paneIdx: 0 | 1): void {
  if (paneIdx === 1 && !store.panes[1]) return;
  store.activePane = paneIdx;
}

export function setSplitRatio(ratio: number): void {
  if (Number.isNaN(ratio)) return;
  store.splitRatio = Math.max(0.25, Math.min(0.75, ratio));
}

export function setActiveTabId(id: string | null): void {
  if (id === null) {
    store.panes = [null, null];
    store.activePane = 0;
    return;
  }
  const otherIdx: 0 | 1 = store.activePane === 0 ? 1 : 0;
  if (isSplit() && store.panes[otherIdx] === id) {
    store.activePane = otherIdx;
    return;
  }
  store.panes[store.activePane] = id;
}

export function reorderTab(tabId: string, targetIndex: number): boolean {
  const from = store.tabs.findIndex((t) => t.id === tabId);
  if (from === -1) return false;
  const to = Math.max(0, Math.min(store.tabs.length - 1, targetIndex));
  if (from === to) return false;
  const [moved] = store.tabs.splice(from, 1);
  if (!moved) return false;
  store.tabs.splice(to, 0, moved);
  return true;
}

export function splitWithTab(tabId: string, side: "left" | "right"): boolean {
  if (!findTabById(tabId) || store.tabs.length < 2) return false;
  const [p0, p1] = store.panes;
  if (p0 !== null && p1 !== null) {
    if (tabId === p0 && side === "left") {
      store.activePane = 0;
      return false;
    }
    if (tabId === p1 && side === "right") {
      store.activePane = 1;
      return false;
    }
    if (tabId === p0 && side === "right") {
      store.panes = [p1, p0];
      store.activePane = 1;
      return true;
    }
    if (tabId === p1 && side === "left") {
      store.panes = [p1, p0];
      store.activePane = 0;
      return true;
    }
    if (side === "left") {
      store.panes = [tabId, p1];
      store.activePane = 0;
      return true;
    }
    store.panes = [p0, tabId];
    store.activePane = 1;
    return true;
  }
  const cur = store.panes[0];
  const otherId =
    cur && cur !== tabId
      ? cur
      : (store.tabs.find((t) => t.id !== tabId)?.id ?? null);
  if (!otherId) return false;
  store.panes = side === "left" ? [tabId, otherId] : [otherId, tabId];
  store.activePane = side === "left" ? 0 : 1;
  return true;
}

export function swapSplitPanes(): boolean {
  if (!isSplit()) return false;
  const [p0, p1] = store.panes;
  store.panes = [p1, p0];
  store.activePane = store.activePane === 0 ? 1 : 0;
  return true;
}

export function closeSplitPane(paneIdx: 0 | 1): boolean {
  if (!isSplit()) return false;
  const keep = store.panes[paneIdx === 0 ? 1 : 0];
  store.panes = [keep, null];
  store.activePane = 0;
  return true;
}

export function findTabByPath(path: string): DocTab | undefined {
  if (!path) return undefined;
  return store.tabs.find((t) => t.doc?.kind !== "web" && t.doc?.path === path);
}

export function findTabByWebUrl(canonicalUrl: string): DocTab | undefined {
  if (!canonicalUrl) return undefined;
  return store.tabs.find((t) => t.doc?.kind === "web" && t.web?.canonicalUrl === canonicalUrl);
}

export function findTabById(id: string): DocTab | undefined {
  return store.tabs.find((t) => t.id === id);
}

export function findNestedTabByParent(parentTabId: string): DocTab | undefined {
  return store.tabs.find((t) => t.nestedLink?.parentTabId === parentTabId);
}

export function openLinkedSplit(parentTabId: string, childTabId: string): boolean {
  if (!findTabById(parentTabId) || !findTabById(childTabId)) return false;
  const changed =
    store.panes[0] !== parentTabId ||
    store.panes[1] !== childTabId ||
    store.activePane !== 1;
  store.panes = [parentTabId, childTabId];
  store.activePane = 1;
  return changed;
}

export function removeTab(id: string): {
  wasActive: boolean;
  affectedPane: 0 | 1 | null;
  collapsedSplit: boolean;
  nextTab: DocTab | null;
} {
  const idx = store.tabs.findIndex((t) => t.id === id);
  if (idx === -1) {
    return {
      wasActive: false,
      affectedPane: null,
      collapsedSplit: false,
      nextTab: getActiveTab(),
    };
  }
  const wasActive = store.activeTabId === id;
  const paneMatch = findPaneByTabId(id);
  const wasSplit = isSplit();
  store.tabs.splice(idx, 1);
  if (wasSplit && paneMatch !== null) {
    const keepId = store.panes[paneMatch === 0 ? 1 : 0];
    store.panes = [keepId, null];
    store.activePane = 0;
    return {
      wasActive,
      affectedPane: paneMatch,
      collapsedSplit: true,
      nextTab: getActiveTab(),
    };
  }
  if (wasActive) {
    const nextTab =
      store.tabs.length > 0
        ? (store.tabs[Math.min(idx, store.tabs.length - 1)] ?? null)
        : null;
    store.panes = [nextTab?.id ?? null, null];
    store.activePane = 0;
    return {
      wasActive: true,
      affectedPane: 0,
      collapsedSplit: false,
      nextTab,
    };
  }
  return {
    wasActive: false,
    affectedPane: null,
    collapsedSplit: false,
    nextTab: getActiveTab(),
  };
}

export function hasAnyDirtyTab(): boolean {
  return store.tabs.some((t) => t.dirty);
}

export function uniqueUntitledName(kind: NewDocFormat): string {
  const taken = new Set(
    store.tabs.map((t) => t.doc?.name).filter((n): n is string => Boolean(n))
  );
  const base = `未命名.${kind}`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `未命名 ${n}.${kind}`;
    if (!taken.has(candidate)) return candidate;
  }
}
