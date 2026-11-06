import "jspreadsheet-ce/dist/jspreadsheet.css";
import "jsuites/dist/jsuites.css";
import "../app.css";

import * as api from "./api";
import type { CellStyle, Doc, Sheet } from "./api";
import { store, setDoc } from "./store";
import {
  mountSheet,
  selectionTSV,
  pasteTSV,
  clearSelection,
  colName,
  parseCellName,
  cellStyleAt,
  type SheetHandle,
} from "./sheet";
import { mountDocx, type DocxHandle } from "./docx";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const main = $("main");
const tabs = $("tabs");
const statusMsg = $("status-msg");
const statusRight = $("status-right");
const nameText = $("name-text");
const dot = $("dirty-dot");
const namebox = $<HTMLInputElement>("namebox");
const fxInput = $<HTMLInputElement>("fx-input");
const colorBar = $("fmt-color-bar");
const bgBar = $("fmt-bg-bar");

let sheet: SheetHandle | null = null;
let docx: DocxHandle | null = null;
let statusTimer = 0;
let sel: [number, number, number, number] | null = null;

function status(msg: string, err = false): void {
  statusMsg.textContent = msg;
  statusMsg.classList.toggle("err", err);
  statusMsg.classList.remove("fade");
  clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => statusMsg.classList.add("fade"), 3000);
}

