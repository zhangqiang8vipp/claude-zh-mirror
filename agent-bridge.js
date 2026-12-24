/**
 * Serial execution queue, :99 reply capture waiter, and OpenAI-compatible bridge
 * for local Windows Agents (CLI, HTTP, and MCP).
 */
const { execFile, spawn } = require("child_process");
const { smartPartialToEnglish } = require("./partial-translate");
const { controlNew, isControlUnavailable } = require("./x99-control-client");

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(payload);
}

async function readX99ClipboardDirect() {
  try {
    const r = await fetch("http://127.0.0.1:18766/clipboard", { signal: AbortSignal.timeout(2000) });
    if (r.ok) {
      const d = await r.json();
      return d.text || "";
    }
  } catch {}
  return "";
}

async function triggerNewChatOnX99() {
  try {
    const d = await controlNew();
    if (d && d.ok) {
      await new Promise((r) => setTimeout(r, 300));
      return;
    }
  } catch {}
  return new Promise((resolve) => {
    execFile(
      "wsl.exe",
      ["-d", "claude", "--", "/usr/local/bin/x99-session.py", "new"],
      { windowsHide: true, timeout: 8000 },
      (err) => {
        if (err) {
          // fallback for environments where x99-session.py has not been deployed yet
          const cmd = `export DISPLAY=:99; WID=$(xdotool search --class "com.anthropic.Claude" 2>/dev/null | head -n 1); [ -n "$WID" ] && xdotool windowactivate "$WID" 2>/dev/null || true; sleep 0.1; xdotool key --clearmodifiers ctrl+n`;
          execFile("wsl.exe", ["-d", "claude", "--", "bash", "-c", cmd], { windowsHide: true, timeout: 6000 }, () => {
            setTimeout(resolve, 450);
          });
          return;
        }
        setTimeout(resolve, 450);
      }
    );
  });
}

function flattenTableBlock(b) {
  const escapeCell = (value) =>
    String(value == null ? "" : value)
      .replace(/\|/g, "\\|")
      .replace(/\r?\n/g, "<br>")
      .trim();
  const cellText = (cell) => escapeCell(cell ? (cell.zhBody || cell.body) : "");
  const header = (b.header || []).map(cellText);
  const rows = (b.rows || []).map((r) => (r || []).map(cellText));
  const cols = Math.max(header.length, ...rows.map((r) => r.length), 0);
  if (!cols) return "";
  const pad = (r) => Array.from({ length: cols }, (_, i) => r[i] || "");
  const aligns = b.align || [];
  const separator = Array.from({ length: cols }, (_, i) => {
    const a = aligns[i];
    return a === "center" ? ":---:" : a === "right" ? "---:" : a === "left" ? ":---" : "---";
  });
  return [pad(header), separator, ...rows.map(pad)]
    .map((r) => `| ${r.join(" | ")} |`)
    .join("\n");
}

function flattenTranslatedBlocks(blocks) {
  return (blocks || [])
    .map((b) => {
      if (b.type === "code") return "```" + (b.lang || "") + "\n" + b.text + "\n```";
      if (b.type === "list") {
        return (b.items || [])
          .map((it, idx) => `${b.ordered ? `${idx + 1}.` : "-"} ${it.zhLead ? `**${it.zhLead}** ` : ""}${it.zhBody || it.body}`)
          .join("\n");
      }
      if (b.type === "table") return flattenTableBlock(b);
      if (b.type === "heading") return `${"#".repeat(b.level || 2)} ${b.zhBody || b.body}`;
      if (b.type === "quote") return `> ${b.zhBody || b.body}`;
      return `${b.zhLead ? `**${b.zhLead}** ` : ""}${b.zhBody || b.body}`;
    })
    .filter((text) => text !== "")
    .join("\n\n")
    .trim();
}

