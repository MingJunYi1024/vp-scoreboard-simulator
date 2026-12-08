import {
  buildScoreboard,
  computeCcpcRevealThreshold,
  computeMedalCounts,
  formatClock,
  parseClockInput,
  resolveEffectiveFreezeMs,
} from "./core.js";

/* -------------------------------------------------------------------------- */
/* 基础工具                                                                    */
/* -------------------------------------------------------------------------- */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/* -------------------------------------------------------------------------- */
/* 身份：服务器端（admin）与选手端（player）                                   */
/* -------------------------------------------------------------------------- */

const IDENTITY = {
  token: "vp-player-token",
  adminKey: "vp-admin-key",
  role: "vp-role",
};

function readStored(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeStored(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function readSessionRole() {
  try {
    return sessionStorage.getItem(IDENTITY.role) || "";
  } catch {
    return "";
  }
}

function writeSessionRole(role) {
  try {
    sessionStorage.setItem(IDENTITY.role, role);
  } catch {
    // ignore
  }
}

function authHeaders() {
  const headers = {};
  const token = readStored(IDENTITY.token);
  const adminKey = readStored(IDENTITY.adminKey);
  if (token) headers["X-VP-Token"] = token;
  if (adminKey) headers["X-VP-Admin"] = adminKey;
  return headers;
}

function clearPlayerToken() {
  writeStored(IDENTITY.token, "");
}

function myParticipant() {
  const id = S.myParticipantId || S.viewer?.participantId;
  if (!id) return null;
  return S.participants.find((p) => p.id === id) || null;
}

function participantName(id) {
  if (!id) return "";
  return S.participants.find((p) => p.id === id)?.name || "";
}

const pad2 = (n) => String(n).padStart(2, "0");

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return char;
    }
  });
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

const refs = {
  loading: $("#loadingScreen"),
  welcome: $("#welcomeScreen"),
  welcomeFile: $("#welcomeFile"),
  welcomeImportBtn: $("#welcomeImportBtn"),
  welcomeSampleBtn: $("#welcomeSampleBtn"),
  hiddenRanklistFile: $("#hiddenRanklistFile"),

  roleGate: $("#roleGate"),
  joinGate: $("#joinGate"),
  joinForm: $("#joinForm"),
  joinCode: $("#joinCode"),
  joinTeamName: $("#joinTeamName"),
  joinTeamId: $("#joinTeamId"),
  joinOrg: $("#joinOrg"),
  joinMembers: $("#joinMembers"),
  joinQojUsername: $("#joinQojUsername"),
  joinQojUserId: $("#joinQojUserId"),
  joinQojCookie: $("#joinQojCookie"),
  joinCfFields: $("#joinCfFields"),
  joinCfCookieField: $("#joinCfCookieField"),
  joinCfCookie: $("#joinCfCookie"),
  joinCfHandles: $("#joinCfHandles"),
  joinSyncQoj: $("#joinSyncQoj"),
  joinHint: $("#joinHint"),
  joinSubmitBtn: $("#joinSubmitBtn"),
  joinBack: $("#joinBack"),
  roleAdminKeyToggle: $("#roleAdminKeyToggle"),
  roleAdminKeyBox: $("#roleAdminKeyBox"),
  roleAdminKey: $("#roleAdminKey"),
  roleAdminKeySubmit: $("#roleAdminKeySubmit"),

  roomPill: $("#roomPill"),
  roomDialog: $("#roomDialog"),
  roomCodeValue: $("#roomCodeValue"),
  roomAdminKeyValue: $("#roomAdminKeyValue"),
  roomServerHint: $("#roomServerHint"),
  roomPlatformQoj: $("#roomPlatformQoj"),
  roomPlatformCf: $("#roomPlatformCf"),
  roomHint: $("#roomHint"),
  roomTeamCount: $("#roomTeamCount"),
  roomTeamList: $("#roomTeamList"),
  roomTeamEmpty: $("#roomTeamEmpty"),
  btnCopyRoomCode: $("#btnCopyRoomCode"),
  btnCopyAdminKey: $("#btnCopyAdminKey"),
  btnRoomRegenCode: $("#btnRoomRegenCode"),
  btnRoomRegenKey: $("#btnRoomRegenKey"),
  btnRoomSyncAll: $("#btnRoomSyncAll"),

  playerDialog: $("#playerDialog"),
  playerForm: $("#playerForm"),
  playerSyncState: $("#playerSyncState"),
  playerTeamName: $("#playerTeamName"),
  playerTeamId: $("#playerTeamId"),
  playerOrg: $("#playerOrg"),
  playerMembers: $("#playerMembers"),
  playerQojUsername: $("#playerQojUsername"),
  playerQojUserId: $("#playerQojUserId"),
  playerQojCookie: $("#playerQojCookie"),
  playerSyncEnabled: $("#playerSyncEnabled"),
  playerCfFields: $("#playerCfFields"),
  playerCfHandles: $("#playerCfHandles"),
  playerCfCookieField: $("#playerCfCookieField"),
  playerCfCookie: $("#playerCfCookie"),
  playerHint: $("#playerHint"),
  btnPlayerSave: $("#btnPlayerSave"),
  btnPlayerSync: $("#btnPlayerSync"),
  btnPlayerLeave: $("#btnPlayerLeave"),

  manualTargetWrap: $("#manualTargetWrap"),
  manualTarget: $("#manualTarget"),

  navToggle: $("#navToggle"),
  menuDefault: $("#menuDefault"),
  juryDropdown: $("#juryDropdown"),
  juryToggle: $("#juryToggle"),
  juryMenu: $("#juryMenu"),
  menuPlayIcon: $("#menuPlayIcon"),
  menuPlayText: $("#menuPlayText"),
  menuSubsCount: $("#menuSubsCount"),
  syncDot: $("#syncDot"),
  themeIcon: $("#themeIcon"),
  themeLabel: $("#themeLabel"),

  clockTime: $("#clockTime"),
  modeBadge: $("#modeBadge"),
  phaseBadge: $("#phaseBadge"),
  freezeBadge: $("#freezeBadge"),
  connection: $("#connection"),

  timeline: $("#timeline"),
  timelineFill: $("#timelineFill"),
  freezeZone: $("#freezeZone"),
  timelineTicks: $("#timelineTicks"),
  timelineHandle: $("#timelineHandle"),
  timelineTooltip: $("#timelineTooltip"),

  contestTitle: $("#contestTitle"),
  contestTimer: $("#contestTimer"),
  freezeAlert: $("#freezeAlert"),
  stateAlert: $("#stateAlert"),
  finalRevealBar: $("#finalRevealBar"),
  btnFinalReveal: $("#btnFinalReveal"),

  boardMeta: $("#boardMeta"),
  searchInput: $("#searchInput"),
  btnLocate: $("#btnLocate"),
  btnRefresh: $("#btnRefresh"),
  scoreboard: $("#scoreboard"),
  boardColgroup: $("#boardColgroup"),
  boardHeadRow: $("#boardHeadRow"),
  boardBody: $("#boardBody"),
  boardEmpty: $("#boardEmpty"),
  medalLegend: $("#medal_legend"),
  medalLegendBody: $("#medalLegendBody"),
  statusLegendBody: $("#statusLegendBody"),
  lastUpdate: $("#lastUpdate"),

  settingsDialog: $("#settingsDialog"),
  settingsForm: $("#settingsForm"),
  settingsHint: $("#settingsHint"),
  ccpcOptionsBox: $("#ccpcOptionsBox"),
  ccpcPreviewBox: $("#ccpcPreviewBox"),
  ccpcFixedField: $("#ccpcFixedField"),
  ccpcPercentField: $("#ccpcPercentField"),
  medalPreviewBox: $("#medalPreviewBox"),
  dataSummary: $("#dataSummary"),
  ignoredCount: $("#ignoredCount"),
  btnExport: $("#btnExport"),
  btnImportRanklist: $("#btnImportRanklist"),
  btnLoadSample: $("#btnLoadSample"),
  btnResetSession: $("#btnResetSession"),
  btnClearIgnored: $("#btnClearIgnored"),

  detectDialog: $("#detectDialog"),
  detectForm: $("#detectForm"),
  detectHint: $("#detectHint"),
  detectCfEnabled: $("#detectCfEnabled"),
  detectCfUrl: $("#detectCfUrl"),
  detectCfHandles: $("#detectCfHandles"),
  detectCfCookie: $("#detectCfCookie"),
  detectCfClearCookie: $("#detectCfClearCookie"),
  detectCfClearRow: $("#detectCfClearRow"),
  detectCfSync: $("#detectCfSync"),
  detectCfState: $("#detectCfState"),
  detectCfResult: $("#detectCfResult"),
  detectQojEnabled: $("#detectQojEnabled"),
  detectQojContestUrl: $("#detectQojContestUrl"),
  detectQojUsername: $("#detectQojUsername"),
  detectQojCookie: $("#detectQojCookie"),
  detectQojClearCookie: $("#detectQojClearCookie"),
  detectQojClearRow: $("#detectQojClearRow"),
  detectQojStart: $("#detectQojStart"),
  detectQojStartNow: $("#detectQojStartNow"),
  detectQojStartClear: $("#detectQojStartClear"),
  detectQojSync: $("#detectQojSync"),
  detectQojState: $("#detectQojState"),
  detectQojResult: $("#detectQojResult"),

  submitDialog: $("#submitDialog"),
  submitForm: $("#submitForm"),
  submitClockPill: $("#submitClockPill"),
  submitPlatQoj: $("#submitPlatQoj"),
  submitPlatCf: $("#submitPlatCf"),
  submitPlatformNote: $("#submitPlatformNote"),
  submitQojState: $("#submitQojState"),
  submitCfState: $("#submitCfState"),
  btnSubmitOpenDetect: $("#btnSubmitOpenDetect"),
  submitQuickConfig: $("#submitQuickConfig"),
  submitQuickTitle: $("#submitQuickTitle"),
  submitQuickUrlLabel: $("#submitQuickUrlLabel"),
  submitQuickUrl: $("#submitQuickUrl"),
  submitQuickCookieLabel: $("#submitQuickCookieLabel"),
  submitQuickCookie: $("#submitQuickCookie"),
  btnSubmitSaveQuick: $("#btnSubmitSaveQuick"),
  submitQuickHint: $("#submitQuickHint"),
  submitProblemTitle: $("#submitProblemTitle"),
  submitProblems: $("#submitProblems"),
  submitLang: $("#submitLang"),
  btnRefreshLangs: $("#btnRefreshLangs"),
  submitDropZone: $("#submitDropZone"),
  submitFileInput: $("#submitFileInput"),
  submitFileName: $("#submitFileName"),
  submitCode: $("#submitCode"),
  submitCodeStats: $("#submitCodeStats"),
  submitResultBox: $("#submitResultBox"),
  submitAutoStart: $("#submitAutoStart"),
  submitHint: $("#submitHint"),
  submitSendBtn: $("#submitSendBtn"),

  manualDialog: $("#manualDialog"),
  manualForm: $("#manualForm"),
  manualProblems: $("#manualProblems"),
  manualProblemHint: $("#manualProblemHint"),
  verdictPicker: $("#verdictPicker"),
  attemptWrap: $("#attemptWrap"),
  manualAttempt: $("#manualAttempt"),
  attemptHint: $("#attemptHint"),
  manualTime: $("#manualTime"),
  manualTimeNow: $("#manualTimeNow"),
  manualPreview: $("#manualPreview"),
  manualFreezeNote: $("#manualFreezeNote"),
  manualSubmitBtn: $("#manualSubmitBtn"),

  subsDialog: $("#subsDialog"),
  subsCount: $("#subsCount"),
  detectorList: $("#detectorList"),
  cfStatus: $("#cfStatus"),
  qojStatus: $("#qojStatus"),
  syncSummary: $("#syncSummary"),
  submissionList: $("#submissionList"),
  subsEmpty: $("#subsEmpty"),
  btnSubmitFromSubs: $("#btnSubmitFromSubs"),
  btnManualFromSubs: $("#btnManualFromSubs"),

  teamDialog: $("#teamDialog"),
  detailTeamName: $("#detailTeamName"),
  teamDetailBody: $("#teamDetailBody"),

  confirmDialog: $("#confirmDialog"),
  confirmTitle: $("#confirmTitle"),
  confirmMessage: $("#confirmMessage"),
  confirmOk: $("#confirmOk"),
  confirmCancel: $("#confirmCancel"),

  toasts: $("#toasts"),
};

const S = {
  ranklist: null,
  session: null,
  team: null,
  settings: null,
  submissions: [],
  detectors: null,
  ignoredCount: 0,
  board: null,
  search: "",
  previewMs: null,
  dragActive: false,
  connected: false,
  initialLoaded: false,
  sseOpenedOnce: false,
  sse: null,
  lastPhase: null,
  lastFreeze: null,
  finalRevealed: false,
  manualProblem: null,
  manualVerdict: "AC",
  manualTargetId: null,
  joinPlatform: null,
  submitSource: "qoj",
  submitProblem: null,
  submitFileName: "",
  submitReadiness: null,
  submitLangCache: { qoj: null, cf: null },
  submitBusy: false,
  detectBusy: null,
  lastBoardSignature: "",
  lastBoardSecond: -1,
  lastClockSecond: -1,
  lastUpdateMinute: -1,
  viewer: { role: "guest", participantId: null, local: false },
  room: null,
  adminKey: "",
  participants: [],
  multiTeam: false,
  myParticipantId: null,
  booted: false,
  heartbeatTimer: null,
};

/* -------------------------------------------------------------------------- */
/* 时钟                                                                        */
/*                                                                             */
/* 关键点：所有时间都以“服务端时钟”为准。                                       */
/*  - offsetMs 让我们随时算出“服务端现在几点”，不依赖定时器是否被节流；          */
/*  - anchor 记录一次服务端采样（elapsed + serverNow），之后按真实时间外推；      */
/*  - 迟到的 tick（后台标签页排队）会被丢弃，永远不会把时钟往回拨；               */
/*  - 页面隐藏时停止渲染，回到前台立刻重新对时并整表重绘。                        */
/* -------------------------------------------------------------------------- */

const clock = {
  offsetMs: 0,
  hasOffset: false,
  anchorElapsedMs: 0,
  anchorServerMs: 0,
  status: "ready",
  syncedAt: 0,
  lastServerNow: 0,
};

function durationMs() {
  return S.ranklist?.contest?.durationMs || S.session?.durationMs || 5 * 3600 * 1000;
}

function freezeMs() {
  if (S.settings?.freezeMode === "off") return 0;
  const raw = S.ranklist?.contest?.freezeMs ?? S.session?.freezeMs ?? 0;
  return resolveEffectiveFreezeMs(raw, durationMs(), S.settings?.scoreboardMode);
}

function freezeStartMs() {
  return Math.max(0, durationMs() - freezeMs());
}

function serverNow() {
  return Date.now() + clock.offsetMs;
}

function projectedElapsed(atServerMs = serverNow()) {
  const base = clamp(clock.anchorElapsedMs, 0, durationMs());
  if (clock.status !== "running") return base;
  return clamp(base + Math.max(0, atServerMs - clock.anchorServerMs), 0, durationMs());
}

function displayElapsed() {
  if (S.previewMs != null) return clamp(S.previewMs, 0, durationMs());
  return projectedElapsed();
}

/**
 * 应用一次服务端采样。
 * force=true 用于 seek / start / pause 这类“时间可以倒退”的显式操作。
 */
function applyClockSample(sample, { force = false } = {}) {
  if (!sample) return;
  const sNow = Number(sample.serverNow);
  const elapsed = Number(sample.elapsedMs);
  if (!Number.isFinite(sNow) || !Number.isFinite(elapsed)) return;

  // 估计服务端与本机的时差；偏差过大说明这条消息是排队很久的旧消息。
  const measured = sNow - Date.now();
  if (!clock.hasOffset) {
    clock.offsetMs = measured;
    clock.hasOffset = true;
  } else if (Math.abs(measured - clock.offsetMs) < 5000) {
    // 轻微抖动做平滑，避免每秒跳动几毫秒。
    clock.offsetMs = clock.offsetMs * 0.7 + measured * 0.3;
  }

  // 乱序 / 过期采样直接丢弃。
  if (!force && clock.anchorServerMs && sNow + 50 < clock.anchorServerMs) return;

  let next = clamp(elapsed, 0, durationMs());
  if (!force && clock.status === "running" && sample.status === "running") {
    // 单调保护：tick 迟到时按外推值走，绝不回拨。
    next = Math.max(next, projectedElapsed(sNow));
  }

  clock.anchorElapsedMs = next;
  clock.anchorServerMs = sNow;
  clock.status = sample.status || clock.status;
  clock.syncedAt = Date.now();
  clock.lastServerNow = sNow;
}

function resetClockFromSession(session) {
  if (!session) {
    clock.anchorElapsedMs = 0;
    clock.anchorServerMs = 0;
    clock.status = "ready";
    return;
  }
  applyClockSample(
    {
      serverNow: Number(session.serverNow) || serverNow(),
      elapsedMs: session.elapsedMs,
      status: session.status,
    },
    { force: true },
  );
}

function localPhase() {
  if (!S.session) return "ready";
  const elapsed = displayElapsed();
  const total = durationMs();
  if (S.session.status === "ready") return elapsed > 0 ? "paused" : "ready";
  if (elapsed >= total - 200) return "finished";
  if (S.session.status === "paused") return "paused";
  if (S.session.status === "finished") return "finished";
  return "running";
}

function localFreeze() {
  const elapsed = displayElapsed();
  const phase = localPhase();
  return (
    freezeMs() > 0 &&
    phase !== "ready" &&
    phase !== "finished" &&
    elapsed >= freezeStartMs() &&
    elapsed < durationMs()
  );
}

/* -------------------------------------------------------------------------- */
/* 网络                                                                        */
/* -------------------------------------------------------------------------- */

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...authHeaders(),
      ...(options.headers || {}),
    },
    cache: "no-store",
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    // ignore
  }
  if (!response.ok) {
    throw new Error(data?.error || data?.message || `请求失败（HTTP ${response.status}）`);
  }
  if (data && data.error) throw new Error(data.error);
  return data;
}

function postJson(path, body = {}) {
  return api(path, { method: "POST", body: JSON.stringify(body) });
}

/* -------------------------------------------------------------------------- */
/* 提示                                                                        */
/* -------------------------------------------------------------------------- */

let toastSeq = 0;

function toast(message, type = "info", title = "", timeout = 4200) {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.dataset.toastId = String(++toastSeq);
  const icons = { ok: "✓", error: "!", warn: "!", info: "i" };
  const icon = document.createElement("span");
  icon.className = "toast-icon";
  icon.textContent = icons[type] || "·";
  const copy = document.createElement("div");
  if (title) {
    const strong = document.createElement("strong");
    strong.textContent = title;
    copy.appendChild(strong);
  }
  copy.appendChild(document.createTextNode(message));
  el.append(icon, copy);
  refs.toasts.appendChild(el);
  while (refs.toasts.children.length > 4) refs.toasts.firstElementChild.remove();
  setTimeout(() => {
    el.style.transition = "opacity .2s ease, transform .2s ease";
    el.style.opacity = "0";
    el.style.transform = "translateY(6px)";
    setTimeout(() => el.remove(), 220);
  }, timeout);
}

/* -------------------------------------------------------------------------- */
/* 主题                                                                        */
/* -------------------------------------------------------------------------- */

function applyTheme(theme, persist = true) {
  const next = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  document.documentElement.style.colorScheme = next;
  if (persist) {
    try {
      localStorage.setItem("vp-theme", next);
    } catch {
      // ignore
    }
  }
  if (refs.themeIcon) {
    refs.themeIcon.setAttribute("href", next === "dark" ? "#i-sun" : "#i-moon");
  }
  if (refs.themeLabel) {
    refs.themeLabel.textContent = next === "dark" ? "浅色主题" : "深色主题";
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", next === "dark" ? "#0d1117" : "#ffffff");
}

function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
}

