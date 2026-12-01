import type {
  Block,
  ExcerptMenuSpec,
  NativeExcerptTarget,
  Prefs,
  RecentItem,
} from "./api";
import { formatDir } from "./recent";
import type { DocTab } from "./store";
import { formatWebUrlHost } from "./webDocs";

export type WritableExcerptKind = "md" | "docx" | "txt";

export type ExcerptSource =
  | { kind: "web"; url: string; title: string; tabId?: string }
  | {
      kind: "doc";
      name: string;
      path: string;
      docKind: string;
      lang?: string;
      tabId?: string;
    };

export interface ExcerptPayload {
  text: string;
  html?: string;
  source: ExcerptSource;
}

export interface ExcerptTarget {
  id: string;
  kind: "tab" | "default-book" | "recent";
  docKind: WritableExcerptKind;
  label: string;
  subtitle?: string;
  badge?: string;
  tabId?: string;
  path?: string;
  isOppositeSplit?: boolean;
  isDefaultBook?: boolean;
  createIfMissing?: boolean;
}

const CODE_EXCERPT_LANGS = new Set([
  "json",
  "jsonl",
  "yaml",
  "xml",
  "sql",
  "go",
  "java",
  "rust",
  "typescript",
  "tsx",
  "javascript",
  "jsx",
]);

const SKIP_TAGS = new Set(["script", "style", "noscript"]);
const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const UNSAFE_HREF_RE = /^(?:javascript|vbscript|data):/i;

function extractExt(nameOrPath: string): string {
  const base = baseName(nameOrPath).toLowerCase();
  const idx = base.lastIndexOf(".");
  return idx >= 0 ? base.slice(idx + 1) : "";
}

function baseName(p: string): string {
  const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return idx >= 0 ? p.slice(idx + 1) : p;
}

export function isWritableExcerptDoc(
  kind: string,
  nameOrPath: string,
  lang?: string
): WritableExcerptKind | null {
  const k = kind.trim().toLowerCase();
  const ext = extractExt(nameOrPath);

  if (k === "md") return "md";
  if (k === "docx") return "docx";
  if (k === "text") {
    if ((lang ?? "").trim().toLowerCase() === "txt" || ext === "txt") {
      return "txt";
    }
    return null;
  }
  if (k === "") {
    if (ext === "md" || ext === "markdown") return "md";
    if (ext === "docx") return "docx";
    if (ext === "txt") return "txt";
    return null;
  }
  return null;
}

