import type { WebDocGroup, WebGroupColor } from "./api";
import { ICONS, openMenu } from "./ui";
import { WEB_GROUP_COLORS } from "./webDocs";

export const GROUP_FILTER_ALL = "__all__";
export const GROUP_FILTER_UNGROUPED = "__ungrouped__";

export function computeGroupCounts(
  items: ReadonlyArray<{ groupId?: string }>,
  groups: ReadonlyArray<WebDocGroup>
): { total: number; ungrouped: number; byGroup: Map<string, number> } {
  const validGroupIds = new Set(groups.map((g) => g.id).filter(Boolean));
  const byGroup = new Map<string, number>();
  for (const id of validGroupIds) {
    byGroup.set(id, 0);
  }

  let ungrouped = 0;
  for (const item of items) {
    const gid = item.groupId;
    if (gid && validGroupIds.has(gid)) {
      byGroup.set(gid, (byGroup.get(gid) ?? 0) + 1);
    } else {
      ungrouped += 1;
    }
  }

  return {
    total: items.length,
    ungrouped,
    byGroup,
  };
}

export function filterItemsByGroup<T extends { groupId?: string }>(
  items: ReadonlyArray<T>,
  selectedGroupId: string,
  groups: ReadonlyArray<WebDocGroup>
): T[] {
  if (!selectedGroupId || selectedGroupId === GROUP_FILTER_ALL) {
    return [...items];
  }
  if (selectedGroupId === GROUP_FILTER_UNGROUPED) {
    const validGroupIds = new Set(groups.map((g) => g.id).filter(Boolean));
    return items.filter((item) => !item.groupId || !validGroupIds.has(item.groupId));
  }
  return items.filter((item) => item.groupId === selectedGroupId);
}

export function resolveEffectiveGroupFilter(
  selectedGroupId: string,
  groups: ReadonlyArray<WebDocGroup>
): string {
  if (
    selectedGroupId === GROUP_FILTER_ALL ||
    selectedGroupId === GROUP_FILTER_UNGROUPED
  ) {
    return selectedGroupId;
  }
  if (selectedGroupId && groups.some((g) => g.id === selectedGroupId)) {
    return selectedGroupId;
  }
  return GROUP_FILTER_ALL;
}

export interface GroupStripOpts {
  groups: WebDocGroup[];
  items: ReadonlyArray<{ groupId?: string }>;
  selectedGroupId: string;
  compact?: boolean;
  onSelect: (groupId: string) => void;
  onCreateGroup?: () => void;
  onRenameGroup?: (group: WebDocGroup) => void;
  onRecolorGroup?: (group: WebDocGroup, color: WebGroupColor) => void;
  onDeleteGroup?: (group: WebDocGroup) => void;
}

