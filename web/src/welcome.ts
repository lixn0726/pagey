import type {
  RecentDocGroup,
  RecentFolder,
  RecentFolderGroup,
  RecentItem,
  WebDocGroup,
  WebDocItem,
  WebGroupColor,
} from "./api";
import { DOC_FORMATS, HERO_FORMAT_ORDER, getDocFormat } from "./docFormats";
import {
  GROUP_FILTER_ALL,
  GROUP_FILTER_UNGROUPED,
  createGroupStrip,
  filterItemsByGroup,
  resolveEffectiveGroupFilter,
} from "./groupStrip";
import { badgeKind, formatDir, formatRelativeTime, iconForBadgeKind } from "./recent";
import { ICONS, openMenu, type MenuItem } from "./ui";
import { WEB_PROVIDERS, displayWebDocTitle, formatWebUrlHost } from "./webDocs";

export type WelcomeGroupScope = "files" | "folders" | "web";

export interface WelcomeOpts {
  recent: RecentItem[];
  recentFolders: RecentFolder[];
  webDocs?: WebDocItem[];
  docGroups?: RecentDocGroup[];
  folderGroups?: RecentFolderGroup[];
  webGroups?: WebDocGroup[];
  onOpen: () => void;
  onOpenFolder: () => void;
  onNew: () => void;
  onOpenWebUrl?: () => void;
  onOpenWebSidebar?: () => void;
  onOpenRecent: (path: string) => void;
  onOpenRecentFolder: (path: string) => void;
  onOpenWebDoc?: (url: string) => void;
  onEditWebDoc?: (item: WebDocItem) => void;
  onRevealRecent?: (path: string) => void;
  onRevealRecentFolder?: (path: string) => void;
  onOpenExternalWebDoc?: (url: string) => void;
  onCopyRecentPath?: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onRemoveRecentFolder: (path: string) => void;
  onRemoveWebDoc?: (id: string) => void;
  onClearRecent: () => void;
  onClearRecentFolders: () => void;
  onClearWebHistory?: () => void;
  onSetRecentGroup?: (path: string, groupId: string) => void;
  onSetRecentFolderGroup?: (path: string, groupId: string) => void;
  onCreateGroup?: (scope: WelcomeGroupScope) => void;
  onRenameGroup?: (scope: WelcomeGroupScope, groupId: string) => void;
  onRecolorGroup?: (scope: WelcomeGroupScope, groupId: string, color: WebGroupColor) => void;
  onDeleteGroup?: (scope: WelcomeGroupScope, groupId: string) => void;
}

const PAGEY_ASCII_LINES = [
  "██████╗   █████╗   ██████╗  ███████╗ ██╗   ██╗",
  "██╔══██╗ ██╔══██╗ ██╔════╝  ██╔════╝ ╚██╗ ██╔╝",
  "██████╔╝ ███████║ ██║  ███╗ █████╗    ╚████╔╝ ",
  "██╔═══╝  ██╔══██║ ██║   ██║ ██╔══╝     ╚██╔╝  ",
  "██║      ██║  ██║ ╚██████╔╝ ███████╗    ██║   ",
  "╚═╝      ╚═╝  ╚═╝  ╚═════╝  ╚══════╝    ╚═╝   ",
];

type StarTint = "ink" | "excel" | "docx" | "md" | "amber";
type StarSize = "sm" | "md" | "lg";

interface StarSlot {
  x: number;
  y: number;
  tint: StarTint;
  size: StarSize;
  seqIdx: number;
}

const STAR_SEQUENCES: ReadonlyArray<readonly string[]> = [
  ["·", "+", "*", "✦", "*", "+", "·"],
  ["+", "×", "*", "✦", "*", "×", "+"],
  ["·", "✧", "✦", "*", "✧", "·"],
  ["*", "+", "✧", "✦", "✧", "+", "*"],
];

const METEOR_VARIANTS: ReadonlyArray<{ head: string; tail: string }> = [
  { head: "✦", tail: "═══···" },
  { head: "✧", tail: "━━─··" },
  { head: "★", tail: "───···" },
  { head: "✴", tail: "══··" },
];

const METEOR_TINTS: readonly StarTint[] = ["docx", "excel", "amber", "md", "ink"];

