// Coach workspace: dashboard, groups and sidebar, end to end.
//
// Runs on a DISPOSABLE database restored from a copy-only backup of the development (showcase) database and drops
// it afterwards. Covers: Coach-only scope (another Coach's Initiative, a Supervisor and a signed-out request are
// rejected), dashboard counts that match the Review queue and Coach reports, a review that moves the counts, the
// grouped Coach sidebar on every page, tabs and URL state, groups and group roster, the in-shell error state,
// phone width, and screenshots.
//
//   node --use-system-ca --test tests/coach-dashboard.test.mjs
//   DEEPSPROUT_DASHBOARD_BACKUP=<.bak>   copy-only backup to restore (default: the 22 Dec 2026 dashboard copy)
//   DEEPSPROUT_TEST_WEB_DLL=<dll>        built DeepSprout.Web.dll (default: src/DeepSprout.Web/bin/Debug/net10.0)
//   DEEPSPROUT_DASHBOARD_ARTIFACTS=<dir> where screenshots are written
//   DEEPSPROUT_KEEP_TEST_DATABASE=1      keep the disposable database
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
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
const artifacts = process.env.DEEPSPROUT_DASHBOARD_ARTIFACTS || join(tmpdir(), 'deepsprout-dashboard-artifacts');
const password = process.env.DEEPSPROUT_SHOWCASE_PASSWORD || 'DeepSprout@2026!';
// omar coaches the Full-Stack cohort, lina the AI cohort; khaled supervises both.
const people = { omar: 'omar.khalil@nebras-academy.test', lina: 'lina.masri@nebras-academy.test', khaled: 'khaled.momani@nebras-academy.test' };
let origin, keys, host, browser, hostOutput = '';
const ids = {};

// ── helpers ──────────────────────────────────────────────────────────────────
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
      return this;
    },
    async get(path) {
      const response = await fetch(origin + path, { headers: { cookie: header(), accept: 'application/json' }, redirect: 'manual' });
      return { status: response.status, body: response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text() };
    },
    async send(path, body, method = 'POST') {
      const tokenResponse = await fetch(origin + '/account/session', { headers: { cookie: header() } }); keep(tokenResponse);
      const { requestToken } = await tokenResponse.json();
      const response = await fetch(origin + path, { method, headers: { cookie: header(), 'content-type': 'application/json', accept: 'application/json', RequestVerificationToken: requestToken }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.text() };
    }
  };
}
const ok = async (promise, label) => { const result = await promise; assert.equal(result.status, 200, `${label}: ${result.status} ${typeof result.body === 'string' ? result.body.slice(0, 200) : ''}`); return result.body; };
const total = (rows, key) => rows.reduce((sum, row) => sum + row[key], 0);

// ── lifecycle ────────────────────────────────────────────────────────────────
before(async () => {
  const dataPath = await scalar("SELECT CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(400))", 'master');
  const files = (await sql(`RESTORE FILELISTONLY FROM DISK = N'${backup}'`, 'master')).split(/\r?\n/).filter(Boolean).map(line => line.split('|'));
  const moves = files.map(([logical, , type]) => `MOVE N'${logical}' TO N'${dataPath}${database}${type === 'L' ? '_log.ldf' : '.mdf'}'`).join(', ');
  await sql(`RESTORE DATABASE [${database}] FROM DISK = N'${backup}' WITH ${moves}, RECOVERY`, 'master');
  keys = await mkdtemp(join(tmpdir(), 'deepsprout-coach-keys-'));
  await mkdir(artifacts, { recursive: true });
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
  const one = async title => scalar(`SELECT TOP 1 LOWER(CONVERT(varchar(36), i.PublicId)) FROM institution.Initiative i JOIN institution.InitiativeRevision r ON r.Id = i.CurrentRevisionId WHERE r.Title LIKE N'${title}%'`);
  ids.fullstack = await one('Full-Stack Software');
  ids.ai = await one('Applied Artificial Intelligence');
});

after(async () => {
  await browser?.close();
  if (host && host.exitCode === null) { host.kill(); await once(host, 'exit').catch(() => {}); }
  if (!process.env.DEEPSPROUT_KEEP_TEST_DATABASE)
    await sql(`IF DB_ID(N'${database}') IS NOT NULL BEGIN ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]; END`, 'master').catch(() => {});
  if (keys) await rm(keys, { recursive: true, force: true });
});

