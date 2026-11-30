import type { CellStyle } from "./api";

export const LARGE_SHEET_ROW_THRESHOLD = 1000;
export const SHEET_PAGE_SIZE = 500;

export function maxRowWidth(
  rows: readonly (readonly unknown[] | undefined)[]
): number {
  let max = 1;
  for (let i = 0; i < rows.length; i++) {
    const len = rows[i]?.length ?? 0;
    if (len > max) max = len;
  }
  return max;
}

export function parseSortNumber(raw: unknown): number | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const cleaned = s
    .replace(/,/g, "")
    .replace(/^([+-]?)\s*[¥$€£]\s*/, "$1");
  const isPct = cleaned.endsWith("%");
  const body = isPct ? cleaned.slice(0, -1).trim() : cleaned;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(body)) return null;
  const n = Number(body);
  if (!Number.isFinite(n)) return null;
  const val = isPct ? n / 100 : n;
  return val === 0 ? 0 : val;
}

const SORT_COLLATOR = new Intl.Collator("zh-Hans-CN", { numeric: true });

interface SortKey {
  empty: boolean;
  str: string;
  num: number;
}

export function compareSortValues(
  a: unknown,
  b: unknown,
  desc: boolean
): number {
  const sa = String(a ?? "").trim();
  const sb = String(b ?? "").trim();
  if (sa === "" && sb === "") return 0;
  if (sa === "") return 1;
  if (sb === "") return -1;
  const na = parseSortNumber(sa);
  const nb = parseSortNumber(sb);
  if (na !== null && nb !== null) {
    const diff = desc ? nb - na : na - nb;
    return diff === 0 ? 0 : diff;
  }
  if (na !== null || nb !== null) {
    // Numbers sort before text in ascending order, and text (e.g. header row) sorts before numbers in descending order.
    return desc ? (na === null ? -1 : 1) : na !== null ? -1 : 1;
  }
  const cmp = SORT_COLLATOR.compare(sa, sb);
  return cmp === 0 ? 0 : desc ? -cmp : cmp;
}

export function sortSheetRows(
  data: string[][],
  styles: (CellStyle | undefined)[][],
  col: number,
  desc: boolean
): void {
  const len = data.length;
  if (len <= 1) {
    while (styles.length < len) styles.push([]);
    if (styles.length > len) styles.length = len;
    return;
  }

  const keys = new Array<SortKey>(len);
  const indices = new Array<number>(len);
  for (let i = 0; i < len; i++) {
    indices[i] = i;
    const str = String(data[i]?.[col] ?? "").trim();
    if (str === "") {
      keys[i] = { empty: true, str: "", num: NaN };
    } else {
      const parsed = parseSortNumber(str);
      keys[i] = { empty: false, str, num: parsed ?? NaN };
    }
  }

  indices.sort((ia, ib) => {
    const ka = keys[ia]!;
    const kb = keys[ib]!;
    if (ka.empty && kb.empty) return 0;
    if (ka.empty) return 1;
    if (kb.empty) return -1;
    const aHasNum = !Number.isNaN(ka.num);
    const bHasNum = !Number.isNaN(kb.num);
    if (aHasNum && bHasNum) {
      const diff = desc ? kb.num - ka.num : ka.num - kb.num;
      return diff === 0 ? 0 : diff;
    }
    if (aHasNum || bHasNum) {
      return desc ? (!aHasNum ? -1 : 1) : aHasNum ? -1 : 1;
    }
    const cmp = SORT_COLLATOR.compare(ka.str, kb.str);
    return cmp === 0 ? 0 : desc ? -cmp : cmp;
  });

  const sortedData = new Array<string[]>(len);
  const sortedStyles = new Array<(CellStyle | undefined)[]>(len);
  for (let i = 0; i < len; i++) {
    const src = indices[i] ?? i;
    sortedData[i] = data[src] ?? [];
    sortedStyles[i] = styles[src] ?? [];
  }

  // Assign in-place without spread so 50k+ rows never overflow the call stack.
  for (let i = 0; i < len; i++) {
    data[i] = sortedData[i] ?? [];
    styles[i] = sortedStyles[i] ?? [];
  }
  data.length = len;
  styles.length = len;
}

export interface PagerHandle {
  el: HTMLElement;
  update(state: {
    page: number;
    totalPages: number;
    startRow: number;
    endRow: number;
    totalRows: number;
  }): void;
  destroy(): void;
}