/* -------------------------------------------------------------------------- */
/* 格式化                                                                      */
/* -------------------------------------------------------------------------- */

function formatShort(ms) {
  return formatClock(ms, { hideHours: true });
}

function formatWallClock(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function timeAgo(ts) {
  if (!ts) return "尚未同步";
  const diff = Math.max(0, Date.now() - Number(ts));
  if (diff < 8000) return "刚刚";
  if (diff < 60_000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

function toLocalDatetimeValue(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(
    d.getMinutes(),
  )}:${pad2(d.getSeconds())}`;
}

function fromLocalDatetimeValue(value) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function resultLabel(verdict) {
  const v = String(verdict || "").toUpperCase();
  const labels = {
    AC: "AC",
    FB: "AC",
    WA: "WA",
    TLE: "TLE",
    MLE: "MLE",
    RTE: "RE",
    RE: "RE",
    CE: "CE",
    OLE: "OLE",
    PE: "PE",
    FAIL: "FAIL",
    SKIPPED: "SKIP",
    PENDING: "PENDING",
    UKE: "UKE",
    HACKED: "HACK",
  };
  return labels[v] || v || "?";
}

function sourceLabel(source) {
  return source === "cf" ? "Codeforces" : source === "qoj" ? "QOJ" : "手动补录";
}

function initials(name) {
  const text = String(name || "").trim();
  if (!text) return "VP";
  if (/[\u3400-\u9fff]/.test(text)) return [...text.replace(/\s+/g, "")].slice(0, 2).join("");
  const words = text.split(/[\s_-]+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return text.slice(0, 2).toUpperCase();
}

/* -------------------------------------------------------------------------- */
/* 奖牌与题目色                                                                */
/* -------------------------------------------------------------------------- */

const MEDAL_META = {
  gold: { label: "金牌", en: "Gold" },
  silver: { label: "银牌", en: "Silver" },
  bronze: { label: "铜牌", en: "Bronze" },
};

function medalIcon(medal) {
  if (!MEDAL_META[medal]) return "";
  return `<svg class="medal-icon ${medal}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7.1 2 10 7H6L3.4 2h3.7zm9.8 0L14 7h4l2.6-5h-3.7zM12 8a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10z"/></svg>`;
}

function parseHexColor(value) {
  let hex = String(value || "").replace("#", "").trim();
  if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return [222, 226, 230];
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

function rgbToHex(rgb) {
  return `#${rgb
    .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0"))
    .join("")}`;
}

function foregroundFor(rgb) {
  const [r, g, b] = rgb.map((value) => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.42 ? "#000000" : "#ffffff";
}

/** 复刻 DOMjudge 的题目徽章：背景为题目颜色，边框压暗 64，前景按对比度取黑/白。 */
function problemBadge(problem) {
  const rgb = parseHexColor(problem.color);
  const border = rgbToHex(rgb.map((v) => Math.max(v - 64, 0)));
  const fg = foregroundFor(rgb);
  return `<span class="badge problem-badge" style="background-color:${rgbToHex(
    rgb,
  )};border:1px solid ${border}"><span style="color:${fg}">${escapeHtml(problem.alias)}</span></span>`;
}

/* -------------------------------------------------------------------------- */
/* 状态接收                                                                    */
/* -------------------------------------------------------------------------- */

function applyTick(tick) {
  if (!S.session || !tick?.session) return;
  const prevPhase = S.lastPhase;
  const prevFreeze = S.lastFreeze;
  S.session = { ...S.session, ...tick.session };
  applyClockSample({
    serverNow: tick.serverNow,
    elapsedMs: tick.session.elapsedMs,
    status: tick.session.status,
  });

  const phase = localPhase();
  const frozen = localFreeze();
  if (prevPhase && phase !== prevPhase && phase === "finished") {
    toast("封榜解除，终榜已经生成。", "ok", "比赛结束");
  }
  if (prevFreeze === false && frozen === true) {
    toast(
      S.settings?.freezeMode === "all"
        ? "最后一小时：全榜冻结，包括本队。"
        : "最后一小时：对手成绩冻结，本队保持实时。",
      "warn",
      "进入封榜",
      5200,
    );
  }
  S.lastPhase = phase;
  S.lastFreeze = frozen;
  updateClockUI(true);
}

function applyState(data, { full = false, notify = false } = {}) {
  if (!data) return;
  const hadRanklist = Boolean(S.ranklist);
  const oldKey = S.ranklist
    ? `${S.ranklist.importedAt}|${S.ranklist.contest?.title}|${S.ranklist.problems?.length}`
    : "";
  if (full || Object.prototype.hasOwnProperty.call(data, "ranklist")) {
    S.ranklist = data.ranklist || null;
  }
  const changed =
    Boolean(S.ranklist) &&
    oldKey !== `${S.ranklist.importedAt}|${S.ranklist.contest?.title}|${S.ranklist.problems?.length}`;

  S.session = data.session || null;
  S.team = data.team || data.settings?.team || S.team;
  S.settings = data.settings || S.settings;
  S.detectors = data.detectors || S.detectors;
  S.ignoredCount = Number(data.ignoredCount) || 0;
  S.submissions = Array.isArray(data.submissions) ? data.submissions : [];

  if (data.viewer) S.viewer = data.viewer;
  if (Object.prototype.hasOwnProperty.call(data, "room")) S.room = data.room;
  if (data.adminKey) S.adminKey = data.adminKey;
  S.participants = Array.isArray(data.participants) ? data.participants : S.participants;
  if (data.multiTeam != null) S.multiTeam = Boolean(data.multiTeam);
  if (S.viewer.role === "player" && S.viewer.participantId) {
    S.myParticipantId = S.viewer.participantId;
  }
  if (
    data.viewer &&
    data.viewer.role === "guest" &&
    readStored(IDENTITY.token) &&
    readSessionRole() === "player"
  ) {
    clearPlayerToken();
  }
  applyRoleUI();

  if (S.session) {
    resetClockFromSession({ ...S.session, serverNow: data.serverNow });
    S.lastPhase = localPhase();
    S.lastFreeze = localFreeze();
  }

  if (!S.ranklist) {
    showWelcome();
    hideLoading();
    return;
  }

  hideWelcome();
  if (!hadRanklist || changed) {
    S.lastBoardSignature = "";
    S.lastBoardSecond = -1;
    S.manualProblem = null;
    S.search = "";
    if (refs.searchInput) refs.searchInput.value = "";
    buildTimelineTicks();
    document.title = `Scoreboard - ${S.ranklist.contest.title} - DOMjudge`;
  }

  updateHeaderInfo();
  updateClockUI(true);
  renderDetectors();
  renderSubmissions();
  refreshBoard(true);
  S.lastBoardSecond = Math.floor(displayElapsed() / 1000);
  if (refs.settingsDialog.open) updateDataSummary();
  else fillSettingsForm();

  if (notify && Array.isArray(data.newSubmissionIds) && data.newSubmissionIds.length) {
    notifyNewSubmissions(data.newSubmissionIds);
  }
  if (full) {
    hideLoading();
    S.initialLoaded = true;
  }
}

function applySessionResponse(session) {
  if (!session) return;
  S.session = { ...S.session, ...session, serverNow: serverNow() };
  S.previewMs = null;
  resetClockFromSession(S.session);
  S.lastPhase = localPhase();
  S.lastFreeze = localFreeze();
  updateClockUI(true);
  refreshBoard(true);
}

async function loadState({ silent = false } = {}) {
  try {
    const data = await api("/api/state");
    applyState(data, { full: true });
    if (!silent) setConnection(true);
    if (!S.booted) maybeBootAfterLoad();
    return true;
  } catch (error) {
    if (!S.initialLoaded) {
      const label = refs.loading.querySelector("p");
      if (label) label.textContent = "无法连接本地服务，正在重试…";
      setTimeout(() => loadState({ silent: true }), 1800);
    } else if (!silent) {
      toast(error.message, "error", "恢复现场失败");
    }
    return false;
  }
}

/** 轻量对时：只取时钟，不下载整份榜单。 */
async function resyncClock() {
  try {
    const data = await api("/api/clock");
    if (!data?.session) return;
    S.session = { ...S.session, ...data.session };
    applyClockSample(
      {
        serverNow: data.serverNow,
        elapsedMs: data.session.elapsedMs,
        status: data.session.status,
      },
      { force: false },
    );
    S.lastPhase = localPhase();
    S.lastFreeze = localFreeze();
    updateClockUI(true);
    refreshBoard();
  } catch {
    // 对时失败不影响本地外推，下一次 tick 会补上。
  }
}

function setConnection(online) {
  S.connected = Boolean(online);
  refs.connection.classList.toggle("online", S.connected);
  refs.connection.title = S.connected ? "已连接本地服务" : "连接中断，正在重连";
}

function hideLoading() {
  refs.loading.classList.add("done");
  setTimeout(() => {
    if (refs.loading.classList.contains("done")) refs.loading.hidden = true;
  }, 380);
}

function showWelcome() {
  refs.welcome.hidden = false;
  refs.loading.hidden = true;
}

function hideWelcome() {
  refs.welcome.hidden = true;
}

/* -------------------------------------------------------------------------- */
/* 身份入口：管理员 / 选手                                                     */
/* -------------------------------------------------------------------------- */

function applyRoleUI() {
  const role = S.viewer?.role || "guest";
  document.body.dataset.viewerRole = role;
  $$("[data-admin-only]").forEach((el) => {
    el.hidden = role !== "admin";
  });
  $$("[data-player-only]").forEach((el) => {
    el.hidden = role !== "player";
  });
  if (!refs.roomPill) return;
  if (role === "admin" && S.room?.code) {
    refs.roomPill.hidden = false;
    refs.roomPill.dataset.action = "room";
    refs.roomPill.style.cursor = "pointer";
    refs.roomPill.title = "点击打开比赛管理";
    refs.roomPill.innerHTML = `房间 <strong>${escapeHtml(S.room.code)}</strong> · ${
      S.room.platform === "cf" ? "CF" : "QOJ"
    }`;
  } else if (role === "player") {
    const me = myParticipant();
    refs.roomPill.hidden = false;
    refs.roomPill.dataset.action = "player";
    refs.roomPill.style.cursor = "pointer";
    refs.roomPill.title = "点击修改我的队伍";
    refs.roomPill.innerHTML = `队伍 <strong>${escapeHtml(me?.name || "未命名")}</strong> · ${
      (S.room?.platform || "qoj") === "cf" ? "CF" : "QOJ"
    }`;
  } else {
    refs.roomPill.hidden = true;
    refs.roomPill.textContent = "";
    delete refs.roomPill.dataset.action;
  }
}

function showRoleGate() {
  if (!refs.roleGate) return;
  refs.roleGate.hidden = false;
  refs.joinGate.hidden = true;
  refs.welcome.hidden = true;
  hideLoading();
}

function hideRoleGates() {
  if (refs.roleGate) refs.roleGate.hidden = true;
  if (refs.joinGate) refs.joinGate.hidden = true;
}

function updateJoinPlatformFields() {
  const platform = S.joinPlatform || S.room?.platform || "qoj";
  if (refs.joinCfFields) refs.joinCfFields.hidden = platform !== "cf";
  if (refs.joinCfCookieField) refs.joinCfCookieField.hidden = platform !== "cf";
}

function showJoinGate(message = "") {
  if (!refs.joinGate) return;
  refs.roleGate.hidden = true;
  refs.joinGate.hidden = false;
  refs.welcome.hidden = true;
  hideLoading();
  if (refs.joinHint) refs.joinHint.textContent = message;
  if (refs.joinCode && !refs.joinCode.value && S.room?.code) {
    refs.joinCode.value = S.room.code;
  }
  updateJoinPlatformFields();
}

function resumeBoot() {
  hideRoleGates();
  if (!S.booted) {
    S.booted = true;
    hideLoading();
    connectSSE();
    if (rafId) cancelAnimationFrame(rafId);
    frame();
    startHeartbeat();
  } else {
    loadState({ silent: true });
  }
  if (!S.ranklist) showWelcome();
}

async function lookupJoinRoom(code) {
  const value = String(code || "").trim().toUpperCase();
  if (!value) return null;
  try {
    const info = await api(`/api/room/lookup?code=${encodeURIComponent(value)}`);
    S.joinPlatform = info.room?.platform || "qoj";
    updateJoinPlatformFields();
    return info;
  } catch {
    return null;
  }
}

async function chooseRole(role) {
  if (role === "admin") {
    writeSessionRole("admin");
    if (S.viewer.role === "admin") {
      hideRoleGates();
      resumeBoot();
      return;
    }
    // 远程管理员：清掉选手令牌（令牌优先级高于管理密钥），再输入管理密钥。
    clearPlayerToken();
    if (refs.roleAdminKeyBox) refs.roleAdminKeyBox.hidden = false;
    refs.roleAdminKey?.focus();
    if (refs.roleAdminKeyToggle) {
      refs.roleAdminKeyToggle.textContent = S.viewer.local
        ? "本机访问无需密钥，点击“进入”即可"
        : "请输入服务器端显示的管理密钥";
    }
    return;
  }
  writeSessionRole("player");
  if (S.viewer.role === "player") {
    hideRoleGates();
    resumeBoot();
    return;
  }
  clearPlayerToken();
  S.joinPlatform = S.room?.platform || "qoj";
  showJoinGate("请输入管理员提供的房间码与队伍信息。");
}

async function submitAdminKey() {
  const key = refs.roleAdminKey?.value.trim() || "";
  if (!key && !S.viewer.local) {
    toast("请填写管理密钥。", "warn");
    return;
  }
  if (key) writeStored(IDENTITY.adminKey, key);
  const ok = await loadState({ silent: true });
  if (!ok) return;
  if (S.viewer.role === "admin") {
    writeSessionRole("admin");
    hideRoleGates();
    toast("已进入服务器端。", "ok", "管理员");
    resumeBoot();
  } else {
    writeStored(IDENTITY.adminKey, "");
    toast("管理密钥不正确，或服务器不在本机。", "error", "无法进入");
  }
}

async function joinRoom(event) {
  event?.preventDefault();
  if (!refs.joinForm) return;
  const code = refs.joinCode.value.trim().toUpperCase();
  if (!code) {
    refs.joinHint.textContent = "请填写房间码。";
    return;
  }
  if (!refs.joinTeamName.value.trim()) {
    refs.joinHint.textContent = "请填写队名。";
    refs.joinTeamName.focus();
    return;
  }
  const teamId = refs.joinTeamId?.value.trim() || "";
  if (!teamId) {
    refs.joinHint.textContent = "请设置团队 ID（加入后不能修改）。";
    refs.joinTeamId?.focus();
    return;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/.test(teamId)) {
    refs.joinHint.textContent =
      "团队 ID 只能包含字母、数字、下划线和短横线，长度 2–24，且以字母或数字开头。";
    refs.joinTeamId?.focus();
    return;
  }
  refs.joinSubmitBtn.disabled = true;
  refs.joinHint.textContent = "正在加入…";
  try {
    const platform = S.joinPlatform || "qoj";
    const res = await postJson("/api/room/join", {
      code,
      teamId,
      name: refs.joinTeamName.value.trim(),
      organization: refs.joinOrg.value.trim(),
      members: refs.joinMembers.value,
      qojUsername: refs.joinQojUsername.value.trim(),
      qojUserId: refs.joinQojUserId.value.trim(),
      qojCookie: refs.joinQojCookie.value.trim(),
      syncQoj: refs.joinSyncQoj.checked,
      cfHandles: platform === "cf" ? refs.joinCfHandles.value.trim() : "",
      cfCookie: platform === "cf" ? refs.joinCfCookie.value.trim() : "",
    });
    if (!res.token) throw new Error("服务器没有返回登录令牌。");
    writeStored(IDENTITY.token, res.token);
    writeSessionRole("player");
    S.myParticipantId = res.participant?.id || null;
    refs.joinQojCookie.value = "";
    if (refs.joinCfCookie) refs.joinCfCookie.value = "";
    await loadState({ silent: true });
    hideRoleGates();
    resumeBoot();
    toast(
      `已加入：${res.participant?.name || refs.joinTeamName.value.trim()}（团队 ID：${
        res.participant?.id || teamId
      }）`,
      "ok",
      "选手登录成功",
    );
  } catch (error) {
    refs.joinHint.textContent = error.message;
  } finally {
    refs.joinSubmitBtn.disabled = false;
  }
}

function resolveEntry() {
  const stored = readSessionRole();
  const role = S.viewer?.role || "guest";
  if (role === "player") {
    S.myParticipantId = S.viewer.participantId;
    hideRoleGates();
    return true;
  }
  if (role === "admin" && stored === "admin") {
    hideRoleGates();
    return true;
  }
  if (stored === "player") {
    clearPlayerToken();
    showJoinGate("登录状态已失效，请重新加入比赛。");
    return false;
  }
  if (stored === "admin") {
    showRoleGate();
    toast("管理密钥无效或已更换，请重新输入。", "error", "无法进入服务器端");
    return false;
  }
  showRoleGate();
  return false;
}

function maybeBootAfterLoad() {
  if (S.booted) return;
  if (!resolveEntry()) return;
  resumeBoot();
}

function startHeartbeat() {
  if (S.heartbeatTimer) return;
  const beat = () => {
    if (document.hidden || S.viewer?.role !== "player") return;
    api("/api/room/heartbeat", { method: "POST", body: "{}" }).catch(() => {});
  };
  beat();
  S.heartbeatTimer = setInterval(beat, 30_000);
}

/* -------------------------------------------------------------------------- */
/* 顶部信息与时钟 UI                                                           */
/* -------------------------------------------------------------------------- */

function updateHeaderInfo() {
  if (!S.ranklist) return;
  refs.contestTitle.textContent = S.ranklist.contest.title;
  refs.contestTitle.title = S.ranklist.contest.title;
  updateModeAndMeta(S.board);
  refs.menuSubsCount.textContent = String(S.submissions.length);
  refs.subsCount.textContent = String(S.submissions.length);
}

function updateModeAndMeta(board) {
  if (!S.ranklist) return;
  const isCcpc = (board?.scoreboardMode || S.settings?.scoreboardMode) === "ccpc";
  const ownTeamCount = Array.isArray(board?.ownRows)
    ? board.ownRows.length
    : Array.isArray(board?.rows)
      ? board.rows.filter((row) => row.isOwn).length
      : S.multiTeam
        ? S.participants.length
        : 0;
  const baseMeta = `${S.ranklist.teams.length + ownTeamCount} teams · ${
    S.ranklist.problems.length
  } problems · ${S.ranklist.sourceName || "本地榜单"}`;
  if (isCcpc && board?.ccpc?.blindActive) {
    refs.boardMeta.textContent = `${baseMeta} · CCPC 新榜（公开阈值 ${board.ccpc.threshold} AC · 已公开 ${board.ccpc.revealedIndices.length}/${S.ranklist.problems.length} 题）`;
  } else if (isCcpc) {
    refs.boardMeta.textContent = `${baseMeta} · CCPC 新榜（已封榜/终榜，恢复 XCPC 固定题目顺序）`;
  } else {
    refs.boardMeta.textContent = baseMeta;
  }

  if (refs.modeBadge) {
    refs.modeBadge.hidden = !isCcpc;
    if (isCcpc) {
      if (board?.ccpc?.blindActive) {
        refs.modeBadge.textContent = `CCPC 新榜 · 公开 ${board.ccpc.revealedIndices.length}/${S.ranklist.problems.length}`;
        refs.modeBadge.className = "badge mode-badge ccpc-blind";
      } else {
        refs.modeBadge.textContent = "CCPC 新榜 · 恢复 XCPC 列";
        refs.modeBadge.className = "badge mode-badge ccpc-frozen";
      }
    }
  }
}

function phaseLabel(phase) {
  if (S.session && !S.session.firstStartedAt && phase === "paused") return "预览";
  if (S.session && !S.session.firstStartedAt && phase === "finished") return "预览终榜";
  return { ready: "准备中", running: "进行中", paused: "已暂停", finished: "终榜" }[phase] || "准备中";
}

