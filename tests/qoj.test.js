import test from "node:test";
import assert from "node:assert/strict";

import {
  buildQojUrl,
  detectVerdict,
  extractNavPillsHtml,
  extractRowHandles,
  extractViewerIdentity,
  extractViewerUsername,
  fetchQoj,
  normalizeQojContestUrl,
  parseQojHtml,
  parseQojServerTime,
  parseQojTime,
  parseTimestampValue,
  sanitizeQojCookie,
} from "../lib/detectors/qoj.js";
import { extractCurlInfo } from "../lib/detectors/http.js";
import {
  parseWinInetRegistryOutput,
  selectProxyForUrl,
} from "../lib/win-proxy.js";

const problems = [
  { alias: "A", title: "Azalea Garden", qojId: "14681", link: "https://qoj.ac/problem/14681" },
  { alias: "B", title: "Beautiful Dangos", qojId: "14682", link: "https://qoj.ac/problem/14682" },
  { alias: "C", title: "Catch the Monster", qojId: "14683", link: "https://qoj.ac/problem/14683" },
];
const startAtMs = Date.parse("2026-10-18T09:00:00+08:00");
const durationMs = 5 * 3600 * 1000;

function row({ id, user = "foo", problem = "14681", verdict = "Accepted", time = "2026-10-18 09:10:00", title = "Azalea Garden" }) {
  return `<tr>
    <td><a href="/submission/${id}">#${id}</a></td>
    <td><a href="/user/profile/${user}">${user}</a></td>
    <td><a href="/problem/${problem}" title="${title}">#${problem}. ${title}</a></td>
    <td><span class="uoj-status">${verdict}</span></td>
    <td><span class="uoj-time" title="${time}">${time}</span></td>
  </tr>`;
}

function html(rows) {
  return `<html><body><table><thead><tr><th>#</th><th>User</th><th>Problem</th><th>Result</th><th>Time</th></tr></thead><tbody>${rows.join(
    "",
  )}</tbody></table></body></html>`;
}

const config = {
  username: "foo",
  userId: "",
  startAtMs,
  cookie: "a=b",
  submissionsUrl: "",
};

const context = { startAtMs, durationMs, problems };

test("QOJ 结果文本识别（含 UOJ 短代码）", () => {
  assert.equal(detectVerdict("Accepted"), "AC");
  assert.equal(detectVerdict("通过"), "AC");
  assert.equal(detectVerdict("AC"), "AC");
  assert.equal(detectVerdict("✓"), "AC");
  assert.equal(detectVerdict("Wrong Answer"), "WA");
  assert.equal(detectVerdict("WA"), "WA");
  assert.equal(detectVerdict("答案错误"), "WA");
  assert.equal(detectVerdict("Time Limit Exceeded"), "TLE");
  assert.equal(detectVerdict("TL"), "TLE");
  assert.equal(detectVerdict("ML"), "MLE");
  assert.equal(detectVerdict("RE"), "RTE");
  assert.equal(detectVerdict("编译错误"), "CE");
  assert.equal(detectVerdict("CE"), "CE");
  assert.equal(detectVerdict("Judging"), "PENDING");
  assert.equal(detectVerdict("No Status Here"), null);
});

test("QOJ 时间按 UTC+8 解析", () => {
  assert.equal(
    parseTimestampValue("2026-10-18 09:10:00"),
    Date.parse("2026-10-18T09:10:00+08:00"),
  );
  assert.equal(
    parseTimestampValue("2026-10-18T09:10:00+08:00"),
    Date.parse("2026-10-18T09:10:00+08:00"),
  );
  const t = parseQojTime(
    '<span title="2026-10-18 09:10:00"></span>',
    "whatever",
  );
  assert.equal(t, Date.parse("2026-10-18T09:10:00+08:00"));
});

