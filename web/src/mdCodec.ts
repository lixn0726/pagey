import type { OutlineItem } from "./docx";

export type MdAlign = "left" | "center" | "right" | null;
export type MdViewMode = "preview" | "source" | "split";

export type MdInline =
  | { type: "text"; text: string }
  | { type: "bold"; children: MdInline[] }
  | { type: "italic"; children: MdInline[] }
  | { type: "strike"; children: MdInline[] }
  | { type: "code"; code: string }
  | { type: "link"; href: string; title?: string; children: MdInline[] }
  | { type: "image"; src: string; alt: string; title?: string }
  | { type: "br" };

export type MdBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: MdInline[] }
  | { type: "paragraph"; inlines: MdInline[] }
  | { type: "quote"; inlines: MdInline[] }
  | { type: "list_item"; listKind: "ul" | "ol" | "task"; level: number; checked?: boolean; inlines: MdInline[] }
  | { type: "code"; lang: string; code: string }
  | { type: "hr" }
  | { type: "table"; aligns: MdAlign[]; headers: MdInline[][]; rows: MdInline[][][] };

export interface MdStats {
  chars: number;
  words: number;
  lines: number;
  readMins: number;
  sourceMode: boolean;
  viewMode?: MdViewMode;
  largeFile?: boolean;
}

export const MD_LARGE_CHARS_THRESHOLD = 250_000;
export const MD_LARGE_LINES_THRESHOLD = 6_000;

export function isLargeMarkdownText(md: string): boolean {
  if (md.length >= MD_LARGE_CHARS_THRESHOLD) return true;
  let lines = 1;
  let pos = 0;
  const hasCr = md.indexOf("\r") !== -1;
  if (!hasCr) {
    while (true) {
      const nl = md.indexOf("\n", pos);
      if (nl === -1) return false;
      lines++;
      if (lines >= MD_LARGE_LINES_THRESHOLD) return true;
      pos = nl + 1;
    }
  }
  const n = md.length;
  for (let i = 0; i < n; i++) {
    const c = md.charCodeAt(i);
    if (c === 13) {
      lines++;
      if (lines >= MD_LARGE_LINES_THRESHOLD) return true;
      if (i + 1 < n && md.charCodeAt(i + 1) === 10) i++;
    } else if (c === 10) {
      lines++;
      if (lines >= MD_LARGE_LINES_THRESHOLD) return true;
    }
  }
  return false;
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;

function isWhitespaceCode(c: number): boolean {
  if (c === 32 || (c >= 9 && c <= 13)) return true;
  if (c < 0xa0) return false;
  return (
    c === 0xa0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000 ||
    c === 0xfeff
  );
}

function isAsciiPunctCode(c: number): boolean {
  return (
    (c >= 33 && c <= 47) ||
    (c >= 58 && c <= 64) ||
    (c >= 91 && c <= 96) ||
    (c >= 123 && c <= 126)
  );
}

function isAlnumCode(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isAlnumOrUsCode(c: number): boolean {
  return isAlnumCode(c) || c === 95;
}

function isCjkWordCode(c: number): boolean {
  return (
    (c >= 0x4e00 && c <= 0x9fff) ||
    (c >= 0x3400 && c <= 0x4dbf) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0x3040 && c <= 0x30ff) ||
    (c >= 0xac00 && c <= 0xd7af)
  );
}

function decodeUrlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);?/g, (_, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&(colon|tab|newline|nbsp);/gi, (_, name: string) =>
      name.toLowerCase() === "colon" ? ":" : "",
    );
}

export function sanitizeMdUrl(raw: string): string {
  const cleaned = raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, "").trim();
  if (cleaned === "") return "";

  const compact = decodeUrlEntities(cleaned)
    .replace(/[\s\u0000-\u001F\u007F-\u009F]+/g, "")
    .toLowerCase();

  if (
    compact.startsWith("javascript:") ||
    compact.startsWith("vbscript:") ||
    compact.startsWith("data:text/html") ||
    compact.startsWith("data:image/svg+xml")
  ) {
    return "";
  }

  const beforeDelim = compact.split(/[/?#]/, 1)[0] ?? "";
  const colonIdx = beforeDelim.indexOf(":");
  if (colonIdx === -1) {
    return cleaned;
  }

  const scheme = beforeDelim.slice(0, colonIdx + 1);
  if (scheme === "http:" || scheme === "https:" || scheme === "mailto:") {
    // Reject entity-obfuscated or space-split schemes in the literal output.
    if (/^(?:https?:|mailto:)/i.test(cleaned)) {
      return cleaned;
    }
    return "";
  }

  if (scheme === "file:") {
    if (/^file:\/\//i.test(cleaned)) {
      return cleaned;
    }
    return "";
  }

  if (scheme === "data:") {
    return SAFE_DATA_IMAGE_RE.test(cleaned) ? cleaned : "";
  }

  return "";
}

function pushText(out: MdInline[], text: string): void {
  if (text === "") return;
  const last = out[out.length - 1];
  if (last && last.type === "text") {
    last.text += text;
  } else {
    out.push({ type: "text", text });
  }
}

function unescapeAsciiPunct(s: string): string {
  if (s.indexOf("\\") === -1) return s;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 92 /* \ */ && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (isAsciiPunctCode(next)) {
        out += s.charAt(i + 1);
        i++;
        continue;
      }
    }
    out += s.charAt(i);
  }
  return out;
}

function countRun(s: string, start: number, chCode: number, end: number): number {
  let i = start;
  while (i < end && s.charCodeAt(i) === chCode) {
    i++;
  }
  return i - start;
}

interface DelimRun {
  pos: number;
  len: number;
  canClose: boolean;
  canOpen: boolean;
}

interface DelimIndex {
  runs: DelimRun[];
  posToRunIdx: Map<number, number>;
  nextClose3: Int32Array;
  match1: Int32Array;
  match1Res: Int32Array;
  match2: Int32Array;
  match2Res: Int32Array;
}

interface SpanCache {
  spanStart: number;
  end: number;
  failBacktickFrom: Map<number, number> | null;
  backtickMap: Map<number, number[]> | null;
  noCloseBracketFrom: number;
  bracketScans: number;
  bracketMatches: Map<number, number> | null;
  angleFailStart: number;
  angleFailEnd: number;
  noDQuoteFrom: number;
  noSQuoteFrom: number;
  linkTargetFails: number;
  urlParenMatches: Map<number, number> | null;
  tildeDeadFrom: number;
  starDeadFrom1: number;
  starDeadFrom2: number;
  starDeadFrom3: number;
  usDeadFrom1: number;
  usDeadFrom2: number;
  usDeadFrom3: number;
  starMisses: number;
  usMisses: number;
  starIndex: DelimIndex | null;
  usIndex: DelimIndex | null;
}

function createSpanCache(spanStart: number, end: number): SpanCache {
  return {
    spanStart,
    end,
    failBacktickFrom: null,
    backtickMap: null,
    noCloseBracketFrom: end,
    bracketScans: 0,
    bracketMatches: null,
    angleFailStart: end,
    angleFailEnd: -1,
    noDQuoteFrom: end,
    noSQuoteFrom: end,
    linkTargetFails: 0,
    urlParenMatches: null,
    tildeDeadFrom: end,
    starDeadFrom1: end,
    starDeadFrom2: end,
    starDeadFrom3: end,
    usDeadFrom1: end,
    usDeadFrom2: end,
    usDeadFrom3: end,
    starMisses: 0,
    usMisses: 0,
    starIndex: null,
    usIndex: null,
  };
}

function buildBacktickMap(text: string, spanStart: number, end: number): Map<number, number[]> {
  const map = new Map<number, number[]>();
  let i = spanStart;
  while (i < end) {
    if (text.charCodeAt(i) === 96 /* ` */) {
      const len = countRun(text, i, 96, end);
      let list = map.get(len);
      if (!list) {
        list = [];
        map.set(len, list);
      }
      list.push(i);
      i += len;
      continue;
    }
    i++;
  }
  return map;
}

