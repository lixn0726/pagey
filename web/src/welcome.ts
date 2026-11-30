import type { RecentItem } from "./api";
import { DOC_FORMATS, HERO_FORMAT_ORDER, getDocFormat } from "./docFormats";
import { badgeKind, formatDir, formatRelativeTime } from "./recent";
import { ICONS, openMenu, type MenuItem } from "./ui";

export interface WelcomeOpts {
  recent: RecentItem[];
  onOpen: () => void;
  onNew: () => void;
  onOpenRecent: (path: string) => void;
  onRevealRecent?: (path: string) => void;
  onCopyRecentPath?: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onClearRecent: () => void;
}

const PAGEY_ASCII_LINES = [
  "██████╗   █████╗   ██████╗  ███████╗ ██╗   ██╗",
  "██╔══██╗ ██╔══██╗ ██╔════╝  ██╔════╝ ╚██╗ ██╔╝",
  "██████╔╝ ███████║ ██║  ███╗ █████╗    ╚████╔╝ ",
  "██╔═══╝  ██╔══██║ ██║   ██║ ██╔══╝     ╚██╔╝  ",
  "██║      ██║  ██║ ╚██████╔╝ ███████╗    ██║   ",
  "╚═╝      ╚═╝  ╚═╝  ╚═════╝  ╚══════╝    ╚═╝   ",
];

type StarTint = "ink" | "excel" | "docx" | "md" | "amber";
type StarSize = "sm" | "md" | "lg";

interface StarSlot {
  x: number;
  y: number;
  tint: StarTint;
  size: StarSize;
  seqIdx: number;
}

const STAR_SEQUENCES: ReadonlyArray<readonly string[]> = [
  ["·", "+", "*", "✦", "*", "+", "·"],
  ["+", "×", "*", "✦", "*", "×", "+"],
  ["·", "✧", "✦", "*", "✧", "·"],
  ["*", "+", "✧", "✦", "✧", "+", "*"],
];

const METEOR_VARIANTS: ReadonlyArray<{ head: string; tail: string }> = [
  { head: "✦", tail: "═══···" },
  { head: "✧", tail: "━━─··" },
  { head: "★", tail: "───···" },
  { head: "✴", tail: "══··" },
];

const METEOR_TINTS: readonly StarTint[] = ["docx", "excel", "amber", "md", "ink"];

// Curated perimeter sky slots flanking the PAGEY hero and action cards.
const WELCOME_STAR_SLOTS: readonly StarSlot[] = [
  { x: 6, y: 11, tint: "docx", size: "md", seqIdx: 0 },
  { x: 14, y: 15, tint: "ink", size: "lg", seqIdx: 2 },
  { x: 22, y: 10, tint: "excel", size: "sm", seqIdx: 1 },
  { x: 30, y: 14, tint: "amber", size: "lg", seqIdx: 3 },
  { x: 41, y: 8, tint: "docx", size: "sm", seqIdx: 0 },
  { x: 58, y: 8, tint: "excel", size: "md", seqIdx: 2 },
  { x: 70, y: 13, tint: "excel", size: "lg", seqIdx: 3 },
  { x: 78, y: 9, tint: "md", size: "sm", seqIdx: 1 },
  { x: 86, y: 16, tint: "docx", size: "lg", seqIdx: 0 },
  { x: 94, y: 12, tint: "amber", size: "md", seqIdx: 2 },
  { x: 9, y: 23, tint: "amber", size: "md", seqIdx: 1 },
  { x: 19, y: 25, tint: "docx", size: "lg", seqIdx: 3 },
  { x: 29, y: 24, tint: "md", size: "sm", seqIdx: 0 },
  { x: 72, y: 24, tint: "ink", size: "md", seqIdx: 2 },
  { x: 81, y: 26, tint: "excel", size: "lg", seqIdx: 1 },
  { x: 91, y: 23, tint: "ink", size: "md", seqIdx: 3 },
  { x: 5, y: 34, tint: "excel", size: "lg", seqIdx: 2 },
  { x: 15, y: 33, tint: "ink", size: "sm", seqIdx: 0 },
  { x: 85, y: 33, tint: "md", size: "md", seqIdx: 1 },
  { x: 95, y: 35, tint: "amber", size: "lg", seqIdx: 3 },
  { x: 5, y: 48, tint: "ink", size: "md", seqIdx: 0 },
  { x: 7, y: 61, tint: "excel", size: "lg", seqIdx: 3 },
  { x: 5, y: 74, tint: "docx", size: "sm", seqIdx: 2 },
  { x: 95, y: 47, tint: "docx", size: "lg", seqIdx: 1 },
  { x: 93, y: 60, tint: "amber", size: "md", seqIdx: 2 },
  { x: 95, y: 73, tint: "md", size: "lg", seqIdx: 0 },
  { x: 9, y: 86, tint: "md", size: "lg", seqIdx: 3 },
  { x: 18, y: 92, tint: "docx", size: "md", seqIdx: 0 },
  { x: 28, y: 88, tint: "amber", size: "sm", seqIdx: 2 },
  { x: 38, y: 93, tint: "ink", size: "lg", seqIdx: 1 },
  { x: 49, y: 90, tint: "excel", size: "md", seqIdx: 3 },
  { x: 60, y: 93, tint: "docx", size: "lg", seqIdx: 0 },
  { x: 70, y: 89, tint: "amber", size: "md", seqIdx: 2 },
  { x: 80, y: 92, tint: "excel", size: "lg", seqIdx: 1 },
  { x: 89, y: 86, tint: "ink", size: "md", seqIdx: 3 },
  { x: 95, y: 91, tint: "docx", size: "sm", seqIdx: 0 },
];

