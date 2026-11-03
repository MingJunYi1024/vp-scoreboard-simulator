import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Store, normalizeCookie } from "../lib/store.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vp-sim-"));
  fs.copyFileSync(path.join(ROOT, "icpc2025xi_an.srk.json"), path.join(dir, "sample.srk.json"));
  const store = new Store(dir).init();
  return { dir, store };
}

test("首次开始 VP 会写入开始时间且不会变成 0", () => {
  const { dir, store } = makeStore();
  try {
    assert.equal(store.session.clock.firstStartedAt, null);
    const now = Date.now();
    store.start(now);
    assert.equal(store.session.clock.status, "running");
    assert.equal(store.session.clock.firstStartedAt, now);
    assert.equal(store.session.settings.qoj.startAtMs, now);
    const reloaded = new Store(dir).init();
    assert.equal(reloaded.session.clock.firstStartedAt, now);
    assert.equal(reloaded.session.settings.qoj.startAtMs, now);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("准备阶段拖动时间轴只是预览，点击开始后才确定起点", () => {
  const { dir, store } = makeStore();
  try {
    const now = Date.now();
    store.seek(2 * 3600 * 1000, now);
    assert.equal(store.session.clock.status, "paused");
    assert.equal(store.session.clock.firstStartedAt, null);
    assert.equal(store.session.settings.qoj.startAtMs, null);
    store.start(now + 1000);
    assert.equal(store.session.clock.status, "running");
    assert.equal(store.session.clock.anchorElapsedMs, 2 * 3600 * 1000);
    assert.equal(store.session.settings.qoj.startAtMs, now + 1000 - 2 * 3600 * 1000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("时钟锚点持久化并能在重启后继续走", () => {
  const { dir, store } = makeStore();
  try {
    const now = Date.now();
    store.start(now - 2000);
    store.session.clock.anchorWallMs = now - 2000;
    store.session.clock.anchorElapsedMs = 0;
    store.saveSession(true);
    const reloaded = new Store(dir).init();
    const elapsed = reloaded.getElapsed(Date.now());
    assert.ok(elapsed >= 1900, `elapsed=${elapsed}`);
    assert.equal(reloaded.session.clock.status, "running");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CF 网页模式默认值，且保存 cURL 时自动提取配置", () => {
  const { dir, store } = makeStore();
  try {
    assert.equal(store.session.settings.codeforces.mode, "html");
    assert.equal(store.session.settings.codeforces.pollSeconds, 4);
    store.updateSettings({
      codeforces: {
        mode: "html",
        enabled: true,
        handles: "alice",
        contestUrl: `curl 'https://codeforces.com/group/db/contest/717442/status' \\
          -H 'cookie: JSESSIONID=abc; 39ce7=def;' \\
          -H 'user-agent: Mozilla/5.0 Test'`,
      },
    });
    const cf = store.session.settings.codeforces;
    assert.equal(cf.contestUrl, "https://codeforces.com/group/db/contest/717442/status");
    assert.match(cf.cookie, /JSESSIONID=abc/);
    assert.match(cf.cookie, /39ce7=def/);
    assert.equal(cf.userAgent, "Mozilla/5.0 Test");

    // 当 contestUrl 已存在时，单独在 Cookie 框粘贴新版 -b cURL 仍能提取完整多段 Cookie 并更新 UA
    store.updateSettings({
      codeforces: {
        contestUrl: "https://codeforces.com/gym/728536",
        cookie: `curl --url 'https://codeforces.com/gym/728536' \\\n  -H 'User-Agent: Mozilla/5.0 Edg/156.0' \\\n  -b 'JSESSIONID=s1; 39ce7=t2; cf_clearance=c3'`,
      },
    });
    assert.equal(store.session.settings.codeforces.contestUrl, "https://codeforces.com/gym/728536");
    assert.equal(
      store.session.settings.codeforces.cookie,
      "JSESSIONID=s1; 39ce7=t2; cf_clearance=c3",
    );
    assert.equal(store.session.settings.codeforces.userAgent, "Mozilla/5.0 Edg/156.0");

    // 粘贴 Service Worker 无 Cookie 的 cURL 时立即拒绝并提示选择带齿轮 ⚙️ 的请求
    assert.throws(
      () =>
        store.updateSettings({
          codeforces: {
            cookie: `curl --url 'https://codeforces.com/gym/728536' \\\n  -H 'User-Agent: Mozilla/5.0 Edg/156.0'`,
          },
        }),
      /service worker/i,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("QOJ 裸 Session token 会规范化为新版 __Host-UOJSESSID", () => {
  assert.equal(
    normalizeCookie("abcdefghijklmnopqrstuvwx"),
    "__Host-UOJSESSID=abcdefghijklmnopqrstuvwx",
  );
  assert.equal(
    normalizeCookie("__Host-UOJSESSID=abc123; cf_clearance=xyz"),
    "__Host-UOJSESSID=abc123; cf_clearance=xyz",
  );
});

test("删除自动检测提交会写入忽略列表", () => {
  const { dir, store } = makeStore();
  try {
    const added = store.addSubmission({
      source: "qoj",
      externalKey: "qoj:42",
      problem: "A",
      problemIndex: 0,
      verdict: "AC",
      accepted: true,
      contestTimeMs: 1000,
    });
    assert.equal(store.session.submissions.length, 1);
    const removed = store.deleteSubmission(added.id);
    assert.equal(removed.id, added.id);
    assert.equal(store.session.submissions.length, 0);
    assert.ok(store.session.ignoredExternalKeys.includes("qoj:42"));
    store.clearIgnored();
    assert.equal(store.session.ignoredExternalKeys.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("重置会保留队伍和配置，并清空提交", () => {
  const { dir, store } = makeStore();
  try {
    store.setTeam({ name: "测试队", organization: "测试大学" });
    store.updateSettings({ freezeMode: "all" });
    store.addSubmission({
      source: "manual",
      problem: "A",
      problemIndex: 0,
      verdict: "AC",
      accepted: true,
      contestTimeMs: 0,
    });
    store.reset();
    assert.equal(store.session.team.name, "测试队");
    assert.equal(store.session.settings.freezeMode, "all");
    assert.equal(store.session.submissions.length, 0);
    assert.equal(store.getPhase(), "ready");
    assert.ok(fs.readdirSync(path.join(dir, "data", "backups")).some((name) => name.endsWith(".json")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("奖牌设置会规范化并在重启后保留", () => {
  const { dir, store } = makeStore();
  try {
    assert.equal(store.session.settings.medals.enabled, true);
    assert.equal(store.session.settings.medals.goldPct, 10);
    assert.equal(store.session.settings.medals.officialOnly, true);
    store.updateSettings({
      medals: { enabled: true, goldPct: 12, silverPct: 25, bronzePct: 150, officialOnly: false },
    });
    assert.deepEqual(store.session.settings.medals, {
      enabled: true,
      goldPct: 12,
      silverPct: 25,
      bronzePct: 100,
      officialOnly: false,
    });
    store.saveSession(true);
    const reloaded = new Store(dir).init();
    assert.deepEqual(reloaded.session.settings.medals, store.session.settings.medals);
    assert.deepEqual(reloaded.getPublicSettings().medals, store.session.settings.medals);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("导入另一场榜单会清空旧比赛链接并关闭检测，但保留 Handle 与 Cookie", () => {
  const { dir, store } = makeStore();
  try {
    store.updateSettings({
      codeforces: {
        enabled: true,
        contestUrl: "https://codeforces.com/group/db/contest/717442",
        handles: "alice",
        cookie: "JSESSIONID=abc",
      },
      qoj: {
        enabled: true,
        contestUrl: "https://qoj.ac/contest/3945",
        username: "alice",
        cookie: "UOJSESSID=abcdefghijklmnop",
        submissionsUrl: "https://qoj.ac/submissions?user_id=1",
        userId: "1",
      },
    });
    store.replaceRanklist(store.ranklist);
    const cf = store.session.settings.codeforces;
    const qoj = store.session.settings.qoj;
    assert.equal(cf.enabled, false);
    assert.equal(cf.contestUrl, "");
    assert.equal(cf.handles, "alice");
    assert.equal(cf.cookie, "JSESSIONID=abc");
    assert.equal(qoj.enabled, false);
    assert.equal(qoj.contestUrl, "");
    assert.equal(qoj.submissionsUrl, "");
    assert.equal(qoj.userId, "");
    assert.equal(qoj.startAtMs, null);
    assert.equal(qoj.username, "alice");
    assert.match(qoj.cookie, /UOJSESSID/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
