import { buildScoreboard, compareProblemAlias, formatClock } from "./core.js";
import {
  DEFAULT_SHIFT_MOTION,
  computeAutoPage,
  computePageCount,
  computePageWindow,
  diffRanks,
  firstBloodColor,
  formatCountdown,
  indexById,
  msUntilNextPage,
  normalizeBigscreenOptions,
  normalizePageIndex,
  shiftDurationMs,
} from "./bigscreen-core.js";

/* -------------------------------------------------------------------------- */
/* 基础                                                                        */
/* -------------------------------------------------------------------------- */

const $ = (selector, root = document) => root.querySelector(selector);

const params = new URLSearchParams(location.search);
let intervalParam = params.get("interval");
let minuteParam = params.get("min");
let sizeParam = params.get("size") || params.get("pageSize");
// URL 里显式给出的参数优先；没有给出的部分跟随主页面「设置 → 大屏」里的配置。
let hasSizeParam = Boolean(sizeParam);
let hasIntervalParam = Boolean(intervalParam || minuteParam);
let rawIntervalSeconds = intervalParam || (minuteParam ? Number(minuteParam) * 60 : undefined);
let OPTIONS = normalizeBigscreenOptions({
  pageSize: sizeParam || undefined,
  intervalSeconds: rawIntervalSeconds,
});

/** 由服务端设置推导大屏参数（URL 参数覆盖设置）。 */
function bigscreenOptionsFrom(settings) {
  const bigscreen = settings?.bigscreen || {};
  return normalizeBigscreenOptions({
    pageSize: hasSizeParam ? sizeParam : bigscreen.pageSize,
    intervalSeconds: hasIntervalParam ? rawIntervalSeconds : bigscreen.intervalSeconds,
  });
}

/** 主页面改了「每屏队伍数 / 翻页间隔」后，已打开的大屏窗口自动跟随。 */
let settingsSignature = null;
function applySettingsOptions(settings) {
  const big = settings?.bigscreen || {};
  const sig = `${big.pageSize ?? ""}|${big.intervalSeconds ?? ""}`;
  const settingsChanged = settingsSignature != null && sig !== settingsSignature;
  settingsSignature = sig;
  // 主页面（或另一个大屏窗口）改了设置：地址栏里的一次性参数让位，
  // 否则这个标签页会被 ?size=&interval= 永久钉死，主界面怎么改都没反应。
  if (settingsChanged && (hasSizeParam || hasIntervalParam)) {
    hasSizeParam = false;
    hasIntervalParam = false;
    sizeParam = null;
    intervalParam = null;
    minuteParam = null;
    rawIntervalSeconds = undefined;
    const url = new URL(location.href);
    url.searchParams.delete("size");
    url.searchParams.delete("pageSize");
    url.searchParams.delete("interval");
    url.searchParams.delete("min");
    history.replaceState(null, "", url);
  }
  const next = bigscreenOptionsFrom(settings);
  if (next.pageSize === OPTIONS.pageSize && next.intervalMs === OPTIONS.intervalMs) return;
  const sizeChanged = next.pageSize !== OPTIONS.pageSize;
  OPTIONS = next;
  if (sizeChanged) {
    measureLayout();
    applyPageTransform(false);
  }
  if (S.board) {
    const elapsed = currentElapsed();
    updateChrome(elapsed);
    updatePager(elapsed, true);
  }
}

const els = {
  app: $(".bs-app"),
  title: $("#bsTitle"),
  sub: $("#bsSub"),
  clock: $("#bsClock"),
  clockSub: $("#bsClockSub"),
  pageRange: $("#bsPageRange"),
  pageMeta: $("#bsPageMeta"),
  modeBadge: $("#bsModeBadge"),
  freezeBadge: $("#bsFreezeBadge"),
  conn: $("#bsConn"),
  progress: $("#bsProgress"),
  head: $("#bsHead"),
  viewport: $("#bsViewport"),
  track: $("#bsTrack"),
  hint: $("#bsHint"),
  empty: $("#bsEmpty"),
  cfgToggle: $("#bsConfigToggle"),
  cfgPanel: $("#bsConfig"),
  cfgSize: $("#bsCfgSize"),
  cfgInterval: $("#bsCfgInterval"),
  cfgNote: $("#bsCfgNote"),
  cfgStatus: $("#bsCfgStatus"),
  cfgApply: $("#bsCfgApply"),
  cfgClose: $("#bsCfgClose"),
  cfgCancel: $("#bsCfgClose2"),
  reveal: $("#bsReveal"),
  revealLabel: $("#bsRevealLabel"),
  revealTeam: $("#bsRevealTeam"),
  revealSkip: $("#bsRevealSkip"),
  award: $("#bsAward"),
  awardTitle: $("#bsAwardTitle"),
  awardTeam: $("#bsAwardTeam"),
  awardOrg: $("#bsAwardOrg"),
  awardRank: $("#bsAwardRank"),
  toast: $("#bsToast"),
};

const S = {
  ranklist: null,
  session: null,
  settings: null,
  team: null,
  submissions: [],
  board: null,
  prevRows: [],
  boardSig: "",
  headSig: "",
  pageIndex: 0,
  pageReady: false,
  pageTransformKey: "",
  pageLayoutKey: "",
  manual: false,
  manualPage: 0,
  rowNodes: new Map(),
  rowSig: new Map(),
  rowAnims: new Map(),
  layout: { rowH: 32, viewportH: 0 },
  lastElapsed: null,
  configOpen: false,
  pageTimer: 0,
  sse: null,
  opened: false,
  lastSecond: -1,
  pageMetaText: "",
  connected: null,
  lastPhase: null,
  snapNext: false,
  revealFromUrl: new URLSearchParams(location.search).get("reveal") === "1",
};

const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || false;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return char;
    }
  });
}

/* -------------------------------------------------------------------------- */
/* 时钟（与主页面同一套服务端权威对时逻辑）                                     */
/* -------------------------------------------------------------------------- */

const clock = {
  offsetMs: 0,
  hasOffset: false,
  anchorElapsedMs: 0,
  anchorServerMs: 0,
  status: "ready",
};

function durationMs() {
  return S.ranklist?.contest?.durationMs || S.session?.durationMs || 5 * 3600 * 1000;
}

