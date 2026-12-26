#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Persistent :99 human-like control daemon on 127.0.0.1:18767.

Keeps a resident X11/XTEST connection + persistent Python process in WSL so the
Windows workbench never needs `wsl.exe` cold starts for session switching or
typing. All actions are serialized by a single lock.

Endpoints:
  GET  /health
  GET  /status
  GET  /desktop   -> WSL clock + openbox window list (for XINGYU View top bar)
  POST /activate  {"id": "0x..."} -> switch/focus a :99 window
  POST /launch    {"app": "chrome|claude|terminal|files"} -> focus or launch app on :99
  POST /select  {"title":..., "index":0, "uuid":...}
  POST /new     {}
  POST /type    {"text":"...", "baseDelay":38, "autoSend":true, "clickInput":true}
"""
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import x99_human_core as core

PORT = int(os.environ.get("X99_CONTROL_PORT", "18767"))
ACTION_LOCK = threading.RLock()
core.ACTION_LOCK = ACTION_LOCK
STARTED_AT = time.time()
VERSION = "human-v3"


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _send(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def _read_json(self):
        try:
            n = int(self.headers.get("Content-Length") or "0")
        except Exception:
            n = 0
        raw = self.rfile.read(n) if n > 0 else b"{}"
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            return {}

    def do_GET(self):
        if self.path == "/health":
            acquired = ACTION_LOCK.acquire(blocking=False)
            if acquired:
                ACTION_LOCK.release()
            return self._send(200, {
                "ok": True,
                "version": VERSION,
                "pid": os.getpid(),
                "display": core.DISPLAY,
                "uptime_sec": round(time.time() - STARTED_AT, 1),
                "busy": not acquired,
            })
        if self.path == "/status":
            try:
                with ACTION_LOCK:
                    payload = core.status_payload()
                return self._send(200, payload)
            except Exception as e:
                return self._send(500, {"ok": False, "error": str(e)})
        if self.path == "/desktop":
            try:
                payload = core.desktop_info()
                return self._send(200, payload)
            except Exception as e:
                return self._send(500, {"ok": False, "error": str(e), "windows": []})
        self._send(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        data = self._read_json()
        t0 = time.perf_counter()
        try:
            if self.path == "/activate":
                wid = str(data.get("id") or "").strip()
                if not wid:
                    return self._send(400, {"ok": False, "error": "缺少窗口 id"})
                with ACTION_LOCK:
                    res = core.activate_window(wid)
                res["daemon_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                return self._send(200 if res.get("ok") else 404, res)

            if self.path == "/launch":
                app_key = str(data.get("app") or "").strip().lower()
                if not app_key:
                    return self._send(400, {"ok": False, "error": "缺少 app"})
                with ACTION_LOCK:
                    res = core.launch_app(app_key)
                res["daemon_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                return self._send(200 if res.get("ok") else 500, res)

            if self.path == "/select":
                title = str(data.get("title") or "")
                index = data.get("index")
                try:
                    index = int(index) if index is not None else None
                except Exception:
                    index = None
                uuid = str(data.get("uuid") or "")
                with ACTION_LOCK:
                    res = core.do_select(title, index, uuid)
                res["daemon_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                return self._send(200 if res.get("ok") else 404, res)

            if self.path == "/mode":
                mode = str(data.get("mode") or "").strip().lower()
                if mode not in ("chat", "code", "claude"):
                    return self._send(400, {"ok": False, "error": "mode must be chat or code"})
                with ACTION_LOCK:
                    res = core.do_mode(mode)
                res["daemon_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                return self._send(200 if res.get("ok") else 404, res)

            if self.path == "/new":
                with ACTION_LOCK:
                    res = core.do_new()
                res["daemon_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                return self._send(200 if res.get("ok") else 404, res)

            if self.path == "/rename":
                title = str(data.get("title") or "")
                new_title = str(data.get("newTitle") or data.get("new_title") or "")
                with ACTION_LOCK:
                    res = core.do_rename(title, new_title)
                res["daemon_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                return self._send(200 if res.get("ok") else 400, res)

            if self.path == "/delete":
                title = str(data.get("title") or "")
                with ACTION_LOCK:
                    res = core.do_delete(title)
                res["daemon_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                return self._send(200 if res.get("ok") else 400, res)

            if self.path == "/a11y-restart":
                if not isinstance(data.get("enabled"), bool):
                    return self._send(400, {"ok": False, "error": "enabled must be boolean"})
                res = core.set_a11y_flag_and_restart(data["enabled"])
                res["daemon_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                return self._send(200 if res.get("ok") else 500, res)

            if self.path == "/type":
                text = str(data.get("text") or "")
                if not text:
                    return self._send(400, {"ok": False, "error": "text 不能为空"})
                base_ms = float(data.get("baseDelay") or 38)
                auto_send = bool(data.get("autoSend", True))
                click_input = bool(data.get("clickInput", True))
                with ACTION_LOCK:
                    res = core.human_type(text, base_ms=base_ms, auto_send=auto_send, click_input=click_input, allow_typos=True)
                res["duration_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                return self._send(200, res)

            self._send(404, {"ok": False, "error": "not found"})
        except Exception as e:
            self._send(500, {"ok": False, "error": str(e), "duration_ms": round((time.perf_counter() - t0) * 1000, 1)})


class Server(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    srv = Server(("127.0.0.1", PORT), Handler)
    print(f"[x99-control] Ready on 127.0.0.1:{PORT} ({VERSION})", flush=True)
    srv.serve_forever()