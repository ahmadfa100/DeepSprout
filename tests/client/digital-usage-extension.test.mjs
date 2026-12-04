import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {chromium} from 'playwright';
import {demoAccount,insightsPath,serveInsights,shieldPath} from './helpers/insights-browser.mjs';

const run = promisify(execFile);
const extension = fileURLToPath(new URL('../../extensions/digital-shield/',import.meta.url));

test('native observations reach Insights and survive Continue Anyway, restart and disconnect', {timeout:60000}, async t=>{
  const tmp = await mkdtemp(join(tmpdir(),'DeepSproutDigitalUsage-'));
  let context, fixture, server, worker;
  const pageErrors=[];
  try {
    const key = join(tmp,'key.pem'), cert = join(tmp,'cert.pem');
    const openssl = process.env.OPENSSL_PATH || (process.platform==='win32'?join(process.env.ProgramFiles,'Git','usr','bin','openssl.exe'):'openssl');
    await run(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-subj','/CN=localhost','-days','1']);
    fixture = createServer({key:await readFile(key),cert:await readFile(cert)},(_,res)=>res.writeHead(200,{'Content-Type':'text/html'}).end('<h1>Local observation fixture</h1>'));
    fixture.listen(0,'127.0.0.1');
    await once(fixture,'listening');
    server = await serveInsights();
    const site = domain => `https://${domain}:${fixture.address().port}/`;
    async function launch() {
      context = await chromium.launchPersistentContext(join(tmp,'profile'),{channel:'chromium',headless:true,ignoreHTTPSErrors:true,
        args:[`--load-extension=${extension}`,`--disable-extensions-except=${extension}`,'--no-proxy-server',
          '--host-resolver-rules=MAP instagram.com 127.0.0.1, MAP youtube.com 127.0.0.1, MAP reddit.com 127.0.0.1']});
      context.setDefaultTimeout(10000);
      context.on('page',page=>page.on('pageerror',error=>pageErrors.push(error.message)));
      await demoAccount(context);
      worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
      // Controlled OS input signal. Tabs, window focus, storage and message relay are native.
      await worker.evaluate(()=>{chrome.idle.queryState=async()=> 'active';});
    }
    const readDay = () => worker.evaluate(async()=>{
      const {shield} = await chrome.storage.local.get('shield');
      return shield.owners[shield.binding.personId].periods.at(-1);
    });
    async function waitFor(predicate) {
      for (let attempt=0;attempt<65;attempt++) {
        const day=await readDay();
        if (day&&predicate(day)) return day;
        await delay(150);
      }
      assert.fail('Expected measurement was not recorded');
    }
    const open = async path=>{
      const page = await context.newPage();
      await page.goto(server.origin+path);
      return page;
    };
    await launch();
    let shield = await open(shieldPath);
    const popup = await context.newPage();
    await popup.goto(new URL('popup.html',worker.url()).href);
    await popup.locator('#code').click();
    await popup.waitForFunction(()=>document.querySelector('#pairing').value.length===32);
    await shield.evaluate(code=>window.DeepSproutShield.pair(code),await popup.locator('#pairing').inputValue());
    await popup.close();
    const configure = (domains,thresholdSeconds) => shield.evaluate(settings=>window.DeepSproutShield.command('reminder',settings),{domains,thresholdSeconds,enabled:true});
    await configure(['instagram.com','youtube.com'],5);

    const unselected = await context.newPage();
    await unselected.goto(site('reddit.com'));
    await unselected.bringToFront();
    const zero = await waitFor(day=>day.coverageSeconds>0);
    assert.equal(zero.observedSeconds,0);
    assert.deepEqual(zero.seconds,{});
    await shield.bringToFront();
    await unselected.close();
    await shield.evaluate(()=>window.DeepSproutShield.refresh());
    assert.match(await shield.locator('#reminder-usage').innerText(),/^0s recorded/);
    let insights = await open(insightsPath);
    await insights.getByRole('button',{name:/Zero recorded usage/}).waitFor();
    assert.equal(await insights.locator('#usage-total').innerText(),'0s');
    assert.match(await insights.locator('#usage-coverage').innerText(),/1 \/ 14 days/);
    await insights.close();

    const instagram = await context.newPage();
    await instagram.goto(site('instagram.com'));
    await instagram.bringToFront();
    const ig = await waitFor(day=>day.seconds['instagram.com']>=1);
    const youtube = await context.newPage();
    const reminderPage = context.waitForEvent('page',{predicate:page=>page.url().endsWith('reminder.html'),timeout:12000});
    await youtube.goto(site('youtube.com'));
    await youtube.bringToFront();
    const reminder = await reminderPage;
    await reminder.getByRole('button',{name:'Continue Anyway'}).click();
    await reminder.getByText(/Acknowledged for this local period/).waitFor();
    const acknowledged = await readDay();
    assert.ok(acknowledged.seconds['instagram.com']>=ig.seconds['instagram.com']);
    assert.ok(acknowledged.seconds['youtube.com']>0);
    assert.ok(acknowledged.triggerSeconds>=5);
    await reminder.close();
    await youtube.bringToFront();
    const continued = await waitFor(day=>day.seconds['youtube.com']>acknowledged.seconds['youtube.com']+1);
    assert.equal(continued.seconds['instagram.com'],acknowledged.seconds['instagram.com']);
    assert.equal(continued.triggeredAt,acknowledged.triggeredAt);
    assert.equal(continued.reminderState,'Acknowledged');

    await context.close();
    await launch();
    shield = await open(shieldPath);
    await shield.waitForFunction(()=>window.DeepSproutShield?.view().connected);
    const persisted = await readDay();
    assert.ok(persisted.observedSeconds>=continued.observedSeconds);
    assert.equal(persisted.reminderState,'Acknowledged');
    assert.equal(persisted.triggeredAt,acknowledged.triggeredAt);
    await configure(['instagram.com','youtube.com','tiktok.com'],5);
    const sample = await context.newPage();
    await sample.goto(site('youtube.com'));
    await sample.bringToFront();
    const restarted = await waitFor(day=>day.observedSeconds>persisted.observedSeconds+1);
    assert.equal(restarted.reminderState,'Acknowledged');
    assert.equal(restarted.triggeredAt,acknowledged.triggeredAt);
    assert.equal(restarted.configurations.length,2);
    assert.equal(context.pages().some(page=>page.url().endsWith('/reminder.html')),false);
    await sample.close();
    await shield.bringToFront();
    await shield.evaluate(()=>window.DeepSproutShield.refresh());
    await shield.evaluate(()=>window.DeepSproutShield.command('disconnect'));

    insights = await open(insightsPath);
    const recorded = insights.locator('.du-day[data-state="recorded"]');
    await recorded.focus();
    await insights.getByRole('heading',{name:'Reminder configurations',exact:true}).waitFor();
    assert.match(await insights.locator('#usage-day-details').innerText(),/Continued after reminder/);
    assert.match(await insights.getByRole('listitem').filter({hasText:'youtube.com'}).first().innerText(),/\ds/);
    await insights.reload();
    await recorded.waitFor();
    assert.equal(await recorded.count(),1);
    assert.deepEqual(pageErrors,[]);
    t.diagnostic('OS idle was controlled; extension storage, Chromium focus, relay and reload were exercised.');
  } finally {
    await context?.close();
    await server?.close();
    if (fixture?.listening) await new Promise(resolve=>fixture.close(resolve));
    await rm(tmp,{recursive:true,force:true,maxRetries:3});
  }
});
