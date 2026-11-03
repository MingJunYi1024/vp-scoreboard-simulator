import path from "node:path";
import {
  DEFAULT_QOJ_LANGUAGES,
  extractQojContestId,
  fetchQojSubmitLanguages,
  submitToQoj,
} from "./qoj.js";
import {
  DEFAULT_CF_COMPILERS,
  fetchCfSubmitCompilers,
  submitToCodeforces,
} from "./codeforces.js";

const EXT_TO_LANG = {
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".c++": "cpp",
  ".cp": "cpp",
  ".c": "c",
  ".py": "py",
  ".pyw": "py",
  ".java": "java",
  ".rs": "rs",
  ".kt": "kt",
  ".kts": "kt",
  ".go": "go",
};

export const LANGUAGE_PRESETS = [
  { id: "cpp", label: "C++20 (推荐)" },
  { id: "c++23", label: "C++23" },
  { id: "c++17", label: "C++17" },
  { id: "py", label: "PyPy 3" },
  { id: "python3", label: "Python 3" },
  { id: "java", label: "Java" },
  { id: "c", label: "C" },
  { id: "rs", label: "Rust" },
  { id: "kt", label: "Kotlin" },
  { id: "go", label: "Go" },
];

export function inferLanguageFromFilename(fileName) {
  const ext = path.extname(String(fileName || "").trim()).toLowerCase();
  return EXT_TO_LANG[ext] || "";
}

/**
 * 从源码文件名智能推断题号（例如 `A.cpp`, `b_sol.cpp`, `C-brute.py`, `1900D.cpp`, `probE.cpp`）。
 * 避免把 `sol.cpp` / `main.cpp` 首字母误识别为 S / M 题。
 */
export function inferProblemFromFilename(fileName, problems = []) {
  const base = path.basename(String(fileName || "").trim());
  if (!base) return "";
  const dot = base.indexOf(".");
  const stem = (dot >= 0 ? base.slice(0, dot) : base).trim();
  if (!stem) return "";

  const validSet =
    Array.isArray(problems) && problems.length > 0
      ? new Set(problems.map((p) => String(p.alias).toUpperCase()))
      : null;
  const accept = (candidate) => {
    const upper = String(candidate || "").toUpperCase();
    if (!upper) return "";
    if (!validSet || validSet.has(upper)) return upper;
    const baseLetter = upper.replace(/\d+$/, "");
    if (baseLetter && validSet.has(baseLetter)) return baseLetter;
    return "";
  };

  // 1. 纯题号：A.cpp, m.cpp, A1.cpp
  if (/^[A-Za-z][0-9]*$/.test(stem) && stem.length <= 3) {
    const hit = accept(stem);
    if (hit) return hit;
  }

  // 2. 前缀分隔符：A_sol.cpp, B-force.py, C 2.cpp
  const prefixMatch = stem.match(/^([A-Za-z][0-9]?)[_\-.\s]+/);
  if (prefixMatch) {
    const hit = accept(prefixMatch[1]);
    if (hit) return hit;
  }

  // 3. 比赛号+题号：1900A.cpp, cf105000K.cpp, qoj3945C.cpp
  const contestMatch = stem.match(/^(?:cf|qoj|gym)?\d+([A-Za-z][0-9]?)$/i);
  if (contestMatch) {
    const hit = accept(contestMatch[1]);
    if (hit) return hit;
  }

  // 4. prob/problem 前缀：probA.cpp, problem_D.cpp
  const probMatch = stem.match(/^prob(?:lem)?[_\-\s]*([A-Za-z][0-9]?)$/i);
  if (probMatch) {
    const hit = accept(probMatch[1]);
    if (hit) return hit;
  }

  return "";
}

