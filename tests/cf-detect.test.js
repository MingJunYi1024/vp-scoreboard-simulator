import test from "node:test";
import assert from "node:assert/strict";

import { fetchCodeforces } from "../lib/detectors/codeforces.js";

const problems = [
  { alias: "A", title: "A" },
  { alias: "B", title: "B" },
  { alias: "C", title: "C" },
];

test("CF 私有团体提交解析、去重、权限与映射", async () => {
  const now = Date.now();
  const startAtMs = now - 60 * 60 * 1000;
  const apiSubs = [
    {
      id: 11,
      creationTimeSeconds: Math.floor((startAtMs + 5 * 60 * 1000) / 1000),
      relativeTimeSeconds: 300,
      problem: { index: "A", name: "Problem A" },
      author: { members: [{ handle: "Alice" }], participantType: "CONTESTANT" },
      verdict: "OK",
      programmingLanguage: "GNU C++20",
    },
    {
      id: 12,
      creationTimeSeconds: Math.floor((startAtMs + 20 * 60 * 1000) / 1000),
      relativeTimeSeconds: 1200,
      problem: { index: "B1", name: "Problem B" },
      author: { members: [{ handle: "Alice" }], participantType: "CONTESTANT" },
      verdict: "WRONG_ANSWER",
      programmingLanguage: "GNU C++20",
    },
    {
      id: 13,
      creationTimeSeconds: Math.floor((startAtMs - 10 * 60 * 1000) / 1000),
      relativeTimeSeconds: 0,
      problem: { index: "C", name: "Problem C" },
      author: { members: [{ handle: "Alice" }], participantType: "CONTESTANT" },
      verdict: "OK",
    },
    {
      id: 14,
      creationTimeSeconds: Math.floor((startAtMs + 30 * 60 * 1000) / 1000),
      relativeTimeSeconds: 1800,
      problem: { index: "A", name: "Problem A" },
      author: { members: [{ handle: "Alice" }], participantType: "MANAGER" },
      verdict: "OK",
    },
  ];

  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  globalThis.fetch = async (url) => {
    requestedUrl = String(url);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: "OK", result: apiSubs }),
    };
  };
  try {
    const result = await fetchCodeforces(
      {
        contestId: "999",
        groupCode: "grp",
        handles: "Alice",
        apiKey: "k",
        apiSecret: "s",
        problemMap: "B1=B",
        asManager: false,
      },
      { startAtMs, durationMs: 5 * 3600 * 1000, problems },
    );
    assert.match(requestedUrl, /groupCode=grp/);
    assert.equal(result.submissions.length, 2);
    const accepted = result.submissions.find((s) => s.externalId === "11");
    assert.equal(accepted.problem, "A");
    assert.equal(accepted.verdict, "AC");
    assert.equal(accepted.contestTimeMs, 300000);
    assert.equal(accepted.author, undefined);
    const wrong = result.submissions.find((s) => s.externalId === "12");
    assert.equal(wrong.problem, "B");
    assert.equal(wrong.verdict, "WA");
    assert.equal(wrong.pending, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("CF API 错误会转换成可读错误", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        status: "FAILED",
        comment: "You have no rights to view this contest",
      }),
  });
  try {
    await assert.rejects(
      fetchCodeforces(
        {
          contestId: "1",
          groupCode: "g",
          handles: "a",
          apiKey: "k",
          apiSecret: "s",
        },
        {
          startAtMs: Date.now() - 1000,
          durationMs: 5 * 3600 * 1000,
          problems,
        },
      ),
      /no rights/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
