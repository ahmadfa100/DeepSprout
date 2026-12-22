using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using DeepSprout.Domain.V5;

namespace DeepSprout.Web.Services;

public sealed class AssignmentFiles(IConfiguration settings, IWebHostEnvironment environment)
{
    // Three 25 MB videos plus the form fields.
    public const long RequestLimit = 80 * 1024 * 1024;
    internal int CountLimit => Math.Clamp(settings.GetValue("AssignmentFiles:MaxCount", 3), 1, 5);
    internal int ByteLimit => Math.Clamp(settings.GetValue("AssignmentFiles:MaxBytes", 5 * 1024 * 1024), 1024, 5 * 1024 * 1024);
    // Videos, archives and slide decks are larger than written documents.
    internal int MediaByteLimit => Math.Clamp(settings.GetValue("AssignmentFiles:MaxMediaBytes", 25 * 1024 * 1024), ByteLimit, 25 * 1024 * 1024);
    internal const string Purpose = "SubmissionAttachment";
    internal const string ResourcePurpose = "AssignmentResource";
    internal const string ExcusePurpose = "ExcuseAttachment";
    internal const int ResourceLimit = 5;
    private const string Pdf = "application/pdf";
    private const string Docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    private const string Pptx = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    private const string Zip = "application/zip";
    private const long MaxExpandedBytes = 200L * 1024 * 1024;

    // Source code is stored and served as plain text, so a browser never runs it.
    private static readonly string[] CodeExtensions = [".py", ".js", ".ts", ".cs", ".java", ".sql", ".html", ".css",
        ".json", ".md", ".ipynb", ".c", ".cpp", ".h", ".php", ".rb", ".go", ".kt", ".swift", ".yml", ".yaml", ".csv"];
    private static readonly string[] BlockedArchiveEntries = [".exe", ".dll", ".bat", ".cmd", ".com", ".msi", ".ps1",
        ".vbs", ".scr", ".jar", ".lnk", ".sh"];

    internal static readonly string Accept = string.Join(',', new[] { ".pdf", ".docx", ".pptx", ".txt", ".png", ".jpg",
        ".jpeg", ".zip", ".mp4", ".webm" }.Concat(CodeExtensions));
    internal const string ImageAccept = ".png,.jpg,.jpeg";