function lowerBound(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((arr[mid] ?? 0) < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo < arr.length ? (arr[lo] ?? -1) : -1;
}

function findClosingBackticks(
  text: string,
  startAfterOpen: number,
  end: number,
  tickCount: number,
  cache: SpanCache | null,
): number {
  if (cache) {
    if (cache.backtickMap && (startAfterOpen <= cache.spanStart || text.charCodeAt(startAfterOpen) !== 96)) {
      const list = cache.backtickMap.get(tickCount);
      return list ? lowerBound(list, startAfterOpen) : -1;
    }
    const failFrom = cache.failBacktickFrom?.get(tickCount);
    if (
      failFrom !== undefined &&
      startAfterOpen >= failFrom &&
      (startAfterOpen <= cache.spanStart || text.charCodeAt(startAfterOpen) !== 96)
    ) {
      return -1;
    }
  }

  let i = startAfterOpen;
  while (i < end) {
    if (text.charCodeAt(i) === 96 /* ` */) {
      const len = countRun(text, i, 96, end);
      if (len === tickCount) {
        return i;
      }
      i += len;
      continue;
    }
    i++;
  }

  if (cache) {
    if (!cache.failBacktickFrom) {
      cache.failBacktickFrom = new Map<number, number>();
    }
    const prev = cache.failBacktickFrom.get(tickCount);
    if (prev === undefined || startAfterOpen < prev) {
      cache.failBacktickFrom.set(tickCount, startAfterOpen);
    }
    if (!cache.backtickMap && cache.failBacktickFrom.size >= 4) {
      cache.backtickMap = buildBacktickMap(text, cache.spanStart, end);
    }
  }
  return -1;
}

function buildBracketMatches(text: string, cache: SpanCache): Map<number, number> {
  const matches = new Map<number, number>();
  const stack: number[] = [];
  let i = cache.spanStart;
  while (i < cache.end) {
    const ch = text.charCodeAt(i);
    if (ch === 92 /* \ */) {
      i += 2;
      continue;
    }
    if (ch === 96 /* ` */) {
      const ticks = countRun(text, i, 96, cache.end);
      const closeTicks = findClosingBackticks(text, i + ticks, cache.end, ticks, cache);
      i = closeTicks !== -1 ? closeTicks + ticks : i + ticks;
      continue;
    }
    if (ch === 91 /* [ */) {
      stack.push(i);
    } else if (ch === 93 /* ] */) {
      const openPos = stack.pop();
      if (openPos !== undefined) {
        matches.set(openPos, i);
      }
    }
    i++;
  }
  return matches;
}

function findClosingBracket(
  text: string,
  openBracketPos: number,
  end: number,
  cache: SpanCache,
): number {
  if (cache.bracketMatches) {
    return cache.bracketMatches.get(openBracketPos) ?? -1;
  }
  if (openBracketPos >= cache.noCloseBracketFrom) {
    return -1;
  }

  cache.bracketScans++;
  if (cache.bracketScans >= 2) {
    cache.bracketMatches = buildBracketMatches(text, cache);
    return cache.bracketMatches.get(openBracketPos) ?? -1;
  }

  let depth = 0;
  let sawCloseBracket = false;
  let i = openBracketPos;
  while (i < end) {
    const ch = text.charCodeAt(i);
    if (ch === 92 /* \ */) {
      i += 2;
      continue;
    }
    if (ch === 96 /* ` */) {
      const ticks = countRun(text, i, 96, end);
      const closeTicks = findClosingBackticks(text, i + ticks, end, ticks, cache);
      if (closeTicks !== -1) {
        i = closeTicks + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (ch === 91 /* [ */) {
      depth++;
    } else if (ch === 93 /* ] */) {
      sawCloseBracket = true;
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  if (!sawCloseBracket && openBracketPos < cache.noCloseBracketFrom) {
    cache.noCloseBracketFrom = openBracketPos;
  }
  return -1;
}

interface ParsedLinkTarget {
  rawUrl: string;
  title?: string;
  endPos: number;
}

function buildUrlParenMatches(text: string, spanStart: number, end: number): Map<number, number> {
  const matches = new Map<number, number>();
  const stack: number[] = [];
  let i = spanStart;
  while (i < end) {
    const ch = text.charCodeAt(i);
    if (ch === 92 /* \ */) {
      if (i + 1 >= end) {
        stack.length = 0;
        break;
      }
      i += 2;
      continue;
    }
    if (ch === 32 || ch === 9 || ch === 10) {
      stack.length = 0;
    } else if (ch === 40 /* ( */) {
      stack.push(i);
    } else if (ch === 41 /* ) */) {
      const openPos = stack.pop();
      if (openPos !== undefined) {
        matches.set(openPos, i);
      }
    }
    i++;
  }
  return matches;
}

function parseLinkTarget(
  text: string,
  openParenPos: number,
  end: number,
  cache: SpanCache,
): ParsedLinkTarget | null {
  if (openParenPos >= end || text.charCodeAt(openParenPos) !== 40 /* ( */) return null;
  let p = openParenPos + 1;

  while (p < end && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) {
    p++;
  }

  let rawUrl = "";
  if (p < end && text.charCodeAt(p) === 60 /* < */) {
    p++;
    const start = p;
    if (p >= cache.angleFailStart && p < cache.angleFailEnd) {
      return null;
    }
    let foundClose = false;
    while (p < end) {
      const ch = text.charCodeAt(p);
      if (ch === 10 /* \n */) {
        cache.angleFailStart = start;
        cache.angleFailEnd = p;
        return null;
      }
      if (ch === 92 /* \ */) {
        p += 2;
        continue;
      }
      if (ch === 62 /* > */) {
        rawUrl = unescapeAsciiPunct(text.slice(start, p));
        p++;
        foundClose = true;
        break;
      }
      p++;
    }
    if (!foundClose) {
      cache.angleFailStart = start;
      cache.angleFailEnd = end;
      return null;
    }
  } else {
    const start = p;
    let parenDepth = 0;
    while (p < end) {
      const ch = text.charCodeAt(p);
      if (ch === 92 /* \ */) {
        if (p + 1 >= end) return null;
        p += 2;
        continue;
      }
      if (ch === 40 /* ( */) {
        if (parenDepth === 0 && cache.urlParenMatches) {
          const matchClose = cache.urlParenMatches.get(p);
          if (matchClose === undefined) return null;
          p = matchClose + 1;
          continue;
        }
        parenDepth++;
        p++;
        continue;
      }
      if (ch === 41 /* ) */) {
        if (parenDepth === 0) {
          break;
        }
        parenDepth--;
        p++;
        continue;
      }
      if (ch === 32 || ch === 9 || ch === 10) {
        if (parenDepth !== 0) {
          cache.linkTargetFails++;
          if (!cache.urlParenMatches && cache.linkTargetFails >= 2) {
            cache.urlParenMatches = buildUrlParenMatches(text, cache.spanStart, end);
          }
          return null;
        }
        break;
      }
      p++;
    }
    if (parenDepth !== 0) {
      cache.linkTargetFails++;
      if (!cache.urlParenMatches && cache.linkTargetFails >= 2) {
        cache.urlParenMatches = buildUrlParenMatches(text, cache.spanStart, end);
      }
      return null;
    }
    rawUrl = unescapeAsciiPunct(text.slice(start, p));
  }

  let hadSpaceAfterUrl = false;
  while (p < end && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) {
    hadSpaceAfterUrl = true;
    p++;
  }

  let title: string | undefined;
  const quoteCh = p < end ? text.charCodeAt(p) : -1;
  if (hadSpaceAfterUrl && (quoteCh === 34 || quoteCh === 39 || quoteCh === 40)) {
    const closeCh = quoteCh === 40 ? 41 : quoteCh;
    if (quoteCh === 34 && p + 1 >= cache.noDQuoteFrom) return null;
    if (quoteCh === 39 && p + 1 >= cache.noSQuoteFrom) return null;
    p++;
    const titleStart = p;
    let closedTitle = false;
    while (p < end) {
      const ch = text.charCodeAt(p);
      if (ch === 92 /* \ */) {
        p += 2;
        continue;
      }
      if (quoteCh === 40 && ch === 40) {
        return null;
      }
      if (ch === closeCh) {
        title = unescapeAsciiPunct(text.slice(titleStart, p));
        p++;
        closedTitle = true;
        break;
      }
      p++;
    }
    if (!closedTitle) {
      if (quoteCh === 34 && titleStart < cache.noDQuoteFrom) cache.noDQuoteFrom = titleStart;
      if (quoteCh === 39 && titleStart < cache.noSQuoteFrom) cache.noSQuoteFrom = titleStart;
      return null;
    }
    while (p < end && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) {
      p++;
    }
  }

  if (p >= end || text.charCodeAt(p) !== 41 /* ) */) return null;

  return title !== undefined
    ? { rawUrl, title, endPos: p + 1 }
    : { rawUrl, endPos: p + 1 };
}

function trySkipLinkOrImage(text: string, pos: number, end: number, cache: SpanCache): number {
  let bracketStart = pos;
  const ch = text.charCodeAt(pos);
  if (ch === 33 /* ! */) {
    if (pos + 1 >= end || text.charCodeAt(pos + 1) !== 91 /* [ */) return -1;
    bracketStart = pos + 1;
  } else if (ch !== 91 /* [ */) {
    return -1;
  }
  const closeBracket = findClosingBracket(text, bracketStart, end, cache);
  if (closeBracket === -1) return -1;
  const target = parseLinkTarget(text, closeBracket + 1, end, cache);
  return target ? target.endPos : -1;
}

function isLeftDelimAllowed(
  text: string,
  pos: number,
  delimChar: "*" | "_",
  runLen: number,
  spanStart: number,
): boolean {
  if (delimChar === "*") return true;
  if (pos <= spanStart) return true;
  const c = text.charCodeAt(pos - 1);
  return runLen === 2 ? !isAlnumCode(c) : !isAlnumOrUsCode(c);
}

function isRightDelimAllowed(
  text: string,
  pos: number,
  delimChar: "*" | "_",
  runLen: number,
  end: number,
): boolean {
  if (delimChar === "*") return true;
  if (pos + runLen >= end) return true;
  const c = text.charCodeAt(pos + runLen);
  return runLen === 2 ? !isAlnumCode(c) : !isAlnumOrUsCode(c);
}

function computeDelimMatches(
  text: string,
  runs: readonly DelimRun[],
  delimChar: "*" | "_",
  targetLen: 1 | 2,
  spanStart: number,
  end: number,
): { direct: Int32Array; residual: Int32Array } {
  const k = runs.length;
  const direct = new Int32Array(k).fill(-1);
  const residual = new Int32Array(k).fill(-1);
  const resLen = targetLen === 1 ? 4 : 5;
  const waiters = new Map<number, number[]>();
  const resWaiters = new Map<number, number[]>();
  let netDepth = 0;

  const addWaiter = (map: Map<number, number[]>, targetDepth: number, runIdx: number): void => {
    let list = map.get(targetDepth);
    if (!list) {
      list = [];
      map.set(targetDepth, list);
    }
    list.push(runIdx);
  };

  const resolveAll = (closeIdx: number): void => {
    for (const list of waiters.values()) {
      for (let i = 0; i < list.length; i++) {
        direct[list[i]!] = closeIdx;
      }
    }
    waiters.clear();
    for (const list of resWaiters.values()) {
      for (let i = 0; i < list.length; i++) {
        residual[list[i]!] = closeIdx;
      }
    }
    resWaiters.clear();
  };

  const resolveAtDepth = (depth: number, closeIdx: number): void => {
    const list = waiters.get(depth);
    if (list) {
      for (let i = 0; i < list.length; i++) {
        direct[list[i]!] = closeIdx;
      }
      waiters.delete(depth);
    }
    const rList = resWaiters.get(depth);
    if (rList) {
      for (let i = 0; i < rList.length; i++) {
        residual[rList[i]!] = closeIdx;
      }
      resWaiters.delete(depth);
    }
  };

  for (let q = 0; q < k; q++) {
    const r = runs[q]!;
    if (r.canClose) {
      if (r.len >= 3 || (r.len === targetLen && r.canOpen)) {
        resolveAll(q);
      } else if (r.len === targetLen) {
        netDepth--;
        resolveAtDepth(netDepth, q);
      }
    }

    if (r.canOpen) {
      if (r.len === targetLen) {
        if (!r.canClose) {
          netDepth++;
        }
        addWaiter(waiters, netDepth - 1, q);
      } else if (r.len >= 3) {
        addWaiter(waiters, netDepth - 1, q);
        if (r.len === resLen) {
          const resCanOpen =
            r.pos + r.len < end &&
            !isWhitespaceCode(text.charCodeAt(r.pos + r.len)) &&
            isLeftDelimAllowed(text, r.pos + 3, delimChar, targetLen, spanStart);
          if (resCanOpen) {
            addWaiter(resWaiters, netDepth - 2, q);
          } else {
            // Residual cannot open, so it behaves identically to `direct[q]`.
            addWaiter(resWaiters, netDepth - 1, q);
          }
        }
      }
    }
  }

  return { direct, residual };
}

function buildDelimIndex(
  text: string,
  delimChar: "*" | "_",
  cache: SpanCache,
): DelimIndex {
  const delimCode = delimChar === "*" ? 42 : 95;
  const runs: DelimRun[] = [];
  const posToRunIdx = new Map<number, number>();
  let i = cache.spanStart;
  while (i < cache.end) {
    const ch = text.charCodeAt(i);
    if (ch === 92 /* \ */) {
      i += 2;
      continue;
    }
    if (ch === 96 /* ` */) {
      const ticks = countRun(text, i, 96, cache.end);
      const closeTicks = findClosingBackticks(text, i + ticks, cache.end, ticks, cache);
      i = closeTicks !== -1 ? closeTicks + ticks : i + ticks;
      continue;
    }
    if (ch === 91 /* [ */ || (ch === 33 /* ! */ && i + 1 < cache.end && text.charCodeAt(i + 1) === 91)) {
      const afterLink = trySkipLinkOrImage(text, i, cache.end, cache);
      if (afterLink !== -1) {
        i = afterLink;
        continue;
      }
    }
    if (ch === delimCode) {
      const len = countRun(text, i, delimCode, cache.end);
      const canClose =
        i > cache.spanStart &&
        !isWhitespaceCode(text.charCodeAt(i - 1)) &&
        isRightDelimAllowed(text, i, delimChar, len, cache.end);
      const canOpen =
        i + len < cache.end &&
        !isWhitespaceCode(text.charCodeAt(i + len)) &&
        isLeftDelimAllowed(text, i, delimChar, len, cache.spanStart);
      posToRunIdx.set(i, runs.length);
      runs.push({ pos: i, len, canClose, canOpen });
      i += len;
      continue;
    }
    i++;
  }

  const k = runs.length;
  const nextClose3 = new Int32Array(k).fill(-1);
  let nearest3 = -1;
  for (let q = k - 1; q >= 0; q--) {
    const r = runs[q]!;
    if (r.len >= 3 && r.canClose) {
      nearest3 = q;
    }
    nextClose3[q] = nearest3;
  }

  const m1 = computeDelimMatches(text, runs, delimChar, 1, cache.spanStart, cache.end);
  const m2 = computeDelimMatches(text, runs, delimChar, 2, cache.spanStart, cache.end);

  return {
    runs,
    posToRunIdx,
    nextClose3,
    match1: m1.direct,
    match1Res: m1.residual,
    match2: m2.direct,
    match2Res: m2.residual,
  };
}

function queryDelimIndex(
  text: string,
  idx: DelimIndex,
  startAfterOpen: number,
  delimChar: "*" | "_",
  targetLen: 1 | 2 | 3,
  spanStart: number,
  end: number,
): number {
  // Every caller passes `startAfterOpen` as either `run.pos + run.len` (len 1..2) or `run.pos + 3` (len >= 3).
  let openRunIdx: number | undefined;
  let isResidual = false;
  const cand1 = idx.posToRunIdx.get(startAfterOpen - 1);
  if (cand1 !== undefined && idx.runs[cand1]!.len === 1) {
    openRunIdx = cand1;
  } else {
    const cand2 = idx.posToRunIdx.get(startAfterOpen - 2);
    if (cand2 !== undefined && idx.runs[cand2]!.len === 2) {
      openRunIdx = cand2;
    } else {
      const cand3 = idx.posToRunIdx.get(startAfterOpen - 3);
      if (cand3 !== undefined && idx.runs[cand3]!.len >= 3) {
        openRunIdx = cand3;
        isResidual = idx.runs[cand3]!.len > 3;
      }
    }
  }
  if (openRunIdx === undefined) return -2; // Sentinel: fallback to linear scan

  const openRun = idx.runs[openRunIdx]!;
  if (targetLen === 3) {
    const closeIdx = openRunIdx + 1 < idx.runs.length ? (idx.nextClose3[openRunIdx + 1] ?? -1) : -1;
    return closeIdx !== -1 ? idx.runs[closeIdx]!.pos : -1;
  }

  const matchArr =
    targetLen === 1
      ? isResidual && openRun.len === 4
        ? idx.match1Res
        : idx.match1
      : isResidual && openRun.len === 5
        ? idx.match2Res
        : idx.match2;
  const closeIdx = matchArr[openRunIdx] ?? -1;
  if (closeIdx === -1) return -1;

  const closeRun = idx.runs[closeIdx]!;
  if (closeRun.len < 3) {
    return closeRun.pos;
  }

  // Only reached when a run of len >= 3 closes a len 1 or 2 opener; scan only the intermediate runs for otherDepth.
  const otherLen = targetLen === 1 ? 2 : 1;
  let otherDepth = 0;
  if (isResidual) {
    const resLen = openRun.len - 3;
    if (resLen === otherLen) {
      const resCanOpen =
        openRun.pos + openRun.len < end &&
        !isWhitespaceCode(text.charCodeAt(openRun.pos + openRun.len)) &&
        isLeftDelimAllowed(text, startAfterOpen, delimChar, resLen, spanStart);
      if (resCanOpen) otherDepth++;
    }
  }
  for (let q = openRunIdx + 1; q < closeIdx; q++) {
    const r = idx.runs[q]!;
    if (r.len === otherLen) {
      if (r.canClose && otherDepth > 0) otherDepth--;
      else if (r.canOpen) otherDepth++;
    }
  }
  return otherDepth > 0 ? closeRun.pos + (targetLen === 1 ? 2 : 1) : closeRun.pos;
}

function findClosingDelim(
  text: string,
  startAfterOpen: number,
  delimChar: "*" | "_",
  targetLen: 1 | 2 | 3,
  cache: SpanCache,
): number {
  const isStar = delimChar === "*";
  const deadFrom = isStar
    ? targetLen === 1
      ? cache.starDeadFrom1
      : targetLen === 2
        ? cache.starDeadFrom2
        : cache.starDeadFrom3
    : targetLen === 1
      ? cache.usDeadFrom1
      : targetLen === 2
        ? cache.usDeadFrom2
        : cache.usDeadFrom3;
  if (startAfterOpen >= deadFrom) return -1;

  const existingIndex = isStar ? cache.starIndex : cache.usIndex;
  if (existingIndex) {
    const res = queryDelimIndex(text, existingIndex, startAfterOpen, delimChar, targetLen, cache.spanStart, cache.end);
    if (res !== -2) return res;
  }

  const delimCode = isStar ? 42 : 95;
  const end = cache.end;
  let i = startAfterOpen;
  let innerSingleDepth = 0;
  let innerDoubleDepth = 0;
  let lastPotentialCloser = -1;

  while (i < end) {
    const ch = text.charCodeAt(i);
    if (ch === 92 /* \ */) {
      i += 2;
      continue;
    }
    if (ch === 96 /* ` */) {
      const ticks = countRun(text, i, 96, end);
      const closeTicks = findClosingBackticks(text, i + ticks, end, ticks, cache);
      i = closeTicks !== -1 ? closeTicks + ticks : i + ticks;
      continue;
    }
    if (ch === 91 /* [ */ || (ch === 33 /* ! */ && i + 1 < end && text.charCodeAt(i + 1) === 91)) {
      const afterLink = trySkipLinkOrImage(text, i, end, cache);
      if (afterLink !== -1) {
        i = afterLink;
        continue;
      }
    }
    if (ch === delimCode) {
      const runLen = countRun(text, i, delimCode, end);
      const canClose =
        i > startAfterOpen &&
        !isWhitespaceCode(text.charCodeAt(i - 1)) &&
        isRightDelimAllowed(text, i, delimChar, runLen, end);
      const canOpen =
        i + runLen < end &&
        !isWhitespaceCode(text.charCodeAt(i + runLen)) &&
        isLeftDelimAllowed(text, i, delimChar, runLen, cache.spanStart);

      if (targetLen === 3) {
        if (canClose && runLen >= 3) return i;
      } else if (targetLen === 2) {
        if (canClose && runLen >= 2) lastPotentialCloser = i;
        if (canClose && runLen === 2) {
          if (innerDoubleDepth > 0 && !canOpen) {
            innerDoubleDepth--;
          } else {
            return i;
          }
        } else if (canClose && runLen >= 3) {
          return innerSingleDepth > 0 ? i + 1 : i;
        } else if (runLen === 2 && !canClose && canOpen) {
          innerDoubleDepth++;
        } else if (runLen === 1) {
          if (canClose && innerSingleDepth > 0) innerSingleDepth--;
          else if (canOpen) innerSingleDepth++;
        }
      } else {
        if (canClose && (runLen === 1 || runLen >= 3)) lastPotentialCloser = i;
        if (canClose && runLen === 1) {
          if (innerSingleDepth > 0 && !canOpen) {
            innerSingleDepth--;
          } else {
            return i;
          }
        } else if (canClose && runLen >= 3) {
          return innerDoubleDepth > 0 ? i + 2 : i;
        } else if (runLen === 1 && !canClose && canOpen) {
          innerSingleDepth++;
        } else if (runLen === 2) {
          if (canClose && innerDoubleDepth > 0) innerDoubleDepth--;
          else if (canOpen) innerDoubleDepth++;
        }
      }
      i += runLen;
      continue;
    }
    i++;
  }

  const newDead = lastPotentialCloser === -1 ? startAfterOpen : Math.max(startAfterOpen, lastPotentialCloser);
  if (isStar) {
    if (targetLen === 1 && newDead < cache.starDeadFrom1) cache.starDeadFrom1 = newDead;
    else if (targetLen === 2 && newDead < cache.starDeadFrom2) cache.starDeadFrom2 = newDead;
    else if (targetLen === 3 && newDead < cache.starDeadFrom3) cache.starDeadFrom3 = newDead;
    cache.starMisses++;
    if (!cache.starIndex && cache.starMisses >= 2 && lastPotentialCloser !== -1) {
      cache.starIndex = buildDelimIndex(text, "*", cache);
    }
  } else {
    if (targetLen === 1 && newDead < cache.usDeadFrom1) cache.usDeadFrom1 = newDead;
    else if (targetLen === 2 && newDead < cache.usDeadFrom2) cache.usDeadFrom2 = newDead;
    else if (targetLen === 3 && newDead < cache.usDeadFrom3) cache.usDeadFrom3 = newDead;
    cache.usMisses++;
    if (!cache.usIndex && cache.usMisses >= 2 && lastPotentialCloser !== -1) {
      cache.usIndex = buildDelimIndex(text, "_", cache);
    }
  }
  return -1;
}

function findClosingTilde(text: string, startAfterOpen: number, cache: SpanCache): number {
  if (startAfterOpen >= cache.tildeDeadFrom) return -1;
  const end = cache.end;
  let i = startAfterOpen;
  while (i < end) {
    const ch = text.charCodeAt(i);
    if (ch === 92 /* \ */) {
      i += 2;
      continue;
    }
    if (ch === 96 /* ` */) {
      const ticks = countRun(text, i, 96, end);
      const closeTicks = findClosingBackticks(text, i + ticks, end, ticks, cache);
      i = closeTicks !== -1 ? closeTicks + ticks : i + ticks;
      continue;
    }
    if (ch === 91 /* [ */ || (ch === 33 /* ! */ && i + 1 < end && text.charCodeAt(i + 1) === 91)) {
      const afterLink = trySkipLinkOrImage(text, i, end, cache);
      if (afterLink !== -1) {
        i = afterLink;
        continue;
      }
    }
    if (ch === 126 /* ~ */) {
      const runLen = countRun(text, i, 126, end);
      if (runLen === 2 && i > startAfterOpen && !isWhitespaceCode(text.charCodeAt(i - 1))) {
        return i;
      }
      i += runLen;
      continue;
    }
    i++;
  }
  if (startAfterOpen < cache.tildeDeadFrom) {
    cache.tildeDeadFrom = startAfterOpen;
  }
  return -1;
}

function hasNonSpaceChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) !== 32) return true;
  }
  return false;
}

function parseInlineSpan(text: string, spanStart: number, end: number): MdInline[] {
  const out: MdInline[] = [];
  if (spanStart >= end) return out;
  const cache = createSpanCache(spanStart, end);
  let i = spanStart;

  while (i < end) {
    const ch = text.charCodeAt(i);

    if (ch === 10 /* \n */) {
      out.push({ type: "br" });
      i++;
      continue;
    }

    if (ch === 92 /* \ */) {
      if (i + 1 < end && isAsciiPunctCode(text.charCodeAt(i + 1))) {
        pushText(out, text.charAt(i + 1));
        i += 2;
        continue;
      }
      pushText(out, "\\");
      i++;
      continue;
    }

    if (ch === 96 /* ` */) {
      const ticks = countRun(text, i, 96, end);
      const closeIdx = findClosingBackticks(text, i + ticks, end, ticks, cache);
      if (closeIdx !== -1) {
        let code = text.slice(i + ticks, closeIdx);
        if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && hasNonSpaceChar(code)) {
          code = code.slice(1, -1);
        }
        out.push({ type: "code", code });
        i = closeIdx + ticks;
        continue;
      }
      pushText(out, text.slice(i, i + ticks));
      i += ticks;
      continue;
    }

    if (ch === 33 /* ! */ && i + 1 < end && text.charCodeAt(i + 1) === 91 /* [ */) {
      const closeBracket = findClosingBracket(text, i + 1, end, cache);
      if (closeBracket !== -1) {
        const target = parseLinkTarget(text, closeBracket + 1, end, cache);
        if (target) {
          const alt = plainTextOfInlines(parseInlineSpan(text, i + 2, closeBracket));
          const src = sanitizeMdUrl(target.rawUrl);
          out.push(
            target.title !== undefined
              ? { type: "image", src, alt, title: target.title }
              : { type: "image", src, alt },
          );
          i = target.endPos;
          continue;
        }
      }
      pushText(out, "!");
      i++;
      continue;
    }

    if (ch === 91 /* [ */) {
      const closeBracket = findClosingBracket(text, i, end, cache);
      if (closeBracket !== -1) {
        const target = parseLinkTarget(text, closeBracket + 1, end, cache);
        if (target) {
          const children = parseInlineSpan(text, i + 1, closeBracket);
          const href = sanitizeMdUrl(target.rawUrl);
          out.push(
            target.title !== undefined
              ? { type: "link", href, title: target.title, children }
              : { type: "link", href, children },
          );
          i = target.endPos;
          continue;
        }
      }
      pushText(out, "[");
      i++;
      continue;
    }

    if (ch === 42 /* * */ || ch === 95 /* _ */) {
      const delim: "*" | "_" = ch === 42 ? "*" : "_";
      const runLen = countRun(text, i, ch, end);
      const canOpen =
        i + runLen < end &&
        !isWhitespaceCode(text.charCodeAt(i + runLen)) &&
        isLeftDelimAllowed(text, i, delim, runLen, spanStart);

      if (canOpen) {
        if (runLen >= 3) {
          const close3 = findClosingDelim(text, i + 3, delim, 3, cache);
          if (close3 !== -1) {
            const inner = parseInlineSpan(text, i + 3, close3);
            out.push({ type: "bold", children: [{ type: "italic", children: inner }] });
            i = close3 + 3;
            continue;
          }
          const close1 = findClosingDelim(text, i + 3, delim, 1, cache);
          const close2 = findClosingDelim(text, i + 3, delim, 2, cache);
          if (close1 !== -1 && close2 !== -1) {
            if (close2 > close1) {
              const inner = parseInlineSpan(text, i + 2, close2);
              out.push({ type: "bold", children: inner });
              i = close2 + 2;
              continue;
            }
            const inner = parseInlineSpan(text, i + 1, close1);
            out.push({ type: "italic", children: inner });
            i = close1 + 1;
            continue;
          }
          if (close2 !== -1) {
            pushText(out, delim);
            i++;
            continue;
          }
          if (close1 !== -1) {
            pushText(out, delim + delim);
            i += 2;
            continue;
          }
        } else if (runLen === 2) {
          const close2 = findClosingDelim(text, i + 2, delim, 2, cache);
          if (close2 !== -1) {
            const inner = parseInlineSpan(text, i + 2, close2);
            out.push({ type: "bold", children: inner });
            i = close2 + 2;
            continue;
          }
        } else {
          const close1 = findClosingDelim(text, i + 1, delim, 1, cache);
          if (close1 !== -1) {
            const inner = parseInlineSpan(text, i + 1, close1);
            out.push({ type: "italic", children: inner });
            i = close1 + 1;
            continue;
          }
        }
      }
      pushText(out, text.slice(i, i + runLen));
      i += runLen;
      continue;
    }

    if (ch === 126 /* ~ */) {
      const runLen = countRun(text, i, 126, end);
      if (runLen === 2 && i + 2 < end && !isWhitespaceCode(text.charCodeAt(i + 2))) {
        const closeIdx = findClosingTilde(text, i + 2, cache);
        if (closeIdx !== -1) {
          const inner = parseInlineSpan(text, i + 2, closeIdx);
          out.push({ type: "strike", children: inner });
          i = closeIdx + 2;
          continue;
        }
      }
      pushText(out, text.slice(i, i + runLen));
      i += runLen;
      continue;
    }

    // Consume plain text up to the next special character to avoid O(N) single-char loops.
    let segEnd = i + 1;
    while (segEnd < end) {
      const next = text.charCodeAt(segEnd);
      if (
        next === 10 ||
        next === 92 ||
        next === 96 ||
        next === 33 ||
        next === 91 ||
        next === 42 ||
        next === 95 ||
        next === 126
      ) {
        break;
      }
      segEnd++;
    }
    pushText(out, text.slice(i, segEnd));
    i = segEnd;
  }

  return out;
}

