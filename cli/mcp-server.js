#!/usr/bin/env node
/**
 * Minimal zero-dependency MCP (Model Context Protocol) stdio server for Claude ZH.
 * Supports both newline-delimited JSON-RPC 2.0 and LSP-style Content-Length framing.
 */
const fs = require("fs");
const path = require("path");

const BASE_URL = process.env.CLAUDE_US_URL || "http://127.0.0.1:18765";

let detectedContentLengthFraming = false;
let recvBuf = Buffer.alloc(0);

function writeMessage(obj) {
  const json = JSON.stringify(obj);
  if (detectedContentLengthFraming) {
    const byteLen = Buffer.byteLength(json, "utf8");
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(json + "\n");
  }
}

const TOOLS = [
  {
    name: "ask_us_claude",
    description:
      "Send a prompt to the isolated pure-US Claude Desktop (:99) with rule-based partial English translation and serial queue protection. Pure English prompts cost 0 translation API calls.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Prompt text in English, Chinese, or mixed with code." },
        files: {
          type: "array",
          items: { type: "string" },
          description: "Optional local Windows file paths to attach as fenced code blocks.",
        },
        session: {
          type: "string",
          description: "Optional conversation to switch to before asking (title substring, uuid prefix, #N, or list index). Cannot be combined with new_chat.",
        },
        new_chat: { type: "boolean", description: "Start a fresh Claude chat first (default false). Alias: newChat." },
        return_zh: { type: "boolean", description: "Return Chinese translation instead of raw English (default false). Alias: returnZh." },
        prefer_free_mt: { type: "boolean", description: "Prefer free machine translation over LLM rewrite for Chinese prose (default true). Alias: preferFreeMt." },
        timeout_ms: {
          type: "integer",
          minimum: 15000,
          maximum: 300000,
          description: "Wait timeout in milliseconds (15000-300000, default 180000). Alias: timeoutMs.",
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "new_us_claude_chat",
    description: "Start a new conversation window (Ctrl+N) on the isolated US Claude Desktop.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "preview_us_english_prompt",
    description: "Dry-run the rule-based partial translation & fullwidth cleanup without sending to Claude.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Prompt text to inspect." },
        prefer_free_mt: { type: "boolean", description: "Prefer free machine translation over LLM rewrite (default true). Alias: preferFreeMt." },
      },
      required: ["prompt"],
    },
  },
];

function pickDefined(args, keys) {
  for (const key of keys) {
    if (args[key] !== undefined && args[key] !== null) return args[key];
  }
  return undefined;
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  const reply = (result) => {
    if (id !== undefined && id !== null) writeMessage({ jsonrpc: "2.0", id, result });
  };
  const replyErr = (code, message) => {
    if (id !== undefined && id !== null) writeMessage({ jsonrpc: "2.0", id, error: { code, message } });
  };

  if (method === "initialize") {
    return reply({
      protocolVersion: params?.protocolVersion || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "claude-zh-us-desktop", version: "1.9.16" },
    });
  }
  if (method === "notifications/initialized") return;
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: TOOLS });

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    try {
      if (name === "new_us_claude_chat") {
        const r = await fetch(`${BASE_URL}/api/agent/new-chat`, { method: "POST", signal: AbortSignal.timeout(10000) });
        const d = await r.json();
        return reply({ content: [{ type: "text", text: d.ok ? "Started new US Claude conversation." : "Failed" }], isError: !d.ok });
      }
      if (name === "preview_us_english_prompt") {
        const preferFreeMtRaw = pickDefined(args, ["prefer_free_mt", "preferFreeMt"]);
        const preferFreeMt = preferFreeMtRaw === undefined ? true : !!preferFreeMtRaw;
        const r = await fetch(`${BASE_URL}/api/agent/translate-preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: String(args.prompt || ""), preferFreeMt }),
          signal: AbortSignal.timeout(25000),
        });
        const d = await r.json();
        return reply({ content: [{ type: "text", text: JSON.stringify(d, null, 2) }], isError: !d.ok });
      }
      if (name === "ask_us_claude") {
        const parts = [String(args.prompt || "").trim()];
        if (Array.isArray(args.files)) {
          for (const fp of args.files) {
            const abs = path.resolve(String(fp));
            const txt = fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n").trimEnd();
            const ext = (path.extname(abs).slice(1) || "text").toLowerCase();
            parts.push(`File \`${path.basename(abs)}\`:\n\`\`\`${ext}\n${txt}\n\`\`\``);
          }
        }
        const fullPrompt = parts.filter(Boolean).join("\n\n");
        const newChat = !!pickDefined(args, ["new_chat", "newChat"]);
        const sessionRaw = pickDefined(args, ["session"]);
        const session = sessionRaw === undefined ? "" : String(sessionRaw).trim();
        if (newChat && session) throw new Error("Cannot combine new_chat with session");
        const returnZh = !!pickDefined(args, ["return_zh", "returnZh"]);
        const preferFreeMtRaw = pickDefined(args, ["prefer_free_mt", "preferFreeMt"]);
        const preferFreeMt = preferFreeMtRaw === undefined ? true : !!preferFreeMtRaw;
        const timeoutRaw = pickDefined(args, ["timeout_ms", "timeoutMs"]);
        const timeoutMs = Math.max(15000, Math.min(300000, Number(timeoutRaw) || 180000));
        const body = {
          prompt: fullPrompt,
          newChat,
          returnZh,
          preferFreeMt,
          timeoutMs,
        };
        if (session) body.session = session;
        const r = await fetch(`${BASE_URL}/api/agent/ask`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs + 15000),
        });
        const d = await r.json();
        return reply({
          content: [{ type: "text", text: d.ok ? d.reply : `Error: ${d.error || "failed"}` }],
          isError: !d.ok,
        });
      }
      return replyErr(-32601, `Unknown tool: ${name}`);
    } catch (e) {
      return reply({ content: [{ type: "text", text: `Error: ${e.message}` }], isError: true });
    }
  }

  if (id !== undefined && id !== null) {
    replyErr(-32601, `Method not found: ${method}`);
  }
}

function drainBuffer() {
  while (recvBuf.length > 0) {
    const strHead = recvBuf.slice(0, Math.min(recvBuf.length, 64)).toString("utf8");
    if (/^Content-Length:/i.test(strHead)) {
      detectedContentLengthFraming = true;
      const sepIdx = recvBuf.indexOf("\r\n\r\n");
      if (sepIdx === -1) return;
      const header = recvBuf.slice(0, sepIdx).toString("utf8");
      const m = header.match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        recvBuf = recvBuf.slice(sepIdx + 4);
        continue;
      }
      const len = Number(m[1]);
      if (recvBuf.length < sepIdx + 4 + len) return;
      const body = recvBuf.slice(sepIdx + 4, sepIdx + 4 + len).toString("utf8");
      recvBuf = recvBuf.slice(sepIdx + 4 + len);
      try {
        handleRequest(JSON.parse(body));
      } catch {}
    } else {
      const nlIdx = recvBuf.indexOf("\n");
      if (nlIdx === -1) return;
      const line = recvBuf.slice(0, nlIdx).toString("utf8").trim();
      recvBuf = recvBuf.slice(nlIdx + 1);
      if (!line) continue;
      try {
        handleRequest(JSON.parse(line));
      } catch {}
    }
  }
}

process.stdin.on("data", (chunk) => {
  recvBuf = Buffer.concat([recvBuf, chunk]);
  drainBuffer();
});
process.stdin.resume();
