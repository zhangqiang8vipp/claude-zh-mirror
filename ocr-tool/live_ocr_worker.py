#!/usr/bin/env python3
"""常驻实时 OCR 进程：RapidOCR PP-OCRv6（DirectML GPU / CPU 回退），逐行 JSON 通信。

协议（stdin 每行一个 JSON）：
  {"id": 1, "path": "C:/.../screen.png", "force": false}
  {"cmd": "reset"}
  {"cmd": "quit"}

stdout 每行一个 JSON：
  {"id": 1, "ok": true, "width": 1600, "height": 900, "elapsedMs": 520,
   "engine": "ppocrv6-directml", "items": [{"text": "...", "x0": .., "y0": .., "x1": .., "y1": .., "score": ..}]}
  或帧变化过小（噪点/闪烁光标/鼠标微动）时：
  {"id": 1, "ok": true, "unchanged": true, "reason": "micro-change", "changedPx": 161,
   "width": 1600, "height": 900, "elapsedMs": 4, "engine": "ppocrv6-directml", "items": []}
"""
import base64
import contextlib
import json
import logging
import os
import sys
import time

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")
# Force any library logging to stderr so stdout carries only pure JSON lines.
logging.basicConfig(stream=sys.stderr, level=logging.ERROR)
os.environ.setdefault("NO_PROXY", "modelscope.cn,www.modelscope.cn")

TILE_SIZE = 32
DIFF_CH_THRESHOLD = 18
TILE_MIN_PX = 6
MICRO_MAX_CHANGED_PX = 600
MICRO_MAX_CLUSTERS = 3
MICRO_MAX_CLUSTER_SPAN = 2
PARTIAL_DIRTY_RATIO = 0.15


def analyze_frame_diff(prev_rgb, curr_rgb):
    import numpy as np

    if prev_rgb is None or prev_rgb.shape != curr_rgb.shape:
        return None, 0, 0
    # Unsigned abs diff without allocating full int16 RGB copies.
    delta = np.maximum(curr_rgb, prev_rgb) - np.minimum(curr_rgb, prev_rgb)
    mask = delta.max(axis=2) > DIFF_CH_THRESHOLD
    changed_px = int(mask.sum())
    if changed_px == 0:
        return [], 0, 1

    h, w = mask.shape
    gh = (h + TILE_SIZE - 1) // TILE_SIZE
    gw = (w + TILE_SIZE - 1) // TILE_SIZE
    pad_h = gh * TILE_SIZE - h
    pad_w = gw * TILE_SIZE - w
    if pad_h or pad_w:
        padded = np.pad(mask, ((0, pad_h), (0, pad_w)), mode="constant", constant_values=False)
    else:
        padded = mask
    counts = padded.reshape(gh, TILE_SIZE, gw, TILE_SIZE).sum(axis=(1, 3))
    ys, xs = np.nonzero(counts >= TILE_MIN_PX)
    dirty = [(int(x), int(y)) for x, y in zip(xs.tolist(), ys.tolist())]
    return dirty, changed_px, gh * gw


def is_micro_change(changed_px, dirty_tiles):
    if changed_px <= 0 or not dirty_tiles:
        return True
    max_tiles = MICRO_MAX_CLUSTERS * MICRO_MAX_CLUSTER_SPAN * MICRO_MAX_CLUSTER_SPAN
    if changed_px > MICRO_MAX_CHANGED_PX or len(dirty_tiles) > max_tiles:
        return False
    remaining = set(dirty_tiles)
    clusters = 0
    while remaining:
        clusters += 1
        if clusters > MICRO_MAX_CLUSTERS:
            return False
        start = remaining.pop()
        stack = [start]
        min_x = max_x = start[0]
        min_y = max_y = start[1]
        while stack:
            cx, cy = stack.pop()
            if cx < min_x:
                min_x = cx
            if cx > max_x:
                max_x = cx
            if cy < min_y:
                min_y = cy
            if cy > max_y:
                max_y = cy
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    nb = (cx + dx, cy + dy)
                    if nb in remaining:
                        remaining.remove(nb)
                        stack.append(nb)
        if (max_x - min_x + 1) > MICRO_MAX_CLUSTER_SPAN or (max_y - min_y + 1) > MICRO_MAX_CLUSTER_SPAN:
            return False
    return True


