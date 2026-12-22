/**
 * Institution-owned Outdoor Activities: listing, detail (overview, bookings,
 * waiting list, schedule & attendance, completion, staff, reports, history)
 * and the cross-activity Bookings & waitlist hub. Every number is read from
 * the original activity, booking, offer, attendance and completion records.
 * Registration ≠ attendance ≠ completion, and the three stay visibly apart.
 */
import * as u from '../../ui.js';
import * as ds from '../../ds.js';
import {orgFor, demoEnabled} from '../../store.js';
import {seats, occupied, nowMs, clockDay} from '../../domain.js';
import {kindLabel} from '../../activity-rules.js';
import {activityReport} from '../../../shared/activity-selectors.js';
import {renderEvaluations, nameOf, ownedExperiences} from '../../shared.js';
import {renderActivityAttendance} from './activity-attendance.js';
import {renderAttendance,renderCompletion,renderSafety,renderStaff} from './outdoor-operations.js';
import {timelineEvents, renderTimeline, scopeFor} from '../../timeline.js';
import {checkList, parseChecks} from '../../builders/engine.js';

const esc = u.esc;
const LIVE = ['Confirmed','Checked In','Completed'];
const appointmentLink = token => { const url = new URL('/workspaces', location.href); url.hash = `/auth/appointment/${token}`; return url.href; };
const exploreLink = id => `/member/explore#experience=${encodeURIComponent(id)}`;
const scopedPath = (ctx,path) => ctx.workspacePath ? ctx.workspacePath(path) : path;
const scopedLink = (ctx,label,path,style) => u.link(label,scopedPath(ctx,path),style);
const activityList = ctx => ctx.liveInstitution ? ctx.s.experiences : ownedExperiences(ctx);

/** Facts the cards, detail and dashboard share. */
export function activityFacts(s, e) {
  const sessions = s.experienceSessions.filter(ss => ss.experienceId === e.id).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const bookings = s.bookings.filter(b => b.experienceId === e.id);
  const covered = ss => s.appointments.some(a => a.experienceId === e.id && a.status === 'Accepted' && a.sessionIds.includes(ss.id) && s.people.some(p => p.id === a.personId && p.status === 'Active'));
  const day = clockDay(s, e.timezone);
  const window = e.status !== 'Published' ? e.status : e.registrationOpen && day < e.registrationOpen ? 'Opens soon' : e.registrationClose && day > e.registrationClose ? 'Bookings closed' : e.end && day > e.end ? 'Ended' : 'Open';
  if (e.serverActivity) return {sessions, bookings, confirmed:e.confirmed, waiting:e.queued,
    pending:bookings.filter(b=>b.status==='Pending Approval').length, held:e.held, occupied:e.confirmed+e.held,
    remaining:e.remaining, needsSupervisor:[], window:e.window};
  return {sessions, bookings, confirmed:bookings.filter(b => LIVE.includes(b.status)).length, waiting:bookings.filter(b => b.status === 'Waitlisted').length, pending:bookings.filter(b => b.status === 'Pending Approval').length, held:s.offers.filter(o => o.experienceId === e.id && o.status === 'Offered').length, occupied:occupied(s, e.id), remaining:e.status === 'Draft' ? e.capacity : seats(s, e.id), needsSupervisor:sessions.filter(ss => !covered(ss) && ss.date >= day), covered, window, upcoming:sessions.filter(ss => ss.date >= day)};
}
const windowChip = w => ds.chip(w === 'Open' ? 'Open' : w === 'Opens soon' ? 'Upcoming' : w === 'Draft' ? 'Draft' : ['Cancelled','Archived'].includes(w) ? w : 'Closed', w === 'Open' ? 'Bookings open' : w);

function activityCard(ctx, e, n) {
  const f = activityFacts(ctx.s, e), pct = Math.min(100, Math.round(f.occupied / Math.max(1, e.capacity) * 100));
  return `<article class="oa-card iw-reveal" style="--i:${n}" data-search="${esc(`${e.title} ${e.city} ${kindLabel(e.kind)}`)}" data-status="${esc(e.status)}">
    <a class="oa-card-media" href="${u.href(scopedPath(ctx,`organization/activities/${e.id}`))}" tabindex="-1" aria-hidden="true"><img src="${esc(e.cover || 'assets/home-redesign/forest-hike.jpg')}" alt="" loading="lazy"><span class="oa-kind">${u.icon(e.kind === 'Camp' ? 'tent' : 'mountain')}${esc(kindLabel(e.kind))}</span></a>
    <div class="oa-card-body"><div class="oa-card-top">${windowChip(f.window)}${f.needsSupervisor.length && e.status === 'Published' ? ds.chip('Needs Supervisor', `${f.needsSupervisor.length} need${f.needsSupervisor.length === 1 ? 's' : ''} Supervisor`) : ''}${e.legacyOwner ? ds.chip('Retired', 'Migrated record') : ''}</div>
      <h2><a href="${u.href(scopedPath(ctx,`organization/activities/${e.id}`))}">${esc(e.title)}</a></h2>
      <ul class="oa-meta"><li>${u.icon('calendar')}${esc(u.date(e.start))}${e.end && e.end !== e.start ? ` – ${esc(u.date(e.end))}` : ''} · ${f.sessions.length} session${f.sessions.length === 1 ? '' : 's'}</li><li>${u.icon('pin')}${esc(e.venue || 'Venue not set')}${e.city ? `, ${esc(e.city)}` : ''}</li><li>${u.icon('shield')}${e.minAge ? `Ages ${esc(e.minAge)}${e.maxAge ? `–${esc(e.maxAge)}` : '+'}` : 'All ages'} · safety notes published</li></ul>
      <div class="oa-capacity"><div><b>${f.occupied}</b><small>/ ${esc(e.capacity)} places</small></div><span class="ds-meter" role="img" aria-label="${esc(`${f.occupied} of ${e.capacity} places confirmed or held`)}"><i style="--w:${pct}%"></i></span><small>${e.status === 'Draft' ? 'Not published yet' : f.remaining ? `${f.remaining} left` : 'Full'}${f.waiting ? ` · ${f.waiting} waiting` : ''}${f.held ? ` · ${f.held} offer held` : ''}</small></div>
      <div class="oa-actions">${scopedLink(ctx,'Open', `organization/activities/${e.id}`, 'button quiet small')}${e.status === 'Draft' ? scopedLink(ctx,'Continue editing', `organization/activities/${e.id}/edit`, 'button primary small') : scopedLink(ctx,'Bookings', `organization/activities/${e.id}?tab=bookings`, 'button quiet small')}</div></div></article>`;
}

