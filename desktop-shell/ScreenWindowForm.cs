using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ClaudeZH;

/// <summary>
/// Independent companion window for the :99 desktop screen (?window=screen).
/// Keeps its own monitor placement, size, and topmost state while following MainForm's lifecycle:
/// closing this window simply hides/docks :99 back into MainForm; exiting MainForm disposes this window.
/// </summary>
sealed class ScreenWindowForm : Form
{
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool BringWindowToTop(IntPtr hWnd);

    private readonly CoreWebView2Environment _env;
    private readonly string _configPath;
    private readonly string _indexHtmlPath;
    private readonly string _screenUrl;
    private readonly int _appPort;
    private readonly WebView2 _webView;
    private readonly System.Windows.Forms.Timer _saveTimer;
    private readonly Action _onFocusMain;
    private readonly Func<Keys, bool>? _onTryHandleHotkey;
    private bool _webReady;
    private bool _navigated;
    private string _loadedBundleStamp = "";
    private bool _allowClose;
    private bool _visible;

    public event Action<bool>? VisibilityChanged;
    public event Action<bool>? ActiveStateChanged;
    public event Action<string, string?>? HotkeyMessageReceived;

    public bool ScreenVisible => _visible && Visible;

    public ScreenWindowForm(
        CoreWebView2Environment env,
        string rootDir,
        int appPort,
        Action onFocusMain,
        Func<Keys, bool>? onTryHandleHotkey = null)
    {
        _env = env;
        _appPort = appPort;
        _configPath = Path.Combine(rootDir, "config.json");
        _indexHtmlPath = Path.Combine(rootDir, "v2", "dist", "index.html");
        _screenUrl = $"http://127.0.0.1:{appPort}/?window=screen";
        _onFocusMain = onFocusMain;
        _onTryHandleHotkey = onTryHandleHotkey;

        Text = "Claude ZH · :99 画面";
        BackColor = Color.FromArgb(18, 16, 14);
        MinimumSize = new Size(640, 420);
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = true;
        KeyPreview = true;

        string iconPath = Path.Combine(rootDir, "claude-zh.ico");
        if (File.Exists(iconPath))
        {
            try { Icon = new Icon(iconPath); } catch { }
        }

        RestoreGeometryFromConfig();

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(18, 16, 14),
        };
        Controls.Add(_webView);

        _saveTimer = new System.Windows.Forms.Timer { Interval = 450 };
        _saveTimer.Tick += (_, _) => { _saveTimer.Stop(); SaveGeometryToConfig(); };

