import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseRanklist } from "../lib/ranklist.js";
import { Store } from "../lib/store.js";
import {
  buildScoreboard,
  compareProblemAlias,
  computeCcpcRevealThreshold,
  resolveEffectiveFreezeMs,
} from "../public/core.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sample = parseRanklist(fs.readFileSync(path.join(ROOT, "icpc2025xi_an.srk.json"), "utf8"), {
  sourceName: "sample.srk.json",
});

function makeSyntheticRanklist({
  problemAliases = ["A", "B", "C", "D", "E", "F"],
  durationMs = 5 * 3600 * 1000,
  freezeMs = 3600 * 1000,
  teams = [],
} = {}) {
  return {
    contest: {
      title: "2026 CCPC Synthetic Test",
      durationMs,
      freezeMs,
      penaltyMinutes: 20,
    },
    problems: problemAliases.map((alias, index) => ({
      index,
      alias,
      title: `Problem ${alias}`,
      color: "#cccccc",
    })),
    teams: teams.map((t, idx) => ({
      id: t.id || `T${idx + 1}`,
      seed: idx,
      name: t.name || `Team ${idx + 1}`,
      organization: t.organization || "Test Univ",
      official: t.official !== false,
      members: [],
      markers: [],
      events: (t.events || []).slice().sort((a, b) => a.t - b.t),
      finalSolved: 0,
      finalPenalty: 0,
    })),
  };
}

test("CCPC 比赛初始时刻不公开任何题号（即使队伍极少阈值也至少为 1）", () => {
  const rl = makeSyntheticRanklist({
    problemAliases: ["A", "B", "C"],
    teams: [{ id: "T1" }, { id: "T2" }], // 加上本队共 3 队，floor(3 * 0.2) = 0 -> 阈值保底为 1
  });
  const board = buildScoreboard(rl, [], {
    elapsedMs: 0,
    scoreboardMode: "ccpc",
    ccpc: { revealMode: "percent", percent: 20 },
  });
  assert.equal(board.scoreboardMode, "ccpc");
  assert.equal(board.ccpc.enabled, true);
  assert.equal(board.ccpc.blindActive, true);
  assert.equal(board.ccpc.threshold, 1);
  assert.deepEqual(board.ccpc.revealedIndices, []);
  assert.equal(board.ccpc.unrevealedCount, 3);
  for (const row of board.rows) {
    assert.deepEqual(
      row.displayOrder.map((d) => ({ p: d.problemIndex, rev: d.revealed, tier: d.tier })),
      [
        { p: 0, rev: false, tier: 4 },
        { p: 1, rev: false, tier: 4 },
        { p: 2, rev: false, tier: 4 },
      ],
    );
  }
});

test("CCPC 公开阈值三种模式与本队 VP 过题计入阈值", () => {
  assert.equal(computeCcpcRevealThreshold(300, { revealMode: "fixed", fixedCount: 50 }), 50);
  assert.equal(computeCcpcRevealThreshold(300, { revealMode: "percent", percent: 20 }), 60);
  assert.equal(
    computeCcpcRevealThreshold(300, { revealMode: "min", fixedCount: 50, percent: 20 }),
    50,
  );
  assert.equal(
    computeCcpcRevealThreshold(120, { revealMode: "min", fixedCount: 50, percent: 20 }),
    24,
  );
  assert.ok(compareProblemAlias("A2", "A10") < 0);

  const min = 60_000;
  // 设阈值 = 2：历史队伍 T1 只过了 D 题（1 队），本队 VP 在 15 分钟也过了 D 题 -> 合计 2 队达标公开！
  const rl = makeSyntheticRanklist({
    problemAliases: ["A", "B", "C", "D"],
    teams: [
      { id: "T1", events: [{ p: 3, t: 10 * min, r: "AC" }] },
      { id: "T2", events: [{ p: 1, t: 12 * min, r: "AC" }] },
    ],
  });

  const beforeOwnAc = buildScoreboard(rl, [], {
    elapsedMs: 20 * min,
    scoreboardMode: "ccpc",
    ccpc: { revealMode: "fixed", fixedCount: 2 },
  });
  assert.deepEqual(beforeOwnAc.ccpc.revealedAliases, []);

  const afterOwnAc = buildScoreboard(
    rl,
    [
      {
        id: "s1",
        problem: "D",
        problemIndex: 3,
        verdict: "AC",
        accepted: true,
        pending: false,
        contestTimeMs: 15 * min,
      },
    ],
    {
      elapsedMs: 20 * min,
      scoreboardMode: "ccpc",
      ccpc: { revealMode: "fixed", fixedCount: 2 },
    },
  );
  assert.deepEqual(afterOwnAc.ccpc.revealedAliases, ["D"]);
  assert.equal(afterOwnAc.ccpc.acCounts[3], 2);
});

