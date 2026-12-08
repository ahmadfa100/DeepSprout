import * as u from '../ui.js';
import * as ds from '../ds.js';
import * as institution from './institution-live.js';
import * as reports from './admin-reports.js';
import * as billing from './admin-billing.js';
import {renderConsole,consoleAction} from './admin/console.js';
import {loadServerCommunity} from '../admin-community.js';
import {workspaceRequest} from '../workspace-api.js';

const esc = u.esc;
const accountStatuses = ['Active','Suspended','Closed'];
const institutionStatuses = ['Applied','Verified','Suspended','Closed'];
const publicationStatuses = ['Published','RegistrationClosed','Suspended','Completed','Cancelled','Archived'];
const contentStatuses = ['Draft','Published','Superseded'];
const practiceStatuses = ['Draft','Published','Deprecated','Retired'];
const labels = {overview:'Overview',users:'Accounts',organizations:'Institution Review',institutions:'Institutions',
  initiatives:'Initiatives',activities:'Outdoor Activities',moderation:'Community',cms:'Content Studio',
  'activity-catalog':'Activity Catalog',reports:'Platform Reports',billing:'Sandbox Billing',audit:'Audit'};
const types = {'iam.Person':'Account','org.VerificationCase':'Institution review','institution.Initiative':'Initiative',
  'provider.Experience':'Outdoor Activity','community.Post':'Community post','community.Comment':'Community comment',
  'admin.ReportExport':'Report export'};
const auditPath = 'admin/audit?scope=governance';
const date = value => value ? new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Amman',
  dateStyle:'medium',timeStyle:'short'}).format(new Date(value)) : '—';
const sqlDate = value => date(value && (value.endsWith('Z') ? value : value+'Z'));
const state = value => ({RegistrationClosed:'Registration closed',MoreInfo:'More information requested'})[value] || value;
const api = (path,payload) => workspaceRequest('/api/admin/'+path,payload);
const resourcePage = page => page === 'initiatives' || page === 'activities';
const parent = route => ({dashboard:'overview',experiences:'activities',accounts:'users'})[route.page] || route.page;
const pageIndex = route => Math.max(1,Number.parseInt(route.query.get('page'),10) || 1);

export function navigation(items) {
  return [...items.filter(([key])=>key === '§' || Object.hasOwn(labels,key))
    .map(([key,icon,label])=>[key, icon, labels[key] || label]),['audit','history','Audit']];
}

export const navPath = key => key === 'audit' ? auditPath : 'admin/'+key;

function queryFor(route) {
  const params = new URLSearchParams({page:pageIndex(route)});
  for (const key of ['q','status','kind']) {
    const value = route.query.get(key)?.trim();
    if (value) params.set(key,value);
  }
  return params.toString();
}

export async function load(route) {
  const page = parent(route);
  try {
    if (page === 'organizations') return {institution:await institution.load(route)};
    if (['moderation','posts'].includes(page) || page === 'audit' && route.query.get('scope') !== 'governance')
      return {community:await loadServerCommunity(route)};
    if (page === 'overview') return {overview:await api('overview')};
    if (page === 'reports') return {reports:await reports.load(route)};
    if (page === 'billing') return {billing:await billing.load(route)};
    const key = {users:'accounts',institutions:'institutions',audit:'audit',cms:'content','activity-catalog':'practice-catalog'}[page] ||
      (resourcePage(page) ? 'resources/'+page : null);
    if (!key) return {};
    if (route.id && (['users','cms','activity-catalog'].includes(page) || resourcePage(page)))
      return {detail:await api(key+'/'+encodeURIComponent(decodeURIComponent(route.id)))};
    return {directory:await api(key+'?'+queryFor(route))};
  } catch (error) { return {error:error.message}; }
}

const count = (map,key) => map[key] ?? 0;

