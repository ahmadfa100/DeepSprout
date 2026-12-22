using DeepSprout.Domain.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.InitiativeWork;

namespace DeepSprout.Web.Controllers;

public sealed partial class InitiativeReportsController
{
    private sealed record ReportInitiative(Initiative Initiative, string Title);
    private sealed record SessionSource(long SessionId, long PersonId, string Registration, string Mode, string? Status,
        string? Method, string? Excuse);
    private sealed record OutdoorSource(long ActivityId, long PersonId, string Status, bool Attended, string? Completion);

    [HttpGet("institution/{institutionId:guid}")]
    public async Task<IActionResult> InstitutionReport(Guid institutionId, [FromQuery] Guid? initiative, [FromQuery] DateOnly? from,
        [FromQuery] DateOnly? to, [FromQuery] string tab = "work", [FromQuery] Guid? record = null, CancellationToken ct = default)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var institution = await InstitutionAccess.VerifiedInstitutions(db, actor).AsNoTracking()
            .SingleOrDefaultAsync(row => row.PublicId == institutionId, ct);
        if (institution is null) return NotFound();

        var now = PersonalRecords.Now(clock);
        var today = DateOnly.FromDateTime(now);
        var end = to ?? today;
        var start = from ?? end.AddDays(-Math.Min(29, end.DayNumber));
        if (!ValidPeriod(start, end, now)) return BadRequest("Choose a valid reporting period ending today or earlier.");

        var initiatives = await (from item in db.Set<Initiative>().AsNoTracking()
                                 join revision in db.Set<InitiativeRevision>()
                                     on new { item.CurrentRevisionId, InitiativeId = item.Id }
                                     equals new { CurrentRevisionId = (long?)revision.Id, revision.InitiativeId }
                                 where item.InstitutionId == institution.Id
                                 orderby revision.Title, item.Id
                                 select new ReportInitiative(item, revision.Title)).ToListAsync(ct);
        var selected = initiatives.Where(row => !initiative.HasValue || row.Initiative.PublicId == initiative).ToList();
        if (initiative.HasValue && selected.Count == 0) return NotFound();
        // One Initiative at a time is always available. Combining several Initiatives is a Growth report.
        if (!initiative.HasValue && initiatives.Count > 1 && !await entitlements.CrossInitiativeReportsAllowed(institution.Id, ct))
            return Entitlements.Limit(this, "Reports across several Initiatives are part of Organization Growth. Choose one Initiative to see its report.", "growth");
        if (tab is not ("work" or "participation" or "supervisors" or "session" or "outdoor") ||
            (tab is "session" or "outdoor") && !record.HasValue) return NotFound();

