using System.Globalization;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;

namespace DeepSprout.Web.Services;

internal static class OutdoorActivityTerms
{
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    internal static readonly string[] Kinds = ["Trip", "Hike", "Youth event", "Camp", "Community", "Other"];
    private static readonly string[] Covers = ["assets/home-redesign/forest-hike.jpg",
        "assets/home-redesign/sunset-overlook.jpg", "assets/home-redesign/pottery-workshop.jpg"];

    internal static OutdoorActivityDraft? Read(string? json)
    {
        if (json is null) return null;
        try { return JsonSerializer.Deserialize<OutdoorActivityDraft>(json, Json); }
        catch (JsonException) { return null; }
    }

    internal static ExperienceRevision? Validate(OutdoorActivityDraft draft, DateTime now, out string error)
    {
        error = "Complete the activity details, location, eligibility, safety, consent and booking policies.";
        if (!Kinds.Contains(draft.Kind) || !Text(draft.Title, 200) || !Text(draft.Venue, 300) ||
            !Text(draft.City, 120) || !Text(draft.Country, 120) || !Text(draft.Address, 400) ||
            !Text(draft.Description, 5000) || !Text(draft.Objective, 2000) || !Text(draft.Audience, 80) ||
            !Text(draft.Eligibility, 2000) || !Text(draft.Consent, 2000) || !Text(draft.Safety, 300) ||
            !Text(draft.Contact, 300) || !Text(draft.Cancellation, 300) || !Text(draft.Completion, 120) ||
            draft.CancellationPolicy?.Mode is not ("before-start" or "anytime") ||
            draft.Cover is not null && !Covers.Contains(draft.Cover))
            return null;

        error = "Check the capacity, age bounds, offer duration and price disclosure.";
        if (draft.Capacity is < 1 or > 1000 || draft.OfferHours is < 1 or > 168 ||
            draft.MinAge is < 0 or > 120 || draft.MaxAge is < 1 or > 120 || draft.MinAge > draft.MaxAge ||
            draft.Cost?.Type is not ("Free" or "Paid") ||
            draft.Cost.Type == "Paid" && (draft.Cost.Price is null or <= 0 or > 999999999999999m ||
                decimal.Round(draft.Cost.Price.Value, 4) != draft.Cost.Price.Value ||
                draft.Cost.Currency?.Length != 3 || !draft.Cost.Currency.All(c => c is >= 'A' and <= 'Z')))
            return null;

        error = "Check the time zone, activity dates and booking window.";
        if (string.IsNullOrWhiteSpace(draft.Timezone) || draft.Timezone.Length > 80 ||
            !TimeZoneInfo.TryFindSystemTimeZoneById(draft.Timezone, out var zone) ||
            !Day(draft.Start, out var start) || !Day(draft.End, out var end) || start > end ||
            !Day(draft.RegistrationOpen, out var opens) || !Day(draft.RegistrationClose, out var closes) ||
            opens > closes || closes > start)
            return null;

        error = "Check the session schedule and completion criteria. Each session needs a unique ID and valid local times.";
        if (draft.Sessions is null || draft.Sessions.Length < (draft.Kind == "Camp" ? 2 : 1) ||
            draft.Sessions.Length > 50 || draft.Sessions.Any(item => item is null) ||
            draft.Sessions.Select(item => item.Id).Distinct().Count() != draft.Sessions.Length)
            return null;

        var first = DateTime.MaxValue;
        var last = DateTime.MinValue;
        foreach (var item in draft.Sessions)
        {
            if (!Text(item.Id, 90) || !Text(item.Title, 200) || !Text(item.Criteria, 2000) ||
                item.Venue?.Length > 300 || item.Format is not ("In-person" or "Online" or "Hybrid") ||
                !string.IsNullOrEmpty(item.SupervisorId) || !Day(item.Date, out var day) || day < start || day > end ||
                !TimeOnly.TryParseExact(item.Time, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var from) ||
                !TimeOnly.TryParseExact(item.EndTime, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var to) ||
                from >= to || !Utc(day, from, zone, out var fromUtc) || !Utc(day, to, zone, out var toUtc))
                return null;
            if (fromUtc < first) first = fromUtc;
            if (toUtc > last) last = toUtc;
        }
        var completion = draft.CompletionRule;
        if (completion?.Kind is not ("all-required" or "minimum" or "review") ||
            completion.Kind == "all-required" && !draft.Sessions.Any(item => item.Required) ||
            completion.Kind == "minimum" && (completion.Minimum < 1 || completion.Minimum > draft.Sessions.Length) ||
            completion.Kind == "review" && !Text(completion.Conditions, 2000))
            return null;

        error = "The activity must start in the future and bookings must have a valid closing time.";
        if (first <= now || !Utc(opens, TimeOnly.MinValue, zone, out var openUtc) ||
            !Utc(closes.AddDays(1), TimeOnly.MinValue, zone, out var closeUtc))
            return null;
        if (closeUtc > first) closeUtc = first;
        if (openUtc >= closeUtc) return null;

        var paid = draft.Cost.Type == "Paid";
        return new ExperienceRevision
        {
            Title = draft.Title!.Trim(), Venue = draft.Venue!.Trim(), City = draft.City!.Trim(),
            TimeZoneId = draft.Timezone, StartsAtUtc = first, EndsAtUtc = last,
            BookingOpensAtUtc = openUtc, BookingClosesAtUtc = closeUtc,
            Capacity = draft.Capacity, WaitlistEnabled = draft.Waitlist, OfferHoldHours = (short)draft.OfferHours,
            AudienceCode = draft.Audience!.Trim(), MinAge = (byte?)draft.MinAge, MaxAge = (byte?)draft.MaxAge,
            SafetyRef = draft.Safety!.Trim(), CancellationPolicyRef = draft.Cancellation!.Trim(),
            CompletionRuleRef = draft.Completion!.Trim(), CostKind = draft.Cost.Type,
            Price = paid ? draft.Cost.Price : null, Currency = paid ? draft.Cost.Currency : null,
            RequiresApproval = draft.Approval, PublishedSnapshotJson = JsonSerializer.Serialize(draft, Json)
        };
    }