function collectPastedNorms(enText) {
  const norms = new Set();
  const normFull = (enText || "").replace(/\r\n/g, "\n").trim();
  if (normFull) norms.add(normFull);
  const parts = (enText || "").replace(/\r\n/g, "\n").split(/(```[\s\S]*?```)/g);
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const isCode = part.startsWith("```") && part.endsWith("```");
    const isLong = part.length > 320 || part.split("\n").length >= 7;
    if (isCode || isLong) norms.add(trimmed);
  }
  return norms;
}

function createAgentBridge(deps) {
  let queueTail = Promise.resolve();
  let activeWaiter = null;

  function enqueueExclusive(taskFn) {
    const enqueuedAt = Date.now();
    const run = queueTail.catch(() => {}).then(() => taskFn(Date.now() - enqueuedAt));
    queueTail = run.catch(() => {});
    return run;
  }

  /**
   * Called by :99 XFixes SSE listener when a new :99 clipboard update arrives.
   * Returns true if an Agent call consumed this reply so default auto-translate skips it.
   */
  function consumeX99ReplyIfWaiting(clipText) {
    if (!activeWaiter) return false;
    const norm = (clipText || "").replace(/\r\n/g, "\n").trim();
    if (!norm || activeWaiter.ignoredNorms.has(norm)) return false;
    const w = activeWaiter;
    activeWaiter = null;
    clearTimeout(w.timer);
    w.resolve({ replyEn: clipText, via: "sse" });
    return true;
  }

  async function runAgentAsk(params = {}) {
    const rawPrompt = String(params.prompt || params.text || "").trim();
    if (!rawPrompt) throw new Error("Prompt cannot be empty");

    const newChat = !!params.newChat;
    const sessionQuery = params.session !== undefined && params.session !== null ? String(params.session).trim() : "";
    if (newChat && sessionQuery) throw new Error("Cannot combine newChat with a target session");
    const returnZh = !!params.returnZh;
    const preferFreeMt = params.preferFreeMt !== undefined ? !!params.preferFreeMt : true;
    const speed = ["slow", "natural", "fast"].includes(params.speed) ? params.speed : "fast";
    const timeoutMs = Math.max(15000, Math.min(300000, Number(params.timeoutMs || 180000)));
    const syncUi = params.syncUi !== false;

    return await enqueueExclusive(async (queueWaitMs) => {
      const startedAt = Date.now();
      let copyProc = null;
      deps.setBusy(true);
      try {
        deps.stopActiveAutoCopy?.();
        deps.setStatus("translating", "🤖 Windows Agent 调用：正在做规则级局部翻译防泄漏处理...");

        let { enText, stats } = await smartPartialToEnglish(
          rawPrompt,
          {
            loadConfig: deps.loadConfig,
            translateText: deps.translateText,
            callLLMRaw: deps.callLLMRaw,
            runMachineTranslationChain: deps.runMachineTranslationChain,
            setStatus: deps.setStatus,
          },
          { preferFreeMt }
        );
        if (typeof deps.geoGuard === "function") enText = await deps.geoGuard(rawPrompt, enText);

        if (sessionQuery) {
          if (typeof deps.selectSessionByQuery !== "function") throw new Error("session switching (selectSessionByQuery) is not available");
          deps.setStatus("typing", `🤖 正在切换到目标会话「${sessionQuery}」...`);
          const sel = await deps.selectSessionByQuery(sessionQuery);
          if (!sel || !sel.ok) throw new Error(sel?.error || `无法切换到会话「${sessionQuery}」`);
        }

        if (newChat) {
          await triggerNewChatOnX99();
        }

        const beforeClip = await readX99ClipboardDirect();
        const ignoredNorms = collectPastedNorms(enText);
        const beforeNorm = beforeClip.replace(/\r\n/g, "\n").trim();
        if (beforeNorm) ignoredNorms.add(beforeNorm);

        if (syncUi) {
          deps.pushUiMessage({
            id: "u_" + Date.now(),
            role: "user",
            zhText: rawPrompt,
            enText,
            ts: Date.now(),
          });
        }

        deps.setStatus("typing", `🤖 Agent 排队发送中（节省 ${Math.round(stats.savedRatio * 100)}% API）...`);
        await deps.typeIntoBgX99(enText, speed, true);
        try { if (typeof deps.onSent === "function") deps.onSent({ enText, rawPrompt }); } catch {}

        const afterTypeClip = await readX99ClipboardDirect();
        const afterTypeNorm = afterTypeClip.replace(/\r\n/g, "\n").trim();
        if (afterTypeNorm) ignoredNorms.add(afterTypeNorm);

        deps.setStatus("generating", "🤖 已送入 :99，等待 Claude 回复完毕并回传给 Agent...");

        const copyWaitSec = Math.max(95, Math.min(285, Math.floor((timeoutMs - 10000) / 1000)));
        const replyEn = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            if (activeWaiter && activeWaiter.resolve === onResolve) activeWaiter = null;
            try { copyProc?.kill(); } catch {}
            reject(new Error(`Timed out after ${timeoutMs}ms waiting for Claude Desktop reply`));
          }, timeoutMs);

          function onResolve(resObj) {
            try { copyProc?.kill(); } catch {}
            resolve(resObj.replyEn);
          }

          activeWaiter = { ignoredNorms, timer, resolve: onResolve, reject };

          let lastCopyStatus = "";
          let lastCopyErr = "";
          copyProc = spawn("wsl.exe", ["-d", "claude", "--", "/usr/local/bin/x99-auto-copy.py", "wait", String(copyWaitSec)], {
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          });
          copyProc.stdout.on("data", (d) => {
            const msg = d.toString().trim();
            if (msg) lastCopyStatus = msg;
            if (msg.includes("STATUS:WAITING_FOR_COPY_ICON")) {
              deps.setStatus("generating", "🤖 Agent 等待 Claude 输出完毕...");
            }
          });
          copyProc.stderr.on("data", (d) => {
            const msg = d.toString().trim();
            if (msg) lastCopyErr = msg;
          });
          copyProc.on("exit", (code) => {
            setTimeout(async () => {
              if (!activeWaiter || activeWaiter.resolve !== onResolve) return;
              const cur = await readX99ClipboardDirect();
              const curNorm = cur.replace(/\r\n/g, "\n").trim();
              if (curNorm && !ignoredNorms.has(curNorm)) {
                activeWaiter = null;
                clearTimeout(timer);
                resolve(cur);
              } else {
                activeWaiter = null;
                clearTimeout(timer);
                const detail = lastCopyErr || lastCopyStatus || `exit=${code}`;
                reject(new Error(`Failed to capture new reply on :99 (${detail})`));
              }
            }, 220);
          });
        });

        let replyZh = "";
        const blocks = deps.parseMarkdownToBlocks(replyEn);
        if (returnZh) {
          deps.setStatus("translating", "🤖 正在按规则跳过代码/日志并翻译中文结果...");
          await deps.translateBlocks(blocks);
          replyZh = flattenTranslatedBlocks(blocks);
        }

        if (syncUi) {
          deps.pushUiMessage({
            id: "a_" + Date.now(),
            role: "assistant",
            blocks,
            rawEn: replyEn,
            ts: Date.now(),
          });
        }

        deps.setStatus("connected", `🤖 Agent 调用完成（${Date.now() - startedAt}ms · API 调用 ${stats.apiCalls} 次）`);
        return {
          ok: true,
          reply: returnZh ? replyZh : replyEn,
          replyEn,
          replyZh: returnZh ? replyZh : undefined,
          promptEn: enText,
          stats,
          queueWaitMs,
          elapsedMs: Date.now() - startedAt,
        };
      } finally {
        if (activeWaiter) {
          clearTimeout(activeWaiter.timer);
          activeWaiter = null;
        }
        try { copyProc?.kill(); } catch {}
        deps.setBusy(false);
        deps.flushPendingClipboard?.();
      }
    });
  }

  async function handleAgentRoutes(req, res, url) {
    if (req.method === "POST" && url.pathname === "/api/agent/translate-preview") {
      try {
        const body = await readJsonBody(req);
        const rawPrompt = String(body.prompt || body.text || "");
        const preferFreeMt = body.preferFreeMt !== undefined ? !!body.preferFreeMt : true;
        let { enText, stats } = await smartPartialToEnglish(
          rawPrompt,
          {
            loadConfig: deps.loadConfig,
            translateText: deps.translateText,
            callLLMRaw: deps.callLLMRaw,
            runMachineTranslationChain: deps.runMachineTranslationChain,
          },
          { preferFreeMt }
        );
        if (typeof deps.geoGuard === "function") enText = await deps.geoGuard(rawPrompt, enText);
        sendJson(res, 200, { ok: true, promptEn: enText, stats });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: e.message });
      }
      return true;
    }

    if (req.method === "POST" && url.pathname === "/api/agent/new-chat") {
      await enqueueExclusive(async () => {
        await triggerNewChatOnX99();
        deps.setStatus("connected", "🤖 Agent 已重置开启新对话");
      });
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (req.method === "POST" && url.pathname === "/api/agent/ask") {
      try {
        const body = await readJsonBody(req);
        const out = await runAgentAsk(body);
        sendJson(res, 200, out);
      } catch (e) {
        deps.setStatus("error", `Agent 调用失败: ${e.message}`);
        sendJson(res, 500, { ok: false, error: e.message });
      }
      return true;
    }

    if (req.method === "GET" && url.pathname === "/v1/models") {
      sendJson(res, 200, {
        object: "list",
        data: [
          { id: "claude-desktop-us", object: "model", owned_by: "claude-zh" },
          { id: "claude-desktop-us-new", object: "model", owned_by: "claude-zh" },
        ],
      });
      return true;
    }

    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      try {
        const body = await readJsonBody(req);
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        const sysMsg = msgs
          .filter((m) => m.role === "system")
          .map((m) => (typeof m.content === "string" ? m.content : ""))
          .filter(Boolean)
          .join("\n");
        const lastUser = [...msgs].reverse().find((m) => m.role === "user");
        const userText =
          typeof lastUser?.content === "string"
            ? lastUser.content
            : Array.isArray(lastUser?.content)
              ? lastUser.content.map((c) => c.text || "").join("\n")
              : "";
        if (!userText.trim()) {
          sendJson(res, 400, { error: { message: "No user message found in messages[]" } });
          return true;
        }
        const prompt = sysMsg ? `${sysMsg}\n\n${userText}` : userText;
        const newChat = body.new_chat === true || body.model === "claude-desktop-us-new";
        const targetSession = body.session ?? body.conversation ?? body.chat ?? undefined;
        const result = await runAgentAsk({
          prompt,
          newChat,
          session: targetSession === undefined || targetSession === null ? undefined : String(targetSession),
          returnZh: !!body.return_zh,
          preferFreeMt: true,
        });

        const id = "chatcmpl-" + Date.now();
        const created = Math.floor(Date.now() / 1000);
        const model = body.model || "claude-desktop-us";

        if (body.stream) {
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          const chunk = {
            id,
            object: "chat.completion.chunk",
            created,
            model,
            choices: [{ index: 0, delta: { role: "assistant", content: result.reply }, finish_reason: "stop" }],
          };
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
        } else {
          sendJson(res, 200, {
            id,
            object: "chat.completion",
            created,
            model,
            choices: [{ index: 0, message: { role: "assistant", content: result.reply }, finish_reason: "stop" }],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            claude_zh_stats: result.stats,
          });
        }
      } catch (e) {
        sendJson(res, 500, { error: { message: e.message } });
      }
      return true;
    }

    return false;
  }

  return {
    enqueueExclusive,
    consumeX99ReplyIfWaiting,
    runAgentAsk,
    handleAgentRoutes,
  };
}

module.exports = { createAgentBridge, flattenTranslatedBlocks };
