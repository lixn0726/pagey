import type { RecentDocGroup, RecentItem, WebDocGroup, WebGroupColor } from "./api";
import type { FolderSidebarSyncState } from "./folderSidebar";
import {
  GROUP_FILTER_ALL,
  createGroupStrip,
  filterItemsByGroup,
  resolveEffectiveGroupFilter,
} from "./groupStrip";
import { badgeKind, formatDir, formatRelativeTime, iconForBadgeKind } from "./recent";
import { ICONS, openMenu, type MenuItem } from "./ui";

export interface FilesSidebarOpts {
  containerEl: HTMLElement;
  onOpenFile: (path: string, inSplit?: boolean) => void;
  onOpenFileDialog: () => void;
  onNewFile: () => void;
  onReveal: (path: string) => void;
  onCopyPath: (path: string) => void;
  onRemove: (path: string) => void;
  onClearRecent: () => void;
  onSetGroup: (path: string, groupId: string) => void;
  onCreateGroup: () => void;
  onRenameGroup: (group: RecentDocGroup) => void;
  onRecolorGroup: (group: RecentDocGroup, color: WebGroupColor) => void;
  onDeleteGroup: (group: RecentDocGroup) => void;
}

export interface FilesSidebarHandle {
  render(items: RecentItem[], groups: RecentDocGroup[]): void;
  syncTabs(state: FolderSidebarSyncState): void;
  focusSearch(): void;
  destroy(): void;
}

export function setSidebarElHidden(el: HTMLElement, hidden: boolean): void {
  el.classList.toggle("hidden", hidden);
  el.hidden = hidden;
}

export function makeSidebarIconBtn(
  iconSvg: string,
  tip: string,
  onClick: () => void,
  extraClass?: string
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = extraClass ? `fs-icon-btn ${extraClass}` : "fs-icon-btn";
  btn.title = tip;
  btn.dataset.tip = tip;
  btn.setAttribute("aria-label", tip);
  btn.innerHTML = iconSvg;
  btn.onclick = onClick;
  return btn;
}

export function makeItemActionBtn(
  iconSvg: string,
  tip: string,
  onClick: (btn: HTMLButtonElement) => void,
  btnOpts?: { danger?: boolean }
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = btnOpts?.danger ? "sb-item-btn is-danger" : "sb-item-btn";
  btn.title = tip;
  btn.setAttribute("aria-label", tip);
  btn.innerHTML = iconSvg;
  btn.onclick = (e) => {
    e.stopPropagation();
    onClick(btn);
  };
  btn.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
  };
  return btn;
}

export function sortSidebarGroups<T extends WebDocGroup>(groups: ReadonlyArray<T>): T[] {
  return [...groups].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0)
  );
}

export function buildGroupMenuItems(
  currentGroupId: string | undefined,
  groups: ReadonlyArray<WebDocGroup>,
  onPick: (groupId: string) => void,
  onCreateGroup?: () => void
): MenuItem[] {
  const sorted = sortSidebarGroups(groups);
  const menuItems: MenuItem[] = sorted.map((g) => ({
    label: g.name,
    checked: currentGroupId === g.id,
    onSelect: () => onPick(g.id),
  }));
  if (currentGroupId) {
    if (menuItems.length > 0) menuItems.push({ type: "sep" });
    menuItems.push({ label: "移出分组", onSelect: () => onPick("") });
  }
  if (onCreateGroup) {
    if (menuItems.length > 0) menuItems.push({ type: "sep" });
    menuItems.push({ label: "新建分组…", icon: ICONS.plus, onSelect: onCreateGroup });
  }
  if (menuItems.length === 0) {
    menuItems.push({ label: "暂无分组", disabled: true });
  }
  return menuItems;
}

export function createGroupBadgeEl(group: WebDocGroup): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = "web-doc-group-badge";

  const dot = document.createElement("span");
  dot.className = "web-group-dot";
  if (group.color) dot.classList.add(`wd-dot-${group.color}`);

  const name = document.createElement("span");
  name.textContent = group.name;

  badge.append(dot, name);
  return badge;
}

