using System.Security.Cryptography;
using DeepSprout.Domain.V5;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.OutdoorActivitySchedule;

namespace DeepSprout.Web.Services;

public sealed partial class AttendanceQrService
{
    private AttendancePass CreatePass(Guid sessionId, DateTime windowEnds, DateTimeOffset now)
    {
        var windowEnd = new DateTimeOffset(windowEnds, TimeSpan.Zero);
        var expires = now.AddMinutes(15);
        if (expires > windowEnd) expires = windowEnd;
        expires = DateTimeOffset.FromUnixTimeSeconds(expires.ToUnixTimeSeconds());
        if (expires <= now) throw new AttendanceQrException("The check-in window has closed.");
        var code = AttendanceQrCode.Create(expires);
        return new AttendancePass(Prefix + _protector.Protect($"{sessionId:N}|{code}", expires), code, expires);
    }

    private (byte[] Hash, string Method) ReadPass(Guid sessionId, string credential, DateTimeOffset now, bool outdoor = false)
    {
        var code = credential.Trim();
        var method = "BookingCode";
        if (code.StartsWith(Prefix, StringComparison.Ordinal))
        {
            try
            {
                var parts = _protector.Unprotect(code[Prefix.Length..]).Split('|', 2);
                if (parts.Length != 2 || parts[0] != sessionId.ToString("N"))
                    throw new AttendanceQrException("This QR pass belongs to another session.");
                code = parts[1];
                method = "QrScan";
            }
            catch (CryptographicException) { throw new AttendanceQrException("This QR pass is invalid or has expired."); }
        }
        return (AttendanceQrCode.Hash(code, now, outdoor ? sessionId : null), method);
    }

    internal async Task<AttendancePass> IssueOutdoor(Guid activityId, Guid sessionId, Guid bookingId, long actor, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var (activity, session) = await LockOutdoorSession(activityId, sessionId, ct);
        var now = clock.GetUtcNow();
        var booking = await ConfirmedBooking(activity, bookingId, ct);
        if (booking.PersonId != actor) throw new AttendanceQrException("The confirmed booking was not found.", 404);
        await RequireEligibleBooking(session, booking, null, ct);
        await EnsureOutdoorWindow(activity, session, now.UtcDateTime, ct);
        if (Mode(session, booking) != "InPerson" ||
            (await OutdoorFact(session, booking, ct)) is { Status: not "NotRecorded" })
            throw new AttendanceQrException("An in-person pass is unavailable for this session.");
        var pass = CreatePass(sessionId, WindowEnd(session), now);
        booking.CredentialHash = AttendanceQrCode.Hash(pass.Code, now, sessionId);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return pass;
    }

    internal async Task<AttendanceCheckIn> CheckInOutdoor(Guid activityId, Guid sessionId, long actor, string credential, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var (activity, session) = await LockOutdoorSession(activityId, sessionId, ct);
        var now = clock.GetUtcNow();
        await RequireOutdoorDuty(activity, session, actor, now.UtcDateTime, ct);
        await EnsureOutdoorWindow(activity, session, now.UtcDateTime, ct);
        var (hash, method) = ReadPass(sessionId, credential, now, outdoor: true);
        var candidates = await db.Set<ExperienceBooking>().Where(row => row.ExperienceId == activity.Id &&
            row.Status == "Confirmed" && row.CredentialHash != null).ToListAsync(ct);
        var booking = candidates.SingleOrDefault(row => CryptographicOperations.FixedTimeEquals(row.CredentialHash!, hash));
        if (booking is null || Mode(session, booking) != "InPerson")
            throw new AttendanceQrException("This code is invalid, already used or belongs to another session.");
        await RequireEligibleBooking(session, booking, actor, ct);
        var entry = await OutdoorFact(session, booking, ct);
        if (entry is { Status: not "NotRecorded" }) throw new AttendanceQrException("Attendance is already recorded.");
        var status = now.UtcDateTime > session.StartsAtUtc.AddMinutes(10) ? "Late" : "Present";
        var result = await SaveOutdoorFact(activity, session, booking, entry, actor, status, method,
            entry is null ? null : "Verified with a new session credential.", PersonalRecords.Now(clock), ct);
        await transaction.CommitAsync(ct);
        return result;
    }

