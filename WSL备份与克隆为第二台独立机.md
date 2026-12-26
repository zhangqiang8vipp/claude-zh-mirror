# WSL 备份与克隆成第二台独立机

> 用途：把 `claude` 这个 WSL 发行版备份/拷到另一台主机后，如何把它改造成一台“全新的第二台”，避免两台机器共用同一套身份、登录态和浏览器指纹。
> 记录时间：2026-12-21，基于 v1.9.10 实机操作整理。

## 0. 先记住三条原则

1. **同一个 Claude 账号不要在两台同时登录并发使用**（会互踢或触发验证）。第二台请用另一个账号。
2. **可以共用同一个美国静态 IPS**（`<US_PROXY_IP>`，两台看起来像同一家庭/同一 NAT 的两台设备）；能各用各的美国 IPS 更好。
3. 克隆要改的不是 WSL 镜像本身，而是四类“身份”：系统身份、Claude 登录态、Chrome 资料目录、工作台里的聊天缓存。

## 1. 备份 / 导出

> 快捷方式：v1.9.10 之后工作台「🩺 环境体检」弹窗左下角新增了 **「🆔 独立成第二台」** 按钮（接口 `POST /api/device-reset`），点一下就会自动执行下面第 3 节的全部步骤（换 hostname、换 machine-id、清登录态 / Keyring / Chrome 资料目录 / 聊天缓存、重启 WSL、拉起全新 Chrome 并复检）。hostname 默认自动递增（如 `ubuntu-dev2` → `ubuntu-dev3`），也可传 `{"hostname":"自定义名"}` 指定。只想手动一步步做或排查问题时，再看下面的命令。

在源主机（第一台）上执行：

```powershell
# 先停掉工作台（托盘退出 Claude ZH），并确保 WSL 已停止
wsl --terminate claude

# 方式 A：导出 tar（推荐，可压缩传输）
New-Item -ItemType Directory -Force D:\backup | Out-Null
wsl --export claude D:\backup\claude-20261221.tar

# 方式 B：直接冷拷贝虚拟磁盘（必须先 terminate，否则 vhdx 不一致）
Copy-Item D:\dev\wsl\claude\ext4.vhdx D:\backup\ext4-20261221.vhdx
```

工作台目录（`mirror-ui`）一起拷到新主机（含 `app\ClaudeZH.exe`、`ocr-tool\.venv` 等不入库的构建产物）。

## 2. 在新主机还原

```powershell
New-Item -ItemType Directory -Force D:\dev\wsl\claude | Out-Null
wsl --import claude D:\dev\wsl\claude D:\backup\claude-20261221.tar --version 2
wsl -l -v
# 镜像内 /etc/wsl.conf 已有 default=claude / systemd=true，直接启动即可
wsl -d claude -- bash -c "hostname; whoami"
```

方式 B 还原：把 `ext4.vhdx` 放回 `D:\dev\wsl\claude\ext4.vhdx` 后执行 `wsl --import-in-place claude D:\dev\wsl\claude\ext4.vhdx`。

> 说明：新主机上只需保证工作台路径可用（`server.js` 走相对路径，整体可搬迁），Node.js 22 若本机没有可装一个。

## 3. 把克隆改成“全新的第二台”

以下步骤在**第二台**执行。本次实测从 `ubuntu-dev` + machine-id `ec3cafa874e64d8a982d0fca9d4d0a97` 改成 `ubuntu-dev2` + machine-id `27f801a6c6664f9887401873d6cfd458`。

### 3.1 停止 Windows 侧工作台并清掉克隆来的聊天缓存

```powershell
# 停工作台（会同时停 server.js 与 clip-watch.exe）
Invoke-WebRequest -Uri 'http://127.0.0.1:18765/api/shutdown' -Method Post -ContentType 'application/json' -Body '{"stopWsl":false}' -UseBasicParsing

# 删掉克隆来的聊天翻译历史和会话缓存（config.json 保留，里面只是翻译/LLM 的 key）
cd D:\dev\wsl\claude\mirror-ui
Remove-Item -Force -ErrorAction SilentlyContinue history.json, session-cache.json, session-cache.db, session-cache.db-shm, session-cache.db-wal
```

### 3.2 清身份 + 改 hostname + 改 machine-id（WSL 内，一条命令跑完）

在 PowerShell 里用 base64 传给 WSL 执行，避免 Windows 引号转义问题：

