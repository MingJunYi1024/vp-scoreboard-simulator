import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Store } from "./lib/store.js";
import { parseRanklist } from "./lib/ranklist.js";
import { fetchCodeforces, parseHandles } from "./lib/detectors/codeforces.js";
import { cleanCookie, fetchCodeforcesHtml } from "./lib/detectors/cf-html.js";
import { fetchQoj, sanitizeQojCookie } from "./lib/detectors/qoj.js";
import { MISSING_COOKIE_IN_CURL_MESSAGE, extractCurlInfo } from "./lib/detectors/http.js";
import {
  fetchSubmitLanguages,
  getSubmitReadiness,
  submitSolution,
} from "./lib/submitters/index.js";
import {
  extractQojContestId,
  getCachedQojContestProblems,
} from "./lib/submitters/qoj.js";

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.dirname(__filename);
const PUBLIC_DIR = path.join(ROOT, "public");

/**
 * 读取 `--name value` 形式的命令行参数。
 * 后台守护程序用 `node server.js --port 5289 --log <file>` 启动，
 * 这样不必依赖环境变量（Windows 上大小写重复的环境变量会让部分启动方式报错）。
 */
function argValue(name) {
  const index = process.argv.indexOf(name);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  const prefixed = process.argv.find((arg) => arg.startsWith(`${name}=`));
  return prefixed ? prefixed.slice(name.length + 1) : null;
}

const LOG_FILE = argValue("--log") || process.env.VP_LOG_FILE || "";
if (LOG_FILE) {
  // 守护模式没有控制台，把日志同步落盘一份，方便排查。
  try {
    fs.mkdirSync(path.dirname(path.resolve(LOG_FILE)), { recursive: true });
    const logStream = fs.createWriteStream(path.resolve(LOG_FILE), { flags: "a" });
    const stamp = () => new Date().toISOString();
    const format = (value) =>
      typeof value === "string"
        ? value
        : value instanceof Error
          ? value.stack || value.message
          : JSON.stringify(value);
    const tee = (level, original) => (...args) => {
      try {
        logStream.write(`[${stamp()}] ${level} ${args.map(format).join(" ")}\n`);
      } catch {
        // 写日志失败不影响主流程
      }
      original.apply(console, args);
    };
    console.log = tee("INFO", console.log.bind(console));
    console.warn = tee("WARN", console.warn.bind(console));
    console.error = tee("ERROR", console.error.bind(console));
  } catch (error) {
    console.error("日志文件初始化失败：", error.message);
  }
}

const PORT = Number(argValue("--port")) || Number(process.env.PORT) || 5289;
const HOST = argValue("--host") || process.env.HOST || "0.0.0.0";
const APP_VERSION = "1.0.0";
const MAX_BODY = 60 * 1024 * 1024;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// 投屏大屏榜的友好地址（同一个页面，方便直接输入或做成桌面快捷方式）。
const PAGE_ALIASES = new Map([
  ["/bigscreen", "/bigscreen.html"],
  ["/big-screen", "/bigscreen.html"],
  ["/screen", "/bigscreen.html"],
]);

const store = new Store(ROOT).init();
const sseClients = new Set();
const pollLocks = { cf: false, qoj: false };
const manualPending = new Set();
store._polling = pollLocks;
let schedulerBusy = false;

function nowIso() {
  return new Date().toISOString();
}

