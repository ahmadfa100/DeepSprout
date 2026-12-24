import * as u from '../ui.js';
import {card,emptyState,esc,head,pill,select,stat,stats,tabs} from './institution/common.js';
import * as groups from './institution/groups-live.js';
import {workspaceRequest} from '../workspace-api.js';
import * as work from './coach-work.js';
import * as reports from './reports-live.js';
import {loadGarden,renderLiveGarden} from './institution/garden.js';
import * as sessions from './institution/sessions-live.js';
import * as attendance from './attendance-live.js';
import {attendanceRequest} from '../attendance-api.js';
import * as outdoor from './institution/outdoor-operations.js';
import * as dashboard from './dashboard-live.js';

const login = '/login?returnUrl=%2Faccount%2Fprofile';
const workspace = (role,page,initiative) => (role === 'Coach' ? 'mentor' : 'supervisor')+'/'+page+
  (initiative ? '?initiative='+encodeURIComponent(initiative) : '');
const activityPath = (id,initiative) => 'supervisor/experiences'+(id || initiative ? '?'+new URLSearchParams(
  Object.entries({activity:id,initiative}).filter(([,value])=>value)) : '');
const appointmentPath = row => row.activityId ? activityPath(row.activityId) : workspace(row.role,'dashboard',row.initiativeId);

/**
 * The Supervisor menu comes from the account's own appointments, never from
 * the page being shown: initiative pages appear while an Initiative Supervisor
 * appointment can be opened, Outdoor activities while an Outdoor Activity
 * appointment can be opened. `initiative` is the scope the menu links keep
 * (the one in the URL when it is valid, otherwise the first appointment).
 */
async function supervisorDuties(access, route) {
  const initiatives = access.filter(row=>row.role === 'Supervisor' && row.canOpen);
  const assignments = await outdoor.staff('mine');
  const wanted = route.query.get('initiative');
  return {assignments,nav:{initiative:(initiatives.find(row=>row.initiativeId === wanted) || initiatives[0])?.initiativeId || null,
    outdoor:assignments.some(row=>row.canOpen)}};
}
const date = value => value ? new Date(value).toLocaleString() : '—';
const pagesFor = role => role === 'Coach' ? ['dashboard','groups','assignments','reviews','reports','group-garden','schedule'] :
  ['dashboard','students','schedule','attendance','excuses','reports','group-garden'];
export const teamPath = id => 'organization/team?initiative='+encodeURIComponent(id);

export const request = (path,payload) => workspaceRequest('/api/initiative-staff/'+path,payload);

