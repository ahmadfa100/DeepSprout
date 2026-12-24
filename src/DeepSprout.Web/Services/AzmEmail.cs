using System.Net;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// Azm notices by email, through the same SMTP sender as verification and workflow emails (VerificationEmail).
// AzmReminderWorker queues one ops.OutboxMessage (Channel "Email", EventType "Azm.Email") next to each Azm
// ops.Notification when the person kept "Also email me" on. AzmEmailWorker sends it. No new table is used:
// the outbox row and Notification.EmailOutboxMessageId already exist in the approved schema.
internal static class AzmEmail
{
    internal const string EventType = "Azm.Email";

    internal sealed record Payload(long Person, string Template);
    internal sealed record Message(string Subject, string Text, string Html);

    // Queued in the same SaveChanges as the notification, so both exist or neither does.
    internal static void Queue(DeepSproutV5DbContext db, long personId, Guid eventId, string template, DateTime now) =>
        db.Add(new OutboxMessage
        {
            EventPublicId = eventId, EventType = EventType, DedupKey = $"azm:{personId}:{template}", Channel = "Email",
            Status = "Pending", PayloadJson = JsonSerializer.Serialize(new Payload(personId, template)),
            OccurredAtUtc = now, NextAttemptAtUtc = now, CreatedAtUtc = now
        });

    // "samer.khasawneh@gmail.com" -> "sa…@gmail.com": enough to recognise the address, not to copy it.
    internal static string Mask(string address)
    {
        var at = address.LastIndexOf('@');
        return at <= 0 ? "your verified address" : $"{address[..Math.Min(2, at)]}…{address[at..]}";
    }

    internal static Message Compose(string? name, string title, string text, string? link)
    {
        var hello = name is null ? "Hello," : $"Hello {name},";
        var plain = $"{hello}\n\n{title}\n{text}\n\n" + (link is null ? "" : $"Open DeepSprout: {link}\n\n") +
            "You get this because Azm email notices are on. Turn them off in Azm settings, under Notifications.\n";
        string E(string value) => WebUtility.HtmlEncode(value);
        var button = link is null ? "" :
            $"""<tr><td style="padding:22px 0 4px"><a href="{E(link)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#123f34;color:#ffffff;font-weight:700;font-size:14px;text-decoration:none">Open in DeepSprout</a></td></tr>""";
        var html = $"""
            <!doctype html><html><body style="margin:0;padding:0;background:#f4f6ee">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6ee;padding:28px 12px;font-family:'DM Sans',Segoe UI,Arial,sans-serif">
            <tr><td align="center">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fffefa;border:1px solid #e2e9de;border-radius:22px;overflow:hidden">
            <tr><td style="height:6px;background:linear-gradient(90deg,#168557,#8fcf9b,#d8b25a)"></td></tr>
            <tr><td style="padding:26px 28px 8px">
              <table role="presentation" cellpadding="0" cellspacing="0"><tr>
                <td style="width:42px;height:42px;border-radius:50%;background:#dff2df;text-align:center;font-size:22px;line-height:42px">&#127793;</td>
                <td style="padding-left:12px;color:#123f34;font-weight:700;font-size:15px">Azm<br><span style="color:#5d7469;font-weight:400;font-size:12.5px">your DeepSprout guide</span></td>
              </tr></table>
            </td></tr>
            <tr><td style="padding:12px 28px 26px;color:#173c33;font-size:15px;line-height:1.55">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
              <tr><td style="padding-bottom:10px">{E(hello)}</td></tr>
              <tr><td style="color:#123f34;font-size:19px;font-weight:700;line-height:1.3;padding-bottom:6px">{E(title)}</td></tr>
              <tr><td>{E(text)}</td></tr>
              {button}
              </table>
            </td></tr>
            <tr><td style="padding:14px 28px 22px;border-top:1px solid #eef2ec;color:#5d7469;font-size:12px;line-height:1.5">
              You get this because Azm email notices are on. You can turn them off in Azm settings, under Notifications.
            </td></tr>
            </table>
            </td></tr></table></body></html>
            """;
        return new Message($"Azm · {title}", plain, html);
    }
}

