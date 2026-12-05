using System.Security.Cryptography;
using System.Text;
using DeepSprout.Domain.V5;

namespace DeepSprout.Web.Services;

public sealed class AssignmentFiles(IConfiguration settings, IWebHostEnvironment environment)
{
    public const long RequestLimit = 26 * 1024 * 1024;
    internal int CountLimit => Math.Clamp(settings.GetValue("AssignmentFiles:MaxCount", 3), 1, 5);
    internal int ByteLimit => Math.Clamp(settings.GetValue("AssignmentFiles:MaxBytes", 5 * 1024 * 1024), 1024, 5 * 1024 * 1024);
    internal const string Purpose = "SubmissionAttachment";
    private const string Pdf = "application/pdf";
    private const string Docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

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

    internal async Task<Upload> Validate(IFormFile input, bool imageOnly, CancellationToken ct)
    {
        if (input.Length <= 0 || input.Length > ByteLimit)
            throw new InvalidDataException($"Each upload must contain data and be at most {ByteLimit / 1024} KB.");
        var name = Path.GetFileName(input.FileName.Replace('\\', '/'));
        if (string.IsNullOrWhiteSpace(name) || name.Length > 180 || name.Any(char.IsControl))
            throw new InvalidDataException("Choose a file with a valid name.");
        var mime = Path.GetExtension(name).ToLowerInvariant() switch
        {
            ".png" => "image/png",
            ".jpg" or ".jpeg" => "image/jpeg",
            ".pdf" when !imageOnly => Pdf,
            ".docx" when !imageOnly => Docx,
            ".txt" when !imageOnly => "text/plain",
            _ => throw new InvalidDataException(imageOnly ? "Choose PNG or JPEG images." : "Choose PDF, DOCX, TXT, PNG or JPEG files.")
        };
        if (!string.Equals(input.ContentType, mime, StringComparison.OrdinalIgnoreCase) &&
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
            _ => false
        };
        if (!valid) throw new InvalidDataException("The file contents do not match a supported, safe format.");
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

    internal async Task<InstitutionEvidence.StagedFile> Store(Upload upload, long owner, DateTime now, CancellationToken ct)
    {
        var id = Guid.NewGuid();
        var folder = Folder;
        Directory.CreateDirectory(folder);
        var file = new SecureFile { PublicId = id, OwnerPersonId = owner, ObjectKey = id.ToString("N"),
            MimeType = upload.Mime, Bytes = upload.Bytes.Length, Purpose = Purpose, Status = "Available", CreatedAtUtc = now };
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
        if (file is not { Purpose: Purpose, Status: "Available", DeletedAtUtc: null } ||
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
}
