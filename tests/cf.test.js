import test from "node:test";
import assert from "node:assert/strict";

import { buildSignedUrl, parseHandles } from "../lib/detectors/codeforces.js";
import { mapProblem, parseProblemMap, safeExternalKey } from "../lib/detectors/util.js";

test("CF handle 解析", () => {
  assert.deepEqual(parseHandles(" Alice, bob; carol\nAlice "), ["Alice", "bob", "carol"]);
  assert.deepEqual(parseHandles(""), []);
});

test("CF 私有团体 API 请求包含 groupCode、apiKey、time、apiSig", () => {
  const url = buildSignedUrl(
    "contest.status",
    { contestId: 123456, groupCode: "AbCdEf", handle: "alice", from: 1, count: 1000 },
    "key123",
    "secret456",
  );
  const parsed = new URL(url);
  assert.equal(parsed.origin, "https://codeforces.com");
  assert.equal(parsed.pathname, "/api/contest.status");
  assert.equal(parsed.searchParams.get("contestId"), "123456");
  assert.equal(parsed.searchParams.get("groupCode"), "AbCdEf");
  assert.equal(parsed.searchParams.get("handle"), "alice");
  assert.equal(parsed.searchParams.get("apiKey"), "key123");
  assert.match(parsed.searchParams.get("apiSig") || "", /^\d{6}[0-9a-f]{128}$/);
  assert.ok(Number(parsed.searchParams.get("time")) > 1_600_000_000);
});

test("CF 无密钥时生成匿名 API 请求", () => {
  const url = buildSignedUrl("contest.status", { contestId: 1, handle: "a" }, "", "");
  assert.doesNotMatch(url, /apiSig/);
  assert.doesNotMatch(url, /apiKey/);
});

test("题号映射支持 CF 的 B1/B2", () => {
  const problems = [
    { alias: "A", title: "A" },
    { alias: "B", title: "B" },
    { alias: "C", title: "C" },
  ];
  const custom = parseProblemMap("B1=C\nA2=A");
  assert.deepEqual(mapProblem("B1", custom, problems), { alias: "C", index: 2 });
  assert.deepEqual(mapProblem("B2", custom, problems), { alias: "B", index: 1 });
  assert.deepEqual(mapProblem("A1", custom, problems), { alias: "A", index: 0 });
  assert.deepEqual(mapProblem("C", custom, problems), { alias: "C", index: 2 });
  assert.equal(mapProblem("D", custom, problems), null);
  assert.equal(safeExternalKey("cf", 123), "cf:123");
});
