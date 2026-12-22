using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Stripe;
using BillingSubscription = DeepSprout.Domain.V5.Subscription;

namespace DeepSprout.Web.Controllers;

/// <summary>
/// Receives Stripe Sandbox webhooks. This is the only place where a payment or a subscription
/// becomes Active. Each event is trusted only after its Stripe-Signature is verified, and the
/// subscription, invoice or Checkout Session it names is then read again from Stripe by ID.
/// </summary>
[ApiController]
[AllowAnonymous]
// Stripe cannot send DeepSprout's antiforgery token. The Stripe-Signature check below replaces it for this one action.
[IgnoreAntiforgeryToken]
[Route("api/billing/stripe-webhook")]
public sealed class StripeWebhookController(
    StripeBilling billing, DeepSproutV5DbContext db, TimeProvider clock, ILogger<StripeWebhookController> logger) : ControllerBase
{
    [HttpPost]
    [RequestSizeLimit(256 * 1024)]
    public async Task<IActionResult> Receive(CancellationToken ct)
    {
        if (!billing.CanReceiveWebhooks) return StatusCode(StatusCodes.Status503ServiceUnavailable);

        string json;
        using (var reader = new StreamReader(Request.Body))
            json = await reader.ReadToEndAsync(ct);
        var signature = Request.Headers["Stripe-Signature"].ToString();
        if (string.IsNullOrEmpty(signature))
        {
            logger.LogWarning("Rejected a Stripe webhook without a Stripe-Signature header.");
            return BadRequest();
        }

        Event stripeEvent;
        string objectId;
        try
        {
            // The SDK checks the HMAC signature and rejects deliveries older than five minutes (replay window).
            stripeEvent = EventUtility.ConstructEvent(json, signature, billing.WebhookSecret, throwOnApiVersionMismatch: false);
            using var document = JsonDocument.Parse(json);
            objectId = document.RootElement.GetProperty("data").GetProperty("object").GetProperty("id").GetString() ?? "";
        }
        catch (Exception exception) when (exception is StripeException or JsonException or KeyNotFoundException or InvalidOperationException)
        {
            logger.LogWarning("Rejected a Stripe webhook with an invalid signature or body.");
            return BadRequest();
        }
        if (stripeEvent.Livemode)
        {
            logger.LogWarning("Rejected live-mode Stripe event {EventId}: this demonstration accepts Sandbox events only.", stripeEvent.Id);
            return BadRequest();
        }

        var now = PersonalRecords.Now(clock);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        try
        {
            // UPDLOCK + HOLDLOCK: two deliveries of the same event wait for each other instead of both running.
            var record = await db.Set<WebhookEvent>()
                .FromSqlInterpolated($"SELECT * FROM [billing].[WebhookEvent] WITH (UPDLOCK, HOLDLOCK) WHERE [StripeEventId] = {stripeEvent.Id}")
                .SingleOrDefaultAsync(ct);
            if (record is { Status: "Processed" or "Ignored" })
            {
                // Already handled: a repeated delivery changes nothing.
                record.DeliveryCount++;
                record.ReceivedAtUtc = now;
                await db.SaveChangesAsync(ct);
                await transaction.CommitAsync(ct);
                return Ok();
            }
            if (record is null)
            {
                record = new WebhookEvent
                {
                    StripeEventId = stripeEvent.Id, EventType = Truncate(stripeEvent.Type, 100)!,
                    StripeCreatedAtUtc = stripeEvent.Created, Status = "Received", DeliveryCount = 1,
                    ReceivedAtUtc = now, CreatedAtUtc = now
                };
                db.Add(record);
            }
            else
            {
                record.DeliveryCount++;
                record.ReceivedAtUtc = now;
            }

            string? ignoredBecause;
            try
            {
                ignoredBecause = await Handle(stripeEvent.Type, objectId, now, ct);
            }
            catch (StripeException exception) when (exception.HttpStatusCode == System.Net.HttpStatusCode.NotFound)
            {
                // The named object does not exist in this Stripe Sandbox (for example another account's id): nothing to grant.
                foreach (var entry in db.ChangeTracker.Entries().Where(entry => entry.Entity is not WebhookEvent).ToList())
                    entry.State = EntityState.Detached;
                ignoredBecause = "UnknownStripeObject";
            }
            record.Status = ignoredBecause is null ? "Processed" : "Ignored";
            record.ErrorCategory = ignoredBecause;
            record.ProcessedAtUtc = now;
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return Ok();
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            await transaction.RollbackAsync(CancellationToken.None);
            var category = exception switch
            {
                StripeException => "StripeApiError",
                DbUpdateException => "DatabaseError",
                _ => "ProcessingError"
            };
            logger.LogError("Stripe webhook {EventId} ({EventType}) failed: {Category}. Stripe will retry it.",
                stripeEvent.Id, stripeEvent.Type, category);
            await RecordFailure(stripeEvent, category, now);
            // A non-2xx answer makes Stripe deliver the event again later.
            return StatusCode(StatusCodes.Status500InternalServerError);
        }
    }

    /// <summary>Handles one event. Returns null when processed, or a short reason when it is safely ignored.</summary>
    private async Task<string?> Handle(string type, string objectId, DateTime now, CancellationToken ct)
    {
        switch (type)
        {
            case EventTypes.CheckoutSessionCompleted:
            case EventTypes.CheckoutSessionExpired:
            {
                var session = await billing.GetCheckoutSession(objectId, ct);
                var rowId = await db.Set<BillingSubscription>().Where(row => row.StripeCheckoutSessionId == session.Id)
                    .Select(row => (long?)row.Id).SingleOrDefaultAsync(ct);
                if (rowId is null) return "UnknownCheckout";
                var row = (await StripeBilling.Lock(db, rowId.Value, ct))!;
                if (row.StripeCustomerId != session.CustomerId) return "CustomerMismatch";
                if (session.Status == "expired")
                {
                    if (row.Status == "Pending")
                    {
                        row.Status = "Expired";
                        row.UpdatedAtUtc = now;
                    }
                    return null;
                }
                if (session.Status != "complete" || string.IsNullOrEmpty(session.SubscriptionId)) return null;
                return (await Sync(session.SubscriptionId, now, ct, linkTo: row)).Ignored;
            }
            case EventTypes.CustomerSubscriptionCreated:
            case EventTypes.CustomerSubscriptionUpdated:
            case EventTypes.CustomerSubscriptionDeleted:
                return (await Sync(objectId, now, ct)).Ignored;
            case EventTypes.InvoicePaid:
            case EventTypes.InvoicePaymentFailed:
                return await RecordInvoice(type, objectId, now, ct);
            default:
                return "UnhandledEventType";
        }
    }

    /// <summary>
    /// Reads the subscription from Stripe and copies its current state into the matching row.
    /// The first time a subscription appears it is linked to the Pending row that created its Checkout
    /// (by that Checkout, or by the subscription id DeepSprout wrote into Stripe metadata) and only when
    /// the Stripe Customer matches. An unknown customer or subscription never grants Plus.
    /// </summary>
    private async Task<(BillingSubscription? Row, string? Ignored)> Sync(string stripeSubscriptionId, DateTime now, CancellationToken ct, BillingSubscription? linkTo = null)
    {
        var rowId = linkTo?.Id ?? await db.Set<BillingSubscription>().Where(row => row.StripeSubscriptionId == stripeSubscriptionId)
            .Select(row => (long?)row.Id).SingleOrDefaultAsync(ct);
        if (rowId is null)
        {
            var first = await billing.GetSubscription(stripeSubscriptionId, ct);
            if (!first.Metadata.TryGetValue("deepsprout_subscription_id", out var text) || !long.TryParse(text, out var id))
                return (null, "UnknownSubscription");
            rowId = id;
        }

        // Lock first, then read Stripe: whichever event runs second sees Stripe's newer state.
        var row = await StripeBilling.Lock(db, rowId.Value, ct);
        if (row is null) return (null, "UnknownSubscription");
        var subscription = await billing.GetSubscription(stripeSubscriptionId, ct);
        if (subscription.Livemode || row.StripeCustomerId != subscription.CustomerId) return (null, "CustomerMismatch");
        if (row.StripeSubscriptionId is null)
        {
            if (!subscription.Metadata.TryGetValue("deepsprout_subscription_id", out var text) || text != row.Id.ToString())
                return (null, "UnknownSubscription");
            // A Stripe Customer belongs to one owner: a person's own plan, or one organization.
            if (await db.Set<BillingSubscription>().AnyAsync(other => other.StripeCustomerId == row.StripeCustomerId &&
                    (row.OrganizationId == null ? other.OrganizationId != null || other.PersonId != row.PersonId
                                                : other.OrganizationId != row.OrganizationId), ct))
                return (null, "CustomerMismatch");
            row.StripeSubscriptionId = subscription.Id;
        }
        else if (row.StripeSubscriptionId != subscription.Id) return (null, "UnknownSubscription");

        if (subscription.Items?.Data?.FirstOrDefault()?.Price?.Currency is { } currency && currency != "usd") return (null, "UnsupportedCurrency");
        // A Plus row can never become Growth (or the reverse) through a price changed outside DeepSprout.
        if (subscription.Items?.Data?.FirstOrDefault()?.Price?.Id is { } priceId && billing.PlanOfPrice(priceId) != row.PlanCode)
            return (null, "PlanMismatch");
        StripeBilling.Apply(row, subscription, now);
        return (row, null);
    }

    /// <summary>
    /// One Stripe invoice is one billing.Payment row (unique StripeInvoiceId), whichever events describe it.
    /// Paid is final: a late payment_failed event cannot turn a paid invoice back into a failure.
    /// </summary>
    private async Task<string?> RecordInvoice(string type, string invoiceId, DateTime now, CancellationToken ct)
    {
        var invoice = await billing.GetInvoice(invoiceId, ct);
        var stripeSubscriptionId = invoice.Parent?.SubscriptionDetails?.SubscriptionId;
        if (invoice.Livemode || string.IsNullOrEmpty(stripeSubscriptionId)) return "NotASubscriptionInvoice";
        if (invoice.Currency != "usd") return "UnsupportedCurrency";
        var (row, ignored) = await Sync(stripeSubscriptionId, now, ct);
        if (row is null) return ignored;
        if (row.StripeCustomerId != invoice.CustomerId) return "CustomerMismatch";

        var payment = await db.Set<Payment>().SingleOrDefaultAsync(item => item.StripeInvoiceId == invoice.Id, ct);
        if (payment is { Status: "Paid" }) return null;
        var paid = invoice.Status == "paid";
        if (!paid && type != EventTypes.InvoicePaymentFailed) return "InvoiceNotPaid";
        if (payment is null)
        {
            payment = new Payment { SubscriptionId = row.Id, Provider = SubscriptionPlans.Stripe, StripeInvoiceId = invoice.Id, CreatedAtUtc = now };
            db.Add(payment);
        }
        else if (payment.SubscriptionId != row.Id) return "CustomerMismatch";

        payment.Status = paid ? "Paid" : "Failed";
        payment.AmountMinor = (int)Math.Clamp(paid ? invoice.AmountPaid : invoice.AmountDue, 0, int.MaxValue);
        payment.Currency = "USD";
        payment.BillingReason = Truncate(invoice.BillingReason, 40);
        payment.InvoiceCreatedAtUtc = invoice.Created;
        payment.PaidAtUtc = paid ? invoice.StatusTransitions?.PaidAt ?? now : null;
        payment.StripePaymentIntentId = invoice.Payments?.Data?
            .Where(item => item.Status == "paid").Select(item => item.Payment?.PaymentIntentId)
            .FirstOrDefault(id => !string.IsNullOrEmpty(id)) ?? payment.StripePaymentIntentId;
        return null;
    }

    /// <summary>Keeps a failed event visible (Status Failed) outside the rolled-back transaction. Stripe retries it.</summary>
    private async Task RecordFailure(Event stripeEvent, string category, DateTime now)
    {
        try
        {
            db.ChangeTracker.Clear();
            var record = await db.Set<WebhookEvent>().SingleOrDefaultAsync(item => item.StripeEventId == stripeEvent.Id);
            if (record is { Status: "Processed" or "Ignored" }) return;
            if (record is null)
            {
                db.Add(new WebhookEvent
                {
                    StripeEventId = stripeEvent.Id, EventType = Truncate(stripeEvent.Type, 100)!, StripeCreatedAtUtc = stripeEvent.Created,
                    Status = "Failed", DeliveryCount = 1, ReceivedAtUtc = now, ErrorCategory = category, CreatedAtUtc = now
                });
            }
            else
            {
                record.Status = "Failed";
                record.DeliveryCount++;
                record.ReceivedAtUtc = now;
                record.ErrorCategory = category;
            }
            await db.SaveChangesAsync();
        }
        catch (DbUpdateException)
        {
            logger.LogError("Could not record the failure of Stripe webhook {EventId}.", stripeEvent.Id);
        }
    }

    private static string? Truncate(string? value, int length) =>
        value is null || value.Length <= length ? value : value[..length];
}