function serverNow() {
  return Date.now() + clock.offsetMs;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function currentElapsed() {
  const base = clamp(clock.anchorElapsedMs, 0, durationMs());
  if (clock.status !== "running") return base;
  return clamp(base + Math.max(0, serverNow() - clock.anchorServerMs), 0, durationMs());
}

function applyClockSample(sample, { force = false } = {}) {
  if (!sample) return;
  const sNow = Number(sample.serverNow);
  const elapsed = Number(sample.elapsedMs);
  if (!Number.isFinite(sNow) || !Number.isFinite(elapsed)) return;
  const measured = sNow - Date.now();
  if (!clock.hasOffset) {
    clock.offsetMs = measured;
    clock.hasOffset = true;
  } else if (Math.abs(measured - clock.offsetMs) < 5000) {
    clock.offsetMs = clock.offsetMs * 0.7 + measured * 0.3;
  }
  if (!force && clock.anchorServerMs && sNow + 50 < clock.anchorServerMs) return;
  let next = clamp(elapsed, 0, durationMs());
  if (!force && clock.status === "running" && sample.status === "running") {
    next = Math.max(next, currentElapsed());
  }
  clock.anchorElapsedMs = next;
  clock.anchorServerMs = sNow;
  clock.status = sample.status || clock.status;
}

function resetClockFromSession() {
  if (!S.session) return;
  applyClockSample(
    { serverNow: Number(S.session.serverNow) || serverNow(), elapsedMs: S.session.elapsedMs, status: S.session.status },
    { force: true },
  );
}

const PHASE_LABEL = {
  ready: "等待开始",
  running: "进行中",
  paused: "已暂停",
  finished: "终榜",
};

function phaseOf(elapsed) {
  if (!S.session) return "ready";
  const total = durationMs();
  if (S.session.status === "ready") return elapsed > 0 ? "paused" : "ready";
  if (elapsed >= total - 200) return "finished";
  if (S.session.status === "paused") return "paused";
  if (S.session.status === "finished") return "finished";
  return "running";
}

/* -------------------------------------------------------------------------- */
/* 布局                                                                        */
/* -------------------------------------------------------------------------- */

function gridTemplate(problemCount) {
  return `var(--bs-col-rank) var(--bs-col-team) var(--bs-col-solved) var(--bs-col-penalty) repeat(${problemCount}, minmax(0, 1fr))`;
}

/** 一屏固定展示 pageSize 支队伍：行高由视口高度反推，保证整页刚好铺满。 */
function measureLayout() {
  const viewportH = els.viewport.clientHeight;
  if (!viewportH) return false;
  const changed = Math.abs(viewportH - S.layout.viewportH) > 0.5;
  S.layout = { rowH: viewportH / OPTIONS.pageSize, viewportH };
  document.documentElement.style.setProperty("--bs-row-h", `${S.layout.rowH}px`);
  if (changed) applyPageTransform(false);
  return changed;
}

function applyPageTransform(animate) {
  const { rowH, viewportH } = S.layout;
  const rows = els.track.children.length;
  if (!rowH || !viewportH) return;
  const maxOffset = Math.max(0, rows * rowH - viewportH);
  const offset = Math.min(S.pageIndex * OPTIONS.pageSize * rowH, maxOffset);
  // 行高 / 视口变了，位移的像素基准就变了，此时必须让飞行中的行落位重来；
  // 只是翻页的话不动它们，正在匀速上升的队伍可以继续滚完。
  const layoutKey = `${rowH}|${viewportH}`;
  if (layoutKey !== S.pageLayoutKey) {
    S.pageLayoutKey = layoutKey;
    clearRowMotion();
  }
  // 位置没变就别动：每次刷新都会走到这里，若无条件重置，
  // 会把正在匀速上升的队伍动画直接掐断（看上去就是「从原位跳过去」）。
  const key = `${offset}|${layoutKey}`;
  if (key === S.pageTransformKey) return;
  S.pageTransformKey = key;
  const easing = "linear";
  const animating = animate && !reducedMotion;
  // 只在翻页滚动期间提升为合成层；平时撤掉，避免整块榜单文字被栅格化后发虚。
  els.track.style.willChange = animating ? "transform" : "";
  els.track.style.transition = animating ? `transform 1500ms ${easing}` : "none";
  els.track.style.transform = `translate3d(0, ${-offset}px, 0)`;
  if (!animating) {
    // 强制回流，避免后续翻页沿用这一次的瞬移过渡。
    void els.track.offsetHeight;
    els.track.style.transition = "";
  } else {
    window.clearTimeout(S.pageTimer);
    S.pageTimer = window.setTimeout(() => {
      els.track.style.willChange = "";
    }, 1600);
  }
}

/* -------------------------------------------------------------------------- */
/* 渲染：表头                                                                  */
/* -------------------------------------------------------------------------- */

function renderHead(board) {
  const problems = S.ranklist.problems;
  const blindSet = board.ccpc?.blindActive ? new Set(board.ccpc.revealedIndices) : null;
  const stats = board.problemStats || [];
  const sig = `${problems.map((p) => p.alias).join(",")}|${stats.map((s) => s.solved).join(",")}|${
    blindSet ? [...blindSet].join(",") : "all"
  }`;
  if (sig === S.headSig) return;
  S.headSig = sig;

  document.documentElement.style.setProperty("--bs-cols", gridTemplate(problems.length));
  const head = [
    `<div class="bs-hcell rank">排名</div>`,
    `<div class="bs-hcell team">队伍 / 学校</div>`,
    `<div class="bs-hcell solved">题数</div>`,
    `<div class="bs-hcell penalty">罚时</div>`,
  ];
  for (let i = 0; i < problems.length; i += 1) {
    const blind = blindSet && !blindSet.has(i);
    // 表头小圆点 = 该题一血颜色，方便观众把格子颜色对回题号。
    const fbStyle = blind ? "" : ` style="--fb:${firstBloodColor(i)}"`;
    head.push(
      `<div class="bs-hcell prob${blind ? " blind" : ""}"${fbStyle} title="${escapeHtml(
        blind ? "题号未公开（CCPC 新榜）" : `problem ${problems[i].alias}`,
      )}"><b>${blind ? "?" : escapeHtml(problems[i].alias)}</b><i>${
        blind ? "—" : Number(stats[i]?.solved) || 0
      }</i></div>`,
    );
  }
  els.head.innerHTML = head.join("");
}

/* -------------------------------------------------------------------------- */
/* 渲染：队伍行                                                                 */
/* -------------------------------------------------------------------------- */

function rowClass(row) {
  const cls = ["bs-row"];
  if (row.isOwn) cls.push("is-own");
  if (row.official === false) cls.push("unofficial");
  if (row.medal) cls.push(`medal-${row.medal}`);
  return cls.join(" ");
}

function cellHtml(cell, blind, justAc, fbColor) {
  if (blind) return `<div class="bs-cell blind"><b>?</b></div>`;
  const tries = Number(cell?.t) || 0;
  const frozen = Number(cell?.frozenTries) || 0;
  if (!cell || (!tries && !cell.s && !cell.pending && !frozen)) {
    return `<div class="bs-cell empty"></div>`;
  }
  const acClass = justAc ? " just-ac" : "";
  if (cell.s) {
    // 一血用「这道题专属」的颜色，跟普通通过的绿色区分开。
    const style = cell.fb && fbColor ? ` style="--fb:${fbColor}"` : "";
    return `<div class="bs-cell on${cell.fb ? " first" : ""}${acClass}"${style}><b>${
      cell.a == null ? "AC" : `${cell.a}′`
    }</b><i>${tries}</i></div>`;
  }
  if (cell.pending) {
    return `<div class="bs-cell pending"><b>?</b><i>${tries + frozen || 1}</i></div>`;
  }
  return `<div class="bs-cell off"><b>${tries}</b></div>`;
}

function rowHtml(row, board, prevRow, rise) {
  const problems = S.ranklist.problems;
  const blindSet = board.ccpc?.blindActive ? new Set(board.ccpc.revealedIndices) : null;
  const cells = [];
  for (let p = 0; p < problems.length; p += 1) {
    const cell = row.cells[p];
    const prevCell = prevRow?.cells?.[p];
    const justAc = Boolean(cell?.s) && !prevCell?.s;
    cells.push(cellHtml(cell, blindSet && !blindSet.has(p), justAc, firstBloodColor(p)));
  }
  // 名次始终居中；「↑N」徽标绝对定位在队伍栏右侧，不会把名次数字挤歪。
  const rank = `<div class="bs-rank">${row.rank || ""}</div>`;
  const badges = row.isOwn ? '<span class="bs-you">YOU</span>' : "";
  const riseBadge = rise ? `<span class="bs-rise">↑${rise.delta}</span>` : "";
  return (
    `${rank}<div class="bs-team"><span class="bs-name">${escapeHtml(row.name)}</span>` +
    `<span class="bs-org">${escapeHtml(row.organization || "")}</span>${badges}${riseBadge}</div>` +
    `<div class="bs-solved">${row.solved}</div>` +
    `<div class="bs-penalty">${row.penalty || 0}</div>${cells.join("")}`
  );
}

function rowSignature(row) {
  return `${row.rank}|${row.solved}|${row.penalty}|${row.name}|${row.organization}|${row.isOwn ? 1 : 0}|${
    row.official === false ? 0 : 1
  }|${row.medal || ""}|${row.cells
    .map((c) => `${c.s}${c.t}.${c.pending ? 1 : 0}.${c.frozenTries || 0}${c.fb ? "F" : ""}`)
    .join(",")}`;
}

/**
 * 队伍排名上升时不做「瞬间跳格」：
 * 先把每一行放回它上一帧的位置，再**匀速**回到新位置，
 * 视觉上就是这支队伍沿着榜单一路向上滚，其他队伍顺势让位。
 *
 * 匀速的做法：所有行共用同一个速度（px/s），每行时长 = 位移 ÷ 速度（见 shiftDurationMs），
 * 并且用 linear 缓动。这样上升 200 名的队伍会以稳定的速度滚上去，不会先快后慢。
 * 动画用 Web Animations API，结束时把行内样式彻底清掉，避免残留 transform 让行错位。
 */
const SHIFT_MOTION = {
  speedPxPerSec: DEFAULT_SHIFT_MOTION.speedPxPerSec,
  minMs: DEFAULT_SHIFT_MOTION.minMs,
  maxMs: DEFAULT_SHIFT_MOTION.maxMs,
};

function resetRowMotion(id) {
  const node = S.rowNodes.get(id);
  const anim = S.rowAnims.get(id);
  if (anim) {
    try {
      anim.cancel();
    } catch {
      /* 已结束的动画取消失败可以忽略 */
    }
    S.rowAnims.delete(id);
  }
  if (node) {
    node.style.transform = "";
    node.classList.remove("flipping", "rising");
  }
}

/** 把上一批上升动画全部收干净（新一轮开始时调用，避免残留位移）。 */
function clearRowMotion() {
  for (const id of [...S.rowAnims.keys()]) resetRowMotion(id);
}

/** 读一行当前的视觉位移（px，向上为负），用于在动画中途接力时不跳变。 */
function rowOffsetY(node) {
  const transform = getComputedStyle(node).transform;
  if (!transform || transform === "none") return 0;
  try {
    return new DOMMatrixReadOnly(transform).m42 || 0;
  } catch {
    return 0;
  }
}

function animateShifts(prevIndex, rows) {
  const { rowH } = S.layout;
  if (reducedMotion || !rowH || !prevIndex.size) return;
  const size = OPTIONS.pageSize;
  const start = S.pageIndex * size - size;
  const end = S.pageIndex * size + 2 * size;
  const moving = [];

  rows.forEach((row, index) => {
    const prev = prevIndex.get(row.id);
    if (prev == null) return;
    // 只要「旧位置」或「新位置」在可见带里，就让它从**真实的旧位置**滚过来；
    // 不做距离裁剪，避免上升队伍从屏幕边缘凭空冒出来。
    if (index < start || index > end) {
      if (prev < start || prev > end) return;
    }
    const node = S.rowNodes.get(row.id);
    if (!node) return;
    const base = (prev - index) * rowH;
    const inFlight = S.rowAnims.has(row.id);
    // 正在上升的行又遇到一次刷新：从它此刻的视觉位置接着滚，
    // 而不是瞬移回「旧名次」再重新出发。
    const dy = base + (inFlight ? rowOffsetY(node) : 0);
    if (!dy) return;
    if (inFlight && !base) return; // 目标名次没变，让当前这段匀速动画自己跑完
    moving.push({ id: row.id, node, dy, distance: Math.abs(dy), inFlight });
  });

  if (!moving.length) return;

  // 先落位到起点（已飞行的行按当前视觉位置续接），再统一启动动画。
  for (const item of moving) {
    item.node.style.transform = `translate3d(0, ${item.dy}px, 0)`;
    item.node.classList.add("flipping", "rising");
  }
  void els.track.offsetHeight; // 强制提交「上一帧位置」，动画才有起点

  for (const item of moving) {
    if (item.inFlight) {
      const old = S.rowAnims.get(item.id);
      if (old) {
        try {
          old.cancel();
        } catch {
          /* 已结束的动画取消失败可以忽略 */
        }
      }
    }
    const duration = shiftDurationMs(item.distance, SHIFT_MOTION);
    const anim = item.node.animate(
      [
        { transform: `translate3d(0, ${item.dy}px, 0)` },
        { transform: "translate3d(0, 0, 0)" },
      ],
      { duration, easing: "linear", fill: "forwards" },
    );
    S.rowAnims.set(item.id, anim);
    anim.onfinish = () => resetRowMotion(item.id);
  }
}

function flashRow(id) {
  const node = S.rowNodes.get(id);
  if (!node || reducedMotion) return;
  node.classList.remove("bs-flash");
  void node.offsetWidth;
  node.classList.add("bs-flash");
  window.setTimeout(() => node.classList.remove("bs-flash"), 3400);
}

function renderRows(board, { animate = true } = {}) {
  const rows = board.rows;
  const prevRows = S.prevRows;
  const prevById = new Map(prevRows.map((row) => [row.id, row]));
  const prevIndex = indexById(prevRows);
  const { rises } = diffRanks(prevRows, rows);
  // 整榜大洗牌（回放开场、拖动进度条）时不再逐队弹「↑N」，只做位置滚动，避免满屏提示。
  const showBadges = animate && rises.length > 0 && rises.length <= 8;
  const riseById = new Map((showBadges ? rises : []).map((item) => [item.id, item]));
  const track = els.track;

  const seen = new Set();
  for (const row of rows) {
    seen.add(row.id);
    let node = S.rowNodes.get(row.id);
    if (!node) {
      node = document.createElement("div");
      node.dataset.id = row.id;
      S.rowNodes.set(row.id, node);
      S.rowSig.set(row.id, "");
    }
    const sig = rowSignature(row);
    if (sig !== S.rowSig.get(row.id)) {
      S.rowSig.set(row.id, sig);
      node.className = rowClass(row);
      node.innerHTML = rowHtml(row, board, prevById.get(row.id), riseById.get(row.id));
    }
  }

  let cursor = track.firstElementChild;
  for (const row of rows) {
    const node = S.rowNodes.get(row.id);
    if (node === cursor) {
      cursor = cursor.nextElementSibling;
      continue;
    }
    track.insertBefore(node, cursor);
  }

  for (const [id, node] of [...S.rowNodes]) {
    if (seen.has(id)) continue;
    resetRowMotion(id);
    node.remove();
    S.rowNodes.delete(id);
    S.rowSig.delete(id);
  }

  if (animate) {
    animateShifts(prevIndex, rows);
    if (showBadges) {
      for (const rise of rises) flashRow(rise.id);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 顶部信息与翻页                                                              */
/* -------------------------------------------------------------------------- */

function updateChrome(elapsed) {
  const board = S.board;
  if (S.ranklist) {
    els.title.textContent = S.ranklist.contest.title;
    const wholeMinutes = OPTIONS.intervalMs % 60000 === 0;
    const intervalLabel = wholeMinutes
      ? `每 ${OPTIONS.intervalMs / 60000} 分钟`
      : `每 ${formatCountdown(OPTIONS.intervalMs)} `;
    els.sub.textContent = `${S.ranklist.teams.length} 支队伍 · ${
      S.ranklist.problems.length
    } 道题 · 一屏 ${OPTIONS.pageSize} 队 · ${intervalLabel}向下翻页`;
    els.modeBadge.textContent = board?.scoreboardMode === "ccpc" ? "CCPC" : "ICPC";
    if (board?.revealActive) {
      els.freezeBadge.textContent = "终榜揭晓中";
      els.freezeBadge.hidden = false;
    } else {
      els.freezeBadge.textContent = "封榜中";
      els.freezeBadge.hidden = !board?.freezeActive;
    }
  }
  els.clock.textContent = formatClock(elapsed);
  els.clockSub.textContent = `/ ${formatClock(durationMs())} · ${PHASE_LABEL[phaseOf(elapsed)]}`;
  const total = durationMs() || 1;
  els.progress.style.width = `${clamp((elapsed / total) * 100, 0, 100).toFixed(2)}%`;
}

function updatePagerLabels(elapsed) {
  const rows = S.board?.rows?.length || 0;
  const win = computePageWindow(S.pageIndex, rows, OPTIONS.pageSize);
  els.pageRange.textContent = rows ? `排名 ${win.startRank} – ${win.endRank}` : "暂无队伍";
  const meta = REVEAL.active
    ? `第 <b>${win.page + 1} / ${win.pageCount}</b> 页 · <b>终榜揭晓</b>`
    : S.manual
      ? `第 <b>${win.page + 1} / ${win.pageCount}</b> 页 · <b>手动</b>翻页`
      : `第 <b>${win.page + 1} / ${win.pageCount}</b> 页 · <b>${formatCountdown(
          msUntilNextPage(elapsed, OPTIONS.intervalMs),
        )}</b> 后翻页`;
  if (meta !== S.pageMetaText) {
    S.pageMetaText = meta;
    els.pageMeta.innerHTML = meta;
  }
}

function updatePager(elapsed, force = false) {
  if (REVEAL.active) {
    // 滚榜时镜头由 revealStep 控制，别让自动翻页把画面抢回去
    updatePagerLabels(elapsed);
    return;
  }
  const rows = S.board?.rows?.length || 0;
  const pageCount = computePageCount(rows, OPTIONS.pageSize);
  const target = S.manual
    ? normalizePageIndex(S.manualPage, pageCount)
    : computeAutoPage(elapsed, OPTIONS.intervalMs, pageCount);
  if (target !== S.pageIndex || force) {
    // 相邻翻页走滚动动画；拖动进度条造成的跨页跳跃直接定位，避免长距离乱滚。
    const jump = Math.abs(target - S.pageIndex);
    const animate = S.pageReady && jump > 0 && jump <= 2;
    S.pageIndex = target;
    S.pageReady = true;
    applyPageTransform(animate);
  }
  updatePagerLabels(elapsed);
}

function goPage(delta) {
  if (!S.board || REVEAL.active) return;
  const pageCount = computePageCount(S.board.rows.length, OPTIONS.pageSize);
  S.manual = true;
  S.manualPage = normalizePageIndex(S.pageIndex + delta, pageCount);
  S.pageIndex = S.manualPage;
  S.pageReady = true;
  applyPageTransform(true);
  updatePagerLabels(currentElapsed());
}

function resumeAuto() {
  S.manual = false;
  updatePager(currentElapsed(), true);
}

/* -------------------------------------------------------------------------- */
/* 大屏参数面板（每屏队伍数 / 翻页间隔）                                        */
/* -------------------------------------------------------------------------- */

function setConfigStatus(text, tone = "") {
  if (!els.cfgStatus) return;
  els.cfgStatus.textContent = text;
  els.cfgStatus.dataset.tone = tone;
}

function openConfig() {
  if (!els.cfgPanel) return;
  els.cfgSize.value = String(OPTIONS.pageSize);
  els.cfgInterval.value = String(Math.max(10, Math.round(OPTIONS.intervalMs / 1000)));
  if (els.cfgNote) els.cfgNote.hidden = !(hasSizeParam || hasIntervalParam);
  setConfigStatus("");
  els.cfgPanel.hidden = false;
  S.configOpen = true;
  els.cfgToggle?.setAttribute("aria-expanded", "true");
  els.cfgSize?.focus();
  els.cfgSize?.select?.();
}

function closeConfig() {
  if (!els.cfgPanel) return;
  els.cfgPanel.hidden = true;
  S.configOpen = false;
  els.cfgToggle?.setAttribute("aria-expanded", "false");
}

function toggleConfig() {
  if (S.configOpen) closeConfig();
  else openConfig();
}

/**
 * 应用面板里的参数：写回服务端设置（主页面「设置 → 大屏」同步变化），
 * 当前窗口立刻按新参数重排；手动改过的值优先于地址栏里的 size / interval。
 */
async function applyConfig() {
  const pageSize = Math.min(
    200,
    Math.max(5, Math.floor(Number(els.cfgSize?.value) || OPTIONS.pageSize)),
  );
  const seconds = Math.min(
    3600,
    Math.max(10, Math.floor(Number(els.cfgInterval?.value) || OPTIONS.intervalMs / 1000)),
  );
  if (els.cfgApply) els.cfgApply.disabled = true;
  setConfigStatus("正在保存…");
  try {
    const response = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bigscreen: { pageSize, intervalSeconds: seconds } }),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || `HTTP ${response.status}`);
    }
    const data = await response.json().catch(() => ({}));
    if (data?.settings) S.settings = data.settings;

    // 面板保存的是「全局设置」，所以这里反过来把地址栏里的一次性参数清掉，
    // 否则这个标签页会被 ?size=&interval= 永久钉死，主页面再怎么改设置都不生效。
    sizeParam = null;
    hasSizeParam = false;
    rawIntervalSeconds = undefined;
    intervalParam = null;
    minuteParam = null;
    hasIntervalParam = false;
    const url = new URL(location.href);
    url.searchParams.delete("size");
    url.searchParams.delete("pageSize");
    url.searchParams.delete("interval");
    url.searchParams.delete("min");
    history.replaceState(null, "", url);

    OPTIONS = normalizeBigscreenOptions({ pageSize, intervalSeconds: seconds });
    measureLayout();
    applyPageTransform(false);
    if (S.board) {
      const elapsed = currentElapsed();
      updateChrome(elapsed);
      updatePager(elapsed, true);
    }
    setConfigStatus(`已应用：一屏 ${pageSize} 队 · 每 ${formatCountdown(seconds * 1000)} 翻页`, "ok");
    closeConfig();
  } catch (error) {
    setConfigStatus(`保存失败：${error?.message || error}`, "err");
  } finally {
    if (els.cfgApply) els.cfgApply.disabled = false;
  }
}

