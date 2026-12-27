#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Human-like input engine for the isolated :99 Claude Desktop.

Research-grounded models used here:
- Fitts' law for pointing movement time: MT = a + b * log2(D / W + 1)
- Minimum-jerk / sigma-lognormal velocity profiles with asymmetric peak (~35% MT),
  curved approach path, band-limited tremor, and optional corrective sub-movement
  (Muller et al. 2017 overshoot/undershoot statistics).
- Keystroke dynamics: log-normal inter-key intervals (IKI), digraph/bigram speedup,
  same-hand penalty, key-hold dwell, burst states and rare self-corrected typos
  (Monaco / POHMM keystroke-dynamics literature).
All input is injected through XTEST directly on DISPLAY=:99 (no Windows cursor/keys).
Humanization details also reference two MIT-licensed open-source projects:
- autoscrape-labs/pydoll (MIT): overshoot/velocity-scaled tremor, and its typo
  taxonomy (adjacent / transpose / double key with realize + correction pauses).
- Xetera/ghost-cursor (MIT): Bezier curve anchors and Fitts-based pacing.
No third-party runtime dependency is vendored; only small Python routines adapted.
"""
import json
import math
import os
import random
import subprocess
import threading
import time
import datetime
import urllib.request
import ctypes
from ctypes import c_int, c_uint, c_ulong, c_ubyte, c_void_p, c_char_p, POINTER, byref

DISPLAY = ":99"
ENV99 = {"DISPLAY": DISPLAY, "PATH": "/usr/bin:/bin"}
SIDEBAR_X = 140
RECENTS_Y0 = 324
RECENTS_DY = 33.5
RECENTS_VISIBLE = 5
SCREEN_W, SCREEN_H = 1280, 960

# ---------- X11 / XTEST direct bindings ----------
x11 = ctypes.CDLL("libX11.so.6")
xtst = ctypes.CDLL("libXtst.so.6")
x11.XOpenDisplay.argtypes = [c_char_p]
x11.XOpenDisplay.restype = c_void_p
x11.XDefaultRootWindow.argtypes = [c_void_p]
x11.XDefaultRootWindow.restype = c_ulong
x11.XDefaultScreen.argtypes = [c_void_p]
x11.XDefaultScreen.restype = c_int
x11.XDisplayWidth.argtypes = [c_void_p, c_int]
x11.XDisplayWidth.restype = c_int
x11.XDisplayHeight.argtypes = [c_void_p, c_int]
x11.XDisplayHeight.restype = c_int
x11.XKeysymToKeycode.argtypes = [c_void_p, c_ulong]
x11.XKeysymToKeycode.restype = c_ubyte
x11.XkbKeycodeToKeysym.argtypes = [c_void_p, c_uint, c_int, c_int]
x11.XkbKeycodeToKeysym.restype = c_ulong
x11.XFlush.argtypes = [c_void_p]
x11.XSync.argtypes = [c_void_p, c_int]
x11.XCloseDisplay.argtypes = [c_void_p]
x11.XCloseDisplay.restype = c_int
x11.XQueryPointer.argtypes = [
    c_void_p, c_ulong, POINTER(c_ulong), POINTER(c_ulong),
    POINTER(c_int), POINTER(c_int), POINTER(c_int), POINTER(c_int), POINTER(c_uint),
]
x11.XQueryPointer.restype = c_int
xtst.XTestFakeMotionEvent.argtypes = [c_void_p, c_int, c_int, c_int, c_ulong]
xtst.XTestFakeMotionEvent.restype = c_int
xtst.XTestFakeButtonEvent.argtypes = [c_void_p, c_uint, c_int, c_ulong]
xtst.XTestFakeButtonEvent.restype = c_int
xtst.XTestFakeKeyEvent.argtypes = [c_void_p, c_uint, c_int, c_ulong]
xtst.XTestFakeKeyEvent.restype = c_int


class InputError(RuntimeError):
    pass


class X99Input:
    """Thread-unsafe direct XTEST input helper; caller must hold ACTION_LOCK."""

    def __init__(self):
        self._closed = False
        self.dpy = x11.XOpenDisplay(DISPLAY.encode())
        if not self.dpy:
            raise InputError("cannot open DISPLAY=:99")
        self.root = x11.XDefaultRootWindow(self.dpy)
        try:
            scr = x11.XDefaultScreen(self.dpy)
            sw = int(x11.XDisplayWidth(self.dpy, scr))
            sh = int(x11.XDisplayHeight(self.dpy, scr))
            self.screen_w = sw if sw >= 300 else SCREEN_W
            self.screen_h = sh if sh >= 300 else SCREEN_H
        except Exception:
            self.screen_w, self.screen_h = SCREEN_W, SCREEN_H
        self._keymap = {}
        self._init_keymap()
        self.k_shift = int(x11.XKeysymToKeycode(self.dpy, 0xFFE1))
        self.k_ctrl = int(x11.XKeysymToKeycode(self.dpy, 0xFFE3))
        self.k_return = int(x11.XKeysymToKeycode(self.dpy, 0xFF0D))
        self.k_backspace = int(x11.XKeysymToKeycode(self.dpy, 0xFF08))
        self.k_escape = int(x11.XKeysymToKeycode(self.dpy, 0xFF1B))

    def _init_keymap(self):
        # Build printable ASCII -> (keycode, needs_shift) from the active X keymap.
        for code in range(8, 256):
            for shift in (0, 1):
                try:
                    ks = int(x11.XkbKeycodeToKeysym(self.dpy, code, 0, shift))
                except Exception:
                    ks = 0
                if 32 <= ks <= 126:
                    ch = chr(ks)
                    if ch not in self._keymap:
                        self._keymap[ch] = (code, bool(shift))

    def flush(self):
        x11.XFlush(self.dpy)

    def sync(self):
        x11.XFlush(self.dpy)
        x11.XSync(self.dpy, 0)

    def close(self):
        if getattr(self, "dpy", None) and not getattr(self, "_closed", False):
            self._closed = True
            try:
                x11.XCloseDisplay(self.dpy)
            except Exception:
                pass
            self.dpy = None

    def __del__(self):
        self.close()

    def pointer(self):
        rr, cr = c_ulong(), c_ulong()
        rx, ry, wx, wy = c_int(), c_int(), c_int(), c_int()
        mask = c_uint()
        if not x11.XQueryPointer(self.dpy, self.root, byref(rr), byref(cr), byref(rx), byref(ry), byref(wx), byref(wy), byref(mask)):
            return 640, 480
        return int(rx.value), int(ry.value)

    def move(self, x, y):
        sw = getattr(self, "screen_w", SCREEN_W)
        sh = getattr(self, "screen_h", SCREEN_H)
        x = max(0, min(sw - 1, int(round(x))))
        y = max(0, min(sh - 1, int(round(y))))
        xtst.XTestFakeMotionEvent(self.dpy, 0, x, y, 0)
        self.flush()

    def mouse_down(self):
        xtst.XTestFakeButtonEvent(self.dpy, 1, 1, 0)
        self.flush()

    def mouse_up(self):
        xtst.XTestFakeButtonEvent(self.dpy, 1, 0, 0)
        self.flush()

    def keycode_for_char(self, ch):
        if ch == "\n":
            return self.k_return, True  # Shift+Return inserts newline in Claude composer
        if ch == " ":
            return self._keymap.get(" ", (int(x11.XKeysymToKeycode(self.dpy, 0x20)), False))
        return self._keymap.get(ch)

    def key_down(self, code):
        xtst.XTestFakeKeyEvent(self.dpy, int(code), 1, 0)

    def key_up(self, code):
        xtst.XTestFakeKeyEvent(self.dpy, int(code), 0, 0)

    def tap_code(self, code, hold_ms=55):
        self.key_down(code)
        self.flush()
        sleep_ms(hold_ms)
        self.key_up(code)
        self.flush()

    def tap_char(self, ch, hold_ms=55):
        entry = self.keycode_for_char(ch)
        if not entry:
            return False
        code, shift = entry
        if shift:
            self.key_down(self.k_shift)
        self.key_down(code)
        self.flush()
        sleep_ms(hold_ms)
        self.key_up(code)
        if shift:
            self.key_up(self.k_shift)
        self.flush()
        return True

    def chord(self, modifier_code, key_code, hold_ms=48):
        self.key_down(modifier_code)
        self.key_down(key_code)
        self.flush()
        sleep_ms(hold_ms)
        self.key_up(key_code)
        self.key_up(modifier_code)
        self.flush()

    def ctrl_key(self, code, hold_ms=44):
        self.chord(self.k_ctrl, code, hold_ms)


ACTION_LOCK = None  # optional external lock (daemon creates its own)


def _lock_ctx():
    import contextlib
    if ACTION_LOCK is None:
        return contextlib.nullcontext()
    return ACTION_LOCK


def sleep_ms(ms):
    if ms > 0:
        time.sleep(ms / 1000.0)


def rand_int(a, b):
    return random.randint(int(a), int(b))


def rand_float(a, b):
    return random.uniform(a, b)


def lognormal_sample(median_ms, sigma=0.30, lo=8.0, hi=2500.0):
    mu = math.log(max(1.0, median_ms))
    v = math.exp(mu + sigma * random.gauss(0.0, 1.0))
    return max(lo, min(hi, v))


# ---------- Window helpers (xdotool only for window manager queries) ----------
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


# ---------- Desktop window switcher + WSL clock (for XINGYU View top bar) ----------
_DESKTOP_WIN_CACHE = {"at": 0.0, "data": None}


def _xprop_out(args, timeout=1.2):
    try:
        r = subprocess.run(
            ["xprop", *[str(a) for a in args]],
            env=ENV99,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=timeout,
        )
        return (r.stdout or "").strip() if r.returncode == 0 else ""
    except Exception:
        return ""


def _quote_strings(line):
    # xprop WM_CLASS(STRING) = "com.anthropic.claude", "com.anthropic.Claude"
    return [p.strip() for p in str(line or "").split('"')[1::2] if p.strip()]


def desktop_windows(force=False):
    """List openbox-managed normal app windows on DISPLAY=:99 via EWMH."""
    now = time.time()
    cached = _DESKTOP_WIN_CACHE
    if not force and cached["data"] is not None and now - cached["at"] < 0.65:
        return cached["data"]

    root_list = _xprop_out(["-root", "_NET_CLIENT_LIST"])
    active_line = _xprop_out(["-root", "_NET_ACTIVE_WINDOW"])
    active_hex = active_line.split("#")[-1].strip() if "#" in active_line else ""
    raw_ids = [x.strip() for x in root_list.split("#")[-1].split(",") if x.strip()] if "#" in root_list else []
    wins = []
    for wid in raw_ids:
        wtype = _xprop_out(["-id", wid, "_NET_WM_WINDOW_TYPE"])
        if any(t in wtype for t in (
            "_NET_WM_WINDOW_TYPE_DOCK",
            "_NET_WM_WINDOW_TYPE_DESKTOP",
            "_NET_WM_WINDOW_TYPE_TOOLTIP",
            "_NET_WM_WINDOW_TYPE_MENU",
            "_NET_WM_WINDOW_TYPE_DROPDOWN_MENU",
            "_NET_WM_WINDOW_TYPE_POPUP_MENU",
            "_NET_WM_WINDOW_TYPE_SPLASH",
            "_NET_WM_WINDOW_TYPE_NOTIFICATION",
            "_NET_WM_WINDOW_TYPE_UTILITY",
        )):
            continue
        name = get_name(wid)
        wm_class = _quote_strings(_xprop_out(["-id", wid, "WM_CLASS"]))
        if not name and not wm_class:
            continue
        x, y, w, h = get_geom(wid)
        if w < 120 or h < 80:
            continue
        state = _xprop_out(["-id", wid, "_NET_WM_STATE"])
        if "_NET_WM_STATE_HIDDEN" in state:
            continue
        wins.append({
            "id": wid,
            "title": name,
            "wmClass": wm_class,
            "x": x,
            "y": y,
            "width": w,
            "height": h,
            "active": wid == active_hex,
        })
    data = {"ok": True, "active": active_hex, "windows": wins}
    cached["at"] = now
    cached["data"] = data
    return data


def desktop_info():
    info = dict(desktop_windows())
    now = time.time()
    local = datetime.datetime.now().astimezone()
    tz = ""
    try:
        with open("/etc/timezone", "r", encoding="utf-8") as f:
            tz = f.read().strip()
    except Exception:
        tz = getattr(local.tzinfo, "key", "") or ""
    info.update({
        "nowMs": int(now * 1000),
        "time": local.strftime("%H:%M:%S"),
        "date": local.strftime("%Y-%m-%d"),
        "tz": tz,
        "tzAbbr": local.tzname() or "",
        "utcOffsetSec": int((local.utcoffset() or datetime.timedelta()).total_seconds()),
    })
    return info


def activate_window(wid):
    wid = str(wid or "").strip()
    if not wid:
        return {"ok": False, "error": "缺少窗口 id"}
    geo = xdo("getwindowgeometry", "--shell", wid)
    if geo.returncode != 0:
        return {"ok": False, "error": f"窗口不存在: {wid}"}
    before = get_name(wid)
    xdo("windowraise", wid)
    ok = activate(wid)
    if not ok:
        xdo("windowactivate", "--sync", wid)
        xdo("windowfocus", wid)
    _DESKTOP_WIN_CACHE["at"] = 0.0
    return {
        "ok": True,
        "id": wid,
        "title": get_name(wid) or before,
        "active": True,
    }


A11Y_DISABLE_FLAG_FILE = "/home/claude/.config/claude-zh-a11y.disabled"


def a11y_flag_enabled():
    return not os.path.exists(A11Y_DISABLE_FLAG_FILE)


def _claude_cmd():
    cmd = ["/usr/bin/claude-desktop", "--disable-gpu", "--password-store=gnome-libsecret"]
    if a11y_flag_enabled():
        cmd.append("--force-renderer-accessibility")
    return cmd


_DESKTOP_APP_SPECS = {
    "chrome": {
        "cmd": ["/usr/bin/google-chrome-stable", "--no-first-run", "--no-default-browser-check", "--disable-session-crashed-bubble"],
        "match": ("google-chrome", "chromium"),
    },
    "claude": {
        "cmd": ["/usr/bin/claude-desktop", "--disable-gpu", "--password-store=gnome-libsecret", "--force-renderer-accessibility"],
        "match": ("anthropic.claude", "claude-desktop"),
    },
    "terminal": {
        "cmd": ["/usr/bin/xfce4-terminal", "--disable-server"],
        "match": ("xfce4-terminal", "org.xfce.terminal", "gnome-terminal", "xterm"),
    },
    "files": {
        "cmd": ["/usr/bin/thunar", "/home/claude"],
        "match": ("thunar", "nautilus", "pcmanfm"),
    },
}


def _desktop_env():
    env = dict(os.environ)
    for k in list(env.keys()):
        if k.startswith("WSL") or k in ("WAYLAND_DISPLAY", "WAYLAND_SOCKET", "PULSE_SERVER", "XDG_SESSION_TYPE"):
            env.pop(k, None)
    env.update({
        "DISPLAY": DISPLAY,
        "GDK_BACKEND": "x11",
        "QT_QPA_PLATFORM": "xcb",
        "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "HOME": env.get("HOME") or "/home/claude",
        "LANG": "en_US.UTF-8",
        "LC_ALL": "en_US.UTF-8",
        "XDG_RUNTIME_DIR": "/run/user/1000",
        "DBUS_SESSION_BUS_ADDRESS": "unix:path=/run/user/1000/bus",
    })
    return env


def _app_windows(app_key, windows):
    spec = _DESKTOP_APP_SPECS.get(app_key) or {}
    needles = spec.get("match") or ()
    out = []
    for w in windows or []:
        classes = " ".join(w.get("wmClass") or []) if isinstance(w.get("wmClass"), list) else str(w.get("wmClass") or "")
        cls = classes.lower()
        if any(n in cls for n in needles):
            out.append(w)
    return out


_APP_LAUNCH_LOCKS = {}
_APP_LAUNCH_LOCKS_GUARD = threading.Lock()
_APP_LAUNCH_PENDING = {}          # app_key -> {"pid": int, "started": float}
_APP_LAUNCH_PENDING_TTL = 25.0    # 冷启动超过等待期后仍复用同一 PID，避免排队点击再 spawn


def _app_launch_lock(app_key):
    with _APP_LAUNCH_LOCKS_GUARD:
        lock = _APP_LAUNCH_LOCKS.get(app_key)
        if lock is None:
            lock = threading.Lock()
            _APP_LAUNCH_LOCKS[app_key] = lock
        return lock


def _pid_alive(pid):
    try:
        pid = int(pid)
    except Exception:
        return False
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except Exception:
        return False


def _get_app_pending(app_key):
    with _APP_LAUNCH_LOCKS_GUARD:
        item = _APP_LAUNCH_PENDING.get(app_key)
        return dict(item) if item else None


def _set_app_pending(app_key, pid, started):
    with _APP_LAUNCH_LOCKS_GUARD:
        _APP_LAUNCH_PENDING[app_key] = {"pid": int(pid), "started": float(started)}


def _clear_app_pending(app_key):
    with _APP_LAUNCH_LOCKS_GUARD:
        _APP_LAUNCH_PENDING.pop(app_key, None)


def launch_app(app_key):
    """Serialize launches per app and with the shared :99 action lock."""
    key = str(app_key or "").strip().lower()
    with _lock_ctx():
        with _app_launch_lock(key):
            return _launch_app_locked(key)


def _launch_app_locked(app_key):
    """Switch to an already-open app window, or launch the app on :99 and focus its new window."""
    app_key = str(app_key or "").strip().lower()
    spec = _DESKTOP_APP_SPECS.get(app_key)
    if not spec:
        return {"ok": False, "error": f"不支持的应用: {app_key}"}
    existing = _app_windows(app_key, desktop_windows(force=True).get("windows"))
    if existing:
        _clear_app_pending(app_key)
        # 如果该应用当前没有激活窗口，优先切到第一个/当前窗口
        target = existing[0]
        res = activate_window(target["id"])
        if res.get("ok"):
            res.update({"app": app_key, "already_running": True})
            return res

    log_path = f"/tmp/x99-launch-{app_key}.log"
    now = time.time()
    pending = _get_app_pending(app_key)
    adopted = False
    proc = None
    if pending:
        started = float(pending.get("started") or 0.0)
        if now - started > _APP_LAUNCH_PENDING_TTL or not _pid_alive(pending.get("pid")):
            _clear_app_pending(app_key)
            pending = None
    if pending:
        # 上一次启动还在进行（可能只是窗口出现得慢）：复用同一进程等待，绝不再启一个
        pid = int(pending["pid"])
        adopted = True
        deadline = time.time() + 10.0
    else:
        try:
            log = open(log_path, "ab")
            launch_cmd = _claude_cmd() if app_key == "claude" else spec["cmd"]
            proc = subprocess.Popen(
                launch_cmd,
                env=_desktop_env(),
                cwd="/home/claude",
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=True,
                close_fds=True,
            )
        except Exception as e:
            return {"ok": False, "error": f"启动 {app_key} 失败: {e}"}
        pid = proc.pid
        _set_app_pending(app_key, pid, time.time())
        deadline = time.time() + 12.0

    found = None
    while time.time() < deadline:
        time.sleep(0.25)
        wins = desktop_windows(force=True).get("windows")
        matches = [w for w in _app_windows(app_key, wins) if w["id"] != (existing[0]["id"] if existing else "")]
        if matches:
            found = matches[0]
            break
        if not adopted and proc is not None and proc.poll() is not None and time.time() > deadline - 5.0:
            # 进程退出后仍给已有单实例一点时间把窗口拉起来
            pass
    if not found:
        alive = _pid_alive(pid)
        if not alive:
            _clear_app_pending(app_key)
        state = "正在启动" if alive else "已启动"
        return {
            "ok": False,
            "app": app_key,
            "error": f"{app_key} {state}但窗口未出现（详见 {log_path}）",
            "pid": pid,
            "still_starting": bool(alive),
            "adopted_pending": adopted,
        }
    _clear_app_pending(app_key)
    res = activate_window(found["id"])
    res.update({"app": app_key, "launched": True, "pid": pid, "adopted_pending": adopted})
    return res


_MAIN_CACHE = {"win": None}


def find_main():
    # Fast path: persistent daemon reuses the known main window id (one cheap name query).
    cached = _MAIN_CACHE.get("win")
    if cached and cached.get("id"):
        nm = get_name(cached["id"])
        if nm and ("— Claude" in nm or cached.get("width", 0) >= 900):
            w = dict(cached)
            w["name"] = nm
            _MAIN_CACHE["win"] = w
            return w, [w]
        _MAIN_CACHE["win"] = None
    wins = list_windows()
    mains = [w for w in wins if "— Claude" in w["name"]]
    if not mains:
        mains = [w for w in wins if w["width"] >= 900 and w["height"] >= 600]
    if not mains:
        return None, wins
    mains.sort(key=lambda w: w["width"] * w["height"], reverse=True)
    _MAIN_CACHE["win"] = mains[0]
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
    ae = e.rstrip("….").strip()
    aa = a.rstrip("….").strip()
    if aa.startswith(ae) or ae.startswith(aa):
        min_len = min(len(aa), len(ae))
        return min_len >= max(8, int(min(len(ae), 40) * 0.6))
    return False


def activate(wid):
    r = xdo("windowactivate", wid)
    sleep_ms(rand_int(22, 38))
    xdo("windowfocus", wid)
    sleep_ms(rand_int(12, 22))
    return r.returncode == 0


def wait_title(expected, timeout=2.6):
    deadline = time.time() + timeout
    main, _ = find_main()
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
        sleep_ms(35)
    main, _ = find_main()
    return False, (get_name(main["id"]) if main else "")


# ---------- Human pointing model (Fitts + sigma-lognormal + tremor + corrections) ----------
def _sigma_lognormal_progress(t, peak_at=0.38, sigma=0.40):
    """Normalized CDF of a log-normal velocity primitive, peak near `peak_at`."""
    if t <= 0.0:
        return 0.0
    if t >= 1.0:
        return 1.0
    mu = math.log(peak_at) + sigma * sigma
    z = (math.log(t) - mu) / (sigma * math.sqrt(2.0))
    cdf = 0.5 * (1.0 + math.erf(z))
    # normalize so progress(1)=1 even if tail is clipped at t=1
    z1 = (math.log(1.0) - mu) / (sigma * math.sqrt(2.0))
    cdf1 = 0.5 * (1.0 + math.erf(z1))
    return max(0.0, min(1.0, cdf / max(1e-6, cdf1)))


def _fitts_mt_ms(distance, target_width=30.0):
    d = max(1.0, float(distance))
    w = max(8.0, float(target_width))
    idx = math.log2(d / w + 1.0)
    # Empirical Fitts constants for mouse pointing (seconds): a~0.06, b~0.09
    mt = rand_float(0.056, 0.076) + rand_float(0.076, 0.098) * idx
    # Large targets must not collapse MT below a plausible ballistic speed:
    # cap average effective speed near ~1.15 px/ms (peak stays ~2.5x average).
    speed_floor_ms = max(135.0, min(520.0, d * 0.87))
    return max(speed_floor_ms, min(760.0, mt * 1000.0))


def _tremor(t, phase1, phase2, amp1, amp2):
    # Band-limited low-frequency hand tremor (~1.5-6 Hz) + tiny smooth drift.
    return amp1 * math.sin(2.0 * math.pi * 2.1 * t + phase1) + amp2 * math.sin(2.0 * math.pi * 5.3 * t + phase2)


def _move_submovement(inp, sx, sy, tx, ty, duration_ms, bend, tremor_amp, peak_at=0.38, sigma=0.40):
    t0 = time.perf_counter()
    dur = max(0.06, duration_ms / 1000.0)
    dx, dy = tx - sx, ty - sy
    dist = math.hypot(dx, dy)
    if dist < 0.5:
        return
    nx, ny = -dy / dist, dx / dist

    # ghost-cursor style one-sided, asymmetric cubic Bezier anchors: both control
    # points stay on the same side of the chord, with randomized distances along it.
    t1 = rand_float(0.20, 0.36)
    t2 = rand_float(0.62, 0.80)
    o1 = bend * rand_float(0.90, 1.30)
    o2 = bend * rand_float(0.55, 0.95)
    p1x, p1y = sx + dx * t1 + nx * o1, sy + dy * t1 + ny * o1
    p2x, p2y = sx + dx * t2 + nx * o2, sy + dy * t2 + ny * o2

    ph1, ph2 = rand_float(0, 6.28), rand_float(0, 6.28)
    last_x, last_y = sx, sy
    prev_bx, prev_by, prev_t = sx, sy, t0
    # Pydoll-style rare micro-hesitation on longer strokes.
    pause_at = rand_float(0.45, 0.68) if (duration_ms > 320 and random.random() < 0.35) else None
    pause_left = rand_float(0.018, 0.044) if pause_at is not None else 0.0

    while True:
        now = time.perf_counter()
        el = now - t0
        if el >= dur:
            break
        t = el / dur
        p = _sigma_lognormal_progress(t, peak_at=peak_at, sigma=sigma)
        if pause_at is not None and p >= pause_at and pause_left > 0:
            time.sleep(pause_left)
            t0 += pause_left
            pause_left = 0.0
            now = time.perf_counter()
            el = now - t0
            if el >= dur:
                break
            t = max(0.0, el / dur)
            p = _sigma_lognormal_progress(t, peak_at=peak_at, sigma=sigma)
            prev_t = max(t0, now)

        u = 1.0 - p
        u2, p2 = u * u, p * p
        bx = (u2 * u * sx + 3.0 * u2 * p * p1x + 3.0 * u * p2 * p2x + p2 * p * tx)
        by = (u2 * u * sy + 3.0 * u2 * p * p1y + 3.0 * u * p2 * p2y + p2 * p * ty)

        # Physiological tremor scaled inversely with cursor speed: more visible in
        # slow approach/correction phases, suppressed at peak ballistic velocity.
        dt = max(0.004, now - prev_t)
        speed = math.hypot(bx - prev_bx, by - prev_by) / dt
        speed_factor = max(0.20, 1.0 - speed / 900.0)
        trem_scale = (max(0.0, 1.0 - p) ** 0.7) * (0.35 + 0.65 * speed_factor)
        tr = _tremor(el, ph1, ph2, tremor_amp, tremor_amp * 0.45) * trem_scale
        x = bx + nx * tr
        y = by + ny * tr
        prev_bx, prev_by, prev_t = bx, by, now

        # 60-95 Hz mouse sampling with occasional event coalescing
        if (x - last_x) ** 2 + (y - last_y) ** 2 >= 0.0004:
            inp.move(x, y)
            last_x, last_y = x, y
        # enforce realistic ~70Hz report cadence (10-15 ms)
        target_next = t0 + ((el // 0.012) + 1.0) * 0.012
        sleep_s = target_next - time.perf_counter()
        time.sleep(sleep_s if sleep_s > 0 else 0.001)
    inp.move(tx, ty)
    inp.sync()


def human_move_and_click(inp, tx, ty, target_width=30.0, click_target_w=None, hover_ms=None, button_dwell_ms=None, click=True):
    """Move like a human (Fitts + sigma-lognormal + possible correction) and optionally click."""
    sx, sy = inp.pointer()
    dist = math.hypot(tx - sx, ty - sy)
    already = dist < 5.0
    if already:
        # micro-adjust before click, like hand settling
        jx = tx + rand_float(-0.8, 0.8)
        jy = ty + rand_float(-0.8, 0.8)
        inp.move(jx, jy)
        sleep_ms(rand_int(28, 70))
        tx, ty = jx, jy
    else:
        mt = _fitts_mt_ms(dist, target_width)
        # If very short distance, humans just refine with a quick small movement.
        if dist < 28:
            mt = min(mt, rand_float(130, 230))
        bend_sign = -1.0 if random.random() < 0.5 else 1.0
        bend = bend_sign * min(38.0, rand_float(1.2, 2.4) + rand_float(0.015, 0.10) * min(dist, 420))
        tremor_amp = rand_float(0.35, 1.15)
        _dx, _dy = tx - sx, ty - sy
        _len = max(1.0, math.hypot(_dx, _dy))
        nx, ny = -_dy / _len, _dx / _len

        # Müller et al. (2017) + Pydoll/ghost-cursor: long or small-target pointing
        # is more likely to end with a corrective submovement (overshoot or slight miss).
        dist_pressure = min(1.0, max(0.0, (dist - 80.0) / 360.0))
        small_target = 1.0 - min(1.0, max(0.0, target_width / 80.0))
        p_correct = max(0.28, min(0.72, 0.26 + 0.34 * dist_pressure + 0.14 * small_target))
        do_correct = dist > 96 and random.random() < p_correct
        if do_correct:
            overshoot = random.random() < 0.52
            factor = rand_float(1.035, 1.11) if overshoot else rand_float(0.89, 0.955)
            ix = sx + (tx - sx) * factor
            iy = sy + (ty - sy) * factor
            # slight lateral miss so the correction is a real 2D re-aim, not a 1D pull-back
            side = -1.0 if random.random() < 0.5 else 1.0
            lat = side * rand_float(1.5, min(6.0, max(2.0, dist * 0.010)))
            ix += nx * lat
            iy += ny * lat
            err = math.hypot(tx - ix, ty - iy)
            if err > max(8.0, target_width * 0.32):
                primary = mt * rand_float(0.74, 0.86)
                _move_submovement(inp, sx, sy, ix, iy, primary, bend, tremor_amp, sigma=rand_float(0.38, 0.46))
                sleep_ms(rand_int(24, 64))
                corr_mt = max(85.0, min(235.0, 105.0 + err * 0.55 + _fitts_mt_ms(err, 18.0) * 0.22))
                _move_submovement(inp, ix, iy, tx, ty, corr_mt, rand_float(-3, 3), tremor_amp * 0.35, peak_at=0.34, sigma=rand_float(0.34, 0.40))
            else:
                _move_submovement(inp, sx, sy, tx, ty, mt, bend, tremor_amp, sigma=rand_float(0.38, 0.46))
        else:
            _move_submovement(inp, sx, sy, tx, ty, mt, bend, tremor_amp, sigma=rand_float(0.38, 0.46))

        # hand settling after arrival
        sleep_ms(rand_int(20, 46))

    if not click:
        return {"from": [sx, sy], "to": [round(tx, 1), round(ty, 1)], "dist": round(dist, 1), "already": already, "clicked": False}
    hover = hover_ms if hover_ms is not None else rand_int(45, 100)
    sleep_ms(hover)
    dwell = button_dwell_ms if button_dwell_ms is not None else rand_int(45, 84)
    inp.mouse_down()
    sleep_ms(dwell)
    inp.mouse_up()
    return {"from": [sx, sy], "to": [round(tx, 1), round(ty, 1)], "dist": round(dist, 1), "already": already}


def _main_rect(main):
    """Return Claude window rect (x, y, w, h); fall back to full :99 screen."""
    try:
        wx = int(main.get("x") or 0)
        wy = int(main.get("y") or 0)
        ww = int(main.get("width") or SCREEN_W)
        wh = int(main.get("height") or SCREEN_H)
        if ww >= 300 and wh >= 300:
            return wx, wy, ww, wh
    except Exception:
        pass
    return 0, 0, SCREEN_W, SCREEN_H


_A11Y_MOD = None
_A11Y_MOD_TRIED = False
_COMPOSER_CACHE = {"ts": 0.0, "info": None}


def _get_a11y_mod():
    global _A11Y_MOD, _A11Y_MOD_TRIED
    if _A11Y_MOD_TRIED:
        return _A11Y_MOD
    _A11Y_MOD_TRIED = True
    try:
        import importlib.util
        here = os.path.dirname(os.path.abspath(__file__))
        for cand in (os.path.join(here, "x99-a11y.py"), "/usr/local/bin/x99-a11y.py"):
            if os.path.exists(cand):
                spec = importlib.util.spec_from_file_location("x99_a11y", cand)
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                _A11Y_MOD = mod
                break
    except Exception:
        _A11Y_MOD = None
    return _A11Y_MOD


def _get_composer_info(force=False):
    """动态读取真实 Claude 输入框与遮挡弹层坐标；失败时返回 None 让调用方回退旧布局。"""
    now = time.time()
    if not force and now - _COMPOSER_CACHE["ts"] < 0.8:
        return _COMPOSER_CACHE["info"]
    info = None
    mod = _get_a11y_mod()
    try:
        if mod is not None:
            res = mod.composer_info()
            if res and res.get("ok"):
                info = res
    except Exception:
        info = None
    _COMPOSER_CACHE["ts"] = now
    _COMPOSER_CACHE["info"] = info
    return info


def _focus_composer_via_a11y():
    """让 Claude 的 AT-SPI 输入节点直接获得焦点，避免坐标点击落空。"""
    mod = _get_a11y_mod()
    if mod is None or not hasattr(mod, "focus_composer"):
        return None
    try:
        res = mod.focus_composer()
    except Exception:
        return None
    _COMPOSER_CACHE["ts"] = 0.0
    _COMPOSER_CACHE["info"] = None
    return res


def _get_sidebar_target(title):
    """用 AT-SPI 获取侧栏会话链接的实时矩形，替代固定 RECENTS 坐标。"""
    mod = _get_a11y_mod()
    if mod is None or not title or not hasattr(mod, "find_sidebar_target_by_title"):
        return None
    try:
        target = mod.find_sidebar_target_by_title(title)
        if target and isinstance(target.get("rect"), (list, tuple)) and len(target["rect"]) == 4:
            return target
    except Exception:
        pass
    return None


def composer_safe_click_zone(box, is_card=False):
    """Compute a conservative text-input target box (x0, y0, x1, y1) inside a composer rect.

    Keeps wide clearance from the right edge (mic / voice / send buttons) and,
    for full rounded composer cards or tall containers, stays strictly in the upper
    textarea band above the bottom toolbar row (+ / mic / voice / send).
    """
    bx, by, bw, bh = [float(v) for v in box]
    left_pad = min(28.0, bw * 0.08)
    right_pad = max(165.0 if is_card else 130.0, bw * 0.28)
    x0 = bx + left_pad
    x1 = bx + max(left_pad + 36.0, bw - right_pad)
    if x1 > bx + bw - 12.0:
        x1 = bx + max(left_pad + 8.0, bw - 12.0)

    if is_card:
        if bh >= 82.0:
            y0 = by + 18.0
            y1 = by + min(40.0, bh - 54.0)
        elif bh >= 48.0:
            y0 = by + 12.0
            y1 = by + max(20.0, bh * 0.42)
        else:
            y0 = by + bh * 0.24
            y1 = by + bh * 0.56
    else:
        if bh <= 42.0:
            y0 = by + bh * 0.25
            y1 = by + bh * 0.72
        else:
            y0 = by + 12.0
            y1 = by + min(bh * 0.48, max(26.0, bh - 46.0))
    if y1 <= y0:
        y0 = by + bh * 0.25
        y1 = by + bh * 0.60
    return (x0, y0, x1, y1)


def _point_hits_any(x, y, rects, pad=12.0):
    for rx, ry, rw, rh in rects or ():
        if rx - pad <= x <= rx + rw + pad and ry - pad <= y <= ry + rh + pad:
            return True
    return False


def _pick_safe_point(zone, avoid_rects=()):
    x0, y0, x1, y1 = zone
    for _ in range(18):
        tx = rand_float(x0, x1)
        ty = rand_float(y0, y1)
        if not _point_hits_any(tx, ty, avoid_rects):
            return tx, ty
    # Deterministic fallback: left-center of the safe text zone.
    return x0 + (x1 - x0) * 0.25, (y0 + y1) * 0.5


def detect_composer_card_from_rgb(arr, wx=0, wy=0, ww=None, wh=None):
    """Find the Claude composer rounded card [x, y, w, h] from an RGB numpy array.

    Works for both dark and light themes and for both New Session (centered vertically)
    and Active Chat (docked near the bottom) without relying on AT-SPI.
    """
    import numpy as np

    H, W = arr.shape[:2]
    rx0 = max(0, int(wx))
    ry0 = max(0, int(wy))
    rw = int(ww or (W - rx0))
    rh = int(wh or (H - ry0))
    if rw < 420 or rh < 300:
        return None
    sidebar_w = int(rw * 0.19) if rw >= 1100 else int(rw * 0.16)
    scan_x0 = min(W - 40, rx0 + sidebar_w)
    scan_x1 = min(W - 12, rx0 + rw - 16)
    if scan_x1 - scan_x0 < 300:
        return None

    # Estimate main-pane background from top band above centered cards (away from titlebar & sidebar).
    bg_y0 = ry0 + max(60, int(rh * 0.16))
    bg_y1 = ry0 + max(bg_y0 - ry0 + 40, int(rh * 0.34))
    bg_sample = arr[bg_y0:bg_y1, scan_x0 + 40:scan_x1 - 40]
    if bg_sample.size == 0:
        return None
    bg = np.median(bg_sample.reshape(-1, 3), axis=0).astype(np.float32)

    sub = arr[ry0:ry0 + rh, scan_x0:scan_x1].astype(np.float32)
    diff = np.linalg.norm(sub - bg, axis=2)
    # Neutral gray composer card stands out cleanly from background in both dark & light themes.
    rgb_spread = sub.max(axis=2) - sub.min(axis=2)
    mask = (diff >= 10.0) & (diff <= 115.0) & (rgb_spread <= 28.0)

    min_row_px = max(240, int((scan_x1 - scan_x0) * 0.24))
    row_counts = mask.sum(axis=1)
    y_min = int(rh * 0.32)
    y_max = rh - 6

    candidates = []
    in_seg = False
    start = 0
    for y in range(y_min, y_max + 1):
        hit = (y < y_max) and (row_counts[y] >= min_row_px)
        if hit and not in_seg:
            in_seg = True
            start = y
        elif not hit and in_seg:
            in_seg = False
            seg_h = y - start
            if 42 <= seg_h <= 260:
                seg_mask = mask[start:y, :]
                col_hits = seg_mask.sum(axis=0)
                cols = np.where(col_hits >= max(10, seg_h * 0.45))[0]
                if len(cols) >= 300:
                    cx0 = int(cols[0])
                    cx1 = int(cols[-1])
                    cw = cx1 - cx0 + 1
                    fill_density = float(seg_mask[:, cx0:cx1 + 1].mean())
                    if 300 <= cw <= int((scan_x1 - scan_x0) * 0.92) and fill_density >= 0.72:
                        candidates.append([scan_x0 + cx0, ry0 + start, cw, seg_h])

    if not candidates:
        return None
    # The composer is the lowest qualifying neutral rounded card (below messages/code blocks).
    candidates.sort(key=lambda r: (r[1] + r[3], r[2]), reverse=True)
    return candidates[0]


def _detect_composer_card_visual(rect=None):
    """Capture :99 root window once and locate the visible composer card via pixels."""
    try:
        import io
        import numpy as np
        from PIL import Image

        env = dict(os.environ)
        env["DISPLAY"] = DISPLAY
        raw = subprocess.check_output(
            ["import", "-window", "root", "png:-"],
            env=env,
            stderr=subprocess.DEVNULL,
            timeout=2.5,
        )
        img = Image.open(io.BytesIO(raw)).convert("RGB")
        arr = np.array(img)
        if rect:
            wx, wy, ww, wh = rect
            return detect_composer_card_from_rgb(arr, wx=wx, wy=wy, ww=ww, wh=wh)
        return detect_composer_card_from_rgb(arr)
    except Exception:
        return None


def click_input_box(inp, rect=None):
    # Always probe live AT-SPI first (avoid stale cached rects right after New/switch/resize).
    info = _get_composer_info(force=True)
    if info and info.get("menu"):
        inp.tap_code(inp.k_escape, hold_ms=rand_int(35, 60))
        sleep_ms(rand_int(120, 190))
        info = _get_composer_info(force=True)
    if info and info.get("entry"):
        if info.get("focused"):
            return {"ok": True, "method": "already-focused", "entry": info["entry"]}
        focus_res = _focus_composer_via_a11y()
        if focus_res and focus_res.get("ok") and focus_res.get("focused"):
            return {"ok": True, "method": "a11y-focus", "entry": focus_res.get("entry") or info["entry"]}
        info = _get_composer_info(force=True) or info
        if info and info.get("focused"):
            return {"ok": True, "method": "a11y-focus", "entry": info["entry"]}
        avoid = info.get("buttons") or ()
        zone = composer_safe_click_zone(info["entry"], is_card=False)
        sx, sy = inp.pointer()
        if zone[0] <= sx <= zone[2] and zone[1] <= sy <= zone[3] and not _point_hits_any(sx, sy, avoid):
            tx = sx + rand_float(-2.0, 2.0)
            ty = sy + rand_float(-1.0, 1.0)
        else:
            tx, ty = _pick_safe_point(zone, avoid)
        res = human_move_and_click(
            inp, tx, ty,
            target_width=max(50.0, min(160.0, zone[2] - zone[0])),
            hover_ms=rand_int(45, 105), button_dwell_ms=rand_int(50, 95),
        )
        if isinstance(res, dict):
            res.setdefault("method", "a11y-rect-click")
            res.setdefault("entry", info["entry"])
            res.setdefault("safe_zone", [round(v, 1) for v in zone])
        return res

    # AT-SPI disabled or New Session placeholder unrecognized: detect the composer card visually.
    # Handles BOTH centered New Session ("What's up next?") and bottom Active Chat boxes.
    card = _detect_composer_card_visual(rect)
    if card:
        zone = composer_safe_click_zone(card, is_card=True)
        sx, sy = inp.pointer()
        if zone[0] <= sx <= zone[2] and zone[1] <= sy <= zone[3]:
            tx = sx + rand_float(-2.0, 2.0)
            ty = sy + rand_float(-1.0, 1.0)
        else:
            tx, ty = _pick_safe_point(zone)
        res = human_move_and_click(
            inp, tx, ty,
            target_width=max(50.0, min(160.0, zone[2] - zone[0])),
            hover_ms=rand_int(45, 105), button_dwell_ms=rand_int(50, 95),
        )
        if isinstance(res, dict):
            res.setdefault("method", "visual-card-click")
            res.setdefault("card", card)
            res.setdefault("safe_zone", [round(v, 1) for v in zone])
        return res

    # Last-resort fallback kept strictly in the upper-left textarea band above bottom icon buttons.
    fb_w = getattr(inp, "screen_w", SCREEN_W)
    fb_h = getattr(inp, "screen_h", SCREEN_H)
    wx, wy, ww, wh = rect or (0, 0, fb_w, fb_h)
    def px(v):
        return wx + v * ww / 1280.0
    def py(v):
        return wy + v * wh / 960.0
    sx, sy = inp.pointer()
    safe_x0, safe_x1 = px(460), px(790)
    safe_y0, safe_y1 = py(852), py(876)
    if safe_x0 <= sx <= safe_x1 and safe_y0 <= sy <= safe_y1:
        tx = sx + rand_float(-2.0, 2.0)
        ty = sy + rand_float(-1.0, 1.0)
    else:
        tx = rand_float(safe_x0, safe_x1)
        ty = rand_float(safe_y0, safe_y1)
    res = human_move_and_click(inp, tx, ty, target_width=140.0, hover_ms=rand_int(45, 105), button_dwell_ms=rand_int(50, 95))
    if isinstance(res, dict):
        res.setdefault("method", "fallback-safe-click")
    return res


# ---------- Typing model (lognormal IKI, bigram/hand factors, bursts, typos) ----------
FAST_BIGRAMS = {
    "th", "he", "in", "er", "an", "re", "on", "at", "en", "nd", "ti", "es", "or", "te", "of", "ed", "is", "it",
    "al", "ar", "st", "to", "nt", "ng", "se", "ha", "ou", "io", "le", "ve", "co", "me", "de", "hi", "ri", "ro",
    "ic", "ne", "ea", "ra", "ce", "li", "ch", "ll", "be", "ma", "si", "om", "ur", "ca", "el", "ta", "la", "ns",
}
NEIGHBORS = {
    "a": "sqw", "b": "vgn", "c": "xdfv", "d": "sfe", "e": "wrd", "f": "dgr", "g": "fht", "h": "gjy",
    "i": "uko", "j": "hku", "k": "jli", "l": "ko", "m": "njk", "n": "bmh", "o": "ilp", "p": "ol",
    "r": "etf", "s": "awd", "t": "ryg", "u": "yij", "v": "cfgb", "w": "qes", "y": "tuh",
}
LEFT_KEYS = set("qwertasdfgzxcvb")
RIGHT_KEYS = set("yuiophjklmn")
TYPO_RATE_PER_CHAR = 0.0035  # gated again per message in human_type()
TYPO_KIND_WEIGHTS = (("adjacent", 0.60), ("double", 0.22), ("transpose", 0.18))


def _same_hand(a, b):
    a, b = a.lower(), b.lower()
    if a in LEFT_KEYS and b in LEFT_KEYS:
        return True
    if a in RIGHT_KEYS and b in RIGHT_KEYS:
        return True
    return False


def calc_iki_ms(prev, curr, base_ms, burst_pressure):
    """Return inter-key-down interval in ms modelled as log-normal around context."""
    factor = burst_pressure
    if prev:
        pair = (prev + curr).lower()
        if prev.lower() == curr.lower():
            factor *= 0.64
        elif pair in FAST_BIGRAMS:
            factor *= 0.72
        elif curr != " " and _same_hand(prev, curr):
            factor *= 1.07
        elif curr != " " and prev != " ":
            factor *= 0.95  # alternating hands roll faster
    if curr.isupper():
        factor *= 1.34
    elif curr.isdigit():
        factor *= 1.42
    elif not curr.isalpha() and curr != " " and curr != "\n":
        factor *= 1.38

    med = max(12.0, base_ms * factor)
    ms = lognormal_sample(med, sigma=0.34, lo=max(9.0, med * 0.45), hi=med * 3.4)
    if curr == " ":
        p = random.random()
        if p < 0.04:
            ms += rand_int(180, 420)
        elif p < 0.22:
            ms += rand_int(45, 130)
    elif curr in ".?!":
        ms += rand_int(110, 260)
    elif curr in ",;:":
        ms += rand_int(50, 140)
    elif curr == "\n":
        ms += rand_int(60, 160)
    elif random.random() < 0.006:
        ms += rand_int(120, 320)  # rare mid-word cognitive pause
    return ms


def _split_segments(text):
    parts = text.replace("\r\n", "\n").split("```")
    segs = []
    # re-join fenced blocks: split('```') alternates outside, inside...
    for i, part in enumerate(parts):
        if i % 2 == 1:
            seg = "```" + part + "```"
            if part or segs:
                segs.append((True, seg))
        else:
            if part:
                is_long = len(part) > 320 or part.count("\n") >= 6
                segs.append((is_long, part))
    return segs


def _set_clipboard(text):
    try:
        data = json.dumps({"text": text, "autoPaste": False}).encode("utf-8")
        req = urllib.request.Request(
            "http://127.0.0.1:18766/set-clipboard",
            data=data,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=3) as resp:
            if resp.status == 200:
                return True
    except Exception:
        pass
    try:
        subprocess.run(
            ["xclip", "-selection", "clipboard", "-i"],
            input=text.encode("utf-8"),
            env=ENV99,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=3,
            check=True,
        )
        return True
    except Exception:
        return False


def _fallback_type_char(ch):
    try:
        subprocess.run(
            ["xdotool", "type", "--delay", "0", "--clearmodifiers", "--", ch],
            env=ENV99, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3,
        )
    except Exception:
        pass


def type_segment(inp, text, base_ms, allow_self_correct=True):
    """Type one line; at most one self-corrected typo per segment.

    Typo kinds follow Pydoll's MIT-licensed model (adjacent key, double press,
    transposed pair) with mistake-realize and post-correction pauses.
    """
    state = {"did_typo": False}
    burst = 1.0
    burst_left = rand_int(5, 13)

    def next_burst():
        nonlocal burst, burst_left
        if burst_left <= 0:
            # active/passive micro-state alternation (POHMM-inspired bursts)
            burst = rand_float(0.72, 1.30)
            burst_left = rand_int(5, 14)
        burst_left -= 1

    def tap(ch, hold_ms=None):
        hold = lognormal_sample(54.0, 0.22, 24, 104) if hold_ms is None else hold_ms
        ok = inp.tap_char(ch, hold_ms=hold)
        if not ok:
            _fallback_type_char(ch)
        return hold

    def backspace():
        inp.tap_code(inp.k_backspace, hold_ms=lognormal_sample(48.0, 0.2, 28, 90))

    i = 0
    prev = ""
    n = len(text)
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        next_burst()
        iki = calc_iki_ms(prev, ch, base_ms, burst)
        # Key-hold dwell is part of the press-to-press interval; cap it so fast typing
        # still respects the target IKI instead of being dwell-bound.
        dwell_cap = max(18.0, min(78.0, iki * 0.62))
        dwell = lognormal_sample(44.0, sigma=0.22, lo=16.0, hi=dwell_cap)

        if (
            allow_self_correct and not state["did_typo"] and n >= 28
            and ch.isalpha() and random.random() < TYPO_RATE_PER_CHAR
        ):
            kinds = [(k, w) for k, w in TYPO_KIND_WEIGHTS if k != "transpose" or nxt.isalpha()]
            kind = random.choices([k for k, _ in kinds], weights=[w for _, w in kinds], k=1)[0]
            if kind == "adjacent":
                wrong = random.choice(NEIGHBORS.get(ch.lower(), "s"))
                if ch.isupper():
                    wrong = wrong.upper()
                tap(wrong, lognormal_sample(54.0, 0.22, 28, 105))
                sleep_ms(rand_int(90, 185))  # realize mistake
                backspace()
                sleep_ms(rand_int(36, 78))
                tap(ch, dwell)
                sleep_ms(max(4.0, iki - dwell))
                state["did_typo"] = True
                prev = ch
                i += 1
                continue
            if kind == "double":
                tap(ch, dwell)
                sleep_ms(rand_int(20, 48))
                tap(ch, lognormal_sample(50.0, 0.22, 24, 96))
                sleep_ms(rand_int(90, 180))
                backspace()
                sleep_ms(max(4.0, iki - dwell))
                state["did_typo"] = True
                prev = ch
                i += 1
                continue
            if kind == "transpose":
                tap(nxt, lognormal_sample(54.0, 0.22, 26, 98))
                sleep_ms(rand_int(30, 64))
                tap(ch, dwell)
                sleep_ms(rand_int(95, 185))
                backspace()
                sleep_ms(rand_int(24, 48))
                backspace()
                sleep_ms(rand_int(40, 82))
                tap(ch, lognormal_sample(50.0, 0.22, 26, 94))
                sleep_ms(rand_int(30, 64))
                tap(nxt, lognormal_sample(50.0, 0.22, 26, 94))
                sleep_ms(max(4.0, iki - dwell))
                state["did_typo"] = True
                prev = nxt
                i += 2
                continue

        tap(ch, dwell)
        # key-down to next key-down interval includes dwell; remaining flight time sleeps
        sleep_ms(max(4.0, iki - dwell))
        prev = ch
        i += 1


def human_type(text, base_ms=38.0, auto_send=True, click_input=True, allow_typos=True):
    base_ms = max(12.0, float(base_ms or 38.0))
    inp = X99Input()
    try:
        # Focus the real Claude window on :99 (does not affect Windows focus).
        main = None
        try:
            main, _ = find_main()
            if main:
                activate(main["id"])
        except Exception:
            pass
        if click_input:
            click_input_box(inp, _main_rect(main) if main else None)
            sleep_ms(rand_int(45, 110))
            # 动态坐标点击后二次确认输入框真的拿到焦点（例如弹层刚关闭时首击可能只关弹层）
            try:
                info_after = _get_composer_info(force=True)
                if info_after and info_after.get("entry") and not info_after.get("focused"):
                    click_input_box(inp, _main_rect(main) if main else None)
                    sleep_ms(rand_int(70, 130))
            except Exception:
                pass
            # Guard: if a stale/misplaced click changed focus away from Claude,
            # bring Claude back and click its composer again before typing.
            try:
                if main:
                    active = (xdo("getactivewindow").stdout or "").strip()
                    if active and active != str(main["id"]):
                        activate(main["id"])
                        click_input_box(inp, _main_rect(main))
                        sleep_ms(rand_int(45, 110))
            except Exception:
                pass

        segments = _split_segments(text)
        allow_correct = allow_typos and len(text) >= 28 and "```" not in text and random.random() < 0.24
        for is_paste, seg_text in segments:
            if is_paste:
                lead = len(seg_text) - len(seg_text.lstrip("\n"))
                trail = len(seg_text) - len(seg_text.rstrip("\n"))
                core = seg_text.strip()
                for _ in range(lead):
                    inp.tap_char("\n", hold_ms=lognormal_sample(55.0, 0.22, 30, 100))
                    sleep_ms(rand_int(55, 120))
                if core:
                    _set_clipboard(core)
                    sleep_ms(rand_int(85, 190))
                    v_entry = inp.keycode_for_char("v")
                    inp.chord(inp.k_ctrl, v_entry[0] if v_entry else 0x37, hold_ms=42)
                    sleep_ms(rand_int(150, 310))
                for _ in range(trail):
                    inp.tap_char("\n", hold_ms=lognormal_sample(55.0, 0.22, 30, 100))
                    sleep_ms(rand_int(55, 120))
                continue

            lines = seg_text.split("\n")
            for i, line in enumerate(lines):
                if i > 0:
                    inp.tap_char("\n", hold_ms=lognormal_sample(55.0, 0.22, 30, 100))
                    sleep_ms(rand_int(70, 150))
                if line:
                    type_segment(inp, line, base_ms, allow_self_correct=allow_correct)

        if auto_send:
            sleep_ms(lognormal_sample(360.0, sigma=0.32, lo=170.0, hi=850.0))
            inp.tap_code(inp.k_return, hold_ms=lognormal_sample(56.0, 0.22, 32, 105))
        inp.sync()
        return {"ok": True, "chars": len(text), "base_ms": base_ms}
    finally:
        inp.close()


# ---------- Session operations (select/new/status) ----------
def status_payload():
    main_win, wins = find_main()
    return {
        "ok": True,
        "main": main_win,
        "active_title": get_name(main_win["id"]) if main_win else None,
        "windows": wins,
    }


def _find_control_rect(kind, value=None):
    mod = _get_a11y_mod()
    if not mod or not hasattr(mod, "find_control_rect"):
        return None
    try:
        return mod.find_control_rect(kind, value)
    except Exception:
        return None


def do_mode(mode):
    want = "chat" if str(mode or "").strip().lower() in ("chat", "claude") else "code"
    with _lock_ctx():
        main, wins = find_main()
        if not main:
            return {"ok": False, "error": "Claude main window not found", "windows": wins}
        activate(main["id"])
        inp = X99Input()
        inp.tap_code(inp.k_escape, hold_ms=rand_int(30, 42))
        sleep_ms(rand_int(45, 75))
        target = _find_control_rect("mode", want)
        if not target or not target.get("rect"):
            return {"ok": False, "error": f"AT-SPI could not find {want} mode button"}
        if target.get("checked"):
            return {"ok": True, "mode": want, "method": "already-active", "target": target}
        x0, y0, tw, th = target["rect"]
        x = int(round(x0 + float(tw) * random.uniform(0.32, 0.68)))
        y = int(round(y0 + float(th) * random.uniform(0.32, 0.68)))
        human_move_and_click(inp, x, y, target_width=max(24.0, float(tw)))
        sleep_ms(rand_int(340, 460))
        after = _find_control_rect("mode", want)
        return {
            "ok": True,
            "mode": want,
            "method": "a11y-click",
            "x": x,
            "y": y,
            "checked": bool(after.get("checked")) if after else None,
        }


def do_new():
    main, wins = find_main()
    if not main:
        return {"ok": False, "error": "Claude main window not found", "windows": wins}
    inp = X99Input()
    old = get_name(main["id"])
    activate(main["id"])
    inp.tap_code(inp.k_escape, hold_ms=rand_int(38, 55))
    sleep_ms(rand_int(60, 100))
    method = "ctrl-n"
    clicked_xy = None
    target = _find_control_rect("new")
    if target and target.get("rect"):
        x0, y0, tw, th = target["rect"]
        x = int(round(x0 + float(tw) * random.uniform(0.18, 0.55)))
        y = int(round(y0 + float(th) * random.uniform(0.32, 0.68)))
        human_move_and_click(inp, x, y, target_width=max(40.0, min(160.0, float(tw) * 0.6)))
        method = "a11y-click"
        clicked_xy = [x, y]
    else:
        n_code = inp.keycode_for_char("n")[0] if inp.keycode_for_char("n") else 0x39
        inp.chord(inp.k_ctrl, n_code, hold_ms=rand_int(42, 60))
    deadline = time.time() + 2.6
    now = old
    while time.time() < deadline:
        sleep_ms(110)
        main2, _ = find_main()
        now = get_name(main2["id"]) if main2 else ""
        if now and now != old:
            sleep_ms(rand_int(220, 340))
            return {"ok": True, "method": method, "click": clicked_xy, "title": now, "conversation": strip_title(now), "old_title": old}
    return {"ok": True, "method": method, "click": clicked_xy, "title": now, "conversation": strip_title(now), "old_title": old, "note": "title unchanged"}


def do_select(title, index=None, uuid=None, visible=RECENTS_VISIBLE):
    with _lock_ctx():
        main, wins = find_main()
        if not main:
            return {"ok": False, "error": "Claude main window not found", "windows": wins}
        wid = main["id"]
        activate(wid)
        inp = X99Input()
        # close any open modal (search dialog / upgrade popup)
        inp.tap_code(inp.k_escape, hold_ms=rand_int(30, 42))
        sleep_ms(rand_int(38, 66))

        method = None
        if title:
            target = _get_sidebar_target(title)
            if target and target.get("rect"):
                x0, y0, tw, th = target["rect"]
                x = int(round(x0 + float(tw) * random.uniform(0.25, 0.75)))
                y = int(round(y0 + float(th) * random.uniform(0.35, 0.65)))
                human_move_and_click(inp, x, y, target_width=max(40.0, min(180.0, float(tw) * 0.8)))
                sleep_ms(rand_int(45, 85))
                ok, now = wait_title(title, 2.6)
                if ok:
                    return {
                        "ok": True,
                        "method": "a11y-click",
                        "title": now,
                        "conversation": strip_title(now),
                        "x": x,
                        "y": y,
                        "target": target,
                    }
                method = "a11y-click-miss"

        if index is not None and 0 <= index < visible:
            y = int(round(RECENTS_Y0 + index * RECENTS_DY)) + random.choice([-4, -2, 0, 2, 4])
            x = SIDEBAR_X + rand_int(-24, 24)
            human_move_and_click(inp, x, y, target_width=30.0)
            sleep_ms(rand_int(45, 85))
            ok, now = wait_title(title, 2.6)
            if ok:
                return {"ok": True, "method": "click", "title": now, "conversation": strip_title(now), "x": x, "y": y}
            method = method or "click-miss"

        # fallback: Ctrl+K command/search dialog -> type title -> Enter
        if title:
            activate(wid)
            inp.tap_code(inp.k_escape, hold_ms=rand_int(38, 55))
            sleep_ms(rand_int(60, 100))
            k_code = inp.keycode_for_char("k")[0] if inp.keycode_for_char("k") else 0x2D
            inp.chord(inp.k_ctrl, k_code, hold_ms=rand_int(40, 58))
            sleep_ms(rand_int(520, 760))
            q = title[:48]
            human_type(q, base_ms=rand_float(34, 46), auto_send=False, click_input=False, allow_typos=False)
            sleep_ms(rand_int(420, 700))
            inp.tap_code(inp.k_return, hold_ms=lognormal_sample(55.0, 0.22, 30, 100))
            sleep_ms(rand_int(420, 650))
            ok, now = wait_title(title, 2.6)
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


def _node_rect(node):
    try:
        e = node.get_extents(0)
        if e.width > 0 and e.height > 0:
            return [int(e.x), int(e.y), int(e.width), int(e.height)]
    except Exception:
        pass
    return None


def _sidebar_frame(mod):
    if not mod:
        return None
    app = mod.find_claude_app(2.0)
    return mod.find_main_frame(app) if app else None


def _find_sidebar_more_btn(mod, inp, title):
    want_exact = f"More options for {title}"
    want_low = want_exact.lower()
    for attempt in range(2):
        frame = _sidebar_frame(mod)
        if not frame:
            return None
        row_rect = None
        for n in mod.iter_nodes(frame, 3200):
            role = mod.role_of(n)
            nm = (mod.name_of(n) or "").strip()
            if role == "push button" and nm.lower() == want_low:
                r = _node_rect(n)
                if r and r[0] < 300:
                    return r
            if attempt == 0 and row_rect is None and role == "link" and nm.lower() == title.lower():
                r = _node_rect(n)
                if r and r[0] < 300:
                    row_rect = r
        if attempt == 0 and row_rect:
            hx = int(round(row_rect[0] + row_rect[2] * 0.45))
            hy = int(round(row_rect[1] + row_rect[3] * 0.5))
            human_move_and_click(inp, hx, hy, target_width=max(40.0, float(row_rect[2]) * 0.6), click=False)
            sleep_ms(rand_int(220, 320))
    return None


def _wait_menu_item(mod, item_name, timeout=1.6):
    want = item_name.strip().lower()
    deadline = time.time() + timeout
    while time.time() < deadline:
        frame = _sidebar_frame(mod)
        if frame:
            for n in mod.iter_nodes(frame, 3600):
                if mod.role_of(n) == "menu item" and (mod.name_of(n) or "").strip().lower() == want:
                    r = _node_rect(n)
                    if r:
                        return r
        sleep_ms(80)
    return None


def _sidebar_has_title(mod, title):
    want = title.strip().lower()
    frame = _sidebar_frame(mod)
    if not frame:
        return None
    for n in mod.iter_nodes(frame, 3200):
        if mod.role_of(n) == "link" and (mod.name_of(n) or "").strip().lower() == want:
            r = _node_rect(n)
            if r and r[0] < 300:
                return True
    return False


def do_rename(title, new_title):
    old_t = str(title or "").strip()
    new_t = " ".join(str(new_title or "").strip().split())
    if not old_t or not new_t:
        return {"ok": False, "error": "title and newTitle are required"}
    if len(new_t) > 120:
        return {"ok": False, "error": "newTitle too long (max 120 chars)"}
    if any(ord(ch) < 32 or ord(ch) > 126 for ch in new_t):
        return {"ok": False, "error": "newTitle must be printable ASCII English"}
    if old_t == new_t:
        return {"ok": True, "title": new_t, "method": "unchanged"}
    mod = _get_a11y_mod()
    if not mod:
        return {"ok": False, "error": "x99-a11y module unavailable"}
    with _lock_ctx():
        main, wins = find_main()
        if not main:
            return {"ok": False, "error": "Claude main window not found", "windows": wins}
        activate(main["id"])
        inp = X99Input()
        inp.tap_code(inp.k_escape, hold_ms=rand_int(30, 42))
        sleep_ms(rand_int(55, 90))
        btn = _find_sidebar_more_btn(mod, inp, old_t)
        if not btn:
            return {"ok": False, "error": f"AT-SPI could not find sidebar menu button for {old_t!r}"}
        x0, y0, tw, th = btn
        human_move_and_click(inp, int(round(x0 + tw * random.uniform(0.32, 0.68))), int(round(y0 + th * random.uniform(0.32, 0.68))), target_width=max(20.0, float(tw)))
        item = _wait_menu_item(mod, "Rename", 1.8)
        if not item:
            inp.tap_code(inp.k_escape, hold_ms=35)
            return {"ok": False, "error": "AT-SPI could not find Rename menu item"}
        ix, iy, iw, ih = item
        human_move_and_click(inp, int(round(ix + iw * random.uniform(0.25, 0.72))), int(round(iy + ih * random.uniform(0.32, 0.68))), target_width=max(40.0, float(iw) * 0.7))
        entry_rect = None
        deadline = time.time() + 1.8
        while time.time() < deadline:
            frame = _sidebar_frame(mod)
            if frame:
                for n in mod.iter_nodes(frame, 3600):
                    if mod.role_of(n) == "entry" and (mod.name_of(n) or "").strip().lower() == "rename":
                        entry_rect = _node_rect(n)
                        if entry_rect:
                            break
            if entry_rect:
                break
            sleep_ms(80)
        if not entry_rect:
            inp.tap_code(inp.k_escape, hold_ms=35)
            return {"ok": False, "error": "AT-SPI could not find inline Rename input"}
        a_entry = inp.keycode_for_char("a")
        a_code = a_entry[0] if a_entry else 0x26
        inp.ctrl_key(a_code, hold_ms=rand_int(36, 52))
        sleep_ms(rand_int(45, 80))
        inp.tap_code(inp.k_backspace, hold_ms=rand_int(35, 55))
        sleep_ms(rand_int(60, 110))
        for ch in new_t:
            inp.tap_char(ch, hold_ms=rand_int(26, 48))
            sleep_ms(rand_int(22, 54))
        sleep_ms(rand_int(80, 140))
        inp.tap_code(inp.k_return, hold_ms=rand_int(38, 62))
        verified = False
        verify_deadline = time.time() + 2.4
        while time.time() < verify_deadline:
            sleep_ms(140)
            if _sidebar_has_title(mod, new_t) is True:
                verified = True
                break
        return {"ok": True, "oldTitle": old_t, "title": new_t, "verified": verified, "method": "a11y-rename"}


def do_delete(title):
    target_t = str(title or "").strip()
    if not target_t:
        return {"ok": False, "error": "title is required"}
    mod = _get_a11y_mod()
    if not mod:
        return {"ok": False, "error": "x99-a11y module unavailable"}
    with _lock_ctx():
        main, wins = find_main()
        if not main:
            return {"ok": False, "error": "Claude main window not found", "windows": wins}
        activate(main["id"])
        inp = X99Input()
        inp.tap_code(inp.k_escape, hold_ms=rand_int(30, 42))
        sleep_ms(rand_int(55, 90))
        btn = _find_sidebar_more_btn(mod, inp, target_t)
        if not btn:
            return {"ok": False, "error": f"AT-SPI could not find sidebar menu button for {target_t!r}"}
        x0, y0, tw, th = btn
        human_move_and_click(inp, int(round(x0 + tw * random.uniform(0.32, 0.68))), int(round(y0 + th * random.uniform(0.32, 0.68))), target_width=max(20.0, float(tw)))
        item = _wait_menu_item(mod, "Delete", 1.8)
        if not item:
            inp.tap_code(inp.k_escape, hold_ms=35)
            return {"ok": False, "error": "AT-SPI could not find Delete menu item"}
        ix, iy, iw, ih = item
        human_move_and_click(inp, int(round(ix + iw * random.uniform(0.25, 0.72))), int(round(iy + ih * random.uniform(0.32, 0.68))), target_width=max(40.0, float(iw) * 0.7))
        confirmed = False
        dlg_deadline = time.time() + 1.2
        while time.time() < dlg_deadline:
            frame = _sidebar_frame(mod)
            confirm_rect = None
            if frame:
                for n in mod.iter_nodes(frame, 3600):
                    if mod.role_of(n) in ("dialog", "alert"):
                        for sub in mod.iter_nodes(n, 200):
                            if mod.role_of(sub) == "push button" and (mod.name_of(sub) or "").strip().lower() in ("delete", "confirm", "remove", "yes, delete"):
                                confirm_rect = _node_rect(sub)
                                if confirm_rect:
                                    break
                        if confirm_rect:
                            break
            if confirm_rect:
                cx, cy, cw, ch = confirm_rect
                human_move_and_click(inp, int(round(cx + cw * random.uniform(0.32, 0.68))), int(round(cy + ch * random.uniform(0.32, 0.68))), target_width=max(40.0, float(cw) * 0.7))
                confirmed = True
                break
            if _sidebar_has_title(mod, target_t) is False:
                break
            sleep_ms(100)
        verify_deadline = time.time() + 2.4
        gone = False
        while time.time() < verify_deadline:
            if _sidebar_has_title(mod, target_t) is False:
                gone = True
                break
            sleep_ms(140)
        if not gone:
            return {"ok": False, "error": f"conversation still visible after delete attempt: {target_t!r}", "confirmed": confirmed}
        return {"ok": True, "deleted": True, "title": target_t, "confirmed": confirmed, "method": "a11y-delete"}


def _list_claude_main_procs():
    procs = []
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        pid = int(entry)
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                raw = f.read().decode("utf-8", errors="ignore")
            parts = [p for p in raw.split("\x00") if p]
        except Exception:
            continue
        if not parts:
            continue
        # Electron rewrites /proc/<pid>/cmdline into a single space-joined string.
        tokens = " ".join(parts).split()
        if tokens and tokens[0].endswith("/claude-desktop") and "--disable-gpu" in tokens and not any(t.startswith("--type=") for t in tokens):
            procs.append((pid, tokens))
    return procs


def set_a11y_flag_and_restart(enabled):
    import signal

    want = bool(enabled)
    flag_dir = os.path.dirname(A11Y_DISABLE_FLAG_FILE)
    os.makedirs(flag_dir, exist_ok=True)
    if want:
        try:
            os.remove(A11Y_DISABLE_FLAG_FILE)
        except FileNotFoundError:
            pass
    else:
        with open(A11Y_DISABLE_FLAG_FILE, "w", encoding="utf-8") as f:
            f.write("disabled\n")

    with _lock_ctx():
        current = _list_claude_main_procs()
        if current:
            cur_has_flag = any("--force-renderer-accessibility" in parts for _, parts in current)
            if cur_has_flag == want:
                return {"ok": True, "enabled": want, "restarted": False, "flagPresent": cur_has_flag, "pid": current[0][0]}
            for pid, _ in current:
                try:
                    os.kill(pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            stop_deadline = time.time() + 4.5
            while time.time() < stop_deadline:
                if not _list_claude_main_procs():
                    break
                time.sleep(0.15)
            for pid, _ in _list_claude_main_procs():
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            time.sleep(0.3)

        # Wait for start-claude-vnc.sh loop to respawn Claude with the updated flag;
        # launch directly only if no respawn loop picked it up within 4.5s.
        start_deadline = time.time() + 14.0
        fallback_launched = False
        while time.time() < start_deadline:
            alive = _list_claude_main_procs()
            if alive:
                new_pid, parts = alive[0]
                has_flag = "--force-renderer-accessibility" in parts
                if has_flag == want:
                    return {"ok": True, "enabled": want, "restarted": True, "flagPresent": has_flag, "pid": new_pid}
                return {
                    "ok": False,
                    "enabled": want,
                    "restarted": True,
                    "flagPresent": has_flag,
                    "pid": new_pid,
                    "error": f"Claude Desktop restarted with unexpected flag state (flagPresent={has_flag})",
                }
            if not fallback_launched and time.time() > start_deadline - 9.5:
                fallback_launched = True
                try:
                    with open("/tmp/claude-desktop99.log", "ab") as log:
                        subprocess.Popen(
                            _claude_cmd(),
                            env=_desktop_env(),
                            cwd="/home/claude",
                            stdin=subprocess.DEVNULL,
                            stdout=log,
                            stderr=subprocess.STDOUT,
                            start_new_session=True,
                            close_fds=True,
                        )
                except Exception as e:
                    return {"ok": False, "enabled": want, "restarted": True, "error": str(e)}
            time.sleep(0.25)
        return {"ok": False, "enabled": want, "restarted": True, "error": "Claude Desktop did not come back up in time"}