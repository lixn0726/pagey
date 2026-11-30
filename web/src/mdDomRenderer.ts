import { COMMON_CODE_LANGS } from "./codeHighlight";
import {
  sanitizeMdUrl,
  type MdAlign,
  type MdBlock,
  type MdInline,
} from "./mdCodec";
import { isMermaidLang } from "./mdMermaid";
import { classifyTableColumns } from "./mdTableLayout";

export function clampLevel(lvl: number): number {
  if (!Number.isFinite(lvl)) return 0;
  return Math.max(0, Math.min(4, Math.floor(lvl)));
}

export function stripZwsp(s: string): string {
  return s.indexOf("\u200B") === -1 ? s : s.replace(/\u200B/g, "");
}

export function isHttpOrMailtoUrl(url: string): boolean {
  return /^(?:https?:|mailto:)/i.test(url.trim());
}

export function isCodeBlock(el: Element | null): boolean {
  return !!el && el.classList.contains("md-code-block");
}

export function isHrBlock(el: Element | null): boolean {
  return !!el && (el.classList.contains("md-hr") || el.tagName === "HR");
}

export function isNonTextBlock(el: Element | null): boolean {
  return !!el && (isCodeBlock(el) || isHrBlock(el) || el.tagName === "TABLE");
}

export function isPlainParagraph(el: Element | null): boolean {
  return (
    !!el &&
    el.tagName === "P" &&
    !el.classList.contains("md-quote") &&
    !el.classList.contains("md-li") &&
    !el.classList.contains("md-hr")
  );
}

export function isListItem(el: Element | null): boolean {
  return !!el && el.tagName === "P" && el.classList.contains("md-li");
}

export function listKindOfBlock(el: Element | null): "none" | "ul" | "ol" | "task" {
  if (!el || !isListItem(el)) return "none";
  if (el.classList.contains("md-task")) return "task";
  if (el.classList.contains("md-ol")) return "ol";
  if (el.classList.contains("md-ul")) return "ul";
  return "none";
}

export function hasNonEmptyCodeContent(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) {
    const val = node.nodeValue ?? "";
    for (let i = 0; i < val.length; i++) {
      if (val.charCodeAt(i) !== 0x200b) return true;
    }
    return false;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as HTMLElement;
  if (el.tagName === "BR") return el.dataset.mdTrailing !== "1";
  let child = el.firstChild;
  while (child) {
    if (hasNonEmptyCodeContent(child)) return true;
    child = child.nextSibling;
  }
  return false;
}

export function isCodeBodyEmpty(codeBody: Element): boolean {
  let child = codeBody.firstChild;
  while (child) {
    if (hasNonEmptyCodeContent(child)) return false;
    child = child.nextSibling;
  }
  return true;
}

export function collectCodeBody(codeBody: Element): string {
  let out = "";
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += stripZwsp(node.nodeValue ?? "");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.tagName === "BR") {
      if (el.dataset.mdTrailing !== "1") out += "\n";
      return;
    }
    if ((el.tagName === "DIV" || el.tagName === "P") && out !== "" && !out.endsWith("\n")) {
      out += "\n";
    }
    for (const ch of Array.from(el.childNodes)) {
      walk(ch);
    }
  };
  for (const ch of Array.from(codeBody.childNodes)) {
    walk(ch);
  }
  return out;
}

export function extractInlinePlainText(root: Node): string {
  let out = "";
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += stripZwsp(node.nodeValue ?? "");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.tagName === "BR") {
      if (el.dataset.mdTrailing !== "1") out += " ";
      return;
    }
    if (el.tagName === "IMG") {
      out += el.getAttribute("alt") ?? "";
      return;
    }
    for (const ch of Array.from(el.childNodes)) {
      walk(ch);
    }
  };
  walk(root);
  return out;
}

export function codeBodyEndsWithNewline(codeBody: Element): boolean {
  let node = codeBody.lastChild;
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const val = node.nodeValue ?? "";
      for (let i = val.length - 1; i >= 0; i--) {
        const c = val.charCodeAt(i);
        if (c === 0x200b) continue;
        return c === 10;
      }
      node = node.previousSibling;
      continue;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (el.tagName === "BR") {
        if (el.dataset.mdTrailing === "1") {
          node = node.previousSibling;
          continue;
        }
        return true;
      }
      return collectCodeBody(codeBody).endsWith("\n");
    }
    node = node.previousSibling;
  }
  return false;
}