/* -------------------------------------------------------------------------- */
/* 终榜滚榜（reveal）                                                          */
/* -------------------------------------------------------------------------- */

/**
 * 模仿正式比赛的终榜环节：封榜结束后从最后一名开始，一支一支队伍往上揭晓
 * 封榜期间被冻结的评测。每揭晓一支就重新排名，镜头跟着它滚到新的位置；
 * 不想等的话点「跳过滚榜」直接给完整终榜。
 */
const REVEAL = {
  active: false,
  done: false,
  // 当前正在处理的「行位置」：从榜尾（最后一行）往上递减。
  // 严格按位置推进，而不是按固定队伍队列——队伍因 AC 上升后，这一位换成被挤下来的队，
  // 它自己的剩余冻结题要等索引再次走到它的新名次时才继续揭晓。
  index: 0,
  revealed: new Set(), // 整队揭晓（只在跳过/收尾时整队放行）
  revealedProblems: new Map(), // teamId -> Set(题号)：逐题揭晓的进度
  pendingByTeam: new Map(), // teamId -> [题号]：封榜时被冻结的题，按题号升序
  cleared: new Set(), // 冻结提交已经全部揭晓的队伍
  awarded: new Set(), // 已经弹过奖牌 overlay 的队伍
  totalTeams: 0,
  totalProblems: 0,
  focusId: null,
  focusProblem: null, // 当前高亮的题号
  judgedProblem: null, // 刚揭晓、保留橙色边框的题号
  award: null,
  timer: 0,
};

