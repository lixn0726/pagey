import {
  computeBlockStats,
  serializeInlines,
  serializeMarkdown,
  type MdBlock,
  type MdBlockTextStats,
  type MdStats,
  type MdViewMode,
} from "./mdCodec";

interface CachedNonOlBlock {
  kind: "other";
  isEmptyParagraph: boolean;
  blockType: MdBlock["type"];
  listKind?: "ul" | "task";
  level?: number;
  md: string;
  stats: MdBlockTextStats;
}

interface CachedOlBlock {
  kind: "ol";
  level: number;
  indent: string;
  body: string;
  bodyStats: MdBlockTextStats;
}

type CachedBlockEntry = CachedNonOlBlock | CachedOlBlock;

export interface PaperBlockCache {
  collectMarkdown(): string;
  computeStats(sourceMode: boolean, viewMode?: MdViewMode): MdStats;
  invalidateBlock(el: HTMLElement): void;
  clear(): void;
  destroy(): void;
}

function createEmptyTextStats(): MdBlockTextStats {
  return { chars: 0, words: 0, newlines: 0 };
}

function buildEntry(block: MdBlock): CachedBlockEntry {
  if (block.type === "list_item" && block.listKind === "ol") {
    const indent = "  ".repeat(block.level);
    const body = serializeInlines(block.inlines);
    return {
      kind: "ol",
      level: block.level,
      indent,
      body,
      bodyStats: computeBlockStats(body),
    };
  }
  const md = serializeMarkdown([block]);
  const isEmptyParagraph = block.type === "paragraph" && md === "";
  const entry: CachedNonOlBlock = {
    kind: "other",
    isEmptyParagraph,
    blockType: block.type,
    md,
    stats: isEmptyParagraph ? createEmptyTextStats() : computeBlockStats(md),
  };
  if (block.type === "list_item" && block.listKind !== "ol") {
    entry.listKind = block.listKind;
    entry.level = block.level;
  }
  return entry;
}

