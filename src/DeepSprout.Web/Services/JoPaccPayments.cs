using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;
using BillingSubscription = DeepSprout.Domain.V5.Subscription;

namespace DeepSprout.Web.Services;

/// <summary>
/// JoPACC/CliQ payments for Plus and Growth: manual renewal, one payment per period.
///
/// 1. Start: the attempt (billing.Payment, Pending, new IdempotencyKey) is saved BEFORE JoPACC is called, so a
///    double click or a retry finds the same attempt instead of creating a second payment.
/// 2. JoPACC initiation, then the documented confirmation step. Their "Accepted" answers are stored, never trusted.
/// 3. Verify: the server asks JoPACC for the status by messageId and checks amount, currency and instruction.
///    Only a result listed in JoPacc:SettledResults marks the payment Paid and activates the subscription.
/// 4. Nothing final in time → Expired. The payer can cancel a pending attempt → Cancelled.
/// </summary>
public sealed class JoPaccPayments(DeepSproutV5DbContext db, JoPaccClient jopacc, ILogger<JoPaccPayments> logger)
{
    public sealed record StartResult(Payment? Payment, string? Error);

    /// <summary>Creates (or reuses) the pending attempt for an owner. Call inside a transaction holding the owner's lock.</summary>
    public async Task<StartResult> CreateAttempt(long payerId, long? organizationId, string planCode, string interval, DateTime now, CancellationToken ct)
    {
        await ExpireLapsed(payerId, organizationId, now, ct);
        var live = await Live(payerId, organizationId).SingleOrDefaultAsync(ct);
        var price = jopacc.PriceFils(planCode, interval);

        if (live is { Provider: SubscriptionPlans.Stripe })
            return new StartResult(null, live.Status == "Pending" ? "pending-other" : "already");

        if (live is { Status: "Pending" })
        {
            var pending = await db.Set<Payment>().SingleOrDefaultAsync(row => row.SubscriptionId == live.Id && row.Status == "Pending", ct);
            // Same choice again (double click, second tab): the same attempt.
            if (pending is not null && live.PlanCode == planCode && live.PlanInterval == interval) return new StartResult(pending, null);
            if (pending is not null) Close(pending, "Cancelled", now);
            live.Status = "Expired";
            live.EndedAtUtc = now;
            live.UpdatedAtUtc = now;
            await db.SaveChangesAsync(ct);
            live = null;
        }

        BillingSubscription subscription;
        string reason;
        if (live is { Status: "Active" })
        {
            // Manual renewal of the current JoPACC period. The interval stays the subscription's own.
            if (live.PlanCode != planCode) return new StartResult(null, "already");
            var open = await db.Set<Payment>().SingleOrDefaultAsync(row => row.SubscriptionId == live.Id && row.Status == "Pending", ct);
            if (open is not null) return new StartResult(open, null);
            subscription = live;
            price = jopacc.PriceFils(planCode, live.PlanInterval);
            reason = "manual_renewal";
        }
        else if (live is not null)
        {
            return new StartResult(null, "already");
        }
        else
        {
            subscription = new BillingSubscription
            {
                PersonId = payerId, OrganizationId = organizationId, PlanCode = planCode, PlanInterval = interval,
                Provider = SubscriptionPlans.JoPacc, Status = "Pending", Currency = "JOD", UnitAmountMinor = price,
                CreatedAtUtc = now, UpdatedAtUtc = now
            };
            db.Add(subscription);
            await db.SaveChangesAsync(ct);
            reason = "manual_first";
        }

        var payment = new Payment
        {
            SubscriptionId = subscription.Id, Provider = SubscriptionPlans.JoPacc, IdempotencyKey = Guid.NewGuid(),
            Status = "Pending", BillingReason = reason, AmountMinor = price, Currency = "JOD",
            InvoiceCreatedAtUtc = now, ExpiresAtUtc = now.AddMinutes(jopacc.PendingMinutes), CreatedAtUtc = now
        };
        db.Add(payment);
        await db.SaveChangesAsync(ct);
        return new StartResult(payment, null);
    }