def make_engine():
    from rapidocr import ModelType, OCRVersion, RapidOCR

    base = {
        "Global.use_cls": False,
        "Global.log_level": "error",
        "Det.model_type": ModelType.SMALL,
        "Det.ocr_version": OCRVersion.PPOCRV6,
        "Rec.model_type": ModelType.SMALL,
        "Rec.ocr_version": OCRVersion.PPOCRV6,
    }
    try:
        import onnxruntime as ort

        providers = ort.get_available_providers()
    except Exception:
        providers = []
    if "DmlExecutionProvider" in providers:
        try:
            with contextlib.redirect_stdout(sys.stderr):
                engine = RapidOCR(params=dict(base, **{"EngineConfig.onnxruntime.use_dml": True}))
            return engine, "ppocrv6-directml", True
        except Exception as e:
            sys.stderr.write(f"DirectML OCR init failed, falling back to CPU: {e}\n")
    with contextlib.redirect_stdout(sys.stderr):
        return RapidOCR(params=base), "ppocrv6-cpu", False


def make_layout_engine(use_dml=True):
    try:
        from rapid_layout import EngineType, ModelType, RapidLayout

        for lg_name in ("rapid_layout", "RapidLayout"):
            logging.getLogger(lg_name).setLevel(logging.ERROR)
        with contextlib.redirect_stdout(sys.stderr):
            engine = RapidLayout(
                model_type=ModelType.PP_DOC_LAYOUTV3,
                engine_type=EngineType.ONNXRUNTIME,
                engine_cfg={"use_dml": bool(use_dml)},
                conf_thresh=0.40,
            )
        return engine, "doclayoutv3"
    except Exception as e:
        sys.stderr.write(f"PP-DocLayoutV3 init skipped: {e}\n")
        return None, None


LAYOUT_SKIP_LABELS = {
    "algorithm",
    "display_formula",
    "inline_formula",
    "formula_number",
    "seal",
    "image",
    "chart",
}
LAYOUT_HEADING_LABELS = {"doc_title", "paragraph_title", "figure_title"}
NON_UNIFORM_P75_THRESH = 12.0
NON_UNIFORM_SIDE_THRESH = 6.0
MAX_INPAINT_PATCHES = 20
MAX_INPAINT_AREA = 250000


def warmup(engine, layout_engine=None):
    try:
        from PIL import Image, ImageDraw

        img = Image.new("RGB", (320, 96), (24, 24, 28))
        draw = ImageDraw.Draw(img)
        draw.text((16, 20), "Search Projects Settings", fill=(235, 235, 235))
        draw.text((16, 50), "Claude Code Docs Update", fill=(200, 200, 200))
        with contextlib.redirect_stdout(sys.stderr):
            engine(img)
            if layout_engine is not None:
                layout_engine(img)
    except Exception as e:
        sys.stderr.write(f"warmup skipped: {e}\n")