    private string Folder
    {
        get
        {
            var path = Path.GetFullPath(settings["AssignmentFiles:Directory"] ??
                Path.Combine(environment.ContentRootPath, "obj", "assignment-files"));
            var relative = Path.GetRelativePath(environment.WebRootPath, path);
            if (relative != ".." && !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal) &&
                !Path.IsPathRooted(relative))
                throw new InvalidOperationException("Assignment files require private storage.");
            return path;
        }
    }

    internal sealed record Upload(string Name, string Mime, byte[] Bytes, string Hash);

    internal object Limits => new { maxCount = CountLimit, maxBytes = ByteLimit, maxMediaBytes = MediaByteLimit,
        accept = Accept, imageAccept = ImageAccept };

    internal async Task<Upload> Validate(IFormFile input, bool imageOnly, CancellationToken ct)
    {
        var name = Path.GetFileName(input.FileName.Replace('\\', '/'));
        if (string.IsNullOrWhiteSpace(name) || name.Length > 180 || name.Any(char.IsControl))
            throw new InvalidDataException("Choose a file with a valid name.");
        var extension = Path.GetExtension(name).ToLowerInvariant();
        var (mime, aliases) = extension switch
        {
            ".png" => ("image/png", new[] { "image/png" }),
            ".jpg" or ".jpeg" => ("image/jpeg", ["image/jpeg", "image/pjpeg"]),
            ".pdf" when !imageOnly => (Pdf, [Pdf]),
            ".docx" when !imageOnly => (Docx, [Docx]),
            ".pptx" when !imageOnly => (Pptx, [Pptx]),
            ".zip" when !imageOnly => (Zip, [Zip, "application/x-zip-compressed", "multipart/x-zip"]),
            ".mp4" when !imageOnly => ("video/mp4", ["video/mp4"]),
            ".webm" when !imageOnly => ("video/webm", ["video/webm"]),
            ".txt" when !imageOnly => ("text/plain", ["text/plain"]),
            _ when !imageOnly && CodeExtensions.Contains(extension) => ("text/plain", []),
            _ => throw new InvalidDataException(imageOnly ? "Choose PNG or JPEG images." :
                "Choose a PDF, Word, PowerPoint, text, source code, image, ZIP or MP4/WebM video file.")
        };
        var limit = mime is "video/mp4" or "video/webm" or Zip or Pptx ? MediaByteLimit : ByteLimit;
        if (input.Length <= 0 || input.Length > limit)
            throw new InvalidDataException($"{name} must contain data and be at most {limit / 1048576} MB.");
        // Browsers report source code under many different types; its contents are checked as UTF-8 text below.
        if (aliases.Length > 0 && !aliases.Contains(input.ContentType, StringComparer.OrdinalIgnoreCase) &&
            !string.Equals(input.ContentType, "application/octet-stream", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("The upload content type does not match its extension.");
        var bytes = new byte[(int)input.Length];
        using var stream = input.OpenReadStream();
        await stream.ReadExactlyAsync(bytes, ct);
        var valid = mime switch
        {
            "image/png" => IsPng(bytes),
            "image/jpeg" => bytes.Length > 12 && bytes[0] == 255 && bytes[1] == 216 && bytes[2] == 255 &&
                bytes[^2] == 255 && bytes[^1] == 217,
            "text/plain" => IsText(bytes),
            Pdf => await InstitutionPdfInspection.Run(bytes, ct) == InstitutionPdfInspection.Result.Accepted,
            Docx => IsDocx(bytes),
            Pptx => IsPresentation(bytes),
            Zip => IsArchive(bytes),
            // ISO media files declare an "ftyp" box; WebM starts with the EBML header.
            "video/mp4" => bytes.Length > 12 && bytes.AsSpan(4, 4).SequenceEqual("ftyp"u8),
            "video/webm" => bytes.Length > 4 && bytes.AsSpan(0, 4).SequenceEqual(new byte[] { 0x1A, 0x45, 0xDF, 0xA3 }),
            _ => false
        };
        if (!valid) throw new InvalidDataException($"The contents of {name} do not match a supported, safe format.");
        return new(name, mime, bytes, Convert.ToHexString(SHA256.HashData(bytes)));
    }

    private static bool IsPng(byte[] bytes) => bytes.Length >= 45 &&
        bytes.AsSpan(0, 8).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }) &&
        bytes.AsSpan(12, 4).SequenceEqual("IHDR"u8) && bytes.AsSpan(bytes.Length - 8, 4).SequenceEqual("IEND"u8);

    private static bool IsDocx(byte[] bytes)
    {
        try
        {
            using var stream = new MemoryStream(bytes, writable: false);
            InstitutionEvidence.ValidateDocx(stream);
            return true;
        }
        catch (InstitutionEvidence.RejectedDocument) { return false; }
        catch (InvalidDataException) { return false; }
    }

    private static bool IsText(byte[] content)
    {
        try
        {
            return new UTF8Encoding(false, true).GetString(content)
                .All(character => !char.IsControl(character) || character is '\r' or '\n' or '\t');
        }
        catch (DecoderFallbackException) { return false; }
    }

    // Reads every entry so a declared size cannot hide a larger expanded file.
    private static List<string>? ArchiveEntries(byte[] bytes)
    {
        if (bytes.Length < 22 || bytes[0] != 0x50 || bytes[1] != 0x4B) return null;
        try
        {
            using var zip = new ZipArchive(new MemoryStream(bytes, writable: false), ZipArchiveMode.Read);
            if (zip.Entries.Count is 0 or > 2000) return null;
            var names = new List<string>();
            var buffer = new byte[8192];
            long total = 0;
            foreach (var entry in zip.Entries)
            {
                var name = entry.FullName;
                if (name.StartsWith('/') || name.Contains('\\') || name.Contains(':') || name.Split('/').Contains(".."))
                    return null;
                using var part = entry.Open();
                int count;
                while ((count = part.Read(buffer)) > 0)
                {
                    total += count;
                    if (total > MaxExpandedBytes) return null;
                }
                names.Add(name);
            }
            return names;
        }
        catch (InvalidDataException) { return null; }
        catch (NotSupportedException) { return null; }
    }

    private static bool IsArchive(byte[] bytes) => ArchiveEntries(bytes) is { } names &&
        !names.Any(name => BlockedArchiveEntries.Any(blocked => name.EndsWith(blocked, StringComparison.OrdinalIgnoreCase)));

    private static bool IsPresentation(byte[] bytes)
    {
        var names = ArchiveEntries(bytes);
        if (names is null || !names.Contains("[Content_Types].xml") || !names.Contains("ppt/presentation.xml") ||
            names.Any(name => name.Contains("vbaproject", StringComparison.OrdinalIgnoreCase) ||
                name.Contains("/activex/", StringComparison.OrdinalIgnoreCase) ||
                name.Contains("/embeddings/", StringComparison.OrdinalIgnoreCase))) return false;
        using var zip = new ZipArchive(new MemoryStream(bytes, writable: false), ZipArchiveMode.Read);
        using var reader = new StreamReader(zip.GetEntry("[Content_Types].xml")!.Open());
        var types = reader.ReadToEnd();
        return types.Contains("presentationml.presentation.main+xml", StringComparison.Ordinal) &&
            !types.Contains("macroEnabled", StringComparison.OrdinalIgnoreCase);
    }

    internal async Task<InstitutionEvidence.StagedFile> Store(Upload upload, long owner, DateTime now, CancellationToken ct,
        string purpose = Purpose)
    {
        var id = Guid.NewGuid();
        var folder = Folder;
        Directory.CreateDirectory(folder);
        var file = new SecureFile { PublicId = id, OwnerPersonId = owner, ObjectKey = id.ToString("N"),
            MimeType = upload.Mime, Bytes = upload.Bytes.Length, Purpose = purpose, Status = "Available", CreatedAtUtc = now };
        var staged = new InstitutionEvidence.StagedFile(file, Path.Combine(folder, file.ObjectKey));
        try
        {
            await using var output = new FileStream(staged.Path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            await output.WriteAsync(upload.Bytes, ct);
            return staged;
        }
        catch
        {
            staged.Dispose();
            throw;
        }
    }

    internal Stream? Open(SecureFile file)
    {
        if (file is not { Purpose: Purpose or ResourcePurpose or ExcusePurpose, Status: "Available", DeletedAtUtc: null } ||
            file.ObjectKey != file.PublicId.ToString("N")) return null;
        try
        {
            var stream = File.OpenRead(Path.Combine(Folder, file.ObjectKey));
            if (stream.Length == file.Bytes) return stream;
            stream.Dispose();
        }
        catch (IOException) { }
        return null;
    }

    // Images, text and video can be shown inline; everything else downloads.
    internal static bool Previewable(string mime) => mime is "image/jpeg" or "image/png" or "text/plain" or "video/mp4" or "video/webm";
}