// Curated perimeter sky slots flanking the PAGEY hero and action cards.
const WELCOME_STAR_SLOTS: readonly StarSlot[] = [
  { x: 6, y: 11, tint: "docx", size: "md", seqIdx: 0 },
  { x: 14, y: 15, tint: "ink", size: "lg", seqIdx: 2 },
  { x: 22, y: 10, tint: "excel", size: "sm", seqIdx: 1 },
  { x: 30, y: 14, tint: "amber", size: "lg", seqIdx: 3 },
  { x: 41, y: 8, tint: "docx", size: "sm", seqIdx: 0 },
  { x: 58, y: 8, tint: "excel", size: "md", seqIdx: 2 },
  { x: 70, y: 13, tint: "excel", size: "lg", seqIdx: 3 },
  { x: 78, y: 9, tint: "md", size: "sm", seqIdx: 1 },
  { x: 86, y: 16, tint: "docx", size: "lg", seqIdx: 0 },
  { x: 94, y: 12, tint: "amber", size: "md", seqIdx: 2 },
  { x: 9, y: 23, tint: "amber", size: "md", seqIdx: 1 },
  { x: 19, y: 25, tint: "docx", size: "lg", seqIdx: 3 },
  { x: 29, y: 24, tint: "md", size: "sm", seqIdx: 0 },
  { x: 72, y: 24, tint: "ink", size: "md", seqIdx: 2 },
  { x: 81, y: 26, tint: "excel", size: "lg", seqIdx: 1 },
  { x: 91, y: 23, tint: "ink", size: "md", seqIdx: 3 },
  { x: 5, y: 34, tint: "excel", size: "lg", seqIdx: 2 },
  { x: 15, y: 33, tint: "ink", size: "sm", seqIdx: 0 },
  { x: 85, y: 33, tint: "md", size: "md", seqIdx: 1 },
  { x: 95, y: 35, tint: "amber", size: "lg", seqIdx: 3 },
  { x: 5, y: 48, tint: "ink", size: "md", seqIdx: 0 },
  { x: 7, y: 61, tint: "excel", size: "lg", seqIdx: 3 },
  { x: 5, y: 74, tint: "docx", size: "sm", seqIdx: 2 },
  { x: 95, y: 47, tint: "docx", size: "lg", seqIdx: 1 },
  { x: 93, y: 60, tint: "amber", size: "md", seqIdx: 2 },
  { x: 95, y: 73, tint: "md", size: "lg", seqIdx: 0 },
  { x: 9, y: 86, tint: "md", size: "lg", seqIdx: 3 },
  { x: 18, y: 92, tint: "docx", size: "md", seqIdx: 0 },
  { x: 28, y: 88, tint: "amber", size: "sm", seqIdx: 2 },
  { x: 38, y: 93, tint: "ink", size: "lg", seqIdx: 1 },
  { x: 49, y: 90, tint: "excel", size: "md", seqIdx: 3 },
  { x: 60, y: 93, tint: "docx", size: "lg", seqIdx: 0 },
  { x: 70, y: 89, tint: "amber", size: "md", seqIdx: 2 },
  { x: 80, y: 92, tint: "excel", size: "lg", seqIdx: 1 },
  { x: 89, y: 86, tint: "ink", size: "md", seqIdx: 3 },
  { x: 95, y: 91, tint: "docx", size: "sm", seqIdx: 0 },
];

const starfieldCleanups = new WeakMap<HTMLElement, () => void>();
const groupStripCleanups = new WeakMap<HTMLElement, () => void>();

const DROP_ICON = `<svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3.5 13v2.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V13"/>
  <path d="M10 3.5V12M6.5 8.5L10 12l3.5-3.5"/>
</svg>`;

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function makeActionCard(
  iconClass: "open" | "folder" | "new" | "web",
  iconSvg: string,
  title: string,
  shortcut: string,
  subtitle: string,
  asciiTag: string,
  onClick: () => void
): HTMLButtonElement {
  const card = makeEl("button", "w-card");
  card.type = "button";
  card.dataset.accent = iconClass;
  card.onclick = onClick;

  const top = makeEl("span", "w-card-top");
  top.dataset.asciiTag = asciiTag;

  const icon = makeEl("span", `w-card-icon ${iconClass}`);
  icon.innerHTML = iconSvg;

  const kbd = makeEl("kbd", "kbd", shortcut);

  top.append(icon, kbd);

  const titleEl = makeEl("span", "w-card-title", title);
  const subEl = makeEl("span", "w-card-sub", subtitle);

  card.append(top, titleEl, subEl);
  return card;
}

function makeShortcutHint(combo: string, label: string): HTMLElement {
  const span = makeEl("span", "w-shortcut-hint");
  const kbd = makeEl("kbd", "kbd", combo);
  span.append(kbd, document.createTextNode(` ${label}`));
  return span;
}

function buildDropZone(): HTMLElement {
  const emptyDrop = makeEl("div", "w-empty-drop");

  const dropIcon = makeEl("span", "w-empty-drop-icon");
  dropIcon.innerHTML = DROP_ICON;

  const dropTitle = makeEl("div", "w-empty-drop-title", "拖拽文件到此处即可打开");

  const formats = makeEl("div", "w-empty-drop-formats");
  for (const spec of DOC_FORMATS) {
    const chip = makeEl("span", "w-drop-chip", spec.ext);
    chip.dataset.fmt = spec.id;
    formats.appendChild(chip);
  }

  emptyDrop.append(dropIcon, dropTitle, formats);
  return emptyDrop;
}

let activeWelcomeRecentTab: "files" | "folders" | "web" | null = null;
const activeWelcomeGroupByTab: { files: string; folders: string; web: string } = {
  files: GROUP_FILTER_ALL,
  folders: GROUP_FILTER_ALL,
  web: GROUP_FILTER_ALL,
};

function buildDocGroupSubmenuItems(
  currentGroupId: string | undefined,
  groups: WebDocGroup[],
  onPick: (groupId: string) => void,
  onCreateGroup?: () => void
): MenuItem[] {
  const sortedGroups = [...groups].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0)
  );
  const items: MenuItem[] = sortedGroups.map((g) => ({
    label: g.name,
    checked: currentGroupId === g.id,
    onSelect: () => onPick(g.id),
  }));
  if (currentGroupId) {
    if (items.length > 0) items.push({ type: "sep" });
    items.push({ label: "移出分组", onSelect: () => onPick("") });
  }
  if (onCreateGroup) {
    if (items.length > 0) items.push({ type: "sep" });
    items.push({ label: "新建分组…", icon: ICONS.plus, onSelect: onCreateGroup });
  }
  if (items.length === 0) {
    items.push({ label: "暂无分组", disabled: true });
  }
  return items;
}

