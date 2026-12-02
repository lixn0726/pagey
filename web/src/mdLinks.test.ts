import { describe, expect, test } from "bun:test";
import { parseMarkdown, sanitizeMdUrl, serializeMarkdown } from "./mdCodec";
import {
  findHeadingBlockByAnchor,
  findMarkdownLinkAtLineOffset,
  resolveMdLinkTarget,
} from "./mdLinks";

describe("sanitizeMdUrl & mdCodec file:// link preservation", () => {
  test("preserves file:// URLs while rejecting obfuscated/bare file schemes and javascript:", () => {
    expect(sanitizeMdUrl("file:///Users/felix/notes/01.req.json")).toBe(
      "file:///Users/felix/notes/01.req.json"
    );
    expect(sanitizeMdUrl("file://localhost/tmp/report.md")).toBe(
      "file://localhost/tmp/report.md"
    );
    expect(sanitizeMdUrl("file&#58;///etc/passwd")).toBe("");
    expect(sanitizeMdUrl("file:/etc/passwd")).toBe("");
    expect(sanitizeMdUrl("javascript:alert(1)")).toBe("");
  });

  test("parseMarkdown and serializeMarkdown round-trip file:// and relative links", () => {
    const md =
      "| [01.req.json](01.req.json) | [report](file:///tmp/report.md) | [web](https://example.com) |\n| --- | --- | --- |\n| a | b | c |";
    const blocks = parseMarkdown(md);
    const out = serializeMarkdown(blocks);
    expect(out).toContain("[01.req.json](01.req.json)");
    expect(out).toContain("[report](file:///tmp/report.md)");
    expect(out).toContain("[web](https://example.com)");
  });
});

describe("resolveMdLinkTarget", () => {
  const baseDoc = "/Users/felix/docs/uat/uat-verification.md";

  test("resolves relative paths against currentDocPath", () => {
    expect(resolveMdLinkTarget("01.req.json", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/uat/01.req.json",
      rawTarget: "01.req.json",
    });
    expect(resolveMdLinkTarget("./01.req.json", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/uat/01.req.json",
      rawTarget: "./01.req.json",
    });
    expect(resolveMdLinkTarget("sub/a.md", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/uat/sub/a.md",
      rawTarget: "sub/a.md",
    });
    expect(resolveMdLinkTarget("../shared/b.xlsx", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/shared/b.xlsx",
      rawTarget: "../shared/b.xlsx",
    });
    expect(resolveMdLinkTarget("sub\\01.req.json", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/uat/sub/01.req.json",
      rawTarget: "sub\\01.req.json",
    });
  });

  test("handles percent encoding, malformed %, queries, and line/section fragments", () => {
    expect(resolveMdLinkTarget("./my%20doc%20%231.md", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/uat/my doc #1.md",
      rawTarget: "./my%20doc%20%231.md",
    });
    expect(resolveMdLinkTarget("./中文%20报告.md", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/uat/中文 报告.md",
      rawTarget: "./中文%20报告.md",
    });
    expect(resolveMdLinkTarget("./100%done.txt", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/uat/100%done.txt",
      rawTarget: "./100%done.txt",
    });
    expect(resolveMdLinkTarget("./01.req.json?raw=1#L12-L30", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/uat/01.req.json",
      rawTarget: "./01.req.json?raw=1#L12-L30",
      line: 12,
      fragment: "L12-L30",
    });
    expect(resolveMdLinkTarget("./guide.md#section", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/uat/guide.md",
      rawTarget: "./guide.md#section",
      fragment: "section",
    });
  });

  test("returns unresolved-relative when currentDocPath is empty/unsaved", () => {
    expect(resolveMdLinkTarget("01.req.json", "")).toEqual({
      kind: "unresolved-relative",
      rawTarget: "01.req.json",
    });
  });

  test("resolves absolute POSIX paths, file:// URLs, and ~/ paths", () => {
    expect(resolveMdLinkTarget("/tmp/a/../b.json", "")).toEqual({
      kind: "local",
      path: "/tmp/b.json",
      rawTarget: "/tmp/a/../b.json",
    });
    expect(resolveMdLinkTarget("file:///Users/felix/a%20b.md#L5", "")).toEqual({
      kind: "local",
      path: "/Users/felix/a b.md",
      rawTarget: "file:///Users/felix/a%20b.md#L5",
      line: 5,
      fragment: "L5",
    });
    expect(resolveMdLinkTarget("file://localhost/tmp/test.json", "")).toEqual({
      kind: "local",
      path: "/tmp/test.json",
      rawTarget: "file://localhost/tmp/test.json",
    });
    expect(resolveMdLinkTarget("file://remote-host/share/a.md", "")).toEqual({
      kind: "invalid",
    });
    expect(resolveMdLinkTarget("~/notes/todo.md", "")).toEqual({
      kind: "local",
      path: "~/notes/todo.md",
      rawTarget: "~/notes/todo.md",
    });
    expect(resolveMdLinkTarget("~/a/../b.md", "")).toEqual({
      kind: "local",
      path: "~/b.md",
      rawTarget: "~/a/../b.md",
    });
  });

  test("handles web, mailto, hash anchors, protocol-relative, data, and invalid URLs", () => {
    expect(resolveMdLinkTarget("https://example.com/a?b=1#c", baseDoc)).toEqual({
      kind: "web",
      url: "https://example.com/a?b=1#c",
    });
    expect(resolveMdLinkTarget("http://localhost:8080/health", baseDoc)).toEqual({
      kind: "web",
      url: "http://localhost:8080/health",
    });
    expect(resolveMdLinkTarget("mailto:dev@example.com", baseDoc)).toEqual({
      kind: "mailto",
      url: "mailto:dev@example.com",
    });
    expect(resolveMdLinkTarget("#%E6%A0%87%E9%A2%98", baseDoc)).toEqual({
      kind: "hash",
      fragment: "标题",
    });
    expect(resolveMdLinkTarget("//example.com/foo", baseDoc)).toEqual({
      kind: "invalid",
    });
    expect(resolveMdLinkTarget("data:image/png;base64,AAAA", baseDoc)).toEqual({
      kind: "invalid",
    });
    expect(resolveMdLinkTarget("javascript:alert(1)", baseDoc)).toEqual({
      kind: "invalid",
    });
    expect(resolveMdLinkTarget("<./01.req.json>", baseDoc)).toEqual({
      kind: "local",
      path: "/Users/felix/docs/uat/01.req.json",
      rawTarget: "./01.req.json",
    });
  });
});

