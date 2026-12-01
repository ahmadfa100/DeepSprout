using System.Net;
using System.Text.Json;
using DeepSprout.Web.Controllers;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Http;

[assembly: HostingStartup(typeof(GeminiFixtureStartup))]

if (args.FirstOrDefault() == "serve")
{
    typeof(RecoveryPlanController).Assembly.EntryPoint!.Invoke(null, [args.Skip(1).ToArray()]);
    return 0;
}

var facts = new GuidanceExplanationRequest(GuidanceActionType.ScheduledPractice, GuidanceReason.PracticeDue,
    GuidanceSource.RecoveryPlan, "en");
if (args.FirstOrDefault() == "smoke")
{
    var configuration = new ConfigurationBuilder().AddUserSecrets(typeof(RecoveryPlanController).Assembly, optional: true).Build();
    using var cache = new MemoryCache(new MemoryCacheOptions());
    using var client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
        { Timeout = TimeSpan.FromSeconds(8), MaxResponseContentBufferSize = 32768 };
    var service = new GeminiGuidanceService(client, configuration, new FixtureEnvironment(), cache, TimeProvider.System);
    Console.WriteLine($"User Secrets key available: {service.HasKey}");
    if (!service.HasKey) return 2;
    Console.WriteLine($"Model: {service.Model}");
    var (explanation, status) = await service.Explain(facts, CancellationToken.None);
    Console.WriteLine($"Provider check: {status}");
    Console.WriteLine($"Response validation: {(explanation is null ? "Not accepted" : "Accepted")}");
    return explanation is null ? 1 : 0;
}

var checks = new (string Name, Func<Task> Run)[]
{
    ("Accepts documented REST text and sends only four categories", async () =>
        await Expect(GeminiFixtureHandler.AcceptedText(), HttpStatusCode.OK, "Accepted", accepted: true)),
    ("Rejects markup, URLs, clinical claims, scores and wrong action wording", async () =>
    {
        foreach (var text in new[] { "<b>hello</b>", "Read https://example.com", "You are cured.",
            "You scored 100 percent.", "You can record how your offline routine went." })
            await Expect(GeminiFixtureHandler.Output(text), HttpStatusCode.OK, "Response rejected");
    }),
    ("Rejects malformed, incomplete, missing and empty replies", async () =>
    {
        await Expect("{", HttpStatusCode.OK, "Invalid JSON");
        await Expect("""{"status":"completed"}""", HttpStatusCode.OK, "Response rejected");
        await Expect("""{"status":"in_progress","steps":[]}""", HttpStatusCode.OK, "Response rejected");
        await Expect(GeminiFixtureHandler.Output(""), HttpStatusCode.OK, "Response rejected");
        await Expect("""{"status":"completed","steps":[{"type":"function_call"}]}""", HttpStatusCode.OK, "Response rejected");
    }),
    ("Falls back on provider errors without retry", async () =>
    {
        foreach (var status in new[] { 400, 401, 403, 404, 429, 500 })
            await Expect("opaque error", (HttpStatusCode)status, $"HTTP {status}");
    }),
    ("Falls back on timeout", async () =>
    {
        using var client = new HttpClient(new GeminiFixtureHandler(async (_, ct) =>
        {
            await Task.Delay(TimeSpan.FromSeconds(2), ct);
            return new HttpResponseMessage(HttpStatusCode.OK);
        })) { Timeout = TimeSpan.FromMilliseconds(100) };
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var service = MakeService(client, cache);
        Check((await service.Explain(facts, CancellationToken.None)).Status == "Timeout");
    }),
    ("Does not send without a key or in Production", async () =>
    {
        using var client = new HttpClient(new GeminiFixtureHandler((_, _) => throw new Exception("Unexpected provider call")));
        using var cache = new MemoryCache(new MemoryCacheOptions());
        Check((await MakeService(client, cache, key: null).Explain(facts, CancellationToken.None)).Status == "Unavailable");
        Check((await MakeService(client, cache, environment: "Production").Explain(facts, CancellationToken.None)).Status == "Unavailable");
    }),
    ("Enforces the local daily limit per person", () =>
    {
        using var client = new HttpClient();
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var service = MakeService(client, cache);
        Check(service.TryTakeRequest(1) && service.TryTakeRequest(1) && service.TryTakeRequest(1));
        Check(!service.TryTakeRequest(1) && service.TryTakeRequest(2));
        return Task.CompletedTask;
    })
};

