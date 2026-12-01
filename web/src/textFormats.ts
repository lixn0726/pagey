import { loadAll, YAMLException } from "js-yaml";
import type { CodeTextLang, CoreTextLang, TextLang } from "./api";
import type { OutlineItem } from "./docx";

export type { CodeTextLang, CoreTextLang, TextLang };

export interface TextFormatMeta {
  lang: TextLang;
  label: string;
  tip: string;
  defaultExt: string;
  exts: readonly string[];
  indentSize: number;
  canFormat: boolean;
  canMinify: boolean;
  canLint: boolean;
}

export interface TextDiagnostic {
  from: number;
  to: number;
  line: number;
  col: number;
  message: string;
  severity: "error" | "warning";
}

export const TEXT_FORMATS: Record<TextLang, TextFormatMeta> = {
  yaml: {
    lang: "yaml",
    label: "YAML",
    tip: "YAML 配置文件",
    defaultExt: ".yaml",
    exts: [".yaml", ".yml"],
    indentSize: 2,
    canFormat: false,
    canMinify: false,
    canLint: true,
  },
  json: {
    lang: "json",
    label: "JSON",
    tip: "JSON 数据文件",
    defaultExt: ".json",
    exts: [".json"],
    indentSize: 2,
    canFormat: true,
    canMinify: true,
    canLint: true,
  },
  jsonl: {
    lang: "jsonl",
    label: "JSONL",
    tip: "JSON Lines 文件 (.jsonl)",
    defaultExt: ".jsonl",
    exts: [".jsonl", ".ndjson"],
    indentSize: 2,
    canFormat: false,
    canMinify: true,
    canLint: true,
  },
  xml: {
    lang: "xml",
    label: "XML",
    tip: "XML 结构化文档",
    defaultExt: ".xml",
    exts: [".xml"],
    indentSize: 2,
    canFormat: true,
    canMinify: true,
    canLint: true,
  },
  sql: {
    lang: "sql",
    label: "SQL",
    tip: "SQL 查询与脚本",
    defaultExt: ".sql",
    exts: [".sql"],
    indentSize: 2,
    canFormat: true,
    canMinify: true,
    canLint: false,
  },
  txt: {
    lang: "txt",
    label: "TXT",
    tip: "纯文本文档",
    defaultExt: ".txt",
    exts: [".txt"],
    indentSize: 2,
    canFormat: false,
    canMinify: false,
    canLint: false,
  },
  java: {
    lang: "java",
    label: "Java",
    tip: "Java 源码文件",
    defaultExt: ".java",
    exts: [".java"],
    indentSize: 4,
    canFormat: false,
    canMinify: false,
    canLint: false,
  },
  go: {
    lang: "go",
    label: "Go",
    tip: "Go 源码文件",
    defaultExt: ".go",
    exts: [".go"],
    indentSize: 4,
    canFormat: false,
    canMinify: false,
    canLint: false,
  },
  rust: {
    lang: "rust",
    label: "Rust",
    tip: "Rust 源码文件",
    defaultExt: ".rs",
    exts: [".rs"],
    indentSize: 4,
    canFormat: false,
    canMinify: false,
    canLint: false,
  },
  typescript: {
    lang: "typescript",
    label: "TypeScript",
    tip: "TypeScript 源码文件",
    defaultExt: ".ts",
    exts: [".ts", ".mts", ".cts"],
    indentSize: 2,
    canFormat: false,
    canMinify: false,
    canLint: false,
  },
  tsx: {
    lang: "tsx",
    label: "TSX",
    tip: "TypeScript JSX 源码文件",
    defaultExt: ".tsx",
    exts: [".tsx"],
    indentSize: 2,
    canFormat: false,
    canMinify: false,
    canLint: false,
  },
  javascript: {
    lang: "javascript",
    label: "JavaScript",
    tip: "JavaScript 源码文件",
    defaultExt: ".js",
    exts: [".js", ".mjs", ".cjs"],
    indentSize: 2,
    canFormat: false,
    canMinify: false,
    canLint: false,
  },
  jsx: {
    lang: "jsx",
    label: "JSX",
    tip: "JavaScript JSX 源码文件",
    defaultExt: ".jsx",
    exts: [".jsx"],
    indentSize: 2,
    canFormat: false,
    canMinify: false,
    canLint: false,
  },
};

export const CORE_TEXT_LANG_ORDER: readonly CoreTextLang[] = [
  "yaml",
  "json",
  "jsonl",
  "xml",
  "sql",
  "txt",
];

export const CODE_LANG_ORDER: readonly CodeTextLang[] = [
  "java",
  "go",
  "rust",
  "typescript",
  "tsx",
  "javascript",
  "jsx",
];

export const TEXT_LANG_ORDER: readonly TextLang[] = [
  ...CORE_TEXT_LANG_ORDER,
  ...CODE_LANG_ORDER,
];

const MAX_OUTLINE_ITEMS = 500;

const EXT_TO_LANG = new Map<string, TextLang>();
for (const lang of TEXT_LANG_ORDER) {
  for (const ext of TEXT_FORMATS[lang].exts) {
    EXT_TO_LANG.set(ext.toLowerCase(), lang);
  }
}

function normalizeExt(ext: string): string {
  const trimmed = ext.trim().toLowerCase();
  if (!trimmed) return "";
  return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
}

function extOfName(name: string): string {
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  const base = slash >= 0 ? name.slice(slash + 1) : name;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot).toLowerCase();
}

export function isTextExt(ext: string): boolean {
  return EXT_TO_LANG.has(normalizeExt(ext));
}

export function inferTextLang(name: string, explicitLang?: string): TextLang {
  if (explicitLang) {
    const norm = explicitLang.trim().toLowerCase();
    if (norm === "yml") return "yaml";
    if (norm === "ndjson") return "jsonl";
    if (norm === "ts" || norm === "mts" || norm === "cts") return "typescript";
    if (norm === "js" || norm === "mjs" || norm === "cjs") return "javascript";
    if (norm === "rs") return "rust";
    if (norm === "golang") return "go";
    if (norm in TEXT_FORMATS) return norm as TextLang;
  }
  const byExt = EXT_TO_LANG.get(extOfName(name));
  return byExt ?? "txt";
}