describe("findHeadingBlockByAnchor", () => {
  const outline = [
    { index: 0, level: 1, text: "Overview & Setup" },
    { index: 3, level: 2, text: "三、关键样本 Req / Resp" },
    { index: 8, level: 2, text: "Details" },
    { index: 12, level: 2, text: "Details" },
    { index: 16, level: 2, text: "Details" },
  ];

  test("matches ASCII, CJK, punctuation, and duplicate headings", () => {
    expect(findHeadingBlockByAnchor(outline, "overview--setup")).toBe(0);
    expect(findHeadingBlockByAnchor(outline, "三关键样本-req--resp")).toBe(3);
    expect(findHeadingBlockByAnchor(outline, "三、关键样本 Req / Resp")).toBe(3);
    expect(findHeadingBlockByAnchor(outline, "details")).toBe(8);
    expect(findHeadingBlockByAnchor(outline, "details-1")).toBe(12);
    expect(findHeadingBlockByAnchor(outline, "details-2")).toBe(16);
    expect(findHeadingBlockByAnchor(outline, "missing-section")).toBeNull();
  });
});

describe("findMarkdownLinkAtLineOffset", () => {
  test("extracts links inside Markdown table rows and inline code labels", () => {
    const line = "| #15 | [`01.req.json`](./01.req.json) | [01.resp.json](01.resp.json) |";
    const firstStart = line.indexOf("[`01.req.json`]");
    const secondStart = line.indexOf("[01.resp.json]");

    expect(findMarkdownLinkAtLineOffset(line, firstStart + 3)).toBe("./01.req.json");
    expect(findMarkdownLinkAtLineOffset(line, secondStart + 5)).toBe("01.resp.json");
    expect(findMarkdownLinkAtLineOffset(line, 2)).toBeNull();
    expect(findMarkdownLinkAtLineOffset(line, firstStart - 2)).toBeNull();
  });

  test("skips images and inline code spans, handles nested brackets, parens, angle targets, titles, autolinks, and bare URLs", () => {
    const imgLine = "![alt](assets/pic.png) and `[not](a-link)`";
    expect(findMarkdownLinkAtLineOffset(imgLine, 4)).toBeNull();
    expect(findMarkdownLinkAtLineOffset(imgLine, imgLine.indexOf("not"))).toBeNull();

    const nestedImgLink = "[![img](a.png)](./doc.md)";
    expect(findMarkdownLinkAtLineOffset(nestedImgLink, 3)).toBe("./doc.md");

    const wikiLine = "[Wiki](https://en.wikipedia.org/wiki/Foo_(bar))";
    expect(findMarkdownLinkAtLineOffset(wikiLine, 2)).toBe(
      "https://en.wikipedia.org/wiki/Foo_(bar)"
    );

    const angleLine = '[spec](<./my docs/spec 1.md> "Spec Doc")';
    expect(findMarkdownLinkAtLineOffset(angleLine, 10)).toBe("./my docs/spec 1.md");

    const autoLine = "See <https://example.com/a> or <file:///tmp/x.json>";
    expect(findMarkdownLinkAtLineOffset(autoLine, 8)).toBe("https://example.com/a");
    expect(findMarkdownLinkAtLineOffset(autoLine, autoLine.indexOf("file://"))).toBe(
      "file:///tmp/x.json"
    );

    const bareLine = "Visit (https://example.com/docs_(v2)).";
    expect(findMarkdownLinkAtLineOffset(bareLine, bareLine.indexOf("https://"))).toBe(
      "https://example.com/docs_(v2)"
    );
  });
});