def sample_box_colors(curr_rgb, x0, y0, x1, y1):
    import numpy as np

    h, w, _ = curr_rgb.shape
    ix0 = max(0, min(w - 1, int(x0)))
    iy0 = max(0, min(h - 1, int(y0)))
    ix1 = max(ix0 + 1, min(w, int(x1)))
    iy1 = max(iy0 + 1, min(h, int(y1)))
    px0 = max(0, ix0 - 5)
    py0 = max(0, iy0 - 5)
    px1 = min(w, ix1 + 5)
    py1 = min(h, iy1 + 5)
    # Leave a 1px gap outside the OCR box so glyph descenders/halos do not bias the sampled background.
    strips = []
    side_strips = []
    if iy0 - 1 > py0:
        strips.append(curr_rgb[py0 : iy0 - 1, px0:px1].reshape(-1, 3))
    if py1 > iy1 + 2:
        strips.append(curr_rgb[iy1 + 2 : py1, px0:px1].reshape(-1, 3))
    if ix0 - 1 > px0:
        s_left = curr_rgb[iy0:iy1, px0 : ix0 - 1].reshape(-1, 3)
        strips.append(s_left)
        side_strips.append(s_left)
    if px1 > ix1 + 2:
        s_right = curr_rgb[iy0:iy1, ix1 + 2 : px1].reshape(-1, 3)
        strips.append(s_right)
        side_strips.append(s_right)
    if side_strips:
        sides = np.concatenate(side_strips, axis=0)
        side_med = np.median(sides, axis=0)
        side_med_i = np.round(side_med).astype(np.int16)
        side_diff = np.abs(sides.astype(np.int16) - side_med_i).max(axis=1)
        side_spread = float(np.percentile(side_diff, 75))
        # When left/right margins are uniform, trust them over top/bottom strips that may hit adjacent lines.
        if side_spread < NON_UNIFORM_SIDE_THRESH:
            med = side_med
            ring_spread = 0.0
        elif strips:
            ring = np.concatenate(strips, axis=0)
            med = np.median(ring, axis=0)
            ring_diff = np.abs(ring.astype(np.int16) - np.round(med).astype(np.int16)).max(axis=1)
            ring_spread = float(np.percentile(ring_diff, 75))
        else:
            med = side_med
            ring_spread = side_spread
    elif strips:
        ring = np.concatenate(strips, axis=0)
        med = np.median(ring, axis=0)
        ring_diff = np.abs(ring.astype(np.int16) - np.round(med).astype(np.int16)).max(axis=1)
        ring_spread = float(np.percentile(ring_diff, 75))
    else:
        patch = curr_rgb[iy0:iy1, ix0:ix1].reshape(-1, 3)
        med = np.median(patch, axis=0)
        ring_diff = np.abs(patch.astype(np.int16) - np.round(med).astype(np.int16)).max(axis=1)
        ring_spread = float(np.percentile(ring_diff, 75))
    r, g, b = int(med[0]), int(med[1]), int(med[2])
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    bg = f"#{r:02x}{g:02x}{b:02x}"
    fg = "#eceae4" if lum < 145 else "#1b1a17"
    return bg, fg, ring_spread


def inpaint_line_patch(curr_rgb, x0, y0, x1, y1, bg_hex):
    """Erase text on non-uniform/gradient/photo backgrounds via OpenCV TELEA inpainting."""
    import cv2
    import numpy as np

    h, w, _ = curr_rgb.shape
    mx0 = max(0, int(x0) - 4)
    my0 = max(0, int(y0) - 3)
    mx1 = min(w, int(x1) + 5)
    my1 = min(h, int(y1) + 5)
    cw, ch = mx1 - mx0, my1 - my0
    if cw < 10 or ch < 8 or cw * ch > MAX_INPAINT_AREA:
        return None
    hex_val = bg_hex.lstrip("#")
    bg_rgb = np.array(
        [int(hex_val[0:2], 16), int(hex_val[2:4], 16), int(hex_val[4:6], 16)],
        dtype=np.int16,
    )
    crop_rgb = curr_rgb[my0:my1, mx0:mx1]
    diff = np.abs(crop_rgb.astype(np.int16) - bg_rgb).max(axis=2)
    mask = (diff > 28).astype(np.uint8) * 255
    # Restrict mask away from outer 1px rim so inpaint propagates surrounding background texture.
    mask[:1, :] = 0
    mask[-1:, :] = 0
    mask[:, :1] = 0
    mask[:, -1:] = 0
    if int(mask.sum()) == 0:
        return None
    kernel = np.ones((3, 3), dtype=np.uint8)
    mask = cv2.dilate(mask, kernel, iterations=1)
    crop_bgr = cv2.cvtColor(crop_rgb, cv2.COLOR_RGB2BGR)
    clean_bgr = cv2.inpaint(crop_bgr, mask, 3, cv2.INPAINT_TELEA)
    ok, buf = cv2.imencode(".png", clean_bgr, [cv2.IMWRITE_PNG_COMPRESSION, 6])
    if not ok:
        return None
    return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def assign_layout_region(x0, y0, x1, y1, layout_boxes):
    if not layout_boxes:
        return -1, "", False, False
    area = max(1.0, (x1 - x0) * (y1 - y0))
    best = None
    for lb in layout_boxes:
        ix0 = max(x0, lb["x0"])
        iy0 = max(y0, lb["y0"])
        ix1 = min(x1, lb["x1"])
        iy1 = min(y1, lb["y1"])
        if ix1 <= ix0 or iy1 <= iy0:
            continue
        inter = (ix1 - ix0) * (iy1 - iy0)
        cover = inter / area
        if cover < 0.45:
            continue
        # Prefer the tightest enclosing semantic region when boxes nest.
        rank = (1 if cover >= 0.75 else 0, -lb["area"], cover, lb["score"])
        if best is None or rank > best[0]:
            best = (rank, lb)
    if best is None:
        return -1, "", False, False
    lb = best[1]
    label = lb["label"]
    return lb["id"], label, label in LAYOUT_HEADING_LABELS, label in LAYOUT_SKIP_LABELS