function buildWelcomeRecentRowBase(cfg: {
  iconClass: string;
  iconSvg: string;
  name: string;
  path: string;
  group?: WebDocGroup;
  openedAt: number;
  badgeClass: string;
  badgeText: string;
  openLabel: string;
  openIcon: string;
  revealLabel: string;
  copyLabel: string;
  onOpen: () => void;
  onReveal?: () => void;
  onCopyPath?: () => void;
  onRemove: () => void;
  groupAction?: {
    groups: WebDocGroup[];
    currentGroupId?: string;
    onPick: (groupId: string) => void;
    onCreateGroup?: () => void;
  };
}): HTMLElement {
  const row = makeEl("div", "w-recent-item");
  row.setAttribute("role", "button");
  row.tabIndex = 0;

  const iconEl = makeEl("span", `w-file-icon ${cfg.iconClass}`);
  iconEl.innerHTML = cfg.iconSvg;

  const info = makeEl("div", "w-recent-info");

  const nameRow = makeEl("div", "w-recent-name-row");
  const nameEl = makeEl("span", "w-recent-name", cfg.name);
  const badge = makeEl("span", `w-badge ${cfg.badgeClass}`, cfg.badgeText);
  nameRow.append(nameEl, badge);

  const pathEl = makeEl("div", "w-recent-path", formatDir(cfg.path));
  pathEl.title = cfg.path;

  if (cfg.group) {
    const subRow = makeEl("div", "w-recent-sub-row");
    subRow.style.display = "flex";
    subRow.style.alignItems = "center";
    subRow.style.gap = "6px";
    subRow.style.minWidth = "0";

    const gBadge = makeEl("span", "web-doc-group-badge");
    gBadge.style.flex = "none";
    const gDot = makeEl("span", "web-group-dot");
    if (cfg.group.color) gDot.classList.add(`wd-dot-${cfg.group.color}`);
    const gName = makeEl("span", "", cfg.group.name);
    gBadge.append(gDot, gName);

    subRow.append(gBadge, pathEl);
    info.append(nameRow, subRow);
  } else {
    info.append(nameRow, pathEl);
  }

  const trailing = makeEl("div", "w-recent-trailing");
  const timeEl = makeEl("span", "w-recent-time", formatRelativeTime(cfg.openedAt));
  const actionsEl = makeEl("div", "w-recent-actions");
  actionsEl.onclick = (e) => e.stopPropagation();

  if (cfg.groupAction) {
    const groupAction = cfg.groupAction;
    const groupBtn = makeEl("button", "w-recent-reveal");
    groupBtn.type = "button";
    groupBtn.title = "设置分组";
    groupBtn.setAttribute("aria-label", "设置分组");
    groupBtn.innerHTML = ICONS.tag;
    groupBtn.onclick = (e) => {
      e.stopPropagation();
      openMenu(
        groupBtn,
        buildDocGroupSubmenuItems(
          groupAction.currentGroupId,
          groupAction.groups,
          groupAction.onPick,
          groupAction.onCreateGroup
        )
      );
    };
    groupBtn.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") e.stopPropagation();
    };
    actionsEl.appendChild(groupBtn);
  }

  if (cfg.onReveal) {
    const revealBtn = makeEl("button", "w-recent-reveal");
    revealBtn.type = "button";
    revealBtn.title = cfg.revealLabel;
    revealBtn.setAttribute("aria-label", cfg.revealLabel);
    revealBtn.innerHTML = ICONS.reveal;
    revealBtn.onclick = (e) => {
      e.stopPropagation();
      cfg.onReveal?.();
    };
    revealBtn.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") e.stopPropagation();
    };
    actionsEl.appendChild(revealBtn);
  }

  const delBtn = makeEl("button", "w-recent-del");
  delBtn.type = "button";
  delBtn.title = "从最近列表中移除";
  delBtn.setAttribute("aria-label", "移除");
  delBtn.innerHTML = ICONS.close;
  delBtn.onclick = (e) => {
    e.stopPropagation();
    cfg.onRemove();
  };
  delBtn.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
  };

  actionsEl.appendChild(delBtn);
  trailing.append(timeEl, actionsEl);

  row.onclick = () => cfg.onOpen();
  row.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      cfg.onOpen();
    }
  };
  row.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const menuItems: MenuItem[] = [
      { label: cfg.openLabel, icon: cfg.openIcon, onSelect: cfg.onOpen },
    ];
    if (cfg.onReveal) {
      menuItems.push({
        label: cfg.revealLabel,
        icon: ICONS.reveal,
        onSelect: () => cfg.onReveal?.(),
      });
    }
    if (cfg.onCopyPath) {
      menuItems.push({
        label: cfg.copyLabel,
        icon: ICONS.copy,
        onSelect: () => cfg.onCopyPath?.(),
      });
    }
    if (cfg.groupAction) {
      const groupAction = cfg.groupAction;
      menuItems.push({
        label: "归类到分组",
        icon: ICONS.tag,
        children: buildDocGroupSubmenuItems(
          groupAction.currentGroupId,
          groupAction.groups,
          groupAction.onPick,
          groupAction.onCreateGroup
        ),
      });
    }
    menuItems.push(
      { type: "sep" },
      {
        label: "从最近列表中移除",
        icon: ICONS.trash,
        danger: true,
        onSelect: cfg.onRemove,
      }
    );
    openMenu({ x: e.clientX, y: e.clientY }, menuItems);
  };

  row.append(iconEl, info, trailing);
  return row;
}

function buildRecentRow(
  item: RecentItem,
  opts: WelcomeOpts,
  docGroupById: Map<string, RecentDocGroup>
): HTMLElement {
  const kind = badgeKind(item.kind, item.name);
  const group = item.groupId ? docGroupById.get(item.groupId) : undefined;
  const docGroups = opts.docGroups ?? [];
  return buildWelcomeRecentRowBase({
    iconClass: kind,
    iconSvg: iconForBadgeKind(kind),
    name: item.name,
    path: item.path,
    group,
    openedAt: item.openedAt,
    badgeClass: kind,
    badgeText: kind.toUpperCase(),
    openLabel: "打开文件",
    openIcon: ICONS.file,
    revealLabel: "打开文件所在位置",
    copyLabel: "复制文件路径",
    onOpen: () => opts.onOpenRecent(item.path),
    onReveal: opts.onRevealRecent ? () => opts.onRevealRecent?.(item.path) : undefined,
    onCopyPath: opts.onCopyRecentPath ? () => opts.onCopyRecentPath?.(item.path) : undefined,
    onRemove: () => opts.onRemoveRecent(item.path),
    groupAction: opts.onSetRecentGroup
      ? {
          groups: docGroups,
          currentGroupId: item.groupId,
          onPick: (groupId) => opts.onSetRecentGroup?.(item.path, groupId),
          onCreateGroup: opts.onCreateGroup ? () => opts.onCreateGroup?.("files") : undefined,
        }
      : undefined,
  });
}