        object? content = tab switch
        {
            "work" => await InstitutionWork(selected, start, end, now, record, ct),
            "participation" => await InstitutionParticipation(institution.Id, selected, initiative.HasValue, start, end, now, null, null, ct),
            "session" => await InstitutionParticipation(institution.Id, selected, initiative.HasValue, start, end, now, record, null, ct),
            "outdoor" => await InstitutionParticipation(institution.Id, selected, initiative.HasValue, start, end, now, null, record, ct),
            "supervisors" => await InstitutionSummaries(selected, start, end, record, ct),
            _ => null
        };
        if (content is null) return NotFound();
        return Ok(new
        {
            from = start, to = end, today,
            initiatives = initiatives.Select(row => new { id = row.Initiative.PublicId, row.Title }),
            content
        });
    }

    private async Task<object?> InstitutionWork(List<ReportInitiative> initiatives, DateOnly from, DateOnly to, DateTime now,
        Guid? assignment, CancellationToken ct)
    {
        var initiativeIds = initiatives.Select(row => row.Initiative.Id).ToArray();
        // Appointments are Initiative-wide. Assignments do not have a Supervisor field.
        var staff = await (from appointment in db.Set<StaffAppointment>()
                           join person in db.Set<Person>() on appointment.PersonId equals (long?)person.Id
                           where appointment.InitiativeId.HasValue && initiativeIds.Contains(appointment.InitiativeId.Value) &&
                               appointment.ExperienceId == null && appointment.Role == "Supervisor" && appointment.Status == "Active" &&
                               appointment.AcceptedAtUtc <= now && appointment.EndedAtUtc == null && person.Status == "Active"
                           orderby person.DisplayName
                           select new { InitiativeId = appointment.InitiativeId!.Value, person.DisplayName }).ToListAsync(ct);
        var supervisors = staff.ToLookup(row => row.InitiativeId, row => row.DisplayName);
        var assignments = new List<object>();
        var allSources = new List<Source>();
        foreach (var item in initiatives)
        {
            var initiative = item.Initiative;
            var groups = InitiativeGroupRecords.Groups(db, initiative.Id);
            var sources = await SourceRows(groups, initiative.Id, from, to, null, ct, assignment);
            foreach (var rows in sources.GroupBy(row => row.AssignmentId))
            {
                var first = rows.First();
                var heading = new { id = first.AssignmentId, first.Title, initiative = item.Title, first.GroupName,
                    supervisors = supervisors[initiative.Id].Distinct(), dueAtUtc = Utc(first.DueAtUtc),
                    status = first.AssignmentStatus, metrics = Count(rows.ToList(), now),
                    taskStatuses = rows.Select(row => row.Status).Distinct() };
                if (assignment.HasValue)
                {
                    var instructions = await db.Set<Assignment>().Where(row => row.PublicId == first.AssignmentId)
                        .Select(row => row.Instructions).SingleAsync(ct);
                    return new { heading, instructions, rows = rows.Select(row => new
                    {
                        row.Student, row.Status, row.Attempts, row.PhysicalReceipts, row.AwaitingReceipt,
                        row.PendingReview, overdue = row.IsOverdue(now)
                    }) };
                }
                assignments.Add(heading);
            }
            allSources.AddRange(sources);
        }
        return assignment.HasValue ? null : new { assignments, metrics = Count(allSources, now) };
    }

    private IQueryable<SessionSource> SessionSources(IQueryable<Session> sessions) =>
        from registration in db.SessionRegistration.AsNoTracking()
        join session in sessions on registration.SessionId equals session.Id
        join fact in db.Attendance.Where(row => row.BookingId == null)
            on new { RegistrationId = (long?)registration.Id, registration.SessionId, registration.PersonId }
            equals new { fact.RegistrationId, fact.SessionId, fact.PersonId } into facts
        from fact in facts.DefaultIfEmpty()
        where registration.Status == "Confirmed" || fact != null
        select new SessionSource(registration.SessionId, registration.PersonId, registration.Status, registration.Mode,
            fact == null ? null : fact.Status, fact == null ? null : fact.Method,
            db.Set<AbsenceExcuse>().Where(row => row.AttendanceId == fact!.Id && row.PersonId == registration.PersonId)
                .Select(row => row.Status).FirstOrDefault());

    private IQueryable<OutdoorSource> OutdoorSources(IQueryable<long> activities, DateTime now) =>
        from booking in db.Set<ExperienceBooking>().AsNoTracking()
        join pinned in db.Set<ExperienceRevision>() on booking.RevisionId equals pinned.Id
        where activities.Contains(booking.ExperienceId) && pinned.ExperienceId == booking.ExperienceId
        select new OutdoorSource(booking.ExperienceId, booking.PersonId, booking.Status,
            (from fact in db.Attendance
             join session in db.Session on fact.SessionId equals session.Id
             where session.ExperienceId == booking.ExperienceId && session.InitiativeId == null && session.Purpose == "Session" &&
                 fact.BookingId == booking.Id && fact.PersonId == booking.PersonId && fact.RegistrationId == null &&
                 (fact.Status == "Present" || fact.Status == "Late") && fact.RecordedAtUtc <= now &&
                 booking.ConfirmedAtUtc <= fact.RecordedAtUtc &&
                 (booking.Status == "Confirmed" || booking.Status == "Cancelled" && booking.CancelledAtUtc > fact.RecordedAtUtc)
             select fact.Id).Any(),
            db.Set<Completion>().Where(row => row.BookingId == booking.Id && row.PersonId == booking.PersonId && row.Kind == "Camp")
                .Select(row => row.Status).FirstOrDefault());

    private async Task<object?> InstitutionParticipation(long institutionId, List<ReportInitiative> selected, bool initiativeOnly,
        DateOnly from, DateOnly to, DateTime now, Guid? sessionId, Guid? activityId, CancellationToken ct)
    {
        var start = from.ToDateTime(TimeOnly.MinValue);
        var end = to.AddDays(1).ToDateTime(TimeOnly.MinValue);
        var scope = selected.ToDictionary(row => row.Initiative.Id);
        var initiativeIds = scope.Keys.ToArray();
        var sessions = InitiativeSessions.Rows(db).AsNoTracking().Where(row => initiativeIds.Contains(row.InitiativeId!.Value) &&
            row.StartsAtUtc >= start && row.StartsAtUtc < end &&
            (row.Status == "Published" || row.Status == "Completed" ||
             row.Status == "Cancelled" && db.Attendance.Any(fact => fact.SessionId == row.Id)) &&
            (!sessionId.HasValue || row.PublicId == sessionId));
        var outdoor = from activity in db.Set<Experience>().AsNoTracking()
                      join revision in db.Set<ExperienceRevision>()
                          on new { activity.CurrentRevisionId, ExperienceId = activity.Id }
                          equals new { CurrentRevisionId = (long?)revision.Id, revision.ExperienceId }
                      where activity.OrganizationId == institutionId &&
                          (!initiativeOnly || activity.InitiativeId.HasValue && initiativeIds.Contains(activity.InitiativeId.Value)) &&
                          revision.StartsAtUtc >= start && revision.StartsAtUtc < end &&
                          (!activityId.HasValue || activity.PublicId == activityId)
                      select new { activity.Id, activity.PublicId, activity.InitiativeId, activity.Kind, activity.Status,
                          revision.Title, revision.StartsAtUtc, revision.TimeZoneId };

        if (sessionId.HasValue)
        {
            var session = await sessions.SingleOrDefaultAsync(ct);
            if (session is null) return null;
            var rows = await SessionSources(sessions).ToListAsync(ct);
            var names = await ParticipantNames(rows.Select(row => row.PersonId), ct);
            return new { session.Title, session.Status, session.AttendanceRequired, session.TimeZoneId,
                startsAtUtc = Utc(session.StartsAtUtc), initiativeId = scope[session.InitiativeId!.Value].Initiative.PublicId,
                initiative = scope[session.InitiativeId.Value].Title,
                rows = rows.Select(row => new { participant = names[row.PersonId], row.Registration, row.Mode,
                    status = row.Status ?? "NotRecorded", row.Method, row.Excuse }).OrderBy(row => row.participant) };
        }
        if (activityId.HasValue)
        {
            var activity = await outdoor.SingleOrDefaultAsync(ct);
            if (activity is null) return null;
            var rows = await OutdoorSources(outdoor.Select(row => row.Id), now).ToListAsync(ct);
            var names = await ParticipantNames(rows.Select(row => row.PersonId), ct);
            return new { activity.Title, activity.Status, activity.Kind, activity.TimeZoneId,
                startsAtUtc = Utc(activity.StartsAtUtc), initiative = activity.InitiativeId.HasValue &&
                    scope.TryGetValue(activity.InitiativeId.Value, out var item) ? item.Title : null,
                rows = rows.Select(row => new { participant = names[row.PersonId], row.Status, row.Attended, row.Completion })
                    .OrderBy(row => row.participant) };
        }

        var sessionList = await sessions.OrderByDescending(row => row.StartsAtUtc).Select(row => new
        {
            row.Id, row.PublicId, InitiativeId = row.InitiativeId!.Value, row.Title, row.StartsAtUtc, row.TimeZoneId,
            row.Status, row.AttendanceRequired
        }).ToListAsync(ct);
        var roster = (await SessionSources(sessions).ToListAsync(ct)).ToLookup(row => row.SessionId);
        var activityList = await outdoor.OrderByDescending(row => row.StartsAtUtc).ToListAsync(ct);
        var bookings = (await OutdoorSources(outdoor.Select(row => row.Id), now).ToListAsync(ct)).ToLookup(row => row.ActivityId);
        return new
        {
            sessions = sessionList.Select(row =>
            {
                var records = roster[row.Id];
                return new { id = row.PublicId, row.Title, startsAtUtc = Utc(row.StartsAtUtc), row.TimeZoneId, row.Status,
                    initiative = scope[row.InitiativeId].Title, row.AttendanceRequired,
                    confirmed = records.Count(item => item.Registration == "Confirmed"),
                    present = records.Count(item => item.Status == "Present"), late = records.Count(item => item.Status == "Late"),
                    absent = records.Count(item => item.Status == "Absent"),
                    excused = records.Count(item => item.Status == "Absent" && item.Excuse == "Accepted"),
                    notRecorded = records.Count(item => item.Status is null or "NotRecorded"),
                    excusesPending = records.Count(item => item.Status == "Absent" && item.Excuse is "Submitted" or "Recommended" or "MoreInfo"),
                    excusesRejected = records.Count(item => item.Status == "Absent" && item.Excuse == "Rejected") };
            }),
            outdoor = activityList.Select(row =>
            {
                var confirmed = bookings[row.Id].Where(item => item.Status == "Confirmed").ToList();
                return new { id = row.PublicId, row.Title, startsAtUtc = Utc(row.StartsAtUtc), row.TimeZoneId, row.Status,
                    initiative = row.InitiativeId.HasValue && scope.TryGetValue(row.InitiativeId.Value, out var item) ? item.Title : null,
                    confirmed = confirmed.Count, attended = confirmed.Count(item => item.Attended),
                    completed = confirmed.Count(item => item.Completion == "Completed") };
            })
        };
    }

    private Task<Dictionary<long, string>> ParticipantNames(IEnumerable<long> people, CancellationToken ct)
    {
        var ids = people.Distinct().ToArray();
        return db.Set<Person>().Where(row => ids.Contains(row.Id)).ToDictionaryAsync(row => row.Id, row => row.DisplayName, ct);
    }

    private async Task<object?> InstitutionSummaries(List<ReportInitiative> initiatives, DateOnly from, DateOnly to,
        Guid? reportId, CancellationToken ct)
    {
        var items = new List<object>();
        foreach (var item in initiatives)
        {
            var initiative = item.Initiative;
            var groups = InitiativeGroupRecords.Groups(db, initiative.Id);
            var scope = Reports("Representative", initiative, groups, 0);
            var summaries = scope.Where(row => row.Kind == "InitiativeSupervisor" && row.PeriodStartDate <= to &&
                row.PeriodEndDate >= from && (!reportId.HasValue || row.PublicId == reportId));
            var entries = await (from report in summaries
                                 join person in db.Set<Person>() on report.AuthorPersonId equals person.Id
                                 select new { report, author = person.DisplayName }).ToListAsync(ct);
            var included = await (from child in scope.Where(row => row.Kind == "Coach")
                                  join parent in summaries on child.IncludedInReportId equals (long?)parent.Id
                                  join team in groups on child.GroupId equals (long?)team.Id
                                  join person in db.Set<Person>() on child.AuthorPersonId equals person.Id
                                  orderby child.PeriodStartDate, child.Id
                                  select new { child, groupName = team.Name, author = person.DisplayName }).ToListAsync(ct);
            foreach (var entry in entries)
            {
                var report = entry.report;
                var children = included.Where(row => row.child.IncludedInReportId == report.Id).ToList();
                var heading = new { id = report.PublicId, entry.author, initiative = item.Title,
                    groups = children.Select(row => row.groupName).Distinct(),
                    from = report.PeriodStartDate, to = report.PeriodEndDate, submittedAtUtc = Utc(report.SubmittedAtUtc) };
                if (reportId.HasValue)
                    return new { heading, narrative = Read<Narrative>(report.BodyJson), snapshot = Read<Snapshot>(report.MetricsSnapshotJson),
                        children = children.Select(row => new
                        {
                            row.groupName, row.author, from = row.child.PeriodStartDate, to = row.child.PeriodEndDate,
                            narrative = Read<Narrative>(row.child.BodyJson), review = Read<ReviewNotes>(row.child.ReviewJson),
                            snapshot = Read<Snapshot>(row.child.MetricsSnapshotJson)
                        }) };
                items.Add(heading);
            }
        }
        return reportId.HasValue ? null : new { reports = items };
    }
}
