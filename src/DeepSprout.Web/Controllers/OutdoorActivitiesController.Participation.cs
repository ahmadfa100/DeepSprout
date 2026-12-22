using System.ComponentModel.DataAnnotations;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.OutdoorActivityTerms;

namespace DeepSprout.Web.Controllers;

public sealed partial class OutdoorActivitiesController
{
    public sealed record BookingInput(Guid RequestId, [Range(1, int.MaxValue)] int Revision,
        [Required] string Mode, int? Age, bool Eligibility, bool Consent, bool JoinWaitingList, bool PriceAcknowledged);

    [AllowAnonymous]
    [HttpGet("discover")]
    public async Task<IActionResult> Discover(CancellationToken ct)
    {
        var now = PersonalRecords.Now(clock);
        var rows = await Activities(now).Where(row => row.Organization.Status == "Verified" &&
            row.Activity.Status == "Published" && row.Terms != null && row.Terms.EndsAtUtc > now)
            .OrderBy(row => row.Terms!.StartsAtUtc).ThenBy(row => row.Activity.Id).ToListAsync(ct);
        return Ok(rows.Select(row => ActivityView(row, now)));
    }

    [AllowAnonymous]
    [HttpGet("discover/{id:guid}")]
    public async Task<IActionResult> Details(Guid id, CancellationToken ct)
    {
        var actor = await Participant(ct);
        var now = PersonalRecords.Now(clock);
        var row = await Activities(now).SingleOrDefaultAsync(item => item.Activity.PublicId == id && item.Terms != null &&
            (item.Activity.Status == "Published" && item.Organization.Status == "Verified" ||
                actor != null && db.Set<ExperienceBooking>().Any(booking =>
                    booking.ExperienceId == item.Activity.Id && booking.PersonId == actor)), ct);
        if (row is null) return NotFound();
        var personal = actor is null ? [] : await PersonalBookings(actor.Value)
            .Where(item => item.Activity.Id == row.Activity.Id).OrderByDescending(item => item.Booking.Id).ToListAsync(ct);
        return Ok(new { activity = ActivityView(row, now), bookings = personal.Select(item => PersonalView(item, now)),
            canParticipate = actor != null });
    }

    [HttpGet("mine")]
    public async Task<IActionResult> Mine(CancellationToken ct)
    {
        if (await Participant(ct) is not { } actor) return Forbid();
        var now = PersonalRecords.Now(clock);
        var personal = await PersonalBookings(actor).OrderByDescending(row => row.Booking.Id).ToListAsync(ct);
        var notices = await (from notice in db.Set<Notification>().AsNoTracking()
            join booking in db.Set<ExperienceBooking>() on notice.ResourceId equals (long?)booking.Id
            join activity in db.Set<Experience>() on booking.ExperienceId equals activity.Id
            join revision in db.Set<ExperienceRevision>() on booking.RevisionId equals revision.Id
            where notice.RecipientPersonId == actor && booking.PersonId == actor &&
                notice.ResourceKind == OutdoorActivityBookings.BookingKind &&
                (notice.Status == "Ready" || notice.Status == "Read")
            orderby notice.Id descending
            select new { notice.TemplateCode, notice.CreatedAtUtc, activityId = activity.PublicId,
                bookingId = booking.PublicId, title = revision.Title }).Take(20).ToListAsync(ct);
        return Ok(new { bookings = personal.Select(row => new
        {
            activityId = row.Activity.PublicId, row.Organization.Name, row.Pinned.Title, activityStatus = row.Activity.Status,
            booking = PersonalView(row, now)
        }), notices = notices.Select(notice => new { notice.TemplateCode, createdAtUtc = Utc(notice.CreatedAtUtc),
            notice.activityId, notice.bookingId, notice.title }) });
    }

