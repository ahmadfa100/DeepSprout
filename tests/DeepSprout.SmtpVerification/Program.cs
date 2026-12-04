using DeepSprout.Web.Controllers;
using DeepSprout.Web.Services;
using MailKit.Net.Smtp;
using MailKit.Security;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

// Checks the real SMTP configuration with the application's own sender. Secret values are never printed.
//   check                 report configuration as FOUND/MISSING
//   tls                   connect with STARTTLS only (no login, no message)
//   bad-password <to>     confirm a wrong password is refused (nothing is sent)
//   send <to>             send one neutral smoke-test message
var command = args.FirstOrDefault() ?? "check";
var recipient = args.Skip(1).FirstOrDefault();

var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    EnvironmentName = "Development",
    ApplicationName = typeof(AccountController).Assembly.GetName().Name
});
if (command == "bad-password")
    builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["Smtp:Password"] = "invalid-app-password" });
builder.Services.AddSingleton<VerificationEmail>();
using var app = builder.Build();
var settings = app.Configuration;
var email = app.Services.GetRequiredService<VerificationEmail>();

string Found(string key) => string.IsNullOrWhiteSpace(settings[key]) ? "MISSING" : "FOUND";
Console.WriteLine($"Smtp:Host         {settings["Smtp:Host"] ?? "MISSING"}");
Console.WriteLine($"Smtp:Port         {settings["Smtp:Port"] ?? "MISSING"}");
Console.WriteLine($"Smtp:Security     {settings["Smtp:Security"] ?? "MISSING"}");
Console.WriteLine($"Smtp:Username     {Found("Smtp:Username")}");
Console.WriteLine($"Smtp:Password     {Found("Smtp:Password")}");
Console.WriteLine($"Smtp:SenderEmail  {settings["Smtp:SenderEmail"] ?? "MISSING"}");
Console.WriteLine($"Smtp:SenderName   {settings["Smtp:SenderName"] ?? "MISSING"}");
Console.WriteLine($"Smtp:PublicOrigin {settings["Smtp:PublicOrigin"] ?? "MISSING"}");
Console.WriteLine($"Sender configured {email.IsConfigured}");
if (!email.IsConfigured) return 2;

if (command == "tls")
{
    using var client = new SmtpClient { Timeout = 15000 };
    await client.ConnectAsync(settings["Smtp:Host"]!, int.Parse(settings["Smtp:Port"]!), SecureSocketOptions.StartTls);
    Console.WriteLine($"STARTTLS secure   {client.IsSecure} ({client.SslProtocol}, certificate validated by the OS trust store)");
    Console.WriteLine($"Server supports AUTH {client.AuthenticationMechanisms.Count > 0}");
    await client.DisconnectAsync(true);
    return client.IsSecure ? 0 : 1;
}

if (command == "diagnose")
{
    // Shows which SMTP step fails. MailKit messages contain server replies, not the configured password.
    var serverLog = new MemoryStream();
    using var client = new SmtpClient(new MailKit.ProtocolLogger(serverLog, leaveOpen: true)) { Timeout = 15000 };
    client.ServerCertificateValidationCallback = (_, certificate, _, errors) =>
    {
        Console.WriteLine($"Certificate issuer: {certificate?.Issuer}; validation errors: {errors}");
        return errors == System.Net.Security.SslPolicyErrors.None;
    };
    var step = "connect";
    try
    {
        await ConnectAndAuthenticate();
    }
    catch (Exception ex)
    {
        Console.WriteLine($"{step} failed: {ex.GetType().Name}: {ex.Message}");
        if (ex is SmtpCommandException reply) Console.WriteLine($"SMTP status {(int)reply.StatusCode} {reply.ErrorCode}");
        // Only server replies (S:) are printed. Client lines can contain encoded credentials.
        foreach (var line in System.Text.Encoding.UTF8.GetString(serverLog.ToArray()).Split('\n').Where(line => line.StartsWith("S:")))
            Console.WriteLine(line.TrimEnd());
        return 1;
    }
    return 0;

    async Task ConnectAndAuthenticate()
    {
        await client.ConnectAsync(settings["Smtp:Host"]!, int.Parse(settings["Smtp:Port"]!), SecureSocketOptions.StartTls);
        step = "authenticate";
        Console.WriteLine($"Username is a valid address: {MimeKit.MailboxAddress.TryParse(settings["Smtp:Username"], out _)}; " +
            $"password length {settings["Smtp:Password"]!.Length}, contains whitespace {settings["Smtp:Password"]!.Any(char.IsWhiteSpace)}");
        await client.AuthenticateAsync(settings["Smtp:Username"]!, settings["Smtp:Password"]!);
        Console.WriteLine("Authentication PASS");
        await client.DisconnectAsync(true);
    }
}

if (command is "send" or "bad-password")
{
    if (string.IsNullOrWhiteSpace(recipient)) { Console.WriteLine("Pass an owner-controlled recipient address."); return 2; }
    var accepted = await email.SendAsync(recipient, "DeepSprout SMTP Verification",
        "This is a test email confirming that DeepSprout can send mail through its configured SMTP provider.", CancellationToken.None);
    Console.WriteLine(accepted ? "SMTP server ACCEPTED the message" : "SMTP server REFUSED or could not be reached");
    return command == "send" == accepted ? 0 : 1;
}
return 0;
