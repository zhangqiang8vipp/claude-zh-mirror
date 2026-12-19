#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Claude Web API helper for Claude Desktop (WSL).

Reads the Claude Desktop session cookies (Chromium v11, key in gnome-keyring
"Claude Safe Storage"), talks to claude.ai with the same login, and exposes a
small CLI used by mirror-ui server.js:

  claude-web-api.py status
  claude-web-api.py conversations [--limit N]
  claude-web-api.py messages <conversation_uuid>
  claude-web-api.py raw <api_path>

All commands print one JSON object on stdout. Exit code 0 when ok, 1 on error.
"""
import base64
import hashlib
import json
import os
import sqlite3
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime

from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

HOME = os.path.expanduser("~")
COOKIE_DB = os.path.join(HOME, ".config/Claude/Cookies")
KEYRING_FILE = os.path.join(HOME, ".local/share/keyrings/Default_Keyring.keyring")
LOCAL_STORAGE_DIR = os.path.join(HOME, ".config/Claude/Local Storage/leveldb")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"


def _keyring_secret():
    """Return the libsecret password used by Electron safeStorage/v11 cookies."""
    try:
        lines = open(KEYRING_FILE, encoding="utf-8", errors="ignore").read().splitlines()
    except OSError:
        return None
    for i, line in enumerate(lines):
        if line.strip() == "display-name=Claude Safe Storage":
            for j in range(i + 1, min(i + 8, len(lines))):
                if lines[j].startswith("secret="):
                    return lines[j].split("=", 1)[1].strip()
    return None


def _decrypt_value(enc, key, host):
    if enc[:3] not in (b"v10", b"v11"):
        return enc.decode("utf-8", "replace")
    ct = enc[3:]
    dec = Cipher(algorithms.AES(key), modes.CBC(b" " * 16), backend=default_backend()).decryptor()
    pt = dec.update(ct) + dec.finalize()
    pad = pt[-1]
    if 1 <= pad <= 16:
        pt = pt[:-pad]
    # Chrome 130+ prepends SHA256(host_key) to the plaintext.
    h = hashlib.sha256(host.encode()).digest()
    if pt[:32] == h:
        pt = pt[32:]
    return pt.decode("utf-8", "replace")


def load_cookies():
    secret = _keyring_secret()
    if not secret:
        raise RuntimeError("Claude Safe Storage key not found in gnome keyring")
    key = hashlib.pbkdf2_hmac("sha1", secret.encode(), b"saltysalt", 1, 16)
    if not os.path.exists(COOKIE_DB):
        raise RuntimeError("Claude Cookies DB not found")
    con = sqlite3.connect("file:" + COOKIE_DB + "?mode=ro", uri=True)
    out = []
    try:
        for host, name, enc, path in con.execute(
            "select host_key,name,encrypted_value,path from cookies"
        ):
            if "claude.ai" not in host:
                continue
            out.append((host, name, _decrypt_value(enc, key, host), path or "/"))
    finally:
        con.close()
    return out


def _cookie_header(cookies):
    # de-dup by (name) keeping the first non-empty value for claude.ai root path
    seen = {}
    for host, name, val, path in cookies:
        if not val:
            continue
        if name not in seen or (path == "/" and seen[name][1] != "/"):
            seen[name] = (val, path)
    return "; ".join(f"{k}={v}" for k, (v, _p) in seen.items())


def api_get(cookies, path, timeout=25):
    url = path if path.startswith("http") else "https://claude.ai" + path
    req = urllib.request.Request(
        url,
        headers={
            "Cookie": _cookie_header(cookies),
            "User-Agent": UA,
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "en-US,en;q=0.9",
            "Referer": "https://claude.ai/",
            "Origin": "https://claude.ai",
        },
    )
    last_err = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read().decode("utf-8", "replace")
                return r.status, body
        except urllib.error.HTTPError as e:
            body = ""
            try:
                body = e.read().decode("utf-8", "replace")
            except Exception:
                pass
            return e.code, body
        except Exception as e:
            last_err = e
            if attempt < 2:
                time.sleep(0.4 * (attempt + 1))
    raise last_err


ACCOUNT_CACHE_FILE = "/tmp/claude-web-api-account-cache.json"


def _get_org(cookies):
    # lastActiveOrg cookie avoids an extra ~1.5s /api/organizations round-trip
    want = None
    for host, name, val, _p in cookies:
        if name == "lastActiveOrg" and val:
            want = val
            break
    cached = _read_account_cache()
    if cached and cached.get("org") and (not want or cached["org"].get("uuid") == want):
        return cached["org"]
    if want:
        return {"uuid": want, "name": ""}
    code, body = api_get(cookies, "/api/organizations")
    if code != 200:
        raise RuntimeError(f"/api/organizations HTTP {code}: {body[:200]}")
    orgs = json.loads(body)
    if not orgs:
        raise RuntimeError("no organization in account")
    for o in orgs:
        if want and o.get("uuid") == want:
            return o
    return orgs[0]


def _read_account_cache():
    try:
        d = json.load(open(ACCOUNT_CACHE_FILE, encoding="utf-8"))
        if time.time() - float(d.get("ts", 0)) < 6 * 3600:
            return d
    except Exception:
        pass
    return None


def _write_account_cache(account, org):
    try:
        json.dump({"ts": time.time(), "account": account, "org": org}, open(ACCOUNT_CACHE_FILE, "w", encoding="utf-8"))
    except Exception:
        pass


def _read_log_records(path):
    d = open(path, "rb").read()
    pos = 0
    buf = b""
    n = len(d)
    while pos + 7 <= n:
        _crc, length, typ = struct.unpack_from("<IHB", d, pos)
        pos += 7
        if typ == 0 and length == 0:
            # zero padding at end of 32K block
            rem = pos % 32768
            pos += (32768 - rem) if rem else 32768
            continue
        if pos + length > n:
            break
        frag = d[pos:pos + length]
        pos += length
        if typ == 1:
            yield frag
        elif typ == 2:
            buf = frag
        elif typ == 3:
            buf += frag
        elif typ == 4:
            yield buf + frag
            buf = b""


def _varint(b, i):
    r = 0
    s = 0
    while True:
        c = b[i]
        i += 1
        r |= (c & 0x7F) << s
        if not (c & 0x80):
            return r, i
        s += 7


def read_local_storage():
    """Read latest Chrome LocalStorage entries from LevelDB .log files."""
    entries = {}
    try:
        files = sorted(
            f for f in os.listdir(LOCAL_STORAGE_DIR) if f.endswith(".log")
        )
    except OSError:
        return entries
    for f in files:
        p = os.path.join(LOCAL_STORAGE_DIR, f)
        try:
            for rec in _read_log_records(p):
                if len(rec) < 12:
                    continue
                seq, count = struct.unpack_from("<QI", rec, 0)
                i = 12
                for _ in range(count):
                    tag = rec[i]
                    i += 1
                    if tag == 1:
                        kl, i = _varint(rec, i)
                        key = rec[i:i + kl]
                        i += kl
                        vl, i = _varint(rec, i)
                        val = rec[i:i + vl]
                        i += vl
                        entries[(key, seq)] = val
                    elif tag == 0:
                        kl, i = _varint(rec, i)
                        i += kl
                    else:
                        break
        except Exception:
            continue
    # key like b'_https://claude.ai\x00\x01message-limits:pop-up'
    out = {}
    best_seq = {}
    for (key, seq), val in entries.items():
        if not key.startswith(b"_https://claude.ai\x00"):
            continue
        if not val.startswith(b"\x01"):
            continue
        rawkey = key.split(b"\x00", 1)[1]
        # rawkey: b'\x01name'
        if not rawkey.startswith(b"\x01"):
            continue
        name = rawkey[1:].decode("utf-8", "replace")
        try:
            value = val[1:].decode("utf-8", "replace")
        except Exception:
            continue
        if name not in best_seq or seq > best_seq[name]:
            best_seq[name] = seq
            out[name] = value
    return out


def _scan_quota_from_files():
    """Fallback for compacted LevelDB (.ldb): scan raw bytes for message_limit_modal JSON."""
    import re
    ends = []
    try:
        names = os.listdir(LOCAL_STORAGE_DIR)
    except OSError:
        return None
    for f in names:
        p = os.path.join(LOCAL_STORAGE_DIR, f)
        try:
            if os.path.getsize(p) > 8_000_000:
                continue
            data = open(p, "rb").read()
        except Exception:
            continue
        for m in re.finditer(rb"message_limit_modal[^\}]{0,200}\}", data):
            mm = re.search(rb'"endsAt"\s*:\s*(\d+)', m.group(0))
            if mm:
                ends.append(int(mm.group(1)))
    return max(ends) if ends else None


def get_quota(ls=None):
    """Return free-plan limit / message-limit modal info from LocalStorage."""
    ls = ls if ls is not None else read_local_storage()
    now_ms = int(time.time() * 1000)
    res = {
        "popup": None,
        "ends_at": None,
        "limited": None,
        "record": None,
    }
    pop = ls.get("message-limits:pop-up")
    if pop:
        try:
            j = json.loads(pop)
            res["popup"] = j
            ends = j.get("endsAt")
            if isinstance(ends, (int, float)):
                res["ends_at"] = int(ends)
                res["limited"] = now_ms < ends
        except Exception:
            pass
    if res["ends_at"] is None:
        ends = _scan_quota_from_files()
        if ends is not None:
            res["ends_at"] = int(ends)
            res["limited"] = now_ms < ends
    rec = ls.get("message-limits:record")
    if rec:
        try:
            res["record"] = json.loads(rec)
        except Exception:
            pass
    return res


def _desktop_status():
    """Probe Claude Desktop window / Xvfb :99 state (WSL side)."""
    env = dict(os.environ)
    env["DISPLAY"] = ":99"
    info = {
        "running": False,
        "x99_ok": False,
        "active_title": None,
        "windows": [],
    }
    try:
        r = subprocess.run(["pgrep", "-x", "claude-desktop"], capture_output=True)
        info["running"] = r.returncode == 0
    except Exception:
        pass
    try:
        out = subprocess.check_output(
            ["xdotool", "search", "--class", "com.anthropic.Claude"],
            env=env,
            stderr=subprocess.DEVNULL,
            timeout=4,
        ).decode("utf-8", "replace")
        ids = [x.strip() for x in out.split() if x.strip()]
        info["x99_ok"] = True
        for wid in ids:
            try:
                name = subprocess.check_output(
                    ["xdotool", "getwindowname", wid],
                    env=env,
                    stderr=subprocess.DEVNULL,
                    timeout=3,
                ).decode("utf-8", "replace").strip()
                geom = subprocess.check_output(
                    ["xdotool", "getwindowgeometry", "--shell", wid],
                    env=env,
                    stderr=subprocess.DEVNULL,
                    timeout=3,
                ).decode("utf-8", "replace")
                g = {}
                for line in geom.splitlines():
                    if "=" in line:
                        k, v = line.split("=", 1)
                        g[k] = v
                info["windows"].append(
                    {
                        "id": wid,
                        "name": name,
                        "width": int(g.get("WIDTH", 0) or 0),
                        "height": int(g.get("HEIGHT", 0) or 0),
                    }
                )
            except Exception:
                continue
        # 主窗口标题形如 "<会话名> — Claude"
        mains = [w for w in info["windows"] if "— Claude" in w["name"]]
        if not mains:
            mains = [w for w in info["windows"] if w["width"] >= 900 and w["height"] >= 600]
        if mains:
            mains.sort(key=lambda w: w["width"] * w["height"], reverse=True)
            info["active_title"] = mains[0]["name"]
    except Exception:
        pass
    return info


def _services_status():
    names = ["claude-vnc", "claude-clip-sse", "mihomo"]
    res = {n: "unknown" for n in names}
    try:
        r = subprocess.run(
            ["systemctl", "is-active", *names],
            capture_output=True,
            text=True,
            timeout=5,
        )
        lines = [x.strip() for x in (r.stdout or "").splitlines()]
        for i, n in enumerate(names):
            if i < len(lines):
                res[n] = lines[i] or "unknown"
    except Exception:
        pass
    return {
        "vnc": res["claude-vnc"],
        "sse": res["claude-clip-sse"],
        "mihomo": res["mihomo"],
    }


def _conv_ts(c):
    s = c.get("updated_at") or c.get("created_at") or ""
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except Exception:
        return 0


def _account_info(cookies, force=False):
    cached = _read_account_cache()
    if cached is not None and not force:
        return cached.get("account")
    code, body = api_get(cookies, "/api/account")
    if code != 200:
        return None
    try:
        acc = json.loads(body)
        return {
            "email": acc.get("email_address") or acc.get("email"),
            "name": acc.get("full_name") or acc.get("name"),
            "uuid": acc.get("uuid"),
        }
    except Exception:
        return None


def _fetch_conversations(cookies, org, limit=100):
    out = []
    offset = 0
    page = min(max(limit, 1), 100)
    while len(out) < limit:
        code, body = api_get(
            cookies,
            f"/api/organizations/{org['uuid']}/chat_conversations?limit={page}&offset={offset}",
        )
        if code != 200:
            raise RuntimeError(f"chat_conversations HTTP {code}: {body[:200]}")
        data = json.loads(body)
        items = data if isinstance(data, list) else data.get("data") or data.get("conversations") or []
        if not items:
            break
        out.extend(items)
        if len(items) < page:
            break
        offset += len(items)
    out.sort(key=_conv_ts, reverse=True)
    return [_norm_conv(c) for c in out[:limit]]


def cmd_status(full=False):
    result = {
        "ok": False,
        "online": False,
        "ts": int(time.time() * 1000),
        "error": None,
        "org": None,
        "account": None,
        "desktop": _desktop_status(),
        "services": _services_status(),
        "quota": get_quota(),
    }
    if full:
        result["conversations"] = []
    else:
        result["conversations"] = None
    try:
        cookies = load_cookies()
        org = _get_org(cookies)
        result["org"] = {"uuid": org.get("uuid"), "name": org.get("name")}
        cached = _read_account_cache()
        result["account"] = _account_info(cookies)
        if result["account"] is not None and (cached is None or not cached.get("account")):
            _write_account_cache(result["account"], result["org"])
        elif cached and cached.get("org", {}).get("name") and not result["org"].get("name"):
            result["org"] = cached["org"]
        if result["account"] is None and cached:
            result["account"] = cached.get("account")
        if full:
            result["conversations"] = _fetch_conversations(cookies, org, 100)
        result["ok"] = True
        result["online"] = True
    except Exception as e:
        result["error"] = str(e)
    return result


def cmd_local():
    """Local-only status: no network / no claude.ai API request (used for status polling)."""
    return {
        "ok": True,
        "local": True,
        "online": None,
        "ts": int(time.time() * 1000),
        "desktop": _desktop_status(),
        "services": _services_status(),
        "quota": get_quota(),
    }


def _norm_conv(c):
    return {
        "uuid": c.get("uuid"),
        "name": c.get("name") or "Untitled",
        "created_at": c.get("created_at"),
        "updated_at": c.get("updated_at"),
        "last_read_at": c.get("last_read_at") or c.get("last_message_at"),
        "model": c.get("model"),
        "is_starred": bool(c.get("is_starred")),
        "is_temporary": bool(c.get("is_temporary")),
        "project_uuid": c.get("project_uuid"),
        "current_leaf_message_uuid": c.get("current_leaf_message_uuid"),
    }


def cmd_conversations(limit=50):
    cookies = load_cookies()
    org = _get_org(cookies)
    convs = _fetch_conversations(cookies, org, limit)
    return {"ok": True, "org_uuid": org["uuid"], "count": len(convs), "conversations": convs}


def _flatten_blocks(content):
    """Turn Claude message content blocks into plain text lines."""
    if isinstance(content, str):
        return content.strip()
    if not isinstance(content, list):
        return ""
    texts = []
    for b in content:
        if not isinstance(b, dict):
            continue
        t = b.get("type")
        if t in ("text", None) and b.get("text"):
            texts.append(b["text"].strip())
        elif t == "thinking" and b.get("thinking"):
            # skip internal thinking
            continue
        elif t in ("tool_use", "tool_result", "server_tool_use", "web_search_tool_result"):
            continue
    return "\n\n".join([x for x in texts if x]).strip()


def cmd_messages(conv_uuid):
    cookies = load_cookies()
    org = _get_org(cookies)
    code, body = api_get(
        cookies, f"/api/organizations/{org['uuid']}/chat_conversations/{conv_uuid}"
    )
    if code != 200:
        raise RuntimeError(f"conversation HTTP {code}: {body[:200]}")
    c = json.loads(body)
    msgs = []
    for m in c.get("chat_messages") or []:
        sender = m.get("sender") or "user"
        text = _flatten_blocks(m.get("content"))
        if not text:
            text = (m.get("text") or "").strip()
        if not text:
            continue
        msgs.append(
            {
                "uuid": m.get("uuid"),
                "role": "assistant" if sender == "assistant" else "user",
                "sender": sender,
                "text": text,
                "created_at": m.get("created_at") or m.get("updated_at"),
                "index": m.get("index"),
            }
        )
    return {
        "ok": True,
        "uuid": c.get("uuid"),
        "name": c.get("name") or "Untitled",
        "updated_at": c.get("updated_at"),
        "created_at": c.get("created_at"),
        "model": c.get("model"),
        "message_count": len(msgs),
        "messages": msgs,
    }


def main(argv):
    if len(argv) < 2:
        print(json.dumps({"ok": False, "error": "usage: claude-web-api.py <status|snapshot|conversations|messages|raw> ..."}))
        return 1
    cmd = argv[1]
    try:
        if cmd == "status":
            res = cmd_status(full=False)
        elif cmd == "snapshot":
            res = cmd_status(full=True)
        elif cmd == "local":
            res = cmd_local()
        elif cmd == "conversations":
            limit = 50
            if "--limit" in argv:
                limit = int(argv[argv.index("--limit") + 1])
            res = cmd_conversations(limit)
        elif cmd == "messages":
            if len(argv) < 3:
                raise RuntimeError("messages needs conversation uuid")
            res = cmd_messages(argv[2])
        elif cmd == "raw":
            cookies = load_cookies()
            code, body = api_get(cookies, argv[2])
            try:
                res = {"ok": code == 200, "status": code, "data": json.loads(body)}
            except Exception:
                res = {"ok": code == 200, "status": code, "data": body[:2000]}
        else:
            raise RuntimeError("unknown command " + cmd)
        print(json.dumps(res, ensure_ascii=False))
        # snapshot/status should exit 0 even when online=false so callers can read diagnostics
        return 0 if (res.get("ok") or cmd in ("status", "snapshot")) else 1
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))