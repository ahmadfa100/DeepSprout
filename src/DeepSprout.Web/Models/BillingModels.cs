using System.Globalization;
using DeepSprout.Web.Services;

namespace DeepSprout.Web.Models;

/// <summary>One billing.Subscription row as its owner may see it (no Stripe or JoPACC identifiers).</summary>
public sealed record BillingSubscriptionView(
    string PlanCode, string PlanInterval, string Provider, string Status, int UnitAmountMinor, string Currency,
    DateTime? CurrentPeriodStartUtc, DateTime? CurrentPeriodEndUtc, bool CancelAtPeriodEnd,
    DateTime? CancelAtUtc, DateTime? EndedAtUtc, DateTime CreatedAtUtc)
{
    public string PlanName => SubscriptionPlans.PlanName(PlanCode);
    public bool IsAnnual => PlanInterval == SubscriptionPlans.Annual;
    public string IntervalLabel => IsAnnual ? "Yearly" : "Monthly";
    public string PriceText => SubscriptionPlans.Money(UnitAmountMinor, Currency) + (IsAnnual ? " / year" : " / month");
    public bool IsJoPacc => Provider == SubscriptionPlans.JoPacc;
    public string ProviderLabel => IsJoPacc ? "CliQ via JoPACC" : "Card via Stripe";
    public string RenewalLabel => IsJoPacc ? "Manual renewal" : CancelAtPeriodEnd ? "Ends at period end" : "Renews automatically";
    public bool IsActive => Status == "Active";
    public bool IsEnding => Status == "Active" && (CancelAtPeriodEnd || IsJoPacc);
    public DateTime? AccessEndsUtc => CancelAtUtc ?? CurrentPeriodEndUtc;

    public string StatusLabel => Status switch
    {
        "Active" when CancelAtPeriodEnd => "Active · ends at period end",
        "Active" => "Active",
        "Pending" => IsJoPacc ? "Payment pending" : "Checkout started",
        "Incomplete" => "Payment incomplete",
        "PastDue" => "Payment past due",
        "Unpaid" => "Unpaid",
        "Paused" => "Paused",
        "Cancelled" => "Cancelled",
        "Expired" => EndedAtUtc is not null && CurrentPeriodEndUtc is not null ? "Expired" : "Ended without payment",
        _ => Status
    };
}

public sealed record BillingPaymentView(
    string Provider, string Status, string? BillingReason, int AmountMinor, string Currency,
    DateTime CreatedAtUtc, DateTime? PaidAtUtc, string PlanCode, string PlanInterval, Guid? Reference, string? ProviderResult)
{
    public string AmountText => SubscriptionPlans.Money(AmountMinor, Currency);
    public string PlanLabel => SubscriptionPlans.PlanName(PlanCode) + " · " + (PlanInterval == SubscriptionPlans.Annual ? "Yearly" : "Monthly");
    public string MethodLabel => Provider == SubscriptionPlans.JoPacc ? "CliQ" : "Card";
    public string ReasonLabel => BillingReason switch
    {
        "subscription_create" or "manual_first" => "First payment",
        "subscription_cycle" or "manual_renewal" => "Renewal",
        "subscription_update" => "Plan change",
        _ => "Invoice"
    };
    public string StatusLabel => Status switch
    {
        "Pending" => "Awaiting verification",
        "Paid" => "Paid",
        "Failed" => "Failed",
        "Cancelled" => "Cancelled",
        "Expired" => "Expired",
        _ => Status
    };
}

/// <summary>One line of a usage indicator. Limit null = not limited by the plan.</summary>
public sealed record UsageLine(string Label, int Used, int? Limit, string Unit, string? Note = null)
{
    public double Share => Limit is > 0 ? Math.Clamp(Used / (double)Limit.Value, 0, 1) : 0;
    public string Text => Limit is null ? $"{Used.ToString(CultureInfo.InvariantCulture)} {Unit}"
        : $"{Used.ToString(CultureInfo.InvariantCulture)} of {Limit.Value.ToString(CultureInfo.InvariantCulture)} {(Limit == 1 && Unit.EndsWith('s') ? Unit[..^1] : Unit)}";
}

