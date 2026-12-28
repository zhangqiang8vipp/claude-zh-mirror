# Claude ZH · mirror-ui

> 当前版本：**Claude ZH `v2.0.5`**（React 中文工作台，分支 `v2.0-react-workbench`）。
> 默认推荐 **CLI 通道**；桌面 Claude 通道按需开启；旧版 `v1.9.16` 可通过 `app\ClaudeZH.exe --legacy` 或托盘菜单回退。
>
> **安全默认**：所有自动化/高风险开关默认关闭。CLI 权限为手动确认；桌面通道默认仅复制英文、不自动输入/发送；AT-SPI 自动直读、自动监听、回复抓取、OCR、9333 调试口默认关闭；需要开启时先咨询 AI 或查看对应界面说明。
>
> **单向隔离**：Windows 可直接通过 `\\wsl.localhost\claude\...` 查看 WSL 文件；WSL 不能挂载 Windows 盘、调用 Windows 程序，也不能访问 Windows 宿主/局域网中主动监听的服务。
>
> 开源仓库：https://github.com/zhangqiang8vipp/claude-zh-mirror

---

## 一、当前形态与实测基线

### 1. 两条通道 + 旧版回退

| 通道 | 运行方式 | 适用场景 | 默认状态 |
| :--- | :--- | :--- | :--- |
| **CLI 通道（推荐）** | Windows 桌面壳启动 `v2/server`（`127.0.0.1:18780`）→ 官方 `@anthropic-ai/claude-agent-sdk` → `spawnClaudeCodeProcess` → `wsl.exe` → WSL 原版 Claude Code CLI | 日常问答、代码、工具调用与 SDK 全能力工作台 | 默认可用；权限手动确认 |
| **桌面 Claude 通道** | v2 按需拉起旧版桌面桥与 WSL 桌面三件套 `claude-vnc / claude-clip-sse / claude-x99-control` → `Xvnc :99` → 官方 Linux Claude Desktop；Windows 侧内嵌查看/操作 `:99` | 保留官方桌面客户端、拟人操作、镜像与回复抓取链路 | 按需开启；自动化默认关 |
| **旧版回退** | `app\ClaudeZH.exe --legacy` 或托盘“切回旧版工作台” → v1.9.16 / `server.js` / `:18765` | 仅排障或使用旧版接口 | 默认不启用 |

切换 CLI / 桌面通道只切换聊天窗口与会话视图，不卸载常驻按钮，不重置面板显隐、分栏比例、窗口大小与位置；CLI 通道下也可打开并保留 `:99` 画面。

### 2. 实测环境评分

| 检测站 | 实测结果 | 说明 |
| :--- | :--- | :--- |
| **`fuck-claude.com`** | **`3 / 100`（Low risk，相当于 97 分）** | 时区、语言、0 中文字体、Locale、偏移、浏览器、设备 7 大核心项全 `+0`，仅 Linux 系统固有 `+3` |
| **`checkcc.org`** | **`41%`** | 本地指纹项基本 `+0`；失分主要来自网络出口 ASN、数据中心属性与多源 IP 一致性等服务端判断，不是本机指纹泄露 |
| **`whoer.net`** | **IP 质量 `100%`** | DNS 100% 美国无泄露、WebRTC 无泄露、无黑名单、无代理特征 |
| **`ping0.cc`** | **原生 IP · 风控 `20%`（纯净）** | 共享人数 `1–10`，AI 应用 4 星推荐 |

> 评分随检测站策略与网络出口变化；WSL Chrome 与浏览器指纹/WebRTC 检测属于**按需服务**，不计入核心体检通过数。

### 3. 硬件与资源门槛（2026-12-27 实测）

| 资源项 | 真机实测 | 推荐配置 |
| :--- | :--- | :--- |
| **磁盘空间** | WSL 内部已用 `~6.9 GB`，`ext4.vhdx` 镜像 `~9.1 GB`（含 Claude Desktop、Chrome、依赖与项目缓存） | 目标盘预留 **20 GB 以上**，建议装在 `D:\dev\wsl\claude`，不要装在快满的 C 盘；VHDX 默认只增不减，空间紧张时再压缩或重新导入回收 |
| **内存占用** | WSL 满血约 `1.2–1.4 GB`；Windows 镜像端约 `60 MB` | 宿主机 **16 GB 及以上**；WSL 上限建议 `5GB`，Windows 侧不要长期占满 |
| **CPU 占用** | 日常待机接近 `0%`（剪贴板走 Win32 事件 + 内存 TCP SSE，零轮询） | 任意支持 WSL2 虚拟化的现代 x64 CPU |
| **前置条件** | Windows 10/11、**WSL 3.0.5+**（实测内核 `6.18.58.1` / WSLg `1.0.79`）、干净且固定的**美国静态 ISP（SOCKS5）**、Node.js 22、pnpm、.NET 8 SDK（仅重建桌面壳需要）、WebView2 Runtime | `.wslconfig` 基线见第三节；国内免费机翻建议小牛（20 万字符/天）+ 百度（100 万字符/月） |

