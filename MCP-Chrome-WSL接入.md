# Chrome DevTools MCP（WSL 美区 Chrome 9333）接入说明

本文档说明如何用 `chrome-devtools-mcp` 操作 **WSL 美区 Chrome（9333 端口 / 66.128.204.25 出口）**，与 Windows 本机 9223 那套互相独立。

## 1. 它是什么

直接复用和 9223 相同的 `chrome-devtools-mcp@latest`，只把浏览器连接地址改成 Windows 本机映射端口 `9333`：

```text
npx -y chrome-devtools-mcp@latest --browser-url=http://127.0.0.1:9333
```

链路：

```text
MCP 客户端 (Codex / Antigravity / Claude Code / 豆包)
  → http://127.0.0.1:9333  (Windows 本机，统一入口)
  → mirrored 模式：WSL 的 127.0.0.1:9333 直接共享到 Windows 回环（无需 portproxy）
    NAT 模式：netsh portproxy 127.0.0.1:9333 → <WSL_IP>:9333，WSL socat <WSL_IP>:9333 → 127.0.0.1:9333
  → WSL 美区 Chrome 调试端口 9333（被 Windows Chrome 占用时自动避让到 19333）
  → WSL 美区 Chrome (Chrome 159, Linux, America/New_York, 出口 66.128.204.25)
```

不需要自己从头写 MCP server；`chrome-devtools-mcp` 已提供 38 个标准浏览器工具，例如：

`list_pages`、`navigate_page`、`new_page`、`evaluate_script`、`take_screenshot`、`click`、`fill`、`fill_form`、`press_key`、`list_network_requests`、`list_console_messages`、`performance_start_trace` 等。

## 2. 使用前提（先拉起 9333 统一入口）

WSL 里的 Chrome 调试端口统一为 `9333`，可能需要先启动，MCP 本身不会自动启动 Chrome：

1. 确认 mirror-ui 服务在运行：`http://127.0.0.1:18765`
2. 在 mirror-ui 体检弹窗点击 **「🔧 开 9333」**；或调用接口：

```powershell
Invoke-RestMethod -Method Post -ContentType 'application/json' `
  -Body '{"mode":"cdp","openChecks":false}' `
  http://127.0.0.1:18765/api/open-wsl-chrome
```

该接口会幂等完成：
- WSL 侧：Chrome 监听 `127.0.0.1:9333`；NAT 模式由 `socat TCP-LISTEN:9333,bind=<WSL_IP>,reuseaddr,fork TCP:127.0.0.1:9333` 同端口转发
- Windows 侧：mirrored 模式直接共享回环，不写 portproxy；NAT 模式才补 `netsh interface portproxy 127.0.0.1:9333 → <当前 WSL IP>:9333`
- 拉起 WSL 美区 Chrome（`--remote-debugging-port=9333`，若 9333 被 Windows 本机 Chrome 占用则自动改用 `19333`；`--user-data-dir=/home/claude/.config/chrome-cdp`）

3. 验证映射：

```powershell
curl.exe -s http://127.0.0.1:9333/json/version
```

返回里应看到 `"Browser": "Chrome/159..."` 和 `"User-Agent": "... X11; Linux x86_64 ..."`，说明连到的是 WSL Chrome。

## 3. 各客户端接入配置

### Codex（本机已配置）

文件：`%USERPROFILE%\.codex\config.toml`（当前机器：`C:\Users\zhang\.codex\config.toml`）

```toml
[mcp_servers.chrome_wsl_9333]
command = 'cmd'
args = ['/c', 'npx', '-y', 'chrome-devtools-mcp@latest', '--browser-url=http://127.0.0.1:9333']
startup_timeout_sec = 60
```

### Antigravity（可选）

如果使用 Antigravity，文件为 `%USERPROFILE%\.gemini\antigravity\mcp_config.json`：

```json
{
  "mcpServers": {
    "chrome-wsl-9333": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "chrome-devtools-mcp@latest", "--browser-url=http://127.0.0.1:9333"]
    }
  }
}
```

### Claude Code（项目级，已配置）

文件：`D:\ai\mirror-ui\.mcp.json`