function parseSourceConfig(source, draft = {}) {
  const saved =
    source === "cf" ? store.session?.settings.codeforces : store.session?.settings.qoj;
  if (!saved) throw new Error("会话尚未初始化。");
  const merged = { ...saved, ...(draft || {}) };

  const draftUrlInfo = extractCurlInfo(draft?.contestUrl || "");
  const draftCookieRaw =
    draft?.cookie && !String(draft.cookie).startsWith("•") ? String(draft.cookie) : "";
  const draftCookieInfo = extractCurlInfo(draftCookieRaw);

  if (draftCookieInfo.isCommandSnippet && !draftCookieInfo.cookie) {
    throw new Error(MISSING_COOKIE_IN_CURL_MESSAGE);
  }

  const curlInfo = extractCurlInfo(`${draft?.contestUrl || ""}\n${draftCookieRaw}`);
  if (draftUrlInfo.isCommandSnippet && draftUrlInfo.url) {
    merged.contestUrl = draftUrlInfo.url;
  } else if (!merged.contestUrl && curlInfo.url) {
    merged.contestUrl = curlInfo.url;
  }
  if (curlInfo.userAgent) {
    merged.userAgent = curlInfo.userAgent;
  }

  if (source === "cf") {
    if (!draft.cookie || String(draft.cookie).startsWith("•")) merged.cookie = saved.cookie;
    if (draft.clearCookie) merged.cookie = "";
    if (curlInfo.cookie) merged.cookie = curlInfo.cookie;
    merged.cookie = cleanCookie(merged.cookie);
    if (!draft.apiKey || String(draft.apiKey).startsWith("•")) merged.apiKey = saved.apiKey;
    if (!draft.apiSecret || String(draft.apiSecret).startsWith("•")) {
      merged.apiSecret = saved.apiSecret;
    }
    if (draft.clearApiKey) merged.apiKey = "";
    if (draft.clearApiSecret) merged.apiSecret = "";
    merged.enabled = Boolean(merged.enabled);
    merged.mode = merged.mode === "api" ? "api" : "html";
    merged.contestUrl = String(merged.contestUrl || "").trim();
    merged.cookie = String(merged.cookie || "").trim();
    merged.userAgent = String(merged.userAgent || "").trim();
    merged.contestId = String(merged.contestId || "").trim();
    merged.groupCode = String(merged.groupCode || "").trim();
    merged.handles = String(merged.handles || "").trim();
    merged.apiKey = String(merged.apiKey || "").trim();
    merged.apiSecret = String(merged.apiSecret || "").trim();
    merged.problemMap = String(merged.problemMap || "");
    merged.pollSeconds = Math.min(300, Math.max(2, Number(merged.pollSeconds) || 4));
    merged.asManager = Boolean(merged.asManager);
  } else {
    if (!draft.cookie || String(draft.cookie).startsWith("•")) merged.cookie = saved.cookie;
    if (draft.clearCookie) merged.cookie = "";
    if (curlInfo.cookie) merged.cookie = curlInfo.cookie;
    merged.cookie = sanitizeQojCookie(merged.cookie);
    merged.enabled = Boolean(merged.enabled);
    merged.contestUrl = String(merged.contestUrl || "").trim();
    merged.username = String(merged.username || "").trim();
    merged.userId = String(merged.userId || "").trim();
    merged.submissionsUrl = String(merged.submissionsUrl || "").trim();
    merged.userAgent = String(merged.userAgent || "").trim();
    merged.problemMap = String(merged.problemMap || "");
    merged.pollSeconds = Math.min(300, Math.max(2, Number(merged.pollSeconds) || 4));
    merged.startAtMs = merged.startAtMs == null ? null : Number(merged.startAtMs);
  }
  return merged;
}

function hasDirectSubmissionsFor(source) {
  return Boolean(
    store.session?.submissions?.some(
      (s) => s.source === source && s.directSubmitted && s.externalKey,
    ),
  );
}

function sourceHasConfig(source, cfg) {
  if (source === "cf") {
    if (cfg.mode === "api") {
      return Boolean(cfg.contestId && cfg.apiKey && cfg.apiSecret && parseHandles(cfg.handles).length);
    }
    // 网页模式默认免 Cookie：公开比赛和多数 Group 都能直接读取 /status；
    // 若存在本会话直接提交的记录，即使未填 handle 也可按提交 ID 追踪评测状态。
    return Boolean(
      cfg.contestUrl && (parseHandles(cfg.handles).length || hasDirectSubmissionsFor("cf")),
    );
  }
  // QOJ 必须携带登录 Cookie；用户名可留空，程序会尝试从登录页导航自动识别。
  return Boolean(cfg.cookie && (cfg.contestUrl || cfg.submissionsUrl || cfg.userId));
}

function effectivePollSeconds(source, cfg) {
  const value = Math.max(2, Number(cfg.pollSeconds) || 4);
  // 官方 API 有“每 2 秒最多一次”的限制，且多 handle 会串行请求。
  if (source === "cf" && cfg.mode === "api") {
    return Math.max(value, 15 * Math.max(1, parseHandles(cfg.handles).length));
  }
  return value;
}

function detectionContext(source, cfg, now = Date.now()) {
  if (!store.ranklist || !store.session) throw new Error("尚未导入榜单。");
  const firstStarted = store.session.clock.firstStartedAt;
  let startAtMs = null;
  if (source === "cf") {
    startAtMs = firstStarted;
  } else {
    startAtMs = Number(cfg.startAtMs) || Number(firstStarted) || null;
    if (!cfg.startAtMs && firstStarted) {
      store.session.settings.qoj.startAtMs = firstStarted;
      store.touch();
    }
  }
  const prefix = `${source}:`;
  const knownDirectIds = new Set();
  const knownDirectProblemById = new Map();
  for (const s of store.session.submissions) {
    if (
      s.source === source &&
      s.directSubmitted &&
      String(s.externalKey || "").startsWith(prefix)
    ) {
      const extId = String(s.externalKey).slice(prefix.length);
      knownDirectIds.add(extId);
      if (s.problem) {
        knownDirectProblemById.set(extId, String(s.problem).toUpperCase());
      }
    }
  }
  const pendingDirectIds = new Set(
    store.session.submissions
      .filter(
        (s) =>
          s.source === source &&
          s.directSubmitted &&
          s.pending &&
          String(s.externalKey || "").startsWith(prefix),
      )
      .map((s) => String(s.externalKey).slice(prefix.length)),
  );
  const extraQojProblemMap =
    source === "qoj"
      ? getCachedQojContestProblems(extractQojContestId(cfg, store.ranklist.problems))
      : null;

  return {
    now,
    startAtMs,
    currentElapsedMs: store.getElapsed(now),
    durationMs: store.ranklist.contest.durationMs,
    contestStartAtMs: Date.parse(store.ranklist.contest.startAt || "") || null,
    problems: store.ranklist.problems,
    firstStartedAt: firstStarted,
    knownDirectIds,
    knownDirectProblemById,
    pendingDirectIds,
    extraQojProblemMap,
  };
}

