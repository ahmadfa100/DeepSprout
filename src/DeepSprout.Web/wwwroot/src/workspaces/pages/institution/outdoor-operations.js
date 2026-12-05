import * as u from '../../ui.js';
import * as ds from '../../ds.js';
import {attendanceLabel,attendanceMethod,attendanceTime} from '../../attendance-api.js';
import {outdoorRequest} from '../../outdoor-api.js';
import {workspaceRequest} from '../../workspace-api.js';
import {checkInDialog} from '../attendance-live.js';
import {mountSessionTeam,sessionTeam} from '../../session-team.js';
import {meetingField,mountMeetingField} from '../../meeting-setup.js';

const esc = u.esc;
const path = activityId => '/attendance/'+activityId;
export const load = (id,role) => outdoorRequest(path(id)+'/'+role);
export const staff = (path,payload) => workspaceRequest('/api/initiative-staff/outdoor/'+path,payload);
const mode = value => ({InPerson:'In person',Online:'Online',Hybrid:'Hybrid'})[value] || 'Unavailable';
const outcome = value => ({Pending:'Pending verification',Unavailable:'Verification unavailable',NotMet:'Criteria not met',
  Completed:'Completed'})[value] || '—';
const button = (label,action,data,style='button quiet small')=>u.button(label,'outdoor-'+action,data,style);
const date = (value,zone) => new Date(value).toLocaleString('en-GB',{timeZone:zone,dateStyle:'medium',timeStyle:'short'});

export function renderAttendance(data) {
  return ds.panel({title:'Attendance',body:
    '<p class="iw-muted">Check-in and factual attendance are recorded against the original booking.</p>'+
    (data.canPrepare ? button('Connect published schedule','prepare',{},'button primary') : '')+
    (!data.sessions.length ? '<p>No sessions are assigned or available for this view.</p>' : '')})+
    data.sessions.map(row=>ds.panel({title:row.title,body:
      `<p>${esc(date(row.startsAtUtc,row.timeZoneId))} · ${esc(row.timeZoneId)} · ${esc(mode(row.mode))}</p>
      <p>Session Host · ${esc(row.hostName || (row.hostUnavailable ? 'Reassignment required' : 'Unassigned'))}</p>
      ${row.canSeeAttendance ? `<p>${row.present} Present · ${row.late} Late · ${row.absent} Absent · ${row.notRecorded} Not Recorded
      ${row.unavailable ? ' · '+row.unavailable+' unavailable' : ''}</p>` : ''}`+
      (row.canEditTeam ? button('Edit session team','team',{session:row.id}) : '')+
      (row.meetingLink ? `<p><a href="${esc(row.meetingLink)}" target="_blank" rel="noopener noreferrer">Open meeting invitation</a></p>` : '')+
      (row.needsSupervisor ? '<p>Needs Supervisor</p>' : '')+
      (row.supervisors?.length ? `<div class="actions">${row.supervisors.map(person=>
        button((person.assigned ? 'Remove duty: ' : 'Assign duty: ')+person.person,'duty',
          {session:row.id,id:person.id,active:!person.assigned})).join('')}</div>` : '')+
      (row.canVerify && row.mode !== 'Online' ? button('Validate QR or code','code',{session:row.id},'button primary') : '')+
      (row.roster.length ? u.table(['Participant','Mode','Attendance','Verification','Evidence'],row.roster.map(person=>({cells:[
        esc(person.displayName),esc(mode(person.mode)),esc(person.available ? attendanceLabel(person.status) : 'Unavailable'),
        esc(attendanceMethod(person.method) || '—'),rowActions(row,person)
      ]}))) : row.canSeeAttendance ? '<p>No confirmed bookings.</p>' : '') })).join('');
}

function rowActions(session,row) {
  const data = {session:session.id,id:row.bookingId};
  let actions = '';
  if (row.canRecord) {
    if ((!row.version || row.status === 'NotRecorded') && row.mode === 'Online' && session.canVerify)
      actions += button('Verify online','record',{...data,method:'Online'});
    if ((!row.version || row.status === 'NotRecorded') && session.canRecordManual)
      actions += button('Record manually','record',{...data,method:'Manual'});
    if (row.version) actions += button('Correct attendance','record',{...data,method:'Correct'});
    if (row.canEvaluate) actions += button(row.outcomeCode ? 'Update session outcome' : 'Record session outcome','outcome',data);
  }
  if (row.history.length) actions += button('History','history',data);
  return `<div class="actions">${row.outcomeCode ? ds.chip(outcome(row.outcomeCode)) : ''}${actions}</div>`;
}

