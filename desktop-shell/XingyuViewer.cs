using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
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

static class XingyuNative
{
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
    [DllImport("user32.dll")]
    public static extern bool ReleaseCapture();
    [DllImport("user32.dll")]
    public static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    [DllImport("dwmapi.dll")]
    public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    public static void FocusWindow(IntPtr h)
    {
        ShowWindow(h, 9);
        SwitchToThisWindow(h, true);
        BringWindowToTop(h);
        SetForegroundWindow(h);
    }
}

class XingyuDarkColorTable : ProfessionalColorTable
{
    static readonly Color Bg = Color.FromArgb(24, 25, 29);
    static readonly Color Border = Color.FromArgb(50, 54, 62);
    static readonly Color Hover = Color.FromArgb(38, 41, 48);
    public override Color ToolStripDropDownBackground => Bg;
    public override Color ImageMarginGradientBegin => Bg;
    public override Color ImageMarginGradientMiddle => Bg;
    public override Color ImageMarginGradientEnd => Bg;
    public override Color MenuBorder => Border;
    public override Color MenuItemBorder => Hover;
    public override Color MenuItemSelected => Hover;
    public override Color MenuItemSelectedGradientBegin => Hover;
    public override Color MenuItemSelectedGradientEnd => Hover;
    public override Color MenuItemPressedGradientBegin => Hover;
    public override Color MenuItemPressedGradientEnd => Hover;
}

// 40px 自绘极简标题栏：橙色品牌标记 + 标题 + 连接状态小圆点 + 三个现代窗口按钮（最小化/最大化/关闭）。
class XingyuTitleBar : Control
{
    public event Action? MinimizeClicked;
    public event Action? MaximizeClicked;
    public event Action? CloseClicked;
    public event Action? MenuRequested;

    static readonly Color Orange = Color.FromArgb(224, 122, 95);
    static readonly Color TextHi = Color.FromArgb(236, 238, 242);
    static readonly Color TextSub = Color.FromArgb(150, 157, 168);
    static readonly Color IconBase = Color.FromArgb(174, 180, 191);
    static readonly Color IconHover = Color.FromArgb(240, 242, 245);
    static readonly Color HoverBg = Color.FromArgb(35, 37, 44);
    static readonly Color PressBg = Color.FromArgb(45, 48, 57);
    static readonly Color CloseHover = Color.FromArgb(217, 58, 64);
    static readonly Color ClosePress = Color.FromArgb(190, 45, 52);
    static readonly Color BgTop = Color.FromArgb(22, 23, 27);
    static readonly Color BgBottom = Color.FromArgb(17, 18, 21);

    static readonly SolidBrush TextHiBrush = new(TextHi);
    static readonly SolidBrush TextSubBrush = new(TextSub);
    static readonly SolidBrush IconBaseBrush = new(IconBase);
    static readonly SolidBrush IconHoverBrush = new(IconHover);
    static readonly SolidBrush WhiteBrush = new(Color.White);
    static readonly StringFormat TitleFormat = new(StringFormat.GenericTypographic)
    {
        Alignment = StringAlignment.Near,
        LineAlignment = StringAlignment.Center,
        FormatFlags = StringFormatFlags.NoWrap | StringFormatFlags.NoClip
    };

    readonly Font _fTitle = new("Segoe UI", 10f, FontStyle.Bold, GraphicsUnit.Point);
    readonly Font _fTitleLight = new("Segoe UI", 10f, FontStyle.Regular, GraphicsUnit.Point);
    string _state = "connecting";
    bool _maximized;
    int _hover = -1, _down = -1;
    readonly Rectangle[] _rects = new Rectangle[3];