export function parseInlines(rawText: string): MdInline[] {
  const text = rawText.indexOf("\r") !== -1 ? rawText.replace(/\r\n|\r/g, "\n") : rawText;
  return parseInlineSpan(text, 0, text.length);
}

const FENCE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^\s{0,3}(`+|~+)\s*$/;
const HEADING_RE = /^\s{0,3}(#{1,6})(?:\s+(.*))?$/;
const HR_DASH_RE = /^\s{0,3}(?:-\s*){3,}$/;
const HR_STAR_RE = /^\s{0,3}(?:\*\s*){3,}$/;
const HR_US_RE = /^\s{0,3}(?:_\s*){3,}$/;
const TABLE_SEP_CELLS_RE = /^:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)*$/;

function isTableSepLine(sepLine: string): boolean {
  let s = sepLine.trim();
  if (s.startsWith("|")) {
    s = s.slice(1);
  }
  if (s.endsWith("|")) {
    s = s.slice(0, -1);
  }
  s = s.trim();
  return TABLE_SEP_CELLS_RE.test(s);
}

function stripTrailingHeadingHashes(raw: string): string {
  let end = raw.length;
  while (end > 0 && isWhitespaceCode(raw.charCodeAt(end - 1))) {
    end--;
  }
  let k = end;
  while (k > 0 && raw.charCodeAt(k - 1) === 35 /* # */) {
    k--;
  }
  if (k < end && (k === 0 || isWhitespaceCode(raw.charCodeAt(k - 1)))) {
    end = k;
    while (end > 0 && isWhitespaceCode(raw.charCodeAt(end - 1))) {
      end--;
    }
  }
  let start = 0;
  while (start < end && isWhitespaceCode(raw.charCodeAt(start))) {
    start++;
  }
  return raw.slice(start, end);
}
const QUOTE_RE = /^\s{0,3}> ?(.*)$/;
const TASK_LIST_RE = /^(\s*)[-*+]\s+\[([ xX])\]\s*(.*)$/;
const UL_LIST_RE = /^(\s*)[-*+]\s+(.*)$/;
const OL_LIST_RE = /^(\s*)\d+[.)]\s+(.*)$/;

function matchFenceOpen(line: string): { char: string; len: number; lang: string } | null {
  const m = FENCE_OPEN_RE.exec(line);
  if (!m) return null;
  const fence = m[1] ?? "";
  const info = m[2] ?? "";
  const char = fence.charAt(0);
  if (char === "`" && info.includes("`")) return null;
  return { char, len: fence.length, lang: info.trim() };
}

function isHrLine(line: string): boolean {
  return HR_DASH_RE.test(line) || HR_STAR_RE.test(line) || HR_US_RE.test(line);
}

function isListItemLine(line: string): boolean {
  return TASK_LIST_RE.test(line) || UL_LIST_RE.test(line) || OL_LIST_RE.test(line);
}

function computeIndentLevel(leadingWs: string): number {
  let spaces = 0;
  for (let i = 0; i < leadingWs.length; i++) {
    spaces += leadingWs.charAt(i) === "\t" ? 2 : 1;
  }
  return Math.min(4, Math.floor(spaces / 2));
}

function isEscapedAt(s: string, idx: number): boolean {
  let backslashes = 0;
  let k = idx - 1;
  while (k >= 0 && s.charAt(k) === "\\") {
    backslashes++;
    k--;
  }
  return backslashes % 2 === 1;
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) {
    s = s.slice(1);
  }
  if (s.endsWith("|") && !isEscapedAt(s, s.length - 1)) {
    s = s.slice(0, -1);
  }

  const cells: string[] = [];
  let cellStart = 0;
  let i = 0;
  let rowCache: SpanCache | null = null;

  while (i < s.length) {
    const ch = s.charAt(i);
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const ticks = countRun(s, i, 96, s.length);
      if (!rowCache) rowCache = createSpanCache(0, s.length);
      const closeIdx = findClosingBackticks(s, i + ticks, s.length, ticks, rowCache);
      if (closeIdx !== -1) {
        i = closeIdx + ticks;
        continue;
      }
      i += ticks;
      continue;
    }
    if (ch === "|") {
      cells.push(s.slice(cellStart, i).trim());
      cellStart = i + 1;
    }
    i++;
  }
  cells.push(s.slice(cellStart).trim());
  return cells;
}

function parseTableStart(
  lines: string[],
  idx: number,
): { headerCells: string[]; aligns: MdAlign[] } | null {
  const headerLine = lines[idx];
  const sepLine = lines[idx + 1];
  if (headerLine === undefined || sepLine === undefined) return null;
  if (!headerLine.includes("|") || !sepLine.includes("|")) return null;
  if (!isTableSepLine(sepLine)) return null;

  const headerCells = splitTableRow(headerLine);
  const sepCells = splitTableRow(sepLine);
  if (headerCells.length === 0 || headerCells.length !== sepCells.length) return null;

  const aligns: MdAlign[] = sepCells.map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (left) return "left";
    if (right) return "right";
    return null;
  });

  return { headerCells, aligns };
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (line === undefined) return false;
  if (line.trim() === "") return true;
  if (matchFenceOpen(line) !== null) return true;
  if (HEADING_RE.test(line)) return true;
  if (isHrLine(line)) return true;
  if (parseTableStart(lines, idx) !== null) return true;
  if (QUOTE_RE.test(line)) return true;
  if (isListItemLine(line)) return true;
  return false;
}

export function parseMarkdown(md: string): MdBlock[] {
  const normalized = md.replace(/\r\n|\r/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    if (line.trim() === "") {
      i++;
      continue;
    }

    // 1. Fenced code block
    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        const closeMatch = FENCE_CLOSE_RE.exec(cur);
        if (closeMatch) {
          const closeFence = closeMatch[1] ?? "";
          if (closeFence.charAt(0) === fence.char && closeFence.length >= fence.len) {
            i++;
            break;
          }
        }
        codeLines.push(cur);
        i++;
      }
      blocks.push({ type: "code", lang: fence.lang, code: codeLines.join("\n") });
      continue;
    }

    // 2. ATX heading
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const hashes = headingMatch[1] ?? "#";
      const content = stripTrailingHeadingHashes(headingMatch[2] ?? "");
      blocks.push({
        type: "heading",
        level: hashes.length as 1 | 2 | 3 | 4 | 5 | 6,
        inlines: parseInlines(content),
      });
      i++;
      continue;
    }

    // 3. Horizontal rule (checked before list items so `---` / `* * *` is HR)
    if (isHrLine(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // 4. GFM pipe table
    const tableStart = parseTableStart(lines, i);
    if (tableStart) {
      const colCount = tableStart.headerCells.length;
      const headers = tableStart.headerCells.map((cell) => parseInlines(cell));
      const rows: MdInline[][][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i]!;
        if (
          rowLine.trim() === "" ||
          !rowLine.includes("|") ||
          matchFenceOpen(rowLine) !== null ||
          HEADING_RE.test(rowLine) ||
          isHrLine(rowLine) ||
          QUOTE_RE.test(rowLine) ||
          isListItemLine(rowLine)
        ) {
          break;
        }
        const rawCells = splitTableRow(rowLine);
        const normalizedRow: MdInline[][] = [];
        for (let c = 0; c < colCount; c++) {
          const cellText = rawCells[c] ?? "";
          normalizedRow.push(parseInlines(cellText));
        }
        rows.push(normalizedRow);
        i++;
      }
      blocks.push({ type: "table", aligns: tableStart.aligns, headers, rows });
      continue;
    }

    // 5. Blockquote
    const quoteMatch = QUOTE_RE.exec(line);
    if (quoteMatch) {
      const quoteLines: string[] = [quoteMatch[1] ?? ""];
      i++;
      while (i < lines.length) {
        const nextMatch = QUOTE_RE.exec(lines[i]!);
        if (!nextMatch) break;
        quoteLines.push(nextMatch[1] ?? "");
        i++;
      }
      blocks.push({
        type: "quote",
        inlines: parseInlines(quoteLines.join("\n")),
      });
      continue;
    }

    // 6. List items (task before bullet)
    const taskMatch = TASK_LIST_RE.exec(line);
    if (taskMatch) {
      const level = computeIndentLevel(taskMatch[1] ?? "");
      const mark = taskMatch[2] ?? " ";
      const content = taskMatch[3] ?? "";
      blocks.push({
        type: "list_item",
        listKind: "task",
        level,
        checked: mark === "x" || mark === "X",
        inlines: parseInlines(content),
      });
      i++;
      continue;
    }

    const ulMatch = UL_LIST_RE.exec(line);
    if (ulMatch) {
      const level = computeIndentLevel(ulMatch[1] ?? "");
      const content = ulMatch[2] ?? "";
      blocks.push({
        type: "list_item",
        listKind: "ul",
        level,
        inlines: parseInlines(content),
      });
      i++;
      continue;
    }

    const olMatch = OL_LIST_RE.exec(line);
    if (olMatch) {
      const level = computeIndentLevel(olMatch[1] ?? "");
      const content = olMatch[2] ?? "";
      blocks.push({
        type: "list_item",
        listKind: "ol",
        level,
        inlines: parseInlines(content),
      });
      i++;
      continue;
    }

    // 7. Paragraph
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]!);
      i++;
    }
    blocks.push({
      type: "paragraph",
      inlines: parseInlines(paraLines.join("\n")),
    });
  }

  if (blocks.length === 0) {
    return [{ type: "paragraph", inlines: [] }];
  }
  return blocks;
}

function longestBacktickRun(s: string): number {
  let max = 0;
  let cur = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charAt(i) === "`") {
      cur++;
      if (cur > max) max = cur;
    } else {
      cur = 0;
    }
  }
  return max;
}

