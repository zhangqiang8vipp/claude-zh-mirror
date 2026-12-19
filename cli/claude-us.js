#!/usr/bin/env node
/**
 * Windows CLI client (`claude-us`) for Claude ZH.
 * Sends prompts cleanly to the isolated US WSL2 Claude Desktop (:99) with serial queuing,
 * rule-based partial translation (0 API on pure English, local patch-stitching on mixed text),
 * and zero back-translation cost by default.
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const BASE_URL = process.env.CLAUDE_US_URL || "http://127.0.0.1:18765";
const SERVER_JS = path.resolve(__dirname, "..", "server.js");

function printHelp() {
  console.log(`claude-us — Windows Agent / CLI wrapper for Claude ZH (:99 pure-US environment)

Usage / 用法:
  claude-us [options] "<prompt>"
  git diff | claude-us "<prompt>"

Options / 参数:
  -f, --file <path>   Attach a local file as a fenced code block (repeatable) / 附带本地文件代码块（可多次）
  -n, --new           Start a fresh Claude conversation (Ctrl+N) / 新开对话窗口后再提问
      --zh            Translate reply back into Simplified Chinese (default: raw English) / 译回中文（默认英文）
      --json          Print full JSON response (including promptEn & API savings stats) / 输出完整 JSON 与省流统计
      --dry-run       Preview partial translation + API savings stats only (does not send) / 仅本地预览局部翻译与省流比例
      --reset         Start a new conversation on :99 and exit / 仅在 :99 新建对话并退出
  -l, --list-sessions List Claude conversations + online status, then exit / 列出 Claude 会话与在线状态
      --status        Show Claude online / desktop / service / quota status, then exit / 查看在线与相关状态
  -s, --session <name|uuid|#N>
                      Switch the real Claude Desktop window to this conversation before asking
                      (conversation title substring, uuid prefix, or 1-based list index) / 发送前先切到指定会话
      --select <name|uuid|#N>
                      Switch the real Claude Desktop window to that conversation and exit / 仅切换会话后退出
      --llm           Prefer LLM rewrite for Chinese prose (default: free MT / partial stitch) / 强制走大模型池润色
      --timeout <sec> Timeout in seconds (default: 180) / 等待回复超时秒数（默认 180s）
  -v, --verbose       Print timing & API savings telemetry to stderr / 输出耗时与 API 节省统计
  -h, --help, -?, /?, help
                      Show this help / 显示帮助

OpenAI Compatible Bridge / OpenAI 兼容接口:
  Base URL: http://127.0.0.1:18765/v1  (models: claude-desktop-us, claude-desktop-us-new)

MCP Server (stdio) / MCP 协议入口:
  node ${path.resolve(__dirname, "mcp-server.js")}

Examples / 示例:
  claude-us "Explain MVCC in PostgreSQL concisely"
  claude-us -n -f src/app.js "Find any race condition here"
  git diff | claude-us "Review this diff for bugs"
  claude-us --dry-run --json "Check why 这个锁 deadlocks"`);
}

function parseArgs(argv) {
  const opts = {
    files: [],
    newChat: false,
    returnZh: false,
    json: false,
    dryRun: false,
    reset: false,
    preferFreeMt: true,
    timeoutMs: 180000,
    verbose: false,
    help: false,
    session: "",
    selectSession: "",
    listSessions: false,
    statusOnly: false,
    promptParts: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help" || a === "-?" || a === "/?" || (argv.length === 1 && a.toLowerCase() === "help")) opts.help = true;
    else if (a === "-n" || a === "--new") opts.newChat = true;
    else if (a === "--zh") opts.returnZh = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--reset") opts.reset = true;
    else if (a === "-l" || a === "--list-sessions") opts.listSessions = true;
    else if (a === "--status") opts.statusOnly = true;
    else if ((a === "-s" || a === "--session") && i + 1 < argv.length) opts.session = argv[++i];
    else if (a === "--select" && i + 1 < argv.length) opts.selectSession = argv[++i];
    else if (a === "--llm") opts.preferFreeMt = false;
    else if (a === "--free-mt") opts.preferFreeMt = true;
    else if (a === "-v" || a === "--verbose") opts.verbose = true;
    else if ((a === "-f" || a === "--file") && i + 1 < argv.length) opts.files.push(argv[++i]);
    else if (a === "--timeout" && i + 1 < argv.length) opts.timeoutMs = Math.max(15, Number(argv[++i]) || 180) * 1000;
    else if (a.startsWith("-")) {
      console.error(`Unknown option: ${a}`);
      process.exit(2);
    } else {
      opts.promptParts.push(a);
    }
  }
  return opts;
}

function readPipedStdin(hasCliPrompt) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let settled = false;
    const chunks = [];
    let gotAnyData = false;

    // If caller passed a prompt and left stdin as an idle unclosed pipe, do not hang.
    const idleTimer = hasCliPrompt
      ? setTimeout(() => {
          if (!settled && !gotAnyData) {
            settled = true;
            process.stdin.pause();
            resolve("");
          }
        }, 90)
      : null;

    process.stdin.on("data", (c) => {
      gotAnyData = true;
      if (idleTimer) clearTimeout(idleTimer);
      chunks.push(c);
    });
    process.stdin.on("end", () => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    process.stdin.on("error", () => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      resolve("");
    });
    process.stdin.resume();
  });
}

async function ensureServerRunning() {
  try {
    const r = await fetch(`${BASE_URL}/api/vnc-ready`, { signal: AbortSignal.timeout(1500) });
    if (r.ok) return;
  } catch {}

  if (!fs.existsSync(SERVER_JS)) {
    throw new Error(`Mirror service not reachable at ${BASE_URL} and ${SERVER_JS} not found`);
  }

  const child = spawn(process.execPath, [SERVER_JS], {
    cwd: path.dirname(SERVER_JS),
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  });
  child.unref();

  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 400));
    try {
      const r = await fetch(`${BASE_URL}/api/vnc-ready`, { signal: AbortSignal.timeout(1200) });
      if (r.ok) return;
    } catch {}
  }
  throw new Error("Timed out waiting for Claude ZH server to start");
}

function buildCombinedPrompt(opts, pipedText) {
  const sections = [];
  const head = opts.promptParts.join(" ").trim();
  if (head) sections.push(head);

  if (pipedText && pipedText.trim()) {
    if (head) {
      sections.push("```text\n" + pipedText.replace(/\r\n/g, "\n").trimEnd() + "\n```");
    } else {
      sections.push(pipedText.trim());
    }
  }

  for (const fp of opts.files) {
    const abs = path.resolve(fp);
    const content = fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n").trimEnd();
    const ext = (path.extname(abs).slice(1) || "text").toLowerCase();
    sections.push(`File \`${path.basename(abs)}\`:\n\`\`\`${ext}\n${content}\n\`\`\``);
  }

  return sections.join("\n\n").trim();
}

(async () => {
  const rawArgs = process.argv.slice(2);
  const opts = parseArgs(rawArgs);
  if (opts.help || (process.stdin.isTTY && rawArgs.length === 0)) {
    printHelp();
    process.exit(0);
  }

  await ensureServerRunning();

  if (opts.newChat && opts.session) {
    console.error("Error: -n/--new and -s/--session cannot be combined");
    process.exit(2);
  }

  async function fetchSessions(force = true) {
    const r = await fetch(`${BASE_URL}/api/sessions${force ? "?refresh=1" : ""}`, { signal: AbortSignal.timeout(30000) });
    const d = await r.json();
    if (!r.ok || !d.ok) throw new Error(d.error || `sessions HTTP ${r.status}`);
    return d;
  }

  function formatStatus(d) {
    const lines = [];
    lines.push(`Claude API: ${d.online ? "online" : "offline"}${d.error ? ` (${d.error})` : ""}`);
    if (d.account?.email) lines.push(`Account: ${d.account.email}`);
    const desk = d.desktop || {};
    lines.push(`Desktop :99: ${desk.running ? "running" : "not running"}${desk.x99_ok ? "" : " · X display down"}`);
    lines.push(`Active chat: ${d.activeTitle || "(new chat / unknown)"}`);
    const svc = d.services || {};
    lines.push(`Services: vnc=${svc.vnc || "?"} sse=${svc.sse || "?"} mihomo=${svc.mihomo || "?"}`);
    const q = d.quota || {};
    if (q.limited === true && q.ends_at) {
      const t = new Date(q.ends_at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" });
      lines.push(`Free quota: limited until ${t} ET`);
    } else if (q.limited === false && q.ends_at) {
      lines.push("Free quota: available (limit reset)");
    } else {
      lines.push("Free quota: no limit popup cached");
    }
    if (Array.isArray(d.conversations)) lines.push(`Conversations: ${d.conversations.length}`);
    return lines.join("\n");
  }

  if (opts.statusOnly) {
    const d = await fetchSessions(true);
    console.log(opts.json ? JSON.stringify(d, null, 2) : formatStatus(d));
    process.exit(0);
  }

  if (opts.listSessions) {
    const d = await fetchSessions(true);
    if (opts.json) {
      console.log(JSON.stringify(d, null, 2));
      process.exit(0);
    }
    console.log(formatStatus(d));
    console.log("");
    (d.conversations || []).forEach((c, i) => {
      const mark = c.uuid === d.activeUuid ? "*" : " ";
      const when = c.updated_at ? new Date(c.updated_at).toLocaleString() : "";
      console.log(`${mark} ${String(i + 1).padStart(2, "0")}  ${c.uuid.slice(0, 8)}  ${c.name}  (${when})`);
    });
    process.exit(0);
  }

  if (opts.selectSession) {
    const r = await fetch(`${BASE_URL}/api/sessions/select`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: opts.selectSession, withMessages: false, source: "cli" }),
      signal: AbortSignal.timeout(30000),
    });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      console.error("Error:", d.error || `HTTP ${r.status}`);
      process.exit(1);
    }
    console.log(opts.json ? JSON.stringify(d, null, 2) : `Switched to: ${d.title} (${d.uuid}) via ${d.method}`);
    process.exit(0);
  }

  if (opts.reset) {
    const r = await fetch(`${BASE_URL}/api/agent/new-chat`, { method: "POST", signal: AbortSignal.timeout(10000) });
    const d = await r.json();
    console.log(opts.json ? JSON.stringify(d) : "New conversation started on :99");
    process.exit(r.ok ? 0 : 1);
  }

  const piped = await readPipedStdin(opts.promptParts.length > 0 || opts.files.length > 0);
  const prompt = buildCombinedPrompt(opts, piped);
  if (!prompt) {
    printHelp();
    process.exit(2);
  }

  if (opts.dryRun) {
    const r = await fetch(`${BASE_URL}/api/agent/translate-preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, preferFreeMt: opts.preferFreeMt }),
      signal: AbortSignal.timeout(25000),
    });
    const data = await r.json();
    if (!r.ok || !data.ok) {
      console.error("Error:", data.error || `HTTP ${r.status}`);
      process.exit(1);
    }
    if (opts.verbose && data.stats) {
      const s = data.stats;
      console.error(`[claude-us:dry-run] mode=${s.mode} saved=${Math.round(s.savedRatio * 100)}% (${s.savedChars}/${s.totalChars} chars) apiCalls=${s.apiCalls} (llm=${s.llmCalls}, mt=${s.mtCalls})`);
    }
    console.log(opts.json ? JSON.stringify(data, null, 2) : data.promptEn);
    process.exit(0);
  }

  const r = await fetch(`${BASE_URL}/api/agent/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      newChat: opts.newChat,
      session: opts.session || undefined,
      returnZh: opts.returnZh,
      preferFreeMt: opts.preferFreeMt,
      timeoutMs: opts.timeoutMs,
    }),
    signal: AbortSignal.timeout(opts.timeoutMs + 15000),
  });
  const data = await r.json();
  if (!r.ok || !data.ok) {
    console.error("Error:", data.error || `HTTP ${r.status}`);
    process.exit(1);
  }

  if (opts.verbose && data.stats) {
    const s = data.stats;
    console.error(`[claude-us] mode=${s.mode} saved=${Math.round(s.savedRatio * 100)}% apiCalls=${s.apiCalls} (llm=${s.llmCalls}, mt=${s.mtCalls}) queue=${data.queueWaitMs}ms elapsed=${data.elapsedMs}ms`);
  }

  console.log(opts.json ? JSON.stringify(data, null, 2) : data.reply);
})().catch((e) => {
  console.error("Error:", e.message);
  process.exit(1);
});
