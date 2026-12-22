import * as u from '../../ui.js';
import {card,emptyState,esc,head,pill,tabs,withInitiative} from './common.js';
import {monthCalendar} from './operations.js';
import {meetingField,mountMeetingField} from '../../meeting-setup.js';
import {locationFields,mountSessionMap,venueMarkup} from '../../session-location.js';
import {sessionTeam,mountSessionTeam} from '../../session-team.js';
import {sessionRequest,sessionMode,sessionModes,sessionLocal,sessionWhen} from '../../session-api.js';

const base = (role,initiative) => '/manage/'+role+'/'+encodeURIComponent(initiative);
export const load = (role,initiative,id) => sessionRequest(base(role,initiative)+(id ? '/'+encodeURIComponent(id) : ''));
const path = (ctx,id) => ctx.route.area+'/'+ctx.route.page+(id ? '/'+id : '');
const scoped = (ctx,initiative,route) => (ctx.workspacePath || (value=>value))(withInitiative(route,initiative));
const stamp = value => new Date(value.endsWith('Z') ? value : value+'Z').toLocaleString();
const seats = session => sessionModes(session).map(({mode,used,capacity}) =>
  sessionMode(mode)+' '+used+(capacity === null ? ' registered' : ' / '+capacity)).join(' · ');

export function render(ctx,data,initiative,picker) {
  const title = ctx.route.area === 'organization' ? 'Sessions & workshops' : 'Schedule';
  if (!data) return head({eyebrow:'SESSIONS',title})+emptyState('No published Initiatives','Publish an Initiative to schedule its sessions.','','schedule');
  const details = id => scoped(ctx,initiative,path(ctx,id));
  if (data.session) {
    const session = data.session;
    const actions = (data.canEdit ? u.button(session.status === 'Draft' ? 'Edit draft' : 'Edit / reschedule','live-session-edit') : '')+
      (data.canEdit && session.status === 'Draft' ? u.button('Publish','live-session-publish',{},'button primary') : '')+
      (data.canEdit ? u.button('Cancel session','live-session-cancel',{},'button danger') : '')+
      (data.canClose ? u.button('Close session','live-session-close',{},'button quiet') : '')+
      (ctx.route.area !== 'mentor' && data.attendanceRequired && ['Published','Completed'].includes(session.status) ?
        u.link('Attendance',scoped(ctx,initiative,ctx.route.area+'/attendance/'+session.id),'button quiet') : '');
    return `<p class="breadcrumbs">${u.link(title,details(),'text-link')} / ${esc(session.title)}</p>`+
      head({eyebrow:session.initiative+' · '+session.organizer,title:session.title,meta:pill(session.status),actions})+
      `<div class="iw-split">${card('Details',`<dl class="iw-facts">
        <div><dt>When</dt><dd>${esc(sessionWhen(session))}</dd></div><div><dt>Mode</dt><dd>${esc(sessionMode(session.mode))}</dd></div>
        ${session.venue ? `<div><dt>Venue</dt><dd>${venueMarkup(session)}</dd></div>` : ''}
        ${session.description ? `<div><dt>Description</dt><dd>${esc(session.description)}</dd></div>` : ''}
        <div><dt>Session Host</dt><dd>${esc(session.hostName || (data.hostUnavailable ? 'Reassignment required' : 'Unassigned'))}</dd></div>
        ${data.needsSupervisor ? '<div><dt>Attendance</dt><dd>Needs Supervisor. Edit the session to assign attendance duty.</dd></div>' : ''}
        ${data.meetingLink ? `<div><dt>Online access</dt><dd><a class="text-link" href="${esc(data.meetingLink)}" target="_blank" rel="noopener noreferrer">Open meeting link ↗</a></dd></div>` : ''}
        <div><dt>Seats</dt><dd>${esc(seats(session))}</dd></div>
        <div><dt>Registration</dt><dd>${esc(session.registrationState)} · from publication until the session starts</dd></div></dl>
        ${session.cancelReason ? `<p class="iw-muted">${esc(session.cancelReason)}</p>` : ''}`)}
        ${card('Change history',data.history.length ? `<ol class="iw-history">${data.history.map(entry=>`<li><time>${esc(stamp(entry.atUtc))}</time>
          <span>${esc(entry.action.replace(/([a-z])([A-Z])/g,'$1 $2'))}${entry.reason ? ' · '+esc(entry.reason) : ''}</span>
          <small>${esc(entry.actor)}</small></li>`).join('')}</ol>` : '<p class="iw-muted">No changes recorded.</p>')}</div>`+
      (ctx.route.area === 'mentor' ? '' : card('Participant registrations',data.roster.length ? u.table(['Participant','Mode','Status','Registered','Cancelled'],data.roster.map(row=>({
        search:row.displayName,cells:[esc(row.displayName),esc(sessionMode(row.mode)),pill(row.status),esc(stamp(row.registeredAtUtc)),
          row.cancelledAtUtc ? esc(stamp(row.cancelledAtUtc)) : '—']
      }))) : '<p class="iw-muted">No registrations yet.</p>'));
  }
  const calendar = ctx.route.query.get('view') === 'calendar';
  const sessions = data.sessions.map(session=>{
    const start = sessionLocal(session.startsAtUtc,session.timeZoneId), end = sessionLocal(session.endsAtUtc,session.timeZoneId);
    return {...session,date:start.slice(0,10),time:start.slice(11),endTime:end.slice(11),format:sessionMode(session.mode)};
  });
  return head({eyebrow:initiative.title,title,meta:picker,
    actions:data.canManage ? u.button('Create session','live-session-create',{},'button primary') : ''})+
    tabs([['List',details(),'list'],['Calendar',scoped(ctx,initiative,path(ctx)+'?view=calendar'),'calendar']],calendar ? 'calendar' : 'list')+
    (calendar ? monthCalendar(ctx,initiative,sessions,ctx.route.area === 'organization' ? 'rep' : 'supervisor',{
      detail:details,seats,day:sessionLocal(new Date(),initiative.timezone || sessions[0]?.timeZoneId || 'Asia/Amman').slice(0,10)
    }) :
      card('',sessions.length ? u.table(['Session','When','Mode & seats','Status','Registration'],sessions.map(session=>({
        search:session.title,cells:[u.link(session.title,details(session.id),'iw-row-link'),esc(sessionWhen(session)),
          esc(sessionMode(session.mode))+'<small>'+esc(seats(session))+'</small>',pill(session.status),pill(session.registrationState)]
      }))) : emptyState('No sessions yet','Sessions scheduled for this Initiative will appear here.','','schedule')));
}

