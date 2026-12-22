(async () => {
 const access=window.DeepSproutPersonal;
 await window.DeepSproutAccount.resolveIdentity();
 if(access.denied()){try{access.requireAccess();}catch{}return;}
 const personId=access.subject(),bridge=window.DeepSproutShield,$=id=>document.getElementById(id);
 const still=matchMedia('(prefers-reduced-motion: reduce)');
 // Must match SITES in extensions/digital-shield/policy.js.
 const SITE={'instagram.com':'Instagram','youtube.com':'YouTube','tiktok.com':'TikTok','facebook.com':'Facebook','x.com':'X','reddit.com':'Reddit','snapchat.com':'Snapchat','netflix.com':'Netflix','twitch.tv':'Twitch','pinterest.com':'Pinterest'};
 const sites=Object.keys(SITE),DEFAULT=['instagram.com','youtube.com'];
 const iconOf=site=>`../../../../assets/shield/apps/${site.split('.')[0]}.svg`;
 const GROUPS={protection:{max:120,input:'protection-duration',unit:'minutes'},reminder:{max:240,input:'reminder-threshold',unit:'min a day'}};
 const inputs=group=>[...document.querySelectorAll(`input[name=${group}-site]`)];
 const selected=group=>inputs(group).filter(i=>i.checked).map(i=>i.value);
 const icon=(site,cls='')=>{const img=document.createElement('img');img.src=iconOf(site);img.alt='';img.draggable=false;if(cls)img.className=cls;return img;};

 /* ── App picker ───────────────────────────────────────────── */
 for(const group of Object.keys(GROUPS))for(const site of sites){
  const label=document.createElement('label'),input=document.createElement('input'),mark=document.createElement('span'),name=document.createElement('span'),check=document.createElement('span');
  label.className='sh-site';label.dataset.site=site;
  input.type='checkbox';input.name=group+'-site';input.value=site;input.checked=DEFAULT.includes(site);input.setAttribute('aria-label',SITE[site]);
  mark.className='sh-site-mark';mark.setAttribute('aria-hidden','true');mark.append(icon(site));
  name.className='sh-site-name';name.setAttribute('aria-hidden','true');name.textContent=SITE[site];
  check.className='sh-site-check';check.setAttribute('aria-hidden','true');check.innerHTML='<svg viewBox="0 0 24 24"><use href="#sh-check"/></svg>';
  label.append(input,mark,name,check);$(group+'-picker').append(label);
 }
 const setSite=(group,site,on)=>{const input=inputs(group).find(i=>i.value===site);if(input&&input.checked!==on){input.checked=on;input.dispatchEvent(new Event('change',{bubbles:true}));}};

 // A small copy of the icon flies into the basket so the link between the two is obvious.
 function fly(fromEl,group){
  if(still.matches)return;
  const tray=$(group+'-tray'),from=fromEl.getBoundingClientRect(),to=tray.querySelector('.sh-tray-items').getBoundingClientRect();
  const ghost=icon(fromEl.closest('[data-site]').dataset.site,'sh-fly');document.body.append(ghost);
  Object.assign(ghost.style,{left:from.left+'px',top:from.top+'px',width:from.width+'px',height:from.height+'px'});
  const dx=to.left+Math.min(to.width-40,selected(group).length*52)-from.left,dy=to.top+to.height/2-from.top-from.height/2;
  ghost.animate([{transform:'translate(0,0) scale(1)',opacity:1},{transform:`translate(${dx*.55}px,${dy*.55-40}px) scale(.9)`,opacity:1,offset:.55},{transform:`translate(${dx}px,${dy}px) scale(.7)`,opacity:.2}],{duration:520,easing:'cubic-bezier(.3,.7,.3,1)'}).finished.then(()=>ghost.remove(),()=>ghost.remove());
 }
 document.addEventListener('change',e=>{const input=e.target;if(!input.matches?.('.sh-site input')||!input.checked||input.dataset.quiet)return;fly(input.parentElement.querySelector('.sh-site-mark'),input.name.replace('-site',''));});

 /* ── Drag into the basket (mouse, pen and touch) ──────────── */
 let drag=null;
 const overTray=(group,x,y)=>{const r=$(group+'-tray').getBoundingClientRect();return x>=r.left-12&&x<=r.right+12&&y>=r.top-12&&y<=r.bottom+12;};
 function beginDrag(state,e){
  state.active=true;const mark=state.label.querySelector('.sh-site-mark'),r=mark.getBoundingClientRect();
  state.dx=e.clientX-r.left;state.dy=e.clientY-r.top;
  state.ghost=icon(state.site,'sh-drag-ghost');state.ghost.style.width=state.ghost.style.height=r.width+'px';document.body.append(state.ghost);
  state.label.classList.add('is-lifted');document.body.classList.add('sh-dragging');$(state.group+'-tray').classList.add('is-ready');
  try{state.label.setPointerCapture(e.pointerId);}catch{}
  moveDrag(e);
 }
 function moveDrag(e){
  const d=drag;if(!d?.active)return;
  d.ghost.style.transform=`translate(${e.clientX-d.dx}px,${e.clientY-d.dy}px) rotate(-4deg) scale(1.08)`;
  $(d.group+'-tray').classList.toggle('is-over',overTray(d.group,e.clientX,e.clientY));
 }
 function endDrag(e,cancelled){
  const d=drag;drag=null;if(!d)return;clearTimeout(d.hold);
  if(!d.active)return;
  const tray=$(d.group+'-tray'),hit=!cancelled&&overTray(d.group,e.clientX,e.clientY);
  tray.classList.remove('is-over','is-ready');d.label.classList.remove('is-lifted');document.body.classList.remove('sh-dragging');
  const ghost=d.ghost,home=d.label.querySelector('.sh-site-mark').getBoundingClientRect();
  if(hit){
   const input=inputs(d.group).find(i=>i.value===d.site);
   if(input&&!input.checked){input.dataset.quiet='1';setSite(d.group,d.site,true);delete input.dataset.quiet;}
   tray.classList.remove('is-caught');void tray.offsetWidth;tray.classList.add('is-caught');ghost.remove();
  }else if(still.matches)ghost.remove();
  else ghost.animate([{transform:ghost.style.transform},{transform:`translate(${home.left}px,${home.top}px) scale(1)`}],{duration:260,easing:'ease-out'}).finished.then(()=>ghost.remove(),()=>ghost.remove());
  // The click that follows a real drag must not toggle the checkbox.
  const swallow=ev=>{ev.preventDefault();ev.stopPropagation();};
  d.label.addEventListener('click',swallow,{capture:true,once:true});
  setTimeout(()=>d.label.removeEventListener('click',swallow,{capture:true}),350);
 }
 document.addEventListener('pointerdown',e=>{
  const label=e.target.closest?.('.sh-site');if(!label||e.button>0||drag)return;
  const group=label.querySelector('input').name.replace('-site','');
  drag={label,group,site:label.dataset.site,x:e.clientX,y:e.clientY,active:false,touch:e.pointerType==='touch',armed:e.pointerType!=='touch'};
  // Touch: a short press lifts the icon, so a normal swipe still scrolls the page.
  if(drag.touch){const d=drag;d.hold=setTimeout(()=>{if(drag===d){d.armed=true;beginDrag(d,e);navigator.vibrate?.(8);}},230);}
 });
 document.addEventListener('pointermove',e=>{
  const d=drag;if(!d)return;
  if(!d.active){const moved=Math.hypot(e.clientX-d.x,e.clientY-d.y);if(d.touch&&!d.armed&&moved>8){clearTimeout(d.hold);drag=null;return;}if(d.armed&&moved>6)beginDrag(d,e);return;}
  moveDrag(e);
 });
 document.addEventListener('pointerup',e=>endDrag(e,false));
 document.addEventListener('pointercancel',e=>endDrag(e,true));
 document.addEventListener('touchmove',e=>{if(drag?.active)e.preventDefault();},{passive:false});
 document.addEventListener('dragstart',e=>{if(e.target.closest?.('.sh-site'))e.preventDefault();});

 /* ── Basket contents ──────────────────────────────────────── */
 const trayState={};
 function renderTray(group){
  const chosen=selected(group),key=chosen.join('|');if(trayState[group]===key)return;
  const before=trayState[group]?.split('|')||[];trayState[group]=key;
  $(group+'-count').textContent=chosen.length?`${chosen.length} ${chosen.length===1?'app':'apps'}`:'';
  $(group+'-tray').classList.toggle('is-empty',!chosen.length);
  const items=$(group+'-tray-items');items.replaceChildren();
  if(!chosen.length){const empty=document.createElement('span');empty.className='sh-tray-empty';empty.textContent='Drag apps here, or tap them above';items.append(empty);return;}
  for(const site of chosen){
   const button=document.createElement('button');button.type='button';button.className='sh-tray-site';if(trayState[group]&&before.length&&!before.includes(site))button.classList.add('is-new');
   button.setAttribute('aria-label',`Remove ${SITE[site]} from the ${group==='protection'?'focus':'reminder'} basket`);button.title=`Remove ${SITE[site]}`;
   button.append(icon(site));button.addEventListener('click',()=>setSite(group,site,false));items.append(button);
  }
 }

 /* ── Time dials ───────────────────────────────────────────── */
 const shown={};
 const endsAt=minutes=>new Date(Date.now()+minutes*60000).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
 function dial(group){
  const g=GROUPS[group],raw=Number($(g.input).value),value=Number.isFinite(raw)?Math.min(g.max,Math.max(0,raw)):0,share=value/g.max;
  $(group+'-dial-fill').style.strokeDashoffset=String(100-share*100);
  $(group+'-dial-knob').style.transform=`rotate(${share*360}deg)`;
  $(group+'-dial-note').textContent=group==='protection'?(value?`Ends at ${endsAt(value)}`:'Choose a length'):(value>=60?`${Math.floor(value/60)} h ${value%60?value%60+' min':''}`.trim():'Shared across the basket');
  // The number counts to its new value instead of jumping.
  const out=$(group+'-dial-value'),from=shown[group]??value;shown[group]=value;
  if(still.matches||from===value){out.textContent=String(value);return;}
  const start=performance.now(),tick=now=>{const t=Math.min(1,(now-start)/380),e=1-(1-t)**3;out.textContent=String(Math.round(from+(value-from)*e));if(t<1&&shown[group]===value)requestAnimationFrame(tick);};
  requestAnimationFrame(tick);
 }
 function presets(){for(const [attr,id] of [['duration','protection-duration'],['threshold','reminder-threshold']])document.querySelectorAll(`[data-${attr}]`).forEach(b=>b.setAttribute('aria-pressed',String(b.dataset[attr]===String($(id).value))));}
 function summary(){
  const count=selected('protection').length,m=Number($('protection-duration').value);
  $('protection-summary').textContent=count?`${count} ${count===1?'app':'apps'} blocked for ${m||'—'} ${m===1?'minute':'minutes'}`:'Add at least one app to the basket.';
  renderTray('protection');renderTray('reminder');presets();dial('protection');dial('reminder');
 }
 document.querySelectorAll('[data-duration]').forEach(b=>b.addEventListener('click',()=>{$('protection-duration').value=b.dataset.duration;summary();}));
 document.querySelectorAll('[data-threshold]').forEach(b=>b.addEventListener('click',()=>{$('reminder-threshold').value=b.dataset.threshold;summary();}));
 document.querySelectorAll('[data-nudge]').forEach(b=>b.addEventListener('click',()=>{const input=$(b.dataset.for),step=Number(b.dataset.nudge),now=Number(input.value)||0;const next=step>0?Math.floor(now/5)*5+5:Math.ceil(now/5)*5-5;input.value=String(Math.min(Number(input.max),Math.max(Number(input.min),next)));summary();}));

 // Quick presets only fill the number field; nothing is applied until the person submits.
 const syncButtons=()=>{const v=bridge.view();$('start-protection').disabled=!v.connected||v.state==='Sync Pending'||!selected('protection').length;$('save-reminder').disabled=!v.connected||v.state==='Sync Pending'||!selected('reminder').length;};
 document.addEventListener('change',e=>{if(e.target.closest('#protection-form')||e.target.closest('#reminder-form')){summary();syncButtons();}});
 document.addEventListener('input',e=>{if(e.target.id==='protection-duration'||e.target.id==='reminder-threshold')summary();});

 /* ── Earlier preference (saved only) ──────────────────────── */
 const savedTime=access.preference('deepsprout-shield-time',null,personId);if(savedTime)$('shield-time').value=savedTime;
 $('shield-reminder').checked=!!access.preference('deepsprout-shield-reminder',false,personId);
 $('shield-form').onsubmit=async e=>{e.preventDefault();try{const a=await window.DeepSproutAccount.load();a.mutate({type:'preferences.save',preferences:{'deepsprout-shield-time':$('shield-time').value,'deepsprout-shield-reminder':$('shield-reminder').checked}});$('save-message').textContent='Preferences saved in this browser.';}catch{$('save-message').textContent='This browser could not save your preferences.';}};

 /* ── Extension commands ───────────────────────────────────── */
 async function run(id,fn){$(id).textContent='Checking extension…';try{await fn();$(id).textContent='';}catch(e){$(id).textContent=e.message;}render();}
 const policyMessage='Server sync is pending privacy approval. Extension protection and observations stay in this browser.';
 let verification=null,lastVerificationStatus='',verificationActionError='';
 async function loadVerification(){
  try{
   const response=await fetch('/api/shield',{cache:'no-store'});
   if(!response.ok)return;
   const state=await response.json();
   if(!state.verificationEnabled||state.subject!==personId)return;
   verification=state;
   const settings=$('server-shield-settings');
   settings.hidden=!state.settings;
   if(state.settings){
    settings.textContent=`Saved verification reminder · ${thresholdLabel(state.settings.thresholdSeconds)} across ${names(state.settings.sites)} · ${state.settings.enabled?'on':'off'}`;
   }
   const list=$('shield-verification-installations');
   list.replaceChildren(...state.installations.map(item=>{
    const button=document.createElement('button');
    button.type='button';button.className='sh-quiet';
    button.textContent='Revoke verification installation · '+new Date(item.pairedAtUtc).toLocaleString();
    button.onclick=async()=>{
     button.disabled=true;
     try{
      const result=await fetch('/api/shield/installations/'+item.installationId,{method:'DELETE',headers:{RequestVerificationToken:state.requestToken}});
      if(!result.ok)throw new Error();
      verificationActionError='';
      await loadVerification();await bridge.refresh();
     }catch{verificationActionError='Could not revoke the installation. Retry.';button.disabled=false;render();}
    };
    return button;
   }));
   render();
  }catch{}
 }
 // Codes are pasted from the popup; drop stray spaces and capitals before the pattern check.
 $('pairing-code').addEventListener('input',e=>{const clean=e.target.value.replace(/\s+/g,'').toLowerCase();if(clean!==e.target.value)e.target.value=clean;});
 let pairing=false;
 $('connect-form').onsubmit=async e=>{
  e.preventDefault();
  const button=$('connect-button');if(button.disabled)return;
  button.disabled=true;button.textContent='Connecting…';pairing=true;$('pair-message').textContent='';
  try{await bridge.pair($('pairing-code').value,!!verification&&$('shield-verification-consent').checked);$('pairing-code').value='';}
  catch(error){$('pair-message').textContent=error.message;}
  finally{pairing=false;button.disabled=false;button.textContent='Connect';render();}
 };
 $('refresh-status').onclick=()=>bridge.refresh();
 $('disconnect-extension').onclick=()=>run('bridge-message',()=>bridge.command('disconnect'));
 // Plan limit on protected sites: read once; the server stays the authority (only enforced when switched on).
 let shieldLimit=null;fetch('/api/entitlements',{credentials:'same-origin'}).then(r=>r.ok?r.json():null).then(e=>{if(e?.enforcementEnabled)shieldLimit=e.personal?.shieldSites??null;}).catch(()=>{});
 const overLimit=(group,target)=>{if(shieldLimit===null||selected(group).length<=shieldLimit)return false;$(target).textContent=`Your plan protects up to ${shieldLimit} sites at a time. Choose fewer sites, or see DeepSprout Plus on the Pricing page.`;return true;};
 $('protection-form').onsubmit=e=>{e.preventDefault();if(overLimit('protection','protection-message'))return;run('protection-message',()=>bridge.command('protect',{domains:selected('protection'),durationSeconds:Number($('protection-duration').value)*60}));};
 $('stop-protection').onclick=()=>{if(confirm('Stop this browser protection session early? This explicitly removes its blocking rules.'))run('protection-message',()=>bridge.command('stop',{reason:'User explicitly stopped protection early'}));};
 $('reminder-form').onsubmit=e=>{e.preventDefault();if(overLimit('reminder','reminder-message'))return;run('reminder-message',()=>bridge.command('reminder',{domains:selected('reminder'),thresholdSeconds:Number($('reminder-threshold').value)*60,enabled:$('reminder-enabled').checked}));};

 /* ── Render from the extension's verified state ───────────── */
 let populated=null,protectionPopulated=null,lastLiveDomains='',lastState='';
 const thresholdLabel=seconds=>seconds<60?`${seconds} sec (short demo interval)`:`${seconds/60} min`;
 const names=domains=>domains.map(d=>SITE[d]||d).join(', ');
 // Every label comes from a fresh extension reply (or its absence); nothing here is read from a saved flag.
 const LABEL={'Checking':'Checking for DeepSprout Shield…','Not Detected':'Extension not detected','Unsupported Browser':'Use Chrome on a computer','Installed but Not Connected':'Extension detected','Pairing Needed':'Extension detected · not connected','Disconnected':'Connection interrupted','Account Changed':'Account changed','Sync Pending':'Connected · saving','Connected':'Connected','Protection Expired':'Connected','Reminder Active':'Reminder active','Protection Active':'Protection active','Rule or Permission Failure':'Site access needed'};
 const TONE={'Checking':'idle','Not Detected':'idle','Unsupported Browser':'error','Installed but Not Connected':'pending','Pairing Needed':'pending','Disconnected':'error','Account Changed':'pending','Sync Pending':'pending','Connected':'ok','Reminder Active':'ok','Protection Expired':'ok','Protection Active':'live','Rule or Permission Failure':'error'};
 const DETAIL={'Checking':'Looking for the extension in this browser.','Not Detected':'Make sure DeepSprout Shield is enabled in Chrome, then reload the extension and this page.','Unsupported Browser':'DeepSprout Shield runs in Chrome 120 or newer on a computer. Phones and other browsers can’t use it.','Installed but Not Connected':'DeepSprout Shield answered from this browser. Connect it to your account to start.','Pairing Needed':'The extension answered, but it is no longer connected to this account. Create a new code to reconnect.','Disconnected':'The extension stopped answering this page.','Account Changed':'A different account is signed in now. Reload this page, then connect again.','Sync Pending':'The extension replied, but this browser has not saved it yet. Refresh to retry.','Rule or Permission Failure':'Chrome refused the site access the extension needs. Check its Site access setting, then refresh.'};
 const MODE={'Checking':'checking','Not Detected':'missing','Unsupported Browser':'unsupported','Installed but Not Connected':'detected','Pairing Needed':'detected','Disconnected':'interrupted','Account Changed':'interrupted'};
 const DUPLICATE='Two copies of DeepSprout Shield are switched on in Chrome. Remove the older copy in chrome://extensions so only one answers.';

 /* ── Installation wizard ──────────────────────────────────── */
 const wizard=$('shield-wizard'),shell=$('shield-wizard-shell'),install=$('shield-install');
 const panels=[...wizard.querySelectorAll('[data-panel]')],jumps=[...wizard.querySelectorAll('[data-goto]')];
 let step=1,mode=null,justPaired=false;
 function showStep(next,focus){
  const v=bridge.view();
  // Step 6 is the confirmed result, so it opens only after the extension confirms pairing.
  step=Math.max(1,Math.min(v.connected?6:5,next));
  wizard.dataset.step=String(step);
  panels.forEach(panel=>{panel.hidden=Number(panel.dataset.panel)!==step;});
  const done=v.connected?5:v.installed&&mode==='detected'?4:0;
  jumps.forEach(button=>{
   const n=Number(button.dataset.goto);
   button.closest('li').className=n===step?'is-current':n<=done?'is-done':'';
   if(n===step)button.setAttribute('aria-current','step');else button.removeAttribute('aria-current');
   button.disabled=n===6&&!v.connected;
  });
  $('wizard-back').disabled=step===1;
  $('wizard-next').hidden=step===6;
  $('wizard-next').disabled=step===5&&!v.connected;
  const hint=$('wizard-hint');hint.replaceChildren();
  if(step===5&&!v.connected){
   if(mode==='missing'){const reload=document.createElement('button');reload.type='button';reload.className='sh-link';reload.dataset.reloadPage='';reload.textContent='Reload this page';hint.append('Just loaded the extension? ',reload,' so Chrome can connect it.');}
   else hint.textContent='Connect your account to finish.';
  }
  $('wizard-announce').textContent=`Step ${step} of 6`;
  if(focus)panels[step-1].querySelector('h3').focus();
 }
 jumps.forEach(button=>button.addEventListener('click',()=>showStep(Number(button.dataset.goto),true)));
 $('wizard-back').onclick=()=>showStep(step-1,true);
 $('wizard-next').onclick=()=>showStep(step+1,true);
 function finishWizard(){if(!justPaired)return;justPaired=false;shell.dataset.guided='false';shell.open=false;$('shield-connected').hidden=mode!=='connected';showStep(1,false);}
 document.addEventListener('click',async e=>{
  const jump=e.target.closest('[data-jump]');
  if(jump){e.preventDefault();finishWizard();const card=$(jump.dataset.jump);card.scrollIntoView({behavior:still.matches?'auto':'smooth',block:'start'});card.querySelector('h2').setAttribute('tabindex','-1');card.querySelector('h2').focus({preventScroll:true});return;}
  if(e.target.closest('[data-reload-page]')){location.reload();return;}
  if(e.target.closest('[data-refresh]')){bridge.refresh();return;}
  const copy=e.target.closest('[data-copy]');if(!copy)return;
  const text=[...copy.childNodes].find(node=>node.nodeType===3&&node.nodeValue.trim());
  try{await navigator.clipboard.writeText(copy.dataset.copy);text.nodeValue='Copied';}
  catch{const range=document.createRange();range.selectNodeContents(copy.previousElementSibling||copy);getSelection().removeAllRanges();getSelection().addRange(range);text.nodeValue='Press Ctrl+C to copy';}
  clearTimeout(copy.reset);copy.reset=setTimeout(()=>{text.nodeValue='Copy address';},1800);
 });
 function applyMode(v){
  const next=v.connected?'connected':MODE[v.state]||'missing';
  if(next===mode)return;
  const previous=mode;mode=next;install.dataset.mode=mode;
  if(mode!=='connected')justPaired=false;
  if(mode==='connected'&&(pairing||previous==='detected'))justPaired=true;
  $('shield-connected').hidden=mode!=='connected'||justPaired;
  $('shield-get').hidden=mode!=='missing'&&mode!=='unsupported';
  $('shield-detected').hidden=mode!=='detected';
  $('shield-interrupted').hidden=mode!=='interrupted';
  shell.hidden=mode==='checking';$('shield-troubleshooting').hidden=mode==='checking';
  // Guided modes keep the steps open; afterwards they fold into "Need help reinstalling?".
  const guided=mode==='missing'||mode==='detected'||justPaired;
  shell.dataset.guided=String(guided);shell.open=guided;
  showStep(mode==='connected'?justPaired?6:1:mode==='detected'?5:mode==='missing'&&previous!=='checking'?step:1,justPaired);
 }
 shell.addEventListener('toggle',()=>{if(shell.dataset.guided==='true'&&!shell.open)shell.open=true;});
 function renderConnection(v,s){
  applyMode(v);
  const interrupted=$('shield-interrupted');
  interrupted.querySelector('h2').textContent=v.state==='Account Changed'?'Your account changed':'The extension stopped answering';
  interrupted.querySelector('.sh-mini-steps').hidden=v.state==='Account Changed';
  interrupted.querySelector('.sh-fine').textContent=v.state==='Account Changed'?'Reload this page to continue with the account that is signed in now, then connect DeepSprout Shield again.':'This usually happens after DeepSprout Shield is reloaded, turned off or removed while this page is open. Nothing on this page has been changed.';
  $('detected-detail').textContent=v.state==='Pairing Needed'?'The extension is installed, but it is no longer connected to this account. Create a new pairing code to reconnect.':`DeepSprout Shield ${v.info?.version||''} is installed in this browser. Connect it to your account to start using it.`.replace('  ',' ');
  if(v.connected){
   $('connected-detail').textContent=`Extension ${v.info?.version||''} · ${v.info?.scope||''}${s?.connectedAt?' · connected '+new Date(s.connectedAt).toLocaleDateString():''}`;
   const active=s?.protection?.status==='Active',r=s?.reminder;
   $('chip-protection').dataset.on=String(active);
   $('chip-protection').textContent=s?.error?'Site access needed':active?`Focus session on · until ${new Date(s.protection.expiresAt).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}`:'Focus session off';
   $('chip-reminder').dataset.on=String(!!r?.enabled);
   $('chip-reminder').textContent=r?.enabled?`Reminder on · ${thresholdLabel(r.thresholdSeconds)} across ${names(r.domains)}`:'Reminder off';
   $('wizard-done-detail').textContent=`DeepSprout Shield ${v.info?.version||''} confirmed the connection to your account. Choose what to do first.`;
  }
 }
 function render(){const v=bridge.view(),s=v.snapshot;
  renderConnection(v,s);
  $('shield-verification-choice').hidden=!verification||v.connected;
  if(verification){
   $('server-shield-status').textContent=verificationActionError||v.verificationStatus||'Disposable server verification is available. An explicit choice is required to send new observations.';
   if(v.verificationStatus!==lastVerificationStatus){
    lastVerificationStatus=v.verificationStatus;
    if(/paired|revoked|connected/i.test(lastVerificationStatus||''))loadVerification();
   }
  }else $('server-shield-status').textContent=policyMessage;
  $('connection-state').textContent=LABEL[v.state]||v.state;
  const box=$('shield-status');box.dataset.state=TONE[v.state]||'idle';
  if(lastState!==v.state){lastState=v.state;box.classList.remove('is-changed');void box.offsetWidth;box.classList.add('is-changed');}
  $('connection-detail').textContent=v.connected&&v.state!=='Rule or Permission Failure'&&v.state!=='Sync Pending'?`Extension ${v.info.version} · ${v.info.scope}`:DETAIL[v.state]||'';
  $('disconnect-extension').hidden=!v.connected;
  // Raw extension errors appear only where they explain an interruption; detection states use the plain wording above.
  $('bridge-message').textContent=v.duplicate?DUPLICATE:['Disconnected','Sync Pending','Rule or Permission Failure'].includes(v.state)?v.error||'':'';
  $('disconnect-extension').disabled=!v.connected;
  syncButtons();
  $('stop-protection').disabled=!v.connected||s?.protection?.status!=='Active';$('stop-protection').hidden=$('stop-protection').disabled;
  $('protection-state').textContent=s?.protection?`${s.protection.status} · ${names(s.protection.domains||[])} · ${s.error||(s.protection.status==='Active'?'Whole-domain navigation rules verified by the extension.':'No active session.')}`:v.connected?'No active session. Nothing is blocked until you start.':'Connect the extension to start a session.';
  if(s?.protection&&protectionPopulated!==s.protection.id){protectionPopulated=s.protection.id;inputs('protection').forEach(i=>{i.checked=s.protection.domains.includes(i.value);});if(s.protection.durationSeconds>=60)$('protection-duration').value=s.protection.durationSeconds/60;}
  const seconds=s?.protection?.status==='Active'?Math.max(0,Math.ceil((s.protection.expiresAt-Date.now())/1000)):null;
  $('protection-countdown').textContent=seconds===null?'':`${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;
  $('protection-live-phase').textContent=seconds?'remaining':'Awaiting extension confirmation';
  // At zero, ask the extension straight away instead of waiting for the next 10-second check.
  if(seconds===0)bridge.refresh();
  // The live panel appears only after the extension itself reports an Active session.
  const active=s?.protection?.status==='Active';$('protection-live').hidden=!active;$('protection-card').classList.toggle('is-live',active);$('protection-form').hidden=active;
  if(active){
   const total=Math.max(1,(s.protection.expiresAt-s.protection.startedAt)/1000),domains=s.protection.domains||[],key=domains.join('|');
   $('protection-ring').style.strokeDashoffset=String(100-Math.min(1,seconds/total)*100);
   if(key!==lastLiveDomains){lastLiveDomains=key;$('protection-live-icons').replaceChildren(...domains.map(domain=>{const img=icon(domain);img.title=SITE[domain]||domain;return img;}));}
   $('protection-live-sites').textContent=`${domains.length} ${domains.length===1?'app':'apps'} blocked until ${new Date(s.protection.expiresAt).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}`;
  }
  const r=s?.reminder,[day,zone]=s?.currentPeriodKey?.split('|')||[];
  const today=s?.periods?.filter(p=>p.day===day)||[];
  $('reminder-state').textContent=r?.enabled?`Reminder Active · ${thresholdLabel(r.thresholdSeconds)} shared across ${names(r.domains)}`:v.connected?r?'Configured · observation disabled.':'Not configured / observation disabled.':'Connect to verify reminder state.';
  const used=r?today.reduce((total,p)=>r.domains.reduce((sum,domain)=>sum+(p.seconds[domain]||0),total),0):0;
  const covered=r?.domains.every(domain=>today.some(p=>p.configurations?.some(config=>config.coverageSeconds>0&&config.domains.includes(domain))));
  const event=today.find(p=>p.triggeredAt);
  const formatSeconds=value=>value.toLocaleString(undefined,{maximumFractionDigits:3})+'s';
  $('reminder-usage').textContent=used>0||covered?`${formatSeconds(used)} recorded · ${day} · ${zone}${event?' · '+event.reminderState:''}`:'No browser usage data available.';
  $('reminder-meter').style.setProperty('--value',String(r?.thresholdSeconds?Math.min(1,used/r.thresholdSeconds):0));$('reminder-card').classList.toggle('has-usage',used>0);
  const coverage=today.reduce((sum,p)=>sum+(p.coverageSeconds??p.observedSeconds),0);
  const last=Math.max(0,...today.map(p=>p.lastObservation||0));
  const gaps=today.reduce((sum,p)=>sum+p.gaps,0);
  $('reminder-coverage').textContent=s?`${coverage?`Partial coverage · ${formatSeconds(coverage)} of eligible monitored browser time.`:'No eligible monitored browser time available.'} ${gaps} excluded or uncertain samples. Last observation ${last?new Date(last).toLocaleString():'unavailable'}. Last verified reply ${new Date(s.observedAt).toLocaleTimeString()}. Missing intervals remain unknown.`:'';
  if(r&&populated!==r.revision){populated=r.revision;if(r.thresholdSeconds>=60)$('reminder-threshold').value=r.thresholdSeconds/60;$('reminder-enabled').checked=r.enabled;inputs('reminder').forEach(i=>{i.checked=r.domains.includes(i.value);});}
  summary();
  $('shield-history').replaceChildren(...(s?.history||[]).slice(-20).reverse().map(h=>{const li=document.createElement('li');li.textContent=`${new Date(h.at).toLocaleString()} · ${h.type} · ${h.personId} · ${h.detail||''}`;return li;}));
 }
 window.addEventListener('deepsprout:shield',render);render();summary();loadVerification();setInterval(render,1000);
})().catch(error=>window.DeepSproutPersonal.failure(error.message));
