#!/usr/bin/env python3
"""
Idempotent patcher for noVNC (/usr/share/novnc) to fix cursor drift & edge glitches:
1. Never treat desktop fine-pointer devices (Windows with VHF virtual touch) as touch devices.
2. Force native hardware CSS cursor instead of lagged software <canvas> fallback cursor.
3. Clamp CSS cursor hotspot, reduce MOUSE_MOVE_DELAY to 4ms, skip touch GestureHandler on desktop,
   and flush clamped coordinates when moving into black letterbox/leaving canvas edges.
4. Generate clean vnc_clean.html importing versioned ES modules (?v=hwcursor2) to bust cache.
"""
import os
import shutil

NOVNC_DIR = "/usr/share/novnc"
VER_TAG = "hwcursor2"


def ensure_orig(path):
    orig = path + ".orig"
    if not os.path.exists(orig):
        shutil.copy2(path, orig)
    with open(orig, "r", encoding="utf-8") as f:
        return f.read()


def patch_browser_js():
    p = os.path.join(NOVNC_DIR, "core/util/browser.js")
    src = ensure_orig(p)

    old_touch = """// Touch detection
export let isTouchDevice = ('ontouchstart' in document.documentElement) ||
                                 // requried for Chrome debugger
                                 (document.ontouchstart !== undefined) ||
                                 // required for MS Surface
                                 (navigator.maxTouchPoints > 0) ||
                                 (navigator.msMaxTouchPoints > 0);
window.addEventListener('touchstart', function onFirstTouch() {
    isTouchDevice = true;
    window.removeEventListener('touchstart', onFirstTouch, false);
}, false);"""

    new_touch = """// Desktop fine-pointer detection: prevents Windows virtual HID touch drivers (maxTouchPoints > 0)
// from forcing noVNC into the lagged software fallback cursor mode.
const _hasFineMouse = (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: fine)').matches);

// Touch detection
export let isTouchDevice = _hasFineMouse ? false : (
                                 ('ontouchstart' in document.documentElement) ||
                                 // requried for Chrome debugger
                                 (document.ontouchstart !== undefined) ||
                                 // required for MS Surface
                                 (navigator.maxTouchPoints > 0) ||
                                 (navigator.msMaxTouchPoints > 0));
if (!_hasFineMouse) {
    window.addEventListener('touchstart', function onFirstTouch() {
        isTouchDevice = true;
        window.removeEventListener('touchstart', onFirstTouch, false);
    }, false);
}"""

    assert old_touch in src, "browser.js: expected touch block not found"
    out = src.replace(old_touch, new_touch, 1)
    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(out)


def patch_cursor_js():
    p = os.path.join(NOVNC_DIR, "core/util/cursor.js")
    src = ensure_orig(p)

    old_head = """import { supportsCursorURIs, isTouchDevice } from './browser.js';

const useFallback = !supportsCursorURIs || isTouchDevice;"""

    new_head = f"""import {{ supportsCursorURIs, isTouchDevice }} from './browser.js?v={VER_TAG}';

const _hasFineMouse = (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: fine)').matches);
const useFallback = !supportsCursorURIs || (isTouchDevice && !_hasFineMouse);"""

    assert old_head in src, "cursor.js: expected import/useFallback block not found"
    out = src.replace(old_head, new_head, 1)

    old_change = """        if (useFallback) {
            this._updatePosition();
        } else {
            let url = this._canvas.toDataURL();
            this._target.style.cursor = 'url(' + url + ')' + hotx + ' ' + hoty + ', default';
        }"""

    new_change = """        if (useFallback) {
            this._updatePosition();
        } else {
            const hx = Math.max(0, Math.min(w - 1, Math.round(hotx)));
            const hy = Math.max(0, Math.min(h - 1, Math.round(hoty)));
            let url = this._canvas.toDataURL();
            this._target.style.cursor = 'url("' + url + '") ' + hx + ' ' + hy + ', default';
        }"""

    assert old_change in src, "cursor.js: expected change() block not found"
    out = out.replace(old_change, new_change, 1)

    old_clear = """    clear() {
        this._target.style.cursor = 'none';"""

    new_clear = """    clear() {
        this._target.style.cursor = useFallback ? 'none' : 'default';"""

    assert old_clear in src, "cursor.js: expected clear() block not found"
    out = out.replace(old_clear, new_clear, 1)

    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(out)


