using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// Delivers Azm's proactive notifications. It is plain scheduling code: no language model is called to
// decide whether something is due.
//  - Personal automations saved in PreferencesJson (reminders, weekly summaries, new-opportunity alerts).
//  - "Your Weekly Review is open" when a review action becomes due.
// Each notification gets an EventPublicId computed from what it is about (person + automation + occurrence),
// and ops.Notification has a unique index on (recipient, event, template). So a retry, a second server or a
// restart can never deliver the same reminder twice.
internal sealed class AzmReminderWorker(IServiceScopeFactory scopes, AzmSettings settings, TimeProvider clock,
    ILogger<AzmReminderWorker> logger, VerificationEmail email) : BackgroundService
{
    internal const string Resource = "personal.IndividualProfile";
    internal const string ReminderTemplate = "Azm.Reminder";
    internal const string SummaryTemplate = "Azm.WeeklySummary";
    internal const string OpportunityTemplate = "Azm.NewOpportunity";
    internal const string ReviewTemplate = "Azm.WeeklyReviewDue";
    // A reminder missed while the server was off is still sent if it is at most this late; older ones expire.
    private static readonly TimeSpan Grace = TimeSpan.FromHours(3);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(Math.Clamp(settings.ReminderIntervalSeconds, 10, 600)), clock);
        do
        {
            try
            {
                await RunOnce(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception error)
            {
                logger.LogWarning("Azm reminders could not be processed: {FailureType}", error.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    internal async Task<int> RunOnce(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<DeepSproutV5DbContext>();
        var now = PersonalRecords.Now(clock);
        var sent = 0;

        // Only profiles that contain Azm settings are read.
        var profiles = await db.Set<IndividualProfile>().AsNoTracking()
            .Where(row => row.PreferencesJson != null && row.PreferencesJson.Contains("\"automations\""))
            .Select(row => new { row.Id, row.PersonId, row.PreferencesJson, row.PreferredTimeZone }).ToListAsync(ct);
        foreach (var row in profiles)
        {
            var profile = new IndividualProfile { Id = row.Id, PersonId = row.PersonId, PreferencesJson = row.PreferencesJson,
                PreferredTimeZone = row.PreferredTimeZone };
            var notify = AzmPreferences.Notify(profile);
            // Times are the person's own local times (their time zone, or the product time zone Asia/Amman).
            var zone = AzmPreferences.Zone(profile);
            var localNow = TimeZoneInfo.ConvertTimeFromUtc(now, zone);
            var quiet = AzmPreferences.InQuietHours(notify, TimeOnly.FromDateTime(localNow));
            foreach (var automation in AzmPreferences.Automations(profile).Where(item => !item.Paused))
            {
                if (quiet) break; // held: delivered after quiet hours (reminders within their grace period)
                if (await SentToday(db, row.PersonId, localNow, zone, ct) >= notify.DailyLimit) break;
                // Opportunity alerts are checked continuously: the person hears about a match soon after it is published.
                if (automation.Kind == "new-opportunity")
                {
                    sent += await Opportunities(db, row.Id, row.PersonId, automation, now, ct, Emails(notify));
                    continue;
                }
                if (Occurrence(automation, localNow, zone) is not { } due || due < automation.CreatedAtUtc) continue;
                if (now - due > Grace) continue; // expired: too late to be useful
                var template = automation.Kind == "weekly-summary" ? SummaryTemplate : ReminderTemplate;
                var eventId = EventId(row.PersonId, automation.Id, due);
                if (await Exists(db, row.PersonId, eventId, template, ct)) continue;
                var text = automation.Kind == "weekly-summary"
                    ? await WeeklySummary(db, row.PersonId, DateOnly.FromDateTime(localNow), ct)
                    : automation.Text;
                if (await Add(db, row.PersonId, row.Id, eventId, template,
                        new { title = automation.Kind == "weekly-summary" ? "Your weekly summary" : "Reminder from Azm", text, automationId = automation.Id }, now, ct,
                        Emails(notify)))
                    sent++;
            }
        }

        sent += await ReviewNotices(db, now, ct, notify => Emails(notify));
        if (sent > 0) logger.LogInformation("Azm delivered {Count} notification(s)", sent);
        return sent;
    }

    // The most recent scheduled time (UTC) at or before now, if the automation runs on that weekday.
    internal static DateTime? Occurrence(AzmAutomation automation, DateTime localNow, TimeZoneInfo zone)
    {
        if (!TimeOnly.TryParseExact(automation.Time, "HH:mm", System.Globalization.CultureInfo.InvariantCulture,
            System.Globalization.DateTimeStyles.None, out var time)) return null;
        for (var back = 0; back <= 1; back++)
        {
            var day = DateOnly.FromDateTime(localNow).AddDays(-back);
            var code = AzmPreferences.DayCodes[(int)day.DayOfWeek];
            var local = day.ToDateTime(time);
            if (automation.Days.Contains(code) && local <= localNow)
                return TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(local, DateTimeKind.Unspecified), zone);
        }
        return null;
    }

    internal static Guid EventId(long personId, Guid automationId, DateTime occurrenceUtc) =>
        new(SHA256.HashData(Encoding.UTF8.GetBytes($"azm|{personId}|{automationId}|{occurrenceUtc:O}"))[..16]);

    private static async Task<int> SentToday(DeepSproutV5DbContext db, long personId, DateTime localNow, TimeZoneInfo zone, CancellationToken ct)
    {
        var start = TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(localNow.Date, DateTimeKind.Unspecified), zone);
        return await db.Set<Notification>().CountAsync(row => row.RecipientPersonId == personId && row.ResourceKind == Resource &&
            row.CreatedAtUtc >= start, ct);
    }

    private static Task<bool> Exists(DeepSproutV5DbContext db, long personId, Guid eventId, string template, CancellationToken ct) =>
        db.Set<Notification>().AnyAsync(row => row.RecipientPersonId == personId && row.EventPublicId == eventId &&
            row.TemplateCode == template, ct);

    // Email goes out only when SMTP is set up and the person kept "Also email me" on (the default).
    private bool Emails(AzmNotifySettings notify) => notify.Email && email.IsConfigured;

    private static async Task<bool> Add(DeepSproutV5DbContext db, long personId, long profileId, Guid eventId, string template,
        object parameters, DateTime now, CancellationToken ct, bool emailToo = false)
    {
        if (await Exists(db, personId, eventId, template, ct)) return false;
        var json = JsonSerializer.Serialize(parameters);
        db.Add(new Notification
        {
            RecipientPersonId = personId, EventPublicId = eventId, TemplateCode = template, ResourceKind = Resource,
            ResourceId = profileId, Status = "Ready", CreatedAtUtc = now, ParamsJson = json.Length > 2000 ? json[..2000] : json
        });
        // Saved together with the notification: a crash cannot leave one without the other.
        if (emailToo) AzmEmail.Queue(db, personId, eventId, template, now);
        try
        {
            await db.SaveChangesAsync(ct);
            return true;
        }
        catch (DbUpdateException)
        {
            // Another instance delivered the same event first; the unique index kept one copy.
            db.ChangeTracker.Clear();
            return false;
        }
    }

    // Counts from saved records only, so the summary never contains model-written claims.
    internal static async Task<string> WeeklySummary(DeepSproutV5DbContext db, long personId, DateOnly today, CancellationToken ct)
    {
        var from = today.AddDays(-6);
        var practices = await db.Set<ScheduledAction>().CountAsync(row => row.PersonId == personId && row.ActionKind == "Practice" &&
            row.Status == "Completed" && row.LocalDate >= from && row.LocalDate <= today, ct);
        var scheduled = await db.Set<ScheduledAction>().CountAsync(row => row.PersonId == personId && row.ActionKind == "Practice" &&
            row.LocalDate >= from && row.LocalDate <= today, ct);
        var routine = await db.Set<RoutineCheckIn>().Where(row => row.PersonId == personId && row.State == "Done" &&
            row.LocalDate >= from && row.LocalDate <= today).Select(row => row.LocalDate).Distinct().CountAsync(ct);
        var parts = new List<string>();
        parts.Add(scheduled == 0 ? "No plan practices were scheduled" : $"{practices} of {scheduled} plan practices completed (system-scored)");
        parts.Add($"{routine} offline routine day{(routine == 1 ? "" : "s")} recorded (self-reported)");
        return $"Last 7 days: {string.Join("; ", parts)}.";
    }

    private static async Task<int> Opportunities(DeepSproutV5DbContext db, long profileId, long personId,
        AzmAutomation automation, DateTime now, CancellationToken ct, bool emailToo)
    {
        // Initiatives and Outdoor Activities that were published after the automation was created, are still
        // open in the future, belong to a verified Institution and mention a word of the topic.
        // Each one is announced once (its kind and id are part of the event id).
        var words = TopicWords(automation.Topic);
        if (words.Length == 0) return 0;
        var since = automation.CreatedAtUtc;
        var initiatives = await (from initiative in db.Set<Initiative>().AsNoTracking()
                                 join revision in db.Set<InitiativeRevision>() on initiative.CurrentRevisionId equals (long?)revision.Id
                                 join owner in db.Set<Organization>() on initiative.InstitutionId equals owner.Id
                                 where initiative.Status == "Published" && owner.Status == "Verified" && revision.PublishedAtUtc > since &&
                                       revision.EndsAtUtc > now
                                 orderby revision.PublishedAtUtc
                                 select new { initiative.Id, initiative.PublicId, revision.Title, Text = revision.Title + " " + revision.Summary + " " + revision.TopicCode })
            .Take(50).ToListAsync(ct);
        var activities = await (from activity in db.Set<Experience>().AsNoTracking()
                                join revision in db.Set<ExperienceRevision>() on activity.CurrentRevisionId equals (long?)revision.Id
                                join owner in db.Set<Organization>() on activity.OrganizationId equals owner.Id
                                where activity.Status == "Published" && activity.InitiativeId == null && owner.Status == "Verified" &&
                                      revision.PublishedAtUtc > since && revision.StartsAtUtc > now
                                orderby revision.PublishedAtUtc
                                select new { activity.Id, activity.PublicId, revision.Title, Text = revision.Title + " " + revision.Venue + " " + (revision.City ?? "") })
            .Take(50).ToListAsync(ct);

        var matches = initiatives.Where(item => Mentions(item.Text, words))
            .Select(item => (Kind: "initiative", item.Id, item.Title, Link: $"/member/explore#initiative={item.PublicId}"))
            .Concat(activities.Where(item => Mentions(item.Text, words))
                .Select(item => (Kind: "outdoor", item.Id, item.Title, Link: $"/member/explore#experience={item.PublicId}")))
            .Take(3);
        var sent = 0;
        foreach (var match in matches)
        {
            var eventId = new Guid(SHA256.HashData(Encoding.UTF8.GetBytes($"azm-opportunity|{personId}|{automation.Id}|{match.Kind}|{match.Id}"))[..16]);
            if (await Add(db, personId, profileId, eventId, OpportunityTemplate,
                    new { title = $"New {automation.Topic} opportunity", text = match.Title, link = match.Link }, now, ct, emailToo))
                sent++;
        }
        return sent;
    }

    // "outdoor hiking trips" -> ["outdoor", "hiking", "trip"]: words of 3+ letters, with a plural "s" removed.
    internal static string[] TopicWords(string? topic) =>
        Regex.Split(topic ?? "", @"[^\p{L}\p{N}]+").Where(word => word.Length >= 3)
            .Select(word => word.Length > 4 && word.EndsWith('s') ? word[..^1] : word)
            .Select(word => word.ToLowerInvariant()).Distinct().Take(4).ToArray();

    private static bool Mentions(string text, string[] words) =>
        words.Any(word => text.Contains(word, StringComparison.OrdinalIgnoreCase));

    // "Your Weekly Review is open" once per review action, for people who did not turn proactive messages off.
    private static async Task<int> ReviewNotices(DeepSproutV5DbContext db, DateTime now, CancellationToken ct,
        Func<AzmNotifySettings, bool> emailToo)
    {
        // Plan actions are dated in the plan time zone.
        var today = RecoveryPlanRules.Today(now, RecoveryPlanRules.TimeZone);
        var due = await (from action in db.Set<ScheduledAction>().AsNoTracking()
                         join cycle in db.Set<RecoveryCycle>() on action.CycleId equals cycle.Id
                         join profile in db.Set<IndividualProfile>() on cycle.PersonId equals profile.PersonId
                         where action.ActionKind == "WeeklyReview" && action.Status == "Due" && action.LocalDate == today &&
                               cycle.Status == "Active" && action.PersonId == cycle.PersonId
                         select new { action.Id, cycle.PersonId, ProfileId = profile.Id, profile.PreferencesJson, profile.PreferredTimeZone, cycle.StartLocalDate })
            .Take(200).ToListAsync(ct);
        var sent = 0;
        foreach (var row in due)
        {
            var profile = new IndividualProfile { PreferencesJson = row.PreferencesJson, PreferredTimeZone = row.PreferredTimeZone };
            var notify = AzmPreferences.Notify(profile);
            if (!notify.Proactive || AzmPreferences.InQuietHours(notify, AzmPreferences.LocalTime(profile, now))) continue;
            var week = row.StartLocalDate is { } start ? Math.Clamp((today.DayNumber - start.DayNumber) / 7 + 1, 1, 4) : 1;
            var eventId = new Guid(SHA256.HashData(Encoding.UTF8.GetBytes($"azm-review|{row.Id}"))[..16]);
            if (await Add(db, row.PersonId, row.ProfileId, eventId, ReviewTemplate,
                    new { title = "Your Weekly Review is open", text = $"Week {week} is ready to look back on. It takes a few minutes.", link = "/member/weekly-review" }, now, ct,
                    emailToo(notify)))
                sent++;
        }
        return sent;
    }
}