---

## 二、整体架构

```mermaid
flowchart LR
  A["ClaudeZH.exe v2.0\nWebView2 中文工作台"] --> B["Windows v2 server :18780\nSDK / 翻译 / 会话 / 终端 / 文件树"]
  B -->|"wsl.exe"| C["WSL claude 发行版\nClaude Code CLI"]
  B -->|"只读 UNC"| D["\\wsl.localhost\claude"]
  B -.->|"按需拉起"| E["Xvnc :99 + Claude Desktop\n旧版桥 :18765 + 桌面三件套"]
  C --> F["mihomo + us-killswitch + nftables\n常驻，100% 走美国固定 IPS"]
  E --> F
```

- **Windows 侧**：WebView2 桌面壳、官方 SDK、翻译、会话状态与全部 UI 都在 Windows；WSL 不安装 Kettu daemon/service、不安装任何 SDK 包、不新增常驻服务。
- **WSL 侧**：只保留 `claude` 发行版；常驻 `mihomo / us-killswitch / nftables`；桌面三件套 `claude-vnc / claude-clip-sse / claude-x99-control` 由 v2 在桌面通道启用时按需拉起，关闭 ClaudeZH 时自动停止桌面三件套，不停止供 CLI 联网的 `mihomo / us-killswitch / nftables`。
- **访问方式**：v2 通过 `wsl.exe` 与只读 `\\wsl.localhost\claude` 访问 WSL，不再依赖 SSH 2222、Mutagen 同步或 `/mnt` 挂载。
- **网络边界**：WSL 全部公网与 DNS 流量经 `mihomo` 锁死唯一美国固定 ISP；`mihomo` 已移除 `external-controller`，配置文件权限 `600`。

---

## 三、从零搭建纯美区 WSL2

### 1. 新建发行版与 WSL 2 调优基线

```powershell
New-Item -ItemType Directory -Force -Path D:\dev\wsl\claude
wsl --install Ubuntu-24.04 --name claude --location D:\dev\wsl\claude --no-launch
wsl --update
wsl --version
```

在 `%USERPROFILE%\.wslconfig` 写入 16GB 宿主机实测基线：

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

- `memory=5GB` 是**上限而不是预占**；16GB 机器还要跑 Windows 浏览器/Electron 客户端，不要套用社区默认的 50%（8GB）或 10GB；32GB 可按需加到 8–12GB。
- `processors=10`（18 逻辑线程给 WSL 10、留 8 给 Windows）；当前 WSL CPU/内存压力接近 0，无需继续加。
- `swap=4GB` 只作峰值缓冲（默认按内存 25% 约 2GB），日常 Claude 会话实测 `Swap used=0`。
- 保持 `networkingMode=nat`：本发行版使用 `generateResolvConf=false`、`nftables` 隔离和 9333 转发；没有 VPN / 端口冲突需求不要切 `mirrored`，以免打乱隔离与代理出口规则。
- `autoMemoryReclaim=dropcache` 适合 Windows 内存偏紧的 16GB 机器；若长期反复构建感觉冷缓存变慢，再考虑 `gradual`。
- 不要开启 `sparseVhd=true`（潜在数据损坏风险）；当前 `ext4.vhdx` 约 9GB。
- 改 `.wslconfig` 后必须 `wsl --shutdown` 再启动 `claude` 才生效（会中断 `:99`、Claude Desktop、Chrome 与 `mihomo`）。

重启后核对：

```powershell
wsl --version
wsl -d claude -- free -h
wsl -d claude -- systemctl is-active mihomo us-killswitch nftables claude-vnc claude-clip-sse claude-x99-control
```

预期：内核 `6.18.58+`、内存约 `4.8Gi`、Swap `4.0Gi`；`mihomo / us-killswitch / nftables` 常驻 `active`，桌面三件套在桌面通道启用后 `active`（未启用时 `inactive` 属正常按需状态）。

> 克隆/迁移到第二台机器时，`.wslconfig` 不会随 `wsl --export` 带走，需要在新主机单独配置并执行 `wsl --update`；完整步骤见 `WSL备份与克隆为第二台独立机.md`。

### 2. 系统指纹与单向隔离

- 创建普通用户 `claude`（免密 sudo；Electron / Chrome 必须用非 root 运行）；
- `/etc/wsl.conf`：

