import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { flattenTranslatedBlocks } = require("../agent-bridge.js");
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");

function testTableFlattening() {
  const blocks = [
    { type: "p", zhBody: "结论如下：", body: "Conclusion:" },
    {
      type: "table",
      align: ["left", "center", "right", null],
      header: [
        { body: "Model", zhBody: "模型" },
        { body: "Top level", zhBody: "最高档位" },
        { body: "Score at top", zhBody: "最高档得分" },
        { body: "Score at High", zhBody: "高思考档得分" },
      ],
      rows: [
        [
          { body: "Gemini 4 Neon", zhBody: "Gemini 4 Neon" },
          { body: "xhigh", zhBody: "超高" },
          { body: "59", zhBody: "" },
          { body: "57", zhBody: "" },
        ],
        [
          { body: "Gemini Helium", zhBody: "Gemini Helium" },
          { body: "High", zhBody: "高" },
          { body: "55", zhBody: "" },
          { body: "50 | extra", zhBody: "50 | 额外\n第二行" },
        ],
      ],
    },
    { type: "p", zhBody: "结束。", body: "Done." },
  ];
  const out = flattenTranslatedBlocks(blocks);
  assert.ok(out.includes("| 模型 | 最高档位 | 最高档得分 | 高思考档得分 |"));
  assert.ok(out.includes("| :--- | :---: | ---: | --- |"));
  assert.ok(out.includes("| Gemini 4 Neon | 超高 | 59 | 57 |"));
  assert.ok(out.includes("| Gemini Helium | 高 | 55 | 50 \\| 额外<br>第二行 |"));
  assert.ok(out.startsWith("结论如下："));
  assert.ok(out.endsWith("结束。"));
  assert.ok(!out.includes("undefined"));
}

function testMcpServer() {
  const requests = [];
  const mock = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = body ? JSON.parse(body) : {};
      requests.push({ path: req.url, method: req.method, body: parsed });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      if (req.url === "/api/agent/ask") {
        res.end(JSON.stringify({ ok: true, reply: "OK:" + parsed.prompt }));
      } else if (req.url === "/api/agent/translate-preview") {
        res.end(JSON.stringify({ ok: true, promptEn: "EN:" + parsed.prompt, preferFreeMt: parsed.preferFreeMt }));
      } else {
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });

  return new Promise((resolve, reject) => {
    mock.listen(0, "127.0.0.1", async () => {
      const port = mock.address().port;
      const child = spawn(process.execPath, [path.join(root, "cli", "mcp-server.js")], {
        cwd: root,
        env: { ...process.env, CLAUDE_US_URL: `http://127.0.0.1:${port}` },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let buf = "";
      const pending = new Map();
      let nextId = 1;
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          const p = pending.get(msg.id);
          if (p) {
            pending.delete(msg.id);
            p.resolve(msg);
          }
        }
      });
      child.on("exit", (code) => {
        if (code !== 0 && pending.size) reject(new Error(`mcp-server exited ${code}`));
      });
      const call = (method, params = {}) =>
        new Promise((res, rej) => {
          const id = nextId++;
          pending.set(id, { resolve: res, reject: rej });
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
        });

      try {
        const init = await call("initialize", { protocolVersion: "2024-11-05" });
        assert.equal(init.result.serverInfo.name, "claude-zh-us-desktop");

        const list = await call("tools/list");
        const askTool = list.result.tools.find((t) => t.name === "ask_us_claude");
        assert.ok(askTool, "ask_us_claude should be exposed");
        for (const key of ["prompt", "files", "session", "new_chat", "return_zh", "prefer_free_mt", "timeout_ms"]) {
          assert.ok(askTool.inputSchema.properties[key], `ask_us_claude schema should include ${key}`);
        }

        const snakeCall = await call("tools/call", {
          name: "ask_us_claude",
          arguments: {
            prompt: "hello snake",
            session: "#2",
            return_zh: true,
            prefer_free_mt: false,
            timeout_ms: 123456,
          },
        });
        assert.equal(snakeCall.result.isError, false);
        assert.equal(snakeCall.result.content[0].text, "OK:hello snake");
        const req1 = requests.filter((r) => r.path === "/api/agent/ask").at(-1).body;
        assert.deepEqual(
          { prompt: req1.prompt, newChat: req1.newChat, session: req1.session, returnZh: req1.returnZh, preferFreeMt: req1.preferFreeMt, timeoutMs: req1.timeoutMs },
          { prompt: "hello snake", newChat: false, session: "#2", returnZh: true, preferFreeMt: false, timeoutMs: 123456 }
        );

        const camelCall = await call("tools/call", {
          name: "ask_us_claude",
          arguments: {
            prompt: "hello camel",
            newChat: true,
            returnZh: true,
            preferFreeMt: false,
            timeoutMs: 999999,
          },
        });
        assert.equal(camelCall.result.isError, false);
        const req2 = requests.filter((r) => r.path === "/api/agent/ask").at(-1).body;
        assert.equal(req2.newChat, true);
        assert.equal(req2.returnZh, true);
        assert.equal(req2.preferFreeMt, false);
        assert.equal(req2.timeoutMs, 300000);
        assert.equal("session" in req2, false);

        const conflict = await call("tools/call", {
          name: "ask_us_claude",
          arguments: { prompt: "conflict", new_chat: true, session: "#1" },
        });
        assert.equal(conflict.result.isError, true);
        assert.match(conflict.result.content[0].text, /Cannot combine new_chat with session/);

        const preview = await call("tools/call", {
          name: "preview_us_english_prompt",
          arguments: { prompt: "预览", preferFreeMt: false },
        });
        assert.equal(preview.result.isError, false);
        const previewReq = requests.filter((r) => r.path === "/api/agent/translate-preview").at(-1).body;
        assert.equal(previewReq.preferFreeMt, false);

        child.stdin.end();
        child.kill();
        mock.close(() => resolve());
      } catch (e) {
        child.kill();
        mock.close(() => reject(e));
      }
    });
  });
}

testTableFlattening();
await testMcpServer();
console.log("ALL AGENT CLI / MCP TESTS PASSED");