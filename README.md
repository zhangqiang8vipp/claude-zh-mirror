# Claude ZH — 纯美区 WSL2 隔离 + 后台虚拟屏全自动中文镜像完整实战指南

> 当前版本：**v1.9.16（桌面版最终稳定归档）**（v1.9.16：新增回复获取关闭模式 `replyMode=off` 并停用自动同步；修复 WSL 桌面重复启动 Claude 导致窗口切换被抢回焦点。WSL Chrome 通过 WSLg `/dev/dxg` + Mesa D3D12 使用 Windows 真实 GPU：启动环境加 `MESA_LOADER_DRIVER_OVERRIDE=d3d12 GALLIUM_DRIVER=d3d12 LIBGL_ALWAYS_SOFTWARE=0` 并自动识别 `MESA_D3D12_DEFAULT_ADAPTER_NAME`（NVIDIA/AMD/Intel，优先独显；可用 `MIRROR_WSL_GPU_ADAPTER` 覆盖），WebGL 渲染器从 `Mesa llvmpipe` 变为 `ANGLE (Microsoft Corporation, D3D12 (NVIDIA GeForce RTX 5060 Laptop GPU), OpenGL 4.6)`；WebGPU 仍不启用 SwiftShader，保持不可用）。v1.9.13：回退 v1.9.12 的 WebGPU 启用（仅能拿到 `google/swiftshader` 软件适配器，比不支持更像虚拟机/无头环境）。v1.9.11：补齐 Ubuntu 桌面常见字体基线 fonts-noto-core / fonts-ubuntu / fonts-cantarell / fonts-freefont-ttf，严格保持中文字体为 0。v1.9.10：WSL 安装 Noto Color Emoji + speech-dispatcher/espeak-ng；Chrome 统一使用 `chrome-cdp` 单一资料目录；环境体检浏览器项同步检查 WebGL/语音，并保留 12 项出口/TLS/DNS/IPv6/WebRTC 体检。

> 一套在 Windows 上零污染隔离运行 **Claude Desktop（Linux 官方版）+ Claude Code CLI + 美区 Chrome**，并通过 **后台独立虚拟屏（`Xvnc :99`）+ 贝塞尔拟人键鼠 + 纯内存 SSE + 双轨智能翻译** 实现“全程微软拼音打中文、后台无感美式英文敲入、Claude 回复完自动拟人点复制、右侧 0.5 秒出 Claude 官方深色中文排版”的完整开源方案。

> **v2.0 React 中文工作台（分支 `v2.0-react-workbench`）**：借鉴 Kettu 的暖色桌面工作台外观，但 WSL 保持纯干净——不安装 Kettu daemon/`kettu.service`、不在 WSL 装任何 SDK 包或新增服务；Windows 桌面壳（`desktop-shell/Program.cs`）默认在 `127.0.0.1:18780` 启动 `v2/server/index.mjs`，由 Windows 本地 Node 服务运行官方 `@anthropic-ai/claude-agent-sdk`，通过其官方 `spawnClaudeCodeProcess` 钩子经 `wsl.exe` 启动原版 Claude Code CLI，翻译和会话状态都在 Windows 侧完成，Inspector 只读访问 `\\wsl.localhost\claude\...` 并支持选择任意允许的 WSL 目录与 5.5/5.6 完整模型清单；官方 SDK 全能力已接入：Options 全量校验透传（高级配置 JSON）、`canUseTool` 消息内权限审批卡（允许/修改参数允许/本会话始终允许/拒绝）、7 个只读元数据探测 + 25 个 Query 控制方法（含空闲延迟控制与活跃轮次实时控制）、Hooks 观察器、扩展 SDKMessage/任务/Hook/工具进度事件 telemetry 落盘，以及侧栏底部 SDK 控制台入口（Blocks 图标，能力概览 / 高级配置 / 实时控制）；v2 还用开源组件统一接入：xterm.js + node-pty 应用内 WSL 终端（顶栏终端按钮 / Ctrl `，独立 PowerShell 窗口兜底）、`@headless-tree/react` 异步 WSL 文件树与文件夹选择器、`react-diff-viewer-continued` 对话内 Write/Edit/MultiEdit 行级 diff、`react-resizable-panels` 可拖拽会话/检查器/底部终端布局、`cmdk` 命令面板（Ctrl K）与 `sonner` 通知；模型菜单接入原版 Claude Code 的 **Fast mode**（lucide `Zap` 图标 + 标题 + 开关，蓝色开启态，按 SDK `supportedModels()` 实时判定模型是否支持；始终显示，当前模型不支持时为禁用态并提示切换 Fable 5.2 / Opus 5.5 等支持模型；经 SDK `settings.fastMode` 透传）与 **Ultracode** 开关（lucide `Workflow` 图标 + 标题 + 开关，紫色开启态，经 SDK `settings.ultracode` 透传），触发按钮和会话卡片同步显示对应图标；会话列表卡片简化为「Claude Code 彩色 SVG 图标（来自开源库 `@lobehub/icons-static-svg`）+ 会话标题 + 时间」，运行/错误状态以图标角标提示；未发送第一条消息的空白草稿会话不计入侧栏列表和数量，首次发言后才进入会话列表；侧栏字体层级调整为文件夹标签小于会话标题（10.5px / 13px）；模型/权限选择器、设置、文件夹、SDK 控制台、命令面板与删除确认弹窗统一精修层次、圆角、描边和过渡动效，原生 `window.confirm` 已替换为应用内确认弹窗；输入框输入 `/` 弹出实时 `supportedCommands()` 斜杠命令面板（67 条，图标来自 `lucide-react`，↑↓ 选择、Enter / Tab 补全、Esc 关闭、可刷新，带参数时只翻译中文参数并保留命令名）；模型/权限浮层和文件夹选择器支持直接键盘输入搜索，搜索结果实时高亮并自动居中，搜索状态下可用 ↑↓ 在结果间跳转、Enter 确认/定位、Esc 清除搜索；文件夹搜索经 `/api/files/folders/search` 以有界广度优先方式检索 WSL 目录（支持 `/` 与 `~` 短路径提示）。开发构建：`pnpm --dir v2 install` → `pnpm --dir v2 build` → `dotnet publish desktop-shell\ClaudeZH.csproj -c Release -o app`；运行 `app\ClaudeZH.exe`（旧版回退：`app\ClaudeZH.exe --legacy` 或托盘“切回旧版工作台”；直调 CLI 回退：环境变量 `CLAUDE_ZH_PROTOCOL=stream-json`）。另已打通：SDK 文件检查点与 `rewindFiles` 回滚（消息 footer 的“回滚改动”先 dry-run 预览再确认回滚，并显示已回滚文件数徽标）、流式增量翻译（按稳定 Markdown 段落推送 `translation.delta`，未闭合代码围栏自动留到后续）、官方 SDK 本地会话管理导出（SDK 控制台“CLI 会话”tab：用量统计、列表/详情/消息、分叉、重命名、标签、归档/取消归档、删除；worker 通过 `CLAUDE_CONFIG_DIR` 指向 WSL `~/.claude` 并清理 UNC 半删除残留）、`tool_result.structuredPatch` 归一化与 `ToolCard` 官方 patch 视图、工作区只读 `git diff`（`GET /api/files/git-diff` + Inspector“文件 / Git 改动”面板）、消息数超过 40 的 `@tanstack/react-virtual` 虚拟滚动，以及 Settings/SDK/Terminal/CommandPalette/MarkdownView 按需分包（首包不再预加载 Markdown/Mermaid/Terminal）；工作区文件写入按需求保持不接入。架构细节见 `docs/plans/2026-12-26-v2.0-react-kettu-workbench.md` 第 7、9 节。

---

## 一、实测效果与硬件/资源门槛

### 1. 真机实测环境评分
| 检测站 | 实测结果 | 关键亮点 |
| :--- | :--- | :--- |
| **`fuck-claude.com`** | **`3 / 100`（Low risk，相当于 97 分）** | 时区、语言、0 中文字体、Locale、偏移、浏览器、设备 7 大核心项全 `+0`（仅 Linux OS 固有 `+3`），终端代理环境变量全空 |
| **`whoer.net`** | **IP 质量 `100%`** | DNS 100% 美国无泄露、WebRTC 无泄露、无黑名单、无代理特征 |
| **`ping0.cc`** | **原生 IP · 风控 `20%`（纯净）** | 共享人数 `1-10`、AI 应用 4 星推荐 |

### 2. 硬件与资源实测占用（真机实测）
| 资源项 | 实测占用 | 推荐配置 |
| :--- | :--- | :--- |
| **磁盘空间** | WSL 内部已用 **`4.9 GB`**，`ext4.vhdx` 镜像 **`5.82 GB`** | 目标盘预留 **10–15 GB**（**切勿装在快满的 C 盘**，建议装在 `D:\dev\wsl\claude`） |
| **内存占用** | 整套满血运行（WSL2 + `mihomo` + `Xvnc :99` + `noVNC` + `Claude Desktop`）实测 **`~1.2 GB`（1196 MB）**；Windows 侧 `server.js` + `clip-watch.exe` 约 **`60 MB`** | 宿主机 **16 GB 及以上内存**即可完全无感流畅运行 |
| **CPU 占用** | 平时待机接近 **`0%`**（剪贴板全走 Win32 内核事件 + 内存 TCP SSE，零轮询进程） | 任意支持 WSL2 虚拟化的现代 x64 CPU |
| **前置条件** | Windows 10/11（WSL 2.4+ / 3.0）、1 个干净的**美国固定静态 ISP（SOCKS5）**、宿主机代理客户端（如 Clash Verge 用于中转加速固定 IPS）、Node.js 22 | 国内免费翻译推荐：小牛翻译（20万/天免费）+ 百度翻译（100万/月免费）；美式改写推荐：Groq 或本地 OpenAI 兼容网关 |

---

## 二、从零搭建纯美区 WSL 镜像（完整清单）

### 1. 新建独立 Ubuntu 24.04 WSL 镜像（装到非系统盘）
```powershell
New-Item -ItemType Directory -Force -Path D:\dev\wsl\claude
wsl --install Ubuntu-24.04 --name claude --location D:\dev\wsl\claude --no-launch
```

### 2. 初始化纯美区系统指纹（非 root 用户 + 锁定美东时区 + 0 中文字体 + 禁 IPv6）
- 创建普通用户 `claude`（免密 sudo，Electron / Chrome 必须用非 root 运行）；
- `/etc/wsl.conf` 开启 `systemd=true`、`default=claude`、`generateResolvConf=false`（防止 WSL 自动写入宿主机国内 DNS）；
- 安装 `tzdata`，锁定为与美国固定 IPS 所在城市一致的时区（例如纽约 `America/New_York`），并建一个 `us-timezone.service` 防止 WSL 重启时被宿主机同步回北京时间；
- 生成并锁定 `LANG=en_US.UTF-8`、`LC_ALL=en_US.UTF-8`；
- 只装基础英文字体（`fonts-liberation`、`fonts-dejavu-core`），**严禁安装任何中文字体**；
- `/etc/sysctl.d/99-disable-ipv6.conf` 全面禁用 IPv6（防 IPv4 在美国、IPv6 暴露本地运营商）。

### 3. 配置 `mihomo`（Clash Meta）透明代理（100% 锁死唯一美国固定 IPS）
- 在 WSL 内安装 `mihomo` 并注册为 `systemd` 开机自启服务（`/etc/mihomo/config.yaml`）：
  - **仅配置唯一出口节点 `US-IPS`**（你的美国固定 SOCKS5）；
  - **TUN 模式透明接管所有流量**（`fake-ip-range` 使用 `198.19.0.1/16`，与宿主机 Clash Verge 的 `198.18.0.1/16` 错开防冲突）；
  - **规则极简锁死**：私有局域网 `DIRECT` → 非 DNS 的 UDP 全部 `REJECT`（彻底消灭 WebRTC 公网 IP 泄露）→ `MATCH,US-IPS`（**不做国内分流**，让整个 WSL 100% 表现得像一台放在纽约的纯美国机器）；
  - **DNS**：`tun.dns-hijack` 劫持 53 端口，全部走 `https://1.1.1.1/dns-query#US-IPS`；
  - **中转加速技巧**：如果直连美国固定 IPS 不通或慢，宿主机 Clash Verge 开启 TUN 并将该固定 IPS 的 IP 定向走你最快的美国/专线节点中转（实测经美西节点中转到纽约延迟 ~310ms，峰值下载 3 MB/s）。