function buildRecentFolderRow(
  item: RecentFolder,
  opts: WelcomeOpts,
  folderGroupById: Map<string, RecentFolderGroup>
): HTMLElement {
  const group = item.groupId ? folderGroupById.get(item.groupId) : undefined;
  const folderGroups = opts.folderGroups ?? [];
  return buildWelcomeRecentRowBase({
    iconClass: "folder",
    iconSvg: ICONS.folder,
    name: item.name,
    path: item.path,
    group,
    openedAt: item.openedAt,
    badgeClass: "folder",
    badgeText: "FOLDER",
    openLabel: "打开文件夹",
    openIcon: ICONS.folderOpen,
    revealLabel: "在 Finder 中显示",
    copyLabel: "复制文件夹路径",
    onOpen: () => opts.onOpenRecentFolder(item.path),
    onReveal: opts.onRevealRecentFolder
      ? () => opts.onRevealRecentFolder?.(item.path)
      : undefined,
    onCopyPath: opts.onCopyRecentPath ? () => opts.onCopyRecentPath?.(item.path) : undefined,
    onRemove: () => opts.onRemoveRecentFolder(item.path),
    groupAction: opts.onSetRecentFolderGroup
      ? {
          groups: folderGroups,
          currentGroupId: item.groupId,
          onPick: (groupId) => opts.onSetRecentFolderGroup?.(item.path, groupId),
          onCreateGroup: opts.onCreateGroup ? () => opts.onCreateGroup?.("folders") : undefined,
        }
      : undefined,
  });
}

function buildWebDocRow(
  item: WebDocItem,
  opts: WelcomeOpts,
  groupById: Map<string, WebDocGroup>
): HTMLElement {
  const row = makeEl("div", "w-recent-item w-recent-web-item");
  row.setAttribute("role", "button");
  row.tabIndex = 0;
  row.title = item.url;

  const iconEl = makeEl("span", "w-file-icon web");
  iconEl.innerHTML = ICONS.globe;

  const info = makeEl("div", "w-recent-info");
  const nameRow = makeEl("div", "w-recent-name-row");
  const nameEl = makeEl("span", "w-recent-name", displayWebDocTitle(item));
  const provMeta = WEB_PROVIDERS[item.provider] ?? WEB_PROVIDERS.web;
  const badge = makeEl("span", `web-provider-badge ${provMeta.badgeClass}`, provMeta.shortLabel);
  badge.title = provMeta.label;
  nameRow.append(nameEl, badge);

  if (item.pinned) {
    const pinEl = makeEl("span", "w-web-pin");
    pinEl.title = "已置顶";
    pinEl.innerHTML = ICONS.pin;
    nameRow.appendChild(pinEl);
  }

  const subRow = makeEl("div", "w-recent-path w-web-sub-row");
  const group = item.groupId ? groupById.get(item.groupId) : undefined;
  if (group) {
    const gBadge = makeEl("span", "web-doc-group-badge");
    const gDot = makeEl("span", "web-group-dot");
    if (group.color) gDot.classList.add(`wd-dot-${group.color}`);
    const gName = makeEl("span", "", group.name);
    gBadge.append(gDot, gName);
    subRow.appendChild(gBadge);
  } else {
    subRow.appendChild(makeEl("span", "w-web-host", formatWebUrlHost(item.url) || item.url));
  }

  for (const tag of item.tags.slice(0, 3)) {
    subRow.appendChild(makeEl("span", "w-web-tag", `#${tag}`));
  }

  info.append(nameRow, subRow);

  const trailing = makeEl("div", "w-recent-trailing");
  const timeEl = makeEl("span", "w-recent-time", formatRelativeTime(item.lastVisitedAt));
  const actionsEl = makeEl("div", "w-recent-actions");
  actionsEl.onclick = (e) => e.stopPropagation();

  if (opts.onEditWebDoc) {
    const editBtn = makeEl("button", "w-recent-reveal");
    editBtn.type = "button";
    editBtn.title = "归类与编辑";
    editBtn.setAttribute("aria-label", "归类与编辑");
    editBtn.innerHTML = ICONS.tag;
    editBtn.onclick = (e) => {
      e.stopPropagation();
      opts.onEditWebDoc?.(item);
    };
    editBtn.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") e.stopPropagation();
    };
    actionsEl.appendChild(editBtn);
  }

  const delBtn = makeEl("button", "w-recent-del");
  delBtn.type = "button";
  delBtn.title = "移除记录";
  delBtn.setAttribute("aria-label", "移除");
  delBtn.innerHTML = ICONS.close;
  delBtn.onclick = (e) => {
    e.stopPropagation();
    opts.onRemoveWebDoc?.(item.id);
  };
  delBtn.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
  };

  actionsEl.appendChild(delBtn);
  trailing.append(timeEl, actionsEl);

  const openDoc = (): void => {
    opts.onOpenWebDoc?.(item.url);
  };
  const copyLink = (): void => {
    if (opts.onCopyRecentPath) {
      opts.onCopyRecentPath(item.url);
    } else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(item.url).catch(() => {});
    }
  };

  row.onclick = openDoc;
  row.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openDoc();
    }
  };
  row.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const menuItems: MenuItem[] = [
      { label: "打开网页", icon: ICONS.globe, onSelect: openDoc },
    ];
    if (opts.onEditWebDoc) {
      menuItems.push({
        label: "归类与编辑",
        icon: ICONS.tag,
        onSelect: () => opts.onEditWebDoc?.(item),
      });
    }
    if (opts.onOpenExternalWebDoc) {
      menuItems.push({
        label: "在外部浏览器打开",
        icon: ICONS.externalLink,
        onSelect: () => opts.onOpenExternalWebDoc?.(item.url),
      });
    }
    menuItems.push({
      label: "复制链接",
      icon: ICONS.copy,
      onSelect: copyLink,
    });
    menuItems.push(
      { type: "sep" },
      {
        label: "移除记录",
        icon: ICONS.trash,
        danger: true,
        onSelect: () => opts.onRemoveWebDoc?.(item.id),
      }
    );
    openMenu({ x: e.clientX, y: e.clientY }, menuItems);
  };

  row.append(iconEl, info, trailing);
  return row;
}

