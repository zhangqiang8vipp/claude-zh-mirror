#!/usr/bin/env python3
import ctypes
import sys
import numpy as np
from PIL import Image

W, H = 1280, 960
out_path = sys.argv[1] if len(sys.argv) > 1 else "/tmp/x99-chat-crop.png"

x11 = ctypes.cdll.LoadLibrary("libX11.so.6")
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
x11.XDefaultRootWindow.restype = ctypes.c_ulong
x11.XGetImage.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_uint, ctypes.c_uint, ctypes.c_ulong, ctypes.c_int]
x11.XGetImage.restype = ctypes.c_void_p
x11.XDestroyImage.argtypes = [ctypes.c_void_p]
x11.XCloseDisplay.argtypes = [ctypes.c_void_p]


class XImage(ctypes.Structure):
    _fields_ = [
        ("width", ctypes.c_int), ("height", ctypes.c_int),
        ("xoffset", ctypes.c_int), ("format", ctypes.c_int),
        ("data", ctypes.POINTER(ctypes.c_ubyte)),
        ("byte_order", ctypes.c_int), ("bitmap_unit", ctypes.c_int),
        ("bitmap_bit_order", ctypes.c_int), ("bitmap_pad", ctypes.c_int),
        ("depth", ctypes.c_int), ("bytes_per_line", ctypes.c_int),
        ("bits_per_pixel", ctypes.c_int),
    ]


dpy = x11.XOpenDisplay(b":99")
if not dpy:
    sys.exit(1)
try:
    root = x11.XDefaultRootWindow(dpy)
    ptr = x11.XGetImage(dpy, root, 0, 0, W, H, 0xFFFFFFFF, 2)
    if not ptr:
        sys.exit(2)
    try:
        ximg = ctypes.cast(ptr, ctypes.POINTER(XImage)).contents
        buf = np.ctypeslib.as_array(ximg.data, shape=(H, W, 4))
        # Crop strictly to main chat body (exclude left sidebar x<270, top bar y<72, bottom composer y>845)
        crop = buf[72:845, 270:1215, :]
        gray = (0.114 * crop[:, :, 0] + 0.587 * crop[:, :, 1] + 0.299 * crop[:, :, 2]).astype(np.uint8)
        # If dark mode (median < 120), invert to crisp black-on-white for maximum OCR accuracy!
        if float(np.median(gray)) < 120.0:
            gray = 255 - gray
        im = Image.fromarray(gray).resize((int(gray.shape[1] * 1.5), int(gray.shape[0] * 1.5)), Image.LANCZOS)
        im.save(out_path)
    finally:
        x11.XDestroyImage(ptr)
finally:
    x11.XCloseDisplay(dpy)
print("GRAB_OK")