export function renderCompletion(data) {
  const rows = data.completions || [];
  return ds.kpis([ds.kpi({label:'Confirmed bookings',value:data.confirmed}),
    ds.kpi({label:'Verified completions',value:rows.filter(row=>row.status==='Completed' && row.evaluatedAtUtc).length}),
    ds.kpi({label:'Pending verification',value:rows.filter(row=>row.status==='Pending').length}),
    ds.kpi({label:'Verification unavailable',value:rows.filter(row=>row.status==='Unavailable').length})])+
    ds.panel({title:'Session participation',body:data.sessions.length ? u.table(
      ['Session','Present','Late','Absent','Not Recorded','Unavailable'],data.sessions.map(row=>({cells:[
        esc(row.title),row.present,row.late,row.absent,row.notRecorded,row.unavailable
      ]}))) : '<p>No published attendance schedule is available.</p>'})+
    (data.kind === 'Camp' ? ds.panel({title:'Camp completion',body:rows.length ? u.table(['Participant','Booked criteria','Decision','Evidence'],
      rows.map(row=>({cells:[esc(row.displayName),'Version '+esc(row.revision),esc(outcome(row.status)),
        button('Review evidence','review',{id:row.bookingId})]}))) : '<p>No confirmed Camp bookings.</p>'}) : '');
}

export function renderSafety(data) {
  return ds.panel({title:'Safety and incidents',body:data.incidentCounts.length ?
    u.table(['Status','Recorded incidents'],data.incidentCounts.map(row=>({cells:[esc(row.status),row.count]}))) :
    '<p>No safety incidents are recorded for this Activity.</p>'});
}

export function renderStaff(data) {
  return ds.panel({title:'Activity Supervisors',
    actions:data.canInvite ? button('Invite Activity Supervisor','invite',{},'button primary') : '',
    body:'<p>Invite a Supervisor by email, then assign attendance duty for individual sessions.</p>'+
      (data.appointments.length ? u.table(['Invited email','Invitation','Email','Access'],data.appointments.map(row=>({cells:[
        esc(row.email),esc({Active:'Accepted',Cancelled:'Revoked'}[row.status] || row.status),
        esc(row.delivery?.status || '—')+(row.delivery?.detail ? '<small>'+esc(row.delivery.detail)+'</small>' : ''),
        (row.status === 'Pending' ? button('Revoke invitation','end-staff',{id:row.id,decision:'cancel'}) :
          row.status === 'Active' ? button('Revoke access','end-staff',{id:row.id,decision:'revoke'}) : '')+
        (data.canInvite && ['Pending','Expired'].includes(row.status) ? button('Resend','resend',{id:row.id}) : '')
      ]}))) : '<p>No Activity Supervisor appointments yet.</p>')});
}

const historyList = rows => rows.length ? `<ol class="iw-history">${rows.map(row=>`<li>
  <time>${esc(attendanceTime(row.atUtc))}</time><span>${esc(row.beforeStatus ? attendanceLabel(row.beforeStatus)+' → ' : '')}
  ${esc(attendanceLabel(row.afterStatus))}${row.reason ? '<small>'+esc(row.reason)+'</small>' : ''}</span>
  <small>${esc(row.actor)}</small></li>`).join('')}</ol>` : '<p>No decisions are recorded.</p>';