function right(msg: string): void {
  statusRight.textContent = msg;
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function refreshTitle(): void {
  const n = store.doc?.name ?? "";
  document.title = (store.dirty ? "*" : "") + (n || "GOffice");
  nameText.textContent = n;
  dot.classList.toggle("on", store.dirty);
}

function markDirty(): void {
  if (!store.doc) return;
  store.dirty = true;
  refreshTitle();
}

/* ---- selection side panels (name box / fx / aggregate / fmt state) ---- */

const rangeName = (x1: number, y1: number, x2: number, y2: number): string =>
  x1 === x2 && y1 === y2
    ? `${colName(x1)}${y1 + 1}`
    : `${colName(x1)}${y1 + 1}:${colName(x2)}${y2 + 1}`;

const cellValue = (r: number, c: number): string =>
  store.sheetData[store.sheetIdx]?.[r]?.[c] ?? "";

function numOf(v: string): number | null {
  const t = v.trim().replace(/,/g, "").replace(/%$/, "");
  if (t === "" || Number.isNaN(Number(t))) return null;
  return Number(t);
}

function aggregate(x1: number, y1: number, x2: number, y2: number): string {
  let sum = 0;
  let nums = 0;
  let nonEmpty = 0;
  for (let r = y1; r <= y2; r++) {
    for (let c = x1; c <= x2; c++) {
      const v = cellValue(r, c);
      if (v.trim() !== "") nonEmpty++;
      const n = numOf(v);
      if (n !== null) {
        sum += n;
        nums++;
      }
    }
  }
  const fmt = (n: number) =>
    n.toLocaleString(undefined, { maximumFractionDigits: 4 });
  if (nums > 0)
    return `求和 ${fmt(sum)} · 平均 ${fmt(sum / nums)} · 计数 ${nums}`;
  return `计数 ${nonEmpty || (x2 - x1 + 1) * (y2 - y1 + 1)}`;
}

function syncFmtButtons(): void {
  const cs = sel ? cellStyleAt(store.sheetIdx, sel[1], sel[0]) : undefined;
  $("fmt-b").classList.toggle("active", !!cs?.b);
  $("fmt-i").classList.toggle("active", !!cs?.i);
  $("fmt-u").classList.toggle("active", !!cs?.u);
  $("fmt-al").classList.toggle("active", cs?.al === "left");
  $("fmt-ac").classList.toggle("active", cs?.al === "center");
  $("fmt-ar").classList.toggle("active", cs?.al === "right");
  colorBar.style.background = cs?.c ?? "#000000";
  bgBar.style.background = cs?.bg ?? "transparent";
}

function onSelect(x1: number, y1: number, x2: number, y2: number): void {
  sel = [
    Math.min(x1, x2),
    Math.min(y1, y2),
    Math.max(x1, x2),
    Math.max(y1, y2),
  ];
  namebox.value = rangeName(...sel);
  fxInput.value = cellValue(sel[1], sel[0]);
  right(aggregate(...sel));
  syncFmtButtons();
}

function clearSelPanel(): void {
  sel = null;
  namebox.value = "";
  fxInput.value = "";
  right("");
  syncFmtButtons();
}

/* ---- fmt toolbar ---- */

function applyPatch(patch: Partial<CellStyle>): void {
  if (!sheet || !sel) return;
  sheet.applyStyle(sel[0], sel[1], sel[2], sel[3], patch);
  markDirty();
  syncFmtButtons();
}

function toggleFlag(k: "b" | "i" | "u"): void {
  if (!sheet || !sel) return;
  const cur = cellStyleAt(store.sheetIdx, sel[1], sel[0])?.[k];
  applyPatch({ [k]: cur ? undefined : true });
}

/* ---- sheet tabs ---- */

const sheetLabel = (s: Sheet, i: number): string =>
  s.newName || s.name || `Sheet${i + 1}`;

const isSheet = (): boolean =>
  !!store.doc && (store.doc.kind === "xlsx" || store.doc.kind === "csv");

function renderTabs(): void {
  tabs.innerHTML = "";
  const d = store.doc;
  if (!d || !isSheet()) return;
  const multi = d.kind === "xlsx";
  (d.sheets ?? []).forEach((s, i) => {
    const t = document.createElement("div");
    t.className = "tab" + (i === store.sheetIdx ? " active" : "");
    const label = document.createElement("span");
    label.className = "tab-label";
    label.textContent = sheetLabel(s, i);
    label.onclick = () => switchSheet(i);
    if (multi) label.ondblclick = () => renameTab(t, s);
    t.appendChild(label);
    if (multi && (d.sheets?.length ?? 0) > 1) {
      const x = document.createElement("span");
      x.className = "tab-x";
      x.textContent = "✕";
      x.title = "删除工作表";
      x.onclick = (e) => {
        e.stopPropagation();
        deleteSheet(i);
      };
      t.appendChild(x);
    }
    tabs.appendChild(t);
  });
  if (multi) {
    const add = document.createElement("button");
    add.id = "tab-add";
    add.textContent = "+";
    add.title = "新建工作表";
    add.onclick = addSheet;
    tabs.appendChild(add);
  }
}

function renameTab(tab: HTMLElement, s: Sheet): void {
  const label = tab.querySelector(".tab-label") as HTMLElement;
  const cur = s.newName || s.name;
  const input = document.createElement("input");
  input.className = "tab-edit";
  input.value = cur;
  label.replaceWith(input);
  input.focus();
  input.select();
  const taken = new Set(
    (store.doc?.sheets ?? []).filter((o) => o !== s).map((o) => o.newName || o.name)
  );
  let done = false;
  const commit = (save: boolean): void => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v && v !== cur) {
      if (taken.has(v)) status("名称已存在", true);
      else {
        s.newName = v === s.name ? undefined : v;
        markDirty();
      }
    }
    renderTabs();
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Enter") commit(true);
    else if (e.key === "Escape") commit(false);
  };
  input.onblur = () => commit(true);
  input.onclick = (e) => e.stopPropagation();
}

function uniqueSheetName(): string {
  const taken = new Set(
    (store.doc?.sheets ?? []).map((s) => s.newName || s.name)
  );
  for (let n = 1; ; n++) {
    const name = `Sheet${n}`;
    if (!taken.has(name)) return name;
  }
}

const emptyGrid = (rows: number, cols: number) =>
  Array.from({ length: rows }, () => Array.from({ length: cols }, () => ""));

