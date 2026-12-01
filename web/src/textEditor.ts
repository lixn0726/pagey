import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  redoDepth,
  selectAll,
  undo,
  undoDepth,
} from "@codemirror/commands";
import { go } from "@codemirror/lang-go";
import { java } from "@codemirror/lang-java";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { rust } from "@codemirror/lang-rust";
import { sql } from "@codemirror/lang-sql";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";
import {
  HighlightStyle,
  bracketMatching,
  foldAll,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
  unfoldAll,
} from "@codemirror/language";
import {
  type Diagnostic,
  forceLinting,
  lintGutter,
  linter,
} from "@codemirror/lint";
import {
  Compartment,
  EditorState,
  type Extension,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type ViewUpdate,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { OutlineItem } from "./docx";
import type { FindTarget } from "./find";
import {
  TEXT_FORMATS,
  type TextDiagnostic,
  type TextLang,
  extractTextOutline,
  formatText,
  validateText,
} from "./textFormats";
import {
  type JsonNodeHit,
  type NestedJsonEntry,
  findJsonNodeAtOffset,
} from "./nestedJson";
import {
  NESTED_JSON_SCAN_LIMIT,
  createNestedJsonExtension,
} from "./nestedJsonExt";

export interface TextStats {
  lang: TextLang;
  eol: "lf" | "crlf";
  readOnly: boolean;
  lines: number;
  chars: number;
  bytes: number;
  cursorLine: number;
  cursorCol: number;
  selectionChars: number;
  diagnosticsCount: number;
  errorCount: number;
  warningCount: number;
  largeFile: boolean;
}

export interface TextToolbarState {
  lang: TextLang;
  wordWrap: boolean;
  readOnly: boolean;
  canFormat: boolean;
  canMinify: boolean;
  canLint: boolean;
  largeFile: boolean;
  canUndo: boolean;
  canRedo: boolean;
  errorCount: number;
  warningCount: number;
  firstError: TextDiagnostic | null;
  nestedJsonCount: number;
}

export interface TextEditorOpts {
  lang: TextLang;
  eol?: "lf" | "crlf";
  wordWrap?: boolean;
  readOnly?: boolean;
  onMutate?(): void;
  onStats?(stats: TextStats): void;
  onStateChange?(state: TextToolbarState): void;
  onOutlineChange?(items: OutlineItem[]): void;
  onDiagnostics?(items: TextDiagnostic[]): void;
  onContextMenu?(e: MouseEvent): void;
  onNestedJsonChange?(entries: NestedJsonEntry[]): void;
  onOpenNestedJson?(entry: NestedJsonEntry): void;
  onOpenNodeAtCursor?(hit: JsonNodeHit): void;
}

export interface TextHandle extends FindTarget {
  collect(): string;
  getText(): string;
  setText(text: string, opts?: { silent?: boolean }): void;
  getLang(): TextLang;
  setLang(lang: TextLang): void;
  getWordWrap(): boolean;
  setWordWrap(on: boolean): void;
  toggleWordWrap(): boolean;
  isReadOnly(): boolean;
  setReadOnly(on: boolean): void;
  format(mode?: "pretty" | "minify"): { ok: true } | { ok: false; error: string };
  validate(): TextDiagnostic[];
  getStats(): TextStats;
  getState(): TextToolbarState;
  getOutline(): OutlineItem[];
  getNestedJsonEntries(): NestedJsonEntry[];
  findJsonNodeAt(pos?: number): JsonNodeHit | null;
  posAtCoords(coords: { x: number; y: number }): number | null;
  replaceRange(from: number, to: number, insert: string): void;
  appendText(snippet: string): { undo: () => void } | null;
  scrollToOffset(pos: number): void;
  scrollToLine(line: number): void;
  scrollToBlock(line: number): void;
  getScrollTop(): number;
  setScrollTop(top: number): void;
  foldAll(): void;
  unfoldAll(): void;
  undo(): void;
  redo(): void;
  selectAll(): void;
  getSelection(): string;
  replaceSelection(text: string): void;
  focus(): void;
  destroy(): void;
}

const LARGE_FILE_THRESHOLD = 500_000;
const OUTLINE_DEBOUNCE_MS = 200;
const BUBBLED_GLOBAL_KEYS = new Set([
  "Mod-f",
  "Mod-s",
  "Mod-w",
  "Mod-Shift-w",
  "Mod-t",
  "Mod-q",
  "Mod-m",
  "Mod-h",
  "Mod-/",
]);

const pageyHighlightStyle = HighlightStyle.define([
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    color: "var(--hl-comment)",
    fontStyle: "italic",
  },
  {
    tag: [tags.string, tags.docString, tags.character, tags.attributeValue],
    color: "var(--hl-string)",
  },
  {
    tag: [
      tags.keyword,
      tags.operatorKeyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.modifier,
    ],
    color: "var(--hl-keyword)",
  },
  {
    tag: [
      tags.typeName,
      tags.tagName,
      tags.attributeName,
      tags.propertyName,
      tags.className,
      tags.namespace,
    ],
    color: "var(--hl-type)",
  },
  {
    tag: [
      tags.number,
      tags.integer,
      tags.float,
      tags.bool,
      tags.null,
      tags.atom,
      tags.literal,
    ],
    color: "var(--hl-number)",
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.macroName,
    ],
    color: "var(--hl-func)",
  },
  {
    tag: tags.invalid,
    color: "var(--err)",
    textDecoration: "underline wavy var(--err)",
  },
]);

const pageyTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--surface-raised)",
    color: "var(--text-primary)",
    fontFamily: "var(--font-mono)",
    fontSize: "calc(13.5px * var(--doc-zoom))",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "1.6",
    overflow: "auto",
  },
  ".cm-content": {
    fontFamily: "var(--font-mono)",
    padding: "16px 0",
    caretColor: "var(--text-primary)",
  },
  ".cm-line": {
    padding: "0 18px",
  },
  ".cm-gutters": {
    backgroundColor: "var(--surface-raised)",
    color: "var(--text-tertiary)",
    borderRight: "1px solid var(--border)",
    userSelect: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    padding: "0 10px 0 12px",
    minWidth: "38px",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--bg-hover)",
    color: "var(--text-primary)",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--bg-hover)",
  },
  "&.cm-focused .cm-cursor": {
    borderLeftColor: "var(--accent)",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    {
      backgroundColor: "var(--accent-soft)",
    },
  ".cm-matchingBracket": {
    backgroundColor: "var(--accent-soft)",
    outline: "1px solid var(--border-strong)",
  },
  ".cm-pagey-find": {
    backgroundColor: "var(--find-match-bg)",
    boxShadow: "inset 0 0 0 1px var(--find-match-ring)",
    borderRadius: "2px",
  },
  ".cm-pagey-find-active": {
    backgroundColor: "var(--find-active-bg)",
    boxShadow: "inset 0 0 0 1.5px var(--find-active-ring)",
    borderRadius: "2px",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--surface-elevated)",
    border: "1px solid var(--border-strong)",
    color: "var(--text-primary)",
    boxShadow: "var(--shadow-sm)",
  },
});

interface FindHighlightPayload {
  matches: readonly { from: number; to: number }[];
  activeIdx: number;
}

const setFindHighlights = StateEffect.define<FindHighlightPayload>();

const findMatchMark = Decoration.mark({ class: "cm-pagey-find" });
const findActiveMark = Decoration.mark({ class: "cm-pagey-find-active" });

const findHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(deco, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setFindHighlights)) {
        const { matches, activeIdx } = effect.value;
        if (matches.length === 0) return Decoration.none;
        const ranges = matches
          .filter((m) => m.from < m.to && m.to <= tr.state.doc.length)
          .map((m, idx) =>
            (idx === activeIdx ? findActiveMark : findMatchMark).range(
              m.from,
              m.to
            )
          );
        return Decoration.set(ranges, true);
      }
    }
    if (tr.docChanged) {
      return deco.map(tr.changes);
    }
    return deco;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function languageExtensionFor(lang: TextLang): Extension {
  const indent = " ".repeat(TEXT_FORMATS[lang].indentSize);
  const baseIndent = [
    indentUnit.of(indent),
    EditorState.tabSize.of(TEXT_FORMATS[lang].indentSize),
  ];
  switch (lang) {
    case "yaml":
      return [yaml(), ...baseIndent];
    case "json":
    case "jsonl":
      return [json(), ...baseIndent];
    case "xml":
      return [xml(), ...baseIndent];
    case "sql":
      return [sql(), ...baseIndent];
    case "java":
      return [java(), ...baseIndent];
    case "go":
      return [go(), indentUnit.of("\t"), EditorState.tabSize.of(4)];
    case "rust":
      return [rust(), ...baseIndent];
    case "typescript":
      return [javascript({ typescript: true }), ...baseIndent];
    case "tsx":
      return [javascript({ typescript: true, jsx: true }), ...baseIndent];
    case "javascript":
      return [javascript(), ...baseIndent];
    case "jsx":
      return [javascript({ jsx: true }), ...baseIndent];
    case "txt":
      return baseIndent;
  }
}

function readOnlyExtensionFor(readOnly: boolean): Extension {
  return [
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
  ];
}

function wordWrapExtensionFor(wordWrap: boolean): Extension {
  return wordWrap ? EditorView.lineWrapping : [];
}

function computeUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length;
}

function findAllMatches(
  text: string,
  query: string,
  matchCase: boolean
): Array<{ from: number; to: number }> {
  if (!query) return [];
  const haystack = matchCase ? text : text.toLowerCase();
  const needle = matchCase ? query : query.toLowerCase();
  const matches: Array<{ from: number; to: number }> = [];
  const step = Math.max(1, needle.length);
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, pos);
    if (found < 0) break;
    matches.push({ from: found, to: found + query.length });
    pos = found + step;
  }
  return matches;
}

