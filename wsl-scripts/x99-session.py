#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Simulate human interaction with the real Claude Desktop window on :99.

Commands (all print one JSON object):
  x99-session.py status
  x99-session.py new
  x99-session.py select --title "<conversation name>" [--index N] [--uuid UUID]
"""
import json
import subprocess
import sys
import time

ENV99 = {"DISPLAY": ":99", "PATH": "/usr/bin:/bin"}
X, Y = 0, 0
SIDEBAR_X = 140
RECENTS_Y0 = 324
RECENTS_DY = 33.5
RECENTS_VISIBLE = 5


def xdo(*args):
    return subprocess.run(
        ["xdotool", *[str(a) for a in args]],
        env=ENV99,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )


def get_name(wid):
    r = xdo("getwindowname", wid)
    if r.returncode != 0:
        return ""
    return (r.stdout or "").strip()


def get_geom(wid):
    r = xdo("getwindowgeometry", "--shell", wid)
    g = {}
    for line in (r.stdout or "").splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            g[k.strip()] = v.strip()
    try:
        return int(g.get("X", 0)), int(g.get("Y", 0)), int(g.get("WIDTH", 0)), int(g.get("HEIGHT", 0))
    except Exception:
        return 0, 0, 0, 0


def list_windows():
    ids = []
    for cls in ("com.anthropic.Claude", "Claude-desktop"):
        r = xdo("search", "--class", cls)
        if r.returncode == 0:
            for s in (r.stdout or "").split():
                if s and s not in ids:
                    ids.append(s)
    out = []
    for wid in ids:
        name = get_name(wid)
        x, y, w, h = get_geom(wid)
        out.append({"id": wid, "name": name, "x": x, "y": y, "width": w, "height": h})
    return out


def find_main():
    wins = list_windows()
    mains = [w for w in wins if "— Claude" in w["name"]]
    if not mains:
        mains = [w for w in wins if w["width"] >= 900 and w["height"] >= 600]
    if not mains:
        return None, wins
    mains.sort(key=lambda w: w["width"] * w["height"], reverse=True)
    return mains[0], wins


def strip_title(name):
    s = (name or "").strip()
    for suf in (" — Claude", " - Claude", " — claude"):
        if s.endswith(suf):
            s = s[: -len(suf)].strip()
            break
    return s


def norm(s):
    return " ".join((s or "").strip().split())


def title_matches(expected, actual_name):
    e = norm(expected)
    a = norm(strip_title(actual_name))
    if not e or not a:
        return False
    if a == e:
        return True
    # tolerate minor truncation / ellipsis in one side
    ae = e.rstrip("….").strip()
    aa = a.rstrip("….").strip()
    if aa.startswith(ae) or ae.startswith(aa):
        min_len = min(len(aa), len(ae))
        return min_len >= max(8, int(min(len(ae), 40) * 0.6))
    return False


def activate(wid):
    r = xdo("windowactivate", wid)
    time.sleep(0.18)
    xdo("windowfocus", wid)
    time.sleep(0.08)
    return r.returncode == 0


def wait_title(expected, timeout=3.0):
    main, _ = find_main()
    deadline = time.time() + timeout
    while time.time() < deadline:
        if main:
            name = get_name(main["id"])
            if not name:
                main, _ = find_main()
                name = main["name"] if main else ""
            if expected is None or title_matches(expected, name):
                return True, name
        else:
            main, _ = find_main()
        time.sleep(0.12)
    main, _ = find_main()
    return False, (get_name(main["id"]) if main else "")


def do_new():
    main, wins = find_main()
    if not main:
        return {"ok": False, "error": "Claude main window not found", "windows": wins}
    old = get_name(main["id"])
    activate(main["id"])
    xdo("key", "--clearmodifiers", "Escape")
    time.sleep(0.1)
    xdo("key", "--clearmodifiers", "ctrl+n")
    deadline = time.time() + 3.0
    now = old
    while time.time() < deadline:
        time.sleep(0.25)
        main2, _ = find_main()
        now = get_name(main2["id"]) if main2 else ""
        if now and now != old:
            # give the new chat page a moment to settle
            time.sleep(0.35)
            return {"ok": True, "title": now, "conversation": strip_title(now), "old_title": old}
    return {"ok": True, "title": now, "conversation": strip_title(now), "old_title": old, "note": "title unchanged"}


def do_select(title, index=None, uuid=None, visible=RECENTS_VISIBLE):
    main, wins = find_main()
    if not main:
        return {"ok": False, "error": "Claude main window not found", "windows": wins}
    wid = main["id"]
    activate(wid)
    # close any open modal (search dialog / upgrade popup)
    xdo("key", "--clearmodifiers", "Escape")
    time.sleep(0.15)

    method = None
    if index is not None and 0 <= index < visible:
        y = int(round(RECENTS_Y0 + index * RECENTS_DY))
        xdo("mousemove", SIDEBAR_X, y)
        time.sleep(0.05)
        xdo("click", "1")
        time.sleep(0.12)
        ok, now = wait_title(title, 3.0)
        if ok:
            return {"ok": True, "method": "click", "title": now, "conversation": strip_title(now), "x": SIDEBAR_X, "y": y}
        method = "click-miss"

    # fallback: Ctrl+K command/search dialog -> type title -> Enter
    if title:
        activate(wid)
        xdo("key", "--clearmodifiers", "Escape")
        time.sleep(0.15)
        xdo("key", "--clearmodifiers", "ctrl+k")
        time.sleep(0.75)
        q = title[:48]
        xdo("type", "--delay", "28", "--clearmodifiers", q)
        time.sleep(1.0)
        xdo("key", "--clearmodifiers", "Return")
        time.sleep(0.9)
        ok, now = wait_title(title, 3.0)
        if ok:
            return {"ok": True, "method": "search", "title": now, "conversation": strip_title(now), "query": q}
        return {
            "ok": False,
            "error": "conversation title did not match after click/search",
            "fallback_from": method,
            "expected": title,
            "actual": now,
            "actual_conversation": strip_title(now),
        }

    return {"ok": False, "error": "conversation not found", "actual": get_name(wid)}


def main(argv):
    if len(argv) < 2:
        print(json.dumps({"ok": False, "error": "usage: x99-session.py <status|new|select> ..."}))
        return 1
    cmd = argv[1]
    if cmd == "status":
        main_win, wins = find_main()
        print(
            json.dumps(
                {
                    "ok": True,
                    "main": main_win,
                    "active_title": get_name(main_win["id"]) if main_win else None,
                    "windows": wins,
                },
                ensure_ascii=False,
            )
        )
        return 0
    if cmd == "new":
        res = do_new()
        print(json.dumps(res, ensure_ascii=False))
        return 0 if res.get("ok") else 1
    if cmd == "select":
        def arg(name, default=None):
            if name in argv:
                i = argv.index(name)
                if i + 1 < len(argv):
                    return argv[i + 1]
            return default

        title = arg("--title", "")
        uuid = arg("--uuid", "")
        idx_raw = arg("--index", "")
        try:
            idx = int(idx_raw) if idx_raw != "" else None
        except Exception:
            idx = None
        res = do_select(title, idx, uuid)
        print(json.dumps(res, ensure_ascii=False))
        return 0 if res.get("ok") else 1
    print(json.dumps({"ok": False, "error": "unknown command " + cmd}))
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))