export interface NestedJsonEntry {
  id: string;
  key: string;
  label: string;
  path: string;
  kind: "object" | "array";
  from: number;
  to: number;
  line: number;
  itemCount: number;
  rawBytes: number;
  wasPretty: boolean;
}

export interface JsonContainerNode {
  key: string;
  label: string;
  path: string;
  kind: "object" | "array";
  from: number;
  to: number;
  line: number;
  itemCount: number;
  rawBytes: number;
}

export type JsonNodeHit =
  | { type: "nested-string"; entry: NestedJsonEntry }
  | { type: "container"; node: JsonContainerNode };

export type JsonTransformResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

const MAX_NESTED_ENTRIES = 500;
const MAX_CONTAINERS = 4000;

interface JsonToken {
  type: "punct" | "string" | "atom";
  raw: string;
}

function tokenizeValidJson(text: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    if (
      ch === "{" ||
      ch === "}" ||
      ch === "[" ||
      ch === "]" ||
      ch === ":" ||
      ch === ","
    ) {
      tokens.push({ type: "punct", raw: ch });
      i++;
      continue;
    }
    if (ch === '"') {
      const start = i;
      i++;
      while (i < n) {
        const c = text[i]!;
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === '"') {
          i++;
          break;
        }
        i++;
      }
      tokens.push({ type: "string", raw: text.slice(start, i) });
      continue;
    }
    const start = i;
    while (i < n) {
      const c = text[i]!;
      if (
        c === " " ||
        c === "\t" ||
        c === "\n" ||
        c === "\r" ||
        c === "," ||
        c === "}" ||
        c === "]" ||
        c === ":"
      ) {
        break;
      }
      i++;
    }
    tokens.push({ type: "atom", raw: text.slice(start, i) });
  }
  return tokens;
}

/** Formats JSON without passing numbers through IEEE-754 so 64-bit integers stay exact. */
export function formatJsonLossless(
  text: string,
  indentSize = 2
): JsonTransformResult {
  try {
    JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "JSON 语法错误",
    };
  }
  const tokens = tokenizeValidJson(text);
  const unit = " ".repeat(Math.max(1, indentSize));
  const out: string[] = [];
  let depth = 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const next = tokens[i + 1];
    if (tok.type === "punct") {
      if (tok.raw === "{" || tok.raw === "[") {
        const close = tok.raw === "{" ? "}" : "]";
        if (next?.type === "punct" && next.raw === close) {
          out.push(tok.raw, close);
          i++;
        } else {
          depth++;
          out.push(tok.raw, "\n", unit.repeat(depth));
        }
      } else if (tok.raw === "}" || tok.raw === "]") {
        depth = Math.max(0, depth - 1);
        out.push("\n", unit.repeat(depth), tok.raw);
      } else if (tok.raw === ":") {
        out.push(": ");
      } else if (tok.raw === ",") {
        out.push(",\n", unit.repeat(depth));
      }
    } else {
      out.push(tok.raw);
    }
  }

  return { ok: true, text: out.join("") };
}

/** Minifies JSON without altering numeric literals or key ordering. */
export function minifyJsonLossless(text: string): JsonTransformResult {
  try {
    JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "JSON 语法错误",
    };
  }
  const tokens = tokenizeValidJson(text);
  return { ok: true, text: tokens.map((t) => t.raw).join("") };
}

interface ContainerFrame {
  kind: "object" | "array";
  valFrom: number;
  line: number;
  key: string;
  label: string;
  path: string;
  keyFrom: number;
  keyTo: number;
  isRoot: boolean;
  itemCount: number;
  pendingKey: string | null;
  pendingKeyFrom: number;
  pendingKeyTo: number;
  expectingValue: boolean;
  arrayIndex: number;
}

interface InternalNestedEntry extends NestedJsonEntry {
  keyFrom: number;
  keyTo: number;
}

