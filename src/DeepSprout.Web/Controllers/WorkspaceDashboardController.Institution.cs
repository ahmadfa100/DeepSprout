using DeepSprout.Domain.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.InitiativeWork;

namespace DeepSprout.Web.Controllers;

public sealed partial class WorkspaceDashboardController
{
    // Applications that are still in progress. Each person has one status, so the groups never overlap.
    private static readonly string[] ActiveApplicationStatuses = ["Pending", "Queued", "Offered", "Accepted", "Suspended"];

    private sealed class PortfolioRow
    {
        public long Id { get; init; }
        public Guid PublicId { get; init; }
        public required string Status { get; init; }
        public string? Title { get; init; }
        public string? DraftJson { get; init; }
        public short? Capacity { get; init; }
        public bool WaitlistEnabled { get; init; }
        public DateTime? StartsAtUtc { get; init; }
        public DateTime? EndsAtUtc { get; init; }
        public string? ParticipationMode { get; init; }
        public DateTime CreatedAtUtc { get; init; }
    }

    [HttpGet("Representative/{institutionId:guid}")]
    public async Task<IActionResult> Representative(Guid institutionId, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        var now = PersonalRecords.Now(clock);
        // The same Representative rule as every Institution workspace API.
        var institution = await InstitutionAccess.VerifiedInstitutions(db, actor).Where(row => row.PublicId == institutionId)
            .Select(row => new { row.Id, row.PublicId, row.Name }).FirstOrDefaultAsync(ct);
        if (institution is null) return NotFound();

        var rows = await (from item in db.Set<Initiative>().AsNoTracking()
                          join revision in db.Set<InitiativeRevision>() on item.CurrentRevisionId equals (long?)revision.Id into revisions
                          from terms in revisions.DefaultIfEmpty()
                          where item.InstitutionId == institution.Id
                          select new PortfolioRow
                          {
                              Id = item.Id, PublicId = item.PublicId, Status = item.Status, DraftJson = item.DraftJson, CreatedAtUtc = item.CreatedAtUtc,
                              Title = terms != null ? terms.Title : null, Capacity = terms != null ? terms.Capacity : null,
                              WaitlistEnabled = terms != null && terms.WaitlistEnabled,
                              StartsAtUtc = terms != null ? terms.StartsAtUtc : null, EndsAtUtc = terms != null ? terms.EndsAtUtc : null,
                              ParticipationMode = terms != null ? terms.ParticipationMode : null
                          }).ToListAsync(ct);
        var ids = rows.Select(row => row.Id).ToList();
        var titles = rows.ToDictionary(row => row.Id, row => row.Title ?? InitiativeTerms.Read(row.DraftJson)?.Title ?? "Untitled initiative");
        var publicIds = rows.ToDictionary(row => row.Id, row => row.PublicId);
        var operational = rows.Where(row => row.Status is "Published" or "RegistrationClosed" && row.EndsAtUtc > now).Select(row => row.Id).ToList();

        // Application counts per Initiative and status. Live seat offers hold a seat (InitiativeSeats.Used).
        var counts = await db.Set<InitiativeApplication>().AsNoTracking().Where(row => ids.Contains(row.InitiativeId))
            .GroupBy(row => new { row.InitiativeId, row.Status })
            .Select(group => new { group.Key.InitiativeId, group.Key.Status, Count = group.Count(),
                Live = group.Count(row => row.Status != "Offered" || row.OfferExpiresAtUtc > now) }).ToListAsync(ct);
        int Count(long initiative, string status) => counts.Where(row => row.InitiativeId == initiative && row.Status == status).Sum(row => row.Count);
        int LiveOffers(long initiative) => counts.Where(row => row.InitiativeId == initiative && row.Status == "Offered").Sum(row => row.Live);

        var supervisors = await attendance.Supervisors(null, now).Where(row => row.InitiativeId != null && ids.Contains(row.InitiativeId.Value))
            .GroupBy(row => row.InitiativeId!.Value).Select(group => new { group.Key, Count = group.Count() })
            .ToDictionaryAsync(row => row.Key, row => row.Count, ct);
        var placed = await (from placement in db.Set<GroupMembership>().AsNoTracking()
                            join team in db.Set<OperationalGroup>() on placement.GroupId equals team.Id
                            join application in db.Set<InitiativeApplication>() on placement.ApplicationId equals (long?)application.Id
                            join person in db.Set<Person>() on placement.PersonId equals (long?)person.Id
                            where team.InitiativeId != null && ids.Contains(team.InitiativeId.Value) && team.ProgramId == null &&
                                application.InitiativeId == team.InitiativeId && application.PersonId == placement.PersonId &&
                                placement.Status == "Active" && placement.EndedAtUtc == null && application.Status == "Accepted" && person.Status == "Active"
                            select new { InitiativeId = team.InitiativeId!.Value, placement.PersonId }).Distinct()
            .GroupBy(row => row.InitiativeId).Select(group => new { group.Key, Count = group.Count() })
            .ToDictionaryAsync(row => row.Key, row => row.Count, ct);
        var acceptedActive = await (from application in db.Set<InitiativeApplication>().AsNoTracking()
                                    join person in db.Set<Person>() on application.PersonId equals person.Id
                                    where ids.Contains(application.InitiativeId) && application.Status == "Accepted" && person.Status == "Active"
                                    group application by application.InitiativeId into initiativeGroup
                                    select new { initiativeGroup.Key, Count = initiativeGroup.Count() })
            .ToDictionaryAsync(row => row.Key, row => row.Count, ct);
        var coachless = await (from team in db.Set<OperationalGroup>().AsNoTracking()
                               where team.InitiativeId != null && operational.Contains(team.InitiativeId.Value) && team.ProgramId == null &&
                                   team.Status != "Archived" && !InitiativeStaffAccess.Active(db, "Coach", now).Any(appointment =>
                                       appointment.Id == team.CoachStaffAppointmentId && appointment.PersonId == team.CoachPersonId &&
                                       appointment.InitiativeId == team.InitiativeId)
                               select new { InitiativeId = team.InitiativeId!.Value, team.Name }).ToListAsync(ct);
        var recommended = await (from excuse in db.Set<AbsenceExcuse>().AsNoTracking()
                                 join entry in db.Attendance on excuse.AttendanceId equals entry.Id
                                 join registration in db.SessionRegistration on entry.RegistrationId equals (long?)registration.Id
                                 join session in InitiativeSessions.Rows(db) on entry.SessionId equals session.Id
                                 where session.InitiativeId != null && ids.Contains(session.InitiativeId.Value) && session.Status != "Draft" &&
                                     registration.SessionId == session.Id && registration.PersonId == excuse.PersonId && entry.PersonId == excuse.PersonId &&
                                     excuse.Status == "Recommended" && entry.Status == "Absent" && excuse.PersonId != actor
                                 group excuse by session.InitiativeId!.Value into initiativeGroup
                                 select new { initiativeGroup.Key, Count = initiativeGroup.Count() })
            .ToDictionaryAsync(row => row.Key, row => row.Count, ct);

        // Schedule across the Institution's Initiatives.
        var sessions = await UpcomingSessions(db.Set<Session>().Where(row => row.InitiativeId != null && ids.Contains(row.InitiativeId.Value) &&
            (db.Set<Initiative>().Any(item => item.Id == row.InitiativeId && (item.Status == "Published" || item.Status == "RegistrationClosed")))), now, ct);
        var keys = sessions.Select(row => row.Id).ToList();
        var duties = await Duties(keys, null, now).ToListAsync(ct);
        var registrations = await RegistrationCounts(keys, ct);
        var gaps = sessions.Where(row => row.AttendanceRequired && row.EndsAtUtc > now && !duties.Any(duty => duty.SessionId == row.Id)).ToList();

        var portfolio = rows.OrderBy(row => row.Status == "Archived").ThenBy(row => row.StartsAtUtc ?? row.CreatedAtUtc).Select(row =>
        {
            var accepted = Count(row.Id, "Accepted");
            var suspended = Count(row.Id, "Suspended");
            var capacity = row.Capacity is short value ? Math.Min(InitiativeSeats.MaxSeats, (int)value) : (int?)null;
            return new
            {
                id = row.PublicId, title = titles[row.Id], row.Status,
                phase = Phase(row.Status, row.StartsAtUtc, row.EndsAtUtc, now),
                mode = row.ParticipationMode, capacity, row.WaitlistEnabled,
                startsAtUtc = Utc(row.StartsAtUtc), endsAtUtc = Utc(row.EndsAtUtc),
                accepted, suspended, pending = Count(row.Id, "Pending"), queued = Count(row.Id, "Queued"), offered = LiveOffers(row.Id),
                seatsUsed = accepted + suspended + LiveOffers(row.Id),
                supervisors = supervisors.GetValueOrDefault(row.Id),
                unassigned = operational.Contains(row.Id) ? Math.Max(0, acceptedActive.GetValueOrDefault(row.Id) - placed.GetValueOrDefault(row.Id)) : 0,
                groupsWithoutCoach = coachless.Where(team => team.InitiativeId == row.Id).Select(team => team.Name),
                excusesAwaitingDecision = recommended.GetValueOrDefault(row.Id),
                operational = operational.Contains(row.Id)
            };
        }).ToList();

        var pendingApplicants = await (from application in db.Set<InitiativeApplication>().AsNoTracking()
                                       join person in db.Set<Person>() on application.PersonId equals person.Id
                                       where ids.Contains(application.InitiativeId) && application.Status == "Pending"
                                       orderby application.SubmittedAtUtc, application.Id
                                       select new { application.InitiativeId, person.DisplayName, application.SubmittedAtUtc }).Take(8).ToListAsync(ct);
        var initiativeTitles = rows.ToDictionary(row => row.Id, row => (publicIds[row.Id], titles[row.Id]));
        var activity = await InstitutionActivity(ids, initiativeTitles, now, ct);
        return Ok(new
        {
            institution = new { id = institution.PublicId, institution.Name },
            nowUtc = Utc(now),
            initiatives = portfolio,
            sessionGaps = gaps.Select(row => new { sessionId = row.PublicId, row.Title, initiativeId = publicIds[row.InitiativeId!.Value],
                initiative = titles[row.InitiativeId!.Value], startsAtUtc = Utc(row.StartsAtUtc),
                supervisors = supervisors.GetValueOrDefault(row.InitiativeId!.Value) }),
            schedule = sessions.Where(row => row.EndsAtUtc > now).Take(ScheduleSize).Select(row => ScheduleRow(row,
                (publicIds[row.InitiativeId!.Value], titles[row.InitiativeId!.Value]), duties.Where(duty => duty.SessionId == row.Id).ToList(),
                null, registrations.GetValueOrDefault(row.Id).Confirmed, now)),
            pendingApplicants = pendingApplicants.Select(row => new { initiativeId = publicIds[row.InitiativeId], initiative = titles[row.InitiativeId],
                name = row.DisplayName, submittedAtUtc = Utc(row.SubmittedAtUtc) }),
            activity = activity.Select(ActivityView)
        });
    }

