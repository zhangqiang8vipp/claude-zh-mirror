using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace XingyuView;

static class Native
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string? lpClassName, string? lpWindowName);
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
    [DllImport("dwmapi.dll")]
    public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    public static void FocusExisting()
    {
        IntPtr h = IntPtr.Zero;
        for (int i = 0; i < 20 && h == IntPtr.Zero; i++)
        {
            h = FindWindow(null, "XINGYU View");
            if (h == IntPtr.Zero) Thread.Sleep(150);
        }
        if (h == IntPtr.Zero) return;
        FocusWindow(h);
    }

    public static void FocusWindow(IntPtr h)
    {
        ShowWindow(h, 9);
        SwitchToThisWindow(h, true);
        BringWindowToTop(h);
        SetForegroundWindow(h);
    }
}

static class Ui
{
    public static GraphicsPath Rounded(RectangleF r, float radius)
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
}

static class Program
{
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern void SetCurrentProcessExplicitAppUserModelID(string AppID);

    [STAThread]
    static void Main()
    {
        try { SetCurrentProcessExplicitAppUserModelID("Xingyu.Viewer.App"); } catch { }
        bool createdNew;
        using var mutex = new Mutex(true, "Local\\XingyuView_SingleInstance", out createdNew);
        if (!createdNew)
        {
            Native.FocusExisting();
            return;
        }
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new ViewerForm());
    }
}

// 整个顶部工具栏是一个自绘控件：品牌、连接状态胶囊、四个按钮全部在同一次 Paint 中完成，干净且没有子控件重绘竞争。
class TopBar : Control
{
    public event Action? FitClicked;
    public event Action? OneClicked;
    public event Action? FullClicked;
    public event Action? ReconnectClicked;

    bool _fitMode = true;
    bool _fullscreen;
    string _state = "connecting";
    int _hover = -1, _down = -1;
    readonly RectangleF[] _rects = new RectangleF[4];
    readonly ToolTip _tips = new() { InitialDelay = 350, ReshowDelay = 150 };
    string _tipNow = "";

    static readonly Color BarBg = Color.FromArgb(17, 18, 20);
    static readonly Color LineCol = Color.FromArgb(32, 34, 40);
    static readonly Color TextHi = Color.FromArgb(244, 245, 247);
    static readonly Color TextBase = Color.FromArgb(190, 196, 205);
    static readonly Color TextDim = Color.FromArgb(158, 164, 174);
    static readonly Color Orange = Color.FromArgb(224, 122, 95);

    readonly Font _fTitle = new("Segoe UI", 10.5f, FontStyle.Bold, GraphicsUnit.Point);
    readonly Font _fPill = new("Segoe UI", 8.8f, FontStyle.Regular, GraphicsUnit.Point);
    readonly Font _fBtn = new("Segoe UI", 9.5f, FontStyle.Regular, GraphicsUnit.Point);

