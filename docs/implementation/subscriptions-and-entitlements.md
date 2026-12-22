# Subscriptions, entitlements, Stripe and JoPACC/CliQ (v5-lean-5)

**Status:** implemented 22 December 2026. Everything runs in **Sandbox / test mode**. Subscription limits are built and tested but **switched off** (`Subscriptions:EnforcementEnabled = false`): every existing feature stays available according to the existing role permissions.

Earlier Stripe details (webhook rules, test cards, CLI listener) remain in [phase-9-stripe-subscriptions.md](phase-9-stripe-subscriptions.md).

## 1. Plans

| Plan | Who | Price (USD, Stripe) | Price (JOD, CliQ) |
|---|---|---|---|
| Free | Individual | $0 | — |
| Plus | Individual | $3.99 / month or $29.99 / year | 2.829 JOD / month or 21.263 JOD / year |
| Starter | Verified Institution | $0 | — |
| Growth | Verified Institution | $29 / month or $249 / year | 20.561 JOD / month or 176.541 JOD / year |

Monthly and yearly are billing **intervals** of the same plan, not separate plans. JOD prices use the official Central Bank of Jordan peg (1 USD = 0.709 JOD), exact to the fils, as decided by the owner. They are configured in `appsettings.json` under `JoPacc:PricesFils` and stored in **fils** (2829 = 2.829 JOD). USD amounts live in `SubscriptionPlans.UsdCents`, and every Stripe Price is checked against them before Checkout.

Coaches, Supervisors and Students never buy anything. They work under their organization's plan (`Entitlements.OrganizationsOf`). A personal Plus subscription and an organization Growth subscription are independent, even when the same person pays for both.

### Limits (one place: `Services/SubscriptionPlans.cs`)

| Personal | Free | Plus | Where it is enforced |
|---|---|---|---|
| Recovery plan, scheduled practices, weekly review, Garden, Explore, Community, notifications, data access | ✓ | ✓ | never limited |
| Extra (optional) practices per Monday–Sunday week | 1 | 7 | `POST /api/activities/attempts` (the existing 2-per-day rule still applies first) |
| Offline routine | weekly repeats | adds every-other-week repeats | `POST/PUT /api/offline-routines` (an existing every-other-week routine is kept) |
| Digital Shield sites | 3 | all 10 supported (limit 50) | `PUT /api/shield/settings` and the Shield page before it commands the extension |
| Azm requests (answers, including actions) per month | 15 | 250 | `POST /api/azm/chat` |
| Azm voice per month | 3 min | 90 min | `POST /api/azm/transcribe`, `POST /api/azm/speak` (measured seconds) |
| Active custom reminders | 1 | 12 | `POST/PATCH /api/azm/automations` (creating or resuming) |
| Smart automations (weekly summary, opportunity alerts) | — | ✓ | `POST/PATCH /api/azm/automations` |
| Insights: comparison between completed cycles | — | ✓ | `GET /api/insights` (`comparison` is null on Free; past cycles stay listed) |

| Organization | Starter | Growth | Where it is enforced |
|---|---|---|---|
| Active Initiatives (Published / RegistrationClosed) | 1 | 5 | `POST /api/initiatives/owned/{id}/publish` (first publication only; drafts and updates are never limited) |
| Active student enrollments across Initiatives | 30 | 200 | staff approval and waiting-list seat offers (`InitiativeSeats.OfferNext`). The 135-per-Initiative and 3-Supervisor rules are unchanged and run first |
| Active outdoor activities | 2 | 10 | `POST /api/outdoor-activities/owned/{org}/{id}/publish` (first publication only) |
| Confirmed bookings across active activities | 50 | 300 | booking and accepting a held place |
| Shared staff Azm requests per month | 100 | 1,500 | `POST /api/azm/chat` on staff and institution pages |
| Reports | per Initiative | adds cross-Initiative institution reports | `GET /api/initiative-reports/institution/{id}` without an Initiative filter |

**Not built, and labelled "planned, not available yet" on Pricing** rather than advertised as done: Audio Journeys, AI Growth Reports, extra Garden cosmetics, multiple Digital Shield profiles, and reusable forms and templates for Growth. The Shield extension supports 10 fixed sites today, so Plus shows "All supported sites (up to 50)".

Never limited by any plan: crisis/safety answers from Azm, Platform Admin work, sign-in, roles, privacy rules, the existing technical limits, existing records and earned Garden progress.

