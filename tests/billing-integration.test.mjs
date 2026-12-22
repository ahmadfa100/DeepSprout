// Phase 9 — Stripe Sandbox subscriptions, end to end.
// Runs against a disposable SQL database, a real HTTPS test host, the real Stripe Sandbox configured in
// DeepSprout.Web User Secrets, the Stripe CLI listener and Stripe-hosted Checkout (Playwright).
// Run from the repository root after building:  node --use-system-ca --test tests/billing-integration.test.mjs
// Secrets are read from User Secrets and never printed.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const web = join(root, 'src', 'DeepSprout.Web');
const database = 'DeepSproutBillingTest_' + randomUUID().replaceAll('-', '');
const connection = `Server=localhost;Database=${database};Integrated Security=True;Encrypt=True;TrustServerCertificate=True`;
const artifacts = process.env.DEEPSPROUT_BILLING_ARTIFACTS || join(tmpdir(), 'deepsprout-billing-artifacts');
const pricing = '/pricing';
// v5-lean-5: Pricing links to the checkout review page, which holds the checkout form.
const review = plan => '/billing/checkout?plan=plus&interval=' + plan;
const register = '/register';
const login = '/login';
const password = 'Billing-test-1234!';
const signingKey = randomUUID() + randomUUID();
const events = ['checkout.session.completed', 'checkout.session.expired', 'customer.subscription.created',
  'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.paid', 'invoice.payment_failed'];
// The Stripe CLI installed through npm is a .cmd shim on Windows; spawn the real executable it wraps.
const npmStripe = join(process.env.APPDATA || '', 'npm', 'node_modules', '@stripe', 'cli', 'node_modules', '@stripe', 'cli-win32-x64', 'bin', 'stripe.exe');
const stripeCli = process.env.STRIPE_CLI || (existsSync(npmStripe) ? npmStripe : 'stripe');
let origin, keys, host, listener, browser, secrets, webhookSecret, hostOutput = '';
const people = {};
const cleanupClocks = [];
const cleanupSubscriptions = [];

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────
async function userSecrets() {
  const file = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Microsoft', 'UserSecrets',
    '4180b84a-6c5a-4187-b594-a9a0a7aeec28', 'secrets.json');
  const json = JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, ''));
  const value = key => json[key] ?? key.split(':').reduce((node, part) => node?.[part], json);
  return { key: value('Stripe:SecretKey'), monthly: value('Stripe:MonthlyPriceId'), annual: value('Stripe:AnnualPriceId') };
}