export function getSubmitReadiness(settings = {}, ranklist = null) {
  const problems = ranklist?.problems || [];
  const cf = settings?.codeforces || {};
  const qoj = settings?.qoj || {};

  const cfHasContest = Boolean(cf.contestUrl || cf.contestId);
  const cfHasCookie = Boolean(cf.cookie || cf.hasCookie);
  const cfReady = cfHasContest && cfHasCookie;
  let cfReason = "就绪";
  if (!cfHasContest && !cfHasCookie) {
    cfReason = "需配置 CF 比赛链接与登录 Cookie";
  } else if (!cfHasContest) {
    cfReason = "需填写 CF 比赛链接";
  } else if (!cfHasCookie) {
    cfReason = "直接交题需填写 CF 登录 Cookie（或粘贴 cURL）";
  }

  const qojContestId = extractQojContestId(qoj, problems);
  const qojHasProblemIds = problems.some((p) => Boolean(p?.qojId));
  const qojHasTarget = Boolean(qojContestId || qojHasProblemIds || qoj.contestUrl);
  const qojHasCookie = Boolean(qoj.cookie || qoj.hasCookie);
  const qojReady = qojHasTarget && qojHasCookie;
  let qojReason = "就绪";
  if (!qojHasTarget && !qojHasCookie) {
    qojReason = "需配置 QOJ 比赛链接与登录 Cookie";
  } else if (!qojHasTarget) {
    qojReason = "需填写 QOJ 比赛链接（如 https://qoj.ac/contest/3945）";
  } else if (!qojHasCookie) {
    qojReason = "需填写 QOJ 登录 Cookie（__Host-UOJSESSID 或 cURL）";
  }

  let recommendedSource = "qoj";
  if (qoj.enabled && qojReady) recommendedSource = "qoj";
  else if (cf.enabled && cfReady) recommendedSource = "cf";
  else if (qojReady) recommendedSource = "qoj";
  else if (cfReady) recommendedSource = "cf";
  else if (cfHasContest && !qojHasTarget) recommendedSource = "cf";
  else if (qojHasProblemIds || qojHasTarget) recommendedSource = "qoj";

  return {
    recommendedSource,
    presets: LANGUAGE_PRESETS,
    qoj: {
      ready: qojReady,
      reason: qojReason,
      hasCookie: qojHasCookie,
      hasTarget: qojHasTarget,
      contestId: qojContestId,
      contestUrl: qoj.contestUrl || "",
      username: qoj.username || "",
      defaultLanguages: DEFAULT_QOJ_LANGUAGES,
    },
    cf: {
      ready: cfReady,
      reason: cfReason,
      hasCookie: cfHasCookie,
      hasTarget: cfHasContest,
      contestUrl: cf.contestUrl || "",
      handles: cf.handles || "",
      defaultLanguages: DEFAULT_CF_COMPILERS,
    },
  };
}

export async function fetchSubmitLanguages({
  source,
  settings,
  ranklist,
  problemAlias = "",
  transport,
}) {
  if (source === "cf") {
    return fetchCfSubmitCompilers({
      config: settings?.codeforces || {},
      transport,
    });
  }
  return fetchQojSubmitLanguages({
    config: settings?.qoj || {},
    ranklistProblems: ranklist?.problems || [],
    problemAlias,
    transport,
  });
}

export async function submitSolution({
  source,
  problem,
  language,
  code,
  fileName = "",
  settings,
  ranklist,
  transport,
}) {
  const problems = ranklist?.problems || [];
  const readiness = getSubmitReadiness(settings, ranklist);
  const chosenSource =
    source === "cf" || source === "qoj" ? source : readiness.recommendedSource;

  const resolvedProblem =
    String(problem || "").trim().toUpperCase() ||
    inferProblemFromFilename(fileName, problems);
  if (!resolvedProblem) {
    throw new Error("未指定题号，且无法从文件名推断题号（请使用 -p 指定，如 -p A）。");
  }
  if (problems.length > 0 && !problems.some((p) => p.alias === resolvedProblem)) {
    throw new Error(
      `榜单中不存在题目 "${resolvedProblem}"（可用题号：${problems
        .map((p) => p.alias)
        .join(", ")}）。`,
    );
  }

  const resolvedLang =
    String(language || "").trim() ||
    inferLanguageFromFilename(fileName) ||
    "cpp";

  if (chosenSource === "cf") {
    return submitToCodeforces({
      config: settings?.codeforces || {},
      problem: resolvedProblem,
      language: resolvedLang,
      code,
      fileName,
      transport,
    });
  }

  return submitToQoj({
    config: settings?.qoj || {},
    ranklistProblems: problems,
    problem: resolvedProblem,
    language: resolvedLang,
    code,
    fileName,
    transport,
  });
}