export async function load(route, signedIn) {
  try {
    if (route.area === 'auth' && route.page === 'staff-link') return {};
    if (route.area === 'auth' && route.page === 'staff-invitation') {
      if (!signedIn) return {guest:true};
      return {invitation:await respond(route,'inspect')};
    }
    const access = await request('mine');
    if (route.area === 'auth') return {access:[...access,...await outdoor.staff('mine')]};
    const role = route.area === 'mentor' ? 'Coach' : 'Supervisor';
    const duties = role === 'Supervisor' ? await supervisorDuties(access,route) : {};
    const {assignments:outdoorDuties,nav} = duties;
    if (role === 'Supervisor' && (route.page === 'experiences' || route.page === 'dashboard' && !route.query.get('initiative') && !nav.initiative)) {
      const id = route.query.get('activity');
      if (id && !outdoorDuties.some(row=>row.activityId === id && row.canOpen)) return {error:'An active appointment for this Outdoor Activity is required.'};
      // A Supervisor without an Initiative appointment lands on their real duties (Outdoor Activities or none).
      if (route.page === 'dashboard') return {landing:true,scope:{},access,assignments:outdoorDuties,nav};
      return {outdoor:true,scope:{},assignments:outdoorDuties,nav,activity:id ? await outdoor.load(id,'assigned') : null};
    }
    if (!pagesFor(role).includes(route.page))
      return {error:'This page is unavailable in the live staff workspace.'};
    const attendancePage = role === 'Supervisor' && ['attendance','excuses'].includes(route.page);
    const scopes = attendancePage ? await attendanceRequest('/scopes/Supervisor') : access.filter(row=>row.role === role && row.canOpen);
    const selected = route.query.get('initiative');
    const id = selected || scopes[0]?.initiativeId;
    if (!id || !scopes.some(row=>row.initiativeId === id)) {
      const revoked = access.some(row=>row.role === role && row.status === 'Revoked' && (!id || id === row.initiativeId));
      return {error:revoked ? 'This appointment was revoked.' : 'An active appointment for this Initiative is required.'};
    }
    if (attendancePage) {
      const title = scopes.find(row=>row.initiativeId === id).title;
      return {access,scopes,role,id,nav,scope:{initiative:{title}},attendance:await attendance.load(role,id,route.page,route.id)};
    }
    const pending = scopes.find(row=>row.initiativeId === id && row.pendingPublication);
    if (pending) return {role,id,scopes,pending,nav,scope:{}};
    const path = 'scope/'+role+'/'+encodeURIComponent(id);
    const scope = await request(path);
    if (route.page === 'dashboard')
      return {access,scopes,scope,role,id,nav,dashboard:role === 'Coach' ? await dashboard.loadCoach(id,route) : await dashboard.loadSupervisor(id,route)};
    const group = route.page === 'groups' && route.id ? await request(path+'/groups/'+encodeURIComponent(route.id)) : null;
    // Coach groups show student counts and work from the Coach dashboard summary; the page still opens without it.
    const coachGroups = role === 'Coach' && route.page === 'groups' ? await dashboard.coachSummary(id).catch(()=>null) : null;
    const managedGroups = role === 'Supervisor' && route.page === 'students' ? await groups.load(id) : null;
    const applications = managedGroups ? await workspaceRequest('/api/initiative-applications/supervisor/'+encodeURIComponent(id)) : null;
    const assignments = role === 'Coach' && ['assignments','reviews'].includes(route.page) ? await work.load(id) : null;
    const review = role === 'Coach' && route.page === 'reviews' && route.id && route.tail ? await work.review(id,route.id,route.tail) : null;
    const reporting = route.page === 'reports' ? await reports.load(role,id,route.query) : null;
    const attendanceReport = route.page === 'reports' && role === 'Supervisor' ? await attendance.load(role,id,'attendance') : null;
    const garden = route.page === 'group-garden' ? await loadGarden(id,role) : null;
    const schedule = route.page === 'schedule' ? await sessions.load(role,id,route.id) : null;
    return {access,scopes,scope,group,coachGroups,managedGroups,applications,role,id,nav,work:assignments,review,reporting,attendanceReport,garden,schedule};
  } catch (error) { return {error:error.message}; }
}

function respond(route, action) {
  if (!route.id || !route.tail || !route.query.get('token')) throw new Error('This invitation link is incomplete.');
  const path = 'invitation/'+encodeURIComponent(route.id)+'/'+encodeURIComponent(route.tail)+'/'+action;
  const payload = {token:route.query.get('token')};
  return route.query.get('scope') === 'outdoor' ? outdoor.staff(path,payload) : request(path,payload);
}

const accessLink = () => u.link('Staff appointments','auth/staff-access','button quiet');
const reloadButton = () => u.button('Refresh invitation','live-staff-refresh',{},'button quiet');

function renderInvitation(data) {
  if (data.guest) return u.header('STAFF INVITATION','Sign in to review your invitation',
    'Use the invited email address and your existing DeepSprout account. After signing in, return here and refresh the invitation.')+
    `<div class="actions"><a class="button primary" href="${login}" target="_blank" rel="noopener">Sign in (opens a new tab)</a>${reloadButton()}</div>`;
  if (data.error) return u.header('STAFF INVITATION','Invitation unavailable')+
    `<p class="panel form-error" role="alert">${esc(data.error)}</p><div class="actions">${reloadButton()}
      <a class="button quiet" href="/account/profile" target="_blank" rel="noopener">Manage signed-in account</a> <a class="button quiet" href="/account/verify-email" target="_blank" rel="noopener">Verify account email</a></div>`;
  const row = data.invitation;
  const title = row.status === 'Pending' ? 'Join '+(row.title || 'this Initiative')+' as '+row.role : 'Invitation '+row.status.toLowerCase();
  return u.header('STAFF INVITATION',title)+`<article class="panel staff-invite-card">
    <p class="eyebrow">${esc(row.institution)}</p><h2>${esc(row.title || 'Initiative')}</h2>
    <dl class="preview-facts"><div><dt>Role</dt><dd>${esc(row.role)}</dd></div><div><dt>Status</dt><dd>${pill(row.status)}</dd></div>
    <div><dt>Expires</dt><dd>${esc(date(row.expiresAtUtc))}</dd></div></dl>
    ${row.status === 'Pending' && !row.canRespond ? '<p>This resource is closed for staff invitations.</p>' : ''}
    <div class="actions">${row.canRespond ? u.button('Accept as '+row.role,'live-staff-accept',{},'button primary')+
      u.button('Decline','live-staff-decline',{},'button quiet') : ''}
    ${row.canOpen ? u.link('Open my workspace',appointmentPath(row),'button primary') : ''}
    ${accessLink()}</div></article>`;
}

