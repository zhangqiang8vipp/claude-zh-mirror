using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

class ClipWatch
{
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    static extern bool AddClipboardFormatListener(IntPtr hwnd);
    [DllImport("user32.dll", SetLastError = true)]
    static extern bool RemoveClipboardFormatListener(IntPtr hwnd);
    [DllImport("user32.dll")]
    static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")]
    static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string lpClassName, string lpWindowName);
    [DllImport("user32.dll")]
    static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")]
    static extern uint GetCurrentThreadId();

    const int WM_CLIPBOARDUPDATE = 0x031D;
    const int VK_CONTROL = 0x11;
    const int VK_MENU = 0x12;   // Alt
    const int VK_SHIFT = 0x10;
    const int SW_RESTORE = 9;
    const int SW_MINIMIZE = 6;
    const int SW_SHOW = 5;

    struct HotkeySpec
    {
        public bool Ctrl;
        public bool Alt;
        public bool Shift;
        public int Vk;
        public bool Enabled;
    }

    static readonly Dictionary<string, int> KeyMap = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase)
    {
        {"SPACE", 0x20}, {"BACKQUOTE", 0xC0}, {"MINUS", 0xBD}, {"EQUAL", 0xBB},
        {"BRACKETLEFT", 0xDB}, {"BRACKETRIGHT", 0xDD}, {"SEMICOLON", 0xBA},
        {"QUOTE", 0xDE}, {"COMMA", 0xBC}, {"PERIOD", 0xBE}, {"SLASH", 0xBF},
        {"BACKSLASH", 0xDC}, {"TAB", 0x09}, {"ENTER", 0x0D},
        {"F1", 0x70}, {"F2", 0x71}, {"F3", 0x72}, {"F4", 0x73}, {"F5", 0x74}, {"F6", 0x75},
        {"F7", 0x76}, {"F8", 0x77}, {"F9", 0x78}, {"F10", 0x79}, {"F11", 0x7A}, {"F12", 0x7B},
    };

    static HotkeySpec ParseHotkey(string expr)
    {
        var spec = new HotkeySpec { Enabled = false };
        if (string.IsNullOrWhiteSpace(expr)) return spec;
        foreach (var raw in expr.Split('+'))
        {
            string p = raw.Trim();
            if (string.IsNullOrEmpty(p)) continue;
            if (p.Equals("Ctrl", StringComparison.OrdinalIgnoreCase) || p.Equals("Control", StringComparison.OrdinalIgnoreCase)) spec.Ctrl = true;
            else if (p.Equals("Alt", StringComparison.OrdinalIgnoreCase)) spec.Alt = true;
            else if (p.Equals("Shift", StringComparison.OrdinalIgnoreCase)) spec.Shift = true;
            else if (p.Length == 1 && ((p[0] >= 'A' && p[0] <= 'Z') || (p[0] >= 'a' && p[0] <= 'z') || (p[0] >= '0' && p[0] <= '9')))
            {
                spec.Vk = (int)char.ToUpperInvariant(p[0]);
            }
            else if (KeyMap.ContainsKey(p))
            {
                spec.Vk = KeyMap[p];
            }
        }
        spec.Enabled = spec.Vk != 0 && (spec.Ctrl || spec.Alt || spec.Shift);
        return spec;
    }

    static bool IsPressed(HotkeySpec hk)
    {
        if (!hk.Enabled) return false;
        bool ctrl = (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0;
        bool alt = (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
        bool shift = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
        bool key = (GetAsyncKeyState(hk.Vk) & 0x8000) != 0;
        return key && (ctrl == hk.Ctrl) && (alt == hk.Alt) && (shift == hk.Shift);
    }

    static IntPtr FindClaudeZhWindow()
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows((hWnd, lParam) =>
        {
            if (!IsWindowVisible(hWnd)) return true;
            var sb = new StringBuilder(256);
            GetWindowText(hWnd, sb, sb.Capacity);
            string title = sb.ToString();
            if (title == "Claude ZH" || title.StartsWith("Claude ZH "))
            {
                found = hWnd;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    static void ToggleClaudeZhWindow()
    {
        // 1. Prefer native ClaudeZH.exe shell (works even when hidden in System Tray!)
        IntPtr nativeHwnd = FindWindow(null, "Claude ZH");
        if (nativeHwnd != IntPtr.Zero)
        {
            PostMessage(nativeHwnd, 0x8000 + 101, IntPtr.Zero, IntPtr.Zero);
            return;
        }

        IntPtr hwnd = FindClaudeZhWindow();
        if (hwnd == IntPtr.Zero)
        {
            try
            {
                string nativeExe = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app", "ClaudeZH.exe");
                if (File.Exists(nativeExe))
                {
                    Process.Start(new ProcessStartInfo(nativeExe) { UseShellExecute = true });
                    return;
                }
                string bat = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "启动-Claude中文镜像.bat");
                if (File.Exists(bat))
                {
                    Process.Start(new ProcessStartInfo("cmd.exe", "/c \"" + bat + "\"")
                    {
                        WindowStyle = ProcessWindowStyle.Hidden,
                        CreateNoWindow = true,
                        UseShellExecute = false
                    });
                }
            }
            catch { }
            return;
        }

        IntPtr fg = GetForegroundWindow();
        if (fg == hwnd && !IsIconic(hwnd))
        {
            ShowWindow(hwnd, SW_MINIMIZE);
            return;
        }

        // Reliably bring window to foreground bypassing Windows focus-stealing lock
        uint fgPid;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
        uint curThread = GetCurrentThreadId();
        bool attached = false;
        if (fgThread != 0 && fgThread != curThread)
        {
            attached = AttachThreadInput(curThread, fgThread, true);
        }
        try
        {
            if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
            else ShowWindow(hwnd, SW_SHOW);
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
        }
        finally
        {
            if (attached) AttachThreadInput(curThread, fgThread, false);
        }
    }

    static string GetForegroundProcessName()
    {
        try
        {
            IntPtr hwnd = GetForegroundWindow();
            if (hwnd == IntPtr.Zero) return "unknown";
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == 0) return "unknown";
            using (var p = Process.GetProcessById((int)pid))
            {
                return (p.ProcessName ?? "unknown").ToLowerInvariant();
            }
        }
        catch { return "unknown"; }
    }

    class ListenerForm : Form
    {
        private string _last = "";
        private uint _lastSeq = 0;
        private Timer _timer;
        private int _tickCount = 0;
        private HotkeySpec _forceHk;
        private HotkeySpec _summonHk;
        private bool _wasForce = false;
        private bool _wasSummon = false;

        public ListenerForm(string summonExpr, string forceExpr)
        {
            this.ShowInTaskbar = false;
            this.WindowState = FormWindowState.Minimized;
            this.Opacity = 0;

            _summonHk = ParseHotkey(summonExpr);
            _forceHk = ParseHotkey(forceExpr);
            _lastSeq = GetClipboardSequenceNumber();

            _timer = new Timer();
            _timer.Interval = 50; // 0.00% CPU native polling for global hotkeys + 1.2s fallback seq check
            _timer.Tick += (s, e) =>
            {
                bool nowSummon = IsPressed(_summonHk);
                if (nowSummon && !_wasSummon)
                {
                    ToggleClaudeZhWindow();
                }
                _wasSummon = nowSummon;

                bool nowForce = IsPressed(_forceHk);
                if (nowForce && !_wasForce)
                {
                    Emit("FORCE", "hotkey", true);
                }
                _wasForce = nowForce;

                _tickCount++;
                if (_tickCount >= 24)
                {
                    _tickCount = 0;
                    uint seq = GetClipboardSequenceNumber();
                    if (seq != _lastSeq)
                    {
                        _lastSeq = seq;
                        Emit("AUTO", GetForegroundProcessName(), false);
                    }
                }
            };
            _timer.Start();
        }

        private void Emit(string kind, string sourceProc, bool force)
        {
            try
            {
                if (Clipboard.ContainsText())
                {
                    string text = Clipboard.GetText().Replace("\r\n", "\n").Trim();
                    if (!string.IsNullOrEmpty(text) && (force || text != _last))
                    {
                        _last = text;
                        string b64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(text));
                        Console.WriteLine(kind + "|" + sourceProc + "|" + b64);
                        Console.Out.Flush();
                    }
                }
            }
            catch { }
        }

        protected override void SetVisibleCore(bool value)
        {
            if (!IsHandleCreated) CreateHandle();
            base.SetVisibleCore(false);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            AddClipboardFormatListener(this.Handle);
        }

        protected override void OnHandleDestroyed(EventArgs e)
        {
            if (_timer != null) _timer.Stop();
            RemoveClipboardFormatListener(this.Handle);
            base.OnHandleDestroyed(e);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_CLIPBOARDUPDATE)
            {
                _lastSeq = GetClipboardSequenceNumber();
                Emit("AUTO", GetForegroundProcessName(), false);
            }
            base.WndProc(ref m);
        }
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length >= 2 && args[0] == "--set")
        {
            string text = Encoding.UTF8.GetString(Convert.FromBase64String(args[1]));
            Clipboard.SetText(text);
            return 0;
        }
        if (args.Length >= 1 && args[0] == "--get")
        {
            if (Clipboard.ContainsText())
            {
                string text = Clipboard.GetText().Replace("\r\n", "\n").Trim();
                Console.Write(Convert.ToBase64String(Encoding.UTF8.GetBytes(text)));
            }
            return 0;
        }

        string summonExpr = "Alt+Shift+Q";
        string forceExpr = "Alt+R";
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "--summon") summonExpr = args[i + 1];
            else if (args[i] == "--force") forceExpr = args[i + 1];
        }

        Application.Run(new ListenerForm(summonExpr, forceExpr));
        return 0;
    }
}