/**
 * 对齐正式赛滚榜（参考 iccpc Award Roll，autoSpeed=1000ms）：
 * - 奖牌区外的队伍：一题一题快放（约 260ms/题），只在没引起名次变化时连续往下揭；
 * - 奖牌区内的队伍：锁定一题 → 揭晓 → 停一拍 → 顺着榜单升上去；
 * - 一支队只要还有冻结题没揭完，就不发奖；等索引再次走到它的名次时继续。
 */
const REVEAL_TIMING = {
  leadInMs: 900, // 开滚前先让观众看一眼榜尾
  skipDwellMs: 80, // 没有冻结提交的队：高亮一下就走
  fastDwellMs: 110, // 非奖牌区：锁定一题
  fastSettleMs: 150, // 非奖牌区：揭晓后停一拍
  fastGapMs: 60,
  problemDwellMs: 430, // 奖牌区：锁定一题，让观众看清队名/题号
  problemSettleMs: 460, // 揭晓后停一拍，看清对错
  climbMs: 340, // 上升动画跑一段，再判断这一位换成了谁
  gapMs: 90,
  medalGapMs: 130,
  awardMs: 1500, // 奖牌 overlay 停留
  awardFadeMs: 260,
};

function revealOptions() {
  if (!REVEAL.active) return {};
  return { revealMode: true, reveal: REVEAL.revealed, revealedProblems: REVEAL.revealedProblems };
}

