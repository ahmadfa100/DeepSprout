import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {fixture,page} from './helpers/personal-fixture.mjs';
import {dispatch,read} from '../../src/DeepSprout.Web/wwwroot/src/workspaces/store.js';

// Builds the presentation scenario through the real journal engines and checks
// that every visible figure is backed by an original, internally consistent record.
async function built(){
 const f=fixture();dispatch('demo.signin',{personId:'p-rania'});
 const context=page(f.storage);vm.runInContext(fs.readFileSync(new URL('../../src/DeepSprout.Web/wwwroot/src/js/data/demo-scenarios.js',import.meta.url),'utf8'),context);
 const a=await context.DeepSproutAccount.load();const summary=context.DeepSproutDemoScenarios.build(a,'rania-active-journey');
 return {f,a,summary,context};
}

test('Demo · Rania scenario is built only through validated engine events and pins her personal clock',async()=>{
 const {a,summary,context}=await built();
 assert.equal(summary.personId,'p-rania');assert.equal(a.profile().name,'Rania Yasin');
 assert.equal(a.todayKey,'2026-10-16');assert.equal(a.personalClock().source,'Person-bound demo clock');
 assert.equal(context.DeepSproutDemoScenarios.marker('p-rania').scenario,'rania-active-journey');
 const p=a.plan();assert.equal(p.status,'Active');assert.equal(p.week,3);assert.equal(p.day,19);assert.equal(p.personId,'p-rania');
});

test('Demo · six setup answers shape the existing plan without assessment records', async()=>{
 const {a}=await built(), record=a.exportRecord();
 assert.equal(Object.keys(a.profile().setup.answers).length,6);
 assert.equal(record.assessmentAttempts.length,0);
 assert.equal(record.plan.baselineIds,undefined);
});

test('Demo retains reviews without simulated practice scores or rewards',async()=>{
 const {a}=await built(), record=a.exportRecord(), plan=a.plan();
 assert.equal(record.activityAttempts.length,0);
 assert.equal(record.levelEvents.filter(event=>event.choice==='next').length,0);
 assert.ok(a.training().every(row=>row.level===1));
 assert.ok(a.practiceGarden().types.every(row=>row.sources.length===0));
 const history=a.reviews().history;
 assert.deepEqual(history.map(row=>row.week),[1,2]);
 for(const row of history) {
   assert.equal(row.personId,'p-rania');
   assert.equal(row.cycleId,plan.cycleId);
   assert.equal(row.journeyId,plan.journeyId);
 }
 assert.equal(a.browserUsage?.().days?.filter?.(day=>day.minutes>0).length||0,0);
 const state=read();
 assert.equal(state.bookings.find(row=>row.id==='b-rania').status,'Waitlisted');
 assert.equal(state.admissions.find(row=>row.id==='adm-rania').status,'Accepted');
});
test('Demo · another Person cannot read the scenario journal and the scenario cannot be built over existing records',async()=>{
 const {f,a,context}=await built();
 assert.throws(()=>context.DeepSproutDemoScenarios.build(a,'rania-active-journey'),/already has records/);
 dispatch('demo.signin',{personId:'p-yara'});assert.throws(()=>a.plan(),/identity|session|changed|person/i);
 const yara=await page(f.storage).DeepSproutAccount.load();assert.equal(yara.plan(),null);assert.equal(yara.exportRecord().activityAttempts.length,0);
});

test('Demo · Insights and history retain self-reported routines',async()=>{
 const {a}=await built(), history=a.history();
 assert.ok(history.every(event=>event.kind!=='practice'));
 assert.ok(history.some(event=>event.kind==='routine' && /self-reported/.test(event.note)));
 assert.ok(history.every(event=>event.kind!=='baseline'));
});

test('Demo · reviewing later weeks schedules practice and routine records only',async()=>{
 const {a}=await built(), record=a.exportRecord();
 assert.equal(record.assessmentAttempts.length,0);
 assert.ok(record.scheduledActions.every(action=>['practice','routine','rest','review'].includes(action.kind)));
 assert.ok(a.nextSteps().every(step=>!step.href.includes('/lab/')));
});
