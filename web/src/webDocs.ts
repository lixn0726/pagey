import type { WebDocItem, WebGroupColor, WebProvider } from "./api";

export interface WebProviderMeta {
  label: string;
  shortLabel: string;
  badgeClass: string;
}

export const WEB_PROVIDERS: Record<WebProvider, WebProviderMeta> = {
  kdocs: { label: "金山文档", shortLabel: "金山", badgeClass: "wp-kdocs" },
  feishu: { label: "飞书文档", shortLabel: "飞书", badgeClass: "wp-feishu" },
  dingtalk: { label: "钉钉文档", shortLabel: "钉钉", badgeClass: "wp-dingtalk" },
  tencent: { label: "腾讯文档", shortLabel: "腾讯", badgeClass: "wp-tencent" },
  notion: { label: "Notion", shortLabel: "Notion", badgeClass: "wp-notion" },
  yuque: { label: "语雀", shortLabel: "语雀", badgeClass: "wp-yuque" },
  google: { label: "Google Docs", shortLabel: "Google", badgeClass: "wp-google" },
  web: { label: "网页文档", shortLabel: "网页", badgeClass: "wp-web" },
};

export interface WebGroupColorMeta {
  id: WebGroupColor;
  label: string;
  hex: string;
}

export const WEB_GROUP_COLORS: WebGroupColorMeta[] = [
  { id: "", label: "默认", hex: "#8e8e93" },
  { id: "blue", label: "蓝色", hex: "#3b82f6" },
  { id: "green", label: "绿色", hex: "#22c55e" },
  { id: "amber", label: "琥珀", hex: "#f59e0b" },
  { id: "purple", label: "紫色", hex: "#a855f7" },
  { id: "rose", label: "玫瑰", hex: "#f43f5e" },
  { id: "slate", label: "灰蓝", hex: "#64748b" },
];

const TRACKING_QUERY_PARAMS = new Set([
  "from",
  "fromscene",
  "share_source",
  "share_token",
  "source",
  "spm",
  "spm_id_from",
  "timestamp",
  "nonce",
  "_t",
  "ref",
  "cb",
  "login_redirect",
  "code",
  "state",
  "fbclid",
  "gclid",
]);

const REJECTED_SCHEMES_RE =
  /^(?:javascript|data|file|about|mailto|tel|sms|blob|vbscript|chrome|webkit):/i;

const LOCAL_HOST_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;

function isValidHostname(hostname: string, hadExplicitScheme: boolean): boolean {
  if (!hostname) return false;
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower === "[::1]" || lower === "::1") return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(lower)) return true;
  if (lower.includes(".")) {
    const parts = lower.split(".");
    return parts.every((p) => p.length > 0);
  }
  return hadExplicitScheme && /^[a-z0-9-]+$/.test(lower);
}

export function normalizeInputWebUrl(
  raw: string
): { url: string; canonicalUrl: string } | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (REJECTED_SCHEMES_RE.test(trimmed)) return null;

  const hasHttpScheme = /^https?:\/\//i.test(trimmed);
  if (!hasHttpScheme && /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    return null;
  }

  const candidate = hasHttpScheme
    ? trimmed
    : LOCAL_HOST_RE.test(trimmed)
      ? `http://${trimmed}`
      : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!isValidHostname(parsed.hostname, hasHttpScheme)) return null;

  const url = parsed.toString();

  const canon = new URL(url);
  if (!canon.hash.startsWith("#/")) {
    canon.hash = "";
  }
  for (const key of Array.from(canon.searchParams.keys())) {
    const lk = key.toLowerCase();
    if (lk.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lk)) {
      canon.searchParams.delete(key);
    }
  }
  canon.searchParams.sort();
  if (canon.pathname.length > 1) {
    canon.pathname = canon.pathname.replace(/\/+$/, "") || "/";
  }

  return {
    url,
    canonicalUrl: canon.toString(),
  };
}

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function detectWebProvider(rawUrl: string): WebProvider {
  const norm = normalizeInputWebUrl(rawUrl);
  if (!norm) return "web";
  let host: string;
  try {
    host = new URL(norm.url).hostname.toLowerCase();
  } catch {
    return "web";
  }

  if (
    hostMatches(host, "kdocs.cn") ||
    hostMatches(host, "wps.cn") ||
    hostMatches(host, "wps.com")
  ) {
    return "kdocs";
  }
  if (
    hostMatches(host, "feishu.cn") ||
    hostMatches(host, "feishu.net") ||
    hostMatches(host, "larksuite.com") ||
    hostMatches(host, "larkoffice.com")
  ) {
    return "feishu";
  }
  if (hostMatches(host, "dingtalk.com")) return "dingtalk";
  if (hostMatches(host, "docs.qq.com") || host === "doc.weixin.qq.com") return "tencent";
  if (hostMatches(host, "notion.so") || hostMatches(host, "notion.site")) return "notion";
  if (hostMatches(host, "yuque.com")) return "yuque";
  if (
    host === "docs.google.com" ||
    host === "drive.google.com" ||
    host === "sheets.google.com" ||
    host === "slides.google.com"
  ) {
    return "google";
  }
  return "web";
}

const TRANSIENT_HOST_PREFIXES = [
  "account.",
  "accounts.",
  "login.",
  "passport.",
  "sso.",
  "auth.",
  "oauth.",
];

const TRANSIENT_AUTH_HOSTS = new Set([
  "open.weixin.qq.com",
  "graph.qq.com",
  "ptlogin2.qq.com",
  "xui.ptlogin2.qq.com",
  "ssl.ptlogin2.qq.com",
]);

export function isTransientWebUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  if (REJECTED_SCHEMES_RE.test(trimmed)) return true;

  const norm = normalizeInputWebUrl(trimmed);
  if (!norm) return true;

  let parsed: URL;
  try {
    parsed = new URL(norm.url);
  } catch {
    return true;
  }

  const host = parsed.hostname.toLowerCase();
  if (TRANSIENT_AUTH_HOSTS.has(host)) return true;
  if (TRANSIENT_HOST_PREFIXES.some((p) => host.startsWith(p))) return true;

  const path = parsed.pathname.toLowerCase();
  if (
    path.includes("/passport/") ||
    path.includes("/singlesign") ||
    path.includes("/singlesso") ||
    path.includes("/oauth/authorize")
  ) {
    return true;
  }
  if (
    (path.includes("/oauth") || path.includes("/sso") || path === "/login" || path.endsWith("/login")) &&
    (parsed.searchParams.has("redirect_uri") ||
      parsed.searchParams.has("return_to") ||
      parsed.searchParams.has("next") ||
      parsed.searchParams.has("goto"))
  ) {
    return true;
  }

  return false;
}

const PLACEHOLDER_TITLES = new Set([
  "untitled",
  "无标题",
  "加载中",
  "正在加载",
  "loading",
  "登录",
  "安全验证",
  "跳转中",
  "sign in",
  "new tab",
  "新标签页",
  "about:blank",
]);

export function isPlaceholderWebTitle(title: string, url?: string): boolean {
  const t = title.trim();
  if (!t) return true;
  const lower = t.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://")) return true;
  const base = lower.replace(/[.…]+$/, "").trim();
  if (!base || PLACEHOLDER_TITLES.has(base)) return true;
  if (url) {
    const trimmedUrl = url.trim().toLowerCase();
    const noScheme = trimmedUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    const tNorm = lower.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    if (lower === trimmedUrl || tNorm === noScheme) return true;
    const host = formatWebUrlHost(url).toLowerCase();
    if (host && lower === host) return true;
  }
  return false;
}

export function formatWebUrlHost(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const norm = normalizeInputWebUrl(trimmed);
    const parsed = new URL(norm?.url ?? trimmed);
    return parsed.hostname.replace(/^www\./i, "");
  } catch {
    return trimmed;
  }
}

export function displayWebDocTitle(
  item: Pick<WebDocItem, "title" | "alias" | "url">
): string {
  const alias = item.alias?.trim();
  if (alias) return alias;
  const title = item.title?.trim();
  if (title && !isPlaceholderWebTitle(title, item.url)) return title;
  return formatWebUrlHost(item.url) || item.url;
}

export function parseTagsInput(raw: string): string[] {
  const tokens = raw.split(/[,\uFF0C\s]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of tokens) {
    const cleaned = token.replace(/^#+/, "").trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export function collectWebDocTags(
  items: readonly WebDocItem[]
): Array<{ tag: string; count: number }> {
  const map = new Map<string, { tag: string; count: number }>();
  for (const item of items) {
    const itemSeen = new Set<string>();
    for (const rawTag of item.tags) {
      const cleaned = rawTag.replace(/^#+/, "").trim();
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (itemSeen.has(key)) continue;
      itemSeen.add(key);
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, { tag: cleaned, count: 1 });
      }
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag)
  );
}

export function filterWebDocs(
  items: readonly WebDocItem[],
  opts: {
    query?: string;
    groupId?: string;
    provider?: WebProvider | "all";
    tag?: string;
  }
): WebDocItem[] {
  const q = (opts.query ?? "").trim().toLowerCase();
  const groupId = opts.groupId ?? "";
  const provider = opts.provider ?? "all";
  const tagLower = (opts.tag ?? "").trim().replace(/^#+/, "").toLowerCase();

  const filtered = items.filter((item) => {
    if (groupId === "__ungrouped__") {
      if (item.groupId) return false;
    } else if (groupId && groupId !== "__all__") {
      if (item.groupId !== groupId) return false;
    }

    if (provider !== "all" && item.provider !== provider) {
      return false;
    }

    if (tagLower) {
      const hasTag = item.tags.some(
        (t) => t.replace(/^#+/, "").trim().toLowerCase() === tagLower
      );
      if (!hasTag) return false;
    }

    if (q) {
      const haystack = [
        item.alias ?? "",
        item.title,
        item.url,
        item.canonicalUrl,
        item.note ?? "",
        ...item.tags,
      ]
        .join("\n")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  return filtered.sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    return (b.lastVisitedAt ?? 0) - (a.lastVisitedAt ?? 0);
  });
}
