# Chrome DevTools MCP（WSL 美区 Chrome 9333）接入说明

本文档说明如何用 `chrome-devtools-mcp` 操作 **WSL 美区 Chrome（9333 端口，走 WSL 唯一美国固定出口）**，与 Windows 本机 9223 那套互相独立。

> 适用版本：Claude ZH `v2.1.0`。v2 主服务默认入口 `http://127.0.0.1:18780`；旧版桌面桥 `18765` 只在桌面通道或旧版动作按需拉起。9333 属于**按需服务**，默认关闭，不计入核心体检；需要时在 v2「环境 → 按需服务 → 美区浏览器」点击 **9333** 或 **测纯净度**。

## 1. 它是什么

直接复用和 9223 相同的 `chrome-devtools-mcp@latest`，只把浏览器连接地址改成 Windows 本机映射端口 `9333`：

```text
npx -y chrome-devtools-mcp@latest --browser-url=http://127.0.0.1:9333
```

链路：

```text
MCP 客户端 (Codex / Antigravity / Claude Code / 豆包)
  → http://127.0.0.1:9333  (Windows 本机，统一入口)
  → NAT 模式：netsh portproxy 127.0.0.1:9333 → <WSL_IP>:9333，WSL socat <WSL_IP>:9333 → 127.0.0.1:9333
  → WSL 美区 Chrome 调试端口 9333（被 Windows Chrome 占用时自动避让到 19333）
  → WSL 美区 Chrome (Linux, America/New_York, 走 WSL 固定美国出口)
```

不需要自己从头写 MCP server；`chrome-devtools-mcp` 已提供数十个标准浏览器工具，例如：

`list_pages`、`navigate_page`、`new_page`、`evaluate_script`、`take_screenshot`、`click`、`fill`、`fill_form`、`press_key`、`list_network_requests`、`list_console_messages`、`performance_start_trace` 等。

## 2. 使用前提（先拉起 9333 统一入口）

WSL 里的 Chrome 调试端口统一为 `9333`，MCP 本身不会自动启动 Chrome：

1. 启动 ClaudeZH（v2 主服务默认监听 `http://127.0.0.1:18780`，健康检查 `GET /api/health`）；
2. 在 v2 界面 **「环境 → 按需服务 → 美区浏览器」** 点击 **「9333」**（或点击「测纯净度」同时打开检测页）；也可调用 v2 兼容动作：

```powershell
Invoke-RestMethod -Method Post -ContentType 'application/json' `
  -Body '{"mode":"cdp","openChecks":false}' `
  http://127.0.0.1:18780/api/desktop/action/open-wsl-chrome
```

该接口不唤醒 WSL 桌面自动化单元，会幂等完成：
- WSL 侧：Chrome 监听 `127.0.0.1:9333`；NAT 模式由 `socat TCP-LISTEN:9333,bind=<WSL_IP>,reuseaddr,fork TCP:127.0.0.1:9333` 同端口转发；
- Windows 侧：NAT 模式补 `netsh interface portproxy 127.0.0.1:9333 → <当前 WSL IP>:9333`；
- 拉起 WSL 美区 Chrome（`--remote-debugging-port=9333`，若 9333 被 Windows 本机 Chrome 占用则自动改用 `19333`；`--user-data-dir=/home/claude/.config/chrome-cdp`）。

> 旧版直接入口（仅 `--legacy` 或桌面通道已拉起旧版桥时）：`POST http://127.0.0.1:18765/api/open-wsl-chrome`。

3. 验证映射：

```powershell
curl.exe -s http://127.0.0.1:9333/json/version
```

返回里应看到 `"Browser": "Chrome/..."` 和 `"User-Agent": "... X11; Linux x86_64 ..."`，说明连到的是 WSL Chrome。

## 3. 各客户端接入配置

### Codex（本机已配置）

文件：`%USERPROFILE%\.codex\config.toml`（当前机器：`%USERPROFILE%\.codex\config.toml`）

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

不同客户端看到的工具名前缀可能不同，以客户端实际加载到的工具名为准。推荐直接点名，避免和 9223 / 内置浏览器混淆：

> 用 `chrome-wsl-9333`（9333 端口 / WSL 美区浏览器）操作，别用 9223。
> 用 `chrome-wsl-9333` 打开某个美区网站并看下页面。
> 用 WSL Chrome 9333 那个 MCP 截个图。

注意：9333 是**调试用 Chrome profile**，不要用它登录 `claude.ai`；敏感账号也不要与 Windows 9223 混用。

## 5. 与 9223 的区别

| 项目 | 9223 | 9333 |
| --- | --- | --- |
| 运行环境 | Windows 本机 Chrome（Windows UA） | WSL Ubuntu 内 Chrome（Linux UA） |
| 出口 IP | Windows 出口 | WSL 固定美国 IPS 出口 |
| 时区/语言 | Windows 本地 | America/New_York / en-US |
| 典型用途 | 星屿、Cloudflare、Windows 常用账号 | Gmail、美区网页、测纯净度（验证码等仍用宿主机） |
| MCP 服务名 | 客户端内置 Chrome DevTools MCP（9223） | `chrome-wsl-9333`（9333） |

## 6. 速度参考

- Windows → `127.0.0.1:9333` 本地 HTTP 请求（如 `/json/version`）：通常几十毫秒；
- 单次 CDP 操作（`evaluate_script` / `list_pages` 等）：通常 **< 1 秒**；
- MCP 首次启动：由 `npx` 拉起 `chrome-devtools-mcp`，约几秒（之后复用进程）；
- 页面加载速度取决于目标网站与 WSL 美区代理链路。

## 7. 常见问题

1. **MCP 报 `Could not connect to Chrome` / `other side closed`**
   - 先检查：`curl.exe -s http://127.0.0.1:9333/json/version`
   - 空响应 / exit 52：通常是 WSL Chrome 已退出，或转发 / 映射未就绪。打开 v2「环境 → 按需服务 → 美区浏览器」点一次 **「9333」** 即可同时重建 Chrome、同端口转发与必要时的 portproxy。
   - 若 Windows 本机 Chrome 占用了 9333，WSL Chrome 会自动改用 19333；入口仍是 9333，无需手动改 MCP 配置。
   - 若 `curl.exe` 正常但 MCP 仍报错：重启/重载该 MCP 服务。
2. **Chrome 过一会儿自己退出**
   - 旧版 `server.js` 曾因 `spawn("wsl.exe", ...)` 未保存 ChildProcess 引用导致 Node GC 后管道关闭；目前 `server.js` 已用全局变量 `wslCdpChromeProc` / `wslNormalChromeProc` 持有引用并监听 `exit` 记录日志。
3. **为什么不用 9224**
   - Windows WinNAT/Hyper-V 保留端口范围包含 9224–9323，Windows 侧 bind 会报 `WinError 10013`；9333 在范围外。
4. **WSL 重启后怎么办**
   - WSL 重启后 9333 转发会消失，这是正常的按需状态；v2 不会在重启后自动拉起 9333。在「环境 → 按需服务 → 美区浏览器」重新点一次「9333」，或调用上面的 v2 兼容动作接口。
5. **9333 算环境体检失败吗**
   - 不算。9333 调试桥、浏览器指纹与 WebRTC 检测都是 `optional` 按需服务，未开启时 `state: "off"`，核心体检只统计 8 项固定项。