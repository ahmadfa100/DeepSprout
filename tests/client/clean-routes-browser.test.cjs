const assert = require('node:assert/strict');
const { writeFile, mkdir } = require('node:fs/promises');
const { chromium } = require('playwright');
const manifest = require('../../src/DeepSprout.Web/page-routes.json');

const origin = process.env.BASE_URL || 'https://localhost:7462';
const password = process.env.SHOWCASE_PASSWORD || 'DeepSprout@2026!';
const evidence = process.env.ROUTE_EVIDENCE_DIR || 'artifacts/clean-routes';
const report = { origin, routes: [], checks: [], failures: [], selects: [] };

function clean(url) {
  assert.doesNotMatch(new URL(url).pathname, /\.html(?:\/|$)/i, url);
}

async function account(browser) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  return { page, context };
}

async function signIn(page, email, secret, path = '/login') {
  await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
  assert.equal(new URL(page.url()).pathname, '/login');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(secret);
  await page.locator('#login-form button[type=submit]').click();
  await page.waitForURL(url => url.pathname !== '/login');
  clean(page.url());
}

async function workspaceReady(page, path) {
  const hash = new URL(path, origin).hash;
  const route = hash.split('?')[0].slice(2);
  await page.locator('main[data-route]').first().waitFor();
  if (route) {
    await page.waitForFunction(expected => document.querySelector('main[data-route]')?.dataset.route === expected, route);
  }
}

async function inspectPage(page, role, path, { workspace = false, status = 200 } = {}) {
  const assets = new Set();
  const errors = [];
  const onError = error => errors.push(error.message);
  const onResponse = response => {
    if (response.url().startsWith(origin + '/') && response.status() >= 400 &&
        ['script', 'stylesheet', 'font'].includes(response.request().resourceType())) {
      assets.add(response.url() + ' (' + response.status() + ')');
    }
  };
  page.on('response', onResponse);
  page.on('pageerror', onError);
  try {
    const direct = await page.goto(new URL(path, origin).href, { waitUntil: 'load' });
    if (workspace) await workspaceReady(page, path);
    clean(page.url());
    if (direct) assert.equal(direct.status(), status, path);
    const url = page.url();
    const reloaded = await page.reload({ waitUntil: 'load' });
    if (workspace) await workspaceReady(page, path);
    assert.equal(reloaded?.status(), status, path);
    assert.equal(page.url(), url, path + ' must survive refresh');
    const htmlLinks = await page.locator('a[href], form[action]').evaluateAll(
      links => links.map(el => el.href || el.action).filter(value => {
        const url = new URL(value, location.href);
        return url.origin === location.origin && /\.html(?:\/|$)/i.test(url.pathname);
      }));
    assert.deepEqual(htmlLinks, [], path + ' contains generated legacy links');
    assert.deepEqual([...assets], [], path + ' has broken local assets');
    assert.deepEqual(errors, [], path + ' has script errors');
    const title = (await page.locator('h1').allTextContents())[0]?.trim() || await page.title();
    assert.ok(title, path + ' has a page title');
    report.routes.push({ role, requested: path, address: url, title, directAndRefresh: true, status });
    const selects = await page.locator('select:visible:not([multiple]):not([size])').evaluateAll(
      controls => controls.map(el => {
        const style = getComputedStyle(el);
        const label = el.nextElementSibling?.getAttribute('aria-label') || el.getAttribute('aria-label');
        return { name: el.name || el.id, label: label || el.getAttribute('aria-label'), height: Math.round(el.getBoundingClientRect().height),
          appearance: style.appearance, enhanced: el.classList.contains('ss-native') || el.classList.contains('iw-picker-native') };
      }));
    if (selects.length) report.selects.push({ role, path, controls: selects });
  } catch (error) {
    report.failures.push({ role, path, address: page.url(), reason: error.message });
  } finally {
    page.off('response', onResponse);
    page.off('pageerror', onError);
  }
}

async function auditWorkspace(page, role, entry) {
  await inspectPage(page, role, entry, { workspace: true });
  const menu = await page.locator('.sidebar nav a[href]').evaluateAll(links => links.map(link => link.href));
  assert.ok(menu.length > 0, role + ' sidebar navigation is visible');
  const details = new Map();
  for (const url of new Set(menu)) {
    if (url !== new URL(entry, origin).href) await inspectPage(page, role, url, { workspace: true });
    for (const link of await page.locator('main a[href], main details a[href]').evaluateAll(
      nodes => nodes.map(link => ({ path: link.pathname, hash: link.hash, search: link.search })))) {
      if (link.path !== '/workspaces' || !link.hash.startsWith('#/')) continue;
      const [path, query] = link.hash.split('?');
      if (!path.startsWith(new URL(entry, origin).hash.split('/').slice(0, 2).join('/') + '/')) continue;
      const parts = path.split('/').filter(Boolean);
      const params = new URLSearchParams(query);
      if (parts.length < 3 && !params.has('tab')) continue;
      const shape = path.replace(/[a-f\d]{8}-[a-f\d-]{27}/gi, ':id') + (params.has('tab') ? '?tab=' + params.get('tab') : '');
      if (!details.has(shape)) details.set(shape, link.path + link.search + link.hash);
    }
  }
  for (const url of details.values()) await inspectPage(page, role, url, { workspace: true });
  return menu;
}

