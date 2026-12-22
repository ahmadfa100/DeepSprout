namespace DeepSprout.Web.Services;

// Settings for Azm, read from the "Azm" section of appsettings.json.
// Every service runs on this computer: Ollama and the audio service listen on 127.0.0.1 only.
public sealed class AzmSettings
{
    public bool Enabled { get; set; } = true;
    public string OllamaUrl { get; set; } = "http://127.0.0.1:11434";
    // Chosen after the local benchmark in docs/implementation/azm-ai-integration.md.
    public string ChatModel { get; set; } = "qwen3.5:4b";
    public string EmbeddingModel { get; set; } = "qwen3-embedding:0.6b";
    public int ChatTimeoutSeconds { get; set; } = 60;
    public int ContextTokens { get; set; } = 8192;
    public string AudioUrl { get; set; } = "http://127.0.0.1:8765";
    // Shared secret for the local audio service. Set it in User Secrets or the AZM_AUDIO_KEY environment variable.
    public string? AudioKey { get; set; }
    public bool RemindersEnabled { get; set; } = true;
    public int ReminderIntervalSeconds { get; set; } = 30;
    // Web Push (VAPID). Keep both keys in User Secrets or environment variables, never in appsettings.json.
    // scripts/start-deepsprout.ps1 creates a key pair once if none exists.
    public string? PushPublicKey { get; set; }
    public string? PushPrivateKey { get; set; }
    public string PushSubject { get; set; } = "mailto:owner@localhost";
    public int PushIntervalSeconds { get; set; } = 10;

    public bool PushConfigured => !string.IsNullOrWhiteSpace(PushPublicKey) && !string.IsNullOrWhiteSpace(PushPrivateKey);

    public static AzmSettings Read(IConfiguration configuration)
    {
        var settings = configuration.GetSection("Azm").Get<AzmSettings>() ?? new AzmSettings();
        settings.AudioKey ??= Environment.GetEnvironmentVariable("AZM_AUDIO_KEY");
        if (!IsLoopback(settings.OllamaUrl) || !IsLoopback(settings.AudioUrl))
            throw new InvalidOperationException("Azm only talks to local services on 127.0.0.1 or localhost.");
        return settings;
    }

    private static bool IsLoopback(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == "http" &&
        uri.Host is "127.0.0.1" or "localhost" or "[::1]";
}