    [HttpPost("{id:guid}/bookings")]
    public async Task<IActionResult> Book(Guid id, BookingInput input, CancellationToken ct)
    {
        var personId = await PersonalRecords.PersonId(db, User, ct);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var activity = await bookings.Lock(id).SingleOrDefaultAsync(ct);
        if (await ActiveParticipant(personId, ct) is not { } actor) return Forbid();
        if (activity is null || await CurrentRevision(activity, ct) is not { } terms) return NotFound();
        var now = PersonalRecords.Now(clock);
        var details = Read(terms.PublishedSnapshotJson);
        var verified = await IsVerified(activity, ct);
        if (activity.Status != "Published" || !verified)
            return Conflict("This activity is unavailable for booking.");
        if (input.RequestId == Guid.Empty) return BadRequest("Reload the activity before booking.");
        var prior = await db.Set<ExperienceBooking>().SingleOrDefaultAsync(row => row.PublicId == input.RequestId, ct);
        if (prior != null && (prior.PersonId != actor || prior.ExperienceId != activity.Id))
            return Conflict("Reload the activity before booking.");
        await bookings.ExpireAndReoffer(activity, terms, now, ct);
        prior ??= await bookings.Active(activity.Id).SingleOrDefaultAsync(row => row.PersonId == actor, ct);
        if (prior != null)
        {
            await transaction.CommitAsync(ct);
            return Ok(new { id = prior.PublicId, prior.Status });
        }
        if (!InWindow(terms, now) || !SupportsBooking(terms, details))
            return Conflict("Booking is unavailable under the current activity terms or deadline.");
        if (input.Revision != terms.RevisionNo) return Conflict("The activity terms changed. Reload and read them before booking.");
        if (!input.Consent || !input.Eligibility || terms.CostKind == "Paid" && !input.PriceAcknowledged)
            return BadRequest("Acknowledge the current eligibility, consent and any price disclosure.");
        var ageRequired = terms.MinAge > 0 || terms.MaxAge != null;
        if (ageRequired && (input.Age is null or < 1 or > 120 ||
            input.Age < terms.MinAge || input.Age > terms.MaxAge))
            return BadRequest("Enter an age within this activity’s published eligibility range.");
        if (!Modes(details).Contains(input.Mode)) return BadRequest("Choose a supported participation mode.");
        var occupied = await bookings.Active(activity.Id).CountAsync(row =>
            row.Status == "Confirmed" || row.Status == "Offered", ct);
        var full = occupied >= terms.Capacity;
        if (full && (!terms.WaitlistEnabled || !input.JoinWaitingList))
        {
            await transaction.CommitAsync(ct);
            return Conflict(terms.WaitlistEnabled ? "The last place was taken. You can now join the waiting list." : "This activity is full.");
        }
        if (!full && input.JoinWaitingList)
        {
            await transaction.CommitAsync(ct);
            return Conflict("A place is now available. Reload and choose Book a place.");
        }
        var status = full ? "Queued" : "Confirmed";
        // The organizer's plan limit on confirmed bookings (only while enforcement is on). Waiting-list places are not counted.
        if (status == "Confirmed" && await entitlements.BookingBlocked(activity.OrganizationId, ct) is { } planLimit)
            return Entitlements.Limit(this, planLimit, "growth");
        // A confirmed place commits the participant to every live session of the activity.
        if (status == "Confirmed")
            foreach (var slot in await OutdoorActivitySchedule.Sessions(db, activity.Id).AsNoTracking()
                .Where(row => row.Status == "Published").ToListAsync(ct))
                if (await SessionTeam.ScheduleConflict(db, actor, slot, ct) is { } clash)
                    return Conflict($"“{slot.Title}” overlaps “{clash}”, which is already in your schedule.");
        var booking = new ExperienceBooking
        {
            PublicId = input.RequestId, ExperienceId = activity.Id, PersonId = actor, RevisionId = terms.Id,
            Status = status, Mode = input.Mode, ConsentAtUtc = now, BookedAtUtc = now, CreatedAtUtc = now,
            QueuedAtUtc = full ? now : null, ConfirmedAtUtc = full ? null : now
        };
        db.Add(booking);
        try { await db.SaveChangesAsync(ct); }
        catch (DbUpdateException error) when (error.InnerException is SqlException { Number: 2601 or 2627 })
        {
            return Conflict("This booking request is already in use. Reload and try again.");
        }
        bookings.Change(booking, status, actor, "Individual", now, selfReportedAge: ageRequired ? input.Age : null,
            created: true, priceAcknowledged: terms.CostKind == "Paid" ? input.PriceAcknowledged : null);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(new { id = booking.PublicId, booking.Status });
    }