export function createSheetPager(opts: {
  onPage: (page: number) => void;
  onJumpRow: (row1Based: number) => void;
}): PagerHandle {
  const el = document.createElement("div");
  el.className = "sheet-pager";

  const infoEl = document.createElement("span");
  infoEl.className = "pager-info";
  infoEl.textContent = "大表分页 · 第 0-0 / 0 行";

  const ctrlEl = document.createElement("div");
  ctrlEl.className = "pager-ctrl";

  const makeBtn = (cls: string, label: string): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `pager-btn ${cls}`;
    btn.textContent = label;
    return btn;
  };

  const firstBtn = makeBtn("pager-first", "首页");
  const prevBtn = makeBtn("pager-prev", "上一页");
  const nextBtn = makeBtn("pager-next", "下一页");
  const lastBtn = makeBtn("pager-last", "末页");

  const pageWrap = document.createElement("span");
  pageWrap.className = "pager-page-wrap";

  const pageInput = document.createElement("input");
  pageInput.type = "text";
  pageInput.inputMode = "numeric";
  pageInput.className = "pager-page-input";
  pageInput.setAttribute("aria-label", "页码");
  pageInput.value = "1";

  const totalPagesEl = document.createElement("span");
  totalPagesEl.className = "pager-total-pages";
  totalPagesEl.textContent = "1";

  pageWrap.append("第 ", pageInput, " / ", totalPagesEl, " 页");

  const sep = document.createElement("span");
  sep.className = "pager-sep";

  const rowInput = document.createElement("input");
  rowInput.type = "text";
  rowInput.inputMode = "numeric";
  rowInput.className = "pager-row-input";
  rowInput.placeholder = "跳转行";
  rowInput.setAttribute("aria-label", "跳转到行");

  ctrlEl.append(
    firstBtn,
    prevBtn,
    pageWrap,
    nextBtn,
    lastBtn,
    sep,
    rowInput
  );
  el.append(infoEl, ctrlEl);

  let curPage = 0;
  let curTotalPages = 1;

  // Stop mousedown from reaching jspreadsheet-ce's document mouseDownControls,
  // which otherwise blurs/resets grid selection; keep inputs focusable.
  const onMouseDown = (e: MouseEvent): void => {
    e.stopPropagation();
    if (!(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
    }
  };
  el.addEventListener("mousedown", onMouseDown);

  firstBtn.onclick = () => {
    if (curPage > 0) opts.onPage(0);
  };
  prevBtn.onclick = () => {
    if (curPage > 0) opts.onPage(curPage - 1);
  };
  nextBtn.onclick = () => {
    if (curPage < curTotalPages - 1) opts.onPage(curPage + 1);
  };
  lastBtn.onclick = () => {
    if (curPage < curTotalPages - 1) opts.onPage(curTotalPages - 1);
  };

  pageInput.addEventListener("focus", () => {
    pageInput.select();
  });
  pageInput.addEventListener("blur", () => {
    pageInput.value = String(curPage + 1);
  });
  pageInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      const n = parseInt(pageInput.value.trim(), 10);
      if (!Number.isNaN(n) && n >= 1) {
        const clamped = Math.max(0, Math.min(curTotalPages - 1, n - 1));
        opts.onPage(clamped);
      } else {
        pageInput.value = String(curPage + 1);
      }
      pageInput.blur();
    } else if (e.key === "Escape") {
      e.preventDefault();
      pageInput.value = String(curPage + 1);
      pageInput.blur();
    }
  });

  rowInput.addEventListener("focus", () => {
    rowInput.select();
  });
  rowInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      const n = parseInt(rowInput.value.trim(), 10);
      if (!Number.isNaN(n) && n >= 1) {
        opts.onJumpRow(n);
        rowInput.blur();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      rowInput.blur();
    }
  });

  return {
    el,
    update(state) {
      curPage = state.page;
      curTotalPages = Math.max(1, state.totalPages);
      infoEl.textContent = `大表分页 · 第 ${state.startRow}-${state.endRow} / ${state.totalRows} 行`;
      pageInput.value = String(curPage + 1);
      totalPagesEl.textContent = String(curTotalPages);
      firstBtn.disabled = curPage <= 0;
      prevBtn.disabled = curPage <= 0;
      nextBtn.disabled = curPage >= curTotalPages - 1;
      lastBtn.disabled = curPage >= curTotalPages - 1;
    },
    destroy() {
      el.removeEventListener("mousedown", onMouseDown);
      el.remove();
    },
  };
}