function updateClockUI(force = false) {
  if (!S.ranklist) return;
  const elapsed = displayElapsed();
  const second = Math.floor(elapsed / 1000);
  if (!force && second === S.lastClockSecond && !S.dragActive) return;
  S.lastClockSecond = second;

  const phase = localPhase();
  const total = durationMs();
  const frozen = localFreeze();
  const remaining = Math.max(0, total - elapsed);

  refs.clockTime.textContent = formatClock(elapsed);
  refs.phaseBadge.textContent = phaseLabel(phase);
  refs.phaseBadge.className = `badge phase-badge ${phase}`;
  refs.freezeBadge.hidden = !frozen;

  refs.menuPlayIcon.querySelector("use")?.setAttribute("href", phase === "running" ? "#i-pause" : "#i-play");
  refs.menuPlayText.textContent =
    phase === "running"
      ? "暂停 VP"
      : phase === "finished"
        ? "已终榜"
        : phase === "ready"
          ? "开始 VP"
          : S.session?.firstStartedAt
            ? "继续 VP"
            : "从此刻开始";

  // DOMjudge 的 “started: .. - ends: ..” 语义：真实墙钟时间。
  if (phase === "ready") {
    refs.contestTimer.textContent = "not started";
  } else if (phase === "finished") {
    refs.contestTimer.textContent = "final standings";
  } else {
    const startedAt = Number(S.session?.firstStartedAt) || Date.now();
    refs.contestTimer.textContent = `started: ${formatWallClock(startedAt)} - ends: ${formatWallClock(
      startedAt + total,
    )}`;
  }

  const pct = total > 0 ? (elapsed / total) * 100 : 0;
  refs.timelineFill.style.width = `${pct}%`;
  refs.timelineHandle.style.left = `${pct}%`;
  refs.timelineTooltip.style.left = `${pct}%`;
  refs.timelineTooltip.textContent = `${formatClock(elapsed)} / ${formatClock(total)}`;
  refs.timeline.setAttribute("aria-valuenow", String(second));
  refs.timeline.setAttribute("aria-valuemax", String(Math.floor(total / 1000)));
  refs.timeline.setAttribute("aria-valuetext", `${formatClock(elapsed)} of ${formatClock(total)}`);

  const hasFreeze = freezeMs() > 0;
  refs.freezeZone.hidden = !hasFreeze;
  if (hasFreeze) {
    refs.freezeZone.style.left = `${(freezeStartMs() / total) * 100}%`;
    refs.freezeZone.style.width = `${(freezeMs() / total) * 100}%`;
  }

  if (refs.submitDialog?.open && refs.submitClockPill) {
    refs.submitClockPill.textContent = formatClock(elapsed);
  }
  updateAlerts(phase, frozen, remaining);
}

function updateAlerts(phase, frozen, remaining) {
  if (frozen) {
    const minutes = Math.round(freezeMs() / 60000);
    const extra =
      S.settings?.freezeMode === "all"
        ? " · 全榜冻结（含本队）"
        : " · 本队成绩保持实时";
    refs.freezeAlert.hidden = false;
    refs.freezeAlert.innerHTML = `The scoreboard was frozen with ${minutes} minutes remaining - solutions submitted in the last ${minutes} minutes of the contest are not shown.<span class="text-muted">${extra}</span>`;
  } else {
    refs.freezeAlert.hidden = true;
    refs.freezeAlert.textContent = "";
  }

  if (phase === "ready") {
    refs.stateAlert.hidden = false;
    refs.stateAlert.innerHTML =
      "比赛尚未开始。按 <kbd>Space</kbd> 或打开 <strong>Jury → 开始 VP</strong>，榜单会按真实时间推进。";
  } else if (phase === "paused") {
    refs.stateAlert.hidden = false;
    refs.stateAlert.innerHTML = `已暂停在 <strong>${formatClock(
      displayElapsed(),
    )}</strong>。拖动顶部进度条可回看，继续后从该时刻开始计时。`;
  } else if (phase === "finished") {
    refs.stateAlert.hidden = false;
    refs.stateAlert.innerHTML = S.finalRevealed
      ? "终榜：封榜已解除，最后一小时的所有提交都已计入。"
      : "终榜已封存：主榜仍停在封榜时刻，点下方「查看最终结果」公示完整终榜。";
  } else {
    refs.stateAlert.hidden = true;
    refs.stateAlert.textContent = "";
  }

  if (refs.finalRevealBar) {
    refs.finalRevealBar.hidden = !(phase === "finished" && !S.finalRevealed && freezeMs() > 0);
  }

  if (frozen) {
    refs.freezeBadge.title = `${formatClock(remaining)} 后解冻`;
  }
}

function buildTimelineTicks() {
  if (!S.ranklist) return;
  const total = durationMs();
  const parts = [];
  const step = 3600 * 1000;
  for (let t = step; t < total; t += step) {
    parts.push(`<i style="left:${(t / total) * 100}%"></i>`);
  }
  refs.timelineTicks.innerHTML = parts.join("");
}

function updateLastUpdate() {
  const now = new Date();
  const minute = Math.floor(now.getTime() / 60000);
  if (minute === S.lastUpdateMinute) return;
  S.lastUpdateMinute = minute;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const offset = -now.getTimezoneOffset() / 60;
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  const tz = `${sign}${pad2(Math.floor(abs))}${abs % 1 ? ":" + pad2(Math.round((abs % 1) * 60)) : ""}`;
  refs.lastUpdate.textContent = `${pad2(now.getDate())} ${months[now.getMonth()]} ${now.getFullYear()} ${pad2(
    now.getHours(),
  )}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())} ${tz}`;
}

/* -------------------------------------------------------------------------- */
/* 榜单渲染                                                                    */
/* -------------------------------------------------------------------------- */

function teamSearchText(row) {
  return `${row.name} ${row.organization} ${row.id}`.toLowerCase();
}

function visibleRows(board) {
  const query = S.search.trim().toLowerCase();
  if (!query) return board.rows;
  return board.rows.filter((row) => teamSearchText(row).includes(query));
}

/**
 * DOMjudge 的名次显示规则：成绩完全相同（过题数 + 罚时）的队伍共享同一个名次，
 * 且只在名次变化的那一行打印数字，其余行留空。
 * 这里基于完整榜单计算，筛选时名次仍然是全局名次。
 */
function computeRankDisplay(rows) {
  const map = new Map();
  let previousKey = null;
  let groupRank = 0;
  rows.forEach((row, index) => {
    const key = `${row.solved}|${row.penalty}`;
    const isNewGroup = key !== previousKey;
    if (isNewGroup) groupRank = index + 1;
    map.set(row.id, { rank: groupRank, show: isNewGroup });
    previousKey = key;
  });
  return map;
}

function renderScoreboard(force = false) {
  const board = S.board;
  if (!board || !S.ranklist) return;
  const problems = S.ranklist.problems;
  const medalsOn = Boolean(board.medals?.enabled);
  const rows = visibleRows(board);
  const rankDisplay = computeRankDisplay(board.rows);

  // ---- colgroup ----
  const cols = [];
  if (medalsOn) cols.push('<col id="scoremedal" />');
  cols.push('<col id="scorerank" />', '<col id="scoreteamname" />');
  cols.push('<col id="scoresolv" />', '<col id="scoretotal" />');
  for (let i = 0; i < problems.length; i += 1) cols.push('<col class="scoreprob" />');
  refs.boardColgroup.innerHTML = cols.join("");
  // 奖牌列存在与否会影响手机端「名次 + 队伍」粘性列的偏移量
  refs.scoreboard.classList.toggle("sb-has-medal", medalsOn);
  // 手机上各题列宽度固定，表格最小宽度 = 固定列 + 题数 × 单列宽
  refs.scoreboard.style.setProperty("--sb-probs", String(problems.length));

  // ---- thead ----
  const head = [];
  if (medalsOn) head.push('<th class="medal-cell no-border" scope="col" title="medal"></th>');
  head.push('<th scope="col" title="rank">rank</th>');
  head.push('<th scope="col" title="team name">team</th>');
  head.push('<th scope="col" colspan="2" title="# solved / penalty time">score</th>');
  const blindActive = Boolean(board.ccpc?.blindActive);
  if (blindActive) {
    for (const p of board.ccpc.revealedIndices) {
      const problem = problems[p];
      const acCount = board.ccpc.acCounts?.[p] ?? 0;
      head.push(
        `<th scope="col" title="${escapeAttr(
          `problem ${problem.alias}: ${problem.title} · 已达公开阈值 (${acCount}/${board.ccpc.threshold} AC) · 点击在线交题`,
        )}"><a href="#" data-problem="${escapeAttr(problem.alias)}">${problemBadge(problem)}</a></th>`,
      );
    }
    for (let i = 0; i < board.ccpc.unrevealedCount; i += 1) {
      const divCls = i === 0 ? " blind-divider" : "";
      head.push(
        `<th scope="col" class="blind-head${divCls}" title="${escapeAttr(
          `未公开题号（AC 未达 ${board.ccpc.threshold} 队；各队按「已过题按AC时间 → 已交未过按最后提交时间 → 未交题」独立动态排列）`,
        )}"><span class="badge problem-badge blind-badge"><span>?</span></span></th>`,
      );
    }
  } else {
    for (const problem of problems) {
      head.push(
        `<th scope="col" title="${escapeAttr(
          `problem ${problem.alias}: ${problem.title} · 点击在线交题`,
        )}"><a href="#" data-problem="${escapeAttr(
          problem.alias,
        )}">${problemBadge(problem)}</a></th>`,
      );
    }
  }
  refs.boardHeadRow.innerHTML = head.join("");

  // ---- tbody ----
  if (rows.length === 0) {
    refs.boardBody.innerHTML = "";
    refs.boardEmpty.hidden = false;
  } else {
    refs.boardEmpty.hidden = true;
    refs.boardBody.innerHTML = rows
      .map((row) => renderRow(row, board, problems, medalsOn, rankDisplay.get(row.id)))
      .join("");
    refs.boardBody.appendChild(renderSummaryRow(board, problems, medalsOn));
  }

  updateModeAndMeta(board);
  renderMedalLegend(board);
  renderStatusLegend(board);
  S.lastBoardSignature = boardSignature(board);
}

function formatTriesText(cell) {
  const pre = Number(cell.t) || 0;
  const frz = Number(cell.frozenTries) || 0;
  if (frz > 0) {
    if (pre > 0) return `${pre} + ${frz} tries`;
    return `${frz} ${frz === 1 ? "try" : "tries"}`;
  }
  return `${pre} ${pre === 1 ? "try" : "tries"}`;
}

function renderRow(row, board, problems, medalsOn, rankInfo) {
  const classes = [];
  if (row.isOwn) classes.push("scorethisisme");
  if (row.official === false) classes.push("unofficial");
  const medalCell = medalsOn
    ? `<td class="no-border medal-cell">${row.medal ? medalIcon(row.medal) : ""}</td>`
    : "";

  const badges = [];
  if (row.isOwn) {
    badges.push(
      `<span class="team-badge you">${row.isMe ? "我的队" : "本场队伍"}</span>`,
    );
  }
  if (row.official === false) badges.push('<span class="team-badge">unofficial</span>');
  const markers = (row.markers || [])
    .slice(0, 2)
    .map((m) => `<span class="team-badge">${escapeHtml(m.label)}</span>`)
    .join("");

  const memberTitle = (row.members || []).length
    ? `队员：${row.members.join("、")}`
    : row.organization || row.name;

  const blindActive = Boolean(board.ccpc?.blindActive);
  const order =
    blindActive && Array.isArray(row.displayOrder)
      ? row.displayOrder
      : problems.map((_, p) => ({ problemIndex: p, revealed: true, tier: 1 }));

  const cells = order
    .map((slot, colIdx) => {
      const p = slot.problemIndex;
      const problem = problems[p];
      const cell = row.cells[p] || { s: 0, t: 0, frozenTries: 0, a: null, fb: false, pending: false };
      const isFirstBlind = blindActive && !slot.revealed && (colIdx === 0 || order[colIdx - 1].revealed);
      const cellTdClass = isFirstBlind ? "score_cell blind-divider" : "score_cell";

      if (!cell.t && !cell.s && !cell.pending && !cell.frozenTries) {
        return `<td class="${cellTdClass}"></td>`;
      }
      let cls = "score_neutral";
      let main = "&nbsp;";
      const tries = formatTriesText(cell);
      if (cell.s) {
        cls = cell.fb ? "score_correct score_first" : "score_correct";
        main = cell.a == null ? "AC" : String(cell.a);
      } else if (cell.pending) {
        cls = "score_pending";
        main = "?";
      } else if (cell.t > 0) {
        cls = "score_incorrect";
      }

      const hideAlias = blindActive && !slot.revealed;
      const shownAlias = hideAlias && !row.isOwn ? "?" : problem.alias;
      const ownCorner =
        hideAlias && row.isOwn
          ? `<i class="own-blind-alias" title="本队此格对应题目 ${escapeAttr(problem.alias)}">${escapeHtml(
              problem.alias,
            )}</i>`
          : "";
      let title;
      if (cell.pending && !cell.s) {
        title =
          hideAlias && !row.isOwn
            ? `?（未公开题号）· 封榜中，结果未揭晓（${tries}）`
            : `${problem.alias} · 封榜中，结果未揭晓（${tries}）`;
      } else if (hideAlias && !row.isOwn) {
        title = cell.s
          ? `?（未公开题号）· solved at ${cell.a} min (${tries})${cell.fb ? " · first to solve" : ""}`
          : `?（未公开题号）· ${tries}, not solved`;
      } else if (hideAlias && row.isOwn) {
        title = cell.s
          ? `本队题目 ${problem.alias}（全场未公开）· solved at ${cell.a} min (${tries})${
              cell.fb ? " · first to solve" : ""
            }`
          : `本队题目 ${problem.alias}（全场未公开）· ${tries}, not solved`;
      } else {
        title = cell.s
          ? `${problem.alias} · solved at ${cell.a} min (${tries})${cell.fb ? " · first to solve" : ""}`
          : `${problem.alias} · ${tries}, not solved`;
      }

      return `<td class="${cellTdClass}"><a href="#" data-team="${escapeAttr(
        row.id,
      )}" data-problem="${escapeAttr(shownAlias)}" title="${escapeAttr(
        title,
      )}"><div class="${cls}">${ownCorner}${main}<span>${tries}</span></div></a></td>`;
    })
    .join("");

  return `<tr class="${classes.join(" ")}" data-team-id="${escapeAttr(row.id)}">
    ${medalCell}
    <td class="scorepl rank">${rankInfo?.show ? rankInfo.rank : ""}</td>
    <td class="scoretn" title="${escapeAttr(memberTitle)}">
      <a href="#" data-team="${escapeAttr(row.id)}">
        <span class="forceWidth">${escapeHtml(row.name)}${badges.join("")}${markers}</span>
        <span class="univ forceWidth">${escapeHtml(row.organization || "")}</span>
      </a>
    </td>
    <td class="scorenc">${row.solved}</td>
    <td class="scorett">${row.penalty}</td>
    ${cells}
  </tr>`;
}

function renderSummaryCellForProblem(board, p, extraClass = "") {
  let solved = 0;
  let rejected = 0;
  let pending = 0;
  let best = null;
  for (const row of board.rows) {
    const cell = row.cells[p];
    if (!cell) continue;
    if (cell.s) {
      solved += 1;
      if (best == null || cell.a < best) best = cell.a;
    } else {
      rejected += cell.t;
    }
    if (cell.pending) pending += (cell.frozenTries > 0 ? cell.frozenTries : 1);
  }
  return `<td class="summary-cell${extraClass}">
    <svg class="nav-icon"><use href="#i-thumb-up"></use></svg> <span>${solved}</span><br />
    <svg class="nav-icon"><use href="#i-thumb-down"></use></svg> <span>${rejected}</span><br />
    <svg class="nav-icon"><use href="#i-question"></use></svg> <span>${pending}</span><br />
    <svg class="nav-icon"><use href="#i-clock"></use></svg> <span>${best == null ? "n/a" : `${best}min`}</span>
  </td>`;
}

function renderSummaryRow(board, problems, medalsOn) {
  const tr = document.createElement("tr");
  tr.className = "scoresummary";
  // medal + rank + team 合并成一个 “Summary” 单元格，后面接 solved / time 两列。
  const colspan = (medalsOn ? 1 : 0) + 2;
  const totalSolved = board.rows.reduce((sum, row) => sum + row.solved, 0);
  const cells = [];
  if (board.ccpc?.blindActive) {
    for (const p of board.ccpc.revealedIndices) {
      cells.push(renderSummaryCellForProblem(board, p));
    }
    for (let i = 0; i < board.ccpc.unrevealedCount; i += 1) {
      const divCls = i === 0 ? " blind-divider" : "";
      cells.push(
        `<td class="summary-cell blind-summary${divCls}" title="题号未公开；封榜后恢复传统 XCPC 单题统计"><span>?</span></td>`,
      );
    }
  } else {
    for (let p = 0; p < problems.length; p += 1) {
      cells.push(renderSummaryCellForProblem(board, p));
    }
  }
  tr.innerHTML = `<td class="scoresummary" colspan="${colspan}" title="Summary">Summary</td>
    <td class="scorenc" title="total solved">${totalSolved}</td>
    <td></td>${cells.join("")}`;
  return tr;
}

function renderMedalLegend(board) {
  const medals = board.medals;
  if (!medals?.enabled) {
    refs.medalLegend.hidden = true;
    return;
  }
  refs.medalLegend.hidden = false;
  refs.medalLegendBody.innerHTML = ["gold", "silver", "bronze"]
    .map((key) => {
      const meta = MEDAL_META[key];
      const cut = medals.cuts?.[key];
      const count = medals.counts?.[key] || 0;
      const pct = medals.percentages?.[key] ?? 0;
      const detail = cut
        ? `#${cut.rank} ${cut.name} · ${cut.solved}/${cut.penalty}`
        : "not reached";
      return `<tr><td style="text-align:left">${medalIcon(key)} ${meta.en} · ${count} teams (${pct}%)<br /><span class="text-muted">${escapeHtml(
        detail,
      )}</span></td></tr>`;
    })
    .join("");
}

function renderStatusLegend(board) {
  const phase = localPhase();
  const parts = [];
  parts.push(`<strong>${phaseLabel(phase)}</strong> · ${formatClock(board.elapsedMs)} / ${formatClock(durationMs())}`);
  if (board.scoreboardMode === "ccpc") {
    if (board.ccpc?.blindActive) {
      parts.push(
        `CCPC mode · revealed ${board.ccpc.revealedIndices.length}/${S.ranklist?.problems.length || 0} (≥${board.ccpc.threshold} AC)`,
      );
    } else {
      parts.push("CCPC mode · XCPC columns restored");
    }
  }
  if (board.freezeActive) {
    parts.push(
      board.ownFrozen
        ? "frozen (all teams)"
        : `frozen · others at ${formatClock(board.historicalTime)}`,
    );
  }
  if (S.settings?.freezeMode === "all") parts.push("strict freeze");
  parts.push(`${S.submissions.length} own submissions`);
  refs.statusLegendBody.innerHTML = `<tr><td>${parts.join("<br />")}</td></tr>`;
}