/** 统一的榜单构造入口：滚榜进行中会带上「已揭晓到哪」的标记。 */
function buildBoard(extra = {}) {
  const elapsed = Number.isFinite(extra.elapsedMs) ? extra.elapsedMs : currentElapsed();
  // 大屏是给全场看的看板：封榜期间所有队伍（含本队）的提交结果都必须藏起来，
  // 只留提交次数。所以这里强制走「全榜冻结」，除非用户明确关掉了封榜。
  const freezeMode = S.settings?.freezeMode === "off" ? "off" : "all";
  return buildScoreboard(S.ranklist, S.submissions, {
    freezeMode,
    scoreboardMode: S.settings?.scoreboardMode || "icpc",
    ccpc: S.settings?.ccpc || {},
    ownTeam: S.settings?.team || S.team || { name: "我的 VP 队" },
    medals: S.settings?.medals || {},
    ...revealOptions(),
    ...extra,
    elapsedMs: elapsed,
  });
}

function hasHiddenResults(board) {
  return (board?.rows || []).some((row) =>
    row.cells.some((cell) => Boolean(cell?.frozenTries || cell?.pending)),
  );
}

let toastTimer = 0;
function showToast(text, ms = 3400) {
  if (!els.toast) return;
  els.toast.textContent = text;
  els.toast.hidden = false;
  // 下一帧再加 show，保证 transition 能跑起来
  window.requestAnimationFrame(() => els.toast?.classList.add("show"));
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    els.toast?.classList.remove("show");
    if (els.toast) els.toast.hidden = true;
  }, ms);
}

function rowOf(id) {
  return (S.board?.rows || []).find((row) => row.id === id) || null;
}

function revealedSetOf(id) {
  return REVEAL.revealedProblems.get(id) || null;
}

/** 这支队伍下一道还没揭晓的冻结题；全部揭完返回 null。 */
function nextPendingProblem(id) {
  const shown = revealedSetOf(id);
  for (const p of REVEAL.pendingByTeam.get(id) || []) {
    if (!shown || !shown.has(p)) return p;
  }
  return null;
}

const MEDAL_LABEL = {
  gold: "金牌 · Gold Medal",
  silver: "银牌 · Silver Medal",
  bronze: "铜牌 · Bronze Medal",
};

function revealedProblemCount() {
  let total = 0;
  for (const set of REVEAL.revealedProblems.values()) total += set.size;
  return total;
}

function updateRevealUi() {
  if (!els.revealLabel) return;
  const doneTeams = REVEAL.cleared.size;
  const doneProblems = revealedProblemCount();
  els.revealLabel.textContent = REVEAL.totalTeams
    ? `已揭晓 ${doneTeams} / ${REVEAL.totalTeams} 队 · ${doneProblems} / ${REVEAL.totalProblems} 题`
    : "";
  if (els.revealTeam) {
    const row = REVEAL.focusId ? rowOf(REVEAL.focusId) : null;
    const alias = REVEAL.focusProblem?.alias;
    const text = row?.name ? (alias ? `${row.name} · ${alias} 题` : row.name) : "";
    els.revealTeam.textContent = text;
    els.revealTeam.hidden = !text;
  }
}