// ── API ──────────────────────────────────────────────────────────────────────
test('the Coach dashboard is limited to the Coach’s own Initiative', async () => {
  const omar = await session().login(people.omar);
  const lina = await session().login(people.lina);
  const khaled = await session().login(people.khaled);
  await ok(omar.get('/api/workspace-dashboard/Coach/' + ids.fullstack), 'own initiative');
  await ok(lina.get('/api/workspace-dashboard/Coach/' + ids.ai), 'other coach, own initiative');
  assert.equal((await omar.get('/api/workspace-dashboard/Coach/' + ids.ai)).status, 404, 'another Coach’s Initiative');
  assert.equal((await khaled.get('/api/workspace-dashboard/Coach/' + ids.ai)).status, 404, 'a Supervisor is not a Coach');
  assert.equal((await omar.get('/api/workspace-dashboard/Coach/' + randomUUID())).status, 404, 'unknown Initiative');
  assert.notEqual((await session().get('/api/workspace-dashboard/Coach/' + ids.fullstack)).status, 200, 'signed out');
});

test('dashboard counts match the Review queue and Coach reports, and move after a review', async () => {
  const omar = await session().login(people.omar);
  const base = '/api/workspace-dashboard/Coach/' + ids.fullstack;
  const before = await ok(omar.get(base), 'dashboard');
  assert.ok(before.groups.length >= 1 && before.students.length >= 1, 'omar has a group with students');
  assert.equal(total(before.groups, 'students'), before.students.length, 'group counts add up to the roster');

  // Review queue page (api/initiative-work/coach): Submitted, not awaiting receipt, on a published assignment.
  const work = await ok(omar.get('/api/initiative-work/coach/' + ids.fullstack), 'work');
  const recipients = work.assignments.filter(task => task.status === 'Published').flatMap(task => task.recipients.map(row => ({ ...row, task })));
  const queue = recipients.filter(row => row.status === 'Submitted' && !row.awaitingReceipt);
  assert.equal(before.attention.reviews.count, queue.length, 'to review = Review queue');
  assert.equal(before.attention.awaitingReceipt, recipients.filter(row => row.awaitingReceipt).length, 'awaiting receipt');
  assert.equal(total(before.students, 'pending'), queue.length, 'per-student to review adds up');
  assert.equal(total(before.assignments, 'pending'), queue.length, 'per-assignment to review adds up');
  assert.equal(total(before.students, 'overdue'), before.attention.overdue.count, 'per-student overdue adds up');

  // Coach reports over the whole history use the same pending-review and overdue rules.
  const today = new Date().toISOString().slice(0, 10);
  const reports = await ok(omar.get(`/api/initiative-reports/Coach/${ids.fullstack}?from=2020-01-01&to=${today}`), 'reports');
  assert.equal(reports.metrics.pendingReviews, before.attention.reviews.count, 'reports pending reviews');
  assert.equal(reports.metrics.overdue, before.attention.overdue.count, 'reports overdue');

  // A real review (request a revision) moves the counts and appears in recent activity.
  assert.ok(queue.length, 'the showcase data has a submission to review');
  const target = queue[0];
  const detail = await ok(omar.get(`/api/initiative-work/review/${ids.fullstack}/${target.task.id}/${target.recipientId}`), 'review detail');
  assert.equal(detail.canReview, true);
  await ok(omar.send(`/api/initiative-work/review/${ids.fullstack}/${target.task.id}/${target.recipientId}`,
    { attemptNo: detail.lastAttemptNo, decision: 'NeedsRevision', feedback: 'Coach dashboard test: please revise.' }), 'review');
  const after = await ok(omar.get(base), 'dashboard after review');
  assert.equal(after.attention.reviews.count, before.attention.reviews.count - 1, 'one fewer to review');
  assert.equal(total(after.students, 'needsRevision'), total(before.students, 'needsRevision') + 1, 'one more needs revision');
  assert.equal(after.activity[0].title, 'You requested a revision');
  assert.match(after.activity[0].detail, new RegExp(target.student));
});

// ── browser ──────────────────────────────────────────────────────────────────
async function signIn(email, viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/login');
  await page.fill('input[name=Email]', email);
  await page.fill('input[name=Password]', password);
  await Promise.all([page.waitForNavigation(), page.click('button[type=submit]')]);
  return { page, errors, context };
}
const menu = page => page.$$eval('.sidebar nav a', links => links.map(link => (link.getAttribute('aria-current') ? '*' : '') + link.textContent.trim()));
const settle = page => page.waitForFunction(() => document.querySelector('#main :is(h1, [role=alert])') &&
  !document.querySelector('#main [role=status]')?.textContent?.startsWith('Loading')).then(() => page.waitForTimeout(500));
