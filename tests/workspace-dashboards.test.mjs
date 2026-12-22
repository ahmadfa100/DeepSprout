// Supervisor and Institution Representative dashboards, end to end.
//
// Runs on a DISPOSABLE database restored from a copy-only backup of the development (showcase) database, adds a
// small set of clearly labelled attendance fixtures to one Initiative, and drops the database afterwards.
// Covers: weekly attendance arithmetic (late, absent, not recorded, accepted excuses, cancelled, future and
// non-required sessions, empty weeks, cancelled registrations, weighted totals), range filters, scope and
// cross-institution rejection, queues that change after real workflow actions, the Supervisor sidebar on
// Dashboard -> Outdoor activities -> Dashboard (click, direct URL, reload, back/forward) for every kind of
// Supervisor, keyboard use of tabs and week rows, phone width, and screenshots of all seven tabs.
//
//   node --use-system-ca --test tests/workspace-dashboards.test.mjs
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
const people = { rania: 'rania.tamimi@nebras-academy.test', khaled: 'khaled.momani@nebras-academy.test',
  samer: 'samer.khasawneh@greenhorizons.test', nadia: 'nadia.zubi@greenhorizons.test', hamza: 'hamza.khatib@jomail.test' };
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
const rows = async query => (await sql(query)).split(/\r?\n/).filter(Boolean).map(line => line.split('|'));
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

