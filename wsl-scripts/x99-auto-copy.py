#!/usr/bin/env python3
import atexit
import ctypes
import hashlib
import os
import random
import subprocess
import sys
import time
import numpy as np
from PIL import Image

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
for _cand in (_SCRIPT_DIR, "/usr/local/bin"):
    if _cand and _cand not in sys.path:
        sys.path.insert(0, _cand)
try:
    import x99_human_core as _human_core
except Exception:
    _human_core = None

_HUMAN_INP = None
_HUMAN_INP_FAILED = False


def _get_human_inp():
    global _HUMAN_INP, _HUMAN_INP_FAILED
    if _human_core is None or _HUMAN_INP_FAILED:
        return None
    if _HUMAN_INP is None:
        try:
            _HUMAN_INP = _human_core.X99Input()
        except Exception:
            _HUMAN_INP_FAILED = True
            return None
    return _HUMAN_INP


def _close_human_inp():
    global _HUMAN_INP
    if _HUMAN_INP is not None:
        try:
            _HUMAN_INP.close()
        except Exception:
            pass
        _HUMAN_INP = None


atexit.register(_close_human_inp)

TPL_PATH = "/usr/local/share/claude-copy-tpl.png"
W, H = 1280, 960
ENV99 = {"DISPLAY": ":99", "PATH": "/usr/bin:/bin"}

x11 = ctypes.cdll.LoadLibrary("libX11.so.6")
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
x11.XDefaultRootWindow.restype = ctypes.c_ulong
x11.XDefaultScreen.argtypes = [ctypes.c_void_p]
x11.XDefaultScreen.restype = ctypes.c_int
x11.XDisplayWidth.argtypes = [ctypes.c_void_p, ctypes.c_int]
x11.XDisplayWidth.restype = ctypes.c_int
x11.XDisplayHeight.argtypes = [ctypes.c_void_p, ctypes.c_int]
x11.XDisplayHeight.restype = ctypes.c_int
x11.XGetImage.argtypes = [
    ctypes.c_void_p,
    ctypes.c_ulong,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_uint,
    ctypes.c_uint,
    ctypes.c_ulong,
    ctypes.c_int,
]
x11.XGetImage.restype = ctypes.c_void_p
x11.XDestroyImage.argtypes = [ctypes.c_void_p]
x11.XCloseDisplay.argtypes = [ctypes.c_void_p]


class XImage(ctypes.Structure):
    _fields_ = [
        ("width", ctypes.c_int),
        ("height", ctypes.c_int),
        ("xoffset", ctypes.c_int),
        ("format", ctypes.c_int),
        ("data", ctypes.POINTER(ctypes.c_ubyte)),
        ("byte_order", ctypes.c_int),
        ("bitmap_unit", ctypes.c_int),
        ("bitmap_bit_order", ctypes.c_int),
        ("bitmap_pad", ctypes.c_int),
        ("depth", ctypes.c_int),
        ("bytes_per_line", ctypes.c_int),
        ("bits_per_pixel", ctypes.c_int),
    ]


_BASE_TPL = None


def get_base_tpl():
    global _BASE_TPL
    if _BASE_TPL is None:
        _BASE_TPL = Image.open(TPL_PATH).convert("L")
    return _BASE_TPL


def read_x99_clip():
    try:
        out = subprocess.check_output(
            ["xclip", "-selection", "clipboard", "-o", "-display", ":99"],
            stderr=subprocess.DEVNULL,
            timeout=1.5,
        )
        return out.decode("utf-8", errors="replace").strip()
    except Exception:
        return ""


def clip_sig(text):
    if not text:
        return ""
    return hashlib.sha1(text.encode("utf-8", errors="ignore")).hexdigest()


def grab_gray():
    dpy = x11.XOpenDisplay(b":99")
    if not dpy:
        return None
    try:
        root = x11.XDefaultRootWindow(dpy)
        scr = x11.XDefaultScreen(dpy)
        gw = int(x11.XDisplayWidth(dpy, scr)) or W
        gh = int(x11.XDisplayHeight(dpy, scr)) or H
        ptr = x11.XGetImage(dpy, root, 0, 0, gw, gh, 0xFFFFFFFF, 2)
        if not ptr:
            return None
        try:
            ximg = ctypes.cast(ptr, ctypes.POINTER(XImage)).contents
            buf = np.ctypeslib.as_array(ximg.data, shape=(gh, gw, 4))
            return (
                0.114 * buf[:, :, 0]
                + 0.587 * buf[:, :, 1]
                + 0.299 * buf[:, :, 2]
            ).astype(np.float32)
        finally:
            x11.XDestroyImage(ptr)
    finally:
        x11.XCloseDisplay(dpy)


