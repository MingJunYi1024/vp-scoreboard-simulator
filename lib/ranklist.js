/**
 * Rankland / XCPCIO .srk.json 解析器。
 *
 * 输出结构刻意保持“可直接回放”：
 * 每个队伍保存按题目分组的提交事件（毫秒时间戳与结果），
 * 前端只需要按当前 VP 时间过滤即可还原那一刻的榜单。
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

const UNIT_MS = {
  ms: 1,
  millisecond: 1,
  milliseconds: 1,
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
};

function timeToMs(value) {
  if (value == null) return 0;
  if (Array.isArray(value)) {
    const amount = Number(value[0]);
    if (!Number.isFinite(amount)) return 0;
    const unit = String(value[1] || "ms").toLowerCase();
    return Math.max(0, Math.round(amount * (UNIT_MS[unit] ?? 1)));
  }
  if (typeof value === "object") {
    return timeToMs([value.value, value.unit]);
  }
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

function durationToMs(value, fallback = 0) {
  if (Array.isArray(value)) {
    const amount = Number(value[0]);
    if (!Number.isFinite(amount)) return fallback;
    const unit = String(value[1] || "ms").toLowerCase();
    return Math.max(0, Math.round(amount * (UNIT_MS[unit] ?? 1)));
  }
  if (typeof value === "number") return Math.max(0, Math.round(value));
  return fallback;
}

export function pickName(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  for (const key of ["zh-CN", "zh-cn", "zh", "en", "fallback"]) {
    if (typeof value[key] === "string" && value[key].trim()) return value[key];
  }
  for (const v of Object.values(value)) {
    if (typeof v === "string" && v.trim()) return v;
  }
  return "";
}

export function normalizeResult(result) {
  if (result == null) return null;
  const raw = String(result).trim().toUpperCase();
  if (!raw) return null;
  const map = {
    OK: "AC",
    ACCEPTED: "AC",
    FIRST_BLOOD: "FB",
    "FIRST BLOOD": "FB",
    WRONG_ANSWER: "WA",
    "WRONG ANSWER": "WA",
    TIME_LIMIT_EXCEEDED: "TLE",
    "TIME LIMIT EXCEEDED": "TLE",
    MEMORY_LIMIT_EXCEEDED: "MLE",
    "MEMORY LIMIT EXCEEDED": "MLE",
    RUNTIME_ERROR: "RTE",
    "RUNTIME ERROR": "RTE",
    COMPILATION_ERROR: "CE",
    "COMPILATION ERROR": "CE",
    OUTPUT_LIMIT_EXCEEDED: "OLE",
    IDLENESS_LIMIT_EXCEEDED: "ILE",
    SECURITY_VIOLATED: "SV",
    PRESENTATION_ERROR: "PE",
    REJECTED: "RJ",
    UNKNOWN: "UKE",
    UNKNOWN_ERROR: "UKE",
    TESTING: "PENDING",
    WAITING: "PENDING",
    QUEUING: "PENDING",
    QUEUEING: "PENDING",
    JUDGING: "PENDING",
    COMPILING: "PENDING",
    RUNNING: "PENDING",
    PENDING: "PENDING",
  };
  return map[raw] ?? raw;
}

function safeColor(value) {
  const s = String(value || "").trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : "#64748b";
}

function qojProblemId(link) {
  if (typeof link !== "string") return null;
  const m =
    link.match(/qoj\.ac\/problem\/(\d+)/i) ||
    link.match(/qoj\.ac\/contest\/\d+\/problem\/(\d+)/i);
  return m ? m[1] : null;
}

function memberNames(teamMembers) {
  if (!Array.isArray(teamMembers)) return [];
  return teamMembers
    .map((m) => {
      if (typeof m === "string") return m;
      if (!m || typeof m !== "object") return "";
      return pickName(m.name) || pickName(m) || "";
    })
    .map((s) => String(s).trim())
    .filter(Boolean);
}

function markerInfo(markers, markerCatalog) {
  if (!Array.isArray(markers)) return [];
  const catalog = new Map(
    (Array.isArray(markerCatalog) ? markerCatalog : []).map((m) => [
      String(m.id),
      { id: String(m.id), label: pickName(m.label) || String(m.id), style: m.style || "" },
    ]),
  );
  return markers
    .map((m) => {
      const id = typeof m === "string" ? m : String(m?.id ?? "");
      if (!id) return null;
      const known = catalog.get(id);
      return known || { id, label: id, style: "" };
    })
    .filter(Boolean);
}

function buildEvents(statuses, problems, warnings) {
  const events = [];
  statuses.forEach((status, problemIndex) => {
    if (!status || typeof status !== "object") return;
    const solutions = Array.isArray(status.solutions) ? status.solutions : [];
    const statusResult = normalizeResult(status.result);
    const endTimeMs = timeToMs(status.time);

    if (solutions.length > 0) {
      let hasAccepted = false;
      for (const solution of solutions) {
        if (!solution || typeof solution !== "object") continue;
        const result = normalizeResult(solution.result);
        const timeMs = timeToMs(solution.time);
        if (!result) continue;
        if (ACCEPTED_RESULTS.has(result)) hasAccepted = true;
        events.push({
          p: problemIndex,
          t: Math.max(0, Math.round(timeMs)),
          r: result,
        });
      }
      // 极少数榜单只把最终结果放在 status 上，补一条 AC 以保持“已过题”正确。
      if (ACCEPTED_RESULTS.has(statusResult) && !hasAccepted) {
        events.push({
          p: problemIndex,
          t: statusResult === "FB" ? endTimeMs : endTimeMs,
          r: statusResult,
        });
      }
    } else if (statusResult && Number(status.tries || 0) > 0) {
      // 没有逐次提交时间时，只能保留最终结果；无法确定时间则跳过并在警告中说明。
      if (endTimeMs > 0) {
        events.push({
          p: problemIndex,
          t: endTimeMs,
          r: statusResult,
        });
      } else {
        warnings.push({
          code: "missing_solution_time",
          message: `题目 ${problems[problemIndex]?.alias ?? problemIndex + 1} 有 ${status.tries} 次提交但没有可用的时间戳，已跳过。`,
        });
      }
    }
  });

  events.sort((a, b) => a.t - b.t || a.p - b.p);
  return events;
}

/**
 * @param {string|Buffer|object} input 原始 JSON
 * @param {{sourceName?:string}} [options]
 */
