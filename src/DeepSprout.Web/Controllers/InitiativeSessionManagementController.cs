using System.ComponentModel.DataAnnotations;
using System.Data;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.InitiativeSessions;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/initiative-sessions/manage")]
public sealed class InitiativeSessionManagementController(DeepSproutV5DbContext db, TimeProvider clock) : ControllerBase
{
    public sealed record SessionInput([Required, MaxLength(200)] string Title, [Required] string Mode,
        [Required, MaxLength(80)] string TimeZoneId, DateTime? StartsAt, DateTime? EndsAt,
        [MaxLength(300)] string? Venue, [MaxLength(2000)] string? MeetingLink,
        [Range(1, 1000)] int? OnlineCapacity, [Range(1, 1000)] int? InPersonCapacity, bool AttendanceRequired,
        bool Publish, [MaxLength(30)] string? Version, [MaxLength(800)] string? Reason,
        [Range(0, 240)] short? CheckInBeforeMinutes, [Range(0, 720)] short? CheckInAfterMinutes,
        [MaxLength(2000)] string? Description, [MaxLength(120)] string? City, [MaxLength(500)] string? Address,
        [MaxLength(120)] string? Room, double? Latitude, double? Longitude, [MaxLength(1000)] string? Arrival,
        [MaxLength(36)] string? Host, [MaxLength(3)] Guid[]? AttendanceSupervisors);

    public sealed record TransitionInput([Required, MaxLength(30)] string Version, [MaxLength(800)] string? Reason);

    [HttpGet("{role}/{initiativeId:guid}/{sessionId:guid?}")]
    public async Task<IActionResult> Manage(string role, Guid initiativeId, Guid? sessionId, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var initiative = await InitiativeWork.Lock(db, initiativeId, ct);
        var now = PersonalRecords.Now(clock);
        if (initiative?.CurrentRevisionId is null) return NotFound();
        var permitted = role == "Representative" ? await Owns(actor, initiative.InstitutionId, ct) :
            role == "Supervisor" && await InitiativeWork.Supervisor(db, actor, initiative.Id, now, ct) ||
            role == "Coach" && await InitiativeStaffAccess.Active(db, actor, role, now).AnyAsync(row => row.InitiativeId == initiative.Id, ct);
        if (!permitted) return NotFound();
        var operational = await InitiativeStaffAccess.EligibleInitiatives(db, now).AnyAsync(row => row.Id == initiative.Id, ct);
        var query = (role == "Coach" ? SessionTeam.Assigned(db, actor, role, now) : Read(db)).Where(row => row.Initiative.Id == initiative.Id &&
            (role == "Representative" || row.Session.Status != "Draft"));
        var team = role == "Representative" ? await SessionTeam.Options(db, initiative.Id, actor, now, ct) : [];
        if (sessionId is null)
        {
            var list = await query.OrderBy(row => row.Session.StartsAtUtc).ThenBy(row => row.Session.Id).ToListAsync(ct);
            await transaction.CommitAsync(ct);
            return Ok(new { canManage = role == "Representative" && operational, team, sessions = list.Select(row => View(row, operational, now)) });
        }
        var record = await query.SingleOrDefaultAsync(row => row.Session.PublicId == sessionId, ct);
        if (record is null) return NotFound();
        var session = record.Session;
        var roster = await (from registration in db.SessionRegistration.AsNoTracking()
                            join person in db.Set<Person>() on registration.PersonId equals person.Id
                            where registration.SessionId == session.Id && role != "Coach"
                            orderby person.DisplayName, registration.Id descending
                            select new { person.DisplayName, registration.Mode, registration.Status, registration.RegisteredAtUtc,
                                registration.CancelledAtUtc }).ToListAsync(ct);
        var history = await (from entry in db.Set<AuditEvent>().AsNoTracking()
                             join person in db.Set<Person>() on entry.ActorPersonId equals (long?)person.Id
                             where entry.ResourceKind == SessionResource && entry.ResourceId == session.Id && role != "Coach"
                             orderby entry.Id descending
                             select new { entry.Action, entry.Reason, entry.AtUtc, actor = person.DisplayName }).ToListAsync(ct);
        var isHost = operational && session.HostPersonId == actor &&
            await SessionTeam.Available(db, session, initiative.InstitutionId, now, ct);
        var canSeeLink = role == "Representative" || isHost && session.Status == "Published" && session.EndsAtUtc > now;
        var host = role == "Representative" ? await SessionTeam.Selection(db, session, actor, ct) : null;
        var supervisors = role == "Representative" ? await SessionTeam.SelectedSupervisors(db, session.Id, ct) : [];
        var needsSupervisor = role == "Representative" && session.AttendanceRequired &&
            !team.Any(option => option.Role == "Supervisor" && supervisors.Any(id => id.ToString().Equals(option.Key, StringComparison.OrdinalIgnoreCase)));
        await transaction.CommitAsync(ct);
        return Ok(new { session = View(record, operational, now), session.AttendanceRequired, session.CheckInBeforeMinutes, session.CheckInAfterMinutes,
            meetingLink = canSeeLink ? MeetingLink(session.ProtectedLinkRef) : null, team, host, attendanceSupervisors = supervisors,
            needsSupervisor, hostUnavailable = session.HostPersonId != null && record.HostName == null,
            draftSchedule = InitiativeWork.Read<InitiativeBuilderSessions.DraftSchedule>(session.DraftScheduleJson), roster, history,
            canEdit = role == "Representative" && operational && (session.Status == "Draft" ||
                session.Status == "Published" && session.StartsAtUtc > now),
            canClose = role == "Representative" && session.Status == "Published" &&
                (session.AttendanceRequired ? AttendanceQrService.WindowEnd(session) : session.EndsAtUtc) <= now });
    }

