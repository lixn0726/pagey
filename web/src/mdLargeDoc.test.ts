import { describe, expect, test } from "bun:test";
import {
  MD_LARGE_CHARS_THRESHOLD,
  MD_LARGE_LINES_THRESHOLD,
  computeBlockStats,
  computeMdStats,
  extractOutlineFast,
  extractOutlineFromBlocks,
  extractOutlineFromRawBlocks,
  findRawBlockAtLine,
  findRawBlockAtOffset,
  isLargeMarkdownText,
  parseMarkdown,
  parseSingleRawBlock,
  serializeInlines,
  serializeMarkdown,
  splitRawMarkdownBlocks,
} from "./mdCodec";
import {
  MdHistory,
  applyRedoDiff,
  applyUndoDiff,
  computeMinimalDiff,
} from "./mdHistory";

describe("MdHistory incremental diff undo/redo", () => {
  test("computes minimal diffs and round-trips multi-step undo/redo", () => {
    const d = computeMinimalDiff("hello world", "hello brave world");
    expect(d).toEqual({ start: 6, removed: "", inserted: "brave " });
    expect(applyRedoDiff("hello world", d)).toBe("hello brave world");
    expect(applyUndoDiff("hello brave world", d)).toBe("hello world");

    const hist = new MdHistory("# Title\n\nBody text", {
      source: false,
      caret: { blockIdx: 1, charOff: 4 },
    });

    expect(
      hist.commit("# Title\n\nBody text updated", {
        source: false,
        caret: { blockIdx: 1, charOff: 17 },
      })
    ).toBe(true);
    expect(
      hist.commit("# Title 2\n\nBody text updated", {
        source: true,
        sourceSel: [8, 9],
      })
    ).toBe(true);

    expect(hist.canUndo()).toBe(true);
    const u1 = hist.undo();
    expect(u1?.md).toBe("# Title\n\nBody text updated");
    expect(u1?.caret).toEqual({ source: false, caret: { blockIdx: 1, charOff: 17 } });

    const u2 = hist.undo();
    expect(u2?.md).toBe("# Title\n\nBody text");
    expect(u2?.caret).toEqual({ source: false, caret: { blockIdx: 1, charOff: 4 } });
    expect(hist.canUndo()).toBe(false);

    const r1 = hist.redo();
    expect(r1?.md).toBe("# Title\n\nBody text updated");

    // Truncates redo tail on divergent commit
    hist.commit("# Title\n\nBody text branched", { source: false });
    expect(hist.canRedo()).toBe(false);
    expect(hist.getCurrentMd()).toBe("# Title\n\nBody text branched");
  });

  test("preserves full 25+ step undo history on a 6 MB ASCII document with tiny patch memory", () => {
    const base = "a".repeat(6 * 1024 * 1024);
    const hist = new MdHistory(base, { source: true, sourceSel: [0, 0] });

    let cur = base;
    for (let i = 0; i < 25; i++) {
      cur = `${cur.slice(0, 100)}[edit-${i}]${cur.slice(100)}`;
      hist.commit(cur, { source: true, sourceSel: [100, 100] });
    }

    expect(hist.getEntryCount()).toBe(25);
    expect(hist.getTotalPatchBytes()).toBeLessThan(10_000);

    for (let i = 0; i < 25; i++) {
      const res = hist.undo();
      expect(res).not.toBeNull();
    }
    expect(hist.getCurrentMd().length).toBe(base.length);
  });
});