    /// <summary>
    /// Sends the stored attempt to JoPACC (initiation + confirmation) if that has not happened yet.
    /// Runs after the attempt is committed; JoPACC's identifiers are saved as soon as they arrive.
    /// </summary>
    public async Task<string?> Submit(long paymentId, DateTime now, CancellationToken ct)
    {
        var payment = await LockPayment(paymentId, ct);
        if (payment is not { Status: "Pending", IdempotencyKey: { } key }) return null;
        if (payment.ProviderMessageId is not null && payment.ProviderConfirmationId is not null) return null;
        var subscription = await db.Set<BillingSubscription>().SingleAsync(row => row.Id == payment.SubscriptionId, ct);
        try
        {
            if (payment.ProviderMessageId is null)
            {
                var initiation = await jopacc.Initiate(key, payment.AmountMinor, "DS-" + key.ToString("N")[..28],
                    $"DeepSprout {SubscriptionPlans.PlanName(subscription.PlanCode)} {subscription.PlanInterval} (Sandbox)", ct);
                payment.ProviderMessageId = initiation.MessageId;
                payment.ProviderInstructionId = initiation.InstructionId;
                payment.ProviderResult = JoPaccClient.Short(initiation.Result, 40);
                payment.LastCheckedAtUtc = now;
                await db.SaveChangesAsync(ct);
            }
            if (payment.ProviderInstructionId is not null && payment.ProviderConfirmationId is null)
            {
                var confirmation = await jopacc.Confirm(key, payment.ProviderInstructionId, payment.AmountMinor, ct);
                payment.ProviderConfirmationId = confirmation.ConfirmationId;
                payment.ProviderResult = JoPaccClient.Short(confirmation.Result, 40);
                payment.LastCheckedAtUtc = now;
                await db.SaveChangesAsync(ct);
            }
            return null;
        }
        catch (Exception error) when (error is JoPaccException or HttpRequestException or TaskCanceledException or InvalidOperationException)
        {
            logger.LogWarning("JoPACC submission for payment {PaymentId} did not complete: {Reason}", payment.Id, error.GetType().Name);
            return "JoPACC could not be reached. Nothing was paid. You can try again or cancel.";
        }
    }

    /// <summary>
    /// Server-side verification. Reads the status from JoPACC and applies it to the payment and subscription.
    /// Caller holds a transaction. Returns the payment's status afterwards.
    /// </summary>
    public async Task<string> Verify(long paymentId, DateTime now, CancellationToken ct)
    {
        var payment = await LockPayment(paymentId, ct);
        if (payment is null) return "Unknown";
        if (payment.Status != "Pending") return payment.Status;
        var subscription = await LockSubscription(payment.SubscriptionId, ct);

        if (payment.ProviderMessageId is not null)
        {
            JoPaccClient.Status? status = null;
            try
            {
                status = await jopacc.GetStatus(payment.ProviderMessageId, ct);
            }
            catch (Exception error) when (error is JoPaccException or HttpRequestException or TaskCanceledException or InvalidOperationException)
            {
                logger.LogWarning("JoPACC status check for payment {PaymentId} failed: {Reason}", payment.Id, error.GetType().Name);
            }
            payment.LastCheckedAtUtc = now;
            if (status is not null)
            {
                var result = status.InstructionResult ?? status.Result;
                payment.ProviderResult = JoPaccClient.Short(result, 40);
                // Integrity: the payment JoPACC describes must be exactly the one DeepSprout started.
                var matches = status.Currency == "JOD" && status.Amount == payment.AmountMinor / 1000m &&
                    (payment.ProviderInstructionId is null || status.InstructionId == payment.ProviderInstructionId);
                if (matches && jopacc.SettledResults.Contains(result, StringComparer.OrdinalIgnoreCase) &&
                    jopacc.SettledResults.Contains(status.Result, StringComparer.OrdinalIgnoreCase))
                {
                    Activate(payment, subscription, now);
                    await db.SaveChangesAsync(ct);
                    return payment.Status;
                }
                if (jopacc.FailedResults.Contains(result, StringComparer.OrdinalIgnoreCase) ||
                    jopacc.FailedResults.Contains(status.Result, StringComparer.OrdinalIgnoreCase))
                {
                    Close(payment, "Failed", now);
                    EndIfPending(subscription, now);
                    await db.SaveChangesAsync(ct);
                    return payment.Status;
                }
                if (!matches) logger.LogWarning("JoPACC status for payment {PaymentId} does not match the stored attempt.", payment.Id);
            }
        }
        if (payment.ExpiresAtUtc <= now)
        {
            Close(payment, "Expired", now);
            EndIfPending(subscription, now);
        }
        await db.SaveChangesAsync(ct);
        return payment.Status;
    }