function addSheet(): void {
  const d = store.doc;
  if (!d || d.kind !== "xlsx") return;
  const cells = emptyGrid(50, 10).map((r) => r.map((v) => ({ v })));
  d.sheets!.push({ name: "", newName: uniqueSheetName(), cells });
  store.sheetData.push(emptyGrid(50, 10));
  store.sheetStyle.push(
    Array.from({ length: 50 }, () => Array.from({ length: 10 }, () => undefined))
  );
  markDirty();
  renderTabs();
  switchSheet(d.sheets!.length - 1);
}

function deleteSheet(i: number): void {
  const d = store.doc;
  if (!d || d.kind !== "xlsx") return;
  if ((d.sheets?.length ?? 0) <= 1) {
    status("最后一个工作表不能删除", true);
    return;
  }
  const name = sheetLabel(d.sheets![i]!, i);
  // sync the live grid back to store at its OLD index before arrays shift
  if (sheet) {
    sheet.destroy();
    sheet = null;
  }
  d.sheets!.splice(i, 1);
  store.sheetData.splice(i, 1);
  store.sheetStyle.splice(i, 1);
  markDirty();
  status(`已删除 ${name}，保存后生效`);
  renderTabs();
  switchSheet(Math.min(i, d.sheets!.length - 1));
}

/* ---- mount / render ---- */

function teardown(): void {
  if (sheet) {
    sheet.destroy();
    sheet = null;
  }
  if (docx) {
    docx.destroy();
    docx = null;
  }
}

const sheetHooks = {
  onMutate: markDirty,
  onSelect,
  onStyleSync: syncFmtButtons,
};

function render(doc: Doc): void {
  teardown();
  setDoc(doc);
  main.innerHTML = "";
  refreshTitle();
  document.body.dataset.kind =
    doc.kind === "docx" ? "docx" : isSheet() ? "sheet" : "none";
  if (doc.kind === "docx") {
    clearSelPanel();
    renderTabs();
    docx = mountDocx(main, doc.blocks ?? [], {
      onMutate: markDirty,
      onWords: (n) => right(`字数 ${n.toLocaleString()}`),
    });
    return;
  }
  renderTabs();
  switchSheet(0);
}

function switchSheet(i: number): void {
  if (sheet) {
    sheet.destroy();
    sheet = null;
  }
  store.sheetIdx = i;
  tabs
    .querySelectorAll(".tab")
    .forEach((c, j) => c.classList.toggle("active", j === i));
  clearSelPanel();
  sheet = mountSheet(main, i, sheetHooks);
}

function welcome(): void {
  teardown();
  setDoc(null);
  document.body.dataset.kind = "none";
  main.innerHTML = "";
  tabs.innerHTML = "";
  clearSelPanel();
  const w = document.createElement("div");
  w.className = "welcome";
  const logo = document.createElement("div");
  logo.className = "logo";
  logo.textContent = "📄";
  const btn = document.createElement("button");
  btn.textContent = "打开文件";
  btn.onclick = openDialog;
  const btnNew = document.createElement("button");
  btnNew.textContent = "新建表格";
  btnNew.onclick = () => void newDoc();
  const hint = document.createElement("div");
  hint.textContent = "支持 .xlsx / .csv / .docx，可直接拖拽文件到窗口";
  w.append(logo, btn, btnNew, hint);
  main.appendChild(w);
  refreshTitle();
}

async function openDialog(): Promise<void> {
  try {
    if (store.doc) {
      // this window keeps its doc — pick a path and open it in a new window
      const r = await api.dialogPick();
      if (r.cancelled || !r.path) return;
      await api.spawn({ path: r.path });
      status("已在新窗口打开");
      return;
    }
    const r = await api.dialogOpen();
    if ("cancelled" in r) return;
    render(r);
  } catch (e) {
    status(errMsg(e), true);
  }
}

async function newDoc(): Promise<void> {
  if (store.doc) {
    // this window keeps its doc — spawn a blank workbook in a new window
    try {
      await api.spawn({ blank: true });
      status("已在新窗口新建");
    } catch (e) {
      status(errMsg(e), true);
    }
    return;
  }
  const cells = emptyGrid(50, 10).map((r) => r.map((v) => ({ v })));
  render({
    kind: "xlsx",
    name: "未命名.xlsx",
    path: "",
    sheets: [{ name: "", newName: "Sheet1", cells }],
  });
  status("已新建空白工作簿，保存时选择路径");
}