function sanitizeDetectorResult(result) {
  return {
    count: result.submissions.length,
    sample: result.submissions.slice(0, 10).map((s) => ({
      problem: s.problem,
      verdict: s.verdict,
      pending: s.pending,
      contestTimeMs: s.contestTimeMs,
      createdAtMs: s.createdAtMs,
      handle: s.handle,
      url: s.url,
    })),
    warnings: (result.warnings || []).slice(0, 12),
    diagnostics: result.diagnostics || {},
  };
}

async function runDetector(source, options = {}) {
  const { manual = false, dryRun = false, draft = null, now = Date.now(), waitForLock = false } =
    options;
  const lockKey = source;
  if (pollLocks[lockKey]) {
    if (!waitForLock) {
      return { ok: false, error: "该检测器正在同步中，请稍候。" };
    }
    const deadline = Date.now() + 20_000;
    while (pollLocks[lockKey] && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (pollLocks[lockKey]) {
      return { ok: false, error: "该检测器正在同步中，请稍候再试。" };
    }
  }
  if (!store.ranklist || !store.session) return { ok: false, error: "尚未导入榜单。" };
  const cfg = parseSourceConfig(source, draft || {});
  const context = detectionContext(source, cfg, now);
  const sessionId = store.session.id;

  if (!dryRun) {
    if (store.getPhase(now) === "ready" || !store.session.clock.firstStartedAt) {
      return { ok: false, error: "VP 尚未开始，开始后再自动检测。" };
    }
    store.session.detectors[source].lastAttemptAt = now;
    store.touch();
    store.saveSession();
  }
  pollLocks[lockKey] = true;
  try {
    let result;
    if (source === "cf") {
      result =
        cfg.mode === "api"
          ? await fetchCodeforces(cfg, context, { dryRun })
          : await fetchCodeforcesHtml(cfg, context);
    } else {
      result = await fetchQoj(cfg, context, { dryRun, allowNoStart: dryRun, now });
    }

    if (dryRun) {
      return {
        ok: true,
        source,
        ...sanitizeDetectorResult(result),
      };
    }

    if (!store.session || store.session.id !== sessionId) {
      return { ok: false, source, error: "VP 会话已切换，本次同步结果已丢弃。" };
    }

    const existingMap = new Map(
      store.session.submissions
        .filter((s) => s.externalKey)
        .map((s) => [s.externalKey, s]),
    );
    const ignored = new Set(store.session.ignoredExternalKeys);
    const newIds = [];
    const updatedIds = [];
    for (const candidate of result.submissions) {
      if (!candidate.externalKey || ignored.has(candidate.externalKey)) continue;
      const existing = existingMap.get(candidate.externalKey);
      if (existing) {
        if (
          existing.verdict !== candidate.verdict ||
          existing.pending !== candidate.pending ||
          existing.accepted !== candidate.accepted
        ) {
          const updated = store.addSubmission({ ...candidate, id: existing.id });
          updatedIds.push(updated.id);
        }
      } else {
        const stored = store.addSubmission(candidate);
        newIds.push(stored.id);
      }
    }

    if (
      source === "qoj" &&
      result.diagnostics?.viewer &&
      (!store.session.settings.qoj.username ||
        String(store.session.settings.qoj.username).trim().toLowerCase() === "qingyu")
    ) {
      store.session.settings.qoj.username = result.diagnostics.viewer;
    }

    const detector = store.session.detectors[source];
    detector.lastSuccessAt = now;
    detector.lastError = null;
    detector.lastWarnings = (result.warnings || []).slice(0, 10);
    detector.lastCount = result.submissions.length;
    detector.lastNew = newIds.length;
    store.touch();
    store.saveSession();
    if (newIds.length > 0) {
      console.log(
        `[${source}] 新增 ${newIds.length} 条提交，当前共 ${store.session.submissions.length} 条。`,
      );
    }
    broadcastState({ newSubmissionIds: [...newIds, ...updatedIds] });
    return {
      ok: true,
      source,
      newCount: newIds.length,
      updatedCount: updatedIds.length,
      ...sanitizeDetectorResult(result),
      ingest: true,
    };
  } catch (error) {
    const message = error?.message || String(error);
    if (!dryRun && store.session?.id === sessionId) {
      const detector = store.session.detectors[source];
      detector.lastError = message;
      detector.lastWarnings = [];
      detector.lastAttemptAt = now;
      detector.lastNew = 0;
      store.touch();
      store.saveSession();
      broadcastState();
      console.warn(`[${source}] 同步失败：${message}`);
    }
    return { ok: false, source, error: message };
  } finally {
    pollLocks[lockKey] = false;
  }
}

async function schedulerTick() {
  if (schedulerBusy) return;
  schedulerBusy = true;
  try {
    if (!store.session || !store.ranklist) return;
    if (!store.session.clock.firstStartedAt) return;
    const phase = store.getPhase();
    if (phase === "ready") return;
    const autoPoll = Boolean(store.session.settings.autoPoll);
    const now = Date.now();
    const sources = [];
    for (const source of ["cf", "qoj"]) {
      const cfgKey = source === "cf" ? "codeforces" : "qoj";
      const cfg = store.session.settings[cfgKey];
      const hasDirectPending = store.session.submissions.some(
        (s) => s.source === source && s.pending && s.directSubmitted,
      );
      const hasAnyPending = store.session.submissions.some(
        (s) => s.source === source && s.pending,
      );
      if (!hasDirectPending) {
        if (!autoPoll || phase === "finished" || !cfg.enabled) continue;
      }
      if (!sourceHasConfig(source, cfg)) continue;
      if (manualPending.has(source)) continue;
      if (pollLocks[source]) continue;
      const last = Number(store.session.detectors[source].lastAttemptAt) || 0;
      const baseIntervalMs = effectivePollSeconds(source, cfg) * 1000;
      const intervalMs =
        hasAnyPending && !(source === "cf" && cfg.mode === "api")
          ? Math.min(baseIntervalMs, 2500)
          : baseIntervalMs;
      if (now - last < intervalMs) continue;
      sources.push(source);
    }
    await Promise.all(
      sources.map((source) =>
        runDetector(source, { manual: false, now }).catch((error) => {
          console.error(`[${source}] scheduler error`, error);
        }),
      ),
    );
  } finally {
    schedulerBusy = false;
  }
}

function publicLightState(now = Date.now(), extra = {}) {
  if (!store.session || !store.ranklist) {
    return {
      serverNow: now,
      session: null,
      team: null,
      settings: null,
      submissions: [],
      detectors: null,
      ignoredCount: 0,
      ranklist: null,
      ...extra,
    };
  }
  const freeze = store.freezeInfo(now);
  return {
    serverNow: now,
    session: {
      ...store.getPublicSession(now),
      ...freeze,
    },
    team: store.session.team,
    settings: store.getPublicSettings(),
    submissions: store.session.submissions,
    detectors: store.getDetectorStatus(),
    ignoredCount: store.session.ignoredExternalKeys.length,
    ...extra,
  };
}

function publicFullState(now = Date.now()) {
  return {
    ...publicLightState(now),
    appVersion: APP_VERSION,
    ranklist: store.ranklist,
    limits: {
      maxSubmissionRecords: 5000,
    },
  };
}

function broadcast(event, payload) {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(data);
    } catch {
      sseClients.delete(client);
    }
  }
}

