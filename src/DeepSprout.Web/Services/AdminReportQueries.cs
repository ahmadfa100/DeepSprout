using System.Text.Json.Serialization;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

public sealed class AdminReportQueries(DeepSproutV5DbContext db)
{
    internal sealed record Definition(string Id, string Section, string Label, string DateField, string[] Statuses)
    {
        public bool Institution => Section is not ("Accounts" or "Community");
        public bool Initiative => Section is "Initiatives" or "Sessions" or "Operational Reports";
        public bool ActivityType => Section == "Outdoor Activities";
        public bool HasSources => Section == "Operational Reports";
    }

    private static readonly string[] Accounts = ["Active", "Suspended", "Closed"];
    private static readonly string[] Cases = ["Submitted", "MoreInfo", "Approved", "Rejected", "Suspended"];
    private static readonly string[] AttendanceStates = ["Present", "Late", "Absent", "NotRecorded"];
    private static readonly string[] CompletionStates = ["Pending", "Completed", "NotMet"];
    private static readonly string[] AttendanceMethods = ["QrScan", "BookingCode", "OnlineRoster", "ManualException", "Correction"];

    internal static readonly Definition[] Definitions =
    [
        new("accounts", "Accounts", "Account status", "Account creation", Accounts),
        new("registration-trend", "Accounts", "Account registrations by month", "Account creation", Accounts),
        new("institution-applications", "Institutions", "Institution applications", "Application submission", Cases),
        new("institutions", "Institutions", "Institution status", "Institution creation", ["Applied", "Verified", "Suspended", "Closed"]),
        new("institution-decisions", "Institutions", "Institution review decisions", "Recorded decision", Cases),
        new("initiatives", "Initiatives", "Initiative lifecycle", "Initiative creation",
            ["Draft", "Published", "RegistrationClosed", "Suspended", "Completed", "Cancelled", "Archived"]),
        new("initiative-applications", "Initiatives", "Initiative applications and admissions", "Application submission",
            ["Pending", "Queued", "Offered", "Accepted", "Suspended", "Rejected", "Withdrawn", "OfferDeclined", "OfferExpired", "Removed", "Completed", "Cancelled", "Blocked", "BlockLifted"]),
        new("initiative-completion", "Initiatives", "Recorded Initiative completions", "Evaluation or record creation", CompletionStates),
        new("sessions", "Sessions", "Initiative Sessions", "Session start", ["Draft", "Published", "Cancelled", "Completed"]),
        new("session-registrations", "Sessions", "Session registrations", "Session start", ["Pending", "Confirmed", "Cancelled"]),
        new("session-attendance", "Sessions", "Verified Session attendance and recorded absences", "Session start", AttendanceStates),
        new("session-excuses", "Sessions", "Absence excuse decisions", "Session start",
            ["Submitted", "MoreInfo", "Recommended", "Accepted", "Rejected", "Withdrawn"]),
        new("activities", "Outdoor Activities", "Outdoor Activity lifecycle", "Activity creation",
            ["Draft", "Published", "Suspended", "Completed", "Cancelled", "Archived"]),
        new("activity-bookings", "Outdoor Activities", "Bookings and waiting lists", "Booking creation",
            ["Pending", "Queued", "Offered", "Confirmed", "Cancelled", "OfferDeclined", "OfferExpired", "Rejected"]),
        new("seat-offers", "Outdoor Activities", "Outstanding seat offers", "Offer issued", ["Offered"]),
        new("activity-attendance", "Outdoor Activities", "Verified Outdoor Activity attendance and recorded absences", "Session start", AttendanceStates),
        new("camp-completion", "Outdoor Activities", "Recorded Camp completions", "Evaluation or record creation", CompletionStates),
        new("community-posts", "Community", "Community posts", "Post creation", ["Draft", "Published", "Hidden", "Removed"]),
        new("community-reports", "Community", "Community reports", "Report creation", ["Submitted", "Reviewing", "Resolved"]),
        new("community-decisions", "Community", "Community moderation decisions", "Recorded decision",
            ["Published", "Hidden", "Removed", "DismissReport"]),
        new("coach-reports", "Operational Reports", "Submitted Coach reports", "Report submission", ["Submitted"]),
        new("supervisor-reports", "Operational Reports", "Submitted Supervisor summaries", "Report submission", ["Submitted"]),
        new("institution-inbox", "Operational Reports", "Institution report inbox", "Report submission", ["Submitted"])
    ];

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record Filter(DateOnly? From = null, DateOnly? To = null, string? Status = null, Guid? Institution = null,
        Guid? Initiative = null, string? ActivityType = null, int Page = 1);
    internal sealed record Scope(long? InstitutionId, Guid? InstitutionPublicId, string? InstitutionName,
        long? InitiativeId, string? InitiativeTitle);
    internal sealed record Total(string Bucket, int Count);
    internal sealed record Source(Guid Id, string Kind, Guid InstitutionId, string Institution, Guid? InitiativeId,
        Guid? ActivityId, Guid? GroupId, string Author, DateOnly PeriodStart, DateOnly PeriodEnd, DateTime SubmittedAtUtc,
        Guid? IncludedIn);
    internal sealed record Result(Total[] Totals, Source[]? Sources = null, bool HasMore = false);

    internal IQueryable<Organization> Institutions => db.Set<Organization>().AsNoTracking().Where(row => row.Kind == "Institution");
    internal IQueryable<Initiative> Initiatives => db.Set<Initiative>().AsNoTracking()
        .Where(row => Institutions.Any(org => org.Id == row.InstitutionId));

    internal async Task<Result> Read(Definition report, Filter filter, Scope scope, DateTime now, bool includeSources, CancellationToken ct)
    {
        var start = filter.From?.ToDateTime(TimeOnly.MinValue) ?? DateTime.MinValue;
        var end = filter.To?.AddDays(1).ToDateTime(TimeOnly.MinValue) ?? DateTime.MaxValue;
        var initiatives = Initiatives.Where(row => (scope.InstitutionId == null || row.InstitutionId == scope.InstitutionId) &&
            (scope.InitiativeId == null || row.Id == scope.InitiativeId));
        var applications = from row in db.Set<InitiativeApplication>().AsNoTracking()
                           join initiative in initiatives on row.InitiativeId equals initiative.Id
                           select row;
        var organizations = Institutions.Where(row => scope.InstitutionId == null || row.Id == scope.InstitutionId);
        var verification = from row in db.Set<VerificationCase>().AsNoTracking()
                           join org in organizations on row.OrganizationId equals (long?)org.Id
                           where row.Kind == "Institution"
                           select row;
        var activities = from row in db.Set<Experience>().AsNoTracking()
                         join org in organizations on row.OrganizationId equals org.Id
                         where filter.ActivityType == null || row.Kind == filter.ActivityType
                         select row;
        var bookings = from row in db.Set<ExperienceBooking>().AsNoTracking()
                       join activity in activities on row.ExperienceId equals activity.Id
                       select row;
        var sessions = db.Set<Session>().AsNoTracking().Where(row => row.Purpose == "Session" && row.StartsAtUtc >= start && row.StartsAtUtc < end);
        var initiativeSessions = from row in sessions join initiative in initiatives on row.InitiativeId equals (long?)initiative.Id select row;
        var registrations = from row in db.Set<SessionRegistration>().AsNoTracking()
                            join session in initiativeSessions on row.SessionId equals session.Id
                            select row;
        var accounts = from person in db.Set<Person>().AsNoTracking()
                       join user in db.Set<ApplicationUser>().AsNoTracking() on person.Id equals user.PersonId
                       where person.CreatedAtUtc >= start && person.CreatedAtUtc < end
                       select person;
        var events = db.Set<AuditEvent>().AsNoTracking().Where(row => row.ActorCapacity == "Admin" && row.AtUtc >= start && row.AtUtc < end);
        var attendance = db.Set<Attendance>().AsNoTracking().Where(row => row.RecordedAtUtc <= now &&
            (row.Status == "Absent" || row.Status == "NotRecorded" || AttendanceMethods.Contains(row.Method!)));
        var sessionAttendance = from row in attendance
                                join reg in registrations on row.RegistrationId equals (long?)reg.Id
                                where row.BookingId == null && row.SessionId == reg.SessionId && row.PersonId == reg.PersonId
                                select row;
        var completion = db.Set<Completion>().AsNoTracking()
            .Where(row => (row.EvaluatedAtUtc ?? row.CreatedAtUtc) >= start && (row.EvaluatedAtUtc ?? row.CreatedAtUtc) < end);

        if (report.Id == "registration-trend")
        {
            var trend = await accounts.Where(row => filter.Status == null || row.Status == filter.Status)
                .GroupBy(row => new { row.CreatedAtUtc.Year, row.CreatedAtUtc.Month })
                .Select(group => new { group.Key.Year, group.Key.Month, Count = group.Count() })
                .OrderBy(row => row.Year).ThenBy(row => row.Month).ToArrayAsync(ct);
            return new Result(trend.Select(row => new Total(FormattableString.Invariant($"{row.Year:D4}-{row.Month:D2}"), row.Count)).ToArray());
        }
        if (report.HasSources) return await Operational(report.Id, initiatives, activities, scope.InitiativeId == null,
            start, end, filter.Page, includeSources, ct);

        IQueryable<string> statuses = report.Id switch
        {
            "accounts" => accounts.Select(row => row.Status),
            "institutions" => organizations.Where(row => row.CreatedAtUtc >= start && row.CreatedAtUtc < end).Select(row => row.Status),
            "institution-applications" => verification.Where(row => row.SubmittedAtUtc >= start && row.SubmittedAtUtc < end).Select(row => row.Status),
            "institution-decisions" => from row in events join subject in verification on row.ResourceId equals subject.Id
                where row.ResourceKind == AdminAudit.Institution && row.Action == "Decision" && row.AfterStatus != null select row.AfterStatus,
            "initiatives" => initiatives.Where(row => row.CreatedAtUtc >= start && row.CreatedAtUtc < end).Select(row => row.Status),
            "initiative-applications" => applications.Where(row => row.SubmittedAtUtc >= start && row.SubmittedAtUtc < end).Select(row => row.Status),
            "initiative-completion" => from row in completion join app in applications on row.ApplicationId equals (long?)app.Id
                where row.Kind == "Initiative" && row.PersonId == app.PersonId select row.Status,
            "sessions" => initiativeSessions.Select(row => row.Status),
            "session-registrations" => registrations.Select(row => row.Status),
            "session-attendance" => sessionAttendance.Select(row => row.Status),
            "session-excuses" => from row in db.Set<AbsenceExcuse>().AsNoTracking() join fact in sessionAttendance on row.AttendanceId equals fact.Id
                where row.PersonId == fact.PersonId select row.Status,
            "activities" => activities.Where(row => row.CreatedAtUtc >= start && row.CreatedAtUtc < end).Select(row => row.Status),
            "activity-bookings" => bookings.Where(row => row.BookedAtUtc >= start && row.BookedAtUtc < end).Select(row => row.Status),
            "seat-offers" => bookings.Where(row => row.Status == "Offered" && row.OfferedAtUtc >= start && row.OfferedAtUtc < end &&
                row.OfferExpiresAtUtc > now && row.OfferRespondedAtUtc == null).Select(row => row.Status),
            "activity-attendance" => from row in attendance join booked in bookings on row.BookingId equals (long?)booked.Id
                join session in sessions on row.SessionId equals session.Id
                where session.ExperienceId == booked.ExperienceId && row.RegistrationId == null && row.PersonId == booked.PersonId &&
                    booked.ConfirmedAtUtc <= row.RecordedAtUtc && (booked.CancelledAtUtc == null || booked.CancelledAtUtc > row.RecordedAtUtc)
                select row.Status,
            "camp-completion" => from row in completion join booked in bookings on row.BookingId equals (long?)booked.Id
                join activity in activities on booked.ExperienceId equals activity.Id
                where activity.Kind == "Camp" && row.Kind == "Camp" && row.PersonId == booked.PersonId select row.Status,
            "community-posts" => db.Set<Post>().Where(row => row.CreatedAtUtc >= start && row.CreatedAtUtc < end).Select(row => row.Status),
            "community-reports" => db.Set<ContentReport>().Where(row => row.CreatedAtUtc >= start && row.CreatedAtUtc < end).Select(row => row.Status),
            "community-decisions" => events.Where(row => (row.ResourceKind == "community.Post" || row.ResourceKind == "community.Comment") &&
                (row.Action == "DismissReport" || row.Action == "Moderate" && row.AfterStatus != null))
                .Select(row => row.Action == "DismissReport" ? row.Action : row.AfterStatus!),
            _ => throw new InvalidOperationException("Unknown report.")
        };
        return new Result(await Count(statuses.Where(bucket => report.Statuses.Contains(bucket) &&
            (filter.Status == null || bucket == filter.Status)), ct));
    }

