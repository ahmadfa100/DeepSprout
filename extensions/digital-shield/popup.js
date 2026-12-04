const send=command=>chrome.runtime.sendMessage({protocol:1,id:crypto.randomUUID(),command});
const $=id=>document.getElementById(id);
send('popup').then(r=>{
 if(!r.ok){$('status').textContent=r.error;return;}
 $('status').textContent=`Installed · v${r.info.version} · ${r.personId?'Connected':'Not connected yet'}`;
 $('status').classList.toggle('is-connected',!!r.personId);
 $('open-shield').href=r.appOrigin+'/src/pages/member/shield/shield.html';
 $('capability-status').textContent=r.error||(r.protection?`Protection ${r.protection.status} · ${r.protection.domains.join(', ')} · ends ${new Date(r.protection.expiresAt).toLocaleTimeString()}`:'No active protection session.');
 $('popup-observation').textContent=r.reminder?.enabled?`Shared reminder on · ${r.reminder.thresholdSeconds%60===0?r.reminder.thresholdSeconds/60+' min':r.reminder.thresholdSeconds+' s'} · ${r.todaySeconds>0?`${r.todaySeconds.toLocaleString(undefined,{maximumFractionDigits:3})} recorded seconds today`:'no selected-site time recorded today'}`:'Usage reminder off.';
 $('popup-sync').textContent=r.syncPending?'Waiting for DeepSprout to save the latest records.':'';
}).catch(e=>{$('status').textContent=e.message;});
$('code').onclick=async()=>{
 const r=await send('code');
 $('pairing').value=r.code||'';$('copy').disabled=!r.code;
 $('message').textContent=r.ok?'Code expires in five minutes and can be used once.':r.error;
 if(r.code)$('pairing').select();
};
$('copy').onclick=async()=>{
 const input=$('pairing');
 try{await navigator.clipboard.writeText(input.value);}
 catch{input.select();document.execCommand('copy');}
 $('copy').textContent='Copied';setTimeout(()=>{$('copy').textContent='Copy';},1600);
};
