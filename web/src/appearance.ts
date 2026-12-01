import * as api from "./api";
import type { Prefs, WebHistoryRetentionDays } from "./api";
import { effectiveExcerptBookPath } from "./excerpt";
import {
  ICONS,
  attachHoverMarquee,
  openPopover,
  toast,
  type HoverMarqueeHandle,
} from "./ui";

export interface AppearancePopoverOpts {
  getPrefs: () => Prefs;
  onUpdatePrefs: (
    patch: {
      uiFont?: string;
      monoFont?: string;
      mdWidth?: number;
      bgOpacity?: number;
      bgImageOpacity?: number;
      webHistoryRetentionDays?: WebHistoryRetentionDays;
      excerptPlainText?: boolean;
    },
    persist: boolean
  ) => void;
  onBgImageChanged: (prefs: Prefs) => void;
  onResetAll: () => Promise<void>;
  onPickExcerptBook?: () => Promise<void>;
  onSaveAsExcerptBook?: () => Promise<void>;
  onOpenExcerptBook?: () => Promise<void>;
  onResetExcerptBook?: () => Promise<void>;
  onClose?: () => void;
}

type FontField = "uiFont" | "monoFont";

const MAX_FONT_ITEMS = 220;
const MD_WIDTH_MIN = 40;
const MD_WIDTH_MAX = 100;
const MD_WIDTH_DEFAULT_PX = 1180;

let cachedFonts: string[] | null = null;
let inflightFonts: Promise<string[]> | null = null;

async function loadSystemFonts(): Promise<string[]> {
  if (cachedFonts && cachedFonts.length > 0) return cachedFonts;
  if (inflightFonts) return inflightFonts;
  inflightFonts = (async () => {
    try {
      const res = await api.listFonts();
      const list = Array.isArray(res.fonts) ? res.fonts : [];
      if (list.length > 0) cachedFonts = list;
      return list;
    } catch {
      return [];
    } finally {
      inflightFonts = null;
    }
  })();
  return inflightFonts;
}

