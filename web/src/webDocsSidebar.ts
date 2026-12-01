import type {
  WebDocGroup,
  WebDocItem,
  WebDocsLibrary,
  WebGroupColor,
  WebProvider,
} from "./api";
import { formatRelativeTime } from "./recent";
import { ICONS, attachHoverMarquee, mountModal, openMenu, type MenuItem } from "./ui";
import {
  WEB_GROUP_COLORS,
  WEB_PROVIDERS,
  collectWebDocTags,
  displayWebDocTitle,
  filterWebDocs,
  formatWebUrlHost,
  normalizeInputWebUrl,
  parseTagsInput,
} from "./webDocs";

export interface WebDocsSidebarOpts {
  containerEl: HTMLElement;
  onOpenUrl: (
    url: string,
    opts?: { inSplit?: boolean; title?: string; item?: WebDocItem }
  ) => void;
  onOpenNewUrlModal: () => void;
  onCreateGroup: (name: string, color?: WebGroupColor) => Promise<void> | void;
  onRenameGroup: (group: WebDocGroup, name: string) => Promise<void> | void;
  onRecolorGroup: (group: WebDocGroup, color: WebGroupColor) => Promise<void> | void;
  onDeleteGroup: (group: WebDocGroup) => Promise<void> | void;
  onEditItem: (item: WebDocItem) => void;
  onTogglePin: (item: WebDocItem) => Promise<void> | void;
  onDeleteItem: (item: WebDocItem) => Promise<void> | void;
  onClearHistory: () => Promise<void> | void;
  onCopyUrl: (url: string) => void;
  onOpenExternal: (url: string) => void;
  onRefresh: () => Promise<void> | void;
}

export interface WebDocsSidebarHandle {
  render(lib: WebDocsLibrary, activeUrl?: string | null): void;
  focusSearch(): void;
  setActiveUrl(url: string | null): void;
  destroy(): void;
}

function groupColorHex(color?: WebGroupColor): string {
  return WEB_GROUP_COLORS.find((c) => c.id === (color ?? ""))?.hex ?? "#8e8e93";
}

function setHidden(el: HTMLElement, hidden: boolean): void {
  el.classList.toggle("hidden", hidden);
  el.hidden = hidden;
}

function makeSidebarIconBtn(
  iconSvg: string,
  tip: string,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "fs-icon-btn web-sb-icon-btn";
  btn.title = tip;
  btn.dataset.tip = tip;
  btn.setAttribute("aria-label", tip);
  btn.innerHTML = iconSvg;
  btn.onclick = onClick;
  return btn;
}

export function openGroupPromptModal(opts: {
  title: string;
  confirmLabel: string;
  initialName?: string;
  initialColor?: WebGroupColor;
  showColorPicker?: boolean;
  showNameInput?: boolean;
  onConfirm: (name: string, color: WebGroupColor) => Promise<void> | void;
}): void {
  const card = document.createElement("div");
  card.className = "modal-card web-group-modal";

  const head = document.createElement("div");
  head.className = "modal-head";
  const h3 = document.createElement("h3");
  h3.className = "modal-title";
  h3.textContent = opts.title;
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "modal-close";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.innerHTML = ICONS.close;
  head.append(h3, closeBtn);

  card.appendChild(head);

  let nameInput: HTMLInputElement | null = null;
  if (opts.showNameInput !== false) {
    const field = document.createElement("div");
    field.className = "modal-field";
    const label = document.createElement("label");
    label.className = "modal-label";
    label.textContent = "分组名称";
    nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "modal-input";
    nameInput.placeholder = "例如：项目需求、周报、技术方案";
    nameInput.autocomplete = "off";
    nameInput.spellcheck = false;
    nameInput.value = opts.initialName ?? "";
    field.append(label, nameInput);
    card.appendChild(field);
  }

  let selectedColor: WebGroupColor = opts.initialColor ?? "";
  if (opts.showColorPicker !== false) {
    const colorField = document.createElement("div");
    colorField.className = "modal-field";
    const colorLabel = document.createElement("label");
    colorLabel.className = "modal-label";
    colorLabel.textContent = "分组颜色";
    const swatches = document.createElement("div");
    swatches.className = "web-color-swatches";
    for (const c of WEB_GROUP_COLORS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "web-color-swatch" + (c.id === selectedColor ? " is-active" : "");
      btn.title = c.label;
      btn.setAttribute("aria-label", c.label);
      btn.style.backgroundColor = c.hex;
      btn.onclick = () => {
        selectedColor = c.id;
        for (const child of Array.from(swatches.children)) {
          child.classList.remove("is-active");
        }
        btn.classList.add("is-active");
      };
      swatches.appendChild(btn);
    }
    colorField.append(colorLabel, swatches);
    card.appendChild(colorField);
  }

  const actions = document.createElement("div");
  actions.className = "modal-actions";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "modal-btn";
  cancelBtn.textContent = "取消";
  const confirmBtn = document.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.className = "modal-btn primary";
  confirmBtn.textContent = opts.confirmLabel;
  actions.append(cancelBtn, confirmBtn);
  card.appendChild(actions);

  let busy = false;
  const submit = async (): Promise<void> => {
    if (busy) return;
    const name = nameInput ? nameInput.value.trim() : (opts.initialName ?? "");
    if (opts.showNameInput !== false && !name) {
      nameInput?.focus();
      return;
    }
    busy = true;
    confirmBtn.disabled = true;
    try {
      await opts.onConfirm(name, selectedColor);
      modal.close();
    } finally {
      busy = false;
      confirmBtn.disabled = false;
    }
  };

  const modal = mountModal(card, {
    ariaLabel: opts.title,
    onKey: (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" && document.activeElement !== cancelBtn) {
        e.preventDefault();
        void submit();
      }
    },
  });

  closeBtn.onclick = modal.close;
  cancelBtn.onclick = modal.close;
  confirmBtn.onclick = () => void submit();
  if (nameInput) {
    nameInput.focus();
    nameInput.select();
  } else {
    confirmBtn.focus();
  }
}

const SIDEBAR_PAGE_SIZE = 80;
const MAX_COLLAPSED_TAGS = 12;