function stripZeroWidth(s: string): string {
  return s.replace(/\u200B/g, "");
}

function formatLinkTargetUrl(url: string): string {
  if (url === "") return "";
  if (/[\s<>]/.test(url)) return `<${url}>`;
  return url;
}

export function serializeInlines(inlines: MdInline[], inTableCell?: boolean): string {
  const tableMode = Boolean(inTableCell);
  let out = "";

  for (const node of inlines) {
    switch (node.type) {
      case "text": {
        const clean = stripZeroWidth(node.text);
        out += tableMode ? clean.replace(/\|/g, "\\|") : clean;
        break;
      }
      case "bold": {
        out += `**${serializeInlines(node.children, tableMode)}**`;
        break;
      }
      case "italic": {
        out += `*${serializeInlines(node.children, tableMode)}*`;
        break;
      }
      case "strike": {
        out += `~~${serializeInlines(node.children, tableMode)}~~`;
        break;
      }
      case "code": {
        const clean = stripZeroWidth(node.code);
        const fence = "`".repeat(longestBacktickRun(clean) + 1);
        const pad = clean.startsWith("`") || clean.endsWith("`") ? " " : "";
        out += `${fence}${pad}${clean}${pad}${fence}`;
        break;
      }
      case "link": {
        const label = serializeInlines(node.children, tableMode);
        const href = formatLinkTargetUrl(sanitizeMdUrl(stripZeroWidth(node.href)));
        const title =
          node.title !== undefined
            ? ` "${stripZeroWidth(node.title).replace(/"/g, '\\"')}"`
            : "";
        out += `[${label}](${href}${title})`;
        break;
      }
      case "image": {
        let alt = stripZeroWidth(node.alt).replace(/([[\]])/g, "\\$1");
        if (tableMode) {
          alt = alt.replace(/\|/g, "\\|");
        }
        const src = formatLinkTargetUrl(sanitizeMdUrl(stripZeroWidth(node.src)));
        const title =
          node.title !== undefined
            ? ` "${stripZeroWidth(node.title).replace(/"/g, '\\"')}"`
            : "";
        out += `![${alt}](${src}${title})`;
        break;
      }
      case "br": {
        out += tableMode ? " " : "\n";
        break;
      }
    }
  }

  return out;
}

