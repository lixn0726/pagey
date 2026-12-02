// Contract model + /api/* client (docs/contract.md)

export interface CellStyle {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  st?: boolean;
  sz?: number;
  c?: string;
  bg?: string;
  al?: string;
  va?: string;
  w?: boolean;
  bd?: string;
  nf?: string;
}

export interface Cell {
  v: string;
  s?: CellStyle;
}

export interface Merge {
  r: number;
  c: number;
  rs: number;
  cs: number;
}

export interface Sheet {
  name: string; // name at load time; "" = added in UI
  newName?: string; // rename target on save; also display name for added sheets
  cells: Cell[][];
  merges?: Merge[];
  colWidths?: number[];
  freezeRow?: number;
  freezeCol?: number;
  clearFreeze?: boolean;
}

export interface Seg {
  t: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  s?: boolean;
  sz?: number;
  c?: string;
  bg?: string;
}

export interface Block {
  orig: number;
  type: string;
  style?: string;
  align?: string;
  level?: number;
  list?: boolean;
  listType?: "bullet" | "ordered";
  lh?: number;
  hr?: boolean;
  text?: string;
  segs?: Seg[];
  rows?: string[][];
}

export type CoreTextLang = "yaml" | "xml" | "json" | "jsonl" | "sql" | "txt";
export type CodeTextLang =
  | "java"
  | "go"
  | "rust"
  | "typescript"
  | "tsx"
  | "javascript"
  | "jsx";
export type TextLang = CoreTextLang | CodeTextLang;

export interface Doc {
  kind: string; // "xlsx" | "docx" | "csv" | "md" | "text" | "web"
  name: string;
  path: string;
  sheets?: Sheet[];
  blocks?: Block[];
  markdown?: string;
  text?: string;
  lang?: TextLang;
  eol?: "lf" | "crlf";
  bom?: boolean;
}

export type ThemeMode = "system" | "light" | "dark";
export type ToolbarPos = "top" | "bottom" | "left" | "right";
export type UiStyle = "macos" | "ascii";
export type SidebarSide = "left" | "right";
export type SidebarMode = "files" | "folders" | "web";

export interface RecentItem {
  path: string;
  name: string;
  kind: string;
  openedAt: number;
  groupId?: string;
}

export interface RecentFolder {
  path: string;
  name: string;
  openedAt: number;
  groupId?: string;
}

export interface FolderEntry {
  name: string;
  path: string;
  relPath: string;
  isDir: boolean;
  kind?: string;
  size?: number;
  modTime?: number;
  children?: FolderEntry[];
}

export interface FolderListing {
  path: string;
  name: string;
  entries: FolderEntry[];
  fileCount: number;
  truncated?: boolean;
}

export interface Prefs {
  theme: ThemeMode;
  zoom: number;
  recent: RecentItem[];
  recentFolders: RecentFolder[];
  recentGroups?: RecentDocGroup[];
  recentFolderGroups?: RecentFolderGroup[];
  toolbarPos?: ToolbarPos;
  mdBg?: string;
  mdWidth?: number;
  uiStyle?: UiStyle;
  uiFont?: string;
  monoFont?: string;
  bgOpacity?: number;
  bgImage?: string;
  bgImageOpacity?: number;
  sidebarSide?: SidebarSide;
  sidebarWidth?: number;
  outlineWidth?: number;
  sidebarOpen?: boolean;
  sidebarMode?: SidebarMode;
  webHistoryRetentionDays?: WebHistoryRetentionDays;
  excerptBookPath?: string;
  defaultExcerptBookPath?: string;
  excerptPlainText?: boolean;
}

export interface SaveResult {
  name?: string;
  path?: string;
  imageRewrites?: Record<string, string>;
}

export interface MdImageRef {
  src: string;
  alt: string;
}

export type MdPasteResult =
  | { kind: "image"; images?: MdImageRef[]; src?: string; alt?: string }
  | { kind: "text"; text: string };

export function apiBasePrefix(): string {
  if (typeof window === "undefined" || !window.location?.pathname) return "";
  const p = window.location.pathname;
  const dir = p.endsWith("/") ? p.slice(0, -1) : p.slice(0, Math.max(0, p.lastIndexOf("/")));
  return dir === "/" ? "" : dir;
}

