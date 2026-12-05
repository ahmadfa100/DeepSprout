using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal static class OutdoorActivitySchedule
{
    // The builder's stable slot key maps to one V5 Session for this Activity.
    // This public ID is used for routing only. Check-in requires a separate random credential.
    internal static Guid SessionId(Guid activity, string key) =>
        new(SHA256.HashData(Encoding.UTF8.GetBytes($"{activity:N}/{key}")).AsSpan(0, 16));

    internal static IQueryable<Session> Sessions(DeepSproutV5DbContext db, long activity) =>
        db.Set<Session>().Where(row => row.ExperienceId == activity && row.InitiativeId == null && row.Purpose == "Session");

    internal static IQueryable<StaffAppointment> Supervisors(DeepSproutV5DbContext db, long activity, DateTime now) =>
        db.Set<StaffAppointment>().Where(row => row.ExperienceId == activity && row.InitiativeId == null &&
            row.Role == "Supervisor" && row.Status == "Active" && row.AcceptedAtUtc <= now && row.EndedAtUtc == null &&
            db.Set<Person>().Any(person => person.Id == row.PersonId && person.Status == "Active") &&
            db.Set<ApplicationUser>().Any(user => user.PersonId == row.PersonId && user.EmailConfirmed));

    internal static IQueryable<StaffAppointment> OnDuty(DeepSproutV5DbContext db, Session session, long activity, DateTime now) =>
        from appointment in Supervisors(db, activity, now)
        join duty in db.Set<SessionDuty>() on appointment.Id equals duty.StaffAppointmentId
        where duty.SessionId == session.Id && duty.Status == "Active" && duty.AssignedAtUtc <= now && duty.RevokedAtUtc == null
        select appointment;

    internal static bool CanWriteAttendance(Experience activity, Session session) =>
        (activity.Status is "Published" or "Completed") && (session.Status is "Published" or "Completed") &&
        session.AttendanceRequired;

    // Booking holds apply to the whole activity. A mixed fixed schedule saves Hybrid as
    // a commitment to both fixed modes. It supplies no per-session choice for a Hybrid slot.
    internal static string? Mode(Session session, ExperienceBooking booking) => (session.Mode, booking.Mode) switch
    {
        ("InPerson", "InPerson" or "Hybrid") => "InPerson",
        ("Online", "Online" or "Hybrid") => "Online",
        ("Hybrid", "InPerson") => "InPerson",
        ("Hybrid", "Online") => "Online",
        _ => null
    };

    internal static short[]? CheckInWindow(ActivityScheduleItem item, DateOnly day, TimeZoneInfo zone, DateTime starts, DateTime ends)
    {
        if (item.CheckInPolicy is { Mode: "window", Before: >= 0 and <= 240, After: >= 0 and <= 720 } policy)
            return [(short)policy.Before, (short)policy.After];
        if (item.CheckInPolicy is { Mode: "anytime" } &&
            OutdoorActivityTerms.Utc(day, TimeOnly.MinValue, zone, out var open) &&
            OutdoorActivityTerms.Utc(day.AddDays(1), TimeOnly.MinValue, zone, out var close))
            return [(short)(starts - open).TotalMinutes, (short)(close - ends).TotalMinutes];
        return null;
    }

    internal static async Task<bool> Synchronize(DeepSproutV5DbContext db, Experience activity, OutdoorActivityDraft draft,
        OutdoorActivityDraft? previous, long actor, DateTime now, CancellationToken ct)
    {
        if (draft.Sessions is not { Length: > 0 } ||
            !TimeZoneInfo.TryFindSystemTimeZoneById(draft.Timezone ?? "", out var zone))
            return false;
        var slots = new List<Session>();
        foreach (var item in draft.Sessions)
        {
            if (item is null || string.IsNullOrWhiteSpace(item.Id) ||
                !DateOnly.TryParseExact(item.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day) ||
                day.Year is <= 1 or >= 9999 ||
                !TimeOnly.TryParseExact(item.Time, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var from) ||
                !TimeOnly.TryParseExact(item.EndTime, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var to) ||
                !OutdoorActivityTerms.Utc(day, from, zone, out var starts) ||
                !OutdoorActivityTerms.Utc(day, to, zone, out var ends) || ends <= starts)
                return false;
            var mode = item.Format switch { "In-person" => "InPerson", "Online" => "Online", "Hybrid" => "Hybrid", _ => null };
            if (mode is null || string.IsNullOrWhiteSpace(item.Title) || item.Title.Length > 200 ||
                item.Venue?.Length > 300 || draft.Venue?.Length > 300 || draft.Timezone!.Length > 80) return false;
            var window = CheckInWindow(item, day, zone, starts, ends);
            slots.Add(new Session
            {
                PublicId = SessionId(activity.PublicId, item.Id), ExperienceId = activity.Id, Purpose = "Session",
                Status = "Published", Title = item.Title, Mode = mode, TimeZoneId = draft.Timezone!,
                StartsAtUtc = starts, EndsAtUtc = ends, Venue = string.IsNullOrWhiteSpace(item.Venue) ? draft.Venue : item.Venue,
                AttendanceRequired = window != null, CheckInBeforeMinutes = window?[0] ?? 0, CheckInAfterMinutes = window?[1] ?? 0,
                CreatedAtUtc = now
            });
        }
        if (slots.Select(row => row.PublicId).Distinct().Count() != slots.Count) return false;
        var rows = await Sessions(db, activity.Id).ToListAsync(ct);
        var known = slots.Select(row => row.PublicId).ToHashSet();
        foreach (var item in previous?.Sessions ?? [])
            if (!string.IsNullOrWhiteSpace(item?.Id)) known.Add(SessionId(activity.PublicId, item.Id));
        if (rows.Any(row => row.Status != "Cancelled" && !known.Contains(row.PublicId))) return false;

        foreach (var row in rows.Where(row => row.Status != "Cancelled"))
        {
            var slot = slots.Find(slot => slot.PublicId == row.PublicId);
            if (slot != null && SameSchedule(row, slot)) continue;
            if (await db.Set<Attendance>().AnyAsync(record => record.SessionId == row.Id, ct)) return false;
            if (slot is null)
            {
                row.Status = "Cancelled";
                row.CancelledAtUtc = now;
                row.CancelReason = "Removed in a published Outdoor Activity revision.";
                SessionTeam.Notify(db, row, "SessionHostCancelled", now);
            }
            else
            {
                row.Title = slot.Title;
                row.Mode = slot.Mode;
                if (!InitiativeSessions.Allows(slot.Mode, "Online")) row.ProtectedLinkRef = null;
                row.TimeZoneId = slot.TimeZoneId;
                row.StartsAtUtc = slot.StartsAtUtc;
                row.EndsAtUtc = slot.EndsAtUtc;
                row.Venue = slot.Venue;
                row.AttendanceRequired = slot.AttendanceRequired;
                row.CheckInBeforeMinutes = slot.CheckInBeforeMinutes;
                row.CheckInAfterMinutes = slot.CheckInAfterMinutes;
                SessionTeam.Notify(db, row, "SessionHostRescheduled", now);
            }
            InitiativeWork.Audit(db, "session.Session", row.Id, actor, "Representative",
                "OutdoorScheduleRevised", "Published", row.Status, row.CancelReason, now,
                new { activityId = activity.PublicId, sessionId = row.PublicId });
        }
        foreach (var slot in slots)
        {
            var existing = rows.Find(row => row.PublicId == slot.PublicId);
            if (existing?.Status == "Cancelled") return false;
            if (existing is null) db.Add(slot);
        }
        await db.SaveChangesAsync(ct);
        return true;
    }

    private static bool SameSchedule(Session row, Session slot) =>
        row.Title == slot.Title && row.Mode == slot.Mode && row.TimeZoneId == slot.TimeZoneId &&
        row.StartsAtUtc == slot.StartsAtUtc && row.EndsAtUtc == slot.EndsAtUtc && row.Venue == slot.Venue &&
        row.AttendanceRequired == slot.AttendanceRequired && row.CheckInBeforeMinutes == slot.CheckInBeforeMinutes &&
        row.CheckInAfterMinutes == slot.CheckInAfterMinutes;
}