test("QOJ 页面解析：题号映射、用户名过滤、开始时间过滤", () => {
  const page = html([
    row({ id: 1001, problem: "14681", verdict: "Accepted", time: "2026-10-18 09:10:00" }),
    row({ id: 1002, problem: "14682", verdict: "Wrong Answer", time: "2026-10-18 09:20:00" }),
    row({ id: 1003, problem: "14683", verdict: "通过", time: "2026-10-18 09:30:00" }),
    row({ id: 999, problem: "14681", verdict: "Accepted", time: "2026-10-18 08:50:00" }),
    row({ id: 1004, user: "other", problem: "14682", verdict: "Accepted", time: "2026-10-18 09:40:00" }),
  ]);
  const parsed = parseQojHtml(page, config, context, Date.parse("2026-10-18T10:00:00+08:00"));
  assert.equal(parsed.diagnostics.rows, 5);
  assert.equal(parsed.submissions.length, 3);
  const accepted = parsed.submissions.find((s) => s.externalId === "1001");
  assert.equal(accepted.problem, "A");
  assert.equal(accepted.verdict, "AC");
  assert.equal(accepted.contestTimeMs, 10 * 60 * 1000);
  assert.equal(accepted.accepted, true);
  const wrong = parsed.submissions.find((s) => s.externalId === "1002");
  assert.equal(wrong.problem, "B");
  assert.equal(wrong.verdict, "WA");
  const chinese = parsed.submissions.find((s) => s.externalId === "1003");
  assert.equal(chinese.problem, "C");
  assert.equal(chinese.verdict, "AC");
});

test("QOJ 比赛提交表：短结果码、无链接提交号、C 题别名", () => {
  const page = `<html><body><table class="table">
    <tr><th>#</th><th>Problem</th><th>Submitter</th><th>Result</th><th>Time</th></tr>
    <tr>
      <td>12345</td>
      <td>C. 魔法审判</td>
      <td><a href="/user/profile/foo">foo</a></td>
      <td>AC</td>
      <td>2026-10-18 09:10:00</td>
    </tr>
    <tr>
      <td>12346</td>
      <td>A. Azalea Garden</td>
      <td><a href="/user/profile/foo">foo</a></td>
      <td>WA</td>
      <td>2026-10-18 09:20:00</td>
    </tr>
  </table></body></html>`;
  const parsed = parseQojHtml(page, config, context, Date.parse("2026-10-18T10:00:00+08:00"));
  assert.equal(parsed.submissions.length, 2);
  const accepted = parsed.submissions.find((s) => s.externalId === "12345");
  assert.equal(accepted.problem, "C");
  assert.equal(accepted.verdict, "AC");
  assert.equal(accepted.contestTimeMs, 10 * 60 * 1000);
  const wrong = parsed.submissions.find((s) => s.externalId === "12346");
  assert.equal(wrong.problem, "A");
  assert.equal(wrong.verdict, "WA");
});

test("QOJ 页面解析：没有绝对时间时跳过", () => {
  const page = html([
    `<tr>
      <td><a href="/submission/2001">#2001</a></td>
      <td><a href="/user/profile/foo">foo</a></td>
      <td><a href="/problem/14681">#14681</a></td>
      <td><span>Accepted</span></td>
      <td><span>2 hours ago</span></td>
    </tr>`,
  ]);
  const parsed = parseQojHtml(page, config, context, Date.parse("2026-10-18T10:00:00+08:00"));
  assert.equal(parsed.submissions.length, 0);
  assert.ok(parsed.warnings.some((warning) => warning.code === "missing_time"));
});

test("QOJ URL 会强制英文并保留筛选条件", () => {
  const custom = buildQojUrl({
    ...config,
    submissionsUrl: "https://qoj.ac/submissions?user_id=123&contest_id=456",
  });
  assert.match(custom, /user_id=123/);
  assert.match(custom, /contest_id=456/);
  assert.match(custom, /locale=en/);
  const withId = buildQojUrl({ ...config, userId: "123", username: "" });
  assert.match(withId, /user_id=123/);
  assert.throws(
    () => buildQojUrl({ ...config, submissionsUrl: "https://example.com/submissions" }),
    /qoj\.ac/,
  );
});

test("QOJ 比赛提交页 URL 与 submitter 筛选", () => {
  assert.equal(
    normalizeQojContestUrl("https://qoj.ac/contest/2562?locale=en"),
    "https://qoj.ac/contest/2562/submissions",
  );
  assert.equal(normalizeQojContestUrl("2562"), "https://qoj.ac/contest/2562/submissions");
  const url = buildQojUrl({
    contestUrl: "https://qoj.ac/contest/2562",
    username: "Alice",
    submissionsUrl: "",
  });
  assert.match(url, /\/contest\/2562\/submissions/);
  assert.match(url, /submitter=Alice/);
  assert.match(url, /locale=en/);
});