test("CCPC 封榜前各队独立四级动态题目顺序（严格对齐官方 PDF 规则）", () => {
  const min = 60_000;
  // 题目 A..F，设公开阈值 = 2
  // 让 C 和 A 各被 2 支队伍 AC -> 已公开题必须按题号升序排列在最左：[A, C]（即便 C 比 A 更早达标）
  const rl = makeSyntheticRanklist({
    problemAliases: ["A", "B", "C", "D", "E", "F"],
    teams: [
      {
        id: "T1",
        events: [
          // C 在 5min AC，A 在 40min AC（两者均公开）
          { p: 2, t: 5 * min, r: "AC" },
          { p: 0, t: 40 * min, r: "AC" },
          // 未公开但已 AC：E 在 35min AC，B 在 12min AC -> Tier 2 应按 AC 时间升序：[B(12m), E(35m)]
          { p: 4, t: 35 * min, r: "AC" },
          { p: 1, t: 12 * min, r: "AC" },
          // 未公开且尝试未通过：F 在 8min WA、50min TLE（最后提交 50m）；D 在 30min WA（最后提交 30m）
          // Tier 3 必须按“最后一次提交时间”升序：[D(30m), F(50m)]，而不是首次提交时间！
          { p: 5, t: 8 * min, r: "WA" },
          { p: 3, t: 30 * min, r: "WA" },
          { p: 5, t: 50 * min, r: "TLE" },
        ],
      },
      {
        id: "T2",
        events: [
          // 凑够 C 和 A 的第 2 个 AC
          { p: 2, t: 6 * min, r: "AC" },
          { p: 0, t: 25 * min, r: "AC" },
          // T2 未公开已过题：F(18m)
          { p: 5, t: 18 * min, r: "AC" },
          // T2 未公开尝试未过：E(22m)
          { p: 4, t: 22 * min, r: "WA" },
          // T2 未尝试：B, D -> Tier 4 按题号升序 [B, D]
        ],
      },
    ],
  });

  const ownSubs = [
    // 本队：未公开已过 D(15m)，未公开未过 B(45m)，其余 E、F 未交
    {
      id: "o1",
      problem: "D",
      problemIndex: 3,
      verdict: "AC",
      accepted: true,
      pending: false,
      contestTimeMs: 15 * min,
    },
    {
      id: "o2",
      problem: "B",
      problemIndex: 1,
      verdict: "WA",
      accepted: false,
      pending: false,
      contestTimeMs: 45 * min,
    },
  ];

  const board = buildScoreboard(rl, ownSubs, {
    elapsedMs: 60 * min,
    scoreboardMode: "ccpc",
    ccpc: { revealMode: "fixed", fixedCount: 2 },
  });

  assert.equal(board.ccpc.blindActive, true);
  assert.deepEqual(board.ccpc.revealedAliases, ["A", "C"]);

  const aliasesOf = (teamId) => {
    const row = board.rows.find((r) => r.id === teamId);
    return row.displayOrder.map((slot) => ({
      alias: rl.problems[slot.problemIndex].alias,
      revealed: slot.revealed,
      tier: slot.tier,
    }));
  };

  // T1: Tier1 [A, C] -> Tier2 [B(12m), E(35m)] -> Tier3 [D(30m), F(50m)] -> Tier4 []
  assert.deepEqual(aliasesOf("T1"), [
    { alias: "A", revealed: true, tier: 1 },
    { alias: "C", revealed: true, tier: 1 },
    { alias: "B", revealed: false, tier: 2 },
    { alias: "E", revealed: false, tier: 2 },
    { alias: "D", revealed: false, tier: 3 },
    { alias: "F", revealed: false, tier: 3 },
  ]);

  // T2: Tier1 [A, C] -> Tier2 [F(18m)] -> Tier3 [E(22m)] -> Tier4 [B, D]
  assert.deepEqual(aliasesOf("T2"), [
    { alias: "A", revealed: true, tier: 1 },
    { alias: "C", revealed: true, tier: 1 },
    { alias: "F", revealed: false, tier: 2 },
    { alias: "E", revealed: false, tier: 3 },
    { alias: "B", revealed: false, tier: 4 },
    { alias: "D", revealed: false, tier: 4 },
  ]);

  // 本队 __me__: Tier1 [A, C] -> Tier2 [D(15m)] -> Tier3 [B(45m)] -> Tier4 [E, F]
  assert.deepEqual(aliasesOf("__me__"), [
    { alias: "A", revealed: true, tier: 1 },
    { alias: "C", revealed: true, tier: 1 },
    { alias: "D", revealed: false, tier: 2 },
    { alias: "B", revealed: false, tier: 3 },
    { alias: "E", revealed: false, tier: 4 },
    { alias: "F", revealed: false, tier: 4 },
  ]);
});

