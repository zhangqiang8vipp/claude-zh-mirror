using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

class ClipWatch
{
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

    const int WM_CLIPBOARDUPDATE = 0x031D;
    const int VK_MENU = 0x12; // Alt
    const int VK_R = 0x52;    // R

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
        catch
        {
            return "unknown";
        }
    }

    class ListenerForm : Form
    {
        private string _last = "";
        private uint _lastSeq = 0;
        private Timer _timer;
        private int _tickCount = 0;
        private bool _wasAltR = false;

        public ListenerForm()
        {
            this.ShowInTaskbar = false;
            this.WindowState = FormWindowState.Minimized;
            this.Opacity = 0;

            _lastSeq = GetClipboardSequenceNumber();
            _timer = new Timer();
            _timer.Interval = 50; // 50ms native C# check: 0.00% CPU, handles Alt+R hotkey + 1.2s fallback seq check
            _timer.Tick += (s, e) =>
            {
                // 1. Global Alt+R force-translate current clipboard (works inside WSLg msrdc too!)
                bool altDown = (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
                bool rDown = (GetAsyncKeyState(VK_R) & 0x8000) != 0;
                bool nowAltR = altDown && rDown;
                if (nowAltR && !_wasAltR)
                {
                    Emit("FORCE", "hotkey", true);
                }
                _wasAltR = nowAltR;

                // 2. Every ~1.2s (24 ticks), fallback check clipboard sequence number in case WSLg missed WM_CLIPBOARDUPDATE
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
        Application.Run(new ListenerForm());
        return 0;
    }
}