function overview(data) {
  const {accounts,institutions,applications,initiatives,activities,community} = data;
  return ds.pageHead({title:'Admin Overview',lead:'Account access, Institution review, publication and Community queues.',
    actions:u.link('Open reports','admin/reports')})+
    ds.kpis([
      ds.kpi({label:'Active accounts',glyph:'people',value:count(accounts,'Active'),href:'admin/users?status=Active'}),
      ds.kpi({label:'Suspended accounts',glyph:'user-minus',value:count(accounts,'Suspended'),href:'admin/users?status=Suspended'}),
      ds.kpi({label:'Institution requests to review',glyph:'file',value:count(applications,'Submitted'),href:'admin/organizations'}),
      ds.kpi({label:'Verified Institutions',glyph:'building-check',value:count(institutions,'Verified'),href:'admin/institutions?status=Verified'}),
      ds.kpi({label:'Published Initiatives',value:count(initiatives,'Published')+count(initiatives,'RegistrationClosed'),
        glyph:'flag',hint:`${count(initiatives,'RegistrationClosed')} with registration closed`,href:'admin/initiatives'}),
      ds.kpi({label:'Published Outdoor Activities',glyph:'mountain',value:count(activities,'Published'),href:'admin/activities'}),
      ds.kpi({label:'Community posts waiting',glyph:'hourglass',value:community.pendingPosts,href:'admin/moderation?tab=posts'}),
      ds.kpi({label:'Open Community reports',glyph:'alert',value:community.openReports,href:'admin/moderation'})
    ])+
    '<div class="ds-grid is-2 admin-overview-tables">'+
    ds.panel({title:'Institution review status',body:u.table(['Application status','Cases'],
      ['Submitted','MoreInfo','Approved','Rejected','Suspended'].map(status=>({cells:[esc(state(status)),count(applications,status)]})))+
      u.link('Review Institution requests','admin/organizations','button quiet small')})+
    ds.panel({title:'Publication oversight',body:u.table(['Resources','Suspended'],[
      {cells:['Initiatives',count(initiatives,'Suspended')]},{cells:['Outdoor Activities',count(activities,'Suspended')]}
    ])+u.link('Open governance audit',auditPath,'button quiet small')})+'</div>';
}

function filters(route,statuses,searchLabel) {
  return `<form class="iw-card" data-form="admin-filter"><div class="form-grid">
    ${u.field('q',searchLabel,route.query.get('q') || '','search',false,'maxlength="200"')}
    ${u.select('status','Status',[['','All statuses'],...statuses.map(value=>[value,state(value)])],route.query.get('status') || '')}
    </div><button class="button quiet">Apply filters</button></form>`;
}

function listingPath(route) {
  return parent(route) === 'audit' ? auditPath : 'admin/'+parent(route);
}

function paging(route,hasMore) {
  const base = listingPath(route), page = pageIndex(route);
  const params = new URLSearchParams(queryFor(route));
  const path = index => {
    params.set('page',index);
    return base+(base.includes('?') ? '&' : '?')+params;
  };
  return '<div class="actions">'+(page > 1 ? u.link('Previous page',path(page-1)) : '')+
    (hasMore ? u.link('Next page',path(page+1)) : '')+'</div>';
}

function history(rows,all = false) {
  return rows.length ? `<ol class="ad-timeline is-log">${rows.map(row=>`<li>
    <time>${esc(date(row.atUtc))}</time><div><strong>${esc(state(row.action))}</strong>
    ${all ? `<p>${esc(types[row.resourceKind] || row.resourceKind)} · ${esc(row.resourceId)}</p>` : ''}
    ${row.beforeStatus || row.afterStatus ? `<p>${esc(state(row.beforeStatus) || '—')} → ${esc(state(row.afterStatus) || '—')}</p>` : ''}
    <p>${esc(row.reason || '')}</p><small>${esc(row.actor || 'Historical actor')}</small></div></li>`).join('')}</ol>` :
    '<p>No decisions recorded.</p>';
}