test("QOJ Cookie 清洗：完整 Cookie、单 token 与 cURL", () => {
  assert.equal(
    sanitizeQojCookie("__Host-UOJSESSID=abc123; cf_clearance=xyz;"),
    "__Host-UOJSESSID=abc123; cf_clearance=xyz",
  );
  assert.equal(
    sanitizeQojCookie("abcdefghijklmnopqrstuvwx"),
    "__Host-UOJSESSID=abcdefghijklmnopqrstuvwx",
  );
  assert.match(
    sanitizeQojCookie("curl 'https://qoj.ac/' -H 'cookie: __Host-UOJSESSID=abc; cf_clearance=z'"),
    /__Host-UOJSESSID=abc/,
  );
});

test("QOJ 用户名留空时从导航栏识别登录账号", () => {
  const page = `<html><body>
    <div class="navbar">
      <a href="/">QOJ</a>
      <a href="/user/profile/alice">alice</a>
      <a href="/logout">Logout</a>
    </div>
    <table class="table">
      <tr>
        <td><a href="/submission/1">#1</a></td>
        <td><a href="/user/profile/bob">bob</a></td>
        <td><a href="/problem/14681">#14681</a></td>
        <td>Accepted</td>
        <td>2026-10-18 09:10:00</td>
      </tr>
    </table>
  </body></html>`;
  assert.equal(extractViewerUsername(page), "alice");
  assert.equal(
    extractViewerUsername(`<html><body><a href="/user/profile/foo">foo</a></body></html>`),
    "foo",
  );
  assert.equal(extractViewerUsername("<html><body><table></table></body></html>"), "");

  // 真实 QOJ 题目页（PDF 题面无 <table>，正文含出题人 rddccd，页脚含 Qingyu）不应把 Qingyu/rddccd 误判为登录账号
  const realProblemPageLoggedIn = `
    <html><body>
      <div>
        <ul class="nav nav-pills float-right" role="tablist">
          <li class="nav-item dropdown">
            <a class="nav-link dropdown-toggle" href="#"><span class="uoj-username">Theseus</span></a>
            <ul class="dropdown-menu"><li><a href="//qoj.ac/user/profile/Theseus">Profile</a></li></ul>
          </li>
          <li class="nav-item"><a class="nav-link" href="//qoj.ac/logout?_token=123">Logout</a></li>
        </ul>
      </div>
      <div class="uoj-content">
        <div class="alert alert-info"><b>This problem is prepared by <span class="uoj-username">rddccd</span>.</b></div>
        <iframe src="/download.php?type=statement&id=7678&contest_id=1404"></iframe>
      </div>
      <div class="uoj-footer">
        <p>Made with ❤️ by <a class="uoj-username" href="/user/profile/Qingyu">Qingyu✨</a></p>
      </div>
    </body></html>
  `;
  assert.equal(extractViewerUsername(realProblemPageLoggedIn), "Theseus");

  const realProblemPageLoggedOut = `
    <html><body>
      <div>
        <ul class="nav nav-pills float-right" role="tablist">
          <li class="nav-item"><a class="nav-link" href="//qoj.ac/login">Login</a></li>
          <li class="nav-item"><a class="nav-link" href="//qoj.ac/register">Register</a></li>
        </ul>
      </div>
      <div class="uoj-content">
        <div class="alert alert-info"><b>This problem is prepared by <span class="uoj-username">rddccd</span>.</b></div>
      </div>
      <div class="uoj-footer">
        <p>Made with ❤️ by <a class="uoj-username" href="/user/profile/Qingyu">Qingyu✨</a></p>
      </div>
    </body></html>
  `;
  assert.equal(extractViewerUsername(realProblemPageLoggedOut), "");
});