    public XingyuTitleBar()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        BackColor = BgBottom;
    }

    public void SetState(string state)
    {
        state ??= "connecting";
        if (_state == state) return;
        _state = state;
        Invalidate();
    }

    public void SetMaximized(bool max)
    {
        if (_maximized == max) return;
        _maximized = max;
        Invalidate();
    }

    void ComputeRects()
    {
        int h = 30, w = 42, gap = 4, right = Width - 8;
        int y = (Height - h) / 2;
        for (int i = 2; i >= 0; i--)
        {
            right -= w;
            _rects[i] = new Rectangle(right, y, w, h);
            right -= gap;
        }
    }

    int HitTest(Point p)
    {
        for (int i = 0; i < 3; i++) if (_rects[i].Contains(p)) return i;
        return -1;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        ComputeRects();
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

        using (var bg = new LinearGradientBrush(new Rectangle(0, 0, Width, Height), BgTop, BgBottom, LinearGradientMode.Vertical))
            g.FillRectangle(bg, ClientRectangle);

        // 品牌标记
        float cy = Height / 2f;
        const float br = 6.8f;
        const float bx = 15f + br;
        using (var pen = new Pen(Orange, 2.1f) { StartCap = LineCap.Round, EndCap = LineCap.Round })
        {
            for (int i = 0; i < 6; i++)
            {
                double a = Math.PI / 6 + i * Math.PI / 3;
                float dx0 = (float)Math.Cos(a) * br, dy0 = (float)Math.Sin(a) * br;
                g.DrawLine(pen, bx - dx0, cy - dy0, bx + dx0, cy + dy0);
            }
        }

        // 标题：XINGYU 粗体 + View 轻字重灰
        float tx = bx + br + 10f;
        const string brandText = "XINGYU";
        const string brandSub = "View";
        float tw1 = g.MeasureString(brandText, _fTitle, 400, TitleFormat).Width;
        float tw2 = g.MeasureString(brandSub, _fTitleLight, 400, TitleFormat).Width;
        g.DrawString(brandText, _fTitle, TextHiBrush, new RectangleF(tx, 0, tw1 + 4, Height), TitleFormat);
        g.DrawString(brandSub, _fTitleLight, TextSubBrush, new RectangleF(tx + tw1 + 1f, 0, tw2 + 4, Height), TitleFormat);
        float tw = tw1 + 1f + tw2;

        // 状态小圆点（绿=已连接，黄=连接中，红=已断开）
        Color dot = _state switch
        {
            "connected" => Color.FromArgb(74, 222, 128),
            "disconnected" => Color.FromArgb(248, 113, 113),
            _ => Color.FromArgb(251, 191, 36)
        };
        float dx = tx + tw + 10f;
        using (var halo = new SolidBrush(Color.FromArgb(30, dot)))
            g.FillEllipse(halo, dx - 3f, cy - 6f, 12f, 12f);
        using (var b = new SolidBrush(dot))
            g.FillEllipse(b, dx, cy - 3f, 6f, 6f);

        // 窗口按钮
        for (int i = 0; i < 3; i++)
        {
            var r = _rects[i];
            bool hover = _hover == i;
            bool down = _down == i;
            Color fill = Color.Transparent;
            if (i == 2 && hover) fill = down ? ClosePress : CloseHover;
            else if (down) fill = PressBg;
            else if (hover) fill = HoverBg;
            if (fill.A > 0)
            {
                using var path = Rounded(r, 8f);
                using var b = new SolidBrush(fill);
                g.FillPath(b, path);
            }
            Color ic = (i == 2 && hover) ? Color.White : (hover ? IconHover : IconBase);
            using var pen = new Pen(ic, 1.25f)
            {
                StartCap = LineCap.Round,
                EndCap = LineCap.Round,
                LineJoin = LineJoin.Round
            };
            float mx = r.X + r.Width / 2f;
            float my = r.Y + r.Height / 2f;
            if (i == 0)
            {
                g.DrawLine(pen, mx - 5f, my, mx + 5f, my);
            }
            else if (i == 1)
            {
                if (_maximized)
                {
                    using var p1 = Rounded(new RectangleF(mx - 4.5f, my - 3.5f, 8f, 8f), 1.6f);
                    g.DrawPath(pen, p1);
                    g.DrawLines(pen, new[]
                    {
                        new PointF(mx - 1.5f, my - 5.5f),
                        new PointF(mx + 4.5f, my - 5.5f),
                        new PointF(mx + 4.5f, my + 0.5f)
                    });
                }
                else
                {
                    using var p2 = Rounded(new RectangleF(mx - 5f, my - 5f, 10f, 10f), 2f);
                    g.DrawPath(pen, p2);
                }
            }
            else
            {
                g.DrawLine(pen, mx - 4.5f, my - 4.5f, mx + 4.5f, my + 4.5f);
                g.DrawLine(pen, mx + 4.5f, my - 4.5f, mx - 4.5f, my + 4.5f);
            }
        }

        // 底部细分隔线
        g.SmoothingMode = SmoothingMode.None;
        using var line = new Pen(Color.FromArgb(34, 36, 43), 1f);
        g.DrawLine(line, 0, Height - 1, Width, Height - 1);
    }

    static GraphicsPath Rounded(RectangleF r, float radius)
    {
        float d = radius * 2;
        var p = new GraphicsPath();
        p.AddArc(r.X, r.Y, d, d, 180, 90);
        p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        int idx = HitTest(e.Location);
        if (idx != _hover) { _hover = idx; Invalidate(); }
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        base.OnMouseLeave(e);
        _hover = -1;
        _down = -1;
        Invalidate();
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        base.OnMouseDown(e);
        if (e.Button == MouseButtons.Right)
        {
            MenuRequested?.Invoke();
            return;
        }
        if (e.Button != MouseButtons.Left) return;
        int idx = HitTest(e.Location);
        if (idx >= 0)
        {
            _down = idx;
            Capture = true;
            Invalidate();
            return;
        }
        XingyuNative.ReleaseCapture();
        XingyuNative.SendMessage(FindForm()?.Handle ?? Handle, 0x00A1, (IntPtr)2, IntPtr.Zero);
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        base.OnMouseUp(e);
        if (e.Button != MouseButtons.Left) return;
        int idx = HitTest(e.Location);
        int down = _down;
        _down = -1;
        Capture = false;
        Invalidate();
        if (down < 0 || idx != down) return;
        if (idx == 0) MinimizeClicked?.Invoke();
        else if (idx == 1) MaximizeClicked?.Invoke();
        else if (idx == 2) CloseClicked?.Invoke();
    }

    protected override void OnMouseDoubleClick(MouseEventArgs e)
    {
        base.OnMouseDoubleClick(e);
        if (e.Button == MouseButtons.Left && HitTest(e.Location) < 0)
            MaximizeClicked?.Invoke();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _fTitle.Dispose();
            _fTitleLight.Dispose();
        }
        base.Dispose(disposing);
    }
}