function broadcastState(extra = {}) {
  if (sseClients.size === 0) return;
  broadcast("state", publicLightState(Date.now(), extra));
}

function broadcastTick(now = Date.now()) {
  if (sseClients.size === 0) return;
  if (!store.session) {
    broadcast("tick", { serverNow: now, session: null });
    return;
  }
  const freeze = store.freezeInfo(now);
  broadcast("tick", {
    serverNow: now,
    session: {
      status: store.session.clock.status,
      phase: store.getPhase(now),
      elapsedMs: store.getElapsed(now),
      durationMs: store.session.clock.durationMs,
      freezeMs: freeze.freezeMs,
      freezeStartMs: freeze.freezeStartMs,
      freezeActive: freeze.freezeActive,
      freezeEndsInMs: freeze.freezeEndsInMs,
      remainingMs: Math.max(0, store.session.clock.durationMs - store.getElapsed(now)),
      revision: store.session.revision,
    },
  });
}

function sendJson(req, res, status, object, extraHeaders = {}) {
  let body = Buffer.from(JSON.stringify(object));
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  };
  const acceptsGzip = /\bgzip\b/i.test(req.headers["accept-encoding"] || "");
  if (acceptsGzip && body.length > 16 * 1024) {
    body = zlib.gzipSync(body);
    headers["Content-Encoding"] = "gzip";
    headers.Vary = "Accept-Encoding";
  }
  headers["Content-Length"] = body.length;
  res.writeHead(status, headers);
  res.end(body);
}