export function renderSidebarEmptyState(
  container: HTMLElement,
  iconSvg: string,
  message: string,
  ctaLabel?: string,
  onCta?: () => void
): void {
  const empty = document.createElement("div");
  empty.className = "fs-empty";

  const icon = document.createElement("span");
  icon.className = "fs-empty-icon";
  icon.innerHTML = iconSvg;

  const msg = document.createElement("div");
  msg.className = "fs-empty-msg";
  msg.textContent = message;

  empty.append(icon, msg);

  if (ctaLabel && onCta) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "fs-empty-btn";
    btn.textContent = ctaLabel;
    btn.onclick = onCta;
    empty.appendChild(btn);
  }

  container.appendChild(empty);
}

export function createFilesSidebar(opts: FilesSidebarOpts): FilesSidebarHandle {
  const { containerEl } = opts;

  let itemsList: RecentItem[] = [];
  let groupsList: RecentDocGroup[] = [];
  let selectedGroupId = GROUP_FILTER_ALL;
  let query = "";
  let syncState: FolderSidebarSyncState = {
    activePath: null,
    openPaths: new Set(),
    dirtyPaths: new Set(),
  };
  let groupStripHandle: { el: HTMLElement; destroy: () => void } | null = null;
  let destroyed = false;

  containerEl.innerHTML = "";

  /* ---- 1. Subhead ---- */
  const subheadEl = document.createElement("div");
  subheadEl.className = "sb-subhead";

  const openFileBtn = document.createElement("button");
  openFileBtn.type = "button";
  openFileBtn.className = "sb-primary-btn";
  openFileBtn.title = "打开文件 (⌘O)";
  openFileBtn.dataset.tip = "打开文件 (⌘O)";

  const openFileIcon = document.createElement("span");
  openFileIcon.className = "sb-primary-btn-icon";
  openFileIcon.innerHTML = ICONS.plus;

  const openFileLabel = document.createElement("span");
  openFileLabel.textContent = "打开文件 (⌘O)";
  openFileBtn.append(openFileIcon, openFileLabel);
  openFileBtn.onclick = () => opts.onOpenFileDialog();

  const subheadActions = document.createElement("div");
  subheadActions.className = "sb-subhead-actions";

  const newFileBtn = makeSidebarIconBtn(ICONS.file, "新建文件 (⌘N)", () => opts.onNewFile());
  subheadActions.appendChild(newFileBtn);
  subheadEl.append(openFileBtn, subheadActions);

  /* ---- 2. Search ---- */
  const searchWrap = document.createElement("div");
  searchWrap.className = "fs-search-wrap";

  const searchIcon = document.createElement("span");
  searchIcon.className = "fs-search-icon";
  searchIcon.innerHTML = ICONS.search;

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "fs-search-input";
  searchInput.placeholder = "搜索文件名、路径或分组…";
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;
  searchInput.setAttribute("aria-label", "搜索文件");

  const searchClearBtn = document.createElement("button");
  searchClearBtn.type = "button";
  searchClearBtn.className = "fs-search-clear";
  searchClearBtn.setAttribute("aria-label", "清除搜索");
  searchClearBtn.innerHTML = ICONS.close;

  searchWrap.append(searchIcon, searchInput, searchClearBtn);

  /* ---- 3. Group Strip ---- */
  const groupStripWrap = document.createElement("div");
  groupStripWrap.className = "sb-group-strip-wrap";

  /* ---- 4. List + Foot ---- */
  const listEl = document.createElement("div");
  listEl.className = "sb-list";

  const footEl = document.createElement("div");
  footEl.className = "sb-foot";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "sb-clear-btn";
  clearBtn.textContent = "清空历史文件";
  clearBtn.onclick = () => opts.onClearRecent();
  footEl.appendChild(clearBtn);

  containerEl.append(subheadEl, searchWrap, groupStripWrap, listEl, footEl);

  function destroyGroupStrip(): void {
    if (groupStripHandle) {
      groupStripHandle.destroy();
      groupStripHandle = null;
    }
    groupStripWrap.innerHTML = "";
  }

  function renderGroupStrip(): void {
    destroyGroupStrip();
    if (itemsList.length === 0 && groupsList.length === 0) {
      setSidebarElHidden(groupStripWrap, true);
      return;
    }
    setSidebarElHidden(groupStripWrap, false);
    selectedGroupId = resolveEffectiveGroupFilter(selectedGroupId, groupsList);
    groupStripHandle = createGroupStrip({
      groups: groupsList,
      items: itemsList,
      selectedGroupId,
      compact: true,
      onSelect: (gid) => {
        selectedGroupId = gid;
        renderGroupStrip();
        renderList();
      },
      onCreateGroup: () => opts.onCreateGroup(),
      onRenameGroup: (group) => opts.onRenameGroup(group),
      onRecolorGroup: (group, color) => opts.onRecolorGroup(group, color),
      onDeleteGroup: (group) => opts.onDeleteGroup(group),
    });
    groupStripWrap.appendChild(groupStripHandle.el);
  }

  function buildFileRow(
    item: RecentItem,
    groupById: Map<string, RecentDocGroup>
  ): HTMLElement {
    const kind = badgeKind(item.kind, item.name);
    const isActive = item.path === syncState.activePath;
    const isOpen = !isActive && syncState.openPaths.has(item.path);
    const isDirty = syncState.dirtyPaths.has(item.path);
    const group = item.groupId ? groupById.get(item.groupId) : undefined;

    const row = document.createElement("div");
    row.className =
      "sb-item-row" +
      (isActive ? " is-active" : "") +
      (isOpen ? " is-open" : "");
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.dataset.path = item.path;
    row.title = item.path;
    row.setAttribute("aria-selected", String(isActive));

    const iconEl = document.createElement("span");
    iconEl.className = `sb-item-icon w-file-icon ${kind}`;
    iconEl.innerHTML = iconForBadgeKind(kind);

    const infoEl = document.createElement("div");
    infoEl.className = "sb-item-info";

    const topEl = document.createElement("div");
    topEl.className = "sb-item-top";

    const nameEl = document.createElement("span");
    nameEl.className = "sb-item-name";
    nameEl.textContent = item.name;
    topEl.appendChild(nameEl);

    if (isDirty) {
      const dirtyEl = document.createElement("span");
      dirtyEl.className = "sb-item-dirty";
      dirtyEl.title = "未保存更改";
      dirtyEl.setAttribute("aria-label", "未保存更改");
      topEl.appendChild(dirtyEl);
    }

    const badgeEl = document.createElement("span");
    badgeEl.className = `w-badge ${kind}`;
    badgeEl.textContent = kind.toUpperCase();
    topEl.appendChild(badgeEl);

    const actionsEl = document.createElement("div");
    actionsEl.className = "sb-item-actions";
    actionsEl.onclick = (e) => e.stopPropagation();

    const splitBtn = makeItemActionBtn(ICONS.splitView, "在右侧分屏打开", () =>
      opts.onOpenFile(item.path, true)
    );
    const groupBtn = makeItemActionBtn(ICONS.tag, "设置分组", (btn) => {
      openMenu(
        btn,
        buildGroupMenuItems(
          item.groupId,
          groupsList,
          (gid) => opts.onSetGroup(item.path, gid),
          opts.onCreateGroup
        ),
        { trigger: btn }
      );
    });
    const revealBtn = makeItemActionBtn(ICONS.reveal, "打开文件所在位置", () =>
      opts.onReveal(item.path)
    );
    const removeBtn = makeItemActionBtn(
      ICONS.close,
      "从历史中移除",
      () => opts.onRemove(item.path),
      { danger: true }
    );

    actionsEl.append(splitBtn, groupBtn, revealBtn, removeBtn);

    const subEl = document.createElement("div");
    subEl.className = "sb-item-sub";
    if (group) {
      subEl.appendChild(createGroupBadgeEl(group));
    }

    const pathEl = document.createElement("span");
    pathEl.className = "sb-item-path";
    pathEl.textContent = formatDir(item.path);
    pathEl.title = item.path;

    const timeEl = document.createElement("span");
    timeEl.className = "sb-item-time";
    timeEl.textContent = formatRelativeTime(item.openedAt);

    subEl.append(pathEl, timeEl);

    infoEl.append(topEl, subEl);
    row.append(iconEl, infoEl, actionsEl);

    row.onclick = (e) => opts.onOpenFile(item.path, e.altKey);
    row.onkeydown = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (e.target !== row && e.target instanceof Element && e.target.closest("button")) {
        return;
      }
      e.preventDefault();
      opts.onOpenFile(item.path, e.altKey);
    };
    row.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      openMenu({ x: e.clientX, y: e.clientY }, [
        {
          label: "打开文件",
          icon: ICONS.file,
          onSelect: () => opts.onOpenFile(item.path, false),
        },
        {
          label: "在右侧分屏打开",
          icon: ICONS.splitView,
          onSelect: () => opts.onOpenFile(item.path, true),
        },
        {
          label: "打开文件所在位置",
          icon: ICONS.reveal,
          onSelect: () => opts.onReveal(item.path),
        },
        {
          label: "复制文件路径",
          icon: ICONS.copy,
          onSelect: () => opts.onCopyPath(item.path),
        },
        {
          label: "归类到分组",
          icon: ICONS.tag,
          children: buildGroupMenuItems(
            item.groupId,
            groupsList,
            (gid) => opts.onSetGroup(item.path, gid),
            opts.onCreateGroup
          ),
        },
        { type: "sep" },
        {
          label: "从最近列表中移除",
          icon: ICONS.trash,
          danger: true,
          onSelect: () => opts.onRemove(item.path),
        },
      ]);
    };

    return row;
  }

  function renderList(): void {
    listEl.innerHTML = "";
    setSidebarElHidden(searchClearBtn, query === "");
    clearBtn.disabled = itemsList.length === 0;

    if (itemsList.length === 0) {
      renderSidebarEmptyState(
        listEl,
        ICONS.file,
        "暂无历史文件",
        "打开文件…",
        opts.onOpenFileDialog
      );
      return;
    }

    const effectiveGroupId = resolveEffectiveGroupFilter(selectedGroupId, groupsList);
    const groupFiltered = filterItemsByGroup(itemsList, effectiveGroupId, groupsList);
    const groupById = new Map(groupsList.map((g) => [g.id, g]));
    const q = query.trim().toLowerCase();
    const filtered = q
      ? groupFiltered.filter((item) => {
          const groupName = item.groupId ? (groupById.get(item.groupId)?.name ?? "") : "";
          const kind = badgeKind(item.kind, item.name);
          return (
            item.name.toLowerCase().includes(q) ||
            item.path.toLowerCase().includes(q) ||
            groupName.toLowerCase().includes(q) ||
            kind.includes(q)
          );
        })
      : groupFiltered;

    if (filtered.length === 0) {
      renderSidebarEmptyState(listEl, ICONS.search, "未找到匹配的文件");
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of filtered) {
      frag.appendChild(buildFileRow(item, groupById));
    }
    listEl.appendChild(frag);
  }

  function renderAll(): void {
    renderGroupStrip();
    renderList();
  }

  searchInput.oninput = () => {
    query = searchInput.value;
    renderList();
  };

  searchClearBtn.onclick = () => {
    query = "";
    searchInput.value = "";
    renderList();
    searchInput.focus();
  };

  renderAll();

  return {
    render(items: RecentItem[], groups: RecentDocGroup[]): void {
      if (destroyed) return;
      itemsList = [...items];
      groupsList = [...groups];
      renderAll();
    },

    syncTabs(state: FolderSidebarSyncState): void {
      if (destroyed) return;
      syncState = {
        activePath: state.activePath,
        openPaths: new Set(state.openPaths),
        dirtyPaths: new Set(state.dirtyPaths),
      };
      renderList();
    },

    focusSearch(): void {
      if (destroyed) return;
      searchInput.focus();
      searchInput.select();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      destroyGroupStrip();
      containerEl.innerHTML = "";
    },
  };
}