## 2. The enforcement switch

```jsonc
// src/DeepSprout.Web/appsettings.json (and appsettings.Development.json)
"Subscriptions": { "EnforcementEnabled": false }
```

- **false (current):** `Entitlements` answers "allowed" to every check, no upgrade note is ever shown, and Pricing and My Subscription show a discreet *Development access* notice. Usage is still counted (`billing.UsageCounter`) so My Subscription shows real numbers. Stripe and JoPACC Sandbox checkout, verification, persistence and payment history all work.
- **true:** every limit above is enforced on the server. A refused action returns **HTTP 403** with a plain message (existing pages show it as they show any error) and the header `X-DeepSprout-Plan-Limit: plus|growth`. The shared script `wwwroot/src/shared/plan-limit.js` (loaded by the member layout and the workspaces page) notices that header and shows a small, dismissible note with a link to the right Pricing tab. It is never a blocking paywall.

There is **no endpoint or user control** that changes the flag. `GET /api/entitlements` is read-only and shows only the signed-in person's own limits.

### How to enable enforcement later

1. Make sure the database is on v5-lean-5 (`20261222085854_V5Lean5BillingEntitlements`, 63 tables).
2. Set `"Subscriptions": { "EnforcementEnabled": true }` in `appsettings.json` for production, or override it in one environment:
   ```powershell
   # one run only (environment variable wins over appsettings)
   $env:Subscriptions__EnforcementEnabled = "true"
   dotnet run --project src/DeepSprout.Web
   ```
   The value is read on every request, so editing `appsettings.json` takes effect without a rebuild (ASP.NET Core reloads it).
3. Check: Pricing loses the *Development access* notice, and `GET /api/entitlements` shows `"enforcementEnabled": true`.
4. To switch off again, set it back to `false`. No data changes in either direction.

## 3. Database (owner-approved v5-lean-5, 63 tables)

| Change | Why |
|---|---|
| `billing.Subscription` + `PlanCode`, `OrganizationId`, `Provider`; Stripe columns nullable; `Currency IN ('USD','JOD')`; the live-subscription unique index is split per person and per organization | Organization plans and JoPACC could not be stored before (USD-only and Stripe-only constraints, one live row per person) |
| `billing.Payment` + `Provider`, `IdempotencyKey`, `ProviderMessageId`, `ProviderInstructionId`, `ProviderConfirmationId`, `ProviderResult`, `ExpiresAtUtc`, `LastCheckedAtUtc`; states Pending / Cancelled / Expired; at most one Pending attempt per subscription | Persistent JoPACC identifiers, server-side verification and DeepSprout-owned idempotency |
| New `billing.UsageCounter` (person **or** organization, metric, month, `Used`) | Azm requests and voice seconds leave no other SQL row to count. One conditional `UPDATE … WHERE Used <= limit - n` enforces a monthly allowance atomically |

Source: `docs/architecture/database/v5-lean-design/generator/model.mjs`. Generated outputs were rebuilt with `build.mjs`, `emit-sql.mjs` and `emit-efcore.mjs`. Negative tests T58–T69 were added; all 69 passed on a fresh disposable database (68 PASS, 1 INFO). Existing rows become `PersonalPlus` / `Stripe` through column defaults. `Down` refuses while organization, JoPACC or usage rows exist.

## 4. Stripe Sandbox

What's new compared with Phase 9: Organization Growth prices, the organization's own Stripe Customer, the customer billing portal, and price-to-plan checks in the webhook.

Sandbox objects (created 22 December 2026 in the existing Sandbox; IDs are in User Secrets, not in the repository):

| User Secret | Object |
|---|---|
| `Stripe:GrowthMonthlyPriceId` | product *DeepSprout Organization Growth*, 2900 USD cents / month |
| `Stripe:GrowthAnnualPriceId` | same product, 24900 USD cents / year |
| `Stripe:PortalConfigurationId` | billing portal: invoice history, payment method update, cancel at period end |

`Stripe:WebhookSecret` must equal the Stripe CLI's current secret (`stripe listen --print-secret`). It was stale on this machine and was refreshed on 22 December 2026.

