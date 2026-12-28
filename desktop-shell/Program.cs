using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ClaudeZH;

static class LinkOpener
{
    public static bool IsHttpUrl(string? url)
    {
        return Uri.TryCreate(url ?? "", UriKind.Absolute, out var uri) &&
               (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps);
    }

    public static async Task<bool> OpenInWslBrowser(string url, bool cdp = false)
    {
        if (!IsHttpUrl(url)) return false;
        var payload = JsonSerializer.Serialize(new { mode = cdp ? "cdp" : "normal", url });
        foreach (var endpoint in new[] { "http://127.0.0.1:18780/api/desktop/action/open-wsl-chrome", "http://127.0.0.1:18765/api/open-wsl-chrome" })
        {
            try
            {
                using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
                using var body = new StringContent(payload, Encoding.UTF8, "application/json");
                using var res = await http.PostAsync(endpoint, body);
                if (res.IsSuccessStatusCode) return true;
            }
            catch { }
        }
        return false;
    }
}

/// <summary>
/// Hardens every WebView2 instance in the shell so neither page subresources nor Edge/Chromium
/// background services (telemetry, SmartScreen, updates, DoH, WebRTC) send traffic off Windows.
/// Only loopback origins (127.0.0.1 / localhost / ::1) and non-network schemes (data/blob/about) are permitted.
/// </summary>
static class WebViewIsolation
{
    private const string BrowserArgs =
        "--host-resolver-rules=\"MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE ::1\" " +
        "--proxy-server=http://127.0.0.1:1 " +
        "--proxy-bypass-list=\"127.0.0.1;localhost;[::1]\" " +
        "--disable-background-networking " +
        "--disable-component-update " +
        "--disable-default-apps " +
        "--disable-domain-reliability " +
        "--disable-sync " +
        "--disable-breakpad " +
        "--disable-crash-reporter " +
        "--disable-client-side-phishing-detection " +
        "--disable-extensions " +
        "--disable-field-trial-config " +
        "--metrics-recording-only " +
        "--no-first-run " +
        "--no-default-browser-check " +
        "--no-pings " +
        "--dns-over-https-mode=off " +
        "--webrtc-ip-handling-policy=disable_non_proxied_udp " +
        "--force-webrtc-ip-handling-policy " +
        "--disable-features=msSmartScreenProtection,msEdgeTelemetry,msImplicitSignin,Translate,OptimizationHints,MediaRouter,AutofillServerCommunication,CertificateTransparencyComponentUpdater,InterestFeedContentSuggestions,EdgeCollections,EdgeSidebarDiscover,msEdgeSync,msEdgeOnRampFRE,AsyncDns";

    public static CoreWebView2EnvironmentOptions CreateEnvironmentOptions()
    {
        return new CoreWebView2EnvironmentOptions(additionalBrowserArguments: BrowserArgs);
    }

    public static bool IsAllowedRequestUri(string? rawUri)
    {
        if (!Uri.TryCreate(rawUri ?? "", UriKind.Absolute, out var uri)) return true;
        bool isNetworkScheme =
            uri.Scheme == Uri.UriSchemeHttp ||
            uri.Scheme == Uri.UriSchemeHttps ||
            uri.Scheme == "ws" ||
            uri.Scheme == "wss";
        if (!isNetworkScheme) return true;
        return uri.IsLoopback;
    }

    public static void AttachLoopbackOnlyGuard(CoreWebView2 core)
    {
        core.Settings.IsReputationCheckingRequired = false;
        core.AddWebResourceRequestedFilter(
            "*",
            CoreWebView2WebResourceContext.All,
            CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += (_, e) =>
        {
            if (IsAllowedRequestUri(e.Request?.Uri)) return;
            try
            {
                e.Response = core.Environment.CreateWebResourceResponse(
                    Stream.Null,
                    403,
                    "Blocked",
                    "Content-Type: text/plain\r\n");
            }
            catch { }
        };
    }
}

static class AppMessages
{
    public const uint WM_APP_TOGGLE = 0x8000 + 101;
    public const uint WM_APP_SHOW = 0x8000 + 102;
    public const uint WM_APP_OPEN_VIEWER = 0x8000 + 103;
}

static class Program
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string? lpClassName, string? lpWindowName);
    [DllImport("user32.dll")]
    static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern void SetCurrentProcessExplicitAppUserModelID(string AppID);

    [STAThread]
    static void Main(string[] args)
    {
        bool openViewer = args.Any(a => string.Equals(a, "--viewer", StringComparison.OrdinalIgnoreCase));
        bool forceLegacy = args.Any(a => string.Equals(a, "--legacy", StringComparison.OrdinalIgnoreCase));
        try { SetCurrentProcessExplicitAppUserModelID("ClaudeZH.Mirror.NativeApp"); } catch { }

        bool createdNew = true;
        bool allowMulti = Environment.GetEnvironmentVariable("CLAUDE_ZH_ALLOW_MULTI_INSTANCE") == "1";
        using Mutex? mutex = allowMulti ? null : new Mutex(true, "Local\\ClaudeZH_NativeShell_SingleInstance", out createdNew);
        if (!allowMulti && !createdNew)
        {
            IntPtr existing = FindWindow(null, "Claude ZH");
            if (existing != IntPtr.Zero)
                PostMessage(existing, openViewer ? AppMessages.WM_APP_OPEN_VIEWER : AppMessages.WM_APP_SHOW, IntPtr.Zero, IntPtr.Zero);
            return;
        }

        // Auto-cleanup any hot-swap leftover *.old* binaries from previous in-place updates
        try
        {
            foreach (var oldFile in Directory.GetFiles(AppDomain.CurrentDomain.BaseDirectory, "*.old*"))
            {
                try { File.Delete(oldFile); } catch { }
            }
        }
        catch { }

        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm(openViewer, forceLegacy));
    }
}

