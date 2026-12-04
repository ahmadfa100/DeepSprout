/* Isolated-world relay. No privileged external runtime listener or guessed extension ID. */
(() => {
  // Same exact origins as ORIGINS in policy.js. Manifest match patterns cannot restrict ports.
  if (window.top !== window || !['https://localhost:7443', 'http://127.0.0.1:8897', 'http://localhost:8897'].includes(location.origin)) return;
  // Lets the page notice two enabled copies of the extension answering the same request.
  const instance = crypto.randomUUID();
  const commands = new Set(['hello', 'pair', 'status', 'ack', 'disconnect', 'protect', 'stop', 'reminder']);
  let active = 0;
  let verification = Promise.resolve();
  // Only this isolated script sees the reusable credential. The page receives status and local evidence.
  const worker = async (message, command, data) => {
    const response = await chrome.runtime.sendMessage({protocol:1,id:message.id,personId:message.personId,token:message.token,...data,command});
    if (!response.ok) throw new Error(response.error);
    return response;
  };
  async function server(path, options = {}) {
    const response = await fetch('/api/shield' + path, {cache:'no-store',credentials:'same-origin',
      redirect:'error',signal:AbortSignal.timeout(5000),...options});
    if (!response.ok) throw Object.assign(new Error('Shield verification request failed.'),{status:response.status});
    return response.headers.get('content-type')?.includes('application/json') ? response.json() : null;
  }
  const write = (path, method, requestToken, data) => server(path,{method,
    headers:{RequestVerificationToken:requestToken,'Content-Type':'application/json'},
    ...(data && {body:JSON.stringify(data)})});
  async function verify(message, response) {
    const pairing = message.command === 'pair' && message.verificationConsent === true;
    if (!pairing && !response.snapshot?.verification) return;
    const local = {...message,token:response.token || message.token};
    try {
      const state = await server('');
      if (!state?.verificationEnabled || state.subject !== message.personId) {
        if(!pairing)await worker(local,'pauseVerification');
        return 'Verification unavailable for this account.';
      }
      const token = state.requestToken;
      if (pairing) {
        const activeInstallations = state.installations.map(item => item.installationId);
        const {installationId,credential,version,alreadyPaired} = await worker(local,'prepareVerification',{activeInstallations});
        if (!alreadyPaired && !activeInstallations.includes(installationId)) {
          const {challenge} = await write('/challenge','POST',token,{installationId,verificationConsent:true});
          await write('/pair','POST',token,{installationId,challenge,credential,extensionVersion:version});
        }
        await worker(local,'confirmVerification',{installationId});
        return 'Verification installation paired.';
      }
      const {installationId,credential,batch,settings,suspended,capacityReached} = await worker(local,'pendingVerification');
      if (suspended) return 'Verification paused. Revoke and re-pair the installation.';
      if (!state.installations.some(item => item.installationId === installationId)) {
        await worker(local,'pauseVerification');
        return 'Verification installation revoked. New observations will stay local.';
      }
      if (settings) {
        const {revision,...choice} = settings;
        await write('/settings','PUT',token,choice);
        await worker(local,'ackVerification',{settingsRevision:revision});
      }
      if (batch) {
        const reply = await write('/sync','POST',token,{installationId,credential,...batch});
        if (reply?.acknowledged !== batch.sequence) throw new Error('No committed acknowledgement.');
        await worker(local,'ackVerification',{sequence:reply.acknowledged});
      }
      if (capacityReached) return 'Partial coverage · some observation scopes were skipped when the verification queue was full.';
      return settings ? 'Verification connected. Reminder settings saved.' : 'Verification connected.';
    } catch(e) {
      if(e.status === 401 && !pairing){
        await worker(local,'pauseVerification').catch(()=>{});
        return 'Verification paused. Sign in and pair again.';
      }
      return e.status === 400 || e.status === 403 || e.status === 409
        ? 'Sync Failed · verification data was declined. Pending observations are kept.'
        : 'Sync Pending · verification data has not been acknowledged.';
    }
  }
  window.addEventListener('message', async e => {
    const m = e.data;
    if (e.source !== window || e.origin !== location.origin || m?.channel !== 'deepsprout-shield-request' || !commands.has(m.command) || m.protocol !== 1 || typeof m.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(m.id) || JSON.stringify(m).length > 12000 || active >= 4) return;
    active++;
    let response;
    try { response = await chrome.runtime.sendMessage(m); }
    catch { response = {ok:false,error:'Extension disconnected. Reload the extension, then reload this page.'}; }
    finally { active--; }
    window.postMessage({channel:'deepsprout-shield-response', protocol:1, id:m.id, ...response, bridge:instance}, location.origin);
    if (response.ok && (m.verificationConsent === true && m.command === 'pair' || response.snapshot?.verification)) {
      verification = verification.then(async () => {
        const status = await verify(m,response);
        window.postMessage({channel:'deepsprout-shield-verification',personId:m.personId,status}, location.origin);
      });
    }
  });
})();
