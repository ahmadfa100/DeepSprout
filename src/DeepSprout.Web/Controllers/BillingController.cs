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
/// Pricing, checkout and My Subscription for DeepSprout Plus (a person) and Organization Growth (an organization),
/// paid by card through Stripe Sandbox or by CliQ through JoPACC Sandbox.
///
/// Rules every action follows:
/// - The payer is the signed-in person; an organization is accepted only if that person represents it (verified).
/// - The browser sends only a plan, an interval, a payment method and an organization reference. Prices are
///   always calculated here; any price, amount, currency, status or provider id in the form is ignored.
/// - Nothing here makes a Stripe subscription Active (only the signed webhook does), and a JoPACC payment becomes
///   Paid only after a server-side status check returns a configured final result (JoPaccPayments.Verify).
/// </summary>
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed partial class BillingController(
    DeepSproutV5DbContext db, StripeBilling billing, JoPaccClient jopacc, JoPaccPayments jopaccPayments, Entitlements entitlements,
    UserManager<ApplicationUser> users, TimeProvider clock, ILogger<BillingController> logger) : Controller
{
    internal const string PricingPath = "/pricing";
    private const string SubscriptionPath = "/billing/subscription";

    private static readonly Dictionary<string, string> Notices = new()
    {
        ["cancelled"] = "Checkout was cancelled. No payment was taken and no subscription was started.",
        ["unavailable"] = "This payment method is unavailable right now. Nothing was charged.",
        ["error"] = "The payment provider could not start checkout. Nothing was charged. Please try again.",
        ["individual"] = "DeepSprout Plus is available to Individual accounts.",
        ["representative"] = "Organization plans are managed by a verified Institution Representative.",
        ["already"] = "This plan is already active. Manage it here instead of starting a second subscription.",
        ["pending-other"] = "Another checkout is still open for this plan. Finish or cancel it first.",
        ["cancel-scheduled"] = "Cancellation is scheduled. The plan stays active until the end of the paid period.",
        ["resumed"] = "Your subscription will renew as usual.",
        ["manage-error"] = "Stripe could not update the subscription. Nothing changed. Please try again.",
        ["payment-cancelled"] = "The CliQ payment was cancelled. Nothing was charged."
    };

    private static readonly string[] ErrorNotices = ["unavailable", "error", "manage-error", "pending-other"];

    // ---- Pricing ----------------------------------------------------------------------------------

    // GET /pricing (mapped in Program.cs)
    [HttpGet]
    public async Task<IActionResult> Pricing(string? @for, string? interval, string? notice, CancellationToken ct)
    {
        var user = User.Identity?.IsAuthenticated == true ? await CurrentUser() : null;
        var individual = User.HasClaim(PersonalRecords.IndividualClaim, "true");
        BillingSubscriptionView? personal = null;
        List<OrganizationChoice> organizations = [];
        if (user is not null)
        {
            if (individual)
                personal = await Live(user.PersonId, null).Select(ToView).FirstOrDefaultAsync(ct);
            organizations = await OrganizationChoices(user.PersonId, ct);
        }
        var showOrganizations = organizations.Count > 0 && (!individual || @for is "organizations" or "organization");
        return View("~/Views/Public/Pricing.cshtml", new PricingViewModel
        {
            IsOrganizations = showOrganizations,
            Annual = SubscriptionPlans.ParseInterval(interval) != SubscriptionPlans.Monthly,
            SignedIn = user is not null,
            Individual = individual,
            EnforcementEnabled = entitlements.EnforcementEnabled,
            StripePlus = billing.Sells(SubscriptionPlans.PersonalPlus),
            StripeGrowth = billing.Sells(SubscriptionPlans.OrganizationGrowth),
            JoPacc = jopacc.IsConfigured,
            Plus = Prices(SubscriptionPlans.PersonalPlus),
            Growth = Prices(SubscriptionPlans.OrganizationGrowth),
            CurrentPersonal = personal,
            Organizations = organizations,
            Notice = Notice(notice),
            NoticeIsError = notice is not null && ErrorNotices.Contains(notice)
        });
    }

    // ---- Checkout review: plan, total, renewal and payment method, before anything is charged ------------

    [HttpGet("billing/checkout")]
    public async Task<IActionResult> Review(string? plan, string? interval, Guid? organization, string? notice, CancellationToken ct)
    {
        var planCode = SubscriptionPlans.ParsePlan(plan);
        var planInterval = SubscriptionPlans.ParseInterval(interval) ?? SubscriptionPlans.Monthly;
        if (planCode is null) return LocalRedirect(PricingPath);
        if (User.Identity?.IsAuthenticated != true)
            return LocalRedirect("/login?returnUrl=" + Uri.EscapeDataString(Request.Path + Request.QueryString));
        var user = await CurrentUser();
        if (user is null) return Challenge();

        OrganizationChoice? chosen = null;
        List<OrganizationChoice> choices = [];
        BillingSubscriptionView? current;
        if (planCode == SubscriptionPlans.OrganizationGrowth)
        {
            choices = await OrganizationChoices(user.PersonId, ct);
            if (choices.Count == 0) return LocalRedirect(PricingPath + "?for=organizations&notice=representative");
            chosen = organization is null ? choices[0] : choices.SingleOrDefault(row => row.PublicId == organization);
            if (chosen is null) return NotFound();
            current = chosen.Current;
        }
        else
        {
            if (!User.HasClaim(PersonalRecords.IndividualClaim, "true")) return LocalRedirect(PricingPath + "?notice=individual");
            if (!user.EmailConfirmed) return LocalRedirect(AccountController.EmailVerificationPath);
            current = await Live(user.PersonId, null).Select(ToView).FirstOrDefaultAsync(ct);
        }

        return View("~/Views/Billing/Checkout.cshtml", new CheckoutViewModel
        {
            PlanCode = planCode,
            // A JoPACC renewal keeps the subscription's own interval.
            Annual = current is { IsJoPacc: true, IsActive: true } ? current.IsAnnual : planInterval == SubscriptionPlans.Annual,
            Prices = Prices(planCode),
            Organization = chosen,
            Organizations = choices,
            Current = current,
            StripeReady = billing.Sells(planCode),
            JoPaccReady = jopacc.IsConfigured,
            Notice = Notice(notice)
        });
    }

    [Authorize]
    [HttpPost("billing/checkout")]
    [EnableRateLimiting("billing-checkout")]
    public async Task<IActionResult> Checkout(string? plan, string? interval, string? method, Guid? organization, CancellationToken ct)
    {
        // Backward compatible with the Phase 9 form, which sent plan=monthly|annual for Plus.
        var planCode = SubscriptionPlans.ParsePlan(plan) ?? (SubscriptionPlans.ParseInterval(plan) is null ? null : SubscriptionPlans.PersonalPlus);
        var planInterval = SubscriptionPlans.ParseInterval(interval) ?? SubscriptionPlans.ParseInterval(plan);
        var provider = method is null ? SubscriptionPlans.Stripe : SubscriptionPlans.ParseProvider(method);
        if (planCode is null || planInterval is null || provider is null) return BadRequest("Choose a plan, a billing interval and a payment method.");

        var user = await CurrentUser();
        if (user is null) return Challenge();
        if (!user.EmailConfirmed) return LocalRedirect(AccountController.EmailVerificationPath);
        Organization? org = null;
        if (planCode == SubscriptionPlans.OrganizationGrowth)
        {
            org = organization is null ? null : await InstitutionAccess.VerifiedInstitutions(db, user.PersonId)
                .SingleOrDefaultAsync(row => row.PublicId == organization, ct);
            // Not a representative of that organization (or no organization chosen): treated as not found.
            if (org is null) return NotFound();
        }
        else if (!User.HasClaim(PersonalRecords.IndividualClaim, "true")) return LocalRedirect(PricingPath + "?notice=individual");

        var review = ReviewPath(planCode, planInterval, org?.PublicId);
        if (provider == SubscriptionPlans.JoPacc)
        {
            if (!jopacc.IsConfigured) return LocalRedirect(review + "&notice=unavailable");
            return await StartJoPacc(user, org, planCode, planInterval, review, ct);
        }
        if (!billing.Sells(planCode)) return LocalRedirect(review + "&notice=unavailable");
        return await StartStripe(user, org, planCode, planInterval, review, ct);
    }

    private async Task<IActionResult> StartStripe(ApplicationUser user, Organization? org, string planCode, string planInterval, string review, CancellationToken ct)
    {
        var now = PersonalRecords.Now(clock);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        try
        {
            // One checkout at a time per owner: a double click or a second tab waits here, then reuses the first Checkout.
            var person = await LockOwner(user.PersonId, org?.Id, ct);
            if (person is not { Status: "Active" }) return Forbid();
            await jopaccPayments.ExpireLapsed(person.Id, org?.Id, now, ct);

            var live = await Live(person.Id, org?.Id).SingleOrDefaultAsync(ct);
            if (live is not null)
            {
                if (live.Status != "Pending")
                {
                    await transaction.CommitAsync(ct);
                    return LocalRedirect(SubscriptionPath + "?notice=already");
                }
                if (live.Provider == SubscriptionPlans.JoPacc)
                {
                    // Switching an unfinished CliQ payment to card: the CliQ attempt is closed first.
                    var open = await db.Set<Payment>().SingleOrDefaultAsync(row => row.SubscriptionId == live.Id && row.Status == "Pending", ct);
                    if (open is not null) await jopaccPayments.Cancel(open.Id, now, ct);
                }
                else if (live.StripeCheckoutSessionId is not null)
                {
                    var previous = await billing.GetCheckoutSession(live.StripeCheckoutSessionId, ct);
                    if (previous.Status == "complete")
                    {
                        // Paid, and the webhook has not arrived yet: never open a second Checkout.
                        await transaction.CommitAsync(ct);
                        return LocalRedirect("/billing/checkout/return?session_id=" + Uri.EscapeDataString(previous.Id));
                    }
                    if (previous.Status == "open" && live.PlanCode == planCode && live.PlanInterval == planInterval && IsStripeCheckout(previous.Url))
                    {
                        await transaction.CommitAsync(ct);
                        return Redirect(previous.Url);
                    }
                    // A different plan or interval was chosen: close the unused Checkout so it can never be paid.
                    if (previous.Status == "open") await billing.ExpireCheckoutSession(previous.Id, ct);
                }
                if (live.Status == "Pending")
                {
                    live.Status = "Expired";
                    live.UpdatedAtUtc = now;
                }
                await db.SaveChangesAsync(ct);
            }

            var price = await billing.GetPlanPrice(planCode, planInterval, ct);
            var customerId = org is null
                ? await billing.CustomerFor(db, person, user.Email!, ct)
                : await billing.OrganizationCustomerFor(db, org, user.Email!, ct);
            var row = new BillingSubscription
            {
                PersonId = person.Id, OrganizationId = org?.Id, PlanCode = planCode, PlanInterval = planInterval,
                Provider = SubscriptionPlans.Stripe, Status = "Pending", StripeCustomerId = customerId,
                StripePriceId = price.PriceId, Currency = price.Currency, UnitAmountMinor = price.AmountMinor,
                CreatedAtUtc = now, UpdatedAtUtc = now
            };
            db.Add(row);
            await db.SaveChangesAsync(ct);
            var session = await billing.CreateCheckoutSession(row, org?.PublicId ?? person.PublicId, now, ct);
            row.StripeCheckoutSessionId = session.Id;
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return Redirect(session.Url);
        }
        catch (StripeException exception)
        {
            await transaction.RollbackAsync(CancellationToken.None);
            logger.LogWarning("Stripe Checkout could not start: {StripeError}.", exception.StripeError?.Code ?? exception.StripeError?.Type ?? "unknown");
            return LocalRedirect(review + "&notice=error");
        }
        catch (InvalidOperationException exception)
        {
            await transaction.RollbackAsync(CancellationToken.None);
            logger.LogWarning("Stripe Checkout is unavailable: {Reason}", exception.Message);
            return LocalRedirect(review + "&notice=unavailable");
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
                // Personal or organization: only Checkouts this person started.
                var pendingIds = await db.Set<BillingSubscription>().Where(row => row.PersonId == user.PersonId &&
                        row.Provider == SubscriptionPlans.Stripe && row.Status == "Pending")
                    .Select(row => row.Id).ToListAsync(ct);
                foreach (var id in pendingIds)
                {
                    var pending = await StripeBilling.Lock(db, id, ct);
                    if (pending is not { Status: "Pending", StripeCheckoutSessionId: not null }) continue;
                    var session = await billing.GetCheckoutSession(pending.StripeCheckoutSessionId, ct);
                    // A Checkout that was actually paid is left for the webhook to confirm.
                    if (session.Status == "complete") continue;
                    if (session.Status == "open") await billing.ExpireCheckoutSession(session.Id, ct);
                    pending.Status = "Expired";
                    pending.UpdatedAtUtc = now;
                }
                await db.SaveChangesAsync(ct);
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

    // ---- My Subscription --------------------------------------------------------------------------

    [Authorize]
    [HttpGet("billing/subscription")]
    public async Task<IActionResult> MySubscription(string? notice, CancellationToken ct)
    {
        var user = await CurrentUser();
        if (user is null) return Challenge();
        var now = PersonalRecords.Now(clock);
        var individual = User.HasClaim(PersonalRecords.IndividualClaim, "true");

        SubscriptionSection? personal = null;
        if (individual || await db.Set<BillingSubscription>().AnyAsync(row => row.PersonId == user.PersonId && row.OrganizationId == null, ct))
        {
            await jopaccPayments.ExpireLapsed(user.PersonId, null, now, ct);
            var limits = await entitlements.PersonalLimits(user.PersonId, ct);
            personal = await Section("Personal", limits.Name, limits.Name == "Plus", user.PersonId, null, null, true,
                individual ? await entitlements.PersonalUsage(user.PersonId, limits, ct) : [], ct);
        }

        var sections = new List<SubscriptionSection>();
        var represented = await InstitutionAccess.VerifiedInstitutions(db, user.PersonId).AsNoTracking()
            .Select(row => row.Id).ToListAsync(ct);
        foreach (var role in (await entitlements.OrganizationsOf(user.PersonId, ct)).GroupBy(row => row.OrganizationId))
        {
            var organization = await db.Set<Organization>().AsNoTracking().SingleAsync(row => row.Id == role.Key, ct);
            var manages = represented.Contains(organization.Id);
            if (manages) await jopaccPayments.ExpireLapsed(user.PersonId, organization.Id, now, ct);
            var limits = await entitlements.OrganizationLimits(organization.Id, ct);
            var staff = role.Any(row => row.IsStaff);
            sections.Add(await Section(organization.Name, limits.Name, limits.Name == "Growth", user.PersonId, organization.Id,
                string.Join(", ", role.Select(row => row.Role).Distinct()), manages,
                staff ? await entitlements.OrganizationUsage(organization.Id, limits, ct) : [], ct, organization.PublicId));
        }

        return View("~/Views/Billing/MySubscription.cshtml", new MySubscriptionViewModel
        {
            EnforcementEnabled = entitlements.EnforcementEnabled,
            StripeReady = billing.IsConfigured,
            Personal = personal,
            Organizations = sections,
            Notice = Notice(notice),
            NoticeIsError = notice is not null && ErrorNotices.Contains(notice)
        });
    }

    private async Task<SubscriptionSection> Section(string title, string planName, bool paid, long personId, long? organizationId,
        string? role, bool canManage, List<UsageLine> usage, CancellationToken ct, Guid? organizationPublicId = null)
    {
        var owned = organizationId is long org
            ? db.Set<BillingSubscription>().AsNoTracking().Where(row => row.OrganizationId == org)
            : db.Set<BillingSubscription>().AsNoTracking().Where(row => row.PersonId == personId && row.OrganizationId == null);
        var live = await owned.Where(row => StripeBilling.LiveStatuses.Contains(row.Status)).OrderByDescending(row => row.Id).ToListAsync(ct);
        var current = live.FirstOrDefault(row => row.Status != "Pending");
        var pending = live.FirstOrDefault(row => row.Status == "Pending");
        var pendingPayment = canManage && (current ?? pending) is { } open
            ? await db.Set<Payment>().AsNoTracking().Where(row => row.SubscriptionId == open.Id && row.Status == "Pending")
                .Select(row => row.IdempotencyKey).FirstOrDefaultAsync(ct)
            : null;
        // Payment history is shown to the person who manages the plan, never to Students or staff of an organization.
        var payments = canManage
            ? await (from payment in db.Set<Payment>().AsNoTracking()
                     join row in owned on payment.SubscriptionId equals row.Id
                     orderby payment.InvoiceCreatedAtUtc descending, payment.Id descending
                     select new BillingPaymentView(payment.Provider, payment.Status, payment.BillingReason, payment.AmountMinor,
                         payment.Currency, payment.InvoiceCreatedAtUtc, payment.PaidAtUtc, row.PlanCode, row.PlanInterval,
                         payment.IdempotencyKey, payment.ProviderResult)).Take(50).ToListAsync(ct)
            : [];
        return new SubscriptionSection
        {
            Title = title, PlanName = planName, Paid = paid, OrganizationPublicId = organizationPublicId, Role = role,
            CanManage = canManage, Current = current is null ? null : ViewOf(current), Pending = pending is null ? null : ViewOf(pending),
            PendingPayment = pendingPayment, Usage = usage, Payments = payments
        };
    }

    [Authorize]
    [HttpPost("billing/subscription/cancel")]
    public Task<IActionResult> Cancel(Guid? organization, CancellationToken ct) => ChangeCancellation(cancel: true, organization, ct);

    [Authorize]
    [HttpPost("billing/subscription/resume")]
    public Task<IActionResult> Resume(Guid? organization, CancellationToken ct) => ChangeCancellation(cancel: false, organization, ct);

    /// <summary>Schedules or withdraws cancellation at period end for the owner's own Active Stripe subscription.</summary>
    private async Task<IActionResult> ChangeCancellation(bool cancel, Guid? organization, CancellationToken ct)
    {
        var user = await CurrentUser();
        if (user is null) return Challenge();
        var orgId = await ManagedOrganization(user.PersonId, organization, ct);
        if (organization is not null && orgId is null) return NotFound();
        if (!billing.IsConfigured) return LocalRedirect(SubscriptionPath + "?notice=unavailable");
        var now = PersonalRecords.Now(clock);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        try
        {
            var id = await Live(user.PersonId, orgId).Where(row => row.Provider == SubscriptionPlans.Stripe)
                .Select(row => (long?)row.Id).FirstOrDefaultAsync(ct);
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

    /// <summary>Opens Stripe's customer billing portal for the owner's own Stripe customer.</summary>
    [Authorize]
    [HttpPost("billing/subscription/portal")]
    [EnableRateLimiting("billing-checkout")]
    public async Task<IActionResult> Portal(Guid? organization, CancellationToken ct)
    {
        var user = await CurrentUser();
        if (user is null) return Challenge();
        var orgId = await ManagedOrganization(user.PersonId, organization, ct);
        if (organization is not null && orgId is null) return NotFound();
        if (!billing.IsConfigured) return LocalRedirect(SubscriptionPath + "?notice=unavailable");
        var owned = orgId is long org
            ? db.Set<BillingSubscription>().Where(row => row.OrganizationId == org)
            : db.Set<BillingSubscription>().Where(row => row.PersonId == user.PersonId && row.OrganizationId == null);
        // Only a customer that has a confirmed Stripe subscription; a Checkout that was never paid opens nothing.
        var customer = await owned.Where(row => row.Provider == SubscriptionPlans.Stripe && row.StripeSubscriptionId != null)
            .OrderByDescending(row => row.Id).Select(row => row.StripeCustomerId).FirstOrDefaultAsync(ct);
        if (customer is null) return LocalRedirect(SubscriptionPath);
        try
        {
            return Redirect(await billing.CreatePortalSession(customer, SubscriptionPath, ct));
        }
        catch (Exception exception) when (exception is StripeException or InvalidOperationException)
        {
            logger.LogWarning("Stripe billing portal could not open: {Reason}.",
                (exception as StripeException)?.StripeError?.Code ?? exception.GetType().Name);
            return LocalRedirect(SubscriptionPath + "?notice=manage-error");
        }
    }

    // ---- Helpers ----------------------------------------------------------------------------------

    private IQueryable<BillingSubscription> Live(long personId, long? organizationId) => organizationId is long org
        ? db.Set<BillingSubscription>().Where(row => row.OrganizationId == org && StripeBilling.LiveStatuses.Contains(row.Status))
        : db.Set<BillingSubscription>().Where(row => row.PersonId == personId && row.OrganizationId == null && StripeBilling.LiveStatuses.Contains(row.Status));

    /// <summary>Locks the payer's person row and, for an organization plan, the organization row (in that order).</summary>
    private async Task<Person?> LockOwner(long personId, long? organizationId, CancellationToken ct)
    {
        var person = await db.Set<Person>()
            .FromSqlInterpolated($"SELECT * FROM [iam].[Person] WITH (UPDLOCK) WHERE [Id] = {personId}")
            .SingleOrDefaultAsync(ct);
        if (organizationId is long org)
            await db.Database.ExecuteSqlInterpolatedAsync($"SELECT [Id] FROM [org].[Organization] WITH (UPDLOCK, HOLDLOCK) WHERE [Id] = {org}", ct);
        return person;
    }

    /// <summary>The organization id when the person is its verified representative; null otherwise.</summary>
    private async Task<long?> ManagedOrganization(long personId, Guid? organization, CancellationToken ct) => organization is null ? null
        : await InstitutionAccess.VerifiedInstitutions(db, personId).Where(row => row.PublicId == organization)
            .Select(row => (long?)row.Id).SingleOrDefaultAsync(ct);

    private async Task<List<OrganizationChoice>> OrganizationChoices(long personId, CancellationToken ct)
    {
        var organizations = await InstitutionAccess.VerifiedInstitutions(db, personId).AsNoTracking()
            .OrderBy(row => row.Name).Select(row => new { row.Id, row.PublicId, row.Name }).ToListAsync(ct);
        var result = new List<OrganizationChoice>();
        foreach (var organization in organizations)
        {
            var current = await Live(personId, organization.Id).OrderByDescending(row => row.Id).Select(ToView).FirstOrDefaultAsync(ct);
            result.Add(new OrganizationChoice(organization.PublicId, organization.Name, current));
        }
        return result;
    }

    private PlanPrices Prices(string planCode) => new(
        SubscriptionPlans.UsdCents(planCode, SubscriptionPlans.Monthly), SubscriptionPlans.UsdCents(planCode, SubscriptionPlans.Annual),
        jopacc.IsConfigured ? jopacc.PriceFils(planCode, SubscriptionPlans.Monthly) : 0,
        jopacc.IsConfigured ? jopacc.PriceFils(planCode, SubscriptionPlans.Annual) : 0);

    private static string ReviewPath(string planCode, string interval, Guid? organization) =>
        $"/billing/checkout?plan={(planCode == SubscriptionPlans.OrganizationGrowth ? "growth" : "plus")}&interval={(interval == SubscriptionPlans.Annual ? "annual" : "monthly")}" +
        (organization is null ? "" : "&organization=" + organization);

    private static string? Notice(string? key) => key is not null && Notices.TryGetValue(key, out var text) ? text : null;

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
        row => new BillingSubscriptionView(row.PlanCode, row.PlanInterval, row.Provider, row.Status, row.UnitAmountMinor, row.Currency,
            row.CurrentPeriodStartUtc, row.CurrentPeriodEndUtc, row.CancelAtPeriodEnd, row.CancelAtUtc, row.EndedAtUtc, row.CreatedAtUtc);

    private static readonly Func<BillingSubscription, BillingSubscriptionView> ViewOf = ToView.Compile();
}
