import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseRanklist } from "../lib/ranklist.js";
import { buildScoreboard, computeMedalCounts, formatClock, parseClockInput } from "../public/core.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sample = parseRanklist(fs.readFileSync(path.join(ROOT, "icpc2025xi_an.srk.json"), "utf8"), {
  sourceName: "sample.srk.json",
});

test("示例榜单结构可解析", () => {
  assert.equal(sample.teams.length, 418);
  assert.equal(sample.problems.length, 13);
  assert.equal(sample.contest.durationMs, 5 * 3600 * 1000);
  assert.equal(sample.contest.freezeMs, 3600 * 1000);
  assert.ok(sample.stats.solutionEvents > 5000);
});

test("终榜计算与榜单原始 score 完全一致", () => {
  const board = buildScoreboard(sample, [], { elapsedMs: sample.contest.durationMs });
  let checked = 0;
  for (const row of board.rows) {
    if (row.isOwn) continue;
    const source = sample.teams.find((team) => team.id === row.id);
    assert.equal(row.solved, source.finalSolved, `${row.name} solved`);
    assert.equal(row.penalty, source.finalPenalty, `${row.name} penalty`);
    checked += 1;
  }
  assert.equal(checked, 418);
  assert.equal(board.rows[0].name, "夏日影");
  assert.equal(board.rows[0].solved, 10);
});

test("封榜时刻的对手成绩被冻结，本队可保持实时", () => {
  const fourHours = 4 * 3600 * 1000;
  const fourThirty = 4.5 * 3600 * 1000;
  const frozenBoard = buildScoreboard(sample, [], {
    elapsedMs: fourThirty,
    freezeMode: "others",
    ownTeam: { name: "TEST" },
  });
  assert.equal(frozenBoard.freezeActive, true);
  const topFrozen = frozenBoard.rows.find((row) => row.id === "244");
  const topAtFour = buildScoreboard(sample, [], { elapsedMs: fourHours }).rows.find(
    (row) => row.id === "244",
  );
  assert.equal(topFrozen.solved, topAtFour.solved);
  assert.equal(topFrozen.penalty, topAtFour.penalty);
  assert.equal(frozenBoard.ownFrozen, false);
});

test("严格封榜也冻结本队公开成绩，但保留内部实时成绩", () => {
  const submission = {
    id: "x1",
    problemIndex: 0,
    problem: "A",
    verdict: "AC",
    accepted: true,
    contestTimeMs: 4.5 * 3600 * 1000,
    extraFails: 0,
  };
  const board = buildScoreboard(sample, [submission], {
    elapsedMs: 4.5 * 3600 * 1000,
    freezeMode: "all",
    ownTeam: { name: "TEST" },
  });
  assert.equal(board.ownFrozen, true);
  assert.equal(board.own.solved, 0);
  assert.equal(board.ownLive.solved, 1);
  assert.ok(board.ownLive.rank >= 1);
});

test("本队补录、罚时、CE 和 pending 计算", () => {
  const base = 10 * 60 * 1000;
  const submissions = [
    {
      id: "s1",
      problemIndex: 1,
      problem: "B",
      verdict: "WA",
      contestTimeMs: base,
      extraFails: 0,
    },
    {
      id: "s2",
      problemIndex: 1,
      problem: "B",
      verdict: "CE",
      contestTimeMs: base + 1000,
      extraFails: 0,
    },
    {
      id: "s3",
      problemIndex: 1,
      problem: "B",
      verdict: "AC",
      accepted: true,
      contestTimeMs: base + 60_000,
      extraFails: 0,
    },
    {
      id: "s4",
      problemIndex: 2,
      problem: "C",
      verdict: "PENDING",
      contestTimeMs: base + 90_000,
      pending: true,
      extraFails: 0,
    },
  ];
  const board = buildScoreboard(sample, submissions, {
    elapsedMs: base + 120_000,
    ownTeam: { name: "TEST" },
  });
  assert.equal(board.own.solved, 1);
  // 11 分钟通过 + 1 次 WA 罚 20 分钟；CE 不罚时，pending 不计罚时。
  assert.equal(board.own.penalty, 31);
  assert.equal(board.own.cells[1].t, 3);
  assert.equal(board.own.cells[2].t, 1);
});

test("手动第 n 发通过产生额外失败罚时", () => {
  const board = buildScoreboard(
    sample,
    [
      {
        id: "m1",
        problemIndex: 0,
        problem: "A",
        verdict: "AC",
        accepted: true,
        contestTimeMs: 12 * 60 * 1000,
        extraFails: 2,
        attemptNo: 3,
      },
    ],
    { elapsedMs: 3600_000, ownTeam: { name: "TEST" } },
  );
  assert.equal(board.own.solved, 1);
  assert.equal(board.own.penalty, 12 + 40);
  assert.equal(board.own.cells[0].t, 3);
});

