using System.ComponentModel;
using System.Diagnostics;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using DeepSprout.Domain.V5;

namespace DeepSprout.Web.Services;

public sealed class InstitutionEvidence(IConfiguration configuration, IWebHostEnvironment environment)
{
    public const int MaxBytes = 5 * 1024 * 1024;
    internal const string Purpose = "VerificationEvidence";
    private const string Pdf = "application/pdf";
    private const string Docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    private const int MaxExpandedBytes = 25 * 1024 * 1024;
    private string DirectoryPath
    {
        get
        {
            var path = Path.GetFullPath(configuration["InstitutionEvidence:Directory"] ??
                Path.Combine(environment.ContentRootPath, "obj", "institution-evidence"));
            var relative = Path.GetRelativePath(environment.WebRootPath, path);
            if (relative == "." || (relative != ".." && !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal) &&
                !Path.IsPathRooted(relative)))
                throw new InvalidOperationException("Choose Institution evidence storage outside the public web directory.");
            return path;
        }
    }

    internal async Task<StagedFile> Stage(IFormFile input, long owner, DateTime now, CancellationToken ct)
    {
        if (input.Length is <= 0 or > MaxBytes) throw new InvalidDataException("Choose one document of up to 5 MB.");
        var mime = Path.GetExtension(input.FileName).ToLowerInvariant() switch
        {
            ".pdf" => Pdf,
            ".docx" => Docx,
            _ => throw new InvalidDataException("Choose a PDF or a macro-free Word (.docx) document.")
        };
        using var content = new MemoryStream((int)input.Length);
        await input.CopyToAsync(content, ct);
        if (content.Length != input.Length) throw new InvalidDataException("The document upload was incomplete.");
        if (mime == Pdf) ValidatePdf(content.GetBuffer().AsSpan(0, (int)content.Length));
        else
        {
            content.Position = 0;
            ValidateDocx(content);
        }

        var directory = DirectoryPath;
        Directory.CreateDirectory(directory);
        var file = new SecureFile
        {
            OwnerPersonId = owner, ObjectKey = Guid.NewGuid().ToString("N"), Bytes = content.Length,
            Purpose = Purpose, MimeType = mime, CreatedAtUtc = now, Status = "Quarantined"
        };
        var staged = new StagedFile(file, Path.Combine(directory, file.ObjectKey));
        try
        {
            await using (var output = new FileStream(staged.Path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                content.Position = 0;
                await content.CopyToAsync(output, ct);
            }
            var result = await Scan(staged.Path, ct);
            if (result == 1) throw new InvalidDataException("The document failed security screening. Choose a different file.");
            if (result == 0) file.Status = "Available";
            return staged;
        }
        catch
        {
            staged.Dispose();
            throw;
        }
    }

    internal Stream? Open(SecureFile? file, long owner)
    {
        if (file is not { Purpose: Purpose, Status: "Available", DeletedAtUtc: null } || file.OwnerPersonId != owner ||
            file.Bytes is <= 0 or > MaxBytes || file.MimeType is not (Pdf or Docx) ||
            !Guid.TryParseExact(file.ObjectKey, "N", out _)) return null;
        try
        {
            var stream = File.OpenRead(Path.Combine(DirectoryPath, file.ObjectKey));
            if (stream.Length == file.Bytes) return stream;
            stream.Dispose();
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        return null;
    }

    internal void RemoveReplacedFile(SecureFile file)
    {
        if (file.Status == "Deleted" && Guid.TryParseExact(file.ObjectKey, "N", out _))
            DeleteFile(Path.Combine(DirectoryPath, file.ObjectKey));
    }

    internal static string DownloadName(SecureFile file) => file.MimeType == Pdf ? "institution-evidence.pdf" : "institution-evidence.docx";

    private async Task<int?> Scan(string path, CancellationToken ct)
    {
        var scanner = configuration["InstitutionEvidence:ClamScanPath"];
        if (string.IsNullOrWhiteSpace(scanner) || !Path.IsPathFullyQualified(scanner) || !File.Exists(scanner))
            return null;
        using var process = new Process
        {
            StartInfo = new ProcessStartInfo(scanner)
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true
            }
        };
        process.StartInfo.ArgumentList.Add("--no-summary");
        process.StartInfo.ArgumentList.Add("--alert-encrypted=yes");
        process.StartInfo.ArgumentList.Add("--alert-exceeds-max=yes");
        process.StartInfo.ArgumentList.Add("--alert-macros=yes");
        process.StartInfo.ArgumentList.Add(path);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(25));
        try
        {
            if (!process.Start()) return null;
            var stdout = process.StandardOutput.ReadToEndAsync(timeout.Token);
            var stderr = process.StandardError.BaseStream.CopyToAsync(Stream.Null, timeout.Token);
            await Task.WhenAll(process.WaitForExitAsync(timeout.Token), stdout, stderr);
            if (process.ExitCode == 1) return 1;
            return process.ExitCode == 0 && stdout.Result.Split('\n').Any(line =>
                line.TrimEnd('\r') == path + ": OK") ? 0 : null;
        }
        catch (OperationCanceledException)
        {
            if (!process.HasExited) process.Kill(entireProcessTree: true);
            ct.ThrowIfCancellationRequested();
            return null;
        }
        catch (Win32Exception) { return null; }
    }

    private static void ValidatePdf(ReadOnlySpan<byte> bytes)
    {
        var text = Encoding.Latin1.GetString(bytes);
        var end = text.LastIndexOf("%%EOF", StringComparison.Ordinal);
        var start = text.LastIndexOf("startxref", StringComparison.Ordinal);
        if (text.Length < 40 || !Regex.IsMatch(text[..8], @"\A%PDF-[12]\.[0-9]\z") ||
            start < 8 || end <= start + 9 || text[(end + 5)..].Trim().Length != 0 ||
            !int.TryParse(text.AsSpan(start + 9, end - start - 9).Trim(), out var offset) || offset < 8 || offset >= start)
            throw new InvalidDataException("The PDF is incomplete or malformed.");
        var index = text.AsSpan(offset, Math.Min(start - offset, 2048));
        if (!index.StartsWith("xref") && (!index.Contains("/XRef", StringComparison.Ordinal) || !index.Contains(" obj", StringComparison.Ordinal)))
            throw new InvalidDataException("The PDF has an invalid document index.");
        if (index.StartsWith("xref"))
        {
            var trailer = text.LastIndexOf("trailer", start, StringComparison.Ordinal);
            if (trailer <= offset || !Regex.IsMatch(text.AsSpan(trailer, start - trailer), @"/Root\s+\d+\s+\d+\s+R\b",
                RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)))
                throw new InvalidDataException("The PDF has an invalid document trailer.");
        }
        // Screening is still required even after these structural checks.
        if (Regex.IsMatch(text, @"/(?:Encrypt|JavaScript|JS|Launch|EmbeddedFile|RichMedia|XFA|OpenAction|AA)\b",
            RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)))
            throw new InvalidDataException("Save a PDF without encryption, scripts, or embedded files.");
    }

    private static void ValidateDocx(Stream content)
    {
        try
        {
            if (content.ReadByte() != 0x50 || content.ReadByte() != 0x4B ||
                content.ReadByte() != 0x03 || content.ReadByte() != 0x04) throw InvalidWord();
            content.Position = 0;
            using var zip = new ZipArchive(content, ZipArchiveMode.Read, leaveOpen: true);
            if (zip.Entries.Count is 0 or > 250 || zip.Entries.Sum(entry => entry.Length) > MaxExpandedBytes) throw InvalidWord();
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var buffer = new byte[8192];
            foreach (var entry in zip.Entries)
            {
                var name = entry.FullName;
                if (!names.Add(name) || name.StartsWith('/') || name.Contains('\\') || name.Contains(':') ||
                    name.Split('/').Contains("..") || name.Contains("vbaproject", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("vbadata", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("/embeddings/", StringComparison.OrdinalIgnoreCase) ||
                    name.Contains("/activex/", StringComparison.OrdinalIgnoreCase) ||
                    (!name.EndsWith('/') && !AllowedPart(name))) throw InvalidWord();
                using var part = entry.Open();
                long bytes = 0;
                int count;
                while ((count = part.Read(buffer)) > 0)
                {
                    bytes += count;
                    if (bytes > entry.Length) throw InvalidWord();
                }
                if (bytes != entry.Length) throw InvalidWord();
                if (name.EndsWith(".rels", StringComparison.OrdinalIgnoreCase) &&
                    LoadXml(entry).Descendants().Any(link =>
                        (string?)link.Attribute("TargetMode") == "External" &&
                        ((string?)link.Attribute("Type"))?.EndsWith("/hyperlink", StringComparison.Ordinal) != true))
                    throw InvalidWord();
            }
            var types = LoadXml(zip.GetEntry("[Content_Types].xml"));
            XNamespace contentTypes = "http://schemas.openxmlformats.org/package/2006/content-types";
            if (types.Root?.Name != contentTypes + "Types" || types.Descendants().Any(element =>
                ((string?)element.Attribute("ContentType"))?.Contains("macroEnabled", StringComparison.OrdinalIgnoreCase) == true) ||
                !types.Descendants(contentTypes + "Override").Any(part => (string?)part.Attribute("PartName") == "/word/document.xml" &&
                    (string?)part.Attribute("ContentType") == "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"))
                throw InvalidWord();
            XNamespace relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
            var links = LoadXml(zip.GetEntry("_rels/.rels"));
            if (links.Root?.Name != relationships + "Relationships" ||
                !links.Root.Elements(relationships + "Relationship").Any(link =>
                    ((string?)link.Attribute("Type"))?.EndsWith("/officeDocument", StringComparison.Ordinal) == true &&
                    (string?)link.Attribute("Target") is "word/document.xml" or "/word/document.xml" &&
                    link.Attribute("TargetMode") is null)) throw InvalidWord();
            var word = LoadXml(zip.GetEntry("word/document.xml"));
            XNamespace document = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
            XNamespace strict = "http://purl.oclc.org/ooxml/wordprocessingml/main";
            if (!(word.Root?.Name == document + "document" && word.Root.Element(document + "body") != null) &&
                !(word.Root?.Name == strict + "document" && word.Root.Element(strict + "body") != null)) throw InvalidWord();
        }
        catch (XmlException) { throw InvalidWord(); }
        catch (IOException) { throw InvalidWord(); }
    }

    private static bool AllowedPart(string name) =>
        Path.GetExtension(name).ToLowerInvariant() is ".xml" or ".rels" or ".png" or ".jpeg" or ".jpg" or ".gif" or ".bmp" or ".tif" or ".tiff";

    private static XDocument LoadXml(ZipArchiveEntry? entry)
    {
        if (entry is null || entry.Length > MaxExpandedBytes) throw InvalidWord();
        using var stream = entry.Open();
        using var xml = XmlReader.Create(stream, new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = MaxExpandedBytes
        });
        return XDocument.Load(xml);
    }

    private static InvalidDataException InvalidWord() => new("Choose a readable Word (.docx) document without macros or embedded objects.");

    internal sealed class StagedFile(SecureFile file, string path) : IDisposable
    {
        internal SecureFile File { get; } = file;
        internal string Path { get; } = path;
        internal bool Committed { get; set; }
        public void Dispose()
        {
            if (!Committed) DeleteFile(Path);
        }
    }

    private static void DeleteFile(string path)
    {
        try { File.Delete(path); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
