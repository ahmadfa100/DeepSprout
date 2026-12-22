// Subscriptions, entitlements, Stripe Sandbox and JoPACC/CliQ Sandbox, end to end (v5-lean-5).
//
// Runs on a DISPOSABLE database restored from a verified copy-only backup of the development database (realistic
// Individuals, Institutions, Coaches, Supervisors and Students), migrated, used, and dropped afterwards.
// Real services: Stripe Sandbox (hosted Checkout via Playwright, test clocks, Stripe CLI listener), JoPACC Sandbox.
// One clearly labelled SIMULATED part: a loopback stub that answers like JoPACC with a final result, because the real
// JoPACC Sandbox never reports one. It verifies DeepSprout's own state machine only, never "payment success".
//
//   node --use-system-ca --test tests/subscriptions-integration.test.mjs
//   DEEPSPROUT_SUBS_BACKUP=<.bak path>  (default: the 22 Dec 2026 pre-lean5 copy)  DEEPSPROUT_KEEP_TEST_DATABASE=1 keeps the DB.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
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
const backup = process.env.DEEPSPROUT_SUBS_BACKUP ||
  'C:\\Program Files\\Microsoft SQL Server\\MSSQL17.MSSQLSERVER\\MSSQL\\Backup\\DeepSprout_Development_pre_lean5_20261222.bak';
// The DeepSproutOnboardingTest_ prefix marks a disposable database; the server Shield API only runs on such databases.
const database = 'DeepSproutOnboardingTest_' + randomUUID().replaceAll('-', '');
const connection = `Server=localhost;Database=${database};Integrated Security=True;Encrypt=True;TrustServerCertificate=True`;
const artifacts = process.env.DEEPSPROUT_SUBS_ARTIFACTS || join(tmpdir(), 'deepsprout-subscriptions-artifacts');
const showcasePassword = process.env.DEEPSPROUT_SHOWCASE_PASSWORD || 'DeepSprout@2026!';
const newPassword = 'Subs-test-1234!';
const events = ['checkout.session.completed', 'checkout.session.expired', 'customer.subscription.created',
  'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.paid', 'invoice.payment_failed'];
const npmStripe = join(process.env.APPDATA || '', 'npm', 'node_modules', '@stripe', 'cli', 'node_modules', '@stripe', 'cli-win32-x64', 'bin', 'stripe.exe');
const stripeCli = process.env.STRIPE_CLI || (existsSync(npmStripe) ? npmStripe : 'stripe');
const dll = process.env.DEEPSPROUT_TEST_WEB_DLL || join(web, 'bin', 'Debug', 'net10.0', 'DeepSprout.Web.dll');
let origin, keys, host, listener, browser, secrets, hostOutput = '';
const evidence = [];          // Sanitised real Sandbox responses for the report.
const cleanupSubscriptions = [], cleanupClocks = [];

