import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  isLoopbackOrLocalHost,
  markAutoProxyUnreachable,
  resolveSystemProxyForUrl,
} from "./win-proxy.js";

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), "..");
const WORKER_SCRIPT_PATH = path.join(ROOT, "tools", "tls-fetch.py");

// 记录已知需要浏览器级 TLS 指纹伪装的域名（如 codeforces.com），避免每次先走一次必败的普通 curl。
const tlsImpersonatedHosts = new Set(["codeforces.com"]);

let cachedRunnerPromise = null;
let lastFailedProbeAt = 0;
let winVenvInstallAttempted = false;
let wslVenvInstallAttempted = false;
let activeWorker = null;
let nextRequestId = 1;
let cachedWorkerB64 = null;

function getWorkerBootstrapCode() {
  if (!cachedWorkerB64) {
    if (!fs.existsSync(WORKER_SCRIPT_PATH)) return null;
    try {
      const src = fs.readFileSync(WORKER_SCRIPT_PATH, "utf8");
      cachedWorkerB64 = Buffer.from(src, "utf8").toString("base64");
    } catch {
      return null;
    }
  }
  return `import base64; exec(compile(base64.b64decode('${cachedWorkerB64}'), 'tls-fetch.py', 'exec'))`;
}

export function hostPrefersTlsClient(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    for (const domain of tlsImpersonatedHosts) {
      if (host === domain || host.endsWith(`.${domain}`)) return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export function markHostRequiresTlsClient(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host) tlsImpersonatedHosts.add(host);
  } catch {
    // ignore
  }
}

async function probeCommand(cmd, args, timeoutMs = 6000) {
  try {
    const { stdout } = await execFileAsync(cmd, args, {
      encoding: "utf8",
      windowsHide: true,
      timeout: timeoutMs,
    });
    return { ok: true, stdout: String(stdout || "").trim() };
  } catch {
    return { ok: false, stdout: "" };
  }
}

function findWslExecutable() {
  if (process.platform !== "win32") return null;
  const sysWsl = "C:\\Windows\\System32\\wsl.exe";
  if (fs.existsSync(sysWsl)) return sysWsl;
  return "wsl.exe";
}

