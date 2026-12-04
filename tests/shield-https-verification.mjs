// Native Chrome verification for Digital Shield against a running DeepSprout.Web.
//
//   node --use-system-ca tests/shield-https-verification.mjs
//
// BASE_URL defaults to https://localhost:7443 (the DeepSprout.Web launch profile). Run the site with
// a disposable V5 database and SMTP turned off (Smtp__Host=), because this script registers test
// Individuals. It downloads the extension through the Shield page, extracts it and loads that copy
// into an isolated Chromium profile that is deleted afterwards. Navigation to the real Instagram,
// YouTube and Reddit sites is attempted; blocked navigations never leave the browser.
// SHOTS_DIR saves screenshots. PHASES limits the run: package,connect,block,remind,negative,visual.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync, mkdirSync, readdirSync, readFileSync} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:https';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const base = process.env.BASE_URL || 'https://localhost:7443';
const phases = new Set((process.env.PHASES || 'package,connect,block,remind,negative,visual').split(','));
const shots = process.env.SHOTS_DIR || '';
const shieldPath = '/src/pages/member/shield/shield.html';
const password = 'Shield-verify-123!';
const answers = {change:'reduce-scrolling',apps:['instagram','youtube'],dailyScroll:'60-120',
  moments:'before-bed',makeTimeFor:['walking-sports'],dailyMinutes:'10'};
const results = [];
let work, context, worker, extensionId, extensionDir;

async function step(name, fn) {
  const started = Date.now();
  try { const note = await fn(); results.push({name, ok:true, note}); console.log(`PASS ${name}${note ? ' · '+note : ''} (${((Date.now()-started)/1000).toFixed(1)}s)`); }
  catch (error) { results.push({name, ok:false, note:error.message}); console.log(`FAIL ${name} · ${error.message.split('\n')[0]}`); throw error; }
}
const shot = async (page, name) => { if (shots) await delay(700), await page.screenshot({path:join(shots, name+'.png'), fullPage:false}); };

async function launch(extensions) {
  const profile = join(work, 'profile');
  mkdirSync(profile, {recursive:true});
  const list = extensions.join(',');
  context = await chromium.launchPersistentContext(profile, {channel:'chromium', headless:true, acceptDownloads:true,
    viewport:{width:1280,height:900}, args:[`--load-extension=${list}`, `--disable-extensions-except=${list}`]});
  worker = context.serviceWorkers().find(w => w.url().endsWith('/worker.js')) || await context.waitForEvent('serviceworker');
  extensionId = new URL(worker.url()).hostname;
  // Same as the guide's step 3: Developer mode on, as in a real Load unpacked setup.
  await extensionsPage(() => chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true}));
  return context;
}

async function register(name, email, browser = context) {
  const form = await browser.request.get(base+'/src/pages/auth/register/register.html');
  const csrf = (await form.text()).match(/name="__RequestVerificationToken"[^>]+value="([^"]+)"/)?.[1];
  assert.ok(csrf, 'register form token');
  const created = await browser.request.post(base+'/src/pages/auth/register/register.html', {maxRedirects:0, form:{
    DisplayName:name, Email:email, Password:password, ConfirmPassword:password, AcceptTerms:'true', __RequestVerificationToken:csrf}});
  assert.equal(created.status(), 302, 'registration redirect');
  const setup = await (await browser.request.get(base+'/api/onboarding')).json();
  for (const [question, answer] of Object.entries(answers)) {
    const saved = await browser.request.put(base+'/api/onboarding/answers', {headers:{RequestVerificationToken:setup.requestToken},
      data:{question, answer, finish:question==='dailyMinutes'}});
    assert.equal(saved.status(), 200, await saved.text());
  }
}

async function signOut() {
  const session = await (await context.request.get(base+'/account/session')).json();
  const response = await context.request.post(base+'/account/logout', {maxRedirects:0, headers:{RequestVerificationToken:session.requestToken}});
  assert.ok([200,302].includes(response.status()), 'logout '+response.status());
}

