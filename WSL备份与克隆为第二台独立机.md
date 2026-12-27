# WSL 备份与克隆成第二台独立机

> 用途：把 `claude` 这个 WSL 发行版备份/迁移到另一台主机后，改造成一台“全新的第二台”，避免两台共用同一套系统身份、登录态和浏览器指纹。
> 适用版本：Claude ZH `v2.0.1`（2026-12-27 整理）。旧版回退链路由 `app\ClaudeZH.exe --legacy` 提供。
>
> 先记住三条原则：
> 1. **同一个 Claude 账号不要在两台同时登录并发使用**（会互踢或触发验证）；第二台请用另一个账号。
> 2. **可以共用同一个美国固定 IPS**（两台看起来像同一家庭/同一 NAT 的两台设备）；各自独立的美国 IPS 更好。
> 3. 克隆要改的不是 WSL 镜像本身，而是四类“身份”：系统身份、Claude 登录态、Chrome 资料目录、工作台聊天缓存。

---

## 1. 在源主机备份 / 导出

先托盘退出 ClaudeZH，再停止 WSL：

```powershell
# 托盘退出 ClaudeZH（桌面通道会随退出停止桌面桥与 WSL 桌面三件套）
wsl --terminate claude

# 方式 A：导出 tar（推荐，可压缩传输）
New-Item -ItemType Directory -Force D:\backup | Out-Null
wsl --export claude D:\backup\claude-20261227.tar

# 方式 B：直接冷拷贝虚拟磁盘（必须先 terminate，否则 vhdx 不一致）
Copy-Item D:\dev\wsl\claude\ext4.vhdx D:\backup\ext4-20261227.vhdx
```

工作台目录（`mirror-ui`）一起拷到新主机，至少包含 `app\ClaudeZH.exe`、`v2\dist`、`v2-data\`（如需保留会话）以及 `ocr-tool\.venv` 等构建产物；`v2\node_modules` 也可以在新机用 `pnpm --dir v2 install` 重装。

---

## 2. 在新主机还原

1. 新主机安装并升级 WSL：

```powershell
wsl --install --no-distribution
wsl --update
wsl --version
```

2. 写入 `%USERPROFILE%\.wslconfig`（**不在 WSL 镜像里，`wsl --export` 不会带走**）：

```ini
[wsl2]
guiApplications=true
memory=5GB
processors=10
swap=4GB
networkingMode=nat

[experimental]
autoMemoryReclaim=dropcache
```

16GB 宿主机直接用这份基线；32GB 可按需把 `memory` 提到 8–12GB。改完必须 `wsl --shutdown`。不要开 `sparseVhd=true`。

3. 导入镜像：

```powershell
New-Item -ItemType Directory -Force D:\dev\wsl\claude | Out-Null
wsl --import claude D:\dev\wsl\claude D:\backup\claude-20261227.tar --version 2
wsl -l -v
wsl -d claude -- bash -c "hostname; whoami"
```

方式 B 还原：把 `ext4.vhdx` 放回 `D:\dev\wsl\claude\ext4.vhdx` 后执行 `wsl --import-in-place claude D:\dev\wsl\claude\ext4.vhdx`。

4. 新主机上的工作台目录放到随意位置即可（v2 与旧版桥都按自身所在目录定位 `v2/server`、`wsl-scripts` 和 `v2-data`）：

- Windows 侧需要 Node.js 22、pnpm；仅重建桌面壳时需要 .NET 8 SDK 与 WebView2 Runtime；
- 如果工作台目录搬了位置，同步更新 `D:\dev\tools\bin\claude-us.cmd` 与其他 MCP 配置里的绝对路径；
- 如修改了 `desktop-shell/` 源码，重新执行 `dotnet publish desktop-shell\ClaudeZH.csproj -c Release -o app`。

---

## 3. 把克隆改成“全新的第二台”

以下步骤在**第二台**执行。优先用 v2 界面：**「环境 → 重置为独立设备 → 重置身份…」**，它会调用 `POST /api/desktop/action/device-reset`，自动完成换 hostname、换 machine-id、清登录态 / Keyring / Chrome 资料目录 / 聊天缓存、重启 WSL、拉起全新 Chrome 并复检。hostname 默认自动递增（如 `ubuntu-dev2` → `ubuntu-dev3`）。只想手动做或排查时，按下面步骤执行。

### 3.1 停止工作台并清掉克隆来的缓存

```powershell
# 托盘退出 ClaudeZH；确认 18780/18765 均已停止（旧版桥只在桌面通道按需运行）
curl.exe -s http://127.0.0.1:18780/api/health