export function renderActivityList(ctx) {
  const {s} = ctx, list = activityList(ctx).slice().sort((a, b) => (a.status === 'Archived') - (b.status === 'Archived') || String(a.start).localeCompare(String(b.start)));
  const live = list.filter(e => ['Published','Active'].includes(e.status));
  const facts = live.map(e => activityFacts(s, e));
  const head = ds.pageHead({eyebrow:'REAL-WORLD EXPERIENCES', title:'Outdoor Activities', lead:'Trips, hikes, camps and outdoor events your institution organizes. Published activities appear in the regular Explore page, organized by you.', actions:scopedLink(ctx,'Create Outdoor Activity', 'organization/activities/new', 'button primary') + scopedLink(ctx,'Create new…', 'organization/create', 'button quiet')});
  if (!list.length) return head + ds.empty('Plan your first Outdoor Activity.', 'Seven guided stages: the experience, location, safety, seats, booking rules and Supervisors — then publish it to Explore.', scopedLink(ctx,'Create Outdoor Activity', 'organization/activities/new', 'button primary'), {art:'outdoor'});
  return head
    + ds.kpis([ds.kpi({label:'Published activities', value:live.length, hint:`${list.filter(e => e.status === 'Draft').length} draft${list.filter(e => e.status === 'Draft').length === 1 ? '' : 's'}`}), ds.kpi({label:'Confirmed places', value:facts.reduce((n, f) => n + f.confirmed, 0), of:live.reduce((n, e) => n + Number(e.capacity || 0), 0), href:scopedPath(ctx,'organization/bookings')}), ds.kpi({label:'Waiting list', value:facts.reduce((n, f) => n + f.waiting, 0), hint:`${facts.reduce((n, f) => n + f.held, 0)} seat offer${facts.reduce((n, f) => n + f.held, 0) === 1 ? '' : 's'} held`, href:scopedPath(ctx,'organization/bookings?view=waitlist'), tone:facts.some(f => f.waiting) ? 'attention' : ''}), ds.kpi({label:'Sessions needing a Supervisor', value:facts.reduce((n, f) => n + f.needsSupervisor.length, 0), tone:facts.some(f => f.needsSupervisor.length) ? 'critical' : '', hint:'Check-in is disabled until one accepts'})])
    + ds.filterRow({statuses:['Draft','Published','Completed','Cancelled','Archived'], placeholder:'Search activities, places or kinds…'})
    + `<div class="oa-grid">${list.map((e, n) => activityCard(ctx, e, n)).join('')}</div><p class="no-results" hidden>No activities match. Try another search or state.</p>`;
}

/* --------------------------------------------------------------- detail */

export function renderLiveActivityDetail(ctx, e, data) {
  const {history,operations,staff} = data;
  const f = activityFacts(ctx.s,e), tab = ctx.route.query.get('tab') || 'overview';
  const path = `organization/activities/${e.id}`;
  const actions = (e.canEdit ? scopedLink(ctx,e.status === 'Draft' ? 'Continue editing' : 'Revise published details',path+'/edit','button primary') : '')
    + (e.status === 'Published' ? `<a class="button quiet" href="${exploreLink(e.id)}">View in Explore</a>` : '')
    + (e.canClose ? u.button('Close bookings…','activity-close-bookings',{id:e.id},'button quiet') : '')
    + (e.canCancel ? u.button('Cancel activity…','activity-cancel',{id:e.id},'button quiet') : '');
  const hero = `<p class="breadcrumbs">${scopedLink(ctx,'Outdoor Activities','organization/activities','text-link')} / ${esc(e.title)}</p>
    <section class="oa-hero iw-reveal"><img src="${esc(e.cover || 'assets/home-redesign/forest-hike.jpg')}" alt="${esc(e.coverAlt || '')}">
    <div class="oa-hero-copy"><div class="oa-card-top"><span class="oa-kind is-inline">${esc(kindLabel(e.kind))}</span>
    ${windowChip(f.window)}${e.revision ? `<span>Version ${esc(e.revision)}</span>` : ''}</div>
    <h1>${esc(e.title)}</h1><p class="ds-lead">${esc(e.description || '')}</p>
    <ul class="oa-meta is-row"><li>${esc(u.date(e.start))} · ${esc(e.timezone || '')}</li><li>${esc(e.venue || '')}</li>
    <li>${esc(e.cost?.type === 'Paid' ? `${e.cost.price} ${e.cost.currency} · price disclosure` : 'Free')}</li></ul>
    <div class="actions">${actions}</div></div></section>`;
  const tabs = ds.tabs([['Overview','overview'],['Bookings','bookings'],['Waiting list','waitlist'],['Schedule','schedule'],['Attendance','attendance'],
    ['Staff','staff'],['Completion & reports','completion'],['Safety','safety'],['History','history']]
    .map(([label,key])=>[label,scopedPath(ctx,path+'?tab='+key),key]),tab,'Outdoor Activity sections');
  let content;
  if (tab === 'history') content = ds.panel({title:'Activity history',body:history.length ?
    `<ol class="iw-history">${history.map(event=>`<li><time>${esc(u.date(event.atUtc))}</time><span><strong>${esc(event.action)}</strong>
    ${event.reason ? ` · ${esc(event.reason)}` : ''}</span><small>${esc(event.actor || 'System')}</small></li>`).join('')}</ol>` :
    '<p class="iw-muted">No changes recorded.</p>'});
  else if (e.status === 'Draft' && ['bookings','waitlist'].includes(tab))
    content = ds.empty('Publish to start taking bookings.','This draft is private.', '', {art:false});
  else if (tab === 'bookings') content = bookingsTab(ctx,e,f);
  else if (tab === 'waitlist') content = waitlistTab(ctx,e,f);
  else if (tab === 'attendance') content = renderAttendance(operations);
  else if (tab === 'completion') content = renderCompletion(operations);
  else if (tab === 'safety') content = renderSafety(operations);
  else if (tab === 'staff') content = renderStaff(staff);
  else if (tab === 'schedule') content = ds.panel({title:'Schedule',body:`<ol class="oa-schedule">
    ${f.sessions.map(item=>`<li><span>${esc(u.date(item.date))}</span><div><strong>${esc(item.title)}</strong>
      <small>${esc(item.time)}–${esc(item.endTime)} · ${esc(e.timezone)} · ${esc(item.format)}</small></div></li>`).join('') ||
      '<li class="iw-muted">No sessions scheduled.</li>'}</ol>`});
  else content = ds.kpis([ds.kpi({label:'Confirmed places',value:f.confirmed,of:e.capacity}),
    ds.kpi({label:'Seat offers held',value:f.held}),ds.kpi({label:'Waiting list',value:f.waiting})]) +
    ds.panel({title:'Activity details',body:`<dl class="iw-facts">${[
      ['Organizer',e.organizer],['Meeting point',e.meetingPoint],['Eligibility',e.eligibility],['Consent',e.consent],
      ['Safety',e.safety],['Safety contact',e.contact],['Cancellation policy',e.cancellation],
      ['Booking closes',e.bookingClosesAtUtc ? new Date(e.bookingClosesAtUtc).toLocaleString('en-GB',
        {timeZone:e.timezone,dateStyle:'medium',timeStyle:'short'})+' · '+e.timezone : ''],
      ['Cancellation reason',e.cancellationReason]
    ].filter(([,value])=>value).map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`});
  return hero + tabs + `<div class="oa-tab" data-tab="${esc(tab)}">${content}</div>`;
}