### 4. WSL 内必装软件清单
| 类别 | 组件 | 作用 |
| :--- | :--- | :--- |
| **运行环境** | `Node.js 22 LTS`、`python3-pil`、`python3-numpy` | 运行 CLI、虚拟屏控制、纯内存截帧匹配 |
| **Claude 全家桶** | `@anthropic-ai/claude-code`、`claude-desktop`（Anthropic 官方 Ubuntu APT 源） | 官方命令行 + 官方 Linux 桌面版 |
| **密钥加密** | `gnome-keyring` + `/usr/local/bin/claude-desktop` 包装脚本 | 自动解锁钥匙串并传 `--password-store=gnome-libsecret` |
| **浏览器与自动化** | `google-chrome-stable`、`playwright` | 美区环境检测与网页自动化 |
| **后台虚拟屏** | `tigervnc-standalone-server`、`openbox`、`novnc`、`websockify`、`xdotool`、`xclip` | 跑独立后台 `DISPLAY=:99`（`1600×900`）、内嵌网页实时画面、完全不抢 Windows 键鼠 |

---

## 三、全自动闭环与源码清单（100% 明文，零黑盒）

### 工作流闭环（全程只打中文按回车，手不离键盘）
1. 你在右侧 **`Claude ZH`** 暖白窗口底部用**微软拼音打中文**按 `Enter`；
2. **中 → 英（发给 Claude）**：优先 **4 家大模型渠道按“家”轮询**（一家挂了直接跳下一家，不在同一家内死磕）+ **美式母语工程师提示词** + **代码层概率控制的自然微瑕疵**（绝不拼错代码/路径/命令），全部失败自动降级免费机翻；
3. **后台无感拟人敲入**：WSL 常驻服务 `x99-control.py`（`127.0.0.1:18767`）用 `libX11 + libXtst(XTEST)` 直接在隔离屏 `DISPLAY=:99` 注入输入（不再每次 `wsl.exe` 冷启动 + `xdotool` 子进程逐键）：鼠标按 **Fitts 定律**估算移动时间（`MT=a+b·log2(D/W+1)`，并对大目标加弹道速度下限）+ **Sigma-Lognormal 非对称速度曲线**（峰值约 38% 行程，σ≈0.40）+ **单侧非对称三次贝塞尔弧线** + **按瞬时速度缩放的手抖** + 距离/目标宽度自适应过冲或轻微落偏校正 + 长距离偶发微停顿，点击带悬停与 45–84ms 按压驻留；键盘按 **对数正态击键间隔（IKI）** + 高频双字母加速 + 同手惩罚/异手连打 + 大小写/符号修正 + 主动/被动节奏波段 + 偶发自纠错误（邻键误触 / 同键双击 / 相邻字母颠倒，带发现与纠正停顿；键程驻留计入 IKI）；失败自动回退旧 `x99-human-type.js`（**Windows 物理鼠键纹丝不动**）；
4. **自动检测回复完结 + 拟人点复制**：`/usr/local/bin/x99-auto-copy.py` 纯内存 `libX11` 截帧监测到 Claude 停止吐字 2.2 秒后，用 `numpy` 多尺度匹配定位最新回复左下角复制按钮（实测命中率 `1.000`），贝塞尔鼠标划过去点一下复制再划回输入框；
5. **纯内存推送 + 极速免费回译**：`/usr/local/bin/x99-clip-watch.py` 通过 XFixes 选区所有者事件检测到复制事件，经 **纯内存 TCP SSE（`127.0.0.1:18766`）** 毫秒推给 Windows `server.js`（零磁盘 I/O，不污染宿主机剪贴板）→ **英 → 中优先 Google 免费翻译，其次微软 Azure（填 key 后启用），再按小牛 → 百度 → 腾讯 → 火山 → MyMemory → 大模型池兜底**→ 右侧按 **Claude 同款暖白 Markdown 排版** 瞬间渲染（代码块高亮、可点击链接、中英对照开关）。

