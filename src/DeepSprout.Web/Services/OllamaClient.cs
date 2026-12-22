using System.Diagnostics;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace DeepSprout.Web.Services;

// One message in an Ollama chat. Role is "system", "user", "assistant" or "tool".
public sealed record OllamaMessage(
    [property: JsonPropertyName("role")] string Role,
    [property: JsonPropertyName("content")] string Content,
    [property: JsonPropertyName("tool_calls"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] OllamaToolCall[]? ToolCalls = null,
    [property: JsonPropertyName("tool_name"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ToolName = null);

public sealed record OllamaToolCall([property: JsonPropertyName("function")] OllamaFunctionCall Function);

public sealed record OllamaFunctionCall(
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("arguments")] JsonElement Arguments);

public sealed record OllamaReply(OllamaMessage Message, int PromptTokens, int OutputTokens, double Seconds, double LoadSeconds);

public sealed record OllamaHealth(bool Running, bool ChatModelInstalled, bool EmbeddingModelInstalled, string[] LoadedModels, string? Error);

// Talks to the local Ollama server (http://127.0.0.1:11434). It is the only class that knows about Ollama,
// so another local model server can replace it without changing any controller.
public sealed class OllamaClient(HttpClient http, AzmSettings settings, ILogger<OllamaClient> logger)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public string ChatModel => settings.ChatModel;

    // Returns null when Ollama is unavailable, times out or answers with something unreadable.
    public async Task<OllamaReply?> Chat(IEnumerable<OllamaMessage> messages, object[]? tools, object? format,
        CancellationToken ct, string? model = null, double temperature = 0.2)
    {
        var body = new Dictionary<string, object?>
        {
            ["model"] = model ?? settings.ChatModel,
            ["messages"] = messages,
            ["stream"] = false,
            // Thinking mode is slower and Azm's answers are short, so it stays off.
            ["think"] = false,
            ["keep_alive"] = "15m",
            ["options"] = new { temperature, num_ctx = settings.ContextTokens }
        };
        if (tools is { Length: > 0 }) body["tools"] = tools;
        if (format is not null) body["format"] = format;

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(settings.ChatTimeoutSeconds));
        var watch = Stopwatch.StartNew();
        try
        {
            using var response = await http.PostAsJsonAsync($"{settings.OllamaUrl}/api/chat", body, Json, timeout.Token);
            if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning("Ollama chat returned HTTP {Status}", (int)response.StatusCode);
                return null;
            }
            using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(timeout.Token));
            var root = document.RootElement;
            var message = root.GetProperty("message").Deserialize<OllamaMessage>(Json);
            if (message is null) return null;
            return new OllamaReply(message,
                root.TryGetProperty("prompt_eval_count", out var prompt) ? prompt.GetInt32() : 0,
                root.TryGetProperty("eval_count", out var output) ? output.GetInt32() : 0,
                watch.Elapsed.TotalSeconds,
                root.TryGetProperty("load_duration", out var load) ? load.GetInt64() / 1e9 : 0);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            logger.LogWarning("Ollama chat timed out after {Seconds}s", settings.ChatTimeoutSeconds);
            return null;
        }
        catch (Exception error) when (error is HttpRequestException or JsonException or KeyNotFoundException or InvalidOperationException)
        {
            logger.LogWarning("Ollama chat failed: {Error}", error.GetType().Name);
            return null;
        }
    }

    // Embeddings for semantic search. Returns null when the embedding model is unavailable.
    public async Task<float[][]?> Embed(string[] texts, CancellationToken ct)
    {
        if (texts.Length == 0) return [];
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(20));
        try
        {
            using var response = await http.PostAsJsonAsync($"{settings.OllamaUrl}/api/embed",
                new { model = settings.EmbeddingModel, input = texts, keep_alive = "15m" }, Json, timeout.Token);
            if (!response.IsSuccessStatusCode) return null;
            var result = await response.Content.ReadFromJsonAsync<EmbedResult>(Json, timeout.Token);
            return result?.Embeddings is { } rows && rows.Length == texts.Length ? rows : null;
        }
        catch (Exception error) when (error is HttpRequestException or JsonException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            logger.LogWarning("Ollama embedding failed: {Error}", error.GetType().Name);
            return null;
        }
    }

    public async Task<OllamaHealth> Health(CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(3));
        try
        {
            var tags = await http.GetFromJsonAsync<ModelList>($"{settings.OllamaUrl}/api/tags", Json, timeout.Token);
            var running = await http.GetFromJsonAsync<ModelList>($"{settings.OllamaUrl}/api/ps", Json, timeout.Token);
            var installed = tags?.Models?.Select(item => item.Name).ToHashSet() ?? [];
            return new OllamaHealth(true, installed.Contains(settings.ChatModel), installed.Contains(settings.EmbeddingModel),
                running?.Models?.Select(item => item.Name).ToArray() ?? [], null);
        }
        catch (Exception error) when (error is HttpRequestException or JsonException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            return new OllamaHealth(false, false, false, [], "The local AI service is not running.");
        }
    }

    public static double Similarity(float[] a, float[] b)
    {
        double dot = 0, lengthA = 0, lengthB = 0;
        for (var i = 0; i < Math.Min(a.Length, b.Length); i++)
        {
            dot += a[i] * b[i];
            lengthA += a[i] * a[i];
            lengthB += b[i] * b[i];
        }
        return lengthA == 0 || lengthB == 0 ? 0 : dot / Math.Sqrt(lengthA * lengthB);
    }

    private sealed record EmbedResult(float[][]? Embeddings);
    private sealed record ModelList(ModelItem[]? Models);
    private sealed record ModelItem(string Name);
}