function quoteCssFont(name: string): string {
  return name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function previewFontFamily(name: string, field: FontField): string {
  return `"${quoteCssFont(name)}", ${field === "monoFont" ? "monospace" : "sans-serif"}`;
}

function effectiveBgOpacity(prefs: Prefs): number {
  return prefs.bgOpacity && prefs.bgOpacity > 0
    ? Math.max(0.45, Math.min(1, prefs.bgOpacity))
    : 1;
}

function effectiveBgImageOpacity(prefs: Prefs): number {
  return prefs.bgImageOpacity && prefs.bgImageOpacity > 0
    ? Math.max(0.05, Math.min(1, prefs.bgImageOpacity))
    : 0.35;
}

function effectiveMdWidth(prefs: Prefs): number {
  if (!prefs.mdWidth || prefs.mdWidth <= 0) return 0;
  return Math.max(MD_WIDTH_MIN, Math.min(MD_WIDTH_MAX, Math.round(prefs.mdWidth)));
}

function defaultMdWidthSliderPos(): number {
  const mdRoot =
    document.querySelector<HTMLElement>(".editor-pane.active-pane .md-root:not(.md-split-mode)") ??
    document.querySelector<HTMLElement>(".md-root:not(.md-split-mode)");
  const refWidth =
    (mdRoot && mdRoot.clientWidth > 0 ? mdRoot.clientWidth : window.innerWidth) ||
    MD_WIDTH_DEFAULT_PX;
  return Math.max(
    MD_WIDTH_MIN,
    Math.min(MD_WIDTH_MAX, Math.round((MD_WIDTH_DEFAULT_PX / refWidth) * 100))
  );
}

function formatMdWidthLabel(pct: number): string {
  if (pct <= 0) return `默认 (${MD_WIDTH_DEFAULT_PX}px)`;
  if (pct >= MD_WIDTH_MAX) return "全宽 (100%)";
  return `${pct}%`;
}

export function openAppearancePopover(
  anchor: HTMLElement,
  opts: AppearancePopoverOpts
): void {
  let persistTimer = 0;
  let pendingPatch: { mdWidth?: number; bgOpacity?: number; bgImageOpacity?: number } | null = null;
  let openDrawerField: FontField | null = null;
  let drawerQuery = "";
  let fontsLoading = false;
  let fontList: string[] = cachedFonts ? [...cachedFonts] : [];
  let busy = false;

  const schedulePersist = (patch: {
    mdWidth?: number;
    bgOpacity?: number;
    bgImageOpacity?: number;
  }): void => {
    pendingPatch = { ...pendingPatch, ...patch };
    window.clearTimeout(persistTimer);
    persistTimer = window.setTimeout(() => {
      const toFlush = pendingPatch;
      pendingPatch = null;
      persistTimer = 0;
      if (toFlush) opts.onUpdatePrefs(toFlush, true);
    }, 120);
  };

  const clearPendingPersist = (): void => {
    window.clearTimeout(persistTimer);
    persistTimer = 0;
    pendingPatch = null;
  };

  const flushPersist = (extra?: {
    mdWidth?: number;
    bgOpacity?: number;
    bgImageOpacity?: number;
  }): void => {
    window.clearTimeout(persistTimer);
    persistTimer = 0;
    const merged =
      extra || pendingPatch ? { ...pendingPatch, ...extra } : null;
    pendingPatch = null;
    if (merged) opts.onUpdatePrefs(merged, true);
  };

  const pop = document.createElement("div");
  pop.className = "popover appear-popover";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "外观与字体");

  const adjustPopoverPosition = (): void => {
    if (!pop.isConnected) return;
    const vh = window.innerHeight;
    const pad = 8;
    const r = pop.getBoundingClientRect();
    if (r.bottom > vh - pad) {
      const nextTop = Math.max(pad, vh - pad - r.height);
      pop.style.top = `${Math.round(nextTop)}px`;
    }
  };

  /* ---- Header ---- */
  const headEl = document.createElement("div");
  headEl.className = "appear-head";

  const titleEl = document.createElement("span");
  titleEl.className = "appear-title";
  titleEl.textContent = "外观与字体";

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "appear-reset-btn";
  resetBtn.textContent = "恢复默认";

  headEl.append(titleEl, resetBtn);

  /* ---- Fonts section ---- */
  const fontSection = document.createElement("div");
  fontSection.className = "appear-section";

  const fontSecTitle = document.createElement("div");
  fontSecTitle.className = "appear-section-title";
  fontSecTitle.textContent = "字体";
  fontSection.appendChild(fontSecTitle);

  const drawerEl = document.createElement("div");
  drawerEl.className = "appear-font-drawer";

  const drawerSearch = document.createElement("input");
  drawerSearch.type = "search";
  drawerSearch.className = "appear-font-search";
  drawerSearch.placeholder = "搜索系统字体…";
  drawerSearch.spellcheck = false;
  drawerSearch.autocomplete = "off";
  drawerSearch.setAttribute("aria-label", "搜索系统字体");

  const drawerListEl = document.createElement("div");
  drawerListEl.className = "appear-font-list";

  drawerEl.append(drawerSearch, drawerListEl);

  interface FontRowRefs {
    field: FontField;
    block: HTMLElement;
    trigger: HTMLButtonElement;
    triggerLabel: HTMLElement;
    clearBtn: HTMLButtonElement;
  }

  const fontRows: Record<FontField, FontRowRefs> = {} as Record<
    FontField,
    FontRowRefs
  >;

  const closeDrawer = (): void => {
    if (!openDrawerField) return;
    fontRows[openDrawerField].trigger.setAttribute("aria-expanded", "false");
    openDrawerField = null;
    drawerQuery = "";
    drawerSearch.value = "";
    drawerEl.remove();
  };

  const selectFont = (field: FontField, value: string): void => {
    opts.onUpdatePrefs({ [field]: value }, true);
    closeDrawer();
    refreshControls();
  };

  const renderDrawerList = (): void => {
    if (!openDrawerField) return;
    const field = openDrawerField;
    const curVal = (opts.getPrefs()[field] ?? "").trim();
    const q = drawerQuery.trim().toLowerCase();

    drawerListEl.innerHTML = "";

    const makeFontItem = (label: string, value: string, isCustom: boolean): void => {
      const isActive = value === curVal;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "appear-font-item" + (isActive ? " active" : "");

      const nameEl = document.createElement("span");
      nameEl.className = "appear-font-item-name";
      nameEl.textContent = label;
      if (isCustom) {
        nameEl.style.fontFamily = previewFontFamily(value, field);
      }

      const checkEl = document.createElement("span");
      checkEl.className = "appear-font-item-check";
      if (isActive) checkEl.innerHTML = ICONS.check;

      btn.onclick = () => selectFont(field, value);
      btn.append(nameEl, checkEl);
      drawerListEl.appendChild(btn);
    };

    makeFontItem("跟随系统默认", "", false);

    if (fontsLoading && fontList.length === 0) {
      const loadingEl = document.createElement("div");
      loadingEl.className = "appear-font-hint";
      loadingEl.textContent = "加载中…";
      drawerListEl.appendChild(loadingEl);
      return;
    }

    const filtered = q
      ? fontList.filter((f) => f.toLowerCase().includes(q))
      : fontList;

    if (q && filtered.length === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "appear-font-hint";
      emptyEl.textContent = "未找到匹配字体";
      drawerListEl.appendChild(emptyEl);
      return;
    }

    const slice = filtered.slice(0, MAX_FONT_ITEMS);
    for (const font of slice) {
      makeFontItem(font, font, true);
    }

    if (filtered.length > MAX_FONT_ITEMS) {
      const moreEl = document.createElement("div");
      moreEl.className = "appear-font-hint";
      moreEl.textContent = `仅显示前 ${MAX_FONT_ITEMS} 项（共 ${filtered.length} 项匹配），请继续输入关键词筛选`;
      drawerListEl.appendChild(moreEl);
    }
  };

  const openDrawer = (field: FontField): void => {
    if (openDrawerField === field) {
      closeDrawer();
      return;
    }
    closeDrawer();
    openDrawerField = field;
    drawerQuery = "";
    drawerSearch.value = "";

    const row = fontRows[field];
    row.trigger.setAttribute("aria-expanded", "true");
    row.block.appendChild(drawerEl);

    if (fontList.length === 0 && !fontsLoading) {
      fontsLoading = true;
      void loadSystemFonts().then((list) => {
        fontsLoading = false;
        fontList = list;
        if (pop.isConnected && openDrawerField === field) {
          renderDrawerList();
          requestAnimationFrame(adjustPopoverPosition);
        }
      });
    }

    renderDrawerList();
    requestAnimationFrame(() => {
      adjustPopoverPosition();
      drawerSearch.focus();
    });
  };

  drawerSearch.oninput = () => {
    drawerQuery = drawerSearch.value;
    renderDrawerList();
  };

  const createFontRow = (field: FontField, labelText: string): FontRowRefs => {
    const block = document.createElement("div");
    block.className = "appear-font-block";

    const row = document.createElement("div");
    row.className = "appear-font-row";

    const label = document.createElement("span");
    label.className = "appear-label";
    label.textContent = labelText;

    const ctrl = document.createElement("div");
    ctrl.className = "appear-font-ctrl";

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "appear-font-trigger";
    trigger.setAttribute("aria-expanded", "false");

    const triggerLabel = document.createElement("span");
    triggerLabel.className = "appear-font-trigger-name";
    trigger.appendChild(triggerLabel);

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "appear-font-clear";
    clearBtn.title = "恢复默认";
    clearBtn.setAttribute("aria-label", `清除${labelText}`);
    clearBtn.innerHTML = ICONS.close;

    trigger.onclick = () => openDrawer(field);
    clearBtn.onclick = (e) => {
      e.stopPropagation();
      opts.onUpdatePrefs({ [field]: "" }, true);
      if (openDrawerField === field) {
        renderDrawerList();
      }
      refreshControls();
    };

    ctrl.append(trigger, clearBtn);
    row.append(label, ctrl);
    block.appendChild(row);
    fontSection.appendChild(block);

    const refs: FontRowRefs = {
      field,
      block,
      trigger,
      triggerLabel,
      clearBtn,
    };
    fontRows[field] = refs;
    return refs;
  };

  createFontRow("uiFont", "界面与正文字体");
  createFontRow("monoFont", "代码与等宽字体");

  /* ---- Markdown reading width section ---- */
  const mdWidthSection = document.createElement("div");
  mdWidthSection.className = "appear-section";

  const mdWidthHead = document.createElement("div");
  mdWidthHead.className = "appear-row-head";

  const mdWidthLabel = document.createElement("span");
  mdWidthLabel.className = "appear-label";
  mdWidthLabel.textContent = "Markdown 版心宽度";

  const mdWidthValWrap = document.createElement("span");
  mdWidthValWrap.className = "appear-val-wrap";

  const mdWidthVal = document.createElement("span");
  mdWidthVal.className = "appear-value";

  const mdWidthResetBtn = document.createElement("button");
  mdWidthResetBtn.type = "button";
  mdWidthResetBtn.className = "appear-reset-btn";
  mdWidthResetBtn.textContent = "默认";
  mdWidthResetBtn.title = "恢复默认宽度 (1180px)";

  mdWidthValWrap.append(mdWidthVal, mdWidthResetBtn);
  mdWidthHead.append(mdWidthLabel, mdWidthValWrap);

  const mdWidthRange = document.createElement("input");
  mdWidthRange.type = "range";
  mdWidthRange.className = "appear-range";
  mdWidthRange.min = String(MD_WIDTH_MIN);
  mdWidthRange.max = String(MD_WIDTH_MAX);
  mdWidthRange.step = "1";
  mdWidthRange.setAttribute("aria-label", "Markdown 版心宽度");

  const resetMdWidth = (): void => {
    if (effectiveMdWidth(opts.getPrefs()) === 0 && pendingPatch?.mdWidth === undefined) {
      return;
    }
    flushPersist({ mdWidth: 0 });
    refreshControls();
  };

  mdWidthRange.oninput = () => {
    const pct = Number(mdWidthRange.value);
    const label = formatMdWidthLabel(pct);
    mdWidthVal.textContent = label;
    mdWidthRange.setAttribute("aria-valuetext", label);
    mdWidthResetBtn.classList.remove("hidden");
    mdWidthResetBtn.hidden = false;
    opts.onUpdatePrefs({ mdWidth: pct }, false);
    schedulePersist({ mdWidth: pct });
  };

  mdWidthRange.onchange = () => {
    const pct = Number(mdWidthRange.value);
    flushPersist({ mdWidth: pct });
  };

  mdWidthRange.ondblclick = () => {
    resetMdWidth();
  };

  mdWidthResetBtn.onclick = () => {
    resetMdWidth();
  };

  const mdWidthHint = document.createElement("div");
  mdWidthHint.className = "appear-hint";
  mdWidthHint.textContent = "向右拖动可铺满宽屏，双击滑块恢复默认";

  mdWidthSection.append(mdWidthHead, mdWidthRange, mdWidthHint);

  /* ---- Background opacity section ---- */
  const bgOpacitySection = document.createElement("div");
  bgOpacitySection.className = "appear-section";

  const bgOpHead = document.createElement("div");
  bgOpHead.className = "appear-row-head";

  const bgOpLabel = document.createElement("span");
  bgOpLabel.className = "appear-label";
  bgOpLabel.textContent = "背景透明度";

  const bgOpVal = document.createElement("span");
  bgOpVal.className = "appear-value";

  bgOpHead.append(bgOpLabel, bgOpVal);

  const bgOpRange = document.createElement("input");
  bgOpRange.type = "range";
  bgOpRange.className = "appear-range";
  bgOpRange.min = "45";
  bgOpRange.max = "100";
  bgOpRange.step = "1";
  bgOpRange.setAttribute("aria-label", "背景透明度");

  bgOpRange.oninput = () => {
    const pct = Number(bgOpRange.value);
    bgOpVal.textContent = `${pct}%`;
    const v = pct / 100;
    opts.onUpdatePrefs({ bgOpacity: v }, false);
    schedulePersist({ bgOpacity: v });
  };

  bgOpRange.onchange = () => {
    const v = Number(bgOpRange.value) / 100;
    flushPersist({ bgOpacity: v });
  };

  const bgOpHint = document.createElement("div");
  bgOpHint.className = "appear-hint";
  bgOpHint.textContent = "调低透明度可透出桌面毛玻璃背景";

  bgOpacitySection.append(bgOpHead, bgOpRange, bgOpHint);

  /* ---- Custom background image section ---- */
  const bgImgSection = document.createElement("div");
  bgImgSection.className = "appear-section";

  const bgImgTitle = document.createElement("div");
  bgImgTitle.className = "appear-section-title";
  bgImgTitle.textContent = "自定义背景图片";

  const bgPreview = document.createElement("div");
  bgPreview.className = "appear-bg-preview";

  const bgPreviewEmpty = document.createElement("span");
  bgPreviewEmpty.className = "appear-bg-empty";
  bgPreviewEmpty.textContent = "未设置自定义背景";
  bgPreview.appendChild(bgPreviewEmpty);

  const bgActions = document.createElement("div");
  bgActions.className = "appear-bg-actions";

  const pickBgBtn = document.createElement("button");
  pickBgBtn.type = "button";
  pickBgBtn.className = "appear-btn is-primary";
  pickBgBtn.textContent = "选择图片…";

  const clearBgBtn = document.createElement("button");
  clearBgBtn.type = "button";
  clearBgBtn.className = "appear-btn";
  clearBgBtn.textContent = "清除";

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept =
    "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif";
  fileInput.style.display = "none";

  bgActions.append(pickBgBtn, clearBgBtn, fileInput);

  const imgOpRow = document.createElement("div");
  imgOpRow.className = "appear-subrow";

  const imgOpHead = document.createElement("div");
  imgOpHead.className = "appear-row-head";

  const imgOpLabel = document.createElement("span");
  imgOpLabel.className = "appear-label";
  imgOpLabel.textContent = "图片不透明度";

  const imgOpVal = document.createElement("span");
  imgOpVal.className = "appear-value";

  imgOpHead.append(imgOpLabel, imgOpVal);

  const imgOpRange = document.createElement("input");
  imgOpRange.type = "range";
  imgOpRange.className = "appear-range";
  imgOpRange.min = "5";
  imgOpRange.max = "100";
  imgOpRange.step = "1";
  imgOpRange.setAttribute("aria-label", "图片不透明度");

  imgOpRange.oninput = () => {
    const pct = Number(imgOpRange.value);
    imgOpVal.textContent = `${pct}%`;
    const v = pct / 100;
    opts.onUpdatePrefs({ bgImageOpacity: v }, false);
    schedulePersist({ bgImageOpacity: v });
  };

  imgOpRange.onchange = () => {
    const v = Number(imgOpRange.value) / 100;
    flushPersist({ bgImageOpacity: v });
  };

  imgOpRow.append(imgOpHead, imgOpRange);
  bgImgSection.append(bgImgTitle, bgPreview, bgActions, imgOpRow);

  /* ---- Web browsing history retention section ---- */
  const webHistorySection = document.createElement("div");
  webHistorySection.className = "appear-section";

  const whSectionTitle = document.createElement("div");
  whSectionTitle.className = "appear-section-title";
  whSectionTitle.textContent = "网页浏览历史";

  const whRowHead = document.createElement("div");
  whRowHead.className = "appear-row-head";

  const whLabel = document.createElement("span");
  whLabel.className = "appear-label";
  whLabel.textContent = "历史保留时长";

  const whSegGroup = document.createElement("div");
  whSegGroup.className = "appear-seg-group";
  whSegGroup.setAttribute("role", "group");
  whSegGroup.setAttribute("aria-label", "历史保留时长");

  const retentionBtns = new Map<WebHistoryRetentionDays, HTMLButtonElement>();
  const syncRetentionBtns = (days: WebHistoryRetentionDays): void => {
    for (const [d, btn] of retentionBtns) {
      const active = d === days;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
  };

  for (const days of [3, 7] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "appear-seg-btn";
    btn.textContent = `${days} 天`;
    btn.onclick = () => {
      syncRetentionBtns(days);
      opts.onUpdatePrefs({ webHistoryRetentionDays: days }, true);
    };
    retentionBtns.set(days, btn);
    whSegGroup.appendChild(btn);
  }

  whRowHead.append(whLabel, whSegGroup);

  const whHint = document.createElement("div");
  whHint.className = "appear-hint";
  whHint.textContent = "从网页点开的其他链接按天记入全量历史，设置自动持久化保存";

  webHistorySection.append(whSectionTitle, whRowHead, whHint);

  /* ---- Default excerpt book section ---- */
  const excerptSection = document.createElement("div");
  excerptSection.className = "appear-section";

  const excerptSectionTitle = document.createElement("div");
  excerptSectionTitle.className = "appear-section-title";
  excerptSectionTitle.textContent = "默认摘抄本";

  const pathRowEl = document.createElement("div");
  pathRowEl.className = "appear-excerpt-path-row";

  const excerptBadge = document.createElement("span");
  excerptBadge.className = "appear-excerpt-badge";

  const pathTextEl = document.createElement("span");
  pathTextEl.className = "appear-excerpt-path";

  pathRowEl.append(excerptBadge, pathTextEl);
  const pathMarquee: HoverMarqueeHandle = attachHoverMarquee(pathTextEl, {
    hoverTarget: pathRowEl,
  });

  const excerptActions = document.createElement("div");
  excerptActions.className = "appear-excerpt-actions";

  const runExcerptAction = async (
    fn: (() => Promise<void>) | undefined
  ): Promise<void> => {
    if (busy || !fn) return;
    busy = true;
    refreshControls();
    try {
      await fn();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      busy = false;
      if (pop.isConnected) refreshControls();
    }
  };

  const makeExcerptBtn = (
    label: string,
    handler?: () => Promise<void>
  ): HTMLButtonElement => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "appear-btn";
    btn.textContent = label;
    btn.onclick = () => void runExcerptAction(handler);
    return btn;
  };

  const pickExcerptBtn = makeExcerptBtn("选择已有…", opts.onPickExcerptBook);
  const saveAsExcerptBtn = makeExcerptBtn("新建位置…", opts.onSaveAsExcerptBook);
  const openExcerptBtn = makeExcerptBtn("打开", opts.onOpenExcerptBook);
  const resetExcerptBtn = makeExcerptBtn("恢复默认", opts.onResetExcerptBook);

  excerptActions.append(
    pickExcerptBtn,
    saveAsExcerptBtn,
    openExcerptBtn,
    resetExcerptBtn
  );

  const excerptFmtRow = document.createElement("div");
  excerptFmtRow.className = "appear-row-head";

  const excerptFmtLabel = document.createElement("span");
  excerptFmtLabel.className = "appear-label";
  excerptFmtLabel.textContent = "摘抄默认格式";

  const excerptFmtSeg = document.createElement("div");
  excerptFmtSeg.className = "appear-seg-group";
  excerptFmtSeg.setAttribute("role", "group");
  excerptFmtSeg.setAttribute("aria-label", "摘抄默认格式");

  const excerptFmtBtns = new Map<boolean, HTMLButtonElement>();
  const syncExcerptFmtBtns = (plainText: boolean): void => {
    for (const [isPlain, btn] of excerptFmtBtns) {
      const active = isPlain === plainText;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
  };

  for (const [isPlain, label] of [
    [false, "附带出处"],
    [true, "仅纯文本"],
  ] as const) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "appear-seg-btn";
    btn.textContent = label;
    btn.onclick = () => {
      syncExcerptFmtBtns(isPlain);
      opts.onUpdatePrefs({ excerptPlainText: isPlain }, true);
    };
    excerptFmtBtns.set(isPlain, btn);
    excerptFmtSeg.appendChild(btn);
  }

  excerptFmtRow.append(excerptFmtLabel, excerptFmtSeg);
  excerptSection.append(
    excerptSectionTitle,
    pathRowEl,
    excerptActions,
    excerptFmtRow
  );

  pop.append(
    headEl,
    fontSection,
    mdWidthSection,
    bgOpacitySection,
    bgImgSection,
    webHistorySection,
    excerptSection
  );

  /* ---- Refresh & Actions ---- */
  function refreshControls(): void {
    const prefs = opts.getPrefs();

    for (const field of ["uiFont", "monoFont"] as const) {
      const refs = fontRows[field];
      const val = (prefs[field] ?? "").trim();
      refs.triggerLabel.textContent = val || "跟随系统默认";
      refs.trigger.style.fontFamily = val
        ? previewFontFamily(val, field)
        : "";
      refs.trigger.classList.toggle("is-custom", Boolean(val));
      refs.clearBtn.classList.toggle("hidden", !val);
      refs.clearBtn.hidden = !val;
    }

    const mdW = effectiveMdWidth(prefs);
    const mdSliderVal = mdW > 0 ? mdW : defaultMdWidthSliderPos();
    const mdLabel = formatMdWidthLabel(mdW);
    mdWidthRange.value = String(mdSliderVal);
    mdWidthVal.textContent = mdLabel;
    mdWidthRange.setAttribute("aria-valuetext", mdLabel);
    const hasCustomMdW = mdW > 0;
    mdWidthResetBtn.classList.toggle("hidden", !hasCustomMdW);
    mdWidthResetBtn.hidden = !hasCustomMdW;

    const bgPct = Math.round(effectiveBgOpacity(prefs) * 100);
    bgOpRange.value = String(bgPct);
    bgOpVal.textContent = `${bgPct}%`;

    const hasImg = Boolean(prefs.bgImage);
    if (prefs.bgImage) {
      bgPreview.style.backgroundImage = `url("${api.bgImageUrl(prefs.bgImage)}")`;
      bgPreview.classList.add("has-image");
      bgPreviewEmpty.textContent = "";
    } else {
      bgPreview.style.backgroundImage = "";
      bgPreview.classList.remove("has-image");
      bgPreviewEmpty.textContent = "未设置自定义背景";
    }
    clearBgBtn.disabled = busy || !hasImg;

    const imgPct = Math.round(effectiveBgImageOpacity(prefs) * 100);
    imgOpRange.value = String(imgPct);
    imgOpVal.textContent = `${imgPct}%`;
    imgOpRange.disabled = !hasImg;
    imgOpRow.classList.toggle("is-dim", !hasImg);

    syncRetentionBtns(prefs.webHistoryRetentionDays === 3 ? 3 : 7);

    const customExcerptPath = (prefs.excerptBookPath ?? "").trim();
    const effectiveBookPath = effectiveExcerptBookPath(prefs);
    const hasCustomBook = Boolean(customExcerptPath);
    excerptBadge.textContent = hasCustomBook ? "自定义" : "默认";
    excerptBadge.classList.toggle("is-custom", hasCustomBook);
    const displayBookPath = effectiveBookPath
      ? effectiveBookPath.replace(/^\/Users\/[^/]+(?=\/|$)/, "~")
      : "未配置";
    pathMarquee.setText(displayBookPath);
    pathTextEl.title = effectiveBookPath || "未配置";
    pathRowEl.title = effectiveBookPath || "未配置";
    pickExcerptBtn.disabled = busy || !opts.onPickExcerptBook;
    saveAsExcerptBtn.disabled = busy || !opts.onSaveAsExcerptBook;
    openExcerptBtn.disabled = busy || !opts.onOpenExcerptBook || !effectiveBookPath;
    resetExcerptBtn.disabled = busy || !opts.onResetExcerptBook || !hasCustomBook;
    syncExcerptFmtBtns(Boolean(prefs.excerptPlainText));
  }

  pickBgBtn.onclick = async () => {
    if (busy) return;
    busy = true;
    pickBgBtn.disabled = true;
    try {
      const res = await api.pickBgImage();
      if ("prefs" in res && res.prefs) {
        opts.onBgImageChanged(res.prefs);
        if (pop.isConnected) refreshControls();
      }
    } catch {
      fileInput.click();
    } finally {
      busy = false;
      pickBgBtn.disabled = false;
      if (pop.isConnected) refreshControls();
    }
  };

  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file || busy) return;
    busy = true;
    pickBgBtn.disabled = true;
    try {
      const buf = await file.arrayBuffer();
      const nextPrefs = await api.uploadBgImage(file.name, buf);
      opts.onBgImageChanged(nextPrefs);
      if (pop.isConnected) refreshControls();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      busy = false;
      pickBgBtn.disabled = false;
      if (pop.isConnected) refreshControls();
    }
  };

  clearBgBtn.onclick = async () => {
    if (busy || !opts.getPrefs().bgImage) return;
    busy = true;
    clearBgBtn.disabled = true;
    try {
      const nextPrefs = await api.clearBgImage();
      opts.onBgImageChanged(nextPrefs);
      if (pop.isConnected) refreshControls();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      busy = false;
      if (pop.isConnected) refreshControls();
    }
  };

  resetBtn.onclick = async () => {
    if (busy) return;
    busy = true;
    resetBtn.disabled = true;
    clearPendingPersist();
    closeDrawer();
    try {
      await opts.onResetAll();
      if (pop.isConnected) refreshControls();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      busy = false;
      resetBtn.disabled = false;
      if (pop.isConnected) refreshControls();
    }
  };

  refreshControls();
  openPopover(anchor, pop, {
    gap: 6,
    tag: "appearance",
    onClose: () => {
      pathMarquee.destroy();
      flushPersist();
      opts.onClose?.();
    },
  });
  pathMarquee.refresh();
}
