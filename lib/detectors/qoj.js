import {
  errorMessage,
  mapProblem,
  parseProblemMap,
  safeExternalKey,
} from "./util.js";
import {
  extractCurlInfo,
  fetchHtmlPage,
  isCloudflareChallengePage,
  isCommandSnippetText,
  DEFAULT_USER_AGENT,
} from "./http.js";

const QOJ_BASE = "https://qoj.ac/";
const QOJ_TIMEZONE_OFFSET_MINUTES = 8 * 60;

const VERDICT_PATTERNS = [
  [/(?:^|\s|\|)TL(?:\s|$|\|)/, "TLE"],
  [/(?:^|\s|\|)ML(?:\s|$|\|)/, "MLE"],
  [/(?:^|\s|\|)RE(?:\s|$|\|)/, "RTE"],
  [/(?:^|\s|\|)CE(?:\s|$|\|)/, "CE"],
  [/(?:^|\s|\|)OL(?:\s|$|\|)/, "OLE"],
  [/(?:^|\s|\|)PE(?:\s|$|\|)/, "PE"],
  [/(?:^|\s|\|)WA(?:\s|$|\|)/, "WA"],
  [/(?:^|\s|\|)AC(?:\s|$|\|)|✓/, "AC"],
  [/compilation\s*error|compile\s*error|编译错误|编译失败/i, "CE"],
  [/time\s*limit\s*exceeded|time\s*limit|超时|运行超时/i, "TLE"],
  [/memory\s*limit\s*exceeded|memory\s*limit|内存超限/i, "MLE"],
  [/wrong\s*answer|答案错误/i, "WA"],
  [/runtime\s*error|运行错误|运行时错误/i, "RTE"],
  [/output\s*limit\s*exceeded|输出超限/i, "OLE"],
  [/presentation\s*error|格式错误/i, "PE"],
  [/judgement\s*failed|judgment\s*failed|评测失败/i, "FAIL"],
  [/system\s*error|系统错误/i, "FAIL"],
  [/idleness\s*limit/i, "ILE"],
  [/hacked|被hack/i, "HACKED"],
  [/skipped|已跳过/i, "SKIPPED"],
  [/partially\s*correct|部分正确/i, "PARTIAL"],
  [/accepted|(?<!未)通过|正确/i, "AC"],
  [/judging|running|compiling|评测中|正在评测|正在编译/i, "PENDING"],
  [/waiting|queuing|queueing|等待|排队/i, "PENDING"],
];

const ACCEPTED = new Set(["AC", "FB"]);
const qojDetailVerdictCache = new Map();

function decodeHtmlEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(Number(dec));
      } catch {
        return "";
      }
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&hellip;/gi, "…")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–");
}

function stripTags(html) {
  return decodeHtmlEntities(
    String(html)
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/(td|th|div|span|a|li|p)>/gi, " ")
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function extractAttribute(html, names) {
  for (const name of names) {
    const re = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
    const match = String(html).match(re);
    if (match) return decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? "").trim();
  }
  return "";
}

function parseTimestampValue(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (/^\d{13}$/.test(raw)) return Number(raw);
  if (/^\d{10}$/.test(raw)) return Number(raw) * 1000;
  if (/^\d{4}-\d{1,2}-\d{1,2}[ T]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(raw)) {
    if (/Z$|[+-]\d{2}:?\d{2}$/.test(raw)) {
      const ms = Date.parse(raw.replace(" ", "T"));
      return Number.isFinite(ms) ? ms : null;
    }
    const m = raw.match(
      /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/,
    );
    if (!m) return null;
    return (
      Date.UTC(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6] || 0),
      ) -
      QOJ_TIMEZONE_OFFSET_MINUTES * 60_000
    );
  }
  // 避免把 "2025" 这样的题目标题误当成日期；至少要有时间分隔符。
  if (!/[:\/]/.test(raw)) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseQojTime(rowHtml, text) {
  // 同一行可能有很多 title（题目标题、用户签名等），逐个尝试，
  // 找到真正能解析成时间的那个属性。
  const attrRe =
    /(?:datetime|data-timestamp|data-time|data-created-at|title)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let match;
  while ((match = attrRe.exec(String(rowHtml)))) {
    const raw = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? "").trim();
    const fromAttr = parseTimestampValue(raw);
    if (fromAttr != null) return fromAttr;
  }

  const textMatch = text.match(
    /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\b/,
  );
  if (textMatch) {
    return (
      Date.UTC(
        Number(textMatch[1]),
        Number(textMatch[2]) - 1,
        Number(textMatch[3]),
        Number(textMatch[4]),
        Number(textMatch[5]),
        Number(textMatch[6] || 0),
      ) -
      QOJ_TIMEZONE_OFFSET_MINUTES * 60_000
    );
  }
  return null;
}

