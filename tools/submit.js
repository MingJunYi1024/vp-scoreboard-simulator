#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  inferLanguageFromFilename,
  inferProblemFromFilename,
} from "../lib/submitters/index.js";

const __filename = fileURLToPath(import.meta.url);
const WIN_CURL_IN_WSL = "/mnt/c/Windows/System32/curl.exe";

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
};

function color(code, text) {
  if (!process.stdout.isTTY || process.env.NO_COLOR) return String(text);
  return `${code}${text}${ANSI.reset}`;
}

export function formatContestClock(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * 解析命令行参数。
 * 支持示例：
 *   submit A.cpp
 *   submit -p B sol.cpp
 *   submit -p C -l py -s qoj -y main.py
 */
export function parseSubmitCliArgs(argv = []) {
  const out = {
    file: "",
    problem: "",
    language: "",
    source: "",
    yes: false,
    noWatch: false,
    autoStart: true,
    team: "",
    help: false,
    server: process.env.VP_SERVER || "http://127.0.0.1:5289",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] ?? "");
    if (!arg) continue;
    if (arg === "-h" || arg === "--help") {
      out.help = true;
    } else if (arg === "-y" || arg === "--yes" || arg === "-f" || arg === "--force") {
      out.yes = true;
    } else if (arg === "--no-watch") {
      out.noWatch = true;
    } else if (arg === "--no-auto-start") {
      out.autoStart = false;
    } else if (arg === "-p" || arg === "--problem") {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 需要提供题号（如 -p A）。`);
      out.problem = String(argv[++i]).trim().toUpperCase();
    } else if (arg.startsWith("--problem=")) {
      out.problem = arg.slice("--problem=".length).trim().toUpperCase();
    } else if (/^-p[A-Za-z0-9]+$/.test(arg)) {
      out.problem = arg.slice(2).toUpperCase();
    } else if (arg === "-l" || arg === "--lang" || arg === "--language") {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 需要提供语言（如 -l cpp 或 -l py）。`);
      out.language = String(argv[++i]).trim();
    } else if (arg.startsWith("--lang=") || arg.startsWith("--language=")) {
      out.language = arg.slice(arg.indexOf("=") + 1).trim();
    } else if (arg === "-s" || arg === "--source" || arg === "--platform") {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 需要提供平台（qoj 或 cf）。`);
      const val = String(argv[++i]).trim().toLowerCase();
      out.source = val === "codeforces" ? "cf" : val;
    } else if (arg.startsWith("--source=") || arg.startsWith("--platform=")) {
      const val = arg.slice(arg.indexOf("=") + 1).trim().toLowerCase();
      out.source = val === "codeforces" ? "cf" : val;
    } else if (arg === "-t" || arg === "--team") {
      if (i + 1 >= argv.length) throw new Error("参数 -t 需要提供队伍 ID 或队名。");
      out.team = String(argv[++i]).trim();
    } else if (arg.startsWith("--team=")) {
      out.team = arg.slice("--team=".length).trim();
    } else if (arg === "--server") {
      if (i + 1 >= argv.length) throw new Error("参数 --server 需要提供服务地址。");
      out.server = String(argv[++i]).trim().replace(/\/+$/, "");
    } else if (arg.startsWith("--server=")) {
      out.server = arg.slice("--server=".length).trim().replace(/\/+$/, "");
    } else if (arg.startsWith("-")) {
      throw new Error(`未知选项 "${arg}"，运行 submit --help 查看用法。`);
    } else if (!out.file) {
      out.file = arg;
    } else {
      throw new Error(`多余的参数 "${arg}"（每次只能提交一个源码文件）。`);
    }
  }
  out.server = String(out.server || "http://127.0.0.1:5289").replace(/\/+$/, "");
  if (out.source && out.source !== "qoj" && out.source !== "cf") {
    throw new Error(`不支持的提交平台 "${out.source}"（可选：qoj 或 cf）。`);
  }
  return out;
}

function printHelp() {
  console.log(`
${color(ANSI.bold, "VP 模拟器命令行交题工具 (Windows / WSL2 Ubuntu / Linux)")}

${color(ANSI.cyan, "用法:")}
  submit <源码文件> [选项]

${color(ANSI.cyan, "示例:")}
  submit A.cpp                     自动识别 A 题 + C++20 提交到当前比赛平台
  submit -p B sol.cpp              将 sol.cpp 提交到 B 题
  submit -p C -l py main.py        将 main.py 以 PyPy3 提交到 C 题
  submit -s cf -y D.cpp            免确认直接提交 D.cpp 到 Codeforces
  submit -t A队 -y A.cpp           多队伍比赛：记到「A队」名下提交

${color(ANSI.cyan, "选项:")}
  -p, --problem <ID>      指定题号（如 A, B, M；默认从文件名推断）
  -l, --lang <LANG>       指定语言预设或平台编译器（如 cpp, c++23, py, python3, java, rs）
  -s, --source <qoj|cf>   指定目标平台（默认自动选择已配置平台；多队伍时由管理员锁定）
  -t, --team <ID|队名>    多队伍比赛必填：把这次提交记到哪支队伍
  -y, --yes               跳过交互确认直接提交
      --no-watch          提交后立即退出，不在终端等待评测结果
      --no-auto-start     若 VP 尚未开始计时，不自动启动计时
      --server <URL>      指定本地 VP 服务地址（默认 http://127.0.0.1:5289）
  -h, --help              显示本帮助说明
`.trim());
}

/**
 * 请求本地 VP 服务 API。
 * 若在 WSL2 NAT 模式下使用 Linux node 访问 127.0.0.1 失败，自动回退到 Windows curl.exe 穿透到宿主机。
 */
async function apiRequest(serverBase, method, apiPath, bodyObj = null) {
  const url = `${serverBase}${apiPath}`;
  try {
    const res = await fetch(url, {
      method,
      headers: bodyObj ? { "Content-Type": "application/json" } : {},
      body: bodyObj ? JSON.stringify(bodyObj) : undefined,
    });
    const text = await res.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`服务端返回非 JSON 响应（HTTP ${res.status}）`);
    }
    if (!res.ok) {
      throw new Error(json.error || `请求失败（HTTP ${res.status}）`);
    }
    return json;
  } catch (err) {
    const isConnErr =
      err?.cause?.code === "ECONNREFUSED" ||
      /fetch failed|ECONNREFUSED/i.test(err?.message || "");
    if (isConnErr && process.platform === "linux" && fs.existsSync(WIN_CURL_IN_WSL)) {
      return apiRequestViaWinCurl(url, method, bodyObj);
    }
    if (isConnErr) {
      throw new Error(
        `无法连接到本地 VP 模拟器服务 (${serverBase})。请确认已在 Windows 启动 start.bat 或 node server.js。`,
      );
    }
    throw err;
  }
}

function apiRequestViaWinCurl(url, method, bodyObj) {
  let tmpBodyWin = "";
  let tmpBodyLinux = "";
  try {
    const args = ["-sS", "-X", method, "-w", "\n__HTTP_STATUS__:%{http_code}"];
    if (bodyObj) {
      // 写在 Windows 临时目录或当前磁盘，确保 curl.exe 可直接读取
      const winTemp = execFileSync("cmd.exe", ["/c", "echo %TEMP%"], {
        encoding: "utf8",
      }).trim();
      const linuxTemp = execFileSync("wslpath", ["-u", winTemp], {
        encoding: "utf8",
      }).trim();
      const name = `vp-cli-${process.pid}-${Date.now()}.json`;
      tmpBodyLinux = path.join(linuxTemp, name);
      tmpBodyWin = `${winTemp}\\${name}`;
      fs.writeFileSync(tmpBodyLinux, JSON.stringify(bodyObj), "utf8");
      args.push("-H", "Content-Type: application/json", "--data-binary", `@${tmpBodyWin}`);
    }
    args.push(url);
    const out = execFileSync(WIN_CURL_IN_WSL, args, { encoding: "utf8" });
    const markerIdx = out.lastIndexOf("\n__HTTP_STATUS__:");
    const rawBody = markerIdx >= 0 ? out.slice(0, markerIdx) : out;
    const status = markerIdx >= 0 ? Number(out.slice(markerIdx + 17).trim()) : 200;
    const json = rawBody ? JSON.parse(rawBody) : {};
    if (status >= 400) {
      throw new Error(json.error || `请求失败（HTTP ${status}）`);
    }
    return json;
  } catch (curlErr) {
    if (/Failed to connect|7\)/i.test(curlErr?.message || "")) {
      throw new Error(
        `无法连接到本地 VP 模拟器服务 (${url})。请确认已在 Windows 启动 start.bat 或 node server.js。`,
      );
    }
    throw curlErr;
  } finally {
    if (tmpBodyLinux) {
      try {
        fs.unlinkSync(tmpBodyLinux);
      } catch {
        // ignore
      }
    }
  }
}

function askConfirm(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(promptText, (answer) => {
      rl.close();
      const trimmed = String(answer || "").trim().toLowerCase();
      resolve(trimmed === "" || trimmed === "y" || trimmed === "yes");
    });
  });
}

function formatVerdictBanner(sub) {
  const v = String(sub.verdict || "").toUpperCase();
  if (v === "AC") {
    return color(ANSI.green + ANSI.bold, `✓ Accepted (AC)`);
  }
  if (v === "CE") {
    return color(ANSI.yellow + ANSI.bold, `! Compile Error (CE) — 不计罚时`);
  }
  return color(ANSI.red + ANSI.bold, `✗ ${v}${sub.rawVerdict && sub.rawVerdict !== v ? ` (${sub.rawVerdict})` : ""}`);
}

async function watchSubmission(serverBase, submissionId) {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let tick = 0;
  const started = Date.now();
  const timeoutMs = 120_000;

  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 1500));
    let data;
    try {
      data = await apiRequest(
        serverBase,
        "GET",
        `/api/submissions/${encodeURIComponent(submissionId)}`,
      );
    } catch {
      continue;
    }
    const sub = data.submission;
    if (!sub) break;
    if (!sub.pending) {
      if (process.stdout.isTTY) {
        process.stdout.write("\r\x1b[K");
      }
      console.log(
        `${formatVerdictBanner(sub)}  ${color(
          ANSI.dim,
          `[${sub.problem} · ${formatContestClock(sub.contestTimeMs)}${sub.url ? ` · ${sub.url}` : ""}]`,
        )}`,
      );
      return;
    }
    const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);
    const frame = frames[tick % frames.length];
    tick += 1;
    if (process.stdout.isTTY) {
      process.stdout.write(
        `\r\x1b[K${color(ANSI.cyan, frame)} 等待评测结果... [${sub.verdict}] (${elapsedSec}s)`,
      );
    }
  }
  if (process.stdout.isTTY) {
    process.stdout.write("\r\x1b[K");
  }
  console.log(
    color(
      ANSI.yellow,
      "提示：评测耗时较长，VP 模拟器后台会继续自动轮询并在网页榜单更新最终结果。",
    ),
  );
}

async function resolveTeam(serverBase, wanted) {
  const state = await apiRequest(serverBase, "GET", "/api/state");
  const teams = Array.isArray(state.participants) ? state.participants : [];
  if (!teams.length) return null;
  const key = String(wanted || "").trim().toLowerCase();
  const byId = teams.find((t) => String(t.id).toLowerCase() === String(wanted || "").toLowerCase());
  const byName = teams.filter((t) => String(t.name || "").toLowerCase() === key);
  if (byId) return byId;
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    throw new Error(`有多支队伍都叫「${wanted}」，请改用队伍 ID：${byName.map((t) => t.id).join(", ")}`);
  }
  throw new Error(
    `找不到队伍「${wanted}」。当前队伍：\n${teams
      .map((t) => `  ${t.id}  ${t.name}`)
      .join("\n")}\n用 -t <队伍ID 或 队名> 指定。`,
  );
}

async function main() {
  const args = parseSubmitCliArgs(process.argv.slice(2));
  if (args.help || !args.file) {
    printHelp();
    process.exit(args.help ? 0 : 1);
  }

  const filePath = path.resolve(args.file);
  if (!fs.existsSync(filePath)) {
    throw new Error(`找不到源码文件：${args.file}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new Error(`路径不是普通文件：${args.file}`);
  }
  if (stat.size === 0) {
    throw new Error(`源码文件为空：${args.file}`);
  }
  if (stat.size > 512 * 1024) {
    throw new Error(`源码文件超过 512 KB 限制：${args.file}`);
  }
  const code = fs.readFileSync(filePath, "utf8");
  const fileName = path.basename(filePath);

  const info = await apiRequest(args.server, "GET", "/api/submit/info");
  if (!info.hasSession) {
    throw new Error(`当前尚未导入比赛榜单，请先在浏览器打开 ${args.server} 导入 .srk.json 榜单。`);
  }

  const problem = args.problem || inferProblemFromFilename(fileName, info.problems);
  if (!problem) {
    throw new Error(
      `无法从文件名 "${fileName}" 推断题号，请使用 -p 指定（例如：submit -p A ${fileName}）。`,
    );
  }
  const probObj = info.problems.find((p) => p.alias === problem);
  if (!probObj) {
    throw new Error(
      `当前比赛没有题号 "${problem}"（可选：${info.problems.map((p) => p.alias).join(", ")}）。`,
    );
  }

  const language = args.language || inferLanguageFromFilename(fileName) || "cpp";
  let source = args.source || info.readiness?.recommendedSource || "qoj";
  let team = null;
  if (info.multiTeam) {
    if (!args.team) {
      const teams = (await apiRequest(args.server, "GET", "/api/state")).participants || [];
      throw new Error(
        `本场是多队伍比赛，请用 -t 指定记到哪支队伍：\n${teams
          .map((t) => `  ${t.id}  ${t.name}`)
          .join("\n")}\n用法：submit -t <队伍ID 或 队名> ${fileName}`,
      );
    }
    team = await resolveTeam(args.server, args.team);
    source = info.platform || "qoj";
    if (args.source && args.source !== source) {
      console.log(
        color(ANSI.yellow, `提示：本场提交平台已被管理员锁定为 ${source.toUpperCase()}，忽略 -s ${args.source}。`),
      );
    }
  }
  const platInfo = info.readiness?.[source];
  if (!info.multiTeam && platInfo && !platInfo.ready) {
    throw new Error(
      `${source.toUpperCase()} 平台尚未配置完成：${platInfo.reason}。\n请在浏览器打开 ${args.server} →「在线交题」或「提交检测」配置比赛链接与登录 Cookie。`,
    );
  }

  const modeLabel = info.scoreboardMode === "ccpc" ? "CCPC 新榜模式" : "ICPC 经典模式";
  const teamAccount = source === "cf" ? team?.cf?.handles : team?.qoj?.username;
  const teamLabel = team ? ` · 队伍 ${team.name}${teamAccount ? ` / ${teamAccount}` : ""}` : "";
  const platTitle =
    source === "cf"
      ? `Codeforces (${platInfo?.contestUrl || "已配置"}${platInfo?.handles ? ` · ${platInfo.handles}` : ""})${teamLabel}`
      : `QOJ (${platInfo?.contestId ? `contest ${platInfo.contestId}` : platInfo?.contestUrl || "题目链接"}${
          platInfo?.username ? ` · ${platInfo.username}` : ""
        })${teamLabel}`;
  const clockHint =
    info.phase === "ready"
      ? args.autoStart
        ? "00:00:00 (尚未开始 → 提交时自动开赛)"
        : "00:00:00 (尚未开始)"
      : `${formatContestClock(info.elapsedMs)} (${info.phase})`;

  console.log(color(ANSI.dim, "────────────────────────────────────────────────────"));
  console.log(`  比赛 : ${color(ANSI.bold, info.contestTitle)} ${color(ANSI.cyan, `[${modeLabel}]`)}`);
  console.log(`  平台 : ${platTitle}`);
  console.log(`  题目 : ${color(ANSI.bold + ANSI.yellow, probObj.alias)}${probObj.title ? ` — ${probObj.title}` : ""}`);
  console.log(`  文件 : ${fileName} (${stat.size} bytes · 语言 ${color(ANSI.cyan, language)})`);
  console.log(`  时刻 : ${clockHint}`);
  console.log(color(ANSI.dim, "────────────────────────────────────────────────────"));

  if (!args.yes) {
    if (!process.stdin.isTTY) {
      throw new Error("当前为非交互式终端，请加上 -y 参数确认提交。");
    }
    const ok = await askConfirm("确认提交代码？[Y/n] ");
    if (!ok) {
      console.log("已取消提交。");
      process.exit(0);
    }
  }

  process.stdout.write(color(ANSI.cyan, `正在向 ${source.toUpperCase()} 提交 ${probObj.alias} ... `));
  const res = await apiRequest(args.server, "POST", "/api/submit", {
    source,
    problem: probObj.alias,
    language,
    code,
    fileName,
    autoStart: args.autoStart,
    ...(team ? { participantId: team.id } : {}),
  });

  const sub = res.submission;
  const remote = res.remote;
  console.log(
    color(
      ANSI.green + ANSI.bold,
      `已入队 #${remote.submissionId}`,
    ) +
      color(
        ANSI.dim,
        ` (${remote.languageLabel || remote.language} · 比赛时间 ${formatContestClock(
          sub.contestTimeMs,
        )})`,
      ),
  );
  if (remote.submissionUrl) {
    console.log(color(ANSI.dim, `  链接 : ${remote.submissionUrl}`));
  }
  if (res.autoStarted) {
    console.log(color(ANSI.yellow, "  提示 : VP 计时已随本次提交自动开始。"));
  }

  if (!args.noWatch) {
    await watchSubmission(args.server, sub.id);
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  main().catch((err) => {
    console.error(color(ANSI.red, `\n提交失败：${err?.message || err}`));
    process.exit(1);
  });
}