var failures = 0;
foreach (var check in checks)
{
    try { await check.Run(); Console.WriteLine($"PASS {check.Name}"); }
    catch (Exception) { failures++; Console.WriteLine($"FAIL {check.Name}"); }
}
Console.WriteLine($"Tests: {checks.Length - failures} passed, {failures} failed");
return failures == 0 ? 0 : 1;

async Task Expect(string body, HttpStatusCode status, string expected, bool accepted = false)
{
    var calls = 0;
    using var client = new HttpClient(new GeminiFixtureHandler(async (request, ct) =>
    {
        calls++;
        await GeminiFixtureHandler.CheckRequest(request, ct);
        return new HttpResponseMessage(status) { Content = new StringContent(body) };
    }));
    using var cache = new MemoryCache(new MemoryCacheOptions());
    var result = await MakeService(client, cache).Explain(facts, CancellationToken.None);
    Check(result.Status == expected && (result.Explanation is not null) == accepted && calls == 1);
}

static GeminiGuidanceService MakeService(HttpClient client, IMemoryCache cache, string? key = "fixture-key",
    string environment = "Development") =>
    new(client, new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Gemini:ApiKey"] = key }).Build(),
        new FixtureEnvironment { EnvironmentName = environment }, cache, TimeProvider.System);

static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Verification failed.");
}

sealed class FixtureEnvironment : IWebHostEnvironment
{
    public string EnvironmentName { get; set; } = "Development";
    public string ApplicationName { get; set; } = "DeepSprout.Web";
    public string ContentRootPath { get; set; } = "";
    public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    public string WebRootPath { get; set; } = "";
    public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
}

public sealed class GeminiFixtureStartup : IHostingStartup
{
    public void Configure(IWebHostBuilder builder) => builder.ConfigureServices(services =>
        services.AddSingleton<IHttpMessageHandlerBuilderFilter, GeminiFixtureFilter>());
}

sealed class GeminiFixtureFilter : IHttpMessageHandlerBuilderFilter
{
    private int calls;

    public Action<HttpMessageHandlerBuilder> Configure(Action<HttpMessageHandlerBuilder> next) => builder =>
    {
        next(builder);
        if (builder.Name != nameof(GeminiGuidanceService)) return;
        builder.PrimaryHandler = new GeminiFixtureHandler(async (request, ct) =>
        {
            await GeminiFixtureHandler.CheckRequest(request, ct);
            var call = Interlocked.Increment(ref calls);
            Console.WriteLine($"Gemini fixture call {call}");
            var status = call == 3 ? HttpStatusCode.TooManyRequests : HttpStatusCode.OK;
            var body = call == 1 ? GeminiFixtureHandler.AcceptedText() : GeminiFixtureHandler.Output("<em>Untrusted</em>");
            return new HttpResponseMessage(status) { Content = new StringContent(body) };
        });
    };
}

sealed class GeminiFixtureHandler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> answer) : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) => answer(request, ct);

    internal static string AcceptedText() => Output("Your plan has a practice ready for today.");

    internal static string Output(string text) => JsonSerializer.Serialize(new
    {
        status = "completed",
        steps = new object[] { new { type = "thought" }, new { type = "model_output", content = new[] { new { type = "text", text } } } }
    });

    internal static async Task CheckRequest(HttpRequestMessage request, CancellationToken ct)
    {
        using var body = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(ct));
        var wire = body.RootElement;
        using var input = JsonDocument.Parse(wire.GetProperty("input").GetString()!);
        var categories = input.RootElement;
        if (request.Method != HttpMethod.Post ||
            request.RequestUri?.AbsoluteUri != "https://generativelanguage.googleapis.com/v1beta/interactions" ||
            !request.Headers.TryGetValues("x-goog-api-key", out var key) || key.Single() != "fixture-key" ||
            !request.Headers.TryGetValues("Api-Revision", out var revision) || revision.Single() != "2026-05-20" ||
            !wire.EnumerateObject().Select(item => item.Name).Order().SequenceEqual(
                new[] { "generation_config", "input", "model", "store", "system_instruction" }) ||
            wire.GetProperty("store").GetBoolean() ||
            !categories.EnumerateObject().Select(item => item.Name).Order().SequenceEqual(
                new[] { "actionType", "language", "reason", "source" }) ||
            categories.GetProperty("actionType").GetString() != "ScheduledPractice" ||
            categories.GetProperty("reason").GetString() != "PracticeDue" ||
            categories.GetProperty("source").GetString() != "RecoveryPlan" ||
            categories.GetProperty("language").GetString() != "en")
            throw new InvalidOperationException("Unexpected Gemini request shape.");
    }
}