    public TopBar()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        BackColor = BarBg;
    }

    public void SetState(string state) { _state = state ?? "connecting"; Invalidate(); }
    public void SetFit(bool fit) { _fitMode = fit; Invalidate(); }
    public void SetFullscreen(bool fs) { _fullscreen = fs; Invalidate(); }

    float S => DeviceDpi / 96f;

    string[] Labels() => new[] { "适应", "1:1", _fullscreen ? "退出全屏" : "全屏", "重连" };
    bool[] Actives() => new[] { _fitMode, !_fitMode, _fullscreen, false };
    string[] Tips() => new[]
    {
        "缩放画面以适应窗口（默认）",
        "1:1 原始像素，鼠标贴边自动平移",
        _fullscreen ? "退出全屏（Esc）" : "全屏显示（F11 / Esc 退出）",
        "重新连接 WSL :99"
    };

    void ComputeLayout()
    {
        float s = S;
        float gap = 6 * s;
        float bh = 32 * s;
        float rx = Width - 16 * s;
        float cy = Height / 2f;
        var labels = Labels();
        for (int i = 3; i >= 0; i--)
        {
            float tw = TextRenderer.MeasureText(labels[i], _fBtn, Size.Empty, TextFormatFlags.NoPadding).Width;
            float bw = Math.Max(58 * s, tw + 26 * s);
            rx -= bw;
            _rects[i] = new RectangleF(rx, cy - bh / 2, bw, bh);
            rx -= gap;
        }
    }

    int HitTest(Point p)
    {
        for (int i = 0; i < _rects.Length; i++)
            if (_rects[i].Contains(p)) return i;
        return -1;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        float s = S;
        ComputeLayout();
        g.Clear(BarBg);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

        float cy = Height / 2f;

        // 品牌标记：六芒橙点
        float br = 8f * s;
        float bx = 16 * s + br + 3 * s;
        using (var pen = new Pen(Orange, Math.Max(2f, 2.5f * s)) { StartCap = LineCap.Round, EndCap = LineCap.Round })
        {
            for (int i = 0; i < 6; i++)
            {
                double a = Math.PI / 6 + i * Math.PI / 3;
                g.DrawLine(pen,
                    bx - (float)Math.Cos(a) * br, cy - (float)Math.Sin(a) * br,
                    bx + (float)Math.Cos(a) * br, cy + (float)Math.Sin(a) * br);
            }
        }

        using var sfMid = new StringFormat { Alignment = StringAlignment.Near, LineAlignment = StringAlignment.Center, FormatFlags = StringFormatFlags.NoWrap };
        float tx = 16 * s + br * 2 + 3 * s + 8 * s;
        float titleW = g.MeasureString("XINGYU View", _fTitle).Width;
        g.DrawString("XINGYU View", _fTitle, new SolidBrush(TextHi), new RectangleF(tx, 0, titleW + 4, Height), sfMid);

        // 状态胶囊
        float px = tx + titleW + 14 * s;
        float pw = 196 * s, ph = 28 * s;
        var pr = new RectangleF(px, cy - ph / 2, pw, ph);
        using (var path = Ui.Rounded(pr, ph / 2))
        using (var bg = new SolidBrush(Color.FromArgb(23, 24, 28)))
        using (var bd = new Pen(Color.FromArgb(40, 43, 50), 1f))
        {
            g.FillPath(bg, path);
            g.DrawPath(bd, path);
        }
        Color dot = _state switch
        {
            "connected" => Color.FromArgb(74, 222, 128),
            "disconnected" => Color.FromArgb(248, 113, 113),
            _ => Color.FromArgb(251, 191, 36)
        };
        float ds = 6 * s;
        g.FillEllipse(new SolidBrush(dot), px + 12 * s, cy - ds / 2, ds, ds);
        string st = _state switch
        {
            "connected" => "已连接 · WSL :99 · 1600×900",
            "disconnected" => "已断开，自动重连中…",
            _ => "正在连接 WSL :99…"
        };
        using (var sfPill = new StringFormat { Alignment = StringAlignment.Near, LineAlignment = StringAlignment.Center, FormatFlags = StringFormatFlags.NoWrap, Trimming = StringTrimming.EllipsisCharacter })
        {
            g.DrawString(st, _fPill, new SolidBrush(TextDim), new RectangleF(px + 12 * s + ds + 7 * s, cy - ph / 2, pw - 16 * s - ds - 10 * s, ph), sfPill);
        }

        // 右侧按钮
        var labels = Labels();
        var actives = Actives();
        for (int i = 0; i < 4; i++)
        {
            var r = _rects[i];
            bool active = actives[i];
            bool hover = _hover == i;
            bool down = _down == i;
            Color fill;
            Color border;
            if (active) { fill = Color.FromArgb(38, 41, 48); border = Color.FromArgb(66, 70, 80); }
            else if (down) { fill = Color.FromArgb(32, 35, 41); border = Color.FromArgb(48, 51, 58); }
            else if (hover) { fill = Color.FromArgb(27, 29, 34); border = Color.FromArgb(42, 45, 52); }
            else { fill = BarBg; border = BarBg; }

            using (var path = Ui.Rounded(r, 8 * s))
            using (var bg = new SolidBrush(fill))
            {
                g.FillPath(bg, path);
                if (border != BarBg)
                {
                    using var pen = new Pen(border, 1f);
                    g.DrawPath(pen, path);
                }
            }
            Color fg = active ? TextHi : (hover ? Color.FromArgb(235, 238, 242) : TextBase);
            using var sfBtn = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center, FormatFlags = StringFormatFlags.NoWrap | StringFormatFlags.NoClip };
            g.DrawString(labels[i], _fBtn, new SolidBrush(fg), r, sfBtn);
        }

        using var line = new Pen(LineCol, 1f);
        g.SmoothingMode = SmoothingMode.None;
        g.DrawLine(line, 0, Height - 1, Width, Height - 1);
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        int idx = HitTest(e.Location);
        if (idx != _hover)
        {
            _hover = idx;
            Cursor = idx >= 0 ? Cursors.Hand : Cursors.Default;
            var tips = Tips();
            string tip = idx >= 0 ? tips[idx] : "";
            if (tip != _tipNow)
            {
                _tipNow = tip;
                _tips.SetToolTip(this, tip);
            }
            Invalidate();
        }
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        base.OnMouseLeave(e);
        _hover = -1;
        _down = -1;
        _tipNow = "";
        _tips.SetToolTip(this, "");
        Invalidate();
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        base.OnMouseDown(e);
        if (e.Button != MouseButtons.Left) return;
        _down = HitTest(e.Location);
        if (_down >= 0) { Capture = true; Invalidate(); }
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
        switch (idx)
        {
            case 0: FitClicked?.Invoke(); break;
            case 1: OneClicked?.Invoke(); break;
            case 2: FullClicked?.Invoke(); break;
            case 3: ReconnectClicked?.Invoke(); break;
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _tips.Dispose();
            _fTitle.Dispose();
            _fPill.Dispose();
            _fBtn.Dispose();
        }
        base.Dispose(disposing);
    }
}

