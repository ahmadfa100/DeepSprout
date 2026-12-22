(() => {
  const SITE = {'instagram.com':'Instagram','youtube.com':'YouTube','tiktok.com':'TikTok','facebook.com':'Facebook','x.com':'X',
    'reddit.com':'Reddit','snapchat.com':'Snapchat','netflix.com':'Netflix','twitch.tv':'Twitch','pinterest.com':'Pinterest'};
  const duration = (value, precise = false) => {
    if (value > 0 && value < 1 && !precise) return '<1s';
    const hours = Math.floor(value/3600), minutes = Math.floor(value/60)%60;
    const seconds = precise ? Number((value%60).toFixed(6)) : Math.floor(value%60);
    return [hours && `${hours}h`, minutes && `${minutes}m`, seconds && `${seconds}s`].filter(Boolean).join(' ') || '0s';
  };
  /** Headline figures: "9h 48m" from an hour up, otherwise the full duration ("3m 46s"). */
  const clock = value => value >= 3600
    ? `${Math.floor(value/3600)}h ${String(Math.floor(value/60)%60).padStart(2,'0')}m`
    : duration(value);
  const weekday = new Intl.DateTimeFormat('en-US',{weekday:'long'});
  const shortDate = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric'});
  const span = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric'});
  const byId = id => document.getElementById(id);

  function mount({esc,icon,href}) {
    let displayKey;

    function render(usage) {
      const {calendar,available,totalSeconds,averageDailySeconds,siteBreakdown} = usage;
      const key = JSON.stringify([calendar.map(day=>[day.day,day.totalSeconds]),siteBreakdown]);
      if (displayKey===key) return;
      displayKey = key;
      byId('usage-range').textContent = span.formatRange(calendar[0].date,calendar.at(-1).date);

      const stat = (id,name,value,symbol,note='') => `<div class="du-stat">
        <span class="ins-tile">${icon(symbol)}</span>
        <div><h3>${name}</h3><strong id="${id}">${esc(value)}</strong>${note?`<p>${esc(note)}</p>`:''}</div>
      </div>`;
      const summary = byId('usage-summary');
      summary.innerHTML = `<div class="du-summary">
        ${stat('usage-total','Total time',available?clock(totalSeconds):'No data','i-laptop',
          available?'Time recorded on tracked websites only.':'No browser usage data available.')}
        ${stat('usage-average','Daily average',available?clock(averageDailySeconds):'No data','i-clock',available?'Per day with recorded data.':'')}
      </div>`;
      summary.setAttribute('aria-busy','false');

      const days = calendar.slice(-3);
      const peak = Math.max(1,...days.map(day=>day.totalSeconds||0));
      byId('usage-days').innerHTML = `<ol class="du-days" aria-label="Recorded time on each of the last 3 days">${days.map(day => {
        const state = day.totalSeconds===null ? 'missing' : 'recorded';
        const value = state==='missing' ? 'No data' : clock(day.totalSeconds);
        return `<li class="du-day" data-state="${state}" aria-label="${esc(`${weekday.format(day.date)} ${shortDate.format(day.date)}: ${value}`)}">
          <div class="du-day-plot" aria-hidden="true"><strong>${esc(value)}</strong><i style="--h:${(day.totalSeconds||0)/peak*100}%"></i></div>
          <div class="du-day-label" aria-hidden="true"><strong>${esc(weekday.format(day.date))}</strong><span>${esc(shortDate.format(day.date))}</span></div>
        </li>`;
      }).join('')}</ol>`;

      const top = siteBreakdown.filter(row=>row.seconds>0).slice(0,3);
      byId('usage-sites').innerHTML = top.length ? `<ul class="ins-list du-sites">${top.map(({site,seconds,share}) => `<li class="ins-row">
          <span class="ins-tile"><img src="${href(`assets/shield/apps/${encodeURIComponent(site.split('.')[0])}.svg`)}" alt="" width="30" height="30"></span>
          <span title="${esc(site)}">${esc(SITE[site]||site)}</span>
          <span class="du-share" role="img" aria-label="${esc(`${Math.round(share*100)}% of recorded time`)}"><i style="--share:${share*100}%"></i></span>
          <strong>${esc(clock(seconds))}</strong>
        </li>`).join('')}</ul>`
        : '<p class="ins-empty">Website totals appear when observations are available.</p>';
    }

    return {render};
  }

  window.DeepSproutDigitalUsage = {mount,duration};
})();
