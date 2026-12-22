using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using BillingSubscription = DeepSprout.Domain.V5.Subscription;

namespace DeepSprout.Web.Services;

/// <summary>
/// Decides what a person or an organization may do under its plan, and counts monthly usage.
///
/// Subscriptions:EnforcementEnabled (appsettings, default false) switches commercial limits on or off.
/// While it is false every check below says "allowed" and nothing is ever blocked, but usage is still
/// counted so My Subscription can show it. The flag never bypasses sign-in, roles, privacy, safety
/// rules or existing technical limits (for example 135 students and 3 Supervisors per Initiative):
/// those checks stay where they are and run first.
/// </summary>
public sealed class Entitlements(DeepSproutV5DbContext db, IConfiguration configuration, TimeProvider clock)
{
    public const string AzmRequest = "AzmRequest";
    public const string AzmVoiceSeconds = "AzmVoiceSeconds";
    public const string LimitHeader = "X-DeepSprout-Plan-Limit";

    /// <summary>Read on every call, so changing appsettings.json takes effect without a rebuild.</summary>
    public bool EnforcementEnabled => configuration.GetValue("Subscriptions:EnforcementEnabled", false);

    private DateTime Now => PersonalRecords.Now(clock);

    // ---- Which plan applies ----------------------------------------------------------------------

    /// <summary>The person's own live Plus subscription, if any (Stripe Active, or a JoPACC period that has not ended).</summary>
    public Task<BillingSubscription?> ActivePersonalSubscription(long personId, CancellationToken ct)
    {
        var now = Now;
        return db.Set<BillingSubscription>().AsNoTracking()
            .Where(row => row.PersonId == personId && row.OrganizationId == null && row.Status == "Active" &&
                (row.Provider == SubscriptionPlans.Stripe || row.CurrentPeriodEndUtc > now))
            .OrderByDescending(row => row.Id).FirstOrDefaultAsync(ct);
    }

    public Task<BillingSubscription?> ActiveOrganizationSubscription(long organizationId, CancellationToken ct)
    {
        var now = Now;
        return db.Set<BillingSubscription>().AsNoTracking()
            .Where(row => row.OrganizationId == organizationId && row.Status == "Active" &&
                (row.Provider == SubscriptionPlans.Stripe || row.CurrentPeriodEndUtc > now))
            .OrderByDescending(row => row.Id).FirstOrDefaultAsync(ct);
    }

    public async Task<SubscriptionPlans.PersonalLimits> PersonalLimits(long personId, CancellationToken ct) =>
        await ActivePersonalSubscription(personId, ct) is null ? SubscriptionPlans.Free : SubscriptionPlans.Plus;

    public async Task<SubscriptionPlans.OrganizationLimits> OrganizationLimits(long organizationId, CancellationToken ct) =>
        await ActiveOrganizationSubscription(organizationId, ct) is null ? SubscriptionPlans.Starter : SubscriptionPlans.Growth;

    /// <summary>
    /// Organizations whose plan a person inherits: as Institution Representative, as Coach or Supervisor of one of
    /// its Initiatives or outdoor activities, or as an accepted Student. Students and staff never get a subscription
    /// of their own for this; they simply work under their organization's plan.
    /// </summary>
    public async Task<List<OrganizationRole>> OrganizationsOf(long personId, CancellationToken ct)
    {
        var represented = await db.Set<OrganizationMember>().AsNoTracking()
            .Where(row => row.PersonId == personId && row.Status == "Active")
            .Select(row => new OrganizationRole(row.OrganizationId, "Representative")).ToListAsync(ct);
        var initiativeStaff = await (from staff in db.Set<StaffAppointment>().AsNoTracking()
                                     join initiative in db.Set<Initiative>() on staff.InitiativeId equals initiative.Id
                                     where staff.PersonId == personId && staff.Status == "Active"
                                     select new OrganizationRole(initiative.InstitutionId, staff.Role)).ToListAsync(ct);
        var outdoorStaff = await (from staff in db.Set<StaffAppointment>().AsNoTracking()
                                  join activity in db.Set<Experience>() on staff.ExperienceId equals activity.Id
                                  where staff.PersonId == personId && staff.Status == "Active"
                                  select new OrganizationRole(activity.OrganizationId, staff.Role)).ToListAsync(ct);
        var student = await (from application in db.Set<InitiativeApplication>().AsNoTracking()
                             join initiative in db.Set<Initiative>() on application.InitiativeId equals initiative.Id
                             where application.PersonId == personId && application.Status == "Accepted"
                             select new OrganizationRole(initiative.InstitutionId, "Student")).ToListAsync(ct);
        return represented.Concat(initiativeStaff).Concat(outdoorStaff).Concat(student)
            .DistinctBy(row => (row.OrganizationId, row.Role)).ToList();
    }