/* -------------------------------------------------------------------------- */
/*  Line / Column <-> Offset Helpers                                          */
/* -------------------------------------------------------------------------- */

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function lineColToOffset(
  lineStarts: number[],
  text: string,
  line1: number,
  col1: number
): number {
  const lineIdx = Math.max(0, Math.min(line1 - 1, lineStarts.length - 1));
  const lineStart = lineStarts[lineIdx] ?? 0;
  const nextStart =
    lineIdx + 1 < lineStarts.length
      ? (lineStarts[lineIdx + 1] ?? text.length)
      : text.length;
  let lineEnd = nextStart;
  if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 10) {
    lineEnd--;
    if (lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13) {
      lineEnd--;
    }
  }
  return Math.max(lineStart, Math.min(lineStart + Math.max(0, col1 - 1), lineEnd));
}

function offsetToLineCol(
  lineStarts: number[],
  offset: number
): { line: number; col: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = lineStarts[mid] ?? 0;
    if (start <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const idx = Math.max(0, hi);
  const start = lineStarts[idx] ?? 0;
  return { line: idx + 1, col: offset - start + 1 };
}

function clampTokenRange(
  text: string,
  pos: number
): { from: number; to: number } {
  if (text.length === 0) return { from: 0, to: 0 };
  const clamped = Math.max(0, Math.min(pos, text.length));
  if (clamped === text.length) {
    return { from: Math.max(0, text.length - 1), to: text.length };
  }
  return { from: clamped, to: Math.min(text.length, clamped + 1) };
}

/* -------------------------------------------------------------------------- */
/*  Validation / Diagnostics                                                  */
/* -------------------------------------------------------------------------- */

function validateJson(text: string): TextDiagnostic[] {
  try {
    JSON.parse(text);
    return [];
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const message = rawMsg.replace(/\s+/g, " ").trim() || "JSON 语法错误";
    const lineStarts = buildLineStarts(text);

    let pos: number | null = null;
    let line = 1;
    let col = 1;

    const posMatch = /at position (\d+)/i.exec(rawMsg);
    const lcMatch =
      /\bline (\d+)\s*(?:,\s*)?column (\d+)/i.exec(rawMsg);

    if (posMatch && posMatch[1] !== undefined) {
      pos = Math.max(0, Math.min(Number(posMatch[1]), text.length));
      const lc = offsetToLineCol(lineStarts, pos);
      line = lc.line;
      col = lc.col;
    } else if (lcMatch && lcMatch[1] !== undefined && lcMatch[2] !== undefined) {
      line = Math.max(1, Number(lcMatch[1]));
      col = Math.max(1, Number(lcMatch[2]));
      pos = lineColToOffset(lineStarts, text, line, col);
    } else {
      const lineOnly = /\bline (\d+)/i.exec(rawMsg);
      if (lineOnly && lineOnly[1] !== undefined) {
        line = Math.max(1, Number(lineOnly[1]));
        pos = lineColToOffset(lineStarts, text, line, 1);
      } else {
        pos = 0;
      }
    }

    const range = clampTokenRange(text, pos);
    return [{ ...range, line, col, message, severity: "error" }];
  }
}

function cleanXmlErrorText(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l !== "" &&
        !/^This page contains the following errors:/i.test(l) &&
        !/^Below is a rendering of the page/i.test(l)
    );
  const joined = lines.join(" ").replace(/\s+/g, " ").trim();
  return joined || "XML 解析错误";
}

function validateXml(text: string): TextDiagnostic[] {
  if (typeof DOMParser === "undefined") return [];
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const errors = doc.getElementsByTagName("parsererror");
  const errEl = errors[0];
  if (!errEl) return [];

  const raw = errEl.textContent ?? "";
  const message = cleanXmlErrorText(raw);
  const lineStarts = buildLineStarts(text);

  let line = 1;
  let col = 1;
  const lcMatch =
    /line(?:\s+number)?\s+(\d+)[,\s]+(?:at\s+)?column\s+(\d+)/i.exec(raw);
  if (lcMatch && lcMatch[1] !== undefined && lcMatch[2] !== undefined) {
    line = Math.max(1, Number(lcMatch[1]));
    col = Math.max(1, Number(lcMatch[2]));
  } else {
    const lMatch = /line(?:\s+number)?\s+(\d+)/i.exec(raw);
    const cMatch = /column\s+(\d+)/i.exec(raw);
    if (lMatch && lMatch[1] !== undefined) line = Math.max(1, Number(lMatch[1]));
    if (cMatch && cMatch[1] !== undefined) col = Math.max(1, Number(cMatch[1]));
  }

  const pos = lineColToOffset(lineStarts, text, line, col);
  const range = clampTokenRange(text, pos);
  return [{ ...range, line, col, message, severity: "error" }];
}

function validateYaml(text: string): TextDiagnostic[] {
  try {
    loadAll(text);
    return [];
  } catch (err) {
    if (err instanceof YAMLException) {
      const lineStarts = buildLineStarts(text);
      const mark = err.mark;
      const line = mark ? Math.max(1, mark.line + 1) : 1;
      const col = mark ? Math.max(1, mark.column + 1) : 1;
      const pos =
        mark && typeof mark.position === "number" && mark.position >= 0
          ? Math.min(mark.position, text.length)
          : lineColToOffset(lineStarts, text, line, col);
      const range = clampTokenRange(text, pos);
      const message = (err.reason || err.message || "YAML 语法错误")
        .split(/\r?\n/)[0]!
        .trim();
      return [{ ...range, line, col, message, severity: "error" }];
    }
    const message =
      (err instanceof Error ? err.message : String(err))
        .split(/\r?\n/)[0]!
        .trim() || "YAML 语法错误";
    return [
      {
        ...clampTokenRange(text, 0),
        line: 1,
        col: 1,
        message,
        severity: "error",
      },
    ];
  }
}

const MAX_JSONL_DIAGNOSTICS = 50;

function parseJsonErrorCol(rawMsg: string): number {
  const lcMatch = /\bline \d+\s*(?:,\s*)?column (\d+)/i.exec(rawMsg);
  if (lcMatch?.[1] !== undefined) return Math.max(1, Number(lcMatch[1]));
  const colMatch = /\bcolumn (\d+)/i.exec(rawMsg);
  if (colMatch?.[1] !== undefined) return Math.max(1, Number(colMatch[1]));
  const posMatch = /at position (\d+)/i.exec(rawMsg);
  if (posMatch?.[1] !== undefined) return Math.max(1, Number(posMatch[1]) + 1);
  return 1;
}

