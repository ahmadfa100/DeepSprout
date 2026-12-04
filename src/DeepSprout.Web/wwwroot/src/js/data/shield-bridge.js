/* Public-page status is always a fresh extension response, never a stored connected boolean. */
(() => {
  if(window.DeepSproutShield)return;
  const access=window.DeepSproutPersonal,Account=window.DeepSproutAccount;
  let personId=null;
  const identityReady=Account.resolveIdentity().then(()=>{
    if(!access.denied())personId=access.subject();
  });
  const pending=new Map();
  let account,info=null,snapshot=null,connected=false,installed=false,busy=false,pendingConnection=null,activeConnection=null,invalidated=false;
  // Each extension copy tags its replies, so two enabled copies answering one hello are noticed.
  let helloId=null,helloBridges=new Set(),duplicate=false;
  const desktopChrome=/Chrome|Chromium|Edg\//.test(navigator.userAgent)&&!/Android|iPhone|iPad|Mobile/.test(navigator.userAgent);
  // 'Checking' until the first reply or timeout: a missing reply is never reported as a definite absence.
  let state=desktopChrome?'Checking':'Unsupported Browser',error='',verificationStatus='';
  const emit=()=>window.dispatchEvent(new CustomEvent('deepsprout:shield',{detail:view()}));
  const view=()=>({state,error,installed,connected,duplicate,info,snapshot:connected?snapshot:null,personId,verificationStatus});
  window.addEventListener('message',e=>{
    if(e.source!==window||e.origin!==location.origin)return;
    if(e.data?.channel==='deepsprout-shield-verification'&&e.data.personId===personId&&access.subject()===personId&&!access.denied()){
      verificationStatus=e.data.status;emit();return;
    }
    if(e.data?.channel!=='deepsprout-shield-response'||e.data.protocol!==1)return;
    if(e.data.id===helloId&&typeof e.data.bridge==='string'){helloBridges.add(e.data.bridge);if(helloBridges.size>1&&!duplicate){duplicate=true;emit();}}
    const item=pending.get(e.data.id);if(!item)return;pending.delete(e.data.id);clearTimeout(item.timer);e.data.ok?item.resolve(e.data):item.reject(new Error(e.data.error||'Invalid extension response.'));
  });
  function request(command,extra={}) {
    access.assert(personId);
    return new Promise((resolve,reject)=>{
      const id=crypto.randomUUID();const timer=setTimeout(()=>{pending.delete(id);reject(Object.assign(new Error('The extension did not respond. Reload it in chrome://extensions, then reload this page.'),{timeout:true}));},2500);
      if(command==='hello'){helloId=id;helloBridges=new Set();}
      pending.set(id,{resolve,reject,timer});
      window.postMessage({channel:'deepsprout-shield-request',protocol:1,id,command,personId,...extra},location.origin);
    });
  }
  async function accept(r,connection) {
    access.assert(personId);
    const token=connection?.token||account.shield().connection?.token;
    activeConnection=connection||account.shield().connection;
    // Durable journal first; acknowledgement only after the write succeeds.
    try {account.syncShield(r.snapshot,connection);}
    catch(e){state='Sync Pending';connected=true;snapshot=r.snapshot;error=e.message;emit();throw e;}
    try{await request('ack',{token,sequence:r.snapshot.sequence});}
    catch(e){state='Sync Pending';connected=true;snapshot=r.snapshot;error='Journal saved; extension acknowledgement pending. '+e.message;emit();throw e;}
    pendingConnection=null;snapshot=r.snapshot;connected=true;installed=true;info=r.info;error='';
    state=snapshot.error?'Rule or Permission Failure':snapshot.protection?.status==='Active'?'Protection Active':snapshot.reminder?.enabled?'Reminder Active':snapshot.protection?.status==='Expired'?'Protection Expired':'Connected';
    emit();return view();
  }
  async function refresh() {
    if(busy)return view();busy=true;
    try {
      await identityReady;
      if(!personId)return view();
      if(access.subject()!==personId||access.denied()){invalidate();return view();}
      account ||= await Account.load();access.assert(personId);
      let r;
      try{r=await request('hello');}
      catch(e){
        // No reply on a fresh page means not detected; a refusal, or a lost reply after one worked, is an interruption.
        connected=false;snapshot=null;
        if(state!=='Unsupported Browser')state=installed||!e.timeout?'Disconnected':'Not Detected';
        error=state==='Not Detected'?'':e.message;emit();return view();
      }
      installed=true;info=r.info;
      setTimeout(()=>{const copies=helloBridges.size>1;if(copies!==duplicate){duplicate=copies;emit();}},400);
      const connection=pendingConnection||account.shield().connection;
      if(!connection){connected=false;snapshot=null;state='Installed but Not Connected';error='';emit();return view();}
      return await accept(await request('status',{token:connection.token}),pendingConnection);
    }catch(e){if(state!=='Sync Pending'){connected=false;snapshot=null;state=/Not connected/i.test(e.message)?'Pairing Needed':'Disconnected';error=e.message;emit();}return view();}
    finally{busy=false;}
  }
  async function pair(code,verificationConsent=false) {
    await identityReady;
    account ||= await Account.load();
    if(personId==='preview'||!access.person()?.individual)throw new Error('Sign in to an active Individual account before pairing.');
    const r=await request('pair',{code:code.trim(),verificationConsent});
    pendingConnection={token:r.token,installationId:r.snapshot.installationId};
    return accept(r,pendingConnection);
  }
  async function command(command,payload={}) {
    await identityReady;
    account ||= await Account.load();
    const connection=account.shield().connection;if(!connection)throw new Error('Connect the extension first.');
    let r;
    try{r=await request(command,{...payload,token:connection.token});}
    catch(e){
      if(/did not respond|disconnected/i.test(e.message)){connected=false;snapshot=null;state='Disconnected';error=e.message;emit();}
      else if(/Not connected/i.test(e.message)){connected=false;snapshot=null;state='Pairing Needed';error=e.message;emit();}
      else await refresh();
      throw e;
    }
    if(command==='disconnect'){
      connected=false;snapshot=null;state='Installed but Not Connected';error='';
      try{account.disconnectShield();}catch(e){state='Sync Pending';error='Extension disconnected; local journal update pending. '+e.message;emit();throw e;}
      emit();return view();
    }
    return accept(r);
  }
  window.DeepSproutShield={refresh,pair,command,view};
  function invalidate(){
    if(!personId||invalidated)return;
    if(access.subject()===personId&&!access.denied())return;
    invalidated=true;
    const connection=pendingConnection||activeConnection;
    if(connection)window.postMessage({channel:'deepsprout-shield-request',protocol:1,id:crypto.randomUUID(),command:'disconnect',personId,token:connection.token},location.origin);
    connected=false;snapshot=null;state='Account Changed';error='Identity changed. Reload and pair explicitly with the current Individual.';emit();
  }
  window.addEventListener('deepsprout:repo',invalidate);
  window.addEventListener('storage',e=>{if(e.key==='deepsprout-ecosystem-demo-v1')invalidate();});
  setInterval(invalidate,1000);
  refresh();
  setInterval(()=>{if(!document.hidden)refresh();},10000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
})();
