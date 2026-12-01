import {
  webTabAction,
  webTabBounds,
  webTabOpen,
  webTabSuspend,
  type WebDocItem,
  type WebDocsLibrary,
  type WebTabBoundsPayload,
  type WebTabEvent,
} from "./api";
import type { DocTab } from "./store";
import { ICONS } from "./ui";
import {
  WEB_PROVIDERS,
  detectWebProvider,
  formatWebUrlHost,
  isPlaceholderWebTitle,
  isTransientWebUrl,
  normalizeInputWebUrl,
} from "./webDocs";

export interface WebTabManagerCallbacks {
  getTabById(tabId: string): DocTab | undefined;
  getLibrary(): WebDocsLibrary;
  onOpenCategorize(tab: DocTab): void;
  onRequestExcerpt(tab: DocTab): void;
  onNativeExcerpt(ev: Extract<WebTabEvent, { type: "excerpt" }>): void;
  onToggleExcerptPlain(): void;
  onCopyUrl(url: string): void;
  onOpenExternal(url: string): void;
  onTabMetaChange(tabId: string, meta: { url: string; title: string }): void;
  onOpenNewWebTab(url: string): void;
  onFocusTab(tabId: string): void;
  onDownloadFinished(path: string, filename: string): void;
  onLoadError?(tabId: string, message: string): void;
  onTabLoadingChange?(tabId: string, loading: boolean): void;
}

export interface WebTabManager {
  setSupported(supported: boolean): void;
  mount(paneIdx: 0 | 1, bodyEl: HTMLElement, tab: DocTab): void;
  unmount(paneIdx: 0 | 1): void;
  syncAllBounds(): void;
  setSuspendedReason(reason: string, active: boolean): void;
  handleNativeEvent(ev: WebTabEvent): void;
  refreshTabChrome(tabId: string): void;
  setZoom(zoomPercent: number): void;
  find(tabId: string, query: string, backwards: boolean): void;
  clearFind(tabId: string): void;
  closeTab(tabId: string): void;
  navigate(tabId: string, url: string): void;
}

interface MountedWebPane {
  paneIdx: 0 | 1;
  tabId: string;
  bodyEl: HTMLElement;
  shellEl: HTMLElement;
  backBtn: HTMLButtonElement;
  forwardBtn: HTMLButtonElement;
  reloadBtn: HTMLButtonElement;
  providerBadgeEl: HTMLSpanElement;
  urlInput: HTMLInputElement;
  categorizeBtn: HTMLButtonElement;
  categorizeIconEl: HTMLSpanElement;
  categorizeLabelEl: HTMLSpanElement;
  progressEl: HTMLDivElement;
  viewportEl: HTMLDivElement;
  snapshotImg: HTMLImageElement;
  loadingVeilEl: HTMLDivElement;
  loadingHostEl: HTMLSpanElement;
  headlessCard: HTMLDivElement;
  headlessTitleEl: HTMLElement;
  headlessUrlEl: HTMLElement;
  observer: ResizeObserver | null;
  rafId: number;
  finishTimer: number;
  lastCanGoBack: boolean | null;
  lastCanGoForward: boolean | null;
  lastLoading: boolean | null;
  lastProvider: string;
  lastCategorized: boolean | null;
  lastProgressWidth: string;
  lastProgressLoading: boolean | null;
  lastVeilVisible: boolean | null;
  lastVeilHost: string;
  lastSupported: boolean | null;
  lastHeadlessTitle: string;
  lastHeadlessUrl: string;
  lastTipUrl: string;
  lastUrl: string;
}

function makeIconButton(
  iconSvg: string,
  label: string,
  className: string,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = className;
  btn.title = label;
  btn.dataset.tip = label;
  btn.setAttribute("aria-label", label);
  btn.innerHTML = iconSvg;
  btn.onclick = onClick;
  return btn;
}