function cleanJsonlErrorText(rawMsg: string): string {
  const cleaned = rawMsg
    .replace(/\s*\(line \d+\s*,?\s*column \d+\)/gi, "")
    .replace(/\s+(?:in JSON )?at position \d+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "JSON 语法错误";
}

function validateJsonl(text: string): TextDiagnostic[] {
  const diags: TextDiagnostic[] = [];
  const rawLines = text.split("\n");
  let offset = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i]!;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const lineStart = offset;
    const lineEnd = lineStart + line.length;
    offset += rawLine.length + 1;

    if (line.trim() === "") continue;

    try {
      JSON.parse(line);
    } catch (err) {
      const lineNum = i + 1;
      const rawMsg = err instanceof Error ? err.message : String(err);
      const parsedCol = parseJsonErrorCol(rawMsg);
      const col = Math.max(1, Math.min(parsedCol, Math.max(1, line.length)));
      const from = Math.max(lineStart, Math.min(lineStart + col - 1, lineEnd));
      const to = lineEnd > lineStart ? Math.min(lineEnd, from + 1) : lineEnd;
      diags.push({
        from,
        to,
        line: lineNum,
        col,
        message: `第 ${lineNum} 行: ${cleanJsonlErrorText(rawMsg)}`,
        severity: "error",
      });
      if (diags.length >= MAX_JSONL_DIAGNOSTICS) break;
    }
  }

  return diags;
}

export function validateText(text: string, lang: TextLang): TextDiagnostic[] {
  if (lang === "sql" || lang === "txt") return [];
  if (text.trim() === "") return [];
  if (lang === "json") return validateJson(text);
  if (lang === "jsonl") return validateJsonl(text);
  if (lang === "xml") return validateXml(text);
  if (lang === "yaml") return validateYaml(text);
  return [];
}

/* -------------------------------------------------------------------------- */
/*  Outline Extraction (1-based line index, max 500 items, levels 0..3)       */
/* -------------------------------------------------------------------------- */

function stripYamlInlineComment(s: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(s[i - 1]!))) {
      return s.slice(0, i).trimEnd();
    }
  }
  return s.trimEnd();
}

function startsYamlBlockScalar(valuePart: string): boolean {
  const cleaned = stripYamlInlineComment(valuePart).trim();
  if (!cleaned) return false;
  return /^[|>][+-]?\d*$/.test(cleaned) || /^[|>]\d+[+-]?$/.test(cleaned);
}

