import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { parseRanklist, isValidRanklist } from "./ranklist.js";
import { MISSING_COOKIE_IN_CURL_MESSAGE, extractCurlInfo } from "./detectors/http.js";
import { cleanCookie } from "./detectors/cf-html.js";
import {
  normalizeCcpcSettings,
  normalizeMedalSettings,
  normalizeScoreboardMode,
  resolveEffectiveFreezeMs,
} from "../public/core.js";

const SESSION_VERSION = 1;
const MAX_SUBMISSIONS = 5000;
const MAX_BACKUPS = 30;

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function atomicWrite(file, content) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, content, "utf8");
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    // Windows 上目标文件偶尔被占用，重试一次；仍失败则保留原文件并清理临时文件。
    try {
      fs.rmSync(file, { force: true });
      fs.renameSync(tmp, file);
    } catch {
      fs.rmSync(tmp, { force: true });
      throw error;
    }
  }
}

function ensureString(value, fallback = "", max = 500) {
  return typeof value === "string" ? value.slice(0, max) : fallback;
}

function ensureNumber(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function ensureBool(value, fallback = false) {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * 投屏大屏（/bigscreen）参数：一屏显示多少支队伍、每隔多久向下滚动一屏。
 * 与 public/bigscreen-core.js 的取值范围保持一致（5–200 队、10–3600 秒）。
 */
export function normalizeBigscreenSettings(raw = {}) {
  const value = raw && typeof raw === "object" ? raw : {};
  const pageSize = Math.floor(ensureNumber(value.pageSize, 30));
  const intervalSeconds = Math.floor(ensureNumber(value.intervalSeconds, 180));
  return {
    pageSize: Math.min(200, Math.max(5, Number.isFinite(pageSize) ? pageSize : 30)),
    intervalSeconds: Math.min(3600, Math.max(10, Number.isFinite(intervalSeconds) ? intervalSeconds : 180)),
  };
}

/**
 * 封榜规则：others = 冻结对手（本队实时），all = 全榜严格冻结，off = 不封榜（全程实时）。
 * 未知取值回落到 others。
 */
export function normalizeFreezeMode(value) {
  return value === "all" ? "all" : value === "off" ? "off" : "others";
}

function defaultSettings() {
  return {
    scoreboardMode: "icpc",
    ccpc: normalizeCcpcSettings(),
    freezeMode: "others",
    autoPoll: true,
    medals: normalizeMedalSettings(),
    bigscreen: normalizeBigscreenSettings(),
    codeforces: {
      enabled: false,
      mode: "html",
      contestUrl: "",
      cookie: "",
      userAgent: DEFAULT_USER_AGENT,
      groupCode: "",
      contestId: "",
      handles: "",
      apiKey: "",
      apiSecret: "",
      asManager: false,
      pollSeconds: 4,
      problemMap: "",
    },
    qoj: {
      enabled: false,
      contestUrl: "",
      cookie: "",
      userAgent: DEFAULT_USER_AGENT,
      username: "",
      userId: "",
      submissionsUrl: "",
      pollSeconds: 4,
      startAtMs: null,
      problemMap: "",
    },
  };
}

function defaultTeam() {
  return {
    name: "我的 VP 队",
    organization: "",
    members: [],
  };
}

/* -------------------------------------------------------------------------- */
/* 多队伍（一个服务器 / 一场比赛，多个选手各自带一支队伍）                     */
/* -------------------------------------------------------------------------- */

const PARTICIPANT_COLORS = [
  "#2563eb",
  "#db2777",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#dc2626",
  "#65a30d",
  "#c026d3",
  "#475569",
];

const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return out;
}

function defaultRoom() {
  return {
    code: "",
    platform: "qoj",
    adminKey: "",
    title: "",
    createdAt: "",
  };
}

export function normalizeRoom(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  return {
    code: ensureString(value.code, "", 24).trim().toUpperCase(),
    platform: value.platform === "cf" ? "cf" : "qoj",
    adminKey: ensureString(value.adminKey, "", 80),
    title: ensureString(value.title, "", 120),
    createdAt: ensureString(value.createdAt, "", 80),
  };
}

function normalizeMembers(members) {
  if (Array.isArray(members)) {
    return members
      .map((m) => ensureString(m, "", 40).trim())
      .filter(Boolean)
      .slice(0, 12);
  }
  return String(members || "")
    .split(/[,，;；\n]/)
    .map((m) => m.trim())
    .filter(Boolean)
    .slice(0, 12);
}

function defaultParticipantDetect() {
  return {
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastError: null,
    lastWarnings: [],
    lastCount: 0,
    lastNew: 0,
  };
}

function normalizeCustomTeamId(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/.test(raw)) {
    throw new Error(
      "团队 ID 只能包含字母、数字、下划线和短横线，长度 2–24，且必须以字母或数字开头。",
    );
  }
  return raw;
}

function normalizeParticipant(raw, index) {
  const value = raw && typeof raw === "object" ? raw : {};
  const qoj = value.qoj && typeof value.qoj === "object" ? value.qoj : {};
  const cf = value.cf && typeof value.cf === "object" ? value.cf : {};
  const detect = value.detect && typeof value.detect === "object" ? value.detect : {};
  return {
    id: ensureString(value.id, `p_${crypto.randomBytes(5).toString("hex")}`, 40),
    name: ensureString(value.name, `队伍 ${index + 1}`, 60).trim() || `队伍 ${index + 1}`,
    organization: ensureString(value.organization, "", 120).trim(),
    members: normalizeMembers(value.members),
    color:
      typeof value.color === "string" && /^#[0-9a-fA-F]{6}$/.test(value.color)
        ? value.color
        : PARTICIPANT_COLORS[index % PARTICIPANT_COLORS.length],
    qoj: {
      username: ensureString(qoj.username, "", 100).trim(),
      userId: ensureString(qoj.userId, "", 40).trim(),
      cookie: ensureString(qoj.cookie, "", 8000),
      enabled: qoj.enabled !== false,
    },
    cf: {
      handles: ensureString(cf.handles, "", 300).trim(),
      cookie: ensureString(cf.cookie, "", 8000),
    },
    token: ensureString(value.token, "", 100) || crypto.randomBytes(18).toString("hex"),
    createdAt: ensureString(value.createdAt, new Date().toISOString(), 80),
    lastSeenAt: Number.isFinite(Number(value.lastSeenAt)) ? Number(value.lastSeenAt) : null,
    detect: {
      ...defaultParticipantDetect(),
      ...detect,
      lastWarnings: Array.isArray(detect.lastWarnings) ? detect.lastWarnings.slice(0, 10) : [],
    },
  };
}