async function discoverTlsRunner() {
  if (process.env.VP_DISABLE_TLS_CLIENT === "1") return null;

  const bootstrap = getWorkerBootstrapCode();
  if (!bootstrap) return null;

  // 1. 显式指定的 Python 解释器
  if (process.env.VP_TLS_PYTHON) {
    const check = await probeCommand(process.env.VP_TLS_PYTHON, ["-c", "import curl_cffi; print('OK')"]);
    if (check.ok && check.stdout.includes("OK")) {
      return {
        cmd: process.env.VP_TLS_PYTHON,
        args: ["-u", "-c", bootstrap],
        label: "native-env-curl_cffi",
        isWsl: false,
      };
    }
  }

  // 2. 当前系统原生 Python（Linux / WSL / macOS / 已安装 curl_cffi 的 Windows Python）
  const winVenvDir = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "vp-simulator",
    "cffi-venv",
  );
  const winVenvPython = path.join(winVenvDir, "Scripts", "python.exe");
  const winAltVenvPython = path.join(
    os.homedir(),
    ".local",
    "share",
    "vp-simulator",
    "cffi-venv",
    "Scripts",
    "python.exe",
  );

  const nativeCandidates =
    process.platform === "win32"
      ? [
          [winVenvPython, []],
          [winAltVenvPython, []],
          ["python", []],
          ["py", ["-3"]],
        ]
      : [
          [
            path.join(
              process.env.HOME || os.homedir(),
              ".local/share/vp-simulator/cffi-venv/bin/python",
            ),
            [],
          ],
          ["python3", []],
          ["python", []],
        ];

  for (const [bin, prefixArgs] of nativeCandidates) {
    if (!bin) continue;
    if ((bin.includes("/") || bin.includes("\\")) && !fs.existsSync(bin)) continue;
    const check = await probeCommand(bin, [...prefixArgs, "-c", "import curl_cffi; print('OK')"]);
    if (check.ok && check.stdout.includes("OK")) {
      return {
        cmd: bin,
        args: [...prefixArgs, "-u", "-c", bootstrap],
        label: "native-curl_cffi",
        isWsl: false,
      };
    }
  }

  // 2.5 纯 Windows 下若已安装原生 Python3（排除 WindowsApps 商店占位程序），最多尝试一次自动在本地用户目录隔离初始化 cffi-venv
  if (process.platform === "win32" && !winVenvInstallAttempted) {
    winVenvInstallAttempted = true;
    for (const [bin, prefixArgs] of [
      ["python", []],
      ["py", ["-3"]],
    ]) {
      const pyCheck = await probeCommand(
        bin,
        [
          ...prefixArgs,
          "-c",
          "import sys, venv; print('PY3_OK' if sys.version_info[0] >= 3 and 'windowsapps' not in (sys.executable or '').lower() else 'NO')",
        ],
        4000,
      );
      if (!pyCheck.ok || !pyCheck.stdout.includes("PY3_OK")) continue;
      try {
        fs.mkdirSync(path.dirname(winVenvDir), { recursive: true });
      } catch {
        // ignore
      }
      if (!fs.existsSync(winVenvPython)) {
        await probeCommand(bin, [...prefixArgs, "-m", "venv", winVenvDir], 15_000);
      }
      if (fs.existsSync(winVenvPython)) {
        const sysProxy = await resolveSystemProxyForUrl("https://pypi.org/simple/");
        const proxyArgs = sysProxy.proxyUrl ? ["--proxy", sysProxy.proxyUrl] : [];
        let pipRes = await probeCommand(
          winVenvPython,
          [
            "-m",
            "pip",
            "install",
            "-q",
            "--disable-pip-version-check",
            "--retries",
            "1",
            "--timeout",
            "6",
            ...proxyArgs,
            "curl_cffi",
          ],
          15_000,
        );
        if (!pipRes.ok) {
          pipRes = await probeCommand(
            winVenvPython,
            [
              "-m",
              "pip",
              "install",
              "-q",
              "--disable-pip-version-check",
              "--retries",
              "1",
              "--timeout",
              "6",
              "-i",
              "https://pypi.tuna.tsinghua.edu.cn/simple",
              "curl_cffi",
            ],
            15_000,
          );
        }
        const verify = await probeCommand(
          winVenvPython,
          ["-c", "import curl_cffi; print('OK')"],
          5000,
        );
        if (verify.ok && verify.stdout.includes("OK")) {
          return {
            cmd: winVenvPython,
            args: ["-u", "-c", bootstrap],
            label: "win-venv-curl_cffi",
            isWsl: false,
          };
        }
      }
      break;
    }
  }

  // 3. Windows 下自动桥接 WSL2 Ubuntu 中的 curl_cffi 环境
  const wslExe = findWslExecutable();
  if (wslExe) {
    const checkExisting = await probeCommand(
      wslExe,
      [
        "-e",
        "sh",
        "-c",
        'printf "__WSL_OK__\\n"; for p in "$HOME/.local/share/vp-simulator/cffi-venv/bin/python" python3; do ' +
          'if command -v "$p" >/dev/null 2>&1 || [ -x "$p" ]; then ' +
          'if "$p" -c "import curl_cffi" >/dev/null 2>&1; then printf "%s" "$p"; exit 0; fi; ' +
          "fi; done; exit 1",
      ],
      6000,
    );
    if (checkExisting.ok && checkExisting.stdout) {
      const pyPath = checkExisting.stdout.split(/\r?\n/).pop().trim();
      if (pyPath && pyPath !== "__WSL_OK__") {
        return {
          cmd: wslExe,
          args: ["-e", pyPath, "-u", "-c", bootstrap],
          label: "wsl-curl_cffi",
          isWsl: true,
        };
      }
    }

    // 仅当 WSL 确实存在可用的 Linux shell 时才尝试自动初始化一次 venv（纯 Windows 无 WSL 时直接跳过）
    if (!wslVenvInstallAttempted && checkExisting.stdout && checkExisting.stdout.includes("__WSL_OK__")) {
      wslVenvInstallAttempted = true;
      const autoProvision = await probeCommand(
        wslExe,
        [
          "-e",
          "sh",
          "-c",
          'VENV="$HOME/.local/share/vp-simulator/cffi-venv"; ' +
            'mkdir -p "$HOME/.local/share/vp-simulator" && ' +
            'python3 -m venv "$VENV" >/dev/null 2>&1 && ' +
            '"$VENV/bin/pip" install -q --disable-pip-version-check --retries 1 --timeout 8 curl_cffi >/dev/null 2>&1 && ' +
            '"$VENV/bin/python" -c "import curl_cffi" >/dev/null 2>&1 && ' +
            'printf "%s" "$VENV/bin/python"',
        ],
        20_000,
      );
      if (autoProvision.ok && autoProvision.stdout) {
        const pyPath = autoProvision.stdout.split(/\r?\n/).pop().trim();
        return {
          cmd: wslExe,
          args: ["-e", pyPath, "-u", "-c", bootstrap],
          label: "wsl-curl_cffi",
          isWsl: true,
        };
      }
    }
  }

  return null;
}

export async function getTlsRunner() {
  if (!cachedRunnerPromise) {
    if (lastFailedProbeAt && Date.now() - lastFailedProbeAt < 60_000) {
      return null;
    }
    cachedRunnerPromise = discoverTlsRunner()
      .then((runner) => {
        if (!runner) {
          lastFailedProbeAt = Date.now();
          cachedRunnerPromise = null;
        } else {
          lastFailedProbeAt = 0;
        }
        return runner;
      })
      .catch(() => {
        lastFailedProbeAt = Date.now();
        cachedRunnerPromise = null;
        return null;
      });
  }
  return cachedRunnerPromise;
}

function setWorkerRef(worker, active) {
  if (!worker?.child) return;
  if (active) {
    worker.child.ref?.();
    worker.child.stdout?.ref?.();
    worker.child.stderr?.ref?.();
  } else {
    worker.child.unref?.();
    worker.child.stdout?.unref?.();
    worker.child.stderr?.unref?.();
    worker.child.stdin?.unref?.();
  }
}

