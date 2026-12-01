import { describe, expect, test } from "bun:test";
import type { WebDocGroup } from "./api";
import {
  GROUP_FILTER_ALL,
  GROUP_FILTER_UNGROUPED,
  computeGroupCounts,
  filterItemsByGroup,
  resolveEffectiveGroupFilter,
} from "./groupStrip";

function makeGroup(overrides: Partial<WebDocGroup> & { id: string; name: string }): WebDocGroup {
  return {
    createdAt: 1000,
    order: 0,
    ...overrides,
  };
}

describe("computeGroupCounts", () => {
  test("handles empty items and empty groups", () => {
    const counts = computeGroupCounts([], []);
    expect(counts.total).toBe(0);
    expect(counts.ungrouped).toBe(0);
    expect(counts.byGroup.size).toBe(0);
  });

  test("counts items by group and treats missing, empty, or orphan groupId as ungrouped", () => {
    const groups: WebDocGroup[] = [
      makeGroup({ id: "g1", name: "工作", color: "blue", order: 0 }),
      makeGroup({ id: "g2", name: "阅读", color: "green", order: 1 }),
      makeGroup({ id: "g3", name: "空分组", order: 2 }),
    ];

    const items = [
      { id: "a", groupId: "g1" },
      { id: "b", groupId: "g1" },
      { id: "c", groupId: "g2" },
      { id: "d" },
      { id: "e", groupId: "" },
      { id: "f", groupId: "deleted-group" },
    ];

    const counts = computeGroupCounts(items, groups);
    expect(counts.total).toBe(6);
    expect(counts.ungrouped).toBe(3);
    expect(counts.byGroup.get("g1")).toBe(2);
    expect(counts.byGroup.get("g2")).toBe(1);
    expect(counts.byGroup.get("g3")).toBe(0);
    expect(counts.byGroup.has("deleted-group")).toBe(false);
  });

  test("counts all items as ungrouped when groups list is empty", () => {
    const items = [{ groupId: "orphan-1" }, { groupId: undefined }, {}];
    const counts = computeGroupCounts(items, []);
    expect(counts.total).toBe(3);
    expect(counts.ungrouped).toBe(3);
    expect(counts.byGroup.size).toBe(0);
  });
});

describe("filterItemsByGroup", () => {
  const groups: WebDocGroup[] = [
    makeGroup({ id: "g1", name: "工作" }),
    makeGroup({ id: "g2", name: "生活" }),
  ];

  const items = [
    { id: "1", groupId: "g1" },
    { id: "2", groupId: "g2" },
    { id: "3" },
    { id: "4", groupId: "" },
    { id: "5", groupId: "orphan-group" },
  ];

  test("returns all items for GROUP_FILTER_ALL", () => {
    const filtered = filterItemsByGroup(items, GROUP_FILTER_ALL, groups);
    expect(filtered.map((i) => i.id)).toEqual(["1", "2", "3", "4", "5"]);
    expect(filtered === items).toBe(false);
  });

  test("returns ungrouped items including empty and orphan groupIds for GROUP_FILTER_UNGROUPED", () => {
    const filtered = filterItemsByGroup(items, GROUP_FILTER_UNGROUPED, groups);
    expect(filtered.map((i) => i.id)).toEqual(["3", "4", "5"]);
  });

  test("returns matching items for a specific groupId", () => {
    expect(filterItemsByGroup(items, "g1", groups).map((i) => i.id)).toEqual(["1"]);
    expect(filterItemsByGroup(items, "g2", groups).map((i) => i.id)).toEqual(["2"]);
    expect(filterItemsByGroup(items, "missing", groups)).toEqual([]);
  });

  test("handles empty items list", () => {
    expect(filterItemsByGroup([], GROUP_FILTER_ALL, groups)).toEqual([]);
    expect(filterItemsByGroup([], GROUP_FILTER_UNGROUPED, groups)).toEqual([]);
    expect(filterItemsByGroup([], "g1", groups)).toEqual([]);
  });
});

describe("resolveEffectiveGroupFilter", () => {
  const groups: WebDocGroup[] = [
    makeGroup({ id: "g1", name: "工作" }),
    makeGroup({ id: "g2", name: "资料" }),
  ];

  test("preserves built-in filters and existing group IDs", () => {
    expect(resolveEffectiveGroupFilter(GROUP_FILTER_ALL, groups)).toBe(GROUP_FILTER_ALL);
    expect(resolveEffectiveGroupFilter(GROUP_FILTER_UNGROUPED, groups)).toBe(
      GROUP_FILTER_UNGROUPED
    );
    expect(resolveEffectiveGroupFilter("g1", groups)).toBe("g1");
    expect(resolveEffectiveGroupFilter("g2", groups)).toBe("g2");
  });

  test("falls back to GROUP_FILTER_ALL for deleted, unknown, or empty groupId", () => {
    expect(resolveEffectiveGroupFilter("deleted-g", groups)).toBe(GROUP_FILTER_ALL);
    expect(resolveEffectiveGroupFilter("", groups)).toBe(GROUP_FILTER_ALL);
    expect(resolveEffectiveGroupFilter("g1", [])).toBe(GROUP_FILTER_ALL);
  });
});
