import { describe, expect, test } from "bun:test";
import type { WebHistoryEntry } from "./api";
import {
  filterWebHistory,
  formatHistoryClockTime,
  formatHistoryDayLabel,
  groupWebHistoryByDay,
} from "./webHistory";

function makeEntry(overrides: Partial<WebHistoryEntry> = {}): WebHistoryEntry {
  return {
    id: "wh-1",
    day: "2026-05-15",
    url: "https://www.kdocs.cn/l/abc123",
    canonicalUrl: "https://www.kdocs.cn/l/abc123",
    title: "Q2 产品路线图",
    provider: "kdocs",
    visitedAt: new Date(2026, 4, 15, 10, 30).getTime(),
    visitCount: 1,
    ...overrides,
  };
}

describe("formatHistoryDayLabel", () => {
  test("formats today, yesterday, and day before yesterday in local calendar time", () => {
    const now = new Date(2026, 4, 15, 0, 5); // 2026-05-15 00:05 local
    expect(formatHistoryDayLabel("2026-05-15", now)).toBe("今天 · 5月15日");
    expect(formatHistoryDayLabel("2026-05-14", now)).toBe("昨天 · 5月14日");
    expect(formatHistoryDayLabel("2026-05-13", now)).toBe("前天 · 5月13日");
  });

  test("formats older days in same year with weekday", () => {
    const now = new Date(2026, 4, 15, 23, 55); // 2026-05-15 23:55 local
    // 2026-05-12 is Tuesday (周二)
    expect(formatHistoryDayLabel("2026-05-12", now)).toBe("5月12日 · 周二");
    // 2026-05-10 is Sunday (周日)
    expect(formatHistoryDayLabel("2026-05-10", now)).toBe("5月10日 · 周日");
  });

  test("handles cross-year yesterday/day-before-yesterday and previous year dates", () => {
    const jan2 = new Date(2026, 0, 2, 12, 0);
    expect(formatHistoryDayLabel("2026-01-01", jan2)).toBe("昨天 · 1月1日");
    expect(formatHistoryDayLabel("2025-12-31", jan2)).toBe("前天 · 12月31日");
    // 2025-12-25 is Thursday (周四)
    expect(formatHistoryDayLabel("2025-12-25", jan2)).toBe("2025年12月25日 · 周四");
  });

  test("returns raw string for invalid day formats or impossible calendar dates", () => {
    const now = new Date(2026, 4, 15, 12, 0);
    expect(formatHistoryDayLabel("2026-02-30", now)).toBe("2026-02-30");
    expect(formatHistoryDayLabel("invalid", now)).toBe("invalid");
    expect(formatHistoryDayLabel("", now)).toBe("");
  });
});

describe("formatHistoryClockTime", () => {
  test("formats local timestamp as zero-padded HH:mm", () => {
    expect(formatHistoryClockTime(new Date(2026, 4, 15, 0, 5).getTime())).toBe("00:05");
    expect(formatHistoryClockTime(new Date(2026, 4, 15, 9, 8).getTime())).toBe("09:08");
    expect(formatHistoryClockTime(new Date(2026, 4, 15, 14, 32).getTime())).toBe("14:32");
    expect(formatHistoryClockTime(new Date(2026, 4, 15, 23, 59).getTime())).toBe("23:59");
  });

  test("returns empty string for invalid or non-positive timestamps", () => {
    expect(formatHistoryClockTime(0)).toBe("");
    expect(formatHistoryClockTime(-100)).toBe("");
    expect(formatHistoryClockTime(Number.NaN)).toBe("");
    expect(formatHistoryClockTime(Number.POSITIVE_INFINITY)).toBe("");
  });
});

