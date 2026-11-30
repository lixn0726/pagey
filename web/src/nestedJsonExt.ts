import { type Extension, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  keymap,
} from "@codemirror/view";
import {
  type NestedJsonEntry,
  formatNestedBadgeSummary,
  scanNestedJsonStrings,
} from "./nestedJson";

export const NESTED_JSON_SCAN_LIMIT = 1_000_000;

class NestedJsonChipWidget extends WidgetType {
  constructor(
    readonly entry: NestedJsonEntry,
    readonly onOpen: (entry: NestedJsonEntry) => void
  ) {
    super();
  }

  eq(other: NestedJsonChipWidget): boolean {
    return (
      other.entry.id === this.entry.id &&
      other.entry.rawBytes === this.entry.rawBytes &&
      other.entry.itemCount === this.entry.itemCount &&
      other.entry.kind === this.entry.kind
    );
  }

  toDOM(): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cm-nested-json-chip";
    btn.title = `在右侧分栏展开 ${this.entry.path}（⌥Enter）`;

    const icon = document.createElement("span");
    icon.className = "cm-nested-json-chip-icon";
    icon.textContent = this.entry.kind === "array" ? "[ ]" : "{ }";

    const text = document.createElement("span");
    text.textContent = `展开 · ${formatNestedBadgeSummary(this.entry)}`;

    btn.append(icon, text);
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onOpen(this.entry);
    });
    return btn;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildNestedDecorations(
  entries: readonly NestedJsonEntry[],
  onOpen: (entry: NestedJsonEntry) => void
): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const entry of entries) {
    builder.add(
      entry.from,
      entry.from,
      Decoration.widget({
        widget: new NestedJsonChipWidget(entry, onOpen),
        side: -1,
      })
    );
  }
  return builder.finish();
}

export interface NestedJsonExtensionOpts {
  enabled: boolean;
  lang: "json" | "jsonl";
  onEntriesChange(entries: NestedJsonEntry[]): void;
  onOpenEntry(entry: NestedJsonEntry): void;
  onOpenNodeAtCursor(): void;
}

const NESTED_SCAN_DEBOUNCE_MS = 220;

export function createNestedJsonExtension(
  opts: NestedJsonExtensionOpts
): Extension {
  if (!opts.enabled) return [];

  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private timer = 0;

      constructor(readonly view: EditorView) {
        const entries = this.scanNow(view.state.doc.toString());
        this.decorations = buildNestedDecorations(entries, opts.onOpenEntry);
        opts.onEntriesChange(entries);
      }

      private scanNow(text: string): NestedJsonEntry[] {
        if (text.length > NESTED_JSON_SCAN_LIMIT) return [];
        return scanNestedJsonStrings(text, opts.lang);
      }

      update(update: ViewUpdate): void {
        if (!update.docChanged) return;
        if (this.decorations.size > 0) {
          this.decorations = this.decorations.map(update.changes);
        }
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => {
          this.timer = 0;
          const entries = this.scanNow(this.view.state.doc.toString());
          this.decorations = buildNestedDecorations(entries, opts.onOpenEntry);
          opts.onEntriesChange(entries);
          this.view.dispatch({});
        }, NESTED_SCAN_DEBOUNCE_MS);
      }

      destroy(): void {
        window.clearTimeout(this.timer);
      }
    },
    {
      decorations: (v) => v.decorations,
    }
  );

  return [
    plugin,
    keymap.of([
      {
        key: "Alt-Enter",
        run: () => {
          opts.onOpenNodeAtCursor();
          return true;
        },
      },
    ]),
  ];
}
