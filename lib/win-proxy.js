import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REG_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
const CACHE_TTL_MS = 15_000;
const UNREACHABLE_COOLDOWN_MS = 30_000;

let cachedConfig = null;
let cachedAt = 0;
let inflightRead = null;
const unreachableUntilByProxy = new Map();

function hasExplicitProxyEnv() {
  const keys = [
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
  ];
  return keys.some((k) => Boolean(String(process.env[k] || "").trim()));
}

export function isLoopbackOrLocalHost(hostname) {
  const host = String(hostname || "")
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  if (!host) return true;
  if (
    host === "localhost" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  ) {
    return true;
  }
  return false;
}

/**
 * 解析 `reg.exe query "HKCU\...\Internet Settings"` 的标准输出。
 */
export function parseWinInetRegistryOutput(stdout) {
  const text = String(stdout || "");
  let enabled = false;
  let server = "";
  let override = "";

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^(\S+)\s+REG_\S+\s+(.*)$/i);
    if (!m) continue;
    const name = m[1].toLowerCase();
    const val = m[2].trim();
    if (name === "proxyenable") {
      const num = val.startsWith("0x") ? Number.parseInt(val, 16) : Number.parseInt(val, 10);
      enabled = num === 1;
    } else if (name === "proxyserver") {
      server = val;
    } else if (name === "proxyoverride") {
      override = val;
    }
  }

  return { enabled, server, override };
}

function wildcardToRegExp(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

function matchesProxyOverride(urlObj, overrideStr) {
  if (!overrideStr) return false;
  const host = urlObj.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const hostPort = urlObj.port ? `${host}:${urlObj.port}` : host;
  const entries = String(overrideStr)
    .split(/[;,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const entry of entries) {
    if (entry.toLowerCase() === "<local>") {
      if (!host.includes(".")) return true;
      continue;
    }
    const re = wildcardToRegExp(entry);
    if (re.test(host) || re.test(hostPort)) {
      return true;
    }
  }
  return false;
}

function normalizeProxyEndpoint(rawEndpoint, defaultScheme = "http") {
  const clean = String(rawEndpoint || "").trim();
  if (!clean) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(clean)) {
    return clean;
  }
  return `${defaultScheme}://${clean}`;
}

/**
 * 根据目标 URL 与解析出的 WinINET 配置计算代理地址；若直连则返回 null。
 */
export function selectProxyForUrl(targetUrl, winInetConfig) {
  if (!winInetConfig || !winInetConfig.enabled || !winInetConfig.server) {
    return null;
  }
  let urlObj;
  try {
    urlObj = new URL(targetUrl);
  } catch {
    return null;
  }
  if (urlObj.protocol !== "http:" && urlObj.protocol !== "https:") {
    return null;
  }
  if (isLoopbackOrLocalHost(urlObj.hostname)) {
    return null;
  }
  if (matchesProxyOverride(urlObj, winInetConfig.override)) {
    return null;
  }

  const rawServer = String(winInetConfig.server).trim();
  if (!rawServer) return null;

  // 协议分流格式：`http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891`
  if (rawServer.includes("=")) {
    const byProto = new Map();
    for (const part of rawServer.split(";")) {
      const seg = part.trim();
      const eq = seg.indexOf("=");
      if (eq <= 0) continue;
      const proto = seg.slice(0, eq).trim().toLowerCase();
      const addr = seg.slice(eq + 1).trim();
      if (proto && addr) byProto.set(proto, addr);
    }
    const wanted = urlObj.protocol === "https:" ? "https" : "http";
    if (byProto.has(wanted)) {
      return normalizeProxyEndpoint(byProto.get(wanted), "http");
    }
    if (byProto.has("http")) {
      return normalizeProxyEndpoint(byProto.get("http"), "http");
    }
    if (byProto.has("socks") || byProto.has("socks5")) {
      return normalizeProxyEndpoint(byProto.get("socks5") || byProto.get("socks"), "socks5h");
    }
    return null;
  }

  return normalizeProxyEndpoint(rawServer, "http");
}

async function readWindowsSystemProxy() {
  if (process.platform !== "win32") {
    return { enabled: false, server: "", override: "" };
  }
  const now = Date.now();
  if (cachedConfig && now - cachedAt < CACHE_TTL_MS) {
    return cachedConfig;
  }
  if (inflightRead) return inflightRead;

  const regExe = process.env.SystemRoot
    ? `${process.env.SystemRoot}\\System32\\reg.exe`
    : "reg.exe";

  inflightRead = execFileAsync(regExe, ["query", REG_KEY], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 1500,
  })
    .then(({ stdout }) => {
      cachedConfig = parseWinInetRegistryOutput(stdout);
      cachedAt = Date.now();
      return cachedConfig;
    })
    .catch(() => {
      cachedConfig = { enabled: false, server: "", override: "" };
      cachedAt = Date.now();
      return cachedConfig;
    })
    .finally(() => {
      inflightRead = null;
    });

  return inflightRead;
}

export function markAutoProxyUnreachable(proxyUrl) {
  if (!proxyUrl) return;
  unreachableUntilByProxy.set(String(proxyUrl), Date.now() + UNREACHABLE_COOLDOWN_MS);
}

/**
 * 在纯 Windows 环境且未显式配置 HTTP(S)_PROXY 环境变量时，自动读取系统代理（如 Clash / v2rayN），
 * 确保 curl.exe / 原生客户端与浏览器的出口 IP 保持一致（避免 cf_clearance 因出口 IP 不一致失效）。
 */
export async function resolveSystemProxyForUrl(targetUrl) {
  if (
    process.platform !== "win32" ||
    process.env.VP_DISABLE_SYSTEM_PROXY === "1" ||
    hasExplicitProxyEnv()
  ) {
    return { proxyUrl: null, autoDetected: false };
  }
  let urlObj;
  try {
    urlObj = new URL(targetUrl);
  } catch {
    return { proxyUrl: null, autoDetected: false };
  }
  if (isLoopbackOrLocalHost(urlObj.hostname)) {
    return { proxyUrl: null, autoDetected: false };
  }

  const cfg = await readWindowsSystemProxy();
  const proxyUrl = selectProxyForUrl(targetUrl, cfg);
  if (!proxyUrl) {
    return { proxyUrl: null, autoDetected: false };
  }
  const deadUntil = unreachableUntilByProxy.get(proxyUrl) || 0;
  if (deadUntil > Date.now()) {
    return { proxyUrl: null, autoDetected: false };
  }
  return { proxyUrl, autoDetected: true };
}