class MainForm : Form
{
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll", SetLastError = true)]
    static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
    [DllImport("user32.dll")]
    static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    delegate void WinEventDelegate(IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);
    [DllImport("user32.dll")]
    static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr hmodWinEventProc, WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags);
    [DllImport("user32.dll")]
    static extern bool UnhookWinEvent(IntPtr hWinEventHook);

    const uint GA_ROOT = 2;
    const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
    const uint WINEVENT_OUTOFCONTEXT = 0x0000;
    const uint MOD_ALT = 0x0001;
    const uint MOD_CONTROL = 0x0002;
    const uint MOD_SHIFT = 0x0004;
    const uint MOD_WIN = 0x0008;
    const uint MOD_NOREPEAT = 0x4000;
    const int WM_ACTIVATEAPP = 0x001C;
    const int WM_HOTKEY = 0x0312;
    const int HOTKEY_QUICK_DESKTOP = 0x7A01;
    const string DefaultQuickHotkey = "Ctrl+T";

    private readonly string _rootDir;
    private readonly string _configPath;
    private readonly string _iconPath;
    private readonly WebView2 _webView;
    private readonly NotifyIcon _tray;
    private readonly Icon? _appIcon;
    private TrayMenuForm? _trayMenu;
    private bool _isDark;
    private bool _lastBackendOnline;
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(2) };
    private readonly System.Windows.Forms.Timer _saveTimer;
    private readonly System.Windows.Forms.Timer _watchdogTimer;
    private readonly System.Windows.Forms.Timer _hotkeyReleaseTimer;
    private bool _watchdogBusy = false;
    private bool _allowRealClose = false;
    private bool _webReady = false;
    private bool _hotkeyRegistered = false;
    private bool? _lastHotkeyRegisterOk = null;
    private bool _hotkeyRecording = false;
    private long _lastQuickDispatchTick = 0;
    private IntPtr _fgHook = IntPtr.Zero;
    private readonly WinEventDelegate _fgHookProc;
    private string _quickHotkeySpec = DefaultQuickHotkey;
    private uint _quickHotkeyMods = MOD_CONTROL | MOD_NOREPEAT;
    private uint _quickHotkeyVk = (uint)Keys.T;
    private Keys _quickHotkeyWinForms = Keys.Control | Keys.T;
    private CoreWebView2Environment? _webviewEnv;
    private XingyuViewerForm? _viewer;
    private ScreenWindowForm? _screenWindow;
    private QuickComposerForm? _quickComposerForm;
    private ClipboardSyncBridge? _clipboardBridge;
    private bool _openViewerAfterInit;
    private readonly bool _useV2;
    private readonly int _appPort;
    private readonly string _appUrl;
    private string _lastPageState = "";

    public MainForm(bool openViewerOnStart = false, bool forceLegacy = false)
    {
        _fgHookProc = OnForegroundWindowChanged;
        _openViewerAfterInit = openViewerOnStart;
        _rootDir = ResolveRootDir();
        _useV2 = !forceLegacy
            && File.Exists(Path.Combine(_rootDir, "v2", "server", "index.mjs"))
            && File.Exists(Path.Combine(_rootDir, "v2", "dist", "index.html"));
        _appPort = _useV2 ? 18780 : 18765;
        _appUrl = $"http://127.0.0.1:{_appPort}/";
        _configPath = Path.Combine(_rootDir, "config.json");
        _iconPath = Path.Combine(_rootDir, "claude-zh.ico");

        _isDark = WindowThemeChrome.ResolveInitialDarkTheme(_rootDir);
        var palette = WindowThemeChrome.GetPalette(_isDark);

        Text = "Claude ZH";
        BackColor = palette.Caption;
        MinimumSize = new Size(460, 460);
        StartPosition = FormStartPosition.Manual;
        KeyPreview = true;

        _appIcon = File.Exists(_iconPath) ? new Icon(_iconPath) : null;
        if (_appIcon != null) Icon = _appIcon;

        RestoreGeometryFromConfig();

        _webView = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = palette.Caption };
        Controls.Add(_webView);

        // System Tray Icon (uses custom themed TrayMenuForm on right-click instead of default gray ContextMenuStrip)
        _tray = new NotifyIcon
        {
            Icon = _appIcon ?? SystemIcons.Application,
            Text = "Claude ZH（双击打开 / Alt+Shift+Q 呼出）",
            Visible = true,
        };
        _tray.DoubleClick += (_, _) => ShowAndActivate();
        _tray.MouseUp += (_, e) =>
        {
            if (e.Button == MouseButtons.Right) ShowTrayMenu();
        };

        _saveTimer = new System.Windows.Forms.Timer { Interval = 450 };
        _saveTimer.Tick += (_, _) => { _saveTimer.Stop(); SaveGeometryToConfig(); };

        // Re-check real OS foreground after transient null-foreground transitions (e.g. switching between MainForm and ScreenWindowForm).
        _hotkeyReleaseTimer = new System.Windows.Forms.Timer { Interval = 90 };
        _hotkeyReleaseTimer.Tick += (_, _) =>
        {
            _hotkeyReleaseTimer.Stop();
            SyncScopedHotkeyToForeground();
        };

        // 5s backend watchdog: auto-revives server.js (and WSL keepalive) if it ever dies
        _watchdogTimer = new System.Windows.Forms.Timer { Interval = 5000 };
        _watchdogTimer.Tick += async (_, _) =>
        {
            if (_watchdogBusy || _allowRealClose) return;
            _watchdogBusy = true;
            try { await EnsureBackendRunningAsync(); }
            catch { }
            finally { _watchdogBusy = false; }
        };
        _watchdogTimer.Start();

        Activated += (_, _) => SyncScopedHotkeyToForeground();
        Deactivate += (_, _) => ScheduleHotkeySync();
        Resize += (_, _) => { ScheduleSaveGeometry(); NotifyPageState(); SyncScopedHotkeyToForeground(); };
        Move += (_, _) => ScheduleSaveGeometry();
        VisibleChanged += (_, _) => { NotifyPageState(); SyncScopedHotkeyToForeground(); };
        Load += async (_, _) => await InitAsync();
        FormClosing += OnFormClosing;
        FormClosed += (_, _) =>
        {
            _watchdogTimer.Stop();
            _hotkeyReleaseTimer.Stop();
            UnhookForegroundWatcher();
            SetScopedHotkey(false);
            try { _clipboardBridge?.Dispose(); } catch { }
            _clipboardBridge = null;
            try { _quickComposerForm?.DisposeOverlay(); } catch { }
            _quickComposerForm = null;
            try { _screenWindow?.DisposeScreenWindow(); } catch { }
            _screenWindow = null;
            try { _viewer?.DisposeViewer(); } catch { }
            _viewer = null;
            try { _trayMenu?.Close(); } catch { }
            _trayMenu = null;
            _tray.Visible = false;
            _tray.Dispose();
        };
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        WindowThemeChrome.ApplyWindowChrome(this, _isDark);
        if (_fgHook == IntPtr.Zero)
        {
            _fgHook = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, _fgHookProc, 0, 0, WINEVENT_OUTOFCONTEXT);
        }
        SyncScopedHotkeyToForeground();
    }

    private void UnhookForegroundWatcher()
    {
        if (_fgHook != IntPtr.Zero)
        {
            try { UnhookWinEvent(_fgHook); } catch { }
            _fgHook = IntPtr.Zero;
        }
    }

    private void OnForegroundWindowChanged(IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime)
    {
        if (_allowRealClose || IsDisposed || !IsHandleCreated) return;
        SyncScopedHotkeyToForeground();
    }

    private void ApplyThemeToShell(bool dark)
    {
        if (_isDark == dark && _webView.DefaultBackgroundColor == WindowThemeChrome.GetPalette(dark).Caption)
            return;
        _isDark = dark;
        var palette = WindowThemeChrome.GetPalette(dark);
        WindowThemeChrome.ApplyWindowChrome(this, dark);
        try { _webView.DefaultBackgroundColor = palette.Caption; } catch { }
        try { _quickComposerForm?.ApplyTheme(dark, notifyWeb: true); } catch { }
    }

    private void ShowTrayMenu()
    {
        try
        {
            if (_trayMenu != null && !_trayMenu.IsDisposed)
            {
                _trayMenu.Close();
                _trayMenu = null;
            }

            var items = new System.Collections.Generic.List<TrayMenuEntry>
            {
                new(_useV2 ? "打开主工作台" : "打开 Claude ZH", Hint: "双击", Icon: TrayIconKind.Home, OnClick: ShowAndActivate),
            };
            if (_useV2)
            {
                items.Add(new(":99 画面独立窗口", Icon: TrayIconKind.Screen, OnClick: OpenScreenWindow));
                items.Add(new("桌面快捷输入框", Hint: _quickHotkeySpec, HintAsBadge: true, Icon: TrayIconKind.Composer, OnClick: OpenQuickComposerFromTray));
                items.Add(new("XINGYU View（:99 交互）", Icon: TrayIconKind.Viewer, OnClick: OpenXingyuViewer));
                items.Add(new("切回旧版工作台", Hint: "v1.9.16", Icon: TrayIconKind.Legacy, OnClick: () => _ = OpenLegacyWorkbenchAsync()));
                items.Add(TrayMenuEntry.Separator);
                items.Add(new("隐藏窗口（保留服务）", Icon: TrayIconKind.Hide, OnClick: () => { SaveGeometryToConfig(); Hide(); }));
                items.Add(new("彻底关闭 Claude ZH", Icon: TrayIconKind.Power, IsDanger: true, OnClick: () => _ = ShutdownAndExit(false)));
            }
            else
            {
                items.Add(new("XINGYU View（:99 交互）", Icon: TrayIconKind.Viewer, OnClick: OpenXingyuViewer));
                items.Add(TrayMenuEntry.Separator);
                items.Add(new("仅关镜像服务（保留 WSL）", Icon: TrayIconKind.Hide, OnClick: () => _ = ShutdownAndExit(false)));
                items.Add(new("全部彻底关闭（含停止 WSL）", Icon: TrayIconKind.Power, IsDanger: true, OnClick: () => _ = ShutdownAndExit(true)));
            }

            string statusText = _lastBackendOnline
                ? (_useV2 ? "本地工作台在线 · 18780" : "旧版桌面桥在线 · 18765")
                : "正在连接本地服务…";

            _trayMenu = new TrayMenuForm(
                items,
                _isDark,
                _appIcon,
                "Claude ZH",
                statusText,
                _lastBackendOnline,
                action => BeginInvoke(action));
            _trayMenu.FormClosed += (_, _) => _trayMenu = null;
            _trayMenu.ShowAtCursor();
        }
        catch { }
    }

    private static string ResolveRootDir()
    {
        string exeDir = AppDomain.CurrentDomain.BaseDirectory;
        if (File.Exists(Path.Combine(exeDir, "server.js"))) return exeDir;
        string? parent = Directory.GetParent(exeDir)?.FullName;
        if (parent != null && File.Exists(Path.Combine(parent, "server.js"))) return parent;
        return Path.GetFullPath(Path.Combine(exeDir, ".."));
    }

    private void ScheduleSaveGeometry()
    {
        if (!Visible || WindowState == FormWindowState.Minimized) return;
        _saveTimer.Stop();
        _saveTimer.Start();
    }

    private void RestoreGeometryFromConfig()
    {
        int x = 160, y = 80, w = 1480, h = 860;
        bool maximized = false;
        try
        {
            if (File.Exists(_configPath))
            {
                var root = JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject;
                var ui = root?["uiState"] as JsonObject;
                if (ui != null)
                {
                    if (ui["winX"] != null) x = ui["winX"]!.GetValue<int>();
                    if (ui["winY"] != null) y = ui["winY"]!.GetValue<int>();
                    if (ui["winW"] != null) w = ui["winW"]!.GetValue<int>();
                    if (ui["winH"] != null) h = ui["winH"]!.GetValue<int>();
                    if (ui["winMax"] != null) maximized = ui["winMax"]!.GetValue<bool>();
                    if (ui["quickComposerHotkey"] != null)
                    {
                        ApplyQuickHotkey(ui["quickComposerHotkey"]!.GetValue<string>(), persist: false);
                    }
                }
            }
        }
        catch { }

        w = Math.Clamp(w, 460, 4000);
        h = Math.Clamp(h, 460, 2600);

        // Clamp against current virtual multi-monitor bounds
        Rectangle vs = SystemInformation.VirtualScreen;
        if (x < vs.Left - 20 || x > vs.Right - 140) x = vs.Left + Math.Max(20, (Screen.PrimaryScreen!.WorkingArea.Width - w) / 2);
        if (y < vs.Top - 20 || y > vs.Bottom - 100) y = vs.Top + Math.Max(20, (Screen.PrimaryScreen!.WorkingArea.Height - h) / 2);

        Bounds = new Rectangle(x, y, w, h);
        if (maximized) WindowState = FormWindowState.Maximized;
    }

    private void SaveGeometryToConfig()
    {
        try
        {
            Rectangle b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            if (b.Width < 420 || b.Height < 420) return;

            JsonObject root = File.Exists(_configPath)
                ? (JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject ?? new JsonObject())
                : new JsonObject();
            var ui = root["uiState"] as JsonObject ?? new JsonObject();
            ui["winX"] = b.X;
            ui["winY"] = b.Y;
            ui["winW"] = b.Width;
            ui["winH"] = b.Height;
            ui["winMax"] = WindowState == FormWindowState.Maximized;
            root["uiState"] = ui;

            File.WriteAllText(_configPath + ".tmp", root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), Encoding.UTF8);
            File.Move(_configPath + ".tmp", _configPath, true);
        }
        catch { }
    }

    private async Task<bool> PingAsync(string url, int attempts = 1, int delayMs = 200)
    {
        for (int i = 0; i < attempts; i++)
        {
            try
            {
                using var res = await _http.GetAsync(url);
                if (res.IsSuccessStatusCode) return true;
            }
            catch { }
            if (i + 1 < attempts) await Task.Delay(delayMs);
        }
        return false;
    }

    private static void TryAddBestNodeUnder(string root, bool versionSubdirs, ref Version? bestVer, ref string? bestPath)
    {
        if (string.IsNullOrWhiteSpace(root) || !Directory.Exists(root)) return;
        try
        {
            if (!versionSubdirs)
            {
                string exe = Path.Combine(root, "node.exe");
                if (File.Exists(exe) && bestPath == null) bestPath = exe;
                return;
            }
            foreach (string dir in Directory.GetDirectories(root))
            {
                string exe = Path.Combine(dir, "node.exe");
                if (!File.Exists(exe)) exe = Path.Combine(dir, "installation", "node.exe");
                if (!File.Exists(exe)) continue;
                string name = Path.GetFileName(dir).TrimStart('v', 'V');
                if (Version.TryParse(name, out var ver))
                {
                    if (bestVer == null || ver > bestVer)
                    {
                        bestVer = ver;
                        bestPath = exe;
                    }
                }
                else if (bestPath == null)
                {
                    bestPath = exe;
                }
            }
        }
        catch { }
    }

    private static string? ResolveNodeExecutable(string? rootDir = null)
    {
        // Prefer bundled Node.js runtime shipped with the MSI / full package so the app works without system Node.
        if (!string.IsNullOrWhiteSpace(rootDir))
        {
            string bundledNode = Path.Combine(rootDir, "runtime", "node.exe");
            if (File.Exists(bundledNode)) return bundledNode;
        }

        // Prefer real node.exe binaries over shim wrappers so we avoid extra conhost/mise processes.
        string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string? miseData = Environment.GetEnvironmentVariable("MISE_DATA_DIR");
        string? nvmHome = Environment.GetEnvironmentVariable("NVM_HOME");

        Version? bestVer = null;
        string? bestPath = null;
        TryAddBestNodeUnder(
            string.IsNullOrWhiteSpace(miseData)
                ? Path.Combine(localAppData, "mise", "installs", "node")
                : Path.Combine(miseData, "installs", "node"),
            true, ref bestVer, ref bestPath);
        TryAddBestNodeUnder(string.IsNullOrWhiteSpace(nvmHome) ? Path.Combine(appData, "nvm") : nvmHome, true, ref bestVer, ref bestPath);
        TryAddBestNodeUnder(Path.Combine(appData, "fnm", "node-versions"), true, ref bestVer, ref bestPath);
        TryAddBestNodeUnder(Path.Combine(localAppData, "Volta", "tools", "image", "node"), true, ref bestVer, ref bestPath);
        if (bestPath != null) return bestPath;

        foreach (var scoopRoot in new[]
        {
            Path.Combine(userProfile, "scoop", "apps"),
            @"D:\dev\scoop\apps",
        })
        {
            if (!Directory.Exists(scoopRoot)) continue;
            try
            {
                foreach (string appDir in Directory.GetDirectories(scoopRoot, "nodejs*"))
                {
                    TryAddBestNodeUnder(Path.Combine(appDir, "current"), false, ref bestVer, ref bestPath);
                }
            }
            catch { }
            if (bestPath != null) return bestPath;
        }

        foreach (var fixedDir in new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs"),
        })
        {
            TryAddBestNodeUnder(fixedDir, false, ref bestVer, ref bestPath);
            if (bestPath != null) return bestPath;
        }

        string? pathEnv = Environment.GetEnvironmentVariable("PATH");
        if (!string.IsNullOrEmpty(pathEnv))
        {
            string? shimFallback = null;
            foreach (string entry in pathEnv.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                try
                {
                    string exe = Path.Combine(entry, "node.exe");
                    if (!File.Exists(exe)) continue;
                    if (entry.Contains("shims", StringComparison.OrdinalIgnoreCase))
                    {
                        shimFallback ??= exe;
                        continue;
                    }
                    return exe;
                }
                catch { }
            }
            if (shimFallback != null) return shimFallback;
        }
        return null;
    }

    private string ReadConfiguredDistro()
    {
        try
        {
            string statePath = Path.Combine(_rootDir, "v2-data", "state.json");
            if (File.Exists(statePath))
            {
                var root = JsonNode.Parse(File.ReadAllText(statePath, Encoding.UTF8)) as JsonObject;
                string? distro = root?["settings"]?["distro"]?.GetValue<string>();
                if (!string.IsNullOrWhiteSpace(distro)) return distro.Trim();
            }
        }
        catch { }
        return "claude";
    }

    private void EnsureConfigExists()
    {
        try
        {
            if (File.Exists(_configPath)) return;
            string example = Path.Combine(_rootDir, "config.example.json");
            if (File.Exists(example)) File.Copy(example, _configPath, overwrite: false);
        }
        catch { }
    }

    private static (Process? proc, StringBuilder stderrBuf) StartNodeHidden(string nodeExe, string scriptPath, string workDir)
    {
        var stderrBuf = new StringBuilder();
        try
        {
            var p = new Process
            {
                StartInfo = new ProcessStartInfo(nodeExe, $"\"{scriptPath}\"")
                {
                    WorkingDirectory = workDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden,
                    RedirectStandardError = true,
                }
            };
            p.ErrorDataReceived += (_, e) =>
            {
                if (e.Data == null) return;
                lock (stderrBuf)
                {
                    if (stderrBuf.Length < 1800) stderrBuf.AppendLine(e.Data);
                }
            };
            p.Start();
            p.BeginErrorReadLine();
            return (p, stderrBuf);
        }
        catch (Exception ex)
        {
            stderrBuf.AppendLine(ex.Message);
            return (null, stderrBuf);
        }
    }

    private void ShowStartupError(string message)
    {
        try
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action(() => ShowStartupError(message)));
                return;
            }
            ThemedDialogForm.ShowAlert(this, message, "Claude ZH 启动检查", ThemedDialogKind.Warning, _isDark);
        }
        catch
        {
            try { MessageBox.Show(message, "Claude ZH 启动检查", MessageBoxButtons.OK, MessageBoxIcon.Warning); } catch { }
        }
    }

    private async Task EnsureBackendRunningAsync()
    {
        EnsureConfigExists();
        if (_useV2)
        {
            if (await PingAsync($"http://127.0.0.1:{_appPort}/api/ping"))
            {
                _lastBackendOnline = true;
                return;
            }
            string? nodeExe = ResolveNodeExecutable(_rootDir);
            if (nodeExe == null)
            {
                _lastBackendOnline = false;
                ShowStartupError("未检测到 Node.js（需要 Node.js 20/22+）。\n请先安装 Node.js LTS（或 winget install OpenJS.NodeJS.LTS），然后重新启动 Claude ZH。");
                return;
            }
            string v2Dir = Path.Combine(_rootDir, "v2");
            string serverEntry = Path.Combine(v2Dir, "server", "index.mjs");
            if (!File.Exists(serverEntry))
            {
                _lastBackendOnline = false;
                ShowStartupError($"未找到工作台后端文件：\n{serverEntry}\n请确认解压了完整发行包或已切换到 v2.0-react-workbench 分支。");
                return;
            }
            if (!Directory.Exists(Path.Combine(v2Dir, "node_modules")))
            {
                _lastBackendOnline = false;
                ShowStartupError("未检测到 v2/node_modules 依赖目录。\n请双击根目录「启动-Claude中文镜像.bat」自动安装，或在 v2 目录执行：\npnpm install --prod");
                return;
            }
            if (!File.Exists(Path.Combine(v2Dir, "dist", "index.html")))
            {
                _lastBackendOnline = false;
                ShowStartupError("未找到前端构建产物 v2/dist/index.html。\n请下载完整 Release 包，或在 v2 目录执行 pnpm build。");
                return;
            }
            var (proc, stderrBuf) = StartNodeHidden(nodeExe, serverEntry, _rootDir);
            _lastBackendOnline = await PingAsync($"http://127.0.0.1:{_appPort}/api/ping", attempts: 40, delayMs: 200);
            if (!_lastBackendOnline)
            {
                string detail;
                lock (stderrBuf) detail = stderrBuf.ToString().Trim();
                if (proc != null && proc.HasExited)
                {
                    ShowStartupError($"v2 后台服务启动失败（退出码 {proc.ExitCode}）：\n" + (detail.Length > 0 ? detail : "无错误输出"));
                }
                else
                {
                    ShowStartupError("v2 后台服务在 8 秒内未响应（端口 18780）。\n" + (detail.Length > 0 ? detail : "请检查防火墙或端口占用。"));
                }
            }
            return;
        }
        await EnsureLegacyBackendAsync();
    }

    private async Task EnsureLegacyBackendAsync()
    {
        if (await PingAsync("http://127.0.0.1:18765/api/vnc-ready"))
        {
            _lastBackendOnline = true;
            return;
        }

        string distro = ReadConfiguredDistro();
        // Legacy v1.9.16 path: WSL systemd services + local Node.js server.
        try
        {
            Process.Start(new ProcessStartInfo("wsl.exe", $"-d {distro} -u root -- systemctl start mihomo claude-vnc claude-novnc claude-clip-sse claude-x99-control")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            });
        }
        catch { }

        string? nodeExe = ResolveNodeExecutable(_rootDir);
        if (nodeExe == null)
        {
            _lastBackendOnline = false;
            ShowStartupError("未检测到 Node.js，无法启动旧版桌面桥（18765）。");
            return;
        }
        StartNodeHidden(nodeExe, Path.Combine(_rootDir, "server.js"), _rootDir);
        _lastBackendOnline = await PingAsync("http://127.0.0.1:18765/api/vnc-ready", attempts: 40, delayMs: 200);
    }

    private async Task OpenLegacyWorkbenchAsync()
    {
        await EnsureLegacyBackendAsync();
        try { if (_webReady) _webView.CoreWebView2?.Navigate("http://127.0.0.1:18765/"); } catch { }
    }

    private void OpenV2Workbench()
    {
        try { if (_webReady) _webView.CoreWebView2?.Navigate(_appUrl); } catch { }
    }

    private async Task InitAsync()
    {
        await EnsureBackendRunningAsync();

        string userData = Path.Combine(_rootDir, "webview2-data");
        CoreWebView2Environment env;
        try
        {
            env = await CoreWebView2Environment.CreateAsync(null, userData, WebViewIsolation.CreateEnvironmentOptions());
        }
        catch (Exception ex)
        {
            ShowStartupError("未检测到 Microsoft Edge WebView2 运行时，无法显示界面。\n请安装 WebView2 Evergreen Runtime（https://go.microsoft.com/fwlink/p/?LinkId=2124703）后重试。\n\n详情：" + ex.Message);
            return;
        }
        _webviewEnv = env;
        await _webView.EnsureCoreWebView2Async(env);

        WebViewIsolation.AttachLoopbackOnlyGuard(_webView.CoreWebView2);
        _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
        _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
        _webView.CoreWebView2.Settings.IsPasswordAutosaveEnabled = false;
        _webView.CoreWebView2.Settings.IsGeneralAutofillEnabled = false;
        _webView.CoreWebView2.NewWindowRequested += OnNewWindowRequested;
        _webView.CoreWebView2.NavigationStarting += OnMainNavigationStarting;
        _webView.CoreWebView2.PermissionRequested += (_, e) =>
        {
            if (e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead &&
                Uri.TryCreate(e.Uri ?? "", UriKind.Absolute, out var uri) && uri.IsLoopback)
            {
                e.State = CoreWebView2PermissionState.Allow;
            }
        };
        _webView.CoreWebView2.NavigationCompleted += (_, e) =>
        {
            if (e.IsSuccess) NotifyPageState(true);
        };
        _webView.CoreWebView2.WebMessageReceived += async (_, e) =>
        {
            try
            {
                var msg = JsonNode.Parse(e.WebMessageAsJson) as JsonObject;
                string? type = msg?["type"]?.GetValue<string>();
                if (type == "close-action")
                {
                    string action = msg?["action"]?.GetValue<string>() ?? "bg";
                    if (action == "bg")
                    {
                        SaveGeometryToConfig();
                        Hide();
                    }
                    else if (action == "ui-only")
                    {
                        await ShutdownAndExit(false);
                    }
                    else if (action == "quit-all")
                    {
                        await ShutdownAndExit(true);
                    }
                }
                else if (type == "open-viewer")
                {
                    BeginInvoke(new Action(OpenXingyuViewer));
                }
                else if (type == "open-screen-window")
                {
                    BeginInvoke(new Action(OpenScreenWindow));
                }
                else if (type == "dock-screen-window")
                {
                    BeginInvoke(new Action(DockScreenWindow));
                }
                else if (type == "focus-main-window")
                {
                    BeginInvoke(new Action(ShowAndActivate));
                }
                else if (type == "set-quick-hotkey")
                {
                    string? raw = msg?["hotkey"]?.GetValue<string>();
                    BeginInvoke(new Action(() =>
                    {
                        ApplyQuickHotkey(raw, persist: true);
                        NotifyQuickHotkeyStatus();
                    }));
                }
                else if (type == "get-quick-hotkey")
                {
                    BeginInvoke(new Action(NotifyQuickHotkeyStatus));
                }
                else if (type == "hotkey-recording")
                {
                    bool rec = msg?["active"]?.GetValue<bool>() ?? false;
                    BeginInvoke(new Action(() => SetHotkeyRecording(rec)));
                }
                else if (type == "theme-changed")
                {
                    bool dark = string.Equals(msg?["theme"]?.GetValue<string>(), "dark", StringComparison.OrdinalIgnoreCase);
                    BeginInvoke(new Action(() => ApplyThemeToShell(dark)));
                }
            }
            catch { }
        };

        _webReady = true;
        _clipboardBridge = new ClipboardSyncBridge(this);
        _clipboardBridge.Start();
        _webView.CoreWebView2.Navigate(_appUrl);
        if (_openViewerAfterInit)
        {
            _openViewerAfterInit = false;
            BeginInvoke(new Action(OpenXingyuViewer));
        }
    }

    // 通知主界面：独立 :99 窗口 / XINGYU View 是否正在接管 :99 / 主窗口是否可见，前端据此暂停或恢复内嵌 iframe，避免双路 VNC 解码。
    private void NotifyPageState(bool force = false)
    {
        if (!_webReady || _webView.CoreWebView2 == null) return;
        bool viewerActive = _viewer != null && !_viewer.IsDisposed && _viewer.ViewerVisible;
        bool screenPoppedOut = _screenWindow != null && !_screenWindow.IsDisposed && _screenWindow.ScreenVisible;
        bool hostVisible = Visible && WindowState != FormWindowState.Minimized;
        string key = (viewerActive ? "1" : "0") + (screenPoppedOut ? "1" : "0") + (hostVisible ? "1" : "0");
        if (!force && key == _lastPageState) return;
        _lastPageState = key;
        try
        {
            string json = JsonSerializer.Serialize(new { type = "page-state", viewerActive, screenPoppedOut, hostVisible });
            _webView.CoreWebView2.PostWebMessageAsJson(json);
        }
        catch { _lastPageState = ""; }
    }

    private IntPtr GetRootForegroundWindow()
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return IntPtr.Zero;
        IntPtr root = GetAncestor(fg, GA_ROOT);
        return root != IntPtr.Zero ? root : fg;
    }

    private enum WslgWindowKind { None, Claude, Browser }

    private static WslgWindowKind ClassifyWslgWindow(IntPtr root, out string title)
    {
        title = "";
        if (root == IntPtr.Zero) return WslgWindowKind.None;
        var cls = new StringBuilder(128);
        GetClassName(root, cls, cls.Capacity);
        if (!string.Equals(cls.ToString(), "RAIL_WINDOW", StringComparison.OrdinalIgnoreCase)) return WslgWindowKind.None;

        GetWindowThreadProcessId(root, out uint pid);
        if (pid == 0) return WslgWindowKind.None;
        try
        {
            string proc = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName;
            if (!string.Equals(proc, "msrdc", StringComparison.OrdinalIgnoreCase)) return WslgWindowKind.None;
        }
        catch { return WslgWindowKind.None; }

        var sb = new StringBuilder(256);
        GetWindowText(root, sb, sb.Capacity);
        string raw = sb.ToString();
        title = raw;
        if (string.IsNullOrEmpty(raw)) return WslgWindowKind.None;
        if (raw.Contains("中文镜像", StringComparison.OrdinalIgnoreCase)
            || raw.Contains("Claude ZH", StringComparison.OrdinalIgnoreCase))
            return WslgWindowKind.None;
        if (raw.Contains("Google Chrome", StringComparison.OrdinalIgnoreCase)
            || raw.Contains("Chromium", StringComparison.OrdinalIgnoreCase)
            || raw.Contains("Microsoft Edge", StringComparison.OrdinalIgnoreCase)
            || raw.Contains("Firefox", StringComparison.OrdinalIgnoreCase)
            || raw.Contains("Brave", StringComparison.OrdinalIgnoreCase))
            return WslgWindowKind.Browser;

        string core = raw.Trim();
        int idx = core.LastIndexOf(" (", StringComparison.Ordinal);
        if (idx > 0 && core.EndsWith(")", StringComparison.Ordinal))
            core = core[..idx].Trim();
        if (string.Equals(core, "Claude", StringComparison.OrdinalIgnoreCase)
            || core.StartsWith("Claude - ", StringComparison.OrdinalIgnoreCase)
            || core.StartsWith("Claude \u2014 ", StringComparison.OrdinalIgnoreCase)
            || core.StartsWith("Claude \u2013 ", StringComparison.OrdinalIgnoreCase)
            || core.EndsWith(" - Claude", StringComparison.OrdinalIgnoreCase)
            || core.EndsWith(" \u2014 Claude", StringComparison.OrdinalIgnoreCase)
            || core.EndsWith(" \u2013 Claude", StringComparison.OrdinalIgnoreCase))
            return WslgWindowKind.Claude;
        return WslgWindowKind.None;
    }

    private bool IsOurWindowForeground(out bool isScreenWindow, out WslgWindowKind wslgKind, out IntPtr fgRoot, out string fgTitle)
    {
        isScreenWindow = false;
        wslgKind = WslgWindowKind.None;
        fgRoot = IntPtr.Zero;
        fgTitle = "";
        if (!IsHandleCreated || IsDisposed) return false;
        IntPtr root = GetRootForegroundWindow();
        if (root == IntPtr.Zero) return false;
        fgRoot = root;
        if (_quickComposerForm != null && !_quickComposerForm.IsDisposed && _quickComposerForm.OverlayVisible && root == _quickComposerForm.Handle)
            return true;
        if (_screenWindow != null && !_screenWindow.IsDisposed && _screenWindow.ScreenVisible && _screenWindow.WindowState != FormWindowState.Minimized && root == _screenWindow.Handle)
        {
            isScreenWindow = true;
            return true;
        }
        if (Visible && WindowState != FormWindowState.Minimized && root == Handle)
            return true;
        var kind = ClassifyWslgWindow(root, out fgTitle);
        if (kind != WslgWindowKind.None)
        {
            wslgKind = kind;
            return true;
        }
        return false;
    }

    private void EnsureQuickComposerForm()
    {
        if (_webviewEnv == null || (_quickComposerForm != null && !_quickComposerForm.IsDisposed)) return;
        _quickComposerForm = new QuickComposerForm(
            _webviewEnv,
            _rootDir,
            _appPort,
            _isDark,
            () => _quickHotkeySpec,
            (type, val) =>
            {
                if (type == "set-quick-hotkey") { ApplyQuickHotkey(val, persist: true); NotifyQuickHotkeyStatus(); }
                else if (type == "get-quick-hotkey") NotifyQuickHotkeyStatus();
                else if (type == "hotkey-recording") SetHotkeyRecording(val == "1");
            },
            TryHandleQuickHotkey);
    }

    private void ScheduleHotkeySync()
    {
        if (_hotkeyRecording || _allowRealClose || IsDisposed) return;
        if (GetRootForegroundWindow() == IntPtr.Zero)
        {
            _hotkeyReleaseTimer.Stop();
            _hotkeyReleaseTimer.Start();
            return;
        }
        SyncScopedHotkeyToForeground();
    }

    private void SyncScopedHotkeyToForeground()
    {
        if (_hotkeyRecording || _allowRealClose || IsDisposed || !IsHandleCreated)
        {
            _hotkeyReleaseTimer.Stop();
            SetScopedHotkey(false);
            return;
        }
        _hotkeyReleaseTimer.Stop();
        SetScopedHotkey(IsOurWindowForeground(out _, out _, out _, out _));
    }

    private void SetHotkeyRecording(bool recording)
    {
        _hotkeyRecording = recording;
        SyncScopedHotkeyToForeground();
    }

    private void SetScopedHotkey(bool enable)
    {
        if (!IsHandleCreated || IsDisposed) return;
        if (enable && !_hotkeyRegistered && !_hotkeyRecording)
        {
            _hotkeyRegistered = RegisterHotKey(Handle, HOTKEY_QUICK_DESKTOP, _quickHotkeyMods, _quickHotkeyVk);
            _lastHotkeyRegisterOk = _hotkeyRegistered;
            NotifyQuickHotkeyStatus();
        }
        else if (!enable && _hotkeyRegistered)
        {
            try { UnregisterHotKey(Handle, HOTKEY_QUICK_DESKTOP); } catch { }
            _hotkeyRegistered = false;
        }
    }

    internal bool TryHandleQuickHotkey(Keys keyData)
    {
        if (_hotkeyRecording || _allowRealClose) return false;
        if (keyData != _quickHotkeyWinForms) return false;
        DispatchQuickComposer();
        return true;
    }

    private void ApplyQuickHotkey(string? raw, bool persist)
    {
        if (!TryParseHotkey(raw, out var canonical, out var mods, out var vk, out var wfKeys))
        {
            TryParseHotkey(DefaultQuickHotkey, out canonical, out mods, out vk, out wfKeys);
        }
        bool wasRegistered = _hotkeyRegistered;
        if (wasRegistered) SetScopedHotkey(false);

        _quickHotkeySpec = canonical;
        _quickHotkeyMods = mods | MOD_NOREPEAT;
        _quickHotkeyVk = vk;
        _quickHotkeyWinForms = wfKeys;
        _lastHotkeyRegisterOk = null;

        if (persist)
        {
            try
            {
                JsonObject root = File.Exists(_configPath)
                    ? (JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject ?? new JsonObject())
                    : new JsonObject();
                var ui = root["uiState"] as JsonObject ?? new JsonObject();
                ui["quickComposerHotkey"] = _quickHotkeySpec;
                root["uiState"] = ui;
                File.WriteAllText(_configPath + ".tmp", root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), Encoding.UTF8);
                File.Move(_configPath + ".tmp", _configPath, true);
            }
            catch { }
        }
        SyncScopedHotkeyToForeground();
    }

    private void NotifyQuickHotkeyStatus()
    {
        bool? registered = _hotkeyRegistered ? true : _lastHotkeyRegisterOk;
        string json = JsonSerializer.Serialize(new
        {
            type = "quick-hotkey-status",
            hotkey = _quickHotkeySpec,
            registered,
        });
        try
        {
            if (_webReady && _webView.CoreWebView2 != null)
                _webView.CoreWebView2.PostWebMessageAsJson(json);
        }
        catch { }
        try
        {
            _screenWindow?.PostHostMessageJson(json);
        }
        catch { }
        try
        {
            _quickComposerForm?.PostHostMessageJson(json);
        }
        catch { }
    }

    private static bool TryParseHotkey(string? spec, out string canonical, out uint modifiers, out uint vk, out Keys wfKeys)
    {
        canonical = "";
        modifiers = 0;
        vk = 0;
        wfKeys = Keys.None;
        if (string.IsNullOrWhiteSpace(spec)) return false;

        bool ctrl = false, alt = false, shift = false, win = false;
        Keys mainKey = Keys.None;
        string mainLabel = "";

        foreach (var rawPart in spec.Split('+'))
        {
            string token = rawPart.Trim();
            if (token.Length == 0) continue;
            string low = token.ToLowerInvariant();
            if (low == "ctrl" || low == "control") ctrl = true;
            else if (low == "alt" || low == "option") alt = true;
            else if (low == "shift") shift = true;
            else if (low == "win" || low == "meta" || low == "super" || low == "cmd") win = true;
            else
            {
                if (mainKey != Keys.None) return false;
                if (low.Length == 1 && low[0] >= 'a' && low[0] <= 'z')
                {
                    mainKey = Keys.A + (low[0] - 'a');
                    mainLabel = low.ToUpperInvariant();
                }
                else if (low.Length == 1 && low[0] >= '0' && low[0] <= '9')
                {
                    mainKey = Keys.D0 + (low[0] - '0');
                    mainLabel = low;
                }
                else if (low == "space" || low == "spacebar") { mainKey = Keys.Space; mainLabel = "Space"; }
                else if (low == "tab") { mainKey = Keys.Tab; mainLabel = "Tab"; }
                else if (low == "enter" || low == "return") { mainKey = Keys.Enter; mainLabel = "Enter"; }
                else if (low == "`" || low == "backquote") { mainKey = Keys.Oemtilde; mainLabel = "`"; }
                else if (low == "/" || low == "slash") { mainKey = Keys.OemQuestion; mainLabel = "/"; }
                else if (low == "," || low == "comma") { mainKey = Keys.Oemcomma; mainLabel = ","; }
                else if (low == "." || low == "period") { mainKey = Keys.OemPeriod; mainLabel = "."; }
                else if (low == "-" || low == "minus") { mainKey = Keys.OemMinus; mainLabel = "-"; }
                else if (low == "=" || low == "equal") { mainKey = Keys.Oemplus; mainLabel = "="; }
                else if (low == ";" || low == "semicolon") { mainKey = Keys.OemSemicolon; mainLabel = ";"; }
                else if (low == "'" || low == "quote") { mainKey = Keys.OemQuotes; mainLabel = "'"; }
                else if (low == "[" || low == "bracketleft") { mainKey = Keys.OemOpenBrackets; mainLabel = "["; }
                else if (low == "]" || low == "bracketright") { mainKey = Keys.OemCloseBrackets; mainLabel = "]"; }
                else if (low == "\\" || low == "backslash") { mainKey = Keys.OemPipe; mainLabel = "\\"; }
                else if (low.StartsWith("f") && int.TryParse(low[1..], out int fn) && fn >= 1 && fn <= 12)
                {
                    mainKey = Keys.F1 + (fn - 1);
                    mainLabel = $"F{fn}";
                }
                else return false;
            }
        }

        if (mainKey == Keys.None) return false;
        bool isFn = mainKey >= Keys.F1 && mainKey <= Keys.F12;
        if (!ctrl && !alt && !shift && !win && !isFn) return false;

        var parts = new System.Collections.Generic.List<string>(5);
        if (ctrl) { modifiers |= MOD_CONTROL; wfKeys |= Keys.Control; parts.Add("Ctrl"); }
        if (alt) { modifiers |= MOD_ALT; wfKeys |= Keys.Alt; parts.Add("Alt"); }
        if (shift) { modifiers |= MOD_SHIFT; wfKeys |= Keys.Shift; parts.Add("Shift"); }
        if (win) { modifiers |= MOD_WIN; parts.Add("Win"); }
        parts.Add(mainLabel);
        canonical = string.Join("+", parts);
        vk = (uint)mainKey;
        wfKeys |= mainKey;
        return true;
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (TryHandleQuickHotkey(keyData)) return true;
        return base.ProcessCmdKey(ref msg, keyData);
    }

    private void OpenQuickComposerFromTray()
    {
        if (_screenWindow != null && !_screenWindow.IsDisposed && _screenWindow.ScreenVisible && _screenWindow.WindowState != FormWindowState.Minimized && !Visible)
        {
            _screenWindow.ShowScreen();
            _screenWindow.PostQuickComposer(openOnly: true);
            return;
        }
        ShowAndActivate();
        if (!_webReady || _webView.CoreWebView2 == null) return;
        try
        {
            ActiveControl = _webView;
            _webView.Focus();
            _webView.CoreWebView2.PostWebMessageAsJson("{\"type\":\"quick-composer-open\"}");
        }
        catch { }
    }

    private void DispatchQuickComposer()
    {
        if (!IsOurWindowForeground(out bool isScreenWindow, out WslgWindowKind wslgKind, out IntPtr fgRoot, out string fgTitle)) return;
        long now = Environment.TickCount64;
        if (now - _lastQuickDispatchTick < 220) return;
        _lastQuickDispatchTick = now;
        if (_quickComposerForm != null && !_quickComposerForm.IsDisposed && _quickComposerForm.OverlayVisible && fgRoot == _quickComposerForm.Handle)
        {
            _quickComposerForm.HideOverlay(restoreFocus: true);
            return;
        }
        if (isScreenWindow && _screenWindow != null && !_screenWindow.IsDisposed)
        {
            _screenWindow.PostQuickComposer(openOnly: false);
            return;
        }
        if (wslgKind != WslgWindowKind.None)
        {
            // Pop a compact frameless overlay right over the WSLg window without switching back to MainForm.
            EnsureQuickComposerForm();
            if (_quickComposerForm != null && !_quickComposerForm.IsDisposed)
            {
                string source = wslgKind == WslgWindowKind.Browser ? "wslg-browser" : "wslg-native";
                _quickComposerForm.ShowOverlay(fgRoot, source, fgTitle);
                return;
            }
        }
        if (!_webReady || _webView.CoreWebView2 == null) return;
        try
        {
            ActiveControl = _webView;
            _webView.Focus();
            _webView.CoreWebView2.PostWebMessageAsJson("{\"type\":\"quick-composer-toggle\"}");
        }
        catch { }
    }

    private void OpenScreenWindow()
    {
        if (!_useV2 || !_webReady || _webviewEnv == null) return;
        try
        {
            if (_screenWindow == null || _screenWindow.IsDisposed)
            {
                _screenWindow = new ScreenWindowForm(_webviewEnv, _rootDir, _appPort, ShowAndActivate, TryHandleQuickHotkey);
                _screenWindow.VisibilityChanged += _ => { NotifyPageState(true); SyncScopedHotkeyToForeground(); };
                _screenWindow.ActiveStateChanged += _ => ScheduleHotkeySync();
                _screenWindow.HotkeyMessageReceived += (type, val) =>
                {
                    if (type == "set-quick-hotkey") { ApplyQuickHotkey(val, persist: true); NotifyQuickHotkeyStatus(); }
                    else if (type == "get-quick-hotkey") NotifyQuickHotkeyStatus();
                    else if (type == "hotkey-recording") SetHotkeyRecording(val == "1");
                };
                _screenWindow.FormClosed += (_, _) =>
                {
                    _screenWindow = null;
                    SyncScopedHotkeyToForeground();
                    NotifyPageState(true);
                };
            }
            _screenWindow.ShowScreen();
            NotifyPageState(true);
            SyncScopedHotkeyToForeground();
        }
        catch (Exception ex)
        {
            ThemedDialogForm.ShowAlert(this, "打开 :99 独立窗口失败：\n" + ex.Message, "Claude ZH", ThemedDialogKind.Warning, _isDark);
        }
    }

    private void DockScreenWindow()
    {
        if (_screenWindow != null && !_screenWindow.IsDisposed)
        {
            _screenWindow.DockBack();
        }
        ShowAndActivate();
        NotifyPageState(true);
    }

    private void OpenXingyuViewer()
    {
        if (!_webReady || _webviewEnv == null)
        {
            _openViewerAfterInit = true;
            return;
        }
        try
        {
            if (_viewer == null || _viewer.IsDisposed)
            {
                _viewer = new XingyuViewerForm(_webviewEnv, _rootDir);
                _viewer.VisibilityChanged += _ => NotifyPageState(true);
                _viewer.FormClosed += (_, _) => { _viewer = null; NotifyPageState(true); };
            }
            _viewer.ShowViewer();
            NotifyPageState(true);
        }
        catch (Exception ex)
        {
            ThemedDialogForm.ShowAlert(this, "打开 XINGYU View 失败：\n" + ex.Message, "Claude ZH", ThemedDialogKind.Warning, _isDark);
        }
    }

    private string GetLinkOpenMode()
    {
        try
        {
            if (File.Exists(_configPath))
            {
                var root = JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject;
                var mode = root?["uiState"]?["linkOpenMode"]?.GetValue<string>();
                if (mode == "wsl-cdp") return "wsl-cdp";
            }
        }
        catch { }
        // 默认统一走 WSL 内置美区浏览器；旧配置 system/webview 自动迁移过来
        return "wsl";
    }

    private void OpenLinkByMode(string url)
    {
        if (!LinkOpener.IsHttpUrl(url)) return;
        _ = LinkOpener.OpenInWslBrowser(url, GetLinkOpenMode() == "wsl-cdp");
    }

    private void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        try
        {
            if (!LinkOpener.IsHttpUrl(e.Uri)) return;
            e.Handled = true;
            OpenLinkByMode(e.Uri);
        }
        catch { }
    }

    private void OnMainNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        try
        {
            if (!Uri.TryCreate(e.Uri ?? "", UriKind.Absolute, out var uri)) return;
            if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return;
            bool isLocalApp = uri.IsLoopback && (uri.Port == _appPort || uri.Port == 18765);
            if (isLocalApp) return;
            e.Cancel = true;
            OpenLinkByMode(uri.AbsoluteUri);
        }
        catch { }
    }

    private void OnFormClosing(object? sender, FormClosingEventArgs e)
    {
        if (_allowRealClose || e.CloseReason == CloseReason.WindowsShutDown)
        {
            SaveGeometryToConfig();
            return;
        }
        // Native X button clicked! Intercept and show our sleek 3-option close dialog inside the app
        e.Cancel = true;
        SaveGeometryToConfig();
        if (_webReady && _webView.CoreWebView2 != null)
        {
            _webView.CoreWebView2.ExecuteScriptAsync("window.__onNativeCloseRequest && window.__onNativeCloseRequest()");
        }
        else
        {
            Hide();
        }
    }

    private async Task ShutdownAndExit(bool stopWsl)
    {
        _allowRealClose = true;
        _watchdogTimer.Stop();
        _hotkeyReleaseTimer.Stop();
        UnhookForegroundWatcher();
        SetScopedHotkey(false);
        _saveTimer.Stop();
        SaveGeometryToConfig();
        try { _clipboardBridge?.Dispose(); } catch { }
        _clipboardBridge = null;
        try { _screenWindow?.DisposeScreenWindow(); } catch { }
        _screenWindow = null;
        try { _viewer?.DisposeViewer(); } catch { }
        _viewer = null;
        try
        {
            if (_useV2)
            {
                var body = new StringContent(JsonSerializer.Serialize(new { stopWsl = false }), Encoding.UTF8, "application/json");
                await _http.PostAsync($"http://127.0.0.1:{_appPort}/api/shutdown", body);
            }
            else
            {
                var body = new StringContent(JsonSerializer.Serialize(new { stopWsl }), Encoding.UTF8, "application/json");
                await _http.PostAsync("http://127.0.0.1:18765/api/shutdown", body);
            }
        }
        catch { }
        Close();
    }

    private void ShowAndActivate()
    {
        if (!Visible) Show();
        if (_useV2 && _webReady && _webView.CoreWebView2 != null && !_webView.Source.AbsoluteUri.StartsWith(_appUrl, StringComparison.OrdinalIgnoreCase))
        {
            OpenV2Workbench();
        }
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        BringWindowToTop(Handle);
        SetForegroundWindow(Handle);
        Activate();
        if (_webReady && _webView.CoreWebView2 != null)
        {
            _webView.CoreWebView2.ExecuteScriptAsync("document.getElementById('inputBox')?.focus()");
        }
    }

    private void ToggleVisibility()
    {
        if (Visible && WindowState != FormWindowState.Minimized && Form.ActiveForm == this)
        {
            SaveGeometryToConfig();
            Hide();
        }
        else
        {
            ShowAndActivate();
        }
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == ClipboardSyncBridge.WM_CLIPBOARDUPDATE)
        {
            _clipboardBridge?.OnClipboardUpdate();
            return;
        }
        if (m.Msg == WM_ACTIVATEAPP)
        {
            // Run after base WndProc updates foreground state so IsOurWindowForeground sees the new window.
            base.WndProc(ref m);
            ScheduleHotkeySync();
            return;
        }
        if (m.Msg == WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_QUICK_DESKTOP)
        {
            if (!IsOurWindowForeground(out _, out _, out _, out _))
            {
                SetScopedHotkey(false);
                return;
            }
            DispatchQuickComposer();
            return;
        }
        if (m.Msg == (int)AppMessages.WM_APP_TOGGLE)
        {
            ToggleVisibility();
            return;
        }
        if (m.Msg == (int)AppMessages.WM_APP_SHOW)
        {
            ShowAndActivate();
            return;
        }
        if (m.Msg == (int)AppMessages.WM_APP_OPEN_VIEWER)
        {
            if (!_webReady) _openViewerAfterInit = true;
            else OpenXingyuViewer();
            return;
        }
        base.WndProc(ref m);
    }
}