// Calendar weeks start on Monday in Asia/Amman, like the dashboard endpoint.
const ammanDay = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman' }).format(date);
function mondayOf(dayIso) { const d = new Date(dayIso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); }
const addDays = (dayIso, n) => { const d = new Date(dayIso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ammanUtc = (dayIso, hour) => `DATEADD(hour, -3, CAST('${dayIso}T${String(hour).padStart(2, '0')}:00:00' AS datetime2))`; // Jordan is UTC+3 all year.
const rate = row => row.eligible ? (row.present + row.late) / row.eligible : null;

// ── lifecycle ────────────────────────────────────────────────────────────────
before(async () => {
  const dataPath = await scalar("SELECT CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(400))", 'master');
  const files = (await sql(`RESTORE FILELISTONLY FROM DISK = N'${backup}'`, 'master')).split(/\r?\n/).filter(Boolean).map(line => line.split('|'));
  const moves = files.map(([logical, , type]) => `MOVE N'${logical}' TO N'${dataPath}${database}${type === 'L' ? '_log.ldf' : '.mdf'}'`).join(', ');
  await sql(`RESTORE DATABASE [${database}] FROM DISK = N'${backup}' WITH ${moves}, RECOVERY`, 'master');
  keys = await mkdtemp(join(tmpdir(), 'deepsprout-dashboard-keys-'));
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

  const one = async title => scalar(`SELECT TOP 1 CONCAT(i.Id, '|', LOWER(CONVERT(varchar(36), i.PublicId))) FROM institution.Initiative i JOIN institution.InitiativeRevision r ON r.Id = i.CurrentRevisionId WHERE r.Title LIKE N'${title}%'`);
  for (const [key, title] of [['ai', 'Applied Artificial Intelligence'], ['fullstack', 'Full-Stack Software'], ['uiux', 'UI/UX Design'], ['green', 'Environmental Field Leadership']]) {
    const [id, publicId] = (await one(title)).split('|');
    ids[key] = { id: Number(id), publicId };
  }
  ids.nebras = await scalar("SELECT LOWER(CONVERT(varchar(36), PublicId)) FROM org.Organization WHERE Name LIKE N'Nebras%'");
  ids.green.org = await scalar("SELECT LOWER(CONVERT(varchar(36), PublicId)) FROM org.Organization WHERE Name LIKE N'Green Horizons%'");
});

after(async () => {
  await browser?.close();
  if (host && host.exitCode === null) { host.kill(); await once(host, 'exit').catch(() => {}); }
  if (!process.env.DEEPSPROUT_KEEP_TEST_DATABASE)
    await sql(`IF DB_ID(N'${database}') IS NOT NULL BEGIN ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${database}]; END`, 'master').catch(() => {});
  if (keys) await rm(keys, { recursive: true, force: true });
});

// ── weekly attendance arithmetic ─────────────────────────────────────────────
test('an initiative with no completed sessions reports empty weeks, never 0%', async () => {
  const rania = await session().login(people.rania);
  const data = await ok(rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}/attendance?weeks=4&initiative=${ids.uiux.publicId}`), 'empty initiative');
  assert.equal(data.items.length, 4);
  assert.equal(data.weekStartsOn, 'Monday');
  assert.deepEqual(data.totals, { sessions: 0, eligible: 0, present: 0, late: 0, absent: 0, excused: 0, notRecorded: 0 });
  for (const week of data.items) assert.equal(week.eligible, 0);
});

test('fixture weeks reconcile exactly: late counts as attended, missing records stay separate, cancelled/future/non-required are excluded', async () => {
  const today = ammanDay(new Date());
  const currentWeek = mondayOf(today);
  const w2 = addDays(currentWeek, -14), w4 = addDays(currentWeek, -28);
  ids.fixture = { w2, w3: addDays(currentWeek, -21), w4 };
  const students = (await rows("SELECT TOP 5 p.Id FROM iam.Person p JOIN dbo.AspNetUsers u ON u.PersonId = p.Id WHERE u.Email LIKE N'%@jomail.test' AND p.Status = N'Active' ORDER BY p.Id")).map(([id]) => Number(id));
  assert.equal(students.length, 5);
  const [A, B, C, D, E] = students;
  const recorder = await scalar(`SELECT p.Id FROM iam.Person p JOIN dbo.AspNetUsers u ON u.PersonId = p.Id WHERE u.Email = N'${people.khaled}'`);
  const sessionSql = (key, day, hour, status, required) => `INSERT session.Session (InitiativeId, Purpose, Title, Mode, Status, TimeZoneId, StartsAtUtc, EndsAtUtc, AttendanceRequired, CheckInBeforeMinutes, CheckInAfterMinutes, PublishWithInitiative)
    VALUES (${ids.uiux.id}, N'Session', N'Dashboard fixture ${key}', N'Online', N'${status}', N'Asia/Amman', ${ammanUtc(day, hour)}, DATEADD(hour, 2, ${ammanUtc(day, hour)}), ${required ? 1 : 0}, 15, 30, 0);
    INSERT INTO #s VALUES (N'${key}', SCOPE_IDENTITY());`;
  const reg = (key, person, status = 'Confirmed') => `INSERT session.SessionRegistration (PublicId, SessionId, PersonId, Mode, Status, RegisteredAtUtc, CreatedAtUtc)
    SELECT NEWID(), Id, ${person}, N'Online', N'${status}', SYSUTCDATETIME(), SYSUTCDATETIME() FROM #s WHERE k = N'${key}';`;
  const mark = (key, person, status) => `INSERT session.Attendance (SessionId, PersonId, RegistrationId, Status, Method, RecordedByPersonId, RecordedAtUtc, CreatedAtUtc)
    SELECT s.Id, ${person}, r.Id, N'${status}', N'Manual', ${recorder}, SYSUTCDATETIME(), SYSUTCDATETIME() FROM #s s JOIN session.SessionRegistration r ON r.SessionId = s.Id AND r.PersonId = ${person} WHERE s.k = N'${key}';`;
  await sql(`CREATE TABLE #s (k nvarchar(10), Id bigint);
    ${sessionSql('S1', addDays(w2, 0), 10, 'Published', true)} ${sessionSql('S2', addDays(w2, 2), 10, 'Completed', true)}
    ${sessionSql('S3', addDays(w2, 3), 10, 'Cancelled', true)} ${sessionSql('S4', addDays(w2, 4), 10, 'Published', false)}
    ${sessionSql('S5', addDays(w4, 1), 10, 'Published', true)} ${sessionSql('S6', addDays(currentWeek, 8), 10, 'Published', true)}
    ${reg('S1', A)} ${reg('S1', B)} ${reg('S1', C)} ${reg('S1', D)} ${reg('S1', E, 'Cancelled')}
    ${mark('S1', A, 'Present')} ${mark('S1', B, 'Late')} ${mark('S1', C, 'Absent')}
    INSERT session.AbsenceExcuse (PublicId, AttendanceId, PersonId, Reason, Status, CreatedAtUtc)
      SELECT NEWID(), a.Id, ${C}, N'Dashboard fixture excuse', N'Accepted', SYSUTCDATETIME() FROM session.Attendance a JOIN #s s ON s.Id = a.SessionId WHERE s.k = N'S1' AND a.PersonId = ${C};
    ${reg('S2', A)} ${reg('S2', B)} ${reg('S2', C)} ${mark('S2', A, 'Present')} ${mark('S2', B, 'Absent')} ${mark('S2', C, 'NotRecorded')}
    ${reg('S3', A)} ${mark('S3', A, 'Present')}
    ${reg('S4', A)} ${mark('S4', A, 'Present')}
    ${reg('S5', A)} ${reg('S5', B)} ${reg('S5', C)} ${reg('S5', D)} ${mark('S5', A, 'Present')} ${mark('S5', B, 'Present')} ${mark('S5', C, 'Late')} ${mark('S5', D, 'Absent')}
    ${reg('S6', A)}`);

  const rania = await session().login(people.rania);
  const data = await ok(rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}/attendance?weeks=8&initiative=${ids.uiux.publicId}`), 'fixture trends');
  assert.equal(data.items.length, 8, 'eight completed weeks');
  assert.equal(data.items[0].start, addDays(currentWeek, -7), 'newest completed week first');
  assert.equal(data.through, addDays(currentWeek, -1));
  const week = start => data.items.find(row => row.start === start);
  const expect = (row, sessions, eligible, present, late, absent, excused, notRecorded) =>
    assert.deepEqual({ sessions: row.sessions, eligible: row.eligible, present: row.present, late: row.late, absent: row.absent, excused: row.excused, notRecorded: row.notRecorded },
      { sessions, eligible, present, late, absent, excused, notRecorded });
  expect(week(w2), 2, 7, 2, 1, 2, 1, 2);            // S1 + S2 only; S3 cancelled, S4 not required; E's cancelled registration excluded
  expect(week(ids.fixture.w3), 0, 0, 0, 0, 0, 0, 0); // no completed sessions: no rate
  expect(week(w4), 1, 4, 2, 1, 1, 0, 0);
  expect(data.totals, 3, 11, 4, 2, 3, 1, 2);        // the future S6 is not in any denominator
  assert.equal(rate(data.totals), 6 / 11, 'weighted by eligible registrations');
  assert.notEqual(rate(data.totals), (rate(week(w2)) + rate(week(w4))) / 2, 'not an unweighted mean of weekly rates');
  for (const row of data.items) {
    assert.equal(row.present + row.late + row.absent + row.notRecorded, row.eligible, 'outcomes are mutually exclusive and exhaustive');
    assert.equal(row.initiatives.reduce((n, item) => n + item.eligible, 0), row.eligible, 'week detail reconciles with the week row');
  }

  const four = await ok(rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}/attendance?weeks=4&initiative=${ids.uiux.publicId}`), 'four weeks');
  assert.equal(four.items.length, 4);
  assert.ok(four.items.some(row => row.start === w4), 'the fourth week back is inside the 4-week range');
  const all = await ok(rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}/attendance?weeks=0&initiative=${ids.uiux.publicId}`), 'all weeks');
  assert.equal(all.from, w4, 'all completed weeks start at the first eligible session');
  assert.deepEqual(all.totals, data.totals);
});

test('institution totals are the sum of their initiatives and match an independent SQL count', async () => {
  const rania = await session().login(people.rania);
  const data = await ok(rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}/attendance?weeks=12`), 'all initiatives');
  const keysOf = ['sessions', 'eligible', 'present', 'late', 'absent', 'excused', 'notRecorded'];
  for (const row of data.items) for (const key of keysOf) assert.equal(row.initiatives.reduce((n, item) => n + item[key], 0), row[key], `${row.start} ${key}`);
  for (const key of keysOf) assert.equal(data.items.reduce((n, row) => n + row[key], 0), data.totals[key], 'totals ' + key);
  assert.ok(!data.initiatives.some(item => item.id === ids.green.publicId), 'no other institution in the filter list');

  // Independent count for the Applied AI initiative: confirmed (or recorded) registrations of completed, required, non-cancelled sessions.
  const from = data.from, through = data.through;
  const [eligible, attended, absent, missing] = (await sql(`
    SELECT COUNT(*), SUM(CASE WHEN a.Status IN (N'Present', N'Late') THEN 1 ELSE 0 END), SUM(CASE WHEN a.Status = N'Absent' THEN 1 ELSE 0 END),
           SUM(CASE WHEN a.Id IS NULL OR a.Status = N'NotRecorded' THEN 1 ELSE 0 END)
    FROM session.SessionRegistration r JOIN session.Session s ON s.Id = r.SessionId
    LEFT JOIN session.Attendance a ON a.RegistrationId = r.Id AND a.PersonId = r.PersonId AND a.SessionId = r.SessionId
    WHERE s.InitiativeId = ${ids.ai.id} AND s.Purpose = N'Session' AND s.MeetingAudience IS NULL AND s.MeetingAudiencePersonId IS NULL AND s.AttendanceRequired = 1
      AND s.Status IN (N'Published', N'Completed') AND s.EndsAtUtc <= SYSUTCDATETIME()
      AND s.StartsAtUtc >= DATEADD(hour, -3, CAST('${from}' AS datetime2)) AND s.StartsAtUtc < DATEADD(hour, -3, DATEADD(day, 1, CAST('${through}' AS datetime2)))
      AND (r.Status = N'Confirmed' OR a.Id IS NOT NULL)`)).split('|').map(Number);
  const ai = data.items.flatMap(row => row.initiatives.filter(item => item.id === ids.ai.publicId));
  assert.equal(ai.reduce((n, item) => n + item.eligible, 0), eligible, 'AI eligible');
  assert.equal(ai.reduce((n, item) => n + item.present + item.late, 0), attended, 'AI attended');
  assert.equal(ai.reduce((n, item) => n + item.absent, 0), absent, 'AI absent');
  assert.equal(ai.reduce((n, item) => n + item.notRecorded, 0), missing, 'AI not recorded');

  const khaled = await session().login(people.khaled);
  const supervisor = await ok(khaled.get(`/api/workspace-dashboard/Supervisor/${ids.ai.publicId}/attendance?weeks=12`), 'supervisor trends');
  assert.deepEqual(supervisor.items.map(row => [row.start, row.eligible, row.present, row.late, row.absent, row.notRecorded]),
    data.items.map(row => { const item = row.initiatives.find(x => x.id === ids.ai.publicId); return [row.start, item.eligible, item.present, item.late, item.absent, item.notRecorded]; }),
    'Supervisor and Representative views of one initiative agree week by week');
});

