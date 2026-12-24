// Partner workspace addresses, end to end: /workspaces/{area}/{page}[/{id}][?query].
//
// Runs on a DISPOSABLE database restored from a copy-only backup of the development (showcase) database and drops
// it afterwards. Covers: server access rules for guests, accounts and the local demo; sign-in redirects; sidebar
// links that change the address without a page load; Back, Forward and reload; old hash links
// (/workspaces?partner=live#/...) opening the same page at its clean address; and the demo keeping ?demo=1.
//
//   node --use-system-ca --test tests/workspace-clean-urls.test.mjs
//   DEEPSPROUT_DASHBOARD_BACKUP=<.bak>   copy-only backup to restore (default: the 22 Dec 2026 dashboard copy)
//   DEEPSPROUT_TEST_WEB_DLL=<dll>        built DeepSprout.Web.dll (default: src/DeepSprout.Web/bin/Debug/net10.0)
//   DEEPSPROUT_KEEP_TEST_DATABASE=1      keep the disposable database
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const web = join(root, 'src', 'DeepSprout.Web');
const backup = process.env.DEEPSPROUT_DASHBOARD_BACKUP ||
  'C:\\Program Files\\Microsoft SQL Server\\MSSQL17.MSSQLSERVER\\MSSQL\\Backup\\DeepSprout_Development_dashboard_copy_20261222.bak';
// The DeepSproutOnboardingTest_ prefix marks a disposable database (as in the other integration suites).
const database = 'DeepSproutOnboardingTest_' + randomUUID().replaceAll('-', '');
const connection = `Server=localhost;Database=${database};Integrated Security=True;Encrypt=True;TrustServerCertificate=True`;
const dll = process.env.DEEPSPROUT_TEST_WEB_DLL || join(web, 'bin', 'Debug', 'net10.0', 'DeepSprout.Web.dll');
const password = process.env.DEEPSPROUT_SHOWCASE_PASSWORD || 'DeepSprout@2026!';
const people = { rania: 'rania.tamimi@nebras-academy.test', omar: 'omar.khalil@nebras-academy.test' };
let origin, keys, host, browser, hostOutput = '', nebras;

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
const scalar = async (query, db) => (await sql(query, db)).split(/\r?\n/)[0]?.trim();

/** A cookie session for plain HTTP checks (no browser). */
function session() {
  const cookies = new Map();
  const header = () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const keep = response => { for (const line of response.headers.getSetCookie?.() ?? []) { const [pair] = line.split(';'); const i = pair.indexOf('='); cookies.set(pair.slice(0, i), pair.slice(i + 1)); } };
  return {
    async login(email) {
      const page = await fetch(origin + '/login', { redirect: 'manual' }); keep(page);
      const token = (await page.text()).match(/__RequestVerificationToken[^>]*value="([^"]+)"/)?.[1] ?? '';
      const response = await fetch(origin + '/login', { method: 'POST', redirect: 'manual', headers: { cookie: header(), 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ Email: email, Password: password, __RequestVerificationToken: token, ReturnUrl: '' }) });
      keep(response);
      assert.equal(response.status, 302, 'sign in ' + email);
      return response.headers.get('location');
    },
    async get(path) {
      const response = await fetch(origin + path, { headers: { cookie: header() }, redirect: 'manual' });
      return { status: response.status, location: response.headers.get('location') };
    }
  };
}

before(async () => {
  const dataPath = await scalar("SELECT CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(400))", 'master');
  const files = (await sql(`RESTORE FILELISTONLY FROM DISK = N'${backup}'`, 'master')).split(/\r?\n/).filter(Boolean).map(line => line.split('|'));
  const moves = files.map(([logical, , type]) => `MOVE N'${logical}' TO N'${dataPath}${database}${type === 'L' ? '_log.ldf' : '.mdf'}'`).join(', ');
  await sql(`RESTORE DATABASE [${database}] FROM DISK = N'${backup}' WITH ${moves}, RECOVERY`, 'master');
  keys = await mkdtemp(join(tmpdir(), 'deepsprout-clean-url-keys-'));
  origin = `https://localhost:${await freePort()}`;
  host = spawn('dotnet', [dll, '--urls', origin, '--contentRoot', web], { cwd: web, windowsHide: true, env: {
    ...process.env, ASPNETCORE_ENVIRONMENT: 'Development', DOTNET_ENVIRONMENT: 'Development', ConnectionStrings__DeepSprout: connection,
    DataProtection__KeyDirectory: keys, AllowedHosts: '*', Smtp__Host: '', Gemini__ApiKey: '', Azm__RemindersEnabled: 'false', Stripe__PublicOrigin: origin } });
  for (const stream of [host.stdout, host.stderr]) stream.on('data', data => { hostOutput = (hostOutput + data).slice(-6000); });
  for (let i = 0; i < 120 && (await fetch(origin + '/login').catch(() => null))?.status !== 200; i++) {
    if (host.exitCode !== null) throw new Error('Test host exited:\n' + hostOutput);
    await delay(500);
  }
  browser = await chromium.launch();
  nebras = await scalar("SELECT LOWER(CONVERT(varchar(36), PublicId)) FROM org.Organization WHERE Name LIKE N'Nebras%'");
});

after(async () => {
  await browser?.close();
  if (host && host.exitCode === null) { host.kill(); await once(host, 'exit').catch(() => {}); }
  if (!process.env.DEEPSPROUT_KEEP_TEST_DATABASE)
    await sql(`IF DB_ID(N'${database}') IS NOT NULL BEGIN ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]; END`, 'master').catch(() => {});
  if (keys) await rm(keys, { recursive: true, force: true });
});

