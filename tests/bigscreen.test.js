import test from "node:test";
import assert from "node:assert/strict";

import { buildScoreboard } from "../public/core.js";
import {
  DEFAULT_BIGSCREEN_OPTIONS,
  DEFAULT_SHIFT_MOTION,
  FIRST_BLOOD_COLORS,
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
} from "../public/bigscreen-core.js";

function makeRanklist(teamCount, problemCount = 3) {
  const problems = Array.from({ length: problemCount }, (_, i) => ({
    index: i,
    alias: String.fromCharCode(65 + i),
    title: `Problem ${String.fromCharCode(65 + i)}`,
    color: "#cccccc",
  }));
  const teams = Array.from({ length: teamCount }, (_, i) => ({
    id: `T${i + 1}`,
    seed: i,
    name: `Team ${i + 1}`,
    organization: "Test Univ",
    official: true,
    members: [],
    markers: [],
    events: [],
  }));
  return {
    contest: {
      title: "Bigscreen Test",
      durationMs: 5 * 3600 * 1000,
      freezeMs: 3600 * 1000,
      penaltyMinutes: 20,
    },
    problems,
    teams,
  };
}

test("大屏默认参数为一屏 30 队、每 3 分钟翻页", () => {
  assert.deepEqual(normalizeBigscreenOptions(), {
    pageSize: DEFAULT_BIGSCREEN_OPTIONS.pageSize,
    intervalMs: DEFAULT_BIGSCREEN_OPTIONS.intervalMs,
  });
  assert.equal(DEFAULT_BIGSCREEN_OPTIONS.pageSize, 30);
  assert.equal(DEFAULT_BIGSCREEN_OPTIONS.intervalMs, 180_000);
});

test("大屏 URL 参数会被裁剪到合理范围", () => {
  assert.deepEqual(normalizeBigscreenOptions({ pageSize: "20", intervalSeconds: "60" }), {
    pageSize: 20,
    intervalMs: 60_000,
  });
  assert.equal(normalizeBigscreenOptions({ pageSize: 1 }).pageSize, 5);
  assert.equal(normalizeBigscreenOptions({ pageSize: 10_000 }).pageSize, 200);
  assert.equal(normalizeBigscreenOptions({ intervalSeconds: 0.1 }).intervalMs, 3000);
  assert.equal(normalizeBigscreenOptions({ intervalSeconds: 999_999 }).intervalMs, 3_600_000);
  // 非法输入回落到默认值
  assert.equal(normalizeBigscreenOptions({ pageSize: "abc" }).pageSize, 30);
});

test("分页数量按每页队伍数向上取整", () => {
  assert.equal(computePageCount(0, 30), 1);
  assert.equal(computePageCount(30, 30), 1);
  assert.equal(computePageCount(31, 30), 2);
  assert.equal(computePageCount(335, 30), 12);
  assert.equal(computePageCount(335, 0), 335);
});

test("名次窗口按 1-30、31-60……依次推进，末页截断到实际队数", () => {
  assert.deepEqual(
    { start: computePageWindow(0, 335, 30).startRank, end: computePageWindow(0, 335, 30).endRank },
    { start: 1, end: 30 },
  );
  assert.deepEqual(
    { start: computePageWindow(1, 335, 30).startRank, end: computePageWindow(1, 335, 30).endRank },
    { start: 31, end: 60 },
  );
  const last = computePageWindow(11, 335, 30);
  assert.equal(last.page, 11);
  assert.equal(last.startRank, 331);
  assert.equal(last.endRank, 335);
  assert.equal(last.startIndex, 330);
  assert.equal(last.endIndex, 335);
  // 越界页码会被循环归一化
  assert.equal(computePageWindow(12, 335, 30).page, 0);
  assert.equal(computePageWindow(-1, 335, 30).page, 11);
  // 空榜单不会产生非法名次
  const empty = computePageWindow(0, 0, 30);
  assert.equal(empty.startRank, 0);
  assert.equal(empty.endRank, 0);
});

test("自动翻页由比赛内时间推导：每 3 分钟一页，末页后回到第一页", () => {
  assert.equal(computeAutoPage(0, 180_000, 12), 0);
  assert.equal(computeAutoPage(179_999, 180_000, 12), 0);
  assert.equal(computeAutoPage(180_000, 180_000, 12), 1);
  assert.equal(computeAutoPage(360_000, 180_000, 12), 2);
  assert.equal(computeAutoPage(11 * 180_000, 180_000, 12), 11);
  assert.equal(computeAutoPage(12 * 180_000, 180_000, 12), 0);
  assert.equal(computeAutoPage(13 * 180_000 + 5, 180_000, 12), 1);
  // 单页榜单永远停在第 1 页
  assert.equal(computeAutoPage(999_999, 180_000, 1), 0);
});

