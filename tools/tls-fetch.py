#!/usr/bin/env python3
"""
TLS + HTTP/2 browser-impersonating HTTP worker powered by curl_cffi.

Reads newline-delimited JSON request objects from stdin and writes
newline-delimited JSON response objects to stdout.
Used automatically by lib/tls-client.js when target platforms (such as
Codeforces) reject standard curl / Node fetch TLS fingerprints with
Cloudflare "HTTP 403 / Just a moment...".
"""

from __future__ import annotations

import base64
import json
import sys
from curl_cffi import requests as cffi_requests


def _extract_set_cookies(resp) -> list[str]:
    headers = getattr(resp, "headers", None)
    if headers is None:
        return []
    if hasattr(headers, "get_list"):
        try:
            return [str(v) for v in headers.get_list("set-cookie") if v]
        except Exception:
            pass
    if hasattr(headers, "multi_items"):
        try:
            return [
                str(v)
                for k, v in headers.multi_items()
                if str(k).lower() == "set-cookie" and v
            ]
        except Exception:
            pass
    val = headers.get("set-cookie")
    return [str(val)] if val else []


def _parse_cookie_dict(raw_cookie: str) -> dict[str, str]:
    jar: dict[str, str] = {}
    if not raw_cookie:
        return jar
    for part in str(raw_cookie).split(";"):
        item = part.strip()
        eq = item.find("=")
        if eq <= 0:
            continue
        key = item[:eq].strip()
        val = item[eq + 1 :].strip()
        if key:
            jar[key] = val
    return jar


def main() -> None:
    sessions: dict[str, cffi_requests.Session] = {}

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            if req.get("cmd") == "ping":
                sys.stdout.write(json.dumps({"id": req_id, "ok": True, "pong": True}) + "\n")
                sys.stdout.flush()
                continue

            url = str(req["url"])
            method = str(req.get("method") or "GET").upper()
            impersonate = str(req.get("impersonate") or "chrome")
            follow_redirects = bool(req.get("followRedirects", True))
            timeout_sec = max(5, int(req.get("timeoutSec") or 25))

            sess = sessions.get(impersonate)
            if sess is None:
                sess = cffi_requests.Session(impersonate=impersonate)
                sessions[impersonate] = sess
            sess.cookies.clear()

            in_headers = req.get("headers") or {}
            req_headers: dict[str, str] = {}
            raw_cookie = ""
            force_ua = bool(req.get("forceUserAgent", False))

            for k, v in in_headers.items():
                if v is None or v == "":
                    continue
                low = str(k).lower()
                if low == "cookie":
                    raw_cookie = str(v)
                elif low == "user-agent":
                    if force_ua:
                        req_headers["User-Agent"] = str(v)
                elif low.startswith("sec-ch-ua") and not force_ua:
                    # Keep curl_cffi's built-in Client Hints aligned with its TLS profile
                    continue
                else:
                    req_headers[str(k)] = str(v)

            if raw_cookie:
                req_headers["Cookie"] = raw_cookie

            body_b64 = req.get("bodyBase64")
            body_bytes = base64.b64decode(body_b64) if body_b64 else None
            proxy_url = req.get("proxy") or None
            proxy_fallback = bool(req.get("proxyFallback", False))
            proxy_fallback_used = False

            try:
                resp = sess.request(
                    method=method,
                    url=url,
                    headers=req_headers,
                    data=body_bytes,
                    allow_redirects=follow_redirects,
                    timeout=timeout_sec,
                    proxy=proxy_url,
                )
            except Exception as first_exc:
                err_txt = f"{type(first_exc).__name__}: {first_exc}".lower()
                is_proxy_conn_err = (
                    "proxy" in err_txt
                    or "could not resolve proxy" in err_txt
                    or "failed to connect" in err_txt
                    or "curl: (5)" in err_txt
                    or "curl: (7)" in err_txt
                )
                if proxy_url and proxy_fallback and is_proxy_conn_err:
                    proxy_fallback_used = True
                    resp = sess.request(
                        method=method,
                        url=url,
                        headers=req_headers,
                        data=body_bytes,
                        allow_redirects=follow_redirects,
                        timeout=timeout_sec,
                        proxy=None,
                    )
                else:
                    raise

            set_cookies: list[str] = []
            for hist in getattr(resp, "history", None) or []:
                set_cookies.extend(_extract_set_cookies(hist))
            set_cookies.extend(_extract_set_cookies(resp))

            resp_headers = {str(k).lower(): str(v) for k, v in resp.headers.items()}
            out = {
                "id": req_id,
                "ok": True,
                "status": int(resp.status_code),
                "finalUrl": str(resp.url or url),
                "location": resp_headers.get("location", ""),
                "headers": resp_headers,
                "setCookies": set_cookies,
                "bodyBase64": base64.b64encode(resp.content).decode("ascii"),
                "via": f"curl_cffi({impersonate})",
                "proxyFallbackUsed": proxy_fallback_used,
            }
        except Exception as exc:
            out = {
                "id": req_id,
                "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
            }

        sys.stdout.write(json.dumps(out, ensure_ascii=True) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