    // Running / Upcoming / Ended for open Initiatives; other statuses are shown as they are.
    private static string Phase(string status, DateTime? starts, DateTime? ends, DateTime now) =>
        status is not ("Published" or "RegistrationClosed") ? status :
        starts > now ? "Upcoming" : ends <= now ? "Ended" : "Running";

    private async Task<List<Activity>> InstitutionActivity(List<long> ids, Dictionary<long, (Guid Id, string Title)> titles, DateTime now, CancellationToken ct)
    {
        var events = new List<Activity>();
        var reports = await db.Set<OperationalReport>().AsNoTracking()
            .Where(row => row.Kind == "InitiativeSupervisor" && row.Status == "Submitted" && row.InitiativeId != null &&
                ids.Contains(row.InitiativeId.Value) && row.SubmittedAtUtc <= now)
            .OrderByDescending(row => row.SubmittedAtUtc).Take(ActivitySize)
            .Select(row => new { InitiativeId = row.InitiativeId!.Value, row.PeriodStartDate, row.PeriodEndDate, row.SubmittedAtUtc }).ToListAsync(ct);
        events.AddRange(reports.Select(row => new Activity("report", "Supervisor summary received",
            titles[row.InitiativeId].Title + " · " + Period(row.PeriodStartDate, row.PeriodEndDate), row.SubmittedAtUtc!.Value, titles[row.InitiativeId].Id)));
        var published = await db.Set<InitiativeRevision>().AsNoTracking()
            .Where(row => ids.Contains(row.InitiativeId) && row.PublishedAtUtc <= now)
            .OrderByDescending(row => row.PublishedAtUtc).Take(ActivitySize)
            .Select(row => new { row.InitiativeId, row.RevisionNo, row.PublishedAtUtc }).ToListAsync(ct);
        events.AddRange(published.Select(row => new Activity("initiative", row.RevisionNo == 1 ? "Initiative published" : "Published terms updated",
            titles[row.InitiativeId].Title, row.PublishedAtUtc, titles[row.InitiativeId].Id)));
        var recommendations = await (from excuse in db.Set<AbsenceExcuse>().AsNoTracking()
                                     join entry in db.Attendance on excuse.AttendanceId equals entry.Id
                                     join session in InitiativeSessions.Rows(db) on entry.SessionId equals session.Id
                                     where session.InitiativeId != null && ids.Contains(session.InitiativeId.Value) &&
                                         excuse.RecommendedAtUtc != null && excuse.RecommendedAtUtc <= now
                                     orderby excuse.RecommendedAtUtc descending
                                     select new { InitiativeId = session.InitiativeId!.Value, session.Title, excuse.RecommendedAtUtc })
            .Take(ActivitySize).ToListAsync(ct);
        events.AddRange(recommendations.Select(row => new Activity("excuse", "Supervisor recommendation received",
            titles[row.InitiativeId].Title + " · " + row.Title, row.RecommendedAtUtc!.Value, titles[row.InitiativeId].Id)));
        var joined = await db.Set<StaffAppointment>().AsNoTracking()
            .Where(row => row.InitiativeId != null && ids.Contains(row.InitiativeId.Value) && row.ExperienceId == null &&
                row.AcceptedAtUtc != null && row.AcceptedAtUtc <= now)
            .OrderByDescending(row => row.AcceptedAtUtc).Take(ActivitySize)
            .Select(row => new { InitiativeId = row.InitiativeId!.Value, row.Role, row.AcceptedAtUtc }).ToListAsync(ct);
        events.AddRange(joined.Select(row => new Activity("team", (row.Role == "Coach" ? "Coach" : "Supervisor") + " accepted an appointment",
            titles[row.InitiativeId].Title, row.AcceptedAtUtc!.Value, titles[row.InitiativeId].Id)));
        return events.OrderByDescending(row => row.AtUtc).Take(ActivitySize).ToList();
    }
}