const starfieldCleanups = new WeakMap<HTMLElement, () => void>();

const DROP_ICON = `<svg viewBox="0 0 20 20" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3.5 13v2.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5V13"/>
  <path d="M10 3.5V12M6.5 8.5L10 12l3.5-3.5"/>
</svg>`;

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function makeActionCard(
  iconClass: "open" | "new",
  iconSvg: string,
  title: string,
  shortcut: string,
  subtitle: string,
  asciiTag: string,
  onClick: () => void
): HTMLButtonElement {
  const card = makeEl("button", "w-card");
  card.type = "button";
  card.dataset.accent = iconClass;
  card.onclick = onClick;

  const top = makeEl("span", "w-card-top");
  top.dataset.asciiTag = asciiTag;

  const icon = makeEl("span", `w-card-icon ${iconClass}`);
  icon.innerHTML = iconSvg;

  const kbd = makeEl("kbd", "kbd", shortcut);

  top.append(icon, kbd);

  const titleEl = makeEl("span", "w-card-title", title);
  const subEl = makeEl("span", "w-card-sub", subtitle);

  card.append(top, titleEl, subEl);
  return card;
}

function makeShortcutHint(combo: string, label: string): HTMLElement {
  const span = makeEl("span", "w-shortcut-hint");
  const kbd = makeEl("kbd", "kbd", combo);
  span.append(kbd, document.createTextNode(` ${label}`));
  return span;
}

function buildDropZone(): HTMLElement {
  const emptyDrop = makeEl("div", "w-empty-drop");

  const dropIcon = makeEl("span", "w-empty-drop-icon");
  dropIcon.innerHTML = DROP_ICON;

  const dropTitle = makeEl("div", "w-empty-drop-title", "拖拽文件到此处即可打开");

  const formats = makeEl("div", "w-empty-drop-formats");
  for (const spec of DOC_FORMATS) {
    const chip = makeEl("span", "w-drop-chip", spec.ext);
    chip.dataset.fmt = spec.id;
    formats.appendChild(chip);
  }

  emptyDrop.append(dropIcon, dropTitle, formats);
  return emptyDrop;
}

