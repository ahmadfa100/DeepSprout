using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace DeepSprout.Web.Services;

/// <summary>
/// The optional cover image an Institution Representative adds while registering.
/// The file is kept outside the public web folder; its reference lives in Organization.ProfileJson
/// ("cover"), the documented place for the public profile and its image references.
/// A cover never changes verification: it is only shown once someone may already see the Institution.
/// </summary>
public sealed partial class InstitutionCovers(IConfiguration configuration, IWebHostEnvironment environment)
{
    public const int MaxBytes = 5 * 1024 * 1024;
    private const string ProfileKey = "cover";

    public sealed record Cover(string Key, string MimeType, long Bytes, DateTime UploadedAtUtc);
    public sealed class RejectedImage(string message) : Exception(message);

    private string DirectoryPath
    {
        get
        {
            var path = Path.GetFullPath(configuration["InstitutionCovers:Directory"] ??
                Path.Combine(environment.ContentRootPath, "obj", "institution-covers"));
            var relative = Path.GetRelativePath(environment.WebRootPath, path);
            if (relative == "." || (relative != ".." && !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal) &&
                !Path.IsPathRooted(relative)))
                throw new InvalidOperationException("Choose Institution cover storage outside the public web directory.");
            return path;
        }
    }

    /// <summary>Checks size and the file's real content (not its name): JPG, PNG or WebP only.</summary>
    public async Task<(byte[] Bytes, string MimeType)> Validate(IFormFile? input, CancellationToken ct)
    {
        if (input is null || input.Length <= 0) throw new RejectedImage("Choose a JPG, PNG or WebP image.");
        if (input.Length > MaxBytes) throw new RejectedImage("The cover image exceeds the 5 MB limit.");
        using var memory = new MemoryStream();
        await input.CopyToAsync(memory, ct);
        var bytes = memory.ToArray();
        var mime = Detect(bytes) ?? throw new RejectedImage("Choose a JPG, PNG or WebP image.");
        return (bytes, mime);
    }

    private static string? Detect(byte[] b)
    {
        if (b.Length >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) return "image/jpeg";
        if (b.Length >= 8 && b.AsSpan(0, 8).SequenceEqual(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A })) return "image/png";
        if (b.Length >= 12 && b.AsSpan(0, 4).SequenceEqual("RIFF"u8) && b.AsSpan(8, 4).SequenceEqual("WEBP"u8)) return "image/webp";
        return null;
    }

    public async Task<Cover> Save(Guid organization, byte[] bytes, string mime, DateTime now, CancellationToken ct)
    {
        var extension = mime switch { "image/png" => "png", "image/webp" => "webp", _ => "jpg" };
        var key = $"{organization:N}-{Guid.NewGuid():N}.{extension}";
        Directory.CreateDirectory(DirectoryPath);
        await File.WriteAllBytesAsync(Path.Combine(DirectoryPath, key), bytes, ct);
        return new Cover(key, mime, bytes.Length, now);
    }

    public Stream? Open(Cover? cover)
    {
        if (cover is null || !KeyPattern().IsMatch(cover.Key)) return null;
        var path = Path.Combine(DirectoryPath, cover.Key);
        return File.Exists(path) ? new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read) : null;
    }

    public void Delete(Cover? cover)
    {
        if (cover is null || !KeyPattern().IsMatch(cover.Key)) return;
        try { File.Delete(Path.Combine(DirectoryPath, cover.Key)); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    public static Cover? Read(string? profileJson)
    {
        if (string.IsNullOrEmpty(profileJson)) return null;
        try
        {
            var node = JsonNode.Parse(profileJson)?[ProfileKey];
            return node is null ? null : node.Deserialize<Cover>(Json);
        }
        catch (JsonException) { return null; }
    }

    /// <summary>Returns the profile JSON with the cover reference set (or removed when null).</summary>
    public static string Write(string? profileJson, Cover? cover)
    {
        JsonObject profile;
        try { profile = JsonNode.Parse(string.IsNullOrEmpty(profileJson) ? "{}" : profileJson) as JsonObject ?? []; }
        catch (JsonException) { profile = []; }
        if (cover is null) profile.Remove(ProfileKey);
        else profile[ProfileKey] = JsonSerializer.SerializeToNode(cover, Json);
        return profile.ToJsonString();
    }

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    [GeneratedRegex("^[0-9a-f]{32}-[0-9a-f]{32}\\.(jpg|png|webp)$")]
    private static partial Regex KeyPattern();
}