### 源码清单
- **Windows 侧（工作台根目录，当前 `D:\ai\mirror-ui\`）**：
  - `server.js`：纯 Node.js 22 后端（零第三方依赖），负责 4 家大模型按家轮询、免费机翻容灾链、Markdown 块级批量翻译、内存 SSE 桥接、会话缓存/翻译持久化与内部缩放接口；
  - `agent-bridge.js` / `x99-control-client.js`：Agent 串行调度与 WSL 常驻拟人控制服务客户端（daemon 不可用时自动回退）；
  - `partial-translate.js`：规则级局部提取与原位拼接翻译；
  - `public/index.html`：Claude 同款 `#FAF9F5` 暖白前端，支持右侧会话列表/历史切换、noVNC 可拖拽分屏、左右/互换/上下 3 布局、`🔍+ / 🔍-` 内部矢量缩放、`A+ / A-` 阅读字号、内置「⚙️ 密钥」弹窗；
  - `desktop-shell/Program.cs` + `XingyuViewer.cs` → `app/ClaudeZH.exe`：原生 WebView2 桌面壳（三屏自适应、托盘、全局快捷键、环境体检；内置 XINGYU View :99 交互窗口，主界面 🪟 或 `ClaudeZH.exe --viewer` 同进程秒开，`app/` 为构建产物不入库）；
  - `ClipWatch.cs` → `clip-watch.exe`（约 12 KB）：0% CPU Win32 `WM_CLIPBOARDUPDATE` + `GetForegroundWindow` 仅监听 WSL 来源 + 全局 `Alt+R` 强翻；
  - `TypeClaude.cs` → `type-claude.exe`（约 10.5 KB）：前台 WSLg 模式备用拟人打字器（带前台焦点安全锁）；
  - `ocr-tool/ocr_rapid.py` + `ocr-tool/.venv`：RapidOCR（PP-OCRv6 ONNX）离线识别与段落/长图切片重建，`.venv` 不入库；
  - `tests/test_x99_human.py`：拟人核心与常驻服务回归测试（15 项，约 0.6 秒，不操作真实 `:99` 窗口）；
  - `public/icon.svg` / `claude-zh.ico`：暖陶色 Claude 星芒 + 右下角 `ZH` 徽标；
  - `config.json`：渠道池与翻译密钥配置（热加载）；
  - `启动-Claude中文镜像.bat`：使用 `%~dp0` 相对路径启动原生 WebView2 桌面壳 `app\ClaudeZH.exe`。
- **WSL 侧（`wsl -d claude`）**：
  - `/etc/mihomo/config.yaml`
  - `/usr/local/bin/start-claude-vnc.sh`
  - `/usr/local/bin/claude-desktop`
  - `/usr/local/bin/x99-human-type.js`（旧版一次性格键脚本，作为 daemon 不可用时的回退）
  - `/usr/local/bin/x99_human_core.py`（研究型拟人输入核心：Fitts 定律 + Sigma-Lognormal 轨迹 + 校正子运动 + 对数正态击键动力学，直接 XTEST 注入）
  - `/usr/local/bin/x99-control.py`（常驻 `127.0.0.1:18767` 控制服务：`/health` `/status` `/select` `/new` `/type`，免 wsl.exe 冷启动）
  - `/usr/local/bin/x99-clip-watch.py`（XFixes 选区监听，经内存 SSE 推送复制内容到 Windows）
  - `/usr/local/bin/x99-auto-copy.py`
  - `/usr/local/bin/x99-grab-chat.py`（长截图 + 只裁最新回复正文）
  - `/usr/local/bin/x99-session.py`（CLI 包装，复用 `x99_human_core.py` 的拟人点击/搜索切换）
  - `/usr/local/bin/x99-a11y.py`（WSL 内通过 Linux AT-SPI 无障碍树读取真实窗口的会话列表与完整消息，零额外 claude.ai 请求、不依赖 OCR/剪贴板）
  - `/usr/local/bin/claude-web-api.py`（仅用其 `local` 子命令读取桌面/服务/免费额度本地状态；已不再用其 snapshot/messages 调 claude.ai 接口）

---

## 四、给 AI 的提示词模板（可直接抄去复刻！）

### 模板 1：让 AI 帮你从零一键复刻整套环境（发给 Antigravity / Claude Code / Codex）
```text
帮我在 Windows 上搭建一套完整的「纯美区 WSL2 隔离 + 后台虚拟屏全自动 Claude 中文镜像」环境，硬要求如下：

1. 新建独立 Ubuntu 24.04 WSL 镜像（名为 claude，安装到 D:\dev\wsl\claude，不要装 C 盘）：
   - 创建普通用户 claude（免密 sudo），开启 systemd=true、generateResolvConf=false；
   - 锁定与我美国固定 IPS 城市一致的时区（用 tzdata + systemd 开机锁定防 WSL 覆写）、LANG=en_US.UTF-8；
   - 严禁安装任何中文字体或 Linux 中文输入法，全面禁用 IPv6；
   - 在 WSL 内安装 mihomo（systemd 自启 + TUN 模式，fake-ip 段用 198.19.0.1/16 避开宿主机 Clash），仅配置我提供的唯一美国固定 SOCKS5 IPS，拦截非 DNS 的 UDP（防 WebRTC 泄露），所有流量 100% 走美国固定 IPS（不做国内分流），DNS 走美区 DoH。

2. 在 WSL 内安装：
   - Node.js 22 LTS、@anthropic-ai/claude-code、官方 APT 源的 claude-desktop（配 gnome-keyring + --password-store=gnome-libsecret 包装脚本）、Google Chrome、Playwright；
   - 后台虚拟屏套件：tigervnc-standalone-server、openbox（配置窗口无边框最大化）、novnc、websockify（127.0.0.1:6080）、xdotool、xclip、python3-pil、python3-numpy；
   - 将 claude-desktop 运行在独立后台屏 DISPLAY=:99（1600x900，加 --disable-gpu），使其与 Windows 物理键鼠 100% 隔离。

3. 在 Windows 侧用纯 Node.js（零第三方 npm 依赖）+ 原生 HTML/CSS + 轻量 Win32 C# 搭建 Claude ZH 镜像工作台（端口 18765）：
   - 左侧内嵌 noVNC (:99) 实时画面，支持拖拽分割条、左右/互换/上下 3 种布局切换、Claude 内部矢量缩放（Ctrl+=/Ctrl+-）；右侧复刻 Claude 暖白 Markdown 排版，支持字号缩放、中英对照、代码块高亮、可点击链接和密钥配置弹窗；回复中的链接可在设置里选择「系统默认浏览器」或「应用内 WebView 浏览器」；
   - 中→英（发给 Claude）：优先多厂商大模型池按“家”轮询（一家失败直接跳下一家），使用美式工程师母语提示词 + 代码层概率控制的自然微瑕疵；通过 :99 后台贝塞尔曲线鼠标划入点击 + 美式盲打快慢节奏 + 偶尔邻键退格自纠敲入发送，不抢 Windows 前台焦点；
   - 自动复制与英→中：发送后后台纯内存 libX11 截帧监测回复结束，用 numpy 模板匹配定位最新回复左下角复制按钮并拟人点击；:99 剪贴板通过 XFixes 选区事件 + 纯内存 TCP SSE (127.0.0.1:18766) 推送给 Windows（零磁盘 I/O，不污染宿主机剪贴板），优先走 Google 免费通道，其次微软 Azure、小牛/百度/腾讯/火山，最后由大模型池兜底；
   - 用 Win32 C# 编译 0% CPU 事件剪贴板监听器（WM_CLIPBOARDUPDATE + 前台进程过滤默认仅 WSL + 全局 Alt+R 强翻），并生成带 Claude+ZH 图标的桌面快捷方式。

我的美国固定 IPS 是：<填你的 IP:端口:账号:密码>
我的免费翻译/大模型 Key 是：<填你的 Key>
```

### 模板 2：美式工程师母语改写 + 受控真人微瑕疵 System Prompt
```text
Rewrite the user's Chinese message into 100% authentic, natural American English—exactly how a native US software engineer in New York or San Francisco chats with Claude.

Core Style Rules:
1. Think from first principles in US English; NEVER translate word-for-word or mirror Chinese topic-comment syntax.
2. Match length and casualness to the input: if the Chinese is a short casual follow-up (e.g. "不行，还是报错" or "换个思路"), keep the English equally short and punchy (e.g. "Nope, still throwing an error." or "Let's try another angle.").
3. Drop stiff/over-polite Chinglish openers ("Please help me to...", "I want to ask you...", "Can you kindly...", "Please give me some suggestions about..."). Use natural US openers ("Can you spin up...", "What's the cleanest way to...", "Walk me through...", "How do I...", "Let's fix...").
4. Use natural American contractions (I'm, don't, can't, won't, it's, let's, what's) and US spelling (optimize, behavior, color, analyze, canceled).
5. Avoid both Chinglish and robotic AI-slop ("delve into", "utilize", "in terms of", "it is worth noting", "carry out", "bring about"). Prefer plain, direct American verbs (use, fix, tweak, figure out, break down, tighten up, handle).
6. Keep all code snippets, error messages, CLI flags, file paths, product names, and URLs 100% verbatim.
7. [代码层按概率动态注入]：约 72% 正常干净；约 16% 美式随手快打（短句小写开头/省句号/自然用 gonna, btw, rn）；约 12%（长句）最多允许 1 个普通非技术词的真实顺手拼写小失误（如 becuase / definately / seperate / dont），严禁拼错代码、路径或命令。
8. Output ONLY the final English message. No quotes, no explanations, no extra commentary.
```