async function openShield(page = null) {
  page ||= await context.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(base+shieldPath);
  await page.locator('#connection-state').waitFor();
  await page.waitForFunction(() => !/Checking/.test(document.querySelector('#connection-state').textContent));
  return page;
}
const state = page => page.locator('#connection-state').textContent();
async function waitState(page, pattern, timeout = 15000) {
  await page.waitForFunction(source => new RegExp(source).test(document.querySelector('#connection-state').textContent), pattern.source, {timeout})
    .catch(async error => { throw new Error(`expected ${pattern} but the page shows "${await state(page)}" · ${await page.locator('#bridge-message').textContent()}`); });
  return state(page);
}
async function pairingCode() {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.locator('#code').click();
  await popup.waitForFunction(() => document.querySelector('#pairing').value.length === 32);
  const code = await popup.locator('#pairing').inputValue();
  await shot(popup, 'popup-code');
  await popup.close();
  return code;
}
async function pair(page, code) {
  await page.locator('#pairing-code').fill(code);
  await page.locator('#connect-button').click();
}
const rules = () => worker.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
async function navigation(url) {
  const tab = await context.newPage();
  try { await tab.goto(url, {waitUntil:'commit', timeout:20000}); return 'loaded'; }
  catch (error) { return /ERR_BLOCKED_BY_CLIENT/.test(error.message) ? 'blocked' : 'error: '+error.message.split('\n')[0]; }
  finally { await tab.close(); }
}
async function extensionsPage(fn, arg) {
  const page = await context.newPage();
  await page.goto('chrome://extensions/');
  try { return await page.evaluate(fn, arg); } finally { await page.close(); }
}
async function chooseSites(page, group, sites) {
  for (const input of await page.locator(`input[name=${group}-site]`).all()) {
    const want = sites.includes(await input.getAttribute('value'));
    if (await input.isChecked() !== want) await input.click({force:true});
  }
}