async function check(label, run) {
  try {
    await run();
    report.checks.push(label);
  } catch (error) {
    report.failures.push({ check: label, reason: error.message });
  }
}

(async () => {
  await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' });
  try {
    const visitor = await account(browser);
    const publicPaths = manifest.filter(row => !row.path.startsWith('member/') && !['admin', 'garden'].includes(row.path));
    for (const { path } of publicPaths) {
      if (path === 'join' || path === 'workspaces') continue;
      await inspectPage(visitor.page, 'Guest', '/' + path, { status: path === 'not-found' ? 404 : 200 });
    }
    for (const path of ['/account/recover-email', '/account/verify-email', '/account/confirm-email', '/billing/checkout/cancelled']) {
      await inspectPage(visitor.page, 'Guest', path);
    }
    await inspectPage(visitor.page, 'Guest', '/lab', { status: 410 });
    await inspectPage(visitor.page, 'Guest', '/join?token=fresh-start', { workspace: true });
    await inspectPage(visitor.page, 'Guest', '/workspaces#/auth/register', { workspace: true });
    await check('Guest access to protected Individual pages and live admin is challenged', async () => {
      for (const path of ['/member/activities?session=depth#training-types', '/garden', '/admin', '/workspaces?community=live#/admin/overview']) {
        await visitor.page.goto(origin + path);
        assert.equal(new URL(visitor.page.url()).pathname, '/login');
      }
    });
    await visitor.context.close();

    await check('Sara can open and refresh every Home navigation destination', async () => {
      const session = await account(browser);
      try {
        await signIn(session.page, 'sara.hassan@jomail.test', password);
        const home = await session.page.goto(origin + '/');
        assert.equal(home.status(), 200);
        const nav = session.page.getByRole('navigation', { name: 'Member navigation' });
        await nav.waitFor();
        const links = await nav.getByRole('link').allTextContents();
        assert.ok(links.length > 0, 'Home shows the member navigation links');
        for (const name of links) {
          const link = nav.getByRole('link', { name, exact: true });
          const destination = new URL(await link.getAttribute('href'), session.page.url()).href;
          const [response] = await Promise.all([
            session.page.waitForResponse(reply => reply.request().isNavigationRequest() && reply.url() === destination),
            link.click(),
          ]);
          assert.equal(response.status(), 200, `${name} from Home`);
          const refreshed = await session.page.reload();
          assert.equal(refreshed.status(), 200, `${name} after refresh`);
          assert.equal(session.page.url(), destination);
          await session.page.goto(origin + '/');
        }
      } finally { await session.context.close(); }
    });

    const rep = await account(browser);
    const green = await account(browser);
    await signIn(rep.page, 'rania.tamimi@nebras-academy.test', password);
    await signIn(green.page, 'samer.khasawneh@greenhorizons.test', password);
    const repDash = new URL(rep.page.url()).href;
    const greenDash = new URL(green.page.url()).href;
    const repId = new URLSearchParams(new URL(repDash).hash.split('?')[1]).get('institution');
    const greenId = new URLSearchParams(new URL(greenDash).hash.split('?')[1]).get('institution');
    assert.ok(repId && greenId && repId !== greenId);

    await check('Legacy Attendance bookmark keeps institution through sign-in, refresh, Back and Forward', async () => {
      const target = '/workspaces?partner=live#/organization/attendance?institution=' + repId;
      const old = target.replace('/workspaces?', '/workspaces.html?');
      const signedOut = await account(browser);
      try {
        await signIn(signedOut.page, 'rania.tamimi@nebras-academy.test', password, old);
        await workspaceReady(signedOut.page, target);
        assert.equal(signedOut.page.url(), origin + target);
        await signedOut.page.reload();
        await workspaceReady(signedOut.page, target);
        await signedOut.page.locator('.sidebar nav').getByRole('link', { name: 'Dashboard' }).click();
        await workspaceReady(signedOut.page, repDash);
        await signedOut.page.goBack();
        await workspaceReady(signedOut.page, target);
        await signedOut.page.goForward();
        await workspaceReady(signedOut.page, repDash);
        assert.equal(signedOut.page.url(), repDash);
      } finally { await signedOut.context.close(); }
    });

    await check('Attendance Initiative uses workspace styling, visible focus and keyboard selection', async () => {
      const target = '/workspaces?partner=live#/organization/attendance?institution=' + repId;
      await rep.page.goto(origin + target);
      const picker = rep.page.getByRole('button', { name: 'Initiative', exact: true });
      const select = rep.page.locator('main select[name="live-attendance-initiative"]');
      await picker.waitFor();
      const original = await select.inputValue();
      assert.ok(await select.locator('option').count() > 1);
      const height = await picker.evaluate(el => el.getBoundingClientRect().height);
      assert.ok(height >= 44, 'Initiative select height is ' + height);
      await picker.focus();
      await rep.page.keyboard.press('Tab');
      await rep.page.keyboard.press('Shift+Tab');
      assert.equal(await picker.evaluate(el => el.matches(':focus-visible')), true);
      assert.notEqual(await picker.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
      await rep.page.keyboard.press('Space');
      await rep.page.keyboard.press('End');
      await rep.page.keyboard.press('Enter');
      await rep.page.waitForFunction(value => {
        const picker = document.querySelector('main select[name="live-attendance-initiative"]');
        return picker && picker.value !== value;
      }, original);
      assert.notEqual(await select.inputValue(), original);
      assert.equal(new URLSearchParams(new URL(rep.page.url()).hash.split('?')[1]).get('institution'), repId);

      await rep.page.setViewportSize({ width: 390, height: 844 });
      await select.evaluate(el => {
        el.selectedOptions[0].textContent = 'Designing accessible digital experiences for learners and community organizations — Spring 2027';
      });
      await picker.click();
      const longChoice = rep.page.getByRole('option', { name: /Designing accessible digital experiences/ });
      assert.ok(await longChoice.evaluate(el => el.getBoundingClientRect().height > 42), 'Long choices wrap in the menu');
      await rep.page.screenshot({ path: evidence + '/attendance-mobile-long-name.png' });
      const fits = await picker.evaluate(el => el.getBoundingClientRect().right <= innerWidth);
      assert.ok(fits, 'Long option fits in the mobile layout');
      await rep.page.keyboard.press('Escape');
      await select.evaluate(el => { el.disabled = true; });
      assert.equal(await picker.isDisabled(), true);
      assert.equal(await picker.evaluate(el => getComputedStyle(el).cursor), 'not-allowed');
      await rep.page.setViewportSize({ width: 1280, height: 720 });
    });

    await check('Representative scopes preserve organization isolation', async () => {
      assert.equal((await rep.context.request.get(origin + '/api/initiatives/owned?institution=' + repId)).status(), 200);
      assert.equal((await rep.context.request.get(origin + '/api/initiatives/owned?institution=' + greenId)).status(), 404);
      assert.equal((await green.context.request.get(origin + '/api/initiatives/owned?institution=' + repId)).status(), 404);
      assert.equal((await rep.context.request.get(origin + '/workspaces?community=live')).status(), 403);
    });

    await auditWorkspace(rep.page, 'Nebras Representative', repDash);
    await auditWorkspace(green.page, 'Green Horizons Representative', greenDash);
    await inspectPage(rep.page, 'Representative', '/partner/application');
    await inspectPage(rep.page, 'Representative', '/workspaces?partner=live#/auth/application-status', { workspace: true });
    await rep.context.close();
    await green.context.close();

    for (const [role, email, entry] of [
      ['Coach', 'omar.khalil@nebras-academy.test', 'mentor/dashboard'],
      ['Supervisor', 'khaled.momani@nebras-academy.test', 'supervisor/dashboard'],
      ['Outdoor Supervisor', 'nadia.zubi@greenhorizons.test', 'supervisor/dashboard'],
      ['Invited Student', 'sara.hassan@jomail.test', 'student/dashboard'],
      ['Limited Invited Student', process.env.LIMITED_STUDENT_EMAIL, 'student/dashboard'],
      ['Platform Admin', process.env.ROUTE_ADMIN_EMAIL, 'admin/overview'],
    ]) {
      if (!email) continue;
      await check(role + ' browser sign-in and workspace navigation', async () => {
        const session = await account(browser);
        try {
          await signIn(session.page, email, role === 'Platform Admin' ? process.env.ROUTE_ADMIN_PASSWORD : password);
          const mode = role === 'Platform Admin' ? 'community=live' : 'partner=live';
          await auditWorkspace(session.page, role, '/workspaces?' + mode + '#/' + entry);
          await inspectPage(session.page, role, '/account/profile');
          if (role === 'Platform Admin') await inspectPage(session.page, role, '/admin');
          if (role === 'Limited Invited Student') {
            await session.page.goto(origin + '/member/activities');
            await workspaceReady(session.page, '/workspaces?partner=live#/student/dashboard');
          }
          if (role === 'Invited Student') {
            for (const { path } of manifest.filter(row => row.path.startsWith('member/') || row.path === 'garden')) {
              await inspectPage(session.page, 'Individual', '/' + path);
            }
            await inspectPage(session.page, 'Individual', '/billing/subscription');
          }
        } finally { await session.context.close(); }
      });
    }
  } finally {
    await browser.close();
    await writeFile(evidence + '/browser-report.json', JSON.stringify(report, null, 2) + '\n');
    for (const failure of report.failures) console.error(failure);
    console.log(report.routes.length + ' direct/refresh route checks, ' + report.checks.length + ' workflow checks, ' + report.failures.length + ' failures.');
  }
  assert.equal(report.failures.length, 0);
})().catch(error => { console.error(error); process.exitCode = 1; });