```ini
[boot]
systemd=true

[user]
default=claude

[network]
generateResolvConf=false
hostname=ubuntu-dev

[interop]
enabled=false
appendWindowsPath=false

[automount]
enabled=false
mountFsTab=true
```

`mountFsTab=true` 不能关：实测在 WSL 2.7.8 下关闭它会连带阻断 `\\wsl.localhost` 的 9P 共享，导致 Windows 访问 WSL 文件时报“指定网络名不再可用”；当前 WSL 3.0.5 基线继续保留此设置。`/etc/fstab` 保持为空即可，不会因此挂载任何 Windows 盘。

- 安装 `tzdata`，锁定与美国固定 ISP 城市一致的时区（如 `America/New_York`），并配置 `us-timezone.service` 防止 WSL 重启时被宿主机同步回北京时间；
- 锁定 `LANG=en_US.UTF-8`、`LC_ALL=en_US.UTF-8`；
- 只装基础英文字体（`fonts-liberation`、`fonts-dejavu-core` 等），**严禁安装任何中文字体或 Linux 中文输入法**；
- `/etc/sysctl.d/99-disable-ipv6.conf` 全面禁用 IPv6；
- 执行 `sudo loginctl enable-linger claude`，确保 `user@1000.service`、D-Bus 与 `gnome-keyring` 持久存活，Electron 登录态不丢失；
- 在 `claude-desktop`、`google-chrome`、`start-claude-vnc.sh` 与 `.bashrc` 中显式 `unset WSL_DISTRO_NAME WSL_INTEROP WSLENV WSL2_GUI_APPS_ENABLED`；
- 修改 `/etc/wsl.conf` 后 `wsl --terminate claude` 再 `wsl -d claude`；修改 `.wslconfig` 必须 `wsl --shutdown`。

### 3. `mihomo` 透明代理（100% 锁死唯一美国固定 IPS）

- 在 WSL 内安装 `mihomo` 并注册 systemd 自启（`/etc/mihomo/config.yaml`，权限 `600`）：
  - 仅配置唯一出口 `US-IPS`（你的美国固定 SOCKS5）；
  - 开启 TUN 透明接管，`fake-ip-range` 设为 `198.19.0.1/16`（与宿主机 Clash 的 `198.18.0.1/16` 错开）；
  - 规则锁死：私有局域网 `DIRECT` → 非 DNS 的 UDP 全部 `REJECT`（防 WebRTC 泄露）→ `MATCH,US-IPS`（**不做国内分流**）；
  - DNS 全部劫持走 `https://1.1.1.1/dns-query#US-IPS`；
  - 不暴露 `external-controller`，仅本机经 TUN/端口使用代理；
  - 若直连固定 IPS 慢，可在 Windows 宿主机 Clash Verge 中把该固定 IPS 的目标地址定向走最快的美国/专线节点中转，WSL 仍只看到唯一美国固定 IPS。

### 4. WSL 内组件清单

| 类别 | 组件 | 用途 |
| :--- | :--- | :--- |
| **运行环境** | `Node.js 22 LTS`、`python3-pil`、`python3-numpy` | Claude Code CLI、拟人输入、纯内存截帧与 FFT 匹配 |
| **Claude 套件** | Claude Code CLI（`~/.local/bin/claude`）、`claude-desktop`（官方 APT 源） | 官方 CLI 与官方 Linux 桌面版 |
| **密钥持久化** | `gnome-keyring` + `--password-store=gnome-libsecret` | 重启不掉登录态 |
| **单向隔离** | `nftables` | 阻断 WSL → Windows/局域网监听服务，保留公网、DNS 与代理 |
| **后台虚拟屏** | `tigervnc-standalone-server`、`openbox`、`novnc`、`websockify`、`xdotool`、`xclip`、`tint2` | 独立 `:99`（1600×900）、noVNC 6080 与内嵌预览 |
| **按需浏览器** | `google-chrome-stable`、`playwright` | 美区 Chrome 与 9333 CDP（按需开启，不属于常驻） |

> WSL 内**不安装** Kettu daemon/service、不安装 Claude Agent SDK 包；Node/SDK/翻译/会话都在 Windows v2 server 运行。

### 5. `nftables` 出站隔离与验证

仅靠 Windows 防火墙不能保证隔离：Windows 在 `0.0.0.0:PORT` 监听时，WSL 仍可能经网关或 Windows 局域网地址访问。`/etc/nftables.conf`（`<WSL_ADDR>` 换成 `ip -4 addr show eth0` 的实际地址）：