    public sealed record OrganizationRole(long OrganizationId, string Role)
    {
        public bool IsStaff => Role is "Representative" or "Coach" or "Supervisor";
    }

    // ---- Monthly usage (atomic) -------------------------------------------------------------------

    /// <summary>
    /// Uses <paramref name="amount"/> units of a monthly allowance. Returns false when the limit would be passed
    /// (only while enforcement is on). One conditional UPDATE does the check and the change together, so two
    /// requests at the same moment can never both take the last unit.
    /// </summary>
    public async Task<bool> TryUse(long? personId, long? organizationId, string metric, int amount, int monthlyLimit, CancellationToken ct)
    {
        if (amount <= 0) return true;
        var month = SubscriptionPlans.MonthStart(Now);
        await EnsureCounter(personId, organizationId, metric, month, ct);
        var limit = EnforcementEnabled ? monthlyLimit : int.MaxValue;
        var changed = personId is long person
            ? await db.Database.ExecuteSqlInterpolatedAsync($@"UPDATE [billing].[UsageCounter]
                SET [Used] = [Used] + {amount}, [LastUsedAtUtc] = {Now}
                WHERE [PersonId] = {person} AND [Metric] = {metric} AND [PeriodStart] = {month} AND [Used] <= {limit} - {amount}", ct)
            : await db.Database.ExecuteSqlInterpolatedAsync($@"UPDATE [billing].[UsageCounter]
                SET [Used] = [Used] + {amount}, [LastUsedAtUtc] = {Now}
                WHERE [OrganizationId] = {organizationId} AND [Metric] = {metric} AND [PeriodStart] = {month} AND [Used] <= {limit} - {amount}", ct);
        return changed == 1;
    }

    /// <summary>Gives units back, for example when the AI service failed and the person got no answer.</summary>
    public async Task GiveBack(long? personId, long? organizationId, string metric, int amount, CancellationToken ct)
    {
        if (amount <= 0) return;
        var month = SubscriptionPlans.MonthStart(Now);
        if (personId is long person)
            await db.Database.ExecuteSqlInterpolatedAsync($@"UPDATE [billing].[UsageCounter]
                SET [Used] = CASE WHEN [Used] >= {amount} THEN [Used] - {amount} ELSE 0 END, [LastUsedAtUtc] = {Now}
                WHERE [PersonId] = {person} AND [Metric] = {metric} AND [PeriodStart] = {month}", ct);
        else
            await db.Database.ExecuteSqlInterpolatedAsync($@"UPDATE [billing].[UsageCounter]
                SET [Used] = CASE WHEN [Used] >= {amount} THEN [Used] - {amount} ELSE 0 END, [LastUsedAtUtc] = {Now}
                WHERE [OrganizationId] = {organizationId} AND [Metric] = {metric} AND [PeriodStart] = {month}", ct);
    }

    public async Task<int> Used(long? personId, long? organizationId, string metric, CancellationToken ct)
    {
        var month = SubscriptionPlans.MonthStart(Now);
        return await db.Set<UsageCounter>().AsNoTracking()
            .Where(row => row.PersonId == personId && row.OrganizationId == organizationId && row.Metric == metric && row.PeriodStart == month)
            .Select(row => row.Used).FirstOrDefaultAsync(ct);
    }

    // A new month (or a first use) needs its row. Two first requests at once: one INSERT wins, the other's
    // duplicate-key error is expected and ignored, then both run the same conditional UPDATE.
    private async Task EnsureCounter(long? personId, long? organizationId, string metric, DateOnly month, CancellationToken ct)
    {
        var exists = await db.Set<UsageCounter>().AsNoTracking().AnyAsync(row => row.PersonId == personId &&
            row.OrganizationId == organizationId && row.Metric == metric && row.PeriodStart == month, ct);
        if (exists) return;
        try
        {
            await db.Database.ExecuteSqlInterpolatedAsync($@"INSERT [billing].[UsageCounter] ([PersonId], [OrganizationId], [Metric], [PeriodStart], [Used])
                VALUES ({personId}, {organizationId}, {metric}, {month}, 0)", ct);
        }
        catch (SqlException error) when (error.Number is 2601 or 2627) { }
    }

    // ---- Personal checks (null = allowed, otherwise a calm explanation) ----------------------------

    /// <summary>Extra (optional) practices per week. The existing two-per-day rule still applies on top.</summary>
    public async Task<string?> ExtraPracticeBlocked(long personId, int startedThisWeek, CancellationToken ct)
    {
        if (!EnforcementEnabled) return null;
        var limits = await PersonalLimits(personId, ct);
        return startedThisWeek < limits.ExtraPracticesPerWeek ? null
            : $"Your {limits.Name} plan includes {Count(limits.ExtraPracticesPerWeek, "extra practice")} a week. Scheduled practices are always available.";
    }

    public async Task<string?> ShieldSitesBlocked(long personId, int sites, CancellationToken ct)
    {
        if (!EnforcementEnabled) return null;
        var limits = await PersonalLimits(personId, ct);
        return sites <= limits.ShieldSites ? null
            : $"Your {limits.Name} plan protects up to {Count(limits.ShieldSites, "site")} at a time.";
    }

    /// <summary>Active custom reminders (Azm reminder automations that are not paused).</summary>
    public async Task<string?> ReminderBlocked(long personId, int activeReminders, CancellationToken ct)
    {
        if (!EnforcementEnabled) return null;
        var limits = await PersonalLimits(personId, ct);
        return activeReminders < limits.ActiveReminders ? null
            : $"Your {limits.Name} plan keeps {Count(limits.ActiveReminders, "active reminder")}. Pause or delete one, or upgrade to Plus.";
    }

    public async Task<string?> SmartAutomationBlocked(long personId, CancellationToken ct)
    {
        if (!EnforcementEnabled) return null;
        return (await PersonalLimits(personId, ct)).SmartAutomations ? null
            : "Weekly summaries and opportunity alerts are part of DeepSprout Plus. Simple reminders stay available.";
    }

    public async Task<string?> AdvancedRoutineBlocked(long personId, CancellationToken ct)
    {
        if (!EnforcementEnabled) return null;
        return (await PersonalLimits(personId, ct)).AdvancedRoutine ? null
            : "Every-other-week repeats are part of DeepSprout Plus. Weekly routines on any days stay available.";
    }

    public async Task<bool> HistoricalInsightsAllowed(long personId, CancellationToken ct) =>
        !EnforcementEnabled || (await PersonalLimits(personId, ct)).HistoricalInsights;

    // ---- Organization checks ---------------------------------------------------------------------

    /// <summary>
    /// Takes an update lock on the organization row inside the caller's transaction, so two staff members acting at
    /// the same moment in different Initiatives or activities are counted one after the other.
    /// </summary>
    private Task LockOrganization(long organizationId, CancellationToken ct) =>
        db.Database.ExecuteSqlInterpolatedAsync($"SELECT [Id] FROM [org].[Organization] WITH (UPDLOCK, HOLDLOCK) WHERE [Id] = {organizationId}", ct);

    /// <summary>Called before an Initiative is first published. Drafts are never limited.</summary>
    public async Task<string?> InitiativeBlocked(long organizationId, CancellationToken ct)
    {
        if (!EnforcementEnabled) return null;
        await LockOrganization(organizationId, ct);
        var limits = await OrganizationLimits(organizationId, ct);
        var active = await db.Set<Initiative>().CountAsync(row => row.InstitutionId == organizationId &&
            (row.Status == "Published" || row.Status == "RegistrationClosed"), ct);
        return active < limits.ActiveInitiatives ? null
            : $"Your organization's {limits.Name} plan runs {Count(limits.ActiveInitiatives, "active Initiative")} at a time. Drafts are saved.";
    }

    /// <summary>
    /// Called before a seat is offered or a student is accepted. Counts accepted, suspended and held seats across
    /// all of the organization's Initiatives. The per-Initiative maximum of 135 is checked separately and first.
    /// </summary>
    public async Task<string?> EnrollmentBlocked(long organizationId, CancellationToken ct)
    {
        if (!EnforcementEnabled) return null;
        await LockOrganization(organizationId, ct);
        var limits = await OrganizationLimits(organizationId, ct);
        var now = Now;
        var used = await (from application in db.Set<InitiativeApplication>()
                          join initiative in db.Set<Initiative>() on application.InitiativeId equals initiative.Id
                          where initiative.InstitutionId == organizationId &&
                              (application.Status == "Accepted" || application.Status == "Suspended" ||
                               application.Status == "Offered" && application.OfferExpiresAtUtc > now)
                          select application.Id).CountAsync(ct);
        return used < limits.ActiveEnrollments ? null
            : $"Your organization's {limits.Name} plan includes {limits.ActiveEnrollments} active student enrollments across its Initiatives. The application stays pending review.";
    }

    public async Task<string?> OutdoorActivityBlocked(long organizationId, CancellationToken ct)
    {
        if (!EnforcementEnabled) return null;
        await LockOrganization(organizationId, ct);
        var limits = await OrganizationLimits(organizationId, ct);
        var active = await db.Set<Experience>().CountAsync(row => row.OrganizationId == organizationId &&
            (row.Status == "Published" || row.Status == "Suspended"), ct);
        return active < limits.ActiveOutdoorActivities ? null
            : $"Your organization's {limits.Name} plan runs {Count(limits.ActiveOutdoorActivities, "active outdoor activity", "active outdoor activities")} at a time. The draft is saved.";
    }

    public async Task<string?> BookingBlocked(long organizationId, CancellationToken ct)
    {
        if (!EnforcementEnabled) return null;
        await LockOrganization(organizationId, ct);
        var limits = await OrganizationLimits(organizationId, ct);
        var confirmed = await (from booking in db.Set<ExperienceBooking>()
                               join activity in db.Set<Experience>() on booking.ExperienceId equals activity.Id
                               where activity.OrganizationId == organizationId && booking.Status == "Confirmed" &&
                                   (activity.Status == "Published" || activity.Status == "Suspended")
                               select booking.Id).CountAsync(ct);
        return confirmed < limits.ConfirmedBookings ? null
            : "This activity's organizer has reached the confirmed bookings included in its plan. Please contact the organizer.";
    }

    public async Task<bool> CrossInitiativeReportsAllowed(long organizationId, CancellationToken ct) =>
        !EnforcementEnabled || (await OrganizationLimits(organizationId, ct)).CrossInitiativeReports;

    // ---- Usage summaries (My Subscription) -----------------------------------------------------------

    /// <summary>Extra (on-demand) practices started in the current Monday–Sunday week, in the practice time zone.</summary>
    public async Task<int> ExtraPracticesThisWeek(long personId, CancellationToken ct)
    {
        var now = Now;
        var today = PracticeCatalog.LocalDate(now);
        var monday = today.AddDays(-(((int)today.DayOfWeek + 6) % 7));
        var since = now.AddDays(-8);
        var starts = await db.Set<PracticeAttempt>().AsNoTracking()
            .Where(row => row.PersonId == personId && row.Source == "OnDemand" && row.StartedAtUtc >= since)
            .Select(row => row.StartedAtUtc).ToListAsync(ct);
        return starts.Count(start => PracticeCatalog.LocalDate(start) >= monday);
    }

    public async Task<List<Models.UsageLine>> PersonalUsage(long personId, SubscriptionPlans.PersonalLimits limits, CancellationToken ct)
    {
        var profile = await db.Set<IndividualProfile>().AsNoTracking().SingleOrDefaultAsync(row => row.PersonId == personId, ct);
        var automations = profile is null ? [] : AzmPreferences.Automations(profile);
        var voiceSeconds = await Used(personId, null, AzmVoiceSeconds, ct);
        return
        [
            new("Azm requests this month", await Used(personId, null, AzmRequest, ct), limits.AzmRequestsPerMonth, "requests"),
            new("Azm voice this month", (int)Math.Ceiling(voiceSeconds / 60.0), limits.AzmVoiceMinutesPerMonth, "minutes"),
            new("Extra practices this week", await ExtraPracticesThisWeek(personId, ct), limits.ExtraPracticesPerWeek, "practices",
                "Scheduled practices are never counted."),
            new("Active reminders", automations.Count(item => item.Kind == "reminder" && !item.Paused), limits.ActiveReminders, "reminders")
        ];
    }

    public async Task<List<Models.UsageLine>> OrganizationUsage(long organizationId, SubscriptionPlans.OrganizationLimits limits, CancellationToken ct)
    {
        var now = Now;
        var initiatives = await db.Set<Initiative>().CountAsync(row => row.InstitutionId == organizationId &&
            (row.Status == "Published" || row.Status == "RegistrationClosed"), ct);
        var enrollments = await (from application in db.Set<InitiativeApplication>()
                                 join initiative in db.Set<Initiative>() on application.InitiativeId equals initiative.Id
                                 where initiative.InstitutionId == organizationId &&
                                     (application.Status == "Accepted" || application.Status == "Suspended" ||
                                      application.Status == "Offered" && application.OfferExpiresAtUtc > now)
                                 select application.Id).CountAsync(ct);
        var activities = await db.Set<Experience>().CountAsync(row => row.OrganizationId == organizationId &&
            (row.Status == "Published" || row.Status == "Suspended"), ct);
        var bookings = await (from booking in db.Set<ExperienceBooking>()
                              join activity in db.Set<Experience>() on booking.ExperienceId equals activity.Id
                              where activity.OrganizationId == organizationId && booking.Status == "Confirmed" &&
                                  (activity.Status == "Published" || activity.Status == "Suspended")
                              select booking.Id).CountAsync(ct);
        return
        [
            new("Active Initiatives", initiatives, limits.ActiveInitiatives, "Initiatives"),
            new("Active student enrollments", enrollments, limits.ActiveEnrollments, "students", "Each Initiative still accepts at most 135 students."),
            new("Active outdoor activities", activities, limits.ActiveOutdoorActivities, "activities"),
            new("Confirmed bookings", bookings, limits.ConfirmedBookings, "bookings"),
            new("Shared Azm requests this month", await Used(null, organizationId, AzmRequest, ct), limits.AzmRequestsPerMonth, "requests")
        ];
    }

    // ---- Responses ---------------------------------------------------------------------------------

    /// <summary>
    /// A plan-limit refusal: 403 with a plain message (shown by existing pages as-is) and a header that tells
    /// the browser which plan would allow it, so a calm upgrade note can be offered.
    /// </summary>
    public static ObjectResult Limit(ControllerBase controller, string message, string upgradeTo)
    {
        controller.Response.Headers[LimitHeader] = upgradeTo;
        return new ObjectResult(message) { StatusCode = StatusCodes.Status403Forbidden };
    }

    private static string Count(int value, string singular, string? plural = null) =>
        $"{value} {(value == 1 ? singular : plural ?? singular + "s")}";
}