function buildGroupEmptyState(
  tab: "files" | "folders" | "web",
  groupName: string,
  onReset: () => void
): HTMLElement {
  const empty = makeEl("div", "w-recent-empty");
  const emptyIcon = makeEl("span", "w-recent-empty-icon");
  emptyIcon.innerHTML =
    tab === "files" ? ICONS.clock : tab === "folders" ? ICONS.folder : ICONS.globe;
  const emptyTitle = makeEl(
    "div",
    "w-recent-empty-title",
    `${groupName} 分组下暂无${tab === "files" ? "历史文件" : tab === "folders" ? "历史文件夹" : "网页记录"}`
  );
  const emptySub = makeEl(
    "div",
    "w-recent-empty-sub",
    tab === "files"
      ? "可在文件行点击标签图标或右键归类到此分组"
      : tab === "folders"
        ? "可在文件夹行点击标签图标或右键归类到此分组"
        : "可在网页记录中编辑归类到此分组"
  );
  const resetBtn = makeEl("button", "w-recent-empty-btn", "查看全部");
  resetBtn.type = "button";
  resetBtn.onclick = onReset;
  empty.append(emptyIcon, emptyTitle, emptySub, resetBtn);
  return empty;
}

function buildRecentPanel(opts: WelcomeOpts, containerForCleanup: HTMLElement): HTMLElement {
  const recent = makeEl("section", "w-recent");
  recent.setAttribute("aria-label", "历史记录");

  const panel = makeEl("div", "w-recent-panel");
  const webDocs = opts.webDocs ?? [];
  const docGroups = opts.docGroups ?? [];
  const folderGroups = opts.folderGroups ?? [];
  const webGroups = opts.webGroups ?? [];
  const docGroupById = new Map(docGroups.map((g) => [g.id, g]));
  const folderGroupById = new Map(folderGroups.map((g) => [g.id, g]));
  const webGroupById = new Map(webGroups.map((g) => [g.id, g]));

  const renderPanel = (): void => {
    groupStripCleanups.get(containerForCleanup)?.();
    groupStripCleanups.delete(containerForCleanup);
    panel.innerHTML = "";
    const tab =
      activeWelcomeRecentTab ??
      (opts.recent.length === 0 && opts.recentFolders.length === 0 && webDocs.length > 0
        ? "web"
        : opts.recent.length === 0 && opts.recentFolders.length > 0
          ? "folders"
          : "files");

    const head = makeEl("div", "w-recent-head");
    const tabs = makeEl("div", "w-recent-tabs");
    tabs.setAttribute("role", "tablist");

    const makeTab = (
      id: "files" | "folders" | "web",
      label: string,
      count: number
    ): HTMLButtonElement => {
      const btn = makeEl("button", "w-recent-tab" + (tab === id ? " active" : ""));
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(tab === id));
      const labelEl = makeEl("span", "", label);
      const countEl = makeEl("span", "w-recent-count", String(count));
      btn.append(labelEl, countEl);
      btn.onclick = () => {
        if (tab === id) return;
        activeWelcomeRecentTab = id;
        renderPanel();
      };
      return btn;
    };

    tabs.append(
      makeTab("files", "历史文件", opts.recent.length),
      makeTab("folders", "历史文件夹", opts.recentFolders.length),
      makeTab("web", "网页收藏", webDocs.length)
    );
    head.appendChild(tabs);

    const activeLen =
      tab === "files"
        ? opts.recent.length
        : tab === "folders"
          ? opts.recentFolders.length
          : webDocs.length;
    if (activeLen > 0) {
      const clearBtn = makeEl(
        "button",
        "w-recent-clear",
        tab === "web" ? "清空历史" : "清空"
      );
      clearBtn.type = "button";
      clearBtn.onclick = () => {
        if (tab === "files") opts.onClearRecent();
        else if (tab === "folders") opts.onClearRecentFolders();
        else opts.onClearWebHistory?.();
      };
      head.appendChild(clearBtn);
    }

    panel.appendChild(head);

    const rawItems =
      tab === "files" ? opts.recent : tab === "folders" ? opts.recentFolders : webDocs;
    const activeGroups =
      tab === "files" ? docGroups : tab === "folders" ? folderGroups : webGroups;
    const activeGroupById =
      tab === "files" ? docGroupById : tab === "folders" ? folderGroupById : webGroupById;
    const effectiveGroup = resolveEffectiveGroupFilter(
      activeWelcomeGroupByTab[tab],
      activeGroups
    );
    activeWelcomeGroupByTab[tab] = effectiveGroup;

    if (rawItems.length > 0 || activeGroups.length > 0) {
      const strip = createGroupStrip({
        groups: activeGroups,
        items: rawItems,
        selectedGroupId: effectiveGroup,
        onSelect: (gid) => {
          activeWelcomeGroupByTab[tab] = gid;
          renderPanel();
        },
        onCreateGroup: opts.onCreateGroup ? () => opts.onCreateGroup?.(tab) : undefined,
        onRenameGroup: opts.onRenameGroup
          ? (g) => opts.onRenameGroup?.(tab, g.id)
          : undefined,
        onRecolorGroup: opts.onRecolorGroup
          ? (g, color) => opts.onRecolorGroup?.(tab, g.id, color)
          : undefined,
        onDeleteGroup: opts.onDeleteGroup
          ? (g) => opts.onDeleteGroup?.(tab, g.id)
          : undefined,
      });
      panel.appendChild(strip.el);
      groupStripCleanups.set(containerForCleanup, strip.destroy);
    }

    const groupName =
      effectiveGroup === GROUP_FILTER_UNGROUPED
        ? "未分组"
        : (activeGroupById.get(effectiveGroup)?.name ?? "当前");

    if (tab === "files") {
      if (opts.recent.length === 0) {
        const empty = makeEl("div", "w-recent-empty");
        const emptyIcon = makeEl("span", "w-recent-empty-icon");
        emptyIcon.innerHTML = ICONS.clock;
        const emptyTitle = makeEl("div", "w-recent-empty-title", "暂无历史文件");
        const emptySub = makeEl("div", "w-recent-empty-sub", "打开或保存的文档会显示在这里");
        empty.append(emptyIcon, emptyTitle, emptySub);
        panel.appendChild(empty);
      } else {
        const filtered = filterItemsByGroup(opts.recent, effectiveGroup, docGroups);
        if (filtered.length === 0) {
          panel.appendChild(
            buildGroupEmptyState("files", groupName, () => {
              activeWelcomeGroupByTab.files = GROUP_FILTER_ALL;
              renderPanel();
            })
          );
        } else {
          const list = makeEl("div", "w-recent-list");
          for (const item of filtered) {
            list.appendChild(buildRecentRow(item, opts, docGroupById));
          }
          panel.appendChild(list);
        }
      }
    } else if (tab === "folders") {
      if (opts.recentFolders.length === 0) {
        const empty = makeEl("div", "w-recent-empty");
        const emptyIcon = makeEl("span", "w-recent-empty-icon");
        emptyIcon.innerHTML = ICONS.folder;
        const emptyTitle = makeEl("div", "w-recent-empty-title", "暂无历史文件夹");
        const emptySub = makeEl("div", "w-recent-empty-sub", "打开本地文件夹后将自动记录");
        empty.append(emptyIcon, emptyTitle, emptySub);
        panel.appendChild(empty);
      } else {
        const filtered = filterItemsByGroup(opts.recentFolders, effectiveGroup, folderGroups);
        if (filtered.length === 0) {
          panel.appendChild(
            buildGroupEmptyState("folders", groupName, () => {
              activeWelcomeGroupByTab.folders = GROUP_FILTER_ALL;
              renderPanel();
            })
          );
        } else {
          const list = makeEl("div", "w-recent-list");
          for (const item of filtered) {
            list.appendChild(buildRecentFolderRow(item, opts, folderGroupById));
          }
          panel.appendChild(list);
        }
      }
    } else {
      if (webDocs.length === 0) {
        const empty = makeEl("div", "w-recent-empty");
        const emptyIcon = makeEl("span", "w-recent-empty-icon");
        emptyIcon.innerHTML = ICONS.globe;
        const emptyTitle = makeEl("div", "w-recent-empty-title", "暂无网页记录");
        const emptySub = makeEl(
          "div",
          "w-recent-empty-sub",
          "仅留存手动导入或归类的链接 · 右上角可查全量网页历史"
        );
        const emptyBtn = makeEl("button", "w-recent-empty-btn", "打开网页 (⌘L)");
        emptyBtn.type = "button";
        emptyBtn.onclick = () => opts.onOpenWebUrl?.();
        empty.append(emptyIcon, emptyTitle, emptySub, emptyBtn);
        panel.appendChild(empty);
      } else {
        const filtered = filterItemsByGroup(webDocs, effectiveGroup, webGroups);
        if (filtered.length === 0) {
          panel.appendChild(
            buildGroupEmptyState("web", groupName, () => {
              activeWelcomeGroupByTab.web = GROUP_FILTER_ALL;
              renderPanel();
            })
          );
        } else {
          const MAX_WELCOME_WEB_DOCS = 24;
          const list = makeEl("div", "w-recent-list");
          const visibleWebDocs = filtered.slice(0, MAX_WELCOME_WEB_DOCS);
          for (const item of visibleWebDocs) {
            list.appendChild(buildWebDocRow(item, opts, webGroupById));
          }
          if (filtered.length > MAX_WELCOME_WEB_DOCS) {
            const moreBtn = makeEl(
              "button",
              "w-recent-more-btn",
              `显示最近 ${MAX_WELCOME_WEB_DOCS} 条（共 ${filtered.length} 条）· 在侧边栏查看全部`
            );
            moreBtn.type = "button";
            moreBtn.onclick = () => opts.onOpenWebSidebar?.();
            list.appendChild(moreBtn);
          }
          panel.appendChild(list);
        }
      }
    }
  };

  renderPanel();
  recent.appendChild(panel);
  return recent;
}