function serializeAlign(align: MdAlign | undefined): string {
  switch (align) {
    case "left":
      return ":---";
    case "center":
      return ":---:";
    case "right":
      return "---:";
    default:
      return "---";
  }
}

export function serializeMarkdown(blocks: MdBlock[]): string {
  let end = blocks.length;
  while (end > 0) {
    const tail = blocks[end - 1]!;
    if (tail.type === "paragraph" && serializeInlines(tail.inlines) === "") {
      end--;
    } else {
      break;
    }
  }
  if (end === 0) return "";

  let out = "";
  const olCounters = new Map<number, number>();
  let prevBlock: MdBlock | null = null;

  for (let i = 0; i < end; i++) {
    const block = blocks[i]!;
    if (prevBlock !== null) {
      const sameFlow =
        (prevBlock.type === "list_item" &&
          block.type === "list_item" &&
          (prevBlock.listKind === block.listKind || block.level > 0)) ||
        (prevBlock.type === "quote" && block.type === "quote");
      out += sameFlow ? "\n" : "\n\n";
    }

    if (block.type !== "list_item") {
      olCounters.clear();
    }

    switch (block.type) {
      case "heading": {
        const text = serializeInlines(block.inlines);
        const hashes = "#".repeat(block.level);
        out += text === "" ? hashes : `${hashes} ${text}`;
        break;
      }
      case "paragraph": {
        out += serializeInlines(block.inlines);
        break;
      }
      case "quote": {
        const text = serializeInlines(block.inlines);
        out += text
          .split("\n")
          .map((line) => (line === "" ? ">" : `> ${line}`))
          .join("\n");
        break;
      }
      case "list_item": {
        const indent = "  ".repeat(block.level);
        const text = serializeInlines(block.inlines);
        if (block.listKind === "ol") {
          for (const lvl of Array.from(olCounters.keys())) {
            if (lvl > block.level) olCounters.delete(lvl);
          }
          const nextNum = (olCounters.get(block.level) ?? 0) + 1;
          olCounters.set(block.level, nextNum);
          out += `${indent}${nextNum}. ${text}`;
        } else {
          for (const lvl of Array.from(olCounters.keys())) {
            if (lvl >= block.level) olCounters.delete(lvl);
          }
          if (block.listKind === "task") {
            out += `${indent}- [${block.checked ? "x" : " "}] ${text}`;
          } else {
            out += `${indent}- ${text}`;
          }
        }
        break;
      }
      case "code": {
        const fence = "`".repeat(Math.max(3, longestBacktickRun(block.code) + 1));
        const lang = block.lang.trim();
        out +=
          block.code === ""
            ? `${fence}${lang}\n${fence}`
            : `${fence}${lang}\n${block.code}\n${fence}`;
        break;
      }
      case "hr": {
        out += "---";
        break;
      }
      case "table": {
        const colCount = block.headers.length;
        if (colCount === 0) break;
        const headerRow = `| ${block.headers.map((cell) => serializeInlines(cell, true)).join(" | ")} |`;
        const sepCells: string[] = [];
        for (let c = 0; c < colCount; c++) {
          sepCells.push(serializeAlign(block.aligns[c]));
        }
        const sepRow = `| ${sepCells.join(" | ")} |`;
        const bodyRows = block.rows.map((row) => {
          const cells: string[] = [];
          for (let c = 0; c < colCount; c++) {
            cells.push(serializeInlines(row[c] ?? [], true));
          }
          return `| ${cells.join(" | ")} |`;
        });
        out += [headerRow, sepRow, ...bodyRows].join("\n");
        break;
      }
    }

    prevBlock = block;
  }

  return out;
}