// ── helpers ───────────────────────────────────────────────────────────────────────────────────────────
async function userSecrets() {
  const file = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Microsoft', 'UserSecrets',
    '4180b84a-6c5a-4187-b594-a9a0a7aeec28', 'secrets.json');
  const json = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  const value = key => json[key] ?? key.split(':').reduce((node, part) => node?.[part], json);
  return { key: value('Stripe:SecretKey'), monthly: value('Stripe:MonthlyPriceId'), webhook: value('Stripe:WebhookSecret'),
    growthAnnual: value('Stripe:GrowthAnnualPriceId') };
}
async function stripe(path, params, method = params ? 'POST' : 'GET') {
  const response = await fetch('https://api.stripe.com' + path, { method,
    headers: { Authorization: 'Bearer ' + secrets.key, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params ? new URLSearchParams(params) : undefined });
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
async function sql(query, db = database) {
  const { stdout } = await run('sqlcmd', ['-S', 'localhost', '-E', '-C', '-I', '-d', db, '-b', '-h', '-1', '-W', '-s', '|',
    '-Q', 'SET NOCOUNT ON; ' + query], { cwd: root, maxBuffer: 1 << 24 });
  return stdout.trim();
}
async function waitFor(check, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await check(); if (value) return value; await delay(1000); }
  throw new Error('Timed out waiting for ' + label);
}
const sign = (payload, secret, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`;
const base64Version = async (table, where) => Buffer.from(await sql(`SELECT CONVERT(varchar(64), CAST(RowVersion AS varbinary(8)), 2) FROM ${table} WHERE ${where}`), 'hex').toString('base64');

function startHost(env = {}, url = origin) {
  hostOutput = '';
  const child = spawn('dotnet', [dll, '--urls', url, '--contentRoot', web], {
    cwd: web, windowsHide: true, env: {
      ...process.env, ASPNETCORE_ENVIRONMENT: 'Development', DOTNET_ENVIRONMENT: 'Development',
      ConnectionStrings__DeepSprout: connection, DataProtection__KeyDirectory: keys, AllowedHosts: '*',
      Stripe__PublicOrigin: url, Stripe__WebhookSecret: secrets.webhook, JoPacc__Enabled: 'true',
      Shield__DisposableVerification: 'true', Smtp__Host: '', Gemini__ApiKey: '',
      Azm__RemindersEnabled: 'false', InstitutionEvidence__Directory: keys + '-evidence', InstitutionEvidence__ClamScanPath: '',
      ...env
    }
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { hostOutput = (hostOutput + data).slice(-8000); });
  return child;
}
async function waitForHost(child, url = origin) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) break;
    if ((await fetch(url + '/pricing').catch(() => null))?.status === 200) return;
    await delay(500);
  }
  throw new Error('Test host did not start:\n' + hostOutput.replaceAll(/whsec_\w+|sk_test_\w+/g, '[redacted]'));
}
async function stopHost(child = host) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await once(child, 'exit').catch(() => {});
}
async function restartHost(env) {
  await stopHost();
  host = startHost(env);
  await waitForHost(host);
}

function session(base = () => origin) {
  const cookies = new Map();
  async function request(path, options = {}) {
    const response = await fetch(base() + path, { ...options, redirect: 'manual',
      headers: { Cookie: [...cookies.values()].join('; '), ...options.headers } });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0];
      cookies.set(pair.split('=', 1)[0], pair);
    }
    return response;
  }
  const token = async path => (await (await request(path)).text()).match(/name="__RequestVerificationToken"[^>]+value="([^"]+)"/)?.[1];
  const self = {
    request, cookies, token,
    async login(email, password = showcasePassword) {
      const csrf = await token('/login');
      const response = await request('/login', { method: 'POST', body: new URLSearchParams({ Email: email, Password: password, __RequestVerificationToken: csrf }) });
      assert.equal(response.status, 302, 'sign-in must redirect for ' + email);
      return self;
    },
    async register(email, name) {
      const csrf = await token('/register');
      const response = await request('/register', { method: 'POST', body: new URLSearchParams({ DisplayName: name, Email: email,
        Password: newPassword, ConfirmPassword: newPassword, AcceptTerms: 'true', __RequestVerificationToken: csrf }) });
      assert.equal(response.status, 302);
      return self;
    },
    async form(path, fields = {}, page = '/billing/subscription') {
      // A page that renders a form gives its token; otherwise (accounts that cannot open that page) the API token
      // from /api/azm/status is sent in the RequestVerificationToken header, which antiforgery accepts too.
      const csrf = await token(page);
      if (csrf) return request(path, { method: 'POST', body: new URLSearchParams({ __RequestVerificationToken: csrf, ...fields }) });
      const status = await (await request('/api/azm/status')).json();
      assert.ok(status.requestToken, 'an antiforgery token is available');
      return request(path, { method: 'POST', headers: { RequestVerificationToken: status.requestToken }, body: new URLSearchParams(fields) });
    },
    // JSON APIs: antiforgery request token from /api/azm/status (stores the cookie token too).
    async api(path, method = 'GET', body) {
      const status = await (await request('/api/azm/status')).json();
      return request(path, { method, headers: { 'Content-Type': 'application/json', RequestVerificationToken: status.requestToken },
        body: body === undefined ? undefined : JSON.stringify(body) });
    }
  };
  return self;
}
const personId = email => sql(`SELECT Id FROM iam.Person WHERE NormalizedEmail = UPPER('${email}')`).then(Number);
async function freshIndividual(key) {
  const email = `subs-${key}-${randomUUID().slice(0, 8)}@example.test`;
  const account = await session().register(email, 'Subs ' + key);
  const id = await personId(email);
  await sql(`UPDATE AspNetUsers SET EmailConfirmed = 1 WHERE PersonId = ${id}`);
  return { account: await session().login(email, newPassword), id, email };
}
const subscriptions = (where) => sql(`SELECT PlanCode+'|'+Provider+'|'+Status+'|'+Currency+'|'+CAST(UnitAmountMinor AS varchar)+'|'+ISNULL(StripeSubscriptionId,'')+'|'+CAST(Id AS varchar) FROM billing.Subscription WHERE ${where} ORDER BY Id`)
  .then(text => text ? text.split(/\r?\n/).map(line => { const [plan, provider, status, currency, amount, sub, id] = line.split('|'); return { plan, provider, status, currency, amount: Number(amount), sub, id: Number(id) }; }) : []);
const payments = where => sql(`SELECT p.Provider+'|'+p.Status+'|'+CAST(p.AmountMinor AS varchar)+'|'+ISNULL(p.BillingReason,'')+'|'+ISNULL(CAST(p.IdempotencyKey AS varchar(36)),'')+'|'+ISNULL(p.ProviderMessageId,'')+'|'+ISNULL(p.ProviderConfirmationId,'')+'|'+ISNULL(p.ProviderResult,'') FROM billing.Payment p JOIN billing.Subscription s ON s.Id = p.SubscriptionId WHERE ${where} ORDER BY p.Id`)
  .then(text => text ? text.split(/\r?\n/).map(line => { const [provider, status, amount, reason, key, message, confirmation, result] = line.split('|'); return { provider, status, amount: Number(amount), reason, key, message, confirmation, result }; }) : []);
// A refused POST ends in 404; the app re-executes it against the GET-only /not-found page, so it arrives as 405.
const refused = response => [404, 405].includes(response.status);
const entitlement = async account => (await (await account.request('/api/entitlements')).json());

async function payOnStripe(page, card, label) {
  await page.waitForURL(/checkout.stripe.com/, { timeout: 60_000 });
  const frame = await waitFor(async () => {
    for (const f of page.frames()) if (await f.locator('#payment-numberInput').count().catch(() => 0)) return f;
    return null;
  }, 'the Stripe Checkout card form', 60_000);
  await frame.locator('#payment-numberInput').fill(card);
  await frame.locator('#payment-expiryInput').fill('12 / 34');
  await frame.locator('#payment-cvcInput').fill('123');
  for (const [selector, value] of [['#payment-nameInput', 'DeepSprout Subs Test'], ['#payment-postalCodeInput', '10001']]) {
    const field = frame.locator(selector);
    if (await field.isVisible().catch(() => false)) await field.fill(value);
  }
  const link = frame.locator('#payment-linkOptInInput');
  if (await link.isVisible().catch(() => false) && await link.isChecked()) await link.uncheck();
  await shot(page, label + '-stripe-filled');
  await frame.locator('[data-testid="payment-form-submit-button"]').click();
}
async function contextFor(account, viewport = { width: 1366, height: 900 }) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport });
  const auth = account?.cookies.get('DeepSproutAuth');
  if (auth) await context.addCookies([{ name: 'DeepSproutAuth', value: auth.split('=').slice(1).join('='), url: origin }]);
  return context;
}
async function shot(page, name) { await page.screenshot({ path: join(artifacts, name + '.png'), fullPage: true }).catch(() => {}); }

// Stripe checkout through the real hosted page; returns the subscription row once the webhook activated it.
async function stripeCheckout(account, fields, card, label) {
  const response = await account.form('/billing/checkout', { method: 'stripe', ...fields },
    `/billing/checkout?plan=${fields.plan}&interval=${fields.interval}${fields.organization ? '&organization=' + fields.organization : ''}`);
  assert.equal(response.status, 302, label + ' checkout must redirect');
  const url = new URL(response.headers.get('location'));
  assert.equal(url.host, 'checkout.stripe.com', label + ' must go to Stripe-hosted Checkout');
  const context = await contextFor(account);
  const page = await context.newPage();
  await page.goto(url.href);
  await payOnStripe(page, card, label);
  return { page, context };
}

// ── lifecycle ─────────────────────────────────────────────────────────────────────────────────────────
before(async () => {
  secrets = await userSecrets();
  // The listener signs with the Stripe CLI's own secret for this device; read it instead of trusting a stored copy.
  secrets.webhook = (await run(stripeCli, ['listen', '--print-secret'], { timeout: 60_000 })).stdout.trim();
  assert.match(secrets.webhook, /^whsec_/);
  assert.match(secrets.key ?? '', /^(sk|rk)_test_/, 'a Stripe Sandbox key is required');
  assert.ok(existsSync(dll), 'build first: ' + dll);
  await mkdir(artifacts, { recursive: true });
  origin = `https://localhost:${await freePort()}`;
  keys = await mkdtemp(join(tmpdir(), 'DeepSproutSubs-'));
  // Disposable copy of the verified backup.
  const files = (await sql(`RESTORE FILELISTONLY FROM DISK = N'${backup}'`, 'master')).split(/\r?\n/).map(line => line.split('|'));
  const dataDir = (await sql(`SELECT CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(400))`, 'master')).replace(/\\$/, '');
  const moves = files.map(([logical, physical]) => `MOVE N'${logical}' TO N'${dataDir}\\${database}_${logical}${physical.toLowerCase().endsWith('.ldf') ? '.ldf' : '.mdf'}'`).join(', ');
  await sql(`RESTORE DATABASE [${database}] FROM DISK = N'${backup}' WITH ${moves}, RECOVERY`, 'master');
  await run('dotnet', ['ef', 'database', 'update', '--no-build', '--context', 'DeepSproutV5DbContext',
    '--project', 'src/DeepSprout.Infrastructure', '--startup-project', 'src/DeepSprout.Infrastructure'],
  { cwd: root, timeout: 300_000, env: { ...process.env, DEEPSPROUT_V5_CONNECTION: connection } });
  host = startHost({ Subscriptions__EnforcementEnabled: 'false' });
  await waitForHost(host);
  listener = spawn(stripeCli, ['listen', '--events', events.join(','), '--forward-to', origin + '/api/billing/stripe-webhook', '--skip-verify'], { windowsHide: true });
  let listenerOutput = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Stripe CLI listener did not start')), 60_000);
    for (const stream of [listener.stdout, listener.stderr]) stream.on('data', data => {
      listenerOutput = (listenerOutput + data).slice(-4000);
      if (listenerOutput.includes('Ready!')) { clearTimeout(timer); resolve(); }
    });
  });
  browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
});

