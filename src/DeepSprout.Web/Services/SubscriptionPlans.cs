using System.Globalization;

namespace DeepSprout.Web.Services;

/// <summary>
/// The one place that defines DeepSprout's four plans, their prices and their limits.
/// Free and Organization Starter cost nothing and have no billing row; Plus and Growth are paid,
/// monthly or annually (an interval, not a separate plan). Change a number here and every check,
/// the Pricing page and My Subscription follow it.
/// </summary>
public static class SubscriptionPlans
{
    public const string PersonalPlus = "PersonalPlus";
    public const string OrganizationGrowth = "OrganizationGrowth";
    public const string Monthly = "Monthly";
    public const string Annual = "Annual";
    public const string Stripe = "Stripe";
    public const string JoPacc = "JoPACC";

    /// <summary>Limits of a personal plan (Free or Plus).</summary>
    public sealed record PersonalLimits(
        string Name,
        int ExtraPracticesPerWeek,
        int ShieldSites,
        int AzmRequestsPerMonth,
        int AzmVoiceMinutesPerMonth,
        int ActiveReminders,
        bool SmartAutomations,
        bool AdvancedRoutine,
        bool HistoricalInsights);

    /// <summary>Limits of an organization plan (Starter or Growth).</summary>
    public sealed record OrganizationLimits(
        string Name,
        int ActiveInitiatives,
        int ActiveEnrollments,
        int ActiveOutdoorActivities,
        int ConfirmedBookings,
        int AzmRequestsPerMonth,
        bool CrossInitiativeReports);

    public static readonly PersonalLimits Free = new("Free", ExtraPracticesPerWeek: 1, ShieldSites: 3, AzmRequestsPerMonth: 15,
        AzmVoiceMinutesPerMonth: 3, ActiveReminders: 1, SmartAutomations: false, AdvancedRoutine: false, HistoricalInsights: false);

    public static readonly PersonalLimits Plus = new("Plus", ExtraPracticesPerWeek: 7, ShieldSites: 50, AzmRequestsPerMonth: 250,
        AzmVoiceMinutesPerMonth: 90, ActiveReminders: 12, SmartAutomations: true, AdvancedRoutine: true, HistoricalInsights: true);

    public static readonly OrganizationLimits Starter = new("Starter", ActiveInitiatives: 1, ActiveEnrollments: 30,
        ActiveOutdoorActivities: 2, ConfirmedBookings: 50, AzmRequestsPerMonth: 100, CrossInitiativeReports: false);

    public static readonly OrganizationLimits Growth = new("Growth", ActiveInitiatives: 5, ActiveEnrollments: 200,
        ActiveOutdoorActivities: 10, ConfirmedBookings: 300, AzmRequestsPerMonth: 1500, CrossInitiativeReports: true);

    /// <summary>USD prices in cents. Stripe Prices are checked against these before any Checkout.</summary>
    public static int UsdCents(string planCode, string interval) => (planCode, interval) switch
    {
        (PersonalPlus, Monthly) => 399,
        (PersonalPlus, Annual) => 2999,
        (OrganizationGrowth, Monthly) => 2900,
        (OrganizationGrowth, Annual) => 24900,
        _ => throw new ArgumentException("Unknown plan or interval.")
    };

    /// <summary>Turns the browser's plan choice into a plan code. Anything else is rejected.</summary>
    public static string? ParsePlan(string? plan) => plan?.Trim().ToLowerInvariant() switch
    {
        "plus" or "personalplus" => PersonalPlus,
        "growth" or "organizationgrowth" => OrganizationGrowth,
        _ => null
    };

    /// <summary>Turns the browser's interval choice into Monthly or Annual. Anything else is rejected.</summary>
    public static string? ParseInterval(string? interval) => interval?.Trim().ToLowerInvariant() switch
    {
        "monthly" or "month" => Monthly,
        "annual" or "yearly" or "year" => Annual,
        _ => null
    };

    public static string? ParseProvider(string? provider) => provider?.Trim().ToLowerInvariant() switch
    {
        "stripe" or "card" => Stripe,
        "jopacc" or "cliq" => JoPacc,
        _ => null
    };

    public static string PlanName(string planCode) => planCode == OrganizationGrowth ? "Organization Growth" : "DeepSprout Plus";

    /// <summary>Formats an amount in minor units: cents for USD, fils (1/1000) for JOD.</summary>
    public static string Money(long amountMinor, string currency) => currency == "JOD"
        ? (amountMinor / 1000m).ToString("0.000", CultureInfo.InvariantCulture) + " JOD"
        : (amountMinor / 100m).ToString("$#,##0.00", CultureInfo.InvariantCulture);

    /// <summary>First day (UTC) of the month a usage counter belongs to.</summary>
    public static DateOnly MonthStart(DateTime utc) => new(utc.Year, utc.Month, 1);
}
