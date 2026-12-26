#!/usr/bin/env python3
"""静默读屏截屏：自动滚到底部 → 向上滚动拼接长截图 → 只裁出最新一条 Claude 回复正文。

用法: x99-grab-chat.py <out.png>
输出: 灰度 PNG（深色主题自动反色，适度放大便于 OCR）。
"""
import ctypes
import os
import subprocess
import sys
import time

import numpy as np
from PIL import Image

W, H = 1600, 900                 # 启动时按 :99 真实根窗口尺寸刷新，以下为兜底默认值
MAIN_X0, MAIN_X1 = 443, 1305      # 主对话列（排除左侧栏与右侧滚动条）
VIEW_Y0, VIEW_Y1 = 46, 817        # 对话滚动视口（顶栏分隔线之下、输入框之上）
SIDEBAR_W = 256                   # Claude Desktop 左侧栏宽
CONTENT_W = 680                   # 对话内容列默认最大宽
ENV99 = {"DISPLAY": ":99", "PATH": "/usr/bin:/bin"}
TPL_PATH = "/usr/local/share/claude-copy-tpl.png"

TICKS_PER_STEP = 4                # 实测滚轮 1 格 = 120px；每次上滚 4 格 ≈ 480px，和 770px 视口保留 ~290px 重叠
MAX_FRAMES = 8                    # 最多拼接屏数（约 6 屏正文，裁后高度约 4000px）
INK_TH = 30                       # 与页面背景的通道差阈值（深/浅主题通用）
MUTED_RATIO = 0.78                # 对比度低于正文 78% 的文本行视为 UI 次要文字（时间戳/思考条/按钮行）
BUBBLE_LEFT = 651                 # 启动时按内容列左边界重算：气泡右对齐，代码块等容器左对齐
FOOTER_TOL = 10

# ---------------------------------------------------------------- X11 抓屏
_x11 = None


class XImage(ctypes.Structure):
    _fields_ = [
        ("width", ctypes.c_int), ("height", ctypes.c_int),
        ("xoffset", ctypes.c_int), ("format", ctypes.c_int),
        ("data", ctypes.POINTER(ctypes.c_ubyte)), ("byte_order", ctypes.c_int),
        ("bitmap_unit", ctypes.c_int), ("bitmap_bit_order", ctypes.c_int),
        ("bitmap_pad", ctypes.c_int), ("depth", ctypes.c_int),
        ("bytes_per_line", ctypes.c_int), ("bits_per_pixel", ctypes.c_int),
    ]


def _get_x11():
    global _x11
    if _x11 is None:
        x11 = ctypes.cdll.LoadLibrary("libX11.so.6")
        x11.XOpenDisplay.restype = ctypes.c_void_p
        x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
        x11.XDefaultRootWindow.restype = ctypes.c_ulong
        x11.XGetImage.argtypes = [
            ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_int,
            ctypes.c_uint, ctypes.c_uint, ctypes.c_ulong, ctypes.c_int,
        ]
        x11.XGetImage.restype = ctypes.c_void_p
        x11.XDestroyImage.argtypes = [ctypes.c_void_p]
        x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
        _x11 = x11
    return _x11


def grab_rgb():
    """抓取 :99 全屏 RGB (H,W,3) uint8；失败返回 None。"""
    x11 = _get_x11()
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
            # XImage 常见 BMP 字节序为 BGRX
            rgb = np.empty((H, W, 3), dtype=np.uint8)
            rgb[:, :, 0] = buf[:, :, 2]
            rgb[:, :, 1] = buf[:, :, 1]
            rgb[:, :, 2] = buf[:, :, 0]
            return rgb
        finally:
            x11.XDestroyImage(ptr)
    finally:
        x11.XCloseDisplay(dpy)


def _query_display_size():
    """从 X 读取 :99 当前根窗口尺寸；失败时退回 1600x900。"""
    try:
        out = subprocess.check_output(
            ["xdotool", "getdisplaygeometry"], env=ENV99, stderr=subprocess.DEVNULL, text=True, timeout=2
        ).split()
        if len(out) >= 2:
            return int(out[0]), int(out[1])
    except Exception:
        pass
    return 1600, 900