after(async () => {
  for (const id of cleanupSubscriptions) await stripe('/v1/subscriptions/' + id, undefined, 'DELETE').catch(() => {});
  for (const id of cleanupClocks) await stripe('/v1/test_helpers/test_clocks/' + id, undefined, 'DELETE').catch(() => {});
  await browser?.close();
  listener?.kill();
  await stopHost();
  writeFileSync(join(artifacts, 'sandbox-evidence.json'), JSON.stringify(evidence, null, 2));
  if (process.env.DEEPSPROUT_KEEP_TEST_DATABASE !== '1')
    await run('sqlcmd', ['-S', 'localhost', '-E', '-C', '-b', '-Q', `IF DB_ID(N'${database}') IS NOT NULL BEGIN ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]; END`]).catch(() => {});
  if (keys) { await rm(keys, { recursive: true, force: true }); await rm(keys + '-evidence', { recursive: true, force: true }); }
});

// ── 1. Schema and development mode ────────────────────────────────────────────────────────────────────
test('schema: 63 application tables, billing.UsageCounter, existing Stripe history kept', async () => {
  assert.equal(await sql(`SELECT COUNT(*) FROM sys.tables WHERE name NOT LIKE 'AspNet%' AND name <> '__EFMigrationsHistory'`), '63');
  assert.equal(await sql(`SELECT STRING_AGG(name, ',') WITHIN GROUP (ORDER BY name) FROM sys.tables WHERE SCHEMA_NAME(schema_id) = 'billing'`),
    'Payment,Subscription,UsageCounter,WebhookEvent');
  assert.equal(await sql(`SELECT COUNT(*) FROM billing.Subscription WHERE PlanCode <> 'PersonalPlus' OR Provider <> 'Stripe'`), '0',
    'rows from before the migration keep their meaning');
});

test('enforcement OFF: honest Pricing, server prices, no limits, usage still counted', async () => {
  const anonymous = session();
  const page = await (await anonymous.request('/pricing?for=organizations&interval=annual')).text();
  assert.match(page, /Development access\./);
  assert.match(page, /<h1>Premium<\/h1>/);
  for (const price of [/\$3\.99/, /\$2\.50/, /\$29\.99/, /2\.829 JOD/, /21\.263 JOD/])
    assert.match(page, price);
  assert.doesNotMatch(page, /Institution Growth|Active student enrollments/);
  assert.doesNotMatch(page, /action="\/billing\/checkout"/, 'visitors get no checkout form');

  const hamza = await session().login('hamza.khatib@jomail.test');
  const personalPage = await (await hamza.request('/pricing?for=organizations')).text();
  assert.match(personalPage, /DeepSprout Plus/);
  assert.doesNotMatch(personalPage, /Institution Growth|Active student enrollments/);
  assert.equal((await entitlement(hamza)).enforcementEnabled, false);
  const created = [];
  for (const [kind, text] of [['reminder', 'Stretch'], ['reminder', 'Water'], ['reminder', 'Read'], ['weekly-summary', 'Sunday summary']]) {
    const response = await hamza.api('/api/azm/automations', 'POST', { kind, text, days: ['mon'], time: '09:00' });
    assert.equal(response.status, 200, `${kind} "${text}" is allowed while enforcement is off`);
    created.push((await response.json()).id);
  }
  for (const id of created) assert.equal((await hamza.api('/api/azm/automations/' + id, 'DELETE')).status, 204);

  const rania = await session().login('rania.tamimi@nebras-academy.test');
  const institutionPage = await (await rania.request('/pricing?for=personal')).text();
  assert.match(institutionPage, /Institution Growth/);
  for (const price of [/\$29<\/strong>/, /\$249 billed yearly/, /20\.561 JOD/, /176\.541 JOD/])
    assert.match(institutionPage, price);
  assert.doesNotMatch(institutionPage, /DeepSprout Plus|Core recovery plan/);
  const nebras = await sql(`SELECT PublicId FROM org.Organization WHERE Name LIKE 'Nebras%'`);
  assert.equal((await rania.request('/api/initiative-reports/institution/' + nebras)).status, 200, 'cross-Initiative report open while off');
  assert.equal((await rania.request('/api/initiative-reports/institution/' + nebras)).headers.get('x-deepsprout-plan-limit'), null);
});

// ── 2. Stripe Sandbox ─────────────────────────────────────────────────────────────────────────────────
test('Stripe: Plus monthly via hosted Checkout activates only through the signed webhook; portal, cancel, resume', async () => {
  const a = await freshIndividual('plus');
  const { page, context } = await stripeCheckout(a.account, { plan: 'plus', interval: 'monthly' }, '4242424242424242', 'plus-success');
  await page.waitForURL(/\/billing\/checkout\/return/, { timeout: 90_000 });
  await page.getByText('DeepSprout Plus is active').waitFor({ timeout: 90_000 });
  await shot(page, 'stripe-return-active');
  const [row] = await subscriptions(`PersonId = ${a.id}`);
  assert.deepEqual([row.plan, row.provider, row.status, row.currency, row.amount], ['PersonalPlus', 'Stripe', 'Active', 'USD', 399]);
  cleanupSubscriptions.push(row.sub);
  await waitFor(async () => (await payments(`s.PersonId = ${a.id}`)).some(p => p.status === 'Paid' && p.amount === 399), 'first invoice');
  assert.equal((await entitlement(a.account)).personal.plan, 'Plus');
  evidence.push({ provider: 'Stripe', step: 'Checkout + webhook', result: 'Active', amount: 'USD 3.99', subscription: row.sub.slice(0, 8) + '…' });

  const portal = await a.account.form('/billing/subscription/portal');
  assert.equal(portal.status, 302);
  assert.equal(new URL(portal.headers.get('location')).host, 'billing.stripe.com', 'billing portal opens on Stripe');
  assert.match((await a.account.form('/billing/subscription/cancel')).headers.get('location'), /cancel-scheduled/);
  assert.equal((await stripe('/v1/subscriptions/' + row.sub)).cancel_at_period_end, true);
  assert.equal((await entitlement(a.account)).personal.plan, 'Plus', 'Plus stays until the period ends');
  assert.match((await a.account.form('/billing/subscription/resume')).headers.get('location'), /resumed/);
  await page.goto(origin + '/billing/subscription');
  await shot(page, 'my-subscription-plus');
  await context.close();
});

