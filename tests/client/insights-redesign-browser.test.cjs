const assert = require('node:assert/strict');
const { mkdir } = require('node:fs/promises');
const { join } = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const { serveInsights, demoAccount, insightsPath, shieldPath } = await import('./helpers/insights-browser.mjs');
  const baseline = process.env.INSIGHTS_BASELINE;
  const shots = process.env.SHOTS_DIR;
  if (shots) await mkdir(shots, { recursive:true });
  const server = await serveInsights(baseline);
  const browser = await chromium.launch({ executablePath:process.env.CHROME_PATH });
  try {
    const context = await browser.newContext({ viewport:{width:1440,height:1000}, reducedMotion:'reduce' });
    await demoAccount(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(server.origin + insightsPath);
    await page.locator('#insights[aria-busy="false"]').waitFor();
    assert.match(await page.locator('#usage-body').innerText(), /No browser usage data available/);
    await page.evaluate(() => window.DeepSproutAccount.load().then(account => {
      const {keyOf, addDays} = window.DeepSproutAccount;
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const now = new Date(), personId = window.DeepSproutPersonal.subject();
      const domains = ['instagram.com','youtube.com'];
      const configuration = (revision, thresholdSeconds, date, sites = domains) =>
        ({personId, revision:revision.repeat(32), domains:sites, thresholdSeconds, enabled:true, at:+addDays(date,-1), timezone});
      const current = configuration('c',60,now,['instagram.com','youtube.com','tiktok.com']);
      current.at = +now;
      const record = (offset, seconds, coverageSeconds, version) => {
        const date = addDays(now,-offset), day = keyOf(date), observedSeconds = Object.values(seconds).reduce((a,b)=>a+b,0);
        const lastObservation = Math.min(+date,+now);
        return {day,timezone,key:`${day}|${timezone}`,seconds,coverageSeconds,observedSeconds,samples:10,gaps:1,
          firstObservation:lastObservation-coverageSeconds*1000,lastObservation,reminderState:'NotReached',
          configVersions:[version.revision],configurations:[{...version,coverageSeconds}]};
      };
      const earlier = configuration('b',90,addDays(now,-3));
      const yesterday = configuration('d',60,addDays(now,-1));
      const installationId = 'a'.repeat(32);
      account.syncShield({installationId,sequence:1,personId,version:'0.2.0',policy:'active-domain-1',observedAt:+now,
        connectedAt:+now,periods:[record(20,{'youtube.com':45},45,earlier),record(8,{'instagram.com':75},75,earlier),
          record(3,{'youtube.com':90},90,earlier),record(2,{},10,yesterday),record(1,{'instagram.com':61},61,yesterday)],
        reminder:current,history:[],acknowledged:0}, {installationId,token:'a'.repeat(32)});
    }));
    await page.reload();
    await page.locator('#insights[aria-busy="false"]').waitFor();
    const usage = page.locator('#usage');
    const capture = name => usage.screenshot({path:join(shots,name),animations:'disabled',
      style:'[data-site-header], .azm-chat { visibility: hidden }'});
    if (baseline) {
      assert.equal(await usage.locator('button.ins-cell[data-band="over"]').count(), 3);
      await capture('before.png');
      await page.setViewportSize({width:320,height:900});
      console.log('Baseline page overflow at 320px:',await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth));
      return;
    }
    const period = days => usage.getByRole('button',{name:`${days} days`,exact:true});
    assert.equal(await period(14).getAttribute('aria-pressed'),'true');
    for (const [days,total,coverage,instagram,youtube] of [[14,'3m 46s',4,'2m 16s','1m 30s'],[7,'2m 31s',3,'1m 1s','1m 30s'],[28,'4m 31s',5,'2m 16s','2m 15s']]) {
      await period(days).click();
      assert.equal(await usage.locator('[data-usage-day]').count(),days);
      assert.equal(await usage.locator('#usage-total').innerText(),total);
      assert.match(await usage.locator('#usage-coverage').innerText(),new RegExp(`${coverage} / ${days} days`));
      assert.match(await usage.getByRole('listitem').filter({hasText:'instagram.com'}).innerText(),new RegExp(instagram));
      assert.match(await usage.getByRole('listitem').filter({hasText:'youtube.com'}).innerText(),new RegExp(youtube));
      assert.match(await usage.getByRole('listitem').filter({hasText:'tiktok.com'}).innerText(),/No data/);
    }
    await period(14).click();
    assert.equal(await usage.locator('.ins-period-thumb').evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
    const sameScale = () => usage.getByRole('button',{name:/1m 1s recorded/}).locator('.du-bar').evaluate(el=>
      [el.style.getPropertyValue('--height'),getComputedStyle(el).backgroundColor]);
    const originalBar = await sameScale();
    await page.evaluate(async () => {
      const account = await window.DeepSproutAccount.load();
      const snapshot = account.shield().snapshot;
      snapshot.observedAt=Date.now();
      snapshot.sequence++;
      snapshot.periods.at(-1).configurations[0].thresholdSeconds=3600;
      account.syncShield(snapshot);
      window.dispatchEvent(new CustomEvent('deepsprout:shield'));
    });
    assert.deepEqual(await sameScale(),originalBar);
    assert.match(await usage.locator('.du-chart-note').innerText(),/1h/);
    await page.evaluate(async () => {
      const account = await window.DeepSproutAccount.load();
      const snapshot = account.shield().snapshot;
      snapshot.observedAt=Date.now();
      snapshot.sequence++;
      snapshot.periods.at(-1).configurations[0].thresholdSeconds=60;
      account.syncShield(snapshot);
      window.dispatchEvent(new CustomEvent('deepsprout:shield'));
    });
    const bar = usage.getByRole('button',{name:/1m 1s recorded/});
    await bar.focus();
    assert.match(await usage.locator('#usage-day-details').innerText(),/Above reminder/);
    await bar.press('ArrowLeft');
    assert.match(await usage.locator('#usage-day-details').innerText(),/Zero recorded usage/);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    assert.match(await usage.locator('#usage-day-details').innerText(),/No data/);
    await page.keyboard.press('Escape');
    await bar.click();
    assert.match(await usage.locator('#usage-day-details').innerText(),/instagram\.com/);
    assert.match(await usage.innerText(),/Not enough comparable data to identify a trend yet/);
    assert.equal(new URL(await usage.getByRole('link',{name:/Digital Shield settings/}).evaluate(el=>el.href)).pathname,shieldPath);
    await usage.getByText('About this data',{exact:true}).click();
    assert.match(await usage.locator('#usage-measurement').innerText(),/Last successful sync/);
    await usage.getByText('About this data',{exact:true}).click();
    await bar.press('Escape');
    await page.evaluate(()=>document.activeElement.blur());
    await page.mouse.move(1,1);
    if (shots) await capture('after-desktop.png');
    for (const width of [1024,768,390,320]) {
      await page.setViewportSize({width,height:900});
      await period(28).click();
      assert.equal(await usage.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,`Usage remains within ${width}px`);
      assert.equal(await usage.locator('.du-chart').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
      if (width>=390) assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    }
    await page.setViewportSize({width:390,height:900});
    await period(14).click();
    if (shots) await capture('after-mobile.png');
    await page.locator('.ins-section-nav a[href="#adherence"]').click();
    await page.locator('.ins-section-nav a[href="#adherence"][aria-current="location"]').waitFor();
    assert.equal(await page.locator('#adherence .ins-day').count(),7);
    assert.deepEqual(errors,[]);
    console.log('PASS Digital Usage period totals, website shares, accessible interactions, responsive layout and plan navigation');
  } finally {
    await browser.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
