import {
  MISSING_COOKIE_IN_CURL_MESSAGE,
  extractCurlInfo,
  fetchHtmlPage,
  isCloudflareChallengePage,
} from "./http.js";
import { parseHandles } from "./codeforces.js";
import { mapProblem, parseProblemMap, safeExternalKey } from "./util.js";

const MONTHS = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

const CF_VERDICTS = {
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
  SUBMITTED: "PENDING",
  REJECTED: "RJ",
  SKIPPED: "SKIPPED",
  PRESENTATION_ERROR: "PE",
  OUTPUT_LIMIT_EXCEEDED: "OLE",
};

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
    .replace(/&#39;|&apos;/gi, "'");
}

function stripTags(html) {
  return decodeHtmlEntities(
    String(html)
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function cleanCookie(raw) {
  let cookie = String(raw || "").trim();
  if (!cookie) return "";
  const info = extractCurlInfo(cookie);
  if (info.isCommandSnippet) {
    cookie = info.cookie || "";
  } else if (info.cookie && /\b(?:curl|fetch|Invoke-WebRequest)\b/i.test(cookie)) {
    cookie = info.cookie;
  }
  if (!cookie) return "";
  cookie = cookie.replace(/^cookie\s*:\s*/i, "");
  cookie = cookie.replace(/[\r\n]+/g, "; ");
  cookie = cookie.replace(/["'^]+$/g, "").trim();
  return cookie;
}

export function normalizeCfStatusUrl(raw, config = {}) {
  let value = String(raw || "").trim();
  if (!value && config.groupCode && config.contestId) {
    value = `https://codeforces.com/group/${config.groupCode}/contest/${config.contestId}`;
  }
  if (!value) throw new Error("请填写 Codeforces 比赛链接。");
  if (/curl/i.test(value)) {
    const extracted = extractCurlInfo(value).url;
    if (extracted) value = extracted;
  }
  value = value.replace(/[\^"'\\]+$/g, "").trim();
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Codeforces 比赛链接格式不正确。");
  }
  if (!/(^|\.)codeforces\.com$/i.test(parsed.hostname)) {
    throw new Error("Codeforces 比赛链接必须是 codeforces.com 域名。");
  }
  let path = parsed.pathname.replace(/\/+$/, "");
  path = path.replace(/\/(my|status|standings|problems?.*)$/i, "");
  if (!/\/(?:contest|gym)\/\d+/i.test(path)) {
    throw new Error("请填写包含 /contest/<id> 或 /gym/<id> 的 Codeforces 比赛链接。");
  }
  return `${parsed.origin}${path}/status`;
}

export function parseCfDate(value) {
  const text = String(value || "").trim();
  const match = text.match(
    /\b([A-Za-z]{3})[\/\s-]+(\d{1,2})[\/\s-]+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\b/,
  );
  if (!match) return null;
  const month = MONTHS[match[1].toLowerCase().slice(0, 3)];
  if (month == null) return null;
  return Date.UTC(
    Number(match[3]),
    month,
    Number(match[2]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6] || 0),
  );
}

export function parseWhenToSeconds(value) {
  const text = String(value || "").trim();
  if (!text || text.includes("/")) return null;
  const parts = text.split(":").map(Number);
  if (parts.some((number) => !Number.isFinite(number) || number < 0)) return null;
  if (parts.length === 2) return parts[0] * 3600 + parts[1] * 60;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function extractServerDate(html) {
  const text = stripTags(html);
  const match = text.match(
    /Server time:\s*([A-Za-z]{3}\/\d{1,2}\/\d{4}\s+\d{1,2}:\d{2}:\d{2})/i,
  );
  return match ? parseCfDate(match[1]) : null;
}

function verdictFrom(rowHtml, cellText) {
  const attr = rowHtml.match(/submissionverdict\s*=\s*["']([^"']+)["']/i)?.[1];
  const raw = String(attr || "").trim().toUpperCase();
  if (raw && CF_VERDICTS[raw]) {
    return { verdict: CF_VERDICTS[raw], rawVerdict: attr };
  }
  const text = cellText.toLowerCase();
  if (/accepted/.test(text)) return { verdict: "AC", rawVerdict: cellText };
  if (/wrong answer/.test(text)) return { verdict: "WA", rawVerdict: cellText };
  if (/time limit/.test(text)) return { verdict: "TLE", rawVerdict: cellText };
  if (/memory limit/.test(text)) return { verdict: "MLE", rawVerdict: cellText };
  if (/runtime error/.test(text)) return { verdict: "RTE", rawVerdict: cellText };
  if (/compilation error/.test(text)) return { verdict: "CE", rawVerdict: cellText };
  if (/in queue|running|testing|submitted/.test(text)) {
    return { verdict: "PENDING", rawVerdict: cellText };
  }
  if (text.trim()) return { verdict: "RJ", rawVerdict: cellText };
  return { verdict: "PENDING", rawVerdict: cellText };
}

function extractProfileHandles(cellHtml) {
  const result = [];
  const re = /\/profile\/([^"'?#\s<>/]+)/gi;
  let match;
  while ((match = re.exec(cellHtml))) {
    try {
      result.push(decodeURIComponent(decodeHtmlEntities(match[1])));
    } catch {
      result.push(decodeHtmlEntities(match[1]));
    }
  }
  return [...new Set(result)];
}

function extractSubmissions(html) {
  const rows = [];
  const re =
    /<tr\b[^>]*data-submission-id\s*=\s*["'](\d+)["'][^>]*>([\s\S]*?)<\/tr>/gi;
  let match;
  while ((match = re.exec(html))) {
    rows.push({ id: match[1], html: match[0], body: match[2] });
  }
  return rows;
}

function extractCells(rowHtml) {
  const cells = [];
  const re = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
  let match;
  while ((match = re.exec(rowHtml))) cells.push(match[1]);
  return cells;
}

/**
 * 解析 Codeforces 私人 Group 的 /status 页面。
 * 参考项目实测的方式：用登录 Cookie 拉 HTML，从状态表读取提交；
 * 利用作者单元格里的 <sup>VP 已进行时间</sup> 与页脚 Server time
 * 反推出本场比赛的 VP 起点，从而得到每条提交的比赛内时间。
 */
export function parseCodeforcesStatusHtml(html, config, context, now = Date.now()) {
  const warnings = [];
  const submissions = new Map();
  const rows = extractSubmissions(html);
  const handles = parseHandles(config.handles);
  const targetHandles = new Set(handles.map((handle) => handle.toLowerCase()));
  const problemMap = parseProblemMap(config.problemMap);
  const serverDate = extractServerDate(html);
  const durationSec = context.durationMs / 1000;
  // CF 的 Server time 与提交时间都按服务器时区显示。用当前时间估算时区偏移，
  // 以便和榜单里的 contest.startAt（真实 UTC 时间）比较。异常值回退为莫斯科时间 UTC+3。
  let serverOffsetMs = 3 * 3_600_000;
  if (serverDate != null) {
    const diff = serverDate - now;
    if (Number.isFinite(diff) && Math.abs(diff) <= 14 * 3_600_000) {
      serverOffsetMs = diff;
    }
  }
  const plausibleElapsed = (value) =>
    Number.isFinite(value) && value >= -60 && value <= durationSec + 10 * 60;
  let zeroAnchorWarned = false;
  const preview = [];

  for (const row of rows) {
    const cells = extractCells(row.html);
    if (cells.length < 6) {
      warnings.push({
        code: "bad_row",
        message: `提交 #${row.id} 的表格列数不足，已忽略。`,
      });
      continue;
    }
    const whenText = stripTags(cells[1]);
    const authorCell = cells[2];
    const authorText = stripTags(authorCell);
    const profiles = extractProfileHandles(authorCell);
    const problemText = stripTags(cells[3]);
    const verdictCell = stripTags(cells[5]);
    const verdictInfo = verdictFrom(row.html, verdictCell);

    const isKnownDirect = Boolean(context.knownDirectIds?.has(String(row.id)));
    let matchedAuthor = "";
    if (!isKnownDirect && targetHandles.size > 0) {
      const authors = profiles.length ? profiles : [authorText];
      matchedAuthor =
        authors.find((name) =>
          [...targetHandles].some((handle) => name.toLowerCase().includes(handle)),
        ) || "";
      if (!matchedAuthor) continue;
    }

    const problemMatch = problemText.match(/^([A-Z0-9]+)/i);
    const rawAlias = problemMatch ? problemMatch[1].toUpperCase() : "";
    const mapped = mapProblem(rawAlias, problemMap, context.problems);
    if (!mapped) {
      warnings.push({
        code: "unknown_problem",
        message: `提交 #${row.id} 的题号 ${rawAlias || "?"} 无法映射到榜单题目，已忽略。`,
      });
      continue;
    }

    let elapsedSec = null;
    const whenDate = parseCfDate(whenText);
    const supMatch = authorCell.match(/<sup\b[^>]*>([\s\S]*?)<\/sup>/i);
    const supElapsed = supMatch ? parseWhenToSeconds(stripTags(supMatch[1])) : null;
    let hasSupAnchor = false;

    // 1) 虚拟比赛：<sup> 显示该选手当前 VP 进度，用 Server time 反推 VP 起点。
    //    此时若提交早于 VP 起点，说明是旧提交，应忽略（不能按 0 混入）。
    if (whenDate != null && serverDate != null && supElapsed != null) {
      const vpStart = serverDate - supElapsed * 1000;
      const fromSup = (whenDate - vpStart) / 1000;
      if (!isKnownDirect && fromSup < -60) continue;
      if (!isKnownDirect && fromSup > durationSec + 10 * 60) {
        warnings.push({
          code: "after_contest",
          message: `提交 #${row.id} 超出比赛时长，已忽略。`,
        });
        continue;
      }
      elapsedSec = Math.max(0, fromSup);
      hasSupAnchor = true;
    }
    if (!hasSupAnchor) {
      // 2) 榜单带有 contest.startAt 时，直接用真实开赛时间换算（适合已结束比赛的历史提交）。
      if (whenDate != null && Number.isFinite(context.contestStartAtMs)) {
        const fromContestStart = (whenDate - serverOffsetMs - context.contestStartAtMs) / 1000;
        if (plausibleElapsed(fromContestStart)) elapsedSec = fromContestStart;
      }
      // 3) 没有 <sup> 时的兜底：用 CF Server time 与提交墙上时间的差，
      // 反推这条提交发生在当前 VP 时刻之前多久。
      if (
        !plausibleElapsed(elapsedSec) &&
        whenDate != null &&
        serverDate != null &&
        Number.isFinite(context.currentElapsedMs)
      ) {
        const ageSec = Math.max(0, (serverDate - whenDate) / 1000);
        const fromCurrent = context.currentElapsedMs / 1000 - ageSec;
        if (plausibleElapsed(fromCurrent)) elapsedSec = fromCurrent;
      }
      // 4) 页面上直接显示比赛内时间（HH:MM 或 HH:MM:SS）。
      if (!plausibleElapsed(elapsedSec)) {
        const direct = parseWhenToSeconds(whenText);
        if (plausibleElapsed(direct)) elapsedSec = direct;
      }
      // 5) 最终兜底：仍无法确定时间时按“当前 VP 时刻”计入。
      //    按 0 计入会让这道题拿到最低罚时、把名次算错，比估算更糟。
      if (!plausibleElapsed(elapsedSec)) {
        elapsedSec = Number.isFinite(context.currentElapsedMs)
          ? Math.max(0, context.currentElapsedMs / 1000)
          : 0;
        if (!zeroAnchorWarned) {
          zeroAnchorWarned = true;
          warnings.push({
            code: "missing_time",
            message: `有提交无法从 CF 页面解析比赛内时间（作者旁的 <sup> 为 #），已按当前 VP 时刻 ${Math.floor(
              elapsedSec / 60,
            )} 分钟计入；如需精确罚时，请在提交记录中删除后手动补录。`,
          });
        }
      }
    }

    const previewItem = {
      id: row.id,
      when: whenText,
      author: profiles.join(", ") || authorText,
      problem: rawAlias,
      verdict: verdictInfo.verdict,
      rawVerdict: verdictInfo.rawVerdict,
      elapsedSec,
    };
    if (preview.length < 8) preview.push(previewItem);

    elapsedSec = Math.min(durationSec, Math.max(0, elapsedSec));
    const accepted = verdictInfo.verdict === "AC";
    const pending = verdictInfo.verdict === "PENDING";
    const externalKey = safeExternalKey("cf", row.id);
    const profile = matchedAuthor || profiles[0] || authorText;
    submissions.set(externalKey, {
      source: "cf",
      externalKey,
      externalId: String(row.id),
      problem: mapped.alias,
      problemIndex: mapped.index,
      problemRaw: rawAlias,
      problemName: context.problems[mapped.index].title,
      verdict: verdictInfo.verdict,
      rawVerdict: verdictInfo.rawVerdict,
      accepted,
      pending,
      contestTimeMs: Math.round(elapsedSec * 1000),
      createdAtMs: now,
      handle: profile,
      url: config.statusUrl || "",
    });
  }

  return {
    submissions: [...submissions.values()].sort((a, b) => a.contestTimeMs - b.contestTimeMs),
    warnings,
    diagnostics: {
      url: config.statusUrl || "",
      rows: rows.length,
      parsed: submissions.size,
      handles,
      serverTime: serverDate ? new Date(serverDate).toISOString() : null,
      preview,
    },
  };
}

export async function fetchCodeforcesHtml(config, context) {
  const cookieDraftInfo = extractCurlInfo(config.cookie || "");
  if (cookieDraftInfo.isCommandSnippet && !cookieDraftInfo.cookie) {
    throw new Error(MISSING_COOKIE_IN_CURL_MESSAGE);
  }
  const curlInfo = extractCurlInfo(`${config.contestUrl || ""}\n${config.cookie || ""}`);
  const statusUrl = normalizeCfStatusUrl(config.contestUrl || curlInfo.url, config);
  const handles = parseHandles(config.handles);
  if (handles.length === 0) {
    throw new Error("请填写至少一个 CF 用户名 / Handle，用于识别本队提交。");
  }
  const cookie = cleanCookie(config.cookie || curlInfo.cookie);
  const page = await fetchHtmlPage(statusUrl, {
    cookie: cookie || undefined,
    userAgent: curlInfo.userAgent || config.userAgent,
    referer: "https://codeforces.com/",
    timeoutMs: 20_000,
  });
  const html = page.body;
  const redirectedToLogin =
    /\/enter(?:[?#]|$)/i.test(page.finalUrl || "") ||
    /\/enter(?:[?#]|$)/i.test(page.location || "");
  if (
    redirectedToLogin ||
    ((/\/enter/i.test(html) || /name=["']password["']/i.test(html)) &&
      !/data-submission-id/i.test(html))
  ) {
    throw new Error(
      cookie
        ? "CF 登录态无效或 Cookie 已过期（页面被重定向到 /enter 登录页）：请在已登录浏览器按 F12 → Network，右键下方带齿轮图标「⚙️」的请求复制 cURL（切勿选择标有「(自 service worker)」的请求）。"
        : "该比赛（如私人 Mashup / 私有 Group）需要登录才能查看 Status：请在 Cookie 框粘贴已登录浏览器的 Cookie，或在 F12 → Network 右键带齿轮图标「⚙️」的请求选择「复制为 cURL (bash)/(cmd)」。",
    );
  }
  if (isCloudflareChallengePage(html)) {
    throw new Error(
      "Codeforces 返回了 Cloudflare 人机验证页。请稍后重试，或粘贴浏览器请求的 cURL 到比赛链接/Cookie 框。",
    );
  }
  if (/group\s+is\s+private|only\s+available\s+to\s+group\s+members|access\s+denied/i.test(html)) {
    throw new Error(
      "该 Group 比赛禁止匿名查看：请填写有权限账号的 Cookie，或粘贴浏览器里的 cURL。",
    );
  }
  if (!/data-submission-id/i.test(html) && !/status-frame-datatable|rtable/i.test(html)) {
    throw new Error(
      cookie
        ? "CF 返回的页面里没有提交表格，Cookie、比赛链接或权限可能不正确。"
        : "CF 返回的页面里没有提交表格：请确认比赛链接正确；若该比赛需要登录，请填写 Cookie。",
    );
  }
  const parsed = parseCodeforcesStatusHtml(
    html,
    { ...config, statusUrl },
    context,
    Date.now(),
  );
  parsed.diagnostics.status = page.status;
  parsed.diagnostics.via = page.via;
  parsed.diagnostics.cookie = cookie ? "已使用" : "未使用";
  return parsed;
}

export { cleanCookie };
