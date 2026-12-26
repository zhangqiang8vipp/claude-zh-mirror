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
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
            var payload = JsonSerializer.Serialize(new { mode = cdp ? "cdp" : "normal", url });
            using var body = new StringContent(payload, Encoding.UTF8, "application/json");
            using var res = await http.PostAsync("http://127.0.0.1:18765/api/open-wsl-chrome", body);
            return res.IsSuccessStatusCode;
        }
        catch { return false; }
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

    private readonly string _rootDir;
    private readonly string _configPath;
    private readonly string _iconPath;
    private readonly WebView2 _webView;
    private readonly NotifyIcon _tray;
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(2) };
    private readonly System.Windows.Forms.Timer _saveTimer;
    private readonly System.Windows.Forms.Timer _watchdogTimer;
    private bool _watchdogBusy = false;
    private bool _allowRealClose = false;
    private bool _webReady = false;
    private CoreWebView2Environment? _webviewEnv;
    private XingyuViewerForm? _viewer;
    private bool _openViewerAfterInit;
    private readonly bool _useV2;
    private readonly int _appPort;
    private readonly string _appUrl;
    private string _lastPageState = "";

    public MainForm(bool openViewerOnStart = false, bool forceLegacy = false)
    {
        _openViewerAfterInit = openViewerOnStart;
        _rootDir = ResolveRootDir();
        _useV2 = !forceLegacy
            && File.Exists(Path.Combine(_rootDir, "v2", "server", "index.mjs"))
            && File.Exists(Path.Combine(_rootDir, "v2", "dist", "index.html"));
        _appPort = _useV2 ? 18780 : 18765;
        _appUrl = $"http://127.0.0.1:{_appPort}/";
        _configPath = Path.Combine(_rootDir, "config.json");
        _iconPath = Path.Combine(_rootDir, "claude-zh.ico");

        Text = "Claude ZH";
        BackColor = Color.FromArgb(250, 249, 245);
        MinimumSize = new Size(460, 460);
        StartPosition = FormStartPosition.Manual;

        Icon? appIcon = File.Exists(_iconPath) ? new Icon(_iconPath) : null;
        if (appIcon != null) Icon = appIcon;

        RestoreGeometryFromConfig();

        _webView = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(250, 249, 245) };
        Controls.Add(_webView);

        // System Tray Icon
        var menu = new ContextMenuStrip();
        menu.Items.Add(_useV2 ? "打开 Claude ZH 2.0 工作台" : "打开 Claude ZH", null, (_, _) => ShowAndActivate());
        if (_useV2)
        {
            menu.Items.Add("切回旧版工作台（v1.9.16 兼容）", null, (_, _) => _ = OpenLegacyWorkbenchAsync());
        }
        menu.Items.Add("打开 XINGYU View（:99 交互窗口）", null, (_, _) => OpenXingyuViewer());
        menu.Items.Add(new ToolStripSeparator());
        if (_useV2)
        {
            menu.Items.Add("隐藏窗口（保留本地服务）", null, (_, _) => { SaveGeometryToConfig(); Hide(); });
            menu.Items.Add("彻底关闭 Claude ZH 2.0", null, async (_, _) => await ShutdownAndExit(false));
        }
        else
        {
            menu.Items.Add("仅关镜像服务（保留 VNC / WSL）", null, async (_, _) => await ShutdownAndExit(false));
            menu.Items.Add("全部彻底关闭（含停止 WSL）", null, async (_, _) => await ShutdownAndExit(true));
        }

        _tray = new NotifyIcon
        {
            Icon = appIcon ?? SystemIcons.Application,
            Text = "Claude ZH（双击打开 / Alt+Shift+Q 呼出）",
            Visible = true,
            ContextMenuStrip = menu
        };
        _tray.DoubleClick += (_, _) => ShowAndActivate();

        _saveTimer = new System.Windows.Forms.Timer { Interval = 450 };
        _saveTimer.Tick += (_, _) => { _saveTimer.Stop(); SaveGeometryToConfig(); };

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

        Resize += (_, _) => { ScheduleSaveGeometry(); NotifyPageState(); };
        Move += (_, _) => ScheduleSaveGeometry();
        VisibleChanged += (_, _) => NotifyPageState();
        Load += async (_, _) => await InitAsync();
        FormClosing += OnFormClosing;
        FormClosed += (_, _) =>
        {
            _watchdogTimer.Stop();
            try { _viewer?.DisposeViewer(); } catch { }
            _viewer = null;
            _tray.Visible = false;
            _tray.Dispose();
        };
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

    private static Process? StartNodeHidden(string scriptPath, string workDir)
    {
        try
        {
            return Process.Start(new ProcessStartInfo("node", $"\"{scriptPath}\"")
            {
                WorkingDirectory = workDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            });
        }
        catch { return null; }
    }

    private async Task EnsureBackendRunningAsync()
    {
        if (_useV2)
        {
            if (await PingAsync($"http://127.0.0.1:{_appPort}/api/ping")) return;
            StartNodeHidden(Path.Combine(_rootDir, "v2", "server", "index.mjs"), _rootDir);
            await PingAsync($"http://127.0.0.1:{_appPort}/api/ping", attempts: 40, delayMs: 200);
            return;
        }
        await EnsureLegacyBackendAsync();
    }

    private async Task EnsureLegacyBackendAsync()
    {
        if (await PingAsync("http://127.0.0.1:18765/api/vnc-ready")) return;

        // Legacy v1.9.16 path: WSL systemd services + local Node.js server.
        try
        {
            Process.Start(new ProcessStartInfo("wsl.exe", "-d claude -u root -- systemctl start mihomo claude-vnc claude-clip-sse claude-x99-control")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            });
        }
        catch { }

        StartNodeHidden(Path.Combine(_rootDir, "server.js"), _rootDir);
        await PingAsync("http://127.0.0.1:18765/api/vnc-ready", attempts: 40, delayMs: 200);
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
        var env = await CoreWebView2Environment.CreateAsync(null, userData);
        _webviewEnv = env;
        await _webView.EnsureCoreWebView2Async(env);

        _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
        _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
        _webView.CoreWebView2.Settings.IsPasswordAutosaveEnabled = false;
        _webView.CoreWebView2.Settings.IsGeneralAutofillEnabled = false;
        _webView.CoreWebView2.NewWindowRequested += OnNewWindowRequested;
        _webView.CoreWebView2.NavigationStarting += OnMainNavigationStarting;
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
            }
            catch { }
        };

        _webReady = true;
        _webView.CoreWebView2.Navigate(_appUrl);
        if (_openViewerAfterInit)
        {
            _openViewerAfterInit = false;
            BeginInvoke(new Action(OpenXingyuViewer));
        }
    }

    // 通知主界面：XINGYU View 是否正在接管 :99 / 主窗口是否可见，前端据此暂停或恢复分栏 iframe，避免双路 VNC 解码。
    private void NotifyPageState(bool force = false)
    {
        if (!_webReady || _webView.CoreWebView2 == null) return;
        bool viewerActive = _viewer != null && !_viewer.IsDisposed && _viewer.ViewerVisible;
        bool hostVisible = Visible && WindowState != FormWindowState.Minimized;
        string key = (viewerActive ? "1" : "0") + (hostVisible ? "1" : "0");
        if (!force && key == _lastPageState) return;
        _lastPageState = key;
        try
        {
            string json = JsonSerializer.Serialize(new { type = "page-state", viewerActive, hostVisible });
            _webView.CoreWebView2.PostWebMessageAsJson(json);
        }
        catch { _lastPageState = ""; }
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
            MessageBox.Show(this, "打开 XINGYU View 失败：\n" + ex.Message, "Claude ZH",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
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
        _saveTimer.Stop();
        SaveGeometryToConfig();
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
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;

            core.NavigationStarting += (_, e) =>
            {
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
                    _webView.CoreWebView2?.Navigate(e.Uri);
                }
                catch { }
            };
            core.Navigate(_startUrl);
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, "内置浏览器初始化失败：" + ex.Message, "应用内浏览器",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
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