export function plainTextOfInlines(inlines: MdInline[]): string {
  let out = "";
  for (const node of inlines) {
    switch (node.type) {
      case "text":
        out += node.text;
        break;
      case "bold":
      case "italic":
      case "strike":
      case "link":
        out += plainTextOfInlines(node.children);
        break;
      case "code":
        out += node.code;
        break;
      case "image":
        out += node.alt;
        break;
      case "br":
        out += "\n";
        break;
    }
  }
  return out;
}

export function extractOutlineFromBlocks(blocks: MdBlock[]): OutlineItem[] {
  const outline: OutlineItem[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]!;
    if (block.type === "heading") {
      outline.push({
        index: i,
        level: block.level - 1,
        text: plainTextOfInlines(block.inlines),
      });
    }
  }
  return outline;
}

export function computeMdStats(
  md: string,
  sourceMode: boolean,
  viewMode?: MdViewMode
): MdStats {
  let chars = 0;
  let words = 0;
  let lines = 1;
  let inLatinWord = false;
  const n = md.length;

  for (let i = 0; i < n; i++) {
    const c = md.charCodeAt(i);
    if (c === 13 /* \r */) {
      lines++;
      if (i + 1 < n && md.charCodeAt(i + 1) === 10 /* \n */) {
        i++;
      }
      inLatinWord = false;
      continue;
    }
    if (c === 10 /* \n */) {
      lines++;
      inLatinWord = false;
      continue;
    }
    if (isAlnumOrUsCode(c)) {
      if (!inLatinWord) {
        words++;
        inLatinWord = true;
      }
      chars++;
      continue;
    }
    inLatinWord = false;
    if (!isWhitespaceCode(c)) {
      chars++;
      if (isCjkWordCode(c)) {
        words++;
      }
    }
  }

  const readMins = Math.max(1, Math.round(words / 300));
  return viewMode !== undefined
    ? { chars, words, lines, readMins, sourceMode, viewMode }
    : { chars, words, lines, readMins, sourceMode };
}