    internal static bool SupportsBooking(ExperienceRevision terms, OutdoorActivityDraft? details) =>
        !terms.RequiresApproval && terms.ParticipantFormVersionId is null && Text(details?.Consent, 2000) &&
        Text(details?.Eligibility, 2000) && details?.CancellationPolicy?.Mode is "before-start" or "anytime" &&
        details.Sessions is { Length: > 0 } && string.IsNullOrWhiteSpace(details.Conditions) &&
        details?.ParticipantForm?.Questions is not { Length: > 0 };

    internal static bool InWindow(ExperienceRevision terms, DateTime now) =>
        (terms.BookingOpensAtUtc is null || terms.BookingOpensAtUtc <= now) && now < Deadline(terms);

    internal static DateTime Deadline(ExperienceRevision terms) =>
        terms.BookingClosesAtUtc is { } close && close < terms.StartsAtUtc ? close : terms.StartsAtUtc;

    internal static bool CanCancel(ExperienceRevision terms, OutdoorActivityDraft? details, DateTime now) =>
        details?.CancellationPolicy?.Mode switch
        {
            "before-start" => now < terms.StartsAtUtc,
            "anytime" => true,
            _ => false
        };

    private static bool Text(string? value, int max) => !string.IsNullOrWhiteSpace(value) && value.Length <= max;

    private static bool Day(string? value, out DateOnly day) =>
        DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out day) &&
        day.Year is > 1 and < 9999;

    internal static bool Utc(DateOnly day, TimeOnly time, TimeZoneInfo zone, out DateTime utc)
    {
        var local = day.ToDateTime(time);
        utc = default;
        if (zone.IsInvalidTime(local) || zone.IsAmbiguousTime(local)) return false;
        utc = TimeZoneInfo.ConvertTimeToUtc(local, zone);
        return true;
    }
}