function buildRecentRow(item: RecentItem, opts: WelcomeOpts): HTMLElement {
  const kind = badgeKind(item.kind, item.name);

  const row = makeEl("div", "w-recent-item");
  row.setAttribute("role", "button");
  row.tabIndex = 0;

  const fileIcon = makeEl("span", `w-file-icon ${kind}`);
  fileIcon.innerHTML =
    kind === "md"
      ? ICONS.md
      : kind === "docx"
        ? ICONS.doc
        : kind === "xlsx" || kind === "csv"
          ? ICONS.sheet
          : ICONS.codeFile;

  const info = makeEl("div", "w-recent-info");

  const nameRow = makeEl("div", "w-recent-name-row");
  const nameEl = makeEl("span", "w-recent-name", item.name);
  const badge = makeEl("span", `w-badge ${kind}`, kind.toUpperCase());
  nameRow.append(nameEl, badge);

  const pathEl = makeEl("div", "w-recent-path", formatDir(item.path));
  pathEl.title = item.path;

  info.append(nameRow, pathEl);

  const trailing = makeEl("div", "w-recent-trailing");
  const timeEl = makeEl("span", "w-recent-time", formatRelativeTime(item.openedAt));
  const actionsEl = makeEl("div", "w-recent-actions");

  if (opts.onRevealRecent) {
    const revealBtn = makeEl("button", "w-recent-reveal");
    revealBtn.type = "button";
    revealBtn.title = "打开文件所在位置";
    revealBtn.setAttribute("aria-label", "打开文件所在位置");
    revealBtn.innerHTML = ICONS.reveal;
    revealBtn.onclick = (e) => {
      e.stopPropagation();
      opts.onRevealRecent?.(item.path);
    };
    revealBtn.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") e.stopPropagation();
    };
    actionsEl.appendChild(revealBtn);
  }

  const delBtn = makeEl("button", "w-recent-del");
  delBtn.type = "button";
  delBtn.title = "从最近列表中移除";
  delBtn.setAttribute("aria-label", "移除");
  delBtn.innerHTML = ICONS.close;
  delBtn.onclick = (e) => {
    e.stopPropagation();
    opts.onRemoveRecent(item.path);
  };
  delBtn.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
  };

  actionsEl.appendChild(delBtn);
  trailing.append(timeEl, actionsEl);

  row.onclick = () => opts.onOpenRecent(item.path);
  row.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      opts.onOpenRecent(item.path);
    }
  };
  row.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const menuItems: MenuItem[] = [
      { label: "打开文件", icon: ICONS.file, onSelect: () => opts.onOpenRecent(item.path) },
    ];
    if (opts.onRevealRecent) {
      menuItems.push({
        label: "打开文件所在位置",
        icon: ICONS.reveal,
        onSelect: () => opts.onRevealRecent?.(item.path),
      });
    }
    if (opts.onCopyRecentPath) {
      menuItems.push({
        label: "复制文件路径",
        icon: ICONS.copy,
        onSelect: () => opts.onCopyRecentPath?.(item.path),
      });
    }
    menuItems.push(
      { type: "sep" },
      {
        label: "从最近列表中移除",
        icon: ICONS.trash,
        danger: true,
        onSelect: () => opts.onRemoveRecent(item.path),
      }
    );
    openMenu({ x: e.clientX, y: e.clientY }, menuItems);
  };

  row.append(fileIcon, info, trailing);
  return row;
}

