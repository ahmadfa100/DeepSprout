import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, page, setupJournal } from './helpers/personal-fixture.mjs';
import { dispatch } from '../../src/DeepSprout.Web/wwwroot/src/workspaces/store.js';

const journalKey = person => `deepsprout-account-changes-v1:person:${person}`;
const date = '2026-10-01';
const at = date + 'T09:00:00Z';

function seedHistory(f, person) {
 const run = {id:'historic-run',personId:person,definitionId:'digital-habits',status:'In progress',startedAt:at};
 const attempt = {id:run.id,personId:person,definitionId:run.definitionId,kind:'baseline',status:'Completed',
   version:'DH-1.0',protocolVersion:'DH-protocol-1',scoringVersion:'DH-sum-1',official:true,valid:true,
   score:17,on:date,startedAt:at,completedAt:at,raw:{answers:{q1:3}}};
 const events=JSON.parse(f.values.get(journalKey(person)) || '[]');
 events.push({type:'assessment.start',at,run},{type:'assessment.progress',at,id:run.id,answers:{q1:3}},
   {type:'assessment.add',at,attempt});
 f.values.set(journalKey(person),JSON.stringify(events));
 return attempt;
}

test('Retired browser assessment writes cannot append or modify journal events', async()=>{
 const f=fixture(), person=f.register();
 const a=await page(f.storage).DeepSproutAccount.load();
 setupJournal(a);
 const original=f.values.get(journalKey(person));
 for(const type of ['assessment.start','assessment.progress','assessment.interrupt','assessment.add'])
  assert.throws(()=>a.mutate({type}),/Lab has been retired/);
 assert.equal(f.values.get(journalKey(person)),original);
 for(const method of ['beginAssessment','assessmentDraft','saveAssessmentProgress','checkIns','checkInWindow'])
  assert.equal(typeof a[method],'undefined');
});

test('Legacy assessment journal entries survive replay without a visible result or comparison',async()=>{
 const f=fixture(), person=f.register(), expected=seedHistory(f,person);
 const original=f.values.get(journalKey(person));
 const a=await page(f.storage).DeepSproutAccount.load();
 const record=a.exportRecord();
 const actual=record.assessmentAttempts.find(item=>item.id===expected.id);
 assert.equal(actual.scoringVersion,expected.scoringVersion);
 assert.equal(actual.score,expected.score);
 assert.equal(actual.raw.answers.q1,3);
 assert.equal(record.assessmentRuns[0].answers.q1,3);
 assert.equal(record.assessmentRuns[0].status,'Completed');
 assert.equal(f.values.get(journalKey(person)),original);
 assert.ok(a.history().every(event=>event.kind!=='baseline'));
 assert.ok(a.nextSteps().every(step=>!step.href.includes('/lab/')));
});

test('Another local person cannot read or change the prior person’s historical journal',async()=>{
 const f=fixture(), person=f.register(), expected=seedHistory(f,person);
 const a=await page(f.storage).DeepSproutAccount.load();
 f.register('Personal B');
 const b=await page(f.storage).DeepSproutAccount.load();
 assert.equal(b.exportRecord().assessmentAttempts.length,0);
 assert.throws(()=>a.mutate({type:'assessment.add',attempt:expected}),/identity changed/);
 dispatch('demo.signin',{personId:person});
 assert.equal((await page(f.storage).DeepSproutAccount.load()).exportRecord().assessmentAttempts[0].id,expected.id);
});

test('Setup save failures are atomic and a fresh page resumes the same personal inputs',async()=>{
 const f=fixture(), person=f.register(), a=await page(f.storage).DeepSproutAccount.load();
 setupJournal(a);
 const original=f.values.get(journalKey(person));
 f.fail('*');
 assert.throws(()=>a.mutate({type:'setup.save',setup:{availableDays:'5'}}),/could not be saved/);
 assert.equal(f.values.get(journalKey(person)),original);
 f.fail('');
 const b=await page(f.storage).DeepSproutAccount.load();
 assert.equal(b.profile().setup.availableDays,'3');
 f.register('Personal B');
 assert.equal((await page(f.storage).DeepSproutAccount.load()).profile().setup,null);
});