export function createWebDocsSidebar(
  opts: WebDocsSidebarOpts
): WebDocsSidebarHandle {
  const { containerEl } = opts;

  let library: WebDocsLibrary = { groups: [], items: [] };
  let activeUrl: string | null = null;
  let query = "";
  let selectedGroupId = "__all__";
  let selectedProvider: WebProvider | "all" = "all";
  let selectedTag = "";
  let destroyed = false;
  let visibleItemLimit = SIDEBAR_PAGE_SIZE;
  let tagsExpanded = false;
  let searchTimer = 0;
  let currentFiltered: WebDocItem[] = [];
  let renderedCount = 0;
  let loadMoreBtn: HTMLButtonElement | null = null;

  containerEl.innerHTML = "";

  const root = document.createElement("div");
  root.className = "web-sidebar";

  /* ---- Header ---- */
  const headEl = document.createElement("div");
  headEl.className = "web-sb-head";

  const openUrlBtn = document.createElement("button");
  openUrlBtn.type = "button";
  openUrlBtn.className = "web-sb-new-url-btn";
  openUrlBtn.title = "打开网页链接 (⌘L)";
  openUrlBtn.dataset.tip = "打开网页链接 (⌘L)";
  const openUrlIcon = document.createElement("span");
  openUrlIcon.className = "web-sb-btn-icon";
  openUrlIcon.innerHTML = ICONS.plus;
  const openUrlLabel = document.createElement("span");
  openUrlLabel.textContent = "打开链接 (⌘L)";
  openUrlBtn.append(openUrlIcon, openUrlLabel);
  openUrlBtn.onclick = () => opts.onOpenNewUrlModal();

  const headActions = document.createElement("div");
  headActions.className = "web-sb-head-actions";

  const newGroupBtn = makeSidebarIconBtn(ICONS.folder, "新建分组", () => {
    openGroupPromptModal({
      title: "新建分组",
      confirmLabel: "创建",
      onConfirm: (name, color) => opts.onCreateGroup(name, color),
    });
  });

  const refreshBtn = makeSidebarIconBtn(ICONS.refresh, "刷新网页列表", () => {
    void opts.onRefresh();
  });

  headActions.append(newGroupBtn, refreshBtn);
  headEl.append(openUrlBtn, headActions);

  /* ---- Search ---- */
  const searchWrap = document.createElement("div");
  searchWrap.className = "fs-search-wrap web-sb-search-wrap";

  const searchIcon = document.createElement("span");
  searchIcon.className = "fs-search-icon";
  searchIcon.innerHTML = ICONS.search;

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "fs-search-input web-sb-search-input";
  searchInput.placeholder = "搜索标题、别名、标签、备注或链接...";
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;
  searchInput.setAttribute("aria-label", "搜索网页");

  const searchClearBtn = document.createElement("button");
  searchClearBtn.type = "button";
  searchClearBtn.className = "fs-search-clear";
  searchClearBtn.setAttribute("aria-label", "清除搜索");
  searchClearBtn.innerHTML = ICONS.close;

  searchWrap.append(searchIcon, searchInput, searchClearBtn);

  /* ---- Filters & Lists ---- */
  const scrollEl = document.createElement("div");
  scrollEl.className = "web-sb-scroll";

  const providerBar = document.createElement("div");
  providerBar.className = "web-sb-providers";

  const groupsSection = document.createElement("div");
  groupsSection.className = "web-sb-groups";

  const tagsSection = document.createElement("div");
  tagsSection.className = "web-sb-tags";

  const itemsSection = document.createElement("div");
  itemsSection.className = "web-sb-items";

  scrollEl.append(providerBar, groupsSection, tagsSection, itemsSection);

  /* ---- Footer ---- */
  const footEl = document.createElement("div");
  footEl.className = "web-sb-foot";

  const clearHistoryBtn = document.createElement("button");
  clearHistoryBtn.type = "button";
  clearHistoryBtn.className = "web-sb-clear-btn";
  clearHistoryBtn.textContent = "清空未归类历史";
  clearHistoryBtn.onclick = () => {
    void opts.onClearHistory();
  };
  footEl.appendChild(clearHistoryBtn);

  root.append(headEl, searchWrap, scrollEl, footEl);
  containerEl.appendChild(root);

  function normalizedActiveCanonical(): string | null {
    if (!activeUrl) return null;
    return normalizeInputWebUrl(activeUrl)?.canonicalUrl ?? activeUrl;
  }

  function renderProviders(): void {
    providerBar.innerHTML = "";
    if (library.items.length === 0) {
      setHidden(providerBar, true);
      return;
    }

    const counts = new Map<WebProvider, number>();
    for (const item of library.items) {
      counts.set(item.provider, (counts.get(item.provider) ?? 0) + 1);
    }

    const presentProviders = (Object.keys(WEB_PROVIDERS) as WebProvider[]).filter(
      (p) => (counts.get(p) ?? 0) > 0
    );
    if (presentProviders.length <= 1 && selectedProvider === "all") {
      setHidden(providerBar, true);
      return;
    }

    setHidden(providerBar, false);

    const makeChip = (
      id: WebProvider | "all",
      label: string,
      count: number
    ): HTMLButtonElement => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "web-chip" + (selectedProvider === id ? " is-active" : "");
      btn.textContent = `${label} ${count}`;
      btn.onclick = () => {
        selectedProvider = id;
        visibleItemLimit = SIDEBAR_PAGE_SIZE;
        renderBody();
      };
      return btn;
    };

    providerBar.appendChild(makeChip("all", "全部", library.items.length));
    for (const p of presentProviders) {
      const meta = WEB_PROVIDERS[p];
      providerBar.appendChild(
        makeChip(p, meta.shortLabel, counts.get(p) ?? 0)
      );
    }
  }

  function renderGroups(): void {
    groupsSection.innerHTML = "";

    const groupCounts = new Map<string, number>();
    let ungroupedCount = 0;
    for (const item of library.items) {
      if (!item.groupId) {
        ungroupedCount += 1;
      } else {
        groupCounts.set(item.groupId, (groupCounts.get(item.groupId) ?? 0) + 1);
      }
    }

    const addGroupRow = (
      id: string,
      label: string,
      count: number,
      optsRow?: { color?: WebGroupColor; group?: WebDocGroup }
    ): void => {
      const row = document.createElement("div");
      row.className =
        "web-group-row" + (selectedGroupId === id ? " is-active" : "");
      row.setAttribute("role", "button");
      row.tabIndex = 0;

      const dot = document.createElement("span");
      dot.className = "web-group-dot";
      if (id === "__all__" || id === "__ungrouped__") {
        dot.classList.add("is-system");
      } else {
        dot.style.backgroundColor = groupColorHex(optsRow?.color);
      }

      const nameEl = document.createElement("span");
      nameEl.className = "web-group-name";
      nameEl.textContent = label;

      const countEl = document.createElement("span");
      countEl.className = "web-group-count";
      countEl.textContent = String(count);

      row.append(dot, nameEl, countEl);
      row.onclick = () => {
        selectedGroupId = id;
        visibleItemLimit = SIDEBAR_PAGE_SIZE;
        renderBody();
      };
      row.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectedGroupId = id;
          visibleItemLimit = SIDEBAR_PAGE_SIZE;
          renderBody();
        }
      };

      const group = optsRow?.group;
      if (group) {
        row.oncontextmenu = (e) => {
          e.preventDefault();
          e.stopPropagation();
          openMenu({ x: e.clientX, y: e.clientY }, [
            {
              label: "重命名",
              icon: ICONS.edit,
              onSelect: () => {
                openGroupPromptModal({
                  title: "重命名分组",
                  confirmLabel: "保存",
                  initialName: group.name,
                  showColorPicker: false,
                  onConfirm: (nextName) => opts.onRenameGroup(group, nextName),
                });
              },
            },
            {
              label: "更改颜色",
              icon: ICONS.palette,
              onSelect: () => {
                openGroupPromptModal({
                  title: "更改分组颜色",
                  confirmLabel: "应用",
                  initialName: group.name,
                  initialColor: group.color ?? "",
                  showNameInput: false,
                  onConfirm: (_name, color) => opts.onRecolorGroup(group, color),
                });
              },
            },
            { type: "sep" },
            {
              label: "删除分组",
              icon: ICONS.trash,
              danger: true,
              onSelect: () => {
                void opts.onDeleteGroup(group);
              },
            },
          ]);
        };
      }

      groupsSection.appendChild(row);
    };

    addGroupRow("__all__", "全部留痕", library.items.length);
    addGroupRow("__ungrouped__", "未归类", ungroupedCount);

    const sortedGroups = [...library.groups].sort(
      (a, b) => a.order - b.order || a.createdAt - b.createdAt
    );
    for (const g of sortedGroups) {
      addGroupRow(g.id, g.name, groupCounts.get(g.id) ?? 0, {
        color: g.color,
        group: g,
      });
    }
  }

  function renderTags(): void {
    tagsSection.innerHTML = "";
    const tags = collectWebDocTags(library.items);
    if (tags.length === 0) {
      setHidden(tagsSection, true);
      return;
    }
    setHidden(tagsSection, false);

    let shown = tags;
    if (!tagsExpanded && tags.length > MAX_COLLAPSED_TAGS) {
      shown = tags.slice(0, MAX_COLLAPSED_TAGS);
      if (
        selectedTag &&
        !shown.some((t) => t.tag.toLowerCase() === selectedTag.toLowerCase())
      ) {
        const activeEntry = tags.find(
          (t) => t.tag.toLowerCase() === selectedTag.toLowerCase()
        );
        if (activeEntry) {
          shown = [...shown.slice(0, MAX_COLLAPSED_TAGS - 1), activeEntry];
        }
      }
    }

    for (const entry of shown) {
      const active = selectedTag.toLowerCase() === entry.tag.toLowerCase();
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "web-tag-pill" + (active ? " is-active" : "");
      pill.textContent = `#${entry.tag} (${entry.count})`;
      pill.onclick = () => {
        selectedTag = active ? "" : entry.tag;
        visibleItemLimit = SIDEBAR_PAGE_SIZE;
        renderBody();
      };
      tagsSection.appendChild(pill);
    }

    if (tags.length > MAX_COLLAPSED_TAGS) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "web-tag-pill web-tag-toggle";
      if (!tagsExpanded) {
        toggle.textContent = `+${tags.length - shown.length} 更多`;
        toggle.onclick = () => {
          tagsExpanded = true;
          renderTags();
        };
      } else {
        toggle.textContent = "收起";
        toggle.onclick = () => {
          tagsExpanded = false;
          renderTags();
        };
      }
      tagsSection.appendChild(toggle);
    }
  }

  function buildDocRow(
    item: WebDocItem,
    groupById: Map<string, WebDocGroup>,
    activeCanon: string | null
  ): HTMLElement {
    const row = document.createElement("div");
    const isActive =
      activeCanon !== null &&
      (item.canonicalUrl === activeCanon || item.url === activeUrl);
    row.className =
      "web-doc-row" +
      (isActive ? " is-active" : "") +
      (item.pinned ? " is-pinned" : "");
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.title = item.url;

    const topLine = document.createElement("div");
    topLine.className = "web-doc-row-top";

    const provMeta = WEB_PROVIDERS[item.provider] ?? WEB_PROVIDERS.web;
    const badge = document.createElement("span");
    badge.className = `web-provider-badge ${provMeta.badgeClass}`;
    badge.textContent = provMeta.shortLabel;

    const titleEl = document.createElement("span");
    titleEl.className = "web-doc-title";
    titleEl.textContent = displayWebDocTitle(item);

    topLine.append(badge, titleEl);

    if (item.pinned) {
      const pinEl = document.createElement("span");
      pinEl.className = "web-doc-pin";
      pinEl.title = "已置顶";
      pinEl.innerHTML = ICONS.pin;
      topLine.appendChild(pinEl);
    }

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "web-doc-edit-btn";
    editBtn.title = "归类与编辑";
    editBtn.setAttribute("aria-label", "归类与编辑");
    editBtn.innerHTML = ICONS.edit;
    editBtn.onclick = (e) => {
      e.stopPropagation();
      opts.onEditItem(item);
    };
    topLine.appendChild(editBtn);

    row.appendChild(topLine);

    const group = item.groupId ? groupById.get(item.groupId) : undefined;
    if (group || item.tags.length > 0) {
      const chipsLine = document.createElement("div");
      chipsLine.className = "web-doc-chips";
      if (group) {
        const gBadge = document.createElement("span");
        gBadge.className = "web-doc-group-badge";
        const gDot = document.createElement("span");
        gDot.className = "web-group-dot";
        gDot.style.backgroundColor = groupColorHex(group.color);
        const gName = document.createElement("span");
        gName.textContent = group.name;
        gBadge.append(gDot, gName);
        chipsLine.appendChild(gBadge);
      }
      for (const tag of item.tags) {
        const chip = document.createElement("span");
        chip.className = "web-doc-tag-chip";
        chip.textContent = `#${tag}`;
        chipsLine.appendChild(chip);
      }
      row.appendChild(chipsLine);
    }

    if (item.note?.trim()) {
      const noteEl = document.createElement("div");
      noteEl.className = "web-doc-note";
      noteEl.textContent = item.note.trim();
      row.appendChild(noteEl);
    }

    const metaLine = document.createElement("div");
    metaLine.className = "web-doc-meta";
    const rel = formatRelativeTime(item.lastVisitedAt);
    const host = formatWebUrlHost(item.url);
    metaLine.textContent = [host, rel, `${item.visitCount} 次访问`]
      .filter(Boolean)
      .join(" · ");
    row.appendChild(metaLine);

    row.onclick = (e) => {
      opts.onOpenUrl(item.url, {
        inSplit: e.metaKey || e.altKey,
        title: displayWebDocTitle(item),
        item,
      });
    };

    row.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        if (e.target !== row) return;
        e.preventDefault();
        opts.onOpenUrl(item.url, {
          inSplit: e.metaKey || e.altKey,
          title: displayWebDocTitle(item),
          item,
        });
      }
    };

    row.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const items: MenuItem[] = [
        {
          label: "打开",
          icon: ICONS.globe,
          onSelect: () =>
            opts.onOpenUrl(item.url, {
              inSplit: false,
              title: displayWebDocTitle(item),
              item,
            }),
        },
        {
          label: "分屏打开",
          icon: ICONS.split,
          onSelect: () =>
            opts.onOpenUrl(item.url, {
              inSplit: true,
              title: displayWebDocTitle(item),
              item,
            }),
        },
        { type: "sep" },
        {
          label: "归类与编辑",
          icon: ICONS.edit,
          onSelect: () => opts.onEditItem(item),
        },
        {
          label: item.pinned ? "取消置顶" : "置顶",
          icon: ICONS.pin,
          onSelect: () => {
            void opts.onTogglePin(item);
          },
        },
        { type: "sep" },
        {
          label: "复制链接",
          icon: ICONS.copy,
          onSelect: () => opts.onCopyUrl(item.url),
        },
        {
          label: "在外部浏览器打开",
          icon: ICONS.externalLink,
          onSelect: () => opts.onOpenExternal(item.url),
        },
        { type: "sep" },
        {
          label: "移除记录",
          icon: ICONS.trash,
          danger: true,
          onSelect: () => {
            void opts.onDeleteItem(item);
          },
        },
      ];
      openMenu({ x: e.clientX, y: e.clientY }, items);
    };

    return row;
  }

  function appendMoreItems(targetCount: number): void {
    const end = Math.min(targetCount, currentFiltered.length);
    if (renderedCount >= end) return;

    const groupById = new Map(library.groups.map((g) => [g.id, g]));
    const activeCanon = normalizedActiveCanonical();
    const frag = document.createDocumentFragment();
    for (const item of currentFiltered.slice(renderedCount, end)) {
      frag.appendChild(buildDocRow(item, groupById, activeCanon));
    }

    if (loadMoreBtn) {
      loadMoreBtn.remove();
      loadMoreBtn = null;
    }

    itemsSection.appendChild(frag);
    renderedCount = end;

    if (renderedCount < currentFiltered.length) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "web-sb-load-more";
      btn.textContent = `加载更多（已显示 ${renderedCount} / ${currentFiltered.length}）`;
      btn.onclick = () => {
        visibleItemLimit += SIDEBAR_PAGE_SIZE;
        appendMoreItems(visibleItemLimit);
      };
      loadMoreBtn = btn;
      itemsSection.appendChild(btn);
    }
  }

  function renderItems(): void {
    if (destroyed) return;
    itemsSection.innerHTML = "";
    currentFiltered = filterWebDocs(library.items, {
      query,
      groupId: selectedGroupId,
      provider: selectedProvider,
      tag: selectedTag,
    });
    renderedCount = 0;
    loadMoreBtn = null;

    if (currentFiltered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "fs-empty web-sb-empty";

      const icon = document.createElement("span");
      icon.className = "fs-empty-icon";
      icon.innerHTML = library.items.length === 0 ? ICONS.globe : ICONS.search;

      const msg = document.createElement("div");
      msg.className = "fs-empty-msg";
      msg.textContent =
        library.items.length === 0
          ? "暂无已导入的网页，点击上方打开链接导入"
          : "没有匹配的网页";

      empty.append(icon, msg);

      if (library.items.length === 0) {
        const cta = document.createElement("button");
        cta.type = "button";
        cta.className = "fs-empty-btn";
        cta.textContent = "打开网页…";
        cta.onclick = () => opts.onOpenNewUrlModal();
        empty.appendChild(cta);
      }

      itemsSection.appendChild(empty);
      return;
    }

    appendMoreItems(visibleItemLimit);
  }

  function renderBody(): void {
    if (destroyed) return;
    setHidden(searchClearBtn, query === "");
    const hasUngrouped = library.items.some((i) => !i.groupId);
    clearHistoryBtn.disabled = !hasUngrouped;

    renderProviders();
    renderGroups();
    renderTags();
    renderItems();
  }

  const onScroll = (): void => {
    if (destroyed || renderedCount >= currentFiltered.length) return;
    if (scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 160) {
      visibleItemLimit = Math.max(visibleItemLimit, renderedCount) + SIDEBAR_PAGE_SIZE;
      appendMoreItems(visibleItemLimit);
    }
  };
  scrollEl.addEventListener("scroll", onScroll, { passive: true });

  searchInput.oninput = () => {
    setHidden(searchClearBtn, searchInput.value === "");
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      query = searchInput.value;
      visibleItemLimit = SIDEBAR_PAGE_SIZE;
      renderItems();
    }, 120);
  };

  searchClearBtn.onclick = () => {
    window.clearTimeout(searchTimer);
    query = "";
    searchInput.value = "";
    setHidden(searchClearBtn, true);
    visibleItemLimit = SIDEBAR_PAGE_SIZE;
    renderItems();
    searchInput.focus();
  };

  renderBody();

  return {
    render(lib: WebDocsLibrary, nextActiveUrl?: string | null): void {
      if (destroyed) return;
      library = {
        groups: [...lib.groups],
        items: [...lib.items],
      };
      if (nextActiveUrl !== undefined) {
        activeUrl = nextActiveUrl;
      }
      if (
        selectedGroupId !== "__all__" &&
        selectedGroupId !== "__ungrouped__" &&
        !library.groups.some((g) => g.id === selectedGroupId)
      ) {
        selectedGroupId = "__all__";
      }
      if (
        selectedProvider !== "all" &&
        !library.items.some((i) => i.provider === selectedProvider)
      ) {
        selectedProvider = "all";
      }
      if (
        selectedTag &&
        !library.items.some((i) =>
          i.tags.some((t) => t.toLowerCase() === selectedTag.toLowerCase())
        )
      ) {
        selectedTag = "";
      }
      renderBody();
    },

    focusSearch(): void {
      if (destroyed) return;
      searchInput.focus();
      searchInput.select();
    },

    setActiveUrl(url: string | null): void {
      if (destroyed) return;
      activeUrl = url;
      renderItems();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      window.clearTimeout(searchTimer);
      scrollEl.removeEventListener("scroll", onScroll);
      containerEl.innerHTML = "";
    },
  };
}

