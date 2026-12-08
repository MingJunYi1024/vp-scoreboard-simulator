/**
 * 回放核心：纯函数，浏览器和 Node 测试共用。
 * 根据当前 VP 时间、封榜规则和本队提交记录，还原实时榜单。
 */

export const ACCEPTED_RESULTS = new Set(["AC", "FB"]);
export const NO_PENALTY_RESULTS = new Set([
  "CE",
  "UKE",
  "?",
  "PENDING",
  "WAITING",
  "JUDGING",
  "COMPILING",
  "RUNNING",
  null,
  undefined,
]);

const eventGroupCache = new WeakMap();

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function isAccepted(result) {
  if (!result) return false;
  return ACCEPTED_RESULTS.has(String(result).toUpperCase());
}

export function isPending(result) {
  if (!result) return false;
  return ["PENDING", "WAITING", "JUDGING", "COMPILING", "RUNNING", "QUEUING", "QUEUEING"].includes(
    String(result).toUpperCase(),
  );
}

export function isNoPenalty(result) {
  if (result == null) return true;
  return NO_PENALTY_RESULTS.has(String(result).toUpperCase());
}

function groupsFor(team, problemCount) {
  let groups = eventGroupCache.get(team);
  if (groups) return groups;
  groups = Array.from({ length: problemCount }, () => []);
  for (const event of team.events || []) {
    if (!event || !Number.isInteger(event.p) || event.p < 0 || event.p >= problemCount) continue;
    groups[event.p].push(event);
  }
  for (const group of groups) group.sort((a, b) => a.t - b.t);
  eventGroupCache.set(team, groups);
  return groups;
}

export function normalizeProblemKey(value) {
  return String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/^#/, "");
}

/**
 * 题号由小到大比较：
 * - 纯字母（A..Z, AA..AZ）：短的在前，同长度按字典序；
 * - 纯数字（1, 2, 10）：按数值升序；
 * - 混合题号（A1, A2, B1）：自然序比较。
 */
export function compareProblemAlias(a, b) {
  const left = normalizeProblemKey(a);
  const right = normalizeProblemKey(b);
  if (left === right) return 0;
  if (/^[A-Z]+$/.test(left) && /^[A-Z]+$/.test(right)) {
    if (left.length !== right.length) return left.length - right.length;
    return left < right ? -1 : 1;
  }
  if (/^\d+$/.test(left) && /^\d+$/.test(right)) {
    return Number(left) - Number(right);
  }
  return left.localeCompare(right, "en", { numeric: true, sensitivity: "base" });
}

export const DEFAULT_CCPC_SETTINGS = Object.freeze({
  revealMode: "min",
  fixedCount: 50,
  percent: 20,
});

export function normalizeScoreboardMode(mode) {
  return mode === "ccpc" ? "ccpc" : "icpc";
}

export function normalizeCcpcSettings(raw = {}) {
  const value = raw && typeof raw === "object" ? raw : {};
  const revealMode = ["min", "fixed", "percent"].includes(value.revealMode)
    ? value.revealMode
    : DEFAULT_CCPC_SETTINGS.revealMode;
  const fixedRaw = Number(value.fixedCount);
  const pctRaw = Number(value.percent);
  return {
    revealMode,
    fixedCount: Number.isFinite(fixedRaw)
      ? clamp(Math.floor(fixedRaw), 1, 10_000)
      : DEFAULT_CCPC_SETTINGS.fixedCount,
    percent: Number.isFinite(pctRaw)
      ? clamp(Math.floor(pctRaw), 1, 100)
      : DEFAULT_CCPC_SETTINGS.percent,
  };
}

/**
 * CCPC 新榜单题号揭示阈值：
 * 官方规则：“当某个题的 AC 队伍数达到 50（或者【队数的 20%】下取整），该题的题号将显示在榜单中。”
 * 阈值至少为 1，保证比赛初始（0 队 AC）时不显示任何题号。
 */
