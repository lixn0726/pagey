import type { RecentItem } from "./api";
import { ICONS, closePopovers, openPopover } from "./ui";

export type BadgeKind =
  | "xlsx"
  | "csv"
  | "docx"
  | "md"
  | "yaml"
  | "json"
  | "jsonl"
  | "xml"
  | "sql"
  | "txt";

export function badgeKind(kind: string, name: string): BadgeKind {
  const dotIdx = name.lastIndexOf(".");
  const ext = dotIdx >= 0 ? name.slice(dotIdx + 1).toLowerCase() : "";
  const raw = (kind || ext).toLowerCase();
  if (raw === "csv") return "csv";
  if (raw === "docx") return "docx";
  if (raw === "md" || raw === "markdown") return "md";
  if (raw === "yaml" || raw === "yml") return "yaml";
  if (raw === "json") return "json";
  if (raw === "jsonl" || raw === "ndjson") return "jsonl";
  if (raw === "xml") return "xml";
  if (raw === "sql") return "sql";
  if (raw === "txt") return "txt";
  if (raw === "text") {
    if (ext === "yaml" || ext === "yml") return "yaml";
    if (ext === "json") return "json";
    if (ext === "jsonl" || ext === "ndjson") return "jsonl";
    if (ext === "xml") return "xml";
    if (ext === "sql") return "sql";
    return "txt";
  }
  return "xlsx";
}

export function formatDir(fullPath: string): string {
  const idx = Math.max(fullPath.lastIndexOf("/"), fullPath.lastIndexOf("\\"));
  let dir = idx > 0 ? fullPath.slice(0, idx) : idx === 0 ? "/" : fullPath;
  dir = dir.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
  if (dir.length <= 56) return dir;
  const parts = dir.split("/").filter(Boolean);
  if (parts.length <= 3) return `${dir.slice(0, 26)}…${dir.slice(-26)}`;
  const head = dir.startsWith("~")
    ? "~"
    : dir.startsWith("/")
      ? `/${parts[0] ?? ""}`
      : (parts[0] ?? "");
  const tail = parts.slice(-2).join("/");
  return `${head}/…/${tail}`;
}

export function formatRelativeTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const ms = ts < 1e12 ? ts * 1000 : ts;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

export interface RecentPopoverOpts {
  items: RecentItem[];
  currentPath?: string;
  openPaths?: Set<string>;
  inEditor: boolean;
  autoFocus?: boolean;
  onOpen: (path: string) => void;
  onReveal?: (path: string) => void;
  onRemove: (path: string) => Promise<RecentItem[]>;
  onClear: () => Promise<RecentItem[]>;
  onOpenDialog: () => void;
  onClose?: () => void;
}

const ACTION_BTN_SELECTOR =
  "button.recent-item-reveal, button.recent-item-del, button.recent-pop-clear, button.recent-search-clear, button.recent-empty-btn";

function setHidden(el: HTMLElement, hidden: boolean): void {
  el.classList.toggle("hidden", hidden);
  el.hidden = hidden;
}