function parseYamlKeyLine(
  trimmed: string
): { key: string; value: string; seqOffset: number } | null {
  let s = trimmed;
  let seqOffset = 0;
  if (s.startsWith("- ")) {
    const rest = s.slice(2);
    const leading = rest.length - rest.trimStart().length;
    seqOffset = 2 + leading;
    s = rest.trimStart();
  }
  if (!s || s.startsWith("#")) return null;

  const first = s[0]!;
  if (first === '"' || first === "'") {
    let i = 1;
    while (i < s.length) {
      const ch = s[i]!;
      if (first === '"' && ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === first) {
        const after = s.slice(i + 1);
        const colonMatch = /^\s*:(?:\s+(.*))?$/.exec(after);
        if (!colonMatch) return null;
        return {
          key: s.slice(1, i),
          value: colonMatch[1] ?? "",
          seqOffset,
        };
      }
      i++;
    }
    return null;
  }

  // Unquoted mapping key: must end with ":" followed by EOL or whitespace
  const m = /^([^:#\n][^:\n]*?)\s*:(?:\s+(.*))?$/.exec(s);
  if (!m || !m[1]) return null;
  const key = m[1].trim();
  if (!key || key.startsWith("{") || key.startsWith("[")) return null;
  return { key, value: m[2] ?? "", seqOffset };
}

function extractYamlOutline(text: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const lines = text.split("\n");
  const indentStack: number[] = [];

  let inBlockScalar = false;
  let blockBaseIndent = -1;
  let blockContentIndent = -1;

  for (let i = 0; i < lines.length && items.length < MAX_OUTLINE_ITEMS; i++) {
    const rawLine = lines[i]!;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    const indent = line.length - line.trimStart().length;

    if (inBlockScalar) {
      if (trimmed === "") continue;
      if (indent > blockBaseIndent) {
        if (blockContentIndent < 0) blockContentIndent = indent;
        if (indent >= blockContentIndent) continue;
      }
      inBlockScalar = false;
      blockBaseIndent = -1;
      blockContentIndent = -1;
    }

    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (/^\.\.\.(?:\s|$)/.test(trimmed)) {
      indentStack.length = 0;
      continue;
    }
    if (/^---(?:\s|$)/.test(trimmed)) {
      indentStack.length = 0;
      items.push({ index: i + 1, level: 0, text: "---" });
      continue;
    }

    // Sequence item with block scalar: "- |" or "- >"
    if (/^-\s+[|>][+-]?\d*(?:\s+#.*)?$/.test(trimmed)) {
      inBlockScalar = true;
      blockBaseIndent = indent;
      blockContentIndent = -1;
      continue;
    }

    const parsed = parseYamlKeyLine(trimmed);
    if (!parsed) continue;

    const effectiveIndent = indent + parsed.seqOffset;
    while (
      indentStack.length > 0 &&
      (indentStack[indentStack.length - 1] ?? 0) >= effectiveIndent
    ) {
      indentStack.pop();
    }
    indentStack.push(effectiveIndent);

    const level = Math.min(3, indentStack.length - 1);
    items.push({ index: i + 1, level, text: parsed.key });

    if (startsYamlBlockScalar(parsed.value)) {
      inBlockScalar = true;
      blockBaseIndent = effectiveIndent;
      blockContentIndent = -1;
    }
  }

  return items;
}

function extractJsonOutline(text: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const stack: Array<"object" | "array"> = [];
  let objectDepth = 0;
  let line = 1;

  for (let i = 0; i < text.length && items.length < MAX_OUTLINE_ITEMS; i++) {
    const ch = text[i]!;
    if (ch === "\n") {
      line++;
      continue;
    }
    if (ch === "{" || ch === "[") {
      const kind = ch === "{" ? "object" : "array";
      stack.push(kind);
      if (kind === "object") objectDepth++;
      continue;
    }
    if (ch === "}" || ch === "]") {
      const popped = stack.pop();
      if (popped === "object") objectDepth = Math.max(0, objectDepth - 1);
      continue;
    }
    if (ch === '"') {
      const startLine = line;
      const start = i;
      i++;
      while (i < text.length) {
        const c = text[i]!;
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "\n") line++;
        if (c === '"') break;
        i++;
      }
      const end = i;
      // Look ahead past whitespace for ':'
      let j = end + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === ":" && stack[stack.length - 1] === "object") {
        let keyText: string;
        try {
          keyText = String(JSON.parse(text.slice(start, end + 1)));
        } catch {
          keyText = text.slice(start + 1, end);
        }
        const level = Math.min(3, Math.max(0, objectDepth - 1));
        items.push({
          index: startLine,
          level,
          text: keyText || '""',
        });
      }
    }
  }

  return items;
}

function extractXmlAttr(tagInner: string, attrName: string): string | null {
  const re = new RegExp(
    `(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    "i"
  );
  const m = re.exec(tagInner);
  if (!m) return null;
  return m[1] ?? m[2] ?? null;
}

function countNewlines(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 10) n++;
  }
  return n;
}

function extractXmlOutline(text: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const stack: string[] = [];
  let line = 1;
  let i = 0;

  while (i < text.length && items.length < MAX_OUTLINE_ITEMS) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    line += countNewlines(text.slice(i, lt));

    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end < 0) break;
      line += countNewlines(text.slice(lt, end + 3));
      i = end + 3;
      continue;
    }

    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end < 0) break;
      line += countNewlines(text.slice(lt, end + 3));
      i = end + 3;
      continue;
    }

    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      if (end < 0) break;
      line += countNewlines(text.slice(lt, end + 2));
      i = end + 2;
      continue;
    }

    if (text.startsWith("<!", lt)) {
      let j = lt + 2;
      let bracketDepth = 0;
      let quote: '"' | "'" | null = null;
      while (j < text.length) {
        const c = text[j]!;
        if (c === "\n") line++;
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === "[") {
          bracketDepth++;
        } else if (c === "]" && bracketDepth > 0) {
          bracketDepth--;
        } else if (c === ">" && bracketDepth === 0) {
          j++;
          break;
        }
        j++;
      }
      i = j;
      continue;
    }

    // Normal open or close tag: scan to '>' respecting attribute quotes
    const tagStartLine = line;
    let j = lt + 1;
    let quote: '"' | "'" | null = null;
    while (j < text.length) {
      const c = text[j]!;
      if (c === "\n") line++;
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === ">") {
        break;
      }
      j++;
    }
    if (j >= text.length) break;

    const rawTag = text.slice(lt + 1, j).trim();
    i = j + 1;

    if (!rawTag) continue;
    if (rawTag.startsWith("/")) {
      const closeName = rawTag.slice(1).trim().split(/\s+/)[0] ?? "";
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k] === closeName) {
          stack.length = k;
          break;
        }
      }
      continue;
    }

    const selfClosing = rawTag.endsWith("/");
    const inner = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const nameMatch = /^([^\s/]+)/.exec(inner);
    const tagName = nameMatch?.[1];
    if (!tagName) continue;

    const attrsPart = inner.slice(tagName.length);
    const idVal = extractXmlAttr(attrsPart, "id");
    const nameVal = idVal === null ? extractXmlAttr(attrsPart, "name") : null;
    let label = `<${tagName}>`;
    if (idVal !== null && idVal !== "") {
      label = `<${tagName} id="${idVal}">`;
    } else if (nameVal !== null && nameVal !== "") {
      label = `<${tagName} name="${nameVal}">`;
    }

    items.push({
      index: tagStartLine,
      level: Math.min(3, stack.length),
      text: label,
    });

    if (!selfClosing) {
      stack.push(tagName);
    }
  }

  return items;
}

interface SqlToken {
  kind:
    | "ws"
    | "lineComment"
    | "blockComment"
    | "string"
    | "ident"
    | "word"
    | "number"
    | "punct"
    | "op";
  raw: string;
  line: number;
}

function tokenizeSql(text: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let line = 1;
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;

    if (/\s/.test(ch)) {
      const start = i;
      const startLine = line;
      while (i < text.length && /\s/.test(text[i]!)) {
        if (text[i] === "\n") line++;
        i++;
      }
      tokens.push({ kind: "ws", raw: text.slice(start, i), line: startLine });
      continue;
    }

    if (ch === "-" && text[i + 1] === "-") {
      const start = i;
      const startLine = line;
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
      tokens.push({
        kind: "lineComment",
        raw: text.slice(start, i),
        line: startLine,
      });
      continue;
    }

    if (ch === "/" && text[i + 1] === "*") {
      const start = i;
      const startLine = line;
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") line++;
        i++;
      }
      if (i < text.length) i += 2;
      tokens.push({
        kind: "blockComment",
        raw: text.slice(start, i),
        line: startLine,
      });
      continue;
    }

    if (ch === "'") {
      const start = i;
      const startLine = line;
      i++;
      while (i < text.length) {
        const c = text[i]!;
        if (c === "\n") line++;
        if (c === "'" && text[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (c === "\\") {
          if (text[i + 1] === "\n") line++;
          i += 2;
          continue;
        }
        i++;
        if (c === "'") break;
      }
      tokens.push({
        kind: "string",
        raw: text.slice(start, i),
        line: startLine,
      });
      continue;
    }

    if (ch === '"' || ch === "`") {
      const quote = ch;
      const start = i;
      const startLine = line;
      i++;
      while (i < text.length) {
        const c = text[i]!;
        if (c === "\n") line++;
        if (c === quote && text[i + 1] === quote) {
          i += 2;
          continue;
        }
        i++;
        if (c === quote) break;
      }
      tokens.push({ kind: "ident", raw: text.slice(start, i), line: startLine });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < text.length && /[A-Za-z0-9_$]/.test(text[i]!)) i++;
      tokens.push({ kind: "word", raw: text.slice(start, i), line });
      continue;
    }

    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < text.length && /[0-9._xXa-fA-F]/.test(text[i]!)) i++;
      tokens.push({ kind: "number", raw: text.slice(start, i), line });
      continue;
    }

    if (ch === ";" || ch === "," || ch === "(" || ch === ")" || ch === ".") {
      tokens.push({ kind: "punct", raw: ch, line });
      i++;
      continue;
    }

    const two = text.slice(i, i + 2);
    const three = text.slice(i, i + 3);
    if (three === "->>" || three === "#>>") {
      tokens.push({ kind: "op", raw: three, line });
      i += 3;
    } else if (
      two === "<=" ||
      two === ">=" ||
      two === "<>" ||
      two === "!=" ||
      two === "||" ||
      two === "::" ||
      two === "->" ||
      two === "#>" ||
      two === ":="
    ) {
      tokens.push({ kind: "op", raw: two, line });
      i += 2;
    } else {
      tokens.push({ kind: "op", raw: ch, line });
      i++;
    }
  }

  return tokens;
}

