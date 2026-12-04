using System.IO.Compression;
using System.Text.Json;

namespace DeepSprout.Web.Services;

// The Digital Shield Chrome extension that ships with this build. DeepSprout.Web.csproj copies only
// the extension's runtime files (manifest, scripts, pages, styles and icons) into the DigitalShield
// output folder. This class zips that folder once, so the download always matches this build.
public sealed class ShieldExtensionPackage
{
    public const string DownloadPath = "/downloads/deepsprout-shield.zip";
    public const string FileName = "deepsprout-shield.zip";

    public ShieldExtensionPackage()
    {
        var folder = Path.Combine(AppContext.BaseDirectory, "DigitalShield");
        var manifest = Path.Combine(folder, "manifest.json");
        if (!File.Exists(manifest)) return;

        using (var json = JsonDocument.Parse(File.ReadAllText(manifest)))
            Version = json.RootElement.GetProperty("version").GetString() ?? "";

        // manifest.json sits at the root of the ZIP, so the extracted folder is the one to select in Chrome.
        using var buffer = new MemoryStream();
        using (var zip = new ZipArchive(buffer, ZipArchiveMode.Create, leaveOpen: true))
        {
            var files = Directory.GetFiles(folder, "*", SearchOption.AllDirectories).Order(StringComparer.Ordinal);
            foreach (var file in files)
                zip.CreateEntryFromFile(file, Path.GetRelativePath(folder, file).Replace('\\', '/'), CompressionLevel.Optimal);
        }
        Zip = buffer.ToArray();
    }

    public string Version { get; } = "";
    public byte[] Zip { get; } = [];
    public bool Available => Zip.Length > 0;
}