/* ---- save ---- */

function collectDoc(): Doc {
  const d = store.doc!;
  if (d.kind === "docx") {
    return { kind: d.kind, name: d.name, path: d.path, blocks: docx!.collect() };
  }
  if (sheet) sheet.sync();
  return {
    kind: d.kind,
    name: d.name,
    path: d.path,
    sheets: d.sheets!.map((s, i) => {
      const vals = store.sheetData[i]!;
      const grid = store.sheetStyle[i] ?? [];
      const used = (r: number, c: number) =>
        (vals[r]?.[c] ?? "") !== "" || grid[r]?.[c] !== undefined;
      // trim to used range (the jspreadsheet grid is padded to minDimensions)
      let rows = Math.max(vals.length, grid.length);
      const rowUsed = (r: number) =>
        (vals[r] ?? []).some((_, c) => used(r, c)) ||
        (grid[r] ?? []).some((cs) => cs !== undefined);
      while (rows > 1 && !rowUsed(rows - 1)) rows--;
      let cols = Math.max(
        1,
        ...vals.slice(0, rows).map((r) => r.length),
        ...grid.slice(0, rows).map((r) => r.length)
      );
      const colUsed = (c: number) =>
        Array.from({ length: rows }, (_, ri) => ri).some((ri) => used(ri, c));
      while (cols > 1 && !colUsed(cols - 1)) cols--;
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
      };
    }),
  };
}

async function saveViaDialog(payload: Doc): Promise<boolean> {
  const r = await api.saveAs(store.doc!.name);
  if (r.cancelled || !r.path) return false;
  payload.path = r.path;
  await api.saveTo(r.path, payload);
  store.doc!.path = r.path;
  return true;
}

async function saveDoc(forceAs = false): Promise<void> {
  const d = store.doc;
  if (!d) {
    status("没有打开的文档", true);
    return;
  }
  try {
    const payload = collectDoc();
    let ok: boolean;
    if (forceAs || !d.path) {
      ok = await saveViaDialog(payload);
    } else {
      const r = await api.save(payload);
      ok = "needPath" in r ? await saveViaDialog(payload) : true;
    }
    if (!ok) return;
    store.dirty = false;
    refreshTitle();
    status("已保存");
  } catch (e) {
    status(errMsg(e), true);
  }
}

/* ---- clipboard bridge (WKWebView has no Edit menu) ---- */

