using System;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace ClaudeZH;

/// <summary>
/// Event-driven, zero-polling bidirectional text clipboard bridge between Windows and WSL :99 X11.
/// - Windows -> :99: uses Win32 WM_CLIPBOARDUPDATE (AddClipboardFormatListener) and pushes pure
///   non-CJK text to http://127.0.0.1:18766/set-clipboard (CJK text is never leaked into :99).
/// - :99 -> Windows: consumes http://127.0.0.1:18766/events (XFixes 0% CPU SSE) and writes to
///   the Windows clipboard with loop-prevention tracking.
/// </summary>
sealed class ClipboardSyncBridge : IDisposable
{
    public const int WM_CLIPBOARDUPDATE = 0x031D;

    [DllImport("user32.dll", SetLastError = true)]
    static extern bool AddClipboardFormatListener(IntPtr hwnd);
    [DllImport("user32.dll", SetLastError = true)]
    static extern bool RemoveClipboardFormatListener(IntPtr hwnd);

    private const int MaxTextChars = 512 * 1024;
    private const string BridgeBase = "http://127.0.0.1:18766";

    // Block CJK ideographs, kana, hangul, and CJK fullwidth punctuation; keep standard typography (—, “, ”, …, →).
    private static readonly Regex CjkRegex = new(
        @"[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF\u3001-\u3003\u3008-\u3011\u3014-\u301F\uFF01-\uFF60]",
        RegexOptions.Compiled);

    private readonly Form _host;
    private readonly HttpClient _postClient = new() { Timeout = TimeSpan.FromSeconds(4) };
    private readonly HttpClient _sseClient = new() { Timeout = Timeout.InfiniteTimeSpan };
    private readonly CancellationTokenSource _cts = new();
    private readonly object _lock = new();
    private IntPtr _hwnd = IntPtr.Zero;
    private bool _listening;
    private bool _disposed;
    private string _lastFromX99 = "";
    private long _lastFromX99Tick;
    private string _lastSentToX99 = "";
    private long _lastSentToX99Tick;
    private int _pushSeq;

    public ClipboardSyncBridge(Form host)
    {
        _host = host;
    }

    public void Start()
    {
        if (_disposed || !_host.IsHandleCreated) return;
        if (!_listening)
        {
            _hwnd = _host.Handle;
            _listening = AddClipboardFormatListener(_hwnd);
        }
        _ = Task.Run(() => SseLoopAsync(_cts.Token));
        // Seed current non-CJK Windows clipboard into :99 once on start (best effort).
        _host.BeginInvoke(new Action(() => PushCurrentWindowsClipboard()));
    }

    public void OnClipboardUpdate()
    {
        if (_disposed) return;
        PushCurrentWindowsClipboard();
    }

    private void PushCurrentWindowsClipboard()
    {
        string text = ReadWindowsClipboardText();
        if (string.IsNullOrWhiteSpace(text) || text.Length > MaxTextChars) return;
        string normalized = text.Replace("\r\n", "\n");

        // Never leak Chinese / CJK text directly into the hardened US :99 desktop clipboard.
        if (CjkRegex.IsMatch(normalized)) return;

        long now = Environment.TickCount64;
        lock (_lock)
        {
            if (normalized == _lastFromX99 && now - _lastFromX99Tick < 3500) return;
            if (normalized == _lastSentToX99 && now - _lastSentToX99Tick < 1500) return;
            _lastSentToX99 = normalized;
            _lastSentToX99Tick = now;
        }

        int seq = Interlocked.Increment(ref _pushSeq);
        _ = Task.Run(async () =>
        {
            try
            {
                if (_disposed || seq != Volatile.Read(ref _pushSeq)) return;
                var payload = JsonSerializer.Serialize(new { text = normalized, autoPaste = false });
                using var body = new StringContent(payload, Encoding.UTF8, "application/json");
                using var res = await _postClient.PostAsync(BridgeBase + "/set-clipboard", body, _cts.Token);
                // Silent best-effort: if :99 desktop bridge isn't running yet, do not bother the user.
            }
            catch { }
        });
    }

    private async Task SseLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Get, BridgeBase + "/events");
                using var res = await _sseClient.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
                if (!res.IsSuccessStatusCode)
                {
                    await Task.Delay(2500, ct);
                    continue;
                }
                using var stream = await res.Content.ReadAsStreamAsync(ct);
                using var reader = new StreamReader(stream, Encoding.UTF8);
                var dataBuf = new StringBuilder();
                while (!ct.IsCancellationRequested)
                {
                    string? line = await reader.ReadLineAsync(ct);
                    if (line == null) break;
                    if (line.Length == 0)
                    {
                        if (dataBuf.Length > 0)
                        {
                            HandleSseData(dataBuf.ToString());
                            dataBuf.Clear();
                        }
                        continue;
                    }
                    if (line.StartsWith("data:", StringComparison.Ordinal))
                    {
                        if (dataBuf.Length > 0) dataBuf.Append('\n');
                        dataBuf.Append(line.AsSpan(5).Trim());
                    }
                }
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                try { await Task.Delay(2500, ct); } catch (OperationCanceledException) { break; }
            }
        }
    }

    private void HandleSseData(string json)
    {
        if (_disposed) return;
        string? text = null;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("text", out var el) && el.ValueKind == JsonValueKind.String)
                text = el.GetString();
        }
        catch { return; }

        if (string.IsNullOrEmpty(text) || text.Length > MaxTextChars) return;
        string normalized = text.Replace("\r\n", "\n");

        long now = Environment.TickCount64;
        lock (_lock)
        {
            if (normalized == _lastSentToX99 && now - _lastSentToX99Tick < 3500) return;
            _lastFromX99 = normalized;
            _lastFromX99Tick = now;
        }

        try
        {
            if (!_host.IsDisposed && _host.IsHandleCreated)
            {
                _host.BeginInvoke(new Action(() => WriteWindowsClipboardText(text)));
            }
        }
        catch { }
    }

    private static string ReadWindowsClipboardText()
    {
        for (int attempt = 0; attempt < 4; attempt++)
        {
            try
            {
                if (!Clipboard.ContainsText()) return "";
                return Clipboard.GetText(TextDataFormat.UnicodeText) ?? "";
            }
            catch
            {
                if (attempt < 3) Thread.Sleep(20);
            }
        }
        return "";
    }

    private static void WriteWindowsClipboardText(string text)
    {
        try
        {
            // Keep Windows line endings standard when pasting into Notepad / Win32 apps.
            string winText = text.Replace("\r\n", "\n").Replace("\n", "\r\n");
            Clipboard.SetDataObject(winText, true, 5, 25);
        }
        catch { }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try { _cts.Cancel(); } catch { }
        if (_listening && _hwnd != IntPtr.Zero)
        {
            try { RemoveClipboardFormatListener(_hwnd); } catch { }
            _listening = false;
        }
        _postClient.Dispose();
        _sseClient.Dispose();
        _cts.Dispose();
    }
}
