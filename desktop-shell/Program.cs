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

static class Program
{
    const uint WM_APP_TOGGLE = 0x8000 + 101;
    const uint WM_APP_SHOW = 0x8000 + 102;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string? lpClassName, string lpWindowName);
    [DllImport("user32.dll")]
    static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern void SetCurrentProcessExplicitAppUserModelID(string AppID);

    [STAThread]
    static void Main()
    {
        try { SetCurrentProcessExplicitAppUserModelID("ClaudeZH.Mirror.NativeApp"); } catch { }

        bool createdNew;
        using var mutex = new Mutex(true, "Local\\ClaudeZH_NativeShell_SingleInstance", out createdNew);
        if (!createdNew)
        {
            IntPtr existing = FindWindow(null, "Claude ZH");
            if (existing != IntPtr.Zero) PostMessage(existing, WM_APP_SHOW, IntPtr.Zero, IntPtr.Zero);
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
        Application.Run(new MainForm());
    }
}

class MainForm : Form
{
    const uint WM_APP_TOGGLE = 0x8000 + 101;
    const uint WM_APP_SHOW = 0x8000 + 102;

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

    public MainForm()
    {
        _rootDir = ResolveRootDir();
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
        menu.Items.Add("打开 Claude ZH", null, (_, _) => ShowAndActivate());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("仅关镜像服务（保留 VNC / WSL）", null, async (_, _) => await ShutdownAndExit(false));
        menu.Items.Add("全部彻底关闭（含停止 WSL）", null, async (_, _) => await ShutdownAndExit(true));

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

        Resize += (_, _) => ScheduleSaveGeometry();
        Move += (_, _) => ScheduleSaveGeometry();
        Load += async (_, _) => await InitAsync();
        FormClosing += OnFormClosing;
        FormClosed += (_, _) => { _watchdogTimer.Stop(); _tray.Visible = false; _tray.Dispose(); };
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

    private async Task EnsureBackendRunningAsync()
    {
        try
        {
            var r = await _http.GetAsync("http://127.0.0.1:18765/api/vnc-ready");
            if (r.IsSuccessStatusCode) return;
        }
        catch { }

        // Start WSL systemd services & local Node.js server cleanly in background
        try
        {
            Process.Start(new ProcessStartInfo("wsl.exe", "-d claude -u root -- systemctl start mihomo claude-vnc claude-clip-sse")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            });
        }
        catch { }

        try
        {
            Process.Start(new ProcessStartInfo("node", $"\"{Path.Combine(_rootDir, "server.js")}\"")
            {
                WorkingDirectory = _rootDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            });
        }
        catch { }

        for (int i = 0; i < 30; i++)
        {
            await Task.Delay(200);
            try
            {
                var r = await _http.GetAsync("http://127.0.0.1:18765/api/vnc-ready");
                if (r.IsSuccessStatusCode) break;
            }
            catch { }
        }
    }

    private async Task InitAsync()
    {
        await EnsureBackendRunningAsync();

        string userData = Path.Combine(_rootDir, "webview2-data");
        var env = await CoreWebView2Environment.CreateAsync(null, userData);
        await _webView.EnsureCoreWebView2Async(env);

        _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
        _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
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
            }
            catch { }
        };

        _webReady = true;
        _webView.CoreWebView2.Navigate("http://127.0.0.1:18765/");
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
        try
        {
            var body = new StringContent(JsonSerializer.Serialize(new { stopWsl }), Encoding.UTF8, "application/json");
            await _http.PostAsync("http://127.0.0.1:18765/api/shutdown", body);
        }
        catch { }
        Close();
    }

    private void ShowAndActivate()
    {
        if (!Visible) Show();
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
        if (m.Msg == (int)WM_APP_TOGGLE)
        {
            ToggleVisibility();
            return;
        }
        if (m.Msg == (int)WM_APP_SHOW)
        {
            ShowAndActivate();
            return;
        }
        base.WndProc(ref m);
    }
}