test('scope rules: other institutions, other initiatives and invalid ranges are rejected server-side', async () => {
  const samer = await session().login(people.samer), khaled = await session().login(people.khaled), rania = await session().login(people.rania);
  assert.equal((await samer.get(`/api/workspace-dashboard/Representative/${ids.nebras}`)).status, 404);
  assert.equal((await samer.get(`/api/workspace-dashboard/Representative/${ids.nebras}/attendance?weeks=8`)).status, 404);
  assert.equal((await rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}/attendance?weeks=8&initiative=${ids.green.publicId}`)).status, 404, 'cross-institution initiative filter');
  assert.equal((await khaled.get(`/api/workspace-dashboard/Supervisor/${ids.green.publicId}`)).status, 404);
  assert.equal((await khaled.get(`/api/workspace-dashboard/Supervisor/${ids.uiux.publicId}/attendance?weeks=8`)).status, 404, 'not this Supervisor\'s initiative');
  assert.equal((await rania.get(`/api/workspace-dashboard/Supervisor/${ids.ai.publicId}`)).status, 404, 'a Representative is not a Supervisor');
  assert.equal((await rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}/attendance?weeks=5`)).status, 404, 'unsupported range');
  assert.equal((await fetch(`${origin}/api/workspace-dashboard/Representative/${ids.nebras}`, { redirect: 'manual' })).status !== 200, true, 'anonymous');
});