export function render(ctx) {
  const {route,staffData:data} = ctx;
  if (route.page === 'staff-link') return u.header('', 'Open your staff invitation',
    'Paste the private link sent by your Institution Representative.') +
    '<form class="panel phase8-application" data-form="staff-link">'+
    u.field('link','Invitation link','','url',true,'autocomplete="off"')+
    '<p class="form-error" role="alert"></p><button class="button primary">Open invitation</button></form>';
  if (route.page === 'staff-invitation') return renderInvitation(data);
  if (data.error) return u.header('STAFF ACCESS','Workspace unavailable')+
    `<p class="panel form-error" role="alert">${esc(data.error)}</p>${accessLink()}`;
  if (route.area === 'auth') return u.header('YOUR WORKSPACES','Staff appointments')+card('Your staff appointments',
    data.access.length ? `<ul class="iw-mini-list">${data.access.map(row=>`<li><div><strong>${esc(row.title)}</strong>
      <small>${esc(row.institution)} · ${esc(row.role)}</small>
      ${row.revokedReason ? '<p>'+esc(row.revokedReason)+'</p>' : ''}
      ${row.status === 'Pending' ? '<p>Open the link from your Representative to respond.</p>' : ''}
      ${row.status === 'Active' && !row.canOpen ? '<p>This Initiative is closed for staff access.</p>' : ''}
      </div><div>${pill(row.status)}
      ${row.canOpen ? u.link('Open '+row.role+' workspace',appointmentPath(row),'button quiet small') : ''}</div></li>`).join('')}</ul>` :
    '<p class="iw-muted">Your confirmed staff appointments will appear here.</p>');
  if (data.landing) return dashboard.renderSupervisorLanding(data);
  if (data.outdoor) return data.activity ? head({eyebrow:'ACTIVITY SUPERVISOR',title:data.activity.title,
    actions:u.link('Assigned Outdoor Activities',activityPath(null,data.nav?.initiative),'button quiet')})+outdoor.renderAttendance(data.activity) :
    head({eyebrow:'ACTIVITY SUPERVISOR',title:'Assigned Outdoor Activities',actions:accessLink()})+
    card('Appointments',data.assignments.length ? u.table(['Outdoor Activity','Institution','Appointment',''],data.assignments.map(row=>({cells:[
      esc(row.title),esc(row.institution),pill(row.status),row.canOpen ? u.link('Open Activity',activityPath(row.activityId,data.nav?.initiative)) : '—'
    ]}))) : '<p>No Outdoor Activity appointments are assigned to this account.</p>');
  if (data.pending) return head({eyebrow:data.role+' · '+data.pending.institution,
    title:data.pending.title || 'Initiative',actions:accessLink()})+
    card('Appointment accepted','<p>Schedules and participant tools will be available after the initiative is published.</p>');
  const row = data.scope.initiative;
  const picker = select('live-staff-scope','Initiative',data.scopes.map(item=>[item.initiativeId,item.title]),data.id);
  if (data.dashboard) return data.role === 'Coach' ? dashboard.renderCoach(ctx,data,picker) : dashboard.renderSupervisor(ctx,data,picker);
  if (data.role === 'Coach' && route.page === 'groups') return dashboard.renderCoachGroups(data,picker);
  if (data.attendance) return attendance.render(ctx,data.attendance,data.role,{id:data.id,title:row.title},picker);
  if (data.garden) return renderLiveGarden(data.garden,picker);
  if (data.schedule) return sessions.render(ctx,data.schedule,{id:data.id,title:row.title},picker);
  if (data.work) return work.render(ctx,data,picker);
  if (data.reporting) return reports.render(ctx,data.role,data.id,data.reporting,picker)+
    attendance.summary(ctx,data.attendanceReport,data.role,data.id);
  const header = head({eyebrow:data.role+' · '+row.institution,title:row.title,lead:row.summary,meta:picker,actions:accessLink()});
  if (data.managedGroups) return groups.render(ctx,data.managedGroups,{id:data.id,title:row.title},picker)+
    card('Applications',data.applications.length ? u.table(['Applicant','Status','Decision'],data.applications.map(item=>({cells:[
      esc(item.applicantName),pill(item.status),u.button('Approve application','live-staff-approve-student',
        {id:item.id,version:item.version},'button quiet small')]}))) : '<p>No pending or waitlisted applications.</p>');
  return header+stats([stat('Active','Appointment',{hint:data.role})]);
}

