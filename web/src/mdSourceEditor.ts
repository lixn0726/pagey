import {
  defaultKeymap,
  history as cmHistoryExtension,
  redo as cmRedo,
  selectAll as cmSelectAll,
  undo as cmUndo,
} from "@codemirror/commands";
import {
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  drawSelection,
  highlightActiveLine,
  keymap,
} from "@codemirror/view";
import { findMarkdownLinkAtLineOffset, type MdOpenLinkOptions } from "./mdLinks";

export interface MdSourceLineInfo {
  number: number;
  from: number;
  to: number;
  text: string;
}

export interface MdSourceEditorOptions {
  initialText: string;
  useNativeHistory: boolean;
  onInput(): void;
  onSelectionChange(): void;
  onFocus?(): void;
  onScroll?(): void;
  onPasteImageFiles?(files: File[]): void;
  onKeyDown?(e: KeyboardEvent): boolean;
  onOpenLink?(href: string, opts?: MdOpenLinkOptions): void;
}

export interface MdSourceEditor {
  getText(): string;
  getDocRef(): unknown;
  getLength(): number;
  getLineCount(): number;
  getLineAtOffset(pos: number): MdSourceLineInfo;
  getLine(line1Based: number): MdSourceLineInfo;
  sliceDoc(from: number, to: number): string;
  setText(text: string, opts?: { silent?: boolean }): void;
  applyDiff(
    from: number,
    to: number,
    insert: string,
    sel?: [number, number],
    opts?: { silent?: boolean }
  ): void;
  getSelectionRange(): [number, number];
  setSelectionRange(from: number, to: number, scroll?: boolean): void;
  getSelectedText(): string;
  replaceRange(
    from: number,
    to: number,
    insert: string,
    selectMode?: "select" | "end" | "start" | "preserve"
  ): void;
  replaceSelection(text: string): void;
  undo(): void;
  redo(): void;
  selectAll(): void;
  focus(): void;
  hasFocus(): boolean;
  requestMeasure(): void;
  getScrollDOM(): HTMLElement;
  getScrollTop(): number;
  setScrollTop(top: number): void;
  scrollToLine(line1Based: number): void;
  scrollToOffset(from: number, to?: number): void;
  find(query: string, matchCase: boolean): number;
  goto(index: number): void;
  replace(index: number, replacement: string): number;
  replaceAll(replacement: string): number;
  clearFind(): void;
  getLinkAtCoords(x: number, y: number): string | null;
  destroy(): void;
}

interface FindHighlightState {
  starts: readonly number[];
  len: number;
  activeIdx: number;
}

const setFindHighlightState = StateEffect.define<FindHighlightState>();

const findStateField = StateField.define<FindHighlightState>({
  create() {
    return { starts: [], len: 0, activeIdx: -1 };
  },
  update(val, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setFindHighlightState)) return eff.value;
    }
    if (tr.docChanged && val.starts.length > 0) {
      // Document edits clear stale find offsets; findBar refreshes when open.
      return { starts: [], len: 0, activeIdx: -1 };
    }
    return val;
  },
});

const findMatchMark = Decoration.mark({ class: "cm-pagey-find" });
const findActiveMark = Decoration.mark({ class: "cm-pagey-find-active" });

