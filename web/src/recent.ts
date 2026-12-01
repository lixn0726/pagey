import type {
  RecentDocGroup,
  RecentFolder,
  RecentFolderGroup,
  RecentItem,
  WebDocGroup,
  WebDocItem,
  WebGroupColor,
} from "./api";
import {
  GROUP_FILTER_ALL,
  createGroupStrip,
  filterItemsByGroup,
  resolveEffectiveGroupFilter,
} from "./groupStrip";
import { ICONS, closePopovers, openMenu, openPopover, type MenuItem } from "./ui";
import {
  WEB_PROVIDERS,
  displayWebDocTitle,
  formatWebUrlHost,
  normalizeInputWebUrl,
} from "./webDocs";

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

export function iconForBadgeKind(kind: BadgeKind): string {
  if (kind === "md") return ICONS.md;
  if (kind === "docx") return ICONS.doc;
  if (kind === "xlsx" || kind === "csv") return ICONS.sheet;
  return ICONS.codeFile;
}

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
  folders: RecentFolder[];
  webDocs?: WebDocItem[];
  docGroups?: RecentDocGroup[];
  folderGroups?: RecentFolderGroup[];
  webGroups?: WebDocGroup[];
  currentPath?: string;
  currentFolderPath?: string;
  currentWebUrl?: string;
  openPaths?: Set<string>;
  openWebUrls?: Set<string>;
  inEditor: boolean;
  autoFocus?: boolean;
  onOpen: (path: string) => void;
  onOpenFolder: (path: string) => void;
  onOpenWebDoc?: (url: string) => void;
  onReveal?: (path: string) => void;
  onRevealFolder?: (path: string) => void;
  onOpenExternalWebDoc?: (url: string) => void;
  onRemove: (path: string) => Promise<RecentItem[]>;
  onRemoveFolder: (path: string) => Promise<RecentFolder[]>;
  onRemoveWebDoc?: (id: string) => Promise<WebDocItem[]>;
  onClear: () => Promise<RecentItem[]>;
  onClearFolders: () => Promise<RecentFolder[]>;
  onClearWebHistory?: () => Promise<WebDocItem[]>;
  onOpenDialog: () => void;
  onOpenFolderDialog: () => void;
  onOpenWebUrlDialog?: () => void;
  onSetRecentGroup?: (path: string, groupId: string) => Promise<RecentItem[]>;
  onSetRecentFolderGroup?: (path: string, groupId: string) => Promise<RecentFolder[]>;
  onCreateGroup?: (scope: "files" | "folders" | "web") => Promise<WebDocGroup[] | void> | void;
  onRenameGroup?: (
    scope: "files" | "folders" | "web",
    group: WebDocGroup
  ) => Promise<WebDocGroup[] | void> | void;
  onRecolorGroup?: (
    scope: "files" | "folders" | "web",
    group: WebDocGroup,
    color: WebGroupColor
  ) => Promise<WebDocGroup[] | void> | void;
  onDeleteGroup?: (
    scope: "files" | "folders" | "web",
    group: WebDocGroup
  ) => Promise<{ groups: WebDocGroup[]; items?: RecentItem[]; folders?: RecentFolder[] } | void> | void;
  onClose?: () => void;
}

const ACTION_BTN_SELECTOR =
  "button.recent-item-reveal, button.recent-item-del, button.recent-pop-clear, button.recent-pop-tab, button.recent-search-clear, button.recent-empty-btn, button.group-pill, button.group-strip-nav, button.group-strip-add";