Rules: only `sk_test_`/`rk_test_` keys are accepted (live keys are refused); every Price is validated for livemode, currency, interval and exact amount. **A plan becomes Active only from a signed webhook**, never from the success URL. Duplicate events are stored once (`StripeEventId` unique) and only counted again. A Stripe Price belonging to another plan can never move a subscription between Plus and Growth (`PlanMismatch`), and a Stripe Customer belongs to exactly one owner.

## 5. JoPACC / CliQ Sandbox

Reference: the attached project `Jopacc/WebApplication1` (`JoPaccPaymentService`, `CheckoutController`). DeepSprout reuses its paths, headers and payload shapes in `Services/JoPaccClient.cs`.

### What the Sandbox actually does (tested live on 22 December 2026)

| Call | Real Sandbox response (sensitive values shortened) |
|---|---|
| `POST …/PIS/initiation` (no authentication required) | `201` `{"messageId":"msg-1797929213376-…","totalResult":"Accepted","instructionsInfo":[{"instructionId":"inst-…","result":"Accepted"}]}` |
| `GET …/PIS/initiation/{messageId}` | `200` `totalResult: "Accepted"`, instruction `result: "Accepted"`; an unknown id gives `404 {"code":"payment.not.found"}` |
| `POST …/PIS/instruction/confirmation` (`groupHeader` + `confirmationInfo[{instructionId, trxAmount}]`) | `201` `{"confirmationId":"conf-…","totalResult":"Accepted",…}` |
| `GET …/PIS/instruction/confirmation/{confirmationId}` | `200` `[{"totalResult":"Accepted",…}]` |
| Same `x-idempotency-key` sent twice | a **new** `messageId`: the Sandbox ignores idempotency keys |
| Confirmation for a non-existent instruction with a wrong amount | `201 Accepted`: the Sandbox does not validate |

**Conclusion:** the JoPACC Sandbox is a non-settling mock. It never reports a final settled or rejected state. That is very likely why earlier attempts looked successful while proving nothing: an `Accepted` initiation or an HTTP 2xx is **not** settlement.

### What DeepSprout does

1. The checkout review shows the exact JOD amount (server-calculated) and "manual renewal" before anything is sent.
2. **Before** any network call, a Pending `billing.Payment` with a new `IdempotencyKey` is committed. A double click or second tab finds the same attempt; a retry reuses it. Because the Sandbox ignores `x-idempotency-key`, DeepSprout's own stored attempt is the protection.
3. Initiation, then the documented confirmation step. `messageId`, `instructionId`, `confirmationId` and the latest result are stored.
4. Server-side verification (`POST /billing/payment/{reference}/verify`; the page polls it gently) reads the status by `messageId` and checks that amount, currency and instruction match the stored attempt. A payment becomes **Paid** only if **both** the instruction result and `totalResult` are listed in `JoPacc:SettledResults`, which is **empty by default**. A result in `JoPacc:FailedResults` (default `Rejected`) gives **Failed**. No final result before `ExpiresAtUtc` (30 minutes) gives **Expired**. The payer can **Cancel** (JoPACC documents no cancel call, so it is closed locally).
5. Paid activates the plan for one period. JoPACC plans **renew manually**: a new payment on the same subscription adds one period after the current one. An ended period becomes Expired, and the owner returns to Free or Starter.

Consequence today: **a JoPACC payment cannot activate a plan against the real Sandbox.** It stays "Awaiting payment verification" and then expires without charging. That is the honest outcome. The activation, renewal, mismatch and rejection logic was verified against a **clearly labelled simulated loopback stub** (allowed only in Development), never presented as Sandbox success. When JoPACC documents its final status values, list them in `JoPacc:SettledResults`; no code change is needed.

Safety: only the Sandbox host `jpcjofsdev.apigw-az-eu.webmethods.io` (or loopback in Development) is accepted, and there is no production switch. `JoPacc:Enabled` is `false` in `appsettings.json` and `true` in `appsettings.Development.json`.

## 6. Pages