def detect_left_bullet_dot(curr_rgb, x0, y0, y1, bg_hex):
    import numpy as np

    h, w, _ = curr_rgb.shape
    lx0 = max(0, int(x0) - 26)
    lx1 = max(0, int(x0) - 6)
    ly0 = max(0, int(y0) + 1)
    ly1 = min(h, int(y1) - 1)
    if lx1 - lx0 < 10 or ly1 - ly0 < 8:
        return False
    hex_val = bg_hex.lstrip("#")
    bg_rgb = np.array(
        [int(hex_val[0:2], 16), int(hex_val[2:4], 16), int(hex_val[4:6], 16)],
        dtype=np.int16,
    )
    patch = curr_rgb[ly0:ly1, lx0:lx1].astype(np.int16)
    mask = np.abs(patch - bg_rgb).max(axis=2) > 42
    count = int(mask.sum())
    if count < 8 or count > 60:
        return False
    # Perimeter must stay clear so sidebar borders or adjacent icons are never misclassified as bullets.
    if (
        int(mask[0, :].sum()) > 2
        or int(mask[-1, :].sum()) > 2
        or int(mask[:, 0].sum()) > 2
        or int(mask[:, -1].sum()) > 2
    ):
        return False
    ys, xs = np.nonzero(mask)
    bw = int(xs.max() - xs.min() + 1)
    bh = int(ys.max() - ys.min() + 1)
    if bw > 9 or bh > 9 or bw < 3 or bh < 3:
        return False
    ratio = bw / float(bh)
    if ratio < 0.5 or ratio > 2.0:
        return False
    mid_y = (y0 + y1) / 2.0
    cy = ly0 + float(ys.mean())
    if abs(cy - mid_y) > max(4.5, (y1 - y0) * 0.25):
        return False
    return True


