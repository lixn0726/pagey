import type { Block, Seg } from "./api";

export interface DocxHandle {
  collect(): Block[];
  destroy(): void;
}

const HEADING = /^Heading([1-6])$/;

function segEl(s: Seg): Node {
  let n: Node = document.createTextNode(s.t);
  if (s.u) {
    const u = document.createElement("u");
    u.appendChild(n);
    n = u;
  }
  if (s.i) {
    const i = document.createElement("i");
    i.appendChild(n);
    n = i;
  }
  if (s.b) {
    const b = document.createElement("b");
    b.appendChild(n);
    n = b;
  }
  return n;
}

function renderBlock(b: Block): HTMLElement {
  if (b.type === "table") {
    const t = document.createElement("table");
    if (b.orig >= 0) t.dataset.orig = String(b.orig);
    for (const row of b.rows ?? []) {
      const tr = document.createElement("tr");
      for (const c of row) {
        const td = document.createElement("td");
        td.textContent = c;
        tr.appendChild(td);
      }
      t.appendChild(tr);
    }
    return t;
  }
  const hm = b.style ? HEADING.exec(b.style) : null;
  const tag = b.style === "Title" || hm ? `h${b.style === "Title" ? 1 : hm![1]}` : "p";
  const p = document.createElement(tag);
  if (b.orig >= 0) p.dataset.orig = String(b.orig);
  if (b.style === "Title") p.className = "title";
  else if (b.style && !hm) p.dataset.style = b.style;
  if (b.list) {
    p.classList.add("li");
    p.dataset.list = "1";
  }
  if (b.segs?.length) for (const s of b.segs) p.appendChild(segEl(s));
  else p.textContent = b.text ?? "";
  return p;
}

const trimEnd = (s: string): string => s.replace(/\n+$/, "");

export interface DocxHooks {
  onMutate(): void;
  // live non-whitespace char count of the document
  onWords(n: number): void;
}

export function mountDocx(
  container: HTMLElement,
  blocks: Block[],
  hooks: DocxHooks
): DocxHandle {
  const wrap = document.createElement("div");
  wrap.className = "docx-scroll";
  const el = document.createElement("div");
  el.className = "docx";
  el.contentEditable = "true";
  el.spellcheck = false;
  for (const b of blocks) el.appendChild(renderBlock(b));
  wrap.appendChild(el);
  container.appendChild(wrap);

  const words = () => hooks.onWords(el.innerText.replace(/\s/g, "").length);
  const onInput = () => {
    words();
    hooks.onMutate();
  };
  el.addEventListener("input", onInput);
  words();

  function collect(): Block[] {
    const out: Block[] = [];
    for (const child of Array.from(el.children) as HTMLElement[]) {
      const orig = child.dataset.orig !== undefined ? parseInt(child.dataset.orig, 10) : -1;
      if (child.tagName === "TABLE") {
        const rows = Array.from((child as HTMLTableElement).rows).map((tr) =>
          Array.from(tr.cells).map((td) => trimEnd(td.innerText))
        );
        out.push({ orig, type: "table", rows });
        continue;
      }
      const blk: Block = { orig, type: "p", text: trimEnd(child.innerText) };
      const h = /^H([1-6])$/.exec(child.tagName);
      if (h) blk.style = child.classList.contains("title") ? "Title" : `Heading${h[1]}`;
      else if (child.dataset.style) blk.style = child.dataset.style;
      if (child.classList.contains("li") || child.dataset.list) blk.list = true;
      out.push(blk);
    }
    return out;
  }

  return {
    collect,
    destroy() {
      el.removeEventListener("input", onInput);
      wrap.remove();
    },
  };
}
