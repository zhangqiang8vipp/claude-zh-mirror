using System;
using System.Drawing;
using System.Drawing.Drawing2D;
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

class DarkColorTable : ProfessionalColorTable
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

// 无边框极简查看器：没有标题栏、没有任何工具栏，整块区域就是 :99 的 1600×900 原始画面（1:1）。
// 顶部 6px 细边可拖动窗口 / 双击最大化，四周 6px 细边可缩放；F11 全屏，Esc 退出全屏，右上角细边右键有菜单。
class ViewerForm : Form
{
    const int WM_NCHITTEST = 0x0084;
    const int WM_NCRBUTTONUP = 0x00A5;
    const int HTCLIENT = 1, HTCAPTION = 2;
    const int HTLEFT = 10, HTRIGHT = 11, HTTOP = 12, HTTOPLEFT = 13, HTTOPRIGHT = 14;
    const int HTBOTTOM = 15, HTBOTTOMLEFT = 16, HTBOTTOMRIGHT = 17;
    const int BorderSize = 6;
    const int ContentWidth = 1600, ContentHeight = 900;

    readonly WebView2 _web;
    readonly ContextMenuStrip _menu;
    bool _fullscreen;
    bool _webReady;
    bool _centered;
    Rectangle _restoreBounds;

    public ViewerForm()
    {
        Text = "XINGYU View";
        BackColor = Color.FromArgb(12, 12, 13);
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        DoubleBuffered = true;
        Padding = new Padding(BorderSize);
        MinimumSize = new Size(806, 506);

        string root = ResolveRootDir();
        string iconPath = Path.Combine(root, "claude-zh.ico");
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
                Renderer = new ToolStripProfessionalRenderer(new DarkColorTable()),
                Padding = new Padding(4)
            };
            var full = new ToolStripMenuItem("全屏 / 退出全屏   F11") { ForeColor = Color.FromArgb(229, 231, 235) };
            full.Click += (_, _) => ToggleFullscreen();
            var reset = new ToolStripMenuItem("恢复 1:1 默认大小  1600×900") { ForeColor = Color.FromArgb(229, 231, 235) };
            reset.Click += (_, _) => ResetDefaultSize();
            var close = new ToolStripMenuItem("关闭   Alt+F4") { ForeColor = Color.FromArgb(229, 231, 235) };
            close.Click += (_, _) => Close();
            m.Items.Add(full);
            m.Items.Add(reset);
            m.Items.Add(new ToolStripSeparator());
            m.Items.Add(close);
            return m;
        }

        Bounds = DefaultBounds();

        _web = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(24, 24, 24)
        };
        Controls.Add(_web);

        Shown += async (s, e) =>
        {
            if (!_centered)
            {
                _centered = true;
                var area = Screen.PrimaryScreen!.WorkingArea;
                Location = new Point(area.X + (area.Width - Width) / 2, area.Y + (area.Height - Height) / 2);
            }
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

    Rectangle DefaultBounds()
    {
        var wa = Screen.PrimaryScreen!.WorkingArea;
        int pad = BorderSize;
        int cw = Math.Max(640, Math.Min(ContentWidth, wa.Width - pad * 2 - 80));
        int ch = Math.Max(400, Math.Min(ContentHeight, wa.Height - pad * 2 - 80));
        int w = cw + pad * 2, h = ch + pad * 2;
        return new Rectangle(wa.X + (wa.Width - w) / 2, wa.Y + (wa.Height - h) / 2, w, h);
    }

    void ResetDefaultSize()
    {
        _fullscreen = false;
        WindowState = FormWindowState.Normal;
        Bounds = DefaultBounds();
        Activate();
        _web.Focus();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try
        {
            int corner = 2; // DWMWCP_ROUND
            Native.DwmSetWindowAttribute(Handle, 33, ref corner, sizeof(int));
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
                else if (bottom) m.Result = (IntPtr)HTBOTTOM;
                else if (top) m.Result = (IntPtr)HTCAPTION;
            }
            return;
        }
        if (m.Msg == WM_NCRBUTTONUP)
        {
            _menu.Show(Cursor.Position);
            return;
        }
        base.WndProc(ref m);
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
  window.addEventListener('keydown', function (e) {
    try {
      if (e.key === 'F11') { e.preventDefault(); window.chrome.webview.postMessage({ type: 'toggle-fullscreen' }); }
      else if (e.key === 'Escape') { window.chrome.webview.postMessage({ type: 'escape' }); }
    } catch (err) {}
  }, true);
})();";
            await core.AddScriptToExecuteOnDocumentCreatedAsync(inject);
            core.WebMessageReceived += (s, e) =>
            {
                try
                {
                    using var doc = JsonDocument.Parse(e.WebMessageAsJson);
                    var rootEl = doc.RootElement;
                    string type = rootEl.TryGetProperty("type", out var t) ? (t.GetString() ?? "") : "";
                    if (type == "toggle-fullscreen")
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
        string url = $"http://127.0.0.1:6080/vnc_clean.html?scale=true&compression=0&quality=9&v=hwcursor2&t={DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}";
        _web.CoreWebView2.Navigate(url);
        _web.Focus();
    }

    void ToggleFullscreen()
    {
        if (!_fullscreen)
        {
            _restoreBounds = Bounds;
            _fullscreen = true;
            WindowState = FormWindowState.Normal;
            Padding = new Padding(0);
            WindowState = FormWindowState.Maximized;
        }
        else
        {
            _fullscreen = false;
            var restore = _restoreBounds;
            WindowState = FormWindowState.Normal;
            BeginInvoke(new Action(() =>
            {
                Padding = new Padding(BorderSize);
                Bounds = restore;
                _web.Focus();
            }));
        }
        if (!_fullscreen) _web.Focus();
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