export function syncCodeTrailingSentinel(codeBody: HTMLElement): void {
  const endsWithNl = codeBodyEndsWithNewline(codeBody);
  const brs = codeBody.getElementsByTagName("br");
  const last = codeBody.lastChild;
  if (endsWithNl) {
    if (last instanceof HTMLBRElement && last.dataset.mdTrailing === "1") {
      if (brs.length <= 1) return;
      for (let i = brs.length - 1; i >= 0; i--) {
        const br = brs[i];
        if (br && br !== last && br.dataset.mdTrailing === "1") br.remove();
      }
      return;
    }
    for (let i = brs.length - 1; i >= 0; i--) {
      const br = brs[i];
      if (br && br.dataset.mdTrailing === "1") br.remove();
    }
    const br = document.createElement("br");
    br.dataset.mdTrailing = "1";
    codeBody.appendChild(br);
  } else {
    if (brs.length === 0) return;
    for (let i = brs.length - 1; i >= 0; i--) {
      const br = brs[i];
      if (br && br.dataset.mdTrailing === "1") br.remove();
    }
  }
}

export function ensureCodeLangDatalist(): void {
  if (typeof document === "undefined" || document.getElementById("md-code-langs") || !document.body) {
    return;
  }
  const list = document.createElement("datalist");
  list.id = "md-code-langs";
  for (const lang of COMMON_CODE_LANGS) {
    const opt = document.createElement("option");
    opt.value = lang;
    list.appendChild(opt);
  }
  document.body.appendChild(list);
}

export function createLinkElement(text: string, href: string, title?: string): HTMLAnchorElement {
  const a = document.createElement("a");
  const safeHref = sanitizeMdUrl(href);
  if (safeHref !== "") a.href = safeHref;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  if (title !== undefined) a.title = title;
  a.textContent = text;
  return a;
}

export function renderInlineNode(
  node: MdInline,
  resolveImg?: (raw: string) => string
): Node | null {
  switch (node.type) {
    case "text":
      return document.createTextNode(node.text);
    case "bold": {
      const el = document.createElement("strong");
      appendInlines(el, node.children, resolveImg);
      return el;
    }
    case "italic": {
      const el = document.createElement("em");
      appendInlines(el, node.children, resolveImg);
      return el;
    }
    case "strike": {
      const el = document.createElement("del");
      appendInlines(el, node.children, resolveImg);
      return el;
    }
    case "code": {
      const el = document.createElement("code");
      el.textContent = node.code;
      return el;
    }
    case "link": {
      const a = document.createElement("a");
      const safeHref = sanitizeMdUrl(node.href);
      if (safeHref !== "") a.href = safeHref;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      if (node.title !== undefined) a.title = node.title;
      appendInlines(a, node.children, resolveImg);
      return a;
    }
    case "image": {
      const img = document.createElement("img");
      img.className = "md-img";
      img.alt = node.alt;
      img.loading = "lazy";
      img.decoding = "async";
      const safeSrc = sanitizeMdUrl(node.src);
      if (safeSrc !== "") {
        img.dataset.mdSrc = safeSrc;
        img.src = resolveImg ? resolveImg(safeSrc) : safeSrc;
      }
      if (node.title !== undefined) img.title = node.title;
      img.addEventListener("error", () => img.classList.add("md-img-broken"));
      img.addEventListener("load", () => img.classList.remove("md-img-broken"));
      return img;
    }
    case "br":
      return document.createElement("br");
  }
}

export function appendInlines(
  parent: HTMLElement,
  inlines: MdInline[],
  resolveImg?: (raw: string) => string
): void {
  for (const inline of inlines) {
    const dom = renderInlineNode(inline, resolveImg);
    if (dom) parent.appendChild(dom);
  }
}

export function createCodeBlockElement(
  lang: string,
  code: string,
  opts?: { readOnly?: boolean }
): HTMLDivElement {
  const readOnly = Boolean(opts?.readOnly);
  if (!readOnly) ensureCodeLangDatalist();

  const block = document.createElement("div");
  block.className = "md-code-block";
  if (isMermaidLang(lang)) {
    block.classList.add("md-mermaid-block");
    if (code.trim() === "") {
      block.classList.add("md-mermaid-show-source");
    }
  }
  block.contentEditable = "false";
  block.dataset.lang = lang;

  const head = document.createElement("div");
  head.className = "md-code-head";

  const langInput = document.createElement("input");
  langInput.className = "md-code-lang";
  langInput.placeholder = "plain text";
  langInput.spellcheck = false;
  langInput.autocomplete = "off";
  if (readOnly) {
    langInput.readOnly = true;
    langInput.tabIndex = -1;
  } else {
    langInput.setAttribute("list", "md-code-langs");
  }
  langInput.setAttribute("aria-label", "代码语言");
  langInput.value = lang;

  const actions = document.createElement("div");
  actions.className = "md-code-actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "md-code-copy";
  copyBtn.textContent = "复制";

  actions.appendChild(copyBtn);
  head.appendChild(langInput);
  head.appendChild(actions);

  const pre = document.createElement("pre");
  pre.className = "md-code-pre";

  const codeBody = document.createElement("code");
  codeBody.className = "md-code-body";
  if (readOnly) {
    codeBody.contentEditable = "false";
  } else {
    codeBody.contentEditable = "plaintext-only";
    if (!codeBody.isContentEditable) {
      codeBody.contentEditable = "true";
    }
    codeBody.dataset.placeholder = "输入代码… (⌘↵ 退出代码块)";
  }
  codeBody.spellcheck = false;
  if (code !== "") {
    codeBody.textContent = code;
    if (!readOnly) syncCodeTrailingSentinel(codeBody);
  }

  pre.appendChild(codeBody);
  block.appendChild(head);
  block.appendChild(pre);
  return block;
}