class ViewerForm : Form
{
    readonly WebView2 _web;
    readonly TopBar _bar;
    bool _fit = true;
    bool _fullscreen;
    bool _webReady;
    Rectangle _restoreBounds;

    public ViewerForm()
    {
        Text = "XINGYU View";
        BackColor = Color.FromArgb(11, 11, 12);
        ForeColor = Color.FromArgb(240, 240, 242);
        MinimumSize = new Size(860, 540);
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        KeyPreview = true;
        DoubleBuffered = true;

        string root = ResolveRootDir();
        string iconPath = Path.Combine(root, "claude-zh.ico");
        if (File.Exists(iconPath))
        {
            try { Icon = new Icon(iconPath); } catch { }
        }

        // 默认让 WebView 内容区正好 1600×900（与 :99 一致，1:1 无黑边、字不缩小），窗口整体在 1920×1080 屏幕内居中。
        var wa = Screen.PrimaryScreen!.WorkingArea;
        int barH = (int)Math.Round(54 * DeviceDpi / 96f);
        int cw = Math.Max(960, Math.Min(1600, wa.Width - 80));
        int ch = Math.Max(600, Math.Min(900, wa.Height - barH - 76));
        ClientSize = new Size(cw, ch + barH);

        _bar = new TopBar { Dock = DockStyle.Top };
        _bar.FitClicked += () => SetFit(true);
        _bar.OneClicked += () => SetFit(false);
        _bar.FullClicked += ToggleFullscreen;
        _bar.ReconnectClicked += ReloadViewer;
        Controls.Add(_bar);

        _web = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(24, 24, 24)
        };
        Controls.Add(_web);
        _web.BringToFront();

