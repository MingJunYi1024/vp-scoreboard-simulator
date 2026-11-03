export function parseProblemMap(raw) {
  const map = new Map();
  const text = String(raw || "").trim();
  if (!text) return map;
  if (text.startsWith("{")) {
    try {
      const obj = JSON.parse(text);
      for (const [key, value] of Object.entries(obj)) {
        map.set(String(key).trim().toUpperCase(), String(value).trim().toUpperCase());
      }
      return map;
    } catch {
      // 继续按行解析
    }
  }
  for (const line of text.split(/[\n,，;；]+/)) {
    const m = line.trim().match(/^([^=:：]+)\s*[=:：]\s*(.+)$/);
    if (!m) continue;
    map.set(m[1].trim().toUpperCase(), m[2].trim().toUpperCase());
  }
  return map;
}

export function mapProblem(rawAlias, problemMap, problems, extra = new Map()) {
  const raw = String(rawAlias ?? "").trim();
  if (!raw) return null;
  const upper = raw.toUpperCase().replace(/^#/, "");
  if (extra.has(upper)) {
    const alias = extra.get(upper);
    const index = problems.findIndex((p) => p.alias === alias);
    if (index >= 0) return { alias, index };
  }
  if (problemMap.has(upper)) {
    const alias = problemMap.get(upper);
    const index = problems.findIndex((p) => p.alias === alias);
    if (index >= 0) return { alias, index };
  }
  let index = problems.findIndex((p) => p.alias === upper);
  if (index >= 0) return { alias: problems[index].alias, index };
  const base = upper.replace(/\d+$/, "");
  index = problems.findIndex((p) => p.alias === base);
  if (index >= 0) return { alias: problems[index].alias, index };
  // 有些平台题号形如 A1/A2，榜单里只有 A。
  index = problems.findIndex((p) => upper.startsWith(p.alias) && /^\d+$/.test(upper.slice(p.alias.length)));
  if (index >= 0) return { alias: problems[index].alias, index };
  return null;
}

export function safeExternalKey(source, externalId) {
  if (externalId == null || externalId === "") return "";
  return `${source}:${String(externalId)}`;
}

export function errorMessage(error) {
  if (!error) return "未知错误";
  const cause = error.cause?.code || error.cause?.message;
  return cause ? `${error.message}（${cause}）` : error.message || String(error);
}

export async function fetchWithTimeout(url, options, timeoutMs = 20_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
