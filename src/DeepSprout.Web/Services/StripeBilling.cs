using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Stripe;
using Stripe.Checkout;
using BillingSubscription = DeepSprout.Domain.V5.Subscription;
using StripeSubscription = Stripe.Subscription;
using CheckoutSession = Stripe.Checkout.Session;
using Person = DeepSprout.Domain.V5.Person;

namespace DeepSprout.Web.Services;

/// <summary>
/// Stripe Sandbox billing for DeepSprout Plus (Phase 9).
/// Holds the configuration, the few Stripe API calls DeepSprout makes, and the one place
/// that copies a Stripe subscription into billing.Subscription. Live keys are refused.
/// </summary>
public sealed class StripeBilling
{
    public const string Monthly = "Monthly";
    public const string Annual = "Annual";

    // Statuses that still occupy the person's single live subscription slot (matches the filtered unique index).
    public static readonly string[] LiveStatuses = ["Pending", "Incomplete", "Active", "PastDue", "Unpaid", "Paused"];

    private readonly string? secretKey;
    private readonly string? monthlyPriceId;
    private readonly string? annualPriceId;
    private readonly IMemoryCache cache;
    private readonly StripeClient? client;

    public StripeBilling(IConfiguration configuration, IMemoryCache cache, ILogger<StripeBilling> logger)
    {
        this.cache = cache;
        secretKey = configuration["Stripe:SecretKey"]?.Trim();
        monthlyPriceId = configuration["Stripe:MonthlyPriceId"]?.Trim();
        annualPriceId = configuration["Stripe:AnnualPriceId"]?.Trim();
        WebhookSecret = configuration["Stripe:WebhookSecret"]?.Trim();
        PublicOrigin = configuration["Stripe:PublicOrigin"]?.Trim().TrimEnd('/');

        if (string.IsNullOrEmpty(secretKey) || string.IsNullOrEmpty(monthlyPriceId) || string.IsNullOrEmpty(annualPriceId))
            UnavailableReason = "Stripe Sandbox keys are not configured.";
        // Sandbox only: a live key (sk_live_ / rk_live_) or any unknown key type is refused, so real money is never collected.
        else if (!secretKey.StartsWith("sk_test_", StringComparison.Ordinal) && !secretKey.StartsWith("rk_test_", StringComparison.Ordinal))
            UnavailableReason = "Only a Stripe Sandbox (test mode) key is allowed.";
        else if (!monthlyPriceId.StartsWith("price_", StringComparison.Ordinal) || !annualPriceId.StartsWith("price_", StringComparison.Ordinal))
            UnavailableReason = "The configured Stripe Price IDs are invalid.";
        else if (!IsSafeOrigin(PublicOrigin))
            UnavailableReason = "Stripe:PublicOrigin must be an https origin, for example https://localhost:7443.";

        if (UnavailableReason is null) client = new StripeClient(secretKey);
        else logger.LogWarning("Stripe Sandbox billing is unavailable: {Reason}", UnavailableReason);
    }

    public string? UnavailableReason { get; }
    public bool IsConfigured => UnavailableReason is null;
    public string? WebhookSecret { get; }
    public bool CanReceiveWebhooks => IsConfigured && WebhookSecret?.StartsWith("whsec_", StringComparison.Ordinal) == true;
    public string? PublicOrigin { get; }

    private StripeClient Client => client ?? throw new InvalidOperationException(UnavailableReason);

    /// <summary>Turns the browser's plan choice into the stored plan name. Anything else is rejected.</summary>
    public static string? ParsePlan(string? plan) => plan?.Trim().ToLowerInvariant() switch
    {
        "monthly" => Monthly,
        "annual" => Annual,
        _ => null
    };

    private static bool IsSafeOrigin(string? origin) =>
        Uri.TryCreate(origin, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps &&
        uri.AbsolutePath == "/" && string.IsNullOrEmpty(uri.Query) && string.IsNullOrEmpty(uri.Fragment) &&
        string.IsNullOrEmpty(uri.UserInfo);

    public sealed record PlanPrice(string PlanInterval, string PriceId, int AmountMinor, string Currency);

    /// <summary>
    /// Reads the configured Price from Stripe and checks it before any Checkout uses it:
    /// sandbox, active, USD, recurring with the expected interval. Cached for ten minutes.
    /// </summary>
    public async Task<PlanPrice> GetPlanPrice(string planInterval, CancellationToken ct)
    {
        var priceId = planInterval == Annual ? annualPriceId! : monthlyPriceId!;
        return (await cache.GetOrCreateAsync("stripe-price:" + priceId, async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(10);
            var price = await new PriceService(Client).GetAsync(priceId, cancellationToken: ct);
            var interval = planInterval == Annual ? "year" : "month";
            if (price.Livemode || !price.Active || price.Currency != "usd" || price.Type != "recurring" ||
                price.Recurring?.Interval != interval || price.Recurring.IntervalCount != 1 ||
                !(price.UnitAmount is > 0 and <= int.MaxValue))
                throw new InvalidOperationException($"The configured {planInterval} Stripe Price is not a valid sandbox USD {interval}ly price.");
            return new PlanPrice(planInterval, price.Id, (int)price.UnitAmount.Value, "USD");
        }))!;
    }

