#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""CLI wrapper for :99 session control (also served persistently on 127.0.0.1:18767).

Commands (all print one JSON object):
  x99-session.py status
  x99-session.py new
  x99-session.py select --title "<conversation name>" [--index N] [--uuid UUID]

Human-like mouse/typing algorithms live in x99_human_core.py; the Windows
workbench normally calls the persistent daemon x99-control.py over HTTP to
avoid spawning wsl.exe on every switch.
"""
import importlib.util
import json
import os
import sys


def _load_core():
    here = os.path.dirname(os.path.abspath(__file__))
    for p in (os.path.join(here, "x99_human_core.py"), "/usr/local/bin/x99_human_core.py"):
        if os.path.exists(p):
            spec = importlib.util.spec_from_file_location("x99_human_core", p)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod
    raise ImportError("x99_human_core.py not found")


def main(argv):
    if len(argv) < 2:
        print(json.dumps({"ok": False, "error": "usage: x99-session.py <status|new|select> ..."}))
        return 1
    core = _load_core()
    cmd = argv[1]
    if cmd == "status":
        print(json.dumps(core.status_payload(), ensure_ascii=False))
        return 0
    if cmd == "new":
        res = core.do_new()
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
        res = core.do_select(title, idx, uuid)
        print(json.dumps(res, ensure_ascii=False))
        return 0 if res.get("ok") else 1
    print(json.dumps({"ok": False, "error": "unknown command " + cmd}))
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))