def chat_changed_pixels(a, b):
    # Count pixels with intensity change > 12 inside the main chat column.
    # Catches even a 1-line short reply or subtle streaming/thinking updates.
    if a is None or b is None or a.shape != b.shape:
        return 0
    gh, gw = a.shape
    y0, y1 = min(65, gh), max(min(65, gh), gh - 75)
    x0, x1 = min(160, gw), max(min(160, gw), gw - 100)
    diff = np.abs(a[y0:y1, x0:x1] - b[y0:y1, x0:x1])
    return int(np.count_nonzero(diff > 12.0))


def _ncc_fft(roi, tpl):
    # Ultra-fast exact NCC via rfft2 + 2D integral images (~25ms & <8MB RAM on 830x820 ROI)
    rh, rw = roi.shape
    th, tw = tpl.shape
    sh, sw = rh - th + 1, rw - tw + 1
    if sh <= 0 or sw <= 0:
        return None

    t_zero = tpl - tpl.mean()
    t_norm = float(np.sqrt(np.sum(t_zero * t_zero))) + 1e-6

    # Cross-correlation of roi with flipped t_zero via FFT
    fh = 1 << (rh + th - 1).bit_length()
    fw = 1 << (rw + tw - 1).bit_length()
    conv = np.fft.irfft2(
        np.fft.rfft2(roi, s=(fh, fw)) * np.fft.rfft2(t_zero[::-1, ::-1], s=(fh, fw)),
        s=(fh, fw),
    )
    num = conv[th - 1 : th - 1 + sh, tw - 1 : tw - 1 + sw]

    # Exact local window variance via 2D prefix sums (float64 to prevent cancellation)
    roi64 = roi.astype(np.float64)
    s1 = np.pad(roi64, ((1, 0), (1, 0))).cumsum(axis=0).cumsum(axis=1)
    s2 = np.pad(roi64 * roi64, ((1, 0), (1, 0))).cumsum(axis=0).cumsum(axis=1)
    win_sum = s1[th:, tw:] - s1[:-th, tw:] - s1[th:, :-tw] + s1[:-th, :-tw]
    win_sq = s2[th:, tw:] - s2[:-th, tw:] - s2[th:, :-tw] + s2[:-th, :-tw]
    n_pix = float(th * tw)
    var = np.maximum(win_sq - (win_sum * win_sum) / n_pix, 1e-6)
    w_norm = np.sqrt(var)

    # Use |NCC| so the same Copy icon template works identically in BOTH Light Mode and Dark Mode!
    return np.abs(num / (w_norm * t_norm)).astype(np.float32)


def find_bottom_copy_button(gray, min_score=0.76):
    # Exclude left sidebar (x < 240) and right user-message copy button area
    gh, gw = gray.shape
    x_off, y_off = 240, 80
    x_end = min(gw - 40, max(880, int(gw * 0.72)))
    y_end = max(y_off + 1, gh - 50)
    roi = gray[y_off:y_end, x_off:x_end]
    base_tpl = get_base_tpl()
    best_pt = None

    for scale in (1.0, 0.9, 1.1, 0.8, 1.25, 1.4, 0.7):
        tw = max(10, int(round(base_tpl.width * scale)))
        th = max(10, int(round(base_tpl.height * scale)))
        tpl = np.array(base_tpl.resize((tw, th), Image.BILINEAR), dtype=np.float32)
        ncc = _ncc_fft(roi, tpl)
        if ncc is None:
            continue

        ys, xs = np.where(ncc >= min_score)
        if len(ys) > 0:
            max_y = int(np.max(ys))
            band = np.where(ys >= max_y - 18)[0]
            best_i = band[int(np.argmax(ncc[ys[band], xs[band]]))]
            score = float(ncc[ys[best_i], xs[best_i]])
            cx = x_off + int(xs[best_i]) + tw // 2
            cy = y_off + int(ys[best_i]) + th // 2
            if (
                best_pt is None
                or cy > best_pt[1] + 18
                or (abs(cy - best_pt[1]) <= 18 and score > best_pt[2])
            ):
                best_pt = (cx, cy, score)
            if scale == 1.0 and score >= 0.82:
                break
    return best_pt