function classifyAsciiRun(ch: string): "solid" | "shadow" | "space" {
  if (ch === "█") return "solid";
  if (/[╔╗╚╝═║]/.test(ch)) return "shadow";
  return "space";
}

function buildAsciiLogo(): HTMLElement {
  const pre = makeEl("pre", "w-ascii-logo");
  pre.setAttribute("role", "img");
  pre.setAttribute("aria-label", "Pagey");

  PAGEY_ASCII_LINES.forEach((line, i) => {
    let idx = 0;
    while (idx < line.length) {
      const kind = classifyAsciiRun(line.charAt(idx));
      let end = idx + 1;
      while (end < line.length && classifyAsciiRun(line.charAt(end)) === kind) end++;
      const segment = line.slice(idx, end);
      if (kind === "solid") {
        pre.appendChild(makeEl("span", "w-ascii-solid", segment));
      } else if (kind === "shadow") {
        pre.appendChild(makeEl("span", "w-ascii-shadow", segment));
      } else {
        pre.appendChild(document.createTextNode(segment));
      }
      idx = end;
    }
    if (i < PAGEY_ASCII_LINES.length - 1) {
      pre.appendChild(document.createTextNode("\n"));
    }
  });

  return pre;
}

function buildHeroTagline(): HTMLElement {
  const sub = makeEl("div", "w-sub");
  sub.setAttribute(
    "aria-label",
    "YOUR FIRST-CHOICE EDITOR FOR EXCEL, DOCX, MARKDOWN, CSV, YAML, JSON, JSONL, XML, SQL, TXT"
  );

  const prefix = makeEl("span", "w-sub-prefix", "YOUR FIRST-CHOICE EDITOR FOR");

  const roller = makeEl("span", "w-sub-roller");
  roller.setAttribute("aria-hidden", "true");

  const track = makeEl("span", "w-sub-track");
  const rollFormats = [...HERO_FORMAT_ORDER, HERO_FORMAT_ORDER[0]!];
  for (const fmtId of rollFormats) {
    const spec = getDocFormat(fmtId);
    const word = makeEl("span", "w-sub-word", spec.heroLabel);
    word.dataset.fmt = spec.id;
    track.appendChild(word);
  }

  roller.appendChild(track);
  sub.append(prefix, roller);
  return sub;
}