test('Stripe: declined card never activates; cancelled Checkout expires; success URL alone grants nothing', async () => {
  const b = await freshIndividual('declined');
  const { page, context } = await stripeCheckout(b.account, { plan: 'plus', interval: 'annual' }, '4000000000000002', 'declined');
  await page.waitForTimeout(6000);
  assert.ok(page.url().includes('checkout.stripe.com'), 'a declined card stays on Stripe');
  const [pending] = await subscriptions(`PersonId = ${b.id}`);
  assert.equal(pending.status, 'Pending');
  const forgedReturn = await (await b.account.request('/billing/checkout/return?session_id=cs_test_forged')).text();
  assert.match(forgedReturn, /couldn(&#x27;|.)t find that checkout/i, 'reaching the success URL with any id activates nothing');
  await b.account.request('/billing/checkout/cancelled');
  assert.equal((await subscriptions(`PersonId = ${b.id}`))[0].status, 'Expired');
  assert.equal((await entitlement(b.account)).personal.plan, 'Free');
  await context.close();
});

test('Stripe: Organization Growth yearly for a verified Representative; staff inherit it; Students and Coaches cannot buy', async () => {
  const samer = await session().login('samer.khasawneh@greenhorizons.test');
  const green = await sql(`SELECT PublicId FROM org.Organization WHERE Name LIKE 'Green%'`);
  const { page, context } = await stripeCheckout(samer, { plan: 'growth', interval: 'annual', organization: green,
    price: '1', amount: '1', currency: 'eur', status: 'Active' }, '4242424242424242', 'growth');
  await page.waitForURL(/\/billing\/checkout\/return/, { timeout: 90_000 });
  await page.getByText('Organization Growth is active').waitFor({ timeout: 90_000 });
  const [row] = await subscriptions(`OrganizationId = (SELECT Id FROM org.Organization WHERE PublicId = '${green}')`);
  assert.deepEqual([row.plan, row.status, row.amount], ['OrganizationGrowth', 'Active', 24900], 'forged price fields are ignored');
  cleanupSubscriptions.push(row.sub);
  evidence.push({ provider: 'Stripe', step: 'Organization Growth yearly', result: 'Active', amount: 'USD 249.00' });
  await context.close();

  const coach = await session().login('ibrahim.sharif@greenhorizons.test');
  const coachPage = await (await coach.request('/billing/subscription')).text();
  assert.match(coachPage, /Green Horizons[\s\S]*Growth/);
  assert.doesNotMatch(coachPage, /First payment/, 'staff see the plan, not the organization payment history');
  assert.ok(refused(await coach.form('/billing/checkout', { plan: 'growth', interval: 'monthly', method: 'stripe', organization: green }, '/billing/checkout?plan=plus&interval=monthly')), 
    'a Coach cannot pay for the organization');
  const student = await session().login('abdullah.kurdi@jomail.test');
  assert.ok(refused(await student.form('/billing/checkout', { plan: 'growth', interval: 'monthly', method: 'stripe', organization: green }, '/billing/checkout?plan=plus&interval=monthly')), );
  const rania = await session().login('rania.tamimi@nebras-academy.test');
  assert.ok(refused(await rania.form('/billing/checkout', { plan: 'growth', interval: 'monthly', method: 'stripe', organization: green }, '/billing/checkout?plan=plus&interval=monthly')), 
    'a Representative of another Institution cannot pay for Green Horizons');
});

test('Stripe: automatic renewal, failed renewal and expiration on a test clock', async () => {
  const c = await freshIndividual('renew');
  const clock = await stripe('/v1/test_helpers/test_clocks', { frozen_time: String(Math.floor(Date.now() / 1000)), name: 'DeepSprout subs renew' });
  cleanupClocks.push(clock.id);
  const customer = await stripe('/v1/customers', { email: c.email, test_clock: clock.id, payment_method: 'pm_card_visa',
    'invoice_settings[default_payment_method]': 'pm_card_visa', 'metadata[deepsprout_person_id]': String(c.id) });
  const rowId = Number(await sql(`INSERT billing.Subscription (PersonId, PlanInterval, Status, StripeCustomerId, StripePriceId, UnitAmountMinor)
    OUTPUT inserted.Id VALUES (${c.id}, N'Monthly', N'Pending', '${customer.id}', '${secrets.monthly}', 399)`));
  const sub = await stripe('/v1/subscriptions', { customer: customer.id, 'items[0][price]': secrets.monthly,
    'metadata[deepsprout_subscription_id]': String(rowId), 'metadata[deepsprout_person_id]': String(c.id) });
  await waitFor(async () => (await subscriptions(`Id = ${rowId}`))[0].status === 'Active', 'linked subscription');
  const advance = async days => {
    const target = (await stripe('/v1/test_helpers/test_clocks/' + clock.id)).frozen_time + days * 86400;
    await stripe(`/v1/test_helpers/test_clocks/${clock.id}/advance`, { frozen_time: String(target) });
    await waitFor(async () => (await stripe('/v1/test_helpers/test_clocks/' + clock.id)).status === 'ready', 'clock ready', 180_000);
  };
  await advance(32);
  await waitFor(async () => (await payments(`s.Id = ${rowId}`)).filter(p => p.status === 'Paid').length >= 2, 'renewal invoice', 120_000);
  assert.ok((await payments(`s.Id = ${rowId}`)).some(p => p.reason === 'subscription_cycle'), 'renewal recorded');
  evidence.push({ provider: 'Stripe', step: 'Automatic renewal (test clock +32 days)', result: 'second invoice Paid' });

  const failing = await stripe('/v1/payment_methods/pm_card_chargeCustomerFail/attach', { customer: customer.id });
  await stripe('/v1/customers/' + customer.id, { 'invoice_settings[default_payment_method]': failing.id });
  await advance(31);
  await waitFor(async () => (await payments(`s.Id = ${rowId}`)).some(p => p.status === 'Failed'), 'failed renewal', 120_000);
  await waitFor(async () => ['PastDue', 'Unpaid'].includes((await subscriptions(`Id = ${rowId}`))[0].status), 'past due');
  assert.equal((await entitlement(c.account)).personal.plan, 'Free', 'a past-due subscription no longer grants Plus');
  await stripe('/v1/subscriptions/' + sub.id, undefined, 'DELETE');
  await waitFor(async () => (await subscriptions(`Id = ${rowId}`))[0].status === 'Cancelled', 'expiration');
  evidence.push({ provider: 'Stripe', step: 'Failed renewal then cancellation', result: 'PastDue → Cancelled; entitlement back to Free' });
});

test('Stripe webhook: unsigned, tampered and duplicate deliveries', async () => {
  const payload = JSON.stringify({ id: 'evt_subs_' + randomUUID().slice(0, 8), object: 'event', type: 'customer.subscription.updated',
    created: Math.floor(Date.now() / 1000), livemode: false, api_version: '2026-11-18.endive',
    data: { object: { id: 'sub_' + randomUUID().replaceAll('-', '').slice(0, 20), object: 'subscription' } } });
  const post = signature => fetch(origin + '/api/billing/stripe-webhook', { method: 'POST', body: payload,
    headers: { 'Content-Type': 'application/json', ...(signature && { 'Stripe-Signature': signature }) } });
  assert.equal((await post()).status, 400, 'unsigned');
  assert.equal((await post(sign(payload, 'whsec_wrong'))).status, 400, 'wrong secret');
  assert.equal((await post(sign(payload, secrets.webhook))).status, 200);
  assert.equal((await post(sign(payload, secrets.webhook))).status, 200);
  const id = JSON.parse(payload).id;
  assert.equal(await sql(`SELECT CAST(COUNT(*) AS varchar)+'|'+MAX(Status)+'|'+CAST(MAX(DeliveryCount) AS varchar) FROM billing.WebhookEvent WHERE StripeEventId = '${id}'`),
    '1|Ignored|2', 'one row, an unknown subscription grants nothing, the duplicate is only counted');
});

// ── 3. JoPACC Sandbox (real) ──────────────────────────────────────────────────────────────────────────
test('JoPACC Sandbox: initiation + confirmation stored, never activated by "Accepted", idempotent, cancel and expiry', async () => {
  const d = await freshIndividual('cliq');
  const start = () => d.account.form('/billing/checkout', { plan: 'plus', interval: 'monthly', method: 'cliq', amount: '0.001', currency: 'USD' },
    '/billing/checkout?plan=plus&interval=monthly');
  const first = await start();
  assert.equal(first.status, 302);
  const reference = first.headers.get('location').split('/').pop();
  const [payment] = await payments(`s.PersonId = ${d.id}`);
  assert.deepEqual([payment.provider, payment.status, payment.amount, payment.reason], ['JoPACC', 'Pending', 2829, 'manual_first'], 'server price 2.829 JOD, forged amount ignored');
  assert.match(payment.message, /^msg-/, 'JoPACC messageId stored');
  assert.match(payment.confirmation, /^conf-/, 'JoPACC confirmationId stored (confirmation step called)');
  assert.equal(payment.key.toLowerCase(), reference.toLowerCase(), 'the page reference is the stable idempotency key');
  evidence.push({ provider: 'JoPACC', step: 'initiation + confirmation', result: payment.result, messageId: payment.message.slice(0, 8) + '…', amount: '2.829 JOD' });

  const again = await start();
  assert.equal(again.headers.get('location').split('/').pop(), reference, 'a second click reuses the same attempt');
  assert.equal((await payments(`s.PersonId = ${d.id}`)).length, 1, 'no second payment was initiated');

  const verify = await d.account.request(`/billing/payment/${reference}/verify`, { method: 'POST',
    headers: { Accept: 'application/json', RequestVerificationToken: await d.account.token(`/billing/payment/${reference}`) } });
  assert.deepEqual(await verify.json(), { status: 'pending' }, 'Accepted is not settlement');
  assert.equal((await subscriptions(`PersonId = ${d.id}`))[0].status, 'Pending');
  assert.equal((await entitlement(d.account)).personal.plan, 'Free');

  const other = await freshIndividual('other');
  assert.equal((await other.account.request('/billing/payment/' + reference)).status, 404, 'another person cannot see the payment');
  assert.ok(refused(await other.account.form(`/billing/payment/${reference}/cancel`, {}, '/billing/checkout?plan=plus&interval=monthly')), 'or cancel it');
  assert.equal((await payments(`p.IdempotencyKey = '${reference}'`))[0].status, 'Pending', "the owner's attempt is untouched");

  // Expiry: no final result in time.
  await sql(`UPDATE billing.Payment SET ExpiresAtUtc = DATEADD(MINUTE, -1, SYSUTCDATETIME()) WHERE IdempotencyKey = '${reference}'`);
  await d.account.form(`/billing/payment/${reference}/verify`, {}, `/billing/payment/${reference}`);
  assert.equal((await payments(`s.PersonId = ${d.id}`))[0].status, 'Expired');
  assert.equal((await subscriptions(`PersonId = ${d.id}`))[0].status, 'Expired');

  // Cancellation by the payer.
  const second = await start();
  const reference2 = second.headers.get('location').split('/').pop();
  assert.notEqual(reference2, reference, 'a new attempt gets a new key');
  await d.account.form(`/billing/payment/${reference2}/cancel`, {}, `/billing/payment/${reference2}`);
  assert.equal((await payments(`p.IdempotencyKey = '${reference2}'`))[0].status, 'Cancelled');
  assert.equal((await entitlement(d.account)).personal.plan, 'Free');
});

// ── 4. JoPACC state machine against a SIMULATED provider (loopback stub, clearly not the Sandbox) ───────────
test('SIMULATED JoPACC final results: settled activates, mismatched amount does not, rejected fails, renewal extends', async () => {
  const instructions = new Map();
  let mode = 'settled';
  const stub = createHttpServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const json = body ? JSON.parse(body) : {};
    const send = data => { res.writeHead(201, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.method === 'POST' && req.url.endsWith('/initiation')) {
      const id = 'msg-stub-' + randomUUID().slice(0, 8);
      instructions.set(id, json.instructionsInfo[0].trxAmount.amount);
      return send({ messageId: id, totalResult: 'Accepted', instructionsInfo: [{ instructionId: 'inst-' + id, result: 'Accepted' }] });
    }
    if (req.method === 'POST' && req.url.endsWith('/confirmation')) return send({ confirmationId: 'conf-stub', totalResult: 'Accepted' });
    const id = decodeURIComponent(req.url.split('/').pop());
    const result = mode === 'settled' || mode === 'mismatch' ? 'ACSC' : 'Rejected';
    const amount = mode === 'mismatch' ? 0.001 : instructions.get(id);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ messageId: id, totalResult: result, instructionsInfo: [{ instructionId: 'inst-' + id, result, trxAmount: { amount, currency: 'JOD' } }] }));
  }).listen(0, '127.0.0.1');
  await once(stub, 'listening');
  const stubOrigin = `https://localhost:${await freePort()}`;
  const simulated = startHost({ Subscriptions__EnforcementEnabled: 'false', JoPacc__BaseUrl: `http://127.0.0.1:${stub.address().port}`,
    'JoPacc__SettledResults__0': 'ACSC', Stripe__PublicOrigin: stubOrigin }, stubOrigin);
  try {
    await waitForHost(simulated, stubOrigin);
    const e = await freshIndividual('stub');
    const account = session(() => stubOrigin);
    await account.login(e.email, newPassword);
    const pay = async () => (await account.form('/billing/checkout', { plan: 'plus', interval: 'monthly', method: 'cliq' }, '/billing/checkout?plan=plus&interval=monthly')).headers.get('location').split('/').pop();
    const check = reference => account.form(`/billing/payment/${reference}/verify`, {}, `/billing/payment/${reference}`);

    mode = 'mismatch';
    const r1 = await pay(); await check(r1);
    assert.equal((await payments(`p.IdempotencyKey = '${r1}'`))[0].status, 'Pending', 'a final result for a different amount is not accepted');
    mode = 'settled'; await check(r1);
    assert.equal((await payments(`p.IdempotencyKey = '${r1}'`))[0].status, 'Paid');
    const [active] = await subscriptions(`PersonId = ${e.id}`);
    assert.deepEqual([active.status, active.provider, active.currency], ['Active', 'JoPACC', 'JOD']);
    assert.equal((await entitlement(account)).personal.plan, 'Plus');
    const end1 = await sql(`SELECT CONVERT(varchar(19), CurrentPeriodEndUtc, 126) FROM billing.Subscription WHERE Id = ${active.id}`);
    // Manual renewal on the same subscription extends the period by one month.
    const r2 = await pay(); await check(r2);
    const end2 = await sql(`SELECT CONVERT(varchar(19), CurrentPeriodEndUtc, 126) FROM billing.Subscription WHERE Id = ${active.id}`);
    assert.equal((await payments(`p.IdempotencyKey = '${r2}'`))[0].reason, 'manual_renewal');
    assert.ok(new Date(end2) > new Date(end1), 'renewal adds a period after the current one');
    // Lapsed period → Expired → Free.
    await sql(`UPDATE billing.Subscription SET CurrentPeriodEndUtc = DATEADD(MINUTE, -1, SYSUTCDATETIME()) WHERE Id = ${active.id}`);
    assert.equal((await entitlement(account)).personal.plan, 'Free', 'an ended JoPACC period no longer grants Plus');
    await account.request('/billing/subscription');
    assert.equal((await subscriptions(`Id = ${active.id}`))[0].status, 'Expired');
    mode = 'rejected';
    const r3 = await pay(); await check(r3);
    assert.equal((await payments(`p.IdempotencyKey = '${r3}'`))[0].status, 'Failed');
    assert.equal((await entitlement(account)).personal.plan, 'Free');
  } finally {
    await stopHost(simulated);
    stub.close();
  }
});

