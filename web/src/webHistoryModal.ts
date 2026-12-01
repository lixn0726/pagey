import {
  setClipboard,
  type WebHistoryEntry,
  type WebHistoryRetentionDays,
  type WebHistorySnapshot,
} from "./api";
import { ICONS, mountModal, toast } from "./ui";
import { WEB_PROVIDERS, formatWebUrlHost } from "./webDocs";
import {
  filterWebHistory,
  formatHistoryClockTime,
  groupWebHistoryByDay,
} from "./webHistory";

export interface OpenWebHistoryModalOpts {
  snapshot: WebHistorySnapshot;
  bookmarkedUrls?: ReadonlySet<string>;
  onOpenUrl: (url: string, opts?: { inSplit?: boolean; title?: string }) => void;
  onBookmark: (entry: WebHistoryEntry) => void;
  onCopyUrl?: (url: string) => void;
  onDeleteEntry: (
    entry: WebHistoryEntry
  ) => Promise<WebHistorySnapshot | void> | WebHistorySnapshot | void;
  onClearDay: (
    day: string
  ) => Promise<WebHistorySnapshot | void> | WebHistorySnapshot | void;
  onClearAll: () => Promise<WebHistorySnapshot | void> | WebHistorySnapshot | void;
  onChangeRetention: (
    days: WebHistoryRetentionDays
  ) => Promise<WebHistorySnapshot | void> | WebHistorySnapshot | void;
  onClose?: () => void;
}

const BATCH_SIZE = 80;
const SEARCH_DEBOUNCE_MS = 120;
const CLEAR_CONFIRM_MS = 3000;

function setHidden(el: HTMLElement, hidden: boolean): void {
  el.classList.toggle("hidden", hidden);
  el.hidden = hidden;
}

function formatEntryDisplayUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = formatWebUrlHost(rawUrl);
    const tail =
      parsed.pathname === "/" && !parsed.search
        ? ""
        : `${parsed.pathname}${parsed.search}`;
    return host ? `${host}${tail}` : rawUrl;
  } catch {
    return rawUrl;
  }
}

async function copyEntryUrl(
  url: string,
  onCopyUrl?: (url: string) => void
): Promise<void> {
  if (onCopyUrl) {
    onCopyUrl(url);
    return;
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      await setClipboard(url);
    }
    toast("已复制链接", "success");
  } catch (err) {
    toast(err instanceof Error ? err.message : "复制链接失败", "error");
  }
}

function makeActionButton(opts: {
  icon: string;
  label: string;
  className?: string;
  onClick: () => void;
}): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = opts.className ? `wh-action-btn ${opts.className}` : "wh-action-btn";
  btn.title = opts.label;
  btn.setAttribute("aria-label", opts.label);
  btn.innerHTML = opts.icon;
  btn.onclick = (e) => {
    e.stopPropagation();
    opts.onClick();
  };
  btn.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.stopPropagation();
    }
  };
  return btn;
}

