#!/usr/bin/env python3
import ctypes, json, subprocess, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 18766
clients = set()
clients_lock = threading.Lock()

x11 = ctypes.cdll.LoadLibrary("libX11.so.6")
xfixes = ctypes.cdll.LoadLibrary("libXfixes.so.3")

x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
x11.XDefaultRootWindow.restype = ctypes.c_ulong
x11.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
x11.XInternAtom.restype = ctypes.c_ulong
x11.XNextEvent.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
x11.XNextEvent.restype = ctypes.c_int

xfixes.XFixesQueryExtension.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int)]
xfixes.XFixesQueryExtension.restype = ctypes.c_int
xfixes.XFixesSelectSelectionInput.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong]

# XFixesSetSelectionOwnerNotifyMask = 1 << 0
XFIXES_OWNER_NOTIFY_MASK = 1

def read_x99_clip():
    try:
        out = subprocess.check_output(
            ["xclip", "-o", "-selection", "clipboard"],
            env={"DISPLAY": ":99", "PATH": "/usr/bin:/bin"},
            stderr=subprocess.DEVNULL,
            timeout=1.5,
        ).decode("utf-8", errors="replace").replace("\r\n", "\n").strip()
        return out
    except Exception:
        return ""

def broadcast(text):
    payload = f"data: {json.dumps({'text': text, 'ts': int(time.time()*1000)})}\n\n".encode("utf-8")
    dead = []
    with clients_lock:
        for wfile in clients:
            try:
                wfile.write(payload)
                wfile.flush()
            except Exception:
                dead.append(wfile)
        for d in dead:
            clients.discard(d)

def xfixes_loop():
    while True:
        dpy = x11.XOpenDisplay(b":99")
        if not dpy:
            time.sleep(1.5)
            continue
        ev_base = ctypes.c_int(0)
        err_base = ctypes.c_int(0)
        if not xfixes.XFixesQueryExtension(dpy, ctypes.byref(ev_base), ctypes.byref(err_base)):
            time.sleep(2.0)
            continue
        root = x11.XDefaultRootWindow(dpy)
        clip_atom = x11.XInternAtom(dpy, b"CLIPBOARD", 0)
        xfixes.XFixesSelectSelectionInput(dpy, root, clip_atom, XFIXES_OWNER_NOTIFY_MASK)
        ev_buf = ctypes.create_string_buffer(256)
        print("[x99-xfixes] Listening for X11 XFixes CLIPBOARD events (0% CPU)", flush=True)
        while True:
            x11.XNextEvent(dpy, ev_buf)
            # Tiny settle for Electron to finish writing selection data
            time.sleep(0.05)
            text = read_x99_clip()
            if text:
                broadcast(text)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if self.path == "/health":
            with clients_lock:
                cnt = len(clients)
            body = json.dumps({"ok": True, "mode": "xfixes", "clients": cnt}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == "/events":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            try:
                self.wfile.write(b": connected (xfixes)\n\n")
                self.wfile.flush()
            except Exception:
                return
            with clients_lock:
                clients.add(self.wfile)
            try:
                while True:
                    time.sleep(25)
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
            except Exception:
                pass
            finally:
                with clients_lock:
                    clients.discard(self.wfile)
            return

        self.send_response(404)
        self.end_headers()

if __name__ == "__main__":
    t = threading.Thread(target=xfixes_loop, daemon=True)
    t.start()
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"[x99-xfixes-sse] Ready on 127.0.0.1:{PORT}", flush=True)
    srv.serve_forever()