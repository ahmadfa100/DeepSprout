import {read,person,workspaces,dispatch,demoEnabled,activeGrants,initiativeStudent,orgFor} from './store.js';
import {labels,defaults,navigation} from './navigation.js';
import * as ui from './ui.js';
import {mountPickers} from './picker.js';
import '../shared/smart-select.js';
import {renderAccount,commonAction,renderNotifications} from './shared.js';
import {nowMs} from './domain.js';
import {empty as emptyState,mountMotion} from './ds.js';
import {mountNotifications,unreadCount} from '../shared/notifications.js';
// The Razor view links workspace-styles.css, the single list of workspace stylesheets. A server still running an
// older compiled view may lack that link while serving these newer modules, so add it rather than render unstyled.
if(![...document.querySelectorAll('link[rel="stylesheet"]')].some(link=>new URL(link.href,location.href).pathname.endsWith('/src/workspaces/workspace-styles.css'))){const l=document.createElement('link');l.rel='stylesheet';l.href='/src/workspaces/workspace-styles.css';document.head.append(l);}
const workspaceOptionLabel=area=>({student:'Student · Initiative',participant:'Explore · Opportunities & bookings'})[area]||`${labels[area]} workspace`;
/** Supervisors see only the menu items their kinds of assignment can use (routes stay reachable and explain themselves). */
function navFor(area,s,p){
 if(area!=='supervisor')return navigation[area]||[];
 const initiative=(s.grants||[]).some(g=>g.personId===p.id&&g.role==='supervisor'&&g.status==='Active'),activity=(s.appointments||[]).some(a=>a.personId===p.id&&['Accepted','Invited'].includes(a.status));
 const inst=['applications','students','coaches','excuses'],outdoor=['experiences','cohorts','evaluations'];
 return navigation.supervisor.filter(([key])=>key==='§'||((initiative||!inst.includes(key))&&(activity||!outdoor.includes(key))));
}
/** Sidebar markup: labelled groups, with empty groups dropped. */
function navMarkup(items,area,page,path=key=>`${area}/${key}`){
 const out=[];items.forEach(([key,icon,label],i)=>{if(key==='§'){const next=items[i+1];if(next&&next[0]!=='§')out.push(`<p class="nav-group">${ui.esc(icon)}</p>`);return;}out.push(`<a href="${ui.href(path(key))}" ${page===key?'aria-current="page"':''}>${ui.icon(icon)}<span>${label}</span></a>`);});
 return out.join('');
}
const reducedMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Purposeful entrance: staggered reveal and count-up of real values. Skipped under reduced motion. */
function animateIn(root,refresh=false){const items=[...root.querySelectorAll('.iw-reveal')];items.forEach((el,i)=>el.style.setProperty('--i',Math.min(i,10)));if(refresh||reducedMotion())return;root.querySelectorAll('[data-count]').forEach(node=>{const target=Number(node.dataset.count);if(!Number.isFinite(target)||target<=0||target>100000)return;const start=performance.now(),dur=650;const tick=t=>{const k=Math.min(1,(t-start)/dur),eased=1-Math.pow(1-k,3);node.textContent=String(Math.round(target*eased));if(k<1)requestAnimationFrame(tick);};node.textContent='0';requestAnimationFrame(tick);});}
/** Arrival half of the "My initiative" transition started in the Individual app. */
function portalArrival(){let data=null;try{data=JSON.parse(sessionStorage.getItem('deepsprout-initiative-portal')||'null');sessionStorage.removeItem('deepsprout-initiative-portal');}catch{}if(!data||reducedMotion())return;const o=document.createElement('div');o.className='ds-portal is-arriving';o.setAttribute('aria-hidden','true');o.innerHTML=`<div class="ds-portal-inner"><svg class="ds-portal-mark" viewBox="0 0 24 24"><path d="M12 21v-9M12 15C6 15 3 11 3 5c6 0 9 3 9 10Zm0-3c0-6 3-9 9-9 0 6-3 9-9 9Z"/></svg><span class="ds-portal-eyebrow">My initiative</span><strong>${ui.esc(data.title||'')}</strong><small>${ui.esc(data.org||'')}</small></div>`;document.body.append(o);setTimeout(()=>o.remove(),1300);}
const app=document.getElementById('app');
export const localUI={};
let generation=0,drawer=false,currentModule,currentContext,lastView='';
const sidebarScroll=new Map();
// Re-rendering the same view after an action keeps the page still: no entrance
// animation, same scroll position, and focus returns to the control used.
const KEYS=['action','id','person','group','kind','initiative','tab','mode'];
function focusKey(){let el=document.activeElement;const pk=el?.closest?.('[data-picker]');if(pk)el=pk.querySelector('select.iw-picker-native');if(el?.classList?.contains('ss-trigger'))el=el.parentElement.querySelector('select');if(!el||!app.contains(el)||!el.dataset)return null;const parts=KEYS.filter(k=>el.dataset[k]!=null).map(k=>`[data-${k}="${CSS.escape(el.dataset[k])}"]`);if(el.name&&!parts.length)parts.push(`[name="${CSS.escape(el.name)}"]`);return parts.length?el.tagName.toLowerCase()+parts.join(''):null;}
const modules={auth:()=>import('./pages/auth.js'),join:()=>import('./pages/auth.js'),mentor:()=>import('./pages/mentor.js'),student:()=>import('./pages/student.js'),organization:()=>import('./pages/organization.js'),provider:()=>import('./pages/retired-provider.js'),supervisor:()=>import('./pages/supervisor.js'),admin:()=>import('./pages/admin.js'),participant:()=>import('./pages/participant.js')};
// Old addresses (/workspaces?partner=live#/student/dashboard) open the same page at its clean address.
// A hash link without a live flag came from the local demo, which a guest still opens as the demo.
if(location.hash.startsWith('#/')){
 const [path,search='']=location.hash.slice(2).split('?'),old=new URLSearchParams(location.search),query=new URLSearchParams(search);
 if(old.get('demo')==='1'||!old.has('partner')&&!old.has('community')&&document.body.dataset.communityAccount!=='signed-in')query.set('demo','1');
 history.replaceState(null,'',ui.BASE+path+(query.size?'?'+query:''));
}
export function route(){const pathname=location.pathname.replace(/^\/workspaces(?:\.html)?\/?/i,'').replace(/\/+$/,''),parts=pathname.split('/').filter(Boolean),query=new URLSearchParams(location.search);query.delete('demo');return {area:parts[0]||'auth',page:parts[1]||(parts[0]?'': 'register'),id:parts[2],tail:parts[3],query,path:pathname};}
const here=()=>location.pathname+location.search;
function go(path){drawer=false;ui.go(path);}
function run(action,p={},message='Saved in the local demo.'){const result=dispatch(action,p);ui.toast(message);return result;}
function demoPanel(s){if(!demoEnabled)return '';return `<details class="demo-panel"><summary>Development demo · identity, scenarios & reset</summary><div class="demo-panel-content"><p>All people and operational records are fictional. Identity selection is a local development helper. Reset affects only these partner workspaces.</p><div class="form-grid">${ui.select('demo-identity','Provisioned demo identity',s.people.map(p=>[p.id,`${p.name} · ${[...(p.individual?['Individual']:[]),...workspaces({...s,session:{...s.session,personId:p.id}}).map(w=>labels[w])].join(' + ')||'Applicant'}`]),s.session.personId)}${ui.select('demo-scenario','Load scenario',[['connected','Connected ecosystem'],['busy-initiative','Institution with a busy initiative'],['individual-initiative','Individual (Ahmad) in an initiative'],['supervisor-demo','Supervisor with coach reports and meetings'],['admin-demo','Admin with requests and reports'],['empty-mentor','Coach with no groups'],['empty-organization','Institution with no initiatives'],['empty-outdoor','Institution with no Outdoor Activities'],['unassigned-supervisor','Supervisor with no assignments'],['revision','Student needing revision'],['pending','Applicant pending verification'],['offer','Outdoor Activity with an active seat offer']])}</div><div class="actions">${ui.button('Switch identity','demo-identity',{},'button quiet')}${ui.button('Add rich demo data','demo-enrich',{},'button quiet')}${ui.button('Load scenario','demo-scenario',{},'button quiet')}${ui.button('Reset partner demo data','demo-reset',{},'button quiet')}${ui.link('Partner entry','auth/register','text-link')}</div><div class="demo-clock"><p><strong>Demo clock</strong> · ${ui.esc(new Date(nowMs(s)).toLocaleString('en-GB',{timeZone:'Asia/Amman',dateStyle:'medium',timeStyle:'short'}))} (Asia/Amman)${s.clock?.story?' · starts at the seeded story date':''}</p><div class="actions">${ui.button('+1 hour','demo-clock',{hours:1},'button quiet small')}${ui.button('+24 hours','demo-clock',{hours:24},'button quiet small')}${ui.button('+7 days','demo-clock',{hours:168},'button quiet small')}${ui.button('Use real time','demo-clock',{reset:1},'button quiet small')}</div><div class="actions"><label class="sr-only" for="demo-date">Demo date and time</label><input id="demo-date" type="datetime-local" value="${new Date(nowMs(s)+3*3600000).toISOString().slice(0,16)}">${ui.button('Set demo date','demo-clock-set',{},'button quiet small')}</div><small>Moves offer and invitation expiry together. It never changes recorded history.</small></div>${ui.note('Local state simulates permissions, verification, QR check-in and capacity. It cannot enforce production authentication or cross-device concurrency.')}</div></details>`;}
/** The organization/role identity that heads the sidebar, so the workspace always says whose it is. */
function sidebarIdentity(area,s,p,liveOrg){
 if(area==='organization'){const org=liveOrg===undefined?orgFor(s):liveOrg;return org?`<div class="ws-identity"><span class="ws-identity-mark" aria-hidden="true">${ui.esc(org.name.split(' ').map(w=>w[0]).slice(0,2).join(''))}</span><div><strong>${ui.esc(org.name)}</strong>${['Approved','Verified'].includes(org.status)?'<small class="is-verified">Verified institution</small>':`<small>${ui.esc(org.status)}</small>`}</div></div>`:'';}
 const role={supervisor:'Scoped Supervisor',mentor:'Institution-invited Coach',admin:'Platform governance',student:'Invited student',participant:'Opportunities & bookings'}[area];
 return role?`<div class="ws-identity">${ui.avatar(p.name)}<div><strong>${ui.esc(p.name)}</strong><small>${ui.esc(role)}</small></div></div>`:'';
}
export async function render(){
 const previousSidebar=app.querySelector('.sidebar');
 if(previousSidebar&&currentContext)sidebarScroll.set(`${currentContext.person.id}:${currentContext.route.area}`,previousSidebar.scrollTop);
 currentModule?.unmount?.();
 const version=++generation,r=route(),publicArea=['auth','join'].includes(r.area);
 const auth=document.body.dataset.communityAccount, adminName=document.body.dataset.communityAdmin;
 const adminRoute=r.area==='admin';
 const serverAdmin=adminRoute && !!adminName;
 const staffArea=['mentor','supervisor'].includes(r.area);
 const studentArea=r.area==='student';
 // A signed-in account always works on its real records. ?demo=1 opens the fictional local demo instead;
 // a guest sees the demo, except on a staff invitation link, which a guest opens before signing in.
 const staffInvitePage=r.area==='auth' && ['staff-invitation','staff-link'].includes(r.page);
 const live=new URLSearchParams(location.search).get('demo')!=='1' && (auth==='signed-in' || staffInvitePage);
 ui.setLocalDemo(!live && !adminRoute);
 const liveAdmin=live && adminRoute;
 const livePartner=live && !adminRoute;
 const serverStaff=livePartner && (staffArea || r.area==='auth' && ['staff-access','staff-invitation','staff-link'].includes(r.page));
 const serverStudent=livePartner && studentArea;
 const liveScoped=serverStaff||serverStudent;
 const serverInstitution=livePartner && !liveScoped && !adminRoute;
 const notificationWorkspace=auth==='signed-in' && (serverAdmin || serverInstitution && r.area==='organization' || liveScoped && (staffArea || studentArea));
 const sqlInbox=notificationWorkspace && r.page==='notifications';
 const notificationScope=new URLSearchParams();
 for(const key of ['institution','initiative','activity'])if(r.query.has(key))notificationScope.set(key,r.query.get(key));
 const inboxPath=`${r.area}/notifications${notificationScope.size?'?'+notificationScope:''}`;
 const s=adminRoute||serverInstitution||liveScoped?{}:read();
 const p=adminRoute ? (serverAdmin ? {id:'server-admin',name:adminName,individual:true} : null)
   : serverStudent ? {id:'server-student',name:'Student',individual:false}
   : serverStaff ? {id:'server-staff',name:document.body.dataset.representative || 'Staff',individual:document.body.dataset.individual==='yes'}
   : serverInstitution ? {id:'server-institution',name:document.body.dataset.representative || 'Representative',individual:document.body.dataset.individual==='yes'} : person(s);
 if(liveAdmin && !r.page){
   go('admin/overview');
   return;
 }
 if(serverInstitution && !(r.area==='auth' && (r.page==='application-status' || r.page==='application' && r.id==='organization')) &&
    !(r.area==='organization' && (['dashboard','initiatives','create','participants','team','reports','group-garden','sessions','attendance','excuses','activities','bookings','notifications'].includes(r.page) || r.page==='settings' && r.id))){
   go(r.path ? 'auth/application-status' : 'auth/application/organization');
   return;
 }
 if(adminRoute && !serverAdmin){
   const login='/login?returnUrl='+encodeURIComponent(location.pathname+location.search);
   app.innerHTML=`<main id="main" class="auth-wrap">${ui.header('GOVERNANCE','Platform Admin access is required.')}
     <a class="button primary" href="${ui.esc(login)}">Sign in</a></main>`;
   return;
 }
 if(!modules[r.area]){app.innerHTML=`<main id="main" class="main">${ui.missing()}</main>`;return;}
 if(!publicArea&&!p){go('auth/login');return;}
 if(r.area==='provider'){const module=await modules.provider();if(version!==generation)return;app.innerHTML=`<main id="main" class="auth-wrap" tabindex="-1">${module.render({s,person:p,route:r,ui})}</main>`;document.title='Outdoor Provider retired — DeepSprout';return;}
 if(!serverAdmin&&!serverInstitution&&!liveScoped&&!publicArea&&!workspaces(s).includes(r.area)&&!(r.area==='supervisor'&&p.workspaces.includes('supervisor'))&&!(r.area==='student'&&initiativeStudent(s,p))){app.innerHTML=`<main id="main" class="auth-wrap">${ui.header('WORKSPACE ACCESS','This workspace is unavailable.','The current demo identity has no active membership or approved application for this workspace.')}${ui.link('Choose an available workspace','auth/workspaces')}${demoPanel(s)}</main>`;return;}
 if((serverAdmin || serverInstitution && r.area==='organization') && r.page==='reports' || livePartner && ['garden','group-garden'].includes(r.page)){
   const loading=`<p role="status">${r.page==='reports' ? 'Loading reports…' : 'Loading Group Garden…'}</p>`;
   const main=app.querySelector('main');
   if(main)main.innerHTML=loading;
   else app.innerHTML='<main id="main" class="auth-wrap">'+loading+'</main>';
 } else if(!app.children.length && (serverStudent || livePartner && ['dashboard','team','groups','students','schedule','sessions','attendance','excuses'].includes(r.page)))
   app.innerHTML='<main id="main" class="auth-wrap"><p role="status">Loading workspace…</p></main>';
 if(!app.children.length && (serverInstitution && publicArea || serverAdmin && r.page==='organizations'))
   app.innerHTML='<main id="main" class="auth-wrap phase8-auth"><p role="status">Loading Institution records...</p></main>';
 const module=await (serverAdmin?import('./pages/admin-live.js'):serverStudent?import('./pages/student-live.js'):
   serverStaff?import('./pages/staff-live.js'):serverInstitution?import('./pages/institution-live.js'):modules[r.area]());
 const scopeRoute=sqlInbox?{...r,page:'dashboard',id:null,tail:null}:r;
 const adminData=serverAdmin&&!sqlInbox?await module.load(r):null;
 const institutionData=serverInstitution?await module.load(scopeRoute):null;
 const staffData=liveScoped?await module.load(scopeRoute,auth==='signed-in'):null;
 if(version!==generation)return;
 if(serverStudent && !staffData.error){
   p.name=staffData.displayName;
   p.individual=staffData.individualEnabled;
 }
 const orgId=serverInstitution && institutionData.profile?.id;
 const scopeNav=serverAdmin ? module.navPath : (serverStaff && staffData.scope || serverStudent && !staffData.error) ? key=>module.navPath(staffData,key) :
   orgId ? key=>key==='settings' ? 'organization/settings/'+orgId
   : 'organization/'+key+'?institution='+orgId : undefined;
 const liveNav=notificationWorkspace?key=>key==='notifications'?inboxPath:scopeNav?.(key)||`${r.area}/${key}`:scopeNav;
 const bell=notificationWorkspace?`<a class="icon-button" href="${ui.href(inboxPath)}" data-inbox-bell aria-label="Notifications">${ui.icon('mail')}<span data-inbox-unread hidden></span></a>`:'';
 const workspaceHome=liveNav ? liveNav(defaults[r.area]) : `${r.area}/${defaults[r.area]}`;
 if(serverInstitution && !(r.page==='initiatives' && (r.id==='new' || r.tail==='edit')))
   delete localUI.initiativeBuilder;
 if(serverInstitution && !(r.page==='activities' && (r.id==='new' || r.tail==='edit')))
   delete localUI.outdoorBuilder;
 const view=here(),refresh=view===lastView,keep=refresh?{y:scrollY,focus:focusKey()}:null;lastView=view;
 const ctx={s,person:p,route:r,go,run,render,ui,localUI,adminData,institutionData,staffData};currentModule=module;currentContext=ctx;
 let content;
 if(sqlInbox)content=ui.header('','Notifications')+'<section class="panel" data-sql-inbox aria-label="In-app updates"></section>';
 else if(serverAdmin||liveScoped)content=module.render(ctx);
 else if(!publicArea&&(r.page==='account'||(['profile','settings'].includes(r.page)&&!['organization','admin'].includes(r.area))))content=renderAccount(ctx);
 else if(r.page==='notifications')content=renderNotifications(ctx);
 else content=module.render(ctx);
 content=content??ui.missing();
 if(publicArea || serverInstitution && institutionData.error || liveScoped && staffData.error){
   const realAccount = serverInstitution || liveScoped;
   app.innerHTML=`${realAccount?'':'<div class="auth-scene" aria-hidden="true"></div>'}
     <main id="main" data-route="${ui.esc(r.path)}" class="auth-wrap ${realAccount?'phase8-auth':''}" tabindex="-1">
       <div class="auth-top"><a class="brand" href="/"><img src="/assets/brand/floral-mark.png" alt=""><span>DeepSprout</span></a>
         <div class="actions">${realAccount ? (auth==='signed-in'?'<a class="button quiet" href="/account/profile">Account security</a>':'') :
           '<span class="demo-dot">Frontend demonstration</span>'+ui.link('Demo sign in','auth/login','button quiet')}</div></div>
       ${content}${realAccount?'':demoPanel(s)+'<p class="auth-foot">Fictional local demonstration · no emails, uploads, payments or real verification</p>'}
     </main>`;
 }
 else{/* A Coach exists only by institution invitation: list the Coach workspace only for someone holding an active Coach role. */const available=serverAdmin?['admin']:serverInstitution?['organization']:liveScoped?[r.area]:workspaces(s).filter(w=>w!=='mentor'||w===r.area||activeGrants(s,p.id,'coach').length);if(!available.includes(r.area))available.unshift(r.area);const scopedItems=serverAdmin?module.navigation(navigation.admin):serverInstitution?navigation.organization.filter(([key])=>['dashboard','initiatives','participants','team','sessions','attendance','reports','activities','bookings','settings'].includes(key)):liveScoped?module.navigation(navigation[r.area],r.area,staffData):navFor(r.area,s,p),items=notificationWorkspace&&!scopedItems.some(([key])=>key==='notifications')?[...scopedItems,['notifications','mail','Notifications']]:scopedItems,pageLabel=items.find(x=>x[0]===r.page)?.[2]||{create:'Create new',account:'Account',notifications:'Notifications',checkin:'Check in'}[r.page]||'Details';app.innerHTML=`<div class="shell ${ui.esc(r.area)} ${drawer?'drawer-open':''}"><button class="mobile-shade" data-action="drawer-close" aria-label="Close navigation"></button><aside class="sidebar" ${matchMedia('(max-width:900px)').matches&&!drawer?'inert':''} aria-label="${labels[r.area]} navigation"><a class="brand" href="${ui.href(workspaceHome)}"><img src="/assets/brand/floral-mark.png" alt=""><span>DeepSprout<small>GROW, TOGETHER</small></span></a>${sidebarIdentity(r.area,s,p,serverInstitution?institutionData.profile||null:undefined)}<p class="eyebrow workspace-label">${labels[r.area]} WORKSPACE</p><nav>${navMarkup(items,r.area,r.page,liveNav)}</nav><div class="sidebar-bottom"><a class="text-link" href="${serverInstitution ? ui.href('auth/application-status') : p.individual ? '/' : ui.href('student/account')}">${serverInstitution ? 'Institution applications' : p.individual ? 'Open my Individual app' : 'Upgrade to Individual'}</a>${(liveScoped || serverInstitution) && !p.individual ? '' : `<a class="text-link" href="${p.individual?'/member/explore':ui.href('participant/discover')}">${p.individual?'Regular Explore':'Explore opportunities'}</a>`}${serverAdmin||serverInstitution||liveScoped?'':'<p>Fictional records · local demo</p>'}</div></aside><div class="shell-content"><header class="topbar"><button type="button" class="icon-button mobile-menu" data-action="drawer-open" aria-label="Open navigation" aria-expanded="${drawer}">${ui.icon('menu')}</button><nav class="context" aria-label="Breadcrumb"><a href="${ui.href(workspaceHome)}">${ui.esc(labels[r.area])}</a><span aria-hidden="true">/</span><span aria-current="page">${ui.esc(pageLabel)}</span></nav><div class="actions">${serverAdmin||serverInstitution||liveScoped?'':'<span class="demo-dot">Demo mode</span>'}${bell}<label class="sr-only" for="workspace-switch">Current workspace</label><select id="workspace-switch" class="workspace-select">${available.map(w=>`<option value="${w}" ${w===r.area?'selected':''}>${ui.esc(workspaceOptionLabel(w))}</option>`).join('')}</select><a href="${serverAdmin||serverInstitution||liveScoped?'/account/profile':ui.href(`${r.area}/account`)}" class="person-line" aria-label="Account for ${ui.esc(p.name)}">${ui.avatar(p.name)}<strong>${ui.esc(p.name.split(' ')[0])}</strong></a>${serverStudent&&!p.individual?'':serverAdmin||serverInstitution||liveScoped?'<a class="button quiet small" href="/">Member Home</a>':ui.button('Sign out','logout',{},'button quiet small')}</div></header><main id="main" data-route="${ui.esc(r.path)}" data-page="${ui.esc(r.page)}" class="main" tabindex="-1">${content}${serverAdmin||(serverInstitution||liveScoped)?'':demoPanel(s)}</main></div></div>`;app.querySelector('.sidebar').scrollTop=sidebarScroll.get(`${p.id}:${r.area}`)||0;}
 document.title=`${document.querySelector('h1')?.textContent||labels[r.area]} — DeepSprout`;
 if(r.area==='student')portalArrival();
 app.classList.toggle('is-refresh',refresh);
 const inbox=app.querySelector('[data-sql-inbox]');
 const count=app.querySelector('[data-inbox-bell]');
 const showUnread=unread=>{
   if(!count?.isConnected)return;
   count.setAttribute('aria-label',unread?`Notifications (${unread} unread)`:'Notifications');
   const badge=count.querySelector('[data-inbox-unread]');
   badge.hidden=unread===0;badge.textContent=unread>99?'99+':String(unread);
 };
 if(inbox)mountNotifications(inbox,{
   onUnread:showUnread,
   ...(serverAdmin ? {} : {empty:emptyState('No updates yet','Notifications will appear here when there is an update for your workspace.','',{art:'reports'})})
 });
 else { module.mount?.(ctx); if(count)unreadCount().then(showUnread).catch(()=>{}); }
 mountPickers(app);ui.applyFilters(app);animateIn(app,refresh);mountMotion(app,{refresh});
 if(keep){scrollTo(0,keep.y);if(keep.focus){const f=app.querySelector(keep.focus);(f?.matches('.iw-picker-native')?f.parentElement.querySelector('.iw-picker-trigger'):f)?.focus({preventScroll:true});}}
}
/**
 * Page-to-page motion: a short, content-only View Transition (the shell stays
 * put) between different views. Same-view re-renders, reduced motion and
 * browsers without the API render directly. Navigation is never blocked.
 */