def _detect_input_rect(rgb):
    """在窗口底部找输入框圆角矩形，返回 (top, left, right)；用于动态推导滚动视口。"""
    if rgb is None:
        return None
    h, w, _ = rgb.shape
    cx = w // 2
    best = None
    for y in range(max(1, h - 85), max(1, h - 35)):
        row = rgb[y].astype(np.int16)
        px = row[cx]
        if int(px.max()) - int(px.min()) > 8 or not (35 <= int(px.mean()) <= 85):
            continue
        l = cx
        while l > 40 and int(np.abs(row[l - 1] - px).max()) < 12:
            l -= 1
        r = cx
        while r < w - 20 and int(np.abs(row[r + 1] - px).max()) < 12:
            r += 1
        if not (l < cx < r) or (r - l + 1) < 360:
            continue
        sx = min(r - 10, l + 8)
        fill = px
        top = y
        while top > int(h * 0.55) and int(np.abs(rgb[top - 1, sx].astype(np.int16) - fill).max()) < 14:
            top -= 1
        cand = (top, l, r)
        if best is None or (cand[2] - cand[1]) > (best[2] - best[1]):
            best = cand
    return best


def detect_layout(rgb=None, size=None):
    """根据 :99 真实分辨率/输入框位置计算裁剪参数，避免桌面尺寸变化后写死坐标失效。"""
    global W, H, MAIN_X0, MAIN_X1, VIEW_Y0, VIEW_Y1, BUBBLE_LEFT
    if rgb is not None:
        w, h = int(rgb.shape[1]), int(rgb.shape[0])
    elif size is not None:
        w, h = int(size[0]), int(size[1])
    else:
        w, h = _query_display_size()
    W, H = w, h
    sidebar = SIDEBAR_W if w >= 1100 else max(160, int(w * 0.22))
    rect = _detect_input_rect(rgb) if rgb is not None else None
    if rect:
        top, left, right = rect
        content_left, content_right = left, right
        view_y1 = max(120, top - 4)
    else:
        content_w = min(CONTENT_W, max(360, w - sidebar - 160))
        content_left = max(sidebar + 20, (w + sidebar) // 2 - content_w // 2)
        content_right = content_left + content_w
        view_y1 = max(120, h - 84)
    MAIN_X0 = max(sidebar + 14, content_left - 140)
    MAIN_X1 = min(w - 20, content_right + 45)
    VIEW_Y0 = 46
    VIEW_Y1 = view_y1
    BUBBLE_LEFT = content_left + max(56, int((content_right - content_left) * 0.10))
    return {
        "W": W, "H": H, "content": [content_left, content_right],
        "main": [MAIN_X0, MAIN_X1], "view_y": [VIEW_Y0, VIEW_Y1],
        "bubble_left": BUBBLE_LEFT, "detected": bool(rect),
    }


def viewport(rgb):
    return rgb[VIEW_Y0:VIEW_Y1, MAIN_X0:MAIN_X1, :].copy()


def luminance(rgb):
    f = rgb.astype(np.float32)
    return 0.299 * f[:, :, 0] + 0.587 * f[:, :, 1] + 0.114 * f[:, :, 2]


# ---------------------------------------------------------------- xdotool
def xdo(*args):
    subprocess.run(["xdotool", *args], env=ENV99, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def get_mouse():
    try:
        out = subprocess.check_output(["xdotool", "getmouselocation", "--shell"], env=ENV99, text=True)
        x = int([l.split("=")[1] for l in out.splitlines() if l.startswith("X=")][0])
        y = int([l.split("=")[1] for l in out.splitlines() if l.startswith("Y=")][0])
        return x, y
    except Exception:
        return None


def scroll_ticks(button, n, delay=0.025):
    # 单次 xdotool 连点（WSL 里每启动一次 xdotool 约 0.1s，逐次调用会很慢）
    ms = max(1, int(round(delay * 1000)))
    xdo("click", "--repeat", str(int(n)), "--delay", str(ms), str(button))


def vp_changed(a_rgb, b_rgb):
    la = luminance(a_rgb[VIEW_Y0:VIEW_Y1, MAIN_X0:MAIN_X1, :])
    lb = luminance(b_rgb[VIEW_Y0:VIEW_Y1, MAIN_X0:MAIN_X1, :])
    return int(np.count_nonzero(np.abs(la - lb) > 12.0))


def scroll_to_bottom():
    """滚轮到对话最底部（页面不再变化），返回底部整屏 RGB。"""
    prev = grab_rgb()
    if prev is None:
        return None
    for _ in range(16):
        scroll_ticks(5, 20, 0.022)
        time.sleep(0.30)
        cur = grab_rgb()
        if cur is None:
            return prev
        if vp_changed(cur, prev) < 40:
            return cur
        prev = cur
    return prev


# ---------------------------------------------------------------- 拼接对齐
def compute_shift(prev_vp, new_vp):
    """向上滚动后，new 内容相对 prev 下移了多少像素（找到 s 使 prev[y] ≈ new[y+s]）。"""
    h = prev_vp.shape[0]
    # 视口底部固定叠加层（输入框渐隐遮罩 / “You are out of free messages”额度横幅）不随滚动移动，不参与比对
    trim_bottom = 76
    hh = h - trim_bottom
    a = luminance(prev_vp[:hh, ::3, :])
    b = luminance(new_vp[:hh, ::3, :])
    pa = a.mean(axis=1)
    pb = b.mean(axis=1)
    pa = pa - pa.mean()
    pb = pb - pb.mean()
    max_s = hh - 110
    min_s = 12
    if max_s <= min_s:
        return 0, 1e9
    prof_costs = []
    for s in range(min_s, max_s + 1):
        ov = hh - s
        d = float(np.mean(np.abs(pa[:ov] - pb[s:])))
        prof_costs.append((d, s))
    prof_costs.sort(key=lambda t: t[0])
    # 用行亮度轮廓粗筛候选，再用像素级 2D 差精排（排除重复段落造成的误配）
    cands = []
    for _, s in prof_costs[:6]:
        ov = hh - s
        d2 = float(np.mean(np.abs(a[:ov] - b[s:s + ov])))
        cands.append((d2, s))
    # 额外补上预期步长附近的候选（4 格 ≈ 480px）
    for s0 in (TICKS_PER_STEP * 120,):
        for s in range(max(min_s, s0 - 70), min(max_s, s0 + 70) + 1, 4):
            ov = hh - s
            d2 = float(np.mean(np.abs(a[:ov] - b[s:s + ov])))
            if d2 < 4.0:
                cands.append((d2, s))
    cands.sort(key=lambda t: t[0])
    return cands[0][1], cands[0][0]


# ---------------------------------------------------------------- 版面分析
def analyze_canvas(canvas, footer_range):
    """分析纵向拼接图：返回 (content_top, content_bottom, complete, x0, x1, debug)。

    canvas: (hc, w, 3) uint8，主对话列局部坐标；footer_range=(fy0,fy1) 为最新回复底部按钮行所在行。
    规则：正文文本亮而白（对比度高）；时间戳/思考条/按钮行是弱对比 UI 文字（muted）；
    用户消息气泡或正文容器（代码块等）有区别于页面底色的填充背景。
    """
    v = canvas.astype(np.int16)
    hc, w, _ = v.shape
    # 背景色：取右侧留白列（x abs 1172..1200）的众数色
    gutter = v[:, max(0, w - 28):w, :]
    q = gutter.reshape(-1, 3) // 4
    vals, counts = np.unique(q, axis=0, return_counts=True)
    mode = vals[counts.argmax()] * 4
    gm = gutter.reshape(-1, 3)
    near = np.abs(gm - mode).max(axis=1) <= 6
    bg = gm[near].mean(axis=0) if near.any() else mode.astype(np.float32)

    diff = np.abs(v - bg).max(axis=2).astype(np.float32)
    lum = (0.299 * v[:, :, 0] + 0.587 * v[:, :, 1] + 0.114 * v[:, :, 2]).astype(np.float32)
    bglum = float(0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2])
    ink = diff > INK_TH

    # 1) 文本行带
    rowcnt = ink.sum(axis=1)
    raw = []
    inb = False
    ys = 0
    for y in range(hc):
        if rowcnt[y] > 2 and not inb:
            inb = True
            ys = y
        elif rowcnt[y] <= 2 and inb:
            inb = False
            raw.append([ys, y - 1])
    if inb:
        raw.append([ys, hc - 1])
    bands = []
    for b in raw:
        if bands and b[0] - bands[-1][1] - 1 <= 2:
            bands[-1][1] = b[1]
        else:
            bands.append(b)

    # 2) 填充背景区（用户气泡 / 代码块 / 卡片）：与底色差 4~30 且横向成片
    fillmask = (diff >= 4) & (diff <= 30)
    fillrow = fillmask.sum(axis=1)
    fraw = []
    inb = False
    ys = 0
    for y in range(hc):
        if fillrow[y] > 250 and not inb:
            inb = True
            ys = y
        elif fillrow[y] <= 250 and inb:
            inb = False
            if y - ys >= 6:
                fraw.append([ys, y - 1])
    if inb and hc - ys >= 6:
        fraw.append([ys, hc - 1])
    # 文本行会把填充区切碎，按 26px 内间隙合并
    merged = []
    for r in fraw:
        if merged and r[0] - merged[-1][1] <= 26:
            merged[-1][1] = r[1]
        else:
            merged.append(r)
    fregs = []
    for r in merged:
        rows = r[1] - r[0] + 1
        if rows < 10:
            continue
        sub = fillmask[r[0]:r[1] + 1]
        colsum = sub.sum(axis=0)
        cols = np.where(colsum > rows * 0.12)[0]
        if len(cols) < 80:
            continue
        fx0 = int(cols.min())
        fx1 = int(cols.max())
        fregs.append({"y0": r[0], "y1": r[1], "x0": fx0, "x1": fx1,
                      "kind": "bubble" if fx0 + MAIN_X0 >= BUBBLE_LEFT else "container"})

    # 3) 行带属性
    info = []
    for y0, y1 in bands:
        m = ink[y0:y1 + 1]
        xs = np.where(m.any(axis=0))[0]
        if len(xs) == 0:
            continue
        l = lum[y0:y1 + 1][m]
        cp90 = float(np.percentile(np.abs(l - bglum), 90))
        reg = ""
        for r in fregs:
            if not (y1 < r["y0"] or y0 > r["y1"]):
                reg = r["kind"]
                break
        info.append({"y0": y0, "y1": y1, "x0": int(xs.min()), "x1": int(xs.max()),
                     "h": y1 - y0 + 1, "n": int(m.sum()), "cp90": cp90, "reg": reg})
    if not info:
        return None
    cvals = [b["cp90"] for b in info if b["cp90"] > 0]
    cmax = float(np.percentile(cvals, 95)) if cvals else 1.0
    for b in info:
        b["muted"] = b["cp90"] < MUTED_RATIO * cmax

    # 4) 从最新回复的底部按钮行向上回溯
    fs, fe = footer_range
    above = [b for b in info if b["y1"] < fs - 2]
    content_top = None
    content_bottom = None
    complete = False
    boundary = "canvas_top"
    for b in reversed(above):
        reg = b["reg"]
        if reg == "bubble":
            complete = True
            boundary = "bubble"
            break
        if b["muted"] and b["h"] >= 8 and reg != "container":
            if content_bottom is None:
                continue  # 紧贴底部按钮行的次要 UI 文字（如引用来源/时间戳）
            complete = True
            boundary = "muted"
            break
        # 正文 / 代码块容器 / 细分隔线
        if content_bottom is None:
            content_bottom = b["y1"]
        content_top = b["y0"]
    if content_top is None or content_bottom is None:
        return None
    if content_bottom <= content_top:
        content_bottom = content_top

    # 5) 裁剪框：纵向正文上下加留白；横向收紧到正文墨迹 + 容器背景
    xmin, xmax = 10 ** 9, -1
    sub = ink[content_top:content_bottom + 1]
    cols = np.where(sub.any(axis=0))[0]
    if len(cols):
        xmin, xmax = int(cols.min()), int(cols.max())
    for r in fregs:
        if r["kind"] != "container":
            continue
        if not (r["y1"] < content_top or r["y0"] > content_bottom):
            xmin = min(xmin, r["x0"])
            xmax = max(xmax, r["x1"])
    if xmax < xmin:
        xmin, xmax = 0, w - 1
    pad_x = 14
    x0 = max(0, xmin - pad_x)
    x1 = min(w - 1, xmax + pad_x)
    top = max(0, content_top - 6)
    bottom = min(hc - 1, content_bottom + 8)
    dbg = {"bands": len(info), "cmax": round(cmax, 1), "boundary": boundary,
           "y0": content_top, "y1": content_bottom,
           "text_y": (top, bottom), "x": (x0, x1), "fill": [(r["kind"], r["y0"], r["y1"], r["x0"]) for r in fregs]}
    return {"top": top, "bottom": bottom, "x0": x0, "x1": x1,
            "complete": complete, "debug": dbg}


# ---------------------------------------------------------------- 复制按钮锚点（模板匹配）
_BASE_TPL = None


def _get_tpl():
    global _BASE_TPL
    if _BASE_TPL is None:
        _BASE_TPL = Image.open(TPL_PATH).convert("L")
    return _BASE_TPL


def _ncc_fft(roi, tpl):
    rh, rw = roi.shape
    th, tw = tpl.shape
    sh, sw = rh - th + 1, rw - tw + 1
    if sh <= 0 or sw <= 0:
        return None
    t_zero = tpl - tpl.mean()
    t_norm = float(np.sqrt(np.sum(t_zero * t_zero))) + 1e-6
    fh = 1 << (rh + th - 1).bit_length()
    fw = 1 << (rw + tw - 1).bit_length()
    conv = np.fft.irfft2(
        np.fft.rfft2(roi, s=(fh, fw)) * np.fft.rfft2(t_zero[::-1, ::-1], s=(fh, fw)),
        s=(fh, fw),
    )
    num = conv[th - 1: th - 1 + sh, tw - 1: tw - 1 + sw]
    roi64 = roi.astype(np.float64)
    s1 = np.pad(roi64, ((1, 0), (1, 0))).cumsum(axis=0).cumsum(axis=1)
    s2 = np.pad(roi64 * roi64, ((1, 0), (1, 0))).cumsum(axis=0).cumsum(axis=1)
    win_sum = s1[th:, tw:] - s1[:-th, tw:] - s1[th:, :-tw] + s1[:-th, :-tw]
    win_sq = s2[th:, tw:] - s2[:-th, tw:] - s2[th:, :-tw] + s2[:-th, :-tw]
    n_pix = float(th * tw)
    var = np.maximum(win_sq - (win_sum * win_sum) / n_pix, 1e-6)
    return np.abs(num / (np.sqrt(var) * t_norm)).astype(np.float32)


def find_copy_anchor(full_gray, min_score=0.74):
    """在完整截屏灰度图上找最下方（最新回复）的复制图标中心 (cx,cy)。"""
    if _BASE_TPL is None and not os.path.exists(TPL_PATH):
        return None
    try:
        base_tpl = _get_tpl()
    except Exception:
        return None
    x_off = max(0, MAIN_X0 - 40)
    x_end = min(full_gray.shape[1], MAIN_X1 + 20)
    y_off = 50
    y_end = min(full_gray.shape[0], VIEW_Y1)
    roi = full_gray[y_off:y_end, x_off:x_end]
    if roi.size == 0:
        return None
    best = None
    for scale in (1.0, 0.9, 1.1):
        tw = max(10, int(round(base_tpl.width * scale)))
        th = max(10, int(round(base_tpl.height * scale)))
        tpl = np.array(base_tpl.resize((tw, th), Image.BILINEAR), dtype=np.float32)
        ncc = _ncc_fft(roi, tpl)
        if ncc is None:
            continue
        ys, xs = np.where(ncc >= min_score)
        for i in range(len(ys)):
            cy = y_off + int(ys[i]) + th // 2
            score = float(ncc[ys[i], xs[i]])
            if best is None or cy > best[1] + 18 or (abs(cy - best[1]) <= 18 and score > best[2]):
                best = (x_off + int(xs[i]) + tw // 2, cy, score)
        if scale == 1.0 and best is not None and best[2] >= 0.82:
            break
    return best


def find_footer_band(gray_full, vp_rgb):
    """定位最新回复底部按钮行的局部 y 范围（viewport 局部坐标）。返回 (fy0, fy1, how)。"""
    anchor = find_copy_anchor(gray_full)
    if anchor:
        cy = anchor[1]
        fy0 = cy - 7 - VIEW_Y0
        fy1 = cy + 7 - VIEW_Y0
        if 0 <= fy0 < VIEW_Y1 - VIEW_Y0:
            return fy0, fy1, "copy-icon"
    # 兜底：底部最新正文行下方最近的一条弱对比小字行即按钮/时间戳行
    info = _bands_simple(vp_rgb)
    if not info:
        return None
    bright = [b for b in info if not b["muted"] and b["h"] >= 9]
    if not bright:
        return None
    last_br = bright[-1]["y1"]
    for b in info:
        if b["y0"] > last_br + 4 and b["muted"]:
            return b["y0"] - 2, b["y1"] + 2, "muted-belt"
    return None


def _bands_simple(vp):
    v = vp.astype(np.int16)
    hc, w, _ = v.shape
    gutter = v[:, w - 28:w, :].reshape(-1, 3)
    q = gutter // 4
    vals, counts = np.unique(q, axis=0, return_counts=True)
    bg = (vals[counts.argmax()] * 4 + 2).astype(np.float32)
    diff = np.abs(v - bg).max(axis=2)
    lum = luminance(vp)
    bglum = float(0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2])
    ink = diff > INK_TH
    rc = ink.sum(axis=1)
    bands = []
    inb = False
    ys = 0
    for y in range(hc):
        if rc[y] > 2 and not inb:
            inb = True
            ys = y
        elif rc[y] <= 2 and inb:
            inb = False
            bands.append((ys, y - 1))
    if inb:
        bands.append((ys, hc - 1))
    out = []
    for y0, y1 in bands:
        m = ink[y0:y1 + 1]
        if not m.any():
            continue
        l = lum[y0:y1 + 1][m]
        out.append({"y0": y0, "y1": y1, "h": y1 - y0 + 1,
                    "cp90": float(np.percentile(np.abs(l - bglum), 90))})
    if not out:
        return []
    cmax = float(np.percentile([b["cp90"] for b in out], 95)) or 1.0
    for b in out:
        b["muted"] = b["cp90"] < MUTED_RATIO * cmax
    return out


# ---------------------------------------------------------------- 主流程
def save_crop(canvas, r, out_path):
    crop = canvas[r["top"]:r["bottom"] + 1, r["x0"]:r["x1"] + 1, :].astype(np.float32)
    gray = (0.299 * crop[:, :, 0] + 0.587 * crop[:, :, 1] + 0.114 * crop[:, :, 2]).astype(np.uint8)
    if float(np.median(gray)) < 120.0:
        gray = 255 - gray
    hc, wc = gray.shape
    if hc <= 2600:
        scale = 1.5
    else:
        scale = max(1.0, min(1.5, 4096.0 / hc))
    im = Image.fromarray(gray)
    if abs(scale - 1.0) > 0.01:
        im = im.resize((max(1, int(round(wc * scale))), max(1, int(round(hc * scale)))), Image.LANCZOS)
    im.save(out_path)
    return gray.shape, im.size, scale


def old_fallback(rgb, out_path):
    """极端情况兜底：按当前动态布局裁剪单屏正文区域。"""
    y0 = min(max(0, VIEW_Y0 + 14), max(0, rgb.shape[0] - 1))
    y1 = min(rgb.shape[0], max(y0 + 1, VIEW_Y1))
    x0 = min(max(0, MAIN_X0), max(0, rgb.shape[1] - 1))
    x1 = min(rgb.shape[1], max(x0 + 1, MAIN_X1))
    crop = rgb.astype(np.float32)[y0:y1, x0:x1, :]
    gray = (0.114 * crop[:, :, 0] + 0.587 * crop[:, :, 1] + 0.299 * crop[:, :, 2]).astype(np.uint8)
    if float(np.median(gray)) < 120.0:
        gray = 255 - gray
    im = Image.fromarray(gray).resize((int(gray.shape[1] * 1.5), int(gray.shape[0] * 1.5)), Image.LANCZOS)
    im.save(out_path)


def main():
    out_path = sys.argv[1] if len(sys.argv) > 1 else "/tmp/x99-chat-crop.png"
    orig_mouse = get_mouse()
    rgb = None
    P = 0
    frames = 1
    try:
        # 先按真实屏幕尺寸抓一帧，再用输入框位置检测精确刷新布局；之后每次 grab_rgb 都用新尺寸
        dims = _query_display_size()
        detect_layout(None, dims)
        probe = grab_rgb()
        if probe is not None:
            layout = detect_layout(probe)
        else:
            layout = detect_layout(None, dims)
        xdo("mousemove", str((MAIN_X0 + MAIN_X1) // 2), str((VIEW_Y0 + VIEW_Y1) // 2))
        time.sleep(0.12)
        bottom_full = scroll_to_bottom()
        if bottom_full is None:
            raise RuntimeError("NO_FRAME")
        rgb = bottom_full
        footer = find_footer_band(luminance(bottom_full), viewport(bottom_full))
        if not footer:
            raise RuntimeError("NO_FOOTER_ANCHOR")
        fy0, fy1, fhow = footer
        canvas = viewport(bottom_full)
        vh = canvas.shape[0]
        footer_local = (fy0, fy1)
        per_frame_shift = TICKS_PER_STEP * 120  # 每格约 120px
        prev_vp = canvas
        P = 0
        frames = 1
        r = None
        top_reached = False
        shift_log = []

        for _ in range(MAX_FRAMES - 1):
            r = analyze_canvas(canvas, footer_local)
            if r and r["complete"]:
                break
            # 还需向上滚动更多内容
            scroll_ticks(4, TICKS_PER_STEP)
            time.sleep(0.34)
            new_full = grab_rgb()
            if new_full is None:
                break
            new_vp = viewport(new_full)
            s, cost = compute_shift(prev_vp, new_vp)
            shift_log.append((s, round(cost, 2)))
            if s <= 6 or cost > 6.0:
                top_reached = True
                break
            if s > vh - 150:
                # 位移过大、重叠不足：放弃这一帧（回到上一位置）
                scroll_ticks(5, TICKS_PER_STEP)
                time.sleep(0.30)
                top_reached = True
                break
            canvas = np.concatenate([new_vp[:s], canvas], axis=0)
            P += s
            prev_vp = new_vp
            frames += 1
            footer_local = (fy0 + P, fy1 + P)
            r = None

        if r is None:
            r = analyze_canvas(canvas, footer_local)
        if r is None:
            raise RuntimeError("NO_CONTENT")
        # 若先遇到了顶部（滚动不动）但分析时仍认为不完整：接受当前画布顶部
        # （analyze_canvas 已经返回从画布内最高正文行到按钮行的范围）
        src_shape, out_size, scale = save_crop(canvas, r, out_path)
        print(
            f"GRAB_OK frames={frames} scrollPx={P} shifts={shift_log} "
            f"how={fhow} complete={r['complete']} boundary={r['debug']['boundary']} "
            f"cropY=({r['top']},{r['bottom']}) cropX=({r['x0']},{r['x1']}) "
            f"src={src_shape} out={out_size} scale={scale:.2f} topReached={top_reached}"
        )
        return 0
    except Exception as e:
        # 兜底：用最近一帧（或现抓一帧）走旧裁剪，保证读屏不中断
        try:
            rgb = rgb if rgb is not None else grab_rgb()
            if rgb is not None:
                old_fallback(rgb, out_path)
                print(f"GRAB_FALLBACK {type(e).__name__}: {e}")
                return 0
        except Exception:
            pass
        sys.stderr.write(f"GRAB_ERR {type(e).__name__}: {e}\n")
        return 1
    finally:
        # Only scroll back to bottom when we actually scrolled upward (P > 0).
        if P > 0:
            try:
                prev = grab_rgb()
                if prev is not None:
                    max_steps = min(12, frames + 6)
                    for _ in range(max_steps):
                        scroll_ticks(5, 20, 0.020)
                        time.sleep(0.24)
                        cur = grab_rgb()
                        if cur is None:
                            break
                        if vp_changed(cur, prev) < 40:
                            break
                        prev = cur
            except Exception:
                pass
        if orig_mouse:
            try:
                xdo("mousemove", str(orig_mouse[0]), str(orig_mouse[1]))
            except Exception:
                pass


if __name__ == "__main__":
    sys.exit(main())