export function computeCcpcRevealThreshold(totalTeams, rawSettings = {}) {
  const settings = normalizeCcpcSettings(rawSettings);
  const teams = Math.max(0, Math.floor(Number(totalTeams) || 0));
  const byFixed = settings.fixedCount;
  const byPercent = Math.max(1, Math.floor((teams * settings.percent) / 100));
  if (settings.revealMode === "fixed") return byFixed;
  if (settings.revealMode === "percent") return byPercent;
  return Math.min(byFixed, byPercent);
}

/**
 * 解析有效封榜时长：
 * 真实赛场的 ICPC / CCPC 都是“最后 1 小时封榜”。
 * 榜单数据里的 frozenDuration 为 0（或缺失）只说明这份榜单没有记录封榜信息
 * ——通常它本身就是赛后终榜——不代表这场比赛不封榜，所以两种模式都按规则补上：
 * 比赛长于 1 小时取最后 1 小时，短比赛按总时长 20%。
 * 用户主动选「不封榜」时由调用方直接把封榜时长置 0，不走这里。
 */
export function resolveEffectiveFreezeMs(contestFreezeMs, durationMs, scoreboardMode = "icpc") {
  const raw = Math.max(0, Number(contestFreezeMs) || 0);
  const total = Math.max(0, Number(durationMs) || 0);
  if (raw > 0) return Math.min(raw, total);
  if (total <= 0) return 0;
  return total > 3_600_000 ? 3_600_000 : Math.max(0, Math.floor(total * 0.2));
}

function emptyCell() {
  return {
    s: 0,
    t: 0,
    a: null,
    fb: false,
    pending: false,
    frozenTries: 0,
    acTimeMs: null,
    lastSubmitTimeMs: null,
  };
}

function scoreHistorical(team, effectiveMs, problemCount, freezeWindow = null, revealedProblems = null) {
  const groups = groupsFor(team, problemCount);
  const cells = new Array(problemCount);
  let solved = 0;
  let penalty = 0;
  let lastAc = -1;
  let attemptsTotal = 0;

  for (let p = 0; p < problemCount; p += 1) {
    const cell = emptyCell();
    let failedPenalty = 0;
    for (const event of groups[p]) {
      if (event.t <= effectiveMs) {
        cell.t += 1;
        attemptsTotal += 1;
        cell.lastSubmitTimeMs = event.t;
        if (isAccepted(event.r)) {
          cell.s = 1;
          cell.a = Math.floor(event.t / 60000);
          cell.acTimeMs = event.t;
          cell.fb = event.r === "FB";
          cell.pending = false;
          penalty += Math.floor(event.t / 60000) + failedPenalty * 20;
          lastAc = Math.max(lastAc, event.t);
          solved += 1;
          break;
        }
        if (!isNoPenalty(event.r)) failedPenalty += 1;
        cell.pending = isPending(event.r);
      } else if (freezeWindow && event.t <= freezeWindow.elapsedMs) {
        // 封榜期间对未通过题目的提交显示为待揭晓（pending），但队伍在封榜后一旦 AC，
        // 后续对该题的再次提交同样被忽略，不会继续增加提交计数。
        // 终榜滚榜：已经公开的题目按真实结果计入（可 AC），其余继续 pending。
        if (revealedProblems && revealedProblems.has(p)) {
          cell.t += 1;
          attemptsTotal += 1;
          cell.lastSubmitTimeMs = event.t;
          cell.pending = false;
          if (isAccepted(event.r)) {
            cell.s = 1;
            cell.a = Math.floor(event.t / 60000);
            cell.acTimeMs = event.t;
            cell.fb = event.r === "FB";
            penalty += Math.floor(event.t / 60000) + failedPenalty * 20;
            lastAc = Math.max(lastAc, event.t);
            solved += 1;
            break;
          }
          if (!isNoPenalty(event.r)) failedPenalty += 1;
          continue;
        }
        cell.frozenTries += 1;
        cell.pending = true;
        if (isAccepted(event.r)) {
          break;
        }
      } else {
        break;
      }
    }
    cells[p] = cell;
  }

  return { cells, solved, penalty, lastAc, attemptsTotal };
}

