import * as u from '../ui.js';
import * as ds from '../ds.js';
import {workspaceRequest} from '../workspace-api.js';

const root = '/api/admin/reports';
const page = 'admin/reports';
const keys = ['from','to','status','institution','initiative','activityType','page'];
const labels = {MoreInfo:'More information requested',RegistrationClosed:'Registration closed',
  NotRecorded:'Not recorded',NotMet:'Not met',DismissReport:'Dismissed report',OfferDeclined:'Offer declined',
  OfferExpired:'Offer expired',BlockLifted:'Block lifted',InitiativeSupervisor:'Initiative Supervisor',ProviderSupervisor:'Outdoor Activity Supervisor'};
const label = value => labels[value] || value;
const notes = {
  'registration-trend':'Counts use account creation dates and the current account status.',
  'institution-applications':'Submitted applications await review. More information requested is a separate status.',
  'initiative-applications':'Accepted records show current Student admissions. Applications can have separate historical attempts.',
  'session-attendance':'Present and Late are verified attendance. The other rows count recorded absence and explicit Not recorded entries.',
  'session-excuses':'Counts use the recorded excuse decision. An accepted excuse leaves factual attendance intact.',
  'activity-bookings':'Offered is the saved booking state. Outstanding seat offers apply the current hold deadline.',
  'community-posts':'Draft posts are pending moderation.',
  'community-reports':'Submitted and Reviewing reports are pending moderation.',
  'institution-inbox':'Includes submitted Initiative Supervisor summaries and Coach reports included in those summaries.'
};

function path(id, filters = {}) {
  const query = new URLSearchParams(Object.entries(filters).filter(([,value])=>value));
  return `${page}/${id}${query.size ? '?'+query : ''}`;
}

export async function load(route) {
  const catalog = await workspaceRequest(root);
  const report = catalog.find(item=>item.id === (route.id || 'accounts'));
  if (!report) return {catalog,error:'Choose a report from the available report sections.'};
  const filters = Object.fromEntries(keys.map(key=>[key,route.query.get(key)]).filter(([,value])=>value));
  const query = new URLSearchParams(filters);
  const scopeQuery = filters.institution ? '?'+new URLSearchParams({institution:filters.institution}) : '';
  const [results,scopes] = await Promise.allSettled([
    workspaceRequest(`${root}/${report.id}?${query}`),
    report.institution ? workspaceRequest(root+'/scopes'+scopeQuery) : null
  ]);
  return {catalog,report,filters,scopes:scopes.value,data:results.value,error:results.reason?.message};
}

function scopeInput(name,title,value,options) {
  const id = `report-options-${name}`;
  return u.field(name,title,value || '','text',false,`list="${id}" maxlength="36" autocomplete="off"`)+
    `<datalist id="${id}">${(options || []).map(item=>`<option value="${u.esc(item.id)}" label="${u.esc(item.title || item.status)}"></option>`).join('')}</datalist>`;
}

function sourceTable(rows) {
  if (!rows.length) return '<p>No submitted report records matched these filters.</p>';
  return u.table(['Report ID','Type','Institution','Resource ID','Group ID','Author','Report period (UTC)','Submitted (UTC)','Included in'],rows.map(row=>({cells:[
    u.esc(row.id),u.esc(label(row.kind)),u.esc(row.institution),u.esc(row.initiativeId || row.activityId || '—'),
    u.esc(row.groupId || '—'),u.esc(row.author),`${u.esc(row.periodStart)} to ${u.esc(row.periodEnd)}`,
    u.esc(row.submittedAtUtc.slice(0,16).replace('T',' ')),u.esc(row.includedIn || '—')
  ]})));
}