test("CCPC 不管是否封榜，AC 后的重复提交均被忽略，不增加提交计数或封榜待判次数", () => {
  const min = 60_000;
  // 5h 比赛，240min 进入封榜
  const rl = makeSyntheticRanklist({
    problemAliases: ["A", "B"],
    teams: [
      {
        id: "T1",
        events: [
          // A 题在封榜前：10m WA -> 20m AC -> 25m WA -> 30m AC（后两发应完全忽略）
          { p: 0, t: 10 * min, r: "WA" },
          { p: 0, t: 20 * min, r: "AC" },
          { p: 0, t: 25 * min, r: "WA" },
          { p: 0, t: 30 * min, r: "AC" },
          // B 题在封榜前 100m 1 发 WA；封榜后 250m WA -> 260m AC -> 265m WA -> 270m AC
          // 封榜期间应只统计到 260m AC 为止（frozenTries = 2），265m 与 270m 的 AC 后提交必须忽略！
          { p: 1, t: 100 * min, r: "WA" },
          { p: 1, t: 250 * min, r: "WA" },
          { p: 1, t: 260 * min, r: "AC" },
          { p: 1, t: 265 * min, r: "WA" },
          { p: 1, t: 270 * min, r: "AC" },
        ],
      },
    ],
  });

  const ownSubs = [
    {
      id: "m1",
      problem: "B",
      problemIndex: 1,
      verdict: "WA",
      accepted: false,
      pending: false,
      contestTimeMs: 120 * min,
    },
    {
      id: "m2",
      problem: "B",
      problemIndex: 1,
      verdict: "AC",
      accepted: true,
      pending: false,
      contestTimeMs: 255 * min,
    },
    {
      id: "m3",
      problem: "B",
      problemIndex: 1,
      verdict: "WA",
      accepted: false,
      pending: false,
      contestTimeMs: 262 * min,
    },
  ];

  const frozenBoard = buildScoreboard(rl, ownSubs, {
    elapsedMs: 280 * min,
    freezeMode: "all",
    scoreboardMode: "ccpc",
  });

  const t1 = frozenBoard.rows.find((r) => r.id === "T1");
  assert.equal(t1.cells[0].s, 1);
  assert.equal(t1.cells[0].t, 2); // 10m WA + 20m AC
  assert.equal(t1.cells[0].frozenTries, 0);

  assert.equal(t1.cells[1].s, 0); // 封榜中仍冻结未过
  assert.equal(t1.cells[1].t, 1); // 封榜前 1 发 WA
  assert.equal(t1.cells[1].pending, true);
  assert.equal(t1.cells[1].frozenTries, 2); // 250m WA + 260m AC，忽略 265m/270m！

  const me = frozenBoard.rows.find((r) => r.id === "__me__");
  assert.equal(me.cells[1].s, 0);
  assert.equal(me.cells[1].t, 1);
  assert.equal(me.cells[1].pending, true);
  assert.equal(me.cells[1].frozenTries, 1); // 255m AC 计 1 发待判，262m AC 后提交忽略！
});