export interface MdBlockTextStats {
  chars: number;
  words: number;
  newlines: number;
}

export function computeBlockStats(md: string): MdBlockTextStats {
  let chars = 0;
  let words = 0;
  let newlines = 0;
  let inLatinWord = false;
  const n = md.length;

  for (let i = 0; i < n; i++) {
    const c = md.charCodeAt(i);
    if (c === 13 /* \r */) {
      newlines++;
      if (i + 1 < n && md.charCodeAt(i + 1) === 10 /* \n */) {
        i++;
      }
      inLatinWord = false;
      continue;
    }
    if (c === 10 /* \n */) {
      newlines++;
      inLatinWord = false;
      continue;
    }
    if (isAlnumOrUsCode(c)) {
      if (!inLatinWord) {
        words++;
        inLatinWord = true;
      }
      chars++;
      continue;
    }
    inLatinWord = false;
    if (!isWhitespaceCode(c)) {
      chars++;
      if (isCjkWordCode(c)) {
        words++;
      }
    }
  }

  return { chars, words, newlines };
}

export type RawMdBlockKind =
  | "heading"
  | "paragraph"
  | "quote"
  | "list_item"
  | "code"
  | "hr"
  | "table";

export interface RawMdBlock {
  index: number;
  type: RawMdBlockKind;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  listKind?: "ul" | "ol" | "task";
  listLevel?: number;
  olNum?: number;
}

interface LineSpan {
  start: number;
  end: number;
  nextStart: number;
}

function readLineSpanAt(md: string, pos: number, hasCr: boolean): LineSpan {
  const n = md.length;
  const nl = md.indexOf("\n", pos);
  if (!hasCr) {
    const end = nl === -1 ? n : nl;
    return { start: pos, end, nextStart: nl === -1 ? n + 1 : nl + 1 };
  }
  const searchLimit = nl === -1 ? n : nl;
  for (let k = pos; k < searchLimit; k++) {
    if (md.charCodeAt(k) === 13) {
      const nextStart = k + 1 < n && md.charCodeAt(k + 1) === 10 ? k + 2 : k + 1;
      return { start: pos, end: k, nextStart };
    }
  }
  const end = nl === -1 ? n : nl;
  return { start: pos, end, nextStart: nl === -1 ? n + 1 : nl + 1 };
}

function isBlankRange(md: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (!isWhitespaceCode(md.charCodeAt(i))) return false;
  }
  return true;
}