export async function action(action,target,ctx,id,data) {
  const name = action.slice('outdoor-'.length);
  const request = (suffix,body,method='POST') => outdoorRequest(path(id)+suffix,method,body);
  const finish = async () => { await ctx.render(); u.toast('Saved.'); };
  if (name === 'prepare') { await request('/prepare'); return finish(); }
  if (name === 'invite') return u.modal('Invite an Activity Supervisor',
    u.field('email','Email address','','email',true,'maxlength="320"'),async values=>{
      await staff('owned/'+id,{role:'Supervisor',email:values.email});
      await ctx.render();
      u.toast('Invitation email queued.');
    },'Send invitation');
  if (name === 'resend') {
    await staff('owned/'+id+'/'+target.dataset.id+'/resend',{});
    await ctx.render();
    u.toast('Invitation email queued. The previous link has been withdrawn.');
    return;
  }
  if (name === 'end-staff') return u.modal(target.dataset.decision === 'cancel' ? 'Cancel invitation?' : 'Revoke access?',
    u.area('reason','Reason','',true),async values=>{
      await staff('owned/'+id+'/'+target.dataset.id+'/'+target.dataset.decision,{reason:values.reason});
      await finish();
    },'Save decision');
  if (name === 'review') {
    const booking = '/bookings/'+target.dataset.id;
    const row = await outdoorRequest(path(id)+booking+'/review');
    const sources = row.evidence.length ? u.table(['Session','Attendance','Verification','Criterion'],row.evidence.map(item=>({cells:[
      esc(data.sessions.find(session=>session.id===item.sessionId)?.title || 'Booked session'),
      esc(attendanceLabel(item.status)),esc(attendanceMethod(item.method) || '—'),
      item.outcome === 'Completed' ? 'Met' : item.outcome === 'NotMet' ? 'Not met' : 'No outcome'
    ]}))) : '';
    const evidence = `<p>Booked criteria · version ${esc(row.revisionNo)}. ${esc(row.completionRuleRef)}</p>
      <p>${row.rule ? `${row.met} met · ${row.notMet} did not meet · ${row.rule.required} required` : 'Verification is unavailable for these criteria.'}</p>
      <p>${esc(outcome(row.decision || row.candidate))}</p>${sources}${historyList(row.history)}`;
    if (!row.canDecide) return u.modal('Camp completion evidence',evidence,null,'Close',{readonly:true});
    return u.modal('Verify Camp completion',evidence+u.area('reason','Decision reason','',true),
      async values=>{ await request(booking+'/completion',{status:row.candidate,reason:values.reason}); await finish(); },'Save decision');
  }
  const session = data.sessions.find(row=>row.id === target.dataset.session);
  if (name === 'team' && session?.canEditTeam) {
    const supervisors = session.supervisors.filter(person=>person.assigned).map(person=>person.id);
    u.modal('Edit session team',`<input type="hidden" name="attendanceRequired" value="${session.attendanceRequired ? '1' : '0'}">`+
      sessionTeam({options:data.team,host:session.host,supervisors,currentName:session.hostName,outdoor:true})+
      (session.mode === 'InPerson' ? '' : meetingField({url:session.meetingLink || ''})+
        '<p class="iw-muted">Confirmed online participants receive access 24 hours before the session.</p>'),
      async (values,form)=>{
        await request('/sessions/'+session.id+'/team',{host:values.host || null,
          version:session.version,meetingLink:values.meeting,
          attendanceSupervisors:[...form.querySelectorAll('[name=attendanceSupervisor]:checked')].map(input=>input.value)},'PUT');
        await finish();
      },'Save team');
    mountSessionTeam(document.querySelector('#workspace-dialog [data-session-team]'));
    mountMeetingField(document.querySelector('#workspace-dialog [data-ms-field]'));
    return;
  }
  if (!session) return;
  const base = '/sessions/'+session.id;
  if (name === 'duty') {
    await request(base+'/duty/'+target.dataset.id,{active:target.dataset.active === 'true'},'PUT');
    return finish();
  }
  if (name === 'code') return checkInDialog(async values=>{
    await request(base+'/check-in',{credential:values.credential});
    await finish();
  });
  const row = session.roster.find(item=>item.bookingId === target.dataset.id);
  if (!row) return;
  const booking = base+'/bookings/'+row.bookingId;
  if (name === 'history') return u.modal('Attendance and evaluation history',historyList(row.history),null,'Close',{readonly:true});
  if (name === 'outcome') return u.modal('Camp session outcome',
    '<p>'+esc(row.criterion)+'</p>'+u.select('status','Outcome',[['Completed','Criterion met'],['NotMet','Criterion not met']])+
    u.area('reason','Evidence','',true),async values=>{
      await request(booking+'/outcome',{...values,version:row.version});
      await finish();
    },'Save outcome');
  if (name !== 'record') return;
  const method = target.dataset.method;
  const states = ['Present','Late',...(session.canRecordAbsence ? ['Absent'] : []),...(method === 'Correct' ? ['NotRecorded'] : [])]
    .filter(status=>status !== row.status);
  return u.modal(method === 'Correct' ? 'Correct attendance' : method === 'Online' ? 'Verify online attendance' : 'Record manual attendance',
    '<p>'+esc(row.displayName)+'</p>'+u.select('status','Factual status',states.map(status=>[status,attendanceLabel(status)]))+
    (method === 'Online' ? '' : u.area('reason','Reason','',true)),
    async values=>{ await request(booking+'/record',{...values,method,version:row.version}); await finish(); },'Save attendance');
}