---

## 五、血泪避坑清单（一定要避免的 10 件事！）

1. **严禁在 WSL 里装中文字体或 Linux 中文输入法（`fcitx5` 等）**
   - 一旦装了中文字体，`fuck-claude.com` / `ping0.cc` 的 Canvas 字体探测会直接扫出 CJK 字体并大幅扣分。打中文一律留在 Windows 侧用微软拼音。
2. **严禁对美区专用 WSL 开启“国内直连分流”**
   - 像 `checkcc.org` 这类检测站会故意请求国内 IP 查询接口来抓分流代理；WSL 专用镜像必须 100% 全局锁死同一个美国固定 IPS（仅宿主机自己做日常分流）。
3. **严禁在专用美区 WSL Chrome 里登录国内网站（如 QQ 邮箱、国内网盘）**
   - 收验证码请直接在 Windows 宿主机浏览器收，不要污染美区浏览器的 Cookie 和历史记录。
4. **严禁给官方 `claude-desktop` 传 `--remote-debugging-port`，也不要用带调试端口的 Chrome 登录 `claude.ai`**
   - 官方 Linux `claude-desktop` 检测到调试开关会直接拒绝启动；`claude.ai` 登录页也会拦截挂着 CDP 调试端口的 Chrome。
5. **严禁修改官方 `.asar` 汉化包或装自签 MITM 根证书抓包改包**
   - 会破坏 TLS 指纹或客户端完整性校验，极易触发账号风控。
6. **严禁把 Linux Chrome 的 `User-Agent` 伪装成 Windows 去刷 `fuck-claude.com` 的最后 3 分**
   - 伪造 UA 会导致 `User-Agent` 与底层 `Client Hints`、字体、图形栈、TCP 栈矛盾，在真实风控里属于高危作弊特征。老老实实做一名真实的美国 Ubuntu 开发者（`3/100`）最安全。
7. **严禁同一个 Claude 账号在宿主机和 WSL 之间双出口混用**
   - 首次 CLI `claude login` 弹出的 OAuth 链接，务必在走同一个美国固定 IPS 的浏览器里完成，杜绝同账号瞬间跨国 IP 跳变。
8. **严禁用 `powershell.exe` 定时轮询剪贴板或用文件 I/O 跨 WSL 传剪贴板**
   - 每秒拉起多次 PowerShell 会让电脑明显卡顿；跨 `/mnt/d` 9P 文件 I/O 也有延迟。正确姿势是 **Win32 `WM_CLIPBOARDUPDATE` 内核事件 + 本机内存 TCP SSE**。
9. **严禁在 WSLg `DISPLAY=:0` 里对 `xdotool` 使用 `--window` 或 `--sync`**
   - Electron/Chromium 会忽略 `--window` 发出的合成事件（`XSendEvent`），而 `--sync` 在 WSLg 下会死等焦点卡死；改用独立虚拟屏 `DISPLAY=:99` + XTest 彻底根治。
10. **开源/发帖分享前务必脱敏！**
    - 清空 `config.json` 中所有 API Key / SecretKey，清空 `/etc/mihomo/config.yaml` 中固定 IPS 的服务器地址与账密，切勿原样打包上传！

---

## 六、Windows Agent 对接指南（`claude-us` CLI / OpenAI 接口 / MCP）

> 完整工作原理（如何自动等回复并从 `:99` 原样拿回、多轮对话控制）及 PowerShell / Python / OpenAI SDK / Agent 提示词 / REST / MCP 全套实战示例，请直接查阅独立文档：[**AGENT对接手册.md**](./AGENT对接手册.md)（命令行也可随时执行 `claude-us --help` 查看用法）。

本机 Windows 内的其他 Agent 或终端脚本可直接把美区 `:99` Claude Desktop 当成串行排队的「高智商纯美外脑」调用，内置**规则级局部提取 + 原位拼接**：

- **纯英文（含全角中文标点自动洗白）**：`0` 次翻译 API 调用，原样直通；
- **大段英文/代码混夹中文注释或单句**：只抠出中文注释与含中文整句分别走免费机翻与最小化改写，其余 95%+ 英文与代码结构不动；
- **回传零回译**：默认原样返回 Claude 英文 Markdown，Agent 直接消费。

### 1. CLI 命令行（推荐给 Windows Agent 直接执行）

已内置启动器 [cli/claude-us.js](./cli/claude-us.js) 与 `claude-us.cmd`。本机另在 `D:\dev\tools\bin\claude-us.cmd` 放了一个包装器（该目录在用户 PATH 中），任意终端直接敲 `claude-us` 即可；工作台搬家后需同步改这一行里的路径。

```powershell
# 直接提问（纯英文 0 API 调用）
claude-us "Reply concisely: how does MVCC prevent read locks?"

# 附带本地代码文件 + 新开对话（仅局部翻译其中的中文注释）
claude-us -n -f src/app.js "Review this file for concurrency bugs"

# 管道传入 diff / 日志
git diff | claude-us "Summarize risks in this diff"

# 测试规则级局部翻译拼接与 API 节省率（不发送）
claude-us --dry-run --json "Explain MVCC（PostgreSQL），keep it brief！"

# 查看 Claude 在线状态 / 桌面 / 服务 / 额度与当前会话
claude-us --status

# 列出 Claude 会话（* 为真实 :99 窗口当前会话），支持标题、uuid 前缀、#序号
claude-us --list-sessions

# 仅切换真实 Claude Desktop 窗口到指定会话（模拟人点击 :99 侧栏；不在前 5 条时走 Ctrl+K 搜索）
claude-us --select "U.S. domestic"
claude-us --select 5

# 指定会话再提问（-s/--session，不能与 -n 同用）
claude-us -s "C++20 routing solver" "Continue from section 3 only"
```

### 2. OpenAI 兼容 HTTP 接口（`http://127.0.0.1:18765/v1`）

- 支持 `GET /v1/models` 与 `POST /v1/chat/completions`（流式与非流式均支持）。
- 模型名填 `claude-desktop-us`（复用上下文）或 `claude-desktop-us-new`（自动 `Ctrl+N` 新开对话）。
- 可选 `session` 字段（uuid / 标题子串 / `#序号` / 数字序号）：请求前先切换真实 :99 Claude 窗口到该会话，例如 `{"model":"claude-desktop-us","session":"U.S. domestic","messages":[...]}`；与 `new_chat:true` 互斥。
- 会话与在线状态接口：`GET /api/sessions`、`POST /api/sessions/select`、`GET /api/sessions/:uuid/messages`、`POST /api/translate-blocks`。

### 3. 标准 MCP Server 配置（[cli/mcp-server.js](./cli/mcp-server.js)）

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

> 工作台内部已全部按相对路径定位（`server.js` 用 `__dirname`，WSL 侧经 `wslpath` 换算），整个目录可任意搬迁；上面 `<工作台根目录>` 换成实际目录即可，当前为 `D:\ai\mirror-ui`。

---

## 七、Windows 本机访问 WSL 美区 Chrome CDP（127.0.0.1:9333）

WSL 里的 Chrome 调试端口统一为 `9333`（不再使用 `9222`）。`server.js` 在体检弹窗点击「🔧 开 9333」（以及「🔍 测纯净度」走 9333 路径）时会自动完成映射：

1. **WSL 侧**：Chrome 监听 `127.0.0.1:9333`；NAT 模式下由 `socat` 只在 `<WSL_IP>:9333` 上转发到 `127.0.0.1:9333`（同端口，不再出现 9222 → 9333 两套端口）；
2. **Windows 侧**：
   - `.wslconfig` 为 `networkingMode=mirrored` 时，WSL 的 `127.0.0.1:9333` 直接共享到 Windows `127.0.0.1:9333`，**不需要 socat / portproxy**；
   - NAT 模式下自动写入 `netsh interface portproxy`：`127.0.0.1:9333 → <WSL_IP>:9333`。

- **9333 被 Windows 本机 Chrome 占用时的自动避让**：mirrored 模式下 WSL 与 Windows 共用 `127.0.0.1`。如果 Windows 上已有别的 Chrome 监听 `9333`，WSL Chrome 会自动避让到 `19333`，socat 同步改指 `19333`，Windows 侧入口仍是 `http://127.0.0.1:9333`。关掉那个 Windows Chrome 后，下次重启 WSL Chrome 会回到 `9333`。
- 固定用 `9333` 是因为 Windows 的 WinNAT/Hyper-V 保留端口区间常包含 `9224–9323`，在 Windows 侧绑定这些端口会报 `WinError 10013`。
- `server.js` 启动时也会预检一次；env-check 第 11 项（CDP 调试桥）和点击「🔧 开 9333」都会做幂等自检/自愈（socat 绑定地址或目标不对会自动重启，且带串行锁避免并发重复拉起）。

