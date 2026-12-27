#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Reusable regression tests for the :99 human-like control core and daemon.

Run inside WSL (the daemon depends on libX11/libXtst):

    python3 -m unittest discover -s tests -p "test_*.py" -v

or from Windows:

    tests\\run-x99-tests.bat
"""
import importlib.util
import json
import math
import os
import random
import statistics
import sys
sys.dont_write_bytecode = True
import threading
import unittest
import urllib.error
import urllib.request
from unittest import mock
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = ROOT / "wsl-scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import x99_human_core as core  # noqa: E402


class FakeClock:
    def __init__(self):
        self.t = 0.0

    def perf_counter(self):
        return self.t

    def sleep(self, seconds):
        self.t += max(0.0, float(seconds))

    def time(self):
        return self.t


class FakeInput:
    """In-memory XTEST stand-in used by deterministic motion/typing tests."""

    def __init__(self, x=640.0, y=480.0, clock=None):
        self.x, self.y = float(x), float(y)
        self.clock = clock
        self.moves = []
        self.buffer = []
        self.backspaces = 0
        self.mouse_downs = 0
        self.mouse_ups = 0
        self.k_backspace = 0xFF08
        self.k_escape = 0xFF1B
        self.k_return = 0xFF0D
        self.k_ctrl = 0xFFE3

    def pointer(self):
        return self.x, self.y

    def move(self, x, y):
        self.x, self.y = float(x), float(y)
        t = self.clock.t if self.clock is not None else 0.0
        self.moves.append((t, self.x, self.y))

    def sync(self):
        pass

    def mouse_down(self):
        self.mouse_downs += 1

    def mouse_up(self):
        self.mouse_ups += 1

    def tap_char(self, ch, hold_ms=50):
        self.buffer.append(ch)
        return True

    def tap_code(self, code, hold_ms=50):
        if code == self.k_backspace:
            self.backspaces += 1
            if self.buffer:
                self.buffer.pop()
        return True

    def chord(self, *args, **kwargs):
        pass

    def keycode_for_char(self, ch):
        return (ord(ch) & 0xFF, False)


def pearson(xs, ys):
    mx, my = statistics.mean(xs), statistics.mean(ys)
    cov = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    vx = sum((x - mx) ** 2 for x in xs) ** 0.5
    vy = sum((y - my) ** 2 for y in ys) ** 0.5
    return cov / max(1e-9, vx * vy)


class CoreMathTest(unittest.TestCase):
    def test_sigma_lognormal_progress_endpoints_and_monotonic(self):
        vals = [core._sigma_lognormal_progress(i / 100.0) for i in range(101)]
        self.assertEqual(vals[0], 0.0)
        self.assertEqual(vals[-1], 1.0)
        for a, b in zip(vals, vals[1:]):
            self.assertGreaterEqual(b, a - 1e-12)

    def test_fitts_duration_grows_with_distance_and_shrinks_with_width(self):
        for _ in range(30):
            close = core._fitts_mt_ms(120, 30)
            far = core._fitts_mt_ms(460, 30)
            wide = core._fitts_mt_ms(300, 180)
            self.assertGreaterEqual(close, 135.0)
            self.assertLessEqual(far, 760.0)
            self.assertGreater(far, close)
            # Large targets still cannot collapse below ballistic speed floor.
            self.assertGreaterEqual(wide, 300 * 0.87)


class TypingModelTest(unittest.TestCase):
    def setUp(self):
        self._orig = {
            "sleep_ms": core.sleep_ms,
            "fallback": core._fallback_type_char,
            "rate": core.TYPO_RATE_PER_CHAR,
            "weights": core.TYPO_KIND_WEIGHTS,
        }
        core.sleep_ms = lambda ms: None
        core._fallback_type_char = lambda ch: None

    def tearDown(self):
        core.sleep_ms = self._orig["sleep_ms"]
        core._fallback_type_char = self._orig["fallback"]
        core.TYPO_RATE_PER_CHAR = self._orig["rate"]
        core.TYPO_KIND_WEIGHTS = self._orig["weights"]

    @staticmethod
    def _type(text, allow=True):
        inp = FakeInput()
        core.type_segment(inp, text, 38.0, allow_self_correct=allow)
        return "".join(inp.buffer), inp.backspaces

    def test_normal_text_exact_without_correction(self):
        text = "Normal typing should reproduce every character, 100% exactly."
        core.TYPO_RATE_PER_CHAR = 0.0
        out, bs = self._type(text, allow=True)
        self.assertEqual(out, text)
        self.assertEqual(bs, 0)

    def test_forced_adjacent_typo_self_corrects(self):
        text = "The quick brown fox jumps over the lazy dog and checks spelling."
        core.TYPO_RATE_PER_CHAR = 1.0
        core.TYPO_KIND_WEIGHTS = (("adjacent", 1.0),)
        out, bs = self._type(text, allow=True)
        self.assertEqual(out, text)
        self.assertEqual(bs, 1)

    def test_forced_double_typo_self_corrects(self):
        text = "The quick brown fox jumps over the lazy dog and checks spelling."
        core.TYPO_RATE_PER_CHAR = 1.0
        core.TYPO_KIND_WEIGHTS = (("double", 1.0),)
        out, bs = self._type(text, allow=True)
        self.assertEqual(out, text)
        self.assertEqual(bs, 1)

    def test_forced_transpose_typo_self_corrects(self):
        text = "The quick brown fox jumps over the lazy dog and checks spelling."
        core.TYPO_RATE_PER_CHAR = 1.0
        core.TYPO_KIND_WEIGHTS = (("transpose", 1.0),)
        out, bs = self._type(text, allow=True)
        self.assertEqual(out, text)
        self.assertEqual(bs, 2)

    def test_random_mix_always_ends_with_exact_text(self):
        random.seed(12345)
        samples = [
            "The quick brown fox jumps over the lazy dog while typing a longer prompt.",
            "Please summarise the article and keep all technical details intact, then explain tradeoffs.",
            "Hello world, this is a normal English sentence used to verify typo correction.",
        ]
        core.TYPO_RATE_PER_CHAR = 1.0
        core.TYPO_KIND_WEIGHTS = (("adjacent", 0.60), ("double", 0.22), ("transpose", 0.18))
        seen_bs = set()
        for i in range(80):
            src = samples[i % len(samples)]
            out, bs = self._type(src, allow=True)
            self.assertEqual(out, src)
            seen_bs.add(bs)
        self.assertIn(2, seen_bs)


class MouseModelTest(unittest.TestCase):
    def setUp(self):
        self._orig_time = core.time
        self._orig_random_state = random.getstate()

    def tearDown(self):
        core.time = self._orig_time
        random.setstate(self._orig_random_state)

    def test_click_emits_exactly_one_press_release_and_exact_endpoint(self):
        core.time = clock = FakeClock()
        inp = FakeInput(x=640.0, y=480.0, clock=clock)
        target = (820.0, 610.0)
        result = core.human_move_and_click(inp, target[0], target[1], target_width=30.0)
        self.assertEqual((inp.x, inp.y), target)
        self.assertEqual(inp.mouse_downs, 1)
        self.assertEqual(inp.mouse_ups, 1)
        self.assertGreater(len(inp.moves), 5)
        self.assertEqual(result["to"], [820.0, 610.0])

    def test_simulation_rubric_reaches_95(self):
        random.seed(20261219)
        dists = [45, 90, 170, 300, 460]
        widths = [30.0, 180.0]
        trials = []
        for requested_dist in dists:
            for width in widths:
                for _ in range(40):
                    clock = FakeClock()
                    core.time = clock
                    ang = random.uniform(-2.2, 2.2)
                    sx, sy = 640.0, 480.0
                    tx = max(5.0, min(1274.0, sx + requested_dist * math.cos(ang)))
                    ty = max(5.0, min(954.0, sy + requested_dist * math.sin(ang) * 0.65))
                    inp = FakeInput(sx, sy, clock)
                    core.human_move_and_click(inp, tx, ty, target_width=width)

                    t0 = inp.moves[0][0]
                    dur_ms = (inp.moves[-1][0] - t0) * 1000.0
                    end_err = math.hypot(inp.x - tx, inp.y - ty)
                    dx, dy = tx - sx, ty - sy
                    length = max(1e-6, math.hypot(dx, dy))
                    projections = [
                        ((mx - sx) * dx + (my - sy) * dy) / (length * length)
                        for _, mx, my in inp.moves
                    ]
                    steps, dts, speeds = [], [], []
                    for i in range(1, len(inp.moves)):
                        dt = max(1e-6, inp.moves[i][0] - inp.moves[i - 1][0])
                        step = math.hypot(
                            inp.moves[i][1] - inp.moves[i - 1][1],
                            inp.moves[i][2] - inp.moves[i - 1][2],
                        )
                        steps.append(step)
                        dts.append(dt * 1000.0)
                        if dt >= 0.006:
                            speeds.append(step / dt)
                    lateral = [
                        abs((mx - sx) * (-dy) + (my - sy) * dx) / length
                        for _, mx, my in inp.moves
                    ]
                    trials.append({
                        "dist": length,
                        "width": width,
                        "dur": dur_ms,
                        "end_err": end_err,
                        "curved": max(lateral),
                        "overshoot": max(projections),
                        "max_step": max(steps),
                        "med_dt": statistics.median(dts),
                        "p95_dt": sorted(dts)[int(len(dts) * 0.95) - 1],
                        "p95_speed": sorted(speeds)[int(len(speeds) * 0.95) - 1],
                    })

        end_ok = sum(t["end_err"] < 0.01 for t in trials) / len(trials)
        curved_rate = sum(t["curved"] > 0.8 for t in trials) / len(trials)
        fitts_corr = pearson(
            [math.log2(t["dist"] / t["width"] + 1) for t in trials],
            [t["dur"] for t in trials],
        )
        long_small = [t for t in trials if t["dist"] >= 170 and t["width"] <= 30.1]
        overshoot_rate = sum(t["overshoot"] > 1.015 for t in long_small) / len(long_small)
        corr_rate = sum(
            t["overshoot"] > 1.015 or t["overshoot"] < 0.985 for t in long_small
        ) / len(long_small)
        med_dt = statistics.median([t["med_dt"] for t in trials])
        p95_dt = statistics.median([t["p95_dt"] for t in trials])
        p95_speed = statistics.median([t["p95_speed"] for t in trials if t["dist"] >= 170])
        bad_step = sum(t["max_step"] > max(20.0, t["dist"] * 0.38) for t in trials) / len(trials)
        finite = all(math.isfinite(t["dur"]) and t["dur"] > 25 for t in trials)

        checks = {
            "endpoint": end_ok >= 0.999,
            "curve": curved_rate >= 0.97,
            "fitts": fitts_corr >= 0.72,
            "correction": 0.15 <= overshoot_rate <= 0.50 and 0.18 <= corr_rate <= 0.70,
            "cadence": 10.0 <= med_dt <= 16.0 and p95_dt <= 40.0,
            "speed": p95_speed <= 4500.0 and bad_step <= 0.02,
            "finite": finite,
        }
        score = sum(
            15 if checks[k] else 0
            for k in ("endpoint", "curve", "fitts", "correction", "cadence", "speed")
        ) + (10 if checks["finite"] else 0)
        print(
            f"\n[motion] trials={len(trials)} score={score}/100 endpoint={end_ok:.3f} "
            f"curved={curved_rate:.3f} fitts_r={fitts_corr:.3f} "
            f"correction={corr_rate:.3f} med_dt={med_dt:.1f}ms p95_speed={p95_speed:.0f}px/s"
        )
        self.assertTrue(all(checks.values()), f"failed checks: {checks}")
        self.assertGreaterEqual(score, 95)


class AppLaunchPendingTest(unittest.TestCase):
    """A launch that timed out but is still starting must be adopted, not spawned twice."""

    def tearDown(self):
        core._clear_app_pending("files")

    def test_alive_pending_launch_is_adopted_without_respawn(self):
        core._clear_app_pending("files")
        core._set_app_pending("files", os.getpid(), core.time.time())
        windows_seq = [
            {"windows": []},
            {"windows": []},
            {"windows": [{"id": "0x123", "wmClass": ["Thunar"], "name": "home"}]},
        ]
        with mock.patch.object(core, "desktop_windows", side_effect=windows_seq), \
             mock.patch.object(core, "activate_window", return_value={"ok": True}), \
             mock.patch.object(core.subprocess, "Popen", side_effect=AssertionError("must not spawn a second process")):
            res = core.launch_app("files")
        self.assertTrue(res.get("ok"), res)
        self.assertTrue(res.get("adopted_pending"), res)
        self.assertEqual(res.get("pid"), os.getpid())
        self.assertIsNone(core._get_app_pending("files"))


class DaemonLockRegressionTest(unittest.TestCase):
    """Regression tests for /health acquiring a non-released RLock (fixed 2026-12-19)."""

    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location(
            "x99_control_under_test", SCRIPTS / "x99-control.py"
        )
        cls.mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.mod)
        cls.orig_do_select = cls.mod.core.do_select
        cls.orig_human_type = cls.mod.core.human_type
        cls.orig_launch_app = cls.mod.core.launch_app
        cls.server = cls.mod.Server(("127.0.0.1", 0), cls.mod.Handler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    @classmethod
    def tearDownClass(cls):
        cls.mod.core.do_select = cls.orig_do_select
        cls.mod.core.human_type = cls.orig_human_type
        cls.mod.core.launch_app = cls.orig_launch_app
        cls.server.shutdown()
        cls.server.server_close()
        cls.mod.core.ACTION_LOCK = None

    def _request(self, path, payload=None, timeout=3):
        url = f"http://127.0.0.1:{self.port}{path}"
        data = None
        headers = {}
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers)
        try:
            with self.opener.open(req, timeout=timeout) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8") or "{}")

    def test_health_does_not_leak_action_lock(self):
        lock = self.mod.ACTION_LOCK
        for _ in range(5):
            status, payload = self._request("/health")
            self.assertEqual(status, 200)
            self.assertTrue(payload["ok"])
            self.assertFalse(payload["busy"])
        acquired = lock.acquire(timeout=0.5)
        self.assertTrue(acquired, "ACTION_LOCK leaked by /health")
        if acquired:
            lock.release()

    def test_health_reports_busy_without_blocking(self):
        lock = self.mod.ACTION_LOCK
        self.assertTrue(lock.acquire(blocking=False))
        try:
            status, payload = self._request("/health")
            self.assertEqual(status, 200)
            self.assertTrue(payload["busy"])
        finally:
            lock.release()
        status, payload = self._request("/health")
        self.assertEqual(status, 200)
        self.assertFalse(payload["busy"])

    def test_select_after_health_completes_and_releases_lock(self):
        calls = []

        def fake_select(title, index=None, uuid=None):
            calls.append((title, index, uuid))
            return {"ok": True, "method": "stub"}

        self.mod.core.do_select = fake_select
        self.addCleanup(lambda: setattr(self.mod.core, "do_select", self.orig_do_select))

        # The original bug froze here: /health left RLock held by its handler thread.
        self._request("/health")
        status, payload = self._request(
            "/select", {"title": "Biology pipeline", "index": 2, "uuid": "a11y-test"}
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["method"], "stub")
        self.assertIn("daemon_ms", payload)
        self.assertEqual(calls, [("Biology pipeline", 2, "a11y-test")])
        self.assertTrue(self.mod.ACTION_LOCK.acquire(timeout=0.5))
        self.mod.ACTION_LOCK.release()

    def test_select_reports_busy_while_running(self):
        entered = threading.Event()
        release = threading.Event()

        def slow_select(title, index=None, uuid=None):
            entered.set()
            release.wait(2.0)
            return {"ok": True, "method": "slow-stub"}

        self.mod.core.do_select = slow_select
        self.addCleanup(lambda: setattr(self.mod.core, "do_select", self.orig_do_select))
        result = {}

        def client():
            result["response"] = self._request("/select", {"title": "x"}, timeout=5)

        thread = threading.Thread(target=client)
        thread.start()
        self.assertTrue(entered.wait(1.0))
        status, payload = self._request("/health")
        self.assertEqual(status, 200)
        self.assertTrue(payload["busy"])
        release.set()
        thread.join(timeout=3.0)
        self.assertFalse(thread.is_alive())
        self.assertEqual(result["response"][0], 200)
        self.assertTrue(result["response"][1]["ok"])
        self._request("/health")
        self.assertTrue(self.mod.ACTION_LOCK.acquire(timeout=0.5))
        self.mod.ACTION_LOCK.release()

    def test_launch_shares_action_lock_and_releases(self):
        entered = threading.Event()
        release = threading.Event()

        def slow_launch(app_key):
            entered.set()
            release.wait(2.0)
            return {"ok": True, "app": app_key, "launched": True}

        self.mod.core.launch_app = slow_launch
        self.addCleanup(lambda: setattr(self.mod.core, "launch_app", self.orig_launch_app))
        result = {}

        def client():
            result["response"] = self._request("/launch", {"app": "files"}, timeout=5)

        thread = threading.Thread(target=client)
        thread.start()
        self.assertTrue(entered.wait(1.0))
        status, payload = self._request("/health")
        self.assertEqual(status, 200)
        self.assertTrue(payload["busy"], "/launch must share ACTION_LOCK with /select and /type")
        release.set()
        thread.join(timeout=3.0)
        self.assertFalse(thread.is_alive())
        self.assertEqual(result["response"][0], 200)
        self.assertTrue(result["response"][1]["ok"])
        self._request("/health")
        self.assertTrue(self.mod.ACTION_LOCK.acquire(timeout=0.5))
        self.mod.ACTION_LOCK.release()

    def test_type_after_health_completes_and_releases_lock(self):
        calls = []

        def fake_type(text, **kwargs):
            calls.append((text, kwargs))
            return {"ok": True, "chars": len(text)}

        self.mod.core.human_type = fake_type
        self.addCleanup(lambda: setattr(self.mod.core, "human_type", self.orig_human_type))
        self._request("/health")
        status, payload = self._request(
            "/type",
            {"text": "hello", "baseDelay": 40, "autoSend": False, "clickInput": False},
        )
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["chars"], 5)
        self.assertEqual(calls[0][0], "hello")
        self.assertFalse(calls[0][1]["auto_send"])
        self.assertTrue(self.mod.ACTION_LOCK.acquire(timeout=0.5))
        self.mod.ACTION_LOCK.release()

    def test_exception_in_core_releases_lock(self):
        def boom(*args, **kwargs):
            raise RuntimeError("boom")

        self.mod.core.do_select = boom
        self.addCleanup(lambda: setattr(self.mod.core, "do_select", self.orig_do_select))
        status, payload = self._request("/select", {"title": "x"})
        self.assertEqual(status, 500)
        self.assertFalse(payload["ok"])
        self.assertIn("boom", payload["error"])
        self.assertTrue(self.mod.ACTION_LOCK.acquire(timeout=0.5))
        self.mod.ACTION_LOCK.release()


class A11yPriorityTest(unittest.TestCase):
    """AT-SPI target rects must drive selection/focus before legacy fixed coordinates."""

    def setUp(self):
        self._orig_a11y_mod = core._A11Y_MOD
        self._orig_a11y_tried = core._A11Y_MOD_TRIED
        self._orig_composer_cache = dict(core._COMPOSER_CACHE)

    def tearDown(self):
        core._A11Y_MOD = self._orig_a11y_mod
        core._A11Y_MOD_TRIED = self._orig_a11y_tried
        core._COMPOSER_CACHE.clear()
        core._COMPOSER_CACHE.update(self._orig_composer_cache)

    def test_do_select_uses_atspi_sidebar_rect_before_fixed_index(self):
        clicks = []
        target = {"name": "Letter", "rect": [40, 425, 211, 30]}
        main = {"id": "0x800002", "width": 1600, "height": 900, "name": "Letter — Claude"}
        with mock.patch.object(core, "find_main", return_value=(main, [main])), \
             mock.patch.object(core, "activate", return_value=True), \
             mock.patch.object(core, "X99Input", return_value=FakeInput()), \
             mock.patch.object(core, "_get_sidebar_target", return_value=target), \
             mock.patch.object(core, "human_move_and_click", side_effect=lambda inp, x, y, **kw: clicks.append((x, y)) or {"ok": True}), \
             mock.patch.object(core, "wait_title", return_value=(True, "Letter — Claude")), \
             mock.patch.object(core, "sleep_ms", lambda ms: None), \
             mock.patch.object(core, "_lock_ctx", mock.MagicMock()):
            res = core.do_select("Letter", index=4)
        self.assertTrue(res.get("ok"), res)
        self.assertEqual(res.get("method"), "a11y-click")
        self.assertEqual(len(clicks), 1)
        x, y = clicks[0]
        self.assertTrue(40 <= x <= 251, (x, y))
        self.assertTrue(425 <= y <= 455, (x, y))
        self.assertEqual(res.get("target"), target)

    def test_click_input_box_prefers_atspi_grab_focus(self):
        info = {"ok": True, "entry": [624, 832, 578, 20], "focused": False, "menu": None}
        focused = {"ok": True, "focused": True, "entry": info["entry"], "method": "a11y-focus"}
        with mock.patch.object(core, "_get_composer_info", return_value=info), \
             mock.patch.object(core, "_focus_composer_via_a11y", return_value=focused), \
             mock.patch.object(core, "human_move_and_click",
                               side_effect=AssertionError("must not click when AT-SPI focus succeeds")):
            res = core.click_input_box(FakeInput())
        self.assertTrue(res.get("ok"), res)
        self.assertEqual(res.get("method"), "a11y-focus")
        self.assertEqual(res.get("entry"), info["entry"])

    def test_click_input_box_falls_back_to_a11y_rect_click(self):
        info = {"ok": True, "entry": [624, 832, 578, 20], "focused": False, "menu": None}
        clicks = []
        with mock.patch.object(core, "_get_composer_info", side_effect=[info, info]), \
             mock.patch.object(core, "_focus_composer_via_a11y", return_value={"ok": False, "focused": False}), \
             mock.patch.object(core, "sleep_ms", lambda ms: None), \
             mock.patch.object(core, "human_move_and_click",
                               side_effect=lambda inp, x, y, **kw: clicks.append((x, y)) or {"ok": True}):
            res = core.click_input_box(FakeInput())
        self.assertTrue(res.get("ok"), res)
        self.assertEqual(res.get("method"), "a11y-rect-click")
        self.assertEqual(len(clicks), 1)
        x, y = clicks[0]
        self.assertTrue(624 <= x <= 1202, (x, y))
        self.assertTrue(832 <= y <= 852, (x, y))

    def test_get_sidebar_target_accepts_module_target_rect(self):
        fake_mod = mock.Mock()
        fake_mod.find_sidebar_target_by_title.return_value = {"name": "Letter", "rect": [40, 425, 211, 30]}
        with mock.patch.object(core, "_get_a11y_mod", return_value=fake_mod):
            target = core._get_sidebar_target("Letter")
        self.assertEqual(target["rect"], [40, 425, 211, 30])
        fake_mod.find_sidebar_target_by_title.assert_called_once_with("Letter")

    def test_a11y_find_sidebar_target_exact_and_partial(self):
        spec = importlib.util.spec_from_file_location("x99_a11y_under_test", SCRIPTS / "x99-a11y.py")
        a11y = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(a11y)
        targets = [
            {"name": "Your first chat with Claude", "rect": [1, 1, 10, 10]},
            {"name": "Letter", "rect": [40, 425, 211, 30]},
        ]
        with mock.patch.object(a11y, "collect_sidebar_targets", return_value=targets):
            exact = a11y.find_sidebar_target(None, "Letter")
            partial = a11y.find_sidebar_target(None, "Your first chat")
            missing = a11y.find_sidebar_target(None, "No such conversation")
        self.assertEqual(exact["rect"], [40, 425, 211, 30])
        self.assertEqual(partial["name"], "Your first chat with Claude")
        self.assertIsNone(missing)

    def test_safe_click_zone_avoids_bottom_toolbar_and_right_buttons(self):
        # Measured live New Session card on 1600x900: text sits at y=463..482, icons at y=518..537 and x>=1100.
        card = [647, 448, 597, 102]
        x0, y0, x1, y1 = core.composer_safe_click_zone(card, is_card=True)
        self.assertGreaterEqual(x0, 670)
        self.assertLessEqual(x1, 1080)
        self.assertGreaterEqual(y0, 464)
        self.assertLessEqual(y1, 492)

    def test_click_input_box_moves_cursor_away_from_voice_button_and_uses_visual_card(self):
        card = [647, 448, 597, 102]
        clicks = []
        inp = FakeInput(x=1210.0, y=528.0)  # Hovering directly over Voice/Send button!
        with mock.patch.object(core, "_get_composer_info", return_value={"ok": True, "entry": None, "focused": False, "menu": None}), \
             mock.patch.object(core, "_detect_composer_card_visual", return_value=card), \
             mock.patch.object(core, "sleep_ms", lambda ms: None), \
             mock.patch.object(core, "human_move_and_click",
                               side_effect=lambda _inp, x, y, **kw: clicks.append((x, y)) or {"ok": True}):
            res = core.click_input_box(inp)
        self.assertEqual(res.get("method"), "visual-card-click")
        self.assertEqual(len(clicks), 1)
        tx, ty = clicks[0]
        self.assertTrue(675 <= tx <= 1079, (tx, ty))
        self.assertTrue(466 <= ty <= 492, (tx, ty))

    def test_detect_composer_card_visual_finds_centered_new_session_and_bottom_chat(self):
        import numpy as np

        # Dark theme New Session (centered box)
        img = np.full((900, 1600, 3), 25, dtype=np.uint8)
        img[448:550, 647:1244] = 48
        self.assertEqual(core.detect_composer_card_from_rgb(img), [647, 448, 597, 102])

        # Light theme Active Chat (message/code card above + bottom composer card)
        light = np.full((900, 1600, 3), 250, dtype=np.uint8)
        light[260:420, 560:1180] = 232  # earlier code block
        light[760:864, 560:1220] = 236  # bottom composer
        card = core.detect_composer_card_from_rgb(light)
        self.assertEqual(card, [560, 760, 660, 104])

    def test_a11y_scan_composer_matches_describe_task_and_avoids_search(self):
        spec = importlib.util.spec_from_file_location("x99_a11y_scan_test", SCRIPTS / "x99-a11y.py")
        a11y = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(a11y)

        class FakeNode:
            def __init__(self, role, name, rect, editable=False, focused=False):
                self._role = role
                self._name = name
                self._rect = rect
                self._editable = editable
                self._focused = focused

        frame = FakeNode("frame", "Claude", [0, 0, 1600, 900])
        search = FakeNode("entry", "Search", [40, 80, 200, 28], editable=True)
        prompt = FakeNode("entry", "Describe a task or ask a question", [655, 462, 560, 48], editable=True)
        voice_btn = FakeNode("push button", "Use voice mode", [1202, 514, 30, 30])
        nodes = [frame, search, prompt, voice_btn]

        with mock.patch.object(a11y, "iter_nodes", return_value=nodes), \
             mock.patch.object(a11y, "role_of", side_effect=lambda n: n._role), \
             mock.patch.object(a11y, "name_of", side_effect=lambda n: n._name), \
             mock.patch.object(a11y, "_node_visible_rect", side_effect=lambda n: n._rect), \
             mock.patch.object(a11y, "_is_editable", side_effect=lambda n: n._editable), \
             mock.patch.object(a11y, "_is_focused", side_effect=lambda n: n._focused):
            acc, rect, focused, menu, buttons = a11y._scan_composer(frame)
        self.assertIs(acc, prompt)
        self.assertEqual(rect, [655, 462, 560, 48])
        self.assertFalse(focused)
        self.assertIsNone(menu)
        self.assertEqual(buttons, [[1202, 514, 30, 30]])


if __name__ == "__main__":
    unittest.main(verbosity=2)