describe("filterWebHistory", () => {
  const entries: WebHistoryEntry[] = [
    makeEntry({
      id: "1",
      title: "Q2 产品路线图",
      url: "https://www.kdocs.cn/l/abc?from=share",
      canonicalUrl: "https://www.kdocs.cn/l/abc",
      provider: "kdocs",
    }),
    makeEntry({
      id: "2",
      title: "团队周报 Weekly Sync",
      url: "https://acme.feishu.cn/docx/xyz999",
      canonicalUrl: "https://acme.feishu.cn/docx/xyz999",
      provider: "feishu",
    }),
    makeEntry({
      id: "3",
      title: "API Reference",
      url: "https://docs.google.com/document/d/123/edit",
      canonicalUrl: "https://docs.google.com/document/d/123/edit",
      provider: "google",
    }),
    makeEntry({
      id: "4",
      title: "Architecture RFC",
      url: "https://example.org/rfc/42",
      canonicalUrl: "https://example.org/rfc/42",
      provider: "web",
    }),
  ];

  test("returns copy of all entries when query is empty or whitespace", () => {
    const all = filterWebHistory(entries, "   ");
    expect(all.length).toBe(4);
    expect(all === entries).toBe(false);
  });

  test("matches case-insensitively across title, url, canonicalUrl, and provider labels", () => {
    expect(filterWebHistory(entries, "路线图").map((e) => e.id)).toEqual(["1"]);
    expect(filterWebHistory(entries, "FROM=SHARE").map((e) => e.id)).toEqual(["1"]);
    expect(filterWebHistory(entries, "飞书文档").map((e) => e.id)).toEqual(["2"]);
    expect(filterWebHistory(entries, "google docs").map((e) => e.id)).toEqual(["3"]);
    expect(filterWebHistory(entries, "网页").map((e) => e.id)).toEqual(["4"]);
  });

  test("requires all whitespace-separated tokens to match (multi-token AND)", () => {
    expect(filterWebHistory(entries, "飞书 weekly").map((e) => e.id)).toEqual(["2"]);
    expect(filterWebHistory(entries, "飞书 金山")).toEqual([]);
    expect(filterWebHistory(entries, "example rfc 42").map((e) => e.id)).toEqual(["4"]);
  });
});

describe("groupWebHistoryByDay", () => {
  test("returns empty array for empty entries", () => {
    expect(groupWebHistoryByDay([])).toEqual([]);
  });

  test("groups entries by day descending and sorts within each day by visitedAt descending", () => {
    const now = new Date(2026, 4, 15, 18, 0);
    const t = (day: number, hour: number, min: number) =>
      new Date(2026, 4, day, hour, min).getTime();

    const input: WebHistoryEntry[] = [
      makeEntry({ id: "old-1", day: "2026-05-12", visitedAt: t(12, 9, 0), title: "May 12 morning" }),
      makeEntry({ id: "today-early", day: "2026-05-15", visitedAt: t(15, 8, 15), title: "Today 08:15" }),
      makeEntry({ id: "yest-1", day: "2026-05-14", visitedAt: t(14, 14, 0), title: "Yesterday 14:00" }),
      makeEntry({ id: "today-late", day: "2026-05-15", visitedAt: t(15, 17, 45), title: "Today 17:45" }),
      makeEntry({ id: "yest-2", day: "2026-05-14", visitedAt: t(14, 19, 30), title: "Yesterday 19:30" }),
    ];

    const snapshotBefore = input.map((e) => e.id);
    const groups = groupWebHistoryByDay(input, now);

    // Does not mutate caller array
    expect(input.map((e) => e.id)).toEqual(snapshotBefore);

    expect(groups.map((g) => ({ day: g.day, label: g.label }))).toEqual([
      { day: "2026-05-15", label: "今天 · 5月15日" },
      { day: "2026-05-14", label: "昨天 · 5月14日" },
      { day: "2026-05-12", label: "5月12日 · 周二" },
    ]);

    expect(groups[0]?.entries.map((e) => e.id)).toEqual(["today-late", "today-early"]);
    expect(groups[1]?.entries.map((e) => e.id)).toEqual(["yest-2", "yest-1"]);
    expect(groups[2]?.entries.map((e) => e.id)).toEqual(["old-1"]);
  });
});