test("时钟格式化与手动时间解析", () => {
  assert.equal(formatClock(3661_000), "1:01:01");
  assert.equal(formatClock(61_000, { hideHours: true }), "1:01");
  assert.equal(parseClockInput("1:02:03"), (3600 + 120 + 3) * 1000);
  assert.equal(parseClockInput("12:34"), (12 * 60 + 34) * 1000);
  assert.equal(parseClockInput("bad"), null);
});

test("奖牌名额按比例四舍五入并受剩余队伍数限制", () => {
  assert.deepEqual(computeMedalCounts(400, { goldPct: 10, silverPct: 20, bronzePct: 30 }), {
    gold: 40,
    silver: 80,
    bronze: 120,
    total: 240,
  });
  assert.deepEqual(computeMedalCounts(4, { goldPct: 10, silverPct: 20, bronzePct: 30 }), {
    gold: 1,
    silver: 1,
    bronze: 1,
    total: 3,
  });
  assert.deepEqual(computeMedalCounts(10, { goldPct: 10, silverPct: 20, bronzePct: 30 }), {
    gold: 1,
    silver: 2,
    bronze: 3,
    total: 6,
  });
  // 合计超过 100% 时，银、铜牌名额被剩余队伍数截断。
  assert.deepEqual(computeMedalCounts(10, { goldPct: 60, silverPct: 60, bronzePct: 60 }), {
    gold: 6,
    silver: 4,
    bronze: 0,
    total: 10,
  });
});

test("榜单按正式队伍实时划分金银铜牌并给出分数线", () => {
  const board = buildScoreboard(sample, [], {
    elapsedMs: sample.contest.durationMs,
    medals: { enabled: true, goldPct: 10, silverPct: 20, bronzePct: 30, officialOnly: true },
    ownTeam: { name: "TEST" },
  });
  const medals = board.medals;
  assert.equal(medals.enabled, true);
  assert.equal(medals.officialOnly, true);
  assert.equal(medals.eligibleTeams, 400);
  assert.equal(medals.counts.gold, 40);
  assert.equal(medals.counts.silver, 80);
  assert.equal(medals.counts.bronze, 120);
  assert.equal(medals.counts.total, 240);

  const eligible = board.rows.filter((row) => row.official !== false);
  assert.equal(eligible[0].medal, "gold");
  assert.equal(eligible[39].medal, "gold");
  assert.equal(eligible[40].medal, "silver");
  assert.equal(eligible[119].medal, "silver");
  assert.equal(eligible[120].medal, "bronze");
  assert.equal(eligible[239].medal, "bronze");
  assert.equal(eligible[240].medal, null);
  for (const row of board.rows) {
    if (row.official === false) assert.equal(row.medal, null);
  }
  assert.equal(medals.cuts.gold.teamId, eligible[39].id);
  assert.equal(medals.cuts.gold.rank, eligible[39].rank);
  assert.equal(medals.cuts.gold.solved, eligible[39].solved);
  assert.equal(medals.cuts.gold.penalty, eligible[39].penalty);
  assert.equal(medals.cuts.silver.teamId, eligible[119].id);
  assert.equal(medals.cuts.bronze.teamId, eligible[239].id);
});

test("奖牌关闭时不标记任何队伍", () => {
  const board = buildScoreboard(sample, [], {
    elapsedMs: sample.contest.durationMs,
    medals: { enabled: false },
  });
  assert.equal(board.medals.enabled, false);
  assert.equal(board.medals.counts.total, 0);
  assert.ok(board.rows.every((row) => row.medal === null));
});

test("包含非正式队伍时也可以按全部队伍划分奖牌", () => {
  const board = buildScoreboard(sample, [], {
    elapsedMs: sample.contest.durationMs,
    medals: { enabled: true, officialOnly: false },
  });
  assert.equal(board.medals.officialOnly, false);
  assert.equal(board.medals.eligibleTeams, board.rows.length);
  assert.ok(board.rows.some((row) => row.official === false && row.medal));
});

