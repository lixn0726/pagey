import type { FolderEntry, FolderListing, RecentFolder, SidebarSide } from "./api";
import { badgeKind, iconForBadgeKind } from "./recent";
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
  resizerEl: HTMLElement;
  workspaceEl: HTMLElement;
  onOpenFile: (path: string, inSplit?: boolean) => void;
  onOpenFolderDialog: () => void;
  onSelectRecentFolder: (path: string) => void;
  onRefresh: () => void;
  onCloseFolder: () => void;
  onCloseSidebar: () => void;
  onToggleSide: () => void;
  onReveal: (path: string, isDir: boolean) => void;
  onCopyPath: (path: string, isDir: boolean) => void;
  onResizeEnd: (width: number) => void;
  onLayoutChange?: () => void;
}

export interface FolderSidebarHandle {
  setListing(listing: FolderListing | null, recentFolders: RecentFolder[]): void;
  setRecentFolders(recentFolders: RecentFolder[]): void;
  setSide(side: SidebarSide): void;
  setWidth(width: number): void;
  setOpen(open: boolean): void;
  syncTabs(state: FolderSidebarSyncState): void;
  focusSearch(): void;
  destroy(): void;
}

function makeIconBtn(iconSvg: string, tip: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "fs-icon-btn";
  btn.title = tip;
  btn.dataset.tip = tip;
  btn.setAttribute("aria-label", tip);
  btn.innerHTML = iconSvg;
  btn.onclick = onClick;
  return btn;
}

function setHidden(el: HTMLElement, hidden: boolean): void {
  el.classList.toggle("hidden", hidden);
  el.hidden = hidden;
}

