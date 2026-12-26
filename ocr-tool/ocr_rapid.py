#!/usr/bin/env python3
"""离线高精度 OCR：RapidOCR (PP-OCRv6 ONNX，DirectML GPU / CPU 回退) + 段落/换行重建。

用法:  python ocr_rapid.py <crop.png>
输出:  stdout 为重建后的正文（段落间空行、段内折行已拼回），日志/报错全部走 stderr。
"""
import sys
import re
import logging

logging.disable(logging.CRITICAL)  # 屏蔽 RapidOCR 的 INFO 日志，保证 stdout 只有正文


def _is_noise_item(it):
    """正文以英文为主时，1~2 个纯汉字的低分框基本是图标被误识别（如 石/小/凸）。"""
    t = it["text"]
    cjk = sum(1 for ch in t if "\u4e00" <= ch <= "\u9fff")
    return len(t) <= 2 and cjk == len(t) and it["score"] < 0.96


def _norm_text(t):
    """统一弯引号，避免 OCR 的 “xxx" 混用干扰翻译/渲染。"""
    return (
        t.replace("\u2019", "'")
        .replace("\u2018", "'")
        .replace("\u201c", '"')
        .replace("\u201d", '"')
    )


def build_text(items):
    if not items:
        return ""
    # 1) 噪声过滤：UI 上的相对时间戳（"2 minutes ago" 之类）所在的整行（含旁边的 "0" 计数、复制/点赞图标）直接丢弃
    time_re = re.compile(r"^\d+\s+(second|minute|hour|day|week|month|year)s?\s+ago(\s+\d+)?$", re.I)
    time_items = [it for it in items if time_re.match(it["text"].strip())]
    if time_items:
        bands = [(t["y0"] - 4.0, t["y1"] + 4.0) for t in time_items]
        drop_ids = {id(t) for t in time_items}
        items = [
            it
            for it in items
            if id(it) not in drop_ids
            and not any(a <= (it["y0"] + it["y1"]) / 2 <= b for a, b in bands)
        ]
    # 正文以英文为主时，再丢弃 1~2 个纯汉字的低分图标误识别（如 石/小/凸）
    letters = sum(1 for it in items for ch in it["text"] if ("a" <= ch.lower() <= "z"))
    total = sum(len(it["text"]) for it in items) or 1
    if letters / total > 0.6:
        items = [it for it in items if not _is_noise_item(it)]
    if not items:
        return ""

    # 2) 同一视觉行被切成多个框时先合并
    items.sort(key=lambda it: (it["y0"], it["x0"]))
    hs = sorted(it["y1"] - it["y0"] for it in items)
    h = hs[len(hs) // 2] or 1.0  # 行高基准
    rows = []
    for it in items:
        if rows:
            r = rows[-1]
            cy_cur = (it["y0"] + it["y1"]) / 2
            cy_prev = (r["y0"] + r["y1"]) / 2
            if abs(cy_cur - cy_prev) < 0.35 * h:
                r["text"] = r["text"] + " " + it["text"]
                r["x0"] = min(r["x0"], it["x0"])
                r["x1"] = max(r["x1"], it["x1"])
                r["y0"] = min(r["y0"], it["y0"])
                r["y1"] = max(r["y1"], it["y1"])
                continue
        rows.append(dict(it))

    # 3) 段落重建：行距变大 / 列表项 / 上一行明显提前结束且以句末标点收尾 → 新段落
    list_re = re.compile(r"^(\d{1,2}[.)、]\s*|[-*•·‣◦]\s+)")
    end_re = re.compile(r'[.!?:;")\]]$')
    max_x1 = max(r["x1"] for r in rows)
    paras = []
    prev = None
    for r in rows:
        t = _norm_text(r["text"].strip())
        if not t:
            continue
        new_para = prev is None
        if prev is not None:
            gap = r["y0"] - prev["y1"]
            short_prev = prev["x1"] < max_x1 - 2.5 * h
            if gap > 0.45 * h:
                new_para = True
            elif list_re.match(t):
                new_para = True
            elif r["x0"] < prev["x0"] - 1.2 * h:
                new_para = True  # 缩进列表项结束，回到左边距
            elif short_prev and gap > 0.15 * h and end_re.search(prev["text"].strip()):
                new_para = True
        if new_para:
            paras.append([t])
        else:
            paras[-1].append(t)
        prev = r

    # 4) 段内折行拼回（英文加空格；行尾连字符断词直接接上）
    out = []
    for lines in paras:
        buf = ""
        for ln in lines:
            if not buf:
                buf = ln
            elif buf.endswith("-") and ln[:1].islower():
                buf = buf[:-1] + ln
            else:
                buf = buf + " " + ln
        if buf.strip():
            out.append(buf.strip())
    return "\n\n".join(out)


TILE_THRESHOLD = 1500   # 长截图超过该高度就切片识别，避免 RapidOCR 把整张超长图缩得过小
TILE_TARGET = 1150      # 每片目标高度（在空白行/行间隙处切，尽量不切断文字行）


def _tile_ranges(img):
    """把超长截图按空白行切成若干竖片，返回 [(y0, y1), ...]。"""
    import numpy as np

    w, h = img.size
    if h < TILE_THRESHOLD:
        return [(0, h)]
    arr = np.asarray(img.convert("L"), dtype=np.uint8)
    row_ink = (arr < 160).sum(axis=1)  # 深色字像素数（反色/原图两种模式都通用）
    ranges = []
    start = 0
    while h - start > TILE_THRESHOLD:
        target = start + TILE_TARGET
        lo = max(start + 250, target - 200)
        hi = min(h - 250, target + 200)
        if hi <= lo:
            split = min(h - 1, target)
        else:
            seg = row_ink[lo:hi]
            blank = np.where(seg <= 1)[0]
            if len(blank):
                split = lo + int(blank[int(np.argmin(np.abs((blank + lo) - target)))])
            else:
                split = lo + int(np.argmin(seg))
        if split <= start + 80:
            split = min(h - 1, start + TILE_TARGET)
        ranges.append((start, split))
        start = split
    if start < h:
        ranges.append((start, h))
    return ranges


def recognize_items(engine, img):
    """识别 PIL 图片；长图切片后逐片识别并把坐标还原到整张图坐标系。"""
    import numpy as np

    w, h = img.size
    items = []
    for y0, y1 in _tile_ranges(img):
        tile = np.asarray(img.crop((0, y0, w, y1)).convert("RGB"))
        res = engine(tile)
        boxes = getattr(res, "boxes", None)
        txts = getattr(res, "txts", None)
        scores = getattr(res, "scores", None)
        if boxes is None or txts is None:
            continue
        for i, box in enumerate(boxes):
            txt = (txts[i] or "").strip() if i < len(txts) else ""
            if not txt:
                continue
            score = float(scores[i]) if scores is not None and i < len(scores) else 1.0
            xs = [float(p[0]) for p in box]
            ys = [float(p[1]) + y0 for p in box]
            items.append(
                {"text": txt, "score": score, "x0": min(xs), "x1": max(xs), "y0": min(ys), "y1": max(ys)}
            )
    return items


def _make_engine():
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
            return RapidOCR(params=dict(base, **{"EngineConfig.onnxruntime.use_dml": True}))
        except Exception as e:
            sys.stderr.write("DirectML init failed, falling back to CPU: %s\n" % e)
    try:
        return RapidOCR(params=base)
    except Exception:
        return RapidOCR()


def main():
    if len(sys.argv) < 2:
        sys.stderr.write("ERR:USAGE\n")
        return 1
    path = sys.argv[1]
    try:
        from PIL import Image
    except Exception as e:  # pragma: no cover
        sys.stderr.write("ERR:IMPORT:%s\n" % e)
        return 2
    try:
        engine = _make_engine()
        img = Image.open(path)
        img.load()
        items = recognize_items(engine, img)
    except Exception as e:
        sys.stderr.write("ERR:OCR:%s\n" % e)
        return 3

    text = build_text(items)
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())