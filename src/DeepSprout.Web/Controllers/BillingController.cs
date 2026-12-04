using System.IdentityModel.Tokens.Jwt;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using StripeException = Stripe.StripeException;
using BillingSubscription = DeepSprout.Domain.V5.Subscription;

namespace DeepSprout.Web.Controllers;

/// <summary>
/// DeepSprout Plus in Stripe Sandbox: Pricing, Checkout, the return pages and My Subscription.
/// The person is always taken from the signed-in session; the browser sends only "monthly" or "annual".
/// Nothing here makes a subscription Active: only the signed webhook (StripeWebhookController) does.
/// </summary>
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class BillingController(
    DeepSproutV5DbContext db, StripeBilling billing, UserManager<ApplicationUser> users, TimeProvider clock,
    ILogger<BillingController> logger) : Controller
{
    internal const string PricingPath = "/src/pages/public/pricing/pricing.html";
    private const string SubscriptionPath = "/billing/subscription";

    private static readonly Dictionary<string, string> Notices = new()
    {
        ["cancelled"] = "Checkout was cancelled. No payment was taken and no subscription was started.",
        ["unavailable"] = "Stripe Sandbox checkout is unavailable right now. Nothing was charged.",
        ["error"] = "Stripe could not start Checkout. Nothing was charged. Please try again.",
        ["individual"] = "Plus checkout is available to Individual accounts.",
        ["already"] = "You already have DeepSprout Plus. Manage it here instead of starting a second subscription.",
        ["cancel-scheduled"] = "Cancellation is scheduled. Plus stays active until the end of the paid period.",
        ["resumed"] = "Your subscription will renew as usual.",
        ["manage-error"] = "Stripe could not update your subscription. Nothing changed. Please try again."
    };

    // GET /src/pages/public/pricing/pricing.html (mapped in Program.cs)
    [HttpGet]
    public async Task<IActionResult> Pricing(string? plan, string? notice, CancellationToken ct)
    {
        var signedIn = User.Identity?.IsAuthenticated == true;
        var individual = User.HasClaim(PersonalRecords.IndividualClaim, "true");
        var user = signedIn ? await CurrentUser() : null;
        var current = user is null ? null : await LiveSubscription(user.PersonId).Select(ToView).SingleOrDefaultAsync(ct);
        return View("~/Views/Public/Pricing.cshtml", new PricingViewModel
        {
            SignedIn = user is not null,
            Individual = individual,
            EmailConfirmed = user?.EmailConfirmed == true,
            Configured = billing.IsConfigured,
            Current = current,
            Notice = notice is not null && Notices.TryGetValue(notice, out var text) ? text : null,
            SelectedPlan = StripeBilling.ParsePlan(plan),
            CorePath = user is not null ? "/src/pages/member/recovery-plan/recovery-plan.html?setup=1" : "/register.html"
        });
    }

    [Authorize]
    [HttpPost("billing/checkout")]
    [EnableRateLimiting("billing-checkout")]
    public async Task<IActionResult> Checkout(string? plan, CancellationToken ct)
    {
        var planInterval = StripeBilling.ParsePlan(plan);
        if (planInterval is null) return BadRequest("Choose the Monthly or Annual plan.");
        if (!billing.IsConfigured) return LocalRedirect(PricingPath + "?notice=unavailable#plans");
        if (!User.HasClaim(PersonalRecords.IndividualClaim, "true")) return LocalRedirect(PricingPath + "?notice=individual#plans");
        var user = await CurrentUser();
        if (user is null) return Challenge();
        if (!user.EmailConfirmed) return LocalRedirect(AccountController.EmailVerificationPath);

        var now = PersonalRecords.Now(clock);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        try
        {
            // One checkout at a time per person: a double click or a second tab waits here, then reuses the first Checkout.
            var person = await db.Set<Person>()
                .FromSqlInterpolated($"SELECT * FROM [iam].[Person] WITH (UPDLOCK) WHERE [Id] = {user.PersonId}")
                .SingleOrDefaultAsync(ct);
            if (person is not { Status: "Active" }) return Forbid();

            var live = await LiveSubscription(person.Id).SingleOrDefaultAsync(ct);
            if (live is not null)
            {
                if (live.Status != "Pending")
                {
                    await transaction.CommitAsync(ct);
                    return LocalRedirect(SubscriptionPath + "?notice=already");
                }
                if (live.StripeCheckoutSessionId is not null)
                {
                    var previous = await billing.GetCheckoutSession(live.StripeCheckoutSessionId, ct);
                    if (previous.Status == "complete")
                    {
                        // Paid, and the webhook has not arrived yet: never open a second Checkout.
                        await transaction.CommitAsync(ct);
                        return LocalRedirect("/billing/checkout/return?session_id=" + Uri.EscapeDataString(previous.Id));
                    }
                    if (previous.Status == "open" && live.PlanInterval == planInterval && IsStripeCheckout(previous.Url))
                    {
                        await transaction.CommitAsync(ct);
                        return Redirect(previous.Url);
                    }
                    // A different plan was chosen: close the unused Checkout so it can never be paid.
                    if (previous.Status == "open") await billing.ExpireCheckoutSession(previous.Id, ct);
                }
                live.Status = "Expired";
                live.UpdatedAtUtc = now;
                await db.SaveChangesAsync(ct);
            }

            var price = await billing.GetPlanPrice(planInterval, ct);
            var customerId = await billing.CustomerFor(db, person, user.Email!, ct);
            var row = new BillingSubscription
            {
                PersonId = person.Id, PlanInterval = planInterval, Status = "Pending", StripeCustomerId = customerId,
                StripePriceId = price.PriceId, Currency = price.Currency, UnitAmountMinor = price.AmountMinor,
                CreatedAtUtc = now, UpdatedAtUtc = now
            };
            db.Add(row);
            await db.SaveChangesAsync(ct);
            var session = await billing.CreateCheckoutSession(row, person.PublicId, now, ct);
            row.StripeCheckoutSessionId = session.Id;
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return Redirect(session.Url);
        }
        catch (StripeException exception)
        {
            await transaction.RollbackAsync(CancellationToken.None);
            logger.LogWarning("Stripe Checkout could not start: {StripeError}.", exception.StripeError?.Code ?? exception.StripeError?.Type ?? "unknown");
            return LocalRedirect(PricingPath + "?notice=error#plans");
        }
        catch (InvalidOperationException exception)
        {
            await transaction.RollbackAsync(CancellationToken.None);
            logger.LogWarning("Stripe Checkout is unavailable: {Reason}", exception.Message);
            return LocalRedirect(PricingPath + "?notice=unavailable#plans");
        }
    }

    /// <summary>Stripe's success redirect. It only shows the verified state; reaching this page activates nothing.</summary>
    [Authorize]
    [HttpGet("billing/checkout/return")]
    public async Task<IActionResult> CheckoutReturn([FromQuery(Name = "session_id")] string? sessionId, CancellationToken ct)
    {
        var user = await CurrentUser();
        if (user is null) return Challenge();
        var row = string.IsNullOrEmpty(sessionId) ? null : await db.Set<BillingSubscription>().AsNoTracking()
            .Where(item => item.PersonId == user.PersonId && item.StripeCheckoutSessionId == sessionId)
            .Select(ToView).SingleOrDefaultAsync(ct);
        return View("~/Views/Billing/CheckoutResult.cshtml", new CheckoutResultViewModel
        {
            State = ResultState(row), Subscription = row, SessionId = row is null ? null : sessionId
        });
    }

    /// <summary>Verified status for the return page's "check again" polling. Read-only.</summary>
    [Authorize]
    [HttpGet("billing/checkout/status")]
    public async Task<IActionResult> CheckoutStatus([FromQuery(Name = "session_id")] string? sessionId, CancellationToken ct)
    {
        var user = await CurrentUser();
        if (user is null) return Unauthorized();
        var row = string.IsNullOrEmpty(sessionId) ? null : await db.Set<BillingSubscription>().AsNoTracking()
            .Where(item => item.PersonId == user.PersonId && item.StripeCheckoutSessionId == sessionId)
            .Select(ToView).SingleOrDefaultAsync(ct);
        return Json(new { state = ResultState(row) });
    }

    /// <summary>Stripe's cancel redirect: closes the person's own unpaid Checkout so it can no longer be paid.</summary>
    [Authorize]
    [HttpGet("billing/checkout/cancelled")]
    public async Task<IActionResult> CheckoutCancelled(CancellationToken ct)
    {
        var user = await CurrentUser();
        if (user is null) return Challenge();
        if (billing.IsConfigured)
        {
            var now = PersonalRecords.Now(clock);
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            try
            {
                var pendingId = await LiveSubscription(user.PersonId).Where(row => row.Status == "Pending")
                    .Select(row => (long?)row.Id).SingleOrDefaultAsync(ct);
                var pending = pendingId is null ? null : await StripeBilling.Lock(db, pendingId.Value, ct);
                if (pending is { Status: "Pending", StripeCheckoutSessionId: not null })
                {
                    var session = await billing.GetCheckoutSession(pending.StripeCheckoutSessionId, ct);
                    // A Checkout that was actually paid is left for the webhook to confirm.
                    if (session.Status != "complete")
                    {
                        if (session.Status == "open") await billing.ExpireCheckoutSession(session.Id, ct);
                        pending.Status = "Expired";
                        pending.UpdatedAtUtc = now;
                        await db.SaveChangesAsync(ct);
                    }
                }
                await transaction.CommitAsync(ct);
            }
            catch (StripeException exception)
            {
                await transaction.RollbackAsync(CancellationToken.None);
                logger.LogWarning("Could not close a cancelled Stripe Checkout: {StripeError}.", exception.StripeError?.Code ?? "unknown");
            }
        }
        return View("~/Views/Billing/CheckoutResult.cshtml", new CheckoutResultViewModel { State = "cancelled" });
    }

    [Authorize]
    [HttpGet("billing/subscription")]
    public async Task<IActionResult> MySubscription(string? notice, CancellationToken ct)
    {
        var user = await CurrentUser();
        if (user is null) return Challenge();
        var history = await db.Set<BillingSubscription>().AsNoTracking().Where(row => row.PersonId == user.PersonId)
            .OrderByDescending(row => row.Id).Take(20).Select(ToView).ToListAsync(ct);
        var payments = await (from payment in db.Set<Payment>().AsNoTracking()
                              join row in db.Set<BillingSubscription>() on payment.SubscriptionId equals row.Id
                              where row.PersonId == user.PersonId
                              orderby payment.InvoiceCreatedAtUtc descending, payment.Id descending
                              select new BillingPaymentView(payment.Status, payment.BillingReason, payment.AmountMinor,
                                  payment.Currency, payment.InvoiceCreatedAtUtc, payment.PaidAtUtc, row.PlanInterval))
            .Take(50).ToListAsync(ct);
        var current = await LiveSubscription(user.PersonId).Select(ToView).SingleOrDefaultAsync(ct);
        return View("~/Views/Billing/MySubscription.cshtml", new MySubscriptionViewModel
        {
            Current = current,
            History = history,
            Payments = payments,
            Configured = billing.IsConfigured,
            Notice = notice is not null && Notices.TryGetValue(notice, out var text) ? text : null,
            NoticeIsError = notice is "manage-error" or "unavailable"
        });
    }

    [Authorize]
    [HttpPost("billing/subscription/cancel")]
    public Task<IActionResult> Cancel(CancellationToken ct) => ChangeCancellation(cancel: true, ct);

    [Authorize]
    [HttpPost("billing/subscription/resume")]
    public Task<IActionResult> Resume(CancellationToken ct) => ChangeCancellation(cancel: false, ct);

    /// <summary>Schedules or withdraws cancellation at period end for the signed-in person's own Active subscription.</summary>
    private async Task<IActionResult> ChangeCancellation(bool cancel, CancellationToken ct)
    {
        var user = await CurrentUser();
        if (user is null) return Challenge();
        if (!billing.IsConfigured) return LocalRedirect(SubscriptionPath + "?notice=unavailable");
        var now = PersonalRecords.Now(clock);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        try
        {
            var id = await LiveSubscription(user.PersonId).Select(row => (long?)row.Id).SingleOrDefaultAsync(ct);
            var row = id is null ? null : await StripeBilling.Lock(db, id.Value, ct);
            if (row is not { Status: "Active", StripeSubscriptionId: not null } || row.EndedAtUtc is not null)
                return LocalRedirect(SubscriptionPath);
            if (row.CancelAtPeriodEnd == cancel)
            {
                await transaction.CommitAsync(ct);
                return LocalRedirect(SubscriptionPath);
            }
            // The returned object is Stripe's authoritative state; the webhook that follows confirms the same values.
            var updated = await billing.SetCancelAtPeriodEnd(row.StripeSubscriptionId, cancel, ct);
            if (updated.Id != row.StripeSubscriptionId || updated.CustomerId != row.StripeCustomerId)
                throw new InvalidOperationException("Stripe returned a different subscription.");
            StripeBilling.Apply(row, updated, now);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return LocalRedirect(SubscriptionPath + (cancel ? "?notice=cancel-scheduled" : "?notice=resumed"));
        }
        catch (Exception exception) when (exception is StripeException or InvalidOperationException)
        {
            await transaction.RollbackAsync(CancellationToken.None);
            logger.LogWarning("Could not change subscription cancellation: {Reason}.",
                (exception as StripeException)?.StripeError?.Code ?? exception.GetType().Name);
            return LocalRedirect(SubscriptionPath + "?notice=manage-error");
        }
    }

    private IQueryable<BillingSubscription> LiveSubscription(long personId) =>
        db.Set<BillingSubscription>().Where(row => row.PersonId == personId && StripeBilling.LiveStatuses.Contains(row.Status));

    private async Task<ApplicationUser?> CurrentUser()
    {
        var id = User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value;
        return id is null ? null : await users.FindByIdAsync(id);
    }

    private static bool IsStripeCheckout(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps && uri.Host == "checkout.stripe.com";

    private static string ResultState(BillingSubscriptionView? row) => row?.Status switch
    {
        null => "unknown",
        "Pending" => "confirming",
        "Active" => "active",
        "Incomplete" => "payment-pending",
        "PastDue" or "Unpaid" => "payment-failed",
        "Expired" => "expired",
        _ => "ended"
    };

    private static readonly System.Linq.Expressions.Expression<Func<BillingSubscription, BillingSubscriptionView>> ToView =
        row => new BillingSubscriptionView(row.PlanInterval, row.Status, row.UnitAmountMinor, row.Currency,
            row.CurrentPeriodStartUtc, row.CurrentPeriodEndUtc, row.CancelAtPeriodEnd, row.CancelAtUtc, row.EndedAtUtc, row.CreatedAtUtc);
}
