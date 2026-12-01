import { describe, expect, test } from "bun:test";
import type { Doc, RecentItem } from "./api";
import {
  buildExcerptTargets,
  buildNativeExcerptMenuSpec,
  effectiveExcerptBookPath,
  formatExcerptDate,
  formatExcerptForTarget,
  htmlFragmentToMarkdown,
  isWritableExcerptDoc,
  joinTextWithBlankLine,
  type ExcerptPayload,
} from "./excerpt";
import type { DocTab } from "./store";

function makeTab(id: string, doc: Doc | null): DocTab {
  return {
    id,
    doc,
    sheetData: [],
    sheetStyle: [],
    sheetMerges: [],
    sheetWidths: [],
    sheetFreeze: [],
    sheetPage: [],
    sheetIdx: 0,
    dirty: false,
    outlineOpen: false,
    scrollTop: 0,
    scrollLeft: 0,
  };
}

function makeRecent(
  path: string,
  kind: string,
  name = path.split("/").pop() ?? path
): RecentItem {
  return { path, name, kind, openedAt: 1000 };
}

type FakeNode = {
  nodeType: number;
  nodeValue?: string | null;
  tagName?: string;
  className?: string;
  attrs?: Record<string, string>;
  childNodes: FakeNode[];
  textContent?: string;
  getAttribute?: (name: string) => string | null;
  querySelector?: (sel: string) => FakeNode | null;
};

function txt(value: string): FakeNode {
  return {
    nodeType: 3,
    nodeValue: value,
    childNodes: [],
    textContent: value,
  };
}

function el(
  tag: string,
  attrs: Record<string, string> = {},
  children: FakeNode[] = []
): FakeNode {
  const node: FakeNode = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    className: attrs.class ?? "",
    attrs,
    childNodes: children,
    get textContent(): string {
      return children.map((c) => c.textContent ?? c.nodeValue ?? "").join("");
    },
    getAttribute(name: string): string | null {
      return Object.prototype.hasOwnProperty.call(attrs, name)
        ? (attrs[name] ?? null)
        : null;
    },
    querySelector(sel: string): FakeNode | null {
      const target = sel.toLowerCase();
      for (const child of children) {
        if (child.nodeType === 1 && child.tagName?.toLowerCase() === target) {
          return child;
        }
        const deep = child.querySelector?.(sel);
        if (deep) return deep;
      }
      return null;
    },
  };
  return node;
}

describe("isWritableExcerptDoc", () => {
  test("accepts md, docx, and plain txt documents", () => {
    expect(isWritableExcerptDoc("md", "notes.md")).toBe("md");
    expect(isWritableExcerptDoc("docx", "report.docx")).toBe("docx");
    expect(isWritableExcerptDoc("text", "readme.txt", "txt")).toBe("txt");
    expect(isWritableExcerptDoc("text", "untitled", "txt")).toBe("txt");
    expect(isWritableExcerptDoc("text", "memo.txt")).toBe("txt");
  });

  test("infers writable kind from extension when kind is empty", () => {
    expect(isWritableExcerptDoc("", "/tmp/a.md")).toBe("md");
    expect(isWritableExcerptDoc("", "/tmp/a.markdown")).toBe("md");
    expect(isWritableExcerptDoc("", "/tmp/a.docx")).toBe("docx");
    expect(isWritableExcerptDoc("", "/tmp/a.txt")).toBe("txt");
  });

  test("rejects spreadsheets, web tabs, and structured/code text files", () => {
    expect(isWritableExcerptDoc("xlsx", "sheet.xlsx")).toBeNull();
    expect(isWritableExcerptDoc("csv", "data.csv")).toBeNull();
    expect(isWritableExcerptDoc("web", "https://example.com")).toBeNull();
    expect(isWritableExcerptDoc("text", "config.json", "json")).toBeNull();
    expect(isWritableExcerptDoc("text", "data.jsonl", "jsonl")).toBeNull();
    expect(isWritableExcerptDoc("text", "app.yaml", "yaml")).toBeNull();
    expect(isWritableExcerptDoc("text", "pom.xml", "xml")).toBeNull();
    expect(isWritableExcerptDoc("text", "query.sql", "sql")).toBeNull();
    expect(isWritableExcerptDoc("text", "main.go", "go")).toBeNull();
    expect(isWritableExcerptDoc("", "/tmp/data.yml")).toBeNull();
    expect(isWritableExcerptDoc("", "/tmp/sheet.xlsx")).toBeNull();
    expect(isWritableExcerptDoc("", "/tmp/data.csv")).toBeNull();
  });
});

