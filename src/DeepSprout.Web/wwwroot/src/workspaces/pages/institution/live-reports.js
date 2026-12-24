import * as u from '../../ui.js';
import {attendanceLabel,attendanceMethod} from '../../attendance-api.js';
import {sessionMode} from '../../session-api.js';
import {workspaceRequest} from '../../workspace-api.js';

const {esc,icon} = u;
const tabs = [['work','Work & Assignments'],['participation','Participation'],['supervisors','Supervisor Reports']];
const taskFilters = [
  ['', 'All task states'],['approvedTasks','Approved'],['pendingReviews','Pending review'],['overdue','Overdue'],
  ['submittedTasks','Has a submission'],['Submitted','Submitted (current)'],['needsRevision','Needs revision'],
  ['rejected','Rejected'],['cancelled','Cancelled'],['physicalReceipts','Physical receipts'],
  ['awaitingReceipt','Awaiting physical receipt'],['Assigned','Assigned'],['InProgress','In progress']
];
const sessionFilters = [['','All records'],['confirmed','Confirmed registrations'],['present','Present'],
  ['late','Late'],['absent','Absent'],['notRecorded','Attendance not recorded'],['excused','Accepted absence excuses'],
  ['excusesPending','Pending absence excuses'],['excusesRejected','Rejected absence excuses']];
const outdoorFilters = [['','All records'],['confirmed','Confirmed bookings'],['attended','Verified attendance'],['completed','Completed']];
const snapshotLabels = {assignments:'Assignments',assignedTasks:'Assigned tasks',approvedTasks:'Approved',
  pendingReviews:'Pending review',submittedTasks:'Tasks with a submission',needsRevision:'Needs revision',rejected:'Rejected',
  overdue:'Overdue',cancelled:'Cancelled',physicalReceipts:'Physical receipts',awaitingReceipt:'Awaiting physical receipt',
  confirmedSessionRegistrations:'Confirmed session registrations',present:'Present',late:'Late',absent:'Absent',
  acceptedExcuses:'Accepted absence excuses',outdoorBookings:'Confirmed outdoor bookings',
  outdoorAttendees:'Bookings with verified attendance',outdoorCompletions:'Outdoor completions'};
const statuses = {InProgress:'In progress',NeedsRevision:'Needs revision',NotRecorded:'Not recorded',
  Pending:'Pending approval',Queued:'Waitlisted',Offered:'Seat offered',OfferDeclined:'Offer declined',OfferExpired:'Offer expired',
  NotMet:'Criteria not met'};
const formatNumber = new Intl.NumberFormat();
const formatPercent = new Intl.NumberFormat(undefined,{style:'percent',maximumFractionDigits:1});
const n = value => formatNumber.format(value);
function date(value,zone='UTC') {
  if (!value) return '—';
  const style = {month:'short',day:'numeric',year:'numeric'};
  try {
    return new Intl.DateTimeFormat(undefined,{...style,timeZone:zone}).format(new Date(value));
  } catch {
    return new Intl.DateTimeFormat(undefined,{...style,timeZone:'UTC'}).format(new Date(value));
  }
}
const period = ({from,to}) => date(from)+' – '+date(to);
const statusText = value => statuses[value] || value || '—';
const pageSize = 8;
const tabOf = query => tabs.some(([key])=>key === query.get('tab')) ? query.get('tab') : 'work';
const same = (value,query) => value?.toLocaleLowerCase().includes(query);
const action = (label,kind,id,title) => `<button type="button" class="rp-link" data-rp-detail="${kind}" data-id="${esc(id)}"
  data-title="${esc(title)}" aria-label="${esc(label+' · '+title)}">${esc(label)} ${icon('arrow')}</button>`;
