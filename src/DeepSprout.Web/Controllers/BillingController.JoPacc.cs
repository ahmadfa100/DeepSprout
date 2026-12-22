using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using BillingSubscription = DeepSprout.Domain.V5.Subscription;

namespace DeepSprout.Web.Controllers;

/// <summary>
/// CliQ payments through JoPACC Sandbox. The payment page shows exactly what the server verified; reaching it,
/// or JoPACC answering "Accepted", never activates a plan.
/// </summary>
public sealed partial class BillingController
{
    private async Task<IActionResult> StartJoPacc(ApplicationUser user, Organization? org, string planCode, string planInterval, string review, CancellationToken ct)
    {
        var now = PersonalRecords.Now(clock);
        Payment? payment;
        await using (var transaction = await db.Database.BeginTransactionAsync(ct))
        {
            var person = await LockOwner(user.PersonId, org?.Id, ct);
            if (person is not { Status: "Active" }) return Forbid();
            // An unfinished card Checkout for this owner is closed in Stripe first, so it can never be paid as well.
            var stripePending = await Live(person.Id, org?.Id)
                .SingleOrDefaultAsync(row => row.Provider == SubscriptionPlans.Stripe && row.Status == "Pending", ct);
            if (stripePending is { StripeCheckoutSessionId: not null })
            {
                try
                {
                    var session = await billing.GetCheckoutSession(stripePending.StripeCheckoutSessionId, ct);
                    if (session.Status == "complete")
                    {
                        await transaction.CommitAsync(ct);
                        return LocalRedirect("/billing/checkout/return?session_id=" + Uri.EscapeDataString(session.Id));
                    }
                    if (session.Status == "open") await billing.ExpireCheckoutSession(session.Id, ct);
                }
                catch (Exception stripeError) when (stripeError is Stripe.StripeException or InvalidOperationException)
                {
                    await transaction.RollbackAsync(CancellationToken.None);
                    return LocalRedirect(review + "&notice=pending-other");
                }
                stripePending.Status = "Expired";
                stripePending.UpdatedAtUtc = now;
                await db.SaveChangesAsync(ct);
            }

            var result = await jopaccPayments.CreateAttempt(person.Id, org?.Id, planCode, planInterval, now, ct);
            if (result.Error is { } error)
            {
                await transaction.CommitAsync(ct);
                return LocalRedirect(error == "already" ? SubscriptionPath + "?notice=already" : review + "&notice=" + error);
            }
            payment = result.Payment!;
            await transaction.CommitAsync(ct);
        }
        // The attempt and its idempotency key are committed. Now JoPACC is called (initiation + confirmation).
        await Submit(payment.Id, ct);
        return LocalRedirect(PaymentPath(payment.IdempotencyKey!.Value));
    }

    [Authorize]
    [HttpGet("billing/payment/{reference:guid}")]
    public async Task<IActionResult> PaymentStatus(Guid reference, CancellationToken ct)
    {
        var owned = await OwnedPayment(reference, ct);
        if (owned is null) return NotFound();
        var (payment, subscription) = owned.Value;
        var organizationName = subscription.OrganizationId is long org
            ? await db.Set<Organization>().Where(row => row.Id == org).Select(row => row.Name).SingleAsync(ct) : null;
        return View("~/Views/Billing/Payment.cshtml", new JoPaccPaymentViewModel
        {
            Reference = reference,
            Status = payment.Status,
            PlanName = SubscriptionPlans.PlanName(subscription.PlanCode),
            Annual = subscription.PlanInterval == SubscriptionPlans.Annual,
            AmountText = SubscriptionPlans.Money(payment.AmountMinor, payment.Currency),
            OrganizationName = organizationName,
            ProviderResult = payment.ProviderResult,
            // Only the last characters are shown, enough to quote to support; the full id stays on the server.
            ReferenceShort = payment.ProviderMessageId is { Length: > 8 } id ? "…" + id[^8..] : payment.ProviderMessageId,
            Submitted = payment.ProviderMessageId is not null,
            Renewal = payment.BillingReason == "manual_renewal",
            CreatedAtUtc = payment.InvoiceCreatedAtUtc,
            ExpiresAtUtc = payment.ExpiresAtUtc,
            LastCheckedAtUtc = payment.LastCheckedAtUtc,
            PeriodEndUtc = subscription.CurrentPeriodEndUtc,
            SubmitError = payment.Status == "Pending" && payment.ProviderMessageId is null
                ? "JoPACC has not received this payment yet. Nothing was paid." : null
        });
    }