interface InternalContainer {
  key: string;
  label: string;
  path: string;
  kind: "object" | "array";
  from: number;
  to: number;
  keyFrom: number;
  keyTo: number;
  line: number;
  itemCount: number;
  isRoot: boolean;
}

interface StructureScanResult {
  nested: InternalNestedEntry[];
  containers: InternalContainer[];
}

function formatPropPath(parentPath: string, key: string): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) {
    return `${parentPath}.${key}`;
  }
  return `${parentPath}[${JSON.stringify(key)}]`;
}

function firstDecodedNonWsChar(rawLiteral: string): string {
  // Fast pre-filter inside quotes so ordinary strings don't call JSON.parse.
  let i = 1;
  const end = rawLiteral.length - 1;
  while (i < end) {
    const ch = rawLiteral[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "\\") {
      const next = rawLiteral[i + 1];
      if (next === "n" || next === "r" || next === "t") {
        i += 2;
        continue;
      }
      if (next === "u" && i + 5 < end) {
        const hex = rawLiteral.slice(i + 2, i + 6);
        const code = Number.parseInt(hex, 16);
        if (!Number.isNaN(code)) {
          const decoded = String.fromCharCode(code);
          if (/\s/.test(decoded)) {
            i += 6;
            continue;
          }
          return decoded;
        }
      }
      return ch;
    }
    return ch;
  }
  return "";
}

function tryInspectNestedJsonString(
  rawLiteral: string
): {
  kind: "object" | "array";
  itemCount: number;
  rawBytes: number;
  wasPretty: boolean;
} | null {
  if (rawLiteral.length < 4) return null;
  const first = firstDecodedNonWsChar(rawLiteral);
  if (first !== "{" && first !== "[") return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(rawLiteral);
  } catch {
    return null;
  }
  if (typeof decoded !== "string") return null;
  const trimmed = decoded.trim();
  if (
    !(
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    )
  ) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;

  const isArr = Array.isArray(parsed);
  return {
    kind: isArr ? "array" : "object",
    itemCount: Array.isArray(parsed)
      ? parsed.length
      : Object.keys(parsed as Record<string, unknown>).length,
    rawBytes: decoded.length,
    wasPretty: decoded.includes("\n"),
  };
}