function scoreOwn(submissions, effectiveMs, problemCount, freezeWindow = null, revealedProblems = null) {
  const cells = Array.from({ length: problemCount }, emptyCell);
  const acceptedTime = new Array(problemCount).fill(null);
  let solved = 0;
  let penalty = 0;
  let lastAc = -1;
  let attemptsTotal = 0;
  const maxTimeMs = freezeWindow ? freezeWindow.elapsedMs : effectiveMs;

  const sorted = (Array.isArray(submissions) ? submissions : [])
    .filter((s) => s && Number.isFinite(s.contestTimeMs) && s.contestTimeMs <= maxTimeMs)
    .slice()
    .sort((a, b) => a.contestTimeMs - b.contestTimeMs || String(a.id).localeCompare(String(b.id)));

  for (const submission of sorted) {
    if (!Number.isInteger(submission.problemIndex)) continue;
    const p = submission.problemIndex;
    if (p < 0 || p >= problemCount) continue;
    if (acceptedTime[p] != null) continue;
    const cell = cells[p];
    const manualExtra = Math.max(0, Number(submission.extraFails) || 0);
    const accepted =
      submission.accepted === true || isAccepted(submission.verdict);

    if (submission.contestTimeMs <= effectiveMs) {
      attemptsTotal += 1 + manualExtra;
      cell.t += 1 + manualExtra;
      cell.lastSubmitTimeMs = submission.contestTimeMs;
      if (accepted) {
        const failedPenalty = cell._failedPenalty || 0;
        const extraPenalty = manualExtra * 20;
        acceptedTime[p] = submission.contestTimeMs;
        cell.s = 1;
        cell.a = Math.floor(submission.contestTimeMs / 60000);
        cell.acTimeMs = submission.contestTimeMs;
        cell.fb = submission.verdict === "FB";
        cell.pending = false;
        cell._manual = Boolean(submission.manual);
        cell._attempt = cell.t;
        penalty += Math.floor(submission.contestTimeMs / 60000) + failedPenalty * 20 + extraPenalty;
        lastAc = Math.max(lastAc, submission.contestTimeMs);
        solved += 1;
      } else {
        if (isPending(submission.verdict) || submission.pending) {
          cell.pending = true;
        } else {
          cell.pending = false;
          if (!isNoPenalty(submission.verdict)) {
            cell._failedPenalty = (cell._failedPenalty || 0) + 1;
          }
        }
      }
    } else if (freezeWindow) {
      if (revealedProblems && revealedProblems.has(p)) {
        attemptsTotal += 1 + manualExtra;
        cell.t += 1 + manualExtra;
        cell.lastSubmitTimeMs = submission.contestTimeMs;
        cell.pending = false;
        if (accepted) {
          const failedPenalty = cell._failedPenalty || 0;
          const extraPenalty = manualExtra * 20;
          acceptedTime[p] = submission.contestTimeMs;
          cell.s = 1;
          cell.a = Math.floor(submission.contestTimeMs / 60000);
          cell.acTimeMs = submission.contestTimeMs;
          cell.fb = submission.verdict === "FB";
          cell._manual = Boolean(submission.manual);
          cell._attempt = cell.t;
          penalty += Math.floor(submission.contestTimeMs / 60000) + failedPenalty * 20 + extraPenalty;
          lastAc = Math.max(lastAc, submission.contestTimeMs);
          solved += 1;
        } else if (!isNoPenalty(submission.verdict)) {
          cell._failedPenalty = (cell._failedPenalty || 0) + 1;
        }
        continue;
      }
      cell.frozenTries += 1 + manualExtra;
      cell.pending = true;
      if (accepted) {
        acceptedTime[p] = submission.contestTimeMs;
      }
    }
  }

  for (const cell of cells) {
    delete cell._failedPenalty;
    delete cell._manual;
    delete cell._attempt;
  }
  return { cells, solved, penalty, lastAc, attemptsTotal };
}

function rowFromScore(base, score, problemCount) {
  return {
    id: base.id,
    seed: base.seed,
    name: base.name,
    organization: base.organization,
    official: base.official !== false,
    members: base.members || [],
    markers: base.markers || [],
    isOwn: Boolean(base.isOwn),
    participantId: base.participantId || null,
    isMe: Boolean(base.isMe),
    cells: score.cells,
    solved: score.solved,
    penalty: score.penalty,
    lastAc: score.lastAc,
    attemptsTotal: score.attemptsTotal,
    medal: null,
    medalIndex: null,
  };
}