/// <summary>Prices of one paid plan, always calculated on the server.</summary>
public sealed record PlanPrices(int MonthlyCents, int AnnualCents, int MonthlyFils, int AnnualFils)
{
    // Whole-dollar prices read as "$29", not "$29.00".
    public string Usd(bool annual) => SubscriptionPlans.Money(annual ? AnnualCents : MonthlyCents, "USD").Replace(".00", "");
    public string Jod(bool annual) => SubscriptionPlans.Money(annual ? AnnualFils : MonthlyFils, "JOD");
    /// <summary>Whole-percent saving of paying yearly compared with twelve monthly payments.</summary>
    public int AnnualSavingPercent => (int)Math.Floor(100 - AnnualCents * 100.0 / (MonthlyCents * 12));
    public string AnnualPerMonth => SubscriptionPlans.Money((long)Math.Round(AnnualCents / 12.0), "USD");
}

public sealed record OrganizationChoice(Guid PublicId, string Name, BillingSubscriptionView? Current);

public sealed class PricingViewModel
{
    public bool IsOrganizations { get; init; }
    public bool Annual { get; init; }
    public bool SignedIn { get; init; }
    public bool Individual { get; init; }
    public bool EnforcementEnabled { get; init; }
    public bool StripePlus { get; init; }
    public bool StripeGrowth { get; init; }
    public bool JoPacc { get; init; }
    public PlanPrices Plus { get; init; } = null!;
    public PlanPrices Growth { get; init; } = null!;
    public BillingSubscriptionView? CurrentPersonal { get; init; }
    public IReadOnlyList<OrganizationChoice> Organizations { get; init; } = [];
    public string? Notice { get; init; }
    public bool NoticeIsError { get; init; }
    public bool CanViewPersonal => !SignedIn || Individual;
}

public sealed class CheckoutViewModel
{
    public string PlanCode { get; init; } = SubscriptionPlans.PersonalPlus;
    public bool Annual { get; init; }
    public PlanPrices Prices { get; init; } = null!;
    public OrganizationChoice? Organization { get; init; }
    public IReadOnlyList<OrganizationChoice> Organizations { get; init; } = [];
    public BillingSubscriptionView? Current { get; init; }
    public bool StripeReady { get; init; }
    public bool JoPaccReady { get; init; }
    public bool JoPaccRenewal => Current is { IsJoPacc: true, IsActive: true };
    public bool Blocked => Current is { IsActive: true } && !JoPaccRenewal;
    public string? Notice { get; init; }
    public string PlanName => SubscriptionPlans.PlanName(PlanCode);
    public string PlanSlug => PlanCode == SubscriptionPlans.OrganizationGrowth ? "growth" : "plus";
    public string IntervalSlug => Annual ? "annual" : "monthly";
}

public sealed class JoPaccPaymentViewModel
{
    public Guid Reference { get; init; }
    public string Status { get; init; } = "Pending";
    public string PlanName { get; init; } = "";
    public bool Annual { get; init; }
    public string AmountText { get; init; } = "";
    public string? OrganizationName { get; init; }
    public string? ProviderResult { get; init; }
    public string? ReferenceShort { get; init; }
    public bool Submitted { get; init; }
    public bool Renewal { get; init; }
    public DateTime CreatedAtUtc { get; init; }
    public DateTime? ExpiresAtUtc { get; init; }
    public DateTime? LastCheckedAtUtc { get; init; }
    public DateTime? PeriodEndUtc { get; init; }
    public string? SubmitError { get; init; }
    public string ManagePath { get; init; } = "/billing/subscription";
}

public sealed class SubscriptionSection
{
    public string Title { get; init; } = "";
    public string PlanName { get; init; } = "";
    public bool Paid { get; init; }
    public Guid? OrganizationPublicId { get; init; }
    public string? Role { get; init; }
    public bool CanManage { get; init; }
    public BillingSubscriptionView? Current { get; init; }
    public BillingSubscriptionView? Pending { get; init; }
    public Guid? PendingPayment { get; init; }
    public IReadOnlyList<UsageLine> Usage { get; init; } = [];
    public IReadOnlyList<BillingPaymentView> Payments { get; init; } = [];
    public string UpgradeSlug => OrganizationPublicId is null ? "plus" : "growth";
}

public sealed class MySubscriptionViewModel
{
    public bool EnforcementEnabled { get; init; }
    public bool StripeReady { get; init; }
    public SubscriptionSection? Personal { get; init; }
    public IReadOnlyList<SubscriptionSection> Organizations { get; init; } = [];
    public string? Notice { get; init; }
    public bool NoticeIsError { get; init; }
}

public sealed class CheckoutResultViewModel
{
    /// <summary>confirming, active, payment-pending, payment-failed, expired, cancelled or unknown.</summary>
    public string State { get; init; } = "unknown";
    public BillingSubscriptionView? Subscription { get; init; }
    public string? SessionId { get; init; }
}