export function createGroupStrip(opts: GroupStripOpts): {
  el: HTMLElement;
  destroy: () => void;
} {
  const effectiveSelected = resolveEffectiveGroupFilter(opts.selectedGroupId, opts.groups);
  const counts = computeGroupCounts(opts.items, opts.groups);

  const el = document.createElement("div");
  el.className = opts.compact ? "group-strip is-compact" : "group-strip";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "group-strip-nav is-prev";
  prevBtn.setAttribute("aria-label", "向左滑动分组");
  prevBtn.title = "向左滑动分组";
  prevBtn.innerHTML = ICONS.chevronLeft;

  const track = document.createElement("div");
  track.className = "group-strip-track";
  track.setAttribute("role", "tablist");
  track.setAttribute("aria-label", "按分组筛选");

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "group-strip-nav is-next";
  nextBtn.setAttribute("aria-label", "向右滑动分组");
  nextBtn.title = "向右滑动分组";
  nextBtn.innerHTML = ICONS.chevronRight;

  const scrollTrackBy = (direction: -1 | 1): void => {
    const step = Math.max(120, track.clientWidth * 0.6) * direction;
    if (typeof track.scrollBy === "function") {
      track.scrollBy({ left: step, behavior: "smooth" });
    } else {
      track.scrollLeft += step;
    }
  };

  prevBtn.onclick = () => scrollTrackBy(-1);
  nextBtn.onclick = () => scrollTrackBy(1);

  let activePill: HTMLButtonElement | null = null;

  const makePill = (
    id: string,
    labelText: string,
    count: number,
    group?: WebDocGroup
  ): HTMLButtonElement => {
    const active = id === effectiveSelected;
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = active ? "group-pill active" : "group-pill";
    pill.dataset.groupId = id;
    pill.setAttribute("role", "tab");
    pill.setAttribute("aria-selected", String(active));
    pill.title = labelText;

    if (group) {
      const dot = document.createElement("span");
      dot.className = "web-group-dot";
      if (group.color) dot.classList.add(`wd-dot-${group.color}`);
      pill.appendChild(dot);
    }

    const labelEl = document.createElement("span");
    labelEl.className = "group-pill-label";
    labelEl.textContent = labelText;

    const countEl = document.createElement("span");
    countEl.className = "group-pill-count";
    countEl.textContent = String(count);

    pill.append(labelEl, countEl);
    pill.onclick = () => opts.onSelect(id);

    if (group) {
      pill.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        openMenu({ x: e.clientX, y: e.clientY }, [
          {
            label: "重命名分组",
            icon: ICONS.edit,
            disabled: !opts.onRenameGroup,
            onSelect: () => opts.onRenameGroup?.(group),
          },
          {
            label: "更改颜色",
            icon: ICONS.palette,
            disabled: !opts.onRecolorGroup,
            children: WEB_GROUP_COLORS.map((c) => ({
              label: c.label,
              checked: (group.color ?? "") === c.id,
              onSelect: () => opts.onRecolorGroup?.(group, c.id),
            })),
          },
          { type: "sep" },
          {
            label: "删除分组",
            icon: ICONS.trash,
            danger: true,
            disabled: !opts.onDeleteGroup,
            onSelect: () => opts.onDeleteGroup?.(group),
          },
        ]);
      };
    }

    if (active) activePill = pill;
    return pill;
  };

  track.appendChild(makePill(GROUP_FILTER_ALL, "全部", counts.total));

  const sortedGroups = [...opts.groups].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0)
  );
  for (const group of sortedGroups) {
    track.appendChild(
      makePill(group.id, group.name, counts.byGroup.get(group.id) ?? 0, group)
    );
  }

  if (counts.ungrouped > 0 || opts.groups.length > 0) {
    track.appendChild(makePill(GROUP_FILTER_UNGROUPED, "未分组", counts.ungrouped));
  }

  el.append(prevBtn, track, nextBtn);

  if (opts.onCreateGroup) {
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "group-strip-add";
    addBtn.title = "新建分组";
    addBtn.setAttribute("aria-label", "新建分组");
    addBtn.innerHTML = ICONS.plus;
    addBtn.onclick = () => opts.onCreateGroup?.();
    el.appendChild(addBtn);
  }

  let destroyed = false;

  const syncOverflow = (): void => {
    if (destroyed) return;
    const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
    const overflowLeft = track.scrollLeft > 2;
    const overflowRight = maxScroll > 2 && track.scrollLeft < maxScroll - 2;

    el.classList.toggle("is-overflow-left", overflowLeft);
    el.classList.toggle("is-overflow-right", overflowRight);

    prevBtn.disabled = !overflowLeft;
    prevBtn.hidden = !overflowLeft;
    prevBtn.setAttribute("aria-hidden", String(!overflowLeft));

    nextBtn.disabled = !overflowRight;
    nextBtn.hidden = !overflowRight;
    nextBtn.setAttribute("aria-hidden", String(!overflowRight));
  };

  const onWheel = (e: WheelEvent): void => {
    if (track.scrollWidth > track.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      track.scrollLeft += e.deltaY;
    }
  };

  const onScroll = (): void => syncOverflow();

  track.addEventListener("wheel", onWheel, { passive: false });
  track.addEventListener("scroll", onScroll, { passive: true });

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => syncOverflow());
    resizeObserver.observe(track);
    resizeObserver.observe(el);
  }

  syncOverflow();

  let rafId = 0;
  if (typeof requestAnimationFrame === "function") {
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      if (destroyed) return;
      if (activePill && typeof activePill.scrollIntoView === "function") {
        activePill.scrollIntoView({ inline: "nearest", block: "nearest" });
      }
      syncOverflow();
    });
  }

  return {
    el,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (rafId && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      track.removeEventListener("wheel", onWheel);
      track.removeEventListener("scroll", onScroll);
      resizeObserver?.disconnect();
      resizeObserver = null;
    },
  };
}