async function signIn(email) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/login');
  await page.fill('input[name=Email]', email);
  await page.fill('input[name=Password]', password);
  await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
  return { page, errors, context };
}
const settle = page => page.waitForFunction(() => document.querySelector('#main :is(h1, [role=alert])') &&
  !document.querySelector('#main [role=status]')?.textContent?.startsWith('Loading')).then(() => page.waitForTimeout(300));
const route = page => page.evaluate(() => document.querySelector('main[data-route]')?.dataset.route);
const address = page => { const url = new URL(page.url()); return url.pathname + url.search + url.hash; };

test('server: guests, accounts and the demo reach only their own workspace pages', async () => {
  const guest = session();
  for (const path of ['/workspaces/student/dashboard', '/workspaces/organization/dashboard', '/workspaces/admin/overview', '/workspaces/auth/staff-access']) {
    const response = await guest.get(path);
    assert.equal(response.status, 302, path);
    assert.match(response.location, /\/login\?ReturnUrl=/i, path);
    assert.equal(new URL(response.location, origin).searchParams.get('returnUrl'), path, 'sign-in returns to ' + path);
  }
  for (const path of ['/workspaces', '/workspaces/', '/workspaces/auth/register', '/workspaces/auth/staff-link',
    '/workspaces/auth/staff-invitation/abc', '/workspaces/join/fresh-start', '/workspaces/organization/dashboard?demo=1'])
    assert.equal((await guest.get(path)).status, 200, path);
  // Links sent before the clean addresses still ask a guest to sign in.
  assert.equal((await guest.get('/workspaces?partner=live')).status, 302);

  const rania = session();
  assert.equal(await rania.login(people.rania), `/workspaces/organization/dashboard?institution=${nebras}`);
  assert.equal((await rania.get('/workspaces/organization/dashboard')).status, 200);
  assert.equal((await rania.get('/workspaces/admin/overview')).status, 403, 'a Representative is not a Platform Admin');
  assert.equal((await rania.get('/workspaces?community=live')).status, 403, 'old admin link');
  assert.equal((await rania.get('/workspaces.html')).location, '/workspaces');
});

test('browser: sidebar links change the address in place; Back, Forward and reload keep the page', async () => {
  const { page, errors, context } = await signIn(people.rania);
  assert.equal(address(page), `/workspaces/organization/dashboard?institution=${nebras}`);
  await settle(page);
  const links = await page.$$eval('#app a[href]', nodes => nodes.map(link => link.getAttribute('href')));
  assert.ok(links.length > 5);
  assert.deepEqual(links.filter(href => href.startsWith('#/') || /workspaces[^/]*#/.test(href) || /partner=live|community=live/.test(href)), [],
    'no hash routes or live flags in workspace links');

  // A marker on window survives only if no page load happens.
  await page.evaluate(() => { window.__sameDocument = true; });
  await page.locator('.sidebar nav a', { hasText: 'Team' }).first().click();
  await page.waitForFunction(() => document.querySelector('main[data-route]')?.dataset.route === 'organization/team');
  await settle(page);
  assert.match(address(page), /^\/workspaces\/organization\/team\?institution=/);
  assert.equal(await page.evaluate(() => window.__sameDocument), true, 'sidebar navigation does not reload the page');

  await page.goBack();
  await page.waitForFunction(() => document.querySelector('main[data-route]')?.dataset.route === 'organization/dashboard');
  assert.match(address(page), /^\/workspaces\/organization\/dashboard\?institution=/);
  await page.goForward();
  await page.waitForFunction(() => document.querySelector('main[data-route]')?.dataset.route === 'organization/team');
  await page.reload();
  await settle(page);
  assert.equal(await route(page), 'organization/team', 'reload opens the same page');

  // The skip link jumps to the content without leaving the page.
  await page.evaluate(() => { window.__sameDocument = true; });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  assert.equal(await route(page), 'organization/team');
  assert.equal(await page.evaluate(() => window.__sameDocument), true);
  assert.deepEqual(errors, []);
  await context.close();
});

test('browser: old hash links open the same page at its clean address', async () => {
  const { page, errors, context } = await signIn(people.rania);
  await page.goto(`${origin}/workspaces?partner=live#/organization/dashboard?institution=${nebras}&tab=portfolio`);
  await settle(page);
  assert.equal(address(page), `/workspaces/organization/dashboard?institution=${nebras}&tab=portfolio`);
  assert.equal(await route(page), 'organization/dashboard');
  await context.close();

  const coach = await signIn(people.omar);
  assert.match(address(coach.page), /^\/workspaces\//, 'a Coach signs in to a clean workspace address');
  await coach.page.goto(origin + '/workspaces?partner=live#/mentor/dashboard');
  await settle(coach.page);
  assert.match(address(coach.page), /^\/workspaces\/mentor\/dashboard(\?|$)/);
  assert.deepEqual([...errors, ...coach.errors], []);
  await coach.context.close();
});

test('browser: the local demo keeps ?demo=1 on its links and never calls live workspace APIs', async () => {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const errors = [], live = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/\/api\/(initiatives|initiative-staff|workspace-dashboard)/.test(request.url())) live.push(request.url()); });
  await page.goto(origin + '/workspaces#/auth/login');
  await page.locator('main[data-route="auth/login"]').waitFor();
  assert.equal(address(page), '/workspaces/auth/login?demo=1', 'a guest hash link opens the demo');
  const links = await page.$$eval('#app a[href^="/workspaces/"]', nodes => nodes.map(link => link.getAttribute('href')));
  assert.ok(links.length > 0);
  assert.deepEqual(links.filter(href => !href.includes('demo=1')), []);
  await page.goto(origin + '/workspaces/auth/register/partner?demo=1');
  await page.locator('main[data-route]').waitFor();
  assert.deepEqual(live, []);
  assert.deepEqual(errors, []);
  await context.close();
});