test("QOJ 4.5+ data-nickname 昵称匹配与页脚 Server Time 精准提取", () => {
  const pageWithNickname = `
    <html><body>
      <ul class="nav nav-pills float-right">
        <li class="nav-item dropdown">
          <a class="nav-link dropdown-toggle" href="#"><span class="uoj-username" data-nickname="示例队伍_一队">team_alpha_01</span></a>
          <ul class="dropdown-menu"><li><a href="//qoj.ac/user/profile/team_alpha_01">Profile</a></li></ul>
        </li>
        <li class="nav-item"><a class="nav-link" href="//qoj.ac/logout?_token=1">Logout</a></li>
      </ul>
      <div class="uoj-content">
        <time class="uoj-time" datetime="2026-10-18T19:00:00+08:00" title="Server Time: 2026-10-18 19:00:00 (UTC+8)">2026-10-18 19:00:00</time>
        <table><tbody>
          <tr>
            <td><a href="/submission/5001">#5001</a></td>
            <td><a href="/problem/14681">#14681. Azalea Garden</a></td>
            <td><span class="uoj-username" data-rating="1600" data-nickname="示例队伍_一队">team_alpha_01</span></td>
            <td><a href="/submission/5001" class="uoj-score">AC ✓</a></td>
            <td><small><time class="uoj-time" datetime="2026-10-18T09:15:00+08:00" title="Server Time: 2026-10-18 09:15:00 (UTC+8)">2026-10-18 09:15:00</time></small></td>
          </tr>
          <tr>
            <td><a href="/submission/5002">#5002</a></td>
            <td><a href="/problem/14682">#14682. Beautiful Dangos</a></td>
            <td><span class="uoj-username" data-nickname="其他队伍">other_team</span></td>
            <td><a href="/submission/5002" class="uoj-score">AC ✓</a></td>
            <td><small><time class="uoj-time" datetime="2026-10-18T09:16:00+08:00">2026-10-18 09:16:00</time></small></td>
          </tr>
        </tbody></table>
      </div>
      <div class="uoj-footer">
        <p>Server Time: 2026-10-18 09:20:05 (UTC+8)</p>
      </div>
    </body></html>
  `;

  const identity = extractViewerIdentity(pageWithNickname);
  assert.equal(identity.username, "team_alpha_01");
  assert.equal(identity.nickname, "示例队伍_一队");
  assert.deepEqual(identity.handles, ["team_alpha_01", "示例队伍_一队"]);
  assert.deepEqual(
    extractRowHandles('<span class="uoj-username" data-nickname="Team Alpha">acct_1</span>'),
    ["acct_1", "Team Alpha"],
  );

  // 页脚时间必须忽略正文中未来的比赛结束时间 19:00:00，严格提取页脚 09:20:05
  assert.equal(
    parseQojServerTime(pageWithNickname),
    Date.parse("2026-10-18T09:20:05+08:00"),
  );

  // 用户在配置里填写昵称（含中文）同样能精确匹配本队提交并过滤外队
  const parsedByNick = parseQojHtml(
    pageWithNickname,
    { ...config, username: "示例队伍_一队" },
    context,
    Date.parse("2026-10-18T10:00:00+08:00"),
  );
  assert.equal(parsedByNick.submissions.length, 1);
  assert.equal(parsedByNick.submissions[0].externalId, "5001");
  assert.equal(parsedByNick.submissions[0].verdict, "AC");
});