export function createFolderSidebar(opts: FolderSidebarOpts): FolderSidebarHandle {
  const { sidebarEl, resizerEl, workspaceEl } = opts;

  let currentListing: FolderListing | null = null;
  let recentFoldersList: RecentFolder[] = [];
  let currentSide: SidebarSide = "left";
  let currentWidth = DEFAULT_SIDEBAR_WIDTH;
  let query = "";
  let expandedDirs = new Set<string>();
  let syncState: FolderSidebarSyncState = {
    activePath: null,
    openPaths: new Set(),
    dirtyPaths: new Set(),
  };
  let destroyed = false;

  /* ---- Drag state ---- */
  let dragPointerId: number | null = null;
  let dragStartX = 0;
  let dragStartWidth = DEFAULT_SIDEBAR_WIDTH;

  /* ---- DOM skeleton ---- */
  sidebarEl.innerHTML = "";

  const headEl = document.createElement("div");
  headEl.className = "fs-head";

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

  const actionsEl = document.createElement("div");
  actionsEl.className = "fs-head-actions";

  const refreshBtn = makeIconBtn(ICONS.refresh, "刷新文件夹", () => opts.onRefresh());
  const toggleSideBtn = makeIconBtn(ICONS.sidebarRight, "移至右侧", () => opts.onToggleSide());
  const closeBtn = makeIconBtn(ICONS.close, "收起侧边栏 (⌘\\)", () => opts.onCloseSidebar());
  actionsEl.append(refreshBtn, toggleSideBtn, closeBtn);
  headEl.append(folderBtn, actionsEl);

  const searchWrap = document.createElement("div");
  searchWrap.className = "fs-search-wrap";

  const searchIcon = document.createElement("span");
  searchIcon.className = "fs-search-icon";
  searchIcon.innerHTML = ICONS.search;

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "fs-search-input";
  searchInput.placeholder = "搜索文档…";
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;
  searchInput.setAttribute("aria-label", "搜索文档");

  const searchClearBtn = document.createElement("button");
  searchClearBtn.type = "button";
  searchClearBtn.className = "fs-search-clear";
  searchClearBtn.setAttribute("aria-label", "清除搜索");
  searchClearBtn.innerHTML = ICONS.close;

  const countEl = document.createElement("span");
  countEl.className = "fs-count";

  searchWrap.append(searchIcon, searchInput, searchClearBtn, countEl);

  const truncBanner = document.createElement("div");
  truncBanner.className = "fs-trunc-banner";

  const treeEl = document.createElement("div");
  treeEl.className = "fs-tree";
  treeEl.setAttribute("role", "tree");

  sidebarEl.append(headEl, searchWrap, truncBanner, treeEl);

  /* ---- Rendering ---- */
  function renderHeader(): void {
    const hasListing = currentListing !== null;
    folderNameEl.textContent = currentListing ? currentListing.name : "未打开文件夹";
    folderBtn.title = currentListing ? `${currentListing.path}\n切换文件夹` : "切换文件夹";
    refreshBtn.disabled = !hasListing;
    setHidden(searchClearBtn, query === "");
    setHidden(countEl, !hasListing);
    if (currentListing) {
      countEl.textContent = currentListing.truncated
        ? `${currentListing.fileCount}+`
        : String(currentListing.fileCount);
    } else {
      countEl.textContent = "";
    }

    const showTrunc = Boolean(currentListing?.truncated);
    setHidden(truncBanner, !showTrunc);
    truncBanner.textContent = showTrunc && currentListing
      ? `文件较多，仅展示前 ${currentListing.fileCount} 个支持文档`
      : "";
  }

  function renderEmptyState(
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

    treeEl.appendChild(empty);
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
      renderEmptyState(ICONS.folderOpen, "未打开文件夹", "打开文件夹…", opts.onOpenFolderDialog);
      return;
    }
    if (currentListing.entries.length === 0) {
      renderEmptyState(ICONS.folder, "此文件夹中没有支持的文档");
      return;
    }

    const isSearching = query.trim() !== "";
    const filtered = filterFolderTree(currentListing.entries, query);
    if (isSearching && filtered.length === 0) {
      renderEmptyState(ICONS.search, "未找到匹配的文档");
      return;
    }
    renderEntries(filtered, 0, isSearching);
  }

  function renderAll(): void {
    renderHeader();
    renderTree();
  }

  function scrollActiveIntoView(): void {
    if (!syncState.activePath) return;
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
          label: "关闭文件夹",
          icon: ICONS.close,
          onSelect: () => opts.onCloseFolder(),
        }
      );
    }
    openMenu(folderBtn, items, { trigger: folderBtn, tag: "folder-switcher" });
  };

  /* ---- Search events ---- */
  searchInput.oninput = () => {
    query = searchInput.value;
    renderHeader();
    renderTree();
  };

  searchClearBtn.onclick = () => {
    query = "";
    searchInput.value = "";
    renderHeader();
    renderTree();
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
    const rectW = sidebarEl.getBoundingClientRect().width;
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
    setListing(listing: FolderListing | null, recentFolders: RecentFolder[]): void {
      if (destroyed) return;
      const prevPath = currentListing?.path ?? null;
      const nextPath = listing?.path ?? null;
      currentListing = listing;
      recentFoldersList = [...recentFolders];

      if (!listing) {
        expandedDirs = new Set();
        query = "";
        searchInput.value = "";
      } else if (nextPath !== prevPath) {
        expandedDirs = collectInitialExpandedDirs(listing.entries);
        query = "";
        searchInput.value = "";
        if (syncState.activePath) {
          for (const dir of findAncestorDirs(listing.entries, syncState.activePath)) {
            expandedDirs.add(dir);
          }
        }
      }

      renderAll();
    },

    setRecentFolders(recentFolders: RecentFolder[]): void {
      if (destroyed) return;
      recentFoldersList = [...recentFolders];
    },

    setSide(side: SidebarSide): void {
      if (destroyed) return;
      currentSide = side;
      sidebarEl.dataset.side = side;
      const tip = side === "left" ? "移至右侧" : "移至左侧";
      toggleSideBtn.innerHTML = side === "left" ? ICONS.sidebarRight : ICONS.sidebarLeft;
      toggleSideBtn.title = tip;
      toggleSideBtn.dataset.tip = tip;
      toggleSideBtn.setAttribute("aria-label", tip);
    },

    setWidth(width: number): void {
      if (destroyed) return;
      currentWidth = clampSidebarWidth(width);
      workspaceEl.style.setProperty("--folder-sidebar-w", `${currentWidth}px`);
    },

    setOpen(open: boolean): void {
      if (destroyed) return;
      sidebarEl.classList.toggle("hidden", !open);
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

      renderTree();
      if (newlyActivated) scrollActiveIntoView();
    },

    focusSearch(): void {
      if (destroyed) return;
      searchInput.focus();
      searchInput.select();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      finishResize();
      resizerEl.removeEventListener("pointerdown", onResizerPointerDown);
      sidebarEl.innerHTML = "";
    },
  };
}