```nft
#!/usr/sbin/nft -f
flush ruleset
table inet wsl_isolation {
    chain output {
        type filter hook output priority 0; policy accept;
        oifname "lo" accept
        ip daddr 10.255.255.254 accept
        ip daddr <WSL_ADDR> accept
        ip daddr 198.19.0.0/30 accept
        ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, 198.18.0.0/16, 224.0.0.0/4, 255.255.255.255/32 } drop
        ip6 daddr { fe80::/10, fc00::/7 } drop
    }
}
```

```bash
sudo systemctl enable --now nftables
```

验证：

```powershell
cmd /c dir \\wsl.localhost\claude\home\claude\projects
```

```bash
systemctl is-active mihomo us-killswitch nftables
ls /mnt
command -v powershell.exe || true
curl -I https://example.com
curl -x http://127.0.0.1:7890 -I https://example.com
```

应确认 `ls /mnt` 为空、`command -v powershell.exe` 无输出；在 Windows 临时监听端口上，WSL 访问 WSL 网关地址和 Windows 局域网地址均应超时或被阻断，同时公网仍返回 200。

边界：规则只防普通进程/网络访问，WSL 内 root 可 `nft flush ruleset` 绕过，不能当强沙箱；不要用关闭 `mountFsTab` 修 UNC；不要开启 `interop=true` 或重新挂载 Windows 盘。

---

## 四、安装、构建与运行

### 1. 构建

```powershell
pnpm --dir v2 install
pnpm --dir v2 build
dotnet publish desktop-shell\ClaudeZH.csproj -c Release -o app
app\ClaudeZH.exe
```

- `app/` 是构建产物，不入库；仓库新 clone 或修改桌面壳源码后必须重新 `dotnet publish`。
- 旧版回退：`app\ClaudeZH.exe --legacy` 或托盘菜单“切回旧版工作台”；
- 直调协议回退：环境变量 `CLAUDE_ZH_PROTOCOL=stream-json`；
- 可选环境变量：`CLAUDE_ZH_V2_PORT`（默认 `18780`）、`CLAUDE_ZH_LEGACY_PORT`（默认 `18765`）、`CLAUDE_ZH_V2_DATA`（默认 `<repo>\v2-data`）。

### 2. 启动与停止

1. 启动 `app\ClaudeZH.exe`；桌面壳默认启动 `node v2/server/index.mjs` 并打开 `http://127.0.0.1:18780/`；
2. 首次使用在「设置」中检查翻译渠道/模型与工作区目录，再在「环境」中做核心体检；
3. 需要桌面 Claude 通道时，在界面开启桌面版开关：v2 按需拉起旧版桥（`18765`）与 WSL 三件套，关闭 ClaudeZH 时停止桌面桥与三件套；
4. 退出桌面壳：托盘退出或关闭窗口（按已配置的关闭策略）；关闭后 `mihomo / us-killswitch / nftables` 仍可保留供下次 CLI 使用。

### 3. 端口与服务（默认 vs 按需 vs 手动）

| 端口/服务 | 归属 | 启动时机 | 说明 |
| :--- | :--- | :--- | :--- |
| `127.0.0.1:18780` | Windows v2 server | **默认监听** | 主工作台 API / SSE / 健康检查 `/api/health` |
| `127.0.0.1:18765` | Windows 旧版桥 `server.js` | **按需** | 桌面通道或旧版接口访问时由 v2 拉起；`--legacy` 直接使用 |
| `Xvnc :99` / `5999` | WSL 桌面通道 | **按需** | 桌面通道启用后由 `claude-vnc` 拉起 |
| `6080` | WSL noVNC | **按需** | 随 `claude-vnc` 启动，`http://127.0.0.1:6080/vnc.html` |
| `127.0.0.1:18766` | WSL `claude-clip-sse` | **按需** | XFixes 剪贴板事件 → 内存 SSE |
| `127.0.0.1:18767` | WSL `claude-x99-control` | **按需** | 拟人鼠标/键盘/切换会话控制 API |
| `127.0.0.1:9333` | WSL Chrome CDP | **手动/按需** | 仅在「环境 → 按需服务」开启 9333 或运行浏览器检查时监听；不用于登录 `claude.ai` |
| `7890` / `1053` | WSL `mihomo` | **常驻** | 代理与 DNS；配置权限 `600` |

- 端口冲突只影响对应通道；纯 CLI 通道只依赖 `18780` 与 WSL 常驻网络服务。
- WSL 常驻仅 `mihomo / us-killswitch / nftables`；桌面三件套由 v2 在桌面通道启用时拉起，退出时停止；重启 WSL 后 9333 不会自动恢复，属于正常按需状态。
- 9333 被 Windows 本机 Chrome 占用时自动避让到 `19333`，Windows 入口仍是 `http://127.0.0.1:9333`。

### 4. 配置、缓存与持久化