function sendError(res, status, message) {
  const body = Buffer.from(JSON.stringify({ error: message }));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": body.length,
  });
  res.end(body);
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("请求内容过大。"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const body = await readBody(req);
  if (body.length === 0) return {};
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new Error("请求 JSON 格式不正确。");
  }
}

function requireSession() {
  if (!store.session || !store.ranklist) throw new Error("尚未导入榜单。");
}

function safeStaticPath(urlPath) {
  const decoded = decodeURIComponent(urlPath.split("?")[0]);
  const normalized = path.normalize(decoded).replace(/^([/\\])+/, "");
  const full = path.join(PUBLIC_DIR, normalized);
  if (!full.startsWith(PUBLIC_DIR + path.sep) && full !== PUBLIC_DIR) return null;
  return full;
}

function serveStatic(req, res, urlPath) {
  let rel = urlPath === "/" ? "/index.html" : urlPath;
  // 允许 /bigscreen、/bigscreen/ 这类不带扩展名的友好地址。
  const alias = PAGE_ALIASES.get(rel.replace(/\/+$/, ""));
  if (alias) rel = alias;
  const full = safeStaticPath(rel);
  if (!full) {
    sendError(res, 400, "非法路径。");
    return;
  }
  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    sendError(res, 404, "页面不存在。");
    return;
  }
  if (!stat.isFile()) {
    sendError(res, 404, "页面不存在。");
    return;
  }
  const ext = path.extname(full).toLowerCase();
  const type = MIME[ext] || "application/octet-stream";
  const headers = {
    "Content-Type": type,
    "Content-Length": stat.size,
    "Cache-Control": "no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  };
  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(full).pipe(res);
}

function openBrowser(url) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // 打不开浏览器不是致命错误，终端里仍会打印地址。
  }
}

