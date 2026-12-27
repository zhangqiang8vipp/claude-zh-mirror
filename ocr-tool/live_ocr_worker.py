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
import json
import os
import sys
import time

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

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
            engine = RapidOCR(params=dict(base, **{"EngineConfig.onnxruntime.use_dml": True}))
            return engine, "ppocrv6-directml"
        except Exception as e:
            sys.stderr.write(f"DirectML init failed, falling back to CPU: {e}\n")
    return RapidOCR(params=base), "ppocrv6-cpu"


def warmup(engine):
    try:
        from PIL import Image, ImageDraw

        img = Image.new("RGB", (320, 96), (24, 24, 28))
        draw = ImageDraw.Draw(img)
        draw.text((16, 20), "Search Projects Settings", fill=(235, 235, 235))
        draw.text((16, 50), "Claude Code Docs Update", fill=(200, 200, 200))
        engine(img)
    except Exception as e:
        sys.stderr.write(f"warmup skipped: {e}\n")


def recognize(engine, path, prev_rgb=None, force=False):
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

    res = engine(curr_rgb)
    items = []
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
            score = float(scores[i]) if scores is not None and i < len(scores) else 1.0
            items.append(
                {
                    "text": txt,
                    "x0": min(xs),
                    "y0": min(ys),
                    "x1": max(xs),
                    "y1": max(ys),
                    "score": score,
                }
            )
    payload = {
        "ok": True,
        "width": width,
        "height": height,
        "elapsedMs": int((time.time() - t0) * 1000),
        "changedPx": changed_px,
        "items": items,
    }
    if dirty_tiles is not None and total_tiles > 0 and len(dirty_tiles) <= max(1, int(total_tiles * PARTIAL_DIRTY_RATIO)):
        payload["dirtyTiles"] = dirty_tiles
        payload["tileSize"] = TILE_SIZE
    return payload, curr_rgb


def main():
    try:
        engine, engine_name = make_engine()
        warmup(engine)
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
            out, prev_rgb = recognize(engine, path, prev_rgb=prev_rgb, force=bool(req.get("force")))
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