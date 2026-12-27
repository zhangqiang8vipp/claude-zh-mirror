# Claude ZH 桌面通道 Agent 对接手册（`claude-us` / OpenAI Bridge / MCP）

> **定位说明（v2.0.3）**：本手册描述的是 **桌面 Claude 通道 / 旧版兼容层** 的接口，由旧版桌面桥 `server.js` 提供（`http://127.0.0.1:18765`）。Claude ZH v2.0 的默认工作台是 **CLI 通道**（`http://127.0.0.1:18780`，官方 SDK → WSL Claude Code CLI）；旧版桥只在你开启桌面通道、访问桌面兼容动作，或用 `app\ClaudeZH.exe --legacy` 时按需拉起。
>
> 本手册面向需要在 **Windows 宿主机** 调用纯美区独立虚拟屏 `:99` 中运行的官方 **Claude Desktop** 的开发者、终端脚本与各类本地 AI Agent（Claude Code、Codex CLI、Cursor、Antigravity 等）。通过桌面桥，调用方无需自己操控鼠标或污染 Windows 剪贴板，只需一次同步阻塞调用，即可把问题送入 `:99` 的 Claude Desktop，并在回复结束后自动把完整 Markdown 原样拿回。

---

## 一、回复是如何自动“拿回”的？（全链路原理）

所有调用统一经过 [agent-bridge.js](./agent-bridge.js) 中的串行调度器（`enqueueExclusive`）与状态机执行，完整闭环如下：

```text
Windows 调用方（CLI / HTTP / MCP）
   │
   ▼  1. 读取 :99 剪贴板基线（GET http://127.0.0.1:18766/clipboard）
      全程只读 WSL :99 X11 内存，绝对不碰 Windows 宿主机剪贴板
   │
   ▼  2. 规则级局部提取与原位拼接（partial-translate.js -> smartPartialToEnglish）
      - 纯英文：0 次翻译 API 调用，原文直通
      - 仅含全角中文标点（如 ，。？（））：0 次 API 调用，本地清洗后直通
      - 中英/代码混排：保留代码块、行内代码、URL、路径、英文句段，仅将中文短语与含中文整句送往翻译并在原位拼接
   │
   ▼  3. （可选）新开对话 + 拟人送入 :99 输入框
      - 若传了 -n / newChat: true / claude-desktop-us-new，先对 :99 调用常驻服务 /new（Ctrl+N）
      - 优先调用 WSL 拟人控制服务 x99-control.py（Fitts + Sigma-Lognormal 鼠标轨迹、对数正态击键与自纠）送入英文并回车；daemon 不可用时自动回退旧脚本
   │
   ▼  4. 等待流式输出结束并点击官方 Copy 图标
      - 后台启动 WSL 内 x99-auto-copy.py wait
      - 持续监测 :99 画面，待 Claude 生成彻底静止后自动移动鼠标点击该条回复底部的官方 Copy 按钮
   │
   ▼  5. 双通道秒级捕获回复并回传给调用方
      - 主通道：x99-clip-watch.py（XFixes 事件驱动，零轮询）通过 SSE 实时唤醒 consumeX99ReplyIfWaiting
      - 兜底通道：x99-auto-copy.py wait 退出后 220ms 再读一次 GET /clipboard 与第 1 步基线比对
      - 捕获到新文本后按参数决定原样返回英文 Markdown（默认）或按块译回中文（--zh），写入调用方 stdout / HTTP JSON 响应
```

### 核心保障机制

- **防并发撞车**：多个脚本或 Agent 并发请求时，`enqueueExclusive` 自动按先后顺序排队执行，并在返回字段中给出 `queueWaitMs`。
- **防宿主机剪贴板串扰**：整个提问、复制、回传都在 `:99` 虚拟屏 X11 内存剪贴板中完成，不影响 Windows 前台 Ctrl+C / Ctrl+V。
- **默认零回译省流**：AI Agent 通常可直接理解英文输出，因此默认原样返回 Claude 的英文 Markdown，避免额外回译损耗与格式失真。

---

## 二、多轮对话控制规则

