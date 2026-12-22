using DeepSprout.Domain.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.InitiativeWork;

namespace DeepSprout.Web.Controllers;

public sealed partial class WorkspaceDashboardController
{
    // Coach dashboard: only the Coach's own groups (InitiativeStaffAccess.CoachGroups) and their current students,
    // the same scope as api/initiative-work/coach. Work counts use the Coach Reports rules
    // (InitiativeReportsController.Source): pending review = Submitted, not awaiting physical receipt, on a published
    // assignment; overdue = published, past due and still Assigned, In progress or Needs revision.
    [HttpGet("Coach/{initiativeId:guid}")]
    public async Task<IActionResult> Coach(Guid initiativeId, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        var now = PersonalRecords.Now(clock);
        var initiative = await (from appointment in InitiativeStaffAccess.Active(db, actor, "Coach", now)
                                join item in db.Set<Initiative>() on appointment.InitiativeId equals (long?)item.Id
                                where item.PublicId == initiativeId
                                select item).AsNoTracking().FirstOrDefaultAsync(ct);
        if (initiative is null) return NotFound();
        var id = initiative.Id;
        var terms = await db.Set<InitiativeRevision>().AsNoTracking().SingleAsync(row => row.Id == initiative.CurrentRevisionId, ct);
        var institution = await db.Set<Organization>().Where(row => row.Id == initiative.InstitutionId).Select(row => row.Name).SingleAsync(ct);

        // Groups and their current students.
        var assigned = InitiativeStaffAccess.CoachGroups(db, actor, initiativeId, now);
        var current = InitiativeGroupRecords.CurrentStudents(db, id);
        var groups = await assigned.AsNoTracking().OrderBy(row => row.Name)
            .Select(row => new { row.Id, row.PublicId, row.Name, row.Status, row.Capacity, row.Purpose }).ToListAsync(ct);
        var students = await (from placement in current
                              join team in assigned on placement.GroupId equals team.Id
                              join application in db.Set<InitiativeApplication>() on placement.ApplicationId equals (long?)application.Id
                              join person in db.Set<Person>() on placement.PersonId equals (long?)person.Id
                              orderby person.DisplayName
                              select new { PersonId = person.Id, GroupId = team.Id, application.PublicId, person.DisplayName }).ToListAsync(ct);

        // One row per assignment recipient who is a current student of one of the Coach's groups.
        var work = await (from recipient in db.Set<AssignmentRecipient>().AsNoTracking()
                          join task in db.Set<Assignment>() on recipient.AssignmentId equals task.Id
                          join team in assigned on task.GroupId equals team.Id
                          where task.Status != "Draft" && current.Any(row => row.GroupId == team.Id && row.PersonId == recipient.PersonId)
                          select new
                          {
                              TaskId = task.Id, task.PublicId, task.Title, GroupId = team.Id, TaskStatus = task.Status, task.DueAtUtc,
                              task.IsRequired, recipient.PersonId, recipient.Status,
                              AwaitingReceipt = recipient.Status == "Submitted" && db.Set<SubmissionAttempt>().Any(attempt =>
                                  attempt.RecipientId == recipient.Id && attempt.AttemptNo == recipient.LastAttemptNo &&
                                  attempt.SubmissionMethod == "Physical" && attempt.ReceivedAtUtc == null),
                              LastSubmittedAtUtc = db.Set<SubmissionAttempt>().Where(attempt => attempt.RecipientId == recipient.Id)
                                  .Max(attempt => (DateTime?)attempt.SubmittedAtUtc)
                          }).ToListAsync(ct);
        var live = work.Where(row => row.TaskStatus == "Published").ToList();
        bool Pending(string status, bool awaiting) => status == "Submitted" && !awaiting;
        bool Overdue(DateTime? due, string status) => due < now && status is "Assigned" or "InProgress" or "NeedsRevision";

        var pending = live.Where(row => Pending(row.Status, row.AwaitingReceipt)).ToList();
        var drafts = await (from report in db.Set<OperationalReport>().AsNoTracking()
                            join team in assigned on report.GroupId equals (long?)team.Id
                            where report.Kind == "Coach" && report.AuthorPersonId == actor && report.Status == "Draft" &&
                                report.ExperienceId == null && (report.InitiativeId == null || report.InitiativeId == id)
                            orderby report.CreatedAtUtc
                            select new { Group = team.Name, From = report.PeriodStartDate, To = report.PeriodEndDate }).ToListAsync(ct);
        var lastReport = await (from report in db.Set<OperationalReport>().AsNoTracking()
                                join team in assigned on report.GroupId equals (long?)team.Id
                                where report.Kind == "Coach" && report.AuthorPersonId == actor && report.Status == "Submitted" &&
                                    report.ExperienceId == null && (report.InitiativeId == null || report.InitiativeId == id)
                                orderby report.SubmittedAtUtc descending
                                select new { Group = team.Name, From = report.PeriodStartDate, To = report.PeriodEndDate,
                                    report.SubmittedAtUtc, Reviewed = report.ReviewedAtUtc != null }).FirstOrDefaultAsync(ct);

        var sessions = await UpcomingSessions(db.Set<Session>().Where(row => row.InitiativeId == id), now, ct);
        var registrations = await RegistrationCounts(sessions.Select(row => row.Id).ToList(), ct);
        var activity = await CoachActivity(id, actor, assigned, current, ct);
        return Ok(new
        {
            initiative = new { id = initiative.PublicId, terms.Title, institution, initiative.Status, terms.TimeZoneId,
                startsAtUtc = Utc(terms.StartsAtUtc), endsAtUtc = Utc(terms.EndsAtUtc) },
            nowUtc = Utc(now),
            groups = groups.Select(team => new { id = team.PublicId, team.Name, team.Status, team.Capacity, team.Purpose,
                students = students.Count(row => row.GroupId == team.Id) }),
            students = students.Select(student =>
            {
                var rows = live.Where(row => row.PersonId == student.PersonId && row.GroupId == student.GroupId && row.Status != "Cancelled").ToList();
                return new
                {
                    id = student.PublicId, groupId = groups.Single(team => team.Id == student.GroupId).PublicId, name = student.DisplayName,
                    assigned = rows.Count, approved = rows.Count(row => row.Status == "Approved"),
                    pending = rows.Count(row => Pending(row.Status, row.AwaitingReceipt)),
                    awaitingReceipt = rows.Count(row => row.AwaitingReceipt),
                    needsRevision = rows.Count(row => row.Status == "NeedsRevision"), rejected = rows.Count(row => row.Status == "Rejected"),
                    overdue = rows.Count(row => Overdue(row.DueAtUtc, row.Status)),
                    lastSubmittedAtUtc = Utc(rows.Max(row => row.LastSubmittedAtUtc))
                };
            }),
            assignments = live.GroupBy(row => row.TaskId).Select(task =>
            {
                var first = task.First();
                var rows = task.Where(row => row.Status != "Cancelled").ToList();
                return new
                {
                    id = first.PublicId, first.Title, groupId = groups.Single(team => team.Id == first.GroupId).PublicId,
                    dueAtUtc = Utc(first.DueAtUtc), first.IsRequired, recipients = rows.Count,
                    notStarted = rows.Count(row => row.Status is "Assigned" or "InProgress" && !Overdue(row.DueAtUtc, row.Status)),
                    pending = rows.Count(row => Pending(row.Status, row.AwaitingReceipt)), awaitingReceipt = rows.Count(row => row.AwaitingReceipt),
                    approved = rows.Count(row => row.Status == "Approved"), needsRevision = rows.Count(row => row.Status == "NeedsRevision"),
                    rejected = rows.Count(row => row.Status == "Rejected"), overdue = rows.Count(row => Overdue(row.DueAtUtc, row.Status))
                };
            }).OrderBy(row => row.dueAtUtc ?? DateTime.MaxValue),
            attention = new
            {
                reviews = new { count = pending.Count, oldestAtUtc = Utc(pending.Min(row => row.LastSubmittedAtUtc)) },
                awaitingReceipt = live.Count(row => row.AwaitingReceipt),
                overdue = new { count = live.Count(row => Overdue(row.DueAtUtc, row.Status)),
                    students = live.Where(row => Overdue(row.DueAtUtc, row.Status)).Select(row => row.PersonId).Distinct().Count() },
                draftReports = drafts
            },
            lastReport,
            schedule = sessions.Where(row => row.EndsAtUtc > now).Take(ScheduleSize)
                .Select(row => ScheduleRow(row, null, [], null, registrations.GetValueOrDefault(row.Id).Confirmed, now)),
            activity = activity.Select(ActivityView)
        });
    }