| 文件/位置 | 内容 | 说明 |
| :--- | :--- | :--- |
| `config.json` | 翻译渠道、LLM 供应商、OCR、旧版 UI 状态 | 模板见 `config.example.json`；含密钥，**不要提交真实密钥** |
| `v2-data/state.json` | v2 设置与会话（`version: 2`） | v2 运行状态；退出 ClaudeZH 后可备份/清理异常会话条目 |
| `session-cache.db` | 旧版桌面桥会话/翻译缓存（WAL） | 兼容桌面通道使用；`.gitignore` 已忽略 |
| 浏览器/桌面壳用户配置 | 窗口坐标、尺寸、关闭策略、快捷键 | 本机用户目录保存，不随仓库分发 |

- 所有按钮状态、常驻面板显隐、分栏尺寸、窗口大小与位置跨刷新和重启记忆，不重置；用户手动调整后以最新状态为准。
- `mihomo` 配置权限 `600`；不要把 `/etc/mihomo/config.yaml`、IPS 账密、API Key 或 `config.json` 提交进仓库。

### 5. 工作台整体搬迁与桌面壳重建

- 工作台不绑定盘符：`v2/server` 与旧 `server.js` 均按自身所在目录定位静态资源与 `wsl-scripts`，`启动-Claude中文镜像.bat` 使用 `%~dp0`，桌面壳从自身 `app/` 向上一级找 `v2/server/index.mjs`；
- 搬迁步骤：托盘退出 ClaudeZH → 整体移动 `mirror-ui` 目录（不要出现嵌套同名目录）→ 双击 `启动-Claude中文镜像.bat` 或 `app\ClaudeZH.exe`；需要重新部署 WSL 脚本时在环境弹窗点「一键初始化」（`POST /api/env-init`，经 stdin tar 流写入 WSL 临时目录，不依赖 `/mnt`）；
- 工作台外只需同步两处引用：`D:\dev\tools\bin\claude-us.cmd` 里的 `node "<工作台根目录>\cli\claude-us.js"`；其他 MCP 宿主配置里指向 `<工作台根目录>\cli\mcp-server.js` 的路径；
- WSL 的 `ext4.vhdx` 仍在 `D:\dev\wsl\claude`，不随工作台目录移动；
- 改了 `desktop-shell/` 源码必须重新 `dotnet publish`（典型症状：搬完家窗口空白、`127.0.0.1:18780` 没有监听、WebView2 用户数据目录仍指向旧路径）；
- 部署/巡检踩坑：`wsl.exe ... bash -lc "<内联命令>"` 里的 `$变量`、`$()` 容易被 Windows 提前展开，`env-init` 改为按字面量展开；巡检脚本统一在 Node 侧 base64 编码后经 `echo <b64> | base64 -d | bash` 传入，避开 Windows 引号规则。

### 6. 测试

```powershell
pnpm --dir v2 test          # v2 单元/接口/桥接测试
tests\run-x99-tests.bat     # WSL 拟人核心与常驻服务回归测试（不操作真实 :99）
tests\run-ui-tests.bat      # 模拟 SSE 流式 UI 回归测试（需后端运行）
```

---

## 五、v2.0 工作台能力地图

### 1. CLI 通道与官方 SDK

- 官方 `@anthropic-ai/claude-agent-sdk` 全量 Options 校验透传（高级配置 JSON）；`canUseTool` 消息内权限审批卡（允许 / 修改参数允许 / 本会话始终允许 / 拒绝）；
- 7 个只读元数据探测 + 25 个 Query 控制方法（含空闲延迟控制与活跃轮次实时控制）、Hooks 观察器、扩展 SDKMessage/任务/Hook/工具进度事件 telemetry 落盘；
- 侧栏底部 SDK 控制台：能力概览 / 高级配置 / 实时控制 / CLI 会话管理（用量统计、列表/详情/消息、分叉、重命名、标签、归档/取消归档、删除）；
- 检查点：消息 footer 的“回滚改动”先 dry-run 预览再确认 `rewindFiles`，并显示已回滚文件数；
- 模型/权限：选择器支持键盘搜索；`Fast mode` 与 `Ultracode` 按 SDK `supportedModels()` 实时判定并透传 `settings.fastMode` / `settings.ultracode`，不支持时显示禁用并提示切换支持模型；默认均关闭；
- 输入框 `/` 弹出实时 `supportedCommands()` 斜杠命令面板（↑↓ 选择、Enter / Tab 补全、Esc 关闭、可刷新；带参数时只翻译中文参数并保留命令名）；
- 会话列表卡片为「状态图标 + 会话标题 + 时间」；未发送第一条消息的空白草稿会话不计入侧栏列表和数量；删除确认使用应用内弹窗。

### 2. 对话、流式渲染与翻译

