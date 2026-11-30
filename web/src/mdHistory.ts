export interface SavedEndpoint {
  blockIdx: number;
  charOff: number;
}

export interface MdCaretState {
  source: boolean;
  caret?: SavedEndpoint;
  sourceSel?: [number, number];
}

export interface TextDiff {
  start: number;
  removed: string;
  inserted: string;
}

export interface MdHistoryEntry {
  diff: TextDiff;
  before: MdCaretState;
  after: MdCaretState;
}

export interface MdHistoryOptions {
  maxEntries?: number;
  maxPatchBytes?: number;
}

const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_MAX_PATCH_BYTES = 16 * 1024 * 1024;

export function computeMinimalDiff(prev: string, next: string): TextDiff {
  const prevLen = prev.length;
  const nextLen = next.length;
  const minLen = Math.min(prevLen, nextLen);

  let start = 0;
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start++;
  }

  let prevEnd = prevLen;
  let nextEnd = nextLen;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }

  return {
    start,
    removed: prev.slice(start, prevEnd),
    inserted: next.slice(start, nextEnd),
  };
}

export function applyUndoDiff(current: string, diff: TextDiff): string {
  return (
    current.slice(0, diff.start) +
    diff.removed +
    current.slice(diff.start + diff.inserted.length)
  );
}

export function applyRedoDiff(current: string, diff: TextDiff): string {
  return (
    current.slice(0, diff.start) +
    diff.inserted +
    current.slice(diff.start + diff.removed.length)
  );
}

function patchBytes(diff: TextDiff): number {
  return (diff.removed.length + diff.inserted.length) * 2;
}

function cloneCaret(c: MdCaretState): MdCaretState {
  const out: MdCaretState = { source: c.source };
  if (c.caret) out.caret = { blockIdx: c.caret.blockIdx, charOff: c.caret.charOff };
  if (c.sourceSel) out.sourceSel = [c.sourceSel[0], c.sourceSel[1]];
  return out;
}

export class MdHistory {
  private currentMd: string;
  private currentCaret: MdCaretState;
  private entries: MdHistoryEntry[] = [];
  private cursor = 0;
  private totalPatchBytes = 0;
  private readonly maxEntries: number;
  private readonly maxPatchBytes: number;

  constructor(initialMd: string, initialCaret: MdCaretState, opts?: MdHistoryOptions) {
    this.currentMd = initialMd;
    this.currentCaret = cloneCaret(initialCaret);
    this.maxEntries = opts?.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxPatchBytes = opts?.maxPatchBytes ?? DEFAULT_MAX_PATCH_BYTES;
  }

  getCurrentMd(): string {
    return this.currentMd;
  }

  getCurrentCaret(): MdCaretState {
    return cloneCaret(this.currentCaret);
  }

  getEntryCount(): number {
    return this.entries.length;
  }

  getTotalPatchBytes(): number {
    return this.totalPatchBytes;
  }

  updateCurrentCaret(caret: MdCaretState): void {
    this.currentCaret = cloneCaret(caret);
    if (this.cursor > 0) {
      const entry = this.entries[this.cursor - 1];
      if (entry) entry.after = cloneCaret(caret);
    }
  }

  commit(nextMd: string, nextCaret: MdCaretState): boolean {
    if (nextMd === this.currentMd) {
      this.updateCurrentCaret(nextCaret);
      return false;
    }

    if (this.cursor < this.entries.length) {
      for (let i = this.cursor; i < this.entries.length; i++) {
        const dropped = this.entries[i];
        if (dropped) this.totalPatchBytes -= patchBytes(dropped.diff);
      }
      this.entries.length = this.cursor;
    }

    const diff = computeMinimalDiff(this.currentMd, nextMd);
    const entry: MdHistoryEntry = {
      diff,
      before: cloneCaret(this.currentCaret),
      after: cloneCaret(nextCaret),
    };
    this.entries.push(entry);
    this.totalPatchBytes += patchBytes(diff);

    while (
      this.entries.length > this.maxEntries ||
      (this.entries.length > 1 && this.totalPatchBytes > this.maxPatchBytes)
    ) {
      const evicted = this.entries.shift();
      if (evicted) this.totalPatchBytes -= patchBytes(evicted.diff);
    }

    this.cursor = this.entries.length;
    this.currentMd = nextMd;
    this.currentCaret = cloneCaret(nextCaret);
    return true;
  }

  canUndo(): boolean {
    return this.cursor > 0;
  }

  canRedo(): boolean {
    return this.cursor < this.entries.length;
  }

  undo(): { md: string; caret: MdCaretState; diff: TextDiff } | null {
    if (this.cursor <= 0) return null;
    this.cursor--;
    const entry = this.entries[this.cursor]!;
    this.currentMd = applyUndoDiff(this.currentMd, entry.diff);
    this.currentCaret = cloneCaret(entry.before);
    return {
      md: this.currentMd,
      caret: cloneCaret(entry.before),
      diff: entry.diff,
    };
  }

  redo(): { md: string; caret: MdCaretState; diff: TextDiff } | null {
    if (this.cursor >= this.entries.length) return null;
    const entry = this.entries[this.cursor]!;
    this.cursor++;
    this.currentMd = applyRedoDiff(this.currentMd, entry.diff);
    this.currentCaret = cloneCaret(entry.after);
    return {
      md: this.currentMd,
      caret: cloneCaret(entry.after),
      diff: entry.diff,
    };
  }

  rewriteSubstrings(rewrites: Record<string, string>): boolean {
    let next = this.currentMd;
    let changed = false;
    for (const [oldSrc, newSrc] of Object.entries(rewrites)) {
      if (oldSrc && oldSrc !== newSrc && next.includes(oldSrc)) {
        next = next.split(oldSrc).join(newSrc);
        changed = true;
      }
    }
    if (changed) {
      // Reset patch chain after path rewrites so Undo cannot restore deleted temp paths or shift offsets.
      this.currentMd = next;
      this.entries = [];
      this.cursor = 0;
      this.totalPatchBytes = 0;
    }
    return changed;
  }

  clear(nextMd?: string, nextCaret?: MdCaretState): void {
    if (nextMd !== undefined) this.currentMd = nextMd;
    if (nextCaret !== undefined) this.currentCaret = cloneCaret(nextCaret);
    this.entries = [];
    this.cursor = 0;
    this.totalPatchBytes = 0;
  }
}