test("纯 Windows 浏览器复制格式解析：cURL (cmd) ^\\^\" 嵌套引号、PowerShell 与 fetch", () => {
  const winCmdCurl = [
    'curl ^"https://qoj.ac/contest/1412/submissions^" ^',
    '  -H ^"sec-ch-ua: ^\\^"Not A(Brand^\\^";v=^\\^"8^\\^", ^\\^"Chromium^\\^";v=^\\^"142^\\^", ^\\^"Microsoft Edge^\\^";v=^\\^"142^\\^"^" ^',
    '  -H ^"sec-ch-ua-platform: ^\\^"Windows^\\^"^" ^',
    '  -H ^"user-agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/142.0.0.0^" ^',
    '  -b ^"__Host-UOJSESSID=win_cmd_sess_99; cf_clearance=cf_win_tok^"',
  ].join("\r\n");

  const cmdInfo = extractCurlInfo(winCmdCurl);
  assert.equal(cmdInfo.url, "https://qoj.ac/contest/1412/submissions");
  assert.equal(cmdInfo.userAgent, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/142.0.0.0");
  assert.equal(
    sanitizeQojCookie(winCmdCurl),
    "__Host-UOJSESSID=win_cmd_sess_99; cf_clearance=cf_win_tok",
  );

  const psSnippet = `
    $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    $session.UserAgent = "Mozilla/5.0 Windows PowerShell Test"
    $session.Cookies.Add((New-Object System.Net.Cookie("__Host-UOJSESSID", "ps_sess_abc123", "/", "qoj.ac")))
    Invoke-WebRequest -UseBasicParsing -Uri "https://qoj.ac/contest/1412" -WebSession $session
  `;
  assert.equal(sanitizeQojCookie(psSnippet), "__Host-UOJSESSID=ps_sess_abc123");
  assert.equal(normalizeQojContestUrl(psSnippet), "https://qoj.ac/contest/1412/submissions");

  const swFetchNoCookie = `fetch("https://qoj.ac/contest/1412", { "headers": { "accept": "*/*" }, "method": "GET" });`;
  assert.equal(sanitizeQojCookie(swFetchNoCookie), "");
});

test("fetchQoj 在赛后 upsolve 场景自动从全局 /submissions 补查待判直接交题记录", async () => {
  const contestEmptyHtml = `
    <html><body>
      <ul class="nav nav-pills"><li class="nav-item"><a href="/user/profile/foo">foo</a></li><li class="nav-item"><a href="/logout">Logout</a></li></ul>
      <table><tbody></tbody></table>
    </body></html>
  `;
  const globalSubsHtml = `
    <html><body>
      <table><tbody>
        <tr>
          <td><a href="/submission/777001">#777001</a></td>
          <td><a href="/problem/14682">#14682. Beautiful Dangos</a></td>
          <td><span class="uoj-username">foo</span></td>
          <td><a href="/submission/777001" class="uoj-score">0</a></td>
          <td>2026-10-18 09:25:00</td>
        </tr>
      </tbody></table>
    </body></html>
  `;
  const detailCeHtml = `
    <html><body>
      <div class="card"><div class="card-header">Details</div><div class="card-body">Compile Error</div></div>
    </body></html>
  `;

  const visited = [];
  const res = await fetchQoj(
    {
      contestUrl: "https://qoj.ac/contest/1412",
      cookie: "__Host-UOJSESSID=sess_upsolve",
      username: "",
      startAtMs,
    },
    {
      ...context,
      knownDirectIds: new Set(["777001"]),
      pendingDirectIds: new Set(["777001"]),
    },
    {
      now: Date.parse("2026-10-18T10:00:00+08:00"),
      transport: async (url) => {
        visited.push(url);
        if (url.includes("/contest/1412/submissions")) {
          return { status: 200, finalUrl: url, via: "mock", body: contestEmptyHtml };
        }
        if (url.startsWith("https://qoj.ac/submissions?")) {
          return { status: 200, finalUrl: url, via: "mock", body: globalSubsHtml };
        }
        if (url.includes("/submission/777001")) {
          return { status: 200, finalUrl: url, via: "mock", body: detailCeHtml };
        }
        throw new Error(`unexpected URL: ${url}`);
      },
    },
  );

  assert.equal(res.submissions.length, 1);
  assert.equal(res.submissions[0].externalId, "777001");
  assert.equal(res.submissions[0].problem, "B");
  assert.equal(res.submissions[0].verdict, "CE");
  assert.equal(res.submissions[0].accepted, false);
  assert.ok(visited.some((u) => u.startsWith("https://qoj.ac/submissions?submitter=foo")));
});

test("真实 Chromium Copy as cURL (cmd) 转义回归：\\^\" 内部引号、%^ 百分号与 %^^\" 结尾", () => {
  const realChromiumCmdCurl = [
    'curl ^"https://qoj.ac/contest/1412/submissions^" ^',
    '  -H ^"sec-ch-ua: \\^"Chromium\\^";v=\\^"130\\^", \\^"Microsoft Edge\\^";v=\\^"130\\^"^" ^',
    '  -H ^"user-agent: Mozilla/5.0 \\^"Special\\^" Edg/130.0^" ^',
    '  -b ^"pref=\\^"1\\^"; __Host-UOJSESSID=sess_real_cmd; cf_clearance=cf%^20tok; trail=val%^^"',
  ].join("\r\n");

  const info = extractCurlInfo(realChromiumCmdCurl);
  assert.equal(info.url, "https://qoj.ac/contest/1412/submissions");
  assert.equal(info.userAgent, 'Mozilla/5.0 "Special" Edg/130.0');
  assert.equal(
    sanitizeQojCookie(realChromiumCmdCurl),
    'pref="1"; __Host-UOJSESSID=sess_real_cmd; cf_clearance=cf%20tok; trail=val%',
  );
});

test("QOJ 4.5.48 嵌套 dropdown-menu <ul> 下的 nav-pills 完整提取与 Windows 系统代理规则解析", () => {
  const nestedNavHtml = `
    <html><body>
      <div>
        <ul class="nav nav-pills float-right" role="tablist">
          <li class="nav-item dropdown">
            <a class="nav-link dropdown-toggle" href="#">
              <span class="uoj-username" data-nickname="桂师大一队">login_helper</span>
            </a>
            <ul class="dropdown-menu" role="menu">
              <li><a class="dropdown-item" href="//qoj.ac/user/profile/login_helper">My Profile</a></li>
            </ul>
          </li>
          <li class="nav-item"><a class="nav-link" href="//qoj.ac/logout?_token=abc">Logout</a></li>
        </ul>
      </div>
      <div class="uoj-content"></div>
    </body></html>
  `;
  const inner = extractNavPillsHtml(nestedNavHtml);
  assert.ok(inner && inner.includes("/logout?_token=abc"), "嵌套 dropdown-menu 不应截断外层 nav-pills 的 Logout");
  const ident = extractViewerIdentity(nestedNavHtml);
  assert.equal(ident.username, "login_helper");
  assert.equal(ident.nickname, "桂师大一队");

  const regOut = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
    ProxyOverride    REG_SZ    *zhihu.com;localhost;127.*;<local>
  `;
  const parsedProxy = parseWinInetRegistryOutput(regOut);
  assert.equal(parsedProxy.enabled, true);
  assert.equal(parsedProxy.server, "127.0.0.1:7890");
  assert.equal(selectProxyForUrl("https://qoj.ac/contest/1412", parsedProxy), "http://127.0.0.1:7890");
  assert.equal(selectProxyForUrl("http://127.0.0.1:4190/api/state", parsedProxy), null);
  assert.equal(selectProxyForUrl("http://localhost:4190/", parsedProxy), null);
  assert.equal(selectProxyForUrl("https://www.zhihu.com/question/1", parsedProxy), null);
  assert.equal(selectProxyForUrl("http://intranet/status", parsedProxy), null);

  const multiProto = parseWinInetRegistryOutput(`
    ProxyEnable    REG_DWORD    1
    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080
  `);
  assert.equal(selectProxyForUrl("https://qoj.ac/", multiProto), "http://127.0.0.1:8443");
  assert.equal(selectProxyForUrl("http://qoj.ac/", multiProto), "http://127.0.0.1:8080");
});

test("fetchQoj 在用户名留空时剥离 show_all_submissions，且重启后通过 knownDirectProblemById 映射全局补查单号", async () => {
  const ranklistWithoutQojId = [
    { index: 0, alias: "A", title: "Alpha" },
    { index: 1, alias: "G", title: "Destination" },
  ];
  const sentCookies = [];
  const res = await fetchQoj(
    {
      contestUrl: "https://qoj.ac/contest/1412",
      cookie: "__Host-UOJSESSID=sess_u; show_all_submissions=; cf_clearance=cf_u",
      username: "",
      startAtMs,
    },
    {
      problems: ranklistWithoutQojId,
      startAtMs,
      durationMs,
      knownDirectIds: new Set(["888777"]),
      knownDirectProblemById: new Map([["888777", "G"]]),
      pendingDirectIds: new Set(["888777"]),
    },
    {
      now: Date.parse("2026-10-18T10:00:00+08:00"),
      transport: async (url, opts) => {
        sentCookies.push({ url, cookie: opts.cookie || "" });
        if (url.includes("/contest/1412/submissions")) {
          return {
            status: 200,
            finalUrl: url,
            via: "mock",
            body: '<html><body><ul class="nav nav-pills"><li><a href="/user/profile/foo">foo</a></li><li><a href="/logout">Logout</a></li></ul><table><tbody></tbody></table></body></html>',
          };
        }
        if (url.startsWith("https://qoj.ac/submissions?")) {
          return {
            status: 200,
            finalUrl: url,
            via: "mock",
            body: '<html><body><table><tbody><tr><td><a href="/submission/888777">#888777</a></td><td><a href="/problem/7752">#7752. Destination</a></td><td><span class="uoj-username">foo</span></td><td>AC</td><td>2026-10-18 09:30:00</td></tr></tbody></table></body></html>',
          };
        }
        throw new Error(`unexpected URL: ${url}`);
      },
    },
  );

  assert.ok(!sentCookies[0].cookie.includes("show_all_submissions"));
  assert.equal(res.submissions.length, 1);
  assert.equal(res.submissions[0].externalId, "888777");
  assert.equal(res.submissions[0].problem, "G");
  assert.equal(res.submissions[0].verdict, "AC");
});