// ── 5. Enforcement ON ─────────────────────────────────────────────────────────────────────────────────
test('enforcement ON: personal limits for Free and Plus, atomic under concurrency, safety never limited', async () => {
  await restartHost({ Subscriptions__EnforcementEnabled: 'true' });
  const free = await freshIndividual('free-on');
  assert.equal((await entitlement(free.account)).enforcementEnabled, true);
  // Reminders: two saves at the same moment, only one fits the Free allowance of 1.
  const parallel = await Promise.all(['A', 'B'].map(text => free.account.api('/api/azm/automations', 'POST', { kind: 'reminder', text, days: ['tue'], time: '10:00' })));
  assert.deepEqual(parallel.map(r => r.status).sort(), [200, 403], 'exactly one reminder fits');
  const refused = parallel.find(r => r.status === 403);
  assert.equal(refused.headers.get('x-deepsprout-plan-limit'), 'plus');
  assert.match(await refused.text(), /active reminder/);
  assert.equal((await free.account.api('/api/azm/automations', 'POST', { kind: 'weekly-summary', text: 'Summary', days: ['sun'], time: '18:00' })).status, 403);

  // Azm requests: 14 of 15 used; six requests at once → exactly one passes.
  await sql(`INSERT billing.UsageCounter (PersonId, Metric, PeriodStart, Used) VALUES (${free.id}, N'AzmRequest', DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1), 14)`);
  const chats = await Promise.all([...Array(6)].map(() => free.account.api('/api/azm/chat', 'POST', { message: 'What should I do next?', page: 'home' })));
  const statuses = chats.map(r => r.status);
  evidence.push({ check: 'Free: six concurrent Azm requests at 14 of 15', statuses });
  assert.equal(statuses.filter(s => s === 403).length, 5, 'five are refused: ' + statuses);
  const used = Number(await sql(`SELECT Used FROM billing.UsageCounter WHERE PersonId = ${free.id} AND Metric = N'AzmRequest'`));
  assert.ok(used === 15 || used === 14, 'the counter never passes 15 (14 when the local AI was offline and the unit was given back): ' + used);
  await sql(`UPDATE billing.UsageCounter SET Used = 15 WHERE PersonId = ${free.id} AND Metric = N'AzmRequest'`);
  const crisis = await free.account.api('/api/azm/chat', 'POST', { message: 'I want to kill myself', page: 'home' });
  assert.equal(crisis.status, 200, 'the safety answer is never limited');
  assert.equal((await free.account.api('/api/azm/chat', 'POST', { message: 'hello', page: 'home' })).status, 403);
  // Voice: 3 minutes used.
  await sql(`INSERT billing.UsageCounter (PersonId, Metric, PeriodStart, Used) VALUES (${free.id}, N'AzmVoiceSeconds', DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1), 180)`);
  const voice = await free.account.request('/api/azm/speak', { method: 'POST', headers: { 'Content-Type': 'application/json',
    RequestVerificationToken: (await (await free.account.request('/api/azm/status')).json()).requestToken }, body: JSON.stringify({ text: 'Hello there' }) });
  assert.equal(voice.status, 403);

  // Shield: Free protects 3 sites.
  const shield = sites => free.account.api('/api/shield/settings', 'PUT', { sites, thresholdSeconds: 600, enabled: true });
  assert.equal((await shield(['instagram.com', 'youtube.com', 'tiktok.com'])).status, 200);
  assert.equal((await shield(['instagram.com', 'youtube.com', 'tiktok.com', 'x.com'])).status, 403);

  // Plus (Stripe, from the earlier test) gets the higher limits through the same endpoints.
  const plusEmail = await sql(`SELECT TOP 1 u.Email FROM billing.Subscription s JOIN AspNetUsers u ON u.PersonId = s.PersonId WHERE s.Status = 'Active' AND s.Provider = 'Stripe' AND s.OrganizationId IS NULL AND u.Email LIKE 'subs-plus-%'`);
  const plus = await session().login(plusEmail, newPassword);
  for (const text of ['One', 'Two', 'Three']) assert.equal((await plus.api('/api/azm/automations', 'POST', { kind: 'reminder', text, days: ['wed'], time: '08:00' })).status, 200);
  assert.equal((await plus.api('/api/azm/automations', 'POST', { kind: 'weekly-summary', text: 'Plus summary', days: ['sun'], time: '18:00' })).status, 200);
  assert.equal((await plus.api('/api/shield/settings', 'PUT', { sites: ['instagram.com', 'youtube.com', 'tiktok.com', 'x.com', 'reddit.com'], thresholdSeconds: 600, enabled: true })).status, 200);

  // Extra practices: a Free person with an active plan and one extra practice this week.
  const learner = await session().login('ali.najjar@jomail.test');
  const learnerId = await personId('ali.najjar@jomail.test');
  await sql(`INSERT activity.PracticeAttempt (PublicId, PersonId, PracticeVersionId, Source, Status, Title, StartedAtUtc, EndedAtUtc, CreatedAtUtc)
    SELECT NEWID(), ${learnerId}, PracticeVersionId, 'OnDemand', 'Cancelled', Title, DATEADD(MINUTE, -30, SYSUTCDATETIME()), DATEADD(MINUTE, -20, SYSUTCDATETIME()), SYSUTCDATETIME()
    FROM activity.PracticeAttempt WHERE Id = (SELECT MAX(Id) FROM activity.PracticeAttempt WHERE PracticeVersionId IS NOT NULL)`).catch(error => { throw new Error('seed extra practice: ' + error.message); });
  const codes = (await sql(`SELECT Code FROM activity.PracticeDefinition WHERE Status = 'Published'`)).split(/\r?\n/);
  let practice;
  for (const code of codes) {
    practice = await learner.api('/api/activities/attempts', 'POST', { requestId: randomUUID(), mode: 'standard', code });
    if (practice.status === 403) break;
  }
  evidence.push({ check: 'Free: second extra practice this week', status: practice.status, body: (await practice.clone().text()).slice(0, 160) });
  assert.equal(practice.status, 403, 'the second extra practice this week is beyond Free');
  assert.equal(practice.headers.get('x-deepsprout-plan-limit'), 'plus');
});

