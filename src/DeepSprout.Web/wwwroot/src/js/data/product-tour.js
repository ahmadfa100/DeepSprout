/** Short per-Person orientation; journal event is the only completion authority. */
(()=>{
 if(window.DeepSproutTour||window.DeepSproutPersonal?.denied())return;
 const source=document.currentScript?.src||new URL('src/js/data/product-tour.js',location.href).href;
 const root=new URL('../../../',source),url=path=>new URL(path,root).href;
 const css=document.createElement('link');css.rel='stylesheet';css.href=new URL('product-tour.css',source);document.head.append(css);
 let account,index=0,origin;const dialog=document.createElement('dialog');dialog.id='product-tour';dialog.setAttribute('aria-labelledby','tour-title');document.body.append(dialog);
 const sections=[
  {title:'Home and your Recovery Plan',text:'Home points to a next action from your own records. Recovery Plan (Roadmap) holds your 28-day direction and detailed first week. Later adaptive scheduling is not connected yet.',links:[['Home','/'],['Recovery Plan','/member/recovery-plan']]},
  {title:'Activities: four kinds of practice',text:'Depth Practice, Listening & Recall, Visual Observation & Analysis and Reasoning & Digital Judgment are separate practices. Your personal offline commitment lives here too.',links:[['Activities','/member/activities']]},
  {title:'Digital Shield is a prototype',text:'The current demo shows chosen-site protection and usage-reminder settings. No extension is connected, so it cannot block sites, measure live browsing or control phone apps.',links:[['Digital Shield','/member/shield']]},
  {title:'Garden and Insights',text:'Garden celebrates eligible participation. Insights shows your Recovery, practices and routines with their sources.',links:[['Garden','garden'],['Insights','/member/insights']]},
  {title:'Explore opportunities when you want',text:'Explore shows Initiatives, sessions and Provider experiences. Registering, attending and completing are separate records. Your own registrations remain available after reload.',links:[['Explore','/member/explore']]}
 ];
 function paint(){const step=sections[index];dialog.replaceChildren();const count=document.createElement('p');count.textContent=`YOUR PRODUCT GUIDE · ${index+1} OF ${sections.length}`;const title=document.createElement('h2');title.id='tour-title';title.tabIndex=-1;title.textContent=step.title;const text=document.createElement('p');text.textContent=step.text;const links=document.createElement('nav');links.setAttribute('aria-label','Related pages');for(const[label,path]of step.links){const a=document.createElement('a');a.href=url(path);a.textContent=label;a.addEventListener('click',e=>{if(!finish('Skipped'))e.preventDefault();});links.append(a);}const error=document.createElement('p');error.id='tour-error';error.setAttribute('role','alert');const controls=document.createElement('div');controls.className='tour-controls';const button=(label,action)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.addEventListener('click',action);return b;};controls.append(button('Skip guide',()=>finish('Skipped')));if(index)controls.append(button('Back',()=>{index--;paint();}));controls.append(button(index===sections.length-1?'Finish guide':'Next',()=>{if(index===sections.length-1)finish('Completed');else{index++;paint();}}));dialog.append(count,title,text,links,error,controls);title.focus();}
 function finish(status){try{account.mutate({type:'tour.record',status});dialog.close();origin?.focus();return true;}catch(error){dialog.querySelector('#tour-error').textContent=error.message;return false;}}
 async function open(){try{account=await window.DeepSproutAccount.load();if(!account.plan())return;origin=document.activeElement;index=0;paint();if(!dialog.open)dialog.showModal();dialog.querySelector('h2').focus();}catch(error){window.DeepSproutPersonal.failure(error.message);}}
 dialog.addEventListener('cancel',e=>{e.preventDefault();finish('Skipped');});
 window.DeepSproutTour={open};
 window.DeepSproutAccount.load().then(a=>{account=a;const active=a.exportRecord().plan;if(active?.policyVersion===1&&!a.tour()&&['/','/member/starting-point'].includes(location.pathname))open();},()=>{});
})();
