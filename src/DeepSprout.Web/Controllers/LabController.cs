using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize(Policy = PersonalRecords.IndividualPolicy)]
[Route("api/lab")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class LabController(DeepSproutV5DbContext db, LabInstruments instruments, IAntiforgery antiforgery,
    TimeProvider clock) : ControllerBase
{
    private IQueryable<AttemptVersion> Attempts(long personId) =>
        from attempt in db.AssessmentAttempt
        join version in db.InstrumentVersion on attempt.InstrumentVersionId equals version.Id
        where attempt.PersonId == personId
        select new AttemptVersion { Attempt = attempt, Instrument = version };

    [HttpGet]
    public async Task<ActionResult<LabCatalog>> Catalog(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return Unauthorized();
        var now = PersonalRecords.Now(clock);
        var versions = await db.InstrumentVersion.AsNoTracking()
            .Where(item => item.Status == "Published" && item.PublishedAtUtc <= now)
            .GroupBy(item => item.InstrumentCode)
            .Select(group => group.OrderByDescending(item => item.VersionNo).First()).ToArrayAsync(ct);

        var assessments = new List<LabAvailability>();
        foreach (var definition in LabInstruments.Definitions)
        {
            var version = versions.FirstOrDefault(item => item.InstrumentCode == definition.Code);
            var available = version is not null && instruments.Supports(definition, version, now) ? Version(version) : null;
            var query = Attempts(personId).AsNoTracking().Where(item => item.Attempt.InstrumentCode == definition.Code);
            var drafts = await query.Where(item => (item.Attempt.Status == "Started" || item.Attempt.Status == "Paused") &&
                item.Attempt.Kind != "Official").OrderByDescending(item => item.Attempt.Id).ToArrayAsync(ct);
            var valid = query.Where(item => item.Attempt.Status == "Valid")
                .OrderByDescending(item => item.Attempt.FinishedAtUtc ?? item.Attempt.StartedAtUtc)
                .ThenByDescending(item => item.Attempt.Id);
            var latest = await valid.FirstOrDefaultAsync(ct);
            var baseline = await valid.FirstOrDefaultAsync(item => item.Attempt.Kind == "Baseline", ct);
            assessments.Add(new(definition.Slug, available, baseline is null,
                ToDraft("Baseline"), ToDraft("Practice"), latest is null ? null : Result(latest),
                baseline is null ? null : Result(baseline)));

            LabDraft? ToDraft(string kind)
            {
                var draft = drafts.FirstOrDefault(item => item.Attempt.Kind == kind);
                return draft is null ? null : new(draft.Attempt.PublicId, draft.Instrument.Id, draft.Attempt.RowVersion,
                    LabInstruments.Resumable(definition) && CanContinue(definition, draft, now));
            }
        }
        return new LabCatalog(antiforgery.GetAndStoreTokens(HttpContext).RequestToken!, assessments.ToArray());
    }

    [HttpGet("attempts")]
    public async Task<ActionResult<LabHistory>> History(string assessment, int offset = 0, CancellationToken ct = default)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return Unauthorized();
        var definition = LabInstruments.Definitions.FirstOrDefault(item => item.Slug == assessment);
        if (definition is null || offset < 0) return BadRequest(new { message = "Choose a Lab assessment." });
        const int pageSize = 25;
        var rows = await Attempts(personId).AsNoTracking().Where(item => item.Attempt.InstrumentCode == definition.Code)
            .OrderByDescending(item => item.Attempt.StartedAtUtc).ThenByDescending(item => item.Attempt.Id)
            .Skip(offset).Take(pageSize + 1).ToArrayAsync(ct);
        return new LabHistory(rows.Take(pageSize).Select(Result).ToArray(), rows.Length > pageSize);
    }

    [HttpGet("attempts/{id:guid}")]
    public async Task<ActionResult<LabResult>> Read(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return Unauthorized();
        var row = await Attempts(personId).AsNoTracking().SingleOrDefaultAsync(item => item.Attempt.PublicId == id, ct);
        return row is null ? NotFound() : Result(row);
    }

    [HttpPost("attempts")]
    [RequestSizeLimit(2048)]
    public async Task<ActionResult<LabRun>> Start(LabStart input, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return Unauthorized();
        var definition = LabInstruments.Definitions.FirstOrDefault(item => item.Slug == input.Assessment);
        if (definition is null || input.Kind is not ("Baseline" or "Practice") || input.RequestId == Guid.Empty ||
            input.Presentation is not (null or "narrow" or "wide"))
            return BadRequest(new { message = "Choose a Lab assessment and attempt kind." });

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (await PersonalRecords.Lock(db, personId, ct) is null) return Forbid();
        var now = PersonalRecords.Now(clock);
        var query = Attempts(personId).Where(item => item.Attempt.InstrumentCode == definition.Code && item.Attempt.Kind == input.Kind);
        if (input.Kind == "Baseline" && await query.AnyAsync(item => item.Attempt.Status == "Valid", ct))
            return Conflict(new { message = "Your baseline is already recorded. An additional official assessment is unscheduled." });

        var draft = await query.Where(item => item.Attempt.Status == "Started" || item.Attempt.Status == "Paused")
            .OrderByDescending(item => item.Attempt.Id).FirstOrDefaultAsync(ct);
        if (draft is not null)
        {
            var progress = ReadJson<LabProgress>(draft.Attempt.ResponsesJson);
            if (draft.Instrument.Id != input.InstrumentVersionId || !CanContinue(definition, draft, now) ||
                (!LabInstruments.Resumable(definition) && progress!.RequestId != input.RequestId))
                return Conflict(new { message = "There is an unfinished attempt. Reload Lab to resume or close it before starting again." });
            if (draft.Attempt.Status == "Paused")
            {
                draft.Attempt.Status = "Started";
                await db.SaveChangesAsync(ct);
            }
            await transaction.CommitAsync(ct);
            return Run(draft, progress);
        }

        var version = await db.InstrumentVersion.Where(item => item.InstrumentCode == definition.Code &&
                item.Status == "Published" && item.PublishedAtUtc <= now)
            .OrderByDescending(item => item.VersionNo).FirstOrDefaultAsync(ct);
        if (version is null || version.Id != input.InstrumentVersionId || !instruments.Supports(definition, version, now))
            return Conflict(new { message = "This version is unavailable for new saved attempts." });

        var savedProgress = LabInstruments.NewProgress(definition, input);
        var attempt = new AssessmentAttempt
        {
            PublicId = Guid.NewGuid(), PersonId = personId, InstrumentCode = definition.Code, InstrumentVersionId = version.Id,
            Kind = input.Kind, Status = "Started", StartedAtUtc = now, CreatedAtUtc = now,
            ScoringVersion = version.ScoringVersion, ResponsesJson = Serialize(savedProgress)
        };
        db.AssessmentAttempt.Add(attempt);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Run(new() { Attempt = attempt, Instrument = version }, savedProgress);
    }

    [HttpPost("attempts/{id:guid}/{actionName}")]
    [RequestSizeLimit(16_384)]
    public async Task<ActionResult<LabRun>> Change(Guid id, string actionName, LabChange input, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return Unauthorized();
        if (actionName is not ("save" or "pause" or "submit" or "interrupt" or "abandon") || input.RowVersion?.Length != 8)
            return BadRequest(new { message = "Provide a valid Lab action and attempt version." });
        var writesResponses = actionName is "save" or "submit";
        if (writesResponses != (input.Responses is not null))
            return BadRequest(new { message = "Provide responses only when saving or submitting." });

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (await PersonalRecords.Lock(db, personId, ct) is null) return Forbid();
        var row = await Attempts(personId).SingleOrDefaultAsync(item => item.Attempt.PublicId == id, ct);
        if (row is null) return NotFound();
        var attempt = row.Attempt;
        if (attempt.Kind == "Official") return Conflict(new { message = "Historical official attempts are read-only." });
        if (actionName == "submit" && attempt.Status is "Valid" or "Invalid" && ReadJson<LabScore>(attempt.ScoresJson) is not null)
            return Run(row, null);
        if (attempt.Status is not ("Started" or "Paused") || !input.RowVersion.SequenceEqual(attempt.RowVersion))
            return Stale();

        var now = PersonalRecords.Now(clock);
        var definition = LabInstruments.Definitions.Single(item => item.Code == attempt.InstrumentCode);
        LabProgress? progress = null;
        if (actionName is "interrupt" or "abandon")
        {
            if (actionName == "interrupt" && LabInstruments.Resumable(definition))
                return BadRequest(new { message = "Use pause to keep the questionnaire for later." });
            attempt.Status = actionName == "interrupt" ? "Invalid" : "Abandoned";
            attempt.ValidityCode = actionName == "interrupt" ? "Interrupted" : "Abandoned";
            attempt.FinishedAtUtc = now;
        }
        else
        {
            if (attempt.Status != "Started" || !CanContinue(definition, row, now))
                return Conflict(new { message = "Reload Lab to resume this attempt or start with an available version." });
            progress = ReadJson<LabProgress>(attempt.ResponsesJson)!;
            if (actionName == "pause")
            {
                if (!LabInstruments.Resumable(definition))
                    return BadRequest(new { message = "A continuous task needs a new attempt after an interruption." });
                attempt.Status = "Paused";
            }
            else
            {
                var final = actionName == "submit";
                if (!LabInstruments.TryProgress(definition, progress, input.Responses!, now - attempt.StartedAtUtc, final, out var updated))
                    return BadRequest(new { message = "The responses are incomplete or do not match this assessment protocol." });
                progress = updated;
                attempt.ResponsesJson = Serialize(progress);
                if (final)
                {
                    var (primary, score, validity) = LabInstruments.Score(definition, progress);
                    attempt.Status = validity == "Complete" ? "Valid" : "Invalid";
                    attempt.ValidityCode = validity;
                    attempt.PrimaryScore = primary;
                    attempt.ScoresJson = Serialize(score);
                    attempt.FinishedAtUtc = now;
                    progress = null;
                }
            }
            attempt.LastSavedAtUtc = now;
        }

        try { await db.SaveChangesAsync(ct); }
        catch (DbUpdateConcurrencyException) { return Stale(); }
        await transaction.CommitAsync(ct);
        return Run(row, progress);
    }

    private ConflictObjectResult Stale() => Conflict(new { message = "This attempt changed or ended. Reload Lab to see the saved record." });

    private bool CanContinue(LabInstruments.Definition definition, AttemptVersion row, DateTime now) =>
        row.Attempt.ScoringVersion == row.Instrument.ScoringVersion && instruments.Supports(definition, row.Instrument, now) &&
        ReadJson<LabProgress>(row.Attempt.ResponsesJson)?.RequestId is { } requestId && requestId != Guid.Empty;

    private static LabRun Run(AttemptVersion row, LabProgress? progress) => new(Result(row), row.Attempt.RowVersion, progress);
    private static string Serialize<T>(T value) => JsonSerializer.Serialize(value, RecoveryPlanRules.Json);

    private static T? ReadJson<T>(string? json) where T : class
    {
        if (json is null) return null;
        try { return JsonSerializer.Deserialize<T>(json, RecoveryPlanRules.Json); }
        catch (JsonException) { return null; }
    }

    private static LabVersion Version(InstrumentVersion version) => new(version.Id, version.VersionNo,
        version.ProtocolVersion, version.ScoringVersion, version.ComparabilityGroup, version.Status);

    private static LabResult Result(AttemptVersion row)
    {
        var attempt = row.Attempt;
        var slug = LabInstruments.Definitions.Single(item => item.Code == attempt.InstrumentCode).Slug;
        var score = ReadJson<LabScore>(attempt.ScoresJson);
        // Historical V5 records can store the metric array without a score envelope.
        if (score is null && attempt.ScoresJson?.TrimStart().StartsWith('[') == true &&
            ReadJson<LabMetric[]>(attempt.ScoresJson) is { } recorded)
        {
            var metrics = recorded.Where(item => item?.Value is not null && !string.IsNullOrWhiteSpace(item.Metric)).ToArray();
            if (metrics.Length > 0) score = new("Historical", metrics);
        }
        return new(attempt.PublicId, slug, row.Instrument.Title, attempt.Kind, attempt.Status,
            Utc(attempt.StartedAtUtc), attempt.LastSavedAtUtc is { } saved ? Utc(saved) : null,
            attempt.FinishedAtUtc is { } finished ? Utc(finished) : null, attempt.ValidityCode, attempt.IsLate,
            attempt.WindowKey, Version(row.Instrument), attempt.ScoringVersion, attempt.PrimaryScore, score);
    }

    private static DateTime Utc(DateTime date) => DateTime.SpecifyKind(date, DateTimeKind.Utc);
    private sealed class AttemptVersion
    {
        public required AssessmentAttempt Attempt { get; init; }
        public required InstrumentVersion Instrument { get; init; }
    }
}