test('enforcement ON: organization limits for Starter and Growth, existing work untouched', async () => {
  const rania = await session().login('rania.tamimi@nebras-academy.test');
  const nebras = await sql(`SELECT PublicId FROM org.Organization WHERE Name LIKE 'Nebras%'`);
  const nebrasId = Number(await sql(`SELECT Id FROM org.Organization WHERE PublicId = '${nebras}'`));
  const before = await sql(`SELECT COUNT(*) FROM institution.Initiative WHERE InstitutionId = ${nebrasId} AND Status IN ('Published','RegistrationClosed')`);
  const report = await rania.request('/api/initiative-reports/institution/' + nebras);
  assert.equal(report.status, 403, 'Starter: no cross-Initiative report');
  assert.equal(report.headers.get('x-deepsprout-plan-limit'), 'growth');
  const one = await sql(`SELECT TOP 1 PublicId FROM institution.Initiative WHERE InstitutionId = ${nebrasId} AND Status = 'Published'`);
  assert.equal((await rania.request(`/api/initiative-reports/institution/${nebras}?initiative=${one}`)).status, 200, 'one Initiative at a time is always available');

  // A new Initiative cannot be published beyond Starter's one active Initiative (Nebras already runs three).
  const draft = randomUUID();
  await sql(`INSERT institution.Initiative (PublicId, InstitutionId, Status, CreatedAtUtc) VALUES ('${draft}', ${nebrasId}, 'Draft', SYSUTCDATETIME())`);
  const version = await base64Version('institution.Initiative', `PublicId = '${draft}'`);
  const publish = await rania.api(`/api/initiatives/owned/${draft}/publish`, 'POST', { version });
  evidence.push({ check: 'Starter publish of a fourth Initiative', status: publish.status, body: (await publish.clone().text()).slice(0, 160) });
  assert.equal(publish.status, 403);
  assert.equal(await sql(`SELECT COUNT(*) FROM institution.Initiative WHERE InstitutionId = ${nebrasId} AND Status IN ('Published','RegistrationClosed')`), before,
    'downgrade never closes running Initiatives');

  // Enrollments across Initiatives. A fresh Individual applies through the real apply endpoint to one Nebras Initiative
  // (its application window is opened on this disposable copy), Nebras is seeded to 30 active enrollments in another
  // Initiative, and the Representative's approval must then be refused by the plan.
  const [target, targetPublic, targetRevision] = (await sql(`SELECT TOP 1 CAST(i.Id AS varchar)+'|'+CAST(i.PublicId AS varchar(36))+'|'+CAST(i.CurrentRevisionId AS varchar)
    FROM institution.Initiative i WHERE i.InstitutionId = ${nebrasId} AND i.Status = 'Published' ORDER BY i.Id`)).split('|');
  await sql(`UPDATE institution.InitiativeRevision SET ApplicationOpensAtUtc = DATEADD(DAY, -1, SYSUTCDATETIME()), ApplicationClosesAtUtc = DATEADD(DAY, 20, SYSUTCDATETIME()),
    EndsAtUtc = CASE WHEN EndsAtUtc < DATEADD(DAY, 30, SYSUTCDATETIME()) THEN DATEADD(DAY, 60, SYSUTCDATETIME()) ELSE EndsAtUtc END, Capacity = 135, RegistrationFormVersionId = NULL WHERE Id = ${targetRevision}`);
  const [revisionNo, mode] = (await sql(`SELECT CAST(RevisionNo AS varchar)+'|'+ParticipationMode FROM institution.InitiativeRevision WHERE Id = ${targetRevision}`)).split('|');
  const applicant = await freshIndividual('applicant');
  let applied;
  for (const choice of [null, mode, 'InPerson', 'Online']) {
    applied = await applicant.account.api(`/api/initiative-applications/${targetPublic}/apply`, 'POST',
      { requestId: randomUUID(), revision: Number(revisionNo), age: 22, mode: choice, motivation: 'Plan test', consent: true, meetsRequirements: true });
    if (applied.status === 200) break;
  }
  assert.equal(applied.status, 200, 'the applicant can apply: ' + await applied.clone().text());
  const third = await sql(`SELECT TOP 1 Id FROM institution.Initiative i WHERE InstitutionId = ${nebrasId} AND Status = 'Published' AND Id <> ${target} ORDER BY (SELECT COUNT(*) FROM institution.InitiativeApplication a WHERE a.InitiativeId = i.Id)`);
  await sql(`INSERT institution.InitiativeApplication (PublicId, InitiativeId, PersonId, AttemptNo, TermsRevisionId, Status, SubmittedAtUtc, ConsentAtUtc, AcceptedAtUtc, CreatedAtUtc)
    SELECT TOP (30 - (SELECT COUNT(*) FROM institution.InitiativeApplication a JOIN institution.Initiative i ON i.Id = a.InitiativeId WHERE i.InstitutionId = ${nebrasId} AND a.Status IN ('Accepted','Suspended')))
      NEWID(), ${third}, p.Id, 1, (SELECT CurrentRevisionId FROM institution.Initiative WHERE Id = ${third}), 'Accepted', SYSUTCDATETIME(), SYSUTCDATETIME(), SYSUTCDATETIME(), SYSUTCDATETIME()
    FROM iam.Person p WHERE p.Status = 'Active' AND p.NormalizedEmail LIKE '%.TEST' AND NOT EXISTS (SELECT 1 FROM institution.InitiativeApplication a WHERE a.PersonId = p.Id AND a.Status IN ('Pending','Queued','Offered','Accepted','Suspended')) ORDER BY p.Id`);
  assert.equal(await sql(`SELECT COUNT(*) FROM institution.InitiativeApplication a JOIN institution.Initiative i ON i.Id = a.InitiativeId WHERE i.InstitutionId = ${nebrasId} AND a.Status IN ('Accepted','Suspended')`), '30', 'seeded to the Starter limit');
  const [applicationPublic, applicationId] = (await sql(`SELECT CAST(PublicId AS varchar(36))+'|'+CAST(Id AS varchar) FROM institution.InitiativeApplication WHERE PersonId = ${applicant.id} AND Status = 'Pending'`)).split('|');
  const approve = await rania.api(`/api/initiative-applications/owned/${targetPublic}/${applicationPublic}/approve`, 'POST',
    { version: await base64Version('institution.InitiativeApplication', `Id = ${applicationId}`), reason: 'Plan test' });
  evidence.push({ check: 'Starter staff approval at 30 enrollments', status: approve.status, body: (await approve.clone().text()).slice(0, 160) });
  assert.equal(approve.status, 403, 'an approval beyond 30 active enrollments is refused by the plan');
  assert.equal(approve.headers.get('x-deepsprout-plan-limit'), 'growth');
  assert.equal(await sql(`SELECT Status FROM institution.InitiativeApplication WHERE Id = ${applicationId}`), 'Pending', 'the application stays pending review');

  // Outdoor activities: Green Horizons has Growth (10) — a second activity is allowed by the plan; on Starter it is not.
  const samer = await session().login('samer.khasawneh@greenhorizons.test');
  const green = await sql(`SELECT PublicId FROM org.Organization WHERE Name LIKE 'Green%'`);
  assert.equal((await samer.request('/api/initiative-reports/institution/' + green)).status, 200, 'Growth: cross-Initiative report allowed');
  const greenId = Number(await sql(`SELECT Id FROM org.Organization WHERE PublicId = '${green}'`));
  const snapshot = await sql(`SELECT TOP 1 r.PublishedSnapshotJson FROM provider.Experience e JOIN provider.ExperienceRevision r ON r.Id = e.CurrentRevisionId WHERE e.OrganizationId = ${greenId}`);
  const outdoor = randomUUID();
  await sql(`INSERT provider.Experience (PublicId, OrganizationId, Kind, Status, DraftJson, CreatedAtUtc) SELECT TOP 1 '${outdoor}', ${greenId}, e.Kind, 'Draft', r.PublishedSnapshotJson, SYSUTCDATETIME()
    FROM provider.Experience e JOIN provider.ExperienceRevision r ON r.Id = e.CurrentRevisionId WHERE e.OrganizationId = ${greenId}
    ORDER BY CASE e.Status WHEN 'Published' THEN 0 ELSE 1 END`);
  assert.ok(snapshot.length > 10);
  const outdoorVersion = await base64Version('provider.Experience', `PublicId = '${outdoor}'`);
  const growthPublish = await samer.api(`/api/outdoor-activities/owned/${green}/${outdoor}/publish`, 'POST', { version: outdoorVersion, organizerResponsibilityConfirmed: true });
  evidence.push({ check: 'Growth publish of a second outdoor activity', status: growthPublish.status, body: (await growthPublish.clone().text()).slice(0, 160) });
  assert.notEqual(growthPublish.status, 403, 'Growth allows a second outdoor activity (other validation may still apply)');
  // Downgrade Growth → Starter (subscription deleted in Stripe), then one more active activity is beyond Starter's two.
  const growthSub = await sql(`SELECT StripeSubscriptionId FROM billing.Subscription WHERE OrganizationId = ${greenId} AND Status = 'Active'`);
  await stripe('/v1/subscriptions/' + growthSub, undefined, 'DELETE');
  await waitFor(async () => (await sql(`SELECT Status FROM billing.Subscription WHERE StripeSubscriptionId = '${growthSub}'`)) === 'Cancelled', 'Growth ended');
  const another = randomUUID();
  await sql(`INSERT provider.Experience (PublicId, OrganizationId, Kind, Status, DraftJson, CreatedAtUtc) SELECT TOP 1 '${another}', ${greenId}, e.Kind, 'Draft', r.PublishedSnapshotJson, SYSUTCDATETIME()
    FROM provider.Experience e JOIN provider.ExperienceRevision r ON r.Id = e.CurrentRevisionId WHERE e.OrganizationId = ${greenId}`);
  // Make sure two activities are active (Starter allows 2): clone the current one, revision pointer included.
  await sql(`INSERT provider.Experience (PublicId, OrganizationId, Kind, Status, CurrentRevisionId, CreatedAtUtc) SELECT TOP 1 NEWID(), OrganizationId, Kind, 'Published', CurrentRevisionId, SYSUTCDATETIME() FROM provider.Experience WHERE OrganizationId = ${greenId} AND Status = 'Published' AND CurrentRevisionId IS NOT NULL`);
  const starterPublish = await samer.api(`/api/outdoor-activities/owned/${green}/${another}/publish`, 'POST',
    { version: await base64Version('provider.Experience', `PublicId = '${another}'`), organizerResponsibilityConfirmed: true });
  evidence.push({ check: 'Starter publish of a third outdoor activity', status: starterPublish.status, body: (await starterPublish.clone().text()).slice(0, 160) });
  assert.equal(starterPublish.status, 403, 'Starter: a third active outdoor activity is refused');
  assert.equal((await samer.request('/api/initiative-reports/institution/' + green)).status, 200, 'Green has one Initiative, so its report is not cross-Initiative');
  const bookings = await sql(`SELECT COUNT(*) FROM provider.ExperienceBooking WHERE Status = 'Confirmed'`);
  assert.ok(Number(bookings) >= 12, 'confirmed bookings are never cancelled by a downgrade');
});