try {
  work = await mkdtemp(join(tmpdir(), 'DeepSproutShieldVerify-'));
  if (shots) mkdirSync(shots, {recursive:true});
  const stamp = Date.now().toString(36);

  // ── A. Packaging: download through the page, extract, load the extracted copy ──
  await step('A1 Shield page offers a real ZIP download', async () => {
    const plain = await chromium.launch({channel:'chromium', headless:true});
    try {
    const page = await (await plain.newContext({acceptDownloads:true})).newPage();
    const form = await page.request.get(base+'/src/pages/auth/register/register.html');
    const csrf = (await form.text()).match(/name="__RequestVerificationToken"[^>]+value="([^"]+)"/)?.[1];
    const created = await page.request.post(base+'/src/pages/auth/register/register.html', {maxRedirects:0, form:{DisplayName:'Shield Download',
      Email:`shield-download-${stamp}@example.test`, Password:password, ConfirmPassword:password, AcceptTerms:'true', __RequestVerificationToken:csrf}});
    assert.equal(created.status(), 302);
    const setup = await (await page.request.get(base+'/api/onboarding')).json();
    for (const [question, answer] of Object.entries(answers))
      await page.request.put(base+'/api/onboarding/answers', {headers:{RequestVerificationToken:setup.requestToken}, data:{question, answer, finish:question==='dailyMinutes'}});
    await page.goto(base+shieldPath);
    await page.getByText('Extension not detected', {exact:true}).waitFor({timeout:15000});
    await page.getByRole('heading', {name:'Get DeepSprout Shield'}).waitFor();
    await shot(page, 'not-detected-desktop');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', {name:/^Download extension/}).click()]);
    assert.equal(download.suggestedFilename(), 'deepsprout-shield.zip');
    const zip = join(work, 'download', 'deepsprout-shield.zip');
    mkdirSync(join(work, 'download'));
    await download.saveAs(zip);
    extensionDir = join(work, 'extracted', 'deepsprout-shield');
    mkdirSync(extensionDir, {recursive:true});
    // Windows' own tar.exe (bsdtar) extracts ZIP files; Git's GNU tar does not.
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xf', zip, '-C', extensionDir]);
    const files = readdirSync(extensionDir, {recursive:true}).map(f => String(f).replaceAll('\\','/')).sort();
    assert.ok(files.includes('manifest.json'), 'manifest.json at the extracted root');
    for (const banned of ['README.md','package.json']) assert.ok(!files.includes(banned), banned+' excluded');
    assert.ok(!files.some(f => /node_modules|\.test\.|\.map$|\.log$/.test(f)), 'no development files');
    const manifest = JSON.parse(readFileSync(join(extensionDir,'manifest.json'), 'utf8'));
    for (const file of [manifest.background.service_worker, manifest.action.default_popup, ...Object.values(manifest.icons),
      ...manifest.content_scripts.flatMap(s => s.js), 'popup.js', 'reminder.html', 'reminder.js', 'policy.js', 'protection.js', 'observation.js', 'verification.js'])
      assert.ok(existsSync(join(extensionDir, file)), 'runtime file '+file);
    return `${files.length} files, version ${manifest.version}`;
    } finally { await plain.close(); }
  });

  await step('A2 the extracted download loads in Chromium with no extension errors', async () => {
    await launch([extensionDir]);
    const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
    assert.equal(manifest.version, JSON.parse(readFileSync(join(extensionDir,'manifest.json'),'utf8')).version);
    const info = await extensionsPage(id => new Promise(done => chrome.developerPrivate.getExtensionInfo(id, done)), extensionId);
    assert.equal(info.state, 'ENABLED');
    assert.equal(info.location, 'UNPACKED');
    assert.deepEqual(info.manifestErrors || [], []);
    assert.deepEqual(info.runtimeErrors || [], []);
    if (shots) { const page = await context.newPage(); await page.goto('chrome://extensions/'); await shot(page, 'chrome-extensions-loaded'); await page.close(); }
    return `${info.name} ${info.version} from ${info.path.endsWith('deepsprout-shield') ? 'the extracted folder' : info.path}`;
  });

  // ── F. Visual review across widths ──
  if (phases.has('visual') && shots) {
    await step('F1 wizard steps, states and widths render without horizontal overflow', async () => {
      const plain = await chromium.launch({channel:'chromium', headless:true});
      const ctx = await plain.newContext();
      await register('Shield Visual', `shield-visual-${stamp}@example.test`, ctx);
      const view = await ctx.newPage();
      const widths = [[1280,900,'desktop'],[820,1100,'tablet'],[390,844,'mobile']];
      const notes = [];
      for (const [width, height, name] of widths) {
        await view.setViewportSize({width, height});
        await view.goto(base+shieldPath);
        await view.getByText('Extension not detected', {exact:true}).waitFor({timeout:15000});
        for (let n = 1; n <= 5; n++) {
          await view.locator(`[data-goto="${n}"]`).click();
          await view.locator(`#wiz-title-${n}`).waitFor();
          await view.locator('#shield-wizard').scrollIntoViewIfNeeded();
          await delay(600);
          await view.screenshot({path:join(shots, `wizard-${n}-${name}.png`)});
        }
        const overflow = await view.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 0, `${name} overflow ${overflow}px`);
        notes.push(`${name} ok`);
      }
      await plain.close();
      return notes.join(', ');
    });
  }
  if (!phases.has('connect')) throw Object.assign(new Error('stop'), {stop:true});

  // ── B. HTTPS connection and real pairing ──
  let page;
  await step('B1 content script injects on the HTTPS Shield route and reports Extension detected', async () => {
    await register('Shield Owner', `shield-owner-${stamp}@example.test`);
    page = await openShield();
    assert.equal(await waitState(page, /^Extension detected$/), 'Extension detected');
    await page.getByRole('heading', {name:'Connect your account', exact:true}).waitFor();
    assert.equal(await page.locator('#shield-wizard').getAttribute('data-step'), '5');
    assert.equal(await page.locator('[data-goto="6"]').isDisabled(), true, 'success step locked before pairing');
    assert.equal(await page.locator('#wizard-next').isDisabled(), true);
    await shot(page, 'detected-desktop');
    return await page.locator('#detected-detail').textContent();
  });

  await step('B2 wrong and expired pairing codes are refused with clear messages', async () => {
    await pair(page, 'f'.repeat(32));
    await page.waitForFunction(() => document.querySelector('#pair-message').textContent.trim());
    assert.match(await page.locator('#pair-message').textContent(), /invalid or expired/);
    const code = await pairingCode();
    // Test setup only: age the code. This write is outside the worker's serial queue, so retry until a concurrent
    // status refresh can no longer save over it.
    for (let tries = 0; tries < 10; tries++) {
      await worker.evaluate(async () => { const {shield} = await chrome.storage.local.get('shield'); shield.pairing.expiresAt = Date.now()-1000; await chrome.storage.local.set({shield}); });
      await delay(400);
      if (await worker.evaluate(async () => (await chrome.storage.local.get('shield')).shield.pairing.expiresAt < Date.now())) break;
    }
    await pair(page, code);
    await page.waitForFunction(() => document.querySelector('#pair-message').textContent.trim() || !/detected/.test(document.querySelector('#connection-state').textContent), null, {timeout:8000}).catch(() => {});
    assert.match(await page.locator('#pair-message').textContent(), /invalid or expired/, 'state: '+await state(page));
    assert.equal(await state(page), 'Extension detected');
    return await page.locator('#pair-message').textContent();
  });

  await step('B3 a real popup code pairs the Individual and only then shows You’re all set', async () => {
    const code = await pairingCode();
    await pair(page, code);
    await page.getByRole('heading', {name:'You’re all set!'}).waitFor();
    assert.match(await waitState(page, /^Connected$/), /Connected/);
    const binding = await worker.evaluate(async () => (await chrome.storage.local.get('shield')).shield.binding);
    assert.equal(binding.origin, base);
    await shot(page, 'paired-success');
    const replay = await page.evaluate(code => window.DeepSproutShield.pair(code).then(() => 'accepted', e => e.message), code);
    assert.match(replay, /invalid or expired/, 'a used code cannot pair again');
    return `bound to ${binding.origin}; reused code refused`;
  });

  await step('B4 reload keeps an accurate Connected state from a fresh extension reply', async () => {
    await page.reload();
    await waitState(page, /^Connected$/);
    await page.getByRole('heading', {name:'DeepSprout Shield is connected'}).waitFor();
    assert.equal(await page.locator('#shield-wizard-shell').getAttribute('open'), null, 'guide folded');
    await page.getByText('Need help reinstalling?').waitFor();
    await shot(page, 'connected-desktop');
    return await page.locator('#connected-detail').textContent();
  });

  await step('B5 an unrelated HTTPS origin on a member route gets no answer from the extension', async () => {
    const key = join(work,'fixture.key'), cert = join(work,'fixture.crt');
    const openssl = process.env.OPENSSL_PATH || join(process.env.ProgramFiles,'Git','usr','bin','openssl.exe');
    execFileSync(openssl, ['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-subj','/CN=localhost','-days','1'], {stdio:'ignore'});
    const fixture = createServer({key:readFileSync(key), cert:readFileSync(cert)}, (_,res) => res.writeHead(200,{'Content-Type':'text/html'}).end('<h1>Other origin</h1>'));
    await once(fixture.listen(0,'127.0.0.1'),'listening');
    // A separate throwaway profile accepts the fixture's self-signed certificate; the main profile keeps normal validation.
    const probe = await chromium.launchPersistentContext(join(work,'probe'), {channel:'chromium', headless:true, ignoreHTTPSErrors:true,
      args:[`--load-extension=${extensionDir}`,`--disable-extensions-except=${extensionDir}`]});
    try {
      const url = `https://localhost:${fixture.address().port}${shieldPath}`;
      const tab = await probe.newPage();
      await tab.goto(url);
      const answered = await tab.evaluate(() => new Promise(done => {
        const id = 'probe-'+Math.random().toString(36).slice(2);
        addEventListener('message', e => { if (e.data?.channel==='deepsprout-shield-response' && e.data.id===id) done(true); });
        postMessage({channel:'deepsprout-shield-request',protocol:1,id,command:'hello',personId:'p-1'}, location.origin);
        setTimeout(() => done(false), 3000);
      }));
      assert.equal(answered, false);
      return 'https://localhost:<random port>'+shieldPath+' → no reply';
    } finally { await probe.close(); fixture.close(); }
  });

  // ── C. Native blocking ──
  if (phases.has('block')) {
    await step('C1 a one-minute Instagram focus session installs a native Chrome block', async () => {
      await page.bringToFront();
      const open = await context.newPage();
      const before = await open.goto('https://www.instagram.com/', {waitUntil:'commit', timeout:20000}).then(() => 'loaded', e => e.message.split('\n')[0]);
      await page.locator('[data-jump="protection-card"]').first().click();
      await chooseSites(page, 'protection', ['instagram.com']);
      await page.locator('#protection-duration').fill('1');
      await page.locator('#protection-consent').check();
      await page.locator('#start-protection').click();
      await waitState(page, /^Protection active$/);
      await page.locator('#protection-live').waitFor();
      const countdown = await page.locator('#protection-countdown').textContent();
      assert.match(countdown, /^[01]:\d\d$/);
      const installed = await rules();
      assert.deepEqual(installed.map(r => [r.action.type, r.condition.requestDomains[0]]), [['block','instagram.com']]);
      assert.equal(await navigation('https://www.instagram.com/'), 'blocked');
      assert.equal(await navigation('https://instagram.com/explore/'), 'blocked');
      const youtube = await navigation('https://www.youtube.com/');
      assert.notEqual(youtube, 'blocked', 'unselected site stays reachable');
      const reload = await open.reload({waitUntil:'commit'}).then(() => 'loaded', e => /BLOCKED_BY_CLIENT/.test(e.message) ? 'blocked' : e.message);
      await open.close();
      await delay(2000);
      assert.notEqual(await page.locator('#protection-countdown').textContent(), countdown, 'countdown moves');
      await shot(page, 'protection-active');
      return `countdown ${countdown}; youtube ${youtube}; open Instagram tab before start ${before}, after reload ${reload}`;
    });

    await step('C2 the session expires by itself and Chrome removes the rule', async () => {
      const until = Date.now() + 80000;
      while ((await rules()).length && Date.now() < until) await delay(1000);
      assert.deepEqual(await rules(), []);
      await page.reload();
      await waitState(page, /^Connected$/);
      assert.match(await page.locator('#protection-state').textContent(), /Expired/);
      const after = await navigation('https://www.instagram.com/');
      assert.notEqual(after, 'blocked');
      return `after expiry Instagram ${after}`;
    });

    await step('C3 Stop protection early removes the native rule', async () => {
      await page.locator('#protection-duration').fill('5');
      await page.locator('#protection-consent').check();
      await page.locator('#start-protection').click();
      await waitState(page, /^Protection active$/);
      assert.equal(await navigation('https://www.instagram.com/'), 'blocked');
      page.once('dialog', dialog => dialog.accept());
      await page.locator('#stop-protection').click();
      await page.waitForFunction(() => window.DeepSproutShield.view().snapshot?.protection?.status === 'Stopped');
      assert.deepEqual(await rules(), []);
      assert.notEqual(await navigation('https://www.instagram.com/'), 'blocked');
      return 'stopped by the user';
    });
  }

  // ── D. Shared usage reminder ──
  async function browseUntilReminder(site, limit = 150000) {
    const tab = await context.newPage();
    await tab.goto(site, {waitUntil:'domcontentloaded', timeout:30000}).catch(() => {});
    const focus = async () => {
      await worker.evaluate(async () => { const w = await chrome.windows.getLastFocused(); await chrome.windows.update(w.id, {state:'normal', focused:true}); });
      await tab.bringToFront();
    };
    await focus();
    const reminder = context.waitForEvent('page', {predicate:p => p.url().endsWith('/reminder.html'), timeout:limit});
    const keepFocus = setInterval(() => focus().catch(() => {}), 15000);
    try { return {tab, reminder:await reminder}; } finally { clearInterval(keepFocus); }
  }
  let idleNote = 'real Chrome idle signal';
  async function idleSignal() {
    const idle = await worker.evaluate(() => chrome.idle.queryState(15));
    if (idle !== 'active' && !process.env.SHIELD_REAL_IDLE_ONLY) {
      // Unattended runs reach the OS idle threshold. Only this input is controlled; tab, window, timing and the reminder stay native.
      await worker.evaluate(() => { chrome.idle.queryState = async () => 'active'; });
      idleNote = `OS idle signal was "${idle}"; controlled to active for this unattended run`;
    }
    return idleNote;
  }

  if (phases.has('remind')) {
    await step('D1 a one-minute shared reminder opens the extension reminder with the page closed', async () => {
      await page.bringToFront();
      await page.reload();
      await waitState(page, /^Connected$/);
      assert.match(await page.locator('#reminder-usage').textContent(), /No browser usage data available/);
      await chooseSites(page, 'reminder', ['instagram.com','youtube.com']);
      await page.locator('#reminder-threshold').fill('1');
      await page.locator('#reminder-enabled').check();
      await page.locator('#save-reminder').click();
      await waitState(page, /^Reminder active$/);
      await shot(page, 'reminder-active');
      await page.close();
      const note = await idleSignal();
      const started = Date.now();
      const {tab, reminder} = await browseUntilReminder('https://www.instagram.com/');
      const waited = Math.round((Date.now()-started)/1000);
      await reminder.getByText(/eligible minutes across/).waitFor();
      const summary = await reminder.locator('#summary').textContent();
      await shot(reminder, 'reminder-tab');
      await reminder.getByRole('button', {name:'Continue Anyway'}).click();
      await reminder.getByText(/Acknowledged for this local period/).waitFor();
      const owner = await worker.evaluate(async () => { const {shield} = await chrome.storage.local.get('shield'); return shield.owners[shield.binding.personId]; });
      const period = owner.periods.at(-1);
      assert.equal(period.reminderState, 'Acknowledged');
      assert.ok(period.seconds['instagram.com'] >= 60, 'at least a minute of eligible Instagram time');
      // Keep browsing: the acknowledged period must not open another reminder.
      const extra = await context.waitForEvent('page', {predicate:p => p.url().endsWith('/reminder.html'), timeout:20000}).then(() => true, () => false);
      assert.equal(extra, false, 'no duplicate reminder');
      await reminder.close(); await tab.close();
      return `${summary.split('·')[0].trim()} after ${waited}s; ${note}`;
    });

    await step('D2 a different Individual pairs explicitly and Back to DeepSprout opens the HTTPS Recovery Plan', async () => {
      await signOut();
      const old = await openShield().catch(e => e);
      if (!(old instanceof Error)) await old.close();
      await register('Shield Second', `shield-second-${stamp}@example.test`);
      page = await openShield();
      assert.match(await waitState(page, /^Extension detected/), /Extension detected/);
      await pair(page, await pairingCode());
      await waitState(page, /^Connected$/);
      assert.equal((await rules()).length, 0);
      await page.locator('#reminder-threshold').fill('1');
      await chooseSites(page, 'reminder', ['youtube.com']);
      await page.locator('#save-reminder').click();
      await waitState(page, /^Reminder active$/);
      // Changing the settings creates a new revision without reusing the earlier owner's totals.
      await page.locator('#reminder-threshold').fill('2');
      await page.locator('#save-reminder').click();
      await page.waitForFunction(() => window.DeepSproutShield.view().snapshot?.reminder?.thresholdSeconds === 120);
      await page.locator('#reminder-threshold').fill('1');
      await page.locator('#save-reminder').click();
      await page.waitForFunction(() => window.DeepSproutShield.view().snapshot?.reminder?.thresholdSeconds === 60);
      await page.close();
      await idleSignal();
      const {tab, reminder} = await browseUntilReminder('https://www.youtube.com/');
      await reminder.getByRole('button', {name:'Back to DeepSprout'}).click();
      const opened = await context.waitForEvent('page', {predicate:p => p.url().includes('/recovery-plan/recovery-plan.html'), timeout:15000});
      assert.equal(new URL(opened.url()).origin, base);
      await opened.close(); await reminder.close(); await tab.close();
      return opened.url();
    });
  }

  // ── E. Negative and recovery cases ──
  if (phases.has('negative')) {
    await step('E1 disabled extension reads as not detected; enabling it reconnects', async () => {
      page = await openShield();
      await waitState(page, /^(Connected|Reminder active)$/);
      await extensionsPage(id => chrome.management.setEnabled(id, false), extensionId);
      await page.reload();
      await waitState(page, /^Extension not detected$/);
      await shot(page, 'disabled-not-detected');
      await extensionsPage(id => chrome.management.setEnabled(id, true), extensionId);
      worker = context.serviceWorkers().find(w => w.url().includes(extensionId)) || await context.waitForEvent('serviceworker');
      await page.reload();
      return await waitState(page, /^(Connected|Reminder active)$/);
    });

    await step('E2 reloading the extension while the page is open shows an interruption, then recovers on reload', async () => {
      const reloaded = context.waitForEvent('serviceworker', {timeout:15000});
      await extensionsPage(id => chrome.developerPrivate.reload(id, {failQuietly:true}), extensionId);
      worker = await reloaded;
      const info = await extensionsPage(id => chrome.developerPrivate.getExtensionInfo(id), extensionId);
      assert.equal(info.state, 'ENABLED', 'reloaded extension enabled');
      await page.locator('#refresh-status').click();
      await waitState(page, /^Connection interrupted$/);
      await page.getByRole('heading', {name:'The extension stopped answering'}).waitFor();
      await shot(page, 'interrupted');
      await page.getByRole('button', {name:'Reload this page'}).first().click();
      await page.waitForLoadState();
      return await waitState(page, /^(Connected|Reminder active)$/);
    });

    await step('E3 denied site access is reported and never claims an active block', async () => {
      await extensionsPage(id => chrome.developerPrivate.updateExtensionConfiguration({extensionId:id, hostAccess:chrome.developerPrivate.HostAccess.ON_CLICK}), extensionId);
      await page.locator('#protection-duration').fill('1');
      await page.locator('#protection-consent').check();
      await page.locator('#start-protection').click();
      await waitState(page, /^Site access needed$/);
      assert.deepEqual(await rules(), []);
      await shot(page, 'site-access-needed');
      await extensionsPage(id => chrome.developerPrivate.updateExtensionConfiguration({extensionId:id, hostAccess:chrome.developerPrivate.HostAccess.ON_ALL_SITES}), extensionId);
      await page.locator('#refresh-status').click();
      return await waitState(page, /^(Connected|Reminder active)$/);
    });

    await step('E4 disconnecting during protection keeps the disclosed block until expiry', async () => {
      await page.locator('#protection-duration').fill('1');
      await page.locator('#protection-consent').check();
      await page.locator('#start-protection').click();
      await waitState(page, /^Protection active$/);
      await page.locator('#disconnect-extension').click();
      await waitState(page, /^Extension detected$/);
      const kept = await rules();
      assert.ok(kept.length >= 1, 'rule stays: '+JSON.stringify({kept, protection:await worker.evaluate(async () => (await chrome.storage.local.get('shield')).shield.protection)}));
      assert.equal(await navigation('https://www.instagram.com/'), 'blocked');
      return 'block kept after disconnect; re-pairing required';
    });

    await step('E5 browser restart keeps the active block and the pairing state honest', async () => {
      await pair(page, await pairingCode());
      await waitState(page, /^Protection active$/);
      await context.close();
      await launch([extensionDir]);
      assert.ok((await rules()).length >= 1, 'dynamic rule survives restart');
      page = await openShield();
      await waitState(page, /^Protection active$/);
      const until = Date.now() + 80000;
      while ((await rules()).length && Date.now() < until) await delay(1000);
      assert.deepEqual(await rules(), []);
      await waitState(page, /^(Connected|Reminder active)$/, 5000);
      return 'restart → still active → expired, removed and shown as Connected within 5 s';
    });

    await step('E6 stale or forged page messages are ignored and server sync stays off', async () => {
      const ignored = await page.evaluate(() => new Promise(done => {
        postMessage({channel:'deepsprout-shield-response',protocol:1,id:'stale-id',ok:true,snapshot:{}}, location.origin);
        setTimeout(() => done(window.DeepSproutShield.view().state), 300);
      }));
      assert.match(ignored, /^(Connected|Reminder Active|Protection Expired)$/, 'state after a forged reply: '+JSON.stringify(ignored));
      assert.match(await page.locator('#server-shield-status').textContent(), /pending privacy approval/);
      return ignored;
    });

    await step('E7 two enabled copies are reported instead of silently racing', async () => {
      await context.close();
      await launch([extensionDir, join(root,'extensions','digital-shield')]);
      page = await openShield();
      await page.getByText(/Two copies of DeepSprout Shield/).waitFor({timeout:15000});
      await shot(page, 'two-copies');
      await context.close();
      await launch([extensionDir]);
      return 'warning shown';
    });

    await step('E8 signing out leaves the member route; removing the extension reads as not detected', async () => {
      page = await openShield();
      // Same as Remove in chrome://extensions; confirmed from a fresh Extensions tab.
      await worker.evaluate(() => { setTimeout(() => chrome.management.uninstallSelf({showConfirmDialog:false}), 50); });
      await delay(1500);
      const left = await extensionsPage(() => chrome.management.getAll());
      assert.equal(left.filter(e => e.type === 'extension').length, 0, 'extension removed');
      await page.reload();
      await waitState(page, /^Extension not detected$/);
      await signOut();
      await page.goto(base+shieldPath);
      await page.waitForURL(/login/, {timeout:15000});
      return page.url().replace(base,'');
    });
  }

} catch (error) {
  if (!error.stop) { process.exitCode = 1; console.error(error); }
} finally {
  await context?.close().catch(() => {});
  if (work) await rm(work, {recursive:true, force:true, maxRetries:3}).catch(() => {});
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} steps passed`);
  if (process.env.RESULTS_FILE) await writeFile(process.env.RESULTS_FILE, JSON.stringify(results, null, 2));
}