// ── queues follow real workflow actions ─────────────────────────────────────
test('attention counts match the existing queues and change after legitimate actions', async () => {
  const khaled = await session().login(people.khaled), rania = await session().login(people.rania);
  const sup = () => ok(khaled.get(`/api/workspace-dashboard/Supervisor/${ids.ai.publicId}`), 'supervisor overview');
  const rep = async () => (await ok(rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}`), 'rep overview')).initiatives.find(item => item.id === ids.ai.publicId);

  // Same numbers as the pages the items open.
  const excuses = await ok(khaled.get(`/api/initiative-attendance/Supervisor/${ids.ai.publicId}/excuses`), 'excuses page');
  const applications = await ok(khaled.get(`/api/initiative-applications/supervisor/${ids.ai.publicId}`), 'applications page');
  const groups = await ok(khaled.get(`/api/initiative-groups/manage/${ids.ai.publicId}`), 'groups page');
  let overview = await sup();
  assert.equal(overview.attention.excuses.count, excuses.filter(row => row.canRecommend).length);
  assert.equal(overview.attention.applications.pending + overview.attention.applications.queued, applications.length);
  assert.equal(overview.students.accepted, groups.students.filter(row => !row.completed).length);
  assert.equal(overview.students.unassigned, groups.students.filter(row => !row.completed && !row.groupId).length);

  // 1. Supervisor recommends an excuse: their queue shrinks, the Representative's final-decision queue grows.
  const excuse = excuses.find(row => row.canRecommend);
  assert.ok(excuse, 'the showcase data has an excuse awaiting a recommendation');
  const repBefore = await rep();
  await ok(khaled.send(`/api/initiative-attendance/sessions/${excuse.sessionId}/excuses/${excuse.id}/recommend`, { decision: 'Accept', reason: 'Dashboard test recommendation', version: excuse.version }), 'recommend');
  overview = await sup();
  assert.equal(overview.attention.excuses.count, excuses.filter(row => row.canRecommend).length - 1);
  assert.equal((await rep()).excusesAwaitingDecision, repBefore.excusesAwaitingDecision + 1);

  // 2. Representative accepts it: the final-decision queue shrinks and the attendance trend counts one more excused absence.
  const repExcuses = await ok(rania.get(`/api/initiative-attendance/Representative/${ids.ai.publicId}/excuses`), 'rep excuses');
  const decided = repExcuses.find(row => row.id === excuse.id);
  const trendBefore = await ok(rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}/attendance?weeks=0&initiative=${ids.ai.publicId}`), 'trend before');
  await ok(rania.send(`/api/initiative-attendance/sessions/${excuse.sessionId}/excuses/${excuse.id}/decide`, { decision: 'Accepted', reason: 'Dashboard test decision', version: decided.version }), 'decide');
  assert.equal((await rep()).excusesAwaitingDecision, repBefore.excusesAwaitingDecision);
  const trendAfter = await ok(rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}/attendance?weeks=0&initiative=${ids.ai.publicId}`), 'trend after');
  assert.equal(trendAfter.totals.excused, trendBefore.totals.excused + 1, 'accepted excuse is reported');
  assert.equal(trendAfter.totals.absent, trendBefore.totals.absent, 'an excused absence stays a recorded absence');
  assert.equal(trendAfter.totals.eligible, trendBefore.totals.eligible, 'excuses do not change the denominator');

  // 3. A student leaves their group: both dashboards show one more unassigned student; placing them back clears it.
  const student = groups.students.find(row => !row.completed && row.groupId);
  const unassignedBefore = overview.students.unassigned, repUnassignedBefore = (await rep()).unassigned;
  await ok(rania.send(`/api/initiative-groups/manage/${ids.ai.publicId}/students/${student.id}`, { groupId: null, version: student.version }, 'PUT'), 'unplace');
  overview = await sup();
  assert.equal(overview.students.unassigned, unassignedBefore + 1);
  assert.equal((await rep()).unassigned, repUnassignedBefore + 1);
  const refreshed = (await ok(khaled.get(`/api/initiative-groups/manage/${ids.ai.publicId}`), 'groups')).students.find(row => row.id === student.id);
  await ok(khaled.send(`/api/initiative-groups/manage/${ids.ai.publicId}/students/${student.id}`, { groupId: student.groupId, version: refreshed.version }, 'PUT'), 'place again');
  assert.equal((await sup()).students.unassigned, unassignedBefore);

  // 4. Removing the only Supervisor duty from an upcoming session creates a staffing gap; restoring it removes the gap.
  const next = overview.schedule.find(row => row.attendanceRequired && row.onDuty);
  const appointment = await scalar(`SELECT LOWER(CONVERT(varchar(36), s.PublicId)) FROM org.StaffAppointment s JOIN dbo.AspNetUsers u ON u.PersonId = s.PersonId WHERE u.Email = N'${people.khaled}' AND s.InitiativeId = ${ids.ai.id} AND s.Status = N'Active'`);
  await ok(rania.send(`/api/initiative-attendance/sessions/${next.sessionId}/duty/${appointment}`, { active: false }, 'PUT'), 'remove duty');
  let institution = await ok(rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}`), 'rep overview');
  assert.ok(institution.sessionGaps.some(row => row.sessionId === next.sessionId), 'gap listed');
  assert.ok(institution.schedule.find(row => row.sessionId === next.sessionId)?.needsSupervisor !== false, 'schedule shows the gap');
  await ok(rania.send(`/api/initiative-attendance/sessions/${next.sessionId}/duty/${appointment}`, { active: true }, 'PUT'), 'restore duty');
  institution = await ok(rania.get(`/api/workspace-dashboard/Representative/${ids.nebras}`), 'rep overview');
  assert.ok(!institution.sessionGaps.some(row => row.sessionId === next.sessionId), 'gap cleared');
});