const options = (pairs,selected) => pairs.map(([value,label])=>
  `<option value="${esc(value)}"${selected === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
const listSelect = (name,label,pairs,selected) => `<label class="rp-select"><span class="sr-only">${esc(label)}</span>
  <select name="${name}" data-native>${options(pairs,selected)}</select></label>`;
const search = (label,value) => `<label class="rp-search">${icon('search')}<span class="sr-only">${esc(label)}</span>
  <input type="search" name="report-search" placeholder="${esc(label)}…" value="${esc(value)}" autocomplete="off" maxlength="160"></label>`;
const message = (title,body) => `<div class="rp-empty"><p><strong>${esc(title)}</strong></p><p>${esc(body)}</p></div>`;
const sub = value => value ? `<small>${esc(value)}</small>` : '';
const table = (heading,cols,rows) => `<div class="rp-table-scroll"><table role="table" aria-label="${esc(heading)}">
  <thead role="rowgroup"><tr role="row">${cols.map(col=>`<th scope="col" role="columnheader">${col ? esc(col) : '<span class="sr-only">Action</span>'}</th>`).join('')}</tr></thead>
  <tbody role="rowgroup">${rows.map(cells=>`<tr role="row">${cells.map((cell,i)=>`<td role="cell"${cols[i] ? ' data-label="'+esc(cols[i])+'"' : ''}>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
const filterButton = (label,value,kind) => `<button type="button" class="rp-metric" data-rp-metric="${kind}"
  ${value ? '' : 'disabled'}><span>${esc(label)}</span><strong>${n(value)}</strong></button>`;
const sum = (rows,key) => rows.reduce((total,row)=>total+row[key],0);

function criteria(query) {
  const values = new URLSearchParams();
  for (const key of ['initiative','from','to']) if (query.get(key)) values.set(key,query.get(key));
  return values;
}

function endpoint(institution,query,tab,record) {
  const data = criteria(query);
  data.set('tab',tab);
  if (record) data.set('record',record);
  return '/api/initiative-reports/institution/'+encodeURIComponent(institution)+'?'+data;
}

export const load = (route,profile) => workspaceRequest(endpoint(profile.id,route.query,tabOf(route.query)));

function state(query,tab) {
  const view = query.get('view') === 'outdoor' ? 'outdoor' : 'sessions';
  const filters = tab === 'work' ? taskFilters : view === 'outdoor' ? outdoorFilters : sessionFilters;
  const filter = query.get('filter') || '';
  return {tab,view,filter:filters.some(([key])=>key === filter) ? filter : '',term:(query.get('q') || '').slice(0,160),
    supervisor:query.get('supervisor') || '', sort:query.get('sort') || 'newest',
    page:Math.max(1,parseInt(query.get('page'),10) || 1)};
}

function path(ctx,query) {
  return ctx.workspacePath('organization/reports'+(query.size ? '?'+query : ''));
}

function selectTab(ctx,key) {
  const query = criteria(ctx.route.query);
  query.set('tab',key);
  return u.href(path(ctx,query));
}

function scopedSelect(data,query) {
  const selected = query.get('initiative') || '';
  const choices = [['','All initiatives'],...data.initiatives.map(row=>[row.id,row.title])];
  if (selected && !choices.some(([key])=>key === selected)) choices.push([selected,'Unavailable initiative']);
  return `<label class="rp-init"><span>Initiative</span><select name="initiative" data-native>${options(choices,selected)}</select></label>`;
}

export function render(ctx) {
  const {reporting:data,reportError} = ctx.institutionData;
  const query = ctx.route.query;
  const tab = tabOf(query);
  const emptyData = {initiatives:ctx.institutionData.initiatives || [],from:query.get('from'),to:query.get('to'),today:''};
  const visible = state(query,tab);
  const records = data && (tab === 'work' ? workTop(data.content) : tab === 'participation' ? participationTop(data.content) : '');
  const controlsData = data || emptyData;
  return `<div class="rp" data-rp>
    <header class="rp-header"><p class="eyebrow">DeepSprout · Institution workspace</p><h1>Reports</h1></header>
    <form class="rp-scope" data-form="institution-report-period" autocomplete="off">
      ${scopedSelect(controlsData,query)}
      <fieldset><legend>Reporting period <small>(UTC)</small></legend><div class="rp-range">
        <label><span>From</span><input type="date" name="from" value="${esc(controlsData.from)}" max="${esc(controlsData.today)}" required></label>
        <label><span>To</span><input type="date" name="to" value="${esc(controlsData.to)}" max="${esc(controlsData.today)}" required></label>
      </div></fieldset>
      <button class="button primary rp-apply" type="submit">Apply</button>
      <p class="form-error rp-form-error" role="alert"></p>
    </form>
    <nav class="rp-tabs" data-tabs aria-label="Report sections">${tabs.map(([key,label])=>
      `<a href="${esc(selectTab(ctx,key))}"${key === tab ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav>
    ${data ? `${records}<section class="rp-panel rp-records" aria-labelledby="report-list-heading">
      ${tab === 'participation' ? participationHeading() : ''}
      <div class="rp-toolbar" data-rp-toolbar>${toolbar(data.content,visible)}</div>
      <p class="sr-only" data-rp-announce role="status"></p>
      <div data-rp-results>${results(data.content,visible)}</div>
    </section>` : `<div class="rp-panel" role="alert">${message('Reports could not be loaded',reportError)}
      <button class="button quiet" type="button" data-action="rp-retry">Try again</button></div>`}
    </div>`;
}

function workTop({metrics}) {
  if (!metrics.assignedTasks) return '';
  const overdue = metrics.overdue;
  return `<div class="rp-summary rp-work-summary">
    <section class="rp-panel rp-work-counts" aria-label="Assigned task summary">
      ${filterButton('Assigned tasks',metrics.assignedTasks,'assignedTasks')}
      ${filterButton('Approved',metrics.approvedTasks,'approvedTasks')}
      ${filterButton('Pending review',metrics.pendingReviews,'pendingReviews')}
    </section>
    <aside class="rp-panel rp-alert-panel" aria-label="Overdue work">
      <div class="rp-alert${overdue ? ' has-overdue' : ''}">${icon(overdue ? 'alert' : 'check')}
      <strong>${overdue ? n(overdue)+' overdue '+(overdue === 1 ? 'task' : 'tasks') : 'No overdue tasks'}</strong>
      ${overdue ? `<button class="rp-link" type="button" data-rp-metric="overdue">View tasks ${icon('arrow')}</button>` : ''}</div>
    </aside></div>`;
}

const line = (label,value,filter,view,tone='') => `<button type="button" class="rp-count-line ${tone}" data-rp-metric="${filter}"
  data-view="${view}"${value ? '' : ' disabled'}><span>${esc(label)}</span><strong>${n(value)}</strong></button>`;
const progress = (value,max,label) => max ?
  `<progress class="rp-progress" value="${value}" max="${max}" aria-label="${esc(label)}"></progress>` : '<span class="rp-progress-empty"></span>';
function outdoorLine(label,filter,value,confirmed) {
  return `<button type="button" class="rp-outdoor-line" data-rp-metric="${filter}" data-view="outdoor"${value ? '' : ' disabled'}>
    <span>${esc(label)}</span>${progress(value,confirmed,label)}<strong>${n(value)} / ${n(confirmed)}</strong></button>`;
}

function participationTop({sessions,outdoor}) {
  if (!sessions.length && !outdoor.length) return '';
  const present = sum(sessions,'present'), late = sum(sessions,'late'), absent = sum(sessions,'absent');
  const recorded = present+late+absent;
  const confirmed = sum(outdoor,'confirmed');
  return `<div class="rp-summary rp-participation-summary">
    <section class="rp-panel"><h2>Session attendance</h2>
      ${sessions.length ? `<div class="rp-attendance">
        ${filterButton('Confirmed registrations',sum(sessions,'confirmed'),'confirmed')}
        <div class="rp-rate"><strong>${recorded ? formatPercent.format((present+late)/recorded) : '—'}</strong><span>Attendance rate</span></div>
        <div class="rp-attendance-states">
          ${line('Present',present,'present','sessions','is-present')}
          ${line('Late',late,'late','sessions','is-late')}
          ${line('Absent',absent,'absent','sessions','is-absent')}
        </div></div>
        <p class="rp-note">Present or late out of ${n(recorded)} recorded attendance marks.</p>
        <div class="rp-excused">${line('Accepted absence excuses',sum(sessions,'excused'),'excused','sessions')}</div>`
        : message('No sessions in this period','Choose a different initiative or date range.')}</section>
    <section class="rp-panel"><h2>Outdoor activities</h2>
      ${outdoor.length ? `<div class="rp-outdoor-summary">
        ${outdoorLine('Confirmed bookings','confirmed',confirmed,confirmed)}
        ${outdoorLine('Verified attendance','attended',sum(outdoor,'attended'),confirmed)}
        ${outdoorLine('Completed','completed',sum(outdoor,'completed'),confirmed)}
        </div><p class="rp-note">Attendance and completions among confirmed bookings.</p>`
        : message('No outdoor activities in this period','All initiatives includes standalone activities.')}</section>
  </div>`;
}

function participationHeading() {
  return '<h2 id="report-list-heading" class="rp-participation-heading">Participation records</h2>';
}

function toolbar(data,s) {
  if (s.tab === 'work') return `<h2 id="report-list-heading">Assignments</h2><div class="rp-tools">
    ${search('Search assignments',s.term)}${listSelect('report-filter','Task state',taskFilters,s.filter)}</div>`;
  if (s.tab === 'supervisors') {
    const authors = [...new Set(data.reports.map(row=>row.author))].sort((a,b)=>a.localeCompare(b));
    return `<div class="rp-list-title"><h2 id="report-list-heading">Received reports</h2>
      <span>${n(data.reports.length)} ${data.reports.length === 1 ? 'report' : 'reports'}</span></div>
      <div class="rp-tools">${search('Search reports',s.term)}
        ${listSelect('report-supervisor','Supervisor',[['','All supervisors'],...authors.map(name=>[name,name])],s.supervisor)}
        ${listSelect('report-sort','Sort reports',[['newest','Newest received'],['oldest','Oldest received']],s.sort)}</div>`;
  }
  const outdoor = s.view === 'outdoor';
  return `<div class="rp-segments" role="group" aria-label="Participation record type">
    <button type="button" data-rp-view="sessions" aria-pressed="${!outdoor}">Sessions</button>
    <button type="button" data-rp-view="outdoor" aria-pressed="${outdoor}">Outdoor activities</button></div>
    <div class="rp-tools">${search(outdoor ? 'Search outdoor activities' : 'Search sessions',s.term)}
      ${listSelect('report-filter','Participation evidence',outdoor ? outdoorFilters : sessionFilters,s.filter)}</div>`;
}

function workRows(data,s) {
  const term = s.term.trim().toLocaleLowerCase();
  const rows = data.assignments.filter(row=>same([row.title,row.initiative,row.groupName,...row.supervisors].join(' '),term) &&
    (!s.filter || row.metrics[s.filter] > 0 || row.taskStatuses.includes(s.filter)));
  return {rows,empty:!data.assignments.length, label:'assignments',cols:['Assignment','Initiative / Group','Initiative supervisors','Approved / Assigned','Pending review',''],
    row: item => [`<strong>${esc(item.title)}</strong>`,esc(item.initiative)+sub(item.groupName),
      esc(item.supervisors.join(', ') || '—'),`<div class="rp-ratio">${progress(item.metrics.approvedTasks,item.metrics.assignedTasks,
        'Approved tasks for '+item.title)}<span>${n(item.metrics.approvedTasks)} / ${n(item.metrics.assignedTasks)}</span></div>`,
      n(item.metrics.pendingReviews),action('View details','work',item.id,item.title)]};
}

function participationRows(data,s) {
  const outdoor = s.view === 'outdoor';
  const source = outdoor ? data.outdoor : data.sessions;
  const term = s.term.trim().toLocaleLowerCase();
  const more = !outdoor && ['notRecorded','excused','excusesPending','excusesRejected'].includes(s.filter);
  return {rows:source.filter(row=>same([row.title,row.initiative].join(' '),term) && (!s.filter || row[s.filter] > 0)),
    empty:!source.length,label:outdoor ? 'outdoor activities' : 'sessions',
    cols:outdoor ? ['Outdoor activity','Initiative','Date','Confirmed','Verified attendance','Completed',''] :
      ['Session','Initiative','Date','Confirmed','Present','Late','Absent',
        ...(more ? [sessionFilters.find(([key])=>key === s.filter)[1]] : []),''],
    row: item => [`<strong>${esc(item.title)}</strong>`+sub(item.status === 'Cancelled' ? 'Cancelled' : ''),
      esc(item.initiative || 'Standalone activity'),esc(date(item.startsAtUtc,item.timeZoneId)),n(item.confirmed),
      ...(outdoor ? [n(item.attended),n(item.completed)] : [n(item.present),n(item.late),n(item.absent)]),
      ...(more ? [n(item[s.filter])] : []),
      action('View details',outdoor ? 'outdoor' : 'session',item.id,item.title)]};
}

function reportRows(data,s) {
  const term = s.term.trim().toLocaleLowerCase();
  const rows = data.reports.filter(row=>(!s.supervisor || row.author === s.supervisor) &&
    same(['Supervisor summary',row.author,row.initiative,...row.groups].join(' '),term))
    .sort((a,b)=>(Date.parse(a.submittedAtUtc || 0)-Date.parse(b.submittedAtUtc || 0))*(s.sort === 'oldest' ? 1 : -1)
      || a.id.localeCompare(b.id));
  return {rows,empty:!data.reports.length,label:'reports',cols:['Report title','Supervisor','Initiative / Group','Reporting period','Received',''],
    row: item => ['<strong>Supervisor summary</strong>',esc(item.author),esc(item.initiative)+sub(item.groups.join(', ')),
      esc(period(item)),esc(date(item.submittedAtUtc)),action('View report','supervisors',item.id,'Supervisor summary by '+item.author)]};
}

function paginate(total,page,label) {
  const last = Math.ceil(total/pageSize);
  const singular = {'outdoor activities':'outdoor activity',assignments:'assignment',sessions:'session',reports:'report',records:'record'};
  const range = last === 1 ? n(total)+' '+(total === 1 ? singular[label] : label) :
    `${n((page-1)*pageSize+1)}–${n(Math.min(page*pageSize,total))} of ${n(total)} ${label}`;
  return `<div class="rp-footer"><span>${range}</span>${last > 1 ? `<nav aria-label="Record pages">
    <button type="button" data-rp-page="${page-1}" aria-label="Previous page"${page === 1 ? ' disabled' : ''}>${icon('arrow')}</button>
    <span>Page ${n(page)} of ${n(last)}</span>
    <button type="button" data-rp-page="${page+1}" aria-label="Next page"${page === last ? ' disabled' : ''}>${icon('arrow')}</button>
    </nav>` : ''}</div>`;
}

function results(data,s) {
  const {rows,empty,label,cols,row} = (s.tab === 'work' ? workRows : s.tab === 'participation' ? participationRows : reportRows)(data,s);
  s.page = Math.min(s.page,Math.ceil(rows.length/pageSize) || 1);
  if (empty) {
    const detail = s.tab === 'supervisors' ? 'Submitted supervisor summaries appear here when their reporting periods overlap your selection.' :
      'Choose a different initiative or reporting period.';
    return message('No '+label+' in this period',detail);
  }
  if (!rows.length) return message('No matching '+label,'Try a different search or filter.')+
    '<button class="rp-link rp-clear" type="button" data-rp-clear>Clear filters</button>';
  return table(label,cols,rows.slice((s.page-1)*pageSize,s.page*pageSize).map(row))+paginate(rows.length,s.page,label);
}

export function submit(form,ctx) {
  const values = new FormData(form);
  if (values.get('from') > values.get('to')) throw new Error('The end date must be on or after the start date.');
  const query = new URLSearchParams({tab:tabOf(ctx.route.query)});
  for (const key of ['initiative','from','to']) if (values.get(key)) query.set(key,values.get(key));
  if (ctx.route.query.get('view') === 'outdoor') query.set('view','outdoor');
  ctx.go('organization/reports?'+query);
}

export function mount(ctx) {
  const root = document.querySelector('[data-rp]');
  const data = ctx.institutionData.reporting?.content;
  if (!root || !data) return;
  const s = state(ctx.route.query,tabOf(ctx.route.query));
  const result = root.querySelector('[data-rp-results]');
  const tools = root.querySelector('[data-rp-toolbar]');
  const redraw = ({rebuild=false,focus}={}) => {
    if (rebuild) tools.innerHTML = toolbar(data,s);
    result.innerHTML = results(data,s);
    const query = criteria(ctx.route.query);
    query.set('tab',s.tab);
    for (const [key,value] of Object.entries({view:s.view === 'outdoor' ? s.view : '',filter:s.filter,q:s.term,
      supervisor:s.supervisor,sort:s.sort === 'oldest' ? s.sort : '',page:s.page > 1 ? s.page : ''})) {
      if (value) query.set(key,value);
    }
    // Keep the active tab's link and browser history aligned with local list state.
    const hash = u.href(path(ctx,query));
    history.replaceState(history.state,'',hash);
    root.querySelector('[aria-current="page"]').setAttribute('href',hash);
    root.querySelector('[data-rp-announce]').textContent =
      result.querySelector('.rp-footer > span, .rp-empty strong')?.textContent || '';
    if (focus) root.querySelector(focus)?.focus({preventScroll:true});
  };
  root.addEventListener('input',event=>{
    if (event.target.name !== 'report-search') return;
    s.term = event.target.value;
    s.page = 1;
    redraw();
  });
  root.addEventListener('change',event=>{
    const key = {'report-filter':'filter','report-supervisor':'supervisor','report-sort':'sort'}[event.target.name];
    if (!key) return;
    s[key] = event.target.value;
    s.page = 1;
    redraw();
  });
  root.addEventListener('click',event=>{
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const d = button.dataset;
    if (d.rpDetail) {
      void openDetails(ctx,d,s.filter,button);
    } else if (d.rpView) {
      s.view = d.rpView;
      s.filter = '';
      s.term = '';
      s.page = 1;
      redraw({rebuild:true,focus:`[data-rp-view="${d.rpView}"]`});
    } else if (d.rpMetric) {
      if (s.tab === 'participation') s.view = d.view || 'sessions';
      s.filter = d.rpMetric === 'assignedTasks' ? '' : d.rpMetric;
      s.term = '';
      s.page = 1;
      redraw({rebuild:true,focus:'[name="report-filter"]'});
      root.querySelector('.rp-records').scrollIntoView({block:'nearest'});
    } else if (d.rpPage) {
      s.page = Number(d.rpPage);
      redraw({focus:`[data-rp-page="${s.page+(button.getAttribute('aria-label') === 'Next page' ? 1 : -1)}"]:enabled`});
      if (!root.contains(document.activeElement)) {
        const heading = root.querySelector('#report-list-heading');
        heading.tabIndex = -1;
        heading.focus({preventScroll:true});
      }
    } else if ('rpClear' in d) {
      s.term = s.filter = s.supervisor = '';
      s.page = 1;
      redraw({rebuild:true,focus:'[name="report-search"]'});
    }
  });
}
function facts(values) {
  return `<dl class="rp-facts">${values.filter(([,value])=>value != null && value !== '').map(([label,value])=>
    `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
}

function prose(sections) {
  return sections.filter(([,value])=>String(value ?? '').trim()).map(([title,value])=>
    `<section class="rp-prose"><h3>${esc(title)}</h3><p>${esc(value)}</p></section>`).join('');
}

function narratives(report,first='Summary') {
  const source = report.narrative || {};
  return prose([[first,source.observations],['Issues',source.issues],['Recommendations',source.recommendations],
    ['Supervisor review',report.review?.note],['Correction',report.review?.correction]]);
}

function snapshot(saved) {
  if (!saved?.metrics) return '';
  const entries = metric => Object.entries(metric || {}).filter(([key,val])=>snapshotLabels[key] && val != null)
    .map(([key,val])=>[snapshotLabels[key],n(val)]);
  return `<details class="rp-disclosure"><summary>Metrics at submission</summary>
    <p class="rp-note">${esc(date(saved.asOfUtc))}${saved.assignmentIds?.length ? ' · '+n(saved.assignmentIds.length)+' source assignments' : ''}</p>
    ${facts(entries(saved.metrics))}${saved.participation ? '<h3>Participation at submission</h3>'+facts(entries(saved.participation)) : ''}
    </details>`;
}

function reportDetail(data) {
  const item = data.heading;
  return facts([['Supervisor',item.author],['Initiative',item.initiative],['Included groups',item.groups.join(', ')],
    ['Reporting period',period(item)],['Received',date(item.submittedAtUtc)]])+narratives(data)+snapshot(data.snapshot)+
    (data.children.length ? `<section class="rp-prose"><h3>Included Coach reports</h3>
      ${data.children.map(child=>`<details class="rp-disclosure"><summary>${esc(child.groupName)} · ${esc(child.author)}</summary>
      ${facts([['Reporting period',period(child)]])}${narratives(child,'Observations')}${snapshot(child.snapshot)}</details>`).join('')}</section>` : '');
}

function recordList(title,label,choices,selected,columns,rowData,match,view) {
  const markup = `<section class="rp-detail-records" aria-label="${esc(title)}"><header class="rp-toolbar">
    <h3>${esc(title)}</h3>${listSelect('rp-detail-filter',label,choices,selected)}</header>
    <p class="sr-only" data-rp-detail-announce role="status"></p><div data-rp-detail-results></div></section>`;
  return {markup,mount(body) {
    const select = body.querySelector('[name="rp-detail-filter"]');
    const results = body.querySelector('[data-rp-detail-results]');
    const announce = body.querySelector('[data-rp-detail-announce]');
    let page = 1;
    const draw = () => {
      const rows = rowData.filter(row=>!select.value || match(row,select.value));
      page = Math.min(page,Math.ceil(rows.length/pageSize) || 1);
      results.innerHTML = rows.length ? table(title,columns,rows.slice((page-1)*pageSize,page*pageSize).map(view))+
        paginate(rows.length,page,'records') : message('No records to show',rowData.length ? 'Choose a different filter.' : 'There are no records for this item.');
      announce.textContent = n(rows.length)+' records';
    };
    select.addEventListener('change',()=>{page = 1;draw();});
    results.addEventListener('click',event=>{
      const button = event.target.closest('[data-rp-page]');
      if (!button) return;
      const direction = Number(button.dataset.rpPage) > page ? 1 : -1;
      page = Number(button.dataset.rpPage);
      draw();
      (results.querySelector(`[data-rp-page="${page+direction}"]:enabled`) || select).focus({preventScroll:true});
    });
    draw();
  }};
}

function matchesTask(row,filter) {
  switch (filter) {
    case 'approvedTasks': return row.status === 'Approved';
    case 'pendingReviews': return row.pendingReview;
    case 'needsRevision': return row.status === 'NeedsRevision';
    case 'rejected': return row.status === 'Rejected';
    case 'cancelled': return row.status === 'Cancelled';
    case 'submittedTasks': return row.attempts > 0;
    case 'overdue': return row.overdue;
    case 'physicalReceipts': return row.physicalReceipts > 0;
    case 'awaitingReceipt': return row.awaitingReceipt;
    default: return row.status === filter;
  }
}

function matchesSession(row,filter) {
  if (filter === 'confirmed') return row.registration === 'Confirmed';
  if (filter === 'excused') return row.status === 'Absent' && row.excuse === 'Accepted';
  if (filter === 'notRecorded') return row.status === 'NotRecorded';
  if (filter === 'excusesPending') return row.status === 'Absent' && ['Submitted','Recommended','MoreInfo'].includes(row.excuse);
  if (filter === 'excusesRejected') return row.status === 'Absent' && row.excuse === 'Rejected';
  return row.status.toLowerCase() === filter;
}

function operationalLink(ctx,label,destination) {
  return `<a class="rp-link" href="${esc(u.href(ctx.workspacePath(destination)))}">${esc(label)} ${icon('arrow')}</a>`;
}

function detailContent(data,kind,filter,id,ctx) {
  if (kind === 'supervisors') return {markup:reportDetail(data)};
  let list, intro;
  if (kind === 'work') {
    const row = data.heading;
    intro = facts([['Initiative',row.initiative],['Group',row.groupName],['Initiative supervisors',row.supervisors.join(', ') || '—'],
      ['Assignment state',statusText(row.status)],['Due date',date(row.dueAtUtc,'Asia/Amman')],
      ['Approved / Assigned',n(row.metrics.approvedTasks)+' / '+n(row.metrics.assignedTasks)],['Pending review',n(row.metrics.pendingReviews)]])+
      prose([['Assignment instructions',data.instructions]]);
    list = recordList('Assigned tasks','Task state',taskFilters,filter,
      ['Student','Task state','Attempts','Physical receipts'],data.rows,matchesTask,
      row => [esc(row.student),esc(statusText(row.status))+sub(row.awaitingReceipt ? 'Awaiting physical receipt' :
        row.pendingReview ? 'Pending review' : row.overdue ? 'Overdue' : ''),n(row.attempts),n(row.physicalReceipts)]);
  } else if (kind === 'session') {
    intro = facts([['Initiative',data.initiative],['Date',date(data.startsAtUtc,data.timeZoneId)],['Session state',data.status],
      ['Attendance required',data.attendanceRequired ? 'Yes' : 'No']])+
      `<div class="rp-detail-links">
        ${operationalLink(ctx,'Open attendance history','organization/attendance/'+id+'?initiative='+data.initiativeId)}
        ${operationalLink(ctx,'Open excuse requests','organization/excuses?initiative='+data.initiativeId)}</div>`;
    list = recordList('Session roster','Attendance evidence',sessionFilters,filter,
      ['Participant','Registration','Mode','Attendance','Method','Excuse'],data.rows,matchesSession,
      row=>[esc(row.participant),esc(statusText(row.registration)),esc(sessionMode(row.mode)),
        esc(attendanceLabel(row.status,row.excuse)),esc(attendanceMethod(row.method) || '—'),esc(statusText(row.excuse))]);
  } else {
    intro = facts([['Initiative',data.initiative || 'Standalone activity'],['Date',date(data.startsAtUtc,data.timeZoneId)],
      ['Activity state',data.status]])+
      `<div class="rp-detail-links">${operationalLink(ctx,'Open bookings','organization/activities/'+id+'?tab=bookings')}
        ${operationalLink(ctx,'Open attendance','organization/activities/'+id+'?tab=attendance')}
        ${data.kind === 'Camp' ? operationalLink(ctx,'Open completion decisions','organization/activities/'+id+'?tab=completion') : ''}</div>`;
    list = recordList('Activity bookings','Booking evidence',outdoorFilters,filter,
      ['Participant','Booking state','Verified attendance','Completion'],data.rows,
      (row,key)=>row.status === 'Confirmed' && (key === 'confirmed' || key === 'attended' && row.attended ||
        key === 'completed' && row.completion === 'Completed'),
      row=>[esc(row.participant),esc(statusText(row.status)),row.attended ? 'Verified' : '—',
        esc(row.completion === 'Pending' ? 'Pending verification' : statusText(row.completion))]);
  }
  return {markup:intro+list.markup,mount:list.mount};
}

async function openDetails(ctx,{rpDetail:kind,id,title},filter,trigger) {
  const dialog = document.getElementById('workspace-dialog');
  const heading = document.getElementById('dialog-title');
  const modalTitle = kind === 'supervisors' ? 'Supervisor summary' : title;
  u.modal(modalTitle,'<div class="rp-modal"><p role="status">Loading details…</p></div>',null,'Close',{readonly:true,wide:true});
  const body = dialog.querySelector('.rp-modal');
  const navigation = new AbortController();
  for (const type of ['popstate','workspace-navigate']) window.addEventListener(type,()=>dialog.close(),{signal:navigation.signal});
  dialog.addEventListener('close',()=>{
    navigation.abort();
    trigger.focus({preventScroll:true});
  },{once:true});
  body.addEventListener('click',event=>{
    if (event.target.closest('a[href^="/workspaces/"]')) dialog.close();
  });
  const query = criteria(ctx.route.query);
  const current = ctx.institutionData.reporting;
  query.set('from',current.from);
  query.set('to',current.to);
  const loadDetails = async () => {
    body.innerHTML = '<p role="status">Loading details…</p>';
    try {
      const {content} = await workspaceRequest(endpoint(ctx.institutionData.profile.id,query,kind,id));
      if (!dialog.open || !body.isConnected) return;
      heading.textContent = kind === 'supervisors' ? modalTitle : content.heading?.title || content.title || title;
      const detail = detailContent(content,kind,filter,id,ctx);
      body.innerHTML = detail.markup;
      detail.mount?.(body);
    } catch (error) {
      if (!dialog.open || !body.isConnected) return;
      body.innerHTML = `<div role="alert">${message('Details could not be loaded',error.message)}</div>
        <button class="button quiet" type="button">Try again</button>`;
      const retry = body.querySelector('button');
      retry.addEventListener('click',loadDetails,{once:true});
      retry.focus();
    }
  };
  await loadDetails();
}

