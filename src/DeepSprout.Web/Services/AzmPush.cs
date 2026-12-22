using System.Text.Json;
using DeepSprout.Infrastructure.V5;
using Lib.Net.Http.WebPush;
using Microsoft.EntityFrameworkCore;
using Lib.Net.Http.WebPush.Authentication;
using Notification = DeepSprout.Domain.V5.Notification;
using StoredSubscription = DeepSprout.Domain.V5.PushSubscription;

namespace DeepSprout.Web.Services;

// Sends Web Push messages for ops.PushSubscription rows (one row = one browser on one device).
// The payload is end-to-end encrypted by the library (RFC 8291), but it can still appear on a lock screen,
// so it only ever contains a generic sentence and a link that is authorized again when it is opened.
public sealed class AzmPush(HttpClient http, AzmSettings settings, ILogger<AzmPush> logger)
{
    public enum Result { Sent, Gone, Retry }

    // Push services of the browsers DeepSprout supports. The server only ever sends to these hosts,
    // so a submitted "endpoint" cannot make DeepSprout call an arbitrary address.
    private static readonly string[] AllowedHosts = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
    private static readonly string[] AllowedSuffixes = [".notify.windows.com", ".push.apple.com", ".push.services.mozilla.com"];

    public bool Configured => settings.PushConfigured;
    public string? PublicKey => settings.PushPublicKey;

    // The app can run while the optional Web Push migration is pending.
    internal static Task<bool> StorageAvailable(DeepSproutV5DbContext db, CancellationToken ct) =>
        db.Database.SqlQueryRaw<bool>("""
            SELECT CAST(CASE WHEN OBJECT_ID(N'ops.PushSubscription', N'U') IS NULL THEN 0 ELSE 1 END AS bit) AS [Value]
            """).SingleAsync(ct);