// ── browser: sidebar, keyboard, layout, screenshots ─────────────────────────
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
// Rendered: the page has its heading (or an error) and no loading message.
const settle = page => page.waitForFunction(() => document.querySelector('#main :is(h1, [role=alert])') &&
  !document.querySelector('#main [role=status]')?.textContent?.startsWith('Loading')).then(() => page.waitForTimeout(500));
const open = async (page, hash) => { await page.goto(origin + '/workspaces?partner=live' + hash); await settle(page); };
const INITIATIVE_MENU = ['Sessions & meetings', 'Attendance', 'Excuses', 'Groups', 'Reports', 'Group Garden'];

async function sidebarJourney(email, { initiative, outdoor }) {
  const { page, errors, context } = await signIn(email);
  const expected = current => ['Dashboard', ...(initiative ? INITIATIVE_MENU : []), ...(outdoor ? ['Outdoor activities'] : []), 'Staff appointments', 'Notifications']
    .map(label => (label === current ? '*' : '') + label);
  await open(page, '#/supervisor/dashboard');
  assert.deepEqual(await menu(page), expected('Dashboard'), email + ' dashboard menu');
  if (outdoor) {
    await page.click('.sidebar nav a:has-text("Outdoor activities")'); await settle(page);
    assert.deepEqual(await menu(page), expected('Outdoor activities'), 'after clicking Outdoor activities');
    await page.click('.sidebar nav a:has-text("Dashboard")'); await settle(page);
    assert.deepEqual(await menu(page), expected('Dashboard'), 'back on Dashboard');
    await page.goBack(); await settle(page);
    assert.deepEqual(await menu(page), expected('Outdoor activities'), 'browser back');
    await page.goForward(); await settle(page);
    assert.deepEqual(await menu(page), expected('Dashboard'), 'browser forward');
    await page.goBack(); await page.reload(); await settle(page);
    assert.deepEqual(await menu(page), expected('Outdoor activities'), 'reload on Outdoor activities');
  }
  await open(page, '#/supervisor/experiences');
  const direct = await menu(page);
  assert.deepEqual(direct, outdoor ? expected('Outdoor activities') : expected(''), 'direct Outdoor URL keeps the real menu');
  assert.deepEqual(errors, []);
  return { page, context };
}