// 内嵌于 ClaudeZH.exe 的 XINGYU View：40px 自绘标题栏 + 1600×900 原始画面（1:1）。
// 复用主程序的 WebView2 环境与进程：首次打开后关闭只是隐藏并断开 :99 解码，再次打开秒开。
class XingyuViewerForm : Form
{
    const int WM_NCHITTEST = 0x0084;
    const int HTCLIENT = 1;
    const int HTLEFT = 10, HTRIGHT = 11, HTTOP = 12, HTTOPLEFT = 13, HTTOPRIGHT = 14;
    const int HTBOTTOM = 15, HTBOTTOMLEFT = 16, HTBOTTOMRIGHT = 17;
    const int BorderSize = 6;
    const int TitleBarHeight = 40;
    const int ContentWidth = 1600, ContentHeight = 900;

    const string ErrorPageHtml = """
<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#141518;overflow:hidden}
body{display:flex;align-items:center;justify-content:center;color:#E6E8EC;font-family:'Segoe UI','Microsoft YaHei UI',sans-serif;user-select:none}
.box{text-align:center;transform:translateY(-12px)}
.spark{width:46px;height:46px;margin:0 auto 18px;border-radius:14px;background:rgba(224,122,95,.12);display:flex;align-items:center;justify-content:center;color:#E07A5F;font-size:23px}
.t{font-size:16px;font-weight:600;letter-spacing:.2px}
.s{margin-top:8px;font-size:12.5px;color:#8B929E}
.dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:#FBBF24;margin-right:6px;vertical-align:1px;animation:p 1.2s infinite}
@keyframes p{0%,100%{opacity:.35}50%{opacity:1}}
</style></head><body><div class="box"><div class="spark">✳</div><div class="t">正在连接后台屏 :99…</div><div class="s"><span class="dot"></span>WSL 虚拟屏或 noVNC 尚未就绪，自动重试中</div></div><script>setTimeout(function(){try{window.chrome.webview.postMessage({type:'retry'})}catch(e){}},1500);</script></body></html>
""";