describe("mdCodec fast raw block splitter & incremental helpers", () => {
  const richFixture = [
    "# Heading One",
    "",
    "Paragraph line one",
    "Paragraph line two with **bold** and `code`.",
    "",
    "> Quote line 1",
    "> Quote line 2",
    "",
    "- bullet 1",
    "  - [x] nested task",
    "1. first ordered",
    "2. second ordered",
    "  1. nested ordered",
    "3. third ordered",
    "",
    "---",
    "",
    "```ts",
    "# Not a heading inside code fence",
    "const x = 1;",
    "```",
    "",
    "| Col A | Col B |",
    "| :--- | ---: |",
    "| v1 | v2 |",
    "| v3 | v4 |",
    "",
    "~~~",
    "tilde fence",
    "~~~",
  ].join("\n");

  test("splitRawMarkdownBlocks + parseSingleRawBlock matches parseMarkdown", () => {
    const full = parseMarkdown(richFixture);
    const raw = splitRawMarkdownBlocks(richFixture);
    expect(raw.length).toBe(full.length);

    const parsedViaRaw = raw.map((r) => parseSingleRawBlock(richFixture, r));
    expect(parsedViaRaw).toEqual(full);

    // Ordered list numbers match renumberOrderedLists/serializeMarkdown
    const olNums = raw.filter((r) => r.listKind === "ol").map((r) => r.olNum);
    expect(olNums).toEqual([1, 2, 1, 3]);
  });

  test("extractOutlineFast matches extractOutlineFromBlocks and skips fenced headings", () => {
    const expected = extractOutlineFromBlocks(parseMarkdown(richFixture));
    const fast = extractOutlineFast(richFixture);
    expect(fast).toEqual(expected);
    expect(fast.length).toBe(1);
    expect(fast[0]?.text).toBe("Heading One");
  });

  test("computeBlockStats matches computeMdStats across blocks and separators", () => {
    const blocks = parseMarkdown(richFixture);
    const fullMd = serializeMarkdown(blocks);
    const expected = computeMdStats(fullMd, false, "preview");

    let chars = 0;
    let words = 0;
    let lines = 1;
    const olCounters = new Map<number, number>();

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i]!;
      const prev = i > 0 ? blocks[i - 1]! : null;
      if (prev) {
        const sameFlow =
          (prev.type === "list_item" &&
            b.type === "list_item" &&
            (prev.listKind === b.listKind || b.level > 0)) ||
          (prev.type === "quote" && b.type === "quote");
        lines += sameFlow ? 1 : 2;
      }
      if (b.type === "list_item" && b.listKind === "ol") {
        for (const lvl of Array.from(olCounters.keys())) {
          if (lvl > b.level) olCounters.delete(lvl);
        }
        const num = (olCounters.get(b.level) ?? 0) + 1;
        olCounters.set(b.level, num);
        const body = serializeInlines(b.inlines);
        const st = computeBlockStats(body);
        chars += String(num).length + 1 + st.chars;
        words += 1 + st.words;
        lines += st.newlines;
      } else {
        if (b.type !== "list_item") {
          olCounters.clear();
        } else {
          for (const lvl of Array.from(olCounters.keys())) {
            if (lvl >= b.level) olCounters.delete(lvl);
          }
        }
        const st = computeBlockStats(serializeMarkdown([b]));
        chars += st.chars;
        words += st.words;
        lines += st.newlines;
      }
    }

    expect(chars).toBe(expected.chars);
    expect(words).toBe(expected.words);
    expect(lines).toBe(expected.lines);
  });

  test("isLargeMarkdownText triggers on char count or line count", () => {
    expect(isLargeMarkdownText("short\ntext")).toBe(false);
    expect(isLargeMarkdownText("a".repeat(MD_LARGE_CHARS_THRESHOLD))).toBe(true);
    expect(isLargeMarkdownText("\n".repeat(MD_LARGE_LINES_THRESHOLD - 1))).toBe(true);
  });

  test("splitTableRow does not blow up on 10,000 unclosed backticks", () => {
    const pathological = "| " + "`".repeat(10_000) + " | col2 |\n| --- | --- |\n| a | b |";
    const t0 = performance.now();
    const blocks = parseMarkdown(pathological);
    const elapsed = performance.now() - t0;
    expect(blocks[0]?.type).toBe("table");
    expect(elapsed).toBeLessThan(150);
  });

  test("5 MB (~50,000-line) Markdown indexing & viewport parsing completes quickly", () => {
    const chunk =
      "## Section Heading\n\nThis is a regular paragraph with **bold**, *italic*, and `inline code`.\n\n1. Item one\n2. Item two\n\n```ts\nconst answer = 42;\n```\n\n";
    const repeatCount = Math.ceil((5 * 1024 * 1024) / chunk.length);
    const bigMd = chunk.repeat(repeatCount);

    const tDetect = performance.now();
    expect(isLargeMarkdownText(bigMd)).toBe(true);
    expect(performance.now() - tDetect).toBeLessThan(20);

    const tIndex = performance.now();
    const rawBlocks = splitRawMarkdownBlocks(bigMd);
    const indexMs = performance.now() - tIndex;
    expect(rawBlocks.length > 10_000).toBe(true);
    expect(indexMs).toBeLessThan(600);

    const tOutline = performance.now();
    const outline = extractOutlineFromRawBlocks(bigMd, rawBlocks);
    expect(outline.length).toBe(repeatCount);
    expect(performance.now() - tOutline).toBeLessThan(400);

    const tWindow = performance.now();
    for (let i = 0; i < 60; i++) {
      parseSingleRawBlock(bigMd, rawBlocks[i]!);
    }
    expect(performance.now() - tWindow).toBeLessThan(60);

    const mid = Math.floor(bigMd.length / 2);
    expect(findRawBlockAtOffset(rawBlocks, mid) > 0).toBe(true);
    expect(findRawBlockAtLine(rawBlocks, 1000) > 0).toBe(true);
  });
});