function scanJsonSlice(
  text: string,
  baseOffset: number,
  baseLine: number,
  rootPath: string,
  collectContainers: boolean,
  nestedOut: InternalNestedEntry[],
  containersOut: InternalContainer[]
): void {
  const stack: ContainerFrame[] = [];
  let line = baseLine;
  let i = 0;
  const n = text.length;

  const currentSlot = (): {
    key: string;
    label: string;
    path: string;
    keyFrom: number;
    keyTo: number;
  } => {
    const top = stack[stack.length - 1];
    if (!top) {
      return {
        key: rootPath,
        label: rootPath,
        path: rootPath,
        keyFrom: -1,
        keyTo: -1,
      };
    }
    if (top.kind === "object") {
      const k = top.pendingKey ?? "";
      return {
        key: k,
        label: k || "(key)",
        path: k ? formatPropPath(top.path, k) : top.path,
        keyFrom: top.pendingKeyFrom,
        keyTo: top.pendingKeyTo,
      };
    }
    const idxLabel = `[${top.arrayIndex}]`;
    return {
      key: idxLabel,
      label: idxLabel,
      path: `${top.path}${idxLabel}`,
      keyFrom: -1,
      keyTo: -1,
    };
  };

  const countValueInParent = (): void => {
    const top = stack[stack.length - 1];
    if (!top) return;
    if (top.kind === "object") {
      if (top.pendingKey !== null || top.expectingValue) {
        top.itemCount++;
        top.pendingKey = null;
        top.pendingKeyFrom = -1;
        top.pendingKeyTo = -1;
        top.expectingValue = false;
      }
    } else {
      top.itemCount++;
    }
  };

  while (i < n) {
    const ch = text[i]!;
    if (ch === "\n") {
      line++;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }

    if (ch === "{" || ch === "[") {
      const kind = ch === "{" ? "object" : "array";
      const slot = currentSlot();
      const isRoot = stack.length === 0;
      const valFrom = baseOffset + i;
      const startLine = line;
      countValueInParent();
      stack.push({
        kind,
        valFrom,
        line: startLine,
        key: slot.key,
        label: slot.label,
        path: slot.path,
        keyFrom: slot.keyFrom,
        keyTo: slot.keyTo,
        isRoot,
        itemCount: 0,
        pendingKey: null,
        pendingKeyFrom: -1,
        pendingKeyTo: -1,
        expectingValue: false,
        arrayIndex: 0,
      });
      i++;
      continue;
    }

    if (ch === "}" || ch === "]") {
      const popped = stack.pop();
      if (
        popped &&
        collectContainers &&
        containersOut.length < MAX_CONTAINERS
      ) {
        containersOut.push({
          key: popped.key,
          label: popped.label,
          path: popped.path,
          kind: popped.kind,
          from: popped.valFrom,
          to: baseOffset + i + 1,
          keyFrom: popped.keyFrom,
          keyTo: popped.keyTo,
          line: popped.line,
          itemCount: popped.itemCount,
          isRoot: popped.isRoot,
        });
      }
      i++;
      continue;
    }

    if (ch === ":") {
      const top = stack[stack.length - 1];
      if (top && top.kind === "object") {
        top.expectingValue = true;
      }
      i++;
      continue;
    }

    if (ch === ",") {
      const top = stack[stack.length - 1];
      if (top) {
        if (top.kind === "array") {
          top.arrayIndex++;
        } else {
          top.pendingKey = null;
          top.pendingKeyFrom = -1;
          top.pendingKeyTo = -1;
          top.expectingValue = false;
        }
      }
      i++;
      continue;
    }

    if (ch === '"') {
      const start = i;
      const startLine = line;
      i++;
      while (i < n) {
        const c = text[i]!;
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "\n") line++;
        if (c === '"') {
          i++;
          break;
        }
        i++;
      }
      const end = i;
      const rawLiteral = text.slice(start, end);
      const top = stack[stack.length - 1];

      // Look ahead past whitespace to distinguish object property keys from values.
      let j = end;
      while (j < n && (text[j] === " " || text[j] === "\t" || text[j] === "\r" || text[j] === "\n")) {
        j++;
      }
      const isObjectKey =
        top?.kind === "object" && !top.expectingValue && text[j] === ":";

      if (isObjectKey && top) {
        let keyText: string;
        try {
          keyText = String(JSON.parse(rawLiteral));
        } catch {
          keyText = rawLiteral.slice(1, -1);
        }
        top.pendingKey = keyText;
        top.pendingKeyFrom = baseOffset + start;
        top.pendingKeyTo = baseOffset + end;
      } else {
        if (nestedOut.length < MAX_NESTED_ENTRIES) {
          const info = tryInspectNestedJsonString(rawLiteral);
          if (info) {
            const slot = currentSlot();
            nestedOut.push({
              id: `${slot.path}@${baseOffset + start}`,
              key: slot.key,
              label: slot.label,
              path: slot.path,
              kind: info.kind,
              from: baseOffset + start,
              to: baseOffset + end,
              keyFrom: slot.keyFrom,
              keyTo: slot.keyTo,
              line: startLine,
              itemCount: info.itemCount,
              rawBytes: info.rawBytes,
              wasPretty: info.wasPretty,
            });
          }
        }
        countValueInParent();
      }
      continue;
    }

    // Primitive atom (number / true / false / null)
    while (i < n) {
      const c = text[i]!;
      if (
        c === " " ||
        c === "\t" ||
        c === "\r" ||
        c === "\n" ||
        c === "," ||
        c === "}" ||
        c === "]" ||
        c === ":"
      ) {
        break;
      }
      i++;
    }
    countValueInParent();
  }
}