export function openWebHistoryModal(opts: OpenWebHistoryModalOpts): void {
  let snapshot: WebHistorySnapshot = {
    retentionDays: opts.snapshot.retentionDays === 3 ? 3 : 7,
    entries: [...opts.snapshot.entries],
  };
  const bookmarkedSet = opts.bookmarkedUrls ?? new Set<string>();

  let query = "";
  let visibleLimit = BATCH_SIZE;
  let lastFilteredCount = 0;
  let busy = false;
  let closed = false;
  let confirmingClearAll = false;
  let searchTimer = 0;
  let clearConfirmTimer = 0;

  const card = document.createElement("div");
  card.className = "modal-card web-history-modal";

  /* ---- Header ---- */
  const head = document.createElement("div");
  head.className = "modal-head wh-head";

  const headLeft = document.createElement("div");
  headLeft.className = "wh-head-left";

  const titleEl = document.createElement("h3");
  titleEl.className = "modal-title";
  titleEl.textContent = "网页浏览历史";

  const countEl = document.createElement("span");
  countEl.className = "wh-count";

  headLeft.append(titleEl, countEl);

  const headRight = document.createElement("div");
  headRight.className = "wh-head-right";

  const retentionSeg = document.createElement("div");
  retentionSeg.className = "wh-retention-seg";
  retentionSeg.setAttribute("role", "group");
  retentionSeg.setAttribute("aria-label", "历史保留时长");

  const retentionBtns = new Map<WebHistoryRetentionDays, HTMLButtonElement>();
  for (const days of [3, 7] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wh-retention-btn";
    btn.textContent = `${days} 天`;
    btn.onclick = () => {
      void handleChangeRetention(days);
    };
    retentionBtns.set(days, btn);
    retentionSeg.appendChild(btn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "modal-close";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.innerHTML = ICONS.close;

  headRight.append(retentionSeg, closeBtn);
  head.append(headLeft, headRight);

  /* ---- Toolbar ---- */
  const toolbar = document.createElement("div");
  toolbar.className = "wh-toolbar";

  const searchWrap = document.createElement("div");
  searchWrap.className = "wh-search-wrap";

  const searchIcon = document.createElement("span");
  searchIcon.className = "wh-search-icon";
  searchIcon.innerHTML = ICONS.search;

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "wh-search-input";
  searchInput.placeholder = "搜索标题、域名、平台或链接…";
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;
  searchInput.setAttribute("aria-label", "搜索网页浏览历史");

  const searchClearBtn = document.createElement("button");
  searchClearBtn.type = "button";
  searchClearBtn.className = "wh-search-clear";
  searchClearBtn.setAttribute("aria-label", "清除搜索");
  searchClearBtn.innerHTML = ICONS.close;

  searchWrap.append(searchIcon, searchInput, searchClearBtn);

  const clearAllBtn = document.createElement("button");
  clearAllBtn.type = "button";
  clearAllBtn.className = "wh-clear-all-btn";
  clearAllBtn.textContent = "清空全部";

  toolbar.append(searchWrap, clearAllBtn);

  /* ---- List ---- */
  const listEl = document.createElement("div");
  listEl.className = "wh-list";

  /* ---- Footer ---- */
  const footerEl = document.createElement("div");
  footerEl.className = "wh-footer";

  const footerLeft = document.createElement("span");
  footerLeft.className = "wh-footer-retention";
  const footerRight = document.createElement("span");
  footerRight.className = "wh-footer-hint";
  footerRight.textContent = "点击打开 · ⌘点击分屏";

  footerEl.append(footerLeft, footerRight);

  card.append(head, toolbar, listEl, footerEl);

  const resetClearAllConfirm = (): void => {
    window.clearTimeout(clearConfirmTimer);
    clearConfirmTimer = 0;
    confirmingClearAll = false;
    syncClearAllBtn();
  };

  const syncClearAllBtn = (): void => {
    clearAllBtn.disabled = busy || snapshot.entries.length === 0;
    clearAllBtn.classList.toggle("is-confirming", confirmingClearAll);
    clearAllBtn.textContent = confirmingClearAll ? "确认清空？" : "清空全部";
  };

  const syncHeaderAndFooter = (filteredCount: number): void => {
    const total = snapshot.entries.length;
    countEl.textContent =
      query.trim() && filteredCount !== total
        ? `${filteredCount} / ${total} 条`
        : `${total} 条`;

    for (const [days, btn] of retentionBtns) {
      const active = snapshot.retentionDays === days;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.disabled = busy;
    }

    setHidden(searchClearBtn, searchInput.value === "");
    syncClearAllBtn();
    footerLeft.textContent = `全量网页按天留存（当前 ${snapshot.retentionDays} 天 · 已保存设置）`;
  };

  const buildHistoryRow = (entry: WebHistoryEntry): HTMLElement => {
    const row = document.createElement("div");
    row.className = "wh-row";
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.title = entry.url;

    const timeEl = document.createElement("span");
    timeEl.className = "wh-time";
    timeEl.textContent = formatHistoryClockTime(entry.visitedAt);

    const provMeta = WEB_PROVIDERS[entry.provider] ?? WEB_PROVIDERS.web;
    const badgeEl = document.createElement("span");
    badgeEl.className = `web-provider-badge ${provMeta.badgeClass}`;
    badgeEl.textContent = provMeta.shortLabel;

    const mainEl = document.createElement("div");
    mainEl.className = "wh-main";

    const titleRow = document.createElement("div");
    titleRow.className = "wh-title-row";

    const rowTitle = document.createElement("span");
    rowTitle.className = "wh-title";
    rowTitle.textContent =
      entry.title.trim() || formatWebUrlHost(entry.url) || entry.url;
    titleRow.appendChild(rowTitle);

    const isBookmarked = bookmarkedSet.has(entry.canonicalUrl);
    if (isBookmarked) {
      const savedTag = document.createElement("span");
      savedTag.className = "wh-saved-tag";
      savedTag.textContent = "已收藏";
      titleRow.appendChild(savedTag);
    }

    if (entry.visitCount > 1) {
      const visitBadge = document.createElement("span");
      visitBadge.className = "wh-visit-badge";
      visitBadge.textContent = `${entry.visitCount} 次`;
      titleRow.appendChild(visitBadge);
    }

    const urlEl = document.createElement("div");
    urlEl.className = "wh-url";
    urlEl.textContent = formatEntryDisplayUrl(entry.url);

    mainEl.append(titleRow, urlEl);

    const actionsEl = document.createElement("div");
    actionsEl.className = "wh-actions";

    const bookmarkBtn = makeActionButton({
      icon: isBookmarked ? ICONS.starFilled : ICONS.star,
      label: isBookmarked ? "已在收藏库中（点击归类或编辑）" : "收藏并归类",
      className: isBookmarked ? "is-bookmarked" : undefined,
      onClick: () => {
        modal.close();
        opts.onBookmark(entry);
      },
    });

    const copyBtn = makeActionButton({
      icon: ICONS.copy,
      label: "复制链接",
      onClick: () => {
        void copyEntryUrl(entry.url, opts.onCopyUrl);
      },
    });

    const deleteBtn = makeActionButton({
      icon: ICONS.close,
      label: "删除此条记录",
      className: "is-danger",
      onClick: () => {
        void handleDeleteEntry(entry);
      },
    });

    actionsEl.append(bookmarkBtn, copyBtn, deleteBtn);
    row.append(timeEl, badgeEl, mainEl, actionsEl);

    const openEntry = (inSplit: boolean): void => {
      modal.close();
      opts.onOpenUrl(entry.url, { inSplit, title: entry.title });
    };

    row.onclick = (e) => {
      openEntry(e.metaKey || e.altKey);
    };

    row.onkeydown = (e) => {
      if (e.key === "Enter" && e.target === row) {
        e.preventDefault();
        openEntry(e.metaKey || e.altKey);
      }
    };

    return row;
  };

  const renderEmptyState = (): HTMLElement => {
    const empty = document.createElement("div");
    empty.className = "wh-empty";

    const hasEntries = snapshot.entries.length > 0;
    const icon = document.createElement("span");
    icon.className = "wh-empty-icon";
    icon.innerHTML = hasEntries ? ICONS.search : ICONS.clock;

    const msg = document.createElement("div");
    msg.className = "wh-empty-msg";
    msg.textContent = hasEntries ? "没有匹配的浏览记录" : "暂无网页浏览历史";

    empty.append(icon, msg);

    if (!hasEntries) {
      const sub = document.createElement("div");
      sub.className = "wh-empty-sub";
      sub.textContent = "从网页中点开的其他链接会按天全量记录在这里";
      empty.appendChild(sub);
    }

    return empty;
  };

  const renderList = (): void => {
    if (closed) return;
    const filtered = filterWebHistory(snapshot.entries, query);
    lastFilteredCount = filtered.length;
    syncHeaderAndFooter(filtered.length);

    listEl.innerHTML = "";
    if (filtered.length === 0) {
      listEl.appendChild(renderEmptyState());
      return;
    }

    const groups = groupWebHistoryByDay(filtered);
    let renderedCount = 0;

    for (const group of groups) {
      if (renderedCount >= visibleLimit) break;
      const remaining = visibleLimit - renderedCount;
      const slice = group.entries.slice(0, remaining);
      if (slice.length === 0) continue;

      const groupEl = document.createElement("section");
      groupEl.className = "wh-day-group";

      const dayHead = document.createElement("div");
      dayHead.className = "wh-day-head";

      const dayTitle = document.createElement("span");
      dayTitle.className = "wh-day-title";
      dayTitle.textContent = group.label;

      const dayRight = document.createElement("div");
      dayRight.className = "wh-day-right";

      const dayMeta = document.createElement("span");
      dayMeta.className = "wh-day-meta";
      dayMeta.textContent = `${group.entries.length} 条`;

      const dayClearBtn = document.createElement("button");
      dayClearBtn.type = "button";
      dayClearBtn.className = "wh-day-clear";
      dayClearBtn.textContent = "清空当天";
      dayClearBtn.disabled = busy;
      dayClearBtn.onclick = (e) => {
        e.stopPropagation();
        void handleClearDay(group.day);
      };

      dayRight.append(dayMeta, dayClearBtn);
      dayHead.append(dayTitle, dayRight);
      groupEl.appendChild(dayHead);

      for (const entry of slice) {
        groupEl.appendChild(buildHistoryRow(entry));
      }
      renderedCount += slice.length;
      listEl.appendChild(groupEl);
    }

    if (filtered.length > renderedCount) {
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "wh-load-more";
      moreBtn.textContent = `加载更多（剩余 ${filtered.length - renderedCount} 条）`;
      moreBtn.onclick = () => {
        const prevTop = listEl.scrollTop;
        visibleLimit += BATCH_SIZE;
        renderList();
        listEl.scrollTop = prevTop;
      };
      listEl.appendChild(moreBtn);
    }
  };

  const applyMutation = async (
    run: () => Promise<WebHistorySnapshot | void> | WebHistorySnapshot | void,
    fallbackApply: () => void
  ): Promise<void> => {
    if (busy || closed) return;
    busy = true;
    syncClearAllBtn();
    try {
      const next = await run();
      if (closed) return;
      if (next) {
        snapshot = {
          retentionDays: next.retentionDays === 3 ? 3 : 7,
          entries: [...next.entries],
        };
      } else {
        fallbackApply();
      }
    } catch (err) {
      if (!closed) {
        toast(err instanceof Error ? err.message : String(err), "error");
      }
    } finally {
      busy = false;
      if (!closed) renderList();
    }
  };

  const handleDeleteEntry = async (entry: WebHistoryEntry): Promise<void> => {
    await applyMutation(
      () => opts.onDeleteEntry(entry),
      () => {
        snapshot = {
          ...snapshot,
          entries: snapshot.entries.filter((item) => item.id !== entry.id),
        };
      }
    );
  };

  const handleClearDay = async (day: string): Promise<void> => {
    await applyMutation(
      () => opts.onClearDay(day),
      () => {
        snapshot = {
          ...snapshot,
          entries: snapshot.entries.filter((item) => item.day !== day),
        };
      }
    );
  };

  const handleClearAll = async (): Promise<void> => {
    if (busy || snapshot.entries.length === 0) return;
    if (!confirmingClearAll) {
      confirmingClearAll = true;
      syncClearAllBtn();
      window.clearTimeout(clearConfirmTimer);
      clearConfirmTimer = window.setTimeout(() => {
        confirmingClearAll = false;
        if (!closed) syncClearAllBtn();
      }, CLEAR_CONFIRM_MS);
      return;
    }
    resetClearAllConfirm();
    await applyMutation(
      () => opts.onClearAll(),
      () => {
        snapshot = { ...snapshot, entries: [] };
      }
    );
  };

  const handleChangeRetention = async (
    days: WebHistoryRetentionDays
  ): Promise<void> => {
    await applyMutation(
      () => opts.onChangeRetention(days),
      () => {
        snapshot = { ...snapshot, retentionDays: days };
      }
    );
  };

  searchInput.oninput = () => {
    setHidden(searchClearBtn, searchInput.value === "");
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = 0;
      query = searchInput.value;
      visibleLimit = BATCH_SIZE;
      listEl.scrollTop = 0;
      renderList();
    }, SEARCH_DEBOUNCE_MS);
  };

  searchClearBtn.onclick = () => {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    searchInput.value = "";
    query = "";
    visibleLimit = BATCH_SIZE;
    listEl.scrollTop = 0;
    renderList();
    searchInput.focus();
  };

  clearAllBtn.onclick = () => {
    void handleClearAll();
  };

  clearAllBtn.onblur = () => {
    if (confirmingClearAll) resetClearAllConfirm();
  };

  listEl.onscroll = () => {
    if (
      lastFilteredCount > visibleLimit &&
      listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 160
    ) {
      const prevTop = listEl.scrollTop;
      visibleLimit += BATCH_SIZE;
      renderList();
      listEl.scrollTop = prevTop;
    }
  };

  const modal = mountModal(card, {
    ariaLabel: "网页浏览历史",
    onClose: () => {
      closed = true;
      window.clearTimeout(searchTimer);
      window.clearTimeout(clearConfirmTimer);
      opts.onClose?.();
    },
  });

  closeBtn.onclick = modal.close;

  renderList();
  searchInput.focus();
}
