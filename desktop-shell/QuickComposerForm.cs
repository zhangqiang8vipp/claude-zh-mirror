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
/// Frameless always-on-top floating quick composer (?window=quick-composer).
/// Appears directly over the active WSLg Claude Desktop or WSLg Browser window
/// so Ctrl+T never pulls focus back to the full Claude ZH workbench.
/// </summary>
sealed class QuickComposerForm : Form
{
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")]
    static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")]
    static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")]
    static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")]
    static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")]
    static extern bool IsWindow(IntPtr hWnd);
    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [StructLayout(LayoutKind.Sequential)]
    struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    const int DWMWCP_ROUND = 2;
    const int DefaultWidth = 600;
    const int DefaultHeight = 108;
    const int MinHeight = 96;
    const int MaxHeight = 280;

    private readonly CoreWebView2Environment _env;
    private readonly string _configPath;
    private readonly string _indexHtmlPath;
    private readonly string _overlayUrl;
    private readonly int _appPort;
    private readonly WebView2 _webView;
    private readonly Func<Keys, bool>? _onTryHandleHotkey;
    private readonly Func<string> _getHotkeySpec;
    private readonly Action<string, string?> _onHotkeyMessage;
    private bool _webReady;
    private bool _navigated;
    private bool _pageLoaded;
    private bool _allowClose;
    private bool _isDark;
    private string _loadedBundleStamp = "";
    private string? _pendingPayloadJson;
    private IntPtr _targetHwnd = IntPtr.Zero;
    private long _shownAtTick;
    private bool _anchorReady;
    private int _anchoredBottomY;
    private bool _hasSavedPosition;
    private int _savedX;
    private int _savedBottomY;
    private bool _isDragging;
    private bool _dragMoved;
    private POINT _dragCursorStart;
    private Point _dragFormStart;
    private readonly System.Windows.Forms.Timer _focusTimer;
    private int _focusAttempt;

    public bool OverlayVisible => Visible;

    public QuickComposerForm(
        CoreWebView2Environment env,
        string rootDir,
        int appPort,
        bool isDark,
        Func<string> getHotkeySpec,
        Action<string, string?> onHotkeyMessage,
        Func<Keys, bool>? onTryHandleHotkey = null)
    {
        _env = env;
        _appPort = appPort;
        _isDark = isDark;
        _getHotkeySpec = getHotkeySpec;
        _onHotkeyMessage = onHotkeyMessage;
        _onTryHandleHotkey = onTryHandleHotkey;
        _configPath = Path.Combine(rootDir, "config.json");
        _indexHtmlPath = Path.Combine(rootDir, "v2", "dist", "index.html");
        _overlayUrl = $"http://127.0.0.1:{appPort}/?window=quick-composer";
        LoadPositionFromConfig();

        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        KeyPreview = true;
        Width = DefaultWidth;
        Height = DefaultHeight;
        var bg = isDark ? Color.FromArgb(33, 29, 24) : Color.FromArgb(255, 253, 249);
        BackColor = bg;

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = bg,
        };
        Controls.Add(_webView);

        _focusTimer = new System.Windows.Forms.Timer { Interval = 120 };
        _focusTimer.Tick += (_, _) =>
        {
            _focusTimer.Stop();
            if (_allowClose || !Visible || _isDragging) return;
            // Only re-assert focus if the window actually lost foreground (e.g., WSLg keyup race);
            // never reset ActiveControl while visible or Chromium will blur the textarea.
            if (GetForegroundWindow() != Handle)
            {
                ForceActivateAndFocusWebView(onlyIfNotForeground: true);
            }
            else if (_webReady && _pageLoaded && _webView.CoreWebView2 != null)
            {
                EnsureDomTextareaFocus();
            }
            if (_focusAttempt == 0)
            {
                _focusAttempt = 1;
                _focusTimer.Interval = 120;
                _focusTimer.Start();
            }
        };