| 场景 | CLI 参数 | OpenAI 模型名 | `/api/agent/ask` 参数 | 行为说明 |
| --- | --- | --- | --- | --- |
| **开启新话题** | `-n` 或 `--new` | `claude-desktop-us-new` | `"newChat": true` | 发送前先在 `:99` 按 `Ctrl+N` 新建会话，隔离历史上下文 |
| **同窗口连续追问** | **不传 `-n`**（默认） | `claude-desktop-us` | `"newChat": false`（默认） | 直接复用 `:99` 当前已打开的 Claude 会话继续追问，天然保留完整上下文且不占额外历史 Token |
| **切换到指定历史会话再提问** | `-s, --session <标题子串\|uuid前缀\|#序号\|数字>` | `"session": "..."` | `"session": "..."` | 发送前在本机 `:99` 真实 Claude 窗口模拟鼠标点击侧栏（不在前 5 条则 `Ctrl+K` 搜索）切到目标会话；不能与 `-n` / `newChat:true` 同用 |
| **仅切换真实窗口会话** | `--select <同上>` | — | `POST /api/sessions/select` | 只切 `:99` 当前会话并退出（会自动核对窗口标题，失败明确报错） |
| **查看会话列表 / 在线状态** | `-l, --list-sessions` / `--status` | — | `GET /api/sessions` | 列出会话与 `*` 当前会话；状态含 Claude API、桌面 `:99`、VNC/SSE/代理服务、免费额度与账号 |
| **仅重置会话不提问** | `--reset` | — | `POST /api/agent/new-chat` | 在 `:99` 触发一次 `Ctrl+N` 并立即返回，便于批处理脚本开局清场 |

---

## 三、完整可运行示例

### 1. PowerShell 终端多轮对话并“拿回”结果到变量

```powershell
# 第 1 轮：加 -n 开启新对话，等待 Claude 答完后直接把英文 Markdown 拿回存入 $r1
$r1 = claude-us -n "Design a minimal token-bucket rate limiter in Go. Output code only."
Write-Host "=== 第 1 轮拿回结果 ==="
Write-Host $r1

# 第 2 轮：不加 -n，在同一个会话中接着追问（中英混排时只局部翻译中文句子，Go 代码与术语保留）
$r2 = claude-us "如果 QPS 到 10w，上面的 Mutex 会成瓶颈吗？Give a lock-free alternative if needed."
Write-Host "=== 第 2 轮追问结果 ==="
Write-Host $r2

# 第 3 轮：用 -f 附带本地代码文件（可传多个 -f），并加 --zh 把结论译回简体中文
$r3 = claude-us -f D:\dev\project\limiter.go --zh "检查这个文件是否有并发竞态或时钟回拨问题"
Write-Host "=== 第 3 轮中文审查结果 ==="
Write-Host $r3
```

### 2. 管道传入 Git Diff / 日志 + 省流预览 + 结构化 JSON

```powershell
# 管道传给 claude-us 自动封装为 fenced code block，并开启 -v 输出耗时与省流统计（到 stderr）
git diff HEAD~1 | claude-us -v "Review this diff for regressions and edge cases"

# 仅在本地测试“规则级局部翻译 + 原位拼接”的效果与省流比例（不发送到 :99）
claude-us --dry-run --json "Explain MVCC（PostgreSQL）in 2 sentences，重点讲快照隔离！"

# 实际发送并拿回完整结构化 JSON（stdout 输出合法 JSON）
$res = claude-us --json "Explain why this lock deadlocks" | ConvertFrom-Json
$res.promptEn          # 实际送入美区 Claude 的最终英文提示词
$res.reply             # 拿回的 Claude 完整回复
$res.stats.mode        # "passthrough-0-api" | "punct-clean-0-api" | "partial-stitch"
$res.stats.savedRatio  # 节省字符比例（0 ~ 1）
$res.stats.apiCalls    # 消耗翻译 API 次数（纯英文或仅清洗全角标点时为 0）
$res.queueWaitMs       # 串行排队耗时（毫秒）
$res.elapsedMs         # 本次端到端总耗时（毫秒）
```

> **常用 CLI 选项速查**（随时可通过 `claude-us --help`、`claude-us help`、`claude-us -?`、`claude-us /?` 查看）：
> - `-f, --file <path>`：附带本地文件（可多次指定）
> - `-n, --new`：先新开对话再提问
> - `-s, --session <...>`：提问前先切到指定 Claude 会话（标题子串 / uuid 前缀 / `#序号` / 数字序号，与 `-n` 互斥）
> - `--select <...>`：仅切换 `:99` 真实 Claude 会话后退出
> - `-l, --list-sessions`：列出会话与在线状态后退出（`*` 表示当前窗口）
> - `--status`：查看 Claude API / 桌面 / 服务 / 免费额度 / 当前会话状态后退出
> - `--zh`：将回复翻译回简体中文（默认直接输出原始英文）
> - `--json`：输出完整 JSON 响应与统计
> - `--dry-run`：仅预览局部翻译结果与省流统计，不发送
> - `--reset`：仅在 `:99` 新开对话并退出
> - `--llm`：对中文描述优先使用大模型池润色（默认优先省流拼接/免费机翻）
> - `--timeout <sec>`：超时秒数（默认 `180`，合法范围对应服务端 `15~300` 秒）
> - `-v, --verbose`：在 `stderr` 打印耗时与省流遥测，不污染 `stdout`

