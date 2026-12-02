import type {
  FolderEntry,
  FolderListing,
  RecentFolder,
  RecentFolderGroup,
  SidebarSide,
  WebGroupColor,
} from "./api";
import {
  buildGroupMenuItems,
  createGroupBadgeEl,
  makeItemActionBtn,
  makeSidebarIconBtn,
  renderSidebarEmptyState,
  setSidebarElHidden,
} from "./filesSidebar";
import {
  GROUP_FILTER_ALL,
  createGroupStrip,
  filterItemsByGroup,
  resolveEffectiveGroupFilter,
} from "./groupStrip";
import { badgeKind, formatDir, formatRelativeTime, iconForBadgeKind } from "./recent";
import { ICONS, openMenu, type MenuItem } from "./ui";

export const DEFAULT_SIDEBAR_WIDTH = 248;
export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 480;

export function clampSidebarWidth(w: number): number {
  if (!Number.isFinite(w) || w <= 0) return DEFAULT_SIDEBAR_WIDTH;
  return Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, w)));
}

function matchesEntryQuery(entry: FolderEntry, q: string): boolean {
  return (
    entry.name.toLowerCase().includes(q) ||
    entry.relPath.toLowerCase().includes(q)
  );
}

function filterTreeInternal(entries: FolderEntry[], q: string): FolderEntry[] {
  const out: FolderEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDir) {
      if (matchesEntryQuery(entry, q)) out.push(entry);
      continue;
    }
    const filteredChildren = entry.children ? filterTreeInternal(entry.children, q) : [];
    if (filteredChildren.length > 0) {
      out.push({ ...entry, children: filteredChildren });
      continue;
    }
    if (matchesEntryQuery(entry, q)) {
      out.push({ ...entry, children: entry.children ?? [] });
    }
  }
  return out;
}

export function filterFolderTree(entries: FolderEntry[], query: string): FolderEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return filterTreeInternal(entries, q);
}

function findAncestorsDfs(
  entries: FolderEntry[],
  filePath: string,
  acc: string[],
  seen: Set<FolderEntry>
): boolean {
  for (const entry of entries) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    if (!entry.isDir) {
      if (entry.path === filePath) return true;
      continue;
    }
    if (!entry.children?.length) continue;
    acc.push(entry.path);
    if (findAncestorsDfs(entry.children, filePath, acc, seen)) return true;
    acc.pop();
  }
  return false;
}

export function findAncestorDirs(entries: FolderEntry[], filePath: string): string[] {
  if (!filePath) return [];
  const acc: string[] = [];
  return findAncestorsDfs(entries, filePath, acc, new Set()) ? acc : [];
}

function countTreeFiles(entries: FolderEntry[], seen: Set<FolderEntry>): number {
  let count = 0;
  for (const entry of entries) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    if (!entry.isDir) {
      count += 1;
    } else if (entry.children) {
      count += countTreeFiles(entry.children, seen);
    }
  }
  return count;
}

function collectAllDirPaths(
  entries: FolderEntry[],
  out: Set<string>,
  seen: Set<FolderEntry>
): void {
  for (const entry of entries) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    if (!entry.isDir) continue;
    out.add(entry.path);
    if (entry.children) collectAllDirPaths(entry.children, out, seen);
  }
}

export function collectInitialExpandedDirs(
  entries: FolderEntry[],
  maxAutoExpandFiles = 40
): Set<string> {
  const result = new Set<string>();
  const totalFiles = countTreeFiles(entries, new Set());
  if (totalFiles <= maxAutoExpandFiles) {
    collectAllDirPaths(entries, result, new Set());
    return result;
  }
  if (entries.length <= 8) {
    for (const entry of entries) {
      if (entry.isDir) result.add(entry.path);
    }
  }
  return result;
}

export interface FolderSidebarSyncState {
  activePath: string | null;
  openPaths: Set<string>;
  dirtyPaths: Set<string>;
}