function boardSignature(board) {
  const medal = board.medals?.enabled
    ? `m${board.medals.counts.gold}/${board.medals.counts.silver}/${board.medals.counts.bronze}:${
        board.medals.cuts.gold?.teamId || "-"
      }:${board.medals.cuts.silver?.teamId || "-"}:${board.medals.cuts.bronze?.teamId || "-"}`
    : "m0";
  const ccpcSig = board.ccpc?.enabled
    ? `c1:${board.ccpc.blindActive ? 1 : 0}:${board.ccpc.threshold}:${board.ccpc.revealedIndices.join(",")}`
    : "c0";
  const query = S.search.trim().toLowerCase();
  return [
    query,
    board.scoreboardMode || "icpc",
    ccpcSig,
    board.ownFrozen ? "1" : "0",
    board.freezeActive ? "1" : "0",
    medal,
    board.rows.length,
    ...board.rows.map(
      (row) =>
        `${row.id}:${row.solved}:${row.penalty}:${row.attemptsTotal}:${row.rank}:${row.medal || ""}:${
          row.cells.map((c) => `${c.s}${c.t}/${c.frozenTries || 0}/${c.pending ? 1 : 0}/${c.fb ? 1 : 0}`).join(",")
        }:${board.ccpc?.blindActive && row.displayOrder ? row.displayOrder.map((d) => d.problemIndex).join(",") : ""}`,
    ),
  ].join("|");
}

function refreshBoard(force = false) {
  if (!S.ranklist) return null;
  const phase = localPhase();
  if (phase !== "finished") S.finalRevealed = false;
  // 终榜环节：主榜先停在封榜时刻（只显示封榜前的成绩），
  // 观众/主持人点「查看最终结果」后才把最后一小时的结果公示出来。
  const holdFrozen = phase === "finished" && !S.finalRevealed && freezeMs() > 0;
  const elapsed = holdFrozen ? Math.min(displayElapsed(), freezeStartMs()) : displayElapsed();
  const board = buildScoreboard(S.ranklist, S.submissions, {
    elapsedMs: elapsed,
    freezeMode: S.settings?.freezeMode || "others",
    scoreboardMode: S.settings?.scoreboardMode || "icpc",
    ccpc: S.settings?.ccpc || {},
    ownTeam: S.settings?.team || S.team || { name: "我的 VP 队" },
    participants: S.multiTeam ? S.participants : [],
    viewerId: S.viewer?.participantId || null,
    // 房间模式下「本场队伍」全部来自已加入的 participants；
    // 管理员端不再显示旧的单队默认行（session.team 遗留）。
    includeLegacyTeam: false,
    medals: S.settings?.medals || {},
  });
  S.board = board;
  const signature = boardSignature(board);
  if (force || signature !== S.lastBoardSignature) {
    S.lastBoardSignature = signature;
    renderScoreboard(force);
  }
  return board;
}

/* -------------------------------------------------------------------------- */
/* 提交记录                                                                    */
/* -------------------------------------------------------------------------- */

function renderSubmissions() {
  if (!refs.submissionList) return;
  const playerView = S.multiTeam && S.viewer?.role === "player" && S.myParticipantId;
  const list = S.submissions
    .filter((sub) => (playerView ? sub.participantId === S.myParticipantId : true))
    .sort((a, b) => {
      const byTime = (b.contestTimeMs || 0) - (a.contestTimeMs || 0);
      if (byTime !== 0) return byTime;
      return (Date.parse(b.addedAt || 0) || 0) - (Date.parse(a.addedAt || 0) || 0);
    });
  refs.subsCount.textContent = String(list.length);
  refs.menuSubsCount.textContent = String(list.length);
  refs.subsEmpty.hidden = list.length > 0;
  if (list.length === 0) {
    refs.submissionList.innerHTML = "";
    return;
  }
  const now = displayElapsed();
  refs.submissionList.innerHTML = list
    .map((sub) => {
      const verdict = String(sub.verdict || "UNKNOWN").toUpperCase();
      const future = Number(sub.contestTimeMs) > now + 1000;
      const problem = S.ranklist?.problems?.[sub.problemIndex];
      const title = problem?.title || `题目 ${sub.problem}`;
      const meta = [
        sub.directSubmitted
          ? `${sourceLabel(sub.source)} 在线交题${sub.language ? ` (${sub.language})` : ""}`
          : sourceLabel(sub.source),
      ];
      if (S.multiTeam) {
        const team = sub.participantId ? participantName(sub.participantId) : "";
        if (team) meta.unshift(team);
      }
      if (sub.attemptNo) meta.push(`第 ${sub.attemptNo} 发通过`);
      if (sub.extraFails > 0) meta.push(`+${sub.extraFails} 次失败`);
      if (sub.handle) meta.push(sub.handle);
      if (future) meta.push("晚于当前时间");
      const extLink = sub.url
        ? ` · <a class="sub-ext-link" href="${escapeAttr(sub.url)}" target="_blank" rel="noreferrer">查看提交 ↗</a>`
        : "";
      return `<tr class="${future ? "future" : ""}" data-submission-id="${escapeAttr(sub.id)}">
        <td class="sub-time">${escapeHtml(formatClock(sub.contestTimeMs || 0))}</td>
        <td class="sub-problem">${escapeHtml(sub.problem || "?")}</td>
        <td><span class="verdict-tag ${verdict}">${escapeHtml(resultLabel(verdict))}</span></td>
        <td>${escapeHtml(title)}<div class="sub-detail">${escapeHtml(meta.join(" · "))}${extLink}</div></td>
        <td>${
          S.viewer?.role === "admin"
            ? `<button type="button" class="icon-btn" data-delete-sub="${escapeAttr(
                sub.id,
              )}" title="删除这条记录"><svg class="nav-icon"><use href="#i-trash"></use></svg></button>`
            : ""
        }</td>
      </tr>`;
    })
    .join("");
}

function notifyNewSubmissions(ids) {
  const set = new Set(ids);
  const items = S.submissions.filter(
    (sub) =>
      set.has(sub.id) &&
      (!S.multiTeam || S.viewer?.role !== "player" || sub.participantId === S.myParticipantId),
  );
  for (const sub of items.slice(0, 3)) {
    const accepted = sub.accepted || sub.verdict === "AC" || sub.verdict === "FB";
    toast(
      `${sourceLabel(sub.source)} · ${formatClock(sub.contestTimeMs)} · ${
        accepted ? "AC" : sub.pending ? "评测中" : resultLabel(sub.verdict)
      }`,
      accepted ? "ok" : sub.pending ? "info" : "warn",
      `新提交 · ${sub.problem}`,
    );
  }
  if (items.length > 3) {
    toast(`还有 ${items.length - 3} 条新提交。`, "info", "提交更新");
  }
}

/* -------------------------------------------------------------------------- */
/* 检测器状态                                                                  */
/* -------------------------------------------------------------------------- */

function detectorConfigState(source) {
  if (source === "cf") {
    const cfg = S.settings?.codeforces || {};
    return {
      enabled: cfg.enabled,
      configured: Boolean(cfg.contestUrl && cfg.handles),
      status: S.detectors?.cf || {},
      poll: cfg.pollSeconds || 4,
    };
  }
  const cfg = S.settings?.qoj || {};
  return {
    enabled: cfg.enabled,
    configured: Boolean(cfg.cookie && (cfg.contestUrl || cfg.submissionsUrl || cfg.userId)),
    status: S.detectors?.qoj || {},
    poll: cfg.pollSeconds || 4,
  };
}

function shortError(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  return value.length > 46 ? `${value.slice(0, 46)}…` : value;
}

function renderDetectors() {
  if (!S.settings || !refs.cfStatus) return;
  for (const source of ["cf", "qoj"]) {
    const info = detectorConfigState(source);
    const el = source === "cf" ? refs.cfStatus : refs.qojStatus;
    const button = $(`[data-sync="${source}"]`);
    let text = "";
    let cls = "";
    if (info.status.running) {
      text = "正在同步…";
      cls = "running";
    } else if (info.status.lastError) {
      text = `失败 · ${shortError(info.status.lastError)}`;
      cls = "error";
    } else if (!info.enabled) {
      text = info.configured ? "已关闭 · 可手动同步" : "未启用";
    } else if (!info.configured) {
      text = "配置不完整";
    } else if (info.status.lastSuccessAt) {
      text = `${info.status.lastCount || 0} 条 · ${timeAgo(info.status.lastSuccessAt)}`;
      cls = "ok";
    } else {
      text = "已启用 · 等待首次同步";
    }
    el.textContent = text;
    el.className = `detector-status ${cls}`;
    el.title = info.status.lastError || "";
    if (button) {
      button.disabled = info.status.running || !info.configured;
    }
  }

  const cf = detectorConfigState("cf");
  const qoj = detectorConfigState("qoj");
  const enabledAny = (cf.enabled && cf.configured) || (qoj.enabled && qoj.configured);
  const running = cf.status.running || qoj.status.running;
  const lastError = cf.status.lastError || qoj.status.lastError;
  refs.syncDot.className = "sync-dot";
  if (running) {
    refs.syncDot.classList.add("running");
    refs.syncSummary.textContent = "正在同步提交…";
  } else if (lastError) {
    refs.syncDot.classList.add("error");
    refs.syncSummary.textContent = "上次同步失败，可手动重试";
  } else if (!enabledAny) {
    refs.syncSummary.textContent = "未启用自动检测 · 可使用离线补录";
  } else if (!S.settings?.autoPoll) {
    refs.syncDot.classList.add("ok");
    refs.syncSummary.textContent = "自动轮询已关闭 · 可手动同步";
  } else {
    refs.syncDot.classList.add("ok");
    const parts = [];
    if (cf.enabled && cf.configured) parts.push(`CF ${cf.poll}s`);
    if (qoj.enabled && qoj.configured) parts.push(`QOJ ${qoj.poll}s`);
    refs.syncSummary.textContent = `自动检测运行中 · ${parts.join(" / ")}`;
  }
  renderDetectStates();
}

function renderDetectStates() {
  for (const source of ["cf", "qoj"]) {
    const el = source === "cf" ? refs.detectCfState : refs.detectQojState;
    const button = source === "cf" ? refs.detectCfSync : refs.detectQojSync;
    if (!el) continue;
    const info = detectorConfigState(source);
    let text = "";
    let cls = "";
    if (info.status.running) {
      text = "正在检测…";
      cls = "running";
    } else if (info.status.lastError) {
      text = `上次检测失败：${shortError(info.status.lastError)}`;
      cls = "error";
    } else if (!info.enabled) {
      text = info.configured ? "已关闭 · 可手动同步" : "未启用";
    } else if (!info.configured) {
      text = "配置不完整";
    } else if (info.status.lastSuccessAt) {
      text = `监控中 · ${info.status.lastCount || 0} 条 · ${timeAgo(info.status.lastSuccessAt)}`;
      cls = "ok";
    } else {
      text = "已启用 · 等待首次同步";
    }
    el.textContent = text;
    el.className = `detect-state ${cls}`;
    el.title = info.status.lastError || "";
    if (button) button.disabled = Boolean(S.detectBusy) || Boolean(info.status.running);
  }
}

/* -------------------------------------------------------------------------- */
/* 进度条拖拽                                                                  */
/* -------------------------------------------------------------------------- */

function timelineMsFromEvent(event) {
  const rect = refs.timeline.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
  return Math.round((ratio * durationMs()) / 1000) * 1000;
}

async function commitSeek(ms) {
  try {
    const result = await postJson("/api/session/seek", { elapsedMs: ms });
    applySessionResponse(result.session);
  } catch (error) {
    S.previewMs = null;
    toast(error.message, "error", "跳转失败");
    updateClockUI(true);
    refreshBoard(true);
  }
}

function onTimelineDown(event) {
  if (!S.ranklist || event.button !== 0) return;
  event.preventDefault();
  S.dragActive = true;
  S.previewMs = timelineMsFromEvent(event);
  refs.timeline.classList.add("dragging");
  refs.timeline.setPointerCapture?.(event.pointerId);
  updateClockUI(true);
  refreshBoard();
}

function onTimelineMove(event) {
  if (!S.ranklist) return;
  const target = timelineMsFromEvent(event);
  if (S.dragActive) {
    S.previewMs = target;
    updateClockUI(true);
    refreshBoard();
  } else {
    refs.timelineTooltip.style.left = `${(target / durationMs()) * 100}%`;
    refs.timelineTooltip.textContent = `${formatClock(target)} / ${formatClock(durationMs())}`;
  }
}

function onTimelineUp(event) {
  if (!S.dragActive) return;
  S.dragActive = false;
  refs.timeline.classList.remove("dragging");
  refs.timeline.releasePointerCapture?.(event.pointerId);
  commitSeek(S.previewMs ?? displayElapsed());
}

function seekBy(delta) {
  if (!S.ranklist) return;
  const target = clamp(Math.round((displayElapsed() + delta) / 1000) * 1000, 0, durationMs());
  S.previewMs = target;
  updateClockUI(true);
  refreshBoard();
  commitSeek(target);
}

/* -------------------------------------------------------------------------- */
/* 设置                                                                        */
/* -------------------------------------------------------------------------- */

function openDialog(dialog) {
  if (!dialog || dialog.open) return;
  dialog.showModal();
}

function closeDialog(dialog) {
  if (dialog?.open) dialog.close();
}

function activateSettingsTab(tab) {
  $$(".settings-tab", refs.settingsDialog).forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });
  $$(".settings-pane", refs.settingsDialog).forEach((pane) => {
    const active = pane.dataset.pane === tab;
    pane.classList.toggle("active", active);
    pane.hidden = !active;
  });
}

function fillSettingsForm() {
  if (!refs.settingsForm || !S.settings) return;
  const sbMode = S.settings.scoreboardMode === "ccpc" ? "ccpc" : "icpc";
  $("#setModeIcpc").checked = sbMode === "icpc";
  $("#setModeCcpc").checked = sbMode === "ccpc";
  const ccpc = S.settings.ccpc || {};
  $("#setCcpcRevealMode").value = ["min", "fixed", "percent"].includes(ccpc.revealMode)
    ? ccpc.revealMode
    : "min";
  $("#setCcpcFixedCount").value = String(ccpc.fixedCount ?? 50);
  $("#setCcpcPercent").value = String(ccpc.percent ?? 20);
  const mode =
    S.settings.freezeMode === "all" || S.settings.freezeMode === "off"
      ? S.settings.freezeMode
      : "others";
  $("#setFreezeOthers").checked = mode === "others";
  $("#setFreezeAll").checked = mode === "all";
  if ($("#setFreezeOff")) $("#setFreezeOff").checked = mode === "off";
  updateFreezeInfo();
  $("#setAutoPoll").checked = S.settings.autoPoll !== false;
  const bigscreen = S.settings.bigscreen || {};
  const sizeInput = $("#setBigscreenSize");
  const intervalInput = $("#setBigscreenInterval");
  if (sizeInput) sizeInput.value = String(bigscreen.pageSize || 30);
  if (intervalInput) intervalInput.value = String(bigscreen.intervalSeconds || 180);
  updateBigscreenPreview();
  const medals = S.settings.medals || {};
  $("#setMedalsEnabled").checked = medals.enabled !== false;
  $("#setMedalGold").value = String(medals.goldPct ?? 10);
  $("#setMedalSilver").value = String(medals.silverPct ?? 20);
  $("#setMedalBronze").value = String(medals.bronzePct ?? 30);
  $("#setMedalOfficialOnly").checked = medals.officialOnly !== false;
  updateCcpcPreview();
  updateMedalPreview();
  updateDataSummary();
}

function updateDataSummary() {
  if (!refs.dataSummary) return;
  const r = S.ranklist;
  refs.dataSummary.innerHTML = `
    <div class="data-item"><span>当前榜单</span><strong>${escapeHtml(r?.contest?.title || "未导入")}</strong></div>
    <div class="data-item"><span>来源文件</span><strong>${escapeHtml(r?.sourceName || "—")}</strong></div>
    <div class="data-item"><span>队伍 / 题目</span><strong>${r?.teams?.length || 0} / ${
      r?.problems?.length || 0
    }</strong></div>
    <div class="data-item"><span>本队提交</span><strong>${S.submissions.length}</strong></div>
    <div class="data-item"><span>自动检测</span><strong>${
      detectorConfigState("cf").enabled || detectorConfigState("qoj").enabled ? "已启用" : "未启用"
    }</strong></div>
    <div class="data-item"><span>忽略的旧检测</span><strong>${S.ignoredCount}</strong></div>
  `;
  refs.ignoredCount.textContent = String(S.ignoredCount);
}

function readMedalPercentages() {
  const value = (id, fallback) => {
    const raw = $(id)?.value;
    const n = Number(raw);
    return Number.isFinite(n) && raw !== "" ? clamp(n, 0, 100) : fallback;
  };
  return {
    goldPct: value("#setMedalGold", 10),
    silverPct: value("#setMedalSilver", 20),
    bronzePct: value("#setMedalBronze", 30),
  };
}

/** 封榜信息：封榜时长到底来自榜单数据、CCPC 规则，还是被用户关掉了。 */
function updateFreezeInfo() {
  const box = $("#freezeInfoBox");
  if (!box) return;
  const icon = `<svg class="nav-icon"><use href="#i-lock"></use></svg>`;
  const raw = Math.max(0, Number(S.ranklist?.contest?.freezeMs) || 0);
  const total = durationMs();
  const draftMode = $("#setModeCcpc")?.checked ? "ccpc" : "icpc";
  const mode = $("#setFreezeAll")?.checked ? "all" : $("#setFreezeOff")?.checked ? "off" : "others";
  const effective = resolveEffectiveFreezeMs(raw, total, draftMode);
  const minutes = (ms) => `${Math.max(1, Math.round(ms / 60000))} 分钟`;
  let text;
  if (mode === "off") {
    text =
      raw > 0
        ? `已关闭封榜：全程实时显示，忽略榜单自带的最后 ${minutes(Math.min(raw, total))}封榜。`
        : "已关闭封榜：全程实时显示，不受榜单封榜数据影响。";
  } else if (!S.ranklist) {
    text = "导入榜单后会显示封榜时长是从哪里来的。";
  } else if (raw > 0) {
    text = `榜单数据自带封榜：最后 ${minutes(Math.min(raw, total))}封榜，当前按「${mode === "all" ? "全榜冻结" : "冻结对手"}」执行；封榜后只公开提交次数，看不到结果。`;
  } else if (draftMode === "ccpc") {
    text = `该榜单没记录封榜信息，按 CCPC 规则补最后 ${minutes(effective)}封榜；封榜后只公开提交次数、不公开结果，不想封榜请选「不封榜：全程实时」。`;
  } else {
    text = `该榜单是赛后终榜、没记录封榜信息，按 ICPC 规则补最后 ${minutes(effective)}封榜；封榜后只公开提交次数、不公开结果，不想封榜请选「不封榜：全程实时」。`;
  }
  box.innerHTML = `${icon}<span>${text}</span>`;
}

function updateMedalPreview() {  const box = refs.medalPreviewBox;
  if (!box || !S.ranklist) return;
  if (!$("#setMedalsEnabled")?.checked) {
    box.innerHTML = `<svg class="nav-icon"><use href="#i-medal"></use></svg><span>奖牌显示已关闭；保存后榜单不再显示奖牌列与分数线。</span>`;
    return;
  }
  const officialOnly = $("#setMedalOfficialOnly")?.checked !== false;
  const eligible = S.ranklist.teams.filter((team) => !officialOnly || team.official !== false).length + 1;
  const pct = readMedalPercentages();
  const counts = computeMedalCounts(eligible, pct);
  const sum = pct.goldPct + pct.silverPct + pct.bronzePct;
  const overflow = sum > 100 ? `；三档合计 ${sum}%，超出部分会自动截断` : "";
  box.innerHTML = `<svg class="nav-icon"><use href="#i-medal"></use></svg><span>当前 ${eligible} 支有效队伍：金 <strong>${counts.gold}</strong> · 银 <strong>${counts.silver}</strong> · 铜 <strong>${counts.bronze}</strong>${overflow}</span>`;
}

/** 大屏参数预览：一屏多少队、共几页、一轮播完要多久。 */
function updateBigscreenPreview() {
  const box = $("#bigscreenPreviewBox");
  if (!box) return;
  const rawSize = Number($("#setBigscreenSize")?.value);
  const rawSeconds = Number($("#setBigscreenInterval")?.value);
  const size = Math.min(200, Math.max(5, Number.isFinite(rawSize) && rawSize ? Math.round(rawSize) : 30));
  const seconds = Math.min(
    3600,
    Math.max(10, Number.isFinite(rawSeconds) && rawSeconds ? Math.round(rawSeconds) : 180),
  );
  const rows = S.board?.rows?.length || S.ranklist?.teams?.length || 0;
  if (!rows) {
    box.innerHTML = `<svg class="nav-icon"><use href="#i-monitor"></use></svg><span>导入榜单后，这里会显示大屏一共要翻几页、一轮播完需要多久。</span>`;
    return;
  }
  const pages = Math.max(1, Math.ceil(rows / size));
  const minutes = Math.max(1, Math.round((seconds * pages) / 60));
  box.innerHTML =
    `<svg class="nav-icon"><use href="#i-monitor"></use></svg><span>当前榜单 <strong>${rows}</strong> 行，` +
    `一屏 <strong>${size}</strong> 队 → 共 <strong>${pages}</strong> 页，每页停 <strong>${seconds}</strong> 秒，` +
    `约 <strong>${minutes}</strong> 分钟播完一轮。</span>`;
}

function readCcpcDraft() {
  const revealMode = $("#setCcpcRevealMode")?.value || "min";
  const fixedRaw = Number($("#setCcpcFixedCount")?.value);
  const pctRaw = Number($("#setCcpcPercent")?.value);
  return {
    revealMode: ["min", "fixed", "percent"].includes(revealMode) ? revealMode : "min",
    fixedCount: Number.isFinite(fixedRaw) && fixedRaw >= 1 ? Math.round(fixedRaw) : 50,
    percent: Number.isFinite(pctRaw) && pctRaw >= 1 ? clamp(Math.round(pctRaw), 1, 100) : 20,
  };
}

function updateCcpcPreview() {
  const isCcpc = Boolean($("#setModeCcpc")?.checked);
  if (refs.ccpcOptionsBox) refs.ccpcOptionsBox.hidden = !isCcpc;
  const draft = readCcpcDraft();
  if (refs.ccpcFixedField) {
    refs.ccpcFixedField.style.opacity = draft.revealMode === "percent" ? "0.45" : "1";
  }
  if (refs.ccpcPercentField) {
    refs.ccpcPercentField.style.opacity = draft.revealMode === "fixed" ? "0.45" : "1";
  }
  if (!refs.ccpcPreviewBox || !S.ranklist) return;
  const totalTeams = S.ranklist.teams.length + 1;
  const threshold = computeCcpcRevealThreshold(totalTeams, draft);
  const effFreezeMin = Math.round(
    resolveEffectiveFreezeMs(S.ranklist.contest.freezeMs || 0, durationMs(), "ccpc") / 60000,
  );
  refs.ccpcPreviewBox.innerHTML = `<svg class="nav-icon"><use href="#i-lock"></use></svg><span>当前共 <strong>${totalTeams}</strong> 支队伍（含本队）：封榜前单题 AC 达到 <strong>${threshold}</strong> 支队伍时公开题号；最后 <strong>${effFreezeMin}</strong> 分钟封榜后恢复传统 XCPC 固定列。</span>`;
}

function collectSettings() {
  return {
    scoreboardMode: $("#setModeCcpc").checked ? "ccpc" : "icpc",
    ccpc: readCcpcDraft(),
    freezeMode: $("#setFreezeAll").checked
      ? "all"
      : $("#setFreezeOff")?.checked
        ? "off"
        : "others",
    autoPoll: $("#setAutoPoll").checked,
    bigscreen: {
      pageSize: Number($("#setBigscreenSize")?.value) || 30,
      intervalSeconds: Number($("#setBigscreenInterval")?.value) || 180,
    },
    medals: {
      enabled: $("#setMedalsEnabled").checked,
      ...readMedalPercentages(),
      officialOnly: $("#setMedalOfficialOnly").checked,
    },
  };
}

async function saveSettings(event) {
  event?.preventDefault();
  const submit = refs.settingsForm.querySelector('button[type="submit"]');
  submit.disabled = true;
  refs.settingsHint.textContent = "正在保存…";
  try {
    const result = await api("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(collectSettings()),
    });
    S.settings = result.settings;
    S.team = result.team;
    fillSettingsForm();
    closeDialog(refs.settingsDialog);
    toast("队伍、封榜、奖牌与轮询设置已保存。", "ok", "设置已保存");
    refreshBoard(true);
    renderDetectors();
  } catch (error) {
    toast(error.message, "error", "保存设置失败");
    refs.settingsHint.textContent = "保存失败，请检查输入。";
  } finally {
    submit.disabled = false;
  }
}

/* -------------------------------------------------------------------------- */
/* 自动检测配置                                                                */
/* -------------------------------------------------------------------------- */

function fillDetectForm() {
  if (!S.settings) return;
  const cf = S.settings.codeforces || {};
  refs.detectCfEnabled.checked = Boolean(cf.enabled);
  refs.detectCfUrl.value = cf.contestUrl || "";
  refs.detectCfHandles.value = cf.handles || "";
  refs.detectCfCookie.value = "";
  refs.detectCfCookie.placeholder = cf.hasCookie
    ? "已保存 Cookie（留空保持不变）"
    : "通常留空；完全私密的 Group 才需要（支持粘贴 cURL）";
  refs.detectCfClearCookie.checked = false;
  refs.detectCfClearRow.hidden = !cf.hasCookie;

  const qoj = S.settings.qoj || {};
  refs.detectQojEnabled.checked = Boolean(qoj.enabled);
  refs.detectQojContestUrl.value = qoj.contestUrl || "";
  refs.detectQojUsername.value = qoj.username || "";
  refs.detectQojCookie.value = "";
  refs.detectQojCookie.placeholder = qoj.hasCookie
    ? "已保存 Cookie（留空保持不变）"
    : "__Host-UOJSESSID=xxxx... 或直接粘贴 token / cURL";
  refs.detectQojClearCookie.checked = false;
  refs.detectQojClearRow.hidden = !qoj.hasCookie;
  refs.detectQojStart.value = toLocalDatetimeValue(qoj.startAtMs);
  refs.detectHint.textContent = "配置保存在本机；开始 VP 后自动检测。";
}

function collectDetectSettings() {
  return {
    codeforces: {
      enabled: refs.detectCfEnabled.checked,
      mode: "html",
      contestUrl: refs.detectCfUrl.value.trim(),
      handles: refs.detectCfHandles.value.trim(),
      cookie: refs.detectCfCookie.value.trim(),
      clearCookie: refs.detectCfClearCookie.checked,
    },
    qoj: {
      enabled: refs.detectQojEnabled.checked,
      contestUrl: refs.detectQojContestUrl.value.trim(),
      username: refs.detectQojUsername.value.trim(),
      cookie: refs.detectQojCookie.value.trim(),
      clearCookie: refs.detectQojClearCookie.checked,
      startAtMs: fromLocalDatetimeValue(refs.detectQojStart.value),
      userId: "",
      submissionsUrl: "",
    },
  };
}

function clearDetectResults() {
  for (const box of [refs.detectCfResult, refs.detectQojResult]) {
    if (!box) continue;
    box.hidden = true;
    box.textContent = "";
    box.className = "test-result";
  }
}

function setDetectResult(source, ok, text) {
  const box = source === "cf" ? refs.detectCfResult : refs.detectQojResult;
  if (!box) return;
  box.hidden = false;
  box.className = `test-result${ok ? "" : " error"}`;
  box.textContent = text;
}

async function detectAndSync(source) {
  if (S.detectBusy) return;
  const sourceKey = source === "cf" ? "codeforces" : "qoj";
  const label = source === "cf" ? "CF" : "QOJ";
  const button = source === "cf" ? refs.detectCfSync : refs.detectQojSync;
  const draft = source === "cf" ? collectDetectSettings().codeforces : collectDetectSettings().qoj;
  S.detectBusy = source;
  if (button) button.disabled = true;
  refs.detectHint.textContent = `正在保存 ${label} 配置并测试连接…`;
  try {
    const saved = await api("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({ [sourceKey]: draft }),
    });
    S.settings = saved.settings;
    fillDetectForm();
    const result = await postJson("/api/detectors/test", { source, config: {} });
    if (!result.ok) {
      setDetectResult(source, false, `✕ 连接失败\n${result.error || "未知错误"}`);
      refs.detectHint.textContent = `${label} 连接失败，请检查链接、用户名或 Cookie。`;
      return;
    }
    const lines = ["✓ 连接成功", `获取到 ${result.count || 0} 条可识别提交`];
    if (result.diagnostics?.url) lines.push(`页面：${result.diagnostics.url}`);
    if (result.diagnostics?.via) lines.push(`抓取方式：${result.diagnostics.via}`);
    if (result.diagnostics?.viewer) lines.push(`自动识别用户名：${result.diagnostics.viewer}`);
    if (source === "cf" && result.diagnostics?.serverTime) {
      lines.push(`CF Server time：${result.diagnostics.serverTime}`);
    }
    if (result.diagnostics?.startAtMs) {
      lines.push(`VP 开始时间：${new Date(result.diagnostics.startAtMs).toLocaleString("zh-CN")}`);
    }
    if (result.diagnostics?.rows != null) {
      lines.push(`HTML 行数：${result.diagnostics.rows} · 识别：${result.diagnostics.parsed ?? 0}`);
    }
    if (result.diagnostics?.preview?.length) {
      lines.push("", "最近行预览：");
      for (const row of result.diagnostics.preview.slice(0, 4)) {
        const who = row.author || row.user || "";
        const problem = row.problem || row.problemId || row.cellAlias || "?";
        const time =
          row.when || row.time || (row.elapsedSec != null ? formatClock(row.elapsedSec * 1000) : "无时间");
        lines.push(`  #${row.id} ${who} · 题 ${problem} · ${row.verdict || "未识别"} · ${time}`);
      }
    }
    if (result.sample?.length) {
      lines.push("", "将计入的提交：");
      for (const row of result.sample.slice(0, 5)) {
        lines.push(
          `  ${row.problem} · ${resultLabel(row.verdict)} · ${formatClock(row.contestTimeMs)}${
            row.handle ? ` · ${row.handle}` : ""
          }`,
        );
      }
    }
    if (source === "qoj" && !result.diagnostics?.startAtMs) {
      lines.push("", "尚未设置 VP 开始时间：开始 VP 时会自动填入。");
    }
    if (result.warnings?.length) {
      lines.push("", "提示：");
      for (const warning of result.warnings.slice(0, 6)) lines.push(`  · ${warning.message}`);
    }

    if (!S.session?.firstStartedAt) {
      lines.push("", "连接成功。开始 VP 后会自动检测提交。");
    } else if (localPhase() === "finished") {
      lines.push("", "比赛已结束，不再同步提交。");
    } else {
      const poll = await postJson("/api/detectors/poll", { source });
      if (poll.ok) {
        lines.push("", `同步完成：新增 ${poll.newCount || 0} 条，共识别 ${poll.count || 0} 条。`);
        if (poll.newCount > 0) setTimeout(() => loadState({ silent: true }), 120);
      } else {
        lines.push("", `连接正常，但同步失败：${poll.error || "未知错误"}`);
      }
    }
    setDetectResult(source, true, lines.join("\n"));
    refs.detectHint.textContent = `${label} 配置已保存。`;
    renderDetectors();
  } catch (error) {
    setDetectResult(source, false, `✕ 连接失败\n${error.message}`);
    refs.detectHint.textContent = `${label} 检测失败。`;
  } finally {
    S.detectBusy = null;
    if (button) button.disabled = false;
    renderDetectStates();
  }
}

