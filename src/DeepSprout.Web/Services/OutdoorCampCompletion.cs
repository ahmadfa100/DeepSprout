using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal static class OutdoorCampCompletion
{
    internal const string Resource = "session.Completion";
    internal const string PendingBirdhousePolicy = "PendingApproval";

    internal sealed record Criteria(string Kind, int Required, Guid[] Sessions);
    internal sealed record Evidence(long Id, Guid SessionId, string Status, string? Method, string? Outcome, long? OutcomeAuditId);
    internal sealed record Review(Criteria? Rule, string State, Evidence[] Evidence, int Met, int NotMet);

    internal static Criteria? PublishedCriteria(Guid activityId, ExperienceRevision terms)
    {
        var draft = OutdoorActivityTerms.Read(terms.PublishedSnapshotJson);
        var rule = draft?.CompletionRule;
        if (draft?.Sessions is not { Length: > 0 } || rule is null || !string.IsNullOrWhiteSpace(rule.Conditions) ||
            draft.Sessions.Any(row => string.IsNullOrWhiteSpace(row?.Id) || string.IsNullOrWhiteSpace(row.Criteria)))
            return null;

        if (rule.Kind == "all-required")
        {
            var keys = draft.Sessions.Where(row => row.Required).Select(row => row.Id!).ToArray();
            if (keys.Length == 0 || rule.RequiredSessionIds is null || !keys.ToHashSet().SetEquals(rule.RequiredSessionIds)) return null;
            return new Criteria(rule.Kind, keys.Length, keys.Select(key => OutdoorActivitySchedule.SessionId(activityId, key)).ToArray());
        }
        if (rule.Kind == "minimum" && rule.Minimum > 0 && rule.Minimum <= draft.Sessions.Length)
            return new Criteria(rule.Kind, rule.Minimum,
                draft.Sessions.Select(row => OutdoorActivitySchedule.SessionId(activityId, row.Id!)).ToArray());
        return null;
    }

    internal static async Task<Review> Inspect(DeepSproutV5DbContext db, Experience activity, ExperienceRevision terms,
        ExperienceBooking booking, DateTime now, CancellationToken ct)
    {
        var rule = PublishedCriteria(activity.PublicId, terms);
        if (activity.Kind != "Camp" || rule is null || booking.Status != "Confirmed" || booking.ConfirmedAtUtc is null ||
            (activity.Status is not ("Published" or "Completed")))
            return new Review(rule, "Unavailable", [], 0, 0);
        var sessions = await OutdoorActivitySchedule.Sessions(db, activity.Id).AsNoTracking()
            .Where(row => rule.Sessions.Contains(row.PublicId) && row.AttendanceRequired &&
                (row.Status == "Published" || row.Status == "Completed")).ToListAsync(ct);
        if (!HasSessionEvidencePath(rule, activity, booking, sessions))
            return new Review(rule, "Unavailable", [], 0, 0);
        if (now < terms.EndsAtUtc || sessions.Any(row => now < row.EndsAtUtc))
            return new Review(rule, "Pending", [], 0, 0);

        var ids = sessions.Select(row => row.Id).ToArray();
        var records = await (from fact in db.Set<Attendance>().AsNoTracking()
                             join session in db.Set<Session>() on fact.SessionId equals session.Id
                             where ids.Contains(fact.SessionId) && fact.RegistrationId == null &&
                                fact.BookingId == booking.Id && fact.PersonId == booking.PersonId &&
                                fact.RecordedAtUtc >= booking.ConfirmedAtUtc && fact.RecordedAtUtc <= now &&
                                fact.RecordedByPersonId != fact.PersonId &&
                                (fact.Method == "QrScan" || fact.Method == "BookingCode" || fact.Method == "ManualException" ||
                                 fact.Method == "OnlineRoster" || fact.Method == "Correction") &&
                                db.Set<AuditEvent>().Any(audit => audit.ResourceKind == AttendanceQrService.Resource &&
                                    audit.ResourceId == fact.Id && audit.ActorPersonId == fact.RecordedByPersonId &&
                                    (audit.Action == "AttendanceRecorded" || audit.Action == "AttendanceCorrected") &&
                                    audit.AfterStatus == fact.Status && audit.AtUtc == fact.RecordedAtUtc)
                             select new
                             {
                                 fact.Id, SessionId = session.PublicId, fact.Status, fact.Method, fact.OutcomeCode,
                                 Outcome = db.Set<AuditEvent>().Where(audit => audit.ResourceKind == AttendanceQrService.Resource &&
                                    audit.ResourceId == fact.Id && audit.Action == "CampSessionOutcome" &&
                                    audit.AfterStatus == fact.OutcomeCode && audit.AtUtc >= fact.RecordedAtUtc && audit.AtUtc <= now &&
                                    audit.ActorPersonId != null && audit.ActorPersonId != fact.PersonId)
                                    .OrderByDescending(audit => audit.Id).Select(audit => (long?)audit.Id).FirstOrDefault()
                             }).ToListAsync(ct);
        var evidence = records.Select(row => new Evidence(row.Id, row.SessionId, row.Status, row.Method,
            row.Outcome == null ? null : row.OutcomeCode, row.Outcome)).ToArray();
        var met = evidence.Count(row => (row.Status is "Present" or "Late") && row.Outcome == "Completed");
        var notMet = evidence.Count(row => row.Status == "Absent" ||
            (row.Status is "Present" or "Late") && row.Outcome == "NotMet");
        var state = met >= rule.Required ? "Completed" : rule.Sessions.Length - notMet < rule.Required ? "NotMet" : "Pending";
        return new Review(rule, state, evidence, met, notMet);
    }

    internal static bool HasSessionEvidencePath(Criteria? rule, Experience activity, ExperienceBooking booking,
        IReadOnlyList<Session> sessions) => rule is not null && booking.Status == "Confirmed" && booking.ConfirmedAtUtc != null &&
        rule.Sessions.All(id => sessions.Any(session => session.PublicId == id &&
            OutdoorActivitySchedule.CanWriteAttendance(activity, session) && OutdoorActivitySchedule.Mode(session, booking) != null));

    internal static async Task Reopen(DeepSproutV5DbContext db, Experience activity, ExperienceBooking booking,
        long actor, string reason, DateTime now, CancellationToken ct)
    {
        if (activity.Kind != "Camp") return;
        var row = await db.Set<Completion>().SingleOrDefaultAsync(item => item.BookingId == booking.Id &&
            item.PersonId == booking.PersonId && item.Kind == "Camp", ct);
        if (row is null || row.Status == "Pending") return;
        InitiativeWork.Audit(db, Resource, row.Id, actor, "Supervisor", "CampEvidenceChanged", row.Status, "Pending", reason, now,
            new { activityId = activity.PublicId, bookingId = booking.PublicId, row.EvaluatorPersonId, row.EvaluatedAtUtc, row.BasisJson });
        row.Status = "Pending";
        row.EvaluatorPersonId = null;
        row.EvaluatedAtUtc = null;
        row.BasisJson = null;
    }

    internal static bool BirdhousePending(string? basis)
    {
        if (basis is null) return false;
        try
        {
            using var json = JsonDocument.Parse(basis);
            return json.RootElement.ValueKind == JsonValueKind.Object &&
                json.RootElement.TryGetProperty("birdhousePolicy", out var policy) &&
                policy.ValueKind == JsonValueKind.String && policy.GetString() == PendingBirdhousePolicy;
        }
        catch (JsonException) { return true; }
    }
}