async function stripe(path, params, method = params ? 'POST' : 'GET') {
  const response = await fetch('https://api.stripe.com' + path, {
    method, headers: { Authorization: 'Bearer ' + secrets.key, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params ? new URLSearchParams(params) : undefined
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`Stripe ${method} ${path.split('?')[0]} failed: ${body.error?.code || body.error?.type}`);
  return body;
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function sql(query) {
  const { stdout } = await run('sqlcmd', ['-S', 'localhost', '-E', '-C', '-I', '-d', database, '-b', '-h', '-1', '-W',
    '-Q', 'SET NOCOUNT ON; ' + query], { cwd: root });
  return stdout.trim();
}

async function waitFor(check, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await check();
    if (last) return last;
    await delay(1000);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function sign(payload, secret, timestamp = Math.floor(Date.now() / 1000)) {
  return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex')}`;
}

function postWebhook(payload, signature) {
  return fetch(origin + '/api/billing/stripe-webhook', {
    method: 'POST', body: payload,
    headers: { 'Content-Type': 'application/json', ...(signature && { 'Stripe-Signature': signature }) }
  });
}

function startHost() {
  const child = spawn('dotnet', [process.env.DEEPSPROUT_TEST_WEB_DLL || 'bin/Debug/net10.0/DeepSprout.Web.dll', '--urls', origin], {
    cwd: web, windowsHide: true, env: {
      ...process.env, ASPNETCORE_ENVIRONMENT: 'Development', DOTNET_ENVIRONMENT: 'Development',
      ConnectionStrings__DeepSprout: connection, DataProtection__KeyDirectory: keys,
      Jwt__Issuer: 'BillingIntegration', Jwt__Audience: 'BillingIntegration', Jwt__SigningKey: signingKey,
      Stripe__PublicOrigin: origin, Stripe__WebhookSecret: webhookSecret,
      Gemini__ApiKey: '', Smtp__Host: '', InstitutionEvidence__Directory: keys + '-evidence', InstitutionEvidence__ClamScanPath: ''
    }
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { hostOutput = (hostOutput + data).slice(-6000); });
  return child;
}

async function waitForHost() {
  for (let i = 0; i < 90; i++) {
    if (host.exitCode !== null) break;
    const response = await fetch(origin + pricing).catch(() => null);
    if (response?.status === 200) return;
    await delay(500);
  }
  throw new Error('Test host did not start:\n' + hostOutput.replaceAll(/whsec_\w+/g, 'whsec_[redacted]'));
}

async function stopHost() {
  if (!host || host.exitCode !== null) return;
  host.kill();
  await once(host, 'exit').catch(() => {});
}

function session() {
  const cookies = new Map();
  async function request(path, options = {}) {
    const response = await fetch(origin + path, {
      ...options, redirect: 'manual', headers: { Cookie: [...cookies.values()].join('; '), ...options.headers }
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0];
      cookies.set(pair.split('=', 1)[0], pair);
    }
    return response;
  }
  const token = async path => (await (await request(path)).text())
    .match(/name="__RequestVerificationToken"[^>]+value="([^"]+)"/)?.[1];
  return {
    request, cookies,
    async signIn(email, name, create) {
      const path = create ? register : login;
      const csrf = await token(path);
      assert.ok(csrf, 'Identity form must issue an antiforgery token');
      const response = await request(path, { method: 'POST', body: new URLSearchParams({
        DisplayName: name, Email: email, Password: password, ConfirmPassword: password, AcceptTerms: 'true',
        __RequestVerificationToken: csrf
      }) });
      assert.equal(response.status, 302, 'sign-in must redirect');
    },
    async checkout(fields, page = review('monthly')) {
      const csrf = await token(page);
      assert.ok(csrf, page + ' must render an antiforgery token');
      return request('/billing/checkout', { method: 'POST', body: new URLSearchParams({ __RequestVerificationToken: csrf, ...fields }) });
    },
    async post(path, page) {
      const csrf = await token(page);
      assert.ok(csrf, `${page} must render an antiforgery token`);
      return request(path, { method: 'POST', body: new URLSearchParams({ __RequestVerificationToken: csrf }) });
    }
  };
}

async function person(key, admin = false) {
  const email = `billing-${key}-${randomUUID().slice(0, 8)}@example.test`;
  const account = session();
  await account.signIn(email, `Billing ${key.toUpperCase()}`, true);
  const id = Number(await sql(`SELECT u.PersonId FROM AspNetUsers u WHERE u.NormalizedEmail = UPPER('${email}')`));
  await sql(`UPDATE AspNetUsers SET EmailConfirmed = 1 WHERE PersonId = ${id}` +
    (admin ? `; UPDATE iam.Person SET PlatformRole = N'Admin' WHERE Id = ${id}` : ''));
  people[key] = { account, id, email };
  return people[key];
}

const rows = async (personId, extra = '') => {
  const text = await sql(`SELECT Status + '|' + PlanInterval + '|' + ISNULL(StripeSubscriptionId,'') + '|' + ISNULL(StripeCheckoutSessionId,'') + '|' +
    StripeCustomerId + '|' + CAST(CancelAtPeriodEnd AS varchar(1)) + '|' + CAST(Id AS varchar(20)) FROM billing.Subscription WHERE PersonId = ${personId} ${extra} ORDER BY Id`);
  return text ? text.split(/\r?\n/).map(line => {
    const [status, plan, subscription, checkout, customer, ending, id] = line.split('|');
    return { status, plan, subscription, checkout, customer, ending: ending === '1', id: Number(id) };
  }) : [];
};
const payments = async personId => {
  const text = await sql(`SELECT p.Status + '|' + CAST(p.AmountMinor AS varchar(12)) + '|' + ISNULL(p.BillingReason,'') + '|' + p.StripeInvoiceId FROM billing.Payment p
    JOIN billing.Subscription s ON s.Id = p.SubscriptionId WHERE s.PersonId = ${personId} ORDER BY p.Id`);
  return text ? text.split(/\r?\n/).map(line => { const [status, amount, reason, invoice] = line.split('|'); return { status, amount: Number(amount), reason, invoice }; }) : [];
};

async function browserFor(account, viewport = { width: 1366, height: 900 }) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport });
  const auth = account.cookies.get('DeepSproutAuth');
  if (auth) await context.addCookies([{ name: 'DeepSproutAuth', value: auth.split('=').slice(1).join('='), url: origin }]);
  return context;
}

async function shot(page, name) {
  await page.screenshot({ path: join(artifacts, name + '.png'), fullPage: true }).catch(() => {});
}

// Stripe-hosted Checkout renders its payment form inside a Stripe Elements iframe.
async function checkoutFrame(page) {
  await page.waitForURL(/checkout.stripe.com/, { timeout: 60_000 });
  return waitFor(async () => {
    for (const frame of page.frames()) if (await frame.locator('#payment-numberInput').count().catch(() => 0)) return frame;
    return null;
  }, 'the Stripe Checkout card form', 60_000);
}

// Fills Stripe-hosted Checkout with an official Stripe test card and submits it.
async function payOnStripe(page, card, label) {
  const frame = await checkoutFrame(page);
  await frame.locator('#payment-numberInput').fill(card);
  await frame.locator('#payment-expiryInput').fill('12 / 34');
  await frame.locator('#payment-cvcInput').fill('123');
  for (const [selector, value] of [['#payment-nameInput', 'DeepSprout Billing Test'], ['#payment-postalCodeInput', '10001']]) {
    const field = frame.locator(selector);
    if (await field.isVisible().catch(() => false)) await field.fill(value);
  }
  const saveWithLink = frame.locator('#payment-linkOptInInput');
  if (await saveWithLink.isVisible().catch(() => false) && await saveWithLink.isChecked()) await saveWithLink.uncheck();
  await shot(page, label + '-stripe-filled');
  await frame.locator('[data-testid="payment-form-submit-button"]').click();
  return frame;
}

// A subscription on a Stripe test clock, linked exactly like Checkout links it (customer + subscription metadata).
async function clockSubscription(key) {
  const owner = await person(key);
  const clock = await stripe('/v1/test_helpers/test_clocks', { frozen_time: String(Math.floor(Date.now() / 1000)), name: 'DeepSprout billing ' + key });
  cleanupClocks.push(clock.id);
  const customer = await stripe('/v1/customers', { email: owner.email, test_clock: clock.id, payment_method: 'pm_card_visa',
    'invoice_settings[default_payment_method]': 'pm_card_visa', 'metadata[deepsprout_person_id]': String(owner.id) });
  const rowId = Number(await sql(`INSERT billing.Subscription (PersonId, PlanInterval, Status, StripeCustomerId, StripePriceId, UnitAmountMinor)
    OUTPUT inserted.Id VALUES (${owner.id}, N'Monthly', N'Pending', '${customer.id}', '${secrets.monthly}', 399)`));
  const subscription = await stripe('/v1/subscriptions', { customer: customer.id, 'items[0][price]': secrets.monthly,
    'metadata[deepsprout_subscription_id]': String(rowId), 'metadata[deepsprout_person_id]': String(owner.id) });
  await waitFor(async () => (await rows(owner.id)).find(row => row.status === 'Active' && row.subscription === subscription.id), `${key} linked`);
  await waitFor(async () => (await payments(owner.id)).some(row => row.status === 'Paid'), `${key} first invoice`);
  return { owner, clock, customer, subscription };
}

async function advance(clock, days) {
  const target = (await stripe('/v1/test_helpers/test_clocks/' + clock.id)).frozen_time + days * 86400;
  await stripe(`/v1/test_helpers/test_clocks/${clock.id}/advance`, { frozen_time: String(target) });
  await waitFor(async () => (await stripe('/v1/test_helpers/test_clocks/' + clock.id)).status === 'ready', 'test clock ready', 180_000);
}

// ── lifecycle ───────────────────────────────────────────────────────────────────────────────────────────
before(async () => {
  secrets = await userSecrets();
  assert.match(secrets.key ?? '', /^(sk|rk)_test_/, 'A Stripe Sandbox key must be configured in User Secrets');
  await mkdir(artifacts, { recursive: true });
  origin = `https://localhost:${await freePort()}`;
  keys = await mkdtemp(join(tmpdir(), 'DeepSproutBilling-'));
  webhookSecret = (await run(stripeCli, ['listen', '--print-secret'], { timeout: 60_000 })).stdout.trim();
  assert.match(webhookSecret, /^whsec_/, 'stripe listen --print-secret must return a signing secret');
  await run('dotnet', ['ef', 'database', 'update', '--no-build', '--context', 'DeepSproutV5DbContext',
    '--project', 'src/DeepSprout.Infrastructure', '--startup-project', 'src/DeepSprout.Infrastructure'],
  { cwd: root, timeout: 180_000, env: { ...process.env, DEEPSPROUT_V5_CONNECTION: connection } });
  host = startHost();
  await waitForHost();
  listener = spawn(stripeCli, ['listen', '--events', events.join(','), '--forward-to', origin + '/api/billing/stripe-webhook', '--skip-verify'],
    { windowsHide: true });
  let listenerOutput = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Stripe CLI listener did not start')), 60_000);
    for (const stream of [listener.stdout, listener.stderr]) stream.on('data', data => {
      listenerOutput = (listenerOutput + data).slice(-4000);
      if (listenerOutput.includes('Ready!')) { clearTimeout(timer); resolve(); }
    });
  });
  browser = await chromium.launch();
});

