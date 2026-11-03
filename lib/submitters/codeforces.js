import {
  DEFAULT_USER_AGENT,
  MISSING_COOKIE_IN_CURL_MESSAGE,
  extractCurlInfo,
  isCloudflareChallengePage,
} from "../detectors/http.js";
import { cleanCookie, normalizeCfStatusUrl } from "../detectors/cf-html.js";
import { parseProblemMap } from "../detectors/util.js";
import {
  buildMultipartBody,
  mergeCookies,
  sendHttpRequest,
} from "./http-form.js";

const CF_ORIGIN = "https://codeforces.com";

export const DEFAULT_CF_COMPILERS = [
  { id: "89", label: "GNU G++20 13.2 (64 bit, winlibs)" },
  { id: "73", label: "GNU G++20 11.2.0 (64 bit, winlibs)" },
  { id: "91", label: "GNU G++23 14.2 (64 bit, msys2)" },
  { id: "54", label: "GNU G++17 7.3.0" },
  { id: "43", label: "GNU GCC C11 5.1.0" },
  { id: "70", label: "PyPy 3.10 (7.3.15, 64bit)" },
  { id: "31", label: "Python 3.8.10" },
  { id: "87", label: "Java 21 64bit" },
  { id: "60", label: "Java 11.0.6" },
  { id: "75", label: "Rust 1.75.0 (2021)" },
  { id: "88", label: "Kotlin 1.9.21" },
  { id: "32", label: "Go 1.19.5" },
];

const CF_COMPILER_PREFERENCES = {
  cpp: ["GNU G++20", "GNU G++23", "GNU G++17", "Clang++20", "GNU G++14", "MS C++", "GNU G++"],
  cc: ["GNU G++20", "GNU G++23", "GNU G++17", "GNU G++"],
  cxx: ["GNU G++20", "GNU G++23", "GNU G++17", "GNU G++"],
  "c++": ["GNU G++20", "GNU G++23", "GNU G++17", "GNU G++"],
  "c++20": ["GNU G++20", "Clang++20", "GNU G++23", "GNU G++17"],
  "c++23": ["GNU G++23", "GNU G++20", "GNU G++17"],
  "c++17": ["GNU G++17", "GNU G++20", "GNU G++14"],
  c: ["GNU GCC C11", "GNU GCC"],
  py: ["PyPy 3-64", "PyPy 3", "Python 3"],
  pypy: ["PyPy 3-64", "PyPy 3", "Python 3"],
  pypy3: ["PyPy 3-64", "PyPy 3", "Python 3"],
  python: ["Python 3", "PyPy 3"],
  python3: ["Python 3", "PyPy 3"],
  java: ["Java 21", "Java 17", "Java 11", "Java 8", "Java"],
  rs: ["Rust 1", "Rust 2021", "Rust"],
  rust: ["Rust 1", "Rust 2021", "Rust"],
  kt: ["Kotlin 1.9", "Kotlin 2", "Kotlin 1.7", "Kotlin"],
  kotlin: ["Kotlin 1.9", "Kotlin 2", "Kotlin"],
  go: ["Go "],
};

const EXT_FOR_LANG = {
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  "c++": "cpp",
  "c++20": "cpp",
  "c++23": "cpp",
  "c++17": "cpp",
  c: "c",
  py: "py",
  pypy: "py",
  pypy3: "py",
  python: "py",
  python3: "py",
  java: "java",
  rs: "rs",
  rust: "rs",
  kt: "kt",
  kotlin: "kt",
  go: "go",
};