    [HttpPut("Representative/{initiativeId:guid}/{sessionId:guid}")]
    public async Task<IActionResult> Save(Guid initiativeId, Guid sessionId, SessionInput input, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var initiative = await InitiativeWork.Lock(db, initiativeId, ct);
        var now = PersonalRecords.Now(clock);
        if (initiative is null || !await Owns(actor, initiative.InstitutionId, ct)) return NotFound();
        var terms = await CurrentTerms(initiative, now, ct);
        if (terms is null) return Conflict("This Initiative is unavailable for scheduling.");

        var title = input.Title.Trim();
        var venue = Clean(input.Venue);
        var meeting = Clean(input.MeetingLink);
        var zone = input.TimeZoneId.Trim();
        var location = new Location(Clean(input.City), Clean(input.Address), Clean(input.Room),
            input.Latitude, input.Longitude, Clean(input.Arrival));
        if (!ValidLocation(location)) return BadRequest("Enter a valid session location.");
        if (sessionId == Guid.Empty || title.Length == 0 || input.Mode is not ("Online" or "InPerson" or "Hybrid") ||
            (zone != "UTC" && !TimeZoneInfo.TryConvertIanaIdToWindowsId(zone, out _)) ||
            !TimeZoneInfo.TryFindSystemTimeZoneById(zone, out var timeZone))
            return BadRequest("Enter a title, delivery mode and time zone.");
        if (!FitsInitiative(terms.ParticipationMode, input.Mode))
            return BadRequest("This session format is incompatible with the Initiative Delivery Mode.");
        var start = LocalTime(input.StartsAt, timeZone);
        var end = LocalTime(input.EndsAt, timeZone);
        if (input.StartsAt != null && start == null || input.EndsAt != null && end == null || start >= end)
            return BadRequest("Enter valid, unambiguous local times and an end after the start.");
        var complete = start != null && end != null;
        var partial = complete ? null : JsonSerializer.Serialize(new InitiativeBuilderSessions.DraftSchedule(
            input.StartsAt?.ToString("yyyy-MM-dd"), input.StartsAt?.ToString("HH:mm"), input.EndsAt?.ToString("HH:mm"),
            input.EndsAt?.ToString("yyyy-MM-dd")), InitiativeWork.Json);
        var locationJson = Allows(input.Mode, "InPerson") ? JsonSerializer.Serialize(location, InitiativeWork.Json) : null;
        if (meeting != null && (meeting = MeetingLink(meeting)) is null)
            return BadRequest("Enter a valid HTTPS Google Meet, Zoom or Microsoft Teams link.");
        if (!Allows(input.Mode, "Online") && (input.OnlineCapacity != null || meeting != null) ||
            !Allows(input.Mode, "InPerson") && (input.InPersonCapacity != null || venue != null))
            return BadRequest("Use venue, links and capacities that match the delivery mode.");

        var session = await db.Session.FromSqlInterpolated(
            $@"SELECT * FROM [session].[Session] WITH (UPDLOCK, HOLDLOCK) WHERE [PublicId] = {sessionId}")
            .SingleOrDefaultAsync(ct);
        if (session is not null && (session.InitiativeId != initiative.Id || session.ExperienceId != null ||
            session.Purpose != "Session" || session.MeetingAudience != null || session.MeetingAudiencePersonId != null)) return NotFound();
        var created = session is null;
        if (created)
        {
            if (input.Version != null) return NotFound();
            session = new Session { InitiativeId = initiative.Id, PublicId = sessionId, Purpose = "Session", Status = "Draft", CreatedAtUtc = now };
        }
        var current = session!;
        var previousHost = current.HostPersonId;
        var previousAppointment = current.HostStaffAppointmentId;
        var host = await SessionTeam.Resolve(db, current, input.Host, actor, now, ct);
        if (host is null) return BadRequest("Choose an active Session Host.");
        var selected = input.AttendanceSupervisors;
        var previousSupervisors = created ? [] : await SessionTeam.SelectedSupervisors(db, current.Id, ct);
        var supervisorsChanged = selected is not null && !selected.ToHashSet().SetEquals(previousSupervisors);
        var supervisors = supervisorsChanged ? await SessionTeam.Supervisors(db, current, selected, now, ct) : [];
        if (supervisors is null) return BadRequest("Choose active Attendance Supervisors.");
        var checkInBefore = input.CheckInBeforeMinutes ?? current.CheckInBeforeMinutes;
        var checkInAfter = input.CheckInAfterMinutes ?? current.CheckInAfterMinutes;
        // Identical retries return the current record, including when the first draft save created it.
        var storedStart = complete ? start!.Value : DateTime.UnixEpoch;
        var storedEnd = complete ? end!.Value : DateTime.UnixEpoch.AddMinutes(1);
        var same = !created && current.Title == title && current.Mode == input.Mode && current.TimeZoneId == zone &&
            current.StartsAtUtc == storedStart && current.EndsAtUtc == storedEnd && current.Venue == venue && current.ProtectedLinkRef == meeting &&
            current.Description == Clean(input.Description) && current.LocationJson == locationJson && current.DraftScheduleJson == partial &&
            current.OnlineCapacity == input.OnlineCapacity && current.InPersonCapacity == input.InPersonCapacity &&
            current.AttendanceRequired == input.AttendanceRequired && current.CheckInBeforeMinutes == checkInBefore &&
            current.CheckInAfterMinutes == checkInAfter &&
            host.Person == previousHost && host.Appointment == previousAppointment && !supervisorsChanged;
        if (same && (input.Publish ? current.Status == "Published" : current.Status is "Draft" or "Published"))
            return Ok(Saved(current));
        if (!created && input.Version != InitiativeWork.Version(current.RowVersion)) return Conflict("This session changed. Reopen it before saving.");
        if (current.Status != "Draft" && (current.Status != "Published" || current.StartsAtUtc <= now))
            return Conflict("Only drafts and upcoming published sessions can be edited.");
        if ((input.Publish || current.Status == "Published") && !complete)
            return BadRequest("Complete the session date and times before publishing.");
        if (complete && (start < terms.StartsAtUtc || end > terms.EndsAtUtc || start <= now))
            return BadRequest("Schedule this session in the future and within its Initiative dates.");

        var before = current.Status;
        var previous = created ? null : Snapshot(current);
        var active = created ? [] : await Active(db).Where(row => row.SessionId == current.Id).ToListAsync(ct);
        if (active.Any(row => !Allows(input.Mode, row.Mode)) ||
            input.OnlineCapacity is int onlineSeats && active.Count(row => row.Mode == "Online") > onlineSeats ||
            input.InPersonCapacity is int physicalSeats && active.Count(row => row.Mode == "InPerson") > physicalSeats)
            return Conflict("Keep the delivery modes and seats needed by existing registrations.");
        var scheduleChanged = current.StartsAtUtc != start || current.EndsAtUtc != end || current.TimeZoneId != zone;
        var rescheduled = before == "Published" && (scheduleChanged ||
            current.Mode != input.Mode || current.TimeZoneId != zone || current.Venue != venue ||
            current.LocationJson != locationJson || current.ProtectedLinkRef != meeting ||
            current.AttendanceRequired != input.AttendanceRequired || current.CheckInBeforeMinutes != checkInBefore ||
            current.CheckInAfterMinutes != checkInAfter);
        current.Title = title;
        current.Mode = input.Mode;
        current.TimeZoneId = zone;
        current.StartsAtUtc = storedStart;
        current.EndsAtUtc = storedEnd;
        current.DraftScheduleJson = partial;
        current.Description = Clean(input.Description);
        current.LocationJson = locationJson;
        current.Venue = venue;
        current.ProtectedLinkRef = meeting;
        current.OnlineCapacity = input.OnlineCapacity;
        current.InPersonCapacity = input.InPersonCapacity;
        current.AttendanceRequired = input.AttendanceRequired;
        current.CheckInBeforeMinutes = checkInBefore;
        current.CheckInAfterMinutes = checkInAfter;
        current.HostPersonId = host.Person;
        current.HostStaffAppointmentId = host.Appointment;
        if (rescheduled)
            foreach (var registration in active) registration.CredentialHash = null;
        if (input.Publish || before == "Published")
        {
            if (PublicationError(current) is string error) return BadRequest(error);
            if ((before == "Draft" || host.Person != null || input.Host != null) &&
                !await SessionTeam.Available(db, current, initiative.InstitutionId, now, ct))
                return BadRequest("Select an available Session Host.");
            var team = supervisorsChanged ? supervisors : await db.StaffAppointment.Where(staff =>
                SessionTeam.Duties(db, current.Id).Any(duty => duty.StaffAppointmentId == staff.Id)).ToArrayAsync(ct);
            current.Status = "Published";
            if (await SessionTeam.TeamConflict(db, current, current.HostPersonId, team, ct) is { } clash) return Conflict(clash);
        }
        if (created) db.Add(current);
        else if (supervisorsChanged) db.Entry(current).Property(row => row.AttendanceRequired).IsModified = true;
        await db.SaveChangesAsync(ct);
        if (supervisorsChanged) await SessionTeam.SetSupervisors(db, current, supervisors, actor, now, ct);
        await SessionTeam.RecordChange(db, current, previousHost, previousAppointment, actor, now, before == "Published", ct);
        if (before == "Draft" && current.Status == "Published") SessionTeam.Notify(db, current, "SessionHostAssigned", now);
        if (rescheduled && host.Person == previousHost) SessionTeam.Notify(db, current, "SessionHostRescheduled", now);
        Audit(current, actor, created ? null : before, before == "Draft" && current.Status == "Published" ? "SessionPublished" :
            created ? "SessionDraftCreated" : rescheduled ? "SessionRescheduled" : "SessionEdited", Clean(input.Reason), now, previous);
        if (rescheduled) Notices(active, current, scheduleChanged ? "SessionRescheduled" : "SessionDetailsChanged", now);
        if (rescheduled && scheduleChanged)
        {
            await OperationalNotifications.ObsoleteSessionSchedule(db, current.Id, ct);
            foreach (var registration in active.Where(row => row.Status == "Confirmed"))
                OperationalNotifications.ScheduleSession(db, current, terms, registration, now, confirmation: false);
        }
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(Saved(current));
    }

