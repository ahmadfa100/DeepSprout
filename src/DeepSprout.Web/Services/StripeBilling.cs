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
using Organization = DeepSprout.Domain.V5.Organization;

namespace DeepSprout.Web.Services;

/// <summary>
/// Stripe Sandbox billing for DeepSprout Plus and Organization Growth.
/// Holds the configuration, the few Stripe API calls DeepSprout makes, and the one place
/// that copies a Stripe subscription into billing.Subscription. Live keys are refused.
/// </summary>
public sealed class StripeBilling
{
    public const string Monthly = SubscriptionPlans.Monthly;
    public const string Annual = SubscriptionPlans.Annual;

    // Statuses that still occupy the owner's single live subscription slot (matches the filtered unique indexes).
    public static readonly string[] LiveStatuses = ["Pending", "Incomplete", "Active", "PastDue", "Unpaid", "Paused"];

    private readonly string? secretKey;
    private readonly Dictionary<string, string?> priceIds;
    private readonly IMemoryCache cache;
    private readonly StripeClient? client;

    public StripeBilling(IConfiguration configuration, IMemoryCache cache, ILogger<StripeBilling> logger)
    {
        this.cache = cache;
        secretKey = configuration["Stripe:SecretKey"]?.Trim();
        priceIds = new Dictionary<string, string?>
        {
            [Key(SubscriptionPlans.PersonalPlus, Monthly)] = configuration["Stripe:MonthlyPriceId"]?.Trim(),
            [Key(SubscriptionPlans.PersonalPlus, Annual)] = configuration["Stripe:AnnualPriceId"]?.Trim(),
            [Key(SubscriptionPlans.OrganizationGrowth, Monthly)] = configuration["Stripe:GrowthMonthlyPriceId"]?.Trim(),
            [Key(SubscriptionPlans.OrganizationGrowth, Annual)] = configuration["Stripe:GrowthAnnualPriceId"]?.Trim()
        };
        WebhookSecret = configuration["Stripe:WebhookSecret"]?.Trim();
        PublicOrigin = configuration["Stripe:PublicOrigin"]?.Trim().TrimEnd('/');
        PortalConfigurationId = configuration["Stripe:PortalConfigurationId"]?.Trim();

        if (string.IsNullOrEmpty(secretKey) || !PricesSet(SubscriptionPlans.PersonalPlus))
            UnavailableReason = "Stripe Sandbox keys are not configured.";
        // Sandbox only: a live key (sk_live_ / rk_live_) or any unknown key type is refused, so real money is never collected.
        else if (!secretKey.StartsWith("sk_test_", StringComparison.Ordinal) && !secretKey.StartsWith("rk_test_", StringComparison.Ordinal))
            UnavailableReason = "Only a Stripe Sandbox (test mode) key is allowed.";
        else if (priceIds.Values.Any(id => !string.IsNullOrEmpty(id) && !id.StartsWith("price_", StringComparison.Ordinal)))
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
    public string? PortalConfigurationId { get; }

    /// <summary>True when Checkout can sell this plan (Growth needs its own two Stripe Prices).</summary>
    public bool Sells(string planCode) => IsConfigured && PricesSet(planCode);

    private bool PricesSet(string planCode) =>
        !string.IsNullOrEmpty(priceIds[Key(planCode, Monthly)]) && !string.IsNullOrEmpty(priceIds[Key(planCode, Annual)]);

    private static string Key(string planCode, string interval) => planCode + ":" + interval;

    private StripeClient Client => client ?? throw new InvalidOperationException(UnavailableReason);

    private static bool IsSafeOrigin(string? origin) =>
        Uri.TryCreate(origin, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps &&
        uri.AbsolutePath == "/" && string.IsNullOrEmpty(uri.Query) && string.IsNullOrEmpty(uri.Fragment) &&
        string.IsNullOrEmpty(uri.UserInfo);

    public sealed record PlanPrice(string PlanCode, string PlanInterval, string PriceId, int AmountMinor, string Currency);

    /// <summary>
    /// Reads the configured Price from Stripe and checks it before any Checkout uses it: sandbox, active, USD,
    /// recurring with the expected interval, and exactly the amount in SubscriptionPlans. Cached for ten minutes.
    /// </summary>
    public async Task<PlanPrice> GetPlanPrice(string planCode, string planInterval, CancellationToken ct)
    {
        var priceId = priceIds[Key(planCode, planInterval)];
        if (string.IsNullOrEmpty(priceId)) throw new InvalidOperationException($"No Stripe Price is configured for {planCode} {planInterval}.");
        var expected = SubscriptionPlans.UsdCents(planCode, planInterval);
        return (await cache.GetOrCreateAsync("stripe-price:" + priceId, async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(10);
            var price = await new PriceService(Client).GetAsync(priceId, cancellationToken: ct);
            var interval = planInterval == Annual ? "year" : "month";
            if (price.Livemode || !price.Active || price.Currency != "usd" || price.Type != "recurring" ||
                price.Recurring?.Interval != interval || price.Recurring.IntervalCount != 1 || price.UnitAmount != expected)
                throw new InvalidOperationException($"The configured {planCode} {planInterval} Stripe Price is not the sandbox USD {interval}ly price of {expected} cents.");
            return new PlanPrice(planCode, planInterval, price.Id, (int)price.UnitAmount.Value, "USD");
        }))!;
    }

    /// <summary>Which plan a Stripe Price belongs to, or null for a price DeepSprout did not configure.</summary>
    public string? PlanOfPrice(string? priceId) =>
        priceId is null ? null : priceIds.FirstOrDefault(pair => pair.Value == priceId).Key?.Split(':')[0];

    /// <summary>Reuses the person's Stripe Customer from earlier personal subscriptions, or creates one from the verified account email.</summary>
    /// <remarks>Idempotency keys use the person's random PublicId: row numbers repeat in every database, Stripe keys must not.</remarks>
    public async Task<string> CustomerFor(DeepSproutV5DbContext db, Person person, string email, CancellationToken ct)
    {
        var existing = await db.Set<BillingSubscription>()
            .Where(row => row.PersonId == person.Id && row.OrganizationId == null && row.StripeCustomerId != null)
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

    /// <summary>One Stripe Customer per organization, shared by its representatives. Receipts go to the paying representative's verified email.</summary>
    public async Task<string> OrganizationCustomerFor(DeepSproutV5DbContext db, Organization organization, string email, CancellationToken ct)
    {
        var existing = await db.Set<BillingSubscription>()
            .Where(row => row.OrganizationId == organization.Id && row.StripeCustomerId != null)
            .OrderByDescending(row => row.Id).Select(row => row.StripeCustomerId).FirstOrDefaultAsync(ct);
        if (existing is not null) return existing;

        var customer = await new CustomerService(Client).CreateAsync(new CustomerCreateOptions
        {
            Email = email,
            Name = organization.Name,
            Metadata = new Dictionary<string, string> { ["deepsprout_organization_id"] = organization.Id.ToString() }
        }, new RequestOptions { IdempotencyKey = $"deepsprout-org-customer-{organization.PublicId}" }, ct);
        return customer.Id;
    }

    /// <summary>Creates the Stripe-hosted Checkout page for one Pending subscription row.</summary>
    public async Task<CheckoutSession> CreateCheckoutSession(BillingSubscription row, Guid ownerPublicId, DateTime now, CancellationToken ct)
    {
        var metadata = new Dictionary<string, string>
        {
            ["deepsprout_subscription_id"] = row.Id.ToString(),
            ["deepsprout_person_id"] = row.PersonId.ToString(),
            ["deepsprout_plan"] = row.PlanCode
        };
        if (row.OrganizationId is long organizationId) metadata["deepsprout_organization_id"] = organizationId.ToString();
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
        }, // Row ids and PublicIds repeat when a database is restored from a backup; the creation time keeps the key unique.
        new RequestOptions { IdempotencyKey = $"deepsprout-checkout-{ownerPublicId}-{row.Id}-{row.CreatedAtUtc.Ticks}" }, ct);

        if (session.Livemode || !Uri.TryCreate(session.Url, UriKind.Absolute, out var url) ||
            url.Scheme != Uri.UriSchemeHttps || url.Host != "checkout.stripe.com")
            throw new InvalidOperationException("Stripe returned an unexpected Checkout URL.");
        return session;
    }

    /// <summary>
    /// Opens Stripe's customer billing portal for one customer (payment method, invoices, cancellation at period end).
    /// Changes made there come back through the signed webhook like any other change.
    /// </summary>
    public async Task<string> CreatePortalSession(string customerId, string returnPath, CancellationToken ct)
    {
        var session = await new Stripe.BillingPortal.SessionService(Client).CreateAsync(new Stripe.BillingPortal.SessionCreateOptions
        {
            Customer = customerId,
            ReturnUrl = PublicOrigin + returnPath,
            Configuration = string.IsNullOrEmpty(PortalConfigurationId) ? null : PortalConfigurationId
        }, cancellationToken: ct);
        if (session.Livemode || !Uri.TryCreate(session.Url, UriKind.Absolute, out var url) || url.Scheme != Uri.UriSchemeHttps ||
            url.Host != "billing.stripe.com")
            throw new InvalidOperationException("Stripe returned an unexpected billing portal URL.");
        return session.Url;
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

    public static string Money(long amountMinor) => SubscriptionPlans.Money(amountMinor, "USD");
}
