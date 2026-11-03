import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import http from "node:http";
import { Store } from "../lib/store.js";
import { findCurl } from "../lib/detectors/http.js";
import {
  buildMultipartBody,
  mergeCookies,
  omitCookies,
  parseRawHttpHeaders,
  sendHttpRequest,
} from "../lib/submitters/http-form.js";
import {
  extractQojPageError,
  parseQojContestProblemMap,
  parseQojProblemForm,
  resolveQojLanguage,
  submitToQoj,
} from "../lib/submitters/qoj.js";
import {
  normalizeCfContestBaseUrl,
  parseCfSubmitForm,
  resolveCfCompiler,
  submitToCodeforces,
} from "../lib/submitters/codeforces.js";
import {
  getSubmitReadiness,
  inferLanguageFromFilename,
  inferProblemFromFilename,
  submitSolution,
} from "../lib/submitters/index.js";
import {
  parseQojDetailVerdict,
  parseQojHtml,
} from "../lib/detectors/qoj.js";
import { parseSubmitCliArgs } from "../tools/submit.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("HTTP 表单辅助：multipart 构建、Cookie 合并与多段重定向响应头解析", () => {
  const mp = buildMultipartBody(
    [
      { name: "_token", value: "tok123" },
      { name: "sourceFile", value: Buffer.from("int main(){}", "utf8"), filename: "A.cpp" },
    ],
    "----TestBoundary99",
  );
  assert.equal(mp.contentType, "multipart/form-data; boundary=----TestBoundary99");
  const raw = mp.body.toString("utf8");
  assert.ok(raw.includes('name="_token"\r\n\r\ntok123\r\n'));
  assert.ok(raw.includes('name="sourceFile"; filename="A.cpp"'));
  assert.ok(raw.includes("int main(){}"));
  assert.ok(raw.endsWith("------TestBoundary99--\r\n"));

  const merged = mergeCookies("a=1; b=2", [
    "b=22; Path=/; HttpOnly",
    "__Host-UOJSESSID=xyz987; Secure; Path=/",
  ]);
  assert.equal(merged, "a=1; b=22; __Host-UOJSESSID=xyz987");

  const parsedHeader = parseRawHttpHeaders(
    "HTTP/1.1 100 Continue\r\n\r\nHTTP/2 302 \r\nLocation: /submission/556677\r\nSet-Cookie: sid=abc; Path=/\r\n\r\n",
  );
  assert.equal(parsedHeader.status, 302);
  assert.equal(parsedHeader.location, "/submission/556677");
  assert.deepEqual(parsedHeader.setCookies, ["sid=abc; Path=/"]);
});

test("源码文件名智能推断题号与语言（不误判 sol.cpp / main.cpp）", () => {
  const problems = ["A", "B", "C", "D", "K", "M"].map((alias, index) => ({ alias, index }));
  assert.equal(inferProblemFromFilename("A.cpp", problems), "A");
  assert.equal(inferProblemFromFilename("k_brute.py", problems), "K");
  assert.equal(inferProblemFromFilename("B-2.cc", problems), "B");
  assert.equal(inferProblemFromFilename("105500D.cpp", problems), "D");
  assert.equal(inferProblemFromFilename("qoj3945C.rs", problems), "C");
  assert.equal(inferProblemFromFilename("problem_M.java", problems), "M");
  assert.equal(inferProblemFromFilename("sol.cpp", problems), "");
  assert.equal(inferProblemFromFilename("main.cpp", problems), "");
  assert.equal(inferProblemFromFilename("template.cpp", problems), "");

  assert.equal(inferLanguageFromFilename("A.cpp"), "cpp");
  assert.equal(inferLanguageFromFilename("A.cc"), "cpp");
  assert.equal(inferLanguageFromFilename("B.py"), "py");
  assert.equal(inferLanguageFromFilename("Main.java"), "java");
  assert.equal(inferLanguageFromFilename("C.rs"), "rs");
});

test("CLI 参数解析器支持题号、语言、平台、免确认与服务地址", () => {
  const p1 = parseSubmitCliArgs(["A.cpp"]);
  assert.equal(p1.file, "A.cpp");
  assert.equal(p1.problem, "");
  assert.equal(p1.yes, false);
  assert.equal(p1.autoStart, true);

  const p2 = parseSubmitCliArgs([
    "-p",
    "c",
    "-l",
    "py",
    "-s",
    "codeforces",
    "-y",
    "--no-watch",
    "--no-auto-start",
    "--server=http://127.0.0.1:6000/",
    "sol.py",
  ]);
  assert.equal(p2.file, "sol.py");
  assert.equal(p2.problem, "C");
  assert.equal(p2.language, "py");
  assert.equal(p2.source, "cf");
  assert.equal(p2.yes, true);
  assert.equal(p2.noWatch, true);
  assert.equal(p2.autoStart, false);
  assert.equal(p2.server, "http://127.0.0.1:6000");

  const p3 = parseSubmitCliArgs(["-pB", "main.cpp"]);
  assert.equal(p3.problem, "B");
  assert.equal(p3.file, "main.cpp");
});