function buildDocGroupSubmenuItems(
  currentGroupId: string | undefined,
  groups: WebDocGroup[],
  onPick: (groupId: string) => void,
  onCreateGroup?: () => void
): MenuItem[] {
  const sortedGroups = [...groups].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0)
  );
  const menuItems: MenuItem[] = sortedGroups.map((g) => ({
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

function setHidden(el: HTMLElement, hidden: boolean): void {
  el.classList.toggle("hidden", hidden);
  el.hidden = hidden;
}

function makePopoverRowBase(opts: {
  iconClass: string;
  iconSvg: string;
  name: string;
  path: string;
  subtitle?: string;
  group?: WebDocGroup;
  openedAt: number;
  isCurrent: boolean;
  isOpen?: boolean;
  badgeClass: string;
  badgeRawClass?: string;
  badgeText: string;
  selected: boolean;
  revealTitle?: string;
  revealIcon?: string;
  onReveal?: () => void;
  onRemove: () => Promise<void>;
  onSelect: () => void;
  onFocusOrHover: () => void;
  onContextMenu?: (e: MouseEvent) => void;
}): HTMLElement {
  const row = document.createElement("div");
  row.className =
    "recent-pop-item" +
    (opts.isCurrent ? " is-current" : "") +
    (opts.selected ? " selected" : "");
  row.setAttribute("role", "button");
  row.tabIndex = 0;

  const iconEl = document.createElement("span");
  iconEl.className = `recent-item-icon ${opts.iconClass}`;
  iconEl.innerHTML = opts.iconSvg;

  const info = document.createElement("div");
  info.className = "recent-item-info";

  const nameRow = document.createElement("div");
  nameRow.className = "recent-item-name-row";

  const nameEl = document.createElement("span");
  nameEl.className = "recent-item-name";
  nameEl.textContent = opts.name;
  nameRow.appendChild(nameEl);

  if (opts.isCurrent) {
    const curTag = document.createElement("span");
    curTag.className = "recent-current-tag";
    curTag.textContent = "当前";
    nameRow.appendChild(curTag);
  } else if (opts.isOpen) {
    const openTag = document.createElement("span");
    openTag.className = "recent-open-tag";
    openTag.textContent = "已打开";
    nameRow.appendChild(openTag);
  }

  const badge = document.createElement("span");
  badge.className = opts.badgeRawClass ?? `w-badge ${opts.badgeClass}`;
  badge.textContent = opts.badgeText;
  nameRow.appendChild(badge);

  const pathEl = document.createElement("div");
  pathEl.className = "recent-item-path";
  pathEl.textContent = opts.subtitle ?? formatDir(opts.path);
  pathEl.title = opts.path;

  if (opts.group) {
    const subRow = document.createElement("div");
    subRow.className = "recent-item-sub-row";
    subRow.style.display = "flex";
    subRow.style.alignItems = "center";
    subRow.style.gap = "6px";
    subRow.style.minWidth = "0";

    const gBadge = document.createElement("span");
    gBadge.className = "web-doc-group-badge";
    gBadge.style.flex = "none";
    const gDot = document.createElement("span");
    gDot.className = "web-group-dot";
    if (opts.group.color) gDot.classList.add(`wd-dot-${opts.group.color}`);
    const gName = document.createElement("span");
    gName.textContent = opts.group.name;
    gBadge.append(gDot, gName);

    subRow.append(gBadge, pathEl);
    info.append(nameRow, subRow);
  } else {
    info.append(nameRow, pathEl);
  }

  const timeEl = document.createElement("span");
  timeEl.className = "recent-item-time";
  timeEl.textContent = formatRelativeTime(opts.openedAt);

  let revealBtn: HTMLButtonElement | null = null;
  if (opts.onReveal && opts.revealTitle) {
    revealBtn = document.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "recent-item-reveal";
    revealBtn.title = opts.revealTitle;
    revealBtn.setAttribute("aria-label", opts.revealTitle);
    revealBtn.innerHTML = opts.revealIcon ?? ICONS.reveal;
    revealBtn.onclick = (e) => {
      e.stopPropagation();
      closePopovers();
      opts.onReveal?.();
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
    await opts.onRemove();
  };
  delBtn.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
  };

  row.onmouseenter = opts.onFocusOrHover;
  row.onfocus = opts.onFocusOrHover;
  row.onclick = () => {
    closePopovers();
    opts.onSelect();
  };
  row.onkeydown = (e) => {
    if (e.key !== " ") return;
    if (e.target !== row && e.target instanceof Element && e.target.closest("button")) {
      return;
    }
    e.preventDefault();
    closePopovers();
    opts.onSelect();
  };

  if (opts.onContextMenu) {
    row.oncontextmenu = opts.onContextMenu;
  }

  if (revealBtn) {
    row.append(iconEl, info, timeEl, revealBtn, delBtn);
  } else {
    row.append(iconEl, info, timeEl, delBtn);
  }
  return row;
}

function matchesWebDocQuery(
  item: WebDocItem,
  q: string,
  groupById: Map<string, WebDocGroup>
): boolean {
  const prov = WEB_PROVIDERS[item.provider] ?? WEB_PROVIDERS.web;
  const groupName = item.groupId ? (groupById.get(item.groupId)?.name ?? "") : "";
  const haystack = [
    item.title,
    item.alias ?? "",
    item.url,
    item.canonicalUrl,
    item.note ?? "",
    ...item.tags,
    prov.label,
    prov.shortLabel,
    groupName,
  ]
    .join("\n")
    .toLowerCase();
  return haystack.includes(q);
}

export function openRecentPopover(anchor: HTMLElement, opts: RecentPopoverOpts): void {
  let items = [...opts.items];
  let folders = [...opts.folders];
  let webDocs = [...(opts.webDocs ?? [])];
  let docGroups = [...(opts.docGroups ?? [])];
  let docGroupById = new Map(docGroups.map((g) => [g.id, g]));
  let folderGroups = [...(opts.folderGroups ?? [])];
  let folderGroupById = new Map(folderGroups.map((g) => [g.id, g]));
  let webGroups = [...(opts.webGroups ?? [])];
  let webGroupById = new Map(webGroups.map((g) => [g.id, g]));
  let selectedGroupByTab: { files: string; folders: string; web: string } = {
    files: GROUP_FILTER_ALL,
    folders: GROUP_FILTER_ALL,
    web: GROUP_FILTER_ALL,
  };
  let activeStrip: { el: HTMLElement; destroy: () => void } | null = null;
  let activeTab: "files" | "folders" | "web" =
    items.length === 0 && folders.length === 0 && webDocs.length > 0
      ? "web"
      : items.length === 0 && folders.length > 0
        ? "folders"
        : "files";
  let query = "";
  let selectedIdx = 0;
  let busy = false;
  let currentFiltered: Array<RecentItem | RecentFolder | WebDocItem> = [];
  let rowEls: HTMLElement[] = [];

  const pop = document.createElement("div");
  pop.className = "popover recent-popover";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "历史记录");

  /* ---- Header ---- */
  const headEl = document.createElement("div");
  headEl.className = "recent-pop-head";

  const tabsEl = document.createElement("div");
  tabsEl.className = "recent-pop-tabs";
  tabsEl.setAttribute("role", "tablist");

  const makeTabBtn = (
    tab: "files" | "folders" | "web",
    label: string
  ): { btn: HTMLButtonElement; countEl: HTMLSpanElement } => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "recent-pop-tab";
    btn.setAttribute("role", "tab");
    const textSpan = document.createElement("span");
    textSpan.textContent = label;
    const countEl = document.createElement("span");
    countEl.className = "recent-pop-count";
    btn.append(textSpan, countEl);
    btn.onclick = () => switchTab(tab);
    return { btn, countEl };
  };

  const fileTab = makeTabBtn("files", "文件");
  const folderTab = makeTabBtn("folders", "文件夹");
  const webTab = makeTabBtn("web", "网页收藏");
  tabsEl.append(fileTab.btn, folderTab.btn, webTab.btn);

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "recent-pop-clear";
  clearBtn.textContent = "清空";

  headEl.append(tabsEl, clearBtn);

  /* ---- Group Strip ---- */
  const groupStripContainer = document.createElement("div");
  groupStripContainer.className = "recent-pop-group-strip";

  /* ---- Search ---- */
  const searchWrap = document.createElement("div");
  searchWrap.className = "recent-pop-search";

  const searchIcon = document.createElement("span");
  searchIcon.className = "recent-search-icon";
  searchIcon.innerHTML = ICONS.search;

  const searchInput = document.createElement("input");
  searchInput.className = "recent-search-input";
  searchInput.type = "text";
  searchInput.spellcheck = false;
  searchInput.autocomplete = "off";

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
  const footRight = document.createElement("span");
  footRight.textContent = "↑↓ 选择 · Enter 打开";

  footEl.append(footLeft, footRight);

  pop.append(headEl, groupStripContainer, searchWrap, listEl, footEl);

  const groupsForScope = (scope: "files" | "folders" | "web"): WebDocGroup[] =>
    scope === "files" ? docGroups : scope === "folders" ? folderGroups : webGroups;

  const applyGroups = (scope: "files" | "folders" | "web", nextGroups: WebDocGroup[]): void => {
    if (scope === "files") {
      docGroups = [...nextGroups];
      docGroupById = new Map(docGroups.map((g) => [g.id, g]));
    } else if (scope === "folders") {
      folderGroups = [...nextGroups];
      folderGroupById = new Map(folderGroups.map((g) => [g.id, g]));
    } else {
      webGroups = [...nextGroups];
      webGroupById = new Map(webGroups.map((g) => [g.id, g]));
    }
  };

  const handleSetRecentGroup = async (path: string, groupId: string): Promise<void> => {
    if (!opts.onSetRecentGroup) return;
    try {
      const nextItems = await opts.onSetRecentGroup(path, groupId);
      if (pop.isConnected) {
        items = [...nextItems];
        render();
      }
    } catch {
      /* caller handles errors */
    }
  };

  const handleSetRecentFolderGroup = async (path: string, groupId: string): Promise<void> => {
    if (!opts.onSetRecentFolderGroup) return;
    try {
      const nextFolders = await opts.onSetRecentFolderGroup(path, groupId);
      if (pop.isConnected) {
        folders = [...nextFolders];
        render();
      }
    } catch {
      /* caller handles errors */
    }
  };

  const handleCreateGroup = async (scope: "files" | "folders" | "web"): Promise<void> => {
    if (!opts.onCreateGroup) return;
    try {
      const next = await opts.onCreateGroup(scope);
      if (Array.isArray(next) && pop.isConnected) {
        applyGroups(scope, next);
        render();
      }
    } catch {
      /* caller handles errors */
    }
  };

  const handleRenameGroup = async (
    scope: "files" | "folders" | "web",
    group: WebDocGroup
  ): Promise<void> => {
    if (!opts.onRenameGroup) return;
    try {
      const next = await opts.onRenameGroup(scope, group);
      if (Array.isArray(next) && pop.isConnected) {
        applyGroups(scope, next);
        render();
      }
    } catch {
      /* caller handles errors */
    }
  };

  const handleRecolorGroup = async (
    scope: "files" | "folders" | "web",
    group: WebDocGroup,
    color: WebGroupColor
  ): Promise<void> => {
    if (!opts.onRecolorGroup) return;
    try {
      const next = await opts.onRecolorGroup(scope, group, color);
      if (Array.isArray(next) && pop.isConnected) {
        applyGroups(scope, next);
        render();
      }
    } catch {
      /* caller handles errors */
    }
  };

  const handleDeleteGroup = async (
    scope: "files" | "folders" | "web",
    group: WebDocGroup
  ): Promise<void> => {
    if (!opts.onDeleteGroup) return;
    try {
      const res = await opts.onDeleteGroup(scope, group);
      if (res && pop.isConnected) {
        applyGroups(scope, res.groups);
        if (res.items) items = [...res.items];
        if (res.folders) folders = [...res.folders];
        render();
      }
    } catch {
      /* caller handles errors */
    }
  };

  const activeItems = (): Array<RecentItem | RecentFolder | WebDocItem> =>
    activeTab === "files" ? items : activeTab === "folders" ? folders : webDocs;

  const getFiltered = (): Array<RecentItem | RecentFolder | WebDocItem> => {
    const q = query.trim().toLowerCase();
    if (activeTab === "web") {
      const effectiveGroup = resolveEffectiveGroupFilter(
        selectedGroupByTab.web,
        webGroups
      );
      const grouped = filterItemsByGroup(webDocs, effectiveGroup, webGroups);
      if (!q) return grouped;
      return grouped.filter((it) => matchesWebDocQuery(it, q, webGroupById));
    }
    if (activeTab === "files") {
      const effectiveGroup = resolveEffectiveGroupFilter(
        selectedGroupByTab.files,
        docGroups
      );
      const grouped = filterItemsByGroup(items, effectiveGroup, docGroups);
      if (!q) return grouped;
      return grouped.filter((it) => {
        const groupName = it.groupId ? (docGroupById.get(it.groupId)?.name ?? "") : "";
        return (
          it.name.toLowerCase().includes(q) ||
          it.path.toLowerCase().includes(q) ||
          groupName.toLowerCase().includes(q)
        );
      });
    }
    const effectiveGroup = resolveEffectiveGroupFilter(
      selectedGroupByTab.folders,
      folderGroups
    );
    const grouped = filterItemsByGroup(folders, effectiveGroup, folderGroups);
    if (!q) return grouped;
    return grouped.filter((it) => {
      const groupName = it.groupId ? (folderGroupById.get(it.groupId)?.name ?? "") : "";
      return (
        it.name.toLowerCase().includes(q) ||
        it.path.toLowerCase().includes(q) ||
        groupName.toLowerCase().includes(q)
      );
    });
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
    if (activeItems().length >= 4) {
      searchInput.focus();
    } else if (selectedRow) {
      selectedRow.focus();
    } else {
      listEl.querySelector<HTMLElement>(".recent-empty-btn")?.focus();
    }
  };

  const removeEntry = async (targetKey: string): Promise<void> => {
    if (busy) return;
    busy = true;
    const hadFocus = pop.contains(document.activeElement);
    try {
      if (activeTab === "files") {
        items = [...(await opts.onRemove(targetKey))];
      } else if (activeTab === "folders") {
        folders = [...(await opts.onRemoveFolder(targetKey))];
      } else if (opts.onRemoveWebDoc) {
        webDocs = [...(await opts.onRemoveWebDoc(targetKey))];
      }
      if (!pop.isConnected) return;
      if (activeItems().length < 4 && query !== "") {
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

  const renderEmptyState = (
    iconSvg: string,
    title: string,
    sub: string,
    btnText: string,
    onAction: () => void
  ): void => {
    const empty = document.createElement("div");
    empty.className = "recent-pop-empty";

    const emptyIcon = document.createElement("span");
    emptyIcon.className = "recent-empty-icon";
    emptyIcon.innerHTML = iconSvg;

    const emptyTitle = document.createElement("div");
    emptyTitle.className = "recent-empty-title";
    emptyTitle.textContent = title;

    const emptySub = document.createElement("div");
    emptySub.className = "recent-empty-sub";
    emptySub.textContent = sub;

    const emptyBtn = document.createElement("button");
    emptyBtn.type = "button";
    emptyBtn.className = "recent-empty-btn";
    emptyBtn.textContent = btnText;
    emptyBtn.onclick = () => {
      closePopovers();
      onAction();
    };

    empty.append(emptyIcon, emptyTitle, emptySub, emptyBtn);
    listEl.appendChild(empty);
  };

  const currentWebCanon = opts.currentWebUrl
    ? (normalizeInputWebUrl(opts.currentWebUrl)?.canonicalUrl ?? opts.currentWebUrl)
    : undefined;

  const render = (): void => {
    const isFiles = activeTab === "files";
    const isFolders = activeTab === "folders";
    const isWeb = activeTab === "web";
    const list = activeItems();

    fileTab.btn.classList.toggle("active", isFiles);
    fileTab.btn.setAttribute("aria-selected", String(isFiles));
    fileTab.countEl.textContent = String(items.length);

    folderTab.btn.classList.toggle("active", isFolders);
    folderTab.btn.setAttribute("aria-selected", String(isFolders));
    folderTab.countEl.textContent = String(folders.length);

    webTab.btn.classList.toggle("active", isWeb);
    webTab.btn.setAttribute("aria-selected", String(isWeb));
    webTab.countEl.textContent = String(webDocs.length);

    activeStrip?.destroy();
    activeStrip = null;
    groupStripContainer.innerHTML = "";

    const tabKey = activeTab;
    const activeGroups = groupsForScope(tabKey);
    if (list.length > 0 || activeGroups.length > 0) {
      const effectiveGroup = resolveEffectiveGroupFilter(
        selectedGroupByTab[tabKey],
        activeGroups
      );
      selectedGroupByTab[tabKey] = effectiveGroup;
      activeStrip = createGroupStrip({
        groups: activeGroups,
        items: list as Array<{ groupId?: string }>,
        selectedGroupId: effectiveGroup,
        compact: true,
        onSelect: (gid) => {
          selectedGroupByTab[tabKey] = gid;
          selectedIdx = 0;
          render();
        },
        onCreateGroup: opts.onCreateGroup
          ? () => void handleCreateGroup(tabKey)
          : undefined,
        onRenameGroup: opts.onRenameGroup
          ? (g) => void handleRenameGroup(tabKey, g)
          : undefined,
        onRecolorGroup: opts.onRecolorGroup
          ? (g, c) => void handleRecolorGroup(tabKey, g, c)
          : undefined,
        onDeleteGroup: opts.onDeleteGroup
          ? (g) => void handleDeleteGroup(tabKey, g)
          : undefined,
      });
      groupStripContainer.appendChild(activeStrip.el);
      setHidden(groupStripContainer, false);
    } else {
      setHidden(groupStripContainer, true);
    }

    const searchPlaceholder = isFiles
      ? "搜索文件名、路径或分组…"
      : isFolders
        ? "搜索文件夹名、路径或分组…"
        : "搜索标题、别名、标签、分组或链接…";
    searchInput.placeholder = searchPlaceholder;
    searchInput.setAttribute("aria-label", searchPlaceholder.replace("…", ""));
    footLeft.textContent = isFiles
      ? opts.inEditor
        ? "点击在新标签页打开"
        : "点击打开文档"
      : isFolders
        ? "点击切换当前文件夹"
        : opts.inEditor
          ? "点击在新标签页打开"
          : "点击打开网页";

    clearBtn.textContent = isWeb ? "清空历史" : "清空";
    setHidden(clearBtn, list.length === 0 || (isWeb && !opts.onClearWebHistory));
    setHidden(searchWrap, list.length < 4);
    setHidden(searchClearBtn, query === "");
    setHidden(footEl, list.length === 0);

    currentFiltered = getFiltered();
    if (currentFiltered.length > 0 && selectedIdx >= currentFiltered.length) {
      selectedIdx = currentFiltered.length - 1;
    } else if (currentFiltered.length === 0) {
      selectedIdx = 0;
    }
    listEl.innerHTML = "";
    rowEls = [];

    if (list.length === 0) {
      if (isFiles) {
        renderEmptyState(
          ICONS.clock,
          "暂无历史打开文件",
          "打开或保存本地文档后将自动记录",
          "打开本地文件…",
          opts.onOpenDialog
        );
      } else if (isFolders) {
        renderEmptyState(
          ICONS.folder,
          "暂无历史文件夹",
          "打开本地文件夹后将自动记录",
          "打开文件夹…",
          opts.onOpenFolderDialog
        );
      } else {
        renderEmptyState(
          ICONS.globe,
          "暂无网页记录",
          "手动导入或归类网页后将显示在此处",
          "打开网页…",
          () => opts.onOpenWebUrlDialog?.()
        );
      }
      return;
    }

    if (currentFiltered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "recent-pop-empty";

      const emptyTitle = document.createElement("div");
      emptyTitle.className = "recent-empty-title";
      const hasGroupFilter = selectedGroupByTab[activeTab] !== GROUP_FILTER_ALL;
      if (hasGroupFilter && query.trim() === "") {
        emptyTitle.textContent = "该分组下暂无记录";
      } else {
        emptyTitle.textContent = isFiles
          ? "未找到匹配的历史文件"
          : isFolders
            ? "未找到匹配的历史文件夹"
            : "未找到匹配的网页";
      }

      empty.appendChild(emptyTitle);
      listEl.appendChild(empty);
      return;
    }

    currentFiltered.forEach((entry, idx) => {
      const onFocusOrHover = (): void => {
        if (selectedIdx !== idx) updateSelected(idx, false);
      };

      const row = isFiles
        ? (() => {
            const item = entry as RecentItem;
            const kind = badgeKind(item.kind, item.name);
            const group = item.groupId ? docGroupById.get(item.groupId) : undefined;
            const onContextMenu = opts.onSetRecentGroup
              ? (e: MouseEvent): void => {
                  e.preventDefault();
                  e.stopPropagation();
                  const menuItems: MenuItem[] = [
                    {
                      label: "打开文件",
                      icon: ICONS.file,
                      onSelect: () => opts.onOpen(item.path),
                    },
                  ];
                  if (opts.onReveal) {
                    menuItems.push({
                      label: "打开文件所在位置",
                      icon: ICONS.reveal,
                      onSelect: () => opts.onReveal?.(item.path),
                    });
                  }
                  menuItems.push(
                    {
                      label: "归类到分组",
                      icon: ICONS.tag,
                      children: buildDocGroupSubmenuItems(
                        item.groupId,
                        docGroups,
                        (gid) => void handleSetRecentGroup(item.path, gid),
                        opts.onCreateGroup
                          ? () => void handleCreateGroup("files")
                          : undefined
                      ),
                    },
                    { type: "sep" },
                    {
                      label: "从历史中移除",
                      icon: ICONS.trash,
                      danger: true,
                      onSelect: () => void removeEntry(item.path),
                    }
                  );
                  openMenu({ x: e.clientX, y: e.clientY }, menuItems);
                }
              : undefined;
            return makePopoverRowBase({
              iconClass: kind,
              iconSvg: iconForBadgeKind(kind),
              name: item.name,
              path: item.path,
              group,
              openedAt: item.openedAt,
              isCurrent: Boolean(opts.currentPath && item.path === opts.currentPath),
              isOpen: opts.openPaths?.has(item.path),
              badgeClass: kind,
              badgeText: kind.toUpperCase(),
              selected: idx === selectedIdx,
              revealTitle: opts.onReveal ? "打开文件所在位置" : undefined,
              onReveal: opts.onReveal ? () => opts.onReveal?.(item.path) : undefined,
              onRemove: () => removeEntry(item.path),
              onSelect: () => opts.onOpen(item.path),
              onFocusOrHover,
              onContextMenu,
            });
          })()
        : isFolders
          ? (() => {
              const folder = entry as RecentFolder;
              const group = folder.groupId ? folderGroupById.get(folder.groupId) : undefined;
              const onContextMenu = opts.onSetRecentFolderGroup
                ? (e: MouseEvent): void => {
                    e.preventDefault();
                    e.stopPropagation();
                    const menuItems: MenuItem[] = [
                      {
                        label: "打开文件夹",
                        icon: ICONS.folderOpen,
                        onSelect: () => opts.onOpenFolder(folder.path),
                      },
                    ];
                    if (opts.onRevealFolder) {
                      menuItems.push({
                        label: "在 Finder 中显示",
                        icon: ICONS.reveal,
                        onSelect: () => opts.onRevealFolder?.(folder.path),
                      });
                    }
                    menuItems.push(
                      {
                        label: "归类到分组",
                        icon: ICONS.tag,
                        children: buildDocGroupSubmenuItems(
                          folder.groupId,
                          folderGroups,
                          (gid) => void handleSetRecentFolderGroup(folder.path, gid),
                          opts.onCreateGroup
                            ? () => void handleCreateGroup("folders")
                            : undefined
                        ),
                      },
                      { type: "sep" },
                      {
                        label: "从历史中移除",
                        icon: ICONS.trash,
                        danger: true,
                        onSelect: () => void removeEntry(folder.path),
                      }
                    );
                    openMenu({ x: e.clientX, y: e.clientY }, menuItems);
                  }
                : undefined;
              return makePopoverRowBase({
                iconClass: "folder",
                iconSvg: ICONS.folder,
                name: folder.name,
                path: folder.path,
                group,
                openedAt: folder.openedAt,
                isCurrent: Boolean(
                  opts.currentFolderPath && folder.path === opts.currentFolderPath
                ),
                badgeClass: "folder",
                badgeText: "FOLDER",
                selected: idx === selectedIdx,
                revealTitle: opts.onRevealFolder ? "在 Finder 中显示" : undefined,
                onReveal: opts.onRevealFolder
                  ? () => opts.onRevealFolder?.(folder.path)
                  : undefined,
                onRemove: () => removeEntry(folder.path),
                onSelect: () => opts.onOpenFolder(folder.path),
                onFocusOrHover,
                onContextMenu,
              });
            })()
          : (() => {
              const item = entry as WebDocItem;
              const provMeta = WEB_PROVIDERS[item.provider] ?? WEB_PROVIDERS.web;
              const group = item.groupId ? webGroupById.get(item.groupId) : undefined;
              const host = formatWebUrlHost(item.url) || item.url;
              const subtitleParts = [
                host,
                item.tags.length > 0 ? item.tags.slice(0, 2).map((t) => `#${t}`).join(" ") : "",
              ].filter(Boolean);
              const isCurrent = Boolean(
                currentWebCanon &&
                  (item.canonicalUrl === currentWebCanon || item.url === opts.currentWebUrl)
              );
              const isOpen = Boolean(
                opts.openWebUrls?.has(item.canonicalUrl) || opts.openWebUrls?.has(item.url)
              );
              return makePopoverRowBase({
                iconClass: "web",
                iconSvg: ICONS.globe,
                name: displayWebDocTitle(item),
                path: item.url,
                subtitle: subtitleParts.join(" · "),
                group,
                openedAt: item.lastVisitedAt,
                isCurrent,
                isOpen,
                badgeClass: "web",
                badgeRawClass: `web-provider-badge ${provMeta.badgeClass}`,
                badgeText: provMeta.shortLabel,
                selected: idx === selectedIdx,
                revealTitle: opts.onOpenExternalWebDoc ? "在外部浏览器打开" : undefined,
                revealIcon: ICONS.externalLink,
                onReveal: opts.onOpenExternalWebDoc
                  ? () => opts.onOpenExternalWebDoc?.(item.url)
                  : undefined,
                onRemove: () => removeEntry(item.id),
                onSelect: () => opts.onOpenWebDoc?.(item.url),
                onFocusOrHover,
              });
            })();

      listEl.appendChild(row);
      rowEls.push(row);
    });
  };

  const switchTab = (nextTab: "files" | "folders" | "web"): void => {
    if (activeTab === nextTab) return;
    activeTab = nextTab;
    query = "";
    searchInput.value = "";
    selectedIdx = 0;
    render();
    if (activeItems().length >= 4) {
      searchInput.focus();
    }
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
      if (activeTab === "files") {
        items = [...(await opts.onClear())];
      } else if (activeTab === "folders") {
        folders = [...(await opts.onClearFolders())];
      } else if (opts.onClearWebHistory) {
        webDocs = [...(await opts.onClearWebHistory())];
      }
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
      if (activeTab === "files") {
        opts.onOpen((target as RecentItem).path);
      } else if (activeTab === "folders") {
        opts.onOpenFolder((target as RecentFolder).path);
      } else {
        opts.onOpenWebDoc?.((target as WebDocItem).url);
      }
    }
  };

  render();
  openPopover(anchor, pop, {
    gap: 6,
    tag: "recent",
    onKey,
    onClose: () => {
      activeStrip?.destroy();
      activeStrip = null;
      opts.onClose?.();
    },
  });

  if (activeItems().length >= 4) {
    searchInput.focus();
  } else if (opts.autoFocus) {
    const target =
      listEl.querySelector<HTMLElement>(".recent-pop-item") ??
      listEl.querySelector<HTMLElement>(".recent-empty-btn");
    target?.focus();
  }
}