# 进入工作台目录
Set-Location D:\ai\mirror-ui

# 删除克隆来的桌面桥缓存（不要删除 config.json，里面是翻译 / LLM 配置）
Remove-Item -Force -ErrorAction SilentlyContinue `
  history.json, session-cache.json, session-cache.db, session-cache.db-shm, session-cache.db-wal

# v2 会话状态：如要彻底变成新设备，建议备份后清空 v2-data\state.json
# （只删异常会话时，退出 ClaudeZH 后手工编辑 state.json 的 sessions 数组即可）
```

> `v2-data\state.json` 保存 v2 设置与会话，包含聊天内容；要保留历史就跳过这步。`config.json`、`config.example.json` 不要提交真实密钥。

### 3.2 清身份 + 改 hostname + 改 machine-id（WSL 内，一条命令跑完）

PowerShell 用 base64 传给 WSL，避免 Windows 引号提前展开：

```powershell
$sh = @'
set -e
NEWHOST=ubuntu-dev2

# 1) 停掉桌面侧服务与旧进程，避免边删边写
sudo systemctl stop claude-vnc claude-clip-sse claude-x99-control 2>/dev/null || true
pkill -u claude -f "claude-desktop" 2>/dev/null || true
pkill -u claude -f "^/opt/google/chrome/chrome " 2>/dev/null || true
sleep 1

# 2) 清掉克隆来的账号态 / 浏览器资料 / keyring
rm -rf /home/claude/.config/Claude /home/claude/.config/chrome-cdp /home/claude/.config/google-chrome
rm -rf /home/claude/.cache/chrome-cdp /home/claude/.cache/google-chrome /home/claude/.cache/keyring-* /home/claude/.cache/mesa_shader_cache
rm -rf /home/claude/.local/share/keyrings/*

# 3) 换 hostname
sudo sed -i "s/^hostname=.*/hostname=$NEWHOST/" /etc/wsl.conf
echo "$NEWHOST" | sudo tee /etc/hostname >/dev/null
sudo sed -i "s/ubuntu-dev/${NEWHOST}/g" /etc/hosts
sudo hostnamectl set-hostname "$NEWHOST" 2>/dev/null || true

# 4) 重新生成 machine-id
sudo truncate -s 0 /etc/machine-id
sudo systemd-machine-id-setup >/dev/null

echo "NEW hostname=$(hostname) machine-id=$(cat /etc/machine-id)"
'@
$b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($sh))
wsl -d claude -- bash -c "echo $b64 | base64 -d | bash"
```

要点：

- `~/.config/Claude` 里没有需要保留的配置，整个删除，应用首次启动会自动重建；
- `~/.claude/settings.json` 保留：只是 Claude Code CLI 设置，不含凭据；
- `/var/lib/dbus/machine-id` 是指向 `/etc/machine-id` 的软链接，不用单独改；
- 不要动 `/etc/wsl.conf` 的隔离项：`interop.enabled=false`、`appendWindowsPath=false`、`automount.enabled=false`、`mountFsTab=true`。

### 3.3 重启 WSL，确认新身份与常驻服务

```powershell
wsl --terminate claude
wsl -d claude -- bash -c "sleep 8; echo \"hostname=\$(hostname) machine-id=\$(cat /etc/machine-id)\"; systemctl is-active mihomo us-killswitch nftables; ls -la ~/.local/share/keyrings"
```

预期：

- `hostname=ubuntu-dev2`，`machine-id` 已变化；
- **常驻服务仅 3 个**：`mihomo`、`us-killswitch`、`nftables` 全为 `active`；
- `claude-vnc`、`claude-clip-sse`、`claude-x99-control` 未开启桌面通道时应为 `inactive`，由 v2 按需拉起，这是正常状态；
- `~/.local/share/keyrings/login.keyring` 重启后会按需新建。删完 keyring 后必须重启一次 WSL（或确认 `gnome-keyring-daemon` 已重启），否则旧 daemon 还在内存里使用旧 keyring。

### 3.4 重启工作台、重建 Chrome 资料目录、跑体检

```powershell
Start-Process 'D:\ai\mirror-ui\app\ClaudeZH.exe'
Start-Sleep 8

# 核心体检（不唤醒 WSL 桌面自动化单元；核心应 8/8 通过）
(Invoke-WebRequest -Uri 'http://127.0.0.1:18780/api/desktop/action/env-check' -TimeoutSec 150 -UseBasicParsing).Content

# 需要 WSL Chrome 时再在界面「环境 → 按需服务」打开 9333；或调用 v2 兼容动作：
Invoke-RestMethod -Uri 'http://127.0.0.1:18780/api/desktop/action/open-wsl-chrome' -Method Post -ContentType 'application/json' -Body '{"mode":"cdp","openChecks":false}' -UseBasicParsing
```