describe("htmlFragmentToMarkdown", () => {
  test("returns empty string for blank html and strips tags cleanly in fallback mode", () => {
    expect(htmlFragmentToMarkdown("")).toBe("");
    expect(htmlFragmentToMarkdown("   \n\t  ")).toBe("");

    const html =
      '<style>.x{color:red}</style><script>alert(1)</script><p>Hello &amp; <b>World</b></p><p>Line&nbsp;2<br/>Line 3</p>';
    const md = htmlFragmentToMarkdown(html);
    expect(md.includes("alert(1)")).toBe(false);
    expect(md.includes("color:red")).toBe(false);
    expect(md).toContain("Hello & World");
    expect(md).toContain("Line 2\nLine 3");
  });

  test("converts rich HTML elements using DOMParser when available", () => {
    const body = el("body", {}, [
      el("script", {}, [txt("bad()")]),
      el("style", {}, [txt("body{}")]),
      el("noscript", {}, [txt("hidden")]),
      el("h2", {}, [txt("Section Title")]),
      el("p", {}, [
        txt("Text with "),
        el("strong", {}, [txt("bold")]),
        txt(", "),
        el("em", {}, [txt("italic")]),
        txt(", "),
        el("del", {}, [txt("old")]),
        txt(", "),
        el("code", {}, [txt("a`b")]),
        txt(" and "),
        el("a", { href: "/docs/guide#intro" }, [txt("Ref [1]")]),
        txt(" and "),
        el("a", { href: "javascript:alert(1)" }, [txt("ignored")]),
      ]),
      el("pre", {}, [
        el("code", { class: "language-ts" }, [txt("const x = 1;\n")]),
      ]),
      el("ul", {}, [
        el("li", {}, [
          txt("Parent"),
          el("ol", {}, [el("li", {}, [txt("Child 1")]), el("li", {}, [txt("Child 2")])]),
        ]),
        el("li", {}, [txt("Second")]),
      ]),
      el("blockquote", {}, [el("p", {}, [txt("Inner quote")]), el("p", {}, [txt("Line 2")])]),
    ]);

    const origDOMParser = globalThis.DOMParser;
    (globalThis as unknown as { DOMParser: unknown }).DOMParser = class {
      parseFromString(): { body: FakeNode } {
        return { body };
      }
    };
    try {
      const md = htmlFragmentToMarkdown("<ignored/>", "https://example.com/blog/post");
      expect(md.includes("bad()")).toBe(false);
      expect(md.includes("body{}")).toBe(false);
      expect(md.includes("hidden")).toBe(false);
      expect(md).toContain("## Section Title");
      expect(md).toContain("**bold**");
      expect(md).toContain("*italic*");
      expect(md).toContain("~~old~~");
      expect(md).toContain("``a`b``");
      expect(md).toContain("[Ref \\[1\\]](https://example.com/docs/guide#intro)");
      expect(md.includes("javascript:")).toBe(false);
      expect(md).toContain("```ts\nconst x = 1;\n```");
      expect(md).toContain("- Parent\n  1. Child 1\n  2. Child 2\n- Second");
      expect(md).toContain("> Inner quote\n>\n> Line 2");
      expect(/\n{3,}/.test(md)).toBe(false);
    } finally {
      (globalThis as unknown as { DOMParser: unknown }).DOMParser = origDOMParser;
    }
  });
});

