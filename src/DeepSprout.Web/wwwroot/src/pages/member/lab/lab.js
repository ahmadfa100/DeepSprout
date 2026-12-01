/** Optional Lab assessments and preserved historical attempts. */
(()=>{
 if(window.DeepSproutPersonal?.denied()){try{window.DeepSproutPersonal.requireAccess();}catch{}return;}
 const Account=window.DeepSproutAccount,INSTRUMENTS=window.DeepSproutAssessments,$=id=>document.getElementById(id),esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),fmt=Account.format;
 const dialog=$('detail-dialog');const link=(url,label,quiet=false)=>`<a class="btn ${quiet?'btn-ghost':'btn-primary'}" href="${esc(url)}">${esc(label)}</a>`;
 const Lab=window.DeepSproutLab;
 const resultsUrl='../insights/insights.html#checkins';
 const player=(id,mode='')=>`assessment.html?test=${id}${mode}`;

 async function renderSavedLab(){
  const catalog=await Lab.request();
  $('lab-actions').innerHTML=link(resultsUrl,'Results in Insights',true)+link('../onboarding/starting-point.html?view=results','Starting Point',true);
  const box=$('ci-window');box.dataset.state='optional';
  box.innerHTML='<div><p class="eyebrow">Optional Lab</p><h2 id="ci-window-title">Explore a separate assessment</h2><p>Your private Lab records stay separate from your Recovery Plan. No weekly reassessment is scheduled.</p></div>';
  $('ci-timeline').innerHTML='<li class="ci-step"><b>Your choice</b><span>Take an available first assessment or a practice round.</span></li><li class="ci-step"><b>Saved history</b><span>Baselines, practice rounds and any historical official attempts keep their original versions.</span></li>';
  $('lab-grid').innerHTML=catalog.assessments.map(entry=>{
   const {assessment:id,instrument:published,baselineDraft,practiceDraft,latest}=entry;
   const instrument=INSTRUMENTS[id];
   const startLabel=draft=>draft?.canResume?'Resume questionnaire':draft?'Review unfinished attempt':'Take optional assessment';
   const result=latest?Lab.summary(latest).map(row=>`${esc(row.label)} · <strong>${esc(row.value)}</strong>`).join('<br>'):'Result unknown';
   const baseline=(published&&entry.baselineAvailable)||baselineDraft ? link(player(id),startLabel(baselineDraft)) : '';
   const practice=published||practiceDraft ? link(player(id,'&mode=practice'),practiceDraft?startLabel(practiceDraft):'Practice round',true) : '';
   return `<article class="card lab-card" data-assessment="${id}"><div class="card-head"><span class="badge-icon ${instrument.tone}"><svg><use href="#${instrument.icon}"/></svg></span><div><h3>${esc(instrument.title)}</h3><p class="lab-kind">${esc(instrument.kind)}</p></div></div><div class="lab-meta"><span class="evidence">${esc(latest ? Lab.evidence(latest) : instrument.kind)}</span><span class="pill neutral">~${instrument.minutes} min</span></div><div class="lab-result"><p>${result||'Result details unavailable'}</p>${latest?`<p class="card-note">${esc(Lab.kind(latest))} · ${esc(fmt.date(new Date(latest.finishedAtUtc||latest.startedAtUtc),{year:true}))}</p>`:''}${published?'':'<p class="card-note">A supported published version is unavailable for saved attempts.</p>'}</div><div class="lab-card-actions">${baseline}${practice}${published?'':link(player(id,'&mode=demo'),'Try demo preview',true)}<button type="button" class="btn btn-quiet" data-history="${id}">Attempt history</button></div></article>`;
  }).join('');
  $('lab-grid').querySelectorAll('[data-history]').forEach(button=>button.addEventListener('click',()=>showSavedHistory(button.dataset.history)));
 }

 function showSavedHistory(id){
  const body=$('detail-body');
  $('detail-title').textContent=INSTRUMENTS[id].title+' · attempt history';
  $('detail-eyebrow').textContent='Private Lab records';
  body.textContent='Loading saved attempts…';
  dialog.showModal();
  const load=async(offset=0)=>{
   try {
    const history=await Lab.request(`/attempts?assessment=${id}&offset=${offset}`);
    const rows=history.attempts.map(a=>`<article class="lab-attempt" data-attempt-id="${esc(a.id)}"><h3>${esc(Lab.status(a))} · ${esc(Lab.kind(a))}</h3><p><time datetime="${esc(a.startedAtUtc)}">${esc(new Date(a.startedAtUtc).toLocaleString())}</time>${a.windowKey?` · Window ${esc(a.windowKey)}`:''}${a.isLate?' · Late':''}</p><p>${esc(Lab.version(a))} · ${esc(a.instrument.publicationStatus)}</p>${Lab.summary(a).map(row=>`<p>${esc(row.label)} · ${esc(row.value)}</p>`).join('')}${a.score||a.primaryScore!=null?link(player(id,`&attempt=${a.id}`),'Open saved result',true):''}</article>`).join('');
    if(offset===0) body.innerHTML=rows||'<p>No saved attempts yet. Your result is unknown.</p>';
    else body.insertAdjacentHTML('beforeend',rows);
    if(history.hasMore){
     const more=document.createElement('button');more.className='btn btn-ghost';more.textContent='Load earlier attempts';
     more.addEventListener('click',()=>{more.remove();load(offset+history.attempts.length);});body.append(more);
    }
   }catch(error){const notice=document.createElement('p');notice.setAttribute('role','alert');notice.textContent=error.message;if(!offset)body.replaceChildren(notice);else body.append(notice);}
  };
  load();
 }

 (Lab.isLive() ? renderSavedLab() : Account.load().then(account=>{
  if(Lab.isLive(account))return renderSavedLab();
  const due=account.checkInWindow(),instruments=account.checkIns(),next=instruments.find(i=>account.checkInMode(i.id).mode==='official');
  $('lab-actions').innerHTML='<span class="pill neutral">Browser demo</span>'+(next?link(`assessment.html?test=${next.id}`,`Optional: ${next.title}`):'<span class="pill neutral">No reassessment scheduled</span>')+link(resultsUrl,'Results in Insights',true);
  const box=$('ci-window');box.dataset.state=due.state;const title=(label,heading)=>`<p class="eyebrow">${esc(label)}</p><h2 id="ci-window-title">${esc(heading)}</h2>`;
  if(due.state==='optional')box.innerHTML=`<div>${title('Optional Lab','Explore a separate assessment')}<p>These tasks are optional. They do not determine your Journey Level or block your Recovery Plan. No weekly reassessment is scheduled.</p></div>${next?link(`assessment.html?test=${next.id}`,'Try '+next.title):''}`;
  const timeline=$('ci-timeline');
  timeline.innerHTML='<li class="ci-step"><b>Your choice</b><span>Take any available first official assessment, or use a practice round. Results stay separate from your setup answers and Journey Level.</span></li><li class="ci-step"><b>History</b><span>Previous baseline and reassessment attempts remain available below. No future official schedule is assumed.</span></li>';
  $('lab-grid').innerHTML=instruments.map(entry=>{
   const allowed=account.checkInMode(entry.id),instrument=INSTRUMENTS[entry.id],history=account.assessmentHistory(entry.id),latest=entry.latest;
   const result=latest?`<p>Latest valid result: <strong>${esc(latest.score)}${entry.scaleCompatible?esc(entry.scale.unit):''}</strong> · ${esc(fmt.date(latest.on,{year:true}))}</p>`:'<p>Not validly measured yet.</p>';
   const comparison=entry.comparison?`<p>Compatible comparison: ${esc(entry.comparison.from.score)} → ${esc(entry.comparison.to.score)}${esc(entry.scale.unit)}. Repetition can improve performance through practice alone.</p>`:`<p class="card-note">${esc(entry.comparisonReason)}</p>`;
   return `<article class="card lab-card" data-assessment="${esc(entry.id)}"><div class="card-head"><span class="badge-icon ${instrument.tone}"><svg><use href="#${instrument.icon}"/></svg></span><div><h3>${esc(entry.title)}</h3><p class="lab-kind">${esc(entry.kind)}</p></div></div><div class="lab-meta"><span class="evidence">${esc(entry.provenance.label)}</span><span class="pill neutral">~${entry.minutes} min</span></div><div class="lab-result">${result}${comparison}</div><div class="lab-card-actions">${allowed.mode==='official'?link(`assessment.html?test=${entry.id}`,history.some(a=>a.status==='Invalid')?'Retry optional assessment':'Take optional assessment'):''}${link(`assessment.html?test=${entry.id}&mode=practice`,'Practice round',true)}<button type="button" class="btn btn-quiet" data-history="${esc(entry.id)}">Attempt history (${history.length})</button></div></article>`;
  }).join('');
  document.querySelectorAll('[data-history]').forEach(button=>button.addEventListener('click',()=>{
   const id=button.dataset.history,history=account.assessmentHistory(id);$('detail-title').textContent=account.definition(id).title+' · original attempts';$('detail-eyebrow').textContent='Official history and unfinished runs';
   $('detail-body').innerHTML=history.length?history.map(a=>`<article class="lab-attempt" data-attempt-id="${esc(a.id)}"><h3>${esc(a.status||'Legacy record')} · ${esc(a.kind||'Legacy official')}</h3><p>${esc(a.id)} · ${esc(a.personId||'Original seeded story')}<br>${esc(a.startedAt||a.on||'Original date unavailable')} → ${esc(a.completedAt||a.endedAt||'Unfinished')}</p><p>Instrument: ${esc(a.version||'Not recorded')} · protocol: ${esc(a.protocolVersion||'Not recorded')} · scoring: ${esc(a.scoringVersion||'Not recorded')}<br>Variant: ${esc(a.variant||'Not recorded')} · difficulty: ${esc(a.difficulty||'Not recorded')} · conditions: ${esc(a.conditions||'Not recorded')}<br>Recorded context: ${esc(a.measurementContext?JSON.stringify(a.measurementContext):'Not recorded')}</p>${a.measurementContext?.presentation==='demo-scenario'||a.details?.some(d=>d.value==='Synthetic presentation scenario')?'<p><strong>Demo scenario · synthetic result created by the presentation builder.</strong></p>':''}<p>${esc(a.validity?.reason||a.reason||'Historical result; unrecorded protocol details are not inferred.')}</p>${a.valid===true?`<p>Result: ${esc(a.score)}</p>`:''}</article>`).join(''):'<p>No attempts yet. An unknown result is not zero.</p>';dialog.showModal();
  }));
  if(Account.devMode()){
   const dev=$('personal-lab-controls'),clock=account.personalClock();dev.hidden=false;
   $('personal-lab-source').textContent=`${clock.source} · ${clock.at} · ${clock.timezone}. Original seed as-of: ${clock.seedAsOf||'none'}. Operational Provider/Institution clocks are separate.`;
   dev.querySelector('[name=day]').value=account.todayKey;
   dev.querySelector('#personal-clock-form').addEventListener('submit',e=>{e.preventDefault();try{account.setDemoClock(new FormData(e.target).get('day')+'T12:00:00+03:00');location.reload();}catch(error){$('lab-demo-error').textContent=error.message;}});
  }
 })).catch(error=>{$('ci-window').textContent='Your Lab record could not load. '+error.message;});
 dialog.querySelectorAll('[data-close-dialog]').forEach(b=>b.addEventListener('click',()=>dialog.close()));dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
})();