function defaultDetectorState() {
  return {
    cf: {
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastError: null,
      lastWarnings: [],
      lastCount: 0,
      lastNew: 0,
    },
    qoj: {
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastError: null,
      lastWarnings: [],
      lastCount: 0,
      lastNew: 0,
    },
  };
}

export class Store {
  constructor(rootDir) {
    this.rootDir = rootDir;
    this.dataDir = process.env.VP_DATA_DIR
      ? path.resolve(process.env.VP_DATA_DIR)
      : path.join(rootDir, "data");
    this.ranklistFile = path.join(this.dataDir, "ranklist.json");
    this.sessionFile = path.join(this.dataDir, "session.json");
    this.backupDir = path.join(this.dataDir, "backups");
    this.ranklist = null;
    this.session = null;
    this.lastSavedAt = 0;
    this._saveTimer = null;
  }

  init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });

    if (fs.existsSync(this.ranklistFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.ranklistFile, "utf8"));
        if (isValidRanklist(parsed)) this.ranklist = parsed;
      } catch (error) {
        console.error("[store] 榜单文件损坏：", error.message);
      }
    }

    if (!this.ranklist) {
      const sample = this.findSampleRanklist();
      if (sample) {
        try {
          const raw = fs.readFileSync(sample, "utf8");
          this.ranklist = parseRanklist(raw, { sourceName: path.basename(sample) });
          this.ranklist.sourceName = path.basename(sample);
          atomicWrite(this.ranklistFile, JSON.stringify(this.ranklist));
          console.log(`[store] 已载入内置示例榜单：${path.basename(sample)}`);
        } catch (error) {
          console.error("[store] 示例榜单载入失败：", error.message);
        }
      }
    }

    if (fs.existsSync(this.sessionFile)) {
      try {
        this.session = this.normalizeSession(JSON.parse(fs.readFileSync(this.sessionFile, "utf8")));
      } catch (error) {
        console.error("[store] 会话文件损坏，将创建新会话：", error.message);
      }
    }

    if (!this.ranklist) {
      console.warn("[store] 暂无榜单，等待网页导入。");
      return this;
    }

    if (!this.session) {
      this.session = this.createSession(this.ranklist);
      this.saveSession(true);
    } else {
      this.session.clock.durationMs = this.ranklist.contest.durationMs;
      this.session.clock.freezeMs = this.ranklist.contest.freezeMs;
      this.session.ranklistMeta = {
        ...this.session.ranklistMeta,
        title: this.ranklist.contest.title,
        sourceName: this.ranklist.sourceName || this.session.ranklistMeta?.sourceName || "",
      };
    }

    if (this.session) {
      // 兼容旧版本中把 null 误存成 0 的会话：已经开赛但缺少首次开始时间时，
      // 用当前锚点反推一个近似值，避免自动检测被永久关掉。
      if (
        this.session.clock.status !== "ready" &&
        !this.session.clock.firstStartedAt
      ) {
        this.session.clock.firstStartedAt = Math.max(
          1,
          (this.session.clock.anchorWallMs || Date.now()) - this.getElapsed(Date.now()),
        );
      }
      if (!this.session.settings.qoj.startAtMs && this.session.clock.firstStartedAt) {
        this.session.settings.qoj.startAtMs = this.session.clock.firstStartedAt;
      }
      // 老会话没有房间：自动补一个房间码与管理密钥，不需要管理员手动创建。
      this.ensureRoom();
      this.syncClock();
      this.saveSession(true);
    }
    return this;
  }

  findSampleRanklist() {
    // 只扫描程序根目录，避免误读 data 下的缓存。
    try {
      const files = fs
        .readdirSync(this.rootDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.srk\.json$/i.test(entry.name))
        .map((entry) => path.join(this.rootDir, entry.name))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      return files[0] || null;
    } catch {
      return null;
    }
  }

  createSession(ranklist) {
    const now = Date.now();
    return {
      version: SESSION_VERSION,
      id: crypto.randomUUID(),
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      revision: 1,
      nextSubmissionSeq: 1,
      ranklistMeta: {
        importedAt: ranklist.importedAt,
        sourceName: ranklist.sourceName || "",
        title: ranklist.contest.title,
        durationMs: ranklist.contest.durationMs,
        freezeMs: ranklist.contest.freezeMs,
      },
      clock: {
        status: "ready",
        anchorElapsedMs: 0,
        anchorWallMs: now,
        durationMs: ranklist.contest.durationMs,
        freezeMs: ranklist.contest.freezeMs,
        firstStartedAt: null,
      },
      team: defaultTeam(),
      room: defaultRoom(),
      participants: [],
      settings: defaultSettings(),
      submissions: [],
      ignoredExternalKeys: [],
      detectors: defaultDetectorState(),
    };
  }

  normalizeSession(raw) {
    if (!raw || typeof raw !== "object") throw new Error("会话格式不正确");
    const now = Date.now();
    const base = {
      version: SESSION_VERSION,
      id: ensureString(raw.id, crypto.randomUUID(), 80),
      createdAt: ensureString(raw.createdAt, new Date(now).toISOString(), 80),
      updatedAt: ensureString(raw.updatedAt, new Date(now).toISOString(), 80),
      revision: Math.max(1, Number(raw.revision) || 1),
      nextSubmissionSeq: Math.max(1, Number(raw.nextSubmissionSeq) || 1),
      ranklistMeta: raw.ranklistMeta && typeof raw.ranklistMeta === "object" ? raw.ranklistMeta : {},
      clock: {
        status: ["ready", "running", "paused", "finished"].includes(raw.clock?.status)
          ? raw.clock.status
          : "ready",
        anchorElapsedMs: Math.max(0, ensureNumber(raw.clock?.anchorElapsedMs, 0)),
        anchorWallMs: ensureNumber(raw.clock?.anchorWallMs, now),
        durationMs: Math.max(1, ensureNumber(raw.clock?.durationMs, this.ranklist.contest.durationMs)),
        freezeMs: Math.max(0, ensureNumber(raw.clock?.freezeMs, this.ranklist.contest.freezeMs)),
        firstStartedAt:
          Number.isFinite(Number(raw.clock?.firstStartedAt)) && Number(raw.clock.firstStartedAt) > 0
            ? Number(raw.clock.firstStartedAt)
            : null,
      },
      team: {
        name: ensureString(raw.team?.name, defaultTeam().name, 80) || defaultTeam().name,
        organization: ensureString(raw.team?.organization, "", 120),
        members: Array.isArray(raw.team?.members)
          ? raw.team.members.map((m) => ensureString(m, "", 40)).filter(Boolean).slice(0, 12)
          : [],
      },
      settings: defaultSettings(),
      room: normalizeRoom(raw.room),
      participants: Array.isArray(raw.participants)
        ? raw.participants
            .filter((item) => item && typeof item === "object")
            .slice(0, 64)
            .map((item, index) => normalizeParticipant(item, index))
        : [],
      submissions: [],
      ignoredExternalKeys: [],
      detectors: defaultDetectorState(),
    };

    const rawSettings = raw.settings || {};
    base.settings.scoreboardMode = normalizeScoreboardMode(rawSettings.scoreboardMode);
    base.settings.ccpc = normalizeCcpcSettings(rawSettings.ccpc);
    base.settings.freezeMode = normalizeFreezeMode(rawSettings.freezeMode);
    base.settings.autoPoll = ensureBool(rawSettings.autoPoll, true);
    base.settings.medals = normalizeMedalSettings(rawSettings.medals);
    base.settings.bigscreen = normalizeBigscreenSettings(rawSettings.bigscreen);
    base.settings.codeforces = {
      ...base.settings.codeforces,
      ...(rawSettings.codeforces && typeof rawSettings.codeforces === "object"
        ? rawSettings.codeforces
        : {}),
    };
    base.settings.qoj = {
      ...base.settings.qoj,
      ...(rawSettings.qoj && typeof rawSettings.qoj === "object" ? rawSettings.qoj : {}),
    };
    base.settings.codeforces.enabled = Boolean(base.settings.codeforces.enabled);
    base.settings.codeforces.mode = base.settings.codeforces.mode === "api" ? "api" : "html";
    base.settings.codeforces.contestUrl = ensureString(base.settings.codeforces.contestUrl, "", 1000);
    base.settings.codeforces.cookie = ensureString(base.settings.codeforces.cookie, "", 8000);
    base.settings.codeforces.userAgent = ensureString(
      base.settings.codeforces.userAgent,
      DEFAULT_USER_AGENT,
      500,
    );
    if (base.settings.codeforces.cookie) {
      const cfInfo = extractCurlInfo(base.settings.codeforces.cookie);
      if (cfInfo.isCommandSnippet) {
        if (!base.settings.codeforces.contestUrl && cfInfo.url) {
          base.settings.codeforces.contestUrl = cfInfo.url.slice(0, 1000);
        }
        if (cfInfo.userAgent) {
          base.settings.codeforces.userAgent = cfInfo.userAgent.slice(0, 500);
        }
        base.settings.codeforces.cookie = cleanCookie(cfInfo.cookie).slice(0, 8000);
      }
    }
    base.settings.codeforces.groupCode = ensureString(base.settings.codeforces.groupCode, "", 80);
    base.settings.codeforces.contestId = ensureString(base.settings.codeforces.contestId, "", 30);
    base.settings.codeforces.handles = ensureString(base.settings.codeforces.handles, "", 500);
    base.settings.codeforces.apiKey = ensureString(base.settings.codeforces.apiKey, "", 200);
    base.settings.codeforces.apiSecret = ensureString(base.settings.codeforces.apiSecret, "", 200);
    base.settings.codeforces.asManager = Boolean(base.settings.codeforces.asManager);
    base.settings.codeforces.pollSeconds = clamp(
      ensureNumber(base.settings.codeforces.pollSeconds, 4),
      2,
      300,
    );
    base.settings.codeforces.problemMap = ensureString(base.settings.codeforces.problemMap, "", 1000);
    base.settings.qoj.enabled = Boolean(base.settings.qoj.enabled);
    base.settings.qoj.contestUrl = ensureString(base.settings.qoj.contestUrl, "", 1000);
    base.settings.qoj.cookie = ensureString(base.settings.qoj.cookie, "", 8000);
    base.settings.qoj.userAgent = ensureString(base.settings.qoj.userAgent, DEFAULT_USER_AGENT, 500);
    if (base.settings.qoj.cookie) {
      const qojInfo = extractCurlInfo(base.settings.qoj.cookie);
      if (qojInfo.isCommandSnippet) {
        if (!base.settings.qoj.contestUrl && qojInfo.url) {
          base.settings.qoj.contestUrl = qojInfo.url.slice(0, 1000);
        }
        if (qojInfo.userAgent) {
          base.settings.qoj.userAgent = qojInfo.userAgent.slice(0, 500);
        }
        base.settings.qoj.cookie = normalizeCookie(qojInfo.cookie).slice(0, 8000);
      }
    }
    base.settings.qoj.username = ensureString(base.settings.qoj.username, "", 100);
    base.settings.qoj.userId = ensureString(base.settings.qoj.userId, "", 40);
    base.settings.qoj.submissionsUrl = ensureString(base.settings.qoj.submissionsUrl, "", 500);
    base.settings.qoj.pollSeconds = clamp(
      ensureNumber(base.settings.qoj.pollSeconds, 4),
      2,
      300,
    );
    base.settings.qoj.startAtMs =
      Number.isFinite(Number(base.settings.qoj.startAtMs)) &&
      Number(base.settings.qoj.startAtMs) > 0
        ? Number(base.settings.qoj.startAtMs)
        : null;
    base.settings.qoj.problemMap = ensureString(base.settings.qoj.problemMap, "", 1000);

    if (Array.isArray(raw.submissions)) {
      base.submissions = raw.submissions
        .filter((s) => s && typeof s === "object" && s.id && s.problem)
        .slice(-MAX_SUBMISSIONS)
        .map((s) => this.normalizeSubmission(s));
    }
    if (Array.isArray(raw.ignoredExternalKeys)) {
      base.ignoredExternalKeys = raw.ignoredExternalKeys
        .filter((k) => typeof k === "string")
        .slice(-10_000);
    }
    const maxSeq = base.submissions.reduce((max, s) => {
      const n = Number(String(s.id).match(/^s(\d+)_/)?.[1] || 0);
      return Math.max(max, n);
    }, 0);
    base.nextSubmissionSeq = Math.max(base.nextSubmissionSeq, maxSeq + 1);

    if (raw.detectors && typeof raw.detectors === "object") {
      for (const key of ["cf", "qoj"]) {
        if (raw.detectors[key] && typeof raw.detectors[key] === "object") {
          base.detectors[key] = {
            ...base.detectors[key],
            ...raw.detectors[key],
            lastWarnings: Array.isArray(raw.detectors[key].lastWarnings)
              ? raw.detectors[key].lastWarnings.slice(0, 10)
              : [],
          };
        }
      }
    }
    return base;
  }

  normalizeSubmission(raw) {
    const contestTimeMs = Math.max(0, ensureNumber(raw.contestTimeMs, 0));
    return {
      id: ensureString(raw.id, `s${Date.now()}_${crypto.randomUUID().slice(0, 8)}`, 80),
      participantId: ensureString(raw.participantId, "", 40),
      source: ["cf", "qoj", "manual"].includes(raw.source) ? raw.source : "manual",
      externalKey: ensureString(raw.externalKey, "", 200),
      problem: ensureString(raw.problem, "", 20),
      problemIndex: Number.isInteger(raw.problemIndex) ? raw.problemIndex : null,
      problemRaw: ensureString(raw.problemRaw, raw.problem || "", 120),
      verdict: ensureString(raw.verdict, "UNKNOWN", 30),
      rawVerdict: ensureString(raw.rawVerdict, "", 120),
      accepted: Boolean(raw.accepted),
      pending: Boolean(raw.pending),
      contestTimeMs,
      createdAtMs: ensureNumber(raw.createdAtMs, null),
      addedAt: ensureString(raw.addedAt, new Date().toISOString(), 80),
      handle: ensureString(raw.handle, "", 100),
      url: ensureString(raw.url, "", 500),
      manual: Boolean(raw.manual) || raw.source === "manual",
      directSubmitted: Boolean(raw.directSubmitted),
      language: ensureString(raw.language, "", 60),
      attemptNo: Number.isFinite(Number(raw.attemptNo)) ? Number(raw.attemptNo) : null,
      extraFails: Math.max(0, Number(raw.extraFails) || 0),
    };
  }

  getElapsed(now = Date.now()) {
    const clock = this.session.clock;
    let elapsed = clock.anchorElapsedMs;
    if (clock.status === "running") {
      elapsed += Math.max(0, now - clock.anchorWallMs);
    }
    return clamp(elapsed, 0, clock.durationMs);
  }

  getPhase(now = Date.now()) {
    if (this.session.clock.status === "ready") return "ready";
    if (this.getElapsed(now) >= this.session.clock.durationMs) return "finished";
    if (this.session.clock.status === "paused") return "paused";
    return "running";
  }

  freezeInfo(now = Date.now()) {
    const elapsedMs = this.getElapsed(now);
    const durationMs = this.session.clock.durationMs;
    const freezeMs =
      this.session.settings?.freezeMode === "off"
        ? 0
        : resolveEffectiveFreezeMs(
            this.session.clock.freezeMs,
            durationMs,
            this.session.settings?.scoreboardMode,
          );
    const freezeStartMs = Math.max(0, durationMs - freezeMs);
    const phase = this.getPhase(now);
    return {
      freezeMs,
      freezeActive: freezeMs > 0 && elapsedMs >= freezeStartMs && elapsedMs < durationMs && phase !== "ready",
      freezeStartMs,
      freezeEndsInMs: Math.max(0, durationMs - elapsedMs),
    };
  }

  syncClock(now = Date.now()) {
    const clock = this.session.clock;
    if (clock.status === "running" && this.getElapsed(now) >= clock.durationMs) {
      clock.status = "finished";
      clock.anchorElapsedMs = clock.durationMs;
      clock.anchorWallMs = now;
      this.touch();
      return true;
    }
    return false;
  }

  touch() {
    this.session.revision += 1;
    this.session.updatedAt = new Date().toISOString();
  }

  start(now = Date.now()) {
    const clock = this.session.clock;
    if (this.getPhase(now) === "finished") {
      throw new Error("比赛已经结束，请先把进度条拖回比赛中，或新建一场 VP。");
    }
    if (clock.firstStartedAt == null) {
      clock.firstStartedAt = now;
      if (!this.session.settings.qoj.startAtMs) {
        this.session.settings.qoj.startAtMs = Math.max(0, now - this.getElapsed(now));
      }
    }
    clock.status = "running";
    clock.anchorWallMs = now;
    clock.anchorElapsedMs = this.getElapsed(now);
    this.touch();
    this.saveSession();
  }

  pause(now = Date.now()) {
    const elapsed = this.getElapsed(now);
    const clock = this.session.clock;
    clock.anchorElapsedMs = elapsed;
    clock.anchorWallMs = now;
    clock.status = elapsed >= clock.durationMs ? "finished" : "paused";
    this.touch();
    this.saveSession();
  }

  seek(ms, now = Date.now()) {
    const clock = this.session.clock;
    const target = clamp(Number(ms) || 0, 0, clock.durationMs);
    clock.anchorElapsedMs = target;
    clock.anchorWallMs = now;
    if (target >= clock.durationMs) {
      clock.status = "finished";
    } else if (clock.status === "finished") {
      clock.status = "paused";
    } else if (clock.status === "ready" && target > 0) {
      clock.status = "paused";
    }
    // 从准备状态拖动时间轴只是预览，不算已经开赛；首次开始时间与
    // QOJ 时间窗口会在真正点击“开始 VP”时确定。
    this.touch();
    this.saveSession();
  }

  reset(now = Date.now(), { keepTeam = true, keepSettings = true } = {}) {
    this.backupSession("before-reset");
    const fresh = this.createSession(this.ranklist);
    fresh.team = keepTeam ? this.session.team : defaultTeam();
    fresh.settings = keepSettings ? this.session.settings : defaultSettings();
    fresh.settings.qoj.startAtMs = null;
    // 房间与已报名的队伍在重置后继续保留，选手不用重新登录。
    fresh.room = this.session.room || defaultRoom();
    fresh.participants = (this.session.participants || []).map((p) => ({
      ...p,
      detect: defaultParticipantDetect(),
      lastSeenAt: null,
    }));
    this.session = fresh;
    this.session.clock.anchorWallMs = now;
    this.saveSession(true);
  }

  replaceRanklist(ranklist, now = Date.now()) {
    this.backupSession("before-import");
    const oldTeam = this.session?.team;
    const oldSettings = this.session?.settings;
    const oldRoom = this.session?.room;
    const oldParticipants = this.session?.participants;
    this.ranklist = ranklist;
    atomicWrite(this.ranklistFile, JSON.stringify(ranklist));
    this.session = this.createSession(ranklist);
    if (oldTeam) this.session.team = oldTeam;
    if (oldRoom) this.session.room = oldRoom;
    if (Array.isArray(oldParticipants)) {
      this.session.participants = oldParticipants.map((p) => ({
        ...p,
        detect: defaultParticipantDetect(),
      }));
    }
    if (oldSettings) {
      this.session.settings = oldSettings;
      this.session.settings.qoj.startAtMs = null;
      // 导入另一场比赛后，旧比赛的链接不再适用：保留 Handle/Cookie，
      // 但关闭检测并清空链接，避免误抓上一场的提交。
      this.session.settings.codeforces.enabled = false;
      this.session.settings.codeforces.contestUrl = "";
      this.session.settings.qoj.enabled = false;
      this.session.settings.qoj.contestUrl = "";
      this.session.settings.qoj.submissionsUrl = "";
      this.session.settings.qoj.userId = "";
    }
    this.session.clock.anchorWallMs = now;
    this.saveSession(true);
  }

  setTeam(team) {
    this.session.team = {
      name: ensureString(team?.name, this.session.team.name, 80).trim() || this.session.team.name,
      organization: ensureString(team?.organization, "", 120).trim(),
      members: Array.isArray(team?.members)
        ? team.members.map((m) => ensureString(m, "", 40).trim()).filter(Boolean).slice(0, 12)
        : String(team?.members || "")
            .split(/[,，;；\n]/)
            .map((m) => m.trim())
            .filter(Boolean)
            .slice(0, 12),
    };
    this.touch();
    this.saveSession();
  }

  /* ------------------------------ 房间与选手 ------------------------------ */

  ensureRoom(now = Date.now()) {
    if (!this.session) return null;
    if (!this.session.room) this.session.room = defaultRoom();
    const room = this.session.room;
    let changed = false;
    if (!room.code) {
      room.code = randomCode(6);
      changed = true;
    }
    if (!room.adminKey) {
      room.adminKey = randomCode(8);
      changed = true;
    }
    if (!room.createdAt) {
      room.createdAt = new Date(now).toISOString();
      changed = true;
    }
    if (changed) {
      this.touch();
      this.saveSession();
    }
    return room;
  }

  getRoomPublic({ includeAdminKey = false } = {}) {
    const room = this.ensureRoom();
    if (!room) return null;
    return {
      code: room.code,
      platform: room.platform,
      title: room.title,
      createdAt: room.createdAt,
      participantCount: this.session.participants.length,
      ...(includeAdminKey ? { adminKey: room.adminKey } : {}),
    };
  }

  setRoomPlatform(platform) {
    const target = platform === "cf" ? "cf" : platform === "qoj" ? "qoj" : null;
    if (!target) throw new Error("提交平台只能是 qoj 或 cf。");
    const room = this.ensureRoom();
    if (room.platform !== target) {
      room.platform = target;
      this.touch();
      this.saveSession();
    }
    return room;
  }

  regenerateRoomCode() {
    const room = this.ensureRoom();
    room.code = randomCode(6);
    this.touch();
    this.saveSession();
    return room;
  }

  regenerateAdminKey() {
    const room = this.ensureRoom();
    room.adminKey = randomCode(8);
    this.touch();
    this.saveSession();
    return room;
  }

  findParticipant(id) {
    const key = String(id || "");
    if (!key) return null;
    const list = this.session?.participants || [];
    return (
      list.find((p) => p.id === key) ||
      list.find((p) => String(p.id || "").toLowerCase() === key.toLowerCase()) ||
      null
    );
  }

  findParticipantByToken(token) {
    const key = String(token || "").trim();
    if (!key || key.length < 16) return null;
    return this.session?.participants.find((p) => p.token && p.token === key) || null;
  }

  touchParticipant(id, now = Date.now()) {
    const participant = this.findParticipant(id);
    if (!participant) return null;
    if (!participant.lastSeenAt || now - participant.lastSeenAt > 20_000) {
      participant.lastSeenAt = now;
      this.saveSessionDebounced();
    }
    return participant;
  }

  addParticipant(input = {}) {
    if (!this.session) throw new Error("会话尚未初始化。");
    const participants = this.session.participants;
    if (participants.length >= 64) throw new Error("一场比赛最多支持 64 支队伍。");
    const name = ensureString(input.name, "", 60).trim();
    if (!name) throw new Error("请填写队名。");
    if (participants.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      throw new Error("这个队名已经被其他选手使用了，请换一个队名。");
    }
    const teamId = normalizeCustomTeamId(input.teamId ?? input.id ?? "");
    if (
      teamId &&
      participants.some((p) => String(p.id || "").toLowerCase() === teamId.toLowerCase())
    ) {
      throw new Error("这个团队 ID 已经被其他队伍使用了，请换一个。");
    }
    const qojUsername = ensureString(input.qojUsername, "", 100).trim();
    const qojCookieRaw = ensureString(input.qojCookie, "", 8000).trim();
    const qojCookie = qojCookieRaw ? normalizeCookie(qojCookieRaw) : "";
    if (qojCookieRaw && !qojCookie) {
      throw new Error("QOJ 登录凭证无法识别：请粘贴 __Host-UOJSESSID=... 或浏览器 Copy as cURL。");
    }
    const cfHandles = ensureString(input.cfHandles ?? input.cfHandle, "", 300).trim();
    const cfCookieRaw = ensureString(input.cfCookie, "", 8000).trim();
    let cfCookie = "";
    if (cfCookieRaw) {
      const info = extractCurlInfo(cfCookieRaw);
      if (info.isCommandSnippet && !info.cookie) throw new Error(MISSING_COOKIE_IN_CURL_MESSAGE);
      cfCookie = cleanCookie(info.isCommandSnippet ? info.cookie : cfCookieRaw).slice(0, 8000);
    }
    const participant = normalizeParticipant(
      {
        id: teamId || undefined,
        name,
        organization: input.organization,
        members: input.members,
        qoj: {
          username: qojUsername,
          userId: input.qojUserId,
          cookie: qojCookie,
          enabled: input.syncQoj !== false,
        },
        cf: { handles: cfHandles, cookie: cfCookie },
      },
      participants.length,
    );
    participant.token = crypto.randomBytes(24).toString("hex");
    participant.lastSeenAt = Date.now();
    participants.push(participant);
    this.touch();
    this.saveSession();
    return participant;
  }

  updateParticipant(id, patch = {}) {
    const participant = this.findParticipant(id);
    if (!participant) throw new Error("选手不存在。");
    let resetDetect = false;

    if (typeof patch.name === "string" && patch.name.trim()) {
      const name = patch.name.trim().slice(0, 60);
      const duplicated = this.session.participants.some(
        (p) => p.id !== participant.id && p.name.toLowerCase() === name.toLowerCase(),
      );
      if (duplicated) throw new Error("这个队名已经被其他选手使用了，请换一个队名。");
      if (name !== participant.name) {
        participant.name = name;
        resetDetect = false;
      }
    }
    if (typeof patch.organization === "string") {
      participant.organization = patch.organization.trim().slice(0, 120);
    }
    if (patch.members != null) participant.members = normalizeMembers(patch.members);

    if (patch.qoj && typeof patch.qoj === "object") {
      const q = patch.qoj;
      if (typeof q.username === "string") {
        const value = q.username.trim().slice(0, 100);
        if (value !== participant.qoj.username) {
          participant.qoj.username = value;
          resetDetect = true;
        }
      }
      if (typeof q.userId === "string") participant.qoj.userId = q.userId.trim().slice(0, 40);
      if (typeof q.enabled === "boolean" && q.enabled !== participant.qoj.enabled) {
        participant.qoj.enabled = q.enabled;
        resetDetect = true;
      }
      if (q.clearCookie) {
        if (participant.qoj.cookie) resetDetect = true;
        participant.qoj.cookie = "";
      } else if (typeof q.cookie === "string" && q.cookie.trim() && !q.cookie.trim().startsWith("•")) {
        const raw = q.cookie.trim();
        const info = extractCurlInfo(raw);
        if (info.isCommandSnippet && !info.cookie) throw new Error(MISSING_COOKIE_IN_CURL_MESSAGE);
        const cookie = normalizeCookie(raw);
        if (!cookie) {
          throw new Error("QOJ 登录凭证无法识别：请粘贴 __Host-UOJSESSID=... 或整段 cURL。");
        }
        if (cookie !== participant.qoj.cookie) {
          participant.qoj.cookie = cookie;
          resetDetect = true;
        }
      }
    }

    if (patch.cf && typeof patch.cf === "object") {
      const cf = patch.cf;
      if (typeof cf.handles === "string") {
        participant.cf.handles = cf.handles.trim().slice(0, 300);
      } else if (typeof cf.handle === "string") {
        participant.cf.handles = cf.handle.trim().slice(0, 300);
      }
      if (cf.clearCookie) {
        participant.cf.cookie = "";
      } else if (typeof cf.cookie === "string" && cf.cookie.trim() && !cf.cookie.trim().startsWith("•")) {
        const raw = cf.cookie.trim();
        const info = extractCurlInfo(raw);
        if (info.isCommandSnippet && !info.cookie) throw new Error(MISSING_COOKIE_IN_CURL_MESSAGE);
        participant.cf.cookie = cleanCookie(info.isCommandSnippet ? info.cookie : raw).slice(0, 8000);
      }
    }

    if (resetDetect) participant.detect = defaultParticipantDetect();
    this.touch();
    this.saveSession();
    return participant;
  }

  setParticipantDetect(id, patch = {}) {
    const participant = this.findParticipant(id);
    if (!participant) return null;
    participant.detect = {
      ...participant.detect,
      ...patch,
      lastWarnings: Array.isArray(patch.lastWarnings)
        ? patch.lastWarnings.slice(0, 10)
        : participant.detect.lastWarnings,
    };
    return participant;
  }

  removeParticipant(id) {
    const index = this.session?.participants.findIndex((p) => p.id === id) ?? -1;
    if (index < 0) return null;
    const [removed] = this.session.participants.splice(index, 1);
    const before = this.session.submissions.length;
    this.session.submissions = this.session.submissions.filter((s) => s.participantId !== id);
    this.touch();
    this.saveSession();
    return { ...removed, removedSubmissions: before - this.session.submissions.length };
  }

  participantsPublic({ now = Date.now(), running = {} } = {}) {
    if (!this.session) return [];
    return this.session.participants.map((p) => ({
      id: p.id,
      name: p.name,
      organization: p.organization,
      members: p.members,
      color: p.color,
      createdAt: p.createdAt,
      lastSeenAt: p.lastSeenAt,
      online: Boolean(p.lastSeenAt && now - p.lastSeenAt < 60_000),
      qoj: {
        username: p.qoj.username,
        userId: p.qoj.userId,
        enabled: p.qoj.enabled,
        hasCookie: Boolean(p.qoj.cookie),
        lastAttemptAt: p.detect.lastAttemptAt,
        lastSuccessAt: p.detect.lastSuccessAt,
        lastError: p.detect.lastError,
        lastCount: p.detect.lastCount,
        lastNew: p.detect.lastNew,
        running: Boolean(running[`qoj:${p.id}`]),
      },
      cf: {
        handles: p.cf.handles,
        hasCookie: Boolean(p.cf.cookie),
      },
      submissionCount: this.session.submissions.filter((s) => s.participantId === p.id).length,
    }));
  }

  participantQojConfig(participant, base = this.session.settings.qoj) {
    if (!participant) return { ...base };
    // 多队伍时绝不回退到管理员/全局账号：每支队伍只能用自己的 Cookie 与用户名。
    const multi = this.session.participants.length > 0;
    return {
      ...base,
      enabled: Boolean(participant.qoj.enabled),
      username: participant.qoj.username || (multi ? "" : base.username),
      userId: participant.qoj.userId || base.userId,
      cookie: participant.qoj.cookie || (multi ? "" : base.cookie),
    };
  }

  participantCfConfig(participant, base = this.session.settings.codeforces) {
    if (!participant) return { ...base };
    const multi = this.session.participants.length > 0;
    return {
      ...base,
      handles: participant.cf.handles || (multi ? "" : base.handles),
      cookie: participant.cf.cookie || (multi ? "" : base.cookie),
    };
  }

  updateSettings(patch = {}) {
    const current = this.session.settings;
    if (patch.scoreboardMode === "icpc" || patch.scoreboardMode === "ccpc") {
      current.scoreboardMode = patch.scoreboardMode;
    }
    if (patch.ccpc && typeof patch.ccpc === "object") {
      current.ccpc = normalizeCcpcSettings({ ...current.ccpc, ...patch.ccpc });
    }
    if (patch.freezeMode === "all" || patch.freezeMode === "others" || patch.freezeMode === "off") {
      current.freezeMode = patch.freezeMode;
    }
    if (typeof patch.autoPoll === "boolean") current.autoPoll = patch.autoPoll;
    if (patch.team && typeof patch.team === "object") this.setTeam(patch.team);
    if (patch.medals && typeof patch.medals === "object") {
      current.medals = normalizeMedalSettings({ ...current.medals, ...patch.medals });
    }
    if (patch.bigscreen && typeof patch.bigscreen === "object") {
      current.bigscreen = normalizeBigscreenSettings({ ...current.bigscreen, ...patch.bigscreen });
    }

    if (patch.codeforces && typeof patch.codeforces === "object") {
      const cf = patch.codeforces;
      const target = current.codeforces;
      if (typeof cf.enabled === "boolean") target.enabled = cf.enabled;
      if (cf.mode === "api" || cf.mode === "html") target.mode = cf.mode;
      if (typeof cf.userAgent === "string" && cf.userAgent.trim())
        target.userAgent = cf.userAgent.trim().slice(0, 500);
      if (typeof cf.contestUrl === "string") {
        const rawUrl = cf.contestUrl.trim();
        const urlInfo = extractCurlInfo(rawUrl);
        if (urlInfo.isCommandSnippet) {
          if (urlInfo.url) target.contestUrl = urlInfo.url.slice(0, 1000);
          if (urlInfo.cookie) target.cookie = cleanCookie(urlInfo.cookie).slice(0, 8000);
          if (urlInfo.userAgent) target.userAgent = urlInfo.userAgent.slice(0, 500);
        } else {
          target.contestUrl = rawUrl.slice(0, 1000);
        }
      }
      if (typeof cf.cookie === "string" && cf.cookie && !cf.cookie.startsWith("•")) {
        const rawCookie = cf.cookie.trim();
        const cookieInfo = extractCurlInfo(rawCookie);
        if (cookieInfo.isCommandSnippet) {
          if (!cookieInfo.cookie) {
            throw new Error(MISSING_COOKIE_IN_CURL_MESSAGE);
          }
          target.cookie = cleanCookie(cookieInfo.cookie).slice(0, 8000);
          if (!target.contestUrl && cookieInfo.url) {
            target.contestUrl = cookieInfo.url.slice(0, 1000);
          }
          if (cookieInfo.userAgent) {
            target.userAgent = cookieInfo.userAgent.slice(0, 500);
          }
        } else {
          target.cookie = cleanCookie(rawCookie).slice(0, 8000);
        }
      }
      if (cf.clearCookie) target.cookie = "";
      if (typeof cf.groupCode === "string") target.groupCode = cf.groupCode.trim().slice(0, 80);
      if (typeof cf.contestId === "string" || typeof cf.contestId === "number")
        target.contestId = String(cf.contestId).trim().slice(0, 30);
      if (typeof cf.handles === "string") target.handles = cf.handles.trim().slice(0, 500);
      if (typeof cf.asManager === "boolean") target.asManager = cf.asManager;
      if (cf.pollSeconds != null)
        target.pollSeconds = clamp(ensureNumber(cf.pollSeconds, 4), 2, 300);
      if (typeof cf.problemMap === "string") target.problemMap = cf.problemMap.slice(0, 1000);
      if (cf.clearApiKey) target.apiKey = "";
      else if (typeof cf.apiKey === "string" && cf.apiKey && !cf.apiKey.startsWith("•"))
        target.apiKey = cf.apiKey.trim().slice(0, 200);
      if (cf.clearApiSecret) target.apiSecret = "";
      else if (typeof cf.apiSecret === "string" && cf.apiSecret && !cf.apiSecret.startsWith("•"))
        target.apiSecret = cf.apiSecret.trim().slice(0, 200);
    }

    if (patch.qoj && typeof patch.qoj === "object") {
      const q = patch.qoj;
      const target = current.qoj;
      if (typeof q.enabled === "boolean") target.enabled = q.enabled;
      if (typeof q.userAgent === "string" && q.userAgent.trim())
        target.userAgent = q.userAgent.trim().slice(0, 500);
      if (typeof q.contestUrl === "string") {
        const rawUrl = q.contestUrl.trim();
        const urlInfo = extractCurlInfo(rawUrl);
        if (urlInfo.isCommandSnippet) {
          if (urlInfo.url) target.contestUrl = urlInfo.url.slice(0, 1000);
          if (urlInfo.cookie) target.cookie = normalizeCookie(urlInfo.cookie).slice(0, 8000);
          if (urlInfo.userAgent) target.userAgent = urlInfo.userAgent.slice(0, 500);
        } else {
          target.contestUrl = rawUrl.slice(0, 1000);
        }
      }
      if (typeof q.cookie === "string" && q.cookie && !q.cookie.startsWith("•")) {
        const rawCookie = q.cookie.trim();
        const cookieInfo = extractCurlInfo(rawCookie);
        if (cookieInfo.isCommandSnippet) {
          if (!cookieInfo.cookie) {
            throw new Error(MISSING_COOKIE_IN_CURL_MESSAGE);
          }
          target.cookie = normalizeCookie(cookieInfo.cookie).slice(0, 8000);
          if (!target.contestUrl && cookieInfo.url) {
            target.contestUrl = cookieInfo.url.slice(0, 1000);
          }
          if (cookieInfo.userAgent) {
            target.userAgent = cookieInfo.userAgent.slice(0, 500);
          }
        } else {
          target.cookie = normalizeCookie(rawCookie).slice(0, 8000);
        }
      }
      if (q.clearCookie) target.cookie = "";
      if (typeof q.username === "string") target.username = q.username.trim().slice(0, 100);
      if (typeof q.userId === "string" || typeof q.userId === "number")
        target.userId = String(q.userId).trim().slice(0, 40);
      if (typeof q.submissionsUrl === "string") {
        const url = q.submissionsUrl.trim().slice(0, 500);
        if (url && !/^https:\/\/qoj\.ac\//i.test(url)) {
          throw new Error("QOJ 榜单页 URL 必须以 https://qoj.ac/ 开头。");
        }
        target.submissionsUrl = url;
      }
      if (q.pollSeconds != null) target.pollSeconds = clamp(ensureNumber(q.pollSeconds, 4), 2, 300);
      if (typeof q.problemMap === "string") target.problemMap = q.problemMap.slice(0, 1000);
      if (q.startAtMs === null) target.startAtMs = null;
      else if (q.startAtMs != null) {
        const n = Number(q.startAtMs);
        if (!Number.isFinite(n) || n <= 0) throw new Error("QOJ VP 开始时间无效。");
        target.startAtMs = n;
      }
    }

    this.touch();
    this.saveSession();
  }

  addSubmission(submission) {
    const normalized = this.normalizeSubmission({
      ...submission,
      id: submission.id || `s${this.session.nextSubmissionSeq}_${crypto.randomUUID().slice(0, 6)}`,
    });
    this.session.nextSubmissionSeq += 1;
    const existingIndex = this.session.submissions.findIndex(
      (s) => s.externalKey && normalized.externalKey && s.externalKey === normalized.externalKey,
    );
    if (existingIndex >= 0) {
      const prev = this.session.submissions[existingIndex];
      const merged = {
        ...prev,
        ...normalized,
        id: prev.id,
      };
      // 通过本模拟器直接交题时已记录精确的 VP 时刻与语言，后续轮询更新评测结果时不应覆盖。
      if (prev.directSubmitted) {
        merged.directSubmitted = true;
        merged.contestTimeMs = prev.contestTimeMs;
        if (!normalized.language && prev.language) merged.language = prev.language;
      }
      this.session.submissions[existingIndex] = merged;
      this.touch();
      this.saveSession();
      return merged;
    }
    this.session.submissions.push(normalized);
    if (this.session.submissions.length > MAX_SUBMISSIONS) {
      this.session.submissions.splice(0, this.session.submissions.length - MAX_SUBMISSIONS);
    }
    this.touch();
    this.saveSession();
    return normalized;
  }

  updateSubmission(id, patch) {
    const item = this.session.submissions.find((s) => s.id === id);
    if (!item) return null;
    Object.assign(item, patch);
    this.touch();
    this.saveSession();
    return item;
  }

  deleteSubmission(id) {
    const index = this.session.submissions.findIndex((s) => s.id === id);
    if (index < 0) return null;
    const [removed] = this.session.submissions.splice(index, 1);
    if (removed.externalKey) {
      if (!this.session.ignoredExternalKeys.includes(removed.externalKey)) {
        this.session.ignoredExternalKeys.push(removed.externalKey);
      }
      if (this.session.ignoredExternalKeys.length > 10_000) {
        this.session.ignoredExternalKeys.splice(0, this.session.ignoredExternalKeys.length - 10_000);
      }
    }
    this.touch();
    this.saveSession();
    return removed;
  }

  clearIgnored() {
    this.session.ignoredExternalKeys = [];
    this.touch();
    this.saveSession();
  }

  saveSession(immediate = false) {
    if (!this.session) return;
    this.lastSavedAt = Date.now();
    const payload = JSON.stringify(this.session);
    atomicWrite(this.sessionFile, payload);
  }

  saveSessionDebounced() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveSession(), 400);
  }

  backupSession(reason = "manual") {
    if (!this.session) return;
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      atomicWrite(
        path.join(this.backupDir, `session-${stamp}-${reason}.json`),
        JSON.stringify(this.session),
      );
      const files = fs
        .readdirSync(this.backupDir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => ({ name, mtime: fs.statSync(path.join(this.backupDir, name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      for (const file of files.slice(MAX_BACKUPS)) {
        fs.rmSync(path.join(this.backupDir, file.name), { force: true });
      }
    } catch (error) {
      console.error("[store] 备份失败：", error.message);
    }
  }

  getPublicSettings() {
    const s = this.session.settings;
    return {
      scoreboardMode: s.scoreboardMode || "icpc",
      ccpc: normalizeCcpcSettings(s.ccpc),
      freezeMode: s.freezeMode,
      autoPoll: s.autoPoll,
      team: this.session.team,
      medals: { ...s.medals },
      bigscreen: normalizeBigscreenSettings(s.bigscreen),
      codeforces: {
        ...s.codeforces,
        cookie: s.codeforces.cookie ? "••••••••" : "",
        apiKey: s.codeforces.apiKey ? "••••••••" : "",
        apiSecret: s.codeforces.apiSecret ? "••••••••" : "",
        hasCookie: Boolean(s.codeforces.cookie),
        hasApiKey: Boolean(s.codeforces.apiKey),
        hasApiSecret: Boolean(s.codeforces.apiSecret),
      },
      qoj: {
        ...s.qoj,
        cookie: s.qoj.cookie ? "••••••••" : "",
        hasCookie: Boolean(s.qoj.cookie),
      },
    };
  }

  getPublicSession(now = Date.now()) {
    this.syncClock(now);
    const phase = this.getPhase(now);
    const elapsedMs = this.getElapsed(now);
    const clock = this.session.clock;
    const freeze = this.freezeInfo(now);
    return {
      id: this.session.id,
      status: clock.status,
      phase,
      elapsedMs,
      durationMs: clock.durationMs,
      freezeMs: freeze.freezeMs,
      freezeStartMs: freeze.freezeStartMs,
      freezeActive: freeze.freezeActive,
      freezeEndsInMs: freeze.freezeEndsInMs,
      remainingMs: Math.max(0, clock.durationMs - elapsedMs),
      firstStartedAt: clock.firstStartedAt,
      revision: this.session.revision,
      updatedAt: this.session.updatedAt,
      ranklistMeta: this.session.ranklistMeta,
    };
  }

  getDetectorStatus() {
    const now = Date.now();
    const s = this.session.settings;
    return {
      cf: {
        ...this.session.detectors.cf,
        enabled: s.codeforces.enabled,
        running: Boolean(this._polling?.cf),
        nextAt:
          s.codeforces.enabled && s.autoPoll
            ? (this.session.detectors.cf.lastAttemptAt || 0) +
              s.codeforces.pollSeconds * 1000
            : null,
        now,
      },
      qoj: {
        ...this.session.detectors.qoj,
        enabled: s.qoj.enabled,
        running: Boolean(this._polling?.qoj),
        nextAt:
          s.qoj.enabled && s.autoPoll
            ? (this.session.detectors.qoj.lastAttemptAt || 0) + s.qoj.pollSeconds * 1000
            : null,
        now,
      },
    };
  }
}

export function normalizeCookie(raw) {
  let s = String(raw ?? "").trim();
  if (!s) return "";
  const info = extractCurlInfo(s);
  if (info.isCommandSnippet) {
    s = info.cookie || "";
  } else if (info.cookie && /\b(?:curl|fetch|Invoke-WebRequest)\b/i.test(s)) {
    s = info.cookie;
  }
  if (!s) return "";
  s = s.replace(/^cookie\s*:\s*/i, "");
  s = s.replace(/[\r\n]+/g, "; ");
  if (!s.includes("=")) {
    const token = s.replace(/[^a-zA-Z0-9_-]/g, "");
    if (token.length >= 16) return `__Host-UOJSESSID=${token}`;
  }
  const parts = s
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .filter((part) => part.includes("="));
  const map = new Map();
  for (const part of parts) {
    const i = part.indexOf("=");
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (!key) continue;
    map.set(key, value);
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

export { DEFAULT_USER_AGENT };