test("CCPC 最后 1 小时封榜及终榜：恢复原 XCPC 固定列顺序并公开全部题号", () => {
  const min = 60_000;
  // ICPC / CCPC 都是真实赛场的「最后 1 小时封榜」；榜单没写封榜信息也按规则补上
  assert.equal(resolveEffectiveFreezeMs(0, 5 * 3600_000, "ccpc"), 3600_000);
  assert.equal(resolveEffectiveFreezeMs(0, 5 * 3600_000, "icpc"), 3600_000);
  assert.equal(resolveEffectiveFreezeMs(0, 30 * 60_000, "icpc"), 6 * 60_000, "短比赛按 20% 兜底");
  assert.equal(resolveEffectiveFreezeMs(1200_000, 5 * 3600_000, "icpc"), 1200_000, "榜单自带封榜时长优先");

  const rl = makeSyntheticRanklist({
    problemAliases: ["A", "B", "C", "D"],
    freezeMs: 0, // 测试自动补齐 1h 封榜
    teams: [
      {
        id: "T1",
        events: [
          { p: 3, t: 20 * min, r: "AC" },
          { p: 1, t: 40 * min, r: "WA" },
        ],
      },
    ],
  });

  // 3h59m：仍在盲榜阶段
  const preFreeze = buildScoreboard(rl, [], {
    elapsedMs: 239 * min,
    scoreboardMode: "ccpc",
    ccpc: { revealMode: "fixed", fixedCount: 50 },
  });
  assert.equal(preFreeze.ccpc.blindActive, true);
  assert.deepEqual(preFreeze.ccpc.revealedIndices, []);

  // 4h00m：进入封榜，立即恢复传统 XCPC 固定列 A, B, C, D
  const inFreeze = buildScoreboard(rl, [], {
    elapsedMs: 240 * min,
    scoreboardMode: "ccpc",
    ccpc: { revealMode: "fixed", fixedCount: 50 },
  });
  assert.equal(inFreeze.freezeActive, true);
  assert.equal(inFreeze.ccpc.blindActive, false);
  assert.deepEqual(inFreeze.ccpc.revealedAliases, ["A", "B", "C", "D"]);
  const t1Freeze = inFreeze.rows.find((r) => r.id === "T1");
  assert.deepEqual(
    t1Freeze.displayOrder.map((d) => d.problemIndex),
    [0, 1, 2, 3],
  );

  // 5h00m：终榜同样保持完整 XCPC 顺序
  const finalBoard = buildScoreboard(rl, [], {
    elapsedMs: 300 * min,
    scoreboardMode: "ccpc",
    ccpc: { revealMode: "fixed", fixedCount: 50 },
  });
  assert.equal(finalBoard.freezeActive, false);
  assert.equal(finalBoard.ccpc.blindActive, false);
  assert.deepEqual(finalBoard.ccpc.revealedAliases, ["A", "B", "C", "D"]);
});

test("2025 ICPC 西安站真实榜单在 CCPC 模式下排名积分与经典模式严格一致，且签到题动态解锁", () => {
  const t2h = 2 * 3600 * 1000;
  const icpcBoard = buildScoreboard(sample, [], {
    elapsedMs: t2h,
    scoreboardMode: "icpc",
  });
  const ccpcBoard = buildScoreboard(sample, [], {
    elapsedMs: t2h,
    scoreboardMode: "ccpc",
    ccpc: { revealMode: "fixed", fixedCount: 50 },
  });

  assert.equal(ccpcBoard.ccpc.blindActive, true);
  assert.equal(ccpcBoard.ccpc.threshold, 50);
  // 2 小时时已有签到题超过 50 队 AC，但难题仍处于隐藏状态
  assert.ok(ccpcBoard.ccpc.revealedIndices.length >= 1);
  assert.ok(ccpcBoard.ccpc.unrevealedCount >= 1);

  assert.equal(ccpcBoard.rows.length, icpcBoard.rows.length);
  for (let i = 0; i < icpcBoard.rows.length; i += 1) {
    assert.equal(ccpcBoard.rows[i].id, icpcBoard.rows[i].id);
    assert.equal(ccpcBoard.rows[i].solved, icpcBoard.rows[i].solved);
    assert.equal(ccpcBoard.rows[i].penalty, icpcBoard.rows[i].penalty);
    assert.equal(ccpcBoard.rows[i].displayOrder.length, sample.problems.length);
  }
});

test("Store 持久化保存并恢复 CCPC 榜单模式配置", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-ccpc-"));
  try {
    fs.copyFileSync(path.join(ROOT, "icpc2025xi_an.srk.json"), path.join(dir, "sample.srk.json"));
    const store = new Store(dir).init();
    assert.equal(store.session.settings.scoreboardMode, "icpc");

    store.updateSettings({
      scoreboardMode: "ccpc",
      ccpc: { revealMode: "fixed", fixedCount: 35, percent: 15 },
    });
    assert.equal(store.getPublicSettings().scoreboardMode, "ccpc");
    assert.deepEqual(store.getPublicSettings().ccpc, {
      revealMode: "fixed",
      fixedCount: 35,
      percent: 15,
    });

    const reloaded = new Store(dir).init();
    assert.equal(reloaded.session.settings.scoreboardMode, "ccpc");
    assert.equal(reloaded.session.settings.ccpc.revealMode, "fixed");
    assert.equal(reloaded.session.settings.ccpc.fixedCount, 35);
    assert.equal(reloaded.session.settings.ccpc.percent, 15);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