async function saveDetectSettings(event) {
  event?.preventDefault();
  const submit = refs.detectForm.querySelector('button[type="submit"]');
  submit.disabled = true;
  refs.detectHint.textContent = "正在保存…";
  try {
    const result = await api("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(collectDetectSettings()),
    });
    S.settings = result.settings;
    fillDetectForm();
    closeDialog(refs.detectDialog);
    toast("平台监控配置已保存。", "ok", "设置已保存");
    renderDetectors();
  } catch (error) {
    toast(error.message, "error", "保存配置失败");
    refs.detectHint.textContent = "保存失败，请检查输入。";
  } finally {
    submit.disabled = false;
  }
}

/* -------------------------------------------------------------------------- */
/* 离线补录                                                                    */
/* -------------------------------------------------------------------------- */

function scoreRowFor(participantId) {
  if (!S.board) return null;
  if (Array.isArray(S.board.ownRows) && S.board.ownRows.length) {
    return (
      S.board.ownRows.find((row) => row.participantId === participantId) ||
      S.board.ownRows[0]
    );
  }
  return S.board.own || null;
}

function manualTargetParticipantId() {
  if (!S.multiTeam) return null;
  if (S.viewer?.role === "player") return S.myParticipantId || null;
  return S.manualTargetId || S.participants[0]?.id || null;
}

function buildManualTargetOptions() {
  if (!refs.manualTargetWrap || !refs.manualTarget) return;
  const list = S.multiTeam ? S.participants : [];
  refs.manualTargetWrap.hidden = list.length < 2;
  if (!list.length) {
    refs.manualTarget.innerHTML = "";
    return;
  }
  if (!S.manualTargetId || !list.some((p) => p.id === S.manualTargetId)) {
    S.manualTargetId = S.viewer?.role === "player" ? S.myParticipantId : list[0]?.id;
  }
  refs.manualTarget.innerHTML = list
    .map(
      (p) =>
        `<option value="${escapeAttr(p.id)}"${
          p.id === S.manualTargetId ? " selected" : ""
        }>${escapeHtml(p.name)}</option>`,
    )
    .join("");
}

function updateManualTargetHint() {
  S.manualTargetId = refs.manualTarget?.value || S.manualTargetId;
  buildProblemPicker();
  if (S.manualProblem) {
    refs.manualAttempt.value = String(existingAttemptsForAlias(S.manualProblem) + 1);
  }
  updateManualPreview();
}

function buildProblemPicker() {
  if (!S.ranklist || !S.board) return;
  const row = scoreRowFor(manualTargetParticipantId());
  refs.manualProblems.innerHTML = S.ranklist.problems
    .map((problem, index) => {
      const cell = row?.cells[index];
      const active = problem.alias === S.manualProblem;
      return `<button type="button" class="problem-choice ${active ? "active" : ""}" data-manual-problem="${escapeAttr(
        problem.alias,
      )}" title="${escapeAttr(problem.title)}">${escapeHtml(problem.alias)}${
        cell?.s ? '<span class="solved-dot"></span>' : ""
      }</button>`;
    })
    .join("");
}

function existingAttemptsForAlias(alias) {
  const index = S.ranklist?.problems.findIndex((p) => p.alias === alias);
  if (index == null || index < 0) return 0;
  const pid = manualTargetParticipantId();
  return S.submissions.filter(
    (s) => s.problemIndex === index && (pid ? s.participantId === pid : true),
  ).length;
}

function openManual() {
  if (!S.ranklist) {
    toast("请先导入榜单。", "warn");
    return;
  }
  if (!S.board) refreshBoard(true);
  buildManualTargetOptions();
  const row = scoreRowFor(manualTargetParticipantId());
  if (!S.manualProblem) {
    const unsolved = S.ranklist.problems.find((problem, index) => !row?.cells[index]?.s);
    S.manualProblem = unsolved?.alias || S.ranklist.problems[0].alias;
  }
  S.manualVerdict = "AC";
  $$("#verdictPicker button").forEach((button) =>
    button.classList.toggle("active", button.dataset.verdict === "AC"),
  );
  refs.attemptWrap.hidden = false;
  refs.manualAttempt.value = String(existingAttemptsForAlias(S.manualProblem) + 1);
  refs.manualTime.value = "";
  refs.manualTime.placeholder = formatClock(displayElapsed());
  refs.manualSubmitBtn.disabled = false;
  buildProblemPicker();
  updateManualPreview();
  openDialog(refs.manualDialog);
}

function selectManualProblem(alias) {
  S.manualProblem = alias;
  $$("[data-manual-problem]", refs.manualProblems).forEach((button) => {
    button.classList.toggle("active", button.dataset.manualProblem === alias);
  });
  refs.manualAttempt.value = String(existingAttemptsForAlias(alias) + 1);
  updateManualPreview();
}

function setManualVerdict(verdict) {
  S.manualVerdict = verdict;
  $$("#verdictPicker button").forEach((button) => {
    button.classList.toggle("active", button.dataset.verdict === verdict);
  });
  refs.attemptWrap.hidden = verdict !== "AC";
  updateManualPreview();
}

function manualTargetTime() {
  const text = refs.manualTime.value.trim();
  if (!text) return { ms: displayElapsed(), valid: true };
  const ms = parseClockInput(text);
  return ms == null ? { ms: null, valid: false } : { ms, valid: true };
}

function updateManualPreview() {
  if (!S.ranklist) return;
  const alias = S.manualProblem;
  const index = S.ranklist.problems.findIndex((p) => p.alias === alias);
  const problem = S.ranklist.problems[index];
  const time = manualTargetTime();
  const existing = existingAttemptsForAlias(alias);
  const solved = Boolean(scoreRowFor(manualTargetParticipantId())?.cells[index]?.s);
  let penaltyText = "—";
  const timeText = time.valid ? formatClock(time.ms) : "时间格式错误";
  let attemptHint = "";

  if (!time.valid) {
    penaltyText = "请检查时间";
  } else if (S.manualVerdict === "AC") {
    const attempt = Math.max(1, Math.floor(Number(refs.manualAttempt.value) || 1));
    const extra = Math.max(0, attempt - 1 - existing);
    penaltyText = `${Math.floor(time.ms / 60000) + extra * 20} min`;
    attemptHint = `本题已有 ${existing} 条记录；按第 ${attempt} 发通过计算，额外计入 ${extra} 发失败罚时。`;
    if (solved) attemptHint += " 本题已有 AC，新记录不会重复过题。";
  } else {
    penaltyText = "不计分";
    attemptHint = `本次 ${resultLabel(S.manualVerdict)} 会记录一次失败；若该题之后通过，将增加 20 分钟罚时。`;
  }
  if (S.manualVerdict === "AC") refs.attemptHint.textContent = attemptHint;
  refs.manualProblemHint.textContent = problem
    ? `${problem.alias} · ${problem.title}${solved ? " · 本队已通过" : ""}`
    : "选择一道题";
  refs.manualPreview.innerHTML = `
    <div><span>题号</span><strong>${escapeHtml(alias || "—")}</strong></div>
    <div><span>预计罚时</span><strong>${escapeHtml(penaltyText)}</strong></div>
    <div><span>提交时刻</span><strong>${escapeHtml(timeText)}</strong></div>
  `;
  refs.manualFreezeNote.hidden = !localFreeze();
  refs.manualTime.placeholder = formatClock(displayElapsed());
}

async function submitManual(event) {
  event?.preventDefault();
  if (!S.manualProblem) {
    toast("请先选择题目。", "warn");
    return;
  }
  const time = manualTargetTime();
  if (!time.valid) {
    toast("提交时间格式不正确，请使用 HH:MM:SS 或 MM:SS。", "warn");
    return;
  }
  const body = {
    problem: S.manualProblem,
    verdict: S.manualVerdict,
    attemptNo: Number(refs.manualAttempt.value) || 1,
    contestTimeMs: time.ms,
    participantId: manualTargetParticipantId() || undefined,
  };
  refs.manualSubmitBtn.disabled = true;
  try {
    await postJson("/api/submissions/manual", body);
    closeDialog(refs.manualDialog);
    toast(
      `${body.problem} · ${resultLabel(body.verdict)} · ${formatClock(time.ms)}`,
      "ok",
      "已写入提交",
    );
    setTimeout(() => loadState({ silent: true }), 80);
  } catch (error) {
    toast(error.message, "error", "补录失败");
  } finally {
    refs.manualSubmitBtn.disabled = false;
  }
}

/* -------------------------------------------------------------------------- */
/* 在线交题 (QOJ / Codeforces)                                                */
/* -------------------------------------------------------------------------- */