const SUPERVISOR_INITIATIVE_PAGES = ['schedule','attendance','excuses','students','reports','group-garden'];
// The live Coach menu: every page the Coach workspace serves (pagesFor), grouped like the Supervisor menu.
const COACH_MENU = [['dashboard','home','Dashboard'],['§','Teaching'],['groups','nodes','My groups'],['assignments','form','Assignments'],
  ['reviews','check','Reviews'],['schedule','calendar','Schedule'],['§','Insight'],['reports','chart','Reports'],['group-garden','leaf','Group Garden'],
  ['§','Account'],['staff-access','form','Staff appointments']];
export function navigation(items,area,data) {
  if (area === 'mentor') return COACH_MENU;
  // Supervisor: the same menu on every page, from the account's duties (supervisorDuties), not from the route.
  const entry = key => [...items,['group-garden','leaf','Group Garden']].find(([item])=>item === key);
  const duties = data?.nav || {};
  return [entry('dashboard'),
    ...(duties.initiative ? [['§','Initiative'],...SUPERVISOR_INITIATIVE_PAGES.map(entry)] : []),
    ['§','Other duties'],...(duties.outdoor ? [entry('experiences')] : []),['staff-access','form','Staff appointments']];
}
export function navPath(data,key) {
  const initiative = data.nav?.initiative || data.id;
  if (key === 'staff-access') return 'auth/staff-access';
  if (key === 'experiences') return activityPath(null,data.role === 'Coach' ? null : initiative);
  if (data.role === 'Coach') return workspace(data.role,key,data.id);
  // Initiative pages keep the selected Initiative while it is one of the account's appointments.
  return workspace('Supervisor',key,SUPERVISOR_INITIATIVE_PAGES.includes(key) || key === 'dashboard' ? initiative : null);
}

export function change(target,ctx) {
  if (target.name === 'live-staff-scope' && ctx.staffData.scope) {
    if (ctx.route.page === 'dashboard') {
      const query = new URLSearchParams(ctx.route.query);
      query.set('initiative',target.value);
      query.delete('week');
      ctx.go(workspace(ctx.staffData.role,'dashboard')+'?'+query);
    } else ctx.go(workspace(ctx.staffData.role,ctx.route.page,target.value));
    return;
  }
  if (ctx.staffData.dashboard) dashboard.change(target,ctx,workspace(ctx.staffData.role,'dashboard'));
}

export function drop(detail,ctx) {
  const {managedGroups,id} = ctx.staffData;
  if (managedGroups) return groups.drop(detail,ctx,managedGroups,id);
}

