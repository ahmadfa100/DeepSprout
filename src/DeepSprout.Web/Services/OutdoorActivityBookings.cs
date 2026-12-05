using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.OutdoorActivityTerms;

namespace DeepSprout.Web.Services;

public sealed class OutdoorActivityBookings(DeepSproutV5DbContext db, TimeProvider clock)
{
    internal const string ActivityKind = "provider.Experience";
    internal const string BookingKind = "provider.ExperienceBooking";
    internal static readonly string[] ActiveStatuses = ["Pending", "Queued", "Offered", "Confirmed"];

    // Publication, booking, cancellation and the expiry worker share this transaction lock.
    internal IQueryable<Experience> Lock(Guid id) => db.Set<Experience>().FromSqlInterpolated(
        $"SELECT * FROM [provider].[Experience] WITH (UPDLOCK, HOLDLOCK) WHERE [PublicId] = {id}");

    internal IQueryable<Person> EligiblePeople() => db.Set<Person>().Where(person =>
        person.Status == "Active" && person.IndividualEnabledAtUtc != null &&
        db.Set<ApplicationUser>().Any(user => user.PersonId == person.Id));

    internal IQueryable<ExperienceBooking> Active(long activityId) => db.Set<ExperienceBooking>().Where(row =>
        row.ExperienceId == activityId && ActiveStatuses.Contains(row.Status));

    internal async Task ExpireAndReoffer(Experience activity, ExperienceRevision terms, DateTime now, CancellationToken ct,
        bool reoffer = true)
    {
        var activeRows = Active(activity.Id);
        var active = await activeRows.OrderBy(row => row.QueuedAtUtc).ThenBy(row => row.Id).ToListAsync(ct);
        var waiting = active.Where(row => row.Status is "Queued" or "Offered").ToList();
        var eligible = waiting.Count == 0 ? [] : (await EligiblePeople().Where(person => activeRows
            .Any(row => row.PersonId == person.Id && (row.Status == "Queued" || row.Status == "Offered")))
            .Select(person => person.Id).ToListAsync(ct)).ToHashSet();
        foreach (var booking in waiting)
        {
            if (booking.Status == "Offered" && (booking.OfferExpiresAtUtc is null || booking.OfferExpiresAtUtc <= now))
            {
                booking.OfferRespondedAtUtc = now;
                Change(booking, "OfferExpired", null, "System", now);
            }
            else if (!eligible.Contains(booking.PersonId))
                Cancel(booking, null, "System", "The participant account is no longer eligible.", now);
            else if (booking.Status == "Queued" && now >= Deadline(terms))
                Cancel(booking, null, "System", "The activity’s booking window closed.", now);
        }

        if (reoffer && waiting.Any(row => row.Status == "Queued") && activity.Status == "Published" &&
            terms.WaitlistEnabled && InWindow(terms, now) &&
            SupportsBooking(terms, Read(terms.PublishedSnapshotJson)) &&
            await db.Set<Organization>().AnyAsync(org => org.Id == activity.OrganizationId &&
                org.Kind == "Institution" && org.Status == "Verified", ct))
        {
            var free = terms.Capacity - active.Count(row => row.Status is "Confirmed" or "Offered");
            var end = now.AddHours(terms.OfferHoldHours is > 0 ? terms.OfferHoldHours.Value : 24);
            var revisions = await db.Set<ExperienceRevision>().Where(row => row.ExperienceId == activity.Id &&
                row.ConsentNoticeVersion == terms.ConsentNoticeVersion).Select(row => row.Id).ToListAsync(ct);
            foreach (var booking in waiting.Where(row => row.Status == "Queued" && revisions.Contains(row.RevisionId))
                .Take(Math.Max(free, 0)))
            {
                booking.OfferedAtUtc = now;
                booking.OfferExpiresAtUtc = end < Deadline(terms) ? end : Deadline(terms);
                Change(booking, "Offered", null, "System", now);
            }
        }
        await db.SaveChangesAsync(ct);
    }