- 流式 Markdown 渲染、代码高亮、表格、数学公式、Mermaid、长会话虚拟滚动（>40 条消息）；
- 工具卡展示命令/结果/diff，`tool_result.structuredPatch` 归一化为官方 patch 视图；Write/Edit/MultiEdit 使用行级 diff 视图；思考过程与工具执行在回复上方，正文回复在下方；代码块使用浅色卡片主题；
- **翻译顺序**：流式输出阶段只渲染原文；回复完整结束后再按稳定 Markdown 段落翻译并原样拼回，避免“边输出边翻译”拿到半截数据；等待回复期间批处理更新，避免界面卡顿；
- 中 → 英：优先多厂商大模型池按“家”轮询（一家失败立即跳下一家）+ 美式工程师母语提示词，失败降级免费机翻；英 → 中：优先免费直连机翻（小牛 → 百度 → 微软 → Google 等），失败再由大模型池兜底；标题与会话列表译文支持缓存；
- 国家/地区保真守卫：原文没有明确写国家时，改写与标题翻译不补国家/地区（如“国内”不译成 China/Chinese）；违规结果换供应商/重试，仍违规则回退机翻或保留原文；
- 界面状态（主题、显示模式、字号、输入/输出翻译开关等）持久化；`config.json` 里旧版 UI 状态仅作兼容默认。

### 3. 布局、双通道与工作区

- 顶栏功能按钮与常用开关常驻；切换 CLI / 桌面通道只切换聊天窗口与会话，其他面板不动；
- 工作区面板通栏到底、WSL 终端挂在聊天列下方并可拖拽调整；`react-resizable-panels` 分栏尺寸持久化；容器查询在窄窗口自动隐藏聊天列；
- 桌面 `:99` 画面在 CLI 通道下也可打开并保留；内置 noVNC 自适应与 1:1 模式点击都按比例换算，不出现点击偏移；
- 文件树使用 `@headless-tree/react`（异步 WSL 文件树 + 文件夹选择器，支持 `/`、`~` 与键盘搜索）；Inspector 只读访问 `\\wsl.localhost\claude\...`，提供只读 Git diff 面板与文件预览（PDF / Office / Monaco 代码 / 图片 / 音视频等只读组件）；**不接入工作区文件写入**；
- 终端使用 `xterm.js + node-pty` 在 Windows 服务内创建 PTY 并运行 `wsl.exe -d claude --cd <cwd>`（顶栏终端按钮 / Ctrl ` 打开，独立 PowerShell 窗口兜底）；
- `cmdk` 命令面板（Ctrl K）、`sonner` 通知、Radix 控件统一弹窗/浮层风格；
- 回复内媒体/附件通过 `ReplyMediaStrip` 按会话展示，输入框通过 `FileMentionMenu` 选择文件，文件/目录选择统一走只读 WSL 树；

### 4. 桌面 Claude 通道（按需）

- 仅当用户在界面开启桌面通道时，v2 才启动旧版桥（`18765`）并拉起 `claude-vnc / claude-clip-sse / claude-x99-control`；关闭 ClaudeZH 时自动停止桌面桥与桌面三件套；
- 完整保留 v1.9.16 桌面链路：`Xvnc :99`（1600×900）+ 官方 Linux Claude Desktop + noVNC + XFixes 剪贴板 SSE（18766）+ FFT/积分图 Copy 按钮定位 + 拟人贝塞尔键鼠（x99-control 18767）+ 会话侧栏/历史切换/翻译缓存；
- 默认安全：桌面通道默认「仅复制英文」且不自动输入/发送；AT-SPI 自动直读默认关闭（存在 `~/.config/claude-zh-a11y.disabled` 时启动脚本不传 `--force-renderer-accessibility`，在界面开启后自动恢复）；回复抓取/OCR/自动监听默认关闭；
- 默认使用程序内受控 `:99` 交互，不抢 Windows 前台鼠标键盘；输入方式、回复获取方式、监听模式均为互斥单选；
- 旧版 Agent 桥（`claude-us` CLI / OpenAI `/v1` / REST / MCP）仍通过旧版 `server.js` 端口 `18765` 提供，详见 `AGENT对接手册.md`。

### 5. 环境体检与按需服务

- **核心体检（8 项，应 `8/8` 通过）**：WSL、系统指纹、`mihomo`、Claude 出口、DNS 防泄漏、`keyring`、脚本、Windows；
- **按需服务（不计入核心通过数）**：
  - 桌面自动化三件套（`:99` VNC / 剪贴板 SSE / 控制 daemon）；
  - WSL Chrome 9333 调试桥；
  - WSL Chrome 浏览器指纹与 WebRTC 检测（语言/时区/0 中文字体/无公网泄漏/WebGL/语音/WebGPU 状态展示）；
  - 未开启时 `state: "off"` 不算体检异常；在 v2「环境 → 按需服务」中开关；
- WSLg Chrome 图形：启动脚本显式设置 `MESA_LOADER_DRIVER_OVERRIDE=d3d12 GALLIUM_DRIVER=d3d12 LIBGL_ALWAYS_SOFTWARE=0`，经 WSLg `/dev/dxg` 走 Mesa D3D12；实测 WebGL/WebGL2 为真实 GPU（如 `ANGLE (Microsoft Corporation, D3D12 (NVIDIA GeForce RTX 5060 Laptop GPU), OpenGL 4.6)`），不是 `Mesa llvmpipe`；WebGPU 因无可用 Vulkan 硬件 ICD 故意保持不可用，不启用 SwiftShader 伪装；
- 浏览器启动：统一 profile `/home/claude/.config/chrome-cdp`；9333 调试模式与普通模式共用同一 profile；若 Windows 本机 Chrome 占用 9333 自动避让到 19333，入口仍是 `http://127.0.0.1:9333`；
- 9333 端口：NAT 模式由 WSL `socat` + Windows `netsh portproxy` 转发；固定 9333 因 Windows WinNAT/Hyper-V 保留端口区间常包含 `9224–9323`；`server.js` 启动时预检并重试建桥，失败不影响主界面。