export function renderActivityDetail(ctx, e) {
  const {s, route:r} = ctx, f = activityFacts(s, e), tab = r.query.get('tab') || 'overview';
  const primary = [], more = [];
  if (e.status === 'Draft') primary.push(scopedLink(ctx,'Continue editing', `organization/activities/${e.id}/edit`, 'button primary'), u.button('Publish', 'activity-publish', {id:e.id}, 'button secondary'));
  if (['Published','Active'].includes(e.status)) { primary.push(u.button('Appoint Supervisor', 'activity-appoint', {experience:e.id}, 'button primary')); more.push(u.link('Revise published details', `organization/activities/${e.id}/edit`, 'iw-menu-item'), u.button('Close after closing report', 'activity-close', {id:e.id}, 'iw-menu-item')); }
  if (e.status !== 'Draft') primary.push(`<a class="button quiet" href="${esc(exploreLink(e.id))}">View in Explore${u.icon('arrow')}</a>`);
  more.push(u.button('Make a separate copy', 'activity-duplicate', {id:e.id}, 'iw-menu-item'));
  if (e.status === 'Completed') more.push(u.button('Archive', 'activity-archive', {id:e.id}, 'iw-menu-item'));
  if (!['Cancelled','Completed','Archived'].includes(e.status)) more.push(u.button('Cancel activity…', 'activity-cancel', {id:e.id}, 'iw-menu-item is-danger'));
  const menu = `<details class="iw-menu"><summary class="button quiet">More<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg></summary><div class="iw-menu-panel">${more.join('')}</div></details>`;
  const published = r.query.get('published') === '1' && ['Published','Active'].includes(e.status) ? ds.banner('positive', 'Published to Explore.', `Individuals can now discover and book <strong>${esc(e.title)}</strong> in the regular Explore page, organized by ${esc(orgFor(s)?.name || 'your institution')}. ${f.needsSupervisor.length ? 'Some sessions still need a Supervisor before check-in can open.' : ''}`, `<a class="button primary small" href="${esc(exploreLink(e.id))}">Open in Explore</a>${f.needsSupervisor.length ? u.button('Appoint Supervisor', 'activity-appoint', {experience:e.id}, 'button quiet small') : ''}${u.link('Create another', 'organization/create', 'button quiet small')}`) : '';
  const hero = `<p class="breadcrumbs">${scopedLink(ctx,'Outdoor Activities', 'organization/activities', 'text-link')} / ${esc(e.title)}</p>${published}<section class="oa-hero iw-reveal"><img src="${esc(e.cover || 'assets/home-redesign/forest-hike.jpg')}" alt="${esc(e.coverAlt || '')}"><div class="oa-hero-copy"><div class="oa-card-top"><span class="oa-kind is-inline">${u.icon(e.kind === 'Camp' ? 'tent' : 'mountain')}${esc(kindLabel(e.kind))}</span>${windowChip(f.window)}<span class="iw-status-note">Version ${esc(e.version || 1)}</span></div><h1>${esc(e.title)}</h1><p class="ds-lead">${esc(e.description || '')}</p><ul class="oa-meta is-row"><li>${u.icon('calendar')}${esc(u.date(e.start))}${e.end && e.end !== e.start ? ` – ${esc(u.date(e.end))}` : ''}</li><li>${u.icon('pin')}${esc(e.venue || '')}${e.city ? `, ${esc(e.city)}` : ''}</li><li>${u.icon('ticket')}${esc(e.cost?.type === 'Paid' ? `${e.cost.price} ${e.cost.currency} · simulated` : 'Free')}</li></ul><div class="actions">${primary.join('')}${menu}</div>${e.legacyOwner ? `<p class="iw-muted">${u.icon('history')} Migrated from ${esc(e.legacyOwner.name)} (retired Outdoor Provider). ${esc(e.archivedReason || '')}</p>` : ''}</div></section>`;
  const tabs = ds.tabs([['Overview', `organization/activities/${e.id}`, 'overview'], ['Bookings', `organization/activities/${e.id}?tab=bookings`, 'bookings', f.pending || 0], ['Waiting list', `organization/activities/${e.id}?tab=waitlist`, 'waitlist', f.waiting || 0], ['Schedule & attendance', `organization/activities/${e.id}?tab=attendance`, 'attendance', f.needsSupervisor.length || 0], ['Completion', `organization/activities/${e.id}?tab=completion`, 'completion'], ['Staff', `organization/activities/${e.id}?tab=staff`, 'staff'], ['Reports', `organization/activities/${e.id}?tab=reports`, 'reports'], ['History', `organization/activities/${e.id}?tab=history`, 'history']], tab, 'Outdoor Activity sections');
  let body = '';
  if (e.status === 'Draft' && !['overview','history'].includes(tab)) body = ds.empty('Publish to start taking bookings.', 'Bookings, attendance and completion begin after publication. Drafts never appear in Explore.', scopedLink(ctx,'Continue editing', `organization/activities/${e.id}/edit`, 'button primary'), {art:false});
  else if (tab === 'bookings') body = bookingsTab(ctx, e, f);
  else if (tab === 'waitlist') body = waitlistTab(ctx, e, f);
  else if (tab === 'attendance') body = scheduleTab(ctx, e, f) + renderActivityAttendance(ctx, e);
  else if (tab === 'completion') body = renderEvaluations(ctx);
  else if (tab === 'staff') body = staffTab(ctx, e, f);
  else if (tab === 'reports') body = reportsTab(ctx, e, f);
  else if (tab === 'history') body = historyTab(ctx, e);
  else body = overviewTab(ctx, e, f);
  return hero + tabs + `<div class="oa-tab" data-tab="${esc(tab)}">${body}</div>`;
}