sealed class InAppBrowserForm : Form
{
    private readonly CoreWebView2Environment _env;
    private readonly string _startUrl;
    private readonly WebView2 _webView;
    private readonly TextBox _addressBox;
    private readonly Button _backBtn;
    private readonly Button _forwardBtn;

    public InAppBrowserForm(CoreWebView2Environment env, string startUrl, string iconPath)
    {
        _env = env;
        _startUrl = startUrl;

        Text = "Claude ZH · 应用内浏览器";
        StartPosition = FormStartPosition.CenterParent;
        Size = new Size(1120, 760);
        MinimumSize = new Size(640, 460);
        BackColor = Color.FromArgb(250, 249, 245);
        try { if (File.Exists(iconPath)) Icon = new Icon(iconPath); } catch { }

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.White,
        };

        var bar = new TableLayoutPanel
        {
            Dock = DockStyle.Top,
            Height = 42,
            ColumnCount = 6,
            RowCount = 1,
            Padding = new Padding(8, 6, 8, 6),
            BackColor = Color.FromArgb(250, 249, 245),
        };
        bar.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

        _backBtn = MakeNavButton("←", "后退");
        _forwardBtn = MakeNavButton("→", "前进");
        var reloadBtn = MakeNavButton("↻", "刷新");
        var externalBtn = MakeNavButton("↗", "在 WSL 美区浏览器中打开");
        var closeBtn = MakeNavButton("✕", "关闭");

