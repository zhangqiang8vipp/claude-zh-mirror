using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

class TypeClaude
{
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] static extern short VkKeyScan(char ch);
    [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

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

    static IntPtr FindClaudeWindow()
    {
        IntPtr exact = IntPtr.Zero;
        IntPtr partial = IntPtr.Zero;
        EnumWindows((hWnd, lParam) =>
        {
            if (!IsWindowVisible(hWnd)) return true;
            var sb = new StringBuilder(256);
            GetWindowText(hWnd, sb, sb.Capacity);
            string title = sb.ToString();
            if (string.IsNullOrEmpty(title)) return true;
            if (title.Contains("中文镜像") || title == "Claude ZH") return true;
            if (title == "Claude" || title.StartsWith("Claude - ") || title.EndsWith(" - Claude"))
            {
                exact = hWnd;
                return false;
            }
            if (partial == IntPtr.Zero && title.IndexOf("Claude", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                partial = hWnd;
            }
            return true;
        }, IntPtr.Zero);
        return exact != IntPtr.Zero ? exact : partial;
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

    static int Main(string[] args)
    {
        if (args.Length < 1)
        {
            Console.Error.WriteLine("Usage: type-claude.exe <base64_utf8> [delayMs] [autoSend:0|1]");
            return 1;
        }

        string text = Encoding.UTF8.GetString(Convert.FromBase64String(args[0]));
        int baseDelay = args.Length >= 2 ? int.Parse(args[1]) : 42;
        bool autoSend = args.Length >= 3 ? args[2] == "1" : true;

        IntPtr hwnd = FindClaudeWindow();
        if (hwnd == IntPtr.Zero)
        {
            Console.Error.WriteLine("NO_CLAUDE_WINDOW");
            return 2;
        }

        if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
        keybd_event(0x12, 0, 0, UIntPtr.Zero);
        keybd_event(0x12, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        SetForegroundWindow(hwnd);
        Thread.Sleep(220);
        if (GetForegroundWindow() != hwnd)
        {
            Console.Error.WriteLine("CLAUDE_NOT_FOREGROUND");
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