export function createHrElement(): HTMLDivElement {
  const div = document.createElement("div");
  div.className = "md-hr";
  div.contentEditable = "false";
  div.appendChild(document.createElement("hr"));
  return div;
}

export function applyCellAlign(cell: HTMLElement, align: MdAlign | undefined): void {
  if (align === "left" || align === "center" || align === "right") {
    cell.dataset.align = align;
  } else {
    delete cell.dataset.align;
  }
}

export function createTableElement(
  aligns: MdAlign[],
  headers: MdInline[][],
  rows: MdInline[][][],
  resolveImg?: (raw: string) => string
): HTMLTableElement {
  const table = document.createElement("table");
  const colCount = Math.max(1, headers.length);
  const colKinds = classifyTableColumns(headers, rows);

  const thead = document.createElement("thead");
  const hTr = document.createElement("tr");
  for (let c = 0; c < colCount; c++) {
    const th = document.createElement("th");
    applyCellAlign(th, aligns[c]);
    const kind = colKinds[c];
    if (kind && kind !== "empty") th.dataset.col = kind;
    appendInlines(th, headers[c] ?? [], resolveImg);
    hTr.appendChild(th);
  }
  thead.appendChild(hTr);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    for (let c = 0; c < colCount; c++) {
      const td = document.createElement("td");
      applyCellAlign(td, aligns[c]);
      const kind = colKinds[c];
      if (kind && kind !== "empty") td.dataset.col = kind;
      appendInlines(td, row[c] ?? [], resolveImg);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

export function createEmptyTableElement(rows: number, cols: number): HTMLTableElement {
  const rCount = Math.max(2, Math.floor(rows));
  const cCount = Math.max(1, Math.floor(cols));
  const aligns: MdAlign[] = Array.from({ length: cCount }, () => null);
  const headers: MdInline[][] = Array.from({ length: cCount }, () => []);
  const bodyRows: MdInline[][][] = Array.from({ length: rCount - 1 }, () =>
    Array.from({ length: cCount }, () => [])
  );
  return createTableElement(aligns, headers, bodyRows);
}

export function renderBlock(
  block: MdBlock,
  resolveImg?: (raw: string) => string,
  opts?: { readOnly?: boolean; olNum?: number }
): HTMLElement {
  switch (block.type) {
    case "heading": {
      const h = document.createElement(`h${block.level}`);
      appendInlines(h, block.inlines, resolveImg);
      return h;
    }
    case "paragraph": {
      const p = document.createElement("p");
      appendInlines(p, block.inlines, resolveImg);
      return p;
    }
    case "quote": {
      const p = document.createElement("p");
      p.className = "md-quote";
      appendInlines(p, block.inlines, resolveImg);
      return p;
    }
    case "list_item": {
      const p = document.createElement("p");
      p.className = `md-li md-${block.listKind}`;
      p.dataset.level = String(clampLevel(block.level));
      if (block.listKind === "task") {
        p.dataset.checked = block.checked ? "1" : "0";
      } else if (block.listKind === "ol" && opts?.olNum !== undefined) {
        p.dataset.num = String(opts.olNum);
      }
      appendInlines(p, block.inlines, resolveImg);
      return p;
    }
    case "code":
      return createCodeBlockElement(block.lang, block.code, opts);
    case "hr":
      return createHrElement();
    case "table":
      return createTableElement(block.aligns, block.headers, block.rows, resolveImg);
  }
}

export function renumberOrderedLists(paper: HTMLElement): void {
  const counters = [0, 0, 0, 0, 0];
  let child = paper.firstElementChild;
  while (child) {
    if (child instanceof HTMLElement) {
      if (!isListItem(child)) {
        counters.fill(0);
      } else {
        const level = clampLevel(parseInt(child.dataset.level ?? "0", 10));
        if (child.classList.contains("md-ol")) {
          for (let l = level + 1; l <= 4; l++) counters[l] = 0;
          const next = (counters[level] ?? 0) + 1;
          counters[level] = next;
          const nextStr = String(next);
          if (child.dataset.num !== nextStr) child.dataset.num = nextStr;
        } else {
          for (let l = level; l <= 4; l++) counters[l] = 0;
          if ("num" in child.dataset) delete child.dataset.num;
        }
      }
    }
    child = child.nextElementSibling;
  }
}
