using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;

namespace DeepSprout.Web.Services;

// Azm keeps its small, user-controlled records inside IndividualProfile.PreferencesJson
// ("Reminder and display preferences" in the approved data dictionary), under one "azm" key:
//   { "azm": { "automations": [...], "memory": [...], "notify": {...} } }
// No new table is needed. Other keys in PreferencesJson are left untouched.
internal static class AzmPreferences
{
    internal const int MaxAutomations = 12;
    internal const int MaxMemory = 20;
    internal static readonly string[] DayCodes = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    internal static readonly string[] Kinds = ["reminder", "weekly-summary", "new-opportunity"];
    internal static readonly AzmNotifySettings DefaultNotify = new(true, "22:00", "07:00", 6);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    internal static List<AzmAutomation> Automations(IndividualProfile profile) =>
        Section(profile)["automations"]?.Deserialize<List<AzmAutomation>>(Json) ?? [];

    internal static List<AzmMemoryItem> Memory(IndividualProfile profile) =>
        Section(profile)["memory"]?.Deserialize<List<AzmMemoryItem>>(Json) ?? [];

    internal static AzmNotifySettings Notify(IndividualProfile profile) =>
        Section(profile)["notify"]?.Deserialize<AzmNotifySettings>(Json) ?? DefaultNotify;

    // The Piper voice the person chose for Azm's spoken replies (null = the service default).
    internal static string? Voice(IndividualProfile profile) =>
        Section(profile)["voice"] is JsonValue value && value.TryGetValue<string>(out var name) ? name : null;

    internal static void SaveVoice(IndividualProfile profile, string? voice)
    {
        var root = Root(profile);
        var section = root["azm"] as JsonObject ?? new JsonObject();
        if (voice is null) section.Remove("voice"); else section["voice"] = voice;
        root["azm"] = section;
        profile.PreferencesJson = root.ToJsonString();
    }

    internal static void Save(IndividualProfile profile, List<AzmAutomation>? automations = null,
        List<AzmMemoryItem>? memory = null, AzmNotifySettings? notify = null)
    {
        var root = Root(profile);
        var section = root["azm"] as JsonObject ?? new JsonObject();
        if (automations is not null) section["automations"] = JsonSerializer.SerializeToNode(automations, Json);
        if (memory is not null) section["memory"] = JsonSerializer.SerializeToNode(memory, Json);
        if (notify is not null) section["notify"] = JsonSerializer.SerializeToNode(notify, Json);
        root["azm"] = section;
        profile.PreferencesJson = root.ToJsonString();
    }

    // Returns an error message, or null when the automation is valid.
    internal static string? Validate(string kind, string text, string[] days, string time, string? topic)
    {
        if (!Kinds.Contains(kind)) return "Choose a supported automation: reminder, weekly summary or new opportunity alert.";
        if (string.IsNullOrWhiteSpace(text) || text.Trim().Length > 140) return "Write a reminder of up to 140 characters.";
        if (days.Length is < 1 or > 7 || days.Any(day => !DayCodes.Contains(day)) || days.Distinct().Count() != days.Length)
            return "Choose one to seven different days.";
        if (!TimeOnly.TryParseExact(time, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out TimeOnly _))
            return "Choose a time such as 19:00.";
        if (kind == "new-opportunity" && (string.IsNullOrWhiteSpace(topic) || topic.Trim().Length > 60))
            return "Name the kind of opportunity to watch for, in up to 60 characters.";
        return null;
    }

    internal static string[] SortDays(IEnumerable<string> days) =>
        days.Distinct().OrderBy(day => Array.IndexOf(DayCodes, day)).ToArray();

    // The person's own time zone (IndividualProfile.PreferredTimeZone), falling back to the plan time zone.
    internal static TimeZoneInfo Zone(IndividualProfile? profile)
    {
        // "UTC" is the placeholder written when a profile is created, not a choice the person made.
        if (profile?.PreferredTimeZone is { Length: > 0 } id && id != "UTC" && TimeZoneInfo.TryFindSystemTimeZoneById(id, out var zone)) return zone;
        return TimeZoneInfo.FindSystemTimeZoneById(RecoveryPlanRules.TimeZone);
    }

    internal static TimeOnly LocalTime(IndividualProfile? profile, DateTime utcNow) =>
        TimeOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(utcNow, Zone(profile)));

    internal static bool InQuietHours(AzmNotifySettings notify, TimeOnly local)
    {
        if (!TimeOnly.TryParse(notify.QuietFrom, CultureInfo.InvariantCulture, out var from) ||
            !TimeOnly.TryParse(notify.QuietTo, CultureInfo.InvariantCulture, out var to) || from == to) return false;
        return from < to ? local >= from && local < to : local >= from || local < to;
    }

    private static JsonObject Section(IndividualProfile profile) => Root(profile)["azm"] as JsonObject ?? new JsonObject();

    private static JsonObject Root(IndividualProfile profile)
    {
        if (string.IsNullOrWhiteSpace(profile.PreferencesJson)) return new JsonObject();
        try
        {
            return JsonNode.Parse(profile.PreferencesJson) as JsonObject ?? new JsonObject();
        }
        catch (JsonException)
        {
            return new JsonObject();
        }
    }
}