    const string InjectScript = """
(function () {
  var post = function (m) { try { window.chrome.webview.postMessage(m); } catch (e) {} };
  window.addEventListener('keydown', function (e) {
    if (e.key === 'F11') { e.preventDefault(); post({ type: 'toggle-fullscreen' }); }
    else if (e.key === 'Escape') { post({ type: 'escape' }); }
  }, true);
  function bind() {
    var rfb = window.__rfb;
    if (rfb && !window.__xvyBound) {
      window.__xvyBound = true;
      rfb.addEventListener('connect', function () { post({ type: 'status', state: 'connected' }); });
      rfb.addEventListener('disconnect', function () { post({ type: 'status', state: 'disconnected' }); });
      rfb.addEventListener('securityfailure', function () { post({ type: 'status', state: 'disconnected' }); });
      if (rfb._rfbConnectionState === 'connected') post({ type: 'status', state: 'connected' });
      else if (rfb._rfbConnectionState === 'disconnected') post({ type: 'status', state: 'disconnected' });
      return;
    }
    setTimeout(bind, 60);
  }
  bind();
})();
""";

    readonly CoreWebView2Environment _env;
    readonly string _configPath;
    readonly WebView2 _web;
    readonly XingyuTitleBar _bar;
    readonly ContextMenuStrip _menu;
    readonly System.Windows.Forms.Timer _saveTimer;
    bool _fullscreen;
    bool _webReady;
    bool _initStarted;
    bool _centered;
    bool _allowClose;
    bool _showingError;
    bool _visible;
    bool _hasSavedBounds;
    Rectangle _restoreBounds;

    public event Action<bool>? VisibilityChanged;

    public bool ViewerVisible => _visible && Visible;

    public XingyuViewerForm(CoreWebView2Environment env, string rootDir)
    {
        _env = env;
        _configPath = Path.Combine(rootDir, "config.json");
        Text = "XINGYU View";
        BackColor = Color.FromArgb(13, 14, 16);
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        DoubleBuffered = true;
        Padding = new Padding(BorderSize);
        MinimumSize = new Size(806, 546);
        ShowInTaskbar = true;

        string iconPath = Path.Combine(rootDir, "claude-zh.ico");
        if (File.Exists(iconPath))
        {
            try { Icon = new Icon(iconPath); } catch { }
        }

        _menu = BuildMenu();
        ContextMenuStrip BuildMenu()
        {
            var m = new ContextMenuStrip
            {
                ShowImageMargin = false,
                BackColor = Color.FromArgb(24, 25, 29),
                ForeColor = Color.FromArgb(229, 231, 235),
                Font = new Font("Segoe UI", 9.5f, FontStyle.Regular, GraphicsUnit.Point),
                Renderer = new ToolStripProfessionalRenderer(new XingyuDarkColorTable()),
                Padding = new Padding(4)
            };
            var full = new ToolStripMenuItem("全屏 / 退出全屏   F11") { ForeColor = Color.FromArgb(229, 231, 235) };
            full.Click += (_, _) => ToggleFullscreen();
            var reset = new ToolStripMenuItem("恢复 1:1 默认大小  1600×900") { ForeColor = Color.FromArgb(229, 231, 235) };
            reset.Click += (_, _) => ResetDefaultSize();
            var close = new ToolStripMenuItem("隐藏窗口   Alt+F4") { ForeColor = Color.FromArgb(229, 231, 235) };
            close.Click += (_, _) => HideViewer();
            m.Items.Add(full);
            m.Items.Add(reset);
            m.Items.Add(new ToolStripSeparator());
            m.Items.Add(close);
            return m;
        }

        RestoreGeometryFromConfig();

        _saveTimer = new System.Windows.Forms.Timer { Interval = 450 };
        _saveTimer.Tick += (_, _) => { _saveTimer.Stop(); SaveGeometryToConfig(); };

        _bar = new XingyuTitleBar { Dock = DockStyle.Top, Height = TitleBarHeight };
        _bar.MinimizeClicked += () => { if (WindowState != FormWindowState.Minimized) WindowState = FormWindowState.Minimized; };
        _bar.MaximizeClicked += ToggleMaximize;
        _bar.CloseClicked += HideViewer;
        _bar.MenuRequested += () => _menu.Show(Cursor.Position);

        _web = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(20, 21, 24)
        };
        Controls.Add(_web);
        Controls.Add(_bar);