    internal async Task<AttendanceCheckIn> RecordOutdoor(Guid activityId, Guid sessionId, Guid bookingId, long actor,
        string status, string command, string? reason, string? version, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var (activity, session) = await LockOutdoorSession(activityId, sessionId, ct);
        var now = PersonalRecords.Now(clock);
        await RequireOutdoorDuty(activity, session, actor, now, ct);
        if (!CanWriteAttendance(activity, session)) throw new AttendanceQrException("Attendance is unavailable for this session.");
        var booking = await ConfirmedBooking(activity, bookingId, ct);
        await RequireEligibleBooking(session, booking, actor, ct);
        var entry = await OutdoorFact(session, booking, ct);
        ValidateRecording(session, Mode(session, booking), entry, status, command, reason, version, now);
        var method = command switch { "Online" => "OnlineRoster", "Correct" => "Correction", _ => "ManualException" };
        var result = await SaveOutdoorFact(activity, session, booking, entry, actor, status, method, reason, now, ct);
        await transaction.CommitAsync(ct);
        return result;
    }

    internal async Task<string> EvaluateOutdoorSession(Guid activityId, Guid sessionId, Guid bookingId, long actor,
        string outcome, string reason, string version, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var (activity, session) = await LockOutdoorSession(activityId, sessionId, ct);
        var now = PersonalRecords.Now(clock);
        await RequireOutdoorDuty(activity, session, actor, now, ct);
        if (activity.Kind != "Camp" || !CanWriteAttendance(activity, session) || now < session.EndsAtUtc)
            throw new AttendanceQrException("Camp session evaluation opens after the session ends.");
        var booking = await ConfirmedBooking(activity, bookingId, ct);
        await RequireEligibleBooking(session, booking, actor, ct);
        var entry = await OutdoorFact(session, booking, ct);
        if (entry is null || entry.Status is not ("Present" or "Late") || version != InitiativeWork.Version(entry.RowVersion))
            throw new AttendanceQrException("Reload the verified attendance before evaluating this session.");
        if (entry.OutcomeCode == outcome) throw new AttendanceQrException("This outcome is already recorded.");
        var terms = await db.Set<ExperienceRevision>().AsNoTracking().SingleAsync(row =>
            row.Id == booking.RevisionId && row.ExperienceId == activity.Id, ct);
        var slot = OutdoorActivityTerms.Read(terms.PublishedSnapshotJson)?.Sessions?.FirstOrDefault(
            item => item?.Id != null && SessionId(activityId, item.Id) == sessionId);
        if (string.IsNullOrWhiteSpace(slot?.Criteria))
            throw new AttendanceQrException("No published session criterion is available for this booking.");
        InitiativeWork.Audit(db, Resource, entry.Id, actor, "Supervisor", "CampSessionOutcome",
            entry.OutcomeCode, outcome, reason, now, new { activityId, sessionId, bookingId, terms.RevisionNo,
                criteria = slot.Criteria, previousNote = entry.OutcomeNotes });
        entry.OutcomeCode = outcome;
        entry.OutcomeNotes = reason;
        await OutdoorCampCompletion.Reopen(db, activity, booking, actor, reason, now, ct);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return InitiativeWork.Version(entry.RowVersion);
    }

    internal async Task<(Experience Activity, Session Session)> LockOutdoorSession(Guid activityId, Guid sessionId, CancellationToken ct)
    {
        var activity = await outdoorBookings.Lock(activityId).SingleOrDefaultAsync(ct);
        if (activity is null || !await db.Set<Organization>().AnyAsync(org => org.Id == activity.OrganizationId &&
            org.Kind == "Institution" && org.Status == "Verified", ct))
            throw new AttendanceQrException("This activity is unavailable.", 404);
        var session = await Sessions(db, activity.Id).SingleOrDefaultAsync(row => row.PublicId == sessionId, ct)
            ?? throw new AttendanceQrException("This activity session is unavailable.", 404);
        return (activity, session);
    }

    private async Task<ExperienceBooking> ConfirmedBooking(Experience activity, Guid bookingId, CancellationToken ct) =>
        await db.Set<ExperienceBooking>().SingleOrDefaultAsync(row => row.PublicId == bookingId &&
            row.ExperienceId == activity.Id && row.Status == "Confirmed", ct)
            ?? throw new AttendanceQrException("The confirmed booking was not found.", 404);

