import {VERSION, POLICY, APP_ORIGIN, appURL, isPerson, envelope,siteOf} from './policy.js';
import {protectionInput,rulesFor,expiryReason} from './protection.js';
import {reminderInput,localPeriod,newPeriod,eligibleSeconds,contextEligible,addSeconds,recordConfiguration,reminderEligibility} from './observation.js';
import {recordVerification,nextVerificationBatch} from './verification.js';
let expiryTimer=null,mono=null;
let lastSample=null;
const random = () => [...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('');
let queue = Promise.resolve();
const serial = fn => { const next = queue.then(fn); queue = next.catch(()=>{}); return next; };
async function read() {
  const {shield} = await chrome.storage.local.get('shield');
  return shield || {version:1,installationId:random(),sequence:0,owners:{},binding:null,pairing:null,error:null};
}
const save = s => chrome.storage.local.set({shield:s});
const publicInfo = () => ({version:VERSION,policy:POLICY,capabilities:['manual-domain-protection','shared-active-site-reminder'],browser:'Chrome MV3',scope:'Whole selected domains in this browser profile only'});
function history(s,personId,type,detail) {
  const owner=s.owners[personId];if(!owner)return;
  owner.history.push({id:random(),personId,type,detail,at:Date.now()});owner.history=owner.history.slice(-120);s.sequence++;
}
async function installRules(session) {
  if(session?.status==='Active'&&!await chrome.permissions.contains({origins:session.domains.map(d=>`*://*.${d}/*`)}))throw new Error('Selected-site access was denied. Restore extension site access in Chrome.');
  const desired=rulesFor(session),actual=await chrome.declarativeNetRequest.getDynamicRules();
  if(JSON.stringify(actual.slice().sort((a,b)=>a.id-b.id))!==JSON.stringify(desired))await chrome.declarativeNetRequest.updateDynamicRules({removeRuleIds:actual.map(r=>r.id),addRules:desired});
  const confirmed=await chrome.declarativeNetRequest.getDynamicRules();
  if(confirmed.length!==desired.length||desired.some(r=>!confirmed.some(c=>c.id===r.id&&c.action.type==='block'&&c.condition.requestDomains?.[0]===r.condition.requestDomains[0])))throw new Error('Chrome did not confirm the expected protection rules.');
}
async function release(s,reason,status='Expired') {
  await installRules(null);
  if(s.protection?.status==='Active'){s.protection.status=status;s.protection.endedAt=Date.now();history(s,s.protection.personId,status,reason);}
  mono=null;clearTimeout(expiryTimer);await chrome.alarms.clear('shield-expiry');
}
async function reconcile(s) {
  const p=s.protection,now=Date.now();
  try {
    const expired=expiryReason(p,now,!!(mono&&mono.id===p?.id&&performance.now()>=mono.end));
    if(expired)await release(s,expired);
    else {
      await installRules(p);
      if(p?.status==='Active'){
        p.lastWall=now;
        if(!mono||mono.id!==p.id)mono={id:p.id,end:performance.now()+Math.max(0,p.expiresAt-now)};
        await chrome.alarms.create('shield-expiry',{when:p.expiresAt});
        clearTimeout(expiryTimer);expiryTimer=setTimeout(()=>serial(async()=>{const next=await read();await reconcile(next);await save(next);}),Math.max(1,Math.min(p.expiresAt-now,mono.end-performance.now())));
      }
    }
    // A failed session stays recorded as Failed; its warning clears once Chrome grants the site access again.
    if(p?.status!=='Failed'||await chrome.permissions.contains({origins:p.domains.map(d=>`*://*.${d}/*`)}))s.error=null;
  }catch(e){s.error='Rule or Permission Failure: '+e.message;if(p?.status==='Active'){p.status='Failed';history(s,p.personId,'Failed',s.error);}try{await installRules(null);}catch{} }
}
function authenticate(s,m,sender) {
  const b=s.binding;
  if (!b || !isPerson(m.personId) || m.personId!==b.personId || typeof m.token!=='string' || m.token!==b.token || new URL(sender.url).origin!==b.origin) throw new Error('Not connected to this Person. Pair from the extension popup.');
  return s.owners[b.personId];
}
function periodFor(owner, at) {
  const key=localPeriod(at).key;
  let p=owner.periods.find(p=>p.key===key);
  if(!p){p=newPeriod(at);owner.periods.push(p);owner.periods=owner.periods.slice(-62);}
  return p;
}
function gap(s,reason) {
  if(!lastSample)return;
  const owner=s.owners[lastSample.personId],p=owner?.periods.find(p=>p.key===lastSample.periodKey);
  if(p){p.gaps++;p.gapReasons[reason]=(p.gapReasons[reason]||0)+1;s.sequence++;}
  lastSample=null;
}
async function observe(s,sender) {
  if(!s.binding||!sender.tab||sender.frameId!==0)return {observed:false};
  const owner=s.owners[s.binding.personId],config=owner.reminder;
  if(!config?.enabled)return {observed:false};
  const tab=await chrome.tabs.get(sender.tab.id),domain=siteOf(tab.url),window=await chrome.windows.get(tab.windowId),idle=await chrome.idle.queryState(15);
  const selected=config.domains.includes(domain);
  const valid=contextEligible({active:tab.active,focused:window.focused,minimized:window.state==='minimized',idle,
    audible:tab.audible===true&&!tab.mutedInfo?.muted,domain,selected:[domain]});
  // Coverage is scoped to the group, so a denied selected host makes the interval unknown.
  const covered=valid&&siteOf(sender.url)===domain&&!tab.discarded&&!tab.pendingUrl&&
    (!sender.documentLifecycle||sender.documentLifecycle==='active')&&
    await chrome.permissions.contains({origins:config.domains.map(d=>`*://*.${d}/*`)});
  if(!covered){if(lastSample?.tabId===tab.id){gap(s,idle!=='active'?'Idle / locked':'Inactive / unsupported context');await save(s);}return {observed:false};}
  const at=Date.now(),p=periodFor(owner,at),current={personId:owner.personId,tabId:tab.id,windowId:tab.windowId,
    documentId:sender.documentId,domain,periodKey:p.key,revision:config.revision,idle,at,mono:performance.now()};
  const recordedThrough=Math.max(0,...owner.periods.map(period=>period.lastObservation||0));
  const delta=eligibleSeconds(lastSample,current,recordedThrough);
  if(delta.reason){p.gaps++;p.gapReasons[delta.reason]=(p.gapReasons[delta.reason]||0)+1;}
  else {
    p.coverageSeconds=addSeconds(p.coverageSeconds??p.observedSeconds,delta.seconds);
    const version=recordConfiguration(p,{...config,timezone:config.timezone??p.timezone});
    version.coverageSeconds=addSeconds(version.coverageSeconds,delta.seconds);
    p.samples++;p.firstObservation ||= current.at-delta.seconds*1000;p.lastObservation=current.at;
    if(selected){
      p.seconds[domain]=addSeconds(p.seconds[domain]||0,delta.seconds);
      p.observedSeconds=addSeconds(p.observedSeconds,delta.seconds);
      if(s.binding.verification&&owner.verification?.origin===s.binding.origin)recordVerification(owner.verification,p,config,domain,delta.seconds);
    }
    if(!p.configVersions.includes(config.revision))p.configVersions.push(config.revision);
  }
  s.sequence++;await save(s);
  lastSample=current;
  const protectedSite=s.protection?.status==='Active'&&s.protection.expiresAt>Date.now()&&s.protection.domains.includes(domain);
  const reminder=reminderEligibility(owner.periods,p.day,config);
  if(selected&&delta.seconds>0&&reminder.eligible&&!protectedSite){
    // Persist before opening, so a worker retry cannot repeatedly interrupt.
    p.reminderState='Shown';p.triggeredAt=Date.now();p.triggerSeconds=reminder.seconds;p.triggerConfig={...config};history(s,owner.personId,'Reminder shown',`${p.day}: ${reminder.seconds} eligible seconds`);await save(s);
    try{const tab=await chrome.tabs.create({url:chrome.runtime.getURL('reminder.html'),active:true});s.notice={personId:owner.personId,periodKey:p.key,tabId:tab.id};await save(s);}catch(e){p.reminderState='DisplayFailed';history(s,owner.personId,'Reminder display failed',e.message);await save(s);}
  }
  return {observed:delta.seconds>0};
}
function notice(s,sender) {
  const n=s.notice;
  if(!n||n.personId!==s.binding?.personId||sender.tab?.id!==n.tabId||!sender.url?.startsWith(chrome.runtime.getURL('reminder.html')))throw new Error('No current reminder belongs to this tab/account.');
  const owner=s.owners[n.personId],p=owner.periods.find(p=>p.key===n.periodKey);
  if(!p||p.day!==localPeriod().day||p.reminderState!=='Shown')throw new Error('This reminder period ended or was already acknowledged.');
  return {owner,p};
}
async function handle(m,sender) {
  if (!envelope(m) || sender.id!==chrome.runtime.id || sender.tab?.incognito || sender.frameId && sender.frameId!==0) throw new Error('Malformed or unsupported message.');
  const internal=sender.url?.startsWith(chrome.runtime.getURL('')) && !sender.tab?.incognito;
  if(m.command==='observe'){
    if(!sender.tab||!siteOf(sender.url)||sender.frameId!==0)throw new Error('Observation context denied.');
    return observe(await read(),sender);
  }
  if (!internal && !appURL(sender.url)) throw new Error('Origin denied. Open Digital Shield at '+APP_ORIGIN+'.');
  const s=await read();
  await reconcile(s);await save(s);
  const currentOwner=s.binding&&s.owners[s.binding.personId];
  if(currentOwner){
    const config=currentOwner.reminder,observationError=config?.enabled&&!await chrome.permissions.contains({origins:config.domains.map(d=>`*://*.${d}/*`)})?'Observation permission denied; restore selected-site access in Chrome.':null;
    if((currentOwner.observationError||null)!==observationError){currentOwner.observationError=observationError;s.sequence++;await save(s);}
  }
  if (m.command==='hello') return {info:publicInfo()};
  if (internal && m.command==='popup') {
    const reminder=currentOwner?.reminder;
    const todaySeconds=reminder?reminderEligibility(currentOwner.periods,localPeriod().day,reminder).seconds:0;
    return {info:publicInfo(),personId:s.binding?.personId||null,appOrigin:s.binding?.origin||APP_ORIGIN,error:s.error||currentOwner?.observationError,
      protection:s.protection||null,reminder:reminder||null,todaySeconds,syncPending:!!currentOwner&&currentOwner.acknowledged<s.sequence};
  }
  if (internal && m.command==='code') {s.pairing={code:random(),expiresAt:Date.now()+300000};await save(s);return {code:s.pairing.code,expiresAt:s.pairing.expiresAt};}
  if(internal&&['notice','continue','return'].includes(m.command)){
    const {owner,p}=notice(s,sender);
    if(m.command==='notice')return {seconds:p.triggerSeconds??reminderEligibility(owner.periods,p.day,p.triggerConfig).seconds,domains:p.triggerConfig.domains,day:p.day,timezone:p.timezone,coverage:p.coverage};
    p.reminderState=m.command==='continue'?'Acknowledged':'Returned';p.acknowledgedAt=Date.now();history(s,owner.personId,m.command==='continue'?'Continue Anyway':'Back to DeepSprout',p.key);await save(s);
    // This branch never changes protection rules or rewards.
    if(m.command==='return')await chrome.tabs.create({url:owner.origin+'/src/pages/member/recovery-plan/recovery-plan.html',active:true});
    return {acknowledged:true};
  }
  if (m.command==='pair' && !internal) {
    if(!isPerson(m.personId)||typeof m.code!=='string'||!s.pairing||m.code!==s.pairing.code||Date.now()>s.pairing.expiresAt)throw new Error('Pairing code is invalid or expired. Create a new code in the extension popup.');
    if(!s.owners[m.personId]&&Object.keys(s.owners).length>=20)throw new Error('This demonstration profile already has 20 owners. Use a separate profile rather than deleting another Person’s data.');
    gap(s,'Explicit account pairing');
    if(s.protection?.status==='Active'&&s.protection.personId!==m.personId)await release(s,'Explicit pairing switched the active Person','Stopped');
    if(s.protection&&s.protection.personId!==m.personId){s.protection=null;s.error=null;}
    s.binding={personId:m.personId,token:random(),origin:new URL(sender.url).origin,connectedAt:Date.now()};s.pairing=null;
    s.owners[m.personId] ||= {personId:m.personId,periods:[],history:[],acknowledged:0};
    s.owners[m.personId].origin=s.binding.origin;
    history(s,m.personId,'Account paired','Explicit popup code; observation belongs only to this active Person/origin.');
    s.sequence++;await save(s);return {token:s.binding.token,info:publicInfo(),snapshot:snapshot(s)};
  }
  if(internal)throw new Error('Unsupported popup command.');
  const owner=authenticate(s,m,sender);
  if(m.command==='prepareVerification'){
    const prior=owner.verification;
    if(!prior||prior.confirmed||prior.origin!==s.binding.origin){
      if(prior?.confirmed){
        if(prior.origin===s.binding.origin&&m.activeInstallations?.includes(prior.installationId))
          return {installationId:prior.installationId,alreadyPaired:true};
        delete prior.credential;
        (owner.previousVerification ||= []).push(prior);
      }
      owner.verification={installationId:crypto.randomUUID(),credential:random()+random(),origin:s.binding.origin,
        confirmed:false,sequence:0,drafts:{}};
      await save(s);
    }
    return {installationId:owner.verification.installationId,credential:owner.verification.credential,version:VERSION};
  }
  if(['confirmVerification','pendingVerification','ackVerification','pauseVerification'].includes(m.command)){
    const server=owner.verification;
    if(!server||server.origin!==s.binding.origin)throw new Error('Pair the current installation for verification.');
    if(m.command==='confirmVerification'){
      if(server.installationId!==m.installationId)throw new Error('Verification installation does not match.');
      server.confirmed=true;server.suspended=false;s.binding.verification=true;gap(s,'Server verification paired');await save(s);
      return {confirmed:true};
    }
    if(!server.confirmed||!s.binding.verification)throw new Error('Verification pairing is incomplete.');
    if(m.command==='pauseVerification'){server.suspended=true;await save(s);return {paused:true};}
    if(m.command==='ackVerification'){
      if(m.sequence!==undefined&&m.sequence!==server.sequence){
        if(server.pending?.sequence!==m.sequence)throw new Error('Invalid server acknowledgement.');
        server.sequence=m.sequence;server.pending=null;
      }
      if(typeof m.settingsRevision==='string')server.settingsRevision=m.settingsRevision;
      await save(s);return {acknowledged:true};
    }
    if(server.suspended)return {suspended:true};
    server.localDate=localPeriod().day;
    const batch=nextVerificationBatch(server),reminder=owner.reminder;
    await save(s);
    return {installationId:server.installationId,credential:server.credential,batch,capacityReached:server.capacityReached,
      settings:reminder&&reminder.revision!==server.settingsRevision?{
        sites:reminder.domains,thresholdSeconds:reminder.thresholdSeconds,enabled:reminder.enabled,revision:reminder.revision
      }:null};
  }
  if(m.command==='reminder'){
    const config=reminderInput(m);
    if(config.enabled&&!await chrome.permissions.contains({origins:config.domains.map(d=>`*://*.${d}/*`)}))throw new Error('Selected-site observation permission denied. Restore site access in Chrome.');
    gap(s,'Reminder configuration changed');
    const at=Date.now(),period=periodFor(owner,at);
    if(period.configVersions.includes(owner.reminder?.revision)&&!period.configurations?.some(item=>item.revision===owner.reminder.revision))
      recordConfiguration(period,{...owner.reminder,timezone:owner.reminder.timezone??period.timezone});
    owner.reminder={...config,revision:random(),at,timezone:period.timezone,personId:owner.personId};
    recordConfiguration(period,owner.reminder);
    history(s,owner.personId,'Reminder configured',`${config.domains.join(', ')}; ${config.thresholdSeconds}s shared; ${config.enabled?'enabled':'disabled'}`);await save(s);return {info:publicInfo(),snapshot:snapshot(s)};
  }
  if(m.command==='protect'){
    const config=protectionInput(m);
    if(s.protection?.status==='Active')throw new Error('Explicitly stop the active protection session before replacing it.');
    const now=Date.now();s.protection={...config,id:random(),personId:owner.personId,startedAt:now,expiresAt:now+config.durationSeconds*1000,lastWall:now,status:'Active'};
    // Persist intent before native installation. Status is only returned after native confirmation.
    history(s,owner.personId,'Protection requested',`${config.domains.join(', ')}; ${config.durationSeconds}s; expires ${new Date(s.protection.expiresAt).toISOString()}`);await save(s);await reconcile(s);
    if(!s.error)history(s,owner.personId,'Protection Active',config.domains.join(', '));
    try{await save(s);}catch(e){await installRules(null);throw e;}
    return {info:publicInfo(),snapshot:snapshot(s)};
  }
  if(m.command==='stop'){
    if(!s.protection||s.protection.personId!==owner.personId||s.protection.status!=='Active')throw new Error('No active protection session owned by this Person.');
    if(typeof m.reason!=='string'||m.reason.length<5||m.reason.length>200)throw new Error('An explicit early-stop reason is required.');
    await release(s,m.reason,'Stopped');await save(s);return {info:publicInfo(),snapshot:snapshot(s)};
  }
  if(m.command==='status')return {info:publicInfo(),snapshot:snapshot(s)};
  if(m.command==='ack'){if(!Number.isSafeInteger(m.sequence)||m.sequence<0||m.sequence>s.sequence)throw new Error('Invalid acknowledgement.');owner.acknowledged=Math.max(owner.acknowledged,m.sequence);await save(s);return {acknowledged:owner.acknowledged};}
  if(m.command==='disconnect'){gap(s,'Account disconnected');history(s,owner.personId,'Account disconnected','Observation paused. Any active manual protection retains its disclosed expiry.');s.binding=null;await save(s);return {disconnected:true};}
  throw new Error('Unsupported command.');
}
function snapshot(s) { const o=s.owners[s.binding.personId];return {installationId:s.installationId,sequence:s.sequence,personId:o.personId,version:VERSION,policy:POLICY,connectedAt:s.binding.connectedAt,observedAt:Date.now(),currentPeriodKey:localPeriod().key,periods:o.periods,history:o.history,protection:s.protection?.personId===o.personId?s.protection:null,reminder:o.reminder||null,acknowledged:o.acknowledged,error:s.error||o.observationError||null,
  verification:!!s.binding.verification&&!!o.verification?.confirmed&&o.verification.origin===s.binding.origin}; }
chrome.runtime.onMessage.addListener((m,sender,reply)=>{serial(()=>handle(m,sender)).then(value=>reply({ok:true,...value}),e=>reply({ok:false,error:e.message}));return true;});
const wake=()=>serial(async()=>{const s=await read();await reconcile(s);await save(s);});
const interrupt=(reason,matches=()=>true)=>serial(async()=>{const s=await read();if(lastSample&&matches(lastSample))gap(s,reason);await reconcile(s);await save(s);});
chrome.runtime.onInstalled.addListener(wake);
chrome.runtime.onStartup.addListener(wake);
chrome.alarms.onAlarm.addListener(wake);
chrome.tabs.onUpdated.addListener((id,change)=>{
  if(change.url||change.status==='loading'||change.discarded)interrupt('Tab navigation',sample=>sample.tabId===id);
  else if(change.audible===false||change.mutedInfo?.muted)interrupt('Idle media stopped',sample=>sample.tabId===id&&sample.idle==='idle');
});
chrome.tabs.onActivated.addListener(({windowId})=>interrupt('Active tab changed',sample=>sample.windowId===windowId));
chrome.tabs.onRemoved.addListener(id=>interrupt('Tab closed',sample=>sample.tabId===id));
chrome.windows.onFocusChanged.addListener(()=>interrupt('Window focus changed'));
chrome.windows.onBoundsChanged.addListener(w=>{if(w.state==='minimized')interrupt('Window minimized',sample=>sample.windowId===w.id);});
chrome.idle.setDetectionInterval(15);
chrome.idle.onStateChanged.addListener(()=>interrupt('Idle state changed'));
chrome.permissions.onRemoved.addListener(()=>interrupt('Permission removed'));