| URL | Purpose |
|---|---|
| `/pricing?for=personal\|organizations&interval=monthly\|annual` | Premium shows Free and Plus to visitors and Individuals, or Starter and Growth to verified Institution Representatives. Accounts eligible for both can switch views. Yearly is the default. The interval switch updates the cards and checkout link in place and works as links without JavaScript. |
| `/billing/checkout?plan=plus\|growth&interval=…[&organization=…]` | Review: payment method (card USD, renews automatically / CliQ JOD, manual), Institution choice for Growth, total due today, renewal terms |
| `/billing/checkout/return`, `/billing/checkout/cancelled` | Stripe result states (confirming, active, payment pending, failed, expired, cancelled) |
| `/billing/payment/{reference}` | JoPACC state: awaiting verification, verified, failed, cancelled, expired; check status, send again, cancel |
| `/billing/subscription` | Personal plan and each organization (current plan, renewal date and method, usage meters, payment history for whoever manages the plan, billing portal, cancel or keep, renew with CliQ). Students and staff see their organization's plan read-only, without its payments |

The design reuses the Activities layer (`individual-ui.css` `.ds-cycle-*`: canvas, 30 px title with tabs, 15 px card radius, dark 42 px buttons, DM Sans). Billing-only pieces are in `wwwroot/src/pages/billing/billing.css`; the old hero, landscape illustration, Fraunces headings and gold accents are gone. Azm is not used on these pages because it adds no information there.

## 7. Setup commands (local, Sandbox)

```powershell
# User Secrets (DeepSprout.Web). Never commit them.
dotnet user-secrets set "Stripe:SecretKey" "sk_test_…"            --project src/DeepSprout.Web
dotnet user-secrets set "Stripe:MonthlyPriceId" "price_…"          --project src/DeepSprout.Web
dotnet user-secrets set "Stripe:AnnualPriceId" "price_…"           --project src/DeepSprout.Web
dotnet user-secrets set "Stripe:GrowthMonthlyPriceId" "price_…"    --project src/DeepSprout.Web
dotnet user-secrets set "Stripe:GrowthAnnualPriceId" "price_…"     --project src/DeepSprout.Web
dotnet user-secrets set "Stripe:PortalConfigurationId" "bpc_…"     --project src/DeepSprout.Web
dotnet user-secrets set "Stripe:WebhookSecret" (stripe listen --print-secret) --project src/DeepSprout.Web

# Stripe CLI listener, while the site runs on https://localhost:7443
stripe listen --events checkout.session.completed,checkout.session.expired,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed --forward-to https://localhost:7443/api/billing/stripe-webhook

# JoPACC needs no credentials in the Sandbox; it is enabled by appsettings.Development.json.
```

Migrating a named database (only with a verified backup):

```powershell
sqlcmd -S localhost -E -C -Q "BACKUP DATABASE [DeepSprout_Development] TO DISK = N'…\DeepSprout_Development_pre_lean5.bak' WITH COPY_ONLY, CHECKSUM, INIT"
sqlcmd -S localhost -E -C -Q "RESTORE VERIFYONLY FROM DISK = N'…\DeepSprout_Development_pre_lean5.bak' WITH CHECKSUM"
$env:DEEPSPROUT_V5_CONNECTION = "Server=localhost;Database=DeepSprout_Development;Trusted_Connection=True;Encrypt=True;TrustServerCertificate=True"
dotnet ef database update --context DeepSproutV5DbContext --project src/DeepSprout.Infrastructure --startup-project src/DeepSprout.Infrastructure
Remove-Item Env:DEEPSPROUT_V5_CONNECTION
```

## 8. Tests

```powershell
dotnet build src/DeepSprout.Web -o <scratch folder>      # or the normal bin when the dev server is stopped
$env:DEEPSPROUT_TEST_WEB_DLL = "<scratch folder>\DeepSprout.Web.dll"
node --use-system-ca --test --test-concurrency=1 tests/subscriptions-integration.test.mjs
```

The suite restores the verified backup into a disposable `DeepSproutOnboardingTest_<guid>` database, migrates it, runs the app with enforcement off, on, and off again, drives real Stripe-hosted Checkout (Playwright on installed Chrome), test clocks, signed webhooks and the real JoPACC Sandbox, captures screenshots at 390, 768, 1366 and 1920 px, writes sanitised Sandbox evidence (`sandbox-evidence.json`), and drops the database. Results are in §9.

## 9. Results (22 December 2026)