const SQL_STMT_VERBS = new Set([
  "CREATE",
  "ALTER",
  "DROP",
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "WITH",
]);

function summarizeSqlStatement(sigTokens: SqlToken[]): string {
  const parts: string[] = [];
  for (let i = 0; i < sigTokens.length && parts.length < 8; i++) {
    const t = sigTokens[i]!;
    if (t.kind === "punct" && (t.raw === ";" || t.raw === "(")) break;
    if (t.kind === "ws" || t.kind === "lineComment" || t.kind === "blockComment") {
      continue;
    }
    if (
      parts.length > 0 &&
      parts[parts.length - 1]!.endsWith(".") &&
      (t.kind === "ident" || t.kind === "word")
    ) {
      parts[parts.length - 1] = `${parts[parts.length - 1]!}${t.raw}`;
    } else if (t.kind === "word") {
      const upper = t.raw.toUpperCase();
      if (
        parts.length > 0 &&
        (upper === "WHERE" || upper === "SET" || upper === "VALUES")
      ) {
        if (parts[0] === "SELECT" && upper === "WHERE") break;
      }
      parts.push(
        i === 0 ||
          [
            "OR",
            "REPLACE",
            "IF",
            "NOT",
            "EXISTS",
            "INTO",
            "FROM",
            "TABLE",
            "VIEW",
            "INDEX",
            "MATERIALIZED",
            "UNIQUE",
            "TEMPORARY",
            "TEMP",
            "FUNCTION",
            "PROCEDURE",
            "TRIGGER",
            "DATABASE",
            "SCHEMA",
            "TYPE",
            "SEQUENCE",
            "AS",
          ].includes(upper)
          ? upper
          : t.raw
      );
    } else if (t.kind === "punct" && t.raw === "." && parts.length > 0) {
      parts[parts.length - 1] = `${parts[parts.length - 1] ?? ""}.`;
    } else if (t.kind === "punct" && t.raw === "," && parts.length > 0) {
      parts[parts.length - 1] = `${parts[parts.length - 1] ?? ""},`;
    } else {
      parts.push(t.raw);
    }
  }
  const summary = parts.join(" ").trim();
  return summary.length > 64 ? `${summary.slice(0, 61)}...` : summary;
}

function extractSqlOutline(text: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const tokens = tokenizeSql(text);
  let parenDepth = 0;
  let atStmtStart = true;
  let seenSection = false;

  for (let i = 0; i < tokens.length && items.length < MAX_OUTLINE_ITEMS; i++) {
    const tok = tokens[i]!;
    if (tok.kind === "ws") continue;

    if (tok.kind === "lineComment") {
      const m = /^--\s*(?:={2,}|#+)\s*(.+?)(?:\s*=+)?$/.exec(tok.raw);
      if (m && m[1]) {
        seenSection = true;
        items.push({ index: tok.line, level: 0, text: m[1].trim() });
      }
      continue;
    }

    if (tok.kind === "blockComment") continue;

    if (tok.kind === "punct") {
      if (tok.raw === "(") parenDepth++;
      else if (tok.raw === ")" && parenDepth > 0) parenDepth--;
      else if (tok.raw === ";" && parenDepth === 0) atStmtStart = true;
      continue;
    }

    if (parenDepth === 0 && atStmtStart) {
      atStmtStart = false;
      if (tok.kind === "word" && SQL_STMT_VERBS.has(tok.raw.toUpperCase())) {
        const stmtTokens: SqlToken[] = [];
        for (let j = i; j < tokens.length; j++) {
          const st = tokens[j]!;
          if (st.kind === "punct" && st.raw === ";") break;
          if (
            st.kind !== "ws" &&
            st.kind !== "lineComment" &&
            st.kind !== "blockComment"
          ) {
            stmtTokens.push(st);
            if (stmtTokens.length >= 16) break;
          }
        }
        const label = summarizeSqlStatement(stmtTokens);
        if (label) {
          items.push({
            index: tok.line,
            level: seenSection ? 1 : 0,
            text: label,
          });
        }
      }
    }
  }

  return items;
}

const JSONL_SALIENT_FIELDS = [
  "id",
  "step_index",
  "type",
  "role",
  "event",
  "name",
  "title",
  "method",
  "status",
  "level",
  "key",
] as const;

function formatJsonlScalar(val: unknown): string {
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return JSON.stringify(val);
}

function summarizeJsonlObject(obj: Record<string, unknown>): string {
  const picked: Array<[string, string]> = [];
  for (const field of JSONL_SALIENT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(obj, field)) continue;
    const raw = obj[field];
    if (raw === undefined || raw === null || raw === "") continue;
    picked.push([field, formatJsonlScalar(raw)]);
    if (picked.length >= 2) break;
  }
  if (picked.length === 2) {
    return `${picked[0]![1]} · ${picked[1]![0]}=${picked[1]![1]}`;
  }
  if (picked.length === 1) {
    return picked[0]![1];
  }
  const keys = Object.keys(obj).slice(0, 3);
  return `{${keys.join(", ")}}`;
}

function truncateOutlineLabel(label: string, maxLen = 48): string {
  return label.length > maxLen ? `${label.slice(0, maxLen - 3)}...` : label;
}

function extractJsonlOutline(text: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  const rawLines = text.split("\n");

  for (let i = 0; i < rawLines.length && items.length < MAX_OUTLINE_ITEMS; i++) {
    const rawLine = rawLines[i]!;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.trim() === "") continue;

    const lineNum = i + 1;
    let label: string;
    try {
      const parsed: unknown = JSON.parse(line);
      if (Array.isArray(parsed)) {
        label = `#${lineNum}  [array · ${parsed.length}]`;
      } else if (typeof parsed === "object" && parsed !== null) {
        const summary = summarizeJsonlObject(parsed as Record<string, unknown>);
        label = truncateOutlineLabel(`#${lineNum}  ${summary}`);
      } else {
        label = `#${lineNum}  ${JSON.stringify(parsed).slice(0, 40)}`;
      }
    } catch {
      label = `#${lineNum}  ✕ 语法错误`;
    }

    items.push({ index: lineNum, level: 0, text: label });
  }

  return items;
}

