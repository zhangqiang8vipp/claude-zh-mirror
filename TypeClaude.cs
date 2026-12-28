using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

class TypeClaude
{
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] static extern short VkKeyScan(char ch);
    [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    const uint GA_ROOT = 2;

    const int SW_RESTORE = 9;
    const uint INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_UNICODE = 0x0004;
    const byte VK_BACK = 0x08;
    const byte VK_SHIFT = 0x10;
    const byte VK_RETURN = 0x0D;

    static readonly HashSet<string> FastBigrams = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "th","he","in","er","an","re","on","at","en","nd","ti","es","or","te","of","ed","is","it",
        "al","ar","st","to","nt","ng","se","ha","ou","io","le","ve","co","me","de","hi","ri","ro",
        "ic","ne","ea","ra","ce","li","ch","ll","be","ma","si","om","ur","ca","el","ta","la","ns"
    };

    static readonly Dictionary<char, string> QwertyNeighbors = new Dictionary<char, string>
    {
        {'a',"sqw"}, {'b',"vgn"}, {'c',"xdfv"}, {'d',"sfe"}, {'e',"wrd"}, {'f',"dgr"},
        {'g',"fht"}, {'h',"gjy"}, {'i',"uko"}, {'j',"hku"}, {'k',"jli"}, {'l',"ko"},
        {'m',"njk"}, {'n',"bmh"}, {'o',"ilp"}, {'p',"ol"}, {'r',"etf"}, {'s',"awd"},
        {'t',"ryg"}, {'u',"yij"}, {'v',"cfgb"}, {'w',"qes"}, {'y',"tuh"}
    };

    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
    [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public MOUSEINPUT mi; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    static string StripWslgDistroSuffix(string title)
    {
        string trimmed = (title ?? "").Trim();
        int idx = trimmed.LastIndexOf(" (", StringComparison.Ordinal);
        if (idx > 0 && trimmed.EndsWith(")", StringComparison.Ordinal))
        {
            return trimmed.Substring(0, idx).Trim();
        }
        return trimmed;
    }

    static bool IsWslgClaudeWindow(IntPtr hWnd)
    {
        var cls = new StringBuilder(128);
        GetClassName(hWnd, cls, cls.Capacity);
        if (!string.Equals(cls.ToString(), "RAIL_WINDOW", StringComparison.OrdinalIgnoreCase)) return false;

        uint pid;
        GetWindowThreadProcessId(hWnd, out pid);
        if (pid == 0) return false;
        try
        {
            string proc = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName;
            if (!string.Equals(proc, "msrdc", StringComparison.OrdinalIgnoreCase)) return false;
        }
        catch { return false; }

        var sb = new StringBuilder(256);
        GetWindowText(hWnd, sb, sb.Capacity);
        string raw = sb.ToString();
        if (string.IsNullOrEmpty(raw)) return false;
        if (raw.IndexOf("Google Chrome", StringComparison.OrdinalIgnoreCase) >= 0 ||
            raw.IndexOf("Chromium", StringComparison.OrdinalIgnoreCase) >= 0 ||
            raw.IndexOf("Microsoft Edge", StringComparison.OrdinalIgnoreCase) >= 0 ||
            raw.IndexOf("Firefox", StringComparison.OrdinalIgnoreCase) >= 0 ||
            raw.IndexOf("Brave", StringComparison.OrdinalIgnoreCase) >= 0 ||
            raw.IndexOf("中文镜像", StringComparison.OrdinalIgnoreCase) >= 0 ||
            raw.IndexOf("Claude ZH", StringComparison.OrdinalIgnoreCase) >= 0)
            return false;

        string core = StripWslgDistroSuffix(raw);
        return string.Equals(core, "Claude", StringComparison.OrdinalIgnoreCase)
            || core.StartsWith("Claude - ", StringComparison.OrdinalIgnoreCase)
            || core.StartsWith("Claude \u2014 ", StringComparison.OrdinalIgnoreCase)
            || core.StartsWith("Claude \u2013 ", StringComparison.OrdinalIgnoreCase)
            || core.EndsWith(" - Claude", StringComparison.OrdinalIgnoreCase)
            || core.EndsWith(" \u2014 Claude", StringComparison.OrdinalIgnoreCase)
            || core.EndsWith(" \u2013 Claude", StringComparison.OrdinalIgnoreCase);
    }

    static IntPtr FindClaudeWindow()
    {
        IntPtr wslg = IntPtr.Zero;
        IntPtr exact = IntPtr.Zero;
        EnumWindows((hWnd, lParam) =>
        {
            if (!IsWindowVisible(hWnd)) return true;
            if (IsWslgClaudeWindow(hWnd))
            {
                wslg = hWnd;
                return false;
            }
            var sb = new StringBuilder(256);
            GetWindowText(hWnd, sb, sb.Capacity);
            string title = sb.ToString();
            if (string.IsNullOrEmpty(title)) return true;
            if (title.Contains("中文镜像") || title == "Claude ZH" ||
                title.IndexOf("Google Chrome", StringComparison.OrdinalIgnoreCase) >= 0 ||
                title.IndexOf("Chromium", StringComparison.OrdinalIgnoreCase) >= 0 ||
                title.IndexOf("Microsoft Edge", StringComparison.OrdinalIgnoreCase) >= 0 ||
                title.IndexOf("Firefox", StringComparison.OrdinalIgnoreCase) >= 0)
                return true;
            if (title == "Claude" || title.StartsWith("Claude - ") || title.EndsWith(" - Claude"))
            {
                exact = hWnd;
            }
            return true;
        }, IntPtr.Zero);
        return wslg != IntPtr.Zero ? wslg : exact;
    }

    static void SendChar(char c)
    {
        short vk = VkKeyScan(c);
        if (vk != -1 && c >= 0x20 && c <= 0x7E)
        {
            byte key = (byte)(vk & 0xFF);
            bool shift = (vk & 0x0100) != 0;
            if (shift) keybd_event(VK_SHIFT, 0, 0, UIntPtr.Zero);
            keybd_event(key, 0, 0, UIntPtr.Zero);
            keybd_event(key, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            if (shift) keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            return;
        }
        var inputs = new INPUT[2];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].u.ki.wScan = c;
        inputs[0].u.ki.dwFlags = KEYEVENTF_UNICODE;
        inputs[1].type = INPUT_KEYBOARD;
        inputs[1].u.ki.wScan = c;
        inputs[1].u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
        SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    static void SendKey(byte vk, bool shift)
    {
        if (shift) keybd_event(VK_SHIFT, 0, 0, UIntPtr.Zero);
        keybd_event(vk, 0, 0, UIntPtr.Zero);
        keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        if (shift) keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }

    static int ComputeHumanDelay(char prev, char curr, int baseDelay, double burstMult, Random rng)
    {
        double factor = burstMult;

        // Fast English touch-typing bigrams & double letters
        if (prev != '\0')
        {
            if (char.ToLowerInvariant(prev) == char.ToLowerInvariant(curr))
                factor *= 0.65;
            else if (FastBigrams.Contains("" + prev + curr))
                factor *= 0.62;
        }

        // Shift/symbols/digits take slightly longer to reach
        if (char.IsUpper(curr)) factor *= 1.35;
        else if (char.IsDigit(curr)) factor *= 1.45;
        else if (!char.IsLetter(curr) && curr != ' ') factor *= 1.55;

        // Right-skewed human jitter (mostly quick, occasionally slightly slower)
        double jitter = 0.72 + rng.NextDouble() * 0.65;
        int ms = (int)(baseDelay * factor * jitter);

        // Natural phrasing/thinking pauses at spaces & punctuation
        if (curr == ' ')
        {
            double p = rng.NextDouble();
            if (p < 0.04) ms += rng.Next(260, 520);       // brief mid-thought pause
            else if (p < 0.22) ms += rng.Next(80, 210);   // normal word transition breath
        }
        else if (curr == '.' || curr == '?' || curr == '!')
        {
            ms += rng.Next(140, 320);
        }
        else if (curr == ',' || curr == ';' || curr == ':')
        {
            ms += rng.Next(85, 190);
        }

        return Math.Max(11, ms);
    }

    static bool IsTargetForeground(IntPtr target)
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return false;
        if (fg == target) return true;
        IntPtr root = GetAncestor(fg, GA_ROOT);
        return root == target;
    }

    static bool ForceForeground(IntPtr target)
    {
        if (IsIconic(target)) ShowWindow(target, SW_RESTORE);
        if (IsTargetForeground(target)) return true;

        uint myThread = GetCurrentThreadId();
        for (int attempt = 0; attempt < 3; attempt++)
        {
            IntPtr fg = GetForegroundWindow();
            uint fgPid;
            uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
            uint tgtPid;
            uint tgtThread = GetWindowThreadProcessId(target, out tgtPid);

            bool attachedFg = false;
            bool attachedTgt = false;
            try
            {
                if (fgThread != 0 && fgThread != myThread)
                    attachedFg = AttachThreadInput(myThread, fgThread, true);
                if (tgtThread != 0 && tgtThread != myThread && tgtThread != fgThread)
                    attachedTgt = AttachThreadInput(myThread, tgtThread, true);

                // Avoid synthesizing Alt unless normal thread-attached activation failed twice,
                // because Alt can open menu bars in Chrome/Electron/WSLg apps.
                if (attempt == 2)
                {
                    keybd_event(0x12, 0, 0, UIntPtr.Zero);
                    keybd_event(0x12, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
                }
                BringWindowToTop(target);
                SetForegroundWindow(target);
            }
            finally
            {
                if (attachedTgt) AttachThreadInput(myThread, tgtThread, false);
                if (attachedFg) AttachThreadInput(myThread, fgThread, false);
            }

            Thread.Sleep(120 + attempt * 90);
            if (IsTargetForeground(target)) return true;
        }
        return false;
    }

    static string DescribeWindow(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) return "0x0";
        var sb = new StringBuilder(128);
        GetWindowText(hWnd, sb, sb.Capacity);
        uint pid;
        GetWindowThreadProcessId(hWnd, out pid);
        string proc = "";
        if (pid > 0)
        {
            try { proc = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { }
        }
        return string.Format("0x{0:X}({1}):[{2}]", hWnd.ToInt64(), proc, sb.ToString());
    }

    static int Main(string[] args)
    {
        if (args.Length < 1)
        {
            Console.Error.WriteLine("Usage: type-claude.exe <base64_utf8> [delayMs] [autoSend:0|1] [targetHwnd]");
            return 1;
        }

        string text = Encoding.UTF8.GetString(Convert.FromBase64String(args[0]));
        int baseDelay = args.Length >= 2 ? int.Parse(args[1]) : 42;
        bool autoSend = args.Length >= 3 ? args[2] == "1" : true;
        IntPtr hwnd = IntPtr.Zero;
        if (args.Length >= 4)
        {
            long rawHwnd;
            if (long.TryParse(args[3], out rawHwnd) && rawHwnd != 0)
            {
                var candidate = new IntPtr(rawHwnd);
                if (IsWindow(candidate) && IsWindowVisible(candidate))
                    hwnd = candidate;
            }
        }
        if (hwnd == IntPtr.Zero)
            hwnd = FindClaudeWindow();
        if (hwnd == IntPtr.Zero)
        {
            Console.Error.WriteLine("NO_CLAUDE_WINDOW");
            return 2;
        }

        if (!ForceForeground(hwnd))
        {
            IntPtr fg = GetForegroundWindow();
            Console.Error.WriteLine("CLAUDE_NOT_FOREGROUND target=" + DescribeWindow(hwnd) + " fg=" + DescribeWindow(fg));
            return 3;
        }

        var rng = new Random();
        string[] lines = text.Replace("\r\n", "\n").Split('\n');
        bool didSelfCorrect = false;
        bool allowSelfCorrect = text.Length >= 28 && !text.Contains("```") && rng.NextDouble() < 0.22;

        double burstMult = 1.0;
        int burstRemaining = rng.Next(5, 13);

        for (int i = 0; i < lines.Length; i++)
        {
            if (i > 0)
            {
                SendKey(VK_RETURN, true);
                Thread.Sleep(rng.Next(110, 220));
            }

            char prev = '\0';
            string line = lines[i];
            for (int j = 0; j < line.Length; j++)
            {
                char c = line[j];

                // Shift burst speed naturally every 5-12 chars (fast bursts + slight slowdowns)
                if (--burstRemaining <= 0)
                {
                    burstMult = 0.72 + rng.NextDouble() * 0.62;
                    burstRemaining = rng.Next(5, 14);
                }

                // Rare realistic QWERTY fat-finger + instant backspace self-correction (at most once per message)
                if (allowSelfCorrect && !didSelfCorrect && j > 5 && j < line.Length - 4 &&
                    char.IsLower(c) && QwertyNeighbors.ContainsKey(c) && rng.NextDouble() < 0.04)
                {
                    string neigh = QwertyNeighbors[c];
                    char wrong = neigh[rng.Next(neigh.Length)];
                    SendChar(wrong);
                    Thread.Sleep(rng.Next(95, 185));
                    SendKey(VK_BACK, false);
                    Thread.Sleep(rng.Next(55, 115));
                    didSelfCorrect = true;
                }

                SendChar(c);
                Thread.Sleep(ComputeHumanDelay(prev, c, baseDelay, burstMult, rng));
                prev = c;
            }
        }

        if (autoSend)
        {
            Thread.Sleep(rng.Next(220, 460));
            SendKey(VK_RETURN, false);
        }

        return 0;
    }
}