export interface FolderSidebarOpts {
  sidebarEl: HTMLElement;
  hostSidebarEl?: HTMLElement;
  resizerEl: HTMLElement;
  workspaceEl: HTMLElement;
  onOpenFile: (path: string, inSplit?: boolean) => void;
  onOpenFolderDialog: () => void;
  onSelectRecentFolder: (path: string) => void;
  onRefresh: () => void;
  onCloseFolder: () => void;
  onReveal: (path: string, isDir: boolean) => void;
  onCopyPath: (path: string, isDir: boolean) => void;
  onResizeEnd: (width: number) => void;
  onLayoutChange?: () => void;
  onSetFolderGroup?: (path: string, groupId: string) => void;
  onRemoveRecentFolder?: (path: string) => void;
  onClearRecentFolders?: () => void;
  onCreateGroup?: () => void;
  onRenameGroup?: (group: RecentFolderGroup) => void;
  onRecolorGroup?: (group: RecentFolderGroup, color: WebGroupColor) => void;
  onDeleteGroup?: (group: RecentFolderGroup) => void;
}

export interface FolderSidebarHandle {
  setListing(
    listing: FolderListing | null,
    recentFolders: RecentFolder[],
    folderGroups?: RecentFolderGroup[]
  ): void;
  setRecentFolders(
    recentFolders: RecentFolder[],
    folderGroups?: RecentFolderGroup[]
  ): void;
  showOverview(): void;
  setSide(side: SidebarSide): void;
  setWidth(width: number): void;
  setOpen(open: boolean): void;
  syncTabs(state: FolderSidebarSyncState): void;
  focusSearch(): void;
  destroy(): void;
}