**冷启动重试**：应用启动后 1.5 秒触发首次建桥。若此时 WSL 还在冷启动（拿不到 WSL IP、或 socat 尚未就绪），会自动每隔 3 秒重试一次，最多 8 次（约 24 秒窗口）；全部失败才在控制台打印 `[cdp-bridge] not ready after retries: <原因>`，不影响主界面使用，手动点「🔧 开 9333」仍可随时补齐。成功时打印 `[cdp-bridge] Windows http://127.0.0.1:9333 -> WSL Chrome 9333 (<方式>) ready`。

验证方式：

```powershell
curl http://127.0.0.1:9333/json/version
```

返回 WSL 内 Chrome 的 CDP 版本 JSON 即可；本地 CDP 脚本 / MCP 可直接连 `http://127.0.0.1:9333`。注意：这个带 `--remote-debugging-port` 的 Chrome 只用于本地调试/自动化，**不要用它登录 `claude.ai`**。

### 统一资料目录与自然度增强（v1.9.10）

- **单一 profile**：无论 9333 调试模式还是普通模式都使用 `/home/claude/.config/chrome-cdp`。9333 已在运行时点普通模式会直接复用当前实例开新标签（`reusedCdp: true`）；9333 未运行时以同一 profile、不带调试端口启动，避免同 profile 双开冲突与「新 profile 无登录态」。
- **统一启动参数**：`--lang=en-US --accept-lang=en-US,en --disable-quic --use-gl=angle --use-angle=gl --ignore-gpu-blocklist --enable-unsafe-swiftshader --no-first-run --no-default-browser-check`。v1.9.14 起 WSL Chrome 启动环境显式设置 `MESA_LOADER_DRIVER_OVERRIDE=d3d12 GALLIUM_DRIVER=d3d12 LIBGL_ALWAYS_SOFTWARE=0`，并由 `server.js` 自动识别 `MESA_D3D12_DEFAULT_ADAPTER_NAME`（NVIDIA/AMD/Intel，优先独显；也可用 `MIRROR_WSL_GPU_ADAPTER` 手动指定，留空则由 Mesa 自选适配器），经 WSLg `/dev/dxg` 走 Mesa D3D12：实测 WebGL/WebGL2 渲染器为 `ANGLE (Microsoft Corporation, D3D12 (NVIDIA GeForce RTX 5060 Laptop GPU), OpenGL 4.6)`，不再是 `Mesa llvmpipe` 软件渲染。
- **WebGPU（结论：不启用软件适配器）**：启用 `--enable-unsafe-webgpu --enable-features=Vulkan` 虽可让 `requestAdapter()` 返回适配器，但 Chrome Linux 的 WebGPU/Dawn 只走 Vulkan，而本 WSL 没有可用的 Vulkan 硬件 ICD（Mesa Dozen 未提供），只能落到 Chrome 自带 `vendor=google / architecture=swiftshader`；已试 lavapipe（`VK_ICD_FILENAMES`）、`--use-vulkan=native`、`--use-webgpu-adapter=vulkan`、`--force-webgpu-adapter=vulkan`、`--use-webgpu-adapter=d3d12` 等均无法拿到真实 GPU 适配器。`google/swiftshader` 是明确的软件/无头适配器标识，因此最终不启用，保持 WebGPU 不可用；WebGL 已经可以通过 Mesa D3D12 使用真实 GPU，无需靠 SwiftShader 充当 WebGPU。
- **emoji 与语音**：WSL 安装 `fonts-noto-color-emoji`、`speech-dispatcher`、`espeak-ng` 并启用 `speech-dispatcher.socket`；`/api/env-init` 检测缺包会自动 apt 安装并 `fc-cache -f`。Chrome `speechSynthesis.getVoices()` 返回 19 个 Google 语音（首次调用可能需要等 `voiceschanged`，env-check 会最多等 2.5s）。
- **桌面字体基线（v1.9.11）**：补装 `fonts-noto-core`、`fonts-ubuntu`、`fonts-cantarell`、`fonts-freefont-ttf`（`--no-install-recommends`，避免带入 CJK 字体），`fc-list` 字体数由 207 增至 495，`fc-list :lang=zh` 仍为 0；`/api/env-init` 同步纳入缺包自动安装。
- **环境体检第 12 项**：除 Chrome 版本/语言/时区/0 中文字体/WebRTC 外，新增 `WebGL=D3D12 NVIDIA GeForce RTX 5060 Laptop GPU`（或回退时的 `Mesa llvmpipe`）、`WebGPU=不可用`（仅展示状态，不要求可用）与 `语音=N`；`speechVoices === 0` 或 WebGL 不可用均判不通过。
- **已知边界**：语音列表包含 Google 提供的多语言网络语音（含 zh-CN），这是 Chrome Linux 默认行为，未做额外伪装；无中文字体仍为 0。

### 在本机 MCP 客户端里接入 9333（与 9223 同款方式）

`chrome-devtools-mcp` 已按 9223 的命令照抄一份，只把 `--browser-url` 换成 `http://127.0.0.1:9333`：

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

本项目已同步写入：

- Codex：`%USERPROFILE%\.codex\config.toml`（当前机器为 `C:\Users\zhang\.codex\config.toml`，已配置 `[mcp_servers.chrome_wsl_9333]`）
- Claude Code：项目根目录 `.mcp.json`（已配置，打开本项目时自动识别）
- Antigravity（可选）：若使用，在 `%USERPROFILE%\.gemini\antigravity\mcp_config.json` 按上方 JSON 添加 `chrome-wsl-9333`

配置改完后重启对应客户端 / 重载 MCP 即可出现 38 个浏览器工具（`list_pages` / `evaluate_script` / `take_screenshot` / `click` 等），操作的是 WSL 里通过 9333 映射出来的美区 Chrome。

更完整的接入方式、对 AI 的点名口径、速度参考与排障见：[**MCP-Chrome-WSL接入.md**](./MCP-Chrome-WSL接入.md)。

---

## 八、工作台整体搬迁与桌面壳重建