        Resize += (_, _) => ScheduleSaveGeometry();
        Move += (_, _) => ScheduleSaveGeometry();
        Activated += (_, _) => ActiveStateChanged?.Invoke(true);
        Deactivate += (_, _) => ActiveStateChanged?.Invoke(false);
        Load += async (_, _) => await InitWebViewAsync();
    }

    public void ShowScreen()
    {
        _visible = true;
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        BringWindowToTop(Handle);
        SetForegroundWindow(Handle);
        Activate();
        if (_webReady && (!_navigated || IsBundleStale()))
        {
            NavigateToScreen();
        }
        NotifyTopmost();
        VisibilityChanged?.Invoke(true);
    }

    public void DockBack()
    {
        SaveGeometryToConfig();
        _visible = false;
        Hide();
        VisibilityChanged?.Invoke(false);
        ActiveStateChanged?.Invoke(false);
    }

    public void PostQuickComposer(bool openOnly)
    {
        if (!_webReady || _webView.CoreWebView2 == null) return;
        try
        {
            ActiveControl = _webView;
            _webView.Focus();
            string type = openOnly ? "quick-composer-open" : "quick-composer-toggle";
            _webView.CoreWebView2.PostWebMessageAsJson($"{{\"type\":\"{type}\"}}");
        }
        catch { }
    }

    public void PostHostMessageJson(string json)
    {
        if (!_webReady || _webView.CoreWebView2 == null) return;
        try { _webView.CoreWebView2.PostWebMessageAsJson(json); } catch { }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        WindowThemeChrome.ApplyWindowChrome(
            this,
            dark: true,
            customCaption: Color.FromArgb(18, 16, 14),
            customBorder: Color.FromArgb(46, 40, 34),
            customText: Color.FromArgb(238, 230, 218));
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (_onTryHandleHotkey?.Invoke(keyData) == true) return true;
        return base.ProcessCmdKey(ref msg, keyData);
    }

    public void DisposeScreenWindow()
    {
        _allowClose = true;
        _saveTimer.Stop();
        SaveGeometryToConfig();
        try { Close(); } catch { }
        try { Dispose(); } catch { }
    }

    private void ScheduleSaveGeometry()
    {
        if (!Visible || WindowState == FormWindowState.Minimized) return;
        _saveTimer.Stop();
        _saveTimer.Start();
    }

    private void RestoreGeometryFromConfig()
    {
        int x = 180, y = 90, w = 1280, h = 760;
        bool maximized = false;
        bool topmost = false;
        try
        {
            if (File.Exists(_configPath))
            {
                var root = JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject;
                var ui = root?["uiState"] as JsonObject;
                if (ui != null)
                {
                    if (ui["screenWinX"] != null) x = ui["screenWinX"]!.GetValue<int>();
                    if (ui["screenWinY"] != null) y = ui["screenWinY"]!.GetValue<int>();
                    if (ui["screenWinW"] != null) w = ui["screenWinW"]!.GetValue<int>();
                    if (ui["screenWinH"] != null) h = ui["screenWinH"]!.GetValue<int>();
                    if (ui["screenWinMax"] != null) maximized = ui["screenWinMax"]!.GetValue<bool>();
                    if (ui["screenWinTop"] != null) topmost = ui["screenWinTop"]!.GetValue<bool>();
                }
            }
        }
        catch { }

        w = Math.Clamp(w, 640, 4000);
        h = Math.Clamp(h, 420, 2600);

        Rectangle vs = SystemInformation.VirtualScreen;
        if (x < vs.Left - 20 || x > vs.Right - 140) x = vs.Left + Math.Max(20, (Screen.PrimaryScreen!.WorkingArea.Width - w) / 2);
        if (y < vs.Top - 20 || y > vs.Bottom - 100) y = vs.Top + Math.Max(20, (Screen.PrimaryScreen!.WorkingArea.Height - h) / 2);

        Bounds = new Rectangle(x, y, w, h);
        TopMost = topmost;
        if (maximized) WindowState = FormWindowState.Maximized;
    }

    private void SaveGeometryToConfig()
    {
        try
        {
            Rectangle b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            if (b.Width < 500 || b.Height < 360) return;

            JsonObject root = File.Exists(_configPath)
                ? (JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject ?? new JsonObject())
                : new JsonObject();
            var ui = root["uiState"] as JsonObject ?? new JsonObject();
            ui["screenWinX"] = b.X;
            ui["screenWinY"] = b.Y;
            ui["screenWinW"] = b.Width;
            ui["screenWinH"] = b.Height;
            ui["screenWinMax"] = WindowState == FormWindowState.Maximized;
            ui["screenWinTop"] = TopMost;
            root["uiState"] = ui;

            File.WriteAllText(_configPath + ".tmp", root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), Encoding.UTF8);
            File.Move(_configPath + ".tmp", _configPath, true);
        }
        catch { }
    }

    private void NotifyTopmost()
    {
        if (!_webReady || _webView.CoreWebView2 == null) return;
        try
        {
            string json = JsonSerializer.Serialize(new { type = "screen-topmost", topmost = TopMost });
            _webView.CoreWebView2.PostWebMessageAsJson(json);
        }
        catch { }
    }

    private string ReadBundleStamp()
    {
        try
        {
            if (File.Exists(_indexHtmlPath))
                return File.ReadAllText(_indexHtmlPath, Encoding.UTF8);
        }
        catch { }
        return "";
    }

    private bool IsBundleStale()
    {
        string current = ReadBundleStamp();
        return current.Length > 0 && _loadedBundleStamp.Length > 0 && !string.Equals(current, _loadedBundleStamp, StringComparison.Ordinal);
    }

    private void NavigateToScreen()
    {
        if (!_webReady || _webView.CoreWebView2 == null) return;
        _navigated = true;
        _loadedBundleStamp = ReadBundleStamp();
        try { _webView.CoreWebView2.Navigate(_screenUrl); } catch { }
    }

    private async Task InitWebViewAsync()
    {
        try
        {
            await _webView.EnsureCoreWebView2Async(_env);
            var core = _webView.CoreWebView2;
            WebViewIsolation.AttachLoopbackOnlyGuard(core);
            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.PermissionRequested += (_, e) =>
            {
                if (e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead &&
                    Uri.TryCreate(e.Uri ?? "", UriKind.Absolute, out var uri) && uri.IsLoopback)
                {
                    e.State = CoreWebView2PermissionState.Allow;
                }
            };
            core.NewWindowRequested += (_, e) =>
            {
                try
                {
                    if (!LinkOpener.IsHttpUrl(e.Uri)) return;
                    e.Handled = true;
                    _ = LinkOpener.OpenInWslBrowser(e.Uri, false);
                }
                catch { }
            };
            core.NavigationStarting += (_, e) =>
            {
                try
                {
                    if (!Uri.TryCreate(e.Uri ?? "", UriKind.Absolute, out var uri)) return;
                    if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return;
                    bool isLocal = uri.IsLoopback && (uri.Port == _appPort || uri.Port == 18765 || uri.Port == 6080);
                    if (isLocal) return;
                    e.Cancel = true;
                    _ = LinkOpener.OpenInWslBrowser(uri.AbsoluteUri, false);
                }
                catch { }
            };
            core.WebMessageReceived += (_, e) =>
            {
                try
                {
                    var msg = JsonNode.Parse(e.WebMessageAsJson) as JsonObject;
                    string? type = msg?["type"]?.GetValue<string>();
                    if (type == "dock-screen-window")
                    {
                        BeginInvoke(new Action(DockBack));
                    }
                    else if (type == "toggle-screen-topmost")
                    {
                        BeginInvoke(new Action(() =>
                        {
                            TopMost = !TopMost;
                            SaveGeometryToConfig();
                            NotifyTopmost();
                        }));
                    }
                    else if (type == "focus-main-window")
                    {
                        BeginInvoke(_onFocusMain);
                    }
                    else if (type == "screen-ready")
                    {
                        BeginInvoke(new Action(NotifyTopmost));
                    }
                    else if (type == "get-quick-hotkey")
                    {
                        BeginInvoke(new Action(() => HotkeyMessageReceived?.Invoke("get-quick-hotkey", null)));
                    }
                    else if (type == "set-quick-hotkey")
                    {
                        string? hk = msg?["hotkey"]?.GetValue<string>();
                        BeginInvoke(new Action(() => HotkeyMessageReceived?.Invoke("set-quick-hotkey", hk)));
                    }
                    else if (type == "hotkey-recording")
                    {
                        bool rec = msg?["active"]?.GetValue<bool>() ?? false;
                        BeginInvoke(new Action(() => HotkeyMessageReceived?.Invoke("hotkey-recording", rec ? "1" : "0")));
                    }
                }
                catch { }
            };
            _webReady = true;
            if (Visible) NavigateToScreen();
        }
        catch (Exception ex)
        {
            if (!IsDisposed && Visible)
            {
                ThemedDialogForm.ShowAlert(this, "无法初始化 :99 独立窗口（WebView2）：\n" + ex.Message, "Claude ZH", ThemedDialogKind.Warning, darkOverride: true);
                DockBack();
            }
        }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!_allowClose && e.CloseReason != CloseReason.WindowsShutDown && e.CloseReason != CloseReason.ApplicationExitCall)
        {
            e.Cancel = true;
            DockBack();
            return;
        }
        base.OnFormClosing(e);
    }
}