---

## 六、安全默认与按需开启

| 功能 | 默认 | 开启位置 / 说明 |
| :--- | :--- | :--- |
| CLI 权限模式 | `manual` 手动确认 | 模型/权限选择器；`Fast mode` / `Ultracode` 默认关闭 |
| 桌面 Claude 通道 | 关闭（按需） | 顶栏/侧栏桌面版开关；开启后才拉起旧版桥与 WSL 三件套 |
| 桌面自动化输入/发送 | 仅复制英文，`autoSend/autoCopy=false` | 桌面通道设置；需要时手动确认 |
| AT-SPI 自动直读 | 关闭 | 「环境 → 按需服务」；关闭时保留 `~/.config/claude-zh-a11y.disabled` |
| 回复抓取、自动监听、OCR | 关闭 | 「环境 → 按需服务」或回复获取方式单选 |
| WSL Chrome 9333 / 指纹 WebRTC 检测 | 关闭 | 「环境 → 按需服务」；不算全链路体检失败 |
| 工作区文件写入 | 不接入 | Inspector 只读，保留只读 git diff 与文件夹选择 |

> 不确定某个开关的含义时，先截图界面问 AI 或查看对应位置说明，不要一次性把所有自动化开关打开。不要覆盖用户已有 `config.json` / `v2-data/state.json`，升级前自行备份或自查。

---

## 七、环境体检、验证与排障

### 1. 常用验证

```powershell
# Windows 侧
curl http://127.0.0.1:18780/api/health
wsl --version
wsl -d claude -- free -h
wsl -d claude -- systemctl is-active mihomo us-killswitch nftables claude-vnc claude-clip-sse claude-x99-control
# 9333 仅在按需开启 WSL Chrome 后验证
curl http://127.0.0.1:9333/json/version
```

```bash
# WSL 内
ip -4 addr show eth0
systemctl status mihomo us-killswitch nftables --no-pager
curl -x http://127.0.0.1:7890 https://api.ip.sb/ip
ls /mnt
command -v powershell.exe || true
```

v2 核心体检接口：`GET http://127.0.0.1:18780/api/desktop/action/env-check`（v2 经 `desktop/action` 代理到核心检查，核心固定 8 项；`optional` 为按需服务，不唤醒 WSL 桌面自动化单元）；旧版直接接口在 `--legacy` 时为 `http://127.0.0.1:18765/api/env-check`。

### 2. 常见问题

