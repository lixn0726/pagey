import {
  DEFAULT_NEW_FORMAT,
  DOC_FORMATS,
  getDocFormat,
  type NewDocFormat,
} from "./docFormats";
import { ICONS, mountModal } from "./ui";

export function openNewDocModal(opts: {
  defaultFormat?: NewDocFormat;
  onCreate: (fmt: NewDocFormat) => void;
}): void {
  let selected: NewDocFormat = opts.defaultFormat ?? DEFAULT_NEW_FORMAT;

  const card = document.createElement("div");
  card.className = "modal-card new-doc-card";

  const head = document.createElement("div");
  head.className = "new-doc-head";

  const headText = document.createElement("div");
  headText.className = "new-doc-head-text";

  const title = document.createElement("h3");
  title.className = "new-doc-title";
  title.textContent = "新建文件";

  const sub = document.createElement("p");
  sub.className = "new-doc-sub";
  sub.textContent = "选择要创建的文档格式";
  headText.append(title, sub);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "new-doc-close modal-close";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.innerHTML = ICONS.close;
  head.append(headText, closeBtn);

  const grid = document.createElement("div");
  grid.className = "new-doc-grid";
  grid.setAttribute("role", "radiogroup");
  grid.setAttribute("aria-label", "文档格式");

  const tileByFmt = new Map<NewDocFormat, HTMLButtonElement>();
  let modal: { close: () => void } | null = null;

  const confirm = (fmt: NewDocFormat = selected): void => {
    modal?.close();
    opts.onCreate(fmt);
  };

  for (const spec of DOC_FORMATS) {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "new-doc-tile";
    tile.setAttribute("role", "radio");
    tile.dataset.fmt = spec.id;

    const icon = document.createElement("span");
    icon.className = "new-doc-tile-icon";
    icon.innerHTML = ICONS[spec.iconKey];

    const body = document.createElement("span");
    body.className = "new-doc-tile-body";

    const top = document.createElement("span");
    top.className = "new-doc-tile-top";

    const name = document.createElement("span");
    name.className = "new-doc-tile-name";
    name.textContent = spec.title;

    const ext = document.createElement("span");
    ext.className = "new-doc-tile-ext";
    ext.textContent = spec.ext;
    top.append(name, ext);

    const desc = document.createElement("span");
    desc.className = "new-doc-tile-desc";
    desc.textContent = spec.shortDesc;
    body.append(top, desc);

    const check = document.createElement("span");
    check.className = "new-doc-tile-check";
    check.innerHTML = ICONS.check;

    tile.append(icon, body, check);

    tile.onclick = () => {
      selected = spec.id;
      syncSelection(false);
    };
    tile.ondblclick = () => {
      selected = spec.id;
      syncSelection(false);
      confirm(spec.id);
    };

    tileByFmt.set(spec.id, tile);
    grid.appendChild(tile);
  }

  const footer = document.createElement("div");
  footer.className = "new-doc-footer";

  const hint = document.createElement("span");
  hint.className = "new-doc-hint";
  hint.textContent = "默认 Markdown · 双击可直接创建";

  const actions = document.createElement("div");
  actions.className = "new-doc-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "modal-btn";
  cancelBtn.textContent = "取消";

  const confirmBtn = document.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.className = "modal-btn new-doc-confirm";

  actions.append(cancelBtn, confirmBtn);
  footer.append(hint, actions);
  card.append(head, grid, footer);

  const syncSelection = (focusTile = false): void => {
    card.dataset.selectedFmt = selected;
    for (const [fmt, tile] of tileByFmt) {
      const isSelected = fmt === selected;
      tile.classList.toggle("is-selected", isSelected);
      tile.setAttribute("aria-checked", isSelected ? "true" : "false");
      tile.tabIndex = isSelected ? 0 : -1;
    }
    const spec = getDocFormat(selected);
    confirmBtn.dataset.fmt = selected;
    confirmBtn.textContent = `新建 ${spec.title} (${spec.ext})`;
    if (focusTile) {
      tileByFmt.get(selected)?.focus();
    }
  };

  modal = mountModal(card, {
    ariaLabel: "新建文件",
    onKey: (e) => {
      if (e.isComposing) return;
      const active = document.activeElement;
      const inGrid = active instanceof Node && grid.contains(active);
      const onOutsideButton = !inGrid && active instanceof HTMLButtonElement;

      if (
        !onOutsideButton &&
        (e.key === "ArrowLeft" ||
          e.key === "ArrowRight" ||
          e.key === "ArrowUp" ||
          e.key === "ArrowDown")
      ) {
        e.preventDefault();
        const len = DOC_FORMATS.length;
        const idx = Math.max(
          0,
          DOC_FORMATS.findIndex((spec) => spec.id === selected)
        );
        let nextIdx = idx;
        if (e.key === "ArrowRight") {
          nextIdx = (idx + 1) % len;
        } else if (e.key === "ArrowLeft") {
          nextIdx = (idx - 1 + len) % len;
        } else if (e.key === "ArrowDown") {
          nextIdx = idx + 2 < len ? idx + 2 : idx % 2;
        } else if (e.key === "ArrowUp") {
          if (idx - 2 >= 0) {
            nextIdx = idx - 2;
          } else {
            const col = idx % 2;
            nextIdx = len - 1 - ((len - 1 - col) % 2);
          }
        }
        selected = DOC_FORMATS[nextIdx]!.id;
        syncSelection(true);
        return;
      }

      if (e.key === "Enter" && active !== cancelBtn && active !== closeBtn) {
        e.preventDefault();
        confirm();
      }
    },
  });

  closeBtn.onclick = () => modal?.close();
  cancelBtn.onclick = () => modal?.close();
  confirmBtn.onclick = () => confirm();

  syncSelection(true);
}
