import type { OutlineItem } from "./docx";
import { sanitizeMdUrl } from "./mdCodec";

export interface MdOpenLinkOptions {
  inSplit?: boolean;
}

export type ResolvedMdLink =
  | { kind: "web"; url: string }
  | { kind: "mailto"; url: string }
  | { kind: "hash"; fragment: string }
  | {
      kind: "local";
      path: string;
      rawTarget: string;
      line?: number;
      fragment?: string;
    }
  | { kind: "unresolved-relative"; rawTarget: string }
  | { kind: "invalid" };

export function safeDecodeURIComponent(s: string): string {
  if (s.indexOf("%") === -1) return s;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function normalizePosixPath(raw: string): string {
  const unified = raw.replace(/\\/g, "/");
  const isAbs = unified.startsWith("/");
  const parts = unified.split("/");
  const stack: string[] = [];

  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!isAbs) {
        stack.push("..");
      }
      continue;
    }
    stack.push(part);
  }

  if (isAbs) {
    return "/" + stack.join("/");
  }
  return stack.length > 0 ? stack.join("/") : ".";
}

export function dirOfPosixPath(filePath: string): string {
  const normalized = normalizePosixPath(filePath);
  const idx = normalized.lastIndexOf("/");
  if (idx <= 0) return "/";
  return normalized.slice(0, idx);
}

