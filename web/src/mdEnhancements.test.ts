import { describe, expect, test } from "bun:test";
import { parseMarkdown } from "./mdCodec";
import {
  TABLE_COMPACT_MAX_WIDTH,
  classifyColumnWidths,
  classifyTableColumns,
  measureInlinesVisualWidth,
  measurePlainVisualWidth,
} from "./mdTableLayout";
import {
  buildMermaidThemeConfig,
  computeMermaidDisplayWidth,
  isDarkHex,
  isMermaidLang,
  parseCssRgbToHex,
  parseSvgViewBox,
  scopeSvgIds,
} from "./mdMermaid";

describe("mdTableLayout column classification", () => {
  test("classifies Screenshot 2 6-column table so Hydrion 版本 / commit hash stays compact", () => {
    const md = [
      "| 评测阶段与任务形态 | Hydrion 版本 | 墙钟耗时 (Hydrion vs Pi) | 工具 / Maven 耗时 | 核心计费 Token (Uncached In) | 双盲质量 / 关键结论 |",
      "| :--- | :--- | :--- | :--- | :--- | :--- |",
      "| Round 1: 只读全链路审计 × 1 题 (双轮) | `9ad9344` | `387.3s` vs `619.9s` (快 `37.5%`) | `1.06s` vs `15.17s` (0 报错) | 省 `50.7%-54.4%` | **Hydrion 88.2 vs Pi 79.4 (+8.8)**：Pi 总结前夕紧急丢标签致大规模捏造类名 |",
      "| Round 2: 只读跨三域深水区 × 3 题 (双轮) | `a5a8e80` | `2,446.1s` vs `4,100.6s` (快 `40.35%`，省 27m35s) | `6.74s` vs `54.78s` (快 `8.13x`) | 省 `20.7%-23.0%` (Output 省 `35.6%-42.1%`) | **Hydrion 85.50 vs Pi 88.67** (跨两轮四题 `86.16` vs `86.34` 战平) |",
      "| Round 3: 端到端写码 + `mvn -o` + CR × 2 题 (TA 规则 CRUD+预览、TB 知识库多租户 RAG 加固) | `ebcabe8` | `5,023.4s` vs `4,611.1s` (Pi 快 `8.2%` / Hydrion 慢 `+8.9%`，慢 412.2s) | `2,262.6s` (54 次 Maven 占 `2,242.7s`) vs `1,247.1s` (19 次 Maven 占 `865.3s`) | 仍省 `48.1%-51.6%` (`627K/743K` vs `1.30M/1.43M`，缓存命中 `97.46%` vs `93.37%`) | TA 质量基本打平，TB 质量实质分叉：`tb_hydrion` 踩入 20 步单测泥潭且在 `delete()` 引入先软删再重查致 RAG 清理失效的严重 Bug |",
    ].join("\n");

    const blocks = parseMarkdown(md);
    expect(blocks.length).toBe(1);
    const tbl = blocks[0]!;
    expect(tbl.type).toBe("table");
    if (tbl.type !== "table") return;

    const kinds = classifyTableColumns(tbl.headers, tbl.rows);
    expect(kinds).toEqual(["wide", "compact", "wide", "wide", "wide", "wide"]);
  });

  test("classifies pure-CJK short columns as compact", () => {
    const md = [
      "| 模块 | 状态 | 负责人 | 详细说明 |",
      "| --- | --- | --- | --- |",
      "| 渲染器 | 已完成 | 张三 | 负责 Markdown 表格自适应列宽与 Mermaid 离线渲染支持 |",
      "| 编辑器 | 进行中 | 李四 | 补充大文件虚拟滚动和实时双栏同步能力 |",
    ].join("\n");

    const blocks = parseMarkdown(md);
    const tbl = blocks[0]!;
    expect(tbl.type).toBe("table");
    if (tbl.type !== "table") return;

    expect(classifyTableColumns(tbl.headers, tbl.rows)).toEqual([
      "compact",
      "compact",
      "compact",
      "wide",
    ]);
  });

  test("classifies empty table columns as empty", () => {
    const kinds = classifyTableColumns([[], []], [[[], []]]);
    expect(kinds).toEqual(["empty", "empty"]);
  });

  test("measures inline code overhead, br max line, and image width", () => {
    expect(measurePlainVisualWidth("  Hydrion 版本  ")).toBe(12);
    expect(measureInlinesVisualWidth([{ type: "code", code: "9ad9344" }])).toBe(9);
    expect(
      measureInlinesVisualWidth([
        { type: "text", text: "abc" },
        { type: "br" },
        { type: "bold", children: [{ type: "text", text: "longer line" }] },
      ])
    ).toBe(11);
    expect(
      measureInlinesVisualWidth([{ type: "image", src: "a.png", alt: "x" }]) >
        TABLE_COMPACT_MAX_WIDTH
    ).toBe(true);
  });

  test("enforces exact compact boundary at TABLE_COMPACT_MAX_WIDTH", () => {
    expect(classifyColumnWidths([0, 14, 15])).toEqual(["empty", "compact", "wide"]);
  });
});

