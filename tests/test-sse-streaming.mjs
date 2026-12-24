#!/usr/bin/env node
/**
 * Simulated SSE streaming chunk regression test (Windows / Node 22+).
 *
 * It opens the running Claude ZH web UI in a temporary headless Chrome, captures
 * the page EventSource, then dispatches synthetic `session_history_updated` SSE
 * events to verify the full streaming lifecycle without touching :99 or Claude:
 *
 *   1) op:"stream" partial chunk #1  -> streaming bubble + "Claude 正在输出…"
 *   2) op:"stream" partial chunk #2  -> same bubble updated in place (no duplicate)
 *   3) op:"replace" final English    -> streaming state cleared
 *   4) op:"update" Chinese translation -> translated in place, links clickable
 *   5) op:"append" bilingual user msg -> Chinese above / English below (.sub-en)
 *
 * Usage (backend must be running, default http://127.0.0.1:18765):
 *   node tests/test-sse-streaming.mjs
 *   set CLAUDE_ZH_BASE=http://127.0.0.1:18765
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const BASE = (process.env.CLAUDE_ZH_BASE || "http://127.0.0.1:18765").replace(/\/+$/, "");
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("Chrome not found; set CHROME_PATH");
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function fetchJson(url, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 0;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error("CDP WebSocket connect failed"));
    });
    this.ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || "CDP error"));
        else resolve(msg.result);
      }
    };
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 10000);
    });
  }

  async evalValue(expression, awaitPromise = true) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Runtime exception";
      throw new Error(desc);
    }
    return res.result?.value;
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function waitFor(fn, timeoutMs = 12000, intervalMs = 200, label = "") {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await sleep(intervalMs);
  }
  throw lastErr || new Error(`waitFor timeout${label ? `: ${label}` : ""}`);
}

async function main() {
  const health = await fetchJson(`${BASE}/api/vnc-ready`);
  assert.equal(health.vncOk, true, "backend vncOk should be true");

  const chromePath = findChrome();
  const debugPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "claudezh-sse-test-"));
  const chrome = spawn(chromePath, [
    "--headless=new",
    `--remote-debugging-port=${debugPort}`,
    "--remote-allow-origins=*",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--window-size=1280,900",
    "about:blank",
  ], { stdio: "ignore", windowsHide: true });

  let cdp = null;
  try {
    const target = await waitFor(async () => {
      const list = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`, 2000);
      return list.find((x) => x.type === "page" && x.webSocketDebuggerUrl) || null;
    }, 10000, 200, "CDP page target");

    cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        const Orig = window.EventSource;
        window.__testEventSources = [];
        function WrappedEventSource(url, config) {
          const es = new Orig(url, config);
          window.__testEventSources.push(es);
          return es;
        }
        WrappedEventSource.prototype = Orig.prototype;
        Object.setPrototypeOf(WrappedEventSource, Orig);
        window.EventSource = WrappedEventSource;
      })();`,
    });
    await cdp.send("Page.navigate", { url: `${BASE}/` });

    try {
      await waitFor(async () => {
        const ready = await cdp.evalValue(`(() => {
          const es = window.__testEventSources && window.__testEventSources.length;
          const active = document.querySelector('.session-item.active[data-uuid]');
          const nodes = document.querySelectorAll('#chatList > .msg-user, #chatList > .msg-assistant');
          return !!(es && active && nodes.length > 0 && !document.querySelector('.msg-assistant.streaming'));
        })()`);
        return ready;
      }, 15000, 250, "page ready (EventSource + active session + messages)");
    } catch (e) {
      const diag = await cdp.evalValue(`(() => ({
        url: location.href,
        title: document.title,
        readyState: document.readyState,
        es: (window.__testEventSources || []).length,
        activeCount: document.querySelectorAll('.session-item.active[data-uuid]').length,
        sessionCount: document.querySelectorAll('.session-item[data-uuid]').length,
        chatList: !!document.getElementById('chatList'),
        msgNodes: document.querySelectorAll('#chatList > .msg-user, #chatList > .msg-assistant').length,
        streaming: document.querySelectorAll('.msg-assistant.streaming').length,
        bodyText: (document.body?.innerText || '').slice(0, 240),
      }))()`);
      console.error("READY_DIAG:", JSON.stringify(diag));
      throw e;
    }

    const result = await cdp.evalValue(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const out = {};
      const es = window.__testEventSources[window.__testEventSources.length - 1];
      const active = document.querySelector('.session-item.active[data-uuid]');
      const uuid = active.dataset.uuid;
      const directMsgs = () => [...document.querySelectorAll('#chatList > .msg-user, #chatList > .msg-assistant')];
      const baseIndex = directMsgs().length;
      const fire = (payload) => es.dispatchEvent(new MessageEvent('session_history_updated', {
        data: JSON.stringify({ ok: true, uuid, delta: true, ...payload }),
      }));

      // 1) streaming chunk #1
      const chunk1 = {
        id: 'sim_stream_1', role: 'assistant', ts: Date.now(), history: true, streaming: true,
        rawEn: 'Streaming chunk one',
        blocks: [{ type: 'p', body: 'Streaming chunk one' }],
      };
      fire({ op: 'stream', index: baseIndex, message_count: baseIndex + 1, message: chunk1 });
      await sleep(80);
      let streaming = [...document.querySelectorAll('#chatList .msg-assistant.streaming')];
      out.chunk1 = {
        count: streaming.length,
        text: streaming.map((n) => n.innerText).join('\\n'),
      };
      if (out.chunk1.count !== 1) return { ok: false, stage: 'stream1', out };
      if (!out.chunk1.text.includes('Streaming chunk one')) return { ok: false, stage: 'stream1-text', out };
      if (!out.chunk1.text.includes('Claude 正在输出')) return { ok: false, stage: 'stream1-status', out };

      // 2) streaming chunk #2 (same bubble updates in place, no duplicate)
      const chunk2 = {
        id: 'sim_stream_1', role: 'assistant', ts: Date.now(), history: true, streaming: true,
        rawEn: 'Streaming chunk one plus two',
        blocks: [{ type: 'p', body: 'Streaming chunk one plus two' }],
      };
      fire({ op: 'stream', index: baseIndex, message_count: baseIndex + 1, message: chunk2 });
      await sleep(80);
      streaming = [...document.querySelectorAll('#chatList .msg-assistant.streaming')];
      out.chunk2 = {
        count: streaming.length,
        totalAssistants: document.querySelectorAll('#chatList .msg-assistant').length,
        text: streaming.map((n) => n.innerText).join('\\n'),
      };
      if (out.chunk2.count !== 1) return { ok: false, stage: 'stream2-count', out };
      if (!out.chunk2.text.includes('plus two')) return { ok: false, stage: 'stream2-text', out };
      if ((out.chunk2.text.match(/Streaming chunk one/g) || []).length !== 1) return { ok: false, stage: 'stream2-duplicate', out };

      // 3) final English replacement (streaming state cleared)
      const finalEn = 'Final English content';
      const codeBody = '---\\nname: release-notes\\n---';
      fire({
        op: 'replace', startIndex: baseIndex, message_count: baseIndex + 1,
        messages: [{
          id: 'sim_final', role: 'assistant', ts: Date.now(), history: true,
          rawEn: finalEn + '\\n\\n' + codeBody,
          blocks: [
            { type: 'p', body: finalEn },
            { type: 'code', lang: 'markdown', text: codeBody },
          ],
        }],
      });
      await sleep(80);
      let assistantNodes = [...document.querySelectorAll('#chatList .msg-assistant')];
      let node = assistantNodes[assistantNodes.length - 1];
      out.final = {
        streamingLeft: document.querySelectorAll('#chatList .msg-assistant.streaming').length,
        text: node?.innerText || '',
        codeText: node?.querySelector('.code-card pre')?.textContent || '',
        codeLang: node?.querySelector('.code-head span')?.textContent || '',
        codeSyntaxSpans: node?.querySelectorAll('.code-card pre code .hljs-section, .code-card pre code .hljs-attr, .code-card pre code .hljs-string').length || 0,
      };
      if (out.final.streamingLeft !== 0) return { ok: false, stage: 'final-streaming-left', out };
      if (!out.final.text.includes(finalEn)) return { ok: false, stage: 'final-text', out };
      if (out.final.text.includes('Streaming chunk one')) return { ok: false, stage: 'final-stale', out };
      if (!out.final.codeText.includes('name: release-notes')) return { ok: false, stage: 'final-code-block', out };
      if (out.final.codeLang !== 'markdown') return { ok: false, stage: 'final-code-lang', out };
      if (out.final.codeSyntaxSpans <= 0) return { ok: false, stage: 'final-code-syntax', out };

      // 4) Chinese translation arrives in place (also tests full-width markdown link fix)
      const zhBody = '最终中文译文 [最终链接]（https://example.com/final）';
      fire({
        op: 'update',
        updates: [{
          index: baseIndex,
          message: {
            id: 'sim_final', role: 'assistant', ts: Date.now(), history: true,
            rawEn: finalEn,
            blocks: [
              { type: 'p', body: finalEn, zhBody },
              { type: 'code', lang: 'markdown', text: codeBody },
            ],
          },
        }],
      });
      await sleep(80);
      assistantNodes = [...document.querySelectorAll('#chatList .msg-assistant')];
      node = assistantNodes[assistantNodes.length - 1];
      const link = node?.querySelector('a[href="https://example.com/final"]');
      out.update = {
        text: node?.innerText || '',
        linkText: link?.textContent || '',
        linkHref: link?.href || '',
        codeText: node?.querySelector('.code-card pre')?.textContent || '',
        streamingLeft: document.querySelectorAll('#chatList .msg-assistant.streaming').length,
      };
      if (out.update.streamingLeft !== 0) return { ok: false, stage: 'update-streaming-left', out };
      if (!out.update.text.includes('最终中文译文')) return { ok: false, stage: 'update-zh', out };
      if (!link) return { ok: false, stage: 'update-link', out };
      if (!out.update.codeText.includes('name: release-notes')) return { ok: false, stage: 'update-code-block', out };

      // 5) bilingual user message append (Chinese on top, English below)
      fire({
        op: 'append', startIndex: baseIndex + 1, message_count: baseIndex + 2,
        messages: [{
          id: 'sim_user', role: 'user', ts: Date.now(),
          zhText: '模拟中文提问', enText: 'Simulated English question',
        }],
      });
      await sleep(80);
      const users = [...document.querySelectorAll('#chatList > .msg-user')];
      const lastUser = users[users.length - 1];
      out.user = {
        text: lastUser?.innerText || '',
        subEn: lastUser?.querySelector('.sub-en')?.innerText || '',
      };
      if (!out.user.text.includes('模拟中文提问')) return { ok: false, stage: 'user-zh', out };
      if (!out.user.subEn.includes('Simulated English question')) return { ok: false, stage: 'user-en', out };
      if (out.user.text.indexOf('模拟中文提问') > out.user.text.indexOf('Simulated English question')) {
        return { ok: false, stage: 'user-order', out };
      }

      // 6) optimistic user bubble: appears immediately, reconciles in place with English, no disappear/duplicate
      const origFetch = window.fetch;
      let releaseSend = null;
      window.fetch = function (url, opts) {
        if (String(url).includes('/api/send')) {
          return new Promise((resolve) => {
            releaseSend = () => resolve(new Response(JSON.stringify({ ok: true, enText: 'Optimistic English question' }), {
              status: 200, headers: { 'Content-Type': 'application/json' },
            }));
          });
        }
        return origFetch.apply(this, arguments);
      };
      try {
        const input = document.getElementById('inputBox');
        const sendBtn = document.getElementById('sendBtn');
        const beforeOptimistic = document.querySelectorAll('#chatList > .msg-user').length;
        input.value = '乐观上屏中文测试';
        sendBtn.click();
        await sleep(50);
        let userNodes = [...document.querySelectorAll('#chatList > .msg-user')];
        let bubble = userNodes[userNodes.length - 1];
        out.optimistic = {
          added: userNodes.length - beforeOptimistic,
          text: bubble?.innerText || '',
          pending: !!bubble?.querySelector('.sub-pending'),
        };
        if (out.optimistic.added !== 1) return { ok: false, stage: 'optimistic-add', out };
        if (!out.optimistic.text.includes('乐观上屏中文测试')) return { ok: false, stage: 'optimistic-zh', out };
        if (!out.optimistic.pending) return { ok: false, stage: 'optimistic-pending', out };
        es.dispatchEvent(new MessageEvent('message', {
          data: JSON.stringify({ id: 'u_optimistic', role: 'user', ts: Date.now(), zhText: '乐观上屏中文测试', enText: 'Optimistic English question' }),
        }));
        await sleep(50);
        userNodes = [...document.querySelectorAll('#chatList > .msg-user')];
        bubble = userNodes[userNodes.length - 1];
        out.optimisticAfter = {
          added: userNodes.length - beforeOptimistic,
          text: bubble?.innerText || '',
          pendingLeft: !!bubble?.querySelector('.sub-pending'),
        };
        if (out.optimisticAfter.added !== 1) return { ok: false, stage: 'optimistic-duplicate', out };
        if (!out.optimisticAfter.text.includes('乐观上屏中文测试')) return { ok: false, stage: 'optimistic-after-zh', out };
        if (!out.optimisticAfter.text.includes('Optimistic English question')) return { ok: false, stage: 'optimistic-after-en', out };
        if (out.optimisticAfter.pendingLeft) return { ok: false, stage: 'optimistic-pending-left', out };
        if (releaseSend) releaseSend();
        await sleep(80);
        userNodes = [...document.querySelectorAll('#chatList > .msg-user')];
        if (userNodes.length - beforeOptimistic !== 1) return { ok: false, stage: 'optimistic-after-response', out };
      } finally {
        window.fetch = origFetch;
      }

      return { ok: true, uuid, baseIndex, out };
    })()`);

    assert.equal(result.ok, true, `simulated SSE streaming test failed at ${result.stage || "?"}: ${JSON.stringify(result.out)}`);
    const o = result.out;
    console.log("PASS sim-stream-1:", `streaming=${o.chunk1.count}`, "status=Claude 正在输出");
    console.log("PASS sim-stream-2:", `streaming=${o.chunk2.count}`, `assistants=${o.chunk2.totalAssistants}`, "no duplicate");
    console.log("PASS sim-final:", `streamingLeft=${o.final.streamingLeft}`, "English + code block rendered");
    console.log("PASS sim-update:", "Chinese rendered in place, code block kept, link=", o.update.linkHref);
    console.log("PASS sim-user:", "Chinese above English:", o.user.text.replace(/\s+/g, " ").trim());
    console.log("PASS sim-optimistic:", "instant pending bubble -> in-place English, added=", o.optimisticAfter.added);
    console.log(`ALL SSE STREAMING UI TESTS PASSED (uuid=${result.uuid}, baseIndex=${result.baseIndex})`);
  } finally {
    try { cdp?.close(); } catch {}
    try { chrome.kill(); } catch {}
    await sleep(300);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((e) => {
  console.error("FAIL simulated SSE streaming test:", e.message);
  process.exit(1);
});