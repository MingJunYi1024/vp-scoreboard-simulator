/**
 * 大屏榜（Big Screen）纯逻辑：分页窗口、自动翻页节奏与名次变动差分。
 * 与 DOM 无关，浏览器与 Node 测试共用。
 *
 * 设计要点：
 *  - 翻页进度完全由「比赛内时间」推导，而不是本地计时器，
 *    所以暂停、拖动进度条、刷新页面后页码都会自动对齐；
 *  - 默认每页 30 队、每 3 分钟向下滚动一页，最后一页结束后回到第 1 页。
 */

export const DEFAULT_BIGSCREEN_OPTIONS = Object.freeze({
  pageSize: 30,
  intervalMs: 180_000,
});

function toInt(value, fallback) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 归一化大屏参数（来自 URL 查询串或调用方）。
 * @param {{pageSize?: number|string, intervalSeconds?: number|string}} [raw]
 */
export function normalizeBigscreenOptions(raw = {}) {
  const value = raw && typeof raw === "object" ? raw : {};
  const pageSize = Math.min(
    200,
    Math.max(5, toInt(value.pageSize, DEFAULT_BIGSCREEN_OPTIONS.pageSize)),
  );
  const secondsRaw = Number(value.intervalSeconds);
  const seconds = Number.isFinite(secondsRaw)
    ? secondsRaw
    : DEFAULT_BIGSCREEN_OPTIONS.intervalMs / 1000;
  const intervalMs = Math.min(3_600_000, Math.max(3_000, Math.round(seconds * 1000)));
  return { pageSize, intervalMs };
}

export function computePageCount(totalRows, pageSize = DEFAULT_BIGSCREEN_OPTIONS.pageSize) {
  const size = Math.max(1, toInt(pageSize, DEFAULT_BIGSCREEN_OPTIONS.pageSize));
  const rows = Math.max(0, toInt(totalRows, 0));
  return Math.max(1, Math.ceil(rows / size));
}

export function normalizePageIndex(pageIndex, pageCount) {
  const count = Math.max(1, toInt(pageCount, 1));
  return ((toInt(pageIndex, 0) % count) + count) % count;
}

/**
 * 当前页对应的名次窗口（1-based，闭区间）。
 * 例如 335 队、每页 30 队时：第 12 页为 331–335 名。
 */
export function computePageWindow(pageIndex, totalRows, pageSize) {
  const rows = Math.max(0, toInt(totalRows, 0));
  const size = Math.max(1, toInt(pageSize, DEFAULT_BIGSCREEN_OPTIONS.pageSize));
  const pageCount = computePageCount(rows, size);
  const page = normalizePageIndex(pageIndex, pageCount);
  const startIndex = page * size;
  const endIndex = Math.min(rows, startIndex + size);
  return {
    page,
    pageCount,
    pageSize: size,
    startIndex,
    endIndex,
    startRank: rows === 0 ? 0 : startIndex + 1,
    endRank: rows === 0 ? 0 : Math.max(startIndex + 1, endIndex),
  };
}

/** 由比赛内时间推导自动页码：每 intervalMs 前进一页，到末页后回到第 1 页。 */
export function computeAutoPage(elapsedMs, intervalMs, pageCount) {
  const count = Math.max(1, toInt(pageCount, 1));
  const interval = Math.max(1000, Number(intervalMs) || DEFAULT_BIGSCREEN_OPTIONS.intervalMs);
  const elapsed = Math.max(0, Number(elapsedMs) || 0);
  return normalizePageIndex(Math.floor(elapsed / interval), count);
}

/** 距离下一次自动翻页还有多少毫秒（0 时刻返回满一页时长）。 */
export function msUntilNextPage(elapsedMs, intervalMs) {
  const interval = Math.max(1000, Number(intervalMs) || DEFAULT_BIGSCREEN_OPTIONS.intervalMs);
  const elapsed = Math.max(0, Number(elapsedMs) || 0);
  return interval - (elapsed % interval);
}

/** 把队伍列表转成 id -> 下标（页面内的“旧位置”索引），用于滚动位移动画。 */
export function indexById(rows) {
  const map = new Map();
  (Array.isArray(rows) ? rows : []).forEach((row, index) => {
    if (row && row.id != null) map.set(row.id, index);
  });
  return map;
}

