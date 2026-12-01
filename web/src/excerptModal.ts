import {
  formatExcerptForTarget,
  type ExcerptPayload,
  type ExcerptTarget,
  type WritableExcerptKind,
} from "./excerpt";
import { badgeKind, iconForBadgeKind } from "./recent";
import { ICONS, mountModal } from "./ui";
import { formatWebUrlHost } from "./webDocs";

export interface ExcerptBookUpdateResult {
  targets: ExcerptTarget[];
  hasCustomBook: boolean;
}

export interface OpenExcerptModalOpts {
  payload: ExcerptPayload;
  targets: ExcerptTarget[];
  plainText: boolean;
  hasCustomBook: boolean;
  onSelectTarget: (
    target: ExcerptTarget,
    plainText: boolean,
    payload: ExcerptPayload
  ) => void | Promise<void>;
  onCreateNew: (
    kind: WritableExcerptKind,
    plainText: boolean,
    payload: ExcerptPayload
  ) => void | Promise<void>;
  onTogglePlainText: (nextPlain: boolean) => void | Promise<void>;
  onReadClipboard?: () => Promise<ExcerptPayload | null>;
  onPickExistingExcerptBook?: () => Promise<ExcerptBookUpdateResult | null>;
  onChangeExcerptBook?: () => Promise<ExcerptBookUpdateResult | null>;
  onResetExcerptBook?: () => Promise<ExcerptBookUpdateResult | null>;
  onClose?: () => void;
}

function setHidden(el: HTMLElement, hidden: boolean): void {
  el.classList.toggle("hidden", hidden);
  el.hidden = hidden;
}

function iconForWritableKind(kind: WritableExcerptKind): string {
  if (kind === "md") return ICONS.md;
  if (kind === "docx") return ICONS.doc;
  return ICONS.codeFile;
}

function sourceDisplay(payload: ExcerptPayload): {
  icon: string;
  label: string;
  title: string;
} {
  if (payload.source.kind === "web") {
    const label =
      payload.source.title.trim() ||
      formatWebUrlHost(payload.source.url) ||
      payload.source.url ||
      "网页";
    return {
      icon: ICONS.globe,
      label,
      title: payload.source.url,
    };
  }
  const kind = badgeKind(payload.source.docKind, payload.source.name);
  return {
    icon: iconForBadgeKind(kind),
    label: payload.source.name,
    title: payload.source.path || payload.source.name,
  };
}

function formatPreviewString(
  payload: ExcerptPayload,
  kind: WritableExcerptKind,
  plainText: boolean
): string {
  const formatted = formatExcerptForTarget(payload, kind, { plainText });
  if (formatted.markdown !== undefined) return formatted.markdown;
  if (formatted.text !== undefined) return formatted.text;
  if (formatted.blocks) {
    return formatted.blocks.map((b) => b.text ?? "").join("\n");
  }
  return payload.text;
}

function badgeClassForTarget(target: ExcerptTarget): string {
  if (target.isOppositeSplit) return "excerpt-badge is-split";
  if (target.isDefaultBook || target.kind === "default-book") {
    return "excerpt-badge is-book";
  }
  if (target.kind === "tab") return "excerpt-badge is-open";
  return "excerpt-badge";
}

