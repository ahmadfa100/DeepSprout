using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.InitiativeWork;

namespace DeepSprout.Web.Controllers;

// Read-only dashboard summaries for the Supervisor and Institution Representative workspaces.
// Every count comes from the same records and access rules as the page it links to (attendance, excuses,
// applications, groups and reports), so a dashboard number always matches the queue it opens.
[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/workspace-dashboard")]
public sealed partial class WorkspaceDashboardController(DeepSproutV5DbContext db, AttendanceQrService attendance, TimeProvider clock) : ControllerBase
{
    private const int ScheduleSize = 6;
    private const int ActivitySize = 6;

    private sealed record Activity(string Kind, string Title, string? Detail, DateTime AtUtc, Guid? InitiativeId = null);

    // ---------------------------------------------------------------- Supervisor

    [HttpGet("Supervisor/{initiativeId:guid}")]
    public async Task<IActionResult> Supervisor(Guid initiativeId, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        var now = PersonalRecords.Now(clock);
        // The same appointment rule as the Supervisor workspace scope (api/initiative-staff/scope/Supervisor).
        var initiative = await (from appointment in InitiativeStaffAccess.Active(db, actor, "Supervisor", now)
                                join item in db.Set<Initiative>() on appointment.InitiativeId equals (long?)item.Id
                                where item.PublicId == initiativeId
                                select item).AsNoTracking().FirstOrDefaultAsync(ct);
        if (initiative is null) return NotFound();
        var id = initiative.Id;
        var terms = await db.Set<InitiativeRevision>().AsNoTracking().SingleAsync(row => row.Id == initiative.CurrentRevisionId, ct);
        var institution = await db.Set<Organization>().Where(row => row.Id == initiative.InstitutionId).Select(row => row.Name).SingleAsync(ct);

        // Students and groups.
        var accepted = await AcceptedStudents(id).CountAsync(ct);
        var placed = await InitiativeGroupRecords.CurrentStudents(db, id).Select(row => row.PersonId).Distinct().CountAsync(ct);
        var groups = InitiativeGroupRecords.Groups(db, id).Where(row => row.Status != "Archived");
        var groupCount = await groups.CountAsync(ct);
        var openGroups = await groups.CountAsync(row => row.Status == "Open", ct);
        var coaches = await ActiveCoaches(id, now).CountAsync(ct);

        // Sessions that are running now or still ahead.
        var sessions = await UpcomingSessions(db.Set<Session>().Where(row => row.InitiativeId == id), now, ct);
        var keys = sessions.Select(row => row.Id).ToList();
        var duties = await Duties(keys, id, now).ToListAsync(ct);
        var registrations = await RegistrationCounts(keys, ct);

        var checkIns = sessions.Where(row => row.AttendanceRequired && now >= AttendanceQrService.WindowStart(row) &&
                now < AttendanceQrService.WindowEnd(row) && duties.Any(duty => duty.SessionId == row.Id && duty.PersonId == actor))
            .Select(row => new
            {
                sessionId = row.PublicId, row.Title, row.Mode, row.Venue, startsAtUtc = Utc(row.StartsAtUtc),
                windowEndsAtUtc = Utc(AttendanceQrService.WindowEnd(row)),
                registrations = registrations.GetValueOrDefault(row.Id).Confirmed,
                checkedIn = registrations.GetValueOrDefault(row.Id).CheckedIn
            }).ToList();

        // Attention: only work this Supervisor can do, from the same rules as the pages that resolve it.
        var unrecorded = await UnrecordedForSupervisor(id, actor, now, ct);
        var excuses = await (from excuse in ScopedExcuses(id)
                             where excuse.Row.Status == "Submitted" && excuse.Entry.Status == "Absent" && excuse.Row.PersonId != actor
                             select excuse.Row.CreatedAtUtc).ToListAsync(ct);
        var applications = await db.Set<InitiativeApplication>().AsNoTracking()
            .Where(row => row.InitiativeId == id && row.PersonId != actor && (row.Status == "Pending" || row.Status == "Queued"))
            .GroupBy(row => row.Status).Select(group => new { group.Key, Count = group.Count() }).ToListAsync(ct);
        var coachReports = await (from report in CoachReports(id)
                                  join team in InitiativeGroupRecords.Groups(db, id) on report.GroupId equals (long?)team.Id
                                  where report.Status == "Submitted" && report.ReviewedAtUtc == null && report.AuthorPersonId != actor
                                  orderby report.SubmittedAtUtc
                                  select new { GroupName = team.Name, report.PeriodStartDate, report.PeriodEndDate,
                                      report.SubmittedAtUtc }).ToListAsync(ct);

        var activity = await SupervisorActivity(id, now, ct);
        return Ok(new
        {
            initiative = new { id = initiative.PublicId, terms.Title, institution, initiative.Status, terms.TimeZoneId,
                startsAtUtc = Utc(terms.StartsAtUtc), endsAtUtc = Utc(terms.EndsAtUtc) },
            nowUtc = Utc(now),
            students = new { accepted, placed, unassigned = Math.Max(0, accepted - placed) },
            groups = new { total = groupCount, open = openGroups, coaches },
            attention = new
            {
                checkIns,
                unrecorded,
                excuses = new { count = excuses.Count, oldestAtUtc = Utc(excuses.Count == 0 ? (DateTime?)null : excuses.Min()) },
                applications = new { pending = applications.Where(row => row.Key == "Pending").Sum(row => row.Count),
                    queued = applications.Where(row => row.Key == "Queued").Sum(row => row.Count) },
                coachReports = coachReports.Select(row => new { group = row.GroupName, from = row.PeriodStartDate,
                    to = row.PeriodEndDate, submittedAtUtc = Utc(row.SubmittedAtUtc) })
            },
            schedule = sessions.Where(row => row.EndsAtUtc > now).Take(ScheduleSize)
                .Select(row => ScheduleRow(row, null, duties.Where(duty => duty.SessionId == row.Id).ToList(), actor,
                    registrations.GetValueOrDefault(row.Id).Confirmed, now)),
            activity = activity.Select(ActivityView)
        });
    }

    // ---------------------------------------------------------------- shared queries

    // Accepted students of an Initiative (one accepted application per person and Initiative).
    private IQueryable<InitiativeApplication> AcceptedStudents(long initiativeId) =>
        from application in db.Set<InitiativeApplication>().AsNoTracking()
        join person in db.Set<Person>() on application.PersonId equals person.Id
        where application.InitiativeId == initiativeId && application.Status == "Accepted" && person.Status == "Active"
        select application;

    // Coaches with an active appointment who are assigned to at least one current group.
    private IQueryable<long> ActiveCoaches(long initiativeId, DateTime now) =>
        (from team in InitiativeGroupRecords.Groups(db, initiativeId)
         join appointment in InitiativeStaffAccess.Active(db, "Coach", now) on team.CoachStaffAppointmentId equals (long?)appointment.Id
         where team.Status != "Archived" && appointment.InitiativeId == initiativeId && team.CoachPersonId == appointment.PersonId
         select appointment.Id).Distinct();

    private IQueryable<OperationalReport> CoachReports(long initiativeId) =>
        db.Set<OperationalReport>().AsNoTracking().Where(row => row.Kind == "Coach" && row.ExperienceId == null &&
            (row.InitiativeId == null || row.InitiativeId == initiativeId) &&
            InitiativeGroupRecords.Groups(db, initiativeId).Any(team => team.Id == row.GroupId));

    // Excuses linked to an Initiative session through the student's own registration (as in InitiativeExcusesController).
    private sealed class ExcuseRow
    {
        public required AbsenceExcuse Row { get; init; }
        public required Attendance Entry { get; init; }
        public required Session Session { get; init; }
    }
    private IQueryable<ExcuseRow> ScopedExcuses(long initiativeId) =>
        from excuse in db.Set<AbsenceExcuse>().AsNoTracking()
        join entry in db.Attendance on excuse.AttendanceId equals entry.Id
        join registration in db.SessionRegistration on entry.RegistrationId equals (long?)registration.Id
        join session in InitiativeSessions.Rows(db) on entry.SessionId equals session.Id
        where session.InitiativeId == initiativeId && session.Status != "Draft" && registration.SessionId == session.Id &&
            registration.PersonId == excuse.PersonId && entry.PersonId == excuse.PersonId
        select new ExcuseRow { Row = excuse, Entry = entry, Session = session };

    // Published sessions that have not ended yet, plus those whose check-in window is still open.
    private static async Task<List<Session>> UpcomingSessions(IQueryable<Session> scope, DateTime now, CancellationToken ct)
    {
        var earliest = now.AddDays(-1);
        var rows = await scope.AsNoTracking().Where(row => row.ExperienceId == null && row.Purpose == "Session" &&
                row.MeetingAudience == null && row.MeetingAudiencePersonId == null && row.Status == "Published" && row.EndsAtUtc > earliest)
            .OrderBy(row => row.StartsAtUtc).ThenBy(row => row.Id).Take(40).ToListAsync(ct);
        return rows.Where(row => row.EndsAtUtc > now || AttendanceQrService.WindowEnd(row) > now).ToList();
    }

    private sealed record Duty(long SessionId, long? PersonId);
    private IQueryable<Duty> Duties(List<long> sessions, long? initiativeId, DateTime now) =>
        from duty in db.SessionDuty.AsNoTracking()
        join staff in attendance.Supervisors(initiativeId, now) on duty.StaffAppointmentId equals staff.Id
        where sessions.Contains(duty.SessionId) && duty.Status == "Active" && duty.RevokedAtUtc == null && duty.AssignedAtUtc <= now
        select new Duty(duty.SessionId, staff.PersonId);

    private record struct Registrations(int Confirmed, int CheckedIn);
    private async Task<Dictionary<long, Registrations>> RegistrationCounts(List<long> sessions, CancellationToken ct)
    {
        var rows = await (from registration in db.SessionRegistration.AsNoTracking()
                          where sessions.Contains(registration.SessionId) && registration.Status == "Confirmed"
                          select new { registration.SessionId, checkedIn = db.Attendance.Any(entry => entry.RegistrationId == registration.Id &&
                              entry.SessionId == registration.SessionId && (entry.Status == "Present" || entry.Status == "Late")) })
            .ToListAsync(ct);
        return rows.GroupBy(row => row.SessionId).ToDictionary(group => group.Key,
            group => new Registrations(group.Count(), group.Count(row => row.checkedIn)));
    }

    // Completed sessions on this Supervisor's duty whose confirmed registrations still have no recorded outcome.
    private async Task<List<object>> UnrecordedForSupervisor(long initiativeId, long actor, DateTime now, CancellationToken ct)
    {
        var mine = from duty in db.SessionDuty
                   join staff in attendance.Supervisors(initiativeId, now) on duty.StaffAppointmentId equals staff.Id
                   where staff.PersonId == actor && duty.Status == "Active" && duty.RevokedAtUtc == null && duty.AssignedAtUtc <= now
                   select duty.SessionId;
        var rows = await (from registration in db.SessionRegistration.AsNoTracking()
                          join session in InitiativeSessions.Rows(db) on registration.SessionId equals session.Id
                          where session.InitiativeId == initiativeId && session.AttendanceRequired &&
                              (session.Status == "Published" || session.Status == "Completed") && session.EndsAtUtc <= now &&
                              mine.Contains(session.Id) && registration.Status == "Confirmed" &&
                              !db.Attendance.Any(entry => entry.RegistrationId == registration.Id && entry.SessionId == session.Id &&
                                  entry.PersonId == registration.PersonId && entry.Status != "NotRecorded")
                          group registration by new { session.PublicId, session.Title, session.StartsAtUtc, session.EndsAtUtc, session.CheckInAfterMinutes }
                          into sessionGroup
                          select new { sessionGroup.Key.PublicId, sessionGroup.Key.Title, sessionGroup.Key.StartsAtUtc, sessionGroup.Key.EndsAtUtc,
                              sessionGroup.Key.CheckInAfterMinutes, count = sessionGroup.Count() }).ToListAsync(ct);
        // Absences can be recorded once the check-in window has closed (AttendanceQrService.WindowEnd).
        return rows.Where(row => row.EndsAtUtc.AddMinutes(row.CheckInAfterMinutes) <= now).OrderByDescending(row => row.StartsAtUtc)
            .Select(row => (object)new { sessionId = row.PublicId, row.Title, startsAtUtc = Utc(row.StartsAtUtc), row.count }).ToList();
    }

    private static object ScheduleRow(Session row, (Guid Id, string Title)? initiative, List<Duty> duties, long? actor, int registrations, DateTime now) => new
    {
        sessionId = row.PublicId, row.Title, row.Mode, row.Venue, row.TimeZoneId,
        initiativeId = initiative?.Id, initiative = initiative?.Title,
        startsAtUtc = Utc(row.StartsAtUtc), endsAtUtc = Utc(row.EndsAtUtc), row.AttendanceRequired, registrations,
        state = now >= row.StartsAtUtc && now < row.EndsAtUtc ? "InProgress" :
            row.AttendanceRequired && now >= AttendanceQrService.WindowStart(row) && now < AttendanceQrService.WindowEnd(row) ? "CheckInOpen" : "Scheduled",
        needsSupervisor = row.AttendanceRequired && duties.Count == 0,
        onDuty = actor.HasValue && duties.Any(duty => duty.PersonId == actor)
    };

    private static object ActivityView(Activity row) => new { row.Kind, row.Title, row.Detail, atUtc = Utc(row.AtUtc), row.InitiativeId };

    private async Task<List<Activity>> SupervisorActivity(long initiativeId, DateTime now, CancellationToken ct)
    {
        var events = new List<Activity>();
        var reports = await (from report in db.Set<OperationalReport>().AsNoTracking()
                             join team in InitiativeGroupRecords.Groups(db, initiativeId) on report.GroupId equals (long?)team.Id into teams
                             from team in teams.DefaultIfEmpty()
                             where report.Status == "Submitted" && report.SubmittedAtUtc <= now && report.ExperienceId == null &&
                                 (report.Kind == "InitiativeSupervisor" && report.InitiativeId == initiativeId && report.GroupId == null ||
                                  report.Kind == "Coach" && team != null && (report.InitiativeId == null || report.InitiativeId == initiativeId))
                             orderby report.SubmittedAtUtc descending
                             select new { report.Kind, GroupName = team == null ? null : team.Name, report.PeriodStartDate, report.PeriodEndDate,
                                 report.SubmittedAtUtc }).Take(ActivitySize).ToListAsync(ct);
        events.AddRange(reports.Select(row => new Activity("report",
            row.Kind == "Coach" ? "Coach report submitted" : "Supervisor summary submitted",
            (row.GroupName is null ? "" : row.GroupName + " · ") + Period(row.PeriodStartDate, row.PeriodEndDate), row.SubmittedAtUtc!.Value)));
        var excuses = await (from excuse in ScopedExcuses(initiativeId)
                             where excuse.Row.RecommendedAtUtc != null || excuse.Row.DecidedAtUtc != null
                             orderby (excuse.Row.DecidedAtUtc ?? excuse.Row.RecommendedAtUtc) descending
                             select new { excuse.Session.Title, excuse.Row.Status, excuse.Row.RecommendedAtUtc, excuse.Row.DecidedAtUtc })
            .Take(ActivitySize).ToListAsync(ct);
        events.AddRange(excuses.Select(row => row.DecidedAtUtc is { } decided
            ? new Activity("excuse", "Excuse " + (row.Status == "Accepted" ? "accepted" : "rejected"), row.Title, decided)
            : new Activity("excuse", "Excuse recommendation sent", row.Title, row.RecommendedAtUtc!.Value)));
        var recorded = await (from entry in db.Attendance.AsNoTracking()
                              join session in InitiativeSessions.Rows(db) on entry.SessionId equals session.Id
                              where session.InitiativeId == initiativeId && entry.RegistrationId != null && entry.Status != "NotRecorded" &&
                                  entry.RecordedAtUtc <= now
                              group entry by new { session.Id, session.Title } into sessionGroup
                              select new { sessionGroup.Key.Title, at = sessionGroup.Max(item => item.RecordedAtUtc), count = sessionGroup.Count() })
            .OrderByDescending(row => row.at).Take(ActivitySize).ToListAsync(ct);
        events.AddRange(recorded.Select(row => new Activity("attendance", "Attendance recorded",
            row.Title + " · " + row.count + (row.count == 1 ? " student" : " students"), row.at)));
        return events.OrderByDescending(row => row.AtUtc).Take(ActivitySize).ToList();
    }

    private static string Period(DateOnly from, DateOnly to) => from == to ? from.ToString("d MMM") :
        from.Month == to.Month ? $"{from.Day}–{to:d MMM}" : $"{from:d MMM} – {to:d MMM}";
}