---

### 3. 给其他 AI Agent 的调用提示词

可以直接把下面一段贴进其他项目仓库的 `AGENTS.md` 或 Agent 全局提示词：

```markdown
当需要借助美区独立环境中的 Claude Desktop 进行代码审计、疑难排查或架构二次复核时，直接调用 Windows CLI `claude-us`：
- 提问纯英文或仅含极少中文术语时直接传递，工具内部会自动 0-API 直通或规则局部翻译；
- 新话题使用 `claude-us -n -f <file> "<question>"`，同话题追问省略 `-n`；
- 命令同步执行并直接在 stdout 返回 Claude 的完整回复文本（加 `--json` 可拿回结构化结果）。
```

> 该链路依赖桌面通道 / 旧版桥 `18765`。如果只使用 v2 CLI 通道，直接使用 `http://127.0.0.1:18780` 的 v2 API 或界面即可，不必调用 `claude-us`。

---

### 4. OpenAI 兼容 HTTP 接口（`http://127.0.0.1:18765/v1`）

旧版桥启动后，任何支持自定义 OpenAI Base URL 的客户端、脚本或 Agent 框架都可以接入：

- **Base URL**：`http://127.0.0.1:18765/v1`
- **模型列表（`GET /v1/models`）**：
  - `claude-desktop-us`：在当前 `:99` 会话继续对话
  - `claude-desktop-us-new`：先执行 `Ctrl+N` 新建会话再提问
- **额外扩展参数**：请求体可附带 `"new_chat": true`、`"session": "<标题/uuid/#序号>"`（与 `new_chat` 互斥）、`"return_zh": true`、`"stream": true/false`；非流式响应还额外带有 `claude_zh_stats` 字段。

#### Python（`openai` 官方 SDK）完整示例

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:18765/v1",
    api_key="local-claude-zh",  # 本机调用无需真实 OpenAI Key
)

# 1) 非流式新开对话并拿回完整回复
resp = client.chat.completions.create(
    model="claude-desktop-us-new",
    messages=[
        {"role": "system", "content": "Be concise and factual."},
        {"role": "user", "content": "List 3 subtle pitfalls in Node.js EventEmitter error handling."},
    ],
)
print("非流式拿回：\n", resp.choices[0].message.content)

# 2) 流式（SSE）在当前会话继续追问
stream = client.chat.completions.create(
    model="claude-desktop-us",
    stream=True,
    messages=[
        {"role": "user", "content": "Give a minimal safe pattern for handling uncaught 'error' events."},
    ],
)
for chunk in stream:
    delta = chunk.choices[0].delta.content
    if delta:
        print(delta, end="", flush=True)
print()
```

#### Node.js 原生 `fetch` 示例

```javascript
const r = await fetch("http://127.0.0.1:18765/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    model: "claude-desktop-us-new",
    messages: [{ role: "user", content: "Explain HTTP 204 vs 205 in two sentences." }],
  }),
});
const data = await r.json();
console.log(data.choices[0].message.content);
```

---

### 5. 原生 HTTP REST 接口详情（`127.0.0.1:18765`）

| 端点 | 方法 | 请求体参数 | 返回 JSON 主要字段 |
| --- | --- | --- | --- |
| `/api/agent/ask` | `POST` | `prompt`（必填）、`newChat`（bool）、`session`（可选：标题子串 / uuid / `#序号`，发送前先切换 `:99` 真实会话，与 `newChat` 互斥）、`returnZh`（bool）、`preferFreeMt`（bool，默认 `true`）、`speed`（`"slow"` \| `"natural"` \| `"fast"`，默认 `"fast"`）、`timeoutMs`（`15000`~`300000`，默认 `180000`）、`syncUi`（bool，默认 `true`） | `ok`, `reply`, `replyEn`, `replyZh`（仅 `returnZh=true` 时返回）, `promptEn`, `stats`, `queueWaitMs`, `elapsedMs` |
| `/api/agent/new-chat` | `POST` | 无需请求体 | `{ "ok": true }` |
| `/api/agent/translate-preview` | `POST` | `prompt`、`preferFreeMt`（默认 `true`） | `{ "ok": true, "promptEn": "...", "stats": { ... } }` |
| `/api/sessions` | `GET` | `?refresh=1` 强制刷新（默认缓存 2.5s）；`?local=1` 会刷新真实侧栏快照并同步删除/新增 | `online`, `account`, `desktop`, `services`, `quota`, `activeUuid`, `activeTitle`, `conversations[]`（`name` 原文、`nameZh` 中文标题） |
| `/api/sessions/:uuid/messages` | `GET` | `?refresh=1` 强制刷新（默认缓存 4s） | `messages[]`（assistant 附 `blocks`、`rawEn`） |
| `/api/sessions/select` | `POST` | `uuid` 或 `query`（标题/uuid/`#序号`），`withMessages`（bool，默认 `true`），`fast`/`deferWindowSwitch`（bool，命中缓存时立即内存返回历史并后台切真实 `:99` 窗口） | `ok`, `uuid`, `title`, `method`（`cache`/`click`/`search`）, `pendingWindowSwitch`, `messages[]` |
| `/api/reply-mode` | `POST` | `mode`：`off`（关闭，仅 SSE 自动同步，默认）/ `auto-copy` / `vision` / `rapid+llm` / `rapid`（互斥单选） | `{ "ok": true, "replyMode": "..." }` |
| `/api/watch-mode` | `POST` | `mode`：`wsl-only` / `all` / `off`（互斥单选） | `{ "ok": true, "autoWatch": true/false, "wslOnly": true/false }` |
| `/api/translate-blocks` | `POST` | `text`（Markdown 原文） | `{ "ok": true, "blocks": [...] }`（含 `zhLead/zhBody`） |

