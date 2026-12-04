(() => {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 43200, 86400];
  const axis = days => {
    const peak = Math.max(120, ...days.map(day => day.totalSeconds || 0));
    const step = steps.find(value => value >= peak / 4) || Math.ceil(peak / 14400) * 3600;
    const count = Math.ceil(peak / step);
    return { top:count * step, ticks:Array.from({length:count+1}, (_, i) => (count-i)*step) };
  };
  const duration = (value, precise = false) => {
    if (value > 0 && value < 1 && !precise) return '<1s';
    const hours = Math.floor(value/3600), minutes = Math.floor(value/60)%60;
    const seconds = precise ? Number((value%60).toFixed(6)) : Math.floor(value%60);
    return [hours && `${hours}h`, minutes && `${minutes}m`, seconds && `${seconds}s`].filter(Boolean).join(' ') || '0s';
  };
  const fullDate = new Intl.DateTimeFormat(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'});
  const shortDate = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'});
  const weekday = new Intl.DateTimeFormat(undefined,{weekday:'short'});
  const time = (at, timeZone) => new Date(at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short',timeZone});
  const stateOf = day => day.totalSeconds===null ? 'missing' : day.totalSeconds===0 ? 'zero' : 'recorded';
  const reading = day => ({missing:'No data',zero:'Zero recorded usage',recorded:`${duration(day.totalSeconds,true)} recorded`})[stateOf(day)];
  const byId = id => document.getElementById(id);

  function mount({esc,icon,href}) {
    const body = byId('usage-body');
    let activeDay = null;
    let detailsOpen = false;
    let displayKey;
    let reminderScope;

    function renderTracking(live) {
      const state = {
        'Checking':'Checking extension connection…',
        'Unsupported Browser':'Tracking is unavailable in this browser.',
        'Not Detected':'Extension not detected in this browser.',
        'Installed but Not Connected':'Extension installed. Connect it in Digital Shield.',
        'Pairing Needed':'Reconnect the extension in Digital Shield.',
        'Disconnected':'Extension connection interrupted. Saved observations are still available.',
        'Sync Pending':'The extension connected. Some observations are waiting to sync.',
        'Rule or Permission Failure':'The extension reported a permission or protection error. Check Digital Shield.'
      }[live?.state] || (live?.connected?'Extension connected.':'Extension connection unverified.');
      const text = live?.duplicate ? 'Multiple extension copies detected. Check Digital Shield.' : state;
      const output = byId('usage-tracking');
      if (output.textContent!==text) output.textContent=text;
      const stateLabel = live?.duplicate?'Check extension':live?.state==='Checking'?'Checking connection…':
        live?.state==='Sync Pending'?'Sync pending':live?.state==='Rule or Permission Failure'?'Check site access':
          live?.connected?'Connected':'Tracking unavailable';
      const connection = byId('usage-connection');
      if (connection.textContent!==stateLabel) connection.textContent=stateLabel;
      const reminder = byId('usage-reminder-note');
      if (reminder) {
        const verified = live?.connected&&!live.duplicate&&live.state!=='Sync Pending';
        const note = reminderScope?`${verified?'Current':'Last synced'} daily setting across ${reminderScope}`:
          verified?'Current daily setting':'No enabled reminder in saved settings';
        if (reminder.textContent!==note) reminder.textContent=note;
      }
    }

    function render(usage) {
      const {calendar,available,observedDays,totalSeconds,siteBreakdown,thresholdSeconds,configuredSites} = usage;
      const length = calendar.length;
      const key = JSON.stringify([calendar,siteBreakdown,thresholdSeconds,configuredSites]);
      const coverage = calendar.reduce((total,day)=>total+day.coverageSeconds,0);
      byId('usage-observations').textContent = `Last successful sync ${usage.lastSync?time(usage.lastSync):'unavailable'}. Last observation in this period ${usage.lastObservation?time(usage.lastObservation):'unavailable'}.${coverage?` At least ${duration(coverage)} of eligible monitored browser time in this period.`:''}`;
      if (displayKey===key) return;
      displayKey = key;
      reminderScope = thresholdSeconds===null?null:configuredSites.join(', ');
      const restoreChartFocus = body.contains(document.activeElement) && document.activeElement.matches('[data-usage-day]');
      const measuredSites = siteBreakdown.map(({site,seconds,share}) => `<li>
        <img src="${href(`assets/shield/apps/${encodeURIComponent(site.split('.')[0])}.svg`)}" alt="" width="32" height="32">
        <span>${esc(site)}</span><strong>${seconds===null?'No data':esc(duration(seconds))}</strong>
        <span class="du-share" aria-hidden="true">${seconds!==null?`<i style="--share:${share*100}%"></i>`:''}</span>
      </li>`).join('');
      const metric = (name, value, note, id, symbol) => `<div class="du-metric">
        <span class="du-icon">${icon(symbol)}</span><div><h3>${name}</h3><strong id="${id}">${esc(value)}</strong><p id="${id}-note">${esc(note)}</p></div>
      </div>`;
      if (!calendar.some(day=>day.day===activeDay)) {
        activeDay = calendar.findLast(day=>day.totalSeconds!==null)?.day || calendar.at(-1).day;
        detailsOpen = false;
      }
      const {top,ticks} = axis(calendar);
      const visibleReminder = calendar.some(day=>day.thresholdSeconds!==null&&day.thresholdSeconds<=top);
      const outside = [...new Set(calendar.map(day=>day.thresholdSeconds).filter(seconds=>seconds>top))];
      const bars = calendar.map((day,index) => {
        const height = (day.totalSeconds||0)/top*100;
        const reference = day.thresholdSeconds!==null&&day.thresholdSeconds<=top;
        const label = `${fullDate.format(day.date)} — ${reading(day)}`;
        const labelStep = Math.ceil(length/5);
        return `<div class="du-column" data-label-wide="${length<28||(index%2===0&&index<length-2)||index===length-1}" data-label-narrow="${(index%labelStep===0&&index<length-1-labelStep/2)||index===length-1}">
          <button type="button" class="du-day" data-usage-day="${day.day}" data-state="${stateOf(day)}"
            aria-label="${esc(label)}" aria-controls="usage-day-details" tabindex="${day.day===activeDay?0:-1}">
            ${reference?`<i class="du-reference" style="--threshold:${day.thresholdSeconds/top*100}%" aria-hidden="true"></i>`:''}
            <i class="du-bar" style="--height:${height}%" aria-hidden="true"></i>
          </button>
          <span class="du-date" aria-hidden="true"><span>${esc(weekday.format(day.date))}</span>${esc(shortDate.format(day.date))}</span>
        </div>`;
      }).join('');
      body.innerHTML = `<div class="du-metrics">
        ${metric('Total recorded time',available?duration(totalSeconds):'No data','On selected websites','usage-total','i-clock')}
        ${metric('Tracking coverage',`${observedDays} / ${length} days`,available?'Partial browser observations':'No observed days','usage-coverage','i-calendar')}
        ${metric('Shared reminder',thresholdSeconds===null?'Not configured':duration(thresholdSeconds),'','usage-reminder','i-bell')}
      </div>
      <div class="du-panels">
        <section class="du-panel du-chart" aria-labelledby="usage-chart-title">
          <h3 id="usage-chart-title">Daily website usage</h3>
          <p>Recorded time from ${esc(shortDate.format(calendar[0].date))} to ${esc(shortDate.format(calendar.at(-1).date))}.</p>
          ${available?'':'<p class="du-empty" role="status">No browser usage data available.</p>'}
          <div class="du-plot" role="group" aria-label="Daily recorded duration in seconds, minutes or hours. Use Left and Right arrows to review dates.">
            <div class="du-axis" aria-hidden="true">${ticks.map(tick=>`<span>${tick===0?'0':esc(duration(tick))}</span>`).join('')}</div>
            <div class="du-grid" style="--days:${length};--ticks:${ticks.length-1}">${bars}</div>
          </div>
          <ul class="du-legend">
            <li><i class="du-key-usage"></i>Recorded usage</li><li><i class="du-key-zero"></i>Recorded zero</li><li><i class="du-key-missing"></i>No data</li>
            ${visibleReminder?'<li><i class="du-key-reminder"></i>Historical reminder</li>':''}
          </ul>
          ${outside.length?`<p class="du-chart-note">Historical ${outside.length===1?'reminder':'reminders'} above this scale ${esc(outside.sort((a,b)=>a-b).map(seconds=>duration(seconds)).join(', '))}.</p>`:''}
          <label class="du-day-picker">Review a day<select id="usage-day-picker">${calendar.map(day=>`<option value="${day.day}">${esc(`${shortDate.format(day.date)} · ${reading(day)}`)}</option>`).join('')}</select></label>
          <div id="usage-day-details" class="du-day-details" aria-live="polite" hidden></div>
        </section>
        <section class="du-panel du-sites" aria-labelledby="usage-sites-title">
          <h3 id="usage-sites-title">Time by website</h3><p>Share of total recorded time over ${length} days.</p>
          ${measuredSites?`<ul>${measuredSites}</ul>`:'<p class="du-empty">Website totals appear when observations are available.</p>'}
        </section>
      </div>
      <p class="du-trend" aria-live="polite">${available?`<strong>${esc(duration(usage.averageDailySeconds))}</strong> per observed browser day. `:''}${esc(usage.comparisonReason)}</p>`;
      body.setAttribute('aria-busy','false');
      bindDays(calendar,restoreChartFocus);
    }

    function bindDays(days,restoreFocus) {
      const buttons = [...body.querySelectorAll('[data-usage-day]')];
      const picker = byId('usage-day-picker');
      const details = byId('usage-day-details');
      const select = index => {
        const day = days[index], button = buttons[index];
        if (detailsOpen && day.day===activeDay && !details.hidden) return;
        buttons.find(item=>item.tabIndex===0).tabIndex=-1;
        button.tabIndex=0;
        activeDay=day.day;
        picker.value=activeDay;
        detailsOpen=true;
        const sites = new Set([...Object.keys(day.seconds),...day.coveredSites,...day.configurations.flatMap(config=>config.domains)]);
        const siteRows = [...sites].map(site=>`<li>${esc(site)} <strong>${day.seconds[site]>0||day.coveredSites.includes(site)?esc(duration(day.seconds[site]||0,true)):'No data'}</strong></li>`).join('');
        const configs = day.configurations.map(config=>`<li>${esc(config.enabled?duration(config.thresholdSeconds):'Disabled')} · ${esc(config.domains.join(', '))}<small>Effective ${config.at?esc(time(config.at,config.timezone)):'time unavailable'} · ${esc(config.timezone)}</small></li>`).join('');
        const eventText = {Shown:'Reminder shown',Acknowledged:'Continued after reminder',Returned:'Returned to DeepSprout',DisplayFailed:'Reminder display failed'};
        const gaps = new Map();
        for (const record of day.records) for (const [reason,count] of Object.entries(record.gapReasons||{})) gaps.set(reason,(gaps.get(reason)||0)+count);
        details.innerHTML = `<h4>${esc(fullDate.format(day.date))}</h4>
          <dl><div><dt>Recorded usage</dt><dd>${day.totalSeconds===null?'No data':day.totalSeconds===0?'Zero recorded usage':esc(duration(day.totalSeconds,true))}</dd></div>
          <div><dt>Tracking coverage</dt><dd>${day.coverageSeconds?`Partial · ${esc(duration(day.coverageSeconds))} observed`:'No reliable observations'}</dd></div>
          <div><dt>Reminder status</dt><dd>${day.reminderStatus}</dd></div></dl>
          ${siteRows?`<ul aria-label="Usage by website">${siteRows}</ul>`:''}
          ${configs?`<h5>${day.configurations.length>1?'Reminder configurations':'Reminder configuration'}</h5><ul>${configs}</ul>`:''}
          ${day.unrecordedConfig?'<p>Some historical reminder settings are unavailable.</p>':''}
          ${day.event?`<p>${eventText[day.event.state]||'Reminder recorded'} · ${esc(time(day.event.at))}</p>`:''}
          ${gaps.size?`<p>Excluded or uncertain samples · ${[...gaps].map(([reason,count])=>`${esc(reason)} (${esc(count)})`).join(', ')}</p>`:''}`;
        details.hidden=false;
      };
      const hide = () => { details.hidden=true; detailsOpen=false; };
      picker.value=activeDay;
      picker.addEventListener('change',()=>select(picker.selectedIndex));
      buttons.forEach((button,index)=>{
        button.addEventListener('pointerenter',event=>{ if(event.pointerType==='mouse')select(index); });
        button.addEventListener('focus',()=>select(index));
        button.addEventListener('click',()=>select(index));
        button.addEventListener('keydown',event=>{
          if(event.key==='Escape'){hide();return;}
          const target={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:buttons.length-1}[event.key];
          if(target===undefined)return;
          event.preventDefault();
          buttons[target]?.focus();
        });
      });
      const index=days.findIndex(day=>day.day===activeDay);
      if (detailsOpen) select(index);
      if (restoreFocus) buttons[index].focus({preventScroll:true});
    }

    return {render,renderTracking};
  }

  window.DeepSproutDigitalUsage = {mount,duration};
})();