工作台不绑定盘符：`server.js` 的资源全部走 `path.join(__dirname, ...)`，启动脚本用 `%~dp0`，桌面壳 `ClaudeZH.exe` 从自身所在目录（`app\`）向上一级找 `server.js`。`/api/env-init` 通过 stdin 的 tar 流把 `wsl-scripts` 送进 WSL 的 `/tmp/env-init`，不依赖 `/mnt` 挂载。整个目录可以直接移动。

> WSL2 发行版镜像（`ext4.vhdx`）仍在 `D:\dev\wsl\claude`，不随工作台目录搬迁。WSL 已禁用 `/mnt` 自动挂载与 Windows 互操作，只通过 WSL 内部临时目录和标准输入/输出传输文件。

### 1. 搬迁步骤

1. 托盘右键退出 Claude ZH（或结束 `ClaudeZH.exe` 进程）。
2. 把整个工作台目录移到目标位置，目录内不要出现嵌套的同名子目录。
3. 双击 `启动-Claude中文镜像.bat`（内容是 `%~dp0app\ClaudeZH.exe`），或直接运行 `app\ClaudeZH.exe`。
4. 需要重新向 WSL 部署脚本 / systemd 单元时，点体检弹窗的「一键初始化」（`POST /api/env-init`），它会把当前目录下的 `wsl-scripts` 打包后经 stdin 送进 WSL 部署。
5. 仓库外只有两处引用要手动同步：
   - `D:\dev\tools\bin\claude-us.cmd` 里的 `node "<工作台根目录>\cli\claude-us.js"`（包装器在 PATH 目录里，无法相对定位）；
   - 其他 MCP 宿主配置里若填过 `<工作台根目录>\cli\mcp-server.js` 的绝对路径。

### 2. 改了桌面壳源码必须重新编译

`app/` 在 `.gitignore` 中，仓库只存 `desktop-shell/Program.cs` 等源码；改了源码不重新发布，`ClaudeZH.exe` 仍按旧逻辑找目录（典型症状：搬完家窗口空白、`127.0.0.1:18765` 没有监听、WebView2 的 `--user-data-dir` 还指向旧路径）。重建命令：

```powershell
dotnet publish desktop-shell\ClaudeZH.csproj -c Release -o app
```

- .NET 8 SDK（8.0.428）由 mise 装在 `D:\dev\mise\data\dotnet-root`，已写入全局配置 `D:\dev\config\mise.toml`（`dotnet = "8.0.428"`），在终端直接执行 `dotnet publish` 即可；仓库新 clone 后同样要先重建一次 `app/` 才有可执行桌面壳。

### 3. 两条踩坑记录

- `wsl.exe ... bash -lc "<内联命令>"` 里的 `$变量`、`$()` 会被提前展开成空，所以 `env-init` 的部署命令改为在 JS 侧按字面量展开后传入，不依赖 shell 变量（同时修复了此前 systemd 单元静默未部署的问题）。
- `wsl.exe -d claude -- bash -c <脚本>` 经 Windows `execFile` 传参时，脚本里的嵌套双引号/正则反斜杠容易被二次转义导致 `syntax error near unexpected token`；env-check 里的本地巡检、三域 trace、DNS 探测统一改用 `runWslScript()`：脚本在 Node 侧 base64 编码后以 `echo <b64> | base64 -d | bash` 传入，彻底避开 Windows 命令行引号规则。
- 搬迁后验证：`/api/env-check` 应 12/12 通过（第 11 项 CDP 调试桥：统一 9333，NAT 模式自动补 portproxy；第 12 项 WSL Chrome 指纹与 WebRTC：语言 en-US、时区纽约、0 中文字体、无公网泄漏、WebGL 可用、语音列表非空；若 9333 被 Windows 本机 Chrome 占用会提示「已自动避让到 19333」）。
- 清理同 profile 旧 Chrome 时 `pkill -f` 的模式必须以 `/opt/google/chrome/chrome` 开头（如 `^/opt/google/chrome/chrome .*--user-data-dir=/home/claude/.config/chrome-cdp`），不能只写 `user-data-dir=...`，否则会匹配到命令行里同样带该字样的当前 bash 自身，导致启动脚本被自己杀掉。

---

## 九、静默读屏 OCR：两条路还原 Markdown

「👁️ 读取回复」统一先截屏：WSL `x99-grab-chat.py` 抓 :99 对话区 → 自动滚动拼长截图并只裁出最新一条回复正文 → Windows 临时 PNG。界面上的「回复获取方式」是互斥单选（不能同时开启多种）：**默认 `关闭（仅用 SSE 自动同步）`**，也可选 `自动复制回传` / `静默读屏·视觉` / `OCR整理·本地` / `纯OCR·Rapid`；旁边只有一个执行按钮，选择关闭时按钮禁用并显示「🚫 已关闭」，选择其他方式时按钮文案随所选项变化。
- `关闭`（`off`）：不点击 :99 复制按钮、不触发 OCR，回复直接由右侧 AT-SPI SSE 会话同步与缓存更新。`/api/send` 仅在 `replyMode=auto-copy` 时启动后台自动复制。
- `自动复制回传`（`auto-copy`）：发送后后台等待回复结束并拟人点复制，经剪贴板 SSE 回传翻译；旁边的「立即复制」按钮可手动触发。
- 其余三项是手动触发 `/api/ocr-read`，分别对应 `?engine=vision`、`rapid+llm`、`rapid`（`auto` 仅保留给外部 API 兜底调用）。
- OCR 路径选择与「监听模式」（`仅监听 WSL 复制` / `监听全部窗口复制` / `关闭自动监听`）、输入方式（`后台 :99` / `前台 WSLg` / `仅复制`）一样，都是单选，不会同时启用。

| 路径 | 触发方式 | 流程 | 实测 |
|---|---|---|---|
| 路径一：视觉模型 OCR | 回复方式选「👁️ 静默读屏·视觉」= `vision`（Alt+Shift+O 按当前选中的回复方式执行） | 截图 → 视觉大模型（本机 magpie 网关 `127.0.0.1:3425/v1`，模型 `codex/gpt-6.2-sol`、`auto/glm-5.4`）按 prompt 直接转写为 Markdown | 约 8–15 s，标题/加粗/列表/代码块/引用块/表格都能还原 |
| 路径二：RapidOCR + LLM 整理 | 回复方式选「🧩 OCR整理·本地」= `rapid+llm` | 截图 → 本地 RapidOCR（PP-OCRv6 ONNX，离线，约 4.5 s）按行距重建段落 → 语言模型（复用 `llmProviders` 文本模型池，`ocr.llmFormat.models` 可指定优先顺序）修正 OCR 错字并整理 Markdown | 约 8–12 s，文本准确、能识别列表/加粗/代码 |
| 路径三：纯 RapidOCR | 回复方式选「🔤 纯OCR·Rapid」= `rapid` | 截图 → 本地 RapidOCR 段落重建，不调用语言模型 | 约 4.5 s，纯文本段落 |
| 外部 API 兜底 | `?engine=auto` | 视觉失败 → RapidOCR+LLM 整理 → 再失败纯 RapidOCR | 仅在直接调用接口且未指定明确引擎时使用 |

- 配置（`config.json`，`config.example.json` 有完整最优默认模板）：
  - 默认 UI：`mode=bg-x99`、`speed=natural`、`autoSend=true`、`autoCopy=false`、`replyMode=off`（纯 SSE）、`isSwapped=true`（镜像在左、Claude 在右）、`theme=system`（跟随系统）、`splitH=50`、`splitV=44`、`zhFont=16.5`、`vpPref=auto`。`server.js` 启动时会把缺失字段按这套默认值补齐，前端首次启动也使用同一套默认值。
  - `ocr.vision.enabled / models / baseUrl / apiKey`：`baseUrl`、`apiKey` 留空时自动复用 `llmProviders` 里指向 `127.0.0.1` 的 provider，默认模型 `codex/gpt-6.2-sol`、`auto/glm-5.4`。
  - `ocr.llmFormat.enabled / models`：路径二用的文本模型列表（优先按 `models` 里写的 id 匹配 `llmProviders` 的模型，且会跳过返回太短/被安全策略过滤的结果）。
- 截屏（`wsl-scripts/x99-grab-chat.py`，源文件在仓库，`/api/env-init` 会部署到 WSL `/usr/local/bin/`）：
  - **长截图**：先滚轮滚到对话最底部，若回复超过一屏则每次上滚约 480px（4 格滚轮，实测 1 格 = 120px；和 816px 视口保留约 330px 重叠）逐帧截图，用行亮度轮廓粗筛 + 像素级 2D 差精排对齐拼接（底部输入框渐隐遮罩/额度横幅等固定叠加层不参与比对），沿正文向上直到遇到折叠思考条 / 用户消息气泡等上边界（最多 8 屏，裁后约 4000px 高）；截完自动滚回最底部并恢复鼠标位置。已用侧栏 `C++20 routing solver V1 optimization` 历史长回复实测：3 帧 × 480px 拼接，正文 1504×703 → 放大后 1054×2256，接缝无重复/缺行。
  - **只截正文**：只在主对话列（x 300–1200、y 46–868，天然排除左侧栏、顶栏与输入框）内做版面分析——正文行亮白高对比，时间戳 / 折叠思考条 / 底部按钮行是弱对比次要文字，用户气泡右对齐且带浅底色块，代码块左对齐带底色块（容器内注释行不会误判为边界）；以最新回复底部的复制图标模板定位按钮行后向上回溯，只保留两条边界之间的回复正文，横向按正文墨迹 + 代码块容器收紧。实测彻底去掉了用户气泡/“Show more”、`20 minutes ago`、`Deciding whether ...`、复制/点赞/朗读按钮行等杂字。
  - 输出：深色主题自动反色成白底黑字；高度 ≤2600px 放大 1.5×，更高则缩放系数取 `4096/高度`（最低 1.0）；任何异常自动退回旧版单屏固定裁剪兜底，读屏不中断。
- 长图识别：RapidOCR（`ocr-tool/ocr_rapid.py`）检测到高度 ≥1500px 时自动按空白行/最小墨迹行切片（每片约 1150px，避免整张超长图被检测器缩得过小），逐片识别后把坐标归一化到整图并统一做段落重建；视觉模型直接接收整张长图（prompt 已要求长截图完整转写不省略，实测 3 屏约 2450px、5 屏约 4100px 均 100% 还原，分别约 25s / 38s）。`server.js` 截屏超时 8s→30s，视觉单模型超时 45s→80s，文本整理超时 40s→70s。
- 视觉 prompt 会要求：逐字转写不翻译不总结、按字号还原标题、保留加粗/斜体/列表/引用/行内代码/围栏代码块/表格、合并折行段落、长截图从头到尾完整转写、忽略时间戳/图标/顶部折叠思考条（`Deciding whether ...` 等）。
- 路径二 prompt 会要求：只修明显 OCR 错误不改写不增删，按语义恢复标题/列表/反引号/围栏代码块；若输出长度 < OCR 原文 60% 视为偷懒总结直接换下一个模型。
- RapidOCR 段落重建规则：同一视觉行合并；行距 > 0.45×行高 / 列表项开头 / 缩进回退 / 上一行提前结束且以句末标点收尾 → 新段落；段内折行空格拼回（行尾连字符断词接上）；`2 minutes ago` 时间戳行与图标误识别（石/小/凸）过滤；弯引号统一直引号。
- 依赖装在 `ocr-tool/.venv`（已加入 `.gitignore`，不入库）。新机器/重装时：

```powershell
D:\dev\mise\data\installs\python\3.13.14\python.exe -m venv ocr-tool\.venv
.\ocr-tool\.venv\Scripts\python.exe -m pip install rapidocr
```

- 模型随 `rapidocr` 包内置在 `.venv\Lib\site-packages\rapidocr\models`，运行时不联网。
- 旧的 Windows.Media.Ocr（`ocr-bin/win-ocr.exe`）只在 `.venv` 缺失时最后兜底。
- 返回 JSON 里的 `engine` 字段会标明实际走的路径，例如 `vision:codex/gpt-6.2-sol`、`rapid+llm:groq/qwen/qwen3.8-27b`、`rapidocr`。

---

## 十、右侧复刻 Claude 会话列表 / 历史切换 / 在线状态

右侧不再是单条翻译流水，而是一个带 Claude 风格会话侧栏的「会话窗口」：所有会话列表与历史消息都从本机 Claude Desktop 的 claude.ai 登录态直接读取（不是 OCR 猜的），点击侧栏条目会同时在真实 `:99` Claude Desktop 上模拟人点击切换，保证两侧看到的是同一个会话。

### 1. 数据来源（`wsl-scripts/x99-a11y.py`，本地 AT-SPI 读取）

- 官方 Claude Desktop 封禁 `--remote-debugging-port`、`--ssl-key-log-file` 并会删除 `SSLKEYLOGFILE`（见第五节避坑），所以不再额外调 claude.ai 接口，也不做 MITM/OCR，而是让 `:99` 的 Electron 开启 Chromium 无障碍树，在 WSL 内通过 Linux AT-SPI 直接读取已渲染 UI 的文本（会话侧栏 Recents 链接 + 主对话 `article[Message N of M]` 内的段落/标题/列表/代码块）。
- 开启方式（已写入 `wsl-scripts/start-claude-vnc.sh`）：`gsettings set org.gnome.desktop.interface toolkit-accessibility true` + `claude-desktop --force-renderer-accessibility`。WSL 需安装 `python3-gi gir1.2-atspi-2.0 libatk-adaptor`（`at-spi2-core` 自带）。
- 子命令（输出单行 JSON）：
  - `snapshot`：从无障碍树取 Recents 标题列表（uuid 为标题 SHA1 生成的稳定 `a11y-…` 本地 ID），并复用 `claude-web-api.py local` 的 `desktop / services / quota` 本地状态；
  - `messages [--uuid ID] [--title 标题] [--wait 8]`：等待当前窗口标题匹配后提取消息（user 文本 / assistant Markdown：段落、`###` 标题、`-`/`1.` 列表、引用、代码块、表格）；只读当前 `:99` 正在显示的会话。