function facts(items) {
  return `<dl class="iw-facts">${items.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value ?? '—')}</dd></div>`).join('')}</dl>`;
}

const contentPending = 'Content authoring and publishing are pending approval of the exact destinations and what each can display.';
const practicePending = 'Practice authoring is read-only until an approved content and provenance workflow is available.';
const family = value => ({depth:'Depth Practice',listening:'Listening & Recall',
  'visual-observation':'Visual Observation & Analysis','digital-judgment':'Reasoning & Digital Judgment',
  DepthPractice:'Depth Practice',ListeningRecall:'Listening & Recall',PracticalMicroChallenge:'Practical Micro-Challenge',
  ProtectedWork:'Protected Work'})[value] || value;

function releaseDetail({release,versions,history:events}) {
  return ds.pageHead({title:release.targetCode,lead:'Content release',actions:u.link('Back to Content Studio','admin/cms')})+
    u.note(contentPending)+ds.panel({title:'Release record',body:facts([
      ['Version',release.versionNo],['Status',release.status],['Created',sqlDate(release.createdAtUtc)],
      ['Published',sqlDate(release.publishedAtUtc)],['Published by',release.publisher]
    ])})+ds.panel({title:'Version history',body:directory(['Version','Status','Published',''],versions.map(row=>[
      row.versionNo,esc(row.status),esc(sqlDate(row.publishedAtUtc)),row.id === release.id ? 'Current view' :
        u.link('View release','admin/cms/'+row.id,'button quiet small')
    ]))+u.link('Search all versions','admin/cms?q='+encodeURIComponent(release.targetCode),'button quiet small')})+
    ds.panel({title:'Release audit history',body:history(events)});
}

function practiceDetail({definition,shipped,versions}) {
  return ds.pageHead({title:shipped?.title || definition.title,lead:'Meaningful Practice',
    actions:u.link('Back to Activity Catalog','admin/activity-catalog')})+u.note(practicePending)+
    ds.panel({title:'Definition',body:facts([
      ['Practice code',definition?.code || shipped.code],['Family',family(shipped?.type || definition.practiceType)],
      ['Status',definition?.status || 'Published in shipped catalog'],
      ['SQL record',definition ? sqlDate(definition.createdAtUtc) : 'No SQL version pinned yet'],
      ['Shipped content version',shipped?.contentVersion],['Shipped difficulty',shipped?.level],
      ['Shipped duration',shipped ? shipped.minutes+' min' : null]
    ])})+ds.panel({title:'Pinned SQL versions',body:directory(['Version','Difficulty','Minutes','Evidence','Validation','Published'],
      versions.map(row=>[row.versionNo,row.difficultyTier,row.estimatedMinutes ?? '—',esc(row.evidenceTier),
        esc(row.validationVersion),esc(date(row.publishedAtUtc))]),'No SQL versions have been recorded for this practice.')});
}

function accountDetail(data) {
  return ds.pageHead({title:data.displayName,actions:u.link('Back to Accounts','admin/users')})+
    ds.panel({title:'Account status',body:facts([['Account ID',data.id],['Status',data.status],['Email',data.email],
      ['Email confirmed',data.emailConfirmed ? 'Yes' : 'No']])+
      (data.isAdmin ? '<p>Platform Admin access is protected.</p>' : '')+
      `<div class="actions">${data.canSuspend ? u.button('Suspend account','admin-access',{decision:'suspend'},'button danger') : ''}
      ${data.canRestore ? u.button('Restore account','admin-access',{decision:'restore'},'button primary') : ''}
      ${data.canRevokeSessions ? u.button('Revoke sessions','admin-access',{decision:'revoke-sessions'},'button quiet') : ''}</div>`})+
    ds.panel({title:'Workspace grants',body:data.grants.length ? u.table(['Role','Scope','Grant status','Access now'],
      data.grants.map(row=>({cells:[esc(row.role),esc(row.scope || 'Account'),esc(row.status),row.effective ? 'Available' : 'Unavailable']}))) :
      '<p>No workspace grants recorded.</p>'})+
    ds.panel({title:'Account access history',body:history(data.history)});
}

function resourceDetail(page,data) {
  const row = data.resource;
  const action = data.canSuspend ? u.button('Suspend publication','admin-publication',{decision:'suspend'},'button danger') :
    data.canRestore ? u.button('Restore publication','admin-publication',{decision:'restore'},'button primary') : '';
  return ds.pageHead({title:row.title,lead:labels[page],actions:u.link('Back to '+labels[page],'admin/'+page)})+
    ds.panel({title:'Publication',body:facts([['Organized by',row.organizer],['Institution status',data.organizerStatus],
      ['Publication state',state(row.status)],['Published revision',row.revision],['Published at',date(row.publishedAtUtc)]])+
      (row.status === 'Suspended' && !data.canRestore ? `<p>${data.restoreTo ?
        'The Institution must be verified before publication can be restored.' :
        'A recorded previous publication state is required for restoration.'}</p>` : '')+
      action})+
    ds.panel({title:'Reported issues',body:data.issues === null ?
      '<p>Initiative issue reports are unavailable in V5.</p>' : Object.keys(data.issues).length ?
        u.table(['Incident status','Recorded incidents'],Object.entries(data.issues).map(([status,count])=>({cells:[esc(status),count]}))) :
        '<p>No incidents are recorded for this activity.</p>'})+
    ds.panel({title:'Publication history',body:history(data.history)});
}

export function render(ctx) {
  const {route,adminData:data} = ctx;
  const page = parent(route);
  if (data.error) return ds.pageHead({title:labels[page] || 'Platform Admin'})+
    `<p class="panel form-error" role="alert">${esc(data.error)}</p>`;
  if (data.reports) return reports.render(data.reports);
  if (data.billing) return billing.render(data.billing,route);
  if (data.institution) return institution.render({...ctx,institutionData:data.institution});
  if (data.community) return (page === 'audit' ? u.link('Governance audit',auditPath,'button quiet small') : '')+
    renderConsole({...ctx,community:data.community});
  if (data.overview) return overview(data.overview);
  if (data.detail) {
    if (page === 'cms') return releaseDetail(data.detail);
    if (page === 'activity-catalog') return practiceDetail(data.detail);
    return page === 'users' ? accountDetail(data.detail) : resourceDetail(page,data.detail);
  }
  if (!data.directory) return ds.pageHead({title:'Legacy Admin page',lead:'This feature is pending server integration.',
    actions:u.link('Back to Overview','admin/overview','button primary')});
  const {items,hasMore} = data.directory;
  const heading = ds.pageHead({title:page === 'audit' ? 'Governance audit' : labels[page],actions:page === 'audit' ?
    u.link('Community decision history','admin/audit') : page === 'institutions' ?
      u.link('Institution Review','admin/organizations') : ''});
  let content;
  if (page === 'audit') content = `<form class="iw-card" data-form="admin-filter">
    ${u.select('kind','Record type',[['','All record types'],...Object.entries(types)],route.query.get('kind') || '')}
    <button class="button quiet">Apply filters</button></form>`+ds.panel({title:'Platform Admin decisions',body:history(items,true)});
  else if (page === 'users') content = filters(route,accountStatuses,'Search by name, exact email or account ID')+
    directory(['Account','Status','Email confirmed',''],items.map(row=>[
      esc(row.displayName)+(row.isAdmin ? ' · Platform Admin' : ''),esc(row.status),row.emailConfirmed ? 'Yes' : 'No',
      u.link('View account','admin/users/'+row.id,'button quiet small')
    ]));
  else if (page === 'institutions') content = filters(route,institutionStatuses,'Search Institutions')+
    directory(['Institution','Location','Status'],items.map(row=>[esc(row.name),
      esc([row.headquartersCity,row.countryCode].filter(Boolean).join(', ')),esc(row.status)]));
  else if (page === 'cms') content = u.note(contentPending)+filters(route,contentStatuses,'Search target code')+
    directory(['Target code','Version','Status','Published',''],items.map(row=>[esc(row.targetCode),row.versionNo,
      esc(row.status),esc(sqlDate(row.publishedAtUtc)),u.link('View release','admin/cms/'+row.id,'button quiet small')]));
  else if (page === 'activity-catalog') content = u.note(practicePending)+filters(route,practiceStatuses,'Search title, code or family')+
    directory(['Practice','Family','Status','Source',''],items.map(row=>[esc(row.title),esc(family(row.family)),esc(row.status),
      row.inShippedCatalog ? (row.inSql ? 'Shipped catalog and SQL' : 'Shipped catalog') : 'SQL',
      u.link('View practice','admin/activity-catalog/'+encodeURIComponent(row.code),'button quiet small')]));
  else content = filters(route,publicationStatuses,'Search title or Institution')+
    directory(['Published resource','Owning Institution','Status','Revision',''],items.map(row=>[
      esc(row.title),esc(row.organizer),esc(state(row.status)),row.revision,
      u.link('View publication','admin/'+page+'/'+row.id,'button quiet small')
    ]));
  return heading+content+paging(route,hasMore);
}

const directory = (columns,rows,empty = 'No matching records.') => rows.length ? u.table(columns,rows.map(cells=>({cells}))) :
  `<p class="panel">${esc(empty)}</p>`;

export function submit(form,ctx) {
  if (ctx.adminData.reports) return reports.submit(form,ctx);
  if (form.dataset.form !== 'admin-filter') return;
  const base = listingPath(ctx.route);
  const params = new URLSearchParams(Object.entries(u.formValues(form)).filter(([,value])=>value.trim()));
  ctx.go(base+(params.size ? (base.includes('?') ? '&' : '?')+params : ''));
}

export function action(action,target,ctx) {
  const {adminData:data,route} = ctx;
  if (data.reports && action === 'admin-report-download') return reports.download(target,ctx);
  if (data.institution) return institution.action(action,target,{...ctx,institutionData:data.institution});
  if (data.community) return consoleAction(action,target,{...ctx,community:data.community});
  if (!data.detail || !['admin-access','admin-publication'].includes(action)) return;
  const decision = target.dataset.decision;
  const account = action === 'admin-access';
  const row = data.detail;
  const path = (account ? 'accounts/' : 'resources/'+parent(route)+'/')+route.id+'/'+decision;
  const title = target.textContent.trim();
  const message = account ? {
    suspend:'Current sessions will end and the account will lose protected access.',
    restore:'The account can sign in again with its retained grants.',
    'revoke-sessions':'Current sessions will end. The account can sign in again.'
  }[decision] : decision === 'suspend' ?
    'This publication will disappear from Explore. Existing participant records are kept.' :
    'The publication will return to its previous state: '+state(row.restoreTo)+'.';
  return u.modal(title,`<p>${esc(message)}</p>${u.area('reason','Reason','',true)}`,async values=>{
    await api(path,{reason:values.reason,version:row.version});
    await ctx.render();
    u.toast('Decision recorded.');
  },title);
}
