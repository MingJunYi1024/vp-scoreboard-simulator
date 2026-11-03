import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  hostPrefersTlsClient,
  markHostRequiresTlsClient,
  requestWithTlsClient,
} from "../tls-client.js";
import {
  markAutoProxyUnreachable,
  resolveSystemProxyForUrl,
} from "../win-proxy.js";

const execFileAsync = promisify(execFile);

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

const ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8";
const ACCEPT_LANGUAGE = "zh-CN,zh;q=0.9,en;q=0.8";
const STATUS_MARKER = "\n__VP_HTTP_STATUS__:";

export const MISSING_COOKIE_IN_CURL_MESSAGE =
  "粘贴的 cURL / 请求命令中不包含任何 Cookie！原因：Codeforces 开启了 Service Worker，F12 Network 中标有「(自 service worker)」的请求不会导出 Cookie。请右键紧挨着它的下一行带齿轮图标「⚙️」的同名请求（或勾选 Network 顶部「停用缓存 / 绕过 Service Worker」刷新后），再选择「复制为 cURL (bash)」或「复制为 cURL (cmd)」。";

let cachedCurlPath;

export function findCurl() {
  if (cachedCurlPath !== undefined) return cachedCurlPath;
  const candidates = [];
  if (process.env.VP_CURL_PATH) candidates.push(process.env.VP_CURL_PATH);
  if (process.platform === "win32") {
    candidates.push("C:\\Windows\\System32\\curl.exe");
    candidates.push("C:\\Windows\\SysWOW64\\curl.exe");
  }
  candidates.push("curl", "/usr/bin/curl", "/usr/local/bin/curl");
  for (const candidate of candidates) {
    if (candidate === "curl") {
      cachedCurlPath = candidate;
      return cachedCurlPath;
    }
    try {
      if (fs.existsSync(candidate)) {
        cachedCurlPath = candidate;
        return cachedCurlPath;
      }
    } catch {
      // ignore
    }
  }
  cachedCurlPath = null;
  return cachedCurlPath;
}

