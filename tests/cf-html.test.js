import test from "node:test";
import assert from "node:assert/strict";

import {
  normalizeCfStatusUrl,
  parseCfDate,
  parseCodeforcesStatusHtml,
  parseWhenToSeconds,
} from "../lib/detectors/cf-html.js";
import { extractCurlInfo, isCloudflareChallengePage } from "../lib/detectors/http.js";

const problems = [
  { alias: "A", title: "A" },
  { alias: "B", title: "B" },
  { alias: "C", title: "C" },
];

function row({ id, when, user = "alice", problem = "A. Azalea", verdict = "OK", sup = "00:10" }) {
  return `<tr data-submission-id="${id}">
    <td class="status-cell">100</td>
    <td>${when}</td>
    <td><a href="/profile/${user}">${user}</a><sup>${sup}</sup></td>
    <td>${problem}</td>
    <td>GNU C++20</td>
    <td submissionverdict="${verdict}">${verdict === "OK" ? "Accepted" : verdict}</td>
    <td>15 ms</td><td>1 MB</td>
  </tr>`;
}

const html = `<html><body>
<div>Server time: Sep/18/2026 16:25:06 (g2).</div>
<table class="status-frame-datatable">
${row({ id: 100, when: "Sep/18/2026 16:20", verdict: "OK" })}
${row({ id: 101, when: "Sep/18/2026 16:21", problem: "B. Beautiful", verdict: "WRONG_ANSWER" })}
${row({ id: 102, when: "Sep/18/2026 16:22", user: "bob", problem: "C. Catch", verdict: "OK" })}
${row({ id: 103, when: "Sep/18/2026 16:10", problem: "A. Azalea", verdict: "OK" })}
</table></body></html>`;

test("CF 日期/相对时间解析", () => {
  assert.equal(parseWhenToSeconds("01:23:45"), 5025);
  assert.equal(parseWhenToSeconds("01:23"), 4980);
  assert.ok(parseCfDate("Sep/18/2026 16:25:06") > 0);
  assert.equal(
    parseCfDate("Sep/18/2026 16:25:06") - parseCfDate("Sep/18/2026 16:20:00"),
    306_000,
  );
});

test("CF 私有 Group URL 归一化为 /status", () => {
  assert.equal(
    normalizeCfStatusUrl("https://codeforces.com/group/db/contest/717442/my"),
    "https://codeforces.com/group/db/contest/717442/status",
  );
  assert.equal(
    normalizeCfStatusUrl("codeforces.com/group/db/contest/717442/"),
    "https://codeforces.com/group/db/contest/717442/status",
  );
  assert.equal(
    normalizeCfStatusUrl("", { groupCode: "db", contestId: "717442" }),
    "https://codeforces.com/group/db/contest/717442/status",
  );
  assert.equal(
    normalizeCfStatusUrl("https://codeforces.com/gym/105000/problem/A"),
    "https://codeforces.com/gym/105000/status",
  );
  assert.equal(
    normalizeCfStatusUrl("https://codeforces.com/contest/1900/standings"),
    "https://codeforces.com/contest/1900/status",
  );
});

test("CF status 页面解析：handle 过滤、题目映射和 VP 内时间", () => {
  const parsed = parseCodeforcesStatusHtml(
    html,
    { handles: "alice", problemMap: "", statusUrl: "https://codeforces.com/group/db/contest/717442/status" },
    { durationMs: 5 * 3600 * 1000, problems },
    Date.now(),
  );
  assert.equal(parsed.diagnostics.rows, 4);
  assert.equal(parsed.submissions.length, 2);
  const accepted = parsed.submissions.find((s) => s.externalId === "100");
  assert.equal(accepted.problem, "A");
  assert.equal(accepted.verdict, "AC");
  // VP 开始 = 16:25:06 - 10 分钟 = 16:15:06；提交 16:20 => 294 秒。
  assert.equal(accepted.contestTimeMs, 294_000);
  assert.equal(accepted.handle, "alice");
  const wrong = parsed.submissions.find((s) => s.externalId === "101");
  assert.equal(wrong.verdict, "WA");
  assert.equal(wrong.problem, "B");
  assert.ok(!parsed.submissions.some((s) => s.externalId === "102"), "其他 handle 应被过滤");
  assert.ok(!parsed.submissions.some((s) => s.externalId === "103"), "VP 开始前提交应被丢弃");
});

test("CF status 页面缺少 sup 时用 Server time 与当前 VP 时间兜底", () => {
  const page = `<html><body>
    <div>Server time: Sep/18/2026 16:25:06 (g2).</div>
    <table class="rtable">
      ${row({ id: 200, when: "Sep/18/2026 16:20", sup: "" })}
    </table>
  </body></html>`;
  const parsed = parseCodeforcesStatusHtml(
    page,
    { handles: "alice", statusUrl: "" },
    {
      durationMs: 5 * 3600 * 1000,
      problems,
      currentElapsedMs: 10 * 60 * 1000,
    },
    Date.now(),
  );
  const submission = parsed.submissions.find((s) => s.externalId === "200");
  assert.ok(submission);
  // 当前 VP 10 分钟，提交发生在 5 分 6 秒前 => 294 秒。
  assert.equal(submission.contestTimeMs, 294_000);
});