/** 把镜头挪到某支队伍所在的那一页（animate=false 时直接定位）。 */
function focusRow(id, animate) {
  const rows = S.board?.rows || [];
  const index = rows.findIndex((row) => row.id === id);
  if (index < 0) return false;
  const page = Math.floor(index / OPTIONS.pageSize);
  if (page !== S.pageIndex) {
    S.pageIndex = page;
    S.pageReady = true;
    applyPageTransform(animate);
  }
  return true;
}

function scheduleRoll(ms) {
  window.clearTimeout(REVEAL.timer);
  REVEAL.timer = window.setTimeout(rollStep, ms);
}

/* ----------------------------------------------------------- 高亮 / 奖牌 overlay */

function clearJudgingMarks() {
  els.track?.querySelectorAll(".bs-row.bs-judging").forEach((node) => node.classList.remove("bs-judging"));
  els.track
    ?.querySelectorAll(".bs-cell.bs-judging-problem, .bs-cell.bs-judged-problem")
    .forEach((node) => node.classList.remove("bs-judging-problem", "bs-judged-problem"));
}

/** 模仿现场：当前队在整行描边，正在判的题用橙色框锁住，揭晓后保留橙色余韵。 */
function markJudging(teamId, problemIndex, judged) {
  clearJudgingMarks();
  const node = teamId ? S.rowNodes.get(teamId) : null;
  if (!node) return;
  node.classList.add("bs-judging");
  if (problemIndex == null) return;
  const cell = node.querySelectorAll(".bs-cell")[problemIndex];
  if (cell) cell.classList.add(judged ? "bs-judged-problem" : "bs-judging-problem");
}

function showAward({ medal, name, organization, rank }) {
  if (!els.award) return;
  els.award.dataset.medal = medal;
  if (els.awardTitle) els.awardTitle.textContent = MEDAL_LABEL[medal] || "";
  if (els.awardTeam) els.awardTeam.textContent = name;
  if (els.awardOrg) els.awardOrg.textContent = organization || "";
  if (els.awardRank) els.awardRank.textContent = rank ? `RANK #${rank}` : "";
  els.award.hidden = false;
  window.requestAnimationFrame(() => els.award?.classList.add("show"));
}

function hideAward() {
  if (!els.award) return;
  els.award.classList.remove("show");
  window.setTimeout(() => {
    if (!els.award.classList.contains("show")) els.award.hidden = true;
  }, REVEAL_TIMING.awardFadeMs);
}

/* --------------------------------------------------------------- 滚榜状态机 */

function startReveal({ manual = false } = {}) {
  if (!S.ranklist || REVEAL.active) return false;
  const frozen = buildBoard({ elapsedMs: durationMs(), revealMode: true, reveal: new Set() });
  if (!hasHiddenResults(frozen)) {
    if (manual) showToast("这场没有封榜期间的提交，直接看终榜就行");
    return false;
  }
  const rows = frozen.rows || [];
  if (!rows.length) return false;

  const problems = S.ranklist.problems;
  const problemOrder = problems
    .map((_, index) => index)
    .sort((a, b) => compareProblemAlias(problems[a].alias, problems[b].alias));
  const pendingByTeam = new Map();
  let totalProblems = 0;
  for (const row of rows) {
    const pending = problemOrder.filter((p) => {
      const cell = row.cells[p];
      return Boolean(cell && (cell.frozenTries > 0 || (cell.pending && !cell.s)));
    });
    if (pending.length) {
      pendingByTeam.set(row.id, pending);
      totalProblems += pending.length;
    }
  }
  if (!totalProblems) {
    if (manual) showToast("这场没有封榜期间的提交，直接看终榜就行");
    return false;
  }

  REVEAL.active = true;
  REVEAL.done = false;
  REVEAL.index = rows.length - 1;
  REVEAL.revealed = new Set();
  REVEAL.revealedProblems = new Map();
  REVEAL.pendingByTeam = pendingByTeam;
  REVEAL.cleared = new Set();
  REVEAL.awarded = new Set();
  REVEAL.totalTeams = rows.length;
  REVEAL.totalProblems = totalProblems;
  REVEAL.focusId = null;
  REVEAL.focusProblem = null;
  REVEAL.judgedProblem = null;
  REVEAL.award = null;

  S.boardSig = "";
  S.snapNext = true;
  refreshBoard(true);
  // 镜头先落到榜尾，让观众看清最后一页
  S.pageIndex = Math.max(0, computePageCount(S.board.rows.length, OPTIONS.pageSize) - 1);
  S.pageReady = true;
  applyPageTransform(false);
  if (els.reveal) els.reveal.hidden = false;
  // 给底部悬浮胶囊让出空间，别盖住最后一行
  els.app?.classList.add("bs-reveal-on");
  measureLayout();
  updateRevealUi();
  scheduleRoll(REVEAL_TIMING.leadInMs);
  return true;
}

/**
 * 处理当前这一位（REVEAL.index）：
 * - 还有冻结题 → 锁题、揭晓；
 * - 冻结题揭完且是奖牌队 → 弹奖；
 * - 什么都没有 → 高亮一下，索引上移。
 */
function rollStep() {
  if (!REVEAL.active) return;
  clearJudgingMarks();
  const rows = S.board?.rows || [];
  if (!rows.length || REVEAL.index < 0) {
    finishReveal({ skipped: false });
    return;
  }
  if (REVEAL.index >= rows.length) REVEAL.index = rows.length - 1;
  const row = rows[REVEAL.index];
  REVEAL.focusId = row.id;
  REVEAL.focusProblem = null;
  REVEAL.judgedProblem = null;
  focusRow(row.id, false);
  markJudging(row.id, null, false);
  updateRevealUi();

  const p = nextPendingProblem(row.id);
  if (p != null) {
    lockProblem(row, p);
    return;
  }

  REVEAL.cleared.add(row.id);
  if (row.medal && row.solved > 0 && !REVEAL.awarded.has(row.id)) {
    awardTeam(row);
    return;
  }
  // 没有冻结提交要揭，也没有奖要颁：看一眼就过。
  REVEAL.timer = window.setTimeout(() => {
    if (REVEAL.active) advanceAfterTeam(row.id, REVEAL_TIMING.gapMs);
  }, REVEAL_TIMING.skipDwellMs);
}

/** 锁住一题：先只亮题号，让观众看清是哪支队、哪道题。 */
function lockProblem(row, p) {
  const awardZone = Boolean(row.medal);
  REVEAL.focusProblem = { index: p, alias: S.ranklist.problems[p]?.alias || "" };
  focusRow(row.id, false);
  markJudging(row.id, p, false);
  updateRevealUi();
  const dwell = awardZone ? REVEAL_TIMING.problemDwellMs : REVEAL_TIMING.fastDwellMs;
  REVEAL.timer = window.setTimeout(() => {
    if (!REVEAL.active) return;
    revealProblem(row, p, awardZone);
  }, dwell);
}