    private async Task<Result> Operational(string report, IQueryable<Initiative> initiatives, IQueryable<Experience> activities,
        bool includeActivity, DateTime start, DateTime end, int page, bool includeSources, CancellationToken ct)
    {
        const int pageSize = 25;
        var submitted = db.Set<OperationalReport>().AsNoTracking().Where(row => row.Status == "Submitted");
        var groups = db.Set<OperationalGroup>().AsNoTracking();
        var rows = from row in submitted
                   join ownedGroup in groups on row.GroupId equals (long?)ownedGroup.Id into reportGroups
                   from team in reportGroups.DefaultIfEmpty()
                   join ownedInitiative in initiatives on (row.InitiativeId ?? team.InitiativeId) equals (long?)ownedInitiative.Id into reportInitiatives
                   from initiative in reportInitiatives.DefaultIfEmpty()
                   join ownedActivity in activities on row.ExperienceId equals (long?)ownedActivity.Id into reportActivities
                   from activity in reportActivities.DefaultIfEmpty()
                   where initiative != null && row.ExperienceId == null &&
                       (row.Kind == "InitiativeSupervisor" && row.GroupId == null ||
                        row.Kind == "Coach" && team.InitiativeId == initiative.Id && team.ProgramId == null) ||
                       includeActivity && activity != null && row.Kind == "ProviderSupervisor" && row.InitiativeId == null && row.GroupId == null
                   select new { row, organizationId = initiative == null ? activity!.OrganizationId : initiative.InstitutionId,
                       initiativeId = initiative == null ? null : (Guid?)initiative.PublicId,
                       activityId = activity == null ? null : (Guid?)activity.PublicId,
                       groupId = team == null ? null : (Guid?)team.PublicId };
        if (report == "coach-reports") rows = rows.Where(item => item.row.Kind == "Coach");
        if (report == "institution-inbox") rows = rows.Where(item => item.row.Kind == "InitiativeSupervisor" ||
            submitted.Any(parent => parent.Id == item.row.IncludedInReportId && parent.Kind == "InitiativeSupervisor" &&
                parent.InitiativeId != null && initiatives.Any(initiative => initiative.Id == parent.InitiativeId && initiative.PublicId == item.initiativeId)));
        if (report == "supervisor-reports") rows = rows.Where(item => item.row.Kind != "Coach");
        rows = rows.Where(item => item.row.SubmittedAtUtc >= start && item.row.SubmittedAtUtc < end);
        var counts = await Count(rows.Select(item => item.row.Kind), ct);
        if (!includeSources) return new Result(counts);

        var sources = await (from item in rows
                             join org in Institutions on item.organizationId equals org.Id
                             join author in db.Set<Person>().AsNoTracking() on item.row.AuthorPersonId equals author.Id
                             orderby item.row.SubmittedAtUtc descending, item.row.Id descending
                             select new Source(item.row.PublicId, item.row.Kind, org.PublicId, org.Name, item.initiativeId,
                                 item.activityId, item.groupId, author.DisplayName, item.row.PeriodStartDate, item.row.PeriodEndDate,
                                 DateTime.SpecifyKind(item.row.SubmittedAtUtc!.Value, DateTimeKind.Utc), submitted.Where(parent =>
                                     parent.Id == item.row.IncludedInReportId && parent.Kind == "InitiativeSupervisor" &&
                                     initiatives.Any(initiative => initiative.Id == parent.InitiativeId && initiative.PublicId == item.initiativeId))
                                     .Select(parent => (Guid?)parent.PublicId).FirstOrDefault()))
            .Skip((page - 1) * pageSize).Take(pageSize + 1).ToArrayAsync(ct);
        return new Result(counts, sources.Take(pageSize).ToArray(), sources.Length > pageSize);
    }

    private static Task<Total[]> Count(IQueryable<string> buckets, CancellationToken ct) => buckets.GroupBy(bucket => bucket)
        .OrderBy(group => group.Key).Select(group => new Total(group.Key, group.Count())).ToArrayAsync(ct);
}
