import type { CellStyle, Doc } from "./api";

export const store = {
  doc: null as Doc | null,
  // live value grid per sheet (values only); synced from jspreadsheet on change
  sheetData: [] as string[][][],
  // live style grid per sheet: [sheet][row][col] -> CellStyle (copy of loaded
  // cell.s plus this session's edits; written to payload cell s on save)
  sheetStyle: [] as (CellStyle | undefined)[][][],
  sheetIdx: 0,
  dirty: false,
};

export function setDoc(doc: Doc | null): void {
  store.doc = doc;
  store.sheetData = (doc?.sheets ?? []).map((s) =>
    s.cells.map((row) => row.map((c) => c?.v ?? ""))
  );
  store.sheetStyle = (doc?.sheets ?? []).map((s) =>
    s.cells.map((row) => row.map((c) => (c?.s ? { ...c.s } : undefined)))
  );
  store.sheetIdx = 0;
  store.dirty = false;
}
