using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// Initiative student seats and the waiting list. Accepted and Suspended admissions hold a seat, and so does a
// seat offer until it expires. When a seat is released the first queued applicant receives a timed offer
// (Queued -> Offered -> Accepted / OfferDeclined / OfferExpired). Callers hold the Initiative lock.
internal static class InitiativeSeats
{
    internal const string Resource = "institution.InitiativeApplication";
    internal const int MaxSeats = 135;

    internal static Task<int> Used(DeepSproutV5DbContext db, long initiativeId, DateTime now, CancellationToken ct) =>
        db.Set<InitiativeApplication>().CountAsync(item => item.InitiativeId == initiativeId &&
            (item.Status == "Accepted" || item.Status == "Suspended" ||
             item.Status == "Offered" && item.OfferExpiresAtUtc > now), ct);

    // Offers free seats to queued applicants in queue order. Manual-offer Initiatives (no hold hours) and
    // Initiatives without a waiting list keep the Representative's direct decisions.
    internal static async Task OfferNext(DeepSproutV5DbContext db, Initiative initiative, long? actor, string capacity,
        DateTime now, CancellationToken ct, Entitlements? entitlements = null)
    {
        if (initiative.Status is not ("Published" or "RegistrationClosed")) return;
        var terms = await db.Set<InitiativeRevision>().AsNoTracking()
            .SingleOrDefaultAsync(item => item.Id == initiative.CurrentRevisionId, ct);
        if (terms is null || !terms.WaitlistEnabled || terms.OfferHoldHours is not short hours || terms.EndsAtUtc <= now) return;
        var free = Math.Min(MaxSeats, (int)terms.Capacity) - await Used(db, initiative.Id, now, ct);
        if (free <= 0) return;
        var queue = await db.Set<InitiativeApplication>().Where(item => item.InitiativeId == initiative.Id && item.Status == "Queued")
            .OrderBy(item => item.QueuedAtUtc).ThenBy(item => item.Id).ToListAsync(ct);
        foreach (var application in queue)
        {
            if (free == 0) break;
            var eligible = await db.Set<Person>().AnyAsync(person => person.Id == application.PersonId &&
                person.Status == "Active" && (person.IndividualEnabledAtUtc != null || person.EmailVerifiedAtUtc != null), ct) &&
                !await db.Set<InitiativeApplication>().AnyAsync(item => item.PersonId == application.PersonId &&
                    (item.Status == "Accepted" || item.Status == "Suspended"), ct);
            if (!eligible) continue;
            // The organization's plan can stop further offers; the queue simply waits (only while enforcement is on).
            if (entitlements is not null && await entitlements.EnrollmentBlocked(initiative.InstitutionId, ct) is not null) break;
            application.Status = "Offered";
            application.OfferedAtUtc = now;
            application.OfferExpiresAtUtc = new[] { now.AddHours(hours), terms.EndsAtUtc }.Min();
            application.OfferRespondedAtUtc = null;
            Audit(db, application, actor, capacity, "offer", "Queued", $"A seat was released. The offer is held for {hours} hours.", now);
            InAppNotifications.Add(db, application.PersonId, Resource, application.Id, "initiative.application.decision", now, status: "Offered");
            free--;
            if (entitlements is not null) await db.SaveChangesAsync(ct);
        }
    }

    internal static void Audit(DeepSproutV5DbContext db, InitiativeApplication application, long? actor, string capacity,
        string action, string? before, string? reason, DateTime now) => db.Add(new AuditEvent
    {
        ActorPersonId = actor, ActorCapacity = capacity, ResourceKind = Resource, ResourceId = application.Id,
        Action = action, BeforeStatus = before, AfterStatus = application.Status, Reason = reason, AtUtc = now, CreatedAtUtc = now
    });

    // Expires unanswered offers and passes each released seat to the next queued applicant.
    internal static async Task Sweep(IServiceProvider services, TimeProvider clock, CancellationToken ct)
    {
        var db = services.GetRequiredService<DeepSproutV5DbContext>();
        var now = PersonalRecords.Now(clock);
        var due = await db.Set<InitiativeApplication>().AsNoTracking()
            .Where(item => item.Status == "Offered" && item.OfferExpiresAtUtc <= now)
            .Join(db.Set<Initiative>(), item => item.InitiativeId, initiative => initiative.Id, (item, initiative) => initiative.PublicId)
            .Distinct().ToListAsync(ct);
        foreach (var id in due)
        {
            db.ChangeTracker.Clear();
            await using var transaction = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.Serializable, ct);
            var initiative = await InitiativeTerms.Lock(db, id).AsNoTracking().SingleOrDefaultAsync(ct);
            if (initiative is null) { await transaction.RollbackAsync(ct); continue; }
            var expired = await db.Set<InitiativeApplication>().Where(item => item.InitiativeId == initiative.Id &&
                item.Status == "Offered" && item.OfferExpiresAtUtc <= now).ToListAsync(ct);
            foreach (var application in expired)
            {
                application.Status = "OfferExpired";
                application.EndedAtUtc ??= now;
                application.EndReason ??= "OfferExpired";
                Audit(db, application, null, "System", "expire", "Offered", "The seat offer expired without a response.", now);
                InAppNotifications.Add(db, application.PersonId, Resource, application.Id, "initiative.application.decision", now, status: "OfferExpired");
            }
            await db.SaveChangesAsync(ct);
            if (expired.Count > 0) await OfferNext(db, initiative, null, "System", now, ct);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
        }
    }
}

internal sealed class InitiativeOfferWorker(IServiceScopeFactory scopes, TimeProvider clock,
    ILogger<InitiativeOfferWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15), clock);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                await InitiativeSeats.Sweep(scope.ServiceProvider, clock, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception error) { logger.LogError(error, "Initiative seat offers could not be processed."); }
        }
    }
}