    [HttpPost("{id:guid}/bookings/{bookingId:guid}/{decision}")]
    public async Task<IActionResult> Respond(Guid id, Guid bookingId, string decision, CancellationToken ct)
    {
        if (decision is not ("accept" or "decline" or "cancel")) return NotFound();
        var personId = await PersonalRecords.PersonId(db, User, ct);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var activity = await bookings.Lock(id).SingleOrDefaultAsync(ct);
        if (await ActiveParticipant(personId, ct) is not { } actor) return Forbid();
        if (activity is null || await CurrentRevision(activity, ct) is not { } terms) return NotFound();
        var booking = await db.Set<ExperienceBooking>().SingleOrDefaultAsync(row => row.PublicId == bookingId &&
            row.ExperienceId == activity.Id && row.PersonId == actor, ct);
        if (booking is null) return NotFound();
        var pinned = await db.Set<ExperienceRevision>().SingleAsync(row => row.Id == booking.RevisionId &&
            row.ExperienceId == activity.Id, ct);
        var now = PersonalRecords.Now(clock);
        var details = Read(terms.PublishedSnapshotJson);
        var verified = await IsVerified(activity, ct);
        await bookings.ExpireAndReoffer(activity, terms, now, ct, reoffer: false);
        var before = booking.Status;
        if (decision == "accept" && before == "Offered" && booking.OfferExpiresAtUtc > now &&
            activity.Status == "Published" && verified && InWindow(terms, now) && SupportsBooking(terms, details) &&
            pinned.ConsentNoticeVersion == terms.ConsentNoticeVersion)
        {
            if (await entitlements.BookingBlocked(activity.OrganizationId, ct) is { } planLimit)
                return Entitlements.Limit(this, planLimit, "growth");
            booking.OfferRespondedAtUtc = now;
            booking.ConfirmedAtUtc = now;
            bookings.Change(booking, "Confirmed", actor, "Individual", now);
        }
        else if (decision == "decline" && before == "Offered" && booking.OfferExpiresAtUtc > now)
        {
            booking.OfferRespondedAtUtc = now;
            bookings.Change(booking, "OfferDeclined", actor, "Individual", now);
        }
        else if (decision == "cancel" && OutdoorActivityBookings.ActiveStatuses.Contains(before) &&
            (before != "Confirmed" || (activity.Status is "Published" or "Suspended") &&
                CanCancel(pinned, Read(pinned.PublishedSnapshotJson), now) && !await bookings.HasRecordedEvidence(booking.Id, ct)))
            bookings.Cancel(booking, actor, "Individual", "Cancelled by the participant.", now);
        else
        {
            await bookings.ExpireAndReoffer(activity, terms, now, ct);
            await transaction.CommitAsync(ct);
            return Conflict(before == "OfferExpired" ? "This seat offer has expired." : "This action is unavailable for the current booking.");
        }
        await db.SaveChangesAsync(ct);
        await bookings.ExpireAndReoffer(activity, terms, now, ct);
        await transaction.CommitAsync(ct);
        return Ok(new { id = booking.PublicId, booking.Status });
    }

    private async Task<long?> Participant(CancellationToken ct) =>
        await ActiveParticipant(await PersonalRecords.PersonId(db, User, ct), ct);

    private async Task<long?> ActiveParticipant(long? personId, CancellationToken ct) =>
        personId != null && await bookings.EligiblePeople().AnyAsync(person => person.Id == personId, ct) ? personId : null;

    private Task<bool> IsVerified(Experience activity, CancellationToken ct) =>
        db.Set<Organization>().AnyAsync(org => org.Id == activity.OrganizationId && org.Kind == "Institution" &&
            org.Status == "Verified", ct);

    private sealed class ActivityRow
    {
        public Experience Activity { get; init; } = null!;
        public Organization Organization { get; init; } = null!;
        public ExperienceRevision? Terms { get; init; }
        public Guid? InitiativeId { get; init; }
        public int Confirmed { get; init; }
        public int Held { get; init; }
        public int Queued { get; init; }
    }

