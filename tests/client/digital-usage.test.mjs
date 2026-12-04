import assert from 'node:assert/strict';
import test from 'node:test';
import {addSeconds, contextEligible, eligibleSeconds, localPeriod, newPeriod, recordConfiguration, reminderEligibility} from '../../extensions/digital-shield/observation.js';
import {recordVerification, nextVerificationBatch} from '../../extensions/digital-shield/verification.js';
import {fixture, page} from './helpers/personal-fixture.mjs';

const sites = ['instagram.com','youtube.com'];
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const previous = (days, now) => new Date(now.getFullYear(),now.getMonth(),now.getDate()-days,12).getTime();
const plain = value => JSON.parse(JSON.stringify(value));

async function setup(name) {
  const f = fixture();
  const personId = f.register(name);
  const context = page(f.storage);
  const account = await context.DeepSproutAccount.load();
  const now = new Date();
  const id = 'a'.repeat(32);
  const config = (revision, thresholdSeconds, domainList=sites, days=30) => ({personId,revision:revision.repeat(32),
    domains:domainList,thresholdSeconds,enabled:true,at:previous(days,now),timezone});
  const record = (days, seconds, config, zone=timezone, coverage=Object.values(seconds).reduce(addSeconds,0)) => {
    const at = Math.min(previous(days,now),+now);
    const period = {...newPeriod(at),...localPeriod(at,zone),seconds,observedSeconds:Object.values(seconds).reduce(addSeconds,0),
      coverageSeconds:coverage,samples:coverage?1:0,firstObservation:coverage?at-coverage*1000:null,lastObservation:coverage?at:null};
    if (config) {
      recordConfiguration(period, config).coverageSeconds=coverage;
      if (coverage) period.configVersions.push(config.revision);
    }
    return period;
  };
  const snapshot = (periods, reminder, sequence=1, installationId=id) => ({installationId,sequence,personId,periods,reminder,
    version:'0.2.0',policy:'active-domain-1',observedAt:Date.now(),connectedAt:+now,history:[],acknowledged:0});
  const connection = installationId => ({installationId,token:'b'.repeat(32)});
  const pair = evidence => account.syncShield(evidence,connection(evidence.installationId));
  return {f,account,config,record,snapshot,pair,now};
}

test('exact boundaries and historical thresholds stay independent from observed durations',async()=>{
  const {account,config,record,snapshot,pair} = await setup('Usage boundaries');
  const minute = config('c',60), hour = config('d',3600);
  const periods = [record(1,{'instagram.com':59},minute),record(2,{'youtube.com':60},minute),
    record(3,{'instagram.com':30,'youtube.com':31},minute),record(4,{'youtube.com':60},hour),
    record(5,{'instagram.com':59.999},minute),record(6,{'instagram.com':60.001},minute)];
  pair(snapshot(periods,hour));
  let observed = account.browserUsage().calendar.filter(d=>d.totalSeconds!==null).reverse();
  assert.deepEqual(plain(observed.map(day=>[day.totalSeconds,day.thresholdSeconds,day.reminderStatus])),[
    [59,60,'Below reminder for recorded usage'], [60,60,'Reminder reached'], [61,60,'Above reminder'],
    [60,3600,'Below reminder for recorded usage'], [59.999,60,'Below reminder for recorded usage'], [60.001,60,'Above reminder']]);
  account.syncShield(snapshot(periods,config('e',120,['tiktok.com'],0),2));
  assert.deepEqual(plain(account.browserUsage().calendar.filter(d=>d.totalSeconds!==null).reverse()),plain(observed));
  assert.equal(account.browserUsage().thresholdSeconds,120);
});

test('same-day configuration changes, zero usage, and missing days reconcile independently',async()=>{
  const {account,config,record,snapshot,pair} = await setup('Usage scopes');
  const original = config('c',60), changed = config('d',90,['instagram.com','tiktok.com'],1);
  const positive = record(1,{'instagram.com':60,'youtube.com':15},original);
  recordConfiguration(positive,changed);
  const zero = record(2,{},original,timezone,12);
  pair(snapshot([positive,zero],changed));
  const {calendar,observedDays,averageDailySeconds,siteBreakdown,comparison} = account.browserUsage(7);
  assert.equal(calendar.at(-1).totalSeconds,null);
  assert.equal(calendar.at(-2).configurations.length,2);
  assert.equal(calendar.at(-2).thresholdSeconds,null);
  assert.equal(calendar.at(-3).totalSeconds,0);
  assert.equal(calendar.at(-3).coverageSeconds,12);
  assert.deepEqual(plain(siteBreakdown),[
    {site:'instagram.com',seconds:60,share:0.8},{site:'youtube.com',seconds:15,share:0.2},{site:'tiktok.com',seconds:null,share:0}]);
  assert.equal(observedDays,2);
  assert.equal(averageDailySeconds,37.5);
  assert.equal(comparison,null);
});