function buildRecentPanel(opts: WelcomeOpts): HTMLElement {
  const recent = makeEl("section", "w-recent");
  recent.setAttribute("aria-label", "历史文件");

  const panel = makeEl("div", "w-recent-panel");
  const head = makeEl("div", "w-recent-head");

  const titleWrap = makeEl("div", "w-recent-title-wrap");
  const iconEl = makeEl("span", "w-recent-icon");
  iconEl.innerHTML = ICONS.clock;
  const titleEl = makeEl("span", "w-recent-title", "历史文件");
  titleWrap.append(iconEl, titleEl);

  const hasRecent = opts.recent.length > 0;
  if (hasRecent) {
    titleWrap.appendChild(makeEl("span", "w-recent-count", String(opts.recent.length)));
  }

  head.appendChild(titleWrap);

  if (hasRecent) {
    const clearBtn = makeEl("button", "w-recent-clear", "清空");
    clearBtn.type = "button";
    clearBtn.onclick = () => opts.onClearRecent();
    head.appendChild(clearBtn);
  }

  panel.appendChild(head);

  if (hasRecent) {
    const list = makeEl("div", "w-recent-list");
    for (const item of opts.recent) {
      list.appendChild(buildRecentRow(item, opts));
    }
    panel.appendChild(list);
  } else {
    const empty = makeEl("div", "w-recent-empty");
    const emptyIcon = makeEl("span", "w-recent-empty-icon");
    emptyIcon.innerHTML = ICONS.clock;
    const emptyTitle = makeEl("div", "w-recent-empty-title", "暂无历史文件");
    const emptySub = makeEl("div", "w-recent-empty-sub", "打开或保存的文档会显示在这里");
    empty.append(emptyIcon, emptyTitle, emptySub);
    panel.appendChild(empty);
  }

  recent.appendChild(panel);
  return recent;
}

function classifyAsciiRun(ch: string): "solid" | "shadow" | "space" {
  if (ch === "█") return "solid";
  if (/[╔╗╚╝═║]/.test(ch)) return "shadow";
  return "space";
}

function buildAsciiLogo(): HTMLElement {
  const pre = makeEl("pre", "w-ascii-logo");
  pre.setAttribute("role", "img");
  pre.setAttribute("aria-label", "Pagey");

  PAGEY_ASCII_LINES.forEach((line, i) => {
    let idx = 0;
    while (idx < line.length) {
      const kind = classifyAsciiRun(line.charAt(idx));
      let end = idx + 1;
      while (end < line.length && classifyAsciiRun(line.charAt(end)) === kind) end++;
      const segment = line.slice(idx, end);
      if (kind === "solid") {
        pre.appendChild(makeEl("span", "w-ascii-solid", segment));
      } else if (kind === "shadow") {
        pre.appendChild(makeEl("span", "w-ascii-shadow", segment));
      } else {
        pre.appendChild(document.createTextNode(segment));
      }
      idx = end;
    }
    if (i < PAGEY_ASCII_LINES.length - 1) {
      pre.appendChild(document.createTextNode("\n"));
    }
  });

  return pre;
}

function buildHeroTagline(): HTMLElement {
  const sub = makeEl("div", "w-sub");
  sub.setAttribute(
    "aria-label",
    "YOUR FIRST-CHOICE EDITOR FOR EXCEL, DOCX, MARKDOWN, CSV, YAML, JSON, JSONL, XML, SQL, TXT"
  );

  const prefix = makeEl("span", "w-sub-prefix", "YOUR FIRST-CHOICE EDITOR FOR");

  const roller = makeEl("span", "w-sub-roller");
  roller.setAttribute("aria-hidden", "true");

  const track = makeEl("span", "w-sub-track");
  const rollFormats = [...HERO_FORMAT_ORDER, HERO_FORMAT_ORDER[0]!];
  for (const fmtId of rollFormats) {
    const spec = getDocFormat(fmtId);
    const word = makeEl("span", "w-sub-word", spec.heroLabel);
    word.dataset.fmt = spec.id;
    track.appendChild(word);
  }

  roller.appendChild(track);
  sub.append(prefix, roller);
  return sub;
}