after(async () => {
  for (const id of cleanupSubscriptions) await stripe('/v1/subscriptions/' + id, undefined, 'DELETE').catch(() => {});
  for (const id of cleanupClocks) await stripe('/v1/test_helpers/test_clocks/' + id, undefined, 'DELETE').catch(() => {});
  await browser?.close();
  listener?.kill();
  await stopHost();
  if (process.env.DEEPSPROUT_KEEP_TEST_DATABASE !== '1')
    await run('sqlcmd', ['-S', 'localhost', '-E', '-C', '-b', '-Q', `IF DB_ID(N'${database}') IS NOT NULL BEGIN ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]; END`]).catch(() => {});
  if (keys) { await rm(keys, { recursive: true, force: true }); await rm(keys + '-evidence', { recursive: true, force: true }); }
});

// ── tests ───────────────────────────────────────────────────────────────────────────────────────────────
test('schema: 63 application tables, 4 billing tables (v5-lean-5), Identity intact', async () => {
  assert.equal(await sql(`SELECT COUNT(*) FROM sys.tables WHERE name NOT LIKE 'AspNet%' AND name <> '__EFMigrationsHistory'`), '63');
  assert.equal(await sql(`SELECT STRING_AGG(name, ',') WITHIN GROUP (ORDER BY name) FROM sys.tables WHERE SCHEMA_NAME(schema_id) = 'billing'`), 'Payment,Subscription,UsageCounter,WebhookEvent');
  assert.equal(await sql(`SELECT COUNT(*) FROM sys.tables WHERE name LIKE 'AspNet%'`), '7');
});

