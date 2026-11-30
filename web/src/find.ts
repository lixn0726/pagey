import { ICONS } from "./ui";

export interface FindTarget {
  /** Highlight all matches for `query` (empty string clears highlights); return total match count. */
  find(query: string, matchCase: boolean): number;
  /** Focus and scroll to the 0-based match at `index`. */
  goto(index: number): void;
  /** Replace the 0-based match at `index` with `replacement`; return updated total match count. */
  replace(index: number, replacement: string): number;
  /** Replace all matches with `replacement`; return number of replacements made. */
  replaceAll(replacement: string): number;
  /** Clear all find highlights. */
  clear(): void;
}

export interface FindController {
  open(withReplace?: boolean): void;
  close(): void;
  isOpen(): boolean;
  refresh(): void;
}

export function createFindBar(
  host: HTMLElement,
  getTarget: () => FindTarget | null,
  onRestoreFocus: () => void
): FindController {
  const bar = document.createElement("div");
  bar.className = "find-bar hidden";
  bar.hidden = true;
  bar.setAttribute("role", "search");
  bar.setAttribute("aria-label", "查找与替换");
  bar.setAttribute("aria-hidden", "true");

  /* ---- Row 1: Find ---- */
  const findRow = document.createElement("div");
  findRow.className = "find-row";

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "find-input";
  searchInput.placeholder = "查找…";
  searchInput.spellcheck = false;
  searchInput.autocomplete = "off";
  searchInput.setAttribute("aria-label", "查找内容");

  const countEl = document.createElement("span");
  countEl.className = "find-count";
  countEl.textContent = "0 / 0";

  const caseBtn = document.createElement("button");
  caseBtn.type = "button";
  caseBtn.className = "find-btn";
  caseBtn.textContent = "Aa";
  caseBtn.title = "区分大小写";
  caseBtn.setAttribute("aria-pressed", "false");

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "find-btn";
  prevBtn.title = "上一个 (Shift+Enter)";
  prevBtn.setAttribute("aria-label", "上一个");
  prevBtn.innerHTML = ICONS.chevronUp;

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "find-btn";
  nextBtn.title = "下一个 (Enter)";
  nextBtn.setAttribute("aria-label", "下一个");
  nextBtn.innerHTML = ICONS.chevronDown;

  const toggleReplaceBtn = document.createElement("button");
  toggleReplaceBtn.type = "button";
  toggleReplaceBtn.className = "find-btn";
  toggleReplaceBtn.title = "切换替换";
  toggleReplaceBtn.setAttribute("aria-label", "替换");
  toggleReplaceBtn.setAttribute("aria-expanded", "false");
  toggleReplaceBtn.innerHTML = ICONS.replace;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "find-btn find-close";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.setAttribute("aria-label", "关闭查找栏");
  closeBtn.innerHTML = ICONS.close;

  findRow.append(
    searchInput,
    countEl,
    caseBtn,
    prevBtn,
    nextBtn,
    toggleReplaceBtn,
    closeBtn
  );

  /* ---- Row 2: Replace ---- */
  const replaceRow = document.createElement("div");
  replaceRow.className = "find-replace-row hidden";
  replaceRow.hidden = true;

  const replaceInput = document.createElement("input");
  replaceInput.type = "text";
  replaceInput.className = "find-input find-replace-input";
  replaceInput.placeholder = "替换为…";
  replaceInput.spellcheck = false;
  replaceInput.autocomplete = "off";
  replaceInput.setAttribute("aria-label", "替换内容");

  const replaceBtn = document.createElement("button");
  replaceBtn.type = "button";
  replaceBtn.className = "find-action";
  replaceBtn.textContent = "替换";

  const replaceAllBtn = document.createElement("button");
  replaceAllBtn.type = "button";
  replaceAllBtn.className = "find-action";
  replaceAllBtn.textContent = "全部替换";

  replaceRow.append(replaceInput, replaceBtn, replaceAllBtn);
  bar.append(findRow, replaceRow);
  host.appendChild(bar);

  /* ---- State ---- */
  let opened = false;
  let showReplace = false;
  let matchCase = false;
  let total = 0;
  let idx = -1;
  let debounceTimer = 0;
  let composing = false;
  let lastTarget: FindTarget | null = null;

  function setReplaceVisible(visible: boolean): void {
    showReplace = visible;
    replaceRow.classList.toggle("hidden", !visible);
    replaceRow.hidden = !visible;
    toggleReplaceBtn.classList.toggle("active", visible);
    toggleReplaceBtn.setAttribute("aria-expanded", String(visible));
  }

  function updateCountUI(): void {
    const query = searchInput.value;
    if (query === "") {
      countEl.textContent = "0 / 0";
      countEl.classList.remove("empty");
    } else if (total === 0) {
      countEl.textContent = "无结果";
      countEl.classList.add("empty");
    } else {
      countEl.textContent = `${idx + 1} / ${total}`;
      countEl.classList.remove("empty");
    }
    const noMatches = total === 0;
    prevBtn.disabled = noMatches;
    nextBtn.disabled = noMatches;
    replaceBtn.disabled = noMatches;
    replaceAllBtn.disabled = noMatches;
  }

  function runSearch(preserveIdx: boolean): void {
    clearTimeout(debounceTimer);
    debounceTimer = 0;

    const target = getTarget();
    if (lastTarget && lastTarget !== target) {
      lastTarget.clear();
    }
    lastTarget = target;

    const query = searchInput.value;
    if (!target || query === "") {
      target?.clear();
      total = 0;
      idx = -1;
      updateCountUI();
      return;
    }

    const prevIdx = idx;
    total = Math.max(0, target.find(query, matchCase));
    if (total === 0) {
      idx = -1;
    } else {
      idx = preserveIdx && prevIdx >= 0 ? Math.min(prevIdx, total - 1) : 0;
      target.goto(idx);
    }
    updateCountUI();
  }

  function scheduleSearch(): void {
    clearTimeout(debounceTimer);
    if (searchInput.value === "") {
      runSearch(false);
      return;
    }
    debounceTimer = window.setTimeout(() => runSearch(false), 140);
  }

  function flushIfPending(): void {
    if (debounceTimer !== 0) {
      runSearch(false);
    } else {
      const target = getTarget();
      if (target !== lastTarget) runSearch(false);
    }
  }

  function step(delta: 1 | -1): void {
    flushIfPending();
    const target = getTarget();
    if (!target || total <= 0) return;
    idx = (idx + delta + total) % total;
    target.goto(idx);
    updateCountUI();
  }

  function doReplaceOne(): void {
    flushIfPending();
    const target = getTarget();
    if (!target || total <= 0 || idx < 0) return;
    total = Math.max(0, target.replace(idx, replaceInput.value));
    if (total === 0) {
      idx = -1;
    } else {
      idx = Math.min(idx, total - 1);
      target.goto(idx);
    }
    updateCountUI();
  }

  function doReplaceAll(): void {
    flushIfPending();
    const target = getTarget();
    if (!target || total <= 0) return;
    const replacement = replaceInput.value;
    target.replaceAll(replacement);
    const query = searchInput.value;
    if (
      query === "" ||
      (matchCase
        ? !replacement.includes(query)
        : !replacement.toLowerCase().includes(query.toLowerCase()))
    ) {
      target.clear();
      total = 0;
      idx = -1;
      updateCountUI();
      return;
    }
    total = Math.max(0, target.find(query, matchCase));
    idx = total > 0 ? 0 : -1;
    if (total > 0) target.goto(idx);
    updateCountUI();
  }

  function open(withReplace = false): void {
    opened = true;
    bar.hidden = false;
    bar.classList.remove("hidden");
    bar.setAttribute("aria-hidden", "false");
    setReplaceVisible(withReplace);
    if (searchInput.value !== "") {
      runSearch(true);
    } else {
      updateCountUI();
    }
    searchInput.focus();
    searchInput.select();
  }

  function close(): void {
    if (!opened) return;
    clearTimeout(debounceTimer);
    debounceTimer = 0;
    composing = false;
    opened = false;
    bar.hidden = true;
    bar.classList.add("hidden");
    bar.setAttribute("aria-hidden", "true");
    const target = getTarget();
    target?.clear();
    if (lastTarget && lastTarget !== target) lastTarget.clear();
    lastTarget = null;
    total = 0;
    idx = -1;
    updateCountUI();
    onRestoreFocus();
  }

  function isOpen(): boolean {
    return opened;
  }

  function refresh(): void {
    if (!opened) return;
    runSearch(true);
  }

  /* ---- Events ---- */
  searchInput.addEventListener("compositionstart", () => {
    composing = true;
  });
  searchInput.addEventListener("compositionend", () => {
    composing = false;
    scheduleSearch();
  });
  searchInput.addEventListener("input", () => {
    if (composing) return;
    scheduleSearch();
  });
  searchInput.addEventListener("keydown", (e) => {
    if (composing || e.isComposing) {
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      step(e.shiftKey ? -1 : 1);
      return;
    }
    e.stopPropagation();
  });

  replaceInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) doReplaceAll();
      else doReplaceOne();
      return;
    }
    e.stopPropagation();
  });

  bar.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });

  caseBtn.onclick = () => {
    matchCase = !matchCase;
    caseBtn.classList.toggle("active", matchCase);
    caseBtn.setAttribute("aria-pressed", String(matchCase));
    scheduleSearch();
  };
  prevBtn.onclick = () => step(-1);
  nextBtn.onclick = () => step(1);
  toggleReplaceBtn.onclick = () => {
    setReplaceVisible(!showReplace);
    if (showReplace) replaceInput.focus();
    else searchInput.focus();
  };
  closeBtn.onclick = close;
  replaceBtn.onclick = doReplaceOne;
  replaceAllBtn.onclick = doReplaceAll;

  updateCountUI();

  return { open, close, isOpen, refresh };
}