function findMatchingLibraryItem(
  tab: DocTab,
  lib: WebDocsLibrary
): WebDocItem | undefined {
  const web = tab.web;
  if (!web) return undefined;
  if (web.docId) {
    const byId = lib.items.find((it) => it.id === web.docId);
    if (byId) return byId;
  }
  return lib.items.find(
    (it) => it.canonicalUrl === web.canonicalUrl || it.url === web.url
  );
}

function isItemCategorized(item: WebDocItem | undefined): boolean {
  if (!item) return false;
  return Boolean(
    item.groupId ||
      item.pinned ||
      item.tags.length > 0 ||
      item.alias?.trim() ||
      item.note?.trim()
  );
}

export function createWebTabManager(
  callbacks: WebTabManagerCallbacks
): WebTabManager {
  let supported = true;
  const mountedPanes: [MountedWebPane | null, MountedWebPane | null] = [null, null];
  const openedTabIds = new Set<string>();
  const openingTabIds = new Set<string>();
  const suspendReasons = new Set<string>();
  const latestSnapshots = new Map<string, string>();
  const lastSentBounds = new Map<
    string,
    { x: number; y: number; width: number; height: number; visible: boolean }
  >();
  let suspendEpoch = 0;

  function isSuspended(): boolean {
    return suspendReasons.size > 0;
  }

  function isTabMountedElsewhere(tabId: string, excludePaneIdx: 0 | 1): boolean {
    const otherIdx: 0 | 1 = excludePaneIdx === 0 ? 1 : 0;
    return mountedPanes[otherIdx]?.tabId === tabId;
  }

  function sendHiddenBounds(tabId: string): void {
    if (!openedTabIds.has(tabId)) return;
    if (lastSentBounds.get(tabId)?.visible === false) return;
    lastSentBounds.set(tabId, {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      visible: false,
    });
    webTabBounds({
      tabId,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      visible: false,
    }).catch(() => {});
  }

  function applySnapshotToPane(pane: MountedWebPane): void {
    const snap = latestSnapshots.get(pane.tabId);
    if (isSuspended() && snap) {
      pane.snapshotImg.src = snap;
      pane.snapshotImg.classList.remove("hidden");
    } else {
      pane.snapshotImg.classList.add("hidden");
      pane.snapshotImg.removeAttribute("src");
    }
  }

  function updatePaneChrome(
    pane: MountedWebPane,
    tab: DocTab,
    forceCategorizedCheck = false
  ): void {
    const web = tab.web;
    if (!web) return;

    if (pane.lastCanGoBack !== web.canGoBack) {
      pane.lastCanGoBack = web.canGoBack;
      pane.backBtn.disabled = !web.canGoBack;
    }
    if (pane.lastCanGoForward !== web.canGoForward) {
      pane.lastCanGoForward = web.canGoForward;
      pane.forwardBtn.disabled = !web.canGoForward;
    }

    if (pane.lastLoading !== web.loading) {
      pane.lastLoading = web.loading;
      pane.reloadBtn.innerHTML = web.loading ? ICONS.stop : ICONS.refresh;
      const reloadTip = web.loading ? "停止加载" : "刷新页面";
      pane.reloadBtn.title = reloadTip;
      pane.reloadBtn.dataset.tip = reloadTip;
      pane.reloadBtn.setAttribute("aria-label", reloadTip);
    }

    if (pane.lastProvider !== web.provider) {
      pane.lastProvider = web.provider;
      const providerMeta = WEB_PROVIDERS[web.provider] ?? WEB_PROVIDERS.web;
      pane.providerBadgeEl.className = `web-provider-badge ${providerMeta.badgeClass}`;
      pane.providerBadgeEl.textContent = providerMeta.shortLabel;
      pane.providerBadgeEl.title = providerMeta.label;
    }

    if (
      document.activeElement !== pane.urlInput &&
      pane.urlInput.value !== web.url
    ) {
      pane.urlInput.value = web.url;
    }

    const shouldCheckCategorized =
      forceCategorizedCheck ||
      pane.lastCategorized === null ||
      web.url !== pane.lastUrl;
    pane.lastUrl = web.url;
    if (shouldCheckCategorized) {
      const libItem = findMatchingLibraryItem(tab, callbacks.getLibrary());
      const categorized = isItemCategorized(libItem);
      if (pane.lastCategorized !== categorized) {
        pane.lastCategorized = categorized;
        pane.categorizeBtn.classList.toggle("is-categorized", categorized);
        pane.categorizeIconEl.innerHTML = categorized ? ICONS.starFilled : ICONS.star;
        pane.categorizeLabelEl.textContent = categorized ? "已归类" : "归类";
        const catTip = categorized ? "编辑归类、别名与标签" : "归类并保存到网页收藏";
        pane.categorizeBtn.title = catTip;
        pane.categorizeBtn.dataset.tip = catTip;
      }
    }

    const pct =
      web.progress <= 1
        ? Math.max(0, Math.min(100, Math.round(web.progress * 100)))
        : Math.max(0, Math.min(100, Math.round(web.progress)));
    if (web.loading) {
      if (pane.finishTimer !== 0) {
        window.clearTimeout(pane.finishTimer);
        pane.finishTimer = 0;
      }
      pane.progressEl.classList.remove("is-finishing");
      if (pane.lastProgressLoading !== true) {
        pane.lastProgressLoading = true;
        pane.progressEl.classList.add("is-loading");
      }
      const nextProgressWidth = `${Math.max(8, pct)}%`;
      if (pane.lastProgressWidth !== nextProgressWidth) {
        pane.lastProgressWidth = nextProgressWidth;
        pane.progressEl.style.width = nextProgressWidth;
      }
    } else if (pane.lastProgressLoading === true) {
      if (pane.finishTimer !== 0) {
        window.clearTimeout(pane.finishTimer);
      }
      pane.lastProgressLoading = false;
      pane.progressEl.classList.add("is-finishing");
      pane.progressEl.classList.remove("is-loading");
      pane.lastProgressWidth = "100%";
      pane.progressEl.style.width = "100%";
      pane.finishTimer = window.setTimeout(() => {
        pane.finishTimer = 0;
        if (mountedPanes[pane.paneIdx] !== pane || pane.lastProgressLoading) {
          return;
        }
        pane.progressEl.classList.remove("is-finishing");
        pane.lastProgressWidth = "0%";
        pane.progressEl.style.width = "0%";
      }, 220);
    } else if (pane.finishTimer === 0) {
      if (pane.lastProgressLoading !== false) {
        pane.lastProgressLoading = false;
        pane.progressEl.classList.remove("is-loading", "is-finishing");
      }
      if (pane.lastProgressWidth !== "0%") {
        pane.lastProgressWidth = "0%";
        pane.progressEl.style.width = "0%";
      }
    }

    const nextVeilVisible = Boolean(
      supported && !isSuspended() && web.loading && !web.committed
    );
    if (pane.lastVeilVisible !== nextVeilVisible) {
      pane.lastVeilVisible = nextVeilVisible;
      pane.loadingVeilEl.classList.toggle("hidden", !nextVeilVisible);
    }
    const nextVeilHost = formatWebUrlHost(web.url) || web.url;
    if (pane.lastVeilHost !== nextVeilHost) {
      pane.lastVeilHost = nextVeilHost;
      pane.loadingHostEl.textContent = nextVeilHost;
    }

    if (pane.lastSupported !== supported) {
      pane.lastSupported = supported;
      pane.headlessCard.classList.toggle("hidden", supported);
      pane.headlessCard.hidden = supported;
    }
    const nextHeadlessTitle = web.title || formatWebUrlHost(web.url) || web.url;
    if (pane.lastHeadlessTitle !== nextHeadlessTitle) {
      pane.lastHeadlessTitle = nextHeadlessTitle;
      pane.headlessTitleEl.textContent = nextHeadlessTitle;
    }
    if (pane.lastHeadlessUrl !== web.url) {
      pane.lastHeadlessUrl = web.url;
      pane.headlessUrlEl.textContent = web.url;
    }
  }

  function syncPaneBounds(paneIdx: 0 | 1): void {
    const pane = mountedPanes[paneIdx];
    if (!pane) return;
    if (!supported || isSuspended()) return;
    if (!pane.viewportEl.isConnected) {
      sendHiddenBounds(pane.tabId);
      return;
    }
    const rect = pane.viewportEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      sendHiddenBounds(pane.tabId);
      return;
    }
    if (!openedTabIds.has(pane.tabId) && !openingTabIds.has(pane.tabId)) return;
    const nextBounds = {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      visible: true,
    };
    const prev = lastSentBounds.get(pane.tabId);
    if (
      prev &&
      prev.visible === nextBounds.visible &&
      prev.x === nextBounds.x &&
      prev.y === nextBounds.y &&
      prev.width === nextBounds.width &&
      prev.height === nextBounds.height
    ) {
      return;
    }
    lastSentBounds.set(pane.tabId, nextBounds);
    webTabBounds({
      tabId: pane.tabId,
      ...nextBounds,
    }).catch(() => {});
  }

  function schedulePaneBounds(paneIdx: 0 | 1): void {
    const pane = mountedPanes[paneIdx];
    if (!pane || isSuspended() || !supported) return;
    if (pane.rafId !== 0) return;
    pane.rafId = requestAnimationFrame(() => {
      const current = mountedPanes[paneIdx];
      if (!current || current !== pane) return;
      current.rafId = 0;
      syncPaneBounds(paneIdx);
    });
  }

  function cleanupPane(paneIdx: 0 | 1, sendHidden: boolean): void {
    const prev = mountedPanes[paneIdx];
    if (!prev) return;
    mountedPanes[paneIdx] = null;
    if (prev.rafId !== 0) {
      cancelAnimationFrame(prev.rafId);
      prev.rafId = 0;
    }
    if (prev.finishTimer !== 0) {
      window.clearTimeout(prev.finishTimer);
      prev.finishTimer = 0;
    }
    prev.observer?.disconnect();
    prev.observer = null;
    if (sendHidden && !isTabMountedElsewhere(prev.tabId, paneIdx)) {
      sendHiddenBounds(prev.tabId);
    }
  }

  function syncAllBounds(): void {
    syncPaneBounds(0);
    syncPaneBounds(1);
  }

  function ensureNativeOpened(
    tabId: string,
    url: string,
    initialBounds?: Omit<WebTabBoundsPayload, "tabId">
  ): void {
    if (openedTabIds.has(tabId) || openingTabIds.has(tabId)) return;
    openingTabIds.add(tabId);
    if (initialBounds) {
      lastSentBounds.set(tabId, initialBounds);
    }
    webTabOpen(tabId, url, initialBounds)
      .then((res) => {
        openingTabIds.delete(tabId);
        if (!callbacks.getTabById(tabId)) return;
        openedTabIds.add(tabId);
        if (typeof res?.supported === "boolean" && res.supported !== supported) {
          setSupported(res.supported);
        }
        syncAllBounds();
      })
      .catch(() => {
        openingTabIds.delete(tabId);
        if (initialBounds) {
          lastSentBounds.delete(tabId);
        }
      });
  }

  function setSupported(nextSupported: boolean): void {
    if (supported === nextSupported) return;
    supported = nextSupported;
    for (const pane of mountedPanes) {
      if (!pane) continue;
      const tab = callbacks.getTabById(pane.tabId);
      if (tab) updatePaneChrome(pane, tab);
    }
    if (supported && !isSuspended()) {
      syncAllBounds();
    }
  }

  function navigate(tabId: string, rawUrl: string): void {
    const norm = normalizeInputWebUrl(rawUrl);
    const tab = callbacks.getTabById(tabId);
    if (!norm) {
      for (const pane of mountedPanes) {
        if (pane && pane.tabId === tabId && tab?.web) {
          pane.urlInput.value = tab.web.url;
        }
      }
      return;
    }

    if (tab?.web) {
      tab.web.url = norm.url;
      tab.web.canonicalUrl = norm.canonicalUrl;
      tab.web.provider = detectWebProvider(norm.url);
      if (tab.doc) {
        tab.doc.path = norm.canonicalUrl;
        if (!tab.web.title) tab.doc.name = norm.url;
      }
      for (const pane of mountedPanes) {
        if (pane && pane.tabId === tabId) {
          pane.urlInput.value = norm.url;
          updatePaneChrome(pane, tab);
        }
      }
    }

    if (openedTabIds.has(tabId)) {
      webTabAction({ tabId, action: "navigate", url: norm.url }).catch(() => {});
    } else {
      ensureNativeOpened(tabId, norm.url);
    }
  }

  function mount(paneIdx: 0 | 1, bodyEl: HTMLElement, tab: DocTab): void {
    const prev = mountedPanes[paneIdx];
    cleanupPane(paneIdx, Boolean(prev && prev.tabId !== tab.id));
    bodyEl.innerHTML = "";
    if (!tab.web) return;

    const shellEl = document.createElement("div");
    shellEl.className = "web-tab-shell";

    const barEl = document.createElement("div");
    barEl.className = "web-tab-bar";

    const navGroup = document.createElement("div");
    navGroup.className = "web-tab-nav";

    const backBtn = makeIconButton(ICONS.arrowLeft, "后退", "web-nav-btn", () => {
      webTabAction({ tabId: tab.id, action: "back" }).catch(() => {});
    });
    const forwardBtn = makeIconButton(ICONS.arrowRight, "前进", "web-nav-btn", () => {
      webTabAction({ tabId: tab.id, action: "forward" }).catch(() => {});
    });
    const reloadBtn = makeIconButton(ICONS.refresh, "刷新页面", "web-nav-btn", () => {
      const latest = callbacks.getTabById(tab.id);
      const action = latest?.web?.loading ? "stop" : "reload";
      webTabAction({ tabId: tab.id, action }).catch(() => {});
    });
    navGroup.append(backBtn, forwardBtn, reloadBtn);

    const addrWrap = document.createElement("div");
    addrWrap.className = "web-url-wrap";

    const providerBadgeEl = document.createElement("span");
    providerBadgeEl.className = "web-provider-badge";

    const urlInput = document.createElement("input");
    urlInput.type = "text";
    urlInput.className = "web-url-input";
    urlInput.spellcheck = false;
    urlInput.autocomplete = "off";
    urlInput.setAttribute("aria-label", "网页链接");
    urlInput.onfocus = () => urlInput.select();
    urlInput.onkeydown = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter") {
        e.preventDefault();
        navigate(tab.id, urlInput.value);
        urlInput.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        const latest = callbacks.getTabById(tab.id);
        if (latest?.web) urlInput.value = latest.web.url;
        urlInput.blur();
      }
    };

    addrWrap.append(providerBadgeEl, urlInput);

    const actionsGroup = document.createElement("div");
    actionsGroup.className = "web-tab-actions";

    const categorizeBtn = document.createElement("button");
    categorizeBtn.type = "button";
    categorizeBtn.className = "web-categorize-btn";
    const categorizeIconEl = document.createElement("span");
    categorizeIconEl.className = "web-categorize-icon";
    const categorizeLabelEl = document.createElement("span");
    categorizeLabelEl.className = "web-categorize-label";
    categorizeBtn.append(categorizeIconEl, categorizeLabelEl);
    categorizeBtn.onclick = () => {
      const latest = callbacks.getTabById(tab.id) ?? tab;
      callbacks.onOpenCategorize(latest);
    };

    const excerptBtn = makeIconButton(
      ICONS.excerpt,
      "摘抄选中内容 (⇧⌘E)",
      "web-nav-btn web-excerpt-btn",
      () => {
        const latest = callbacks.getTabById(tab.id) ?? tab;
        callbacks.onRequestExcerpt(latest);
      }
    );

    const copyBtn = makeIconButton(ICONS.copy, "复制链接", "web-nav-btn", () => {
      const latest = callbacks.getTabById(tab.id) ?? tab;
      if (latest.web?.url) callbacks.onCopyUrl(latest.web.url);
    });

    const externalBtn = makeIconButton(
      ICONS.externalLink,
      "在外部浏览器打开",
      "web-nav-btn",
      () => {
        const latest = callbacks.getTabById(tab.id) ?? tab;
        if (latest.web?.url) callbacks.onOpenExternal(latest.web.url);
      }
    );

    actionsGroup.append(categorizeBtn, excerptBtn, copyBtn, externalBtn);

    const progressEl = document.createElement("div");
    progressEl.className = "web-progress-bar";

    barEl.append(navGroup, addrWrap, actionsGroup, progressEl);

    const viewportEl = document.createElement("div");
    viewportEl.className = "web-tab-viewport";

    const snapshotImg = document.createElement("img");
    snapshotImg.className = "web-tab-snapshot hidden";
    snapshotImg.alt = "";
    snapshotImg.draggable = false;

    const loadingVeilEl = document.createElement("div");
    loadingVeilEl.className = "web-loading-veil hidden";

    const loadingSpinner = document.createElement("span");
    loadingSpinner.className = "web-loading-spinner";
    loadingSpinner.setAttribute("aria-hidden", "true");

    const loadingText = document.createElement("span");
    loadingText.className = "web-loading-text";
    const loadingHostEl = document.createElement("span");
    loadingHostEl.className = "web-loading-host";
    loadingText.append(
      document.createTextNode("正在加载 "),
      loadingHostEl,
      document.createTextNode("…")
    );
    loadingVeilEl.append(loadingSpinner, loadingText);

    const headlessCard = document.createElement("div");
    headlessCard.className = "web-headless-card hidden";

    const headlessIcon = document.createElement("span");
    headlessIcon.className = "web-headless-icon";
    headlessIcon.innerHTML = ICONS.globe;

    const headlessTitleEl = document.createElement("div");
    headlessTitleEl.className = "web-headless-title";

    const headlessUrlEl = document.createElement("div");
    headlessUrlEl.className = "web-headless-url";

    const headlessHint = document.createElement("div");
    headlessHint.className = "web-headless-hint";
    headlessHint.textContent = "当前环境不支持内嵌网页视图，可在外部浏览器中打开此网页。";

    const headlessBtn = document.createElement("button");
    headlessBtn.type = "button";
    headlessBtn.className = "web-headless-btn";
    headlessBtn.textContent = "打开外部浏览器";
    headlessBtn.onclick = () => {
      const latest = callbacks.getTabById(tab.id) ?? tab;
      if (latest.web?.url) callbacks.onOpenExternal(latest.web.url);
    };

    headlessCard.append(
      headlessIcon,
      headlessTitleEl,
      headlessUrlEl,
      headlessHint,
      headlessBtn
    );

    viewportEl.append(snapshotImg, loadingVeilEl, headlessCard);
    shellEl.append(barEl, viewportEl);
    bodyEl.appendChild(shellEl);

    const pane: MountedWebPane = {
      paneIdx,
      tabId: tab.id,
      bodyEl,
      shellEl,
      backBtn,
      forwardBtn,
      reloadBtn,
      providerBadgeEl,
      urlInput,
      categorizeBtn,
      categorizeIconEl,
      categorizeLabelEl,
      progressEl,
      viewportEl,
      snapshotImg,
      loadingVeilEl,
      loadingHostEl,
      headlessCard,
      headlessTitleEl,
      headlessUrlEl,
      observer: null,
      rafId: 0,
      finishTimer: 0,
      lastCanGoBack: null,
      lastCanGoForward: null,
      lastLoading: null,
      lastProvider: "",
      lastCategorized: null,
      lastProgressWidth: "",
      lastProgressLoading: null,
      lastVeilVisible: null,
      lastVeilHost: "",
      lastSupported: null,
      lastHeadlessTitle: "",
      lastHeadlessUrl: "",
      lastTipUrl: "",
      lastUrl: "",
    };

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => schedulePaneBounds(paneIdx));
      observer.observe(viewportEl);
      pane.observer = observer;
    }

    mountedPanes[paneIdx] = pane;
    updatePaneChrome(pane, tab);
    applySnapshotToPane(pane);

    const wasOpened = openedTabIds.has(tab.id);
    let initialBounds: Omit<WebTabBoundsPayload, "tabId"> | undefined;
    if (supported && !isSuspended()) {
      const rect = viewportEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        initialBounds = {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          visible: true,
        };
      }
    }
    ensureNativeOpened(tab.id, tab.web.url, initialBounds);
    if (wasOpened || !initialBounds) {
      syncPaneBounds(paneIdx);
    }
  }

  function unmount(paneIdx: 0 | 1): void {
    cleanupPane(paneIdx, true);
  }

  function setSuspendedReason(reason: string, active: boolean): void {
    const wasSuspended = isSuspended();
    if (active) {
      suspendReasons.add(reason);
    } else {
      suspendReasons.delete(reason);
    }
    const nowSuspended = isSuspended();
    if (wasSuspended === nowSuspended) return;

    if (nowSuspended) {
      const epoch = ++suspendEpoch;
      for (const pane of mountedPanes) {
        if (!pane) continue;
        if (pane.rafId !== 0) {
          cancelAnimationFrame(pane.rafId);
          pane.rafId = 0;
        }
        const tab = callbacks.getTabById(pane.tabId);
        if (tab) updatePaneChrome(pane, tab);
      }
      webTabSuspend(true)
        .then((res) => {
          if (suspendEpoch !== epoch || !isSuspended()) return;
          const snapshots = res?.snapshots ?? {};
          for (const [tid, dataUrl] of Object.entries(snapshots)) {
            if (dataUrl) latestSnapshots.set(tid, dataUrl);
          }
          for (const pane of mountedPanes) {
            if (pane) applySnapshotToPane(pane);
          }
        })
        .catch(() => {});
      return;
    }

    ++suspendEpoch;
    latestSnapshots.clear();
    for (const pane of mountedPanes) {
      if (!pane) continue;
      applySnapshotToPane(pane);
      const tab = callbacks.getTabById(pane.tabId);
      if (tab) updatePaneChrome(pane, tab);
    }
    webTabSuspend(false)
      .then(() => {
        if (!isSuspended()) {
          syncAllBounds();
        }
      })
      .catch(() => {
        if (!isSuspended()) {
          syncAllBounds();
        }
      });
  }

  function refreshTabChrome(tabId: string): void {
    const tab = callbacks.getTabById(tabId);
    if (!tab) return;
    for (const pane of mountedPanes) {
      if (pane && pane.tabId === tabId) {
        updatePaneChrome(pane, tab, true);
      }
    }
  }

  function handleNativeEvent(ev: WebTabEvent): void {
    if (ev.type === "excerpt") {
      callbacks.onNativeExcerpt(ev);
      return;
    }
    if (ev.type === "excerpt-toggle-plain") {
      callbacks.onToggleExcerptPlain();
      return;
    }
    if (ev.type === "new-tab") {
      callbacks.onOpenNewWebTab(ev.url);
      return;
    }
    if (ev.type === "focus") {
      callbacks.onFocusTab(ev.tabId);
      return;
    }
    if (ev.type === "download-finished") {
      callbacks.onDownloadFinished(ev.path, ev.filename);
      return;
    }
    if (ev.type === "load-error") {
      const tab = callbacks.getTabById(ev.tabId);
      if (tab?.web) {
        tab.web.loading = false;
        tab.web.committed = true;
        tab.web.progress = 0;
        for (const pane of mountedPanes) {
          if (pane && pane.tabId === ev.tabId) {
            updatePaneChrome(pane, tab);
          }
        }
        callbacks.onTabLoadingChange?.(ev.tabId, false);
      }
      callbacks.onLoadError?.(ev.tabId, ev.message);
      return;
    }
    if (ev.type !== "state") return;

    const tab = callbacks.getTabById(ev.tabId);
    if (!tab || !tab.web) return;

    const prevUrl = tab.web.url;
    const prevTitle = tab.web.title;
    const prevLoading = tab.web.loading;
    const rawUrl = ev.url.trim();
    if (rawUrl) {
      const norm = normalizeInputWebUrl(rawUrl);
      const nextUrl = norm?.url ?? rawUrl;
      tab.web.url = nextUrl;
      tab.web.provider = detectWebProvider(nextUrl);
      if (norm && !isTransientWebUrl(norm.url)) {
        tab.web.canonicalUrl = norm.canonicalUrl;
        if (tab.doc) tab.doc.path = norm.canonicalUrl;
      }
    }

    const rawTitle = ev.title.trim();
    if (rawTitle && !isPlaceholderWebTitle(rawTitle, tab.web.url)) {
      tab.web.title = rawTitle;
      if (tab.doc) tab.doc.name = rawTitle;
    }

    tab.web.loading = ev.loading;
    tab.web.committed =
      typeof ev.committed === "boolean"
        ? ev.committed
        : !ev.loading
          ? true
          : Boolean(tab.web.committed);
    tab.web.progress = ev.progress;
    tab.web.canGoBack = ev.canGoBack;
    tab.web.canGoForward = ev.canGoForward;

    for (const pane of mountedPanes) {
      if (pane && pane.tabId === ev.tabId) {
        updatePaneChrome(pane, tab);
      }
    }

    if (tab.web.loading !== prevLoading) {
      callbacks.onTabLoadingChange?.(ev.tabId, tab.web.loading);
    }

    if (tab.web.url !== prevUrl || tab.web.title !== prevTitle) {
      callbacks.onTabMetaChange(ev.tabId, {
        url: tab.web.url,
        title: tab.web.title,
      });
    }
  }

  function setZoom(zoomPercent: number): void {
    const zoom = zoomPercent / 100;
    const sent = new Set<string>();
    for (const pane of mountedPanes) {
      if (!pane || sent.has(pane.tabId)) continue;
      sent.add(pane.tabId);
      if (openedTabIds.has(pane.tabId)) {
        webTabAction({ tabId: pane.tabId, action: "zoom", zoom }).catch(() => {});
      }
    }
  }

  function find(tabId: string, query: string, backwards: boolean): void {
    if (!openedTabIds.has(tabId)) return;
    webTabAction({ tabId, action: "find", query, backwards }).catch(() => {});
  }

  function clearFind(tabId: string): void {
    if (!openedTabIds.has(tabId)) return;
    webTabAction({ tabId, action: "clear-find" }).catch(() => {});
  }

  function closeTab(tabId: string): void {
    if (mountedPanes[0]?.tabId === tabId) cleanupPane(0, false);
    if (mountedPanes[1]?.tabId === tabId) cleanupPane(1, false);
    latestSnapshots.delete(tabId);
    openingTabIds.delete(tabId);
    lastSentBounds.delete(tabId);
    if (openedTabIds.has(tabId)) {
      openedTabIds.delete(tabId);
      webTabAction({ tabId, action: "close" }).catch(() => {});
    }
  }

  return {
    setSupported,
    mount,
    unmount,
    syncAllBounds,
    setSuspendedReason,
    handleNativeEvent,
    refreshTabChrome,
    setZoom,
    find,
    clearFind,
    closeTab,
    navigate,
  };
}