function cleanHeader(value) {
  return String(value || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\^"/g, '"')
    .replace(/\^(.)/g, "$1")
    .trim();
}

function unescapeAnsiC(str) {
  return String(str || "").replace(
    /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|([\\'"abfnrtv]))/g,
    (match, hex, uni, esc) => {
      if (hex) return String.fromCharCode(parseInt(hex, 16));
      if (uni) return String.fromCharCode(parseInt(uni, 16));
      switch (esc) {
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        case "\\":
          return "\\";
        case "'":
          return "'";
        case '"':
          return '"';
        default:
          return esc;
      }
    },
  );
}

/**
 * 将 Windows cmd 版 `Copy as cURL (cmd)` 的 `^` 行续接与 `^"` 转义还原为标准可解析文本。
 */
function normalizeCmdCurlText(rawText) {
  let text = String(rawText || "");
  // 移除行尾續行符：`^\r?\n` 或 `\\r?\n`
  text = text.replace(/\^[ \t]*\r?\n[ \t]*/g, " ");
  text = text.replace(/\\[ \t]*\r?\n[ \t]*/g, " ");
  return text;
}

/**
 * 从归一化后的 cURL 文本中提取所有参数 token（兼容 '...', $"...", $'...', "...", ^"...^"）。
 */
function tokenizeCurlCommand(rawText) {
  const text = normalizeCmdCurlText(rawText);
  const tokens = [];
  let i = 0;
  const n = text.length;

  while (i < n) {
    while (i < n && /\s/.test(text[i])) i += 1;
    if (i >= n) break;

    // Windows cmd `^"...^"` 形式（兼容 Chrome/Edge `\^"`、`^\^"` 内部转义双引号与 `%^` 百分号转义）
    if (text.startsWith('^"', i)) {
      i += 2;
      let buf = "";
      while (i < n) {
        if (text.startsWith('^\\^"', i)) {
          buf += '"';
          i += 4;
          continue;
        }
        if (
          text.startsWith('\\^"', i) ||
          text.startsWith('^\\"', i) ||
          text.startsWith('^""', i)
        ) {
          buf += '"';
          i += 3;
          continue;
        }
        if (text.startsWith("%^", i)) {
          buf += "%";
          i += 2;
          continue;
        }
        if (text.startsWith('^"', i)) {
          i += 2;
          break;
        }
        if (text[i] === "^" && i + 1 < n) {
          buf += text[i + 1];
          i += 2;
        } else {
          buf += text[i];
          i += 1;
        }
      }
      tokens.push(buf);
      continue;
    }

    // bash ANSI-C `$'...'` 形式
    if (text.startsWith("$'", i)) {
      i += 2;
      let buf = "";
      while (i < n) {
        if (text[i] === "\\" && i + 1 < n) {
          buf += text.slice(i, i + 2);
          i += 2;
        } else if (text[i] === "'") {
          i += 1;
          break;
        } else {
          buf += text[i];
          i += 1;
        }
      }
      tokens.push(unescapeAnsiC(buf));
      continue;
    }

    // 单引号 `'...'`（兼容 bash `'...\''...'` 拼接）
    if (text[i] === "'") {
      i += 1;
      let buf = "";
      while (i < n) {
        if (text.startsWith("'\\''", i)) {
          buf += "'";
          i += 4;
        } else if (text.startsWith("'\"'\"'", i)) {
          buf += "'";
          i += 5;
        } else if (text[i] === "'") {
          i += 1;
          break;
        } else {
          buf += text[i];
          i += 1;
        }
      }
      tokens.push(buf);
      continue;
    }

    // 双引号 `"..."`
    if (text[i] === '"') {
      i += 1;
      let buf = "";
      while (i < n) {
        if (text[i] === "\\" && i + 1 < n) {
          buf += text[i + 1];
          i += 2;
        } else if (text[i] === "^" && i + 1 < n) {
          buf += text[i + 1];
          i += 2;
        } else if (text[i] === '"') {
          i += 1;
          break;
        } else {
          buf += text[i];
          i += 1;
        }
      }
      tokens.push(buf);
      continue;
    }

    // 非引号普通 token
    let buf = "";
    while (i < n && !/\s/.test(text[i])) {
      if (text[i] === "^" && i + 1 < n) {
        buf += text[i + 1];
        i += 2;
      } else {
        buf += text[i];
        i += 1;
      }
    }
    tokens.push(buf);
  }

  return tokens;
}

export function isCommandSnippetText(rawText) {
  const s = String(rawText || "").trim();
  if (!s) return false;
  if (/^\s*(?:curl\b|fetch\s*\(|Invoke-WebRequest\b|\$session\s*=)/i.test(s)) return true;
  if (/\bcurl\s+(?:--url\s+|-[A-Za-z-]+\s+|[\^"'$]*https?:\/\/)/i.test(s)) return true;
  if (/\bInvoke-WebRequest\b[\s\S]*?-Uri\b/i.test(s)) return true;
  return false;
}

/**
 * 从浏览器复制的 cURL (bash) / cURL (cmd) / PowerShell / fetch 命令中提取目标 URL、Cookie、User-Agent。
 * 兼容：
 * - Edge/Chrome 新版 `-b 'k1=v1; k2=v2'`、`--cookie '...'`、`-b $'...'`、`-b ^"k1=v1; k2=v2^"`
 * - 传统 `-H 'cookie: ...'`、`-H ^"cookie: ...^"`
 * - `Copy as PowerShell` 的 `New-Object System.Net.Cookie("k", "v", ...)`
 * - `Copy as fetch` 的 `"cookie": "..."`
 */
export function extractCurlInfo(rawText) {
  const text = String(rawText || "");
  const isCommandSnippet = isCommandSnippetText(text);
  let url = "";
  let cookie = "";
  let userAgent = "";

  // 1) 若是 cURL 命令，优先使用精确的词法分词器提取 --url / -H / -b / -A
  if (/\bcurl\b/i.test(text)) {
    const tokens = tokenizeCurlCommand(text);
    const cookies = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      const next = tokens[i + 1] ?? "";
      if ((tok === "--url" || tok === "-url") && /^https?:\/\//i.test(next)) {
        if (!url) url = next.trim();
        i += 1;
        continue;
      }
      if (!url && /^https?:\/\//i.test(tok)) {
        url = tok.trim();
        continue;
      }
      if (tok === "-b" || tok === "--cookie") {
        if (next) cookies.push(next.trim());
        i += 1;
        continue;
      }
      if (tok.startsWith("-b") && tok.length > 2) {
        cookies.push(tok.slice(2).trim());
        continue;
      }
      if (tok === "-A" || tok === "--user-agent") {
        if (next) userAgent = next.trim();
        i += 1;
        continue;
      }
      if (tok === "-H" || tok === "--header") {
        const colon = next.indexOf(":");
        if (colon > 0) {
          const hName = next.slice(0, colon).trim().toLowerCase();
          const hVal = next.slice(colon + 1).trim();
          if (hName === "cookie" && hVal) {
            cookies.push(hVal);
          } else if (hName === "user-agent" && hVal) {
            userAgent = hVal;
          }
        }
        i += 1;
      }
    }
    if (cookies.length > 0) {
      cookie = cookies.join("; ");
    }
  }

  // 2) 兼容 Copy as PowerShell (`System.Net.Cookie("NAME", "VALUE", ...)`)
  if (!cookie && /System\.Net\.Cookie/i.test(text)) {
    const psCookies = [];
    const psRe = /System\.Net\.Cookie\(\s*["']([^"']+)["']\s*,\s*["']([^"']*)["']/gi;
    let m;
    while ((m = psRe.exec(text))) {
      psCookies.push(`${m[1]}=${m[2]}`);
    }
    if (psCookies.length > 0) cookie = psCookies.join("; ");
  }
  if (!userAgent && /\$session\.UserAgent\s*=\s*["']([^"']+)["']/i.test(text)) {
    userAgent = text.match(/\$session\.UserAgent\s*=\s*["']([^"']+)["']/i)[1].trim();
  }

  // 3) 兼容 Copy as fetch (`"cookie": "..."`, `"user-agent": "..."`)
  if (!cookie && /["']cookie["']\s*:\s*["']/i.test(text)) {
    const m = text.match(/["']cookie["']\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/i);
    if (m) {
      try {
        cookie = JSON.parse(m[1].startsWith("'") ? `"${m[1].slice(1, -1)}"` : m[1]);
      } catch {
        cookie = m[1].slice(1, -1);
      }
    }
  }
  if (!userAgent && /["']user-agent["']\s*:\s*["']/i.test(text)) {
    const m = text.match(/["']user-agent["']\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/i);
    if (m) {
      try {
        userAgent = JSON.parse(m[1].startsWith("'") ? `"${m[1].slice(1, -1)}"` : m[1]);
      } catch {
        userAgent = m[1].slice(1, -1);
      }
    }
  }

  // 4) 通用兜底提取
  if (!url) {
    const urlMatch = text.match(/https?:\/\/[^\s"'^\\)]+/i);
    if (urlMatch) {
      url = urlMatch[0].replace(/[\^"'\\,;]+$/g, "").trim();
    }
  }

  if (!cookie) {
    const cookieHeader = text.match(
      /(?:-H|--header)\s*[\^"'\s]*cookie\s*:\s*([^"'\r\n]+?)(?:\^"|["']|\r|\n|$)/i,
    );
    if (cookieHeader) cookie = cleanHeader(cookieHeader[1]);
  }
  if (!cookie) {
    const cookieFlag = text.match(
      /(?:-b|--cookie)\s+(?:\^"([\s\S]*?)\^"|\$'((?:\\.|[^'])*)'|'([^']*)'|"((?:\\.|[^"])*)"|([^\s"']+))/i,
    );
    if (cookieFlag) {
      const rawVal =
        cookieFlag[1] ??
        (cookieFlag[2] !== undefined ? unescapeAnsiC(cookieFlag[2]) : undefined) ??
        cookieFlag[3] ??
        cookieFlag[4] ??
        cookieFlag[5] ??
        "";
      cookie = cleanHeader(rawVal);
    }
  }
  if (!cookie) {
    const rawCookie = text.match(/(?:^|\s)cookie\s*:\s*([^\r\n]+)/i);
    if (rawCookie) cookie = cleanHeader(rawCookie[1].replace(/["']+$/g, ""));
  }
  if (!cookie && !isCommandSnippet && /(?:JSESSIONID|UOJSESSID|PHPSESSID|39ce7|cf_clearance)=/i.test(text)) {
    cookie = cleanHeader(text.replace(/[\r\n]+/g, "; "));
  }

  if (!userAgent) {
    const uaHeader = text.match(
      /(?:-H|--header)\s*[\^"'\s]*user-agent\s*:\s*([^"'\r\n]+?)(?:\^"|["']|\r|\n|$)/i,
    );
    if (uaHeader) userAgent = cleanHeader(uaHeader[1]);
  }
  if (!userAgent) {
    const uaFlag = text.match(/(?:-A|--user-agent)\s+["'^]*([^"'\r\n^]+)["'^]*/i);
    if (uaFlag) userAgent = cleanHeader(uaFlag[1]);
  }

  return {
    url: url.trim(),
    cookie: cookie.trim(),
    userAgent: userAgent.trim(),
    isCommandSnippet,
  };
}

/**
 * 判断页面是否为 Cloudflare 人机验证页。
 * 注意：正常的 CF/QOJ 页面也会加载 challenge-platform 脚本，
 * 因此只认标题或验证页特有的 cf_chl_opt / cf-chl-widget 标记。
 */
export function isCloudflareChallengePage(html) {
  const text = String(html || "");
  const title = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
  if (/just a moment|attention required/i.test(title)) return true;
  return /cf_chl_opt|cf-chl-widget|cf-challenge-running|id=["']challenge-form["']/i.test(text);
}

function headersFor({ cookie, userAgent, referer }) {
  const headers = [
    `User-Agent: ${cleanHeader(userAgent) || DEFAULT_USER_AGENT}`,
    `Accept: ${ACCEPT}`,
    `Accept-Language: ${ACCEPT_LANGUAGE}`,
  ];
  if (cookie) headers.push(`Cookie: ${cleanHeader(cookie)}`);
  if (referer) headers.push(`Referer: ${cleanHeader(referer)}`);
  return headers;
}

function parseCurlOutput(stdout) {
  const index = stdout.lastIndexOf(STATUS_MARKER);
  if (index < 0) return { status: 0, finalUrl: "", body: stdout };
  const tail = stdout.slice(index + STATUS_MARKER.length).trim();
  const spaceIdx = tail.indexOf(" ");
  const status = Number(spaceIdx >= 0 ? tail.slice(0, spaceIdx) : tail) || 0;
  const finalUrl = spaceIdx >= 0 ? tail.slice(spaceIdx + 1).trim() : "";
  return { status, finalUrl, body: stdout.slice(0, index) };
}

async function fetchWithCurl(url, options, curlPath) {
  const maxTime = Math.max(5, Math.ceil((options.timeoutMs || 20_000) / 1000));
  const sysProxy = options.noSystemProxy
    ? { proxyUrl: null, autoDetected: false }
    : await resolveSystemProxyForUrl(url);
  const proxyUrl = options.proxy || sysProxy.proxyUrl;
  const isAutoProxy = !options.proxy && sysProxy.autoDetected;

  const args = [
    "-sS",
    "-L",
    "--compressed",
    "--max-time",
    String(maxTime),
    "-w",
    `${STATUS_MARKER}%{http_code} %{url_effective}`,
  ];
  if (proxyUrl) args.push("--proxy", proxyUrl);
  for (const header of headersFor(options)) args.push("-H", header);
  args.push(url);
  let stdout = "";
  try {
    const result = await execFileAsync(curlPath, args, {
      encoding: "utf8",
      maxBuffer: 24 * 1024 * 1024,
      windowsHide: true,
      timeout: (options.timeoutMs || 20_000) + 3_000,
    });
    stdout = result.stdout;
  } catch (error) {
    const exitCode = Number(error.code);
    if (isAutoProxy && (exitCode === 5 || exitCode === 7)) {
      markAutoProxyUnreachable(proxyUrl);
      return fetchWithCurl(url, { ...options, noSystemProxy: true }, curlPath);
    }
    throw new Error(cleanHeader(error.stderr) || error.message || "curl 请求失败");
  }
  const parsed = parseCurlOutput(String(stdout));
  if (!parsed.status) {
    throw new Error("curl 请求未收到有效 HTTP 响应");
  }
  return {
    status: parsed.status,
    body: parsed.body,
    via: "curl",
    finalUrl: parsed.finalUrl || url,
  };
}

async function fetchWithNode(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 20_000);
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": cleanHeader(options.userAgent) || DEFAULT_USER_AGENT,
        Accept: ACCEPT,
        "Accept-Language": ACCEPT_LANGUAGE,
        ...(options.cookie ? { Cookie: cleanHeader(options.cookie) } : {}),
        ...(options.referer ? { Referer: cleanHeader(options.referer) } : {}),
      },
    });
    return {
      status: response.status,
      body: await response.text(),
      via: "fetch",
      finalUrl: response.url || url,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 拉取 HTML 页面：
 * 1. 对已知启用严格 TLS 指纹校验的站点（如 codeforces.com），优先使用具备真实浏览器 TLS/HTTP2 指纹的 curl_cffi 通道；
 * 2. 对普通站点（如 qoj.ac）优先使用系统 curl.exe，若遇到 Cloudflare 403 验证页则自动切换至 curl_cffi 重试；
 * 3. 兜底回退到 Node fetch。
 */
export async function fetchHtmlPage(url, options = {}) {
  if (typeof options.transport === "function") {
    return options.transport(url, options);
  }

  const cleanedCookie = options.cookie ? cleanHeader(options.cookie) : undefined;
  const cleanedUa = options.userAgent ? cleanHeader(options.userAgent) : undefined;
  const forceUserAgent = Boolean(
    cleanedUa && cleanedUa !== DEFAULT_USER_AGENT && /cf_clearance=/i.test(cleanedCookie || ""),
  );
  const tlsReqOptions = {
    method: "GET",
    followRedirects: true,
    timeoutMs: options.timeoutMs || 20_000,
    cookie: cleanedCookie,
    referer: options.referer ? cleanHeader(options.referer) : undefined,
    userAgent: cleanedUa,
    forceUserAgent,
    accept: ACCEPT,
    acceptLanguage: ACCEPT_LANGUAGE,
  };

  const tryTlsFirst = !options.curlPath && hostPrefersTlsClient(url);
  if (tryTlsFirst) {
    try {
      const tlsRes = await requestWithTlsClient(url, tlsReqOptions);
      if (tlsRes) return tlsRes;
    } catch {
      // TLS 客户端异常时继续回退到 curl / fetch
    }
  }

  const curlPath = options.curlPath || findCurl();
  let curlError = null;
  if (curlPath) {
    try {
      const res = await fetchWithCurl(url, options, curlPath);
      if (!options.curlPath && isCloudflareChallengePage(res.body)) {
        markHostRequiresTlsClient(url);
        try {
          const tlsRes = await requestWithTlsClient(url, tlsReqOptions);
          if (tlsRes) return tlsRes;
        } catch {
          // 保持原 curl 结果供上层诊断
        }
      }
      return res;
    } catch (error) {
      curlError = error;
    }
  }
  try {
    return await fetchWithNode(url, options);
  } catch (error) {
    const suffix = curlError ? `curl: ${curlError.message}; fetch: ${error.message}` : error.message;
    throw new Error(suffix);
  }
}

export { DEFAULT_USER_AGENT, ACCEPT, ACCEPT_LANGUAGE };