export function createFolderSidebar(opts: FolderSidebarOpts): FolderSidebarHandle {
  const { sidebarEl, resizerEl, workspaceEl } = opts;

  let currentListing: FolderListing | null = null;
  let recentFoldersList: RecentFolder[] = [];
  let folderGroupsList: RecentFolderGroup[] = [];
  let viewMode: "overview" | "tree" = "overview";
  let selectedGroupId = GROUP_FILTER_ALL;
  let currentSide: SidebarSide = "left";
  let currentWidth = DEFAULT_SIDEBAR_WIDTH;
  let query = "";
  let expandedDirs = new Set<string>();
  let syncState: FolderSidebarSyncState = {
    activePath: null,
    openPaths: new Set(),
    dirtyPaths: new Set(),
  };
  let groupStripHandle: { el: HTMLElement; destroy: () => void } | null = null;
  let destroyed = false;

  /* ---- Drag state ---- */
  let dragPointerId: number | null = null;
  let dragStartX = 0;
  let dragStartWidth = DEFAULT_SIDEBAR_WIDTH;

  /* ---- DOM skeleton ---- */
  sidebarEl.innerHTML = "";

  const subheadEl = document.createElement("div");
  subheadEl.className = "sb-subhead";

  /* Overview primary button */
  const openFolderBtn = document.createElement("button");
  openFolderBtn.type = "button";
  openFolderBtn.className = "sb-primary-btn";
  openFolderBtn.title = "打开文件夹 (⌥⌘O)";
  openFolderBtn.dataset.tip = "打开文件夹 (⌥⌘O)";

  const openFolderIcon = document.createElement("span");
  openFolderIcon.className = "sb-primary-btn-icon";
  openFolderIcon.innerHTML = ICONS.plus;

  const openFolderLabel = document.createElement("span");
  openFolderLabel.textContent = "打开文件夹 (⌥⌘O)";
  openFolderBtn.append(openFolderIcon, openFolderLabel);
  openFolderBtn.onclick = () => opts.onOpenFolderDialog();

  /* Tree controls */
  const backBtn = makeSidebarIconBtn(
    ICONS.chevronLeft,
    "返回文件夹列表",
    () => showOverviewInternal(),
    "sb-back-btn"
  );

  const folderBtn = document.createElement("button");
  folderBtn.type = "button";
  folderBtn.className = "fs-folder-btn";
  folderBtn.title = "切换文件夹";
  folderBtn.dataset.tip = "切换文件夹";
  folderBtn.setAttribute("aria-label", "切换文件夹");

  const folderBtnIcon = document.createElement("span");
  folderBtnIcon.className = "fs-folder-btn-icon";
  folderBtnIcon.innerHTML = ICONS.folderOpen;

  const folderNameEl = document.createElement("span");
  folderNameEl.className = "fs-folder-name";
  folderNameEl.textContent = "未打开文件夹";

  const folderChevron = document.createElement("span");
  folderChevron.className = "fs-folder-chevron";
  folderChevron.innerHTML = ICONS.chevronDown;

  folderBtn.append(folderBtnIcon, folderNameEl, folderChevron);

  const treeActionsEl = document.createElement("div");
  treeActionsEl.className = "sb-subhead-actions";
  const refreshBtn = makeSidebarIconBtn(ICONS.refresh, "刷新文件夹", () => opts.onRefresh());
  treeActionsEl.appendChild(refreshBtn);

  subheadEl.append(openFolderBtn, backBtn, folderBtn, treeActionsEl);

  /* Shared search */
  const searchWrap = document.createElement("div");
  searchWrap.className = "fs-search-wrap";

  const searchIcon = document.createElement("span");
  searchIcon.className = "fs-search-icon";
  searchIcon.innerHTML = ICONS.search;

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "fs-search-input";
  searchInput.placeholder = "搜索文件夹名、路径或分组…";
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;
  searchInput.setAttribute("aria-label", "搜索文件夹");

  const searchClearBtn = document.createElement("button");
  searchClearBtn.type = "button";
  searchClearBtn.className = "fs-search-clear";
  searchClearBtn.setAttribute("aria-label", "清除搜索");
  searchClearBtn.innerHTML = ICONS.close;

  const countEl = document.createElement("span");
  countEl.className = "fs-count";

  searchWrap.append(searchIcon, searchInput, searchClearBtn, countEl);

  /* Overview elements */
  const groupStripWrap = document.createElement("div");
  groupStripWrap.className = "sb-group-strip-wrap";

  const overviewListEl = document.createElement("div");
  overviewListEl.className = "sb-list";

  const footEl = document.createElement("div");
  footEl.className = "sb-foot";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "sb-clear-btn";
  clearBtn.textContent = "清空历史文件夹";
  clearBtn.onclick = () => opts.onClearRecentFolders?.();
  footEl.appendChild(clearBtn);

  /* Tree elements */
  const truncBanner = document.createElement("div");
  truncBanner.className = "fs-trunc-banner";

  const treeEl = document.createElement("div");
  treeEl.className = "fs-tree";
  treeEl.setAttribute("role", "tree");

  sidebarEl.append(
    subheadEl,
    searchWrap,
    groupStripWrap,
    overviewListEl,
    footEl,
    truncBanner,
    treeEl
  );

  function destroyGroupStrip(): void {
    if (groupStripHandle) {
      groupStripHandle.destroy();
      groupStripHandle = null;
    }
    groupStripWrap.innerHTML = "";
  }

  function showOverviewInternal(): void {
    viewMode = "overview";
    query = "";
    searchInput.value = "";
    renderAll();
  }

  function enterFolderFromOverview(folderPath: string): void {
    if (currentListing && folderPath === currentListing.path) {
      viewMode = "tree";
      query = "";
      searchInput.value = "";
      renderAll();
      scrollActiveIntoView();
      return;
    }
    opts.onSelectRecentFolder(folderPath);
  }

  /* ---- Rendering ---- */
  function renderHeader(): void {
    const isOverview = viewMode === "overview";
    const hasListing = currentListing !== null;

    setSidebarElHidden(openFolderBtn, !isOverview);
    setSidebarElHidden(backBtn, isOverview);
    setSidebarElHidden(folderBtn, isOverview);
    setSidebarElHidden(treeActionsEl, isOverview);

    folderNameEl.textContent = currentListing ? currentListing.name : "未打开文件夹";
    folderBtn.title = currentListing ? `${currentListing.path}\n切换文件夹` : "切换文件夹";
    refreshBtn.disabled = !hasListing;

    searchInput.placeholder = isOverview
      ? "搜索文件夹名、路径或分组…"
      : "搜索文档…";
    searchInput.setAttribute("aria-label", isOverview ? "搜索文件夹" : "搜索文档");
    setSidebarElHidden(searchClearBtn, query === "");
    setSidebarElHidden(countEl, isOverview || !hasListing);

    if (!isOverview && currentListing) {
      countEl.textContent = currentListing.truncated
        ? `${currentListing.fileCount}+`
        : String(currentListing.fileCount);
    } else {
      countEl.textContent = "";
    }

    const showTrunc = !isOverview && Boolean(currentListing?.truncated);
    setSidebarElHidden(truncBanner, !showTrunc);
    truncBanner.textContent =
      showTrunc && currentListing
        ? `文件较多，仅展示前 ${currentListing.fileCount} 个支持文档`
        : "";
  }

  function renderGroupStrip(): void {
    destroyGroupStrip();
    if (viewMode !== "overview") {
      setSidebarElHidden(groupStripWrap, true);
      return;
    }
    if (recentFoldersList.length === 0 && folderGroupsList.length === 0) {
      setSidebarElHidden(groupStripWrap, true);
      return;
    }
    setSidebarElHidden(groupStripWrap, false);
    selectedGroupId = resolveEffectiveGroupFilter(selectedGroupId, folderGroupsList);
    groupStripHandle = createGroupStrip({
      groups: folderGroupsList,
      items: recentFoldersList,
      selectedGroupId,
      compact: true,
      onSelect: (gid) => {
        selectedGroupId = gid;
        renderGroupStrip();
        renderOverviewList();
      },
      onCreateGroup: opts.onCreateGroup,
      onRenameGroup: opts.onRenameGroup,
      onRecolorGroup: opts.onRecolorGroup,
      onDeleteGroup: opts.onDeleteGroup,
    });
    groupStripWrap.appendChild(groupStripHandle.el);
  }

  function buildFolderRow(
    rf: RecentFolder,
    groupById: Map<string, RecentFolderGroup>
  ): HTMLElement {
    const isActive = rf.path === currentListing?.path;
    const group = rf.groupId ? groupById.get(rf.groupId) : undefined;

    const row = document.createElement("div");
    row.className = "sb-item-row" + (isActive ? " is-active" : "");
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.dataset.path = rf.path;
    row.title = rf.path;
    row.setAttribute("aria-selected", String(isActive));

    const iconEl = document.createElement("span");
    iconEl.className = "sb-item-icon w-file-icon folder";
    iconEl.innerHTML = isActive ? ICONS.folderOpen : ICONS.folder;

    const infoEl = document.createElement("div");
    infoEl.className = "sb-item-info";

    const topEl = document.createElement("div");
    topEl.className = "sb-item-top";

    const nameEl = document.createElement("span");
    nameEl.className = "sb-item-name";
    nameEl.textContent = rf.name;
    topEl.appendChild(nameEl);

    if (isActive) {
      const openTag = document.createElement("span");
      openTag.className = "recent-open-tag";
      openTag.textContent = "已打开";
      topEl.appendChild(openTag);
    }

    const badgeEl = document.createElement("span");
    badgeEl.className = "w-badge folder";
    badgeEl.textContent = "FOLDER";
    topEl.appendChild(badgeEl);

    const actionsEl = document.createElement("div");
    actionsEl.className = "sb-item-actions";
    actionsEl.onclick = (e) => e.stopPropagation();

    const groupBtn = makeItemActionBtn(ICONS.tag, "设置分组", (btn) => {
      openMenu(
        btn,
        buildGroupMenuItems(
          rf.groupId,
          folderGroupsList,
          (gid) => opts.onSetFolderGroup?.(rf.path, gid),
          opts.onCreateGroup
        ),
        { trigger: btn }
      );
    });
    const revealBtn = makeItemActionBtn(ICONS.reveal, "在 Finder 中显示", () =>
      opts.onReveal(rf.path, true)
    );
    const removeBtn = makeItemActionBtn(
      ICONS.close,
      "从历史中移除",
      () => opts.onRemoveRecentFolder?.(rf.path),
      { danger: true }
    );

    actionsEl.append(groupBtn, revealBtn, removeBtn);

    const subEl = document.createElement("div");
    subEl.className = "sb-item-sub";
    if (group) {
      subEl.appendChild(createGroupBadgeEl(group));
    }

    const pathEl = document.createElement("span");
    pathEl.className = "sb-item-path";
    pathEl.textContent = formatDir(rf.path);
    pathEl.title = rf.path;

    const timeEl = document.createElement("span");
    timeEl.className = "sb-item-time";
    timeEl.textContent = formatRelativeTime(rf.openedAt);

    subEl.append(pathEl, timeEl);

    infoEl.append(topEl, subEl);
    row.append(iconEl, infoEl, actionsEl);

    row.onclick = () => enterFolderFromOverview(rf.path);
    row.onkeydown = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (e.target !== row && e.target instanceof Element && e.target.closest("button")) {
        return;
      }
      e.preventDefault();
      enterFolderFromOverview(rf.path);
    };
    row.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      openMenu({ x: e.clientX, y: e.clientY }, [
        {
          label: "打开文件夹",
          icon: ICONS.folderOpen,
          onSelect: () => enterFolderFromOverview(rf.path),
        },
        {
          label: "在 Finder 中显示",
          icon: ICONS.reveal,
          onSelect: () => opts.onReveal(rf.path, true),
        },
        {
          label: "复制文件夹路径",
          icon: ICONS.copy,
          onSelect: () => opts.onCopyPath(rf.path, true),
        },
        {
          label: "归类到分组",
          icon: ICONS.tag,
          children: buildGroupMenuItems(
            rf.groupId,
            folderGroupsList,
            (gid) => opts.onSetFolderGroup?.(rf.path, gid),
            opts.onCreateGroup
          ),
        },
        { type: "sep" },
        {
          label: "从最近列表中移除",
          icon: ICONS.trash,
          danger: true,
          onSelect: () => opts.onRemoveRecentFolder?.(rf.path),
        },
      ]);
    };

    return row;
  }

  function renderOverviewList(): void {
    overviewListEl.innerHTML = "";
    clearBtn.disabled = recentFoldersList.length === 0;

    if (recentFoldersList.length === 0) {
      renderSidebarEmptyState(
        overviewListEl,
        ICONS.folderOpen,
        "暂无历史文件夹",
        "打开文件夹…",
        opts.onOpenFolderDialog
      );
      return;
    }

    const effectiveGroupId = resolveEffectiveGroupFilter(selectedGroupId, folderGroupsList);
    const groupFiltered = filterItemsByGroup(
      recentFoldersList,
      effectiveGroupId,
      folderGroupsList
    );
    const groupById = new Map(folderGroupsList.map((g) => [g.id, g]));
    const q = query.trim().toLowerCase();
    const filtered = q
      ? groupFiltered.filter((rf) => {
          const groupName = rf.groupId ? (groupById.get(rf.groupId)?.name ?? "") : "";
          return (
            rf.name.toLowerCase().includes(q) ||
            rf.path.toLowerCase().includes(q) ||
            groupName.toLowerCase().includes(q)
          );
        })
      : groupFiltered;

    if (filtered.length === 0) {
      renderSidebarEmptyState(overviewListEl, ICONS.search, "未找到匹配的文件夹");
      return;
    }

    const frag = document.createDocumentFragment();
    for (const rf of filtered) {
      frag.appendChild(buildFolderRow(rf, groupById));
    }
    overviewListEl.appendChild(frag);
  }

  function toggleDir(dirPath: string): void {
    if (expandedDirs.has(dirPath)) expandedDirs.delete(dirPath);
    else expandedDirs.add(dirPath);
    renderTree();
  }

  function renderDirRow(entry: FolderEntry, depth: number, isSearching: boolean): void {
    const expanded = isSearching || expandedDirs.has(entry.path);
    const row = document.createElement("div");
    row.className = "fs-row fs-dir" + (expanded ? " is-expanded" : "");
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-expanded", String(expanded));
    row.title = entry.path;
    row.style.setProperty("--fs-depth", String(depth));
    row.style.paddingLeft = `${10 + depth * 14}px`;

    const chev = document.createElement("span");
    chev.className = "fs-chevron";
    chev.innerHTML = ICONS.chevronRight;

    const icon = document.createElement("span");
    icon.className = "fs-dir-icon";
    icon.innerHTML = expanded ? ICONS.folderOpen : ICONS.folder;

    const label = document.createElement("span");
    label.className = "fs-label";
    label.textContent = entry.name;

    row.append(chev, icon, label);

    row.onclick = () => {
      if (!isSearching) toggleDir(entry.path);
    };

    row.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const items: MenuItem[] = [];
      if (!isSearching) {
        items.push({
          label: expanded ? "折叠" : "展开",
          icon: expanded ? ICONS.folder : ICONS.folderOpen,
          onSelect: () => toggleDir(entry.path),
        });
      }
      items.push(
        {
          label: "在 Finder 中显示",
          icon: ICONS.reveal,
          onSelect: () => opts.onReveal(entry.path, true),
        },
        {
          label: "复制文件夹路径",
          icon: ICONS.copy,
          onSelect: () => opts.onCopyPath(entry.path, true),
        }
      );
      openMenu({ x: e.clientX, y: e.clientY }, items);
    };

    treeEl.appendChild(row);

    if (expanded && entry.children?.length) {
      renderEntries(entry.children, depth + 1, isSearching);
    }
  }

  function renderFileRow(entry: FolderEntry, depth: number): void {
    const kind = badgeKind(entry.kind || "", entry.name);
    const isActive = entry.path === syncState.activePath;
    const isOpen = syncState.openPaths.has(entry.path);
    const isDirty = syncState.dirtyPaths.has(entry.path);

    const row = document.createElement("div");
    row.className =
      "fs-row fs-file" +
      (isActive ? " is-active" : "") +
      (isOpen ? " is-open" : "") +
      (isDirty ? " is-dirty" : "");
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-selected", String(isActive));
    row.dataset.path = entry.path;
    row.title = entry.path;
    row.style.setProperty("--fs-depth", String(depth));
    row.style.paddingLeft = `${10 + depth * 14}px`;

    const icon = document.createElement("span");
    icon.className = `fs-file-icon ${kind}`;
    icon.innerHTML = iconForBadgeKind(kind);

    const label = document.createElement("span");
    label.className = "fs-label";
    label.textContent = entry.name;

    const dot = document.createElement("span");
    dot.className = "fs-status-dot";

    const badge = document.createElement("span");
    badge.className = "fs-ext-badge";
    badge.textContent = kind.toUpperCase();

    row.append(icon, label, dot, badge);

    row.onclick = () => opts.onOpenFile(entry.path, false);
    row.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      openMenu({ x: e.clientX, y: e.clientY }, [
        {
          label: "打开",
          icon: ICONS.file,
          onSelect: () => opts.onOpenFile(entry.path, false),
        },
        {
          label: "在分屏中打开",
          icon: ICONS.split,
          onSelect: () => opts.onOpenFile(entry.path, true),
        },
        { type: "sep" },
        {
          label: "在 Finder 中显示",
          icon: ICONS.reveal,
          onSelect: () => opts.onReveal(entry.path, false),
        },
        {
          label: "复制文件路径",
          icon: ICONS.copy,
          onSelect: () => opts.onCopyPath(entry.path, false),
        },
      ]);
    };

    treeEl.appendChild(row);
  }

  function renderEntries(entries: FolderEntry[], depth: number, isSearching: boolean): void {
    for (const entry of entries) {
      if (entry.isDir) renderDirRow(entry, depth, isSearching);
      else renderFileRow(entry, depth);
    }
  }

  function renderTree(): void {
    treeEl.innerHTML = "";
    if (!currentListing) {
      renderSidebarEmptyState(
        treeEl,
        ICONS.folderOpen,
        "未打开文件夹",
        "打开文件夹…",
        opts.onOpenFolderDialog
      );
      return;
    }
    if (currentListing.entries.length === 0) {
      renderSidebarEmptyState(treeEl, ICONS.folder, "此文件夹中没有支持的文档");
      return;
    }

    const isSearching = query.trim() !== "";
    const filtered = filterFolderTree(currentListing.entries, query);
    if (isSearching && filtered.length === 0) {
      renderSidebarEmptyState(treeEl, ICONS.search, "未找到匹配的文档");
      return;
    }
    renderEntries(filtered, 0, isSearching);
  }

  function renderAll(): void {
    const isOverview = viewMode === "overview";
    renderHeader();
    setSidebarElHidden(overviewListEl, !isOverview);
    setSidebarElHidden(footEl, !isOverview);
    setSidebarElHidden(treeEl, isOverview);
    renderGroupStrip();
    if (isOverview) {
      renderOverviewList();
    } else {
      renderTree();
    }
  }

  function scrollActiveIntoView(): void {
    if (viewMode !== "tree" || !syncState.activePath) return;
    const rows = treeEl.querySelectorAll<HTMLElement>(".fs-file");
    for (const row of rows) {
      if (row.dataset.path === syncState.activePath) {
        row.scrollIntoView({ block: "nearest" });
        break;
      }
    }
  }

  /* ---- Folder switcher menu ---- */
  folderBtn.onclick = () => {
    const items: MenuItem[] = [
      {
        label: "打开其他文件夹…",
        icon: ICONS.folder,
        onSelect: () => opts.onOpenFolderDialog(),
      },
    ];
    if (currentListing) {
      const listingPath = currentListing.path;
      items.push({
        label: "在 Finder 中显示",
        icon: ICONS.reveal,
        onSelect: () => opts.onReveal(listingPath, true),
      });
    }
    const others = recentFoldersList.filter((rf) => rf.path !== currentListing?.path);
    if (others.length > 0) {
      items.push({ type: "sep" });
      for (const rf of others) {
        items.push({
          label: rf.name,
          title: rf.path,
          icon: ICONS.folder,
          onSelect: () => opts.onSelectRecentFolder(rf.path),
        });
      }
    }
    if (currentListing) {
      items.push(
        { type: "sep" },
        {
          label: "返回文件夹列表",
          icon: ICONS.chevronLeft,
          onSelect: () => showOverviewInternal(),
        },
        {
          label: "关闭文件夹",
          icon: ICONS.close,
          onSelect: () => opts.onCloseFolder(),
        }
      );
    }
    openMenu(folderBtn, items, { trigger: folderBtn, tag: "folder-switcher" });
  };

  /* ---- Search events ---- */
  function renderCurrentBody(): void {
    renderHeader();
    if (viewMode === "overview") {
      renderOverviewList();
    } else {
      renderTree();
    }
  }

  searchInput.oninput = () => {
    query = searchInput.value;
    renderCurrentBody();
  };

  searchClearBtn.onclick = () => {
    query = "";
    searchInput.value = "";
    renderCurrentBody();
    searchInput.focus();
  };

  /* ---- Resizer drag ---- */
  function finishResize(): void {
    if (dragPointerId === null) return;
    const pid = dragPointerId;
    dragPointerId = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerCancel);
    window.removeEventListener("keydown", onDragKeyDown, true);
    window.removeEventListener("blur", onWindowBlur);
    resizerEl.classList.remove("dragging");
    document.body.classList.remove("fs-resizing");
    try {
      if (resizerEl.hasPointerCapture?.(pid)) {
        resizerEl.releasePointerCapture(pid);
      }
    } catch {
      // Ignore release errors on synthetic or detached pointers
    }
    opts.onResizeEnd(currentWidth);
    opts.onLayoutChange?.();
  }

  function onPointerMove(e: PointerEvent): void {
    if (dragPointerId === null || e.pointerId !== dragPointerId) return;
    const delta = currentSide === "right" ? dragStartX - e.clientX : e.clientX - dragStartX;
    const w = clampSidebarWidth(dragStartWidth + delta);
    currentWidth = w;
    workspaceEl.style.setProperty("--folder-sidebar-w", `${w}px`);
    opts.onLayoutChange?.();
  }

  function onPointerUp(e: PointerEvent): void {
    if (e.pointerId !== dragPointerId) return;
    finishResize();
  }

  function onPointerCancel(e: PointerEvent): void {
    if (e.pointerId !== dragPointerId) return;
    finishResize();
  }

  function onDragKeyDown(e: KeyboardEvent): void {
    if (dragPointerId === null || e.key !== "Escape") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    finishResize();
  }

  function onWindowBlur(): void {
    finishResize();
  }

  function onResizerPointerDown(e: PointerEvent): void {
    if (destroyed || e.button !== 0) return;
    e.preventDefault();
    dragPointerId = e.pointerId;
    dragStartX = e.clientX;
    const measureEl = opts.hostSidebarEl ?? sidebarEl;
    const rectW = measureEl.getBoundingClientRect().width;
    dragStartWidth = clampSidebarWidth(rectW > 0 ? rectW : currentWidth);
    resizerEl.classList.add("dragging");
    document.body.classList.add("fs-resizing");
    try {
      resizerEl.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture errors
    }
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onDragKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
  }

  resizerEl.addEventListener("pointerdown", onResizerPointerDown);

  /* ---- Initial render ---- */
  workspaceEl.style.setProperty("--folder-sidebar-w", `${currentWidth}px`);
  renderAll();

  return {
    setListing(
      listing: FolderListing | null,
      recentFolders: RecentFolder[],
      folderGroups?: RecentFolderGroup[]
    ): void {
      if (destroyed) return;
      const prevPath = currentListing?.path ?? null;
      const nextPath = listing?.path ?? null;
      const wasOverview = viewMode === "overview";
      currentListing = listing;
      recentFoldersList = [...recentFolders];
      if (folderGroups !== undefined) {
        folderGroupsList = [...folderGroups];
      }

      if (!listing) {
        expandedDirs = new Set();
        viewMode = "overview";
        query = "";
        searchInput.value = "";
      } else {
        viewMode = "tree";
        if (nextPath !== prevPath) {
          expandedDirs = collectInitialExpandedDirs(listing.entries);
          query = "";
          searchInput.value = "";
          if (syncState.activePath) {
            for (const dir of findAncestorDirs(listing.entries, syncState.activePath)) {
              expandedDirs.add(dir);
            }
          }
        } else if (wasOverview) {
          query = "";
          searchInput.value = "";
        }
      }

      renderAll();
    },

    setRecentFolders(
      recentFolders: RecentFolder[],
      folderGroups?: RecentFolderGroup[]
    ): void {
      if (destroyed) return;
      recentFoldersList = [...recentFolders];
      if (folderGroups !== undefined) {
        folderGroupsList = [...folderGroups];
      }
      if (viewMode === "overview") {
        renderAll();
      }
    },

    showOverview(): void {
      if (destroyed) return;
      showOverviewInternal();
    },

    setSide(side: SidebarSide): void {
      if (destroyed) return;
      currentSide = side;
      sidebarEl.dataset.side = side;
      if (opts.hostSidebarEl) {
        opts.hostSidebarEl.dataset.side = side;
      }
    },

    setWidth(width: number): void {
      if (destroyed) return;
      currentWidth = clampSidebarWidth(width);
      workspaceEl.style.setProperty("--folder-sidebar-w", `${currentWidth}px`);
    },

    setOpen(open: boolean): void {
      if (destroyed) return;
      (opts.hostSidebarEl ?? sidebarEl).classList.toggle("hidden", !open);
      resizerEl.classList.toggle("hidden", !open);
    },

    syncTabs(state: FolderSidebarSyncState): void {
      if (destroyed) return;
      const prevActive = syncState.activePath;
      syncState = {
        activePath: state.activePath,
        openPaths: new Set(state.openPaths),
        dirtyPaths: new Set(state.dirtyPaths),
      };
      const newlyActivated =
        syncState.activePath !== null && syncState.activePath !== prevActive;

      if (newlyActivated && currentListing && syncState.activePath) {
        for (const dir of findAncestorDirs(currentListing.entries, syncState.activePath)) {
          expandedDirs.add(dir);
        }
      }

      if (viewMode === "tree") {
        renderTree();
        if (newlyActivated) scrollActiveIntoView();
      }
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
      finishResize();
      resizerEl.removeEventListener("pointerdown", onResizerPointerDown);
      sidebarEl.innerHTML = "";
    },
  };
}
