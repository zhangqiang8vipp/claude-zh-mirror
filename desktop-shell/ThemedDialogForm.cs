using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace ClaudeZH;

internal enum ThemedDialogKind
{
    Info,
    Warning,
    Error,
}

/// <summary>
/// Rounded, theme-synced WinForms alert dialog replacing native MessageBox.Show popups.
/// Supports crisp vector status icons, selectable/copyable error details, and Esc/Enter dismissal.
/// </summary>
internal sealed class ThemedDialogForm : Form
{
    private const int CS_DROPSHADOW = 0x00020000;
    private const int DialogWidth = 420;
    private const int CornerRadius = 16;

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();
    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);

    private readonly ThemePalette _palette;
    private readonly ThemedDialogKind _kind;
    private readonly string _title;
    private readonly string _summary;
    private readonly string? _detail;

    private readonly Font _titleFont = new("Microsoft YaHei UI", 12f, FontStyle.Bold);
    private readonly Font _bodyFont = new("Microsoft YaHei UI", 9.2f, FontStyle.Regular);
    private readonly Font _monoFont = new("Consolas", 8.6f, FontStyle.Regular);
    private readonly Font _btnFont = new("Microsoft YaHei UI", 9.2f, FontStyle.Bold);

    private Rectangle _copyBtnRect;
    private Rectangle _okBtnRect;
    private bool _hoverCopy;
    private bool _hoverOk;
    private bool _copied;
    private readonly System.Windows.Forms.Timer _copiedTimer;

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ClassStyle |= CS_DROPSHADOW;
            return cp;
        }
    }

    private ThemedDialogForm(string title, string message, ThemedDialogKind kind, bool dark)
    {
        _palette = WindowThemeChrome.GetPalette(dark);
        _kind = kind;
        _title = string.IsNullOrWhiteSpace(title) ? "Claude ZH" : title.Trim();

        int nl = message.IndexOf('\n');
        if (nl >= 0 && nl < message.Length - 1)
        {
            _summary = message[..nl].Trim();
            _detail = message[(nl + 1)..].Trim();
        }
        else
        {
            _summary = message.Trim();
            _detail = null;
        }

        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterParent;
        ShowInTaskbar = false;
        KeyPreview = true;
        DoubleBuffered = true;
        BackColor = _palette.Surface;
        Text = _title;

        _copiedTimer = new System.Windows.Forms.Timer { Interval = 1400 };
        _copiedTimer.Tick += (_, _) =>
        {
            _copiedTimer.Stop();
            _copied = false;
            Invalidate(_copyBtnRect);
        };

        int height = CalculateLayoutHeight();
        ClientSize = new Size(DialogWidth, height);

        if (!string.IsNullOrEmpty(_detail))
        {
            var detailBox = new TextBox
            {
                Multiline = true,
                ReadOnly = true,
                BorderStyle = BorderStyle.None,
                ScrollBars = ScrollBars.Vertical,
                WordWrap = true,
                Font = _monoFont,
                BackColor = _palette.KbdBg,
                ForeColor = _palette.TextSoft,
                Text = _detail,
                Location = new Point(32, 100),
                Size = new Size(DialogWidth - 64, 78),
            };
            Controls.Add(detailBox);
        }

        int btnY = height - 54;
        _okBtnRect = new Rectangle(DialogWidth - 24 - 104, btnY, 104, 34);
        _copyBtnRect = new Rectangle(24, btnY, 96, 34);
    }

    private int CalculateLayoutHeight()
    {
        using var g = CreateGraphics();
        var sumSize = g.MeasureString(_summary, _bodyFont, DialogWidth - 48);
        int baseH = 92 + (int)Math.Ceiling(sumSize.Height);
        if (!string.IsNullOrEmpty(_detail))
        {
            return Math.Max(246, baseH + 80);
        }
        return Math.Max(182, baseH + 56);
    }

    public static void ShowAlert(IWin32Window? owner, string message, string title, ThemedDialogKind kind, bool? darkOverride = null)
    {
        bool dark = darkOverride ?? ResolveThemeFromOwner(owner);
        using var dlg = new ThemedDialogForm(title, message, kind, dark);
        if (owner is Form f && f.Visible && !f.IsDisposed)
        {
            dlg.ShowDialog(f);
        }
        else
        {
            dlg.StartPosition = FormStartPosition.CenterScreen;
            dlg.ShowDialog();
        }
    }

    private static bool ResolveThemeFromOwner(IWin32Window? owner)
    {
        if (owner is Form f)
        {
            return f.BackColor.GetBrightness() < 0.4f;
        }
        return false;
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        WindowThemeChrome.ApplyPopupFrame(Handle, _palette.IsDark);
        using var path = BuildRoundedRect(new Rectangle(0, 0, Width, Height), CornerRadius);
        Region = new Region(path);
    }

    protected override void OnKeyDown(KeyEventArgs e)
    {
        if (e.KeyCode is Keys.Escape or Keys.Enter)
        {
            DialogResult = DialogResult.OK;
            Close();
            return;
        }
        base.OnKeyDown(e);
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        base.OnMouseDown(e);
        if (e.Button != MouseButtons.Left) return;
        if (_okBtnRect.Contains(e.Location))
        {
            DialogResult = DialogResult.OK;
            Close();
            return;
        }
        if (!string.IsNullOrEmpty(_detail) && _copyBtnRect.Contains(e.Location))
        {
            try { Clipboard.SetText($"{_title}\r\n{_summary}\r\n{_detail}"); } catch { }
            _copied = true;
            _copiedTimer.Stop();
            _copiedTimer.Start();
            Invalidate(_copyBtnRect);
            return;
        }
        if (e.Y < 80)
        {
            ReleaseCapture();
            SendMessage(Handle, 0xA1, 0x2, 0);
        }
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        bool hOk = _okBtnRect.Contains(e.Location);
        bool hCopy = !string.IsNullOrEmpty(_detail) && _copyBtnRect.Contains(e.Location);
        if (hOk != _hoverOk || hCopy != _hoverCopy)
        {
            _hoverOk = hOk;
            _hoverCopy = hCopy;
            Cursor = (hOk || hCopy) ? Cursors.Hand : Cursors.Default;
            Invalidate();
        }
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        base.OnMouseLeave(e);
        if (_hoverOk || _hoverCopy)
        {
            _hoverOk = false;
            _hoverCopy = false;
            Cursor = Cursors.Default;
            Invalidate();
        }
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

        using var bgBrush = new SolidBrush(_palette.Surface);
        g.FillRectangle(bgBrush, ClientRectangle);

        Color toneColor = _kind switch
        {
            ThemedDialogKind.Error => _palette.Danger,
            ThemedDialogKind.Warning => _palette.Warn,
            _ => _palette.Accent,
        };

        // Subtle top ambient tint
        using (var glowBrush = new LinearGradientBrush(
                   new Rectangle(0, 0, Width, 74),
                   Color.FromArgb(_palette.IsDark ? 34 : 26, toneColor),
                   Color.FromArgb(0, toneColor),
                   LinearGradientMode.Vertical))
        {
            g.FillRectangle(glowBrush, 0, 0, Width, 74);
        }

        // Border frame
        using (var borderPath = BuildRoundedRect(new Rectangle(0, 0, Width - 1, Height - 1), CornerRadius))
        using (var borderPen = new Pen(_palette.Border, 1f))
        {
            g.DrawPath(borderPen, borderPath);
        }

        // Icon badge
        var badgeRect = new Rectangle(24, 22, 42, 42);
        using (var badgePath = BuildRoundedRect(badgeRect, 13))
        using (var badgeFill = new SolidBrush(Color.FromArgb(_palette.IsDark ? 42 : 28, toneColor)))
        using (var badgeBorder = new Pen(Color.FromArgb(_palette.IsDark ? 92 : 76, toneColor), 1f))
        {
            g.FillPath(badgeFill, badgePath);
            g.DrawPath(badgeBorder, badgePath);
        }
        DrawStatusIcon(g, badgeRect, toneColor);

        // Title & summary
        using (var titleBrush = new SolidBrush(_palette.Text))
        {
            g.DrawString(_title, _titleFont, titleBrush, new RectangleF(78, 23, Width - 102, 26));
        }
        using (var bodyBrush = new SolidBrush(_palette.TextSoft))
        {
            g.DrawString(_summary, _bodyFont, bodyBrush, new RectangleF(78, 49, Width - 102, 56));
        }

        // Detail box container
        if (!string.IsNullOrEmpty(_detail))
        {
            var detailRect = new Rectangle(24, 92, Width - 48, 94);
            using var dPath = BuildRoundedRect(detailRect, 10);
            using var dFill = new SolidBrush(_palette.KbdBg);
            using var dBorder = new Pen(_palette.Divider, 1f);
            g.FillPath(dFill, dPath);
            g.DrawPath(dBorder, dPath);
        }

        // Copy button (when detail exists)
        if (!string.IsNullOrEmpty(_detail))
        {
            using var cPath = BuildRoundedRect(_copyBtnRect, 9);
            using var cFill = new SolidBrush(_hoverCopy ? _palette.SurfaceHover : _palette.KbdBg);
            using var cBorder = new Pen(_palette.Border, 1f);
            using var cText = new SolidBrush(_copied ? _palette.Green : _palette.TextSoft);
            g.FillPath(cFill, cPath);
            g.DrawPath(cBorder, cPath);
            var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.DrawString(_copied ? "已复制" : "复制详情", _bodyFont, cText, _copyBtnRect, sf);
        }

        // Primary OK button (muted matte tones matching v2 CSS --accent-solid / --danger-solid)
        Color okBg = _kind == ThemedDialogKind.Error
            ? (_palette.IsDark ? Color.FromArgb(156, 63, 56) : Color.FromArgb(178, 65, 57))
            : (_palette.IsDark ? Color.FromArgb(158, 79, 51) : _palette.Accent);
        if (_hoverOk) okBg = ControlPaint.Light(okBg, _palette.IsDark ? 0.14f : 0.08f);
        using (var oPath = BuildRoundedRect(_okBtnRect, 9))
        using (var oFill = new SolidBrush(okBg))
        using (var oText = new SolidBrush(_palette.IsDark ? Color.FromArgb(245, 236, 227) : Color.FromArgb(255, 249, 243)))
        {
            g.FillPath(oFill, oPath);
            var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.DrawString("知道了", _btnFont, oText, _okBtnRect, sf);
        }
    }

    private void DrawStatusIcon(Graphics g, Rectangle rect, Color color)
    {
        float cx = rect.X + rect.Width / 2f;
        float cy = rect.Y + rect.Height / 2f;
        using var pen = new Pen(color, 2f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round };

        if (_kind == ThemedDialogKind.Error)
        {
            g.DrawEllipse(pen, cx - 9, cy - 9, 18, 18);
            g.DrawLine(pen, cx - 3.5f, cy - 3.5f, cx + 3.5f, cy + 3.5f);
            g.DrawLine(pen, cx + 3.5f, cy - 3.5f, cx - 3.5f, cy + 3.5f);
        }
        else if (_kind == ThemedDialogKind.Warning)
        {
            var pts = new[] { new PointF(cx, cy - 9), new PointF(cx + 9.5f, cy + 7.5f), new PointF(cx - 9.5f, cy + 7.5f) };
            g.DrawPolygon(pen, pts);
            g.DrawLine(pen, cx, cy - 3f, cx, cy + 2f);
            using var dot = new SolidBrush(color);
            g.FillEllipse(dot, cx - 1.2f, cy + 4.2f, 2.4f, 2.4f);
        }
        else
        {
            g.DrawEllipse(pen, cx - 9, cy - 9, 18, 18);
            g.DrawLine(pen, cx, cy - 1f, cx, cy + 4.5f);
            using var dot = new SolidBrush(color);
            g.FillEllipse(dot, cx - 1.2f, cy - 5.2f, 2.4f, 2.4f);
        }
    }

    private static GraphicsPath BuildRoundedRect(Rectangle bounds, int radius)
    {
        int d = radius * 2;
        var path = new GraphicsPath();
        path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
        path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
        path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
        path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _copiedTimer.Dispose();
            _titleFont.Dispose();
            _bodyFont.Dispose();
            _monoFont.Dispose();
            _btnFont.Dispose();
        }
        base.Dispose(disposing);
    }
}