export const DEFAULT_MEDAL_SETTINGS = Object.freeze({
  enabled: true,
  goldPct: 10,
  silverPct: 20,
  bronzePct: 30,
  officialOnly: true,
});

function percentValue(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? clamp(n, 0, 100) : fallback;
}

export function normalizeMedalSettings(raw = {}) {
  const value = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: value.enabled !== false,
    goldPct: percentValue(value.goldPct, DEFAULT_MEDAL_SETTINGS.goldPct),
    silverPct: percentValue(value.silverPct, DEFAULT_MEDAL_SETTINGS.silverPct),
    bronzePct: percentValue(value.bronzePct, DEFAULT_MEDAL_SETTINGS.bronzePct),
    officialOnly: value.officialOnly !== false,
  };
}

/**
 * 按队伍数把奖牌名额换算成具体名次数。
 * 区域赛常用 10% / 20% / 30%，四舍五入且每档至少 1 枚；
 * 若三档比例之和超过 100%，后续档位会被剩余队伍数截断。
 */
export function computeMedalCounts(teamCount, percentages = {}) {
  const total = Math.max(0, Math.floor(Number(teamCount) || 0));
  if (total === 0) return { gold: 0, silver: 0, bronze: 0, total: 0 };
  const quota = (pct) => {
    const value = percentValue(pct, 0);
    if (value <= 0) return 0;
    return Math.max(1, Math.round((total * value) / 100));
  };
  const gold = Math.min(total, quota(percentages.goldPct));
  const silver = Math.min(total - gold, quota(percentages.silverPct));
  const bronze = Math.min(total - gold - silver, quota(percentages.bronzePct));
  return { gold, silver, bronze, total: gold + silver + bronze };
}

function medalSettingsFor(options) {
  return normalizeMedalSettings(options?.medals ?? options ?? {});
}

/**
 * 给已排序、已分配名次的行标上奖牌档位，并给出每档的分数线。
 * 非正式队伍（official === false）默认只展示、不占奖牌名额；
 * 我的 VP 队始终按正式队伍参与奖牌划分。
 */
export function applyMedalCategories(rows, options = {}) {
  const settings = medalSettingsFor(options);
  for (const row of rows) {
    row.medal = null;
    row.medalIndex = null;
  }
  if (!settings.enabled) {
    return {
      enabled: false,
      officialOnly: settings.officialOnly,
      percentages: {
        gold: settings.goldPct,
        silver: settings.silverPct,
        bronze: settings.bronzePct,
      },
      counts: { gold: 0, silver: 0, bronze: 0, total: 0 },
      eligibleTeams: 0,
      cuts: { gold: null, silver: null, bronze: null },
    };
  }

  const eligible = rows.filter(
    (row) => !settings.officialOnly || row.official !== false || row.isOwn,
  );
  const counts = computeMedalCounts(eligible.length, {
    goldPct: settings.goldPct,
    silverPct: settings.silverPct,
    bronzePct: settings.bronzePct,
  });
  const ends = {
    gold: counts.gold,
    silver: counts.gold + counts.silver,
    bronze: counts.gold + counts.silver + counts.bronze,
  };

  eligible.forEach((row, index) => {
    row.medalIndex = index + 1;
    if (index < ends.gold) row.medal = "gold";
    else if (index < ends.silver) row.medal = "silver";
    else if (index < ends.bronze) row.medal = "bronze";
  });

  const cuts = {};
  for (const key of ["gold", "silver", "bronze"]) {
    const end = ends[key];
    if (end <= 0) {
      cuts[key] = null;
      continue;
    }
    const row = eligible[end - 1];
    cuts[key] = {
      rank: row.rank,
      medalIndex: end,
      solved: row.solved,
      penalty: row.penalty,
      name: row.name,
      organization: row.organization,
      teamId: row.id,
    };
  }

  return {
    enabled: true,
    officialOnly: settings.officialOnly,
    percentages: {
      gold: settings.goldPct,
      silver: settings.silverPct,
      bronze: settings.bronzePct,
    },
    counts,
    eligibleTeams: eligible.length,
    cuts,
  };
}

