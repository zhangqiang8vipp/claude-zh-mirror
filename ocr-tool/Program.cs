using System;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage;

Console.OutputEncoding = Encoding.UTF8;
if (args.Length < 1 || !File.Exists(args[0]))
{
    Console.Error.WriteLine("ERR:FILE_NOT_FOUND");
    return 1;
}

string fullPath = Path.GetFullPath(args[0]);
var file = await StorageFile.GetFileFromPathAsync(fullPath);
using var stream = await file.OpenAsync(FileAccessMode.Read);
var decoder = await BitmapDecoder.CreateAsync(stream);
using var bitmap = await decoder.GetSoftwareBitmapAsync();

var engine = OcrEngine.TryCreateFromUserProfileLanguages();
if (engine == null)
{
    Console.Error.WriteLine("ERR:NO_OCR_ENGINE");
    return 2;
}

var result = await engine.RecognizeAsync(bitmap);
var sb = new StringBuilder();
foreach (var line in result.Lines)
{
    string t = (line.Text ?? "").Trim();
    if (!string.IsNullOrEmpty(t)) sb.AppendLine(t);
}
Console.Write(sb.ToString().Trim());
return 0;