    private IQueryable<ActivityRow> Activities(DateTime now) =>
        from activity in db.Set<Experience>().AsNoTracking()
        join org in db.Set<Organization>() on activity.OrganizationId equals org.Id
        join revision in db.Set<ExperienceRevision>()
            on new { Id = activity.CurrentRevisionId, ExperienceId = activity.Id }
            equals new { Id = (long?)revision.Id, revision.ExperienceId } into revisions
        from terms in revisions.DefaultIfEmpty()
        where org.Kind == "Institution"
        select new ActivityRow
        {
            Activity = activity, Organization = org, Terms = terms,
            InitiativeId = db.Set<Initiative>().Where(row => row.Id == activity.InitiativeId &&
                row.InstitutionId == activity.OrganizationId && (row.Status == "Published" || row.Status == "RegistrationClosed"))
                .Select(row => (Guid?)row.PublicId).SingleOrDefault(),
            Confirmed = db.Set<ExperienceBooking>().Count(row => row.ExperienceId == activity.Id && row.Status == "Confirmed"),
            Held = db.Set<ExperienceBooking>().Count(row => row.ExperienceId == activity.Id && row.Status == "Offered" &&
                row.OfferExpiresAtUtc > now),
            Queued = db.Set<ExperienceBooking>().Count(row => row.ExperienceId == activity.Id && row.Status == "Queued")
        };

    private static object ActivityView(ActivityRow row, DateTime now, bool owned = false)
    {
        var activity = row.Activity;
        var org = row.Organization;
        var terms = row.Terms;
        var draft = owned ? Read(activity.DraftJson) : null;
        var details = Read(terms?.PublishedSnapshotJson);
        var remaining = Math.Max(0, (terms?.Capacity ?? 0) - row.Confirmed - row.Held);
        var available = terms?.WaitlistEnabled == true ? Math.Max(0, remaining - row.Queued) : remaining;
        var window = activity.Status != "Published" || org.Status != "Verified" || terms is null ? activity.Status :
            now >= Deadline(terms) ? "Closed" : terms.BookingOpensAtUtc > now ? "Upcoming" :
            !SupportsBooking(terms, details) ? "Unavailable" : available > 0 ? "Open" :
            terms.WaitlistEnabled ? "Waiting list" : "Full";
        return new
        {
            id = activity.PublicId, institutionId = org.PublicId, organizer = org.Name, row.InitiativeId, activity.Status,
            verified = org.Status == "Verified",
            kind = details?.Kind ?? draft?.Kind ?? activity.Kind, window, remaining = owned ? remaining : available,
            confirmed = owned ? row.Confirmed : (int?)null, held = owned ? row.Held : (int?)null, queued = owned ? row.Queued : (int?)null,
            title = terms?.Title ?? draft?.Title, venue = terms?.Venue ?? draft?.Venue, city = terms?.City ?? draft?.City,
            revision = terms?.RevisionNo, terms?.Capacity, terms?.WaitlistEnabled, terms?.MinAge, terms?.MaxAge,
            startsAtUtc = Utc(terms?.StartsAtUtc), endsAtUtc = Utc(terms?.EndsAtUtc),
            bookingOpensAtUtc = Utc(terms?.BookingOpensAtUtc), bookingClosesAtUtc = Utc(terms?.BookingClosesAtUtc),
            terms?.TimeZoneId, terms?.CostKind, terms?.Price, terms?.Currency, terms?.AudienceCode,
            terms?.CancellationPolicyRef,
            details = !owned && details is not null ? details with { ParticipantForm = null } : details,
            draft, modes = Modes(details), activity.CancellationReason,
            stage = owned ? activity.DraftLastSavedStage : null, savedAt = owned ? Utc(activity.DraftUpdatedAtUtc) : null,
            version = owned ? Version(activity) : null,
            canEdit = owned && (activity.Status == "Draft" || activity.Status == "Published" && terms?.StartsAtUtc > now &&
                Kinds.Contains(details?.Kind) && terms.ParticipantFormVersionId == null),
            canClose = owned && (window is "Open" or "Waiting list" or "Full"),
            canCancel = owned && (activity.Status == "Draft" || activity.Status == "Published" && terms?.EndsAtUtc > now)
        };
    }