test("下一页倒计时与页码归一化", () => {
  assert.equal(msUntilNextPage(0, 180_000), 180_000);
  assert.equal(msUntilNextPage(60_000, 180_000), 120_000);
  assert.equal(msUntilNextPage(180_000, 180_000), 180_000);
  assert.equal(formatCountdown(180_000), "3:00");
  assert.equal(formatCountdown(65_000), "1:05");
  assert.equal(formatCountdown(0), "0:00");
  assert.equal(normalizePageIndex(-1, 3), 2);
  assert.equal(normalizePageIndex(7, 3), 1);
});

test("indexById / diffRanks 能定位名次上升的队伍", () => {
  const before = [
    { id: "A", rank: 1, solved: 3 },
    { id: "B", rank: 2, solved: 2 },
    { id: "C", rank: 3, solved: 2 },
  ];
  const after = [
    { id: "B", rank: 1, solved: 3 },
    { id: "A", rank: 2, solved: 3 },
    { id: "C", rank: 3, solved: 2 },
  ];
  assert.deepEqual([...indexById(before)], [
    ["A", 0],
    ["B", 1],
    ["C", 2],
  ]);
  const { rises, movedCount } = diffRanks(before, after);
  assert.equal(movedCount, 2);
  const riseIds = rises.map((item) => item.id);
  assert.deepEqual(riseIds, ["B"]);
  assert.equal(rises[0].from, 2);
  assert.equal(rises[0].to, 1);
  assert.equal(rises[0].delta, 1);
  assert.equal(rises[0].solvedDelta, 1);
  // 下降不算上升
  assert.equal(diffRanks(after, before).rises.length, 1);
  assert.equal(diffRanks(before, before).rises.length, 0);
});

test("VP 中本队过题导致排名上升时，能算出跨越的位次用于滚动动画", () => {
  const ranklist = makeRanklist(6, 3);
  const before = buildScoreboard(ranklist, [], { elapsedMs: 60_000 });
  const ownBefore = before.rows.find((row) => row.isOwn);
  assert.equal(ownBefore.rank, 7);

  const submissions = [
    {
      id: "s1",
      problemIndex: 0,
      verdict: "AC",
      accepted: true,
      contestTimeMs: 65_000,
      manual: false,
    },
  ];
  const after = buildScoreboard(ranklist, submissions, { elapsedMs: 65_000 });
  const ownAfter = after.rows.find((row) => row.isOwn);
  assert.equal(ownAfter.rank, 1);

  const { rises } = diffRanks(before.rows, after.rows);
  const ownRise = rises.find((item) => item.id === "__me__");
  assert.ok(ownRise, "本队上升应被记录");
  assert.equal(ownRise.from, 7);
  assert.equal(ownRise.to, 1);
  assert.equal(ownRise.delta, 6);
  assert.equal(ownRise.solvedDelta, 1);
});

test("上升滚动时长 = 位移 ÷ 速度（匀速），并受最短/最长时长约束", () => {
  const speed = DEFAULT_SHIFT_MOTION.speedPxPerSec;
  assert.equal(speed, 300);
  // 匀速：位移翻倍，时长翻倍
  const d1 = shiftDurationMs(300);
  const d2 = shiftDurationMs(600);
  assert.equal(d1, 1000);
  assert.equal(d2, 2000);
  assert.equal(d2, d1 * 2);
  // 距离为负（向下让位）与正方向耗时一致
  assert.equal(shiftDurationMs(-300), d1);
  // 极小位移不会出现 0ms，超长位移被截断
  assert.equal(shiftDurationMs(1), DEFAULT_SHIFT_MOTION.minMs);
  assert.equal(shiftDurationMs(0), 0);
  assert.equal(shiftDurationMs(999_999), DEFAULT_SHIFT_MOTION.maxMs);
  // 自定义速度
  assert.equal(shiftDurationMs(500, { speedPxPerSec: 500 }), 1000);
});

