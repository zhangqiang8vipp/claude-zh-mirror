#!/usr/bin/env python3
import ctypes
import hashlib
import random
import subprocess
import sys
import time
import numpy as np
from PIL import Image

TPL_PATH = "/usr/local/share/claude-copy-tpl.png"
W, H = 1280, 960
ENV99 = {"DISPLAY": ":99", "PATH": "/usr/bin:/bin"}

x11 = ctypes.cdll.LoadLibrary("libX11.so.6")
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
x11.XDefaultRootWindow.restype = ctypes.c_ulong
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
        ptr = x11.XGetImage(dpy, root, 0, 0, W, H, 0xFFFFFFFF, 2)
        if not ptr:
            return None
        try:
            ximg = ctypes.cast(ptr, ctypes.POINTER(XImage)).contents
            buf = np.ctypeslib.as_array(ximg.data, shape=(H, W, 4))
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
    if a is None or b is None:
        return 0
    diff = np.abs(a[65:885, 160:1180] - b[65:885, 160:1180])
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
    # Wide ROI covers: sidebar collapsed/expanded, zoomed UI, short/long replies, split Artifact panel
    x_off, y_off = 60, 80
    roi = gray[y_off:910, x_off:880]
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
    try:
        out = subprocess.check_output(
            ["xdotool", "getmouselocation", "--shell"], env=ENV99, text=True
        )
        x = int([l.split("=")[1] for l in out.splitlines() if l.startswith("X=")][0])
        y = int([l.split("=")[1] for l in out.splitlines() if l.startswith("Y=")][0])
        return x, y
    except Exception:
        return 640, 880


def bezier_move(tx, ty):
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


def human_scroll_until_bottom():
    # Center-left of chat stream works with sidebar open/closed AND Artifact panel open/closed
    bezier_move(random.randint(470, 660), random.randint(380, 600))
    time.sleep(random.uniform(0.05, 0.12))
    prev = grab_gray()
    if prev is None:
        return None
    for _ in range(22):
        for _ in range(random.randint(4, 6)):
            xdo("click", "5")
            time.sleep(random.uniform(0.03, 0.065))
        time.sleep(0.16)
        cur = grab_gray()
        if cur is None:
            break
        changed = chat_changed_pixels(cur, prev)
        prev = cur
        if changed < 60:
            break
    return prev


def wait_for_reply_stable(prev_frame, deadline, before_sig, min_stable_s=2.0, max_initial_wait_s=18.0):
    t_enter = time.time()
    prev = prev_frame if prev_frame is not None else grab_gray()
    started = False
    stable_since = None

    while time.time() < deadline:
        time.sleep(0.75)
        # If user already manually clicked Copy, exit immediately!
        if before_sig != clip_sig(read_x99_clip()) and read_x99_clip():
            return None, True

        cur = grab_gray()
        if cur is None:
            continue
        changed = chat_changed_pixels(cur, prev)
        if changed >= 85:
            started = True
            stable_since = None
        else:
            if started:
                if stable_since is None:
                    stable_since = time.time()
                elif time.time() - stable_since >= min_stable_s:
                    return cur, False
            elif time.time() - t_enter >= max_initial_wait_s:
                return cur, False
            elif time.time() - t_enter >= 3.5:
                # Ultra-fast short reply may have already finished before first diff sample
                if find_bottom_copy_button(cur, min_score=0.80) is not None:
                    return cur, False
        prev = cur
    return grab_gray(), False


def click_and_verify(cx, cy, before_sig, expect_change):
    bezier_move(cx + random.randint(-2, 2), cy + random.randint(-2, 2))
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
        ok, _ = click_and_verify(cx, cy, before_sig, expect_change=False)
        bezier_move(random.randint(520, 740), random.randint(876, 898))
        print(f"AUTO_COPIED_OK x={cx} y={cy} score={score:.3f} verified={ok}")
        sys.exit(0 if ok else 3)

    # Full closed-loop wait mode:
    # - Handles 1st-message welcome->chat layout jump & extended thinking/web-search pauses
    # - Handles ultra-short fast replies & long scrolling replies
    # - Handles sidebar open/closed, Artifact split-pane, and Ctrl+/-/0 zoom
    # - Verifies X11 clipboard actually changed; retries if old Copy button was clicked or focus ate click
    deadline = time.time() + 180.0
    time.sleep(1.5)
    prev_frame = grab_gray()
    round_num = 0
    unchanged_clicks = 0

    while time.time() < deadline and unchanged_clicks < 6:
        round_num += 1
        stable_s = 2.0 if round_num == 1 else 1.7
        init_wait = 16.0 if round_num == 1 else 6.0

        gray, already_copied = wait_for_reply_stable(
            prev_frame, deadline, before_sig, min_stable_s=stable_s, max_initial_wait_s=init_wait
        )
        if already_copied:
            print("AUTO_COPIED_ALREADY_BY_USER")
            sys.exit(0)
        if gray is None:
            time.sleep(1.0)
            continue

        # Scroll to guaranteed true bottom
        scrolled = human_scroll_until_bottom()
        gray = scrolled if scrolled is not None else gray
        prev_frame = gray

        # Confirm Claude didn't stream new tokens right as we reached the bottom
        time.sleep(0.55)
        check_frame = grab_gray()
        if check_frame is not None and chat_changed_pixels(check_frame, gray) >= 100:
            prev_frame = check_frame
            unchanged_clicks = 0
            print(f"STATUS:STILL_STREAMING round={round_num}", flush=True)
            continue

        pt = find_bottom_copy_button(gray)
        if not pt:
            # No copy icon visible yet -> Claude is still thinking / searching / first message loading!
            # Do NOT burn unchanged_clicks; keep waiting patiently until deadline.
            print(f"STATUS:WAITING_FOR_COPY_ICON round={round_num}", flush=True)
            time.sleep(2.2)
            prev_frame = grab_gray()
            continue

        cx, cy, score = pt
        time.sleep(random.uniform(0.22, 0.48))
        ok, new_text = click_and_verify(cx, cy, before_sig, expect_change=True)
        if ok:
            time.sleep(random.uniform(0.15, 0.30))
            bezier_move(random.randint(520, 740), random.randint(876, 898))
            print(f"AUTO_COPIED_OK x={cx} y={cy} score={score:.3f} round={round_num} len={len(new_text)}")
            sys.exit(0)

        # Clipboard unchanged: try 1 quick re-click (in case focus ate the first click)
        unchanged_clicks += 1
        print(f"STATUS:CLIP_UNCHANGED_RETRY round={round_num} clicks={unchanged_clicks} x={cx} y={cy} score={score:.3f}", flush=True)
        time.sleep(0.35)
        ok2, new_text2 = click_and_verify(cx, cy, before_sig, expect_change=True)
        if ok2:
            time.sleep(random.uniform(0.15, 0.30))
            bezier_move(random.randint(520, 740), random.randint(876, 898))
            print(f"AUTO_COPIED_OK x={cx} y={cy} score={score:.3f} round={round_num}b len={len(new_text2)}")
            sys.exit(0)

        # Likely clicked an OLD message's Copy button while new reply is still thinking/generating.
        # Park mouse back in input box and wait for new output to arrive.
        bezier_move(random.randint(520, 740), random.randint(876, 898))
        time.sleep(2.5)
        prev_frame = grab_gray()

    print("ERR:COPY_TIMEOUT_OR_UNCHANGED", file=sys.stderr)
    sys.exit(2)


if __name__ == "__main__":
    main()