function detectVerdict(text) {
  for (const [re, verdict] of VERDICT_PATTERNS) {
    if (re.test(text)) return verdict;
  }
  return null;
}

function extractNumericScore(cells, rowCombined) {
  if (
    /\bid\s*=\s*["']status_details_/i.test(rowCombined) ||
    /update_judgement_status_details\s*\(/i.test(rowCombined)
  ) {
    return { pending: true, score: null };
  }
  for (let i = 1; i < cells.length; i += 1) {
    const c = cells[i];
    if (/uoj-score|uoj-status/i.test(c.html) && /^\d+(?:\.\d+)?$/.test(c.text.trim())) {
      return { pending: false, score: Number(c.text.trim()) };
    }
  }
  if (cells.length >= 5 && /^\d+(?:\.\d+)?$/.test(cells[3].text.trim())) {
    return { pending: false, score: Number(cells[3].text.trim()) };
  }
  return { pending: false, score: null };
}

/**
 * 解析 QOJ `/submission/<id>?locale=en` 详情页的评测子结果，
 * 用于在列表页仅显示数字 `0` 分时区分 `CE`（不罚时）与 `WA / TLE / MLE / RTE`（记 20 分钟罚时）。
 * 解析前剔除 `<pre>` / `<code>` 源码块，防止选手代码注释中的英文单词干扰识别。
 */
export function parseQojDetailVerdict(detailHtml) {
  const withoutCode = String(detailHtml || "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<pre\b[\s\S]*?<\/pre>/gi, " ")
    .replace(/<code\b[\s\S]*?<\/code>/gi, " ");

  const detailsHeadingRe =
    /<(?:div|h[1-6])\b[^>]*class=["'][^"']*(?:card-header|panel-heading)[^"']*["'][^>]*>\s*(?:Details|详细|评测详情)\s*<\/(?:div|h[1-6])>/gi;
  let lastDetailsIdx = -1;
  let m;
  while ((m = detailsHeadingRe.exec(withoutCode))) {
    lastDetailsIdx = m.index;
  }
  const scope = lastDetailsIdx >= 0 ? withoutCode.slice(lastDetailsIdx) : withoutCode;

  const nodeRe =
    /<(?:span|a|div|td|h[1-6])\b[^>]*class=["'][^"']*(?:uoj-status|col-sm-\d+|panel-title|card-header)[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|a|div|td|h[1-6])>|<td\b[^>]*>([\s\S]*?)<\/td>/gi;
  let sawPending = false;
  let nodeMatch;
  while ((nodeMatch = nodeRe.exec(scope))) {
    const snippet = stripTags(nodeMatch[1] ?? nodeMatch[2] ?? "");
    if (!snippet || /^test\s*#\d+/i.test(snippet)) continue;
    const v = detectVerdict(snippet);
    if (!v) continue;
    if (v === "PENDING") {
      sawPending = true;
    } else if (!ACCEPTED.has(v)) {
      return v;
    }
  }

  const fallback = detectVerdict(stripTags(scope));
  if (fallback && !ACCEPTED.has(fallback)) return fallback;
  if (sawPending) return "PENDING";
  return null;
}

function extractSubmissionId(rowHtml) {
  const match = rowHtml.match(/\/submission\/(\d+)/i);
  if (match) return match[1];
  const attr = extractAttribute(rowHtml, ["data-submission-id", "data-id"]);
  if (attr) return attr;
  const firstCell = rowHtml.match(/<td\b[^>]*>([\s\S]*?)<\/td>/i);
  if (firstCell) {
    const number = stripTags(firstCell[1]).match(/^#?\s*(\d+)\b/);
    if (number) return number[1];
  }
  return null;
}

export function isValidQojUsername(name) {
  return /^[a-zA-Z0-9_.-]+$/.test(String(name || "").trim());
}

/**
 * 解析 QOJ 页脚 `.uoj-footer` 输出的服务器当前时间（如 `<p>Server Time: 2026-10-31 14:23:42 (UTC+8)</p>`）。
 * 注意：正文中的 `<time class="uoj-time" title="Server Time: ...">` 可能是未来的比赛结束时间，必须仅从 `.uoj-footer` 内的 `<p>` 提取！
 */
export function parseQojServerTime(html) {
  const text = String(html || "");
  const footerIdx = text.search(/<div\b[^>]*\bclass\s*=\s*["'][^"']*\buoj-footer\b/i);
  const scope = footerIdx >= 0 ? text.slice(footerIdx) : text;
  const m = scope.match(
    /<p\b[^>]*>\s*(?:Server\s*Time|服务器时间)\s*[:：]\s*(20\d{2}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}:\d{2})\b[^<]*<\/p>/i,
  );
  if (!m) return null;
  return parseTimestampValue(m[1]);
}

/**
 * 提取提交行中的所有候选用户标识（兼容 `/user/profile/<username>`、`.uoj-username` 文本及 QOJ 4.5+ `data-nickname` / `data-username`）。
 */
export function extractRowHandles(rowHtml) {
  const handles = [];
  const pushUnique = (val) => {
    const clean = String(val || "").trim();
    if (!clean) return;
    if (!handles.some((item) => item.toLowerCase() === clean.toLowerCase())) {
      handles.push(clean);
    }
  };

  const profileRe = /\/user\/profile\/([^"'?#\s<>/]+)/gi;
  let match;
  while ((match = profileRe.exec(String(rowHtml || "")))) {
    const raw = decodeHtmlEntities(match[1]).trim();
    if (!raw) continue;
    try {
      pushUnique(decodeURIComponent(raw).trim());
    } catch {
      pushUnique(raw);
    }
  }

  const spanRe =
    /<(?:span|a)\b([^>]*\bclass\s*=\s*["'][^"']*\buoj-username\b[^"']*["'][^>]*)>([\s\S]*?)<\/(?:span|a)>/gi;
  while ((match = spanRe.exec(String(rowHtml || "")))) {
    const attrs = match[1] || "";
    const inner = stripTags(match[2]).trim();
    const dataUsername = extractAttribute(attrs, ["data-username"]);
    const dataNickname = extractAttribute(attrs, ["data-nickname"]);
    pushUnique(dataUsername);
    pushUnique(inner);
    pushUnique(dataNickname);
  }

  return handles;
}

function extractProfile(rowHtml) {
  return extractRowHandles(rowHtml)[0] || "";
}

/**
 * 提取顶部 `ul.nav-pills` 的完整内部 HTML，正确处理 QOJ 4.5+ 嵌套的 `<ul class="dropdown-menu">...</ul>`，
 * 避免非贪婪正则在内部 `</ul>` 处提前截断而漏掉其后的 `/logout` 链接。
 */
export function extractNavPillsHtml(html) {
  const text = String(html || "");
  const openMatch = text.match(
    /<ul\b[^>]*\bclass\s*=\s*["'][^"']*\bnav-pills\b[^"']*["'][^>]*>/i,
  );
  if (!openMatch || openMatch.index === undefined) return null;
  const contentStart = openMatch.index + openMatch[0].length;
  const tagRe = /<\/?ul\b[^>]*>/gi;
  tagRe.lastIndex = contentStart;
  let depth = 1;
  let m;
  while ((m = tagRe.exec(text))) {
    if (m[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) {
        return text.slice(contentStart, m.index);
      }
    } else {
      depth += 1;
    }
  }
  return text.slice(contentStart);
}

/**
 * 从页面导航区识别当前登录账号与昵称。
 * QOJ 的用户名在“提交者”列、题目作者栏（.uoj-content）和页脚（.uoj-footer 的 Qingyu）也会出现；
 * 因此严格截取正文/表格/表单/页脚之前的顶部导航区，优先从 ul.nav-pills 读取当前登录账号。
 */
export function extractViewerIdentity(html) {
  const text = String(html || "");
  const cutoffPatterns = [
    /<div\b[^>]*\bclass\s*=\s*["'][^"']*\buoj-content\b/i,
    /<div\b[^>]*\bclass\s*=\s*["'][^"']*\buoj-footer\b/i,
    /<footer\b/i,
    /<table\b/i,
    /<form\b[^>]*\bid\s*=\s*["']form-answer["']/i,
  ];
  let cutoff = Math.min(text.length, 30_000);
  for (const pattern of cutoffPatterns) {
    const idx = text.search(pattern);
    if (idx > 0 && idx < cutoff) {
      cutoff = idx;
    }
  }
  const head = text.slice(0, cutoff);

  const navPillsInner = extractNavPillsHtml(head);
  const scopes = navPillsInner !== null ? [navPillsInner, head] : [head];

  for (const scope of scopes) {
    const users = [];
    const nicknames = [];
    const re = /\/user\/profile\/([^"'?#\s<>/]+)/gi;
    let match;
    while ((match = re.exec(scope))) {
      const raw = decodeHtmlEntities(match[1]).trim();
      if (!raw) continue;
      let name = raw;
      try {
        name = decodeURIComponent(raw);
      } catch {
        // 保留原始值
      }
      users.push(name);
    }

    const spanRe =
      /<(?:span|a)\b([^>]*\bclass\s*=\s*["'][^"']*\buoj-username\b[^"']*["'][^>]*)>([\s\S]*?)<\/(?:span|a)>/gi;
    while ((match = spanRe.exec(scope))) {
      const attrs = match[1] || "";
      const inner = stripTags(match[2]).trim();
      const nick = extractAttribute(attrs, ["data-nickname"]);
      const dataUser = extractAttribute(attrs, ["data-username"]);
      if (users.length === 0) {
        if (dataUser) users.push(dataUser);
        else if (inner) users.push(inner);
      }
      if (nick) nicknames.push(nick);
      if (inner && !users.includes(inner) && !nicknames.includes(inner)) {
        nicknames.push(inner);
      }
    }

    if (users.length > 0) {
      // 导航栏里当前登录用户通常排在最后。
      const username = users[users.length - 1];
      const nickname = nicknames[nicknames.length - 1] || "";
      const handles = [];
      for (const h of [username, nickname, ...nicknames]) {
        const clean = String(h || "").trim();
        if (
          clean &&
          clean.toLowerCase() !== "qingyu" &&
          !handles.some((x) => x.toLowerCase() === clean.toLowerCase())
        ) {
          handles.push(clean);
        }
      }
      return { username, nickname, handles };
    }
    if (
      navPillsInner !== null &&
      scope === navPillsInner &&
      /\/login(?:[?#"'\s>]|$)/i.test(scope) &&
      !/\/logout\b/i.test(scope)
    ) {
      return { username: "", nickname: "", handles: [] };
    }
  }
  return { username: "", nickname: "", handles: [] };
}

export function extractViewerUsername(html) {
  return extractViewerIdentity(html).username;
}

function extractQojProblemId(rowHtml) {
  const match =
    rowHtml.match(/\/problem\/(\d+)/i) ||
    rowHtml.match(/\/contest\/\d+\/problem\/(\d+)/i);
  return match ? match[1] : "";
}

function extractCells(rowHtml) {
  const cells = [];
  const re = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
  let match;
  while ((match = re.exec(rowHtml))) {
    cells.push({ html: match[1], text: stripTags(match[1]) });
  }
  return cells;
}

function aliasFromCells(cells, problems) {
  for (const cell of cells) {
    const t = cell.text.trim();
    if (!t) continue;
    const exact = t.match(/^#?([A-Za-z])(?:\s*[.、:：-]\s*.*)?$/);
    if (exact) {
      const alias = exact[1].toUpperCase();
      if (problems.some((p) => p.alias === alias)) return alias;
    }
  }
  return "";
}

function buildQojProblemMap(problems, extraAliasMap = null) {
  const map = new Map();
  for (const problem of problems) {
    if (problem.qojId) map.set(String(problem.qojId).toUpperCase(), problem.alias);
    if (problem.link) {
      const m =
        problem.link.match(/qoj\.ac\/contest\/\d+\/problem\/(\d+)/i) ||
        problem.link.match(/qoj\.ac\/problem\/(\d+)/i);
      if (m) map.set(m[1].toUpperCase(), problem.alias);
    }
  }
  if (extraAliasMap instanceof Map) {
    for (const [alias, qojId] of extraAliasMap.entries()) {
      if (qojId && alias) map.set(String(qojId).toUpperCase(), String(alias).toUpperCase());
    }
  }
  return map;
}

function detectRows(html) {
  const cleaned = String(html)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const rows = [];
  const re = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
  let match;
  while ((match = re.exec(cleaned))) {
    const attrs = match[1] || "";
    const body = match[2] || "";
    const combined = `${attrs} ${body}`;
    if (/\/submission\/\d+/i.test(combined) || /data-submission-id/i.test(combined)) {
      rows.push({ attrs, body, combined });
      continue;
    }
    // 部分 QOJ 皮肤把提交号直接放在首列文本里，没有超链接。
    const cells = extractCells(body);
    if (cells.length >= 4 && /^#?\s*\d+\b/.test(cells[0].text)) {
      rows.push({ attrs, body, combined });
    }
  }
  if (rows.length > 0) return rows;

  // 兜底：部分皮肤不是 table，而是用卡片/列表渲染。
  const fallback = [];
  const linkRe = /<a\b[^>]*href=["'][^"']*\/submission\/(\d+)[^"']*["'][^>]*>[\s\S]*?<\/a>/gi;
  while ((match = linkRe.exec(cleaned))) {
    const index = match.index;
    const start = Math.max(0, index - 1200);
    const end = Math.min(cleaned.length, index + 2400);
    const block = cleaned.slice(start, end);
    fallback.push({ attrs: "", body: block, combined: block });
  }
  return fallback;
}

export function parseQojHtml(html, config, context, now = Date.now()) {
  const warnings = [];
  const problemMap = parseProblemMap(config.problemMap);
  const qojMap = buildQojProblemMap(context.problems, context.extraQojProblemMap);
  const startAtMs = Number(config.startAtMs) || Number(context.startAtMs) || 0;
  const durationMs = context.durationMs;
  const rows = detectRows(html);
  const submissions = new Map();
  const preview = [];
  const unresolvedZeroIds = [];

  for (const row of rows) {
    const id = extractSubmissionId(row.combined);
    if (!id) continue;
    const isKnownDirect = Boolean(context.knownDirectIds?.has(String(id)));
    const text = stripTags(row.body);
    const rowHandles = extractRowHandles(row.combined);
    const profile = rowHandles[0] || "";

    if (!isKnownDirect && config.username) {
      const commaParts = String(config.username)
        .split(/[,;，；\r\n]+/)
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
      const tokenParts = String(config.username)
        .split(/[,;，；\s]+/)
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
      const wantedExact = new Set([...commaParts, ...tokenParts]);
      const profileIsNumeric = /^\d+$/.test(profile);
      const wantedId = String(config.userId || "");
      if (rowHandles.length > 0) {
        const matchedHandle = rowHandles.some((h) => wantedExact.has(h.toLowerCase()));
        if (
          !profileIsNumeric &&
          !matchedHandle &&
          (!wantedId || profile !== wantedId)
        ) {
          continue;
        }
        if (profileIsNumeric && wantedId && profile !== wantedId) continue;
      } else if (tokenParts.length > 0) {
        // 提交者列有时没有个人主页超链接，只能从行文本里匹配用户名；
        // 找不到时宁可不计入，避免把全场提交误当成本队。
        if (
          !commaParts.some((user) => text.toLowerCase().includes(user)) &&
          !tokenParts.some((user) => text.toLowerCase().includes(user))
        ) {
          continue;
        }
      }
    }
    if (
      !isKnownDirect &&
      config.userId &&
      profile &&
      /^\d+$/.test(profile) &&
      profile !== String(config.userId)
    ) {
      continue;
    }

    const rawProblemId = extractQojProblemId(row.combined);
    const cells = extractCells(row.body);
    const cellAlias = aliasFromCells(cells, context.problems);
    let mapped = null;
    if (rawProblemId && qojMap.has(rawProblemId)) {
      mapped = mapProblem(qojMap.get(rawProblemId), problemMap, context.problems);
    }
    if (!mapped && rawProblemId) {
      mapped = mapProblem(rawProblemId, problemMap, context.problems, qojMap);
    }
    if (!mapped && cellAlias) {
      mapped = mapProblem(cellAlias, problemMap, context.problems, qojMap);
    }
    if (!mapped && isKnownDirect && context.knownDirectProblemById instanceof Map) {
      const directAlias = context.knownDirectProblemById.get(String(id));
      if (directAlias) {
        mapped = mapProblem(directAlias, problemMap, context.problems, qojMap);
      }
    }

    let verdict = detectVerdict(text);
    let needsDetail = false;
    if (!verdict) {
      const scoreInfo = extractNumericScore(cells, row.combined);
      if (scoreInfo.pending) {
        verdict = "PENDING";
      } else if (scoreInfo.score != null) {
        if (scoreInfo.score >= 100) {
          verdict = "AC";
        } else {
          const cached =
            context.detailVerdicts?.get(String(id)) ||
            qojDetailVerdictCache.get(String(id));
          if (cached) {
            verdict = cached;
          } else {
            verdict = scoreInfo.score > 0 ? "PARTIAL" : "WA";
            needsDetail = true;
          }
        }
      }
    }
    const createdAtMs = parseQojTime(row.combined, text);
    const previewItem = {
      id,
      user: profile,
      problemId: rawProblemId,
      cellAlias,
      verdict,
      time: createdAtMs ? new Date(createdAtMs).toISOString() : null,
    };
    if (preview.length < 6) preview.push(previewItem);

    if (!mapped) {
      warnings.push({
        code: "unknown_problem",
        message: `提交 #${id} 的题目 ${rawProblemId || cellAlias || "?"} 无法映射到榜单题目，已忽略。`,
      });
      continue;
    }
    if (!verdict) {
      warnings.push({
        code: "unknown_verdict",
        message: `提交 #${id} 无法识别评测结果，已忽略。`,
      });
      continue;
    }
    let contestTimeMs = 0;
    if (isKnownDirect) {
      contestTimeMs =
        createdAtMs != null && startAtMs
          ? Math.max(0, Math.min(durationMs, createdAtMs - startAtMs))
          : Math.max(0, Math.min(durationMs, Number(context.currentElapsedMs) || 0));
    } else {
      if (createdAtMs == null) {
        warnings.push({
          code: "missing_time",
          message: `提交 #${id} 没有解析到提交时间，已忽略（QOJ 需要按开始时间过滤旧提交）。`,
        });
        continue;
      }
      if (!startAtMs) {
        warnings.push({
          code: "missing_start_at",
          message: "尚未设置 QOJ VP 开始时间，无法过滤赛前提交。请在设置中填写开始时间。",
        });
        continue;
      }
      if (createdAtMs < startAtMs) continue;
      if (createdAtMs > now + 5 * 60_000) {
        warnings.push({
          code: "future_time",
          message: `提交 #${id} 的时间晚于当前时间，已忽略。`,
        });
        continue;
      }
      contestTimeMs = createdAtMs - startAtMs;
      if (contestTimeMs > durationMs + 10 * 60_000) {
        warnings.push({
          code: "after_contest",
          message: `提交 #${id} 超出比赛时长，已忽略。`,
        });
        continue;
      }
      contestTimeMs = Math.max(0, Math.min(durationMs, contestTimeMs));
    }
    const accepted = ACCEPTED.has(verdict);
    const pending = verdict === "PENDING";
    const problem = context.problems[mapped.index];
    const externalKey = safeExternalKey("qoj", id);
    if (needsDetail && !unresolvedZeroIds.includes(String(id))) {
      unresolvedZeroIds.push(String(id));
    }
    submissions.set(externalKey, {
      source: "qoj",
      externalKey,
      externalId: String(id),
      problem: mapped.alias,
      problemIndex: mapped.index,
      problemRaw: rawProblemId || cellAlias,
      problemName: problem.title,
      verdict,
      rawVerdict: verdict,
      accepted,
      pending,
      contestTimeMs,
      createdAtMs,
      handle: profile || config.username || "",
      url: `https://qoj.ac/submission/${id}`,
    });
  }

  return {
    submissions: [...submissions.values()].sort((a, b) => a.contestTimeMs - b.contestTimeMs),
    warnings,
    unresolvedZeroIds,
    diagnostics: {
      url: "",
      rows: rows.length,
      parsed: submissions.size,
      startAtMs: startAtMs || null,
      preview,
    },
  };
}

export function sanitizeQojCookie(rawCookie) {
  let text = String(rawCookie || "").trim();
  if (!text) return "";
  if (isCommandSnippetText(text) || /curl/i.test(text)) {
    const fromCurl = extractCurlInfo(text).cookie;
    if (!fromCurl) return "";
    text = fromCurl;
  }
  text = text.replace(/^(?:cookie\s*:\s*)+/i, "").trim();
  text = text.replace(/["'^]+$/g, "").trim();
  if (!text.includes("=")) {
    const token = text.replace(/[^a-zA-Z0-9_-]/g, "");
    if (token.length >= 16) return `__Host-UOJSESSID=${token}`;
    return "";
  }
  const map = new Map();
  for (const part of text.split(";")) {
    const item = part.trim();
    if (!item || !item.includes("=")) continue;
    const index = item.indexOf("=");
    const key = item.slice(0, index).trim();
    const value = item.slice(index + 1).trim();
    if (key) map.set(key, value);
  }
  return [...map.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
}

export function normalizeQojContestUrl(raw) {
  let value = String(raw || "").trim();
  if (!value) return "";
  if (isCommandSnippetText(value) || /curl/i.test(value)) {
    const extracted = extractCurlInfo(value).url;
    if (extracted) value = extracted;
  }
  value = value.replace(/[\^"'\\]+$/g, "").trim();
  if (/^\d+$/.test(value)) return `${QOJ_BASE}contest/${value}/submissions`;
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("QOJ 比赛链接格式不正确。");
  }
  if (!/(^|\.)qoj\.ac$/i.test(url.hostname)) {
    throw new Error("QOJ 比赛链接必须是 qoj.ac 域名。");
  }
  const contestMatch = url.pathname.match(/\/contest\/(\d+)/i);
  if (contestMatch) return `${QOJ_BASE}contest/${contestMatch[1]}/submissions`;
  if (/\/submissions\/?$/i.test(url.pathname)) {
    return `${QOJ_BASE}submissions${url.search || ""}`;
  }
  return `${QOJ_BASE}submissions`;
}

function buildQojUrl(config) {
  let url;
  if (config.submissionsUrl) {
    if (!/^https:\/\/qoj\.ac\//i.test(config.submissionsUrl)) {
      throw new Error("QOJ 提交页 URL 必须来自 https://qoj.ac/。");
    }
    url = new URL(config.submissionsUrl);
  } else if (config.contestUrl) {
    url = new URL(normalizeQojContestUrl(config.contestUrl));
  } else if (config.userId) {
    url = new URL("submissions", QOJ_BASE);
    url.searchParams.set("user_id", config.userId);
  } else {
    url = new URL("submissions", QOJ_BASE);
  }
  const firstUser = String(config.username || "")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => Boolean(s) && s.toLowerCase() !== "qingyu")[0];
  if (firstUser && /\/contest\/\d+\/submissions/i.test(url.pathname)) {
    url.searchParams.set("submitter", firstUser);
  }
  // 强制英文结果文本，便于稳定识别；不影响筛选条件。
  url.searchParams.set("locale", "en");
  return url.toString();
}

async function requestQoj(url, config, transport) {
  const combinedRaw = `${config.contestUrl || ""}\n${config.cookie || ""}`;
  const curlInfo =
    isCommandSnippetText(combinedRaw) || /curl/i.test(combinedRaw)
      ? extractCurlInfo(combinedRaw)
      : {};
  let cookie = sanitizeQojCookie(config.cookie || curlInfo.cookie);
  if (!cookie) throw new Error("请填写 QOJ Cookie（__Host-UOJSESSID 登录态，建议同时包含 cf_clearance）。");
  if (
    /\/contest\/\d+\/submissions/i.test(url) &&
    !String(config.username || "")
      .trim()
      .replace(/^qingyu$/i, "")
  ) {
    cookie = cookie
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s && !/^(?:uoj_)?show_all_submissions\s*=/i.test(s))
      .join("; ");
  }
  const page = await fetchHtmlPage(url, {
    cookie,
    userAgent: config.userAgent || curlInfo.userAgent || DEFAULT_USER_AGENT,
    referer: "https://qoj.ac/",
    timeoutMs: 25_000,
    transport,
  });
  const html = page.body;
  if (isCloudflareChallengePage(html)) {
    throw new Error(
      "QOJ 被 Cloudflare 拦截。请更新 Cookie，或粘贴已登录浏览器的 cURL 后重试；离线补录不受影响。",
    );
  }
  if (
    (page.finalUrl && /\/login(?:[?#]|$)/i.test(page.finalUrl)) ||
    (/<title>\s*Login\b|id=["'](?:form-login|login-form)["']|name=["']password["']/i.test(html) &&
      !/submission\/\d+/i.test(html))
  ) {
    throw new Error(
      "QOJ 登录态已失效：请求到了登录页。新版 QOJ 的 Cookie 名是 __Host-UOJSESSID，请重新复制完整 Cookie 或粘贴已登录浏览器的 cURL。",
    );
  }
  if (page.status === 429) {
    throw new Error("QOJ 返回 HTTP 429（请求过于频繁），请调大轮询间隔后再试。");
  }
  if (page.status >= 400) {
    throw new Error(`QOJ 请求失败：HTTP ${page.status}`);
  }
  if (!/<html|<body|<table|<tr/i.test(html)) {
    throw new Error("QOJ 返回内容不是 HTML 页面，Cookie 或访问方式可能不正确。");
  }
  return { html, url: page.finalUrl || url, status: page.status, via: page.via };
}

/**
 * 通过账号 Cookie 读取 QOJ 提交页。
 * QOJ 会永久保留历史提交，因此必须用 VP 开始时间过滤。
 */
export async function fetchQoj(config, context, options = {}) {
  const combinedRaw = `${config.contestUrl || ""}\n${config.cookie || ""}`;
  const curlInfo =
    isCommandSnippetText(combinedRaw) || /curl/i.test(combinedRaw)
      ? extractCurlInfo(combinedRaw)
      : {};
  const rawUsername =
    String(config.username || "").trim().toLowerCase() === "qingyu"
      ? ""
      : config.username || "";
  const effectiveConfig = {
    ...config,
    username: rawUsername,
    contestUrl: config.contestUrl || curlInfo.url || "",
    cookie: config.cookie || curlInfo.cookie || "",
    userAgent: config.userAgent || curlInfo.userAgent || "",
  };
  const url = buildQojUrl(effectiveConfig);
  let page;
  try {
    page = await requestQoj(url, config, options.transport);
  } catch (error) {
    throw new Error(errorMessage(error));
  }
  const viewerIdentity = extractViewerIdentity(page.html);
  if (!effectiveConfig.username) {
    if (viewerIdentity.handles.length > 0) {
      effectiveConfig.username = viewerIdentity.handles.join(", ");
    } else if (!effectiveConfig.userId) {
      throw new Error(
        "未能从 QOJ 页面识别登录账号。请填写 QOJ 用户名（Submitter），或多位队员用英文逗号分隔。",
      );
    }
  }
  const now = options.now || Date.now();
  const parsed = parseQojHtml(page.html, effectiveConfig, context, now);

  // 当用户在已结束比赛但未开启 QOJ 站内虚拟参赛时交题（upsolve），QOJ 会把提交放入全局 `/submissions`（contest_id=NULL）而非 `/contest/<id>/submissions`。
  // 若存在待评测的直接交题单号未出现在比赛提交页，自动补充拉取全局 `/submissions` 同步评测结果。
  const pendingIds = context.pendingDirectIds;
  if (
    /\/contest\/\d+\/submissions/i.test(url) &&
    pendingIds instanceof Set &&
    pendingIds.size > 0
  ) {
    const foundIds = new Set(parsed.submissions.map((s) => String(s.externalId)));
    const hasMissingPending = [...pendingIds].some((sid) => !foundIds.has(String(sid)));
    if (hasMissingPending) {
      const candidateUsers = [
        viewerIdentity.username,
        ...String(effectiveConfig.username || "").split(/[,;，；\s]+/),
      ]
        .map((s) => String(s || "").trim())
        .filter((s) => Boolean(s) && s.toLowerCase() !== "qingyu" && isValidQojUsername(s));
      const submitterParam = candidateUsers[0]
        ? `submitter=${encodeURIComponent(candidateUsers[0])}&`
        : "";
      try {
        const globalPage = await requestQoj(
          `${QOJ_BASE}submissions?${submitterParam}locale=en`,
          config,
          options.transport,
        );
        const globalParsed = parseQojHtml(globalPage.html, effectiveConfig, context, now);
        for (const sub of globalParsed.submissions) {
          if (!foundIds.has(String(sub.externalId))) {
            parsed.submissions.push(sub);
            foundIds.add(String(sub.externalId));
          }
        }
        parsed.submissions.sort((a, b) => a.contestTimeMs - b.contestTimeMs);
        if (Array.isArray(globalParsed.unresolvedZeroIds)) {
          for (const zId of globalParsed.unresolvedZeroIds) {
            if (!parsed.unresolvedZeroIds.includes(zId)) {
              parsed.unresolvedZeroIds.push(zId);
            }
          }
        }
      } catch {
        // 全局补查异常不阻塞比赛提交页主结果
      }
    }
  }

  // 对列表页仅显示 0 分的提交进一步读取详情页，准确区分 CE（不罚时）与 WA/TLE/RE/MLE。
  if (Array.isArray(parsed.unresolvedZeroIds) && parsed.unresolvedZeroIds.length > 0) {
    for (const sid of parsed.unresolvedZeroIds.slice(0, 5)) {
      try {
        const detailPage = await requestQoj(
          `${QOJ_BASE}submission/${sid}?locale=en`,
          config,
          options.transport,
        );
        const detailVerdict = parseQojDetailVerdict(detailPage.html);
        if (detailVerdict) {
          if (detailVerdict !== "PENDING") {
            qojDetailVerdictCache.set(String(sid), detailVerdict);
          }
          const sub = parsed.submissions.find((item) => item.externalId === String(sid));
          if (sub) {
            sub.verdict = detailVerdict;
            sub.rawVerdict = detailVerdict;
            sub.accepted = ACCEPTED.has(detailVerdict);
            sub.pending = detailVerdict === "PENDING";
          }
        }
      } catch {
        // 详情页偶发超时不影响主轮询流程
      }
    }
  }

  parsed.diagnostics.url = page.url;
  parsed.diagnostics.via = page.via;
  parsed.diagnostics.status = page.status;
  parsed.diagnostics.viewer = viewerIdentity.username || effectiveConfig.username || "";
  // 未设置开始时间时，仍返回解析预览供“测试连接”使用，但正常轮询由服务端阻止。
  if (options.allowNoStart) return parsed;
  if (!parsed.diagnostics.startAtMs) {
    throw new Error("请先在设置中填写 QOJ VP 开始时间。");
  }
  return parsed;
}

export { buildQojUrl, parseTimestampValue, stripTags, detectVerdict };