test("终榜滚榜：未揭晓停在封榜时刻，逐队揭晓后才放出封榜评测", () => {
  const total = sample.contest.durationMs;
  const freezeStart = total - sample.contest.freezeMs;
  const finalBoard = buildScoreboard(sample, [], { elapsedMs: total });
  const closedBoard = buildScoreboard(sample, [], { elapsedMs: freezeStart });
  const frozenBoard = buildScoreboard(sample, [], {
    elapsedMs: total,
    revealMode: true,
    reveal: new Set(),
  });

  assert.equal(frozenBoard.revealActive, true);
  assert.equal(frozenBoard.revealedCount, 0);
  assert.ok(
    frozenBoard.rows.some((row) => row.cells.some((cell) => cell.pending)),
    "未揭晓的队伍应保留 ? 占位",
  );
  for (const row of frozenBoard.rows) {
    const closed = closedBoard.rows.find((item) => item.id === row.id);
    assert.equal(row.solved, closed.solved, `${row.name} solved 应停在封榜时刻`);
    assert.equal(row.penalty, closed.penalty, `${row.name} penalty 应停在封榜时刻`);
    assert.equal(row.rank, closed.rank, `${row.name} rank 应停在封榜时刻`);
  }

  const target = finalBoard.rows.find((row) => {
    const closed = closedBoard.rows.find((item) => item.id === row.id);
    return row.solved > closed.solved;
  });
  assert.ok(target, "示例榜单里应该存在封榜期间过题的队伍");
  const revealedBoard = buildScoreboard(sample, [], {
    elapsedMs: total,
    revealMode: true,
    reveal: new Set([target.id]),
  });
  const revealed = revealedBoard.rows.find((row) => row.id === target.id);
  const finalTarget = finalBoard.rows.find((row) => row.id === target.id);
  assert.equal(revealed.solved, finalTarget.solved);
  assert.equal(revealed.penalty, finalTarget.penalty);
  assert.ok(revealed.cells.every((cell) => !cell.pending), "揭晓后的队伍不应再有 ? 占位");

  const allRevealed = buildScoreboard(sample, [], {
    elapsedMs: total,
    revealMode: true,
    reveal: new Set(sample.teams.map((team) => team.id)),
  });
  for (const row of allRevealed.rows) {
    const final = finalBoard.rows.find((item) => item.id === row.id);
    assert.equal(row.solved, final.solved, `${row.name} 全揭晓 solved`);
    assert.equal(row.penalty, final.penalty, `${row.name} 全揭晓 penalty`);
    assert.equal(row.rank, final.rank, `${row.name} 全揭晓 rank`);
  }
});

test("终榜滚榜：本队（多队伍 participants）也要等揭晓才放出封榜通过", () => {
  const total = sample.contest.durationMs;
  const submission = {
    id: "rv1",
    problemIndex: 0,
    problem: "A",
    verdict: "AC",
    accepted: true,
    contestTimeMs: 4.6 * 3600 * 1000,
    extraFails: 0,
    participantId: "p1",
  };
  const participants = [{ id: "p1", name: "一号队" }];
  const base = { elapsedMs: total, freezeMode: "all", participants, viewerId: "p1" };

  const hidden = buildScoreboard(sample, [submission], { ...base, revealMode: true, reveal: new Set() });
  const ownHidden = hidden.rows.find((row) => row.id === "own:p1");
  assert.equal(ownHidden.solved, 0);
  assert.equal(ownHidden.cells[0].pending, true);

  const shown = buildScoreboard(sample, [submission], {
    ...base,
    revealMode: true,
    reveal: new Set(["own:p1"]),
  });
  const ownShown = shown.rows.find((row) => row.id === "own:p1");
  assert.equal(ownShown.solved, 1);
  assert.equal(ownShown.penalty, 276);
  assert.ok(ownShown.cells.every((cell) => !cell.pending));
});

test("逐题滚榜：只公开一道题时其余题继续待揭晓，全部揭晓等于终榜", () => {
  const total = sample.contest.durationMs;
  const finalBoard = buildScoreboard(sample, [], { elapsedMs: total });
  const frozenBoard = buildScoreboard(sample, [], {
    elapsedMs: total,
    revealMode: true,
    reveal: new Set(),
  });

  // 找一支封榜期间有 2 道以上待揭晓题目的队伍
  const target = frozenBoard.rows.find(
    (row) => row.cells.filter((cell) => cell.frozenTries > 0 || cell.pending).length >= 2,
  );
  assert.ok(target, "示例榜单里应该存在封榜期间多题待揭晓的队伍");
  const pending = target.cells
    .map((cell, index) => (cell.frozenTries > 0 || cell.pending ? index : -1))
    .filter((index) => index >= 0);

  const first = pending[0];
  const partial = buildScoreboard(sample, [], {
    elapsedMs: total,
    revealMode: true,
    reveal: new Set(),
    revealedProblems: new Map([[target.id, new Set([first])]]),
  });
  const partialRow = partial.rows.find((row) => row.id === target.id);
  const finalRow = finalBoard.rows.find((row) => row.id === target.id);
  assert.equal(partialRow.cells[first].pending, false, "已公开的题目不应该再是 ? 占位");
  assert.ok(
    pending.slice(1).some((index) => partialRow.cells[index].pending || partialRow.cells[index].frozenTries > 0),
    "还没轮到的题目必须继续待揭晓",
  );
  assert.ok(partialRow.solved <= finalRow.solved);
  assert.notEqual(partialRow.solved, finalRow.solved + 1, "不能超过终榜成绩");

  const allProblems = new Map([[target.id, new Set(pending)]]);
  const full = buildScoreboard(sample, [], {
    elapsedMs: total,
    revealMode: true,
    reveal: new Set(),
    revealedProblems: allProblems,
  });
  const fullRow = full.rows.find((row) => row.id === target.id);
  assert.equal(fullRow.solved, finalRow.solved, "逐题全部揭晓后应与终榜一致");
  assert.equal(fullRow.penalty, finalRow.penalty);

  // 其它队伍仍然停在封榜时刻
  const other = full.rows.find((row) => row.id !== target.id && !row.isOwn);
  const otherFrozen = frozenBoard.rows.find((row) => row.id === other.id);
  assert.equal(other.solved, otherFrozen.solved);
});