export function extractTextOutline(
  text: string,
  lang: TextLang
): OutlineItem[] {
  if (!text) return [];
  switch (lang) {
    case "yaml":
      return extractYamlOutline(text);
    case "json":
      return extractJsonOutline(text);
    case "jsonl":
      return extractJsonlOutline(text);
    case "xml":
      return extractXmlOutline(text);
    case "sql":
      return extractSqlOutline(text);
    case "txt":
    default:
      return [];
  }
}

/* -------------------------------------------------------------------------- */
/*  Formatting & Minifying                                                    */
/* -------------------------------------------------------------------------- */

type XmlToken =
  | { kind: "pi" | "decl" | "comment" | "cdata" | "selfClose"; raw: string }
  | { kind: "open" | "close"; name: string; raw: string }
  | { kind: "text"; raw: string };

function tokenizeXml(text: string): XmlToken[] {
  const tokens: XmlToken[] = [];
  let i = 0;

  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      tokens.push({ kind: "text", raw: text.slice(i) });
      break;
    }
    if (lt > i) {
      tokens.push({ kind: "text", raw: text.slice(i, lt) });
    }

    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      const stop = end < 0 ? text.length : end + 3;
      tokens.push({ kind: "comment", raw: text.slice(lt, stop) });
      i = stop;
      continue;
    }

    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      const stop = end < 0 ? text.length : end + 3;
      tokens.push({ kind: "cdata", raw: text.slice(lt, stop) });
      i = stop;
      continue;
    }

    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      const stop = end < 0 ? text.length : end + 2;
      tokens.push({ kind: "pi", raw: text.slice(lt, stop) });
      i = stop;
      continue;
    }

    if (text.startsWith("<!", lt)) {
      let j = lt + 2;
      let bracketDepth = 0;
      let quote: '"' | "'" | null = null;
      while (j < text.length) {
        const c = text[j]!;
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === "[") {
          bracketDepth++;
        } else if (c === "]" && bracketDepth > 0) {
          bracketDepth--;
        } else if (c === ">" && bracketDepth === 0) {
          j++;
          break;
        }
        j++;
      }
      tokens.push({ kind: "decl", raw: text.slice(lt, j) });
      i = j;
      continue;
    }

    let j = lt + 1;
    let quote: '"' | "'" | null = null;
    while (j < text.length) {
      const c = text[j]!;
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === ">") {
        j++;
        break;
      }
      j++;
    }
    const raw = text.slice(lt, j);
    const inner = raw.slice(1, raw.endsWith(">") ? -1 : undefined).trim();
    if (inner.startsWith("/")) {
      const name = inner.slice(1).trim().split(/\s+/)[0] ?? "";
      tokens.push({ kind: "close", name, raw: `</${name}>` });
    } else if (inner.endsWith("/")) {
      const body = inner.slice(0, -1).trimEnd();
      tokens.push({ kind: "selfClose", raw: `<${body} />` });
    } else {
      const name = inner.split(/\s+/)[0] ?? "";
      tokens.push({ kind: "open", name, raw });
    }
    i = j;
  }

  return tokens;
}

function formatXml(
  text: string,
  mode: "pretty" | "minify"
): { ok: true; text: string } | { ok: false; error: string } {
  if (text.trim() === "") return { ok: true, text: "" };
  const diags = validateXml(text);
  if (diags.length > 0) {
    return { ok: false, error: diags[0]!.message };
  }

  const tokens = tokenizeXml(text);
  if (mode === "minify") {
    const out: string[] = [];
    for (const tok of tokens) {
      if (tok.kind === "text") {
        if (tok.raw.trim() === "") continue;
        out.push(tok.raw);
      } else if (tok.kind === "selfClose") {
        out.push(tok.raw.replace(/\s+\/>$/, "/>"));
      } else {
        out.push(tok.raw);
      }
    }
    return { ok: true, text: out.join("") };
  }

  const lines: string[] = [];
  let depth = 0;
  const indent = (d: number) => "  ".repeat(Math.max(0, d));

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.kind === "text") {
      const trimmed = tok.raw.trim();
      if (trimmed) {
        lines.push(`${indent(depth)}${trimmed}`);
      }
      continue;
    }

    if (tok.kind === "open") {
      const next = tokens[i + 1];
      const next2 = tokens[i + 2];

      // Empty element: <tag></tag>
      if (next && next.kind === "close" && next.name === tok.name) {
        lines.push(`${indent(depth)}${tok.raw}${next.raw}`);
        i += 1;
        continue;
      }

      // Whitespace-only followed by close: <tag>   </tag>
      if (
        next &&
        next.kind === "text" &&
        next.raw.trim() === "" &&
        next2 &&
        next2.kind === "close" &&
        next2.name === tok.name
      ) {
        lines.push(`${indent(depth)}${tok.raw}${next2.raw}`);
        i += 2;
        continue;
      }

      // Leaf text element: <tag>short text</tag>
      if (
        next &&
        next.kind === "text" &&
        !next.raw.includes("\n") &&
        next2 &&
        next2.kind === "close" &&
        next2.name === tok.name
      ) {
        lines.push(`${indent(depth)}${tok.raw}${next.raw.trim()}${next2.raw}`);
        i += 2;
        continue;
      }

      lines.push(`${indent(depth)}${tok.raw}`);
      depth++;
      continue;
    }

    if (tok.kind === "close") {
      depth = Math.max(0, depth - 1);
      lines.push(`${indent(depth)}${tok.raw}`);
      continue;
    }

    lines.push(`${indent(depth)}${tok.raw}`);
  }

  return { ok: true, text: lines.join("\n") + "\n" };
}

const SQL_CLAUSE_SINGLE = new Set([
  "SELECT",
  "FROM",
  "WHERE",
  "HAVING",
  "LIMIT",
  "OFFSET",
  "FETCH",
  "VALUES",
  "UPDATE",
  "SET",
  "RETURNING",
  "WITH",
  "ON",
  "USING",
  "UNION",
  "INTERSECT",
  "EXCEPT",
  "JOIN",
]);

