using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// Pushes in-app notifications (ops.Notification) to the browsers where people allowed Web Push.
// It does not create notifications: every DeepSprout notification, from Azm or from any workflow, still starts
// as an ops.Notification row, and this worker only delivers it to devices.
//
// Each device row remembers the highest notification Id it has handled (LastNotificationId). Before sending,
// the worker moves that number forward with a conditional UPDATE ("only if it still has the value I read").
// Only one worker can win that update, so a notification is pushed at most once per device, even with two
// servers or after a restart. The notification itself always stays in DeepSprout's notification list.
internal sealed class AzmPushWorker(IServiceScopeFactory scopes, AzmSettings settings, TimeProvider clock,
    ILogger<AzmPushWorker> logger) : BackgroundService
{
    private const int MaxPerDevice = 3; // more than this at once becomes one "You have N updates" message
    private const int MaxFailures = 8;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(Math.Clamp(settings.PushIntervalSeconds, 5, 300)), clock);
        do
        {
            try
            {
                await RunOnce(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception error)
            {
                logger.LogWarning("Push notifications could not be processed: {FailureType}", error.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    // How long a notification is still worth pushing. After that it is only shown inside DeepSprout.
    internal static TimeSpan Expiry(string template) => template switch
    {
        "SessionSoonReminder" or "SessionLinkAvailable" => TimeSpan.FromHours(1),
        AzmReminderWorker.ReminderTemplate or AzmPush.AzmPushTest => TimeSpan.FromHours(3),
        _ => TimeSpan.FromHours(12)
    };

    internal async Task<int> RunOnce(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<DeepSproutV5DbContext>();
        var push = scope.ServiceProvider.GetRequiredService<AzmPush>();
        if (!push.Configured || !await AzmPush.StorageAvailable(db, ct)) return 0;
        var now = PersonalRecords.Now(clock);
        var sent = 0;

        var devices = await db.Set<PushSubscription>().AsNoTracking().Where(row => row.RevokedAtUtc == null)
            .OrderBy(row => row.Id).Take(500).ToListAsync(ct);
        foreach (var device in devices)
        {
            // Wait longer after each temporary failure: 1, 2, 4 … 60 minutes.
            if (device.FailureCount > 0 && device.LastFailureAtUtc is { } failed &&
                now - failed < TimeSpan.FromMinutes(Math.Min(60, Math.Pow(2, device.FailureCount - 1)))) continue;

            var waiting = await db.Set<Notification>().AsNoTracking()
                .Where(row => row.RecipientPersonId == device.PersonId && row.Id > device.LastNotificationId)
                .OrderBy(row => row.Id).Take(20).ToListAsync(ct);
            if (waiting.Count == 0) continue;

            // Quiet hours: wait, without moving the watermark. Anything that expires meanwhile stays in-app only.
            var profile = await db.Set<IndividualProfile>().AsNoTracking().Where(row => row.PersonId == device.PersonId)
                .Select(row => new IndividualProfile { PreferencesJson = row.PreferencesJson, PreferredTimeZone = row.PreferredTimeZone })
                .SingleOrDefaultAsync(ct);
            var notify = profile is null ? AzmPreferences.DefaultNotify : AzmPreferences.Notify(profile);
            if (AzmPreferences.InQuietHours(notify, AzmPreferences.LocalTime(profile, now))) continue;

            var due = waiting.Where(row => row.Status == "Ready" && now - row.CreatedAtUtc <= Expiry(row.TemplateCode)).ToList();
            var claimed = waiting[^1].Id;
            var won = await db.Set<PushSubscription>()
                .Where(row => row.Id == device.Id && row.RevokedAtUtc == null && row.LastNotificationId == device.LastNotificationId)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.LastNotificationId, claimed), ct);
            if (won == 0) continue; // another worker handled this device first

            var messages = due.Count > MaxPerDevice
                ? [(Id: due[0].Id, Body: $"You have {due.Count} new DeepSprout updates.", Url: "/api/azm/push/open", Tag: "deepsprout-updates",
                    Ttl: TimeSpan.FromHours(12))]
                : due.Select(row => (row.Id, Body: AzmPush.LockScreenText(row), Url: $"/api/azm/push/open/{row.PublicId}",
                    Tag: row.PublicId.ToString("N"), Ttl: Expiry(row.TemplateCode) - (now - row.CreatedAtUtc))).ToList();
            foreach (var message in messages)
            {
                var result = await push.Send(device, message.Body, message.Url, message.Tag, message.Ttl, ct);
                var rows = db.Set<PushSubscription>().Where(row => row.Id == device.Id);
                if (result == AzmPush.Result.Sent)
                {
                    sent++;
                    await rows.ExecuteUpdateAsync(set => set.SetProperty(row => row.FailureCount, 0)
                        .SetProperty(row => row.LastSuccessAtUtc, now), ct);
                    continue;
                }
                if (result == AzmPush.Result.Gone)
                {
                    await rows.Where(row => row.RevokedAtUtc == null).ExecuteUpdateAsync(set => set
                        .SetProperty(row => row.RevokedAtUtc, now).SetProperty(row => row.RevokeReason, "Expired"), ct);
                    break;
                }
                // Temporary failure: hand this message and the ones after it back to the next round.
                var failures = device.FailureCount + 1;
                if (failures >= MaxFailures)
                    await rows.Where(row => row.RevokedAtUtc == null).ExecuteUpdateAsync(set => set
                        .SetProperty(row => row.RevokedAtUtc, now).SetProperty(row => row.RevokeReason, "Failed"), ct);
                else
                    await rows.Where(row => row.LastNotificationId == claimed).ExecuteUpdateAsync(set => set
                        .SetProperty(row => row.LastNotificationId, message.Id - 1)
                        .SetProperty(row => row.FailureCount, failures).SetProperty(row => row.LastFailureAtUtc, now), ct);
                break;
            }
        }
        if (sent > 0) logger.LogInformation("Pushed {Count} notification(s)", sent);
        return sent;
    }
}