/* ---- Group Select + Inline Create Helper ---- */

function applyGroupDot(dot: HTMLElement, group?: WebDocGroup | null): void {
  if (!group) {
    dot.className = "web-group-dot is-none";
    dot.style.backgroundColor = "";
  } else {
    dot.className = "web-group-dot";
    dot.style.backgroundColor = groupColorHex(group.color);
  }
}

function buildGroupSelectorField(
  groups: readonly WebDocGroup[],
  initialGroupId: string,
  onCreateGroup?: (name: string, color?: WebGroupColor) => Promise<WebDocGroup | null>
): {
  el: HTMLElement;
  getGroupSelection: () => Promise<{ groupId?: string; groupName?: string }>;
  handleEscape: () => boolean;
  destroy: () => void;
} {
  const field = document.createElement("div");
  field.className = "modal-field";

  const labelRow = document.createElement("div");
  labelRow.className = "web-modal-label-row";

  const label = document.createElement("label");
  label.className = "modal-label";
  label.textContent = "分组";

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "web-inline-link-btn";
  toggleBtn.textContent = "+ 新建分组";

  labelRow.append(label, toggleBtn);

  const localGroups = [...groups];
  let selectedGroupId = localGroups.some((g) => g.id === initialGroupId)
    ? initialGroupId
    : "";
  let dropdownOpen = false;
  let inlineOpen = false;
  let selectedInlineColor: WebGroupColor = "";

  const picker = document.createElement("div");
  picker.className = "web-group-picker";

  const triggerBtn = document.createElement("button");
  triggerBtn.type = "button";
  triggerBtn.className = "web-group-trigger";
  triggerBtn.setAttribute("role", "combobox");
  triggerBtn.setAttribute("aria-haspopup", "listbox");
  triggerBtn.setAttribute("aria-expanded", "false");

  const triggerMain = document.createElement("span");
  triggerMain.className = "web-group-trigger-main";
  const triggerDot = document.createElement("span");
  const triggerLabel = document.createElement("span");
  triggerLabel.className = "web-group-trigger-label";
  triggerMain.append(triggerDot, triggerLabel);

  const triggerChevron = document.createElement("span");
  triggerChevron.className = "web-group-chevron";
  triggerChevron.innerHTML = ICONS.chevronDown;

  triggerBtn.append(triggerMain, triggerChevron);

  const dropdown = document.createElement("div");
  dropdown.className = "web-group-dropdown";
  dropdown.setAttribute("role", "listbox");
  setHidden(dropdown, true);

  const inlinePanel = document.createElement("div");
  inlinePanel.className = "web-inline-group-panel";
  setHidden(inlinePanel, true);

  const inlineTop = document.createElement("div");
  inlineTop.className = "web-inline-group-top";

  const newGroupInput = document.createElement("input");
  newGroupInput.type = "text";
  newGroupInput.className = "modal-input";
  newGroupInput.placeholder = "输入新分组名称";
  newGroupInput.autocomplete = "off";
  newGroupInput.spellcheck = false;

  const createBtn = document.createElement("button");
  createBtn.type = "button";
  createBtn.className = "modal-btn primary web-inline-create-btn";
  createBtn.textContent = "创建";

  inlineTop.append(newGroupInput, createBtn);

  const inlineColorsRow = document.createElement("div");
  inlineColorsRow.className = "web-inline-group-colors";
  const inlineColorLabel = document.createElement("span");
  inlineColorLabel.className = "web-inline-group-label";
  inlineColorLabel.textContent = "颜色";
  const swatches = document.createElement("div");
  swatches.className = "web-color-swatches is-compact";

  const syncColorSwatches = (): void => {
    for (const child of Array.from(swatches.children)) {
      if (!(child instanceof HTMLElement)) continue;
      child.classList.toggle("is-active", child.dataset.colorId === selectedInlineColor);
    }
  };

  for (const c of WEB_GROUP_COLORS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "web-color-swatch" + (c.id === selectedInlineColor ? " is-active" : "");
    btn.dataset.colorId = c.id;
    btn.title = c.label;
    btn.setAttribute("aria-label", c.label);
    btn.style.backgroundColor = c.hex;
    btn.onclick = () => {
      selectedInlineColor = c.id;
      syncColorSwatches();
    };
    swatches.appendChild(btn);
  }
  inlineColorsRow.append(inlineColorLabel, swatches);
  inlinePanel.append(inlineTop, inlineColorsRow);

  const updateTrigger = (): void => {
    const activeGroup = selectedGroupId
      ? localGroups.find((g) => g.id === selectedGroupId)
      : undefined;
    applyGroupDot(triggerDot, activeGroup);
    triggerLabel.textContent = activeGroup ? activeGroup.name : "未归类";
  };

  const renderDropdown = (): void => {
    dropdown.innerHTML = "";
    const sorted = [...localGroups].sort(
      (a, b) => a.order - b.order || a.createdAt - b.createdAt
    );
    const entries: Array<{ id: string; name: string; group: WebDocGroup | null }> = [
      { id: "", name: "未归类", group: null },
      ...sorted.map((g) => ({ id: g.id, name: g.name, group: g })),
    ];

    for (const entry of entries) {
      const isSelected = entry.id === selectedGroupId;
      const optBtn = document.createElement("button");
      optBtn.type = "button";
      optBtn.className = "web-group-option" + (isSelected ? " is-selected" : "");
      optBtn.setAttribute("role", "option");
      optBtn.setAttribute("aria-selected", isSelected ? "true" : "false");

      const dot = document.createElement("span");
      applyGroupDot(dot, entry.group);

      const nameEl = document.createElement("span");
      nameEl.className = "web-group-option-name";
      nameEl.textContent = entry.name;

      const checkEl = document.createElement("span");
      checkEl.className = "web-group-option-check";
      checkEl.setAttribute("aria-hidden", "true");
      if (isSelected) checkEl.innerHTML = ICONS.check;

      optBtn.append(dot, nameEl, checkEl);
      optBtn.onclick = () => {
        selectedGroupId = entry.id;
        updateTrigger();
        renderDropdown();
        setDropdownOpen(false, { focusTrigger: true });
      };
      dropdown.appendChild(optBtn);
    }
  };

  const onDocumentMouseDown = (e: MouseEvent): void => {
    if (!dropdownOpen) return;
    if (e.target instanceof Node && !picker.contains(e.target)) {
      setDropdownOpen(false);
    }
  };

  const setInlineOpen = (open: boolean): void => {
    inlineOpen = open;
    setHidden(inlinePanel, !open);
    toggleBtn.textContent = open ? "取消新建" : "+ 新建分组";
    if (open) {
      if (dropdownOpen) setDropdownOpen(false);
      newGroupInput.focus();
    } else {
      newGroupInput.value = "";
      selectedInlineColor = "";
      syncColorSwatches();
    }
  };

  const setDropdownOpen = (
    open: boolean,
    opts?: {
      focusOption?: "selected-or-first" | "selected-or-last";
      focusTrigger?: boolean;
    }
  ): void => {
    dropdownOpen = open;
    setHidden(dropdown, !open);
    triggerBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      if (inlineOpen) setInlineOpen(false);
      document.addEventListener("mousedown", onDocumentMouseDown);
      if (opts?.focusOption) {
        const options = Array.from(
          dropdown.querySelectorAll<HTMLButtonElement>(".web-group-option")
        );
        const selected = dropdown.querySelector<HTMLButtonElement>(
          ".web-group-option.is-selected"
        );
        const target =
          selected ??
          (opts.focusOption === "selected-or-last"
            ? options[options.length - 1]
            : options[0]);
        target?.focus();
      }
    } else {
      document.removeEventListener("mousedown", onDocumentMouseDown);
      if (opts?.focusTrigger) triggerBtn.focus();
    }
  };

  triggerBtn.onclick = () => setDropdownOpen(!dropdownOpen);

  triggerBtn.onkeydown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setDropdownOpen(true, { focusOption: "selected-or-first" });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setDropdownOpen(true, { focusOption: "selected-or-last" });
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setDropdownOpen(!dropdownOpen, !dropdownOpen ? { focusOption: "selected-or-first" } : undefined);
    }
  };

  dropdown.onkeydown = (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const options = Array.from(
      dropdown.querySelectorAll<HTMLButtonElement>(".web-group-option")
    );
    if (options.length === 0) return;
    const idx = options.indexOf(document.activeElement as HTMLButtonElement);
    const nextIdx =
      e.key === "ArrowDown"
        ? idx < 0
          ? 0
          : (idx + 1) % options.length
        : idx < 0
          ? options.length - 1
          : (idx - 1 + options.length) % options.length;
    options[nextIdx]?.focus();
  };

  toggleBtn.onclick = () => setInlineOpen(!inlineOpen);

  const runInlineCreate = async (): Promise<void> => {
    const name = newGroupInput.value.trim();
    if (!name) {
      newGroupInput.focus();
      return;
    }
    if (!onCreateGroup) return;
    createBtn.disabled = true;
    try {
      const created = await onCreateGroup(name, selectedInlineColor);
      if (created) {
        if (!localGroups.some((g) => g.id === created.id)) {
          localGroups.push(created);
        }
        selectedGroupId = created.id;
        updateTrigger();
        renderDropdown();
        setInlineOpen(false);
      }
    } finally {
      createBtn.disabled = false;
    }
  };

  newGroupInput.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void runInlineCreate();
    }
  };

  createBtn.onclick = () => void runInlineCreate();

  updateTrigger();
  renderDropdown();

  picker.append(triggerBtn, dropdown, inlinePanel);
  field.append(labelRow, picker);

  return {
    el: field,
    async getGroupSelection(): Promise<{ groupId?: string; groupName?: string }> {
      const pendingName = inlineOpen ? newGroupInput.value.trim() : "";
      if (pendingName) {
        if (onCreateGroup) {
          const created = await onCreateGroup(pendingName, selectedInlineColor);
          if (created) return { groupId: created.id };
        }
        return { groupName: pendingName };
      }
      return selectedGroupId ? { groupId: selectedGroupId } : {};
    },
    handleEscape(): boolean {
      if (dropdownOpen) {
        setDropdownOpen(false, { focusTrigger: true });
        return true;
      }
      if (inlineOpen) {
        const focusInsideInline =
          document.activeElement instanceof Node &&
          inlinePanel.contains(document.activeElement);
        setInlineOpen(false);
        if (focusInsideInline) toggleBtn.focus();
        return true;
      }
      return false;
    },
    destroy(): void {
      document.removeEventListener("mousedown", onDocumentMouseDown);
    },
  };
}