test("QOJ 比赛题号发现、题目提交表单解析与端到端模拟交题", async () => {
  const ranklistProblems = [
    { index: 0, alias: "A", title: "Alpha" },
    { index: 1, alias: "B", title: "Beta" },
  ];

  const contestHtml = `
    <table>
      <tr><td>#</td><td><a href="/contest/3945/problem/10521">Problem Alpha</a></td></tr>
      <tr><td>B</td><td><a href="/contest/3945/problem/10522">Problem Beta</a></td></tr>
    </table>
  `;
  const probMap = parseQojContestProblemMap(contestHtml, "3945", ranklistProblems);
  assert.equal(probMap.get("A"), "10521");
  assert.equal(probMap.get("B"), "10522");

  const problemPageHtml = `
    <nav><span class="uoj-username">team_njupt</span></nav>
    <form id="form-answer" method="post" enctype="multipart/form-data">
      <input type="hidden" name="_token" value="qoj_csrf_token_abc123" />
      <select name="answer_answer_language" id="input-answer_answer_language">
        <option value="C++17">C++17</option>
        <option value="C++20" selected>C++20</option>
        <option value="PyPy3">PyPy3</option>
      </select>
    </form>
  `;
  const form = parseQojProblemForm(problemPageHtml);
  assert.equal(form.token, "qoj_csrf_token_abc123");
  assert.equal(resolveQojLanguage("cpp", form.languages)?.id, "C++20");
  assert.equal(resolveQojLanguage("py", form.languages)?.id, "PyPy3");

  // 1) 测试 QOJ POST 302 直接跳转 /submission/889900
  const calls = [];
  const res1 = await submitToQoj({
    config: {
      contestUrl: "https://qoj.ac/contest/3945",
      cookie: "__Host-UOJSESSID=sess_token_1",
    },
    ranklistProblems,
    problem: "B",
    language: "cpp",
    code: "#include <iostream>\nint main() { return 0; }\n",
    transport: async (url, opts) => {
      calls.push({ url, method: opts.method });
      if (url === "https://qoj.ac/contest/3945?locale=en") {
        return { status: 200, headers: {}, setCookies: [], location: "", body: contestHtml };
      }
      if (url === "https://qoj.ac/contest/3945/problem/10522?locale=en" && opts.method === "GET") {
        return { status: 200, headers: {}, setCookies: [], location: "", body: problemPageHtml };
      }
      if (url.includes("/submissions")) {
        return {
          status: 200,
          headers: {},
          setCookies: [],
          location: "",
          body: '<table><tr><td><a href="/submission/889800">#889800</a></td></tr></table>',
        };
      }
      if (url === "https://qoj.ac/contest/3945/problem/10522" && opts.method === "POST") {
        const bodyStr = opts.bodyBuffer.toString("utf8");
        assert.ok(bodyStr.includes("qoj_csrf_token_abc123"));
        assert.ok(bodyStr.includes('name="answer_answer_language"\r\n\r\nC++20'));
        assert.ok(bodyStr.includes("#include <iostream>"));
        return {
          status: 302,
          headers: { location: "/submission/889901" },
          setCookies: [],
          location: "/submission/889901",
          body: "",
        };
      }
      throw new Error(`unexpected URL: ${url}`);
    },
  });

  assert.equal(res1.ok, true);
  assert.equal(res1.submissionId, "889901");
  assert.equal(res1.remoteProblem, "10522");
  assert.equal(res1.language, "C++20");
  assert.equal(res1.viewerHandle, "team_njupt");

  // 2) 测试 QOJ POST 302 跳转回 /submissions 列表页时，通过提交前后 ID 差集识别新单号
  let subListCalls = 0;
  const res2 = await submitToQoj({
    config: {
      contestUrl: "https://qoj.ac/contest/3945",
      cookie: "__Host-UOJSESSID=sess_token_1",
    },
    ranklistProblems,
    problem: "A",
    language: "py",
    code: "print(42)\n",
    transport: async (url, opts) => {
      if (url.includes("/problem/10521") && opts.method === "GET") {
        return { status: 200, headers: {}, setCookies: [], location: "", body: problemPageHtml };
      }
      if (url.includes("/submissions")) {
        subListCalls += 1;
        const html =
          subListCalls === 1
            ? '<table><tr><td><a href="/submission/889901">#889901</a></td></tr></table>'
            : '<table><tr><td><a href="/submission/889955">#889955</a></td><td><a href="/contest/3945/problem/10521">A</a></td><td>team_njupt</td></tr><tr><td><a href="/submission/889901">#889901</a></td></tr></table>';
        return { status: 200, headers: {}, setCookies: [], location: "", body: html };
      }
      if (url.includes("/problem/10521") && opts.method === "POST") {
        return {
          status: 302,
          headers: { location: "/contest/3945/submissions" },
          setCookies: [],
          location: "/contest/3945/submissions",
          body: "",
        };
      }
      throw new Error(`unexpected URL: ${url}`);
    },
  });
  assert.equal(res2.submissionId, "889955");
  assert.equal(res2.language, "PyPy3");

  // 3) 真实 QOJ 题目页结构测试：无 <table>、含 source_code_form_group 动态语言脚本、正文含出题人 rddccd、页脚含 Qingyu
  const realQojProblemHtml = `
    <div class="container">
      <div>
        <ul class="nav nav-pills float-right" role="tablist">
          <li class="nav-item"><a class="nav-link" href="//qoj.ac/user/profile/Theseus"><span class="uoj-username">Theseus</span></a></li>
          <li class="nav-item"><a class="nav-link" href="//qoj.ac/logout?_token=xyz">Logout</a></li>
        </ul>
      </div>
      <div class="uoj-content">
        <div class="alert alert-info"><b>This problem is prepared by <span class="uoj-username">rddccd</span>.</b></div>
        <iframe src="/download.php?type=statement&id=7678&contest_id=1404"></iframe>
        <form action="/contest/1404/problem/7678?locale=en" method="post" id="form-answer" enctype="multipart/form-data">
          <input type="hidden" name="_token" value="real_qoj_token_7678" />
          <div class="form-group" id="form-group-answer_answer"></div>
          <script type="text/javascript">
          $('#form-group-answer_answer').source_code_form_group('answer_answer', 'Source code:answer', "<option value=\\"C99\\">C 99<\\/option><option value=\\"C11\\">C 11<\\/option><option value=\\"C++17\\">C++ 17<\\/option><option value=\\"C++20\\">C++ 20<\\/option><option value=\\"C++23\\">C++ 23<\\/option><option value=\\"Python3\\">Python 3 (CPython 3.13)<\\/option><option value=\\"PyPy3\\">Python 3 (PyPy 3.11)<\\/option>", false);
          </script>
        </form>
      </div>
      <div class="uoj-footer">
        <p>Made with ❤️ by <a class="uoj-username" href="/user/profile/Qingyu">Qingyu✨</a></p>
      </div>
    </div>
  `;
  const realForm = parseQojProblemForm(realQojProblemHtml);
  assert.equal(realForm.token, "real_qoj_token_7678");
  assert.equal(realForm.hasLanguageSelect, true);
  assert.equal(resolveQojLanguage("c", realForm.languages)?.id, "C11");
  assert.equal(resolveQojLanguage("cpp", realForm.languages)?.id, "C++20");

  let guilinSubCalls = 0;
  const requestedListUrls = [];
  const res3 = await submitToQoj({
    config: {
      contestUrl: "https://qoj.ac/contest/1404",
      cookie: "__Host-UOJSESSID=sess_guilin",
      username: "Qingyu", // 即使历史配置被旧 bug 污染为 Qingyu，也应自动使用真实登录账号 Theseus
      problemMap: "B=7678",
    },
    ranklistProblems,
    problem: "B",
    language: "cpp",
    code: "int main() { return 0; }\n",
    transport: async (url, opts) => {
      if (url === "https://qoj.ac/contest/1404/problem/7678?locale=en" && opts.method === "GET") {
        return { status: 200, headers: {}, setCookies: [], location: "", body: realQojProblemHtml };
      }
      if (url.includes("/submissions") && opts.method === "GET") {
        requestedListUrls.push(url);
        guilinSubCalls += 1;
        const body =
          guilinSubCalls === 1
            ? '<table><tr><td><a href="/submission/1950001">#1950001</a></td><td><a href="/contest/1404/problem/7677">A</a></td><td><span class="uoj-username">Theseus</span></td></tr></table>'
            : '<table><tr><td><a href="/submission/1950099">#1950099</a></td><td><a href="/contest/1404/problem/7678">B</a></td><td><span class="uoj-username">Theseus</span></td></tr><tr><td><a href="/submission/1950001">#1950001</a></td><td><a href="/contest/1404/problem/7677">A</a></td><td><span class="uoj-username">Theseus</span></td></tr></table>';
        return { status: 200, headers: {}, setCookies: [], location: "", body };
      }
      if (url === "https://qoj.ac/contest/1404/problem/7678" && opts.method === "POST") {
        return {
          status: 302,
          headers: { location: "//qoj.ac/contest/1404/submissions" },
          setCookies: [],
          location: "//qoj.ac/contest/1404/submissions",
          body: "",
        };
      }
      throw new Error(`unexpected Guilin QOJ URL: ${url}`);
    },
  });
  assert.equal(res3.ok, true);
  assert.equal(res3.submissionId, "1950099");
  assert.equal(res3.viewerHandle, "Theseus");
  assert.ok(requestedListUrls.every((u) => u.includes("submitter=Theseus") && !u.includes("Qingyu")));
});