def patch_rfb_js():
    p = os.path.join(NOVNC_DIR, "core/rfb.js")
    src = ensure_orig(p)

    replacements = [
        (
            "import { dragThreshold } from './util/browser.js';",
            f"import {{ dragThreshold }} from './util/browser.js?v={VER_TAG}';",
        ),
        (
            'import Cursor from "./util/cursor.js";',
            f'import Cursor from "./util/cursor.js?v={VER_TAG}";',
        ),
        (
            "const MOUSE_MOVE_DELAY = 17;",
            "const MOUSE_MOVE_DELAY = 4;",
        ),
        (
            """        // Bound event handlers
        this._eventHandlers = {
            focusCanvas: this._focusCanvas.bind(this),
            handleResize: this._handleResize.bind(this),
            handleMouse: this._handleMouse.bind(this),
            handleWheel: this._handleWheel.bind(this),
            handleGesture: this._handleGesture.bind(this),
        };""",
            """        // Bound event handlers
        this._eventHandlers = {
            focusCanvas: this._focusCanvas.bind(this),
            handleResize: this._handleResize.bind(this),
            handleMouse: this._handleMouse.bind(this),
            handleEdgeMouse: this._handleEdgeMouse.bind(this),
            handleWheel: this._handleWheel.bind(this),
            handleGesture: this._handleGesture.bind(this),
        };""",
        ),
        (
            "        this._gestures.attach(this._canvas);",
            """        const _hasFineMouse = (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: fine)').matches);
        if (!_hasFineMouse) {
            this._gestures.attach(this._canvas);
        }""",
        ),
        (
            "        this._canvas.addEventListener('mousemove', this._eventHandlers.handleMouse);",
            """        this._canvas.addEventListener('mousemove', this._eventHandlers.handleMouse);
        this._canvas.addEventListener('mouseleave', this._eventHandlers.handleEdgeMouse);
        this._screen.addEventListener('mousemove', this._eventHandlers.handleEdgeMouse);""",
        ),
        (
            "        this._canvas.removeEventListener('mousemove', this._eventHandlers.handleMouse);",
            """        this._canvas.removeEventListener('mousemove', this._eventHandlers.handleMouse);
        this._canvas.removeEventListener('mouseleave', this._eventHandlers.handleEdgeMouse);
        this._screen.removeEventListener('mousemove', this._eventHandlers.handleEdgeMouse);""",
        ),
        (
            """    _handleDelayedMouseMove() {
        this._mouseMoveTimer = null;
        this._sendMouse(this._mousePos.x, this._mousePos.y,
                        this._mouseButtonMask);
        this._mouseLastMoveTime = Date.now();
    }""",
            """    _handleEdgeMouse(ev) {
        if (ev.type === 'mousemove' && ev.target !== this._screen) {
            return;
        }
        if (this._viewportDragging || this._rfbConnectionState !== 'connected' || this._viewOnly) {
            return;
        }
        const pos = clientToElement(ev.clientX, ev.clientY, this._canvas);
        if (this._mouseMoveTimer !== null) {
            clearTimeout(this._mouseMoveTimer);
            this._mouseMoveTimer = null;
        }
        this._mousePos = pos;
        this._sendMouse(pos.x, pos.y, this._mouseButtonMask);
        this._mouseLastMoveTime = Date.now();
    }

    _handleDelayedMouseMove() {
        this._mouseMoveTimer = null;
        this._sendMouse(this._mousePos.x, this._mousePos.y,
                        this._mouseButtonMask);
        this._mouseLastMoveTime = Date.now();
    }""",
        ),
    ]

    out = src
    for old, new in replacements:
        assert old in out, f"rfb.js: expected snippet not found: {old[:60]!r}"
        out = out.replace(old, new, 1)

    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(out)