function buildStarfield(container: HTMLElement): HTMLElement {
  const field = makeEl("div", "w-starfield");
  field.setAttribute("aria-hidden", "true");

  const stars = WELCOME_STAR_SLOTS.map((slot) => {
    const seq = STAR_SEQUENCES[slot.seqIdx % STAR_SEQUENCES.length]!;
    const el = makeEl("span", "w-star", seq[0]);
    el.dataset.tint = slot.tint;
    el.dataset.size = slot.size;
    el.style.left = `${slot.x}%`;
    el.style.top = `${slot.y}%`;
    field.appendChild(el);
    return { el, seq, active: false, timers: [] as number[] };
  });

  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (reducedMotion) {
    [0, 5, 9, 12, 16].forEach((idx, i) => {
      const s = stars[idx];
      if (s) s.el.textContent = i % 2 === 0 ? "✧" : "+";
    });
    return field;
  }

  let schedulerTimer = 0;
  let meteorWaveTimer = 0;
  let stopped = false;
  const meteorTimers = new Set<number>();
  const activeMeteors = new Set<HTMLElement>();

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(schedulerTimer);
    window.clearTimeout(meteorWaveTimer);
    schedulerTimer = 0;
    meteorWaveTimer = 0;
    document.removeEventListener("visibilitychange", onVisibility);
    for (const s of stars) {
      for (const tid of s.timers) window.clearTimeout(tid);
      s.timers.length = 0;
      s.active = false;
    }
    for (const tid of meteorTimers) window.clearTimeout(tid);
    meteorTimers.clear();
    for (const m of activeMeteors) m.remove();
    activeMeteors.clear();
  };

  const spawnMeteor = (delayMs: number, bandIdx: number): void => {
    if (stopped || !field.isConnected) return;
    const variant = METEOR_VARIANTS[Math.floor(Math.random() * METEOR_VARIANTS.length)]!;
    const tint = METEOR_TINTS[Math.floor(Math.random() * METEOR_TINTS.length)]!;

    const startX = 28 + Math.random() * 68;
    const startY = 3 + ((bandIdx * 13 + Math.random() * 14) % 46);
    const angle = -(22 + Math.random() * 14);
    const dist = -(280 + Math.random() * 200);
    const dur = 900 + Math.floor(Math.random() * 580);

    const el = makeEl("span", "w-meteor");
    el.dataset.tint = tint;
    el.style.left = `${startX.toFixed(1)}%`;
    el.style.top = `${startY.toFixed(1)}%`;
    el.style.setProperty("--m-angle", `${angle.toFixed(1)}deg`);
    el.style.setProperty("--m-dist", `${dist.toFixed(0)}px`);
    el.style.setProperty("--m-dur", `${dur}ms`);
    el.style.setProperty("--m-delay", `${delayMs}ms`);

    const head = makeEl("span", "w-meteor-head", variant.head);
    const tail = makeEl("span", "w-meteor-tail", variant.tail);
    el.append(head, tail);

    field.appendChild(el);
    activeMeteors.add(el);

    let done = false;
    let fallbackTid = 0;
    const onDone = (): void => {
      if (done) return;
      done = true;
      window.clearTimeout(fallbackTid);
      meteorTimers.delete(fallbackTid);
      el.removeEventListener("animationend", onDone);
      el.remove();
      activeMeteors.delete(el);
    };
    el.addEventListener("animationend", onDone, { once: true });
    fallbackTid = window.setTimeout(onDone, delayMs + dur + 400);
    meteorTimers.add(fallbackTid);
  };

  const launchMeteorShower = (): void => {
    if (stopped || !field.isConnected) return;
    const count = 3 + Math.floor(Math.random() * 2);
    const bands = [0, 1, 2, 3];
    for (let i = bands.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [bands[i], bands[j]] = [bands[j]!, bands[i]!];
    }
    for (let i = 0; i < count; i++) {
      const delay = Math.floor(Math.random() * 1101);
      spawnMeteor(delay, bands[i]!);
    }
  };

  const scheduleMeteorWave = (initial = false): void => {
    if (stopped) return;
    const waitMs = initial ? 900 : 6800 + Math.floor(Math.random() * 5200);
    meteorWaveTimer = window.setTimeout(() => {
      meteorWaveTimer = 0;
      if (stopped || !field.isConnected) {
        stop();
        return;
      }
      if (!document.hidden) {
        launchMeteorShower();
      }
      scheduleMeteorWave(false);
    }, waitMs);
  };

  const twinkleStar = (idx: number, initialDelay = 0): void => {
    const s = stars[idx];
    if (!s || s.active || stopped) return;
    s.active = true;
    const stepMs = 130 + Math.floor(Math.random() * 45);
    const peakIdx = Math.floor(s.seq.length / 2);

    s.seq.forEach((glyph, frame) => {
      const tid = window.setTimeout(() => {
        if (stopped || !field.isConnected) {
          stop();
          return;
        }
        s.el.textContent = glyph;
        const isLit = frame > 0 && frame < s.seq.length - 1;
        const isPeak = frame === peakIdx;
        s.el.classList.toggle("is-lit", isLit);
        s.el.classList.toggle("is-peak", isPeak);
        if (frame === s.seq.length - 1) {
          s.active = false;
          s.timers.length = 0;
        }
      }, initialDelay + frame * stepMs);
      s.timers.push(tid);
    });
  };

  const scheduleNext = (): void => {
    if (stopped) return;
    const waitMs = 420 + Math.floor(Math.random() * 400);
    schedulerTimer = window.setTimeout(() => {
      if (stopped || !field.isConnected) {
        stop();
        return;
      }
      if (!document.hidden) {
        const resting: number[] = [];
        let activeCount = 0;
        stars.forEach((s, i) => {
          if (s.active) activeCount++;
          else resting.push(i);
        });
        const burst = activeCount < 5 ? 3 : activeCount < 8 ? 2 : activeCount < 11 ? 1 : 0;
        for (let b = 0; b < burst && resting.length > 0; b++) {
          const pick = Math.floor(Math.random() * resting.length);
          const starIdx = resting.splice(pick, 1)[0]!;
          twinkleStar(starIdx, b * 120);
        }
      }
      scheduleNext();
    }, waitMs);
  };

  const onVisibility = (): void => {
    if (document.hidden) {
      window.clearTimeout(schedulerTimer);
      window.clearTimeout(meteorWaveTimer);
      schedulerTimer = 0;
      meteorWaveTimer = 0;
    } else if (!stopped && field.isConnected) {
      if (schedulerTimer === 0) scheduleNext();
      if (meteorWaveTimer === 0) scheduleMeteorWave(false);
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  // Seed an initial sparkle wave so the welcome sky feels lively immediately.
  const initialPool = stars.map((_, i) => i);
  for (let i = 0; i < 8 && initialPool.length > 0; i++) {
    const pick = Math.floor(Math.random() * initialPool.length);
    const starIdx = initialPool.splice(pick, 1)[0]!;
    twinkleStar(starIdx, 60 + i * 130);
  }
  scheduleNext();
  scheduleMeteorWave(true);

  starfieldCleanups.set(container, stop);
  return field;
}

export function renderWelcome(container: HTMLElement, opts: WelcomeOpts): void {
  starfieldCleanups.get(container)?.();
  starfieldCleanups.delete(container);
  groupStripCleanups.get(container)?.();
  groupStripCleanups.delete(container);
  container.innerHTML = "";

  const wrap = makeEl("div", "welcome");
  const shell = makeEl("div", "w-shell");

  /* ---- hero ---- */
  const hero = makeEl("div", "w-hero");
  hero.append(buildAsciiLogo(), buildHeroTagline());

  /* ---- body ---- */
  const cards = makeEl("div", "w-cards");
  cards.append(
    makeActionCard(
      "open",
      ICONS.file,
      "打开文件",
      "⌘O",
      "支持 .xlsx / .docx / .md / .csv 等 10 种格式",
      "01 / OPEN",
      opts.onOpen
    ),
    makeActionCard(
      "folder",
      ICONS.folder,
      "打开文件夹",
      "⌥⌘O",
      "侧边栏浏览目录内全部支持文档",
      "02 / FOLDER",
      opts.onOpenFolder
    ),
    makeActionCard(
      "new",
      ICONS.plus,
      "新建文件",
      "⌘N",
      "自选 10 种文档与代码格式 · 默认 Markdown",
      "03 / NEW",
      opts.onNew
    ),
    makeActionCard(
      "web",
      ICONS.globe,
      "打开网页",
      "⌘L",
      "博客 / 文档等任意网页 · 分组归类收藏",
      "04 / WEB",
      () => opts.onOpenWebUrl?.()
    )
  );

  const left = makeEl("div", "w-left");
  left.append(cards, buildDropZone());

  const body = makeEl("div", "w-body");
  body.append(left, buildRecentPanel(opts, container));

  /* ---- footer shortcut hints ---- */
  const shortcuts = makeEl("div", "w-shortcuts");
  shortcuts.append(
    makeShortcutHint("⌘O", "打开"),
    makeShortcutHint("⌥⌘O", "打开文件夹"),
    makeShortcutHint("⌘N", "新建文件"),
    makeShortcutHint("⌘L", "打开网页"),
    makeShortcutHint("⌘T", "新建标签页"),
    makeShortcutHint("⌘/", "快捷键")
  );

  shell.append(hero, body, shortcuts);
  wrap.append(buildStarfield(container), shell);
  container.appendChild(wrap);
}