export function render({catalog,report,filters,scopes,data,error}) {
  const navigation = [...new Set(catalog.map(item=>item.section))].map(section=>[section,
    path(catalog.find(item=>item.section === section).id),section]);
  const head = ds.pageHead({title:'Reports',lead:'SQL totals and scoped CSV exports.'})+
    ds.tabs(navigation,report?.section,'Report sections');
  if (!report) return head+`<p class="panel form-error" role="alert">${u.esc(error)}</p>`;
  const choices = catalog.filter(item=>item.section === report.section).map(item=>[item.id,item.label]);
  const picker = `<form class="iw-card" data-form="admin-report-picker">${u.select('report','Report',choices,report.id)}
    <button class="button quiet">Open report</button></form>`;
  const selected = data?.filter || filters;
  const form = `<form class="iw-card" data-form="admin-report-filters"><div class="form-grid">
    ${u.field('from','From (UTC)',selected.from || '','date')}${u.field('to','Through (UTC)',selected.to || '','date')}
    ${u.select('status','Status',[['','All statuses'],...report.statuses.map(status=>[status,label(status)])],selected.status || '')}
    ${report.institution ? scopeInput('institution','Institution ID',selected.institution,scopes?.institutions) : ''}
    ${report.initiative ? scopeInput('initiative','Initiative ID',selected.initiative,scopes?.initiatives) : ''}
    ${report.activityType ? u.select('activityType','Activity type',[['','All types'],['Experience','Activity or trip'],['Camp','Camp']],selected.activityType || '') : ''}
    </div>${report.institution ? '<p class="hint">Choose a suggested ID or enter a public ID. Leave it blank for all Institutions.</p>' : ''}
    <button class="button primary">Apply filters</button>${u.link('Clear filters',path(report.id),'button quiet')}</form>`;
  if (!data) return head+picker+form+`<p class="panel form-error" role="alert">${u.esc(error)}</p>`;

  const count = data.totals.reduce((sum,row)=>sum+row.count,0);
  const coverage = `${report.dateField} (UTC) · ${selected.from ? selected.from+' to '+selected.to : 'All dates'}`;
  const scope = [data.institution || (report.institution ? 'All Institutions' : 'Platform-wide'),
    data.initiative || selected.initiative,selected.activityType === 'Experience' ? 'Activity or trip' : selected.activityType,
    selected.status && `Status ${label(selected.status)}`].filter(Boolean).join(' · ');
  const totals = data.totals.length ? u.table([report.id === 'registration-trend' ? 'UTC month' : 'Status or type','Records'],
    data.totals.map(row=>({cells:[u.esc(label(row.bucket)),row.count]}))) : '<p>No records matched these filters.</p>';
  const currentPage = selected.page || 1;
  const pagination = (currentPage > 1 ? u.link('Previous page',path(report.id,{...filters,page:currentPage-1})) : '')+
    (data.hasMore ? u.link('Next page',path(report.id,{...filters,page:currentPage+1})) : '');
  return head+picker+form+ds.panel({title:report.label,
    actions:u.button('Download totals CSV','admin-report-download',{},'button quiet'),
    body:`<p>${u.esc(coverage)} · ${u.esc(scope)}</p><p><strong>${count}</strong> matching records</p>`+
       '<p class="form-error" data-report-export-error role="alert" hidden></p>'+
       (notes[report.id] ? `<p>${u.esc(notes[report.id])}</p>` : '')+totals})+
    (data.sources ? ds.panel({title:'Original report metadata',body:sourceTable(data.sources)+`<div class="actions">${pagination}</div>`}) : '');
}

export function submit(form,ctx) {
  if (form.dataset.form === 'admin-report-picker') ctx.go(path(form.elements.report.value));
  if (form.dataset.form === 'admin-report-filters') ctx.go(path(ctx.adminData.reports.report.id,u.formValues(form)));
}

export async function download(button,{adminData}) {
  const {report,data} = adminData.reports;
  if (!data) return;
  const feedback = document.querySelector('[data-report-export-error]');
  feedback.hidden = true;
  button.disabled = true;
  try {
    const {page:currentPage,...filters} = data.filter;
    const blob = await workspaceRequest(`${root}/${report.id}/export`,filters,'POST','blob');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `deepsprout-${report.id}.csv`;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  } catch (error) {
    feedback.textContent = error.message;
    feedback.hidden = false;
  } finally { button.disabled = false; }
}