    private static string[] Modes(OutdoorActivityDraft? details)
    {
        if (details?.Sessions is not { Length: > 0 }) return ["InPerson"];
        var inPersonOnly = details.Sessions.Any(row => row?.Format == "In-person");
        var onlineOnly = details.Sessions.Any(row => row?.Format == "Online");
        if (inPersonOnly && onlineOnly) return ["Hybrid"];
        if (inPersonOnly) return ["InPerson"];
        if (onlineOnly) return ["Online"];
        return ["InPerson", "Online"];
    }

    private sealed class PersonalRow
    {
        public Experience Activity { get; init; } = null!;
        public Organization Organization { get; init; } = null!;
        public ExperienceBooking Booking { get; init; } = null!;
        public ExperienceRevision Pinned { get; init; } = null!;
        public ExperienceRevision Current { get; init; } = null!;
        public bool CanChange { get; init; }
    }

    private IQueryable<PersonalRow> PersonalBookings(long actor) =>
        from booking in db.Set<ExperienceBooking>().AsNoTracking()
        join activity in db.Set<Experience>() on booking.ExperienceId equals activity.Id
        join org in db.Set<Organization>() on activity.OrganizationId equals org.Id
        join pinned in db.Set<ExperienceRevision>()
            on new { Id = booking.RevisionId, booking.ExperienceId } equals new { pinned.Id, pinned.ExperienceId }
        join terms in db.Set<ExperienceRevision>() on activity.CurrentRevisionId equals (long?)terms.Id
        where booking.PersonId == actor && org.Kind == "Institution" && terms.ExperienceId == activity.Id
        select new PersonalRow
        {
            Activity = activity, Organization = org, Booking = booking, Pinned = pinned, Current = terms,
            CanChange = (activity.Status == "Published" || activity.Status == "Suspended") &&
                !db.Set<Attendance>().Any(row => row.BookingId == booking.Id) &&
                !db.Set<Completion>().Any(row => row.BookingId == booking.Id)
        };

    private static object PersonalView(PersonalRow row, DateTime now) =>
        BookingView(row.Booking, row.Pinned, now,
            OutdoorActivityBookings.ActiveStatuses.Contains(row.Booking.Status) &&
                (row.Booking.Status != "Confirmed" || row.CanChange && CanCancel(row.Pinned, Read(row.Pinned.PublishedSnapshotJson), now)),
            row.Activity.Status == "Published" && row.Organization.Status == "Verified" && InWindow(row.Current, now) &&
                row.Current.ConsentNoticeVersion == row.Pinned.ConsentNoticeVersion &&
                SupportsBooking(row.Current, Read(row.Current.PublishedSnapshotJson)));

    private static DateTime? Utc(DateTime? value) => value is { } time ? DateTime.SpecifyKind(time, DateTimeKind.Utc) : null;

    private static object BookingView(ExperienceBooking row, ExperienceRevision pinned, DateTime now,
        bool canCancel, bool canAccept, bool canManage = false)
    {
        var status = row.Status == "Offered" && !(row.OfferExpiresAtUtc > now) ? "OfferExpired" : row.Status;
        return new
        {
            id = row.PublicId, status, row.Mode, bookedAtUtc = Utc(row.BookedAtUtc), queuedAtUtc = Utc(row.QueuedAtUtc),
            offeredAtUtc = Utc(row.OfferedAtUtc), offerExpiresAtUtc = Utc(row.OfferExpiresAtUtc),
            offerRespondedAtUtc = Utc(row.OfferRespondedAtUtc), confirmedAtUtc = Utc(row.ConfirmedAtUtc),
            cancelledAtUtc = Utc(row.CancelledAtUtc), row.CancelReason,
            pinned.RevisionNo, consentAtUtc = Utc(row.ConsentAtUtc), consent = Read(pinned.PublishedSnapshotJson)?.Consent,
            pinned.CostKind, pinned.Price, pinned.Currency, pinned.CancellationPolicyRef,
            canCancel = canCancel && status != "OfferExpired",
            canAccept = canAccept && status == "Offered", canDecline = status == "Offered",
            canManage = canManage && status != "OfferExpired"
        };
    }
}
