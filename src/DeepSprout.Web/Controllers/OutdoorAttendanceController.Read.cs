using DeepSprout.Domain.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.AttendanceQrService;
using static DeepSprout.Web.Services.OutdoorActivitySchedule;

namespace DeepSprout.Web.Controllers;

public sealed partial class OutdoorAttendanceController
{
    [HttpGet("{view}")]
    public async Task<IActionResult> Roster(Guid activityId, string view, CancellationToken ct)
    {
        if (view is not ("owned" or "assigned")) return NotFound();
        if (await Actor(ct) is not { } actor) return Unauthorized();
        var activity = await db.Set<Experience>().AsNoTracking().SingleOrDefaultAsync(row => row.PublicId == activityId, ct);
        if (activity is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        var owner = view == "owned";
        var staff = Supervisors(db, activity.Id, now);
        if (owner ? !await Owns(activity, actor, ct) :
            (activity.Status is not ("Published" or "Completed") || !await staff.AnyAsync(row => row.PersonId == actor, ct) ||
                !await db.Set<Organization>().AnyAsync(org => org.Id == activity.OrganizationId &&
                    org.Kind == "Institution" && org.Status == "Verified", ct)))
            return NotFound();
        var terms = await CurrentTerms(activity, ct);
        var sessions = await Sessions(db, activity.Id).AsNoTracking().OrderBy(row => row.StartsAtUtc).ThenBy(row => row.Id).ToListAsync(ct);
        var duties = await (from app in staff.AsNoTracking()
                            join person in db.Set<Person>() on app.PersonId equals (long?)person.Id
                            join duty in db.Set<SessionDuty>().Where(row => row.Status == "Active" && row.RevokedAtUtc == null &&
                                row.AssignedAtUtc <= now) on app.Id equals duty.StaffAppointmentId into assigned
                            from duty in assigned.DefaultIfEmpty()
                            where owner || person.Id == actor
                            select new { app.PublicId, Person = person.DisplayName, SessionId = (long?)duty.SessionId }).ToListAsync(ct);
        var options = owner ? await SessionTeam.Options(db, null, actor, now, ct, activity.Id) : [];
        var appointments = await staff.ToDictionaryAsync(row => row.Id, ct);
        var hosts = await db.Person.Where(person => person.Status == "Active" &&
            db.Session.Any(row => row.ExperienceId == activity.Id && row.HostPersonId == person.Id))
            .ToDictionaryAsync(row => row.Id, row => row.DisplayName, ct);
        var hostNames = new Dictionary<long, string>();
        foreach (var row in sessions.Where(row => row.HostPersonId != null))
            if (await SessionTeam.Available(db, row, activity.OrganizationId, now, ct) &&
                hosts.TryGetValue(row.HostPersonId!.Value, out var name))
                hostNames[row.Id] = name;
        if (!owner) sessions = sessions.Where(row => duties.Any(duty => duty.SessionId == row.Id) ||
            row.HostPersonId == actor && row.HostStaffAppointmentId is long appointment &&
                appointments.ContainsKey(appointment) && hostNames.ContainsKey(row.Id)).ToList();
        var eligiblePeople = bookings.EligiblePeople();
        var confirmed = await (from booking in db.Set<ExperienceBooking>().AsNoTracking()
                               join person in db.Set<Person>() on booking.PersonId equals person.Id
                               join pinned in db.Set<ExperienceRevision>() on booking.RevisionId equals pinned.Id
                               where booking.ExperienceId == activity.Id && pinned.ExperienceId == activity.Id &&
                                   booking.Status == "Confirmed"
                               orderby person.DisplayName, booking.Id
                               select new { booking, person.DisplayName, pinned,
                                   eligible = eligiblePeople.Any(account => account.Id == person.Id) }).ToListAsync(ct);
        var sessionIds = sessions.Select(row => row.Id).ToArray();
        var facts = await (from record in db.Set<Attendance>().AsNoTracking()
                           join booking in db.Set<ExperienceBooking>() on record.BookingId equals (long?)booking.Id
                           where sessionIds.Contains(record.SessionId) && booking.ExperienceId == activity.Id &&
                               booking.PersonId == record.PersonId && record.RegistrationId == null && record.RecordedAtUtc <= now &&
                               booking.ConfirmedAtUtc != null && booking.ConfirmedAtUtc <= record.RecordedAtUtc &&
                               (booking.Status == "Confirmed" || booking.Status == "Cancelled" &&
                                   booking.ConfirmedAtUtc != null && booking.CancelledAtUtc > record.RecordedAtUtc)
                           select record).ToListAsync(ct);
        var audit = await AttendanceHistory(activity.Id, sessionIds, ct);
        var completion = owner && activity.Kind == "Camp" ? await (from row in db.Set<Completion>().AsNoTracking()
            join booking in db.Set<ExperienceBooking>() on row.BookingId equals (long?)booking.Id
            where booking.ExperienceId == activity.Id && row.PersonId == booking.PersonId && row.Kind == "Camp"
            select row).ToListAsync(ct) : [];
        var incidentCounts = owner ? await db.Set<ProviderIncident>().Where(row => row.ExperienceId == activity.Id)
            .GroupBy(row => row.Status).Select(group => new { status = group.Key, count = group.Count() }).ToListAsync(ct) : [];
        return Ok(new
        {
            activityId, title = terms?.Title, activity.Kind, activity.Status, terms?.TimeZoneId, isOwner = owner, team = options,
            canPrepare = owner && sessions.Count == 0 && terms != null && (activity.Status is "Published" or "Completed"),
            confirmed = owner ? confirmed.Count : (int?)null,
            sessions = sessions.Select(session =>
            {
                var canSeeAttendance = owner || duties.Any(duty => duty.SessionId == session.Id);
                var canRecord = !owner && canSeeAttendance && CanWriteAttendance(activity, session);
                var records = facts.Where(row => canSeeAttendance && row.SessionId == session.Id).ToDictionary(row => row.BookingId!.Value);
                var roster = confirmed.Where(_ => canSeeAttendance).Select(row =>
                {
                    var fact = records.GetValueOrDefault(row.booking.Id);
                    var mode = Mode(session, row.booking);
                    var allowed = canRecord && row.booking.PersonId != actor && row.eligible &&
                        row.booking.ConfirmedAtUtc <= now && mode != null;
                    var draft = OutdoorActivityTerms.Read(row.pinned.PublishedSnapshotJson);
                    var criterion = activity.Kind == "Camp" ? draft?.Sessions?.FirstOrDefault(item =>
                        item?.Id != null && SessionId(activityId, item.Id) == session.PublicId)?.Criteria : null;
                    return new
                    {
                        bookingId = row.booking.PublicId, row.DisplayName, mode, status = fact?.Status ?? "NotRecorded",
                        available = session.AttendanceRequired && session.Status != "Cancelled" && mode != null,
                        fact?.Method, fact?.OutcomeCode, criterion, version = fact == null ? null : InitiativeWork.Version(fact.RowVersion),
                        canRecord = allowed, canEvaluate = allowed && fact?.Status is ("Present" or "Late") &&
                            now >= session.EndsAtUtc && !string.IsNullOrWhiteSpace(criterion),
                        history = audit.Where(row => row.ResourceId == fact?.Id)
                    };
                }).ToList();
                return new
                {
                    id = session.PublicId, session.Title, session.Mode, session.Status, session.AttendanceRequired,
                    hostName = hostNames.GetValueOrDefault(session.Id), hostUnavailable = session.HostPersonId != null && !hostNames.ContainsKey(session.Id),
                    meetingLink = owner || session.HostPersonId == actor && hostNames.ContainsKey(session.Id) &&
                        activity.Status == "Published" && session.Status == "Published" && session.EndsAtUtc > now
                        ? InitiativeSessions.MeetingLink(session.ProtectedLinkRef) : null,
                    canEditTeam = owner && activity.Status == "Published" && session.Status == "Published",
                    host = owner ? session.HostStaffAppointmentId is long hostId && appointments.TryGetValue(hostId, out var hostAppointment)
                        ? hostAppointment.PublicId.ToString() : session.HostPersonId == actor ? "self" : null : null,
                    version = InitiativeWork.Version(session.RowVersion), canSeeAttendance,
                    startsAtUtc = Utc(session.StartsAtUtc), endsAtUtc = Utc(session.EndsAtUtc), session.TimeZoneId,
                    canVerify = canRecord && session.Status == "Published" && activity.Status == "Published" &&
                        now >= WindowStart(session) && now < WindowEnd(session),
                    canRecordManual = canRecord && now >= session.StartsAtUtc,
                    canRecordAbsence = canRecord && now >= WindowEnd(session),
                    supervisors = owner ? duties.DistinctBy(row => row.PublicId).Select(row => new { id = row.PublicId,
                        row.Person, assigned = duties.Any(duty => duty.PublicId == row.PublicId && duty.SessionId == session.Id) }) : null,
                    needsSupervisor = owner && session.AttendanceRequired && !duties.Any(duty => duty.SessionId == session.Id),
                    present = records.Values.Count(row => row.Status == "Present"),
                    late = records.Values.Count(row => row.Status == "Late"),
                    absent = records.Values.Count(row => row.Status == "Absent"),
                    notRecorded = roster.Count(row => row.available && row.status == "NotRecorded"),
                    unavailable = roster.Count(row => !row.available),
                    roster
                };
            }),
            completions = owner && activity.Kind == "Camp" ? confirmed.Select(row =>
            {
                var decision = completion.SingleOrDefault(item => item.BookingId == row.booking.Id);
                var rule = OutdoorCampCompletion.PublishedCriteria(activityId, row.pinned);
                var available = OutdoorCampCompletion.HasSessionEvidencePath(rule, activity, row.booking, sessions);
                return new { bookingId = row.booking.PublicId, row.DisplayName,
                    status = decision?.Status ?? (available ? "Pending" : "Unavailable"),
                    evaluatedAtUtc = Utc(decision?.EvaluatedAtUtc), revision = row.pinned.RevisionNo };
            }) : null,
            incidentCounts
        });
    }

    [HttpGet("mine/{bookingId:guid}")]
    public async Task<IActionResult> Mine(Guid activityId, Guid bookingId, CancellationToken ct)
    {
        if (await Actor(ct) is not { } actor) return Unauthorized();
        if (!await bookings.EligiblePeople().AnyAsync(row => row.Id == actor, ct)) return Forbid();
        var owned = await (from booking in db.Set<ExperienceBooking>().AsNoTracking()
                           join activity in db.Set<Experience>() on booking.ExperienceId equals activity.Id
                           join org in db.Set<Organization>() on activity.OrganizationId equals org.Id
                           where activity.PublicId == activityId && org.Kind == "Institution" && booking.PublicId == bookingId &&
                               booking.PersonId == actor
                           select new { activity, booking, verified = org.Status == "Verified" }).SingleOrDefaultAsync(ct);
        if (owned is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        var facts = await db.Set<Attendance>().AsNoTracking().Where(row => row.BookingId == owned.booking.Id &&
            row.PersonId == actor && row.RegistrationId == null && row.RecordedAtUtc <= now &&
            owned.booking.ConfirmedAtUtc != null && owned.booking.ConfirmedAtUtc <= row.RecordedAtUtc &&
            (owned.booking.Status == "Confirmed" || owned.booking.Status == "Cancelled" &&
                owned.booking.CancelledAtUtc > row.RecordedAtUtc)).ToListAsync(ct);
        var sessionIds = facts.Select(row => row.SessionId).ToArray();
        var sessions = await Sessions(db, owned.activity.Id).AsNoTracking().Where(row => sessionIds.Contains(row.Id) ||
            owned.booking.Status == "Confirmed" && row.Status != "Cancelled").OrderBy(row => row.StartsAtUtc).ToListAsync(ct);
        var staff = Supervisors(db, owned.activity.Id, now);
        var activeDuties = await (from app in staff
                                  join duty in db.Set<SessionDuty>() on app.Id equals duty.StaffAppointmentId
                                  where duty.Status == "Active" && duty.RevokedAtUtc == null && duty.AssignedAtUtc <= now
                                  select duty.SessionId).Distinct().ToListAsync(ct);
        var completion = owned.activity.Kind == "Camp" ? await CampDecision(owned.booking, ct) : null;
        var terms = await PinnedTerms(owned.booking, ct);
        var criteria = OutdoorCampCompletion.PublishedCriteria(activityId, terms);
        var available = owned.verified && OutdoorCampCompletion.HasSessionEvidencePath(criteria, owned.activity, owned.booking, sessions);
        return Ok(new
        {
            bookingId, owned.booking.Status, isCamp = owned.activity.Kind == "Camp",
            completion = completion?.EvaluatorPersonId != null && completion.EvaluatedAtUtc <= now ? completion.Status :
                available ? "Pending" : "Unavailable",
            completedAtUtc = Utc(completion?.EvaluatedAtUtc),
            birdhousePending = completion?.Status == "Completed" && OutdoorCampCompletion.BirdhousePending(completion.BasisJson),
            sessions = sessions.Select(session =>
            {
                var fact = facts.SingleOrDefault(row => row.SessionId == session.Id);
                var mode = Mode(session, owned.booking);
                var needsSupervisor = !activeDuties.Contains(session.Id) || !owned.verified;
                return new
                {
                    sessionId = session.PublicId, session.Title, mode, status = fact?.Status ?? "NotRecorded", fact?.Method,
                    opensAtUtc = Utc(WindowStart(session)), closesAtUtc = Utc(WindowEnd(session)), session.TimeZoneId,
                    needsSupervisor, available = session.AttendanceRequired && mode != null && session.Status != "Cancelled",
                    meetingLink = owned.verified && owned.booking.Status == "Confirmed" && owned.activity.Status == "Published" &&
                        session.Status == "Published" && session.EndsAtUtc > now && now >= session.StartsAtUtc.AddHours(-24) &&
                        mode == "Online" ? InitiativeSessions.MeetingLink(session.ProtectedLinkRef) : null,
                    canIssue = owned.booking.Status == "Confirmed" && owned.activity.Status == "Published" &&
                        session.Status == "Published" && session.AttendanceRequired && !needsSupervisor && mode == "InPerson" &&
                        (fact is null || fact.Status == "NotRecorded") && owned.booking.ConfirmedAtUtc <= now &&
                        now >= WindowStart(session) && now < WindowEnd(session)
                };
            })
        });
    }

    private sealed record HistoryRow(long ResourceId, string Action, string? BeforeStatus, string? AfterStatus,
        string? Reason, DateTime? AtUtc, string Actor);

    private Task<HistoryRow[]> AttendanceHistory(long activity, long[] sessions, CancellationToken ct) =>
        History(Resource, from fact in db.Set<Attendance>() join booking in db.Set<ExperienceBooking>()
            on fact.BookingId equals (long?)booking.Id where booking.ExperienceId == activity && fact.PersonId == booking.PersonId &&
                fact.RegistrationId == null && sessions.Contains(fact.SessionId) select fact.Id, ct);

    private Task<HistoryRow[]> History(string resource, long[] ids, CancellationToken ct) =>
        History(resource, db.Set<AuditEvent>().Where(row => row.ResourceKind == resource && ids.Contains(row.ResourceId))
            .Select(row => row.ResourceId), ct);

    private Task<HistoryRow[]> History(string resource, IQueryable<long> ids, CancellationToken ct) =>
        (from row in db.Set<AuditEvent>().AsNoTracking()
         join actor in db.Set<Person>() on row.ActorPersonId equals (long?)actor.Id
         where row.ResourceKind == resource && ids.Contains(row.ResourceId)
         orderby row.Id
         select new HistoryRow(row.ResourceId,row.Action,row.BeforeStatus,row.AfterStatus,row.Reason,
             DateTime.SpecifyKind(row.AtUtc, DateTimeKind.Utc),actor.DisplayName)).ToArrayAsync(ct);
}