test("CF cURL 信息提取（兼容 cURL bash -b / $'...'、cURL cmd ^\"、PowerShell、fetch 及 Service Worker 无 Cookie 识别）", () => {
  const raw = `curl 'https://codeforces.com/group/db/contest/717442/status' \\
    -H 'cookie: JSESSIONID=abc; 39ce7=def;' \\
    -H 'user-agent: Mozilla/5.0 Test'`;
  const info = extractCurlInfo(raw);
  assert.equal(info.url, "https://codeforces.com/group/db/contest/717442/status");
  assert.match(info.cookie, /JSESSIONID=abc/);
  assert.match(info.cookie, /39ce7=def/);
  assert.equal(info.userAgent, "Mozilla/5.0 Test");
  assert.equal(info.isCommandSnippet, true);

  // 新版 Edge/Chrome 复制为 cURL (bash)：使用 --url 与 -b 'k1=v1; k2=v2; k3=v3'
  const bashModern = `curl --url 'https://codeforces.com/gym/728536' \\
    -H 'User-Agent: Mozilla/5.0 Chrome/156.0.0.0 Edg/156.0.0.0' \\
    -b 'JSESSIONID=sess_1; 39ce7=tok_2; cf_clearance=clr_3; X-User=usr_4'`;
  const infoBash = extractCurlInfo(bashModern);
  assert.equal(infoBash.url, "https://codeforces.com/gym/728536");
  assert.equal(
    infoBash.cookie,
    "JSESSIONID=sess_1; 39ce7=tok_2; cf_clearance=clr_3; X-User=usr_4",
  );
  assert.equal(infoBash.userAgent, "Mozilla/5.0 Chrome/156.0.0.0 Edg/156.0.0.0");

  // Windows 复制为 cURL (cmd)：使用 ^"...^" 与 ^ 转义
  const cmdCurl = `curl ^"https://codeforces.com/gym/728536^" ^\r\n  -H ^"user-agent: Mozilla/5.0 WinCmd^" ^\r\n  -b ^"JSESSIONID=cmd_1; 39ce7=cmd_2; X-User=ab^=^=^"`;
  const infoCmd = extractCurlInfo(cmdCurl);
  assert.equal(infoCmd.url, "https://codeforces.com/gym/728536");
  assert.equal(infoCmd.cookie, "JSESSIONID=cmd_1; 39ce7=cmd_2; X-User=ab==");
  assert.equal(infoCmd.userAgent, "Mozilla/5.0 WinCmd");

  // Service Worker 拦截请求（无任何 Cookie）
  const swCurl = `curl --url 'https://codeforces.com/gym/728536' \\\n  -H 'User-Agent: Mozilla/5.0 Edg/156.0.0.0' \\\n  -H 'sec-ch-ua-platform: "Windows"'`;
  const infoSw = extractCurlInfo(swCurl);
  assert.equal(infoSw.isCommandSnippet, true);
  assert.equal(infoSw.url, "https://codeforces.com/gym/728536");
  assert.equal(infoSw.cookie, "");
});

test("正常 CF 页面里的 challenge-platform 脚本不会被误判为 Cloudflare 拦截", () => {
  const normal = `<html><head><title>Status - Contest</title></head><body>
    <script src="/cdn-cgi/challenge-platform/h/b/scripts/jsd/main.js"></script>
    <table class="status-frame-datatable"><tr data-submission-id="1"></tr></table>
  </body></html>`;
  assert.equal(isCloudflareChallengePage(normal), false);
  assert.equal(
    isCloudflareChallengePage(
      `<html><head><title>Just a moment...</title></head><body></body></html>`,
    ),
    true,
  );
  assert.equal(
    isCloudflareChallengePage(
      `<html><head><title>QOJ</title></head><body><script src="/cdn-cgi/challenge-platform/x.js"></script><table><tr><td>ok</td></tr></table></body></html>`,
    ),
    false,
  );
  assert.equal(
    isCloudflareChallengePage(
      `<html><head><title>Login - QOJ.ac</title></head><body><script src="/cdn-cgi/challenge-platform/x.js"></script><form id="login-form"></form></body></html>`,
    ),
    false,
  );
  assert.equal(
    isCloudflareChallengePage(
      `<html><head><title>QOJ</title></head><body><script>window._cf_chl_opt={}</script></body></html>`,
    ),
    true,
  );
});

test("CF 作者旁 <sup> 为 # 时用榜单开始时间换算，而不是丢弃提交", () => {
  const page = `<html><body>
    <div>Server time: Oct/18/2026 07:00:00 (g2).</div>
    <table class="rtable">
      ${row({ id: 300, when: "Oct/18/2026 05:10", sup: "#" })}
    </table>
  </body></html>`;
  const parsed = parseCodeforcesStatusHtml(
    page,
    { handles: "alice", statusUrl: "" },
    {
      durationMs: 5 * 3600 * 1000,
      problems,
      contestStartAtMs: Date.parse("2026-10-18T01:00:00Z"),
    },
    Date.parse("2026-10-18T04:00:00Z"),
  );
  const submission = parsed.submissions.find((s) => s.externalId === "300");
  assert.ok(submission, "提交不应被丢弃");
  // 页面时间 05:10（UTC+3）=> 02:10 UTC；比赛 01:00 UTC 开始 => 70 分钟。
  assert.equal(submission.contestTimeMs, 70 * 60 * 1000);
});

test("CF 完全无法确定时间时按 0 计入并给出提示", () => {
  const page = `<html><body>
    <div>Server time: Oct/18/2026 07:00:00 (g2).</div>
    <table class="rtable">
      ${row({ id: 301, when: "Oct/17/2026 18:09", sup: "#" })}
    </table>
  </body></html>`;
  const parsed = parseCodeforcesStatusHtml(
    page,
    { handles: "alice", statusUrl: "" },
    { durationMs: 5 * 3600 * 1000, problems },
    Date.parse("2026-10-18T04:00:00Z"),
  );
  const submission = parsed.submissions.find((s) => s.externalId === "301");
  assert.ok(submission, "提交不应被丢弃");
  assert.equal(submission.contestTimeMs, 0);
  assert.ok(parsed.warnings.some((warning) => warning.code === "missing_time"));
});