        Deactivate += (_, _) =>
        {
            if (_allowClose || !Visible || _isDragging) return;
            // Ignore transient focus handoff immediately after ShowOverlay.
            if (Environment.TickCount64 - _shownAtTick < 260) return;
            HideOverlay(restoreFocus: false);
        };
        Load += async (_, _) => await InitWebViewAsync();
    }

    protected override CreateParams CreateParams
    {
        get
        {
            const int WS_EX_TOOLWINDOW = 0x00000080;
            const int WS_EX_TOPMOST = 0x00000008;
            var cp = base.CreateParams;
            cp.ExStyle |= WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
            return cp;
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try
        {
            int pref = DWMWCP_ROUND;
            DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref pref, sizeof(int));
        }
        catch { }
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (keyData == Keys.Escape)
        {
            HideOverlay(restoreFocus: true);
            return true;
        }
        if (_onTryHandleHotkey?.Invoke(keyData) == true) return true;
        return base.ProcessCmdKey(ref msg, keyData);
    }

    public void ApplyTheme(bool dark, bool notifyWeb = false)
    {
        bool changed = _isDark != dark;
        _isDark = dark;
        var bg = dark ? Color.FromArgb(33, 29, 24) : Color.FromArgb(255, 253, 249);
        BackColor = bg;
        try { _webView.DefaultBackgroundColor = bg; } catch { }
        if (notifyWeb && changed && _webReady && _pageLoaded && _webView.CoreWebView2 != null)
        {
            try
            {
                _webView.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new
                {
                    type = "host-theme",
                    theme = dark ? "dark" : "light",
                }));
            }
            catch { }
        }
    }

    public void ShowOverlay(IntPtr targetHwnd, string source, string targetTitle)
    {
        _targetHwnd = targetHwnd;
        _shownAtTick = Environment.TickCount64;
        PositionOverTarget(targetHwnd);

        string payload = JsonSerializer.Serialize(new
        {
            type = "quick-composer-open",
            source,
            targetHwnd = targetHwnd.ToInt64().ToString(),
            targetTitle,
            hotkey = _getHotkeySpec(),
        });

        if (!Visible) Show();
        ScheduleFocusInput();

        if (_webReady && (!_navigated || IsBundleStale()))
        {
            _pendingPayloadJson = payload;
            _pageLoaded = false;
            NavigateToOverlay();
            return;
        }

        if (_webReady && _pageLoaded && _webView.CoreWebView2 != null)
        {
            try { _webView.CoreWebView2.PostWebMessageAsJson(payload); } catch { }
        }
        else
        {
            _pendingPayloadJson = payload;
        }
    }

    public void ReshowOverlay(string? errorText = null)
    {
        _shownAtTick = Environment.TickCount64;
        if (_targetHwnd != IntPtr.Zero && IsWindow(_targetHwnd))
            PositionOverTarget(_targetHwnd);
        if (!Visible) Show();
        ScheduleFocusInput();
        if (_webReady && _pageLoaded && _webView.CoreWebView2 != null && !string.IsNullOrEmpty(errorText))
        {
            try
            {
                _webView.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new
                {
                    type = "quick-composer-error",
                    error = errorText,
                }));
            }
            catch { }
        }
    }

    private void ScheduleFocusInput()
    {
        _focusTimer.Stop();
        _focusAttempt = 0;
        ForceActivateAndFocusWebView(onlyIfNotForeground: false);
        _focusTimer.Interval = 120;
        _focusTimer.Start();
    }

    private void EnsureDomTextareaFocus()
    {
        if (_webReady && _pageLoaded && _webView.CoreWebView2 != null)
        {
            try
            {
                _ = _webView.CoreWebView2.ExecuteScriptAsync(
                    "(() => { const el = document.getElementById('quick-desktop-composer-input'); if (el && !el.disabled && document.activeElement !== el) { el.focus(); const n = el.value.length; el.setSelectionRange(n, n); } })()");
            }
            catch { }
        }
    }

    private void ForceActivateAndFocusWebView(bool onlyIfNotForeground)
    {
        if (_allowClose || !Visible || IsDisposed) return;
        uint myThread = GetCurrentThreadId();
        IntPtr fg = GetForegroundWindow();
        if (onlyIfNotForeground && fg == Handle) return;

        uint fgPid;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
        bool attached = false;
        try
        {
            if (fgThread != 0 && fgThread != myThread)
                attached = AttachThreadInput(myThread, fgThread, true);
            BringWindowToTop(Handle);
            SetForegroundWindow(Handle);
            Activate();
            if (ActiveControl != _webView) ActiveControl = _webView;
            if (!_webView.ContainsFocus)
            {
                _webView.Select();
                _webView.Focus();
            }
        }
        catch { }
        finally
        {
            if (attached) AttachThreadInput(myThread, fgThread, false);
        }
        EnsureDomTextareaFocus();
    }

    public void HideOverlay(bool restoreFocus)
    {
        _focusTimer.Stop();
        IntPtr target = _targetHwnd;
        // Reset ActiveControl while hidden so the next Show() cleanly triggers WebView2 MoveFocus once.
        try { ActiveControl = null; } catch { }
        if (Visible) Hide();
        if (restoreFocus && target != IntPtr.Zero && IsWindow(target))
        {
            try { SetForegroundWindow(target); } catch { }
        }
    }

    public void PostHostMessageJson(string json)
    {
        if (!_webReady || _webView.CoreWebView2 == null) return;
        try { _webView.CoreWebView2.PostWebMessageAsJson(json); } catch { }
    }

    public void DisposeOverlay()
    {
        _allowClose = true;
        try { _focusTimer.Stop(); _focusTimer.Dispose(); } catch { }
        try { Close(); } catch { }
        try { Dispose(); } catch { }
    }

    private void PositionOverTarget(IntPtr targetHwnd)
    {
        Rectangle work = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1920, 1080);
        int width = DefaultWidth;
        int height = Math.Clamp(Height > 0 ? Height : DefaultHeight, MinHeight, MaxHeight);

        if (_hasSavedPosition)
        {
            Rectangle probe = new Rectangle(_savedX, _savedBottomY - height, width, height);
            Rectangle savedWork = Screen.FromRectangle(probe).WorkingArea;
            width = Math.Min(DefaultWidth, Math.Max(420, savedWork.Width - 32));
            int sx = Math.Clamp(_savedX, savedWork.Left + 8, Math.Max(savedWork.Left + 8, savedWork.Right - width - 8));
            int sy = Math.Clamp(_savedBottomY - height, savedWork.Top + 8, Math.Max(savedWork.Top + 8, savedWork.Bottom - height - 8));
            Bounds = new Rectangle(sx, sy, width, height);
            _anchoredBottomY = sy + height;
            _anchorReady = true;
            return;
        }

        int x = work.Left + (work.Width - width) / 2;
        int y = work.Bottom - height - Math.Min(96, Math.Max(42, work.Height / 10));

        if (targetHwnd != IntPtr.Zero && IsWindow(targetHwnd) && GetWindowRect(targetHwnd, out RECT r))
        {
            int rw = r.Right - r.Left;
            int rh = r.Bottom - r.Top;
            if (rw >= 320 && rh >= 240)
            {
                work = Screen.FromHandle(targetHwnd).WorkingArea;
                width = Math.Min(DefaultWidth, Math.Max(420, work.Width - 32));
                x = r.Left + (rw - width) / 2;
                int bottomPad = Math.Min(92, Math.Max(34, rh / 10));
                y = r.Bottom - height - bottomPad;
            }
        }

        x = Math.Clamp(x, work.Left + 12, Math.Max(work.Left + 12, work.Right - width - 12));
        y = Math.Clamp(y, work.Top + 12, Math.Max(work.Top + 12, work.Bottom - height - 12));
        Bounds = new Rectangle(x, y, width, height);
        _anchoredBottomY = y + height;
        _anchorReady = true;
    }

    private void BeginDrag()
    {
        if (!GetCursorPos(out _dragCursorStart)) return;
        _dragFormStart = Location;
        _dragMoved = false;
        _isDragging = true;
    }

    private void UpdateDrag()
    {
        if (!_isDragging || !GetCursorPos(out POINT now)) return;
        int nx = _dragFormStart.X + (now.X - _dragCursorStart.X);
        int ny = _dragFormStart.Y + (now.Y - _dragCursorStart.Y);
        Rectangle vs = SystemInformation.VirtualScreen;
        nx = Math.Clamp(nx, vs.Left, Math.Max(vs.Left, vs.Right - Width));
        ny = Math.Clamp(ny, vs.Top, Math.Max(vs.Top, vs.Bottom - Height));
        if (Math.Abs(nx - _dragFormStart.X) >= 3 || Math.Abs(ny - _dragFormStart.Y) >= 3)
            _dragMoved = true;
        Location = new Point(nx, ny);
        _anchoredBottomY = ny + Height;
        _anchorReady = true;
    }

    private void EndDrag()
    {
        if (!_isDragging) return;
        _isDragging = false;
        if (!_dragMoved) return;
        _hasSavedPosition = true;
        _savedX = Left;
        _savedBottomY = Top + Height;
        _anchoredBottomY = _savedBottomY;
        _anchorReady = true;
        SavePositionToConfig();
    }

    private void ResetPosition()
    {
        _isDragging = false;
        _hasSavedPosition = false;
        ClearSavedPositionInConfig();
        PositionOverTarget(_targetHwnd);
    }

    private void LoadPositionFromConfig()
    {
        try
        {
            if (!File.Exists(_configPath)) return;
            var root = JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject;
            var ui = root?["uiState"] as JsonObject;
            if (ui?["quickWinX"] == null || ui["quickWinBottomY"] == null) return;
            int sx = ui["quickWinX"]!.GetValue<int>();
            int sb = ui["quickWinBottomY"]!.GetValue<int>();
            Rectangle vs = SystemInformation.VirtualScreen;
            if (sx < vs.Left - 40 || sx > vs.Right - 120 || sb < vs.Top + 60 || sb > vs.Bottom + 40) return;
            _savedX = sx;
            _savedBottomY = sb;
            _hasSavedPosition = true;
        }
        catch { }
    }

    private void SavePositionToConfig()
    {
        try
        {
            JsonObject root = File.Exists(_configPath)
                ? (JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject ?? new JsonObject())
                : new JsonObject();
            var ui = root["uiState"] as JsonObject ?? new JsonObject();
            ui["quickWinX"] = _savedX;
            ui["quickWinBottomY"] = _savedBottomY;
            root["uiState"] = ui;
            File.WriteAllText(_configPath + ".tmp", root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), Encoding.UTF8);
            File.Move(_configPath + ".tmp", _configPath, true);
        }
        catch { }
    }

    private void ClearSavedPositionInConfig()
    {
        try
        {
            if (!File.Exists(_configPath)) return;
            var root = JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject;
            var ui = root?["uiState"] as JsonObject;
            if (ui == null) return;
            ui.Remove("quickWinX");
            ui.Remove("quickWinBottomY");
            root!["uiState"] = ui;
            File.WriteAllText(_configPath + ".tmp", root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), Encoding.UTF8);
            File.Move(_configPath + ".tmp", _configPath, true);
        }
        catch { }
    }

    private void ApplyDynamicHeight(int rawHeight)
    {
        int nextH = Math.Clamp(rawHeight, MinHeight, MaxHeight);
        if (Math.Abs(nextH - Height) < 3) return;
        Rectangle work = _targetHwnd != IntPtr.Zero && IsWindow(_targetHwnd)
            ? Screen.FromHandle(_targetHwnd).WorkingArea
            : (Screen.FromHandle(Handle).WorkingArea);
        int nextY = _anchorReady ? _anchoredBottomY - nextH : Top;
        nextY = Math.Clamp(nextY, work.Top + 12, Math.Max(work.Top + 12, work.Bottom - nextH - 12));
        Bounds = new Rectangle(Left, nextY, Width, nextH);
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

    private void NavigateToOverlay()
    {
        if (!_webReady || _webView.CoreWebView2 == null) return;
        _navigated = true;
        _loadedBundleStamp = ReadBundleStamp();
        try { _webView.CoreWebView2.Navigate(_overlayUrl); } catch { }
    }

    private async Task InitWebViewAsync()
    {
        try
        {
            await _webView.EnsureCoreWebView2Async(_env);
            var core = _webView.CoreWebView2;
            WebViewIsolation.AttachLoopbackOnlyGuard(core);
            core.Settings.AreDefaultContextMenusEnabled = false;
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
            core.NavigationStarting += (_, e) =>
            {
                try
                {
                    if (!Uri.TryCreate(e.Uri ?? "", UriKind.Absolute, out var uri)) return;
                    if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return;
                    bool isLocal = uri.IsLoopback && (uri.Port == _appPort || uri.Port == 18765);
                    if (isLocal) return;
                    e.Cancel = true;
                }
                catch { }
            };
            core.NavigationCompleted += (_, _) =>
            {
                _pageLoaded = true;
                if (!string.IsNullOrEmpty(_pendingPayloadJson))
                {
                    string json = _pendingPayloadJson;
                    _pendingPayloadJson = null;
                    BeginInvoke(new Action(() =>
                    {
                        try { _webView.CoreWebView2?.PostWebMessageAsJson(json); } catch { }
                        if (Visible) ScheduleFocusInput();
                    }));
                }
            };
            core.WebMessageReceived += (_, e) =>
            {
                try
                {
                    var msg = JsonNode.Parse(e.WebMessageAsJson) as JsonObject;
                    string type = msg?["type"]?.GetValue<string>() ?? "";
                    if (type == "quick-composer-dismiss")
                    {
                        bool restoreFocus = msg?["restoreFocus"]?.GetValue<bool>() ?? false;
                        BeginInvoke(new Action(() => HideOverlay(restoreFocus)));
                    }
                    else if (type == "quick-composer-show")
                    {
                        BeginInvoke(new Action(() => ReshowOverlay()));
                    }
                    else if (type == "quick-composer-resize")
                    {
                        int h = msg?["height"]?.GetValue<int>() ?? DefaultHeight;
                        BeginInvoke(new Action(() => ApplyDynamicHeight(h)));
                    }
                    else if (type == "quick-composer-drag-start")
                    {
                        BeginInvoke(new Action(BeginDrag));
                    }
                    else if (type == "quick-composer-drag-move")
                    {
                        BeginInvoke(new Action(UpdateDrag));
                    }
                    else if (type == "quick-composer-drag-end")
                    {
                        BeginInvoke(new Action(EndDrag));
                    }
                    else if (type == "quick-composer-reset-pos")
                    {
                        BeginInvoke(new Action(ResetPosition));
                    }
                    else if (type == "theme-changed")
                    {
                        bool dark = string.Equals(msg?["theme"]?.GetValue<string>(), "dark", StringComparison.OrdinalIgnoreCase);
                        BeginInvoke(new Action(() => ApplyTheme(dark)));
                    }
                    else if (type == "set-quick-hotkey" || type == "get-quick-hotkey" || type == "hotkey-recording")
                    {
                        string? val = type == "set-quick-hotkey"
                            ? msg?["hotkey"]?.GetValue<string>()
                            : (type == "hotkey-recording" ? ((msg?["active"]?.GetValue<bool>() ?? false) ? "1" : "0") : null);
                        BeginInvoke(new Action(() => _onHotkeyMessage(type, val)));
                    }
                }
                catch { }
            };
            _webReady = true;
            NavigateToOverlay();
        }
        catch { }
    }
}
