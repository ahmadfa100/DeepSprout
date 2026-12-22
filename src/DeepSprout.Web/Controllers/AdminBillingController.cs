using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using BillingSubscription = DeepSprout.Domain.V5.Subscription;

namespace DeepSprout.Web.Controllers;

/// <summary>
/// Stripe Sandbox — Demo Financial Data for the Platform Admin workspace.
/// Every figure is read from the three billing tables. Collected = verified Paid invoices only;
/// MRR is an estimate from Active subscriptions (annual price ÷ 12), not money received.
/// </summary>
[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/admin/billing")]
public sealed class AdminBillingController(DeepSproutV5DbContext db, StripeBilling billing, TimeProvider clock) : ControllerBase
{
    private const int PageSize = 20;

    [HttpGet]
    public async Task<IActionResult> Overview([FromQuery] int page = 1, CancellationToken ct = default)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        if (page is < 1 or > 10000) return BadRequest("Choose a valid page.");

        var subscriptions = db.Set<BillingSubscription>().AsNoTracking();
        var active = subscriptions.Where(row => row.Status == "Active");
        // USD (Stripe) and JOD (JoPACC) amounts are never added together.
        var activeUsd = active.Where(row => row.Currency == "USD");
        var monthlyActive = await active.CountAsync(row => row.PlanInterval == StripeBilling.Monthly, ct);
        var annualActive = await active.CountAsync(row => row.PlanInterval == StripeBilling.Annual, ct);
        var monthlyAmounts = await activeUsd.Where(row => row.PlanInterval == StripeBilling.Monthly).SumAsync(row => (long)row.UnitAmountMinor, ct);
        var annualAmounts = await activeUsd.Where(row => row.PlanInterval == StripeBilling.Annual).SumAsync(row => (long)row.UnitAmountMinor, ct);
        var paid = db.Set<Payment>().AsNoTracking().Where(row => row.Status == "Paid" && row.Currency == "USD");

        var metrics = new
        {
            activeSubscriptions = monthlyActive + annualActive,
            monthlyActive,
            annualActive,
            cancelScheduled = await active.CountAsync(row => row.CancelAtPeriodEnd, ct),
            pastDueOrUnpaid = await subscriptions.CountAsync(row => row.Status == "PastDue" || row.Status == "Unpaid", ct),
            awaitingPayment = await subscriptions.CountAsync(row => row.Status == "Pending" || row.Status == "Incomplete", ct),
            endedSubscriptions = await subscriptions.CountAsync(row => row.Status == "Cancelled", ct),
            successfulPayments = await paid.CountAsync(ct),
            failedPayments = await db.Set<Payment>().CountAsync(row => row.Status == "Failed", ct),
            grossCollectedMinor = await paid.SumAsync(row => (long)row.AmountMinor, ct),
            // Monthly recurring revenue estimate in cents: monthly prices + annual prices / 12, rounded to the cent.
            mrrEstimateMinor = (long)Math.Round(monthlyAmounts + annualAmounts / 12m, MidpointRounding.AwayFromZero),
            currency = "USD",
            organizationActive = await active.CountAsync(row => row.OrganizationId != null, ct),
            jopaccActive = await active.CountAsync(row => row.Provider == SubscriptionPlans.JoPacc, ct),
            jopaccPending = await db.Set<Payment>().CountAsync(row => row.Provider == SubscriptionPlans.JoPacc && row.Status == "Pending", ct),
            jopaccCollectedFils = await db.Set<Payment>().Where(row => row.Status == "Paid" && row.Currency == "JOD").SumAsync(row => (long)row.AmountMinor, ct)
        };

        var payments = await (from payment in db.Set<Payment>().AsNoTracking()
                              join row in subscriptions on payment.SubscriptionId equals row.Id
                              join person in db.Set<Person>() on row.PersonId equals person.Id
                              orderby payment.InvoiceCreatedAtUtc descending, payment.Id descending
                              select new
                              {
                                  person = person.DisplayName, accountId = person.PublicId, plan = row.PlanInterval,
                                  planCode = row.PlanCode, payment.Provider, payment.Status, payment.BillingReason, payment.AmountMinor, payment.Currency,
                                  invoiceCreatedAtUtc = payment.InvoiceCreatedAtUtc, payment.PaidAtUtc
                              }).Skip((page - 1) * PageSize).Take(PageSize + 1).ToListAsync(ct);

        var recentSubscriptions = await (from row in subscriptions
                                         join person in db.Set<Person>() on row.PersonId equals person.Id
                                         orderby row.UpdatedAtUtc descending, row.Id descending
                                         select new
                                         {
                                             person = person.DisplayName, accountId = person.PublicId, plan = row.PlanInterval,
                                             planCode = row.PlanCode, row.Provider, row.Currency, row.Status, row.UnitAmountMinor, row.CancelAtPeriodEnd, row.CurrentPeriodEndUtc,
                                             row.CancelAtUtc, row.EndedAtUtc, row.CreatedAtUtc, row.UpdatedAtUtc
                                         }).Take(PageSize).ToListAsync(ct);

        var events = db.Set<WebhookEvent>().AsNoTracking();
        var webhooks = new
        {
            processed = await events.CountAsync(row => row.Status == "Processed", ct),
            ignored = await events.CountAsync(row => row.Status == "Ignored", ct),
            failed = await events.CountAsync(row => row.Status == "Failed" || row.Status == "Received", ct),
            repeatedDeliveries = await events.SumAsync(row => (long)row.DeliveryCount - 1, ct),
            recentProblems = await events.Where(row => row.Status != "Processed").OrderByDescending(row => row.ReceivedAtUtc)
                .Take(10).Select(row => new { row.EventType, row.Status, row.ErrorCategory, row.ReceivedAtUtc, row.DeliveryCount })
                .ToListAsync(ct)
        };

        return Ok(new
        {
            label = "Stripe Sandbox — Demo Financial Data",
            configured = billing.IsConfigured,
            webhookConfigured = billing.CanReceiveWebhooks,
            asOfUtc = PersonalRecords.Now(clock),
            metrics,
            payments = payments.Take(PageSize),
            hasMorePayments = payments.Count > PageSize,
            subscriptions = recentSubscriptions,
            webhooks
        });
    }
}