    private async Task RequireEligibleBooking(Session session, ExperienceBooking booking, long? supervisor, CancellationToken ct)
    {
        if (supervisor == booking.PersonId || !booking.ConfirmedAtUtc.HasValue || booking.ConfirmedAtUtc > PersonalRecords.Now(clock) ||
            Mode(session, booking) is null || !await outdoorBookings.EligiblePeople().AnyAsync(row => row.Id == booking.PersonId, ct))
            throw new AttendanceQrException("This booking is ineligible for this session’s attendance verification.", 403);
    }

    private async Task RequireOutdoorDuty(Experience activity, Session session, long actor, DateTime now, CancellationToken ct)
    {
        if (activity.Status is not ("Published" or "Completed") || !await OutdoorActivitySchedule.Supervisors(db, activity.Id, now)
            .AnyAsync(row => row.PersonId == actor, ct))
            throw new AttendanceQrException("An active Outdoor Activity Supervisor appointment is required.", 404);
        if (!await OutdoorActivitySchedule.OnDuty(db, session, activity.Id, now).AnyAsync(row => row.PersonId == actor, ct))
            throw new AttendanceQrException("Supervisor duty is required for this session.", 403);
    }

    private async Task EnsureOutdoorWindow(Experience activity, Session session, DateTime now, CancellationToken ct)
    {
        if (activity.Status != "Published" || session.Status != "Published" || !session.AttendanceRequired ||
            now < WindowStart(session) || now >= WindowEnd(session))
            throw new AttendanceQrException("Check-in is outside this session’s published window.");
        if (!await OutdoorActivitySchedule.OnDuty(db, session, activity.Id, now).AnyAsync(ct))
            throw new AttendanceQrException("Needs Supervisor. Check-in opens when active session duty is assigned.");
    }

    private async Task<Attendance?> OutdoorFact(Session session, ExperienceBooking booking, CancellationToken ct)
    {
        var entry = await db.Attendance.SingleOrDefaultAsync(row => row.SessionId == session.Id && row.PersonId == booking.PersonId, ct);
        if (entry is not null && (entry.BookingId != booking.Id || entry.RegistrationId != null))
            throw new AttendanceQrException("Existing attendance belongs to another original booking.");
        return entry;
    }

    private async Task<AttendanceCheckIn> SaveOutdoorFact(Experience activity, Session session, ExperienceBooking booking,
        Attendance? entry, long actor, string status, string method, string? reason, DateTime now, CancellationToken ct)
    {
        booking.CredentialHash = null;
        var result = await SaveFact(session, booking.PersonId, null, booking.Id, entry, actor, status, method, reason, now,
            booking.PublicId, activity.PublicId, ct);
        await OutdoorCampCompletion.Reopen(db, activity, booking, actor, reason ?? "Attendance evidence changed.", now, ct);
        await db.SaveChangesAsync(ct);
        return result;
    }

    private static void ValidateRecording(Session session, string? mode, Attendance? entry, string status, string command,
        string? reason, string? version, DateTime now)
    {
        if (command == "Correct")
        {
            if (entry is null || version != InitiativeWork.Version(entry.RowVersion))
                throw new AttendanceQrException("Attendance changed. Reload it before correcting.");
            if (entry.Status == status) throw new AttendanceQrException("Choose a different factual status.");
        }
        else
        {
            if (entry is { Status: not "NotRecorded" }) throw new AttendanceQrException("Attendance already exists. Use a correction.");
            if (entry is not null && version != InitiativeWork.Version(entry.RowVersion))
                throw new AttendanceQrException("Attendance changed. Reload it before recording.");
        }
        if (status == "Absent" && now < WindowEnd(session))
            throw new AttendanceQrException("An absence can be recorded after the check-in window closes.");
        if (command == "Online" && (mode != "Online" || status == "NotRecorded"))
            throw new AttendanceQrException("Online roster verification requires confirmed online participation.", 400);
        if (command == "Online" && status != "Absent" && (now < WindowStart(session) || now >= WindowEnd(session)))
            throw new AttendanceQrException("Use a reasoned manual exception outside the check-in window.");
        if (command != "Online" && (string.IsNullOrWhiteSpace(reason) || status != "NotRecorded" && now < session.StartsAtUtc))
            throw new AttendanceQrException("Enter a reason and wait until this session has started.", 400);
        if (command != "Correct" && status == "NotRecorded")
            throw new AttendanceQrException("Not Recorded is available as a factual correction.", 400);
    }
}