const SQL_UPPER_KEYWORDS = new Set([
  ...SQL_CLAUSE_SINGLE,
  "ALL",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS",
  "NULL",
  "AS",
  "DISTINCT",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "BY",
  "GROUP",
  "ORDER",
  "LEFT",
  "RIGHT",
  "INNER",
  "OUTER",
  "FULL",
  "CROSS",
  "NATURAL",
  "INSERT",
  "INTO",
  "DELETE",
  "CREATE",
  "ALTER",
  "DROP",
  "TABLE",
  "VIEW",
  "INDEX",
  "IF",
  "EXISTS",
  "REPLACE",
  "ASC",
  "DESC",
  "NULLS",
  "FIRST",
  "LAST",
  "BETWEEN",
  "LIKE",
  "ILIKE",
  "EXISTS",
  "TRUE",
  "FALSE",
]);

function minifySqlTokens(tokens: SqlToken[]): string {
  const sig = tokens.filter((t) => t.kind !== "ws");
  let out = "";
  let prev: SqlToken | null = null;
  let needNewline = false;

  for (const tok of sig) {
    if (needNewline) {
      out += "\n";
      needNewline = false;
    } else if (prev) {
      const noSpaceBefore =
        tok.kind === "punct" &&
        (tok.raw === "," ||
          tok.raw === ";" ||
          tok.raw === "." ||
          tok.raw === ")");
      const noSpaceAfter =
        prev.kind === "punct" && (prev.raw === "." || prev.raw === "(");
      const wordBeforeParen =
        (prev.kind === "word" || prev.kind === "ident") &&
        tok.kind === "punct" &&
        tok.raw === "(" &&
        !SQL_UPPER_KEYWORDS.has(prev.raw.toUpperCase());

      if (!noSpaceBefore && !noSpaceAfter && !wordBeforeParen) {
        const bothAlphaNum =
          (prev.kind === "word" ||
            prev.kind === "number" ||
            prev.kind === "ident" ||
            prev.kind === "string") &&
          (tok.kind === "word" ||
            tok.kind === "number" ||
            tok.kind === "ident" ||
            tok.kind === "string");
        const commentAdjacent =
          prev.kind === "blockComment" ||
          tok.kind === "blockComment" ||
          tok.kind === "lineComment";
        const dashRisk = prev.raw === "-" && tok.raw.startsWith("-");
        const slashRisk = prev.raw === "/" && tok.raw.startsWith("*");
        const punctSpace =
          prev.kind === "punct" &&
          (prev.raw === "," || prev.raw === ";" || prev.raw === ")");
        const opAdjacent = prev.kind === "op" || tok.kind === "op";

        if (
          bothAlphaNum ||
          commentAdjacent ||
          dashRisk ||
          slashRisk ||
          punctSpace ||
          (opAdjacent && (prev.kind === "word" || tok.kind === "word"))
        ) {
          out += " ";
        } else if (
          prev.kind === "word" &&
          tok.kind === "punct" &&
          tok.raw === "("
        ) {
          out += " ";
        }
      }
    }

    out += tok.raw;
    if (tok.kind === "lineComment") {
      needNewline = true;
    }
    prev = tok;
  }

  return out;
}

function matchMultiClause(
  sig: SqlToken[],
  idx: number
): { label: string; consume: number; isJoin?: boolean } | null {
  const w0 = sig[idx]?.kind === "word" ? sig[idx]!.raw.toUpperCase() : "";
  const w1 =
    sig[idx + 1]?.kind === "word" ? sig[idx + 1]!.raw.toUpperCase() : "";
  const w2 =
    sig[idx + 2]?.kind === "word" ? sig[idx + 2]!.raw.toUpperCase() : "";

  if (!w0) return null;

  if (
    (w0 === "LEFT" || w0 === "RIGHT" || w0 === "FULL") &&
    w1 === "OUTER" &&
    w2 === "JOIN"
  ) {
    return { label: `${w0} OUTER JOIN`, consume: 3, isJoin: true };
  }
  if (
    (w0 === "LEFT" ||
      w0 === "RIGHT" ||
      w0 === "INNER" ||
      w0 === "OUTER" ||
      w0 === "CROSS" ||
      w0 === "NATURAL") &&
    w1 === "JOIN"
  ) {
    return { label: `${w0} JOIN`, consume: 2, isJoin: true };
  }
  if (w0 === "GROUP" && w1 === "BY") return { label: "GROUP BY", consume: 2 };
  if (w0 === "ORDER" && w1 === "BY") return { label: "ORDER BY", consume: 2 };
  if (w0 === "UNION" && w1 === "ALL") return { label: "UNION ALL", consume: 2 };
  if (w0 === "INSERT" && w1 === "INTO") {
    return { label: "INSERT INTO", consume: 2 };
  }
  if (w0 === "DELETE" && w1 === "FROM") {
    return { label: "DELETE FROM", consume: 2 };
  }
  if (w0 === "CREATE" && w1 === "OR" && w2 === "REPLACE") {
    return { label: "CREATE OR REPLACE", consume: 3 };
  }
  if (SQL_CLAUSE_SINGLE.has(w0)) {
    return { label: w0, consume: 1, isJoin: w0 === "JOIN" };
  }
  return null;
}

function parenContainsSubqueryOrLong(sig: SqlToken[], openIdx: number): boolean {
  let depth = 0;
  let len = 0;
  for (let i = openIdx; i < sig.length; i++) {
    const t = sig[i]!;
    if (t.kind === "punct" && t.raw === "(") depth++;
    else if (t.kind === "punct" && t.raw === ")") {
      depth--;
      if (depth === 0) break;
    } else if (t.kind === "lineComment" || t.kind === "blockComment") {
      return true;
    } else if (t.kind === "word") {
      const up = t.raw.toUpperCase();
      if (up === "SELECT" || up === "WITH" || up === "UNION") return true;
    }
    len += t.raw.length + 1;
    if (len > 72) return true;
  }
  return false;
}