    // Submissions received in the Coach's groups, the Coach's own reviews and reports, and Supervisor report reviews.
    private async Task<List<Activity>> CoachActivity(long initiativeId, long actor, IQueryable<OperationalGroup> assigned,
        IQueryable<GroupMembership> current, CancellationToken ct)
    {
        var events = new List<Activity>();
        var attempts = from attempt in db.Set<SubmissionAttempt>().AsNoTracking()
                       join recipient in db.Set<AssignmentRecipient>() on attempt.RecipientId equals recipient.Id
                       join task in db.Set<Assignment>() on recipient.AssignmentId equals task.Id
                       join team in assigned on task.GroupId equals team.Id
                       join person in db.Set<Person>() on recipient.PersonId equals person.Id
                       where task.Status != "Draft" && current.Any(row => row.GroupId == team.Id && row.PersonId == recipient.PersonId)
                       select new { attempt.Id, attempt.AttemptNo, attempt.SubmittedAtUtc, task.Title, Student = person.DisplayName };
        var submitted = await attempts.OrderByDescending(row => row.SubmittedAtUtc).Take(ActivitySize).ToListAsync(ct);
        events.AddRange(submitted.Select(row => new Activity("submission", row.AttemptNo > 1 ? "Resubmission received" : "Submission received",
            row.Student + " · " + row.Title, row.SubmittedAtUtc)));
        var reviewed = await (from review in db.Set<ReviewDecision>().AsNoTracking()
                              join attempt in attempts on review.AttemptId equals attempt.Id
                              where review.ReviewerPersonId == actor
                              orderby review.DecidedAtUtc descending
                              select new { review.Decision, review.DecidedAtUtc, attempt.Title, attempt.Student }).Take(ActivitySize).ToListAsync(ct);
        events.AddRange(reviewed.Select(row => new Activity("review",
            row.Decision switch { "Approved" => "You approved a submission", "NeedsRevision" => "You requested a revision", _ => "You rejected a submission" },
            row.Student + " · " + row.Title, row.DecidedAtUtc)));
        var reports = await (from report in db.Set<OperationalReport>().AsNoTracking()
                             join team in assigned on report.GroupId equals (long?)team.Id
                             where report.Kind == "Coach" && report.AuthorPersonId == actor && report.Status == "Submitted" &&
                                 report.ExperienceId == null && (report.InitiativeId == null || report.InitiativeId == initiativeId)
                             orderby report.SubmittedAtUtc descending
                             select new { team.Name, report.PeriodStartDate, report.PeriodEndDate, report.SubmittedAtUtc, report.ReviewedAtUtc })
            .Take(ActivitySize).ToListAsync(ct);
        events.AddRange(reports.Select(row => new Activity("report", "Coach report submitted",
            row.Name + " · " + Period(row.PeriodStartDate, row.PeriodEndDate), row.SubmittedAtUtc!.Value)));
        events.AddRange(reports.Where(row => row.ReviewedAtUtc.HasValue).Select(row => new Activity("report", "Supervisor reviewed your report",
            row.Name + " · " + Period(row.PeriodStartDate, row.PeriodEndDate), row.ReviewedAtUtc!.Value)));
        return events.OrderByDescending(row => row.AtUtc).Take(ActivitySize).ToList();
    }
}