    [HttpPost("Representative/{initiativeId:guid}/{sessionId:guid}/{decision}")]
    public async Task<IActionResult> Transition(Guid initiativeId, Guid sessionId, string decision, TransitionInput input, CancellationToken ct)
    {
        if (decision is not ("publish" or "cancel" or "close")) return NotFound();
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var initiative = await InitiativeWork.Lock(db, initiativeId, ct);
        if (initiative is null || !await Owns(actor, initiative.InstitutionId, ct)) return NotFound();
        var session = await Rows(db).SingleOrDefaultAsync(row => row.InitiativeId == initiative.Id && row.PublicId == sessionId, ct);
        if (session is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        var before = session.Status;
        var reason = Clean(input.Reason);
        var after = decision switch { "publish" => "Published", "cancel" => "Cancelled", _ => "Completed" };
        if (before == after) return Ok(Saved(session));
        if (input.Version != InitiativeWork.Version(session.RowVersion)) return Conflict("This session changed. Reload it before continuing.");
        if (decision == "publish")
        {
            if (before != "Draft" || await CurrentTerms(initiative, now, ct) is not { } terms)
                return Conflict("Only a future draft within an available Initiative can be published.");
            if (!FitsInitiative(terms.ParticipationMode, session.Mode))
                return Conflict("This session format is incompatible with the Initiative Delivery Mode.");
            if (PublicationError(session) is string error) return BadRequest(error);
            if (session.StartsAtUtc <= now || session.StartsAtUtc < terms.StartsAtUtc || session.EndsAtUtc > terms.EndsAtUtc)
                return BadRequest("Schedule the session in the future and within the initiative period.");
            if (!await SessionTeam.Available(db, session, initiative.InstitutionId, now, ct))
                return BadRequest("Select an available Session Host.");
            SessionTeam.Notify(db, session, "SessionHostAssigned", now);
        }
        else if (decision == "cancel")
        {
            if (reason is null) return BadRequest("Enter the cancellation reason.");
            if (before != "Draft" && (before != "Published" || session.StartsAtUtc <= now))
                return Conflict("Only drafts and upcoming published sessions can be cancelled.");
            session.CancelReason = reason;
            session.CancelledAtUtc = now;
            var active = await Active(db).Where(row => row.SessionId == session.Id).ToListAsync(ct);
            foreach (var registration in active)
            {
                InitiativeWork.Audit(db, RegistrationResource, registration.Id, actor, "Representative",
                    "RegistrationCancelledWithSession", registration.Status, after, reason, now);
                registration.Status = "Cancelled";
                registration.CancelledAtUtc = now;
                registration.CredentialHash = null;
            }
            Notices(active, session, "SessionCancelled", now);
            if (before == "Published") SessionTeam.Notify(db, session, "SessionHostCancelled", now);
            await OperationalNotifications.ObsoleteSessionSchedule(db, session.Id, ct);
        }
        else if (before != "Published" || (session.AttendanceRequired ? AttendanceQrService.WindowEnd(session) : session.EndsAtUtc) > now)
            return Conflict("A published session can close after its scheduled end and check-in window.");

        session.Status = after;
        Audit(session, actor, before, "Session" + after, reason, now);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(Saved(session));
    }

    private Task<bool> Owns(long actor, long institution, CancellationToken ct) =>
        InstitutionAccess.VerifiedInstitutions(db, actor).AnyAsync(row => row.Id == institution, ct);

    private Task<InitiativeRevision?> CurrentTerms(Initiative initiative, DateTime now, CancellationToken ct) =>
        (from row in InitiativeStaffAccess.EligibleInitiatives(db, now)
         join terms in db.Set<InitiativeRevision>() on row.CurrentRevisionId equals (long?)terms.Id
         where row.Id == initiative.Id && terms.InitiativeId == row.Id
         select terms).SingleOrDefaultAsync(ct);

    private static string? Clean(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
    private static object Saved(Session row) => new { id = row.PublicId, row.Status, version = InitiativeWork.Version(row.RowVersion) };
    private static object Snapshot(Session row) => new { row.Title, row.Mode, row.TimeZoneId, row.StartsAtUtc, row.EndsAtUtc,
        row.Venue, row.OnlineCapacity, row.InPersonCapacity, row.AttendanceRequired, row.CheckInBeforeMinutes, row.CheckInAfterMinutes };

    private void Audit(Session row, long actor, string? before, string action, string? reason, DateTime now, object? previous = null) =>
        InitiativeWork.Audit(db, SessionResource, row.Id, actor, "Representative", action, before, row.Status, reason, now,
            new { sessionId = row.PublicId, previous, session = Snapshot(row) });

    private void Notices(IEnumerable<SessionRegistration> registrations, Session session, string template, DateTime now)
    {
        var eventId = Guid.NewGuid();
        foreach (var registration in registrations)
            OperationalNotifications.Publish(db, registration.PersonId, SessionResource, session.Id, template, now, eventId, registration.Id);
    }
}