export function openExcerptModal(opts: OpenExcerptModalOpts): void {
  let payload: ExcerptPayload = opts.payload;
  let targets: ExcerptTarget[] = [...opts.targets];
  let plainText = opts.plainText;
  let hasCustomBook = opts.hasCustomBook;
  let query = "";
  let selectedIdx = 0;
  let readingClipboard = false;
  let bookBusy = false;
  let filteredTargets: ExcerptTarget[] = [];
  let rowEls: HTMLElement[] = [];
  let modal: { close: () => void } | null = null;

  const hasText = (): boolean => payload.text.trim().length > 0;

  const card = document.createElement("div");
  card.className = "modal-card excerpt-modal";

  /* ---- Header ---- */
  const head = document.createElement("div");
  head.className = "modal-head excerpt-head";

  const headLeft = document.createElement("div");
  headLeft.className = "excerpt-head-left";

  const title = document.createElement("h3");
  title.className = "modal-title";
  title.id = "excerpt-modal-title";
  title.textContent = "摘抄到文档";

  const sourceInfo = sourceDisplay(payload);
  const sourcePill = document.createElement("span");
  sourcePill.className = "excerpt-source-pill";
  sourcePill.title = sourceInfo.title;
  const sourceIcon = document.createElement("span");
  sourceIcon.className = "excerpt-source-icon";
  sourceIcon.innerHTML = sourceInfo.icon;
  const sourceLabel = document.createElement("span");
  sourceLabel.className = "excerpt-source-label";
  sourceLabel.textContent = sourceInfo.label;
  sourcePill.append(sourceIcon, sourceLabel);

  headLeft.append(title, sourcePill);

  const headRight = document.createElement("div");
  headRight.className = "excerpt-head-right";

  const segGroup = document.createElement("div");
  segGroup.className = "excerpt-seg";
  segGroup.setAttribute("role", "group");
  segGroup.setAttribute("aria-label", "摘抄格式");

  const withSourceBtn = document.createElement("button");
  withSourceBtn.type = "button";
  withSourceBtn.className = "excerpt-seg-btn";
  withSourceBtn.textContent = "附带出处";

  const plainBtn = document.createElement("button");
  plainBtn.type = "button";
  plainBtn.className = "excerpt-seg-btn";
  plainBtn.textContent = "仅纯文本";

  segGroup.append(withSourceBtn, plainBtn);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "modal-close";
  closeBtn.setAttribute("aria-label", "关闭");
  closeBtn.innerHTML = ICONS.close;

  headRight.append(segGroup, closeBtn);
  head.append(headLeft, headRight);

  /* ---- Preview ---- */
  const previewBox = document.createElement("div");
  previewBox.className = "excerpt-preview";

  const previewTextEl = document.createElement("pre");
  previewTextEl.className = "excerpt-preview-text";

  const emptyBox = document.createElement("div");
  emptyBox.className = "excerpt-preview-empty";

  const emptyMsg = document.createElement("span");
  emptyMsg.className = "excerpt-preview-empty-msg";
  emptyMsg.textContent = "未检测到网页选中文本（部分在线文档画布会拦截选区）";

  const clipBtn = document.createElement("button");
  clipBtn.type = "button";
  clipBtn.className = "modal-btn excerpt-clip-btn";
  clipBtn.textContent = "从剪贴板读取";
  emptyBox.append(emptyMsg, clipBtn);

  previewBox.append(previewTextEl, emptyBox);

  /* ---- Search ---- */
  const searchWrap = document.createElement("div");
  searchWrap.className = "excerpt-search";

  const searchIcon = document.createElement("span");
  searchIcon.className = "excerpt-search-icon";
  searchIcon.innerHTML = ICONS.search;

  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "excerpt-search-input";
  searchInput.placeholder = "搜索目标文档或路径…";
  searchInput.setAttribute("aria-label", "搜索目标文档");
  searchInput.autocomplete = "off";
  searchInput.spellcheck = false;

  const searchClearBtn = document.createElement("button");
  searchClearBtn.type = "button";
  searchClearBtn.className = "excerpt-search-clear";
  searchClearBtn.setAttribute("aria-label", "清除搜索");
  searchClearBtn.innerHTML = ICONS.close;

  searchWrap.append(searchIcon, searchInput, searchClearBtn);

  /* ---- Target List ---- */
  const listEl = document.createElement("div");
  listEl.className = "excerpt-target-list";
  listEl.setAttribute("role", "listbox");
  listEl.setAttribute("aria-label", "摘抄目标");

  /* ---- Footer ---- */
  const footer = document.createElement("div");
  footer.className = "excerpt-footer";

  const hintEl = document.createElement("span");
  hintEl.className = "excerpt-hint";
  hintEl.textContent = "↑↓ 选择 · Enter 写入";

  const createGroup = document.createElement("div");
  createGroup.className = "excerpt-create-actions";

  const createMdBtn = document.createElement("button");
  createMdBtn.type = "button";
  createMdBtn.className = "modal-btn primary excerpt-create-btn";
  createMdBtn.textContent = "新建 Markdown";

  const createDocxBtn = document.createElement("button");
  createDocxBtn.type = "button";
  createDocxBtn.className = "modal-btn excerpt-create-btn";
  createDocxBtn.textContent = "新建 Word";

  const createTxtBtn = document.createElement("button");
  createTxtBtn.type = "button";
  createTxtBtn.className = "modal-btn excerpt-create-btn";
  createTxtBtn.textContent = "新建纯文本";

  createGroup.append(createTxtBtn, createDocxBtn, createMdBtn);
  footer.append(hintEl, createGroup);

  card.append(head, previewBox, searchWrap, listEl, footer);

  const syncFormatToggle = (): void => {
    withSourceBtn.classList.toggle("is-active", !plainText);
    withSourceBtn.setAttribute("aria-pressed", String(!plainText));
    plainBtn.classList.toggle("is-active", plainText);
    plainBtn.setAttribute("aria-pressed", String(plainText));
  };

  const renderPreview = (): void => {
    const ready = hasText();
    setHidden(previewTextEl, !ready);
    setHidden(emptyBox, ready);
    clipBtn.hidden = !opts.onReadClipboard;
    clipBtn.disabled = readingClipboard;
    clipBtn.textContent = readingClipboard ? "读取中…" : "从剪贴板读取";

    if (ready) {
      const activeTarget = filteredTargets[selectedIdx];
      const previewKind: WritableExcerptKind = activeTarget?.docKind ?? "md";
      previewTextEl.textContent = formatPreviewString(payload, previewKind, plainText);
    }

    createMdBtn.disabled = !ready;
    createDocxBtn.disabled = !ready;
    createTxtBtn.disabled = !ready;
  };

  const computeFiltered = (): ExcerptTarget[] => {
    const q = query.trim().toLowerCase();
    if (!q) return targets;
    return targets.filter((t) => {
      const hay = [t.label, t.subtitle ?? "", t.path ?? "", t.badge ?? "", t.docKind]
        .join("\n")
        .toLowerCase();
      return hay.includes(q);
    });
  };

  const updateSelected = (nextIdx: number, scroll: boolean): void => {
    if (rowEls.length === 0) {
      selectedIdx = 0;
      return;
    }
    selectedIdx = ((nextIdx % rowEls.length) + rowEls.length) % rowEls.length;
    rowEls.forEach((el, i) => {
      const active = i === selectedIdx;
      el.classList.toggle("is-selected", active);
      el.setAttribute("aria-selected", String(active));
    });
    if (scroll) {
      rowEls[selectedIdx]?.scrollIntoView({ block: "nearest" });
    }
    renderPreview();
  };

  const submitTarget = (target: ExcerptTarget): void => {
    if (!hasText()) return;
    modal?.close();
    void opts.onSelectTarget(target, plainText, payload);
  };

  const submitCreate = (kind: WritableExcerptKind): void => {
    if (!hasText()) return;
    modal?.close();
    void opts.onCreateNew(kind, plainText, payload);
  };

  const renderTargets = (): void => {
    setHidden(searchClearBtn, query === "");
    filteredTargets = computeFiltered();
    if (selectedIdx >= filteredTargets.length) {
      selectedIdx = Math.max(0, filteredTargets.length - 1);
    }

    listEl.innerHTML = "";
    rowEls = [];
    const ready = hasText();

    if (filteredTargets.length === 0) {
      const empty = document.createElement("div");
      empty.className = "excerpt-target-empty";
      empty.textContent =
        targets.length === 0
          ? "暂无已打开或最近可写入文档，可直接点击下方按钮新建"
          : "未找到匹配的目标文档";
      listEl.appendChild(empty);
      renderPreview();
      return;
    }

    filteredTargets.forEach((target, idx) => {
      const row = document.createElement("div");
      row.className =
        "excerpt-target-row" +
        (idx === selectedIdx ? " is-selected" : "") +
        (!ready ? " is-disabled" : "");
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(idx === selectedIdx));
      row.setAttribute("aria-disabled", String(!ready));
      row.tabIndex = ready ? 0 : -1;

      const iconEl = document.createElement("span");
      iconEl.className = `excerpt-target-icon kind-${target.docKind}`;
      iconEl.innerHTML = iconForWritableKind(target.docKind);

      const infoEl = document.createElement("div");
      infoEl.className = "excerpt-target-info";

      const topRow = document.createElement("div");
      topRow.className = "excerpt-target-top";

      const nameEl = document.createElement("span");
      nameEl.className = "excerpt-target-name";
      nameEl.textContent = target.label;
      topRow.appendChild(nameEl);

      if (target.badge) {
        const badgeEl = document.createElement("span");
        badgeEl.className = badgeClassForTarget(target);
        badgeEl.textContent = target.badge;
        topRow.appendChild(badgeEl);
      }

      const kindTag = document.createElement("span");
      kindTag.className = "excerpt-kind-tag";
      kindTag.textContent = target.docKind.toUpperCase();
      topRow.appendChild(kindTag);

      infoEl.appendChild(topRow);

      if (target.subtitle) {
        const subEl = document.createElement("div");
        subEl.className = "excerpt-target-sub";
        subEl.textContent = target.subtitle;
        if (target.path) subEl.title = target.path;
        infoEl.appendChild(subEl);
      }

      row.append(iconEl, infoEl);

      if (target.isDefaultBook || target.kind === "default-book") {
        const actionsWrap = document.createElement("div");
        actionsWrap.className = "excerpt-row-actions";

        const makeRowActionBtn = (
          label: string,
          titleText: string,
          action: () => Promise<ExcerptBookUpdateResult | null>
        ): HTMLButtonElement => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "excerpt-row-action";
          btn.textContent = label;
          btn.title = titleText;
          btn.disabled = bookBusy;
          btn.onmousedown = (e) => e.stopPropagation();
          btn.onkeydown = (e) => {
            if (e.key === "Enter" || e.key === " ") e.stopPropagation();
          };
          btn.onclick = async (e) => {
            e.stopPropagation();
            if (bookBusy) return;
            bookBusy = true;
            for (const el of Array.from(actionsWrap.querySelectorAll("button"))) {
              el.disabled = true;
            }
            let updated = false;
            try {
              const res = await action();
              if (res && card.isConnected) {
                targets = [...res.targets];
                hasCustomBook = res.hasCustomBook;
                updated = true;
              }
            } finally {
              bookBusy = false;
              if (card.isConnected) {
                if (updated) {
                  renderTargets();
                } else {
                  for (const el of Array.from(actionsWrap.querySelectorAll("button"))) {
                    el.disabled = false;
                  }
                }
              }
            }
          };
          return btn;
        };

        if (opts.onPickExistingExcerptBook) {
          actionsWrap.appendChild(
            makeRowActionBtn(
              "选择…",
              "选择已有文档作为默认摘抄本",
              opts.onPickExistingExcerptBook
            )
          );
        }

        if (opts.onChangeExcerptBook) {
          const changeLabel = opts.onPickExistingExcerptBook ? "新建…" : "更改…";
          actionsWrap.appendChild(
            makeRowActionBtn(
              changeLabel,
              "指定新的默认摘抄本保存位置",
              opts.onChangeExcerptBook
            )
          );
        }

        if (hasCustomBook && opts.onResetExcerptBook) {
          actionsWrap.appendChild(
            makeRowActionBtn(
              "重置",
              "恢复默认摘抄本位置",
              opts.onResetExcerptBook
            )
          );
        }

        if (actionsWrap.childElementCount > 0) {
          row.appendChild(actionsWrap);
        }
      }

      row.onmouseenter = () => {
        if (selectedIdx !== idx) updateSelected(idx, false);
      };
      row.onclick = () => submitTarget(target);
      row.onkeydown = (e) => {
        if (e.key === " ") {
          e.preventDefault();
          submitTarget(target);
        }
      };

      listEl.appendChild(row);
      rowEls.push(row);
    });

    renderPreview();
  };

  const setPlainText = (nextPlain: boolean): void => {
    if (plainText === nextPlain) return;
    plainText = nextPlain;
    syncFormatToggle();
    renderPreview();
    void opts.onTogglePlainText(nextPlain);
  };

  withSourceBtn.onclick = () => setPlainText(false);
  plainBtn.onclick = () => setPlainText(true);

  clipBtn.onclick = async () => {
    if (readingClipboard || !opts.onReadClipboard) return;
    readingClipboard = true;
    renderPreview();
    try {
      const nextPayload = await opts.onReadClipboard();
      if (!card.isConnected) return;
      if (nextPayload && nextPayload.text.trim().length > 0) {
        payload = nextPayload;
        const nextSource = sourceDisplay(payload);
        sourcePill.title = nextSource.title;
        sourceIcon.innerHTML = nextSource.icon;
        sourceLabel.textContent = nextSource.label;
      } else {
        emptyMsg.textContent = "剪贴板暂无可用文本，请先复制需要摘抄的内容后重试";
      }
    } finally {
      readingClipboard = false;
      if (card.isConnected) {
        renderTargets();
        if (hasText()) searchInput.focus();
      }
    }
  };

  searchInput.oninput = () => {
    query = searchInput.value;
    selectedIdx = 0;
    renderTargets();
  };

  searchClearBtn.onclick = () => {
    query = "";
    searchInput.value = "";
    selectedIdx = 0;
    renderTargets();
    searchInput.focus();
  };

  closeBtn.onclick = () => modal?.close();
  createMdBtn.onclick = () => submitCreate("md");
  createDocxBtn.onclick = () => submitCreate("docx");
  createTxtBtn.onclick = () => submitCreate("txt");

  modal = mountModal(card, {
    ariaLabel: "摘抄到文档",
    onClose: opts.onClose,
    onKey: (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (filteredTargets.length === 0) return;
        e.preventDefault();
        updateSelected(selectedIdx + (e.key === "ArrowDown" ? 1 : -1), true);
        return;
      }

      if (e.key === "Enter") {
        const active = document.activeElement;
        if (
          active instanceof Element &&
          active.closest(
            ".excerpt-row-actions, .excerpt-seg, .excerpt-clip-btn, .excerpt-create-actions, .modal-close, .excerpt-search-clear"
          )
        ) {
          return;
        }
        const target = filteredTargets[selectedIdx];
        if (!target || !hasText()) return;
        e.preventDefault();
        submitTarget(target);
      }
    },
  });

  syncFormatToggle();
  renderTargets();

  if (!hasText() && opts.onReadClipboard) {
    clipBtn.focus();
  } else {
    searchInput.focus();
  }
}