function compareRows(a, b) {
  if (a.solved !== b.solved) return b.solved - a.solved;
  if (a.penalty !== b.penalty) return a.penalty - b.penalty;
  return a.seed - b.seed;
}

/**
 * 为 CCPC 新榜单模式计算揭示状态与每支队伍独立的 4 级题目展示顺序。
 * 封榜前（blindActive = true）：
 *   1. 已达到揭示阈值的题目：按题号由小到大；
 *   2. 剩余题目中该队已 AC 的：按 AC 时刻由早到晚（相同时间按题号由小到大）；
 *   3. 剩余题目中该队已提交未 AC 的：按最晚一次提交时刻由早到晚（相同时间按题号由小到大）；
 *   4. 剩余题目中该队未提交过的：按题号由小到大（不显示题号）。
 * 封榜后（blindActive = false）：
 *   全部恢复为原 XCPC 模式的固定题目顺序与全部题号显示。
 */
function applyCcpcDisplayOrder(rows, problems, { scoreboardMode, blindActive, ccpcSettings }) {
  const problemCount = problems.length;
  const standardOrder = problems.map((_, p) => ({ problemIndex: p, revealed: true, tier: 0 }));
  const acCounts = new Array(problemCount).fill(0);
  for (const row of rows) {
    for (let p = 0; p < problemCount; p += 1) {
      if (row.cells[p]?.s) acCounts[p] += 1;
    }
  }

  if (scoreboardMode !== "ccpc") {
    for (const row of rows) row.displayOrder = standardOrder;
    return null;
  }

  const normalizedCcpc = normalizeCcpcSettings(ccpcSettings);
  const threshold = computeCcpcRevealThreshold(rows.length, normalizedCcpc);

  if (!blindActive) {
    for (const row of rows) row.displayOrder = standardOrder;
    return {
      enabled: true,
      blindActive: false,
      threshold,
      settings: normalizedCcpc,
      acCounts,
      revealedIndices: problems.map((_, p) => p),
      revealedAliases: problems.map((p) => p.alias),
      unrevealedCount: 0,
    };
  }

  const byAlias = problems
    .map((_, p) => p)
    .sort((a, b) => compareProblemAlias(problems[a].alias, problems[b].alias));
  const revealedSet = new Set(byAlias.filter((p) => acCounts[p] >= threshold));
  const revealedIndices = byAlias.filter((p) => revealedSet.has(p));
  const unrevealedByAlias = byAlias.filter((p) => !revealedSet.has(p));
  const tier1 = revealedIndices.map((p) => ({ problemIndex: p, revealed: true, tier: 1 }));

  for (const row of rows) {
    const solvedUnrev = [];
    const triedUnrev = [];
    const untriedUnrev = [];
    for (const p of unrevealedByAlias) {
      const cell = row.cells[p];
      if (cell?.s) {
        solvedUnrev.push(p);
      } else if (cell && (cell.t > 0 || cell.pending || cell.frozenTries > 0)) {
        triedUnrev.push(p);
      } else {
        untriedUnrev.push(p);
      }
    }
    solvedUnrev.sort(
      (a, b) =>
        (row.cells[a].acTimeMs ?? 0) - (row.cells[b].acTimeMs ?? 0) ||
        compareProblemAlias(problems[a].alias, problems[b].alias),
    );
    triedUnrev.sort(
      (a, b) =>
        (row.cells[a].lastSubmitTimeMs ?? 0) - (row.cells[b].lastSubmitTimeMs ?? 0) ||
        compareProblemAlias(problems[a].alias, problems[b].alias),
    );
    // untriedUnrev 已经继承了 unrevealedByAlias 的题号升序。
    row.displayOrder = [
      ...tier1,
      ...solvedUnrev.map((p) => ({ problemIndex: p, revealed: false, tier: 2 })),
      ...triedUnrev.map((p) => ({ problemIndex: p, revealed: false, tier: 3 })),
      ...untriedUnrev.map((p) => ({ problemIndex: p, revealed: false, tier: 4 })),
    ];
  }

  return {
    enabled: true,
    blindActive: true,
    threshold,
    settings: normalizedCcpc,
    acCounts,
    revealedIndices,
    revealedAliases: revealedIndices.map((p) => problems[p].alias),
    unrevealedCount: problemCount - revealedIndices.length,
  };
}