function lowerBoundStarts(arr: readonly number[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((arr[mid] ?? 0) < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function buildVisibleFindDecorations(view: EditorView): DecorationSet {
  const st = view.state.field(findStateField);
  if (st.starts.length === 0 || st.len <= 0) return Decoration.none;

  const builder = new RangeSetBuilder<Decoration>();
  const docLen = view.state.doc.length;
  const starts = st.starts;
  const len = st.len;
  let lastAddedEnd = -1;

  for (const { from, to } of view.visibleRanges) {
    const searchFrom = Math.max(0, from - len);
    let idx = lowerBoundStarts(starts, searchFrom);
    while (idx < starts.length) {
      const s = starts[idx]!;
      if (s >= to) break;
      const e = Math.min(docLen, s + len);
      if (e > s && s >= lastAddedEnd) {
        builder.add(s, e, idx === st.activeIdx ? findActiveMark : findMatchMark);
        lastAddedEnd = e;
      }
      idx++;
    }
  }
  return builder.finish();
}

const visibleFindHighlightPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildVisibleFindDecorations(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.transactions.some((tr) =>
          tr.effects.some((e) => e.is(setFindHighlightState))
        )
      ) {
        this.decorations = buildVisibleFindDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);

const headingDeco = Decoration.mark({ class: "md-cm-heading" });
const markerDeco = Decoration.mark({ class: "md-cm-marker" });
const fenceDeco = Decoration.mark({ class: "md-cm-fence" });
const quoteDeco = Decoration.mark({ class: "md-cm-quote" });
const hrDeco = Decoration.mark({ class: "md-cm-hr" });
const codeDeco = Decoration.mark({ class: "md-cm-code" });
const boldDeco = Decoration.mark({ class: "md-cm-bold" });
const strikeDeco = Decoration.mark({ class: "md-cm-strike" });
const linkDeco = Decoration.mark({ class: "md-cm-link" });

const MD_HEADING_RE = /^(\s{0,3}#{1,6})(?:\s|$)/;
const MD_FENCE_RE = /^\s{0,3}(?:`{3,}|~{3,})/;
const MD_QUOTE_RE = /^(\s{0,3}> ?)/;
const MD_LIST_RE = /^(\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+))/;
const MD_HR_RE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const MAX_HIGHLIGHT_LINE_LEN = 4000;

interface SpanDeco {
  from: number;
  to: number;
  deco: Decoration;
}

function collectInlineSpans(lineText: string, lineFrom: number, out: SpanDeco[]): void {
  if (lineText.length === 0 || lineText.length > MAX_HIGHLIGHT_LINE_LEN) return;

  const codeRe = /`[^`\n]+`/g;
  const boldRe = /\*\*[^*\n]+\*\*/g;
  const strikeRe = /~~[^~\n]+~~/g;
  const linkRe = /!?\[[^\]]*\]\([^)\s]+\)/g;

  let m: RegExpExecArray | null;
  while ((m = codeRe.exec(lineText)) !== null) {
    out.push({ from: lineFrom + m.index, to: lineFrom + m.index + m[0].length, deco: codeDeco });
  }
  while ((m = boldRe.exec(lineText)) !== null) {
    out.push({ from: lineFrom + m.index, to: lineFrom + m.index + m[0].length, deco: boldDeco });
  }
  while ((m = strikeRe.exec(lineText)) !== null) {
    out.push({ from: lineFrom + m.index, to: lineFrom + m.index + m[0].length, deco: strikeDeco });
  }
  while ((m = linkRe.exec(lineText)) !== null) {
    out.push({ from: lineFrom + m.index, to: lineFrom + m.index + m[0].length, deco: linkDeco });
  }
}

function buildMarkdownSyntaxDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;
  const spans: SpanDeco[] = [];
  let lastLineEnd = -1;

  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      if (line.from >= lastLineEnd) {
        lastLineEnd = line.to + 1;
        const text = line.text;
        if (text.length > 0) {
          if (MD_FENCE_RE.test(text)) {
            spans.push({ from: line.from, to: line.to, deco: fenceDeco });
          } else if (MD_HR_RE.test(text)) {
            spans.push({ from: line.from, to: line.to, deco: hrDeco });
          } else {
            const hm = MD_HEADING_RE.exec(text);
            if (hm) {
              const markerLen = hm[1]!.length;
              spans.push({ from: line.from, to: line.to, deco: headingDeco });
              spans.push({ from: line.from, to: line.from + markerLen, deco: markerDeco });
            } else {
              const qm = MD_QUOTE_RE.exec(text);
              if (qm) {
                const mLen = qm[1]!.length;
                spans.push({ from: line.from, to: line.from + mLen, deco: markerDeco });
                if (mLen < text.length) {
                  spans.push({ from: line.from + mLen, to: line.to, deco: quoteDeco });
                }
              } else {
                const lm = MD_LIST_RE.exec(text);
                if (lm) {
                  spans.push({
                    from: line.from,
                    to: line.from + lm[1]!.length,
                    deco: markerDeco,
                  });
                }
              }
            }
            collectInlineSpans(text, line.from, spans);
          }
        }
      }
      if (line.to >= to || line.to >= doc.length) break;
      pos = line.to + 1;
    }
  }

  spans.sort((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i]!;
    if (s.to > s.from) {
      builder.add(s.from, s.to, s.deco);
    }
  }
  return builder.finish();
}

const mdSyntaxHighlightPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildMarkdownSyntaxDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildMarkdownSyntaxDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);

const BUBBLED_MD_KEYS = new Set([
  "Mod-f",
  "Mod-s",
  "Mod-w",
  "Mod-Shift-w",
  "Mod-t",
  "Mod-q",
  "Mod-m",
  "Mod-h",
  "Mod-/",
  "Mod-b",
  "Mod-i",
  "Mod-e",
  "Mod-k",
  "Mod-Shift-x",
  "Mod-Alt-m",
  "Mod-Alt-p",
  "Mod-Alt-t",
  "Mod-Alt-i",
  "Mod-z",
  "Mod-Shift-z",
  "Mod-y",
  "Mod-a",
  "Mod-c",
  "Mod-x",
  "Mod-v",
]);

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|tiff?|heic|heif)$/i;

function extractPasteImageFiles(cd: DataTransfer | null): File[] {
  if (!cd) return [];
  const files: File[] = [];
  const seen = new Set<string>();
  const pushUnique = (f: File | null): void => {
    if (!f) return;
    if (!f.type.startsWith("image/") && !IMAGE_FILE_EXT_RE.test(f.name)) return;
    const key = `${f.name}\0${f.size}\0${f.type}\0${f.lastModified}`;
    if (seen.has(key)) return;
    seen.add(key);
    files.push(f);
  };
  if (cd.items) {
    for (const item of Array.from(cd.items)) {
      if (item.kind === "file") pushUnique(item.getAsFile());
    }
  }
  if (cd.files) {
    for (const f of Array.from(cd.files)) {
      pushUnique(f);
    }
  }
  return files;
}

const mdSourceTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "var(--md-fg)",
    fontFamily: "var(--font)",
    fontSize: "calc(15px * var(--doc-zoom))",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    fontFamily: "var(--font)",
    lineHeight: "1.75",
    overflow: "auto",
  },
  ".cm-content": {
    width: "100%",
    maxWidth: "min(100%, max(480px, var(--md-max-width, 1180px)))",
    margin: "0 auto",
    padding: "calc(36px * var(--doc-zoom)) clamp(24px, 4.5%, 64px) 84px",
    fontFamily: "var(--font)",
    caretColor: "var(--doc-accent)",
    tabSize: "2",
  },
  ".cm-line": {
    padding: "0",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in srgb, var(--md-fg) 3%, transparent)",
  },
  "&.cm-focused .cm-cursor": {
    borderLeftColor: "var(--doc-accent)",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "color-mix(in srgb, var(--doc-accent) 22%, transparent)",
  },
});

