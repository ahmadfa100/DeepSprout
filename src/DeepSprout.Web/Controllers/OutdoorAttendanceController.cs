using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.OutdoorActivitySchedule;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/outdoor-activities/attendance/{activityId:guid}")]
public sealed partial class OutdoorAttendanceController(DeepSproutV5DbContext db, OutdoorActivityBookings bookings,
    AttendanceQrService attendance, TimeProvider clock) : ControllerBase
{
    public sealed record OutcomeInput([Required] string Status, [Required, MaxLength(800)] string Reason, [Required] string Version);
    public sealed record CompletionInput([Required] string Status, [Required, MaxLength(800)] string Reason);
    public sealed record TeamInput([MaxLength(36)] string? Host, [MaxLength(20)] Guid[]? AttendanceSupervisors,
        [MaxLength(30)] string Version, [MaxLength(2000)] string? MeetingLink);

    [HttpPut("sessions/{sessionId:guid}/team")]
    public async Task<IActionResult> Team(Guid activityId, Guid sessionId, TeamInput input, CancellationToken ct)
    {
        if (await Actor(ct) is not { } actor) return Unauthorized();
        try
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            var (activity, session) = await attendance.LockOutdoorSession(activityId, sessionId, ct);
            if (!await Owns(activity, actor, ct)) return NotFound();
            if (activity.Status != "Published" || session.Status != "Published")
                return Conflict("Only a published Outdoor Activity session can change its team.");
            if (input.Version != InitiativeWork.Version(session.RowVersion))
                return Conflict("The session changed. Reopen it before saving.");
            var now = PersonalRecords.Now(clock);
            var host = await SessionTeam.Resolve(db, session, input.Host, actor, now, ct);
            var supervisors = await SessionTeam.Supervisors(db, session, input.AttendanceSupervisors, now, ct);
            if (host is null || supervisors is null) return BadRequest("Choose eligible activity staff.");
            var team = input.AttendanceSupervisors is not null ? supervisors : await db.StaffAppointment.Where(staff =>
                SessionTeam.Duties(db, session.Id).Any(duty => duty.StaffAppointmentId == staff.Id)).ToArrayAsync(ct);
            if (await SessionTeam.TeamConflict(db, session, host.Person, team, ct) is { } clash) return Conflict(clash);
            var previousLink = session.ProtectedLinkRef;
            if (input.MeetingLink != null && InitiativeSessions.Allows(session.Mode, "Online"))
            {
                session.ProtectedLinkRef = InitiativeSessions.MeetingLink(input.MeetingLink.Trim());
                if (input.MeetingLink.Trim().Length > 0 && session.ProtectedLinkRef == null)
                    return BadRequest("Paste a valid HTTPS Google Meet, Zoom or Microsoft Teams invitation link.");
            }
            var previous = session.HostPersonId;
            var previousAppointment = session.HostStaffAppointmentId;
            session.HostPersonId = host.Person;
            session.HostStaffAppointmentId = host.Appointment;
            if (session.AttendanceRequired && input.AttendanceSupervisors is not null)
            {
                db.Entry(session).Property(row => row.AttendanceRequired).IsModified = true;
                await SessionTeam.SetSupervisors(db, session, supervisors, actor, now, ct);
            }
            await SessionTeam.RecordChange(db, session, previous, previousAppointment, actor, now, true, ct);
            if (host.Person == previous && session.ProtectedLinkRef != previousLink)
                SessionTeam.Notify(db, session, "SessionHostRescheduled", now);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return Ok(new { version = InitiativeWork.Version(session.RowVersion) });
        }
        catch (AttendanceQrException error) { return StatusCode(error.Status, error.Message); }
    }

    [HttpPost("prepare")]
    public async Task<IActionResult> Prepare(Guid activityId, CancellationToken ct)
    {
        if (await Actor(ct) is not { } actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var activity = await bookings.Lock(activityId).SingleOrDefaultAsync(ct);
        if (activity is null || !await Owns(activity, actor, ct)) return NotFound();
        var terms = await CurrentTerms(activity, ct);
        var draft = OutdoorActivityTerms.Read(terms?.PublishedSnapshotJson);
        if (activity.Status is not ("Published" or "Completed") || draft is null)
            return Conflict("A supported published schedule is required.");
        var now = PersonalRecords.Now(clock);
        var hasRows = await Sessions(db, activity.Id).AnyAsync(ct);
        if (!await Synchronize(db, activity, draft, draft, actor, now, ct))
            return Conflict("The published schedule cannot be matched safely to the original session records.");
        if (!hasRows)
            InitiativeWork.Audit(db, OutdoorActivityBookings.ActivityKind, activity.Id, actor, "Representative",
                "OutdoorScheduleConnected", activity.Status, activity.Status, null, now, new { activityId, terms!.RevisionNo });
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(new { activityId });
    }

    [HttpPut("sessions/{sessionId:guid}/duty/{appointmentId:guid}")]
    public async Task<IActionResult> Duty(Guid activityId, Guid sessionId, Guid appointmentId,
        InitiativeAttendanceController.DutyInput input, CancellationToken ct)
    {
        if (await Actor(ct) is not { } actor) return Unauthorized();
        try
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            var (activity, session) = await attendance.LockOutdoorSession(activityId, sessionId, ct);
            if (!await Owns(activity, actor, ct)) return NotFound();
            if (!CanWriteAttendance(activity, session)) return Conflict("This session does not accept Supervisor duty changes.");
            var now = PersonalRecords.Now(clock);
            var staff = await Supervisors(db, activity.Id, now).SingleOrDefaultAsync(row => row.PublicId == appointmentId, ct);
            if (staff is null) return NotFound();
            await AttendanceQrService.SetDuty(db, session, staff, actor, input.Active, now, ct);
            await transaction.CommitAsync(ct);
            return Ok(new { input.Active });
        }
        catch (AttendanceQrException error) { return StatusCode(error.Status, error.Message); }
    }

    [HttpPost("sessions/{sessionId:guid}/bookings/{bookingId:guid}/pass")]
    public async Task<IActionResult> Issue(Guid activityId, Guid sessionId, Guid bookingId, CancellationToken ct)
    {
        if (await Actor(ct) is not { } actor) return Unauthorized();
        try { return Ok(await attendance.IssueOutdoor(activityId, sessionId, bookingId, actor, ct)); }
        catch (AttendanceQrException error) { return StatusCode(error.Status, error.Message); }
    }

    [HttpPost("sessions/{sessionId:guid}/check-in")]
    public async Task<IActionResult> CheckIn(Guid activityId, Guid sessionId,
        InitiativeAttendanceController.CheckInInput input, CancellationToken ct)
    {
        if (await Actor(ct) is not { } actor) return Unauthorized();
        try { return Ok(await attendance.CheckInOutdoor(activityId, sessionId, actor, input.Credential, ct)); }
        catch (AttendanceQrException error) { return StatusCode(error.Status, error.Message); }
    }

    [HttpPost("sessions/{sessionId:guid}/bookings/{bookingId:guid}/record")]
    public async Task<IActionResult> Record(Guid activityId, Guid sessionId, Guid bookingId,
        InitiativeAttendanceController.RecordInput input, CancellationToken ct)
    {
        if (input.Status is not ("Present" or "Late" or "Absent" or "NotRecorded") || input.Method is not ("Online" or "Manual" or "Correct"))
            return BadRequest("Choose a supported factual status and verification method.");
        if (await Actor(ct) is not { } actor) return Unauthorized();
        try { return Ok(await attendance.RecordOutdoor(activityId, sessionId, bookingId, actor,
            input.Status, input.Method, input.Reason?.Trim(), input.Version, ct)); }
        catch (AttendanceQrException error) { return StatusCode(error.Status, error.Message); }
    }

    [HttpPost("sessions/{sessionId:guid}/bookings/{bookingId:guid}/outcome")]
    public async Task<IActionResult> Outcome(Guid activityId, Guid sessionId, Guid bookingId, OutcomeInput input, CancellationToken ct)
    {
        if (input.Status is not ("Completed" or "NotMet") || string.IsNullOrWhiteSpace(input.Reason))
            return BadRequest("Choose a session outcome and explain the evidence.");
        if (await Actor(ct) is not { } actor) return Unauthorized();
        try
        {
            var version = await attendance.EvaluateOutdoorSession(activityId, sessionId, bookingId, actor,
                input.Status, input.Reason.Trim(), input.Version, ct);
            return Ok(new { input.Status, version });
        }
        catch (AttendanceQrException error) { return StatusCode(error.Status, error.Message); }
    }

    [HttpGet("bookings/{bookingId:guid}/review")]
    public async Task<IActionResult> Review(Guid activityId, Guid bookingId, CancellationToken ct)
    {
        if (await Actor(ct) is not { } actor) return Unauthorized();
        var activity = await db.Set<Experience>().AsNoTracking().SingleOrDefaultAsync(row => row.PublicId == activityId, ct);
        if (activity is null || !await Owns(activity, actor, ct)) return NotFound();
        var booking = await db.Set<ExperienceBooking>().AsNoTracking().SingleOrDefaultAsync(row =>
            row.ExperienceId == activity.Id && row.PublicId == bookingId, ct);
        if (booking is null) return NotFound();
        var terms = await PinnedTerms(booking, ct);
        var review = await OutdoorCampCompletion.Inspect(db, activity, terms, booking, PersonalRecords.Now(clock), ct);
        var completion = await CampDecision(booking, ct);
        return Ok(new { bookingId, terms.RevisionNo, terms.CompletionRuleRef, candidate = review.State, review.Rule,
            review.Met, review.NotMet, review.Evidence, decision = completion?.Status,
            canDecide = booking.PersonId != actor && (completion is null || completion.Status == "Pending") &&
                (review.State is "Completed" or "NotMet"),
            history = completion is null ? [] : await History(OutdoorCampCompletion.Resource, [completion.Id], ct) });
    }

    [HttpPost("bookings/{bookingId:guid}/completion")]
    public async Task<IActionResult> Complete(Guid activityId, Guid bookingId, CompletionInput input, CancellationToken ct)
    {
        if (input.Status is not ("Completed" or "NotMet") || string.IsNullOrWhiteSpace(input.Reason))
            return BadRequest("Choose a completion decision and give a reason.");
        if (await Actor(ct) is not { } actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var activity = await bookings.Lock(activityId).SingleOrDefaultAsync(ct);
        if (activity is null || !await Owns(activity, actor, ct)) return NotFound();
        var booking = await db.Set<ExperienceBooking>().SingleOrDefaultAsync(row => row.ExperienceId == activity.Id &&
            row.PublicId == bookingId && row.Status == "Confirmed", ct);
        if (booking is null) return NotFound();
        if (booking.PersonId == actor) return Forbid();
        var decision = await CampDecision(booking, ct);
        if (decision is not null && decision.Status != "Pending") return Conflict("A final decision is already recorded.");
        var now = PersonalRecords.Now(clock);
        var terms = await PinnedTerms(booking, ct);
        var review = await OutdoorCampCompletion.Inspect(db, activity, terms, booking, now, ct);
        if (review.Rule is null || review.State != input.Status)
            return Conflict("The current evidence does not support that decision under the booked Camp criteria.");
        if (decision is null)
        {
            decision = new Completion { PublicId = Guid.NewGuid(), Kind = "Camp", BookingId = booking.Id,
                PersonId = booking.PersonId, CreatedAtUtc = now };
            db.Add(decision);
        }
        var before = decision.Status;
        decision.Status = input.Status;
        decision.EvaluatorPersonId = actor;
        decision.EvaluatedAtUtc = now;
        var basis = new { activityId, bookingId, revisionId = terms.Id, version = terms.RevisionNo, review.Rule,
            review.Evidence, reason = input.Reason.Trim(), birdhousePolicy = OutdoorCampCompletion.PendingBirdhousePolicy };
        decision.BasisJson = JsonSerializer.Serialize(basis, OutdoorActivityTerms.Json);
        await db.SaveChangesAsync(ct);
        InitiativeWork.Audit(db, OutdoorCampCompletion.Resource, decision.Id, actor, "Representative", "CampCompletionDecided",
            before, decision.Status, basis.reason, now, basis);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(new { id = decision.PublicId, decision.Status, birdhousePending = decision.Status == "Completed" });
    }

    private Task<long?> Actor(CancellationToken ct) => PersonalRecords.PersonId(db, User, ct);
    private Task<bool> Owns(Experience activity, long actor, CancellationToken ct) =>
        InstitutionAccess.VerifiedInstitutions(db, actor).AnyAsync(org => org.Id == activity.OrganizationId, ct);
    private Task<ExperienceRevision?> CurrentTerms(Experience activity, CancellationToken ct) =>
        db.Set<ExperienceRevision>().AsNoTracking().SingleOrDefaultAsync(row => row.Id == activity.CurrentRevisionId &&
            row.ExperienceId == activity.Id, ct);
    private Task<ExperienceRevision> PinnedTerms(ExperienceBooking booking, CancellationToken ct) =>
        db.Set<ExperienceRevision>().AsNoTracking().SingleAsync(row => row.Id == booking.RevisionId &&
            row.ExperienceId == booking.ExperienceId, ct);
    private Task<Completion?> CampDecision(ExperienceBooking booking, CancellationToken ct) =>
        db.Set<Completion>().SingleOrDefaultAsync(row => row.BookingId == booking.Id && row.PersonId == booking.PersonId && row.Kind == "Camp", ct);
    private static DateTime? Utc(DateTime? value) => value is { } time ? DateTime.SpecifyKind(time, DateTimeKind.Utc) : null;
}