async function handleApi(req, res, pathname, parsedUrl) {
  if (pathname === "/api/health" && req.method === "GET") {
    sendJson(req, res, 200, {
      ok: true,
      app: "VP Scoreboard Simulator",
      version: APP_VERSION,
      hasRanklist: Boolean(store.ranklist),
      hasSession: Boolean(store.session),
      phase: store.session ? store.getPhase() : "ready",
      serverNow: Date.now(),
    });
    return true;
  }

  if (pathname === "/api/state" && req.method === "GET") {
    sendJson(req, res, 200, publicFullState());
    return true;
  }

  // 轻量对时接口：只返回时钟，不携带榜单。前端在页面从后台恢复、
  // SSE 静默过久或手动刷新时调用，用于把本地外推的时钟拉回服务端权威值。
  if (pathname === "/api/clock" && req.method === "GET") {
    const now = Date.now();
    if (!store.session) {
      sendJson(req, res, 200, { serverNow: now, session: null });
      return true;
    }
    const freeze = store.freezeInfo(now);
    sendJson(req, res, 200, {
      serverNow: now,
      session: {
        status: store.session.clock.status,
        phase: store.getPhase(now),
        elapsedMs: store.getElapsed(now),
        durationMs: store.session.clock.durationMs,
        freezeMs: freeze.freezeMs,
        freezeStartMs: freeze.freezeStartMs,
        freezeActive: freeze.freezeActive,
        freezeEndsInMs: freeze.freezeEndsInMs,
        remainingMs: Math.max(0, store.session.clock.durationMs - store.getElapsed(now)),
        firstStartedAt: store.session.clock.firstStartedAt,
        revision: store.session.revision,
      },
    });
    return true;
  }

  if (pathname === "/api/stream" && req.method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    });
    res.write("retry: 1500\n\n");
    sseClients.add(res);
    res.write(
      `event: hello\ndata: ${JSON.stringify({
        serverNow: Date.now(),
        version: APP_VERSION,
      })}\n\n`,
    );
    const heartbeat = setInterval(() => {
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 15_000);
    req.on("close", () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
    return true;
  }

  if (pathname === "/api/ranklist/import" && req.method === "POST") {
    const raw = await readBody(req);
    if (!raw.length) throw new Error("上传的榜单为空。");
    let fileName = "imported.srk.json";
    const headerName = req.headers["x-file-name"];
    if (typeof headerName === "string" && headerName) {
      try {
        fileName = decodeURIComponent(headerName);
      } catch {
        fileName = headerName;
      }
    }
    const ranklist = parseRanklist(raw, { sourceName: fileName });
    store.replaceRanklist(ranklist);
    broadcast("reload", { reason: "ranklist-imported" });
    broadcastState();
    sendJson(req, res, 200, { ok: true, stats: ranklist.stats, title: ranklist.contest.title });
    return true;
  }

  if (pathname === "/api/ranklist/sample" && req.method === "POST") {
    const sample = store.findSampleRanklist();
    if (!sample) throw new Error("程序目录下没有找到 .srk.json 示例榜单。");
    const ranklist = parseRanklist(fs.readFileSync(sample, "utf8"), {
      sourceName: path.basename(sample),
    });
    store.replaceRanklist(ranklist);
    broadcast("reload", { reason: "sample-imported" });
    broadcastState();
    sendJson(req, res, 200, { ok: true, stats: ranklist.stats, title: ranklist.contest.title });
    return true;
  }

  if (pathname === "/api/session/start" && req.method === "POST") {
    requireSession();
    store.start(Date.now());
    broadcastState();
    sendJson(req, res, 200, { ok: true, session: store.getPublicSession() });
    return true;
  }

  if (pathname === "/api/session/pause" && req.method === "POST") {
    requireSession();
    store.pause(Date.now());
    broadcastState();
    sendJson(req, res, 200, { ok: true, session: store.getPublicSession() });
    return true;
  }

  if (pathname === "/api/session/seek" && req.method === "POST") {
    requireSession();
    const body = await readJson(req);
    if (!Number.isFinite(Number(body.elapsedMs))) throw new Error("elapsedMs 无效。");
    store.seek(Number(body.elapsedMs), Date.now());
    broadcastState();
    sendJson(req, res, 200, { ok: true, session: store.getPublicSession() });
    return true;
  }

  if (pathname === "/api/session/reset" && req.method === "POST") {
    requireSession();
    const body = await readJson(req);
    store.reset(Date.now(), {
      keepTeam: body.keepTeam !== false,
      keepSettings: body.keepSettings !== false,
    });
    broadcastState();
    sendJson(req, res, 200, { ok: true, session: store.getPublicSession() });
    return true;
  }

  if (pathname === "/api/settings" && (req.method === "PATCH" || req.method === "POST")) {
    requireSession();
    const body = await readJson(req);
    store.updateSettings(body);
    const touchedSources = [];
    if (body.codeforces) touchedSources.push("cf");
    if (body.qoj) touchedSources.push("qoj");
    if (touchedSources.length > 0) {
      for (const source of touchedSources) {
        store.session.detectors[source].lastAttemptAt = null;
        store.session.detectors[source].lastError = null;
      }
      store.touch();
      store.saveSession();
    }
    broadcastState();
    sendJson(req, res, 200, {
      ok: true,
      settings: store.getPublicSettings(),
      team: store.session.team,
    });
    return true;
  }

  if (pathname === "/api/submissions/manual" && req.method === "POST") {
    requireSession();
    const body = await readJson(req);
    const alias = String(body.problem || "").trim().toUpperCase();
    const index = store.ranklist.problems.findIndex((p) => p.alias === alias);
    if (index < 0) throw new Error("请选择有效的题目。");
    const verdict = String(body.verdict || "AC").trim().toUpperCase();
    const allowed = new Set(["AC", "WA", "TLE", "RTE", "MLE", "CE", "OLE", "PE", "FAIL", "SKIPPED"]);
    if (!allowed.has(verdict)) throw new Error("不支持的手动评测结果。");
    const accepted = verdict === "AC";
    let attemptNo = null;
    let extraFails = 0;
    if (accepted) {
      attemptNo = Math.max(1, Math.floor(Number(body.attemptNo) || 1));
      const existingAttempts = store.session.submissions.filter(
        (s) => s.problemIndex === index,
      ).length;
      extraFails = Math.max(0, attemptNo - 1 - existingAttempts);
    }
    let contestTimeMs = Number(body.contestTimeMs);
    if (!Number.isFinite(contestTimeMs)) contestTimeMs = store.getElapsed();
    contestTimeMs = Math.max(
      0,
      Math.min(store.session.clock.durationMs, Math.round(contestTimeMs)),
    );
    const submission = store.addSubmission({
      source: "manual",
      externalKey: "",
      problem: alias,
      problemIndex: index,
      problemRaw: alias,
      verdict,
      rawVerdict: "手动补录",
      accepted,
      pending: false,
      contestTimeMs,
      createdAtMs: Date.now(),
      manual: true,
      attemptNo,
      extraFails,
    });
    broadcastState({ newSubmissionIds: [submission.id] });
    sendJson(req, res, 200, { ok: true, submission });
    return true;
  }

  if (pathname === "/api/submit/info" && req.method === "GET") {
    if (!store.session || !store.ranklist) {
      sendJson(req, res, 200, {
        ok: true,
        hasSession: false,
        readiness: null,
        problems: [],
      });
      return true;
    }
    const now = Date.now();
    sendJson(req, res, 200, {
      ok: true,
      hasSession: true,
      contestTitle: store.ranklist.contest.title,
      scoreboardMode: store.session.settings.scoreboardMode,
      phase: store.getPhase(now),
      elapsedMs: store.getElapsed(now),
      durationMs: store.session.clock.durationMs,
      teamName: store.session.team.name,
      readiness: getSubmitReadiness(store.session.settings, store.ranklist),
      problems: store.ranklist.problems.map((p) => ({
        alias: p.alias,
        title: p.title,
        index: p.index,
        qojId: p.qojId || "",
      })),
    });
    return true;
  }

  if (pathname === "/api/submit/languages" && req.method === "GET") {
    requireSession();
    const source = parsedUrl?.searchParams.get("source") === "cf" ? "cf" : "qoj";
    const problemAlias = String(parsedUrl?.searchParams.get("problem") || "")
      .trim()
      .toUpperCase();
    const result = await fetchSubmitLanguages({
      source,
      settings: store.session.settings,
      ranklist: store.ranklist,
      problemAlias,
    });
    if (result.viewerHandle) {
      let updated = false;
      if (
        source === "qoj" &&
        (!store.session.settings.qoj.username ||
          String(store.session.settings.qoj.username).trim().toLowerCase() === "qingyu")
      ) {
        store.session.settings.qoj.username = result.viewerHandle;
        updated = true;
      } else if (
        source === "cf" &&
        parseHandles(store.session.settings.codeforces.handles).length === 0
      ) {
        store.session.settings.codeforces.handles = result.viewerHandle;
        updated = true;
      }
      if (updated) {
        store.touch();
        store.saveSession();
        broadcastState();
      }
    }
    sendJson(req, res, 200, { ok: true, source, ...result });
    return true;
  }

  if (pathname === "/api/submit" && req.method === "POST") {
    requireSession();
    const body = await readJson(req);
    const code = typeof body.code === "string" ? body.code : "";
    if (!code.trim()) throw new Error("提交代码不能为空。");
    if (code.length > 512 * 1024) throw new Error("提交代码过大（超过 512 KB）。");

    const nowBefore = Date.now();
    const phase = store.getPhase(nowBefore);
    if (phase === "finished") {
      throw new Error("当前 VP 已结束（比赛时间已耗尽）。如需继续测试交题，请先调整比赛进度或重置会话。");
    }
    let autoStarted = false;
    if (phase === "ready") {
      if (body.autoStart === false) {
        throw new Error("VP 尚未开始，请先开始计时后再提交代码（或允许交题时自动开始）。");
      }
      store.start(nowBefore);
      autoStarted = true;
    }

    const submittedWallMs = Date.now();
    const submittedElapsedMs = store.getElapsed(submittedWallMs);

    const remote = await submitSolution({
      source: body.source,
      problem: body.problem,
      language: body.language,
      code,
      fileName: typeof body.fileName === "string" ? body.fileName : "",
      settings: store.session.settings,
      ranklist: store.ranklist,
    });

    if (remote.source === "qoj") {
      if (
        remote.viewerHandle &&
        (!store.session.settings.qoj.username ||
          String(store.session.settings.qoj.username).trim().toLowerCase() === "qingyu")
      ) {
        store.session.settings.qoj.username = remote.viewerHandle;
      }
      if (!store.session.settings.qoj.startAtMs) {
        store.session.settings.qoj.startAtMs =
          store.session.clock.firstStartedAt || submittedWallMs;
      }
    } else if (remote.source === "cf") {
      if (
        remote.viewerHandle &&
        parseHandles(store.session.settings.codeforces.handles).length === 0
      ) {
        store.session.settings.codeforces.handles = remote.viewerHandle;
      }
    }

    const problemObj = store.ranklist.problems.find((p) => p.alias === remote.problem);
    const langLabel = remote.languageLabel || remote.language || "";
    const submission = store.addSubmission({
      source: remote.source,
      externalKey: `${remote.source}:${remote.submissionId}`,
      problem: problemObj ? problemObj.alias : remote.problem,
      problemIndex: problemObj ? problemObj.index : 0,
      problemRaw: remote.remoteProblem || remote.problem,
      verdict: "PENDING",
      rawVerdict: langLabel ? `已提交 · ${langLabel}` : "已提交 · 等待评测",
      accepted: false,
      pending: true,
      contestTimeMs: submittedElapsedMs,
      createdAtMs: submittedWallMs,
      handle: remote.viewerHandle || "",
      url: remote.submissionUrl || "",
      manual: false,
      directSubmitted: true,
      language: langLabel,
    });

    store.touch();
    store.saveSession();
    broadcastState({ newSubmissionIds: [submission.id] });

    setTimeout(() => {
      runDetector(remote.source, { manual: false }).catch((err) => {
        console.warn(`[${remote.source}] post-submit poll failed:`, err?.message || err);
      });
    }, 1500).unref?.();

    sendJson(req, res, 200, {
      ok: true,
      autoStarted,
      submission,
      remote,
    });
    return true;
  }

  const subMatch = pathname.match(/^\/api\/submissions\/([^/]+)$/);
  if (subMatch && req.method === "GET") {
    requireSession();
    const id = decodeURIComponent(subMatch[1]);
    const submission = store.session.submissions.find(
      (s) => s.id === id || s.externalKey === id,
    );
    if (!submission) {
      sendError(res, 404, "提交记录不存在。");
      return true;
    }
    sendJson(req, res, 200, {
      ok: true,
      submission,
      detectorError: store.session.detectors[submission.source]?.lastError || null,
    });
    return true;
  }

  if (subMatch && req.method === "DELETE") {
    requireSession();
    const id = decodeURIComponent(subMatch[1]);
    const removed = store.deleteSubmission(id);
    if (!removed) {
      sendError(res, 404, "提交记录不存在。");
      return true;
    }
    broadcastState();
    sendJson(req, res, 200, { ok: true, removed });
    return true;
  }

  if (pathname === "/api/submissions/ignored/clear" && req.method === "POST") {
    requireSession();
    store.clearIgnored();
    broadcastState();
    sendJson(req, res, 200, { ok: true });
    return true;
  }

  if (pathname === "/api/detectors/poll" && req.method === "POST") {
    requireSession();
    const body = await readJson(req);
    const source = body.source === "qoj" ? "qoj" : "cf";
    manualPending.add(source);
    let result;
    try {
      result = await runDetector(source, { manual: true, waitForLock: true });
    } finally {
      manualPending.delete(source);
    }
    sendJson(req, res, 200, result);
    return true;
  }

  if (pathname === "/api/detectors/test" && req.method === "POST") {
    requireSession();
    const body = await readJson(req);
    const source = body.source === "qoj" ? "qoj" : "cf";
    manualPending.add(source);
    let result;
    try {
      result = await runDetector(source, {
        dryRun: true,
        waitForLock: true,
        draft: body.config && typeof body.config === "object" ? body.config : {},
      });
    } finally {
      manualPending.delete(source);
    }
    sendJson(req, res, 200, result);
    return true;
  }

  if (pathname === "/api/export" && req.method === "GET") {
    requireSession();
    const settings = store.getPublicSettings();
    const data = {
      app: "VP Scoreboard Simulator",
      version: APP_VERSION,
      exportedAt: nowIso(),
      ranklist: {
        title: store.ranklist.contest.title,
        sourceName: store.ranklist.sourceName,
        importedAt: store.ranklist.importedAt,
      },
      session: store.getPublicSession(),
      team: store.session.team,
      settings,
      submissions: store.session.submissions,
    };
    const body = Buffer.from(JSON.stringify(data, null, 2));
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="vp-session-${new Date()
        .toISOString()
        .slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
      "Content-Length": body.length,
    });
    res.end(body);
    return true;
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    const parsed = new URL(req.url || "/", `http://${req.headers.host || "0.0.0.0"}`);
    const pathname = parsed.pathname;
    if (pathname.startsWith("/api/")) {
      const handled = await handleApi(req, res, pathname, parsed);
      if (!handled) sendError(res, 404, "API 不存在。");
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendError(res, 405, "Method Not Allowed");
      return;
    }
    serveStatic(req, res, pathname);
  } catch (error) {
    console.error("[http]", error);
    if (!res.headersSent) sendError(res, 400, error.message || "请求处理失败。");
    else res.end();
  }
});

