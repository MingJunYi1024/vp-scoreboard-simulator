import path from "node:path";
import {
  DEFAULT_USER_AGENT,
  extractCurlInfo,
  isCloudflareChallengePage,
  isCommandSnippetText,
} from "../detectors/http.js";
import {
  extractNavPillsHtml,
  extractRowHandles,
  extractViewerIdentity,
  extractViewerUsername,
  isValidQojUsername,
  parseQojServerTime,
  parseQojTime,
  sanitizeQojCookie,
  stripTags,
} from "../detectors/qoj.js";
import { parseProblemMap } from "../detectors/util.js";
import {
  buildMultipartBody,
  mergeCookies,
  omitCookies,
  sendHttpRequest,
} from "./http-form.js";

const QOJ_ORIGIN = "https://qoj.ac";
const SHOW_ALL_SUBMISSIONS_COOKIES = ["show_all_submissions", "uoj_show_all_submissions"];

/** 缓存 contestId -> Map<alias, qojProblemId>，供交题与检测共享 */
const contestProblemCache = new Map();

function rememberContestProblemId(contestId, alias, problemId) {
  if (!contestId || !alias || !problemId) return;
  const cid = String(contestId);
  let map = contestProblemCache.get(cid);
  if (!map) {
    map = new Map();
    contestProblemCache.set(cid, map);
  }
  map.set(String(alias).toUpperCase(), String(problemId));
}

function inferUploadFileName(fileName, selectedLangId) {
  const cleanBase = path.basename(String(fileName || "").trim());
  if (cleanBase && /\.[a-z0-9+]+$/i.test(cleanBase)) {
    return cleanBase;
  }
  const lower = String(selectedLangId || "").toLowerCase();
  if (lower.includes("java")) return "Main.java";
  if (lower.includes("py")) return "solution.py";
  if (lower.includes("rust")) return "main.rs";
  if (lower.includes("kotlin")) return "Main.kt";
  if (lower.includes("go")) return "main.go";
  if (/^c(?:99|11|17|89)?$/.test(lower)) return "main.c";
  return "main.cpp";
}

export function getCachedQojContestProblems(contestId) {
  if (!contestId) return null;
  return contestProblemCache.get(String(contestId)) || null;
}

export const DEFAULT_QOJ_LANGUAGES = [
  { id: "C++20", label: "C++ 20" },
  { id: "C++23", label: "C++ 23" },
  { id: "C++26", label: "C++ 26" },
  { id: "C++17", label: "C++ 17" },
  { id: "C++14", label: "C++ 14" },
  { id: "C11", label: "C 11" },
  { id: "C99", label: "C 99" },
  { id: "PyPy3", label: "Python 3 (PyPy)" },
  { id: "Python3", label: "Python 3 (CPython)" },
  { id: "Java21", label: "Java 21" },
  { id: "Java17", label: "Java 17" },
  { id: "Java11", label: "Java 11" },
  { id: "Java8", label: "Java 8" },
  { id: "Rust", label: "Rust" },
  { id: "Kotlin", label: "Kotlin" },
  { id: "Go", label: "Go" },
];

const QOJ_LANG_PREFERENCES = {
  cpp: ["C++20", "C++23", "C++17", "C++14", "C++26", "C++11", "C++"],
  cc: ["C++20", "C++23", "C++17", "C++14", "C++26", "C++"],
  cxx: ["C++20", "C++23", "C++17", "C++14", "C++26", "C++"],
  "c++": ["C++20", "C++23", "C++17", "C++14", "C++26", "C++"],
  "c++20": ["C++20", "C++23", "C++17"],
  "c++23": ["C++23", "C++20", "C++26", "C++17"],
  "c++26": ["C++26", "C++23", "C++20"],
  "c++17": ["C++17", "C++20", "C++14"],
  "c++14": ["C++14", "C++17", "C++20"],
  c: ["C11", "C99", "C"],
  c11: ["C11", "C99", "C"],
  c99: ["C99", "C11", "C"],
  py: ["PyPy3", "Python3", "Python"],
  pypy: ["PyPy3", "Python3"],
  pypy3: ["PyPy3", "Python3"],
  python: ["Python3", "PyPy3"],
  python3: ["Python3", "PyPy3"],
  java: ["Java21", "Java17", "Java11", "Java8", "Java"],
  rs: ["Rust"],
  rust: ["Rust"],
  kt: ["Kotlin"],
  kotlin: ["Kotlin"],
  go: ["Go"],
};

function decodeAttr(value) {
  return String(value || "")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .trim();
}

function getTagAttr(tagHtml, attrName) {
  const re = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    "i",
  );
  const m = String(tagHtml).match(re);
  return m ? decodeAttr(m[1] ?? m[2] ?? m[3] ?? "") : "";
}