> `:99` 全局操作锁：涉及真实 `:99` 交互的接口同一时间只允许一个执行；并发请求最多等待 3 秒，超时返回 HTTP `423` 和 `{"ok":false,"code":"X99_BUSY","error":"..."}`。

> 会话列表/历史由 WSL 内 `x99-a11y.py` 通过 AT-SPI 读取真实 `:99` 窗口（v2 默认关闭 AT-SPI 自动直读，需在界面按需开启），不额外请求 claude.ai API；`x99-a11y.py watch` 通过 AT-SPI 事件触发新回复检测（生成中输出 `partial` 事件，稳定约 1.2 秒后输出最终 `changed`，7 秒轮询兜底）。`conversations[].uuid` 为标题生成的本地 `a11y-…` 稳定 ID，`select`/`session` 可直接传该 ID、标题、`#序号` 或数字；`account` 通常为 `null`。会话历史与中文翻译会持久化到 SQLite（`session-cache.db`，WAL 模式，位于工作台根目录），命中缓存时 `fast:true` 毫秒级返回；SSE 同步到的新英文助手回复会先流式推送（`delta:true, op:"stream"`, `index`, `message`），最终稿通过 `op:"append"/"replace"` 增量推送并自动翻译，翻译完成通过 `delta:true, op:"update"` 原地替换中文；打开会话时也会自动补译尚未翻译的助手回复，最新回复优先。会话标题同样自动翻译并持久化到 `session_title_translations` 表，翻译完成通过 SSE `session_titles_updated` 推送 `{uuid, name, nameZh}`；CLI/脚本请继续用原文 `name` 或 `uuid` 选择会话。中文→英文改写与标题翻译带国家/地区保真守卫：原文未明确写国家时，`promptEn`/标题译文不会擅自出现任何国家名（如“国内”只译 `domestic`，不会变成 `China/中国`）；违规结果会被拒绝并换路重试，实在无法保真时宁可保留原文。

> **v2 兼容动作入口**：桌面通道/兼容动作在 v2 主服务 `http://127.0.0.1:18780` 上以 `/api/desktop/action/<name>`（GET/POST）暴露（例如 `env-check`、`device-reset`、`open-wsl-chrome`、`x99-activate` 等），由 v2 按需代理到旧版桥；仅 `env-check` / `open-wsl-chrome` / `close-wsl-chrome` 走核心代理，不唤醒 WSL 桌面自动化单元。下文的 `18765` 直连接口适用于 `--legacy` 或桌面通道已经拉起旧版桥的情况。

---

### 6. 标准 MCP Server 配置（[cli/mcp-server.js](./cli/mcp-server.js)）

支持在 Claude Desktop、Cursor、Antigravity 等支持 stdio MCP 协议的宿主中挂载以下配置：

```json
{
  "mcpServers": {
    "claude-us-desktop": {
      "command": "node",
      "args": ["<工作台根目录>\\cli\\mcp-server.js"]
    }
  }
}
```