test('Supervisor sidebar stays stable between Dashboard and Outdoor activities for every kind of Supervisor', async () => {
  // Both duties: the bug this fixes collapsed this menu to "Outdoor activities | Notifications".
  const both = await sidebarJourney(people.nadia, { initiative: true, outdoor: true });
  await open(both.page, '#/supervisor/experiences?initiative=' + ids.green.publicId);
  await both.page.screenshot({ path: join(artifacts, '08-supervisor-outdoor-navigation.png'), fullPage: true });
  await both.page.click('.sidebar nav a:has-text("Attendance")'); await settle(both.page);
  assert.ok(both.page.url().includes('initiative=' + ids.green.publicId), 'the selected initiative is preserved');
  await both.context.close();
  // Initiative only: no Outdoor item.
  (await sidebarJourney(people.khaled, { initiative: true, outdoor: false })).context.close();
  // No duties at all: a truthful empty dashboard.
  const none = await sidebarJourney(people.hamza, { initiative: false, outdoor: false });
  await open(none.page, '#/supervisor/dashboard');
  assert.match(await none.page.textContent('#main'), /You have no active supervisor duties/);
  await none.context.close();
  // Outdoor only: end Nadia's Initiative appointment in this disposable database.
  await sql(`UPDATE s SET Status = N'Revoked', EndedAtUtc = SYSUTCDATETIME(), EndReason = N'Dashboard test' FROM org.StaffAppointment s JOIN dbo.AspNetUsers u ON u.PersonId = s.PersonId WHERE u.Email = N'${people.nadia}' AND s.InitiativeId IS NOT NULL`);
  const outdoorOnly = await sidebarJourney(people.nadia, { initiative: false, outdoor: true });
  await open(outdoorOnly.page, '#/supervisor/dashboard');
  assert.match(await outdoorOnly.page.textContent('#main'), /Outdoor activity duties/);
  // Permission checks still apply to initiative pages reached by URL.
  await open(outdoorOnly.page, '#/supervisor/attendance?initiative=' + ids.green.publicId);
  assert.match(await outdoorOnly.page.textContent('main'), /appointment/i);
  await outdoorOnly.context.close();
});