export function mountTextEditor(
  container: HTMLElement,
  initialText: string,
  opts: TextEditorOpts
): TextHandle {
  container.innerHTML = "";
  const root = document.createElement("div");
  root.className = "text-editor-root";
  container.appendChild(root);

  let currentLang: TextLang = opts.lang;
  const currentEol: "lf" | "crlf" = opts.eol ?? "lf";
  let currentWordWrap = opts.wordWrap ?? true;
  let currentReadOnly = opts.readOnly ?? false;
  let destroyed = false;

  let cachedBytes = computeUtf8Bytes(initialText);
  let wasLargeFile = initialText.length > LARGE_FILE_THRESHOLD;
  let lastDiagnostics: TextDiagnostic[] =
    !wasLargeFile && TEXT_FORMATS[currentLang].canLint
      ? validateText(initialText, currentLang)
      : [];
  let lastOutline: OutlineItem[] = [];
  let outlineTimer = 0;
  let lastNestedEntries: NestedJsonEntry[] = [];
  let suppressMutate = false;

  let findQuery = "";
  let findMatchCase = false;
  let findMatches: Array<{ from: number; to: number }> = [];
  let activeFindIdx = -1;

  const langCompartment = new Compartment();
  const wordWrapCompartment = new Compartment();
  const readOnlyCompartment = new Compartment();
  const lintCompartment = new Compartment();
  const nestedJsonCompartment = new Compartment();

  const filteredDefaultKeymap = defaultKeymap.filter(
    (b) => !b.key || !BUBBLED_GLOBAL_KEYS.has(b.key)
  );

  function countDiagnostics(): { errors: number; warnings: number } {
    let errors = 0;
    let warnings = 0;
    for (const d of lastDiagnostics) {
      if (d.severity === "warning") warnings++;
      else errors++;
    }
    return { errors, warnings };
  }

  function isLargeDoc(state: EditorState): boolean {
    return state.doc.length > LARGE_FILE_THRESHOLD;
  }

  function buildStats(state: EditorState): TextStats {
    const { doc, selection } = state;
    const head = selection.main.head;
    const lineInfo = doc.lineAt(head);
    const { errors, warnings } = countDiagnostics();
    return {
      lang: currentLang,
      eol: currentEol,
      readOnly: currentReadOnly,
      lines: doc.lines,
      chars: doc.length,
      bytes: cachedBytes,
      cursorLine: lineInfo.number,
      cursorCol: head - lineInfo.from + 1,
      selectionChars: Math.abs(selection.main.to - selection.main.from),
      diagnosticsCount: lastDiagnostics.length,
      errorCount: errors,
      warningCount: warnings,
      largeFile: isLargeDoc(state),
    };
  }

  function buildToolbarState(state: EditorState): TextToolbarState {
    const meta = TEXT_FORMATS[currentLang];
    const largeFile = isLargeDoc(state);
    const { errors, warnings } = countDiagnostics();
    const firstError =
      lastDiagnostics.find((d) => d.severity === "error") ??
      lastDiagnostics[0] ??
      null;
    return {
      lang: currentLang,
      wordWrap: currentWordWrap,
      readOnly: currentReadOnly,
      canFormat: meta.canFormat && !currentReadOnly,
      canMinify: meta.canMinify && !currentReadOnly,
      canLint: meta.canLint && !largeFile,
      largeFile,
      canUndo: undoDepth(state) > 0 && !currentReadOnly,
      canRedo: redoDepth(state) > 0 && !currentReadOnly,
      errorCount: errors,
      warningCount: warnings,
      firstError,
      nestedJsonCount: lastNestedEntries.length,
    };
  }

  function emitStats(): void {
    if (destroyed) return;
    opts.onStats?.(buildStats(view.state));
  }

  function emitState(): void {
    if (destroyed) return;
    opts.onStateChange?.(buildToolbarState(view.state));
  }

  function emitOutlineNow(): void {
    if (destroyed) return;
    lastOutline = extractTextOutline(view.state.doc.toString(), currentLang);
    opts.onOutlineChange?.(lastOutline);
  }

  function scheduleOutline(): void {
    window.clearTimeout(outlineTimer);
    outlineTimer = window.setTimeout(() => {
      outlineTimer = 0;
      emitOutlineNow();
    }, OUTLINE_DEBOUNCE_MS);
  }

  function runLint(targetView: EditorView): Diagnostic[] {
    if (destroyed) return [];
    const text = targetView.state.doc.toString();
    const large = targetView.state.doc.length > LARGE_FILE_THRESHOLD;
    if (large || !TEXT_FORMATS[currentLang].canLint) {
      if (lastDiagnostics.length > 0) {
        lastDiagnostics = [];
        opts.onDiagnostics?.([]);
        emitStats();
        emitState();
      }
      return [];
    }
    const diags = validateText(text, currentLang);
    lastDiagnostics = diags;
    opts.onDiagnostics?.(diags);
    emitStats();
    emitState();
    return diags.map((d) => ({
      from: d.from,
      to: d.to,
      severity: d.severity,
      message: d.message,
    }));
  }

  function lintExtensionFor(lang: TextLang, largeFile: boolean): Extension {
    if (largeFile || !TEXT_FORMATS[lang].canLint) return [];
    return [lintGutter(), linter(runLint, { delay: 300 })];
  }

  function nestedJsonExtensionFor(lang: TextLang): Extension {
    if (lang !== "json" && lang !== "jsonl") {
      return [];
    }
    return createNestedJsonExtension({
      enabled: true,
      lang,
      onEntriesChange: (entries) => {
        lastNestedEntries = entries;
        if (!destroyed) {
          opts.onNestedJsonChange?.(entries);
          emitState();
        }
      },
      onOpenEntry: (entry) => {
        if (!destroyed) opts.onOpenNestedJson?.(entry);
      },
      onOpenNodeAtCursor: () => {
        if (destroyed || !opts.onOpenNodeAtCursor) return;
        const text = view.state.doc.toString();
        if (text.length > NESTED_JSON_SCAN_LIMIT) return;
        const hit = findJsonNodeAtOffset(
          text,
          view.state.selection.main.head,
          lang
        );
        if (hit) opts.onOpenNodeAtCursor(hit);
      },
    });
  }

  const view = new EditorView({
    parent: root,
    state: EditorState.create({
      doc: initialText,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        foldGutter(),
        bracketMatching(),
        indentOnInput(),
        syntaxHighlighting(pageyHighlightStyle),
        pageyTheme,
        findHighlightField,
        keymap.of([
          indentWithTab,
          ...filteredDefaultKeymap,
          ...historyKeymap,
          ...foldKeymap,
        ]),
        langCompartment.of(languageExtensionFor(currentLang)),
        wordWrapCompartment.of(wordWrapExtensionFor(currentWordWrap)),
        readOnlyCompartment.of(readOnlyExtensionFor(currentReadOnly)),
        lintCompartment.of(lintExtensionFor(currentLang, wasLargeFile)),
        nestedJsonCompartment.of(nestedJsonExtensionFor(currentLang)),
        EditorView.domEventHandlers({
          contextmenu(e) {
            opts.onContextMenu?.(e);
          },
        }),
        EditorView.updateListener.of((update: ViewUpdate) => {
          if (destroyed) return;
          if (update.docChanged) {
            cachedBytes = computeUtf8Bytes(update.state.doc.toString());
            const nowLarge = isLargeDoc(update.state);
            if (nowLarge !== wasLargeFile) {
              wasLargeFile = nowLarge;
              update.view.dispatch({
                effects: lintCompartment.reconfigure(
                  lintExtensionFor(currentLang, nowLarge)
                ),
              });
            }
            if (!suppressMutate) {
              opts.onMutate?.();
            }
            scheduleOutline();
          }
          if (update.docChanged || update.selectionSet) {
            emitStats();
            emitState();
          }
        }),
      ],
    }),
  });

  // Initial emissions
  emitOutlineNow();
  emitStats();
  emitState();

  function refreshLintIfEnabled(): void {
    if (!wasLargeFile && TEXT_FORMATS[currentLang].canLint) {
      lastDiagnostics = validateText(view.state.doc.toString(), currentLang);
      opts.onDiagnostics?.(lastDiagnostics);
      forceLinting(view);
    } else {
      lastDiagnostics = [];
      opts.onDiagnostics?.([]);
    }
  }

  function applyFindMatches(
    matches: Array<{ from: number; to: number }>,
    activeIdx: number
  ): void {
    findMatches = matches;
    activeFindIdx = activeIdx;
    view.dispatch({
      effects: setFindHighlights.of({ matches, activeIdx }),
    });
  }

  return {
    collect(): string {
      return view.state.doc.toString();
    },

    getText(): string {
      return view.state.doc.toString();
    },

    setText(text: string, setOpts?: { silent?: boolean }): void {
      if (destroyed) return;
      cachedBytes = computeUtf8Bytes(text);
      const nowLarge = text.length > LARGE_FILE_THRESHOLD;
      const effects: StateEffect<unknown>[] = [];
      if (nowLarge !== wasLargeFile) {
        wasLargeFile = nowLarge;
        effects.push(
          lintCompartment.reconfigure(lintExtensionFor(currentLang, nowLarge))
        );
      }
      const prevSuppress = suppressMutate;
      if (setOpts?.silent) suppressMutate = true;
      try {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
          effects,
        });
      } finally {
        suppressMutate = prevSuppress;
      }
      emitOutlineNow();
      refreshLintIfEnabled();
      emitStats();
      emitState();
    },

    getLang(): TextLang {
      return currentLang;
    },

    setLang(lang: TextLang): void {
      if (destroyed || lang === currentLang) return;
      currentLang = lang;
      lastDiagnostics = [];
      if (lang !== "json" && lang !== "jsonl") {
        lastNestedEntries = [];
        opts.onNestedJsonChange?.([]);
      }
      view.dispatch({
        effects: [
          langCompartment.reconfigure(languageExtensionFor(lang)),
          lintCompartment.reconfigure(lintExtensionFor(lang, wasLargeFile)),
          nestedJsonCompartment.reconfigure(nestedJsonExtensionFor(lang)),
        ],
      });
      emitOutlineNow();
      refreshLintIfEnabled();
      emitStats();
      emitState();
    },

    getWordWrap(): boolean {
      return currentWordWrap;
    },

    setWordWrap(on: boolean): void {
      if (destroyed || on === currentWordWrap) return;
      currentWordWrap = on;
      view.dispatch({
        effects: wordWrapCompartment.reconfigure(wordWrapExtensionFor(on)),
      });
      emitState();
    },

    toggleWordWrap(): boolean {
      this.setWordWrap(!currentWordWrap);
      return currentWordWrap;
    },

    isReadOnly(): boolean {
      return currentReadOnly;
    },

    setReadOnly(on: boolean): void {
      if (destroyed || on === currentReadOnly) return;
      currentReadOnly = on;
      view.dispatch({
        effects: readOnlyCompartment.reconfigure(readOnlyExtensionFor(on)),
      });
      emitStats();
      emitState();
    },

    format(
      mode: "pretty" | "minify" = "pretty"
    ): { ok: true } | { ok: false; error: string } {
      if (destroyed) return { ok: false, error: "编辑器已销毁" };
      if (currentReadOnly) return { ok: false, error: "只读模式下无法格式化" };
      const res = formatText(view.state.doc.toString(), currentLang, mode);
      if (!res.ok) return res;
      const cur = view.state.doc.toString();
      if (res.text !== cur) {
        view.dispatch({
          changes: { from: 0, to: cur.length, insert: res.text },
        });
      }
      return { ok: true };
    },

    validate(): TextDiagnostic[] {
      if (destroyed) return [];
      const diags = validateText(view.state.doc.toString(), currentLang);
      lastDiagnostics = diags;
      opts.onDiagnostics?.(diags);
      emitStats();
      emitState();
      return diags;
    },

    getStats(): TextStats {
      return buildStats(view.state);
    },

    getState(): TextToolbarState {
      return buildToolbarState(view.state);
    },

    getOutline(): OutlineItem[] {
      return lastOutline;
    },

    getNestedJsonEntries(): NestedJsonEntry[] {
      return lastNestedEntries;
    },

    findJsonNodeAt(pos?: number): JsonNodeHit | null {
      if (destroyed) return null;
      if (currentLang !== "json" && currentLang !== "jsonl") return null;
      const text = view.state.doc.toString();
      if (text.length > NESTED_JSON_SCAN_LIMIT) return null;
      const offset =
        typeof pos === "number" ? pos : view.state.selection.main.head;
      return findJsonNodeAtOffset(text, offset, currentLang);
    },

    posAtCoords(coords: { x: number; y: number }): number | null {
      if (destroyed) return null;
      return view.posAtCoords(coords);
    },

    replaceRange(from: number, to: number, insert: string): void {
      if (destroyed || currentReadOnly) return;
      const docLen = view.state.doc.length;
      const clampedFrom = Math.max(0, Math.min(from, docLen));
      const clampedTo = Math.max(clampedFrom, Math.min(to, docLen));
      view.dispatch({
        changes: { from: clampedFrom, to: clampedTo, insert },
        effects: EditorView.scrollIntoView(clampedFrom, { y: "center" }),
      });
    },

    appendText(snippet: string): { undo: () => void } | null {
      if (destroyed || currentReadOnly) return null;
      const cur = view.state.doc.toString();
      const docLen = view.state.doc.length;
      const next =
        cur.trim().length === 0
          ? snippet
          : `${cur.replace(/[ \t\r\n]+$/, "")}\n\n${snippet}`;
      let from = 0;
      const minLen = Math.min(cur.length, next.length);
      while (from < minLen && cur.charCodeAt(from) === next.charCodeAt(from)) {
        from++;
      }
      view.dispatch({
        changes: { from, to: docLen, insert: next.slice(from) },
        effects: EditorView.scrollIntoView(next.length),
      });
      return {
        undo: () => {
          if (destroyed || currentReadOnly) return;
          if (view.state.doc.toString() === next) {
            view.dispatch({
              changes: { from, to: next.length, insert: cur.slice(from) },
            });
          }
        },
      };
    },

    scrollToOffset(pos: number): void {
      if (destroyed) return;
      const clamped = Math.max(0, Math.min(pos, view.state.doc.length));
      view.dispatch({
        selection: { anchor: clamped },
        effects: EditorView.scrollIntoView(clamped, { y: "center" }),
      });
      view.focus();
    },

    scrollToLine(line: number): void {
      if (destroyed) return;
      const clamped = Math.max(1, Math.min(line, view.state.doc.lines));
      const lineObj = view.state.doc.line(clamped);
      view.dispatch({
        selection: { anchor: lineObj.from },
        effects: EditorView.scrollIntoView(lineObj.from, { y: "center" }),
      });
      view.focus();
    },

    scrollToBlock(line: number): void {
      this.scrollToLine(line);
    },

    getScrollTop(): number {
      return destroyed ? 0 : view.scrollDOM.scrollTop;
    },

    setScrollTop(top: number): void {
      if (destroyed) return;
      view.scrollDOM.scrollTop = Math.max(0, top);
    },

    foldAll(): void {
      if (destroyed) return;
      foldAll(view);
    },

    unfoldAll(): void {
      if (destroyed) return;
      unfoldAll(view);
    },

    undo(): void {
      if (destroyed || currentReadOnly) return;
      undo(view);
    },

    redo(): void {
      if (destroyed || currentReadOnly) return;
      redo(view);
    },

    selectAll(): void {
      if (destroyed) return;
      selectAll(view);
    },

    getSelection(): string {
      if (destroyed) return "";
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

    replaceSelection(text: string): void {
      if (destroyed || currentReadOnly) return;
      view.dispatch(view.state.replaceSelection(text));
      view.focus();
    },

    focus(): void {
      if (destroyed) return;
      view.focus();
    },

    find(query: string, matchCase: boolean): number {
      if (destroyed) return 0;
      findQuery = query;
      findMatchCase = matchCase;
      if (!query) {
        applyFindMatches([], -1);
        return 0;
      }
      const matches = findAllMatches(
        view.state.doc.toString(),
        query,
        matchCase
      );
      applyFindMatches(matches, matches.length > 0 ? 0 : -1);
      return matches.length;
    },

    goto(index: number): void {
      if (destroyed || findMatches.length === 0) return;
      const clamped = Math.max(0, Math.min(index, findMatches.length - 1));
      const m = findMatches[clamped];
      if (!m || m.to > view.state.doc.length) return;
      activeFindIdx = clamped;
      view.dispatch({
        selection: { anchor: m.from, head: m.to },
        effects: [
          setFindHighlights.of({ matches: findMatches, activeIdx: clamped }),
          EditorView.scrollIntoView(m.from, { y: "center" }),
        ],
      });
    },

    replace(index: number, replacement: string): number {
      if (destroyed || currentReadOnly) return findMatches.length;
      const m = findMatches[index];
      if (!m || m.to > view.state.doc.length) return findMatches.length;
      view.dispatch({
        changes: { from: m.from, to: m.to, insert: replacement },
      });
      return this.find(findQuery, findMatchCase);
    },

    replaceAll(replacement: string): number {
      if (destroyed || currentReadOnly || findMatches.length === 0) return 0;
      const docLen = view.state.doc.length;
      const valid = findMatches.filter((m) => m.to <= docLen);
      if (valid.length === 0) return 0;
      const count = valid.length;
      view.dispatch({
        changes: valid.map((m) => ({
          from: m.from,
          to: m.to,
          insert: replacement,
        })),
      });
      this.clear();
      return count;
    },

    clear(): void {
      if (destroyed) return;
      findQuery = "";
      findMatches = [];
      activeFindIdx = -1;
      view.dispatch({
        effects: setFindHighlights.of({ matches: [], activeIdx: -1 }),
      });
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      window.clearTimeout(outlineTimer);
      outlineTimer = 0;
      view.destroy();
      root.remove();
    },
  };
}
