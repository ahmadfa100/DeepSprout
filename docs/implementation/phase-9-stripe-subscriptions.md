# Phase 9 — Stripe Sandbox subscriptions (DeepSprout Plus)

**Status:** implemented 4 December 2026. A graduation demonstration in **Stripe Sandbox**: test cards only, no real money. Live keys are refused by the server.

> **Superseded in part (22 December 2026, v5-lean-5).** Plans, limits, Organization Growth, JoPACC/CliQ, the billing portal and the enforcement switch are described in [subscriptions-and-entitlements.md](subscriptions-and-entitlements.md). The webhook, idempotency and Sandbox rules below still apply. "Plus unlocks nothing" is no longer true: Plus carries real limits, which are enforced only when `Subscriptions:EnforcementEnabled` is true.

## 1. What it does

- **Free** stays the default and needs no Stripe account. Quick Setup, HeroReels, Recovery, the four Meaningful Practices, Offline Routine, Insights and earned Garden progress never depend on payment.
- **Plus Monthly (USD 3.99)** and **Plus Annual (USD 29.99)** are real Stripe Sandbox subscriptions of the product *DeepSprout Plus*. The owner has not approved Plus-only features, so Plus is shown as a membership and billing demonstration. It unlocks nothing and never grants a role (Platform Admin, Institution Representative, Coach, Supervisor, organization or Initiative staff).
- Signed-in Individuals with a confirmed email can subscribe, see their membership and invoices, schedule cancellation at the end of the period and withdraw it.
- Platform Admin sees SQL-backed Sandbox metrics under **Admin → Sandbox Billing**.

## 2. Stripe Sandbox setup and User Secrets

The Sandbox *Ahmad sandbox* already contains the product **DeepSprout Plus** with a monthly (399 USD cents) and an annual (2999 USD cents) recurring price. Do not create more products or prices.

`DeepSprout.Web` User Secrets (never commit them, never put them in `appsettings*.json`):

| Key | Value |
|---|---|
| `Stripe:SecretKey` | Sandbox secret key, `sk_test_…` (an `rk_test_` restricted key also works). `sk_live_`/`rk_live_` keys are refused |
| `Stripe:MonthlyPriceId` | `price_…` of the monthly price |
| `Stripe:AnnualPriceId` | `price_…` of the annual price |
| `Stripe:WebhookSecret` | `whsec_…` signing secret of the Stripe CLI listener (see §6) |

`appsettings.Development.json` holds the only non-secret setting, `Stripe:PublicOrigin = https://localhost:7443`. Success and cancel URLs are built from it (https only), never from the request's Host header.

Before each Checkout the server reads the configured Price from Stripe and checks that it is Sandbox (`livemode = false`), active, USD, recurring with the right interval. If keys are missing or wrong, Pricing shows "Checkout unavailable" and nothing is charged.

## 3. Database: three V5 tables (v5-lean-3)

The owner approved exactly three new application tables. The V5 design grows from 58 to **61** application tables (19 schemas). Identity and EF metadata are not counted. The earlier 58 tables are unchanged.

| Table | Holds | Key rules |
|---|---|---|
| `billing.Subscription` | One person's DeepSprout Plus subscription and lifecycle: `PlanInterval`, `Status`, Stripe Customer / Checkout Session / Subscription / Price IDs, `UnitAmountMinor` (cents), current period, `CancelAtPeriodEnd`, cancel/end times, `CreatedAtUtc`, `UpdatedAtUtc` | Unique Stripe Subscription and Checkout Session IDs; **one live subscription per person** (filtered unique index on `PersonId` for Pending, Incomplete, Active, PastDue, Unpaid, Paused); ended rows stay as history |
| `billing.Payment` | One Stripe invoice: `Paid` or `Failed`, amount in cents, billing reason (first payment or renewal), paid time | `StripeInvoiceId` unique, so repeated events never duplicate a payment; a Paid invoice is never turned back into Failed |
| `billing.WebhookEvent` | One signed Stripe event: type, Stripe time, `Processed` / `Ignored` / `Failed`, delivery count, short error category | `StripeEventId` unique; no payload or payment details are stored |

Statuses map from Stripe: active/trialing → Active, past_due → PastDue, unpaid → Unpaid, incomplete → Incomplete, incomplete_expired → Expired, canceled → Cancelled, paused → Paused. `Pending` means Checkout started; `Expired` also covers a Checkout that ended unpaid. Money is always an integer number of cents.

Source of truth: `docs/architecture/database/v5-lean-design/generator/model.mjs` (tables with `base: null` and an `approved` note). Generated outputs and the migration `20261204191328_V5Lean3StripeBilling` follow the usual V5 procedure. The migration refuses the historical M1 database and its Down refuses while billing rows exist.