        Shown += async (s, e) =>
        {
            var area = Screen.PrimaryScreen!.WorkingArea;
            Location = new Point(area.X + (area.Width - Width) / 2, area.Y + (area.Height - Height) / 2);
            LayoutBar();
            // 从后台服务拉起时 Windows 可能不自动把新窗口置前，这里主动抢一次前台。
            BeginInvoke(new Action(() =>
            {
                Activate();
                TopMost = true;
                TopMost = false;
                Native.FocusWindow(Handle);
            }));
            await InitWebViewAsync();
        };
    }

    void LayoutBar()
    {
        _bar.Height = (int)Math.Round(54 * DeviceDpi / 96f);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try
        {
            int dark = 1;
            Native.DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
            int corner = 2; // DWMWCP_ROUND
            Native.DwmSetWindowAttribute(Handle, 33, ref corner, sizeof(int));
        }
        catch { }
    }

    async Task InitWebViewAsync()
    {
        try
        {
            string root = ResolveRootDir();
            string dataDir = Path.Combine(root, "webview2-data", "viewer");
            Directory.CreateDirectory(dataDir);
            var env = await CoreWebView2Environment.CreateAsync(null, dataDir);
            await _web.EnsureCoreWebView2Async(env);
            _webReady = true;
            var core = _web.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = true;

            string inject = @"
(function () {
  function report(state) {
    try { window.chrome.webview.postMessage({ type: 'status', state: state }); } catch (e) {}
  }
  window.addEventListener('keydown', function (e) {
    try {
      if (e.key === 'F11') { e.preventDefault(); window.chrome.webview.postMessage({ type: 'toggle-fullscreen' }); }
      else if (e.key === 'Escape') { window.chrome.webview.postMessage({ type: 'escape' }); }
    } catch (err) {}
  }, true);
  function bind() {
    if (window.__rfb) {
      window.__rfb.addEventListener('connect', function () { report('connected'); });
      window.__rfb.addEventListener('disconnect', function () { report('disconnected'); });
      report('connected');
    } else {
      setTimeout(bind, 150);
    }
  }
  bind();
  window.addEventListener('load', bind);
})();";
            await core.AddScriptToExecuteOnDocumentCreatedAsync(inject);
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
                        BeginInvoke(new Action(() => _bar.SetState(state)));
                    }
                    else if (type == "toggle-fullscreen")
                    {
                        BeginInvoke(new Action(ToggleFullscreen));
                    }
                    else if (type == "escape" && _fullscreen)
                    {
                        BeginInvoke(new Action(ToggleFullscreen));
                    }
                }
                catch { }
            };
            NavigateToVnc();
        }
        catch (Exception ex)
        {
            MessageBox.Show("无法启动内置查看器（WebView2 初始化失败）：\n" + ex.Message, "XINGYU View",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    void NavigateToVnc()
    {
        if (!_webReady) return;
        _bar.SetState("connecting");
        string scale = _fit ? "true" : "false";
        string url = $"http://127.0.0.1:6080/vnc_clean.html?scale={scale}&compression=0&quality=9&v=hwcursor2&t={DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}";
        _web.CoreWebView2.Navigate(url);
        _web.Focus();
    }

    void ReloadViewer() => NavigateToVnc();

    void SetFit(bool fit)
    {
        _fit = fit;
        _bar.SetFit(fit);
        if (_webReady)
        {
            string js = "window.__rfb && (window.__rfb.scaleViewport = " + (fit ? "true" : "false") + ");";
            _ = _web.CoreWebView2.ExecuteScriptAsync(js);
            _web.Focus();
        }
    }

    void ToggleFullscreen()
    {
        if (!_fullscreen)
        {
            _restoreBounds = Bounds;
            _fullscreen = true;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Maximized;
        }
        else
        {
            _fullscreen = false;
            var restore = _restoreBounds;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.Sizable;
            BeginInvoke(new Action(() =>
            {
                Bounds = restore;
                LayoutBar();
            }));
        }
        _bar.SetFullscreen(_fullscreen);
        LayoutBar();
        _web.Focus();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        try { _web.Dispose(); } catch { }
    }

    static string ResolveRootDir()
    {
        var env = Environment.GetEnvironmentVariable("MIRROR_ROOT");
        if (!string.IsNullOrWhiteSpace(env) && File.Exists(Path.Combine(env, "server.js"))) return env;
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (int i = 0; i < 5 && dir != null; i++, dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "server.js"))) return dir.FullName;
        }
        return AppContext.BaseDirectory;
    }
}