/* ---- Open Web URL Modal ---- */

export interface OpenWebUrlModalOpts {
  library: WebDocsLibrary;
  initialUrl?: string;
  onOpen: (payload: {
    url: string;
    groupId?: string;
    groupName?: string;
    tags?: string[];
    note?: string;
  }) => void;
  onCreateGroup?: (name: string, color?: WebGroupColor) => Promise<WebDocGroup | null>;
}

export function openWebUrlModal(opts: OpenWebUrlModalOpts): void {
  const card = document.createElement("div");
  card.className = "modal-card web-open-modal";

  const head = document.createElement("div");
  head.className = "modal-head";
  const title = document.createElement("h3");
  title.className = "modal-title";
  title.textContent = "打开网页";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "modal-close";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.innerHTML = ICONS.close;
  head.append(title, closeBtn);

  const urlField = document.createElement("div");
  urlField.className = "modal-field";
  const urlLabel = document.createElement("label");
  urlLabel.className = "modal-label";
  urlLabel.htmlFor = "goffice-web-url-input";
  urlLabel.textContent = "网页链接";

  const urlInput = document.createElement("input");
  urlInput.id = "goffice-web-url-input";
  urlInput.type = "text";
  urlInput.className = "modal-input";
  urlInput.placeholder = "粘贴或输入博客、文档或任意网页链接";
  urlInput.autocomplete = "off";
  urlInput.spellcheck = false;

  const initialNorm =
    opts.initialUrl && /^https?:\/\//i.test(opts.initialUrl.trim())
      ? normalizeInputWebUrl(opts.initialUrl)
      : null;
  if (initialNorm) {
    urlInput.value = initialNorm.url;
  }

  const errorEl = document.createElement("div");
  errorEl.className = "web-modal-error hidden";
  errorEl.hidden = true;

  const suggestBox = document.createElement("div");
  suggestBox.className = "web-url-suggestions hidden";
  suggestBox.hidden = true;

  urlField.append(urlLabel, urlInput, errorEl, suggestBox);

  const groupField = buildGroupSelectorField(
    opts.library.groups,
    "",
    opts.onCreateGroup
  );

  const tagsField = document.createElement("div");
  tagsField.className = "modal-field";
  const tagsLabel = document.createElement("label");
  tagsLabel.className = "modal-label";
  tagsLabel.htmlFor = "goffice-web-tags-input";
  tagsLabel.textContent = "标签（可选）";
  const tagsInput = document.createElement("input");
  tagsInput.id = "goffice-web-tags-input";
  tagsInput.type = "text";
  tagsInput.className = "modal-input";
  tagsInput.placeholder = "用逗号或空格分隔，例如：PRD, Q4";
  tagsInput.autocomplete = "off";
  tagsInput.spellcheck = false;
  tagsField.append(tagsLabel, tagsInput);

  const noteField = document.createElement("div");
  noteField.className = "modal-field";
  const noteLabel = document.createElement("label");
  noteLabel.className = "modal-label";
  noteLabel.htmlFor = "goffice-web-note-input";
  noteLabel.textContent = "备注（可选）";
  const noteInput = document.createElement("input");
  noteInput.id = "goffice-web-note-input";
  noteInput.type = "text";
  noteInput.className = "modal-input";
  noteInput.placeholder = "补充说明或用途";
  noteInput.autocomplete = "off";
  noteField.append(noteLabel, noteInput);

  const actions = document.createElement("div");
  actions.className = "modal-actions";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "modal-btn";
  cancelBtn.textContent = "取消";
  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "modal-btn primary";
  openBtn.textContent = "打开";
  actions.append(cancelBtn, openBtn);

  const footer = document.createElement("div");
  footer.className = "web-modal-footer";
  footer.appendChild(actions);

  card.append(head, urlField, groupField.el, tagsField, noteField, footer);

  let suggestions: WebDocItem[] = [];
  let suggestionEls: HTMLElement[] = [];
  let selectedIdx = -1;
  let busy = false;

  const setError = (msg: string): void => {
    errorEl.textContent = msg;
    errorEl.classList.toggle("hidden", !msg);
    errorEl.hidden = !msg;
  };

  const updateSuggestionSelection = (nextIdx: number): void => {
    if (suggestionEls.length === 0) {
      selectedIdx = -1;
      return;
    }
    if (nextIdx < -1) nextIdx = suggestionEls.length - 1;
    if (nextIdx >= suggestionEls.length) nextIdx = -1;
    selectedIdx = nextIdx;
    suggestionEls.forEach((el, idx) => {
      el.classList.toggle("is-selected", idx === selectedIdx);
    });
    if (selectedIdx >= 0) {
      suggestionEls[selectedIdx]?.scrollIntoView({ block: "nearest" });
    }
  };

  const renderSuggestions = (): void => {
    const q = urlInput.value.trim();
    suggestions =
      opts.library.items.length > 0
        ? filterWebDocs(opts.library.items, { query: q }).slice(0, 6)
        : [];
    suggestBox.innerHTML = "";
    suggestionEls = [];
    selectedIdx = -1;

    if (suggestions.length === 0) {
      suggestBox.classList.add("hidden");
      suggestBox.hidden = true;
      return;
    }

    suggestBox.classList.remove("hidden");
    suggestBox.hidden = false;

    for (const item of suggestions) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "web-url-suggest-item";

      const provMeta = WEB_PROVIDERS[item.provider] ?? WEB_PROVIDERS.web;
      const badge = document.createElement("span");
      badge.className = `web-provider-badge ${provMeta.badgeClass}`;
      badge.textContent = provMeta.shortLabel;

      const textWrap = document.createElement("span");
      textWrap.className = "web-url-suggest-text";
      const tEl = document.createElement("span");
      tEl.className = "web-url-suggest-title";
      tEl.textContent = displayWebDocTitle(item);
      const uEl = document.createElement("span");
      uEl.className = "web-url-suggest-url";
      uEl.textContent = formatWebUrlHost(item.url);
      textWrap.append(tEl, uEl);

      row.append(badge, textWrap);
      row.onclick = () => {
        modal.close();
        opts.onOpen({
          url: item.url,
          groupId: item.groupId,
          tags: item.tags,
          note: item.note,
        });
      };

      suggestBox.appendChild(row);
      suggestionEls.push(row);
    }
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    if (
      document.activeElement === urlInput &&
      selectedIdx >= 0 &&
      suggestions[selectedIdx]
    ) {
      const chosen = suggestions[selectedIdx]!;
      modal.close();
      opts.onOpen({
        url: chosen.url,
        groupId: chosen.groupId,
        tags: chosen.tags,
        note: chosen.note,
      });
      return;
    }

    const norm = normalizeInputWebUrl(urlInput.value);
    if (!norm) {
      setError("请输入有效的 http:// 或 https:// 网址");
      urlInput.focus();
      return;
    }

    busy = true;
    openBtn.disabled = true;
    try {
      const groupSel = await groupField.getGroupSelection();
      const tags = parseTagsInput(tagsInput.value);
      const note = noteInput.value.trim();
      modal.close();
      opts.onOpen({
        url: norm.url,
        groupId: groupSel.groupId,
        groupName: groupSel.groupName,
        tags: tags.length > 0 ? tags : undefined,
        note: note || undefined,
      });
    } finally {
      busy = false;
      openBtn.disabled = false;
    }
  };

  const modal = mountModal(card, {
    ariaLabel: "打开网页",
    onEscape: () => groupField.handleEscape(),
    onClose: () => groupField.destroy(),
    onKey: (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (
        (e.key === "ArrowDown" || e.key === "ArrowUp") &&
        document.activeElement === urlInput &&
        suggestions.length > 0
      ) {
        e.preventDefault();
        updateSuggestionSelection(selectedIdx + (e.key === "ArrowDown" ? 1 : -1));
        return;
      }
      if (e.key === "Enter" && document.activeElement !== cancelBtn) {
        if (
          document.activeElement instanceof Node &&
          groupField.el.contains(document.activeElement)
        ) {
          return;
        }
        if (
          document.activeElement instanceof HTMLButtonElement &&
          document.activeElement !== openBtn
        ) {
          return;
        }
        e.preventDefault();
        void submit();
      }
    },
  });

  urlInput.oninput = () => {
    setError("");
    renderSuggestions();
  };

  closeBtn.onclick = modal.close;
  cancelBtn.onclick = modal.close;
  openBtn.onclick = () => void submit();

  renderSuggestions();
  urlInput.focus();
  if (initialNorm) urlInput.select();
}