export function apiUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${apiBasePrefix()}${normalized}`;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(apiUrl(path), { credentials: "same-origin", ...init });
  const body: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (body as { error?: string }).error;
    throw new Error(msg ?? `HTTP ${r.status}`);
  }
  return body as T;
}

function post<T>(path: string, body?: unknown): Promise<T> {
  return req<T>(path, {
    method: "POST",
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

// server returns either a bare Doc or { doc: Doc | null }
export const state = async (): Promise<Doc | null> => {
  const r = await req<Doc | { doc: Doc | null }>("/api/state");
  return "doc" in r ? r.doc : r;
};

export const dialogOpen = () => post<Doc | { cancelled: true }>("/api/dialog-open");

// pickOnly variant: returns the chosen path without loading it into this window
export const dialogPick = () =>
  post<{ path?: string; cancelled?: true }>("/api/dialog-open", { pickOnly: true });

// launch a NEW app instance/window (multi-window = multi-process).
// Headless servers answer {url}; we open it as a new browser window here.
export type SpawnArgs =
  | { path: string; import?: boolean }
  | { blank: true; kind?: "xlsx" | "docx" | "md" };
export const spawn = async (args: SpawnArgs): Promise<void> => {
  const r = await post<Record<string, never> | { url: string }>("/api/spawn", args);
  if ("url" in r) window.open(r.url, "_blank");
};

// stage dropped-file bytes to a temp path so another instance can --import it
// (imported docs get Path "" → save-as required)
export const importTemp = (name: string, data: ArrayBuffer) =>
  req<{ path: string }>(`/api/import-temp?name=${encodeURIComponent(name)}`, {
    method: "POST",
    body: data,
  });

export const open = (path: string) => post<Doc>("/api/open", { path });

export const openBytes = (name: string, data: ArrayBuffer) =>
  req<Doc>(`/api/open-bytes?name=${encodeURIComponent(name)}`, {
    method: "POST",
    body: data,
  });

export const saveAs = (name: string) =>
  post<{ path?: string; cancelled?: true }>(
    `/api/dialog-save-as?name=${encodeURIComponent(name)}`
  );

export const save = (doc: Doc) =>
  post<SaveResult | { needPath: true }>("/api/save", doc);

export const saveTo = (path: string, doc: Doc) =>
  post<SaveResult>("/api/save-to", { path, doc });

export const getClipboard = () => req<{ text: string }>("/api/clipboard");

export const setClipboard = (text: string) => post<Record<string, never>>("/api/clipboard", { text });

export const mdPaste = (docPath: string) =>
  post<MdPasteResult>("/api/md-paste", { doc: docPath });

export const mdUploadImage = (docPath: string, name: string, data: ArrayBuffer) =>
  req<MdImageRef>(
    `/api/md-image?doc=${encodeURIComponent(docPath)}&name=${encodeURIComponent(name)}`,
    { method: "POST", body: data }
  );

export const mdPickImages = (docPath: string) =>
  post<{ images?: MdImageRef[]; cancelled?: true }>("/api/md-image-pick", { doc: docPath });

export function mdImagePreviewUrl(rawSrc: string, docPath: string): string {
  if (!rawSrc) return "";
  if (/^(?:https?:|data:image\/)/i.test(rawSrc)) return rawSrc;
  return apiUrl(`/api/md-image?src=${encodeURIComponent(rawSrc)}&doc=${encodeURIComponent(docPath)}`);
}

export const quit = () => post<Record<string, never>>("/api/quit");

export const getPrefs = () => req<Prefs>("/api/prefs");

export const setPrefs = (patch: {
  theme?: ThemeMode;
  zoom?: number;
  toolbarPos?: ToolbarPos;
  mdBg?: string;
  mdWidth?: number;
  uiStyle?: UiStyle;
  uiFont?: string;
  monoFont?: string;
  bgOpacity?: number;
  bgImageOpacity?: number;
  sidebarSide?: SidebarSide;
  sidebarWidth?: number;
  outlineWidth?: number;
  sidebarOpen?: boolean;
  sidebarMode?: SidebarMode;
  webHistoryRetentionDays?: WebHistoryRetentionDays;
  excerptBookPath?: string;
  excerptPlainText?: boolean;
}) => post<Prefs>("/api/prefs", patch);

export const listFonts = () => req<{ fonts: string[] }>("/api/fonts");

export const pickBgImage = () =>
  post<{ prefs?: Prefs; cancelled?: true }>("/api/bg-image-pick");

export const uploadBgImage = (name: string, data: ArrayBuffer) =>
  req<Prefs>(`/api/bg-image?name=${encodeURIComponent(name)}`, {
    method: "POST",
    body: data,
  });

export const clearBgImage = () => req<Prefs>("/api/bg-image", { method: "DELETE" });

export const bgImageUrl = (version: string): string =>
  apiUrl(`/api/bg-image?v=${encodeURIComponent(version)}`);

export const removeRecent = (args: { path?: string; all?: boolean }) =>
  post<Prefs>("/api/recent/remove", args);

export const setRecentGroup = (body: {
  path: string;
  groupId: string;
  name?: string;
  kind?: string;
}) => post<Prefs>("/api/recent/group", body);

export const createRecentGroup = (body: { name: string; color?: WebGroupColor }) =>
  post<{ group: RecentDocGroup; prefs: Prefs }>("/api/recent/groups/create", body);

export const updateRecentGroup = (body: { id: string; name?: string; color?: WebGroupColor }) =>
  post<{ group: RecentDocGroup; prefs: Prefs }>("/api/recent/groups/update", body);

export const deleteRecentGroup = (id: string) =>
  post<Prefs>("/api/recent/groups/delete", { id });

export const dialogOpenFolder = () =>
  post<FolderListing | { cancelled: true }>("/api/dialog-open-folder");

export const listFolder = (path: string, recordRecent = true) =>
  post<FolderListing>("/api/folder/list", { path, recordRecent });

export const removeRecentFolder = (args: { path?: string; all?: boolean }) =>
  post<Prefs>("/api/recent-folders/remove", args);

export const setRecentFolderGroup = (body: { path: string; groupId: string }) =>
  post<Prefs>("/api/recent-folders/group", body);

export const createRecentFolderGroup = (body: { name: string; color?: WebGroupColor }) =>
  post<{ group: RecentFolderGroup; prefs: Prefs }>("/api/recent-folders/groups/create", body);

export const updateRecentFolderGroup = (body: { id: string; name?: string; color?: WebGroupColor }) =>
  post<{ group: RecentFolderGroup; prefs: Prefs }>("/api/recent-folders/groups/update", body);

export const deleteRecentFolderGroup = (id: string) =>
  post<Prefs>("/api/recent-folders/groups/delete", { id });

export const rename = (path: string, newName: string) =>
  post<{ path: string; name: string }>("/api/rename", { path, newName });

export const reveal = (path: string, allowDir?: boolean) =>
  post<Record<string, never>>("/api/reveal", allowDir ? { path, allowDir: true } : { path });

export const setTitle = (title: string) =>
  post<Record<string, never>>("/api/title", { title });

export type WebProvider =
  | "kdocs"
  | "feishu"
  | "dingtalk"
  | "tencent"
  | "notion"
  | "yuque"
  | "google"
  | "web";

export type WebGroupColor =
  | ""
  | "blue"
  | "green"
  | "amber"
  | "purple"
  | "rose"
  | "slate";

export interface WebDocGroup {
  id: string;
  name: string;
  color?: WebGroupColor;
  createdAt: number;
  order: number;
}

export type RecentDocGroup = WebDocGroup;
export type RecentFolderGroup = WebDocGroup;

export interface WebDocItem {
  id: string;
  url: string;
  canonicalUrl: string;
  title: string;
  alias?: string;
  provider: WebProvider;
  groupId?: string;
  tags: string[];
  note?: string;
  pinned?: boolean;
  visitCount: number;
  firstVisitedAt: number;
  lastVisitedAt: number;
}

export type WebHistoryRetentionDays = 3 | 7;

export interface WebHistoryEntry {
  id: string;
  day: string;
  url: string;
  canonicalUrl: string;
  title: string;
  provider: WebProvider;
  visitedAt: number;
  visitCount: number;
}

export interface WebHistorySnapshot {
  retentionDays: WebHistoryRetentionDays;
  entries: WebHistoryEntry[];
}

export interface WebDocsLibrary {
  groups: WebDocGroup[];
  items: WebDocItem[];
}

export interface PendingWebOpen {
  url: string;
  group?: string;
  title?: string;
}

export interface NativeExcerptTarget {
  action: "tab" | "default-book" | "recent" | "new-md" | "picker";
  tabId?: string;
  path?: string;
  label: string;
  badge?: string;
  docKind?: "md" | "docx" | "txt";
  section: "open" | "book" | "recent" | "create";
}

export interface ExcerptMenuSpec {
  plainText: boolean;
  items: NativeExcerptTarget[];
}

export interface WebTabSelection {
  text: string;
  html?: string;
  url: string;
  title: string;
  fromClipboard?: boolean;
}

export interface ExcerptAppendResult {
  path: string;
  name: string;
  kind: "md" | "docx" | "txt";
  created: boolean;
  undoToken: string;
}

export interface ExcerptUndoResult {
  path: string;
  removed: boolean;
}

export type WebTabEvent =
  | {
      type: "state";
      tabId: string;
      url: string;
      title: string;
      loading: boolean;
      committed?: boolean;
      progress: number;
      canGoBack: boolean;
      canGoForward: boolean;
    }
  | { type: "new-tab"; tabId: string; url: string }
  | { type: "focus"; tabId: string }
  | { type: "download-finished"; tabId: string; path: string; filename: string }
  | { type: "load-error"; tabId: string; message: string; code?: number }
  | {
      type: "excerpt";
      tabId: string;
      action: "tab" | "default-book" | "recent" | "new-md" | "picker";
      tabTargetId?: string;
      path?: string;
      text: string;
      html?: string;
      url: string;
      title: string;
    }
  | { type: "excerpt-toggle-plain"; tabId: string };

export interface WebTabBoundsPayload {
  tabId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export interface WebTabActionPayload {
  tabId: string;
  action:
    | "back"
    | "forward"
    | "reload"
    | "stop"
    | "navigate"
    | "zoom"
    | "find"
    | "clear-find"
    | "focus"
    | "close";
  url?: string;
  zoom?: number;
  query?: string;
  backwards?: boolean;
}

export const pendingOpens = () =>
  req<{ paths: string[]; urls?: PendingWebOpen[] }>("/api/pending-opens");

export const getWebDocs = () => req<WebDocsLibrary>("/api/webdocs");

export const visitWebDoc = (body: {
  url: string;
  title?: string;
  groupId?: string;
  groupName?: string;
  tags?: string[];
  note?: string;
  alias?: string;
  updateTitleOnly?: boolean;
}) =>
  post<{ item?: WebDocItem; skipped?: boolean; library: WebDocsLibrary }>(
    "/api/webdocs/visit",
    body
  );

export const updateWebDoc = (body: {
  id: string;
  alias?: string;
  groupId?: string;
  tags?: string[];
  note?: string;
  pinned?: boolean;
  title?: string;
}) => post<{ item: WebDocItem; library: WebDocsLibrary }>("/api/webdocs/update", body);

export const deleteWebDoc = (body: { id?: string; clearHistory?: boolean }) =>
  post<WebDocsLibrary>("/api/webdocs/delete", body);

export const createWebDocGroup = (body: { name: string; color?: WebGroupColor }) =>
  post<{ group: WebDocGroup; library: WebDocsLibrary }>("/api/webdocs/groups/create", body);

export const updateWebDocGroup = (body: {
  id: string;
  name?: string;
  color?: WebGroupColor;
}) => post<{ group: WebDocGroup; library: WebDocsLibrary }>("/api/webdocs/groups/update", body);

export const deleteWebDocGroup = (id: string) =>
  post<WebDocsLibrary>("/api/webdocs/groups/delete", { id });

export const getWebHistory = () => req<WebHistorySnapshot>("/api/webhistory");

export const recordWebHistory = (body: {
  url: string;
  title?: string;
  updateTitleOnly?: boolean;
}) =>
  post<{
    entry?: WebHistoryEntry;
    skipped?: boolean;
    retentionDays: WebHistoryRetentionDays;
  }>("/api/webhistory/visit", body);

export const deleteWebHistory = (body: {
  id?: string;
  day?: string;
  all?: boolean;
}) => post<WebHistorySnapshot>("/api/webhistory/delete", body);

export const openExternal = (url: string) =>
  post<Record<string, never>>("/api/open-external", { url });

export const webTabCapabilities = () =>
  req<{ supported: boolean }>("/api/webtab/capabilities");

export const webTabOpen = (
  tabId: string,
  url: string,
  bounds?: Omit<WebTabBoundsPayload, "tabId">
) =>
  post<{ supported: boolean }>("/api/webtab/open", {
    tabId,
    url,
    ...(bounds ? { hasBounds: true, ...bounds } : {}),
  });

export const webTabBounds = (bounds: WebTabBoundsPayload) =>
  post<Record<string, never>>("/api/webtab/bounds", bounds);

export const webTabAction = (payload: WebTabActionPayload) =>
  post<Record<string, never>>("/api/webtab/action", payload);

export const webTabSuspend = (suspended: boolean) =>
  post<{ snapshots: Record<string, string> }>("/api/webtab/suspend", { suspended });

export const excerptAppend = (body: {
  path: string;
  createIfMissing?: boolean;
  markdown?: string;
  text?: string;
  blocks?: Block[];
}) => post<ExcerptAppendResult>("/api/excerpt/append", body);

export const excerptUndo = (token: string) =>
  post<ExcerptUndoResult>("/api/excerpt/undo", { token });

export const ensureExcerptBook = (path: string) =>
  post<Doc>("/api/excerpt/ensure-book", { path });

export const webTabSetExcerptMenu = (spec: ExcerptMenuSpec) =>
  post<Record<string, never>>("/api/webtab/excerpt-menu", spec);

export const webTabCaptureSelection = (tabId: string, clipboardFallback = true) =>
  post<WebTabSelection>("/api/webtab/capture-selection", { tabId, clipboardFallback });