export function extractQojContestId(config = {}, problems = []) {
  for (const raw of [config.contestUrl, config.submissionsUrl]) {
    let text = String(raw || "").trim();
    if (!text) continue;
    if (isCommandSnippetText(text) || /curl/i.test(text)) {
      text = extractCurlInfo(text).url || text;
    }
    text = text.replace(/[\^"'\\]+$/g, "").trim();
    if (/^\d+$/.test(text)) return text;
    const m =
      text.match(/\/contest\/(\d+)/i) ||
      text.match(/[?&]contest_id=(\d+)/i);
    if (m) return m[1];
  }
  for (const p of problems || []) {
    const m = String(p?.link || "").match(/qoj\.ac\/contest\/(\d+)\/problem\/\d+/i);
    if (m) return m[1];
  }
  return "";
}

/**
 * 解析 QOJ 比赛首页 `/contest/<id>` 的题目列表，建立 `A -> 10521` 的映射。
 */
export function parseQojContestProblemMap(html, contestId, ranklistProblems = []) {
  const map = new Map();
  const cleaned = String(html || "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ");
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const orderedIds = [];
  let rowMatch;
  while ((rowMatch = rowRe.exec(cleaned))) {
    const rowBody = rowMatch[1];
    const linkMatch = contestId
      ? rowBody.match(new RegExp(`/contest/${contestId}/problem/(\\d+)`, "i")) ||
        rowBody.match(/\/problem\/(\d+)/i)
      : rowBody.match(/\/problem\/(\d+)/i);
    if (!linkMatch) continue;
    const pid = linkMatch[1];
    if (!orderedIds.includes(pid)) orderedIds.push(pid);

    const cells = [];
    const tdRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
    let tdMatch;
    while ((tdMatch = tdRe.exec(rowBody))) {
      cells.push(stripTags(tdMatch[1]).trim());
    }
    for (const cellText of cells.slice(0, 3)) {
      const m =
        cellText.match(/^#?([A-Z][0-9]{0,2})$/i) ||
        cellText.match(/^#?([A-Z][0-9]{0,2})\s*[.、:：\-]\s+\S/i);
      if (m) {
        map.set(m[1].toUpperCase(), pid);
        break;
      }
    }
  }

  if (orderedIds.length > 0 && orderedIds.length === ranklistProblems.length) {
    const usedPids = new Set(map.values());
    ranklistProblems.forEach((prob, idx) => {
      const alias = String(prob?.alias || "").toUpperCase();
      const pid = orderedIds[idx];
      if (alias && pid && !map.has(alias) && !usedPids.has(pid)) {
        map.set(alias, pid);
        usedPids.add(pid);
      }
    });
  }
  return map;
}

/**
 * 从 QOJ 题目页提取提交表单 `#form-answer` 的 `_token`、提交地址、字段前缀、可选语言及是否强制文件上传。
 * 严格区分真正的交题表单（`#form-answer`）与自定义测试（`#form-custom_test`）/报名确认（`#form-confirm` / `#form-regvir`），
 * 防止题目禁止提交或被重定向时误拿其他表单的 `_token` 盲目 POST 导致无意义的 HTTP 302。
 */
export function parseQojProblemForm(html) {
  const text = String(html || "");
  let answerFormTag = "";
  let answerFormBody = "";
  let hasAnswerForm = false;
  let hasZipOnlyForm = false;

  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let formMatch;
  while ((formMatch = formRe.exec(text))) {
    const rawTag = `<form ${formMatch[1]}>`;
    const body = formMatch[2] || "";
    const formId = getTagAttr(rawTag, "id").toLowerCase();
    if (formId === "form-answer") {
      answerFormTag = rawTag;
      answerFormBody = body;
      hasAnswerForm = true;
      break;
    }
    if (formId === "form-zip-answer") {
      hasZipOnlyForm = true;
      continue;
    }
    if (
      formId === "form-custom_test" ||
      formId === "form-search-problem" ||
      formId === "form-confirm" ||
      formId === "form-regvir"
    ) {
      continue;
    }
    if (
      !hasAnswerForm &&
      (/\bname\s*=\s*["']answer_answer_language["']/i.test(body) ||
        /source_code_form_group\s*\(\s*['"]answer_answer['"]/i.test(body) ||
        /\bname\s*=\s*["']submit-answer["']/i.test(body))
    ) {
      answerFormTag = rawTag;
      answerFormBody = body;
      hasAnswerForm = true;
    }
  }

  let token = "";
  const tokenScopes = hasAnswerForm ? [answerFormBody, text] : [];
  for (const scope of tokenScopes) {
    const inputRe = /<input\b[^>]*>/gi;
    let match;
    while ((match = inputRe.exec(scope))) {
      const tag = match[0];
      if (getTagAttr(tag, "name") === "_token") {
        token = getTagAttr(tag, "value");
        if (token) break;
      }
    }
    if (token) break;
  }

  let fieldPrefix = "answer_answer";
  let hideTextboxSubmit = false;
  const languages = [];
  const collectOptions = (optionsHtml) => {
    const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
    let optMatch;
    while ((optMatch = optRe.exec(optionsHtml))) {
      const rawAttrs = `<option ${optMatch[1]}>`;
      const val = getTagAttr(rawAttrs, "value");
      const label = stripTags(optMatch[2]).trim() || val;
      const id = val || label;
      if (id && !languages.some((item) => item.id === id)) {
        languages.push({ id, label });
      }
    }
  };

  if (hasAnswerForm) {
    const selectRe = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
    let selectMatch;
    while ((selectMatch = selectRe.exec(answerFormBody))) {
      const selectTag = `<select ${selectMatch[1]}>`;
      const selectName = getTagAttr(selectTag, "name");
      if (/^(.+)_language$/i.test(selectName) && !/^custom_test/i.test(selectName)) {
        fieldPrefix = selectName.replace(/_language$/i, "");
        collectOptions(selectMatch[2]);
        break;
      }
    }

    if (languages.length === 0) {
      const jsGroupRe =
        /source_code_form_group\s*\(\s*(['"])([^'"]+)\1\s*,\s*[^,]+,\s*(["'])((?:\\.|(?!\3)[\s\S])*)\3(?:\s*,\s*(true|false|1|0))?\s*\)/gi;
      let jsMatch;
      while ((jsMatch = jsGroupRe.exec(answerFormBody))) {
        const groupName = jsMatch[2] || "";
        if (/^custom_test/i.test(groupName)) continue;
        fieldPrefix = groupName || "answer_answer";
        const unescaped = (jsMatch[4] || "")
          .replace(/\\"/g, '"')
          .replace(/\\'/g, "'")
          .replace(/\\\//g, "/");
        collectOptions(unescaped);
        const fourthArg = String(jsMatch[5] || "").toLowerCase();
        hideTextboxSubmit = fourthArg === "true" || fourthArg === "1";
        break;
      }
    }
  }

  let submitName = "submit-answer";
  let submitValue = "answer";
  if (hasAnswerForm) {
    const btnMatch = answerFormBody.match(
      /<(?:button|input)\b[^>]*\btype\s*=\s*["']submit["'][^>]*>/i,
    );
    if (btnMatch) {
      const parsedName = getTagAttr(btnMatch[0], "name");
      const parsedVal = getTagAttr(btnMatch[0], "value");
      if (parsedName) submitName = parsedName;
      if (parsedVal) submitValue = parsedVal;
    }
  }

  return {
    token,
    languages: languages.length > 0 ? languages : DEFAULT_QOJ_LANGUAGES,
    hasLanguageSelect: languages.length > 0,
    hasAnswerForm,
    hasZipOnlyForm,
    action: answerFormTag ? getTagAttr(answerFormTag, "action") : "",
    fieldPrefix,
    submitName,
    submitValue,
    hideTextboxSubmit,
  };
}

export function resolveQojLanguage(requested, available = DEFAULT_QOJ_LANGUAGES) {
  const list = Array.isArray(available) && available.length > 0 ? available : DEFAULT_QOJ_LANGUAGES;
  const raw = String(requested || "cpp")
    .trim()
    .replace(/^\./, "");
  const lower = raw.toLowerCase();

  const exact = list.find(
    (opt) => opt.id.toLowerCase() === lower || opt.label.toLowerCase() === lower,
  );
  if (exact) return exact;

  const prefs = QOJ_LANG_PREFERENCES[lower] || (raw ? [raw] : QOJ_LANG_PREFERENCES.cpp);
  for (const pref of prefs) {
    const pLower = pref.toLowerCase();
    const hit =
      list.find((opt) => opt.id.toLowerCase() === pLower) ||
      list.find((opt) => opt.id.toLowerCase().startsWith(pLower)) ||
      list.find((opt) => opt.label.toLowerCase().startsWith(pLower));
    if (hit) return hit;
  }

  return null;
}

export function extractQojSubmissionIds(html) {
  const ids = new Set();
  const re = /\/submission\/(\d+)\b/gi;
  let m;
  while ((m = re.exec(String(html || "")))) {
    ids.add(m[1]);
  }
  return ids;
}

export function extractQojSubmissionIdFromResponse(response, origin = QOJ_ORIGIN) {
  if (!response) return null;
  let target = "";
  if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
    try {
      target = new URL(response.location, origin).toString();
    } catch {
      target = "";
    }
  } else if (response.status === 200 && response.finalUrl) {
    target = response.finalUrl;
  }
  if (!target) return null;
  try {
    const parsed = new URL(target);
    const originHost = new URL(origin).hostname;
    if (parsed.hostname !== originHost) return null;
    const m = parsed.pathname.match(/^\/submission\/(\d+)\/?$/i);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/**
 * 判断 QOJ 比赛提交列表页是否处于“仅显示当前登录用户本人提交”模式
 *（即 `input-show_all_submissions` 复选框存在且未勾选 `checked`，服务端已强制按 `Auth::id()` 过滤）。
 */
function isSelfScopedContestSubmissionsHtml(html) {
  const m = String(html || "").match(
    /<input\b[^>]*\bid\s*=\s*["']input-show_all_submissions["'][^>]*>/i,
  );
  if (!m) return false;
  return !/\bchecked\b/i.test(m[0]);
}

function normalizeHandleSet(handle) {
  const rawItems = Array.isArray(handle) ? handle : [String(handle || "")];
  const out = [];
  const add = (val) => {
    const lower = String(val || "").trim().toLowerCase();
    if (lower && lower !== "qingyu" && !out.includes(lower)) {
      out.push(lower);
    }
  };
  for (const item of rawItems) {
    for (const phrase of String(item || "").split(/[,;，；\r\n]+/)) {
      add(phrase);
    }
    for (const tok of String(item || "").split(/[,;，；\s]+/)) {
      add(tok);
    }
  }
  return out;
}

export function findNewQojSubmissionId(
  html,
  previousIds,
  {
    problemId = "",
    handle = "",
    minSubmissionId = 0,
    minSubmissionAfterMs = 0,
    selfScoped = false,
  } = {},
) {
  const prev = previousIds instanceof Set ? previousIds : new Set(previousIds || []);
  const cleaned = String(html || "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ");
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const matched = [];
  const fallbackByHandle = [];
  const problemOnlyMatched = [];
  const wantedHandles = normalizeHandleSet(handle);
  const wantedPid = String(problemId || "").trim();
  const isSelfScopedPage = selfScoped || isSelfScopedContestSubmissionsHtml(html);

  let rowMatch;
  while ((rowMatch = rowRe.exec(cleaned))) {
    const rowHtml = rowMatch[1];
    const sidMatch = rowHtml.match(/\/submission\/(\d+)\b/i);
    if (!sidMatch) continue;
    const sid = sidMatch[1];
    if (prev.has(sid)) continue;
    if (minSubmissionId > 0 && Number(sid) <= minSubmissionId) continue;

    const rowText = stripTags(rowHtml);
    const rowTimeMs = parseQojTime(rowHtml, rowText);
    if (minSubmissionAfterMs > 0 && rowTimeMs != null && rowTimeMs < minSubmissionAfterMs) {
      continue;
    }

    const rowHandles = extractRowHandles(rowHtml);
    const userOk =
      wantedHandles.length === 0 ||
      rowHandles.length === 0 ||
      rowHandles.some((h) => wantedHandles.includes(h.toLowerCase()));
    const hasProblem =
      !wantedPid ||
      new RegExp(`/problem/${wantedPid}(?:\\D|$)`, "i").test(rowHtml);

    if (userOk) {
      if (hasProblem) {
        matched.push(sid);
      } else {
        fallbackByHandle.push(sid);
      }
    } else if (hasProblem && wantedPid) {
      problemOnlyMatched.push({
        sid,
        freshByClock:
          minSubmissionAfterMs > 0 && rowTimeMs != null && rowTimeMs >= minSubmissionAfterMs,
      });
    }
  }

  let pool = matched;
  if (pool.length === 0 && (!wantedPid || prev.size > 0 || isSelfScopedPage)) {
    pool = fallbackByHandle;
  }
  if (pool.length === 0 && problemOnlyMatched.length > 0) {
    const freshProblemOnly = problemOnlyMatched.filter((item) => item.freshByClock);
    if (isSelfScopedPage) {
      pool = problemOnlyMatched.map((item) => item.sid);
    } else if (
      problemOnlyMatched.length === 1 &&
      (prev.size > 0 || problemOnlyMatched[0].freshByClock)
    ) {
      pool = [problemOnlyMatched[0].sid];
    } else if (freshProblemOnly.length === 1) {
      pool = [freshProblemOnly[0].sid];
    }
  }
  if (pool.length === 0) return null;
  pool.sort((a, b) => Number(b) - Number(a));
  return pool[0];
}

function extractQojSubmitTabError(html) {
  const m = String(html || "").match(
    /<div\b[^>]*\bid\s*=\s*["']tab-submit-answer["'][^>]*>([\s\S]{1,2000}?)<\/div>/i,
  );
  if (!m) return "";
  if (/<form\b[^>]*\bid\s*=\s*["']form-answer["']/i.test(m[1])) return "";
  const msg = stripTags(m[1]).replace(/\s+/g, " ").trim();
  return msg.slice(0, 240);
}

export function extractQojPageError(html) {
  // 剔除题目页底部的讨论/Issue 指引区（内含固定的 `.text-danger` 提示 "This is NOT for reporting issues!"），避免误判为提交报错
  const text = String(html || "").replace(
    /<div\b[^>]*\bid\s*=\s*["']tab-discussions-issues["'][^>]*>[\s\S]*$/i,
    "",
  );
  const alertRe =
    /<(?:div|p|span)\b[^>]*class=["'][^"']*(?:alert-danger|help-block|text-danger)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|p|span)>/gi;
  const messages = [];
  let m;
  while ((m = alertRe.exec(text))) {
    const msg = stripTags(m[1]).trim();
    if (msg && !/this is not for reporting issues/i.test(msg)) {
      messages.push(msg);
    }
  }
  if (messages.length > 0) return messages.join("；").slice(0, 300);

  const contentMatch = text.match(
    /<div\b[^>]*class=["'][^"']*\buoj-content\b[^"']*["'][^>]*>([\s\S]{1,2500}?)<\/div>\s*<div\b[^>]*class=["'][^"']*\buoj-footer\b/i,
  );
  const contentText = contentMatch
    ? stripTags(contentMatch[1]).replace(/\s+/g, " ").trim()
    : "";

  const title = stripTags(text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
  if (/^\s*(?:error|message|notice|错误|消息|提示|403|404|406|500)(?:\s*[-–—|]|$)/i.test(title)) {
    return (contentText || title).slice(0, 260);
  }
  if (
    contentText &&
    /^(?:403|404)\b|please login first|请先登录|禁止访问|forbidden|交题交得太快|too fast|page has expired|页面已过期/i.test(
      contentText,
    )
  ) {
    return contentText.slice(0, 240);
  }
  return "";
}

function isQojLoggedOutHtml(html) {
  const text = String(html || "");
  if (/\bdata-logged-in\s*=\s*["']0["']/i.test(text)) {
    return true;
  }
  const navPillsInner = extractNavPillsHtml(text);
  if (
    navPillsInner !== null &&
    /\/login(?:[?#"'\s>]|$)/i.test(navPillsInner) &&
    !/\/logout\b/i.test(navPillsInner)
  ) {
    return true;
  }
  return false;
}

function checkQojPageGuard(res, html) {
  if (isCloudflareChallengePage(html)) {
    throw new Error(
      "QOJ 被 Cloudflare 人机验证拦截：请在浏览器打开 QOJ，按 F12 → Network 复制任意已登录请求的 Copy as cURL 粘贴到 QOJ Cookie 框后重试。",
    );
  }
  if (
    (res.finalUrl && /\/login(?:[?#]|$)/i.test(res.finalUrl)) ||
    (/\/login(?:[?#]|$)/i.test(res.location || "")) ||
    (/<title>\s*Login\b|id=["'](?:form-login|login-form)["']|name=["']password["']/i.test(html) &&
      !/name=["']_token["'][\s\S]*answer_answer/i.test(html)) ||
    isQojLoggedOutHtml(html)
  ) {
    throw new Error(
      "QOJ 登录态已失效（未登录或跳转到了登录页）：请更新 QOJ Cookie（__Host-UOJSESSID）或粘贴浏览器 Copy as cURL。",
    );
  }
  if (res.status === 403) {
    throw new Error("QOJ 返回 HTTP 403（无权限访问该比赛或被 Cloudflare 拦截），请检查比赛链接与 Cookie。");
  }
  if (res.status === 404) {
    throw new Error("QOJ 返回 HTTP 404（题目或比赛不存在），请检查 QOJ 比赛链接与题目映射。");
  }
  if (res.status >= 400) {
    throw new Error(`QOJ 请求失败：HTTP ${res.status}`);
  }
}

function resolveQojProblemIdFromConfig(alias, ranklistProblem, configProblemMap) {
  const upper = String(alias || "").trim().toUpperCase();
  const parsedMap = parseProblemMap(configProblemMap);
  // 支持用户在 problemMap 写 `10521=A` 或 `A=10521`
  for (const [k, v] of parsedMap.entries()) {
    if (k === upper && /^\d+$/.test(v)) return v;
    if (v === upper && /^\d+$/.test(k)) return k;
  }
  if (ranklistProblem?.qojId && /^\d+$/.test(String(ranklistProblem.qojId))) {
    return String(ranklistProblem.qojId);
  }
  if (ranklistProblem?.link) {
    const m =
      ranklistProblem.link.match(/qoj\.ac\/contest\/\d+\/problem\/(\d+)/i) ||
      ranklistProblem.link.match(/qoj\.ac\/problem\/(\d+)/i);
    if (m) return m[1];
  }
  return "";
}

async function resolveQojProblemTarget({
  alias,
  ranklistProblems,
  config,
  cookie,
  userAgent,
  transport,
}) {
  const upper = String(alias || "").trim().toUpperCase();
  const problemObj = (ranklistProblems || []).find((p) => p.alias === upper);
  if (!problemObj) {
    throw new Error(`榜单中不存在题号 ${upper}。`);
  }

  const contestId = extractQojContestId(config, ranklistProblems);
  let problemId = resolveQojProblemIdFromConfig(upper, problemObj, config.problemMap);
  let activeCookie = cookie;

  if (!problemId && contestId) {
    const cached = contestProblemCache.get(contestId);
    if (cached?.has(upper)) {
      problemId = cached.get(upper);
    } else {
      const contestUrl = `${QOJ_ORIGIN}/contest/${contestId}?locale=en`;
      const res = await sendHttpRequest(contestUrl, {
        method: "GET",
        cookie: activeCookie,
        userAgent,
        referer: `${QOJ_ORIGIN}/`,
        transport,
      });
      activeCookie = mergeCookies(activeCookie, res.setCookies);
      checkQojPageGuard(res, res.body);
      const discovered = parseQojContestProblemMap(res.body, contestId, ranklistProblems);
      if (discovered.size > 0) {
        contestProblemCache.set(contestId, discovered);
      }
      problemId = discovered.get(upper) || "";
    }
  }

  if (!problemId) {
    throw new Error(
      contestId
        ? `无法从 QOJ 比赛 #${contestId} 中解析题目 ${upper} 对应的题号。请确认该账号已报名/开始该场 QOJ 比赛，或在 QOJ 题号映射中填写 ${upper}=题号。`
        : `未填写 QOJ 比赛链接（如 https://qoj.ac/contest/3945），且榜单中缺少题目 ${upper} 的 QOJ 题号。请先在「提交检测 → QOJ」中填写比赛链接。`,
    );
  }

  if (contestId) {
    rememberContestProblemId(contestId, upper, problemId);
  }

  const problemUrl = contestId
    ? `${QOJ_ORIGIN}/contest/${contestId}/problem/${problemId}`
    : `${QOJ_ORIGIN}/problem/${problemId}`;

  return {
    contestId,
    problemId,
    problemUrl,
    cookie: activeCookie,
  };
}

function checkQojProblemPageAccess(res, html, target) {
  checkQojPageGuard(res, html);
  const finalUrl = String(res.finalUrl || "");
  if (/\/confirm-participation\b/i.test(finalUrl)) {
    throw new Error(
      "QOJ 需要先确认参赛（Confirm Participation）：请先在浏览器打开该场 QOJ 比赛任意题目并点击确认参赛后重试。",
    );
  }
  if (/\/register(?:[?#/]|$)/i.test(finalUrl)) {
    throw new Error(
      "该 QOJ 比赛需要先报名（Register）：请先在浏览器打开比赛页面完成报名或开启虚拟参赛后重试。",
    );
  }
  if (
    target?.contestId &&
    finalUrl &&
    new RegExp(`/contest/${target.contestId}/?(?:[?#]|$)`, "i").test(finalUrl) &&
    !/\/problem\/\d+/i.test(finalUrl)
  ) {
    const pageErr = extractQojPageError(html);
    throw new Error(
      pageErr
        ? `访问 QOJ 题目页被重定向回比赛首页（${pageErr}）。`
        : "访问 QOJ 题目页被重定向回比赛首页，可能是比赛尚未开始，或需要先在浏览器报名/开始虚拟参赛。",
    );
  }
}

function resolveFormPostUrl(formAction, defaultProblemUrl) {
  if (!formAction) return defaultProblemUrl;
  try {
    const resolved = new URL(formAction, defaultProblemUrl);
    const fallback = new URL(defaultProblemUrl);
    if (resolved.origin !== fallback.origin) return defaultProblemUrl;
    if (resolved.pathname === fallback.pathname) {
      resolved.searchParams.delete("locale");
      const qs = resolved.searchParams.toString();
      return qs ? `${fallback.origin}${fallback.pathname}?${qs}` : defaultProblemUrl;
    }
    return resolved.toString();
  } catch {
    return defaultProblemUrl;
  }
}

const recentRealSubmittedIds = new Set();

/**
 * 拉取当前 QOJ 比赛某题支持的语言列表（同时验证 Cookie 与题目可达性）。
 */
export async function fetchQojSubmitLanguages({
  config,
  ranklistProblems = [],
  problemAlias = "",
  transport,
}) {
  const combinedRaw = `${config?.contestUrl || ""}\n${config?.cookie || ""}`;
  const curlInfo =
    isCommandSnippetText(combinedRaw) || /curl/i.test(combinedRaw)
      ? extractCurlInfo(combinedRaw)
      : {};
  const cookie = sanitizeQojCookie(config?.cookie || curlInfo.cookie);
  if (!cookie) {
    throw new Error("请先配置 QOJ 登录 Cookie（__Host-UOJSESSID）。");
  }
  const userAgent = config?.userAgent || curlInfo.userAgent || DEFAULT_USER_AGENT;
  const alias =
    String(problemAlias || ranklistProblems[0]?.alias || "A")
      .trim()
      .toUpperCase();

  const target = await resolveQojProblemTarget({
    alias,
    ranklistProblems,
    config: { ...config, contestUrl: config?.contestUrl || curlInfo.url || "" },
    cookie,
    userAgent,
    transport,
  });

  const pageRes = await sendHttpRequest(`${target.problemUrl}?locale=en`, {
    method: "GET",
    cookie: target.cookie,
    userAgent,
    referer: `${QOJ_ORIGIN}/`,
    transport,
  });
  checkQojProblemPageAccess(pageRes, pageRes.body, target);
  const form = parseQojProblemForm(pageRes.body);
  const viewer = extractViewerUsername(pageRes.body);

  return {
    languages: form.languages,
    viewerHandle: viewer || "",
    contestId: target.contestId,
    problemId: target.problemId,
  };
}

/**
 * 直接向 QOJ 提交代码，返回确认后的新提交号 sid。
 */
export async function submitToQoj({
  config,
  ranklistProblems = [],
  problem,
  language,
  code,
  fileName = "",
  transport,
  retryDelaysMs,
}) {
  const sourceCode = String(code ?? "");
  if (!sourceCode.trim()) throw new Error("提交代码不能为空。");

  const combinedRaw = `${config?.contestUrl || ""}\n${config?.cookie || ""}`;
  const curlInfo =
    isCommandSnippetText(combinedRaw) || /curl/i.test(combinedRaw)
      ? extractCurlInfo(combinedRaw)
      : {};
  let cookie = sanitizeQojCookie(config?.cookie || curlInfo.cookie);
  if (!cookie) {
    throw new Error(
      "QOJ 直接交题需要登录 Cookie：请在「提交检测 → QOJ」中粘贴 __Host-UOJSESSID 或浏览器 Copy as cURL。",
    );
  }
  const userAgent = config?.userAgent || curlInfo.userAgent || DEFAULT_USER_AGENT;
  const effectiveConfig = {
    ...config,
    contestUrl: config?.contestUrl || curlInfo.url || "",
  };

  const target = await resolveQojProblemTarget({
    alias: problem,
    ranklistProblems,
    config: effectiveConfig,
    cookie,
    userAgent,
    transport,
  });
  cookie = target.cookie;

  // 1. 打开题目页，提取动态 CSRF _token、可选语言和当前登录账号/昵称
  const getRes = await sendHttpRequest(`${target.problemUrl}?locale=en`, {
    method: "GET",
    cookie,
    userAgent,
    referer: target.contestId
      ? `${QOJ_ORIGIN}/contest/${target.contestId}`
      : `${QOJ_ORIGIN}/`,
    transport,
  });
  cookie = mergeCookies(cookie, getRes.setCookies);
  checkQojProblemPageAccess(getRes, getRes.body, target);

  let serverBeforePostMs = parseQojServerTime(getRes.body);
  const viewerIdentity = extractViewerIdentity(getRes.body);
  const viewer = viewerIdentity.username;
  const configuredUsers = String(config?.username || "")
    .split(/[,;，；\r\n]+/)
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && s.toLowerCase() !== "qingyu");
  const handle = viewer || configuredUsers[0] || "";
  const allowedHandles = [];
  for (const h of [...viewerIdentity.handles, ...configuredUsers]) {
    if (h && !allowedHandles.some((x) => x.toLowerCase() === h.toLowerCase())) {
      allowedHandles.push(h);
    }
  }
  const queryHandle = isValidQojUsername(viewer)
    ? viewer
    : isValidQojUsername(handle)
      ? handle
      : allowedHandles.find((h) => isValidQojUsername(h)) || "";

  const safeMergeSublistCookies = (base, res) => {
    if (!res?.setCookies?.length) return base;
    if (res.status !== 200 || isQojLoggedOutHtml(res.body)) return base;
    return mergeCookies(base, res.setCookies);
  };

  const form = parseQojProblemForm(getRes.body);
  if (!form.hasAnswerForm) {
    if (form.hasZipOnlyForm) {
      throw new Error("当前 QOJ 题目仅支持压缩包/提交答案（zip）方式，暂不支持单文件源码直接提交。");
    }
    const submitTabErr = extractQojSubmitTabError(getRes.body);
    const pageErr = submitTabErr || extractQojPageError(getRes.body);
    throw new Error(
      pageErr
        ? `当前无法向该 QOJ 题目提交代码：${pageErr}`
        : "QOJ 题目页未开放代码提交表单（#form-answer），可能是比赛尚未报名/未开启虚拟参赛、已封榜禁交，或无提交权限。",
    );
  }
  if (!form.token) {
    const pageErr = extractQojPageError(getRes.body);
    throw new Error(
      pageErr
        ? `无法从 QOJ 题目页获取提交令牌（${pageErr}）。`
        : "无法从 QOJ 题目页获取提交令牌（_token），可能是该比赛尚未报名/开始虚拟参赛，或当前无提交权限。",
    );
  }

  const selectedLang = resolveQojLanguage(language, form.languages);
  if (!selectedLang) {
    throw new Error(
      `当前 QOJ 题目不支持语言 "${language}"（可选：${form.languages
        .map((l) => l.id)
        .join(", ")}）。`,
    );
  }

  // 2. 记录提交前的已有提交 ID 集合，以便在重定向到列表页时精确对比出新提交。
  // 注意：QOJ `/contest/<id>/submissions` 后端忽略 `?submitter=`，仅在未携带 `show_all_submissions` Cookie 时按 `Auth::id()` 过滤本人提交。
  const submissionsListUrl = target.contestId
    ? `${QOJ_ORIGIN}/contest/${target.contestId}/submissions?${
        queryHandle ? `submitter=${encodeURIComponent(queryHandle)}&` : ""
      }locale=en`
    : `${QOJ_ORIGIN}/submissions?problem_id=${encodeURIComponent(target.problemId)}&${
        queryHandle ? `submitter=${encodeURIComponent(queryHandle)}&` : ""
      }locale=en`;
  const problemGlobalListUrl = `${QOJ_ORIGIN}/submissions?problem_id=${encodeURIComponent(
    target.problemId,
  )}&${queryHandle ? `submitter=${encodeURIComponent(queryHandle)}&` : ""}locale=en`;

  let previousIds = null;
  let minSubmissionId = 0;
  const recordBaselineIds = (body) => {
    const extracted = extractQojSubmissionIds(body);
    if (!previousIds) previousIds = new Set();
    for (const id of extracted) {
      previousIds.add(id);
      const num = Number(id);
      if (Number.isFinite(num) && num > minSubmissionId) {
        minSubmissionId = num;
      }
    }
    const srvMs = parseQojServerTime(body);
    if (srvMs && (!serverBeforePostMs || srvMs > serverBeforePostMs)) {
      serverBeforePostMs = srvMs;
    }
  };

  try {
    const baseCookie = target.contestId
      ? omitCookies(cookie, SHOW_ALL_SUBMISSIONS_COOKIES)
      : cookie;
    const baseRes = await sendHttpRequest(submissionsListUrl, {
      method: "GET",
      cookie: baseCookie,
      userAgent,
      referer: `${target.problemUrl}?locale=en`,
      transport,
    });
    cookie = safeMergeSublistCookies(cookie, baseRes);
    if (baseRes.status === 200) {
      recordBaselineIds(baseRes.body);
    }
    // 真实网络环境下（哪怕比赛提交页已有历史提交），同步记录该题在全局 `/submissions` 的基线单号，防止赛后 upsolve 跳全局列表时撞上旧题库提交
    if (!transport && target.contestId) {
      const globalBaseRes = await sendHttpRequest(problemGlobalListUrl, {
        method: "GET",
        cookie,
        userAgent,
        referer: `${target.problemUrl}?locale=en`,
      });
      cookie = safeMergeSublistCookies(cookie, globalBaseRes);
      if (globalBaseRes.status === 200) {
        recordBaselineIds(globalBaseRes.body);
      }
    }
  } catch {
    // 基线列表获取失败不阻塞提交流程
  }

  // 3. 发送 multipart/form-data 提交请求（兼容普通 editor 模式与 QOJ 4.5+ `hide_textbox_submit` 强制文件上传模式）
  const prefix = form.fieldPrefix || "answer_answer";
  const useFileUpload = Boolean(form.hideTextboxSubmit);
  const multipartFields = [
    { name: "_token", value: form.token },
    { name: `${prefix}_language`, value: selectedLang.id },
    { name: `${prefix}_upload_type`, value: useFileUpload ? "file" : "editor" },
    { name: `${prefix}_editor`, value: useFileUpload ? "" : sourceCode },
    useFileUpload
      ? {
          name: `${prefix}_file`,
          value: Buffer.from(sourceCode, "utf8"),
          filename: inferUploadFileName(fileName, selectedLang.id),
          contentType: "application/octet-stream",
        }
      : {
          name: `${prefix}_file`,
          value: Buffer.alloc(0),
          filename: "",
          contentType: "application/octet-stream",
        },
    { name: form.submitName || "submit-answer", value: form.submitValue || "answer" },
  ];
  const multipart = buildMultipartBody(multipartFields);
  const postUrl = resolveFormPostUrl(form.action, target.problemUrl);

  let postRes = null;
  let postAmbiguousError = null;
  try {
    postRes = await sendHttpRequest(postUrl, {
      method: "POST",
      followRedirects: false,
      cookie,
      userAgent,
      referer: `${target.problemUrl}?locale=en`,
      origin: QOJ_ORIGIN,
      contentType: multipart.contentType,
      bodyBuffer: multipart.body,
      transport,
    });
    cookie = mergeCookies(cookie, postRes.setCookies);
  } catch (error) {
    if (error?.setCookies) {
      cookie = mergeCookies(cookie, error.setCookies);
    }
    if (error?.postAmbiguous) {
      postAmbiguousError = error;
    } else {
      throw error;
    }
  }

  if (postRes && isCloudflareChallengePage(postRes.body)) {
    throw new Error("QOJ 提交请求被 Cloudflare 拦截，请更新浏览器的 cURL / cf_clearance 后重试。");
  }

  let sid = postRes ? extractQojSubmissionIdFromResponse(postRes, QOJ_ORIGIN) : null;

  let resolvedLocation = "";
  let locPathname = "";
  if (postRes?.location) {
    try {
      const parsedLoc = new URL(postRes.location, postUrl);
      resolvedLocation = parsedLoc.toString();
      locPathname = parsedLoc.pathname;
    } catch {
      resolvedLocation = String(postRes.location);
    }
  }

  const isRedirectStatus = Boolean(
    postRes && [301, 302, 303, 307, 308].includes(postRes.status),
  );

  if (!sid && isRedirectStatus) {
    const locCheckTarget = resolvedLocation || postRes.location || "";
    if (/\/login(?:[?#/\s]|$)/i.test(locCheckTarget)) {
      throw new Error("QOJ 登录态已过期，提交被重定向到登录页，请更新 Cookie。");
    }
    if (/\/confirm-participation\b/i.test(locCheckTarget)) {
      throw new Error(
        "QOJ 需要先确认参赛（Confirm Participation）：请先在浏览器打开该场 QOJ 比赛题目页并点击确认参赛后重试。",
      );
    }
    if (/\/register(?:[?#/\s]|$)/i.test(locCheckTarget)) {
      throw new Error(
        "该 QOJ 比赛需要先报名（Register）：请先在浏览器打开比赛页面完成报名或开启虚拟参赛后重试。",
      );
    }
  }

  // 4. 若 QOJ 重定向到提交列表页（QOJ 正常交题成功恒为 302 -> /contest/<cid>/submissions 或 /submissions），
  //    或者 POST 传输层在发送后发生断连超时（postAmbiguousError），拉取候选列表页确认新生成的提交编号。
  if (!sid && (isRedirectStatus || postAmbiguousError)) {
    const candidateEntries = [];
    const pushCandidate = (url, useSelfCookie = false) => {
      if (!url || candidateEntries.some((item) => item.url === url)) return;
      candidateEntries.push({ url, useSelfCookie });
    };

    const redirectedToGlobalList = /^\/submissions\/?$/i.test(locPathname);
    const submitterGlobalUrl = `${QOJ_ORIGIN}/submissions?${
      queryHandle ? `submitter=${encodeURIComponent(queryHandle)}&` : ""
    }locale=en`;
    const unfilteredProblemGlobalUrl = `${QOJ_ORIGIN}/submissions?problem_id=${encodeURIComponent(
      target.problemId,
    )}&locale=en`;

    if (target.contestId && redirectedToGlobalList) {
      // QOJ 明确重定向到了全局 `/submissions`（赛后未开虚拟赛直接 upsolve 的标准行为）
      pushCandidate(problemGlobalListUrl, false);
      pushCandidate(submitterGlobalUrl, false);
      pushCandidate(submissionsListUrl, true);
      if (queryHandle) {
        pushCandidate(`${QOJ_ORIGIN}/contest/${target.contestId}/submissions?locale=en`, true);
        pushCandidate(unfilteredProblemGlobalUrl, false);
      }
    } else {
      pushCandidate(submissionsListUrl, Boolean(target.contestId));
      if (target.contestId) {
        pushCandidate(problemGlobalListUrl, false);
        pushCandidate(submitterGlobalUrl, false);
        if (queryHandle) {
          pushCandidate(`${QOJ_ORIGIN}/contest/${target.contestId}/submissions?locale=en`, true);
          pushCandidate(unfilteredProblemGlobalUrl, false);
        }
      } else if (queryHandle) {
        pushCandidate(submitterGlobalUrl, false);
        pushCandidate(unfilteredProblemGlobalUrl, false);
      }
    }

    const baseSet = new Set(previousIds || []);
    if (!transport) {
      for (const prevRealId of recentRealSubmittedIds) {
        baseSet.add(prevRealId);
      }
    }
    // `serverBeforePostMs` 来自同一台 QOJ 服务器在 POST 前一拍输出的 `Server Time`，预留 2s 容忍秒级向下取整即可，避免误纳 3~15 秒前的旧提交
    const minSubmissionAfterMs = serverBeforePostMs ? serverBeforePostMs - 2_000 : 0;
    const listDiagnostics = [];

    const queryListForSid = async ({ url: listUrl, useSelfCookie }) => {
      try {
        const reqCookie = useSelfCookie
          ? omitCookies(cookie, SHOW_ALL_SUBMISSIONS_COOKIES)
          : cookie;
        const listRes = await sendHttpRequest(listUrl, {
          method: "GET",
          cookie: reqCookie,
          userAgent,
          referer: `${target.problemUrl}?locale=en`,
          transport,
        });
        cookie = safeMergeSublistCookies(cookie, listRes);
        if (listRes.status === 200) {
          const found = findNewQojSubmissionId(listRes.body, baseSet, {
            problemId: target.problemId,
            handle: allowedHandles,
            minSubmissionId,
            minSubmissionAfterMs,
            selfScoped: useSelfCookie && isSelfScopedContestSubmissionsHtml(listRes.body),
          });
          listDiagnostics.push({
            url: listUrl,
            status: listRes.status,
            ids: extractQojSubmissionIds(listRes.body).size,
            found: found || null,
          });
          return found;
        }
        listDiagnostics.push({ url: listUrl, status: listRes.status, ids: 0, found: null });
      } catch (err) {
        listDiagnostics.push({
          url: listUrl,
          status: 0,
          error: err?.message || String(err),
        });
      }
      return null;
    };

    for (const entry of candidateEntries) {
      sid = await queryListForSid(entry);
      if (sid) break;
    }

    const delays = Array.isArray(retryDelaysMs)
      ? retryDelaysMs
      : typeof transport === "function"
        ? [15, 30]
        : [300, 700, 1300];

    for (const delayMs of delays) {
      if (sid) break;
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      for (const entry of candidateEntries) {
        sid = await queryListForSid(entry);
        if (sid) break;
      }
    }

    // 若重定向到了非提交列表页（例如比赛首页、原题目页或提示页），拉取一次重定向目标页提取具体拒绝原因
    if (
      !sid &&
      isRedirectStatus &&
      resolvedLocation &&
      !/\/submissions\/?(?:[?#]|$)/i.test(resolvedLocation)
    ) {
      try {
        const locUrlObj = new URL(resolvedLocation);
        if (locUrlObj.hostname === "qoj.ac") {
          locUrlObj.protocol = "https:";
          const normalizedLocUrl = locUrlObj.toString();
          const locRes = await sendHttpRequest(normalizedLocUrl, {
            method: "GET",
            cookie,
            userAgent,
            referer: `${target.problemUrl}?locale=en`,
            transport,
          });
          cookie = safeMergeSublistCookies(cookie, locRes);
          checkQojProblemPageAccess(locRes, locRes.body, target);
          const locErr =
            extractQojSubmitTabError(locRes.body) || extractQojPageError(locRes.body);
          if (locErr) {
            throw new Error(`QOJ 拒绝了本次提交：${locErr}`);
          }
          if (
            new RegExp(`/problem/${target.problemId}(?:[?#/]|$)`, "i").test(locUrlObj.pathname) ||
            locUrlObj.pathname === "/"
          ) {
            throw new Error(
              `QOJ 未创建新提交并跳转回了原页面（Location: ${postRes.location}），可能是提交令牌（_token）失效、交题过快触发冷却，或该比赛需先开启虚拟参赛。`,
            );
          }
        }
      } catch (locCheckErr) {
        if (locCheckErr instanceof Error && /QOJ/.test(locCheckErr.message)) {
          throw locCheckErr;
        }
      }
    }

    if (!sid && !transport) {
      console.warn(
        "[qoj-submit] 未能从列表确认新提交号:",
        JSON.stringify({
          contestId: target.contestId,
          problemId: target.problemId,
          viewer,
          queryHandle,
          postStatus: postRes?.status ?? "ERR",
          postLocation: postRes?.location ?? "",
          postVia: postRes?.via ?? "",
          postError: postAmbiguousError?.message ?? "",
          baseCount: baseSet.size,
          minSubmissionId,
          checks: listDiagnostics.slice(-8),
        }),
      );
    }
  }

  if (!sid) {
    if (postAmbiguousError) {
      throw new Error(
        `QOJ 提交请求在网络传输中断开（${postAmbiguousError.message}），且暂未在提交列表中检测到新记录。请先查看 QOJ 提交列表确认后再决定是否重交。`,
      );
    }
    const pageErr = extractQojPageError(postRes?.body || "");
    if (pageErr) {
      throw new Error(`QOJ 拒绝了本次提交：${pageErr}`);
    }
    const locHint =
      postRes?.location && !/\/submissions\/?(?:[?#]|$)/i.test(locPathname || postRes.location)
        ? `，Location: ${postRes.location}`
        : "";
    throw new Error(
      `QOJ 未返回新提交编号（HTTP ${postRes?.status ?? 0}${locHint}）。请先到 QOJ 提交列表确认是否已提交成功，避免重复交题。`,
    );
  }

  if (!transport) {
    recentRealSubmittedIds.add(String(sid));
  }

  return {
    ok: true,
    source: "qoj",
    submissionId: String(sid),
    submissionUrl: `${QOJ_ORIGIN}/submission/${sid}`,
    problem: String(problem).toUpperCase(),
    remoteProblem: String(target.problemId),
    language: selectedLang.id,
    languageLabel: selectedLang.label,
    viewerHandle: handle,
    contestId: target.contestId,
  };
}
