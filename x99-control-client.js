/**
 * HTTP client for the persistent WSL :99 human-control daemon (x99-control.py).
 * Avoids wsl.exe cold start (~200-400ms) for every switch / new chat / typing.
 */
const CONTROL_URL = process.env.X99_CONTROL_URL || "http://127.0.0.1:18767";

async function controlRequest(path, body, timeoutMs = 12000) {
  const opts = {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  let res;
  try {
    res = await fetch(CONTROL_URL + path, opts);
  } catch (e) {
    const err = new Error(`x99-control unavailable: ${e.message}`);
    err.code = "CONTROL_UNAVAILABLE";
    err.cause = e;
    throw err;
  }
  const data = await res.json().catch(() => null);
  if (!data || typeof data !== "object") {
    const err = new Error(`x99-control invalid response HTTP ${res.status}`);
    err.code = "CONTROL_BAD_RESPONSE";
    throw err;
  }
  return data;
}

async function controlHealth(timeoutMs = 800) {
  try {
    const d = await controlRequest("/health", undefined, timeoutMs);
    return !!(d && d.ok);
  } catch {
    return false;
  }
}

function controlSelect({ title, index, uuid }) {
  return controlRequest("/select", { title: title || "", index, uuid: uuid || "" }, 15000);
}

function controlNew() {
  return controlRequest("/new", {}, 10000);
}

function controlMode(mode) {
  return controlRequest("/mode", { mode }, 12000);
}

function controlRename({ title, newTitle }) {
  return controlRequest("/rename", { title: title || "", newTitle: newTitle || "" }, 25000);
}

function controlDelete({ title }) {
  return controlRequest("/delete", { title: title || "" }, 25000);
}

function controlA11yRestart(enabled) {
  return controlRequest("/a11y-restart", { enabled: Boolean(enabled) }, 35000);
}

function controlType({ text, baseDelay = 38, autoSend = true, clickInput = true }) {
  return controlRequest("/type", { text, baseDelay, autoSend, clickInput }, 90000);
}

function controlDesktop(timeoutMs = 3000) {
  return controlRequest("/desktop", undefined, timeoutMs);
}

function controlActivate(id, timeoutMs = 6000) {
  return controlRequest("/activate", { id }, timeoutMs);
}

function controlLaunch(app, timeoutMs = 14000) {
  return controlRequest("/launch", { app }, timeoutMs);
}

function isControlUnavailable(e) {
  return !!(e && (e.code === "CONTROL_UNAVAILABLE" || e.code === "CONTROL_BAD_RESPONSE"));
}

module.exports = {
  CONTROL_URL,
  controlRequest,
  controlHealth,
  controlSelect,
  controlNew,
  controlMode,
  controlRename,
  controlDelete,
  controlA11yRestart,
  controlType,
  controlDesktop,
  controlActivate,
  controlLaunch,
  isControlUnavailable,
};