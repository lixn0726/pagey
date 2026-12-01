import { describe, expect, test } from "bun:test";
import type { WebDocItem } from "./api";
import {
  WEB_GROUP_COLORS,
  WEB_PROVIDERS,
  collectWebDocTags,
  detectWebProvider,
  displayWebDocTitle,
  filterWebDocs,
  formatWebUrlHost,
  isPlaceholderWebTitle,
  isTransientWebUrl,
  normalizeInputWebUrl,
  parseTagsInput,
} from "./webDocs";

function makeItem(overrides: Partial<WebDocItem> = {}): WebDocItem {
  return {
    id: "doc-1",
    url: "https://www.kdocs.cn/l/abc123",
    canonicalUrl: "https://www.kdocs.cn/l/abc123",
    title: "Q4 规划文档",
    provider: "kdocs",
    tags: [],
    visitCount: 1,
    firstVisitedAt: 1000,
    lastVisitedAt: 1000,
    ...overrides,
  };
}

describe("WEB_PROVIDERS and WEB_GROUP_COLORS", () => {
  test("defines metadata for all 8 providers", () => {
    const keys = Object.keys(WEB_PROVIDERS);
    expect(keys.sort()).toEqual([
      "dingtalk",
      "feishu",
      "google",
      "kdocs",
      "notion",
      "tencent",
      "web",
      "yuque",
    ]);
    for (const key of keys) {
      const meta = WEB_PROVIDERS[key as keyof typeof WEB_PROVIDERS];
      expect(meta.label.length > 0).toBe(true);
      expect(meta.shortLabel.length > 0).toBe(true);
      expect(meta.badgeClass.startsWith("wp-")).toBe(true);
    }
  });

  test("defines group color palette including default", () => {
    expect(WEB_GROUP_COLORS.map((c) => c.id)).toEqual([
      "",
      "blue",
      "green",
      "amber",
      "purple",
      "rose",
      "slate",
    ]);
  });
});

describe("normalizeInputWebUrl", () => {
  test("normalizes valid http/https and schemeless URLs", () => {
    expect(normalizeInputWebUrl("  kdocs.cn/l/abc123  ")).toEqual({
      url: "https://kdocs.cn/l/abc123",
      canonicalUrl: "https://kdocs.cn/l/abc123",
    });

    expect(normalizeInputWebUrl("localhost:3000/doc")).toEqual({
      url: "http://localhost:3000/doc",
      canonicalUrl: "http://localhost:3000/doc",
    });

    expect(
      normalizeInputWebUrl("https://www.feishu.cn/docx/xyz/?utm_source=share&b=2&a=1#sec")
    ).toEqual({
      url: "https://www.feishu.cn/docx/xyz/?utm_source=share&b=2&a=1#sec",
      canonicalUrl: "https://www.feishu.cn/docx/xyz?a=1&b=2",
    });
  });

  test("rejects empty, whitespace, invalid hosts, and non-web schemes", () => {
    expect(normalizeInputWebUrl("")).toBeNull();
    expect(normalizeInputWebUrl("   ")).toBeNull();
    expect(normalizeInputWebUrl("not a url")).toBeNull();
    expect(normalizeInputWebUrl("hello")).toBeNull();
    expect(normalizeInputWebUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeInputWebUrl("data:text/html,hi")).toBeNull();
    expect(normalizeInputWebUrl("file:///etc/passwd")).toBeNull();
    expect(normalizeInputWebUrl("ftp://example.com/a")).toBeNull();
  });
});

describe("detectWebProvider", () => {
  test("detects supported providers and falls back to web", () => {
    expect(detectWebProvider("https://www.kdocs.cn/l/123")).toBe("kdocs");
    expect(detectWebProvider("https://kdocs.wps.cn/l/123")).toBe("kdocs");
    expect(detectWebProvider("https://company.feishu.cn/docx/abc")).toBe("feishu");
    expect(detectWebProvider("https://www.larkoffice.com/wiki/abc")).toBe("feishu");
    expect(detectWebProvider("https://alidocs.dingtalk.com/i/nodes/1")).toBe("dingtalk");
    expect(detectWebProvider("https://docs.qq.com/doc/DQ123")).toBe("tencent");
    expect(detectWebProvider("https://www.notion.so/Page-123")).toBe("notion");
    expect(detectWebProvider("https://my.notion.site/Public-1")).toBe("notion");
    expect(detectWebProvider("https://www.yuque.com/org/repo/doc")).toBe("yuque");
    expect(detectWebProvider("https://docs.google.com/document/d/1/edit")).toBe("google");
    expect(detectWebProvider("https://example.com/guide")).toBe("web");
  });
});

describe("isTransientWebUrl", () => {
  test("flags auth hosts, oauth redirects, and blank/non-http URLs", () => {
    expect(isTransientWebUrl("")).toBe(true);
    expect(isTransientWebUrl("about:blank")).toBe(true);
    expect(isTransientWebUrl("https://accounts.google.com/o/oauth2/auth")).toBe(true);
    expect(isTransientWebUrl("https://passport.feishu.cn/suite/passport/page")).toBe(true);
    expect(
      isTransientWebUrl("https://example.com/oauth/authorize?redirect_uri=https://app.com")
    ).toBe(true);
    expect(isTransientWebUrl("https://www.kdocs.cn/l/abc123")).toBe(false);
    expect(isTransientWebUrl("https://www.notion.so/auth-guide-123")).toBe(false);
  });
});

