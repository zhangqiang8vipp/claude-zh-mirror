#!/usr/bin/env node
const { execFileSync } = require("child_process");

const FAST_BIGRAMS = new Set([
  "th","he","in","er","an","re","on","at","en","nd","ti","es","or","te","of","ed","is","it",
  "al","ar","st","to","nt","ng","se","ha","ou","io","le","ve","co","me","de","hi","ri","ro",
  "ic","ne","ea","ra","ce","li","ch","ll","be","ma","si","om","ur","ca","el","ta","la","ns"
]);
const NEIGHBORS = {
  a:"sqw", b:"vgn", c:"xdfv", d:"sfe", e:"wrd", f:"dgr", g:"fht", h:"gjy",
  i:"uko", j:"hku", k:"jli", l:"ko", m:"njk", n:"bmh", o:"ilp", p:"ol",
  r:"etf", s:"awd", t:"ryg", u:"yij", v:"cfgb", w:"qes", y:"tuh"
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (min, max) => Math.floor(min + Math.random() * (max - min + 1));

function xdo(args) {
  execFileSync("xdotool", args, { env: { ...process.env, DISPLAY: ":99" }, stdio: "ignore" });
}

function setX99Clipboard(str) {
  try {
    execFileSync("curl", ["-sf", "--max-time", "3", "-X", "POST", "http://127.0.0.1:18766/set-clipboard", "-H", "Content-Type: application/json", "--data-binary", "@-"], {
      input: JSON.stringify({ text: str, autoPaste: false }),
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 3500,
    });
    return;
  } catch {}
  execFileSync("xclip", ["-selection", "clipboard", "-i"], {
    env: { ...process.env, DISPLAY: ":99" },
    input: Buffer.from(str, "utf8"),
    stdio: ["pipe", "ignore", "ignore"],
    timeout: 3000,
  });
}

function splitSegments(text) {
  const parts = text.replace(/\r\n/g, "\n").split(/(```[\s\S]*?```)/g);
  const segs = [];
  for (const part of parts) {
    if (!part) continue;
    const isCode = part.startsWith("```") && part.endsWith("```");
    const isLong = part.length > 320 || part.split("\n").length >= 7;
    segs.push({ kind: isCode || isLong ? "paste" : "type", text: part });
  }
  return segs;
}

function getMousePos() {
  try {
    const out = execFileSync("xdotool", ["getmouselocation", "--shell"], { env: { ...process.env, DISPLAY: ":99" }, encoding: "utf8" });
    const x = Number((out.match(/X=(\d+)/) || [])[1] || 0);
    const y = Number((out.match(/Y=(\d+)/) || [])[1] || 0);
    return { x, y };
  } catch {
    return { x: 0, y: 0 };
  }
}

function getClaudeWindow() {
  try {
    const ids = execFileSync("xdotool", ["search", "--onlyvisible", "--class", "com.anthropic.Claude"], {
      env: { ...process.env, DISPLAY: ":99" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim().split(/\s+/).filter(Boolean);
    let best = null;
    for (const id of ids) {
      let name = "";
      try {
        name = execFileSync("xdotool", ["getwindowname", id], { env: { ...process.env, DISPLAY: ":99" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {}
      if (!name && ids.length > 1) continue;
      let geom = {};
      try {
        const out = execFileSync("xdotool", ["getwindowgeometry", "--shell", id], { env: { ...process.env, DISPLAY: ":99" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
        for (const line of out.split(/\r?\n/)) {
          const kv = line.split("=");
          if (kv.length === 2) geom[kv[0].trim()] = Number(kv[1].trim());
        }
      } catch {}
      const w = geom.WIDTH || 1280, h = geom.HEIGHT || 960;
      const isNamed = /— Claude$/.test(name);
      const score = (isNamed ? 1e9 : 0) + w * h;
      if (w >= 300 && h >= 300 && (!best || score > best.score)) {
        best = { id, name, x: geom.X || 0, y: geom.Y || 0, width: w, height: h, score };
      }
    }
    return best;
  } catch {
    return null;
  }
}

function getComposerInfo() {
  try {
    const out = execFileSync("/usr/bin/python3", ["/usr/local/bin/x99-a11y.py", "composer-rect"], {
      env: { ...process.env, DISPLAY: ":99" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2500,
    }).trim();
    const line = out.split(/\r?\n/).filter(Boolean).pop() || "{}";
    const j = JSON.parse(line);
    return j && j.ok ? j : null;
  } catch {
    return null;
  }
}

// Natural mouse entry: if cursor is ALREADY in the Reply box, click in-place without drifting;
// otherwise sweep smoothly into Claude's bottom Reply box. Prefer live AT-SPI composer rect
// (works when the right artifact panel narrows the chat column), fallback to scaled 1280 layout.
async function humanMouseMoveAndClick(win) {
  const wx = win?.x || 0, wy = win?.y || 0, ww = win?.width || 1280, wh = win?.height || 960;
  const px = (v) => wx + v * ww / 1280;
  const py = (v) => wy + v * wh / 960;
  let info = getComposerInfo();
  if (info && info.menu) {
    try { xdo(["key", "Escape"]); } catch {}
    await sleep(rand(130, 190));
    info = getComposerInfo();
  }
  const entry = info && Array.isArray(info.entry) ? info.entry : null;
  const cur = getMousePos();
  let sx = cur.x > 0 && cur.x < wx + ww - 5 ? cur.x : rand(Math.round(px(520)), Math.round(px(760)));
  let sy = cur.y > 0 && cur.y < wy + wh - 5 ? cur.y : rand(Math.round(py(420)), Math.round(py(680)));

  // Keep clicks strictly inside the upper-left/center textarea zone, away from right-side voice/mic/send buttons.
  const safe = entry
    ? {
        x0: entry[0] + Math.min(28, entry[2] * 0.08),
        x1: entry[0] + Math.max(Math.min(28, entry[2] * 0.08) + 36, entry[2] - Math.max(130, entry[2] * 0.28)),
        y0: entry[3] <= 42 ? entry[1] + entry[3] * 0.25 : entry[1] + 12,
        y1: entry[3] <= 42 ? entry[1] + entry[3] * 0.72 : entry[1] + Math.min(entry[3] * 0.48, Math.max(26, entry[3] - 46)),
      }
    : { x0: px(460), x1: px(790), y0: py(852), y1: py(876) };

  const alreadyInBox = sx >= safe.x0 && sx <= safe.x1 && sy >= safe.y0 && sy <= safe.y1;
  if (alreadyInBox) {
    await sleep(rand(40, 100));
    xdo(["click", "1"]);
    await sleep(rand(90, 190));
    return;
  }

  // Target: inside the safe text zone only.
  const tx = safe.x0 + Math.random() * Math.max(1, safe.x1 - safe.x0);
  const ty = safe.y0 + Math.random() * Math.max(1, safe.y1 - safe.y0);

  // Only when cursor is far away/parked, occasionally (~30%) enter from left/right edge
  if (Math.random() < 0.30) {
    if (Math.random() < 0.5) { sx = rand(wx + 24, wx + 110); sy = rand(Math.round(py(540)), Math.round(py(860))); }
    else { sx = rand(Math.max(wx + 200, wx + ww - 120), Math.max(wx + 240, wx + ww - 25)); sy = rand(Math.round(py(540)), Math.round(py(860))); }
    xdo(["mousemove", String(sx), String(sy)]);
    await sleep(rand(20, 45));
  }

  const dist = Math.hypot(tx - sx, ty - sy);
  if (dist > 6) {
    // Organic single-arc Bezier sweep directly into the Reply box
    const bend = Math.min(56, Math.max(10, dist * 0.14)) * (Math.random() < 0.5 ? -1 : 1);
    const c1x = sx + (tx - sx) * 0.33 + bend * 0.6 + rand(-14, 14);
    const c1y = sy + (ty - sy) * 0.28 + bend * 0.4 + rand(-12, 12);
    const c2x = sx + (tx - sx) * 0.72 + bend * 0.3 + rand(-10, 10);
    const c2y = sy + (ty - sy) * 0.78 + rand(-8, 8);

    const steps = Math.max(9, Math.min(26, Math.round(dist / 28) + rand(4, 8)));
    for (let s = 1; s <= steps; s++) {
      const rawT = s / steps;
      const t = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
      const u = 1 - t;
      const x = Math.round(u*u*u*sx + 3*u*u*t*c1x + 3*u*t*t*c2x + t*t*t*tx);
      const y = Math.round(u*u*u*sy + 3*u*u*t*c1y + 3*u*t*t*c2y + t*t*t*ty);
      xdo(["mousemove", String(x), String(y)]);
      await sleep(rand(8, 19));
    }
  }

  await sleep(rand(55, 135));
  xdo(["click", "1"]);
  await sleep(rand(110, 240));
}

function calcDelay(prev, curr, base, burst) {
  let f = burst;
  if (prev) {
    if (prev.toLowerCase() === curr.toLowerCase()) f *= 0.65;
    else if (FAST_BIGRAMS.has((prev + curr).toLowerCase())) f *= 0.62;
  }
  if (/[A-Z]/.test(curr)) f *= 1.35;
  else if (/[0-9]/.test(curr)) f *= 1.45;
  else if (!/[a-zA-Z ]/.test(curr)) f *= 1.55;

  let ms = Math.round(base * f * (0.72 + Math.random() * 0.65));
  if (curr === " ") {
    const p = Math.random();
    if (p < 0.04) ms += rand(250, 500);
    else if (p < 0.22) ms += rand(75, 200);
  } else if (/[.?!]/.test(curr)) {
    ms += rand(130, 300);
  } else if (/[,;:]/.test(curr)) {
    ms += rand(80, 180);
  }
  return Math.max(11, ms);
}

(async () => {
  const b64 = process.argv[2] || "";
  const baseDelay = Number(process.argv[3] || 40);
  const autoSend = process.argv[4] !== "0";
  const text = Buffer.from(b64, "base64").toString("utf8");

  let win = getClaudeWindow();
  try {
    const wid = win?.id || execFileSync("xdotool", ["search", "--onlyvisible", "--class", "com.anthropic.Claude"], { env: { ...process.env, DISPLAY: ":99" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split(/\s+/)[0];
    if (wid) {
      xdo(["windowactivate", wid]);
      xdo(["windowfocus", wid]);
      await sleep(rand(70, 190));
    }
  } catch {}

  // Natural Bezier mouse sweep + click input box inside :99 (zero impact on Windows cursor)
  await humanMouseMoveAndClick(win);

  const segments = splitSegments(text);
  let didSelfCorrect = false;
  const allowSelfCorrect = text.length >= 28 && !text.includes("```") && Math.random() < 0.22;
  let burst = 1.0;
  let burstLeft = rand(5, 13);

  for (const seg of segments) {
    if (seg.kind === "paste") {
      const mLead = seg.text.match(/^\n+/);
      const mTrail = seg.text.match(/\n+$/);
      const leadCount = mLead ? mLead[0].length : 0;
      const trailCount = mTrail && mTrail[0].length !== seg.text.length ? mTrail[0].length : 0;
      const core = seg.text.trim();

      for (let k = 0; k < leadCount; k++) {
        xdo(["key", "--clearmodifiers", "Shift+Return"]);
        await sleep(rand(70, 140));
      }
      if (core) {
        setX99Clipboard(core);
        await sleep(rand(110, 240));
        xdo(["key", "--clearmodifiers", "ctrl+v"]);
        await sleep(rand(180, 340));
      }
      for (let k = 0; k < trailCount; k++) {
        xdo(["key", "--clearmodifiers", "Shift+Return"]);
        await sleep(rand(70, 140));
      }
      continue;
    }

    const lines = seg.text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) {
        xdo(["key", "--clearmodifiers", "Shift+Return"]);
        await sleep(rand(110, 210));
      }
      let prev = "";
      const line = lines[i];
      for (let j = 0; j < line.length; j++) {
        const c = line[j];
        if (--burstLeft <= 0) {
          burst = 0.72 + Math.random() * 0.62;
          burstLeft = rand(5, 14);
        }
        if (allowSelfCorrect && !didSelfCorrect && j > 5 && j < line.length - 4 && /^[a-z]$/.test(c) && NEIGHBORS[c] && Math.random() < 0.04) {
          const neigh = NEIGHBORS[c];
          const wrong = neigh[rand(0, neigh.length - 1)];
          xdo(["type", "--delay", "0", "--clearmodifiers", "--", wrong]);
          await sleep(rand(95, 180));
          xdo(["key", "--clearmodifiers", "BackSpace"]);
          await sleep(rand(55, 115));
          didSelfCorrect = true;
        }
        xdo(["type", "--delay", "0", "--clearmodifiers", "--", c]);
        await sleep(calcDelay(prev, c, baseDelay, burst));
        prev = c;
      }
    }
  }

  if (autoSend) {
    await sleep(rand(260, 780));
    xdo(["key", "--clearmodifiers", "Return"]);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });