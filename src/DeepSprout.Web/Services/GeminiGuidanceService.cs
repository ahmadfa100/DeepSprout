using System.Net.Http.Json;
using System.Text.Json;
using DeepSprout.Web.Models;
using Microsoft.Extensions.Caching.Memory;

namespace DeepSprout.Web.Services;

public sealed class GeminiGuidanceService(HttpClient client, IConfiguration configuration,
    IWebHostEnvironment environment, IMemoryCache cache, TimeProvider clock)
{
    private const string Endpoint = "https://generativelanguage.googleapis.com/v1beta/interactions";
    private const int DailyLimit = 3;
    private static readonly object QuotaLock = new();
    private static readonly Dictionary<GuidanceReason, string[]> Phrases = new()
    {
        [GuidanceReason.SetupIncomplete] = ["Your setup answers help shape your first plan.", "Quick Setup helps prepare your first plan."],
        [GuidanceReason.StoryPending] = ["The short story is ready whenever you are.", "You can watch or skip the short introduction."],
        [GuidanceReason.FirstPlanNotActive] = ["You can look over your proposed plan before deciding to start.", "Your plan starts only when you choose to activate it."],
        [GuidanceReason.ContinuationPreview] = ["Take a look at the saved preview before deciding whether to start.", "You can review the next cycle at your own pace."],
        [GuidanceReason.ReviewOpen] = ["Your review window is open, so you can look back on your week.", "You can look through your saved records during your weekly review."],
        [GuidanceReason.PracticeDue] = ["Your plan has a practice ready for today.", "Today's scheduled practice is available when you're ready."],
        [GuidanceReason.SavedPracticeDraft] = ["Your unfinished practice is saved for you.", "You can pick up your scheduled practice where you left off."],
        [GuidanceReason.RoutineAvailable] = ["Your offline routine is available to check in on.", "You can record how your offline routine went."],
        [GuidanceReason.NextDifficultyEligible] = ["Your saved practice meets the requirements for the next level.", "You can review the next difficulty and decide if it suits you."],
        [GuidanceReason.CycleEnded] = ["The dates for your cycle have ended, and its records are ready to review.", "You can look back on the records from your finished cycle window."],
        [GuidanceReason.CycleReviewed] = ["Your final review is saved, and your options are on the Roadmap.", "The Roadmap shows your saved review and the available next choices."],
        [GuidanceReason.PlanPaused] = ["The Roadmap shows the current status of your paused plan.", "Your plan is paused, and you can see its status on the Roadmap."],
        [GuidanceReason.ProgressRecorded] = ["You have saved records to look back on in Insights.", "Insights lets you revisit the progress you've recorded."]
    };
    // A fixed phrasebook keeps the model from adding claims even when its response is otherwise valid.
    private static readonly string Instruction = """
        Help explain a recommendation already chosen by DeepSprout. Use the reason category to choose the friendlier of its two approved sentences. Copy that sentence exactly as plain text. Keep the action unchanged. Add no facts, numbers, dates, URLs, claims or extra actions.
        """ + "\n" + JsonSerializer.Serialize(Phrases);

    internal bool TryGetDemoSubject(out Guid subject) =>
        Guid.TryParse(configuration["Gemini:DemoSubject"], out subject) && subject != Guid.Empty &&
        environment.IsDevelopment() && configuration.GetValue<bool>("Guidance:ExternalWordingEnabled") && HasKey;

    internal bool HasKey => !string.IsNullOrWhiteSpace(configuration["Gemini:ApiKey"]);
    internal string Model => configuration["Gemini:Model"] ?? "gemini-3.8-flash";

    internal bool TryTakeRequest(long personId)
    {
        var date = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);
        var key = (typeof(GeminiGuidanceService), personId, date);
        lock (QuotaLock)
        {
            var used = cache.Get<int>(key);
            if (used >= DailyLimit) return false;
            cache.Set(key, used + 1, new DateTimeOffset(date.AddDays(1).ToDateTime(TimeOnly.MinValue), TimeSpan.Zero));
            return true;
        }
    }

    internal async Task<(GuidanceExplanationResponse? Explanation, string Status)> Explain(
        GuidanceExplanationRequest facts, CancellationToken ct)
    {
        var apiKey = configuration["Gemini:ApiKey"]?.Trim();
        if (!environment.IsDevelopment() || apiKey is not { Length: > 0 and <= 4096 } ||
            apiKey.Any(character => character < ' ' || character > '~') ||
            facts.Language != "en" || !Enum.IsDefined(facts.ActionType) || !Enum.IsDefined(facts.Source) ||
            !Phrases.TryGetValue(facts.Reason, out var allowed))
            return (null, "Unavailable");
        using var request = new HttpRequestMessage(HttpMethod.Post, Endpoint);
        if (!request.Headers.TryAddWithoutValidation("x-goog-api-key", apiKey))
            return (null, "Unavailable");
        request.Headers.Add("Api-Revision", "2026-05-20");
        request.Content = JsonContent.Create(new
        {
            model = Model,
            input = JsonSerializer.Serialize(new
            {
                actionType = facts.ActionType.ToString(), reason = facts.Reason.ToString(),
                source = facts.Source.ToString(), language = facts.Language
            }),
            system_instruction = Instruction,
            store = false,
            generation_config = new { max_output_tokens = 128, thinking_level = "low" }
        });

        try
        {
            using var response = await client.SendAsync(request, ct);
            if (!response.IsSuccessStatusCode) return (null, $"HTTP {(int)response.StatusCode}");
            using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
            var text = ReadOutput(document.RootElement);
            if (text is null || text.Length > 180 || !allowed.Contains(text, StringComparer.Ordinal))
                return (null, "Response rejected");
            return (new GuidanceExplanationResponse(text), "Accepted");
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return (null, "Timeout"); }
        catch (HttpRequestException) { return (null, "Network failure"); }
        catch (JsonException) { return (null, "Invalid JSON"); }
        catch (KeyNotFoundException) { return (null, "Response rejected"); }
        catch (InvalidOperationException) { return (null, "Response rejected"); }
    }

    private static string? ReadOutput(JsonElement root)
    {
        if (root.GetProperty("status").GetString() != "completed") return null;
        string? text = null;
        foreach (var step in root.GetProperty("steps").EnumerateArray())
        {
            var type = step.GetProperty("type").GetString();
            if (type == "thought") continue;
            if (type != "model_output" || text is not null) return null;
            var content = step.GetProperty("content");
            if (content.GetArrayLength() != 1 || content[0].GetProperty("type").GetString() != "text") return null;
            text = content[0].GetProperty("text").GetString()?.Trim();
        }
        return text;
    }
}
