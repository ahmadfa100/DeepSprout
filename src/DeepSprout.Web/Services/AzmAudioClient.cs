using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace DeepSprout.Web.Services;

public sealed record AzmTranscript(string Text, double AudioSeconds, double ProcessingSeconds);
// Problem: why voice is off, in words the person can act on (null when ready).
public sealed record AzmAudioHealth(bool Ready, string? Whisper, string? Voice, string[]? Voices = null, string? Problem = null);

// Talks to the small local Python audio service (tools/azm-audio/azm_audio.py): Faster Whisper for
// speech-to-text and Piper for text-to-speech. Audio is passed through in memory and never saved.
public sealed class AzmAudioClient(HttpClient http, AzmSettings settings, ILogger<AzmAudioClient> logger)
{
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    public async Task<AzmAudioHealth> Health(CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(2));
        try
        {
            using var request = Request(HttpMethod.Get, "/health");
            using var response = await http.SendAsync(request, timeout.Token);
            // 403 = an Azm audio service with another key; any other answer = a different program holds the port.
            if (response.StatusCode == System.Net.HttpStatusCode.Forbidden)
                return new AzmAudioHealth(false, null, null, Problem: "The voice service is running with a different key. Restart it with scripts\\start-deepsprout.ps1.");
            if (!response.IsSuccessStatusCode)
                return new AzmAudioHealth(false, null, null, Problem: $"Another program is using the voice port ({Port}), so the voice service cannot start. Close that program, then run scripts\\start-deepsprout.ps1.");
            var health = await response.Content.ReadFromJsonAsync<AzmAudioHealth>(Web, timeout.Token);
            return health ?? new AzmAudioHealth(false, null, null, Problem: "The voice service gave an answer Azm could not read.");
        }
        catch (JsonException)
        {
            return new AzmAudioHealth(false, null, null, Problem: $"Another program is using the voice port ({Port}), so the voice service cannot start. Close that program, then run scripts\\start-deepsprout.ps1.");
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            return new AzmAudioHealth(false, null, null, Problem: "The voice service is not running on this computer. Start it with scripts\\start-deepsprout.ps1.");
        }
    }

    public async Task<AzmTranscript?> Transcribe(Stream audio, string contentType, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(40));
        try
        {
            // The recording is at most 3 MB; buffering it gives the local service an exact Content-Length.
            using var buffer = new MemoryStream();
            await audio.CopyToAsync(buffer, timeout.Token);
            using var request = Request(HttpMethod.Post, "/transcribe");
            request.Content = new ByteArrayContent(buffer.ToArray());
            request.Content.Headers.ContentType = MediaTypeHeaderValue.Parse(contentType);
            using var response = await http.SendAsync(request, timeout.Token);
            if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning("Audio transcription returned HTTP {Status}", (int)response.StatusCode);
                return null;
            }
            return await response.Content.ReadFromJsonAsync<AzmTranscript>(Web, timeout.Token);
        }
        catch (Exception error) when (error is HttpRequestException or JsonException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            logger.LogWarning("Audio transcription failed: {Error}", error.GetType().Name);
            return null;
        }
    }

    // Returns WAV bytes, or null when the audio service is unavailable.
    // voice: an installed Piper voice name; the service ignores any other value and uses its default.
    public async Task<byte[]?> Speak(string text, CancellationToken ct, string? voice = null)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        try
        {
            using var request = Request(HttpMethod.Post, "/speak");
            request.Content = new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(new { text, voice }, Web));
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            using var response = await http.SendAsync(request, timeout.Token);
            if (!response.IsSuccessStatusCode) return null;
            return await response.Content.ReadAsByteArrayAsync(timeout.Token);
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException && !ct.IsCancellationRequested)
        {
            logger.LogWarning("Speech synthesis failed: {Error}", error.GetType().Name);
            return null;
        }
    }

    private int Port => Uri.TryCreate(settings.AudioUrl, UriKind.Absolute, out var uri) ? uri.Port : 8765;

    private HttpRequestMessage Request(HttpMethod method, string path)
    {
        var request = new HttpRequestMessage(method, settings.AudioUrl.TrimEnd('/') + path);
        if (!string.IsNullOrEmpty(settings.AudioKey)) request.Headers.Add("X-Azm-Audio-Key", settings.AudioKey);
        return request;
    }
}