test("QOJ 检测器：纯数字分数（100->AC、待评测与 0 分详情页区分 CE/WA，且忽略代码区注释）", () => {
  // 1) 详情页源码 <pre> 内含 Compile Error 注释，但真实 Details 卡片为 Wrong Answer -> 必须判 WA
  const detailWaWithComment = `
    <div class="card"><div class="card-header">Source</div>
      <pre>// Compile Error Time Limit Exceeded Accepted</pre>
    </div>
    <div class="card"><div class="card-header">Details</div>
      <div class="card-body">Test #1: Wrong Answer</div>
    </div>
  `;
  assert.equal(parseQojDetailVerdict(detailWaWithComment), "WA");

  const detailCe = `
    <div class="card"><div class="card-header">Details</div>
      <div class="card-body">Compile Error: expected ';' before '}' token</div>
    </div>
  `;
  assert.equal(parseQojDetailVerdict(detailCe), "CE");

  // 2) 列表页只有纯数字 100 / 0 / 动态评测状态
  const listHtml = `
    <table><tbody>
      <tr>
        <td><a href="/submission/900003">#900003</a></td>
        <td><a href="/contest/3945/problem/10521">A. Alpha</a></td>
        <td><span class="uoj-username">alice</span></td>
        <td><div id="status_details_900003">Judging Test #4</div></td>
        <td>12ms</td><td>4MB</td><td>C++20</td><td>1KB</td>
        <td>2026-10-29 14:10:00</td>
      </tr>
      <tr>
        <td><a href="/submission/900002">#900002</a></td>
        <td><a href="/contest/3945/problem/10521">A. Alpha</a></td>
        <td><span class="uoj-username">alice</span></td>
        <td><a href="/submission/900002" class="uoj-score">0</a></td>
        <td>0ms</td><td>0MB</td><td>C++20</td><td>1KB</td>
        <td>2026-10-29 14:05:00</td>
      </tr>
      <tr>
        <td><a href="/submission/900001">#900001</a></td>
        <td><a href="/contest/3945/problem/10522">B. Beta</a></td>
        <td><span class="uoj-username">alice</span></td>
        <td><a href="/submission/900001" class="uoj-score">100</a></td>
        <td>35ms</td><td>8MB</td><td>C++20</td><td>1KB</td>
        <td>2026-10-29 14:02:00</td>
      </tr>
    </tbody></table>
  `;
  const startAtMs = Date.parse("2026-10-29T14:00:00+08:00");
  const context = {
    startAtMs,
    durationMs: 5 * 3600_000,
    problems: [
      { index: 0, alias: "A", title: "Alpha", qojId: "10521" },
      { index: 1, alias: "B", title: "Beta", qojId: "10522" },
    ],
    detailVerdicts: new Map([["900002", "CE"]]),
  };
  const parsed = parseQojHtml(
    listHtml,
    { username: "alice", startAtMs },
    context,
    startAtMs + 15 * 60_000,
  );
  assert.equal(parsed.submissions.length, 3);
  const byId = new Map(parsed.submissions.map((s) => [s.externalId, s]));
  assert.equal(byId.get("900001").verdict, "AC");
  assert.equal(byId.get("900001").accepted, true);
  assert.equal(byId.get("900002").verdict, "CE");
  assert.equal(byId.get("900002").accepted, false);
  assert.equal(byId.get("900003").verdict, "PENDING");
  assert.equal(byId.get("900003").pending, true);
});