// Sends queued Azm emails. Like WorkflowNotificationWorker, it locks one outbox row at a time (UPDLOCK, READPAST),
// so two servers never send the same email, and it retries temporary SMTP failures with a growing wait.
internal sealed class AzmEmailWorker(IServiceScopeFactory scopes, VerificationEmail email, TimeProvider clock,
    ILogger<AzmEmailWorker> logger) : BackgroundService
{
    private const int MaxAttempts = 6;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15), clock);
        do
        {
            try
            {
                for (var count = 0; count < 20 && await RunOnce(stoppingToken); count++) { }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception error)
            {
                logger.LogWarning("Azm emails could not be processed: {FailureType}", error.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    // Returns true when one outbox row was handled (sent, retried later or given up).
    internal async Task<bool> RunOnce(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<DeepSproutV5DbContext>();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var now = PersonalRecords.Now(clock);
        var rows = await db.Set<OutboxMessage>().FromSqlInterpolated($"""
            SELECT TOP (1) * FROM [ops].[OutboxMessage] WITH (UPDLOCK, READPAST, ROWLOCK)
            WHERE [Status] = 'Pending' AND [Channel] = 'Email' AND [EventType] = {AzmEmail.EventType}
              AND [NextAttemptAtUtc] <= {now}
            ORDER BY [NextAttemptAtUtc], [Id]
            """).AsTracking().ToListAsync(ct);
        if (rows.Count == 0) return false;
        var item = rows[0];
        var payload = JsonSerializer.Deserialize<AzmEmail.Payload>(item.PayloadJson);
        var notice = payload is null ? null : await db.Set<Notification>().SingleOrDefaultAsync(row =>
            row.EventPublicId == item.EventPublicId && row.RecipientPersonId == payload.Person && row.TemplateCode == payload.Template, ct);
        var account = notice is null ? null : await db.Users.AsNoTracking()
            .Where(user => user.PersonId == notice.RecipientPersonId && user.EmailConfirmed).Select(user => user.Email).SingleOrDefaultAsync(ct);

        if (notice is null || string.IsNullOrWhiteSpace(account))
            GiveUp(item, notice is null ? "The notification no longer exists" : "No verified email");
        else if (now - notice.CreatedAtUtc > AzmPushWorker.Expiry(notice.TemplateCode) + TimeSpan.FromHours(1))
            GiveUp(item, "Too late to be useful"); // for example, SMTP was down for hours: the notice stays in-app
        else
        {
            notice.EmailOutboxMessageId = item.Id;
            var copy = InAppNotifications.Describe(notice);
            var name = AzmEmailName(await db.Set<Person>().Where(row => row.Id == notice.RecipientPersonId)
                .Select(row => row.DisplayName).SingleOrDefaultAsync(ct));
            var message = AzmEmail.Compose(name, copy.Title, copy.Text, email.WorkflowLink($"/api/azm/push/open/{notice.PublicId}"));
            item.Attempts++;
            var outcome = await email.Deliver(account, message.Subject, message.Text, ct, item.EventPublicId, message.Html);
            if (outcome == VerificationEmail.Outcome.Sent)
            {
                item.Status = "Delivered";
                item.DeliveredAtUtc = PersonalRecords.Now(clock);
                item.LastError = null;
                item.NextAttemptAtUtc = null;
            }
            else if (outcome == VerificationEmail.Outcome.Permanent || item.Attempts >= MaxAttempts)
                GiveUp(item, outcome == VerificationEmail.Outcome.Permanent ? "SMTP permanently refused the address" : "SMTP did not accept the message");
            else
            {
                item.LastError = email.IsConfigured ? "SMTP did not accept the message" : "SMTP unavailable";
                item.NextAttemptAtUtc = now.AddMinutes(Math.Min(60, 1 << item.Attempts)); // 2, 4, 8 … 60 minutes
            }
        }
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return true;
    }

    private static string? AzmEmailName(string? displayName) => Controllers.AzmController.FirstName(displayName);

    private static void GiveUp(OutboxMessage item, string reason)
    {
        item.Status = "DeadLetter";
        item.LastError = reason;
        item.NextAttemptAtUtc = null;
    }
}