    /// <summary>The payer abandons a pending attempt. JoPACC documents no cancel call, so it is closed locally.</summary>
    public async Task<bool> Cancel(long paymentId, DateTime now, CancellationToken ct)
    {
        var payment = await LockPayment(paymentId, ct);
        if (payment is not { Status: "Pending" }) return false;
        var subscription = await LockSubscription(payment.SubscriptionId, ct);
        Close(payment, "Cancelled", now);
        EndIfPending(subscription, now);
        await db.SaveChangesAsync(ct);
        return true;
    }

    /// <summary>JoPACC periods are prepaid: an Active JoPACC subscription whose period has ended becomes Expired.</summary>
    public async Task ExpireLapsed(long payerId, long? organizationId, DateTime now, CancellationToken ct)
    {
        var lapsed = await Live(payerId, organizationId)
            .Where(row => row.Provider == SubscriptionPlans.JoPacc && row.Status == "Active" && row.CurrentPeriodEndUtc <= now)
            .ToListAsync(ct);
        foreach (var row in lapsed)
        {
            row.Status = "Expired";
            row.EndedAtUtc = row.CurrentPeriodEndUtc;
            row.UpdatedAtUtc = now;
            var open = await db.Set<Payment>().Where(payment => payment.SubscriptionId == row.Id && payment.Status == "Pending").ToListAsync(ct);
            foreach (var payment in open) Close(payment, "Expired", now);
        }
        if (lapsed.Count > 0) await db.SaveChangesAsync(ct);
    }

    private IQueryable<BillingSubscription> Live(long payerId, long? organizationId) => organizationId is long org
        ? db.Set<BillingSubscription>().Where(row => row.OrganizationId == org && StripeBilling.LiveStatuses.Contains(row.Status))
        : db.Set<BillingSubscription>().Where(row => row.PersonId == payerId && row.OrganizationId == null && StripeBilling.LiveStatuses.Contains(row.Status));

    private static void Activate(Payment payment, BillingSubscription subscription, DateTime now)
    {
        payment.Status = "Paid";
        payment.PaidAtUtc = now;
        payment.ExpiresAtUtc = null;
        // A renewal paid early starts when the current period ends, so no paid day is lost.
        var renewal = subscription.Status == "Active" && subscription.CurrentPeriodEndUtc > now;
        var start = renewal ? subscription.CurrentPeriodEndUtc!.Value : now;
        if (!renewal) subscription.CurrentPeriodStartUtc = start;
        subscription.Status = "Active";
        subscription.CurrentPeriodEndUtc = subscription.PlanInterval == SubscriptionPlans.Annual ? start.AddYears(1) : start.AddMonths(1);
        subscription.EndedAtUtc = null;
        subscription.UpdatedAtUtc = now;
    }

    private static void Close(Payment payment, string status, DateTime now)
    {
        payment.Status = status;
        payment.ExpiresAtUtc = null;
        payment.LastCheckedAtUtc = now;
    }

    private static void EndIfPending(BillingSubscription subscription, DateTime now)
    {
        // A failed renewal leaves the paid period untouched; only a subscription that never became Active ends.
        if (subscription.Status != "Pending") return;
        subscription.Status = "Expired";
        subscription.EndedAtUtc = now;
        subscription.UpdatedAtUtc = now;
    }

    private Task<Payment?> LockPayment(long id, CancellationToken ct) =>
        db.Set<Payment>().FromSqlInterpolated($"SELECT * FROM [billing].[Payment] WITH (UPDLOCK) WHERE [Id] = {id}").SingleOrDefaultAsync(ct);

    private async Task<BillingSubscription> LockSubscription(long id, CancellationToken ct) => (await StripeBilling.Lock(db, id, ct))!;
}
