// Contract model + /api/* client (docs/contract.md)

export interface CellStyle {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  sz?: number;
  c?: string;
  bg?: string;
  al?: string;
  w?: boolean;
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
}

export interface Seg {
  t: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
}

export interface Block {
  orig: number;
  type: string;
  style?: string;
  list?: boolean;
  text?: string;
  segs?: Seg[];
  rows?: string[][];
}

export interface Doc {
  kind: string; // "xlsx" | "docx" | "csv"
  name: string;
  path: string;
  sheets?: Sheet[];
  blocks?: Block[];
}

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
export type SpawnArgs = { path: string; import?: boolean } | { blank: true };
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

export const save = (doc: Doc) => post<Record<string, never> | { needPath: true }>("/api/save", doc);

export const saveTo = (path: string, doc: Doc) =>
  post<Record<string, never>>("/api/save-to", { path, doc });

export const getClipboard = () => req<{ text: string }>("/api/clipboard");

export const setClipboard = (text: string) => post<Record<string, never>>("/api/clipboard", { text });

export const quit = () => post<Record<string, never>>("/api/quit");