setInterval(() => {
  try {
    if (!store.session) return;
    const now = Date.now();
    if (store.syncClock(now)) {
      store.saveSession(true);
      broadcastState();
    } else {
      broadcastTick(now);
    }
  } catch (error) {
    console.error("[tick]", error);
  }
}, 1000).unref?.();

setInterval(() => {
  schedulerTick().catch((error) => console.error("[scheduler]", error));
}, 2000).unref?.();

const shutdown = () => {
  try {
    if (store.session) {
      store.syncClock();
      store.saveSession(true);
    }
  } finally {
    process.exit(0);
  }
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("uncaughtException", (error) => {
  console.error("[uncaught]", error);
});
process.on("unhandledRejection", (error) => {
  console.error("[unhandled]", error);
});

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log("");
  console.log("  VP 跟榜模拟器已启动");
  console.log(`  ${url}`);
  console.log(
    store.ranklist
      ? `  当前榜单：${store.ranklist.contest.title}（${store.ranklist.teams.length} 队 / ${store.ranklist.problems.length} 题）`
      : "  等待导入榜单。",
  );
  console.log("  关闭此窗口即停止服务；数据已落盘，下次打开会继续。");
  console.log("");
  if (process.argv.includes("--open")) openBrowser(url);
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`端口 ${PORT} 已被占用。请关闭旧的 VP 模拟器窗口，或设置环境变量 PORT=其他端口。`);
  } else {
    console.error("[server]", error);
  }
  process.exit(1);
});
