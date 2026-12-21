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
        (
            "    // Gets the the size of the available screen\n    _screenSize() {",
            """    // mirror-ui: request an explicit remote desktop size (used to restore 1280x960 in 1:1 mode)
    _forceRemoteDesktopSize(w, h) {
        if (!this._supportsSetDesktopSize || !this._sock) { return; }
        RFB.messages.setDesktopSize(this._sock, Math.floor(w), Math.floor(h),
                                    this._screenID, this._screenFlags);
    }

    // Gets the the size of the available screen
    _screenSize() {""",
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
  /* 1:1 原图模式：不显示滚动条，画面切换成「鼠标贴边自动平移」 */
  #screen > div { overflow: hidden !important; scrollbar-width: none !important; -ms-overflow-style: none !important; }
  #screen > div::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
</style>
<script>
(function () {
  var EDGE = 30;        // 鼠标距面板边缘多少 CSS 像素开始自动平移
  var MIN_SPEED = 2.2;  // 刚进入边缘带时的速度 (px/帧)
  var MAX_SPEED = 16;   // 贴死边缘时的最大速度 (px/帧)
  var screenEl = null;   // <script> 在 <head> 里执行，此时 #screen 还没解析出来，用到时再取
  var px = null, py = null, inside = false, buttonsDown = false, raf = null;

  function getScreen() { if (!screenEl) screenEl = document.getElementById('screen'); return screenEl; }
  function scroller() {
    var el = getScreen();
    var first = el && el.firstElementChild;
    return first && first.tagName === 'DIV' ? first : null;
  }
  function panMode() {
    return !!(window.__rfb && window.__rfb.scaleViewport === false);
  }
  function speed(dist) {
    if (dist >= EDGE) return 0;
    var k = Math.max(0, Math.min(1, (EDGE - dist) / EDGE));
    return Math.min(MAX_SPEED, MIN_SPEED + k * k * (MAX_SPEED - MIN_SPEED));
  }
  function tick() {
    raf = null;
    var sc = scroller();
    if (!sc || !panMode() || !inside || buttonsDown || px === null) return;
    var el = getScreen(); if (!el) return;
    var w = el.clientWidth, h = el.clientHeight;
    var dl = px, dr = w - px, dt = py, db = h - py;
    var vx = 0, vy = 0;
    if (dl < EDGE) vx = -speed(Math.max(0, dl));
    else if (dr < EDGE) vx = speed(Math.max(0, dr));
    if (dt < EDGE) vy = -speed(Math.max(0, dt));
    else if (db < EDGE) vy = speed(Math.max(0, db));
    if (!vx && !vy) return;
    var maxL = Math.max(0, sc.scrollWidth - sc.clientWidth);
    var maxT = Math.max(0, sc.scrollHeight - sc.clientHeight);
    var nl = Math.max(0, Math.min(maxL, sc.scrollLeft + vx));
    var nt = Math.max(0, Math.min(maxT, sc.scrollTop + vy));
    var moved = false;
    if (nl !== sc.scrollLeft) { sc.scrollLeft = nl; moved = true; }
    if (nt !== sc.scrollTop) { sc.scrollTop = nt; moved = true; }
    if (moved) raf = requestAnimationFrame(tick);
  }
  function kick() { if (raf === null) raf = requestAnimationFrame(tick); }

  document.addEventListener('mousemove', function (e) {
    inside = true; px = e.clientX; py = e.clientY; kick();
  }, true);
  document.addEventListener('mousedown', function () { buttonsDown = true; });
  document.addEventListener('mouseup', function () { buttonsDown = false; kick(); });
  document.documentElement.addEventListener('mouseleave', function () { inside = false; px = null; });
  document.addEventListener('wheel', function (e) {
    if (!panMode()) return;
    var sc = scroller(); if (!sc) return;
    e.preventDefault();
    var dx = (e.deltaX || 0) + (e.shiftKey ? (e.deltaY || 0) : 0);
    var dy = e.shiftKey ? 0 : (e.deltaY || 0);
    sc.scrollLeft = Math.max(0, Math.min(Math.max(0, sc.scrollWidth - sc.clientWidth), sc.scrollLeft + dx));
    sc.scrollTop = Math.max(0, Math.min(Math.max(0, sc.scrollHeight - sc.clientHeight), sc.scrollTop + dy));
  }, { passive: false });
  window.addEventListener('resize', kick);

  // ===== 自适应模式「原画级」清晰：让远程桌面分辨率 = 面板 CSS 尺寸 × devicePixelRatio，
  //       再把画布按 1:1 物理像素显示（scale = 面板CSS宽 / 远程像素宽），等价于面板里塞了一块原生分辨率屏幕 =====
  var crispRfb = null;
  var CRISP_W = 1280, CRISP_H = 960;
  setInterval(function () {
    var rfb = window.__rfb;
    if (!rfb || crispRfb === rfb) return;
    crispRfb = rfb;
    var isScale = function () { return rfb.scaleViewport === true; };
    var origScreenSize = rfb._screenSize ? rfb._screenSize.bind(rfb) : null;
    function targetSize() {
      var r = rfb._screen.getBoundingClientRect();
      var d = window.devicePixelRatio || 1;
      return { w: Math.round(r.width * d), h: Math.round(r.height * d), cw: r.width, ch: r.height };
    }
    // _requestRemoteResize() 会拿 _screenSize() 当远程桌面尺寸：自适应模式下报「设备像素」尺寸
    rfb._screenSize = function () {
      if (!isScale()) return origScreenSize ? origScreenSize() : { w: 1, h: 1 };
      var t = targetSize();
      var fw = rfb._display.width, fh = rfb._display.height;
      if (t.cw < 160 || t.ch < 120 || t.w < 1 || t.h < 1 || t.w > 4096 || t.h > 4096) return { w: fw || 1280, h: fh || 960 };
      return { w: t.w, h: t.h };
    };
    // 自适应模式下画布 CSS 尺寸 = 面板 CSS 尺寸（物理像素 1:1，不再做模糊的缩放插值）
    rfb._updateScale = function () {
      if (!isScale()) { rfb._display.scale = 1.0; return; }
      var t = targetSize();
      var fw = rfb._display.width, fh = rfb._display.height;
      if (fw > 0 && fh > 0 && t.cw > 0 && t.ch > 0) rfb._display.scale = Math.min(t.cw / fw, t.ch / fh);
    };
    if (isScale()) {
      rfb.resizeSession = true;
    } else if (typeof rfb._forceRemoteDesktopSize === 'function') {
      // 1:1 原图模式：若之前自适应把远程桌面改过分辨率，恢复成 1280×960 原画
      var restored = false;
      var tryRestore = function () {
        if (restored) return;
        restored = true;
        try {
          if (rfb._rfbConnectionState === 'connected' && rfb._supportsSetDesktopSize &&
              (rfb._display.width !== CRISP_W || rfb._display.height !== CRISP_H)) {
            rfb._forceRemoteDesktopSize(CRISP_W, CRISP_H);
          }
        } catch (e) {}
      };
      try { rfb.addEventListener('connect', function () { setTimeout(tryRestore, 900); }); } catch (e) {}
      setTimeout(tryRestore, 2500);
    }
  }, 30);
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
