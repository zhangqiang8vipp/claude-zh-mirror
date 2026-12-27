using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;
using System.Windows.Forms;
using Microsoft.Win32;

namespace ClaudeZH;

internal readonly record struct ThemePalette(
    bool IsDark,
    Color Caption,
    Color CaptionText,
    Color Border,
    Color Surface,
    Color SurfaceHover,
    Color Text,
    Color TextSoft,
    Color TextMuted,
    Color Divider,
    Color Accent,
    Color AccentSoft,
    Color Green,
    Color Warn,
    Color Danger,
    Color DangerHover,
    Color KbdBg,
    Color KbdBorder);

/// <summary>
/// Shared Windows 11 DWM title bar styling and warm Claude ZH light/dark palette tokens.
/// Keeps native Snap Layouts, rounded corners, resize borders, and DPI behavior intact.
/// </summary>
internal static class WindowThemeChrome
{
    private const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    private const int DWMWA_BORDER_COLOR = 34;
    private const int DWMWA_CAPTION_COLOR = 35;
    private const int DWMWA_TEXT_COLOR = 36;
    private const int DWMWCP_ROUND = 2;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    public static readonly ThemePalette Light = new(
        IsDark: false,
        Caption: Color.FromArgb(240, 235, 226),      // #f0ebe2 (--sidebar)
        CaptionText: Color.FromArgb(41, 34, 28),     // #29221c (--text)
        Border: Color.FromArgb(220, 212, 199),       // #dcd4c7
        Surface: Color.FromArgb(255, 253, 249),      // #fffdf9 (--surface)
        SurfaceHover: Color.FromArgb(242, 236, 226), // #f2ece2
        Text: Color.FromArgb(41, 34, 28),            // #29221c
        TextSoft: Color.FromArgb(93, 81, 68),        // #5d5144
        TextMuted: Color.FromArgb(140, 126, 111),    // #8c7e6f
        Divider: Color.FromArgb(231, 224, 212),      // #e7e0d4
        Accent: Color.FromArgb(169, 79, 48),         // #a94f30 (--accent-solid)
        AccentSoft: Color.FromArgb(26, 189, 93, 59),
        Green: Color.FromArgb(61, 138, 90),          // #3d8a5a
        Warn: Color.FromArgb(168, 115, 27),          // #a8731b
        Danger: Color.FromArgb(178, 65, 57),         // #b24139
        DangerHover: Color.FromArgb(247, 233, 231),  // #f7e9e7
        KbdBg: Color.FromArgb(243, 238, 229),        // #f3eee5
        KbdBorder: Color.FromArgb(221, 212, 198));   // #ddd4c6

    public static readonly ThemePalette Dark = new(
        IsDark: true,
        Caption: Color.FromArgb(17, 16, 14),         // #11100e (--sidebar)
        CaptionText: Color.FromArgb(238, 230, 218),  // #eee6da (--text)
        Border: Color.FromArgb(48, 42, 35),          // #302a23
        Surface: Color.FromArgb(28, 25, 21),         // #1c1915
        SurfaceHover: Color.FromArgb(42, 36, 30),    // #2a241e
        Text: Color.FromArgb(238, 230, 218),         // #eee6da
        TextSoft: Color.FromArgb(197, 183, 163),     // #c5b7a3
        TextMuted: Color.FromArgb(146, 132, 116),    // #928474
        Divider: Color.FromArgb(44, 38, 32),         // #2c2620
        Accent: Color.FromArgb(212, 130, 98),        // #d48262
        AccentSoft: Color.FromArgb(30, 212, 130, 98),
        Green: Color.FromArgb(103, 182, 133),        // #67b685
        Warn: Color.FromArgb(212, 162, 76),          // #d4a24c
        Danger: Color.FromArgb(226, 119, 111),       // #e2776f
        DangerHover: Color.FromArgb(53, 33, 31),     // #35211f
        KbdBg: Color.FromArgb(37, 32, 27),           // #25201b
        KbdBorder: Color.FromArgb(58, 50, 42));      // #3a322a

    public static ThemePalette GetPalette(bool dark) => dark ? Dark : Light;

    public static bool ResolveInitialDarkTheme(string rootDir)
    {
        try
        {
            string statePath = Path.Combine(rootDir, "v2-data", "state.json");
            if (File.Exists(statePath))
            {
                // state.json can grow with session messages; read cleanly via JsonNode.
                string json = File.ReadAllText(statePath, Encoding.UTF8);
                var root = JsonNode.Parse(json) as JsonObject;
                string? theme = root?["settings"]?["theme"]?.GetValue<string>();
                if (string.Equals(theme, "dark", StringComparison.OrdinalIgnoreCase)) return true;
                if (string.Equals(theme, "light", StringComparison.OrdinalIgnoreCase)) return false;
            }
        }
        catch { }

        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            if (key?.GetValue("AppsUseLightTheme") is int val) return val == 0;
        }
        catch { }

        return false;
    }

    private static int ToColorRef(Color c) => c.R | (c.G << 8) | (c.B << 16);

    public static void ApplyWindowChrome(Form form, bool dark, Color? customCaption = null, Color? customBorder = null, Color? customText = null)
    {
        ThemePalette p = GetPalette(dark);
        Color caption = customCaption ?? p.Caption;
        Color border = customBorder ?? p.Border;
        Color text = customText ?? p.CaptionText;

        form.BackColor = caption;
        if (!form.IsHandleCreated || form.IsDisposed) return;

        try
        {
            int useDark = dark ? 1 : 0;
            DwmSetWindowAttribute(form.Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref useDark, sizeof(int));

            int corner = DWMWCP_ROUND;
            DwmSetWindowAttribute(form.Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, sizeof(int));

            int capRef = ToColorRef(caption);
            DwmSetWindowAttribute(form.Handle, DWMWA_CAPTION_COLOR, ref capRef, sizeof(int));

            int textRef = ToColorRef(text);
            DwmSetWindowAttribute(form.Handle, DWMWA_TEXT_COLOR, ref textRef, sizeof(int));

            int borderRef = ToColorRef(border);
            DwmSetWindowAttribute(form.Handle, DWMWA_BORDER_COLOR, ref borderRef, sizeof(int));
        }
        catch { }
    }

    public static void ApplyPopupFrame(IntPtr handle, bool dark)
    {
        ThemePalette p = GetPalette(dark);
        try
        {
            int useDark = dark ? 1 : 0;
            DwmSetWindowAttribute(handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref useDark, sizeof(int));

            int corner = DWMWCP_ROUND;
            DwmSetWindowAttribute(handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, sizeof(int));

            int borderRef = ToColorRef(p.Border);
            DwmSetWindowAttribute(handle, DWMWA_BORDER_COLOR, ref borderRef, sizeof(int));
        }
        catch { }
    }
}