- 9333 仍需在「环境 → 按需服务」按需开启，不默认启动；WSL 重启后 9333 不会自动恢复，属正常状态；
- 桌面自动化三件套、9333、浏览器指纹与 WebRTC 检测属于 `optional` 按需服务，不通过也不计入核心 8 项；
- 用统一 `~/.config/chrome-cdp` 重新拉起 Chrome 后会生成全新 profile 与设备标识。

### 3.5 登录第二个 Claude 账号

桌面通道开启后，浏览器打开 noVNC：`http://127.0.0.1:6080/vnc_clean.html`，在 `:99` 的 Claude Desktop 登录页用**第二个账号**登录。

- 不要用 9333 调试 Chrome 登录 `claude.ai`；
- CLI 通道首次运行 `claude` 时按提示在同一美国固定 IPS 环境完成登录；不要复用第一台的 `~/.config/Claude` 与 keyring。

---

## 4. 关于出口（mihomo）

- **共用第一台的美国固定 IPS**：`/etc/mihomo/config.yaml` 原样保留即可；WSL 通过 `mihomo` TUN + `us-killswitch` + nftables 锁死唯一美国出口，不做国内分流、非 DNS UDP 全部 REJECT。
- **第二台要独立 IPS**：编辑 `/etc/mihomo/config.yaml` 的 `proxies` 段（`name: US-IPS` 下的 `server` / `port` / `username` / `password`），然后重启并验证：

```bash
sudo systemctl restart mihomo
curl -s https://claude.ai/cdn-cgi/trace | grep -E "^(ip|loc|colo)="
```

- 改完再在「环境」中重新体检，确认第 2（系统指纹）、4（Claude 出口）、5（DNS 防泄漏）项通过；`mihomo` 无 `external-controller`，配置权限保持 `600`，不要把节点账密写进文档或提交仓库。

---

## 5. 第二台改动对照清单

| 项目 | 改前（克隆原样） | 改后 |
|---|---|---|
| 系统 hostname | `ubuntu-dev` | `ubuntu-dev2`（或自定义名） |
| `/etc/machine-id` | 第一台的值 | 新生成的值 |
| `~/.config/Claude` | 旧账号 Cookies / tokenCache / IndexedDB / 日志 | 已删，重建为空配置 |
| `~/.local/share/keyrings` | 旧 keyring 文件 | 已清空，重启后按需新建 |
| `~/.config/chrome-cdp`、`google-chrome` 及缓存 | 旧 profile（旧设备标识、扩展、cookie） | 已删，由 v2 按需服务重建 |
| `history.json`、`session-cache.db*` | 第一台桌面桥聊天翻译历史/缓存 | 已删（兼容桌面通道） |
| `v2-data/state.json` | 第一台 v2 设置与会话 | 按需保留或清空 |
| `config.json` | 翻译 / LLM 配置与密钥 | 保留（不要提交到仓库） |
| `.wslconfig`（Windows 侧） | 新主机默认值 | 单独写入 WSL 2 调优基线并 `wsl --shutdown` |
| WSL 常驻服务 | — | `mihomo / us-killswitch / nftables` 3 个常驻；桌面三件套按需 |

---

## 6. 常见坑

- `wsl --terminate claude` 输出中文在 PowerShell 里可能乱码，属正常，不影响结果。
- 改 `.wslconfig` 只 `wsl --terminate` 不生效，必须 `wsl --shutdown`。
- 删完 keyring 后必须重启一次 WSL，否则旧 `gnome-keyring-daemon` 还在内存里用旧 keyring。
- 删除 `~/.config/Claude` 后 Claude Desktop 会自动重建新 profile；以 `wsl --terminate` 重启后的状态为准。
- `mountFsTab=false` 会连带阻断 `\\wsl.localhost` 的 9P 共享，不要用关闭它来做隔离；保持 `[automount] enabled=false` + `mountFsTab=true`。
- 工作台搬家后若 `app\ClaudeZH.exe` 空白或 `18780` 无监听，通常是没重新 `dotnet publish`，或复制时出现嵌套同名目录；`v2-data` 默认在工作台根目录，随工作台整体移动。
- 第一台主机不要做任何改动；两台共用同一美国固定 IPS 时，避免在两台同时登录同一个 Claude 账号。