/** 公布这一题的结果（数据重算 → 榜单重排 → 保留橙色余韵）。 */
function revealProblem(row, p, awardZone) {
  const set = REVEAL.revealedProblems.get(row.id) || new Set();
  set.add(p);
  REVEAL.revealedProblems.set(row.id, set);
  REVEAL.judgedProblem = p;
  S.boardSig = "";
  refreshBoard(true);
  markJudging(row.id, p, true);
  updateRevealUi();
  // 揭晓后停一拍（看清绿/红），再让榜单把队伍送到它该在的位置。
  const settle = awardZone ? REVEAL_TIMING.problemSettleMs : REVEAL_TIMING.fastSettleMs;
  REVEAL.timer = window.setTimeout(() => {
    if (!REVEAL.active) return;
    afterProblemRevealed(row.id);
  }, settle);
}

/**
 * 一题揭晓之后：按「这支队伍是否还停在当前位」决定下一步。
 * - 名次没动（WA，或 AC 但没超过上面的队）→ 继续揭它的下一题；
 * - 名次上升 → 立刻收手，这一位现在站着被挤下来的队，先处理它；
 *   上升队伍的剩余冻结题等索引再次走到它的新名次时再揭。
 */
function afterProblemRevealed(teamId) {
  const rows = S.board?.rows || [];
  const pos = rows.findIndex((row) => row.id === teamId);
  const left = nextPendingProblem(teamId);

  if (pos === REVEAL.index) {
    if (left != null) {
      REVEAL.timer = window.setTimeout(() => {
        if (REVEAL.active) rollStep();
      }, REVEAL_TIMING.gapMs);
      return;
    }
    REVEAL.cleared.add(teamId);
    const row = rows[pos];
    if (row.medal && row.solved > 0 && !REVEAL.awarded.has(teamId)) {
      awardTeam(row);
      return;
    }
    REVEAL.timer = window.setTimeout(() => {
      if (REVEAL.active) advanceAfterTeam(teamId, REVEAL_TIMING.gapMs);
    }, REVEAL_TIMING.gapMs);
    return;
  }

  // 队伍已经升走：停手，等它爬到位（climbMs）再继续处理当前这一位的新住户。
  if (left == null) REVEAL.cleared.add(teamId);
  REVEAL.focusProblem = null;
  updateRevealUi();
  REVEAL.timer = window.setTimeout(() => {
    if (!REVEAL.active) return;
    REVEAL.judgedProblem = null;
    rollStep();
  }, REVEAL_TIMING.climbMs);
}

/** 冻结提交全部揭完、名次落定后才发奖。 */
function awardTeam(row) {
  REVEAL.awarded.add(row.id);
  REVEAL.cleared.add(row.id);
  REVEAL.award = {
    medal: row.medal,
    name: row.name,
    organization: row.organization || "",
    rank: row.rank,
  };
  showAward(REVEAL.award);
  REVEAL.timer = window.setTimeout(() => {
    if (!REVEAL.active) return;
    hideAward();
    REVEAL.timer = window.setTimeout(() => {
      if (!REVEAL.active) return;
      REVEAL.award = null;
      advanceAfterTeam(row.id, REVEAL_TIMING.medalGapMs);
    }, REVEAL_TIMING.awardFadeMs);
  }, REVEAL_TIMING.awardMs);
}

/** 这一位处理完了：队还在原位就 index--，队升走了就保持 index（处理挤下来的队）。 */
function advanceAfterTeam(teamId, gap = REVEAL_TIMING.gapMs) {
  if (!REVEAL.active) return;
  const rows = S.board?.rows || [];
  const pos = rows.findIndex((row) => row.id === teamId);
  if (pos === REVEAL.index) REVEAL.index -= 1;
  REVEAL.focusId = null;
  REVEAL.focusProblem = null;
  REVEAL.judgedProblem = null;
  clearJudgingMarks();
  updateRevealUi();
  scheduleRoll(gap);
}

/** 结束滚榜：skipped=true 表示观众点了跳过，直接落到完整终榜。 */
function finishReveal({ skipped = true } = {}) {
  window.clearTimeout(REVEAL.timer);
  const wasActive = REVEAL.active;
  REVEAL.active = false;
  REVEAL.done = true;
  REVEAL.focusId = null;
  REVEAL.focusProblem = null;
  REVEAL.judgedProblem = null;
  REVEAL.award = null;
  hideAward();
  clearJudgingMarks();
  if (wasActive) {
    // 收尾一律落到完整终榜：整队放行，再清掉逐题标记。
    for (const row of S.board?.rows || []) REVEAL.revealed.add(row.id);
  }
  REVEAL.revealedProblems = new Map();
  if (els.reveal) els.reveal.hidden = true;
  els.app?.classList.remove("bs-reveal-on");
  S.boardSig = "";
  S.headSig = "";
  S.snapNext = true;
  refreshBoard(true);
  // 颁奖环节结束后停在榜首，别让自动翻页把第一名翻走；按 A 恢复自动翻页
  S.manual = true;
  S.manualPage = 0;
  S.pageIndex = 0;
  S.pageReady = true;
  applyPageTransform(false);
  updatePager(currentElapsed(), true);
  if (wasActive) showToast(skipped ? "已跳过滚榜，直接显示终榜" : "终榜已揭晓");
}

/* -------------------------------------------------------------------------- */
/* 榜单刷新                                                                    */
/* -------------------------------------------------------------------------- */

function boardSignature(board) {
  const ccpc = board.ccpc?.blindActive ? `c${board.ccpc.revealedIndices.join(",")}` : "c-";
  return [
    board.scoreboardMode,
    board.freezeActive ? 1 : 0,
    ccpc,
    board.rows.length,
    ...board.rows.map(
      (row) =>
        `${row.id}:${row.rank}:${row.solved}:${row.penalty}:${row.name}:${row.organization}:${
          row.isOwn ? 1 : 0
        }:${row.medal || ""}:${row.cells
          .map((c) => `${c.s}${c.t}.${c.pending ? 1 : 0}.${c.frozenTries || 0}`)
          .join(",")}`,
    ),
  ].join("|");
}

function refreshBoard(force = false) {
  if (!S.ranklist) return;
  // 滚榜期间画面固定停在赛末，由 REVEAL 决定揭晓到哪一题。
  const elapsed = REVEAL.active ? durationMs() : currentElapsed();
  const board = buildBoard({ elapsedMs: elapsed });
  S.board = board;
  renderHead(board);

  const sig = boardSignature(board);
  if (force || sig !== S.boardSig) {
    S.boardSig = sig;
    // 拖动进度条 / 重放跳转时不做“逐队上升”动画，直接换成新的画面；
    // 滚榜开场和收尾也直接切画面，避免先把终榜画出来再“倒带”。
    const scrub =
      S.snapNext || (S.lastElapsed != null && Math.abs(elapsed - S.lastElapsed) > 8000);
    S.snapNext = false;
    renderRows(board, { animate: !scrub });
    S.prevRows = board.rows;
  }
  S.lastElapsed = elapsed;

  measureLayout();
  updateChrome(elapsed);
  updatePager(elapsed, force);
}

/* -------------------------------------------------------------------------- */
/* 服务端同步                                                                  */
/* -------------------------------------------------------------------------- */

function setConnected(online) {
  if (S.connected === online) return;
  S.connected = online;
  els.conn.textContent = online ? "已连接" : "连接中断";
  els.conn.classList.toggle("live", online);
  els.conn.classList.toggle("offline", !online);
}

