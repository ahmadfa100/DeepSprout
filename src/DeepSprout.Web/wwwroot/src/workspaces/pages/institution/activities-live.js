import * as u from '../../ui.js';
import {builderAction} from '../../builders/engine.js';
import {activityBuilder} from '../../builders/outdoor-activity.js';
import {outdoorRequest} from '../../outdoor-api.js';
import * as operations from './outdoor-operations.js';
import {renderActivityList,renderBookingsHub,renderLiveActivityDetail} from './activities.js';

const base = org => '/owned/'+org.id;
const mode = value => ({InPerson:'In-person',Online:'Online',Hybrid:'Hybrid'})[value] || value;
const state = value => ({Queued:'Waitlisted',Offered:'Seat Offered',OfferDeclined:'Declined',
  OfferExpired:'Offer Expired',Pending:'Pending Approval'})[value] || value;

function activity(record) {
  const fields = record.details || record.draft || {};
  const draft = record.draft || fields;
  return {...fields,...record,serverActivity:true,ownerId:record.institutionId,title:record.title || 'Untitled activity',
    type:record.kind === 'Camp' ? 'Camp' : 'Experience',timezone:record.timeZoneId || fields.timezone,
    capacity:record.capacity ?? fields.capacity ?? 0,start:fields.start || record.startsAtUtc?.slice(0,10),
    end:fields.end || record.endsAtUtc?.slice(0,10),cost:record.costKind ?
      {type:record.costKind,price:record.price,currency:record.currency} : fields.cost,
    revisionDraft:{...draft,type:draft.kind === 'Camp' ? 'Camp' : 'Experience'},
    history:record.savedAt ? [{at:record.savedAt}] : []};
}

export async function load(route, profile) {
  if (route.page === 'activities' && route.id === 'new') return {activities:[],bookings:[],history:[]};
  const id = route.page === 'activities' ? route.id : '';
  const data = await outdoorRequest(base(profile)+(id ? '/'+encodeURIComponent(id) : '')+
    (route.page === 'bookings' ? '?roster=true' : ''));
  const tab = route.query.get('tab');
  if (id && ['attendance','completion','safety'].includes(tab)) data.operations = await operations.load(id,'owned');
  if (id && tab === 'staff') data.staff = await operations.staff('owned/'+id);
  return data;
}

export const entries = data => data.activities.map(activity);

function context(ctx) {
  const data = ctx.institutionData.outdoor;
  const experiences = entries(data);
  const bookingRows = data.bookings.map(({activityId,participant,booking})=>({...booking,participant,
    experienceId:activityId,personId:booking.id,status:state(booking.status),created:booking.bookedAtUtc,
    mode:mode(booking.mode)}));
  const offers = bookingRows.filter(row=>row.offeredAtUtc).map(row=>({
    id:row.id,bookingId:row.id,personId:row.personId,experienceId:row.experienceId,
    status:({'Seat Offered':'Offered',Confirmed:'Accepted','Offer Expired':'Expired'})[row.status] || row.status,
    created:row.offeredAtUtc,expires:row.offerExpiresAtUtc,responded:row.offerRespondedAtUtc
  }));
  return {...ctx,s:{...ctx.s,experiences,bookings:bookingRows,offers,
    people:bookingRows.map(row=>({id:row.personId,name:row.participant})),
    experienceSessions:experiences.flatMap(row=>(row.details?.sessions || row.draft?.sessions || [])
      .map(item=>({...item,experienceId:row.id}))),clock:{offsetMs:0},appointments:[],settings:{}},
    activityRecord:data.activities[0], saveActivity:(draft,publish)=>save(ctx,draft,publish)};
}

export function render(ctx) {
  const scoped = context(ctx);
  const {route} = scoped;
  if (route.page === 'bookings') return renderBookingsHub(scoped);
  if (!route.id) return renderActivityList(scoped);
  if (route.id === 'new') return activityBuilder(scoped);
  const row = scoped.s.experiences[0];
  if (route.tail === 'edit') return row?.canEdit ? activityBuilder(scoped,row) : u.missing('editable Outdoor Activity');
  return row ? renderLiveActivityDetail(scoped,row,ctx.institutionData.outdoor) : u.missing('Outdoor Activity');
}

async function save(ctx, draft, publish) {
  const record = ctx.institutionData.outdoor.activities[0];
  const id = record?.id || (draft.requestId ||= crypto.randomUUID());
  const path = base(ctx.liveInstitution)+'/'+id;
  const fields = {...draft,minAge:draft.minAge === '' ? null : draft.minAge,maxAge:draft.maxAge === '' ? null : draft.maxAge};
  const saved = await outdoorRequest(path+'/draft','PUT',{draft:fields,stage:draft.step,version:draft.serverVersion});
  draft.serverVersion = saved.version;
  draft.savedAt = saved.savedAt;
  if (publish) {
    const result = await outdoorRequest(path+'/publish','POST',{version:saved.version,reason:draft.revisionReason,organizerResponsibilityConfirmed:draft.organizerResponsibilityConfirmed === true});
    delete ctx.localUI.outdoorBuilder;
    ctx.go('organization/activities/'+id+'?published=1');
    u.toast(result.bookingSupported ? 'Activity published to Explore.' : 'Activity published with online booking unavailable.');
  } else if (!record) ctx.go('organization/activities/'+id+'/edit');
  else await ctx.render();
}

export async function action(action,target,ctx) {
  const scoped = context(ctx);
  if (target.closest('[data-form=builder]')) return builderAction(action,target,scoped);
  const record = scoped.activityRecord;
  if (!record) return;
  if (action.startsWith('outdoor-')) return operations.action(action,target,scoped,record.id,ctx.institutionData.outdoor.operations);
  const path = base(ctx.liveInstitution)+'/'+record.id;
  if (['activity-cancel','booking-cancel','activity-close-bookings'].includes(action)) {
    const isActivity = action === 'activity-cancel';
    const closing = action === 'activity-close-bookings';
    u.modal(closing ? 'Close this booking window?' : isActivity ? 'Cancel this Outdoor Activity?' : 'Cancel this place?',
      (closing ? '<p>Confirmed places stay booked. Waiting-list places and unaccepted offers end.</p>' : '')+
      u.area('reason','Reason shared with participants','',true),async values=>{
        const endpoint = closing ? '/close-bookings' : isActivity ? '/cancel' : '/bookings/'+target.dataset.id+'/cancel';
        await outdoorRequest(path+endpoint,'POST',{version:record.version,reason:values.reason});
        await ctx.render();
      },closing ? 'Close bookings' : isActivity ? 'Cancel activity' : 'Cancel place');
  }
  if (action === 'booking-detail') {
    const row = scoped.s.bookings.find(item=>item.id===target.dataset.id);
    if (!row) return;
    u.modal('Booking details',`<dl class="iw-facts"><div><dt>Participant</dt><dd>${u.esc(row.participant)}</dd></div>
      <div><dt>Booking</dt><dd>${u.esc(row.id)} · ${u.esc(row.status)}</dd></div>
      <div><dt>Agreed terms</dt><dd>Version ${u.esc(row.revisionNo)} · ${u.esc(row.consent || '')}</dd></div>
      ${row.cancelReason ? `<div><dt>Cancellation</dt><dd>${u.esc(row.cancelReason)}</dd></div>` : ''}</dl>`,
      ()=>{},'Close',{readonly:true});
  }
}