export function createMdSourceEditor(
  host: HTMLElement,
  opts: MdSourceEditorOptions
): MdSourceEditor {
  let destroyed = false;
  let suppressInput = false;
  let findQuery = "";
  let findMatchCase = false;
  let findStarts: number[] = [];

  const filteredDefaultKeymap = defaultKeymap.filter(
    (b) => !b.key || !BUBBLED_MD_KEYS.has(b.key)
  );

  function handleTabIndent(targetView: EditorView, outdent: boolean): boolean {
    const { state } = targetView;
    const sel = state.selection.main;
    if (sel.empty && !outdent) {
      targetView.dispatch({
        changes: { from: sel.from, to: sel.to, insert: "  " },
        selection: { anchor: sel.from + 2 },
      });
      return true;
    }

    const startLine = state.doc.lineAt(sel.from);
    const endPos = sel.to > sel.from && sel.to > 0 && state.doc.sliceString(sel.to - 1, sel.to) === "\n"
      ? sel.to - 1
      : sel.to;
    const endLine = state.doc.lineAt(Math.max(sel.from, endPos));

    const changes: Array<{ from: number; to: number; insert: string }> = [];
    let firstDelta = 0;
    let totalDelta = 0;

    for (let ln = startLine.number; ln <= endLine.number; ln++) {
      const line = state.doc.line(ln);
      if (!outdent) {
        changes.push({ from: line.from, to: line.from, insert: "  " });
        if (ln === startLine.number) firstDelta = 2;
        totalDelta += 2;
      } else {
        const text = line.text;
        let rem = 0;
        if (text.startsWith("  ")) rem = 2;
        else if (text.startsWith("\t") || text.startsWith(" ")) rem = 1;
        if (rem > 0) {
          changes.push({ from: line.from, to: line.from + rem, insert: "" });
        }
        if (ln === startLine.number) firstDelta = -rem;
        totalDelta -= rem;
      }
    }

    if (changes.length === 0) return true;
    const newStart = Math.max(startLine.from, sel.from + firstDelta);
    const newEnd = Math.max(newStart, sel.to + totalDelta);
    targetView.dispatch({
      changes,
      selection: { anchor: newStart, head: newEnd },
    });
    return true;
  }

  const extensions: Extension[] = [
    EditorState.tabSize.of(2),
    EditorView.lineWrapping,
    drawSelection(),
    highlightActiveLine(),
    mdSourceTheme,
    mdSyntaxHighlightPlugin,
    findStateField,
    visibleFindHighlightPlugin,
    keymap.of([
      { key: "Tab", run: (v) => handleTabIndent(v, false) },
      { key: "Shift-Tab", run: (v) => handleTabIndent(v, true) },
      ...filteredDefaultKeymap,
    ]),
    EditorView.domEventHandlers({
      mousedown(e) {
        if (e.button === 0 && (e.metaKey || e.ctrlKey) && opts.onOpenLink) {
          const href = getLinkAtCoords(e.clientX, e.clientY);
          if (href) {
            e.preventDefault();
            opts.onOpenLink(href, { inSplit: e.altKey });
            return true;
          }
        }
        return false;
      },
      paste(e) {
        const files = extractPasteImageFiles(e.clipboardData);
        if (files.length > 0 && opts.onPasteImageFiles) {
          e.preventDefault();
          opts.onPasteImageFiles(files);
          return true;
        }
        return false;
      },
      focusin() {
        opts.onFocus?.();
      },
      keydown(e) {
        if (opts.onKeyDown?.(e)) {
          return true;
        }
        return false;
      },
    }),
    EditorView.updateListener.of((update: ViewUpdate) => {
      if (destroyed) return;
      if (update.docChanged && !suppressInput) {
        opts.onInput();
      } else if (update.selectionSet) {
        opts.onSelectionChange();
      }
    }),
  ];

  if (opts.useNativeHistory) {
    extensions.push(cmHistoryExtension());
  }

  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: opts.initialText,
      extensions,
    }),
  });

  const onScroll = (): void => {
    if (!destroyed) opts.onScroll?.();
  };
  view.scrollDOM.addEventListener("scroll", onScroll);

  function getLinkAtCoords(x: number, y: number): string | null {
    if (destroyed) return null;
    const pos = view.posAtCoords({ x, y });
    if (pos === null) return null;
    const line = view.state.doc.lineAt(pos);
    return findMarkdownLinkAtLineOffset(line.text, pos - line.from);
  }

  function clampPos(pos: number): number {
    return Math.max(0, Math.min(pos, view.state.doc.length));
  }

  function applyFindState(starts: number[], len: number, activeIdx: number): void {
    findStarts = starts;
    view.dispatch({
      effects: setFindHighlightState.of({ starts, len, activeIdx }),
    });
  }

  return {
    getText(): string {
      return view.state.doc.toString();
    },

    getDocRef(): unknown {
      return view.state.doc;
    },

    getLength(): number {
      return view.state.doc.length;
    },

    getLineCount(): number {
      return view.state.doc.lines;
    },

    getLineAtOffset(pos: number): MdSourceLineInfo {
      const clamped = clampPos(pos);
      const line = view.state.doc.lineAt(clamped);
      return { number: line.number, from: line.from, to: line.to, text: line.text };
    },

    getLine(line1Based: number): MdSourceLineInfo {
      const clamped = Math.max(1, Math.min(line1Based, view.state.doc.lines));
      const line = view.state.doc.line(clamped);
      return { number: line.number, from: line.from, to: line.to, text: line.text };
    },

    sliceDoc(from: number, to: number): string {
      const f = clampPos(from);
      const t = Math.max(f, clampPos(to));
      return view.state.doc.sliceString(f, t);
    },

    setText(text: string, setOpts?: { silent?: boolean }): void {
      if (destroyed) return;
      if (text === view.state.doc.toString()) return;
      const prevSuppress = suppressInput;
      if (setOpts?.silent) suppressInput = true;
      try {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
        });
      } finally {
        suppressInput = prevSuppress;
      }
    },

    applyDiff(
      from: number,
      to: number,
      insert: string,
      sel?: [number, number],
      diffOpts?: { silent?: boolean }
    ): void {
      if (destroyed) return;
      const f = clampPos(from);
      const t = Math.max(f, clampPos(to));
      const newLen = view.state.doc.length - (t - f) + insert.length;
      const selection = sel
        ? {
            anchor: Math.max(0, Math.min(sel[0], newLen)),
            head: Math.max(0, Math.min(sel[1], newLen)),
          }
        : undefined;
      const prevSuppress = suppressInput;
      if (diffOpts?.silent) suppressInput = true;
      try {
        view.dispatch({
          changes: { from: f, to: t, insert },
          selection,
          effects: selection ? EditorView.scrollIntoView(selection.anchor, { y: "nearest" }) : undefined,
        });
      } finally {
        suppressInput = prevSuppress;
      }
    },

    getSelectionRange(): [number, number] {
      const main = view.state.selection.main;
      return [main.from, main.to];
    },

    setSelectionRange(from: number, to: number, scroll = false): void {
      if (destroyed) return;
      const f = clampPos(from);
      const t = clampPos(to);
      view.dispatch({
        selection: { anchor: f, head: t },
        effects: scroll ? EditorView.scrollIntoView(f, { y: "center" }) : undefined,
      });
    },

    getSelectedText(): string {
      const { ranges } = view.state.selection;
      if (ranges.length === 1) {
        const main = ranges[0]!;
        return main.from < main.to ? view.state.sliceDoc(main.from, main.to) : "";
      }
      return ranges
        .filter((r) => r.from < r.to)
        .map((r) => view.state.sliceDoc(r.from, r.to))
        .join("\n");
    },

    replaceRange(
      from: number,
      to: number,
      insert: string,
      selectMode: "select" | "end" | "start" | "preserve" = "end"
    ): void {
      if (destroyed) return;
      const f = clampPos(from);
      const t = Math.max(f, clampPos(to));
      let selection: { anchor: number; head?: number } | undefined;
      if (selectMode === "select") {
        selection = { anchor: f, head: f + insert.length };
      } else if (selectMode === "end") {
        selection = { anchor: f + insert.length };
      } else if (selectMode === "start") {
        selection = { anchor: f };
      }
      view.dispatch({
        changes: { from: f, to: t, insert },
        selection,
        effects: EditorView.scrollIntoView(f + insert.length, { y: "nearest" }),
      });
    },

    replaceSelection(text: string): void {
      if (destroyed) return;
      view.dispatch(view.state.replaceSelection(text));
    },

    undo(): void {
      if (destroyed) return;
      cmUndo(view);
    },

    redo(): void {
      if (destroyed) return;
      cmRedo(view);
    },

    selectAll(): void {
      if (destroyed) return;
      view.focus();
      cmSelectAll(view);
    },

    focus(): void {
      if (destroyed) return;
      view.focus();
    },

    hasFocus(): boolean {
      return !destroyed && view.hasFocus;
    },

    requestMeasure(): void {
      if (destroyed) return;
      view.requestMeasure();
    },

    getScrollDOM(): HTMLElement {
      return view.scrollDOM;
    },

    getScrollTop(): number {
      return destroyed ? 0 : view.scrollDOM.scrollTop;
    },

    setScrollTop(top: number): void {
      if (destroyed) return;
      view.scrollDOM.scrollTop = Math.max(0, top);
    },

    scrollToLine(line1Based: number): void {
      if (destroyed) return;
      const clamped = Math.max(1, Math.min(line1Based, view.state.doc.lines));
      const line = view.state.doc.line(clamped);
      view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: "center" }),
      });
    },

    scrollToOffset(from: number, to?: number): void {
      if (destroyed) return;
      const f = clampPos(from);
      const t = to !== undefined ? Math.max(f, clampPos(to)) : f;
      view.dispatch({
        selection: { anchor: f, head: t },
        effects: EditorView.scrollIntoView(f, { y: "center" }),
      });
    },

    find(query: string, matchCase: boolean): number {
      if (destroyed) return 0;
      findQuery = query;
      findMatchCase = matchCase;
      if (!query) {
        applyFindState([], 0, -1);
        return 0;
      }
      const text = view.state.doc.toString();
      const hay = matchCase ? text : text.toLowerCase();
      const needle = matchCase ? query : query.toLowerCase();
      const starts: number[] = [];
      const step = Math.max(1, query.length);
      let pos = hay.indexOf(needle);
      while (pos !== -1) {
        starts.push(pos);
        pos = hay.indexOf(needle, pos + step);
      }
      applyFindState(starts, query.length, starts.length > 0 ? 0 : -1);
      return starts.length;
    },

    goto(index: number): void {
      if (destroyed || findStarts.length === 0) return;
      const clamped = Math.max(0, Math.min(index, findStarts.length - 1));
      const start = findStarts[clamped];
      if (start === undefined) return;
      const end = Math.min(view.state.doc.length, start + findQuery.length);
      view.dispatch({
        selection: { anchor: start, head: end },
        effects: [
          setFindHighlightState.of({
            starts: findStarts,
            len: findQuery.length,
            activeIdx: clamped,
          }),
          EditorView.scrollIntoView(start, { y: "center" }),
        ],
      });
    },

    replace(index: number, replacement: string): number {
      if (destroyed) return findStarts.length;
      const start = findStarts[index];
      if (start === undefined) return findStarts.length;
      const end = Math.min(view.state.doc.length, start + findQuery.length);
      view.dispatch({
        changes: { from: start, to: end, insert: replacement },
      });
      return this.find(findQuery, findMatchCase);
    },

    replaceAll(replacement: string): number {
      if (destroyed || findStarts.length === 0) return 0;
      const docLen = view.state.doc.length;
      const qLen = findQuery.length;
      const changes = findStarts
        .filter((s) => s + qLen <= docLen)
        .map((s) => ({ from: s, to: s + qLen, insert: replacement }));
      if (changes.length === 0) return 0;
      view.dispatch({ changes });
      this.clearFind();
      return changes.length;
    },

    clearFind(): void {
      if (destroyed) return;
      findQuery = "";
      findStarts = [];
      applyFindState([], 0, -1);
    },

    getLinkAtCoords,

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      view.scrollDOM.removeEventListener("scroll", onScroll);
      view.destroy();
    },
  };
}