| Check | Result |
|---|---|
| Negative SQL tests on a fresh disposable database (`DeepSprout-v5-NEGATIVE-TESTS.sql`) | 69: 68 PASS, 1 INFO (T26, documented application rule), 0 FAIL |
| Migration on a restored copy of the development database, then on `DeepSprout_Development` itself (after a verified copy-only backup) | v5-lean-4 and v5-lean-5 applied; 63 tables; the existing Stripe row became PersonalPlus / Stripe; 42 people intact |
| `tests/subscriptions-integration.test.mjs` | **13 / 13 pass** (enforcement off → on → off, real Stripe and JoPACC Sandbox) |
| `tests/billing-integration.test.mjs` (Phase 9, adapted to the new pages) | **17 / 17 pass** |
| `tests/mvc-smoke.mjs` | pass: home, 28 routes, 107 local resources, custom 404 |
| `tests/client/page-wiring.test.cjs` | pass |

Recorded outcomes (`subscriptions-evidence/sandbox-evidence.json`):

| Scenario | Outcome |
|---|---|
| Stripe Plus monthly, hosted Checkout, card 4242 | Active only after the signed webhook; invoice 399 USD cents paid |
| Stripe Organization Growth yearly (forged price, amount, currency and status fields posted) | Active at 24900 cents; forged fields ignored |
| Stripe declined card 4000 0000 0000 0002; success URL with a forged session id | Nothing activated; cancelled Checkout → Expired |
| Stripe test clock +32 days; then a failing card | Renewal invoice paid; failed renewal → PastDue → entitlement back to Free → deleted → Cancelled |
| Billing portal | Opens on `billing.stripe.com` for the owner's own customer |
| Webhook unsigned / wrong secret / duplicate | 400 / 400 / one row with DeliveryCount 2 (unknown object → Ignored) |
| JoPACC Sandbox initiation + confirmation (2.829 JOD) | `Accepted`; messageId and confirmationId stored; never activated; second click reused the same attempt; another user gets 404/405; expiry → Expired; cancel → Cancelled |
| SIMULATED JoPACC final results (loopback stub) | Settled → Paid and Active; wrong amount → stays Pending; renewal extends the period; lapsed period → Free; Rejected → Failed |
| Enforcement ON, Free: two reminders at once | one 200, one 403 (`X-DeepSprout-Plan-Limit: plus`) |
| Enforcement ON, Free: 6 concurrent Azm requests at 14 of 15 | one 200, five 403; counter never above 15 |
| Enforcement ON, Free at 15 of 15: a crisis message | 200 safety answer (never limited) |
| Enforcement ON, Free: voice at 3 minutes; Shield 4 sites; second extra practice this week; smart automation | 403 each |
| Enforcement ON, Plus: 3 reminders, smart automation, 5 Shield sites | 200 each |
| Enforcement ON, Starter (Nebras, 3 running Initiatives): publish a 4th; cross-Initiative report; approval at 30 enrollments | 403 / 403 / 403 (one-Initiative report 200; running Initiatives unchanged) |
| Enforcement ON, Growth (Green Horizons): second outdoor activity; cross-Initiative report | 200 / 200; after Growth was cancelled in Stripe, a third activity → 403; confirmed bookings untouched |
| Enforcement OFF again | the refused approval, extra reminders, smart automation and five Shield sites → 200 |
| Rendering at 390, 768, 1366 and 1920 px (installed Chrome via Playwright) for 8 pages | no horizontal overflow; screenshots in `subscriptions-evidence/` |

**Not demonstrated by an automated test** (implemented and code-reviewed; listed so nothing is overstated):

- the confirmed-bookings limit (the showcase activity's booking preconditions made a controlled booking impractical);
- the organization's shared staff Azm allowance (same `TryUse` path as the personal allowance, which was tested under concurrency);
- the Insights comparison gate and the every-other-week routine gate;
- the Shield page's client-side site limit (the server-side limit was tested).

## 10. Known limitations

- **JoPACC cannot complete a payment** against the current Sandbox: it never reports a final state. CliQ payments stay "awaiting verification" and expire. Production use needs JoPACC's documented final status values, real credentials and signing, and most likely a callback; none of these exist in the provided project or the Sandbox.
- JoPACC documents no cancel call, so cancelling only closes the attempt in DeepSprout.
- Digital Shield supports 10 fixed sites and one profile; "up to 50 sites" and multiple profiles need extension work.
- Audio Journeys, AI Growth Reports, Garden cosmetics and Growth reusable forms and templates are not built; they are labelled as planned on Pricing.
- Stripe access ends as soon as a subscription leaves Active (for example past due); there is no grace period.
- The Stripe portal allows cancellation at period end and payment method changes, not plan switching.
- Dates are shown in UTC.