const open = async (page, path) => { await page.goto(origin + '/workspaces/' + path); await settle(page); };
const COACH_MENU = [['dashboard', 'Dashboard'], ['groups', 'My groups'], ['assignments', 'Assignments'], ['reviews', 'Reviews'], ['schedule', 'Schedule'],
  ['reports', 'Reports'], ['group-garden', 'Group Garden'], ['', 'Staff appointments'], ['', 'Notifications']];

test('Coach sidebar is grouped and identical on every Coach page', async () => {
  const { page, errors, context } = await signIn(people.omar);
  for (const [key, label] of COACH_MENU.filter(([key]) => key)) {
    await open(page, `mentor/${key}?initiative=${ids.fullstack}`);
    assert.deepEqual(await menu(page), COACH_MENU.map(([, item]) => (item === label ? '*' : '') + item), key + ' menu');
    assert.deepEqual(await page.$$eval('.sidebar nav .nav-group, .sidebar nav p, .sidebar nav h2', rows => rows.map(row => row.textContent.trim()).filter(Boolean)),
      ['Teaching', 'Insight', 'Account'], key + ' section labels');
    // Menu links keep the selected Initiative.
    assert.ok(await page.$eval('.sidebar nav a[href*="mentor/reviews"]', (link, id) => link.getAttribute('href').includes(id), ids.fullstack), key + ' keeps the Initiative');
  }
  assert.deepEqual(errors, []);
  await context.close();
});

test('Coach dashboard, progress and groups pages: content, URL state, failure, phone width and screenshots', async () => {
  const { page, errors, context } = await signIn(people.omar);
  const shots = [
    ['mentor/dashboard?initiative=' + ids.fullstack, '10-coach-overview', /Needs your attention[\s\S]*Upcoming deadlines[\s\S]*Schedule[\s\S]*Recent activity/],
    ['mentor/dashboard?initiative=' + ids.fullstack + '&tab=progress', '11-coach-progress', /Assignment progress[\s\S]*Last submission/],
    ['mentor/groups?initiative=' + ids.fullstack, '12-coach-groups', /My groups[\s\S]*Winter 2026 Cohort/]];
  for (const [route, name, content] of shots) {
    await open(page, route);
    assert.match(await page.textContent('#main'), content, name);
    await page.screenshot({ path: join(artifacts, name + '.png'), fullPage: true });
  }
  // Group detail: the roster shows each student's work.
  await page.click('.db-people h3 a'); await settle(page);
  assert.match(page.url(), /mentor\/groups\/[0-9a-f-]{36}/);
  assert.match(await page.textContent('#main'), /Student roster[\s\S]*Needs revision/);
  await page.screenshot({ path: join(artifacts, '13-coach-group.png'), fullPage: true });

  // Tabs are links: the Student progress tab survives a reload and Back returns to the overview.
  await open(page, 'mentor/dashboard?initiative=' + ids.fullstack);
  await page.click('.db-tabs a:has-text("Student progress")'); await settle(page);
  assert.match(page.url(), /tab=progress/);
  await page.reload(); await settle(page);
  assert.equal(await page.textContent('.db-tabs a[aria-current="page"]'), 'Student progress');
  await page.goBack(); await settle(page);
  assert.equal(await page.textContent('.db-tabs a[aria-current="page"]'), 'Overview');

  // A failed request stays inside the shell with the sidebar; Try again reloads it.
  await page.route('**/api/workspace-dashboard/**', route => route.fulfill({ status: 500, body: 'test failure' }));
  await page.reload(); await settle(page);
  assert.match(await page.textContent('#main [role=alert]'), /could not be loaded/);
  assert.equal(await page.locator('.db-kpis').count(), 0, 'no numbers are shown on failure');
  assert.ok((await menu(page)).includes('*Dashboard'));
  await page.unroute('**/api/workspace-dashboard/**');
  await page.click('[data-action="dash-retry"]');
  await page.waitForSelector('.db-kpis', { timeout: 15000 });
  assert.deepEqual(errors, []);
  await context.close();

  const phone = await signIn(people.omar, { width: 390, height: 844 });
  for (const route of ['mentor/dashboard', 'mentor/dashboard?tab=progress', 'mentor/groups']) {
    await open(phone.page, route + (route.includes('?') ? '&' : '?') + 'initiative=' + ids.fullstack);
    const overflow = await phone.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `no horizontal scroll at 390px (${route}): ${overflow}px`);
    const name = route.includes('progress') ? 'progress' : route.includes('groups') ? 'groups' : 'overview';
    await phone.page.screenshot({ path: join(artifacts, '14-coach-phone-' + name + '.png'), fullPage: true });
  }
  await phone.context.close();
});