describe("mdMermaid pure helpers", () => {
  test("isMermaidLang matches mermaid info strings case-insensitively", () => {
    expect(isMermaidLang("mermaid")).toBe(true);
    expect(isMermaidLang("MERMAID")).toBe(true);
    expect(isMermaidLang("  mermaid  ")).toBe(true);
    expect(isMermaidLang("mermaid title=arch")).toBe(true);
    expect(isMermaidLang("")).toBe(false);
    expect(isMermaidLang("ts")).toBe(false);
    expect(isMermaidLang("mmd")).toBe(false);
    expect(isMermaidLang("mermaidjs")).toBe(false);
  });

  test("scopeSvgIds rewrites id, url(#...), and #id selectors cleanly", () => {
    const raw =
      '<svg id="pagey-mmd-1"><style>#pagey-mmd-1 .node{fill:#fff}</style><path marker-end="url(#pagey-mmd-1_point)"/></svg>';
    const scoped = scopeSvgIds(raw, "pagey-mmd-1", "pagey-mmd-i-9");
    expect(scoped.includes("pagey-mmd-1")).toBe(false);
    expect(scoped).toContain('id="pagey-mmd-i-9"');
    expect(scoped).toContain("#pagey-mmd-i-9 .node");
    expect(scoped).toContain("url(#pagey-mmd-i-9_point)");
  });

  test("parseSvgViewBox parses viewBox and falls back to width/height", () => {
    expect(parseSvgViewBox('<svg viewBox="0 0 2400 180"></svg>')).toEqual({
      width: 2400,
      height: 180,
    });
    expect(parseSvgViewBox('<svg viewBox="-8 -8 512.5 256.25"></svg>')).toEqual({
      width: 512.5,
      height: 256.25,
    });
    expect(parseSvgViewBox('<svg width="420px" height="200"></svg>')).toEqual({
      width: 420,
      height: 200,
    });
    expect(parseSvgViewBox('<svg width="100%"></svg>')).toBeNull();
  });

  test("computeMermaidDisplayWidth preserves readability across narrow, medium, and wide diagrams", () => {
    expect(computeMermaidDisplayWidth(500, 900, 1)).toEqual({
      cssWidth: "500px",
      maxWidth: "100%",
      scrollable: false,
    });
    expect(computeMermaidDisplayWidth(1100, 900, 1)).toEqual({
      cssWidth: "100%",
      maxWidth: "1100px",
      scrollable: false,
    });
    expect(computeMermaidDisplayWidth(2400, 900, 1)).toEqual({
      cssWidth: "2400px",
      maxWidth: "none",
      scrollable: true,
    });
  });

  test("parseCssRgbToHex normalizes hex/rgb and alpha-composites semi-transparent colors", () => {
    expect(parseCssRgbToHex("#abc", "#000000")).toBe("#aabbcc");
    expect(parseCssRgbToHex("#112233", "#000000")).toBe("#112233");
    expect(parseCssRgbToHex("rgb(10, 20, 30)", "#000000")).toBe("#0a141e");
    // 10% white over #1b1f27 -> ~#32353d (not blinding white #ffffff)
    expect(parseCssRgbToHex("rgba(255, 255, 255, 0.1)", "#000000", "#1b1f27")).toBe("#32353d");
    expect(parseCssRgbToHex("rgba(15, 23, 42, 0.055)", "#000000", "#ffffff")).toBe("#f2f2f3");
    expect(parseCssRgbToHex("invalid-color", "#123456")).toBe("#123456");
  });

  test("isDarkHex & buildMermaidThemeConfig produce strict-safe 6-digit hex theme variables", () => {
    expect(isDarkHex("#1b1f27")).toBe(true);
    expect(isDarkHex("#ffffff")).toBe(false);

    for (const palette of [
      {
        bg: "rgb(255, 255, 255)",
        fg: "rgb(30, 36, 48)",
        fgSecondary: "rgb(74, 85, 104)",
        codeBg: "rgb(241, 243, 247)",
        border: "rgba(15, 23, 42, 0.1)",
        accent: "#7c3aed",
        font: "sans-serif",
        isAscii: false,
      },
      {
        bg: "#1b1f27",
        fg: "rgb(229, 233, 240)",
        fgSecondary: "rgb(180, 188, 203)",
        codeBg: "#13161d",
        border: "rgba(255, 255, 255, 0.11)",
        accent: "#a78bfa",
        font: "ui-monospace, monospace",
        isAscii: true,
      },
    ]) {
      const cfg = buildMermaidThemeConfig(palette);
      expect(cfg.securityLevel).toBe("strict");
      expect(cfg.suppressErrorRendering).toBe(true);
      const tv = cfg.themeVariables as Record<string, unknown>;
      for (const [k, v] of Object.entries(tv)) {
        if (typeof v === "string" && k !== "fontFamily" && k !== "fontSize") {
          expect(/^#[0-9a-f]{6}$/.test(v)).toBe(true);
        }
      }
    }
  });
});