describe("formatExcerptForTarget", () => {
  const fixedDate = new Date(2026, 11, 1);

  test("formats local date as YYYY-MM-DD", () => {
    expect(formatExcerptDate(fixedDate)).toBe("2026-12-01");
  });

  test("formats web excerpt for markdown with escaped title brackets and plainText mode", () => {
    const payload: ExcerptPayload = {
      text: "\r\n\u200BFirst line\n\nSecond line\r\n",
      source: {
        kind: "web",
        url: "https://example.com/a",
        title: "Spec [Draft] v1",
      },
    };

    const rich = formatExcerptForTarget(payload, "md", {
      plainText: false,
      date: fixedDate,
    });
    expect(rich.markdown).toBe(
      "> First line\n>\n> Second line\n>\n> —— [Spec \\[Draft\\] v1](https://example.com/a) · 2026-12-01"
    );

    const plain = formatExcerptForTarget(payload, "md", {
      plainText: true,
      date: fixedDate,
    });
    expect(plain.markdown).toBe("First line\n\nSecond line");
  });

  test("formats code doc excerpt for markdown as fenced code block handling triple-backtick collisions", () => {
    const payload: ExcerptPayload = {
      text: 'const md = "```ts\\ncode\\n```";',
      source: {
        kind: "doc",
        name: "snippet.ts",
        path: "/tmp/snippet.ts",
        docKind: "text",
        lang: "typescript",
      },
    };

    const res = formatExcerptForTarget(payload, "md", {
      plainText: false,
      date: fixedDate,
    });
    expect(res.markdown).toBe(
      '````typescript\nconst md = "```ts\\ncode\\n```";\n````\n> —— 《snippet.ts》 · 2026-12-01'
    );
  });

  test("formats txt excerpts with and without attribution", () => {
    const payload: ExcerptPayload = {
      text: "Hello\nWorld",
      source: {
        kind: "doc",
        name: "notes.md",
        path: "/tmp/notes.md",
        docKind: "md",
      },
    };

    expect(
      formatExcerptForTarget(payload, "txt", { plainText: false, date: fixedDate })
    ).toEqual({
      text: "Hello\nWorld\n—— 来源：《notes.md》 · 2026-12-01",
    });

    expect(
      formatExcerptForTarget(payload, "txt", { plainText: true, date: fixedDate })
    ).toEqual({
      text: "Hello\nWorld",
    });
  });

  test("formats docx excerpts into Quote/Normal blocks and handles empty fallback", () => {
    const payload: ExcerptPayload = {
      text: "Para 1\n\nPara 2",
      source: {
        kind: "web",
        url: "https://example.com",
        title: "Example",
      },
    };

    const withSource = formatExcerptForTarget(payload, "docx", {
      plainText: false,
      date: fixedDate,
    });
    expect(withSource.blocks).toEqual([
      { orig: -1, type: "p", style: "Quote", text: "Para 1", segs: [{ t: "Para 1" }] },
      { orig: -1, type: "p", style: "Quote", text: "Para 2", segs: [{ t: "Para 2" }] },
      {
        orig: -1,
        type: "p",
        style: "Quote",
        text: "—— Example (https://example.com) · 2026-12-01",
        segs: [
          {
            t: "—— Example (https://example.com) · 2026-12-01",
            i: true,
            c: "#6b7280",
          },
        ],
      },
    ]);

    const emptyPlain = formatExcerptForTarget(
      { text: "", source: payload.source },
      "docx",
      { plainText: true, date: fixedDate }
    );
    expect(emptyPlain.blocks).toEqual([
      { orig: -1, type: "p", style: "Normal", text: "", segs: [{ t: "" }] },
    ]);
  });
});