function decodeHtml(value) {
  return String(value || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .trim();
}

function stripTags(html) {
  return decodeHtml(
    String(html || "")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function getTagAttr(tagHtml, attrName) {
  const re = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    "i",
  );
  const m = String(tagHtml).match(re);
  return m ? decodeHtml(m[1] ?? m[2] ?? m[3] ?? "") : "";
}

/**
 * 归一化 Codeforces 比赛根地址（支持 /group/<code>/contest/<id>、/gym/<id>、/contest/<id> 及纯比赛号）。
 */
export function normalizeCfContestBaseUrl(rawUrl, config = {}) {
  let raw = String(rawUrl || "").trim();
  if (!raw && config.contestId && !config.groupCode) {
    const cid = String(config.contestId).trim();
    if (/^\d+$/.test(cid)) {
      raw = `${CF_ORIGIN}/${cid.length >= 6 ? "gym" : "contest"}/${cid}`;
    }
  }
  const statusUrl = normalizeCfStatusUrl(raw, config);
  return statusUrl.replace(/\/status\/?$/i, "");
}

/**
 * 从 Codeforces 页眉提取当前登录的 Handle。
 */
export function extractCfViewerHandle(html) {
  const text = String(html || "");
  const headerMatch =
    text.match(/<div\b[^>]*id=["']header["'][^>]*>([\s\S]*?)<div\b[^>]*id=["']pageContent["']/i) ||
    text.match(/<div\b[^>]*class=["'][^"']*lang-chooser[^"']*["'][^>]*>([\s\S]{0,6000})/i);
  const scope = headerMatch ? headerMatch[1] : text.slice(0, 20_000);
  const re = /href\s*=\s*["']\/profile\/([^"'?#\s<>/]+)["']/gi;
  const handles = [];
  let m;
  while ((m = re.exec(scope))) {
    try {
      handles.push(decodeURIComponent(decodeHtml(m[1])));
    } catch {
      handles.push(decodeHtml(m[1]));
    }
  }
  return handles[0] || "";
}

function parseSelectOptions(formHtml, selectName) {
  const re = new RegExp(
    `<select\\b[^>]*\\bname\\s*=\\s*["']${selectName}["'][^>]*>([\\s\\S]*?)<\\/select>`,
    "i",
  );
  const m = String(formHtml).match(re);
  if (!m) return [];
  const options = [];
  const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
  let optMatch;
  while ((optMatch = optRe.exec(m[1]))) {
    const val = getTagAttr(`<option ${optMatch[1]}>`, "value");
    const label = stripTags(optMatch[2]);
    if (!val && !label) continue;
    options.push({ id: val, label: label || val });
  }
  return options;
}

/**
 * 解析 Codeforces `<form class="submit-form">`，提取 csrf_token、隐藏字段、可选题号与编译器列表。
 */
export function parseCfSubmitForm(html, baseUrl) {
  const text = String(html || "");
  const formMatch =
    text.match(
      /<form\b([^>]*\bclass\s*=\s*["'][^"']*\bsubmit-form\b[^"']*["'][^>]*)>([\s\S]*?)<\/form>/i,
    ) ||
    text.match(/<form\b([^>]*)>([\s\S]*?programTypeId[\s\S]*?)<\/form>/i);

  const metaCsrf =
    text.match(/<meta\b[^>]*name=["']X-Csrf-Token["'][^>]*content=["']([^"']+)["']/i)?.[1] ||
    text.match(/data-csrf=["']([^"']+)["']/i)?.[1] ||
    "";

  if (!formMatch) {
    return {
      found: false,
      csrfToken: decodeHtml(metaCsrf),
      postUrl: `${baseUrl}/submit`,
      inputs: {},
      problems: [],
      compilers: [],
    };
  }

  const formTag = `<form ${formMatch[1]}>`;
  const formBody = formMatch[2];
  const rawAction = getTagAttr(formTag, "action");
  const inputs = {};
  const inputRe = /<input\b[^>]*>/gi;
  let m;
  while ((m = inputRe.exec(formBody))) {
    const tag = m[0];
    const name = getTagAttr(tag, "name");
    if (!name) continue;
    const type = (getTagAttr(tag, "type") || "text").toLowerCase();
    if (["file", "submit", "button", "reset", "image"].includes(type)) continue;
    if ((type === "checkbox" || type === "radio") && !/\bchecked\b/i.test(tag)) continue;
    inputs[name] = getTagAttr(tag, "value");
  }

  const actionCsrf = rawAction.match(/[?&]csrf_token=([^&#]+)/i)?.[1] || "";
  const csrfToken = inputs.csrf_token || decodeHtml(actionCsrf) || decodeHtml(metaCsrf);

  let postUrl = `${baseUrl}/submit`;
  if (rawAction) {
    try {
      postUrl = new URL(rawAction, `${baseUrl}/submit`).toString();
    } catch {
      postUrl = `${baseUrl}/submit`;
    }
  }
  if (csrfToken && !/[?&]csrf_token=/i.test(postUrl)) {
    const sep = postUrl.includes("?") ? "&" : "?";
    postUrl = `${postUrl}${sep}csrf_token=${encodeURIComponent(csrfToken)}`;
  }

  const problems = parseSelectOptions(formBody, "submittedProblemIndex").filter(
    (opt) => opt.id !== "",
  );
  const compilers = parseSelectOptions(formBody, "programTypeId").filter(
    (opt) => opt.id !== "",
  );

  return {
    found: true,
    csrfToken,
    postUrl,
    inputs,
    problems,
    compilers,
  };
}

export function resolveCfCompiler(requested, available = DEFAULT_CF_COMPILERS) {
  const list = Array.isArray(available) && available.length > 0 ? available : DEFAULT_CF_COMPILERS;
  const raw = String(requested || "cpp")
    .trim()
    .replace(/^\./, "");
  const lower = raw.toLowerCase();

  const exact = list.find(
    (opt) => opt.id.toLowerCase() === lower || opt.label.toLowerCase() === lower,
  );
  if (exact) return exact;

  const prefs = CF_COMPILER_PREFERENCES[lower] || (raw ? [raw] : CF_COMPILER_PREFERENCES.cpp);
  for (const pref of prefs) {
    const pLower = pref.toLowerCase();
    const hit =
      list.find((opt) => opt.label.toLowerCase().startsWith(pLower)) ||
      list.find((opt) => opt.label.toLowerCase().includes(pLower));
    if (hit) return hit;
  }
  return null;
}

export function extractCfFormErrors(html) {
  const text = String(html || "");
  const errors = [];
  const re = /<span\b[^>]*\bclass\s*=\s*["'][^"']*\berror\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi;
  let m;
  while ((m = re.exec(text))) {
    const msg = stripTags(m[1]);
    if (msg && !errors.includes(msg)) errors.push(msg);
  }
  return errors;
}

function formatCfErrorMessage(errors) {
  const joined = errors.join("；");
  if (/exactly the same code before/i.test(joined)) {
    return `Codeforces 拒绝提交：你之前已经提交过完全相同的代码（${joined}）。可在代码末尾加一行注释后再交。`;
  }
  if (/choose problem/i.test(joined)) {
    return `Codeforces 拒绝提交：题号无效或未选择题目（${joined}）。`;
  }
  return `Codeforces 拒绝提交：${joined}`;
}

export function extractCfSubmissionIds(html) {
  const ids = new Set();
  const re = /\bdata-submission-id\s*=\s*["'](\d+)["']/gi;
  let m;
  while ((m = re.exec(String(html || "")))) {
    ids.add(m[1]);
  }
  return ids;
}

export function findNewCfSubmissionId(html, previousIds, { problemAlias = "", handle = "" } = {}) {
  const prev = previousIds instanceof Set ? previousIds : new Set(previousIds || []);
  const rowRe = /<tr\b[^>]*\bdata-submission-id\s*=\s*["'](\d+)["'][^>]*>([\s\S]*?)<\/tr>/gi;
  const exact = [];
  const anyNew = [];
  const wantedProb = String(problemAlias || "").trim().toUpperCase();
  const wantedHandle = String(handle || "").trim().toLowerCase();

  let m;
  while ((m = rowRe.exec(String(html || "")))) {
    const sid = m[1];
    if (prev.has(sid)) continue;
    const body = m[2];
    anyNew.push(sid);

    const probOk =
      !wantedProb ||
      new RegExp(`/problem/${wantedProb}(?:["'?#/\\s]|$)`, "i").test(body);
    const userOk =
      !wantedHandle ||
      !/\/profile\//i.test(body) ||
      new RegExp(`/profile/${wantedHandle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:["'?#/\\s]|$)`, "i").test(body);
    if (probOk && userOk) exact.push(sid);
  }

  const pool = exact.length > 0 ? exact : anyNew;
  if (pool.length === 0) return null;
  pool.sort((a, b) => Number(b) - Number(a));
  return pool[0];
}

function checkCfSubmitPageGuard(res, html) {
  if (
    (res.finalUrl && /\/enter(?:[?#]|$)/i.test(res.finalUrl)) ||
    /\/enter(?:[?#]|$)/i.test(res.location || "") ||
    (/id=["']enterForm["']|name=["']handleOrEmail["']/i.test(html) && !/submit-form/i.test(html))
  ) {
    throw new Error(
      "Codeforces 未登录或 Cookie 已过期（页面跳转到 /enter 登录页）：请在「提交检测 → Codeforces」中粘贴有效 Cookie，或在 F12 → Network 右键带齿轮图标「⚙️」的请求复制 cURL（切勿选「(自 service worker)」行）。",
    );
  }
  if (isCloudflareChallengePage(html)) {
    throw new Error(
      "Codeforces 返回了 Cloudflare 人机验证页：请在已登录浏览器按 F12 → Network 右键带齿轮图标「⚙️」的请求复制 Copy as cURL 粘贴到 CF Cookie 框后重试。",
    );
  }
  if (/group\s+is\s+private|only\s+available\s+to\s+group\s+members|access\s+denied/i.test(html)) {
    throw new Error("当前 CF 账号无权访问该私有 Group 比赛，请确认账号已加入该 Group。");
  }
  if (res.status >= 400) {
    throw new Error(`Codeforces 请求失败：HTTP ${res.status}`);
  }
}

function resolveRemoteCfProblemAlias(localAlias, configProblemMap, availableProblems = []) {
  const upper = String(localAlias || "").trim().toUpperCase();
  const parsedMap = parseProblemMap(configProblemMap);
  // problemMap 在检测器中通常是 `CF题号=榜单题号`（如 `A1=A`）；交题时优先反向查找，也兼容正向。
  for (const [k, v] of parsedMap.entries()) {
    if (v === upper) return k;
  }
  if (parsedMap.has(upper)) return parsedMap.get(upper);
  if (availableProblems.length > 0) {
    const exact = availableProblems.find((p) => p.id.toUpperCase() === upper);
    if (exact) return exact.id;
  }
  return upper;
}

/**
 * 拉取当前 Codeforces 比赛 `/submit` 页支持的编译器列表。
 */
export async function fetchCfSubmitCompilers({ config, transport }) {
  const cookieInfo = extractCurlInfo(config?.cookie || "");
  if (cookieInfo.isCommandSnippet && !cookieInfo.cookie) {
    throw new Error(MISSING_COOKIE_IN_CURL_MESSAGE);
  }
  const curlInfo = extractCurlInfo(`${config?.contestUrl || ""}\n${config?.cookie || ""}`);
  const baseUrl = normalizeCfContestBaseUrl(config?.contestUrl || curlInfo.url, config);
  const cookie = cleanCookie(config?.cookie || curlInfo.cookie);
  if (!cookie) {
    throw new Error("Codeforces 直接交题需要先配置登录 Cookie（或粘贴 Copy as cURL）。");
  }
  const userAgent = curlInfo.userAgent || config?.userAgent || DEFAULT_USER_AGENT;
  const res = await sendHttpRequest(`${baseUrl}/submit`, {
    method: "GET",
    cookie,
    userAgent,
    referer: `${baseUrl}`,
    transport,
  });
  checkCfSubmitPageGuard(res, res.body);
  const form = parseCfSubmitForm(res.body, baseUrl);
  if (!form.found) {
    throw new Error(
      "Codeforces 提交页面未返回交题表单（可能尚未报名比赛 / 未开启 Virtual Participation，或比赛暂不允许交题）。",
    );
  }
  return {
    languages: form.compilers.length > 0 ? form.compilers : DEFAULT_CF_COMPILERS,
    problems: form.problems,
    viewerHandle: extractCfViewerHandle(res.body),
    baseUrl,
  };
}

/**
 * 直接向 Codeforces（Contest / Gym / 私有 Group）提交代码，并返回确认后的新提交号 sid。
 */
export async function submitToCodeforces({
  config,
  problem,
  language,
  code,
  fileName = "",
  transport,
}) {
  const sourceCode = String(code ?? "");
  if (!sourceCode.trim()) throw new Error("提交代码不能为空。");

  const cookieInfo = extractCurlInfo(config?.cookie || "");
  if (cookieInfo.isCommandSnippet && !cookieInfo.cookie) {
    throw new Error(MISSING_COOKIE_IN_CURL_MESSAGE);
  }
  const curlInfo = extractCurlInfo(`${config?.contestUrl || ""}\n${config?.cookie || ""}`);
  const baseUrl = normalizeCfContestBaseUrl(config?.contestUrl || curlInfo.url, config);
  let cookie = cleanCookie(config?.cookie || curlInfo.cookie);
  if (!cookie) {
    throw new Error(
      "Codeforces 直接交题需要登录 Cookie：请在「提交检测 → Codeforces」中粘贴已登录浏览器的 Cookie 或 Copy as cURL。",
    );
  }
  const userAgent = curlInfo.userAgent || config?.userAgent || DEFAULT_USER_AGENT;

  // 1. 拉取 /submit 页，获取 csrf_token、表单隐藏字段、可选题号与编译器列表
  const submitPageUrl = `${baseUrl}/submit`;
  const getRes = await sendHttpRequest(submitPageUrl, {
    method: "GET",
    cookie,
    userAgent,
    referer: baseUrl,
    transport,
  });
  cookie = mergeCookies(cookie, getRes.setCookies);
  checkCfSubmitPageGuard(getRes, getRes.body);

  const viewerHandle = extractCfViewerHandle(getRes.body);
  const form = parseCfSubmitForm(getRes.body, baseUrl);
  if (!form.found || !form.csrfToken) {
    throw new Error(
      "未能从 Codeforces 提交页解析出 submit-form 或 csrf_token。请确认账号已报名/进入该比赛（Gym/Group 可能需要先点击 Register 或 Virtual participation）。",
    );
  }

  const remoteProblem = resolveRemoteCfProblemAlias(
    problem,
    config?.problemMap,
    form.problems,
  );
  if (
    form.problems.length > 0 &&
    !form.problems.some((opt) => opt.id.toUpperCase() === remoteProblem.toUpperCase())
  ) {
    throw new Error(
      `Codeforces 比赛提交页中没有题号 "${remoteProblem}"（可选题号：${form.problems
        .map((p) => p.id)
        .join(", ")}）。`,
    );
  }

  const compiler = resolveCfCompiler(language, form.compilers);
  if (!compiler) {
    throw new Error(
      `当前 Codeforces 比赛没有匹配 "${language}" 的编译器。请在交题面板刷新编译器列表后手动选择。`,
    );
  }

  // 2. 记录提交前 /my 页面的已有提交号，用于提交后精确识别新生成的提交 ID
  const myUrl = `${baseUrl}/my`;
  let previousIds = new Set();
  try {
    const myBefore = await sendHttpRequest(myUrl, {
      method: "GET",
      cookie,
      userAgent,
      referer: submitPageUrl,
      transport,
    });
    cookie = mergeCookies(cookie, myBefore.setCookies);
    if (myBefore.status === 200) {
      previousIds = extractCfSubmissionIds(myBefore.body);
    }
  } catch {
    // 忽略预拉取异常
  }

  // 3. 构造 multipart/form-data（与浏览器及 cf_submit 一致，通过 sourceFile 上传源码文件）
  const langKey = String(language || "cpp").trim().toLowerCase().replace(/^\./, "");
  const ext = EXT_FOR_LANG[langKey] || "cpp";
  const uploadName =
    String(fileName || "").trim() || `${remoteProblem}.${ext}`;

  const fields = [];
  const reserved = new Set([
    "csrf_token",
    "action",
    "submittedProblemIndex",
    "programTypeId",
    "source",
    "sourceFile",
    "tabSize",
  ]);
  fields.push({ name: "csrf_token", value: form.csrfToken });
  fields.push({ name: "ftaa", value: form.inputs.ftaa || "" });
  fields.push({ name: "bfaa", value: form.inputs.bfaa || "" });
  fields.push({ name: "action", value: "submitSolutionFormSubmitted" });
  fields.push({ name: "submittedProblemIndex", value: remoteProblem });
  fields.push({ name: "source", value: "" });
  fields.push({ name: "programTypeId", value: compiler.id });
  fields.push({ name: "tabSize", value: form.inputs.tabSize || "4" });
  for (const [k, v] of Object.entries(form.inputs)) {
    if (!reserved.has(k) && k !== "ftaa" && k !== "bfaa") {
      fields.push({ name: k, value: v });
    }
  }
  fields.push({
    name: "sourceFile",
    value: Buffer.from(sourceCode, "utf8"),
    filename: uploadName,
    contentType: "text/plain",
  });

  const multipart = buildMultipartBody(fields);
  const postRes = await sendHttpRequest(form.postUrl, {
    method: "POST",
    followRedirects: false,
    cookie,
    userAgent,
    referer: submitPageUrl,
    origin: CF_ORIGIN,
    contentType: multipart.contentType,
    bodyBuffer: multipart.body,
    transport,
  });
  cookie = mergeCookies(cookie, postRes.setCookies);

  if (isCloudflareChallengePage(postRes.body)) {
    throw new Error("Codeforces 提交请求被 Cloudflare 拦截，请更新浏览器的 cURL / Cookie 后重试。");
  }

  // HTTP 200 停留在 /submit 页通常表示表单校验失败（例如重复提交完全相同的代码）
  if (postRes.status === 200) {
    const errors = extractCfFormErrors(postRes.body);
    if (errors.length > 0) {
      throw new Error(formatCfErrorMessage(errors));
    }
    if (/submit-form/i.test(postRes.body)) {
      throw new Error(
        "Codeforces 未接受本次提交（页面停留在 /submit，常见原因是短时间内提交过快或比赛未开启交题权限）。",
      );
    }
  }

  if ([301, 302, 303, 307, 308].includes(postRes.status) && /\/enter\b/i.test(postRes.location || "")) {
    throw new Error("Codeforces 登录态已失效，提交被重定向到登录页，请更新 Cookie。");
  }

  // 4. 拉取 /my 确认新生成的 submissionId
  let sid = null;
  const checkUrl =
    postRes.location && /\/(my|status)\b/i.test(postRes.location)
      ? new URL(postRes.location, submitPageUrl).toString()
      : myUrl;

  const myAfter = await sendHttpRequest(checkUrl, {
    method: "GET",
    cookie,
    userAgent,
    referer: submitPageUrl,
    transport,
  });
  if (myAfter.status === 200) {
    sid = findNewCfSubmissionId(myAfter.body, previousIds, {
      problemAlias: remoteProblem,
      handle: viewerHandle,
    });
  }

  if (!sid && [301, 302, 303].includes(postRes.status) && /\/(my|status)\b/i.test(postRes.location || "")) {
    // CF 已明确 302 跳转到 /my 或 /status，说明服务端已接收提交；再尝试一次 /my 防止刚入队尚未刷出
    await new Promise((resolve) => setTimeout(resolve, 600));
    const retryAfter = await sendHttpRequest(myUrl, {
      method: "GET",
      cookie,
      userAgent,
      referer: submitPageUrl,
      transport,
    });
    if (retryAfter.status === 200) {
      sid = findNewCfSubmissionId(retryAfter.body, previousIds, {
        problemAlias: remoteProblem,
        handle: viewerHandle,
      });
    }
  }

  if (!sid) {
    throw new Error(
      `Codeforces 提交后未能从 ${myUrl} 确认新提交编号（HTTP ${postRes.status}）。请先查看 CF My Submissions 确认是否已入队，避免重复交题。`,
    );
  }

  return {
    ok: true,
    source: "cf",
    submissionId: String(sid),
    submissionUrl: `${baseUrl}/submission/${sid}`,
    problem: String(problem).toUpperCase(),
    remoteProblem,
    language: compiler.id,
    languageLabel: compiler.label,
    viewerHandle,
    baseUrl,
  };
}