        Resize += (_, _) =>
        {
            _bar.SetMaximized(WindowState == FormWindowState.Maximized && !_fullscreen);
            ScheduleSaveGeometry();
        };
        Move += (_, _) => ScheduleSaveGeometry();
    }

    void ScheduleSaveGeometry()
    {
        if (!Visible || _fullscreen || WindowState == FormWindowState.Minimized) return;
        _saveTimer.Stop();
        _saveTimer.Start();
    }

    void RestoreGeometryFromConfig()
    {
        Rectangle def = DefaultBounds();
        int x = def.X, y = def.Y, w = def.Width, h = def.Height;
        bool maximized = false;
        try
        {
            if (File.Exists(_configPath))
            {
                var root = JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject;
                var ui = root?["uiState"] as JsonObject;
                if (ui != null && ui["viewerW"] != null && ui["viewerH"] != null)
                {
                    w = ui["viewerW"]!.GetValue<int>();
                    h = ui["viewerH"]!.GetValue<int>();
                    if (ui["viewerX"] != null) x = ui["viewerX"]!.GetValue<int>();
                    if (ui["viewerY"] != null) y = ui["viewerY"]!.GetValue<int>();
                    if (ui["viewerMax"] != null) maximized = ui["viewerMax"]!.GetValue<bool>();
                    _hasSavedBounds = true;
                }
            }
        }
        catch { }

        w = Math.Clamp(w, 806, 4000);
        h = Math.Clamp(h, 546, 2600);
        Rectangle vs = SystemInformation.VirtualScreen;
        if (x < vs.Left - 20 || x > vs.Right - 140) x = def.X;
        if (y < vs.Top - 20 || y > vs.Bottom - 100) y = def.Y;

        Bounds = new Rectangle(x, y, w, h);
        _restoreBounds = Bounds;
        if (maximized)
        {
            MaximizedBounds = Screen.FromRectangle(Bounds).WorkingArea;
            WindowState = FormWindowState.Maximized;
        }
    }

    void SaveGeometryToConfig()
    {
        try
        {
            Rectangle b = _fullscreen
                ? _restoreBounds
                : (WindowState == FormWindowState.Normal ? Bounds : RestoreBounds);
            if (b.Width < 400 || b.Height < 300) return;

            JsonObject root = File.Exists(_configPath)
                ? (JsonNode.Parse(File.ReadAllText(_configPath, Encoding.UTF8)) as JsonObject ?? new JsonObject())
                : new JsonObject();
            var ui = root["uiState"] as JsonObject ?? new JsonObject();
            ui["viewerX"] = b.X;
            ui["viewerY"] = b.Y;
            ui["viewerW"] = b.Width;
            ui["viewerH"] = b.Height;
            ui["viewerMax"] = !_fullscreen && WindowState == FormWindowState.Maximized;
            root["uiState"] = ui;

            string tmp = _configPath + ".viewer.tmp";
            File.WriteAllText(tmp, root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), Encoding.UTF8);
            File.Move(tmp, _configPath, true);
        }
        catch { }
    }

    Rectangle DefaultBounds()
    {
        var wa = Screen.PrimaryScreen!.WorkingArea;
        int pad = BorderSize;
        int cw = Math.Max(640, Math.Min(ContentWidth, wa.Width - pad * 2 - 80));
        int ch = Math.Max(400, Math.Min(ContentHeight, wa.Height - TitleBarHeight - pad * 2 - 80));
        int w = cw + pad * 2, h = TitleBarHeight + ch + pad * 2;
        return new Rectangle(wa.X + (wa.Width - w) / 2, wa.Y + (wa.Height - h) / 2, w, h);
    }

    public void ShowViewer()
    {
        if (IsDisposed) return;
        bool wasVisible = Visible;
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;

        if (!_centered)
        {
            _centered = true;
            if (!_hasSavedBounds)
            {
                var wa = Screen.FromHandle(Handle).WorkingArea;
                if (Bounds.Width > wa.Width || Bounds.Height > wa.Height)
                {
                    int cw = Math.Min(ContentWidth, wa.Width - BorderSize * 2 - 40);
                    int ch = Math.Min(ContentHeight, wa.Height - TitleBarHeight - BorderSize * 2 - 40);
                    Bounds = new Rectangle(wa.X + (wa.Width - (cw + BorderSize * 2)) / 2,
                        wa.Y + (wa.Height - (TitleBarHeight + ch + BorderSize * 2)) / 2,
                        cw + BorderSize * 2, TitleBarHeight + ch + BorderSize * 2);
                }
            }
        }

        if (!_initStarted)
        {
            _initStarted = true;
            _ = InitWebViewAsync();
        }
        else if (_webReady && !wasVisible)
        {
            NavigateToVnc();
        }

        BeginInvoke(new Action(() =>
        {
            if (!Visible) return;
            Activate();
            XingyuNative.FocusWindow(Handle);
            _web.Focus();
        }));

        SetVisibleState(true, wasVisible);
    }

    public void HideViewer()
    {
        if (!Visible && !_visible) return;
        _saveTimer.Stop();
        SaveGeometryToConfig();
        if (_fullscreen)
        {
            _fullscreen = false;
            WindowState = FormWindowState.Normal;
            MaximizedBounds = Rectangle.Empty;
            _bar.Visible = true;
            Padding = new Padding(BorderSize);
            _bar.SetMaximized(false);
            if (_restoreBounds.Width > 200 && _restoreBounds.Height > 200) Bounds = _restoreBounds;
        }
        if (Visible) Hide();
        if (_webReady)
        {
            _showingError = false;
            try { _web.CoreWebView2.Navigate("about:blank"); } catch { }
        }
        _bar.SetState("connecting");
        SetVisibleState(false, true);
    }

    public void DisposeViewer()
    {
        _saveTimer.Stop();
        SaveGeometryToConfig();
        _saveTimer.Dispose();
        _allowClose = true;
        try { if (!IsDisposed) Close(); } catch { }
        try { Dispose(); } catch { }
    }

    void SetVisibleState(bool visible, bool notify)
    {
        bool changed = _visible != visible;
        _visible = visible;
        if (notify && changed) VisibilityChanged?.Invoke(visible);
    }

    void ResetDefaultSize()
    {
        _fullscreen = false;
        _bar.Visible = true;
        Padding = new Padding(BorderSize);
        MaximizedBounds = Rectangle.Empty;
        WindowState = FormWindowState.Normal;
        Bounds = DefaultBounds();
        _restoreBounds = Bounds;
        _bar.SetMaximized(false);
        SaveGeometryToConfig();
        Activate();
        _web.Focus();
    }

    void ToggleMaximize()
    {
        if (_fullscreen) return;
        if (WindowState == FormWindowState.Maximized)
        {
            WindowState = FormWindowState.Normal;
        }
        else
        {
            MaximizedBounds = Screen.FromHandle(Handle).WorkingArea;
            WindowState = FormWindowState.Maximized;
        }
        _bar.SetMaximized(WindowState == FormWindowState.Maximized);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try
        {
            int corner = 2; // DWMWCP_ROUND
            XingyuNative.DwmSetWindowAttribute(Handle, 33, ref corner, sizeof(int));
        }
        catch { }
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCHITTEST)
        {
            base.WndProc(ref m);
            if ((int)m.Result == HTCLIENT)
            {
                long lp = (long)m.LParam;
                int sx = (short)(lp & 0xFFFF);
                int sy = (short)((lp >> 16) & 0xFFFF);
                var p = PointToClient(new Point(sx, sy));
                int w = ClientSize.Width, h = ClientSize.Height;
                int b = BorderSize;
                bool left = p.X < b, right = p.X >= w - b, top = p.Y < b, bottom = p.Y >= h - b;
                if (left && top) m.Result = (IntPtr)HTTOPLEFT;
                else if (right && top) m.Result = (IntPtr)HTTOPRIGHT;
                else if (left && bottom) m.Result = (IntPtr)HTBOTTOMLEFT;
                else if (right && bottom) m.Result = (IntPtr)HTBOTTOMRIGHT;
                else if (left) m.Result = (IntPtr)HTLEFT;
                else if (right) m.Result = (IntPtr)HTRIGHT;
                else if (top) m.Result = (IntPtr)HTTOP;
                else if (bottom) m.Result = (IntPtr)HTBOTTOM;
            }
            return;
        }
        base.WndProc(ref m);
    }

    async Task InitWebViewAsync()
    {
        try
        {
            await _web.EnsureCoreWebView2Async(_env);
            _webReady = true;
            var core = _web.CoreWebView2;
            WebViewIsolation.AttachLoopbackOnlyGuard(core);
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = true;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;

            await core.AddScriptToExecuteOnDocumentCreatedAsync(InjectScript);
            core.NavigationCompleted += (_, e) =>
            {
                if (_showingError) return;
                if (!e.IsSuccess && Visible) ShowConnectionError();
            };
            core.WebMessageReceived += (s, e) =>
            {
                try
                {
                    using var doc = JsonDocument.Parse(e.WebMessageAsJson);
                    var rootEl = doc.RootElement;
                    string type = rootEl.TryGetProperty("type", out var t) ? (t.GetString() ?? "") : "";
                    if (type == "status")
                    {
                        string state = rootEl.TryGetProperty("state", out var st) ? (st.GetString() ?? "connecting") : "connecting";
                        BeginInvoke(new Action(() => { if (!_showingError) _bar.SetState(state); }));
                    }
                    else if (type == "toggle-fullscreen")
                    {
                        BeginInvoke(new Action(ToggleFullscreen));
                    }
                    else if (type == "escape" && _fullscreen)
                    {
                        BeginInvoke(new Action(ToggleFullscreen));
                    }
                    else if (type == "retry" && _showingError && Visible)
                    {
                        BeginInvoke(new Action(() =>
                        {
                            if (!_showingError || !Visible) return;
                            _showingError = false;
                            NavigateToVnc();
                        }));
                    }
                }
                catch { }
            };

            if (Visible) NavigateToVnc();
        }
        catch (Exception ex)
        {
            if (!IsDisposed && Visible)
            {
                ThemedDialogForm.ShowAlert(this, "无法初始化 XINGYU View（WebView2）：\n" + ex.Message, "XINGYU View", ThemedDialogKind.Error);
                HideViewer();
            }
        }
    }

    void ShowConnectionError()
    {
        if (_showingError || !_webReady) return;
        _showingError = true;
        _bar.SetState("disconnected");
        try { _web.CoreWebView2.NavigateToString(ErrorPageHtml); } catch { }
    }

    void NavigateToVnc()
    {
        if (!_webReady) return;
        _showingError = false;
        _bar.SetState("connecting");
        string url = $"http://127.0.0.1:6080/vnc_clean.html?scale=true&compression=0&quality=9&v=hwcursor2&t={DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}";
        try { _web.CoreWebView2.Navigate(url); } catch { }
        try { _web.Focus(); } catch { }
    }

    void ToggleFullscreen()
    {
        if (!_fullscreen)
        {
            _restoreBounds = Bounds;
            _fullscreen = true;
            WindowState = FormWindowState.Normal;
            _bar.Visible = false;
            Padding = new Padding(0);
            MaximizedBounds = Screen.FromHandle(Handle).Bounds;
            WindowState = FormWindowState.Maximized;
            _bar.SetMaximized(false);
        }
        else
        {
            _fullscreen = false;
            var restore = _restoreBounds;
            WindowState = FormWindowState.Normal;
            MaximizedBounds = Rectangle.Empty;
            BeginInvoke(new Action(() =>
            {
                _bar.Visible = true;
                Padding = new Padding(BorderSize);
                Bounds = restore;
                _bar.SetMaximized(false);
                _web.Focus();
            }));
        }
        _web.Focus();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using var pen = new Pen(Color.FromArgb(44, 47, 56), 1f);
        using var path = new GraphicsPath();
        float d = 16;
        var r = new RectangleF(0.5f, 0.5f, ClientSize.Width - 1f, ClientSize.Height - 1f);
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        g.DrawPath(pen, path);
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!_allowClose && e.CloseReason != CloseReason.WindowsShutDown && e.CloseReason != CloseReason.ApplicationExitCall)
        {
            e.Cancel = true;
            HideViewer();
            return;
        }
        base.OnFormClosing(e);
    }
}