test("Codeforces 提交地址归一化、编译器匹配、端到端交题与重复代码报错识别", async () => {
  assert.equal(
    normalizeCfContestBaseUrl("https://codeforces.com/group/DBBPu4QJVX/contest/717442/status"),
    "https://codeforces.com/group/DBBPu4QJVX/contest/717442",
  );
  assert.equal(
    normalizeCfContestBaseUrl("https://codeforces.com/gym/105500/problem/C"),
    "https://codeforces.com/gym/105500",
  );
  assert.equal(
    normalizeCfContestBaseUrl("", { contestId: "1999", groupCode: "AbCdEf1234" }),
    "https://codeforces.com/group/AbCdEf1234/contest/1999",
  );

  const submitPageHtml = `
    <div class="lang-chooser"><a href="/profile/tourist_vp">tourist_vp</a> | <a href="/xxxx/logout">Logout</a></div>
    <form class="submit-form" method="post" action="?csrf_token=cf_tok_998877" enctype="multipart/form-data">
      <input type="hidden" name="csrf_token" value="cf_tok_998877" />
      <input type="hidden" name="ftaa" value="ftaa_val_1" />
      <input type="hidden" name="bfaa" value="bfaa_val_2" />
      <select name="submittedProblemIndex">
        <option value="">Choose problem</option>
        <option value="A">A - Apple</option>
        <option value="B">B - Banana</option>
      </select>
      <select name="programTypeId">
        <option value="54">GNU G++17 7.3.0</option>
        <option value="89" selected>GNU G++20 13.2 (64 bit, winlibs)</option>
        <option value="70">PyPy 3.10 (7.3.15, 64bit)</option>
      </select>
    </form>
  `;
  const form = parseCfSubmitForm(
    submitPageHtml,
    "https://codeforces.com/group/DBBPu4QJVX/contest/717442",
  );
  assert.equal(form.found, true);
  assert.equal(form.csrfToken, "cf_tok_998877");
  assert.equal(resolveCfCompiler("cpp", form.compilers)?.id, "89");
  assert.equal(resolveCfCompiler("py", form.compilers)?.id, "70");

  // 1) 正常提交并从 /my 识别新生成的 submissionId
  let myCount = 0;
  const cfRes = await submitSolution({
    source: "cf",
    fileName: "B.cpp",
    code: "int main() { return 0; }\n",
    settings: {
      codeforces: {
        contestUrl: "https://codeforces.com/group/DBBPu4QJVX/contest/717442",
        cookie: "JSESSIONID=cf_sess_123; 39ce7= token",
      },
      qoj: {},
    },
    ranklist: {
      problems: [
        { index: 0, alias: "A", title: "Apple" },
        { index: 1, alias: "B", title: "Banana" },
      ],
    },
    transport: async (url, opts) => {
      if (url.endsWith("/submit") && opts.method === "GET") {
        return { status: 200, headers: {}, setCookies: [], location: "", body: submitPageHtml };
      }
      if (url.endsWith("/my") && opts.method === "GET") {
        myCount += 1;
        const body =
          myCount === 1
            ? '<table><tr data-submission-id="290000100"><td>290000100</td></tr></table>'
            : '<table><tr data-submission-id="290000555"><td>290000555</td><td>tourist_vp</td><td>B - Banana</td></tr><tr data-submission-id="290000100"><td>290000100</td></tr></table>';
        return { status: 200, headers: {}, setCookies: [], location: "", body };
      }
      if (url.includes("/submit?csrf_token=cf_tok_998877") && opts.method === "POST") {
        const raw = opts.bodyBuffer.toString("utf8");
        assert.ok(raw.includes('name="submittedProblemIndex"\r\n\r\nB'));
        assert.ok(raw.includes('name="programTypeId"\r\n\r\n89'));
        assert.ok(raw.includes('filename="B.cpp"'));
        return {
          status: 302,
          headers: { location: "/group/DBBPu4QJVX/contest/717442/my" },
          setCookies: [],
          location: "/group/DBBPu4QJVX/contest/717442/my",
          body: "",
        };
      }
      throw new Error(`unexpected CF URL: ${url}`);
    },
  });

  assert.equal(cfRes.ok, true);
  assert.equal(cfRes.source, "cf");
  assert.equal(cfRes.submissionId, "290000555");
  assert.equal(cfRes.problem, "B");
  assert.equal(cfRes.viewerHandle, "tourist_vp");

  // 2) 重复代码被 CF 拒绝时应抛出友好的中文提示
  await assert.rejects(
    () =>
      submitToCodeforces({
        config: {
          contestUrl: "https://codeforces.com/gym/105500",
          cookie: "JSESSIONID=cf_sess_123",
        },
        problem: "A",
        language: "cpp",
        code: "int main(){}",
        transport: async (url, opts) => {
          if (opts.method === "GET") {
            return { status: 200, headers: {}, setCookies: [], location: "", body: submitPageHtml };
          }
          return {
            status: 200,
            headers: {},
            setCookies: [],
            location: "",
            body: `${submitPageHtml}<span class="error for__source">You have submitted exactly the same code before</span>`,
          };
        },
      }),
    /完全相同的代码/,
  );
});

test("就绪检查与 Store 直接交题比赛时间戳保护", () => {
  const readiness = getSubmitReadiness(
    {
      qoj: { contestUrl: "https://qoj.ac/contest/3945", hasCookie: true, enabled: true },
      codeforces: { contestUrl: "https://codeforces.com/gym/105500", hasCookie: false },
    },
    { problems: [{ alias: "A", index: 0 }] },
  );
  assert.equal(readiness.qoj.ready, true);
  assert.equal(readiness.cf.ready, false);
  assert.equal(readiness.recommendedSource, "qoj");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-submit-"));
  try {
    fs.copyFileSync(path.join(ROOT, "icpc2025xi_an.srk.json"), path.join(dir, "sample.srk.json"));
    const store = new Store(dir).init();
    // 1. 直接交题写入 PENDING，锁定交题瞬间 VP 时间 75s
    const created = store.addSubmission({
      source: "qoj",
      externalKey: "qoj:889901",
      problem: "A",
      problemIndex: 0,
      verdict: "PENDING",
      accepted: false,
      pending: true,
      contestTimeMs: 75_000,
      directSubmitted: true,
      language: "C++20",
    });
    assert.equal(created.directSubmitted, true);
    assert.equal(created.contestTimeMs, 75_000);

    // 2. 后续检测器轮询拉回 AC（即便墙钟折算 contestTimeMs 有漂移为 98s，也必须保留 75s！）
    const updated = store.addSubmission({
      id: created.id,
      source: "qoj",
      externalKey: "qoj:889901",
      problem: "A",
      problemIndex: 0,
      verdict: "AC",
      accepted: true,
      pending: false,
      contestTimeMs: 98_000,
    });
    assert.equal(updated.verdict, "AC");
    assert.equal(updated.accepted, true);
    assert.equal(updated.pending, false);
    assert.equal(updated.contestTimeMs, 75_000);
    assert.equal(updated.directSubmitted, true);
    assert.equal(updated.language, "C++20");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Windows 代理隧道头、多跳重定向旧 Location 清理与 show_all_submissions Cookie 剔除", () => {
  const rawProxyRedirectHeaders = [
    "HTTP/1.1 200 Connection established",
    "",
    "HTTP/2 302 ",
    "location: /contest/1412/confirm-participation?problem_id=7752",
    "set-cookie: step1=aaa; Path=/",
    "",
    "HTTP/2 200 ",
    "content-type: text/html; charset=UTF-8",
    "set-cookie: step2=bbb; Path=/",
    "",
    "",
  ].join("\r\n");

  const parsed = parseRawHttpHeaders(rawProxyRedirectHeaders);
  assert.equal(parsed.status, 200);
  // 最终 200 响应没有 Location，绝不能残留上一跳 302 的旧 Location
  assert.equal(parsed.location, "");
  assert.deepEqual(parsed.setCookies, ["step1=aaa; Path=/", "step2=bbb; Path=/"]);

  const onlyProxy = parseRawHttpHeaders("HTTP/1.1 200 Connection established\r\n\r\n");
  assert.equal(onlyProxy.status, 0);

  const cleanedCookie = omitCookies(
    "__Host-UOJSESSID=abc123; show_all_submissions=; uoj_show_all_submissions=1; cf_clearance=xyz",
    ["show_all_submissions", "uoj_show_all_submissions"],
  );
  assert.equal(cleanedCookie, "__Host-UOJSESSID=abc123; cf_clearance=xyz");
});

test("QOJ 赛后未开虚拟赛交题（302 -> //qoj.ac/submissions）：过滤旧提交并在重试轮次确认全局新单号", async () => {
  const ranklistProblems = [{ index: 0, alias: "G", title: "Destination", qojId: "7752" }];
  const problemHtml = `
    <html><body>
      <ul class="nav nav-pills"><li class="nav-item"><a href="//qoj.ac/user/profile/teammate_win"><span class="uoj-username">teammate_win</span></a></li><li class="nav-item"><a href="//qoj.ac/logout">Logout</a></li></ul>
      <div class="uoj-content">
        <form action="/contest/1412/problem/7752?locale=en" method="post" id="form-answer" enctype="multipart/form-data">
          <input type="hidden" name="_token" value="tok_upsolve_7752" />
          <script>$('#form-group-answer_answer').source_code_form_group('answer_answer', 'Source code:answer', "<option value=\\"C++20\\">C++ 20<\\/option>", false);</script>
        </form>
      </div>
      <div class="uoj-footer"><p>Server Time: 2026-10-31 15:08:25 (UTC+8)</p></div>
    </body></html>
  `;

  let globalCalls = 0;
  const res = await submitToQoj({
    config: {
      contestUrl: "https://qoj.ac/contest/1412",
      cookie: "__Host-UOJSESSID=win_sess_01",
    },
    ranklistProblems,
    problem: "G",
    language: "cpp",
    code: "int main() { return 0; }\n",
    retryDelaysMs: [5, 5],
    transport: async (url, opts) => {
      if (url === "https://qoj.ac/contest/1412/problem/7752?locale=en" && opts.method === "GET") {
        return { status: 200, headers: {}, setCookies: [], location: "", body: problemHtml };
      }
      if (url.includes("/contest/1412/submissions") && opts.method === "GET") {
        // 未开启 QOJ 站内虚拟赛时，比赛提交页始终为空
        return {
          status: 200,
          headers: {},
          setCookies: [],
          location: "",
          body: "<table><tbody></tbody></table>",
        };
      }
      if (url === "https://qoj.ac/contest/1412/problem/7752" && opts.method === "POST") {
        return {
          status: 302,
          headers: { location: "//qoj.ac/submissions" },
          setCookies: [],
          location: "//qoj.ac/submissions",
          body: "",
        };
      }
      if (url.startsWith("https://qoj.ac/submissions?") && opts.method === "GET") {
        globalCalls += 1;
        // 第 1 次读取模拟主从延迟：仅有 10 分钟前的旧 upsolve 提交 #3320001（必须被 Server Time 过滤，不能误判！）
        if (globalCalls === 1) {
          return {
            status: 200,
            headers: {},
            setCookies: [],
            location: "",
            body: `<table><tbody>
              <tr>
                <td><a href="/submission/3320001">#3320001</a></td>
                <td><a href="/problem/7752">#7752. Destination</a></td>
                <td><span class="uoj-username">teammate_win</span></td>
                <td><small>2026-10-31 14:55:00</small></td>
              </tr>
            </tbody></table>`,
          };
        }
        // 重试轮次返回刚落库的新提交 #3324999
        return {
          status: 200,
          headers: {},
          setCookies: [],
          location: "",
          body: `<table><tbody>
            <tr>
              <td><a href="/submission/3324999">#3324999</a></td>
              <td><a href="/problem/7752">#7752. Destination</a></td>
              <td><span class="uoj-username">teammate_win</span></td>
              <td><small>2026-10-31 15:08:26</small></td>
            </tr>
            <tr>
              <td><a href="/submission/3320001">#3320001</a></td>
              <td><a href="/problem/7752">#7752. Destination</a></td>
              <td><span class="uoj-username">teammate_win</span></td>
              <td><small>2026-10-31 14:55:00</small></td>
            </tr>
          </tbody></table>`,
        };
      }
      throw new Error(`unexpected URL: ${url}`);
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.submissionId, "3324999");
  assert.ok(globalCalls >= 2, "重试轮次应当覆盖全局 /submissions 候选页");
});

test("QOJ 携带 show_all_submissions Cookie 且账号含自定义 data-nickname 时首交精准确认", async () => {
  const ranklistProblems = [{ index: 0, alias: "A", title: "Alpha", qojId: "7746" }];
  const problemHtml = `
    <html><body>
      <ul class="nav nav-pills"><li class="nav-item"><a href="//qoj.ac/user/profile/acct_team9"><span class="uoj-username" data-nickname="桂林打铁队">acct_team9</span></a></li><li class="nav-item"><a href="//qoj.ac/logout">Logout</a></li></ul>
      <div class="uoj-content">
        <form action="/contest/1412/problem/7746?locale=en" method="post" id="form-answer" enctype="multipart/form-data">
          <input type="hidden" name="_token" value="tok_nick_1" />
          <select name="answer_answer_language"><option value="C++20">C++20</option></select>
        </form>
      </div>
    </body></html>
  `;

  let listCall = 0;
  const sentCookiesOnContestList = [];
  const res = await submitToQoj({
    config: {
      contestUrl: "https://qoj.ac/contest/1412",
      cookie: "__Host-UOJSESSID=sess_9; show_all_submissions=; cf_clearance=cf_9",
      username: "桂林打铁队",
    },
    ranklistProblems,
    problem: "A",
    language: "cpp",
    code: "int main() { return 0; }\n",
    transport: async (url, opts) => {
      if (url.includes("/problem/7746") && opts.method === "GET") {
        return { status: 200, headers: {}, setCookies: [], location: "", body: problemHtml };
      }
      if (url.includes("/contest/1412/submissions") && opts.method === "GET") {
        sentCookiesOnContestList.push(opts.cookie || "");
        listCall += 1;
        if (listCall === 1) {
          return {
            status: 200,
            headers: {},
            setCookies: [],
            location: "",
            body: '<input type="checkbox" id="input-show_all_submissions" /><table><tbody></tbody></table>',
          };
        }
        return {
          status: 200,
          headers: {},
          setCookies: [],
          location: "",
          body: `
            <input type="checkbox" id="input-show_all_submissions" />
            <table><tbody>
              <tr>
                <td><a href="/submission/3325001">#3325001</a></td>
                <td><a href="/contest/1412/problem/7746">A. Alpha</a></td>
                <td><span class="uoj-username" data-nickname="桂林打铁队">custom_badge_only</span></td>
              </tr>
            </tbody></table>
          `,
        };
      }
      if (url === "https://qoj.ac/contest/1412/problem/7746" && opts.method === "POST") {
        return {
          status: 302,
          headers: { location: "//qoj.ac/contest/1412/submissions" },
          setCookies: [],
          location: "//qoj.ac/contest/1412/submissions",
          body: "",
        };
      }
      throw new Error(`unexpected URL: ${url}`);
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.submissionId, "3325001");
  assert.ok(
    sentCookiesOnContestList.every((c) => !c.includes("show_all_submissions")),
    "查询比赛提交列表时应自动剥离 show_all_submissions 以触发服务端 Auth::id() 本人过滤",
  );
});

test("QOJ 禁交页面（仅含 #form-custom_test）、Confirm Participation 跳转与 UOJResponse::message 报错识别", async () => {
  const ranklistProblems = [{ index: 0, alias: "A", title: "Alpha", qojId: "7746" }];

  // 1) 题目页未开放 #form-answer，但存在 #form-custom_test（含 _token）与底部 Issue 红色提示
  const closedSubmitHtml = `
    <html><body>
      <ul class="nav nav-pills"><li class="nav-item"><a href="//qoj.ac/user/profile/alice">alice</a></li><li class="nav-item"><a href="//qoj.ac/logout">Logout</a></li></ul>
      <div class="uoj-content">
        <div class="tab-pane" id="tab-submit-answer">
          <div class="alert alert-danger">Please start virtual participation before submitting.</div>
        </div>
        <div class="tab-pane" id="tab-custom-test">
          <form action="/contest/1412/problem/7746?locale=en" method="post" id="form-custom_test">
            <input type="hidden" name="_token" value="custom_test_only_token_do_not_steal" />
            <script>$('#form-group-custom_test_answer').source_code_form_group('custom_test_answer', 'Source code:answer', "<option value=\\"C++20\\">C++ 20<\\/option>", false);</script>
          </form>
        </div>
        <div class="tab-pane" id="tab-discussions-issues">
          <p class="text-danger"><strong>This is NOT for reporting issues!</strong></p>
        </div>
      </div>
    </body></html>
  `;

  const parsedClosedForm = parseQojProblemForm(closedSubmitHtml);
  assert.equal(parsedClosedForm.hasAnswerForm, false);
  assert.equal(parsedClosedForm.token, "");

  let postSent = false;
  await assert.rejects(
    () =>
      submitToQoj({
        config: { contestUrl: "https://qoj.ac/contest/1412", cookie: "__Host-UOJSESSID=sess_a" },
        ranklistProblems,
        problem: "A",
        language: "cpp",
        code: "int main(){}",
        transport: async (url, opts) => {
          if (opts.method === "POST") postSent = true;
          return { status: 200, headers: {}, setCookies: [], location: "", body: closedSubmitHtml };
        },
      }),
    /virtual participation/,
  );
  assert.equal(postSent, false, "缺少 #form-answer 时应在 GET 阶段立即阻断并给出原因，不应盲目发送 POST");

  // 2) GET 或 POST 被 QOJ 重定向到 /confirm-participation
  await assert.rejects(
    () =>
      submitToQoj({
        config: { contestUrl: "https://qoj.ac/contest/1412", cookie: "__Host-UOJSESSID=sess_a" },
        ranklistProblems,
        problem: "A",
        language: "cpp",
        code: "int main(){}",
        transport: async () => ({
          status: 200,
          finalUrl: "https://qoj.ac/contest/1412/confirm-participation?problem_id=7746",
          headers: {},
          setCookies: [],
          location: "",
          body: '<html><body><ul class="nav nav-pills"><a href="/user/profile/alice">alice</a><a href="/logout">Logout</a></ul><form id="form-confirm"><input name="_token" value="t"></form></body></html>',
        }),
      }),
    /确认参赛|Confirm Participation/,
  );

  // 3) UOJResponse::message 中文纯文本错误页（无 .alert-danger，标题为“消息 - QOJ.ac”）
  const uojMsgHtml = `
    <html>
      <head><title>消息 - QOJ.ac</title></head>
      <body>
        <div class="uoj-content">交题交得太快啦！再等 5 秒钟吧~</div>
        <div class="uoj-footer"><p>Server Time: 2026-10-31 15:10:00 (UTC+8)</p></div>
      </body>
    </html>
  `;
  assert.equal(extractQojPageError(uojMsgHtml), "交题交得太快啦！再等 5 秒钟吧~");
});

test("QOJ 4.5+ hide_textbox_submit 强制文件上传模式与 POST 传输中断后的列表恢复", async () => {
  const ranklistProblems = [{ index: 0, alias: "G", title: "Destination", qojId: "7752" }];
  const fileOnlyProblemHtml = `
    <html><body>
      <ul class="nav nav-pills"><li class="nav-item"><a href="//qoj.ac/user/profile/bob">bob</a></li><li class="nav-item"><a href="//qoj.ac/logout">Logout</a></li></ul>
      <div class="uoj-content">
        <form action="/contest/1412/problem/7752?locale=en" method="post" id="form-answer" enctype="multipart/form-data">
          <input type="hidden" name="_token" value="tok_file_only_99" />
          <script>$('#form-group-answer_answer').source_code_form_group('answer_answer', 'Source code:answer', "<option value=\\"C++20\\">C++ 20<\\/option>", true);</script>
          <button type="submit" name="submit-answer" value="answer">Submit</button>
        </form>
      </div>
    </body></html>
  `;

  const parsedForm = parseQojProblemForm(fileOnlyProblemHtml);
  assert.equal(parsedForm.hasAnswerForm, true);
  assert.equal(parsedForm.hideTextboxSubmit, true);

  let postAttempts = 0;
  let subCalls = 0;
  const res = await submitToQoj({
    config: { contestUrl: "https://qoj.ac/contest/1412", cookie: "__Host-UOJSESSID=sess_bob" },
    ranklistProblems,
    problem: "G",
    language: "cpp",
    fileName: "G_sol.cpp",
    code: "#include <cstdio>\nint main(){ return 0; }\n",
    retryDelaysMs: [5],
    transport: async (url, opts) => {
      if (url.includes("/problem/7752") && opts.method === "GET") {
        return { status: 200, headers: {}, setCookies: [], location: "", body: fileOnlyProblemHtml };
      }
      if (url.includes("/submissions") && opts.method === "GET") {
        subCalls += 1;
        if (subCalls === 1) {
          return { status: 200, headers: {}, setCookies: [], location: "", body: "<table></table>" };
        }
        return {
          status: 200,
          headers: {},
          setCookies: [],
          location: "",
          body: '<table><tr><td><a href="/submission/3326000">#3326000</a></td><td><a href="/contest/1412/problem/7752">G</a></td><td><span class="uoj-username">bob</span></td></tr></table>',
        };
      }
      if (url === "https://qoj.ac/contest/1412/problem/7752" && opts.method === "POST") {
        postAttempts += 1;
        const raw = opts.bodyBuffer.toString("utf8");
        assert.ok(raw.includes('name="answer_answer_upload_type"\r\n\r\nfile'));
        assert.ok(raw.includes('name="answer_answer_file"; filename="G_sol.cpp"'));
        assert.ok(raw.includes("#include <cstdio>"));
        // 模拟 Windows 网络在发送完 POST 包后发生响应重置（postAmbiguous），验证不会重发 POST 且能从列表恢复单号
        const err = new Error("Recv failure: Connection was reset");
        err.postAmbiguous = true;
        throw err;
      }
      throw new Error(`unexpected URL: ${url}`);
    },
  });

  assert.equal(postAttempts, 1, "POST 发生断连时绝不能重复发送第二次 POST");
  assert.equal(res.ok, true);
  assert.equal(res.submissionId, "3326000");
});

test("Expires 过期 Cookie 删除、嵌套 nav-pills 登录态误判防护、2 秒服务器时钟去噪与跳回原页面诊断", async () => {
  const mergedExp = mergeCookies("a=1; stale=keep; __Host-UOJSESSID=ok", [
    "stale=; Expires=Thu, 01 Jan 1970 00:00:01 GMT; Path=/",
  ]);
  assert.equal(mergedExp, "a=1; __Host-UOJSESSID=ok");

  const parsedTunnel = parseRawHttpHeaders(
    "HTTP/1.0 200 Tunnel established\r\n\r\nHTTP/2 302 \r\nlocation: //qoj.ac/submissions\r\n\r\n",
  );
  assert.equal(parsedTunnel.status, 302);
  assert.equal(parsedTunnel.location, "//qoj.ac/submissions");

  const ranklistProblems = [{ index: 0, alias: "G", title: "Destination", qojId: "7752" }];

  // 1) 嵌套 dropdown-menu + 用户名含 login 子串 + 配置了中文队名“哦吼吼吼吼” + 6 秒前存在他人同题提交（被 2 秒时钟窗口精准剔除）
  const nestedProblemHtml = `
    <html><body>
      <div>
        <ul class="nav nav-pills float-right">
          <li class="nav-item dropdown">
            <a class="nav-link dropdown-toggle" href="#"><span class="uoj-username">custom_skin_no_profile</span></a>
            <ul class="dropdown-menu"><li><a href="//qoj.ac/favourites">Fav</a></li></ul>
          </li>
          <li class="nav-item"><a href="//qoj.ac/logout?_token=xyz">Logout</a></li>
        </ul>
      </div>
      <div class="uoj-content">
        <form action="/contest/1412/problem/7752?locale=en" method="post" id="form-answer" enctype="multipart/form-data">
          <input type="hidden" name="_token" value="tok_clock_2s" />
          <select name="answer_answer_language"><option value="C++20">C++20</option></select>
        </form>
      </div>
      <div class="uoj-footer"><p>服务器时间：2026-10-31 15:08:25 (UTC+8)</p></div>
    </body></html>
  `;

  const resClock = await submitToQoj({
    config: {
      contestUrl: "https://qoj.ac/contest/1412",
      cookie: "__Host-UOJSESSID=sess_team_cn",
      username: "哦吼吼吼吼",
    },
    ranklistProblems,
    problem: "G",
    language: "cpp",
    code: "int main(){ return 0; }",
    transport: async (url, opts) => {
      if (url.includes("/problem/7752") && opts.method === "GET") {
        return { status: 200, headers: {}, setCookies: [], location: "", body: nestedProblemHtml };
      }
      if (url.includes("/contest/1412/submissions") && opts.method === "GET") {
        return { status: 200, headers: {}, setCookies: [], location: "", body: "<table></table>" };
      }
      if (url === "https://qoj.ac/contest/1412/problem/7752" && opts.method === "POST") {
        return {
          status: 302,
          headers: { location: "//qoj.ac/submissions" },
          setCookies: [],
          location: "//qoj.ac/submissions",
          body: "",
        };
      }
      if (url.startsWith("https://qoj.ac/submissions?") && opts.method === "GET") {
        return {
          status: 200,
          headers: {},
          setCookies: [],
          location: "",
          body: `<table><tbody>
            <tr>
              <td><a href="/submission/3327002">#3327002</a></td>
              <td><a href="/problem/7752">#7752. Destination</a></td>
              <td><span class="uoj-username">real_acct_x</span></td>
              <td><small>2026-10-31 15:08:26</small></td>
            </tr>
            <tr>
              <td><a href="/submission/3327001">#3327001</a></td>
              <td><a href="/problem/7752">#7752. Destination</a></td>
              <td><span class="uoj-username">other_contestant</span></td>
              <td><small>2026-10-31 15:08:19</small></td>
            </tr>
          </tbody></table>`,
        };
      }
      throw new Error(`unexpected URL: ${url}`);
    },
  });
  assert.equal(resClock.submissionId, "3327002");

  // 2) POST 302 跳回题目原页面且未创建新提交时，明确诊断原因而非笼统 HTTP 302
  await assert.rejects(
    () =>
      submitToQoj({
        config: { contestUrl: "https://qoj.ac/contest/1412", cookie: "__Host-UOJSESSID=sess_back" },
        ranklistProblems,
        problem: "G",
        language: "cpp",
        code: "int main(){}",
        retryDelaysMs: [],
        transport: async (url, opts) => {
          if (url.includes("/problem/7752") && opts.method === "GET") {
            return { status: 200, headers: {}, setCookies: [], location: "", body: nestedProblemHtml };
          }
          if (url.includes("/submissions") && opts.method === "GET") {
            return { status: 200, headers: {}, setCookies: [], location: "", body: "<table></table>" };
          }
          if (url === "https://qoj.ac/contest/1412/problem/7752" && opts.method === "POST") {
            return {
              status: 302,
              headers: { location: "http://qoj.ac/contest/1412/problem/7752" },
              setCookies: [],
              location: "http://qoj.ac/contest/1412/problem/7752",
              body: "",
            };
          }
          throw new Error(`unexpected URL: ${url}`);
        },
      }),
    /未创建新提交并跳转回了原页面/,
  );
});

test("真实系统 curl 二进制端到端验证：multipart POST、手动 302 重定向与 Set-Cookie 提取", async (t) => {
  const curlPath = findCurl();
  if (!curlPath) {
    t.skip("当前环境未找到 curl 可执行文件");
    return;
  }

  let receivedBody = "";
  let receivedCookie = "";
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      receivedBody = Buffer.concat(chunks).toString("utf8");
      receivedCookie = req.headers.cookie || "";
      res.writeHead(302, {
        Location: "//qoj.ac/submissions",
        "Set-Cookie": ["new_tok=ok123; Path=/; HttpOnly"],
      });
      res.end("");
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const mp = buildMultipartBody([
      { name: "_token", value: "csrf_real_curl_99" },
      {
        name: "answer_answer_editor",
        value: '#include <iostream>\n// 中文注释 & "quotes" ; @file\nint main() { return 0; }\n',
      },
    ]);
    const res = await sendHttpRequest(`${baseUrl}/contest/1412/problem/7752`, {
      method: "POST",
      followRedirects: false,
      curlPath,
      cookie: "__Host-UOJSESSID=win_real_sess; cf_clearance=win_cf",
      contentType: mp.contentType,
      bodyBuffer: mp.body,
      timeoutMs: 10_000,
    });

    assert.equal(res.via, "curl");
    assert.equal(res.status, 302);
    assert.equal(res.location, "//qoj.ac/submissions");
    assert.deepEqual(res.setCookies, ["new_tok=ok123; Path=/; HttpOnly"]);
    assert.equal(receivedCookie, "__Host-UOJSESSID=win_real_sess; cf_clearance=win_cf");
    assert.ok(receivedBody.includes("csrf_real_curl_99"));
    assert.ok(receivedBody.includes('// 中文注释 & "quotes" ; @file'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});