test('Activation needs a goal and commitment and creates one original 28-day plan at Level 1',async()=>{
 const f=fixture(), person=f.register(), a=await page(f.storage).DeepSproutAccount.load();
 assert.throws(()=>a.mutate({type:'plan.activate',commitment:{title:'Walk'}}),/Choose your own goal/);
 setupJournal(a);
 assert.throws(()=>a.mutate({type:'plan.activate'}),/offline commitment/);
 a.mutate({type:'plan.activate',commitment:{title:'A five-minute walk'}});
 const record=a.exportRecord();
 assert.equal(record.plan.personId,person);
 assert.equal(a.plan().lengthDays,28);
 assert.equal(record.plan.baselineIds,undefined);
 assert.equal(record.levelEvents.length,4);
 assert.ok(record.levelEvents.every(row=>row.level===1&&row.sourcePlanId===record.plan.id));
 assert.throws(()=>a.mutate({type:'plan.activate',commitment:{title:'Walk'}}),/already active/);
});

test('Older assessment results and demo clock changes never affect the plan or weekly review',async()=>{
 const f=fixture(), person=f.register(), expected=seedHistory(f,person);
 const a=await page(f.storage).DeepSproutAccount.load();
 a.setDemoClock('2026-09-30T12:00:00+03:00');
 setupJournal(a);
 a.mutate({type:'plan.activate',commitment:{title:'Walk'}});
 assert.equal(a.exportRecord().plan.baselineIds,undefined);
 a.setDemoClock('2026-10-06T12:00:00+03:00');
 assert.equal(a.reviews().history.length,0);
 assert.ok(a.weeklyProposal(1).evidence);
 assert.equal(a.exportRecord().assessmentAttempts[0].id,expected.id);
 assert.ok(a.nextSteps().every(step=>!step.href.includes('/lab/')));
});

test('Preview and tour state persist for the current person through save errors and reload',async()=>{
 const f=fixture(), person=f.register(), a=await page(f.storage).DeepSproutAccount.load();
 setupJournal(a);
 a.mutate({type:'onboarding.preview',preview:{goal:'reduce-scrolling',days:2,minutes:10,commitment:{title:'Walk'}}});
 a.mutate({type:'plan.activate',commitment:{title:'Walk'}});
 f.fail('*');
 assert.throws(()=>a.mutate({type:'tour.record',status:'Completed'}),/could not be saved/);
 assert.equal(a.tour(),null);
 f.fail('');
 a.mutate({type:'tour.record',status:'Skipped'});
 const b=await page(f.storage).DeepSproutAccount.load();
 assert.equal(b.tour().personId,person);
 assert.equal(b.tour().status,'Skipped');
 assert.equal(b.preview().minutes,10);
 f.register('Tour B');
 assert.equal((await page(f.storage).DeepSproutAccount.load()).tour(),null);
});

test('An upgraded Student keeps the same identity and existing work on starting Quick Setup',async()=>{
 const f=fixture();
 dispatch('demo.signin',{personId:'p-noor'});
 const before=JSON.stringify(JSON.parse(f.values.get('deepsprout-ecosystem-demo-v1')).submissions);
 dispatch('account.upgrade',{consent:true});
 const a=await page(f.storage).DeepSproutAccount.load();
 assert.equal(a.id,'person:p-noor');
 assert.equal(a.plan(),null);
 assert.equal(a.exportRecord().assessmentAttempts.length,0);
 setupJournal(a);
 assert.equal(JSON.stringify(JSON.parse(f.values.get('deepsprout-ecosystem-demo-v1')).submissions),before);
});
