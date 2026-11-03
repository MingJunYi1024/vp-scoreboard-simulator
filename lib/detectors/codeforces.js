import crypto from "node:crypto";
import {
  errorMessage,
  fetchWithTimeout,
  mapProblem,
  parseProblemMap,
  safeExternalKey,
} from "./util.js";

const CF_BASE = "https://codeforces.com/api/";
const MAX_HANDLES = 10;

const VERDICT_MAP = {
  OK: "AC",
  WRONG_ANSWER: "WA",
  TIME_LIMIT_EXCEEDED: "TLE",
  MEMORY_LIMIT_EXCEEDED: "MLE",
  RUNTIME_ERROR: "RTE",
  COMPILATION_ERROR: "CE",
  IDLENESS_LIMIT_EXCEEDED: "ILE",
  SECURITY_VIOLATED: "SV",
  CRASHED: "CRASHED",
  FAILED: "FAIL",
  TESTING: "PENDING",
  REJECTED: "RJ",
  PRESENTATION_ERROR: "PE",
  OUTPUT_LIMIT_EXCEEDED: "OLE",
  PARTIAL: "PARTIAL",
};

export function parseHandles(value) {
  return [
    ...new Set(
      String(value || "")
        .split(/[\s,，;；]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ].slice(0, MAX_HANDLES);
}

function encodeParams(params) {
  return Object.keys(params)
    .filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== "")
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(params[key]))}`)
    .join("&");
}

export function buildSignedUrl(method, params, apiKey, apiSecret) {
  const merged = { ...params };
  if (!apiKey || !apiSecret) {
    return `${CF_BASE}${method}?${encodeParams(merged)}`;
  }
  const rand = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
  const time = Math.floor(Date.now() / 1000);
  merged.apiKey = apiKey;
  merged.time = time;
  const query = encodeParams(merged);
  const signature = `${rand}/${method}?${query}#${apiSecret}`;
  const hash = crypto.createHash("sha512").update(signature).digest("hex");
  return `${CF_BASE}${method}?${query}&apiSig=${rand}${hash}`;
}

function normalizeVerdict(verdict) {
  if (!verdict) return { verdict: "PENDING", pending: true, accepted: false };
  const normalized = VERDICT_MAP[verdict] || String(verdict).toUpperCase();
  return {
    verdict: normalized,
    pending: normalized === "PENDING",
    accepted: normalized === "AC",
  };
}

function submissionTime(submission, durationMs) {
  const rel = Number(submission.relativeTimeSeconds);
  if (Number.isFinite(rel) && rel >= 0 && rel * 1000 <= durationMs + 5 * 60_000) {
    return Math.round(rel * 1000);
  }
  return null;
}

async function callApi(method, params, config) {
  const url = buildSignedUrl(method, params, config.apiKey, config.apiSecret);
  const response = await fetchWithTimeout(
    url,
    {
      headers: {
        Accept: "application/json",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
      },
    },
    25_000,
  );
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    if (text.includes("Just a moment") || text.includes("cf_chl")) {
      throw new Error("Codeforces 返回了人机验证页，请稍后再试，或使用可在浏览器正常访问 CF 的网络环境。");
    }
    throw new Error(`Codeforces API 返回了非 JSON 内容（HTTP ${response.status}）。`);
  }
  if (!response.ok) {
    throw new Error(data?.comment || `Codeforces API HTTP ${response.status}`);
  }
  if (data.status !== "OK") {
    throw new Error(data.comment || "Codeforces API 返回 FAILED。");
  }
  return data.result;
}

/**
 * 拉取私有团体克隆赛的提交。
 * Codeforces 对 group contest 的 authenticated API 支持 groupCode 参数，
 * 签名方式见 https://codeforces.com/apiHelp （apiSig）。
 */
