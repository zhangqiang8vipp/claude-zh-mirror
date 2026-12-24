#!/usr/bin/env python3
"""常驻实时 OCR 进程：RapidOCR PP-OCRv6（DirectML GPU / CPU 回退），逐行 JSON 通信。

协议（stdin 每行一个 JSON）：
  {"id": 1, "path": "C:/.../screen.png"}
  {"cmd": "quit"}

stdout 每行一个 JSON：
  {"id": 1, "ok": true, "width": 1600, "height": 900, "elapsedMs": 520,
   "engine": "PP-OCRv6:directml", "items": [{"text": "...", "x0": .., "y0": .., "x1": .., "y1": .., "score": ..}]}
"""
import json
import os
import sys
import time

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")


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


def recognize(engine, path):
    from PIL import Image

    t0 = time.time()
    with Image.open(path) as im:
        width, height = im.size
    res = engine(path)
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
    return {
        "ok": True,
        "width": width,
        "height": height,
        "elapsedMs": int((time.time() - t0) * 1000),
        "items": items,
    }


def main():
    try:
        engine, engine_name = make_engine()
        warmup(engine)
    except Exception as e:
        print(json.dumps({"ready": False, "error": str(e)}, ensure_ascii=False), flush=True)
        return 1
    print(json.dumps({"ready": True, "engine": engine_name}, ensure_ascii=False), flush=True)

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
            path = req.get("path") or ""
            if not path or not os.path.exists(path):
                raise FileNotFoundError("screenshot not found")
            out = recognize(engine, path)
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