    internal async Task Sweep(CancellationToken ct)
    {
        var now = PersonalRecords.Now(clock);
        var due = await (from booking in db.Set<ExperienceBooking>()
                         join activity in db.Set<Experience>() on booking.ExperienceId equals activity.Id
                         join terms in db.Set<ExperienceRevision>() on activity.CurrentRevisionId equals (long?)terms.Id
                         where terms.ExperienceId == activity.Id &&
                             (booking.Status == "Offered" && (booking.OfferExpiresAtUtc == null || booking.OfferExpiresAtUtc <= now) ||
                              booking.Status == "Queued" && (terms.StartsAtUtc <= now || terms.BookingClosesAtUtc <= now))
                         select activity.PublicId).Distinct().ToListAsync(ct);
        foreach (var id in due)
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            var activity = await Lock(id).SingleOrDefaultAsync(ct);
            if (activity?.CurrentRevisionId is { } revisionId &&
                await db.Set<ExperienceRevision>().SingleOrDefaultAsync(row => row.Id == revisionId &&
                    row.ExperienceId == activity.Id, ct) is { } terms)
                await ExpireAndReoffer(activity, terms, PersonalRecords.Now(clock), ct);
            await transaction.CommitAsync(ct);
            db.ChangeTracker.Clear();
        }
    }

    internal async Task<bool> HasRecordedEvidence(long bookingId, CancellationToken ct) =>
        await db.Set<Attendance>().AnyAsync(row => row.BookingId == bookingId, ct) ||
        await db.Set<Completion>().AnyAsync(row => row.BookingId == bookingId, ct);

    internal void Cancel(ExperienceBooking booking, long? actor, string capacity, string reason, DateTime now)
    {
        booking.CancelledAtUtc = now;
        booking.CancelReason = reason;
        if (booking.Status == "Offered") booking.OfferRespondedAtUtc = now;
        Change(booking, "Cancelled", actor, capacity, now, reason);
    }

    internal void Change(ExperienceBooking booking, string status, long? actor, string capacity,
        DateTime now, string? reason = null, int? selfReportedAge = null, bool created = false,
        bool? priceAcknowledged = null)
    {
        var before = created ? null : booking.Status;
        booking.Status = status;
        db.Add(new AuditEvent
        {
            ActorPersonId = actor, ActorCapacity = capacity, ResourceKind = BookingKind, ResourceId = booking.Id,
            Action = status, BeforeStatus = before, AfterStatus = status, Reason = reason,
            DetailJson = JsonSerializer.Serialize(new
            {
                booking.PublicId, booking.ExperienceId, booking.RevisionId, booking.QueuedAtUtc,
                booking.OfferedAtUtc, booking.OfferExpiresAtUtc, booking.OfferRespondedAtUtc, selfReportedAge,
                eligibilityAcknowledged = created ? true : (bool?)null, booking.ConsentAtUtc, priceAcknowledged
            }, Json),
            AtUtc = now, CreatedAtUtc = now
        });
        Notice(booking, status, now);
    }

    internal void Notice(ExperienceBooking booking, string status, DateTime now, Guid? eventId = null)
    {
        if (status is "Confirmed" or "Offered" or "Cancelled" or "ActivityRevised")
            OperationalNotifications.Publish(db, booking.PersonId, BookingKind, booking.Id, "OutdoorActivity." + status, now, eventId);
        else InAppNotifications.Add(db, booking.PersonId, BookingKind, booking.Id, "OutdoorActivity." + status, now, eventId);
    }
}

internal sealed class OutdoorActivityOfferWorker(IServiceScopeFactory scopes, TimeProvider clock,
    ILogger<OutdoorActivityOfferWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15), clock);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                await scope.ServiceProvider.GetRequiredService<OutdoorActivityBookings>().Sweep(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception error) { logger.LogError(error, "Outdoor Activity seat offers could not be processed."); }
        }
    }
}
