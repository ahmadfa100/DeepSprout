using MailKit.Net.Smtp;
using MailKit.Security;
using MimeKit;

namespace DeepSprout.Web.Services;

public sealed class VerificationEmail(IConfiguration configuration, IWebHostEnvironment environment, ILogger<VerificationEmail> logger)
{
    private string? Setting(string key) => configuration["Smtp:" + key];

    public bool IsConfigured => !string.IsNullOrWhiteSpace(Setting("Host")) &&
        int.TryParse(Setting("Port"), out var port) && port is > 0 and <= 65535 &&
        MailboxAddress.TryParse(Setting("SenderEmail"), out _) &&
        (Setting("Security") is "StartTls" or "ImplicitTls" || IsLocalTest) &&
        (string.IsNullOrWhiteSpace(Setting("Username")) == string.IsNullOrWhiteSpace(Setting("Password"))) &&
        PublicOrigin() is not null;

    private bool IsLocalTest => environment.IsDevelopment() && Setting("Security") == "Loopback" &&
        Setting("Host") is "localhost" or "127.0.0.1" or "::1" && string.IsNullOrWhiteSpace(Setting("Username"));

    private Uri? PublicOrigin()
    {
        if (!Uri.TryCreate(Setting("PublicOrigin"), UriKind.Absolute, out var uri) ||
            (uri.Scheme != "https" && !(environment.IsDevelopment() && uri.Scheme == "http" && uri.IsLoopback)) ||
            uri.UserInfo.Length != 0 || uri.PathAndQuery != "/" || uri.Fragment.Length != 0) return null;
        return uri;
    }

    public Task<bool> Send(string recipient, long userId, string token, string code, CancellationToken ct)
    {
        if (!IsConfigured) return Task.FromResult(false);
        // The fragment stays in the browser and is submitted in an antiforgery-protected form.
        var link = new Uri(PublicOrigin()!, $"/account/confirm-email#user={userId}&token={Uri.EscapeDataString(token)}");
        return SendAsync(recipient, $"{code} is your DeepSprout verification code",
            $"Your DeepSprout verification code is:\n\n    {code}\n\n" +
            "Enter it on the Verify your email page. The code expires after a few minutes.\n\n" +
            $"You can also confirm your email address with this link:\n\n{link.AbsoluteUri}\n\n" +
            "If you did not create a DeepSprout account, you can ignore this email.", ct);
    }

    internal static bool IsReservedDomain(string recipient)
    {
        var domain = recipient[(recipient.LastIndexOf('@') + 1)..].TrimEnd('.').ToLowerInvariant();
        return domain is "test" or "example" or "invalid" or "localhost" || domain.EndsWith(".test") ||
            domain.EndsWith(".example") || domain.EndsWith(".invalid") || domain.EndsWith(".localhost") ||
            domain is "example.com" or "example.net" or "example.org";
    }

    internal string? WorkflowLink(string path) => PublicOrigin() is { } origin ? new Uri(origin, path).AbsoluteUri : null;

    internal enum Outcome { Sent, Transient, Permanent }

    public async Task<bool> SendAsync(string recipient, string subject, string body, CancellationToken ct,
        Guid? eventId = null, string? html = null) =>
        await Deliver(recipient, subject, body, ct, eventId, html) == Outcome.Sent;

    // A 5xx SMTP reply (for example an unknown mailbox) will not succeed on retry, so queued senders stop.
    internal async Task<Outcome> Deliver(string recipient, string subject, string body, CancellationToken ct,
        Guid? eventId = null, string? html = null)
    {
        if (!IsConfigured) return Outcome.Transient;
        // Reserved test domains (RFC 2606) never receive mail. Seeded showcase accounts use them.
        if (IsReservedDomain(recipient))
        {
            logger.LogInformation("Email to a reserved test domain was not delivered.");
            return Outcome.Permanent;
        }
        using var message = new MimeMessage();
        message.From.Add(new MailboxAddress(Setting("SenderName") ?? "DeepSprout", MailboxAddress.Parse(Setting("SenderEmail")!).Address));
        message.To.Add(new MailboxAddress("", recipient));
        message.Subject = subject;
        if (eventId.HasValue) message.MessageId = $"{eventId.Value:N}@{PublicOrigin()!.Host}";
        message.Body = new BodyBuilder { TextBody = body, HtmlBody = html }.ToMessageBody();

        // StartTls fails when the server does not offer STARTTLS. It never falls back to plain text.
        var security = Setting("Security") switch
        {
            "StartTls" => SecureSocketOptions.StartTls,
            "ImplicitTls" => SecureSocketOptions.SslOnConnect,
            _ => SecureSocketOptions.None
        };
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        using var client = new SmtpClient { Timeout = 15000 };
        try
        {
            await client.ConnectAsync(Setting("Host")!, int.Parse(Setting("Port")!), security, deadline.Token);
            var username = Setting("Username");
            if (!string.IsNullOrWhiteSpace(username))
                await client.AuthenticateAsync(username, Setting("Password")!, deadline.Token);
            await client.SendAsync(FormatOptions.Default, new MailKit.SendRequest(message), deadline.Token);
            return Outcome.Sent;
        }
        catch (SmtpCommandException ex) when ((int)ex.StatusCode >= 500)
        {
            logger.LogWarning("SMTP delivery permanently refused: {Status}", (int)ex.StatusCode);
            return Outcome.Permanent;
        }
        catch (Exception ex) when (ex is IOException or System.Net.Sockets.SocketException or
            System.Security.Authentication.AuthenticationException or MailKit.Security.AuthenticationException or
            SmtpCommandException or SmtpProtocolException or SslHandshakeException or OperationCanceledException or
            NotSupportedException or ArgumentException)
        {
            // Provider diagnostics can include addresses or message contents, so only the failure type is logged.
            logger.LogWarning("SMTP delivery failed: {FailureType}", ex.GetType().Name);
            return Outcome.Transient;
        }
    }
}