function scanJsonStructure(
  text: string,
  lang: "json" | "jsonl",
  collectContainers: boolean
): StructureScanResult {
  const nested: InternalNestedEntry[] = [];
  const containers: InternalContainer[] = [];

  if (lang === "jsonl") {
    const rawLines = text.split("\n");
    let offset = 0;
    for (let idx = 0; idx < rawLines.length; idx++) {
      const rawLine = rawLines[idx]!;
      const cleanLine = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (cleanLine.trim() !== "") {
        scanJsonSlice(
          cleanLine,
          offset,
          idx + 1,
          `L${idx + 1}`,
          collectContainers,
          nested,
          containers
        );
      }
      offset += rawLine.length + 1;
      if (nested.length >= MAX_NESTED_ENTRIES && !collectContainers) break;
    }
  } else {
    scanJsonSlice(text, 0, 1, "$", collectContainers, nested, containers);
  }

  return { nested, containers };
}

function toPublicNestedEntry(e: InternalNestedEntry): NestedJsonEntry {
  return {
    id: e.id,
    key: e.key,
    label: e.label,
    path: e.path,
    kind: e.kind,
    from: e.from,
    to: e.to,
    line: e.line,
    itemCount: e.itemCount,
    rawBytes: e.rawBytes,
    wasPretty: e.wasPretty,
  };
}

/** Scans a JSON or JSONL document for string values that contain valid JSON objects/arrays. */
export function scanNestedJsonStrings(
  text: string,
  lang: "json" | "jsonl" = "json"
): NestedJsonEntry[] {
  if (!text.trim()) return [];
  return scanJsonStructure(text, lang, false).nested.map(toPublicNestedEntry);
}

/** Finds the nested JSON string or enclosing JSON object/array container at a document offset. */
export function findJsonNodeAtOffset(
  text: string,
  offset: number,
  lang: "json" | "jsonl" = "json"
): JsonNodeHit | null {
  if (!text.trim()) return null;
  const clamped = Math.max(0, Math.min(offset, text.length));
  const { nested, containers } = scanJsonStructure(text, lang, true);

  for (const entry of nested) {
    if (
      (clamped >= entry.from && clamped <= entry.to) ||
      (entry.keyFrom >= 0 && clamped >= entry.keyFrom && clamped <= entry.to)
    ) {
      return { type: "nested-string", entry: toPublicNestedEntry(entry) };
    }
  }

  let best: InternalContainer | null = null;
  for (const c of containers) {
    const start = c.keyFrom >= 0 ? c.keyFrom : c.from;
    if (clamped >= start && clamped <= c.to) {
      if (!best) {
        best = c;
      } else if (best.isRoot && !c.isRoot) {
        best = c;
      } else if (c.isRoot === best.isRoot && c.to - c.from < best.to - best.from) {
        best = c;
      }
    }
  }
  if (!best) return null;
  return {
    type: "container",
    node: {
      key: best.key,
      label: best.label,
      path: best.path,
      kind: best.kind,
      from: best.from,
      to: best.to,
      line: best.line,
      itemCount: best.itemCount,
      rawBytes: best.to - best.from,
    },
  };
}

/** Re-locates a nested string or container node by JSONPath after parent formatting or edits. */
export function findJsonNodeByPath(
  text: string,
  targetPath: string,
  targetType: "nested-string" | "container",
  lang: "json" | "jsonl" = "json"
): { from: number; to: number } | null {
  if (!text.trim() || !targetPath) return null;
  const collectContainers = targetType === "container";
  const { nested, containers } = scanJsonStructure(text, lang, collectContainers);
  if (targetType === "nested-string") {
    const match = nested.find((e) => e.path === targetPath);
    return match ? { from: match.from, to: match.to } : null;
  }
  const match = containers.find((c) => c.path === targetPath);
  return match ? { from: match.from, to: match.to } : null;
}

