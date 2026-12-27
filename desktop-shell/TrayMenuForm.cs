using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace ClaudeZH;

internal enum TrayIconKind
{
    Home,
    Screen,
    Composer,
    Legacy,
    Viewer,
    Hide,
    Power,
}

internal sealed record TrayMenuEntry(
    string Label,
    string? Hint = null,
    bool HintAsBadge = false,
    TrayIconKind Icon = TrayIconKind.Home,
    bool IsDanger = false,
    bool IsSeparator = false,
    Action? OnClick = null)
{
    public static TrayMenuEntry Separator => new("", IsSeparator: true);
}

/// <summary>
/// Modern rounded, theme-synced system tray popup replacing the default WinForms ContextMenuStrip.
/// Renders crisp vector icons, version badge, live status dot, and dynamic shortcut pills.
/// </summary>
internal sealed class TrayMenuForm : Form
{
    private const int CS_DROPSHADOW = 0x00020000;
    private const int HeaderHeight = 56;
    private const int RowHeight = 36;
    private const int SeparatorHeight = 11;
    private const int OuterPadX = 6;
    private const int OuterPadY = 6;
    private const int BaseWidth = 276;

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    private readonly List<TrayMenuEntry> _entries;
    private readonly List<Rectangle> _rowBounds = new();
    private readonly ThemePalette _palette;
    private readonly Icon? _appIcon;
    private readonly string _title;
    private readonly string _version;
    private readonly string _statusText;
    private readonly bool _statusOnline;
    private readonly Action<Action> _dispatch;
    private readonly System.Windows.Forms.Timer _fadeTimer;
    private int _hoverIndex = -1;
    private bool _closing;

    public TrayMenuForm(
        IReadOnlyList<TrayMenuEntry> entries,
        bool dark,
        Icon? appIcon,
        string title,
        string statusText,
        bool statusOnline,
        Action<Action> dispatch)
    {
        _entries = new List<TrayMenuEntry>(entries);
        _palette = WindowThemeChrome.GetPalette(dark);
        _appIcon = appIcon;
        _title = title;
        var ver = Assembly.GetExecutingAssembly().GetName().Version;
        _version = ver != null ? $"v{ver.Major}.{ver.Minor}.{Math.Max(0, ver.Build)}" : "v2.0";
        _statusText = statusText;
        _statusOnline = statusOnline;
        _dispatch = dispatch;

        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        KeyPreview = true;
        BackColor = _palette.Surface;
        Opacity = 0.0;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);

        _fadeTimer = new System.Windows.Forms.Timer { Interval = 14 };
        _fadeTimer.Tick += (_, _) =>
        {
            if (_closing || IsDisposed) { _fadeTimer.Stop(); return; }
            double next = Opacity + 0.18;
            if (next >= 1.0)
            {
                Opacity = 1.0;
                _fadeTimer.Stop();
            }
            else
            {
                Opacity = next;
            }
        };

