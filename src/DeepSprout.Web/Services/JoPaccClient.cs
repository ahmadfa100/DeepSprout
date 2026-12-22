using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;

namespace DeepSprout.Web.Services;

/// <summary>
/// JoPACC Payment Initiation Services (PIS v0.4.3) in the Sandbox, adapted from the reference project
/// (Jopacc/WebApplication1/Services/JoPaccPaymentService.cs): the same paths, headers and payload shapes.
///
/// Verified behaviour of this Sandbox (22 December 2026): initiation, confirmation and status always answer
/// "Accepted"; it never reports a settled or rejected state, accepts a confirmation for an unknown instruction,
/// and ignores x-idempotency-key. So "Accepted" is never treated as payment, and DeepSprout keeps its own
/// idempotency (one stored attempt per key). Only JoPacc:SettledResults (empty by default) can mark a payment paid.
///
/// Real payment processing is impossible by design: only the Sandbox host is allowed (plus a loopback stub
/// for automated tests in Development). There is no setting that enables production.
/// </summary>
public sealed class JoPaccClient
{
    private static readonly string[] SandboxHosts = ["jpcjofsdev.apigw-az-eu.webmethods.io"];
    private readonly HttpClient http;
    private readonly string? initiationPath;
    private readonly string? confirmationPath;