test('anonymous visitors cannot start Checkout or read Admin billing', async () => {
  const anonymous = session();
  const page = await (await anonymous.request(pricing)).text();
  assert.match(page, /Card via Stripe/);
  assert.ok(page.includes('href="/billing/checkout?plan=plus&amp;interval=annual"'), 'Premium defaults to the yearly checkout review');
  assert.match((await anonymous.request(review('monthly'))).headers.get('location'), /^\/login\?returnUrl=%2Fbilling%2Fcheckout%3Fplan%3Dplus%26interval%3Dmonthly/, 'paid plans send visitors through sign-in with a safe return');
  assert.doesNotMatch(page, /action="\/billing\/checkout"/, 'no checkout form for visitors');
  const checkout = await anonymous.request('/billing/checkout', { method: 'POST', body: new URLSearchParams({ plan: 'monthly' }) });
  assert.ok([302, 400, 401].includes(checkout.status) && !String(checkout.headers.get('location')).includes('stripe.com'));
  assert.equal((await anonymous.request('/api/admin/billing')).status, 401);
  assert.equal(await sql('SELECT COUNT(*) FROM billing.Subscription'), '0');
});

test('checkout input: CSRF enforced, plan allow-list, forged price/amount/person ignored', async () => {
  const a = await person('a');
  const b = await person('b');
  const noToken = await a.account.request('/billing/checkout', { method: 'POST', body: new URLSearchParams({ plan: 'monthly' }) });
  assert.equal(noToken.status, 400, 'a checkout without the antiforgery token is refused');
  // (Probed with B: each attempt counts toward the 10-per-10-minutes checkout rate limit.)
  for (const plan of ['weekly', secrets.monthly, 'price_1Forged', '']) assert.equal((await b.account.checkout({ plan })).status, 400, `plan "${plan}" is refused`);
  assert.equal(await sql('SELECT COUNT(*) FROM billing.Subscription'), '0');

  const forged = await a.account.checkout({ plan: 'monthly', price: 'price_1Forged', priceId: 'price_1Forged', amount: '1', currency: 'eur',
    personId: String(b.id), PersonId: String(b.id), customer: 'cus_forged', status: 'Active' });
  assert.equal(forged.status, 302);
  const url = new URL(forged.headers.get('location'));
  assert.equal(url.host, 'checkout.stripe.com');
  const [row] = await rows(a.id);
  assert.equal(row.status, 'Pending');
  assert.equal(await sql(`SELECT COUNT(*) FROM billing.Subscription WHERE PersonId = ${b.id}`), '0', 'a forged PersonId never creates a row for someone else');
  const checkout = await stripe(`/v1/checkout/sessions/${row.checkout}?expand[]=line_items`);
  assert.equal(checkout.livemode, false);
  assert.equal(checkout.mode, 'subscription');
  assert.equal(checkout.line_items.data[0].price.id, secrets.monthly, 'the server chose the configured monthly price');
  assert.equal(checkout.amount_total, 399);
  assert.equal(checkout.currency, 'usd');
  assert.equal(checkout.customer, row.customer);
  assert.equal(checkout.metadata.deepsprout_person_id, String(a.id));
  const customer = await stripe('/v1/customers/' + row.customer);
  assert.equal(customer.metadata.deepsprout_person_id, String(a.id));
  assert.equal(customer.email, a.email, 'the Stripe customer uses the verified account email, not browser input');
});

