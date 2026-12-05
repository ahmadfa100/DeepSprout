using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal static class OperationalNotifications
{
    internal const string Prefix = "Workflow.";
    internal sealed record Delivery(long Person, string Resource, long Id, string Template, bool Scheduled,
        long? Registration = null, DateTime? Start = null, DateTime? Reveal = null, int? Revision = null,
        DateTime? Expires = null);

    internal static void Publish(DeepSproutV5DbContext db, long person, string resource, long id, string template,
        DateTime now, Guid? eventId = null, long? registration = null)
    {
        var key = eventId ?? Guid.NewGuid();
        InAppNotifications.Add(db, person, resource, id, template, now, key);
        Queue(db, new(person, resource, id, template, false, registration), now, now, key);
    }

    internal static void Assignment(DeepSproutV5DbContext db, AssignmentRecipient target, Assignment task, DateTime now, bool created)
    {
        if (created) Publish(db, target.PersonId, InitiativeWork.RecipientResource, target.Id, "AssignmentPublished", now);
        if (task.DueAtUtc is not DateTime deadline || deadline <= now) return;
        var reminder = deadline.AddHours(-24);
        if (created && reminder <= now) return; // The publication message already includes this deadline.
        Schedule(db, target.PersonId, InitiativeWork.RecipientResource, target.Id, "AssignmentDueSoon",
            now, reminder > now ? reminder : now, revision: task.RevisionNo, expires: deadline);
    }

    internal static void ScheduleSession(DeepSproutV5DbContext db, Session session, InitiativeRevision terms,
        SessionRegistration registration, DateTime now, bool confirmation, bool releaseChanged = false)
    {
        var release = InitiativeSessions.ReleaseAt(session, terms, registration.RegisteredAtUtc);
        var online = registration.Mode == "Online";
        var ready = online && release <= now;
        if (confirmation)
            Publish(db, registration.PersonId, InitiativeSessions.SessionResource, session.Id,
                ready ? "SessionConfirmedLinkAvailable" : "SessionConfirmed", now, registration: registration.Id);
        var day = session.StartsAtUtc.AddHours(-24);
        var quarter = session.StartsAtUtc.AddMinutes(-15);
        var combined = online && release == day && day > now;
        if (day > now)
            Add(combined ? "SessionDayLinkAvailable" : "SessionDayReminder", day, quarter);
        if (quarter > now)
            Add("SessionSoonReminder", quarter, session.StartsAtUtc);
        if (online && !combined && (release > now || !confirmation && releaseChanged))
            Add("SessionLinkAvailable", release > now ? release : now, session.EndsAtUtc);

        void Add(string template, DateTime at, DateTime expires) =>
            Schedule(db, registration.PersonId, InitiativeSessions.SessionResource, session.Id, template,
                now, at, registration.Id, session.StartsAtUtc, release, expires: expires);
    }

    internal static Task ObsoleteSessionSchedule(DeepSproutV5DbContext db, long sessionId, CancellationToken ct)
    {
        var target = $":{InitiativeSessions.SessionResource}:{sessionId}";
        return db.Set<OutboxMessage>().Where(row => row.Status == "Pending" && row.EventType.StartsWith(Prefix) &&
                row.DedupKey.StartsWith("scheduled:") && row.DedupKey.EndsWith(target))
            .ExecuteUpdateAsync(update => update.SetProperty(row => row.Status, "DeadLetter")
                .SetProperty(row => row.LastError, "Session schedule changed"), ct);
    }

    private static void Schedule(DeepSproutV5DbContext db, long person, string resource, long id, string template,
        DateTime now, DateTime at, long? registration = null, DateTime? start = null, DateTime? release = null,
        int? revision = null, DateTime? expires = null) =>
        Queue(db, new(person, resource, id, template, true, registration, start, release, revision, expires),
            now, at, Guid.NewGuid());

    private static void Queue(DeepSproutV5DbContext db, Delivery payload, DateTime now, DateTime at, Guid eventId) =>
        db.Add(new OutboxMessage { EventPublicId = eventId, EventType = Prefix + payload.Template,
            DedupKey = $"{(payload.Scheduled ? "scheduled" : "event")}:{payload.Person}:{payload.Resource}:{payload.Id}",
            Channel = "Email", Status = "Pending", PayloadJson = JsonSerializer.Serialize(payload, InitiativeWork.Json),
            OccurredAtUtc = now, NextAttemptAtUtc = at, CreatedAtUtc = now });
}
