using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/admin")]
public sealed class AdminContentController(DeepSproutV5DbContext db, PracticeCatalog practices) : ControllerBase
{
    private const int PageSize = 30;
    private const string ContentReleaseKind = "governance.ContentRelease";

    [HttpGet("content")]
    public async Task<IActionResult> ContentReleases([FromQuery] string? q, [FromQuery] string? status,
        [FromQuery] int page = 1, CancellationToken ct = default)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        q = q?.Trim();
        if (!ValidFilter(q, page) || status is not (null or "Draft" or "Published" or "Superseded"))
            return BadRequest("Use a valid content filter and page.");

        var rows = await db.Set<ContentRelease>().AsNoTracking()
            .Where(row => (status == null || row.Status == status) && (string.IsNullOrEmpty(q) || row.TargetCode.Contains(q)))
            .OrderBy(row => row.TargetCode).ThenByDescending(row => row.VersionNo)
            .Skip((page - 1) * PageSize).Take(PageSize + 1)
            .Select(row => new { row.Id, row.TargetCode, row.VersionNo, row.Status, row.PublishedAtUtc }).ToListAsync(ct);
        return Ok(new { items = rows.Take(PageSize), hasMore = rows.Count > PageSize });
    }

    [HttpGet("content/{id:long}")]
    public async Task<IActionResult> Release(long id, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var release = await (from row in db.Set<ContentRelease>().AsNoTracking()
                             join person in db.Set<Person>().AsNoTracking() on row.PublishedByPersonId equals (long?)person.Id into people
                             from publisher in people.DefaultIfEmpty()
                             where row.Id == id
                             select new { row.Id, row.TargetCode, row.VersionNo, row.Status, row.CreatedAtUtc,
                                 row.PublishedAtUtc, publisher = publisher == null ? null : publisher.DisplayName })
            .SingleOrDefaultAsync(ct);
        if (release is null) return NotFound();

        var events = db.Set<AuditEvent>().AsNoTracking().Where(row => row.ResourceId == id &&
            (row.ResourceKind == ContentReleaseKind || row.ResourceKind == "ContentRelease"));
        var history = await AdminAudit.Read(db, events).Take(50).ToListAsync(ct);
        var versions = await db.Set<ContentRelease>().AsNoTracking().Where(row => row.TargetCode == release.TargetCode)
            .OrderByDescending(row => row.VersionNo).Take(PageSize)
            .Select(row => new { row.Id, row.VersionNo, row.Status, row.PublishedAtUtc }).ToListAsync(ct);
        return Ok(new { release, versions, history });
    }

    [HttpGet("practice-catalog")]
    public async Task<IActionResult> Catalog([FromQuery] string? q, [FromQuery] string? status,
        [FromQuery] int page = 1, CancellationToken ct = default)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        q = q?.Trim() ?? "";
        if (!ValidFilter(q, page) || status is not (null or "Draft" or "Published" or "Deprecated" or "Retired"))
            return BadRequest("Use a valid practice filter and page.");

        var shipped = (await practices.Published(ct, includeUnavailable: true))
            .ToDictionary(row => row.Code, StringComparer.OrdinalIgnoreCase);
        var recorded = await db.Set<PracticeDefinition>().AsNoTracking()
            .Select(row => new { row.Code, row.Title, row.PracticeType, row.Status }).ToListAsync(ct);
        var items = new List<CatalogItem>();
        foreach (var row in recorded)
        {
            shipped.Remove(row.Code, out var exercise);
            items.Add(new CatalogItem(row.Code, exercise?.Title ?? row.Title, exercise?.Type ?? row.PracticeType, row.Status,
                InShippedCatalog: exercise != null, InSql: true));
        }
        items.AddRange(shipped.Values.Select(row => new CatalogItem(row.Code, row.Title, row.Type, "Published",
            InShippedCatalog: true, InSql: false)));
        var rows = items.Where(row => (status == null || row.Status == status) &&
                (row.Title.Contains(q, StringComparison.OrdinalIgnoreCase) || row.Code.Contains(q, StringComparison.OrdinalIgnoreCase) ||
                 row.Family.Contains(q, StringComparison.OrdinalIgnoreCase)))
            .OrderBy(row => row.Title).ThenBy(row => row.Code).Skip((page - 1) * PageSize).Take(PageSize + 1).ToList();
        return Ok(new { items = rows.Take(PageSize), hasMore = rows.Count > PageSize });
    }

    [HttpGet("practice-catalog/{code}")]
    public async Task<IActionResult> Practice(string code, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        if (code.Length > 80) return NotFound();
        var shipped = (await practices.Published(ct, includeUnavailable: true))
            .FirstOrDefault(row => row.Code.Equals(code, StringComparison.OrdinalIgnoreCase));
        var definition = await db.Set<PracticeDefinition>().AsNoTracking().Where(row => row.Code == code)
            .Select(row => new { row.Id, row.Code, row.Title, row.PracticeType, row.Status, row.CreatedAtUtc }).SingleOrDefaultAsync(ct);
        if (shipped is null && definition is null) return NotFound();

        var definitionId = definition?.Id;
        var versions = await db.Set<PracticeVersion>().AsNoTracking().Where(row => row.DefinitionId == definitionId)
            .OrderByDescending(row => row.VersionNo).Take(50)
            .Select(row => new { row.VersionNo, row.DifficultyTier, row.EstimatedMinutes, row.EvidenceTier,
                row.ValidationVersion, publishedAtUtc = DateTime.SpecifyKind(row.PublishedAtUtc, DateTimeKind.Utc) })
            .ToListAsync(ct);
        return Ok(new { definition, shipped = ShippedMetadata(shipped), versions });
    }

    private static object? ShippedMetadata(PracticeExercise? exercise) => exercise is null ? null :
        new { exercise.Code, exercise.Title, exercise.Type, exercise.Level, exercise.Minutes, exercise.ContentVersion };

    private static bool ValidFilter(string? query, int page) => query?.Length is not > 200 && page is >= 1 and <= 10000;

    private sealed record CatalogItem(string Code, string Title, string Family, string Status, bool InShippedCatalog, bool InSql);
}