export function parseLineFragment(fragment?: string): number | undefined {
  if (!fragment) return undefined;
  const m = /^L(\d+)(?:-L?\d+)?$/i.exec(fragment.trim());
  if (!m) return undefined;
  const n = Number.parseInt(m[1]!, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function unwrapAngleHref(rawHref: string): string {
  const trimmed = rawHref.trim();
  if (trimmed.startsWith("<") && trimmed.endsWith(">") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeHomeRelativeSuffix(rawSuffix: string): string {
  const unified = safeDecodeURIComponent(rawSuffix.replace(/\\/g, "/"));
  const parts = unified.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else {
        stack.push("..");
      }
      continue;
    }
    stack.push(part);
  }
  return stack.join("/");
}

export function resolveMdLinkTarget(
  rawHref: string,
  currentDocPath: string
): ResolvedMdLink {
  const unwrapped = unwrapAngleHref(rawHref);
  const safe = sanitizeMdUrl(unwrapped);
  if (!safe || /^data:/i.test(safe)) {
    return { kind: "invalid" };
  }

  if (/^https?:\/\//i.test(safe)) {
    return { kind: "web", url: safe };
  }
  if (/^mailto:/i.test(safe)) {
    return { kind: "mailto", url: safe };
  }
  if (safe.startsWith("#")) {
    const fragment = safeDecodeURIComponent(safe.slice(1)).trim();
    return fragment ? { kind: "hash", fragment } : { kind: "invalid" };
  }

  const hashIdx = safe.indexOf("#");
  const beforeHash = hashIdx >= 0 ? safe.slice(0, hashIdx) : safe;
  const rawFragment = hashIdx >= 0 ? safe.slice(hashIdx + 1) : "";
  const queryIdx = beforeHash.indexOf("?");
  const rawPathPart = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash;

  const fragment = rawFragment
    ? safeDecodeURIComponent(rawFragment).trim() || undefined
    : undefined;
  const line = parseLineFragment(fragment);
  const anchorMeta = {
    ...(line ? { line } : {}),
    ...(fragment ? { fragment } : {}),
  };

  if (/^file:\/\//i.test(rawPathPart)) {
    const rest = rawPathPart.slice(7);
    let pathname = "";
    if (rest.startsWith("/")) {
      pathname = rest;
    } else if (/^localhost\//i.test(rest)) {
      pathname = rest.slice("localhost".length);
    } else {
      return { kind: "invalid" };
    }
    const normalized = normalizePosixPath(safeDecodeURIComponent(pathname));
    return normalized.startsWith("/")
      ? { kind: "local", path: normalized, rawTarget: safe, ...anchorMeta }
      : { kind: "invalid" };
  }

  if (rawPathPart.startsWith("//")) {
    return { kind: "invalid" };
  }

  if (rawPathPart.startsWith("~/")) {
    const normalizedSuffix = normalizeHomeRelativeSuffix(rawPathPart.slice(2));
    if (!normalizedSuffix) {
      return { kind: "invalid" };
    }
    return {
      kind: "local",
      path: "~/" + normalizedSuffix,
      rawTarget: safe,
      ...anchorMeta,
    };
  }

  if (rawPathPart.startsWith("/")) {
    const normalized = normalizePosixPath(safeDecodeURIComponent(rawPathPart));
    return {
      kind: "local",
      path: normalized,
      rawTarget: safe,
      ...anchorMeta,
    };
  }

  if (rawPathPart !== "") {
    const base = currentDocPath.trim();
    if (!base.startsWith("/")) {
      return { kind: "unresolved-relative", rawTarget: safe };
    }
    const baseDir = dirOfPosixPath(base);
    const rel = safeDecodeURIComponent(rawPathPart.replace(/\\/g, "/"));
    const resolved = normalizePosixPath(`${baseDir}/${rel}`);
    return {
      kind: "local",
      path: resolved,
      rawTarget: safe,
      ...anchorMeta,
    };
  }

  return { kind: "invalid" };
}

export function slugifyMdHeading(text: string): string {
  return text
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

export function findHeadingBlockByAnchor(
  outline: readonly OutlineItem[],
  fragment: string
): number | null {
  const rawTarget = fragment.trim().toLowerCase();
  if (!rawTarget) return null;
  const slugTarget = slugifyMdHeading(fragment);
  const seenCounts = new Map<string, number>();

  for (const item of outline) {
    const rawItem = item.text.replace(/[\u200B-\u200D\uFEFF]/g, "").trim().toLowerCase();
    const baseSlug = slugifyMdHeading(item.text);
    const count = seenCounts.get(baseSlug) ?? 0;
    seenCounts.set(baseSlug, count + 1);
    const dedupSlug = count === 0 ? baseSlug : `${baseSlug}-${count}`;

    if (
      (dedupSlug && dedupSlug === slugTarget) ||
      (dedupSlug && dedupSlug === rawTarget) ||
      (count === 0 && rawItem === rawTarget)
    ) {
      return item.index;
    }
  }
  return null;
}

function findCodeSpanEnd(text: string, openPos: number): number {
  let ticks = 0;
  while (openPos + ticks < text.length && text.charCodeAt(openPos + ticks) === 96) {
    ticks++;
  }
  let pos = openPos + ticks;
  while (pos < text.length) {
    if (text.charCodeAt(pos) === 96) {
      let run = 0;
      while (pos + run < text.length && text.charCodeAt(pos + run) === 96) {
        run++;
      }
      if (run === ticks) {
        return pos + run;
      }
      pos += run;
    } else {
      pos++;
    }
  }
  return -1;
}

function findClosingLinkBracket(text: string, openBracketPos: number): number {
  let depth = 1;
  let pos = openBracketPos + 1;
  while (pos < text.length) {
    const ch = text.charCodeAt(pos);
    if (ch === 92 /* \ */) {
      pos += 2;
      continue;
    }
    if (ch === 96 /* ` */) {
      const codeEnd = findCodeSpanEnd(text, pos);
      if (codeEnd !== -1) {
        pos = codeEnd;
        continue;
      }
      pos++;
      continue;
    }
    if (ch === 91 /* [ */) {
      depth++;
      pos++;
      continue;
    }
    if (ch === 93 /* ] */) {
      depth--;
      if (depth === 0) return pos;
      pos++;
      continue;
    }
    pos++;
  }
  return -1;
}

function skipLinkTitleAndCloseParen(text: string, pos: number): number {
  while (pos < text.length && (text.charCodeAt(pos) === 32 || text.charCodeAt(pos) === 9)) {
    pos++;
  }
  if (pos >= text.length) return -1;
  if (text.charCodeAt(pos) === 41 /* ) */) return pos + 1;

  const quote = text.charCodeAt(pos);
  if (quote !== 34 /* " */ && quote !== 39 /* ' */ && quote !== 40 /* ( */) {
    return -1;
  }
  const closeChar = quote === 40 ? 41 : quote;
  pos++;
  while (pos < text.length) {
    const ch = text.charCodeAt(pos);
    if (ch === 92 /* \ */) {
      pos += 2;
      continue;
    }
    if (ch === closeChar) {
      pos++;
      while (pos < text.length && (text.charCodeAt(pos) === 32 || text.charCodeAt(pos) === 9)) {
        pos++;
      }
      return pos < text.length && text.charCodeAt(pos) === 41 ? pos + 1 : -1;
    }
    pos++;
  }
  return -1;
}

function parseInlineLinkTargetEnd(
  text: string,
  openParenPos: number
): { url: string; endPos: number } | null {
  let pos = openParenPos + 1;
  while (pos < text.length && (text.charCodeAt(pos) === 32 || text.charCodeAt(pos) === 9)) {
    pos++;
  }
  if (pos >= text.length) return null;

  if (text.charCodeAt(pos) === 60 /* < */) {
    const urlStart = pos + 1;
    pos++;
    while (pos < text.length) {
      const ch = text.charCodeAt(pos);
      if (ch === 92 /* \ */) {
        pos += 2;
        continue;
      }
      if (ch === 60 /* < */ || ch === 10 || ch === 13) {
        return null;
      }
      if (ch === 62 /* > */) {
        const rawUrl = text.slice(urlStart, pos).trim();
        const endPos = skipLinkTitleAndCloseParen(text, pos + 1);
        if (endPos === -1 || rawUrl === "") return null;
        return { url: rawUrl, endPos };
      }
      pos++;
    }
    return null;
  }

  const urlStart = pos;
  let parenDepth = 0;
  while (pos < text.length) {
    const ch = text.charCodeAt(pos);
    if (ch === 92 /* \ */) {
      pos += 2;
      continue;
    }
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      break;
    }
    if (ch === 40 /* ( */) {
      parenDepth++;
      pos++;
      continue;
    }
    if (ch === 41 /* ) */) {
      if (parenDepth === 0) {
        const rawUrl = text.slice(urlStart, pos).trim();
        return rawUrl ? { url: rawUrl, endPos: pos + 1 } : null;
      }
      parenDepth--;
      pos++;
      continue;
    }
    pos++;
  }

  const rawUrl = text.slice(urlStart, pos).trim();
  if (!rawUrl || parenDepth !== 0) return null;
  const endPos = skipLinkTitleAndCloseParen(text, pos);
  if (endPos === -1) return null;
  return { url: rawUrl, endPos };
}

function trimBareUrlSuffix(raw: string): string {
  let out = raw;
  while (out.length > 0) {
    const last = out[out.length - 1]!;
    if (".,;:!?'\"".includes(last)) {
      out = out.slice(0, -1);
      continue;
    }
    if (last === ")") {
      const opens = (out.match(/\(/g) ?? []).length;
      const closes = (out.match(/\)/g) ?? []).length;
      if (closes > opens) {
        out = out.slice(0, -1);
        continue;
      }
    }
    if (last === "]") {
      const opens = (out.match(/\[/g) ?? []).length;
      const closes = (out.match(/\]/g) ?? []).length;
      if (closes > opens) {
        out = out.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return out;
}

export function findMarkdownLinkAtLineOffset(
  lineText: string,
  offset: number
): string | null {
  if (offset < 0 || offset > lineText.length) return null;

  let i = 0;
  while (i < lineText.length) {
    const ch = lineText.charCodeAt(i);

    if (ch === 92 /* \ */) {
      i += 2;
      continue;
    }

    if (ch === 96 /* ` */) {
      const codeEnd = findCodeSpanEnd(lineText, i);
      if (codeEnd !== -1) {
        i = codeEnd;
        continue;
      }
      i++;
      continue;
    }

    // Skip Markdown image syntax ![alt](src)
    if (ch === 33 /* ! */ && lineText.charCodeAt(i + 1) === 91 /* [ */) {
      const closeBracket = findClosingLinkBracket(lineText, i + 1);
      if (closeBracket !== -1 && lineText.charCodeAt(closeBracket + 1) === 40 /* ( */) {
        const target = parseInlineLinkTargetEnd(lineText, closeBracket + 1);
        if (target) {
          i = target.endPos;
          continue;
        }
      }
      i += 2;
      continue;
    }

    // Standard inline link [label](target)
    if (ch === 91 /* [ */) {
      const closeBracket = findClosingLinkBracket(lineText, i);
      if (closeBracket !== -1 && lineText.charCodeAt(closeBracket + 1) === 40 /* ( */) {
        const target = parseInlineLinkTargetEnd(lineText, closeBracket + 1);
        if (target) {
          if (offset >= i && offset <= target.endPos) {
            return target.url;
          }
          i = target.endPos;
          continue;
        }
      }
      i++;
      continue;
    }

    // Autolinks <https://...>, <http://...>, <mailto:...>, <file://...>
    if (ch === 60 /* < */) {
      const m = /^<((?:https?:\/\/|mailto:|file:\/\/)[^<>\s]+)>/i.exec(lineText.slice(i));
      if (m) {
        const end = i + m[0].length;
        if (offset >= i && offset <= end) {
          return m[1]!;
        }
        i = end;
        continue;
      }
    }

    // Bare http(s):// URLs
    if (
      (ch === 104 /* h */ || ch === 72 /* H */) &&
      (i === 0 || !/[A-Za-z0-9_/-]/.test(lineText[i - 1]!))
    ) {
      const m = /^https?:\/\/[^\s<>]+/i.exec(lineText.slice(i));
      if (m) {
        const cleaned = trimBareUrlSuffix(m[0]);
        if (cleaned.length > 8) {
          const end = i + cleaned.length;
          if (offset >= i && offset <= end) {
            return cleaned;
          }
          i = end;
          continue;
        }
      }
    }

    i++;
  }

  return null;
}
