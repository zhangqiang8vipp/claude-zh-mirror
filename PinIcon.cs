using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

class PinIcon
{
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")]
    static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr LoadImage(IntPtr hInst, string lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);
    [DllImport("user32.dll")]
    static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
    [DllImport("user32.dll")]
    static extern int GetSystemMetrics(int nIndex);

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct PROPERTYKEY { public Guid fmtid; public uint pid; }

    [StructLayout(LayoutKind.Explicit)]
    struct PROPVARIANT
    {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pwszVal;
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        int GetCount(out uint cProps);
        int GetAt(uint iProp, out PROPERTYKEY pkey);
        int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        int Commit();
    }

    [DllImport("shell32.dll")]
    static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore propertyStore);
    [DllImport("ole32.dll")]
    static extern int PropVariantClear(ref PROPVARIANT pvar);

    static readonly Guid PKEY_AppUserModel_Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    static readonly PROPERTYKEY PKEY_AppUserModel_ID = new PROPERTYKEY { fmtid = PKEY_AppUserModel_Format, pid = 5 };
    static readonly PROPERTYKEY PKEY_AppUserModel_RelaunchCommand = new PROPERTYKEY { fmtid = PKEY_AppUserModel_Format, pid = 2 };
    static readonly PROPERTYKEY PKEY_AppUserModel_RelaunchIconResource = new PROPERTYKEY { fmtid = PKEY_AppUserModel_Format, pid = 3 };
    static readonly PROPERTYKEY PKEY_AppUserModel_RelaunchDisplayNameResource = new PROPERTYKEY { fmtid = PKEY_AppUserModel_Format, pid = 4 };

    static void SetStringProp(IPropertyStore store, PROPERTYKEY key, string val)
    {
        PROPVARIANT pv = new PROPVARIANT();
        pv.vt = 31; // VT_LPWSTR
        pv.pwszVal = Marshal.StringToCoTaskMemUni(val);
        try { store.SetValue(ref key, ref pv); }
        finally { PropVariantClear(ref pv); }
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

    static bool TryExtractInt(string json, string key, out int val)
    {
        val = 0;
        var m = Regex.Match(json, "\"" + key + "\"\\s*:\\s*(-?\\d+)");
        return m.Success && int.TryParse(m.Groups[1].Value, out val);
    }

    static void RestoreWindowGeometry(IntPtr hWnd, string baseDir)
    {
        try
        {
            string cfgPath = Path.Combine(baseDir, "config.json");
            if (!File.Exists(cfgPath)) return;
            string json = File.ReadAllText(cfgPath, Encoding.UTF8);
            int x, y, w, h;
            if (!TryExtractInt(json, "winX", out x) || !TryExtractInt(json, "winY", out y) ||
                !TryExtractInt(json, "winW", out w) || !TryExtractInt(json, "winH", out h))
                return;

            if (w < 420 || h < 420 || w > 6000 || h > 4000) return;

            // Clamp against current virtual multi-monitor desktop bounds (safe if secondary monitor was unplugged)
            int vx = GetSystemMetrics(76); // SM_XVIRTUALSCREEN
            int vy = GetSystemMetrics(77); // SM_YVIRTUALSCREEN
            int vw = GetSystemMetrics(78); // SM_CXVIRTUALSCREEN
            int vh = GetSystemMetrics(79); // SM_CYVIRTUALSCREEN
            if (vw > 0 && vh > 0)
            {
                if (w > vw) w = vw;
                if (h > vh) h = vh;
                if (x < vx - 20) x = vx + 40;
                if (y < vy - 20) y = vy + 40;
                if (x + 120 > vx + vw) x = vx + vw - w;
                if (y + 80 > vy + vh) y = vy + vh - h;
            }
            MoveWindow(hWnd, x, y, w, h, true);
        }
        catch { }
    }

    [STAThread]
    static void Main(string[] args)
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string icoPath = args.Length > 0 ? args[0] : Path.Combine(baseDir, "claude-zh.ico");
        string launchCmd = args.Length > 1 ? args[1] : Path.Combine(baseDir, "启动-Claude中文镜像.bat");

        IntPtr hWnd = IntPtr.Zero;
        for (int i = 0; i < 40; i++)
        {
            hWnd = FindClaudeZhWindow();
            if (hWnd != IntPtr.Zero) break;
            Thread.Sleep(250);
        }
        if (hWnd == IntPtr.Zero) return;

        // 1. Restore saved window position & size
        RestoreWindowGeometry(hWnd, baseDir);

        // 2. Set independent AppUserModelID + RelaunchCommand + RelaunchIconResource for Taskbar pinning
        try
        {
            Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
            IPropertyStore store;
            if (SHGetPropertyStoreForWindow(hWnd, ref iid, out store) == 0 && store != null)
            {
                SetStringProp(store, PKEY_AppUserModel_ID, "ClaudeZH.Mirror.DesktopApp");
                SetStringProp(store, PKEY_AppUserModel_RelaunchDisplayNameResource, "Claude ZH");
                SetStringProp(store, PKEY_AppUserModel_RelaunchIconResource, icoPath + ",0");
                SetStringProp(store, PKEY_AppUserModel_RelaunchCommand, "cmd.exe /c \"" + launchCmd + "\"");
                store.Commit();
                Marshal.ReleaseComObject(store);
            }
        }
        catch { }

        // 3. Stamp Win32 WM_SETICON directly
        const uint IMAGE_ICON = 1;
        const uint LR_LOADFROMFILE = 0x0010;
        const uint WM_SETICON = 0x0080;
        IntPtr hIconBig = LoadImage(IntPtr.Zero, icoPath, IMAGE_ICON, 48, 48, LR_LOADFROMFILE);
        IntPtr hIconSmall = LoadImage(IntPtr.Zero, icoPath, IMAGE_ICON, 16, 16, LR_LOADFROMFILE);
        if (hIconBig != IntPtr.Zero) SendMessage(hWnd, WM_SETICON, (IntPtr)1, hIconBig);
        if (hIconSmall != IntPtr.Zero) SendMessage(hWnd, WM_SETICON, (IntPtr)0, hIconSmall);
    }
}