    internal static bool ValidEndpoint(string? endpoint) =>
        endpoint is { Length: > 20 and <= 800 } &&
        Uri.TryCreate(endpoint, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort &&
        string.IsNullOrEmpty(uri.UserInfo) && uri.HostNameType == UriHostNameType.Dns &&
        (AllowedHosts.Contains(uri.Host) || AllowedSuffixes.Any(suffix => uri.Host.EndsWith(suffix, StringComparison.Ordinal)));

    // p256dh is an uncompressed P-256 public key (65 bytes starting with 4); auth is a 16-byte secret.
    internal static bool ValidKeys(string? p256dh, string? auth) =>
        Base64Url(p256dh, 120) is { Length: 65 } key && key[0] == 4 && Base64Url(auth, 40) is { Length: 16 };

    private static byte[]? Base64Url(string? value, int maxLength)
    {
        if (string.IsNullOrEmpty(value) || value.Length > maxLength || value.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '=')))
            return null;
        var text = value.TrimEnd('=').Replace('-', '+').Replace('_', '/');
        text = text.PadRight(text.Length + (4 - text.Length % 4) % 4, '=');
        try { return Convert.FromBase64String(text); } catch (FormatException) { return null; }
    }

    // "Chrome on Windows". Only the browser family and system are kept, never the full user agent.
    internal static string DeviceLabel(string? userAgent)
    {
        var agent = userAgent ?? "";
        var browser = agent.Contains("Edg/") ? "Edge" : agent.Contains("OPR/") ? "Opera" : agent.Contains("Firefox/") ? "Firefox" :
            agent.Contains("Chrome/") ? "Chrome" : agent.Contains("Safari/") ? "Safari" : "Browser";
        var system = agent.Contains("Android") ? "Android" : agent.Contains("iPhone") || agent.Contains("iPad") ? "iOS" :
            agent.Contains("Windows") ? "Windows" : agent.Contains("Mac OS X") ? "macOS" : agent.Contains("Linux") ? "Linux" : "this device";
        return $"{browser} on {system}";
    }

    // Lock-screen text. Azm messages and anything personal stay generic: the details are only shown inside DeepSprout.
    internal static string LockScreenText(Notification row) => row.TemplateCode switch
    {
        AzmReminderWorker.ReminderTemplate => "Azm has a reminder for you.",
        AzmReminderWorker.SummaryTemplate => "Your weekly summary is ready.",
        AzmReminderWorker.OpportunityTemplate => "A new opportunity matches one of your alerts.",
        AzmReminderWorker.ReviewTemplate => "Your weekly check-in is ready.",
        AzmPushTest => "Notifications are working on this device.",
        _ when row.TemplateCode.StartsWith("Azm.", StringComparison.Ordinal) => "Azm has an update for you.",
        _ => InAppNotifications.Describe(row).Title + "."
    };

    internal const string AzmPushTest = "Azm.PushTest";

    // An HttpOnly cookie remembers which device row this browser registered, so signing out from any page
    // (not only pages that load Azm) revokes this browser's notifications on the server.
    internal const string DeviceCookie = "DeepSprout.PushDevice";

    internal static void RememberDevice(HttpResponse response, Guid deviceId) =>
        response.Cookies.Append(DeviceCookie, deviceId.ToString("N"), new CookieOptions
        {
            HttpOnly = true, Secure = true, SameSite = SameSiteMode.Strict, Path = "/", MaxAge = TimeSpan.FromDays(400), IsEssential = true
        });

    internal static async Task RevokeOnSignOut(DeepSproutV5DbContext db, HttpRequest request, HttpResponse response, long personId,
        DateTime now, CancellationToken ct)
    {
        if (!Guid.TryParseExact(request.Cookies[DeviceCookie], "N", out var deviceId)) return;
        if (await StorageAvailable(db, ct))
        {
            await db.Set<StoredSubscription>()
                .Where(row => row.PublicId == deviceId && row.PersonId == personId && row.RevokedAtUtc == null)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.RevokedAtUtc, now).SetProperty(row => row.RevokeReason, "SignedOut"), ct);
        }
        response.Cookies.Delete(DeviceCookie, new CookieOptions { Path = "/", Secure = true, SameSite = SameSiteMode.Strict });
    }

    public async Task<Result> Send(StoredSubscription device, string body, string url, string tag, TimeSpan timeToLive, CancellationToken ct)
    {
        if (!Configured || !ValidEndpoint(device.Endpoint)) return Result.Gone;
        var subscription = new PushSubscription { Endpoint = device.Endpoint };
        subscription.SetKey(PushEncryptionKeyName.P256DH, device.P256dh);
        subscription.SetKey(PushEncryptionKeyName.Auth, device.Auth);
        var payload = JsonSerializer.Serialize(new { title = "DeepSprout", body, url, tag });
        var message = new PushMessage(payload)
        {
            TimeToLive = (int)Math.Clamp(timeToLive.TotalSeconds, 60, 43_200),
            Urgency = PushMessageUrgency.Normal
        };
        var client = new PushServiceClient(http)
        {
            DefaultAuthentication = new VapidAuthentication(settings.PushPublicKey!, settings.PushPrivateKey!) { Subject = settings.PushSubject }
        };
        try
        {
            await client.RequestPushMessageDeliveryAsync(subscription, message, ct);
            return Result.Sent;
        }
        catch (PushServiceClientException error) when ((int)error.StatusCode is 404 or 410)
        {
            return Result.Gone; // the browser unsubscribed or the subscription expired
        }
        catch (PushServiceClientException error) when ((int)error.StatusCode is 400 or 401 or 403 or 413)
        {
            // A permanent problem with this subscription or our keys: retrying the same message will not help.
            logger.LogWarning("Push service refused a message: {Status}", (int)error.StatusCode);
            return (int)error.StatusCode is 401 or 403 ? Result.Retry : Result.Gone;
        }
        catch (Exception error) when (error is PushServiceClientException or HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            logger.LogInformation("Push delivery will be retried: {FailureType}", error.GetType().Name);
            return Result.Retry;
        }
    }
}