describe("buildExcerptTargets and buildNativeExcerptMenuSpec", () => {
  test("orders opposite split tab first, deduplicates open default book, excludes source, and caps recent at 6", () => {
    const srcWeb = makeTab("tab-web", {
      kind: "web",
      name: "Article",
      path: "https://example.com",
    });
    const oppTab = makeTab("tab-opp", {
      kind: "md",
      name: "notes.md",
      path: "/docs/notes.md",
    });
    const bookTab = makeTab("tab-book", {
      kind: "md",
      name: "摘抄本.md",
      path: "/docs/book.md",
    });
    const xlsxTab = makeTab("tab-xlsx", {
      kind: "xlsx",
      name: "data.xlsx",
      path: "/docs/data.xlsx",
    });
    const docxTab = makeTab("tab-docx", {
      kind: "docx",
      name: "report.docx",
      path: "/docs/report.docx",
    });

    const recent: RecentItem[] = [
      makeRecent("/docs/notes.md", "md"), // already open
      makeRecent("/docs/book.md", "md"), // already open as book
      makeRecent("/docs/sheet.xlsx", "xlsx"), // not writable
      makeRecent("/docs/r1.md", "md"),
      makeRecent("/docs/r2.docx", "docx"),
      makeRecent("/docs/r3.txt", "text"),
      makeRecent("/docs/r4.md", "md"),
      makeRecent("/docs/r5.md", "md"),
      makeRecent("/docs/r6.md", "md"),
      makeRecent("/docs/r7.md", "md"),
    ];

    const targets = buildExcerptTargets({
      tabs: [srcWeb, docxTab, xlsxTab, bookTab, oppTab],
      panes: ["tab-web", "tab-opp"],
      activePane: 0,
      recent,
      prefs: {
        excerptBookPath: "/docs/book.md",
        defaultExcerptBookPath: "/docs/default.md",
      },
      sourceTabId: "tab-web",
    });

    expect(targets.map((t) => [t.kind, t.label, t.badge])).toEqual([
      ["tab", "notes.md", "右侧"],
      ["tab", "report.docx", "已打开"],
      ["tab", "摘抄本.md", "默认摘抄本"],
      ["recent", "r1.md", undefined],
      ["recent", "r2.docx", undefined],
      ["recent", "r3.txt", undefined],
      ["recent", "r4.md", undefined],
      ["recent", "r5.md", undefined],
      ["recent", "r6.md", undefined],
      ["recent", "r7.md", undefined],
    ]);

    const menuSpec = buildNativeExcerptMenuSpec(targets, true);
    expect(menuSpec.plainText).toBe(true);
    const recentItems = menuSpec.items.filter((it) => it.section === "recent");
    expect(recentItems.length).toBe(6);
    expect(menuSpec.items.slice(-2)).toEqual([
      {
        action: "new-md",
        label: "新建 Markdown 并写入",
        docKind: "md",
        section: "create",
      },
      {
        action: "picker",
        label: "更多目标…",
        section: "create",
      },
    ]);
  });

  test("includes default book target with createIfMissing when not open, and excludes sourcePath", () => {
    const srcDoc = makeTab("tab-src", {
      kind: "md",
      name: "source.md",
      path: "/docs/source.md",
    });
    const oppDoc = makeTab("tab-opp", {
      kind: "text",
      name: "log.txt",
      path: "/docs/log.txt",
      lang: "txt",
    });

    const targets = buildExcerptTargets({
      tabs: [oppDoc, srcDoc],
      panes: ["tab-opp", "tab-src"],
      activePane: 1,
      recent: [makeRecent("/docs/source.md", "md"), makeRecent("/docs/other.md", "md")],
      prefs: {
        excerptBookPath: "  ",
        defaultExcerptBookPath: "/docs/clippings.md",
      },
      sourceTabId: "tab-src",
      sourcePath: "/docs/source.md",
    });

    expect(targets.map((t) => [t.kind, t.label, t.badge, t.createIfMissing])).toEqual([
      ["tab", "log.txt", "左侧", undefined],
      ["default-book", "clippings.md", "默认摘抄本", true],
      ["recent", "other.md", undefined, undefined],
    ]);

    const menuSpec = buildNativeExcerptMenuSpec(targets, false);
    expect(menuSpec.items.find((i) => i.action === "default-book")?.section).toBe("book");
  });
});

describe("effectiveExcerptBookPath and joinTextWithBlankLine", () => {
  test("prefers custom excerptBookPath over defaultExcerptBookPath", () => {
    expect(
      effectiveExcerptBookPath({
        excerptBookPath: " /custom.md ",
        defaultExcerptBookPath: "/default.md",
      })
    ).toBe("/custom.md");
    expect(
      effectiveExcerptBookPath({
        excerptBookPath: "   ",
        defaultExcerptBookPath: "/default.md",
      })
    ).toBe("/default.md");
    expect(effectiveExcerptBookPath({})).toBe("");
  });

  test("joins text with a single blank line separator", () => {
    expect(joinTextWithBlankLine("", "hello")).toBe("hello");
    expect(joinTextWithBlankLine("   \n\n  ", "hello")).toBe("hello");
    expect(joinTextWithBlankLine("existing\n\n  \n", "hello")).toBe(
      "existing\n\nhello"
    );
  });
});