/**
 * 本队（VP 队）抢一血：
 * 榜单里的「FB」标记来自线下真实赛况，本队提交在导入时并不带这个标记。
 * 只要本队在模拟时间线上**严格早于**所有线下队伍通过某题，这道题的一血就归本队，
 * 原来那支线下队伍的一血标记同步撤掉（也就是把它的一血抢走）。
 * 时间相同或本队更慢时保留线下结果，避免同秒抢分时来回闪烁。
 *
 * 注意：封榜期间线下队伍被封住的提交本来就不可见，这里的判断基于当前可见的榜单，
 * 揭榜后调用方重新计算，一切以揭榜后的真实先后为准。
 *
 * @param {Array} rows buildScoreboard 内部的行（就地修改 cell.fb）
 * @param {number} problemCount 题目数量
 * @returns {number[]} 本队拿到一血的题目下标
 */
export function applyOwnFirstBlood(rows, problemCount = 0) {
  const total = Math.max(0, Math.floor(Number(problemCount) || 0));
  const ownFirstBlood = [];
  for (let p = 0; p < total; p += 1) {
    let ownCell = null;
    let firstOtherMs = Infinity;
    for (const row of rows) {
      const cell = row?.cells?.[p];
      if (!cell || !cell.s || !Number.isFinite(cell.acTimeMs)) continue;
      if (row.isOwn) {
        if (!ownCell || cell.acTimeMs < ownCell.acTimeMs) ownCell = cell;
      } else if (cell.acTimeMs < firstOtherMs) {
        firstOtherMs = cell.acTimeMs;
      }
    }
    if (!ownCell || ownCell.acTimeMs >= firstOtherMs) continue;
    ownFirstBlood.push(p);
    ownCell.fb = true;
    for (const row of rows) {
      const cell = row?.cells?.[p];
      if (cell && cell !== ownCell && cell.fb) cell.fb = false;
    }
  }
  return ownFirstBlood;
}

/**
 * @param {object} ranklist parseRanklist 的结果
 * @param {Array} submissions 本队提交
 * @param {object} options
 * @param {number} options.elapsedMs 当前 VP 时间
 * @param {'others'|'all'|'off'} [options.freezeMode] off = 不封榜，全程实时
 * @param {'icpc'|'ccpc'} [options.scoreboardMode]
 * @param {object} [options.ccpc]
 * @param {object} [options.ownTeam] {name, organization, members}
 * @returns {object}
 */