export function openRecentPopover(anchor: HTMLElement, opts: RecentPopoverOpts): void {
  let items = [...opts.items];
  let query = "";
  let selectedIdx = 0;
  let busy = false;
  let currentFiltered: RecentItem[] = [];
  let rowEls: HTMLElement[] = [];

  const pop = document.createElement("div");
  pop.className = "popover recent-popover";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "历史打开文件");

  /* ---- Header ---- */
  const headEl = document.createElement("div");
  headEl.className = "recent-pop-head";

  const titleEl = document.createElement("span");
  titleEl.className = "recent-pop-title";
  titleEl.textContent = "历史打开文件";

  const countEl = document.createElement("span");
  countEl.className = "recent-pop-count";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "recent-pop-clear";
  clearBtn.textContent = "清空";

  headEl.append(titleEl, countEl, clearBtn);

  /* ---- Search ---- */
  const searchWrap = document.createElement("div");
  searchWrap.className = "recent-pop-search";

  const searchIcon = document.createElement("span");
  searchIcon.className = "recent-search-icon";
  searchIcon.innerHTML = ICONS.search;

  const searchInput = document.createElement("input");
  searchInput.className = "recent-search-input";
  searchInput.type = "text";
  searchInput.placeholder = "搜索文件名或路径…";
  searchInput.spellcheck = false;
  searchInput.autocomplete = "off";
  searchInput.setAttribute("aria-label", "搜索文件名或路径");

  const searchClearBtn = document.createElement("button");
  searchClearBtn.type = "button";
  searchClearBtn.className = "recent-search-clear";
  searchClearBtn.setAttribute("aria-label", "清除搜索");
  searchClearBtn.innerHTML = ICONS.close;

  searchWrap.append(searchIcon, searchInput, searchClearBtn);

  /* ---- List ---- */
  const listEl = document.createElement("div");
  listEl.className = "recent-pop-list";

  /* ---- Footer ---- */
  const footEl = document.createElement("div");
  footEl.className = "recent-pop-foot";

  const footLeft = document.createElement("span");
  footLeft.textContent = opts.inEditor ? "点击在新标签页打开" : "点击打开文档";

  const footRight = document.createElement("span");
  footRight.textContent = "↑↓ 选择 · Enter 打开";

  footEl.append(footLeft, footRight);

  pop.append(headEl, searchWrap, listEl, footEl);

  const getFiltered = (): RecentItem[] => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) => it.name.toLowerCase().includes(q) || it.path.toLowerCase().includes(q)
    );
  };

  const updateSelected = (nextIdx: number, scroll: boolean): void => {
    if (rowEls.length === 0) {
      selectedIdx = 0;
      return;
    }
    selectedIdx = ((nextIdx % rowEls.length) + rowEls.length) % rowEls.length;
    rowEls.forEach((el, i) => {
      el.classList.toggle("selected", i === selectedIdx);
    });
    if (scroll) {
      rowEls[selectedIdx]?.scrollIntoView({ block: "nearest" });
    }
  };

  const restoreFocusIfLost = (hadFocus: boolean): void => {
    if (!hadFocus || pop.contains(document.activeElement)) return;
    const selectedRow = rowEls[selectedIdx];
    if (items.length >= 4) {
      searchInput.focus();
    } else if (selectedRow) {
      selectedRow.focus();
    } else {
      listEl.querySelector<HTMLElement>(".recent-empty-btn")?.focus();
    }
  };

  const render = (): void => {
    countEl.textContent = items.length > 0 ? String(items.length) : "";
    setHidden(countEl, items.length === 0);
    setHidden(clearBtn, items.length === 0);
    setHidden(searchWrap, items.length < 4);
    setHidden(searchClearBtn, query === "");
    setHidden(footEl, items.length === 0);

    currentFiltered = getFiltered();
    listEl.innerHTML = "";
    rowEls = [];

    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "recent-pop-empty";

      const emptyIcon = document.createElement("span");
      emptyIcon.className = "recent-empty-icon";
      emptyIcon.innerHTML = ICONS.clock;

      const emptyTitle = document.createElement("div");
      emptyTitle.className = "recent-empty-title";
      emptyTitle.textContent = "暂无历史打开文件";

      const emptySub = document.createElement("div");
      emptySub.className = "recent-empty-sub";
      emptySub.textContent = "打开或保存本地文档后将自动记录";

      const emptyBtn = document.createElement("button");
      emptyBtn.type = "button";
      emptyBtn.className = "recent-empty-btn";
      emptyBtn.textContent = "打开本地文件…";
      emptyBtn.onclick = () => {
        closePopovers();
        opts.onOpenDialog();
      };

      empty.append(emptyIcon, emptyTitle, emptySub, emptyBtn);
      listEl.appendChild(empty);
      return;
    }

    if (currentFiltered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "recent-pop-empty";

      const emptyTitle = document.createElement("div");
      emptyTitle.className = "recent-empty-title";
      emptyTitle.textContent = "未找到匹配的历史文件";

      empty.appendChild(emptyTitle);
      listEl.appendChild(empty);
      return;
    }

    currentFiltered.forEach((item, idx) => {
      const kind = badgeKind(item.kind, item.name);
      const isCurrent = Boolean(opts.currentPath && item.path === opts.currentPath);

      const row = document.createElement("div");
      row.className =
        "recent-pop-item" +
        (isCurrent ? " is-current" : "") +
        (idx === selectedIdx ? " selected" : "");
      row.setAttribute("role", "button");
      row.tabIndex = 0;

      const iconEl = document.createElement("span");
      iconEl.className = `recent-item-icon ${kind}`;
      iconEl.innerHTML =
        kind === "md"
          ? ICONS.md
          : kind === "docx"
            ? ICONS.doc
            : kind === "xlsx" || kind === "csv"
              ? ICONS.sheet
              : ICONS.codeFile;

      const info = document.createElement("div");
      info.className = "recent-item-info";

      const nameRow = document.createElement("div");
      nameRow.className = "recent-item-name-row";

      const nameEl = document.createElement("span");
      nameEl.className = "recent-item-name";
      nameEl.textContent = item.name;
      nameRow.appendChild(nameEl);

      if (isCurrent) {
        const curTag = document.createElement("span");
        curTag.className = "recent-current-tag";
        curTag.textContent = "当前";
        nameRow.appendChild(curTag);
      } else if (opts.openPaths?.has(item.path)) {
        const openTag = document.createElement("span");
        openTag.className = "recent-open-tag";
        openTag.textContent = "已打开";
        nameRow.appendChild(openTag);
      }

      const badge = document.createElement("span");
      badge.className = `w-badge ${kind}`;
      badge.textContent = kind.toUpperCase();
      nameRow.appendChild(badge);

      const pathEl = document.createElement("div");
      pathEl.className = "recent-item-path";
      pathEl.textContent = formatDir(item.path);
      pathEl.title = item.path;

      info.append(nameRow, pathEl);

      const timeEl = document.createElement("span");
      timeEl.className = "recent-item-time";
      timeEl.textContent = formatRelativeTime(item.openedAt);

      let revealBtn: HTMLButtonElement | null = null;
      if (opts.onReveal) {
        revealBtn = document.createElement("button");
        revealBtn.type = "button";
        revealBtn.className = "recent-item-reveal";
        revealBtn.title = "打开文件所在位置";
        revealBtn.setAttribute("aria-label", "打开文件所在位置");
        revealBtn.innerHTML = ICONS.reveal;
        revealBtn.onclick = (e) => {
          e.stopPropagation();
          closePopovers();
          opts.onReveal?.(item.path);
        };
        revealBtn.onkeydown = (e) => {
          if (e.key === "Enter" || e.key === " ") e.stopPropagation();
        };
      }

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "recent-item-del";
      delBtn.title = "从历史中移除";
      delBtn.setAttribute("aria-label", "移除");
      delBtn.innerHTML = ICONS.close;
      delBtn.onclick = async (e) => {
        e.stopPropagation();
        if (busy) return;
        busy = true;
        const hadFocus = pop.contains(document.activeElement);
        try {
          items = [...(await opts.onRemove(item.path))];
          if (!pop.isConnected) return;
          if (items.length < 4 && query !== "") {
            query = "";
            searchInput.value = "";
          }
          const nextFiltered = getFiltered();
          selectedIdx =
            nextFiltered.length === 0
              ? 0
              : Math.min(selectedIdx, nextFiltered.length - 1);
          render();
          restoreFocusIfLost(hadFocus);
        } catch {
          /* caller handles errors */
        } finally {
          busy = false;
        }
      };
      delBtn.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") e.stopPropagation();
      };

      row.onmouseenter = () => {
        if (selectedIdx !== idx) updateSelected(idx, false);
      };
      row.onfocus = () => {
        if (selectedIdx !== idx) updateSelected(idx, false);
      };
      row.onclick = () => {
        closePopovers();
        opts.onOpen(item.path);
      };
      row.onkeydown = (e) => {
        if (e.key === " ") {
          if (
            e.target !== row &&
            e.target instanceof Element &&
            e.target.closest("button")
          ) {
            return;
          }
          e.preventDefault();
          closePopovers();
          opts.onOpen(item.path);
        }
      };

      if (revealBtn) {
        row.append(iconEl, info, timeEl, revealBtn, delBtn);
      } else {
        row.append(iconEl, info, timeEl, delBtn);
      }
      listEl.appendChild(row);
      rowEls.push(row);
    });
  };

  searchInput.oninput = () => {
    query = searchInput.value;
    selectedIdx = 0;
    render();
  };

  searchClearBtn.onclick = () => {
    query = "";
    searchInput.value = "";
    selectedIdx = 0;
    render();
    searchInput.focus();
  };

  clearBtn.onclick = async () => {
    if (busy) return;
    busy = true;
    const hadFocus = pop.contains(document.activeElement);
    try {
      items = [...(await opts.onClear())];
      if (!pop.isConnected) return;
      query = "";
      searchInput.value = "";
      selectedIdx = 0;
      render();
      restoreFocusIfLost(hadFocus);
    } catch {
      /* caller handles errors */
    } finally {
      busy = false;
    }
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.isComposing || e.keyCode === 229) return;

    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (currentFiltered.length === 0) return;
      e.preventDefault();
      updateSelected(selectedIdx + (e.key === "ArrowDown" ? 1 : -1), true);
      return;
    }

    if (e.key === "Enter") {
      const active = document.activeElement;
      if (active instanceof Element && active.closest(ACTION_BTN_SELECTOR)) return;
      const target = currentFiltered[selectedIdx];
      if (!target) return;
      e.preventDefault();
      closePopovers();
      opts.onOpen(target.path);
    }
  };

  render();
  openPopover(anchor, pop, { gap: 6, tag: "recent", onKey, onClose: opts.onClose });

  if (items.length >= 4) {
    searchInput.focus();
  } else if (opts.autoFocus) {
    const target =
      listEl.querySelector<HTMLElement>(".recent-pop-item") ??
      listEl.querySelector<HTMLElement>(".recent-empty-btn");
    target?.focus();
  }
}