export function parseRanklist(input, options = {}) {
  let data = input;
  if (Buffer.isBuffer(data)) data = data.toString("utf8");
  if (typeof data === "string") {
    try {
      data = JSON.parse(data.replace(/^\uFEFF/, ""));
    } catch (error) {
      throw new Error(`榜单不是合法 JSON：${error.message}`);
    }
  }
  if (!data || typeof data !== "object") throw new Error("榜单内容为空或格式不正确。");
  if (!Array.isArray(data.rows) || data.rows.length === 0) {
    throw new Error("榜单缺少 rows（队伍数据），可能不是 rankland .srk.json 文件。");
  }
  if (!Array.isArray(data.problems) || data.problems.length === 0) {
    throw new Error("榜单缺少 problems（题目数据）。");
  }

  const warnings = [];
  const problems = data.problems.map((problem, index) => {
    const alias = String(problem?.alias ?? String.fromCharCode(65 + index)).toUpperCase();
    return {
      alias,
      index,
      title: pickName(problem?.title) || alias,
      color: safeColor(problem?.style?.backgroundColor),
      link: typeof problem?.link === "string" ? problem.link : "",
      qojId: qojProblemId(problem?.link),
    };
  });

  const aliases = new Set();
  for (const problem of problems) {
    if (aliases.has(problem.alias)) {
      throw new Error(`题目别名重复：${problem.alias}`);
    }
    aliases.add(problem.alias);
  }

  const markerCatalog = Array.isArray(data.markers) ? data.markers : [];
  let solutionEvents = 0;
  const teams = data.rows.map((row, seed) => {
    const user = row?.user || {};
    const teamId = String(user.id ?? seed + 1);
    const events = buildEvents(Array.isArray(row?.statuses) ? row.statuses : [], problems, warnings);
    solutionEvents += events.length;
    const finalScore = row?.score || {};
    return {
      id: teamId,
      seed,
      name: pickName(user.name) || `Team ${teamId}`,
      organization: typeof user.organization === "string" ? user.organization : "",
      official: user.official !== false,
      members: memberNames(user.teamMembers),
      markers: markerInfo(user.markers, markerCatalog),
      photo: typeof user.photo === "string" ? user.photo : "",
      events,
      finalSolved: Number(finalScore.value) || 0,
      finalPenalty: Math.floor(timeToMs(finalScore.time) / 60000),
    };
  });

  const contest = data.contest || {};
  const durationMs = durationToMs(contest.duration, 5 * 3_600_000);
  const freezeMs = durationToMs(contest.frozenDuration, 0);
  if (durationMs <= 0) throw new Error("比赛时长无效。");
  if (freezeMs > durationMs) warnings.push({ code: "freeze_too_long", message: "封榜时长大于比赛时长，已按比赛时长处理。" });

  const series = Array.isArray(data.series)
    ? data.series.map((s) => ({
        title: pickName(s?.title) || "",
        segments: Array.isArray(s?.segments)
          ? s.segments.map((seg) => ({ title: pickName(seg?.title) || "", style: seg?.style || "" }))
          : [],
      }))
    : [];

  return {
    type: "vp-ranklist",
    schemaVersion: String(data.version ?? ""),
    sourceName: options.sourceName || "",
    importedAt: new Date().toISOString(),
    contest: {
      title: pickName(contest.title) || "Untitled Contest",
      titleEn: pickName(contest.title?.en) || "",
      startAt: typeof contest.startAt === "string" ? contest.startAt : "",
      durationMs,
      freezeMs: Math.min(freezeMs, durationMs),
      series,
    },
    problems,
    teams,
    stats: {
      teams: teams.length,
      problems: problems.length,
      solutionEvents,
      warnings: warnings.slice(0, 30),
      warningCount: warnings.length,
    },
  };
}

export function isValidRanklist(value) {
  return Boolean(
    value &&
      value.type === "vp-ranklist" &&
      value.contest &&
      Number.isFinite(value.contest.durationMs) &&
      Array.isArray(value.problems) &&
      Array.isArray(value.teams),
  );
}
