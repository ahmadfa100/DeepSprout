using System.ComponentModel;
using System.Diagnostics;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Xml;
using System.Xml.Linq;
using DeepSprout.Domain.V5;

namespace DeepSprout.Web.Services;

public sealed class InstitutionEvidence(IConfiguration configuration, IWebHostEnvironment environment,
    ILogger<InstitutionEvidence> logger)
{
    public const int MaxBytes = 5 * 1024 * 1024;
    internal const string Purpose = "VerificationEvidence";
    private const string Pdf = "application/pdf";
    private const string Docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    private const int MaxExpandedBytes = 25 * 1024 * 1024;
    private readonly SemaphoreSlim scannerSlot = new(1);
    internal enum Screening { Unavailable, Clean, Rejected, Missing }
    internal sealed record ValidatedDocument(string Mime, string Status, byte[]? Bytes, long? ExistingFileId, byte[]? Digest);
    internal sealed class RejectedDocument(string message) : Exception(message);
    internal bool ScannerConfigured => !string.IsNullOrWhiteSpace(configuration["InstitutionEvidence:ClamScanPath"]);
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

    internal async Task<ValidatedDocument> Validate(IFormFile input, CancellationToken ct)
    {
        if (input.Length <= 0) throw new RejectedDocument("Choose a document that contains data.");
        if (input.Length > MaxBytes) throw new RejectedDocument("The selected document exceeds the 5 MB limit.");
        var mime = Path.GetExtension(input.FileName).ToLowerInvariant() switch
        {
            ".pdf" => Pdf,
            ".docx" => Docx,
            _ => throw new RejectedDocument("Choose a PDF or a macro-free Word (.docx) document.")
        };
        var bytes = new byte[(int)input.Length];
        using var content = input.OpenReadStream();
        if (await content.ReadAtLeastAsync(bytes, bytes.Length, throwOnEndOfStream: false, cancellationToken: ct) != bytes.Length)
            throw new RejectedDocument("The document upload was incomplete. Choose the file again.");
        await ValidateContents(bytes, mime, ct);
        var result = await Scan(bytes, ct);
        if (result == Screening.Rejected) throw new RejectedDocument("The document failed security screening. Choose a different file.");
        return new(mime, result == Screening.Clean ? "Available" : "Quarantined", bytes, null, null);
    }

    internal async Task<ValidatedDocument?> ValidateExisting(SecureFile? file, long owner, CancellationToken ct)
    {
        using var stream = Open(file, owner);
        if (stream is null || file is null) return null;
        var bytes = new byte[(int)file.Bytes];
        await stream.ReadExactlyAsync(bytes, ct);
        await ValidateContents(bytes, file.MimeType, ct);
        return new(file.MimeType, file.Status, null, file.Id, SHA256.HashData(bytes));
    }

    internal async Task<bool> MatchesExisting(ValidatedDocument document, SecureFile? file, long owner, CancellationToken ct)
    {
        if (file is null || file.Id != document.ExistingFileId || document.Digest is null) return false;
        using var stream = Open(file, owner);
        return stream is not null &&
            CryptographicOperations.FixedTimeEquals(await SHA256.HashDataAsync(stream, ct), document.Digest);
    }

    internal async Task<bool> MatchesStoredUpload(byte[] bytes, SecureFile? file, long owner, CancellationToken ct)
    {
        if (file is not { Status: "Available" or "Quarantined" } || file.Bytes != bytes.Length) return false;
        using var stream = OpenStored(file, owner);
        return stream is not null &&
            CryptographicOperations.FixedTimeEquals(await SHA256.HashDataAsync(stream, ct), SHA256.HashData(bytes));
    }

    private async Task ValidateContents(byte[] bytes, string mime, CancellationToken ct)
    {
        if (mime == Docx)
        {
            using var stream = new MemoryStream(bytes, writable: false);
            ValidateDocx(stream);
            return;
        }
        var result = await InstitutionPdfInspection.Run(bytes, ct);
        if (result == InstitutionPdfInspection.Result.Accepted) return;
        logger.LogInformation("Institution PDF validation result: {Category}", result);
        if (result == InstitutionPdfInspection.Result.Unavailable)
            throw new IOException("PDF inspection unavailable.");
        throw new RejectedDocument(result switch
        {
            InstitutionPdfInspection.Result.Encrypted => "This PDF is password protected. Upload an unlocked copy.",
            InstitutionPdfInspection.Result.ActiveContent => "This PDF contains unsupported interactive content. Export a copy without scripts or automatic actions.",
            InstitutionPdfInspection.Result.Attachment => "This PDF contains unsupported embedded attachments or file references. Remove them and upload it again.",
            InstitutionPdfInspection.Result.UnsafeLink => "This PDF contains an unsupported link. Use only http, https, or mailto links.",
            InstitutionPdfInspection.Result.Limit => "This PDF exceeds the inspection limits. Upload a simpler copy.",
            _ => "The selected file is not a valid PDF document. Export or download a new copy."
        });
    }

    internal async Task<StagedFile> Store(ValidatedDocument document, long owner, DateTime now, CancellationToken ct)
    {
        var bytes = document.Bytes ?? throw new InvalidOperationException("The validated upload has no bytes.");
        var directory = DirectoryPath;
        Directory.CreateDirectory(directory);
        var file = new SecureFile
        {
            OwnerPersonId = owner, ObjectKey = Guid.NewGuid().ToString("N"), Bytes = bytes.Length,
            Purpose = Purpose, MimeType = document.Mime, CreatedAtUtc = now, Status = document.Status
        };
        var staged = new StagedFile(file, Path.Combine(directory, file.ObjectKey));
        try
        {
            await using (var output = new FileStream(staged.Path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                await output.WriteAsync(bytes, ct);
            }
            return staged;
        }
        catch
        {
            staged.Dispose();
            throw;
        }
    }

    internal Stream? Open(SecureFile? file, long owner) =>
        file is { Status: "Available" } ? OpenStored(file, owner) : null;

    internal async Task<Screening> Rescan(SecureFile file, long owner, CancellationToken ct)
    {
        using var stream = file.Status == "Quarantined" ? OpenStored(file, owner) : null;
        if (stream is null) return Screening.Missing;
        var bytes = new byte[(int)file.Bytes];
        try
        {
            await stream.ReadExactlyAsync(bytes, ct);
            await ValidateContents(bytes, file.MimeType, ct);
            return await Scan(bytes, ct);
        }
        catch (RejectedDocument) { return Screening.Rejected; }
        catch (IOException) { return Screening.Unavailable; }
        catch (UnauthorizedAccessException) { return Screening.Unavailable; }
    }

    private FileStream? OpenStored(SecureFile file, long owner)
    {
        if (file is not { Purpose: Purpose, DeletedAtUtc: null } || file.OwnerPersonId != owner ||
            file.Bytes is <= 0 or > MaxBytes || file.MimeType is not (Pdf or Docx) ||
            !Guid.TryParseExact(file.ObjectKey, "N", out _)) return null;
        try
        {
            var stream = new FileStream(Path.Combine(DirectoryPath, file.ObjectKey), FileMode.Open,
                FileAccess.Read, FileShare.Read | FileShare.Delete);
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
    internal static bool CanPreview(SecureFile file) => file.MimeType == Pdf;

    private async Task<Screening> Scan(byte[] bytes, CancellationToken ct)
    {
        var scanner = configuration["InstitutionEvidence:ClamScanPath"];
        if (string.IsNullOrWhiteSpace(scanner) || !Path.IsPathFullyQualified(scanner) || !File.Exists(scanner))
        {
            logger.LogWarning("ClamAV unavailable: {Category}. Configure InstitutionEvidence:ClamScanPath.",
                string.IsNullOrWhiteSpace(scanner) ? "NotConfigured" :
                !Path.IsPathFullyQualified(scanner) ? "RelativeExecutablePath" : "ExecutableMissingOrInaccessible");
            return Screening.Unavailable;
        }
        var database = configuration["InstitutionEvidence:ClamDatabaseDirectory"];
        if (!string.IsNullOrWhiteSpace(database) && (!Path.IsPathFullyQualified(database) || !Directory.Exists(database)))
        {
            logger.LogWarning("ClamAV unavailable: signature database directory is invalid or inaccessible.");
            return Screening.Unavailable;
        }
        await scannerSlot.WaitAsync(ct);
        try { return await ScanFile(scanner, database, bytes, ct); }
        finally { scannerSlot.Release(); }
    }

    private async Task<Screening> ScanFile(string scanner, string? database, byte[] bytes, CancellationToken ct)
    {
        using var process = new Process
        {
            StartInfo = new ProcessStartInfo(scanner)
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
                WorkingDirectory = Path.GetDirectoryName(scanner)!
            }
        };
        process.StartInfo.ArgumentList.Add("--no-summary");
        process.StartInfo.ArgumentList.Add("--alert-encrypted=yes");
        process.StartInfo.ArgumentList.Add("--alert-exceeds-max=yes");
        process.StartInfo.ArgumentList.Add("--alert-macros=yes");
        if (!string.IsNullOrWhiteSpace(database)) process.StartInfo.ArgumentList.Add("--database=" + database);
        var scratch = Path.Combine(DirectoryPath, "scan-" + Guid.NewGuid().ToString("N"));
        var input = Path.Combine(scratch, "evidence");
        process.StartInfo.ArgumentList.Add("--tempdir=" + scratch);
        process.StartInfo.ArgumentList.Add(input);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var seconds = Math.Clamp(configuration.GetValue("InstitutionEvidence:ClamTimeoutSeconds", 45), 15, 120);
        var elapsed = Stopwatch.StartNew();
        var started = false;
        try
        {
            Directory.CreateDirectory(scratch);
            // Scan the exact binary payload from a private file. The scanner never writes to the stored original.
            await File.WriteAllBytesAsync(input, bytes, ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(seconds));
            started = process.Start();
            if (!started) return Screening.Unavailable;
            var stdout = process.StandardOutput.ReadToEndAsync(timeout.Token);
            var stderr = process.StandardError.ReadToEndAsync(timeout.Token);
            await Task.WhenAll(process.WaitForExitAsync(timeout.Token), stdout, stderr);
            if (process.ExitCode == 1)
            {
                logger.LogInformation("ClamAV rejected Institution evidence after {ElapsedMs} ms.", elapsed.ElapsedMilliseconds);
                return Screening.Rejected;
            }
            if (process.ExitCode == 0 && stdout.Result.Split('\n').Any(line =>
                line.TrimEnd('\r') == input + ": OK"))
            {
                logger.LogInformation("ClamAV cleared Institution evidence in {ElapsedMs} ms.", elapsed.ElapsedMilliseconds);
                return Screening.Clean;
            }
            var signatureError = stderr.Result.Contains("database", StringComparison.OrdinalIgnoreCase);
            logger.LogWarning("ClamAV returned no clean verdict. Exit code {ExitCode}, category {Category}, elapsed {ElapsedMs} ms.",
                process.ExitCode, signatureError ? "SignatureDatabase" : "UnexpectedResult", elapsed.ElapsedMilliseconds);
            return Screening.Unavailable;
        }
        catch (OperationCanceledException)
        {
            if (timeout.IsCancellationRequested && elapsed.Elapsed >= TimeSpan.FromSeconds(seconds))
                logger.LogWarning("ClamAV exceeded its {TimeoutSeconds} second timeout.", seconds);
            if (started && !process.HasExited)
            {
                try { process.Kill(entireProcessTree: true); }
                catch (InvalidOperationException) when (process.HasExited) { }
                await process.WaitForExitAsync(CancellationToken.None);
            }
            ct.ThrowIfCancellationRequested();
            return Screening.Unavailable;
        }
        catch (Win32Exception ex)
        {
            logger.LogWarning("ClamAV process failed to start. Operating system error {ErrorCode}.", ex.NativeErrorCode);
            return Screening.Unavailable;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            logger.LogWarning("ClamAV could not access private scan storage: {Category}.", ex.GetType().Name);
            return Screening.Unavailable;
        }
        finally
        {
            try { if (Directory.Exists(scratch)) Directory.Delete(scratch, recursive: true); }
            catch (IOException) { logger.LogWarning("Institution scanner temporary directory cleanup failed."); }
            catch (UnauthorizedAccessException) { logger.LogWarning("Institution scanner temporary directory cleanup failed."); }
        }
    }

    internal static void ValidateDocx(Stream content)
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
        catch (InvalidDataException) { throw InvalidWord(); }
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

    private static RejectedDocument InvalidWord() => new("Choose a readable Word (.docx) document without macros or embedded objects.");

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