- 旧 `claude-web-api.py` 的 `snapshot` / `messages` 接口不再被工作台调用，仅保留 `local` 供会话侧栏显示桌面/服务/免费额度状态（无网络请求）。`desktop`：探测 `claude-desktop` 进程、`DISPLAY=:99` 的 window（`xdotool search --class com.anthropic.Claude`）与主窗口标题（`<会话名> — Claude`）；`services`：`systemctl is-active claude-vnc / claude-clip-sse / mihomo`；`quota`：扫描 `Local Storage/leveldb`（含压缩后的 `.ldb`）里的 `message_limit_modal` 记录，算出免费额度受限截止时间。

### 2. 模拟人点击切换（常驻服务 `x99-control.py` + `x99_human_core.py`）

- WSL systemd 常驻 `claude-x99-control.service`，监听 `127.0.0.1:18767`，Windows 工作台与 `agent-bridge.js` 优先通过 HTTP 调用（fallback 才 `wsl.exe` 调一次性脚本）：
  - `POST /select {"title","index","uuid"}`：定位并激活 `:99` 主窗口（主窗口 id 缓存复用），先 `Escape` 关弹层；前 5 条 Recents 用**拟人鼠标**点击（Fitts 速度下限 + Sigma-Lognormal 速度曲线 + 单侧贝塞尔弧线 + 速度相关手抖 + 距离/目标宽度自适应校正 + 悬停/按压驻留），轮询窗口标题（35ms）确认；未命中/不在前 5 条则 `Ctrl+K` → 同套拟人键盘输入标题 → `Return` → 等标题匹配；返回 `click` / `search` 或明确失败。
  - `POST /new`：激活主窗口 → `Escape` → `Ctrl+N` → 等标题变化。
  - `POST /type {"text","baseDelay","autoSend","clickInput"}`：先拟人移动点击输入框，再按段落/代码块选择敲入或剪贴板粘贴；敲入采用对数正态 IKI（均值随 slow/natural/fast 档位）、高频双字母加速、同手/异手、Shift/符号、停顿、偶发邻键自纠；XTEST 直接注入，避免每字符起 `xdotool` 子进程。
  - `GET /health` / `GET /status`：守护进程健康与当前窗口状态。
- 旧 CLI `x99-session.py status|new|select` 保留，内部复用 `x99_human_core.py`；`x99-human-type.js` 仅作 daemon 不可用回退。

### 3. 右侧工作台交互（`public/index.html`）