const CLIENT_EXT_LANG = {
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  "c++": "cpp",
  cp: "cpp",
  c: "c",
  py: "py",
  pyw: "py",
  java: "java",
  rs: "rs",
  kt: "kt",
  kts: "kt",
  go: "go",
};

const CLIENT_LANG_PRESETS = [
  { id: "cpp", label: "C++20 (自动匹配平台推荐)" },
  { id: "c++23", label: "C++23" },
  { id: "c++17", label: "C++17" },
  { id: "py", label: "PyPy 3" },
  { id: "python3", label: "Python 3" },
  { id: "java", label: "Java" },
  { id: "c", label: "C" },
  { id: "rs", label: "Rust" },
  { id: "kt", label: "Kotlin" },
  { id: "go", label: "Go" },
];

function inferLangClient(fileName) {
  const m = String(fileName || "").trim().toLowerCase().match(/\.([a-z0-9+]+)$/);
  return m ? CLIENT_EXT_LANG[m[1]] || "" : "";
}

function inferProblemClient(fileName) {
  const base = String(fileName || "").trim().split(/[/\\]/).pop() || "";
  const dot = base.indexOf(".");
  const stem = (dot >= 0 ? base.slice(0, dot) : base).trim();
  if (!stem || !S.ranklist?.problems?.length) return "";
  const valid = new Set(S.ranklist.problems.map((p) => p.alias.toUpperCase()));
  const check = (cand) => {
    const u = String(cand || "").toUpperCase();
    if (valid.has(u)) return u;
    const stripped = u.replace(/\d+$/, "");
    return stripped && valid.has(stripped) ? stripped : "";
  };
  if (/^[A-Za-z][0-9]*$/.test(stem) && stem.length <= 3) {
    const hit = check(stem);
    if (hit) return hit;
  }
  const m1 = stem.match(/^([A-Za-z][0-9]?)[_\-.\s]+/);
  if (m1 && check(m1[1])) return check(m1[1]);
  const m2 = stem.match(/^(?:cf|qoj|gym)?\d+([A-Za-z][0-9]?)$/i);
  if (m2 && check(m2[1])) return check(m2[1]);
  const m3 = stem.match(/^prob(?:lem)?[_\-\s]*([A-Za-z][0-9]?)$/i);
  if (m3 && check(m3[1])) return check(m3[1]);
  return "";
}

function updateSubmitCodeStats() {
  if (!refs.submitCode || !refs.submitCodeStats) return;
  const text = refs.submitCode.value || "";
  const bytes = new TextEncoder().encode(text).length;
  const lines = text ? text.split("\n").length : 0;
  refs.submitCodeStats.textContent = `${lines} 行 · ${
    bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`
  }`;
}

function renderSubmitProblemButtons() {
  if (!S.ranklist || !refs.submitProblems) return;
  if (!S.board) refreshBoard(true);
  refs.submitProblems.innerHTML = S.ranklist.problems
    .map((problem, index) => {
      const cell = S.board?.own?.cells?.[index];
      const active = problem.alias === S.submitProblem;
      return `<button type="button" class="problem-choice ${active ? "active" : ""}" data-submit-problem="${escapeAttr(
        problem.alias,
      )}" title="${escapeAttr(problem.title)}">${escapeHtml(problem.alias)}${
        cell?.s ? '<span class="solved-dot"></span>' : ""
      }</button>`;
    })
    .join("");
  const current = S.ranklist.problems.find((p) => p.alias === S.submitProblem);
  if (refs.submitProblemTitle) {
    refs.submitProblemTitle.textContent = current ? `${current.alias} · ${current.title}` : "请选择题目";
  }
}

function selectSubmitProblem(alias) {
  if (!alias) return;
  S.submitProblem = alias;
  renderSubmitProblemButtons();
}

function populateSubmitLanguages(preferred = "") {
  if (!refs.submitLang) return;
  const cached = S.submitLangCache[S.submitSource];
  const currentVal = preferred || refs.submitLang.value || "cpp";
  let html = `<optgroup label="通用预设（自动匹配平台对应编译器）">`;
  for (const item of CLIENT_LANG_PRESETS) {
    html += `<option value="${escapeAttr(item.id)}">${escapeHtml(item.label)}</option>`;
  }
  html += `</optgroup>`;
  if (Array.isArray(cached) && cached.length > 0) {
    html += `<optgroup label="${S.submitSource === "cf" ? "Codeforces 比赛编译器" : "QOJ 题目语言列表"}">`;
    for (const item of cached) {
      html += `<option value="${escapeAttr(item.id)}">${escapeHtml(item.label)}</option>`;
    }
    html += `</optgroup>`;
  }
  refs.submitLang.innerHTML = html;
  const hasOption = [...refs.submitLang.options].some((opt) => opt.value === currentVal);
  refs.submitLang.value = hasOption ? currentVal : "cpp";
}

function renderSubmitReadinessUI() {
  const r = S.submitReadiness;
  const qojReady = Boolean(r?.qoj?.ready);
  const cfReady = Boolean(r?.cf?.ready);
  const locked = Boolean(S.multiTeam && S.room?.platform);
  if (locked) {
    S.submitSource = S.room.platform === "cf" ? "cf" : "qoj";
    if (refs.submitPlatQoj) refs.submitPlatQoj.hidden = true;
    if (refs.submitPlatCf) refs.submitPlatCf.hidden = true;
    if (refs.submitPlatformNote) {
      refs.submitPlatformNote.hidden = false;
      refs.submitPlatformNote.textContent = `本场由管理员统一指定提交平台：${
        S.submitSource === "cf" ? "Codeforces" : "QOJ"
      }`;
    }
  }

  refs.submitPlatQoj?.classList.toggle("active", S.submitSource === "qoj");
  refs.submitPlatCf?.classList.toggle("active", S.submitSource === "cf");
  refs.submitPlatQoj?.classList.toggle("ready", qojReady);
  refs.submitPlatCf?.classList.toggle("ready", cfReady);

  if (refs.submitQojState) {
    refs.submitQojState.textContent = r?.qoj
      ? qojReady
        ? `就绪${r.qoj.contestId ? ` · contest ${r.qoj.contestId}` : ""}${r.qoj.username ? ` · ${r.qoj.username}` : ""}`
        : r.qoj.reason
      : "未加载";
  }
  if (refs.submitCfState) {
    refs.submitCfState.textContent = r?.cf
      ? cfReady
        ? `就绪${r.cf.handles ? ` · ${r.cf.handles}` : ""}`
        : r.cf.reason
      : "未加载";
  }

  const activeInfo = S.submitSource === "cf" ? r?.cf : r?.qoj;
  const needConfig = activeInfo ? !activeInfo.ready : false;
  const playerMode = Boolean(S.multiTeam && S.viewer?.role === "player");
  const adminMultiTeam = Boolean(S.multiTeam && S.viewer?.role === "admin");
  if (refs.submitQuickConfig) {
    refs.submitQuickConfig.hidden = !needConfig || adminMultiTeam;
    if (needConfig && !adminMultiTeam) {
      const urlField = refs.submitQuickUrl?.closest(".form-field");
      if (urlField) urlField.hidden = playerMode;
      if (S.submitSource === "cf") {
        refs.submitQuickTitle.textContent = playerMode
          ? "填写你的 Codeforces 登录 Cookie"
          : "快速配置 Codeforces 交题凭据";
        refs.submitQuickUrlLabel.textContent = "CF 比赛链接 (Contest / Gym / Group)";
        refs.submitQuickUrl.placeholder = "https://codeforces.com/gym/105500 或 Group 比赛链接";
        refs.submitQuickUrl.value = activeInfo.contestUrl || S.settings?.codeforces?.contestUrl || "";
        refs.submitQuickCookieLabel.textContent = "CF 登录 Cookie 或 Copy as cURL（直接交题必填）";
        refs.submitQuickCookie.placeholder =
          "F12 → Network 右键带齿轮图标 ⚙️ 的请求（勿选「自 service worker」行）→ 复制为 cURL (bash) 或 (cmd)";
      } else {
        refs.submitQuickTitle.textContent = playerMode
          ? "填写你的 QOJ 登录 Cookie"
          : "快速配置 QOJ 交题凭据";
        refs.submitQuickUrlLabel.textContent = "QOJ 比赛链接或编号";
        refs.submitQuickUrl.placeholder = "https://qoj.ac/contest/3945 或 3945";
        refs.submitQuickUrl.value = activeInfo.contestUrl || S.settings?.qoj?.contestUrl || "";
        refs.submitQuickCookieLabel.textContent = "QOJ 登录 Cookie 或 Copy as cURL（必填）";
        refs.submitQuickCookie.placeholder = "__Host-UOJSESSID=xxxx... 或 F12 → Network → Copy as cURL";
      }
    }
  }
  if (adminMultiTeam && refs.submitPlatformNote) {
    refs.submitPlatformNote.textContent = `本场提交平台已锁定为 ${
      S.submitSource === "cf" ? "Codeforces" : "QOJ"
    }；各队交题与同步凭据在「比赛管理 → 已加入的队伍」里由各队自己填写。`;
  }
}

async function refreshSubmitInfo({ pickRecommended = false } = {}) {
  try {
    const info = await api("/api/submit/info");
    S.submitReadiness = info.readiness || null;
    if (info.platform) S.room = { ...(S.room || {}), platform: info.platform };
    if (S.multiTeam) {
      S.submitSource = (info.platform || S.room?.platform) === "cf" ? "cf" : "qoj";
    } else if (pickRecommended && info.readiness?.recommendedSource) {
      S.submitSource = info.readiness.recommendedSource;
    }
    renderSubmitReadinessUI();
    populateSubmitLanguages();
  } catch (err) {
    if (refs.submitHint) refs.submitHint.textContent = err.message;
  }
}

function selectSubmitSource(source) {
  if (S.multiTeam && S.room?.platform) {
    toast(
      `本场提交平台已由管理员锁定为 ${S.room.platform === "cf" ? "Codeforces" : "QOJ"}。`,
      "warn",
    );
    renderSubmitReadinessUI();
    return;
  }
  S.submitSource = source === "cf" ? "cf" : "qoj";
  renderSubmitReadinessUI();
  populateSubmitLanguages();
}

async function saveQuickSubmitCreds() {
  const url = refs.submitQuickUrl.value.trim();
  const cookie = refs.submitQuickCookie.value.trim();
  const me = myParticipant();
  const playerMode = S.multiTeam && S.viewer?.role === "player" && me;

  if (playerMode) {
    if (!cookie) {
      toast("请粘贴你的登录 Cookie 或整段 cURL。", "warn");
      return;
    }
    refs.btnSubmitSaveQuick.disabled = true;
    refs.submitQuickHint.textContent = "正在保存…";
    try {
      const patch = S.submitSource === "cf" ? { cf: { cookie } } : { qoj: { cookie } };
      const res = await api(`/api/participants/${encodeURIComponent(me.id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      if (res.participant) {
        S.participants = S.participants.map((p) =>
          p.id === res.participant.id ? res.participant : p,
        );
      }
      refs.submitQuickCookie.value = "";
      refs.submitQuickHint.textContent = "";
      await refreshSubmitInfo();
      toast("你的交题凭据已保存，现在可以直接提交代码。", "ok", "凭据已就绪");
    } catch (err) {
      refs.submitQuickHint.textContent = err.message;
      toast(err.message, "error", "保存失败");
    } finally {
      refs.btnSubmitSaveQuick.disabled = false;
    }
    return;
  }

  if (!url && !cookie) {
    toast("请填写比赛链接和登录 Cookie（或直接粘贴整段 cURL）。", "warn");
    return;
  }
  refs.btnSubmitSaveQuick.disabled = true;
  refs.submitQuickHint.textContent = "正在保存…";
  try {
    const payload =
      S.submitSource === "cf"
        ? {
            codeforces: {
              ...S.settings?.codeforces,
              enabled: true,
              mode: "html",
              contestUrl: url || S.settings?.codeforces?.contestUrl || "",
              cookie,
            },
          }
        : {
            qoj: {
              ...S.settings?.qoj,
              enabled: true,
              contestUrl: url || S.settings?.qoj?.contestUrl || "",
              cookie,
            },
          };
    const res = await api("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    S.settings = res.settings;
    refs.submitQuickCookie.value = "";
    refs.submitQuickHint.textContent = "";
    await refreshSubmitInfo();
    renderDetectors();
    toast("交题凭据已保存，现在可以直接提交代码。", "ok", "凭据已就绪");
  } catch (err) {
    refs.submitQuickHint.textContent = err.message;
    toast(err.message, "error", "保存失败");
  } finally {
    refs.btnSubmitSaveQuick.disabled = false;
  }
}

async function refreshRemoteLanguages() {
  if (!S.ranklist) return;
  refs.btnRefreshLangs.disabled = true;
  try {
    const q = new URLSearchParams({
      source: S.submitSource,
      problem: S.submitProblem || "",
    });
    const res = await api(`/api/submit/languages?${q.toString()}`);
    if (Array.isArray(res.languages) && res.languages.length > 0) {
      S.submitLangCache[S.submitSource] = res.languages;
      populateSubmitLanguages(res.languages[0].id);
      toast(
        `已从 ${S.submitSource.toUpperCase()} 读取 ${res.languages.length} 个编译器选项${
          res.viewerHandle ? `（登录账号：${res.viewerHandle}）` : ""
        }。`,
        "ok",
        "编译器列表已更新",
      );
      await refreshSubmitInfo();
    }
  } catch (err) {
    toast(err.message, "error", "读取编译器失败");
  } finally {
    refs.btnRefreshLangs.disabled = false;
  }
}

async function loadSubmitFile(file) {
  if (!file) return;
  if (file.size > 512 * 1024) {
    toast("源码文件不能超过 512 KB。", "error");
    return;
  }
  const text = await file.text();
  S.submitFileName = file.name || "";
  refs.submitCode.value = text;
  refs.submitFileName.textContent = `${file.name} (${
    file.size >= 1024 ? `${(file.size / 1024).toFixed(1)} KB` : `${file.size} B`
  })`;
  updateSubmitCodeStats();

  const inferredProb = inferProblemClient(file.name);
  if (inferredProb) {
    selectSubmitProblem(inferredProb);
  }
  const inferredLang = inferLangClient(file.name);
  if (inferredLang) {
    populateSubmitLanguages(inferredLang);
  }
}

async function openSubmitDialog(prefillAlias = "") {
  if (!S.ranklist) {
    toast("请先导入榜单。", "warn");
    return;
  }
  if (!S.board) refreshBoard(true);
  if (prefillAlias && S.ranklist.problems.some((p) => p.alias === prefillAlias)) {
    S.submitProblem = prefillAlias;
  } else if (!S.submitProblem || !S.ranklist.problems.some((p) => p.alias === S.submitProblem)) {
    const unsolved = S.ranklist.problems.find((_, idx) => !S.board?.own?.cells?.[idx]?.s);
    S.submitProblem = unsolved?.alias || S.ranklist.problems[0]?.alias || "A";
  }

  refs.submitClockPill.textContent = formatClock(displayElapsed());
  refs.submitResultBox.hidden = true;
  refs.submitResultBox.textContent = "";
  refs.submitHint.textContent = "提交后自动追踪评测结果并计入本队榜单";
  renderSubmitProblemButtons();
  populateSubmitLanguages();
  updateSubmitCodeStats();
  openDialog(refs.submitDialog);
  await refreshSubmitInfo({ pickRecommended: !S.submitReadiness });
}

async function handleDirectSubmit(event) {
  event?.preventDefault();
  if (S.submitBusy) return;
  if (!S.submitProblem) {
    toast("请先选择题目。", "warn");
    return;
  }
  const code = refs.submitCode.value || "";
  if (!code.trim()) {
    toast("请粘贴或选择要提交的源代码。", "warn");
    refs.submitCode.focus();
    return;
  }

  S.submitBusy = true;
  refs.submitSendBtn.disabled = true;
  refs.submitResultBox.hidden = false;
  refs.submitResultBox.className = "test-result";
  refs.submitResultBox.textContent = `正在向 ${S.submitSource.toUpperCase()} 提交题目 ${S.submitProblem}，请稍候…`;

  try {
    const res = await postJson("/api/submit", {
      source: S.submitSource,
      problem: S.submitProblem,
      language: refs.submitLang.value || "cpp",
      code,
      fileName: S.submitFileName || "",
      autoStart: refs.submitAutoStart.checked,
    });
    const remote = res.remote || {};
    const sub = res.submission || {};
    const lines = [
      `✓ 提交成功！远端编号：#${remote.submissionId}`,
      `平台：${remote.source === "cf" ? "Codeforces" : "QOJ"} · 题目：${sub.problem} · 语言：${
        remote.languageLabel || remote.language
      }`,
      `计入比赛时间：${formatClock(sub.contestTimeMs)}${res.autoStarted ? "（已自动开始 VP 计时）" : ""}`,
    ];
    if (remote.submissionUrl) lines.push(`远端链接：${remote.submissionUrl}`);
    lines.push("状态：PENDING（后台已开启 2.5s 快速轮询，出结果后榜单将自动更新并弹窗提示）");
    refs.submitResultBox.textContent = lines.join("\n");
    toast(
      `#${remote.submissionId} · ${remote.languageLabel || remote.language} · 等待评测结果`,
      "ok",
      `已提交 ${sub.problem}`,
    );
    setTimeout(() => loadState({ silent: true }), 100);
  } catch (err) {
    refs.submitResultBox.className = "test-result error";
    refs.submitResultBox.textContent = `✕ 提交失败\n${err.message}`;
    toast(err.message, "error", "交题失败");
  } finally {
    S.submitBusy = false;
    refs.submitSendBtn.disabled = false;
  }
}

/* -------------------------------------------------------------------------- */
/* 队伍详情                                                                    */
/* -------------------------------------------------------------------------- */

function openTeamDetail(teamId) {
  if (!S.board) return;
  const row = S.board.rows.find((item) => item.id === teamId);
  if (!row) return;
  const team = S.ranklist.teams.find((item) => item.id === teamId);
  const effective = row.isOwn
    ? S.board.ownFrozen
      ? S.board.historicalTime
      : S.board.elapsedMs
    : S.board.historicalTime;

  const blindOpponent = Boolean(S.board.ccpc?.blindActive && !row.isOwn);
  const order =
    blindOpponent && Array.isArray(row.displayOrder)
      ? row.displayOrder
      : S.ranklist.problems.map((_, p) => ({ problemIndex: p, revealed: true, tier: 1 }));

  refs.detailTeamName.textContent = row.name;
  const problemRows = order
    .map((slot) => {
      const p = slot.problemIndex;
      const problem = S.ranklist.problems[p];
      const cell = row.cells[p];
      const hideIdentity = blindOpponent && !slot.revealed;
      let events = [];
      if (row.isOwn) {
        events = S.submissions
          .filter(
            (sub) =>
              sub.problemIndex === p &&
              (row.participantId ? sub.participantId === row.participantId : true) &&
              sub.contestTimeMs <= effective,
          )
          .sort((a, b) => a.contestTimeMs - b.contestTimeMs);
      } else if (team && !(hideIdentity && slot.tier === 4)) {
        events = (team.events || []).filter((event) => event.p === p && event.t <= effective);
      }
      const triesText = cell ? formatTriesText(cell) : "0 tries";
      const result = cell?.s
        ? `solved · ${cell.a} min · ${triesText}`
        : cell && (cell.t > 0 || cell.pending || cell.frozenTries > 0)
          ? `${cell.pending ? "pending" : "not solved"} · ${triesText}`
          : "no submissions";
      const lines = events
        .slice(-4)
        .map(
          (event) =>
            `<div class="detail-events">${formatClock(event.t ?? event.contestTimeMs)} · ${escapeHtml(
              resultLabel(event.r ?? event.verdict),
            )}</div>`,
        )
        .join("");
      const aliasText = hideIdentity ? "?" : problem.alias;
      const titleText = hideIdentity
        ? `未公开题号（AC 未达 ${S.board.ccpc.threshold} 队）`
        : problem.title;
      return `<div class="detail-problem-row ${cell?.s ? "ac" : ""}">
        <span class="alias">${escapeHtml(aliasText)}</span>
        <span>${escapeHtml(titleText)}</span>
        <span class="detail-result">${escapeHtml(result)}</span>
        ${lines}
      </div>`;
    })
    .join("");

  const members = (row.members || [])
    .map((m) => `<span class="member-pill">${escapeHtml(m)}</span>`)
    .join("");
  const medalText = row.medal
    ? ` · ${MEDAL_META[row.medal].label}`
    : row.official === false
      ? " · 非正式队伍"
      : "";

  refs.teamDetailBody.innerHTML = `
    <div class="detail-hero">
      <div class="detail-avatar">${escapeHtml(initials(row.name))}</div>
      <div class="detail-meta">
        <h3>${escapeHtml(row.name)}${row.medal ? ` ${medalIcon(row.medal)}` : ""}</h3>
        <p>${escapeHtml(row.organization || "个人 / 无单位")}${medalText}${
          row.isOwn ? (row.isMe ? " · 我的队伍" : " · 本场队伍") : ""
        }</p>
        ${
          row.participantId
            ? `<p><span class="text-muted small">团队 ID</span> <code>${escapeHtml(row.participantId)}</code></p>`
            : ""
        }
      </div>
      <div class="detail-stats">
        <div><strong>${row.rank}</strong><span>rank</span></div>
        <div><strong>${row.solved}</strong><span>solved</span></div>
        <div><strong>${row.penalty}</strong><span>penalty</span></div>
      </div>
    </div>
    ${members ? `<div class="detail-members">${members}</div>` : ""}
    <div class="detail-problem-list">${problemRows}</div>
  `;
  openDialog(refs.teamDialog);
}

