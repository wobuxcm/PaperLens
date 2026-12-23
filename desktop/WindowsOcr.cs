// Invoked only on request, using Windows' installed language packs. No files
// or recognition results are sent off the machine by this helper.
using System;
using System.IO;
using System.Text;
using System.Threading;
using Windows.Foundation;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage;
using Windows.Storage.Streams;

internal static class WindowsOcr {
    private static T WaitFor<T>(IAsyncOperation<T> operation) {
        var info = (IAsyncInfo)operation;
        while (info.Status == AsyncStatus.Started) Thread.Sleep(10);
        try { return operation.GetResults(); }
        finally { info.Close(); }
    }

    private static int Recognize(string filename, string tag) {
        var ocr = OcrEngine.TryCreateFromLanguage(new Language(tag));
        if (ocr == null) {
            Console.Error.WriteLine("Windows 未安装 " + tag + " 的 OCR 语言包。");
            return 2;
        }
        StorageFile file = WaitFor<StorageFile>(StorageFile.GetFileFromPathAsync(Path.GetFullPath(filename)));
        using (IRandomAccessStream stream = WaitFor<IRandomAccessStream>(file.OpenAsync(FileAccessMode.Read))) {
            var decoder = WaitFor<BitmapDecoder>(BitmapDecoder.CreateAsync(stream));
            using (var bitmap = WaitFor<SoftwareBitmap>(decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Ignore))) {
                var result = WaitFor<OcrResult>(ocr.RecognizeAsync(bitmap));
                foreach (var line in result.Lines) Console.WriteLine(line.Text);
            }
        }
        return 0;
    }

    private static int Main(string[] args) {
        Console.OutputEncoding = new UTF8Encoding(false);
        try {
            if (args.Length == 0) {
                foreach (var lang in OcrEngine.AvailableRecognizerLanguages) Console.WriteLine(lang.LanguageTag);
                return 0;
            }
            return Recognize(args[0], args.Length == 2 ? args[1] : "en-US");
        } catch (Exception ex) {
            Console.Error.WriteLine(ex.GetBaseException().Message);
            return 1;
        }
    }
}