    /// <summary>Server-side status check with JoPACC (the page polls this). Returns the verified status only.</summary>
    [Authorize]
    [HttpPost("billing/payment/{reference:guid}/verify")]
    [EnableRateLimiting("billing-verify")]
    public async Task<IActionResult> VerifyPayment(Guid reference, CancellationToken ct)
    {
        var owned = await OwnedPayment(reference, ct);
        if (owned is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        string status;
        await using (var transaction = await db.Database.BeginTransactionAsync(ct))
        {
            status = await jopaccPayments.Verify(owned.Value.Payment.Id, now, ct);
            await transaction.CommitAsync(ct);
        }
        return Request.Headers.Accept.ToString().Contains("application/json")
            ? Json(new { status = status.ToLowerInvariant() })
            : LocalRedirect(PaymentPath(reference));
    }

    [Authorize]
    [HttpPost("billing/payment/{reference:guid}/retry")]
    [EnableRateLimiting("billing-checkout")]
    public async Task<IActionResult> RetryPayment(Guid reference, CancellationToken ct)
    {
        var owned = await OwnedPayment(reference, ct);
        if (owned is null) return NotFound();
        await Submit(owned.Value.Payment.Id, ct);
        return LocalRedirect(PaymentPath(reference));
    }

    [Authorize]
    [HttpPost("billing/payment/{reference:guid}/cancel")]
    public async Task<IActionResult> CancelPayment(Guid reference, CancellationToken ct)
    {
        var owned = await OwnedPayment(reference, ct);
        if (owned is null) return NotFound();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var cancelled = await jopaccPayments.Cancel(owned.Value.Payment.Id, PersonalRecords.Now(clock), ct);
        await transaction.CommitAsync(ct);
        return cancelled ? LocalRedirect(SubscriptionPath + "?notice=payment-cancelled") : LocalRedirect(PaymentPath(reference));
    }

    private async Task Submit(long paymentId, CancellationToken ct)
    {
        // The payment row stays locked while JoPACC is called, so two submits of the same attempt run one after the other.
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await jopaccPayments.Submit(paymentId, PersonalRecords.Now(clock), ct);
        await transaction.CommitAsync(ct);
    }

    /// <summary>
    /// The payment behind a reference, only when the signed-in person may see it: they started it for themselves,
    /// or it belongs to an organization they represent. Anything else is "not found".
    /// </summary>
    private async Task<(Payment Payment, BillingSubscription Subscription)?> OwnedPayment(Guid reference, CancellationToken ct)
    {
        var user = await CurrentUser();
        if (user is null) return null;
        var row = await (from payment in db.Set<Payment>().AsNoTracking()
                         join subscription in db.Set<BillingSubscription>().AsNoTracking() on payment.SubscriptionId equals subscription.Id
                         where payment.Provider == SubscriptionPlans.JoPacc && payment.IdempotencyKey == reference
                         select new { payment, subscription }).SingleOrDefaultAsync(ct);
        if (row is null) return null;
        var allowed = row.subscription.OrganizationId is long org
            ? await InstitutionAccess.VerifiedInstitutions(db, user.PersonId).AnyAsync(item => item.Id == org, ct)
            : row.subscription.PersonId == user.PersonId;
        return allowed ? (row.payment, row.subscription) : null;
    }

    private static string PaymentPath(Guid reference) => "/billing/payment/" + reference;
}