function formatSql(
  text: string,
  mode: "pretty" | "minify"
): { ok: true; text: string } {
  if (text.trim() === "") return { ok: true, text: "" };
  const tokens = tokenizeSql(text);
  if (mode === "minify") {
    return { ok: true, text: minifySqlTokens(tokens) };
  }

  const sig = tokens.filter((t) => t.kind !== "ws");
  const lines: string[] = [];
  let cur = "";
  let baseDepth = 0;
  const multilineStack: boolean[] = [];
  let inListClause = false;
  let prevTok: SqlToken | null = null;

  const currentIndent = () => "  ".repeat(Math.max(0, baseDepth));
  const flushLine = () => {
    const trimmed = cur.trimEnd();
    if (trimmed !== "") lines.push(trimmed);
    cur = "";
    prevTok = null;
  };
  const appendWordOrToken = (raw: string, tok: SqlToken) => {
    if (cur === "") {
      cur = `${currentIndent()}${raw}`;
    } else if (cur.trim() === "") {
      cur += raw;
    } else {
      const noSpaceBefore =
        tok.kind === "punct" &&
        (tok.raw === "," ||
          tok.raw === ";" ||
          tok.raw === "." ||
          tok.raw === ")");
      const noSpaceAfter =
        prevTok !== null &&
        prevTok.kind === "punct" &&
        (prevTok.raw === "." || prevTok.raw === "(");
      const isFuncCall =
        prevTok !== null &&
        (prevTok.kind === "word" || prevTok.kind === "ident") &&
        tok.kind === "punct" &&
        tok.raw === "(" &&
        !SQL_UPPER_KEYWORDS.has(prevTok.raw.toUpperCase());

      if (!noSpaceBefore && !noSpaceAfter && !isFuncCall) {
        cur += " ";
      }
      cur += raw;
    }
    prevTok = tok;
  };

  for (let i = 0; i < sig.length; i++) {
    const tok = sig[i]!;

    if (tok.kind === "lineComment") {
      if (cur !== "") {
        cur += ` ${tok.raw}`;
      } else {
        cur = `${currentIndent()}${tok.raw}`;
      }
      flushLine();
      continue;
    }

    if (tok.kind === "blockComment") {
      appendWordOrToken(tok.raw, tok);
      continue;
    }

    if (tok.kind === "punct") {
      if (tok.raw === ";") {
        cur += ";";
        flushLine();
        lines.push("");
        inListClause = false;
        continue;
      }

      if (tok.raw === "(") {
        const expand = parenContainsSubqueryOrLong(sig, i);
        appendWordOrToken("(", tok);
        multilineStack.push(expand);
        if (expand) {
          baseDepth++;
          flushLine();
          inListClause = false;
        }
        continue;
      }

      if (tok.raw === ")") {
        const expanded = multilineStack.pop() ?? false;
        if (expanded) {
          flushLine();
          baseDepth = Math.max(0, baseDepth - 1);
          cur = `${currentIndent()})`;
          prevTok = tok;
          inListClause = false;
        } else {
          appendWordOrToken(")", tok);
        }
        continue;
      }

      if (tok.raw === ",") {
        cur += ",";
        const insideMultilineParen =
          multilineStack.length > 0 &&
          multilineStack[multilineStack.length - 1] === true;
        const inInlineParen =
          multilineStack.length > 0 && !multilineStack.every(Boolean);
        if ((inListClause && !inInlineParen) || insideMultilineParen) {
          flushLine();
          cur = `${currentIndent()}${inListClause && !inInlineParen ? "  " : ""}`;
          prevTok = null;
        } else {
          prevTok = tok;
        }
        continue;
      }

      appendWordOrToken(tok.raw, tok);
      continue;
    }

    if (tok.kind === "word") {
      const clause = matchMultiClause(sig, i);
      if (clause) {
        const nextTok = sig[i + clause.consume];
        const isIdentFollow = nextTok?.kind === "punct" && nextTok.raw === ".";
        if (!isIdentFollow) {
          if (cur.trim() !== "") {
            flushLine();
          }
          const extra =
            clause.label === "ON" || clause.label === "USING" ? "  " : "";
          cur = `${currentIndent()}${extra}${clause.label}`;
          prevTok = { kind: "word", raw: clause.label, line: tok.line };
          inListClause =
            clause.label === "SELECT" ||
            clause.label === "SET" ||
            clause.label === "GROUP BY" ||
            clause.label === "ORDER BY";
          i += clause.consume - 1;
          continue;
        }
      }

      const upper = tok.raw.toUpperCase();
      if (
        (upper === "AND" || upper === "OR") &&
        !(sig[i + 1]?.kind === "punct" && sig[i + 1]!.raw === ".")
      ) {
        if (cur.trim() !== "") flushLine();
        cur = `${currentIndent()}  ${upper}`;
        prevTok = { kind: "word", raw: upper, line: tok.line };
        continue;
      }

      const display = SQL_UPPER_KEYWORDS.has(upper) ? upper : tok.raw;
      appendWordOrToken(display, tok);
      continue;
    }

    appendWordOrToken(tok.raw, tok);
  }

  flushLine();
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return { ok: true, text: lines.join("\n") + "\n" };
}

function formatJsonl(
  text: string,
  mode: "pretty" | "minify"
): { ok: true; text: string } | { ok: false; error: string } {
  if (mode === "pretty") {
    return {
      ok: false,
      error: "JSONL 规范要求每条记录独占一行，请使用压缩规范化",
    };
  }
  if (text.trim() === "") return { ok: true, text: "" };

  const rawLines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i]!;
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.trim() === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      out.push(JSON.stringify(parsed));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: `第 ${i + 1} 行 JSON 语法错误: ${msg}`,
      };
    }
  }

  return { ok: true, text: out.length > 0 ? out.join("\n") + "\n" : "" };
}

export function formatText(
  text: string,
  lang: TextLang,
  mode: "pretty" | "minify"
): { ok: true; text: string } | { ok: false; error: string } {
  switch (lang) {
    case "json": {
      if (text.trim() === "") return { ok: true, text: "" };
      try {
        const parsed: unknown = JSON.parse(text);
        const formatted =
          mode === "pretty"
            ? JSON.stringify(parsed, null, 2) + "\n"
            : JSON.stringify(parsed);
        return { ok: true, text: formatted };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    case "jsonl":
      return formatJsonl(text, mode);
    case "xml":
      return formatXml(text, mode);
    case "sql":
      return formatSql(text, mode);
    case "yaml":
      return {
        ok: false,
        error: "YAML 暂不支持自动格式化（为保留注释与键顺序）",
      };
    case "txt":
      return { ok: false, error: "纯文本不支持格式化" };
    default:
      return {
        ok: false,
        error: `${TEXT_FORMATS[lang].label} 暂不支持自动格式化`,
      };
  }
}
