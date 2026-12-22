using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.OutdoorActivityTerms;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/outdoor-activities")]
public sealed partial class OutdoorActivitiesController(DeepSproutV5DbContext db, OutdoorActivityBookings bookings,
    TimeProvider clock, Entitlements entitlements) : ControllerBase
{
    public sealed record DraftInput([Required] OutdoorActivityDraft Draft, [Range(0, 6)] int Stage, string? Version);
    public sealed record DecisionInput([Required] string Version, [MaxLength(800)] string? Reason, bool OrganizerResponsibilityConfirmed = false);

    [HttpGet("owned/{institutionId:guid}")]
    [HttpGet("owned/{institutionId:guid}/{id:guid}")]
    public async Task<IActionResult> Owned(Guid institutionId, Guid? id, [FromQuery] bool roster, CancellationToken ct)
    {
        if (await Representative(ct) is not { } actor) return Unauthorized();
        var org = await OwnedInstitution(actor, institutionId, ct);
        if (org is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        var rows = await Activities(now).Where(row => row.Activity.OrganizationId == org.Id &&
            (id == null || row.Activity.PublicId == id)).OrderByDescending(row => row.Activity.Id).ToListAsync(ct);
        if (id != null && rows.Count == 0) return NotFound();
        var people = roster || id != null ? await (from booking in db.Set<ExperienceBooking>().AsNoTracking()
            join activity in db.Set<Experience>() on booking.ExperienceId equals activity.Id
            join person in db.Set<Person>() on booking.PersonId equals person.Id
            join revision in db.Set<ExperienceRevision>() on booking.RevisionId equals revision.Id
            where activity.OrganizationId == org.Id && (id == null || activity.PublicId == id) && revision.ExperienceId == activity.Id
            orderby booking.Id
            select new { activityId = activity.PublicId, participant = person.DisplayName, booking, revision,
                canManage = activity.CurrentRevisionId != null && (activity.Status == "Published" || activity.Status == "Suspended") &&
                    OutdoorActivityBookings.ActiveStatuses.Contains(booking.Status) &&
                    !db.Set<Attendance>().Any(row => row.BookingId == booking.Id) &&
                    !db.Set<Completion>().Any(row => row.BookingId == booking.Id) }).ToListAsync(ct) : [];
        var history = id != null ? await (from audit in db.Set<AuditEvent>().AsNoTracking()
            join activity in db.Set<Experience>() on audit.ResourceId equals activity.Id
            join person in db.Set<Person>() on audit.ActorPersonId equals (long?)person.Id into actors
            from person in actors.DefaultIfEmpty()
            where activity.OrganizationId == org.Id && activity.PublicId == id &&
                audit.ResourceKind == OutdoorActivityBookings.ActivityKind
            orderby audit.Id descending
            select new { audit.Action, audit.BeforeStatus, audit.AfterStatus, audit.Reason, audit.AtUtc,
                actor = person == null ? null : person.DisplayName }).ToListAsync(ct) : [];
        return Ok(new
        {
            activities = rows.Select(row => ActivityView(row, now, owned: true)),
            bookings = people.Select(row => new { row.activityId, row.participant,
                booking = BookingView(row.booking, row.revision, now, false, false, row.canManage) }),
            history = history.Select(row => new { row.Action, row.BeforeStatus, row.AfterStatus, row.Reason,
                atUtc = Utc(row.AtUtc), row.actor })
        });
    }

    [HttpPut("owned/{institutionId:guid}/{id:guid}/draft")]
    [RequestSizeLimit(200_000)]
    public async Task<IActionResult> Save(Guid institutionId, Guid id, DraftInput input, CancellationToken ct)
    {
        if (await Representative(ct) is not { } actor) return Unauthorized();
        if (id == Guid.Empty || !Kinds.Contains(input.Draft.Kind)) return BadRequest("Choose a valid activity kind.");
        var snapshot = JsonSerializer.Serialize(input.Draft, Json);
        if (snapshot.Length > 80_000) return BadRequest("The activity draft is too long.");
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var activity = await bookings.Lock(id).SingleOrDefaultAsync(ct);
        var org = await OwnedInstitution(actor, institutionId, ct);
        if (org is null || activity != null && activity.OrganizationId != org.Id) return NotFound();
        var now = PersonalRecords.Now(clock);
        var kind = input.Draft.Kind == "Camp" ? "Camp" : "Experience";
        var created = activity is null;
        if (activity is null)
        {
            if (input.Version != null) return NotFound();
            activity = new Experience { PublicId = id, OrganizationId = org.Id, Kind = kind, Status = "Draft", CreatedAtUtc = now };
            db.Add(activity);
        }
        else
        {
            if (activity.Status is not ("Draft" or "Published")) return Conflict("This activity cannot be edited.");
            if (activity.DraftJson == snapshot && activity.DraftLastSavedStage == input.Stage)
                return Ok(new { id, version = Version(activity), savedAt = Utc(activity.DraftUpdatedAtUtc) });
            if (input.Version != Version(activity)) return Stale();
            var revision = await CurrentRevision(activity, ct);
            if (revision != null && (revision.StartsAtUtc <= now || revision.ParticipantFormVersionId != null ||
                Read(revision.PublishedSnapshotJson)?.Kind != input.Draft.Kind))
                return Conflict("This published activity or activity kind cannot be edited in this builder.");
            activity.Kind = kind;
        }
        activity.DraftJson = snapshot;
        activity.DraftLastSavedStage = (byte)input.Stage;
        activity.DraftUpdatedAtUtc = now;
        await db.SaveChangesAsync(ct);
        ActivityAudit(activity, actor, created ? "DraftCreated" : "DraftSaved", created ? null : activity.Status, null, now);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(new { id, version = Version(activity), savedAt = Utc(activity.DraftUpdatedAtUtc) });
    }

    [HttpPost("owned/{institutionId:guid}/{id:guid}/publish")]
    public async Task<IActionResult> Publish(Guid institutionId, Guid id, DecisionInput input, CancellationToken ct)
    {
        if (await Representative(ct) is not { } actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var activity = await LockOwned(actor, institutionId, id, ct);
        if (activity is null) return NotFound();
        if (input.Version != Version(activity)) return Stale();
        if (activity.Status is not ("Draft" or "Published") || Read(activity.DraftJson) is not { } draft)
            return Conflict("Save an editable draft before publishing.");
        // First publication only: the organization's plan limit on active outdoor activities. Revisions are never limited.
        if (activity.Status == "Draft" && await entitlements.OutdoorActivityBlocked(activity.OrganizationId, ct) is { } planLimit)
            return Entitlements.Limit(this, planLimit, "growth");
        var now = PersonalRecords.Now(clock);
        var terms = Validate(draft, now, out var error);
        if (terms is null) return BadRequest(error);
        if (!input.OrganizerResponsibilityConfirmed)
            return BadRequest("Confirm the Institution’s organizer responsibility before publishing.");
        var previous = await CurrentRevision(activity, ct);
        var reason = input.Reason?.Trim();
        var active = await bookings.Active(activity.Id).ToListAsync(ct);
        var occupied = active.Count(row => row.Status == "Confirmed" ||
            row.Status == "Offered" && row.OfferExpiresAtUtc > now);
        if (terms.Capacity < occupied) return Conflict("Capacity cannot be lower than confirmed places plus held offers.");
        var sameBookingTerms = false;
        if (previous != null)
        {
            if (previous.StartsAtUtc <= now || string.IsNullOrWhiteSpace(reason))
                return Conflict("A published activity can only be revised before it starts, with a change reason.");
            if (Read(previous.PublishedSnapshotJson) is { } previousDraft)
            {
                sameBookingTerms = JsonSerializer.Serialize(previousDraft with { Capacity = draft.Capacity }, Json) ==
                    terms.PublishedSnapshotJson;
                if (previousDraft.RegistrationClose == draft.RegistrationClose && Deadline(previous) <= now &&
                    Deadline(terms) > now)
                    terms.BookingClosesAtUtc = Deadline(previous);
            }
            if (!sameBookingTerms && active.Any(row => row.Status is "Queued" or "Pending" ||
                row.Status == "Offered" && row.OfferExpiresAtUtc > now))
                return Conflict("Only capacity can change while bookings are queued or seat offers are held.");
        }
        terms.ExperienceId = activity.Id;
        terms.RevisionNo = (previous?.RevisionNo ?? 0) + 1;
        terms.ConsentNoticeVersion = sameBookingTerms ? previous!.ConsentNoticeVersion : Guid.NewGuid().ToString("D");
        terms.PublishedByPersonId = actor;
        terms.PublishedAtUtc = now;
        terms.CreatedAtUtc = now;
        terms.ChangeReason = reason;
        db.Add(terms);
        await db.SaveChangesAsync(ct);
        var before = activity.Status;
        activity.CurrentRevisionId = terms.Id;
        activity.Status = "Published";
        activity.DraftJson = null;
        activity.DraftLastSavedStage = null;
        if (!await OutdoorActivitySchedule.Synchronize(db, activity, draft, Read(previous?.PublishedSnapshotJson), actor, now, ct))
            return Conflict("This schedule conflicts with existing session records. Keep original sessions with recorded attendance.");
        ActivityAudit(activity, actor, previous is null ? "Published" : "Revised", before, reason, now, organizerResponsibilityConfirmed: true);
        if (previous != null)
            foreach (var row in active.Where(row => row.Status == "Confirmed"))
                bookings.Notice(row, "ActivityRevised", now);
        await bookings.ExpireAndReoffer(activity, terms, now, ct);
        await transaction.CommitAsync(ct);
        return Ok(new { id, revision = terms.RevisionNo, bookingSupported = SupportsBooking(terms, draft) });
    }

    [HttpPost("owned/{institutionId:guid}/{id:guid}/close-bookings")]
    public async Task<IActionResult> CloseBookings(Guid institutionId, Guid id, DecisionInput input, CancellationToken ct)
    {
        if (await Representative(ct) is not { } actor) return Unauthorized();
        var reason = input.Reason?.Trim();
        if (string.IsNullOrEmpty(reason)) return BadRequest("Enter a reason for closing bookings.");
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var activity = await LockOwned(actor, institutionId, id, ct);
        if (activity is null) return NotFound();
        if (input.Version != Version(activity)) return Stale();
        var terms = await CurrentRevision(activity, ct);
        var now = PersonalRecords.Now(clock);
        var draft = Read(terms?.PublishedSnapshotJson);
        if (activity.Status != "Published" || terms is null || !InWindow(terms, now) || draft is null ||
            Validate(draft, now, out _) is not { } closed || !SupportsBooking(terms, draft))
            return Conflict("This activity has no open booking window.");
        closed.ExperienceId = activity.Id;
        closed.RevisionNo = terms.RevisionNo + 1;
        closed.BookingClosesAtUtc = now;
        closed.ConsentNoticeVersion = terms.ConsentNoticeVersion;
        closed.PublishedByPersonId = actor;
        closed.PublishedAtUtc = now;
        closed.CreatedAtUtc = now;
        closed.ChangeReason = reason;
        db.Add(closed);
        await db.SaveChangesAsync(ct);
        activity.CurrentRevisionId = closed.Id;
        ActivityAudit(activity, actor, "BookingsClosed", activity.Status, reason, now);
        await bookings.ExpireAndReoffer(activity, terms, now, ct, reoffer: false);
        foreach (var row in await bookings.Active(activity.Id).ToListAsync(ct))
        {
            if (row.Status == "Confirmed") bookings.Notice(row, "BookingsClosed", now);
            else bookings.Cancel(row, actor, "Representative", reason, now);
        }
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(new { id, revision = closed.RevisionNo });
    }

    [HttpPost("owned/{institutionId:guid}/{id:guid}/cancel")]
    public async Task<IActionResult> CancelActivity(Guid institutionId, Guid id, DecisionInput input, CancellationToken ct)
    {
        if (await Representative(ct) is not { } actor) return Unauthorized();
        var reason = input.Reason?.Trim();
        if (string.IsNullOrEmpty(reason)) return BadRequest("Enter a reason for the cancellation.");
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var activity = await LockOwned(actor, institutionId, id, ct);
        if (activity is null) return NotFound();
        if (input.Version != Version(activity)) return Stale();
        var terms = await CurrentRevision(activity, ct);
        var now = PersonalRecords.Now(clock);
        if (activity.Status is not ("Draft" or "Published") || terms?.EndsAtUtc <= now)
            return Conflict("This activity cannot be cancelled.");
        var active = bookings.Active(activity.Id);
        if (await db.Set<Attendance>().AnyAsync(row => active.Any(booking => booking.Id == row.BookingId), ct) ||
            await db.Set<Completion>().AnyAsync(row => active.Any(booking => booking.Id == row.BookingId), ct))
            return Conflict("This activity already has attendance or completion records.");
        var before = activity.Status;
        activity.Status = "Cancelled";
        activity.CancelledAtUtc = now;
        activity.CancellationReason = reason;
        foreach (var session in await OutdoorActivitySchedule.Sessions(db, activity.Id)
            .Where(row => row.Status == "Published" && row.EndsAtUtc > now).ToListAsync(ct))
        {
            session.Status = "Cancelled";
            session.CancelledAtUtc = now;
            session.CancelReason = reason;
            SessionTeam.Notify(db, session, "SessionHostCancelled", now);
        }
        foreach (var booking in await active.ToListAsync(ct)) bookings.Cancel(booking, actor, "Representative", reason, now);
        ActivityAudit(activity, actor, "Cancelled", before, reason, now);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(new { id, activity.Status });
    }

    public sealed record ReasonInput([Required, MaxLength(800)] string Reason);

    [HttpPost("owned/{institutionId:guid}/{id:guid}/bookings/{bookingId:guid}/cancel")]
    public async Task<IActionResult> CancelOwnedBooking(Guid institutionId, Guid id, Guid bookingId,
        ReasonInput input, CancellationToken ct)
    {
        if (await Representative(ct) is not { } actor) return Unauthorized();
        if (string.IsNullOrWhiteSpace(input.Reason)) return BadRequest("Enter a reason for the cancellation.");
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var activity = await LockOwned(actor, institutionId, id, ct);
        if (activity is null) return NotFound();
        var booking = await db.Set<ExperienceBooking>().SingleOrDefaultAsync(row =>
            row.PublicId == bookingId && row.ExperienceId == activity.Id, ct);
        if (booking is null) return NotFound();
        var terms = await CurrentRevision(activity, ct);
        var now = PersonalRecords.Now(clock);
        if (terms is null || activity.Status is not ("Published" or "Suspended") ||
            !OutdoorActivityBookings.ActiveStatuses.Contains(booking.Status) || await bookings.HasRecordedEvidence(booking.Id, ct))
            return Conflict("This booking cannot be cancelled.");
        await bookings.ExpireAndReoffer(activity, terms, now, ct, reoffer: false);
        if (!OutdoorActivityBookings.ActiveStatuses.Contains(booking.Status))
        {
            await bookings.ExpireAndReoffer(activity, terms, now, ct);
            await transaction.CommitAsync(ct);
            return Conflict("This booking is no longer active.");
        }
        bookings.Cancel(booking, actor, "Representative", input.Reason.Trim(), now);
        await db.SaveChangesAsync(ct);
        await bookings.ExpireAndReoffer(activity, terms, now, ct);
        await transaction.CommitAsync(ct);
        return Ok(new { id = bookingId, booking.Status });
    }

    private Task<long?> Representative(CancellationToken ct) => PersonalRecords.PersonId(db, User, ct);

    private Task<Organization?> OwnedInstitution(long actor, Guid institutionId, CancellationToken ct) =>
        InstitutionAccess.VerifiedInstitutions(db, actor).AsNoTracking().SingleOrDefaultAsync(org => org.PublicId == institutionId, ct);

    private async Task<Experience?> LockOwned(long actor, Guid institutionId, Guid id, CancellationToken ct)
    {
        var activity = await bookings.Lock(id).SingleOrDefaultAsync(ct);
        var org = await OwnedInstitution(actor, institutionId, ct);
        return activity?.OrganizationId == org?.Id && org != null ? activity : null;
    }

    private Task<ExperienceRevision?> CurrentRevision(Experience activity, CancellationToken ct) =>
        db.Set<ExperienceRevision>().SingleOrDefaultAsync(row => row.Id == activity.CurrentRevisionId &&
            row.ExperienceId == activity.Id, ct);

    private static string Version(Experience activity) => Convert.ToBase64String(activity.RowVersion);
    private ConflictObjectResult Stale() => Conflict("This activity changed. Reload it before saving.");

    private void ActivityAudit(Experience activity, long actor, string action, string? before, string? reason, DateTime now,
        bool? organizerResponsibilityConfirmed = null) =>
        db.Add(new AuditEvent
        {
            ActorPersonId = actor, ActorCapacity = "Representative", ResourceKind = OutdoorActivityBookings.ActivityKind,
            ResourceId = activity.Id, Action = action, BeforeStatus = before, AfterStatus = activity.Status,
            Reason = reason, AtUtc = now, CreatedAtUtc = now,
            DetailJson = JsonSerializer.Serialize(new { activity.PublicId, activity.CurrentRevisionId, organizerResponsibilityConfirmed }, Json)
        });
}