> 工作台内部按自身所在目录定位资源，整个目录可任意搬迁；`<工作台根目录>` 换成实际目录即可，当前为 `D:\ai\mirror-ui`。搬迁步骤、`D:\dev\tools\bin\claude-us.cmd` 包装器同步与桌面壳重建命令见 [README.md](./README.md)「四、5 工作台整体搬迁与桌面壳重建」。

暴露的 3 个标准 MCP 工具：

1. `ask_us_claude`：向美区 `:99` Claude Desktop 提问并等待拿回结果。参数：`prompt`（必填）、`files`（可选本地文件路径数组）、`session`（可以前先切到标题子串 / uuid 前缀 / `#序号` 对应的真实会话，与 `new_chat` 互斥）、`new_chat`（兼容 `newChat`）、`return_zh`（兼容 `returnZh`）、`prefer_free_mt`（默认 `true`，兼容 `preferFreeMt`）、`timeout_ms`（15000–300000，默认 180000，兼容 `timeoutMs`）。
2. `new_us_claude_chat`：在 `:99` 开启一条全新的 Claude 对话。
3. `preview_us_english_prompt`：仅预览规则级局部翻译拼接结果与省流比例（不发送到 `:99`）；支持 `prompt` 与 `prefer_free_mt`（兼容 `preferFreeMt`）。

> CLI（`--zh`）、MCP（`return_zh`）与 OpenAI 兼容接口（`return_zh: true`）已统一保留 Markdown 表格输出（含中文表头/单元格与管道符转义）。

---

## 四、常见问题排查

1. **首次调用时桌面桥 / 桌面客户端没打开怎么办？**
   - `claude-us` CLI 会先检测 `http://127.0.0.1:18765/api/vnc-ready`；若旧版桥尚未运行，会自动后台拉起 `server.js` 并等待就绪。
   - 在 Claude ZH v2 中，开启「桌面 Claude」通道时 v2 会自动按需拉起旧版桥和 WSL 桌面三件套；纯 CLI 通道不需要调用本手册的桌面桥接口。
2. **提问长代码审计时等待时间超过 3 分钟触发超时？**
   - 通过 `--timeout 300`（最长支持 `300` 秒）延长等待；或先用 `--dry-run` 确认输入长度和拼接结果后再送入。
3. **如何判断是排队等太久还是 Claude 生成慢？**
   - 调用 CLI 时加 `-v`（或 `--json`）查看 `queue=<N>ms elapsed=<M>ms`：`queueWaitMs` 是前面并发请求占用串行锁的等待时间，`elapsedMs - queueWaitMs` 是本次请求在 `:99` 实际输入、生成、复制并拿回的耗时。
4. **如何检查 WSL / `:99` / XFixes / 翻译渠道 / CDP 桥健康度？**
   - v2 入口：`GET http://127.0.0.1:18780/api/desktop/action/env-check`（核心体检固定 `8 / 8`；`optional` 另列按需服务：桌面自动化三件套、WSL Chrome 9333 调试桥、WSL Chrome 浏览器指纹与 WebRTC，未开启时 `state: "off"`，不算异常）。
   - 旧版直连：`GET http://127.0.0.1:18765/api/env-check`（仅 `--legacy` 或桌面桥已运行时）。
   - 需要 9333 时在 v2「环境 → 按需服务 → 美区浏览器」点击「9333 / 测纯净度」，或调用 `POST http://127.0.0.1:18780/api/desktop/action/open-wsl-chrome`；普通模式与调试模式共用 `/home/claude/.config/chrome-cdp` 资料目录，结束后可用「关闭」释放资源。
5. **Windows 本机工具 / MCP 如何连接 WSL 美区 Chrome 的 CDP？**
   - 在 v2「环境 → 按需服务 → 美区浏览器」点击「9333」或「测纯净度」，`server.js` 会自动拉起 WSL 美区 Chrome（`--remote-debugging-port=9333`）并在需要时补齐 9333 的同端口转发：NAT 模式用 WSL 内 `socat <WSL_IP>:9333 → 127.0.0.1:9333` 加 Windows `127.0.0.1:9333 → <WSL_IP>:9333` portproxy；若 Windows 本机 Chrome 占用 9333，WSL Chrome 会自动避让到 19333，入口仍是 `http://127.0.0.1:9333`。随后本机访问 `http://127.0.0.1:9333/json/version` 或 `ws://127.0.0.1:9333/...` 即可。
   - 现成的 `chrome-devtools-mcp`（server 名 `chrome-wsl-9333`）配置、AI 点名方式、速度与排障详见：[**MCP-Chrome-WSL接入.md**](./MCP-Chrome-WSL接入.md)。