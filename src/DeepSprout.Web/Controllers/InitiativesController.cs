using System.Data;
using System.Text.Json;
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
[Route("api/initiatives")]
public sealed class InitiativesController(DeepSproutV5DbContext db, TimeProvider clock, Entitlements entitlements) : ControllerBase
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public sealed record SaveInput(InitiativeDraft Draft, int Stage, string? Version);
    public sealed record ChangeInput(string? Version, string? Reason, bool CompletionConfirmed = false);
    public sealed record RevisionInput(InitiativeDraft Draft, string? Version, string? Reason);
    private sealed record InitiativeView
    {
        public required Initiative Initiative { get; init; }
        public required Organization Owner { get; init; }
        public InitiativeRevision? Revision { get; init; }
        public int Accepted { get; init; }
        public int Suspended { get; init; }
        public int Offered { get; init; }
        public int Pending { get; init; }
        public int Queued { get; init; }
    }

    private IQueryable<InitiativeView> WithOwnerAndRevision() =>
        from initiative in db.Set<Initiative>().AsNoTracking()
        join owner in db.Set<Organization>().AsNoTracking() on initiative.InstitutionId equals owner.Id
        join current in db.Set<InitiativeRevision>().AsNoTracking()
            on new { Id = initiative.CurrentRevisionId, InitiativeId = initiative.Id }
            equals new { Id = (long?)current.Id, current.InitiativeId } into revisions
        from current in revisions.DefaultIfEmpty()
        select new InitiativeView
        {
            Initiative = initiative, Owner = owner, Revision = current,
            Accepted = db.Set<InitiativeApplication>().Count(app => app.InitiativeId == initiative.Id && app.Status == "Accepted"),
            Suspended = db.Set<InitiativeApplication>().Count(app => app.InitiativeId == initiative.Id && app.Status == "Suspended"),
            Pending = db.Set<InitiativeApplication>().Count(app => app.InitiativeId == initiative.Id && app.Status == "Pending"),
            Queued = db.Set<InitiativeApplication>().Count(app => app.InitiativeId == initiative.Id && app.Status == "Queued"),
            // A live seat offer holds its seat until it expires.
            Offered = db.Set<InitiativeApplication>().Count(app => app.InitiativeId == initiative.Id && app.Status == "Offered" &&
                app.OfferExpiresAtUtc > DateTime.UtcNow)
        };

    [HttpGet("owned")]
    public async Task<IActionResult> Owned([FromQuery] Guid institution, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var allowed = InstitutionAccess.VerifiedInstitutions(db, actor).Where(org => org.PublicId == institution);
        if (!await allowed.AnyAsync(ct)) return NotFound();
        var rows = await WithOwnerAndRevision().Where(row => allowed.Any(org => org.Id == row.Owner.Id))
            .OrderByDescending(row => row.Initiative.Id).ToListAsync(ct);
        return Ok(rows.Select(row => OwnerView(row)));
    }

    [HttpGet("owned/{id:guid}")]
    public async Task<IActionResult> OwnedDetail(Guid id, [FromQuery] int? revision, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var row = await WithOwnerAndRevision().SingleOrDefaultAsync(item => item.Initiative.PublicId == id &&
            InstitutionAccess.VerifiedInstitutions(db, actor).Any(org => org.Id == item.Owner.Id), ct);
        if (row is null) return NotFound();
        var revisions = db.Set<InitiativeRevision>().AsNoTracking().Where(item => item.InitiativeId == row.Initiative.Id);
        if (revision.HasValue)
        {
            var selected = await revisions.SingleOrDefaultAsync(item => item.RevisionNo == revision, ct);
            if (selected is null) return NotFound();
            row = row with { Revision = selected };
        }
        var history = await (from audit in db.Set<AuditEvent>().AsNoTracking()
                             join person in db.Set<Person>() on audit.ActorPersonId equals (long?)person.Id into actors
                             from person in actors.DefaultIfEmpty()
                             where audit.ResourceKind == "institution.Initiative" && audit.ResourceId == row.Initiative.Id
                             orderby audit.Id descending
                             select new { audit.Action, audit.BeforeStatus, audit.AfterStatus, audit.Reason, audit.AtUtc,
                                 actor = person == null ? null : person.DisplayName }).ToListAsync(ct);
        var versions = await revisions.OrderByDescending(item => item.RevisionNo)
            .Select(item => new { item.RevisionNo, item.ChangeKind, item.ChangeReason, item.PublishedAtUtc }).ToListAsync(ct);
        var draft = InitiativeTerms.Read(row.Revision?.PublishedSnapshotJson ?? row.Initiative.DraftJson);
        if (draft is not null && !revision.HasValue)
        {
            draft = await InitiativeBuilderSessions.Hydrate(db, draft, await BuilderSessions(row.Initiative.Id, ct), actor, ct);
        }
        var activities = revision.HasValue ? [] : await LinkedActivities(row, owner: true, ct);
        var sessionItems = new List<SessionListItem>();
        if (!revision.HasValue)
        {
            var sessions = await InitiativeSessions.Rows(db).AsNoTracking()
                .Where(session => session.InitiativeId == row.Initiative.Id).OrderBy(session => session.StartsAtUtc)
                .Select(session => new { session.PublicId, session.Title, session.Status, session.Mode, session.StartsAtUtc,
                    session.EndsAtUtc, session.TimeZoneId, session.Venue, Pending = session.DraftScheduleJson != null })
                .ToListAsync(ct);
            // A draft whose schedule is still being planned has no real start time yet.
            sessionItems = sessions.Select(session => new SessionListItem(session.PublicId, session.Title, session.Status,
                session.Mode, session.Pending ? null : InitiativeWork.Utc(session.StartsAtUtc),
                session.Pending ? null : InitiativeWork.Utc(session.EndsAtUtc), session.TimeZoneId, session.Venue)).ToList();
        }
        var team = revision.HasValue ? [] : await SessionTeam.Options(db, row.Initiative.Id, actor, PersonalRecords.Now(clock), ct);
        return Ok(new { initiative = OwnerView(row, draft), history, versions, activities, sessions = sessionItems, team });
    }

    [HttpPut("owned/{id:guid}/draft")]
    [RequestSizeLimit(524288)]
    public async Task<IActionResult> Save(Guid id, [FromQuery] Guid institution, SaveInput input, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        if (id == Guid.Empty || input.Stage is < 0 or > 5) return BadRequest("Choose a valid draft and builder stage.");
        if (input.Draft.DraftError() is { } error) return BadRequest(error);
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var org = await InstitutionAccess.VerifiedInstitutions(db, actor).SingleOrDefaultAsync(x => x.PublicId == institution, ct);
        if (org is null) return NotFound();

        // The public ID also identifies a retried create. The lock covers a missing key until the insert commits.
        var row = await InitiativeTerms.Lock(db, id).SingleOrDefaultAsync(ct);
        var isNew = row is null;
        if (row is not null)
        {
            if (row.InstitutionId != org.Id) return NotFound();
            if (row.Status != "Draft") return Conflict("Only drafts can be saved in the builder.");
        }
        else
        {
            if (input.Version is not null) return NotFound();
            row = new Initiative { PublicId = id, InstitutionId = org.Id, Status = "Draft", CreatedAtUtc = PersonalRecords.Now(clock) };
            db.Add(row);
        }
        var now = PersonalRecords.Now(clock);
        if (isNew) await db.SaveChangesAsync(ct);
        var team = new List<InitiativeBuilderSessions.TeamChange>();
        var (draft, sessionError) = await InitiativeBuilderSessions.Save(db, row, input.Draft,
            InitiativeTerms.Read(row.DraftJson), now, actor, false, null, null, ct, team);
        if (sessionError is not null) return BadRequest(sessionError);
        var json = JsonSerializer.Serialize(draft, Json);
        var same = !isNew && row.DraftJson == json && row.DraftLastSavedStage == input.Stage && !db.ChangeTracker.HasChanges() && team.Count == 0;
        if (same) return Ok(OwnerView(new InitiativeView { Initiative = row, Owner = org },
            await InitiativeBuilderSessions.Hydrate(db, draft, await BuilderSessions(row.Id, ct), actor, ct)));
        if (!isNew && input.Version != Version(row)) return Conflict("This draft changed. Reopen it before saving.");
        row.DraftJson = json;
        row.DraftLastSavedStage = (byte)input.Stage;
        row.DraftUpdatedAtUtc = now;
        await db.SaveChangesAsync(ct);
        await InitiativeBuilderSessions.SaveTeam(db, team, actor, now, ct);
        AddAudit(row, actor, isNew ? "DraftCreated" : "DraftSaved", isNew ? null : "Draft", null, now);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(OwnerView(new InitiativeView { Initiative = row, Owner = org },
            await InitiativeBuilderSessions.Hydrate(db, draft, await BuilderSessions(row.Id, ct), actor, ct)));
    }

    [HttpPost("owned/{id:guid}/publish")]
    public Task<IActionResult> Publish(Guid id, ChangeInput input, CancellationToken ct) =>
        PublishRevision(id, input.Version, null, null, ct);

    [HttpPost("owned/{id:guid}/revise")]
    [RequestSizeLimit(524288)]
    public Task<IActionResult> Revise(Guid id, RevisionInput input, CancellationToken ct) =>
        PublishRevision(id, input.Version, input.Draft, input.Reason?.Trim(), ct);

    private async Task<IActionResult> PublishRevision(Guid id, string? version, InitiativeDraft? update, string? reason, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var owned = await LockOwned(id, actor, ct);
        if (owned is null) return NotFound();
        var row = owned.Initiative;
        var current = owned.Revision;
        var revising = update is not null;
        if (!revising && row.Status == "Published" && current?.RevisionNo == 1) return Ok(OwnerView(owned));
        if (Version(row) != version) return Conflict("This Initiative changed. Reopen it before publishing.");
        if (revising ? row.Status is not ("Published" or "RegistrationClosed") || current is null : row.Status != "Draft")
            return Conflict("This Initiative cannot be published in its current state.");
        // First publication only: the organization's plan limit on active Initiatives. Updates are never limited.
        if (!revising && await entitlements.InitiativeBlocked(row.InstitutionId, ct) is { } planLimit)
            return Entitlements.Limit(this, planLimit, "growth");
        if (revising && (string.IsNullOrWhiteSpace(reason) || reason.Length > 800))
            return BadRequest("Give a reason for the published update, up to 800 characters.");
        var draft = update ?? InitiativeTerms.Read(row.DraftJson);
        if (draft is null) return BadRequest("Save the builder details before publishing.");
        if ((draft.DraftError() ?? draft.PublicationError()) is { } error) return BadRequest(error);

        var now = PersonalRecords.Now(clock);
        var number = (current?.RevisionNo ?? 0) + 1;
        DateTime starts, ends;
        DateTime? opens, closes;
        try
        {
            starts = draft.Boundary(draft.Start)!.Value;
            ends = draft.Boundary(draft.End, endOfDay: true)!.Value;
            opens = draft.Boundary(draft.RegistrationOpen);
            closes = draft.Boundary(draft.RegistrationClose, endOfDay: true);
        }
        catch (ArgumentException)
        {
            return BadRequest("The selected dates cannot be represented in this time zone.");
        }
        if (ends <= now) return BadRequest("The Initiative end date has passed. Choose current dates before publishing.");
        if (!revising && closes is { } closing && closing <= now)
            return BadRequest("The application window has already closed. Choose a current application window before publishing.");
        var mode = InitiativeSessions.Mode(draft.DeliveryMode)!;
        var existingSessions = await InitiativeSessions.Rows(db).Where(session => session.InitiativeId == row.Id &&
            session.Status != "Cancelled").ToListAsync(ct);
        // In-person participation needs a place: the Initiative venue, an in-person session card venue, or a
        // saved in-person or hybrid session with its venue.
        if (mode != "Online" && string.IsNullOrWhiteSpace(draft.Venue) &&
            draft.Components?.Any(item => item is { Type: "Session" } && item.Format is not "Online" && !string.IsNullOrWhiteSpace(item.Venue)) != true &&
            !existingSessions.Any(session => session.Mode != "Online" && !string.IsNullOrWhiteSpace(session.Venue)))
            return BadRequest("Enter the venue for in-person participation, or add an in-person session with its venue.");
        if (existingSessions.Any(session => !InitiativeSessions.FitsInitiative(mode, session.Mode)))
            return Conflict("Existing sessions are incompatible with the proposed Initiative Delivery Mode. Review them in Sessions & Workshops.");
        if (revising && existingSessions.Any(session => session.DraftScheduleJson == null &&
            (session.StartsAtUtc < starts || session.EndsAtUtc > ends)))
            return Conflict("The revised Initiative dates must include its existing sessions.");
        var currentDraft = InitiativeTerms.Read(current?.PublishedSnapshotJson);
        var policyChanged = revising && (currentDraft?.LinkPolicy ?? "24h") != (draft.LinkPolicy ?? "24h");
        if (revising && await HasActiveParticipants(row.Id, ct))
        {
            // Admissions keep their original revision. Keep the eligibility and capacity terms
            // stable while existing participants are using them.
            if (currentDraft is null || starts != current!.StartsAtUtc || ends != current.EndsAtUtc ||
                opens != current.ApplicationOpensAtUtc || closes != current.ApplicationClosesAtUtc ||
                draft.Capacity != current.Capacity || draft.Policies!.Waitlist != current.WaitlistEnabled ||
                draft.MinAge != currentDraft.MinAge || draft.MaxAge != currentDraft.MaxAge ||
                !SameText(draft.Audience, currentDraft.Audience) || !SameText(draft.Country, currentDraft.Country) ||
                !SameText(draft.CountryOther, currentDraft.CountryOther) ||
                !SameText(draft.Policies.Completion, currentDraft.Policies?.Completion))
                return Conflict("The existing admissions require their current dates, eligibility, capacity and completion terms. Consent and requirement text can be updated; existing applications keep the revision they accepted.");
        }
        var team = new List<InitiativeBuilderSessions.TeamChange>();
        var publications = new List<Session>();
        var (canonical, sessionError) = await InitiativeBuilderSessions.Save(db, row, draft,
            InitiativeTerms.Read(current?.PublishedSnapshotJson), now, actor, true, starts, ends, ct, team, publications);
        if (sessionError is not null) return BadRequest(sessionError);
        var activityIds = canonical.Components!.Where(card => card is { Type: "Outdoor Activity", Planned: false, Publish: true } &&
                Guid.TryParse(card.ResourceId, out _))
            .Select(card => Guid.Parse(card!.ResourceId!)).Distinct().ToArray();
        var activities = await db.Set<Experience>().Where(activity => activityIds.Contains(activity.PublicId) &&
            activity.OrganizationId == row.InstitutionId && (activity.InitiativeId == null || activity.InitiativeId == row.Id) &&
            activity.Status == "Published").ToListAsync(ct);
        if (activities.Count != activityIds.Length) return BadRequest("Choose published Outdoor Activities owned by this Institution.");
        foreach (var activity in activities) activity.InitiativeId = row.Id;
        var snapshot = JsonSerializer.Serialize(canonical with { Venue = null, Address = null, MapCenter = null }, Json);
        if (current?.PublishedSnapshotJson == snapshot) return BadRequest("Change at least one field before publishing an update.");
        var revision = new InitiativeRevision
        {
            InitiativeId = row.Id, RevisionNo = number,
            ChangeKind = !revising ? "Publish" : starts != current!.StartsAtUtc || ends != current.EndsAtUtc ? "Reschedule" : "TermsUpdate",
            ChangeReason = reason, Title = draft.Title!.Trim(), Summary = draft.Summary!.Trim(), TopicCode = draft.Topic!.Trim(),
            OperatingMode = draft.OperatingMode == "awareness" ? "Awareness" : "Structured",
            ParticipationMode = mode,
            AudienceCode = draft.Audience!.Trim(), CoverageCode = !string.IsNullOrWhiteSpace(draft.Coverage)
                ? draft.Coverage : draft.Country == "Other" ? draft.CountryOther : draft.Country,
            Capacity = (short)draft.Capacity!.Value, WaitlistEnabled = draft.Policies!.Waitlist,
            OfferHoldHours = draft.Policies.Waitlist && !draft.Policies.OfferManual ? draft.Policies.OfferHours ?? 24 : null,
            ApplicationOpensAtUtc = opens, ApplicationClosesAtUtc = closes,
            TimeZoneId = draft.Timezone!, StartsAtUtc = starts, EndsAtUtc = ends, CostKind = "Free",
            ConsentNoticeVersion = $"initiative-revision-{number}", CompletionPolicyRef = $"initiative-revision-{number}",
            PublishedSnapshotJson = snapshot, PublishedByPersonId = actor, PublishedAtUtc = now, CreatedAtUtc = now
        };
        db.Add(revision);
        await db.SaveChangesAsync(ct);
        var before = row.Status;
        row.CurrentRevisionId = revision.Id;
        if (!revising) row.Status = "Published";
        row.FirstPublishedAtUtc ??= now;
        row.DraftJson = null;
        row.DraftLastSavedStage = null;
        AddAudit(row, actor, revising ? revision.ChangeKind : "Published", before, reason, now);
        await InitiativeBuilderSessions.SaveTeam(db, team, actor, now, ct);
        foreach (var session in publications)
        {
            InitiativeWork.Audit(db, InitiativeSessions.SessionResource, session.Id, actor, "Representative", "SessionPublished",
                "Draft", "Published", null, now);
            SessionTeam.Notify(db, session, "SessionHostAssigned", now);
        }
        if (policyChanged)
            foreach (var session in existingSessions.Where(session => session.Status == "Published" && session.EndsAtUtc > now))
            {
                await OperationalNotifications.ObsoleteSessionSchedule(db, session.Id, ct);
                var registrations = await db.SessionRegistration.AsNoTracking().Where(registration =>
                    registration.SessionId == session.Id && registration.Status == "Confirmed").ToListAsync(ct);
                foreach (var registration in registrations)
                    OperationalNotifications.ScheduleSession(db, session, revision, registration, now, confirmation: false,
                        releaseChanged: InitiativeSessions.ReleaseAt(session, current!, registration.RegisteredAtUtc) > now);
            }
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(OwnerView(owned with { Revision = revision }));
    }

    [HttpPost("owned/{id:guid}/status/{status}")]
    public async Task<IActionResult> ChangeStatus(Guid id, string status, ChangeInput input, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var reason = input.Reason?.Trim();
        if (reason?.Length > 800 || status == "Cancelled" && string.IsNullOrWhiteSpace(reason))
            return BadRequest("Enter a cancellation reason, up to 800 characters.");
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var owned = await LockOwned(id, actor, ct);
        if (owned is null) return NotFound();
        var row = owned.Initiative;
        if (row.Status == status && (status is "Published" or "RegistrationClosed" or "Archived" or "Completed" ||
            status == "Cancelled" && row.CancellationReason == reason))
            return Ok(OwnerView(owned));
        if (Version(row) != input.Version) return Conflict("This Initiative changed. Reopen it before trying again.");
        var allowed = status switch
        {
            "RegistrationClosed" => row.Status == "Published",
            "Published" => row.Status == "RegistrationClosed",
            "Cancelled" => row.Status is "Draft" or "Published" or "RegistrationClosed",
            "Completed" => row.Status is "Published" or "RegistrationClosed",
            "Archived" => row.Status is "Draft" or "Published" or "Completed" or "Cancelled",
            _ => false
        };
        if (!allowed) return Conflict("That status change is unavailable.");
        var now = PersonalRecords.Now(clock);
        if (status == "Completed" && (owned.Revision is null || owned.Revision.EndsAtUtc > now))
            return Conflict("An Initiative can be completed after its end date.");
        if (status == "Completed" && !input.CompletionConfirmed)
            return BadRequest("Review the published completion criteria and confirm they were met.");
        if (status == "Archived" && row.Status is "Draft" or "Published" && await HasActiveParticipants(row.Id, ct))
            return Conflict("Complete or cancel the Initiative before archiving it.");
        var before = row.Status;
        row.Status = status;
        if (status == "Cancelled")
        {
            row.CancelledAtUtc = now;
            row.CancellationReason = reason;
            await CancelUpcomingSessions(row.Id, actor, reason!, now, ct);
        }
        if (status == "Completed") row.CompletedAtUtc = now;
        if (status is "Cancelled" or "Completed")
            await EndParticipation(row.Id, actor, status, now, ct);
        AddAudit(row, actor, status == "Published" ? "RegistrationReopened" : status, before,
            status == "Completed" ? $"Representative confirmed the completion criteria in revision {owned.Revision!.RevisionNo}." : reason, now);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(OwnerView(owned));
    }

    [HttpGet("explore")]
    public async Task<IActionResult> Explore(CancellationToken ct)
    {
        var now = PersonalRecords.Now(clock);
        var rows = await PublicRows(now).OrderBy(row => row.Revision!.StartsAtUtc)
            .ThenBy(row => row.Initiative.Id).ToListAsync(ct);
        return Ok(rows.Select(row => ExploreView(row, now)));
    }

    [HttpGet("explore/{id:guid}")]
    public async Task<IActionResult> ExploreDetail(Guid id, CancellationToken ct)
    {
        var now = PersonalRecords.Now(clock);
        var row = await PublicRows(now).SingleOrDefaultAsync(item => item.Initiative.PublicId == id, ct);
        if (row is not null) return Ok(ExploreView(row, now, activities: await LinkedActivities(row, owner: false, ct)));
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var history = await (from app in db.Set<InitiativeApplication>().AsNoTracking()
                             join initiative in db.Set<Initiative>().AsNoTracking() on app.InitiativeId equals initiative.Id
                             join owner in db.Set<Organization>().AsNoTracking() on initiative.InstitutionId equals owner.Id
                             join revision in db.Set<InitiativeRevision>().AsNoTracking()
                                 on new { Id = app.TermsRevisionId, app.InitiativeId } equals new { revision.Id, revision.InitiativeId }
                             where app.PersonId == actor && initiative.PublicId == id
                             orderby app.AttemptNo descending
                             select new InitiativeView { Initiative = initiative, Owner = owner, Revision = revision })
            .FirstOrDefaultAsync(ct);
        return history is null ? NotFound() : Ok(ExploreView(history, now, historical: true));
    }

    private IQueryable<InitiativeView> PublicRows(DateTime now) => WithOwnerAndRevision().Where(row =>
        row.Owner.Status == "Verified" && row.Owner.Kind == "Institution" &&
        (row.Initiative.Status == "Published" || row.Initiative.Status == "RegistrationClosed") &&
        row.Revision != null && row.Revision.EndsAtUtc > now);

    // Ends every live application when the Initiative completes or is cancelled. Admitted participants keep their
    // history (submissions, attendance, reports, Garden contributions); only the live access ends.
    private async Task EndParticipation(long initiativeId, long actor, string outcome, DateTime now, CancellationToken ct)
    {
        var live = await db.Set<InitiativeApplication>().Where(app => app.InitiativeId == initiativeId &&
            (app.Status == "Pending" || app.Status == "Queued" || app.Status == "Offered" ||
             app.Status == "Accepted" || app.Status == "Suspended")).ToListAsync(ct);
        foreach (var application in live)
        {
            var before = application.Status;
            application.Status = outcome == "Completed" && before is "Accepted" or "Suspended" ? "Completed" : "Cancelled";
            application.EndedAtUtc ??= now;
            application.EndReason ??= outcome == "Completed" ? "Initiative completed" : "Initiative cancelled";
            await InitiativeGroupRecords.EndForAdmission(db, application, actor, "Representative", now, ct);
            db.Add(new AuditEvent { ActorPersonId = actor, ActorCapacity = "Representative", ResourceKind = InitiativeSeats.Resource,
                ResourceId = application.Id, Action = "Initiative" + outcome, BeforeStatus = before, AfterStatus = application.Status,
                Reason = application.EndReason, AtUtc = now, CreatedAtUtc = now });
            InAppNotifications.Add(db, application.PersonId, InitiativeSeats.Resource, application.Id,
                "initiative.application.decision", now, status: application.Status);
        }
    }

    private async Task CancelUpcomingSessions(long initiativeId, long actor, string reason, DateTime now, CancellationToken ct)
    {
        var sessions = await InitiativeSessions.Rows(db).Where(item => item.InitiativeId == initiativeId &&
            (item.Status == "Draft" || item.Status == "Published" && item.StartsAtUtc > now)).ToListAsync(ct);
        foreach (var session in sessions)
        {
            var priorStatus = session.Status;
            if (priorStatus == "Published") SessionTeam.Notify(db, session, "SessionHostCancelled", now);
            var registrations = await db.Set<SessionRegistration>().Where(item => item.SessionId == session.Id &&
                (item.Status == "Pending" || item.Status == "Confirmed")).ToListAsync(ct);
            foreach (var registration in registrations)
            {
                var priorRegistration = registration.Status;
                registration.Status = "Cancelled";
                registration.CancelledAtUtc = now;
                registration.CredentialHash = null;
                InitiativeWork.Audit(db, InitiativeSessions.RegistrationResource, registration.Id, actor, "Representative",
                    "SessionRegistrationCancelled", priorRegistration, registration.Status, reason, now);
                InAppNotifications.Add(db, registration.PersonId, InitiativeSessions.SessionResource, session.Id, "SessionCancelled", now);
            }
            session.Status = "Cancelled";
            session.CancelReason = reason;
            session.CancelledAtUtc = now;
            InitiativeWork.Audit(db, InitiativeSessions.SessionResource, session.Id, actor, "Representative",
                "SessionCancelled", priorStatus, session.Status, reason, now);
            await OperationalNotifications.ObsoleteSessionSchedule(db, session.Id, ct);
        }
    }

    private Task<bool> HasActiveParticipants(long id, CancellationToken ct) => db.Set<InitiativeApplication>().AnyAsync(app =>
        app.InitiativeId == id && (app.Status == "Pending" || app.Status == "Queued" ||
            app.Status == "Offered" || app.Status == "Accepted" || app.Status == "Suspended"), ct);

    private async Task<InitiativeView?> LockOwned(Guid id, long actor, CancellationToken ct)
    {
        var row = await InitiativeTerms.Lock(db, id)
            .SingleOrDefaultAsync(item => InstitutionAccess.VerifiedInstitutions(db, actor).Any(org => org.Id == item.InstitutionId), ct);
        if (row is null) return null;
        var org = await db.Set<Organization>().SingleAsync(item => item.Id == row.InstitutionId, ct);
        var revision = await db.Set<InitiativeRevision>().AsNoTracking()
            .SingleOrDefaultAsync(item => item.Id == row.CurrentRevisionId && item.InitiativeId == row.Id, ct);
        return new InitiativeView { Initiative = row, Owner = org, Revision = revision };
    }

    private void AddAudit(Initiative row, long actor, string action, string? before, string? reason, DateTime now) =>
        db.Add(new AuditEvent
        {
            ActorPersonId = actor, ActorCapacity = "Representative", ResourceKind = "institution.Initiative",
            ResourceId = row.Id, Action = action, BeforeStatus = before, AfterStatus = row.Status,
            Reason = reason, AtUtc = now, CreatedAtUtc = now
        });

    private static string Version(Initiative row) => Convert.ToBase64String(row.RowVersion);
    private static bool SameText(string? first, string? second) => (first?.Trim() ?? "") == (second?.Trim() ?? "");

    private Task<Dictionary<Guid, Session>> BuilderSessions(long initiativeId, CancellationToken ct) =>
        InitiativeSessions.Rows(db).AsNoTracking().Where(session => session.InitiativeId == initiativeId)
            .ToDictionaryAsync(session => session.PublicId, ct);

    private sealed record LinkedActivity(Guid Id, string Title, string Status);
    private sealed record SessionListItem(Guid Id, string Title, string Status, string Mode, DateTime? StartsAtUtc,
        DateTime? EndsAtUtc, string TimeZoneId, string? Venue);

    private Task<List<LinkedActivity>> LinkedActivities(InitiativeView row, bool owner, CancellationToken ct) =>
        (from activity in db.Set<Experience>().AsNoTracking()
         join terms in db.Set<ExperienceRevision>() on activity.CurrentRevisionId equals (long?)terms.Id
         where activity.InitiativeId == row.Initiative.Id && activity.OrganizationId == row.Owner.Id &&
             (owner || activity.Status == "Published")
         orderby terms.StartsAtUtc
         select new LinkedActivity(activity.PublicId, terms.Title, activity.Status)).ToListAsync(ct);
    private object OwnerView(InitiativeView row, InitiativeDraft? draft = null)
    {
        var now = PersonalRecords.Now(clock);
        return new
        {
            id = row.Initiative.PublicId, institutionId = row.Owner.PublicId, organizer = row.Owner.Name,
            row.Initiative.Status, row.Initiative.CancellationReason, version = Version(row.Initiative), revision = row.Revision?.RevisionNo,
            stage = row.Initiative.DraftLastSavedStage ?? 0,
            savedAt = row.Initiative.DraftUpdatedAtUtc is { } saved ? DateTime.SpecifyKind(saved, DateTimeKind.Utc) : (DateTime?)null,
            title = row.Revision?.Title, registration = Registration(row, now),
            row.Accepted, row.Suspended, row.Pending, row.Queued,
            discoverable = (row.Initiative.Status is "Published" or "RegistrationClosed") && row.Revision?.EndsAtUtc > now,
            draft = draft ?? InitiativeTerms.Read(row.Revision?.PublishedSnapshotJson ?? row.Initiative.DraftJson)
        };
    }

    private static string Registration(InitiativeView row, DateTime now)
    {
        if (row.Initiative.Status == "Draft") return "NotPublished";
        if (row.Initiative.Status != "Published" || row.Revision is null ||
            row.Revision.EndsAtUtc <= now || row.Revision.ApplicationClosesAtUtc <= now) return "Closed";
        return row.Revision.ApplicationOpensAtUtc > now ? "Upcoming" : "InWindow";
    }

    private static object ExploreView(InitiativeView row, DateTime now, bool historical = false, List<LinkedActivity>? activities = null)
    {
        var revision = row.Revision!;
        var draft = InitiativeTerms.Read(revision.PublishedSnapshotJson);
        var registration = historical ? "Closed" : Registration(row, now);
        return new
        {
            id = row.Initiative.PublicId, institutionId = row.Owner.PublicId, organizer = row.Owner.Name,
            city = revision.CoverageCode, row.Initiative.Status, revision.RevisionNo,
            revision.Title, revision.Summary, topic = revision.TopicCode, revision.ParticipationMode,
            revision.Capacity, seatsLeft = historical ? (int?)null : Math.Max(0, revision.Capacity - row.Accepted - row.Suspended - row.Offered),
            revision.WaitlistEnabled, applicationFormAvailable = revision.RegistrationFormVersionId == null &&
                !string.IsNullOrWhiteSpace(draft?.Consent),
            audience = revision.AudienceCode, timezone = revision.TimeZoneId,
            start = LocalDate(revision.StartsAtUtc, revision.TimeZoneId),
            end = LocalDate(revision.EndsAtUtc, revision.TimeZoneId, endOfDay: true),
            registrationOpen = revision.ApplicationOpensAtUtc.HasValue
                ? LocalDate(revision.ApplicationOpensAtUtc.Value, revision.TimeZoneId) : null,
            registrationClose = revision.ApplicationClosesAtUtc.HasValue
                ? LocalDate(revision.ApplicationClosesAtUtc.Value, revision.TimeZoneId, endOfDay: true) : null,
            registration, historical, activities, draft?.MinAge, draft?.MaxAge, draft?.Requirements, draft?.Country,
            draft?.CountryOther, draft?.Objective, draft?.Description, draft?.Consent, draft?.Withdrawal,
            cover = draft?.DraftError() is null ? draft?.Cover : null,
            completion = draft?.Policies?.Completion,
            components = draft?.Components?.Where(item => item is { Planned: false, Publish: true } &&
                item.Type is not ("Session" or "Outdoor Activity"))
                .Select(item => new { item!.Title, item.Type, item.Description, item.Date, item.Time, item.EndTime, item.Format })
        };
    }

    private static string LocalDate(DateTime utc, string timezone, bool endOfDay = false)
    {
        TimeZoneInfo zone;
        try { zone = TimeZoneInfo.FindSystemTimeZoneById(timezone); }
        catch (TimeZoneNotFoundException) { zone = TimeZoneInfo.Utc; }
        var local = TimeZoneInfo.ConvertTimeFromUtc(utc, zone);
        return (endOfDay && local.TimeOfDay == TimeSpan.Zero ? local.AddDays(-1) : local)
            .ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
    }
}
