import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fixture,page,setupJournal} from './helpers/personal-fixture.mjs';
import {dispatch,read,snapshotForTests} from '../../src/DeepSprout.Web/wwwroot/src/workspaces/store.js';
import {assignmentDefinition,deprecatedPractice} from '../../src/DeepSprout.Web/wwwroot/src/workspaces/activity-contract.js';
const catalog=JSON.parse(fs.readFileSync(new URL('../../src/DeepSprout.Web/App_Data/practices.json',import.meta.url)));
async function activated(){const f=fixture(),pid=f.register('Round Two B'),a=await page(f.storage).DeepSproutAccount.load();a.setDemoClock('2026-10-16T12:00:00+03:00');setupJournal(a);a.mutate({type:'plan.activate',commitment:{title:'Walk outside'},schedule:[{date:'2026-10-19',activityType:'depth',minutes:3},{date:'2026-10-20',activityType:'listening',minutes:3}]});return {f,pid,a};}
const content=(a,type='depth')=>a.practiceDefinitions(type).find(d=>d.access.allowed);
test('2B-1 catalog has exactly four executable families, difficulty-specific content, media and complete version metadata',()=>{
 assert.deepEqual([...new Set(catalog.definitions.map(d=>d.practiceType))].sort(),['depth','digital-judgment','listening','visual-observation']);assert.equal(new Set(catalog.definitions.map(d=>d.id)).size,36);
 for(const family of ['visual-observation','digital-judgment'])for(const level of [1,2,3])assert.equal(catalog.definitions.filter(d=>d.practiceType===family&&d.level===level).length,3);
 for(const d of catalog.definitions){for(const k of ['id','version','contentVersion','level','goalTags','estimatedMinutes','instructions','responseMethod','validationVersion','accessibilityModes','repetition','rewardPolicyVersion'])assert.ok(d[k]);assert.equal(deprecatedPractice(d),false);assert.ok(d.questions.length>=4);for(const q of d.questions)assert.ok(Number.isInteger(q.answer)&&q.answer>=0&&q.answer<q.options.length);if(d.audio){const bytes=fs.readFileSync(new URL('../../src/DeepSprout.Web/wwwroot/'+d.audio,import.meta.url));assert.equal(bytes.toString('ascii',0,4),'RIFF');assert.ok(bytes.length>10000);}}
});
test('2B-1 assignment pins approved ID/version/instructions before catalog edits and rejects old taxonomy',()=>{const f=fixture();let s=read();const original=assignmentDefinition(s,'Depth Practice');s.activityCatalog[0].description='Future replacement';s.activityCatalog[0].version=2;assert.notEqual(original.definitionSnapshot.description,s.activityCatalog[0].description);assert.equal(original.activityVersion,1);for(const name of ['Stillness & Reflection','Intentional Pause','Quiet Break','Evening Stillness','Weekly Reflection'])assert.equal(deprecatedPractice({name}),true);s.activityCatalog.push({id:'bad',title:'Quiet Break',version:1,status:'Published'});assert.throws(()=>assignmentDefinition(s,'Quiet Break'),/approved/);snapshotForTests(s);dispatch('demo.signin',{personId:'p-leen'});assert.throws(()=>dispatch('admin.catalog.save',{collection:'activityCatalog',id:'bad',description:'Old content',status:'Published'}),/Retired/);assert.throws(()=>assignmentDefinition(read(),'Protected Work'),/approved/);assert.equal(assignmentDefinition(read(),'Reasoning & Digital Judgment').definitionSnapshot.practiceType,'digital-judgment');});
test('Browser practice drafts retain responses but cannot create scores, progression or rewards',async()=>{
  const {a,f}=await activated();
  assert.deepEqual(Array.from(a.training(),t=>t.level),[1,1,1,1]);
  const definition=content(a), draft=a.beginPractice(definition.id);
  const answers=definition.questions.map(()=>0);
  a.progressPractice(draft.id,'save',{responses:{answers}});
  const restored=await page(f.storage).DeepSproutAccount.load();
  assert.deepEqual(Array.from(restored.practiceHistory()[0].responses.answers),Array.from(answers));
  assert.throws(()=>restored.submitPractice(draft.id,{answers}),/requires a signed-in Individual account/);
  assert.throws(()=>restored.mutate({type:'practice.submit',id:draft.id,responses:{answers}}),/requires a signed-in Individual account/);
  assert.equal(restored.exportRecord().activityAttempts.length,0);
  assert.equal(restored.training().some(t=>t.eligible),false);
  assert.ok(restored.practiceGarden().types.every(t=>t.sources.length===0));
});
test('Browser practice drafts stay person-scoped and forged completions cannot earn sources',async()=>{
  const {a,f,pid}=await activated(), definition=content(a,'visual-observation');
  const draft=a.beginPractice(definition.id);
  assert.throws(()=>a.progressPractice(draft.id,'answer',{question:0,answer:0}),/study/i);
  a.progressPractice(draft.id,'observe');
  a.progressPractice(draft.id,'answer',{question:0,answer:0});
  const restored=await page(f.storage).DeepSproutAccount.load();
  assert.deepEqual(Array.from(restored.practiceHistory()[0].responses.answers),[0]);
  const invalid=a.mutate({type:'attempt.add',attempt:{id:'timer-only',activityType:'depth',valid:true,outcome:'Timer finished'}});
  assert.equal(invalid.attempt.valid,false);
  assert.ok(a.practiceGarden().types.every(t=>t.sources.length===0));
  dispatch('demo.signin',{personId:'p-noor'});
  assert.throws(()=>restored.practiceHistory(),/identity|changed|person|session/i);
  const before=JSON.stringify(read().submissions);
  dispatch('account.upgrade',{consent:true});
  assert.equal(JSON.stringify(read().submissions),before);
  dispatch('demo.signin',{personId:pid});
  assert.equal((await page(f.storage).DeepSproutAccount.load()).practiceHistory()[0].id,draft.id);
});
test('2B-1 both Coach contexts create real version-pinned assignments; catalog edits preserve instructions through submission and upgrade',()=>{
 const f=fixture();dispatch('demo.signin',{personId:'p-maya'});const program=dispatch('mentor.program.save',{title:'Pinned Program',description:'Practice version snapshot',purpose:'Learn with the original source',start:'2026-10-16',end:'2026-10-30',activities:['Depth Practice'],stages:[{id:'version-stage',title:'Read',objective:'Read the original source.',date:'2026-10-20'}],newGroups:[{name:'First pinned group'}]});dispatch('mentor.program.publish',{id:program});const independent=dispatch('mentor.assignment.create',{groupId:'g-fresh',activity:'Depth Practice',title:'Original reading assignment',instructions:'Read the original version and explain one relationship.',due:'2026-10-25'});dispatch('demo.signin',{personId:'p-karim'});const institutional=dispatch('mentor.assignment.create',{groupId:'g-today-a',activity:'Depth Practice',title:'Original institutional reading',instructions:'Explain the original source in your own words.',due:'2026-10-25'});
 dispatch('demo.signin',{personId:'p-leen'});dispatch('admin.catalog.save',{collection:'activityCatalog',id:'activity-0',description:'A future changed definition',status:'Published'});
 dispatch('demo.signin',{personId:'p-maya'});const lateGroup=dispatch('mentor.group.save',{programId:program,name:'Later pinned group',purpose:'Original material'});assert.equal(read().assignments.find(a=>a.groupId===lateGroup).activityVersion,1,'Program publication keeps its content reference even for later groups');
 const records=read().assignments.filter(a=>[independent,institutional].includes(a.id));assert.equal(records.length,2);for(const r of records){assert.equal(r.activityId,'activity-0');assert.equal(r.activityVersion,1);assert.equal(r.definitionSnapshot.version,1);assert.notEqual(r.definitionSnapshot.description,'A future changed definition');}
 dispatch('demo.signin',{personId:'p-noor'});dispatch('member.task.submit',{assignmentId:independent,text:'I read the original version and can explain the shared relationship.'});const sub=read().submissions.find(s=>s.assignmentId===independent);assert.equal(sub.activityReference.version,1);assert.equal(sub.instructionsSnapshot,records.find(a=>a.id===independent).instructions);dispatch('account.upgrade',{consent:true});assert.equal(read().submissions.find(s=>s.id===sub.id).activityReference.version,1);
});
test('A stored retired Roadmap slot points to its replacement while legacy rewards stay attributed',async()=>{
  const {a,f,pid}=await activated(), key='deepsprout-account-changes-v1:person:'+pid;
  const events=JSON.parse(f.storage.getItem(key));
  const scheduled=events.find(e=>e.type==='plan.activate').recoveryTransaction.actions.find(a=>a.kind==='practice');
  scheduled.activityType='practical';
  events.push({type:'attempt.add',attempt:{id:'old-practice',activityType:'practical',valid:true,on:'2026-10-17',outcome:'Challenge finished'}});
  events.push({type:'practice.start',run:{id:'retired-draft',personId:pid,activityType:'practical',on:'2026-10-17',status:'Started',
    definitionSnapshot:{practiceType:'practical',responseMethod:'artifact-description'},responses:{artifact:'Original draft'},observedSeconds:0,transitions:[]}});
  f.storage.setItem(key,JSON.stringify(events));
  const current=await page(f.storage).DeepSproutAccount.load();
  current.setDemoClock(scheduled.date+'T12:00:00+03:00');
  assert.equal(current.schedule().find(day=>day.isToday).action.activityType,'visual-observation');
  assert.throws(()=>current.submitPractice('retired-draft'),/retired/);
  current.progressPractice('retired-draft','interrupt');
  assert.equal(current.practiceHistory().find(run=>run.id==='retired-draft').responses.artifact,'Original draft');
  const d=content(current,'visual-observation'),r=current.beginPractice(d.id);
  assert.equal(r.scheduledActionId,scheduled.id);
  current.progressPractice(r.id,'observe');
  assert.throws(()=>current.submitPractice(r.id),/requires a signed-in Individual account/);
  assert.equal(current.schedule().find(day=>day.isToday).attempt,null);
  const sources=current.practiceGarden().types.find(t=>t.id==='practical').sources;
  assert.deepEqual(Array.from(sources,s=>s.activityType),['practical']);
  assert.equal(sources.find(s=>s.key==='attempt:old-practice').title,'Practical Micro-Challenge');
});