```json
{
  "mcpServers": {
    "chrome-wsl-9333": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "chrome-devtools-mcp@latest", "--browser-url=http://127.0.0.1:9333"]
    }
  }
}
```

### 豆包 / 其他支持本地 MCP 的客户端

在客户端的 MCP 设置里新增 stdio 类型服务：

- 名称：`chrome-wsl-9333`
- 命令：`cmd`
- 参数：`/c npx -y chrome-devtools-mcp@latest --browser-url=http://127.0.0.1:9333`

配置变更后需重启对应客户端，或重载 MCP 服务。

## 4. 对 AI 怎么说

不同客户端看到的工具名前缀可能不同：

- 豆包当前会话：`mcp__chrome_devtools_wsl__*`（如 `mcp__chrome_devtools_wsl__list_pages`）
- Codex：`mcp__chrome_wsl_9333__*`
- Antigravity：server 名为 `chrome-wsl-9333`

推荐直接点名，避免和 9223 / 内置浏览器混淆：

> 用 `chrome-wsl-9333`（9333 端口 / WSL 美区浏览器）操作，别用 9223。
> 用 `chrome-wsl-9333` 打开 QQ 邮箱并看下收件箱。
> 用 WSL Chrome 9333 那个 MCP 截个图。

## 5. 与 9223 的区别

| 项目 | 9223 | 9333 |
| --- | --- | --- |
| 运行环境 | Windows 本机 Chrome（157，Windows UA） | WSL Ubuntu 内 Chrome（159，Linux UA） |
| 出口 IP | Windows 出口（161.153.118.138） | WSL 美区出口（66.128.204.25） |
| 时区/语言 | Windows 本地 | America/New_York / en-US |
| 典型用途 | 星屿、Cloudflare、Windows 常用账号 | Gmail、QQ 邮箱、测纯净度、美区网页 |
| MCP 服务名 | 客户端内置 Chrome DevTools MCP（9223） | `chrome-wsl-9333`（9333） |

注意：带 `--remote-debugging-port` 的 Chrome 只用于本地调试/自动化，**不要用它登录 `claude.ai`**；敏感账号也不要混用。

## 6. 速度参考

- Windows → `127.0.0.1:9333` 本地 HTTP 请求（如 `/json/version`）：实测约 **25ms**
- 单次 CDP 操作（`evaluate_script` / `list_pages` 等）：通常 **< 1 秒**
- MCP 首次启动：由 `npx` 拉起 `chrome-devtools-mcp`，约几秒（之后复用进程）
- 页面加载速度取决于目标网站与 WSL 美区代理链路；例如 QQ 邮箱首屏约 4–5 秒

## 7. 常见问题

1. **MCP 报 `Could not connect to Chrome` / `other side closed`**
   - 先检查：`curl.exe -s http://127.0.0.1:9333/json/version`
   - 空响应 / exit 52：通常是 WSL Chrome 已退出，或转发 / 映射未就绪。打开 mirror-ui 点一次「🔧 开 9333」即可同时重建 Chrome、同端口转发与必要时的 portproxy。
   - 若 Windows 本机 Chrome 占用了 9333，WSL Chrome 会自动改用 19333；入口仍是 9333，无需手动改 MCP 配置。
   - 若 `curl.exe` 正常但 MCP 仍报错：重启/重载该 MCP 服务。
2. **Chrome 过一会儿自己退出（已修复）**
   - 原因：`server.js` 里 `spawn("wsl.exe", ...)` 没保存 ChildProcess 引用，Node GC 后 stdin 管道关闭，`wsl.exe` 退出把 WSL 里的 Chrome 一起带走了。
   - 修复：`server.js` 已用全局变量 `wslCdpChromeProc` / `wslNormalChromeProc` 持有引用，并监听 `exit` 记录日志。
3. **为什么不用 9224**
   - Windows WinNAT/Hyper-V 保留端口范围包含 9224–9323，Windows 侧 bind 会报 `WinError 10013`；9333 在范围外。
4. **WSL 重启后怎么办**
   - WSL 重启后转发可能消失；打开 mirror-ui 点一次「🔧 开 9333」，或等待 `server.js` 启动时自动建桥重试，会重建同端口转发、必要时更新 NAT 模式下的 portproxy 目标地址。