function applyTick(data) {
  if (!data?.session) return;
  S.session = { ...(S.session || {}), ...data.session };
  applyClockSample({
    serverNow: data.serverNow,
    elapsedMs: data.session.elapsedMs,
    status: data.session.status,
  });
}

function applyState(data, { full = false } = {}) {
  if (!data) return;
  if (full || Object.prototype.hasOwnProperty.call(data, "ranklist")) {
    S.ranklist = data.ranklist || null;
  }
  S.session = data.session || S.session;
  S.settings = data.settings || S.settings;
  S.team = data.team || S.team;
  S.submissions = Array.isArray(data.submissions) ? data.submissions : S.submissions;

  if (S.settings) applySettingsOptions(S.settings);
  if (S.session) resetClockFromSession();

  if (!S.ranklist) {
    els.empty.hidden = false;
    return;
  }
  els.empty.hidden = true;
  refreshBoard(true);
  // ?reveal=1 打开就自动开滚（适合提前把大屏挂在终榜环节）
  if (S.revealFromUrl) {
    S.revealFromUrl = false;
    startReveal({ manual: true });
  }
}

async function loadState() {
  try {
    const response = await fetch("/api/state", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    applyState(data, { full: true });
    setConnected(true);
  } catch {
    setConnected(false);
  }
}

function connectSSE() {
  if (S.sse) S.sse.close();
  const source = new EventSource("/api/stream");
  S.sse = source;
  source.addEventListener("hello", () => setConnected(true));
  source.onopen = () => {
    setConnected(true);
    if (S.opened) loadState();
    S.opened = true;
  };
  source.onerror = () => setConnected(false);
  source.addEventListener("tick", (event) => {
    try {
      applyTick(JSON.parse(event.data));
    } catch (error) {
      console.error("tick", error);
    }
  });
  source.addEventListener("state", (event) => {
    try {
      applyState(JSON.parse(event.data));
    } catch (error) {
      console.error("state", error);
    }
  });
  source.addEventListener("reload", () => {
    S.boardSig = "";
    S.headSig = "";
    loadState();
  });
}

/** 每 250ms 刷新时钟与翻页节奏；每秒重算一次榜单，保证与主页面同步。 */
function tick() {
  if (!S.ranklist) return;
  const elapsed = currentElapsed();
  const second = Math.floor(elapsed / 1000);
  if (second !== S.lastSecond) {
    S.lastSecond = second;
    refreshBoard();
  } else {
    updateChrome(elapsed);
  }
  // 观察到「进行中 / 封榜中 → 终榜」的那一刻自动开滚；
  // 刷新页面时已经停在终榜则不重播（想重播按 V，或带 ?reveal=1 打开）。
  const phase = phaseOf(elapsed);
  if (
    S.lastPhase &&
    S.lastPhase !== "finished" &&
    phase === "finished" &&
    !REVEAL.active &&
    !REVEAL.done
  ) {
    startReveal();
  }
  S.lastPhase = phase;
  if (!REVEAL.active && !S.manual && S.board) {
    const pageCount = computePageCount(S.board.rows.length, OPTIONS.pageSize);
    const page = computeAutoPage(elapsed, OPTIONS.intervalMs, pageCount);
    if (page !== S.pageIndex) {
      S.pageIndex = page;
      S.pageReady = true;
      applyPageTransform(true);
    }
    updatePagerLabels(elapsed);
  }
}

/* -------------------------------------------------------------------------- */
/* 交互                                                                        */
/* -------------------------------------------------------------------------- */

function toggleFullscreen() {
  // 统一走 fullscreen.js 的按钮逻辑：兼容 webkit 前缀与 iPhone 的伪全屏
  if (window.VPFullscreen?.toggle) {
    window.VPFullscreen.toggle();
    return;
  }
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

function bindEvents() {
  document.addEventListener("keydown", (event) => {
    const key = event.key;
    const inPanel = Boolean(els.cfgPanel && !els.cfgPanel.hidden && event.target?.closest?.("#bsConfig"));
    if (inPanel) {
      if (key === "Escape") {
        event.preventDefault();
        closeConfig();
      } else if (key === "Enter") {
        event.preventDefault();
        applyConfig();
      }
      return;
    }
    if (key === "f" || key === "F") {
      toggleFullscreen();
    } else if (key === "ArrowRight" || key === "PageDown" || key === "n" || key === "N") {
      event.preventDefault();
      goPage(1);
    } else if (key === "ArrowLeft" || key === "PageUp" || key === "p" || key === "P") {
      event.preventDefault();
      goPage(-1);
    } else if (key === "a" || key === "A") {
      resumeAuto();
    } else if (key === "s" || key === "S") {
      event.preventDefault();
      toggleConfig();
    } else if (key === "r" || key === "R") {
      S.boardSig = "";
      loadState();
    } else if (key === "v" || key === "V") {
      // 手动开滚 / 重播终榜
      event.preventDefault();
      REVEAL.done = false;
      startReveal({ manual: true });
    } else if (key === "k" || key === "K" || key === "Escape") {
      if (REVEAL.active) {
        event.preventDefault();
        finishReveal({ skipped: true });
      }
    }
  });

  els.revealSkip?.addEventListener("click", (event) => {
    event.preventDefault();
    finishReveal({ skipped: true });
  });

  els.cfgToggle?.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleConfig();
  });
  els.cfgApply?.addEventListener("click", () => applyConfig());
  els.cfgClose?.addEventListener("click", () => closeConfig());
  els.cfgCancel?.addEventListener("click", () => closeConfig());
  document.addEventListener("click", (event) => {
    if (!S.configOpen) return;
    const target = event.target;
    if (els.cfgPanel?.contains(target) || els.cfgToggle?.contains(target)) return;
    closeConfig();
  });

  // 移动端浏览器地址栏会伸缩：用 visualViewport 的真实高度撑满，避免最后一行被裁掉
  const syncAppHeight = () => {
    const vv = window.visualViewport;
    const h = Math.round((vv && vv.height) || window.innerHeight || 0);
    if (h > 0) document.documentElement.style.setProperty("--bs-app-h", `${h}px`);
  };
  syncAppHeight();

  window.addEventListener("resize", () => {
    syncAppHeight();
    if (measureLayout()) applyPageTransform(false);
  });
  window.addEventListener("orientationchange", () => {
    window.setTimeout(() => {
      syncAppHeight();
      if (measureLayout()) applyPageTransform(false);
    }, 240);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", () => {
      syncAppHeight();
      if (measureLayout()) applyPageTransform(false);
    });
  }

  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => measureLayout()).observe(els.viewport);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    // 从后台恢复时重新对时并整表重绘，避免本地外推产生的偏差。
    loadState();
  });

  window.setTimeout(() => els.hint?.classList.add("fade"), 14000);
}

/* -------------------------------------------------------------------------- */
/* 启动                                                                        */
/* -------------------------------------------------------------------------- */

connectSSE();
loadState();
tick();
window.setInterval(tick, 250);
window.setInterval(() => {
  if (!document.hidden) loadState();
}, 120_000);
bindEvents();