function editForm(session,initiative,data) {
  const row = session || {};
  const zone = row.timeZoneId || initiative.timezone || 'Asia/Amman';
  const local = value => value ? sessionLocal(value,zone) : '';
  const draft = row.draftSchedule;
  const partial = (date,time) => date && time ? date+'T'+time : '';
  const allowed = row.initiativeMode || ({'In-person':'InPerson','Face-to-Face':'InPerson'}[initiative.deliveryMode] || initiative.deliveryMode);
  const modes = [['Online','Online'],['InPerson','Face-to-Face'],['Hybrid','Hybrid']]
    .filter(([mode])=>!allowed || allowed === 'Hybrid' || allowed === mode);
  const selected = modes.some(([mode])=>mode === row.mode) ? row.mode : modes[0][0];
  const requiredToPublish = {requiredToPublish:true};
  return `<div class="iw-session-intro"><p class="eyebrow">SESSION DETAILS</p><p>Registration opens on publication and closes when the session starts.</p>${row.status === 'Published' ? '' : '<p>You can save a draft with the meeting link, remote seats, or venue still blank. Complete the marked fields before publishing.</p>'}</div>
    ${u.field('title','Session title',row.title,'text',true,'maxlength="200" placeholder="e.g. Focus skills workshop"')}
    ${u.area('description','Description (optional)',row.description,false,'maxlength="2000"')}
    <div class="form-grid">${u.field('startsAt','Start',local(row.startsAtUtc) || partial(draft?.date,draft?.time),'datetime-local')}
      ${u.field('endsAt','End',local(row.endsAtUtc) || partial(draft?.endDate || draft?.date,draft?.endTime),'datetime-local')}</div>
    ${u.field('timeZoneId','Time zone',zone,'text',true,'maxlength="80"')}
    <fieldset class="iw-session-mode"><legend>Where will this session happen? <span class="required">*</span></legend><div class="iw-session-options">
    ${modes.map(([mode,label])=>`<label><input type="radio" name="mode" value="${mode}"
      ${selected === mode ? 'checked' : ''}><span><strong>${label}</strong></span></label>`).join('')}</div></fieldset>
    <section class="iw-session-access" data-session-panel="Online">
      ${meetingField({url:row.meetingLink,name:'meetingLink'})}
      ${u.field('onlineCapacity','Remote seats',row.onlineCapacity ?? 30,'number',false,'min="1" max="1000"',requiredToPublish)}</section>
    <section class="iw-session-access" data-session-panel="InPerson">
      ${locationFields(row.venue,row.location)}
      ${u.field('inPersonCapacity','On-site seats (optional)',row.inPersonCapacity ?? '','number',false,'min="1" max="1000"')}</section>
    ${u.checkbox('attendanceRequired','Record attendance',row.attendanceRequired === true)}
    ${sessionTeam({options:data.team,host:data.host,supervisors:data.attendanceSupervisors,currentName:row.hostName})}
    <div class="form-grid">${u.field('checkInBeforeMinutes','Check-in opens · minutes before start',row.checkInBeforeMinutes ?? 0,'number',true,'min="0" max="240"')}
      ${u.field('checkInAfterMinutes','Check-in closes · minutes after end',row.checkInAfterMinutes ?? 0,'number',true,'min="0" max="720"')}</div>
    ${row.status === 'Published' ? (row.meetingLink ? '<p class="iw-muted">If the schedule changes, update the external meeting separately.</p>' : '') +
      u.area('reason','Reason for the change','',false,'maxlength="800"') : ''}`;
}