- 右侧拆为 `.session-sidebar`（默认 218px，可点 ☰ 折叠并记忆到 localStorage；与聊天区之间有 5px 拖拽手柄 `#sessionResizer`，可左右拖动调宽 140–480px，双击恢复默认宽度）和 `.conv-wrap`：
  - 会话侧栏：顶部在线状态（● 在线 / 离线 / 桌面未运行）、`＋ 新对话窗口`、搜索过滤、会话列表（`#序号 · 相对时间 · uuid 前 8 位`，当前真实窗口带橙点，当前查看项高亮）；底部账号、免费额度截止时间（ET）、桌面/VNC/代理状态、上次同步时间。
  - 会话窗口标题栏：当前会话名、`N 条消息 · 更新于… · 已与 :99 真实窗口同步`、`↻ 刷新`（强制重新拉历史）、`🌐 译中文`（逐条翻译当前会话所有英文回复）。
  - 消息区：历史消息直接映射到本工作台的消息组件——user 右侧暖色气泡，assistant 用现有 `parseMarkdownToBlocks` 还原成暖白 Markdown 排版；每条英文回复带 `🌐 译中文` 按钮（走现有 `translateBlocks` 翻译引擎，缓存中/英两份可切换 `↩ 看英文原文`；翻译请求失败会显示重试）。新消息仍通过现有 `/api/send` + 剪贴板 SSE 实时追加。
  - 点击侧栏条目：`POST /api/sessions/select`（UI 传 `fast:true`）→ 命中本地缓存时**纯内存毫秒级返回**并立刻渲染历史（不等待任何 WSL/窗口操作），同时在后台串行合并执行 `:99` 真实窗口点击（完成/失败通过 SSE `session_switch_result` 通知；发送消息前会自动等待切换完成；切换期间 `/api/sessions` 的 activeUuid 保持为目标会话避免轮询回跳）；首次无缓存会话才同步点击并从 AT-SPI 读取（约 1.8s）；之后按需在后台用 `x99-a11y.py messages` 对齐真实窗口内容；内容有变化时 SSE `session_history_updated` 只推送**增量**（通常 `op:"append"` 仅新增最新回复；局部变更 `op:"replace"` 只带差异尾部；翻译更新 `op:"update"` 只带对应消息），前端增量追加节点，不再整份重发/重绘；每 7 秒轮询 `/api/sessions?local=1` 同步在线状态并刷新 :99 真实侧栏快照（Claude 中删除/新增会话会同步到右侧列表；删除正在查看的会话会自动退回新对话/当前真实会话）；如果用户在 VNC 里直接点了真实 Claude 侧栏，标题变化后右侧会自动跟随切换到对应会话。
  - 历史缓存：读取走内存 Map（切换会话零磁盘等待），持久化走 Node 22 内置 SQLite 的 `session-cache.db`（WAL 模式，按 uuid 单行 upsert，已加入 `.gitignore`；若运行环境无 `node:sqlite` 自动回退 `session-cache.json`），服务重启后自动载入内存；中文翻译按 `sha256(rawEn)` 同步持久化在 `message_translations` 表，翻译过或自动复制过的助手回复以后直接读库返回中文，不再调用翻译模型；刷新采用「整份替换 + 按索引/角色 + 归一化文本合并」，保留已有中文翻译与用户中文原文，不会重复追加消息；手动点 `↻ 刷新` 会 `?refresh=1` 强制从 AT-SPI 重读并把新回复写回缓存。通过镜像发送消息时，自动复制到的回复会先走 SSE 实时追加并立即写入缓存，约 0.9s 后再做一次 AT-SPI canonical 同步。
  - SSE 自动同步、流式显示与自动翻译：发送后主路径由 WSL `x99-a11y.py watch` 监听 AT-SPI 事件，生成过程中持续输出 `partial` 事件（约每 0.3–0.5 秒一次），服务端通过 SSE `session_history_updated` 的 `op:"stream"` 只推当前正在生成的最后一条助手消息，右侧原地更新并显示“Claude 正在输出…”，不改动已翻译的历史消息；回复稳定约 1.2 秒后输出最终 `changed` 事件，服务端以 `op:"replace"` 收尾并触发自动翻译。事件漏报/监听异常时每 7 秒轮询兜底（前端本地轮询也会软触发 `/api/sessions/{uuid}/messages`）。SSE `session_history_updated` 先推英文原文，随后 `scheduleAutoTranslateMessages()` 在后台调用 `translateBlocks()` + `saveTranslationBlocks()`，通过 `delta:true, op:"update"` 原地替换为中文并写入 `message_translations` 表，同时修复了 SSE 更新时 DOM 替换失效的问题，无需刷新即可看到中文；打开/切换任意会话（包括首次加载和旧缓存）都会自动补译尚未翻译的助手回复，且最新回复优先翻译；已翻译消息继续命中 SQLite 缓存，不会重复调用翻译模型。
  - 会话标题、删除同步与地区保真：侧栏和会话窗口标题自动显示中文译文（`conversations[].nameZh`，优先 LLM、失败回退 MT；原文保留在 `name` 并显示在鼠标悬浮提示中），译文按标题哈希（`title-v3:`）持久化到 SQLite `session_title_translations` 表，翻译完成后通过 SSE `session_titles_updated` 原地刷新；`/api/sessions?local=1` 会刷新真实 `:99` 侧栏快照，Claude 中删除或新增会话会同步到右侧列表，删除当前正在查看的会话时自动清空并切回新对话/当前活跃会话。中文→英文发问改写和标题翻译都带国家/地区保真守卫：原文没有明确写国家时，输出不得出现任何国家/地区/国籍（`国内` → `domestic`，绝不译成 `China/Chinese`；标题原文没有 China 就不出现“中国”）；LLM 结果违规会换供应商/用严格提示词重试，仍违规则回退机翻，最后宁可保留原文也不补国家。聊天区输入框上方内置“回到底部”悬浮按钮：在底部时新消息自动跟随，中途上滑则锁定当前阅读位置不跳，有新回复时按钮变橙色提示，点击平滑回到底部恢复跟随。
  - 发送消息/自动复制：`pushConversationMessage()` 统一写入 `history.json`、SSE `message` 并追加到当前会话缓存；`/api/x99-new-chat` 与消息输入框的「新对话」按钮改为调用 `x99-session.py new` 并清空右侧为新对话视图。
  - 互斥功能选择：输入方式、回复获取方式、监听模式全部改为单选（`/api/reply-mode`、`/api/watch-mode` 持久化或即时生效），不再提供可同时勾选的「自动复制 + 静默读屏 + OCR整理」按钮组；切换回复方式时会自动终止旧的自动复制进程，`/api/send` 仅在 `replyMode=auto-copy` 时启动后台自动复制。
  - :99 全局操作锁：所有与真实 `:99` 交互的接口（`/api/send`、`/api/ocr-read`、`/api/x99-new-chat`、`/api/paste-to-x99`、`/api/x99-zoom`、`/api/auto-copy-now`、`/api/vnc-restart`，以及后台会话切窗）共用同一把串行锁；新请求最多排队等待 **3 秒**，超时返回 HTTP `423`（`code:X99_BUSY`）。前端同一时间只允许一个 :99 动作，执行期间禁用发送/新对话/读取回复/粘入/缩放按钮和会话切换，结束后才恢复可点。

### 4. HTTP 接口

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/sessions?refresh=1` | 在线状态 + 桌面/服务/额度 + 会话列表（含标题中文 `nameZh`）+ 当前会话（服务端缓存 2.5s；`?local=1` 刷新真实侧栏快照并同步删除/新增会话） |
| GET | `/api/sessions/:uuid/messages?refresh=1` | 某会话完整历史消息（assistant 附 `blocks/rawEn`；缓存 4s） |
| POST | `/api/sessions/select` | `{uuid|query, withMessages?:true, fast?:true}`：`fast:true` 且命中缓存时毫秒级返回历史、后台切换 `:99` 窗口；否则同步切换并返回会话（默认附带历史消息） |
| POST | `/api/translate-blocks` | `{text}`：Markdown 解析 + 现有翻译链 → 返回带 `zh*` 的 blocks |
| POST | `/api/x99-new-chat` | 真实 `:99` 窗口 `Ctrl+N`，并把右侧切到新对话视图 |

### 5. CLI（`claude-us`）与状态查看

- `claude-us --status`：在线、账号、桌面 `:99`、当前会话、VNC/SSE/代理服务、免费额度、会话数。
- `claude-us --list-sessions`：列出 `* 当前` 会话（序号、uuid 前 8 位、标题、更新时间），支持 `--json`。
- `claude-us --select <标题子串|uuid 前缀|#序号|数字>`：仅切换真实 Claude 窗口后退出。
- `claude-us -s/--session <...> "问题"`：把 `session` 传给 `/api/agent/ask`，服务端在拟人输入之前先 `selectSessionByQuery`（与 `-n` 冲突会报错）；OpenAI `/v1/chat/completions` 同样支持 `session` 字段。
- 实测（本机真机）：右侧点击 `U.S. domestic news briefing` → 真实 `:99` 鼠标点击切换成功、右侧显示 2 条消息；点击 `C++20 routing solver V1 optimization` 切回成功（4 条消息）；`Ctrl+K` 搜索路径在强制 `--index 9` 时兜底成功；翻译按钮将 `I'll pull the latest U.S. domestic headlines first…` 译成 `我会先调出最新的美国国内头条新闻，然后根据我找到的内容写简报。` 并可切回原文；`claude-us --list-sessions` 与 `--select 5` 均正常。

### 6. 自动化回归测试

以后改完 WSL 拟人控制核心或常驻服务，直接运行：

```powershell
tests\run-x99-tests.bat
```

或在 WSL 内手动运行前，先把 `tests` 与 `wsl-scripts` 传入 WSL；推荐直接在 Windows 下运行上面的 `tests\run-x99-tests.bat`（它会自动打包经 stdin 送入 WSL 临时目录执行）。

或单独运行模拟 SSE 流式分片 UI 回归测试（需程序后端正在运行）：

```powershell
tests\run-ui-tests.bat
```

测试位于 `tests/test_x99_human.py`（纯标准库 `unittest`，不操作真实 `:99` 窗口、不发送消息），约 0.6 秒跑完，覆盖：

- Sigma-Lognormal 进度曲线与 Fitts 时长下限/单调性；
- 对数正态打字 + 邻键误触、同键双击、相邻字母颠倒三种自纠路径，最终文本必须逐字一致；
- 虚拟时钟下 400 次鼠标轨迹仿真，内部验收评分必须 ≥95（落点准确率、曲率、Fitts 相关性、小目标长距离校正率、采样节拍、瞬时速度与大跳变检查）；
- 常驻服务回归：`/health` 不再泄漏 `ACTION_LOCK`，health 后连续 `/select`、`/type` 正常，执行期间 `busy` 状态准确，core 抛异常也能释放锁。

`tests/test-sse-streaming.mjs`（无头 Chrome + 模拟 SSE，不发送消息、不操作 `:99`）覆盖：

- `op:"stream"` 第一片 partial 实时出现“Claude 正在输出…”状态；
- 第二片 partial 原地更新同一气泡、不产生重复消息；
- 最终 `op:"replace"` 清除流式状态并显示英文终稿；
- 中文翻译 `op:"update"` 原地替换，全角括号链接自动规范为可点击链接；
- 追加用户消息时保持“上面中文原文、下面英文翻译（`.sub-en`）”。
