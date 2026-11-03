import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  ACCEPT,
  ACCEPT_LANGUAGE,
  DEFAULT_USER_AGENT,
  findCurl,
  isCloudflareChallengePage,
} from "../detectors/http.js";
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

function cleanHeaderValue(value) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

function escapeDispositionParam(value) {
  return String(value ?? "")
    .replace(/[\r\n]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

/**
 * 构造标准 RFC 7578 multipart/form-data 二进制请求体。
 * 使用纯 Buffer 拼接并以 `--data-binary @file` 传给 curl.exe，
 * 彻底规避 Windows 命令行长度限制及 C++ 代码中 `<`、`@`、`;`、`"` 被 curl -F 误解析的问题。
 *
 * @param {Array<{name:string, value?:string|Buffer, filename?:string, contentType?:string}>} fields
 * @param {string} [customBoundary]
 */
export function buildMultipartBody(fields, customBoundary = "") {
  const boundary =
    customBoundary || `----VPSimFormBoundary${crypto.randomBytes(12).toString("hex")}`;
  const chunks = [];

  for (const field of fields) {
    if (!field || !field.name) continue;
    chunks.push(Buffer.from(`--${boundary}\r\n`, "utf8"));
    const hasFile = Object.prototype.hasOwnProperty.call(field, "filename") && field.filename !== undefined;
    if (hasFile) {
      let head = `Content-Disposition: form-data; name="${escapeDispositionParam(
        field.name,
      )}"; filename="${escapeDispositionParam(field.filename)}"\r\n`;
      if (field.contentType) {
        head += `Content-Type: ${cleanHeaderValue(field.contentType)}\r\n`;
      }
      head += "\r\n";
      chunks.push(Buffer.from(head, "utf8"));
    } else {
      const head = `Content-Disposition: form-data; name="${escapeDispositionParam(
        field.name,
      )}"\r\n\r\n`;
      chunks.push(Buffer.from(head, "utf8"));
    }
    const content = Buffer.isBuffer(field.value)
      ? field.value
      : Buffer.from(String(field.value ?? ""), "utf8");
    chunks.push(content);
    chunks.push(Buffer.from("\r\n", "utf8"));
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

function isSetCookieExpired(attrSegments) {
  for (const attr of attrSegments) {
    if (/^max-age\s*=\s*(?:0|-\d+)$/i.test(attr)) return true;
    const expMatch = attr.match(/^expires\s*=\s*(.+)$/i);
    if (expMatch) {
      const expMs = Date.parse(expMatch[1].trim());
      if (Number.isFinite(expMs) && expMs <= Date.now() - 1000) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 将响应返回的 Set-Cookie 合并进现有 Cookie 字符串，保持 GET -> POST 会话一致。
 */
export function mergeCookies(baseCookie, setCookies = []) {
  const jar = new Map();
  const rawBase = String(baseCookie || "").trim();
  if (rawBase) {
    for (const part of rawBase.split(";")) {
      const item = part.trim();
      const idx = item.indexOf("=");
      if (idx <= 0) continue;
      const key = item.slice(0, idx).trim();
      const val = item.slice(idx + 1).trim();
      if (key) jar.set(key, val);
    }
  }
  for (const headerLine of setCookies) {
    const line = String(headerLine || "").trim();
    if (!line) continue;
    const segments = line.split(";").map((s) => s.trim());
    const first = segments[0] || "";
    const idx = first.indexOf("=");
    if (idx <= 0) continue;
    const key = first.slice(0, idx).trim();
    const val = first.slice(idx + 1).trim();
    if (!key) continue;
    if (isSetCookieExpired(segments.slice(1)) || val === "deleted") {
      jar.delete(key);
    } else {
      jar.set(key, val);
    }
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

/**
 * 从 Cookie 字符串中剔除指定名称的 Cookie 项（大小写不敏感）。
 */
export function omitCookies(cookie, namesToOmit = []) {
  const raw = String(cookie || "").trim();
  if (!raw) return "";
  const omitSet = new Set(namesToOmit.map((n) => String(n).trim().toLowerCase()).filter(Boolean));
  if (omitSet.size === 0) return raw;
  const kept = [];
  for (const part of raw.split(";")) {
    const item = part.trim();
    const idx = item.indexOf("=");
    if (idx <= 0) continue;
    const key = item.slice(0, idx).trim();
    const val = item.slice(idx + 1).trim();
    if (key && !omitSet.has(key.toLowerCase())) {
      kept.push(`${key}=${val}`);
    }
  }
  return kept.join("; ");
}

/**
 * 解析 curl `-D` 输出的原始响应头（支持多段重定向头与本地 HTTP 代理隧道头，
 * 收集全部源站 Set-Cookie 并严格以最后一个非 1xx 源站响应段的状态码与 Location 为准）。
 */
export function parseRawHttpHeaders(rawText) {
  const text = String(rawText || "");
  const setCookies = [];
  const blocks = text
    .split(/\r?\n\r?\n/)
    .map((b) => b.trim())
    .filter((b) => /^HTTP\/\d/i.test(b));

  let status = 0;
  let headers = {};

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const statusLine = lines[0] || "";
    if (/^HTTP\/[\d.]+\s+200\s+(?:connection|tunnel)\s+established\b/i.test(statusLine)) {
      continue;
    }
    const statusMatch = statusLine.match(/^HTTP\/[\d.]+\s+(\d{3})/i);
    const blockStatus = statusMatch ? Number(statusMatch[1]) : 0;
    if (blockStatus >= 100 && blockStatus < 200) {
      continue;
    }
    const currentHeaders = {};
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (name === "set-cookie") {
        setCookies.push(value);
      } else {
        currentHeaders[name] = value;
      }
    }
    if (blockStatus > 0) {
      status = blockStatus;
      headers = currentHeaders;
    }
  }

  return {
    status,
    headers,
    location: headers.location || "",
    setCookies,
  };
}

const CURL_PRE_SEND_EXIT_CODES = new Set([5, 6, 7, 35, 60]);

async function requestWithCurl(url, options, curlPath) {
  const method = String(options.method || "GET").toUpperCase();
  const followRedirects = options.followRedirects !== false;
  const maxTime = Math.max(8, Math.ceil((options.timeoutMs || 30_000) / 1000));
  const sysProxy = options.noSystemProxy
    ? { proxyUrl: null, autoDetected: false }
    : await resolveSystemProxyForUrl(url);
  const proxyUrl = options.proxy || sysProxy.proxyUrl;
  const isAutoProxy = !options.proxy && sysProxy.autoDetected;

  const tmpPrefix = path.join(
    os.tmpdir(),
    `vp-http-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
  );
  const hdrFile = `${tmpPrefix}.hdr`;
  const outFile = `${tmpPrefix}.out`;
  const reqFile = options.bodyBuffer ? `${tmpPrefix}.req` : null;

  try {
    if (reqFile) {
      fs.writeFileSync(reqFile, options.bodyBuffer);
    }

    const args = [
      "-sS",
      "--compressed",
      "--max-time",
      String(maxTime),
      "-X",
      method,
      "-D",
      hdrFile,
      "-o",
      outFile,
      "-w",
      "%{url_effective}",
    ];
    if (followRedirects) args.push("-L");
    if (proxyUrl) args.push("--proxy", proxyUrl);

    const headerLines = [
      `User-Agent: ${cleanHeaderValue(options.userAgent) || DEFAULT_USER_AGENT}`,
      `Accept: ${ACCEPT}`,
      `Accept-Language: ${ACCEPT_LANGUAGE}`,
    ];
    if (options.cookie) headerLines.push(`Cookie: ${cleanHeaderValue(options.cookie)}`);
    if (options.referer) headerLines.push(`Referer: ${cleanHeaderValue(options.referer)}`);
    if (options.origin) headerLines.push(`Origin: ${cleanHeaderValue(options.origin)}`);
    if (options.contentType) {
      headerLines.push(`Content-Type: ${cleanHeaderValue(options.contentType)}`);
    }
    if (options.extraHeaders && typeof options.extraHeaders === "object") {
      for (const [k, v] of Object.entries(options.extraHeaders)) {
        if (v != null && v !== "") headerLines.push(`${k}: ${cleanHeaderValue(v)}`);
      }
    }
    // 禁用 curl 默认的 Expect: 100-continue，减少部分反代在 multipart POST 时的额外握手延迟。
    if (reqFile) headerLines.push("Expect:");

    for (const h of headerLines) args.push("-H", h);
    if (reqFile) args.push("--data-binary", `@${reqFile}`);
    args.push(url);

    let effectiveUrl = url;
    let curlErr = null;
    try {
      const res = await execFileAsync(curlPath, args, {
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        timeout: (options.timeoutMs || 30_000) + 4_000,
      });
      if (res.stdout && res.stdout.trim()) {
        effectiveUrl = res.stdout.trim();
      }
    } catch (error) {
      curlErr = error;
      if (error.stdout && String(error.stdout).trim()) {
        effectiveUrl = String(error.stdout).trim();
      }
    }

    const rawHeaders = fs.existsSync(hdrFile) ? fs.readFileSync(hdrFile, "utf8") : "";
    const body = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : "";
    const parsedHeaders = parseRawHttpHeaders(rawHeaders);

    if (curlErr) {
      const exitCode = Number(curlErr.code);
      if (isAutoProxy && !parsedHeaders.status && (exitCode === 5 || exitCode === 7)) {
        markAutoProxyUnreachable(proxyUrl);
        return requestWithCurl(url, { ...options, noSystemProxy: true }, curlPath);
      }

      const hasCompleteManualRedirect =
        !followRedirects &&
        [301, 302, 303, 307, 308].includes(parsedHeaders.status) &&
        Boolean(parsedHeaders.location);
      if (!hasCompleteManualRedirect) {
        const isHttps = /^https:/i.test(url);
        const isPreSendFailure =
          typeof curlErr.code === "string"
            ? !parsedHeaders.status && (curlErr.code === "ENOENT" || curlErr.code === "EACCES")
            : CURL_PRE_SEND_EXIT_CODES.has(exitCode) &&
              (!parsedHeaders.status ||
                (isHttps && Object.keys(parsedHeaders.headers).length === 0));
        const wrapped = new Error(
          cleanHeaderValue(curlErr.stderr) || curlErr.message || "curl 请求失败",
        );
        wrapped.preSendFailure = isPreSendFailure;
        wrapped.setCookies = parsedHeaders.setCookies;
        throw wrapped;
      }
    }

    if (!parsedHeaders.status) {
      const wrapped = new Error("curl 请求未收到有效 HTTP 响应");
      wrapped.preSendFailure = false;
      throw wrapped;
    }

    return {
      status: parsedHeaders.status,
      headers: parsedHeaders.headers,
      location: parsedHeaders.location,
      setCookies: parsedHeaders.setCookies,
      body,
      finalUrl: effectiveUrl || url,
      via: "curl",
    };
  } finally {
    for (const file of [hdrFile, outFile, reqFile]) {
      if (file) {
        try {
          fs.rmSync(file, { force: true });
        } catch {
          // ignore
        }
      }
    }
  }
}

async function requestWithFetch(url, options) {
  const method = String(options.method || "GET").toUpperCase();
  const followRedirects = options.followRedirects !== false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 30_000);
  try {
    const headers = {
      "User-Agent": cleanHeaderValue(options.userAgent) || DEFAULT_USER_AGENT,
      Accept: ACCEPT,
      "Accept-Language": ACCEPT_LANGUAGE,
      ...(options.cookie ? { Cookie: cleanHeaderValue(options.cookie) } : {}),
      ...(options.referer ? { Referer: cleanHeaderValue(options.referer) } : {}),
      ...(options.origin ? { Origin: cleanHeaderValue(options.origin) } : {}),
      ...(options.contentType ? { "Content-Type": cleanHeaderValue(options.contentType) } : {}),
      ...(options.extraHeaders || {}),
    };
    const response = await fetch(url, {
      method,
      headers,
      body: options.bodyBuffer || undefined,
      redirect: followRedirects ? "follow" : "manual",
      signal: controller.signal,
    });
    const setCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : response.headers.get("set-cookie")
          ? [response.headers.get("set-cookie")]
          : [];
    const headerMap = {};
    response.headers.forEach((value, key) => {
      headerMap[key.toLowerCase()] = value;
    });
    return {
      status: response.status,
      headers: headerMap,
      location: response.headers.get("location") || "",
      setCookies,
      body: await response.text(),
      finalUrl: response.url || url,
      via: "fetch",
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 发送支持 Cookie 追踪、手动重定向与二进制请求体的 HTTP 请求
 * （对需要 TLS 伪装的域名优先使用 curl_cffi，其余优先 curl.exe，遇 Cloudflare 403 自动切换，兜底 Node fetch）。
 */
export async function sendHttpRequest(url, options = {}) {
  if (typeof options.transport === "function") {
    return options.transport(url, options);
  }

  const method = String(options.method || "GET").toUpperCase();
  const cleanedCookie = options.cookie ? cleanHeaderValue(options.cookie) : undefined;
  const cleanedUa = options.userAgent ? cleanHeaderValue(options.userAgent) : undefined;
  const forceUserAgent = Boolean(
    cleanedUa && cleanedUa !== DEFAULT_USER_AGENT && /cf_clearance=/i.test(cleanedCookie || ""),
  );

  const tlsOptions = {
    method,
    followRedirects: options.followRedirects !== false,
    timeoutMs: options.timeoutMs || 30_000,
    cookie: cleanedCookie,
    referer: options.referer ? cleanHeaderValue(options.referer) : undefined,
    origin: options.origin ? cleanHeaderValue(options.origin) : undefined,
    contentType: options.contentType ? cleanHeaderValue(options.contentType) : undefined,
    userAgent: cleanedUa,
    forceUserAgent,
    accept: ACCEPT,
    acceptLanguage: ACCEPT_LANGUAGE,
    extraHeaders: options.extraHeaders,
    bodyBuffer: options.bodyBuffer,
  };

  if (!options.curlPath && hostPrefersTlsClient(url)) {
    try {
      const tlsRes = await requestWithTlsClient(url, tlsOptions);
      if (tlsRes) return tlsRes;
    } catch {
      // 回退至 curl / fetch
    }
  }

  const curlPath = options.curlPath || findCurl();
  let curlError = null;
  if (curlPath) {
    try {
      const res = await requestWithCurl(url, options, curlPath);
      if (
        !options.curlPath &&
        (isCloudflareChallengePage(res.body) || res.status === 403)
      ) {
        if (isCloudflareChallengePage(res.body)) {
          markHostRequiresTlsClient(url);
        }
        try {
          const tlsRes = await requestWithTlsClient(url, tlsOptions);
          if (tlsRes && tlsRes.status !== 403) return tlsRes;
        } catch {
          // 保留原响应由上层报错
        }
      }
      return res;
    } catch (error) {
      curlError = error;
      // 非幂等 POST 请求若已发出数据包后发生读取超时/断连，严禁自动重发第二次 POST 以免重复交题产生罚时
      if (method !== "GET" && method !== "HEAD" && !error.preSendFailure) {
        error.postAmbiguous = true;
        throw error;
      }
    }
  }
  try {
    return await requestWithFetch(url, options);
  } catch (error) {
    const detail = curlError
      ? `curl: ${curlError.message}; fetch: ${error.message}`
      : error.message;
    throw new Error(detail);
  }
}
