import type { Doc } from "./api";

export const store = {
  doc: null as Doc | null,
  // live value grid per sheet (values only); synced from jspreadsheet on change
  sheetData: [] as string[][][],
  sheetIdx: 0,
  dirty: false,
};

export function setDoc(doc: Doc | null): void {
  store.doc = doc;
  store.sheetData = (doc?.sheets ?? []).map((s) =>
    s.cells.map((row) => row.map((c) => c?.v ?? ""))
  );
  store.sheetIdx = 0;
  store.dirty = false;
}
