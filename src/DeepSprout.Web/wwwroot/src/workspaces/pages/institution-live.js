import * as u from '../ui.js';
import {DECLARATION} from '../institution-application.js';
import * as verification from '../institution-verification-form.js';
import * as initiatives from './initiative-live.js';

const e = u.esc;
const applicationPath = 'auth/application/organization';
const statusPath = 'auth/application-status';
const adminPath = 'admin/organizations';

async function request(path, method='GET', body) {
  const headers = {Accept:'application/json'};
  if (method !== 'GET') {
    const session = await fetch('/account/session', {cache:'no-store',redirect:'manual'});
    if (!session.ok) throw new Error('Sign in again to continue.');
    headers.RequestVerificationToken = (await session.json()).requestToken;
    if (!(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  }
  const result = await fetch('/api/institutions/'+path, {method,headers,cache:'no-store',
    body:body instanceof FormData || body === undefined ? body : JSON.stringify(body)});
  if (!result.ok) {
    const type = result.headers.get('content-type') || '';
    const message = {401:'Sign in again to continue.',403:'Platform Admin access is required.',
      404:'This record is not available to your account.',413:'Choose a document of up to 5 MB.'}[result.status];
    throw new Error(message || (result.status < 500 && type.includes('text/plain') ? await result.text() :
      'Institution data could not be saved or loaded. Try again.'));
  }
  return result.json();
}

async function sendReview(form, label, send) {
  const button = form.querySelector('#dialog-save');
  const original = button.textContent;
  button.disabled = true;
  button.textContent = label;
  form.setAttribute('aria-busy','true');
  try {
    return await send();
  } finally {
    form.removeAttribute('aria-busy');
    button.textContent = original;
    button.disabled = false;
  }
}

function summaryView(summary, claim, applicant) {
  const details = claim ? {...claim.fields,audienceAges:claim.audienceAges} : {};
  return {id:summary.id, version:summary.version, type:'organization', personId:summary.id,
    name:summary.name, details, files:[], email:details.officialEmail,
    status:summary.status === 'MoreInfo' ? 'Needs More Info' : summary.status,
    submitted:summary.submittedAtUtc, updated:summary.decidedAtUtc,
    declaration:claim ? {text:DECLARATION,at:claim.declaredAtUtc} : null,
    applicant};
}

export async function load(route) {
  try {
    if (route.area === 'admin') {
      if (route.id) {
        const {application,applicant,approvalBlocked} = await request('verification/'+encodeURIComponent(route.id));
        const entry = summaryView(application.summary,application.claim,applicant);
        entry.organizationStatus = application.organizationStatus;
        entry.document = application.document;
        entry.history = application.history;
        return {entry,approvalBlocked};
      }
      const {items,hasMore} = await request('verification?'+new URLSearchParams({
        decided:String(route.query.get('tab') === 'decided'), page:String(pageNumber(route))
      }));
      return {items:items.map(row=>({...summaryView(row.summary,null,{name:row.applicantName}),details:row.details})),hasMore};
    }
    if (route.area === 'organization') {
      const id = route.page === 'settings' ? route.id : route.query.get('institution');
      if (!id) return {error:'Choose an Institution from Application status.'};
      const profile = await request('mine/'+encodeURIComponent(id));
      return route.page === 'settings' ? {profile} : await initiatives.load(route,profile);
    }
    if (route.id === 'organization' && route.page === 'application') {
      const requirements = await request('application-requirements');
      const detail = requirements.emailConfirmed && route.tail ? await request('applications/'+encodeURIComponent(route.tail)) : null;
      return {requirements,detail};
    }
    const [application,institutions] = await Promise.all([
      request(route.id ? 'applications/'+encodeURIComponent(route.id) : 'applications'),
      request('mine')
    ]);
    return route.id ? {detail:application,institutions} : {items:application,institutions};
  } catch (error) { return {error:error.message}; }
}

function pageNumber(route) {
  return Math.max(0,Number.parseInt(route.query.get('page'),10) || 0);
}

function history(rows) {
  return rows.length ? `<ol class="ad-timeline">${rows.map(row=>`<li><time>${e(u.date(row.atUtc))}</time><div>
    <strong>${e(row.afterStatus)} · ${e(row.actor || 'Historical record')}</strong><p>${e(row.reason || row.action)}</p>
  </div></li>`).join('')}</ol>` : '<p>No decisions or notes are recorded.</p>';
}

function renderReview(data,route) {
  if (!data.entry) {
    const decided = route.query.get('tab') === 'decided';
    const tabLink = (label,value,active) => `<a class="button ${active?'primary':'quiet'}"
      href="#/${adminPath}?tab=${value}" ${active?'aria-current="page"':''}>${label}</a>`;
    const page = pageNumber(route), link = adminPath+'?tab='+(decided?'decided':'waiting')+'&page=';
    return `<div class="phase8-admin-queue">
      ${u.header('','Institution requests','Review official evidence and decide which applicants may represent an Institution.')}
      <nav class="actions phase8-review-tabs" aria-label="Verification queue">${tabLink('Awaiting review','waiting',!decided)}${tabLink('Decided','decided',decided)}</nav>
      ${data.items.length ? `<ul class="phase8-request-list">${data.items.map(row=>`<li class="panel ad-request">
        <div><h2><a href="#/${adminPath}/${row.id}">${e(row.name)}</a></h2>
        <p>${e([row.details.institutionType,row.details.sector,row.details.city].filter(Boolean).join(' · '))}</p></div>
        <div><strong>${e(row.applicant?.name)}</strong><p>${e(row.details.position)}</p></div>
        ${u.badge(row.status === 'Submitted' ? 'Pending verification' : row.status)}
      </li>`).join('')}</ul>` : u.section('No applications', '<p>Applications in this group will appear here.</p>')}
      <div class="actions">${page ? u.link('Previous page',link+(page-1)) : ''}${data.hasMore ? u.link('Next page',link+(page+1)) : ''}</div>
    </div>`;
  }
  const entry = data.entry;
  const applicant = entry.applicant;
  const open = ['Submitted','Needs More Info'].includes(entry.status);
  const button = (label,status,style) => u.button(label,'application-decide',{id:entry.id,status},style);
  const decisions = open ? u.section('Review decision',
    `<p>${e(data.approvalBlocked || 'Check the official evidence and verify the applicant’s authority before approving.')}</p>
    <div class="actions">${!data.approvalBlocked ? button('Approve','Approved','button primary') : ''}
      ${entry.status === 'Submitted' ? button('Ask for more information','Needs More Info','button quiet') : ''}
      ${button('Reject','Rejected','button danger')}</div>`) : '';
  return `<article class="phase8-admin-review">
    <p class="breadcrumbs">${u.link('Institution requests',adminPath,'text-link')}</p>
    ${u.header('',entry.name,entry.status === 'Submitted' ? 'Pending verification' : entry.status)}
    <div class="phase8-review-grid"><div>
      ${u.section('Submission',verification.reviewMarkup(entry.details))}
      ${u.section('Application history',history(entry.history))}
    </div><aside>
      ${u.section('Official evidence',verification.documentMarkup(entry.document))}
      ${u.section('Applicant account',`<dl class="preview-facts">
        <div><dt>Name</dt><dd>${e(applicant.name)}</dd></div><div><dt>Account email</dt><dd>${e(applicant.email)}</dd></div>
        <div><dt>Email confirmation</dt><dd>${applicant.verified?'Confirmed':'Awaiting confirmation'}</dd></div>
        <div><dt>Account status</dt><dd>${e(applicant.status)}</dd></div>
        <div><dt>Representative declaration</dt><dd>${entry.declaration ? 'Confirmed '+e(u.date(entry.declaration.at)) : 'Unavailable'}</dd></div>
      </dl>`)}
      ${decisions}
    </aside></div>
  </article>`;
}

export function render(ctx) {
  const {institutionData:data,route} = ctx;
  if (data.error) return u.header('INSTITUTIONS','Institution records')+`<p class="panel form-error" role="alert">${e(data.error)}</p>`;
  if (route.area === 'admin') return renderReview(data,route);
  if (route.area === 'organization') {
    if (route.page !== 'settings') return initiatives.render(ctx);
    const org = data.profile;
    return u.header('INSTITUTION PROFILE',org.name,'',
      u.link('Initiatives',initiatives.workspacePath(org.id,'organization/initiatives'),'button primary')+
      '<a class="button quiet" href="/workspaces.html?partner=live#/auth/application-status">Application status</a>')
      +u.section('Institution details',`<dl class="preview-facts"><div><dt>Status</dt><dd>${e(org.status)}</dd></div>
        <div><dt>Country</dt><dd>${e(org.countryCode)}</dd></div><div><dt>City</dt><dd>${e(org.headquartersCity || '')}</dd></div>
        <div><dt>Official email</dt><dd>${e(org.officialContactEmail || '')}</dd></div></dl>`);
  }
  if (route.page === 'application') {
    const detail = data.detail;
    if (detail && detail.summary.status !== 'MoreInfo') return u.header('INSTITUTION APPLICATION','This application cannot be edited','',u.link('Open status',statusPath+'/'+detail.summary.id));
    if (!data.requirements.emailConfirmed) return u.header('', 'Verify your account email',
      'Confirm your email before you register an Institution.') +
      '<a class="button primary" href="/account/verify-email?partner=true">Continue to email verification</a>';
    return `<div class="auth-intro"><h1>${detail ? 'Update your Institution application' : 'Register your Institution'}</h1>
      <p>The review team checks the Institution’s official evidence and your authority to represent it.</p></div>
      <form class="panel phase8-application" data-form="live-institution" data-id="${e(detail?.summary.id || '')}">
      ${detail?.summary.decisionReason ? u.note(detail.summary.decisionReason) : ''}
      ${verification.formMarkup(detail,data.requirements,ctx.person.name)}
      <p class="form-error" role="alert"></p><div class="actions">
      <button class="button primary">Review application</button>${u.link('Return to application status',statusPath)}
      </div></form>`;
  }
  const detail = data.detail;
  const workspaceLinks = data.institutions.map(org=>u.link(org.name,initiatives.workspacePath(org.id,'organization/dashboard'))).join('');
  if (detail) {
    const view = summaryView(detail.summary,detail.claim);
    const edit = detail.summary.status === 'MoreInfo' ? u.link('Update application',applicationPath+'/'+view.id,'button primary') : '';
    const status = {Submitted:'Pending verification',MoreInfo:'More information requested',
      Approved:'Verified',Rejected:'Application declined',Suspended:'Access suspended'}[detail.summary.status] || view.status;
    return u.header('',view.name,status,u.link('All applications',statusPath)+edit)+
      (workspaceLinks ? u.section('Open your Institution workspace',workspaceLinks) : '')+
      u.section('Official evidence',verification.documentMarkup(detail.document))+
      u.section('Application history',history(detail.history))+
      (detail.claim ? u.section('Submitted application',verification.reviewMarkup(view.details)) : '');
  }
  return u.header('APPLICATION STATUS','Your Institution applications','',u.link('Register an Institution',applicationPath,'button primary'))+
    u.section('Applications',data.items.length ? `<ul class="action-list">${data.items.map(row=>`<li>
      <strong>${e(row.name)}</strong><span>${e(row.status)}</span>${u.link('View application',statusPath+'/'+row.id)}</li>`).join('')}</ul>` :
      '<p>You have no submitted applications.</p>')+(workspaceLinks ? u.section('Your Institutions',workspaceLinks) : '');
}

export function submit(form,ctx) {
  if (ctx.route.area === 'organization' && ctx.route.page === 'reports') return initiatives.submit(form,ctx);
  if (form.dataset.form !== 'live-institution') return;
  const fields = verification.readFields(form);
  const file = form.elements.document.files[0];
  if (file && (!/[.](pdf|docx)$/i.test(file.name) || !file.size || file.size > ctx.institutionData.requirements.maxBytes))
    throw new Error('Choose a PDF or Word (.docx) file of up to 5 MB.');
  const id = form.dataset.id;
  const key = form.dataset.requestId ||= crypto.randomUUID();
  u.modal('Review your application',verification.reviewMarkup(fields)+
    `<p>Official evidence: ${e(file?.name || 'Keep the attached document')}</p>
    <label class="phase8-check"><input name="declare" type="checkbox" required> ${e(DECLARATION)}</label>`,
    async (values,dialogForm)=>{
      if (!values.declare) throw new Error('Confirm the declaration before submitting.');
      const body = new FormData();
      body.set('application',JSON.stringify({requestId:key,fields,declaration:true,
        expectedVersion:ctx.institutionData.detail?.summary.version}));
      if (file) body.set('document',file);
      const saved = await sendReview(dialogForm,'Submitting application...',()=>
        request('applications'+(id?'/'+id:''),id?'PUT':'POST',body));
      ctx.go(statusPath+'/'+saved.id);
    },'Submit application',{wide:true});
}

export function change(target,ctx) {
  if (target.name === 'institutionType' && target.form?.dataset.form === 'live-institution') {
    target.form.querySelector('[data-evidence-policy]').textContent =
      ctx.institutionData.requirements.types[target.value] || 'Select an Institution type to see which document to provide.';
  }
  if (ctx.route.area === 'organization' && ctx.institutionData?.profile && ctx.route.page !== 'settings')
    return initiatives.change(target,ctx);
}

export function drop(detail,ctx) {
  if (ctx.route.page === 'team' && ctx.institutionData.groups) return initiatives.drop(detail,ctx);
}

export function action(action,target,ctx) {
  if (ctx.route.area === 'organization' && ctx.institutionData?.profile && ctx.route.page !== 'settings')
    return initiatives.action(action,target,ctx);
  if (action !== 'application-decide') return;
  const entry = ctx.institutionData.entry;
  const decision = target.dataset.status === 'Needs More Info' ? 'MoreInfo' : target.dataset.status;
  const approve = decision === 'Approved';
  const checks = approve ? '<label class="phase8-check"><input type="checkbox" name="institutionConfirmed" required> I verified that the Institution exists.</label>' +
    '<label class="phase8-check"><input type="checkbox" name="authorityConfirmed" required> I verified the applicant’s authority to represent it.</label>' : '';
  u.modal(approve ? 'Approve Institution' : decision === 'MoreInfo' ? 'Request more information' : 'Reject application',
    checks+u.area('reason',approve ? 'Verification basis' : 'Decision reason','',true),
    async (values,dialogForm)=>{
      await sendReview(dialogForm,'Saving decision...',()=>
        request('verification/'+entry.id,'POST',{decision,reason:values.reason,version:entry.version,
          institutionConfirmed:Boolean(values.institutionConfirmed),authorityConfirmed:Boolean(values.authorityConfirmed)}));
      await ctx.render();
    },'Save decision');
}
