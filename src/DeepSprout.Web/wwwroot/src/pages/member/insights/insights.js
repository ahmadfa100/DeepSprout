/**
 * Insights.
 *
 * Three tabs: Plan & Practice, Digital Usage and Offline Life.
 * Plan and practice figures use the saved Insights endpoint; weekly history, practice
 * history and routine check-ins come from the saved records the account model already reads.
 * Browser usage keeps its own evidence source.
 */
(() => {
  if (window.DeepSproutPersonal?.denied()) { try { window.DeepSproutPersonal.requireAccess(); } catch {} return; }
  const Account = window.DeepSproutAccount;
  const root = document.body.dataset.root || '../../../../';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const icon = name => `<svg aria-hidden="true"><use href="#${name}"/></svg>`;
  const arrow = '<svg class="ins-go" aria-hidden="true"><use href="#i-arrow"/></svg>';
  const plural = (count, one, many = `${one}s`) => (count === 1 ? one : many);
  const href = path => `${root}${path}`;

  const TYPE_ICONS = { depth: 'i-sprout', listening: 'i-headphones', 'visual-observation': 'i-eye', 'digital-judgment': 'i-scale' };
  const shortMonth = new Intl.DateTimeFormat('en-US', { month: 'short' });
  const monthYear = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
  const fullDate = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  /** "Dec 14 – 20", or "Nov 30 – Dec 6" across a month boundary. */
  const weekRange = (from, to) => from.getMonth() === to.getMonth()
    ? `${shortMonth.format(from)} ${from.getDate()} – ${to.getDate()}`
    : `${shortMonth.format(from)} ${from.getDate()} – ${shortMonth.format(to)} ${to.getDate()}`;
  const dateTile = date => `<span class="ins-date"><small>${shortMonth.format(date)}</small><strong>${date.getDate()}</strong></span>`;
  const link = (label, url) => `<a class="ins-link" href="${url}">${esc(label)}${icon('i-arrow')}</a>`;
  const segments = (done, total, attributes = 'aria-hidden="true"') =>
    `<span class="ins-segments" ${attributes}>${Array.from({ length: total }, (_, index) => `<i${index < done ? ' class="is-on"' : ''}></i>`).join('')}</span>`;
  const empty = (message, action = '') => `<div class="ins-empty"><p>${message}</p>${action}</div>`;
  const routineIcon = title => /walk|run|hike|outdoor|garden|bike|cycle/i.test(title || '') ? 'i-mountain'
    : /read|book|paper|journal|write/i.test(title || '') ? 'i-book' : 'i-sprout';

  let account, insights, verificationObservations, todayKey, shownMonth;
  let period = 7;

  /* ----------------------------------------------------------------- tabs */

  const tabList = document.querySelector('.ins-header [role="tablist"]');
  const tabs = [...tabList.querySelectorAll('[role="tab"]')];
  // Older links named sections of the single-page layout.
  const LEGACY_HASHES = { '#glance': '#practice', '#adherence': '#practice', '#training': '#practice', '#next': '#practice',
    '#beyond': '#offline', '#coach-programs': '#offline', '#provider-experiences': '#offline' };
  const tabFor = hash => tabs.find(tab => tab.hash === (LEGACY_HASHES[hash] || hash));

  const showTab = (tab, { updateUrl = false, focus = false } = {}) => {
    if (updateUrl && tab.hash !== location.hash) history.pushState(null, '', tab.hash);
    for (const item of tabs) {
      const selected = item === tab;
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
      $(item.getAttribute('aria-controls')).hidden = !selected;
    }
    if (focus) tab.focus({ preventScroll: true });
  };
  const showLinkedTab = () => showTab(tabFor(location.hash) || tabs[0]);

  tabList.addEventListener('click', event => {
    const tab = event.target.closest('[role="tab"]');
    if (!tab || event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    showTab(tab, { updateUrl: true });
  });
  tabList.addEventListener('keydown', event => {
    const index = tabs.indexOf(event.target);
    if (index < 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
      Home: 0, End: tabs.length - 1, ' ': index }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    showTab(tabs[next], { updateUrl: true, focus: true });
  });
  showLinkedTab();
  window.addEventListener('popstate', showLinkedTab);
  window.addEventListener('hashchange', showLinkedTab);
  if (tabFor(location.hash)) window.addEventListener('load', () => window.scrollTo({ top: 0, behavior: 'instant' }), { once: true });

  /* ------------------------------------------------------- weekly progress */

  /** Earlier detailed weeks, newest first, from the saved cycle evidence. */
  const previousWeeks = () => {
    const server = insights && account.serverRecovery();
    if (!server) return [];
    const before = insights.current ? insights.current.week.startsOn : insights.today;
    const cycles = [server, ...(server.history || []).map(cycle => ({ startsOn: cycle.startsOn, reviewWeeks: cycle.cycleReview?.evidence.weeks }))];
    const weeks = new Map();
    for (const cycle of cycles) {
      if (!cycle.startsOn) continue;
      for (const week of cycle.reviewWeeks || []) {
        if (!week.detailed || week.dueOn >= before || weeks.has(week.dueOn)) continue;
        weeks.set(week.dueOn, { from: Account.addDays(Account.parse(cycle.startsOn), (week.week - 1) * 7), to: Account.parse(week.dueOn),
          due: week.evidence.due, completed: week.evidence.completed });
      }
    }
    return [...weeks].sort(([a], [b]) => b.localeCompare(a)).slice(0, 3).map(([, week]) => week);
  };

  const renderWeek = () => {
    const current = insights?.current;
    const plan = insights ? current : account.plan();
    if (!plan) {
      const preview = insights && account.serverRecovery()?.canEdit;
      $('week-body').innerHTML = empty(`${insights ? 'No data for a current cycle' : 'No active Recovery Plan yet'}. Your week appears here once your plan is active.`,
        link(preview ? 'Open plan preview' : 'Continue setup', href(preview ? 'member/starting-point' : 'member/onboarding')));
      $('weeks-history').innerHTML = '';
      return;
    }
    let from, to, adherence;
    if (insights) {
      from = Account.parse(current.week.startsOn);
      to = Account.parse(current.week.endsOn);
      adherence = current.week.adherence;
    } else {
      const days = account.schedule();
      from = days[0].date;
      to = days[6].date;
      adherence = account.adherence();
    }
    const final = current && ['Ended', 'Reviewed'].includes(current.cycle.status);
    $('week-body').innerHTML = `<div class="wk-now">
      <span class="ins-tile">${icon('i-sprout')}</span>
      <div class="wk-figure">
        <strong id="week-progress-value">${adherence.due ? `${adherence.completed} of ${adherence.due}` : 'None due'}</strong>
        <p>${adherence.due ? `due ${plural(adherence.due, 'practice')} completed` : `No practice has been due yet ${final ? 'in the final week' : 'this week'}`}</p>
        <small>${weekRange(from, to)}${final ? ' · final week' : ' · a practice counts once its day arrives'}</small>
      </div>
      ${adherence.due ? segments(adherence.completed, adherence.due,
        `role="progressbar" aria-label="Eligible due practices completed" aria-valuemin="0" aria-valuemax="${adherence.due}" aria-valuenow="${adherence.completed}"`) : '<span></span>'}
    </div>`;
    const weeks = previousWeeks();
    $('weeks-history').innerHTML = `<div class="wk-history">
      ${weeks.length ? `<h3>Previous weeks</h3><ul class="ins-list">${weeks.map(week => `<li class="ins-row">
        <span>${weekRange(week.from, week.to)}</span>
        ${week.due ? segments(week.completed, week.due, `role="img" aria-label="${week.completed} of ${week.due} due practices completed"`) : '<span class="ins-empty">No practices due</span>'}
        <strong>${week.due ? `${week.completed}/${week.due}` : '—'}</strong>
      </li>`).join('')}</ul>` : ''}
      ${link('View weekly history', href('member/recovery-plan#history'))}
    </div>`;
  };

  /* ------------------------------------------------------- practice levels */

  const renderLevels = () => {
    const types = insights
      ? insights.practices.map(item => ({ id: item.activityType, title: account.activityType(item.activityType)?.title || item.activityType,
        level: item.progress?.level, maxLevel: insights.maxLevel }))
      : account.training().map(type => ({ id: type.id, title: type.title, level: type.level, maxLevel: type.maxLevel }));
    if (!types.some(type => type.level)) {
      $('levels-body').innerHTML = empty(`${insights ? 'No practice data yet' : 'Levels start with your plan'}. Each practice type starts at Level 1 when your plan is activated.`);
      return;
    }
    $('levels-body').innerHTML = `<ul class="ins-list lv">${types.map(type => `<li>
      <a class="ins-row" href="${href('member/activities#training-types')}" data-practice-level="${esc(type.id)}">
        <span class="ins-tile">${icon(TYPE_ICONS[type.id] || 'i-book')}</span>
        <span class="ins-row-copy"><strong>${esc(type.title)}</strong><span>${type.level ? `Level ${type.level} of ${type.maxLevel}` : 'Not started'}</span></span>
        ${segments(type.level || 0, type.maxLevel)}
        ${arrow}
      </a></li>`).join('')}</ul>`;
  };

  /* ------------------------------------------------------ recent practices */

  const renderRecent = () => {
    const rows = account.practiceHistory().filter(row => row.valid && !row.legacy).slice(0, 3);
    if (!rows.length) {
      $('recent-body').innerHTML = empty('No practices recorded yet.', link('Browse practices', href('member/activities#training-types')));
      return;
    }
    $('recent-body').innerHTML = `<ul class="ins-list rp">${rows.map(row => {
      const typeTitle = account.activityType(row.activityType)?.title || 'Practice';
      const score = Number.isInteger(row.correctCount) && row.questionCount ? `${row.correctCount}/${row.questionCount} correct` : row.outcome || 'Completed';
      return `<li><a class="ins-row" href="${href('member/activities#history')}" data-practice="${esc(row.activityType)}">
        ${dateTile(Account.parse(row.on))}
        <span class="ins-tile">${icon(TYPE_ICONS[row.activityType] || 'i-book')}</span>
        <span class="ins-row-copy"><strong>${esc(typeTitle)}</strong>${row.title && row.title !== typeTitle ? `<span>${esc(row.title)}</span>` : ''}</span>
        <span class="rp-score">${esc(score)}</span>
        ${arrow}
      </a></li>`;
    }).join('')}</ul>${link('See all practice history', href('member/activities#history'))}`;
  };

  /* --------------------------------------------------------- digital usage */

  const { mount, duration } = window.DeepSproutDigitalUsage;
  const digitalUsage = mount({ esc, icon, href });

  const renderUsage = () => {
    const usage = account.browserUsage(period);
    digitalUsage.render(usage);
    if (verificationObservations) renderShieldEvidence(usage);
  };
  $('usage-period').value = String(period);
  $('usage-period').addEventListener('change', event => {
    period = Number(event.target.value);
    if (account) renderUsage();
  });

  const renderPhone = () => {
    const phone = account.phoneScreenTime();
    const box = $('phone-box');
    box.hidden = !phone;
    if (phone) box.innerHTML = `<span class="ins-tile">${icon('i-phone')}</span><p><strong>Phone screen time · ${esc(Account.format.duration(phone.minutesPerDay))} / day</strong>
      Self-reported on ${esc(Account.format.date(phone.on, { year: true }))}. It is never added to the browser figures.</p>`;
  };

  function renderShieldEvidence({ from, to }) {
    const observations = verificationObservations.filter(row => row.localDate >= from && row.localDate <= to);
    $('shield-sql-evidence').hidden = false;
    $('shield-sql-empty').hidden = observations.length > 0;
    $('shield-sql-observations').replaceChildren(...observations.map(row => {
      const entry = document.createElement('li');
      entry.textContent = `${row.localDate} · ${row.timeZone} · ${row.sites.join(', ')} · ${duration(row.observedSeconds)} observed · ${duration(row.coverageSeconds)} eligible coverage`;
      return entry;
    }));
  }

  async function loadShieldEvidence() {
    const response = await fetch('/api/shield/usage', { cache: 'no-store' });
    if (!response.ok) return;
    const { verificationEnabled, observations } = await response.json();
    if (!verificationEnabled) return;
    verificationObservations = observations;
    renderShieldEvidence(account.browserUsage(period));
  }

  /* ---------------------------------------------------------- offline life */

  /** Every routine check-in, newest first, each with the routine's title on that day. */
  const checkIns = () => account.history().filter(event => ['routine', 'skipped'].includes(event.kind) && event.on <= todayKey);
  const monthStart = date => new Date(date.getFullYear(), date.getMonth(), 1, 12);

  const renderMonth = () => {
    const entries = checkIns();
    const today = Account.parse(todayKey);
    const first = shownMonth;
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12);
    const earliest = monthStart(Account.parse(entries.at(-1)?.on || todayKey));
    const done = new Set(account.routineDays(first, last < today ? last : today));
    const skipped = new Set(entries.filter(event => event.kind === 'skipped').map(event => event.on));
    const cells = [];
    const offset = (first.getDay() + 6) % 7;
    for (let index = 0; index < offset; index++) cells.push('<li class="oc-day" data-state="before" aria-hidden="true">—</li>');
    for (let day = 1; day <= last.getDate(); day++) {
      const date = new Date(first.getFullYear(), first.getMonth(), day, 12);
      const key = Account.keyOf(date);
      const state = done.has(key) ? 'recorded' : key > todayKey ? 'upcoming' : 'none';
      const reading = { recorded: 'Recorded', upcoming: 'Upcoming', none: skipped.has(key) ? 'Skipped, self-reported' : 'No entry' }[state];
      const isToday = key === todayKey;
      cells.push(`<li class="oc-day${isToday ? ' is-today' : ''}" data-state="${state}" data-day="${key}"${isToday ? ' aria-current="date"' : ''}
        aria-label="${esc(`${fullDate.format(date)}: ${reading}${isToday ? ', today' : ''}`)}">${day === 1 ? `${shortMonth.format(date)} 1` : day}</li>`);
    }
    while (cells.length % 7) cells.push('<li class="oc-day" data-state="after" aria-hidden="true">—</li>');
    const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => `<span class="oc-weekday">${day}</span>`).join('');
    $('month-label').textContent = monthYear.format(first);
    $('month-count').innerHTML = `${icon('i-calendar')}<span>${done.size} ${plural(done.size, 'day')} recorded</span>`;
    $('month-body').innerHTML = `<div class="oc-grid" aria-hidden="true">${weekdays}</div>
      <ol class="oc-grid oc-days" aria-label="${esc(`Offline routine check-ins, ${monthYear.format(first)}`)}">${cells.join('')}</ol>`;
    $('month-prev').disabled = first <= earliest;
    $('month-next').disabled = first >= monthStart(today);
  };
  const stepMonth = change => {
    shownMonth = new Date(shownMonth.getFullYear(), shownMonth.getMonth() + change, 1, 12);
    renderMonth();
  };
  $('month-prev').addEventListener('click', () => stepMonth(-1));
  $('month-next').addEventListener('click', () => stepMonth(1));

  const renderRoutine = () => {
    const primary = account.routine().primary;
    const title = (insights ? insights.routine.activeTitle : null) || primary?.title;
    const minutes = primary?.durationMinutes ?? primary?.minutes;
    $('routine-row').innerHTML = `<div class="ins-row">
      <span class="ins-tile">${icon(routineIcon(title))}</span>
      <p class="ins-row-copy">${title ? `<strong>${esc(title)}</strong>${minutes ? `<span> · ${minutes} minutes planned</span>` : ''}` : '<strong>No offline routine yet</strong>'}</p>
      ${link(title ? 'View routine' : 'Add a routine', href('member/activities#offline-routine'))}
    </div>`;
  };

  const renderOfflineRecent = () => {
    const recent = checkIns().filter(event => event.kind === 'routine').slice(0, 3);
    $('offline-recent').innerHTML = recent.length ? `<ul class="ins-list of-recent">${recent.map((event, index) => `<li class="ins-row">
        ${dateTile(Account.parse(event.on))}
        <span class="ins-tile">${icon(routineIcon(event.title))}</span>
        <span class="ins-row-copy"><strong>${esc(event.title)}</strong>${index === 0 ? '<span>Based on your own check-ins</span>' : ''}</span>
        ${link('View details', href('member/activities#offline-routine'))}
      </li>`).join('')}</ul>${link('View history', href('member/recovery-plan#history'))}`
      : empty('No offline activities recorded yet. Tick your routine in Activities and it appears here.');
  };

  const renderParticipation = () => {
    const repo = window.DeepSproutRepo, me = repo?.me();
    const count = (...parts) => parts.join(' · ');
    const row = (iconName, title, status, details, action) => `<li class="ins-row">
      <span class="ins-tile">${icon(iconName)}</span>
      <span class="ins-row-copy"><strong>${title}</strong><span>${esc(status)}</span>${details.map(detail => `<small>${esc(detail)}</small>`).join('')}</span>
      ${action || ''}
    </li>`;
    const rows = [];

    // Initiatives: personal registrations plus verified Institution initiatives read from the shared records.
    const initiatives = account.initiatives();
    const live = repo && me ? repo.selectors.myInitiatives(repo.read(), me.id) : [];
    const sessions = live.flatMap(entry => entry.sessions);
    const joined = initiatives.registered + live.filter(entry => ['Accepted', 'Suspended', 'Completed'].includes(entry.admission.status)).length;
    const attended = initiatives.attended + sessions.filter(session => session.attendance && session.attendance.status !== 'Absent').length;
    const completed = initiatives.completed + live.filter(entry => entry.admission.status === 'Completed').length;
    rows.push(row('i-flag', 'Initiatives', joined || live.length ? count(`${joined} joined`, `${attended} attended`, `${completed} completed`) : 'No participation yet',
      [...initiatives.items.map(item => `${item.opportunity?.title} · ${item.opportunity?.organizer}`),
        ...live.map(entry => `${entry.initiative.title} · ${entry.initiative.organizer} · ${entry.admission.status}`)],
      link('Explore initiatives', href('member/explore'))));

    // Coach programs: the same records the Coach and limited Student views read.
    const programs = repo && me ? repo.selectors.programHistoryFor(repo.read(), me.id) : [];
    if (programs.length) rows.push(row('i-users', 'Coach programs',
      count(`${programs.length} joined`, `${programs.reduce((total, entry) => total + entry.approved, 0)} tasks approved`,
        `${programs.filter(entry => entry.completion?.status === 'Completed').length} completed`),
      programs.map(entry => `${entry.program.title} · ${entry.program.coach} · ${entry.completion ? entry.completion.status : entry.program.status}`)));

    const bookings = repo && me ? repo.selectors.myActivityBookings(repo.read(), me.id) : [];
    const experiences = account.experiences();
    const booked = bookings.length + experiences.registered;
    rows.push(row('i-mountain', 'Outdoor experiences', booked ? count(`${booked} ${plural(booked, 'booking')}`,
      `${bookings.reduce((total, booking) => total + booking.attendance.filter(entry => ['Present', 'Late'].includes(entry.status)).length, 0) + experiences.attended} attended`,
      `${bookings.filter(booking => booking.completion?.status === 'Completed').length + experiences.completed} completed`) : 'No participation yet',
      bookings.map(booking => `${booking.experience.title} · ${booking.status}`),
      link('Find an experience', href('member/explore'))));

    $('participation-body').innerHTML = `<ul class="ins-list pt">${rows.join('')}</ul>`;
  };

  /* ---------------------------------------------------------------- start */

  Account.load().then(async loaded => {
    account = loaded;
    renderUsage();
    renderPhone();
    if (account.serverAuthenticated()) {
      const response = await fetch('/api/insights', { cache: 'no-store' });
      if (!response.ok) throw new Error('Insights data could not be loaded.');
      insights = await response.json();
      loadShieldEvidence().catch(() => {});
    }
    todayKey = insights ? insights.today : account.todayKey;
    shownMonth = monthStart(Account.parse(todayKey));
    renderWeek();
    renderLevels();
    renderRecent();
    renderMonth();
    renderRoutine();
    renderOfflineRecent();
    renderParticipation();
    $('insights').setAttribute('aria-busy', 'false');
  }).catch(() => {
    $('insights').setAttribute('aria-busy', 'false');
    if ($('usage-summary').getAttribute('aria-busy') === 'true') {
      $('usage-summary').setAttribute('aria-busy', 'false');
      $('usage-summary').textContent = 'Browser observations could not be loaded. Reload to try again.';
    }
    const error = $('ins-error');
    error.hidden = false;
    error.textContent = 'Your Insights could not be loaded. Reload to try again.';
    document.querySelectorAll('#practice .ins-card, #offline .ins-card').forEach(card => { card.hidden = true; });
  });
  window.addEventListener('deepsprout:shield', () => { if (account) renderUsage(); });
})();