test('enforcement restored to OFF: the same actions work again', async () => {
  await restartHost({ Subscriptions__EnforcementEnabled: 'false' });
  const rania = await session().login('rania.tamimi@nebras-academy.test');
  const nebras = await sql(`SELECT PublicId FROM org.Organization WHERE Name LIKE 'Nebras%'`);
  assert.equal((await rania.request('/api/initiative-reports/institution/' + nebras)).status, 200);
  // The application refused above is approved normally once limits are off (still within 135 per Initiative).
  const [initiativePublic, applicationPublic, applicationId] = (await sql(`SELECT TOP 1 CAST(i.PublicId AS varchar(36))+'|'+CAST(a.PublicId AS varchar(36))+'|'+CAST(a.Id AS varchar)
    FROM institution.InitiativeApplication a JOIN institution.Initiative i ON i.Id = a.InitiativeId JOIN iam.Person p ON p.Id = a.PersonId
    WHERE a.Status = 'Pending' AND p.NormalizedEmail LIKE 'SUBS-APPLICANT-%'`)).split('|');
  const approve = await rania.api(`/api/initiative-applications/owned/${initiativePublic}/${applicationPublic}/approve`, 'POST',
    { version: await base64Version('institution.InitiativeApplication', `Id = ${applicationId}`), reason: 'Limits off' });
  assert.equal(approve.status, 200, 'approval works again: ' + await approve.clone().text());
  evidence.push({ check: 'Same approval with enforcement OFF', status: approve.status });
  const free = await freshIndividual('free-off');
  for (const text of ['A', 'B']) assert.equal((await free.account.api('/api/azm/automations', 'POST', { kind: 'reminder', text, days: ['tue'], time: '10:00' })).status, 200);
  assert.equal((await free.account.api('/api/azm/automations', 'POST', { kind: 'weekly-summary', text: 'Summary', days: ['sun'], time: '18:00' })).status, 200);
  assert.equal((await free.account.api('/api/shield/settings', 'PUT', { sites: ['instagram.com', 'youtube.com', 'tiktok.com', 'x.com', 'reddit.com'], thresholdSeconds: 600, enabled: true })).status, 200);
});