        RecalculateLayout();
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ClassStyle |= CS_DROPSHADOW;
            return cp;
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        WindowThemeChrome.ApplyPopupFrame(Handle, _palette.IsDark);
    }

    private float ScaleFactor => DeviceDpi / 96f;
    private int S(int px) => (int)Math.Round(px * ScaleFactor);

    private void RecalculateLayout()
    {
        _rowBounds.Clear();
        int width = S(BaseWidth);
        int y = S(HeaderHeight) + S(OuterPadY);
        foreach (var entry in _entries)
        {
            int h = entry.IsSeparator ? S(SeparatorHeight) : S(RowHeight);
            _rowBounds.Add(new Rectangle(S(OuterPadX), y, width - S(OuterPadX) * 2, h));
            y += h;
        }
        Size = new Size(width, y + S(OuterPadY) + S(2));
    }

    public void ShowAtCursor()
    {
        Point cursor = Cursor.Position;
        Rectangle area = Screen.FromPoint(cursor).WorkingArea;
        int margin = S(10);

        int x = cursor.X - Width / 2;
        int y = cursor.Y - Height - S(8);

        if (y < area.Top + margin) y = cursor.Y + S(12);
        x = Math.Clamp(x, area.Left + margin, Math.Max(area.Left + margin, area.Right - Width - margin));
        y = Math.Clamp(y, area.Top + margin, Math.Max(area.Top + margin, area.Bottom - Height - margin));

        Location = new Point(x, y);
        Show();
        SetForegroundWindow(Handle);
        Activate();
        Focus();
        _fadeTimer.Start();
    }

    private void DismissAndRun(Action? action)
    {
        if (_closing) return;
        _closing = true;
        _fadeTimer.Stop();
        Hide();
        Close();
        if (action != null) _dispatch(action);
    }

    protected override void OnDeactivate(EventArgs e)
    {
        base.OnDeactivate(e);
        if (!_closing) DismissAndRun(null);
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        int hit = -1;
        for (int i = 0; i < _entries.Count; i++)
        {
            if (!_entries[i].IsSeparator && _rowBounds[i].Contains(e.Location))
            {
                hit = i;
                break;
            }
        }
        if (hit != _hoverIndex)
        {
            _hoverIndex = hit;
            Cursor = hit >= 0 ? Cursors.Hand : Cursors.Default;
            Invalidate();
        }
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        base.OnMouseLeave(e);
        if (_hoverIndex != -1)
        {
            _hoverIndex = -1;
            Invalidate();
        }
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        base.OnMouseUp(e);
        if (e.Button != MouseButtons.Left) return;
        for (int i = 0; i < _entries.Count; i++)
        {
            if (!_entries[i].IsSeparator && _rowBounds[i].Contains(e.Location))
            {
                DismissAndRun(_entries[i].OnClick);
                return;
            }
        }
    }

    protected override void OnKeyDown(KeyEventArgs e)
    {
        base.OnKeyDown(e);
        if (e.KeyCode == Keys.Escape)
        {
            DismissAndRun(null);
            return;
        }
        if (e.KeyCode == Keys.Enter && _hoverIndex >= 0 && _hoverIndex < _entries.Count && !_entries[_hoverIndex].IsSeparator)
        {
            DismissAndRun(_entries[_hoverIndex].OnClick);
            return;
        }
        if (e.KeyCode == Keys.Down || e.KeyCode == Keys.Up)
        {
            int dir = e.KeyCode == Keys.Down ? 1 : -1;
            int idx = _hoverIndex;
            for (int step = 0; step < _entries.Count; step++)
            {
                idx = (idx + dir + _entries.Count) % _entries.Count;
                if (!_entries[idx].IsSeparator)
                {
                    _hoverIndex = idx;
                    Invalidate();
                    break;
                }
            }
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _fadeTimer.Dispose();
        base.Dispose(disposing);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
        g.Clear(_palette.Surface);

        using var borderPen = new Pen(_palette.Border, 1f);
        g.DrawRectangle(borderPen, 0, 0, Width - 1, Height - 1);

        DrawHeader(g);
        DrawEntries(g);
    }

    private void DrawHeader(Graphics g)
    {
        int headerH = S(HeaderHeight);
        int padX = S(14);
        int iconSize = S(26);
        int iconY = (headerH - iconSize) / 2;

        if (_appIcon != null)
        {
            g.DrawIcon(_appIcon, new Rectangle(padX, iconY, iconSize, iconSize));
        }

        int textX = padX + iconSize + S(10);
        using var titleFont = new Font("Microsoft YaHei UI", 9.75f, FontStyle.Bold);
        using var subFont = new Font("Microsoft YaHei UI", 7.8f, FontStyle.Regular);
        using var badgeFont = new Font("Segoe UI", 7.4f, FontStyle.Regular);
        using var titleBrush = new SolidBrush(_palette.Text);
        using var mutedBrush = new SolidBrush(_palette.TextMuted);

        var titleSize = TextRenderer.MeasureText(g, _title, titleFont, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
        int titleY = S(11);
        g.DrawString(_title, titleFont, titleBrush, textX, titleY - 1);

        // Version pill
        var verSize = TextRenderer.MeasureText(g, _version, badgeFont, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
        int pillX = textX + titleSize.Width + S(8);
        int pillY = titleY + Math.Max(0, (titleSize.Height - (verSize.Height + S(2))) / 2);
        var pillRect = new Rectangle(pillX, pillY, verSize.Width + S(10), verSize.Height + S(3));
        using (var pillPath = RoundedRect(pillRect, S(5)))
        using (var pillBg = new SolidBrush(_palette.KbdBg))
        using (var pillPen = new Pen(_palette.KbdBorder, 1f))
        {
            g.FillPath(pillBg, pillPath);
            g.DrawPath(pillPen, pillPath);
        }
        TextRenderer.DrawText(g, _version, badgeFont, pillRect, _palette.TextSoft,
            TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);

        // Status line with live dot
        int dotSize = S(6);
        int statusY = S(32);
        Color dotColor = _statusOnline ? _palette.Green : _palette.Warn;
        using (var dotHalo = new SolidBrush(Color.FromArgb(44, dotColor)))
        using (var dotBrush = new SolidBrush(dotColor))
        {
            g.FillEllipse(dotHalo, textX - S(2), statusY + S(2) - S(2), dotSize + S(4), dotSize + S(4));
            g.FillEllipse(dotBrush, textX, statusY + S(2), dotSize, dotSize);
        }
        g.DrawString(_statusText, subFont, mutedBrush, textX + dotSize + S(6), statusY - S(1));

        // Divider below header
        using var divPen = new Pen(_palette.Divider, 1f);
        g.DrawLine(divPen, S(10), headerH, Width - S(10), headerH);
    }

    private void DrawEntries(Graphics g)
    {
        using var labelFont = new Font("Microsoft YaHei UI", 9.0f, FontStyle.Regular);
        using var hintFont = new Font("Microsoft YaHei UI", 7.6f, FontStyle.Regular);
        using var divPen = new Pen(_palette.Divider, 1f);

        for (int i = 0; i < _entries.Count; i++)
        {
            var entry = _entries[i];
            var rect = _rowBounds[i];
            if (entry.IsSeparator)
            {
                int midY = rect.Top + rect.Height / 2;
                g.DrawLine(divPen, S(12), midY, Width - S(12), midY);
                continue;
            }

            bool hovered = i == _hoverIndex;
            if (hovered)
            {
                using var path = RoundedRect(rect, S(7));
                using var fill = new SolidBrush(entry.IsDanger ? _palette.DangerHover : _palette.SurfaceHover);
                g.FillPath(fill, path);
            }

            Color fg = entry.IsDanger
                ? (hovered ? _palette.Danger : _palette.Danger)
                : (hovered ? _palette.Text : _palette.TextSoft);
            Color iconColor = entry.IsDanger
                ? _palette.Danger
                : (hovered ? _palette.Accent : _palette.TextMuted);

            int iconSize = S(15);
            int iconX = rect.Left + S(10);
            int iconY = rect.Top + (rect.Height - iconSize) / 2;
            DrawVectorIcon(g, entry.Icon, new RectangleF(iconX, iconY, iconSize, iconSize), iconColor);

            int rightLimit = rect.Right - S(10);
            if (!string.IsNullOrEmpty(entry.Hint))
            {
                var hintSize = TextRenderer.MeasureText(g, entry.Hint, hintFont, new Size(int.MaxValue, int.MaxValue), TextFormatFlags.NoPadding);
                if (entry.HintAsBadge)
                {
                    int bw = hintSize.Width + S(10);
                    int bh = hintSize.Height + S(4);
                    var bRect = new Rectangle(rect.Right - S(9) - bw, rect.Top + (rect.Height - bh) / 2, bw, bh);
                    using (var bp = RoundedRect(bRect, S(5)))
                    using (var bg = new SolidBrush(_palette.KbdBg))
                    using (var bpPen = new Pen(_palette.KbdBorder, 1f))
                    {
                        g.FillPath(bg, bp);
                        g.DrawPath(bpPen, bp);
                    }
                    TextRenderer.DrawText(g, entry.Hint, hintFont, bRect, _palette.TextMuted,
                        TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
                    rightLimit = bRect.Left - S(8);
                }
                else
                {
                    var hRect = new Rectangle(rect.Right - S(10) - hintSize.Width - S(2), rect.Top, hintSize.Width + S(2), rect.Height);
                    TextRenderer.DrawText(g, entry.Hint, hintFont, hRect, _palette.TextMuted,
                        TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
                    rightLimit = hRect.Left - S(8);
                }
            }

            int labelX = iconX + iconSize + S(10);
            var labelRect = new Rectangle(labelX, rect.Top, Math.Max(40, rightLimit - labelX), rect.Height);
            TextRenderer.DrawText(g, entry.Label, labelFont, labelRect, fg,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding);
        }
    }

    private static GraphicsPath RoundedRect(Rectangle r, int radius)
    {
        int d = Math.Max(2, radius * 2);
        var path = new GraphicsPath();
        path.AddArc(r.Left, r.Top, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Top, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.Left, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    private static void DrawVectorIcon(Graphics g, TrayIconKind kind, RectangleF b, Color color)
    {
        float stroke = Math.Max(1.25f, b.Width / 11f);
        using var pen = new Pen(color, stroke) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round };
        float x = b.X, y = b.Y, w = b.Width, h = b.Height;

        switch (kind)
        {
            case TrayIconKind.Home:
                g.DrawLines(pen, new[]
                {
                    new PointF(x + w * 0.14f, y + h * 0.46f),
                    new PointF(x + w * 0.50f, y + h * 0.16f),
                    new PointF(x + w * 0.86f, y + h * 0.46f),
                });
                g.DrawRectangle(pen, x + w * 0.24f, y + h * 0.46f, w * 0.52f, h * 0.40f);
                break;

            case TrayIconKind.Screen:
                g.DrawRectangle(pen, x + w * 0.10f, y + h * 0.16f, w * 0.80f, h * 0.54f);
                g.DrawLine(pen, x + w * 0.50f, y + h * 0.70f, x + w * 0.50f, y + h * 0.86f);
                g.DrawLine(pen, x + w * 0.30f, y + h * 0.86f, x + w * 0.70f, y + h * 0.86f);
                break;

            case TrayIconKind.Composer:
                g.DrawLines(pen, new[]
                {
                    new PointF(x + w * 0.16f, y + h * 0.22f),
                    new PointF(x + w * 0.84f, y + h * 0.22f),
                    new PointF(x + w * 0.84f, y + h * 0.68f),
                    new PointF(x + w * 0.46f, y + h * 0.68f),
                    new PointF(x + w * 0.24f, y + h * 0.86f),
                    new PointF(x + w * 0.24f, y + h * 0.68f),
                    new PointF(x + w * 0.16f, y + h * 0.68f),
                    new PointF(x + w * 0.16f, y + h * 0.22f),
                });
                g.DrawLine(pen, x + w * 0.38f, y + h * 0.45f, x + w * 0.62f, y + h * 0.45f);
                g.DrawLine(pen, x + w * 0.50f, y + h * 0.33f, x + w * 0.50f, y + h * 0.57f);
                break;

            case TrayIconKind.Legacy:
                g.DrawArc(pen, x + w * 0.16f, y + h * 0.16f, w * 0.68f, h * 0.68f, -40, 290);
                g.DrawLines(pen, new[]
                {
                    new PointF(x + w * 0.16f, y + h * 0.20f),
                    new PointF(x + w * 0.16f, y + h * 0.42f),
                    new PointF(x + w * 0.38f, y + h * 0.42f),
                });
                break;

            case TrayIconKind.Viewer:
                g.DrawArc(pen, x + w * 0.10f, y + h * 0.24f, w * 0.80f, h * 0.52f, 0, 360);
                g.DrawEllipse(pen, x + w * 0.37f, y + h * 0.37f, w * 0.26f, h * 0.26f);
                break;

            case TrayIconKind.Hide:
                g.DrawLine(pen, x + w * 0.18f, y + h * 0.58f, x + w * 0.82f, y + h * 0.58f);
                break;

            case TrayIconKind.Power:
                g.DrawArc(pen, x + w * 0.18f, y + h * 0.22f, w * 0.64f, h * 0.64f, -55, 290);
                g.DrawLine(pen, x + w * 0.50f, y + h * 0.12f, x + w * 0.50f, y + h * 0.46f);
                break;
        }
    }
}