/** Decodes an escaped JSON string literal and losslessly pretty-prints its inner JSON. */
export function unwrapNestedJsonString(rawLiteral: string):
  | {
      ok: true;
      prettyText: string;
      innerText: string;
      wasPretty: boolean;
      kind: "object" | "array";
    }
  | { ok: false; error: string } {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawLiteral);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "无法解析转义字符串",
    };
  }
  if (typeof decoded !== "string") {
    return { ok: false, error: "目标内容不是 JSON 字符串" };
  }
  const trimmed = decoded.trim();
  if (
    !(
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    )
  ) {
    return { ok: false, error: "字符串内容不是 JSON 对象或数组" };
  }
  const formatted = formatJsonLossless(trimmed);
  if (!formatted.ok) return formatted;
  const parsed = JSON.parse(trimmed) as unknown;
  if (parsed === null || typeof parsed !== "object") {
    return { ok: false, error: "字符串内容不是 JSON 对象或数组" };
  }
  return {
    ok: true,
    prettyText: formatted.text,
    innerText: decoded,
    wasPretty: decoded.includes("\n"),
    kind: Array.isArray(parsed) ? "array" : "object",
  };
}

/** Encodes edited inner JSON back into an escaped JSON string literal losslessly. */
export function encodeNestedJsonWriteBack(
  editedText: string,
  style: "minify" | "pretty" = "minify"
): { ok: true; rawLiteral: string } | { ok: false; error: string } {
  const transformed =
    style === "pretty"
      ? formatJsonLossless(editedText)
      : minifyJsonLossless(editedText);
  if (!transformed.ok) return transformed;
  return { ok: true, rawLiteral: JSON.stringify(transformed.text) };
}

/** Formats an edited regular JSON container node to match the parent document indentation. */
export function encodeContainerWriteBack(
  editedText: string,
  parentText: string,
  from: number
): { ok: true; replacement: string } | { ok: false; error: string } {
  const multiline = parentText.includes("\n");
  const transformed = multiline
    ? formatJsonLossless(editedText)
    : minifyJsonLossless(editedText);
  if (!transformed.ok) return transformed;
  if (!multiline) {
    return { ok: true, replacement: transformed.text };
  }
  const lineStart = parentText.lastIndexOf("\n", Math.max(0, from - 1)) + 1;
  const linePrefix = parentText.slice(lineStart, from);
  const indentMatch = /^([ \t]*)/.exec(linePrefix);
  const baseIndent = indentMatch?.[1] ?? "";
  if (!baseIndent) {
    return { ok: true, replacement: transformed.text };
  }
  const indented = transformed.text
    .split("\n")
    .map((line, idx) => (idx === 0 ? line : baseIndent + line))
    .join("\n");
  return { ok: true, replacement: indented };
}

/** Attempts to unescape arbitrary selected text (quoted or unquoted escaped JSON) into pretty JSON. */
export function tryUnescapeSelectionToJson(
  selectedText: string
): JsonTransformResult {
  const trimmed = selectedText.trim();
  if (!trimmed) return { ok: false, error: "选中内容为空" };

  const candidates: string[] = [];
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    candidates.push(trimmed);
  }
  const escapedNewlines = trimmed.replace(/\r?\n/g, "\\n");
  candidates.push(`"${escapedNewlines}"`);

  for (const candidate of candidates) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (typeof decoded !== "string") continue;
    const inner = decoded.trim();
    if (
      !(
        (inner.startsWith("{") && inner.endsWith("}")) ||
        (inner.startsWith("[") && inner.endsWith("]"))
      )
    ) {
      continue;
    }
    const formatted = formatJsonLossless(inner);
    if (formatted.ok) return formatted;
  }

  return { ok: false, error: "选中文本不是有效的转义 JSON" };
}

/** Returns a concise human-readable badge summary for a nested JSON entry. */
export function formatNestedBadgeSummary(
  entry: Pick<NestedJsonEntry, "kind" | "itemCount" | "rawBytes">
): string {
  if (entry.rawBytes >= 1024) {
    const kb = entry.rawBytes / 1024;
    return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  return entry.kind === "array"
    ? `${entry.itemCount} 项`
    : `${entry.itemCount} 键`;
}