export async function fetchCodeforces(config, context, options = {}) {
  if (!config.contestId) throw new Error("请填写 CF contestId。");
  const handles = parseHandles(config.handles);
  if (handles.length === 0) throw new Error("请填写至少一个 CF handle。");
  if (!config.apiKey || !config.apiSecret) {
    throw new Error("私有团体克隆赛需要 CF API Key 与 Secret（团体成员需要有查看权限）。");
  }

  const warnings = [];
  const seen = new Map();
  const problemMap = parseProblemMap(config.problemMap);
  const durationMs = context.durationMs;
  const startAtMs = Number(context.startAtMs) || 0;
  const now = Date.now();

  for (let handleIndex = 0; handleIndex < handles.length; handleIndex += 1) {
    const handle = handles[handleIndex];
    const params = {
      contestId: config.contestId,
      handle,
      from: 1,
      count: 1000,
    };
    if (config.groupCode) params.groupCode = config.groupCode;
    if (config.asManager) params.asManager = "true";
    let result;
    try {
      result = await callApi("contest.status", params, config);
    } catch (error) {
      throw new Error(`查询 ${handle} 失败：${errorMessage(error)}`);
    }
    if (!Array.isArray(result)) continue;
    for (const sub of result) {
      if (!sub || sub.id == null) continue;
      if (sub.author?.participantType === "MANAGER") {
        // 管理员的测试提交不应算到队伍成绩里。
        continue;
      }
      const authorHandles = (sub.author?.members || []).map((m) => m.handle).filter(Boolean);
      const configuredHandles = new Set(handles.map((h) => h.toLowerCase()));
      if (
        authorHandles.length > 0 &&
        !authorHandles.some((h) => configuredHandles.has(h.toLowerCase()))
      ) {
        // 防御 API 忽略 handle 过滤而返回整场提交的情况。
        continue;
      }
      const matchedHandle =
        authorHandles.find((h) => h.toLowerCase() === handle.toLowerCase()) ||
        authorHandles[0] ||
        handle;
      const createdAtMs = Number(sub.creationTimeSeconds) * 1000;
      if (startAtMs && Number.isFinite(createdAtMs) && createdAtMs < startAtMs - 120_000) {
        continue;
      }
      let contestTimeMs = submissionTime(sub, durationMs);
      if (contestTimeMs == null) {
        if (startAtMs) {
          contestTimeMs = createdAtMs - startAtMs;
          warnings.push({
            code: "relative_time_fallback",
            message: `提交 ${sub.id} 没有可用的比赛内相对时间，已按创建时间估算。`,
          });
        } else {
          warnings.push({
            code: "without_start_time",
            message: `提交 ${sub.id} 缺少比赛内相对时间，已跳过（尚未设置 VP 开始时间）。`,
          });
          continue;
        }
      }
      if (contestTimeMs < 0) continue;
      if (contestTimeMs > durationMs + 5 * 60_000) {
        warnings.push({
          code: "after_contest",
          message: `提交 ${sub.id} 超出比赛时长，已忽略。`,
        });
        continue;
      }
      const rawAlias = sub.problem?.index || "";
      const mapped = mapProblem(rawAlias, problemMap, context.problems);
      if (!mapped) {
        warnings.push({
          code: "unknown_problem",
          message: `提交 ${sub.id} 的题号 ${rawAlias || "?"} 无法映射到榜单题目，已忽略；可在设置里配置题号映射。`,
        });
        continue;
      }
      const verdictInfo = normalizeVerdict(sub.verdict);
      const problem = context.problems[mapped.index];
      const externalKey = safeExternalKey("cf", sub.id);
      const url = config.groupCode
        ? `https://codeforces.com/group/${encodeURIComponent(config.groupCode)}/contest/${encodeURIComponent(config.contestId)}/submission/${sub.id}`
        : `https://codeforces.com/contest/${encodeURIComponent(config.contestId)}/submission/${sub.id}`;
      seen.set(externalKey, {
        source: "cf",
        externalKey,
        externalId: String(sub.id),
        problem: mapped.alias,
        problemIndex: mapped.index,
        problemRaw: rawAlias,
        problemName: sub.problem?.name || problem.title,
        verdict: verdictInfo.verdict,
        rawVerdict: sub.verdict || "",
        accepted: verdictInfo.accepted,
        pending: verdictInfo.pending,
        contestTimeMs: Math.max(0, Math.round(contestTimeMs)),
        createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : now,
        handle: matchedHandle,
        url,
        language: sub.programmingLanguage || "",
      });
    }
    // Codeforces 官方限制为每 2 秒最多 1 次 API 调用。
    if (handleIndex < handles.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 2200));
    }
  }

  const submissions = [...seen.values()].sort((a, b) => a.contestTimeMs - b.contestTimeMs);
  return {
    source: "cf",
    submissions,
    warnings,
    diagnostics: {
      handles,
      fetched: submissions.length,
      groupCode: config.groupCode || null,
      contestId: config.contestId,
    },
  };
}