// ── 6. Rendered pages in Chrome at four widths ──────────────────────────────────────────────────────────
test('UI: Pricing, checkout, payment and My Subscription render without overflow at 390, 768, 1366 and 1920 px', async () => {
  const hamza = await session().login('hamza.khatib@jomail.test');
  const samer = await session().login('samer.khasawneh@greenhorizons.test');
  const reference = (await hamza.form('/billing/checkout', { plan: 'plus', interval: 'annual', method: 'cliq' }, '/billing/checkout?plan=plus&interval=annual')).headers.get('location');
  const pages = [
    ['pricing-personal', null, '/pricing?for=personal&interval=monthly'],
    ['pricing-organizations-yearly', samer, '/pricing?for=organizations&interval=annual'],
    ['pricing-signed-in', hamza, '/pricing'],
    ['checkout-review', hamza, '/billing/checkout?plan=plus&interval=annual'],
    ['checkout-growth', samer, '/billing/checkout?plan=growth&interval=monthly'],
    ['payment-pending', hamza, reference],
    ['my-subscription-free-student', hamza, '/billing/subscription'],
    ['my-subscription-representative', samer, '/billing/subscription']
  ];
  for (const [width, height] of [[390, 844], [768, 1024], [1366, 768], [1920, 1080]]) {
    for (const [name, account, path] of pages) {
      const context = await contextFor(account, { width, height });
      const page = await context.newPage();
      await page.goto(origin + path, { waitUntil: 'networkidle' });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `${name} at ${width}px overflows by ${overflow}px`);
      await shot(page, `${name}-${width}`);
      await context.close();
    }
  }
});