function ensureWorker(runner) {
  if (activeWorker && !activeWorker.closed) return activeWorker;

  const child = spawn(runner.cmd, runner.args, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const worker = {
    child,
    closed: false,
    buffer: "",
    pending: new Map(),
  };

  const failAll = (reason) => {
    worker.closed = true;
    if (activeWorker === worker) activeWorker = null;
    for (const [, entry] of worker.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    worker.pending.clear();
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    worker.buffer += chunk;
    let nl;
    while ((nl = worker.buffer.indexOf("\n")) >= 0) {
      const line = worker.buffer.slice(0, nl).trim();
      worker.buffer = worker.buffer.slice(nl + 1);
      if (!line || !line.startsWith("{")) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const entry = worker.pending.get(msg.id);
      if (!entry) continue;
      worker.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (worker.pending.size === 0) setWorkerRef(worker, false);
      if (msg.ok) {
        entry.resolve(msg);
      } else {
        entry.reject(new Error(msg.error || "TLS 客户端请求失败"));
      }
    }
  });

  let stderrTail = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-1000);
  });

  child.on("error", (err) => {
    failAll(`TLS 客户端启动失败：${err.message}`);
  });
  child.on("close", (code) => {
    failAll(`TLS 客户端进程退出（code=${code ?? "?"}）${stderrTail ? `：${stderrTail.trim()}` : ""}`);
  });

  setWorkerRef(worker, false);
  activeWorker = worker;
  return worker;
}

export function closeTlsClient() {
  if (activeWorker && !activeWorker.closed) {
    try {
      activeWorker.child.kill();
    } catch {
      // ignore
    }
    activeWorker.closed = true;
    activeWorker = null;
  }
}

/**
 * 使用具备真实浏览器 TLS / HTTP2 指纹的 curl_cffi 通道发送请求。
 * 若当前环境无可用 curl_cffi（也无 WSL2），返回 null 以便上层降级或给出清晰提示。
 */
export async function requestWithTlsClient(url, options = {}) {
  const runner = await getTlsRunner();
  if (!runner) return null;

  let targetHost = "";
  try {
    targetHost = new URL(url).hostname;
  } catch {
    // ignore
  }
  if (runner.isWsl && isLoopbackOrLocalHost(targetHost)) {
    return null;
  }

  let proxyUrl = options.proxy || null;
  let proxyFallback = false;
  if (!proxyUrl && !runner.isWsl && !options.noSystemProxy) {
    const sysProxy = await resolveSystemProxyForUrl(url);
    if (sysProxy.proxyUrl) {
      proxyUrl = sysProxy.proxyUrl;
      proxyFallback = sysProxy.autoDetected;
    }
  }

  const worker = ensureWorker(runner);
  const id = nextRequestId++;
  const timeoutMs = Math.max(5_000, Number(options.timeoutMs) || 25_000);

  const headers = {};
  if (options.accept) headers.Accept = options.accept;
  if (options.acceptLanguage) headers["Accept-Language"] = options.acceptLanguage;
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.referer) headers.Referer = options.referer;
  if (options.origin) headers.Origin = options.origin;
  if (options.contentType) headers["Content-Type"] = options.contentType;
  if (options.userAgent) headers["User-Agent"] = options.userAgent;
  if (options.extraHeaders && typeof options.extraHeaders === "object") {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      if (v != null && v !== "") headers[k] = String(v);
    }
  }

  const payload = {
    id,
    url,
    method: String(options.method || "GET").toUpperCase(),
    followRedirects: options.followRedirects !== false,
    timeoutSec: Math.max(5, Math.ceil(timeoutMs / 1000)),
    impersonate: options.impersonate || "chrome",
    forceUserAgent: Boolean(options.forceUserAgent),
    proxy: proxyUrl,
    proxyFallback,
    headers,
    bodyBase64: options.bodyBuffer
      ? Buffer.from(options.bodyBuffer).toString("base64")
      : null,
  };

  const raw = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.pending.delete(id);
      if (worker.pending.size === 0) setWorkerRef(worker, false);
      reject(new Error(`TLS 请求超时（>${Math.ceil(timeoutMs / 1000)}s）`));
    }, timeoutMs + 5_000);

    worker.pending.set(id, { resolve, reject, timer });
    setWorkerRef(worker, true);

    try {
      worker.child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch (err) {
      worker.pending.delete(id);
      clearTimeout(timer);
      if (worker.pending.size === 0) setWorkerRef(worker, false);
      reject(err);
    }
  });

  if (raw.proxyFallbackUsed && proxyUrl && proxyFallback) {
    markAutoProxyUnreachable(proxyUrl);
  }

  const bodyBuf = raw.bodyBase64 ? Buffer.from(raw.bodyBase64, "base64") : Buffer.alloc(0);
  return {
    status: raw.status || 0,
    headers: raw.headers || {},
    location: raw.location || "",
    setCookies: Array.isArray(raw.setCookies) ? raw.setCookies : [],
    body: bodyBuf.toString("utf8"),
    finalUrl: raw.finalUrl || url,
    via: raw.via || runner.label,
  };
}