test("一血按题号分配互不相同的颜色，且都不是绿色", () => {
  assert.ok(FIRST_BLOOD_COLORS.length >= 15, "至少覆盖 15 道题");
  assert.equal(new Set(FIRST_BLOOD_COLORS).size, FIRST_BLOOD_COLORS.length, "颜色不能重复");
  for (const hex of FIRST_BLOOD_COLORS) {
    assert.match(hex, /^#[0-9a-f]{6}$/);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    // 绿色通道独占鳌头就说明偏绿 —— 一血必须和普通通过的绿色区分开
    assert.ok(!(g > r + 30 && g > b + 30), `${hex} 太接近 AC 绿色`);
    // 也不能暗到融进深色背景（#05070c）
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    assert.ok(luma > 70, `${hex} 亮度太低，投屏上看不清`);
  }
  assert.equal(firstBloodColor(0), FIRST_BLOOD_COLORS[0]);
  assert.equal(firstBloodColor(4), FIRST_BLOOD_COLORS[4]);
  // 题目数量超过调色板时循环取色
  assert.equal(firstBloodColor(FIRST_BLOOD_COLORS.length), FIRST_BLOOD_COLORS[0]);
  assert.equal(firstBloodColor(-1), FIRST_BLOOD_COLORS[FIRST_BLOOD_COLORS.length - 1]);
  assert.equal(firstBloodColor("b"), FIRST_BLOOD_COLORS[0]);
});

test("封榜规则选「不封榜」时全程实时，不再套 CCPC 默认的最后一小时", () => {
  const ranklist = makeRanklist(4, 2);
  const late = 4.5 * 3600 * 1000; // 封榜开始之后
  ranklist.teams[0].events = [{ p: 0, t: late, r: "AC" }];

  const frozen = buildScoreboard(ranklist, [], { elapsedMs: late, freezeMode: "others" });
  assert.equal(frozen.freezeActive, true);
  assert.equal(frozen.rows.find((row) => row.id === ranklist.teams[0].id).cells[0].s, 0);

  const live = buildScoreboard(ranklist, [], { elapsedMs: late, freezeMode: "off" });
  assert.equal(live.freezeActive, false);
  assert.equal(live.freezeMs, 0);
  assert.equal(live.rows.find((row) => row.id === ranklist.teams[0].id).cells[0].s, 1);

  // 榜单没写封榜时长时，CCPC 模式也不该硬塞一个封榜进去（关掉封榜的前提下）
  const noFreeze = makeRanklist(4, 2);
  noFreeze.contest.freezeMs = 0;
  const ccpc = buildScoreboard(noFreeze, [], {
    elapsedMs: late,
    scoreboardMode: "ccpc",
    freezeMode: "off",
  });
  assert.equal(ccpc.freezeMs, 0);
  assert.equal(ccpc.freezeActive, false);
  assert.equal(ccpc.ccpc.blindActive, false, "不封榜时题号应照常公开");
});

test("ICPC 榜单没记封榜数据也按最后 1 小时封榜，封榜期只公开提交次数", () => {
  const ranklist = makeRanklist(4, 2);
  ranklist.contest.freezeMs = 0; // 赛后终榜常见：没有封榜信息
  const late = 4.5 * 3600 * 1000;
  ranklist.teams[0].events = [
    { p: 0, t: 600_000, r: "AC" }, // 封榜前通过：照常公开
    { p: 1, t: late, r: "AC" }, // 封榜期通过：只能看到次数
    { p: 1, t: late + 60_000, r: "WA" },
  ];

  const board = buildScoreboard(ranklist, [], { elapsedMs: late, freezeMode: "others" });
  assert.equal(board.freezeMs, 3600_000);
  assert.equal(board.freezeActive, true);

  const row = board.rows.find((r) => r.id === ranklist.teams[0].id);
  assert.equal(row.cells[0].s, 1, "封榜前的通过照常公开");
  assert.equal(row.cells[1].s, 0, "封榜期的结果必须藏起来");
  assert.equal(row.cells[1].pending, true);
  assert.equal(row.cells[1].frozenTries, 1, "抢在 AC 之后的提交不再计数（与真实榜单一致）");
});

test("大屏走「全榜冻结」时，本队封榜期的提交也只显示次数", () => {
  const ranklist = makeRanklist(4, 2);
  const late = 4.5 * 3600 * 1000;
  const submissions = [
    {
      id: "s1",
      problemIndex: 0,
      verdict: "AC",
      accepted: true,
      contestTimeMs: late,
      manual: true,
    },
  ];
  const board = buildScoreboard(ranklist, submissions, { elapsedMs: late, freezeMode: "all" });
  assert.equal(board.ownFrozen, true);
  assert.equal(board.own.cells[0].s, 0);
  assert.equal(board.own.cells[0].pending, true);
  assert.equal(board.own.cells[0].frozenTries, 1);
  assert.equal(board.ownLive.cells[0].s, 1, "内部实时视图仍保留真实结果");
});

test("本队比线下队伍更早通过时，抢走这道题的一血", () => {
  const ranklist = makeRanklist(6, 3);
  // 线下第 1 队在 10:00 拿到 A 题一血
  ranklist.teams[0].events = [{ p: 0, t: 600_000, r: "FB" }];
  const submissions = [
    { id: "s1", problemIndex: 0, verdict: "AC", accepted: true, contestTimeMs: 300_000, manual: true },
    { id: "s2", problemIndex: 1, verdict: "AC", accepted: true, contestTimeMs: 400_000, manual: true },
  ];
  const board = buildScoreboard(ranklist, submissions, { elapsedMs: 900_000 });
  const own = board.rows.find((row) => row.isOwn);
  const offline = board.rows.find((row) => row.id === ranklist.teams[0].id);

  // A 题：本队 5:00 先过，线下 10:00 的一血被撤
  assert.equal(own.cells[0].fb, true, "本队应拿到 A 题一血");
  assert.equal(offline.cells[0].fb, false, "线下队伍的一血应被抢走");
  assert.equal(offline.cells[0].s, 1, "抢一血不代表抹掉对方的通过");
  // B 题：线下没人过，本队自然是一血
  assert.equal(own.cells[1].fb, true);
});

test("本队晚于线下队伍通过时，一血仍归线下队伍", () => {
  const ranklist = makeRanklist(6, 3);
  ranklist.teams[0].events = [{ p: 0, t: 300_000, r: "FB" }];
  const submissions = [
    { id: "s1", problemIndex: 0, verdict: "AC", accepted: true, contestTimeMs: 300_000, manual: true },
  ];
  // 同秒不算抢：保留线下结果，避免提交顺序抖动导致颜色来回闪
  const tie = buildScoreboard(ranklist, submissions, { elapsedMs: 900_000 });
  assert.equal(tie.rows.find((row) => row.isOwn).cells[0].fb, false);
  assert.equal(tie.rows.find((row) => row.id === ranklist.teams[0].id).cells[0].fb, true);

  const late = buildScoreboard(
    ranklist,
    [{ id: "s2", problemIndex: 0, verdict: "AC", accepted: true, contestTimeMs: 600_000, manual: true }],
    { elapsedMs: 900_000 },
  );
  assert.equal(late.rows.find((row) => row.isOwn).cells[0].fb, false);
  assert.equal(late.rows.find((row) => row.id === ranklist.teams[0].id).cells[0].fb, true);
});

test("抢一血只影响本队领先的题目，其他题的一血保持原样", () => {
  const ranklist = makeRanklist(6, 3);
  ranklist.teams[0].events = [
    { p: 0, t: 600_000, r: "FB" },
    { p: 2, t: 200_000, r: "FB" },
  ];
  const submissions = [
    { id: "s1", problemIndex: 0, verdict: "WA", accepted: false, contestTimeMs: 100_000, manual: true },
    { id: "s2", problemIndex: 0, verdict: "AC", accepted: true, contestTimeMs: 300_000, manual: true },
    { id: "s3", problemIndex: 2, verdict: "AC", accepted: true, contestTimeMs: 500_000, manual: true },
  ];
  const board = buildScoreboard(ranklist, submissions, { elapsedMs: 900_000 });
  const own = board.rows.find((row) => row.isOwn);
  const offline = board.rows.find((row) => row.id === ranklist.teams[0].id);
  assert.equal(own.cells[0].fb, true, "A 题本队更快，抢到一血");
  assert.equal(offline.cells[0].fb, false);
  assert.equal(own.cells[2].fb, false, "C 题线下队伍更快，一血不归本队");
  assert.equal(offline.cells[2].fb, true);
});

test("一血调色板避开通过绿、Unacceptable 深红、封榜黄和深色背景", () => {
  const hueOf = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const r = ((n >> 16) & 255) / 255;
    const g = ((n >> 8) & 255) / 255;
    const b = (n & 255) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    if (!delta) return null;
    let h;
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    return (h * 60 + 360) % 360;
  };
  // 绿 ≈ 150°、封榜黄 ≈ 43°、深红 ≈ 2°：一血颜色一律落在 180°–345° 的冷色弧段里
  for (const hex of FIRST_BLOOD_COLORS) {
    const hue = hueOf(hex);
    assert.ok(hue != null, `${hex} 不是有效颜色`);
    assert.ok(hue > 180 && hue < 345, `${hex} 的色相 ${hue.toFixed(0)}° 太靠近绿 / 黄 / 红语义色`);
  }
  assert.equal(new Set(FIRST_BLOOD_COLORS).size, FIRST_BLOOD_COLORS.length, "同一题不能出现重复色");
  assert.equal(firstBloodColor(0), FIRST_BLOOD_COLORS[0]);
});
