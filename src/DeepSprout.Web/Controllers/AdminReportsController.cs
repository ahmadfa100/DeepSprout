using System.Globalization;
using System.Text;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.AdminReportQueries;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/admin/reports")]
public sealed class AdminReportsController(DeepSproutV5DbContext db, AdminReportQueries reports, TimeProvider clock) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Catalog(CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        return Ok(Definitions);
    }

    [HttpGet("scopes")]
    public async Task<IActionResult> Scopes([FromQuery] Guid? institution, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        const int limit = 100;
        var institutions = await reports.Institutions.OrderBy(row => row.Name).ThenBy(row => row.Id).Take(limit)
            .Select(row => new { id = row.PublicId, title = row.Name }).ToArrayAsync(ct);
        var initiatives = await (from row in reports.Initiatives
                                 join org in reports.Institutions on row.InstitutionId equals org.Id
                                 where institution == null || org.PublicId == institution
                                 join revision in db.Set<InitiativeRevision>() on row.CurrentRevisionId equals (long?)revision.Id into terms
                                 from current in terms.DefaultIfEmpty()
                                 let title = current.InitiativeId == row.Id ? current.Title : null
                                 orderby title, row.Id
                                 select new { id = row.PublicId, title, row.Status }).Take(limit).ToArrayAsync(ct);
        return Ok(new { institutions, initiatives });
    }

    [HttpGet("{report}")]
    public async Task<IActionResult> Report(string report, [FromQuery] Filter filter, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var definition = Definitions.SingleOrDefault(item => item.Id == report);
        if (definition is null) return NotFound();
        if (Validate(definition, filter, export: false) is { } error) return BadRequest(error);
        var scope = await ResolveScope(filter, ct);
        if (scope is null) return NotFound("The selected Institution or Initiative is unavailable in this scope.");
        var now = PersonalRecords.Now(clock);
        filter = EffectiveFilter(report, filter, now);
        var result = await reports.Read(definition, filter, scope, now, includeSources: true, ct);
        return Ok(new { filter, institution = scope.InstitutionName, initiative = scope.InitiativeTitle, result.Totals,
            result.Sources, result.HasMore, asOfUtc = now });
    }

    [HttpPost("{report}/export")]
    public async Task<IActionResult> Export(string report, Filter filter, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is not { } actor) return Forbid();
        if (Request.Query.Count > 0) return BadRequest("Send export filters in the request body.");
        var definition = Definitions.SingleOrDefault(item => item.Id == report);
        if (definition is null) return NotFound();
        if (Validate(definition, filter, export: true) is { } error) return BadRequest(error);
        var scope = await ResolveScope(filter, ct);
        if (scope is null) return NotFound("The selected Institution or Initiative is unavailable in this scope.");
        var now = PersonalRecords.Now(clock);
        filter = EffectiveFilter(report, filter, now);
        var result = await reports.Read(definition, filter, scope, now, includeSources: false, ct);

        // Log the exact selection before returning any data to the browser.
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (await AdminAudit.LockActor(db, actor, ct) is null) return Forbid();
        db.Add(new AuditEvent { ResourceKind = AdminAudit.ReportExport, ResourceId = scope.InitiativeId ?? scope.InstitutionId ?? actor,
            ActorPersonId = actor, ActorCapacity = "Admin", Action = "ExportReport", Reason = definition.Label,
            AtUtc = now, CreatedAtUtc = now, DetailJson = JsonSerializer.Serialize(new { report, filter.From, filter.To,
                filter.Status, institution = scope.InstitutionPublicId, filter.Initiative, filter.ActivityType, rows = result.Totals.Length }) });
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);

        var csv = new StringBuilder("Report,Date field (UTC),From (UTC),Through (UTC),Institution ID,Institution,Initiative ID,Activity type,Status filter,Bucket,Records\r\n");
        foreach (var total in result.Totals)
        {
            string?[] fields = [definition.Label, definition.DateField, FormatDate(filter.From), FormatDate(filter.To),
                scope.InstitutionPublicId?.ToString(), scope.InstitutionName, filter.Initiative?.ToString(), filter.ActivityType,
                filter.Status, total.Bucket];
            csv.AppendJoin(',', fields.Select(CsvCell)).Append(',').Append(total.Count.ToString(CultureInfo.InvariantCulture)).Append("\r\n");
        }
        return File(Encoding.UTF8.GetBytes("\uFEFF" + csv), "text/csv; charset=utf-8", $"deepsprout-{report}.csv");
    }

    private static string? Validate(Definition report, Filter filter, bool export)
    {
        if (filter.From.HasValue != filter.To.HasValue || filter.From is { } from && filter.To is { } to &&
            (from == DateOnly.MinValue || to == DateOnly.MaxValue || from > to || to.DayNumber - from.DayNumber > 365))
            return "Choose both dates for a range of up to 366 days, or leave both blank.";
        if (filter.Status != null && !report.Statuses.Contains(filter.Status)) return "Choose a status for this report.";
        if (filter.Institution.HasValue && !report.Institution || filter.Initiative.HasValue && !report.Initiative ||
            filter.ActivityType != null && (!report.ActivityType || filter.ActivityType is not ("Experience" or "Camp")))
            return "This report does not support the selected scope filter.";
        if (filter.Page is < 1 or > 10000 || (export || !report.HasSources) && filter.Page != 1)
            return "Choose a valid source list page.";
        return null;
    }

    private static Filter EffectiveFilter(string report, Filter filter, DateTime now) =>
        report == "registration-trend" && !filter.From.HasValue
            ? filter with { From = new DateOnly(now.Year, now.Month, 1).AddMonths(-11), To = DateOnly.FromDateTime(now) }
            : filter;

    private async Task<Scope?> ResolveScope(Filter filter, CancellationToken ct)
    {
        if (filter.Initiative is { } initiativeId)
        {
            return await (from row in reports.Initiatives
                          join org in reports.Institutions on row.InstitutionId equals org.Id
                          where row.PublicId == initiativeId && (filter.Institution == null || org.PublicId == filter.Institution)
                          join revision in db.Set<InitiativeRevision>() on row.CurrentRevisionId equals (long?)revision.Id into terms
                          from current in terms.DefaultIfEmpty()
                          select new Scope(org.Id, org.PublicId, org.Name, row.Id, current.InitiativeId == row.Id ? current.Title : null))
                .SingleOrDefaultAsync(ct);
        }
        if (filter.Institution is { } institutionId)
            return await reports.Institutions.Where(row => row.PublicId == institutionId)
                .Select(row => new Scope(row.Id, row.PublicId, row.Name, null, null)).SingleOrDefaultAsync(ct);
        return new Scope(null, null, null, null, null);
    }

    private static string? FormatDate(DateOnly? value) => value?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static string CsvCell(string? value)
    {
        value ??= "";
        var first = value.FirstOrDefault(character => !char.IsWhiteSpace(character) && !char.IsControl(character) && character != '\uFEFF');
        if (first is '=' or '+' or '-' or '@' or '＝' or '＋' or '－' or '＠' || value.StartsWith('\t') || value.StartsWith('\r') || value.StartsWith('\n'))
            value = "'" + value;
        return "\"" + value.Replace("\"", "\"\"") + "\"";
    }
}
