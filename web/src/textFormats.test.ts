import { describe, expect, test } from "bun:test";
import {
  CODE_LANG_ORDER,
  CORE_TEXT_LANG_ORDER,
  TEXT_FORMATS,
  extractTextOutline,
  formatText,
  inferTextLang,
  validateText,
} from "./textFormats";

describe("textFormats code language extensions and standalone core order", () => {
  test("CORE_TEXT_LANG_ORDER keeps only the 6 core formats", () => {
    expect([...CORE_TEXT_LANG_ORDER]).toEqual([
      "yaml",
      "json",
      "jsonl",
      "xml",
      "sql",
      "txt",
    ]);
    expect([...CODE_LANG_ORDER]).toEqual([
      "java",
      "go",
      "rust",
      "typescript",
      "tsx",
      "javascript",
      "jsx",
    ]);
  });

  test("inferTextLang resolves code extensions, aliases, and unknown text fallback", () => {
    expect(inferTextLang("Main.java")).toBe("java");
    expect(inferTextLang("src/main.go")).toBe("go");
    expect(inferTextLang("src/lib.rs")).toBe("rust");
    expect(inferTextLang("index.ts")).toBe("typescript");
    expect(inferTextLang("mod.mts")).toBe("typescript");
    expect(inferTextLang("mod.cts")).toBe("typescript");
    expect(inferTextLang("App.tsx")).toBe("tsx");
    expect(inferTextLang("index.js")).toBe("javascript");
    expect(inferTextLang("index.mjs")).toBe("javascript");
    expect(inferTextLang("index.cjs")).toBe("javascript");
    expect(inferTextLang("App.jsx")).toBe("jsx");

    expect(inferTextLang("Makefile")).toBe("txt");
    expect(inferTextLang("Cargo.toml")).toBe("txt");
    expect(inferTextLang(".env")).toBe("txt");

    expect(inferTextLang("unknown", "ts")).toBe("typescript");
    expect(inferTextLang("unknown", "js")).toBe("javascript");
    expect(inferTextLang("unknown", "rs")).toBe("rust");
    expect(inferTextLang("unknown", "golang")).toBe("go");
  });

  test("code language metadata disables lint/format/minify cleanly", () => {
    for (const lang of CODE_LANG_ORDER) {
      const meta = TEXT_FORMATS[lang];
      expect(meta.canFormat).toBe(false);
      expect(meta.canMinify).toBe(false);
      expect(meta.canLint).toBe(false);
      expect(validateText("hello()", lang)).toEqual([]);
      expect(extractTextOutline("hello()", lang)).toEqual([]);
      expect(formatText("hello()", lang, "pretty").ok).toBe(false);
    }
  });
});