    public JoPaccClient(HttpClient http, IConfiguration configuration, IWebHostEnvironment environment, ILogger<JoPaccClient> logger)
    {
        this.http = http;
        var baseUrl = configuration["JoPacc:BaseUrl"]?.Trim();
        initiationPath = configuration["JoPacc:InitiationPath"]?.Trim();
        confirmationPath = configuration["JoPacc:ConfirmationPath"]?.Trim();
        SettledResults = configuration.GetSection("JoPacc:SettledResults").Get<string[]>() ?? [];
        FailedResults = configuration.GetSection("JoPacc:FailedResults").Get<string[]>() ?? ["Rejected"];
        PendingMinutes = Math.Clamp(configuration.GetValue("JoPacc:PendingMinutes", 30), 5, 24 * 60);
        Prices = new Dictionary<string, int>
        {
            [Key(SubscriptionPlans.PersonalPlus, SubscriptionPlans.Monthly)] = configuration.GetValue("JoPacc:PricesFils:PersonalPlus:Monthly", 0),
            [Key(SubscriptionPlans.PersonalPlus, SubscriptionPlans.Annual)] = configuration.GetValue("JoPacc:PricesFils:PersonalPlus:Annual", 0),
            [Key(SubscriptionPlans.OrganizationGrowth, SubscriptionPlans.Monthly)] = configuration.GetValue("JoPacc:PricesFils:OrganizationGrowth:Monthly", 0),
            [Key(SubscriptionPlans.OrganizationGrowth, SubscriptionPlans.Annual)] = configuration.GetValue("JoPacc:PricesFils:OrganizationGrowth:Annual", 0)
        };

        if (!configuration.GetValue("JoPacc:Enabled", false)) UnavailableReason = "JoPACC Sandbox is turned off on this server.";
        else if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri)) UnavailableReason = "JoPacc:BaseUrl is missing.";
        else if (!(uri.Scheme == Uri.UriSchemeHttps && SandboxHosts.Contains(uri.Host)) &&
                 !(environment.IsDevelopment() && uri.IsLoopback))
            UnavailableReason = "Only the JoPACC Sandbox host is allowed.";
        else if (string.IsNullOrEmpty(initiationPath) || string.IsNullOrEmpty(confirmationPath))
            UnavailableReason = "JoPACC paths are missing.";
        else if (Prices.Values.Any(value => value <= 0)) UnavailableReason = "JOD prices are not configured.";
        else
        {
            http.BaseAddress = uri;
            http.Timeout = TimeSpan.FromSeconds(30);
        }
        if (UnavailableReason is not null) logger.LogInformation("JoPACC Sandbox unavailable: {Reason}", UnavailableReason);
    }

    public string? UnavailableReason { get; }
    public bool IsConfigured => UnavailableReason is null;
    public string[] SettledResults { get; }
    public string[] FailedResults { get; }
    public int PendingMinutes { get; }
    private Dictionary<string, int> Prices { get; }

    private static string Key(string plan, string interval) => plan + ":" + interval;

    /// <summary>The configured JOD price in fils (2829 = 2.829 JOD). Server-side only; the browser never sends prices.</summary>
    public int PriceFils(string planCode, string interval) => Prices[Key(planCode, interval)];

    public sealed record Initiation(string MessageId, string? InstructionId, string Result);
    public sealed record Confirmation(string ConfirmationId, string Result);
    public sealed record Status(string Result, string? InstructionResult, string? InstructionId, decimal? Amount, string? Currency);

    /// <summary>POST /PIS/initiation for one CliQ instruction. The idempotency key is DeepSprout's stored key for this attempt.</summary>
    public async Task<Initiation> Initiate(Guid idempotencyKey, int amountFils, string endToEnd, string description, CancellationToken ct)
    {
        var amount = Jod(amountFils);
        var body = new
        {
            groupHeader = new
            {
                batchBooking = "true", numberOfTrx = "1", paymentMethod = "DOMESTIC.CLIQ",
                totalTrxAmount = new { amount, currency = "JOD" }, batchPurpose = "PIS.IPS.Initiation.ecom"
            },
            instructionsInfo = new[]
            {
                new
                {
                    trxAmount = new { amount, currency = "JOD" },
                    identifications = new { endToEnd },
                    remittanceInformation = new { unstructured = new[] { description } }
                }
            }
        };
        using var json = await Send(HttpMethod.Post, initiationPath!, body, idempotencyKey, ct);
        var root = json.RootElement;
        var messageId = root.GetProperty("messageId").GetString();
        if (string.IsNullOrEmpty(messageId) || messageId.Length > 64) throw new JoPaccException("JoPACC returned no usable messageId.");
        string? instructionId = null;
        if (root.TryGetProperty("instructionsInfo", out var list) && list.ValueKind == JsonValueKind.Array && list.GetArrayLength() > 0 &&
            list[0].TryGetProperty("instructionId", out var id))
            instructionId = id.GetString();
        return new Initiation(messageId, instructionId?.Length <= 64 ? instructionId : null, Text(root, "totalResult") ?? "Unknown");
    }

    /// <summary>POST /PIS/instruction/confirmation, the step the API requires after initiation.</summary>
    public async Task<Confirmation> Confirm(Guid idempotencyKey, string instructionId, int amountFils, CancellationToken ct)
    {
        var amount = Jod(amountFils);
        var body = new
        {
            groupHeader = new
            {
                numberOfTrx = "1", paymentMethod = "DOMESTIC.CLIQ", batchBooking = "true",
                totalTrxAmount = new { amount, currency = "JOD" }, batchPurpose = "PIS.IPS.Initiation.ecom"
            },
            confirmationInfo = new[] { new { instructionId, trxAmount = new { amount, currency = "JOD" } } }
        };
        using var json = await Send(HttpMethod.Post, confirmationPath!, body, idempotencyKey, ct);
        var id = Text(json.RootElement, "confirmationId");
        if (string.IsNullOrEmpty(id) || id.Length > 64) throw new JoPaccException("JoPACC returned no usable confirmationId.");
        return new Confirmation(id, Text(json.RootElement, "totalResult") ?? "Unknown");
    }

    /// <summary>GET /PIS/initiation/{messageId}: the server-side status check. Null when JoPACC does not know the payment.</summary>
    public async Task<Status?> GetStatus(string messageId, CancellationToken ct)
    {
        try
        {
            using var json = await Send(HttpMethod.Get, initiationPath!.TrimEnd('/') + "/" + Uri.EscapeDataString(messageId), null, null, ct);
            var root = json.RootElement;
            string? instructionResult = null, instructionId = null, currency = null;
            decimal? amount = null;
            if (root.TryGetProperty("instructionsInfo", out var list) && list.ValueKind == JsonValueKind.Array && list.GetArrayLength() > 0)
            {
                var first = list[0];
                instructionResult = Text(first, "result");
                instructionId = Text(first, "instructionId");
                if (first.TryGetProperty("trxAmount", out var trx))
                {
                    currency = Text(trx, "currency");
                    if (trx.TryGetProperty("amount", out var value))
                        amount = value.ValueKind == JsonValueKind.Number ? value.GetDecimal()
                            : decimal.TryParse(value.GetString(), NumberStyles.Number, CultureInfo.InvariantCulture, out var parsed) ? parsed : null;
                }
            }
            return new Status(Text(root, "totalResult") ?? "Unknown", instructionResult, instructionId, amount, currency);
        }
        catch (JoPaccException error) when (error.StatusCode == 404)
        {
            return null;
        }
    }

    private async Task<JsonDocument> Send(HttpMethod method, string path, object? body, Guid? idempotencyKey, CancellationToken ct)
    {
        if (!IsConfigured) throw new InvalidOperationException(UnavailableReason);
        using var request = new HttpRequestMessage(method, path);
        request.Headers.Add("x-interactions-id", Guid.NewGuid().ToString());
        if (idempotencyKey is { } key) request.Headers.Add("x-idempotency-key", key.ToString());
        if (body is not null) request.Content = JsonContent.Create(body);
        using var response = await http.SendAsync(request, ct);
        var text = await response.Content.ReadAsStringAsync(ct);
        // The body of an error is never logged or shown: it can echo request details.
        if (!response.IsSuccessStatusCode) throw new JoPaccException($"JoPACC answered HTTP {(int)response.StatusCode}.", (int)response.StatusCode);
        try
        {
            return JsonDocument.Parse(text);
        }
        catch (JsonException)
        {
            throw new JoPaccException("JoPACC returned an unreadable response.");
        }
    }

    /// <summary>Fils → JOD with exactly three decimals, as a number in the JSON body.</summary>
    private static decimal Jod(int fils) => decimal.Round(fils / 1000m, 3);

    private static string? Text(JsonElement element, string name) =>
        element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()?.Trim() : null;

    public static string Short(string? value, int length) => value is null ? "" : value.Length <= length ? value : value[..length];
}

public sealed class JoPaccException(string message, int? statusCode = null) : Exception(message)
{
    public int? StatusCode { get; } = statusCode;
}
