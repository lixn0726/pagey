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

export type TextLang = "yaml" | "xml" | "json" | "jsonl" | "sql" | "txt";

export interface Doc {
  kind: string; // "xlsx" | "docx" | "csv" | "md" | "text"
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

export interface RecentItem {
  path: string;
  name: string;
  kind: string;
  openedAt: number;
}

export interface Prefs {
  theme: ThemeMode;
  zoom: number;
  recent: RecentItem[];
  toolbarPos?: ToolbarPos;
  mdBg?: string;
  mdWidth?: number;
  uiStyle?: UiStyle;
  uiFont?: string;
  monoFont?: string;
  bgOpacity?: number;
  bgImage?: string;
  bgImageOpacity?: number;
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

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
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
  return `/api/md-image?src=${encodeURIComponent(rawSrc)}&doc=${encodeURIComponent(docPath)}`;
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
  `/api/bg-image?v=${encodeURIComponent(version)}`;

export const removeRecent = (args: { path?: string; all?: boolean }) =>
  post<Prefs>("/api/recent/remove", args);

export const rename = (path: string, newName: string) =>
  post<{ path: string; name: string }>("/api/rename", { path, newName });

export const reveal = (path: string) =>
  post<Record<string, never>>("/api/reveal", { path });

export const setTitle = (title: string) =>
  post<Record<string, never>>("/api/title", { title });

export const pendingOpens = () => req<{ paths: string[] }>("/api/pending-opens");