export async function action(action,target,ctx) {
  if (action === 'live-staff-approve-student') {
    const {id,version} = target.dataset;
    u.confirm('Approve this application?', 'Capacity and participation requirements apply.', async () => {
      await workspaceRequest(`/api/initiative-applications/supervisor/${ctx.staffData.id}/${id}/approve`,{version});
      await ctx.render();
    });
    return;
  }
  if (action === 'dash-week' && ctx.staffData.dashboard?.attendance) return dashboard.selectWeek(target,ctx.staffData.dashboard.attendance);
  if (action === 'dash-retry') return ctx.render();
  if (action.startsWith('outdoor-') && ctx.staffData.activity)
    return outdoor.action(action,target,ctx,ctx.staffData.activity.activityId,ctx.staffData.activity);
  if (ctx.staffData.attendance && action.startsWith('live-att-')) return attendance.action(action,target,ctx,ctx.staffData.attendance);
  if (ctx.staffData.work && (action.startsWith('live-assignment-') || action.startsWith('live-work-')))
    return work.action(action,target,ctx,ctx.staffData);
  if (ctx.staffData.reporting && action.startsWith('live-report-'))
    return reports.action(action,target,ctx,ctx.staffData.role,ctx.staffData.id,ctx.staffData.reporting);
  if (action.startsWith('live-group-') && ctx.staffData.managedGroups)
    return groups.action(action,target,ctx,ctx.staffData.managedGroups,{id:ctx.staffData.id,title:ctx.staffData.scope.initiative.title});
  if (action === 'live-staff-refresh') { location.reload(); return; }
  if (action === 'live-staff-accept') {
    target.disabled = true;
    try {
      const row = await respond(ctx.route,'accept');
      ctx.go(appointmentPath(row));
    } finally { target.disabled = false; }
  }
  if (action === 'live-staff-decline')
    u.confirm('Decline this invitation?','The Representative will see your decision.',async ()=>{
      await respond(ctx.route,'decline');
      await ctx.render();
    });
}