function overviewTab(ctx, e, f) {
  const {s} = ctx, rep = activityReport(s, e.id);
  const facts = (rows) => `<dl class="iw-facts">${rows.filter(([, v]) => v).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
  const events = timelineEvents(s, {...scopeFor(s, 'organization', ctx.person.id), activityIds:[e.id], initiativeIds:[], groupIds:[]});
  return ds.kpis([ds.kpi({label:'Places confirmed or held', value:f.occupied, of:e.capacity, hint:f.remaining ? `${f.remaining} still available` : 'Full'}), ds.kpi({label:'Waiting list', value:f.waiting, href:`organization/activities/${e.id}?tab=waitlist`, tone:f.waiting ? 'attention' : ''}), ds.kpi({label:'Awaiting your approval', value:f.pending, href:scopedPath(ctx,`organization/activities/${e.id}?tab=bookings`), tone:f.pending ? 'attention' : ''}), ds.kpi({label:'Sessions needing a Supervisor', value:f.needsSupervisor.length, tone:f.needsSupervisor.length ? 'critical' : '', href:`organization/activities/${e.id}?tab=staff`})])
    + `<div class="ds-grid is-2-1">${ds.panel({title:'From booking to completion', eyebrow:'THREE SEPARATE FACTS', body:ds.funnel([{label:'Bookings made', value:rep?.bookingCount || 0}, {label:'Confirmed places', value:rep?.confirmed || 0}, {label:'Attended a session (Present/Late)', value:(rep?.rows || []).filter(x => x.present + x.late > 0).length, hint:'Recorded by the Supervisor'}, {label:'Completed', value:rep?.completed || 0, hint:'Published criteria + evaluation'}]) + '<p class="iw-muted">Each stage is a separate record. A booking is not attendance, and attendance is not completion.</p>'})}
      ${ds.panel({title:'Schedule', eyebrow:'SESSIONS', actions:u.link('Attendance', `organization/activities/${e.id}?tab=attendance`, 'text-link'), body:`<ol class="oa-schedule">${f.sessions.map(ss => `<li><time><b>${esc(new Date(`${ss.date}T12:00:00`).getDate())}</b><span>${esc(new Date(`${ss.date}T12:00:00`).toLocaleDateString('en-GB', {month:'short'}))}</span></time><div><strong>${esc(ss.title)}</strong><small>${esc(ss.time)}–${esc(ss.endTime)} · ${esc(ss.venue || e.venue || '')}</small></div>${f.covered(ss) ? ds.chip('Supervised', 'Supervised') : ds.chip('Needs Supervisor')}</li>`).join('') || '<li class="iw-muted">No sessions yet.</li>'}</ol>`})}</div>`
    + `<div class="ds-grid is-2">${ds.panel({title:'Logistics', eyebrow:'WHERE & HOW', body:facts([['Venue', e.venue], ['Meeting point', e.meetingPoint], ['Address', e.address], ['City', `${e.city || ''}${e.country ? `, ${e.country}` : ''}`], ['Getting there', e.transport], ['Accessibility', e.accessibility], ['Time zone', e.timezone], ['Booking window', `${u.date(e.registrationOpen)} – ${u.date(e.registrationClose)}`]])})}
      ${ds.panel({title:'Eligibility & safety', eyebrow:'PUBLISHED TO PARTICIPANTS', body:facts([['Audience', `${e.audience || ''}${e.minAge ? ` · ages ${e.minAge}${e.maxAge ? `–${e.maxAge}` : '+'}` : ''}`], ['Eligibility', e.eligibility], ['Conditions', e.conditions], ['Safety', e.safety], ['Safety contact', e.contact], ['Consent', e.consent], ['Cancellation', e.cancellation], ['Completion', e.completion]])})}</div>`
    + ds.panel({title:'Activity timeline', eyebrow:'SHARED OPERATIONAL TIMELINE', body:renderTimeline(s, events, {limit:8})});
}

function bookingsTab(ctx, e, f) {
  const {s} = ctx;
  const rows = f.bookings.slice().sort((a, b) => String(b.created).localeCompare(String(a.created))).map(b => { const offer = s.offers.filter(o => o.bookingId === b.id).at(-1); return `<tr data-search="${esc(`${nameOf(s, b.personId)} ${b.id}`)}" data-status="${esc(b.status)}"><td>${u.avatar(nameOf(s, b.personId))}<span class="oa-person"><strong>${esc(nameOf(s, b.personId))}</strong><small>${esc(b.id)}</small></span></td><td>${ds.chip(b.status)}${offer?.status === 'Offered' ? `<small class="oa-sub">offer until ${esc(new Intl.DateTimeFormat('en-GB', {dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Amman'}).format(new Date(offer.expires)))}</small>` : ''}</td><td>${esc(b.mode || 'In-person')}</td><td>${esc(u.date(b.created))}</td><td><div class="actions">${u.button('Details', 'booking-detail', {id:b.id}, 'button quiet small')}${!e.serverActivity && b.status === 'Pending Approval' ? u.button('Approve place', 'booking-approve', {id:b.id}, 'button primary small') : ''}${(e.serverActivity ? b.canManage : !['Cancelled','Completed','Declined','Offer Expired','Rejected'].includes(b.status)) ? u.button('Cancel place', 'booking-cancel', {id:b.id}, 'button quiet small') : ''}</div></td></tr>`; });
  return `<div class="ds-section-head"><div><p class="eyebrow">A PLACE, CLEARLY CONFIRMED</p><h2>Bookings</h2><p class="iw-muted">Cancelling a confirmed place automatically offers it to the next eligible person on the waiting list.</p></div><div class="actions">${e.serverActivity ? '' : u.button('Export CSV', 'activity-export', {id:e.id}, 'button quiet small')}</div></div>`
    + ds.filterRow({statuses:['Pending Approval','Confirmed','Waitlisted','Seat Offered','Checked In','Completed','Cancelled','Offer Expired','Declined'], placeholder:'Search participant or booking…'})
    + (rows.length ? `<div class="table-scroll ds-table" tabindex="0" role="region" aria-label="Bookings for ${esc(e.title)}"><table><thead><tr><th scope="col">Participant</th><th scope="col">Booking state</th><th scope="col">Mode</th><th scope="col">Booked</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${rows.join('')}</tbody></table></div><p class="no-results" hidden>No bookings match.</p>` : ds.empty('No bookings yet.', 'Bookings appear here as Individuals book from Explore.', `<a class="button quiet" href="${esc(exploreLink(e.id))}">Open in Explore</a>`, {art:'bookings'}));
}

function waitlistTab(ctx, e, f) {
  const {s} = ctx, waiting = f.bookings.filter(b => b.status === 'Waitlisted').sort((a, b) => String(a.created).localeCompare(String(b.created))), offers = s.offers.filter(o => o.experienceId === e.id), active = offers.filter(o => o.status === 'Offered');
  const hours = e.offerHours || s.settings.providerOfferHours || 24;
  return `<div class="oa-queue"><div>${active.map(o => `<article class="oa-offer"><p class="eyebrow">A PLACE IS BEING HELD</p><h3>${esc(nameOf(s, o.personId))}</h3><p>Offer expires ${esc(new Intl.DateTimeFormat('en-GB', {dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Amman'}).format(new Date(o.expires)))} · Asia/Amman</p>${!e.serverActivity && demoEnabled ? `<div class="actions">${u.button('View as participant · demo', 'view-booking', {id:o.bookingId, person:o.personId}, 'button quiet small')}${u.button('Advance demo clock to expiry', 'offer-expire', {id:o.id}, 'button quiet small')}</div>` : ''}</article>`).join('')}
    ${ds.panel({title:'Waiting list', eyebrow:'QUEUED IN ORDER', body:waiting.length ? `<ol class="oa-waitlist">${waiting.map((b, i) => `<li><span class="oa-pos">${i + 1}</span>${u.avatar(nameOf(s, b.personId))}<span class="oa-person"><strong>${esc(nameOf(s, b.personId))}</strong><small>joined ${esc(u.date(b.created))}</small></span>${ds.chip('Waitlisted', 'Queued')}</li>`).join('')}</ol>` : '<p class="iw-muted">No one is waiting. New eligible participants join the queue when places are full.</p>'})}
    ${ds.panel({title:'Seat-offer history', body:offers.length ? `<ul class="oa-history">${offers.slice().reverse().map(o => `<li><span>${esc(nameOf(s, o.personId))}</span>${ds.chip(o.status === 'Offered' ? 'Seat Offered' : o.status)}<small>${esc(u.date(o.created))}</small></li>`).join('')}</ul>` : '<p class="iw-muted">No seat offers yet.</p>'})}</div>
    <aside class="oa-seats"><p class="eyebrow">${esc(e.title)}</p><b>${f.remaining}</b><p>places available</p><div class="ds-meter"><i style="--w:${Math.min(100, f.occupied / Math.max(1, e.capacity) * 100)}%"></i></div><small>${f.occupied} / ${esc(e.capacity)} confirmed or held</small>${e.serverActivity ? '<p>Available places are offered automatically in queue order.</p>' : `${u.button('Offer the next available place', 'offer-issue', {experience:e.id}, 'button primary')}<form data-form="activity-offer-policy" data-id="${esc(e.id)}">${u.field('hours', 'Future offer hold time (hours)', hours, 'number', true, 'min="1" max="168" step="any"')}<button class="button quiet small">Save hold time</button></form><small>Issued offers keep their original deadline.</small>`}</aside></div>`;
}

function scheduleTab(ctx, e, f) {
  return `<div class="ds-section-head"><div><p class="eyebrow">SCHEDULE</p><h2>Sessions</h2></div></div><div class="oa-sessions">${f.sessions.map(ss => { const appts = ctx.s.appointments.filter(a => a.experienceId === e.id && a.sessionIds.includes(ss.id) && ['Accepted','Invited'].includes(a.status)); return `<article class="oa-session ${f.covered(ss) ? '' : 'is-uncovered'}"><time><b>${esc(new Date(`${ss.date}T12:00:00`).getDate())}</b><span>${esc(new Date(`${ss.date}T12:00:00`).toLocaleDateString('en-GB', {month:'short'}))}</span></time><div><h3>${esc(ss.title)}</h3><p>${esc(ss.time)}–${esc(ss.endTime)} · ${esc(ss.format || 'In-person')} · ${esc(ss.venue || e.venue || '')}</p><p class="iw-muted">${appts.length ? appts.map(a => `${esc(a.personId ? nameOf(ctx.s, a.personId) : a.email)} (${esc(a.status === 'Accepted' ? 'on duty' : 'invited — not yet active')})`).join(', ') : 'No Supervisor appointed'}</p></div>${f.covered(ss) ? ds.chip('Supervised') : ds.chip('Needs Supervisor')}</article>`; }).join('')}</div>`;
}

function staffTab(ctx, e, f) {
  const {s} = ctx, appts = s.appointments.filter(a => a.experienceId === e.id);
  const rows = appts.map(ap => { const expired = ap.status === 'Invited' && ap.expires && Date.parse(ap.expires) <= nowMs(s), state = expired ? 'Expired' : ap.status; return `<tr data-search="${esc(`${ap.personId ? nameOf(s, ap.personId) : ''} ${ap.email || ''}`)}" data-status="${esc(state)}"><td>${u.avatar(ap.personId ? nameOf(s, ap.personId) : ap.email)}<span class="oa-person"><strong>${esc(ap.personId ? nameOf(s, ap.personId) : ap.email)}</strong><small>${esc(ap.email || '')}${ap.personId ? '' : ' · no account yet'}</small></span></td><td>${ap.sessionIds.length} session${ap.sessionIds.length === 1 ? '' : 's'}<small class="oa-sub">${esc(ap.sessionIds.map(id => s.experienceSessions.find(x => x.id === id)?.title).filter(Boolean).join(', '))}</small></td><td>${ds.chip(state === 'Accepted' ? 'Active' : state === 'Invited' ? 'Invited' : state, state === 'Accepted' ? 'Active' : state)}${ap.status === 'Invited' && ap.expires ? `<small class="oa-sub">expires ${esc(u.date(ap.expires))}</small>` : ''}${ap.revokedAt ? `<small class="oa-sub">revoked ${esc(u.date(ap.revokedAt))}</small>` : ''}</td><td><div class="actions">${ap.status === 'Invited' && ap.token ? u.button('Copy link', 'appointment-copy', {token:ap.token}, 'button quiet small') : ''}${['Invited','Expired'].includes(ap.status) || expired ? u.button('Resend', 'appointment-resend', {id:ap.id}, 'button quiet small') : ''}${['Invited','Accepted'].includes(ap.status) ? u.button('Revoke', 'appointment-revoke', {id:ap.id}, 'button quiet small') : ''}${demoEnabled && ap.personId && ap.status === 'Accepted' ? u.button('View as Supervisor · demo', 'view-supervisor', {person:ap.personId}, 'button quiet small') : ''}</div></td></tr>`; });
  return `<div class="ds-section-head"><div><p class="eyebrow">THE PEOPLE IN THE FIELD</p><h2>Supervisors</h2><p class="iw-muted">Appointed by email for named sessions. A pending invitation grants nothing; only an accepted appointment enables check-in for its sessions.</p></div><div class="actions">${['Published','Active'].includes(e.status) ? u.button('Appoint Supervisor', 'activity-appoint', {experience:e.id}, 'button primary') : ''}</div></div>`
    + (f.needsSupervisor.length ? ds.banner('critical', `${f.needsSupervisor.length} upcoming session${f.needsSupervisor.length === 1 ? '' : 's'} need${f.needsSupervisor.length === 1 ? 's' : ''} a Supervisor`, `${esc(f.needsSupervisor.map(ss => ss.title).join(', '))} — check-in stays disabled until an appointment is accepted.`) : '')
    + (rows.length ? `<div class="table-scroll ds-table" tabindex="0" role="region" aria-label="Supervisor appointments"><table><thead><tr><th scope="col">Supervisor</th><th scope="col">Sessions</th><th scope="col">Appointment</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>${rows.join('')}</tbody></table></div>` : ds.empty('No Supervisor appointed yet.', 'Appoint someone by email for the sessions they will supervise. They accept with a matching, verified account.', ['Published','Active'].includes(e.status) ? u.button('Appoint Supervisor', 'activity-appoint', {experience:e.id}, 'button primary') : '', {art:'people'}))
    + u.note('Revoking ends future access immediately. Attendance and evaluations they recorded stay attributed to them. Delivery is simulated — copy the link to share it.');
}

function reportsTab(ctx, e, f) {
  const {s} = ctx, rep = activityReport(s, e.id, {from:ctx.route.query.get('from') || '', to:ctx.route.query.get('to') || ''});
  const closing = s.closingReports.filter(x => x.experienceId === e.id);
  const statusCounts = ['Confirmed','Checked In','Completed','Waitlisted','Seat Offered','Pending Approval','Cancelled'].map(st => ({label:st, value:f.bookings.filter(b => b.status === st).length})).filter(x => x.value);
  return `<div class="ds-section-head"><div><p class="eyebrow">FROM THE ORIGINAL RECORDS</p><h2>Activity report</h2></div><div class="actions">${u.button('Export CSV', 'activity-export', {id:e.id}, 'button quiet small')}</div></div>
    <div class="ds-grid is-2">${ds.panel({title:'Session attendance facts', body:ds.donut({title:`Attendance records for ${e.title}`, parts:[{label:'Present', value:rep.present, tone:'good'}, {label:'Late', value:rep.late, tone:'warning'}, {label:'Absent', value:rep.absent, tone:'critical'}, {label:'Not recorded', value:rep.notRecorded, tone:'muted'}], center:{value:rep.present + rep.late, label:'attended'}, summary:`Per booking × session. ${rep.notRecorded} expected records are not recorded yet.`})})}
    ${ds.panel({title:'Booking states', body:ds.bars({title:'Bookings by state', items:statusCounts, summary:`${rep.bookingCount} bookings in total; ${rep.queued} queued; ${rep.held} active seat offers.`})})}</div>`
    + ds.panel({title:'Per participant', flush:true, body:rep.rows.length ? `<div class="table-scroll ds-table" tabindex="0" role="region" aria-label="Per-participant report"><table><thead><tr>${['Participant','Booking','State','Present','Late','Absent','Not recorded','Qualifying','Completion'].map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rep.rows.map(x => `<tr><td>${esc(nameOf(s, x.personId))}</td><td><code>${esc(x.bookingId)}</code></td><td>${ds.chip(x.status)}</td><td>${x.present}</td><td>${x.late}</td><td>${x.absent}</td><td>${x.notRecorded}</td><td>${x.qualifying}</td><td>${ds.chip(x.completion)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="iw-muted" style="padding:20px">No bookings yet.</p>'})
    + ds.panel({title:'Supervisor closing reports', body:closing.length ? closing.map(x => `<article class="notice-row"><h3>${esc(nameOf(s, x.supervisorId))} ${ds.chip(x.status === 'Submitted' ? 'Submitted report' : x.status, x.status)}</h3><p>${esc(x.summary)}</p><small>${esc(x.exceptions || 'No exceptions recorded.')}</small></article>`).join('') : '<p class="iw-muted">No closing report yet. Closing the activity requires one.</p>'});
}

function historyTab(ctx, e) {
  const {s} = ctx, events = timelineEvents(s, {...scopeFor(s, 'organization', ctx.person.id), activityIds:[e.id], initiativeIds:[], groupIds:[]});
  return `<div class="ds-grid is-2-1">${ds.panel({title:'Timeline', eyebrow:'SHARED OPERATIONAL TIMELINE', body:renderTimeline(s, events, {lanes:['past'], limit:40})})}${ds.panel({title:'Versions', eyebrow:'PUBLISHED TERMS', body:`<ol class="iw-history">${(e.history || []).slice().reverse().map(h => `<li><time>${esc(u.date(h.at))}</time><span><strong>${esc(h.change || 'Updated')}</strong>${h.reason ? ` · ${esc(h.reason)}` : ''}</span><small>${esc(h.actorId === 'system' ? 'System' : nameOf(s, h.actorId))}</small></li>`).join('') || '<li class="iw-muted">No changes recorded yet.</li>'}</ol><p class="iw-muted">Bookings keep the version they agreed to; revisions notify booked participants.</p>`})}</div>`;
}

/* ------------------------------------------------------- bookings hub */

export function renderBookingsHub(ctx) {
  const {s, route:r} = ctx, list = activityList(ctx).filter(e => e.status !== 'Draft'), view = r.query.get('view') || 'all';
  const facts = list.map(e => ({e, f:activityFacts(s, e)}));
  const all = facts.flatMap(({e, f}) => f.bookings.map(b => ({b, e})));
  const head = ds.pageHead({eyebrow:'OUTDOOR ACTIVITY BOOKINGS', title:'Bookings & waiting list', lead:'Every booking across your Outdoor Activities, with capacity and queues in one place. Initiative applications live in Applications.', actions:scopedLink(ctx,'Outdoor Activities', 'organization/activities', 'button quiet')});
  if (!list.length) return head + ds.empty('No published activities yet.', 'Publish an Outdoor Activity to start receiving bookings.', scopedLink(ctx,'Create Outdoor Activity', 'organization/activities/new', 'button primary'), {art:'bookings'});
  const rows = all.filter(({b}) => view !== 'waitlist' || ['Waitlisted','Seat Offered'].includes(b.status)).sort((a, b) => String(b.b.created).localeCompare(String(a.b.created)));
  return head
    + ds.kpis([ds.kpi({label:'Confirmed places', value:facts.reduce((n, x) => n + x.f.confirmed, 0), of:list.reduce((n, e) => n + Number(e.capacity || 0), 0)}), ds.kpi({label:'Waiting list', value:facts.reduce((n, x) => n + x.f.waiting, 0), tone:facts.some(x => x.f.waiting) ? 'attention' : ''}), ds.kpi({label:'Seat offers held', value:facts.reduce((n, x) => n + x.f.held, 0)}), ds.kpi({label:'Awaiting approval', value:facts.reduce((n, x) => n + x.f.pending, 0), tone:facts.some(x => x.f.pending) ? 'attention' : ''})])
    + ds.panel({title:'Capacity by activity', eyebrow:'CONFIRMED + HELD vs PLACES', body:ds.bars({title:'Capacity used by activity', items:facts.map(({e, f}) => ({label:e.title, sub:`${f.waiting} waiting`, value:f.occupied, of:e.capacity, href:scopedPath(ctx,`organization/activities/${e.id}?tab=bookings`)})), max:Math.max(1, ...list.map(e => Number(e.capacity) || 1)), summary:'Bar length is places confirmed or held by an active offer, out of each activity’s capacity.'})})
    + ds.tabs([['All bookings', scopedPath(ctx,'organization/bookings'), 'all'], ['Waiting & offered', scopedPath(ctx,'organization/bookings?view=waitlist'), 'waitlist']], view, 'Booking views')
    + ds.filterRow({statuses:['Pending Approval','Confirmed','Waitlisted','Seat Offered','Checked In','Completed','Cancelled','Offer Expired'], placeholder:'Search participant, activity or booking…'})
    + (rows.length ? `<div class="table-scroll ds-table" tabindex="0" role="region" aria-label="Bookings"><table><thead><tr><th scope="col">Participant</th><th scope="col">Activity</th><th scope="col">State</th><th scope="col">Booked</th><th scope="col"><span class="sr-only">Open</span></th></tr></thead><tbody>${rows.map(({b, e}) => `<tr data-search="${esc(`${nameOf(s, b.personId)} ${e.title} ${b.id}`)}" data-status="${esc(b.status)}"><td>${u.avatar(nameOf(s, b.personId))}<span class="oa-person"><strong>${esc(nameOf(s, b.personId))}</strong><small>${esc(b.id)}</small></span></td><td>${esc(e.title)}<small class="oa-sub">${esc(u.date(e.start))}</small></td><td>${ds.chip(b.status)}</td><td>${esc(u.date(b.created))}</td><td>${scopedLink(ctx,'Open', `organization/activities/${e.id}?tab=${b.status === 'Waitlisted' ? 'waitlist' : 'bookings'}`, 'button quiet small')}</td></tr>`).join('')}</tbody></table></div><p class="no-results" hidden>No bookings match.</p>` : ds.empty(view === 'waitlist' ? 'No one is waiting.' : 'No bookings yet.', 'Bookings from Explore appear here.', '', {art:'bookings'}));
}

/* ------------------------------------------------------------ actions */

export function activityAction(action, target, ctx) {
  const d = target.dataset, {s} = ctx;
  const simple = {'activity-publish':['activity.experience.publish', 'Published. It is now visible in the regular Explore page.'], 'booking-approve':['activity.booking.approve', 'Place confirmed. The participant was notified.'], 'offer-issue':['activity.offer.issue', 'Seat offered to the next eligible person in the queue.']};
  if (simple[action]) { ctx.run(simple[action][0], {id:d.id, experienceId:d.experience}, simple[action][1]); if (action === 'activity-publish') ctx.go(`organization/activities/${d.id}?published=1`); else ctx.render(); return true; }
  if (action === 'activity-duplicate') { const id = ctx.run('activity.experience.duplicate', {id:d.id}, 'Separate draft copy created.'); ctx.go(`organization/activities/${id}/edit`); return true; }
  if (action === 'activity-close') { u.confirm('Close this Outdoor Activity?', 'It moves to Completed. This requires the assigned Supervisor’s closing report. Records stay available.', () => { ctx.run('activity.experience.close', {id:d.id}, 'Activity closed as completed.'); ctx.render(); }); return true; }
  if (action === 'activity-cancel' || action === 'activity-archive') { u.modal(action === 'activity-cancel' ? 'Cancel this Outdoor Activity?' : 'Archive this Outdoor Activity?', `<p>${action === 'activity-cancel' ? 'Open bookings are cancelled and every booked participant is notified with your reason. Attendance and completion already recorded stay in history.' : 'It leaves your active list. Records remain for reports.'}</p>${u.area('reason', 'Reason shared with participants', '', true)}`, v => { ctx.run(action === 'activity-cancel' ? 'activity.experience.cancel' : 'activity.experience.archive', {id:d.id, reason:v.reason}, action === 'activity-cancel' ? 'Activity cancelled and participants notified.' : 'Archived.'); ctx.render(); }, action === 'activity-cancel' ? 'Cancel activity' : 'Archive'); return true; }
  if (action === 'booking-cancel') { u.modal('Cancel this place?', `<p>The participant is notified. The freed place is offered to the next eligible person on the waiting list.</p>${u.area('reason', 'Reason (shared with the participant)', '', true)}`, v => { ctx.run('activity.booking.cancel', {id:d.id, reason:v.reason}, 'Place cancelled. The waiting list was updated.'); ctx.render(); }, 'Cancel place'); return true; }
  if (action === 'booking-detail') { const b = s.bookings.find(x => x.id === d.id), e = s.experiences.find(x => x.id === b.experienceId); u.modal('Booking detail', `<div class="oa-detail">${u.avatar(nameOf(s, b.personId))}<div><h3>${esc(nameOf(s, b.personId))}</h3><p>${esc(e.title)}</p>${ds.chip(b.status)}</div></div><dl class="iw-facts is-compact"><div><dt>Booking reference</dt><dd><code>${esc(b.id)}</code></dd></div><div><dt>Check-in code</dt><dd>${esc(b.credential || 'Issued when the place is confirmed')}</dd></div><div><dt>Mode</dt><dd>${esc(b.mode || 'In-person')}</dd></div><div><dt>Agreed terms</dt><dd>Version ${esc(b.terms?.version || e.version || 1)}${b.eligibility ? ` · consent recorded ${esc(u.date(b.eligibility.at))}` : ''}</dd></div>${Object.entries(b.answers || {}).map(([k, v]) => `<div><dt>${esc(e.participantForm?.questions?.find(q => q.id === k)?.label || k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl><ol class="iw-history">${(b.history || []).map(h => `<li><time>${esc(u.date(h.at))}</time><span>${esc(h.change || `${h.from} → ${h.to}`)}${h.reason ? ` · ${esc(h.reason)}` : ''}</span></li>`).join('')}</ol>${u.note('The check-in code is a demonstration string, not a signed or secure credential.')}`, () => {}, 'Close', {readonly:true}); return true; }
  if (action === 'offer-expire') { const offer = s.offers.find(o => o.id === d.id); ctx.run('demo.clock', {at:new Date(Date.parse(offer.expires) + 1).toISOString()}, 'Demo clock advanced; expired offers were reconciled.'); ctx.render(); return true; }
  if (action === 'view-booking' || action === 'view-supervisor') { ctx.localUI.returnIdentity = ctx.person.id; ctx.run('demo.signin', {personId:d.person}, 'Changed to the named development identity.'); ctx.go(action === 'view-booking' ? `participant/bookings/${d.id}` : 'supervisor/dashboard'); return true; }
  if (action === 'appointment-copy') { const link = appointmentLink(d.token); navigator.clipboard?.writeText(link).then(() => u.toast('Appointment link copied.'), () => u.modal('Appointment link', u.field('link', 'Link', link, 'text', false, 'readonly'), () => {}, 'Done')); return true; }
  if (action === 'appointment-resend') { const token = ctx.run('activity.appointment.resend', {id:d.id}, 'Replacement invitation issued. The old link grants nothing.'); u.modal('Replacement appointment link', u.field('link', 'New invitation link', appointmentLink(token), 'text', false, 'readonly'), () => ctx.render(), 'Done'); return true; }
  if (action === 'appointment-revoke') { u.modal('Revoke this appointment?', `<p>They lose access to this activity’s roster, check-in and evaluations immediately. Records they authored stay attributed.</p>${u.area('reason', 'Reason (shared with them)', '', true)}`, v => { ctx.run('activity.appointment.revoke', {id:d.id, reason:v.reason}, 'Appointment revoked.'); ctx.render(); }, 'Revoke appointment'); return true; }
  if (action === 'activity-appoint') {
    const list = ownedExperiences(ctx).filter(e => ['Published','Active'].includes(e.status)); if (!list.length) throw new Error('Publish an Outdoor Activity before appointing a Supervisor.');
    const initial = list.find(x => x.id === d.experience) || list[0], sessionsOf = id => s.experienceSessions.filter(ss => ss.experienceId === id);
    u.modal('Appoint a Supervisor', `${u.select('experienceId', 'Outdoor Activity', list.map(e => [e.id, e.title]), initial.id)}${u.field('email', 'Supervisor email (existing or new account)', '', 'email', true)}<fieldset class="iw-fieldset"><legend>Sessions they supervise</legend><div id="appointment-sessions">${checkList('sessionIds', sessionsOf(initial.id).map(ss => [ss.id, `${ss.title} · ${u.date(ss.date)} ${ss.time}`]), sessionsOf(initial.id).map(ss => ss.id))}</div></fieldset>${u.checkbox('cohortPermission', 'Allow them to organize activity groups within this activity', true)}${u.note('They accept with a verified account matching this email, within 7 days. No Platform Admin approval is needed. Delivery is simulated.')}`, (v, f) => { const token = ctx.run('activity.appoint', {experienceId:v.experienceId, email:v.email, sessionIds:parseChecks(f, 'sessionIds'), cohortPermission:f.elements.cohortPermission.checked}, 'Appointment issued.'); setTimeout(() => u.modal('Appointment ready to share', `<p>Share this link with ${esc(v.email)}. Only an account verified with that email can accept it.</p>${u.field('link', 'Appointment link', appointmentLink(token), 'text', false, 'readonly')}`, () => ctx.render(), 'Done'), 60); }, 'Issue appointment');
    document.querySelector('#workspace-dialog [name=experienceId]')?.addEventListener('change', ev => { const list2 = sessionsOf(ev.target.value); document.getElementById('appointment-sessions').innerHTML = checkList('sessionIds', list2.map(ss => [ss.id, `${ss.title} · ${u.date(ss.date)} ${ss.time}`]), list2.map(ss => ss.id)); });
    return true;
  }
  if (action === 'activity-export') { const e = s.experiences.find(x => x.id === d.id), rep = activityReport(s, e.id); u.exportCSV(`deepsprout-${e.id}-report.csv`, ['Participant','Booking','State','Present','Late','Absent','Not recorded','Qualifying sessions','Completion'], rep.rows.map(x => [nameOf(s, x.personId), x.bookingId, x.status, x.present, x.late, x.absent, x.notRecorded, x.qualifying, x.completion])); return true; }
  return false;
}
export function activitySubmit(form, ctx) {
  if (form.dataset.form !== 'activity-offer-policy') return false;
  ctx.run('activity.offer.policy', {experienceId:form.dataset.id, hours:Number(form.elements.hours.value)}, 'Future offer hold time saved.'); ctx.render(); return true;
}