describe("isPlaceholderWebTitle and displayWebDocTitle", () => {
  test("detects placeholder titles including raw URL or host", () => {
    expect(isPlaceholderWebTitle("")).toBe(true);
    expect(isPlaceholderWebTitle("无标题")).toBe(true);
    expect(isPlaceholderWebTitle("Loading...")).toBe(true);
    expect(isPlaceholderWebTitle("https://www.kdocs.cn/l/abc", "https://www.kdocs.cn/l/abc")).toBe(true);
    expect(isPlaceholderWebTitle("kdocs.cn/l/abc", "https://kdocs.cn/l/abc")).toBe(true);
    expect(isPlaceholderWebTitle("kdocs.cn", "https://www.kdocs.cn/l/abc")).toBe(true);
    expect(isPlaceholderWebTitle("研发周报", "https://www.kdocs.cn/l/abc")).toBe(false);
  });

  test("prefers alias, then non-placeholder title, then host", () => {
    expect(
      displayWebDocTitle(makeItem({ alias: "我的别名", title: "原标题" }))
    ).toBe("我的别名");
    expect(
      displayWebDocTitle(makeItem({ alias: "  ", title: "原标题" }))
    ).toBe("原标题");
    expect(
      displayWebDocTitle(makeItem({ title: "Loading...", url: "https://www.feishu.cn/docx/1" }))
    ).toBe("feishu.cn");
    expect(formatWebUrlHost("https://www.notion.so/abc")).toBe("notion.so");
  });
});

describe("parseTagsInput and collectWebDocTags", () => {
  test("splits on commas, Chinese commas, and whitespace, trims #, deduplicates case-insensitively", () => {
    expect(parseTagsInput("#PRD, 设计，#prd 评审  #Review")).toEqual([
      "PRD",
      "设计",
      "评审",
      "Review",
    ]);
    expect(parseTagsInput(" , ，  # ")).toEqual([]);
  });

  test("aggregates tag counts across items", () => {
    const items = [
      makeItem({ id: "1", tags: ["PRD", "核心", "prd"] }),
      makeItem({ id: "2", tags: ["prd", "设计"] }),
      makeItem({ id: "3", tags: ["设计", "归档"] }),
    ];
    expect(collectWebDocTags(items)).toEqual([
      { tag: "PRD", count: 2 },
      { tag: "设计", count: 2 },
      { tag: "归档", count: 1 },
      { tag: "核心", count: 1 },
    ]);
  });
});

describe("filterWebDocs", () => {
  const items: WebDocItem[] = [
    makeItem({
      id: "1",
      title: "产品需求",
      alias: "核心 PRD",
      provider: "feishu",
      groupId: "g-work",
      tags: ["PRD", "Q4"],
      note: "重点跟进",
      pinned: false,
      lastVisitedAt: 200,
    }),
    makeItem({
      id: "2",
      title: "团队周报",
      provider: "kdocs",
      groupId: undefined,
      tags: ["周报"],
      pinned: true,
      lastVisitedAt: 100,
    }),
    makeItem({
      id: "3",
      title: "架构设计",
      url: "https://www.yuque.com/team/arch",
      canonicalUrl: "https://www.yuque.com/team/arch",
      provider: "yuque",
      groupId: "g-tech",
      tags: ["架构", "PRD"],
      pinned: false,
      lastVisitedAt: 300,
    }),
  ];

  test("supports all/ungrouped/specific groupId filters and pinned-first recency sorting", () => {
    expect(filterWebDocs(items, {}).map((i) => i.id)).toEqual(["2", "3", "1"]);
    expect(filterWebDocs(items, { groupId: "__all__" }).map((i) => i.id)).toEqual([
      "2",
      "3",
      "1",
    ]);
    expect(filterWebDocs(items, { groupId: "__ungrouped__" }).map((i) => i.id)).toEqual([
      "2",
    ]);
    expect(filterWebDocs(items, { groupId: "g-work" }).map((i) => i.id)).toEqual(["1"]);
  });

  test("filters by provider, tag, and query across alias/title/url/note/tags", () => {
    expect(filterWebDocs(items, { provider: "yuque" }).map((i) => i.id)).toEqual(["3"]);
    expect(filterWebDocs(items, { tag: "#prd" }).map((i) => i.id)).toEqual(["3", "1"]);
    expect(filterWebDocs(items, { query: "重点跟进" }).map((i) => i.id)).toEqual(["1"]);
    expect(filterWebDocs(items, { query: "yuque.com" }).map((i) => i.id)).toEqual(["3"]);
    expect(filterWebDocs(items, { query: "核心 prd" }).map((i) => i.id)).toEqual(["1"]);
  });
});