export function submit(form,ctx) {
  if (form.dataset.form === 'staff-link') {
    const url = new URL(form.elements.link.value);
    // Links sent before the clean addresses carry the page after # (/workspaces#/auth/staff-invitation/...).
    const legacy = ['/workspaces', '/workspaces.html'].includes(url.pathname) && url.hash.startsWith('#/');
    const path = legacy ? url.hash.slice(2).split('?')[0] : url.pathname.replace(/^\/workspaces\//, '');
    if (url.origin !== location.origin || !path.startsWith('auth/staff-invitation/'))
      throw new Error('Paste the full DeepSprout staff invitation link.');
    location.assign('/workspaces/' + path);
    return;
  }
  if (form.dataset.form === 'live-report-period' && ctx.staffData.reporting) return reports.period(form,ctx);
}

export function renderTeam(ctx) {
  const {institutionData:data,workspacePath:path} = ctx;
  const initiative = data.staffInitiative;
  if (!initiative) return head({eyebrow:'TEAM & GROUPS',title:'Staff & invitations'})+
    emptyState('No published Initiatives yet.','Publish an Initiative before inviting its team.',
      u.link('Open Initiatives',path('organization/initiatives'),'button primary'),'people');
  const {appointments,canInvite} = data.staff;
  const active = appointments.filter(row=>row.appointment.status === 'Active');
  const pending = appointments.filter(row=>row.appointment.status === 'Pending');
  const historical = appointments.filter(row=>!['Active','Pending'].includes(row.appointment.status));
  const initiativePicker = teamPicker(data);
  const invite = role=>u.button('Invite '+role,'live-team-invite',{role},role === 'Supervisor' ? 'button primary' : 'button secondary');
  const list = (rows,empty) => rows.length ? u.table(['Invitee','Role','Invitation','Email','Dates','Actions'],rows.map(({appointment:a,staffName})=>{
    const controls = [u.button('Details','live-team-details',{id:a.id},'button quiet small')];
    if (a.status === 'Pending') controls.push(u.button('Revoke invitation','live-team-cancel',{id:a.id},'button quiet small'));
    if (['Pending','Expired'].includes(a.status) && data.staff.canInvite)
      controls.push(u.button('Resend','live-team-resend',{id:a.id},'button quiet small'));
    if (a.status === 'Active' && initiative.status !== 'Completed') controls.push(u.button('Revoke','live-team-revoke',{id:a.id},'button danger small'));
    return {search:staffName || a.email,status:a.status,cells:[
      `<strong>${esc(staffName || a.email)}</strong>${staffName ? '<small>'+esc(a.email)+'</small>' : ''}`,esc(a.role),
      pill({Active:'Accepted',Cancelled:'Revoked'}[a.status] || a.status),
      a.delivery ? pill(a.delivery.status)+(a.delivery.detail ? '<small>'+esc(a.delivery.detail)+'</small>' : '') : '—',
      `<small>${a.acceptedAtUtc ? 'Accepted '+esc(date(a.acceptedAtUtc)) : 'Created '+esc(date(a.invitedAtUtc))}</small>
        ${a.status === 'Pending' ? '<small>Expires '+esc(date(a.expiresAtUtc))+'</small>' : ''}`,
      '<div class="actions">'+controls.join('')+'</div>']};
  })) : '<p class="iw-muted">'+esc(empty)+'</p>';
  return teamTabs(ctx,initiative,'staff')+
    head({eyebrow:'TEAM & GROUPS',title:'Staff & invitations',lead:initiative.title,meta:initiativePicker,
      actions:canInvite ? invite('Supervisor')+invite('Coach') : ''})+
    stats([stat(active.filter(row=>row.appointment.role === 'Supervisor').length,'Active Supervisors',{of:3}),
      stat(active.filter(row=>row.appointment.role === 'Coach').length,'Active Coaches'),stat(pending.length,'Pending invitations')])+
    card('Active staff',appointments.length ? list(active,'Nobody has accepted yet.') :
      emptyState('No staff invitations yet','Invited Supervisors and Coaches will appear here after they accept.','','people'))+
    card('Pending invitations',list(pending,'There are no pending invitations.')+
      (pending.length ? '<p class="iw-muted">Sent means the email service accepted the message. The invitation stays pending until the recipient responds.</p>' : ''))+
    card('Invitation and appointment history',list(historical,'There are no ended appointments.'));
}

export function teamPicker(data) {
  return select('live-team-initiative','Initiative',data.initiatives
    .map(i=>[i.id,i.title]),data.staffInitiative.id);
}

export function teamTabs(ctx, initiative, active) {
  const path = teamPath(initiative.id);
  return tabs([['Staff & invitations',ctx.workspacePath(path),'staff'],
    ...(initiative.version ? [['Groups & allocation',ctx.workspacePath(path+'&tab=groups'),'groups']] : [])],active);
}

export async function teamAction(action,target,ctx) {
  const initiative = ctx.institutionData.staffInitiative;
  if (!initiative) return;
  const base = 'owned/'+initiative.id;
  if (action === 'live-team-invite') {
    const role = target.dataset.role;
    u.modal('Invite a '+role,`<p>The invitation is scoped to <strong>${esc(initiative.title)}</strong>.</p>`+
      u.field('email','Email address','','email',true,'maxlength="320"'),async values=>{
        await request(base,{email:values.email,role});
        await ctx.render();
        u.toast('Invitation email queued.');
      },'Send invitation');
  } else if (action === 'live-team-resend') {
    await request(base+'/'+target.dataset.id+'/resend',{});
    await ctx.render();
    u.toast('Invitation email queued. The previous link has been withdrawn.');
  } else if (action === 'live-team-details') {
    const {appointment,history} = await request(base+'/'+target.dataset.id);
    u.modal('Appointment history',`<p>${esc(appointment.email)} · ${esc(appointment.role)} · ${esc(appointment.status)}</p>`+
      (history.length ? `<ol class="iw-history">${history.map(row=>`<li><time>${esc(date(row.atUtc))}</time><span>
        <strong>${esc(row.afterStatus || row.action)}</strong>${row.reason ? '<small>'+esc(row.reason)+'</small>' : ''}</span>
        <small>${esc([row.actor,row.actorCapacity].filter(Boolean).join(' · '))}</small></li>`).join('')}</ol>` :
        '<p>There is no recorded decision history.</p>'),null,'Close',{readonly:true,wide:true});
  } else if (action === 'live-team-cancel' || action === 'live-team-revoke') {
    const revoke = action === 'live-team-revoke';
    u.modal(revoke ? 'Revoke access?' : 'Cancel invitation?',
      revoke ? u.area('reason','Reason (shared with the staff member)','',true) :
        '<p>The invited person will no longer be able to accept this link.</p>',
      async values=>{
        await request(base+'/'+target.dataset.id+(revoke ? '/revoke' : '/cancel'),{reason:values.reason});
        await ctx.render();
        u.toast(revoke ? 'Appointment revoked.' : 'Invitation cancelled.');
      },revoke ? 'Revoke access' : 'Cancel invitation');
  }
}