test('double clicks and concurrent requests reuse one Checkout', async () => {
  const { account, id } = people.a;
  const responses = await Promise.all([1, 2, 3].map(() => account.checkout({ plan: 'monthly' })));
  const locations = new Set(responses.map(response => response.headers.get('location')));
  assert.deepEqual(responses.map(response => response.status), [302, 302, 302]);
  assert.equal(locations.size, 1, 'every click opens the same Stripe Checkout');
  assert.equal((await rows(id)).length, 1, 'exactly one pending subscription row');
});

test('REAL SANDBOX: monthly Checkout with a test card → webhook → Active Plus', async () => {
  const { account, id } = people.a;
  const context = await browserFor(account);
  const page = await context.newPage();
  await page.goto(origin + pricing);
  await shot(page, 'pricing-pending-desktop');
  await page.goto(origin + review('monthly'));
  await page.locator('[data-checkout-form] button[type=submit]').click();
  await payOnStripe(page, '4242424242424242', 'monthly');
  await page.waitForURL(/\/billing\/checkout\/return\?session_id=cs_test_/, { timeout: 90_000 });
  await page.getByText('DeepSprout Plus is active').waitFor({ timeout: 90_000 });
  await shot(page, 'checkout-return-active');
  const [row] = await rows(id);
  assert.equal(row.status, 'Active');
  assert.equal(row.plan, 'Monthly');
  assert.match(row.subscription, /^sub_/);
  const paid = await waitFor(async () => { const list = (await payments(id)).filter(item => item.status === 'Paid'); return list.length && list; }, 'monthly invoice');
  assert.deepEqual(paid.map(item => [item.amount, item.reason]), [[399, 'subscription_create']]);
  const subscription = await stripe('/v1/subscriptions/' + row.subscription);
  assert.equal(subscription.status, 'active');
  assert.equal(subscription.customer, row.customer);
  assert.equal(subscription.metadata.deepsprout_person_id, String(id));
  cleanupSubscriptions.push(row.subscription);
  await page.goto(origin + '/billing/subscription');
  await page.getByText('$3.99 / month').first().waitFor();
  await shot(page, 'my-subscription-active-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + pricing);
  await shot(page, 'pricing-subscribed-mobile');
  await page.goto(origin + '/billing/subscription');
  await shot(page, 'my-subscription-active-mobile');
  await context.close();
  // Pricing shows "Manage subscription" instead of a form; a hand-made POST is still refused.
  assert.ok(!(await (await account.request(pricing)).text()).includes('action="/billing/checkout"'), 'no checkout form for a subscribed member');
  const again = await account.checkout({ plan: 'annual' }, '/billing/subscription');
  assert.equal(again.headers.get('location'), '/billing/subscription?notice=already', 'an active member is sent to Manage, not a second Checkout');
  assert.equal((await rows(id)).length, 1);
});

test('a success redirect without a webhook activates nothing; other people cannot read the checkout', async () => {
  const b = people.b;
  const response = await b.account.checkout({ plan: 'monthly' });
  assert.equal(response.status, 302);
  const [pending] = await rows(b.id);
  const forged = await b.account.request('/billing/checkout/return?session_id=' + pending.checkout);
  const html = await forged.text();
  assert.match(html, /Confirming your payment/);
  assert.doesNotMatch(html, /Your Plus membership is active/);
  assert.equal((await rows(b.id))[0].status, 'Pending', 'reaching the success URL never activates Plus');
  const other = await (await people.a.account.request('/billing/checkout/return?session_id=' + pending.checkout)).text();
  assert.match(other, /find that checkout/, "A cannot see B's checkout");
  const status = await (await people.a.account.request('/billing/checkout/status?session_id=' + pending.checkout)).json();
  assert.equal(status.state, 'unknown');
});

test('REAL SANDBOX: cancelled Checkout closes the session and charges nothing', async () => {
  const b = people.b;
  const [pending] = await rows(b.id);
  const cancelled = await b.account.request('/billing/checkout/cancelled');
  assert.match(await cancelled.text(), /nothing was charged/);
  assert.equal((await rows(b.id))[0].status, 'Expired');
  assert.equal((await stripe('/v1/checkout/sessions/' + pending.checkout)).status, 'expired', 'the unpaid Stripe Checkout can no longer be paid');
  assert.deepEqual(await payments(b.id), []);
  await waitFor(async () => await sql(`SELECT COUNT(*) FROM billing.WebhookEvent WHERE EventType = 'checkout.session.expired'`) !== '0', 'checkout.session.expired webhook');
});

test('REAL SANDBOX: declined card, then retry → annual Plus, one paid invoice', async () => {
  const b = people.b;
  const context = await browserFor(b.account);
  const page = await context.newPage();
  await page.goto(origin + pricing);
  await page.goto(origin + review('annual'));
  await page.locator('[data-checkout-form] button[type=submit]').click();
  const frame = await payOnStripe(page, '4000000000000002', 'annual-declined');
  await frame.getByText(/declined/i).first().waitFor({ timeout: 60_000 });
  await shot(page, 'stripe-declined');
  assert.match(page.url(), /checkout\.stripe\.com/);
  const [, waiting] = await rows(b.id);
  assert.equal(waiting.status, 'Pending', 'a declined card leaves the subscription unconfirmed');
  assert.deepEqual(await payments(b.id), [], 'no phantom paid invoice');
  await frame.locator('#payment-numberInput').fill('4242424242424242');
  await frame.locator('[data-testid="payment-form-submit-button"]').click();
  await page.waitForURL(/\/billing\/checkout\/return/, { timeout: 90_000 });
  await page.getByText('DeepSprout Plus is active').waitFor({ timeout: 90_000 });
  await context.close();
  const live = (await rows(b.id)).find(row => row.status === 'Active');
  assert.equal(live.plan, 'Annual');
  cleanupSubscriptions.push(live.subscription);
  const paid = await waitFor(async () => { const list = (await payments(b.id)).filter(item => item.status === 'Paid'); return list.length && list; }, 'annual invoice');
  assert.deepEqual(paid.map(item => item.amount), [2999]);
});

test('webhook security: missing, invalid, stale and live-mode signatures are rejected', async () => {
  const body = JSON.stringify({ id: 'evt_forged', object: 'event', type: 'invoice.paid', created: Math.floor(Date.now() / 1000), livemode: false, data: { object: { id: 'in_forged', object: 'invoice' } } });
  assert.equal((await postWebhook(body)).status, 400, 'missing signature');
  assert.equal((await postWebhook(body, sign(body, 'whsec_' + 'x'.repeat(32)))).status, 400, 'signature from another endpoint or sandbox');
  assert.equal((await postWebhook(body + ' ', sign(body, webhookSecret))).status, 400, 'tampered body');
  assert.equal((await postWebhook(body, sign(body, webhookSecret, Math.floor(Date.now() / 1000) - 3600))).status, 400, 'stale timestamp (replay window)');
  const live = body.replace('"livemode":false', '"livemode":true');
  assert.equal((await postWebhook(live, sign(live, webhookSecret))).status, 400, 'live-mode events are refused');
  assert.equal(await sql(`SELECT COUNT(*) FROM billing.WebhookEvent WHERE StripeEventId = 'evt_forged'`), '0');
  // Correctly signed, but the object does not exist in this sandbox: recorded as ignored, nothing granted.
  const foreign = body.replace('evt_forged', 'evt_foreign_object');
  assert.equal((await postWebhook(foreign, sign(foreign, webhookSecret))).status, 200);
  assert.equal(await sql(`SELECT Status + ':' + ErrorCategory FROM billing.WebhookEvent WHERE StripeEventId = 'evt_foreign_object'`), 'Ignored:UnknownStripeObject');
});

test('REAL SANDBOX: replayed and out-of-order events change nothing', async () => {
  const a = people.a;
  const [row] = await rows(a.id);
  const [payment] = await payments(a.id);
  const list = await stripe('/v1/events?type=invoice.paid&limit=50');
  const event = list.data.find(item => item.data.object.id === payment.invoice);
  assert.ok(event, 'the real invoice.paid event exists in the sandbox');
  const payload = JSON.stringify(event);
  for (let i = 0; i < 2; i++) assert.equal((await postWebhook(payload, sign(payload, webhookSecret))).status, 200);
  assert.equal((await payments(a.id)).length, 1, 'a repeated invoice.paid never duplicates the payment');
  assert.ok(Number(await sql(`SELECT DeliveryCount FROM billing.WebhookEvent WHERE StripeEventId = '${event.id}'`)) >= 3);

  // Schedule cancellation, then deliver an older "not cancelling" snapshot under a new event id.
  assert.equal((await a.account.post('/billing/subscription/cancel', '/billing/subscription')).headers.get('location'), '/billing/subscription?notice=cancel-scheduled');
  assert.equal((await rows(a.id))[0].ending, true);
  assert.equal((await stripe('/v1/subscriptions/' + row.subscription)).cancel_at_period_end, true);
  const created = (await stripe('/v1/events?type=customer.subscription.created&limit=50')).data.find(item => item.data.object.id === row.subscription);
  const stale = JSON.stringify({ ...created, id: 'evt_reordered_' + randomUUID().slice(0, 8), type: 'customer.subscription.updated' });
  assert.equal(created.data.object.cancel_at_period_end, false);
  assert.equal((await postWebhook(stale, sign(stale, webhookSecret))).status, 200);
  assert.equal((await rows(a.id))[0].ending, true, 'an old snapshot cannot restore the obsolete state');
  await waitFor(async () => await sql(`SELECT COUNT(*) FROM billing.WebhookEvent WHERE EventType = 'customer.subscription.updated' AND Status = 'Processed'`) !== '0', 'real update webhook');
  assert.equal((await rows(a.id))[0].ending, true);
  const html = await (await a.account.request('/billing/subscription')).text();
  assert.match(html, /Ends at period end/);
  assert.match(html, /Keep my subscription/);
});

test('user isolation: own data only, own cancellation only, no Admin access', async () => {
  const a = people.a, b = people.b;
  const aPage = await (await a.account.request('/billing/subscription')).text();
  assert.match(aPage, /\$3\.99 \/ month/);
  assert.doesNotMatch(aPage, /Plus Annual/, "A never sees B's annual plan");
  const before = (await rows(b.id)).find(row => row.status === 'Active');
  await a.account.post('/billing/subscription/resume', '/billing/subscription');
  assert.equal((await rows(a.id))[0].ending, false, 'A can withdraw their own cancellation');
  assert.equal((await rows(b.id)).find(row => row.status === 'Active').ending, before.ending, "A's actions never touch B");
  assert.equal((await stripe('/v1/subscriptions/' + before.subscription)).cancel_at_period_end, false);
  await a.account.post('/billing/subscription/cancel', '/billing/subscription');
  assert.equal((await rows(a.id))[0].ending, true);
  assert.equal((await a.account.request('/api/admin/billing')).status, 403);
  const forged = await a.account.request('/billing/subscription/cancel', { method: 'POST', body: new URLSearchParams({ personId: String(b.id) }) });
  assert.equal(forged.status, 400, 'no antiforgery token, no change');
});

test('unknown Stripe customers never grant membership', async () => {
  const customer = await stripe('/v1/customers', { email: 'unlinked@example.test', payment_method: 'pm_card_visa', 'invoice_settings[default_payment_method]': 'pm_card_visa' });
  const subscription = await stripe('/v1/subscriptions', { customer: customer.id, 'items[0][price]': secrets.monthly });
  cleanupSubscriptions.push(subscription.id);
  await waitFor(async () => Number(await sql(`SELECT COUNT(*) FROM billing.WebhookEvent WHERE ErrorCategory = 'UnknownSubscription'`)) >= 2, 'ignored unknown events');
  assert.equal(await sql(`SELECT COUNT(*) FROM billing.Subscription WHERE StripeCustomerId = '${customer.id}' OR StripeSubscriptionId = '${subscription.id}'`), '0');
});

test('REAL SANDBOX test clock: renewal creates one paid invoice; cancellation at period end ends Plus', async () => {
  const { owner, clock, subscription } = await clockSubscription('c');
  await advance(clock, 32);
  const renewed = await waitFor(async () => { const list = (await payments(owner.id)).filter(item => item.status === 'Paid'); return list.length === 2 && list; }, 'renewal invoice', 120_000);
  assert.deepEqual(renewed.map(item => item.reason), ['subscription_create', 'subscription_cycle']);
  assert.equal(new Set(renewed.map(item => item.invoice)).size, 2);
  const event = (await stripe('/v1/events?type=invoice.paid&limit=50')).data.find(item => item.data.object.id === renewed[1].invoice);
  const payload = JSON.stringify(event);
  assert.equal((await postWebhook(payload, sign(payload, webhookSecret))).status, 200);
  assert.equal((await payments(owner.id)).length, 2, 'duplicate renewal webhook adds nothing');

  assert.equal((await owner.account.post('/billing/subscription/cancel', '/billing/subscription')).status, 302);
  assert.equal((await rows(owner.id))[0].ending, true);
  await advance(clock, 32);
  await waitFor(async () => (await rows(owner.id))[0].status === 'Cancelled', 'subscription ended at period end', 120_000);
  assert.equal(await sql(`SELECT CASE WHEN EndedAtUtc IS NOT NULL THEN 1 ELSE 0 END FROM billing.Subscription WHERE StripeSubscriptionId = '${subscription.id}'`), '1');
  assert.equal((await payments(owner.id)).filter(item => item.status === 'Paid').length, 2, 'no charge after cancellation; history kept');
  const page = await (await owner.account.request('/billing/subscription')).text();
  assert.match(page, /Free includes the complete recovery journey/);
  assert.match(page, /Payment history/);
  const recovery = await owner.account.request('/member/recovery-plan');
  assert.equal(recovery.status, 200, 'Free core features stay available after Plus ends');
});

test('REAL SANDBOX test clock: failed renewal moves the subscription to Past due', async () => {
  const { owner, clock, customer } = await clockSubscription('d');
  const failing = await stripe('/v1/payment_methods/pm_card_chargeCustomerFail/attach', { customer: customer.id });
  await stripe('/v1/customers/' + customer.id, { 'invoice_settings[default_payment_method]': failing.id });
  await advance(clock, 32);
  await waitFor(async () => (await payments(owner.id)).some(item => item.status === 'Failed'), 'failed renewal invoice', 120_000);
  await waitFor(async () => (await rows(owner.id))[0].status === 'PastDue', 'past due status', 120_000);
  const page = await (await owner.account.request('/billing/subscription')).text();
  assert.match(page, /Payment past due/);
  assert.match(page, />Failed</);
  assert.equal((await owner.account.request('/garden')).status, 200, 'Garden stays available');
});

test('Platform Admin sees SQL-backed Sandbox metrics', async () => {
  const admin = await person('admin', true);
  const response = await admin.account.request('/api/admin/billing');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.label, 'Stripe Sandbox — Demo Financial Data');
  const m = data.metrics;
  assert.equal(m.activeSubscriptions, 2);
  assert.equal(m.monthlyActive, 1);
  assert.equal(m.annualActive, 1);
  assert.equal(m.cancelScheduled, 1);
  assert.equal(m.pastDueOrUnpaid, 1);
  assert.equal(m.successfulPayments, 5);
  assert.equal(m.grossCollectedMinor, 399 + 2999 + 399 * 2 + 399);
  assert.equal(m.mrrEstimateMinor, Math.round(399 + 2999 / 12));
  assert.ok(m.failedPayments >= 1);
  assert.equal(data.webhooks.failed, 0, 'no webhook stayed failed');
  assert.ok(data.payments.every(row => !('stripeInvoiceId' in row) && !('stripeCustomerId' in row)), 'no Stripe identifiers or payment details exposed');
  const context = await browserFor(admin.account);
  const page = await context.newPage();
  await page.goto(origin + '/workspaces?community=live#/admin/billing');
  await page.getByText('Gross Sandbox collected').waitFor({ timeout: 30_000 });
  await shot(page, 'admin-billing-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, 'admin-billing-mobile');
  await context.close();
});

test('Stripe never grants roles or permissions', async () => {
  const ids = ['a', 'b', 'c', 'd'].map(key => people[key].id).join(',');
  assert.equal(await sql(`SELECT COUNT(*) FROM iam.Person WHERE Id IN (${ids}) AND PlatformRole IS NOT NULL`), '0');
  assert.equal(await sql(`SELECT COUNT(*) FROM AspNetUserRoles r JOIN AspNetUsers u ON u.Id = r.UserId WHERE u.PersonId IN (${ids})`), '0');
  assert.equal(await sql(`SELECT COUNT(*) FROM org.OrganizationMember WHERE PersonId IN (${ids})`), '0');
});

test('persistence: subscription survives logout, sign-in and an application restart', async () => {
  const a = people.a;
  await stopHost();
  host = startHost();
  await waitForHost();
  const fresh = session();
  await fresh.signIn(a.email, '', false);
  const html = await (await fresh.request('/billing/subscription')).text();
  assert.match(html, /\$3\.99 \/ month/);
  assert.match(html, /Ends at period end/);
  assert.match(html, /\$3\.99</);
  const pricingHtml = await (await fresh.request(pricing)).text();
  assert.match(pricingHtml, /Your plan/);
  assert.match(pricingHtml, /Manage subscription/);
});