/**
 * 对比前后两版榜单，找出所有名次上升（rank 数字变小）的队伍。
 * 这些队伍在大屏上不做“瞬间跳格”，而是从旧位置平滑滚动到新位置。
 */
export function diffRanks(prevRows, nextRows) {
  const prev = new Map();
  for (const row of Array.isArray(prevRows) ? prevRows : []) {
    if (row && row.id != null) prev.set(row.id, row);
  }
  const rises = [];
  let movedCount = 0;
  for (const row of Array.isArray(nextRows) ? nextRows : []) {
    const old = prev.get(row.id);
    if (!old) continue;
    if (old.rank !== row.rank) movedCount += 1;
    const delta = (Number(old.rank) || 0) - (Number(row.rank) || 0);
    if (delta > 0) {
      rises.push({
        id: row.id,
        from: old.rank,
        to: row.rank,
        delta,
        solvedDelta: (Number(row.solved) || 0) - (Number(old.solved) || 0),
      });
    }
  }
  return { rises, movedCount };
}

/** mm:ss 形式的下次翻页倒计时文案。 */
export function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(Number(ms) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * 一血（每题第一个通过）的配色：按题号循环分配。
 * 15 种颜色都刻意避开绿色（普通通过）与深底色，白字压在上面清晰可读，
 * 同时彼此色相分得开，投屏时能一眼看出「这题是谁先过的」。
 */
export const FIRST_BLOOD_COLORS = Object.freeze([
  // 只走「青 → 蓝 → 靛 → 紫 → 品红」这条冷色弧线，主动避开
  // 通过绿（#2c9c5c）、Unacceptable 深红（#7a2a28）、封榜黄（#b98a22）
  // 和深色背景（#05070c），色相全部落在 190°–330°，且整体亮度够投屏。
  // 相邻两题的颜色特意「蓝紫交替」，一排看过去不会糊成一片相近的蓝。
  "#228bb4", // 青蓝
  "#de2ce8", // 品红
  "#3e69ea", // 宝蓝
  "#de2183", // 玫红
  "#3e47ea", // 靛蓝
  "#bf5ce0", // 紫罗兰
  "#e619b9", // 洋红
  "#225ab4", // 钢蓝
  "#1785d3", // 天蓝
  "#a02ce8", // 紫
  "#8956e6", // 蓝紫
  "#dd4bb3", // 桃红
  "#5182ec", // 蔚蓝
  "#c526c2", // 紫红
  "#b23ad9", // 紫粉
]);

/** 第 index 道题的一血颜色（超出调色板长度时循环使用）。 */
export function firstBloodColor(index) {
  const len = FIRST_BLOOD_COLORS.length;
  const n = Math.floor(Number(index));
  const i = Number.isFinite(n) ? ((n % len) + len) % len : 0;
  return FIRST_BLOOD_COLORS[i];
}

/**
 * 队伍上升动画的默认节奏：所有行共用同一个速度（像素/秒），
 * 时长 = 距离 ÷ 速度 —— 这样远距离上升也是匀速慢滚，不会先快后慢。
 */
export const DEFAULT_SHIFT_MOTION = Object.freeze({
  speedPxPerSec: 300,
  minMs: 120,
  maxMs: 6000,
});

/**
 * 按「匀速」换算某一段位移需要多少毫秒。
 * @param {number} distance 位移距离（px，正负均可）
 * @param {{speedPxPerSec?: number, minMs?: number, maxMs?: number}} [motion]
 */
export function shiftDurationMs(distance, motion = {}) {
  const cfg = { ...DEFAULT_SHIFT_MOTION, ...(motion || {}) };
  const px = Math.abs(Number(distance) || 0);
  if (!(px > 0)) return 0;
  const speed = Math.max(1, Number(cfg.speedPxPerSec) || DEFAULT_SHIFT_MOTION.speedPxPerSec);
  const raw = (px / speed) * 1000;
  return Math.round(Math.min(cfg.maxMs, Math.max(cfg.minMs, raw)));
}
