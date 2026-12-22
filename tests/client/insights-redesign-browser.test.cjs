const assert = require('node:assert/strict');
const { mkdir } = require('node:fs/promises');
const { join } = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const { serveInsights, demoAccount, insightsPath } = await import('./helpers/insights-browser.mjs');
  const shots = process.env.SHOTS_DIR;
  if (shots) await mkdir(shots, { recursive:true });
  const server = await serveInsights();
  const browser = await chromium.launch({ executablePath:process.env.CHROME_PATH });
  try {
    const context = await browser.newContext({ viewport:{width:1440,height:1000}, reducedMotion:'reduce' });
    await demoAccount(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(server.origin + insightsPath + '#usage');
    await page.locator('#insights[aria-busy="false"]').waitFor();
    assert.match(await page.locator('#usage-summary').innerText(), /No browser usage data available/);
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
    // The shared header is outside this page's scope; every Insights element must fit the viewport.
    const fits = () => page.evaluate(() => [...document.querySelectorAll('#insights *')]
      .every(el => !el.getClientRects().length || el.getBoundingClientRect().right <= innerWidth + 1));
    assert.equal(await page.locator('#tab-usage').getAttribute('aria-selected'),'true');
    assert.equal(await page.locator('#practice').isHidden(),true);

    // Period totals, the per-day average over observed days and the top websites.
    const site = name => usage.locator('#usage-sites').getByRole('listitem').filter({hasText:name});
    assert.equal(await page.locator('#usage-period').inputValue(),'7');
    for (const [days,total,average,instagram,youtube] of [[7,'2m 31s','50s','1m 1s','1m 30s'],[14,'3m 46s','56s','2m 16s','1m 30s'],[28,'4m 31s','54s','2m 16s','2m 15s']]) {
      await page.locator('#usage-period').selectOption(String(days));
      assert.equal(await usage.locator('#usage-total').innerText(),total);
      assert.equal(await usage.locator('#usage-average').innerText(),average);
      assert.match(await site('Instagram').innerText(),new RegExp(instagram));
      assert.match(await site('YouTube').innerText(),new RegExp(youtube));
      assert.equal(await site('TikTok').count(),0);
    }
    // The last three calendar days: a recorded zero, a recorded day and today without observations.
    const days = await usage.locator('.du-day').evaluateAll(items => items.map(item => [item.dataset.state,item.getAttribute('aria-label').split(': ')[1]]));
    assert.deepEqual(days,[['recorded','0s'],['recorded','1m 1s'],['missing','No data']]);
    assert.equal(new URL(await usage.getByRole('link',{name:/Digital Shield settings/}).evaluate(el=>el.href)).pathname,'/member/shield');
    if (shots) await page.screenshot({path:join(shots,'usage-desktop.png'),fullPage:true,animations:'disabled'});

    for (const width of [1024,768,390,320]) {
      await page.setViewportSize({width,height:900});
      assert.equal(await usage.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,`Usage remains within ${width}px`);
      assert.equal(await fits(),true,`No Insights overflow at ${width}px`);
    }
    await page.setViewportSize({width:390,height:900});
    if (shots) await page.screenshot({path:join(shots,'usage-mobile.png'),fullPage:true,animations:'disabled'});

    // Tabs: click, arrow keys, and links from the earlier single-page layout.
    await page.locator('#tab-practice').click();
    assert.equal(await page.locator('#tab-practice').getAttribute('aria-selected'),'true');
    assert.equal(new URL(page.url()).hash,'#practice');
    assert.equal(await usage.isHidden(),true);
    await page.locator('#tab-practice').press('ArrowRight');
    assert.equal(await page.locator('#tab-usage').evaluate(el=>el===document.activeElement&&el.getAttribute('aria-selected')),'true');
    await page.goto(server.origin + insightsPath + '#adherence');
    await page.locator('#insights[aria-busy="false"]').waitFor();
    assert.equal(await page.locator('#tab-practice').getAttribute('aria-selected'),'true');
    assert.match(await page.locator('#week-progress-value').innerText(),/^\d+ of \d+$|^None due$/);
    assert.equal(await page.locator('#levels-body [data-practice-level]').count(),4);
    assert.ok(await page.locator('#recent-body [data-practice]').count()<=3);

    await page.goto(server.origin + insightsPath + '#beyond');
    await page.locator('#insights[aria-busy="false"]').waitFor();
    assert.equal(await page.locator('#tab-offline').getAttribute('aria-selected'),'true');
    const today = page.locator('#month-body [aria-current="date"]');
    assert.equal(await today.count(),1);
    const recorded = await page.locator('#month-body [data-state="recorded"]').count();
    assert.equal(await page.locator('#month-count').innerText(),`${recorded} ${recorded===1?'day':'days'} recorded`);
    assert.equal(await page.locator('#month-next').isDisabled(),true);
    assert.equal(await page.locator('#participation-body .ins-row').count()>=2,true);
    for (const width of [390,320]) {
      await page.setViewportSize({width,height:900});
      assert.equal(await fits(),true,`Offline Life fits ${width}px`);
      await page.locator('#tab-practice').click();
      assert.equal(await fits(),true,`Plan & Practice fits ${width}px`);
      await page.locator('#tab-offline').click();
    }
    if (shots) await page.screenshot({path:join(shots,'offline-mobile.png'),fullPage:true,animations:'disabled'});
    assert.deepEqual(errors,[]);
    console.log('PASS Insights tabs, usage totals and top websites, last three days, weekly progress, practice levels and offline month');
  } finally {
    await browser.close();
    await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