def generate_vnc_clean():
    lite_path = os.path.join(NOVNC_DIR, "vnc_lite.html")
    clean_path = os.path.join(NOVNC_DIR, "vnc_clean.html")
    with open(lite_path, "r", encoding="utf-8") as f:
        src = f.read()

    old_imp = "import RFB from './core/rfb.js';"
    new_imp = f"import RFB from './core/rfb.js?v={VER_TAG}';"
    assert old_imp in src, "vnc_lite.html: expected RFB import not found"
    out = src.replace(old_imp, new_imp, 1)

    old_disc = "function disconnectedFromServer(e) {"
    new_disc = "function disconnectedFromServer(e) { setTimeout(() => location.reload(), 1500);"
    assert old_disc in out, "vnc_lite.html: expected disconnectedFromServer not found"
    out = out.replace(old_disc, new_disc, 1)

    old_cfg = """        rfb.viewOnly = readQueryVariable('view_only', false);
        rfb.scaleViewport = readQueryVariable('scale', false);"""
    new_cfg = """        rfb.viewOnly = readQueryVariable('view_only', 'false') === 'true';
        rfb.scaleViewport = readQueryVariable('scale', 'true') === 'true';
        rfb.clipViewport = false;
        rfb.dragViewport = false;
        rfb.resizeSession = false;
        rfb.showDotCursor = false;
        rfb.compressionLevel = 0;
        rfb.qualityLevel = 9;
        window.__rfb = rfb;"""
    assert old_cfg in out, "vnc_lite.html: expected rfb config block not found"
    out = out.replace(old_cfg, new_cfg, 1)

    clean_css = """<style>
  html, body { width: 100vw !important; height: 100vh !important; margin: 0 !important; padding: 0 !important; overflow: hidden !important; background: #181818 !important; }
  #top_bar, #noVNC_status_bar { display: none !important; }
  #screen { width: 100vw !important; height: 100vh !important; overflow: hidden !important; }
  /* 1:1 原图模式：画布不自动移动（避免点击目标在光标下滑走），用内部滚动条/滚轮手动平移 */
  #screen > div {
    overflow: auto !important;
    scrollbar-width: thin !important;
    scrollbar-color: rgba(255, 255, 255, .34) transparent !important;
  }
  #screen > div::-webkit-scrollbar { width: 9px !important; height: 9px !important; background: transparent !important; }
  #screen > div::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, .3) !important; border-radius: 999px !important; }
  #screen > div::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, .5) !important; }
  #screen > div::-webkit-scrollbar-track { background: transparent !important; }
  #screen > div::-webkit-scrollbar-corner { background: transparent !important; }
</style>
<script>
(function () {
  function scroller() {
    var el = document.getElementById('screen');
    var first = el && el.firstElementChild;
    return first && first.tagName === 'DIV' ? first : null;
  }
  function panMode() {
    return !!(window.__rfb && window.__rfb.scaleViewport === false);
  }
  function clamp(value, max) { return Math.max(0, Math.min(max, value)); }

  // Wheel pans the clipped 1:1 canvas. The screen never moves on its own, so pointer
  // coordinates stay stable under the cursor and clicks land on the intended target.
  document.addEventListener('wheel', function (e) {
    if (!panMode()) return;
    var sc = scroller(); if (!sc) return;
    var maxL = Math.max(0, sc.scrollWidth - sc.clientWidth);
    var maxT = Math.max(0, sc.scrollHeight - sc.clientHeight);
    if (maxL <= 0 && maxT <= 0) return;
    e.preventDefault();
    var dx = (e.deltaX || 0) + (e.shiftKey ? (e.deltaY || 0) : 0);
    var dy = e.shiftKey ? 0 : (e.deltaY || 0);
    // When only the horizontal axis overflows (the common split-pane case),
    // a plain vertical wheel scrolls the canvas sideways.
    if (dy && maxT <= 0 && maxL > 0) { dx += dy; dy = 0; }
    sc.scrollLeft = clamp(sc.scrollLeft + dx, maxL);
    sc.scrollTop = clamp(sc.scrollTop + dy, maxT);
  }, { passive: false });

  // Read-only frame & geometry responder for the local loopback workbench parent (no X11/WSL screenshot).
  var parentOrigin = '';
  var rectRaf = 0;
  function getCanvasRect(cv) {
    if (!cv) return null;
    var r = cv.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  function emitCanvasRect() {
    if (!parentOrigin || rectRaf) return;
    rectRaf = requestAnimationFrame(function () {
      rectRaf = 0;
      var cv = document.querySelector('#screen canvas');
      if (!cv || !cv.width || !cv.height) return;
      try {
        window.parent.postMessage({ type: 'mirror-ui:canvas-rect', rect: getCanvasRect(cv) }, parentOrigin);
      } catch (err) {}
    });
  }
  document.addEventListener('scroll', emitCanvasRect, true);
  window.addEventListener('resize', emitCanvasRect);
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent) return;
    if (!/^http:\\/\\/(127\\.0\\.0\\.1|localhost|\\[::1\\])(:\\d+)?$/i.test(e.origin || '')) return;
    var msg = e.data;
    if (!msg || msg.type !== 'mirror-ui:grab-frame') return;
    parentOrigin = e.origin;
    var id = msg.id;
    try {
      var cv = document.querySelector('#screen canvas');
      if (!cv || !cv.width || !cv.height) {
        e.source.postMessage({ type: 'mirror-ui:frame', id: id, ok: false, error: 'canvas not ready' }, e.origin);
        return;
      }
      var dataUrl = cv.toDataURL('image/png');
      e.source.postMessage(
        { type: 'mirror-ui:frame', id: id, ok: true, width: cv.width, height: cv.height, rect: getCanvasRect(cv), dataUrl: dataUrl },
        e.origin
      );
    } catch (err) {
      e.source.postMessage(
        { type: 'mirror-ui:frame', id: id, ok: false, error: String((err && err.message) || err) },
        e.origin
      );
    }
  });
})();
</script></head>"""
    assert "</head>" in out, "vnc_lite.html: </head> not found"
    out = out.replace("</head>", clean_css, 1)

    with open(clean_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(out)


def main():
    patch_browser_js()
    patch_cursor_js()
    patch_rfb_js()
    generate_vnc_clean()
    print(f"NOVNC_PATCH_OK version={VER_TAG}")


if __name__ == "__main__":
    main()
