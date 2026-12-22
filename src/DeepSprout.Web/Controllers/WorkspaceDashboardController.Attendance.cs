using DeepSprout.Domain.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

public sealed partial class WorkspaceDashboardController
{
    private const int MaxWeeks = 156;

    // Outcome counts for one week (or one Initiative inside a week). Every eligible attendance opportunity is counted
    // exactly once: Present, Late, Absent or Not recorded. Excused is the part of Absent with an accepted excuse.
    private sealed class Outcomes
    {
        public int Sessions { get; set; }
        public int Eligible { get; set; }
        public int Present { get; set; }
        public int Late { get; set; }
        public int Absent { get; set; }
        public int Excused { get; set; }
        public int NotRecorded { get; set; }

        public void Add(string status, bool excused, int count)
        {
            Eligible += count;
            if (status == "Present") Present += count;
            else if (status == "Late") Late += count;
            else if (status == "Absent") { Absent += count; if (excused) Excused += count; }
            else NotRecorded += count;
        }
    }

    // Weekly attendance for completed sessions that require attendance, Monday to Sunday in the product time zone.
    //   Supervisor:      scope = Initiative id (an active Initiative Supervisor appointment, as on the Attendance page)
    //   Representative:  scope = Institution id, optional ?initiative= one of its Initiatives
    // weeks = 4, 8, 12 or 0 (all completed weeks). Only weeks that have ended are included.
    [HttpGet("{role}/{scopeId:guid}/attendance")]
    public async Task<IActionResult> AttendanceTrends(string role, Guid scopeId, [FromQuery] int weeks, [FromQuery] Guid? initiative,
        CancellationToken ct)
    {
        if (role is not ("Supervisor" or "Representative") || weeks is not (0 or 4 or 8 or 12)) return NotFound();
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        var now = PersonalRecords.Now(clock);

        List<(long Id, Guid PublicId, string Title)> scope;
        if (role == "Supervisor")
        {
            if (initiative.HasValue) return NotFound();
            var row = await (from item in db.Set<Initiative>().AsNoTracking()
                             join terms in db.Set<InitiativeRevision>() on item.CurrentRevisionId equals (long?)terms.Id
                             where item.PublicId == scopeId
                             select new { item.Id, item.PublicId, terms.Title }).FirstOrDefaultAsync(ct);
            // The same Supervisor rule as the Attendance and Excuses pages (completed Initiatives stay readable).
            if (row is null || !await attendance.Supervisors(row.Id, now).AnyAsync(staff => staff.PersonId == actor, ct)) return NotFound();
            scope = [(row.Id, row.PublicId, row.Title)];
        }
        else
        {
            var institution = await InstitutionAccess.VerifiedInstitutions(db, actor).Where(row => row.PublicId == scopeId)
                .Select(row => (long?)row.Id).FirstOrDefaultAsync(ct);
            if (institution is null) return NotFound();
            var rows = await (from item in db.Set<Initiative>().AsNoTracking()
                              join terms in db.Set<InitiativeRevision>() on item.CurrentRevisionId equals (long?)terms.Id
                              where item.InstitutionId == institution && item.Status != "Draft"
                              orderby terms.StartsAtUtc
                              select new { item.Id, item.PublicId, terms.Title }).ToListAsync(ct);
            scope = rows.Select(row => (row.Id, row.PublicId, row.Title)).ToList();
            // Another Institution's Initiative is reported exactly like a missing one.
            if (initiative.HasValue && !scope.Any(row => row.PublicId == initiative)) return NotFound();
        }
        var selected = initiative.HasValue ? scope.Where(row => row.PublicId == initiative).ToList() : scope;
        var ids = selected.Select(row => row.Id).ToList();

        // Calendar weeks in the product time zone; the range ends with the last week that has fully ended.
        var zone = TimeZoneInfo.FindSystemTimeZoneById(RecoveryPlanRules.TimeZone);
        var today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(now, zone));
        var currentWeek = today.AddDays(-(((int)today.DayOfWeek + 6) % 7));
        DateTime UtcStart(DateOnly day) => TimeZoneInfo.ConvertTimeToUtc(day.ToDateTime(TimeOnly.MinValue), zone);
        DateOnly WeekOf(DateTime utc)
        {
            var day = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(utc, zone));
            return day.AddDays(-(((int)day.DayOfWeek + 6) % 7));
        }
        var rangeEnd = UtcStart(currentWeek);

        // Eligible sessions: Initiative sessions (not meetings) that require attendance, were not cancelled and have ended.
        var sessions = db.Set<Session>().AsNoTracking().Where(row => row.InitiativeId != null && ids.Contains(row.InitiativeId.Value) &&
            row.ExperienceId == null && row.Purpose == "Session" && row.MeetingAudience == null && row.MeetingAudiencePersonId == null &&
            row.AttendanceRequired && (row.Status == "Published" || row.Status == "Completed") &&
            row.EndsAtUtc <= now && row.StartsAtUtc < rangeEnd);
        var firstWeek = weeks > 0 ? currentWeek.AddDays(-7 * weeks) :
            await sessions.MinAsync(row => (DateTime?)row.StartsAtUtc, ct) is DateTime first ? WeekOf(first) : currentWeek;
        if (firstWeek < currentWeek.AddDays(-7 * MaxWeeks)) firstWeek = currentWeek.AddDays(-7 * MaxWeeks);
        var rangeStart = UtcStart(firstWeek);
        var sessionRows = await sessions.Where(row => row.StartsAtUtc >= rangeStart)
            .Select(row => new { row.Id, InitiativeId = row.InitiativeId!.Value, row.StartsAtUtc }).ToListAsync(ct);
        var sessionKeys = sessionRows.Select(row => row.Id).ToList();

        // One opportunity per confirmed registration (or a registration that already has a recorded outcome), the same
        // population as the session attendance pages. A missing record counts as Not recorded, never as Absent.
        var outcomes = await (from registration in db.SessionRegistration.AsNoTracking()
                              join entry in db.Attendance.AsNoTracking()
                                  on new { Registration = (long?)registration.Id, registration.PersonId, registration.SessionId }
                                  equals new { Registration = entry.RegistrationId, entry.PersonId, entry.SessionId } into records
                              from entry in records.DefaultIfEmpty()
                              where sessionKeys.Contains(registration.SessionId) && (registration.Status == "Confirmed" || entry != null)
                              select new
                              {
                                  registration.SessionId,
                                  Status = entry == null ? "NotRecorded" : entry.Status,
                                  Excused = entry != null && entry.Status == "Absent" && db.Set<AbsenceExcuse>().Any(excuse =>
                                      excuse.AttendanceId == entry.Id && excuse.PersonId == registration.PersonId && excuse.Status == "Accepted")
                              } into row
                              group row by new { row.SessionId, row.Status, row.Excused } into outcome
                              select new { outcome.Key.SessionId, outcome.Key.Status, outcome.Key.Excused, Count = outcome.Count() }).ToListAsync(ct);

        var sessionsById = sessionRows.ToDictionary(row => row.Id);
        var weekRows = new List<object>();
        var totals = new Outcomes();
        for (var week = currentWeek.AddDays(-7); week >= firstWeek; week = week.AddDays(-7))
        {
            var start = week;
            var inWeek = sessionRows.Where(row => WeekOf(row.StartsAtUtc) == start).ToList();
            var byInitiative = selected.Select(item =>
            {
                var result = new Outcomes { Sessions = inWeek.Count(row => row.InitiativeId == item.Id) };
                foreach (var outcome in outcomes.Where(row => sessionsById[row.SessionId].InitiativeId == item.Id &&
                             WeekOf(sessionsById[row.SessionId].StartsAtUtc) == start))
                    result.Add(outcome.Status, outcome.Excused, outcome.Count);
                return (item, result);
            }).ToList();
            var weekTotal = new Outcomes();
            foreach (var (_, result) in byInitiative)
            {
                weekTotal.Sessions += result.Sessions; weekTotal.Eligible += result.Eligible; weekTotal.Present += result.Present; weekTotal.Late += result.Late;
                weekTotal.Absent += result.Absent; weekTotal.Excused += result.Excused; weekTotal.NotRecorded += result.NotRecorded;
            }
            totals.Sessions += weekTotal.Sessions; totals.Eligible += weekTotal.Eligible; totals.Present += weekTotal.Present; totals.Late += weekTotal.Late;
            totals.Absent += weekTotal.Absent; totals.Excused += weekTotal.Excused; totals.NotRecorded += weekTotal.NotRecorded;
            weekRows.Add(new
            {
                start, end = start.AddDays(6), weekTotal.Sessions, weekTotal.Eligible, weekTotal.Present, weekTotal.Late, weekTotal.Absent, weekTotal.Excused, weekTotal.NotRecorded,
                initiatives = byInitiative.Select(pair => new { id = pair.item.PublicId, title = pair.item.Title, pair.result.Sessions,
                    pair.result.Eligible, pair.result.Present, pair.result.Late, pair.result.Absent, pair.result.Excused, pair.result.NotRecorded })
            });
        }
        return Ok(new
        {
            timeZone = RecoveryPlanRules.TimeZone, weekStartsOn = "Monday", weeks,
            from = firstWeek, through = currentWeek.AddDays(-1),
            initiatives = scope.Select(row => new { id = row.PublicId, title = row.Title }),
            selected = initiative,
            totals = new { totals.Sessions, totals.Eligible, totals.Present, totals.Late, totals.Absent, totals.Excused, totals.NotRecorded },
            items = weekRows
        });
    }
}