```powershell
$sh = @'
set -e
NEWHOST=ubuntu-dev2

# 1) 停掉桌面侧服务，杀掉 Claude Desktop 与 9333 Chrome，避免边删边写
sudo systemctl stop claude-vnc claude-x99-control 2>/dev/null || true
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
- `~/.config/Claude` 里没有需要保留的配置（`claude_desktop_config.json` 只有 `preferences`，`mcpServers` 为空），整个删除，应用首次启动会自动重建。
- `~/.claude/settings.json` 保留：只是 Claude Code CLI 的模型设置，不含凭据。
- `/var/lib/dbus/machine-id` 是指向 `/etc/machine-id` 的软链接，不用单独改。

### 3.3 重启 WSL 让新身份生效，并确认自动重建

```powershell
wsl --terminate claude
# 重新进入会触发 systemd 自动拉起 mihomo / us-killswitch / claude-vnc / claude-clip-sse / claude-x99-control
wsl -d claude -- bash -c "sleep 28; echo \"hostname=\$(hostname) machine-id=\$(cat /etc/machine-id)\"; systemctl is-active mihomo us-killswitch claude-vnc claude-clip-sse claude-x99-control; ls -la ~/.local/share/keyrings"
```

预期：`hostname=ubuntu-dev2`、5 个服务全 `active`、`~/.local/share/keyrings/login.keyring` 是刚新建的（旧的 `Default_Keyring.keyring` 已不存在）。

### 3.4 重启工作台、重建 Chrome 资料目录、跑体检

```powershell
Start-Process 'D:\dev\wsl\claude\mirror-ui\app\ClaudeZH.exe'
Start-Sleep 8
# 用统一 chrome-cdp 目录重新拉起 9333 Chrome（会生成全新 profile 和设备标识）
Invoke-WebRequest -Uri 'http://127.0.0.1:18765/api/open-wsl-chrome' -Method Post -ContentType 'application/json' -Body '{"mode":"cdp"}' -UseBasicParsing

# 核心体检，应 8/8 通过（optional 中的桌面自动化 / 9333 / 浏览器指纹按需服务不计入）
(Invoke-WebRequest -Uri 'http://127.0.0.1:18765/api/env-check' -TimeoutSec 150 -UseBasicParsing).Content
```

### 3.5 登录第二个 Claude 账号

浏览器打开 noVNC：`http://127.0.0.1:6080/vnc_clean.html`，在 `:99` 的 Claude Desktop 登录页用**第二个账号**登录。
不要用 9333 调试 Chrome 登录 `claude.ai`。

## 4. 关于出口（mihomo）

- **共用第一台的 IPS**：什么都不用改，`/etc/mihomo/config.yaml` 原样即可（本机实测核心 8/8 通过）。
- **第二台要独立 IPS**：编辑 `/etc/mihomo/config.yaml` 的 `proxies` 段（`name: US-IPS` 下的 `server` / `port` / `username` / `password`），然后：

```bash
sudo systemctl restart mihomo
# 验证出口
curl -s https://claude.ai/cdn-cgi/trace | grep -E "^(ip|loc|colo)="
```

改完再在体检弹窗里点一次体检确认第 2、4、5 项通过。

## 5. 本次改动的对照清单（第二台）

| 项目 | 改前（克隆原样） | 改后 |
|---|---|---|
| 系统 hostname | `ubuntu-dev` | `ubuntu-dev2` |
| `/etc/machine-id` | `ec3cafa874e64d8a982d0fca9d4d0a97` | `27f801a6c6664f9887401873d6cfd458` |
| `~/.config/Claude` | 旧账号 Cookies / tokenCache / IndexedDB / 日志 | 已删，重建为空配置（无 `accountUuid`） |
| `~/.local/share/keyrings` | 旧 `Default_Keyring` / `login.keyring` / `user.keystore` | 已清空，重启后新建 `login.keyring` |
| `~/.config/chrome-cdp`、`google-chrome` 及缓存 | 旧 profile（旧设备标识、扩展、cookie） | 已删，由 `/api/open-wsl-chrome` 重建 |
| 工作台 `history.json`、`session-cache.db*` | 第一台的聊天翻译历史/会话缓存 | 已删 |
| 工作台 `config.json` | 翻译 / LLM key | 保留 |
| mihomo 出口 | `<US_PROXY_IP>:<US_PROXY_PORT>` | 不变（共用） |

## 6. 常见坑

- `wsl --terminate claude` 输出中文在 PowerShell 里可能乱码，属正常，不影响结果。
- 删完 keyring 后必须重启一次 WSL（或等 systemd 重新拉起 `gnome-keyring-daemon`），否则旧 daemon 还在内存里用旧 keyring。
- 删除 `~/.config/Claude` 后 Claude Desktop 会自动重建新 profile；期间服务可能曾被 `Restart=always` 重新拉起，属正常，最后以 `wsl --terminate` 重启后的状态为准。
- 第一台主机不要做任何改动；两台共用同一 IPS 时，避免在两台同时登录同一个 Claude 账号。