- **9333 连接失败**：先确认 WSL Chrome 是否通过「环境 → 按需服务」启动；重启 WSL 后 9333 不会自动恢复，属于正常按需状态；开启后仍失败时看 `server.js`/桌面桥日志里的 `[cdp-bridge]`。
- **WSLg 打开 Chrome 白屏/不渲染**：检查 `/dev/dxg` 是否存在、启动环境是否带 Mesa D3D12 变量；WebGPU 不可用是设计选择，不是故障；不要为了 WebGPU 启用 SwiftShader 或修改 UA。
- **Windows 整体卡顿**：先看任务管理器可用内存与内存压缩；16GB 机器 WSL 已限 `5GB` 且 swap 基本为 0 时，瓶颈通常在 Windows 常驻应用，不要只加 WSL 内存。
- **`.wslconfig` 改了不生效**：执行 `wsl --shutdown` 后重新启动 `claude`，不是只 `wsl --terminate`。
- **VNC / 剪贴板 / 控制 daemon 显示 inactive**：未使用桌面通道时属正常按需状态；开启桌面版开关后应自动拉起；关闭 ClaudeZH 后停止桌面三件套是正常清理。
- **桌面通道启动失败 / 旧版桥未运行**：确认 `18765` 未被占用，或切回 CLI 通道；端口冲突只影响桌面通道，不影响纯 CLI。
- **旧会话或缓存异常**：退出 ClaudeZH 后备份并检查 `v2-data/state.json`（v2 会话）或 `session-cache.db`（旧版桌面桥缓存），清理异常条目后再启动并验证 `/api/health`。
- **搬迁后桌面壳空白或 18780 无监听**：确认 `app\ClaudeZH.exe` 已重新 `dotnet publish`，且目录内没有嵌套同名子目录；`v2/server` 与 `wsl-scripts` 保持相对路径。
- **中文/英文链接被翻译后损坏**：链接、代码块、路径、命令、型号专有名词在翻译与改写时保留原文；Markdown 链接渲染交给成熟组件，不在翻译文本里重写 URL。
- **旧版 `claude-us` / OpenAI `/v1` / MCP 调用失败**：这些接口属于旧版桌面桥（`18765`），v2 仅在桌面通道/兼容接口按需拉起；需要单独运行旧版时使用 `app\ClaudeZH.exe --legacy`。

---

## 八、避坑红线

1. **严禁在 WSL 里装中文字体或 Linux 中文输入法**：会污染 Canvas 字体指纹；打中文留在 Windows 侧。
2. **严禁对美区专用 WSL 开启国内直连分流**：必须 100% 锁死同一美国固定 IPS；仅宿主机做日常分流。
3. **严禁在美区 WSL Chrome 登录国内网站**（QQ 邮箱、国内网盘等）：验证码请用 Windows 宿主机浏览器。
4. **严禁给官方 `claude-desktop` 传 `--remote-debugging-port`**，也不要用带调试端口的 Chrome 登录 `claude.ai`。
5. **严禁修改官方 `.asar` 或安装自签 MITM 根证书抓包改包**：会破坏客户端完整性/TLS 指纹。
6. **严禁把 Linux Chrome UA 伪装成 Windows 刷分**：UA 与 Client Hints/字体/图形栈矛盾属于高危特征。
7. **严禁同一 Claude 账号在宿主机与 WSL 双出口混用**：OAuth 登录也在同一美国固定 IPS 浏览器完成。
8. **严禁用 `powershell.exe` 轮询剪贴板或跨 WSL 文件 I/O 传剪贴板**：用 Win32 事件 + 内存 TCP SSE。
9. **严禁在 WSLg `DISPLAY=:0` 对 `xdotool` 用 `--window` / `--sync`**：用独立 `:99` + XTest。
10. **严禁用 `mountFsTab=false` 做隔离**：会连带阻断 `\\wsl.localhost` 共享；用 `[automount] enabled=false` + `mountFsTab=true`。
11. **不要在 16GB 宿主机把 WSL `memory` 顶到 8–10GB，也不要开 `sparseVhd=true`**：前者挤压 Windows，后者有数据损坏风险；改 `.wslconfig` 必须 `wsl --shutdown`。
12. **公开分享或提交仓库前脱敏**：清空 `config.json` 密钥、`/etc/mihomo/config.yaml` 的 IPS 地址与账密，不提交个人路径与聊天缓存。

---

## 九、旧版兼容与相关文档

- **`AGENT对接手册.md`**：旧版桌面桥的 `claude-us` CLI、OpenAI 兼容 `/v1`、REST 与标准 MCP Server 完整用法（`18765`）。
- **`MCP-Chrome-WSL接入.md`**：`chrome-devtools-mcp` 接入 WSL 美区 Chrome 9333 的配置、点名方式与排障。
- **`WSL备份与克隆为第二台独立机.md`**：导出/还原 WSL 镜像、生成本机新身份（hostname / machine-id / keyring / Chrome profile）与 `.wslconfig` 提醒。
- **`config.example.json`**：翻译渠道、LLM 供应商、OCR、旧版 UI 状态完整模板。
- **`docs/plans/2026-12-26-v2.0-react-kettu-workbench.md`**：v2.0 架构探索与落地设计记录（历史计划文档，当前行为以本 README 为准）。
- **WSL 侧脚本**：`wsl-scripts/` 保存 `start-claude-vnc.sh`、`x99-control.py`、`x99-clip-watch.py`、`x99-grab-chat.py` 等，`/api/env-init` 经 stdin 部署到 WSL `/usr/local/bin/`。