def xdo(*args):
    subprocess.run(
        ["xdotool", *args],
        env=ENV99,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def ensure_claude_focused():
    try:
        out = subprocess.check_output(
            ["xdotool", "search", "--name", "Claude"],
            env=ENV99,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        if out:
            wid = out.splitlines()[0].strip()
            if wid:
                xdo("windowactivate", wid)
    except Exception:
        pass


def get_mouse():
    inp = _get_human_inp()
    if inp is not None:
        try:
            return inp.pointer()
        except Exception:
            pass
    try:
        out = subprocess.check_output(
            ["xdotool", "getmouselocation", "--shell"], env=ENV99, text=True
        )
        x = int([l.split("=")[1] for l in out.splitlines() if l.startswith("X=")][0])
        y = int([l.split("=")[1] for l in out.splitlines() if l.startswith("Y=")][0])
        return x, y
    except Exception:
        return 640, 820


def bezier_move(tx, ty, target_width=36.0):
    inp = _get_human_inp()
    if inp is not None and _human_core is not None:
        sw = getattr(inp, "screen_w", W)
        sh = getattr(inp, "screen_h", H)
        clamped_x = max(0, min(sw - 1, int(round(tx))))
        clamped_y = max(0, min(sh - 1, int(round(ty))))
        _human_core.human_move_and_click(
            inp, clamped_x, clamped_y, target_width=target_width, hover_ms=0, click=False
        )
        return
    sx, sy = get_mouse()
    c1x = sx + (tx - sx) * 0.35 + random.randint(-55, 55)
    c1y = sy + (ty - sy) * 0.20 + random.randint(-40, 40)
    c2x = sx + (tx - sx) * 0.78 + random.randint(-30, 30)
    c2y = sy + (ty - sy) * 0.85 + random.randint(-28, 28)
    steps = random.randint(14, 20)
    for i in range(steps + 1):
        raw = i / steps
        t = 4 * raw**3 if raw < 0.5 else 1 - ((-2 * raw + 2) ** 3) / 2
        u = 1 - t
        x = int(u**3 * sx + 3 * u**2 * t * c1x + 3 * u * t**2 * c2x + t**3 * tx)
        y = int(u**3 * sy + 3 * u**2 * t * c1y + 3 * u * t**2 * c2y + t**3 * ty)
        xdo("mousemove", str(x), str(y))
        time.sleep(random.uniform(0.008, 0.018))


def bezier_drag(x1, y1, x2, y2):
    # Smooth human drag selection across text (like reading while highlighting)
    inp = _get_human_inp()
    bezier_move(x1, y1, target_width=24.0)
    time.sleep(random.uniform(0.05, 0.14))
    if inp is not None and _human_core is not None:
        inp.mouse_down()
        time.sleep(random.uniform(0.04, 0.10))
        try:
            dist = max(1.0, ((x2 - x1) ** 2 + (y2 - y1) ** 2) ** 0.5)
            dur_ms = max(210.0, min(680.0, 150.0 + dist * random.uniform(1.1, 1.7)))
            _human_core._move_submovement(
                inp, x1, y1, x2, y2, dur_ms, random.uniform(-6.0, 6.0), random.uniform(0.25, 0.65)
            )
            time.sleep(random.uniform(0.05, 0.12))
        finally:
            inp.mouse_up()
        return
    xdo("mousedown", "1")
    time.sleep(random.uniform(0.04, 0.10))
    steps = random.randint(12, 20)
    mid_y = (y1 + y2) / 2 + random.randint(-6, 6)
    for i in range(1, steps + 1):
        raw = i / steps
        t = 4 * raw**3 if raw < 0.5 else 1 - ((-2 * raw + 2) ** 3) / 2
        x = int(x1 + (x2 - x1) * t)
        y = int((1 - t) * (1 - t) * y1 + 2 * (1 - t) * t * mid_y + t * t * y2)
        xdo("mousemove", str(x), str(y))
        time.sleep(random.uniform(0.010, 0.026))
    time.sleep(random.uniform(0.05, 0.12))
    xdo("mouseup", "1")


def _park_cursor_after_copy(gray=None, spread="composer"):
    inp = _get_human_inp()
    if gray is not None:
        gh, gw = gray.shape
    elif inp is not None:
        gw, gh = getattr(inp, "screen_w", W), getattr(inp, "screen_h", H)
    else:
        gw, gh = W, H
    if spread == "composer" and _human_core is not None:
        try:
            info = _human_core._get_composer_info()
            if info and info.get("entry") and hasattr(_human_core, "composer_safe_click_zone"):
                zx0, zy0, zx1, zy1 = _human_core.composer_safe_click_zone(info["entry"], is_card=False)
                tx = random.uniform(zx0, zx1)
                ty = random.uniform(zy0, zy1)
                bezier_move(tx, ty, target_width=max(48.0, min(160.0, zx1 - zx0)))
                return
        except Exception:
            pass
    if spread == "reading":
        tx = random.randint(int(gw * 0.34), int(gw * 0.62))
        ty = random.randint(int(gh * 0.48), int(gh * 0.76))
    else:
        # Stay in the left-center safe text area above bottom voice/send icons.
        tx = random.randint(int(gw * 0.38), int(gw * 0.58))
        ty = random.randint(max(60, gh - 104), max(80, gh - 72))
    bezier_move(tx, ty, target_width=120.0)


FORCE_HL_FLAG = "/tmp/force-highlight-once"


def human_maybe_highlight_while_reading(copy_x, copy_y):
    # Programmer habit: ~42% of the time casually highlight a phrase/line while reading; ~58% skip it
    forced = os.path.exists(FORCE_HL_FLAG)
    if forced:
        try:
            os.remove(FORCE_HL_FLAG)
        except Exception:
            pass
    elif random.random() >= 0.42:
        return
    if copy_y < 160:
        return
    text_y = max(135, copy_y - random.randint(42, min(185, copy_y - 110)))
    start_x = max(260, min(720, copy_x + random.randint(10, 150)))

    if forced or random.random() < 0.68:
        # Casual drag-select half a line or 1-2 lines
        end_x = min(980, start_x + random.randint(110, 320))
        end_y = min(copy_y - 24, text_y + random.choice([0, 0, random.randint(14, 34)]))
        bezier_drag(start_x, text_y, end_x, end_y)
        time.sleep(random.uniform(0.55, 1.35))
        # Half the time click nearby blank area to clear selection before moving on
        if random.random() < 0.55:
            bezier_move(min(1140, end_x + random.randint(35, 110)), text_y + random.randint(-12, 18))
            time.sleep(random.uniform(0.05, 0.12))
            xdo("click", "1")
            time.sleep(random.uniform(0.18, 0.48))
    else:
        # Occasional quick double-click to highlight a single word while scanning
        bezier_move(start_x + random.randint(20, 180), text_y)
        time.sleep(random.uniform(0.06, 0.14))
        xdo("click", "--repeat", "2", "--delay", str(random.randint(55, 105)), "1")
        time.sleep(random.uniform(0.40, 1.10))


def human_scroll_until_bottom():
    # Center-left of chat stream works with sidebar open/closed AND Artifact panel open/closed
    bezier_move(random.randint(470, 660), random.randint(380, 600))
    time.sleep(random.uniform(0.05, 0.12))
    prev = grab_gray()
    if prev is None:
        return None
    for _ in range(22):
        for _ in range(random.randint(3, 6)):
            xdo("click", "5")
            time.sleep(random.uniform(0.028, 0.082))
        time.sleep(random.uniform(0.12, 0.29))
        cur = grab_gray()
        if cur is None:
            break
        changed = chat_changed_pixels(cur, prev)
        prev = cur
        if changed < 60:
            break
    return prev


def wait_if_user_moving_mouse(deadline, before_sig):
    # Sample :99 pointer before touching wheel/cursor; if user is moving mouse in VNC, yield until idle >= 1.6s.
    prev = get_mouse()
    warned = False
    last_move_ts = None
    while time.time() < deadline:
        now_clip = read_x99_clip()
        if now_clip and clip_sig(now_clip) != before_sig:
            return True
        time.sleep(0.22)
        cur = get_mouse()
        if abs(cur[0] - prev[0]) > 3 or abs(cur[1] - prev[1]) > 3:
            prev = cur
            last_move_ts = time.time()
            if not warned:
                print("STATUS:USER_MOUSE_ACTIVE_YIELD", flush=True)
                warned = True
            continue
        if last_move_ts is None or (time.time() - last_move_ts) >= 1.6:
            return False
    return False


def wait_for_reply_stable(prev_frame, deadline, before_sig, min_stable_s=2.0, max_initial_wait_s=18.0):
    t_enter = time.time()
    prev = prev_frame if prev_frame is not None else grab_gray()
    started = False
    stable_since = None
    had_activity = False

    while time.time() < deadline:
        time.sleep(random.uniform(0.58, 1.15))
        # If user already manually clicked Copy, exit immediately!
        now_clip = read_x99_clip()
        if before_sig != clip_sig(now_clip) and now_clip:
            return None, True, True

        cur = grab_gray()
        if cur is None:
            continue
        changed = chat_changed_pixels(cur, prev)
        if changed >= 85:
            started = True
            had_activity = True
            stable_since = None
        else:
            if started:
                if stable_since is None:
                    stable_since = time.time()
                elif time.time() - stable_since >= min_stable_s:
                    return cur, False, had_activity
            elif time.time() - t_enter >= max_initial_wait_s:
                return cur, False, had_activity
            elif time.time() - t_enter >= 3.5:
                # Ultra-fast short reply may have already finished before first diff sample
                if find_bottom_copy_button(cur, min_score=0.80) is not None:
                    return cur, False, True
        prev = cur
    return grab_gray(), False, had_activity


def click_and_verify(cx, cy, before_sig, expect_change):
    tx = cx + random.randint(-2, 2)
    ty = cy + random.randint(-2, 2)
    inp = _get_human_inp()
    if inp is not None and _human_core is not None:
        sw = getattr(inp, "screen_w", W)
        sh = getattr(inp, "screen_h", H)
        tx = max(0, min(sw - 1, int(round(tx))))
        ty = max(0, min(sh - 1, int(round(ty))))
        _human_core.human_move_and_click(
            inp, tx, ty, target_width=26.0,
            hover_ms=random.randint(55, 130),
            button_dwell_ms=random.randint(46, 86),
        )
    else:
        bezier_move(tx, ty)
        time.sleep(random.uniform(0.07, 0.15))
        xdo("click", "1")
    for _ in range(5):
        time.sleep(0.15)
        now_text = read_x99_clip()
        now_sig = clip_sig(now_text)
        if now_text and (not expect_change or now_sig != before_sig):
            return True, now_text
    return False, read_x99_clip()


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "wait"
    before_text = read_x99_clip()
    before_sig = clip_sig(before_text)

    ensure_claude_focused()

    if mode == "now":
        scrolled = human_scroll_until_bottom()
        gray = scrolled if scrolled is not None else grab_gray()
        if gray is None:
            print("ERR:NO_FRAME", file=sys.stderr)
            sys.exit(1)
        pt = find_bottom_copy_button(gray)
        if not pt:
            print("ERR:COPY_ICON_NOT_FOUND", file=sys.stderr)
            sys.exit(2)
        cx, cy, score = pt
        if os.path.exists(FORCE_HL_FLAG):
            human_maybe_highlight_while_reading(cx, cy)
        ok, _ = click_and_verify(cx, cy, before_sig, expect_change=False)
        _park_cursor_after_copy(gray, "composer")
        print(f"AUTO_COPIED_OK x={cx} y={cy} score={score:.3f} verified={ok}")
        sys.exit(0 if ok else 3)

    # Full closed-loop wait mode:
    # - Yields automatically whenever the user moves the mouse inside VNC
    # - Handles 1st-message welcome->chat layout jump & extended thinking/web-search pauses
    # - Handles ultra-short fast replies & long scrolling replies
    # - Exits cleanly if idle >= idle_limit_s with no visual change and no new clipboard content
    max_wait_arg = 0.0
    if len(sys.argv) > 2:
        try:
            max_wait_arg = float(sys.argv[2])
        except Exception:
            max_wait_arg = 0.0
    wait_budget = max(85.0, min(300.0, max_wait_arg)) if max_wait_arg > 0 else random.uniform(85.0, 105.0)
    idle_limit_s = max(38.0, min(95.0, wait_budget * 0.45)) if max_wait_arg > 110.0 else 38.0
    deadline = time.time() + wait_budget
    last_active_ts = time.time()
    time.sleep(random.uniform(1.1, 2.3))
    prev_frame = grab_gray()
    round_num = 0
    unchanged_clicks = 0

    while time.time() < deadline and unchanged_clicks < 6:
        round_num += 1
        # Randomized settle duration so Copy clicks NEVER happen at a fixed N-second interval
        stable_s = random.uniform(1.9, 4.4) if round_num == 1 else random.uniform(1.5, 3.1)
        init_wait = random.uniform(14.0, 20.0) if round_num == 1 else random.uniform(5.0, 8.5)

        gray, already_copied, had_activity = wait_for_reply_stable(
            prev_frame, deadline, before_sig, min_stable_s=stable_s, max_initial_wait_s=init_wait
        )
        if already_copied:
            print("AUTO_COPIED_ALREADY_BY_USER")
            sys.exit(0)
        if had_activity:
            last_active_ts = time.time()
        if gray is None:
            if time.time() - last_active_ts >= idle_limit_s:
                print("AUTO_COPY_IDLE_EXIT")
                sys.exit(0)
            time.sleep(random.uniform(0.8, 1.5))
            continue

        # Yield if user is actively moving the cursor inside :99 before we touch scroll or mouse
        if wait_if_user_moving_mouse(deadline, before_sig):
            print("AUTO_COPIED_ALREADY_BY_USER")
            sys.exit(0)

        # Scroll to guaranteed true bottom
        scrolled = human_scroll_until_bottom()
        gray = scrolled if scrolled is not None else gray
        prev_frame = gray

        # Confirm Claude didn't stream new tokens right as we reached the bottom
        time.sleep(random.uniform(0.45, 0.95))
        check_frame = grab_gray()
        if check_frame is not None and chat_changed_pixels(check_frame, gray) >= 100:
            prev_frame = check_frame
            last_active_ts = time.time()
            unchanged_clicks = 0
            print(f"STATUS:STILL_STREAMING round={round_num}", flush=True)
            continue

        pt = find_bottom_copy_button(gray)
        if not pt:
            # Exit cleanly if idle for >= idle_limit_s with no Copy icon & no screen activity
            if time.time() - last_active_ts >= idle_limit_s:
                print("AUTO_COPY_IDLE_EXIT")
                sys.exit(0)
            print(f"STATUS:WAITING_FOR_COPY_ICON round={round_num}", flush=True)
            time.sleep(random.uniform(1.8, 3.4))
            prev_frame = grab_gray()
            continue

        last_active_ts = time.time()
        cx, cy, score = pt
        # Natural human reading pause before clicking Copy (varies widely: 0.7s..3.2s, occasionally longer)
        pause = random.uniform(0.75, 2.9)
        if random.random() < 0.25:
            pause += random.uniform(1.1, 2.8)
        time.sleep(pause)

        # Check again right before moving cursor to highlight/click
        if wait_if_user_moving_mouse(deadline, before_sig):
            print("AUTO_COPIED_ALREADY_BY_USER")
            sys.exit(0)

        # Sometimes (~42%) casually highlight text while reading like a real developer
        human_maybe_highlight_while_reading(cx, cy)
        ok, new_text = click_and_verify(cx, cy, before_sig, expect_change=True)
        if ok:
            time.sleep(random.uniform(0.25, 0.85))
            # Don't robotically snap cursor back to the exact same spot every single time
            if random.random() < 0.65:
                _park_cursor_after_copy(gray, "composer")
            else:
                _park_cursor_after_copy(gray, "reading")
            print(f"AUTO_COPIED_OK x={cx} y={cy} score={score:.3f} round={round_num} len={len(new_text)}")
            sys.exit(0)

        # Clipboard unchanged: try 1 quick re-click (in case focus ate the first click)
        unchanged_clicks += 1
        print(f"STATUS:CLIP_UNCHANGED_RETRY round={round_num} clicks={unchanged_clicks} x={cx} y={cy} score={score:.3f}", flush=True)
        time.sleep(random.uniform(0.3, 0.75))
        ok2, new_text2 = click_and_verify(cx, cy, before_sig, expect_change=True)
        if ok2:
            time.sleep(random.uniform(0.25, 0.85))
            _park_cursor_after_copy(gray, "composer")
            print(f"AUTO_COPIED_OK x={cx} y={cy} score={score:.3f} round={round_num}b len={len(new_text2)}")
            sys.exit(0)

        # Likely clicked an OLD message's Copy button while new reply is still thinking/generating.
        # Park mouse off icon and wait a jittered interval for new output to arrive.
        _park_cursor_after_copy(gray, "composer")
        time.sleep(random.uniform(2.1, 3.8))
        prev_frame = grab_gray()

    print("ERR:COPY_TIMEOUT_OR_UNCHANGED", file=sys.stderr)
    sys.exit(2)


if __name__ == "__main__":
    main()