export function buildScoreboard(ranklist, submissions, options = {}) {
  const problemCount = ranklist.problems.length;
  const durationMs = ranklist.contest.durationMs;
  const scoreboardMode = normalizeScoreboardMode(options.scoreboardMode);
  const freezeMode =
    options.freezeMode === "all" ? "all" : options.freezeMode === "off" ? "off" : "others";
  // 关掉封榜时整体按实时算：既不看榜单数据里的封榜时长，也不套 CCPC 默认的最后一小时。
  const freezeMs = freezeMode === "off"
    ? 0
    : resolveEffectiveFreezeMs(ranklist.contest.freezeMs || 0, durationMs, scoreboardMode);
  const elapsedMs = clamp(Number(options.elapsedMs) || 0, 0, durationMs);
  const freezeStartMs = Math.max(0, durationMs - freezeMs);
  const freezeActive = freezeMs > 0 && elapsedMs >= freezeStartMs && elapsedMs < durationMs;
  const historicalTime = freezeActive ? freezeStartMs : elapsedMs;
  const ownFrozen = freezeActive && freezeMode === "all";
  const ownTime = ownFrozen ? freezeStartMs : elapsedMs;
  // 封榜期间所有队伍都有“提交次数可见、结果不可见”的窗口：
  // 线下队伍一律冻结（主榜只看得到本队实时结果），
  // 只有「严格封榜」时本队自己也一起冻结（大屏就是这个模式）。
  const historicalFreezeWindow = freezeActive ? { freezeStartMs, elapsedMs } : null;
  const ownFreezeWindow = ownFrozen ? { freezeStartMs, elapsedMs } : null;

  // 终榜滚榜（reveal）：比赛结束后按队伍逐个揭晓封榜期间的评测。
  // revealMode 打开时把封榜窗口一直延到赛末——已揭晓的队伍按完整结果算，
  // 没揭晓的继续停在封榜时刻（只显示提交次数），名次随揭晓实时重排。
  const revealMode = options.revealMode === true && freezeMs > 0;
  const revealSet =
    options.reveal instanceof Set
      ? options.reveal
      : new Set(Array.isArray(options.reveal) ? options.reveal : []);
  // 逐题揭晓：teamId -> 已经公开的题号集合。队伍整体揭晓（revealSet）后不再需要它。
  const revealedProblemSource = options.revealedProblems;
  const revealedProblemMap =
    revealedProblemSource instanceof Map
      ? revealedProblemSource
      : new Map(
          Object.entries(revealedProblemSource && typeof revealedProblemSource === "object" ? revealedProblemSource : {}).map(
            ([id, value]) => [id, value instanceof Set ? value : new Set(Array.isArray(value) ? value : [])],
          ),
        );
  const revealWindow = revealMode ? { freezeStartMs, elapsedMs: durationMs } : null;
  const revealedTime = (id) => (revealMode && revealSet.has(id) ? durationMs : freezeStartMs);
  const revealedWindow = (id) => (revealMode && revealSet.has(id) ? null : revealWindow);
  const revealedProblemsFor = (id) => {
    if (!revealMode || revealSet.has(id)) return null;
    return revealedProblemMap.get(id) || null;
  };

  const historicalRows = ranklist.teams.map((team) =>
    rowFromScore(
      {
        ...team,
        isOwn: false,
      },
      scoreHistorical(
        team,
        revealMode ? revealedTime(team.id) : historicalTime,
        problemCount,
        revealMode ? revealedWindow(team.id) : historicalFreezeWindow,
        revealedProblemsFor(team.id),
      ),
      problemCount,
    ),
  );

  // 多队伍：每个选手（participant）各自生成一支「自己的队伍」行，
  // 提交按 participantId 归属；单队伍模式仍沿用 options.ownTeam。
  const participants = Array.isArray(options.participants)
    ? options.participants.filter((p) => p && p.id)
    : [];
  const viewerId = options.viewerId || options.participantId || null;
  const includeLegacyTeam = options.includeLegacyTeam !== false;
  const ownBaseList = [];
  if (participants.length > 0) {
    participants.forEach((participant, index) => {
      ownBaseList.push({
        id: `own:${participant.id}`,
        participantId: participant.id,
        isMe: participant.id === viewerId,
        seed: Number.MAX_SAFE_INTEGER + index,
        name: participant.name || `队伍 ${index + 1}`,
        organization: participant.organization || "",
        official: true,
        members: participant.members || [],
        markers: [],
        isOwn: true,
      });
    });
  } else if (includeLegacyTeam) {
    ownBaseList.push({
      id: "__me__",
      participantId: null,
      isMe: true,
      seed: Number.MAX_SAFE_INTEGER,
      name: options.ownTeam?.name || "我的 VP 队",
      organization: options.ownTeam?.organization || "",
      official: true,
      members: options.ownTeam?.members || [],
      markers: [],
      isOwn: true,
    });
  }

  const scopedSubmissions = (participantId) =>
    participantId
      ? submissions.filter((submission) => submission && submission.participantId === participantId)
      : submissions;

  const ownRows = ownBaseList.map((base) =>
    rowFromScore(
      base,
      scoreOwn(
        scopedSubmissions(base.participantId),
        revealMode ? revealedTime(base.id) : ownTime,
        problemCount,
        revealMode ? revealedWindow(base.id) : ownFreezeWindow,
        revealedProblemsFor(base.id),
      ),
      problemCount,
    ),
  );
  const ownRow = ownRows.find((row) => row.isMe) || ownRows[0];

  const rows = historicalRows.concat(ownRows);
  rows.sort(compareRows);
  rows.forEach((row, index) => {
    row.rank = index + 1;
  });
  const ownFirstBlood = applyOwnFirstBlood(rows, problemCount);
  const medals = applyMedalCategories(rows, options.medals);

  // CCPC 新榜单模式：“比赛最后 1 小时封榜，封榜后榜单显示与原 XCPC 模式相同”。
  // 因此仅在封榜前（elapsedMs < freezeStartMs）启用盲题号与各队动态题目顺序；
  // 用户主动关掉封榜时，题号也照常公开。
  const blindActive =
    scoreboardMode === "ccpc" &&
    freezeMode !== "off" &&
    (freezeMs > 0 ? elapsedMs < freezeStartMs : elapsedMs < durationMs);
  const ccpc = applyCcpcDisplayOrder(rows, ranklist.problems, {
    scoreboardMode,
    blindActive,
    ccpcSettings: options.ccpc,
  });

  // 严格封榜时仍然给侧边栏一个“内部实时”视图；不改变公开榜单。
  // 多队伍时每支自己的队伍都有一份实时视图。
  let ownLive = ownRow;
  let ownLiveRows = ownRows;
  if (ownFrozen) {
    const liveRows = ownBaseList.map((base) =>
      rowFromScore(
        base,
        scoreOwn(scopedSubmissions(base.participantId), elapsedMs, problemCount),
        problemCount,
      ),
    );
    // 内部实时视图也要判断抢一血，但不能改到公开榜单的行内数据，
    // 所以这里把线下队伍与自己的队伍都复制一份再算。
    const cloneRow = (row) => ({
      ...row,
      cells: row.cells.map((cell) => ({ ...cell })),
    });
    const projected = historicalRows
      .map(cloneRow)
      .concat(liveRows.map(cloneRow))
      .sort(compareRows);
    projected.forEach((row, index) => {
      row.rank = index + 1;
    });
    applyOwnFirstBlood(projected, problemCount);
    // 内部实时视图也需要奖牌档位，但不要覆盖公开榜单的分数线。
    applyMedalCategories(projected, options.medals);
    const byId = new Map(projected.map((row) => [row.id, row]));
    ownLiveRows = liveRows.map((row) => byId.get(row.id) || row);
    ownLive = ownLiveRows.find((row) => row.isMe) || ownLiveRows[0];
  }

  const problemStats = ranklist.problems.map((problem, p) => {
    let solved = 0;
    let attempts = 0;
    for (const row of rows) {
      if (row.cells[p]?.s) solved += 1;
      attempts += row.cells[p]?.t || 0;
    }
    return { alias: problem.alias, solved, attempts };
  });

  return {
    scoreboardMode,
    ccpc,
    elapsedMs,
    freezeMs,
    historicalTime,
    freezeActive,
    freezeStartMs,
    freezeMode,
    revealActive: revealMode,
    revealedCount: revealMode ? revealSet.size : 0,
    ownFrozen,
    rows,
    own: ownRow,
    ownRows,
    ownLive,
    ownLiveRows,
    viewerId,
    medals,
    problemStats,
    totalTeams: rows.length,
    solvedTeams: rows.filter((row) => row.solved > 0).length,
    problems: ranklist.problems,
  };
}

export function formatClock(ms, options = {}) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  if (options.hideHours && hours === 0) return `${minutes}:${pad(seconds)}`;
  return `${options.padHours ? pad(hours) : hours}:${pad(minutes)}:${pad(seconds)}`;
}

export function parseClockInput(value) {
  const s = String(value ?? "").trim();
  if (!s) return null;
  const parts = s.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return Math.round((parts[0] * 60 + parts[1]) * 1000);
  if (parts.length === 3) return Math.round((parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000);
  return null;
}