### Applying the migration to a named database

Only with the owner's go-ahead and a verified backup:

```powershell
# 1. Back up (copy-only, does not affect other backups)
sqlcmd -S localhost -E -C -Q "BACKUP DATABASE [DeepSprout_Development] TO DISK = N'C:\Backups\DeepSprout_Development_pre_phase9.bak' WITH COPY_ONLY, CHECKSUM, INIT"
sqlcmd -S localhost -E -C -Q "RESTORE VERIFYONLY FROM DISK = N'C:\Backups\DeepSprout_Development_pre_phase9.bak' WITH CHECKSUM"
# 2. Migrate exactly that database
$env:DEEPSPROUT_V5_CONNECTION = "Server=localhost;Database=DeepSprout_Development;Trusted_Connection=True;Encrypt=True;TrustServerCertificate=True"
dotnet ef database update --context DeepSproutV5DbContext --project src/DeepSprout.Infrastructure --startup-project src/DeepSprout.Infrastructure
Remove-Item Env:DEEPSPROUT_V5_CONNECTION
```

Never run it against `DeepSprout_Validation` (M1) or `DeepSprout_V5_Demo` without a separate decision.

## 4. Checkout flow

1. Pricing (`/src/pages/public/pricing/pricing.html`, rendered by `BillingController.Pricing`) shows Free, Plus Monthly and Plus Annual. Visitors choosing a paid plan go through sign-in and come back to that plan (`?plan=monthly#plan-monthly`).
2. The form posts **only** `plan=monthly|annual` plus the antiforgery token to `POST /billing/checkout`. The server ignores any price, amount, currency, customer, person or status sent by the browser.
3. The server takes the person from the signed-in session, requires the Individual workspace and a confirmed email, locks the person's row (`UPDLOCK`), and:
   - an Active or other live subscription → redirect to *My subscription* (no second charge);
   - an open Checkout for the same plan → the same Stripe Checkout again (double clicks and parallel tabs reuse it);
   - an open Checkout for the other plan → that Checkout is expired first;
   - otherwise a Pending row is inserted and a Checkout Session is created (`mode = subscription`, configured Price, the person's Stripe Customer, 35-minute expiry, idempotency key `deepsprout-checkout-<person PublicId>-<row id>`, unique across databases).
4. The browser goes to Stripe-hosted Checkout. DeepSprout never sees card numbers.
5. Stripe returns to `/billing/checkout/return?session_id=…`. This page **only shows** the state stored by the webhook: "Confirming your subscription…", then "Your Plus membership is active." It polls `/billing/checkout/status` for 90 seconds and offers *Check again*. Reaching it activates nothing.
6. Cancel returns to `/billing/checkout/cancelled`: the person's open Checkout is expired in Stripe, the row becomes Expired, nothing is charged.

The Stripe Customer is created once per person from the **verified account email** (metadata `deepsprout_person_id`) and reused afterwards. It is never linked by an email typed in the browser.

## 5. Webhook — the only place that activates Plus

Route: **`POST /api/billing/stripe-webhook`** (`StripeWebhookController`).

- It is the only action exempt from MVC antiforgery (`[IgnoreAntiforgeryToken]` on that controller). Stripe cannot send DeepSprout's token; the **Stripe-Signature** HMAC check replaces it. The global antiforgery filter is unchanged.
- Missing, invalid or tampered signatures, signatures older than five minutes and live-mode events get `400`.
- After verification the server **reads the object again from Stripe by ID** (Checkout Session, Subscription or Invoice) with its own Sandbox key. So an old, repeated or out-of-order event can never restore an obsolete state, and an ID from another account simply does not exist (recorded as Ignored).
- Handled events: `checkout.session.completed`, `checkout.session.expired`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`. Others are recorded as Ignored.
- A Stripe subscription is linked to a DeepSprout row only through the Checkout DeepSprout created (its session ID or the `deepsprout_subscription_id` metadata DeepSprout wrote) **and** a matching Stripe Customer. Unknown customers or subscriptions are Ignored and never grant Plus.
- Idempotency: the event row is locked (`UPDLOCK, HOLDLOCK`); Processed/Ignored events are acknowledged without work; processing and "Processed" commit in one transaction. On an error the transaction rolls back, the event is stored as **Failed** with a short category and the endpoint returns `500`, so Stripe retries.

## 6. Stripe CLI listener (local development)

The CLI is already signed in to *Ahmad sandbox* (`stripe config --list` shows the account; it matches the API key's account `acct_1Uircz18N9Nt5GYe`).

```powershell
# One time: store the listener's signing secret (prints only a confirmation)
dotnet user-secrets set "Stripe:WebhookSecret" (stripe listen --print-secret) --project src/DeepSprout.Web

# Every demo session, in its own terminal, while the site runs on https://localhost:7443
stripe listen --events checkout.session.completed,checkout.session.expired,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed --forward-to https://localhost:7443/api/billing/stripe-webhook
```

The CLI's signing secret stays the same for this device and account, so restarting the listener (Ctrl+C, run the command again) needs no change. If `stripe login` is run again or the secret changes, repeat the `user-secrets set` line and restart the site. Never use `--live`.

## 7. My subscription

`/billing/subscription` (linked from Pricing, the member account menu and Profile → Membership) shows the person's own plan, status, price, current period, renewal or end date, payment history and earlier subscriptions, with a *Stripe Sandbox* label.

- **Cancel at period end** (with a confirmation dialog) calls Stripe `cancel_at_period_end = true`; Plus stays until the shown date, then the person continues on Free with all progress. No refund is promised or issued.
- **Keep my subscription** withdraws a scheduled cancellation.
- Both actions are antiforgery-protected `POST`s that act only on the signed-in person's own live subscription; the row is locked and updated from Stripe's response, and the following webhook confirms the same values. Stripe's Billing Portal is not used (no portal configuration exists in the Sandbox).

## 8. Platform Admin reporting

`GET /api/admin/billing` (Platform Admin only: `iam.Person.PlatformRole = 'Admin'` checked on the server) feeds **Admin → Sandbox Billing** in the live Admin workspace. Labelled **"Stripe Sandbox — Demo Financial Data"**:

- Active Plus subscriptions, monthly and annual subscribers, scheduled cancellations, past due or unpaid.
- Successful Sandbox payments and **gross Sandbox collected** = sum of `Paid` rows in `billing.Payment` (USD). Refunds are not modelled, so no net figure is claimed.
- **MRR estimate** = monthly prices + annual prices ÷ 12 of Active subscriptions, labelled as an estimate, not collected money.
- Recent invoices (paged, 20 per page), recently changed subscriptions (20) and webhook processing counts. Only display names link to the existing account page; no Stripe IDs, card or payment-method data are returned.

The legacy browser-local `admin.html?legacy=1#/subscriptions` fixtures are unchanged and are not used as payment data.

## 9. Test cards and test clocks

Official Stripe test cards (any future expiry, any CVC, any postal code):

| Card | Result |
|---|---|
| `4242 4242 4242 4242` | Succeeds |
| `4000 0000 0000 0002` | Declined |
| `4000 0025 0000 3155` | Requires authentication |

Renewals are tested with **Stripe test clocks** (`tests/billing-integration.test.mjs`): a customer on a clock, a subscription linked exactly as Checkout links it, then the clock is advanced 32 days to create the renewal invoice. `pm_card_chargeCustomerFail` makes the next renewal fail. Test clocks and their objects are deleted afterwards.

## 10. Tests

```powershell
dotnet build DeepSprout.sln
node --use-system-ca --test tests/billing-integration.test.mjs
```

The suite creates and drops its own database, starts an HTTPS test host on a free port, runs its own `stripe listen` and drives the real Stripe-hosted Checkout with Playwright. It reads the Sandbox key from User Secrets and never prints it. `--use-system-ca` lets Node trust the ASP.NET Core development certificate. Screenshots go to `%TEMP%\deepsprout-billing-artifacts` (or `DEEPSPROUT_BILLING_ARTIFACTS`).

## 11. Rebuild and demo

1. Visual Studio: open `DeepSprout.sln`, **Build → Rebuild Solution**.
2. Start `DeepSprout.Web` (profile *DeepSprout.Web*, `https://localhost:7443`).
3. In a terminal, start the Stripe CLI listener (§6).
4. Sign in as an Individual with a confirmed email, open **Pricing**, choose **Subscribe monthly**, pay with `4242 4242 4242 4242`, `12/34`, `123`.
5. The return page changes from "Confirming your subscription…" to "Your Plus membership is active." Open **Account → My subscription** (or Profile → Membership).
6. Sign in as the Platform Admin and open **Admin → Sandbox Billing** to see the subscription and the USD 3.99 invoice.

## 12. Known limitations

- Plus unlocks no features yet: the owner has not approved a Plus catalogue. No quotas or entitlements exist.
- Refunds, proration between plans, coupons, taxes and Stripe's Billing Portal are not implemented. Changing plan means cancelling and subscribing again after the period ends.
- Institution subscriptions are out of scope; no institution pricing exists.
- Webhooks need a running Stripe CLI listener locally. Without it, a paid Checkout stays "Confirming" (honestly) until the listener runs and Stripe retries the events.
- Dates are shown in UTC.