def recognize(engine, path, prev_rgb=None, force=False, layout_engine=None):
    import numpy as np
    from PIL import Image

    t0 = time.time()
    with Image.open(path) as im:
        rgb = im.convert("RGB")
        width, height = rgb.size
        curr_rgb = np.asarray(rgb, dtype=np.uint8)

    dirty_tiles = None
    changed_px = 0
    total_tiles = 0
    if not force and prev_rgb is not None:
        try:
            dirty_tiles, changed_px, total_tiles = analyze_frame_diff(prev_rgb, curr_rgb)
            if dirty_tiles is not None and is_micro_change(changed_px, dirty_tiles):
                reason = "noise-only" if changed_px == 0 or not dirty_tiles else "micro-change"
                return (
                    {
                        "ok": True,
                        "unchanged": True,
                        "reason": reason,
                        "changedPx": changed_px,
                        "width": width,
                        "height": height,
                        "elapsedMs": int((time.time() - t0) * 1000),
                        "items": [],
                    },
                    prev_rgb,
                )
        except Exception as e:
            sys.stderr.write(f"frame diff skipped: {e}\n")
            dirty_tiles = None

    with contextlib.redirect_stdout(sys.stderr):
        res = engine(curr_rgb)

    layout_boxes = []
    if layout_engine is not None:
        try:
            with contextlib.redirect_stdout(sys.stderr):
                lres = layout_engine(curr_rgb)
            lboxes = getattr(lres, "boxes", None) or []
            lnames = getattr(lres, "class_names", None) or []
            lscores = getattr(lres, "scores", None) or []
            for idx, (box, label, lscore) in enumerate(zip(lboxes, lnames, lscores)):
                lx0, ly0, lx1, ly1 = (float(box[0]), float(box[1]), float(box[2]), float(box[3]))
                layout_boxes.append(
                    {
                        "id": idx,
                        "label": str(label),
                        "score": float(lscore),
                        "x0": lx0,
                        "y0": ly0,
                        "x1": lx1,
                        "y1": ly1,
                        "area": max(1.0, (lx1 - lx0) * (ly1 - ly0)),
                    }
                )
        except Exception as e:
            sys.stderr.write(f"layout inference skipped: {e}\n")

    items = []
    inpaint_count = 0
    boxes = getattr(res, "boxes", None)
    txts = getattr(res, "txts", None)
    scores = getattr(res, "scores", None)
    if boxes is not None and txts is not None:
        for i, box in enumerate(boxes):
            txt = (txts[i] or "").strip() if i < len(txts) else ""
            if not txt:
                continue
            xs = [float(p[0]) for p in box]
            ys = [float(p[1]) for p in box]
            x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)
            score = float(scores[i]) if scores is not None and i < len(scores) else 1.0
            bg, fg, ring_spread = sample_box_colors(curr_rgb, x0, y0, x1, y1)
            has_bullet = detect_left_bullet_dot(curr_rgb, x0, y0, y1, bg)
            layout_id, layout_label, is_heading, skip_ocr = assign_layout_region(x0, y0, x1, y1, layout_boxes)
            patch = None
            if not skip_ocr and ring_spread >= NON_UNIFORM_P75_THRESH and inpaint_count < MAX_INPAINT_PATCHES:
                try:
                    patch = inpaint_line_patch(curr_rgb, x0, y0, x1, y1, bg)
                    if patch:
                        inpaint_count += 1
                except Exception:
                    patch = None
            rec = {
                "text": txt,
                "x0": x0,
                "y0": y0,
                "x1": x1,
                "y1": y1,
                "score": score,
                "bg": bg,
                "fg": fg,
                "hasBullet": has_bullet,
                "layoutId": layout_id,
                "layoutLabel": layout_label,
                "isHeading": is_heading,
                "skip": skip_ocr,
            }
            if patch:
                rec["patch"] = patch
            items.append(rec)
    payload = {
        "ok": True,
        "width": width,
        "height": height,
        "elapsedMs": int((time.time() - t0) * 1000),
        "changedPx": changed_px,
        "layoutRegions": len(layout_boxes),
        "inpainted": inpaint_count,
        "items": items,
    }
    if dirty_tiles is not None and total_tiles > 0 and len(dirty_tiles) <= max(1, int(total_tiles * PARTIAL_DIRTY_RATIO)):
        payload["dirtyTiles"] = dirty_tiles
        payload["tileSize"] = TILE_SIZE
    return payload, curr_rgb


def main():
    try:
        engine, ocr_name, used_dml = make_engine()
        layout_engine, layout_name = make_layout_engine(use_dml=used_dml)
        engine_name = f"ppocrv6+{layout_name}-{'directml' if used_dml else 'cpu'}" if layout_name else ocr_name
        warmup(engine, layout_engine=layout_engine)
    except Exception as e:
        print(json.dumps({"ready": False, "error": str(e)}, ensure_ascii=False), flush=True)
        return 1
    print(json.dumps({"ready": True, "engine": engine_name}, ensure_ascii=False), flush=True)

    prev_rgb = None
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            if req.get("cmd") == "quit":
                break
            if req.get("cmd") == "reset":
                prev_rgb = None
                continue
            path = req.get("path") or ""
            if not path or not os.path.exists(path):
                raise FileNotFoundError("screenshot not found")
            out, prev_rgb = recognize(
                engine,
                path,
                prev_rgb=prev_rgb,
                force=bool(req.get("force")),
                layout_engine=layout_engine,
            )
            out["id"] = req_id
            out["engine"] = engine_name
            print(json.dumps(out, ensure_ascii=False), flush=True)
        except Exception as e:
            print(
                json.dumps(
                    {"id": req_id, "ok": False, "error": str(e)[:300], "engine": engine_name},
                    ensure_ascii=False,
                ),
                flush=True,
            )
    return 0


if __name__ == "__main__":
    sys.exit(main())