export function splitRawMarkdownBlocks(md: string): RawMdBlock[] {
  if (md.length === 0) return [];
  const hasCr = md.indexOf("\r") !== -1;
  const n = md.length;
  const blocks: RawMdBlock[] = [];
  const olCounters = [0, 0, 0, 0, 0];

  let pos = 0;
  let lineNum = 0;

  const peekNextLine = (cur: LineSpan): { span: LineSpan; text: string } | null => {
    if (cur.nextStart > n) return null;
    const span = readLineSpanAt(md, cur.nextStart, hasCr);
    return { span, text: md.slice(span.start, span.end) };
  };

  const isTableStartAt = (lineText: string, curSpan: LineSpan): boolean => {
    if (!lineText.includes("|")) return false;
    const next = peekNextLine(curSpan);
    if (!next || !next.text.includes("|")) return false;
    if (!isTableSepLine(next.text)) return false;
    const headerCells = splitTableRow(lineText);
    const sepCells = splitTableRow(next.text);
    return headerCells.length > 0 && headerCells.length === sepCells.length;
  };

  const isRawBlockStart = (lineText: string, curSpan: LineSpan): boolean => {
    if (isBlankRange(md, curSpan.start, curSpan.end)) return true;
    if (matchFenceOpen(lineText) !== null) return true;
    if (HEADING_RE.test(lineText)) return true;
    if (isHrLine(lineText)) return true;
    if (isTableStartAt(lineText, curSpan)) return true;
    if (QUOTE_RE.test(lineText)) return true;
    if (isListItemLine(lineText)) return true;
    return false;
  };

  while (pos <= n) {
    const span = readLineSpanAt(md, pos, hasCr);
    if (isBlankRange(md, span.start, span.end)) {
      if (span.nextStart > n) break;
      pos = span.nextStart;
      lineNum++;
      continue;
    }

    const line = md.slice(span.start, span.end);

    // 1. Fenced code block
    const fence = matchFenceOpen(line);
    if (fence) {
      olCounters.fill(0);
      const startOffset = span.start;
      const startLine = lineNum;
      let endOffset = span.end;
      let endLine = lineNum;
      let curPos = span.nextStart;
      let curLineNum = lineNum + 1;

      while (curPos <= n) {
        const curSpan = readLineSpanAt(md, curPos, hasCr);
        const curLine = md.slice(curSpan.start, curSpan.end);
        endOffset = curSpan.end;
        endLine = curLineNum;
        curPos = curSpan.nextStart;
        curLineNum++;
        const closeMatch = FENCE_CLOSE_RE.exec(curLine);
        if (closeMatch) {
          const closeFence = closeMatch[1] ?? "";
          if (closeFence.charAt(0) === fence.char && closeFence.length >= fence.len) {
            break;
          }
        }
      }

      blocks.push({
        index: blocks.length,
        type: "code",
        startOffset,
        endOffset,
        startLine,
        endLine,
      });
      pos = curPos;
      lineNum = curLineNum;
      continue;
    }

    // 2. ATX heading
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      olCounters.fill(0);
      const level = (headingMatch[1]?.length ?? 1) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({
        index: blocks.length,
        type: "heading",
        startOffset: span.start,
        endOffset: span.end,
        startLine: lineNum,
        endLine: lineNum,
        headingLevel: level,
      });
      if (span.nextStart > n) break;
      pos = span.nextStart;
      lineNum++;
      continue;
    }

    // 3. Horizontal rule
    if (isHrLine(line)) {
      olCounters.fill(0);
      blocks.push({
        index: blocks.length,
        type: "hr",
        startOffset: span.start,
        endOffset: span.end,
        startLine: lineNum,
        endLine: lineNum,
      });
      if (span.nextStart > n) break;
      pos = span.nextStart;
      lineNum++;
      continue;
    }

    // 4. GFM pipe table
    if (isTableStartAt(line, span)) {
      olCounters.fill(0);
      const sepSpan = readLineSpanAt(md, span.nextStart, hasCr);
      const startOffset = span.start;
      const startLine = lineNum;
      let endOffset = sepSpan.end;
      let endLine = lineNum + 1;
      let curPos = sepSpan.nextStart;
      let curLineNum = lineNum + 2;

      while (curPos <= n) {
        const rowSpan = readLineSpanAt(md, curPos, hasCr);
        if (isBlankRange(md, rowSpan.start, rowSpan.end)) break;
        const rowLine = md.slice(rowSpan.start, rowSpan.end);
        if (
          !rowLine.includes("|") ||
          matchFenceOpen(rowLine) !== null ||
          HEADING_RE.test(rowLine) ||
          isHrLine(rowLine) ||
          QUOTE_RE.test(rowLine) ||
          isListItemLine(rowLine)
        ) {
          break;
        }
        endOffset = rowSpan.end;
        endLine = curLineNum;
        curPos = rowSpan.nextStart;
        curLineNum++;
      }

      blocks.push({
        index: blocks.length,
        type: "table",
        startOffset,
        endOffset,
        startLine,
        endLine,
      });
      pos = curPos;
      lineNum = curLineNum;
      continue;
    }

    // 5. Blockquote
    if (QUOTE_RE.test(line)) {
      olCounters.fill(0);
      const startOffset = span.start;
      const startLine = lineNum;
      let endOffset = span.end;
      let endLine = lineNum;
      let curPos = span.nextStart;
      let curLineNum = lineNum + 1;

      while (curPos <= n) {
        const nextSpan = readLineSpanAt(md, curPos, hasCr);
        const nextLine = md.slice(nextSpan.start, nextSpan.end);
        if (!QUOTE_RE.test(nextLine)) break;
        endOffset = nextSpan.end;
        endLine = curLineNum;
        curPos = nextSpan.nextStart;
        curLineNum++;
      }

      blocks.push({
        index: blocks.length,
        type: "quote",
        startOffset,
        endOffset,
        startLine,
        endLine,
      });
      pos = curPos;
      lineNum = curLineNum;
      continue;
    }

    // 6. List items (task before bullet)
    const taskMatch = TASK_LIST_RE.exec(line);
    if (taskMatch) {
      const level = computeIndentLevel(taskMatch[1] ?? "");
      for (let l = level; l <= 4; l++) olCounters[l] = 0;
      blocks.push({
        index: blocks.length,
        type: "list_item",
        startOffset: span.start,
        endOffset: span.end,
        startLine: lineNum,
        endLine: lineNum,
        listKind: "task",
        listLevel: level,
      });
      if (span.nextStart > n) break;
      pos = span.nextStart;
      lineNum++;
      continue;
    }

    const ulMatch = UL_LIST_RE.exec(line);
    if (ulMatch) {
      const level = computeIndentLevel(ulMatch[1] ?? "");
      for (let l = level; l <= 4; l++) olCounters[l] = 0;
      blocks.push({
        index: blocks.length,
        type: "list_item",
        startOffset: span.start,
        endOffset: span.end,
        startLine: lineNum,
        endLine: lineNum,
        listKind: "ul",
        listLevel: level,
      });
      if (span.nextStart > n) break;
      pos = span.nextStart;
      lineNum++;
      continue;
    }

    const olMatch = OL_LIST_RE.exec(line);
    if (olMatch) {
      const level = computeIndentLevel(olMatch[1] ?? "");
      for (let l = level + 1; l <= 4; l++) olCounters[l] = 0;
      const nextNum = (olCounters[level] ?? 0) + 1;
      olCounters[level] = nextNum;
      blocks.push({
        index: blocks.length,
        type: "list_item",
        startOffset: span.start,
        endOffset: span.end,
        startLine: lineNum,
        endLine: lineNum,
        listKind: "ol",
        listLevel: level,
        olNum: nextNum,
      });
      if (span.nextStart > n) break;
      pos = span.nextStart;
      lineNum++;
      continue;
    }

    // 7. Paragraph
    olCounters.fill(0);
    const startOffset = span.start;
    const startLine = lineNum;
    let endOffset = span.end;
    let endLine = lineNum;
    let curPos = span.nextStart;
    let curLineNum = lineNum + 1;

    while (curPos <= n) {
      const nextSpan = readLineSpanAt(md, curPos, hasCr);
      if (isBlankRange(md, nextSpan.start, nextSpan.end)) break;
      const nextLine = md.slice(nextSpan.start, nextSpan.end);
      if (isRawBlockStart(nextLine, nextSpan)) break;
      endOffset = nextSpan.end;
      endLine = curLineNum;
      curPos = nextSpan.nextStart;
      curLineNum++;
    }

    blocks.push({
      index: blocks.length,
      type: "paragraph",
      startOffset,
      endOffset,
      startLine,
      endLine,
    });
    pos = curPos;
    lineNum = curLineNum;
  }

  return blocks;
}

export function parseSingleRawBlock(md: string, raw: RawMdBlock): MdBlock {
  const slice = md.slice(raw.startOffset, raw.endOffset);
  const blocks = parseMarkdown(slice);
  return blocks[0] ?? { type: "paragraph", inlines: [] };
}

export function extractOutlineFromRawBlocks(
  md: string,
  rawBlocks: readonly RawMdBlock[]
): OutlineItem[] {
  const outline: OutlineItem[] = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const b = rawBlocks[i]!;
    if (b.type !== "heading") continue;
    const line = md.slice(b.startOffset, b.endOffset);
    const hm = HEADING_RE.exec(line);
    if (!hm) continue;
    const content = stripTrailingHeadingHashes(hm[2] ?? "");
    const text = plainTextOfInlines(parseInlines(content));
    outline.push({
      index: b.index,
      level: ((b.headingLevel ?? hm[1]?.length ?? 1) - 1),
      text,
    });
  }
  return outline;
}

export function extractOutlineFast(md: string): OutlineItem[] {
  return extractOutlineFromRawBlocks(md, splitRawMarkdownBlocks(md));
}

export function findRawBlockAtOffset(rawBlocks: readonly RawMdBlock[], offset: number): number {
  const n = rawBlocks.length;
  if (n === 0) return -1;
  let lo = 0;
  let hi = n - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = rawBlocks[mid]!;
    if (offset < b.startOffset) {
      hi = mid - 1;
    } else if (offset > b.endOffset) {
      best = mid;
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return best;
}

export function findRawBlockAtLine(rawBlocks: readonly RawMdBlock[], line0: number): number {
  const n = rawBlocks.length;
  if (n === 0) return -1;
  let lo = 0;
  let hi = n - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = rawBlocks[mid]!;
    if (line0 < b.startLine) {
      hi = mid - 1;
    } else if (line0 > b.endLine) {
      best = mid;
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return best;
}