test('zero-only and one-day evidence never produces a trend. Duplicate sync and disconnect are neutral',async()=>{
  const {f,account,config,record,snapshot,pair} = await setup('Usage zero');
  const reminder = config('c',60);
  const zero = record(2,{},reminder,timezone,12);
  const evidence = snapshot([zero],reminder);
  pair(evidence);
  const changeCount = account.changeCount();
  account.syncShield(evidence);
  assert.equal(account.changeCount(),changeCount);
  account.disconnectShield();
  const loaded = await page(f.storage).DeepSproutAccount.load();
  const usage = loaded.browserUsage();
  assert.equal(usage.observedDays,1);
  assert.equal(usage.totalSeconds,0);
  assert.deepEqual(plain(usage.siteBreakdown),sites.map(site=>({site,seconds:0,share:0})));
  assert.equal(usage.comparison,null);
  assert.match(usage.comparisonReason,/Not enough comparable data/);
});

test('a positive current window and a previous window with a zero average suppress change percentages',async()=>{
  const {account,config,record,snapshot,pair} = await setup('Usage previous zero');
  const reminder = config('c',60);
  pair(snapshot([record(1,{'instagram.com':60},reminder),record(8,{},reminder,timezone,12)],reminder));
  const usage = account.browserUsage(14);
  assert.equal(usage.calendar.slice(0,7).find(day=>day.totalSeconds!==null).totalSeconds,0);
  assert.equal(account.browserUsage(7).averageDailySeconds,60);
  assert.equal(usage.comparison,null);
});

test('calendar totals merge timezone fragments once and retain nonoverlapping dates after installation replacement',async()=>{
  const {account,config,record,snapshot,pair} = await setup('Usage timezones');
  const reminder = config('c',60);
  const zone = timezone==='UTC'?'Europe/Paris':'UTC';
  const old = record(9,{'instagram.com':70},reminder);
  const current = record(1,{'instagram.com':20},reminder);
  const fragment = {...record(1,{'youtube.com':40},reminder,zone),day:current.day,key:`${current.day}|${zone}`};
  pair(snapshot([old,current,fragment],reminder));
  assert.equal(account.browserUsage().observedDays,2);
  assert.equal(account.browserUsage().calendar.at(-2).reminderStatus,'Reminder reached');
  const replacement = record(1,{'youtube.com':20},reminder);
  pair(snapshot([replacement],reminder,1,'b'.repeat(32)));
  assert.equal(account.browserUsage(7).totalSeconds,20);
  assert.equal(account.browserUsage(14).totalSeconds,90);
  assert.equal(account.browserUsage(28).observedDays,2);
});

test('active audible tabs can count during input idle, while locked, muted and background contexts stay excluded',()=>{
  const c = {active:true,focused:true,minimized:false,idle:'idle',audible:true,domain:'youtube.com',selected:sites};
  assert.equal(contextEligible(c),true);
  for (const patch of [{idle:'locked'},{audible:false},{active:false},{focused:false},{minimized:true}]) {
    assert.equal(contextEligible({...c,...patch}),false);
  }
});

test('a clock rollback cannot count an interval that overlaps previously saved evidence',()=>{
  const first={at:10000,mono:1000,documentId:'document',periodKey:'2026-12-04|UTC'};
  const second={...first,at:11000,mono:2000};
  assert.equal(eligibleSeconds(first,second,10000).seconds,1);
  assert.deepEqual(eligibleSeconds(first,second,10001),{seconds:0,reason:'Clock overlaps recorded time'});
  assert.equal(eligibleSeconds(first,{...second,documentId:'other'},10000).seconds,0);
});

test('reminder counts a shared group once per recorded local date even after restart, scope and timezone changes',()=>{
  const config = {domains:sites,enabled:true,thresholdSeconds:60};
  const day = '2026-12-04';
  const periods = [{day,timezone:'UTC',seconds:{'youtube.com':31},reminderState:'NotReached'},
    {day,timezone:'Asia/Amman',seconds:{'instagram.com':29},reminderState:'NotReached'}];
  assert.deepEqual(reminderEligibility(periods,day,config),{seconds:60,eligible:true});
  assert.equal(reminderEligibility(periods,day,{...config,domains:['instagram.com']}).eligible,false);
  periods[1].reminderState='Acknowledged';
  const persisted=plain(periods);
  assert.equal(reminderEligibility(persisted,day,{...config,thresholdSeconds:5}).eligible,false);
  assert.equal(reminderEligibility(persisted,'2026-12-05',config).seconds,0);
});

test('verification rounds only the aggregated duration and retries the same batch until acknowledged',()=>{
  const period={key:'2026-12-04|UTC',day:'2026-12-04',timezone:'UTC'};
  const server={confirmed:true,localDate:period.day,sequence:0,drafts:{}};
  for(let n=0;n<10;n++)recordVerification(server,period,{domains:sites},'youtube.com',0.1);
  const pending=nextVerificationBatch(server);
  assert.equal(pending.siteSeconds['youtube.com'],1);
  assert.equal(nextVerificationBatch(server),pending);
  server.sequence=1;
  server.pending=null;
  assert.equal(nextVerificationBatch(server),null);
});
