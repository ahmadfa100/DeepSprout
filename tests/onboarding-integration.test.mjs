import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { verifyGoogleOAuth } from './google-oauth-verification.mjs';
import { verifyFacebookOAuth } from './facebook-oauth-verification.mjs';
import { attachmentPdf, linkedPdf } from './institution-pdf-fixtures.mjs';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const web = join(root, 'src', 'DeepSprout.Web');
const database = 'DeepSproutOnboardingTest_' + randomUUID().replaceAll('-', '');
const connection = `Server=localhost;Database=${database};Integrated Security=True;Encrypt=True;TrustServerCertificate=True`;
const register = '/register';
const login = '/login';
const onboarding = '/member/onboarding';
const setup = '/api/onboarding';
const recovery = '/api/recovery-plan';
const password = 'Onboarding-test-123!';
const signingKey = randomUUID() + randomUUID();
const answers = {
  change: 'reduce-scrolling', apps: ['instagram', 'youtube'], dailyScroll: '60-120',
  moments: 'before-bed', makeTimeFor: ['walking-sports'], dailyMinutes: '10'
};
let origin, keys, host, hostOutput = '', migrationStarted = false;

async function testOrigin() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const url = `http://127.0.0.1:${listener.address().port}`;
  await new Promise(resolve => listener.close(resolve));
  return url;
}

function startTestHost(url, shieldVerification = false, externalWording = false, extra = {}) {
  return spawn('dotnet', [process.env.DEEPSPROUT_TEST_WEB_DLL || 'bin/Debug/net10.0/DeepSprout.Web.dll', '--urls', url], {
    cwd: web, windowsHide: true, env: {
      ...process.env, ASPNETCORE_ENVIRONMENT: 'Development', DOTNET_ENVIRONMENT: 'Development',
      ConnectionStrings__DeepSprout: connection, DataProtection__KeyDirectory: keys,
      Jwt__Issuer: 'OnboardingIntegration', Jwt__Audience: 'OnboardingIntegration',
      Jwt__SigningKey: signingKey, Shield__DisposableVerification: String(shieldVerification),
      Guidance__ExternalWordingEnabled: String(externalWording),
      Gemini__ApiKey: '', Gemini__DemoSubject: '',
      AssignmentFiles__Directory: keys+'-assignment-files', InstitutionEvidence__Directory: keys+'-institution-evidence', InstitutionEvidence__ClamScanPath: '',
      Smtp__Host: '', WorkflowNotifications__Enabled: 'false', ...extra
    }
  });
}

async function sql(query, catalog = database) {
  const { stdout } = await run('sqlcmd', ['-S', 'localhost', '-E', '-C', '-I', '-d', catalog,
    '-b', '-h', '-1', '-W', '-Q', 'SET NOCOUNT ON; ' + query], { cwd: root });
  return stdout.trim();
}

before(async () => {
  origin = await testOrigin();
  keys = await mkdtemp(join(tmpdir(), 'DeepSproutOnboarding-'));
  migrationStarted = true;
  await run('dotnet', ['ef', 'database', 'update', '--no-build',
    '--context', 'DeepSproutV5DbContext', '--project', 'src/DeepSprout.Infrastructure',
    '--startup-project', 'src/DeepSprout.Infrastructure'], {
    cwd: root, timeout: 120_000, env: { ...process.env, DEEPSPROUT_V5_CONNECTION: connection }
  });
  host = startTestHost(origin,true);
  for (const stream of [host.stdout, host.stderr]) stream.on('data', data => { hostOutput = (hostOutput + data).slice(-4500); });
  for (let i = 0; i < 80; i++) {
    if (host.exitCode !== null) break;
    const response = await fetch(origin + setup).catch(() => null);
    if (response?.status === 401) return;
    await delay(250);
  }
  assert.fail('Test host did not start.\n' + hostOutput);
});

after(async () => {
  try {
    if (host && host.exitCode === null && host.signalCode === null) {
      const exited = once(host, 'exit');
      host.kill();
      await exited;
    }
    if (migrationStarted) {
      await sql(`IF DB_ID(N'${database}') IS NOT NULL BEGIN
        ALTER DATABASE [${database}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
        DROP DATABASE [${database}];
      END;`, 'master');
    }
  } finally {
    if (keys) {
      for (const file of await readdir(keys)) await unlink(join(keys, file));
      await rmdir(keys);
      await rm(keys+'-institution-evidence',{recursive:true,force:true});
      await rm(keys+'-assignment-files',{recursive:true,force:true});
    }
  }
});

function session(base = origin) {
  const cookies = new Map();
  let token;
  async function request(path, options = {}) {
    const response = await fetch(base + path, {
      ...options, redirect: 'manual', headers: {
        Cookie: [...cookies.values()].join('; '), ...options.headers
      }
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0];
      cookies.set(pair.split('=', 1)[0], pair);
    }
    return response;
  }
  return {
    request,
    authCookie: () => cookies.get('DeepSproutAuth'),
    cookieHeader: () => [...cookies.values()].join('; '),
    async signIn(name, create = true, extra = {}) {
      const path = create ? register : login;
      const form = await (await request(path)).text();
      const csrf = form.match(/name="__RequestVerificationToken"[^>]+value="([^"]+)"/)?.[1];
      assert.ok(csrf, 'The real Identity form must issue an antiforgery token');
      const body = new URLSearchParams({
        DisplayName: name, Email: `${name}@example.test`, Password: password,
        ConfirmPassword: password, AcceptTerms: 'true', __RequestVerificationToken: csrf, ...extra
      });
      const response = await request(path, { method: 'POST', body });
      assert.equal(response.status, 302, 'Identity must redirect after authentication');
      return response.headers.get('location');
    },
    async read() {
      const response = await request(setup);
      assert.equal(response.status, 200, await response.clone().text());
      const state = await response.json();
      token = state.requestToken;
      return state;
    },
    write(path, input) {
      return request(setup + '/' + path, {
        method: input ? 'PUT' : 'POST',
        headers: { RequestVerificationToken: token, ...(input && { 'Content-Type': 'application/json' }) },
        body: input ? JSON.stringify(input) : undefined
      });
    },
    save(question, answer, finish = false) {
      return this.write('answers', { question, answer, finish });
    }
  };
}

// Smart-select hides the native <select> behind a labelled trigger button. Choose through the real
// widget (trigger, then listbox option) and confirm the native value the form submits.
async function chooseOption(select, value) {
  const enhanced = await select.evaluate(node => node.classList.contains('ss-native'));
  if (!enhanced) return select.selectOption(value);
  const option = await select.evaluate((node, wanted) => {
    const match = [...node.options].find(item => item.value === wanted || item.textContent.trim() === wanted);
    return match && {value: match.value, label: match.textContent.trim()};
  }, value);
  assert.ok(option, 'The list offers '+value);
  await select.locator('xpath=following-sibling::button[contains(@class,"ss-trigger")]').click();
  await select.page().getByRole('listbox').last().getByText(option.label,{exact:true}).click();
  assert.equal(await select.inputValue(), option.value);
}

async function saved(response) {
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

async function registerBrowser(context, name, email) {
  const registration = await context.request.get(origin + register);
  const csrf = (await registration.text()).match(/name="__RequestVerificationToken"[^>]+value="([^"]+)"/)?.[1];
  assert.ok(csrf);
  const response = await context.request.post(origin + register, { maxRedirects: 0, form: {
    DisplayName: name, Email: email, Password: password, ConfirmPassword: password,
    AcceptTerms: 'true', __RequestVerificationToken: csrf
  } });
  assert.equal(response.status(), 302);
}

async function finishSetup(account, values = answers) {
  await account.read();
  for (const [question, answer] of Object.entries(values))
    await saved(await account.save(question, answer, question === 'dailyMinutes'));
}

function writePlan(account, state, preferences, identity = {}) {
  return account.request(recovery + (preferences ? '/preview' : '/activate'), {
    method: preferences ? 'PUT' : 'POST',
    headers: {'Content-Type':'application/json', RequestVerificationToken:state.requestToken},
    body: JSON.stringify({cycleId:state.cycleId,version:state.plan.version,...(preferences && {preferences}),...identity})
  });
}

async function activateFor(account, activityTypes, practiceDays = [0,2,4]) {
  await finishSetup(account);
  const preview = await saved(await account.request(recovery));
  const edited = await saved(await writePlan(account, preview, {...preview.plan.preferences,
    activityTypes, practiceDays, routine:{title:'Walk outside',minutes:5,days:[0,2]}}));
  return saved(await writePlan(account, {...edited,requestToken:preview.requestToken}));
}

async function activateBrowser(context, family) {
  const setupState = await (await context.request.get(origin+setup)).json();
  for (const [question,answer] of Object.entries(answers)) {
    const response = await context.request.put(origin+setup+'/answers', {
      headers:{RequestVerificationToken:setupState.requestToken},data:{question,answer,finish:question==='dailyMinutes'}
    });
    assert.equal(response.status(),200,await response.text());
  }
  const preview = await (await context.request.get(origin+recovery)).json();
  const headers = {RequestVerificationToken:preview.requestToken};
  const edit = await context.request.put(origin+recovery+'/preview',{headers,data:{
    cycleId:preview.cycleId,version:preview.plan.version,preferences:{...preview.plan.preferences,
      activityTypes:[family],routine:{title:'Walk outside',minutes:5,days:[0,2]}}
  }});
  assert.equal(edit.status(),200,await edit.text());
  const edited = await edit.json();
  const response = await context.request.post(origin+recovery+'/activate',{headers,data:{
    cycleId:edited.cycleId,version:edited.plan.version
  }});
  assert.equal(response.status(),200,await response.text());
  return response.json();
}

function command(account, token, path, input, method = 'POST') {
  return account.request(path,{method,headers:{RequestVerificationToken:token,
    ...(input && {'Content-Type':'application/json'})},body:input && JSON.stringify(input)});
}

const communityApi = '/api/community';
const sqlAdmin = loginName => sql(`UPDATE iam.Person SET PlatformRole='Admin'
  WHERE NormalizedEmail=UPPER('${loginName}@example.test')`);
const communityToken = async account => (await saved(await account.request('/account/session'))).requestToken;
const institutionApi = '/api/institutions';
const institutionClaim = (name, number) => ({
  requestId:randomUUID(), declaration:true,
  fields:{entityName:name,institutionType:'School',sector:'Government / public',registrationNumber:number,
    country:'JO',city:'Amman',officialEmail:'office@example.test',phone:'065501001',
    representative:'Applicant Name',position:'Director'}
});

function samplePdf(openAction = '') {
  const parts = [
    `<< /Type /Catalog /Pages 2 0 R ${openAction} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = parts.map((part,index) => {
    const offset = pdf.length;
    pdf += `${index+1} 0 obj\n${part}\nendobj\n`;
    return offset;
  });
  return Buffer.from(pdf+`xref\n0 4\n0000000000 65535 f \n${offsets.map(offset =>
    String(offset).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

async function sampleWord(macro = false) {
  const {yazl} = createRequire(import.meta.url)('playwright-core/lib/utilsBundle');
  const zip = new yazl.ZipFile();
  const add = (name,xml) => zip.addBuffer(Buffer.from(xml),name);
  add('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/word/document.xml" ContentType="${macro ?
      'application/vnd.ms-word.document.macroEnabled.main+xml' :
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'}"/></Types>`);
  add('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  add('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>');
  zip.end();
  const chunks = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function validateInstitutionDocument(account,csrf,requestId,{id,filename='evidence.pdf',bytes=samplePdf()} = {}) {
  const body = new FormData();
  body.set('requestId',requestId);
  if (id) body.set('applicationId',id);
  if (bytes) body.set('document',new Blob([bytes]),filename);
  return account.request(institutionApi+'/application-document',{
    method:'POST',headers:csrf ? {RequestVerificationToken:csrf} : {},body});
}

function saveInstitution(account,csrf,input,documentToken,id) {
  return command(account,csrf,institutionApi+'/applications'+(id?'/'+id:''),{...input,documentToken},id?'PUT':'POST');
}

async function submitInstitution(account,csrf,input,options = {}) {
  const validation = await validateInstitutionDocument(account,csrf,input.requestId,options);
  if (!validation.ok) return validation;
  const {documentToken} = await validation.json();
  return saveInstitution(account,csrf,input,documentToken,options.id);
}

const confirmInstitutionFixture = email => sql(`UPDATE dbo.AspNetUsers SET EmailConfirmed=1 WHERE NormalizedEmail=UPPER('${email}@example.test')`);

test('Institution applications use private evidence, owner checks and audited Admin decisions', async () => {
  const applicant=session(), other=session(), admin=session(), guest=session();
  await applicant.signIn('institution-applicant');
  await other.signIn('institution-other');
  await admin.signIn('institution-admin');
  await sqlAdmin('institution-admin');
  const [token,otherToken,adminToken] = await Promise.all([applicant,other,admin].map(communityToken));
  const input=institutionClaim('Amman Learning School');
  assert.equal((await guest.request(institutionApi+'/applications')).status,401);
  assert.equal((await submitInstitution(applicant,token,input)).status,409,'Email proof is required');
  await confirmInstitutionFixture('institution-applicant');
  await confirmInstitutionFixture('institution-other');
  assert.equal((await submitInstitution(applicant,token,{...input,declaration:false})).status,400);
  assert.equal((await submitInstitution(applicant,null,input)).status,400);
  assert.equal((await submitInstitution(applicant,token,input,{bytes:null})).status,400);
  assert.equal((await submitInstitution(applicant,token,input,{filename:'evidence.docm'})).status,400);
  assert.equal((await submitInstitution(applicant,token,input,{filename:'evidence.docx',bytes:await sampleWord(true)})).status,400);
  assert.equal((await submitInstitution(applicant,token,input,{filename:'evidence.docx',bytes:Buffer.from('invalid')})).status,400);
  assert.equal((await submitInstitution(applicant,token,input,{bytes:Buffer.from('%PDF-1.4 incomplete')})).status,400);
  const actionPdf = samplePdf('/OpenAction << /S /Named /N /Print >>');
  const unsupported = await submitInstitution(applicant,token,input,{bytes:actionPdf});
  assert.equal(unsupported.status,400);
  assert.match(await unsupported.text(),/unsupported interactive content/i);
  assert.ok([400,413].includes((await submitInstitution(applicant,token,input,{bytes:Buffer.alloc(5242881)})).status));

  const viewingPreference = samplePdf('/OpenAction [3 0 R /XYZ null null 0]');
  const {documentToken} = await saved(await validateInstitutionDocument(applicant,token,input.requestId,{bytes:viewingPreference}));
  const duplicates=await Promise.all([1,2].map(()=>saveInstitution(applicant,token,input,documentToken).then(saved)));
  assert.equal(duplicates[0].id,duplicates[1].id);
  const first=duplicates[0], detail=institutionApi+'/applications/'+first.id;
  assert.equal(first.status,'Submitted');
  assert.equal((await submitInstitution(other,otherToken,{...input,requestId:randomUUID()})).status,409);
  const second=await saved(await submitInstitution(other,otherToken,institutionClaim('Irbid Learning School','S-200'),
    {filename:'evidence.docx',bytes:await sampleWord()}));
  assert.equal((await other.request(detail)).status,404);
  assert.equal((await submitInstitution(other,otherToken,input,{id:first.id})).status,404);
  assert.equal((await applicant.request(institutionApi+'/verification')).status,403);
  assert.deepEqual(await saved(await applicant.request(institutionApi+'/mine')),[]);
  const review = institutionApi+'/verification/'+first.id, download=review+'/evidence';
  const rescan = download+'/rescan';
  const decide=(decision,version,extra={})=>command(admin,adminToken,review,{decision,version,
    reason:'Checked the official source and the director’s authorization.',institutionConfirmed:true,authorityConfirmed:true,...extra});
  assert.equal((await admin.request(download)).status,404,'Quarantine blocks document downloads');
  const pendingDocument = (await saved(await admin.request(review))).application.document;
  assert.equal(pendingDocument.status,'Quarantined');
  assert.ok(pendingDocument.name && pendingDocument.bytes > 0);
  assert.equal(pendingDocument.downloadUrl,null);
  assert.equal((await admin.request(rescan,{method:'POST'})).status,400,'Rescreening requires an antiforgery token');
  assert.equal((await command(applicant,token,rescan,{})).status,403,'Only a Platform Admin can retry screening');
  assert.equal((await command(admin,adminToken,rescan,{})).status,503,'An unavailable scanner cannot clear quarantine');
  assert.equal((await admin.request(download)).status,404);
  assert.equal((await decide('Approved',first.version)).status,409,'Quarantine blocks approval');
  const asked=await saved(await decide('MoreInfo',first.version));
  const fresh=session();
  await fresh.signIn('institution-applicant',false);
  assert.equal((await saved(await fresh.request(detail))).summary.status,'MoreInfo');
  const revised={...input,expectedVersion:asked.version,fields:{...input.fields,response:'Attached updated proof.'}};
  const updated=await saved(await submitInstitution(fresh,await communityToken(fresh),revised,
    {id:first.id,filename:'evidence.docx',bytes:await sampleWord()}));
  assert.equal((await decide('Approved',asked.version)).status,409);
  assert.equal((await decide('Approved',updated.version,{authorityConfirmed:false})).status,400);
  const stored = await sql(`SELECT f.ObjectKey FROM files.SecureFile f JOIN org.VerificationCase v ON v.EvidenceFileId=f.Id
    WHERE v.PublicId='${first.id}'`);
  assert.equal((await readdir(keys+'-institution-evidence')).length,2,'Retries, rejected uploads and replaced files are removed');
  assert.equal((await fresh.request('/'+stored)).status,404);
  // Test fixture only: exercise review after a successful external scan.
  await sql(`UPDATE files.SecureFile SET Status='Available' WHERE ObjectKey='${stored}'`);
  assert.equal((await saved(await command(admin,adminToken,rescan,{}))).status,'Available');
  const doc = await admin.request(download);
  assert.equal(doc.status,200);
  assert.match(doc.headers.get('content-disposition'),/attachment;.*docx/i);
  assert.deepEqual(Buffer.from(await doc.arrayBuffer()).subarray(0,4),Buffer.from([80,75,3,4]));
  assert.equal((await fresh.request(download)).status,403);
  assert.equal((await other.request(download)).status,403);
  await sql("UPDATE dbo.AspNetUsers SET EmailConfirmed=0 WHERE NormalizedEmail='INSTITUTION-APPLICANT@EXAMPLE.TEST'");
  assert.equal((await decide('Approved',updated.version)).status,409);
  await confirmInstitutionFixture('institution-applicant');
  const decisions=await Promise.all([decide('Approved',updated.version),decide('Approved',updated.version)]);
  assert.deepEqual(decisions.map(result=>result.status).sort(),[200,409]);
  const savedReview = await saved(await admin.request(review));
  assert.deepEqual(savedReview.application.history.map(row=>row.afterStatus),['Submitted','MoreInfo','Submitted','Approved']);
  assert.equal(savedReview.application.organizationStatus,'Verified');
  const [institution]=await saved(await fresh.request(institutionApi+'/mine'));
  assert.equal(institution.status,'Verified');
  assert.equal((await other.request(institutionApi+'/mine/'+institution.id)).status,404);
  assert.ok((await saved(await fresh.request('/api/notifications'))).items.some(row=>row.title==='Institution application decision'));
  assert.equal(await sql(`SELECT COUNT(*) FROM org.OrganizationMember WHERE OrganizationId=(SELECT Id FROM org.Organization WHERE PublicId='${institution.id}')`),'1');
  assert.equal(await sql("SELECT COUNT(*) FROM iam.Person WHERE NormalizedEmail='INSTITUTION-APPLICANT@EXAMPLE.TEST'"),'1');
  const rejected=await saved(await command(admin,adminToken,institutionApi+'/verification/'+second.id,
    {decision:'Rejected',version:second.version,reason:'The claimed authority could not be verified.'}));
  assert.equal(rejected.status,'Rejected');
});

test('Institution document validation denies forged, replaced and expired receipts and preserves signed bytes', async () => {
  const applicant=session(), other=session(), admin=session();
  await applicant.signIn('document-proof-applicant');
  await other.signIn('document-proof-other');
  await admin.signIn('document-proof-admin');
  await Promise.all(['document-proof-applicant','document-proof-other'].map(confirmInstitutionFixture));
  await sqlAdmin('document-proof-admin');
  const [token,otherToken] = await Promise.all([applicant,other].map(communityToken));
  const input=institutionClaim('Synthetic Signed School');
  const signed=await readFile(new URL('./fixtures/institution-evidence/signed-certificate.pdf',import.meta.url));
  assert.equal((await saveInstitution(applicant,token,input,randomUUID())).status,422);
  const old=await saved(await validateInstitutionDocument(applicant,token,input.requestId,{bytes:linkedPdf}));
  assert.equal((await saveInstitution(other,otherToken,input,old.documentToken)).status,422);
  assert.equal((await saveInstitution(applicant,token,{...input,requestId:randomUUID()},old.documentToken)).status,422);
  assert.equal((await validateInstitutionDocument(applicant,null,input.requestId,{bytes:signed})).status,400);
  assert.equal((await validateInstitutionDocument(applicant,token,input.requestId,{bytes:attachmentPdf})).status,400);
  assert.equal((await saveInstitution(applicant,token,input,old.documentToken)).status,422);
  const replaced=await saved(await validateInstitutionDocument(applicant,token,input.requestId,{bytes:linkedPdf}));
  const next=await saved(await validateInstitutionDocument(applicant,token,input.requestId,{bytes:signed}));
  assert.equal((await saveInstitution(applicant,token,input,replaced.documentToken)).status,422);
  assert.equal((await saveInstitution(applicant,null,input,next.documentToken)).status,400);
  const tampered = new FormData();
  tampered.set('application',JSON.stringify({...input,documentToken:next.documentToken}));
  tampered.set('document',new Blob([linkedPdf]),'replacement.pdf');
  assert.equal((await applicant.request(institutionApi+'/applications',{
    method:'POST',headers:{RequestVerificationToken:token},body:tampered})).status,415);
  const submitted=await saved(await saveInstitution(applicant,token,input,next.documentToken));
  const download=institutionApi+'/verification/'+submitted.id+'/evidence';
  assert.equal((await admin.request(download)).status,404);
  await sql(`UPDATE files.SecureFile SET Status='Available' WHERE Id=(SELECT EvidenceFileId
    FROM org.VerificationCase WHERE PublicId='${submitted.id}')`);
  assert.equal((await other.request(download)).status,403);
  const response=await admin.request(download);
  assert.equal(response.status,200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),signed);

  const asked=await saved(await command(admin,await communityToken(admin),institutionApi+'/verification/'+submitted.id,
    {decision:'MoreInfo',version:submitted.version,reason:'Confirm representative details.'}));
  const revision={...input,requestId:randomUUID(),expectedVersion:asked.version};
  const keep=await saved(await validateInstitutionDocument(applicant,token,revision.requestId,{id:submitted.id,bytes:null}));
  const objectKey=await sql(`SELECT ObjectKey FROM files.SecureFile WHERE Id=(SELECT EvidenceFileId
    FROM org.VerificationCase WHERE PublicId='${submitted.id}')`);
  assert.match(objectKey,/^[a-f0-9]{32}$/);
  const storedPath=join(keys+'-institution-evidence',objectKey);
  const altered=Buffer.from(signed);
  altered[10] ^= 1;
  await writeFile(storedPath,altered);
  try {
    assert.equal((await saveInstitution(applicant,token,revision,keep.documentToken,submitted.id)).status,422);
  } finally { await writeFile(storedPath,signed); }
  assert.equal((await saved(await saveInstitution(applicant,token,revision,keep.documentToken,submitted.id))).status,'Submitted');

  const base=await testOrigin();
  const expiryHost=startTestHost(base,false,false,{InstitutionEvidence__ValidationLifetimeSeconds:'3'});
  try {
    for (let attempts=0; attempts<80; attempts++) {
      if ((await fetch(base+register).catch(()=>null))?.ok) break;
      await delay(250);
    }
    const expiring=session(base);
    await expiring.signIn('document-proof-applicant',false);
    const csrf=await communityToken(expiring), draft=institutionClaim('Expired Upload School');
    const staged=await saved(await validateInstitutionDocument(expiring,csrf,draft.requestId));
    await delay(Math.max(0,Date.parse(staged.expiresAt)-Date.now())+100);
    assert.equal((await saveInstitution(expiring,csrf,draft,staged.documentToken)).status,422);
  } finally {
    if (expiryHost.exitCode === null && expiryHost.signalCode === null) {
      const exited=once(expiryHost,'exit');
      expiryHost.kill();
      await exited;
    }
  }
});

test('Partner registration verifies one Identity through a real SMTP exchange with a loopback test server', async () => {
  const scannerOutput=await mkdtemp(join(tmpdir(),'DeepSproutEvidenceScanner-'));
  const scanner=join(scannerOutput,'DeepSprout.EvidenceScannerFixture'+(process.platform==='win32'?'.exe':''));
  const messages=[];
  let rejectDelivery=false, smtpHost;
  const sockets=new Set();
  const smtp=createServer(socket=>{
    sockets.add(socket);
    socket.on('close',()=>sockets.delete(socket));
    socket.setEncoding('utf8');
    socket.write('220 localhost test SMTP\r\n');
    let buffer='', data=null, recipient='';
    socket.on('data',chunk=>{
      buffer+=chunk;
      while (buffer.includes('\n')) {
        const split=buffer.indexOf('\n');
        const line=buffer.slice(0,split).replace(/\r$/,'');
        buffer=buffer.slice(split+1);
        if (data && line!=='.') {data.push(line);continue;}
        if (data) {
          messages.push({recipient,body:data.join('\r\n')});
          data=null;
          socket.write('250 queued\r\n');
        } else if (/^EHLO /i.test(line)) socket.write('250-localhost\r\n250 8BITMIME\r\n');
        else if (/^MAIL FROM:/i.test(line)) socket.write('250 sender OK\r\n');
        else if (/^RCPT TO:/i.test(line)) {
          recipient=line;
          socket.write(typeof rejectDelivery === 'string' ? rejectDelivery+'\r\n' :
            rejectDelivery ? '550 delivery unavailable\r\n' : '250 recipient OK\r\n');
        } else if (line==='DATA') {data=[];socket.write('354 end data with a dot\r\n');}
        else if (line==='QUIT') socket.end('221 bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  }).listen(0,'127.0.0.1');
  await once(smtp,'listening');
  const base=await testOrigin();
  let diagnostics='';
  try {
    await run('dotnet',['build','tests/DeepSprout.EvidenceScannerFixture','--output',scannerOutput,'--nologo'],
      {cwd:root,timeout:30_000});
    const smtpSettings={Smtp__Host:'127.0.0.1',Smtp__Port:String(smtp.address().port),
      Smtp__Security:'Loopback',Smtp__SenderEmail:'verification@example.test',Smtp__PublicOrigin:base,
      // Blank any developer SMTP credentials from User Secrets; the loopback sink is unauthenticated.
      Smtp__Username:'',Smtp__Password:'',
      WorkflowNotifications__Enabled:'true',
      EmailVerification__TokenLifetimeSeconds:'8',InstitutionEvidence__ClamScanPath:scanner};
    smtpHost=startTestHost(base,false,false,smtpSettings);
    for (const stream of [smtpHost.stdout,smtpHost.stderr]) stream.on('data',chunk=>{diagnostics+=chunk.toString();});
    for(let attempts=0; attempts<80; attempts++){
      if((await fetch(base+register).catch(()=>null))?.ok) break;
      await delay(250);
    }
    const account=session(base);
    const email='phase8-partner';
    assert.equal(await account.signIn(email,true,{Partner:'true',ReturnUrl:'https://example.test/away'}),'/partner/application');
    assert.equal((await saved(await account.request('/account/session'))).emailConfirmed,false);
    assert.equal((await account.request(setup)).status,403);
    assert.equal(messages.length,1);
    assert.match(messages[0].recipient,/phase8-partner@example\.test/i);
    const mail=messages[0].body.replace(/=\r\n/g,'').replace(/=3D/g,'=');
    const messageLink=mail.match(/https?:\/\/[^\s]+\/account\/confirm-email#[^\s]+/)?.[0];
    assert.ok(messageLink,'SMTP captured the confirmation link');
    const link=new URL(messageLink);
    assert.equal(link.origin,base);
    assert.equal(link.search,'');
    const proof=new URLSearchParams(link.hash.slice(1));
    const postConfirmation=async proof=>{
      const confirmation = await account.request(link.pathname);
      const csrf = (await confirmation.text()).match(/name="__RequestVerificationToken"[^>]+value="([^"]+)"/)?.[1];
      assert.ok(csrf);
      const body=new URLSearchParams({userId:proof.get('user'),token:proof.get('token')});
      body.set('__RequestVerificationToken',csrf);
      return (await account.request(link.pathname,{method:'POST',body})).text();
    };
    const tampered=new URLSearchParams(proof);
    tampered.set('token',proof.get('token').slice(0,-8)+'invalid!');
    assert.match(await postConfirmation(tampered),/Confirmation link unavailable/);
    assert.equal((await saved(await account.request('/account/session'))).emailConfirmed,false);
    const browser=await chromium.launch({headless:true});
    try {
      const confirmation=await browser.newPage({viewport:{width:390,height:844}});
      await confirmation.goto(messageLink);
      assert.equal(new URL(confirmation.url()).hash,'','The confirmation token was removed from the address bar');
      if(process.env.DEEPSPROUT_PHASE8_SCREENSHOTS) await confirmation.screenshot({
        path:join(process.env.DEEPSPROUT_PHASE8_SCREENSHOTS,'email-confirmation-mobile.png')});
      await confirmation.getByRole('button',{name:'Confirm email',exact:true}).click();
      await confirmation.getByRole('heading',{name:'Email confirmed'}).waitFor();
      assert.match(await postConfirmation(proof),/Email confirmed/);

      const application = await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
      await application.context().addCookies([{name:'DeepSproutAuth',value:account.authCookie().slice('DeepSproutAuth='.length),url:base}]);
      await application.goto(base+'/partner/application');
      const institution = application.getByLabel('Official Institution name');
      await institution.fill('Verified Email School');
      assert.equal(await application.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      const governorate = application.getByRole('button',{name:'Governorate',exact:true});
      assert.equal(await governorate.getAttribute('aria-required'),null);
      const dropdownDescription = await governorate.evaluate(button=>button.getAttribute('aria-describedby').split(' ')
        .map(id=>document.getElementById(id)?.textContent).join(' '));
      assert.match(dropdownDescription,/Choose a governorate.*Required/);
      await application.getByRole('button',{name:'Back',exact:true}).click();
      await application.getByText('Email verified',{exact:false}).waitFor();
      assert.equal(await application.getByRole('link',{name:'Back to account'}).getAttribute('href'),'/account/profile');
      await application.getByRole('button',{name:'Continue to Institution details'}).click();
      assert.equal(await institution.inputValue(),'Verified Email School');
      const {fields}=institutionClaim('Verified Email School');
      for (const [name,value] of Object.entries(fields)) {
        const input=application.locator('#partner-form [name='+name+']');
        if (name === 'country') continue; // Jordan-only form: the server assigns JO.
        if (['institutionType','sector','city'].includes(name)) await chooseOption(input, value);
        else await input.fill(value ?? '');
      }
      await application.getByLabel(/Institution description/).fill('A school running study-skills workshops.');
      await application.getByLabel(/Official website/).fill('https://school.example.test');
      await application.getByRole('button',{name:'Continue to verification'}).click();
      const choose=application.getByLabel('Upload institution document');
      const reviewButton=application.getByRole('button',{name:'Review application'});
      const validation=application.locator('#partner-document-status');
      assert.equal(await reviewButton.isDisabled(),true);
      await application.route('**/api/institutions/application-document',async route=>{
        await delay(400);
        await route.continue();
      });
      await choose.setInputFiles({name:'attachment.pdf',mimeType:'application/pdf',buffer:attachmentPdf});
      await validation.getByText('Validating your document…').waitFor();
      assert.equal(await application.locator('[data-step="4"]').getAttribute('aria-current'),'step');
      assert.equal(await reviewButton.isDisabled(),true);
      await validation.getByText(/unsupported embedded attachments/).waitFor();
      assert.equal(await reviewButton.isDisabled(),true);
      await choose.setInputFiles({name:'scanner-rejection.pdf',mimeType:'application/pdf',
        buffer:samplePdf('% Fixture scanner rejection\n')});
      await validation.getByText(/failed security screening/).waitFor();
      assert.equal(await reviewButton.isDisabled(),true);
      await choose.setInputFiles({name:'school.pdf',mimeType:'application/pdf',buffer:linkedPdf});
      await validation.getByText('Document validated.',{exact:true}).waitFor();
      assert.equal(await reviewButton.isEnabled(),true);
      await application.locator('[name=declaration]').check();
      await reviewButton.click();
      assert.match(await application.locator('[data-step="4"]').getAttribute('class'),/is-done/);
      await application.locator('[data-review]').getByText('Verified Email School',{exact:true}).waitFor();
      await application.locator('[data-review]').getByText('A school running study-skills workshops.',{exact:true}).waitFor();
      await application.locator('[data-review]').getByText('school.pdf',{exact:true}).waitFor();
      await application.getByRole('button',{name:'Submit application'}).click();
      await application.getByText('Pending verification',{exact:true}).waitFor();
    } finally {await browser.close();}
    assert.equal((await saved(await account.request('/account/session'))).emailConfirmed,true);
    assert.equal((await account.request('/account/verify-email')).headers.get('location'),'/partner/application');
    const returning=session(base);
    assert.equal(await returning.signIn(email,false,{ReturnUrl:'/account/verify-email'}),'/account/verify-email');
    assert.equal(await sql("SELECT COUNT(*) FROM iam.Person WHERE NormalizedEmail='PHASE8-PARTNER@EXAMPLE.TEST' AND IndividualEnabledAtUtc IS NULL"),'1');
    assert.equal(await sql("SELECT COUNT(*) FROM personal.IndividualProfile WHERE PersonId=(SELECT Id FROM iam.Person WHERE NormalizedEmail='PHASE8-PARTNER@EXAMPLE.TEST')"),'0');

    const [submitted] = await saved(await account.request(institutionApi+'/applications'));
    assert.equal(submitted.status,'Submitted');
    const submittedDetail = await saved(await account.request(institutionApi+'/applications/'+submitted.id));
    assert.equal(submittedDetail.claim.fields.description,'A school running study-skills workshops.');
    assert.equal(submittedDetail.claim.fields.website,'https://school.example.test');
    const reviewer=session(base);
    await reviewer.signIn('phase8-mail-admin');
    await sqlAdmin('phase8-mail-admin');
    const reviewPath=institutionApi+'/verification/'+submitted.id;
    const review=await saved(await reviewer.request(reviewPath));
    assert.equal(review.applicant.verified,true);
    assert.equal(review.application.document.status,'Available');
    assert.ok(!(await readdir(keys+'-institution-evidence')).some(name=>name.startsWith('scan-')));
    const download=await reviewer.request(reviewPath+'/evidence');
    assert.equal(download.status,200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()),linkedPdf);
    assert.equal((await account.request(reviewPath+'/evidence')).status,403);
    await saved(await command(reviewer,await communityToken(reviewer),reviewPath,{
      decision:'Approved',version:submitted.version,institutionConfirmed:true,authorityConfirmed:true,
      reason:'Institution and Representative authority confirmed against official sources.'}));
    const workspace = await saved(await account.request(institutionApi+'/mine'));
    assert.equal(workspace.length,1);
    assert.equal(workspace[0].name,'Verified Email School');
    assert.equal((await account.request('/api/admin/overview')).status,403);
    assert.equal((await saved(await account.request('/api/initiative-staff/mine'))).length,0);

    // Individual registration receives the same email (six-digit code and link) and still continues to onboarding.
    const individual=session(base);
    assert.equal(await individual.signIn('phase8-mail-individual'),onboarding);
    const individualMail=messages.at(-1);
    assert.match(individualMail.recipient,/phase8-mail-individual@example\.test/i);
    const emailCode=individualMail.body.match(/verification code is:\s+(\d{6})/)?.[1];
    assert.ok(emailCode,'The email carries a six-digit code');
    assert.equal((await saved(await individual.request('/account/session'))).emailConfirmed,false);
    const codeToken=await communityToken(individual);
    const postCode=code=>individual.request('/account/verify-email/code',{method:'POST',
      headers:{RequestVerificationToken:codeToken},body:new URLSearchParams({code})});
    const wrongCode=String((Number(emailCode)+1)%1000000).padStart(6,'0');
    assert.match(await (await postCode(wrongCode)).text(),/incorrect or has expired/);
    assert.equal((await saved(await individual.request('/account/session'))).emailConfirmed,false);
    assert.equal((await individual.request('/account/verify-email/code',{method:'POST',
      body:new URLSearchParams({code:emailCode})})).status,400,'Code entry requires antiforgery');
    assert.equal((await postCode(emailCode)).status,302);
    assert.equal((await saved(await individual.request('/account/session'))).emailConfirmed,true);
    assert.match(await (await individual.request('/account/verify-email')).text(),/Email confirmed/);
    for (let i=0;i<2;i++) await postCode('000000');
    assert.equal((await postCode('000000')).status,429,'Six-digit code attempts are rate limited');
    assert.equal((await individual.request(setup)).status,200);

    const expires=session(base);
    assert.equal(await expires.signIn('phase8-mail-expires',true,{Partner:'true'}),'/partner/application');
    const expiredMail=messages.at(-1).body.replace(/=\r\n/g,'').replace(/=3D/g,'=');
    const expiredLink=new URL(expiredMail.match(/https?:\/\/[^\s]+\/account\/confirm-email#[^\s]+/)[0]);
    await delay(8200);
    assert.match(await postConfirmation(new URLSearchParams(expiredLink.hash.slice(1))),/Confirmation link unavailable/);
    assert.equal((await saved(await expires.request('/account/session'))).emailConfirmed,false);

    rejectDelivery=true;
    const failure=session(base);
    assert.equal(await failure.signIn('phase8-mail-failure',true,{Partner:'true'}),'/partner/application');
    assert.match(await (await failure.request('/account/verify-email')).text(),/could not send/);
    assert.equal((await saved(await failure.request('/account/session'))).emailConfirmed,false);
    const token=await communityToken(failure);
    for (let i=0;i<3;i++)
      assert.equal((await failure.request('/account/verify-email',{method:'POST',headers:{RequestVerificationToken:token}})).status,302);
    assert.equal((await failure.request('/account/verify-email',{method:'POST',headers:{RequestVerificationToken:token}})).status,429);
    assert.ok(!diagnostics.includes(proof.get('token')),'Confirmation proof was not logged');

    const unavailable=session();
    assert.equal(await unavailable.signIn('phase8-mail-unconfigured',true,{Partner:'true'}),'/partner/application');
    assert.match(await (await unavailable.request('/account/verify-email')).text(),/delivery is currently unavailable/);

    const f = await workFixture('workflow-smtp');
    await confirmStaffTestEmail([f.names[4]]);
    const id = randomUUID(), organizer = sessionsFor(f.initiative)+'/'+id;
    const planned = await saved(await command(f.rep,f.repToken,organizer,sessionDraft({publish:true}),'PUT'));
    rejectDelivery='451 temporary SMTP failure';
    await saved(await command(f.student,f.studentToken,sessionApi+'/'+id+'/register',
      {mode:'Online',consent:true,requestId:randomUUID(),version:planned.version}));
    const eventFilter = `WHERE EventType='Workflow.SessionConfirmed' AND
      JSON_VALUE(PayloadJson,'$.id')=(SELECT Id FROM session.Session WHERE PublicId='${id}')`;
    const readStatus = () => sql(`SELECT CONCAT(Status,':',Attempts,':',IIF(DeliveredAtUtc IS NULL,0,1))
      FROM ops.OutboxMessage ${eventFilter};`);
    const awaitStatus = async expected => {
      for (let attempt=0; attempt<45; attempt++) {
        if (await readStatus() === expected) return;
        await delay(500);
      }
      assert.equal(await readStatus(),expected);
    };
    await awaitStatus('Pending:1:0');
    assert.equal(messages.filter(mail=>mail.recipient.toLowerCase().includes(f.names[4])).length,0);
    const exited=once(smtpHost,'exit');
    smtpHost.kill();
    await exited;
    await sql(`UPDATE ops.OutboxMessage SET NextAttemptAtUtc=DATEADD(minute,-1,SYSUTCDATETIME()) ${eventFilter};`);
    rejectDelivery=false;
    smtpHost=startTestHost(base,false,false,smtpSettings);
    for (const stream of [smtpHost.stdout,smtpHost.stderr]) stream.on('data',()=>{});
    await awaitStatus('Delivered:2:1');
    const delivered=messages.filter(mail=>mail.recipient.toLowerCase().includes(f.names[4]));
    assert.equal(delivered.length,1);
    assert.match(delivered[0].body,/DeepSprout/);
    assert.doesNotMatch(delivered[0].body,/meet\.google\.com/);
    assert.equal(await sql(`SELECT COUNT(*) FROM ops.Notification n JOIN ops.OutboxMessage o
      ON n.EmailOutboxMessageId=o.Id ${eventFilter.replace('WHERE ','WHERE o.')};`),'1');

    await sql(`UPDATE institution.InitiativeRevision SET StartsAtUtc=DATEADD(day,-1,SYSUTCDATETIME())
      WHERE Id=(SELECT CurrentRevisionId FROM institution.Initiative WHERE PublicId='${f.initiative}');`);
    const scheduled = async (minutes,title) => {
      const sessionId=randomUUID(), starts=Date.now()+minutes*60_000+9000;
      const local = epoch=>new Date(epoch).toISOString().slice(0,-1);
      const path = sessionsFor(f.initiative)+'/'+sessionId;
      const plan = await saved(await command(f.rep,f.repToken,path,sessionDraft({title,timeZoneId:'UTC',
        startsAt:local(starts),endsAt:local(starts+60*60_000),publish:true}),'PUT'));
      await saved(await command(f.student,f.studentToken,sessionApi+'/'+sessionId+'/register',
        {mode:'Online',consent:true,requestId:randomUUID(),version:plan.version}));
      return {sessionId,path,plan};
    };
    const tomorrow = await scheduled(24*60,'Tomorrow meeting');
    const soon = await scheduled(15,'Soon meeting');
    const cancelled = await scheduled(15,'Cancelled reminder');
    await saved(await command(f.rep,f.repToken,cancelled.path+'/cancel',{version:cancelled.plan.version,reason:'Organizer cancelled'}));
    const notices = item => sql(`SELECT CONCAT(EventType,':',Status) FROM ops.OutboxMessage
      WHERE JSON_VALUE(PayloadJson,'$.resource')='session.Session' AND
        JSON_VALUE(PayloadJson,'$.id')=(SELECT Id FROM session.Session WHERE PublicId='${item.sessionId}') ORDER BY Id;`);
    for (let attempt=0; attempt<45; attempt++) {
      if ((await notices(tomorrow)).includes('SessionDayLinkAvailable:Delivered') &&
          (await notices(soon)).includes('SessionSoonReminder:Delivered')) break;
      await delay(500);
    }
    const tomorrowNotices = await notices(tomorrow);
    assert.match(tomorrowNotices,/SessionDayLinkAvailable:Delivered/);
    assert.doesNotMatch(tomorrowNotices,/Workflow\.SessionLinkAvailable:|Workflow\.SessionDayReminder:/);
    assert.match(await notices(soon),/SessionSoonReminder:Delivered/);
    const cancellation = await notices(cancelled);
    assert.match(cancellation,/SessionSoonReminder:DeadLetter/);
    assert.doesNotMatch(cancellation,/SessionSoonReminder:Delivered/);

  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve=>smtp.close(resolve));
    if (smtpHost?.exitCode === null && smtpHost.signalCode === null) {
      const exited=once(smtpHost,'exit');
      smtpHost.kill();
      await exited;
    }
    await rm(scannerOutput,{recursive:true,force:true});
  }
});

test('Staff invitation email activates new Coach and Supervisor accounts in mobile browsers', async () => {
  // The SMTP fixture listens on loopback. Reserved showcase addresses are refused before SMTP.
  const mailDomain = 'deepsprout.internal';
  const f = await workFixture('staff-mail-activation');
  const messages = [];
  const sockets = new Set();
  let failCoach = true;
  const smtp = createServer(socket=>{
    sockets.add(socket);
    socket.on('close',()=>sockets.delete(socket));
    socket.setEncoding('utf8');
    socket.write('220 localhost SMTP fixture\r\n');
    let buffer = '', body = null, recipient = '';
    socket.on('data',chunk=>{
      buffer += chunk;
      while (buffer.includes('\r\n')) {
        const split = buffer.indexOf('\r\n');
        const line = buffer.slice(0,split);
        buffer = buffer.slice(split+2);
        if (body && line !== '.') body.push(line);
        else if (body) {
          messages.push({recipient,body:body.join('\r\n')});
          body = null;
          socket.write('250 accepted\r\n');
        } else if (line.startsWith('RCPT TO:')) {
          recipient = line;
          socket.write(recipient.toLowerCase().includes('mail-refused') ? '550 mailbox unavailable\r\n' :
            failCoach && recipient.toLowerCase().includes('mail-new-coach') ? '451 temporary failure\r\n' : '250 recipient OK\r\n');
        } else if (line === 'DATA') {
          body = [];
          socket.write('354 end with a dot\r\n');
        } else socket.write('250 OK\r\n');
      }
    });
  }).listen(0,'127.0.0.1');
  await once(smtp,'listening');
  const base = await testOrigin();
  const smtpHost = startTestHost(base,false,false,{Smtp__Host:'127.0.0.1',Smtp__Port:String(smtp.address().port),
    Smtp__Security:'Loopback',Smtp__SenderEmail:'verification@example.test',Smtp__PublicOrigin:base,
    Smtp__Username:'',Smtp__Password:'',WorkflowNotifications__Enabled:'true'});
  let diagnostics = '';
  for (const stream of [smtpHost.stdout,smtpHost.stderr]) stream.on('data',chunk=>{diagnostics+=chunk.toString();});
  try {
    const invitedUsers = [['Coach','mail-new-coach'],['Supervisor','mail-new-supervisor']];
    const invitationBrowser = await chromium.launch({headless:true});
    try {
      for (const [role,name] of invitedUsers) {
        const recipient = name+'@'+mailDomain;
        const invite = await saved(await inviteStaff(f.rep,f.repToken,f.initiative,role,recipient));
        assert.equal(invite.emailDelivery,'Queued');
        const mailbox = () => messages.find(mail=>mail.recipient.toLowerCase().includes(recipient));
        if (role === 'Coach') {
          const event = `WHERE EventType='Workflow.StaffInvitation' AND DedupKey=CONCAT('staff-invitation:',
            (SELECT Id FROM org.StaffAppointment WHERE PublicId='${invite.id}'))`;
          const attempts = () => sql('SELECT Attempts FROM ops.OutboxMessage '+event);
          for (let attempt=0; attempt<120 && await attempts() !== '1'; attempt++) await delay(500);
          assert.equal(await attempts(),'1');
          assert.equal(mailbox(),undefined);
          assert.equal((await saved(await f.rep.request(staffOwned(f.initiative,invite.id)))).appointment.delivery.status,'Queued');
          failCoach = false;
          await sql('UPDATE ops.OutboxMessage SET NextAttemptAtUtc=SYSUTCDATETIME() '+event);
        }
        for (let attempt=0; attempt<120 && !mailbox(); attempt++) await delay(500);
        assert.ok(mailbox(),'SMTP accepted the invitation');
        const content = mailbox().body.replace(/=\r\n/g,'').replace(/=3D/g,'=');
        const inviteUrl = content.match(/https?:\/\/[^\s]+\/account\/staff-invitation\/[a-f0-9-]+#token=[A-Za-z0-9_-]{43}/)?.[0];
        assert.ok(inviteUrl,'Invitation link is present in the delivered email');
        assert.match(content,new RegExp(role));
        const state = await saved(await f.rep.request(staffOwned(f.initiative,invite.id)));
        assert.deepEqual([state.appointment.status,state.appointment.delivery.status],['Pending','Sent']);
        const context = await invitationBrowser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
        try {
          const page = await context.newPage();
          await page.goto(inviteUrl);
          const button = page.getByRole('button',{name:'Accept invitation'});
          await button.waitFor();
          assert.equal(await page.getByLabel('Invited email address').isEditable(),false);
          await page.getByRole('button',{name:'Send verification code'}).click();
          await page.getByRole('status').getByText(/check your email/i).waitFor();
          assert.equal((await context.request.get(base+'/account/session')).status(),401);
          assert.equal(await sql(`SELECT COUNT(*) FROM iam.Person WHERE NormalizedEmail=UPPER('${recipient}')`),'0');
          assert.equal((await saved(await f.rep.request(staffOwned(f.initiative,invite.id)))).appointment.status,'Pending');
          const codeMail = () => messages.find(mail=>mail.recipient.toLowerCase().includes(recipient) && /Your verification code is/.test(mail.body));
          for (let attempt=0; attempt<60 && !codeMail(); attempt++) await delay(250);
          const code = codeMail()?.body.match(/verification code is (\d{8})/)?.[1];
          assert.ok(code,'The invitee receives an enrollment verification code');
          const fillPassword = async (verificationCode, confirmedPassword) => {
            await page.getByLabel('Verification code',{exact:true}).fill(verificationCode);
            await page.getByLabel('Full name').fill('Invited '+role);
            await page.getByLabel('Password',{exact:true}).fill(password);
            await page.getByLabel('Confirm password',{exact:true}).fill(confirmedPassword);
            await page.getByRole('checkbox').check();
          };
          const invalidCode = code === '00000000' ? '11111111' : '00000000';
          await fillPassword(invalidCode,password);
          await button.click();
          await page.getByRole('alert').getByText(/current verification code/).waitFor();
          assert.equal(await sql(`SELECT COUNT(*) FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${recipient}')`),'0');
          await fillPassword(code,password+'mismatch');
          await button.click();
          await page.getByRole('alert').getByText(/confirm it with the same value/).waitFor();
          await fillPassword(code,password);
          await button.click();
          await page.waitForURL(new RegExp(role === 'Coach' ? '#/mentor/dashboard' : '#/supervisor/dashboard'));
          const current = await (await context.request.get(base+'/account/session')).json();
          assert.equal(current.email.toLowerCase(),recipient);
          assert.equal(current.emailConfirmed,true);
          const access = await (await context.request.get(base+staffApi+'/mine')).json();
          assert.equal(access.some(row=>row.role === role && row.initiativeId === f.initiative && row.canOpen),true);
          await page.goto(inviteUrl);
          await page.getByRole('heading',{name:'Invitation unavailable'}).waitFor();
        } finally { await context.close(); }
        assert.equal((await saved(await f.rep.request(staffOwned(f.initiative,invite.id)))).appointment.status,'Active');
        assert.ok(!diagnostics.includes(invite.token),'Invitation secret was not logged');
      }
      const legacy = session(base);
      const legacyName = 'mail-legacy-unconfirmed';
      const legacyEmail = legacyName+'@'+mailDomain;
      await legacy.signIn(legacyName, true, { Email: legacyEmail });
      const originalPerson = await sql(`SELECT PersonId FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${legacyEmail}')`);
      await sql(`UPDATE iam.Person SET IndividualEnabledAtUtc=NULL WHERE Id=${originalPerson}`);
      const legacyInvite = await saved(await inviteStaff(f.rep,f.repToken,f.initiative,'Coach',legacyEmail));
      const recovery = session(base);
      const recoveryPath = '/account/recover-email';
      const recoveryForm = await (await recovery.request(recoveryPath)).text();
      await recovery.request(recoveryPath+'/code',{method:'POST',body:new URLSearchParams({Email:legacyEmail,
        __RequestVerificationToken:formToken(recoveryForm)})});
      const received = messages.find(mail=>mail.recipient.toLowerCase().includes(legacyEmail) && /Your verification code is/.test(mail.body));
      const recoveryCode = received?.body.match(/verification code is (\d{8})/)?.[1];
      assert.ok(recoveryCode,'The existing unconfirmed account can be recovered from a separate browser');
      const newPassword = password+'New';
      const recovered = await recovery.request(recoveryPath,{method:'POST',body:new URLSearchParams({Email:legacyEmail,
        Code:recoveryCode,Password:newPassword,ConfirmPassword:newPassword,__RequestVerificationToken:formToken(recoveryForm)})});
      assert.equal(recovered.status,302);
      assert.equal((await legacy.request('/account/session')).status,401,'Recovery revoked the old session');
      const oldLogin = session(base);
      const loginForm = await (await oldLogin.request(login)).text();
      assert.equal((await oldLogin.request(login,{method:'POST',body:new URLSearchParams({Email:legacyEmail,Password:password,
        __RequestVerificationToken:formToken(loginForm)})})).status,200,'The previous password no longer signs in');
      assert.equal(await sql(`SELECT CONCAT(PersonId,':',EmailConfirmed) FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${legacyEmail}')`),originalPerson+':1');
      assert.equal((await saved(await f.rep.request(staffOwned(f.initiative,legacyInvite.id)))).appointment.status,'Pending');
      const legacyToken = (await saved(await recovery.request('/account/session'))).requestToken;
      assert.equal((await saved(await respondToStaff(recovery,legacyToken,f.initiative,legacyInvite))).status,'Active');

      const links = admissionsApi+'/owned/'+f.initiative+'/student-link';
      assert.equal((await command(f.other,f.otherToken,links+'/issue',{})).status,404);
      const oldLink = await saved(await command(f.rep,f.repToken,links+'/issue',{}));
      await saved(await command(f.rep,f.repToken,links+'/revoke',{}));
      const currentLink = await saved(await command(f.rep,f.repToken,links+'/issue',{}));
      const studentContext = await invitationBrowser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
      try {
        const page = await studentContext.newPage();
        await page.goto(base+oldLink.path);
        await page.getByRole('alert').getByText(/expired or is unavailable/).waitFor();
        await page.goto(base+currentLink.path);
        const studentEmail = 'mail-limited-student@'+mailDomain;
        await page.getByLabel('Email for your verification code').fill(studentEmail);
        await page.getByRole('button',{name:'Send verification code'}).click();
        await page.getByRole('status').getByText(/check your email/i).waitFor();
        const studentMail = messages.find(mail=>mail.recipient.toLowerCase().includes(studentEmail) && /Your verification code is/.test(mail.body));
        const code = studentMail?.body.match(/verification code is (\d{8})/)?.[1];
        assert.ok(code);
        assert.equal(await sql(`SELECT COUNT(*) FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${studentEmail}')`),'0');
        await page.getByLabel('Verification code',{exact:true}).fill(code);
        await page.getByLabel('Full name').fill('Student via application link');
        await page.getByLabel('Password',{exact:true}).fill(password);
        await page.getByLabel('Confirm password',{exact:true}).fill(password);
        await page.getByLabel('Age',{exact:true}).fill('16');
        await page.getByLabel('Participation mode').selectOption('Online');
        for (const check of await page.getByRole('checkbox').all()) await check.check();
        await page.getByRole('button',{name:'Submit application'}).click();
        await page.waitForURL(/#\/student\/dashboard/);
        const student = session(base);
        assert.equal(await student.signIn('mail-limited-student',false,{ Email: studentEmail }),'/workspaces?partner=live#/student/dashboard');
        const pending = await saved(await student.request(studentView(f.initiative)));
        assert.equal(pending.selected.status,'Pending');
        assert.equal(pending.individualEnabled,false);
        assert.equal((await student.request('/api/onboarding')).status,403);
        assert.equal((await student.request(initiativeGardenPath(f.initiative,'Student'))).status,404);
        await page.goto(base+currentLink.path);
        await page.getByLabel('Age',{exact:true}).fill('16');
        await page.getByLabel('Participation mode').selectOption('Online');
        for (const check of await page.getByRole('checkbox').all()) await check.check();
        await page.getByRole('button',{name:'Submit application'}).click();
        await page.getByRole('status').getByText(/already have an application/).waitFor();
        assert.equal((await saved(await student.request(admissionsApi+'/mine?initiative='+f.initiative))).length,1);
        const application = admissionPath(f.initiative,pending.selected.applicationId);
        const {version} = (await saved(await f.rep.request(application))).application;
        const supervisorApplications = admissionsApi+'/supervisor/'+f.initiative;
        assert.equal((await f.coach.request(supervisorApplications)).status,404);
        assert.equal((await f.supervisor.request(admissionsApi+'/supervisor/'+f.foreign)).status,404);
        assert.ok((await saved(await f.supervisor.request(supervisorApplications))).some(row=>row.id===pending.selected.applicationId));
        const approve = supervisorApplications+'/'+pending.selected.applicationId+'/approve';
        assert.equal((await saved(await command(f.supervisor,f.superToken,approve,{version}))).status,'Accepted');
        assert.equal((await command(f.supervisor,f.superToken,approve,{version})).status,409);
        await saved(await groupPut(f.rep,f.repToken,groupApi(f.initiative)+'/students/'+pending.selected.applicationId,{groupId:f.groupId,version:null}));
        assert.equal((await saved(await student.request(studentView(f.initiative)))).group.id,f.groupId);
        assert.equal((await student.request(initiativeGardenPath(f.foreign,'Student'))).status,404);
        assert.equal((await student.request(initiativeGardenPath(f.initiative,'Student'))).status,200);
        const studentToken = (await saved(await student.request('/account/session'))).requestToken;
        const assignment = randomUUID();
        await saved(await groupPut(f.coach,f.coachToken,coachWork(f.initiative)+'/'+assignment,
          draftWork(f.groupId,{studentApplicationIds:[pending.selected.applicationId]})));
        const submitted = await saved(await command(student,studentToken,studentWork(f.initiative,assignment,'submit'),
          {expectedAttemptNo:0,revisionNo:1,body:'My written reflection describes how I planned the task.'}));
        assert.equal(submitted.status,'Submitted');
        const coachQueue = await saved(await f.coach.request(coachWork(f.initiative)));
        const recipient = coachQueue.assignments.find(row=>row.id===assignment).recipients[0];
        await saved(await command(f.coach,f.coachToken,reviewWork(f.initiative,assignment,recipient.recipientId),
          {attemptNo:1,decision:'Approved',feedback:'Clear reflection.'}));
        assert.equal((await saved(await command(student,studentToken,studentApi+'/'+f.initiative+'/upgrade',{acceptTerms:true}))).url,onboarding);
        assert.equal((await saved(await student.request(studentView(f.initiative)))).personId,pending.personId);
        assert.equal((await student.request('/api/onboarding')).status,200);
        const [retained] = await saved(await student.request(workApi+'/mine?id='+assignment));
        assert.equal(retained.status,'Approved');
        assert.equal(retained.attempts[0].reviews[0].feedback,'Clear reflection.');
      } finally { await studentContext.close(); }
    } finally { await invitationBrowser.close(); }
    // A permanent refusal (5xx) is not retried: the invitation email is dead-lettered after one attempt.
    const refused = await saved(await inviteStaff(f.rep,f.repToken,f.initiative,'Coach','mail-refused@example.test'));
    const refusedEvent = `WHERE EventType='Workflow.StaffInvitation' AND DedupKey=CONCAT('staff-invitation:',
      (SELECT Id FROM org.StaffAppointment WHERE PublicId='${refused.id}'))`;
    for (let attempt=0; attempt<120 && await sql('SELECT Status FROM ops.OutboxMessage '+refusedEvent) === 'Pending'; attempt++) await delay(500);
    assert.equal(await sql("SELECT CONCAT(Status,'|',Attempts) FROM ops.OutboxMessage "+refusedEvent),'DeadLetter|1');
    assert.equal((await saved(await f.rep.request(staffOwned(f.initiative,refused.id)))).appointment.delivery.status,'Failed');
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve=>smtp.close(resolve));
    if (smtpHost?.exitCode === null && smtpHost.signalCode === null) {
      const exited=once(smtpHost,'exit');
      smtpHost.kill();
      await exited;
    }
  }
});

test('Representative profile checks confirmed Identity, verified Institution and current membership on every request', async () => {
  const one=session(), two=session();
  await one.signIn('institution-rep-one');
  await two.signIn('institution-rep-two');
  await sql(`INSERT org.Organization(Kind,Name,Status,CountryCode)
    VALUES('Institution','Verified North Fixture','Verified','JO'),('Institution','Verified South Fixture','Verified','JO');
    INSERT org.OrganizationMember(OrganizationId,PersonId,Status,GrantedByPersonId,GrantedAtUtc)
    SELECT o.Id,p.Id,'Active',(SELECT Id FROM iam.Person WHERE NormalizedEmail='INSTITUTION-ADMIN@EXAMPLE.TEST'),SYSUTCDATETIME()
    FROM org.Organization o JOIN iam.Person p ON
      (o.Name='Verified North Fixture' AND p.NormalizedEmail='INSTITUTION-REP-ONE@EXAMPLE.TEST') OR
      (o.Name='Verified South Fixture' AND p.NormalizedEmail='INSTITUTION-REP-TWO@EXAMPLE.TEST');`);
  assert.deepEqual(await saved(await one.request(institutionApi+'/mine')),[]);
  // Seed trusted, already-approved membership and confirmation in this disposable fixture only.
  await sql("UPDATE dbo.AspNetUsers SET EmailConfirmed=1 WHERE NormalizedEmail IN ('INSTITUTION-REP-ONE@EXAMPLE.TEST','INSTITUTION-REP-TWO@EXAMPLE.TEST')");
  const [north]=await saved(await one.request(institutionApi+'/mine'));
  const [south]=await saved(await two.request(institutionApi+'/mine'));
  assert.equal(north.name,'Verified North Fixture');
  assert.equal(south.name,'Verified South Fixture');
  assert.equal((await one.request(institutionApi+'/mine/'+south.id)).status,404);
  assert.equal((await two.request(institutionApi+'/mine/'+north.id)).status,404);
  await sql("UPDATE org.Organization SET Status='Suspended' WHERE Name='Verified North Fixture'");
  assert.equal((await one.request(institutionApi+'/mine/'+north.id)).status,404);
  assert.equal((await two.request(institutionApi+'/mine/'+south.id)).status,200);
  await sql("UPDATE org.OrganizationMember SET Status='Revoked',RevokedAtUtc=SYSUTCDATETIME() WHERE OrganizationId=(SELECT Id FROM org.Organization WHERE Name='Verified South Fixture')");
  assert.equal((await two.request(institutionApi+'/mine/'+south.id)).status,404);
  await sql("UPDATE iam.Person SET Status='Suspended' WHERE NormalizedEmail='INSTITUTION-REP-TWO@EXAMPLE.TEST'");
  assert.equal((await two.request(institutionApi+'/mine')).status,401);
});

test('Institution and Admin workspace screens save and reload live SQL application status', async () => {
  const browser=await chromium.launch({headless:true});
  try {
    const member=await browser.newContext({reducedMotion:'reduce'}), admin=await browser.newContext({reducedMotion:'reduce'});
    await registerBrowser(member,'North Applicant','institution-browser@example.test');
    await registerBrowser(admin,'Verification Admin','institution-browser-admin@example.test');
    await sqlAdmin('institution-browser-admin');
    const page=await member.newPage(), review=await admin.newPage();
    const guest=await browser.newPage({reducedMotion:'reduce',viewport:{width:390,height:844}});
    const errors=[];
    for (const candidate of [page,review,guest]) candidate.on('pageerror',error=>errors.push(error.message));
    const capture=(candidate,name)=>process.env.DEEPSPROUT_PHASE8_SCREENSHOTS
      ? candidate.screenshot({path:join(process.env.DEEPSPROUT_PHASE8_SCREENSHOTS,name+'.png'),fullPage:true})
      : Promise.resolve();
    await guest.goto(origin+register);
    await guest.getByRole('button',{name:/Join as Individual/}).waitFor();
    assert.equal(await guest.locator('canvas, .world-network, .auth-network, footer.auth-footer').count(),0);
    await capture(guest,'registration-choice-mobile');
    await guest.getByRole('button',{name:/Join as a Partner/}).click();
    await guest.getByRole('button',{name:'Continue as Partner'}).click();
    await guest.getByRole('heading',{name:'Create your Partner account'}).waitFor();
    assert.equal(await guest.locator('canvas, .world-network, .auth-network, footer.auth-footer').count(),0);
    await capture(guest,'partner-account-mobile');
    await confirmInstitutionFixture('institution-browser');
    await page.goto(origin+'/workspaces?partner=live#/auth/application/organization');
    const form=page.locator('[data-form=live-institution]');
    const {fields}=institutionClaim('Browser Learning School','S-300');
    for (const [name,value] of Object.entries(fields)) {
      const input=form.locator('[name='+name+']');
      if (name === 'country') continue; // Jordan-only form: the server assigns JO.
      if (['institutionType','sector','city'].includes(name)) await chooseOption(input, value);
      else await input.fill(value);
    }
    await form.getByText('School licence, registration, or proof from an educational authority.').waitFor();
    await capture(page,'institution-form-desktop');
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    await capture(page,'institution-form-mobile');
    await form.locator('[name=document]').setInputFiles({name:'school.pdf',mimeType:'application/pdf',buffer:samplePdf()});
    assert.equal(await page.locator('canvas, .world-network, .auth-network').count(),0);
    await form.getByRole('button',{name:'Review application'}).click();
    const dialog=page.locator('#workspace-dialog');
    await dialog.locator('[name=declare]').check();
    await dialog.getByRole('button',{name:'Submit application'}).click();
    await page.getByRole('heading',{name:'Browser Learning School'}).waitFor();
    await capture(page,'application-pending-mobile');
    await page.reload();
    await page.getByRole('heading',{name:'Browser Learning School'}).waitFor();
    await review.goto(origin+'/workspaces?community=live#/admin/organizations');
    const queueLink=review.getByRole('link',{name:'Browser Learning School'});
    await queueLink.waitFor();
    await capture(review,'admin-institution-queue-desktop');
    await queueLink.click();
    await review.getByRole('heading',{name:'Browser Learning School'}).waitFor();
    await capture(review,'admin-review-desktop');
    await review.setViewportSize({width:390,height:844});
    assert.equal(await review.evaluate(()=>document.documentElement.scrollWidth),390);
    await capture(review,'admin-review-mobile');
    assert.equal(await review.getByRole('button',{name:'Approve Institution',exact:true}).isDisabled(),true);
    assert.equal(await review.getByRole('button',{name:'Reject Application',exact:true}).count(),1);
    assert.equal(await review.getByRole('button',{name:'Ask for more information'}).count(),1);
    // Keep coverage for the established API and historical MoreInfo workflow.
    const legacyCase = new URL(review.url()).hash.split('/').at(-1);
    const legacyPath = institutionApi+'/verification/'+legacyCase;
    const legacy = await (await review.request.get(origin+legacyPath)).json();
    const {requestToken} = await (await review.request.get(origin+'/account/session')).json();
    const moreInfo = await review.request.post(origin+legacyPath,{
      headers:{RequestVerificationToken:requestToken},
      data:{decision:'MoreInfo',version:legacy.application.summary.version,reason:'Explain who will operate the workspace.'}
    });
    assert.equal(moreInfo.status(),200);
    const decision=review.locator('#workspace-dialog');
    await review.reload();
    await review.getByText('Explain who will operate the workspace.').waitFor();
    await page.reload();
    await page.getByText('Explain who will operate the workspace.').waitFor();
    await page.getByRole('link',{name:'Update application'}).waitFor();
    assert.equal(await page.getByText('Your Institutions',{exact:true}).count(),0);
    await capture(page,'application-more-info-mobile');
    await page.getByRole('link',{name:'Update application'}).click();
    await page.locator('[name=document]').setInputFiles({name:'updated.pdf',mimeType:'application/pdf',buffer:samplePdf()});
    await page.locator('[name=response]').fill('Updated official proof is attached.');
    await page.getByRole('button',{name:'Review application'}).click();
    await dialog.locator('[name=declare]').check();
    await dialog.getByRole('button',{name:'Submit application'}).click();
    await page.getByText('Pending verification',{exact:true}).waitFor();
    const caseId=new URL(page.url()).hash.split('/').at(-1);
    await sql(`UPDATE files.SecureFile SET Status='Available' WHERE Id=(SELECT EvidenceFileId FROM org.VerificationCase WHERE PublicId='${caseId}')`);
    await review.reload();
    const download=review.getByRole('link',{name:'Download Document'});
    await download.waitFor();
    const downloadEvent=review.waitForEvent('download');
    await download.click();
    assert.equal((await downloadEvent).suggestedFilename(),'institution-evidence.pdf');
    const preview=await review.request.get(origin+institutionApi+'/verification/'+caseId+'/evidence/view');
    assert.equal(preview.status(),200);
    assert.equal(preview.headers()['content-type'],'application/pdf');
    assert.deepEqual(await preview.body(),samplePdf());
    assert.equal((await page.request.get(origin+institutionApi+'/verification/'+caseId+'/evidence/view')).status(),403);
    await review.getByRole('button',{name:'Approve Institution',exact:true}).click();
    await decision.locator('[name=institutionConfirmed]').check();
    await decision.locator('[name=authorityConfirmed]').check();
    await decision.getByRole('button',{name:'Confirm approval'}).click();
    await review.getByText('Approved',{exact:true}).first().waitFor();
    await page.reload();
    await page.getByRole('heading',{name:'Open your Institution workspace'}).waitFor();
    await capture(page,'application-approved-mobile');
    await page.getByRole('link',{name:'Browser Learning School',exact:true}).click();
    await page.waitForURL(/organization\/dashboard\?institution=/);
    await page.locator('aside[aria-label="Institution navigation"]').waitFor();
    assert.deepEqual(errors,[]);
    await page.evaluate(()=>localStorage.setItem('deepsprout-ecosystem-demo-v1',JSON.stringify({
      session:{personId:'fake-admin'},people:[{id:'fake-admin',workspaces:['admin']}]
    })));
    assert.equal((await page.request.get(origin+'/workspaces?community=live&demo=1#/admin/organizations')).status(),403);
    assert.equal((await page.request.get(origin+institutionApi+'/verification?demo=1')).status(),403);
  } finally { await browser.close(); }
});

const initiativesApi = '/api/initiatives';
const ownerApi = initiativesApi+'/owned';
const exploreApi = initiativesApi+'/explore';
const explorePage = '/member/explore';
const outdoorApi = '/api/outdoor-activities';

async function seedInitiativeOwners(prefix) {
  await sql(`INSERT org.Organization(Kind,Name,Status,CountryCode,HeadquartersCity)
      VALUES ('Institution','${prefix} North','Verified','JO','Amman'),
        ('Institution','${prefix} South','Verified','JO','Irbid'),
        ('Institution','${prefix} Pending','Applied','JO','Amman'),
        ('Institution','${prefix} Rejected','Closed','JO','Amman');
    INSERT org.OrganizationMember(OrganizationId,PersonId,Status,GrantedByPersonId,GrantedAtUtc)
      SELECT o.Id,p.Id,'Active',p.Id,SYSUTCDATETIME() FROM org.Organization o CROSS JOIN iam.Person p
      WHERE (o.Name IN ('${prefix} North','${prefix} Pending','${prefix} Rejected')
        AND p.NormalizedEmail=UPPER('${prefix}-rep@example.test'))
        OR (o.Name='${prefix} South' AND p.NormalizedEmail=UPPER('${prefix}-other@example.test'));
    UPDATE dbo.AspNetUsers SET EmailConfirmed=1 WHERE NormalizedEmail IN
      (UPPER('${prefix}-rep@example.test'),UPPER('${prefix}-other@example.test'));`);
  const rows=await sql(`SELECT LOWER(CONVERT(varchar(36),PublicId)) FROM org.Organization
    WHERE Name LIKE '${prefix} %' ORDER BY Name;`);
  const [north,pending,rejected,south]=rows.split(/\s+/);
  return {north,pending,rejected,south};
}

function futureDate(offset) {
  const date=new Date();
  date.setUTCDate(date.getUTCDate()+offset);
  return date.toISOString().slice(0,10);
}

function outdoorDraft(title, change = {}) {
  const start = futureDate(10);
  return {kind:'Trip',title,description:'A guided trip along the nature trail.',objective:'Explore outdoors together.',
    venue:'Forest trail',city:'Amman',country:'Jordan',address:'North entrance',timezone:'Asia/Amman',
    audience:'Local participants',eligibility:'Able to walk two km.',minAge:16,maxAge:60,
    consent:'I have read and accept the safety instructions.',safety:'Bring water and stay with the group.',
    contact:'Outdoor desk',start,end:start,registrationOpen:futureDate(-1),registrationClose:futureDate(9),
    capacity:1,waitlist:true,offerHours:24,cost:{type:'Free'},cancellation:'Cancel before the trip starts.',
    cancellationPolicy:{mode:'before-start'},completion:'Attend the scheduled walk.',
    completionRule:{kind:'all-required',minimum:1,requiredSessionIds:['trail']},
    sessions:[{id:'trail',title:'Guided walk',date:start,time:'10:00',endTime:'12:00',format:'In-person',
      required:true,criteria:'Attend the guided walk.'}],...change};
}

function fieldCamp(title) {
  const draft = outdoorDraft(title,{kind:'Camp',capacity:2});
  const sessions = [
    {...draft.sessions[0],id:'welcome',title:'Welcome walk',checkInPolicy:{mode:'window',before:20,after:30}},
    {...draft.sessions[0],id:'trail',title:'Trail practice',checkInPolicy:{mode:'window',before:20,after:30}},
    {...draft.sessions[0],id:'reflection',title:'Online reflection',format:'Online',checkInPolicy:{mode:'window',before:20,after:30}}
  ];
  return {...draft,sessions,completionRule:{kind:'all-required',minimum:1,requiredSessionIds:sessions.map(row=>row.id)}};
}

const outdoorStaffApi = '/api/initiative-staff/outdoor';
const outdoorAttendance = activity => outdoorApi+'/attendance/'+activity;
const fieldSession = (activity,session) => outdoorAttendance(activity)+'/sessions/'+session;
const fieldBooking = (activity,session,booking) => fieldSession(activity,session)+'/bookings/'+booking;

async function inviteOutdoor(f, prefix, activity, name) {
  return saved(await f.send('rep',outdoorStaffApi+'/owned/'+activity,{role:'Supervisor',email:`${prefix}-${name}@example.test`}));
}

async function fieldWindow(session, seconds = 120, after = 30) {
  await sql(`UPDATE session.Session SET StartsAtUtc=DATEADD(minute,-2,SYSUTCDATETIME()),
    EndsAtUtc=DATEADD(second,${seconds},SYSUTCDATETIME()),CheckInAfterMinutes=${after} WHERE PublicId='${session}'`);
}

test('Outdoor attendance verifies exact duties, booking passes, factual corrections and evidence-based Camp completion', async () => {
  const prefix = 'outdoor-field';
  const f = await outdoorFixture(prefix,['supervisor','initiative','member','cancelled','offered','queued']);
  await confirmStaffTestEmail([`${prefix}-supervisor`,`${prefix}-initiative`]);
  const id = randomUUID();
  const draft = await saved(await f.put(id,fieldCamp('Woodland field camp')));
  await saved(await f.publish(id,draft.version));
  const other = randomUUID();
  const otherDraft = await saved(await f.put(other,fieldCamp('Different field camp')));
  await saved(await f.publish(other,otherDraft.version));
  const a = outdoorAttendance(id);
  const review = booking => a+'/bookings/'+booking+'/review';
  const decision = booking => a+'/bookings/'+booking+'/completion';
  const ownerRead = async () => saved(await f.accounts.rep.request(a+'/owned'));
  const sessions = (await ownerRead()).sessions;
  assert.equal(sessions.length,3);
  const [walk,trail,online] = ['Welcome walk','Trail practice','Online reflection'].map(title=>sessions.find(row=>row.title===title).id);
  const member = await saved(await f.book('member',id,{mode:'Hybrid'}));
  const cancelled = await saved(await f.book('cancelled',id,{mode:'Hybrid'}));
  const offered = await saved(await f.book('offered',id,{mode:'Hybrid',joinWaitingList:true}));
  const queued = await saved(await f.book('queued',id,{mode:'Hybrid',joinWaitingList:true}));
  await saved(await f.respond('cancelled',id,cancelled.id,'cancel'));
  assert.equal((await f.mine('offered'))[0].booking.status,'Offered');
  assert.equal((await f.mine('queued'))[0].booking.status,'Queued');
  const memberView = async () => saved(await f.accounts.member.request(a+'/mine/'+member.id));
  assert.equal((await memberView()).completion,'Pending');
  assert.ok((await memberView()).sessions.every(row=>row.status==='NotRecorded' && !row.canIssue));
  assert.equal((await f.accounts.other.request(a+'/owned')).status,404);
  assert.equal((await f.accounts.cancelled.request(a+'/mine/'+member.id)).status,404);
  assert.equal((await f.accounts.supervisor.request(a+'/assigned')).status,404);

  const initiative = await admissionDraft(f.accounts.rep,f.tokens.rep,f.north,'Field Initiative');
  await groupStaff(f.accounts.rep,f.tokens.rep,f.accounts.initiative,f.tokens.initiative,`${prefix}-initiative`,initiative,'Supervisor');
  assert.equal((await f.accounts.initiative.request(a+'/assigned')).status,404);
  const invite = await inviteOutdoor(f,prefix,id,'supervisor');
  const invitation = outdoorStaffApi+'/invitation/'+id+'/'+invite.id;
  assert.equal((await f.send('initiative',invitation+'/accept',{token:invite.token})).status,403);
  assert.equal((await f.send('supervisor',invitation+'/accept',{token:'A'.repeat(43)})).status,404);
  assert.equal((await saved(await f.send('supervisor',invitation+'/accept',{token:invite.token}))).activityId,id);
  assert.equal((await f.send('supervisor',invitation+'/accept',{token:invite.token})).status,409);
  assert.equal((await f.accounts.supervisor.request(outdoorAttendance(other)+'/assigned')).status,404);
  assert.equal((await saved(await f.accounts.supervisor.request(outdoorStaffApi+'/mine')))[0].canOpen,true);
  assert.deepEqual((await saved(await f.accounts.supervisor.request(a+'/assigned'))).sessions,[]);
  assert.equal((await f.send('supervisor',fieldSession(id,walk)+'/check-in',{credential:'invented'})).status,403);
  for (const sessionId of [walk,trail,online])
    await saved(await f.send('rep',fieldSession(id,sessionId)+'/duty/'+invite.id,{active:true},'PUT'));

  await fieldWindow(walk);
  await fieldWindow(trail,7,0);
  await fieldWindow(online);
  const record = (session,booking,input,who = 'supervisor') => f.send(who,fieldBooking(id,session,booking)+'/record',input);
  const issue = (session,booking,who = 'member') => f.send(who,fieldBooking(id,session,booking)+'/pass');
  const verify = (session,credential) => f.send('supervisor',fieldSession(id,session)+'/check-in',{credential});
  const expired = await saved(await issue(trail,member.id));
  await fieldWindow(trail);
  const manual = {status:'Present',method:'Manual',reason:'Verified at the meeting point.'};
  for (const row of [cancelled,offered,queued])
    assert.equal((await record(walk,row.id,manual)).status,404);
  assert.equal((await issue(walk,member.id,'other')).status,404);
  assert.equal((await record(walk,member.id,{...manual,reason:''})).status,400);
  assert.equal((await verify(walk,expired.code)).status,409);
  const pass = await saved(await issue(walk,member.id));
  assert.equal((await verify(trail,pass.qrPayload)).status,409);
  assert.equal((await f.send('supervisor',fieldSession(other,walk)+'/check-in',{credential:pass.qrPayload})).status,404);
  const forged = pass.qrPayload.replace(/^DSQR2\..{10}/,'DSQR2.AAAAAAAAAA');
  assert.equal((await verify(walk,forged)).status,409);
  const scans = await Promise.all([verify(walk,pass.qrPayload),verify(walk,pass.qrPayload)]);
  assert.equal(scans.filter(response=>response.ok).length,1);
  assert.equal((await scans.find(response=>response.ok).json()).status,'Present');
  const wait = Date.parse(expired.expiresAtUtc)-Date.now()+100;
  if (wait > 0) await delay(wait);
  assert.match(await (await verify(trail,expired.code)).text(),/expired/);
  await sql(`UPDATE session.Session SET StartsAtUtc=DATEADD(minute,-12,SYSUTCDATETIME()) WHERE PublicId='${trail}'`);
  const typed = await saved(await issue(trail,member.id));
  assert.equal((await saved(await verify(trail,typed.code))).status,'Late');
  assert.equal((await verify(trail,typed.code)).status,409);
  assert.equal((await issue(online,member.id)).status,409);
  assert.equal((await record(online,member.id,{status:'Present',method:'Online'})).status,200);
  assert.deepEqual((await memberView()).sessions.map(row=>row.method).sort(),['BookingCode','OnlineRoster','QrScan']);

  await sql(`INSERT provider.ProviderIncident(ExperienceId,ReportedByPersonId,Summary,OccurredAtUtc,Status)
    SELECT e.Id,p.Id,'Restricted field incident',SYSUTCDATETIME(),'Open' FROM provider.Experience e CROSS JOIN iam.Person p
    WHERE e.PublicId='${id}' AND p.NormalizedEmail=UPPER('${prefix}-rep@example.test');`);
  assert.deepEqual((await ownerRead()).incidentCounts,[{status:'Open',count:1}]);
  const scoped = await saved(await f.accounts.supervisor.request(a+'/assigned'));
  assert.deepEqual(scoped.incidentCounts,[]);
  assert.doesNotMatch(JSON.stringify(scoped),/Restricted field incident/);
  assert.ok(scoped.sessions.every(row=>row.roster.length===1 && row.roster[0].bookingId===member.id));

  await sql(`UPDATE session.Session SET StartsAtUtc=DATEADD(hour,-2,SYSUTCDATETIME()),
    EndsAtUtc=DATEADD(hour,-1,SYSUTCDATETIME()) WHERE ExperienceId=(SELECT Id FROM provider.Experience WHERE PublicId='${id}');
    UPDATE provider.ExperienceRevision SET EndsAtUtc=DATEADD(hour,-1,SYSUTCDATETIME())
    WHERE ExperienceId=(SELECT Id FROM provider.Experience WHERE PublicId='${id}');`);
  const decisionInput = {status:'Completed',reason:'Reviewed the three published criteria.'};
  assert.equal((await f.send('rep',decision(member.id),decisionInput)).status,409);
  assert.equal((await f.send('supervisor',decision(member.id),decisionInput)).status,404);
  async function qualify(sessionId) {
    const row = (await ownerRead()).sessions.find(item=>item.id===sessionId).roster[0];
    return saved(await f.send('supervisor',fieldBooking(id,sessionId,member.id)+'/outcome',
      {status:'Completed',version:row.version,reason:'Observed the published criterion.'}));
  }
  await qualify(walk);
  assert.equal((await f.send('rep',decision(member.id),decisionInput)).status,409);
  await qualify(trail);
  await qualify(online);
  const candidate = await saved(await f.accounts.rep.request(review(member.id)));
  assert.equal(candidate.met,3);
  assert.equal(candidate.canDecide,true);
  const approvals = await Promise.all([f.send('rep',decision(member.id),decisionInput),f.send('rep',decision(member.id),decisionInput)]);
  assert.equal(approvals.filter(response=>response.ok).length,1);
  assert.equal((await approvals.find(response=>response.ok).json()).birdhousePending,true);
  assert.equal((await memberView()).completion,'Completed');
  assert.equal((await memberView()).birdhousePending,true);
  const gardens = await Promise.all([1,2].map(async ()=>saved(await f.accounts.member.request('/api/personal-garden'))));
  assert.ok(gardens.every(garden=>garden.birdhouses.length===0 && garden.rabbits.length===3));
  assert.equal(new Set(gardens[0].rabbits.map(row=>row.key)).size,3);
  assert.deepEqual(gardens[0].rabbits,gardens[1].rabbits);
  assert.equal(await sql(`SELECT COUNT(*) FROM session.Completion c JOIN provider.ExperienceBooking b ON c.BookingId=b.Id
    WHERE b.PublicId='${member.id}'`),'1');

  const current = (await ownerRead()).sessions.find(row=>row.id===walk).roster[0];
  assert.equal((await record(walk,member.id,{status:'Absent',method:'Correct',version:current.version,reason:''})).status,400);
  await saved(await record(walk,member.id,{status:'Absent',method:'Correct',version:current.version,reason:'Corrected against verified roll call.'}));
  const changed = (await ownerRead()).sessions.find(row=>row.id===walk).roster[0];
  assert.equal(changed.status,'Absent');
  assert.ok(changed.history.some(item=>item.beforeStatus==='Present' && item.afterStatus==='Absent' && item.actor===`${prefix}-supervisor`));
  assert.equal((await memberView()).completion,'Pending');
  assert.equal((await saved(await f.accounts.rep.request(review(member.id)))).history.at(-1).afterStatus,'Pending');
  await sql(`INSERT session.AbsenceExcuse(AttendanceId,PersonId,Reason,Status,DecidedByPersonId,DecidedAtUtc)
    SELECT a.Id,a.PersonId,'Private excuse fixture','Accepted',p.Id,SYSUTCDATETIME()
    FROM session.Attendance a JOIN session.Session s ON s.Id=a.SessionId
    JOIN provider.ExperienceBooking b ON b.Id=a.BookingId CROSS JOIN iam.Person p
    WHERE s.PublicId='${walk}' AND b.PublicId='${member.id}' AND p.NormalizedEmail=UPPER('${prefix}-rep@example.test')`);
  assert.equal((await memberView()).sessions.find(row=>row.sessionId===walk).status,'Absent');
  const correctedGarden = await saved(await f.accounts.member.request('/api/personal-garden'));
  assert.equal(correctedGarden.rabbits.length,2);
  assert.equal(correctedGarden.birdhouses.length,0);
  await saved(await f.send('rep',outdoorStaffApi+'/owned/'+id+'/'+invite.id+'/revoke',{reason:'Field assignment ended.'}));
  assert.equal((await f.accounts.supervisor.request(a+'/assigned')).status,404);
  assert.equal((await record(walk,member.id,manual)).status,404);
  assert.equal((await memberView()).sessions.find(row=>row.sessionId===walk).status,'Absent');
  assert.equal(await sql(`SELECT COUNT(*) FROM partnership.PartnershipLink l JOIN provider.Experience e ON l.ExperienceId=e.Id
    WHERE e.PublicId='${id}'`),'0');
});

test('Outdoor attendance connects a Phase 5C schedule once and enforces booked minimum and unavailable review criteria', async () => {
  const prefix = 'outdoor-criteria';
  const f = await outdoorFixture(prefix,['supervisor','member']);
  await confirmStaffTestEmail([`${prefix}-supervisor`]);
  const id = randomUUID(), unsupported = randomUUID();
  const camp = fieldCamp('Published minimum');
  const savedDraft = await saved(await f.put(id,{...camp,completionRule:{kind:'minimum',minimum:1}}));
  await saved(await f.publish(id,savedDraft.version));
  const a = outdoorAttendance(id);
  const booking = await saved(await f.book('member',id,{mode:'Hybrid'}));
  const original = (await saved(await f.accounts.rep.request(a+'/owned'))).sessions.map(row=>row.id);
  // Simulate a Phase 5C snapshot in this disposable fixture before any duty or attendance exists.
  await sql(`DELETE FROM session.Session WHERE ExperienceId=(SELECT Id FROM provider.Experience WHERE PublicId='${id}')`);
  assert.equal((await saved(await f.accounts.rep.request(a+'/owned'))).canPrepare,true);
  assert.equal((await saved(await f.accounts.member.request(a+'/mine/'+booking.id))).completion,'Unavailable');
  assert.equal((await f.send('other',a+'/prepare')).status,404);
  await Promise.all([f.send('rep',a+'/prepare'),f.send('rep',a+'/prepare')].map(async response=>saved(await response)));
  const sessions = (await saved(await f.accounts.rep.request(a+'/owned'))).sessions;
  assert.deepEqual(sessions.map(row=>row.id),original);
  assert.equal((await saved(await f.accounts.member.request(a+'/mine/'+booking.id))).completion,'Pending');
  const walk = sessions.find(row=>row.title==='Welcome walk').id;
  const invite = await inviteOutdoor(f,prefix,id,'supervisor');
  await saved(await f.send('supervisor',outdoorStaffApi+'/invitation/'+id+'/'+invite.id+'/accept',{token:invite.token}));
  await saved(await f.send('rep',fieldSession(id,walk)+'/duty/'+invite.id,{active:true},'PUT'));
  await fieldWindow(walk);
  const base = fieldBooking(id,walk,booking.id);
  const fact = await saved(await f.send('supervisor',base+'/record',{status:'Present',method:'Manual',reason:'Verified live at the trailhead.'}));
  await sql(`UPDATE session.Session SET StartsAtUtc=DATEADD(hour,-2,SYSUTCDATETIME()),
    EndsAtUtc=DATEADD(hour,-1,SYSUTCDATETIME()) WHERE ExperienceId=(SELECT Id FROM provider.Experience WHERE PublicId='${id}');
    UPDATE provider.ExperienceRevision SET EndsAtUtc=DATEADD(hour,-1,SYSUTCDATETIME())
    WHERE ExperienceId=(SELECT Id FROM provider.Experience WHERE PublicId='${id}');`);
  await saved(await f.send('supervisor',base+'/outcome',{status:'Completed',version:fact.version,reason:'Observed the required task.'}));
  const review = await saved(await f.accounts.rep.request(a+'/bookings/'+booking.id+'/review'));
  assert.equal(review.candidate,'Completed');
  assert.equal(review.met,1);
  assert.equal(review.evidence[0].method,'ManualException');
  const roster = (await saved(await f.accounts.rep.request(a+'/owned'))).sessions.find(row=>row.id===walk).roster[0];
  assert.ok(roster.history.some(item=>item.actor===prefix+'-supervisor' && item.reason==='Verified live at the trailhead.'));

  const custom = await saved(await f.put(unsupported,{...camp,title:'Custom review requirements',
    completionRule:{kind:'review',minimum:1,conditions:'A field portfolio must be independently verified.'}}));
  await saved(await f.publish(unsupported,custom.version));
  const booking2 = await saved(await f.book('member',unsupported,{mode:'Hybrid'}));
  const unsupportedView = await saved(await f.accounts.member.request(outdoorAttendance(unsupported)+'/mine/'+booking2.id));
  assert.equal(unsupportedView.completion,'Unavailable');
  assert.equal((await f.send('rep',outdoorAttendance(unsupported)+'/bookings/'+booking2.id+'/completion',
    {status:'Completed',reason:'Cannot substitute a different criterion.'})).status,409);
});

test('Outdoor attendance and Camp completion persist in Institution, Supervisor and Individual browsers', async () => {
  const prefix = 'outdoor-attendance-browser';
  const f = await outdoorFixture(prefix,['supervisor','member']);
  await confirmStaffTestEmail([`${prefix}-supervisor`]);
  await finishSetup(f.accounts.member);
  const id = randomUUID();
  const title = 'Browser Woodland Camp';
  const camp = fieldCamp(title);
  const draft = await saved(await f.put(id,{...camp,sessions:camp.sessions.slice(0,2),
    completionRule:{...camp.completionRule,requiredSessionIds:['welcome','trail']}}));
  await saved(await f.publish(id,draft.version));
  const booking = await saved(await f.book('member',id));
  const attendancePath = outdoorAttendance(id);
  const sessions = (await saved(await f.accounts.rep.request(attendancePath+'/owned'))).sessions;
  const browser = await chromium.launch({headless:true});
  const errors = [];
  async function tab(name,width) {
    const context = await browser.newContext({viewport:{width,height:850},reducedMotion:'reduce'});
    await context.addCookies([{name:'DeepSproutAuth',value:f.accounts[name].authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const page = await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(12000);
    return page;
  }
  try {
    const rep = await tab('rep',1200), supervisor = await tab('supervisor',1100), member = await tab('member',390);
    const workspace = origin+'/workspaces?partner=live#/';
    await rep.goto(workspace+'organization/activities/'+id+'?tab=staff&institution='+f.north);
    await rep.getByRole('button',{name:'Invite Activity Supervisor'}).click();
    const inviteDialog = rep.getByRole('dialog');
    await inviteDialog.getByLabel('Email address').fill(prefix+'-supervisor@example.test');
    const queued = rep.waitForResponse(response=>response.url().includes('/api/initiative-staff/outdoor/owned/') &&
      response.request().method() === 'POST');
    await inviteDialog.getByRole('button',{name:'Send invitation'}).click();
    const invitation = await (await queued).json();
    assert.equal(invitation.emailDelivery,'Queued');
    const link = origin+`/account/staff-invitation/${invitation.id}#token=${invitation.token}`;
    await inviteDialog.waitFor({state:'hidden'});
    await supervisor.goto(link);
    await supervisor.getByRole('button',{name:'Accept invitation'}).click();
    await supervisor.waitForURL(/supervisor\/experiences\?activity=/);
    await supervisor.getByText('No sessions are assigned or available for this view.').waitFor();
    await rep.getByRole('link',{name:'Attendance',exact:true}).click();
    for (const session of sessions) {
      const panel = rep.locator('section').filter({has:rep.getByRole('heading',{name:session.title,exact:true})});
      await panel.getByRole('button',{name:/Assign duty:/}).click();
      await panel.getByRole('button',{name:/Remove duty:/}).waitFor();
      await fieldWindow(session.id);
    }
    const details = member.locator('#ex-sheet');
    await member.goto(origin+explorePage+'#experience='+id+'&booking='+booking.id);
    await details.getByRole('heading',{name:'Camp completion'}).waitFor();
    await details.getByText('Pending verification',{exact:true}).waitFor();
    for (const session of sessions) {
      const item = details.locator('[data-outdoor-attendance="'+session.id+'"]');
      await item.getByRole('button',{name:'Show check-in pass'}).click();
      await item.locator('[data-typed-attendance-code]').waitFor();
      const code = await item.locator('[data-typed-attendance-code]').innerText();
      await supervisor.reload();
      const panel = supervisor.locator('section').filter({has:supervisor.getByRole('heading',{name:session.title,exact:true})});
      await panel.getByRole('button',{name:'Validate QR or code'}).click();
      const dialog = supervisor.getByRole('dialog');
      await dialog.getByLabel('QR pass or typed code').fill(code);
      await dialog.getByRole('button',{name:'Confirm check-in'}).click();
      await panel.getByRole('cell',{name:'Typed code',exact:true}).waitFor();
      await member.reload();
      await item.getByText('Present',{exact:true}).waitFor();
    }
    await sql(`UPDATE session.Session SET StartsAtUtc=DATEADD(hour,-2,SYSUTCDATETIME()),
      EndsAtUtc=DATEADD(hour,-1,SYSUTCDATETIME()) WHERE ExperienceId=(SELECT Id FROM provider.Experience WHERE PublicId='${id}');
      UPDATE provider.ExperienceRevision SET EndsAtUtc=DATEADD(hour,-1,SYSUTCDATETIME())
      WHERE ExperienceId=(SELECT Id FROM provider.Experience WHERE PublicId='${id}');`);
    await supervisor.reload();
    for (const session of sessions) {
      const panel = supervisor.locator('section').filter({has:supervisor.getByRole('heading',{name:session.title,exact:true})});
      await panel.getByRole('button',{name:'Record session outcome'}).click();
      const dialog = supervisor.getByRole('dialog');
      await dialog.getByLabel('Evidence').fill('Observed the published session criterion.');
      await dialog.getByRole('button',{name:'Save outcome'}).click();
      await panel.getByRole('button',{name:'Update session outcome'}).waitFor();
    }
    await rep.getByRole('link',{name:'Completion & reports',exact:true}).click();
    await rep.getByRole('button',{name:'Review evidence'}).click();
    await inviteDialog.getByLabel('Decision reason').fill('Both required sessions were verified.');
    await inviteDialog.getByRole('button',{name:'Save decision'}).click();
    await rep.getByRole('cell',{name:'Completed',exact:true}).waitFor();
    await member.reload();
    await details.getByText('Verified completion',{exact:true}).waitFor();
    await details.getByText('Birdhouse reward pending policy approval.').waitFor();
    const newLogin = session();
    await newLogin.signIn(prefix+'-member',false);
    assert.equal((await saved(await newLogin.request(attendancePath+'/mine/'+booking.id))).completion,'Completed');
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

async function outdoorFixture(prefix,names = []) {
  const accounts = Object.fromEntries(['rep','other',...names].map(name=>[name,session()]));
  await Promise.all(Object.entries(accounts).map(([name,account])=>account.signIn(prefix+'-'+name)));
  const {north,south} = await seedInitiativeOwners(prefix);
  const tokens = Object.fromEntries(await Promise.all(Object.entries(accounts).map(async ([name,account])=>
    [name,await communityToken(account)])));
  const owner = outdoorApi+'/owned/'+north;
  const send = (name,path,input,method) => command(accounts[name],tokens[name],path,input,method);
  const put = (id,draft,stage=6,version) => send('rep',owner+'/'+id+'/draft',{draft,stage,version},'PUT');
  const publish = (id,version,reason) => send('rep',owner+'/'+id+'/publish',{version,reason,organizerResponsibilityConfirmed:true});
  const book = (name,id,extra = {}) => send(name,outdoorApi+'/'+id+'/bookings',{
    requestId:randomUUID(),revision:1,age:25,mode:'InPerson',consent:true,eligibility:true,...extra});
  const respond = (name,id,booking,decision) => send(name,outdoorApi+'/'+id+'/bookings/'+booking+'/'+decision);
  const mine = async name => (await saved(await accounts[name].request(outdoorApi+'/mine'))).bookings;
  return {accounts,tokens,north,south,owner,send,put,publish,book,respond,mine};
}

test('Outdoor Activities authorize verified owners, preserve drafts and publish real organizer and eligibility terms', async () => {
  const f = await outdoorFixture('outdoor-publish',['member']);
  const id = randomUUID(), title = 'V5 School Nature Trip';
  const draft = outdoorDraft(title);
  let state = await saved(await f.put(id,{...draft,title:''},3));
  assert.equal((await f.publish(id,state.version)).status,400);
  assert.equal((await f.accounts.member.request(outdoorApi+'/discover/'+id)).status,404);
  const reopened = await saved(await f.accounts.rep.request(f.owner+'/'+id));
  assert.equal(reopened.activities[0].stage,3);
  assert.equal(reopened.activities[0].draft.contact,'Outdoor desk');
  assert.equal((await f.send('other',outdoorApi+'/owned/'+f.south+'/'+id+'/draft',{draft,stage:6,version:state.version},'PUT')).status,404);
  assert.equal((await f.accounts.other.request(f.owner+'/'+id)).status,404);
  assert.equal((await f.send('member',f.owner+'/'+id+'/publish',{version:state.version})).status,404);
  assert.equal((await f.accounts.rep.request(f.owner+'/'+id+'/publish',{method:'POST'})).status,400);
  state = await saved(await f.put(id,draft,6,state.version));
  assert.equal((await f.send('rep',f.owner+'/'+id+'/publish',{version:state.version})).status,400);
  assert.equal((await saved(await f.publish(id,state.version))).revision,1);
  const publicRow = (await saved(await f.accounts.member.request(outdoorApi+'/discover'))).find(row=>row.id===id);
  assert.equal(publicRow.organizer,'outdoor-publish North');
  assert.equal(publicRow.title,title);
  assert.equal(publicRow.window,'Open');
  assert.equal(publicRow.draft,null);
  assert.match(publicRow.bookingClosesAtUtc,/Z$/);
  assert.equal((await f.book('member',id,{age:14})).status,400);
  assert.equal((await f.book('member',id,{consent:false})).status,400);
  assert.equal((await f.book('member',id,{eligibility:false})).status,400);
  const initiative = await admissionDraft(f.accounts.rep,f.tokens.rep,f.north,'Independent Initiative');
  await groupAdmission(f.accounts.rep,f.tokens.rep,f.accounts.member,f.tokens.member,initiative);
  assert.deepEqual(await f.mine('member'),[]);

  const restricted = randomUUID();
  const special = await saved(await f.put(restricted,outdoorDraft('Trip requiring guardian evidence',{
    conditions:'Bring verified guardian consent.'})));
  assert.equal((await saved(await f.publish(restricted,special.version))).bookingSupported,false);
  assert.equal((await f.book('member',restricted)).status,409);
  const camp = randomUUID(), campEnd = futureDate(11);
  const campDraft = outdoorDraft('V5 Woodland Camp',{kind:'Camp',end:campEnd});
  const incompleteCamp = await saved(await f.put(camp,campDraft));
  assert.equal((await f.publish(camp,incompleteCamp.version)).status,400);
  const completeCamp = await saved(await f.put(camp,{...campDraft,sessions:[
    ...campDraft.sessions,{...campDraft.sessions[0],id:'day-two',title:'Day two',date:campEnd}
  ]},6,incompleteCamp.version));
  await saved(await f.publish(camp,completeCamp.version));
  const listedCamp = (await saved(await f.accounts.member.request(outdoorApi+'/discover/'+camp))).activity;
  assert.equal(listedCamp.kind,'Camp');
  assert.equal(listedCamp.details.sessions.length,2);
  const paid = randomUUID();
  const priced = await saved(await f.put(paid,outdoorDraft('Trip with a price disclosure',{cost:{type:'Paid',price:12,currency:'JOD'}})));
  await saved(await f.publish(paid,priced.version));
  assert.equal((await f.book('member',paid)).status,400);
  await saved(await f.book('member',paid,{priceAcknowledged:true,personId:999}));
  assert.equal((await f.mine('member')).find(row=>row.activityId===paid).booking.status,'Confirmed');
  assert.equal((await f.mine('other')).some(row=>row.activityId===paid),false);
  const cutoff = await saved(await f.accounts.rep.request(f.owner+'/'+paid));
  assert.equal((await saved(await f.send('rep',f.owner+'/'+paid+'/close-bookings',
    {version:cutoff.activities[0].version,reason:'The booking window has closed.'}))).revision,2);
  assert.equal((await f.book('other',paid,{revision:2,priceAcknowledged:true})).status,409);
  assert.equal((await f.mine('member')).find(row=>row.activityId===paid).booking.revisionNo,1);
  assert.equal((await saved(await f.accounts.other.request(outdoorApi+'/discover/'+paid))).activity.window,'Closed');
  const revision = await saved(await f.accounts.rep.request(f.owner+'/'+paid));
  const revised = await saved(await f.put(paid,{...revision.activities[0].details,description:'A revised trip description.'},
    6,revision.activities[0].version));
  assert.equal((await saved(await f.publish(paid,revised.version,'Clarify the route.'))).revision,3);
  const revisedPublic = (await saved(await f.accounts.other.request(outdoorApi+'/discover/'+paid))).activity;
  assert.equal(revisedPublic.window,'Closed');
  assert.equal(revisedPublic.details.description,'A revised trip description.');
  assert.equal((await f.mine('member')).find(row=>row.activityId===paid).booking.revisionNo,1);
  await sql(`UPDATE provider.Experience SET Status='Suspended' WHERE PublicId='${id}'`);
  assert.equal((await f.book('other',id)).status,409);
  assert.equal((await f.accounts.other.request(outdoorApi+'/discover/'+id)).status,404);
  await sql(`UPDATE iam.Person SET Status='Suspended' WHERE NormalizedEmail=UPPER('outdoor-publish-member@example.test')`);
  assert.equal((await f.book('member',camp)).status,401);
  await sql(`UPDATE org.OrganizationMember SET Status='Revoked',RevokedAtUtc=SYSUTCDATETIME(),RevokeReason='Fixture'
    WHERE OrganizationId=(SELECT Id FROM org.Organization WHERE PublicId='${f.north}')`);
  assert.equal((await f.accounts.rep.request(f.owner+'/'+id)).status,404);
});

test('Outdoor Activities serialize booking, queue, decline, unattended expiry, reoffer and cancellation in V5 SQL', async () => {
  const f = await outdoorFixture('outdoor-queue',['a','b','c','d','e']);
  const id = randomUUID();
  const draft = await saved(await f.put(id,outdoorDraft('One place on the trail')));
  await saved(await f.publish(id,draft.version));
  const concurrent = await Promise.all(['a','b','a','b'].map(person=>f.book(person,id)));
  const confirmed = await Promise.all(concurrent.filter(response=>response.ok).map(response=>response.json()));
  assert.equal(new Set(confirmed.map(row=>row.id)).size,1);
  assert.equal(confirmed.length,2);
  assert.ok(confirmed.every(row=>row.status==='Confirmed'));
  const first = (await f.mine('a')).length ? 'a' : 'b';
  const second = first === 'a' ? 'b' : 'a';
  const queue = {};
  for (const name of [second,'c','d','e']) {
    queue[name] = await saved(await f.book(name,id,{joinWaitingList:true}));
    assert.equal(queue[name].status,'Queued');
  }
  assert.equal((await f.respond(first,id,confirmed[0].id,'cancel')).status,200);
  const offered = (await f.mine(second))[0].booking;
  assert.equal(offered.id,queue[second].id);
  assert.equal(offered.status,'Offered');
  assert.equal(Date.parse(offered.offerExpiresAtUtc)-Date.parse(offered.offeredAtUtc),86_400_000);
  assert.equal((await f.respond('c',id,offered.id,'accept')).status,404);
  assert.equal((await saved(await f.respond(second,id,offered.id,'decline'))).status,'OfferDeclined');
  assert.equal((await f.respond(second,id,offered.id,'accept')).status,409);
  assert.equal((await f.mine('c'))[0].booking.status,'Offered');

  // Move only this fixture's offer deadline into the past. Poll the SQL row directly so HTTP cannot trigger the worker.
  await sql(`UPDATE provider.ExperienceBooking SET OfferExpiresAtUtc=DATEADD(second,-1,SYSUTCDATETIME()) WHERE PublicId='${queue.c.id}'`);
  const offerState = async () => await sql(`SELECT STRING_AGG(Status,',') WITHIN GROUP(ORDER BY Id)
    FROM provider.ExperienceBooking WHERE PublicId IN ('${queue.c.id}','${queue.d.id}','${queue.e.id}')`);
  for (let attempt=0; attempt<44 && await offerState()!=='OfferExpired,Offered,Queued'; attempt++) await delay(400);
  assert.equal(await offerState(),'OfferExpired,Offered,Queued');
  assert.equal((await f.respond('c',id,queue.c.id,'accept')).status,409);
  assert.equal((await f.mine('c'))[0].booking.status,'OfferExpired');

  const race = await Promise.all([
    f.respond('d',id,queue.d.id,'accept'),
    f.respond('d',id,queue.d.id,'accept'),
    (async()=>{
      await sql(`UPDATE provider.ExperienceBooking SET OfferExpiresAtUtc=DATEADD(second,-1,SYSUTCDATETIME())
        WHERE PublicId='${queue.d.id}' AND Status='Offered'`);
      return f.respond('d',id,queue.d.id,'accept');
    })()
  ]);
  assert.ok(race.filter(response=>response.ok).length<=1);
  const heldOrConfirmed = async () => await sql(`SELECT COUNT(*) FROM provider.ExperienceBooking b
    JOIN provider.Experience e ON b.ExperienceId=e.Id WHERE e.PublicId='${id}' AND
      (b.Status='Confirmed' OR b.Status='Offered' AND b.OfferExpiresAtUtc>SYSUTCDATETIME())`);
  assert.equal(await heldOrConfirmed(),'1');
  const roster = await saved(await f.accounts.rep.request(f.owner+'/'+id));
  assert.equal(roster.bookings.length,5);
  assert.equal(roster.activities[0].remaining,0);
  assert.equal(roster.bookings.find(row=>row.booking.id===queue.c.id).booking.status,'OfferExpired');
  const participant = race.some(response=>response.ok) ? 'd' : 'e';
  if (participant === 'e') assert.equal((await saved(await f.respond('e',id,queue.e.id,'accept'))).status,'Confirmed');
  assert.equal((await f.mine(participant))[0].booking.status,'Confirmed');
  assert.equal((await f.respond(participant,id,queue[participant].id,'accept')).status,409);
  const notices = (await saved(await f.accounts.c.request(outdoorApi+'/mine'))).notices;
  assert.ok(notices.some(row=>row.bookingId===queue.c.id && row.templateCode==='OutdoorActivity.Offered'));
  assert.ok(notices.some(row=>row.bookingId===queue.c.id && row.templateCode==='OutdoorActivity.OfferExpired'));
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.AuditEvent a JOIN provider.ExperienceBooking b ON a.ResourceId=b.Id
    WHERE b.PublicId='${queue.c.id}' AND a.ResourceKind='provider.ExperienceBooking' AND a.Action IN ('Queued','Offered','OfferExpired')`),'3');

  const version = roster.activities[0].version;
  const closing = await Promise.all([
    f.send('rep',f.owner+'/'+id+'/cancel',{version,reason:'The venue is closed.'}),
    f.book('a',id,{joinWaitingList:true})
  ]);
  assert.equal(closing[0].status,200);
  assert.equal(await heldOrConfirmed(),'0');
  assert.equal((await f.book('b',id)).status,409);
  assert.equal((await f.accounts.other.request(outdoorApi+'/discover/'+id)).status,404);
  assert.ok((await f.mine('d')).some(row=>row.activityId===id));
  assert.equal(await sql(`SELECT COUNT(*) FROM session.Attendance a JOIN provider.ExperienceBooking b ON a.BookingId=b.Id
    JOIN provider.Experience e ON b.ExperienceId=e.Id WHERE e.PublicId='${id}'`),'0');
  assert.equal(await sql(`SELECT COUNT(*) FROM session.Completion a JOIN provider.ExperienceBooking b ON a.BookingId=b.Id
    JOIN provider.Experience e ON b.ExperienceId=e.Id WHERE e.PublicId='${id}'`),'0');
  assert.equal(await sql(`SELECT COUNT(*) FROM partnership.PartnershipLink p JOIN provider.Experience e ON p.ExperienceId=e.Id
    WHERE e.PublicId='${id}'`),'0');
});

test('Outdoor Activities reuse the seven-stage builder and sync live booking and offer actions across browsers', async () => {
  const f = await outdoorFixture('outdoor-browser',['reader','waiter']);
  await Promise.all([finishSetup(f.accounts.reader),finishSetup(f.accounts.waiter)]);
  const browser = await chromium.launch({headless:true});
  const errors = [];
  async function page(name,width) {
    const context = await browser.newContext({viewport:{width,height:850},reducedMotion:'reduce'});
    await context.addCookies([{name:'DeepSproutAuth',
      value:f.accounts[name].authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const tab = await context.newPage();
    tab.on('pageerror',error=>errors.push(error.message));
    tab.setDefaultTimeout(12000);
    return tab;
  }
  try {
    const rep = await page('rep',1240), reader = await page('reader',390), waiter = await page('waiter',1100);
    const title = 'Browser Outdoor Trail';
    const institution = 'institution='+f.north;
    const workspace = origin+'/workspaces?partner=live#/';
    await rep.goto(workspace+'organization/activities?'+institution);
    await rep.getByRole('link',{name:'Create Outdoor Activity',exact:true}).first().click();
    const form = rep.locator('[data-form=builder]');
    const fill = (name,value) => form.locator('[name="'+name+'"]').fill(value);
    const next = () => form.getByRole('button',{name:'Continue',exact:true}).click();
    await fill('title',title);
    await fill('description','A guided walk through the woodland.');
    await fill('objective','Explore the woodland in a small group.');
    await next();
    await form.getByRole('heading',{name:'Location & logistics'}).waitFor();
    const id = rep.url().match(/activities\/([0-9a-f-]{36})/)[1];
    await rep.reload();
    await form.getByRole('heading',{name:'Location & logistics'}).waitFor();
    await fill('venue','Forest entrance');
    await fill('address','North gate');
    await next();
    await fill('eligibility','Participants should be comfortable walking.');
    await fill('safety','Bring water and stay with the group.');
    await fill('contact','Institution outdoor desk');
    await next();
    await fill('capacity','1');
    await next();
    await next();
    await fill('completion','Attend the woodland walk.');
    await next();
    await form.locator('[name=organizerResponsibilityConfirmed]').check();
    await form.getByRole('button',{name:'Publish to Explore'}).click();
    await rep.getByRole('link',{name:'View in Explore'}).waitFor();

    async function view(tab) {
      await tab.goto(origin+explorePage+'#experience='+id);
      const sheet = tab.locator('#ex-sheet');
      await sheet.getByRole('heading',{name:title}).waitFor();
      assert.match(await sheet.innerText(),/Organized by outdoor-browser North/);
      return sheet;
    }
    async function submit(sheet,name) {
      await sheet.locator('[name=eligibility]').check();
      await sheet.locator('[name=consent]').check();
      await sheet.getByRole('button',{name,exact:true}).click();
    }
    const detail = await view(reader);
    await submit(detail,'Confirm booking');
    await detail.getByRole('button',{name:'Cancel booking',exact:true}).waitFor();
    const bookingId = await detail.locator('[data-activity-booking]').getAttribute('data-activity-booking');
    const waiting = await view(waiter);
    await submit(waiting,'Join waiting list');
    await waiting.getByRole('button',{name:'Leave waiting list'}).waitFor();
    await rep.goto(workspace+'organization/activities/'+id+'?tab=bookings&'+institution);
    await rep.getByRole('cell',{name:'outdoor-browser-reader '+bookingId}).waitFor();
    await detail.getByRole('button',{name:'Cancel booking',exact:true}).click();
    await detail.getByText('Cancelled',{exact:true}).first().waitFor();
    await waiter.reload();
    await waiting.getByRole('button',{name:'Accept seat offer'}).click();
    await waiting.getByRole('button',{name:'Cancel booking',exact:true}).waitFor();
    const acceptedId = await waiting.locator('[data-activity-booking]').getAttribute('data-activity-booking');
    await waiting.getByRole('button',{name:'Close',exact:true}).click();
    const mine = waiter.locator('#my-bookings');
    await mine.getByText('Booking notices',{exact:true}).click();
    await mine.getByRole('listitem').filter({hasText:'Seat offered'}).getByRole('button',{name:'Open booking'}).click();
    await waiting.locator('[data-activity-booking="'+acceptedId+'"]').waitFor();
    assert.equal(await waiting.getByRole('button',{name:'Accept seat offer'}).count(),0);
    await rep.reload();
    await rep.getByRole('cell',{name:'outdoor-browser-waiter '+acceptedId}).waitFor();
    assert.match(await rep.getByRole('row').filter({hasText:acceptedId}).innerText(),/Confirmed/);

    const returned = session();
    await returned.signIn('outdoor-browser-waiter',false);
    const history = (await saved(await returned.request(outdoorApi+'/mine'))).bookings;
    assert.equal(history.find(row=>row.activityId===id).booking.id,acceptedId);
    assert.equal(history.find(row=>row.activityId===id).booking.status,'Confirmed');
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

function initiativeDraft(title) {
  const start=futureDate(7), end=futureDate(12);
  return {title,topic:'Digital literacy',objective:'Build independent study skills.',summary:'Practice planning a focused week.',
    description:'A short project for students.',audience:'Secondary school students',minAge:14,maxAge:18,
    requirements:'Bring a notebook',consent:'Agree to respectful participation.',deliveryMode:'Online',
    platform:'Google Meet',timezone:'Europe/London',capacity:30,start,end,registrationOpen:futureDate(2),
    registrationClose:start,policies:{completion:'Attend the workshop.',waitlist:true,offerHours:24},
    components:[{id:'session-one',type:'Session',title:'Study session',format:'Online',date:start,time:'16:00',
      endTime:'17:00',planned:true,meeting:'https://meet.google.com/qaz-wsxe-dcr'}]};
}

test('Initiative drafts, tenant authorization, versioned publication and lifecycle use V5 SQL', async () => {
  const rep=session(), other=session(), individual=session(), fresh=session();
  await rep.signIn('initiative-sql-rep');
  await other.signIn('initiative-sql-other');
  await individual.signIn('initiative-sql-individual');
  const {north,pending,rejected,south}=await seedInitiativeOwners('initiative-sql');
  const [token,otherToken,individualToken]=await Promise.all([rep,other,individual].map(communityToken));
  const id=randomUUID(), path=ownerApi+'/'+id;
  const draft=initiativeDraft('Study habits in practice');
  const write=(owner,csrf,organization,input,record=id)=>command(owner,csrf,ownerApi+'/'+record+'/draft?institution='+organization,input,'PUT');
  const input={draft,stage:3};
  const pendingWrite=await write(rep,token,pending,input);
  assert.equal(pendingWrite.status,404,await pendingWrite.text());
  assert.equal((await write(rep,token,rejected,input)).status,404);
  assert.equal((await write(individual,individualToken,north,input)).status,404);
  const saves=await Promise.all([1,2].map(()=>write(rep,token,north,input).then(saved)));
  const first=saves[0];
  assert.equal(first.id,id);
  assert.equal(saves[1].version,first.version);
  assert.equal(first.stage,3);
  assert.equal((await individual.request(exploreApi+'/'+id)).status,404);
  assert.ok(!(await saved(await individual.request(exploreApi))).some(row=>row.id===id));
  assert.equal((await other.request(path)).status,404);
  assert.equal((await write(other,otherToken,south,{...input,version:first.version})).status,404);
  assert.equal((await command(other,otherToken,path+'/publish',{version:first.version})).status,404);
  const incomplete=await saved(await write(rep,token,north,{draft:{title:draft.title},stage:0,version:first.version}));
  assert.equal((await command(rep,token,path+'/publish',{version:incomplete.version})).status,400);
  assert.equal((await write(rep,token,north,{draft,stage:3,version:first.version})).status,409);
  const updated=await saved(await write(rep,token,north,{draft,stage:5,version:incomplete.version}));
  await fresh.signIn('initiative-sql-rep',false);
  const reopened=await saved(await fresh.request(path));
  assert.equal(reopened.initiative.stage,5);
  assert.equal(reopened.initiative.draft.components[0].meeting,'https://meet.google.com/qaz-wsxe-dcr');
  assert.ok((await saved(await fresh.request(ownerApi+'?institution='+north))).some(row=>row.id===id));
  for (const status of ['Applied','Closed','Suspended']) {
    await sql(`UPDATE org.Organization SET Status='${status}' WHERE Name='initiative-sql North'`);
    assert.equal((await command(rep,token,path+'/publish',{version:updated.version})).status,404);
  }
  await sql("UPDATE org.Organization SET Status='Verified' WHERE Name='initiative-sql North'");
  const published=await saved(await command(rep,token,path+'/publish',{version:updated.version}));
  assert.equal(published.revision,1);
  assert.equal((await saved(await command(rep,token,path+'/publish',{version:updated.version}))).version,published.version);
  assert.equal((await write(rep,token,north,{draft,stage:5,version:published.version})).status,409);
  const publicDetail=await saved(await individual.request(exploreApi+'/'+id));
  assert.equal(publicDetail.id,published.id);
  assert.equal(publicDetail.organizer,published.organizer);
  assert.equal(publicDetail.start,draft.start);
  assert.equal(publicDetail.end,draft.end);
  assert.equal(publicDetail.registrationClose,draft.registrationClose);
  assert.equal(publicDetail.registration,'Upcoming');
  assert.equal(publicDetail.components.length,0);
  assert.doesNotMatch(JSON.stringify(publicDetail),/meet\.google\.com/);
  await sql(`UPDATE institution.Initiative SET Status='Suspended' WHERE PublicId='${id}'`);
  assert.equal((await individual.request(exploreApi+'/'+id)).status,404);
  assert.ok(!(await saved(await individual.request(exploreApi))).some(row=>row.id===id));
  await sql(`UPDATE institution.Initiative SET Status='Published' WHERE PublicId='${id}'`);
  const restored=(await saved(await rep.request(path))).initiative;
  const revised=await saved(await command(rep,token,path+'/revise',{version:restored.version,
    reason:'Better description for the cohort.',draft:{...draft,summary:'Updated wording.'}}));
  assert.equal(revised.revision,2);
  assert.equal((await saved(await fresh.request(path+'?revision=1'))).initiative.draft.summary,draft.summary);
  assert.equal((await saved(await individual.request(exploreApi+'/'+id))).summary,'Updated wording.');
  assert.equal((await command(rep,token,path+'/status/Suspended',{version:revised.version})).status,409);
  const closed=await saved(await command(rep,token,path+'/status/RegistrationClosed',{version:revised.version}));
  assert.equal((await saved(await individual.request(exploreApi+'/'+id))).registration,'Closed');
  const open=await saved(await command(rep,token,path+'/status/Published',{version:closed.version}));
  const cancelled=await saved(await command(rep,token,path+'/status/Cancelled',{version:open.version,reason:'School schedule changed.'}));
  assert.equal((await individual.request(exploreApi+'/'+id)).status,404);
  await sql(`INSERT institution.InitiativeApplication
      (InitiativeId,PersonId,AttemptNo,TermsRevisionId,Status,SubmittedAtUtc,ConsentAtUtc)
    SELECT i.Id,p.Id,1,r.Id,'Withdrawn',SYSUTCDATETIME(),SYSUTCDATETIME()
    FROM institution.Initiative i JOIN institution.InitiativeRevision r ON r.InitiativeId=i.Id AND r.RevisionNo=1
    CROSS JOIN iam.Person p WHERE i.PublicId='${id}' AND p.NormalizedEmail='INITIATIVE-SQL-INDIVIDUAL@EXAMPLE.TEST'`);
  const historical=await saved(await individual.request(exploreApi+'/'+id));
  assert.equal(historical.historical,true);
  assert.equal(historical.revisionNo,1);
  assert.equal(historical.summary,draft.summary);
  assert.equal((await other.request(exploreApi+'/'+id)).status,404);
  assert.equal((await command(rep,token,path+'/status/Published',{version:cancelled.version})).status,409);
  const history=await saved(await fresh.request(path));
  assert.deepEqual(history.versions.map(row=>row.revisionNo),[2,1]);
  assert.deepEqual(history.history.map(row=>row.action),
    ['Cancelled','RegistrationReopened','RegistrationClosed','TermsUpdate','Published','DraftSaved','DraftSaved','DraftCreated']);
  assert.equal(history.history[0].actor,'initiative-sql-rep');
  await sql("UPDATE org.OrganizationMember SET Status='Revoked',RevokedAtUtc=SYSUTCDATETIME() WHERE OrganizationId=(SELECT Id FROM org.Organization WHERE Name='initiative-sql North')");
  assert.equal((await command(rep,token,path+'/status/Archived',{version:cancelled.version})).status,404);
});

test('Initiative builder resumes in SQL and separate regular Explore browser shows the published ID', async () => {
  const browser=await chromium.launch({headless:true});
  try {
    const rep=await browser.newContext({reducedMotion:'reduce'}), member=await browser.newContext({reducedMotion:'reduce'});
    await registerBrowser(rep,'Initiative Browser Rep','initiative-browser-rep@example.test');
    await registerBrowser(member,'Initiative Browser Member','initiative-browser-member@example.test');
    const {north}=await seedInitiativeOwners('initiative-browser');
    const scope='institution='+north;
    const workspace='/workspaces?partner=live#/';
    const owner=await rep.newPage(), discover=await member.newPage();
    owner.setDefaultTimeout(12000);
    discover.setDefaultTimeout(12000);
    await owner.goto(origin+workspace+'organization/dashboard?'+scope);
    await owner.getByRole('link',{name:'Create new',exact:true}).click();
    await owner.locator('.cr-mode').filter({has:owner.locator('[name=create-mode][value=Online]')}).click();
    await owner.getByRole('button',{name:'Start the initiative builder'}).click();
    const fields=initiativeDraft('Browser SQL Initiative');
    const form=owner.locator('[data-form=builder]');
    const advance=async heading=>{
      await form.getByRole('button',{name:'Continue',exact:true}).click();
      await form.getByRole('heading',{name:heading,exact:true,level:2}).waitFor();
    };
    for (const name of ['title','objective','summary','start','end']) await form.locator('[name='+name+']').fill(fields[name]);
    await advance('Audience, mode & capacity');
    const id=new URL(owner.url()).hash.match(/initiatives\/([0-9a-f-]{36})\/edit/)[1];
    await owner.reload();
    await form.getByRole('heading',{name:'Audience, mode & capacity'}).waitFor();
    await discover.goto(origin+explorePage);
    await discover.locator('#ex-count').filter({hasText:/listing/}).waitFor();
    assert.equal(await discover.locator('[data-open="'+id+'"]').count(),0);
    await form.locator('[name=audience]').fill(fields.audience);
    await form.getByLabel('When should participants receive the meeting link?',{exact:true}).waitFor();
    await advance('Initiative components');
    await form.locator('[data-type=Session]').click();
    const sessionCard = form.locator('.builder-component-card').filter({hasText:'New Session'});
    await sessionCard.getByRole('button',{name:'Add info'}).click();
    await sessionCard.locator('[name=title-0]').fill('Built from the Initiative');
    await sessionCard.locator('[name=date-0]').fill(futureDate(9));
    await sessionCard.locator('[name=time-0]').fill('15:00');
    await sessionCard.locator('[name=endTime-0]').fill('16:00');
    const card = form.locator('.builder-component-card').first();
    await card.getByText('Create an external meeting',{exact:true}).click();
    await owner.context().route('https://meet.google.com/',route=>route.fulfill({body:'Provider tab'}));
    const popup = owner.waitForEvent('popup');
    await card.getByRole('link',{name:'Google Meet (new tab)',exact:true}).click();
    await (await popup).close();
    await card.getByLabel('Meeting Invitation Link').fill('https://meet.google.com/qaz-wsxe-dcr');
    await card.getByRole('radio',{name:/Representative/}).check();
    await card.getByRole('button',{name:'Hide info'}).click();
    await card.getByRole('button',{name:'Add info'}).click();
    assert.equal(await card.locator('[name=date-0]').inputValue(),futureDate(9));
    assert.equal(await card.getByLabel('Meeting Invitation Link').inputValue(),'https://meet.google.com/qaz-wsxe-dcr');
    await card.locator('[name=ready-0]').check();
    await form.getByRole('button',{name:/Structured Group Activity/}).click();
    await form.locator('.builder-component-card').filter({hasText:'New Structured Group Activity'}).waitFor();
    await advance('Staff & groups');
    await advance('Policies & participation rules');
    await form.locator('[name=completion]').fill(fields.policies.completion);
    await advance('Preview & publish');
    await form.getByRole('button',{name:'Preview',exact:true}).click();
    await owner.getByRole('dialog').getByText('Browser SQL Initiative',{exact:true}).first().waitFor();
    await owner.getByRole('dialog').getByRole('button',{name:'Close preview'}).click();
    await owner.locator('#workspace-dialog').waitFor({state:'hidden'});
    assert.equal(await form.locator('.builder-blockers').count(),0,await form.innerText());
    await form.getByRole('button',{name:'Publish',exact:true}).click();
    const explore=owner.getByRole('link',{name:'Open in Explore'});
    await explore.waitFor();
    assert.match(await explore.getAttribute('href'),new RegExp(id+'$'));
    await discover.reload();
    await discover.locator('[data-kind=initiative].ex-chip').click();
    await discover.locator('#ex-search').fill(fields.title);
    const listing=discover.locator('.ex-card[data-id="'+id+'"]');
    await listing.getByText('Organized by initiative-browser North').waitFor();
    await listing.getByRole('button',{name:'View '+fields.title}).click();
    await discover.locator('[data-sql-initiative="'+id+'"]').getByText(fields.objective).waitFor();
    await discover.locator('[data-sql-initiative="'+id+'"]').getByText('Built from the Initiative',{exact:true}).waitFor();
    await discover.getByRole('dialog').getByRole('button',{name:'Apply to join'}).waitFor();
    await discover.reload();
    await discover.locator('[data-sql-initiative="'+id+'"]').waitFor();
    await discover.route('**'+exploreApi,route=>route.fulfill({status:503}));
    await discover.goto(origin+explorePage);
    await discover.locator('#ex-initiative-error').filter({hasText:'Live Initiatives could not be loaded.'}).waitFor();
    assert.equal(await discover.locator('.ex-card[data-id="'+id+'"]').count(),0);
  } finally { await browser.close(); }
});

const admissionsApi = '/api/initiative-applications';
const applyPath = id => admissionsApi+'/'+id+'/apply';
const applicantPath = id => admissionsApi+'/mine/'+id;
const admissionPath = (initiative,application) => admissionsApi+'/owned/'+initiative+(application ? '/'+application : '');
const applicationInput = extra => ({requestId:randomUUID(),revision:1,age:16,mode:'Online',
  consent:true,meetsRequirements:true,motivation:'I want to build study habits.',...extra});

async function admissionDraft(rep, token, institution, title, changes = {}, publish = true) {
  const id = randomUUID();
  const draft = {...initiativeDraft(title),registrationOpen:futureDate(-1),...changes};
  const record = await saved(await command(rep,token,ownerApi+'/'+id+'/draft?institution='+institution,{draft,stage:5},'PUT'));
  if (publish) await saved(await command(rep,token,ownerApi+'/'+id+'/publish',{version:record.version}));
  return id;
}

test('Initiative application ownership, validation, retained history and live Representative authority', async () => {
  const prefix = 'admission-rules';
  const rep = session(), otherRep = session(), member = session(), stranger = session();
  await rep.signIn(prefix+'-rep');
  await otherRep.signIn(prefix+'-other');
  await member.signIn(prefix+'-member');
  await stranger.signIn(prefix+'-stranger');
  const {north,south} = await seedInitiativeOwners(prefix);
  const [repToken,otherToken,token,strangerToken] = await Promise.all([rep,otherRep,member,stranger].map(communityToken));
  const id = await admissionDraft(rep,repToken,north,'Admission rules');
  const draft = await admissionDraft(rep,repToken,north,'Unpublished admission',{},false);
  const suspended = await admissionDraft(rep,repToken,north,'Suspended admission');
  const cancelled = await admissionDraft(rep,repToken,north,'Cancelled admission');
  const upcoming = await admissionDraft(rep,repToken,north,'Future applications',{registrationOpen:futureDate(2)});
  // Publication refuses an application window that has already closed; a window that closes after
  // publication is staged by moving the published terms into the past.
  const closedDraft = await admissionDraft(rep,repToken,north,'Closed before publication',
    {registrationOpen:futureDate(-4),registrationClose:futureDate(-2)},false);
  const closedRecord = await saved(await rep.request(ownerApi+'/'+closedDraft));
  assert.equal((await command(rep,repToken,ownerApi+'/'+closedDraft+'/publish',{version:closedRecord.initiative.version})).status,400);
  const expired = await admissionDraft(rep,repToken,north,'Past application window');
  await sql(`UPDATE institution.InitiativeRevision SET ApplicationOpensAtUtc=DATEADD(day,-4,SYSUTCDATETIME()),
    ApplicationClosesAtUtc=DATEADD(day,-2,SYSUTCDATETIME()) WHERE Id=(SELECT CurrentRevisionId FROM institution.Initiative WHERE PublicId='${expired}')`);
  const southId = await admissionDraft(otherRep,otherToken,south,'Other Institution admission');
  await sql(`UPDATE institution.Initiative SET Status='Suspended' WHERE PublicId='${suspended}';
    UPDATE institution.Initiative SET Status='Cancelled',CancelledAtUtc=SYSUTCDATETIME(),CancellationReason='Test fixture' WHERE PublicId='${cancelled}';`);

  assert.equal((await session().request(admissionsApi+'/mine')).status,401);
  assert.equal((await member.request(applyPath(id),{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(applicationInput())})).status,400);
  for (const unavailable of [draft,suspended,cancelled,upcoming,expired])
    assert.equal((await command(member,token,applyPath(unavailable),applicationInput())).status,409);
  for (const invalid of [{age:13},{age:19},{consent:false},{meetsRequirements:false},{mode:'InPerson'}])
    assert.equal((await command(member,token,applyPath(id),applicationInput(invalid))).status,400);
  assert.equal((await command(member,token,applyPath(id),applicationInput({revision:10}))).status,409);

  const initial = applicationInput({personId:1});
  const retry = await Promise.all([command(member,token,applyPath(id),initial),command(member,token,applyPath(id),initial)]);
  const [first,second] = await Promise.all(retry.map(saved));
  assert.deepEqual(first,second);
  assert.equal(first.status,'Pending');
  assert.equal((await command(member,token,applyPath(id),applicationInput())).status,409);
  assert.equal((await saved(await member.request(admissionsApi+'/mine?initiative='+id))).length,1);
  assert.equal((await saved(await stranger.request(admissionsApi+'/mine'))).length,0);
  assert.equal((await stranger.request(applicantPath(first.id))).status,404);
  const withdraw = (account,csrf,application) => command(account,csrf,admissionsApi+'/mine/'+id+'/'+application+'/withdraw',{});
  assert.equal((await withdraw(stranger,strangerToken,first.id)).status,404);
  assert.equal((await otherRep.request(admissionPath(id))).status,404);
  assert.equal((await otherRep.request(admissionPath(id,first.id))).status,404);
  assert.equal((await otherRep.request(admissionPath(southId,first.id))).status,404);
  const decide = (application,kind,reason,account=rep,csrf=repToken) =>
    command(account,csrf,admissionPath(id,application.id)+'/'+kind,{version:application.version,reason});
  assert.equal((await decide(first,'approve','',stranger,strangerToken)).status,404);
  assert.equal((await decide(first,'approve','',member,token)).status,404);
  assert.equal((await decide(first,'approve','',otherRep,otherToken)).status,404);
  assert.equal((await decide(first,'reject','  ')).status,400);

  const owned = await saved(await rep.request(admissionPath(id)+'?status=Pending'));
  assert.equal(owned[0].applicantName,prefix+'-member');
  assert.equal(owned[0].application.id,first.id);
  assert.equal((await saved(await rep.request(admissionPath(id)+'?status=Accepted'))).length,0);
  const detail = await saved(await rep.request(admissionPath(id,first.id)));
  assert.deepEqual(Object.keys(detail).sort(),['answers','applicantName','application','consent','consentAtUtc','history','needsAcknowledgment','revisionNo']);
  assert.equal(detail.answers.age,16);
  assert.equal(detail.answers.motivation,initial.motivation);
  assert.equal(detail.revisionNo,1);
  assert.deepEqual(detail.history.map(row=>[row.actor,row.afterStatus]),[[prefix+'-member','Pending']]);
  await sql(`UPDATE iam.Person SET Status='Suspended' WHERE NormalizedEmail=UPPER('${prefix}-rep@example.test');`);
  assert.equal((await decide(first,'approve')).status,401);
  await sql(`UPDATE iam.Person SET Status='Active' WHERE NormalizedEmail=UPPER('${prefix}-rep@example.test');`);
  const rejected = await saved(await decide(first,'reject','Eligibility could not be confirmed.'));
  assert.equal(rejected.status,'Rejected');
  assert.equal((await decide(first,'approve')).status,409);
  const blocked = await saved(await decide(rejected,'block','Withdrawn permission to reapply.'));
  assert.equal(blocked.status,'Blocked');
  assert.equal((await command(member,token,applyPath(id),applicationInput())).status,409);
  const fresh = session();
  await fresh.signIn(prefix+'-member',false);
  const history = await saved(await fresh.request(applicantPath(first.id)));
  assert.deepEqual(history.history.map(row=>row.afterStatus),['Pending','Rejected','Blocked']);
  assert.equal(history.history[1].reason,'Eligibility could not be confirmed.');
  assert.equal(history.history[1].actorCapacity,'Representative');
  assert.equal(history.application.status,'Blocked');

  const withdrawId = await admissionDraft(rep,repToken,north,'Withdrawal rules');
  const withdrawInput = applicationInput();
  const withdrawal = await saved(await command(member,token,applyPath(withdrawId),withdrawInput));
  const withdrawUrl = admissionsApi+'/mine/'+withdrawId+'/'+withdrawal.id+'/withdraw';
  assert.equal((await saved(await command(member,token,withdrawUrl,{}))).status,'Withdrawn');
  assert.equal((await saved(await command(member,token,withdrawUrl,{}))).status,'Withdrawn');
  assert.equal((await saved(await command(member,token,applyPath(withdrawId),withdrawInput))).id,withdrawal.id);
  const again = await saved(await command(member,token,applyPath(withdrawId),applicationInput()));
  assert.notEqual(again.id,withdrawal.id);
  assert.equal((await saved(await fresh.request(applicantPath(again.id)))).application.attemptNo,2);
  // The withdrawal cutoff protects admitted seats; a pending application can still be withdrawn (Phase 2 test).
  await saved(await command(rep,repToken,admissionPath(withdrawId,again.id)+'/approve',{version:again.version}));
  await sql(`UPDATE institution.InitiativeApplication SET WithdrawalCutoffAtUtc=SYSUTCDATETIME() WHERE PublicId='${again.id}';`);
  assert.equal((await command(member,token,admissionsApi+'/mine/'+withdrawId+'/'+again.id+'/withdraw',{})).status,409);

  const self = await saved(await command(rep,repToken,applyPath(id),applicationInput()));
  assert.equal((await decide(self,'approve')).status,403);
  const grant = "WHERE OrganizationId=(SELECT Id FROM org.Organization WHERE Name='admission-rules North')";
  await sql("UPDATE org.OrganizationMember SET Status='Revoked',RevokedAtUtc=SYSUTCDATETIME() "+grant);
  assert.equal((await rep.request(admissionPath(id,first.id))).status,404);
  assert.equal((await decide(blocked,'restore','Revoked authority')).status,404);
});

test('Concurrent approval allows the 135th seat and queues the next while suspension retains a seat', async () => {
  const prefix = 'admission-capacity';
  const rep = session(), first = session(), second = session();
  await rep.signIn(prefix+'-rep');
  await first.signIn(prefix+'-first');
  await second.signIn(prefix+'-second');
  const {north} = await seedInitiativeOwners(prefix);
  const [repToken,firstToken,secondToken] = await Promise.all([rep,first,second].map(communityToken));
  const id = await admissionDraft(rep,repToken,north,'Capacity 135',{capacity:135});
  const independent = await admissionDraft(rep,repToken,north,'Independent capacity',{capacity:1,
    policies:{completion:'Attend the workshop.',waitlist:false}});
  await sql(`DECLARE @initiative bigint=(SELECT Id FROM institution.Initiative WHERE PublicId='${id}');
    DECLARE @terms bigint=(SELECT CurrentRevisionId FROM institution.Initiative WHERE Id=@initiative);
    DECLARE @people TABLE(Id bigint);
    INSERT iam.Person(DisplayName,Status,IndividualEnabledAtUtc) OUTPUT inserted.Id INTO @people
      SELECT TOP (134) 'Seat fixture '+CONVERT(varchar(10),ROW_NUMBER() OVER (ORDER BY a.object_id,b.object_id)),'Active',SYSUTCDATETIME()
      FROM sys.objects a CROSS JOIN sys.objects b;
    INSERT institution.InitiativeApplication(InitiativeId,PersonId,AttemptNo,TermsRevisionId,ParticipationMode,Status,SubmittedAtUtc,ConsentAtUtc,AcceptedAtUtc)
      SELECT @initiative,Id,1,@terms,'Online','Accepted',SYSUTCDATETIME(),SYSUTCDATETIME(),SYSUTCDATETIME() FROM @people;`);
  const a = await saved(await command(first,firstToken,applyPath(id),applicationInput()));
  const b = await saved(await command(second,secondToken,applyPath(id),applicationInput()));
  const decide = (initiative,application,kind='approve',reason) => command(rep,repToken,
    admissionPath(initiative,application.id)+'/'+kind,{version:application.version,reason});
  const outcomes = await Promise.all((await Promise.all([decide(id,a),decide(id,b)])).map(saved));
  const winner = outcomes.find(item=>item.status==='Accepted');
  const waiting = outcomes.find(item=>item.status==='Queued');
  assert.ok(winner && waiting,JSON.stringify(outcomes));
  assert.equal((await decide(id,winner)).status,409);
  assert.equal((await saved(await rep.request(admissionPath(id)+'?status=Accepted'))).length,135);
  assert.equal((await saved(await rep.request(admissionPath(id)+'?status=Queued'))).length,1);
  const counts = await saved(await rep.request(ownerApi+'/'+id));
  assert.deepEqual([counts.initiative.accepted,counts.initiative.suspended,counts.initiative.pending,counts.initiative.queued],[135,0,0,1]);
  const suspension = await saved(await decide(id,winner,'suspend','Temporary suspension'));
  assert.equal(suspension.status,'Suspended');
  assert.deepEqual(await saved(await decide(id,waiting)),waiting);
  const ownSeats = await saved(await first.request(exploreApi+'/'+id));
  assert.equal(ownSeats.seatsLeft,0);
  const suspendedCounts = (await saved(await rep.request(ownerApi+'/'+id))).initiative;
  assert.deepEqual([suspendedCounts.accepted,suspendedCounts.suspended],[134,1]);

  const winnerAccount = winner.id === a.id ? first : second;
  const winnerToken = winner.id === a.id ? firstToken : secondToken;
  const waitingAccount = waiting.id === a.id ? first : second;
  const waitingToken = waiting.id === a.id ? firstToken : secondToken;
  const winnerSecond = await saved(await command(winnerAccount,winnerToken,applyPath(independent),applicationInput()));
  assert.equal((await decide(independent,winnerSecond)).status,409,'V5 allows one accepted or suspended Initiative per person');
  const independentPending = await saved(await command(waitingAccount,waitingToken,applyPath(independent),applicationInput()));
  assert.equal((await saved(await decide(independent,independentPending))).status,'Accepted','capacity applies per Initiative');
  assert.equal((await decide(id,waiting)).status,409);
  const independentRemoved = await saved(await decide(independent,{...independentPending,
    version:(await saved(await rep.request(admissionPath(independent,independentPending.id)))).application.version},'remove','Release test seat'));
  assert.equal(independentRemoved.status,'Removed');

  const restored = await saved(await decide(id,suspension,'restore','Suspension ended'));
  assert.equal(restored.status,'Accepted');
  assert.equal((await decide(id,suspension,'restore','Retry')).status,409);
  const removed = await saved(await decide(id,restored,'remove','Participation ended'));
  assert.equal(removed.status,'Removed');
  // The released seat is offered to the first queued applicant; the live offer holds it until accepted.
  assert.equal((await saved(await waitingAccount.request(applicantPath(waiting.id)))).application.status,'Offered');
  assert.equal((await saved(await waitingAccount.request(exploreApi+'/'+id))).seatsLeft,0);
  assert.equal((await saved(await command(waitingAccount,waitingToken,admissionsApi+'/mine/'+id+'/'+waiting.id+'/offer/accept',{}))).status,'Accepted');
  assert.equal((await saved(await waitingAccount.request(applicantPath(waiting.id)))).application.status,'Accepted');
  const sqlCounts = await sql(`SELECT CONCAT(COUNT(*),':',SUM(CASE WHEN a.Status IN ('Accepted','Suspended') THEN 1 ELSE 0 END))
    FROM institution.InitiativeApplication a JOIN institution.Initiative i ON i.Id=a.InitiativeId WHERE i.PublicId='${id}';`);
  assert.equal(sqlCounts,'136:135');
  assert.equal(await sql(`SELECT COUNT(*) FROM coach.GroupMembership g JOIN institution.InitiativeApplication a ON a.Id=g.ApplicationId
    JOIN institution.Initiative i ON i.Id=a.InitiativeId WHERE i.PublicId='${id}';`),'0');
});

test('Regular Explore and Institution Applications agree after refresh and separate login', async () => {
  const prefix = 'admission-browser';
  const rep = session();
  await rep.signIn(prefix+'-rep');
  const {north} = await seedInitiativeOwners(prefix);
  const id = await admissionDraft(rep,await communityToken(rep),north,'Shared application record');
  const browser = await chromium.launch({headless:true});
  try {
    const applicantContext = await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
    const repContext = await browser.newContext({reducedMotion:'reduce'});
    await registerBrowser(applicantContext,'Admission Browser Individual',prefix+'-person@example.test');
    await repContext.addCookies([{name:'DeepSproutAuth',value:rep.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const [member,owner] = await Promise.all([applicantContext.newPage(),repContext.newPage()]);
    const pageErrors = [];
    for (const page of [member,owner]) {
      page.setDefaultTimeout(10000);
      page.on('pageerror',error=>pageErrors.push(error.message));
    }
    await member.goto(origin+explorePage+'#initiative='+id);
    const sheet = member.getByRole('dialog');
    await sheet.getByRole('button',{name:'Apply to initiative'}).click();
    await sheet.getByLabel('Your age').fill('16');
    await sheet.getByLabel('Why would you like to join? (optional)').fill('Joining from the regular Explore form.');
    await sheet.getByLabel('I meet the published eligibility requirements.',{exact:false}).check();
    await sheet.getByText('Agree to respectful participation.',{exact:true}).click();
    await sheet.getByRole('button',{name:'Review',exact:true}).click();
    await sheet.getByRole('button',{name:'Submit application'}).click();
    const confirmation = sheet.getByRole('heading',{name:'Application sent'});
    const submissionError = sheet.locator('#ex-live-error:visible');
    await confirmation.or(submissionError).waitFor();
    assert.equal(await submissionError.count(),0,await submissionError.allTextContents());
    await sheet.getByRole('button',{name:'See My Initiatives'}).click();
    const application = member.locator('#ex-my-initiatives [data-admission]');
    await application.getByText('Pending review',{exact:true}).waitFor();
    const appId = await application.getAttribute('data-admission');

    await owner.goto(origin+'/workspaces?partner=live#/organization/dashboard?institution='+north);
    await owner.getByRole('link',{name:'Applications',exact:true}).first().click();
    const row = owner.getByRole('row').filter({hasText:'Admission Browser Individual'});
    await row.getByRole('button',{name:'Details'}).click();
    await owner.getByRole('dialog').getByText('Joining from the regular Explore form.').waitFor();
    await owner.getByRole('dialog').getByRole('button',{name:'Close dialog'}).click();
    await row.getByRole('button',{name:'Approve',exact:true}).click();
    await owner.getByRole('dialog').getByRole('button',{name:'Approve',exact:true}).click();
    await owner.getByRole('dialog').waitFor({state:'hidden'});
    await owner.reload();
    await row.getByText('Accepted',{exact:true}).waitFor();

    await member.reload();
    await application.getByText('Accepted',{exact:true}).waitFor();
    await application.locator('summary').click();
    await application.getByText('Accepted · Representative',{exact:false}).waitFor();
    assert.equal(await application.getAttribute('data-admission'),appId);
    const fresh = session();
    await fresh.signIn(prefix+'-person',false);
    assert.equal((await saved(await fresh.request(applicantPath(appId)))).application.status,'Accepted');
    await application.getByRole('button',{name:'Withdraw application'}).click();
    await application.getByRole('button',{name:'Yes, withdraw'}).click();
    await application.getByText('Withdrawn',{exact:true}).waitFor();
    await owner.reload();
    await owner.getByRole('link',{name:/Closed & history/}).click();
    await row.getByText('Withdrawn',{exact:true}).waitFor();
    assert.deepEqual(pageErrors,[]);
  } finally { await browser.close(); }
});

const staffApi = '/api/initiative-staff';
const staffOwned = (initiative, id, decision) => staffApi+'/owned/'+initiative+(id ? '/'+id : '')+(decision ? '/'+decision : '');
const staffScope = (role, initiative) => staffApi+'/scope/'+role+'/'+initiative;
const inviteStaff = (account, csrf, initiative, role, email) => command(account,csrf,staffOwned(initiative),{role,email});
const respondToStaff = (account, csrf, initiative, invite, decision='accept') =>
  command(account,csrf,staffApi+'/invitation/'+initiative+'/'+invite.id+'/'+decision,{token:invite.token});
const confirmStaffTestEmail = names => sql(`UPDATE dbo.AspNetUsers SET EmailConfirmed=1
  WHERE NormalizedEmail IN (${names.map(name=>`UPPER('${name}@example.test')`).join(',')});`);

test('Initiative staff invitations enforce tenant scope, verified ownership, history, and live revocation', async () => {
  const prefix = 'staff-rules';
  const [rep,otherRep,coach,recipient,ordinary] = Array.from({length:5},session);
  const names = ['rep','other','coach','recipient','ordinary'].map(name=>prefix+'-'+name);
  await Promise.all([rep,otherRep,coach,recipient,ordinary].map((account,index)=>account.signIn(names[index])));
  await confirmStaffTestEmail([names[2]]);
  const {north,south} = await seedInitiativeOwners(prefix);
  const [repToken,otherToken,coachToken,recipientToken,ordinaryToken] =
    await Promise.all([rep,otherRep,coach,recipient,ordinary].map(communityToken));
  const initiative = await admissionDraft(rep,repToken,north,'Staff authorization');
  const sameTenant = await admissionDraft(rep,repToken,north,'Different Initiative');
  const otherTenant = await admissionDraft(otherRep,otherToken,south,'Foreign Institution');
  const draft = await admissionDraft(rep,repToken,north,'Draft Initiative',{},false);
  const coachEmail = names[2]+'@example.test', recipientEmail = names[3]+'@example.test';
  const noAuth = session();
  assert.equal((await noAuth.request(staffApi+'/mine')).status,401);
  assert.equal((await inviteStaff(ordinary,ordinaryToken,initiative,'Coach',coachEmail)).status,404);
  assert.equal((await inviteStaff(otherRep,otherToken,initiative,'Coach',coachEmail)).status,404);
  assert.equal((await inviteStaff(rep,repToken,randomUUID(),'Coach',coachEmail)).status,404);
  const preparation = await saved(await inviteStaff(rep,repToken,draft,'Coach','preparation-staff@example.test'));
  assert.equal(preparation.emailDelivery,'Queued');
  assert.equal((await rep.request(sessionsFor(draft))).status,404);
  assert.equal((await inviteStaff(rep,repToken,initiative,'Requested',coachEmail)).status,400);
  assert.equal((await inviteStaff(rep,repToken,initiative,'Coach','wrong')).status,400);
  assert.equal((await rep.request(staffOwned(initiative),{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({role:'Coach',email:coachEmail})})).status,400);

  const invitation = await saved(await inviteStaff(rep,repToken,initiative,'Coach',coachEmail.toUpperCase()));
  assert.equal(invitation.status,'Pending');
  assert.match(invitation.token,/^[A-Za-z0-9_-]{43}$/);
  const hash = await sql(`SELECT CONVERT(varchar(64),TokenHash,2) FROM org.StaffAppointment WHERE PublicId='${invitation.id}';`);
  assert.equal(hash.toLowerCase(),createHash('sha256').update(Buffer.from(invitation.token,'base64url')).digest('hex'));
  const pending = await saved(await rep.request(staffOwned(initiative)));
  assert.equal(pending.appointments[0].appointment.id,invitation.id);
  assert.equal(JSON.stringify(pending).includes(invitation.token),false);
  assert.deepEqual((await saved(await coach.request(staffApi+'/mine'))).map(row=>[row.status,row.canOpen]),[['Pending',false]]);
  assert.equal((await coach.request(staffScope('Coach',initiative))).status,404);
  assert.equal((await otherRep.request(staffOwned(initiative,invitation.id))).status,404);
  assert.equal((await rep.request(staffOwned(sameTenant,invitation.id))).status,404);
  assert.equal((await inviteStaff(rep,repToken,initiative,'Coach',coachEmail)).status,409);
  assert.equal((await respondToStaff(ordinary,ordinaryToken,initiative,invitation)).status,403);
  assert.equal((await respondToStaff(coach,coachToken,sameTenant,invitation)).status,404);
  assert.equal((await respondToStaff(coach,coachToken,initiative,{...invitation,token:Buffer.alloc(32,3).toString('base64url')})).status,404);
  const unverified = await saved(await inviteStaff(rep,repToken,initiative,'Supervisor',recipientEmail));
  assert.equal((await respondToStaff(recipient,recipientToken,initiative,unverified)).status,403);
  assert.equal((await recipient.request(staffScope('Supervisor',initiative))).status,404);
  await confirmStaffTestEmail([names[3]]);
  assert.equal((await saved(await respondToStaff(recipient,recipientToken,initiative,unverified,'decline'))).status,'Declined');
  assert.equal((await respondToStaff(recipient,recipientToken,initiative,unverified)).status,409);

  const cancelled = await saved(await inviteStaff(rep,repToken,initiative,'Supervisor',recipientEmail));
  assert.equal((await command(rep,repToken,staffOwned(initiative,cancelled.id,'resend'),{})).status,429);
  assert.equal((await saved(await command(rep,repToken,staffOwned(initiative,cancelled.id,'cancel'),{}))).status,'Cancelled');
  assert.equal((await respondToStaff(recipient,recipientToken,initiative,cancelled)).status,409);
  assert.equal((await command(rep,repToken,staffOwned(initiative,cancelled.id,'resend'),{})).status,409);
  const expired = await saved(await inviteStaff(rep,repToken,initiative,'Supervisor',recipientEmail));
  await sql(`UPDATE org.StaffAppointment SET ExpiresAtUtc=DATEADD(second,-1,SYSUTCDATETIME()) WHERE PublicId='${expired.id}';`);
  const preview = await saved(await respondToStaff(recipient,recipientToken,initiative,expired,'inspect'));
  assert.equal(preview.status,'Expired');
  assert.equal(preview.canRespond,false);
  assert.equal((await respondToStaff(recipient,recipientToken,initiative,expired)).status,409);
  await sql(`UPDATE ops.OutboxMessage SET CreatedAtUtc=DATEADD(minute,-3,SYSUTCDATETIME())
    WHERE DedupKey=CONCAT('staff-invitation:',(SELECT Id FROM org.StaffAppointment WHERE PublicId='${expired.id}'));`);
  assert.equal((await saved(await command(rep,repToken,staffOwned(initiative,expired.id,'resend'),{}))).emailDelivery,'Queued');
  assert.equal((await respondToStaff(recipient,recipientToken,initiative,expired)).status,404);
  assert.equal((await saved(await rep.request(staffOwned(initiative,expired.id)))).appointment.status,'Pending');
  await saved(await command(rep,repToken,staffOwned(initiative,expired.id,'cancel'),{}));
  const replacement = await saved(await inviteStaff(rep,repToken,initiative,'Supervisor',recipientEmail));
  assert.equal(replacement.status,'Pending');
  assert.equal((await saved(await respondToStaff(recipient,recipientToken,initiative,replacement))).status,'Active');
  assert.equal((await saved(await recipient.request(staffScope('Supervisor',initiative)))).initiative.title,'Staff authorization');
  assert.equal((await recipient.request(staffScope('Supervisor',sameTenant))).status,404);
  assert.equal((await recipient.request(staffScope('Supervisor',otherTenant))).status,404);
  assert.equal((await command(recipient,recipientToken,staffOwned(initiative,invitation.id,'cancel'),{})).status,404);

  const person = `(SELECT PersonId FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${coachEmail}'))`;
  const accepted = await saved(await respondToStaff(coach,coachToken,initiative,invitation));
  assert.equal(accepted.status,'Active');
  assert.equal((await respondToStaff(coach,coachToken,initiative,invitation)).status,409);
  assert.equal((await inviteStaff(rep,repToken,initiative,'Coach',coachEmail)).status,409);
  assert.equal(await sql(`SELECT COUNT(*) FROM org.StaffAppointment a JOIN personal.IndividualProfile p ON p.PersonId=a.PersonId
    WHERE a.PublicId='${invitation.id}' AND p.PersonId=${person};`),'1');
  assert.equal(await sql(`SELECT COUNT(*) FROM iam.Person WHERE NormalizedEmail=UPPER('${coachEmail}');`),'1');
  const ownGroup = randomUUID(), otherGroup = randomUUID(), unassigned = randomUUID();
  await sql(`DECLARE @coach bigint=${person}, @grant bigint=(SELECT Id FROM org.StaffAppointment WHERE PublicId='${invitation.id}');
    INSERT coach.OperationalGroup(PublicId,InitiativeId,Name,Status,CoachPersonId,CoachStaffAppointmentId)
    VALUES ('${ownGroup}',(SELECT Id FROM institution.Initiative WHERE PublicId='${initiative}'),'Assigned group','Open',@coach,@grant),
      ('${unassigned}',(SELECT Id FROM institution.Initiative WHERE PublicId='${initiative}'),'Unassigned group','Open',NULL,NULL),
      ('${otherGroup}',(SELECT Id FROM institution.Initiative WHERE PublicId='${sameTenant}'),'Foreign group','Open',NULL,NULL);`);
  const coachScope = await saved(await coach.request(staffScope('Coach',initiative)));
  assert.deepEqual(coachScope.groups.map(row=>row.id),[ownGroup]);
  assert.equal((await saved(await coach.request(staffScope('Coach',initiative)+'/groups/'+ownGroup))).name,'Assigned group');
  assert.equal((await coach.request(staffScope('Coach',initiative)+'/groups/'+unassigned)).status,404);
  assert.equal((await coach.request(staffScope('Coach',initiative)+'/groups/'+otherGroup)).status,404);
  assert.equal((await coach.request(staffScope('Coach',sameTenant))).status,404);
  assert.equal((await coach.request(staffScope('Supervisor',initiative))).status,404);
  assert.equal((await command(coach,coachToken,staffScope('Coach',initiative)+'/groups/'+unassigned,{})).status,405);
  assert.equal((await command(recipient,recipientToken,staffOwned(initiative,invitation.id,'revoke'),{reason:'Out of scope'})).status,404);
  const fresh = session();
  await fresh.signIn(names[2],false);
  assert.equal((await saved(await fresh.request(staffApi+'/mine')))[0].canOpen,true);
  await sql(`UPDATE iam.Person SET Status='Suspended' WHERE Id=${person};`);
  assert.equal((await coach.request(staffScope('Coach',initiative))).status,401);
  await sql(`UPDATE iam.Person SET Status='Active' WHERE Id=${person};`);
  assert.equal((await command(rep,repToken,staffOwned(initiative,invitation.id,'revoke'),{reason:' '})).status,400);
  const revoked = await saved(await command(rep,repToken,staffOwned(initiative,invitation.id,'revoke'),{reason:'Appointment ended.'}));
  assert.equal(revoked.status,'Revoked');
  assert.equal((await coach.request(staffScope('Coach',initiative)+'/groups/'+ownGroup)).status,404);
  assert.equal((await fresh.request(staffScope('Coach',initiative))).status,404);
  assert.equal((await respondToStaff(coach,coachToken,initiative,invitation)).status,409);
  const history = await saved(await rep.request(staffOwned(initiative,invitation.id)));
  assert.deepEqual(history.history.map(row=>[row.actor,row.afterStatus]),[
    [names[0],'Pending'],[names[2],'Active'],[names[0],'Revoked']]);
  assert.equal(history.history[2].reason,'Appointment ended.');
  assert.equal((await saved(await fresh.request(staffApi+'/mine')))[0].status,'Revoked');
});

test('Simultaneous Initiative Supervisor acceptance preserves three slots independently of Coaches and other Initiatives', async () => {
  const prefix = 'staff-capacity';
  const rep = session();
  const members = Array.from({length:5},session);
  const names = members.map((_,index)=>prefix+'-person-'+index);
  await rep.signIn(prefix+'-rep');
  await Promise.all(members.map((account,index)=>account.signIn(names[index])));
  await confirmStaffTestEmail(names);
  const {north} = await seedInitiativeOwners(prefix);
  const [repToken,...tokens] = await Promise.all([rep,...members].map(communityToken));
  const first = await admissionDraft(rep,repToken,north,'Supervisor capacity');
  const other = await admissionDraft(rep,repToken,north,'Independent Supervisor capacity');
  const invites = [];
  for (const name of names) invites.push(await saved(await inviteStaff(rep,repToken,first,'Supervisor',name+'@example.test')));
  const coach = await saved(await inviteStaff(rep,repToken,first,'Coach',names[0]+'@example.test'));
  assert.equal((await saved(await respondToStaff(members[0],tokens[0],first,coach))).status,'Active');
  const accept = index=>respondToStaff(members[index],tokens[index],first,invites[index]);
  assert.equal((await saved(await accept(0))).status,'Active');
  assert.equal((await saved(await accept(1))).status,'Active');
  const boundary = await Promise.all([accept(2),accept(3)]);
  assert.deepEqual(boundary.map(response=>response.status).sort(),[200,409]);
  const waitingIndex = boundary[0].ok ? 3 : 2;
  assert.equal((await accept(4)).status,409);
  const read = await saved(await rep.request(staffOwned(first)));
  assert.equal(read.appointments.filter(row=>row.appointment.role==='Supervisor' && row.appointment.status==='Active').length,3);
  assert.equal(read.appointments.filter(row=>row.appointment.role==='Supervisor' && row.appointment.status==='Pending').length,2);
  const independent = await saved(await inviteStaff(rep,repToken,other,'Supervisor',names[4]+'@example.test'));
  assert.equal((await saved(await respondToStaff(members[4],tokens[4],other,independent))).status,'Active');
  assert.equal((await members[4].request(staffScope('Supervisor',first))).status,404);
  await saved(await command(rep,repToken,staffOwned(first,invites[0].id,'revoke'),{reason:'Rotation'}));
  assert.equal((await members[0].request(staffScope('Supervisor',first))).status,404);
  assert.equal((await members[0].request(staffScope('Coach',first))).status,200);
  assert.equal((await saved(await accept(waitingIndex))).status,'Active');
  assert.equal(await sql(`SELECT COUNT(*) FROM org.StaffAppointment a JOIN institution.Initiative i ON i.Id=a.InitiativeId
    WHERE i.PublicId='${first}' AND a.Role='Supervisor' AND a.Status='Active';`),'3');
});

test('Institution Team and invited Coach and Supervisor workspaces use the same SQL appointments', async () => {
  const prefix = 'staff-browser';
  const rep = session(), coach = session(), supervisor = session();
  await Promise.all([rep.signIn(prefix+'-rep'),coach.signIn(prefix+'-coach'),supervisor.signIn(prefix+'-supervisor')]);
  await confirmStaffTestEmail([prefix+'-coach',prefix+'-supervisor']);
  const {north} = await seedInitiativeOwners(prefix);
  const initiative = await admissionDraft(rep,await communityToken(rep),north,'Shared staff workspace');
  const browser = await chromium.launch({headless:true});
  const live = '/workspaces?partner=live#/';
  try {
    const contexts = await Promise.all([rep,coach,supervisor].map(async account=>{
      const context = await browser.newContext({reducedMotion:'reduce'});
      await context.addCookies([{name:'DeepSproutAuth',value:account.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      return page;
    }));
    const [owner,teacher,lead] = contexts;
    const pageErrors = [];
    for (const page of contexts) page.on('pageerror', error=>pageErrors.push(error.message));
    await owner.goto(origin+live+'organization/dashboard?institution='+north);
    await owner.getByRole('link',{name:'Team & Groups',exact:true}).click();
    const dialog = owner.getByRole('dialog');
    async function linkFor(role, name) {
      await owner.getByRole('button',{name:'Invite '+role,exact:true}).click();
      await dialog.getByLabel('Email address').fill(prefix+'-'+name+'@example.test');
      const queued = owner.waitForResponse(response=>response.url().endsWith('/api/initiative-staff/owned/'+initiative) &&
        response.request().method() === 'POST');
      await dialog.getByRole('button',{name:'Send invitation'}).click();
      const invitation = await (await queued).json();
      assert.equal(invitation.emailDelivery,'Queued');
      const link = origin+`/account/staff-invitation/${invitation.id}#token=${invitation.token}`;
      assert.equal(new URL(link).searchParams.has('token'),false);
      assert.match(new URL(link).hash,/^#token=[A-Za-z0-9_-]{43}$/);
      await dialog.waitFor({state:'hidden'});
      return link;
    }
    const coachLink = await linkFor('Coach','coach');
    const supervisorLink = await linkFor('Supervisor','supervisor');
    await owner.reload();
    const coachRow = owner.getByRole('row').filter({hasText:prefix+'-coach'});
    await coachRow.getByText('Pending',{exact:true}).waitFor();
    await teacher.goto(origin+live+'mentor/dashboard?initiative='+initiative);
    await teacher.getByText('An active appointment for this Initiative is required.').waitFor();
    const guestContext = await browser.newContext();
    const guest = await guestContext.newPage();
    await guest.goto(coachLink);
    await guest.getByRole('link',{name:'Sign in to accept'}).waitFor();
    assert.equal(await guest.getByRole('button',{name:'Accept invitation'}).count(),0);
    await teacher.goto(coachLink);
    await teacher.getByRole('button',{name:'Accept invitation'}).click();
    await teacher.getByRole('heading',{name:'Shared staff workspace',exact:true}).waitFor();
    await teacher.getByRole('link',{name:'My Groups'}).click();
    await teacher.getByText('You have no assigned groups for this Initiative.').waitFor();
    await lead.goto(supervisorLink);
    await lead.getByRole('button',{name:'Accept invitation'}).click();
    await lead.getByRole('heading',{name:'Shared staff workspace',exact:true}).waitFor();
    await lead.reload();
    await lead.getByRole('heading',{name:'Shared staff workspace',exact:true}).waitFor();
    await owner.reload();
    await coachRow.getByText('Accepted',{exact:true}).waitFor();
    await coachRow.getByRole('button',{name:'Revoke',exact:true}).click();
    await dialog.getByLabel('Reason (shared with the staff member)').fill('Change of staff.');
    await dialog.getByRole('button',{name:'Revoke access'}).click();
    await coachRow.getByText('Revoked',{exact:true}).waitFor();
    await teacher.reload();
    await teacher.getByText('This appointment was revoked.').waitFor();
    assert.deepEqual(pageErrors,[]);
  } finally { await browser.close(); }
});

const studentApi = '/api/initiative-student';
const groupApi = id => '/api/initiative-groups/manage/'+id;
const groupPut = (account,csrf,path,data) => command(account,csrf,path,data,'PUT');
const groupInput = (name, extra) => ({name,status:'Open',...extra});
const studentView = id => studentApi+'?initiative='+id;

async function groupAdmission(rep, repToken, member, token, initiative, decision='approve') {
  const app = await saved(await command(member,token,applyPath(initiative),applicationInput()));
  if (!decision) return app;
  return saved(await command(rep,repToken,admissionPath(initiative,app.id)+'/'+decision,
    {version:app.version,reason:decision==='reject'?'Eligibility requirements not met.':null}));
}

async function groupStaff(rep, repToken, account, token, name, initiative, role) {
  const invitation = await saved(await inviteStaff(rep,repToken,initiative,role,name+'@example.test'));
  await saved(await respondToStaff(account,token,initiative,invitation));
  return invitation.id;
}

test('Initiative groups enforce management and roster scopes and serialize transfers without adding seats', async () => {
  const prefix = 'groups-sql';
  const names = ['rep','other','supervisor','coach','other-coach','student','second','pending','rejected'].map(item=>prefix+'-'+item);
  const accounts = names.map(()=>session());
  await Promise.all(accounts.map((account,index)=>account.signIn(names[index])));
  await confirmStaffTestEmail(names.slice(2,5));
  const [rep,other,supervisor,coach,otherCoach,student,second,pending,rejected] = accounts;
  const [repToken,otherToken,superToken,coachToken,otherCoachToken,studentToken,secondToken,pendingToken,rejectedToken] =
    await Promise.all(accounts.map(communityToken));
  const {north,south} = await seedInitiativeOwners(prefix);
  const initiative = await admissionDraft(rep,repToken,north,'Group allocation');
  const secondInitiative = await admissionDraft(rep,repToken,north,'Another Initiative');
  const foreign = await admissionDraft(other,otherToken,south,'Other Institution groups');
  const api = groupApi(initiative);
  const supervisorId = await groupStaff(rep,repToken,supervisor,superToken,names[2],initiative,'Supervisor');
  const coachId = await groupStaff(rep,repToken,coach,coachToken,names[3],initiative,'Coach');
  const wrongCoach = await groupStaff(rep,repToken,otherCoach,otherCoachToken,names[4],secondInitiative,'Coach');
  const pendingCoach = await saved(await inviteStaff(rep,repToken,initiative,'Coach',names[4]+'@example.test'));
  const [alpha,beta,gamma,foreignGroup] = Array.from({length:4},randomUUID);
  assert.equal((await groupPut(other,otherToken,api+'/'+alpha,groupInput('Denied'))).status,404);
  assert.equal((await groupPut(coach,coachToken,api+'/'+alpha,groupInput('Denied'))).status,404);
  assert.equal((await groupPut(supervisor,superToken,groupApi(secondInitiative)+'/'+alpha,groupInput('Denied'))).status,404);
  const a = await saved(await groupPut(rep,repToken,api+'/'+alpha,groupInput('Alpha',{capacity:1,purpose:'staff-only note'})));
  const b = await saved(await groupPut(supervisor,superToken,api+'/'+beta,groupInput('Beta',{description:'Beta collective description'})));
  await saved(await groupPut(supervisor,superToken,api+'/'+gamma,groupInput('Gamma')));
  await saved(await groupPut(other,otherToken,groupApi(foreign)+'/'+foreignGroup,groupInput('Foreign group')));
  await saved(await groupPut(supervisor,superToken,api+'/'+beta,groupInput('Beta',{version:b.version,description:'Beta collective description'})));
  assert.equal((await groupPut(rep,repToken,api+'/'+foreignGroup,groupInput('Spoof',{version:a.version}))).status,404);
  assert.equal((await other.request(api)).status,404);
  assert.equal((await supervisor.request(groupApi(secondInitiative))).status,404);
  const allocateCoach = (id,appointment,version=a.version)=>groupPut(supervisor,superToken,api+'/'+id+'/coach',{appointmentId:appointment,version});
  assert.equal((await allocateCoach(alpha,wrongCoach)).status,404);
  assert.equal((await allocateCoach(alpha,pendingCoach.id)).status,404);
  assert.equal((await otherCoach.request(staffScope('Coach',initiative)+'/groups/'+alpha)).status,404);
  const appointed = await saved(await allocateCoach(alpha,coachId));

  const learner = await groupAdmission(rep,repToken,student,studentToken,initiative);
  const learnerTwo = await groupAdmission(rep,repToken,second,secondToken,initiative);
  const wait = await groupAdmission(rep,repToken,pending,pendingToken,initiative,null);
  const denied = await groupAdmission(rep,repToken,rejected,rejectedToken,initiative,'reject');
  const place = (account,csrf,application,groupId,version=null) =>
    groupPut(account,csrf,api+'/students/'+application.id,{groupId,version});
  assert.equal((await place(rep,repToken,wait,alpha)).status,409);
  assert.equal((await place(rep,repToken,denied,alpha)).status,409);
  assert.equal((await place(student,studentToken,learner,alpha)).status,404);
  assert.equal((await place(rep,repToken,learner,foreignGroup)).status,404);
  const first = await saved(await place(rep,repToken,learner,alpha));
  assert.deepEqual(await saved(await place(rep,repToken,learner,alpha)),first);
  assert.equal((await place(supervisor,superToken,learnerTwo,alpha)).status,409);
  const groupState = await saved(await student.request(studentView(initiative)));
  assert.equal(groupState.group.name,'Alpha');
  assert.equal(groupState.group.memberCount,1);
  assert.equal(groupState.group.coach,names[3]);
  assert.equal(JSON.stringify(groupState).includes('staff-only note'),false);
  assert.equal((await student.request(studentView(secondInitiative))).status,404);
  assert.equal((await second.request(staffScope('Coach',initiative)+'/groups/'+alpha)).status,404);
  assert.deepEqual((await saved(await coach.request(staffScope('Coach',initiative)+'/groups/'+alpha))).students,[{name:names[5]}]);
  assert.equal((await coach.request(staffScope('Coach',initiative)+'/groups/'+beta)).status,404);
  assert.equal((await command(supervisor,superToken,staffOwned(initiative,coachId,'revoke'),{reason:'Unsupported'})).status,404);

  const options = await Promise.all([place(rep,repToken,learner,beta,first.version),place(supervisor,superToken,learner,gamma,first.version)]);
  assert.deepEqual(options.map(item=>item.status).sort(),[200,409]);
  const moved = await saved(options.find(item=>item.ok));
  assert.equal(await sql(`SELECT COUNT(*) FROM coach.GroupMembership m JOIN institution.InitiativeApplication a ON a.Id=m.ApplicationId
    WHERE a.PublicId='${learner.id}' AND m.Status='Active';`),'1');
  assert.equal(await sql(`SELECT COUNT(*) FROM institution.InitiativeApplication a JOIN institution.Initiative i ON i.Id=a.InitiativeId
    WHERE i.PublicId='${initiative}' AND a.Status='Accepted';`),'2');
  const history = await saved(await rep.request(api+'/'+alpha+'/history'));
  assert.equal(history.periods[0].endReason,'Transferred');
  assert.ok(history.audit.some(row=>row.action==='CoachAllocated' && row.actorCapacity==='Supervisor'));
  const fresh = session();
  await fresh.signIn(names[5],false);
  const transferState = await saved(await fresh.request(studentView(initiative)));
  assert.equal(transferState.group.id,moved.groupId);
  assert.equal(transferState.selected.applicationId,learner.id);
  assert.equal(transferState.history.length,2);
  assert.deepEqual((await saved(await coach.request(staffScope('Coach',initiative)+'/groups/'+alpha))).students,[]);
  await saved(await place(rep,repToken,learnerTwo,alpha));
  const suspend = await saved(await command(rep,repToken,admissionPath(initiative,learner.id)+'/suspend',
    {version:learner.version,reason:'Temporary pause'}));
  const paused = await saved(await fresh.request(studentView(initiative)));
  assert.equal(paused.group,null);
  assert.equal(paused.selected.canAccess,false);
  const restored = await saved(await command(rep,repToken,admissionPath(initiative,learner.id)+'/restore',
    {version:suspend.version,reason:'Restored'}));
  assert.equal((await saved(await fresh.request(studentView(initiative)))).group.id,moved.groupId);
  await saved(await command(rep,repToken,admissionPath(initiative,learner.id)+'/remove',{version:restored.version,reason:'Participation ended'}));
  const ended = await saved(await fresh.request(studentView(initiative)));
  assert.equal(ended.group,null);
  assert.equal(ended.history[0].endReason,'Removed');
  await saved(await command(rep,repToken,staffOwned(initiative,coachId,'revoke'),{reason:'Rotation'}));
  assert.equal((await coach.request(staffScope('Coach',initiative)+'/groups/'+alpha)).status,404);
  assert.equal((await allocateCoach(alpha,coachId,appointed.version)).status,404);
  await saved(await allocateCoach(alpha,null,appointed.version));
  assert.equal((await saved(await second.request(studentView(initiative)))).group.coach,null);
  await saved(await command(rep,repToken,staffOwned(initiative,supervisorId,'revoke'),{reason:'Rotation'}));
  assert.equal((await supervisor.request(api)).status,404);
  assert.equal((await groupPut(supervisor,superToken,api+'/'+randomUUID(),groupInput('Revoked'))).status,404);
});

test('A limited admitted Student upgrades the existing Person and resumes ordinary onboarding without changing placements', async () => {
  const prefix = 'group-upgrade';
  const rep = session(), student = session(), stranger = session();
  await Promise.all([rep.signIn(prefix+'-rep'),student.signIn(prefix+'-student'),stranger.signIn(prefix+'-stranger')]);
  const [repToken,token,strangerToken] = await Promise.all([rep,student,stranger].map(communityToken));
  const {north} = await seedInitiativeOwners(prefix);
  const initiative = await admissionDraft(rep,repToken,north,'Identity continuity');
  const group = randomUUID(), api = groupApi(initiative);
  await saved(await groupPut(rep,repToken,api+'/'+group,groupInput('Continuity group')));
  const admission = await groupAdmission(rep,repToken,student,token,initiative);
  await saved(await groupPut(rep,repToken,api+'/students/'+admission.id,{groupId:group,version:null}));
  const person = `(SELECT PersonId FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${prefix}-student@example.test'))`;
  await sql(`DELETE FROM personal.IndividualProfile WHERE PersonId=${person};
    UPDATE iam.Person SET IndividualEnabledAtUtc=NULL WHERE Id=${person};`);
  const fresh = session();
  assert.equal(await fresh.signIn(prefix+'-student',false),'/workspaces?partner=live#/student/dashboard');
  const before = await saved(await fresh.request(studentView(initiative)));
  assert.equal(before.individualEnabled,false);
  assert.equal(before.group.id,group);
  assert.equal((await fresh.request('/api/onboarding')).status,403);
  assert.equal((await fresh.request('/api/community/posts')).status,403);
  const dashboard = await fresh.request('/member/dashboard');
  assert.equal(dashboard.headers.get('location'),'/workspaces?partner=live#/student/dashboard');
  const url = studentApi+'/'+initiative+'/upgrade';
  assert.equal((await command(student,token,url,{acceptTerms:false})).status,400);
  assert.equal((await command(stranger,strangerToken,url,{acceptTerms:true})).status,404);
  assert.equal((await command(student,token,url,{acceptTerms:true})).status,403);
  await confirmStaffTestEmail([prefix+'-student']);
  const attempts = await Promise.all([command(student,token,url,{acceptTerms:true}),command(student,token,url,{acceptTerms:true})]);
  for (const result of await Promise.all(attempts.map(saved))) assert.equal(result.url,onboarding);
  const after = await saved(await fresh.request(studentView(initiative)));
  assert.equal(after.personId,before.personId);
  assert.equal(after.individualEnabled,true);
  assert.equal(after.individualUrl,onboarding);
  assert.equal(after.selected.applicationId,admission.id);
  assert.deepEqual(after.history,before.history);
  const setupState = await saved(await fresh.request(setup));
  assert.equal(setupState.stage,'Started');
  assert.equal(await sql(`SELECT CONCAT(COUNT(*),':',MIN(p.OnboardingStage)) FROM personal.IndividualProfile p WHERE p.PersonId=${person};`),'1:Started');
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.AuditEvent WHERE Action='IndividualEnabledFromStudent' AND ActorPersonId=${person};`),'1');
  assert.equal(await sql(`SELECT COUNT(*) FROM dbo.AspNetUsers WHERE PersonId=${person};`),'1');
});

test('Institution Groups, Coach roster and Student My Group stay in sync across browser reloads', async () => {
  const prefix = 'group-browser';
  const rep = session(), coach = session(), student = session();
  await Promise.all([rep.signIn(prefix+'-rep'),coach.signIn(prefix+'-coach'),student.signIn(prefix+'-student')]);
  await confirmStaffTestEmail([prefix+'-coach']);
  const [repToken,coachToken,studentToken] = await Promise.all([rep,coach,student].map(communityToken));
  const {north} = await seedInitiativeOwners(prefix);
  const initiative = await admissionDraft(rep,repToken,north,'Group browser journey');
  const admission = await groupAdmission(rep,repToken,student,studentToken,initiative);
  await groupStaff(rep,repToken,coach,coachToken,prefix+'-coach',initiative,'Coach');
  const browser = await chromium.launch({headless:true});
  try {
    async function browserPage(account,viewport) {
      const context = await browser.newContext({viewport,reducedMotion:'reduce'});
      await context.addCookies([{name:'DeepSproutAuth',value:account.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      return page;
    }
    const owner = await browserPage(rep,{width:1200,height:850});
    const learner = await browserPage(student,{width:390,height:844});
    const teacher = await browserPage(coach,{width:1200,height:850});
    const live = origin+'/workspaces?partner=live#/';
    await owner.goto(live+'organization/team?institution='+north+'&initiative='+initiative);
    await owner.getByRole('link',{name:'Groups & allocation'}).click();
    await owner.getByRole('button',{name:'Create group',exact:true}).click();
    const dialog = owner.getByRole('dialog');
    await dialog.getByLabel('Group name').fill('Browser group');
    await dialog.getByLabel('Description shared with students').fill('Group meeting description.');
    await dialog.getByRole('button',{name:'Create group',exact:true}).click();
    await owner.getByRole('heading',{name:'Browser group'}).waitFor();
    await owner.getByRole('button',{name:'Assign Coach',exact:true}).click();
    await dialog.locator('select[name=coach]').selectOption({label:prefix+'-coach'});
    await dialog.getByRole('button',{name:'Save Coach'}).click();
    await dialog.waitFor({state:'hidden'});
    await owner.getByRole('button',{name:'Add to group'}).click();
    await dialog.getByRole('button',{name:'Save placement'}).click();
    await dialog.waitFor({state:'hidden'});
    await owner.reload();
    await owner.locator('.iw-gcard').filter({hasText:'Browser group'}).getByText(prefix+'-student',{exact:true}).waitFor();

    await teacher.goto(live+'mentor/groups?initiative='+initiative);
    await teacher.getByRole('link',{name:'Open group'}).click();
    await teacher.getByRole('heading',{name:'Student roster'}).waitFor();
    await teacher.getByRole('cell',{name:prefix+'-student',exact:true}).waitFor();
    await learner.goto(live+'student/dashboard?initiative='+initiative);
    await learner.getByRole('main').getByRole('link',{name:'My Group',exact:true}).click();
    await learner.getByRole('heading',{name:'Browser group'}).waitFor();
    await learner.getByText('Group meeting description.').waitFor();
    await learner.reload();
    await learner.getByRole('heading',{name:'Browser group'}).waitFor();
    assert.equal((await saved(await student.request(studentView(initiative)))).selected.applicationId,admission.id);

    const learnerId = `(SELECT PersonId FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${prefix}-student@example.test'))`;
    await sql(`DELETE FROM personal.IndividualProfile WHERE PersonId=${learnerId};
      UPDATE iam.Person SET IndividualEnabledAtUtc=NULL WHERE Id=${learnerId};`);
    await confirmStaffTestEmail([prefix+'-student']);
    await learner.goto(live+'student/account?initiative='+initiative);
    await learner.getByRole('button',{name:'Enable Individual access'}).click();
    await learner.getByLabel('I agree to the Terms of Service and Privacy Policy.').check();
    await learner.getByRole('button',{name:'Continue to Individual'}).click();
    await learner.waitForURL(origin+onboarding);
    await learner.goto(live+'student/group?initiative='+initiative);
    await learner.getByRole('heading',{name:'Browser group'}).waitFor();

    const learnerChip = owner.locator('.iw-gcard [data-drag-person]');
    await learnerChip.dragTo(owner.locator('[data-live-group-drop][data-drop-group=""]'));
    await owner.getByRole('button',{name:'Add to group'}).waitFor();
    await learner.reload();
    await learner.getByRole('heading',{name:'No current group'}).waitFor();
    await learner.getByText('Unallocated',{exact:false}).waitFor();
  } finally { await browser.close(); }
});

const workApi = '/api/initiative-work';
const reportApi = '/api/initiative-reports';
const coachWork = id => workApi+'/coach/'+id;
const studentWork = (id,task,step) => workApi+'/mine/'+id+'/'+task+'/'+step;
const reviewWork = (id,task,recipient) => workApi+'/review/'+id+'/'+task+'/'+recipient;
const draftWork = (groupId, extra) => ({groupId,title:'Reading reflection',instructions:'Read the assigned passage and explain your choice.',
  dueAtUtc:new Date(Date.now()+2*86400000).toISOString(),isRequired:true,allowLate:false,...extra});

async function workFixture(prefix) {
  const names = ['rep','other','coach','supervisor','student','peer','other-coach'].map(role=>prefix+'-'+role);
  const accounts = names.map(()=>session());
  await Promise.all(accounts.map((account,index)=>account.signIn(names[index])));
  await confirmStaffTestEmail([names[2],names[3],names[6]]);
  const [rep,other,coach,supervisor,student,peer,otherCoach] = accounts;
  const [repToken,otherToken,coachToken,superToken,studentToken,peerToken,otherCoachToken] = await Promise.all(accounts.map(communityToken));
  const {north,south} = await seedInitiativeOwners(prefix);
  const initiative = await admissionDraft(rep,repToken,north,'Initiative work',{deliveryMode:'Hybrid',venue:'Training room, Amman'});
  const foreign = await admissionDraft(other,otherToken,south,'Foreign Institution work');
  const coachId = await groupStaff(rep,repToken,coach,coachToken,names[2],initiative,'Coach');
  await groupStaff(rep,repToken,supervisor,superToken,names[3],initiative,'Supervisor');
  await groupStaff(other,otherToken,otherCoach,otherCoachToken,names[6],foreign,'Coach');
  const groupId = randomUUID(), secondGroup = randomUUID(), groupPath = groupApi(initiative);
  const first = await saved(await groupPut(rep,repToken,groupPath+'/'+groupId,groupInput('Reflection group')));
  await saved(await groupPut(rep,repToken,groupPath+'/'+secondGroup,groupInput('Transfer group')));
  await saved(await groupPut(rep,repToken,groupPath+'/'+groupId+'/coach',{appointmentId:coachId,version:first.version}));
  const admission = await groupAdmission(rep,repToken,student,studentToken,initiative);
  const peerAdmission = await groupAdmission(rep,repToken,peer,peerToken,initiative);
  const placed = await saved(await groupPut(rep,repToken,groupPath+'/students/'+admission.id,{groupId,version:null}));
  await saved(await groupPut(rep,repToken,groupPath+'/students/'+peerAdmission.id,{groupId,version:null}));
  return {names,rep,other,coach,supervisor,student,peer,otherCoach,repToken,otherToken,coachToken,superToken,studentToken,peerToken,
    otherCoachToken,north,south,initiative,foreign,groupId,secondGroup,admission,peerAdmission,placed,coachId};
}

test('SQL Initiative assignments preserve versions, attempts, decision privacy, authorship and transferred Student history', async () => {
  const f = await workFixture('work-sql');
  const {rep,coach,supervisor,student,peer,otherCoach,initiative,foreign,groupId,secondGroup} = f;
  const id = randomUUID(), path = coachWork(initiative)+'/'+id;
  const payload = draftWork(groupId,{studentApplicationIds:[f.admission.id]});
  assert.equal((await groupPut(otherCoach,f.otherCoachToken,path,payload)).status,404);
  assert.equal((await groupPut(supervisor,f.superToken,path,payload)).status,404);
  assert.equal((await groupPut(coach,f.coachToken,path,draftWork(secondGroup))).status,404);
  assert.equal((await groupPut(coach,f.coachToken,path,draftWork(groupId,{studentApplicationIds:[randomUUID()]}))).status,400);
  const assignment = await saved(await groupPut(coach,f.coachToken,path,payload));
  const edited = await saved(await groupPut(coach,f.coachToken,path,draftWork(groupId,{title:'Reading reflection revised',
    version:assignment.version,reason:'Clarify the task'})));
  assert.equal(edited.revisionNo,2);
  const coachView = await saved(await coach.request(coachWork(initiative)));
  const row = coachView.assignments.find(task=>task.id===id);
  assert.equal(row.history[0].title,'Reading reflection');
  assert.equal(row.history[0].reason,'Clarify the task');
  assert.deepEqual(row.recipients.map(recipient=>recipient.student),[f.names[4]]);
  assert.equal((await otherCoach.request(coachWork(initiative))).status,404);
  assert.equal((await coach.request(coachWork(foreign))).status,404);
  assert.equal((await peer.request(workApi+'/mine?id='+id)).status,404);
  const mine = await saved(await student.request(workApi+'/mine?id='+id));
  assert.equal(mine[0].terms.revisionNo,2);
  assert.equal(mine[0].canWork,true);
  const view = reviewWork(initiative,id,row.recipients[0].recipientId);
  const step = (step,expectedAttemptNo,body) => command(student,f.studentToken,studentWork(initiative,id,step),{revisionNo:2,expectedAttemptNo,body});
  assert.equal((await saved(await step('start',0))).status,'InProgress');
  assert.equal((await groupPut(coach,f.coachToken,path,draftWork(groupId,{version:edited.version,reason:'Too late'}))).status,409);
  const retry = await Promise.all([step('submit',0,'My original reflection'),step('submit',0,'My original reflection')]);
  assert.deepEqual((await Promise.all(retry.map(saved))).map(row=>row.lastAttemptNo),[1,1]);
  assert.equal((await peer.request(view)).status,404);
  const reviewed = (attemptNo,decision,feedback,privateNote) => command(coach,f.coachToken,view,{attemptNo,decision,feedback,privateNote});
  assert.equal((await saved(await reviewed(1,'NeedsRevision','Add one example.','Restricted review note'))).status,'NeedsRevision');
  const revised = await saved(await step('submit',1,'My revised reflection'));
  assert.equal(revised.lastAttemptNo,2);
  assert.equal((await reviewed(1,'Approved')).status,409);
  assert.equal((await command(supervisor,f.superToken,view,{attemptNo:2,decision:'Approved'})).status,404);
  const approvals = await Promise.all([reviewed(2,'Approved','Good revision.'),reviewed(2,'Approved','Duplicate')]);
  assert.deepEqual(approvals.map(result=>result.status).sort(),[200,409]);
  const reviews = (await inbox(student)).items.filter(row=>['Assignment reviewed','Assignment revision requested'].includes(row.title));
  assert.equal(reviews.length,2);
  assert.doesNotMatch(JSON.stringify(reviews),/Restricted review note|Good revision/);
  assert.match((await noticeDetail(student,reviews[0].id)).link,new RegExp(`student/tasks/${id}\\?initiative=`));
  const own = (await saved(await student.request(workApi+'/mine?id='+id)))[0];
  assert.equal(own.status,'Approved');
  assert.deepEqual(own.attempts.map(row=>row.body),['My original reflection','My revised reflection']);
  assert.equal(own.attempts[0].reviews[0].feedback,'Add one example.');
  assert.equal(Object.hasOwn(own.attempts[0].reviews[0],'privateNote'),false);
  const supervision = await saved(await supervisor.request(view));
  assert.equal(supervision.attempts[0].reviews[0].privateNote,'Restricted review note');
  assert.equal(supervision.canReview,false);
  assert.equal((await rep.request(view)).status,404);

  const rejectId = randomUUID();
  await saved(await groupPut(coach,f.coachToken,coachWork(initiative)+'/'+rejectId,draftWork(groupId,{title:'Second response'})));
  const queue = await saved(await coach.request(coachWork(initiative)));
  const peerWork = queue.assignments.find(item=>item.id===rejectId).recipients.find(item=>item.student===f.names[5]);
  await saved(await command(peer,f.peerToken,studentWork(initiative,rejectId,'submit'),{revisionNo:1,expectedAttemptNo:0,body:'A submitted answer'}));
  const rejection = reviewWork(initiative,rejectId,peerWork.recipientId);
  assert.equal((await saved(await command(coach,f.coachToken,rejection,{attemptNo:1,decision:'Rejected',feedback:'The response is incomplete.'}))).status,'Rejected');
  assert.equal((await command(peer,f.peerToken,studentWork(initiative,rejectId,'submit'),{revisionNo:1,expectedAttemptNo:1,body:'Another try'})).status,409);
  assert.equal((await saved(await coach.request(rejection))).attempts[0].body,'A submitted answer');
  await saved(await groupPut(rep,f.repToken,groupApi(initiative)+'/students/'+f.admission.id,{groupId:secondGroup,version:f.placed.version}));
  assert.equal((await noticeDetail(student,reviews[0].id)).link,null);
  const fresh = session();
  await fresh.signIn(f.names[4],false);
  const history = (await saved(await fresh.request(workApi+'/mine?id='+id)))[0];
  assert.equal(history.id,id);
  assert.equal(history.canWork,false);
  assert.deepEqual(history.attempts,own.attempts);
  assert.equal((await coach.request(view)).status,404);
  assert.equal((await supervisor.request(view)).status,200);
  await saved(await command(rep,f.repToken,staffOwned(initiative,f.coachId,'revoke'),{reason:'Rotation'}));
  assert.equal((await coach.request(coachWork(initiative))).status,404);
  assert.equal((await groupPut(coach,f.coachToken,coachWork(initiative)+'/'+randomUUID(),draftWork(groupId))).status,404);
  assert.equal((await command(coach,f.coachToken,rejection,{attemptNo:1,decision:'Approved'})).status,404);
});

test('SQL Initiative assignments preserve secure digital attempts and a separate Coach physical receipt', async () => {
  const f = await workFixture('submission-methods');
  const id = randomUUID();
  const task = draftWork(f.groupId,{studentApplicationIds:[f.admission.id],submission:{
    methods:['Written','File','Image','Link','Physical'],deliveryInstructions:'Hand in the model.',
    deliveryLocation:'Science room',deliveryRecipient:'Your assigned Coach'}});
  await saved(await groupPut(f.coach,f.coachToken,coachWork(f.initiative)+'/'+id,task));
  const assignment = (await saved(await f.coach.request(coachWork(f.initiative)))).assignments.find(row=>row.id === id);
  const path = reviewWork(f.initiative,id,assignment.recipients[0].recipientId);
  const mine = () => f.student.request(workApi+'/mine?id='+id).then(saved).then(rows=>rows[0]);
  const send = (method,body,attempt) => command(f.student,f.studentToken,studentWork(f.initiative,id,'submit'),
    {method,body,revisionNo:1,expectedAttemptNo:attempt});
  const upload = (method,name,type,content,attempt) => {
    const form = new FormData();
    form.append('method',method);
    form.append('revisionNo','1');
    form.append('expectedAttemptNo',String(attempt));
    form.append('attachments',new Blob([content],{type}),name);
    return f.student.request(studentWork(f.initiative,id,'attachments'),{method:'POST',
      headers:{RequestVerificationToken:f.studentToken},body:form});
  };
  const revise = attemptNo => command(f.coach,f.coachToken,path,{attemptNo,decision:'NeedsRevision',feedback:'More detail, please.'});
  assert.equal((await upload('File','program.exe','application/octet-stream','MZ',0)).status,400);
  assert.equal((await upload('Image','photo.png','image/png','Invalid contents',0)).status,400);
  assert.equal((await upload('File','large.txt','text/plain',new Uint8Array(5*1024*1024+1),0)).status,400);
  assert.equal((await saved(await upload('File','notes.txt','text/plain','Study notes',0))).lastAttemptNo,1);
  assert.equal((await saved(await upload('File','notes.txt','text/plain','Study notes',0))).lastAttemptNo,1);
  const attachment = (await mine()).attempts[0].files[0];
  assert.equal(await (await f.student.request(attachment.url)).text(),'Study notes');
  assert.equal((await f.peer.request(attachment.url)).status,404);
  assert.equal((await f.otherCoach.request(attachment.url)).status,404);
  assert.equal((await f.supervisor.request(attachment.url)).status,200);
  await saved(await revise(1));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2JkAAAAASUVORK5CYII=','base64');
  await saved(await upload('Image','model.png','image/png',png,1));
  assert.equal((await f.student.request((await mine()).attempts[1].files[0].url+'?preview=true')).headers.get('content-type'),'image/png');
  await saved(await revise(2));
  assert.equal((await send('Link','javascript:alert(1)',2)).status,400);
  await saved(await send('Link','https://example.test/coursework',2));
  await saved(await revise(3));
  await saved(await send('Physical','Delivered at the end of class.',3));
  const receipt = (account,token) => command(account,token,path+'/receipt',{attemptNo:4,notes:'Received the model.'});
  assert.equal((await saved(await f.coach.request(path))).canConfirmReceipt,true);
  assert.equal((await command(f.coach,f.coachToken,path,{attemptNo:4,decision:'Approved'})).status,409);
  assert.equal((await receipt(f.student,f.studentToken)).status,404);
  assert.equal((await receipt(f.supervisor,f.superToken)).status,404);
  await saved(await receipt(f.coach,f.coachToken));
  assert.equal((await mine()).status,'Submitted');
  await saved(await command(f.coach,f.coachToken,path,{attemptNo:4,decision:'Approved'}));
  const final = await mine();
  assert.equal(final.status,'Approved');
  assert.deepEqual(final.attempts.map(row=>row.method),['File','Image','Link','Physical']);
  assert.equal(final.attempts[3].receivedBy,f.names[2]);
  assert.equal(final.attempts[0].files[0].id,attachment.id);
  assert.deepEqual(await saved(await f.student.request('/api/initiative-attendance/mine?initiative='+f.initiative)),[]);
});

test('Initiative assignments use the same submission and physical receipt in Student, Individual and Coach browsers', async () => {
  const f = await workFixture('assignment-browser');
  await finishSetup(f.student);
  const id = randomUUID(), title = 'Class model handover';
  await saved(await groupPut(f.coach,f.coachToken,coachWork(f.initiative)+'/'+id,draftWork(f.groupId,{
    title,studentApplicationIds:[f.admission.id],submission:{methods:['Written','Physical'],deliveryInstructions:'Bring the model.',
      deliveryLocation:'Science room',deliveryRecipient:'Your assigned Coach'}})));
  const workspace='/workspaces?partner=live#/';
  const browser=await chromium.launch({headless:true});
  try {
    const page = async (actor,width) => {
      const context=await browser.newContext({viewport:{width,height:850},reducedMotion:'reduce'});
      await context.addCookies([{name:'DeepSproutAuth',value:actor.authCookie().split('=')[1],url:origin}]);
      const tab=await context.newPage();
      tab.setDefaultTimeout(12000);
      return tab;
    };
    const [student,individual,coach]=await Promise.all([page(f.student,390),page(f.student,1260),page(f.coach,1260)]);
    await student.goto(origin+workspace+'student/tasks/'+id+'?initiative='+f.initiative);
    const work=student.locator('[data-tk-submit="'+id+'"]');
    await chooseOption(work.locator('select[name=method]'),'Physical');
    await work.getByLabel('Handover note').fill('Delivered to the science room.');
    await work.getByRole('button',{name:'Submit',exact:true}).click();
    await student.getByText('Awaiting receipt confirmation',{exact:true}).waitFor();
    await coach.goto(origin+workspace+'mentor/reviews?initiative='+f.initiative);
    await coach.getByRole('row').filter({hasText:title}).getByRole('link',{name:'Open submission'}).click();
    await coach.getByRole('button',{name:'Confirm physical receipt'}).click();
    await coach.getByRole('dialog').getByRole('button',{name:'Confirm receipt'}).click();
    await coach.getByRole('button',{name:'Approve',exact:true}).click();
    await coach.getByRole('dialog').getByRole('button',{name:'Save review'}).click();
    await coach.getByRole('button',{name:'Approve',exact:true}).waitFor({state:'hidden'});
    await individual.goto(origin+'/member/activities#assigned');
    const assigned=individual.locator('[data-task="'+id+'"]');
    await assigned.getByText(title,{exact:true}).waitFor();
    if (!await assigned.evaluate(item=>item.open)) await assigned.locator('summary').click();
    await assigned.getByText('Received by '+f.names[2],{exact:false}).waitFor();
  } finally { await browser.close(); }
});

test('Initiative reports freeze SQL counts and link reviewed Coach originals to the authorized Institution inbox', async () => {
  const f = await workFixture('report-sql');
  const {initiative,groupId,coach,supervisor,rep,other,student} = f;
  const id = randomUUID();
  await saved(await groupPut(coach,f.coachToken,coachWork(initiative)+'/'+id,draftWork(groupId)));
  await saved(await command(student,f.studentToken,studentWork(initiative,id,'submit'),{expectedAttemptNo:0,revisionNo:1,body:'Actual work'}));
  const base = role => reportApi+'/'+role+'/'+initiative;
  const period = {from:futureDate(-1),to:futureDate(0)};
  const overview = await saved(await supervisor.request(base('Supervisor')));
  assert.equal(overview.metrics.assignments,1);
  assert.equal(overview.metrics.assignedTasks,2);
  assert.equal(overview.metrics.submittedTasks,1);
  assert.equal(overview.metrics.pendingReviews,1);
  assert.equal(overview.records.length,2);
  assert.equal((await other.request(base('Representative'))).status,404);
  assert.equal((await coach.request(base('Supervisor'))).status,404);
  assert.equal((await student.request(base('Representative'))).status,404);
  const report = randomUUID(), summary = randomUUID();
  const created = await saved(await groupPut(coach,f.coachToken,base('Coach')+'/'+report,
    {...period,groupId,observations:'A draft observation',submit:false}));
  const submit = await saved(await groupPut(coach,f.coachToken,base('Coach')+'/'+report,
    {...period,groupId,observations:'A frozen Coach observation',submit:true,version:created.version}));
  const early = await groupPut(supervisor,f.superToken,base('Supervisor')+'/'+summary,
    {...period,observations:'Supervisor summary',submit:true,coachReportIds:[report]});
  assert.equal(early.status,409);
  const reviewPath = base('Supervisor')+'/'+report+'/review';
  await saved(await command(supervisor,f.superToken,reviewPath,{version:submit.version,note:'Reviewed against submitted records.'}));
  assert.equal((await command(supervisor,f.superToken,reviewPath,{version:submit.version,note:'Stale'})).status,409);
  const coachData = await saved(await coach.request(coachWork(initiative)));
  const recipient = coachData.assignments[0].recipients.find(row=>row.student===f.names[4]).recipientId;
  await saved(await command(coach,f.coachToken,reviewWork(initiative,id,recipient),{attemptNo:1,decision:'Approved',privateNote:'Unshared note'}));
  await saved(await groupPut(supervisor,f.superToken,base('Supervisor')+'/'+summary,
    {...period,observations:'Supervisor summary',submit:true,coachReportIds:[report]}));
  const inbox = await saved(await rep.request(base('Representative')));
  assert.equal(inbox.records,null);
  assert.equal(inbox.metrics.approvedTasks,1);
  const original = inbox.reports.find(item=>item.id===report);
  const sent = inbox.reports.find(item=>item.id===summary);
  assert.equal(original.includedIn,summary);
  assert.equal(original.narrative.observations,'A frozen Coach observation');
  assert.equal(original.snapshot.metrics.pendingReviews,1);
  assert.equal(sent.snapshot.metrics.approvedTasks,1);
  assert.deepEqual(sent.snapshot.assignmentIds,[id]);
  assert.equal(JSON.stringify(inbox).includes('Unshared note'),false);
  assert.equal((await groupPut(supervisor,f.superToken,base('Supervisor')+'/'+randomUUID(),
    {...period,observations:'Duplicate attachment',submit:true,coachReportIds:[report]})).status,409);
});

test('Coach Assignments and Reviews, Student Tasks and Individual Assigned share the same SQL work in browsers', async () => {
  const f = await workFixture('work-browser');
  await finishSetup(f.student);
  const browser = await chromium.launch({headless:true});
  const workspace = origin+'/workspaces?partner=live#/';
  const scope = '?initiative='+f.initiative;
  try {
    async function pageFor(account,viewport) {
      const context = await browser.newContext({viewport,reducedMotion:'reduce'});
      await context.addCookies([{name:'DeepSproutAuth',value:account.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      return page;
    }
    const coach = await pageFor(f.coach,{width:1250,height:850});
    const student = await pageFor(f.student,{width:390,height:844});
    const individual = await pageFor(f.student,{width:1250,height:850});
    const supervisor = await pageFor(f.supervisor,{width:1250,height:850});
    const representative = await pageFor(f.rep,{width:1250,height:850});
    await coach.goto(workspace+'mentor/assignments'+scope);
    await coach.getByRole('button',{name:'Create assignment'}).click();
    const taskDialog = coach.getByRole('dialog');
    await taskDialog.locator('input[name="title"]').fill('Browser assignment');
    await taskDialog.getByLabel('Instructions and references').fill('Explain the evidence from the selected passage.');
    await taskDialog.getByLabel('Due date and time').fill(new Date(Date.now()+2*86400000).toISOString().slice(0,16));
    await taskDialog.getByLabel(f.names[4],{exact:true}).check();
    await taskDialog.getByRole('button',{name:'Publish assignment'}).click();
    await coach.getByText('Browser assignment',{exact:true}).waitFor();
    await student.goto(workspace+'student/tasks'+scope);
    const studentTask = student.locator('.tk-item').filter({hasText:'Browser assignment'});
    await studentTask.locator('summary').click();
    const id = await studentTask.getAttribute('data-task');
    await studentTask.getByRole('button',{name:'Start work'}).click();
    await studentTask.locator('.tk-brief').getByText('In progress',{exact:true}).waitFor();
    await individual.goto(origin+'/member/activities#assigned');
    const individualTask = individual.locator('#assigned [data-task="'+id+'"]');
    await individualTask.locator('summary').click();
    await individualTask.locator('textarea[name=text]').fill('Submitted from the full Individual workspace.');
    await individualTask.getByRole('button',{name:'Submit',exact:true}).click();
    await individualTask.getByText('Submitted from the full Individual workspace.',{exact:true}).waitFor();
    await coach.getByRole('link',{name:'Reviews',exact:true}).click();
    await coach.getByRole('link',{name:'Open submission'}).click();
    await coach.getByText('Submitted from the full Individual workspace.',{exact:true}).waitFor();
    await coach.getByRole('button',{name:'Approve',exact:true}).click();
    await taskDialog.getByLabel('Feedback to student').fill('Your evidence supports the answer.');
    await taskDialog.getByLabel('Restricted note',{exact:false}).fill('Internal browser test note.');
    await taskDialog.getByRole('button',{name:'Save review'}).click();
    await taskDialog.waitFor({state:'hidden'});
    await student.reload();
    await studentTask.locator('summary').click();
    await studentTask.getByText('Your evidence supports the answer.',{exact:true}).waitFor();
    assert.equal(await studentTask.getByText('Internal browser test note.',{exact:true}).count(),0);
    await individual.reload();
    await individualTask.locator('summary').click();
    await individualTask.getByText('Your evidence supports the answer.',{exact:true}).waitFor();

    await coach.goto(workspace+'mentor/reports'+scope);
    await coach.getByRole('button',{name:'Prepare Coach report'}).click();
    await taskDialog.getByLabel('Observations').fill('Coach source observations.');
    await taskDialog.getByLabel('Submit report now').check();
    await taskDialog.getByRole('button',{name:'Save report'}).click();
    await taskDialog.waitFor({state:'hidden'});
    await supervisor.goto(workspace+'supervisor/reports'+scope);
    const supervisorDialog = supervisor.getByRole('dialog');
    await supervisor.getByRole('button',{name:'Review report'}).click();
    await supervisorDialog.getByLabel('Review note').fill('Checked against the assignment.');
    await supervisorDialog.getByRole('button',{name:'Save review'}).click();
    await supervisorDialog.waitFor({state:'hidden'});
    await supervisor.getByRole('button',{name:'Prepare summary'}).click();
    await supervisorDialog.getByLabel('Summary').fill('Shared Supervisor summary.');
    await supervisorDialog.locator('[name=child]').check();
    await supervisorDialog.getByLabel('Submit report now').check();
    await supervisorDialog.getByRole('button',{name:'Save report'}).click();
    await supervisorDialog.waitFor({state:'hidden'});
    await representative.goto(workspace+'organization/reports'+scope+'&institution='+f.north);
    await representative.getByRole('button',{name:'Details',exact:true}).click();
    const inbox = representative.getByRole('dialog');
    await inbox.getByText('Shared Supervisor summary.',{exact:true}).waitFor();
    await inbox.locator('details summary').click();
    await inbox.getByText('Coach source observations.',{exact:true}).waitFor();
  } finally { await browser.close(); }
});

async function submitAccount(account, path, fields) {
  const form = await (await account.request(path)).text();
  const token = form.match(/name="__RequestVerificationToken"[^>]+value="([^"]+)"/)?.[1];
  assert.ok(token);
  return account.request(path, {method:'POST', body:new URLSearchParams({
    __RequestVerificationToken:token, ...fields
  })});
}

test('Identity handles duplicate registration, bad credentials, lockout and safe return URLs', async () => {
  const owner = session();
  const email = 'account-lifecycle@example.test';
  const fields = {DisplayName:'Lifecycle Owner',Email:email,Password:password,ConfirmPassword:password,
    AcceptTerms:'true',PlatformRole:'Admin'};
  const created = await submitAccount(owner,register,fields);
  assert.equal(created.status,302);
  assert.equal((await owner.request('/admin')).status,403);
  const duplicate = await submitAccount(session(),register,{...fields,Email:email.toUpperCase()});
  assert.match(await duplicate.text(),/already uses this email/);
  assert.equal(await sql("SELECT COUNT(*) FROM iam.Person WHERE NormalizedEmail='ACCOUNT-LIFECYCLE@EXAMPLE.TEST'"),'1');
  const other = session();
  await other.signIn('account-isolated');
  assert.match(await (await other.request('/account/profile?email='+email)).text(),/account-isolated/);
  const attacker = session();
  for (let i=0;i<5;i++) {
    const bad = await submitAccount(attacker,login,{Email:email,Password:'Wrong-password-123!'});
    assert.match(await bad.text(),/Invalid email or password/);
    assert.equal(attacker.authCookie(),undefined);
  }
  assert.equal((await submitAccount(attacker,login,{Email:email,Password:password})).status,200);
  await sql("UPDATE dbo.AspNetUsers SET LockoutEnd=NULL WHERE NormalizedEmail='ACCOUNT-LIFECYCLE@EXAMPLE.TEST'");
  const fresh = session();
  const response = await submitAccount(fresh,login,{Email:email,Password:password,ReturnUrl:'//example.test/private'});
  assert.equal(response.headers.get('location'),onboarding);
  assert.equal((await fresh.request('/account/profile')).status,200);
});

test('Logout revokes copied sessions and JWT expiration denies a correctly signed expired session', async () => {
  const owner = session(), second = session();
  await owner.signIn('account-signout');
  await second.signIn('account-signout',false);
  const originalCookie = second.authCookie();
  const [header,encoded] = originalCookie.split('=')[1].split('.');
  const payload = JSON.parse(Buffer.from(encoded,'base64url'));
  // Sign only with the key generated by this disposable test host.
  payload.exp = Math.floor(Date.now()/1000)-90;
  payload.nbf = payload.exp-120;
  payload.iat = payload.nbf;
  const body = header+'.'+Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', signingKey).update(body).digest('base64url');
  assert.equal((await session().request(setup,{headers:{Cookie:'DeepSproutAuth='+body+'.'+signature}})).status,401);
  assert.equal((await owner.request('/account/logout',{method:'POST'})).status,400);
  const token = await communityToken(owner);
  assert.equal((await command(owner,token,'/account/logout')).status,302);
  assert.equal((await owner.request(setup)).status,401);
  assert.equal((await second.request(setup)).status,401);
  assert.equal((await session().request(setup,{headers:{Cookie:originalCookie}})).status,401);
  await second.signIn('account-signout',false);
  assert.equal((await second.request(setup)).status,200);
});

test('Individual admin logout works with a stale push cookie and missing push table', async () => {
  const admin = session(), second = session();
  const name = 'push-signout-admin';
  await session().signIn(name);
  await sqlAdmin(name);
  assert.equal(await admin.signIn(name,false,{ReturnUrl:onboarding}),onboarding);
  assert.equal(await second.signIn(name,false),'/admin');
  assert.equal((await admin.request(setup)).status,200);
  const id = randomUUID();
  const deviceCookie = 'DeepSprout.PushDevice=' + id.replaceAll('-','');
  const token = await communityToken(admin);

  // Hide only the push table in this test's disposable database, then restore it for other tests.
  await sql("EXEC sp_rename N'ops.PushSubscription', N'PushSubscriptionSignOutFixture'");
  try {
    const response = await admin.request('/account/logout',{method:'POST',headers:{
      Cookie:admin.cookieHeader()+'; '+deviceCookie, RequestVerificationToken:token
    }});
    assert.equal(response.status,302);
    assert.equal(response.headers.get('location'),login);
    const cookies = response.headers.getSetCookie();
    assert.ok(cookies.some(cookie => cookie.startsWith('DeepSproutAuth=;')));
    assert.ok(cookies.some(cookie => cookie.startsWith('DeepSprout.PushDevice=;')));
    assert.equal((await admin.request(setup)).status,401);
    assert.equal((await second.request(setup)).status,401,'Another session is invalidated by the security stamp');

    await second.signIn(name,false);
    const pushToken = await communityToken(second);
    const push = '/api/azm/push';
    assert.deepEqual(await saved(await second.request(push+'/key')),{configured:false,publicKey:null});
    assert.deepEqual(await saved(await second.request(push+'/devices')),{configured:false,items:[]});
    const input = {endpoint:'https://fcm.googleapis.com/fcm/send/sign-out-fixture'};
    assert.equal((await command(second,pushToken,push+'/check',input)).status,503);
    assert.equal((await command(second,pushToken,push+'/subscriptions',{
      ...input, keys:{p256dh:Buffer.concat([Buffer.from([4]),Buffer.alloc(64)]).toString('base64url'),
        auth:Buffer.alloc(16).toString('base64url')}
    })).status,503);
    assert.equal((await command(second,pushToken,push+'/unsubscribe',input)).status,503);
    assert.equal((await command(second,pushToken,push+'/subscriptions/'+id,undefined,'DELETE')).status,503);
    assert.equal((await command(second,pushToken,push+'/test')).status,503);
  } finally {
    await sql("EXEC sp_rename N'ops.PushSubscriptionSignOutFixture', N'PushSubscription'");
  }
});

test('Logout revokes only the signed-out browser when push storage is available', async () => {
  const owner = session();
  const name = 'push-signout-owner';
  await owner.signIn(name);
  const browser = randomUUID(), other = randomUUID();
  await sql(`INSERT ops.PushSubscription (PublicId,PersonId,Endpoint,P256dh,Auth,DeviceLabel,LastNotificationId)
    SELECT devices.Id,person.Id,CONCAT('https://fcm.googleapis.com/fcm/send/',devices.Id),'fixture','fixture','Test Browser',9223372036854775807
    FROM iam.Person person CROSS JOIN (VALUES ('${browser}'),('${other}')) devices(Id)
    WHERE person.NormalizedEmail=UPPER('${name}@example.test')`);
  const devices = await saved(await owner.request('/api/azm/push/devices'));
  assert.deepEqual(devices.items.map(device => device.id).sort(),[browser,other].sort());
  const token = await communityToken(owner);
  const response = await owner.request('/account/logout',{method:'POST',headers:{
    Cookie:owner.cookieHeader()+'; DeepSprout.PushDevice='+browser.replaceAll('-',''), RequestVerificationToken:token
  }});
  assert.equal(response.status,302);
  assert.equal(response.headers.get('location'),login);
  assert.ok(response.headers.getSetCookie().some(cookie => cookie.startsWith('DeepSprout.PushDevice=;')));
  assert.equal(await sql(`SELECT RevokeReason FROM ops.PushSubscription WHERE PublicId='${browser}' AND RevokedAtUtc IS NOT NULL`),'SignedOut');
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.PushSubscription WHERE PublicId='${other}' AND RevokedAtUtc IS NULL`),'1');
});

test('Platform Admin entry, revocation and suspension use SQL authority and keep an audit', async () => {
  const guest = session(), admin = session(), member = session();
  await admin.signIn('lifecycle-admin');
  await sqlAdmin('lifecycle-admin');
  await member.signIn('lifecycle-target');
  const id = await sql("SELECT CONVERT(nvarchar(36),PublicId) FROM iam.Person WHERE NormalizedEmail='LIFECYCLE-TARGET@EXAMPLE.TEST'");
  const base = '/api/admin/accounts/'+id+'/';
  assert.equal((await guest.request('/admin')).status,302);
  assert.equal((await guest.request(base+'suspend',{method:'POST'})).status,401);
  assert.equal((await member.request('/admin')).status,403);
  assert.equal((await member.request('/workspaces?community=live&admin=true')).status,403);
  assert.equal((await admin.request('/admin')).headers.get('location'),'/workspaces?community=live#/admin/overview');
  assert.equal((await admin.request('/workspaces?community=live')).status,200);
  assert.equal(await session().signIn('lifecycle-admin',false),'/admin');
  const token = await communityToken(admin);
  const act = (verb, reason='Testing account access.') => command(admin,token,base+verb,{reason});
  assert.equal((await command(member,await communityToken(member),base+'suspend',{reason:'Not allowed.'})).status,403);
  assert.equal((await act('suspend',' ')).status,400);
  assert.equal((await act('revoke-sessions')).status,204);
  assert.equal((await member.request(setup)).status,401);
  await member.signIn('lifecycle-target',false);
  assert.equal((await act('suspend')).status,204);
  assert.equal((await act('suspend')).status,204);
  assert.equal((await member.request(setup)).status,401);
  const failed = await submitAccount(session(),login,{Email:'lifecycle-target@example.test',Password:password});
  assert.match(await failed.text(),/Invalid email or password/);
  assert.equal((await act('restore')).status,204);
  assert.equal((await member.request(setup)).status,401);
  await member.signIn('lifecycle-target',false);
  assert.equal((await member.request(setup)).status,200);
  assert.equal(await sql("SELECT COUNT(*) FROM ops.AuditEvent WHERE ResourceKind='iam.Person' AND ResourceId=(SELECT Id FROM iam.Person WHERE NormalizedEmail='LIFECYCLE-TARGET@EXAMPLE.TEST')"),'3');
  await sql("UPDATE iam.Person SET PlatformRole=NULL WHERE NormalizedEmail='LIFECYCLE-ADMIN@EXAMPLE.TEST'");
  assert.equal((await admin.request('/workspaces?community=live')).status,403);
  assert.equal((await admin.request('/api/community/moderation')).status,403);
  assert.equal((await act('suspend')).status,403);
});

test('Platform Admin governance reads SQL accounts and publications and preserves grants and participant evidence', async () => {
  const prefix = 'admin-governance';
  const f = await outdoorFixture(prefix,['admin','member','coach','supervisor']);
  await sqlAdmin(prefix+'-admin');
  await confirmStaffTestEmail([prefix+'-coach',prefix+'-supervisor']);
  const adminApi = '/api/admin/';
  const read = async path => saved(await f.accounts.admin.request(adminApi+path));
  const write = (path,body) => f.send('admin',adminApi+path,body);
  assert.equal((await session().request(adminApi+'overview')).status,401);
  assert.equal((await session().request('/admin?legacy=1')).status,302);
  for (const account of ['member','rep','coach','supervisor']) {
    assert.equal((await f.accounts[account].request(adminApi+'overview')).status,403);
    assert.equal((await f.accounts[account].request('/admin?demo=1&admin=true')).status,403);
    assert.equal((await f.accounts[account].request('/admin?legacy=1')).status,403);
  }
  const initiative = await admissionDraft(f.accounts.rep,f.tokens.rep,f.north,'Governed Study Initiative');
  const application = await groupAdmission(f.accounts.rep,f.tokens.rep,f.accounts.member,f.tokens.member,initiative);
  await groupStaff(f.accounts.rep,f.tokens.rep,f.accounts.coach,f.tokens.coach,prefix+'-coach',initiative,'Coach');
  await groupStaff(f.accounts.rep,f.tokens.rep,f.accounts.supervisor,f.tokens.supervisor,prefix+'-supervisor',initiative,'Supervisor');
  for (const account of ['coach','supervisor','rep']) {
    assert.equal((await f.accounts[account].request(adminApi+'accounts')).status,403);
    assert.equal((await f.accounts[account].request(adminApi+'resources/initiatives')).status,403);
    assert.equal((await f.accounts[account].request('/api/community/moderation')).status,403);
  }

  const exact = await read('accounts?q='+encodeURIComponent(prefix+'-coach@example.test')+'&status=Active');
  assert.deepEqual(exact.items.map(row=>row.displayName),[prefix+'-coach']);
  const coachId = exact.items[0].id;
  const accountPath = 'accounts/'+coachId;
  const coach = await read(accountPath);
  assert.ok(coach.grants.some(grant=>grant.role==='Initiative Coach' && grant.effective));
  assert.equal(coach.canSuspend,true);
  assert.doesNotMatch(JSON.stringify(coach),/passwordHash|securityStamp|setupAnswersJson|shieldSettingsJson/i);
  const self = (await read('accounts?q='+prefix+'-admin')).items.find(row=>row.isAdmin);
  assert.equal((await read('accounts/'+self.id)).canSuspend,false);
  assert.equal((await write('accounts/'+self.id+'/suspend',{version:0,reason:'Should be denied.'})).status,404);
  assert.equal((await write(accountPath+'/suspend',{version:coach.version,reason:' '})).status,400);
  const suspendAccount = () => write(accountPath+'/suspend',{version:coach.version,reason:'Account access review.'});
  const suspensions = await Promise.all([suspendAccount(),suspendAccount()]);
  assert.deepEqual(suspensions.map(response=>response.status).sort(),[204,409]);
  assert.equal((await f.accounts.coach.request('/api/initiative-staff/mine')).status,401);
  const suspended = await read(accountPath);
  assert.equal(suspended.status,'Suspended');
  assert.ok(suspended.grants.some(grant=>grant.role==='Initiative Coach' && grant.status==='Active' && !grant.effective));
  assert.equal((await f.accounts.admin.request(adminApi+accountPath+'/restore',{method:'POST'})).status,400);
  assert.equal((await write(accountPath+'/restore',{version:suspended.version,reason:'Access review complete.'})).status,204);
  assert.equal((await f.accounts.coach.request('/api/initiative-staff/mine')).status,401);
  const coachAgain = session();
  await coachAgain.signIn(prefix+'-coach',false);
  assert.equal((await coachAgain.request('/api/initiative-staff/mine')).status,200);
  const restoredAccount = await read(accountPath);
  assert.deepEqual(restoredAccount.grants,coach.grants);
  assert.deepEqual(restoredAccount.history.map(row=>[row.action,row.beforeStatus,row.afterStatus,row.actor]),[
    ['RestoreAccount','Suspended','Active',prefix+'-admin'],['SuspendAccount','Active','Suspended',prefix+'-admin']
  ]);

  const owned = await saved(await f.accounts.rep.request(ownerApi+'/'+initiative));
  await saved(await f.send('rep',ownerApi+'/'+initiative+'/status/RegistrationClosed',{version:owned.initiative.version}));
  const initiativePath = 'resources/initiatives/'+initiative;
  const published = await read(initiativePath);
  assert.equal(published.resource.organizer,prefix+' North');
  assert.equal(published.resource.status,'RegistrationClosed');
  assert.equal(published.issues,null);
  assert.ok((await read('resources/initiatives?q=Governed%20Study')).items.some(item=>item.id===initiative));
  const transition = (path,state,version,reason='Governance review.') => write(path+'/'+state,{version,reason});
  await saved(await transition(initiativePath,'suspend',published.version));
  assert.equal((await transition(initiativePath,'suspend',published.version)).status,409);
  assert.equal((await f.send('rep',adminApi+initiativePath+'/restore',{version:published.version,reason:'Outside scope.'})).status,403);
  const hidden = await read(initiativePath);
  assert.equal(hidden.restoreTo,'RegistrationClosed');
  assert.equal((await saved(await f.accounts.rep.request(ownerApi+'/'+initiative))).initiative.status,'Suspended');
  assert.equal((await saved(await f.accounts.member.request(exploreApi+'/'+initiative))).status,'Suspended');
  const kept = (await saved(await f.accounts.member.request('/api/initiative-applications/mine'))).find(row=>row.id===application.id);
  assert.equal(kept.status,'Accepted');
  assert.equal(kept.initiativeStatus,'Suspended');
  assert.ok(!(await saved(await f.accounts.member.request(exploreApi))).some(row=>row.id===initiative));
  await saved(await transition(initiativePath,'restore',hidden.version));
  assert.equal((await read(initiativePath)).resource.status,'RegistrationClosed');
  assert.equal((await saved(await f.accounts.member.request(exploreApi+'/'+initiative))).registration,'Closed');

  const activityId = randomUUID();
  const activityDraft = outdoorDraft('Governed Nature Trip');
  activityDraft.sessions[0].checkInPolicy = {mode:'window',before:20,after:30};
  const draft = await saved(await f.put(activityId,activityDraft));
  await saved(await f.publish(activityId,draft.version));
  const booking = await saved(await f.book('member',activityId));
  const a = outdoorAttendance(activityId);
  const sessionId = (await saved(await f.accounts.rep.request(a+'/owned'))).sessions[0].id;
  const invite = await inviteOutdoor(f,prefix,activityId,'supervisor');
  await saved(await f.send('supervisor',outdoorStaffApi+'/invitation/'+activityId+'/'+invite.id+'/accept',{token:invite.token}));
  await saved(await f.send('rep',fieldSession(activityId,sessionId)+'/duty/'+invite.id,{active:true},'PUT'));
  await fieldWindow(sessionId);
  const manual = {method:'Manual',status:'Present',reason:'Verified the original booking at the venue.'};
  const attendance = fieldBooking(activityId,sessionId,booking.id)+'/record';
  assert.equal((await f.send('admin',attendance,manual)).status,404);
  await saved(await f.send('supervisor',attendance,manual));
  await sql(`INSERT provider.ProviderIncident(ExperienceId,ReportedByPersonId,Summary,OccurredAtUtc,Status)
    SELECT e.Id,p.Id,'Sensitive incident text',SYSUTCDATETIME(),'Open' FROM provider.Experience e CROSS JOIN iam.Person p
    WHERE e.PublicId='${activityId}' AND p.NormalizedEmail=UPPER('${prefix}-rep@example.test')`);
  const activityPath = 'resources/activities/'+activityId;
  const activity = await read(activityPath);
  assert.equal(activity.resource.organizer,prefix+' North');
  assert.deepEqual(activity.issues,{Open:1});
  assert.doesNotMatch(JSON.stringify(activity),/Sensitive incident text/);
  assert.equal((await f.accounts.admin.request(adminApi+'resources/providers')).status,404);
  assert.equal((await f.accounts.admin.request(adminApi+'resources/initiatives/'+activityId)).status,404);
  await saved(await transition(activityPath,'suspend',activity.version));
  const suspendedActivity = await read(activityPath);
  assert.equal(suspendedActivity.resource.status,'Suspended');
  assert.equal((await saved(await f.accounts.rep.request(f.owner+'/'+activityId))).activities[0].status,'Suspended');
  assert.equal((await f.accounts.supervisor.request(a+'/assigned')).status,404);
  assert.equal((await f.book('other',activityId)).status,409);
  const mine = await saved(await f.accounts.member.request(outdoorApi+'/mine'));
  assert.equal(mine.bookings.find(row=>row.activityId===activityId).booking.id,booking.id);
  assert.equal(mine.bookings.find(row=>row.activityId===activityId).activityStatus,'Suspended');
  assert.ok(mine.notices.some(row=>row.bookingId===booking.id && row.templateCode==='OutdoorActivity.ActivitySuspended'));
  assert.equal((await saved(await f.accounts.member.request(a+'/mine/'+booking.id))).sessions[0].status,'Present');
  await saved(await transition(activityPath,'restore',suspendedActivity.version));
  assert.ok((await saved(await f.accounts.member.request(outdoorApi+'/discover'))).some(row=>row.id===activityId));
  const evidence = await saved(await f.accounts.rep.request(a+'/owned'));
  assert.equal(evidence.sessions[0].roster[0].history.length,1);
  assert.equal(evidence.confirmed,1);
  const history = await read('audit?kind=provider.Experience');
  assert.ok(history.items.some(row=>row.action==='SuspendPublication' && row.afterStatus==='Suspended' && row.actor===prefix+'-admin'));
  assert.ok(history.items.some(row=>row.action==='RestorePublication' && row.afterStatus==='Published'));

  const post = await f.send('member','/api/community/posts',{category:'progress',title:'Admin counts fixture',
    message:'A saved post to review.',requestId:randomUUID()});
  assert.equal(post.status,201);
  const moderation = await saved(await f.accounts.admin.request('/api/community/moderation?view=queue'));
  const overview = await read('overview');
  assert.equal(overview.community.pendingPosts,moderation.counts.posts);
  assert.equal(overview.community.openReports,moderation.counts.reports);
  assert.ok(overview.community.pendingPosts > 0);
  assert.equal(String(overview.accounts.Active),await sql("SELECT COUNT(*) FROM iam.Person p JOIN dbo.AspNetUsers u ON u.PersonId=p.Id WHERE p.Status='Active'"));
  assert.equal(String(overview.institutions.Verified),await sql("SELECT COUNT(*) FROM org.Organization WHERE Kind='Institution' AND Status='Verified'"));
  assert.equal(String(overview.activities.Published),await sql("SELECT COUNT(*) FROM provider.Experience WHERE Status='Published'"));
});

const inboxApi = '/api/notifications';
const inbox = account => account.request(inboxApi).then(saved);
const noticeDetail = (account,id) => account.request(`${inboxApi}/${id}`).then(saved);

test('SQL notification inbox preserves ownership, read state, real events and current resource access', async () => {
  const prefix = 'notification-sql';
  const f = await workFixture(prefix);
  const admin = session();
  await admin.signIn(prefix+'-admin');
  await sqlAdmin(prefix+'-admin');
  const adminToken = await communityToken(admin);
  const list = await inbox(f.student);
  assert.equal(list.items.length,1);
  assert.equal(list.unread,1);
  assert.equal(list.items[0].text,'Your application was accepted.');
  const application = list.items[0];
  const read = (account,token,id) => command(account,token,`${inboxApi}/${id}/read`,{});
  assert.match((await noticeDetail(f.student,application.id)).link,new RegExp(`application=${f.admission.id}#my-initiatives$`));
  assert.equal((await session().request(inboxApi)).status,401);
  assert.equal((await session().request(inboxApi+'/unread')).status,401);
  assert.equal((await f.other.request(`${inboxApi}/${application.id}`)).status,404);
  assert.equal((await read(f.other,f.otherToken,application.id)).status,404);
  assert.equal((await f.student.request(inboxApi+'?pageSize=100')).status,400);
  assert.equal((await f.student.request(`${inboxApi}/${application.id}/read`,{method:'POST'})).status,400);
  const studentId = Number(await sql(`SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('${prefix}-student@example.test')`));
  assert.deepEqual((await saved(await f.other.request(inboxApi+'?personId='+studentId))).items,[]);
  const duplicate = await command(f.rep,f.repToken,admissionPath(f.initiative,f.admission.id)+'/approve',{version:f.admission.version});
  assert.equal(duplicate.status,409);
  assert.equal((await inbox(f.student)).unread,1);

  const event = await attendanceFixture(f,'Notification workshop',['InPerson','Online']);
  const managed = sessionsFor(f.initiative)+'/'+event.id;
  const prior = await saved(await f.rep.request(managed));
  const changed = sessionDraft({title:'Notification workshop',publish:true,onlineCapacity:10,inPersonCapacity:10,
    endsAt:futureDate(9)+'T17:00',version:prior.session.version,reason:'Restricted organizer reason'});
  await saved(await command(f.rep,f.repToken,managed,changed,'PUT'));
  await saved(await command(f.rep,f.repToken,managed,changed,'PUT'));
  assert.equal((await command(f.other,f.otherToken,managed,changed,'PUT')).status,404);
  const student = await inbox(f.student), peer = await inbox(f.peer);
  assert.equal(student.items.filter(row=>row.title==='Session rescheduled').length,1);
  assert.equal(peer.items.filter(row=>row.title==='Session rescheduled').length,1);
  const rescheduled = student.items.find(row=>row.title==='Session rescheduled');
  assert.doesNotMatch(JSON.stringify(student),/Restricted organizer reason|meet.google.com|ParamsJson|token/i);
  assert.match((await noticeDetail(f.student,rescheduled.id)).link,new RegExp(`session=${event.id}#my-registrations$`));
  const linked = await f.student.request(`${inboxApi}/${rescheduled.id}/open`);
  assert.equal(linked.status,302);
  assert.match(linked.headers.get('location'),new RegExp(`session=${event.id}#my-registrations$`));
  assert.equal((await f.other.request(`${inboxApi}/${rescheduled.id}/open`)).status,404);
  const eventSource = await sql(`SELECT CONCAT(COUNT(*),'|',COUNT(DISTINCT EventPublicId)) FROM ops.Notification
    WHERE ResourceId=(SELECT Id FROM session.Session WHERE PublicId='${event.id}') AND ResourceKind='session.Session' AND TemplateCode='SessionRescheduled'`);
  assert.equal(eventSource,'2|1');
  // Registration also creates confirmation and link notices, so page through the whole inbox: pages must
  // follow the same newest-first order as the full list, and the reschedule precedes the older decision.
  const order = (await saved(await f.student.request(inboxApi+'?pageSize=20'))).items.map(row=>row.id);
  const page = await saved(await f.student.request(inboxApi+'?pageSize=1'));
  assert.equal(page.hasMore,true);
  assert.equal(page.items[0].id,order[0]);
  assert.equal((await saved(await f.student.request(inboxApi+'?pageSize=1&page=2'))).items[0].id,order[1]);
  assert.ok(order.indexOf(rescheduled.id) >= 0 && order.indexOf(rescheduled.id) < order.indexOf(application.id));

  const marks = await Promise.all([read(f.student,f.studentToken,application.id),read(f.student,f.studentToken,application.id)]);
  assert.deepEqual(marks.map(row=>row.status),[204,204]);
  const opened = await noticeDetail(f.student,application.id);
  assert.equal(opened.notification.status,'Read');
  assert.ok(opened.notification.readAtUtc);
  const again = session();
  await again.signIn(prefix+'-student',false);
  assert.deepEqual((await noticeDetail(again,application.id)).notification,opened.notification);

  const initiativePath = '/api/admin/resources/initiatives/'+f.initiative;
  const current = await saved(await admin.request(initiativePath));
  await saved(await command(admin,adminToken,initiativePath+'/suspend',{version:current.version,reason:'Private governance review'}));
  assert.equal((await f.student.request(`${inboxApi}/${rescheduled.id}/open`)).status,404);
  assert.equal((await noticeDetail(f.student,rescheduled.id)).link,null);
  assert.equal((await noticeDetail(f.student,application.id)).link,null);
  assert.ok((await inbox(f.student)).items.some(row=>row.title==='Initiative suspended'));
  const suspended = await saved(await admin.request(initiativePath));
  await saved(await command(admin,adminToken,initiativePath+'/restore',{version:suspended.version,reason:'Review complete'}));
  assert.ok((await noticeDetail(f.student,rescheduled.id)).link);

  const appointment = (await inbox(f.coach)).items.find(row=>row.title==='Staff appointment accepted');
  assert.match((await noticeDetail(f.coach,appointment.id)).link,/mentor\/dashboard\?initiative=/);
  assert.equal((await f.otherCoach.request(`${inboxApi}/${appointment.id}`)).status,404);
  const revoke = () => command(f.rep,f.repToken,staffOwned(f.initiative)+'/'+f.coachId+'/revoke',{reason:'Internal staffing note'});
  await saved(await revoke());
  await saved(await revoke());
  const staffNotices = await inbox(f.coach);
  assert.equal(staffNotices.items.filter(row=>row.title==='Staff appointment revoked').length,1);
  assert.doesNotMatch(JSON.stringify(staffNotices),/Internal staffing note|@example|token/i);
  assert.equal((await noticeDetail(f.coach,appointment.id)).link,null);
  const supervisorNotice = (await inbox(f.supervisor)).items.find(row=>row.title==='Staff appointment accepted');
  const staff = await saved(await f.rep.request(staffOwned(f.initiative)));
  const supervisor = staff.appointments.find(row=>row.appointment.role==='Supervisor').appointment.id;
  await saved(await command(f.rep,f.repToken,staffOwned(f.initiative)+'/'+supervisor+'/revoke',{reason:'Assignment ended'}));
  assert.equal((await noticeDetail(f.supervisor,supervisorNotice.id)).link,null);

  const f2 = await outdoorFixture('notification-outdoor',['member','queued']);
  const activity = randomUUID(), draft = await saved(await f2.put(activity,outdoorDraft('Notification trip')));
  await saved(await f2.publish(activity,draft.version));
  const first = await saved(await f2.book('member',activity));
  await saved(await f2.book('queued',activity,{joinWaitingList:true}));
  await saved(await f2.respond('member',activity,first.id,'cancel'));
  assert.equal((await f2.respond('member',activity,first.id,'cancel')).status,409);
  assert.deepEqual((await inbox(f2.accounts.member)).items.map(row=>row.title),['Outdoor booking cancelled','Outdoor booking confirmed']);
  const offer = (await inbox(f2.accounts.queued)).items.find(row=>row.title==='Outdoor seat offered');
  assert.match((await noticeDetail(f2.accounts.queued,offer.id)).link,/booking=.*#my-bookings$/);
  assert.equal((await f2.accounts.member.request(`${inboxApi}/${offer.id}`)).status,404);

  await sql(`DECLARE @person bigint=(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('${prefix}-student@example.test'));
    INSERT ops.Notification(RecipientPersonId,EventPublicId,TemplateCode,ResourceKind,Status) VALUES
      (@person,NEWID(),'NeverShowPending','fixture','Pending'),(@person,NEWID(),'NeverShowWithdrawn','fixture','Withdrawn');`);
  const person = `(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('${prefix}-student@example.test'))`;
  const count = await saved(await again.request(inboxApi+'/unread'));
  assert.equal(String(count.unread),await sql(`SELECT COUNT(*) FROM ops.Notification WHERE RecipientPersonId=${person} AND Status='Ready'`));
  const freshToken = await communityToken(again);
  assert.equal((await saved(await command(again,freshToken,inboxApi+'/read-all',{}))).marked,count.unread);
  assert.equal((await saved(await command(again,freshToken,inboxApi+'/read-all',{}))).marked,0);
  assert.equal((await inbox(again)).unread,0);
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.Notification WHERE RecipientPersonId=${person} AND Status IN ('Pending','Withdrawn')`),'2');
  await sql(`UPDATE iam.Person SET Status='Suspended' WHERE Id=${person}`);
  assert.equal((await again.request(inboxApi)).status,401);
});

test('Member bell and authorized workspace inboxes share SQL notifications in separate browsers', async () => {
  const prefix = 'notification-browser';
  const f = await workFixture(prefix);
  await finishSetup(f.student);
  const admin = session();
  await admin.signIn(prefix+'-admin');
  await sqlAdmin(prefix+'-admin');
  const browser = await chromium.launch({headless:true});
  const root = origin+'/workspaces?partner=live#/';
  const nav = {waitUntil:'domcontentloaded'};
  const scope = '?initiative='+f.initiative;
  async function tab(account,width=1160) {
    const context = await browser.newContext({viewport:{width,height:820},reducedMotion:'reduce'});
    await context.addCookies([{name:'DeepSproutAuth',value:account.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    return page;
  }
  try {
    const member = await tab(f.student,390), student = await tab(f.student), coach = await tab(f.coach), supervisor = await tab(f.supervisor);
    await member.goto(origin+explorePage,nav);
    const bell = member.getByRole('button',{name:'Notifications (1 unread)'});
    await bell.click();
    const panel = member.locator('#member-notification-panel');
    await panel.getByText('Your application was accepted.').waitFor();
    await student.goto(root+'student/dashboard'+scope,nav);
    await student.getByRole('link',{name:'Notifications (1 unread)'}).click();
    await student.getByText('Your application was accepted.').waitFor();

    await member.route('**/api/notifications/*/read',route=>route.fulfill({status:503,body:'Unavailable'}));
    await panel.getByRole('button',{name:'Mark as read',exact:true}).click();
    await panel.getByRole('alert').filter({hasText:/could not be loaded or saved/}).waitFor();
    await panel.getByText('1 unread').waitFor();
    await member.unroute('**/api/notifications/*/read');
    await panel.getByRole('button',{name:'Open update'}).click();
    await panel.getByText('0 unread').waitFor();
    await student.reload(nav);
    await student.getByText('0 unread').waitFor();
    await panel.getByRole('link',{name:'Open related record'}).click();
    await member.locator(`[data-sql-details="${f.admission.id}"][open]`).waitFor();

    await coach.goto(root+'mentor/notifications'+scope,nav);
    await coach.getByText('Staff appointment accepted').waitFor();
    assert.equal(await coach.getByText('Your application was accepted.').count(),0);
    await supervisor.goto(root+'supervisor/dashboard'+scope,nav);
    await supervisor.getByRole('link',{name:'Notifications (1 unread)'}).click();
    await supervisor.getByText('Staff appointment accepted').waitFor();
    await saved(await command(f.rep,f.repToken,staffOwned(f.initiative)+'/'+f.coachId+'/revoke',{reason:'This reason is restricted'}));
    await coach.reload(nav);
    const old = coach.locator('.notice-row').filter({hasText:'Staff appointment accepted'});
    await old.getByRole('button',{name:'Open update'}).click();
    await old.getByText('The related record is unavailable.').waitFor();
    await coach.getByText('Staff appointment revoked').waitFor();
    assert.equal(await coach.getByText('This reason is restricted').count(),0);

    const rep = await tab(f.rep), platform = await tab(admin);
    await rep.goto(root+'organization/notifications?institution='+f.north,nav);
    await rep.getByText('No in-app updates yet.').waitFor();
    await platform.goto(origin+'/workspaces?community=live#/admin/notifications',nav);
    await platform.getByText('No in-app updates yet.').waitFor();
  } finally { await browser.close(); }
});

test('Platform Admin reports count separate V5 facts and export only the selected aggregate scope', async () => {
  const prefix = 'admin-reports-sql';
  const f = await workFixture(prefix);
  const admin = session();
  await admin.signIn(prefix+'-admin');
  await sqlAdmin(prefix+'-admin');
  const token = await communityToken(admin);
  const root = '/api/admin/reports';
  const read = (report,filters={}) => admin.request(root+'/'+report+'?'+new URLSearchParams(filters)).then(saved);
  const counts = async (report,filters) => Object.fromEntries((await read(report,filters)).totals.map(row=>[row.bucket,row.count]));
  const exportReport = (report,filters) => command(admin,token,root+'/'+report+'/export',filters);
  const scope = {institution:f.north,initiative:f.initiative};
  for (const account of [f.student,f.rep,f.coach,f.supervisor]) {
    assert.equal((await account.request(root+'/accounts')).status,403);
    assert.equal((await command(account,await communityToken(account),root+'/initiatives/export',scope)).status,403);
  }
  assert.equal((await session().request(root)).status,401);
  assert.equal((await session().request(root+'/accounts/export')).status,405);
  assert.equal((await admin.request(root+'/accounts/export',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,400);
  assert.equal((await exportReport('initiatives',{institutionId:f.north})).status,400);
  assert.equal((await command(admin,token,root+'/initiatives/export?institution='+f.north,{})).status,400);
  assert.equal((await admin.request(root+'/initiatives?institution='+f.south+'&initiative='+f.initiative)).status,404);
  assert.equal((await exportReport('initiatives',{institution:f.south,initiative:f.initiative})).status,404);
  for (const query of ['from=2025-01-01','from=2025-01-01&to=2027-01-01','from=2025-02-01&to=2025-01-01',
    'from=2025-01-01&to=9999-12-31','status=Present','activityType=Camp','institution='+f.north])
    assert.equal((await admin.request(root+'/accounts?'+query)).status,400,query);

  await sql(`UPDATE iam.Person SET CreatedAtUtc='2025-03-10T23:59:59.997',Status='Suspended' WHERE NormalizedEmail=UPPER('${prefix}-other-coach@example.test');
    UPDATE iam.Person SET CreatedAtUtc='2025-03-11T00:00:00.000' WHERE NormalizedEmail=UPPER('${prefix}-peer@example.test');
    DECLARE @rep bigint=(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('${prefix}-rep@example.test'));
    INSERT org.VerificationCase(Kind,OrganizationId,ApplicantPersonId,Status,ClaimJson,SubmittedAtUtc)
      SELECT 'Institution',Id,@rep,'Submitted',N'{}',SYSUTCDATETIME() FROM org.Organization WHERE PublicId='${f.north}';
    INSERT org.VerificationCase(Kind,OrganizationId,ApplicantPersonId,Status,ClaimJson,SubmittedAtUtc)
      SELECT 'Institution',Id,@rep,'Rejected',N'{}',SYSUTCDATETIME() FROM org.Organization WHERE PublicId='${f.south}';
    INSERT ops.AuditEvent(ActorPersonId,ActorCapacity,ResourceKind,ResourceId,[Action],BeforeStatus,AfterStatus,Reason,AtUtc)
      SELECT p.Id,'Admin','org.VerificationCase',v.Id,'Decision','Submitted','Rejected','Restricted decision explanation',SYSUTCDATETIME()
      FROM org.VerificationCase v JOIN org.Organization o ON o.Id=v.OrganizationId CROSS JOIN iam.Person p
      WHERE o.PublicId='${f.south}' AND p.NormalizedEmail=UPPER('${prefix}-admin@example.test');`);
  const exactDay = {from:'2025-03-10',to:'2025-03-10'};
  assert.deepEqual(await counts('accounts',exactDay),{Suspended:1});
  assert.deepEqual(await counts('registration-trend',exactDay),{'2025-03':1});
  assert.deepEqual(await counts('accounts',{...exactDay,status:'Active'}),{});
  const accountTotal = (await read('accounts')).totals.reduce((sum,row)=>sum+row.count,0);
  assert.equal(accountTotal,Number(await sql('SELECT COUNT(*) FROM iam.Person p JOIN dbo.AspNetUsers u ON p.Id=u.PersonId')));
  assert.deepEqual(await counts('institution-applications',{institution:f.north}),{Submitted:1});
  assert.deepEqual(await counts('institution-applications',{institution:f.south}),{Rejected:1});
  assert.deepEqual(await counts('institution-decisions',{institution:f.south}),{Rejected:1});
  assert.deepEqual(await counts('institutions',{institution:f.north}),{Verified:1});
  await admissionDraft(f.rep,f.repToken,f.north,'Reports draft',{},false);
  assert.deepEqual(await counts('initiatives',{institution:f.north}),{Draft:1,Published:1});
  assert.deepEqual(await counts('initiative-applications',scope),{Accepted:2});
  assert.deepEqual(await counts('initiative-applications',{institution:f.south}),{});
  const options = await saved(await admin.request(root+'/scopes?institution='+f.north));
  assert.ok(options.initiatives.some(row=>row.id === f.initiative));
  assert.ok(options.initiatives.some(row=>row.status === 'Draft'));
  assert.ok(options.initiatives.every(row=>row.id !== f.foreign));

  const event = await attendanceFixture(f,'Report facts',['InPerson','Online']);
  await setAttendanceWindow(f,event.id);
  await saved(await event.assign(true));
  const record = (index,status) => command(f.supervisor,f.superToken,event.url+'/registrations/'+event.registrations[index].id+'/record',
    {status,method:'Manual',reason:'Attendance fixture reason for reporting'});
  await saved(await record(0,'Present'));
  await setAttendanceWindow(f,event.id,-30);
  await saved(await record(1,'Absent'));
  const excuse = await saved(await command(f.peer,f.peerToken,event.url+'/excuse',
    {registrationId:event.registrations[1].id,reason:'Restricted personal absence explanation'}));
  const pending = await saved(await command(f.supervisor,f.superToken,event.url+'/excuses/'+excuse.id+'/recommend',
    {decision:'Accept',reason:'Restricted staff recommendation',version:excuse.version}));
  await saved(await command(f.rep,f.repToken,event.url+'/excuses/'+excuse.id+'/decide',
    {decision:'Accepted',reason:'Restricted staff decision',version:pending.version}));
  // The builder's planned "Study session" card is saved as a Draft session; the report keeps it in its own bucket.
  assert.deepEqual(await counts('sessions',scope),{Draft:1,Published:1});
  assert.equal(await sql(`SELECT s.Title FROM session.Session s JOIN institution.Initiative i ON i.Id=s.InitiativeId
    WHERE i.PublicId='${f.initiative}' AND s.Status='Draft'`),'Study session');
  assert.deepEqual(await counts('session-registrations',scope),{Confirmed:2});
  assert.deepEqual(await counts('session-attendance',scope),{Absent:1,Present:1});
  assert.deepEqual(await counts('session-excuses',scope),{Accepted:1});
  assert.deepEqual(await counts('session-attendance',{institution:f.south}),{});

  const outdoors = await outdoorFixture('admin-reports-outdoor',['member','second','queued','offered']);
  const camp = randomUUID(), draft = await saved(await outdoors.put(camp,fieldCamp('Reporting field camp')));
  await saved(await outdoors.publish(camp,draft.version));
  const first = await saved(await outdoors.book('member',camp,{mode:'Hybrid'}));
  await saved(await outdoors.book('second',camp,{mode:'Hybrid'}));
  const outdoorScope = {institution:outdoors.north,activityType:'Camp'};
  assert.deepEqual(await counts('camp-completion',outdoorScope),{});
  await sql(`DECLARE @camp bigint=(SELECT Id FROM provider.Experience WHERE PublicId='${camp}');
    DECLARE @rep bigint=(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('admin-reports-outdoor-rep@example.test'));
    INSERT provider.ExperienceBooking(ExperienceId,PersonId,RevisionId,Status,Mode,ConsentAtUtc,BookedAtUtc,QueuedAtUtc,OfferedAtUtc,OfferExpiresAtUtc)
      SELECT e.Id,p.Id,e.CurrentRevisionId,CASE WHEN p.NormalizedEmail LIKE '%OFFERED@%' THEN 'Offered' ELSE 'Queued' END,'Hybrid',
      SYSUTCDATETIME(),SYSUTCDATETIME(),SYSUTCDATETIME(),SYSUTCDATETIME(),DATEADD(hour,24,SYSUTCDATETIME())
      FROM provider.Experience e CROSS JOIN iam.Person p WHERE e.Id=@camp AND p.NormalizedEmail IN
      ('ADMIN-REPORTS-OUTDOOR-QUEUED@EXAMPLE.TEST','ADMIN-REPORTS-OUTDOOR-OFFERED@EXAMPLE.TEST');
    INSERT session.Attendance(SessionId,PersonId,BookingId,Status,Method,RecordedByPersonId,RecordedAtUtc)
      SELECT TOP 1 s.Id,b.PersonId,b.Id,'Present','BookingCode',@rep,SYSUTCDATETIME()
      FROM provider.ExperienceBooking b JOIN session.Session s ON s.ExperienceId=b.ExperienceId
      WHERE b.PublicId='${first.id}' ORDER BY s.Id;
    INSERT session.Completion(Kind,PersonId,BookingId,Status,EvaluatorPersonId,EvaluatedAtUtc)
      SELECT 'Camp',PersonId,Id,'Completed',@rep,SYSUTCDATETIME() FROM provider.ExperienceBooking WHERE PublicId='${first.id}';`);
  assert.deepEqual(await counts('activities',outdoorScope),{Published:1});
  assert.deepEqual(await counts('activity-bookings',outdoorScope),{Confirmed:2,Offered:1,Queued:1});
  assert.deepEqual(await counts('seat-offers',outdoorScope),{Offered:1});
  assert.deepEqual(await counts('activity-attendance',outdoorScope),{Present:1});
  assert.deepEqual(await counts('camp-completion',outdoorScope),{Completed:1});
  assert.deepEqual(await counts('activities',{...outdoorScope,activityType:'Experience'}),{});

  const postResponse = await command(f.student,f.studentToken,communityApi+'/posts',{
    category:'progress',title:'Reporting fixture post',message:'Community content stays in moderation.',requestId:randomUUID()});
  assert.equal(postResponse.status,201,await postResponse.clone().text());
  const post = await postResponse.json();
  const moderation = communityApi+'/moderation/posts/'+post.id;
  const original = (await saved(await admin.request(moderation))).posts[0];
  const official = await command(admin,token,moderation,
    {status:'Published',reason:'Publish the reporting fixture.',expectedRevision:original.revision},'PATCH');
  assert.equal(official.status,204,await official.text());
  assert.ok((await counts('community-decisions',{status:'Published'})).Published >= 1);
  const overview = await saved(await admin.request('/api/admin/overview'));
  assert.equal((await counts('community-posts')).Draft || 0,overview.community.pendingPosts);
  const reports = await counts('community-reports');
  assert.equal((reports.Submitted || 0)+(reports.Reviewing || 0),overview.community.openReports);
  const day = futureDate(0), period = {from:day,to:day,submit:true};
  const coachId = randomUUID(), supervisorId = randomUUID();
  const base = role => `${reportApi}/${role}/${f.initiative}`;
  const coachReport = await saved(await groupPut(f.coach,f.coachToken,base('Coach')+'/'+coachId,
    {...period,groupId:f.groupId,observations:'Restricted Coach report narrative'}));
  await saved(await command(f.supervisor,f.superToken,base('Supervisor')+'/'+coachId+'/review',
    {version:coachReport.version,note:'Restricted staff review note'}));
  await saved(await groupPut(f.supervisor,f.superToken,base('Supervisor')+'/'+supervisorId,
    {...period,observations:'Restricted Supervisor narrative',coachReportIds:[coachId]}));
  const inbox = await read('institution-inbox',scope);
  assert.equal(inbox.sources.find(row=>row.id===coachId).includedIn,supervisorId);
  assert.equal(inbox.sources.find(row=>row.id===coachId).author,f.names[2]);
  assert.equal(inbox.sources.find(row=>row.id===supervisorId).initiativeId,f.initiative);
  assert.deepEqual((await read('institution-inbox',{institution:f.south})).sources,[]);
  assert.doesNotMatch(JSON.stringify(inbox),/Restricted|BodyJson|ReviewJson|MetricsSnapshotJson|Recovery|Shield/i);
  for (const spec of await saved(await admin.request(root))) await read(spec.id);

  await sql(`UPDATE org.Organization SET Name=CONCAT(N'  =SUM(1,2),',NCHAR(34),N'Reports',NCHAR(34)) WHERE PublicId='${f.north}'`);
  const csvResponse = await exportReport('session-attendance',{...scope,status:'Absent'});
  assert.equal(csvResponse.status,200,await csvResponse.clone().text());
  assert.match(csvResponse.headers.get('content-type'),/^text\/csv/);
  assert.match(csvResponse.headers.get('content-disposition'),/attachment.*deepsprout-session-attendance\.csv/);
  assert.match(csvResponse.headers.get('cache-control'),/no-store/);
  const csv = await csvResponse.text();
  assert.match(csv,/"'  =SUM\(1,2\),""Reports"""/);
  assert.match(csv,/"Absent","Absent",1\r\n$/);
  assert.doesNotMatch(csv,/Present|Restricted|@example\.test|Foreign Institution|Token|Secret/i);
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.AuditEvent WHERE ResourceKind='admin.ReportExport' AND Action='ExportReport'
    AND JSON_VALUE(DetailJson,'$.report')='session-attendance' AND JSON_VALUE(DetailJson,'$.Status')='Absent'`),'1');
  const audit = await saved(await admin.request('/api/admin/audit?kind=admin.ReportExport'));
  assert.ok(audit.items.some(row=>row.action==='ExportReport' && row.actor===prefix+'-admin'));
  assert.deepEqual(await counts('session-attendance',scope),{Absent:1,Present:1});
  await sql(`UPDATE iam.Person SET PlatformRole=NULL WHERE NormalizedEmail=UPPER('${prefix}-admin@example.test')`);
  assert.equal((await admin.request(root+'/accounts')).status,403);
  assert.equal((await exportReport('accounts',{})).status,403);
  await sql(`UPDATE iam.Person SET PlatformRole='Admin',Status='Suspended' WHERE NormalizedEmail=UPPER('${prefix}-admin@example.test')`);
  assert.equal((await admin.request(root+'/accounts')).status,401);
});

test('Platform Admin Reports preserve scoped browser filters and download a secure server CSV', async () => {
  const name = 'admin-reports-browser', admin = session();
  await admin.signIn(name);
  await sqlAdmin(name);
  const org = Number(await sql(`INSERT org.Organization(Kind,Name,Status,CountryCode) VALUES ('Institution','Browser Reports School','Verified','JO');
    SELECT CONVERT(int,SCOPE_IDENTITY())`));
  const institution = await sql(`SELECT LOWER(CONVERT(varchar(36),PublicId)) FROM org.Organization WHERE Id=${org}`);
  const browser = await chromium.launch({headless:true});
  const workspace = origin+'/workspaces?community=live#/admin/';
  const nav = {waitUntil:'domcontentloaded'};
  async function tab(account,width) {
    const context = await browser.newContext({viewport:{width,height:820},reducedMotion:'reduce'});
    await context.addCookies([{name:'DeepSproutAuth',value:account.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    return page;
  }
  try {
    const page = await tab(admin,1240);
    await page.goto(workspace+'overview',nav);
    await page.getByRole('link',{name:'Platform Reports',exact:true}).click();
    await page.getByRole('heading',{name:'Account status'}).waitFor();
    await page.getByRole('navigation',{name:'Report sections'}).getByRole('link',{name:'Institutions',exact:true}).click();
    await page.locator('select[name=report]').selectOption('institutions');
    await page.getByRole('button',{name:'Open report'}).click();
    await page.getByRole('heading',{name:'Institution status'}).waitFor();
    await page.getByLabel('Institution ID',{exact:true}).fill(institution);
    await page.locator('select[name=status]').selectOption('Verified');
    await page.getByRole('button',{name:'Apply filters'}).click();
    await page.getByText('Institution creation (UTC) · All dates · Browser Reports School · Status Verified').waitFor();
    await page.getByRole('row').filter({hasText:'Verified'}).getByRole('cell',{name:'1',exact:true}).waitFor();
    const download = page.waitForEvent('download');
    await page.getByRole('button',{name:'Download totals CSV'}).click();
    const file = await download;
    assert.equal(file.suggestedFilename(),'deepsprout-institutions.csv');
    const text = await readFile(await file.path(),'utf8');
    assert.match(text,/Browser Reports School/);
    assert.match(text,/"Verified","Verified",1/);

    const fresh = session();
    await fresh.signIn(name,false);
    const mobile = await tab(fresh,390);
    await mobile.goto(page.url(),nav);
    await mobile.getByText(/Browser Reports School/).waitFor();
    await mobile.reload(nav);
    await mobile.getByText(/Browser Reports School/).waitFor();
    assert.ok(await mobile.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1));
    await mobile.goto(workspace+'reports/institutions?institution='+institution+'&status=Applied',nav);
    await mobile.getByText('No records matched these filters.').waitFor();
    await mobile.goto(workspace+'reports/institutions?status=Present',nav);
    await mobile.getByRole('alert').filter({hasText:'Choose a status for this report.'}).waitFor();
    await mobile.route('**/api/admin/reports/accounts?*',route=>route.fulfill({status:503,body:'Unavailable'}));
    await mobile.goto(workspace+'reports/accounts',nav);
    await mobile.getByRole('alert').filter({hasText:/could not be loaded or saved/}).waitFor();
    await page.goto(origin+'/admin?legacy=1#/reports',nav);
    await page.getByRole('heading',{name:'Reports',exact:true}).waitFor();

    const ordinary = session();
    await ordinary.signIn(name+'-ordinary');
    const denied = await tab(ordinary,1000);
    await denied.addInitScript(()=>localStorage.setItem('deepsprout-admin-demo-session','active'));
    await denied.goto(origin+'/workspaces?demo=1&admin=true#/admin/reports',nav);
    await denied.getByRole('heading',{name:'Platform Admin access is required.'}).waitFor();
    assert.equal((await denied.request.get(origin+'/api/admin/reports/accounts')).status(),403);
  } finally { await browser.close(); }
});

test('Platform Admin content and practice catalog read V5 history and protect unapproved publication', async () => {
  const prefix = 'admin-content-sql';
  const f = await outdoorFixture(prefix,['admin','member','student','coach','supervisor']);
  const {admin,member,student,rep,coach,supervisor} = f.accounts;
  await sqlAdmin(prefix+'-admin');
  await confirmStaffTestEmail([prefix+'-coach',prefix+'-supervisor']);
  const initiative = await admissionDraft(rep,f.tokens.rep,f.north,'CMS Authorization Fixture');
  await groupAdmission(rep,f.tokens.rep,student,f.tokens.student,initiative);
  await groupStaff(rep,f.tokens.rep,coach,f.tokens.coach,prefix+'-coach',initiative,'Coach');
  await groupStaff(rep,f.tokens.rep,supervisor,f.tokens.supervisor,prefix+'-supervisor',initiative,'Supervisor');
  await sql(`UPDATE iam.Person SET IndividualEnabledAtUtc=NULL WHERE NormalizedEmail=UPPER('${prefix}-student@example.test')`);

  const target = 'landing.hero.lead';
  const releaseId = Number(await sql(`DECLARE @actor bigint=(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('${prefix}-admin@example.test'));
    INSERT governance.ContentRelease(TargetCode,VersionNo,Status,PayloadJson,PublishedByPersonId,PublishedAtUtc) VALUES
      ('${target}',1,'Superseded',JSON_MODIFY(N'{}','$.text','phase6b-old-payload'),@actor,SYSUTCDATETIME()),
      ('${target}',2,'Published',JSON_MODIFY(N'{}','$.text','phase6b-published-payload'),@actor,SYSUTCDATETIME()),
      ('${target}',3,'Draft',JSON_MODIFY(N'{}','$.text','phase6b-draft-payload'),NULL,NULL);
    DECLARE @release bigint=(SELECT Id FROM governance.ContentRelease WHERE TargetCode='${target}' AND VersionNo=2);
    INSERT ops.AuditEvent(ActorPersonId,ActorCapacity,ResourceKind,ResourceId,[Action],BeforeStatus,AfterStatus,Reason,AtUtc,DetailJson)
      VALUES(@actor,'Admin','ContentRelease',@release,'Publish','Draft','Published',N'Phase 6B fixture attribution',SYSUTCDATETIME(),JSON_MODIFY(N'{}','$.snapshot','phase6b-private-audit'));
    SELECT @release;`));
  const content = '/api/admin/content', catalog = '/api/admin/practice-catalog';
  const detailPath = content+'/'+releaseId;
  for (const endpoint of [content,detailPath,catalog,catalog+'/unknown-practice']) {
    assert.equal((await session().request(endpoint)).status,401);
    for (const account of [member,rep,coach,supervisor,student])
      assert.equal((await account.request(endpoint)).status,403);
  }
  assert.equal((await student.request('/admin?legacy=1')).status,403);
  assert.equal((await admin.request(content+'?status=Archived')).status,400);
  assert.equal((await admin.request(catalog+'?page=0')).status,400);
  assert.equal((await admin.request(content+'/0')).status,404);
  assert.equal((await admin.request(catalog+'/unknown-practice')).status,404);
  const historyResponse = await admin.request(detailPath);
  assert.match(historyResponse.headers.get('cache-control'),/no-store/);
  const history = await saved(historyResponse);
  assert.equal(history.release.publisher,prefix+'-admin');
  assert.deepEqual(history.versions.map(row=>[row.versionNo,row.status]),[[3,'Draft'],[2,'Published'],[1,'Superseded']]);
  assert.deepEqual(history.history.map(row=>[row.actor,row.beforeStatus,row.afterStatus,row.reason]),
    [[prefix+'-admin','Draft','Published','Phase 6B fixture attribution']]);
  assert.doesNotMatch(JSON.stringify(history),/phase6b-.*-payload|phase6b-private-audit|payloadJson|detailJson/i);
  const drafts = await saved(await admin.request(content+'?q=landing.hero&status=Draft'));
  assert.equal(drafts.items.length,1);
  assert.equal(drafts.items[0].publishedAtUtc,null);

  await activateFor(member,['visual-observation']);
  const plan = await saved(await member.request(recovery));
  const action = plan.actions.find(row=>row.kind==='Practice'&&row.date===plan.today);
  const definitions = JSON.parse(await readFile(join(web,'App_Data','practices.json'),'utf8')).definitions;
  const result = await scoreInsightPractice(member,plan,action,definitions.find(row=>row.id===action.activityCode));
  assert.equal(result.score,1);
  const gardenBefore = await saved(await member.request('/api/personal-garden'));
  const attempt = Number(result.id.slice(12));
  const attemptSnapshot = () => sql(`SELECT CONCAT(PracticeVersionId,'|',ScoreValue,'|',Valid,'|',OutcomeCode)
    FROM activity.PracticeAttempt WHERE Id=${attempt}`);
  const before = await attemptSnapshot();
  const code = action.activityCode;
  const items = await saved(await admin.request(catalog+'?q='+encodeURIComponent(code)));
  assert.equal(items.items.find(row=>row.code===code).inSql,true);
  const practice = await saved(await admin.request(catalog+'/'+encodeURIComponent(code)));
  assert.equal(practice.definition.code,code);
  assert.equal(practice.shipped.type,action.activityType);
  assert.ok(practice.versions.some(row=>row.versionNo===1&&row.evidenceTier==='SystemScored'));
  assert.doesNotMatch(JSON.stringify(practice),/"(?:contentJson|rulesJson|correctAnswer|questions)"\s*:/i);
  for (const endpoint of [content,detailPath,catalog+'/'+encodeURIComponent(code)]) {
    assert.equal((await f.send('admin',endpoint,{target,action:'publish',payload:'phase6b-write'})).status,405);
    assert.equal((await f.send('member',endpoint,{target,action:'publish'})).status,405);
  }
  assert.deepEqual(await saved(await admin.request(detailPath)),history);
  assert.equal(await attemptSnapshot(),before);
  assert.deepEqual(await saved(await member.request('/api/personal-garden')),gardenBefore);
  const landing = await (await session().request('/landing')).text();
  assert.match(landing,/Your screen time can feel lighter/);
  assert.doesNotMatch(landing,/phase6b-(?:old|published|draft|private)|fixture attribution/i);

  const email = `${prefix}-admin@example.test`;
  await sql(`UPDATE iam.Person SET PlatformRole=NULL WHERE NormalizedEmail=UPPER('${email}')`);
  assert.equal((await admin.request(detailPath)).status,403);
  await sql(`UPDATE iam.Person SET PlatformRole='Admin',Status='Suspended' WHERE NormalizedEmail=UPPER('${email}')`);
  assert.equal((await admin.request(catalog)).status,401);
});

test('Platform Admin content history and the practice catalog open after a new browser login', async () => {
  const name = 'admin-content-browser';
  const admin = session();
  await admin.signIn(name);
  await sqlAdmin(name);
  const target = 'phase6b-content-browser';
  await sql(`INSERT governance.ContentRelease(TargetCode,VersionNo,Status,PayloadJson)
    VALUES('${target}',1,'Draft',JSON_MODIFY(N'{}','$.text','phase6b-browser-draft'))`);
  const browser = await chromium.launch({headless:true});
  const url = origin+'/workspaces?community=live#/admin/';
  const nav = {waitUntil:'domcontentloaded'};
  try {
    const context = await browser.newContext({viewport:{width:1200,height:820},reducedMotion:'reduce'});
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await context.addCookies([{name:'DeepSproutAuth',value:admin.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    await page.goto(url+'overview',nav);
    await page.getByRole('link',{name:'Content Studio',exact:true}).click();
    await page.getByRole('heading',{name:'Content Studio',exact:true}).waitFor();
    await page.getByText(/publishing are pending approval/).waitFor();
    await page.getByRole('searchbox',{name:'Search target code'}).fill(target);
    await page.getByRole('button',{name:'Apply filters'}).click();
    const draft = page.getByRole('row').filter({hasText:target});
    await draft.getByRole('link',{name:'View release'}).click();
    await page.getByRole('heading',{name:'Version history'}).waitFor();
    assert.equal(await page.getByRole('button',{name:/publish|save draft|rollback/i}).count(),0);
    assert.equal(await page.getByText('phase6b-browser-draft',{exact:true}).count(),0);
    const releaseUrl = page.url();
    await page.getByRole('link',{name:'Activity Catalog',exact:true}).click();
    await page.getByRole('heading',{name:'Activity Catalog',exact:true}).waitFor();
    await page.getByText(/Practice authoring is read-only/).waitFor();
    await page.getByRole('row').filter({hasText:'Listening & Recall'}).first().getByRole('link',{name:'View practice'}).click();
    await page.getByRole('heading',{name:'Pinned SQL versions'}).waitFor();
    const practiceUrl = page.url();

    const fresh = session();
    await fresh.signIn(name,false);
    const phone = await browser.newContext({viewport:{width:390,height:820},reducedMotion:'reduce'});
    await phone.addCookies([{name:'DeepSproutAuth',value:fresh.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const reopened = await phone.newPage();
    await reopened.goto(releaseUrl,nav);
    await reopened.getByRole('heading',{name:target,exact:true}).waitFor();
    await reopened.reload(nav);
    await reopened.getByRole('heading',{name:'Release audit history'}).waitFor();
    await reopened.goto(practiceUrl,nav);
    await reopened.getByRole('heading',{name:'Pinned SQL versions'}).waitFor();

    const guest = await browser.newPage();
    await guest.addInitScript(()=>localStorage.setItem('deepsprout-admin-demo-session','active'));
    await guest.goto(origin+'/workspaces?demo=1&admin=true#/admin/cms',nav);
    await guest.getByRole('heading',{name:'Platform Admin access is required.'}).waitFor();
    await guest.goto(origin+'/landing',nav);
    assert.match(await guest.locator('[data-content-key="landing.hero.lead"]').textContent(),/Your screen time can feel lighter/);
    assert.equal(await guest.getByText('phase6b-browser-draft').count(),0);
  } finally { await browser.close(); }
});

test('Platform Admin governance connects Overview, Accounts, publications and audit in real browser sessions', async () => {
  const prefix = 'admin-governance-browser';
  const f = await outdoorFixture(prefix,['admin','member']);
  await sqlAdmin(prefix+'-admin');
  await finishSetup(f.accounts.member);
  const activity = randomUUID(), title = 'Browser Governance Trip';
  const draft = await saved(await f.put(activity,outdoorDraft(title)));
  await saved(await f.publish(activity,draft.version));
  const booking = await saved(await f.book('member',activity));
  const browser = await chromium.launch({headless:true});
  const errors = [];
  async function tab(account,width=1220) {
    const context = await browser.newContext({viewport:{width,height:850},reducedMotion:'reduce'});
    await context.addCookies([{name:'DeepSproutAuth',
      value:account.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const page = await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(15000);
    return page;
  }
  const url = path => origin+'/workspaces?community=live#/admin/'+path;
  const nav = {waitUntil:'domcontentloaded'};
  try {
    const admin = await tab(f.accounts.admin), rep = await tab(f.accounts.rep), member = await tab(f.accounts.member,390);
    const impersonation = await tab(f.accounts.other);
    await impersonation.addInitScript(()=>{
      localStorage.setItem('deepsprout-admin-demo-session','active');
      localStorage.setItem('deepsprout-ecosystem-demo-v1',JSON.stringify({
        session:{personId:'fake-admin'},people:[{id:'fake-admin',name:'Forged role',status:'Active',workspaces:['admin']}]
      }));
    });
    await impersonation.goto(origin+'/workspaces?demo=1&admin=true#/admin/overview',nav);
    await impersonation.getByRole('heading',{name:'Platform Admin access is required.'}).waitFor();
    assert.equal((await impersonation.request.get(origin+'/admin?legacy=1')).status(),403);
    assert.equal((await impersonation.request.get(origin+'/api/admin/overview')).status(),403);

    await admin.goto(url('overview'),nav);
    await admin.getByRole('heading',{name:'Admin Overview'}).waitFor();
    await admin.getByText('Active accounts',{exact:true}).waitFor();
    await admin.getByRole('link',{name:'Accounts',exact:true}).click();
    await admin.getByRole('navigation',{name:'Breadcrumb'}).getByRole('link',{name:'Admin'}).click();
    await admin.getByRole('heading',{name:'Admin Overview'}).waitFor();
    await admin.getByRole('link',{name:'Accounts',exact:true}).click();
    await admin.getByRole('searchbox',{name:/Search by name/}).fill(prefix+'-other@example.test');
    await admin.getByRole('button',{name:'Apply filters'}).click();
    const seeker = admin.getByRole('row').filter({hasText:prefix+'-other'});
    await seeker.getByRole('link',{name:'View account'}).click();
    await admin.getByRole('heading',{name:prefix+'-other',exact:true}).waitFor();
    const dialog = admin.getByRole('dialog');
    async function decide(button,reason) {
      await admin.getByRole('button',{name:button,exact:true}).click();
      await dialog.getByLabel('Reason').fill(reason);
      await dialog.getByRole('button',{name:button,exact:true}).click();
      await dialog.waitFor({state:'hidden'});
    }
    await decide('Suspend account','Browser account suspension.');
    await admin.reload(nav);
    await admin.getByRole('button',{name:'Restore account',exact:true}).waitFor();
    await admin.getByText('Browser account suspension.',{exact:true}).waitFor();
    assert.equal((await impersonation.request.get(origin+setup)).status(),401);
    await decide('Restore account','Browser account restoration.');
    await admin.getByRole('button',{name:'Suspend account',exact:true}).waitFor();

    await member.goto(origin+explorePage+'#my-bookings',nav);
    await member.locator('[data-live-booking="'+booking.id+'"]').getByText('Confirmed',{exact:true}).waitFor();
    await admin.getByRole('link',{name:'Outdoor Activities',exact:true}).click();
    await admin.getByRole('row').filter({hasText:title}).getByRole('link',{name:'View publication'}).click();
    await admin.getByRole('heading',{name:title,exact:true}).waitFor();
    await admin.getByText(prefix+' North',{exact:true}).waitFor();
    await decide('Suspend publication','Browser publication review.');
    await rep.goto(origin+'/workspaces?partner=live#/organization/activities/'+activity+'?institution='+f.north,nav);
    await rep.getByText('Suspended',{exact:true}).first().waitFor();
    await member.reload(nav);
    await member.locator('[data-live-booking="'+booking.id+'"]').getByText(/Activity publication suspended/).waitFor();
    assert.equal(await member.locator('.ex-card[data-id="'+activity+'"]').count(),0);
    await decide('Restore publication','Browser publication restoration.');
    await member.reload(nav);
    await member.locator('.ex-card[data-id="'+activity+'"]').waitFor();
    await member.locator('[data-live-booking="'+booking.id+'"]').getByText('Confirmed',{exact:true}).waitFor();

    const again = session();
    await again.signIn(prefix+'-admin',false);
    const audit = await tab(again,420);
    await audit.goto(url('audit?scope=governance&kind=provider.Experience'),nav);
    await audit.getByRole('heading',{name:'Governance audit'}).waitFor();
    await audit.getByText('Browser publication restoration.',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

test('Community owner revisions, approvals and withdrawal are isolated and preserve SQL audit history', async () => {
  const owner = session(), member = session(), admin = session(), guest = session();
  await owner.signIn('community-owner');
  await member.signIn('community-reader');
  await admin.signIn('community-admin');
  await sqlAdmin('community-admin');
  const [ownerToken, memberToken, adminToken] = await Promise.all([owner,member,admin].map(communityToken));
  const post = {category:'progress', title:'Community lifecycle', message:'A walk after work.', requestId:randomUUID()};
  assert.equal((await guest.request(communityApi+'/posts')).status,401);
  assert.equal((await owner.request(communityApi+'/posts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(post)})).status,400);
  assert.equal((await command(owner,ownerToken,communityApi+'/posts',{...post,title:'one\ntwo'})).status,400);
  const creates = await Promise.all([1,2].map(() => command(owner,ownerToken,communityApi+'/posts',post)));
  assert.deepEqual(creates.map(response=>response.status).sort(),[200,201],await creates[0].clone().text());
  const [first, retry] = await Promise.all(creates.map(response=>response.json()));
  assert.equal(first.id,retry.id);
  assert.equal((await command(owner,ownerToken,communityApi+'/posts',{...post,requestId:randomUUID()})).status,429);
  const path = communityApi+'/posts/'+first.id, moderation = communityApi+'/moderation/posts/'+first.id;
  const adminDecision = (status, expectedRevision, reportId) => command(admin,adminToken,moderation,
    {status,expectedRevision,reportId,reason:'Review of saved content.'},'PATCH');
  const own = await saved(await owner.request(path));
  assert.equal(own.author,'community-owner');
  assert.equal(own.status,'Draft');
  assert.equal(own.canEdit,true);
  assert.equal((await member.request(path)).status,404);
  assert.equal((await saved(await member.request(communityApi+'/posts?mine=true&personId=1'))).posts.length,0);
  assert.equal((await member.request(communityApi+'/moderation')).status,403);
  assert.equal((await command(member,memberToken,moderation,{status:'Published',reason:'Unauthorized'},'PATCH')).status,403);
  assert.equal((await command(member,memberToken,path,post,'PATCH')).status,404);
  assert.equal((await command(member,memberToken,path,null,'DELETE')).status,404);
  const original = (await saved(await admin.request(moderation))).posts[0];
  assert.equal((await adminDecision('Hidden',original.revision)).status,409);
  const changed = {...post,title:'Community lifecycle revised',message:'A longer walk after work.'};
  assert.equal((await command(owner,ownerToken,path,changed,'PATCH')).status,204);
  assert.equal((await adminDecision('Published',original.revision)).status,409);
  const reviewed = (await saved(await admin.request(moderation))).posts[0];
  const approval = await saved(await command(admin,adminToken,moderation,
    {status:'Published',expectedRevision:reviewed.revision,offerUndo:true},'PATCH'));
  assert.equal((await member.request(path)).status,200);
  const undo = moderation+'/undo-approval';
  assert.equal((await command(member,memberToken,undo,approval)).status,403);
  assert.equal((await command(admin,null,undo,approval)).status,400);
  assert.equal((await command(admin,adminToken,undo,approval)).status,204);
  assert.equal((await member.request(path)).status,404);
  assert.equal((await saved(await owner.request(path))).publishedAt,null);
  assert.equal((await command(admin,adminToken,undo,approval)).status,409);
  assert.equal((await adminDecision('Published',reviewed.revision)).status,204);
  const published = await saved(await member.request(path));
  assert.equal(published.title,changed.title);
  assert.equal(published.own,false);
  assert.equal(published.createdAt,own.createdAt);
  assert.ok(published.publishedAt.endsWith('Z'));
  const matches = await saved(await member.request(communityApi+'/posts?category=progress&search=longer%20walk'));
  assert.equal(matches.posts[0].id,first.id);
  assert.equal((await command(owner,ownerToken,path,{...changed,message:'Edited after approval.'},'PATCH')).status,204);
  assert.equal((await member.request(path)).status,404);
  assert.equal((await adminDecision('Published')).status,204);
  assert.equal((await saved(await member.request(path))).publishedAt,published.publishedAt);
  assert.equal((await command(owner,ownerToken,path,null,'DELETE')).status,204);
  assert.equal((await command(owner,ownerToken,path,null,'DELETE')).status,204);
  assert.equal((await adminDecision('Published')).status,409);
  assert.equal((await member.request(path)).status,404);
  const again = session();
  await again.signIn('community-owner',false);
  assert.equal((await saved(await again.request(path))).status,'Removed');
  const {history} = await saved(await admin.request(moderation));
  assert.deepEqual(history.map(row=>row.action),['Withdraw','Moderate','Edit','Moderate','UndoApproval','Moderate','Edit']);
  assert.equal(history[0].actor,'community-owner');
});

test('Community comments, reports and reactions require a published target and keep each member’s state separate', async () => {
  const writer = session(), reader = session(), admin = session();
  await writer.signIn('community-author');
  await reader.signIn('community-participant');
  await admin.signIn('community-admin',false);
  const [writerToken, readerToken, adminToken] = await Promise.all([writer,reader,admin].map(communityToken));
  const created = await command(writer,writerToken,communityApi+'/posts',
    {category:'tips',title:'Community source records',message:'This post has a conversation.'});
  assert.equal(created.status,201,await created.clone().text());
  const {id} = await created.json();
  const path = communityApi+'/posts/'+id, moderatePath = communityApi+'/moderation/posts/'+id;
  const decide = (route, status, reportId) => command(admin,adminToken,route,{status,reportId,reason:'Evidence checked.'},'PATCH');
  assert.equal((await command(reader,readerToken,path+'/comments',{body:'Draft cannot be commented on.'})).status,404);
  assert.equal((await decide(moderatePath,'Published')).status,204);
  assert.equal((await command(reader,readerToken,path+'/comments',{body:' '.repeat(30)})).status,400);
  const answer = {body:'A real reply.',requestId:randomUUID()};
  const replies = await Promise.all([1,2].map(()=>command(reader,readerToken,path+'/comments',answer).then(saved)));
  assert.deepEqual(replies[0],replies[1]);
  const second = await saved(await command(writer,writerToken,path+'/comments',{body:'A second reply.'}));
  const batch = await saved(await reader.request(path+'/comments?limit=1'));
  assert.equal(batch.comments[0].own,true);
  assert.equal(batch.comments[0].author,'community-participant');
  assert.equal((await saved(await reader.request(path+'/comments?limit=1&after='+batch.next))).comments[0].id,second.id);
  for (const kind of ['like','bookmark']) {
    const reactions = await Promise.all([1,2].map(()=>command(reader,readerToken,path+'/interactions/'+kind,null,'PUT')));
    assert.ok(reactions.every(response=>response.status===204));
  }
  const view = await saved(await writer.request(path));
  assert.deepEqual([view.likes,view.comments,view.liked,view.saved],[1,2,false,false]);
  const fresh = session();
  await fresh.signIn('community-participant',false);
  const linked = await saved(await fresh.request(path));
  assert.deepEqual([linked.liked,linked.saved],[true,true]);

  const report = {reason:'Privacy concern',details:'Please check the text.'};
  const commentPath = communityApi+'/comments/'+replies[0].id;
  assert.equal((await command(reader,readerToken,commentPath+'/reports',report)).status,400);
  const reports = await Promise.all([1,2].map(()=>command(writer,writerToken,commentPath+'/reports',report)));
  assert.deepEqual(reports.map(response=>response.status).sort(),[202,409]);
  assert.equal((await command(reader,readerToken,path+'/reports',report)).status,202);
  const queue = await saved(await admin.request(communityApi+'/moderation?view=reports'));
  const replyReport = queue.reports.find(row=>row.commentId===replies[0].id);
  const postReport = queue.reports.find(row=>row.postId===id && row.commentId===null);
  assert.equal(replyReport.commentBody,answer.body);
  assert.equal(replyReport.post.title,'Community source records');
  assert.equal((await decide(moderatePath,'Hidden',replyReport.id)).status,409);
  const modComment = communityApi+'/moderation/comments/'+replies[0].id;
  const decisions = await Promise.all([1,2].map(()=>decide(modComment,'Hidden',replyReport.id)));
  assert.deepEqual(decisions.map(response=>response.status).sort(),[204,409]);
  assert.equal((await saved(await writer.request(path))).comments,1);
  assert.equal((await decide(modComment,'Published')).status,204);
  assert.equal((await saved(await writer.request(path))).comments,2);
  const reviewed = await saved(await admin.request(communityApi+'/moderation/reports/'+replyReport.id));
  assert.equal(reviewed.reports[0].resolution,'Hide');
  assert.equal(reviewed.history.filter(row=>row.status==='Hidden').length,1);
  assert.equal((await decide(moderatePath,'Hidden',postReport.id)).status,204);
  assert.equal((await reader.request(path)).status,404);
  assert.equal((await reader.request(path+'/comments')).status,404);
  assert.equal((await command(reader,readerToken,path+'/interactions/like',null,'PUT')).status,404);
  assert.equal((await decide(moderatePath,'Published')).status,204);
  assert.equal((await command(reader,readerToken,path+'/interactions/like',null,'DELETE')).status,204);
  const restored = await saved(await reader.request(path));
  assert.deepEqual([restored.likes,restored.comments,restored.saved],[0,2,true]);
});

test('Community feed pagination includes posts sharing a SQL publication timestamp', async () => {
  const reader = session();
  await reader.signIn('community-reader',false);
  await sql(`DECLARE @at datetime2(3)=SYSUTCDATETIME();
    INSERT community.Post(AuthorPersonId,TopicCode,Body,Status,PublishedAtUtc)
    SELECT p.Id,'wins',samples.Title,'Published',@at FROM iam.Person p
    CROSS JOIN (VALUES('Pagination garden A'),('Pagination garden B'),('Pagination garden C')) samples(Title)
    WHERE p.NormalizedEmail='COMMUNITY-OWNER@EXAMPLE.TEST';`);
  const seen = [];
  const query = new URLSearchParams({search:'Pagination garden',category:'wins',limit:'1'});
  const {next: firstCursor} = await saved(await reader.request(communityApi+'/posts?'+query));
  const privateCursor = await sql(`INSERT community.Post(AuthorPersonId,TopicCode,Body,Status)
    OUTPUT CONVERT(nvarchar(36),inserted.PublicId)
    SELECT Id,'wins','Private cursor','Draft' FROM iam.Person WHERE NormalizedEmail='COMMUNITY-OWNER@EXAMPLE.TEST';`);
  assert.equal((await reader.request(communityApi+'/posts/'+privateCursor)).status,404);
  const invalidPage = await saved(await reader.request(communityApi+'/posts?'+new URLSearchParams({
    ...Object.fromEntries(query), before: firstCursor.before, beforeId:privateCursor
  })));
  assert.deepEqual(invalidPage.posts,[]);
  let page;
  do {
    page = await saved(await reader.request(communityApi+'/posts?'+query));
    seen.push(...page.posts.map(row=>row.title));
    if (page.next) for (const [key,value] of Object.entries(page.next)) query.set(key,value);
  } while (page.next && seen.length <= 3);
  assert.deepEqual([...seen].sort(),['Pagination garden A','Pagination garden B','Pagination garden C']);
});

test('Community Member and Admin pages share SQL content and moderation, with quiz rooms kept in the browser', async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const memberContext = await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
    const adminContext = await browser.newContext({reducedMotion:'reduce'});
    const readerContext = await browser.newContext({reducedMotion:'reduce'});
    await registerBrowser(memberContext,'Community Browser','community-browser@example.test');
    await registerBrowser(adminContext,'Admin Browser','community-browser-admin@example.test');
    await registerBrowser(readerContext,'Reader Browser','community-browser-reader@example.test');
    await sqlAdmin('community-browser-admin');
    await memberContext.addInitScript(() => {
      localStorage.setItem('deepsprout-community-demo-v1', JSON.stringify({posts:[
        {id:'browser-only',title:'Demo content stored on this device',message:'Sample',category:'tips'}
      ]}));
    });
    const member = await memberContext.newPage(), reader = await readerContext.newPage(), admin = await adminContext.newPage();
    const errors = [];
    for (const page of [member,reader,admin]) page.on('pageerror',error=>errors.push(error.message));
    const url = origin+'/member/community';
    await member.goto(url);
    await member.getByRole('button',{name:'New Post'}).click();
    const form = member.locator('#compose-form');
    await form.locator('[name=title]').fill('Browser community workflow');
    const body = '<strong data-test-unsafe="true">Support others</strong>';
    await form.locator('[name=message]').fill(body);
    await form.getByRole('button',{name:'Share post'}).click();
    const memberPost = member.locator('.post-card').filter({hasText:'Browser community workflow'});
    await memberPost.getByText('Awaiting approval').waitFor();
    assert.equal(await member.locator('.post-card [data-test-unsafe]').count(),0);
    assert.equal(await member.getByText('Demo content stored on this device').count(),0);
    assert.equal(await member.getByText('Completed my first week of the Roadmap!').count(),0);
    const id = await memberPost.getAttribute('data-id');
    await memberPost.getByRole('button',{name:'More options for post'}).click();
    await memberPost.getByRole('button',{name:'Edit post'}).click();
    await form.locator('[name=message]').fill(body+' Edited draft.');
    await form.getByRole('button',{name:'Save changes'}).click();
    await memberPost.getByText('Edited draft.',{exact:false}).waitFor();
    await reader.goto(url);
    await reader.locator('#post-search').fill('Browser community workflow');
    await reader.locator('#empty-text').getByText('No posts match').waitFor();
    assert.equal(await reader.getByText('Browser community workflow').count(),0);

    await admin.goto(origin+'/workspaces?community=live#/admin/moderation');
    await admin.getByRole('link',{name:'Waiting for approval'}).click();
    const adminPost = admin.locator('.ad-report').filter({hasText:'Browser community workflow'});
    await adminPost.getByText('Community Browser').waitFor();
    assert.equal(await admin.locator('[data-test-unsafe]').count(),0);
    await adminPost.getByRole('button',{name:'Approve'}).click();
    let dialog = admin.locator('#workspace-dialog');
    assert.equal(await dialog.getByRole('textbox').count(),0);
    await dialog.getByRole('button',{name:'Approve',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    const toast = admin.locator('#workspace-toast');
    const undoApproval = toast.getByRole('button',{name:'Undo',exact:true});
    await undoApproval.waitFor();
    await admin.waitForFunction(() => document.activeElement?.textContent === 'Undo');
    assert.ok((await toast.boundingBox()).x < 30);
    assert.equal(await toast.locator('.toast-progress').evaluate(node =>
      getComputedStyle(node,'::after').animationDuration),'3s');
    await undoApproval.press('Enter');
    await toast.getByText('Post returned to the approval queue.').waitFor();
    await adminPost.getByRole('button',{name:'Approve'}).click();
    await dialog.getByRole('button',{name:'Approve',exact:true}).click();
    await undoApproval.waitFor();
    await undoApproval.waitFor({state:'hidden',timeout:5000});
    await reader.reload();
    const visible = reader.locator('.post-card').filter({hasText:'Browser community workflow'});
    await visible.getByText(body+' Edited draft.',{exact:true}).waitFor();
    await visible.getByRole('button',{name:'Like post'}).click();
    await visible.locator('.like-button[aria-pressed=true]').waitFor();
    await visible.getByRole('button',{name:'Show comments'}).click();
    await visible.getByRole('textbox',{name:'Write a comment'}).fill('A persisted reply.');
    await visible.locator('.comment-form').getByRole('button',{name:'Post'}).click();
    await visible.getByText('Reader Browser: A persisted reply.').waitFor();
    await visible.getByRole('button',{name:'More options for post'}).click();
    await visible.getByRole('button',{name:'Report to moderation'}).click();
    await reader.locator('#report-dialog [name=detail]').fill('Please review this post.');
    await reader.getByRole('button',{name:'Send report'}).click();
    await reader.locator('#toast').getByText('Report sent to Admin for review.').waitFor();

    await admin.getByRole('link',{name:'Reports',exact:true}).click();
    const reported = admin.locator('.ad-report').filter({hasText:'Browser community workflow'});
    await reported.getByRole('button',{name:'Hide post'}).click();
    dialog = admin.locator('#workspace-dialog');
    await dialog.locator('[name=reason]').fill('Hidden from Admin browser');
    await dialog.getByRole('button',{name:'Hide post',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    await reader.reload();
    await reader.locator('#post-search').fill('Browser community workflow');
    await reader.locator('#empty-text').getByText('No posts match').waitFor();
    assert.equal(await visible.count(),0);
    await member.reload();
    await member.getByRole('button',{name:'My posts'}).click();
    await memberPost.getByText('Hidden by moderation').waitFor();
    await admin.getByRole('link',{name:'Decision history'}).click();
    await admin.getByText('Hidden from Admin browser').waitFor();
    const {requestToken} = await (await readerContext.request.get(origin+'/account/session')).json();
    const candidateResponse = await readerContext.request.post(origin+communityApi+'/posts',{
      headers:{RequestVerificationToken:requestToken},data:{category:'progress',title:'Browser rejection candidate',
        message:'Synthetic moderation example.'}
    });
    assert.equal(candidateResponse.status(),201);
    const candidate = await candidateResponse.json();
    assert.ok(candidate.id);
    await admin.goto(origin+'/workspaces?community=live#/admin/moderation?tab=posts');
    const rejectCard = admin.locator('.ad-report').filter({hasText:'Browser rejection candidate'});
    await rejectCard.getByRole('button',{name:'Reject',exact:true}).click();
    const rule = dialog.locator('select[name=rejectionRule]');
    await dialog.getByRole('button',{name:'Reject',exact:true}).click();
    assert.equal(await rule.evaluate(node=>node.validity.valueMissing),true);
    await rule.selectOption('Spam or advertising');
    assert.equal(await dialog.getByLabel('Additional details (optional)').inputValue(),'');
    await dialog.getByRole('button',{name:'Reject',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    const rejected = await (await adminContext.request.get(origin+communityApi+'/moderation/posts/'+candidate.id)).json();
    assert.equal(rejected.posts[0].status,'Removed');
    assert.equal(rejected.history[0].reason,'Spam or advertising');
    await reader.goto(origin+'/workspaces#/admin/moderation');
    await reader.getByRole('heading',{name:'Platform Admin access is required.'}).waitFor();
    await reader.goto(url+'#'+id);
    await reader.locator('#toast').getByText('This content is no longer available.').waitFor();

    await member.route('**/api/community/posts?**', route => route.fulfill({status:503,body:'Unavailable'}));
    await member.reload();
    await member.getByText('Community could not complete this request.',{exact:false}).waitFor();
    assert.equal(await member.locator('.post-card').count(),0);
    await member.getByRole('button',{name:'Create a challenge',exact:true}).filter({visible:true}).click();
    const challenge = member.locator('#challenge-form');
    await challenge.locator('[name=title]').fill('Local quiz only');
    await challenge.getByRole('button',{name:'Create room'}).click();
    await member.locator('#challenge-board').getByRole('heading',{name:'Local quiz only'}).waitFor();
    const posts = await memberContext.request.get(origin+communityApi+'/posts?search=Local%20quiz%20only');
    assert.equal((await posts.json()).posts.length,0);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});

test('Recovery preview needs the authenticated person’s six saved answers and never activates implicitly', async () => {
  const guest = session();
  assert.equal((await guest.request(recovery)).status, 401);
  assert.equal((await guest.request(recovery + '/activate', {method:'POST'})).status, 401);
  const prep = session();
  await prep.signIn('recovery-preview');
  assert.equal((await prep.request(recovery)).status, 404);
  const setupAnswers = {...answers,change:'offline-time',apps:['instagram','other'],dailyScroll:'unsure',
    moments:'bored',makeTimeFor:['drawing-creativity'],dailyMinutes:'20'};
  await finishSetup(prep, setupAnswers);
  const results = await Promise.all([prep.request(recovery),prep.request(recovery)]);
  const [state, same] = await Promise.all(results.map(saved));
  assert.equal(state.cycleId, same.cycleId);
  assert.equal(state.status, 'Preview');
  assert.equal(state.canEdit, true);
  assert.deepEqual(state.plan.setup, setupAnswers);
  assert.equal(state.plan.cycleDays, 28);
  assert.deepEqual(state.plan.weeks.map(week=>week.detailed), [true,false,false,false]);
  assert.equal(state.plan.weekOne.length, 7);
  assert.equal(state.plan.preferences.goal, 'offline-time');
  assert.equal(state.plan.preferences.minutes, 20);
  assert.deepEqual(state.plan.preferences.activityTypes,['listening','visual-observation']);
  assert.match(state.plan.suggestedRoutine.title,/20 minutes of drawing/);
  assert.equal(state.plan.preferences.routine,null);
  assert.equal(state.activatedAtUtc, null);
  assert.deepEqual(state.actions, []);
  assert.deepEqual(state.routines, []);
  assert.match(await sql(`SELECT c.Status,r.Status,COUNT(a.Id) FROM recovery.RecoveryCycle c
    JOIN recovery.PlanRevision r ON r.CycleId=c.Id LEFT JOIN recovery.ScheduledAction a ON a.CycleId=c.Id
    WHERE c.PublicId='${state.cycleId}' GROUP BY c.Status,r.Status`), /Preview\s+Draft\s+0/);
  assert.equal((await prep.request(recovery + '/activate', {method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({cycleId:state.cycleId,version:state.plan.version})})).status,400);
  assert.equal((await writePlan(prep,state)).status,400);

  await prep.read();
  await saved(await prep.save('dailyMinutes','15'));
  assert.equal((await writePlan(prep,state,state.plan.preferences)).status,409);
  const refreshed = await saved(await prep.request(recovery));
  assert.equal(refreshed.cycleId,state.cycleId);
  assert.equal(refreshed.plan.preferences.minutes,15);
  assert.equal(refreshed.plan.version,state.plan.version+1);
});

test('Recovery activation is atomic, retryable, isolated, and preserves the original schedule and history', async () => {
  const owner = session(), other = session();
  await owner.signIn('recovery-owner');
  await other.signIn('recovery-other');
  await Promise.all([finishSetup(owner),finishSetup(other,{...answers,change:'focus-objective'})]);
  const [original, separate] = await Promise.all([owner.request(recovery).then(saved),other.request(recovery).then(saved)]);
  assert.notEqual(original.cycleId,separate.cycleId);
  assert.equal(separate.plan.preferences.goal,'focus-objective');
  const prefs = {goal:'intentional-phone',minutes:15,activityTypes:['digital-judgment','visual-observation'],
    practiceDays:[6,2,0],routine:{title:' Read on paper ',minutes:12,days:[2,4]}};
  for (const input of [{...prefs,activityTypes:['unknown']},{...prefs,practiceDays:[1,1]},
    {...prefs,minutes:100},{...prefs,routine:{title:' ',minutes:12,days:[1]}}])
    assert.equal((await writePlan(owner,original,input)).status,400);
  assert.equal((await writePlan(owner,original,prefs,{personId:42})).status,400);
  assert.equal((await writePlan(other,{...original,requestToken:separate.requestToken},prefs)).status,409);
  assert.equal((await writePlan(other,{...original,requestToken:separate.requestToken})).status,409);
  const edited = await saved(await writePlan(owner,original,prefs));
  assert.equal(edited.status,'Preview');
  assert.deepEqual(edited.actions,[]);
  assert.deepEqual(edited.plan.preferences.practiceDays,[0,2,6]);
  assert.equal(edited.plan.preferences.routine.title,'Read on paper');
  assert.deepEqual(edited.plan.weekOne.filter(day=>day.activityType).map(day=>[day.offset,day.activityType]),
    [[0,'digital-judgment'],[2,'visual-observation'],[6,'digital-judgment']]);
  assert.equal((await writePlan(owner,original)).status,409);
  const persisted = await saved(await owner.request(recovery));
  assert.deepEqual(persisted.plan,edited.plan);
  const requests = await Promise.all(Array.from({length:4},()=>writePlan(owner,persisted).then(saved)));
  const active = requests[0];
  assert.ok(requests.every(state=>JSON.stringify(state)===JSON.stringify(active)));
  assert.equal(active.status,'Active');
  assert.ok(active.activatedAtUtc);
  assert.equal(active.canEdit,false);
  assert.equal((new Date(active.endsOn)-new Date(active.startsOn))/86400000,27);
  assert.ok(active.actions.every(action=>(new Date(action.date)-new Date(active.startsOn))/86400000<7));
  assert.equal(active.actions.filter(action=>action.kind==='Practice').length,3);
  assert.equal(new Set(active.actions.filter(action=>action.kind==='Practice').map(action=>action.activityCode)).size,3);
  assert.equal(active.actions.filter(action=>action.kind==='Routine').length,2);
  assert.equal(active.actions.filter(action=>action.kind==='WeeklyReview').length,1);
  assert.equal(active.routines[0].title,'Read on paper');
  assert.equal(active.routines[0].schedule.minutes,12);
  assert.equal(await sql(`SELECT COUNT(*) FROM recovery.ScheduledAction a JOIN recovery.RecoveryCycle c ON a.CycleId=c.Id WHERE c.PublicId='${active.cycleId}'`),'6');
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.AuditEvent e JOIN recovery.RecoveryCycle c ON c.Id=e.ResourceId
    WHERE c.PublicId='${active.cycleId}' AND e.ResourceKind='RecoveryCycle' AND e.Action='RecoveryPlanActivated'`),'1');
  assert.match(await sql(`SELECT c.Status,r.Status,p.OnboardingStage,p.JourneyLevel FROM recovery.RecoveryCycle c
    JOIN recovery.PlanRevision r ON r.CycleId=c.Id JOIN personal.IndividualProfile p ON p.PersonId=c.PersonId
    WHERE c.PublicId='${active.cycleId}' AND r.AcceptedAtUtc IS NOT NULL AND c.ActivatedAtUtc IS NOT NULL`), /Active\s+Accepted\s+Activated\s+1/);
  assert.equal(await sql(`SELECT COUNT(*) FROM lab.AssessmentAttempt WHERE PersonId=(SELECT PersonId FROM recovery.RecoveryCycle WHERE PublicId='${active.cycleId}')`),'0');

  const otherNow = await saved(await other.request(recovery));
  assert.equal(otherNow.status,'Preview');
  assert.deepEqual(otherNow.actions,[]);
  const otherDraft = await saved(await writePlan(other,otherNow,{...prefs,activityTypes:['depth','digital-judgment']}));
  const blockedCode = active.actions.find(action=>action.activityType==='digital-judgment').activityCode;
  await sql(`UPDATE activity.PracticeDefinition SET Status='Deprecated' WHERE Code='${blockedCode}'`);
  try {
    assert.equal((await writePlan(other,{...otherDraft,requestToken:otherNow.requestToken})).status,409);
    const afterFailure = await saved(await other.request(recovery));
    assert.equal(afterFailure.status,'Preview');
    assert.deepEqual(afterFailure.actions,[]);
    assert.deepEqual(afterFailure.routines,[]);
    assert.equal(await sql("SELECT COUNT(*) FROM activity.PracticeDefinition WHERE Code='practice-depth-l1-a'"),'0');
  } finally {
    await sql(`UPDATE activity.PracticeDefinition SET Status='Published' WHERE Code='${blockedCode}'`);
  }
  const freshLogin = session();
  await freshLogin.signIn('recovery-owner', false);
  const reloaded = await saved(await freshLogin.request(recovery));
  assert.deepEqual(reloaded.actions,active.actions);
  assert.deepEqual(reloaded.plan,active.plan);
  const completeId = active.actions.find(action=>action.kind==='Practice').id;
  await sql(`UPDATE a SET Status='Completed' FROM recovery.ScheduledAction a JOIN recovery.RecoveryCycle c ON a.CycleId=c.Id
    WHERE c.PublicId='${active.cycleId}' AND CONCAT('sql-action-',a.Id)='${completeId}'`);
  assert.equal((await writePlan(freshLogin,reloaded,{...prefs,minutes:5})).status,409);
  const retained = await saved(await writePlan(freshLogin,reloaded));
  assert.equal(retained.actions.find(action=>action.id===completeId).status,'Completed');
  assert.deepEqual(retained.plan,active.plan);
  await freshLogin.read();
  await saved(await freshLogin.save('change','offline-time'));
  assert.deepEqual((await saved(await freshLogin.request(recovery))).plan,active.plan);
  await sql(`UPDATE recovery.RecoveryCycle SET Status='Ended',EndedAtUtc=SYSUTCDATETIME() WHERE PublicId='${active.cycleId}'`);
  const ended = await saved(await freshLogin.request(recovery));
  assert.equal(ended.cycleId,active.cycleId);
  assert.equal(ended.status,'Ended');
  assert.deepEqual(ended.actions,retained.actions);
});

test('MVC smoke runs against the disposable V5 host', async () => {
  await run(process.execPath, ['tests/mvc-smoke.mjs'], {cwd:root, env:{...process.env, BASE_URL:origin}, timeout:60_000});
});

test('scheduled Depth Practice resumes across sessions and scores the pinned version once', async () => {
  const owner = session(), other = session(), anonymous = session();
  await owner.signIn('scheduled-depth');
  await other.signIn('scheduled-depth-other');
  await Promise.all([finishSetup(owner), finishSetup(other)]);
  const preview = await saved(await owner.request(recovery));
  const prefs = {...preview.plan.preferences, activityTypes:['depth'], practiceDays:[0,2],
    routine:{title:'Read on paper',minutes:5,days:[0]}};
  const edited = await saved(await writePlan(owner,preview,prefs));
  const active = await saved(await writePlan(owner,{...edited,requestToken:preview.requestToken}));
  const [first,future] = active.actions.filter(action=>action.kind==='Practice');
  const path = action => '/api/activities/depth/' + action.id.replace('sql-action-','') + '/attempt';
  const request = (account, token, action=first, suffix='', body, method='POST') =>
    account.request(path(action)+suffix,{method,headers:{RequestVerificationToken:token,
      ...(body && {'Content-Type':'application/json'})},body:body && JSON.stringify(body)});
  assert.equal((await anonymous.request(path(first))).status,401);
  const otherState = await saved(await other.request(recovery));
  assert.equal((await other.request(path(first))).status,404);
  assert.equal((await request(other,otherState.requestToken)).status,404);
  assert.equal((await owner.request(path(first),{method:'POST'})).status,400);
  assert.equal((await request(owner,preview.requestToken,future)).status,409);
  const started = await saved(await request(owner,preview.requestToken));
  assert.equal(started.status,'Started');
  assert.equal(started.questions.length,4);
  assert.ok(started.questions.every(question=>!('answer' in question)));
  assert.equal(started.contentVersion,'practice-depth-l1-a-text-1');
  assert.equal((await request(owner,preview.requestToken,first,'/submit',{answers:[0,1,2],score:1})).status,400);
  assert.equal((await request(owner,preview.requestToken,first,'/submit',{answers:[0,1,2,5]})).status,400);
  assert.equal((await request(owner,preview.requestToken,first,'/submit',{answers:[0,1,2,null]})).status,400);
  assert.equal((await request(owner,preview.requestToken,first,'/submit',{answers:[0,1,2]})).status,400);
  const draft = await saved(await request(owner,preview.requestToken,first,'/answers',{answers:[0,null,2,null]},'PUT'));
  assert.deepEqual(draft.answers,[0,null,2,null]);
  assert.equal((await saved(await request(owner,preview.requestToken,first,'/pause'))).status,'Paused');
  const fresh = session();
  await fresh.signIn('scheduled-depth',false);
  const reloaded = await saved(await fresh.request(recovery));
  assert.deepEqual((await saved(await fresh.request(path(first)))).answers,draft.answers);
  assert.equal((await request(fresh,reloaded.requestToken,first,'/submit',{answers:[0,1,2,3]})).status,409);
  assert.equal((await saved(await request(fresh,reloaded.requestToken))).attemptId,started.attemptId);
  const concurrent = await Promise.all(Array.from({length:3},()=>request(fresh,reloaded.requestToken,first,'/submit',{answers:[0,1,2,0]}).then(saved)));
  assert.ok(concurrent.every(item=>item.attemptId===started.attemptId && item.result.id===concurrent[0].result.id));
  const result = concurrent[0].result;
  assert.equal(result.score,.75);
  assert.equal(result.correctCount,3);
  assert.equal(result.rewardEligible,true);
  assert.equal(result.progressionEligible,true);
  const persisted = await saved(await fresh.request(recovery));
  const completed = persisted.actions.find(action=>action.id===first.id);
  assert.equal(completed.status,'Completed');
  assert.deepEqual(completed.result,result);
  assert.equal(await sql(`SELECT COUNT(*) FROM activity.PracticeAttempt p JOIN recovery.ScheduledAction a
    ON p.ScheduledActionId=a.Id WHERE CONCAT('sql-action-',a.Id)='${first.id}'`),'1');
  assert.match(await sql(`SELECT p.Status,p.ScoreValue,p.OutcomeCode,p.Valid FROM activity.PracticeAttempt p
    JOIN recovery.ScheduledAction a ON a.CompletedAttemptId=p.Id WHERE CONCAT('sql-action-',a.Id)='${first.id}'`),
    /Completed\s+0?\.7500\s+DepthScoredReward\s+1/);
  assert.equal((await other.request(path(first))).status,404);

  // A separate due record for the same version must not earn a second reward.
  await sql(`UPDATE later SET PracticeVersionId=finished.PracticeVersionId,LocalDate=finished.LocalDate
    FROM recovery.ScheduledAction later CROSS JOIN recovery.ScheduledAction finished
    WHERE CONCAT('sql-action-',later.Id)='${future.id}' AND CONCAT('sql-action-',finished.Id)='${first.id}'`);
  await saved(await request(fresh,reloaded.requestToken,future));
  const repeated = await saved(await request(fresh,reloaded.requestToken,future,'/submit',{answers:[0,1,2,3]}));
  assert.equal(repeated.result.score,1);
  assert.equal(repeated.result.rewardEligible,false);
});

test('server practice requests are isolated and difficulty advances after distinct scored evidence and explicit choice', async () => {
  const owner = session(), other = session();
  await owner.signIn('practice-progression');
  await other.signIn('practice-progression-other');
  await Promise.all([activateFor(owner,['visual-observation']),activateFor(other,['listening'])]);
  const initial = await saved(await owner.request(recovery));
  const otherState = await saved(await other.request(recovery));
  const {requestToken:token} = initial;
  const base = '/api/activities';
  const create = (requestId,code) => command(owner,token,base+'/attempts',{requestId,code,mode:'standard'});
  const move = (id,path,data) => command(owner,token,base+'/attempts/'+id+'/'+path,data);
  const level = (choice,current=1) => command(owner,token,base+'/levels',{type:'digital-judgment',choice,level:current});
  assert.equal(initial.activities.levels['digital-judgment'].level,1);
  assert.equal((await level('next')).status,409);
  assert.equal((await create(randomUUID(),'practice-digital-judgment-l2-a')).status,409);
  assert.equal((await create(randomUUID(),'protected-work')).status,404);
  const definitions = JSON.parse(await readFile(join(web,'App_Data','practices.json'),'utf8')).definitions
    .filter(exercise => exercise.practiceType === 'digital-judgment' && exercise.level === 1);
  const attemptIds = [];
  for (const [index,exercise] of definitions.entries()) {
    const requestId = randomUUID();
    const [first,duplicate] = await Promise.all([create(requestId,exercise.id).then(saved),create(requestId,exercise.id).then(saved)]);
    const id = first.attemptId;
    assert.equal(duplicate.attemptId,id);
    attemptIds.push(id);
    const key = exercise.questions.map(question=>question.answer);
    assert.ok(first.questions.every(question=>!('answer' in question)));
    assert.equal(first.definition.contentVersion,exercise.contentVersion);
    assert.equal((await other.request(base+'/attempts/'+id)).status,404);
    assert.equal((await command(other,otherState.requestToken,base+'/attempts/'+id+'/submit',{answers:key})).status,404);
    assert.equal((await move(id,'answer',{question:1,answer:key[1]})).status,409);
    assert.equal((await move(id,'submit',{answers:key})).status,409);
    assert.equal((await move(id,'submit',{answers:key,score:1,completed:true})).status,400);
    for (const [question,answer] of key.entries()) {
      const checked = await saved(await move(id,'answer',{question,answer}));
      assert.equal(checked.questions[question].explanation,exercise.questions[question].explanation);
      assert.equal((await move(id,'answer',{question,answer:(answer+1)%4})).status,409);
    }
    const results = await Promise.all([move(id,'submit',{answers:key}).then(saved),move(id,'submit',{answers:key}).then(saved)]);
    assert.deepEqual(results[0].result,results[1].result);
    assert.equal(results[0].result.score,1);
    assert.equal((await create(randomUUID(),exercise.id)).status,409);
    if (index < 2) {
      await sql(`UPDATE activity.PracticeAttempt SET StartedAtUtc=DATEADD(day,-${2-index},StartedAtUtc),
        EndedAtUtc=DATEADD(day,-${2-index},EndedAtUtc) WHERE PublicId='${id}'`);
    }
  }
  const ready = await saved(await owner.request(recovery));
  const judgment = ready.activities.levels['digital-judgment'];
  assert.deepEqual([judgment.level,judgment.validAtLevel,judgment.days,judgment.eligible],[1,3,3,true]);
  assert.equal((await saved(await level('stay'))).level,1);
  assert.equal((await saved(await level('next'))).level,2);
  assert.equal((await level('next')).status,409);
  assert.equal((await create(randomUUID(),definitions[0].id)).status,409);
  const fresh = session();
  await fresh.signIn('practice-progression',false);
  const reloaded = await saved(await fresh.request(recovery));
  assert.equal(reloaded.activities.levels['digital-judgment'].level,2);
  assert.equal(reloaded.activities.levels['visual-observation'].level,1);
  assert.deepEqual(new Set(reloaded.activities.history.map(row=>row.attemptId)),new Set(attemptIds));
  assert.equal((await saved(await fresh.request(base+'/attempts/'+attemptIds[0]))).result.score,1);
});

test('offline routine check-ins and edits persist independently of scored practice', async () => {
  const owner = session(), other = session();
  await owner.signIn('routine-owner');
  await other.signIn('routine-other');
  await activateFor(owner,['depth']);
  const state = await saved(await owner.request(recovery));
  const otherSetup = await other.read();
  const token = state.requestToken, path = '/api/offline-routines';
  const edit = {title:'Read printable pages',days:[0,1,2,3,4,5,6],recurrence:'weekly',paused:false,durationMinutes:10};
  assert.equal((await owner.request(path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(edit)})).status,400);
  const [first,duplicate] = await Promise.all(Array.from({length:2},()=>command(owner,token,path,edit).then(saved)));
  assert.equal(first.id,duplicate.id);
  const id = first.id.replace('sql-routine-','');
  const itemPath = path+'/'+id;
  const initial = state.routines[0].id.replace('sql-routine-','');
  await saved(await command(owner,token,path+'/'+initial+'/check-in',{status:'done'},'PUT'));
  const planAfterCheck = await saved(await owner.request(recovery));
  assert.ok(planAfterCheck.actions.some(row=>row.routineId===state.routines[0].id && row.status==='Completed' && row.completedAttemptId===null));
  assert.equal((await command(other,otherSetup.requestToken,itemPath+'/check-in',{status:'done'},'PUT')).status,404);
  assert.deepEqual(await saved(await other.request(path)),[]);
  await saved(await command(owner,token,itemPath+'/check-in',{status:'skipped'},'PUT'));
  await Promise.all(Array.from({length:2},()=>command(owner,token,itemPath+'/check-in',{status:'done'},'PUT').then(saved)));
  assert.equal(await sql(`SELECT COUNT(*) FROM activity.RoutineCheckIn WHERE RoutineId=${id}`),'1');
  await sql(`UPDATE activity.RoutineCheckIn SET LocalDate=DATEADD(day,-1,LocalDate) WHERE RoutineId=${id};
    UPDATE activity.OfflineRoutine SET CreatedAtUtc=DATEADD(day,-1,CreatedAtUtc) WHERE Id=${id};`);
  await saved(await command(owner,token,itemPath,{...edit,title:'Read on paper',recurrence:'biweekly',paused:true},'PUT'));
  assert.equal((await command(owner,token,itemPath+'/check-in',{status:'done'},'PUT')).status,409);
  const fresh = session();
  await fresh.signIn('routine-owner',false);
  const freshToken = (await fresh.read()).requestToken;
  const item = (await saved(await fresh.request(path))).find(row=>row.id===first.id);
  assert.equal(item.title,'Read on paper');
  assert.equal(item.schedule.length,2);
  assert.equal(item.schedule.at(-1).paused,true);
  assert.equal(item.checkIns[0].title,edit.title);
  assert.equal(item.checkIns[0].status,'done');
  await saved(await command(fresh,freshToken,itemPath,undefined,'DELETE'));
  const archived = (await saved(await fresh.request(path))).find(row=>row.id===first.id);
  assert.equal(archived.removedOn,state.today);
  assert.deepEqual(archived.checkIns,item.checkIns);
  assert.equal((await saved(await fresh.request(recovery))).activities.history.length,0);
});

test('confirming each Weekly Review saves one week and preserves earlier actions', async () => {
  const owner = session(), other = session();
  await owner.signIn('weekly-schedule');
  await other.signIn('weekly-other');
  await Promise.all([finishSetup(owner),finishSetup(other)]);
  const preview = await saved(await owner.request(recovery));
  const edited = await saved(await writePlan(owner,preview,{...preview.plan.preferences,
    activityTypes:['visual-observation','digital-judgment'],routine:{title:'Walk outside',minutes:5,days:[0,3]}}));
  const active = await saved(await writePlan(owner,{...edited,requestToken:preview.requestToken}));
  const otherState = await saved(await other.request(recovery));
  const review = (account,token,week,confirm=false,change={}) =>
    account.request(recovery+'/weekly-review'+(confirm?'':'/preview'),{method:'POST',
      headers:{RequestVerificationToken:token,'Content-Type':'application/json'},
      body:JSON.stringify({cycleId:active.cycleId,week,manageable:'about-right',fit:'good-fit',choice:'keep',...change})});
  assert.equal((await review(owner,preview.requestToken,1)).status,409);
  assert.equal((await review(owner,preview.requestToken,2,true)).status,409);
  assert.equal((await review(other,otherState.requestToken,1,true)).status,404);
  assert.equal((await review(owner,preview.requestToken,1,true,{choice:'adjust',adjustment:{days:4,minutes:5,activityType:'protected-work'}})).status,400);
  const shift = days => sql(`UPDATE a SET LocalDate=DATEADD(day,-${days},a.LocalDate) FROM recovery.ScheduledAction a
    JOIN recovery.RecoveryCycle c ON c.Id=a.CycleId WHERE c.PublicId='${active.cycleId}';
    UPDATE recovery.RecoveryCycle SET StartLocalDate=DATEADD(day,-${days},StartLocalDate),
      EndLocalDate=DATEADD(day,-${days},EndLocalDate) WHERE PublicId='${active.cycleId}';`);
  await shift(5);
  const original = active.actions.find(action=>action.kind==='Practice');
  await sql(`UPDATE recovery.ScheduledAction SET Status='Completed' WHERE CONCAT('sql-action-',Id)='${original.id}'`);
  const offset = (state,date) => (Date.parse(date)-Date.parse(state.startsOn))/86400000;
  for (let week=1; week<=4; week++) {
    const state = await saved(await owner.request(recovery));
    const proposed = await saved(await review(owner,state.requestToken,week));
    assert.equal(state.reviews.length,week-1);
    assert.ok(state.actions.every(action=>offset(state,action.date)<week*7));
    if (week<4) {
      assert.ok(proposed.actions.length>0);
      assert.ok(proposed.actions.every(action=>offset(state,action.date)>=week*7 && offset(state,action.date)<(week+1)*7));
    } else assert.deepEqual(proposed.actions,[]);
    const next = await Promise.all(Array.from({length:2},()=>review(owner,state.requestToken,week,true).then(saved)));
    assert.deepEqual(next[0],next[1]);
    const after = await saved(await owner.request(recovery));
    assert.equal(after.reviews.length,week);
    assert.equal(after.actions.find(action=>action.id===original.id).status,'Completed');
    assert.equal(after.actions.length,state.actions.length+next[0].scheduled);
    assert.ok(after.actions.filter(action=>action.kind==='Practice').every(action=>
      ['visual-observation','digital-judgment'].includes(action.activityType)));
    if (week<4) {
      assert.equal(after.plan.weeks[week].detailed,true);
      await shift(7);
    }
  }
  assert.match(await sql(`SELECT COUNT(*),SUM(CASE WHEN Status='Accepted' THEN 1 ELSE 0 END)
    FROM recovery.PlanRevision WHERE CycleId=(SELECT Id FROM recovery.RecoveryCycle WHERE PublicId='${active.cycleId}')`),/4\s+1/);
});

async function shiftRecoveryCycle(cycleId, days) {
  await sql(`UPDATE a SET LocalDate=DATEADD(day,-${days},a.LocalDate) FROM recovery.ScheduledAction a
    JOIN recovery.RecoveryCycle c ON c.Id=a.CycleId WHERE c.PublicId='${cycleId}';
    UPDATE r SET EffectiveFromLocalDate=DATEADD(day,-${days},r.EffectiveFromLocalDate) FROM recovery.PlanRevision r
    JOIN recovery.RecoveryCycle c ON c.Id=r.CycleId WHERE c.PublicId='${cycleId}';
    UPDATE recovery.RecoveryCycle SET StartLocalDate=DATEADD(day,-${days},StartLocalDate),
      EndLocalDate=DATEADD(day,-${days},EndLocalDate) WHERE PublicId='${cycleId}';`);
}

function requestReview(account, state, fields, preview = true) {
  return command(account,state.requestToken,recovery+'/weekly-review'+(preview?'/preview':''),
    {cycleId:state.cycleId,week:1,manageable:'about-right',fit:'good-fit',choice:'accept',...fields});
}

test('Weekly Review uses linked SQL evidence, labels unknown evidence, and saves only the confirmed adaptive week', async () => {
  const owner = session(), other = session();
  await owner.signIn('weekly-evidence');
  await other.signIn('weekly-evidence-other');
  await finishSetup(owner);
  const draft = await saved(await owner.request(recovery));
  const edited = await saved(await writePlan(owner,draft,{...draft.plan.preferences,
    activityTypes:['visual-observation','depth'],practiceDays:[0,1,2,6],routine:{title:'Walk outside',minutes:5,days:[0,1]}}));
  await saved(await writePlan(owner,{...edited,requestToken:draft.requestToken}));
  await activateFor(other,['depth']);
  const active = await saved(await owner.request(recovery));
  const otherState = await saved(await other.request(recovery));
  assert.equal((await requestReview(other,{...active,requestToken:otherState.requestToken},{})).status,404);
  const weekOne = active.reviewWeeks[0];
  assert.equal(weekOne.status,'Upcoming');
  assert.equal((Date.parse(weekOne.dueOn)-Date.parse(weekOne.opensOn))/86400000,1);
  assert.equal((Date.parse(weekOne.dueOn)-Date.parse(active.startsOn))/86400000,6);
  assert.equal((await requestReview(owner,active,{})).status,409);
  const [missed,scored,unknown,upcoming] = active.actions.filter(row=>row.kind==='Practice');
  await sql(`UPDATE recovery.ScheduledAction SET LocalDate='${active.today}' WHERE Id=${Number(scored.id.slice(11))};
    UPDATE recovery.ScheduledAction SET Status='Completed' WHERE Id=${Number(unknown.id.slice(11))};`);
  const route = '/api/activities/depth/'+scored.id.slice(11)+'/attempt';
  const attempt = await saved(await command(owner,active.requestToken,route));
  const result = await saved(await command(owner,active.requestToken,route+'/submit',{answers:[0,1,2,3]}));
  const routine = active.routines[0].id.slice(12);
  await saved(await command(owner,active.requestToken,'/api/offline-routines/'+routine+'/check-in',{status:'done'},'PUT'));
  await shiftRecoveryCycle(active.cycleId,4);
  assert.equal((await requestReview(owner,active,{})).status,409);
  await shiftRecoveryCycle(active.cycleId,1);
  await sql(`UPDATE activity.RoutineCheckIn SET LocalDate=DATEADD(day,-5,LocalDate) WHERE RoutineId=${Number(routine)};
    DECLARE @owner bigint = (SELECT PersonId FROM recovery.RecoveryCycle WHERE PublicId='${active.cycleId}');
    DECLARE @other bigint = (SELECT PersonId FROM recovery.RecoveryCycle WHERE PublicId='${otherState.cycleId}');
    INSERT shield.ExtensionInstallation(PersonId, InstallationPublicId, BrowserCode, ExtensionVersion, SyncKeyHash, Status, PairedAtUtc)
      VALUES (@owner, NEWID(), N'chrome', N'0.1.0', 0x01, N'Connected', DATEADD(day,-6,SYSUTCDATETIME()));
    DECLARE @installation bigint = SCOPE_IDENTITY();
    INSERT shield.BrowserUsagePeriod(PersonId, InstallationId, LocalDate, TimeZoneId, ObservedSeconds, CoverageSeconds, SequenceNo, ReceivedAtUtc)
      VALUES (@owner, @installation, '${active.today}', N'Asia/Amman', 120, 300, 1, SYSUTCDATETIME()),
             (@owner, @installation, '${active.today}', N'Asia/Amman', 0, 0, 2, SYSUTCDATETIME()),
             (@other, @installation, '${active.today}', N'Asia/Amman', 240, 300, 3, SYSUTCDATETIME())`);
  const due = await saved(await owner.request(recovery));
  const {evidence} = due.reviewWeeks[0];
  assert.equal(due.reviewWeeks[0].status,'Due');
  assert.deepEqual([evidence.scheduled,evidence.due,evidence.completed,evidence.missed,evidence.unavailable],[4,2,1,1,1]);
  const rows = Object.fromEntries(evidence.practices.map(row=>[row.actionId,row]));
  assert.equal(rows[missed.id].status,'Missed');
  assert.equal(rows[scored.id].result.id,result.result.id);
  assert.equal(rows[scored.id].evidenceTier,'System-scored');
  assert.equal(rows[unknown.id].status,'Unavailable');
  assert.equal(rows[unknown.id].result,null);
  assert.equal(rows[upcoming.id].status,'Upcoming');
  assert.deepEqual(evidence.routine,{scheduledDays:2,doneDays:1,skippedDays:0});
  assert.equal(evidence.browser.observedSeconds,120);
  assert.equal((await saved(await other.request(recovery))).reviewWeeks[0].evidence.browser,null);
  const choices = {choice:'accept',manageable:'too-much',fit:'mixed'};
  const proposed = await saved(await requestReview(owner,due,choices));
  assert.deepEqual(proposed.preferences.activityTypes,['depth','visual-observation']);
  assert.equal(proposed.preferences.practiceDays.length,2);
  assert.equal(proposed.nextWeek,2);
  assert.ok(proposed.reasons.some(reason=>reason.includes('stronger recorded answers')));
  const adjusted = await saved(await requestReview(owner,due,{choice:'adjust',
    adjustment:{days:3,minutes:15,activityType:'listening'}}));
  assert.equal(adjusted.preferences.minutes,15);
  assert.equal(adjusted.actions.filter(row=>row.kind==='practice'&&row.activityType==='listening'&&row.level===1).length,3);
  assert.equal((await requestReview(owner,due,{...choices,choice:'keep'})).status,400);
  assert.equal((await requestReview(owner,due,{...choices,proposalToken:'A'.repeat(64)},false)).status,409);
  assert.deepEqual((await saved(await owner.request(recovery))).actions,due.actions);
  const confirmation = {...choices,proposalToken:proposed.proposalToken};
  const retried = await Promise.all(Array.from({length:2},()=>requestReview(owner,due,confirmation,false).then(saved)));
  assert.deepEqual(retried[0],retried[1]);
  const fresh = session();
  await fresh.signIn('weekly-evidence',false);
  const reloaded = await saved(await fresh.request(recovery));
  assert.deepEqual(reloaded.plan.weeks.map(week=>week.detailed),[true,true,false,false]);
  assert.deepEqual(reloaded.reviews[0].evidence,evidence);
  assert.deepEqual(reloaded.actions.slice(0,due.actions.length).filter(row=>row.kind==='Practice'),
    due.actions.filter(row=>row.kind==='Practice'));
  assert.equal((await saved(await fresh.request(route))).attemptId,attempt.attemptId);
  assert.equal(reloaded.planChanges[0].preferences.practiceDays.length,4);
  assert.equal(reloaded.planChanges[1].preferences.practiceDays.length,2);
  assert.equal(reloaded.planChanges[1].effectiveOn,proposed.actions[0].date);
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.AuditEvent WHERE ResourceKind='WeeklyReview'
    AND ResourceId=${Number(reloaded.reviews[0].id.slice(11))} AND Action='WeeklyReviewConfirmed'`),'1');
});

test('an overdue review can continue conservatively without backfill and stays open for answers', async () => {
  const owner = session();
  await owner.signIn('weekly-return');
  const active = await activateFor(owner,['depth']);
  const before = await saved(await owner.request(recovery));
  const skip = {choice:'continue',manageable:null,fit:null};
  assert.equal((await requestReview(owner,before,skip)).status,409);
  await shiftRecoveryCycle(active.cycleId,15);
  const late = await saved(await owner.request(recovery));
  assert.equal(late.reviewWeeks[0].status,'Overdue');
  assert.equal(late.reviewWeeks[0].canContinue,true);
  assert.equal(late.reviewWeeks[1].status,'Unavailable');
  assert.equal(late.reviewWeeks[1].evidence.missed,0);
  assert.equal(late.reviewWeeks[1].evidence.browser,null);
  assert.ok(late.activities.catalog.some(item=>item.access.allowed&&!item.access.core));
  const proposed = await saved(await requestReview(owner,late,skip));
  assert.equal(proposed.nextWeek,3);
  assert.ok(proposed.actions.every(row=>row.date>=late.today));
  assert.ok(proposed.preferences.practiceDays.length<late.plan.preferences.practiceDays.length);
  const inputs = {...skip,proposalToken:proposed.proposalToken};
  const receipts = await Promise.all(Array.from({length:2},()=>requestReview(owner,late,inputs,false).then(saved)));
  assert.deepEqual(receipts[0],receipts[1]);
  assert.equal(receipts[0].review.decision,'auto');
  const continued = await saved(await owner.request(recovery));
  assert.deepEqual(continued.plan.weeks.map(week=>week.detailed),[true,false,true,false]);
  assert.equal(continued.reviewWeeks[0].status,'Continued');
  assert.equal(continued.reviewWeeks[0].canContinue,false);
  assert.equal(continued.actions.find(row=>row.kind==='WeeklyReview').status,'Due');
  const fresh = session();
  await fresh.signIn('weekly-return',false);
  const back = await saved(await fresh.request(recovery));
  assert.deepEqual(back.actions,continued.actions);
  const formal = await saved(await requestReview(fresh,back,{}));
  assert.deepEqual(formal.actions,[]);
  const recorded = await saved(await requestReview(fresh,back,{proposalToken:formal.proposalToken},false));
  assert.equal(recorded.scheduled,0);
  assert.equal(recorded.review.id,receipts[0].review.id);
  const after = await saved(await fresh.request(recovery));
  assert.equal(after.reviewWeeks[0].status,'Reviewed');
  assert.equal(after.reviews.length,1);
  assert.equal(after.planChanges.length,2);
  assert.equal(after.actions.length,continued.actions.length);
  assert.deepEqual(after.plan.weeks.map(week=>week.detailed),[true,false,true,false]);
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.AuditEvent WHERE ResourceKind='WeeklyReview'
    AND ResourceId=${Number(recorded.review.id.slice(11))} AND Action IN ('WeeklyReviewConfirmed','WeeklyReviewContinued')`),'2');
});


function submitCycleReview(account, state, reflection) {
  return command(account,state.requestToken,recovery+'/cycle-review',{cycleId:state.cycleId,reflection});
}

function continueCycle(account, state, choice='next') {
  return command(account,state.requestToken,recovery+'/continue',{cycleId:state.cycleId,choice});
}

test('Day 28 stays active, Day 29 ends the cycle, and Cycle 2 preserves the four-week evidence and earned level', async () => {
  const owner = session(), other = session();
  await owner.signIn('full-cycle-owner');
  await other.signIn('full-cycle-other');
  await Promise.all([activateFor(owner,['depth']),activateFor(other,['listening'])]);
  const original = await saved(await owner.request(recovery));
  const otherState = await saved(await other.request(recovery));
  assert.equal(original.timeZone,'Asia/Amman');
  assert.equal((Date.parse(original.endsOn)-Date.parse(original.startsOn))/86400000,27);
  for(const [index,week] of original.reviewWeeks.entries())
    assert.equal((Date.parse(week.dueOn)-Date.parse(original.startsOn))/86400000,6+index*7);
  assert.equal((await submitCycleReview(owner,original,'Still active')).status,409);
  assert.equal((await continueCycle(owner,original)).status,409);
  assert.equal((await submitCycleReview(other,{...original,requestToken:otherState.requestToken},'Foreign')).status,404);
  assert.equal((await continueCycle(other,{...original,requestToken:otherState.requestToken})).status,404);

  const firstRoutine = original.routines[0].id;
  await saved(await command(owner,original.requestToken,'/api/offline-routines/'+firstRoutine.slice(12)+'/check-in',{status:'done'},'PUT'));
  const catalog = JSON.parse(await readFile(join(web,'App_Data','practices.json'),'utf8')).definitions;
  const attempts = [];
  for(let index=0;index<3;index++) {
    const current = await saved(await owner.request(recovery));
    const action = current.actions.find(item=>item.kind==='Practice'&&item.date===current.today);
    const path = '/api/activities/depth/'+action.id.slice(11)+'/attempt';
    await saved(await command(owner,current.requestToken,path));
    const key = catalog.find(exercise=>exercise.id===action.activityCode).questions.map(question=>question.answer);
    const submitted = await saved(await command(owner,current.requestToken,path+'/submit',{answers:key}));
    attempts.push(submitted.result);
    if(index<2)await shiftRecoveryCycle(original.cycleId,2);
  }
  const progressed = await saved(await owner.request(recovery));
  assert.equal(progressed.activities.levels.depth.eligible,true);
  assert.equal((await saved(await command(owner,progressed.requestToken,'/api/activities/levels',
    {type:'depth',choice:'next',level:1}))).level,2);
  await shiftRecoveryCycle(original.cycleId,1);
  for(let week=1;week<=4;week++){
    const state = await saved(await owner.request(recovery));
    const choice = week===4?{choice:'adjust',adjustment:{days:2,minutes:15,activityType:'depth'}}:{choice:'keep'};
    assert.equal(state.reviewWeeks[week-1].status,'Due');
    assert.deepEqual(state.plan.weeks.map(item=>item.detailed),[1,2,3,4].map(item=>item<=week));
    const proposed = await saved(await requestReview(owner,state,{week,...choice}));
    assert.equal(proposed.nextWeek,week===4?null:week+1);
    assert.ok(proposed.actions.filter(row=>row.kind==='practice').every(row=>row.level===2));
    const recorded = await saved(await requestReview(owner,state,{week,...choice,proposalToken:proposed.proposalToken},false));
    assert.equal(recorded.review.week,week);
    if(week<4) await shiftRecoveryCycle(original.cycleId,week===3?8:7);
  }

  const lastDay = await saved(await owner.request(recovery));
  assert.equal(lastDay.today,lastDay.endsOn);
  assert.equal(lastDay.status,'Active');
  assert.equal(lastDay.endedAtUtc,null);
  assert.equal(lastDay.reviews.length,4);
  assert.equal((await submitCycleReview(owner,lastDay,'A premature review')).status,409);
  assert.equal((await continueCycle(owner,lastDay)).status,409);
  await shiftRecoveryCycle(original.cycleId,1);
  // Keep the original check-in on its corresponding Week 1 date in the shifted fixture.
  await sql(`UPDATE checkin SET LocalDate=c.StartLocalDate FROM activity.RoutineCheckIn checkin
    JOIN recovery.RecoveryCycle c ON c.PersonId=checkin.PersonId WHERE c.PublicId='${original.cycleId}'
    AND checkin.RoutineId=${Number(firstRoutine.slice(12))}`);
  const [ended, retried] = await Promise.all(Array.from({length:2},()=>owner.request(recovery).then(saved)));
  assert.equal(ended.status,'Ended');
  assert.equal(ended.endedAtUtc,retried.endedAtUtc);
  assert.equal(Date.parse(ended.endedAtUtc),Date.parse(ended.today+'T00:00:00+03:00'));
  assert.equal(ended.finalEvidence.weeks.length,4);
  assert.equal(ended.finalEvidence.weeks[0].evidence.completed,3);
  assert.equal(ended.finalEvidence.reportedRoutineDays,1);
  assert.deepEqual(ended.finalEvidence.weeks[0].evidence.practices.map(item=>item.result),attempts);
  assert.equal(ended.finalEvidence.weeks[0].evidence.browser,null);
  assert.equal((await continueCycle(owner,ended)).status,409);
  assert.equal((await submitCycleReview(owner,ended,' ')).status,400);
  const reflection='I want to keep reading at the pace I chose during Week 4.';
  const final = await Promise.all(Array.from({length:2},()=>submitCycleReview(owner,ended,reflection).then(saved)));
  assert.deepEqual(final[0],final[1]);
  assert.deepEqual(final[0].evidence,ended.finalEvidence);
  const reviewed = await saved(await owner.request(recovery));
  assert.equal(reviewed.status,'Reviewed');
  assert.deepEqual(reviewed.cycleReview,final[0]);
  assert.deepEqual(reviewed.continuations.find(item=>item.choice==='next'),{choice:'next',practiceDays:2,minutes:15});
  assert.deepEqual(reviewed.actions,ended.actions);
  const fresh = session();
  await fresh.signIn('full-cycle-owner',false);
  const reloaded = await saved(await fresh.request(recovery));
  assert.equal(reloaded.cycleReview.reflection,reflection);
  const next = await Promise.all(Array.from({length:2},()=>continueCycle(fresh,reloaded).then(saved)));
  assert.deepEqual(next[0],next[1]);
  assert.equal((await continueCycle(fresh,reloaded,'maintenance')).status,409);
  const preview = await saved(await fresh.request(recovery));
  assert.equal(preview.cycleId,next[0].cycleId);
  assert.equal(preview.cycleNumber,2);
  assert.equal(preview.status,'Preview');
  assert.equal(preview.activatedAtUtc,null);
  assert.deepEqual(preview.actions,[]);
  assert.equal(preview.plan.preferences.minutes,15);
  assert.equal(preview.plan.preferences.practiceDays.length,2);
  assert.equal(preview.activities.levels.depth.level,2);
  assert.equal(preview.activities.history.filter(row=>row.result?.score===1).length,3);
  assert.deepEqual(preview.history.find(item=>item.cycleId===ended.cycleId).cycleReview,final[0]);

  const activated = await Promise.all(Array.from({length:2},()=>writePlan(fresh,preview).then(saved)));
  assert.equal(activated[0].cycleId,activated[1].cycleId);
  const cycleTwo = await saved(await fresh.request(recovery));
  assert.equal(cycleTwo.status,'Active');
  assert.equal((Date.parse(cycleTwo.endsOn)-Date.parse(cycleTwo.startsOn))/86400000,27);
  assert.deepEqual(cycleTwo.plan.weeks.map(item=>item.detailed),[true,false,false,false]);
  assert.ok(cycleTwo.actions.every(row=>(Date.parse(row.date)-Date.parse(cycleTwo.startsOn))/86400000<7));
  assert.ok(cycleTwo.actions.filter(row=>row.kind==='Practice').every(row=>row.level===2));
  assert.deepEqual(cycleTwo.history.find(item=>item.cycleId===ended.cycleId).cycleReview,final[0]);
  assert.equal(cycleTwo.activities.levels.depth.level,2);
  const audit = await sql(`SELECT e.Action,COUNT(*) FROM ops.AuditEvent e
    JOIN recovery.RecoveryCycle c ON c.Id=e.ResourceId WHERE c.PublicId='${ended.cycleId}' AND e.ResourceKind='RecoveryCycle'
    AND e.Action IN ('RecoveryCycleEnded','RecoveryCycleReviewed','RecoveryContinuationChosen') GROUP BY e.Action`);
  assert.match(audit,/RecoveryCycleEnded\s+1/);
  assert.match(audit,/RecoveryCycleReviewed\s+1/);
  assert.match(audit,/RecoveryContinuationChosen\s+1/);
  assert.equal(await sql(`SELECT COUNT(*) FROM recovery.RecoveryCycle WHERE PersonId=
    (SELECT PersonId FROM recovery.RecoveryCycle WHERE PublicId='${ended.cycleId}') AND Status='Active'`),'1');
  assert.deepEqual((await saved(await other.request(recovery))).history,[]);
});

test('Maintenance keeps the approved one-day pace and requires its own preview and activation', async () => {
  const owner = session();
  await owner.signIn('maintenance-owner');
  const active = await activateFor(owner,['listening']);
  await shiftRecoveryCycle(active.cycleId,28);
  const ended = await saved(await owner.request(recovery));
  assert.equal(ended.reviewWeeks[1].evidence.scheduled,0);
  assert.equal(ended.reviewWeeks[1].evidence.missed,0);
  await saved(await submitCycleReview(owner,ended,'A lighter week fits my schedule.'));
  await saved(await continueCycle(owner,ended,'maintenance'));
  const preview = await saved(await owner.request(recovery));
  assert.equal(preview.kind,'Maintenance');
  assert.equal(preview.status,'Preview');
  assert.deepEqual(preview.actions,[]);
  assert.equal(preview.plan.preferences.practiceDays.length,1);
  const overLimit = {...preview.plan.preferences,practiceDays:[0,2]};
  assert.equal((await writePlan(owner,preview,overLimit)).status,400);
  await saved(await writePlan(owner,preview));
  await shiftRecoveryCycle(preview.cycleId,5);
  const maintenance = await saved(await owner.request(recovery));
  assert.equal(maintenance.actions.filter(item=>item.kind==='Practice').length,1);
  assert.equal((await requestReview(owner,maintenance,{choice:'adjust',
    adjustment:{days:2,minutes:5,activityType:'listening'}})).status,400);
  const proposed = await saved(await requestReview(owner,maintenance,{choice:'keep'}));
  assert.equal(proposed.actions.filter(item=>item.kind==='practice').length,1);
});


const insightsPath = '/api/insights';

async function scoreInsightPractice(account, state, action, exercise) {
  const base = '/api/activities/attempts';
  const started = await saved(await command(account,state.requestToken,base,{
    requestId:randomUUID(),...(action ? {actionId:Number(action.id.slice(11))} : {code:exercise.id}),
    mode:exercise.practiceType==='listening'?'transcript':'standard'
  }));
  const attempt = base+'/'+started.attemptId;
  if (exercise.practiceType==='visual-observation') await saved(await command(account,state.requestToken,attempt+'/observe'));
  const answers = exercise.questions.map(question=>question.answer);
  if (['visual-observation','digital-judgment'].includes(exercise.practiceType))
    for (const [question,answer] of answers.entries())
      await saved(await command(account,state.requestToken,attempt+'/answer',{question,answer}));
  const first = await saved(await command(account,state.requestToken,attempt+'/submit',{answers}));
  const retry = await saved(await command(account,state.requestToken,attempt+'/submit',{answers}));
  assert.deepEqual(first.result,retry.result);
  return first.result;
}

test('Commercial proposals and browser payment fixtures cannot change Identity, core access or resource grants', async () => {
  const prefix = 'commercial-boundaries';
  const f = await workFixture(prefix);
  const {student,coach,supervisor,rep,north,initiative} = f;
  const ordinary = session(), admin = session();
  await Promise.all([ordinary.signIn(prefix+'-member'),admin.signIn(prefix+'-admin')]);
  await sqlAdmin(prefix+'-admin');
  const identity = () => sql(`SELECT CONCAT(p.Id,'|',p.PublicId,'|',u.PersonId,'|',p.IndividualEnabledAtUtc)
    FROM iam.Person p JOIN dbo.AspNetUsers u ON u.PersonId=p.Id
    WHERE u.NormalizedEmail=UPPER('${prefix}-member@example.test');`);

  await activateFor(ordinary,['visual-observation']);
  const plan = await saved(await ordinary.request(recovery));
  const action = plan.actions.find(row=>row.kind==='Practice'&&row.date===plan.today);
  const {definitions} = JSON.parse(await readFile(join(web,'App_Data','practices.json'),'utf8'));
  const result = await scoreInsightPractice(ordinary,plan,action,definitions.find(row=>row.id===action.activityCode));
  assert.equal(result.score,1);
  const gardenPath = '/api/personal-garden';
  const gardenBefore = await saved(await ordinary.request(gardenPath));
  assert.ok(gardenBefore.types.some(row=>row.sources.length>0));
  const identityBefore = await identity();
  const attempt = Number(result.id.slice(12));
  const practice = () => sql(`SELECT CONCAT(PracticeVersionId,'|',ScoreValue,'|',Valid,'|',OutcomeCode)
    FROM activity.PracticeAttempt WHERE Id=${attempt};`);
  const practiceBefore = await practice();
  assert.ok(identityBefore && practiceBefore);

  const paid = randomUUID(), title = 'Organizer-priced woodland walk';
  const owner = outdoorApi+'/owned/'+north+'/'+paid;
  const draft = outdoorDraft(title,{cost:{type:'Paid',price:12,currency:'JOD'}});
  const priced = await saved(await groupPut(rep,f.repToken,owner+'/draft',{draft,stage:6}));
  await saved(await command(rep,f.repToken,owner+'/publish',{version:priced.version,organizerResponsibilityConfirmed:true}));

  const forged = 'plan=plus&paymentStatus=paid&entitlement=plus';
  const expired = 'plan=plus&paymentStatus=expired';
  const browser = await chromium.launch({headless:true});
  const nav = {waitUntil:'domcontentloaded'};
  const errors = [];
  async function tab(account) {
    const context = await browser.newContext({viewport:{width:390,height:850},reducedMotion:'reduce'});
    if (account) await context.addCookies([{name:'DeepSproutAuth',
      value:account.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror',error=>errors.push(error.message));
    return page;
  }
  try {
    const pricing = origin+'/pricing';
    const guest = await tab(), member = await tab(ordinary), preview = await tab(admin);
    await guest.goto(pricing,nav);
    assert.equal(await guest.getByRole('link',{name:'Continue for free'}).getAttribute('href'),'/register');
    await member.goto(pricing+'?'+forged,nav);
    const demoRecords = await member.evaluate(async () => {
      const {read,write,DATA_KEY} = await import('/src/admin/store.js');
      const data = read();
      data.subscriptions = [{id:'sample-subscription',userId:'browser-member',planId:'annual',
        amount:2999,currency:'USD',interval:'year',status:'active'}];
      data.payments = [{id:'sample-payment',userId:'browser-member',amount:2999,currency:'USD',status:'paid'}];
      write(data);
      return localStorage.getItem(DATA_KEY);
    });
    const writes = [];
    member.on('request',request=>{if (!['GET','HEAD'].includes(request.method())) writes.push(request.url());});
    await member.reload(nav);
    // Phase 9: Plus is a Stripe Sandbox subscription. Forged query flags and browser fixtures still show Free.
    const pricingText = await member.locator('main').innerText();
    assert.match(pricingText,/Stripe Sandbox/);
    assert.doesNotMatch(pricingText,/sample-payment|Manage subscription/);
    assert.equal(await member.locator('#plan-free .current-tag').count(),1);
    assert.equal(await member.locator('#plan-monthly .current-tag, #plan-annual .current-tag').count(),0);
    await member.getByRole('button',{name:'Show differences only'}).click();
    assert.equal(await member.getByRole('button',{name:'Show all features'}).getAttribute('aria-pressed'),'true');
    assert.match(await member.getByRole('link',{name:'Continue for free'}).getAttribute('href'),/recovery-plan/);
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1));
    await member.goto(origin+'/member/profile?'+forged,nav);
    await member.getByRole('heading',{name:'Membership'}).waitFor();
    assert.deepEqual(writes,[]);
    assert.equal(await member.evaluate(()=>localStorage.getItem('deepsprout-admin-demo-v1')),demoRecords);
    for (const [path,status] of [['/api/admin/overview',403],['/admin',403],
      [institutionApi+'/mine/'+north,404],[staffScope('Coach',initiative),404],[staffScope('Supervisor',initiative),404]]) {
      assert.equal((await member.request.get(origin+path+'?'+forged)).status(),status,path);
    }
    assert.equal((await ordinary.request(recovery+'?'+forged)).status,200);
    assert.deepEqual(await saved(await ordinary.request(gardenPath+'?'+forged)),gardenBefore);
    assert.equal(await identity(),identityBefore);
    assert.equal(await practice(),practiceBefore);

    await preview.addInitScript(records=>{
      localStorage.setItem('deepsprout-admin-demo-session','active');
      localStorage.setItem('deepsprout-admin-demo-v1',records);
    },demoRecords);
    await preview.goto(origin+'/admin?legacy=1#/subscriptions',nav);
    await preview.getByRole('heading',{name:'Subscriptions & Revenue'}).waitFor();
    await preview.getByText(/Totals and records are simulated/).waitFor();
    await preview.getByRole('heading',{name:'Simulated payment records'}).waitFor();
    await preview.getByText('sample-payment',{exact:true}).waitFor();

    await member.goto(origin+explorePage+'#experience='+paid,nav);
    const sheet = member.locator('#ex-sheet');
    await sheet.getByRole('heading',{name:title}).waitFor();
    await sheet.getByText('12 JOD · price disclosure',{exact:true}).waitFor();
    await sheet.getByText('DeepSprout does not collect payment for this booking.').waitFor();
    const booking = priceAcknowledged => command(ordinary,plan.requestToken,outdoorApi+'/'+paid+'/bookings',
      {requestId:randomUUID(),revision:1,age:25,mode:'InPerson',consent:true,eligibility:true,priceAcknowledged});
    assert.equal((await booking(false)).status,400);
    assert.equal((await saved(await booking(true))).status,'Confirmed');
    await member.reload(nav);
    await sheet.getByText('DeepSprout does not collect payment for this booking.').waitFor();
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }

  for (const [account,path] of [[rep,institutionApi+'/mine/'+north],[coach,staffScope('Coach',initiative)],
    [supervisor,staffScope('Supervisor',initiative)],[student,studentView(initiative)]]) {
    assert.equal((await account.request(path+(path.includes('?')?'&':'?')+expired)).status,200,path);
  }
  await saved(await command(rep,f.repToken,staffOwned(initiative,f.coachId,'revoke'),{reason:'Test current access.'}));
  assert.equal((await coach.request(staffScope('Coach',initiative)+'?'+forged)).status,404);
  const person = identityBefore.split('|')[1];
  assert.equal((await command(admin,await communityToken(admin),'/api/admin/accounts/'+person+'/suspend',
    {reason:'Commercial authorization test.'})).status,204);
  assert.equal((await ordinary.request(recovery+'?'+forged)).status,401);
  assert.equal((await ordinary.request(gardenPath+'?'+forged)).status,401);
  // Phase 9 adds exactly the three approved billing tables; forged flags and browser fixtures created no billing rows.
  assert.equal(await sql(`SELECT COUNT(*) FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
    WHERE s.name = 'commercial' OR t.name IN ('Invoice','Entitlement');`),'0');
  assert.equal(await sql(`SELECT COUNT(*) FROM sys.tables WHERE SCHEMA_NAME(schema_id)='billing';`),'3');
  assert.equal(await sql(`SELECT (SELECT COUNT(*) FROM billing.Subscription) + (SELECT COUNT(*) FROM billing.Payment);`),'0');
});

test('Insights reports owner-scoped SQL evidence for four practices, linked completions and distinct routine days', async () => {
  const owner = session(), other = session(), anonymous = session();
  await owner.signIn('insights-owner');
  await other.signIn('insights-other');
  assert.equal((await anonymous.request(insightsPath)).status,401);
  const empty = await saved(await other.request(insightsPath));
  assert.equal(empty.current,null);
  assert.equal(empty.comparison,null);
  assert.deepEqual(empty.routine.doneDays,[]);
  assert.ok(empty.practices.every(row=>!row.progress&&!row.latest&&row.validAttempts===0));
  await finishSetup(owner);
  const preview = await saved(await owner.request(recovery));
  const families=['depth','listening','visual-observation','digital-judgment'];
  const edited = await saved(await writePlan(owner,preview,{...preview.plan.preferences,activityTypes:families,
    practiceDays:[0,1,2,3],routine:{title:'Owner Reading Routine',minutes:5,days:[0,1,2,3]}}));
  await saved(await writePlan(owner,{...edited,requestToken:preview.requestToken}));
  const definitions = JSON.parse(await readFile(join(web,'App_Data','practices.json'),'utf8')).definitions;

  let result;
  for (const [index,family] of families.entries()) {
    const state = await saved(await owner.request(recovery));
    const action = state.actions.find(row=>row.kind==='Practice'&&row.date===state.today);
    assert.equal(action.activityType,family);
    result = await scoreInsightPractice(owner,state,action,definitions.find(item=>item.id===action.activityCode));
    assert.equal(result.score,1);
    if(index<3)await shiftRecoveryCycle(state.cycleId,1);
  }
  const state = await saved(await owner.request(recovery));
  await saved(await command(owner,state.requestToken,'/api/offline-routines/'+state.routines[0].id.slice(12)+'/check-in',{status:'done'},'PUT'));
  const add = title=>command(owner,state.requestToken,'/api/offline-routines',
    {title,days:[0,1,2,3,4,5,6],recurrence:'weekly',paused:false}).then(saved);
  const extra=await add('Extra done check-in'), skipped=await add('Skipped check-in');
  await saved(await command(owner,state.requestToken,'/api/offline-routines/'+extra.id.slice(12)+'/check-in',{status:'done'},'PUT'));
  await saved(await command(owner,state.requestToken,'/api/offline-routines/'+skipped.id.slice(12)+'/check-in',{status:'skipped'},'PUT'));
  // A second valid-looking attempt against the same action is never canonical.
  const attempt = Number(result.id.slice(12));
  await sql(`INSERT activity.PracticeAttempt(PersonId,PracticeVersionId,Source,ScheduledActionId,Status,Valid,OutcomeCode,
    ScoreValue,StartedAtUtc,EndedAtUtc,Title)
    SELECT PersonId,PracticeVersionId,Source,ScheduledActionId,Status,Valid,OutcomeCode,ScoreValue,StartedAtUtc,EndedAtUtc,Title
    FROM activity.PracticeAttempt WHERE Id=${attempt};
    INSERT recovery.ScheduledAction(CycleId,PersonId,PlanRevisionId,ActionKind,LocalDate,Status)
    SELECT CycleId,PersonId,PlanRevisionId,'Practice',LocalDate,'Completed'
    FROM recovery.ScheduledAction WHERE CompletedAttemptId=${attempt}`);
  const response = await owner.request(insightsPath);
  assert.match(response.headers.get('cache-control'),/no-store/);
  const metrics = await saved(response);
  assert.equal(metrics.current.cycle.number,1);
  assert.equal(metrics.current.week.number,1);
  assert.equal(metrics.current.day,4);
  assert.deepEqual(metrics.current.week.adherence,{scheduled:5,due:4,completed:4,missed:0,unavailable:1,completionRate:1});
  assert.deepEqual(metrics.routine.doneDays,[state.today]);
  assert.deepEqual(metrics.routine.skippedDays,[state.today]);
  assert.equal(metrics.current.cycle.reportedRoutineDays,1);
  for (const row of metrics.practices) {
    assert.equal(row.progress.level,1);
    assert.equal(row.progress.validAtLevel,1);
    assert.equal(row.validAttempts,1);
    assert.equal(row.rewardEligibleAttempts,1);
    assert.equal(row.latest.result.correctCount,4);
    assert.equal(row.comparableEarlier,null);
  }
  assert.match(metrics.practices.find(row=>row.activityType==='listening').latest.result.evidenceTier,/transcript/);
  assert.deepEqual(await saved(await other.request(insightsPath+'?cycleId='+state.cycleId)),empty);
  const fresh = session();
  await fresh.signIn('insights-owner',false);
  assert.deepEqual(await saved(await fresh.request(insightsPath)),metrics);
});

test('Insights compares complete cycles with matching scope and shows saved Weekly Review decisions', async () => {
  const owner = session();
  await owner.signIn('insights-history');
  const active = await activateFor(owner,['depth']);
  const catalog = JSON.parse(await readFile(join(web,'App_Data','practices.json'),'utf8')).definitions;
  const scoreFirst = async () => {
    const state = await saved(await owner.request(recovery));
    const action = state.actions.find(item=>item.kind==='Practice'&&item.date===state.today);
    return scoreInsightPractice(owner,state,action,catalog.find(item=>item.id===action.activityCode));
  };
  const finish = async cycle => {
    await shiftRecoveryCycle(cycle,5);
    for(let week=1;week<=4;week++){
      const state=await saved(await owner.request(recovery));
      await saved(await requestReview(owner,state,{week,choice:'keep'},false));
      if(week<4)await shiftRecoveryCycle(cycle,7);
    }
    await shiftRecoveryCycle(cycle,2);
    const ended=await saved(await owner.request(recovery));
    await saved(await submitCycleReview(owner,ended,'Keep the planned cadence.'));
    return await saved(await owner.request(recovery));
  };
  const priorScore = await scoreFirst();
  await finish(active.cycleId);
  const reviewed = await saved(await owner.request(recovery));
  await saved(await continueCycle(owner,reviewed));
  let metrics = await saved(await owner.request(insightsPath));
  assert.equal(metrics.current,null);
  assert.equal(metrics.history.length,1);
  assert.equal(metrics.history[0].reviews.length,4);
  assert.equal(metrics.history[0].reviews[0].decision,'KeepPace');
  assert.equal(metrics.history[0].adherence.missed,11);
  assert.equal(metrics.comparison,null);
  const preview = await saved(await owner.request(recovery));
  const second = await saved(await writePlan(owner,preview));
  const nextScore = await scoreFirst();
  await shiftRecoveryCycle(active.cycleId,28);
  await finish(second.cycleId);
  metrics = await saved(await owner.request(insightsPath));
  assert.equal(metrics.current.cycle.status,'Reviewed');
  assert.equal(metrics.current.week.number,4);
  assert.equal(metrics.current.cycle.reviews.at(-1).manageability,'about-right');
  assert.equal(metrics.history[0].number,1);
  assert.deepEqual([metrics.comparison.earlierCycle,metrics.comparison.laterCycle],[1,2]);
  assert.deepEqual([metrics.comparison.earlier.due,metrics.comparison.later.due],[12,12]);
  const depth = metrics.practices.find(item=>item.activityType==='depth');
  assert.equal(depth.latest.result.id,nextScore.id);
  assert.equal(depth.comparableEarlier.result.id,priorScore.id);
  const initialRevision = `CycleId=(SELECT Id FROM recovery.RecoveryCycle WHERE PublicId='${second.cycleId}') AND RevisionNo=1`;
  await sql(`UPDATE recovery.PlanRevision SET EffectiveFromLocalDate=DATEADD(day,1,EffectiveFromLocalDate) WHERE ${initialRevision}`);
  assert.equal((await saved(await owner.request(insightsPath))).comparison,null);
  await sql(`UPDATE recovery.PlanRevision SET EffectiveFromLocalDate=DATEADD(day,-1,EffectiveFromLocalDate) WHERE ${initialRevision}`);
  // Different goal contracts are not shown as comparable.
  await sql(`UPDATE recovery.PlanRevision SET GoalCode=N'offline-time' WHERE CycleId=(SELECT Id FROM
    recovery.RecoveryCycle WHERE PublicId='${second.cycleId}') AND Status='Accepted'`);
  assert.equal((await saved(await owner.request(insightsPath))).comparison,null);
});

test('the existing Insights UI displays real SQL and never substitutes browser metrics after a failed request', async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({reducedMotion:'reduce',viewport:{width:390,height:844}});
    await registerBrowser(context,'Insights Browser','insights-browser@example.test');
    const path = origin+'/member/insights';
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error=>errors.push(error.message));
    await page.goto(path);
    await page.locator('#week-body').getByText(/No data for a current cycle/).waitFor();
    const active = await activateBrowser(context,'depth');
    const action = active.actions.find(item=>item.kind==='Practice');
    const token = (await (await context.request.get(origin+recovery)).json()).requestToken;
    const options = {headers:{RequestVerificationToken:token}};
    const attempt = origin+'/api/activities/depth/'+action.id.slice(11)+'/attempt';
    assert.equal((await context.request.post(attempt,options)).status(),200);
    assert.equal((await context.request.post(attempt+'/submit',{...options,data:{answers:[0,1,2,3]}})).status(),200);
    const routine = active.routines[0].id.slice(12);
    assert.equal((await context.request.put(origin+'/api/offline-routines/'+routine+'/check-in',{...options,data:{status:'done'}})).status(),200);
    await page.reload();
    await page.getByRole('progressbar',{name:'Eligible due practices completed'}).waitFor();
    assert.equal(await page.locator('#week-progress-value').textContent(),'1 of 1');
    await page.locator('#recent-body [data-practice="depth"]').getByText('4/4 correct',{exact:true}).waitFor();
    assert.equal(await page.locator('#levels-body [data-practice-level]').count(),4);
    await page.getByRole('tab',{name:'Offline Life'}).click();
    assert.equal(await page.locator('#month-body [aria-current="date"]').getAttribute('data-state'),'recorded');
    await page.locator('#offline-recent').getByText('Based on your own check-ins',{exact:true}).waitFor();
    await page.getByRole('tab',{name:'Plan & Practice'}).click();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await page.route('**/api/insights',route=>route.fulfill({status:503,body:'Unavailable'}));
    await page.reload();
    await page.getByRole('alert').filter({hasText:'Your Insights could not be loaded'}).waitFor();
    assert.equal(await page.locator('#week-progress-value').count(),0);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});


const gardenPath = '/api/personal-garden';
const readGarden = account => account.request(gardenPath).then(saved);

async function gardenScreenshot(page, name) {
  const output = process.env.DEEPSPROUT_GARDEN_SCREENSHOTS;
  if (!output) return;
  await mkdir(output,{recursive:true});
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({path:join(output,name+'.png')});
}

async function addGardenHistory(name, family, from, through) {
  const ranks = Array.from({length:through-from+1}, (_, index) => '(' + (from + index) + ')').join(',');
  await sql(`
    DECLARE @owner bigint=(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('${name}@example.test')),
      @now datetime2(3)=SYSUTCDATETIME();
    INSERT activity.PracticeAttempt(PersonId,PracticeVersionId,Source,Status,Valid,OutcomeCode,
      ScoreValue,StartedAtUtc,EndedAtUtc,Title)
    SELECT @owner,v.Id,'OnDemand','Completed',1,'PracticeScoredReward',1,
      DATEADD(day,-14-7*history.Rank,@now),DATEADD(day,-14-7*history.Rank,@now),d.Title
    FROM activity.PracticeVersion v JOIN activity.PracticeDefinition d ON d.Id=v.DefinitionId
    CROSS JOIN (VALUES ${ranks}) AS history(Rank)
    WHERE d.Code='practice-${family}-l1-a' AND v.VersionNo=1;`);
}

test('Personal Garden repeats tree stages at every boundary and counts same-day personal practices independently', async () => {
  const owner = session();
  await owner.signIn('garden-boundaries');
  await activateFor(owner, ['depth','listening','visual-observation']);
  const examples = [
    [0,[]],[1,[[1,1]]],[2,[[1,2]]],[3,[[2,3]]],[6,[[2,6]]],[7,[[3,7]]],
    [11,[[3,11]]],[12,[[4,12]]],[13,[[4,12],[1,1]]],[23,[[4,12],[3,11]]],
    [24,[[4,12],[4,12]]],[25,[[4,12],[4,12],[1,1]]],
    [69,[[4,12],[4,12],[4,12],[4,12],[4,12],[3,9]]]
  ];
  let previous = 0;
  await addGardenHistory('garden-boundaries', 'listening', 1, 3);
  for (const [count, expected] of examples) {
    if (count) await addGardenHistory('garden-boundaries', 'depth', previous + 1, count);
    const { types: [depth, listening, visual, judgment] } = await readGarden(owner);
    assert.equal(depth.sources.length,count);
    assert.deepEqual(depth.plants.map(plant=>[plant.stage,plant.sourceCount]),expected);
    assert.deepEqual(depth.plants.map(plant=>[plant.number,plant.sourceOffset]),expected.map((_,index)=>[index+1,index*12]));
    assert.deepEqual(depth.sources.map(source=>source.on),depth.sources.map(source=>source.on).sort());
    assert.deepEqual(listening.plants,[{number:1,stage:2,sourceOffset:0,sourceCount:3}]);
    assert.deepEqual([visual.plants,judgment.plants],[[],[]]);
    previous = count;
  }

  const catalog = JSON.parse(await readFile(join(web,'App_Data','practices.json'),'utf8')).definitions;
  const state = await saved(await owner.request(recovery));
  const action = state.actions.find(row=>row.kind==='Practice' && row.date===state.today);
  const core = await scoreInsightPractice(owner,state,action,catalog.find(item=>item.id===action.activityCode));
  assert.equal(core.rewardEligible,true);
  for (const suffix of ['b','c']) {
    const exercise = catalog.find(item=>item.id==='practice-depth-l1-'+suffix);
    const extra = await scoreInsightPractice(owner,state,null,exercise);
    assert.equal(extra.rewardEligible,true);
  }
  const excessive = await command(owner,state.requestToken,'/api/activities/attempts',{
    requestId:randomUUID(),mode:'standard',code:'practice-listening-l1-a'
  });
  assert.equal(excessive.status,409);
  assert.match(await excessive.text(),/optional practice limit/i);
  const { types:[depth] } = await readGarden(owner);
  const sameDay = depth.sources.filter(source=>source.on===state.today).map(source=>source.key);
  assert.equal(sameDay.length,3);
  assert.deepEqual(sameDay,[...sameDay].sort());
  assert.equal(new Set(depth.sources.map(source=>source.key)).size,72);
  assert.deepEqual(depth.plants.map(plant=>[plant.stage,plant.sourceCount]),Array.from({length:6},()=>[4,12]));
  assert.equal((await saved(await owner.request(insightsPath))).current.week.adherence.completed,1);
  await shiftRecoveryCycle(state.cycleId,7);
  assert.ok((await saved(await owner.request(insightsPath))).current.cycle.adherence.missed > 0);
  assert.deepEqual((await readGarden(owner)).types[0].plants,depth.plants);
});

test('Personal Garden grows all four trees once, earns flowers from distinct reported dates, and keeps them across cycles', async () => {
  const owner = session(), other = session(), guest = session();
  await owner.signIn('garden-owner');
  await other.signIn('garden-other');
  assert.equal((await guest.request(gardenPath)).status,401);
  const baseline = await readGarden(other);
  const families = ['depth','listening','visual-observation','digital-judgment'];
  assert.deepEqual(baseline.types.map(row=>row.id),families);
  assert.ok(baseline.types.every(row=>row.stage===0 && row.sources.length===0));
  assert.deepEqual([baseline.flowers,baseline.rabbits,baseline.birdhouses],[[],[],[]]);

  await finishSetup(owner);
  const draft = await saved(await owner.request(recovery));
  const edited = await saved(await writePlan(owner,draft,{...draft.plan.preferences,
    activityTypes:families,practiceDays:[0,1,2,3,4],
    routine:{title:'A regular walk',minutes:5,days:[0,1,2,3,4]}}));
  const active = await saved(await writePlan(owner,{...edited,requestToken:draft.requestToken}));
  const examples = JSON.parse(await readFile(join(web,'App_Data','practices.json'),'utf8')).definitions;
  const practices = active.actions.filter(row=>row.kind==='Practice');
  const firstId=Number(practices[0].id.slice(11)), repeatedId=Number(practices[4].id.slice(11));
  await sql(`UPDATE recovery.ScheduledAction SET PracticeVersionId=(SELECT PracticeVersionId FROM recovery.ScheduledAction
    WHERE Id=${firstId}) WHERE Id=${repeatedId}`);
  const routineId = active.routines[0].id.slice(12);
  for (let index=0;index<practices.length;index++) {
    const state = await saved(await owner.request(recovery));
    const action = state.actions.find(row=>row.kind==='Practice'&&row.date===state.today);
    const score = await scoreInsightPractice(owner,state,action,examples.find(item=>item.id===action.activityCode));
    assert.equal(score.rewardEligible,index<4);
    const report = {status:index===4?'skipped':'done'};
    await saved(await command(owner,state.requestToken,'/api/offline-routines/'+routineId+'/check-in',report,'PUT'));
    if (index<4){
      await shiftRecoveryCycle(active.cycleId,1);
      await sql(`UPDATE activity.RoutineCheckIn SET LocalDate=DATEADD(day,-1,LocalDate) WHERE RoutineId=${Number(routineId)}`);
    }
  }
  const current = await saved(await owner.request(recovery));
  // A historical retired practice remains a valid historical record, not a replacement tree.
  await sql(`DECLARE @owner bigint = (SELECT PersonId FROM recovery.RecoveryCycle WHERE PublicId='${active.cycleId}');
    INSERT activity.PracticeDefinition(Code,PracticeType,Title,Status)
      VALUES('historic-garden-example','PracticalMicroChallenge','Historic micro challenge','Published');
    DECLARE @definition bigint = SCOPE_IDENTITY();
    DECLARE @legacyContent nvarchar(max)=(SELECT 'practical' AS practiceType, 'choice-questions' AS responseMethod
      FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
    INSERT activity.PracticeVersion(DefinitionId,VersionNo,ContentRef,ContentJson,DifficultyTier,EvidenceTier,ValidationVersion,PublishedAtUtc)
      VALUES(@definition,1,'legacy',@legacyContent,1,'SystemScored','legacy-1',SYSUTCDATETIME());
    INSERT activity.PracticeAttempt(PersonId,PracticeVersionId,Source,Status,Valid,OutcomeCode,ScoreValue,StartedAtUtc,EndedAtUtc)
      VALUES(@owner,SCOPE_IDENTITY(),'OnDemand','Completed',1,'PracticeScoredReward',1,SYSUTCDATETIME(),SYSUTCDATETIME());
    INSERT activity.OfflineRoutine(PersonId,Title,Status) VALUES(@owner,'Second routine','Active');
    INSERT activity.RoutineCheckIn(RoutineId,PersonId,LocalDate,State,RecordedAtUtc)
      VALUES(SCOPE_IDENTITY(),@owner,DATEADD(day,-1,CONVERT(date,'${current.today}')),'Done',SYSUTCDATETIME());`);
  const [earned,reloaded] = await Promise.all([readGarden(owner),readGarden(owner)]);
  assert.deepEqual(earned,reloaded);
  assert.ok(earned.types.every(row=>row.stage===1 && row.sources.length===1));
  assert.equal(earned.routineDays.length,4);
  assert.deepEqual(earned.flowers.map(row=>[row.key,row.source]),[['routine-flower:3','Self-reported']]);
  assert.deepEqual(earned.policy.treeSteps,[1,3,7,12]);
  assert.deepEqual(earned.policy.flowerAt,[3,10,21]);
  assert.deepEqual(await saved(await other.request(gardenPath+'?cycleId='+active.cycleId)),baseline);

  await shiftRecoveryCycle(active.cycleId,60);
  const aged = await readGarden(owner);
  const shape = state => state.types.map(row=>[row.stage,row.sources.map(source=>source.key)]);
  assert.deepEqual(shape(aged),shape(earned));
  assert.deepEqual(aged.flowers,earned.flowers);
  const ended = await saved(await owner.request(recovery));
  await saved(await submitCycleReview(owner,ended,'Keep my practice history.'));
  await saved(await continueCycle(owner,ended));
  const preview = await saved(await owner.request(recovery));
  await saved(await writePlan(owner,preview));
  const fresh = session();
  await fresh.signIn('garden-owner',false);
  assert.deepEqual(await readGarden(fresh),aged);
});


test('Personal Garden derives bounded decorations and reviewed work from verified SQL sources', async () => {
  const member = session(), other = session(), supervisor = session();
  await member.signIn('garden-attendee');
  await other.signIn('garden-booking-only');
  await supervisor.signIn('garden-supervisor');
  const active = await activateFor(member,['depth','listening','visual-observation','digital-judgment'],[0,1,2,3]);
  const firstPractice = Number(active.actions.find(item=>item.kind==='Practice').id.slice(11));
  const person = name => `(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('${name}@example.test'))`;
  await sql(`
    DECLARE @now datetime2(3)=SYSUTCDATETIME(), @member bigint=${person('garden-attendee')},
      @other bigint=${person('garden-booking-only')}, @staff bigint=${person('garden-supervisor')};
    INSERT org.Organization(Kind,Name,Status,CountryCode) VALUES('Institution','Garden evidence institution','Verified','JO');
    DECLARE @institution bigint=SCOPE_IDENTITY();
    INSERT provider.Experience(OrganizationId,Kind,Status) VALUES(@institution,'Camp','Draft');
    DECLARE @camp bigint=SCOPE_IDENTITY();
    DECLARE @snapshot nvarchar(max)=(SELECT 'Garden skills camp' AS title FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
    DECLARE @completionBasis nvarchar(max)=(SELECT 4 AS requiredDays FOR JSON PATH, WITHOUT_ARRAY_WRAPPER);
    INSERT provider.ExperienceRevision(ExperienceId,RevisionNo,Title,Venue,TimeZoneId,StartsAtUtc,EndsAtUtc,Capacity,WaitlistEnabled,
       AudienceCode,ConsentNoticeVersion,SafetyRef,CancellationPolicyRef,CostKind,CompletionRuleRef,
       PublishedSnapshotJson,PublishedByPersonId,PublishedAtUtc)
    VALUES(@camp,1,'Garden skills camp','Test venue','Asia/Amman',DATEADD(day,-6,@now),DATEADD(day,-1,@now),10,0,
      'public','v1','safety/v1','cancel/v1','Free','completion/required-attendance',@snapshot,@staff,DATEADD(day,-20,@now));
    DECLARE @revision bigint=SCOPE_IDENTITY();
    UPDATE provider.Experience SET Status='Completed',CurrentRevisionId=@revision WHERE Id=@camp;
    INSERT org.StaffAppointment(ExperienceId,Role,Status,NormalizedEmail,TokenHash,ExpiresAtUtc,InvitedByPersonId,InvitedAtUtc,
       PersonId,AcceptedAtUtc)
    VALUES(@camp,'Supervisor','Active','GARDEN-SUPERVISOR@EXAMPLE.TEST',0x0101,DATEADD(day,-15,@now),@staff,DATEADD(day,-20,@now),
      @staff,DATEADD(day,-19,@now));
    DECLARE @appointment bigint=SCOPE_IDENTITY();
    INSERT provider.ExperienceBooking(ExperienceId,PersonId,RevisionId,Status,Mode,ConsentAtUtc,BookedAtUtc,ConfirmedAtUtc)
    VALUES(@camp,@member,@revision,'Confirmed','InPerson',DATEADD(day,-10,@now),DATEADD(day,-10,@now),DATEADD(day,-10,@now));
    DECLARE @booking bigint=SCOPE_IDENTITY();
    INSERT provider.ExperienceBooking(ExperienceId,PersonId,RevisionId,Status,Mode,ConsentAtUtc,BookedAtUtc,ConfirmedAtUtc)
    VALUES(@camp,@other,@revision,'Confirmed','InPerson',DATEADD(day,-10,@now),DATEADD(day,-10,@now),DATEADD(day,-10,@now));
    DECLARE @foreign bigint=SCOPE_IDENTITY();
    DECLARE @sessions TABLE(Id bigint, Title nvarchar(160), Starts datetime2(3));
    INSERT session.Session(ExperienceId,Title,Mode,Status,TimeZoneId,StartsAtUtc,EndsAtUtc,AttendanceRequired,InPersonCapacity,
      CheckInBeforeMinutes,CheckInAfterMinutes)
    OUTPUT inserted.Id, inserted.Title, inserted.StartsAtUtc INTO @sessions
    SELECT @camp,entry.Title,'InPerson','Completed','Asia/Amman',DATEADD(hour,entry.AtHours,@now),
      DATEADD(hour,entry.AtHours+1,@now),1,10,30,15
    FROM (VALUES('Absent session',-120),('Invalid actor',-116),('Foreign booking',-112),
      ('Verified first',-100),('Verified second',-80),('Verified third',-60),('Verified fourth',-40)) AS entry(Title,AtHours);
    INSERT session.SessionDuty(SessionId,StaffAppointmentId,AssignedByPersonId,AssignedAtUtc)
    SELECT Id,@appointment,@staff,DATEADD(day,-8,@now) FROM @sessions;
    INSERT session.Attendance(SessionId,PersonId,BookingId,Status,Method,RecordedByPersonId,RecordedAtUtc)
    SELECT Id,@member,CASE WHEN Title='Foreign booking' THEN @foreign ELSE @booking END,
       CASE WHEN Title='Absent session' THEN 'Absent' WHEN Title='Verified second' THEN 'Late' ELSE 'Present' END,
       'BookingCode',CASE WHEN Title='Invalid actor' THEN @other ELSE @staff END,Starts FROM @sessions;
    INSERT session.Completion(Kind,PersonId,BookingId,Status,BasisJson)
      VALUES('Camp',@member,@booking,'Pending',@completionBasis);
    INSERT session.Completion(Kind,PersonId,BookingId,Status,EvaluatorPersonId,EvaluatedAtUtc,BasisJson)
      VALUES('Camp',@other,@foreign,'Completed',@staff,DATEADD(day,-1,@now),@completionBasis);
    INSERT institution.Initiative(InstitutionId,Status) VALUES(@institution,'Draft');
    DECLARE @initiative bigint=SCOPE_IDENTITY();
    INSERT org.StaffAppointment(InitiativeId,Role,Status,NormalizedEmail,TokenHash,ExpiresAtUtc,InvitedByPersonId,InvitedAtUtc,
      PersonId,AcceptedAtUtc)
    VALUES(@initiative,'Coach','Active','GARDEN-SUPERVISOR@EXAMPLE.TEST',0x0102,DATEADD(day,-8,@now),@staff,
      DATEADD(day,-12,@now),@staff,DATEADD(day,-10,@now));
    DECLARE @coach bigint=SCOPE_IDENTITY();
    INSERT coach.OperationalGroup(InitiativeId,Name,Status,CoachPersonId,CoachStaffAppointmentId,CoachAssignedAtUtc)
    VALUES(@initiative,'Reading group','Open',@staff,@coach,DATEADD(day,-9,@now));
    DECLARE @groupId bigint=SCOPE_IDENTITY();
    INSERT task.Assignment(GroupId,AuthorPersonId,Status,Title,PracticeVersionId,Instructions,ReviewMode,IsRequired)
    SELECT @groupId,@staff,'Published','Reviewed reading assignment',PracticeVersionId,'Complete the passage','CoachReview',1
    FROM recovery.ScheduledAction WHERE Id=${firstPractice};
    DECLARE @assignment bigint=SCOPE_IDENTITY();
    INSERT task.AssignmentRecipient(AssignmentId,PersonId,Status,LastAttemptNo,AssignedAtUtc,AssignedRevisionNo)
    VALUES(@assignment,@member,'Approved',1,DATEADD(day,-5,@now),1);
    INSERT task.SubmissionAttempt(RecipientId,AttemptNo,Body,SubmittedAtUtc)
    VALUES(SCOPE_IDENTITY(),1,'Submitted reading work',DATEADD(day,-4,@now));
    INSERT task.ReviewDecision(AttemptId,ReviewerPersonId,Decision,DecidedAtUtc)
    VALUES(SCOPE_IDENTITY(),@staff,'Approved',DATEADD(day,-3,@now));
  `);
  let garden = await readGarden(member);
  assert.deepEqual(garden.rabbits.map(item=>item.title),['Verified first','Verified second','Verified third']);
  assert.equal(garden.birdhouses.length,0);
  assert.equal(garden.types[0].sources[0].source,'Coach-approved task');
  assert.deepEqual((await readGarden(other)).rabbits,[]);
  assert.deepEqual((await readGarden(other)).birdhouses,[]);
  assert.ok((await readGarden(other)).types.every(item=>item.sources.length===0));
  const complete = evaluator => sql(`UPDATE session.Completion SET Status='Completed', EvaluatedAtUtc=DATEADD(day,-1,SYSUTCDATETIME()),
    EvaluatorPersonId=${person(evaluator)} WHERE Kind='Camp' AND PersonId=${person('garden-attendee')}`);
  await complete('garden-booking-only');
  assert.deepEqual((await readGarden(member)).birdhouses,[]);
  await complete('garden-supervisor');
  garden = await readGarden(member);
  assert.deepEqual(garden.birdhouses.map(item=>item.title),['Garden skills camp']);
  assert.deepEqual(await readGarden(member),garden);

  const browser = await chromium.launch({headless:true,args:['--enable-unsafe-swiftshader']});
  try {
    const context = await browser.newContext({reducedMotion:'reduce',viewport:{width:1440,height:1000}});
    await context.addInitScript(()=>{
      window.gardenDraws = 0;
      for (const method of ['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced']) {
        const original = WebGL2RenderingContext.prototype[method];
        WebGL2RenderingContext.prototype[method] = function (...parameters) {
          if (this.canvas.id==='garden-canvas') window.gardenDraws++;
          return original.apply(this,parameters);
        };
      }
    });
    await context.addCookies(member.cookieHeader().split('; ').map(entry=>{
      const index = entry.indexOf('=');
      return {name:entry.slice(0,index),value:entry.slice(index+1),url:origin};
    }));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/garden');
    await page.locator('#garden-canvas[data-rendering="webgl"]').waitFor();
    await page.getByRole('button',{name:'Birdhouse, Garden skills camp'}).press('Enter');
    await page.locator('#garden-tip').getByRole('heading',{name:'Camp birdhouse'}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Rabbit, Verified second'}).press('Enter');
    await page.locator('#garden-tip').getByText('Verified second',{exact:true}).waitFor();
    await page.keyboard.press('Escape');

    for (const [family,count] of [['depth',69],['listening',55],['visual-observation',62],['digital-judgment',50]])
      await addGardenHistory('garden-attendee',family,1,count);
    const routineId = Number(active.routines[0].id.slice(12));
    await sql(`INSERT activity.RoutineCheckIn(RoutineId,PersonId,LocalDate,State,RecordedAtUtc)
      SELECT r.Id,r.PersonId,DATEADD(day,-days.Offset,CONVERT(date,SYSUTCDATETIME())),'Done',SYSUTCDATETIME()
      FROM activity.OfflineRoutine r CROSS JOIN (VALUES ${Array.from({length:21},(_,i)=>'('+(i+1)+')').join(',')}) AS days(Offset)
      WHERE r.Id=${routineId};`);
    // The pending approval flag must withhold even an otherwise valid historical camp decision.
    await sql(`UPDATE session.Completion SET BasisJson=JSON_MODIFY(BasisJson,'$.birdhousePolicy','PendingApproval')
      WHERE Kind='Camp' AND PersonId=${person('garden-attendee')};`);
    await page.reload();
    await page.getByRole('button',{name:/Depth Practice tree 6, Young tree/}).waitFor();
    assert.equal(await page.locator('#garden-trees button').count(),28);
    assert.equal(await page.getByRole('button',{name:/Birdhouse,/}).count(),0);
    await gardenScreenshot(page,'garden-mature-desktop');
    const targets = await page.locator('#garden-trees button').evaluateAll(buttons=>buttons.filter(button=>{
      const rectangle = button.getBoundingClientRect();
      return document.elementFromPoint(rectangle.x+rectangle.width/2,rectangle.y+rectangle.height/2)!==button;
    }).map(button=>button.getAttribute('aria-label')));
    assert.deepEqual(targets,[],'All earned objects have distinct selectable centers');
    const idle = await page.evaluate(async ()=>{
      const draws = window.gardenDraws;
      await new Promise(resolve=>setTimeout(resolve,180));
      return {draws,after:window.gardenDraws};
    });
    assert.ok(idle.draws>0,'The canvas made actual WebGL draw calls');
    assert.equal(idle.after,idle.draws,'The settled scene makes no idle GPU draw calls');
    for (const viewport of [{width:1440,height:1000},{width:820,height:1024},{width:390,height:844}]) {
      await page.setViewportSize(viewport);
      await page.waitForFunction(() => Math.abs(document.querySelector('#garden-canvas').width /
        Math.min(window.devicePixelRatio,2) - document.querySelector('#garden-canvas').clientWidth)<=1);
      const layout = await page.locator('#garden-trees').evaluate(layer=>{
        const buttons = [...layer.querySelectorAll('button')];
        const inside = layer.getBoundingClientRect();
        return buttons.every(button=>{
          const bounds = button.getBoundingClientRect();
          return bounds.left>=inside.left && bounds.right<=inside.right && bounds.top>=inside.top && bounds.bottom<=inside.bottom;
        }) && document.documentElement.scrollWidth<=document.documentElement.clientWidth;
      });
      assert.equal(layout,true,'Plant targets remain inside the scene at '+viewport.width+'px');
      if (viewport.width===820) await gardenScreenshot(page,'garden-mature-tablet');
    }
    await page.locator('#garden-object').selectOption('depth:6');
    const detail = page.locator('#garden-tip');
    await detail.getByText('10 of 12',{exact:true}).waitFor();
    await detail.getByText('View activity evidence').click();
    assert.equal(await detail.locator('.garden-evidence li').count(),10);
    await page.keyboard.press('Escape');
    await detail.waitFor({state:'hidden'});
    await page.evaluate(() => window.scrollTo({top:0,behavior:'instant'}));
    await gardenScreenshot(page,'garden-mature-mobile');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.getByRole('button',{name:'Replay entrance'}).click();
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.getByRole('button',{name:'Replay entrance'}).waitFor({state:'hidden'});

    await addGardenHistory('garden-attendee','depth',70,850);
    await page.reload();
    await page.getByRole('button',{name:'Next plot'}).click();
    await page.locator('#garden-plot').getByText('Plot 2 of 11').waitFor();
    assert.equal(await page.locator('#garden-trees button').count(),7);
    await page.getByRole('spinbutton',{name:'Plot'}).fill('11');
    await page.getByRole('button',{name:'Go',exact:true}).click();
    await page.locator('#garden-plot').getByText('Plot 11 of 11').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('plot'),'11');
    await page.getByRole('button',{name:'Depth Practice tree 71, Young tree'}).waitFor();
    assert.equal(await page.locator('#garden-trees button').count(),1);
    assert.deepEqual(errors,[]);

    const fallback = await context.newPage();
    await fallback.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind,...options) {
        return kind==='webgl2' ? null : getContext.call(this,kind,...options);
      };
    });
    await fallback.goto(origin+'/garden?plot=11');
    await fallback.locator('#garden-canvas[data-rendering="list"]').waitFor();
    await fallback.locator('#garden-object').selectOption('depth:71');
    await fallback.locator('#garden-tip').getByText('11 of 12',{exact:true}).waitFor();
  } finally {
    await browser.close();
  }

  await sql(`UPDATE session.Completion SET BasisJson=JSON_MODIFY(BasisJson,'$.birdhousePolicy',NULL)
    WHERE Kind='Camp' AND PersonId=${person('garden-attendee')};`);
  const beforeRevocation = await readGarden(member);
  assert.deepEqual(beforeRevocation.birdhouses,garden.birdhouses);
  await sql(`UPDATE org.StaffAppointment SET Status='Revoked',EndedAtUtc=SYSUTCDATETIME()
    WHERE Role='Supervisor' AND PersonId=${person('garden-supervisor')};
    UPDATE session.SessionDuty SET Status='Revoked',RevokedAtUtc=SYSUTCDATETIME()
    WHERE StaffAppointmentId IN (SELECT Id FROM org.StaffAppointment WHERE Role='Supervisor' AND PersonId=${person('garden-supervisor')});`);
  assert.deepEqual(await readGarden(member),beforeRevocation);
  await sql(`UPDATE session.Completion SET Status='NotMet' WHERE Kind='Camp' AND PersonId=${person('garden-attendee')};
    INSERT task.ReviewDecision(AttemptId,SupersedesId,ReviewerPersonId,Decision,DecidedAtUtc)
      SELECT AttemptId,Id,ReviewerPersonId,'NeedsRevision',SYSUTCDATETIME() FROM task.ReviewDecision
      WHERE ReviewerPersonId=${person('garden-supervisor')} AND Decision='Approved';`);
  const corrected = await readGarden(member);
  assert.deepEqual(corrected.birdhouses,[]);
  assert.equal(corrected.types[0].sources.length,850);
  assert.ok(corrected.types[0].sources.every(source=>source.source!=='Coach-approved task'));
  assert.equal(await sql(`SELECT COUNT(*) FROM task.ReviewDecision WHERE ReviewerPersonId=${person('garden-supervisor')}`),'2');
});


test('Personal Garden shows completed practice by cycle day and links to practice history', async () => {
  const name = 'garden-learning-progress';
  const member = session();
  await member.signIn(name);
  const active = await activateFor(member,['depth','listening','visual-observation','digital-judgment'],[0,1,2,3]);
  await shiftRecoveryCycle(active.cycleId,19);
  await sql(`
    DECLARE @now datetime2(3)=SYSUTCDATETIME(),
      @member bigint=(SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('${name}@example.test'));
    INSERT activity.PracticeAttempt(PersonId,PracticeVersionId,Source,Status,Valid,OutcomeCode,
      ScoreValue,StartedAtUtc,EndedAtUtc,Title)
    SELECT @member,v.Id,'OnDemand','Completed',1,history.Outcome,history.Score,
      DATEADD(day,history.Age,@now),DATEADD(day,history.Age,@now),d.Title
    FROM (VALUES
      ('depth',-19,1.00,'DepthScoredReward'),('depth',-15,1.00,'DepthScoredCooldown'),
      ('depth',-8,1.00,'DepthScoredReward'),('depth',0,1.00,'DepthScoredReward'),
      ('depth',0,0.50,'DepthScoredCooldown'),('listening',-18,1.00,'PracticeScoredReward'),
      ('listening',-12,1.00,'PracticeScoredCooldown'),('listening',-3,1.00,'PracticeScoredReward'),
      ('visual-observation',-17,1.00,'PracticeScoredReward'),('visual-observation',-11,1.00,'PracticeScoredCooldown'),
      ('visual-observation',-2,0.50,'PracticeScoredBelowThreshold'),('digital-judgment',-16,1.00,'PracticeScoredReward'),
      ('digital-judgment',-10,1.00,'PracticeScoredCooldown'),('digital-judgment',-4,1.00,'PracticeScoredReward')
    ) AS history(Family,Age,Score,Outcome)
    JOIN activity.PracticeDefinition d ON d.Code=CONCAT('practice-',history.Family,'-l1-a')
    JOIN activity.PracticeVersion v ON v.DefinitionId=d.Id AND v.VersionNo=1;`);
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({viewport:{width:1440,height:1080},reducedMotion:'reduce'});
    await context.addCookies([{name:'DeepSproutAuth',value:member.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const output = process.env.DEEPSPROUT_GARDEN_SCREENSHOTS;
    if (!output) await context.route('https://fonts.googleapis.com/**',route=>route.fulfill({contentType:'text/css',body:''}));
    const page = await context.newPage();
    await page.goto(origin+'/garden');
    const progress = page.locator('#garden-progress');
    await progress.getByRole('heading',{name:'Activity over 28 days'}).waitFor();
    const table = progress.getByRole('table');
    const depth = table.locator('tr[data-family="depth"]');
    const visual = table.locator('tr[data-family="visual-observation"]');
    assert.equal(await depth.getByRole('cell',{name:'2 completed practices'}).count(),1);
    assert.equal(await visual.locator('td').nth(17).getByText('1 completed practice').count(),1);
    assert.equal(await table.locator('tbody [data-state="upcoming"]').count(),32);
    assert.equal(await progress.locator('#garden-recent-list li').count(),3);
    assert.match(await progress.locator('#garden-recent-list li').last().innerText(), /Visual Observation & Analysis[\s\S]+2\/4 correct/);
    assert.equal(await progress.getByRole('link',{name:'View all practice history'}).getAttribute('href'),
      '/member/activities#history');
    if (output) {
      await mkdir(output,{recursive:true});
      await progress.screenshot({
        path:join(output,'garden-learning-progress-desktop.png'),
        style:'[data-site-header], .azm-chat { visibility:hidden !important; }'
      });
    }

    for (const width of [820,600,390]) {
      await page.setViewportSize({width,height:900});
      const week = progress.getByRole('combobox',{name:'Week to display'});
      await week.waitFor();
      assert.equal(await depth.getByRole('cell').count(),7);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      const labelsFit = await table.locator('tbody tr').evaluateAll(rows=>rows.every(row=>{
        const label = row.querySelector('.garden-activity-family > span:last-child').getBoundingClientRect();
        return row.querySelector('th').getBoundingClientRect().width >= 112 &&
          label.height <= 60 && label.right <= row.querySelector('td').getBoundingClientRect().left;
      }));
      assert.equal(labelsFit,true);
    }
    const week = progress.getByRole('combobox',{name:'Week to display'});
    assert.equal(await week.inputValue(),'3');
    await week.selectOption('4');
    assert.equal(await depth.getByRole('cell',{name:'Upcoming'}).count(),7);
    await week.selectOption('3');
    if (output) await progress.screenshot({
      path:join(output,'garden-learning-progress-mobile.png'),
      style:'[data-site-header], .azm-chat { visibility:hidden !important; }'
    });
  } finally {
    await browser.close();
  }
});

test('Home preview and Personal Garden show the same saved rewards after refresh', async () => {
  const browser = await chromium.launch({headless:true,args:['--enable-unsafe-swiftshader']});
  try {
    const context = await browser.newContext({reducedMotion:'reduce',hasTouch:true,viewport:{width:390,height:844}});
    await registerBrowser(context,'Garden Browser','garden-browser@example.test');
    const active = await activateBrowser(context,'depth');
    const page = await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const personal = origin+'/garden';
    await page.setViewportSize({width:1440,height:1000});
    await page.goto(personal);
    await page.getByText('Your first qualifying practice will plant a sprout here.').waitFor();
    await page.locator('#garden-canvas[data-rendering="webgl"]').waitFor();
    assert.equal(await page.locator('.garden-hit').count(),0);
    await gardenScreenshot(page,'garden-empty-desktop');
    const action = active.actions.find(row=>row.kind==='Practice');
    const headers = {RequestVerificationToken:(await (await context.request.get(origin+recovery)).json()).requestToken};
    const path = origin+'/api/activities/depth/'+action.id.slice(11)+'/attempt';
    assert.equal((await context.request.post(path,{headers})).status(),200);
    assert.equal((await context.request.post(path+'/submit',{headers,data:{answers:[0,1,2,3]}})).status(),200);
    const routine = Number(active.routines[0].id.slice(12));
    const checkIn = await context.request.put(origin+'/api/offline-routines/'+routine+'/check-in',{headers,data:{status:'done'}});
    assert.equal(checkIn.status(),200,await checkIn.text());
    await sql(`INSERT activity.RoutineCheckIn(RoutineId,PersonId,LocalDate,State,RecordedAtUtc)
      SELECT RoutineId,PersonId,DATEADD(day,offset.days,LocalDate),'Done',RecordedAtUtc
      FROM activity.RoutineCheckIn CROSS JOIN (VALUES(-1),(-2)) AS offset(days) WHERE RoutineId=${routine}`);
    await page.reload();
    await page.locator('.garden-kind[data-kind="depth"]').getByText('1 plant · 1 activity').waitFor();
    assert.equal(await page.locator('.garden-kind').count(),4);
    const label = await page.locator('#garden-canvas').getAttribute('aria-label');
    assert.match(label,/Depth Practice: 1 plant/);
    assert.match(label,/1 flower/);
    await gardenScreenshot(page,'garden-developing-desktop');
    await page.setViewportSize({width:390,height:844});
    const tip = page.locator('#garden-tip');
    const depthTree = page.getByRole('button',{name:/Depth Practice tree/});
    await depthTree.focus();
    await page.keyboard.press('Enter');
    await tip.getByRole('heading',{name:'Depth Practice'}).waitFor();
    assert.match(await tip.innerText(),/Tree 1 · Sprout/);
    assert.match(await tip.innerText(),/Next stage · Sapling\s+1 \/ 3/);
    assert.match(await tip.innerText(),/2 more qualifying activities/);
    await tip.getByText('View activity evidence').click();
    assert.equal(await tip.locator('.garden-evidence li').count(),1);
    await page.keyboard.press('Escape');
    await tip.waitFor({state:'hidden'});
    assert.equal(await depthTree.evaluate(button=>button===document.activeElement),true);

    await page.getByRole('button',{name:/Flower, 3-day Offline Routine/}).tap();
    await tip.getByRole('heading',{name:'Routine flower'}).waitFor();
    assert.match(await tip.innerText(),/done on 3 distinct dates/);
    await page.keyboard.press('Escape');
    await tip.waitFor({state:'hidden'});

    await page.setViewportSize({width:1280,height:840});
    await page.waitForFunction(() => {
      const canvas = document.getElementById('garden-canvas');
      return canvas.clientWidth > 700 && Math.abs(canvas.width / Math.min(devicePixelRatio, 2) - canvas.clientWidth) <= 1;
    });
    await page.reload();
    await page.locator('.garden-kind[data-kind="depth"]').getByText('1 plant · 1 activity').waitFor();
    assert.equal(await page.locator('#garden-canvas').getAttribute('aria-label'),label);
    await page.goto(origin+'/');
    await page.locator('#space-garden-title').getByText('1 of 4 trees growing · 1 qualifying record').waitFor();
    assert.match(await page.locator('#space-garden-note').textContent(),/Depth: sprout/);
    assert.match(await page.locator('#space-garden-note').textContent(),/1 flower/);
    assert.equal(await page.locator('#mini-garden .mini-plant').count(),4);
    await page.route('**/api/personal-garden',route=>route.fulfill({status:503,body:'Unavailable'}));
    await page.reload();
    await page.locator('#space-garden-title').getByText('Garden unavailable').waitFor();
    assert.equal(await page.locator('#mini-garden .mini-plant').count(),0);
    await page.locator('a.sc-garden').click();
    await page.waitForURL(personal);
    await page.locator('#garden-next[role=alert]').waitFor();
    assert.equal(await page.locator('.garden-kind').count(),0);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});


test('Home and Roadmap open the final review, retain History, and require activation in the existing preview', async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({reducedMotion:'reduce'});
    await registerBrowser(context,'Cycle Browser','cycle-browser@example.test');
    const active = await activateBrowser(context,'depth');
    await shiftRecoveryCycle(active.cycleId,28);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error=>errors.push(error.message));
    await page.goto(origin+'/');
    await page.locator('#week-next').getByRole('link',{name:'Review my cycle'}).click();
    await page.locator('#recovery-status-title').getByText(/Ready for final review/).waitFor();
    await page.locator('#cycle-evidence').getByText(/Week 2 · No recorded practice schedule/).waitFor();
    const reflection='My schedule works best with a short reading practice.';
    await page.locator('#cycle-reflection').fill(reflection);
    await page.locator('#review-cycle').click();
    await page.getByText('Your cycle review is saved.').waitFor();
    await page.locator('#next-cycle').click();
    await page.locator('[data-stage="preview"] #activate').waitFor();
    const current = async() => (await context.request.get(origin+recovery)).json();
    const prior = await current();
    assert.equal(prior.cycleNumber,2);
    assert.equal(prior.status,'Preview');
    assert.deepEqual(prior.actions,[]);
    await page.goto(origin+'/member/recovery-plan#history');
    await page.locator('#recovery-history').getByText('Recovery cycle 1',{exact:true}).click();
    await page.locator('#recovery-history').getByText(reflection).waitFor();
    await page.goto(origin+'/member/starting-point');
    await page.locator('[data-stage="preview"] #activate').click();
    await page.locator('[data-stage="done"]').waitFor();
    const activated = await current();
    assert.equal(activated.status,'Active');
    assert.equal(activated.cycleNumber,2);
    assert.equal(activated.history[0].cycleReview.reflection,reflection);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});


test('Weekly Review offers conservative continuation in the existing UI and Roadmap reloads its schedule', async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext();
    await registerBrowser(context,'Weekly Browser','weekly-browser@example.test');
    const active = await activateBrowser(context,'depth');
    await shiftRecoveryCycle(active.cycleId,7);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const path = origin+'/member/weekly-review?week=1';
    await page.goto(path);
    await page.getByRole('radio',{name:/Continue without answering/}).click();
    await page.getByText(/Conservative continuation keeps your time preference/).waitFor();
    await page.getByRole('button',{name:'Save continuation'}).click();
    await page.getByRole('heading',{name:'Your next schedule is set.'}).waitFor();
    await page.getByRole('link',{name:'Open my plan'}).click();
    await page.locator('#weekly-review-link').waitFor({state:'visible'});
    await page.reload();
    const weeks = await page.evaluate(async()=> (await window.DeepSproutAccount.load()).plan().direction.map(week=>week.detailed));
    assert.deepEqual(weeks,[true,true,false,false]);
    await page.goto(path);
    await page.getByRole('radio',{name:'About right'}).waitFor();
    assert.equal(await page.getByRole('radio',{name:/Continue without answering/}).count(),0);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});


test('Activities and Weekly Review render and save their own SQL records in the browser', async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext();
    await registerBrowser(context,'SQL Activities','sql-activities@example.test');
    const read = async path => {
      const response = await context.request.get(origin+path);
      assert.equal(response.status(),200,await response.text());
      return response.json();
    };
    const setupState = await read(setup);
    for (const [question,answer] of Object.entries(answers)) {
      const response = await context.request.put(origin+setup+'/answers',{
        headers:{RequestVerificationToken:setupState.requestToken},data:{question,answer,finish:question==='dailyMinutes'}
      });
      assert.equal(response.status(),200,await response.text());
    }
    const preview = await read(recovery);
    const headers = {RequestVerificationToken:preview.requestToken};
    const edit = await context.request.put(origin+recovery+'/preview',{headers,data:{
      cycleId:preview.cycleId,version:preview.plan.version,preferences:{...preview.plan.preferences,
        activityTypes:['depth'],routine:{title:'Read on paper',minutes:5,days:[1]}}
    }});
    assert.equal(edit.status(),200,await edit.text());
    const edited = await edit.json();
    const activation = await context.request.post(origin+recovery+'/activate',{headers,data:{
      cycleId:preview.cycleId,version:edited.plan.version
    }});
    assert.equal(activation.status(),200,await activation.text());
    const active = await activation.json();
    const first = active.actions.find(item=>item.kind==='Practice');
    const page = await context.newPage();
    await page.route('**/src/data/practices.json', async route => {
      const response = await route.fetch();
      const catalog = await response.json();
      const example = catalog.definitions.find(item=>item.id===first.activityCode);
      example.content = 'This browser catalog has changed.';
      example.questions.forEach(question=>{ question.answer = 0; });
      await route.fulfill({response,json:catalog});
    });
    const training = origin+'/member/activities?session=depth&practice='+first.activityCode;
    await page.goto(training);
    const begin = page.getByRole('button',{name:/^(Open|Resume) scheduled practice$/});
    await begin.click();
    await page.locator('.practice-passage').getByText(/spare pencils/).waitFor();
    const answer = (question,option) => page.locator(`input[name="answer-${question}"][value="${option}"]`);
    await answer(0,0).check();
    await page.getByRole('button',{name:'Pause attempt'}).click();
    await page.getByText('Attempt paused. Open the scheduled practice to resume.').waitFor();
    await page.reload();
    await begin.click();
    await page.waitForFunction(()=>document.querySelector('input[name="answer-0"][value="0"]')?.checked);
    for (const [index,value] of [1,2,0].entries()) await answer(index+1,value).check();
    await page.locator('#complete-session').click();
    await page.getByRole('heading',{name:'Completed · 3 of 4 correct'}).waitFor();
    await page.getByRole('button',{name:'Back to Activities'}).click();
    await page.locator('#practice-history').getByText('The shared shelf').waitFor();
    const growth = await page.evaluate(() => window.DeepSproutAccount.current().practiceGarden().types
      .find(type=>type.id==='depth').sources);
    assert.equal(growth.length,1);
    const savedState = await read(recovery);
    assert.equal(savedState.actions.find(item=>item.id===first.id).result.score,.75);
    await sql(`UPDATE a SET LocalDate=DATEADD(day,-5,a.LocalDate) FROM recovery.ScheduledAction a
      JOIN recovery.RecoveryCycle c ON c.Id=a.CycleId WHERE c.PublicId='${preview.cycleId}';
      UPDATE recovery.RecoveryCycle SET StartLocalDate=DATEADD(day,-5,StartLocalDate),
        EndLocalDate=DATEADD(day,-5,EndLocalDate) WHERE PublicId='${preview.cycleId}';`);
    await page.goto(origin+'/member/weekly-review?week=1',{waitUntil:'domcontentloaded'});
    await page.getByRole('radio',{name:'About right'}).click();
    await page.getByRole('radio',{name:'Yes, they fit'}).click();
    const previewReady = () => page.waitForFunction(
      ()=>document.querySelector('#save-note')?.textContent === 'Preview only. Save explicitly to confirm this review.',
      null,{timeout:10000}).catch(async ()=>assert.fail('Weekly Review preview: '+await page.locator('#save-note').textContent()));
    await previewReady();
    await page.getByRole('radio',{name:/Keep Current Pace/}).click();
    await previewReady();
    await page.locator('#save-review').click();
    await page.getByRole('heading',{name:'Your next schedule is set.'}).waitFor();
    const after = await read(recovery);
    assert.equal(after.reviews.length,1);
    assert.equal(after.actions.find(item=>item.id===first.id).result.id,savedState.actions.find(item=>item.id===first.id).result.id);
  } finally {
    await browser.close();
  }
});

test('the Listening & Recall player uses pinned audio and saves its scheduled score and routine check-in', async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext();
    await registerBrowser(context,'Listening Activity','listening-activity@example.test');
    const active = await activateBrowser(context,'listening');
    const first = active.actions.find(item=>item.kind==='Practice');
    const headers = {RequestVerificationToken:(await (await context.request.get(origin+recovery)).json()).requestToken};
    const start = await context.request.post(origin+'/api/activities/attempts',{headers,data:{
      requestId:randomUUID(),actionId:Number(first.id.replace('sql-action-','')),mode:'standard'
    }});
    assert.equal(start.status(),200,await start.text());
    const state = await start.json();
    const attemptPath = origin+'/api/activities/attempts/'+state.attemptId;
    assert.equal(state.definition.audioVersion,'practice-listening-l1-a-audio-1');
    assert.equal('content' in state.definition,false);
    assert.equal((await context.request.post(attemptPath+'/submit',{headers,data:{answers:[0,1,2,3]}})).status(),409);
    assert.equal((await context.request.post(attemptPath+'/audio-finish',{headers,data:{duration:999}})).status(),409);

    const page = await context.newPage();
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    const training = origin+'/member/activities';
    await page.goto(training+'?session=listening&practice='+first.activityCode);
    await page.getByRole('button',{name:'Resume scheduled practice'}).click();
    const audio = page.locator('#practice-audio');
    await audio.evaluate(element=>element.play());
    await page.getByText('Original playback completed. Answer the recall questions.').waitFor({timeout:40_000});
    for (const [index,value] of [0,1,2,3].entries())
      await page.locator(`input[name="answer-${index}"][value="${value}"]`).check();
    await page.locator('#complete-session').click();
    await page.getByRole('heading',{name:'Completed · 4 of 4 correct'}).waitFor();
    await page.getByRole('button',{name:'Back to Activities'}).click();
    await page.getByRole('tab',{name:'Offline to-do'}).click();
    await page.locator('#routine-input').fill('Practise an instrument');
    await page.locator('#routine-form').evaluate(form=>form.requestSubmit());
    const row = page.locator('.routine-item').filter({hasText:'Practise an instrument'});
    await row.getByRole('button',{name:/as done today/}).click();
    await row.getByRole('button',{name:/back to To do/}).waitFor();
    await page.reload();
    await row.getByRole('button',{name:/back to To do/}).waitFor();
    const reloaded = await (await context.request.get(origin+recovery)).json();
    assert.equal(reloaded.actions.find(item=>item.id===first.id).result.score,1);
    assert.equal(reloaded.activities.history[0].attemptId,state.attemptId);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});


test('anonymous requests and writes without antiforgery are rejected', async () => {
  const guest = session();
  assert.equal((await guest.request(setup)).status, 401);
  assert.equal((await guest.request(setup + '/start', { method: 'POST' })).status, 401);
  const alice = session();
  await alice.signIn('csrf');
  assert.equal((await alice.request(setup + '/start', { method: 'POST' })).status, 400);
});

test('authenticated answers persist, including when separate requests write concurrently', async () => {
  const alice = session();
  await alice.signIn('draft');
  assert.equal((await alice.read()).stage, 'Started');
  assert.equal((await saved(await alice.write('start'))).stage, 'QuickSetup');
  const responses = await Promise.all([alice.save('change', answers.change), alice.save('apps', answers.apps)]);
  for (const response of responses) await saved(response);
  const state = await alice.read();
  assert.equal(state.stage, 'QuickSetup');
  assert.equal(state.answersVersion, 2);
  assert.deepEqual(state.answers, { change: answers.change, apps: answers.apps });
  assert.equal(state.setupComplete, false);
  assert.equal(state.journeyLevel, 1);
});

test('validates every answer and denies finishing with missing answers', async () => {
  const alice = session();
  await alice.signIn('validation');
  await alice.read();
  for (const [question, answer] of Object.entries({
    change: 'invented', apps: ['instagram', 'instagram'], dailyScroll: 120,
    moments: 'always', makeTimeFor: [], dailyMinutes: '25', arbitrary: 'other'
  })) assert.equal((await alice.save(question, answer)).status, 400, question);
  assert.equal((await alice.save('dailyMinutes', '10', true)).status, 400);
  assert.equal((await alice.read()).answers, null);
});

test('uses the authenticated person and isolates another account', async () => {
  const alice = session(), bob = session();
  await alice.signIn('isolation-a');
  await bob.signIn('isolation-b');
  const a = await alice.read(), b = await bob.read();
  assert.notEqual(a.subject, b.subject);
  assert.equal((await alice.write('answers', {
    question: 'change', answer: answers.change, personId: 999
  })).status, 400);
  await saved(await alice.save('change', answers.change));
  assert.equal((await bob.read()).answers, null);
  assert.equal((await alice.read()).answers.change, answers.change);
});

test('resumes in a fresh login and preserves completion, prior answers and attribution on edit', async () => {
  const alice = session();
  await alice.signIn('progress');
  await alice.read();
  for (const [question, answer] of Object.entries(answers).slice(0, 3))
    await saved(await alice.save(question, answer));

  const fresh = session();
  assert.equal(await fresh.signIn('progress', false), onboarding);
  assert.deepEqual((await fresh.read()).answers, Object.fromEntries(Object.entries(answers).slice(0, 3)));
  for (const [question, answer] of Object.entries(answers).slice(3))
    await saved(await fresh.save(question, answer));
  assert.equal((await fresh.read()).stage, 'QuickSetup');
  assert.equal((await saved(await fresh.save('dailyMinutes', '10', true))).stage, 'Story');
  assert.equal((await saved(await fresh.write('home'))).stage, 'Home');
  const where = "p.PersonId = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'PROGRESS@EXAMPLE.TEST')";
  const timestamp = async () => sql(`SELECT CONVERT(varchar(30), OnboardingCompletedAtUtc, 126)
    FROM personal.IndividualProfile p WHERE ${where};`);
  const completedAt = await timestamp();
  assert.match(completedAt, /^\d{4}-\d{2}-\d{2}T/);
  const edited = await saved(await fresh.save('change', 'offline-time'));
  assert.equal(edited.stage, 'Home');
  assert.equal(edited.journeyLevel, 1);
  await saved(await fresh.save('change', 'offline-time'));
  const returning = session();
  await returning.signIn('progress', false);
  assert.deepEqual((await returning.read()).answers, { ...answers, change: 'offline-time' });
  assert.equal(await timestamp(), completedAt);
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.AuditEvent a
    JOIN personal.IndividualProfile p ON a.ResourceId = p.Id AND a.ActorPersonId = p.PersonId
    WHERE ${where} AND p.GoalCode = N'offline-time' AND a.ResourceKind = N'IndividualProfile'
      AND a.Action = N'QuickSetupAnswersUpdated' AND a.BeforeStatus = N'Home' AND a.AfterStatus = N'Home'
      AND JSON_VALUE(a.DetailJson, '$.previousAnswersVersion') = '2'
      AND JSON_VALUE(a.DetailJson, '$.previousAnswers.change') = 'reduce-scrolling'
      AND JSON_VALUE(a.DetailJson, '$.previousAnswers.dailyMinutes') = '10';`), '1');
  assert.equal(await sql(`SELECT COUNT(*) FROM recovery.RecoveryCycle r
    JOIN personal.IndividualProfile p ON p.PersonId = r.PersonId WHERE ${where};`), '0');
});

test('preserves version 1 answers in the audit when moving to version 2', async () => {
  const alice = session();
  await alice.signIn('legacy');
  await alice.read();
  await sql(`UPDATE personal.IndividualProfile
    SET SetupAnswersJson = (SELECT N'legacy answer' AS legacyQuestion FOR JSON PATH, WITHOUT_ARRAY_WRAPPER),
        SetupAnswersVersion = 1
    WHERE PersonId = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'LEGACY@EXAMPLE.TEST');`);
  assert.deepEqual((await alice.read()).answers, { legacyQuestion: 'legacy answer' });
  await saved(await alice.save('change', answers.change));
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.AuditEvent
    WHERE ActorPersonId = (SELECT Id FROM iam.Person WHERE NormalizedEmail = N'LEGACY@EXAMPLE.TEST')
      AND JSON_VALUE(DetailJson, '$.previousAnswersVersion') = '1'
      AND JSON_VALUE(DetailJson, '$.previousAnswers.legacyQuestion') = 'legacy answer';`), '1');
});

test('the browser waits for persistence, resumes, and reaches Home without activating Week 1', async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    await page.goto(origin + register + '#individual');
    await page.locator('[name=DisplayName]').fill('Browser Test');
    await page.locator('[name=Email]').fill('browser@example.test');
    await page.locator('[name=Password]').fill(password);
    await page.locator('[name=ConfirmPassword]').fill(password);
    await page.locator('[name=AcceptTerms]').check();
    await page.locator('button[type=submit]').click();
    await page.waitForURL('**' + onboarding);
    await page.locator('#meet-begin').click();
    await page.route('**/api/onboarding/answers', route => route.fulfill({status: 503}));
    await page.locator('input[value=reduce-scrolling]').locator('..').click();
    await page.locator('#qs-next').click();
    await page.locator('#qs-error').getByText('Your setup could not be saved. Try again.').waitFor();
    await page.waitForFunction(() => !document.querySelector('#qs-question fieldset').disabled);
    assert.equal(await page.locator('#q-step').textContent(), 'Question 1 of 6');
    assert.equal(await page.locator('#qs-saved').textContent(), '');
    await page.unroute('**/api/onboarding/answers');
    await page.locator('#qs-next').click();
    await page.locator('#q-step').getByText('Question 2 of 6').waitFor({ state: 'attached' });
    await page.reload();
    await page.locator('#q-step').getByText('Question 2 of 6').waitFor({ state: 'attached' });
    for (const option of ['instagram', '60-120', 'before-bed', 'walking-sports', '10']) {
      await page.locator(`#qs-question input[value="${option}"]`).locator('..').click();
      await page.locator('#qs-next').click();
    }
    await page.locator('#ready-title').waitFor({ state: 'visible' });
    await page.locator('#ready-story').click();
    await page.waitForURL('**/hero-reels?flow=onboarding');
    await page.locator('.dawn-skip').waitFor({state:'visible'});
    await page.locator('.dawn-skip').click();
    await page.waitForURL(origin + '/');
    await page.getByRole('heading',{name:'Your Week 1 Plan',exact:true}).waitFor();
    assert.match(await page.locator('#week-eyebrow').innerText(),/Level 1/i);
    await page.getByRole('button',{name:'More Days 4–6'}).click();
    assert.equal(await page.locator('#week-extra-days .level0-day').count(),3);
    assert.equal(await page.locator('#week-extra-days').isVisible(),true);
    await page.getByRole('button',{name:'Hide Days 4–6'}).click();
    assert.equal(await page.locator('#week-extra-days').isVisible(),false);
    assert.match(await page.locator('#week-empty').innerText(), /self-reported/);
    assert.deepEqual(await page.evaluate(async () => {
      const account = await window.DeepSproutAccount.load();
      const state = await window.DeepSproutAccount.quickSetup();
      return [state.stage, account.plan(), state.answers];
    }), ['Home', null, {...answers, apps:['instagram']}]);
    await page.goto(origin + onboarding + '?step=setup');
    await page.locator('input[value=reduce-scrolling]').waitFor({ state: 'attached' });
    assert.equal(await page.locator('input[value=reduce-scrolling]').isChecked(), true);
    await page.goto(origin + '/member/starting-point');
    await page.locator('.sp-stage[data-stage="preview"]:visible').waitFor();
    assert.equal(await page.locator('#activate').isDisabled(),true);
    await page.locator('#commitment-grid button').first().click();
    await page.waitForFunction(() => !document.getElementById('activate').disabled);
    await page.locator('#plan-minutes').selectOption('15');
    await page.waitForFunction(() => document.getElementById('week-list').textContent.includes('15 minutes'));
    await page.locator('#preview-days label').getByText('Day 2', {exact:true}).click();
    await page.waitForFunction(() => document.getElementById('plan-days').value === '4');
    await page.reload();
    await page.locator('.sp-stage[data-stage="preview"]:visible').waitFor();
    assert.equal(await page.locator('#plan-minutes').inputValue(),'15');
    assert.equal(await page.locator('#plan-days').inputValue(),'4');
    await page.locator('#activate').click();
    await page.locator('.sp-stage[data-stage="done"]:visible').waitFor();
    assert.deepEqual(await page.evaluate(async () => {
      const account = await window.DeepSproutAccount.load();
      return account.plan().lengthDays;
    }), 28);
    const tour = page.locator('#product-tour[open]');
    await tour.waitFor();
    for (let step=0; step<5; step++) {
      assert.doesNotMatch(await tour.innerText(),/\bLab\b|assessment/i);
      assert.equal(await tour.locator('a[href*="/member/lab/"]').count(),0);
      await tour.getByRole('button',{name:step===4?'Finish guide':'Next',exact:true}).click();
    }
    await page.goto(origin + '/member/recovery-plan');
    await page.locator('#recovery-status-title').getByText(/Active · Cycle 1/).waitFor();
    assert.match(await page.locator('#today-note').innerText(),/15 minute budget/);
  } finally {
    await browser.close();
  }
});

test('Roadmap, Activities and Digital Shield wait for the signed-in identity', async t => {
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await registerBrowser(context, 'Member Pages', 'member-pages@example.test');
    const { subject } = await (await context.request.get(origin + setup)).json();
    assert.match(subject, /^server-/);

    const checks = {
      'recovery-plan': async page => {
        await page.locator('#tab-adjust').click();
        await page.locator('#panel-adjust').waitFor();
      },
      'activities': async page => {
        await page.getByRole('tab',{name:'Browse Practices'}).click();
        const save = page.locator('[data-save="depth"]');
        assert.equal(await page.locator('[data-save="listening"]').getAttribute('aria-pressed'), 'false');
        await save.click();
        assert.equal(await save.getAttribute('aria-pressed'), 'true');
        assert.deepEqual(await page.evaluate(id => [
          localStorage.getItem(`deepsprout-training-saved:person:${id}`),
          localStorage.getItem('deepsprout-training-saved:person:preview')
        ], subject), ['["depth"]', '["listening"]']);
      },
      'shield': async page => {
        await page.waitForFunction(() => !!window.DeepSproutShield?.view().personId);
        assert.equal(await page.evaluate(() => DeepSproutShield.view().personId), subject);
        await page.locator('#legacy-title').click();
        await page.locator('#shield-time').fill('20:15');
        await page.locator('[form=shield-form][type=submit]').click();
        await page.locator('#save-message').getByText('Preferences saved in this browser.').waitFor();
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('#shield-time').value === '20:15');
      }
    };

    for (const [path, check] of Object.entries(checks)) {
      await t.test(path, async () => {
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => localStorage.setItem('deepsprout-training-saved:person:preview', '["listening"]'));
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        await page.route('**' + setup, async route => { await pending; await route.continue(); });
        try {
          await page.goto(origin + '/member/' + path, { waitUntil: 'domcontentloaded', timeout: 30000 });
          release();
          assert.equal(await page.evaluate(async () => (await DeepSproutAccount.load()).id), `person:${subject}`);
          await check(page);
          assert.equal(await page.locator('main').isVisible(), true);
          assert.equal(await page.locator('#personal-access-notice').count(), 0);
          assert.deepEqual(errors, []);
        } finally {
          release();
          await page.close();
        }
      });
    }
  } finally {
    await browser.close();
  }
});

test('a failed Roadmap load shows only the error, not setup, cycle or routine defaults', async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({reducedMotion:'reduce'});
    await registerBrowser(context,'Roadmap Failure','roadmap-failure@example.test');
    await activateBrowser(context,'depth');
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.route('**'+recovery,route=>route.fulfill({status:503,body:'Unavailable'}));
    await page.goto(origin+'/member/recovery-plan#adjust');
    await page.getByRole('heading',{name:'Your roadmap couldn’t be loaded'}).waitFor();
    for (const name of ['Start your journey','Start Next Cycle','Enter Maintenance','Record cycle review'])
      assert.equal(await page.getByRole('button',{name}).or(page.getByRole('link',{name})).filter({visible:true}).count(),0,name);
    assert.equal(await page.getByRole('tablist').isVisible(),false);
    assert.equal(await page.getByText('No routine yet',{exact:true}).isVisible(),false);
    assert.equal(await page.locator('#cycle-day').textContent(),'Plan unavailable');
    await page.unroute('**'+recovery);
    await page.goto(origin+'/member/recovery-plan');
    await page.locator('#recovery-status-title').getByText(/Active · Cycle 1/).waitFor();
  } finally { await browser.close(); }
});

test('the shared Activities player scrolls both ways without scrolling the page behind it', async () => {
  const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  const activities = origin + '/member/activities';
  const families = [
    ['depth','depth','.practice-passage'],
    ['listening','listening','#practice-audio'],
    ['visual-observation','visual','.ip-scene'],
    ['digital-judgment','judgment','#ip-question']
  ];
  try {
    for (const [family, session, content] of families) {
      const viewport = family === 'depth' ? { width: 1024, height: 600 } : { width: 390, height: 600 };
      const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
      try {
        await registerBrowser(context, `Scroll ${session}`, `scroll-${session}@example.test`);
        const active = await activateBrowser(context, family);
        const practice = active.actions.find(item => item.kind === 'Practice').activityCode;
        const page = await context.newPage();
        await page.goto(`${activities}?session=${session}&practice=${practice}`);
        const dialog = page.locator('#session-dialog');
        const start = session === 'depth' || session === 'listening'
          ? dialog.getByRole('button', { name: 'Open scheduled practice' })
          : dialog.locator(`[data-definition="${practice}"]`);
        await start.click();
        await dialog.locator(content).waitFor();
        const background = await page.evaluate(() => window.scrollY);
        const close = dialog.getByRole('button', { name: 'Leave focus mode' });
        await close.hover();
        const closeTop = (await close.boundingBox()).y;
        await page.mouse.wheel(0, 180);
        await page.waitForFunction(() => {
          const element = document.querySelector('#session-dialog');
          return element.scrollTop >= Math.min(180, element.scrollHeight - element.clientHeight) && element.scrollTop > 0;
        }, null, { timeout: 5000 });
        const { clientWidth, scrollTop } = await dialog.evaluate(element => ({
          clientWidth: element.clientWidth, scrollTop: element.scrollTop
        }));
        assert.equal((await close.boundingBox()).y, closeTop, family);

        await page.mouse.move(clientWidth - 2, viewport.height / 2);
        await page.mouse.wheel(0, -180);
        await page.waitForFunction(previous => document.querySelector('#session-dialog').scrollTop < previous, scrollTop, { timeout: 5000 })
          .catch(error => { throw new Error(`${family} did not scroll up`, { cause: error }); });
        assert.equal(await page.evaluate(() => window.scrollY), background, family);

        await close.click();
        await dialog.waitFor({ state: 'hidden' });
        const afterClose = await page.evaluate(() => window.scrollY);
        await page.mouse.move(40, viewport.height / 2);
        await page.mouse.wheel(0, 180);
        await page.waitForFunction(previous => window.scrollY > previous, afterClose, { timeout: 5000 });
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
});

test('Activities tabs preserve deep links, keyboard focus and the offline routine', async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await registerBrowser(context, 'Activities Tabs', 'activities-tabs@example.test');
    await activateBrowser(context, 'depth');
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const activities = origin + '/member/activities';
    const names = ['For You', 'Offline to-do', 'Browse Practices', 'Assigned', 'History'];
    const tab = name => page.getByRole('tab', { name, exact: true });
    const selected = async name => {
      await page.getByRole('tabpanel', { name, exact: true }).waitFor();
      assert.equal(await page.getByRole('tabpanel').count(), 1);
      assert.equal(await tab(name).getAttribute('aria-selected'), 'true');
      assert.equal(await page.evaluate(() => window.scrollY), 0);
    };

    await page.goto(activities + '#offline-routine');
    await selected('Offline to-do');
    await page.locator('#routine-list .routine-item').first().waitFor();
    const input = page.locator('#routine-input');
    await input.fill('Read a few pages');
    await tab('Offline to-do').focus();
    await page.keyboard.press('ArrowRight');
    await selected('Browse Practices');
    assert.equal(await tab('Browse Practices').evaluate(element => element === document.activeElement), true);
    await page.keyboard.press('End');
    await selected('History');
    await page.goBack();
    await selected('Browse Practices');
    await tab('Offline to-do').click();
    assert.equal(await input.inputValue(), 'Read a few pages');
    await input.press('Enter');
    const item = page.locator('.routine-item').filter({ hasText: 'Read a few pages' });
    const handle = item.locator('.routine-drag-handle');
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    await page.locator('#routine-doing-list').getByText('Read a few pages').waitFor();
    await page.waitForFunction(() => document.activeElement?.classList.contains('routine-drag-handle'));
    await page.keyboard.press('ArrowRight');
    await page.locator('#routine-done-list').getByText('Read a few pages').waitFor();
    await page.reload();
    await selected('Offline to-do');
    await page.locator('#routine-done-list').getByText('Read a few pages').waitFor();
    await tab('Assigned').click();
    await page.getByText('No Initiative assignments are available for this account.').waitFor();
    await tab('For You').click();
    await page.getByRole('link',{name:'Add task',exact:true}).click();
    await selected('Offline to-do');
    assert.equal(await input.evaluate(element => element === document.activeElement), true);

    const shots = process.env.DEEPSPROUT_TEST_ACTIVITIES_SHOTS;
    if (shots) await mkdir(shots, { recursive: true });
    for (const [width, height] of [[1920,1080], [1440,900], [1366,768], [1024,768], [931,768], [768,1024], [390,844], [320,740]]) {
      await page.setViewportSize({ width, height });
      for (const name of names) {
        await tab(name).click();
        await selected(name);
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(scrollWidth <= width, `${name} at ${width}px scrolls to ${scrollWidth}px`);
        if (shots && [1440, 390].includes(width)) {
          await page.screenshot({path:join(shots, width + '-' + name.toLowerCase().replaceAll(' ', '-') + '.png')});
        }
      }
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await tab('Offline to-do').click();
    const from = await handle.boundingBox();
    const to = await page.locator('.routine-lane.is-doing header').boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
    await page.mouse.up();
    await page.locator('#routine-doing-list').getByText('Read a few pages').waitFor();

    await item.getByRole('button', { name: /Edit/ }).click();
    const editor = page.getByRole('form', { name: 'Edit Read a few pages' });
    await editor.getByLabel('Name',{exact:true}).fill('Read a chapter');
    await editor.getByRole('button', { name: 'How often', exact: true }).click();
    await page.getByRole('option', { name: 'Every other week', exact: true }).click();
    await editor.getByRole('button', { name: 'Save changes' }).click();
    const editedItem = page.locator('.routine-item').filter({ hasText: 'Read a chapter' });
    await editedItem.getByText('Every day, every other week').waitFor();
    await editedItem.getByRole('button', { name: /Delete/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete item' }).click();
    await editedItem.waitFor({ state: 'detached' });

    const azm = page.getByRole('button', { name: 'Open Azm, your DeepSprout guide' });
    await azm.click();
    assert.equal(await azm.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('both interactive practices save real results through the Activities page', async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await registerBrowser(context, 'New Practices', 'new-practices@example.test');
    await activateBrowser(context, 'visual-observation');
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const activities = origin + '/member/activities';
    const shot = async (name, locator = page) => {
      if (process.env.DEEPSPROUT_TEST_PRACTICE_SHOTS) {
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect.getTiming().iterations)).map(a => a.finished.catch(() => {})));
        });
        await locator.screenshot({path:join(process.env.DEEPSPROUT_TEST_PRACTICE_SHOTS,name + '.png')});
      }
    };
    await page.goto(activities);
    await page.getByRole('tab',{name:'Browse Practices'}).click();
    await page.locator('#training-types').waitFor();
    await shot('activities', page.locator('#training-types'));
    const open = family => page.locator(`[data-session="${family}"].practice-start`).click();
    const chooseAnswer = index => page.locator(`.ip-option:has(input[value="${index}"])`).click();
    const answer = async (index, assertCorrect) => {
      await chooseAnswer(index);
      await page.getByRole('button',{name:'Check answer'}).click();
      await page.locator('.ip-explanation').waitFor();
      if (assertCorrect) assert.match(await page.locator('.ip-explanation h4').innerText(),/^Correct$/);
    };
    await page.clock.install();
    await open('visual');
    await page.getByRole('button',{name:/printmaker/}).click();
    await page.getByRole('table',{name:'Sorting tray'}).waitFor();
    assert.match(await page.locator('[data-observe-seconds]').textContent(), /^(19|20)s$/);
    assert.equal(await page.locator('[data-see-questions]').evaluate(button => getComputedStyle(button).backgroundColor), 'rgb(39, 83, 64)');
    for (const viewport of [{width:1024,height:768},{width:768,height:1024}]) {
      await page.setViewportSize(viewport);
      assert.equal(await page.locator('#session-dialog').evaluate(dialog=>dialog.scrollWidth<=dialog.clientWidth),true);
    }
    await page.setViewportSize({width:1440,height:900});
    await shot('observation');
    await page.getByText('Read the scene as text').click();
    await page.getByText('sage filled circle · Empty · ochre triangle').waitFor();
    await page.clock.fastForward(10_000);
    assert.ok(Number.parseInt(await page.locator('[data-observe-seconds]').textContent(), 10) <= 10);
    await page.clock.fastForward(10_000);
    await page.locator('#ip-question').waitFor();
    assert.equal(await page.getByRole('table',{name:'Sorting tray'}).count(), 0);
    assert.equal(await page.getByText('Read the scene as text').count(), 0);
    await answer(1,true);
    assert.match(await page.locator('.ip-option[data-correct] strong').textContent(), /✓ Correct answer/);
    const pause = page.waitForResponse(response=>response.request().method()==='POST' &&
      /\/api\/activities\/attempts\/[^/]+\/pause$/.test(response.url()));
    await page.keyboard.press('Escape');
    await page.locator('#session-dialog').waitFor({state:'hidden'});
    assert.equal((await (await pause).json()).status,'Paused');
    await page.reload();
    await page.locator('#foryou-pick[data-family]').waitFor({state:'attached'});
    await open('visual');
    await page.getByRole('button',{name:'Resume attempt'}).click();
    await page.getByText('Question 2 of 4').waitFor();
    const continueAnswer = page.getByRole('button',{name:'Continue',exact:true});
    await continueAnswer.click();
    await page.getByText('Question 2 of 4').waitFor();
    await chooseAnswer(0);
    await continueAnswer.click();
    await page.getByText('Question 3 of 4').waitFor();
    assert.equal(await page.locator('.ip-explanation').count(), 0);
    await answer(2,true);
    await page.locator('[data-next]').click();
    await chooseAnswer(3);
    await continueAnswer.click();
    await page.locator('#practice-player').getByText('4 of 4 correct',{exact:true}).waitFor();
    await shot('visual-results');
    await page.getByRole('button',{name:'Back to Activities'}).click();

    await page.setViewportSize({width:390,height:844});
    await page.emulateMedia({reducedMotion:'reduce'});
    await open('judgment');
    await page.getByRole('button',{name:/focus trick/}).click();
    await page.locator('[data-source="s1"] summary').focus();
    await page.keyboard.press('Enter');
    await page.getByText(/Nine of the ten volunteers/).waitFor();
    await shot('evidence-mobile');
    assert.equal(await page.locator('#session-dialog').evaluate(dialog=>dialog.scrollWidth<=dialog.clientWidth),true);
    for (const index of [0,1,3,0]) {
      await answer(index,false);
      assert.ok(await page.getByText('Relevant to this answer').count());
      await page.locator('[data-next]').click();
    }
    await page.locator('#practice-player').getByText('0 of 4 correct',{exact:true}).waitFor();
    await page.getByText(/75% or higher/).waitFor();
    await page.getByText('Review your answers').click();
    await page.locator('#practice-player').getByText('Correct answer: Nine volunteers reported feeling more focused').waitFor();
    await page.reload();
    const journal = await page.evaluate(async()=>{
      const account=await DeepSproutAccount.load();
      return {attempts:account.practiceHistory().map(a=>[a.activityType,a.score,a.rewardEligible]),
        garden:account.practiceGarden().types.map(type=>type.sources.length), due:account.schedule().find(day=>day.isToday)?.state};
    });
    assert.deepEqual(journal.attempts,[['digital-judgment',0,false],['visual-observation',1,true]]);
    assert.deepEqual(journal.garden,[0,0,1,0]);
    assert.equal(journal.due,'completed');
    await page.getByRole('tab', { name: 'History', exact: true }).click();
    const records = page.locator('#practice-history .ph-item');
    await records.nth(1).waitFor();
    assert.equal(await records.count(), 2);
    assert.match(await records.last().innerText(), /Visual Observation/);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});

const initiativeGardenPath = (id,role) => '/api/initiative-gardens/'+id+'/'+role;
const initiativeGarden = (account,id,role) => account.request(initiativeGardenPath(id,role)).then(saved);

async function importScoredAssignment(f, account, groupId) {
  await activateFor(account,['depth']);
  const state = await saved(await account.request(recovery));
  const action = state.actions.find(row=>row.kind==='Practice' && row.date===state.today);
  const catalog = JSON.parse(await readFile(join(web,'App_Data','practices.json'),'utf8')).definitions;
  const result = await scoreInsightPractice(account,state,action,catalog.find(item=>item.id===action.activityCode));
  assert.equal(result.rewardEligible,true);
  const task = randomUUID(), sourceId = Number(result.id.slice('sql-attempt-'.length));
  assert.ok(sourceId > 0);
  // Model existing assignment intake using a real server-scored attempt from this disposable account.
  // Move its original source link so the same practice is never credited as both Plan and Assignment.
  const recipient = Number(await sql(`
    DECLARE @attempt bigint=${sourceId}, @coach bigint=(SELECT PersonId FROM org.StaffAppointment WHERE PublicId='${f.coachId}'),
      @group bigint=(SELECT Id FROM coach.OperationalGroup WHERE PublicId='${groupId}'),
      @person bigint, @version bigint, @started datetime2(3), @ended datetime2(3), @scheduled bigint;
    SELECT @person=PersonId,@version=PracticeVersionId,@started=StartedAtUtc,@ended=EndedAtUtc,@scheduled=ScheduledActionId
    FROM activity.PracticeAttempt WHERE Id=@attempt;
    UPDATE recovery.ScheduledAction SET CompletedAttemptId=NULL,Status='Excluded' WHERE Id=@scheduled AND CompletedAttemptId=@attempt;
    UPDATE activity.PracticeAttempt SET Source='Assignment',ScheduledActionId=NULL WHERE Id=@attempt;
    INSERT task.Assignment(PublicId,GroupId,AuthorPersonId,Status,Title,PracticeVersionId,Instructions,ReviewMode,IsRequired)
    VALUES('${task}',@group,@coach,'Published','Imported practice',@version,'Complete the scored exercise','CoachReview',1);
    INSERT task.AssignmentRecipient(AssignmentId,PersonId,Status,LastAttemptNo,AssignedAtUtc,AssignedRevisionNo)
    VALUES(SCOPE_IDENTITY(),@person,'Submitted',1,@started,1);
    DECLARE @recipient bigint=SCOPE_IDENTITY();
    INSERT task.SubmissionAttempt(RecipientId,AttemptNo,Body,PracticeAttemptId,SubmittedAtUtc)
    VALUES(@recipient,1,'Private assignment submission',@attempt,@ended);
    SELECT @recipient;`));
  assert.ok(recipient > 0);
  return {recipient,path:reviewWork(f.initiative,task,recipient),practiceTitle:result.title};
}

test('Initiative Group Garden projects eligible scored sources once across groups and retains corrected history', async () => {
  const f = await workFixture('group-garden-sql');
  const {rep,other,coach,supervisor,student,peer,otherCoach,initiative,foreign,groupId,secondGroup} = f;
  const read = (account,role,id=initiative) => initiativeGarden(account,id,role);
  const elsewhere = await admissionDraft(rep,f.repToken,f.north,'Independent Garden in same Institution');
  assert.equal((await session().request(initiativeGardenPath(initiative,'Student'))).status,401);
  const empty = await read(rep,'Representative');
  assert.equal(empty.initiativeId,initiative);
  assert.equal(empty.institutionId,f.north);
  assert.deepEqual([empty.contributionCount,empty.contributorCount,empty.contributingGroupCount,empty.history],[0,0,0,[]]);
  assert.deepEqual(await read(coach,'Coach'),empty);
  const south = await read(other,'Representative',foreign);
  assert.equal(south.initiativeId,foreign);
  assert.equal(south.institutionId,f.south);
  assert.deepEqual(await read(otherCoach,'Coach',foreign),south);
  assert.equal((await read(rep,'Representative',elsewhere)).contributionCount,0);
  for (const [actor,role,id] of [[other,'Representative',initiative],[rep,'Representative',foreign],
    [otherCoach,'Coach',initiative],[coach,'Coach',foreign],[coach,'Coach',elsewhere],[supervisor,'Supervisor',foreign],
    [supervisor,'Supervisor',elsewhere],[student,'Student',foreign],[student,'Student',elsewhere],
    [other,'Student',initiative],[student,'Representative',initiative],[student,'Coach',initiative]]) {
    assert.equal((await actor.request(initiativeGardenPath(id,role))).status,404);
  }

  const generic = randomUUID();
  await saved(await groupPut(coach,f.coachToken,coachWork(initiative)+'/'+generic,draftWork(groupId)));
  await saved(await command(student,f.studentToken,studentWork(initiative,generic,'submit'),
    {expectedAttemptNo:0,revisionNo:1,body:'A regular written response'}));
  const assignments = (await saved(await coach.request(coachWork(initiative)))).assignments;
  const recipient = assignments.find(row=>row.id===generic).recipients.find(row=>row.student===f.names[4]).recipientId;
  await saved(await command(coach,f.coachToken,reviewWork(initiative,generic,recipient),{attemptNo:1,decision:'Approved'}));
  assert.deepEqual(await read(supervisor,'Supervisor'),empty);

  const teams = async () => (await saved(await rep.request(groupApi(initiative)))).groups;
  const team = (await teams()).find(row=>row.id===secondGroup);
  await saved(await groupPut(rep,f.repToken,groupApi(initiative)+'/'+secondGroup+'/coach',
    {appointmentId:f.coachId,version:team.version}));
  const peerPlacement = (await saved(await rep.request(groupApi(initiative)))).students.find(row=>row.id===f.peerAdmission.id);
  await saved(await groupPut(rep,f.repToken,groupApi(initiative)+'/students/'+f.peerAdmission.id,
    {groupId:secondGroup,version:peerPlacement.version}));
  const first = await importScoredAssignment(f,student,groupId);
  const second = await importScoredAssignment(f,peer,secondGroup);
  const plan = await saved(await student.request(recovery));
  const routineId = plan.routines[0].id.slice('sql-routine-'.length);
  await saved(await command(student,plan.requestToken,'/api/offline-routines/'+routineId+'/check-in',{status:'done'},'PUT'));
  assert.deepEqual(await read(student,'Student'),empty);
  const approve = item => command(coach,f.coachToken,item.path,
    {attemptNo:1,decision:'Approved',feedback:'Good work',privateNote:'Restricted Coach note'});
  const statuses = await Promise.all([approve(first),approve(first),approve(second)].map(async request=>(await request).status));
  assert.deepEqual(statuses.sort(),[200,200,409]);
  const reads = await Promise.all([read(rep,'Representative'),read(coach,'Coach'),
    read(supervisor,'Supervisor'),read(student,'Student'),read(peer,'Student'),read(student,'Student')]);
  const earned = reads[0];
  assert.ok(reads.every(row=>JSON.stringify(row)===JSON.stringify(earned)));
  assert.deepEqual([earned.contributionCount,earned.contributorCount,earned.contributingGroupCount],[2,2,2]);
  assert.equal(earned.history.length,2);
  assert.ok(earned.history.every(row=>row.practiceVersion && row.assignmentRevision===1 && row.correctedAtUtc===null));
  const publicGarden = JSON.stringify(earned);
  for (const secret of ['Private assignment submission','Restricted Coach note','Good work','Recovery','Shield','Lab',f.names[4],f.names[5]]) {
    assert.equal(publicGarden.includes(secret),false);
  }
  assert.deepEqual(await read(other,'Representative',foreign),south);

  const personal = await readGarden(student);
  assert.deepEqual(personal.policy.treeSteps,[1,3,7,12]);
  assert.deepEqual(personal.types.map(row=>row.sources.length),[1,0,0,0]);
  await saved(await groupPut(rep,f.repToken,groupApi(initiative)+'/students/'+f.admission.id,{groupId:secondGroup,version:f.placed.version}));
  const replacement = await groupStaff(rep,f.repToken,otherCoach,f.otherCoachToken,f.names[6],initiative,'Coach');
  await saved(await groupPut(rep,f.repToken,groupApi(initiative)+'/'+groupId+'/coach',
    {appointmentId:replacement,version:(await teams()).find(row=>row.id===groupId).version}));
  await saved(await command(rep,f.repToken,staffOwned(initiative,f.coachId,'revoke'),{reason:'Scheduled rotation'}));
  assert.equal((await coach.request(initiativeGardenPath(initiative,'Coach'))).status,404);
  const reloaded = session();
  await reloaded.signIn(f.names[4],false);
  assert.deepEqual(await read(reloaded,'Student'),earned);
  assert.deepEqual(await read(otherCoach,'Coach'),earned);
  assert.deepEqual(await readGarden(reloaded),personal);

  // V5 corrections append a decision to the original review and retain both rows.
  await sql(`DECLARE @coach bigint=(SELECT PersonId FROM org.StaffAppointment WHERE PublicId='${replacement}');
    INSERT task.ReviewDecision(AttemptId,SupersedesId,ReviewerPersonId,Decision,DecidedAtUtc)
    SELECT review.AttemptId,review.Id,@coach,'NeedsRevision',SYSUTCDATETIME()
    FROM task.ReviewDecision review JOIN task.SubmissionAttempt submission ON submission.Id=review.AttemptId
    WHERE submission.RecipientId=${first.recipient};
    UPDATE task.AssignmentRecipient SET Status='NeedsRevision' WHERE Id=${first.recipient};`);
  const corrected = await read(supervisor,'Supervisor');
  assert.deepEqual([corrected.contributionCount,corrected.contributorCount,corrected.contributingGroupCount,corrected.history.length],[1,1,1,2]);
  assert.equal(corrected.history.filter(row=>row.correctedAtUtc).length,1);
  assert.equal(await sql(`SELECT COUNT(*) FROM task.ReviewDecision r JOIN task.SubmissionAttempt s ON s.Id=r.AttemptId
    WHERE s.RecipientId=${first.recipient}`),'2');
  assert.deepEqual(await read(reloaded,'Student'),corrected);
  await saved(await command(rep,f.repToken,admissionPath(initiative,f.admission.id)+'/suspend',
    {version:f.admission.version,reason:'Temporary participation pause'}));
  assert.equal((await reloaded.request(initiativeGardenPath(initiative,'Student'))).status,404);
  assert.deepEqual(await read(rep,'Representative'),corrected);
});

test('Live Initiative Group Garden opens from each workspace and renders shared SQL evidence', async () => {
  const f = await workFixture('group-garden-browser');
  const imported = await importScoredAssignment(f,f.student,f.groupId);
  await saved(await command(f.coach,f.coachToken,imported.path,{attemptNo:1,decision:'Approved'}));
  const peerPerson = `(SELECT PersonId FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${f.names[5]}@example.test'))`;
  await sql(`DELETE FROM personal.IndividualProfile WHERE PersonId=${peerPerson};
    UPDATE iam.Person SET IndividualEnabledAtUtc=NULL WHERE Id=${peerPerson};`);
  assert.equal((await f.peer.request('/api/personal-garden')).status,403);
  const workspace = origin+'/workspaces?partner=live#/';
  const scope = '?initiative='+f.initiative;
  const browser = await chromium.launch({headless:true});
  try {
    const errors = [];
    async function pageFor(account,width=1200) {
      const context = await browser.newContext({viewport:{width,height:840},reducedMotion:'reduce'});
      // This navigation test runs entirely against the disposable app.
      await context.route('https://fonts.googleapis.com/**',route=>route.fulfill({contentType:'text/css',body:''}));
      await context.addCookies([{name:'DeepSproutAuth',value:account.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror',error=>errors.push(error.message));
      return page;
    }
    async function verify(page) {
      await page.getByRole('heading',{name:'Initiative work',exact:true}).waitFor();
      await page.getByText(imported.practiceTitle,{exact:true}).waitFor();
      await page.getByText('Collective milestone thresholds are pending approval.').waitFor();
      assert.equal(await page.locator('.iw-stat').filter({hasText:'Qualifying contributions'}).locator('b').textContent(),'1');
      assert.equal(await page.locator('.gg-sprout').isVisible(),false);
    }
    for (const [account,area] of [[f.coach,'mentor'],[f.supervisor,'supervisor']]) {
      const page = await pageFor(account);
      await page.goto(workspace+area+'/dashboard'+scope);
      await page.getByRole('link',{name:'Group Garden',exact:true}).click();
      await verify(page);
    }
    const representative = await pageFor(f.rep);
    await representative.goto(workspace+'organization/initiatives/'+f.initiative+'?institution='+f.north);
    await representative.getByRole('link',{name:'Group Garden',exact:true}).click();
    await verify(representative);
    const student = await pageFor(f.peer,390);
    await student.goto(workspace+'student/dashboard'+scope);
    await student.locator('main').getByRole('link',{name:'Group Garden',exact:true}).click();
    await verify(student);
    assert.equal(await student.getByRole('link',{name:'Open my Individual app'}).count(),0);
    assert.equal(await student.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);
    await student.reload();
    await verify(student);

    const individual = await pageFor(f.student);
    await individual.goto(origin+'/garden');
    await individual.locator('#garden-initiative-links').getByRole('link',{name:'Initiative work',exact:true}).click();
    await verify(individual);
    await individual.route('**/api/initiative-gardens/**',route=>route.fulfill({status:503,body:'Unavailable'}));
    await individual.reload();
    await individual.getByRole('alert').filter({hasText:'could not be loaded'}).waitFor();
    assert.equal(await individual.getByText(imported.practiceTitle,{exact:true}).count(),0);
    const unrelated = await pageFor(f.other);
    await unrelated.goto(workspace+'student/garden'+scope);
    await unrelated.getByRole('alert').filter({hasText:'unavailable to your account'}).waitFor();
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});

const sessionApi = '/api/initiative-sessions';
const sessionsFor = (id,role='Representative') => sessionApi+'/manage/'+role+'/'+id;
const sessionDraft = extra => ({title:'Hybrid study workshop',mode:'Hybrid',timeZoneId:'Europe/London',
  startsAt:futureDate(9)+'T15:00',endsAt:futureDate(9)+'T16:00',venue:'Training room, Amman',
  meetingLink:'https://meet.google.com/abc-defg-hij',onlineCapacity:1,inPersonCapacity:1,attendanceRequired:true,host:'self',...extra});

test('Selected session blocks initiative publication until its date and title are fixed', async () => {
  const prefix = 'builder-session-publication';
  const rep = session();
  await rep.signIn(prefix+'-rep');
  const {north} = await seedInitiativeOwners(prefix);
  const csrf = await communityToken(rep);
  const id = randomUUID(), sessionId = randomUUID();
  const owner = ownerApi+'/'+id;
  const draft = {...initiativeDraft('Session readiness'), components:[{
    id:sessionId, type:'Session', title:'https://meet.google.com/abc-defg-hij', meeting:'https://meet.google.com/qaz-wsxe-dcr',
    format:'Online', time:'15:00', endTime:'16:00', onlineCapacity:30, publish:true, host:'self'
  }]};
  const write = version=>command(rep,csrf,owner+'/draft?institution='+north,{draft,stage:5,version},'PUT').then(saved);
  const initial = await write();
  const rejected = await command(rep,csrf,owner+'/publish',{version:initial.version});
  assert.equal(rejected.status,400);
  assert.match(await rejected.text(),/session title.*session date/i);
  const stored = (await saved(await rep.request(owner))).initiative;
  assert.equal(stored.status,'Draft');
  assert.equal(stored.draft.components[0].meeting,draft.components[0].meeting);
  assert.equal(stored.draft.components[0].time,'15:00');
  assert.equal(stored.draft.components[0].publish,true);
  draft.components[0].title = 'Focus skills workshop';
  draft.components[0].date = futureDate(9);
  const updated = await write(stored.version);
  await saved(await command(rep,csrf,owner+'/publish',{version:updated.version}));
  const {sessions} = await saved(await rep.request(sessionsFor(id)));
  assert.equal(sessions.length,1);
  assert.deepEqual([sessions[0].id,sessions[0].title,sessions[0].status,sessions[0].registrationState],
    [sessionId,'Focus skills workshop','Published','Open']);
});

test('Session hosts receive scoped details and notices independently of attendance duty', async () => {
  const f = await workFixture('session-host-team');
  const id = randomUUID();
  const path = sessionsFor(f.initiative)+'/'+id;
  const team = (await saved(await f.rep.request(sessionsFor(f.initiative)))).team;
  const supervisor = team.find(person=>person.role === 'Supervisor').key;
  const change = data => command(f.rep,f.repToken,path,sessionDraft({publish:true,...data}),'PUT');
  assert.equal((await change({host:randomUUID()})).status,400);
  assert.equal((await change({host:f.coachId,attendanceSupervisors:[f.coachId]})).status,400);
  let savedSession = await saved(await change({host:f.coachId,attendanceSupervisors:[supervisor]}));
  const location = sessionsFor(f.initiative,'Coach')+'/'+id;
  const coach = await saved(await f.coach.request(location));
  assert.equal(coach.meetingLink,sessionDraft({}).meetingLink);
  assert.deepEqual(coach.roster,[]);
  assert.equal(coach.canEdit,false);
  assert.equal((await saved(await f.rep.request(path))).needsSupervisor,false);
  assert.equal((await saved(await f.coach.request('/api/notifications'))).items.some(item=>item.title==="You're hosting a session"),true);

  savedSession = await saved(await change({host:supervisor,attendanceSupervisors:[],version:savedSession.version}));
  assert.equal((await f.coach.request(location)).status,404);
  assert.equal((await saved(await f.supervisor.request(sessionsFor(f.initiative,'Supervisor')+'/'+id))).meetingLink,
    sessionDraft({}).meetingLink);
  assert.equal((await saved(await f.rep.request(path))).needsSupervisor,true);
  assert.equal((await saved(await f.rep.request(path))).history.filter(row=>row.action === 'SessionHostChanged').length,2);
  await saved(await change({host:'self',version:savedSession.version}));
  assert.equal((await saved(await f.supervisor.request(sessionsFor(f.initiative,'Supervisor')+'/'+id))).meetingLink,null);
});

test('Browser publishes Hybrid and Face-to-Face sessions from saved Initiative drafts', async () => {
  const prefix = 'session-formats-browser';
  const rep = session();
  await rep.signIn(prefix+'-rep');
  const {north} = await seedInitiativeOwners(prefix);
  const csrf = await communityToken(rep);
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({reducedMotion:'reduce'});
    await context.addCookies([{name:'DeepSproutAuth',value:rep.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror',error=>pageErrors.push(error.message));
    for (const mode of ['Hybrid','In-person']) {
      const id = randomUUID(), component = randomUUID();
      const draft = {...initiativeDraft('Browser '+mode),deliveryMode:mode,timezone:'Asia/Amman',components:[{
        id:component,type:'Session',format:mode,title:mode+' workshop',host:'self',publish:true,
        date:futureDate(9),time:'15:00',endTime:'16:00',venue:'Training room',mapCenter:'Amman',address:'Main entrance',
        ...(mode === 'Hybrid' ? {onlineCapacity:20,meeting:'https://zoom.us/j/12345678901'} : {})
      }]};
      await saved(await command(rep,csrf,ownerApi+'/'+id+'/draft?institution='+north,{draft,stage:5},'PUT'));
      await page.goto(origin+'/workspaces?partner=live#/organization/initiatives/'+id+'/edit?institution='+north);
      try {
        await page.getByRole('heading',{name:'Publication summary'}).waitFor({timeout:12000});
      } catch {
        assert.fail(`Builder for ${mode} did not open at review. ${pageErrors.join(' ')}\n${(await page.locator('body').innerText()).slice(0,1400)}`);
      }
      await page.getByText(/Will become operational/).waitFor();
      await page.getByRole('button',{name:'Publish',exact:true}).click();
      await page.getByRole('link',{name:'Open in Explore'}).waitFor();
      const {sessions} = await saved(await rep.request(sessionsFor(id)));
      assert.equal(sessions.length,1);
      assert.deepEqual([sessions[0].id,sessions[0].status,sessions[0].registrationState,sessions[0].venue],
        [component,'Published','Open','Training room']);
      assert.equal(sessions[0].startsAtUtc.slice(11,16),'12:00');
    }
  } finally { await browser.close(); }
});

test('Initiative Builder publishes the same sessions, protects release times and links the original Outdoor Activity', async () => {
  const prefix = 'initiative-connected';
  const [rep,student,peer] = [session(),session(),session()];
  await Promise.all([rep.signIn(prefix+'-rep'),student.signIn(prefix+'-student'),peer.signIn(prefix+'-peer')]);
  const {north} = await seedInitiativeOwners(prefix);
  const [csrf,studentToken] = await Promise.all([rep,student].map(communityToken));
  const id = randomUUID(), online = randomUUID(), physical = randomUUID(), planned = randomUUID(), activity = randomUUID();
  const owner = ownerApi+'/'+id, outdoor = outdoorApi+'/owned/'+north+'/'+activity;
  const activityDraft = outdoorDraft('Museum visit');
  const created = await saved(await command(rep,csrf,outdoor+'/draft',{draft:activityDraft,stage:6},'PUT'));
  await saved(await command(rep,csrf,outdoor+'/publish',{version:created.version,organizerResponsibilityConfirmed:true}));
  const draft = {...initiativeDraft('Connected initiative'),deliveryMode:'Hybrid',timezone:'UTC',linkPolicy:'24h',
    registrationOpen:futureDate(-1), components:[
      {id:online,type:'Session',title:'Remote workshop',format:'Online',date:futureDate(9),time:'15:00',endTime:'16:00',
        meeting:'https://meet.google.com/qaz-wsxe-dcr',onlineCapacity:3,publish:true,host:'self'},
      {id:physical,type:'Session',title:'Studio workshop',format:'Face-to-Face',date:futureDate(9),time:'14:00',endTime:'15:00',
        venue:'Museum studio',mapCenter:'Amman',address:'East entrance',latitude:31.95,longitude:35.91,publish:true,host:'self'},
      {id:planned,type:'Session',title:'Planned hybrid session',format:'Hybrid',planned:true},
      {id:'outing',type:'Outdoor Activity',title:'Museum visit',resourceId:activity,publish:true}
    ]};
  const write = input=>command(rep,csrf,owner+'/draft?institution='+north,input,'PUT');
  const savedDraft = await saved(await write({draft,stage:2}));
  assert.equal((await saved(await write({draft,stage:2}))).version,savedDraft.version);
  const sessionPath = id => sessionApi+'/discover/'+id;
  assert.equal((await session().request(sessionPath(online))).status,404);
  await saved(await command(rep,csrf,owner+'/publish',{version:savedDraft.version}));
  await saved(await command(rep,csrf,owner+'/publish',{version:savedDraft.version}));
  const managed = await saved(await rep.request(sessionsFor(id)));
  assert.deepEqual(managed.sessions.map(row=>row.id).sort(),[online,physical,planned].sort());
  assert.equal(managed.sessions.find(row=>row.id === planned).status,'Draft');
  assert.equal((await session().request(sessionPath(planned))).status,404);
  assert.equal((await saved(await session().request(sessionPath(physical)))).session.location.address,'East entrance');
  const publicPage = await saved(await student.request(exploreApi+'/'+id));
  assert.equal(publicPage.activities[0].id,activity);
  assert.doesNotMatch(JSON.stringify(publicPage),/meet\.google\.com/);
  assert.equal((await saved(await student.request(outdoorApi+'/discover/'+activity))).activity.initiativeId,id);
  const bookingTerms = (await saved(await student.request(outdoorApi+'/discover/'+activity))).activity;
  const bookingInput = {requestId:randomUUID(),revision:bookingTerms.revision,age:16,consent:true,eligibility:true,
    mode:'InPerson',joinWaitingList:false,priceAcknowledged:false};
  const booking = await saved(await command(student,studentToken,outdoorApi+'/'+activity+'/bookings',bookingInput));
  assert.equal(booking.status,'Confirmed');
  assert.equal((await saved(await command(student,studentToken,outdoorApi+'/'+publicPage.activities[0].id+'/bookings',bookingInput))).id,booking.id);
  await groupAdmission(rep,csrf,student,studentToken,id);
  const details = await saved(await student.request(sessionPath(online)));
  const registration = await saved(await command(student,studentToken,sessionApi+'/'+online+'/register',
    {mode:'Online',consent:true,requestId:randomUUID(),version:details.session.version}));
  const before = await saved(await student.request(sessionPath(online)));
  assert.equal(before.meetingLink,null);
  assert.equal(Date.parse(before.session.startsAtUtc)-Date.parse(before.releaseAt),24*60*60*1000);
  const join = sessionApi+'/'+online+'/join';
  assert.equal((await student.request(join)).status,404);
  assert.equal((await peer.request(join)).status,404);
  const published = (await saved(await rep.request(owner))).initiative;
  await saved(await command(rep,csrf,owner+'/status/RegistrationClosed',{version:published.version}));
  const record = (await saved(await rep.request(owner))).initiative;
  const incompatible = await command(rep,csrf,owner+'/revise',
    {version:record.version,reason:'Proposed mode change',draft:{...record.draft,deliveryMode:'Online'}});
  assert.equal(incompatible.status,409);
  const morning = await saved(await command(rep,csrf,owner+'/revise',
    {version:record.version,reason:'Use morning access',draft:{...record.draft,linkPolicy:'day'}}));
  assert.equal(morning.status,'RegistrationClosed');
  const morningDetails = await saved(await student.request(sessionPath(online)));
  assert.equal(morningDetails.releaseAt, futureDate(9)+'T08:00:00Z');
  assert.equal(morningDetails.meetingLink,null);
  await saved(await command(rep,csrf,owner+'/revise',
    {version:morning.version,reason:'Release link on confirmation',draft:{...record.draft,linkPolicy:'confirmed'}}));
  const released = await student.request(join);
  assert.equal(released.status,302);
  assert.equal(released.headers.get('location'),draft.components[0].meeting);
  assert.equal((await peer.request(join)).status,404);
  await saved(await command(student,studentToken,sessionApi+'/'+online+'/registrations/'+registration.id+'/cancel',{}));
  assert.equal((await student.request(join)).status,404);
});

test('Initiative Sessions use authorized publication, distinct registrations and atomic per-mode capacity in V5 SQL', async () => {
  const f = await workFixture('sessions-sql');
  const {rep,other,coach,supervisor,student,peer,initiative,foreign} = f;
  const limitedPerson = `(SELECT PersonId FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${f.names[5]}@example.test'))`;
  await sql(`DELETE FROM personal.IndividualProfile WHERE PersonId=${limitedPerson};
    UPDATE iam.Person SET IndividualEnabledAtUtc=NULL WHERE Id=${limitedPerson};`);
  assert.equal((await peer.request('/api/personal-garden')).status,403);
  const id = randomUUID(), manage = sessionsFor(initiative)+'/'+id, publicPath = sessionApi+'/discover/'+id;
  const put = (account,token,payload,path=manage) => command(account,token,path,payload,'PUT');
  const draft = sessionDraft({meetingLink:null});
  const roster = () => rep.request(manage).then(saved);
  const mine = account => account.request(sessionApi+'/mine').then(saved);
  const register = (account,token,payload,sessionId=id) => command(account,token,sessionApi+'/'+sessionId+'/register',payload);
  const cancel = (account,token,registration,sessionId=id) => command(account,token,
    sessionApi+'/'+sessionId+'/registrations/'+registration+'/cancel',{});
  assert.deepEqual(await mine(student),[]);
  assert.deepEqual(await mine(peer),[]);
  assert.equal((await put(other,f.otherToken,draft)).status,404);
  assert.equal((await put(coach,f.coachToken,draft)).status,404);
  assert.equal((await put(supervisor,f.superToken,draft)).status,404);
  assert.equal((await put(rep,f.repToken,{...draft,meetingLink:'https://meet.google.com.unrelated.test/room'})).status,400);
  assert.equal((await rep.request(manage,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(draft)})).status,400);
  const created = await saved(await put(rep,f.repToken,draft));
  assert.equal(created.status,'Draft');
  const firstLogin = session();
  await firstLogin.signIn(f.names[0],false);
  assert.equal((await saved(await firstLogin.request(manage))).session.version,created.version);
  assert.equal((await session().request(publicPath)).status,404);
  assert.equal((await supervisor.request(sessionsFor(initiative,'Supervisor')+'/'+id)).status,404);
  assert.equal((await command(rep,f.repToken,manage+'/publish',{version:created.version})).status,400);
  assert.equal((await roster()).session.status,'Draft');
  assert.equal((await put(rep,f.repToken,sessionDraft({version:'stale',publish:true}))).status,409);
  const fixed = await saved(await put(rep,f.repToken,sessionDraft({version:created.version})));
  const published = await saved(await command(rep,f.repToken,manage+'/publish',{version:fixed.version,organizerResponsibilityConfirmed:true}));
  assert.equal((await command(rep,f.repToken,manage+'/close',{version:published.version})).status,409);
  const guest = session();
  const discovery = await saved(await guest.request(sessionApi+'/discover'));
  const publicRow = discovery.find(row=>row.id===id);
  assert.equal(publicRow.institutionId,f.north);
  assert.equal(publicRow.initiative,'Initiative work');
  assert.equal(publicRow.organizer,'sessions-sql North');
  assert.equal((await saved(await guest.request(publicPath))).meetingLink,null);
  assert.equal(JSON.stringify(publicRow).includes('meet.google.com'),false);
  assert.equal((await coach.request(sessionsFor(initiative,'Supervisor'))).status,404);
  assert.equal((await supervisor.request(sessionsFor(foreign,'Supervisor'))).status,404);
  assert.equal((await other.request(sessionsFor(foreign)+'/'+id)).status,404);
  assert.equal((await student.request(sessionApi+'/student/'+foreign)).status,404);

  const online = {mode:'Online',consent:true,version:published.version};
  assert.equal((await register(other,f.otherToken,{...online,requestId:randomUUID(),personId:f.names[4]})).status,403);
  assert.equal((await register(student,f.studentToken,{...online,requestId:randomUUID(),consent:false})).status,400);
  assert.equal((await register(student,f.studentToken,{...online,requestId:randomUUID(),mode:'Other'})).status,400);
  assert.equal((await register(student,f.studentToken,{...online,requestId:randomUUID(),version:'stale'})).status,409);
  const competitors = [[student,f.studentToken],[peer,f.peerToken]];
  const requests = competitors.map(()=>({...online,requestId:randomUUID(),personId:1234}));
  const results = await Promise.all(competitors.map(([account,token],index)=>register(account,token,requests[index])));
  assert.deepEqual(results.map(row=>row.status).sort(),[200,409]);
  const winnerIndex = results.findIndex(row=>row.ok);
  const winner = competitors[winnerIndex], loser = competitors[1-winnerIndex];
  const first = await saved(results[winnerIndex]);
  assert.equal(first.id,requests[winnerIndex].requestId);
  assert.equal((await saved(await register(...winner,{...online,requestId:randomUUID()}))).id,first.id);
  assert.equal((await saved(await register(...winner,requests[winnerIndex]))).id,first.id);
  assert.equal((await cancel(...loser,first.id)).status,404);
  assert.equal((await saved(await loser[0].request(publicPath))).registration,null);
  assert.deepEqual(await mine(loser[0]),[]);
  const inPerson = await saved(await register(...loser,{...online,mode:'InPerson',requestId:randomUUID()}));
  let staff = await saved(await supervisor.request(sessionsFor(initiative,'Supervisor')+'/'+id));
  assert.deepEqual([staff.session.onlineUsed,staff.session.inPersonUsed,staff.session.registrationState],[1,1,'Full']);
  assert.deepEqual(staff.roster.map(row=>row.status),['Confirmed','Confirmed']);
  assert.equal((await put(rep,f.repToken,sessionDraft({mode:'Online',venue:null,inPersonCapacity:null,version:published.version}))).status,409);
  const edited = await saved(await put(rep,f.repToken,sessionDraft({endsAt:futureDate(9)+'T17:00',version:published.version,reason:'Extend discussion'})));
  assert.equal((await roster()).history[0].action,'SessionRescheduled');
  assert.equal((await roster()).roster.length,2);
  assert.equal((await saved(await cancel(...winner,first.id))).status,'Cancelled');
  assert.equal((await saved(await cancel(...winner,first.id))).status,'Cancelled');
  assert.equal((await saved(await register(...winner,requests[winnerIndex]))).status,'Cancelled');
  assert.equal((await roster()).session.onlineUsed,0);
  assert.equal((await register(...winner,{...online,requestId:randomUUID()})).status,409);
  const next = await saved(await register(...winner,{...online,version:edited.version,requestId:randomUUID()}));

  const newLogin = session();
  await newLogin.signIn(f.names[winnerIndex===0 ? 4 : 5],false);
  assert.deepEqual((await mine(newLogin)).map(row=>row.registration.id),[next.id,first.id]);
  assert.equal((await saved(await newLogin.request(publicPath))).registration.id,next.id);
  assert.equal((await saved(await newLogin.request(sessionApi+'/student/'+initiative)))[0].id,id);
  assert.equal(await sql(`SELECT COUNT(*) FROM institution.InitiativeApplication a JOIN institution.Initiative i ON a.InitiativeId=i.Id
    WHERE i.PublicId='${initiative}';`),'2');
  assert.equal(await sql(`SELECT CONCAT(COUNT(a.Id),':',COUNT(r.CredentialHash)) FROM session.Session s
    LEFT JOIN session.SessionRegistration r ON s.Id=r.SessionId LEFT JOIN session.Attendance a ON s.Id=a.SessionId
    WHERE s.PublicId='${id}'`),'0:0');
  assert.equal(await sql(`SELECT COUNT(*) FROM session.Completion c JOIN institution.InitiativeApplication a ON c.ApplicationId=a.Id
    JOIN institution.Initiative i ON i.Id=a.InitiativeId WHERE i.PublicId='${initiative}'`),'0');
  assert.deepEqual((await readGarden(student)).rabbits,[]);
  assert.equal((await initiativeGarden(student,initiative,'Student')).contributionCount,0);
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.AuditEvent WHERE ResourceKind='session.SessionRegistration'
    AND Action='SessionRegistered' AND JSON_VALUE(DetailJson,'$.sessionId')='${id}'
    AND JSON_VALUE(DetailJson,'$.noticeVersion')='session-participation-v1'`),'3');

  await saved(await command(rep,f.repToken,manage+'/cancel',{version:edited.version,reason:'Venue unavailable'}));
  assert.ok((await roster()).roster.every(row=>row.status==='Cancelled'));
  assert.equal((await register(...winner,{...online,requestId:randomUUID()})).status,409);
  assert.ok(!(await saved(await guest.request(sessionApi+'/discover'))).some(row=>row.id===id));
  assert.equal((await guest.request(publicPath)).status,404);
  assert.equal((await mine(loser[0]))[0].registration.id,inPerson.id);
  assert.equal((await mine(loser[0]))[0].registration.status,'Cancelled');
  assert.equal((await saved(await newLogin.request(publicPath))).session.registrationState,'Cancelled');

  const closedId = randomUUID(), closedPath = sessionsFor(initiative)+'/'+closedId;
  await saved(await put(rep,f.repToken,sessionDraft({publish:true}),closedPath));
  await sql(`UPDATE session.Session SET StartsAtUtc=DATEADD(hour,-2,SYSUTCDATETIME()),
    EndsAtUtc=DATEADD(hour,-1,SYSUTCDATETIME()) WHERE PublicId='${closedId}'`);
  const closedRow = await saved(await rep.request(closedPath));
  assert.equal(closedRow.session.registrationState,'Closed');
  assert.equal((await register(student,f.studentToken,{...online,version:closedRow.session.version,requestId:randomUUID()},closedId)).status,409);
  assert.equal((await saved(await command(rep,f.repToken,closedPath+'/close',{version:closedRow.session.version}))).status,'Completed');
  const supervisors = await saved(await rep.request(staffOwned(initiative)));
  const supervisorId = supervisors.appointments.find(row=>row.appointment.role==='Supervisor').appointment.id;
  await saved(await command(rep,f.repToken,staffOwned(initiative,supervisorId,'revoke'),{reason:'End of appointment'}));
  assert.equal((await supervisor.request(sessionsFor(initiative,'Supervisor')+'/'+id)).status,404);
});

test('Initiative Sessions publish and registrations sync across Institution, Explore, Student and Supervisor browsers', async () => {
  const f = await workFixture('sessions-browser');
  await finishSetup(f.student);
  const browser = await chromium.launch({headless:true});
  const workspace = origin+'/workspaces?partner=live#/';
  const title = 'Browser session workshop';
  try {
    const pageErrors = [];
    async function page(account, width=1260) {
      const context = await browser.newContext({viewport:{width,height:870},reducedMotion:'reduce'});
      await context.addCookies([{name:'DeepSproutAuth',value:account.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
      const tab = await context.newPage();
      tab.on('pageerror',error=>pageErrors.push(error.message));
      tab.setDefaultTimeout(12000);
      return tab;
    }
    const rep = await page(f.rep), individual = await page(f.student), student = await page(f.student,390);
    const supervisor = await page(f.supervisor);
    await rep.goto(workspace+'organization/initiatives/'+f.initiative+'?institution='+f.north);
    await rep.getByRole('link',{name:'Sessions',exact:true}).click();
    await rep.getByRole('button',{name:'Create session'}).click();
    const dialog = rep.getByRole('dialog');
    await dialog.getByLabel('Session title').fill(title);
    await dialog.locator('[name=startsAt]').fill(futureDate(9)+'T15:00');
    await dialog.locator('[name=endsAt]').fill(futureDate(9)+'T16:00');
    await dialog.getByRole('radio',{name:'Face-to-Face',exact:true}).check();
    await dialog.getByLabel('Venue name').fill('Study room in Amman');
    await dialog.getByLabel('Street address or location description').fill('East entrance, first floor');
    await chooseOption(dialog.locator('[data-session-map-city]'),'31.9539,35.9106');
    await dialog.locator('[data-session-map]').click({position:{x:100,y:70}});
    await dialog.getByLabel('On-site seats').fill('3');
    await dialog.getByRole('radio',{name:/Representative/}).check();
    await dialog.getByRole('button',{name:'Save draft',exact:true}).click();
    await rep.getByRole('heading',{name:title}).waitFor();
    const sessionId = rep.url().match(/sessions\/([0-9a-f-]{36})/)[1];
    await rep.reload();
    await rep.getByRole('button',{name:'Edit draft'}).waitFor();
    await individual.goto(origin+explorePage);
    await individual.locator('.ex-card[data-kind=initiative]').first().waitFor();
    assert.equal(await individual.locator('.ex-card[data-id="'+sessionId+'"]').count(),0);
    await rep.getByRole('button',{name:'Publish',exact:true}).click();
    await dialog.getByRole('button',{name:'Confirm',exact:true}).click();
    await rep.getByText('Published',{exact:true}).waitFor();

    await individual.reload();
    const listing = individual.locator('.ex-card[data-id="'+sessionId+'"]');
    await listing.getByRole('button',{name:'View '+title}).click();
    const sheet = individual.locator('#ex-sheet');
    await sheet.getByRole('heading',{name:title}).waitFor();
    await sheet.getByText('East entrance, first floor',{exact:false}).waitFor();
    assert.match(await sheet.getByRole('link',{name:'Get directions'}).getAttribute('href'),/destination=31\./);
    await sheet.getByText('sessions-browser North',{exact:true}).waitFor();
    await sheet.getByRole('button',{name:'Initiative work',exact:true}).waitFor();
    await sheet.getByLabel('I agree to attend',{exact:false}).check();
    await sheet.getByRole('button',{name:'Register for this session'}).click();
    await sheet.getByText('Confirmed',{exact:true}).waitFor();
    await individual.reload();
    await sheet.getByText('Confirmed',{exact:true}).waitFor();
    await sheet.getByRole('button',{name:'Close',exact:true}).click();
    const mine = individual.locator('#ex-mine-list .ex-mine-item').filter({hasText:title});
    await mine.getByText('Confirmed',{exact:true}).waitFor();
    const registrationId = await mine.getAttribute('data-session-registration');

    await student.goto(workspace+'student/dashboard?initiative='+f.initiative);
    await student.locator('main').getByRole('link',{name:'Session schedule',exact:true}).click();
    await student.getByRole('link',{name:title,exact:true}).first().click();
    const studentRegistration = student.locator('.iw-card').filter({has:student.getByRole('heading',{name:'Your registration',exact:true})});
    await studentRegistration.getByText('Confirmed',{exact:true}).waitFor();
    await supervisor.goto(workspace+'supervisor/dashboard?initiative='+f.initiative);
    await supervisor.getByRole('link',{name:'Sessions & meetings'}).click();
    await supervisor.getByRole('link',{name:title,exact:true}).click();
    await supervisor.getByRole('row').filter({hasText:f.names[4]}).getByText('Confirmed',{exact:true}).waitFor();
    await rep.reload();
    await rep.getByRole('row').filter({hasText:f.names[4]}).getByText('Confirmed',{exact:true}).waitFor();

    await student.getByRole('button',{name:'Cancel registration',exact:true}).click();
    await student.getByRole('dialog').getByRole('button',{name:'Confirm',exact:true}).click();
    await student.getByText('Cancelled',{exact:true}).waitFor();
    await individual.reload();
    await individual.locator('[data-session-registration="'+registrationId+'"]').getByText('Cancelled',{exact:true}).waitFor();
    await supervisor.reload();
    await supervisor.getByRole('row').filter({hasText:f.names[4]}).getByText('Cancelled',{exact:true}).waitFor();
    await rep.reload();
    await rep.getByRole('row').filter({hasText:f.names[4]}).getByText('Cancelled',{exact:true}).waitFor();
    await studentRegistration.getByRole('checkbox').check();
    await studentRegistration.getByRole('button',{name:'Register for this session'}).click();
    await studentRegistration.getByText('Confirmed',{exact:true}).waitFor();
    await individual.goto(origin+explorePage+'#session='+sessionId);
    await individual.reload();
    await sheet.getByText('Confirmed',{exact:true}).waitFor();
    await sheet.getByRole('button',{name:'Cancel registration',exact:true}).click();
    await sheet.getByText('Cancelled',{exact:true}).waitFor();
    await student.reload();
    await studentRegistration.getByText('Cancelled',{exact:true}).waitFor();
    assert.deepEqual(pageErrors,[]);
  } finally { await browser.close(); }
});

const attendanceApi = '/api/initiative-attendance';
const attendanceSession = id => attendanceApi+'/sessions/'+id;
const attendanceStaff = (f,role,id='') => attendanceApi+'/'+role+'/'+f.initiative+(id ? '/'+id : '');
const attendanceOwn = (id,account) => account.request(attendanceApi+'/mine?session='+id).then(saved);

async function attendanceFixture(f, title, modes, day = 9) {
  const id = randomUUID(), url = attendanceSession(id);
  const session = await saved(await command(f.rep,f.repToken,sessionsFor(f.initiative)+'/'+id,
    sessionDraft({title,publish:true,startsAt:futureDate(day)+'T15:00',endsAt:futureDate(day)+'T16:00',
      onlineCapacity:10,inPersonCapacity:10}),'PUT'));
  const registrations = [];
  for (const [index,mode] of modes.entries()) {
    const account = [f.student,f.peer][index], token = [f.studentToken,f.peerToken][index];
    registrations.push(await saved(await command(account,token,sessionApi+'/'+id+'/register',
      {mode,consent:true,requestId:randomUUID(),version:session.version})));
  }
  const staff = await saved(await f.rep.request(staffOwned(f.initiative)));
  const appointment = staff.appointments.find(row=>row.appointment.role==='Supervisor').appointment.id;
  return {id,url,registrations,appointment,assign:active=>command(f.rep,f.repToken,url+'/duty/'+appointment,{active},'PUT')};
}

async function setAttendanceWindow(f, id, endSeconds=1800) {
  await sql(`UPDATE institution.InitiativeRevision SET StartsAtUtc=DATEADD(day,-1,SYSUTCDATETIME())
    WHERE Id=(SELECT CurrentRevisionId FROM institution.Initiative WHERE PublicId='${f.initiative}');
    UPDATE session.Session SET StartsAtUtc=DATEADD(minute,-20,SYSUTCDATETIME()),
    EndsAtUtc=DATEADD(second,${endSeconds},SYSUTCDATETIME()) WHERE PublicId='${id}'`);
}

test('Initiative attendance imports reviewed roster evidence only for the assigned Supervisor and matching online registrations', async () => {
  const f = await workFixture('attendance-import');
  const report = await attendanceFixture(f,'Review provider report',['InPerson','Online']);
  const evidenceId = createHash('sha256').update('controlled report').digest('hex');
  const submit = (account,token,entries) => command(account,token,report.url+'/online-report',{evidenceId,entries});
  const entry = {registrationId:report.registrations[1].id,status:'Present'};
  await saved(await report.assign(true));
  assert.equal((await submit(f.supervisor,f.superToken,[entry])).status,409);
  await setAttendanceWindow(f,report.id,-20);
  assert.equal((await submit(f.rep,f.repToken,[entry])).status,404);
  assert.equal((await submit(f.supervisor,f.superToken,[entry,entry])).status,400);
  assert.equal((await submit(f.supervisor,f.superToken,[entry,{...entry,registrationId:report.registrations[0].id}])).status,409);
  assert.equal((await attendanceOwn(report.id,f.peer))[0].status,'NotRecorded');
  assert.equal((await saved(await submit(f.supervisor,f.superToken,[entry]))).recorded,1);
  assert.equal((await submit(f.supervisor,f.superToken,[entry])).status,409);
  const attendance = (await attendanceOwn(report.id,f.peer))[0];
  assert.equal(attendance.status,'Present');
  assert.equal(attendance.method,'OnlineRoster');
  assert.equal((await attendanceOwn(report.id,f.student))[0].status,'NotRecorded');
});

test('Initiative attendance secures QR and typed check-in and keeps factual attendance and excuse decisions separate', async () => {
  const f = await workFixture('attendance-sql');
  const qr = await attendanceFixture(f,'Mixed attendance',['InPerson','Online']);
  const typed = await attendanceFixture(f,'Typed check-in',['InPerson','InPerson'],10);
  const expiring = await attendanceFixture(f,'Expiring pass',['InPerson'],11);
  const checkIn = (item,credential,account=f.supervisor,token=f.superToken) => command(account,token,item.url+'/check-in',{credential});
  const record = (item,index,body) => command(f.supervisor,f.superToken,item.url+'/registrations/'+item.registrations[index].id+'/record',body);
  const pass = (item,account=f.student,token=f.studentToken) => command(account,token,item.url+'/pass',{});
  const confirm = (session,item,step,account,token,body) => command(account,token,session.url+'/excuses/'+item.id+'/'+step,body);
  const staff = (item,role='Supervisor',account=f.supervisor) => account.request(attendanceStaff(f,role,item.id)).then(saved);
  const factual = async (item,index=0) => (await staff(item)).roster.find(row=>row.registrationId===item.registrations[index].id);
  const baseCounts = await staff(qr);
  assert.equal(baseCounts.summary.needsSupervisor,true);
  assert.equal(baseCounts.summary.notRecorded,2);
  assert.equal(baseCounts.summary.absent,0);
  assert.equal((await attendanceOwn(qr.id,f.student))[0].status,'NotRecorded');
  assert.equal((await pass(qr)).status,409,'publication does not supply an open check-in window');
  await setAttendanceWindow(f,qr.id);
  await setAttendanceWindow(f,typed.id);
  assert.equal((await pass(qr)).status,409,'a session without a duty cannot issue a pass');
  assert.equal((await checkIn(qr,'DS-TEST')).status,403);
  assert.equal((await command(f.supervisor,f.superToken,qr.url+'/duty/'+qr.appointment,{active:true},'PUT')).status,404);
  assert.equal((await command(f.other,f.otherToken,qr.url+'/duty/'+qr.appointment,{active:true},'PUT')).status,404);
  await saved(await qr.assign(true));
  await saved(await typed.assign(true));
  await saved(await expiring.assign(true));
  assert.equal((await pass(qr,f.peer,f.peerToken)).status,404,'an online registrant has no in-person pass');
  const first = await saved(await pass(qr));
  const signed = await saved(await pass(qr));
  assert.match(signed.qrPayload,/^DSQR2\./);
  assert.notEqual(signed.code,first.code);
  assert.equal((await checkIn(qr,first.qrPayload)).status,409);
  assert.equal((await checkIn(typed,signed.qrPayload)).status,409);
  assert.equal((await checkIn(typed,signed.code)).status,409);
  assert.equal((await checkIn(qr,'plain-participant-id')).status,400);
  const separator = signed.qrPayload.indexOf('.')+1;
  const malformed = signed.qrPayload.slice(0,separator)+(signed.qrPayload[separator]==='A' ? 'B' : 'A')+signed.qrPayload.slice(separator+1);
  assert.equal((await checkIn(qr,malformed)).status,409);
  assert.equal((await checkIn(qr,signed.code,f.coach,f.coachToken)).status,404);
  assert.equal((await checkIn(qr,signed.code,f.rep,f.repToken)).status,404);
  assert.equal((await f.supervisor.request(qr.url+'/check-in',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({credential:signed.code})})).status,400);
  const simultaneous = await Promise.all([checkIn(qr,signed.qrPayload),checkIn(qr,signed.code)]);
  assert.deepEqual(simultaneous.map(response=>response.status).sort(),[200,409]);
  assert.equal((await checkIn(qr,signed.qrPayload)).status,409);
  const confirmed = await factual(qr);
  assert.equal(confirmed.status,'Late');
  assert.ok(['QrScan','BookingCode'].includes(confirmed.method));
  assert.equal(confirmed.history.length,1);
  const printed = await saved(await pass(typed));
  await saved(await checkIn(typed,printed.code.toLowerCase().replaceAll('-',' ')));
  assert.equal((await factual(typed)).method,'BookingCode');

  await setAttendanceWindow(f,expiring.id,5);
  const exp = await saved(await pass(expiring));
  await setAttendanceWindow(f,expiring.id,1800);
  await delay(Math.max(0,new Date(exp.expiresAtUtc).getTime()-Date.now()+100));
  const expiredQr = await checkIn(expiring,exp.qrPayload), expiredCode = await checkIn(expiring,exp.code);
  assert.equal(expiredQr.status,409);
  assert.match(await expiredQr.text(),/expired/i);
  assert.equal(expiredCode.status,409);
  assert.match(await expiredCode.text(),/expired/i);
  assert.equal((await factual(expiring)).status,'NotRecorded');

  assert.equal((await record(qr,0,{status:'Late',method:'Online'})).status,409);
  assert.equal((await record(typed,1,{status:'Present',method:'Online'})).status,400);
  assert.equal((await record(typed,1,{status:'Present',method:'Manual',reason:' '})).status,400);
  assert.equal((await record(typed,1,{status:'Absent',method:'Manual',reason:'Unseen so far'})).status,409);
  const online = await saved(await record(qr,1,{status:'Present',method:'Online'}));
  assert.equal((await factual(qr,1)).method,'OnlineRoster');
  assert.equal((await record(qr,1,{status:'NotRecorded',method:'Correct',reason:'Roster ambiguous',version:'stale'})).status,409);
  await saved(await record(qr,1,{status:'NotRecorded',method:'Correct',reason:'Roster ambiguous',version:online.version}));
  const corrected = await factual(qr,1);
  assert.deepEqual([corrected.status,corrected.history[0].beforeStatus,corrected.history[0].reason],
    ['NotRecorded','Present','Roster ambiguous']);
  assert.equal(corrected.history[0].actor,f.names[3]);
  assert.deepEqual((await readGarden(f.peer)).rabbits,[]);
  await setAttendanceWindow(f,typed.id,-30);
  await saved(await record(typed,1,{status:'Absent',method:'Manual',reason:'On-site supervisor confirmed the absence'}));
  assert.equal((await factual(typed,1)).status,'Absent');
  assert.equal((await factual(typed,1)).history[0].reason,'On-site supervisor confirmed the absence');
  const excuseRequest = {registrationId:typed.registrations[1].id,reason:'I missed the workshop because of a family obligation.'};
  assert.equal((await command(f.peer,f.peerToken,typed.url+'/excuse',{...excuseRequest,fileId:1234})).status,400);
  assert.equal((await command(f.student,f.studentToken,typed.url+'/excuse',excuseRequest)).status,404);
  assert.equal((await command(f.student,f.studentToken,typed.url+'/excuse',{...excuseRequest,registrationId:typed.registrations[0].id})).status,409);
  const excuse = await saved(await command(f.peer,f.peerToken,typed.url+'/excuse',excuseRequest));
  assert.equal((await saved(await command(f.peer,f.peerToken,typed.url+'/excuse',excuseRequest))).id,excuse.id);
  const getExcuses = (account,role) => account.request(attendanceStaff(f,role,'excuses'));
  assert.equal((await getExcuses(f.other,'Representative')).status,404);
  assert.equal((await getExcuses(f.coach,'Supervisor')).status,404);
  assert.equal((await attendanceOwn(typed.id,f.student))[0].excuse,null);
  const accept = {decision:'Accepted',reason:'Confirmed supporting details.',version:excuse.version};
  assert.equal((await confirm(typed,excuse,'decide',f.rep,f.repToken,accept)).status,409);
  const recommended = await saved(await confirm(typed,excuse,'recommend',f.supervisor,f.superToken,
    {decision:'Accept',reason:'Restricted recommendation note.',version:excuse.version}));
  assert.equal(recommended.status,'Recommended');
  accept.version = recommended.version;
  assert.equal((await confirm(typed,excuse,'decide',f.supervisor,f.superToken,accept)).status,404);
  assert.equal((await confirm(typed,excuse,'decide',f.other,f.otherToken,accept)).status,404);
  assert.equal((await confirm(typed,excuse,'decide',f.peer,f.peerToken,accept)).status,404);
  assert.equal((await saved(await confirm(typed,excuse,'decide',f.rep,f.repToken,accept))).status,'Accepted');
  const attendanceNotices = (await inbox(f.peer)).items;
  assert.ok(attendanceNotices.some(row=>row.title==='Attendance recorded'));
  assert.ok(attendanceNotices.some(row=>row.title==='Excuse recommendation recorded'));
  const decidedNotice = attendanceNotices.find(row=>row.title==='Excuse decision recorded');
  assert.match((await noticeDetail(f.peer,decidedNotice.id)).link,new RegExp(`session=${typed.id}#my-registrations$`));
  assert.doesNotMatch(JSON.stringify(attendanceNotices),/Restricted recommendation note|family obligation|supporting details/i);
  const freshLogin = session();
  await freshLogin.signIn(f.names[5],false);
  const [own] = await attendanceOwn(typed.id,freshLogin);
  assert.deepEqual([own.status,own.excuse.status,own.excuse.decisionReason],['Absent','Accepted',accept.reason]);
  assert.equal(JSON.stringify(own).includes('Restricted recommendation note.'),false);
  assert.equal((await saved(await getExcuses(f.rep,'Representative')))[0].decisionMaker,f.names[0]);
  assert.equal((await staff(typed,'Representative',f.rep)).summary.excused,1);
  assert.deepEqual((await readGarden(f.peer)).rabbits,[]);
  assert.equal((await readGarden(f.student)).rabbits.length,2,'two verified sessions earn two existing Personal Garden effects');
  assert.equal((await initiativeGarden(f.student,f.initiative,'Student')).contributionCount,0);
  assert.equal(await sql(`SELECT COUNT(*) FROM session.Completion c JOIN institution.InitiativeApplication a
    ON c.ApplicationId=a.Id JOIN institution.Initiative i ON a.InitiativeId=i.Id WHERE i.PublicId='${f.initiative}'`),'0');
  const remaining = await saved(await pass(expiring));
  await saved(await command(f.rep,f.repToken,staffOwned(f.initiative,qr.appointment,'revoke'),{reason:'End of role'}));
  assert.equal((await checkIn(expiring,remaining.code)).status,404);
  assert.equal((await f.supervisor.request(attendanceStaff(f,'Supervisor',qr.id))).status,404);
  assert.equal((await attendanceOwn(qr.id,f.student))[0].status,'Late');
});

test('Initiative attendance and excuses synchronize across authenticated Student, Explore, Supervisor and Institution browsers', async () => {
  const f = await workFixture('attendance-browser');
  await finishSetup(f.student);
  const open = await attendanceFixture(f,'Browser check-in session',['InPerson']);
  const past = await attendanceFixture(f,'Browser absence session',['InPerson'],10);
  await setAttendanceWindow(f,open.id);
  await setAttendanceWindow(f,past.id,-90);
  const browser = await chromium.launch({headless:true});
  const workspace = origin+'/workspaces?partner=live#/';
  const scope = '?initiative='+f.initiative;
  const repScope = scope+'&institution='+f.north;
  const issues = [];
  try {
    async function page(account,width=1220) {
      const context = await browser.newContext({viewport:{width,height:860},reducedMotion:'reduce'});
      await context.addCookies([{name:'DeepSproutAuth',value:account.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror',error=>issues.push(error.message));
      return page;
    }
    const representative = await page(f.rep), supervisor = await page(f.supervisor);
    const student = await page(f.student,390), individual = await page(f.student);
    for (const session of [open,past]) {
      await representative.goto(workspace+'organization/attendance/'+session.id+repScope);
      await representative.getByRole('heading',{name:'Needs Supervisor'}).waitFor();
      await representative.getByRole('button',{name:'Assign duty'}).click();
      await representative.getByRole('button',{name:'Remove duty'}).waitFor();
    }
    await student.goto(workspace+'student/sessions/'+open.id+scope);
    const studentPass = student.waitForResponse(response=>response.url().endsWith(open.url+'/pass') && response.request().method()==='POST');
    await student.getByRole('button',{name:'Show check-in pass'}).click();
    const credential = await (await studentPass).json();
    await student.locator('[aria-label="Check-in QR pass"] svg').waitFor();
    assert.equal(await student.locator('[data-typed-attendance-code]').textContent(),credential.code);
    await supervisor.goto(workspace+'supervisor/attendance/'+open.id+scope);
    const staffRow = supervisor.getByRole('row').filter({hasText:f.names[4]});
    await staffRow.getByText('Not Recorded',{exact:true}).waitFor();
    await supervisor.getByRole('button',{name:'Validate QR or code'}).click();
    const checkIn = supervisor.getByRole('dialog');
    await checkIn.getByLabel('QR pass or typed code').fill(credential.qrPayload);
    await checkIn.getByRole('button',{name:'Confirm check-in'}).click();
    await staffRow.getByText('Late',{exact:true}).waitFor();
    await staffRow.getByText('QR check-in',{exact:true}).waitFor();
    await student.reload();
    await student.locator('[data-factual-attendance]').filter({hasText:/^Late$/}).waitFor();

    await supervisor.goto(workspace+'supervisor/attendance/'+past.id+scope);
    await supervisor.getByRole('button',{name:'Record manually'}).click();
    const manual = supervisor.getByRole('dialog');
    await chooseOption(manual.locator('select[name=status]'),'Absent');
    await manual.getByLabel('Reason').fill('Supervisor confirmed the participant did not attend.');
    await manual.getByRole('button',{name:'Save attendance'}).click();
    await staffRow.getByText('Absent',{exact:true}).waitFor();
    await individual.goto(origin+explorePage+'#session='+past.id);
    const sheet = individual.locator('#ex-sheet');
    await sheet.locator('[data-factual-attendance]').filter({hasText:/^Absent$/}).waitFor();
    await sheet.getByLabel('Reason for absence').fill('A family obligation prevented attendance.');
    await sheet.getByRole('button',{name:'Submit excuse'}).click();
    await sheet.getByText('Excuse: Submitted',{exact:true}).waitFor();
    await supervisor.locator('main').getByRole('link',{name:'Excuses',exact:true}).click();
    await supervisor.getByRole('button',{name:'Recommend',exact:true}).click();
    const recommend = supervisor.getByRole('dialog');
    await chooseOption(recommend.locator('select[name=decision]'),'Accept');
    await recommend.getByLabel('Supervisor note').fill('Restricted recommendation.');
    await recommend.getByRole('button',{name:'Send recommendation'}).click();
    await supervisor.getByText('Recommended',{exact:true}).waitFor();
    await representative.goto(workspace+'organization/excuses'+repScope);
    await representative.getByRole('button',{name:'Accept excuse',exact:true}).click();
    const decision = representative.getByRole('dialog');
    await decision.getByLabel('Decision reason').fill('The reason meets the Institution’s criteria.');
    await decision.getByRole('button',{name:'Save final decision'}).click();
    await representative.getByText('Excused Absence',{exact:true}).waitFor();
    await individual.reload();
    await sheet.getByText('Factual attendance: Absent',{exact:true}).waitFor();
    await sheet.locator('[data-factual-attendance]').filter({hasText:/^Excused Absence$/}).waitFor();
    assert.equal(await sheet.getByText('Restricted recommendation.').count(),0);
    await student.goto(workspace+'student/progress'+scope);
    await student.getByText('Excused Absence',{exact:true}).waitFor();
    await representative.goto(workspace+'organization/reports'+repScope);
    await representative.getByRole('heading',{name:'Session attendance and excuses'}).waitFor();
    await representative.getByRole('row').filter({hasText:'Browser absence session'}).getByRole('link').waitFor();
    assert.deepEqual(issues,[]);
  } finally { await browser.close(); }
});
const guidanceApi = '/api/guidance';

test('Guidance reads eligible SQL actions across six-question setup, practice, review and routine', async () => {
  const owner = session();
  await owner.signIn('guidance-lifecycle');
  const read = async () => {
    const response = await owner.request(guidanceApi);
    assert.match(response.headers.get('cache-control'),/no-store/);
    const result = await saved(response);
    assert.equal(result.wordingSource,'Rule-based guidance');
    assert.deepEqual(Object.keys(result).sort(),['emptyMessage','nextAction','wordingSource']);
    if(result.nextAction)assert.deepEqual(Object.keys(result.nextAction).sort(),['href','label','reason','source','title','type']);
    assert.doesNotMatch(JSON.stringify(result),/ai.generated|recovery percentage|historical assessment|screen time/i);
    assert.ok(!JSON.stringify(result).includes('/api/lab'));
    return result.nextAction;
  };
  const counts = () => sql(`SELECT COUNT(c.Id),COUNT(a.Id) FROM iam.Person p
    LEFT JOIN recovery.RecoveryCycle c ON c.PersonId=p.Id LEFT JOIN recovery.ScheduledAction a ON a.CycleId=c.Id
    WHERE p.NormalizedEmail=N'GUIDANCE-LIFECYCLE@EXAMPLE.TEST'`);
  assert.equal((await read()).type,'QuickSetup');
  assert.match((await read()).reason,/incomplete/);
  assert.match(await counts(),/^0\s+0$/);
  await owner.read();
  for(const [question,answer] of Object.entries(answers)){
    await saved(await owner.save(question,answer,question==='dailyMinutes'));
    if(question!=='dailyMinutes')assert.equal((await read()).type,'QuickSetup');
  }
  const story = await read();
  assert.equal(story.type,'HeroReels');
  assert.equal(story.href,'/hero-reels?flow=onboarding');
  await saved(await owner.write('home'));
  const proposal = await read();
  assert.equal(proposal.type,'PlanPreview');
  assert.match(proposal.reason,/only when you activate/);
  assert.match(await counts(),/^0\s+0$/);

  const preview = await saved(await owner.request(recovery));
  const edit = await saved(await writePlan(owner,preview,{...preview.plan.preferences,activityTypes:['depth'],practiceDays:[0,2],
    routine:{title:'Private guidance fixture routine',minutes:5,days:[0]}}));
  const active = await saved(await writePlan(owner,{...edit,requestToken:preview.requestToken}));
  const today = active.actions.find(action=>action.kind==='Practice'&&action.date===active.today);
  const initialSchedule = await counts();
  const scheduled = await read();
  assert.equal(scheduled.type,'ScheduledPractice');
  assert.match(scheduled.reason,/scheduled for today/);
  assert.equal(new URL(scheduled.href,origin).searchParams.get('practice'),today.activityCode);
  const start = '/api/activities/depth/'+today.id.replace('sql-action-','')+'/attempt';
  const started = await saved(await command(owner,preview.requestToken,start));
  const resumed = await read();
  assert.equal(resumed.type,'ResumePractice');
  assert.equal(resumed.href,scheduled.href);
  assert.match(resumed.source,/saved practice attempt/);
  assert.match(resumed.reason,/unfinished attempt/);

  const persisted = await saved(await command(owner,preview.requestToken,start+'/submit',{answers:[0,1,2,0]}));
  assert.equal(persisted.attemptId,started.attemptId);
  const routine = await read();
  assert.equal(routine.type,'OfflineRoutine');
  assert.match(routine.href,/#offline-routine$/);
  assert.match(routine.reason,/self-reported/);
  assert.doesNotMatch(JSON.stringify(routine),/Private guidance fixture routine/);
  const gardenBefore = await saved(await owner.request('/api/personal-garden'));
  assert.deepEqual((await saved(await owner.request(start))).result,persisted.result);
  assert.deepEqual(await saved(await owner.request('/api/personal-garden')),gardenBefore);
  assert.equal(await counts(),initialSchedule);

  await shiftRecoveryCycle(active.cycleId,5);
  const review = await read();
  assert.equal(review.type,'WeeklyReview');
  assert.match(review.href,/weekly-review\?week=1$/);
  assert.match(review.reason,/open review window/);
  assert.equal(await counts(),initialSchedule);
  assert.equal(await sql(`SELECT COUNT(*) FROM recovery.WeeklyReview w JOIN recovery.RecoveryCycle c ON w.CycleId=c.Id
    WHERE c.PublicId='${active.cycleId}'`),'0');
});

test('Guidance is private and rejects writes even when external wording is requested in configuration', async () => {
  const owner = session(), other = session(), staff = session();
  await owner.signIn('guidance-private');
  await other.signIn('guidance-other');
  await staff.signIn('guidance-staff');
  await sqlAdmin('guidance-staff');
  await sql("UPDATE iam.Person SET IndividualEnabledAtUtc=NULL WHERE NormalizedEmail=N'GUIDANCE-STAFF@EXAMPLE.TEST'");
  assert.equal((await session().request(guidanceApi)).status,401);
  assert.equal((await staff.request(guidanceApi)).status,403);
  const active = await activateFor(owner,['depth']);
  const state = await saved(await owner.request(guidanceApi));
  const otherState = await saved(await other.request(guidanceApi+'?personId='+active.cycleId+'&context=untrusted'));
  assert.equal(otherState.nextAction.type,'QuickSetup');
  assert.notDeepEqual(state.nextAction,otherState.nextAction);
  assert.equal((await other.request(guidanceApi+'/'+active.cycleId)).status,404);
  const {requestToken} = await owner.read();
  const rejected = await command(owner,requestToken,guidanceApi,{action:'grant-reward',score:100,context:{plan:'untrusted'}});
  assert.equal(rejected.status,405);

  const url = await testOrigin(), approvalGateHost = startTestHost(url,false,true);
  approvalGateHost.stdout.resume();
  approvalGateHost.stderr.resume();
  try {
    let response;
    for(let i=0;i<60&&!response;i++){
      response = await fetch(url+guidanceApi,{headers:{Cookie:owner.cookieHeader()}}).catch(()=>null);
      if(!response)await delay(250);
    }
    assert.ok(response,'The host must start with the unapproved setting and no provider configured.');
    assert.deepEqual(await saved(response),state);
  } finally {
    if(approvalGateHost.exitCode===null && approvalGateHost.signalCode===null){
      const exited = once(approvalGateHost,'exit');
      approvalGateHost.kill();
      await exited;
    }
  }
  await sql("UPDATE iam.Person SET Status='Suspended' WHERE NormalizedEmail=N'GUIDANCE-PRIVATE@EXAMPLE.TEST'");
  assert.equal((await owner.request(guidanceApi)).status,401);
});

test('Guidance renders the rule-based source and destination in authenticated Home', async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({viewport:{width:390,height:844}});
    await registerBrowser(context,'Guidance Browser','guidance-browser@example.test');
    await activateBrowser(context,'depth');
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(origin+'/');
    const home = page.locator('#week-next');
    await home.getByText('Rule-based guidance',{exact:true}).waitFor();
    await home.getByText('Recovery Plan',{exact:true}).waitFor();
    const action = home.getByRole('link',{name:'Open scheduled practice'});
    const href = await action.getAttribute('href');
    await action.click();
    await page.locator('#session-dialog').waitFor();
    assert.ok(page.url().endsWith(href));
    assert.equal(await home.getByText(/AI.generated|retired Lab|Shield/i).count(),0);
  } finally { await browser.close(); }
});

test('Gemini guidance requires confirmation and preserves the authorized action on success and fallback', async () => {
  const browser = await chromium.launch({headless:true});
  const url = await testOrigin();
  let geminiHost, output = '';
  try {
    const context = await browser.newContext({viewport:{width:390,height:844}});
    await registerBrowser(context,'Gemini Adult Demo','gemini-guidance-browser@example.test');
    const active = await activateBrowser(context,'depth');
    const initialSetup = await (await context.request.get(origin+setup)).json();
    const beforeGarden = await (await context.request.get(origin+'/api/personal-garden')).json();
    const other = session(), staff = session();
    await other.signIn('gemini-guidance-other');
    await staff.signIn('gemini-guidance-staff');
    await sqlAdmin('gemini-guidance-staff');
    await sql("UPDATE iam.Person SET IndividualEnabledAtUtc=NULL WHERE NormalizedEmail=N'GEMINI-GUIDANCE-STAFF@EXAMPLE.TEST'");
    const otherSetup = await other.read();

    const fixture = process.env.DEEPSPROUT_TEST_GEMINI_DLL ||
      join(root,'tests','DeepSprout.GeminiVerification','bin','Debug','net10.0','DeepSprout.GeminiVerification.dll');
    geminiHost = spawn('dotnet',[fixture,'serve','--urls',url],{cwd:web,windowsHide:true,env:{
      ...process.env, ASPNETCORE_ENVIRONMENT:'Development', DOTNET_ENVIRONMENT:'Development',
      ASPNETCORE_APPLICATIONNAME:'DeepSprout.Web', ASPNETCORE_HOSTINGSTARTUPASSEMBLIES:'DeepSprout.GeminiVerification',
      ConnectionStrings__DeepSprout:connection, DataProtection__KeyDirectory:keys,
      Jwt__Issuer:'OnboardingIntegration', Jwt__Audience:'OnboardingIntegration', Jwt__SigningKey:signingKey,
      Shield__DisposableVerification:'false', Guidance__ExternalWordingEnabled:'true',
      Gemini__ApiKey:'fixture-key', Gemini__DemoSubject:initialSetup.subject.replace('server-','')
    }});
    for(const stream of [geminiHost.stdout,geminiHost.stderr])stream.on('data',chunk=>{ output += chunk; });
    let ready;
    for(let i=0;i<60&&!ready;i++){
      ready = await fetch(url+guidanceApi).catch(()=>null);
      if(!ready)await delay(250);
    }
    assert.equal(ready?.status,401,'Fixture app must start with protected guidance.');
    const endpoint=url+guidanceApi+'/gemini-explanation';
    const body=JSON.stringify({consent:true});
    assert.equal((await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body})).status,401);
    assert.equal((await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',Cookie:staff.cookieHeader()},body})).status,403);
    const deniedDemo = await fetch(endpoint,{method:'POST',headers:{
      'Content-Type':'application/json',Cookie:other.cookieHeader(),RequestVerificationToken:otherSetup.requestToken
    },body});
    const denied = await saved(deniedDemo);
    assert.equal(denied.wordingSource,'Rule-based guidance');
    assert.match(denied.message,/unavailable here/);
    const get = async path => (await context.request.get(url+path)).json();
    const consentHeaders = {RequestVerificationToken:(await get(setup)).requestToken};
    const original = await get(guidanceApi);
    assert.equal(original.geminiAvailable,true);
    assert.equal(original.wordingSource,'Rule-based guidance');
    assert.doesNotMatch(JSON.stringify(original),/fixture-key/);
    assert.equal((await context.request.post(endpoint,{data:{consent:true}})).status(),400);
    assert.equal((await context.request.post(endpoint,{headers:consentHeaders,data:{consent:false}})).status(),400);
    assert.equal((await context.request.post(endpoint,{headers:consentHeaders,data:{consent:true,prompt:'untrusted'}})).status(),400);

    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(url+'/');
    const home=page.locator('#week-next');
    await home.getByText('Rule-based guidance',{exact:true}).waitFor();
    const selectedLink = home.getByRole('link',{name:'Open scheduled practice'});
    assert.equal(await selectedLink.getAttribute('href'),original.nextAction.href);
    const open=home.getByRole('button',{name:'Explain with Gemini'});
    await open.click();
    await home.getByText(/Free-tier API content may be used/).waitFor();
    await home.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal((output.match(/Gemini fixture call \d+/g)||[]).length,0);
    await open.click();
    await home.getByRole('button',{name:'Send one request to Google Gemini'}).click();
    await home.getByText('Gemini-assisted explanation',{exact:true}).waitFor();
    await home.getByText('Your plan has a practice ready for today.',{exact:true}).waitFor();
    assert.equal(await selectedLink.getAttribute('href'),original.nextAction.href);
    assert.equal((output.match(/Gemini fixture call \d+/g)||[]).length,1);

    await page.goto(url+'/');
    const next=page.locator('#week-next');
    await next.getByText('Rule-based guidance',{exact:true}).waitFor();
    assert.equal((output.match(/Gemini fixture call \d+/g)||[]).length,1);
    await next.getByRole('button',{name:'Explain with Gemini'}).click();
    await next.getByRole('button',{name:'Send one request to Google Gemini'}).click();
    await next.getByText('Gemini did not return an available explanation. Rule-based guidance is shown.',{exact:true}).waitFor();
    assert.equal(await next.getByText('Untrusted',{exact:true}).count(),0);
    assert.equal(await next.getByRole('link',{name:/Open scheduled practice/}).getAttribute('href'),original.nextAction.href);

    const post = async () => (await context.request.post(endpoint,{headers:consentHeaders,data:{consent:true}})).json();
    const providerFailure = await post();
    assert.equal(providerFailure.wordingSource,'Rule-based guidance');
    assert.equal(providerFailure.explanation,original.nextAction.reason);
    assert.doesNotMatch(JSON.stringify(providerFailure),/fixture-key|untrusted/i);
    assert.match((await post()).message,/local Gemini request limit/);
    assert.equal((output.match(/Gemini fixture call \d+/g)||[]).length,3);
    const after = await get(recovery);
    assert.equal(after.status,active.status);
    assert.deepEqual(after.actions,active.actions);
    assert.deepEqual(after.reviews,active.reviews);
    assert.deepEqual(await get('/api/personal-garden'),beforeGarden);

    await page.goto(origin+'/');
    await next.getByText('Gemini is unavailable here. Rule-based guidance is available.',{exact:true}).waitFor();
    assert.equal(await next.getByRole('button',{name:'Explain with Gemini'}).count(),0);
  } finally {
    await browser.close();
    if(geminiHost?.exitCode===null&&geminiHost.signalCode===null){
      const exited=once(geminiHost,'exit');
      geminiHost.kill();
      await exited;
    }
  }
});

const shieldApi = '/api/shield';

test('Shield verification pairing binds a short-lived one-use challenge and hashed credential to the active Individual', async () => {
  const owner = session(), other = session(), staff = session();
  await owner.signIn('shield-pair-owner');
  await other.signIn('shield-pair-other');
  await staff.signIn('shield-pair-staff');
  await sqlAdmin('shield-pair-staff');
  await sql("UPDATE iam.Person SET IndividualEnabledAtUtc=NULL WHERE NormalizedEmail=N'SHIELD-PAIR-STAFF@EXAMPLE.TEST'");
  assert.equal((await session().request(shieldApi)).status,401);
  assert.equal((await staff.request(shieldApi+'/usage')).status,403);
  const state = await saved(await owner.request(shieldApi));
  const otherState = await saved(await other.request(shieldApi));
  const write = (path, data, method) => command(owner,state.requestToken,shieldApi+path,data,method);
  const installationId = randomUUID(), credential = randomBytes(32).toString('hex');
  const request = {installationId,verificationConsent:true};
  assert.equal((await command(owner,'',shieldApi+'/challenge',request)).status,400);
  assert.equal((await owner.request(shieldApi+'/challenge',{method:'POST',headers:{
    RequestVerificationToken:state.requestToken,'Content-Type':'application/json',Origin:'https://unrelated.example'
  },body:JSON.stringify(request)})).status,403);
  assert.equal((await write('/challenge',{...request,verificationConsent:false})).status,400);
  const expired = await saved(await write('/challenge',request));
  assert.match(expired.challenge,/^[a-f0-9]{64}$/);
  assert.ok(Date.parse(expired.expiresAtUtc) > Date.now());
  await sql(`UPDATE personal.IndividualProfile
    SET ShieldSettingsJson=JSON_MODIFY(ShieldSettingsJson,'$.verificationChallenge.ExpiresAtUtc','2000-01-01T00:00:00')
    WHERE PersonId=(SELECT Id FROM iam.Person WHERE NormalizedEmail=N'SHIELD-PAIR-OWNER@EXAMPLE.TEST')`);
  const pair = challenge => ({installationId,challenge,credential,extensionVersion:'0.2.0'});
  assert.equal((await write('/pair',pair(expired.challenge))).status,400);
  const {challenge} = await saved(await write('/challenge',request));
  assert.equal((await command(other,otherState.requestToken,shieldApi+'/pair',pair(challenge))).status,400);
  assert.equal((await write('/pair',{...pair(challenge),installationId:randomUUID()})).status,400);
  assert.equal((await write('/pair',pair('0'.repeat(64)))).status,400);
  const pairResults = await Promise.all([write('/pair',pair(challenge)),write('/pair',pair(challenge))]);
  assert.deepEqual(pairResults.map(response=>response.status).sort(),[200,400]);
  const stored = await sql(`SELECT p.NormalizedEmail, CONVERT(varchar(64),e.SyncKeyHash,2)
    FROM shield.ExtensionInstallation e JOIN iam.Person p ON e.PersonId = p.Id
    WHERE e.InstallationPublicId='${installationId}'`);
  assert.match(stored,/SHIELD-PAIR-OWNER@EXAMPLE.TEST/);
  assert.ok(stored.includes(createHash('sha256').update(Buffer.from(credential,'hex')).digest('hex').toUpperCase()));
  assert.doesNotMatch(JSON.stringify(await saved(await owner.request(shieldApi))),new RegExp(credential));
  assert.deepEqual((await saved(await other.request(shieldApi))).installations,[]);
  assert.equal((await command(other,otherState.requestToken,shieldApi+'/installations/'+installationId,null,'DELETE')).status,404);
  assert.equal((await write('/installations/'+installationId,null,'DELETE')).status,200);
  assert.equal((await write('/installations/'+installationId,null,'DELETE')).status,200);
  assert.deepEqual((await saved(await owner.request(shieldApi))).installations,[]);
  assert.equal((await write('/sync',{installationId,credential})).status,403);
  const nextChallenge = await saved(await write('/challenge',request));
  assert.equal((await write('/pair',pair(nextChallenge.challenge))).status,409);
});

test('Shield verification persists bounded usage once, retains settings after sign-in, and keeps evidence private', async () => {
  const owner = session(), other = session();
  await owner.signIn('shield-evidence-owner');
  await other.signIn('shield-evidence-other');
  const state = await saved(await owner.request(shieldApi));
  const otherState = await saved(await other.request(shieldApi));
  const write = (path,data,method) => command(owner,state.requestToken,shieldApi+path,data,method);
  const installationId = randomUUID(), credential = randomBytes(32).toString('hex');
  const {challenge} = await saved(await write('/challenge',{installationId,verificationConsent:true}));
  await saved(await write('/pair',{installationId,credential,challenge,extensionVersion:'0.1.0'}));
  const settings = {sites:['instagram.com','youtube.com'],thresholdSeconds:900,enabled:true};
  assert.equal((await write('/settings',{...settings,thresholdSeconds:14401},'PUT')).status,400);
  assert.equal((await write('/settings',settings,'PUT')).status,200);
  const newSession = session();
  await newSession.signIn('shield-evidence-owner',false);
  assert.deepEqual((await saved(await newSession.request(shieldApi))).settings,settings);
  const batch = {installationId,credential,sequence:1,localDate:new Date().toISOString().slice(0,10),timeZone:'UTC',
    sites:settings.sites,siteSeconds:{'youtube.com':1},coverageSeconds:1};
  assert.deepEqual((await saved(await owner.request(shieldApi+'/usage'))).observations,[]);
  for (const patch of [{timeZone:'Invalid/Zone'},{localDate:'2999-01-01'},{localDate:'2000-01-01'},
    {sequence:0},{siteSeconds:{'youtube.com/path':1}},{siteSeconds:{'youtube.com':-1}},
    {siteSeconds:{'youtube.com':86401},coverageSeconds:86401},{coverageSeconds:2},{sites:['youtube.com','youtube.com']}]) {
    const rejected = await write('/sync',{...batch,...patch});
    assert.equal(rejected.status,400,JSON.stringify(patch));
    assert.doesNotMatch(await rejected.text(),/acknowledged/);
  }
  assert.equal((await write('/sync',{...batch,credential:'a'.repeat(64)})).status,403);
  assert.equal((await write('/sync',{...batch,installationId:randomUUID()})).status,403);
  assert.equal((await command(other,otherState.requestToken,shieldApi+'/sync',batch)).status,403);
  assert.equal((await write('/sync',{...batch,sequence:2})).status,409);
  const accepted = await Promise.all([write('/sync',batch),write('/sync',batch)]);
  for(const response of accepted) assert.deepEqual(await saved(response),{acknowledged:1});
  const rowCount = () => sql(`SELECT COUNT(*) FROM shield.BrowserUsagePeriod u JOIN shield.ExtensionInstallation e
    ON u.InstallationId=e.Id WHERE e.InstallationPublicId='${installationId}'`);
  assert.equal(await rowCount(),'1');
  assert.equal((await write('/sync',{...batch,sequence:1,sites:['youtube.com']})).status,409);
  assert.deepEqual(await saved(await write('/sync',{...batch,sequence:2})),{acknowledged:2});
  assert.equal(await rowCount(),'2');
  assert.deepEqual((await saved(await other.request(shieldApi+'/usage'))).observations,[]);
  const result = await saved(await newSession.request(shieldApi+'/usage'));
  assert.equal(result.observations.length,2);
  assert.deepEqual(result.observations[0],{localDate:batch.localDate,timeZone:'UTC',sites:settings.sites,observedSeconds:1,coverageSeconds:1});
  assert.equal(await sql(`SELECT COUNT(*) FROM shield.ProtectionSession s JOIN shield.ExtensionInstallation e
    ON s.InstallationId=e.Id WHERE e.InstallationPublicId='${installationId}'`),'0');
  // A legacy row with a mismatched owner can satisfy the separate V5 foreign keys.
  // It stays private and forces a real unique-key failure if its sequence collides.
  await sql(`INSERT shield.BrowserUsagePeriod(PersonId,InstallationId,LocalDate,TimeZoneId,ObservedSeconds,CoverageSeconds,SequenceNo,ReceivedAtUtc)
    SELECT p.Id,e.Id,'${batch.localDate}','UTC',1,1,3,SYSUTCDATETIME()
    FROM iam.Person p CROSS JOIN shield.ExtensionInstallation e
    WHERE p.NormalizedEmail=N'SHIELD-EVIDENCE-OTHER@EXAMPLE.TEST' AND e.InstallationPublicId='${installationId}'`);
  const failedSave = await write('/sync',{...batch,sequence:3});
  assert.equal(failedSave.status,503);
  assert.doesNotMatch(await failedSave.text(),/acknowledged|unique|credential/i);
  assert.equal((await saved(await owner.request(shieldApi+'/usage'))).observations.length,2);
  assert.deepEqual((await saved(await other.request(shieldApi+'/usage'))).observations,[]);
  await sql("UPDATE iam.Person SET Status='Suspended' WHERE NormalizedEmail=N'SHIELD-EVIDENCE-OWNER@EXAMPLE.TEST'");
  assert.equal((await write('/sync',{...batch,sequence:3})).status,401);
  assert.equal(await rowCount(),'3');
});

test('Shield verification privacy gate disables server collection by default', async () => {
  const account = session();
  await account.signIn('shield-policy-default');
  const state = await saved(await account.request(shieldApi));
  const url = await testOrigin();
  const privacyHost = startTestHost(url);
  privacyHost.stdout.resume();
  privacyHost.stderr.resume();
  try {
    let response;
    const cookie = account.cookieHeader();
    for(let i=0;i<60&&!response;i++){
      response = await fetch(url+shieldApi,{headers:{Cookie:cookie}}).catch(()=>null);
      if(!response)await delay(250);
    }
    assert.ok(response,'The default-policy host must respond.');
    assert.deepEqual(await saved(response),{verificationEnabled:false});
    assert.deepEqual(await saved(await fetch(url+shieldApi+'/usage',{headers:{Cookie:cookie}})),{verificationEnabled:false});
    const command = await fetch(url+shieldApi+'/challenge',{method:'POST',headers:{
      Cookie:cookie,RequestVerificationToken:state.requestToken,'Content-Type':'application/json'
    },body:JSON.stringify({installationId:randomUUID(),verificationConsent:true})});
    assert.equal(command.status,503);
  } finally {
    if(privacyHost.exitCode===null && privacyHost.signalCode===null){
      const exited = once(privacyHost,'exit');
      privacyHost.kill();
      await exited;
    }
  }
});

test('Shield native Chrome pairs a real Individual, enforces protection, and retries server sync', {timeout:90000}, async t => {
  const profile = await mkdtemp(join(tmpdir(),'DeepSproutShieldChrome-'));
  const extension = join(root,'extensions','digital-shield');
  const loopback = 'http://127.0.0.1:8897';
  let refuseSync = false, refused = 0, context, fixture;
  const proxy = createHttpServer((req,res) => {
    if (refuseSync && req.method === 'POST' && req.url === shieldApi+'/sync') {
      refused++;
      req.resume();
      res.writeHead(503).end();
      return;
    }
    const upstream = httpRequest(origin+req.url,{method:req.method,headers:req.headers},incoming=>{
      res.writeHead(incoming.statusCode,incoming.headers);
      incoming.pipe(res);
    });
    upstream.on('error',()=>res.writeHead(502).end());
    req.pipe(upstream);
  });
  try {
    const key = join(profile,'fixture.key'), cert = join(profile,'fixture.crt');
    const openssl = process.env.OPENSSL_PATH || (process.platform === 'win32'
      ? join(process.env.ProgramFiles,'Git','usr','bin','openssl.exe') : 'openssl');
    await run(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,
      '-subj','/CN=localhost','-days','1']);
    fixture = createHttpsServer({key:await readFile(key),cert:await readFile(cert)},
      (_,res)=>res.writeHead(200,{'Content-Type':'text/html'}).end('<h1>Local Shield fixture</h1>'));
    await Promise.all([once(proxy.listen(8897,'127.0.0.1'),'listening'),once(fixture.listen(0,'127.0.0.1'),'listening')]);
    const site = domain => 'https://'+domain+':'+fixture.address().port+'/';
    context = await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,ignoreHTTPSErrors:true,
      args:[`--load-extension=${extension}`,`--disable-extensions-except=${extension}`,'--no-proxy-server',
        '--host-resolver-rules=MAP instagram.com 127.0.0.1, MAP youtube.com 127.0.0.1, MAP reddit.com 127.0.0.1']});
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await registerBrowser(context,'Native Shield Verification','shield-native@example.test');
    const cycle = await activateBrowser(context,'depth');
    const readGarden = async () => (await context.request.get(origin+'/api/personal-garden')).json();
    const gardenBefore = await readGarden();
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(loopback+'/member/shield');
    await page.locator('#shield-verification-consent').waitFor();
    await page.locator('#connection-state',{hasText:/^Extension detected$/}).waitFor();
    const popup = await context.newPage();
    await popup.goto(new URL('popup.html',worker.url()).href);
    await popup.locator('#code').click();
    await popup.waitForFunction(()=>document.querySelector('#pairing').value.length===32);
    await page.locator('#pairing-code').fill(await popup.locator('#pairing').inputValue());
    await page.locator('#shield-verification-consent').check();
    await page.locator('#connect-form button').click();
    await page.getByText('Verification installation paired.',{exact:true}).waitFor();
    await popup.close();
    const commandShield = (name,data) => page.evaluate(([name,data])=>window.DeepSproutShield.command(name,data),[name,data]);
    const rules = () => worker.evaluate(()=>chrome.declarativeNetRequest.getDynamicRules());
    const own = () => worker.evaluate(async()=>{
      const {shield} = await chrome.storage.local.get('shield');
      return shield.owners[shield.binding.personId];
    });
    const readUsage = async () => (await (await context.request.get(loopback+shieldApi+'/usage')).json()).observations;
    assert.deepEqual(await readUsage(),[]);
    await commandShield('protect',{domains:['reddit.com'],durationSeconds:45});
    await page.locator('#connection-state',{hasText:/^Protection active$/}).waitFor();
    const blocked = await context.newPage();
    await assert.rejects(()=>blocked.goto(site('reddit.com')),/ERR_BLOCKED_BY_CLIENT/);
    await blocked.close();
    await commandShield('reminder',{domains:['instagram.com','youtube.com'],thresholdSeconds:5,enabled:true});
    const sample = await context.newPage();
    refuseSync = true;
    await sample.goto(site('instagram.com'));
    async function focusSample() {
      await worker.evaluate(async()=>{
        const window = await chrome.windows.getLastFocused();
        await chrome.windows.update(window.id,{state:'normal',focused:true});
      });
      await sample.bringToFront();
    }
    await focusSample();
    const idle = await worker.evaluate(()=>chrome.idle.queryState(15));
    if (!process.env.DEEPSPROUT_NATIVE_SHIELD_IDLE) {
      // An unattended regression can reach the OS idle threshold at any time. Control only that input.
      // Chrome tab observation, the reminder, DNR and the extension bridge continue to run normally.
      t.diagnostic('Only the OS idle signal is controlled for this observation check. Initial native state: '+idle+'.');
      await worker.evaluate(()=>{chrome.idle.queryState = async ()=>'active';});
    } else {
      assert.equal(idle,'active','Native observation requires an active, unlocked workstation.');
      t.diagnostic('Observation used the actual Chrome idle signal.');
    }
    const first = Date.now() + 9000;
    while (((await own()).periods.at(-1)?.seconds['instagram.com']||0) < 1.5 && Date.now()<first) await delay(200);
    const firstSite = (await own()).periods.at(-1);
    assert.ok(firstSite?.seconds['instagram.com'] >= 1.5);
    assert.equal(firstSite.reminderState,'NotReached');
    await sample.goto(site('youtube.com'));
    await focusSample();
    const reminder = await context.waitForEvent('page',{predicate:tab=>tab.url().endsWith('reminder.html'),timeout:12000});
    await reminder.getByRole('button',{name:'Continue Anyway'}).click();
    await reminder.getByText(/Acknowledged for this local period/).waitFor();
    assert.equal((await own()).periods.at(-1).reminderState,'Acknowledged');
    assert.equal((await rules()).length,1);
    await sample.close();
    await page.bringToFront();
    await page.evaluate(()=>window.DeepSproutShield.refresh());
    await page.getByText(/Sync Pending · verification data/).waitFor();
    assert.ok(refused > 0);
    assert.ok((await own()).verification.pending);
    assert.deepEqual(await readUsage(),[]);
    refuseSync = false;
    await page.evaluate(()=>window.DeepSproutShield.refresh());
    await page.getByText('Verification connected.',{exact:true}).waitFor();
    const observations = await readUsage();
    assert.equal(observations.length,1);
    assert.deepEqual(observations[0].sites,['instagram.com','youtube.com']);
    assert.ok(observations[0].coverageSeconds > 0);
    const preferences = await (await context.request.get(loopback+shieldApi)).json();
    assert.deepEqual(preferences.settings,{sites:['instagram.com','youtube.com'],thresholdSeconds:5,enabled:true});
    assert.equal((await own()).verification.pending,null);
    await commandShield('stop',{reason:'Accepted test stop'});
    await page.waitForFunction(()=>window.DeepSproutShield.view().snapshot?.protection?.status==='Stopped');
    assert.deepEqual(await rules(),[]);
    await commandShield('protect',{domains:['reddit.com'],durationSeconds:5});
    await page.waitForFunction(()=>window.DeepSproutShield.view().snapshot?.protection?.status==='Active');
    let expiryStatus;
    for(let i=0;i<25&&expiryStatus!=='Expired';i++){
      expiryStatus = await page.evaluate(async()=>{
        await window.DeepSproutShield.refresh();
        return window.DeepSproutShield.view().snapshot?.protection?.status;
      });
      if(expiryStatus!=='Expired')await delay(400);
    }
    assert.equal(expiryStatus,'Expired');
    assert.deepEqual(await rules(),[]);
    await page.getByRole('button',{name:/Revoke verification installation/}).click();
    await page.getByText(/Verification installation revoked|Verification paused/).waitFor();
    const chromeSettings = await context.newPage();
    await chromeSettings.goto('chrome://extensions/');
    await chromeSettings.evaluate(extensionId=>chrome.developerPrivate.updateExtensionConfiguration({
      extensionId,hostAccess:chrome.developerPrivate.HostAccess.ON_CLICK
    }),new URL(worker.url()).hostname);
    await chromeSettings.close();
    assert.equal(await worker.evaluate(()=>chrome.permissions.contains({origins:['*://*.reddit.com/*']})),false);
    await commandShield('protect',{domains:['reddit.com'],durationSeconds:30});
    await page.locator('#connection-state',{hasText:/^Site access needed$/}).waitFor();
    assert.deepEqual(await rules(),[]);
    await page.goto(loopback+'/member/insights#usage');
    const evidence = page.locator('#shield-sql-evidence');
    await evidence.locator('summary').click();
    await evidence.getByText(/instagram.com, youtube.com.*eligible coverage/).first().waitFor();
    assert.equal(await page.getByText(/Lab Results/i).count(),0);
    const after = await (await context.request.get(origin+recovery)).json();
    assert.equal(after.cycleId,cycle.cycleId);
    assert.deepEqual(await readGarden(),gardenBefore);
    assert.equal(await sql(`SELECT COUNT(*) FROM shield.ProtectionSession s JOIN iam.Person p ON p.Id=s.PersonId
      WHERE p.NormalizedEmail=N'SHIELD-NATIVE@EXAMPLE.TEST'`),'0');
  } finally {
    await context?.close();
    for (const listener of [fixture,proxy]) if(listener?.listening) await new Promise(resolve=>listener.close(resolve));
    await rm(profile,{recursive:true,force:true,maxRetries:3});
  }
});

test('Lab retirement closes old HTTP routes for every identity and rejects old commands', async () => {
  const member = session(), staff = session();
  await member.signIn('retired-lab-member');
  await staff.signIn('retired-lab-staff');
  await sqlAdmin('retired-lab-staff');
  await sql("UPDATE iam.Person SET IndividualEnabledAtUtc=NULL WHERE NormalizedEmail=N'RETIRED-LAB-STAFF@EXAMPLE.TEST'");
  const attempt = randomUUID();
  for (const actor of [session(), member, staff]) {
    for (const path of ['/api/lab','/api/lab/attempts?assessment=digital-habits',`/api/lab/attempts/${attempt}`]) {
      const response = await actor.request(path);
      assert.equal(response.status,410,path);
      assert.match(response.headers.get('cache-control'), /no-store/);
      assert.deepEqual(Object.keys(await response.json()),['message']);
    }
    for (const path of ['/api/lab/attempts',...['save','pause','submit','interrupt','abandon'].map(action=>`/api/lab/attempts/${attempt}/${action}`)]) {
      const response = await actor.request(path,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'Baseline',assessment:'digital-habits',responses:{answers:[4]}})});
      assert.equal(response.status,410,path);
      assert.match((await response.json()).message,/retired/);
    }
  }
  for (const path of ['/lab.html','/src/pages/member/lab/lab.html','/src/pages/member/lab/assessment.html?test=depth-challenge']) {
    const redirect = await member.request(path);
    assert.equal(redirect.status,301,path);
    const response = await member.request(redirect.headers.get('location'));
    const html = await response.text();
    assert.equal(response.status,410,path);
    assert.match(html,/Go to Home/);
    assert.doesNotMatch(html,/assessment\.js|<form|assessment-data/);
  }
});

test('Lab retirement preserves all historical SQL fields and references through denied requests and Recovery activation', async () => {
  const name = 'retired-lab-history';
  const owner = session(), other = session();
  await owner.signIn(name);
  await other.signIn('retired-lab-other');
  const person = Number(await sql(`SELECT Id FROM iam.Person WHERE NormalizedEmail=UPPER('${name}@example.test')`));
  const baseline = randomUUID(), practice = randomUUID(), official = randomUUID(), unfinished = randomUUID();
  await sql(`
    DECLARE @created datetime2(3)='2026-10-10T12:00:00.123';
    INSERT lab.InstrumentVersion(InstrumentCode,VersionNo,Title,ContentRef,ContentJson,ProtocolVersion,ScoringVersion,ComparabilityGroup,Status,PublishedAtUtc,CreatedAtUtc)
    VALUES ('DigitalHabits',1,'Private historic survey','history-v1',(SELECT 8 AS items FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),
      'historic-protocol-1','historic-score-1','historic-group','Retired',@created,@created),
      ('DigitalHabits',2,'Private historic survey v2','history-v2',NULL,
      'historic-protocol-2','historic-score-2',NULL,'Published',@created,@created);
    DECLARE @v1 bigint=(SELECT Id FROM lab.InstrumentVersion WHERE InstrumentCode='DigitalHabits' AND VersionNo=1);
    DECLARE @v2 bigint=(SELECT Id FROM lab.InstrumentVersion WHERE InstrumentCode='DigitalHabits' AND VersionNo=2);
    DECLARE @responses nvarchar(max)=(SELECT 'private-response-sentinel' AS originalAnswer FOR JSON PATH);
    DECLARE @scores nvarchar(max)=(SELECT 17 AS value,'historical' AS metric FOR JSON PATH);
    INSERT lab.AssessmentAttempt(PublicId,PersonId,InstrumentVersionId,InstrumentCode,Kind,Status,StartedAtUtc,LastSavedAtUtc,
      FinishedAtUtc,ValidityCode,AccessibilityMode,IsLate,WindowKey,ScoringVersion,PrimaryScore,ScoresJson,ResponsesJson,CreatedAtUtc)
    VALUES ('${baseline}',${person},@v1,'DigitalHabits','Baseline','Valid',@created,@created,@created,'Valid','Keyboard',0,NULL,'historic-score-1',17,@scores,@responses,@created),
      ('${practice}',${person},@v2,'DigitalHabits','Practice','Invalid',@created,@created,@created,'Interrupted',NULL,0,NULL,'historic-score-2',NULL,NULL,@responses,@created),
      ('${official}',${person},@v1,'DigitalHabits','Official','Valid',@created,@created,@created,'Valid',NULL,1,'2026-W41','historic-score-1',17,@scores,@responses,@created),
      ('${unfinished}',${person},@v2,'DigitalHabits','Practice','Paused',@created,@created,NULL,NULL,NULL,0,NULL,'historic-score-2',NULL,NULL,@responses,@created);
    UPDATE personal.IndividualProfile SET LastAssessmentAttemptId=(SELECT Id FROM lab.AssessmentAttempt WHERE PublicId='${baseline}')
      WHERE PersonId=${person};
    INSERT ops.AuditEvent(ActorPersonId,ActorCapacity,ResourceKind,ResourceId,Action,AtUtc,CreatedAtUtc)
      SELECT ${person},'Individual','AssessmentAttempt',Id,'HistoricWrite',@created,@created
      FROM lab.AssessmentAttempt WHERE PublicId='${baseline}';`);
  const snapshot = () => sql(`
    SELECT CONCAT(
      (SELECT COUNT(*) FROM lab.InstrumentVersion), ':', (SELECT COUNT(*) FROM lab.AssessmentAttempt), ':',
      CONVERT(varchar(64),HASHBYTES('SHA2_256',(SELECT * FROM lab.InstrumentVersion ORDER BY Id FOR JSON PATH,INCLUDE_NULL_VALUES)),2), ':',
      CONVERT(varchar(64),HASHBYTES('SHA2_256',(SELECT * FROM lab.AssessmentAttempt ORDER BY Id FOR JSON PATH,INCLUDE_NULL_VALUES)),2), ':',
      (SELECT LastAssessmentAttemptId FROM personal.IndividualProfile WHERE PersonId=${person}), ':',
      CONVERT(varchar(64),HASHBYTES('SHA2_256',(SELECT * FROM ops.AuditEvent WHERE ResourceKind='AssessmentAttempt' ORDER BY Id FOR JSON PATH,INCLUDE_NULL_VALUES)),2));`);
  const before = await snapshot();
  assert.match(before,/^2:4:/);
  for (const actor of [owner,other]) {
    for (const [path,method] of [[`/api/lab/attempts/${baseline}`,'GET'],[`/api/lab/attempts/${unfinished}/save`,'POST']]) {
      const response = await actor.request(path,{method});
      assert.equal(response.status,410);
      assert.doesNotMatch(await response.text(),/private-response-sentinel|historic-score|originalAnswer/);
    }
  }
  const active = await activateFor(owner,['depth']);
  const planBefore = await sql(`SELECT CONVERT(varchar(64),HASHBYTES('SHA2_256',
    (SELECT * FROM recovery.RecoveryCycle WHERE PersonId=${person} ORDER BY Id FOR JSON PATH,INCLUDE_NULL_VALUES)),2)`);
  assert.equal(active.status,'Active');
  assert.ok((await saved(await owner.request('/api/insights'))).current);
  assert.equal(await snapshot(),before);
  assert.equal(await sql(`SELECT COUNT(*) FROM lab.AssessmentAttempt a
    JOIN iam.Person p ON p.Id=a.PersonId JOIN lab.InstrumentVersion v ON v.Id=a.InstrumentVersionId
    WHERE a.PersonId=${person} AND a.InstrumentCode=v.InstrumentCode`),'4');
  assert.equal(await sql(`SELECT CONVERT(varchar(64),HASHBYTES('SHA2_256',
    (SELECT * FROM recovery.RecoveryCycle WHERE PersonId=${person} ORDER BY Id FOR JSON PATH,INCLUDE_NULL_VALUES)),2)`),planBefore);
});

test('Lab retirement removes assessment navigation and results on desktop and mobile', async () => {
  const owner = session();
  await owner.signIn('retired-lab-browser');
  await finishSetup(owner);
  await saved(await owner.write('home'));
  const browser = await chromium.launch({headless:true});
  const issues = [], labRequests = [];
  try {
    const context = await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
    await context.addCookies([{name:'DeepSproutAuth',value:owner.authCookie().slice('DeepSproutAuth='.length),url:origin}]);
    const page = await context.newPage();
    page.on('pageerror',error=>issues.push(error.message));
    page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/lab')) labRequests.push(request.url());});
    async function checkLinks() {
      const retired = await page.locator('a[href]').evaluateAll(links=>links.map(a=>new URL(a.href).pathname)
        .filter(path=>path==='/lab.html'||path.startsWith('/src/pages/member/lab/')));
      assert.deepEqual(retired,[]);
      assert.equal(await page.locator('#result-grid,#checkins,[data-lab-status],[data-open-check]').count(),0);
      assert.doesNotMatch(await page.locator('main').innerText(),/optional Lab|assessment results|short focus check/i);
    }
    await page.goto(origin+'/');
    await page.getByRole('heading',{name:'Your Week 1 Plan',exact:true}).waitFor();
    await page.getByRole('button',{name:'Open navigation'}).click();
    assert.equal(await page.getByRole('navigation',{name:'Member navigation'}).getByRole('link',{name:'Lab',exact:true}).count(),0);
    await checkLinks();
    await page.goto(origin+'/member/profile');
    await page.locator('#journey-list').getByText('Personal setup').waitFor();
    await checkLinks();
    await page.goto(origin+'/member/starting-point?view=results');
    await page.locator('[data-stage=preview]:visible').waitFor();
    await checkLinks();
    await page.setViewportSize({width:1280,height:840});
    await page.goto(origin+'/member/insights');
    await page.locator('#insights[aria-busy=false]').waitFor();
    assert.equal(await page.getByRole('tab').count(),3);
    await page.locator('#levels-body').waitFor();
    await checkLinks();
    await page.goto(origin+'/member/recovery-plan');
    await checkLinks();
    await page.goto(origin+'/landing');
    await checkLinks();
    const retired = await page.goto(origin+'/src/pages/member/lab/assessment.html?test=digital-habits');
    assert.equal(retired.status(),410);
    await page.getByRole('heading',{name:'DeepSprout Lab has been retired.'}).waitFor();
    await page.getByRole('link',{name:'Go to Home'}).click();
    await page.waitForURL(origin+'/');
    assert.deepEqual(labRequests,[]);
    assert.deepEqual(issues,[]);
  } finally { await browser.close(); }
});


test('Google OAuth verifies the provider flow, registration, linking and existing workspace permissions', async () => {
  await verifyGoogleOAuth({base:await testOrigin(),connection,keys,root,web,signingKey,sql,login,register,onboarding,password});
});

test('Facebook OAuth verifies state, registration, email confirmation, explicit linking and no authority grants', async () => {
  await verifyFacebookOAuth({base:await testOrigin(),connection,keys,root,web,signingKey,sql,login,register,onboarding,password});
});

const formToken = html => html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/)?.[1];

test('Phase 2: a copied staff invitation link cannot prove email ownership or activate an appointment', async () => {
  const prefix = 'phase2-invite';
  const rep = session(), unconfirmed = session(), holder = session();
  await rep.signIn(prefix+'-rep');
  await unconfirmed.signIn(prefix+'-unconfirmed');
  const {north} = await seedInitiativeOwners(prefix);
  const repToken = await communityToken(rep);
  const initiative = await admissionDraft(rep,repToken,north,'Invitation proof');
  const invited = prefix+'-never-opened@example.test';
  const invite = await saved(await inviteStaff(rep,repToken,initiative,'Coach',invited));
  assert.ok(invite.token,'Representatives can still copy the invitation link');
  const page = '/account/staff-invitation/'+invite.id;
  const open = await (await holder.request(page)).text();
  assert.equal((await holder.request(page+'/review',{method:'POST',body:new URLSearchParams({Token:invite.token,
    __RequestVerificationToken:formToken(open)})})).status,302);
  const form = await (await holder.request(page)).text();
  assert.match(form,/We will email a verification code/);
  const result = await holder.request(page+'/accept',{method:'POST',body:new URLSearchParams({Name:'Invite applicant',
    Password:password,ConfirmPassword:password,AcceptTerms:'true',__RequestVerificationToken:formToken(form)})});
  assert.match(await result.text(),/current verification code/);
  assert.equal(await sql(`SELECT COUNT(*) FROM iam.Person WHERE NormalizedEmail=UPPER('${invited}')`),'0');
  assert.equal(await sql(`SELECT COUNT(*) FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${invited}')`),'0');
  assert.equal(await sql(`SELECT Status FROM org.StaffAppointment WHERE PublicId='${invite.id}'`),'Pending');
  assert.equal((await holder.request('/account/session')).status,401);
  assert.equal((await holder.request(staffScope('Coach',initiative))).status,401);
  // The email remains available for ordinary signup.
  const owner = session();
  await owner.signIn(prefix+'-never-opened');
  assert.equal(await sql(`SELECT COUNT(*) FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${invited}')`),'1');

  const second = await saved(await inviteStaff(rep,repToken,initiative,'Supervisor',prefix+'-unconfirmed@example.test'));
  const secondPath = '/account/staff-invitation/'+second.id;
  const reviewPage = await (await unconfirmed.request(secondPath)).text();
  await unconfirmed.request(secondPath+'/review',{method:'POST',body:new URLSearchParams({
    Token:second.token,__RequestVerificationToken:formToken(reviewPage)})});
  const acceptPage = await (await unconfirmed.request(secondPath)).text();
  const self = await unconfirmed.request(secondPath+'/accept',{method:'POST',
    body:new URLSearchParams({Name:'Existing applicant',Password:password,ConfirmPassword:password,
      AcceptTerms:'true',Code:'00000000',__RequestVerificationToken:formToken(acceptPage)})});
  assert.match(await self.text(),/current verification code/);
  assert.equal(await sql(`SELECT EmailConfirmed FROM dbo.AspNetUsers WHERE NormalizedEmail=UPPER('${prefix}-unconfirmed@example.test')`),'0');
  assert.equal(await sql(`SELECT Status FROM org.StaffAppointment WHERE PublicId='${second.id}'`),'Pending');

});

test('Phase 2: Initiative seat offers, block lifting, withdrawal, lifecycle and publication rules', async () => {
  const prefix = 'phase2-seats';
  const names = ['rep','a','b','c','d','e'];
  const [rep,a,b,c,d,e] = names.map(()=>session());
  for (const [index,account] of [rep,a,b,c,d,e].entries()) await account.signIn(prefix+'-'+names[index]);
  const {north} = await seedInitiativeOwners(prefix);
  const [repToken,ta,tb,tc,td,te] = await Promise.all([rep,a,b,c,d,e].map(communityToken));
  const status = id => sql(`SELECT Status FROM institution.InitiativeApplication WHERE PublicId='${id}'`);
  const applyTo = async (initiative,account,token) => saved(await command(account,token,applyPath(initiative),applicationInput()));
  const decide = async (initiative,app,decision,reason) => {
    const current = (await saved(await rep.request(admissionPath(initiative,app)))).application;
    return command(rep,repToken,admissionPath(initiative,app)+'/'+decision,{version:current.version,reason});
  };
  const offer = (account,token,initiative,app,response) =>
    command(account,token,admissionsApi+'/mine/'+initiative+'/'+app+'/offer/'+response,{});

  // Queued -> Offered -> Accepted / OfferDeclined / OfferExpired, with the live offer holding the seat.
  const seats = await admissionDraft(rep,repToken,north,'Seat offers',{capacity:1});
  const [appA,appB,appC] = [await applyTo(seats,a,ta),await applyTo(seats,b,tb),await applyTo(seats,c,tc)];
  assert.equal((await saved(await decide(seats,appA.id,'approve'))).status,'Accepted');
  assert.equal((await saved(await decide(seats,appB.id,'approve'))).status,'Queued');
  assert.equal((await saved(await decide(seats,appC.id,'approve'))).status,'Queued');
  await saved(await decide(seats,appA.id,'remove','Moved away.'));
  assert.equal(await status(appB.id),'Offered');
  assert.equal(await sql(`SELECT DATEDIFF(hour,OfferedAtUtc,OfferExpiresAtUtc) FROM institution.InitiativeApplication WHERE PublicId='${appB.id}'`),'24');
  assert.equal(await sql(`SELECT TOP 1 JSON_VALUE(n.ParamsJson,'$.status') FROM ops.Notification n JOIN institution.InitiativeApplication x
    ON x.Id=n.ResourceId WHERE x.PublicId='${appB.id}' AND n.ResourceKind='institution.InitiativeApplication' ORDER BY n.Id DESC`),'Offered');
  assert.equal((await saved(await decide(seats,appC.id,'approve'))).status,'Queued','A live offer holds the only seat');
  assert.equal((await offer(c,tc,seats,appC.id,'accept')).status,409,'Only the offered applicant can accept');
  assert.equal((await saved(await offer(b,tb,seats,appB.id,'decline'))).status,'OfferDeclined');
  assert.equal(await status(appC.id),'Offered');
  assert.equal((await saved(await offer(c,tc,seats,appC.id,'accept'))).status,'Accepted');
  assert.equal((await saved(await offer(c,tc,seats,appC.id,'accept'))).status,'Accepted','Accepting twice is idempotent');
  const appD = await applyTo(seats,d,td);
  assert.equal((await saved(await decide(seats,appD.id,'approve'))).status,'Queued');
  await saved(await decide(seats,appC.id,'remove','Schedule conflict.'));
  assert.equal(await status(appD.id),'Offered');
  await sql(`UPDATE institution.InitiativeApplication SET OfferExpiresAtUtc=DATEADD(second,-1,SYSUTCDATETIME()) WHERE PublicId='${appD.id}'`);
  for (let i=0; i<80 && await status(appD.id) === 'Offered'; i++) await delay(500);
  assert.equal(await status(appD.id),'OfferExpired','The offer worker expires unanswered offers');
  assert.equal((await offer(d,td,seats,appD.id,'accept')).status,409);

  // Block, then lift the block with an audited reason; the applicant may apply again.
  await saved(await decide(seats,appD.id,'block','Repeated no-shows.'));
  assert.equal((await command(d,td,applyPath(seats),applicationInput())).status,409);
  assert.equal((await decide(seats,appD.id,'lift')).status,400,'Lifting needs a reason');
  assert.equal((await saved(await decide(seats,appD.id,'lift','Agreement reached with the family.'))).status,'BlockLifted');
  assert.equal((await applyTo(seats,d,td)).status,'Pending');

  // A pending application can be withdrawn even inside the five-day admitted-seat cutoff.
  const soon = await admissionDraft(rep,repToken,north,'Starts soon',{start:futureDate(3),end:futureDate(12),registrationClose:futureDate(2)});
  const pending = await applyTo(soon,e,te);
  assert.equal((await saved(await command(e,te,admissionsApi+'/mine/'+soon+'/'+pending.id+'/withdraw',{}))).status,'Withdrawn');

  // Cancelling an Initiative with admitted participants ends seats and placements and notifies them.
  const cancelled = await admissionDraft(rep,repToken,north,'Cancelled cohort');
  const seat = await applyTo(cancelled,a,ta);
  await saved(await decide(cancelled,seat.id,'approve'));
  const groupId = randomUUID();
  await saved(await groupPut(rep,repToken,groupApi(cancelled)+'/'+groupId,groupInput('Cohort')));
  await saved(await groupPut(rep,repToken,groupApi(cancelled)+'/students/'+seat.id,{groupId,version:null}));
  await confirmStaffTestEmail([prefix+'-a']);
  const sessionId = randomUUID();
  const planned = await saved(await command(rep,repToken,sessionsFor(cancelled)+'/'+sessionId,
    sessionDraft({mode:'Online',venue:null,inPersonCapacity:null,attendanceRequired:false,publish:true}),'PUT'));
  const registration = await saved(await command(a,ta,sessionApi+'/'+sessionId+'/register',
    {mode:'Online',consent:true,requestId:randomUUID(),version:planned.version}));
  let record = (await saved(await rep.request(ownerApi+'/'+cancelled))).initiative;
  assert.equal((await command(rep,repToken,ownerApi+'/'+cancelled+'/status/Cancelled',{version:record.version})).status,400);
  await saved(await command(rep,repToken,ownerApi+'/'+cancelled+'/status/Cancelled',{version:record.version,reason:'Venue closed for repairs.'}));
  assert.equal(await status(seat.id),'Cancelled');
  assert.equal(await sql(`SELECT s.Status + ':' + r.Status FROM session.Session s JOIN session.SessionRegistration r ON r.SessionId=s.Id
    WHERE s.PublicId='${sessionId}' AND r.PublicId='${registration.id}'`),'Cancelled:Cancelled');
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.AuditEvent e JOIN session.SessionRegistration r ON r.Id=e.ResourceId
    WHERE r.PublicId='${registration.id}' AND e.ResourceKind='session.SessionRegistration' AND e.Action='SessionRegistrationCancelled'`),'1');
  assert.equal(await sql(`SELECT m.Status FROM coach.GroupMembership m JOIN institution.InitiativeApplication x ON x.Id=m.ApplicationId WHERE x.PublicId='${seat.id}'`),'Ended');
  assert.equal(await sql(`SELECT COUNT(*) FROM ops.Notification n JOIN institution.InitiativeApplication x ON x.Id=n.ResourceId
    WHERE x.PublicId='${seat.id}' AND JSON_VALUE(n.ParamsJson,'$.status')='Cancelled'`),'1');
  record = (await saved(await rep.request(ownerApi+'/'+cancelled))).initiative;
  await saved(await command(rep,repToken,ownerApi+'/'+cancelled+'/status/Archived',{version:record.version}));

  // Consent text can change while students are admitted; their applications keep the revision they accepted.
  const completed = await admissionDraft(rep,repToken,north,'Completed cohort');
  const finisher = await applyTo(completed,b,tb);
  await saved(await decide(completed,finisher.id,'approve'));
  const pendingReview = await applyTo(completed,e,te);
  let detail = await saved(await rep.request(ownerApi+'/'+completed));
  await saved(await command(rep,repToken,ownerApi+'/'+completed+'/revise',{draft:{...detail.initiative.draft,
    consent:'Updated consent: session photos may be shared with participants only.'},version:detail.initiative.version,reason:'Clarified photo consent.'}));
  assert.equal(await sql(`SELECT r.RevisionNo FROM institution.InitiativeApplication x JOIN institution.InitiativeRevision r ON r.Id=x.TermsRevisionId WHERE x.PublicId='${finisher.id}'`),'1');
  assert.equal((await decide(completed,pendingReview.id,'approve')).status,409);
  const termsPath = '/account/initiative-terms/'+pendingReview.id;
  assert.equal((await b.request(termsPath)).status,404);
  const termsPage = await (await e.request(termsPath)).text();
  assert.match(termsPage,/Updated consent: session photos/);
  assert.equal((await e.request(termsPath,{method:'POST',body:new URLSearchParams({revision:'2',age:'16',acknowledge:'true',
    __RequestVerificationToken:formToken(termsPage)})})).status,302);
  const termsHistory = await saved(await e.request(applicantPath(pendingReview.id)));
  assert.equal(termsHistory.revisionNo,1);
  assert.equal(termsHistory.needsAcknowledgment,false);
  assert.ok(termsHistory.history.some(row=>row.action==='TermsAcknowledged'));
  assert.equal((await saved(await decide(completed,pendingReview.id,'approve'))).status,'Accepted');
  detail = await saved(await rep.request(ownerApi+'/'+completed));
  assert.equal((await command(rep,repToken,ownerApi+'/'+completed+'/revise',{draft:{...detail.initiative.draft,capacity:5},
    version:detail.initiative.version,reason:'Capacity change.'})).status,409,'Capacity stays fixed for admitted students');
  // Completion is available after the end date and records completed participation.
  record = (await saved(await rep.request(ownerApi+'/'+completed))).initiative;
  assert.equal((await command(rep,repToken,ownerApi+'/'+completed+'/status/Completed',{version:record.version})).status,409);
  await sql(`UPDATE institution.InitiativeRevision SET EndsAtUtc=DATEADD(minute,-1,SYSUTCDATETIME()) WHERE InitiativeId=(SELECT Id FROM institution.Initiative WHERE PublicId='${completed}')`);
  assert.equal((await command(rep,repToken,ownerApi+'/'+completed+'/status/Completed',{version:record.version})).status,400);
  await saved(await command(rep,repToken,ownerApi+'/'+completed+'/status/Completed',{version:record.version,completionConfirmed:true}));
  assert.equal(await status(finisher.id),'Completed');
  assert.equal(await sql(`SELECT Status FROM institution.Initiative WHERE PublicId='${completed}'`),'Completed');
  assert.equal(await sql(`SELECT COUNT(*) FROM institution.Initiative WHERE PublicId='${completed}' AND CompletedAtUtc IS NOT NULL`),'1');
  record = (await saved(await rep.request(ownerApi+'/'+completed))).initiative;
  await saved(await command(rep,repToken,ownerApi+'/'+completed+'/status/Archived',{version:record.version}));

  // Publication rules: in-person delivery needs a place, and dates must not have passed.
  const noVenue = randomUUID();
  const f2f = {...initiativeDraft('Face-to-face without venue'),deliveryMode:'Face-to-Face',registrationOpen:futureDate(-1),
    components:[{id:'kickoff',type:'Structured Group Activity',title:'Kick-off circle',planned:true}]};
  const saveF2f = await saved(await command(rep,repToken,ownerApi+'/'+noVenue+'/draft?institution='+north,{draft:f2f,stage:5},'PUT'));
  assert.equal((await command(rep,repToken,ownerApi+'/'+noVenue+'/publish',{version:saveF2f.version})).status,400);
  const withVenue = await saved(await command(rep,repToken,ownerApi+'/'+noVenue+'/draft?institution='+north,
    {draft:{...f2f,venue:'Community hall, Amman'},stage:5,version:saveF2f.version},'PUT'));
  await saved(await command(rep,repToken,ownerApi+'/'+noVenue+'/publish',{version:withVenue.version}));
  const ended = randomUUID();
  const past = await saved(await command(rep,repToken,ownerApi+'/'+ended+'/draft?institution='+north,{draft:{...initiativeDraft('Already ended'),
    start:futureDate(-20),end:futureDate(-10),registrationOpen:futureDate(-30),registrationClose:futureDate(-21)},stage:5},'PUT'));
  assert.equal((await command(rep,repToken,ownerApi+'/'+ended+'/publish',{version:past.version})).status,400);
});