function editField(): HTMLTextAreaElement | HTMLInputElement | null {
  const ae = document.activeElement;
  if (ae instanceof HTMLTextAreaElement || ae instanceof HTMLInputElement) return ae;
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
      .catch((e) => status(errMsg(e), true));
  } else if (s !== t) {
    api.setClipboard(el.value.slice(s, t)).catch((e) => status(errMsg(e), true));
    if (k === "x") {
      el.setRangeText("", s, t, "start");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
}

function clipboardKey(k: string, e: KeyboardEvent): void {
  const d = store.doc;
  if (!d) return;
  const f = editField();
  if (f) {
    e.preventDefault();
    e.stopImmediatePropagation();
    textClipboard(k, f);
    return;
  }
  if (d.kind === "docx") {
    if (k === "v") {
      e.preventDefault();
      e.stopImmediatePropagation();
      api
        .getClipboard()
        .then(({ text }) => {
          document.execCommand("insertText", false, text);
          markDirty();
        })
        .catch((err) => status(errMsg(err), true));
    }
    return; // c/x: browser default + "copy" event mirror below
  }
  if (!sheet) return;
  const inst = sheet.inst;
  if (k === "c" || k === "x") {
    const tsv = selectionTSV(inst);
    if (tsv === null) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    api.setClipboard(tsv).catch((err) => status(errMsg(err), true));
    if (k === "x") clearSelection(inst);
  } else {
    e.preventDefault();
    e.stopImmediatePropagation();
    api
      .getClipboard()
      .then(({ text }) => pasteTSV(inst, text))
      .catch((err) => status(errMsg(err), true));
  }
}

/* ---- name box / fx bar ---- */

namebox.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter") {
    const m = /^([A-Za-z]{1,3}\d{1,7})(?::([A-Za-z]{1,3}\d{1,7}))?$/.exec(
      namebox.value.trim()
    );
    const a = m ? parseCellName(m[1]!) : null;
    const b = m && m[2] ? parseCellName(m[2]) : a;
    if (sheet && a && b) {
      try {
        sheet.inst.updateSelectionFromCoords(a[0], a[1], b[0], b[1]);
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

fxInput.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (!sheet || !sel) return;
  if (e.key === "Enter") {
    sheet.inst.setValueFromCoords(sel[0], sel[1], fxInput.value);
    fxInput.blur();
  } else if (e.key === "Escape") {
    fxInput.value = cellValue(sel[1], sel[0]);
    fxInput.blur();
  }
});
fxInput.addEventListener("blur", () => {
  if (sel) fxInput.value = cellValue(sel[1], sel[0]);
});

/* ---- fmt toolbar wiring ---- */

$("fmt-b").onclick = () => toggleFlag("b");
$("fmt-i").onclick = () => toggleFlag("i");
$("fmt-u").onclick = () => toggleFlag("u");
$("fmt-al").onclick = () => applyPatch({ al: "left" });
$("fmt-ac").onclick = () => applyPatch({ al: "center" });
$("fmt-ar").onclick = () => applyPatch({ al: "right" });
$<HTMLInputElement>("fmt-color").onchange = (e) =>
  applyPatch({ c: (e.target as HTMLInputElement).value });
$<HTMLInputElement>("fmt-bg").onchange = (e) =>
  applyPatch({ bg: (e.target as HTMLInputElement).value });

/* ---- global listeners ---- */

window.addEventListener(
  "keydown",
  (e) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    const inSheet = !!sheet && isSheet();
    if (k === "o") {
      e.preventDefault();
      e.stopImmediatePropagation();
      void openDialog();
    } else if (k === "s") {
      e.preventDefault();
      e.stopImmediatePropagation();
      void saveDoc(e.shiftKey);
    } else if (k === "q") {
      e.preventDefault();
      e.stopImmediatePropagation();
      api.quit().catch(() => {});
    } else if (k === "c" || k === "v" || k === "x") {
      clipboardKey(k, e);
    } else if (
      inSheet &&
      !e.shiftKey &&
      !editField() &&
      (k === "b" || k === "i" || k === "u")
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleFlag(k as "b" | "i" | "u");
    }
  },
  true
);

document.addEventListener("copy", () => {
  if (store.doc?.kind !== "docx") return;
  const s = document.getSelection()?.toString();
  if (s) api.setClipboard(s).catch(() => {});
});

window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  if (store.doc) {
    // this window keeps its doc — stage bytes to temp, open in a new window
    f.arrayBuffer()
      .then((buf) => api.importTemp(f.name, buf))
      .then(({ path }) => api.spawn({ path, import: true }))
      .then(() => status("已在新窗口打开"))
      .catch((err) => status(errMsg(err), true));
    return;
  }
  f.arrayBuffer()
    .then((buf) => api.openBytes(f.name, buf))
    .then(render)
    .catch((err) => status(errMsg(err), true));
});

window.addEventListener("beforeunload", (e) => {
  if (store.dirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});

/* ---- init ---- */

$("btn-open").onclick = () => void openDialog();
$("btn-save").onclick = () => void saveDoc(false);
$("btn-saveas").onclick = () => void saveDoc(true);
$("btn-new").onclick = () => void newDoc();

api
  .state()
  .then((doc) => {
    if (doc) render(doc);
    else welcome();
  })
  .catch((e) => {
    welcome();
    status(errMsg(e), true);
  });