function buildStarfield(container: HTMLElement): HTMLElement {
  const field = makeEl("div", "w-starfield");
  field.setAttribute("aria-hidden", "true");

  const stars = WELCOME_STAR_SLOTS.map((slot) => {
    const seq = STAR_SEQUENCES[slot.seqIdx % STAR_SEQUENCES.length]!;
    const el = makeEl("span", "w-star", seq[0]);
    el.dataset.tint = slot.tint;
    el.dataset.size = slot.size;
    el.style.left = `${slot.x}%`;
    el.style.top = `${slot.y}%`;
    field.appendChild(el);
    return { el, seq, active: false, timers: [] as number[] };
  });

  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (reducedMotion) {
    [0, 5, 9, 12, 16].forEach((idx, i) => {
      const s = stars[idx];
      if (s) s.el.textContent = i % 2 === 0 ? "✧" : "+";
    });
    return field;
  }

  let schedulerTimer = 0;
  let meteorWaveTimer = 0;
  let stopped = false;
  const meteorTimers = new Set<number>();
  const activeMeteors = new Set<HTMLElement>();

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(schedulerTimer);
    window.clearTimeout(meteorWaveTimer);
    schedulerTimer = 0;
    meteorWaveTimer = 0;
    document.removeEventListener("visibilitychange", onVisibility);
    for (const s of stars) {
      for (const tid of s.timers) window.clearTimeout(tid);
      s.timers.length = 0;
      s.active = false;
    }
    for (const tid of meteorTimers) window.clearTimeout(tid);
    meteorTimers.clear();
    for (const m of activeMeteors) m.remove();
    activeMeteors.clear();
  };

  const spawnMeteor = (delayMs: number, bandIdx: number): void => {
    if (stopped || !field.isConnected) return;
    const variant = METEOR_VARIANTS[Math.floor(Math.random() * METEOR_VARIANTS.length)]!;
    const tint = METEOR_TINTS[Math.floor(Math.random() * METEOR_TINTS.length)]!;

    const startX = 28 + Math.random() * 68;
    const startY = 3 + ((bandIdx * 13 + Math.random() * 14) % 46);
    const angle = -(22 + Math.random() * 14);
    const dist = -(280 + Math.random() * 200);
    const dur = 900 + Math.floor(Math.random() * 580);

    const el = makeEl("span", "w-meteor");
    el.dataset.tint = tint;
    el.style.left = `${startX.toFixed(1)}%`;
    el.style.top = `${startY.toFixed(1)}%`;
    el.style.setProperty("--m-angle", `${angle.toFixed(1)}deg`);
    el.style.setProperty("--m-dist", `${dist.toFixed(0)}px`);
    el.style.setProperty("--m-dur", `${dur}ms`);
    el.style.setProperty("--m-delay", `${delayMs}ms`);

    const head = makeEl("span", "w-meteor-head", variant.head);
    const tail = makeEl("span", "w-meteor-tail", variant.tail);
    el.append(head, tail);

    field.appendChild(el);
    activeMeteors.add(el);

    let done = false;
    let fallbackTid = 0;
    const onDone = (): void => {
      if (done) return;
      done = true;
      window.clearTimeout(fallbackTid);
      meteorTimers.delete(fallbackTid);
      el.removeEventListener("animationend", onDone);
      el.remove();
      activeMeteors.delete(el);
    };
    el.addEventListener("animationend", onDone, { once: true });
    fallbackTid = window.setTimeout(onDone, delayMs + dur + 400);
    meteorTimers.add(fallbackTid);
  };

  const launchMeteorShower = (): void => {
    if (stopped || !field.isConnected) return;
    const count = 3 + Math.floor(Math.random() * 2);
    const bands = [0, 1, 2, 3];
    for (let i = bands.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [bands[i], bands[j]] = [bands[j]!, bands[i]!];
    }
    for (let i = 0; i < count; i++) {
      const delay = Math.floor(Math.random() * 1101);
      spawnMeteor(delay, bands[i]!);
    }
  };

  const scheduleMeteorWave = (initial = false): void => {
    if (stopped) return;
    const waitMs = initial ? 900 : 6800 + Math.floor(Math.random() * 5200);
    meteorWaveTimer = window.setTimeout(() => {
      meteorWaveTimer = 0;
      if (stopped || !field.isConnected) {
        stop();
        return;
      }
      if (!document.hidden) {
        launchMeteorShower();
      }
      scheduleMeteorWave(false);
    }, waitMs);
  };

  const twinkleStar = (idx: number, initialDelay = 0): void => {
    const s = stars[idx];
    if (!s || s.active || stopped) return;
    s.active = true;
    const stepMs = 130 + Math.floor(Math.random() * 45);
    const peakIdx = Math.floor(s.seq.length / 2);

    s.seq.forEach((glyph, frame) => {
      const tid = window.setTimeout(() => {
        if (stopped || !field.isConnected) {
          stop();
          return;
        }
        s.el.textContent = glyph;
        const isLit = frame > 0 && frame < s.seq.length - 1;
        const isPeak = frame === peakIdx;
        s.el.classList.toggle("is-lit", isLit);
        s.el.classList.toggle("is-peak", isPeak);
        if (frame === s.seq.length - 1) {
          s.active = false;
          s.timers.length = 0;
        }
      }, initialDelay + frame * stepMs);
      s.timers.push(tid);
    });
  };

  const scheduleNext = (): void => {
    if (stopped) return;
    const waitMs = 420 + Math.floor(Math.random() * 400);
    schedulerTimer = window.setTimeout(() => {
      if (stopped || !field.isConnected) {
        stop();
        return;
      }
      if (!document.hidden) {
        const resting: number[] = [];
        let activeCount = 0;
        stars.forEach((s, i) => {
          if (s.active) activeCount++;
          else resting.push(i);
        });
        const burst = activeCount < 5 ? 3 : activeCount < 8 ? 2 : activeCount < 11 ? 1 : 0;
        for (let b = 0; b < burst && resting.length > 0; b++) {
          const pick = Math.floor(Math.random() * resting.length);
          const starIdx = resting.splice(pick, 1)[0]!;
          twinkleStar(starIdx, b * 120);
        }
      }
      scheduleNext();
    }, waitMs);
  };

  const onVisibility = (): void => {
    if (document.hidden) {
      window.clearTimeout(schedulerTimer);
      window.clearTimeout(meteorWaveTimer);
      schedulerTimer = 0;
      meteorWaveTimer = 0;
    } else if (!stopped && field.isConnected) {
      if (schedulerTimer === 0) scheduleNext();
      if (meteorWaveTimer === 0) scheduleMeteorWave(false);
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  // Seed an initial sparkle wave so the welcome sky feels lively immediately.
  const initialPool = stars.map((_, i) => i);
  for (let i = 0; i < 8 && initialPool.length > 0; i++) {
    const pick = Math.floor(Math.random() * initialPool.length);
    const starIdx = initialPool.splice(pick, 1)[0]!;
    twinkleStar(starIdx, 60 + i * 130);
  }
  scheduleNext();
  scheduleMeteorWave(true);

  starfieldCleanups.set(container, stop);
  return field;
}

export function renderWelcome(container: HTMLElement, opts: WelcomeOpts): void {
  starfieldCleanups.get(container)?.();
  starfieldCleanups.delete(container);
  container.innerHTML = "";

  const wrap = makeEl("div", "welcome");
  const shell = makeEl("div", "w-shell");

  /* ---- hero ---- */
  const hero = makeEl("div", "w-hero");
  hero.append(buildAsciiLogo(), buildHeroTagline());

  /* ---- body ---- */
  const cards = makeEl("div", "w-cards");
  cards.append(
    makeActionCard(
      "open",
      ICONS.file,
      "打开文件",
      "⌘O",
      "支持 .xlsx / .docx / .md / .csv 等 10 种格式",
      "01 / OPEN",
      opts.onOpen
    ),
    makeActionCard(
      "new",
      ICONS.plus,
      "新建文件",
      "⌘N",
      "自选 10 种文档与代码格式 · 默认 Markdown",
      "02 / NEW",
      opts.onNew
    )
  );

  const left = makeEl("div", "w-left");
  left.append(cards, buildDropZone());

  const body = makeEl("div", "w-body");
  body.append(left, buildRecentPanel(opts));

  /* ---- footer shortcut hints ---- */
  const shortcuts = makeEl("div", "w-shortcuts");
  shortcuts.append(
    makeShortcutHint("⌘O", "打开"),
    makeShortcutHint("⌘N", "新建文件"),
    makeShortcutHint("⌘T", "新建标签页"),
    makeShortcutHint("⌘/", "快捷键")
  );

  shell.append(hero, body, shortcuts);
  wrap.append(buildStarfield(container), shell);
  container.appendChild(wrap);
}