function escapeLinkLabel(text: string): string {
  return text.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

function resolveSafeHref(rawHref: string, baseUrl?: string): string {
  const trimmed = rawHref.trim();
  if (!trimmed || UNSAFE_HREF_RE.test(trimmed)) return "";
  if (baseUrl) {
    try {
      const resolved = new URL(trimmed, baseUrl).toString();
      if (UNSAFE_HREF_RE.test(resolved)) return "";
      return resolved;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function wrapInline(text: string, marker: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const lead = /^\s/.test(text) ? " " : "";
  const trail = /\s$/.test(text) ? " " : "";
  return `${lead}${marker}${trimmed}${marker}${trail}`;
}

function inlineCodeSpan(raw: string): string {
  const text = raw.replace(/\r\n?/g, "\n").replace(/\n+/g, " ");
  if (!text) return "";
  let maxRun = 0;
  for (const m of text.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  const fence = "`".repeat(maxRun + 1);
  const needsPad = text.startsWith("`") || text.endsWith("`");
  return needsPad ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function backtickFenceFor(body: string): string {
  let maxRun = 0;
  for (const m of body.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

function findDirectCodeChild(el: Element): Element | null {
  const children = el.childNodes;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (
      child &&
      child.nodeType === 1 &&
      (child as Element).tagName.toLowerCase() === "code"
    ) {
      return child as Element;
    }
  }
  return typeof el.querySelector === "function" ? el.querySelector("code") : null;
}

function extractCodeLang(el: Element | null): string {
  if (!el) return "";
  const cls =
    (el as { className?: string }).className ??
    (typeof el.getAttribute === "function" ? el.getAttribute("class") : "") ??
    "";
  const m = /(?:^|\s)(?:language|lang)-([a-zA-Z0-9_+-]+)/i.exec(cls);
  return m?.[1]?.toLowerCase() ?? "";
}

function convertListElement(
  listEl: Element,
  ordered: boolean,
  depth: number,
  baseUrl?: string
): string {
  const lines: string[] = [];
  const indent = "  ".repeat(depth);
  let index = 1;

  const children = listEl.childNodes;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child || child.nodeType !== 1) continue;
    const el = child as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "ul" || tag === "ol") {
      const nested = convertListElement(el, tag === "ol", depth + 1, baseUrl);
      if (nested) lines.push(nested);
      continue;
    }
    if (tag !== "li") continue;

    const marker = ordered ? `${index++}. ` : "- ";
    const inlineParts: string[] = [];
    const nestedLists: string[] = [];

    const liChildren = el.childNodes;
    for (let j = 0; j < liChildren.length; j++) {
      const sub = liChildren[j];
      if (!sub) continue;
      if (sub.nodeType === 1) {
        const subEl = sub as Element;
        const subTag = subEl.tagName.toLowerCase();
        if (subTag === "ul" || subTag === "ol") {
          const nested = convertListElement(subEl, subTag === "ol", depth + 1, baseUrl);
          if (nested) nestedLists.push(nested);
          continue;
        }
      }
      inlineParts.push(convertNode(sub, { inPre: false, listDepth: depth + 1, baseUrl }));
    }

    const itemText = inlineParts
      .join("")
      .replace(/\n{2,}/g, "\n")
      .trim()
      .replace(/\n/g, `\n${indent}  `);
    lines.push(`${indent}${marker}${itemText}`);
    for (const nested of nestedLists) {
      lines.push(nested);
    }
  }

  const body = lines.join("\n");
  return depth === 0 && body ? `\n\n${body}\n\n` : body;
}

function convertChildren(
  node: Node,
  ctx: { inPre: boolean; listDepth: number; baseUrl?: string }
): string {
  let out = "";
  const children = node.childNodes;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child) out += convertNode(child, ctx);
  }
  return out;
}

function convertNode(
  node: Node,
  ctx: { inPre: boolean; listDepth: number; baseUrl?: string }
): string {
  if (node.nodeType === 3) {
    const val = node.nodeValue ?? "";
    if (ctx.inPre) return val.replace(/\r\n?/g, "\n");
    return val.replace(/[ \t\r\n]+/g, " ");
  }
  if (node.nodeType === 11) {
    return convertChildren(node, ctx);
  }
  if (node.nodeType !== 1) return "";

  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (SKIP_TAGS.has(tag)) return "";

  if (tag === "br") return "\n";
  if (tag === "hr") return "\n\n---\n\n";

  if (HEADING_TAGS.has(tag)) {
    const level = Number(tag[1]);
    const inner = convertChildren(el, ctx).trim();
    return inner ? `\n\n${"#".repeat(level)} ${inner}\n\n` : "";
  }

  if (tag === "p") {
    const inner = convertChildren(el, ctx).trim();
    return inner ? `\n\n${inner}\n\n` : "";
  }

  if (tag === "div" || tag === "section" || tag === "article") {
    const inner = convertChildren(el, ctx).trim();
    return inner ? `\n${inner}\n` : "";
  }

  if (tag === "strong" || tag === "b") {
    return wrapInline(convertChildren(el, ctx), "**");
  }

  if (tag === "em" || tag === "i") {
    return wrapInline(convertChildren(el, ctx), "*");
  }

  if (tag === "del" || tag === "s" || tag === "strike") {
    return wrapInline(convertChildren(el, ctx), "~~");
  }

  if (tag === "code") {
    const raw = el.textContent ?? "";
    if (ctx.inPre) return raw.replace(/\r\n?/g, "\n");
    return inlineCodeSpan(raw);
  }

  if (tag === "pre") {
    const codeEl = findDirectCodeChild(el);
    const lang = extractCodeLang(codeEl);
    const raw = ((codeEl ?? el).textContent ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/\n+$/, "");
    if (!raw.trim()) return "";
    const fence = backtickFenceFor(raw);
    return `\n\n${fence}${lang}\n${raw}\n${fence}\n\n`;
  }

  if (tag === "a") {
    const inner = convertChildren(el, ctx).trim();
    const rawHref =
      typeof el.getAttribute === "function" ? (el.getAttribute("href") ?? "") : "";
    const href = resolveSafeHref(rawHref, ctx.baseUrl);
    if (!href) return inner;
    const label = escapeLinkLabel(inner || href);
    return `[${label}](${href})`;
  }

  if (tag === "ul" || tag === "ol") {
    return convertListElement(el, tag === "ol", ctx.listDepth, ctx.baseUrl);
  }

  if (tag === "blockquote") {
    const inner = convertChildren(el, ctx).trim().replace(/\n{3,}/g, "\n\n");
    if (!inner) return "";
    const quoted = inner
      .split("\n")
      .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
      .join("\n");
    return `\n\n${quoted}\n\n`;
  }

  return convertChildren(el, ctx);
}

function normalizeMarkdownOutput(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/\u200B/g, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, num: string) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    );
}

function htmlFallbackToText(html: string): string {
  const stripped = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|h[1-6]|li|blockquote|pre|tr)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");
  return normalizeMarkdownOutput(decodeHtmlEntities(stripped));
}

