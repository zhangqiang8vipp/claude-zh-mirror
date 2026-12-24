using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using Windows.Graphics.Imaging;
using Windows.Globalization;
using Windows.Media.Ocr;
using Windows.Storage;

Console.OutputEncoding = Encoding.UTF8;
string? imagePath = null;
bool jsonMode = false;
string? langArg = null;
for (int i = 0; i < args.Length; i++)
{
    if (args[i].Equals("--json", StringComparison.OrdinalIgnoreCase)) { jsonMode = true; continue; }
    if (args[i].Equals("--lang", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) { langArg = args[++i]; continue; }
    if (!args[i].StartsWith("--") && imagePath == null) imagePath = args[i];
}
if (string.IsNullOrEmpty(imagePath) || !File.Exists(imagePath))
{
    Console.Error.WriteLine("ERR:FILE_NOT_FOUND");
    return 1;
}

string fullPath = Path.GetFullPath(imagePath);
var file = await StorageFile.GetFileFromPathAsync(fullPath);
using var stream = await file.OpenAsync(FileAccessMode.Read);
var decoder = await BitmapDecoder.CreateAsync(stream);
using var bitmap = await decoder.GetSoftwareBitmapAsync();

OcrEngine? engine = null;
if (!string.IsNullOrWhiteSpace(langArg))
{
    try { engine = OcrEngine.TryCreateFromLanguage(new Language(langArg)); } catch { }
}
engine ??= OcrEngine.TryCreateFromUserProfileLanguages();
if (engine == null)
{
    Console.Error.WriteLine("ERR:NO_OCR_ENGINE");
    return 2;
}

var result = await engine.RecognizeAsync(bitmap);

if (!jsonMode)
{
    var sb = new StringBuilder();
    foreach (var line in result.Lines)
    {
        string t = (line.Text ?? "").Trim();
        if (!string.IsNullOrEmpty(t)) sb.AppendLine(t);
    }
    Console.Write(sb.ToString().Trim());
    return 0;
}

var items = new List<object>();
foreach (var line in result.Lines)
{
    string t = (line.Text ?? "").Trim();
    if (string.IsNullOrEmpty(t)) continue;
    double x0 = double.MaxValue, y0 = double.MaxValue, x1 = double.MinValue, y1 = double.MinValue;
    foreach (var w in line.Words)
    {
        var r = w.BoundingRect;
        if (r.Width <= 0 || r.Height <= 0) continue;
        x0 = Math.Min(x0, r.X);
        y0 = Math.Min(y0, r.Y);
        x1 = Math.Max(x1, r.X + r.Width);
        y1 = Math.Max(y1, r.Y + r.Height);
    }
    if (x1 <= x0 || y1 <= y0) continue;
    items.Add(new { text = t, x0, y0, x1, y1 });
}

// 以 UTF-8 字节直接写出 JSON，避免 Windows 控制台代码页破坏中文
string json = JsonSerializer.Serialize(new
{
    width = bitmap.PixelWidth,
    height = bitmap.PixelHeight,
    engine = engine.RecognizerLanguage.LanguageTag,
    items,
});
using var stdout = Console.OpenStandardOutput();
var bytes = Encoding.UTF8.GetBytes(json);
await stdout.WriteAsync(bytes, 0, bytes.Length);
return 0;