/* -------------------------------------------------------------------------- */
/* 确认框                                                                      */
/* -------------------------------------------------------------------------- */

let confirmResolver = null;

function confirmAction({ title, message, confirmText = "确认", danger = true }) {
  if (confirmResolver) {
    confirmResolver(false);
    confirmResolver = null;
  }
  refs.confirmTitle.textContent = title || "确认操作";
  refs.confirmMessage.textContent = message || "此操作不可撤销。";
  refs.confirmOk.textContent = confirmText;
  refs.confirmOk.className = `btn btn-sm ${danger ? "btn-danger" : "btn-primary"}`;
  openDialog(refs.confirmDialog);
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function resolveConfirm(value) {
  if (!confirmResolver) return;
  const resolve = confirmResolver;
  confirmResolver = null;
  closeDialog(refs.confirmDialog);
  resolve(value);
}

/* -------------------------------------------------------------------------- */
/* 导入 / 重置                                                                 */
/* -------------------------------------------------------------------------- */

async function importRanklistFile(file, { skipConfirm = false } = {}) {
  if (!file) return;
  if (!skipConfirm && S.session) {
    const ok = await confirmAction({
      title: "导入新榜单？",
      message:
        "导入会立刻结束当前 VP，并清空本队提交记录；旧比赛的自动检测会关闭，比赛链接会清空（队伍、Handle 与 Cookie 保留）。旧会话会先备份到 data/backups/。",
      confirmText: "导入并新开 VP",
    });
    if (!ok) return;
  }
  try {
    toast("正在解析榜单…", "info", "导入中", 2500);
    const response = await fetch("/api/ranklist/import", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-File-Name": encodeURIComponent(file.name || "ranklist.srk.json"),
      },
      body: file,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || `导入失败（HTTP ${response.status}）`);
    S.lastBoardSignature = "";
    closeDialog(refs.settingsDialog);
    closeDialog(refs.detectDialog);
    await loadState();
    toast(
      `已导入 ${data.stats?.teams || 0} 支队伍 / ${data.stats?.problems || 0} 道题。`,
      "ok",
      "榜单导入成功",
    );
  } catch (error) {
    toast(error.message, "error", "榜单导入失败");
  }
}

async function loadSampleRanklist() {
  if (S.session) {
    const ok = await confirmAction({
      title: "载入示例榜单？",
      message: "这会结束当前 VP 并清空提交记录（自动备份旧会话）。",
      confirmText: "载入示例",
    });
    if (!ok) return;
  }
  try {
    await postJson("/api/ranklist/sample");
    closeDialog(refs.settingsDialog);
    S.lastBoardSignature = "";
    await loadState();
    toast("已载入程序目录中的示例榜单。", "ok", "示例榜单");
  } catch (error) {
    toast(error.message, "error", "载入示例失败");
  }
}

async function togglePlay() {
  if (!S.session || !S.ranklist) return;
  const phase = localPhase();
  const previewStart = !S.session.firstStartedAt;
  try {
    if (phase === "running") {
      const result = await postJson("/api/session/pause");
      applySessionResponse(result.session);
      toast(`已暂停在 ${formatClock(result.session.elapsedMs)}。`, "info", "已暂停");
    } else if (phase === "ready" || phase === "paused") {
      const result = await postJson("/api/session/start");
      applySessionResponse(result.session);
      toast(
        phase === "ready"
          ? "VP 开始，榜单进入实时模式。"
          : previewStart
            ? "已从预览时刻开始计时。"
            : "VP 已继续。",
        "ok",
        phase === "ready" ? "开始 VP" : "继续",
      );
    }
  } catch (error) {
    toast(error.message, "error", "操作失败");
  }
}

async function syncSource(source) {
  const button = $(`[data-sync="${source}"]`);
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    const result = await postJson("/api/detectors/poll", { source });
    const label = source === "cf" ? "CF" : "QOJ";
    if (!result.ok) {
      toast(result.error || "同步失败。", "error", `${label} 同步失败`);
    } else if (result.newCount > 0) {
      toast(`新增 ${result.newCount} 条提交。`, "ok", `${label} 同步完成`);
    } else {
      toast("本轮没有新的提交。", "info", `${label} 已同步`);
    }
    setTimeout(() => loadState({ silent: true }), 100);
  } catch (error) {
    toast(error.message, "error", "同步失败");
  } finally {
    button.disabled = false;
  }
}

async function deleteSubmission(id) {
  const sub = S.submissions.find((item) => item.id === id);
  if (!sub) return;
  const ok = await confirmAction({
    title: "删除这条提交？",
    message: `删除 ${sub.problem} · ${resultLabel(sub.verdict)}（${formatClock(
      sub.contestTimeMs,
    )}）后，本题罚时与排名会立即重算。${
      sub.source !== "manual" ? "自动检测来源的记录会被加入忽略列表，不会再次同步回来。" : ""
    }`,
    confirmText: "删除并重算",
  });
  if (!ok) return;
  try {
    await api(`/api/submissions/${encodeURIComponent(id)}`, { method: "DELETE" });
    toast("提交已删除，榜单已重算。", "ok");
    setTimeout(() => loadState({ silent: true }), 60);
  } catch (error) {
    toast(error.message, "error", "删除失败");
  }
}

async function resetSession() {
  const ok = await confirmAction({
    title: "重置当前 VP？",
    message: "时钟会归零、本队提交会清空，队伍与检测设置保留。旧会话会自动备份到 data/backups/。",
    confirmText: "重置 VP",
  });
  if (!ok) return;
  try {
    await postJson("/api/session/reset", { keepTeam: true, keepSettings: true });
    closeDialog(refs.settingsDialog);
    S.lastBoardSignature = "";
    await loadState();
    toast("已回到准备状态，可以重新开始 VP。", "ok", "重置完成");
  } catch (error) {
    toast(error.message, "error", "重置失败");
  }
}

