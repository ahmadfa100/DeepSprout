namespace DeepSprout.Web.Models;

/// <summary>One billing.Subscription row as the person may see it (no Stripe identifiers).</summary>
public sealed record BillingSubscriptionView(
    string PlanInterval, string Status, int UnitAmountMinor, string Currency,
    DateTime? CurrentPeriodStartUtc, DateTime? CurrentPeriodEndUtc, bool CancelAtPeriodEnd,
    DateTime? CancelAtUtc, DateTime? EndedAtUtc, DateTime CreatedAtUtc)
{
    public string PlanName => PlanInterval == "Annual" ? "Plus Annual" : "Plus Monthly";
    public string PriceText => (UnitAmountMinor / 100m).ToString("$0.00", System.Globalization.CultureInfo.InvariantCulture) +
        (PlanInterval == "Annual" ? " / year" : " / month");
    public bool IsActive => Status == "Active";
    public bool IsEnding => Status == "Active" && CancelAtPeriodEnd;
    public DateTime? AccessEndsUtc => CancelAtUtc ?? CurrentPeriodEndUtc;

    public string StatusLabel => Status switch
    {
        "Active" when CancelAtPeriodEnd => "Active · ends at period end",
        "Active" => "Active",
        "Pending" => "Checkout started",
        "Incomplete" => "Payment incomplete",
        "PastDue" => "Payment past due",
        "Unpaid" => "Unpaid",
        "Paused" => "Paused",
        "Cancelled" => "Cancelled",
        "Expired" => "Ended without payment",
        _ => Status
    };
}

public sealed record BillingPaymentView(
    string Status, string? BillingReason, int AmountMinor, string Currency,
    DateTime InvoiceCreatedAtUtc, DateTime? PaidAtUtc, string PlanInterval)
{
    public string AmountText => (AmountMinor / 100m).ToString("$0.00", System.Globalization.CultureInfo.InvariantCulture) + " " + Currency;
    public string ReasonLabel => BillingReason switch
    {
        "subscription_create" => "First payment",
        "subscription_cycle" => "Renewal",
        "subscription_update" => "Plan change",
        _ => "Invoice"
    };
}

public sealed class PricingViewModel
{
    public bool SignedIn { get; init; }
    public bool Individual { get; init; }
    public bool EmailConfirmed { get; init; }
    public bool Configured { get; init; }
    public BillingSubscriptionView? Current { get; init; }
    public string? Notice { get; init; }
    public string? SelectedPlan { get; init; }
    public string CorePath { get; init; } = "/register.html";
    public bool CanSubscribe => SignedIn && Individual && EmailConfirmed && Configured && Current is null;
}

public sealed class MySubscriptionViewModel
{
    public BillingSubscriptionView? Current { get; init; }
    public IReadOnlyList<BillingSubscriptionView> History { get; init; } = [];
    public IReadOnlyList<BillingPaymentView> Payments { get; init; } = [];
    public bool Configured { get; init; }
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
