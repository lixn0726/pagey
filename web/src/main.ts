import "jspreadsheet-ce/dist/jspreadsheet.css";
import "jsuites/dist/jsuites.css";
import "../app.css";

import * as api from "./api";
import type { Doc } from "./api";
import { store, setDoc } from "./store";
import {
  mountSheet,
  selectionTSV,
  pasteTSV,
  clearSelection,
  type SheetHandle,
} from "./sheet";
import { mountDocx, type DocxHandle } from "./docx";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const main = $("main");
const tabs = $("tabs");
const statusEl = $("status");
const nameText = $("name-text");
const dot = $("dirty-dot");

let sheet: SheetHandle | null = null;
let docx: DocxHandle | null = null;
let statusTimer = 0;

function status(msg: string, err = false): void {
  statusEl.textContent = msg;
  statusEl.classList.toggle("err", err);
  statusEl.classList.remove("fade");
  clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => statusEl.classList.add("fade"), 3000);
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

function render(doc: Doc): void {
  teardown();
  setDoc(doc);
  main.innerHTML = "";
  tabs.innerHTML = "";
  refreshTitle();
  if (doc.kind === "docx") {
    docx = mountDocx(main, doc.blocks ?? [], markDirty);
    return;
  }
  (doc.sheets ?? []).forEach((s, i) => {
    const b = document.createElement("button");
    b.textContent = s.name || `Sheet${i + 1}`;
    b.onclick = () => switchSheet(i);
    tabs.appendChild(b);
  });
  switchSheet(0);
}

function switchSheet(i: number): void {
  if (sheet) {
    sheet.destroy();
    sheet = null;
  }
  store.sheetIdx = i;
  Array.from(tabs.children).forEach((c, j) => c.classList.toggle("active", j === i));
  sheet = mountSheet(main, i, markDirty);
}

function welcome(): void {
  main.innerHTML = "";
  tabs.innerHTML = "";
  const w = document.createElement("div");
  w.className = "welcome";
  const logo = document.createElement("div");
  logo.className = "logo";
  logo.textContent = "📄";
  const btn = document.createElement("button");
  btn.textContent = "打开文件";
  btn.onclick = openDialog;
  const hint = document.createElement("div");
  hint.textContent = "支持 .xlsx / .csv / .docx，可直接拖拽文件到窗口";
  w.append(logo, btn, hint);
  main.appendChild(w);
  refreshTitle();
}

async function openDialog(): Promise<void> {
  try {
    const r = await api.dialogOpen();
    if ("cancelled" in r) return;
    render(r);
  } catch (e) {
    status(errMsg(e), true);
  }
}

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
    sheets: d.sheets!.map((s, i) => ({
      name: s.name,
      cells: store.sheetData[i]!.map((r) => r.map((v) => ({ v }))),
    })),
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

/* ---- global listeners ---- */

window.addEventListener(
  "keydown",
  (e) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    if (k === "o") {
      e.preventDefault();
      e.stopImmediatePropagation();
      void openDialog();
    } else if (k === "s") {
      e.preventDefault();
      e.stopImmediatePropagation();
      void saveDoc(e.shiftKey);
    } else if (k === "c" || k === "v" || k === "x") {
      clipboardKey(k, e);
    }
  },
  true
);

document.addEventListener("copy", () => {
  if (store.doc?.kind !== "docx") return;
  const sel = document.getSelection()?.toString();
  if (sel) api.setClipboard(sel).catch(() => {});
});

window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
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
