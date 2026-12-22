/**
 * Live Supervisor and Institution Representative dashboards.
 *
 * Every number is read from /api/workspace-dashboard (or the existing group
 * management API) for the signed-in account's authorized scope. Tabs, the
 * attendance range, the initiative filter and the selected week are URL state,
 * so reload, back/forward and direct links show the same view.
 */
import * as u from '../ui.js';
import {workspaceRequest} from '../workspace-api.js';
import {sessionMode} from '../session-api.js';
import * as groupsApi from './institution/groups-live.js';

const esc = u.esc;
const ZONE = 'Asia/Amman';
const RANGES = [['4','Last 4 weeks'],['8','Last 8 weeks'],['12','Last 12 weeks'],['0','All completed weeks']];
const dashboardRequest = path => workspaceRequest('/api/workspace-dashboard/'+path);

/* ------------------------------------------------------------------ formatting */

const plural = (n, one, many = one+'s') => `${n} ${n === 1 ? one : many}`;
const pct = (part, whole) => whole ? Math.round(part / whole * 100) : null;
const share = (part, whole) => whole ? (part / whole * 100).toFixed(3)+'%' : '0%';
const zoned = (value, options) => new Intl.DateTimeFormat('en-GB', {timeZone:ZONE, ...options}).format(new Date(value));
const dayKey = value => new Intl.DateTimeFormat('en-CA', {timeZone:ZONE, year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date(value));
const fullDate = value => zoned(value, {weekday:'long', day:'numeric', month:'long', year:'numeric'});
const shortDate = value => zoned(value, {day:'numeric', month:'short'});
const timeOf = value => zoned(value, {hour:'2-digit', minute:'2-digit', hour12:false});
function relativeDay(value, now) {
  const day = dayKey(value), today = dayKey(now), tomorrow = dayKey(new Date(now).getTime() + 86400000);
  return day === today ? 'Today' : day === tomorrow ? 'Tomorrow' : zoned(value, {weekday:'short', day:'numeric', month:'short'});
}
// Calendar dates (yyyy-mm-dd) are shown as dates, without a time-zone shift.
const calendar = (iso, options) => new Intl.DateTimeFormat('en-GB', {timeZone:'UTC', ...options}).format(new Date(iso+'T12:00:00Z'));
export function weekLabel(start, end) {
  const [a, b] = [start, end].map(value => new Date(value+'T12:00:00Z'));
  const thisYear = new Date().getUTCFullYear();
  const year = a.getUTCFullYear() !== b.getUTCFullYear() || b.getUTCFullYear() !== thisYear;
  if (a.getUTCMonth() === b.getUTCMonth() && !year) return `${a.getUTCDate()}–${calendar(end, {day:'numeric', month:'short'})}`;
  const options = {day:'numeric', month:'short', ...(year ? {year:'numeric'} : {})};
  return `${calendar(start, options)} – ${calendar(end, options)}`;
}

/* ------------------------------------------------------------------ shared pieces */

/** Dashboard header: compact title, scope line, date and one primary action. */
function header({title, scope, action = '', now}) {
  return `<header class="db-head"><div class="db-head-copy"><h1>${esc(title)}</h1><div class="db-scope">${scope}</div></div>
    <div class="db-head-side">${action}<p class="db-today">${u.icon('calendar')}<time datetime="${esc(dayKey(now))}">${esc(fullDate(now))}</time></p></div></header>`;
}

/** Horizontal tabs. Links keep URL history; app.js keeps focus and scroll on tab changes. */
function tabs(items, current) {
  return `<nav class="db-tabs" aria-label="Dashboard sections"><ul>${items.map(([key, label, path]) =>
    `<li><a href="${u.href(path)}" ${key === current ? 'aria-current="page"' : ''}>${esc(label)}</a></li>`).join('')}</ul></nav>`;
}

/** Compact KPI strip: one row of label / value / note cells. */
function kpis(items) {
  return `<dl class="db-kpis">${items.map(item => `<div class="db-kpi${item.tone ? ' tone-'+item.tone : ''}">
    <dt>${esc(item.label)}</dt><dd><span class="db-kpi-value">${item.value}</span>
    ${item.note ? `<span class="db-kpi-note" title="${esc(item.note)}">${esc(item.note)}</span>` : ''}</dd></div>`).join('')}</dl>`;
}
const fraction = (value, of) => `${esc(value)}<small>/${esc(of)}</small>`;

function sectionHead(title, {lead = '', link = '', count = null, id = ''} = {}) {
  return `<div class="db-section-head"><div><h2 ${id ? `id="${esc(id)}"` : ''}>${esc(title)}${count !== null ? ` <span class="db-count">${esc(plural(count, 'item'))}</span>` : ''}</h2>
    ${lead ? `<p>${esc(lead)}</p>` : ''}</div>${link}</div>`;
}
const textLink = (label, path) => `<a class="db-link" href="${u.href(path)}">${esc(label)}</a>`;

/**
 * Needs-your-attention list, most time-sensitive first. A featured item (open
 * check-in or a staffing gap due soon) leads with its own primary action.
 */
function attention(items, empty) {
  if (!items.length) return `<div class="db-panel db-calm" role="status">${u.icon('check')}<div><strong>You're all caught up.</strong><p>${esc(empty)}</p></div></div>`;
  return `<ol class="db-panel db-attention">${items.map(item => item.featured ? `<li class="db-feature">
      <span class="db-icon" aria-hidden="true">${u.icon(item.icon)}</span>
      <div class="db-feature-copy"><p class="db-feature-when">${esc(item.when)}</p><h3>${esc(item.title)}</h3><p>${esc(item.meta)}</p></div>
      ${item.progress ? progress(item.progress) : ''}
      <a class="button primary" href="${u.href(item.href)}">${esc(item.action)}</a></li>` :
    `<li><span class="db-icon" aria-hidden="true">${u.icon(item.icon)}</span>
      <div><h3>${esc(item.title)}</h3><p>${esc(item.meta)}</p></div>
      ${item.count !== undefined ? `<span class="db-badge${item.tone ? ' tone-'+item.tone : ''}" aria-label="${esc(plural(item.count, item.unit || 'item'))}">${esc(item.count)}</span>` : ''}
      <a class="db-action" href="${u.href(item.href)}">${esc(item.action)}<span class="sr-only">: ${esc(item.title)}</span></a></li>`).join('')}</ol>`;
}
function progress({done, total, label}) {
  const dots = total <= 40 ? `<span class="db-dots" aria-hidden="true">${Array.from({length:total}, (_, i) => `<i class="${i < done ? 'is-on' : ''}"></i>`).join('')}</span>` :
    `<span class="db-meter" aria-hidden="true"><i style="width:${share(done, total)}"></i></span>`;
  return `<div class="db-progress"><strong>${esc(done)}<small>/${esc(total)}</small></strong>${dots}<span>${esc(label)}</span></div>`;
}

const STATES = {InProgress:['In progress','live'], CheckInOpen:['Check-in open','live'], Scheduled:['Scheduled','neutral'], NeedsSupervisor:['Needs supervisor','attention']};
/** Vertical timeline of today's and upcoming sessions. */
function schedule(rows, now, link, {showInitiative = false} = {}) {
  if (!rows.length) return `<div class="db-panel db-empty"><p>No upcoming sessions are scheduled.</p></div>`;
  return `<ol class="db-panel db-timeline">${rows.map(row => {
    const state = row.needsSupervisor && row.state === 'Scheduled' ? 'NeedsSupervisor' : row.state;
    const [label, tone] = STATES[state];
    const place = row.mode === 'Online' ? 'Online' : row.venue || sessionMode(row.mode);
    const meta = [showInitiative ? row.initiative : '', place].filter(Boolean).join(' · ');
    const today = dayKey(row.startsAtUtc) === dayKey(now);
    return `<li class="${today ? 'is-today' : ''}"><time datetime="${esc(row.startsAtUtc)}"><strong>${esc(relativeDay(row.startsAtUtc, now))}</strong>
      <span>${esc(timeOf(row.startsAtUtc))}–${esc(timeOf(row.endsAtUtc))}</span></time><span class="db-node" aria-hidden="true"></span>
      <div><a href="${u.href(link(row))}">${esc(row.title)}</a><p>${esc(meta)}</p></div>
      <span class="db-chip is-${tone}">${esc(label)}</span>${row.needsSupervisor && state !== 'NeedsSupervisor' ? '<span class="db-chip is-attention">Needs supervisor</span>' : ''}</li>`;
  }).join('')}</ol>`;
}

function activity(rows, link) {
  if (!rows.length) return `<div class="db-panel db-empty"><p>No recorded activity yet.</p></div>`;
  const icons = {attendance:'check', report:'file', excuse:'mail', initiative:'layers', team:'userplus'};
  return `<ul class="db-panel db-activity">${rows.map(row => `<li><span class="db-icon is-soft" aria-hidden="true">${u.icon(icons[row.kind] || 'check')}</span>
    <div><h3>${link(row) ? `<a href="${u.href(link(row))}">${esc(row.title)}</a>` : esc(row.title)}</h3>
    <p>${esc([row.detail, shortDate(row.atUtc)].filter(Boolean).join(' · '))}</p></div></li>`).join('')}</ul>`;
}

/** Load failures stay inside the workspace shell and never fall back to sample numbers. */
function failure(message) {
  return `<div class="db-panel db-error" role="alert">${u.icon('alert')}<div><strong>This dashboard section could not be loaded.</strong>
    <p>${esc(message)}</p></div>${u.button('Try again','dash-retry',{},'button quiet small')}</div>`;
}

/* ------------------------------------------------------------------ weekly attendance */

function weeksParam(query) { const value = query.get('weeks'); return RANGES.some(([key]) => key === value) ? value : '8'; }

/** Opportunity totals: attended = present + late; rate = attended / eligible (counts are summed before dividing). */
const attended = row => row.present + row.late;

function attendanceKpis(totals) {
  const rate = pct(attended(totals), totals.eligible);
  return kpis([
    {label:'Attendance rate', value:rate === null ? '—' : esc(rate)+'%', note:totals.eligible ? `${attended(totals)} of ${totals.eligible} eligible registrations` : 'No completed sessions in this range'},
    {label:'Attended', value:esc(attended(totals)), note:`${totals.present} present · ${totals.late} late`},
    {label:'Absent', value:esc(totals.absent), note:totals.excused ? `Recorded absences · ${totals.excused} excused` : 'Recorded absences', tone:totals.absent ? 'absent' : ''},
    {label:'Not recorded', value:esc(totals.notRecorded), note:totals.notRecorded ? 'No outcome recorded yet' : 'Every outcome is recorded', tone:totals.notRecorded ? 'missing' : ''}
  ]);
}

function selectedWeek(data, query) {
  const wanted = query.get('week');
  return data.items.find(row => row.start === wanted) || data.items.find(row => row.eligible > 0) || data.items[0] || null;
}

function weekRow(row, selected) {
  const label = weekLabel(row.start, row.end);
  if (!row.eligible) return `<li><button type="button" class="db-week is-empty" data-action="dash-week" data-week="${esc(row.start)}" aria-pressed="${row === selected}">
    <span class="db-week-label"><strong>${esc(label)}</strong><small>No completed sessions</small></span>
    <span class="db-week-bar is-none"><span>No data</span></span><span class="db-week-value"><strong>—</strong></span></button></li>`;
  const rate = pct(attended(row), row.eligible);
  const summary = `${label}: ${rate}% attended, ${attended(row)} of ${row.eligible} eligible registrations; ${row.present} present, ${row.late} late, ${row.absent} absent, ${row.notRecorded} not recorded`;
  return `<li><button type="button" class="db-week" data-action="dash-week" data-week="${esc(row.start)}" aria-pressed="${row === selected}" aria-label="${esc(summary)}">
    <span class="db-week-label"><strong>${esc(label)}</strong><small>${esc(plural(row.eligible, 'registration'))} · ${esc(plural(row.sessions, 'session'))}</small></span>
    <span class="db-week-bar" aria-hidden="true"><i class="is-attended" style="width:${share(attended(row), row.eligible)}"></i><i class="is-absent" style="width:${share(row.absent, row.eligible)}"></i><i class="is-missing" style="width:${share(row.notRecorded, row.eligible)}"></i></span>
    <span class="db-week-value" aria-hidden="true"><strong>${esc(rate)}%</strong><small>${esc(attended(row))} / ${esc(row.eligible)}</small></span></button></li>`;
}

function weekDetail(row, link, active) {
  if (!row) return '';
  const label = weekLabel(row.start, row.end);
  const cells = item => {
    const rate = pct(attended(item), item.eligible);
    return `<td>${esc(item.sessions)}</td><td>${esc(item.eligible)}</td><td>${esc(item.present)}</td><td>${esc(item.late)}</td>
      <td>${esc(item.absent)}${item.excused ? `<small> (${esc(item.excused)} excused)</small>` : ''}</td><td>${esc(item.notRecorded)}</td><td><strong>${rate === null ? '—' : esc(rate)+'%'}</strong></td>`;
  };
  // Initiatives with no completed sessions anywhere in the selected range are left out of the breakdown.
  const listed = row.initiatives.filter(item => active.has(item.id));
  const rows = listed.length ? listed : row.initiatives;
  const table = `<div class="db-table" role="region" aria-label="${esc('Attendance for the week of '+label)}" tabindex="0"><table>
    <thead><tr><th scope="col">Initiative</th><th scope="col">Sessions</th><th scope="col">Eligible</th><th scope="col">Present</th><th scope="col">Late</th><th scope="col">Absent</th><th scope="col">Not recorded</th><th scope="col">Rate</th></tr></thead>
    <tbody>${rows.map(item => `<tr><th scope="row"><a href="${u.href(link(item.id))}">${esc(item.title)}</a></th>${cells(item)}</tr>`).join('')}</tbody>
    ${row.initiatives.length > 1 ? `<tfoot><tr><th scope="row">All initiatives</th>${cells(row)}</tr></tfoot>` : ''}</table></div>`;
  return `<div class="db-section-head"><div><h2 id="db-week-detail-title">Week detail · ${esc(label)}</h2><p>${esc(calendar(row.start, {weekday:'long', day:'numeric', month:'long'}))} to ${esc(calendar(row.end, {weekday:'long', day:'numeric', month:'long', year:'numeric'}))}</p></div>
    ${rows.length === 1 ? textLink('Open attendance', link(rows[0].id)) : ''}</div>
    ${row.eligible ? table : `<div class="db-panel db-empty"><p>No completed sessions required attendance in this week.</p></div>`}`;
}

/**
 * The weekly attendance view shared by both workspaces. `filters` holds the
 * range select and, for Representatives, the initiative select.
 */
let weekLink = () => '', weekActive = new Set();
const activeInitiatives = data => new Set(data.items.flatMap(week => week.initiatives.filter(item => item.eligible).map(item => item.id)));
function weeklyAttendance(data, {query, filters, chip, link}) {
  weekLink = link;
  weekActive = activeInitiatives(data);
  const selected = selectedWeek(data, query);
  const range = data.weeks ? `Last ${data.weeks} completed weeks` : 'All completed weeks';
  const boundaries = data.items.length ? `${calendar(data.from, {day:'numeric', month:'short', year:'numeric'})} – ${calendar(data.through, {day:'numeric', month:'short', year:'numeric'})}` : '';
  const chart = data.items.length ? `<section class="db-panel db-chart" aria-labelledby="db-chart-title">
      <div class="db-chart-head"><div><h3 id="db-chart-title">Attendance outcomes by week</h3><p>Share of eligible registrations in each completed week, newest first. Weeks start on Monday (${esc(data.timeZone.replace('_',' '))}).</p></div>${chip ? `<span class="db-chip is-neutral">${esc(chip)}</span>` : ''}</div>
      <ul class="db-legend" aria-label="Legend"><li><i class="is-attended"></i>Present or late</li><li><i class="is-absent"></i>Absent</li><li><i class="is-missing"></i>Not recorded</li></ul>
      <div class="db-axis" aria-hidden="true"><span>Week</span><span class="db-axis-scale"><span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span></span><span>Attended / eligible</span></div>
      <ol class="db-weeks">${data.items.map(row => weekRow(row, selected)).join('')}</ol>
      <p class="db-foot">Select a week to see its breakdown. Weeks with no completed sessions have no rate.</p></section>` :
    `<div class="db-panel db-empty"><p>No calendar week in this range has ended yet, so there is no attendance to report.</p></div>`;
  return `<div class="db-section-head db-trend-head"><div><h2>Attendance trends</h2><p>Completed sessions requiring attendance · ${esc(range)}${boundaries ? ' · '+esc(boundaries) : ''}</p></div><div class="db-filters">${filters}</div></div>
    ${attendanceKpis(data.totals)}${chart}
    <section class="db-week-detail" data-week-detail aria-live="polite" aria-labelledby="db-week-detail-title">${weekDetail(selected, link, weekActive)}</section>
    <p class="db-note">Eligible registrations are confirmed registrations for completed, non-cancelled sessions that require attendance (a registration with a recorded outcome is always counted). Attendance rate = (present + late) ÷ eligible registrations, totalled before dividing. Absences with an accepted excuse stay recorded absences, as on the Attendance page. Not recorded means no outcome has been entered; it is never counted as absent.</p>`;
}

function rangeSelect(value) {
  return `<label class="db-select"><span class="sr-only">Date range</span><select name="dash-weeks">${RANGES.map(([key, label]) =>
    `<option value="${key}" ${key === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`;
}

/** Week selection updates the URL and the detail in place (no reload, no scroll jump). */
export function selectWeek(target, data) {
  const week = target.dataset.week;
  const row = data.items.find(item => item.start === week);
  if (!row) return;
  document.querySelectorAll('.db-week').forEach(button => button.setAttribute('aria-pressed', String(button === target)));
  const detail = document.querySelector('[data-week-detail]');
  if (detail) detail.innerHTML = weekDetail(row, weekLink, weekActive);
  const [path, search = ''] = location.hash.split('?');
  const query = new URLSearchParams(search);
  query.set('week', week);
  history.replaceState(history.state, '', `${location.pathname}${location.search}${path}?${query}`);
}

/** Path for the same dashboard with one query value changed (tab, range, filter). */
function withQuery(route, changes, base) {
  const query = new URLSearchParams(route.query);
  for (const [key, value] of Object.entries(changes)) value === null || value === '' ? query.delete(key) : query.set(key, value);
  return `${base}?${query}`;
}

/* ================================================================== Supervisor */

export const SUPERVISOR_TABS = [['overview','Overview'],['attendance','Attendance trends'],['groups','Group progress']];
const supervisorTab = query => SUPERVISOR_TABS.some(([key]) => key === query.get('tab')) ? query.get('tab') : 'overview';

export async function loadSupervisor(initiativeId, route) {
  const tab = supervisorTab(route.query), id = encodeURIComponent(initiativeId);
  try {
    if (tab === 'attendance') return {tab, attendance:await dashboardRequest(`Supervisor/${id}/attendance?weeks=${weeksParam(route.query)}`)};
    if (tab === 'groups') {
      const [overview, groups] = await Promise.all([dashboardRequest('Supervisor/'+id), groupsApi.load(initiativeId)]);
      return {tab, overview, groups};
    }
    return {tab, overview:await dashboardRequest('Supervisor/'+id)};
  } catch (error) { return {tab, error:error.message}; }
}

const page = html => `<div class="db-page">${html}</div>`;
export const renderSupervisor = (ctx, data, picker) => page(supervisorPage(ctx, data, picker));
function supervisorPage(ctx, data, picker) {
  const {route} = ctx, dash = data.dashboard, id = data.id;
  const go = (page, extra = '') => `supervisor/${page}${extra}?initiative=${encodeURIComponent(id)}`;
  const tabPath = key => withQuery(route, {tab:key === 'overview' ? null : key, week:null}, 'supervisor/dashboard');
  const now = dash.overview?.nowUtc || new Date().toISOString();
  const head = header({title:'Supervisor dashboard', scope:picker, now})+
    tabs(SUPERVISOR_TABS.map(([key, label]) => [key, label, tabPath(key)]), dash.tab);
  if (dash.error) return head + failure(dash.error);
  if (dash.tab === 'attendance') return head + weeklyAttendance(dash.attendance, {query:route.query,
    filters:rangeSelect(weeksParam(route.query)), chip:'', link:() => go('attendance')});
  if (dash.tab === 'groups') return head + supervisorGroups(dash, go);
  return head + supervisorOverview(dash.overview, go);
}

function supervisorOverview(o, go) {
  const {students, groups} = o, a = o.attention, items = [];
  for (const row of a.checkIns) items.push({featured:true, icon:'qr', when:`Check-in open · until ${timeOf(row.windowEndsAtUtc)}`,
    title:row.title, meta:`${row.mode === 'Online' ? 'Online' : row.venue || sessionMode(row.mode)} · ${plural(row.registrations - row.checkedIn, 'student')} left to check in`,
    progress:{done:row.checkedIn, total:row.registrations, label:'Checked in'}, action:'Open check-in', href:go('attendance', '/'+row.sessionId)});
  if (a.unrecorded.length) {
    const missing = a.unrecorded.reduce((sum, row) => sum + row.count, 0), latest = a.unrecorded[0];
    items.push({icon:'clipboard-review', title:'Attendance to record', meta:`${plural(a.unrecorded.length, 'completed session')} on your duty · latest ${latest.title}`,
      count:missing, unit:'registration', tone:'missing', action:'Record', href:go('attendance', '/'+latest.sessionId)});
  }
  if (a.excuses.count) items.push({icon:'mail', title:'Excuses to recommend', meta:`Oldest submitted ${shortDate(a.excuses.oldestAtUtc)}`, count:a.excuses.count, unit:'excuse', action:'Review', href:go('excuses')});
  const decisions = a.applications.pending + a.applications.queued;
  if (decisions) items.push({icon:'form', title:'Applications you can approve', meta:[a.applications.pending ? `${a.applications.pending} pending review` : '', a.applications.queued ? `${a.applications.queued} on the waiting list` : ''].filter(Boolean).join(' · '),
    count:decisions, unit:'application', action:'Review', href:go('students')});
  if (students.unassigned) items.push({icon:'userplus', title:plural(students.unassigned, 'student')+' without a group', meta:'Accepted · placement pending', count:students.unassigned, unit:'student', action:'Assign', href:go('students')});
  if (a.coachReports.length) items.push({icon:'file', title:a.coachReports.length === 1 ? 'Coach report to review' : 'Coach reports to review',
    meta:a.coachReports.slice(0, 2).map(row => `${row.group} · ${weekLabel(row.from, row.to)}`).join('; '), count:a.coachReports.length, unit:'report', action:'Open', href:go('reports')});
  const links = {attendance:go('attendance'), report:go('reports'), excuse:go('excuses')};
  return kpis([
    {label:'Accepted students', value:esc(students.accepted), note:'Currently enrolled'},
    {label:'Groups', value:esc(groups.total), note:groups.total ? `${groups.open} open` : 'No groups yet'},
    {label:'Active coaches', value:esc(groups.coaches), note:'Assigned to groups'},
    {label:'Students placed', value:students.accepted ? fraction(students.placed, students.accepted) : '0', note:students.accepted ? 'In a group' : 'No accepted students'}
  ]) + sectionHead('Needs your attention', {count:items.length, id:'db-attention-title'}) +
    attention(items, 'No check-ins, excuses, placements or reports are waiting for you in this initiative.') +
    sectionHead('Schedule', {lead:'Today and the next scheduled sessions.', link:textLink('Full calendar', go('schedule'))}) +
    schedule(o.schedule, o.nowUtc, row => go('schedule', '/'+row.sessionId)) +
    sectionHead('Recent activity') + activity(o.activity, row => links[row.kind]);
}

const GROUP_TONES = 6;
function supervisorGroups(dash, go) {
  const {groups:team, overview} = dash;
  const current = team.students.filter(student => !student.completed);
  const groups = team.groups.filter(group => group.status !== 'Archived')
    .map(group => ({...group, count:current.filter(student => student.groupId === group.id).length}))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const unassigned = current.filter(student => !student.groupId);
  const placed = current.length - unassigned.length;
  const coaches = new Set(groups.filter(group => group.appointmentId).map(group => group.appointmentId)).size;
  const manage = textLink('Manage groups', go('students'));
  const segments = [...groups.filter(group => group.count).map((group, i) => ({label:group.name, count:group.count, tone:'g'+(i % GROUP_TONES)})),
    ...(unassigned.length ? [{label:'Unassigned', count:unassigned.length, tone:'none'}] : [])];
  const many = groups.length > 6;
  const distribution = !current.length ? `<div class="db-panel db-empty"><p>No accepted students yet.</p></div>` :
    `<section class="db-panel" aria-labelledby="db-dist-title"><h3 id="db-dist-title">Students by group</h3><p class="db-sub">Share of all ${esc(plural(current.length, 'accepted student'))}</p>
    ${many ? `<ol class="db-ranked">${segments.map(seg => `<li><span>${esc(seg.label)}</span><span class="db-meter" aria-hidden="true"><i class="is-${seg.tone}" style="width:${share(seg.count, current.length)}"></i></span><b>${esc(seg.count)}</b><small>${esc(pct(seg.count, current.length))}%</small></li>`).join('')}</ol>` :
      `<div class="db-split" role="img" aria-label="${esc(segments.map(seg => `${seg.label}: ${seg.count}`).join(', '))}">${segments.map(seg =>
        `<span class="is-${seg.tone}" style="flex:${seg.count} 1 0"><b>${seg.count / current.length >= .12 ? esc(seg.label)+' · ' : ''}${esc(seg.count)}</b></span>`).join('')}</div>
      <ul class="db-legend is-wrap">${segments.map(seg => `<li><i class="is-${seg.tone}"></i>${esc(seg.label)} · ${esc(seg.count)}</li>`).join('')}</ul>`}</section>`;
  const directory = groups.length ? `<div class="db-table" role="region" aria-label="Group directory" tabindex="0"><table><thead><tr><th scope="col">Group</th><th scope="col">Students</th><th scope="col">Coach</th><th scope="col">Status</th></tr></thead>
    <tbody>${groups.map(group => `<tr><th scope="row"><a href="${u.href(go('students'))}">${esc(group.name)}</a></th><td>${esc(group.count)}${group.capacity ? `<small> of ${esc(group.capacity)}</small>` : ''}</td>
      <td>${group.coachName ? esc(group.coachName) : '<span class="db-chip is-attention">No coach assigned</span>'}</td><td><span class="db-chip is-${group.status === 'Open' ? 'live' : 'neutral'}">${esc(group.status)}</span></td></tr>`).join('')}</tbody></table></div>` :
    `<div class="db-panel db-empty"><p>No groups have been created for this initiative yet.</p></div>`;
  const waiting = unassigned.length ? `<ul class="db-panel db-people">${unassigned.slice(0, 12).map(student => `<li><span class="db-icon is-warm" aria-hidden="true">${u.icon('userplus')}</span>
      <div><h3>${esc(student.name)}</h3><p>Accepted · Unassigned</p></div>${team.canManage ? `<a class="button quiet small" href="${u.href(go('students'))}">Assign group<span class="sr-only">: ${esc(student.name)}</span></a>` : ''}</li>`).join('')}</ul>
      ${unassigned.length > 12 ? `<p class="db-note">${esc(unassigned.length - 12)} more in ${textLink('group management', go('students'))}.</p>` : ''}` :
    `<div class="db-panel db-calm" role="status">${u.icon('check')}<div><strong>Every accepted student is placed in a group.</strong></div></div>`;
  const reports = overview.attention.coachReports;
  return sectionHead('Group placement', {lead:'Distribution of currently accepted students.', link:manage}) +
    kpis([
      {label:'Accepted students', value:esc(current.length), note:'Current initiative'},
      {label:'Placed in groups', value:esc(placed), note:'Assigned to a group'},
      {label:'Unassigned', value:esc(unassigned.length), note:unassigned.length ? 'Need placement' : 'None waiting', tone:unassigned.length ? 'pending' : ''},
      {label:'Active coaches', value:esc(coaches), note:`Across ${plural(groups.length, 'group')}`}
    ]) + distribution +
    sectionHead('Group directory', {link:manage}) + directory +
    sectionHead('Unassigned students', {lead:'Accepted students waiting for a group.'}) + waiting +
    sectionHead('Reports and follow-up', {link:textLink('Open reports', go('reports'))}) +
    (reports.length ? `<ul class="db-panel db-people">${reports.map(row => `<li><span class="db-icon is-soft" aria-hidden="true">${u.icon('file')}</span>
      <div><h3>${esc(row.group)} · Coach report</h3><p>${esc(weekLabel(row.from, row.to))} · Review pending</p></div>
      <a class="db-action" href="${u.href(go('reports'))}">Review<span class="sr-only">: ${esc(row.group)} coach report</span></a></li>`).join('')}</ul>` :
      `<div class="db-panel db-calm" role="status">${u.icon('check')}<div><strong>No coach reports are waiting for your review.</strong></div></div>`);
}

/** Outdoor-only and no-duty Supervisor landing pages (the account's real duties only). */
export const renderSupervisorLanding = data => page(supervisorLanding(data));
function supervisorLanding(data) {
  const now = new Date().toISOString();
  const head = header({title:'Supervisor dashboard', scope:`<p>${data.assignments?.some(row => row.canOpen) ? 'Outdoor activity duties' : 'No active supervisor duties'}</p>`, now});
  const open = (data.assignments || []).filter(row => row.canOpen);
  if (open.length) return head + kpis([
      {label:'Assigned outdoor activities', value:esc(open.length), note:'Active appointments'},
      {label:'Initiative appointments', value:'0', note:'None active'}]) +
    sectionHead('Your outdoor activities', {link:textLink('All outdoor activities', 'supervisor/experiences')}) +
    `<ul class="db-panel db-people">${open.map(row => `<li><span class="db-icon is-soft" aria-hidden="true">${u.icon('mountain')}</span>
      <div><h3>${esc(row.title)}</h3><p>${esc(row.institution)}</p></div><a class="db-action" href="${u.href('supervisor/experiences?activity='+encodeURIComponent(row.activityId))}">Open<span class="sr-only">: ${esc(row.title)}</span></a></li>`).join('')}</ul>`;
  const revoked = (data.access || []).filter(row => row.role === 'Supervisor' && row.status === 'Revoked');
  return head + `<div class="db-panel db-calm" role="status">${u.icon('info')}<div><strong>You have no active supervisor duties.</strong>
    <p>Supervisor duties appear here after you accept an invitation from an Institution Representative.${revoked.length ? ' Your appointment for '+esc(revoked.map(row => row.title).join(', '))+' was revoked.' : ''}</p>
    <div class="actions">${u.link('Staff appointments','auth/staff-access','button primary small')}${u.link('Open an invitation link','auth/staff-link','button quiet small')}</div></div></div>`;
}

/* ================================================================== Institution */

export const INSTITUTION_TABS = [['overview','Overview'],['portfolio','Initiative portfolio'],['admissions','Admissions'],['attendance','Attendance trends']];
const institutionTab = query => INSTITUTION_TABS.some(([key]) => key === query.get('tab')) ? query.get('tab') : 'overview';

export async function loadInstitution(profile, route) {
  const tab = institutionTab(route.query), id = encodeURIComponent(profile.id);
  try {
    if (tab === 'attendance') {
      const initiative = route.query.get('initiative');
      return {tab, attendance:await dashboardRequest(`Representative/${id}/attendance?weeks=${weeksParam(route.query)}${initiative ? '&initiative='+encodeURIComponent(initiative) : ''}`)};
    }
    return {tab, overview:await dashboardRequest('Representative/'+id)};
  } catch (error) { return {tab, error:error.message}; }
}

const OPEN = ['Published','RegistrationClosed'];
const shortTitle = title => String(title).split(/\s+[—–-]\s+/)[0];

export const renderInstitution = (ctx, dash) => page(institutionPage(ctx, dash));
function institutionPage(ctx, dash) {
  const {route, workspacePath:path} = ctx, org = ctx.institutionData.profile;
  const tabPath = key => withQuery(route, {tab:key === 'overview' ? null : key, week:null, initiative:null, weeks:null}, 'organization/dashboard');
  const now = dash.overview?.nowUtc || new Date().toISOString();
  const create = `<a class="button primary" href="${u.href(path('organization/create'))}">${u.icon('plus')}Create new</a>`;
  const head = header({title:'Institution dashboard', scope:`<p>${esc(org.name)}</p>`, action:create, now}) +
    tabs(INSTITUTION_TABS.map(([key, label]) => [key, label, tabPath(key)]), dash.tab);
  if (dash.error) return head + failure(dash.error);
  const link = (page, initiative, extra = '') => path(`organization/${page}${initiative ? (page.includes('?') ? '&' : '?')+'initiative='+encodeURIComponent(initiative) : ''}${extra}`);
  if (dash.tab === 'attendance') {
    const a = dash.attendance, selected = route.query.get('initiative') || '';
    const filter = `<label class="db-select"><span class="sr-only">Initiative</span><select name="dash-initiative"><option value="">All initiatives</option>${a.initiatives.map(item =>
      `<option value="${esc(item.id)}" ${item.id === selected ? 'selected' : ''}>${esc(item.title)}</option>`).join('')}</select></label>`;
    const chip = selected ? shortTitle(a.initiatives.find(item => item.id === selected)?.title || '') : 'All initiatives';
    return head + weeklyAttendance(a, {query:route.query, filters:filter + rangeSelect(weeksParam(route.query)), chip,
      link:initiative => link('attendance', initiative)});
  }
  const o = dash.overview;
  if (dash.tab === 'portfolio') return head + portfolio(o, link, path);
  if (dash.tab === 'admissions') return head + admissions(o, link);
  return head + institutionOverview(o, link, path);
}

function institutionOverview(o, link, path) {
  const published = o.initiatives.filter(item => OPEN.includes(item.status));
  const phases = ['Running','Upcoming','Ended'].map(phase => [phase, published.filter(item => item.phase === phase).length]).filter(([, n]) => n);
  const sum = key => published.reduce((total, item) => total + item[key], 0);
  const waitlists = published.filter(item => item.queued + item.offered);
  const items = [];
  const soon = new Date(o.nowUtc).getTime() + 48 * 3600000;
  for (const gap of o.sessionGaps.slice(0, 3)) items.push({featured:new Date(gap.startsAtUtc).getTime() <= soon, icon:'clock', tone:'attention',
    when:`${relativeDay(gap.startsAtUtc, o.nowUtc)} · ${timeOf(gap.startsAtUtc)}`, title:gap.supervisors ? 'Assign a session supervisor' : 'Invite a Supervisor for this session',
    meta:`${gap.title} · ${shortTitle(gap.initiative)}`, count:1, unit:'session', action:gap.supervisors ? 'Assign supervisor' : 'Invite Supervisor',
    href:gap.supervisors ? link('attendance/'+gap.sessionId, gap.initiativeId) : link('team', gap.initiativeId)});
  if (o.sessionGaps.length > 3) items.push({icon:'clock', title:`${o.sessionGaps.length - 3} more sessions need a supervisor`, meta:'Upcoming sessions that require attendance', count:o.sessionGaps.length - 3, unit:'session', action:'Open sessions', href:path('organization/sessions')});
  items.sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)));
  for (const item of o.initiatives.filter(row => row.pending)) items.push({icon:'form', title:'Applications to review',
    meta:`${shortTitle(item.title)} · ${item.capacity === null ? 'capacity not set' : plural(Math.max(0, item.capacity - item.seatsUsed), 'seat')+' available'}`, count:item.pending, unit:'application', tone:'pending', action:'Review', href:link('participants', item.id, '&status=pending')});
  for (const item of o.initiatives.filter(row => row.excusesAwaitingDecision)) items.push({icon:'mail', title:item.excusesAwaitingDecision === 1 ? 'Excuse awaiting final decision' : 'Excuses awaiting final decision',
    meta:`${shortTitle(item.title)} · Supervisor recommendation received`, count:item.excusesAwaitingDecision, unit:'excuse', action:'Decide', href:link('excuses', item.id)});
  for (const item of o.initiatives.filter(row => row.unassigned)) items.push({icon:'userplus', title:'Accepted students without a group', meta:shortTitle(item.title), count:item.unassigned, unit:'student', action:'Allocate', href:link('team', item.id, '&tab=groups')});
  for (const item of o.initiatives.filter(row => row.groupsWithoutCoach.length)) items.push({icon:'people', title:item.groupsWithoutCoach.length === 1 ? 'Group without a coach' : 'Groups without a coach',
    meta:`${shortTitle(item.title)} · ${item.groupsWithoutCoach.join(', ')}`, count:item.groupsWithoutCoach.length, unit:'group', action:'Assign', href:link('team', item.id, '&tab=groups')});
  for (const item of o.initiatives.filter(row => row.operational && row.queued && row.capacity !== null && row.capacity > row.seatsUsed)) items.push({icon:'hourglass', title:'Seats free with people waiting',
    meta:`${shortTitle(item.title)} · ${plural(item.capacity - item.seatsUsed, 'seat')} available`, count:item.queued, unit:'applicant', action:'Review', href:link('participants', item.id, '&status=waitlist')});
  const activityLink = row => row.initiativeId ? (row.kind === 'report' ? path('organization/reports') : row.kind === 'excuse' ? link('excuses', row.initiativeId) :
    row.kind === 'team' ? link('team', row.initiativeId) : path('organization/initiatives/'+row.initiativeId)) : '';
  return kpis([
    {label:'Published initiatives', value:esc(published.length), note:phases.length ? phases.map(([phase, n]) => `${n} ${phase.toLowerCase()}`).join(' · ') : 'None published yet'},
    {label:'Accepted students', value:esc(sum('accepted')), note:'Across published initiatives'},
    {label:'Pending applications', value:esc(sum('pending')), note:'Awaiting review', tone:sum('pending') ? 'pending' : ''},
    {label:'Waitlisted', value:esc(sum('queued') + sum('offered')), note:waitlists.length ? waitlists.map(item => shortTitle(item.title) + (item.capacity !== null && item.seatsUsed >= item.capacity ? ' · full' : '')).join(', ') : 'No one waiting'}
  ]) + sectionHead('Needs your attention', {count:items.length}) +
    attention(items, 'No applications, staffing gaps, excuses or group placements are waiting for you.') +
    sectionHead('Schedule', {lead:'Today and the next scheduled sessions across your initiatives.', link:textLink('Full calendar', path('organization/sessions'))}) +
    schedule(o.schedule, o.nowUtc, row => link('sessions/'+row.sessionId, row.initiativeId), {showInitiative:true}) +
    sectionHead('Recent activity') + activity(o.activity, activityLink);
}

function capacityRow(item, link) {
  const used = item.seatsUsed, cap = item.capacity, full = cap !== null && used >= cap;
  const occupancy = cap ? pct(Math.min(used, cap), cap) : null;
  const facts = [full ? 'Full' : cap !== null ? plural(cap - used, 'seat')+' available' : 'Capacity not set',
    item.queued + item.offered ? `${item.queued + item.offered} on waiting list` : '', item.pending ? `${item.pending} pending` : ''].filter(Boolean).join(' · ');
  return `<li><div class="db-cap-copy"><h4><a href="${u.href(link('initiatives/'+item.id))}">${esc(item.title)}</a></h4>
      <span class="db-chip is-${item.phase === 'Running' ? 'live' : item.phase === 'Upcoming' ? 'neutral' : 'muted'}">${esc(item.phase)}</span><p>${esc(facts)}</p></div>
    <div class="db-cap-value"><strong>${esc(used)}<small> / ${cap === null ? '—' : esc(cap)}</small></strong><span>${occupancy === null ? 'No capacity set' : esc(occupancy)+'% occupied'}</span></div>
    <span class="db-meter is-capacity" role="img" aria-label="${esc(cap === null ? `${used} seats in use, capacity not set` : `${used} of ${cap} seats in use`)}"><i class="${full ? 'is-full' : ''}" style="width:${cap ? share(Math.min(used, cap), cap) : '0%'}"></i></span></li>`;
}

function portfolio(o, link, path) {
  const published = o.initiatives.filter(item => OPEN.includes(item.status));
  const others = o.initiatives.filter(item => !OPEN.includes(item.status));
  const capped = published.filter(item => item.capacity !== null);
  const used = capped.reduce((n, item) => n + Math.min(item.seatsUsed, item.capacity), 0), cap = capped.reduce((n, item) => n + item.capacity, 0);
  const named = phase => published.filter(item => item.phase === phase);
  const statusLabel = item => ({RegistrationClosed:'Registration closed'})[item.status] || item.status;
  return sectionHead('Initiative portfolio', {lead:'Seat use and registration state across your institution.', link:textLink('Manage initiatives', path('organization/initiatives'))}) +
    kpis([
      {label:'Seats used', value:cap ? fraction(used, cap) : '0', note:cap ? `${pct(used, cap)}% occupied` : 'No published capacity'},
      {label:'Available seats', value:esc(Math.max(0, cap - used)), note:'Across published initiatives'},
      {label:'Running initiatives', value:esc(named('Running').length), note:named('Running').map(item => shortTitle(item.title)).join(' · ') || 'None running'},
      {label:'Upcoming initiatives', value:esc(named('Upcoming').length), note:named('Upcoming').map(item => shortTitle(item.title)).join(' · ') || 'None upcoming'}
    ]) +
    `<section class="db-panel" aria-labelledby="db-cap-title"><div class="db-chart-head"><div><h3 id="db-cap-title">Capacity by initiative</h3><p>Seats in use (accepted, suspended and live seat offers) out of the published capacity.</p></div><span class="db-chip is-neutral">${esc(published.length)} published</span></div>
      ${published.length ? `<ol class="db-capacity">${published.map(item => capacityRow(item, link)).join('')}</ol>` : '<p class="db-sub">No published initiatives yet.</p>'}</section>` +
    (others.length ? sectionHead('Other initiatives', {lead:'Drafts and closed records. They are not counted in published capacity.'}) +
      `<ul class="db-panel db-people">${others.map(item => `<li><span class="db-icon is-soft" aria-hidden="true">${u.icon('layers')}</span><div><h3><a href="${u.href(link('initiatives/'+item.id))}">${esc(item.title)}</a></h3>
        <p>${item.status === 'Completed' ? 'Completed' : esc(statusLabel(item))}${item.endsAtUtc ? ' · ended '+esc(u.date(item.endsAtUtc)) : ''}</p></div><span class="db-chip is-muted">${esc(statusLabel(item))}</span></li>`).join('')}</ul>` : '') +
    sectionHead('Portfolio details', {lead:'Open an initiative to see its sessions, team and applications.'}) +
    `<div class="db-table" role="region" aria-label="Portfolio details" tabindex="0"><table><thead><tr><th scope="col">Initiative</th><th scope="col">Status</th><th scope="col">Mode</th><th scope="col">Accepted</th><th scope="col">Pending</th><th scope="col">Waiting list</th></tr></thead>
      <tbody>${o.initiatives.filter(item => item.status !== 'Archived').map(item => `<tr><th scope="row"><a href="${u.href(link('initiatives/'+item.id))}">${esc(item.title)}</a></th>
        <td>${esc(OPEN.includes(item.status) ? item.phase : statusLabel(item))}</td><td>${esc(item.mode ? sessionMode(item.mode) : '—')}</td><td>${esc(item.accepted)}</td>
        <td>${item.pending ? `<a href="${u.href(link('participants', item.id, '&status=pending'))}">${esc(item.pending)}</a>` : '0'}</td>
        <td>${item.queued + item.offered ? `<a href="${u.href(link('participants', item.id, '&status=waitlist'))}">${esc(item.queued + item.offered)}</a>` : '0'}</td></tr>`).join('')}</tbody></table></div>`;
}

function admissions(o, link) {
  const rows = o.initiatives;
  const sum = key => rows.reduce((n, item) => n + item[key], 0);
  const statuses = [['Accepted', sum('accepted'), 'accepted'], ['Suspended', sum('suspended'), 'muted'], ['Pending review', sum('pending'), 'pending'],
    ['Waiting list', sum('queued'), 'waiting'], ['Seat offered', sum('offered'), 'offered']].filter(([label, n]) => n || ['Accepted','Pending review','Waiting list'].includes(label));
  const total = statuses.reduce((n, [, value]) => n + value, 0);
  const pending = rows.filter(item => item.pending), waiting = rows.filter(item => item.queued + item.offered);
  const reviewLink = pending.length === 1 ? link('participants', pending[0].id, '&status=pending') : link('participants');
  return sectionHead('Admissions overview', {lead:'Applications that are still in progress across your initiatives.', link:textLink('Open applications', link('participants'))}) +
    kpis([
      {label:'Active applications', value:esc(total), note:`Across ${plural(rows.filter(item => item.accepted + item.suspended + item.pending + item.queued + item.offered).length, 'initiative')}`},
      {label:'Accepted', value:esc(sum('accepted')), note:sum('suspended') ? `${sum('suspended')} suspended separately` : 'Holding a seat'},
      {label:'Pending review', value:esc(sum('pending')), note:'Awaiting a decision', tone:sum('pending') ? 'pending' : ''},
      {label:'Waiting list', value:esc(sum('queued') + sum('offered')), note:sum('offered') ? `${sum('offered')} with a seat offer` : 'Queued for a seat'}
    ]) +
    `<section class="db-panel" aria-labelledby="db-status-title"><h3 id="db-status-title">Application status</h3><p class="db-sub">Each active application counted once, by its current status (share of ${esc(total)}).</p>
      ${total ? `<ul class="db-hbars">${statuses.map(([label, value, tone]) => `<li><span>${esc(label)}</span><span class="db-meter" aria-hidden="true"><i class="is-${tone}" style="width:${share(value, total)}"></i></span><b>${esc(value)}</b><small>${esc(pct(value, total))}%</small></li>`).join('')}</ul>` :
        '<p class="db-sub">No active applications yet.</p>'}
      <p class="db-foot">Pending and waitlisted applicants do not occupy seats. A live seat offer holds a seat until it is answered or expires.</p></section>` +
    sectionHead('Pending review', {lead:pending.map(item => `${shortTitle(item.title)} · ${item.capacity === null ? 'capacity not set' : plural(Math.max(0, item.capacity - item.seatsUsed), 'seat')+' available'}`).join('; ') || 'No applications are waiting for review.',
      link:pending.length ? textLink('Open review queue', reviewLink) : ''}) +
    (o.pendingApplicants.length ? `<ul class="db-panel db-people">${o.pendingApplicants.map(row => `<li><span class="db-icon is-warm" aria-hidden="true">${u.icon('file')}</span>
      <div><h3>${esc(row.name)}</h3><p>${esc(shortTitle(row.initiative))} · Submitted ${esc(shortDate(row.submittedAtUtc))}</p></div>
      <a class="db-action" href="${u.href(link('participants', row.initiativeId, '&status=pending'))}">Review<span class="sr-only">: ${esc(row.name)}</span></a></li>`).join('')}</ul>
      ${sum('pending') > o.pendingApplicants.length ? `<p class="db-note">${esc(sum('pending') - o.pendingApplicants.length)} more in the review queue.</p>` : ''}` :
      `<div class="db-panel db-calm" role="status">${u.icon('check')}<div><strong>No applications are waiting for review.</strong></div></div>`) +
    sectionHead('Waiting list', {lead:waiting.length ? `${plural(sum('queued') + sum('offered'), 'applicant')} waiting across ${plural(waiting.length, 'initiative')}.` : 'Nobody is on a waiting list.'}) +
    (waiting.length ? `<ul class="db-panel db-people">${waiting.map(item => `<li><span class="db-icon is-warm" aria-hidden="true">${u.icon('hourglass')}</span>
      <div><h3>${esc(shortTitle(item.title))}</h3><p>${item.capacity === null ? 'Capacity not set' : `${esc(item.seatsUsed)} of ${esc(item.capacity)} seats used`} · ${esc(item.queued)} waiting${item.offered ? ` · ${esc(item.offered)} offered` : ''}</p></div>
      <a class="db-action" href="${u.href(link('participants', item.id, '&status=waitlist'))}">View queue<span class="sr-only">: ${esc(item.title)}</span></a></li>`).join('')}</ul>` :
      `<div class="db-panel db-calm" role="status">${u.icon('check')}<div><strong>No waiting lists right now.</strong></div></div>`);
}

/* ================================================================== Coach */

export const COACH_TABS = [['overview','Overview'],['progress','Student progress']];
const coachTab = query => COACH_TABS.some(([key]) => key === query.get('tab')) ? query.get('tab') : 'overview';
/** Coach summary for one Initiative: the Coach's own groups, their current students and their assignment work. */
export const coachSummary = initiativeId => dashboardRequest('Coach/'+encodeURIComponent(initiativeId));

export async function loadCoach(initiativeId, route) {
  const tab = coachTab(route.query);
  try { return {tab, overview:await coachSummary(initiativeId)}; }
  catch (error) { return {tab, error:error.message}; }
}

const coachPath = id => (page, extra = '') => `mentor/${page}${extra}?initiative=${encodeURIComponent(id)}`;
function dueText(value, now) {
  if (!value) return 'No due date';
  return new Date(value) < new Date(now) ? `Was due ${shortDate(value)}` : `Due ${relativeDay(value, now)} · ${timeOf(value)}`;
}

export const renderCoach = (ctx, data, picker) => page(coachPage(ctx, data, picker));
function coachPage(ctx, data, picker) {
  const {route} = ctx, dash = data.dashboard, go = coachPath(data.id);
  const tabPath = key => withQuery(route, {tab:key === 'overview' ? null : key}, 'mentor/dashboard');
  const now = dash.overview?.nowUtc || new Date().toISOString();
  const head = header({title:'Coach dashboard', scope:picker, now}) +
    tabs(COACH_TABS.map(([key, label]) => [key, label, tabPath(key)]), dash.tab);
  if (dash.error) return head + failure(dash.error);
  if (dash.tab === 'progress') return head + coachProgress(dash.overview, go);
  return head + coachOverview(dash.overview, go);
}

const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);

function coachOverview(o, go) {
  const a = o.attention, items = [];
  const open = o.assignments.filter(row => !row.dueAtUtc || new Date(row.dueAtUtc) >= new Date(o.nowUtc));
  if (a.reviews.count) items.push({icon:'clipboard-review', title:a.reviews.count === 1 ? 'Submission to review' : 'Submissions to review',
    meta:a.reviews.oldestAtUtc ? `Oldest submitted ${shortDate(a.reviews.oldestAtUtc)}` : 'Waiting for your decision', count:a.reviews.count, unit:'submission', tone:'pending', action:'Review', href:go('reviews')});
  if (a.awaitingReceipt) items.push({icon:'check', title:'Physical work to receive', meta:'Confirm receipt before you can review it', count:a.awaitingReceipt, unit:'submission', action:'Confirm', href:go('reviews')});
  if (a.overdue.count) items.push({icon:'clock', title:'Overdue work', meta:`${plural(a.overdue.students, 'student')} past a due date without approved work`, count:a.overdue.count, unit:'task', action:'View students', href:withTab(go('dashboard'), 'progress')});
  for (const row of a.draftReports) items.push({icon:'file', title:'Coach report draft to finish', meta:`${row.group} · ${weekLabel(row.from, row.to)}`, action:'Open reports', href:go('reports')});
  const report = o.lastReport;
  return kpis([
    {label:'Students', value:esc(o.students.length), note:`In ${plural(o.groups.length, 'group')}`},
    {label:'To review', value:esc(a.reviews.count), note:a.reviews.count ? 'Submissions waiting for you' : 'Review queue is clear', tone:a.reviews.count ? 'pending' : ''},
    {label:'Open assignments', value:esc(open.length), note:open[0]?.dueAtUtc ? `Next ${dueText(open[0].dueAtUtc, o.nowUtc).toLowerCase()}` : 'Nothing due ahead'},
    {label:'Overdue work', value:esc(a.overdue.count), note:a.overdue.count ? plural(a.overdue.students, 'student') : 'Everyone is on time', tone:a.overdue.count ? 'absent' : ''}
  ]) + sectionHead('Needs your attention', {count:items.length}) +
    attention(items, 'No submissions, receipts, overdue work or report drafts are waiting for you.') +
    sectionHead('Upcoming deadlines', {lead:'Published assignments that are still open, soonest first.', link:textLink('All assignments', go('assignments'))}) +
    (open.length ? taskList(open.slice(0, 5), o.nowUtc) : `<div class="db-panel db-empty"><p>No open assignments. Create one from Assignments when your group is ready.</p></div>`) +
    sectionHead('Schedule', {lead:'Today and the next initiative sessions.', link:textLink('Full schedule', go('schedule'))}) +
    schedule(o.schedule.map(row => ({...row, needsSupervisor:false})), o.nowUtc, row => go('schedule', '/'+row.sessionId)) +
    sectionHead('Recent activity', {link:report ? `<span class="db-sub">Last report: ${esc(report.group)} · ${esc(weekLabel(report.from, report.to))}${report.reviewed ? ' · reviewed' : ''}</span>` : ''}) +
    activity(o.activity, row => row.kind === 'report' ? go('reports') : go('reviews'));
}
const withTab = (path, tab) => path + '&tab=' + tab;

/** Assignment rows with one stacked bar: approved, waiting for review, needs revision, overdue, not submitted yet. */
const WORK = [['approved','is-attended','Approved'],['pending','is-review','To review'],['needsRevision','is-revision','Needs revision'],['overdue','is-absent','Overdue'],['notStarted','is-missing','Not submitted']];
function workLegend() {
  return `<ul class="db-legend is-wrap" aria-label="Legend">${WORK.map(([, tone, label]) => `<li><i class="${tone}"></i>${esc(label)}</li>`).join('')}</ul>`;
}
function taskList(rows, now, legend = false) {
  return `<section class="db-panel">${legend ? workLegend() : ''}<ol class="db-tasks">${rows.map(row => {
    const summary = WORK.map(([key, , label]) => `${row[key]} ${label.toLowerCase()}`).join(', ');
    return `<li><div><h3>${esc(row.title)}</h3><p>${esc(dueText(row.dueAtUtc, now))}${row.isRequired ? '' : ' · optional'}</p></div>
      <span class="db-stack" role="img" aria-label="${esc(`${row.title}: ${summary} of ${row.recipients}`)}">${WORK.map(([key, tone]) => row[key] ?
        `<i class="${tone}" style="width:${share(row[key], row.recipients)}"></i>` : '').join('')}</span>
      <span class="db-task-value"><strong>${esc(row.approved)}<small>/${esc(row.recipients)}</small></strong><small>approved</small></span></li>`;
  }).join('')}</ol></section>`;
}

/** Per-student work table for one group (or for every group when `groupId` is empty). */
export function studentTable(students, go, label = 'Student progress') {
  if (!students.length) return `<div class="db-panel db-empty"><p>No current students are placed in this group.</p></div>`;
  const cell = (value, tone) => value ? `<span class="db-chip is-${tone}">${esc(value)}</span>` : '<span aria-label="none">0</span>';
  return `<div class="db-table" role="region" aria-label="${esc(label)}" tabindex="0"><table><thead><tr><th scope="col">Student</th><th scope="col">Assigned</th><th scope="col">Approved</th><th scope="col">To review</th><th scope="col">Needs revision</th><th scope="col">Overdue</th><th scope="col">Last submission</th></tr></thead>
    <tbody>${students.map(row => `<tr><th scope="row">${esc(row.name)}</th><td>${esc(row.assigned)}</td>
      <td>${esc(row.approved)}${row.assigned ? `<small> · ${esc(pct(row.approved, row.assigned))}%</small>` : ''}</td>
      <td>${row.pending ? `<a href="${u.href(go('reviews'))}">${cell(row.pending, 'attention')}</a>` : '0'}${row.awaitingReceipt ? `<small> · ${esc(row.awaitingReceipt)} to receive</small>` : ''}</td>
      <td>${cell(row.needsRevision, 'neutral')}</td><td>${cell(row.overdue, 'attention')}</td>
      <td>${row.lastSubmittedAtUtc ? esc(shortDate(row.lastSubmittedAtUtc)) : '<small>None yet</small>'}</td></tr>`).join('')}</tbody></table></div>`;
}

function coachProgress(o, go) {
  const assigned = sum(o.students, 'assigned'), approved = sum(o.students, 'approved');
  return kpis([
    {label:'Students', value:esc(o.students.length), note:`In ${plural(o.groups.length, 'group')}`},
    {label:'Approved work', value:assigned ? fraction(approved, assigned) : '0', note:assigned ? `${pct(approved, assigned)}% of assigned tasks` : 'Nothing assigned yet'},
    {label:'Needs revision', value:esc(sum(o.students, 'needsRevision')), note:'Returned to students'},
    {label:'Overdue work', value:esc(sum(o.students, 'overdue')), note:'Past due, not submitted', tone:sum(o.students, 'overdue') ? 'absent' : ''}
  ]) +
    sectionHead('Assignment progress', {lead:'Every published assignment for your current students, by due date.', link:textLink('Open assignments', go('assignments'))}) +
    (o.assignments.length ? taskList(o.assignments, o.nowUtc, true) : `<div class="db-panel db-empty"><p>No published assignments yet.</p></div>`) +
    o.groups.map(team => sectionHead(o.groups.length > 1 ? team.name : 'Students', {lead:`${plural(team.students, 'current student')}${team.capacity ? ' of '+team.capacity : ''} · ${team.status}`,
      link:textLink('Open group', go('groups', '/'+team.id))}) + studentTable(o.students.filter(row => row.groupId === team.id), go, team.name)).join('') +
    `<p class="db-note">Counts cover published assignments for students currently placed in your groups, with the same rules as Coach reports. To review excludes physical work that has not been received yet. Overdue means past the due date and still not submitted, or returned for revision and not resubmitted.</p>`;
}

/** Coach "My groups" list and group detail, built from the same Coach summary. */
export function renderCoachGroups(data, picker) {
  const go = coachPath(data.id), o = data.coachGroups, row = data.scope.initiative;
  const head = header({title:data.group ? data.group.name : 'My groups', scope:picker, now:o?.nowUtc || new Date().toISOString()});
  if (data.group) {
    const students = o ? o.students.filter(item => item.groupId === data.group.id) : null;
    return page(head + `<p class="db-sub">${esc(row.title)} · <span class="db-chip is-${data.group.status === 'Open' ? 'live' : 'neutral'}">${esc(data.group.status)}</span></p>` +
      ([data.group.purpose, data.group.description].some(Boolean) ? `<section class="db-panel"><p>${[data.group.purpose, data.group.description].filter(Boolean).map(esc).join('</p><p>')}</p></section>` : '') +
      sectionHead('Student roster', {lead:plural(data.group.students.length, 'current student'), link:textLink('Back to my groups', go('groups'))}) +
      (students ? studentTable(students, go, data.group.name) : `<ul class="db-panel db-people">${data.group.students.map(item => `<li><span class="db-icon is-soft" aria-hidden="true">${u.icon('people')}</span><div><h3>${esc(item.name)}</h3></div></li>`).join('')}</ul>`));
  }
  const groups = o?.groups || data.scope.groups.map(item => ({...item, students:null}));
  if (!groups.length) return page(head + `<div class="db-panel db-calm" role="status">${u.icon('info')}<div><strong>No groups assigned yet.</strong><p>Groups appear here when the Institution assigns you to them.</p></div></div>`);
  return page(head + `<ul class="db-panel db-people">${groups.map(team => {
    const work = o ? o.students.filter(item => item.groupId === team.id) : [];
    const facts = [team.students === null ? '' : `${plural(team.students, 'student')}${team.capacity ? ' of '+team.capacity : ''}`, team.purpose,
      sum(work, 'pending') ? `${sum(work, 'pending')} to review` : '', sum(work, 'overdue') ? `${sum(work, 'overdue')} overdue` : ''].filter(Boolean).join(' · ');
    return `<li><span class="db-icon is-soft" aria-hidden="true">${u.icon('nodes')}</span><div><h3><a href="${u.href(go('groups', '/'+team.id))}">${esc(team.name)}</a></h3><p>${esc(facts)}</p></div>
      <span class="db-chip is-${team.status === 'Open' ? 'live' : 'neutral'}">${esc(team.status)}</span></li>`;
  }).join('')}</ul>` + (o ? '' : failure('Student counts could not be loaded.')));
}

/* ------------------------------------------------------------------ events */

/** Range, initiative filter and tab changes are URL changes; the page reloads its data for the new state. */
export function change(target, ctx, base) {
  if (target.name === 'dash-weeks') { ctx.go(withQuery(ctx.route, {weeks:target.value, week:null}, base)); return true; }
  if (target.name === 'dash-initiative') { ctx.go(withQuery(ctx.route, {initiative:target.value, week:null}, base)); return true; }
  return false;
}