async function clearIgnored() {
  if (S.ignoredCount === 0) {
    toast("当前没有忽略记录。", "info");
    return;
  }
  const ok = await confirmAction({
    title: "清除忽略列表？",
    message: "之后再次同步时，之前删除过的自动检测提交可能会重新出现在榜单中。",
    confirmText: "清除",
  });
  if (!ok) return;
  try {
    await postJson("/api/submissions/ignored/clear");
    toast("忽略列表已清除。", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error", "操作失败");
  }
}

/* -------------------------------------------------------------------------- */
/* 比赛管理（服务器端）                                                        */
/* -------------------------------------------------------------------------- */

function formatSyncTime(value) {
  if (!value) return "从未";
  try {
    return new Date(value).toLocaleTimeString("zh-CN", { hour12: false });
  } catch {
    return "—";
  }
}

function participantSyncState(p) {
  const qoj = p.qoj || {};
  if (qoj.lastError) return { cls: "status-error", text: `失败：${qoj.lastError}` };
  if (qoj.lastSuccessAt) {
    return {
      cls: "status-ok",
      text: `${formatSyncTime(qoj.lastSuccessAt)} 同步 · ${qoj.lastCount || 0} 条（新增 ${
        qoj.lastNew || 0
      }）`,
    };
  }
  if (qoj.running) return { cls: "", text: "同步中…" };
  if (!qoj.enabled) return { cls: "", text: "已关闭自动同步" };
  if (!qoj.hasCookie) return { cls: "status-error", text: "缺少 Cookie" };
  if (!qoj.username) return { cls: "", text: "缺少用户名" };
  return { cls: "", text: "等待开赛后同步" };
}

function renderRoomTeams() {
  if (!refs.roomTeamList) return;
  const list = S.participants || [];
  refs.roomTeamCount.textContent = String(list.length);
  refs.roomTeamEmpty.hidden = list.length > 0;
  refs.roomTeamList.innerHTML = list
    .map((p) => {
      const status = participantSyncState(p);
      const cfMode = (S.room?.platform || "qoj") === "cf";
      const accountText = cfMode
        ? p.cf?.handles
          ? `${escapeHtml(p.cf.handles)}${p.cf.hasCookie ? "" : ' · <span class="status-error">无 Cookie</span>'}`
          : "未填写"
        : p.qoj?.username
          ? `${escapeHtml(p.qoj.username)}${p.qoj.hasCookie ? "" : ' · <span class="status-error">无 Cookie</span>'}`
          : "未填写";
      const memberText = (p.members || []).length ? p.members.join("、") : p.organization || "—";
      return `<tr data-participant-row="${escapeAttr(p.id)}">
        <td class="team-cell">
          <strong>${escapeHtml(p.name)}${p.online ? ' <span class="badge bg-success">在线</span>' : ""}</strong>
          <small><code>${escapeHtml(p.id)}</code> · ${escapeHtml(memberText)}</small>
        </td>
        <td>${accountText}</td>
        <td>${p.submissionCount || 0}</td>
        <td class="${status.cls}">${escapeHtml(status.text)}</td>
        <td>
          <div class="team-actions">
            <button type="button" class="btn btn-outline-secondary btn-sm" data-room-sync="${escapeAttr(
              p.id,
            )}" title="用该队 Cookie 立即同步 QOJ">
              <svg class="nav-icon"><use href="#i-refresh"></use></svg>
            </button>
            <button type="button" class="btn btn-outline-danger btn-sm" data-room-remove="${escapeAttr(
              p.id,
            )}" title="移除该队伍及其提交">
              <svg class="nav-icon"><use href="#i-trash"></use></svg>
            </button>
          </div>
        </td>
      </tr>`;
    })
    .join("");
}

function fillRoomDialog() {
  if (!refs.roomDialog) return;
  const room = S.room || {};
  if (refs.roomCodeValue) refs.roomCodeValue.textContent = room.code || "—";
  if (refs.roomAdminKeyValue) refs.roomAdminKeyValue.textContent = S.adminKey || "—";
  if (refs.roomServerHint) {
    const urls = [`${location.protocol}//${location.host}`];
    refs.roomServerHint.textContent = urls.join(" / ");
    refs.roomServerHint.title = "选手在同一局域网内打开这个地址，选择“选手 · 客户端”";
  }
  if (refs.roomPlatformQoj) refs.roomPlatformQoj.checked = room.platform !== "cf";
  if (refs.roomPlatformCf) refs.roomPlatformCf.checked = room.platform === "cf";
  if (refs.roomHint) {
    const platformText = room.platform === "cf" ? "Codeforces" : "QOJ";
    const count = Number(room.participantCount) || 0;
    refs.roomHint.textContent = count
      ? `本场提交平台：${platformText} · 已加入 ${count} 支队伍`
      : `本场提交平台：${platformText} · 还没有队伍加入`;
  }
  renderRoomTeams();
}

async function openRoomDialog() {
  try {
    const data = await api("/api/room");
    S.room = data.room || S.room;
    S.participants = Array.isArray(data.participants) ? data.participants : S.participants;
    S.multiTeam = Boolean(data.multiTeam ?? S.participants.length);
    fillRoomDialog();
    openDialog(refs.roomDialog);
  } catch (error) {
    toast(error.message, "error", "打开比赛管理失败");
  }
}

async function changeRoomPlatform(platform) {
  try {
    const res = await api("/api/room", {
      method: "PATCH",
      body: JSON.stringify({ platform }),
    });
    S.room = res.room;
    applyRoleUI();
    fillRoomDialog();
    toast(`本场提交平台已切换为 ${platform === "cf" ? "Codeforces" : "QOJ"}。`, "ok", "已保存");
  } catch (error) {
    toast(error.message, "error", "切换平台失败");
    fillRoomDialog();
  }
}

async function regenerateRoomCode() {
  const ok = await confirmAction({
    title: "更换房间码？",
    message: "已经加入的队伍不受影响；还没加入的选手需要新房间码。",
    confirmText: "更换",
    danger: false,
  });
  if (!ok) return;
  try {
    const res = await postJson("/api/room/code");
    S.room = res.room;
    fillRoomDialog();
    toast(`新房间码：${res.room.code}`, "ok");
  } catch (error) {
    toast(error.message, "error", "更换失败");
  }
}

async function regenerateAdminKey() {
  const ok = await confirmAction({
    title: "更换管理密钥？",
    message: "其他电脑上的管理员需要重新输入新密钥才能进入。",
    confirmText: "更换",
  });
  if (!ok) return;
  try {
    const res = await postJson("/api/room/key");
    S.room = res.room;
    S.adminKey = res.room.adminKey;
    writeStored(IDENTITY.adminKey, res.room.adminKey || "");
    fillRoomDialog();
    toast(`新管理密钥：${res.room.adminKey}`, "ok");
  } catch (error) {
    toast(error.message, "error", "更换失败");
  }
}

async function syncAllParticipants() {
  const source = S.room?.platform === "cf" ? "cf" : "qoj";
  refs.btnRoomSyncAll.disabled = true;
  try {
    const res = await postJson("/api/detectors/poll", { source });
    if (!res.ok) toast(res.error || "同步失败", "error", "同步失败");
    else toast(`新增 ${res.newCount || 0} 条提交。`, "ok", "已同步所有队伍");
    await loadState({ silent: true });
    fillRoomDialog();
  } catch (error) {
    toast(error.message, "error", "同步失败");
  } finally {
    refs.btnRoomSyncAll.disabled = false;
  }
}

async function syncParticipant(id) {
  const button = $(`[data-room-sync="${id}"]`);
  if (button) button.disabled = true;
  try {
    const res = await postJson(`/api/participants/${encodeURIComponent(id)}/sync`);
    if (!res.ok) toast(res.error || "同步失败", "error", "同步失败");
    else toast(`新增 ${res.newCount || 0} 条提交。`, "ok", "同步完成");
    await loadState({ silent: true });
    renderRoomTeams();
  } catch (error) {
    toast(error.message, "error", "同步失败");
  } finally {
    if (button) button.disabled = false;
  }
}

async function removeParticipant(id) {
  const team = S.participants.find((p) => p.id === id);
  const ok = await confirmAction({
    title: `移除 ${team?.name || "该队伍"}？`,
    message: "该队伍及其全部提交记录会从本场移除，选手需要重新加入。",
    confirmText: "移除",
  });
  if (!ok) return;
  try {
    await api(`/api/participants/${encodeURIComponent(id)}`, { method: "DELETE" });
    toast("队伍已移除。", "ok");
    await loadState({ silent: true });
    fillRoomDialog();
  } catch (error) {
    toast(error.message, "error", "移除失败");
  }
}

async function copyText(text, label) {
  const value = String(text || "");
  if (!value || value === "—") {
    toast("暂无可复制的内容。", "warn");
    return;
  }
  try {
    await navigator.clipboard.writeText(value);
    toast(`${label}已复制。`, "ok");
  } catch {
    window.prompt(`复制${label}：`, value);
  }
}

/* -------------------------------------------------------------------------- */
/* 我的队伍（选手端）                                                          */
/* -------------------------------------------------------------------------- */

function renderPlayerSyncState(me) {
  if (!refs.playerSyncState) return;
  const status = participantSyncState(me || {});
  const qoj = me?.qoj || {};
  const detail = qoj.lastSuccessAt
    ? `最近成功 ${formatSyncTime(qoj.lastSuccessAt)} · 识别 ${qoj.lastCount || 0} 条 / 新增 ${
        qoj.lastNew || 0
      } 条`
    : "开赛后会按间隔自动同步。";
  refs.playerSyncState.innerHTML = `<svg class="nav-icon"><use href="#i-wifi"></use></svg><span>${
    qoj.hasCookie ? "QOJ 凭证已保存" : "还没有保存 QOJ 登录凭证"
  } · ${escapeHtml(status.text)}<br /><span class="text-muted small">${escapeHtml(detail)}</span></span>`;
}

function fillPlayerForm() {
  const me = myParticipant();
  if (!me || !refs.playerForm) return;
  if (refs.playerTeamId) refs.playerTeamId.value = me.id || "";
  refs.playerTeamName.value = me.name || "";
  refs.playerOrg.value = me.organization || "";
  refs.playerMembers.value = (me.members || []).join(", ");
  refs.playerQojUsername.value = me.qoj?.username || "";
  refs.playerQojUserId.value = me.qoj?.userId || "";
  refs.playerQojCookie.value = "";
  refs.playerQojCookie.placeholder = me.qoj?.hasCookie
    ? "已保存登录凭证；留空表示不修改，粘贴新内容可覆盖"
    : "粘贴 __Host-UOJSESSID=... 或浏览器 Copy as cURL";
  refs.playerSyncEnabled.checked = me.qoj?.enabled !== false;
  const cfMode = (S.room?.platform || "qoj") === "cf";
  if (refs.playerCfFields) refs.playerCfFields.hidden = !cfMode;
  if (refs.playerCfCookieField) refs.playerCfCookieField.hidden = !cfMode;
  if (refs.playerCfHandles) refs.playerCfHandles.value = me.cf?.handles || "";
  if (refs.playerCfCookie) {
    refs.playerCfCookie.value = "";
    refs.playerCfCookie.placeholder = me.cf?.hasCookie
      ? "已保存 CF 登录凭证；留空表示不修改"
      : "粘贴 codeforces.com 的 Cookie 或 Copy as cURL";
  }
  refs.playerHint.textContent = cfMode
    ? "本场由管理员指定在 Codeforces 提交：Handle 用于同步状态，Cookie 用于直接交题。"
    : "只有你自己的队伍能看到并修改这些信息；其他队伍看不到你的 Cookie。";
  renderPlayerSyncState(me);
}

async function openPlayerDialog() {
  try {
    const data = await api("/api/room");
    S.participants = Array.isArray(data.participants) ? data.participants : S.participants;
    S.myParticipantId = data.viewer?.participantId || S.myParticipantId;
    fillPlayerForm();
    openDialog(refs.playerDialog);
  } catch (error) {
    toast(error.message, "error", "读取队伍信息失败");
  }
}

async function savePlayerInfo(event) {
  event?.preventDefault();
  const me = myParticipant();
  if (!me) {
    toast("队伍信息还没有加载完成。", "warn");
    return;
  }
  refs.btnPlayerSave.disabled = true;
  try {
    const qoj = {
      enabled: refs.playerSyncEnabled.checked,
    };
    const qojUsername = refs.playerQojUsername.value.trim();
    const qojUserId = refs.playerQojUserId.value.trim();
    if (qojUsername) qoj.username = qojUsername;
    if (qojUserId) qoj.userId = qojUserId;
    const cookie = refs.playerQojCookie.value.trim();
    if (cookie) qoj.cookie = cookie;
    const cf = {
      handles: refs.playerCfHandles?.value.trim() || "",
    };
    const cfCookie = refs.playerCfCookie?.value.trim() || "";
    if (cfCookie) cf.cookie = cfCookie;
    const patch = {
      name: refs.playerTeamName.value.trim(),
      organization: refs.playerOrg.value.trim(),
      members: refs.playerMembers.value,
      qoj,
    };
    if ((S.room?.platform || "qoj") === "cf") patch.cf = cf;
    const res = await api(`/api/participants/${encodeURIComponent(me.id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    if (res.participant) {
      S.participants = S.participants.map((p) => (p.id === res.participant.id ? res.participant : p));
    }
    fillPlayerForm();
    applyRoleUI();
    toast("队伍信息已保存。", "ok");
    await loadState({ silent: true });
  } catch (error) {
    toast(error.message, "error", "保存失败");
  } finally {
    refs.btnPlayerSave.disabled = false;
  }
}

async function syncMyTeam() {
  const me = myParticipant();
  if (!me) return;
  refs.btnPlayerSync.disabled = true;
  try {
    const res = await postJson(`/api/participants/${encodeURIComponent(me.id)}/sync`);
    if (!res.ok) toast(res.error || "同步失败", "error", "同步失败");
    else toast(`新增 ${res.newCount || 0} 条提交。`, "ok", "同步完成");
    await loadState({ silent: true });
    fillPlayerForm();
  } catch (error) {
    toast(error.message, "error", "同步失败");
  } finally {
    refs.btnPlayerSync.disabled = false;
  }
}

async function leaveRoom() {
  const ok = await confirmAction({
    title: "退出这场比赛？",
    message: "退出后你的队伍与提交会从本场移除；需要重新加入才能继续。",
    confirmText: "退出比赛",
  });
  if (!ok) return;
  try {
    await postJson("/api/room/leave", {});
  } catch {
    // 即使请求失败也清掉本地令牌，避免卡在无效状态。
  }
  clearPlayerToken();
  writeSessionRole("");
  location.reload();
}

/* -------------------------------------------------------------------------- */
/* SSE                                                                         */
/* -------------------------------------------------------------------------- */

function connectSSE() {
  if (S.sse) S.sse.close();
  const token = readStored(IDENTITY.token);
  const source = new EventSource(
    token ? `/api/stream?token=${encodeURIComponent(token)}` : "/api/stream",
  );
  S.sse = source;

  source.addEventListener("hello", () => setConnection(true));
  source.onopen = () => {
    setConnection(true);
    if (S.sseOpenedOnce) loadState({ silent: true });
    S.sseOpenedOnce = true;
  };
  source.onerror = () => setConnection(false);
  source.addEventListener("tick", (event) => {
    try {
      applyTick(JSON.parse(event.data));
    } catch (error) {
      console.error("tick", error);
    }
  });
  source.addEventListener("state", (event) => {
    try {
      applyState(JSON.parse(event.data), { notify: true });
    } catch (error) {
      console.error("state", error);
    }
  });
  source.addEventListener("reload", () => {
    S.lastBoardSignature = "";
    loadState({ silent: true });
  });
}

/* -------------------------------------------------------------------------- */
/* 事件绑定                                                                    */
/* -------------------------------------------------------------------------- */

function toggleJuryMenu(open) {
  const show = open ?? !refs.juryMenu.classList.contains("show");
  refs.juryMenu.classList.toggle("show", show);
  refs.juryToggle.setAttribute("aria-expanded", String(show));
}

function bindEvents() {
  // ---- 身份入口 ----
  $$("[data-role]", refs.roleGate).forEach((button) => {
    button.addEventListener("click", () => chooseRole(button.dataset.role));
  });
  refs.roleAdminKeyToggle?.addEventListener("click", () => {
    if (refs.roleAdminKeyBox) refs.roleAdminKeyBox.hidden = false;
    refs.roleAdminKey?.focus();
  });
  refs.roleAdminKeySubmit?.addEventListener("click", submitAdminKey);
  refs.roleAdminKey?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submitAdminKey();
    }
  });
  refs.joinForm?.addEventListener("submit", joinRoom);
  refs.joinBack?.addEventListener("click", () => {
    writeSessionRole("");
    clearPlayerToken();
    showRoleGate();
  });
  refs.joinCode?.addEventListener("blur", () => lookupJoinRoom(refs.joinCode.value));

  // ---- 比赛管理 / 我的队伍 ----
  refs.roomPlatformQoj?.addEventListener("change", () => changeRoomPlatform("qoj"));
  refs.roomPlatformCf?.addEventListener("change", () => changeRoomPlatform("cf"));
  refs.btnCopyRoomCode?.addEventListener("click", () => copyText(S.room?.code, "房间码"));
  refs.btnCopyAdminKey?.addEventListener("click", () =>
    copyText(S.adminKey || S.room?.adminKey, "管理密钥"),
  );
  refs.btnRoomRegenCode?.addEventListener("click", regenerateRoomCode);
  refs.btnRoomRegenKey?.addEventListener("click", regenerateAdminKey);
  refs.btnRoomSyncAll?.addEventListener("click", syncAllParticipants);
  refs.roomTeamList?.addEventListener("click", (event) => {
    const sync = event.target.closest("[data-room-sync]");
    if (sync) {
      syncParticipant(sync.dataset.roomSync);
      return;
    }
    const remove = event.target.closest("[data-room-remove]");
    if (remove) removeParticipant(remove.dataset.roomRemove);
  });
  refs.playerForm?.addEventListener("submit", savePlayerInfo);
  refs.btnPlayerSync?.addEventListener("click", syncMyTeam);
  refs.btnPlayerLeave?.addEventListener("click", leaveRoom);
  refs.manualTarget?.addEventListener("change", () => updateManualTargetHint());

  refs.navToggle.addEventListener("click", () => {
    const show = !refs.menuDefault.classList.contains("show");
    refs.menuDefault.classList.toggle("show", show);
    refs.navToggle.setAttribute("aria-expanded", String(show));
  });

  refs.juryToggle.addEventListener("click", (event) => {
    event.preventDefault();
    toggleJuryMenu();
  });

  document.addEventListener("click", (event) => {
    if (!refs.juryDropdown.contains(event.target)) toggleJuryMenu(false);
  });

  document.addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (!action) return;
    toggleJuryMenu(false);
    switch (action) {
      case "toggle-play":
        togglePlay();
        break;
      case "submit":
        event.preventDefault();
        openSubmitDialog();
        break;
      case "manual":
        openManual();
        break;
      case "submissions":
        renderSubmissions();
        openDialog(refs.subsDialog);
        break;
      case "detect":
        if (!S.ranklist) return toast("请先导入榜单。", "warn");
        fillDetectForm();
        clearDetectResults();
        renderDetectStates();
        openDialog(refs.detectDialog);
        break;
      case "settings":
        if (!S.ranklist) return toast("请先导入榜单。", "warn");
        fillSettingsForm();
        activateSettingsTab("sim");
        openDialog(refs.settingsDialog);
        break;
      case "settings-sim":
        if (!S.ranklist) return toast("请先导入榜单。", "warn");
        fillSettingsForm();
        activateSettingsTab("sim");
        openDialog(refs.settingsDialog);
        break;
      case "import":
        refs.hiddenRanklistFile.click();
        break;
      case "room":
        openRoomDialog();
        break;
      case "player":
        openPlayerDialog();
        break;
      case "export":
        downloadExport();
        break;
      case "theme":
        toggleTheme();
        break;
      default:
        break;
    }
  });

  refs.btnLocate.addEventListener("click", () => {
    if (S.search) {
      S.search = "";
      refs.searchInput.value = "";
      renderScoreboard(true);
    }
    const ownRow = $("tr.scorethisisme", refs.boardBody);
    if (!ownRow) {
      toast("当前筛选下看不到你的队伍。", "warn");
      return;
    }
    ownRow.scrollIntoView({ behavior: "smooth", block: "center" });
    ownRow.animate(
      [{ backgroundColor: "rgba(255,215,0,.55)" }, { backgroundColor: "transparent" }],
      { duration: 1200, easing: "ease-out" },
    );
  });

  refs.btnRefresh.addEventListener("click", async () => {
    await loadState({ silent: true });
    await resyncClock();
    if (!S.sse || S.sse.readyState === EventSource.CLOSED) connectSSE();
    toast("已重新读取本地状态。", "info", "同步");
  });

  refs.btnFinalReveal?.addEventListener("click", () => {
    S.finalRevealed = true;
    refreshBoard(true);
    updateClockUI(true);
    toast("已公示最终榜：封榜后的提交全部计入。", "ok", "终榜");
  });

  refs.searchInput.addEventListener("input", () => {
    S.search = refs.searchInput.value;
    renderScoreboard(true);
  });
  refs.searchInput.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      refs.searchInput.value = "";
      S.search = "";
      renderScoreboard(true);
      refs.searchInput.blur();
    }
  });

  refs.timeline.addEventListener("pointerdown", onTimelineDown);
  refs.timeline.addEventListener("pointermove", onTimelineMove);
  refs.timeline.addEventListener("pointerup", onTimelineUp);
  refs.timeline.addEventListener("pointercancel", onTimelineUp);
  refs.timeline.addEventListener("keydown", (event) => {
    if (!S.ranklist) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      seekBy(event.shiftKey ? -5 * 60_000 : -60_000);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      seekBy(event.shiftKey ? 5 * 60_000 : 60_000);
    } else if (event.key === "Home") {
      event.preventDefault();
      seekBy(-durationMs());
    } else if (event.key === "End") {
      event.preventDefault();
      S.previewMs = durationMs();
      updateClockUI(true);
      refreshBoard();
      commitSeek(durationMs());
    }
  });

  refs.boardBody.addEventListener("click", (event) => {
    const row = event.target.closest("tr[data-team-id]");
    if (!row) return;
    event.preventDefault();
    openTeamDetail(row.dataset.teamId);
  });
  refs.boardHeadRow.addEventListener("click", (event) => {
    const link = event.target.closest("[data-problem]");
    if (!link) return;
    event.preventDefault();
    const problem = S.ranklist?.problems.find((p) => p.alias === link.dataset.problem);
    if (problem) {
      openSubmitDialog(problem.alias);
    }
  });

  $$(".settings-tab", refs.settingsDialog).forEach((button) => {
    button.addEventListener("click", () => activateSettingsTab(button.dataset.tab));
  });
  ["setModeIcpc", "setModeCcpc", "setCcpcRevealMode", "setCcpcFixedCount", "setCcpcPercent"].forEach(
    (id) => {
      const input = document.getElementById(id);
      if (!input) return;
      input.addEventListener("input", updateCcpcPreview);
      input.addEventListener("change", updateCcpcPreview);
      input.addEventListener("change", updateFreezeInfo);
    },
  );
  ["setFreezeOthers", "setFreezeAll", "setFreezeOff"].forEach((id) => {
    const input = document.getElementById(id);
    if (!input) return;
    input.addEventListener("change", updateFreezeInfo);
  });
  ["setMedalsEnabled", "setMedalGold", "setMedalSilver", "setMedalBronze", "setMedalOfficialOnly"].forEach(
    (id) => {
      const input = document.getElementById(id);
      if (!input) return;
      input.addEventListener("input", updateMedalPreview);
      input.addEventListener("change", updateMedalPreview);
    },
  );
  ["setBigscreenSize", "setBigscreenInterval"].forEach((id) => {
    const input = document.getElementById(id);
    if (!input) return;
    input.addEventListener("input", updateBigscreenPreview);
    input.addEventListener("change", updateBigscreenPreview);
  });
  refs.settingsForm.addEventListener("submit", saveSettings);
  refs.detectForm.addEventListener("submit", saveDetectSettings);
  refs.detectCfSync.addEventListener("click", () => detectAndSync("cf"));
  refs.detectQojSync.addEventListener("click", () => detectAndSync("qoj"));
  refs.detectQojStartNow.addEventListener("click", () => {
    refs.detectQojStart.value = toLocalDatetimeValue(Date.now());
  });
  refs.detectQojStartClear.addEventListener("click", () => {
    refs.detectQojStart.value = "";
  });

  $$("[data-close-dialog]").forEach((button) => {
    button.addEventListener("click", () => {
      const dialog = button.closest("dialog");
      if (dialog) dialog.close();
    });
  });

  refs.manualForm.addEventListener("submit", submitManual);
  refs.manualProblems.addEventListener("click", (event) => {
    const button = event.target.closest("[data-manual-problem]");
    if (button) selectManualProblem(button.dataset.manualProblem);
  });
  refs.verdictPicker.addEventListener("click", (event) => {
    const button = event.target.closest("[data-verdict]");
    if (button) setManualVerdict(button.dataset.verdict);
  });
  refs.manualAttempt.addEventListener("input", updateManualPreview);
  refs.manualTime.addEventListener("input", updateManualPreview);
  refs.manualTimeNow.addEventListener("click", () => {
    refs.manualTime.value = formatClock(displayElapsed());
    updateManualPreview();
  });
  refs.btnSubmitFromSubs?.addEventListener("click", () => {
    closeDialog(refs.subsDialog);
    openSubmitDialog();
  });
  refs.btnManualFromSubs.addEventListener("click", () => {
    closeDialog(refs.subsDialog);
    openManual();
  });

  // ---- 在线交题弹窗事件 ----
  refs.submitForm?.addEventListener("submit", handleDirectSubmit);
  refs.submitPlatQoj?.addEventListener("click", () => selectSubmitSource("qoj"));
  refs.submitPlatCf?.addEventListener("click", () => selectSubmitSource("cf"));
  refs.btnSubmitOpenDetect?.addEventListener("click", () => {
    closeDialog(refs.submitDialog);
    fillDetectForm();
    clearDetectResults();
    renderDetectStates();
    openDialog(refs.detectDialog);
  });
  refs.btnSubmitSaveQuick?.addEventListener("click", saveQuickSubmitCreds);
  refs.submitProblems?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-submit-problem]");
    if (btn) selectSubmitProblem(btn.dataset.submitProblem);
  });
  refs.btnRefreshLangs?.addEventListener("click", refreshRemoteLanguages);
  refs.submitCode?.addEventListener("input", updateSubmitCodeStats);
  refs.submitFileInput?.addEventListener("change", async () => {
    const file = refs.submitFileInput.files?.[0];
    refs.submitFileInput.value = "";
    if (file) await loadSubmitFile(file);
  });
  if (refs.submitDialog) {
    refs.submitDialog.addEventListener("dragover", (event) => {
      event.preventDefault();
      refs.submitDropZone?.classList.add("dragover");
    });
    refs.submitDialog.addEventListener("dragleave", (event) => {
      if (!refs.submitDialog.contains(event.relatedTarget)) {
        refs.submitDropZone?.classList.remove("dragover");
      }
    });
    refs.submitDialog.addEventListener("drop", async (event) => {
      event.preventDefault();
      refs.submitDropZone?.classList.remove("dragover");
      const file = event.dataTransfer?.files?.[0];
      if (file) await loadSubmitFile(file);
    });
  }

  refs.detectorList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-sync]");
    if (button) syncSource(button.dataset.sync);
  });
  refs.submissionList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-delete-sub]");
    if (button) deleteSubmission(button.dataset.deleteSub);
  });

  refs.confirmOk.addEventListener("click", () => resolveConfirm(true));
  refs.confirmCancel.addEventListener("click", () => resolveConfirm(false));
  refs.confirmDialog.addEventListener("close", () => {
    if (confirmResolver) resolveConfirm(false);
  });

  refs.btnExport.addEventListener("click", downloadExport);
  refs.btnImportRanklist.addEventListener("click", () => refs.hiddenRanklistFile.click());
  refs.hiddenRanklistFile.addEventListener("change", async () => {
    const file = refs.hiddenRanklistFile.files?.[0];
    refs.hiddenRanklistFile.value = "";
    if (file) await importRanklistFile(file);
  });
  refs.btnLoadSample.addEventListener("click", loadSampleRanklist);
  refs.btnResetSession.addEventListener("click", resetSession);
  refs.btnClearIgnored.addEventListener("click", clearIgnored);

  refs.welcomeImportBtn.addEventListener("click", () => refs.welcomeFile.click());
  refs.welcomeSampleBtn.addEventListener("click", loadSampleRanklist);
  refs.welcomeFile.addEventListener("change", async () => {
    const file = refs.welcomeFile.files?.[0];
    refs.welcomeFile.value = "";
    if (file) await importRanklistFile(file, { skipConfirm: !S.session });
  });

  $$("dialog").forEach((dialog) => {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  });

  document.addEventListener("keydown", (event) => {
    const tag = document.activeElement?.tagName;
    const typing =
      ["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.activeElement?.isContentEditable;
    const interactive = ["BUTTON", "A"].includes(tag) || typing;
    if ($$("dialog").some((d) => d.open)) return;
    if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      refs.searchInput.focus();
      refs.searchInput.select();
      return;
    }
    if (interactive || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.code === "Space") {
      event.preventDefault();
      togglePlay();
    } else if (event.key.toLowerCase() === "u") {
      openSubmitDialog();
    } else if (event.key.toLowerCase() === "m") {
      openManual();
    } else if (event.key.toLowerCase() === "s") {
      if (S.ranklist) {
        fillSettingsForm();
        activateSettingsTab("sim");
        openDialog(refs.settingsDialog);
      }
    } else if (event.key.toLowerCase() === "l") {
      refs.btnLocate.click();
    } else if (event.key.toLowerCase() === "f") {
      refs.searchInput.focus();
    }
  });

  /* ---- 后台标签页稳定性：回到前台立刻对时并整表重绘 ---- */
  const wakeUp = () => {
    if (document.hidden) return;
    resyncClock();
    if (S.lastBoardSecond !== Math.floor(displayElapsed() / 1000)) {
      S.lastBoardSecond = Math.floor(displayElapsed() / 1000);
      refreshBoard(true);
    }
  };
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      wakeUp();
      loadState({ silent: true });
    }
  });
  window.addEventListener("focus", wakeUp);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      loadState({ silent: true });
      connectSSE();
    }
  });
  window.addEventListener("online", () => {
    setConnection(true);
    loadState({ silent: true });
  });
}

function downloadExport() {
  const key = readStored(IDENTITY.adminKey);
  const a = document.createElement("a");
  a.href = key ? `/api/export?adminKey=${encodeURIComponent(key)}` : "/api/export";
  a.download = "vp-session.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/* -------------------------------------------------------------------------- */
/* 渲染主循环                                                                  */
/*                                                                             */
/* 用 requestAnimationFrame 驱动：页面在后台时浏览器会自动暂停 rAF，             */
/* 不会堆积任务；回到前台后 elapsed 由“服务端时钟 + 真实时间”算出，             */
/* 因此不会出现“挂后台就变慢”的情况。                                           */
/* -------------------------------------------------------------------------- */

let rafId = 0;

function frame() {
  rafId = requestAnimationFrame(frame);
  if (document.hidden || !S.ranklist) return;

  const second = Math.floor(displayElapsed() / 1000);
  updateClockUI(false);
  updateLastUpdate();

  if (second !== S.lastBoardSecond && !S.dragActive) {
    S.lastBoardSecond = second;
    refreshBoard();
  }
}

/* -------------------------------------------------------------------------- */
/* 启动                                                                        */
/* -------------------------------------------------------------------------- */

async function init() {
  applyTheme(document.documentElement.dataset.theme || "light", false);
  bindEvents();
  updateClockUI(true);
  // 角色判定与首屏启动由 maybeBootAfterLoad() 在拿到 /api/state 后完成。
  await loadState();

  // 看门狗：SSE 静默过久（例如被系统挂起）时主动对时。
  setInterval(() => {
    if (document.hidden) return;
    if (clock.status !== "running") return;
    if (Date.now() - clock.syncedAt > 15_000) resyncClock();
  }, 5000);
}

init();