export function createPaperBlockCache(
  paper: HTMLElement,
  collectBlockFn: (el: HTMLElement) => MdBlock | null
): PaperBlockCache {
  let cache = new WeakMap<HTMLElement, CachedBlockEntry>();
  let fullMdValid = false;
  let cachedFullMd = "";
  let fullStatsValid = false;
  let cachedChars = 0;
  let cachedWords = 0;
  let cachedLines = 1;
  let destroyed = false;

  const findDirectPaperChild = (node: Node | null): HTMLElement | null => {
    let cur = node;
    while (cur && cur.parentNode !== paper) {
      cur = cur.parentNode;
    }
    return cur instanceof HTMLElement && cur.parentNode === paper ? cur : null;
  };

  const handleMutations = (records: MutationRecord[]): void => {
    if (records.length === 0) return;
    fullMdValid = false;
    fullStatsValid = false;
    for (let i = 0; i < records.length; i++) {
      const rec = records[i]!;
      if (rec.target === paper) continue;
      const direct = findDirectPaperChild(rec.target);
      if (direct) cache.delete(direct);
    }
  };

  const observer =
    typeof MutationObserver !== "undefined"
      ? new MutationObserver(handleMutations)
      : null;

  observer?.observe(paper, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });

  function flushMutations(): void {
    if (!observer) {
      fullMdValid = false;
      fullStatsValid = false;
      return;
    }
    const records = observer.takeRecords();
    if (records.length > 0) {
      handleMutations(records);
    }
  }

  function getEntries(): CachedBlockEntry[] {
    flushMutations();
    const entries: CachedBlockEntry[] = [];
    let child = paper.firstElementChild;
    while (child) {
      if (child instanceof HTMLElement) {
        let entry = observer ? cache.get(child) : undefined;
        if (!entry) {
          const blk = collectBlockFn(child);
          if (blk) {
            entry = buildEntry(blk);
            if (observer) cache.set(child, entry);
          }
        }
        if (entry) entries.push(entry);
      }
      child = child.nextElementSibling;
    }
    return entries;
  }

  function trimmedLength(entries: readonly CachedBlockEntry[]): number {
    let end = entries.length;
    while (end > 0) {
      const tail = entries[end - 1]!;
      if (tail.kind === "other" && tail.isEmptyParagraph) {
        end--;
      } else {
        break;
      }
    }
    return end;
  }

  function isSameFlow(prev: CachedBlockEntry, cur: CachedBlockEntry): boolean {
    const prevIsList = prev.kind === "ol" || prev.blockType === "list_item";
    const curIsList = cur.kind === "ol" || cur.blockType === "list_item";
    if (prevIsList && curIsList) {
      const prevKind = prev.kind === "ol" ? "ol" : prev.listKind;
      const curKind = cur.kind === "ol" ? "ol" : cur.listKind;
      const curLevel = cur.kind === "ol" ? cur.level : (cur.level ?? 0);
      return prevKind === curKind || curLevel > 0;
    }
    return (
      prev.kind === "other" &&
      cur.kind === "other" &&
      prev.blockType === "quote" &&
      cur.blockType === "quote"
    );
  }

  return {
    collectMarkdown(): string {
      flushMutations();
      if (fullMdValid) return cachedFullMd;

      const entries = getEntries();
      const end = trimmedLength(entries);
      if (end === 0) {
        cachedFullMd = "";
        fullMdValid = true;
        cachedChars = 0;
        cachedWords = 0;
        cachedLines = 1;
        fullStatsValid = true;
        return "";
      }

      const parts: string[] = [];
      const olCounters = new Map<number, number>();
      let prevEntry: CachedBlockEntry | null = null;

      for (let i = 0; i < end; i++) {
        const entry = entries[i]!;
        if (prevEntry !== null) {
          parts.push(isSameFlow(prevEntry, entry) ? "\n" : "\n\n");
        }
        if (entry.kind === "ol") {
          for (const lvl of Array.from(olCounters.keys())) {
            if (lvl > entry.level) olCounters.delete(lvl);
          }
          const nextNum = (olCounters.get(entry.level) ?? 0) + 1;
          olCounters.set(entry.level, nextNum);
          parts.push(`${entry.indent}${nextNum}. ${entry.body}`);
        } else {
          if (entry.blockType !== "list_item") {
            olCounters.clear();
          } else {
            const curLevel = entry.level ?? 0;
            for (const lvl of Array.from(olCounters.keys())) {
              if (lvl >= curLevel) olCounters.delete(lvl);
            }
          }
          parts.push(entry.md);
        }
        prevEntry = entry;
      }

      cachedFullMd = parts.join("");
      fullMdValid = true;
      return cachedFullMd;
    },

    computeStats(sourceMode: boolean, viewMode?: MdViewMode): MdStats {
      flushMutations();
      if (!fullStatsValid) {
        const entries = getEntries();
        const end = trimmedLength(entries);
        if (end === 0) {
          cachedChars = 0;
          cachedWords = 0;
          cachedLines = 1;
        } else {
          let chars = 0;
          let words = 0;
          let lines = 1;
          const olCounters = new Map<number, number>();
          let prevEntry: CachedBlockEntry | null = null;

          for (let i = 0; i < end; i++) {
            const entry = entries[i]!;
            if (prevEntry !== null) {
              lines += isSameFlow(prevEntry, entry) ? 1 : 2;
            }
            if (entry.kind === "ol") {
              for (const lvl of Array.from(olCounters.keys())) {
                if (lvl > entry.level) olCounters.delete(lvl);
              }
              const nextNum = (olCounters.get(entry.level) ?? 0) + 1;
              olCounters.set(entry.level, nextNum);
              const numStr = String(nextNum);
              chars += numStr.length + 1 + entry.bodyStats.chars;
              words += 1 + entry.bodyStats.words;
              lines += entry.bodyStats.newlines;
            } else {
              if (entry.blockType !== "list_item") {
                olCounters.clear();
              } else {
                const curLevel = entry.level ?? 0;
                for (const lvl of Array.from(olCounters.keys())) {
                  if (lvl >= curLevel) olCounters.delete(lvl);
                }
              }
              chars += entry.stats.chars;
              words += entry.stats.words;
              lines += entry.stats.newlines;
            }
            prevEntry = entry;
          }
          cachedChars = chars;
          cachedWords = words;
          cachedLines = lines;
        }
        fullStatsValid = true;
      }

      const readMins = Math.max(1, Math.round(cachedWords / 300));
      return viewMode !== undefined
        ? { chars: cachedChars, words: cachedWords, lines: cachedLines, readMins, sourceMode, viewMode }
        : { chars: cachedChars, words: cachedWords, lines: cachedLines, readMins, sourceMode };
    },

    invalidateBlock(el: HTMLElement): void {
      cache.delete(el);
      fullMdValid = false;
      fullStatsValid = false;
    },

    clear(): void {
      if (destroyed) return;
      observer?.takeRecords();
      cache = new WeakMap<HTMLElement, CachedBlockEntry>();
      fullMdValid = false;
      fullStatsValid = false;
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      observer?.disconnect();
      cache = new WeakMap<HTMLElement, CachedBlockEntry>();
    },
  };
}