export async function action(action,ctx,data,initiative) {
  const session = data.session;
  const endpoint = base('Representative',initiative.id);
  if (action === 'live-session-create' || action === 'live-session-edit') {
    const id = session?.id || crypto.randomUUID();
    const record = session ? {...session,meetingLink:data.meetingLink,attendanceRequired:data.attendanceRequired,
      checkInBeforeMinutes:data.checkInBeforeMinutes,checkInAfterMinutes:data.checkInAfterMinutes,draftSchedule:data.draftSchedule} : null;
    let publish = false;
    u.modal(session?.status === 'Published' ? 'Edit or reschedule session' : session ? 'Edit draft' : 'Create a session',
      editForm(record,initiative,data),async (values,form)=>{
        const publishing = publish;
        publish = false;
        const mode = form.elements.mode.value;
        const online = mode !== 'InPerson', inPerson = mode !== 'Online';
        await sessionRequest(endpoint+'/'+id,{title:values.title,mode,timeZoneId:values.timeZoneId,
          startsAt:values.startsAt || null,endsAt:values.endsAt || null,meetingLink:online ? values.meetingLink || null : null,
          description:values.description,city:values.city,address:values.address,room:values.room,
          latitude:values.latitude ? Number(values.latitude) : null,longitude:values.longitude ? Number(values.longitude) : null,arrival:values.arrival,
          onlineCapacity:online && values.onlineCapacity ? Number(values.onlineCapacity) : null,venue:inPerson ? values.venue || null : null,
          inPersonCapacity:inPerson && values.inPersonCapacity ? Number(values.inPersonCapacity) : null,
          attendanceRequired:form.elements.attendanceRequired.checked,checkInBeforeMinutes:Number(values.checkInBeforeMinutes),
          checkInAfterMinutes:Number(values.checkInAfterMinutes),version:session?.version,reason:values.reason,publish:publishing,
          host:values.host ?? (session?.hostName ? null : ''),
          attendanceSupervisors:[...form.querySelectorAll('input[name=attendanceSupervisor]:checked')].map(input=>input.value)},'PUT');
        if (session) await ctx.render();
        else ctx.go(path(ctx,id)+'?initiative='+initiative.id);
        u.toast(publishing ? 'Session published.' : session?.status === 'Published' ? 'Session updated.' : 'Session draft saved.');
      },session?.status === 'Published' ? 'Save changes' : 'Save draft',{wide:true});
    const dialog = document.getElementById('workspace-dialog');
    const form = document.getElementById('dialog-form');
    mountMeetingField(form.querySelector('[data-ms-field]'));
    mountSessionMap(form.querySelector('[data-live-session-location]'));
    mountSessionTeam(form.querySelector('[data-session-team]'));
    const sync = () => form.querySelectorAll('[data-session-panel]').forEach(panel=>{
      panel.hidden = form.elements.mode.value !== 'Hybrid' && panel.dataset.sessionPanel !== form.elements.mode.value;
      panel.querySelectorAll('input,select,textarea').forEach(input=>input.disabled=panel.hidden);
    });
    form.addEventListener('change',sync);
    sync();
    const save = document.getElementById('dialog-save');
    const draft = ()=>{publish=false;};
    save.addEventListener('click',draft);
    if (session?.status !== 'Published') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button quiet';
      button.textContent = 'Save & publish';
      button.addEventListener('click',()=>{publish=true;form.requestSubmit(save);});
      save.before(button);
      dialog.addEventListener('close',()=>button.remove(),{once:true});
    }
    dialog.addEventListener('close',()=>{save.removeEventListener('click',draft);form.removeEventListener('change',sync);},{once:true});
    return;
  }
  if (!session) return;
  const decision = action.slice('live-session-'.length);
  const saveDecision = async values=>{
    await sessionRequest(endpoint+'/'+session.id+'/'+decision,{version:session.version,reason:values?.reason});
    await ctx.render();
  };
  if (decision === 'cancel') u.modal('Cancel this session?',
    (data.meetingLink ? '<p>Cancel the external meeting with its provider too.</p>' : '')+
    u.area('reason','Cancellation reason','',true),saveDecision,'Cancel session');
  if (decision === 'publish') u.confirm('Publish this session?','Accepted participants can register once it is published.',saveDecision,'Publish');
  if (decision === 'close') u.confirm('Close this session?','The schedule and registration history will stay available.',saveDecision,'Close session');
}