export function htmlFragmentToMarkdown(html: string, baseUrl?: string): string {
  if (!html || !html.trim()) return "";
  if (typeof DOMParser === "undefined") {
    return htmlFallbackToText(html);
  }
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    if (!doc?.body) return htmlFallbackToText(html);
    const md = convertChildren(doc.body, { inPre: false, listDepth: 0, baseUrl });
    return normalizeMarkdownOutput(md);
  } catch {
    return htmlFallbackToText(html);
  }
}

export function formatExcerptDate(d?: Date): string {
  const dt = d ?? new Date();
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const day = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function cleanRawText(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n").replace(/\u200B/g, "");
  const lines = normalized.split("\n");
  while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
  return lines.join("\n");
}

function formatSourceAttribution(
  source: ExcerptSource,
  mode: "md" | "plain"
): string {
  if (source.kind === "web") {
    const title = source.title.trim();
    const url = source.url.trim();
    const display = title || formatWebUrlHost(url) || url || "网页";
    if (mode === "md") {
      return url ? `[${escapeLinkLabel(display)}](${url})` : escapeLinkLabel(display);
    }
    return title && url ? `${title} (${url})` : display;
  }
  const name = source.name.trim() || baseName(source.path) || "未命名文档";
  return `《${name}》`;
}

export function formatExcerptForTarget(
  payload: ExcerptPayload,
  targetKind: WritableExcerptKind,
  opts: { plainText: boolean; date?: Date }
): { markdown?: string; text?: string; blocks?: Block[] } {
  const bodyText = cleanRawText(payload.text);
  const date = formatExcerptDate(opts.date);
  const plainAttribution = formatSourceAttribution(payload.source, "plain");

  if (targetKind === "md") {
    if (opts.plainText) {
      return { markdown: bodyText };
    }
    if (payload.source.kind === "doc") {
      const lang = (payload.source.lang ?? "").trim().toLowerCase();
      if (CODE_EXCERPT_LANGS.has(lang)) {
        const fence = backtickFenceFor(bodyText);
        const name = payload.source.name.trim() || baseName(payload.source.path) || "未命名文档";
        return {
          markdown: `${fence}${lang}\n${bodyText}\n${fence}\n> —— 《${name}》 · ${date}`,
        };
      }
    }
    const baseUrl = payload.source.kind === "web" ? payload.source.url : undefined;
    const htmlMd = payload.html ? htmlFragmentToMarkdown(payload.html, baseUrl) : "";
    const content = htmlMd || bodyText;
    const quoted = content
      .split("\n")
      .map((line) => (line === "" ? ">" : `> ${line}`))
      .join("\n");
    const mdAttribution = formatSourceAttribution(payload.source, "md");
    return {
      markdown: `${quoted}\n>\n> —— ${mdAttribution} · ${date}`,
    };
  }

  if (targetKind === "txt") {
    if (opts.plainText) {
      return { text: bodyText };
    }
    return {
      text: `${bodyText}\n—— 来源：${plainAttribution} · ${date}`,
    };
  }

  const lines = bodyText
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  const style = opts.plainText ? "Normal" : "Quote";
  const blocks: Block[] = (lines.length > 0 ? lines : [""]).map((line) => ({
    orig: -1,
    type: "p",
    style,
    text: line,
    segs: [{ t: line }],
  }));
  if (!opts.plainText) {
    const attrText = `—— ${plainAttribution} · ${date}`;
    blocks.push({
      orig: -1,
      type: "p",
      style: "Quote",
      text: attrText,
      segs: [{ t: attrText, i: true, c: "#6b7280" }],
    });
  }
  return { blocks };
}

export function effectiveExcerptBookPath(
  prefs: Pick<Prefs, "excerptBookPath" | "defaultExcerptBookPath">
): string {
  return prefs.excerptBookPath?.trim() || prefs.defaultExcerptBookPath?.trim() || "";
}

function makeTabTarget(
  tab: DocTab,
  docKind: WritableExcerptKind,
  badge: string,
  opts: { isOppositeSplit?: boolean; isDefaultBook?: boolean } = {}
): ExcerptTarget {
  const path = tab.doc?.path ?? "";
  const label = tab.doc?.name || (path ? baseName(path) : "") || "未命名";
  return {
    id: `tab:${tab.id}`,
    kind: "tab",
    docKind,
    label,
    subtitle: path ? formatDir(path) : "未保存标签页",
    badge,
    tabId: tab.id,
    path: path || undefined,
    ...opts,
  };
}

export function buildExcerptTargets(args: {
  tabs: DocTab[];
  panes: [string | null, string | null];
  activePane: 0 | 1;
  recent: RecentItem[];
  prefs: Pick<Prefs, "excerptBookPath" | "defaultExcerptBookPath">;
  sourceTabId?: string;
  sourcePath?: string;
}): ExcerptTarget[] {
  const targets: ExcerptTarget[] = [];
  const bookPath = effectiveExcerptBookPath(args.prefs);
  const isSplit = args.panes[0] !== null && args.panes[1] !== null;
  const oppositeTabId = isSplit ? args.panes[args.activePane === 0 ? 1 : 0] : null;
  const seenOpenPaths = new Set<string>();
  const addedTabIds = new Set<string>();

  const isSourceTab = (tab: DocTab): boolean =>
    tab.id === args.sourceTabId ||
    Boolean(args.sourcePath && tab.doc?.path === args.sourcePath);

  if (oppositeTabId) {
    const oppTab = args.tabs.find((t) => t.id === oppositeTabId);
    if (oppTab?.doc && !isSourceTab(oppTab)) {
      const docKind = isWritableExcerptDoc(
        oppTab.doc.kind,
        oppTab.doc.path || oppTab.doc.name,
        oppTab.doc.lang
      );
      if (docKind) {
        const oppBadge = args.activePane === 0 ? "右侧" : "左侧";
        targets.push(
          makeTabTarget(oppTab, docKind, oppBadge, {
            isOppositeSplit: true,
            isDefaultBook: Boolean(bookPath && oppTab.doc.path === bookPath),
          })
        );
        addedTabIds.add(oppTab.id);
        if (oppTab.doc.path) seenOpenPaths.add(oppTab.doc.path);
      }
    }
  }

  for (const tab of args.tabs) {
    if (addedTabIds.has(tab.id) || !tab.doc || isSourceTab(tab)) continue;
    const docKind = isWritableExcerptDoc(
      tab.doc.kind,
      tab.doc.path || tab.doc.name,
      tab.doc.lang
    );
    if (!docKind) continue;
    const isBook = Boolean(bookPath && tab.doc.path === bookPath);
    targets.push(
      makeTabTarget(tab, docKind, isBook ? "默认摘抄本" : "已打开", {
        isDefaultBook: isBook,
      })
    );
    addedTabIds.add(tab.id);
    if (tab.doc.path) seenOpenPaths.add(tab.doc.path);
  }

  if (bookPath && !seenOpenPaths.has(bookPath) && bookPath !== args.sourcePath) {
    const docKind = isWritableExcerptDoc("", bookPath) ?? "md";
    targets.push({
      id: `default-book:${bookPath}`,
      kind: "default-book",
      docKind,
      label: baseName(bookPath) || "摘抄本.md",
      subtitle: formatDir(bookPath),
      badge: "默认摘抄本",
      path: bookPath,
      isDefaultBook: true,
      createIfMissing: true,
    });
  }

  for (const item of args.recent) {
    if (
      !item.path ||
      seenOpenPaths.has(item.path) ||
      item.path === bookPath ||
      item.path === args.sourcePath
    ) {
      continue;
    }
    const docKind = isWritableExcerptDoc(item.kind, item.path || item.name);
    if (!docKind) continue;
    targets.push({
      id: `recent:${item.path}`,
      kind: "recent",
      docKind,
      label: item.name || baseName(item.path),
      subtitle: formatDir(item.path),
      path: item.path,
    });
  }

  return targets;
}

export function buildNativeExcerptMenuSpec(
  targets: ExcerptTarget[],
  plainText: boolean
): ExcerptMenuSpec {
  const items: NativeExcerptTarget[] = [];
  let recentCount = 0;

  for (const t of targets) {
    if (t.kind === "tab") {
      items.push({
        action: "tab",
        tabId: t.tabId,
        path: t.path,
        label: t.label,
        badge: t.badge,
        docKind: t.docKind,
        section: "open",
      });
    } else if (t.kind === "default-book") {
      items.push({
        action: "default-book",
        path: t.path,
        label: t.label,
        badge: t.badge,
        docKind: t.docKind,
        section: "book",
      });
    } else if (t.kind === "recent" && recentCount < 6) {
      recentCount++;
      items.push({
        action: "recent",
        path: t.path,
        label: t.label,
        badge: t.badge,
        docKind: t.docKind,
        section: "recent",
      });
    }
  }

  items.push({
    action: "new-md",
    label: "新建 Markdown 并写入",
    docKind: "md",
    section: "create",
  });
  items.push({
    action: "picker",
    label: "更多目标…",
    section: "create",
  });

  return { plainText, items };
}

export function joinTextWithBlankLine(existing: string, snippet: string): string {
  if (!existing.trim()) return snippet;
  return `${existing.replace(/[ \t\r\n]+$/, "")}\n\n${snippet}`;
}
