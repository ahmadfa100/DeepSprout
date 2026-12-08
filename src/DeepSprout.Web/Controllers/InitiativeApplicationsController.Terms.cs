using System.Data;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

public sealed partial class InitiativeApplicationsController
{
    private const string TermsRoute = "~/account/initiative-terms/{id:guid}";
    private sealed record Acknowledgment(long RevisionId, Answers Answers);
    public sealed record TermsPage(Guid Id, int Revision, InitiativeDraft Draft, int? Age, string? Mode, string? Error = null,
        bool RequiresAcknowledgment = true);

    [HttpGet(TermsRoute)]
    public Task<IActionResult> ReviewTerms(Guid id, CancellationToken ct) => ReviewTermsCore(id, null, null, false, ct);

    [HttpPost(TermsRoute)]
    [RequestSizeLimit(8192)]
    public Task<IActionResult> AcknowledgeTerms(Guid id, [FromForm] int revision, [FromForm] int age,
        [FromForm] bool acknowledge, CancellationToken ct) => ReviewTermsCore(id, revision, age, acknowledge, ct);

    private async Task<IActionResult> ReviewTermsCore(Guid id, int? revision, int? age, bool acknowledge, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var row = await Rows().SingleOrDefaultAsync(item => item.Application.PublicId == id && item.Application.PersonId == actor, ct);
        if (row is null) return NotFound();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var initiative = await InitiativeTerms.Lock(db, row.Initiative.PublicId).AsNoTracking().SingleAsync(ct);
        var application = await db.InitiativeApplication.AsNoTracking().SingleAsync(item => item.Id == row.Application.Id, ct);
        var current = await CurrentTerms(initiative, ct);
        if (current is null || InitiativeTerms.Read(current.PublishedSnapshotJson) is not { } draft ||
            !Operational(initiative, current, PersonalRecords.Now(clock))) return NotFound();
        var (accepted, answers) = await AcknowledgedTerms(application, ct);
        if (!await UpdatedTerms(application, current, ct))
        {
            if (revision is not null) return LocalRedirect(StudentHome + initiative.PublicId);
            var acceptedDraft = InitiativeTerms.Read(accepted?.PublishedSnapshotJson);
            return acceptedDraft is null ? NotFound() : View("~/Views/Auth/InitiativeTerms.cshtml",
                new TermsPage(id, accepted!.RevisionNo, acceptedDraft, answers?.Age, application.ParticipationMode, RequiresAcknowledgment: false));
        }
        var page = new TermsPage(id, current.RevisionNo, draft, age ?? answers?.Age, application.ParticipationMode);
        if (revision is null) return View("~/Views/Auth/InitiativeTerms.cshtml", page);
        var error = revision != current.RevisionNo ? "The terms have changed. Review this revision and confirm it." :
            !acknowledge || age is not (>= 1 and <= 120) ? "Enter your age and confirm the updated requirements and consent." :
            EligibilityError(current, age, application.ParticipationMode);
        if (error is not null) return View("~/Views/Auth/InitiativeTerms.cshtml", page with { Error = error });
        var now = PersonalRecords.Now(clock);
        db.Add(new AuditEvent { ActorPersonId = actor, ActorCapacity = "Student", ResourceKind = Resource, ResourceId = application.Id,
            Action = "TermsAcknowledged", BeforeStatus = application.Status, AfterStatus = application.Status,
            Reason = $"Applicant acknowledged revision {current.RevisionNo}.",
            DetailJson = JsonSerializer.Serialize(new Acknowledgment(current.Id, new Answers(age!.Value, answers?.Motivation, true)), ApplicationJson),
            AtUtc = now, CreatedAtUtc = now });
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return LocalRedirect(StudentHome + initiative.PublicId);
    }

    private async Task<(InitiativeRevision? Terms, Answers? Answers)> AcknowledgedTerms(InitiativeApplication application, CancellationToken ct)
    {
        var json = await History(application.Id).Where(item => item.Action == "TermsAcknowledged").OrderByDescending(item => item.Id)
            .Select(item => item.DetailJson).FirstOrDefaultAsync(ct);
        if (json is not null && JsonSerializer.Deserialize<Acknowledgment>(json, ApplicationJson) is { } ack)
        {
            var terms = await db.InitiativeRevision.AsNoTracking().SingleOrDefaultAsync(row =>
                row.Id == ack.RevisionId && row.InitiativeId == application.InitiativeId, ct);
            if (terms is not null) return (terms, ack.Answers);
        }
        return (await AppliedTerms(application, ct), await SubmittedAnswers(application.Id, ct));
    }

    private async Task<bool> UpdatedTerms(InitiativeApplication application, InitiativeRevision current, CancellationToken ct)
    {
        if (application.Status is not ("Pending" or "Queued" or "Offered")) return false;
        var (accepted, _) = await AcknowledgedTerms(application, ct);
        if (accepted is null || accepted.Id == current.Id) return false;
        var original = InitiativeTerms.Read(accepted.PublishedSnapshotJson);
        var revised = InitiativeTerms.Read(current.PublishedSnapshotJson);
        return original is null || revised is null || original.Consent != revised.Consent || original.Requirements != revised.Requirements ||
            original.MinAge != revised.MinAge || original.MaxAge != revised.MaxAge || original.Audience != revised.Audience ||
            original.Country != revised.Country || original.CountryOther != revised.CountryOther || original.Coverage != revised.Coverage ||
            original.Policies?.Completion != revised.Policies?.Completion || original.Policies?.Attendance != revised.Policies?.Attendance ||
            original.Policies?.Privacy != revised.Policies?.Privacy || original.Policies?.Discipline != revised.Policies?.Discipline ||
            original.Withdrawal != revised.Withdrawal || original.Venue != revised.Venue ||
            accepted.StartsAtUtc != current.StartsAtUtc || accepted.EndsAtUtc != current.EndsAtUtc ||
            accepted.ParticipationMode != current.ParticipationMode;
    }
}