/* ---- Edit / Categorize Web Doc Modal ---- */

export interface OpenWebDocEditModalOpts {
  item: WebDocItem;
  library: WebDocsLibrary;
  onSave: (patch: {
    id: string;
    alias: string;
    groupId: string;
    tags: string[];
    note: string;
    pinned: boolean;
  }) => Promise<void> | void;
  onCreateGroup?: (name: string, color?: WebGroupColor) => Promise<WebDocGroup | null>;
}

export function openWebDocEditModal(opts: OpenWebDocEditModalOpts): void {
  const { item } = opts;
  const card = document.createElement("div");
  card.className = "modal-card web-edit-modal";

  const head = document.createElement("div");
  head.className = "modal-head";
  const title = document.createElement("h3");
  title.className = "modal-title";
  title.textContent = "归类与编辑网页";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "modal-close";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.innerHTML = ICONS.close;
  head.append(title, closeBtn);

  const infoBox = document.createElement("div");
  infoBox.className = "web-edit-origin";
  const provMeta = WEB_PROVIDERS[item.provider] ?? WEB_PROVIDERS.web;
  const originBadge = document.createElement("span");
  originBadge.className = `web-provider-badge ${provMeta.badgeClass}`;
  originBadge.textContent = provMeta.shortLabel;
  const infoText = document.createElement("div");
  infoText.className = "web-edit-origin-text";
  const originTitle = document.createElement("div");
  originTitle.className = "web-edit-origin-title";
  originTitle.textContent = item.title || formatWebUrlHost(item.url) || item.url;
  const originHost = document.createElement("div");
  originHost.className = "web-edit-origin-host";
  originHost.textContent = formatWebUrlHost(item.url);
  originHost.title = item.url;
  infoText.append(originTitle, originHost);
  infoBox.append(originBadge, infoText);

  const titleMarquee = attachHoverMarquee(originTitle, { hoverTarget: infoBox });
  const hostMarquee = attachHoverMarquee(originHost, { hoverTarget: infoBox });
  originHost.title = item.url;

  const aliasField = document.createElement("div");
  aliasField.className = "modal-field";
  const aliasLabel = document.createElement("label");
  aliasLabel.className = "modal-label";
  aliasLabel.htmlFor = "goffice-web-edit-alias";
  aliasLabel.textContent = "显示别名";
  const aliasInput = document.createElement("input");
  aliasInput.id = "goffice-web-edit-alias";
  aliasInput.type = "text";
  aliasInput.className = "modal-input";
  aliasInput.placeholder = "留空则使用网页原标题";
  aliasInput.autocomplete = "off";
  aliasInput.value = item.alias ?? "";
  aliasField.append(aliasLabel, aliasInput);

  const groupField = buildGroupSelectorField(
    opts.library.groups,
    item.groupId ?? "",
    opts.onCreateGroup
  );

  const tagsField = document.createElement("div");
  tagsField.className = "modal-field";
  const tagsLabel = document.createElement("label");
  tagsLabel.className = "modal-label";
  tagsLabel.htmlFor = "goffice-web-edit-tags";
  tagsLabel.textContent = "标签";
  const tagsInput = document.createElement("input");
  tagsInput.id = "goffice-web-edit-tags";
  tagsInput.type = "text";
  tagsInput.className = "modal-input";
  tagsInput.placeholder = "逗号或空格分隔";
  tagsInput.autocomplete = "off";
  tagsInput.spellcheck = false;
  tagsInput.value = item.tags.join(", ");
  tagsField.append(tagsLabel, tagsInput);

  const existingTags = collectWebDocTags(opts.library.items);
  const tagPillButtons: Array<{ tag: string; btn: HTMLButtonElement }> = [];
  if (existingTags.length > 0) {
    const pillsWrap = document.createElement("div");
    pillsWrap.className = "web-edit-tag-pills";

    const syncTagPills = (): void => {
      const current = new Set(
        parseTagsInput(tagsInput.value).map((t) => t.toLowerCase())
      );
      for (const entry of tagPillButtons) {
        entry.btn.classList.toggle("is-active", current.has(entry.tag.toLowerCase()));
      }
    };

    for (const entry of existingTags) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "web-tag-pill";
      btn.textContent = `#${entry.tag}`;
      btn.onclick = () => {
        const current = parseTagsInput(tagsInput.value);
        const idx = current.findIndex(
          (t) => t.toLowerCase() === entry.tag.toLowerCase()
        );
        if (idx >= 0) {
          current.splice(idx, 1);
        } else {
          current.push(entry.tag);
        }
        tagsInput.value = current.join(", ");
        syncTagPills();
      };
      tagPillButtons.push({ tag: entry.tag, btn });
      pillsWrap.appendChild(btn);
    }

    tagsInput.oninput = syncTagPills;
    syncTagPills();
    tagsField.appendChild(pillsWrap);
  }

  const noteField = document.createElement("div");
  noteField.className = "modal-field";
  const noteLabel = document.createElement("label");
  noteLabel.className = "modal-label";
  noteLabel.htmlFor = "goffice-web-edit-note";
  noteLabel.textContent = "备注";
  const noteInput = document.createElement("textarea");
  noteInput.id = "goffice-web-edit-note";
  noteInput.className = "modal-input web-edit-note-input";
  noteInput.rows = 3;
  noteInput.placeholder = "记录网页要点、背景或备注";
  noteInput.value = item.note ?? "";
  noteField.append(noteLabel, noteInput);

  const pinField = document.createElement("label");
  pinField.className = "web-checkbox web-edit-pin-row";
  const pinCheckbox = document.createElement("input");
  pinCheckbox.type = "checkbox";
  pinCheckbox.className = "web-checkbox-input";
  pinCheckbox.checked = Boolean(item.pinned);
  const pinBox = document.createElement("span");
  pinBox.className = "web-checkbox-box";
  pinBox.setAttribute("aria-hidden", "true");
  pinBox.innerHTML = ICONS.check;
  const pinText = document.createElement("span");
  pinText.className = "web-checkbox-label";
  pinText.textContent = "置顶此网页";
  pinField.append(pinCheckbox, pinBox, pinText);

  const actions = document.createElement("div");
  actions.className = "modal-actions";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "modal-btn";
  cancelBtn.textContent = "取消";
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "modal-btn primary";
  saveBtn.textContent = "保存";
  actions.append(cancelBtn, saveBtn);

  const footer = document.createElement("div");
  footer.className = "web-modal-footer";
  footer.append(pinField, actions);

  card.append(
    head,
    infoBox,
    aliasField,
    groupField.el,
    tagsField,
    noteField,
    footer
  );

  let busy = false;
  const submit = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    saveBtn.disabled = true;
    try {
      const groupSel = await groupField.getGroupSelection();
      await opts.onSave({
        id: item.id,
        alias: aliasInput.value.trim(),
        groupId: groupSel.groupId ?? "",
        tags: parseTagsInput(tagsInput.value),
        note: noteInput.value.trim(),
        pinned: pinCheckbox.checked,
      });
      modal.close();
    } finally {
      busy = false;
      saveBtn.disabled = false;
    }
  };

  const modal = mountModal(card, {
    ariaLabel: "归类与编辑网页",
    onEscape: () => groupField.handleEscape(),
    onClose: () => {
      titleMarquee.destroy();
      hostMarquee.destroy();
      groupField.destroy();
    },
    onKey: (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter" && document.activeElement !== cancelBtn) {
        if (document.activeElement === noteInput && !(e.metaKey || e.ctrlKey)) {
          return;
        }
        if (
          document.activeElement instanceof Node &&
          groupField.el.contains(document.activeElement)
        ) {
          return;
        }
        if (
          document.activeElement instanceof HTMLButtonElement &&
          document.activeElement !== saveBtn
        ) {
          return;
        }
        e.preventDefault();
        void submit();
      }
    },
  });

  closeBtn.onclick = modal.close;
  cancelBtn.onclick = modal.close;
  saveBtn.onclick = () => void submit();

  titleMarquee.refresh();
  hostMarquee.refresh();
  aliasInput.focus();
  aliasInput.select();
}