    /// <summary>Reuses the person's Stripe Customer from earlier subscriptions, or creates one from the verified account email.</summary>
    /// <remarks>Idempotency keys use the person's random PublicId: row numbers repeat in every database, Stripe keys must not.</remarks>
    public async Task<string> CustomerFor(DeepSproutV5DbContext db, Person person, string email, CancellationToken ct)
    {
        var existing = await db.Set<BillingSubscription>().Where(row => row.PersonId == person.Id)
            .OrderByDescending(row => row.Id).Select(row => row.StripeCustomerId).FirstOrDefaultAsync(ct);
        if (existing is not null) return existing;

        var customer = await new CustomerService(Client).CreateAsync(new CustomerCreateOptions
        {
            Email = email,
            Name = person.DisplayName,
            Metadata = new Dictionary<string, string> { ["deepsprout_person_id"] = person.Id.ToString() }
        }, new RequestOptions { IdempotencyKey = $"deepsprout-customer-{person.PublicId}" }, ct);
        return customer.Id;
    }

    /// <summary>Creates the Stripe-hosted Checkout page for one Pending subscription row.</summary>
    public async Task<CheckoutSession> CreateCheckoutSession(BillingSubscription row, Guid personPublicId, DateTime now, CancellationToken ct)
    {
        var metadata = new Dictionary<string, string>
        {
            ["deepsprout_subscription_id"] = row.Id.ToString(),
            ["deepsprout_person_id"] = row.PersonId.ToString()
        };
        var session = await new SessionService(Client).CreateAsync(new SessionCreateOptions
        {
            Mode = "subscription",
            Customer = row.StripeCustomerId,
            ClientReferenceId = row.Id.ToString(),
            LineItems = [new SessionLineItemOptions { Price = row.StripePriceId, Quantity = 1 }],
            SuccessUrl = PublicOrigin + "/billing/checkout/return?session_id={CHECKOUT_SESSION_ID}",
            CancelUrl = PublicOrigin + "/billing/checkout/cancelled",
            ExpiresAt = now.AddMinutes(35),
            Metadata = metadata,
            SubscriptionData = new SessionSubscriptionDataOptions { Metadata = metadata }
        }, new RequestOptions { IdempotencyKey = $"deepsprout-checkout-{personPublicId}-{row.Id}" }, ct);

        if (session.Livemode || !Uri.TryCreate(session.Url, UriKind.Absolute, out var url) ||
            url.Scheme != Uri.UriSchemeHttps || url.Host != "checkout.stripe.com")
            throw new InvalidOperationException("Stripe returned an unexpected Checkout URL.");
        return session;
    }

    public Task<CheckoutSession> GetCheckoutSession(string id, CancellationToken ct) =>
        new SessionService(Client).GetAsync(id, cancellationToken: ct);

    public Task<CheckoutSession> ExpireCheckoutSession(string id, CancellationToken ct) =>
        new SessionService(Client).ExpireAsync(id, cancellationToken: ct);

    public Task<StripeSubscription> GetSubscription(string id, CancellationToken ct) =>
        new SubscriptionService(Client).GetAsync(id, cancellationToken: ct);

    public Task<Invoice> GetInvoice(string id, CancellationToken ct) =>
        new InvoiceService(Client).GetAsync(id, new InvoiceGetOptions { Expand = ["payments"] }, cancellationToken: ct);

    /// <summary>Schedules (true) or withdraws (false) cancellation at the end of the paid period.</summary>
    public Task<StripeSubscription> SetCancelAtPeriodEnd(string id, bool cancel, CancellationToken ct) =>
        new SubscriptionService(Client).UpdateAsync(id, new SubscriptionUpdateOptions { CancelAtPeriodEnd = cancel }, cancellationToken: ct);

    /// <summary>Stripe subscription status → DeepSprout status (the CHECK list on billing.Subscription).</summary>
    public static string MapStatus(string stripeStatus) => stripeStatus switch
    {
        "active" or "trialing" => "Active",
        "past_due" => "PastDue",
        "unpaid" => "Unpaid",
        "incomplete" => "Incomplete",
        "incomplete_expired" => "Expired",
        "canceled" => "Cancelled",
        "paused" => "Paused",
        _ => throw new InvalidOperationException("Unknown Stripe subscription status.")
    };

    /// <summary>
    /// Copies Stripe's current subscription into the row. Callers always pass a subscription they just
    /// fetched from Stripe, so an old or repeated webhook can never restore an older state.
    /// </summary>
    public static void Apply(BillingSubscription row, StripeSubscription subscription, DateTime now)
    {
        row.Status = MapStatus(subscription.Status);
        var item = subscription.Items?.Data?.FirstOrDefault();
        if (item?.Price is { } price)
        {
            row.StripePriceId = price.Id;
            if (price.UnitAmount is > 0 and <= int.MaxValue) row.UnitAmountMinor = (int)price.UnitAmount.Value;
            row.PlanInterval = price.Recurring?.Interval == "year" ? Annual : Monthly;
            row.CurrentPeriodStartUtc = item.CurrentPeriodStart;
            row.CurrentPeriodEndUtc = item.CurrentPeriodEnd;
        }
        row.CancelAtPeriodEnd = subscription.CancelAtPeriodEnd;
        row.CancelAtUtc = subscription.CancelAt;
        row.CanceledAtUtc = subscription.CanceledAt;
        row.EndedAtUtc = subscription.EndedAt;
        row.UpdatedAtUtc = now;
    }

    /// <summary>Takes an update lock on one subscription row so webhooks and the person's own actions run one at a time.</summary>
    public static Task<BillingSubscription?> Lock(DeepSproutV5DbContext db, long id, CancellationToken ct) =>
        db.Set<BillingSubscription>()
            .FromSqlInterpolated($"SELECT * FROM [billing].[Subscription] WITH (UPDLOCK) WHERE [Id] = {id}")
            .SingleOrDefaultAsync(ct);

    public static string Money(long amountMinor) => (amountMinor / 100m).ToString("$#,##0.00", System.Globalization.CultureInfo.InvariantCulture);
}