test('dashboards: tabs, keyboard week selection, URL state, phone width and screenshots of all seven tabs', async () => {
  const shots = [
    [people.khaled, '#/supervisor/dashboard?initiative=' + ids.ai.publicId, '01-supervisor-overview', 'Needs your attention'],
    [people.khaled, '#/supervisor/dashboard?initiative=' + ids.ai.publicId + '&tab=attendance', '02-supervisor-attendance', 'Attendance outcomes by week'],
    [people.khaled, '#/supervisor/dashboard?initiative=' + ids.ai.publicId + '&tab=groups', '03-supervisor-groups', 'Students by group'],
    [people.rania, '#/organization/dashboard', '04-institution-overview', 'Needs your attention'],
    [people.rania, '#/organization/dashboard?tab=portfolio', '05-institution-portfolio', 'Capacity by initiative'],
    [people.rania, '#/organization/dashboard?tab=admissions', '06-institution-admissions', 'Application status'],
    [people.rania, '#/organization/dashboard?tab=attendance', '07-institution-attendance', 'Attendance outcomes by week']];
  const sessions = {};
  for (const [email, hash, name, heading] of shots) {
    sessions[email] ||= await signIn(email);
    const { page, errors } = sessions[email];
    await open(page, hash);
    assert.match(await page.textContent('#main'), new RegExp(heading), name);
    assert.equal(await page.$$eval('.db-tabs a[aria-current="page"]', links => links.length), 1, name + ' has one selected tab');
    await page.screenshot({ path: join(artifacts, name + '.png'), fullPage: true });
    assert.deepEqual(errors, [], name);
  }

  // Keyboard: move to the Attendance trends tab and open it, then choose a week with the keyboard.
  const { page } = sessions[people.khaled];
  await open(page, '#/supervisor/dashboard?initiative=' + ids.ai.publicId);
  await page.focus('.db-tabs a[aria-current="page"]');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter'); await settle(page);
  assert.match(page.url(), /tab=attendance/);
  const second = page.locator('.db-week').nth(1);
  await second.focus(); await page.keyboard.press('Enter');
  assert.equal(await second.getAttribute('aria-pressed'), 'true');
  const week = await second.getAttribute('data-week');
  assert.match(page.url(), new RegExp('week=' + week));
  const detail = await page.textContent('#db-week-detail-title');
  await page.reload(); await settle(page);
  assert.equal(await page.textContent('#db-week-detail-title'), detail, 'reload keeps the selected week');
  await page.selectOption('select[name="dash-weeks"]', '4', { force: true }); await settle(page);
  assert.equal(await page.locator('.db-week').count(), 4, 'range filter updates the chart');
  assert.match(await page.textContent('.db-trend-head'), /Last 4 completed weeks/);

  // A failed request shows an alert inside the workspace shell, never placeholder numbers; Try again reloads it.
  await page.route('**/api/workspace-dashboard/**', route => route.fulfill({ status: 500, body: 'test failure' }));
  await open(page, '#/supervisor/dashboard?initiative=' + ids.ai.publicId);
  assert.match(await page.textContent('#main [role=alert]'), /could not be loaded/);
  assert.equal(await page.locator('.db-kpis').count(), 0, 'no numbers are shown on failure');
  assert.ok((await menu(page)).includes('*Dashboard'), 'the sidebar stays in place');
  await page.unroute('**/api/workspace-dashboard/**');
  await page.click('[data-action="dash-retry"]');
  await page.waitForSelector('.db-kpis', { timeout: 15000 });

  // Phone width: no horizontal page scroll; long initiative names wrap.
  const phone = await signIn(people.rania, { width: 390, height: 844 });
  for (const tab of ['', '?tab=portfolio', '?tab=admissions', '?tab=attendance']) {
    await open(phone.page, '#/organization/dashboard' + tab);
    const overflow = await phone.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `no horizontal scroll at 390px (${tab || 'overview'}): ${overflow}px`);
  }
  await phone.page.screenshot({ path: join(artifacts, '09-institution-attendance-phone.png'), fullPage: true });
  await phone.context.close();
  for (const value of Object.values(sessions)) await value.context.close();
});