        _backBtn.Enabled = false;
        _forwardBtn.Enabled = false;

        _addressBox = new TextBox
        {
            Dock = DockStyle.Fill,
            Margin = new Padding(5, 3, 5, 3),
            BorderStyle = BorderStyle.FixedSingle,
            BackColor = Color.White,
            ForeColor = Color.FromArgb(45, 42, 38),
            Font = new Font("Segoe UI", 10.5f),
        };

        bar.Controls.Add(_backBtn, 0, 0);
        bar.Controls.Add(_forwardBtn, 1, 0);
        bar.Controls.Add(reloadBtn, 2, 0);
        bar.Controls.Add(_addressBox, 3, 0);
        bar.Controls.Add(externalBtn, 4, 0);
        bar.Controls.Add(closeBtn, 5, 0);

        Controls.Add(_webView);
        Controls.Add(bar);

        _backBtn.Click += (_, _) => { try { if (_webView.CoreWebView2?.CanGoBack == true) _webView.CoreWebView2.GoBack(); } catch { } };
        _forwardBtn.Click += (_, _) => { try { if (_webView.CoreWebView2?.CanGoForward == true) _webView.CoreWebView2.GoForward(); } catch { } };
        reloadBtn.Click += (_, _) => { try { _webView.CoreWebView2?.Reload(); } catch { } };
        externalBtn.Click += (_, _) => { _ = LinkOpener.OpenInWslBrowser(_webView.Source?.AbsoluteUri ?? _addressBox.Text); };
        closeBtn.Click += (_, _) => Close();
        _addressBox.KeyDown += (_, e) =>
        {
            if (e.KeyCode != Keys.Enter) return;
            e.SuppressKeyPress = true;
            NavigateAddress();
        };
        Load += async (_, _) => await InitBrowserAsync();
    }

    private static Button MakeNavButton(string text, string tip)
    {
        var btn = new Button
        {
            Text = text,
            Width = 32,
            Height = 28,
            Margin = new Padding(2, 0, 2, 0),
            FlatStyle = FlatStyle.Flat,
            BackColor = Color.FromArgb(240, 238, 232),
            ForeColor = Color.FromArgb(60, 56, 52),
            Font = new Font("Segoe UI", 11f),
            Cursor = Cursors.Hand,
            TabStop = false,
        };
        btn.FlatAppearance.BorderSize = 0;
        new ToolTip().SetToolTip(btn, tip);
        return btn;
    }

    private async Task InitBrowserAsync()
    {
        try
        {
            await _webView.EnsureCoreWebView2Async(_env);
            var core = _webView.CoreWebView2;
            WebViewIsolation.AttachLoopbackOnlyGuard(core);
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;

            core.NavigationStarting += (_, e) =>
            {
                if (!WebViewIsolation.IsAllowedRequestUri(e.Uri))
                {
                    e.Cancel = true;
                    _ = LinkOpener.OpenInWslBrowser(e.Uri);
                    return;
                }
                if (LinkOpener.IsHttpUrl(e.Uri)) _addressBox.Text = e.Uri;
            };
            core.NavigationCompleted += (_, _) =>
            {
                try
                {
                    _backBtn.Enabled = core.CanGoBack;
                    _forwardBtn.Enabled = core.CanGoForward;
                    _addressBox.Text = core.Source;
                    if (!string.IsNullOrWhiteSpace(core.DocumentTitle))
                        Text = core.DocumentTitle + " · 应用内浏览器";
                }
                catch { }
            };
            core.DocumentTitleChanged += (_, _) =>
            {
                try
                {
                    if (!string.IsNullOrWhiteSpace(core.DocumentTitle))
                        Text = core.DocumentTitle + " · 应用内浏览器";
                }
                catch { }
            };
            core.NewWindowRequested += (_, e) =>
            {
                try
                {
                    if (!LinkOpener.IsHttpUrl(e.Uri)) return;
                    e.Handled = true;
                    if (!WebViewIsolation.IsAllowedRequestUri(e.Uri))
                    {
                        _ = LinkOpener.OpenInWslBrowser(e.Uri);
                        return;
                    }
                    _webView.CoreWebView2?.Navigate(e.Uri);
                }
                catch { }
            };
            core.Navigate(_startUrl);
        }
        catch (Exception ex)
        {
            ThemedDialogForm.ShowAlert(this, "内置浏览器初始化失败：\n" + ex.Message, "应用内浏览器", ThemedDialogKind.Warning);
            Close();
        }
    }

    private void NavigateAddress()
    {
        string text = _addressBox.Text.Trim();
        if (text.Length == 0) return;
        if (!text.Contains("://")) text = "https://" + text;
        if (!LinkOpener.IsHttpUrl(text)) return;
        try { _webView.CoreWebView2?.Navigate(text); } catch { }
    }
}