// Switching tabs keeps the reader where they are: no jump to the top, and focus stays on the chosen tab.
const TAB_LINKS='.tabs a, .iw-tabs a, .ds-tabs a, .sp-tabs a, [data-tabs] a, [role=tablist] a, [class*="-tabs"] a';
let tabNavigation=null;
const linkView=link=>{const url=new URL(link.href,location.href);return url.pathname+url.search;};
const sameView=(a,b)=>{try{return decodeURI(a)===decodeURI(b);}catch{return a===b;}};
/** A workspace link this page can open itself (same tab, plain click). */
const workspaceLink=e=>{
 if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return null;
 const link=e.target.closest?.('a[href]');
 if(!link||link.hasAttribute('download')||link.target&&link.target!=='_self')return null;
 const url=new URL(link.href,location.href);
 if(url.hash&&url.pathname+url.search===here())return null;
 return url.origin===location.origin&&url.pathname.startsWith(ui.BASE)?link:null;
};
document.addEventListener('click',e=>{
 const link=e.target.closest?.(TAB_LINKS);
 if(link&&app.contains(link)&&workspaceLink(e))tabNavigation={view:linkView(link),y:scrollY};
},true);
// Workspace links change the address and render in place, without a page load.
document.addEventListener('click',e=>{
 const link=workspaceLink(e);if(!link)return;
 e.preventDefault();drawer=false;
 const view=linkView(link);
 if(view===here())return;
 history.pushState(null,'',view);navigate();
});
function navigate(){
 const tab=tabNavigation&&sameView(tabNavigation.view,here())?tabNavigation:null;tabNavigation=null;
 const after=()=>{
   if(tab){
     const current=[...app.querySelectorAll(TAB_LINKS)].find(link=>sameView(linkView(link),tab.view));
     window.scrollTo(0,tab.y);
     if(!document.getElementById('workspace-dialog').open)(current||document.getElementById('main'))?.focus({preventScroll:true});
     return;
   }
   if(!document.getElementById('workspace-dialog').open && !document.activeElement?.matches('#workspace-toast .toast-undo'))
     document.getElementById('main')?.focus({preventScroll:true});
   window.scrollTo(0,0);
 };
 const sameArea=lastView.split('/')[2]===location.pathname.split('/')[2];
 if(!document.startViewTransition||reducedMotion()||here()===lastView){render().then(after);return;}
 document.documentElement.dataset.nav=sameArea?'within':'across';
 const t=document.startViewTransition(()=>render());
 t.updateCallbackDone.then(after,after);t.finished.finally(()=>delete document.documentElement.dataset.nav);
}
ui.bindDialog();
const mapWorld=(lat,lon,zoom)=>{const scale=256*2**zoom;return [(lon+180)/360*scale,(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*scale];};
const mapLatLon=(x,y,zoom)=>{const scale=256*2**zoom;return [(180/Math.PI)*Math.atan(Math.sinh(Math.PI*(1-2*y/scale))),x/scale*360-180];};
function paintBuilderMap(map){
 const zoom=Number(map.dataset.zoom),lat=Number(map.dataset.lat),lon=Number(map.dataset.lon),[cx,cy]=mapWorld(lat,lon,zoom),tiles=map.querySelector('.builder-map-tiles');
 tiles.replaceChildren();tiles.style.transform='';
 for(let y=Math.floor(cy/256)-1;y<=Math.floor(cy/256)+1;y++)for(let x=Math.floor(cx/256)-2;x<=Math.floor(cx/256)+2;x++){const img=document.createElement('img');img.alt='';img.loading='lazy';img.src=`https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`;img.style.left=`calc(50% + ${Math.round(x*256-cx)}px)`;img.style.top=`calc(50% + ${Math.round(y*256-cy)}px)`;tiles.append(img);}
 const pin=map.querySelector('.builder-map-pin'),address=map.closest('.builder-place').querySelector('[name^="address"]')?.value.match(/^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/);
 if(pin&&address){const [px,py]=mapWorld(Number(address[1]),Number(address[2]),zoom);pin.style.left=`calc(50% + ${Math.round(px-cx)}px)`;pin.style.top=`calc(50% + ${Math.round(py-cy)}px)`;}
}
function selectBuilderMapPoint(map,dx=0,dy=0){
 const zoom=Number(map.dataset.zoom),[cx,cy]=mapWorld(Number(map.dataset.lat),Number(map.dataset.lon),zoom),[lat,lon]=mapLatLon(cx+dx,cy+dy,zoom),place=map.closest('.builder-place'),coordinates=`${lat.toFixed(5)}, ${lon.toFixed(5)}`;
 place.querySelector('[name^="venue"]').value=`Pinned place · ${coordinates}`;place.querySelector('[name^="address"]').value=coordinates;
 const city=place.querySelector('[name^="mapCenter"]')?.value||'';
 place.querySelector('.builder-place-selected').innerHTML=`<strong>Place selected</strong><span>${city ? `${city} · ` : ''}${coordinates}</span>`;
 place.querySelector('[data-action="builder-map-use-center"]').textContent='Move pin here';
 let pin=map.querySelector('.builder-map-pin');if(!pin){pin=document.createElement('span');pin.className='builder-map-pin';pin.setAttribute('aria-hidden','true');pin.textContent='●';map.append(pin);}pin.style.left=`calc(50% + ${Math.round(dx)}px)`;pin.style.top=`calc(50% + ${Math.round(dy)}px)`;
}
let mapDrag=null;
// Actions inside the shared dialog (it lives outside #app) use the same handler.
const onAction=async e=>{const target=e.target.closest('[data-action]');if(!target)return;const a=target.dataset.action;try{
 if(a==='drawer-open'||a==='drawer-close'){drawer=a==='drawer-open';await render();if(drawer)app.querySelector('.sidebar nav a')?.focus();else app.querySelector('.mobile-menu')?.focus();return;}
 if(a==='logout'){run('auth.logout',{},'Signed out of the local demo.');go('auth/login');return;}
 if(a==='demo-identity'){run('demo.signin',{personId:document.querySelector('[name="demo-identity"]').value},'Demo identity changed.');go('auth/workspaces');await render();return;}
 if(a==='demo-clock-set'){const value=document.getElementById('demo-date').value;run('demo.clock',{at:`${value}:00+03:00`},'Demo date set (Asia/Amman). Records created now carry this date.');await render();return;}
 if(a==='demo-clock'){run('demo.clock',target.dataset.reset?{reset:true}:{hours:Number(target.dataset.hours)},target.dataset.reset?'Demo clock now follows real time.':`Demo clock moved ${target.dataset.hours} h. Expired offers and invitations were reconciled.`);await render();return;}
 if(a==='demo-enrich'){const added=dispatch('demo.enrich');ui.toast(added?'Fictional sample records added. Your existing records were kept.':'Rich demo records are already loaded.');await render();return;}
 if(a==='demo-reset'||a==='demo-scenario'){ui.confirm(a==='demo-reset'?'Reset partner demo data?':'Load a different demo scenario?','This replaces local partner-workspace progress. Individual and existing Admin data stay intact.',()=>{const scenario=a==='demo-reset'?'':document.querySelector('[name="demo-scenario"]').value;run(a==='demo-reset'?'demo.reset':'demo.scenario',a==='demo-reset'?{}:{name:scenario});for(const key of Object.keys(localUI))delete localUI[key];go(scenario==='admin-demo'?'admin/overview':scenario==='supervisor-demo'?'supervisor/dashboard':scenario==='offer'||scenario==='empty-outdoor'?'organization/activities':'auth/workspaces');render();});return;}
 if(a==='builder-choice-select'){
  const root=target.closest('[data-builder-choice]'),select=root.querySelector('select');
  select.value=target.dataset.value;
  if(select.name.startsWith('mapCenter')){const place=root.closest('.builder-place');if(place){place.querySelector('[name^="venue"]').value='';place.querySelector('[name^="address"]').value='';}}
  root.querySelector('.b-choice-current').innerHTML=target.querySelector('.b-choice-option-inner').innerHTML;
  root.querySelectorAll('.b-choice-option').forEach(option=>{const chosen=option===target;option.classList.toggle('is-selected',chosen);option.setAttribute('aria-current',String(chosen));});
  root.open=false;select.dispatchEvent(new Event('change',{bubbles:true}));return;
 }
 if(a==='builder-map-zoom'){const map=target.closest('.builder-map-shell').querySelector('.builder-map');map.dataset.zoom=String(Math.max(8,Math.min(16,Number(map.dataset.zoom)+Number(target.dataset.delta))));paintBuilderMap(map);return;}
 if(a==='builder-map-use-center'){selectBuilderMapPoint(target.closest('.builder-place').querySelector('.builder-map'));return;}
 if(a==='builder-map-select'){if(target.dataset.dragged){delete target.dataset.dragged;return;}const rect=target.getBoundingClientRect();selectBuilderMapPoint(target,e.detail?e.clientX-rect.left-rect.width/2:0,e.detail?e.clientY-rect.top-rect.height/2:0);return;}
 if(commonAction(a,target,currentContext))return;
 await currentModule?.action?.(a,target,currentContext);
 }catch(error){ui.toast(error.message,true);}};
app.addEventListener('click',onAction);document.getElementById('workspace-dialog').addEventListener('click',onAction);
document.addEventListener('click',e=>{document.querySelectorAll('.b-choice[open]').forEach(menu=>{if(!menu.contains(e.target))menu.open=false;});});
document.addEventListener('keydown',e=>{if(e.key==='Escape')document.querySelectorAll('.b-choice[open]').forEach(menu=>{menu.open=false;menu.querySelector('summary')?.focus();});});
app.addEventListener('submit',async e=>{e.preventDefault();e.target.dataset.submitter=e.submitter?.value||'';if(e.submitter?.value!=='draft'&&!e.target.reportValidity())return;try{await currentModule?.submit?.(e.target,currentContext);}catch(error){const errorNode=e.target.querySelector('.form-error');if(errorNode){errorNode.textContent=error.message;errorNode.id||=`workspace-form-error-${generation}`;errorNode.tabIndex=-1;e.target.setAttribute('aria-describedby',errorNode.id);errorNode.focus();}else ui.toast(error.message,true);}});
app.addEventListener('change',e=>{if(e.target.id==='workspace-switch'){go(`${e.target.value}/${defaults[e.target.value]}`);return;}if(e.target.matches('[data-filter]'))ui.applyFilters(app);currentModule?.change?.(e.target,currentContext);});
app.addEventListener('live-group-drop',async event=>{
  try { await currentModule?.drop?.(event.detail,currentContext); }
  catch (error) { ui.toast(error.message,true); }
});
app.addEventListener('pointerdown',e=>{if(e.target.closest('[data-create] input[name^="create-"]'))(localUI.create ||= {}).beforeChoiceScroll=window.scrollY;});
app.addEventListener('pointerdown',e=>{const map=e.target.closest('.builder-map');if(!map)return;mapDrag={map,id:e.pointerId,x:e.clientX,y:e.clientY,lat:Number(map.dataset.lat),lon:Number(map.dataset.lon)};map.setPointerCapture(e.pointerId);});
app.addEventListener('pointermove',e=>{if(!mapDrag||e.pointerId!==mapDrag.id)return;mapDrag.map.querySelector('.builder-map-tiles').style.transform=`translate(${e.clientX-mapDrag.x}px,${e.clientY-mapDrag.y}px)`;});
app.addEventListener('pointerup',e=>{if(!mapDrag||e.pointerId!==mapDrag.id)return;const {map,x,y,lat,lon}=mapDrag,dx=e.clientX-x,dy=e.clientY-y;if(Math.hypot(dx,dy)>4){const zoom=Number(map.dataset.zoom),[cx,cy]=mapWorld(lat,lon,zoom),[nextLat,nextLon]=mapLatLon(cx-dx,cy-dy,zoom);map.dataset.lat=String(nextLat);map.dataset.lon=String(nextLon);map.dataset.dragged='1';}paintBuilderMap(map);mapDrag=null;});
app.addEventListener('keydown',e=>{if(e.target.matches('[data-create] input[name^="create-"]'))(localUI.create ||= {}).beforeChoiceScroll=window.scrollY;});
app.addEventListener('input',e=>{if(e.target.matches('[data-filter]'))ui.applyFilters(app);currentModule?.input?.(e.target,currentContext);});
app.addEventListener('keydown',e=>{if(e.target.matches('.builder-map')&&(e.key==='Enter'||e.key===' ')){e.preventDefault();e.target.click();}});
// Back/Forward and ui.go() redraw the page; a jump to an in-page anchor (#main) does not.
window.addEventListener('popstate',()=>{if(here()!==lastView)navigate();});
window.addEventListener('workspace-navigate',()=>setTimeout(navigate));
window.addEventListener('resize',()=>{const sidebar=app.querySelector('.sidebar');if(sidebar)sidebar.inert=matchMedia('(max-width:900px)').matches&&!drawer;});
window.addEventListener('keydown',event=>{if(event.key==='Escape'&&drawer&&!document.getElementById('workspace-dialog').open){drawer=false;render().then(()=>app.querySelector('.mobile-menu')?.focus());}});
const isLiveWorkspace=()=>!ui.isLocalDemo();
window.addEventListener('storage',e=>{if(!isLiveWorkspace()&&e.key==='deepsprout-ecosystem-demo-v1')render();});
let offerSignature='';setInterval(()=>{if(isLiveWorkspace())return;const signature=read().offers.map(o=>o.id+o.status).join('|');if(signature!==offerSignature){offerSignature=signature;if(['waitlist','bookings'].includes(currentContext?.route.page)||currentContext?.route.query.get('tab')==='waitlist')render();}},10000);
render();
