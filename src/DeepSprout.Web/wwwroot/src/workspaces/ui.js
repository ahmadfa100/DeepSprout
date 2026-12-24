import {mountPickers} from './picker.js';
export const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const paths={
  archive:'M3 4h18v5H3z M5 9v11h14V9 M10 13h4',
  lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  megaphone:'M4 9h5l10-5v14L9 14H4a2 2 0 0 1-2-2v-1a2 2 0 0 1 2-2Z M5 14l2 6h4l-2-6 M22 9v4',
  'user-check':'M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M2.5 21a6.5 6.5 0 0 1 13 0 m.5-8 2 2 4-5',
  'clipboard-review':'M8 5H5v15h14V5h-3 M9 3h6v4H9z M8 11h8 M8 15h4',
  ban:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M6 6l12 12',
  'user-minus':'M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M2.5 21a6.5 6.5 0 0 1 13 0 M16 11h6',
  'building-check':'M3 21h10 M5 21V4h12v8 M8 8h1 M12 8h1 M8 12h1 M12 12h1 M8 21v-5h3m4 2 2 2 4-5',
  trophy:'M8 21h8 M12 17v4 M7 4h10v5a5 5 0 0 1-10 0Z M7 6H4.5a2.5 2.5 0 0 0 2.6 3.6 M17 6h2.5a2.5 2.5 0 0 1-2.6 3.6',home:'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',people:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M16 3a4 4 0 0 1 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',leaf:'M20 4C8 1 2 8 5 15s13 7 15-11Z M5 20 16 9',book:'M4 3h7v18H4Z M13 3h7v18h-7Z',check:'m5 12 4 4L19 6',calendar:'M4 5h16v16H4Z M7 2v6 M17 2v6 M4 10h16',chart:'M4 3v18h17 M8 17v-5 M13 17V7 M18 17v-8',settings:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2',arrow:'M4 12h15 m-6-6 6 6-6 6',plus:'M12 4v16 M4 12h16',mail:'M3 5h18v14H3Z m0 0 9 7 9-7',mountain:'m2 20 7-15 5 9 3-6 5 12Z m4-10 3 2 2-1',form:'M5 3h14v18H5Z M8 7h8 M8 11h8 M8 15h5',shield:'m12 2 9 4v6c0 5-9 10-9 10S3 17 3 12V6Z m-5 10 3 3 6-6',clock:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M12 7v5l3 2',menu:'M3 6h18 M3 12h18 M3 18h18',edit:'m4 16 12-12 4 4L8 20H4Z M13 7l4 4',close:'m5 5 14 14 M5 19 19 5',nodes:'M8 12h8 M12 8v8 M12 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6 M12 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6 M3 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6 M21 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',alert:'M12 3 2 20h20Z M12 10v4 M12 17h.01',info:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M12 11v6 M12 7.5h.01',search:'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14 m9 16-4-4',ticket:'M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4Z M14 7v10',pin:'M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z M12 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5',globe:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M3 12h18 M12 3c3 3.2 3 14.8 0 18 M12 3c-3 3.2-3 14.8 0 18',tent:'M3 20 12 4l9 16Z M12 4v16 M8.5 20 12 13l3.5 7',sparkle:'M12 3v5 M12 16v5 M3 12h5 M16 12h5 M6 6l3 3 M15 15l3 3 M6 18l3-3 M15 9l3-3',route:'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4 M18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4 M8 17h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7',hybrid:'M4 6h9v7H4Z M8.5 13v3 M6 16h5 M17 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4 M14 20c0-2 1.3-4 3-4s3 2 3 4',flag:'M5 21V4 M5 4h11l-2 4 2 4H5',history:'M3 12a9 9 0 1 0 3-6.7 M3 4v4h4 M12 7v5l3 2',filter:'M3 5h18l-7 8v6l-4 2v-8Z',qr:'M4 4h6v6H4Z M14 4h6v6h-6Z M4 14h6v6H4Z M14 14h2v2h-2Z M18 14h2 M14 18h2v2 M18 18h2v2h-2',upload:'M12 15V4 M7.5 8.5 12 4l4.5 4.5 M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3',expand:'M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5',userplus:'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M2.5 21a6.5 6.5 0 0 1 13 0 M19 8v6 M16 11h6',hourglass:'M6 3h12 M6 21h12 M7.5 3c0 4.5 4.5 5.5 4.5 9s-4.5 4.5-4.5 9 M16.5 3c0 4.5-4.5 5.5-4.5 9s4.5 4.5 4.5 9',layers:'m12 3 9 5-9 5-9-5Z M3 12.5l9 5 9-5 M3 17l9 5 9-5',file:'M14 3H6v18h12V7Z M14 3v4h4 M9 12h6 M9 16h6'};
export const icon=(name='leaf')=>`<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]||paths.leaf}"/></svg>`;
/** Shared KPI icons. Match specific states before broad terms such as task or session. */
const KPI_ICONS = [
  [/^drafts?$|needs revision|returned work/, 'edit'],
  [/archived/, 'archive'],
  [/registration closed|offers held/, 'lock'],
  [/cancelled|rejected/, 'ban'],
  [/overdue|\blate\b|behind/, 'clock'],
  [/needs? a supervisor|needing a supervisor|staffing gaps|unavailable|absen|missing/, 'alert'],
  [/invitations?|excuse|message|update/, 'mail'],
  [/pending applications|applications? to review|verification requests?/, 'file'],
  [/waiting list|waitlist|queue/, 'hourglass'],
  [/accepted students|eligible to complete|currently eligible/, 'user-check'],
  [/coach reports|attendance rate|collective stage/, 'chart'],
  [/approval|pending verification|review|evaluations?/, 'clipboard-review'],
  [/approved|^present$|check-in|attendance|attended records|^done$/, 'check'],
  [/verified completions?|completed records|competition/, 'trophy'],
  [/submitted|submissions?/, 'upload'],
  [/no group|need a group|unplaced/, 'userplus'],
  [/group|cohort|circle/, 'layers'],
  [/outdoor places|confirmed places|places confirmed|bookings?|capacity|seats?/, 'ticket'],
  [/published (outdoor )?activities|outdoor|activities/, 'mountain'],
  [/^published$|published initiatives/, 'megaphone'],
  [/session|duty|upcoming|coming up|meeting|deadline|schedule/, 'calendar'],
  [/milestones?/, 'flag'],
  [/qualifying contributions|garden growth/, 'leaf'],
  [/staff|supervisor|appoint|active assignments/, 'shield'],
  [/coaches|active programs/, 'book'],
  [/task|form|survey|assignment/, 'form'],
  [/not recorded|application|pending|request|report/, 'file'],
  [/student|people|participant|accepted|enrol|member/, 'people']
];
export const kpiIcon=(label='',name='')=>`<span class="dt-kpi-icon" aria-hidden="true">${icon(name||(KPI_ICONS.find(([re])=>re.test(String(label).toLowerCase()))||[0,'sparkle'])[1])}</span>`;
/**
 * Workspace pages have real addresses: /workspaces/<area>/<page>[/<id>][?query].
 * The fictional local demo (no server records) keeps ?demo=1 on every link it builds.
 */
export const BASE='/workspaces/';
/** Stored covers are site-relative (assets/...); on a nested workspace address they need a leading slash. */
export const asset=path=>/^assets\//.test(path||'')?'/'+path:path;
let localDemo=false;
export const setLocalDemo=on=>{localDemo=on;};
export const isLocalDemo=()=>localDemo;
export const href=path=>{
 const [page,search='']=String(path).replace(/^#?\/+/,'').replace(/^workspaces\//,'').split('?'),query=new URLSearchParams(search);
 if(localDemo)query.set('demo','1');
 return BASE+page+(query.size?'?'+query:'');
};
/** Opens a workspace page without reloading; the router renders it. Returns false when it is already open. */
export function go(path,{replace=false}={}){
 const next=new URL(href(path),location.href);
 if(next.pathname+next.search===location.pathname+location.search)return false;
 history[replace?'replaceState':'pushState'](null,'',next.pathname+next.search);
 dispatchEvent(new Event('workspace-navigate'));
 return true;
}
export const link=(label,path,style='button quiet')=>`<a class="${style}" href="${href(path)}">${esc(label)}${style.includes('button')?icon('arrow'):''}</a>`;
export const button=(label,action,data={},style='button primary')=>`<button type="button" class="${style}" data-action="${esc(action)}" ${Object.entries(data).map(([k,v])=>`data-${k}="${esc(v)}"`).join(' ')}>${esc(label)}</button>`;
export const badge=status=>`<span class="badge ${['Approved','Published','Active','Confirmed','Completed','Accepted','Present','Enrolled'].includes(status)?'positive':['Rejected','Revoked','Cancelled','Suspended','Needs Revision','Expired','Offer Expired'].includes(status)?'warning':'neutral'}">${esc(status)}</span>`;
export const date=v=>v?new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Amman'}).format(new Date(v.length===10?v+'T12:00:00+03:00':v)):'Not submitted';
export const initials=name=>esc((name||'Demo').split(' ').map(x=>x[0]).slice(0,2).join(''));
/** A stable soft colour per person, so the same student is recognisable everywhere. */
export const hueOf=v=>[...String(v||'')].reduce((h,c)=>(h*31+c.charCodeAt(0))%360,17);
export const avatar=name=>`<span class="avatar" style="--h:${hueOf(name)}" aria-hidden="true">${initials(name)}</span>`;
export function header(eyebrow,title,description='',actions=''){return `<header class="page-heading"><div><p class="eyebrow">${esc(eyebrow)}</p><h1>${esc(title)}</h1>${description?`<p>${esc(description)}</p>`:''}</div><div class="actions">${actions}</div></header>`;}
export const section=(title,body,extra='')=>`<section class="panel"><div class="section-heading"><h2>${esc(title)}</h2>${extra}</div>${body}</section>`;
export const empty=(title,description,action='',art=true)=>`<section class="empty-state">${art?'<img src="/assets/onboarding/bimo-calm.png" alt="Azm quietly keeping you company" width="120" height="150">':icon('leaf')}<h2>${esc(title)}</h2><p>${esc(description)}</p>${action}</section>`;
export const missing=(what='page')=>empty(`We couldn't find this ${what}.`,'It may have been removed, archived or be outside your current workspace.',link('Choose a workspace','auth/workspaces'),false);
export const note=text=>`<p class="note">${icon('shield')}<span>${esc(text)}</span></p>`;
let fieldSequence=0;
const nextFieldId=name=>`ws-field-${name}-${++fieldSequence}`;
export const field=(name,label,value='',type='text',required=false,extra='',{requiredToPublish=false}={})=>{
 const fid=nextFieldId(name);
 return `<label class="field" for="${fid}"><span>${esc(label)}${required||requiredToPublish?' <span class="required">*</span>':''}</span><input id="${fid}" name="${esc(name)}" type="${type}" value="${esc(value)}" ${required?'required':''} ${extra}></label>`;
};
export const area=(name,label,value='',required=false)=>{const fid=nextFieldId(name);return `<label class="field" for="${fid}"><span>${esc(label)}${required?' <span class="required">*</span>':''}</span><textarea id="${fid}" name="${esc(name)}" rows="3" ${required?'required':''}>${esc(value)}</textarea></label>`};
export const select=(name,label,options,value='',required=false)=>{const fid=nextFieldId(name);return `<label class="field" for="${fid}"><span>${esc(label)}</span><select id="${fid}" name="${esc(name)}" ${required?'required':''}>${options.map(o=>{const pair=Array.isArray(o)?o:[o,o];return `<option value="${esc(pair[0])}" ${String(value)===String(pair[0])?'selected':''}>${esc(pair[1])}</option>`;}).join('')}</select></label>`};
export const checkbox=(name,label,checked=false,value='on')=>`<label class="check-field"><input type="checkbox" name="${esc(name)}" value="${esc(value)}" ${checked?'checked':''}> <span>${esc(label)}</span></label>`;
export const formValues=form=>{const d=new FormData(form);return Object.fromEntries(d.entries());};
export const tabs=(items,current)=>`<nav class="tabs" aria-label="Page sections">${items.map(([label,path,key])=>`<a href="${href(path)}" ${key===current?'aria-current="page"':''}>${esc(label)}</a>`).join('')}</nav>`;
export const timeline=items=>`<ol class="timeline">${items.map((x,i)=>`<li><span class="timeline-number">${i+1}</span><div><h3>${esc(x.title)}</h3><p>${esc(x.description||x.objective||'')}</p><small>${x.date?date(x.date):''}</small>${x.action||''}</div></li>`).join('')}</ol>`;
export const filterBar=(statuses=[],extra='')=>`<div class="filter-bar"><label><span class="sr-only">Search this page</span><input type="search" placeholder="Search by name or title…" data-filter="search"></label>${statuses.length?`<label><span class="sr-only">Filter by status</span><select data-filter="status"><option value="">All statuses</option>${statuses.map(x=>`<option>${esc(x)}</option>`).join('')}</select></label>`:''}${extra}<span class="filter-count" role="status" aria-live="polite"></span></div>`;
export const table=(labels,rows)=>rows.length?`<div class="table-scroll" tabindex="0" role="region" aria-label="${esc(labels.join(', '))}"><table><thead><tr>${labels.map(x=>`<th scope="col">${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr data-search="${esc(r.search||'')}" data-status="${esc(r.status||'')}">${r.cells.map(x=>`<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div><p class="no-results" hidden>No matching records. Try a different search or status.</p>`:empty('No records yet.','Relevant activity will appear here when it is recorded.', '',false);
/** One message at a time, above dialogs (popover top layer). */
export function toast(message, error = false, undo = null) {
  const node = document.getElementById('workspace-toast');
  const action = node.querySelector('.toast-undo');
  const progress = node.querySelector('.toast-progress');
  const hasUndo = Boolean(undo && action && progress);
  node.querySelector('.toast-text').textContent = message;
  node.classList.toggle('is-error', error);
  node.classList.toggle('has-undo', hasUndo);
  if (progress) progress.hidden = !hasUndo;
  if (action) {
    action.hidden = !hasUndo;
    action.onclick = hasUndo ? async () => {
      hideToast();
      try { await undo(); }
      catch (failure) { toast(failure.message, true); }
    } : null;
  }
  node.hidden = false;
  try {
    if (node.matches(':popover-open')) node.hidePopover();
    node.showPopover?.();
  } catch {}
  node.classList.remove('is-in');
  void node.offsetWidth;
  node.classList.add('is-in');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(hideToast, hasUndo ? 3000 : error ? 8000 : 4200);
  if (hasUndo) setTimeout(() => { if (!node.hidden && !action.hidden) action.focus({preventScroll:true}); }, 0);
}
function hideToast() {
  const node = document.getElementById('workspace-toast');
  clearTimeout(toast.timer);
  const hadFocus = node.contains(document.activeElement);
  node.hidden = true;
  const action = node.querySelector('.toast-undo');
  if (action) action.onclick = null;
  try { if (node.matches(':popover-open')) node.hidePopover(); } catch {}
  if (hadFocus) document.getElementById('main')?.focus({preventScroll:true});
}
let dialogCallback;
/** `readonly` shows a single Close button; `wide` widens the dialog for detail views. Both reset on close. */
export function modal(title,body,onSave,submit='Save',{readonly=false,wide=false}={}) { const dialog=document.getElementById('workspace-dialog');document.getElementById('dialog-title').textContent=title;document.getElementById('dialog-body').innerHTML=body;document.getElementById('dialog-save').textContent=submit;document.getElementById('dialog-save').classList.remove('is-danger');dialog.classList.toggle('is-readonly',readonly);dialog.classList.toggle('is-wide',wide);document.getElementById('dialog-error').textContent='';dialogCallback=onSave;mountPickers(dialog);dialog.showModal();requestAnimationFrame(()=>dialog.querySelector('input:not([type=hidden]),textarea,select:not(.iw-picker-native),button')?.focus()); }
export function bindDialog(){const dialog=document.getElementById('workspace-dialog');dialog.addEventListener('close',()=>{document.getElementById('dialog-body').innerHTML='';dialog.classList.remove('is-readonly','is-wide');});document.querySelector('#workspace-toast .toast-close')?.addEventListener('click',hideToast);dialog.querySelectorAll('[data-dialog-close]').forEach(b=>b.addEventListener('click',()=>dialog.close()));document.getElementById('dialog-form').addEventListener('submit',async e=>{e.preventDefault();if(!e.target.reportValidity())return;try{await dialogCallback?.(formValues(e.target),e.target);dialog.close();}catch(error){document.getElementById('dialog-error').textContent=error.message;document.getElementById('dialog-form').setAttribute('aria-describedby','dialog-error');}});}
export function confirm(title,description,callback){modal(title,`<p>${esc(description)}</p>`,callback,'Confirm');}
export function exportCSV(filename,labels,rows){const quote=v=>'"'+String(v??'').replace(/"/g,'""')+'"';const blob=new Blob(['\ufeff'+[labels,...rows].map(r=>r.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('Local CSV exported.');}
export function applyFilters(root=document){const search=root.querySelector('[data-filter="search"]')?.value.toLowerCase()||'',status=root.querySelector('[data-filter="status"]')?.value||'';let count=0,total=0;root.querySelectorAll('[data-search]').forEach(row=>{total++;row.hidden=!(row.dataset.search.toLowerCase().includes(search)&&(!status||row.dataset.status===status));if(!row.hidden)count++;});root.querySelectorAll('.filter-count').forEach(n=>n.textContent=`${count} of ${total} records`);/* Institution pages: a search bar over one or two records is noise, so hide it until the list grows. */root.querySelectorAll('.shell.organization .filter-bar, .shell.mentor .filter-bar').forEach(bar=>{const few=total<4&&!search&&!status;bar.hidden=few;const box=bar.parentElement;if(box?.classList.contains('iw-card')&&box.children.length===1)box.hidden=few;});root.querySelectorAll('.no-results').forEach(n=>n.hidden=count>0);}
