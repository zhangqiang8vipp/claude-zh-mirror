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

// Smooth cubic Bezier mouse sweep + natural click inside isolated DISPLAY=:99
async function humanMouseMoveAndClick() {
  const cur = getMousePos();
  // Target: near current cursor if user already placed it in input box, else bottom-center input area of 1280x960
  const hasPos = cur.x > 180 && cur.y > 180;
  const tx = hasPos ? cur.x + rand(-8, 8) : rand(560, 740);
  const ty = hasPos ? cur.y + rand(-5, 5) : rand(845, 875);

  // Start point: gentle arc offset away from target so mouse sweeps naturally
  const sx = Math.max(80, Math.min(1200, tx + (Math.random() < 0.5 ? -1 : 1) * rand(90, 210)));
  const sy = Math.max(80, Math.min(900, ty - rand(60, 170)));

  // Bezier control points for organic curve
  const c1x = sx + (tx - sx) * 0.35 + rand(-55, 55);
  const c1y = sy + (ty - sy) * 0.15 + rand(-40, 40);
  const c2x = sx + (tx - sx) * 0.78 + rand(-35, 35);
  const c2y = sy + (ty - sy) * 0.85 + rand(-30, 30);

  const steps = rand(14, 20);
  for (let s = 0; s <= steps; s++) {
    const rawT = s / steps;
    // Ease-in-out cubic
    const t = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
    const u = 1 - t;
    const x = Math.round(u*u*u*sx + 3*u*u*t*c1x + 3*u*t*t*c2x + t*t*t*tx);
    const y = Math.round(u*u*u*sy + 3*u*u*t*c1y + 3*u*t*t*c2y + t*t*t*ty);
    xdo(["mousemove", String(x), String(y)]);
    await sleep(rand(9, 22));
  }

  await sleep(rand(60, 130));
  xdo(["click", "1"]);
  await sleep(rand(110, 220));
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

  try {
    const wid = execFileSync("xdotool", ["search", "--name", "Claude"], { env: { ...process.env, DISPLAY: ":99" }, encoding: "utf8" }).trim().split(/\s+/)[0];
    if (wid) {
      xdo(["windowactivate", wid]);
      xdo(["windowfocus", wid]);
      await sleep(90);
    }
  } catch {}

  // Natural Bezier mouse sweep + click input box inside :99 (zero impact on Windows cursor)
  await humanMouseMoveAndClick();

  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let didSelfCorrect = false;
  const allowSelfCorrect = text.length >= 28 && !text.includes("```") && Math.random() < 0.22;
  let burst = 1.0;
  let burstLeft = rand(5, 13);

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

  if (autoSend) {
    await sleep(rand(220, 440));
    xdo(["key", "--clearmodifiers", "Return"]);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });