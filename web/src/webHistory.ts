import type { WebHistoryEntry } from "./api";
import { WEB_PROVIDERS } from "./webDocs";

export interface WebHistoryDayGroup {
  day: string;
  label: string;
  entries: WebHistoryEntry[];
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const DAY_MS = 86_400_000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseLocalCalendarDay(
  day: string
): { year: number; month: number; date: number; localDate: Date } | null {
  const m = DAY_RE.exec(day.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const date = Number(m[3]);
  const localDate = new Date(year, month - 1, date);
  if (
    localDate.getFullYear() !== year ||
    localDate.getMonth() !== month - 1 ||
    localDate.getDate() !== date
  ) {
    return null;
  }
  return { year, month, date, localDate };
}

export function formatHistoryDayLabel(day: string, now: Date = new Date()): string {
  const parsed = parseLocalCalendarDay(day);
  if (!parsed) return day;

  const { year, month, date, localDate } = parsed;
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const targetUtc = Date.UTC(year, month - 1, date);
  const diffDays = Math.round((todayUtc - targetUtc) / DAY_MS);

  const md = `${month}月${date}日`;
  if (diffDays === 0) return `今天 · ${md}`;
  if (diffDays === 1) return `昨天 · ${md}`;
  if (diffDays === 2) return `前天 · ${md}`;

  const weekday = WEEKDAYS[localDate.getDay()] ?? "";
  if (year !== now.getFullYear()) {
    return `${year}年${md} · ${weekday}`;
  }
  return `${md} · ${weekday}`;
}

export function formatHistoryClockTime(tsMs: number): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return "";
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function filterWebHistory(
  entries: readonly WebHistoryEntry[],
  query: string
): WebHistoryEntry[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...entries];

  return entries.filter((entry) => {
    const prov = WEB_PROVIDERS[entry.provider];
    const haystack = [
      entry.title,
      entry.url,
      entry.canonicalUrl,
      prov?.label ?? "",
      prov?.shortLabel ?? "",
    ]
      .join("\n")
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

export function groupWebHistoryByDay(
  entries: readonly WebHistoryEntry[],
  now: Date = new Date()
): WebHistoryDayGroup[] {
  const sorted = [...entries].sort((a, b) => {
    if (a.day !== b.day) return b.day.localeCompare(a.day);
    if (a.visitedAt !== b.visitedAt) return b.visitedAt - a.visitedAt;
    return a.id.localeCompare(b.id);
  });

  const groups: WebHistoryDayGroup[] = [];
  let current: WebHistoryDayGroup | null = null;
  for (const entry of sorted) {
    if (!current || current.day !== entry.day) {
      current = {
        day: entry.day,
        label: formatHistoryDayLabel(entry.day, now),
        entries: [],
      };
      groups.push(current);
    }
    current.entries.push(entry);
  }
  return groups;
}
