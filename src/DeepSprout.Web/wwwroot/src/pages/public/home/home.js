/**
 * Home — live cards and real numbers from the shared journey state, plus the
 * scroll-driven "how it works" journey that Azm walks along.
 */
(() => {
  const Account = window.DeepSproutAccount;
  const Art = window.GardenArt;
  const $ = id => document.getElementById(id);
  const reducedMotion = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const STATE_LABELS = { completed: 'Completed', missed: 'Missed', rest: 'Planned rest day', 'not-due': 'Not due yet', none: 'Nothing scheduled' };
  let guidance;
  const nextStep = account => account.serverAuthenticated() ? guidance?.nextAction : account.nextSteps('')[0];
  const stepLabel = step => step.label || step.action;
  const guidanceUnavailable = 'Your next action could not be loaded. Reload to try again.';

  const paintOutdoorActivities=()=>{
    const r=window.DeepSproutRepo,host=$('provider-outdoors-list');if(!r||!host)return;
    const items=r.selectors.exploreOutdoorActivities(r.read(),r.me()?.id).slice(0,3);$('provider-outdoors').hidden=!items.length;
    host.innerHTML=items.map(e=>`<a class="event-card" data-experience-id="${esc(e.id)}" href="${r.selectors.activityBookingLink(e.id)}"><img class="event-image" src="${esc(e.image)}" alt=""><div class="event-body"><span class="event-kind">${esc(e.kindLabel||e.type)}</span><strong>${esc(e.title)}</strong><p>Organized by ${esc(e.organizer)} · ${esc(e.city)} · ${esc(e.start)}</p><span>${e.canBook?`${e.remaining} places available`:'Booking unavailable'}</span></div></a>`).join('');
  };
  window.addEventListener('deepsprout:repo-ready',paintOutdoorActivities);window.addEventListener('deepsprout:repo',paintOutdoorActivities);paintOutdoorActivities();

  /* ---------------------------------------------------------- the spaces */

  function renderSpaces(account) {
    const fmt = Account.format;
    const plan = account.plan();
    const reviews = account.reviews();
    const server = account.serverRecovery();
    if (server && ['Ended','Reviewed'].includes(server.status)) {
      $('space-roadmap-title').textContent = `Cycle ${server.cycleNumber} · ${server.status==='Ended'?'Ready for review':'Review saved'}`;
      $('space-roadmap-note').textContent = server.status==='Ended'?'Open your Roadmap to review the recorded evidence.':'Your completed cycle is available in History.';
    } else if (server?.canEdit && server.cycleNumber>1) {
      $('space-roadmap-title').textContent = `Cycle ${server.cycleNumber} preview`;
      $('space-roadmap-note').textContent = 'Your next week starts after you review and activate it.';
    } else if (plan) {
      const week = plan.direction[plan.week - 1];
      $('space-roadmap-title').textContent = `Week ${plan.week} · ${week.title}`;
      const toReview = reviews.nextDue ? Account.daysBetween(account.today, reviews.nextDue) : null;
      $('space-roadmap-note').textContent = `Day ${plan.day} of ${plan.lengthDays}.${toReview === null ? '' : ` Weekly review ${fmt.relativeDays(toReview)}.`}`;
      document.querySelectorAll('.mini-node').forEach(node => {
        const index = Number(node.dataset.node);
        node.classList.toggle('is-done', index < plan.week - 1);
        node.classList.toggle('is-current', index === plan.week - 1);
      });
    } else {
      document.querySelector('.mini-node[data-node="0"]')?.classList.add('is-current');
    }

    const step = nextStep(account);
    const today = $('space-today');
    if (step) {
      today.href = step.href;
      $('space-today-title').textContent = stepLabel(step);
      $('space-today-note').textContent = step.title;
    } else if (account.serverAuthenticated()) {
      today.removeAttribute('href');
      $('space-today-title').textContent = guidance ? 'No next action available' : 'Guidance unavailable';
      $('space-today-note').textContent = guidance?.emptyMessage || guidanceUnavailable;
    }

    const usage = account.browserUsage(7);
    if (usage.available) {
      $('space-shield-title').textContent = `${plural(usage.sites.length, 'site')} · ${(usage.totalSeconds/60).toFixed(2)} observed minutes`;
      $('space-shield-note').textContent = 'Browser-observed local records · partial coverage over the last 7 device-calendar days. Open Shield to verify current connection.';
    } else {
      $('space-shield-title').textContent = 'No browser usage data available.';
      $('space-shield-note').textContent = 'Connect the optional extension and choose sites to observe. Missing time is unknown.';
    }

    const paintGarden = async () => {
      const saved = account.serverAuthenticated() ? await account.readPersonalGarden() : null;
      const journal = saved || account.practiceGarden();
      const policy = journal.policy;
      const repo = window.DeepSproutRepo, me = repo?.me();
      const shared = !saved && repo && me && repo.selectors.hasPersonalGarden(repo.read(), me.id) ? repo.selectors.personalGardenEffects(repo.read(), me.id) : [];
      const trees = journal.types.map(type => {
        const n = type.sources.length + shared.filter(e => e.effect === 'tree' && e.type === type.id).length;
        return { title: type.title, n, stage: saved ? type.stage : policy.treeSteps.filter(step => n >= step).length };
      });
      const records = trees.reduce((sum, tree) => sum + tree.n, 0);
      const growing = trees.filter(tree => tree.stage > 0).length;
      $('space-garden-title').textContent = records ? `${growing} of 4 trees growing · ${plural(records, 'qualifying record')}` : 'Four places, ready to grow';
      const labels = trees.map(tree => `${tree.title.split(' ')[0]}: ${policy.stageNames[tree.stage].toLowerCase()}`);
      if (saved) for (const [items, noun] of [[saved.flowers,'flower'],[saved.rabbits,'rabbit'],[saved.birdhouses,'birdhouse']])
        if (items.length) labels.push(plural(items.length,noun));
      $('space-garden-note').textContent = labels.join(' · ');
      const spots = [[250, 228], [305, 254], [195, 254], [250, 280]];
      if (Art) $('mini-garden').innerHTML = `${Art.defs}${Art.tile(250, 250, 2)}${trees.map((tree, index) => {
        const [x, y] = spots[index];
        return `<g class="mini-plant" transform="translate(${x} ${y}) scale(.42) translate(${-x} ${-y})">${Art.plant(tree.stage, x, y, index + 2)}</g>`;
      }).join('')}`;
    };
    paintGarden().catch(() => {
      $('space-garden-title').textContent = 'Garden unavailable';
      $('space-garden-note').textContent = 'Your saved Garden could not be loaded.';
      $('mini-garden').replaceChildren();
    });
    if (!account.serverAuthenticated()) window.addEventListener('deepsprout:repo-ready', paintGarden, { once: true });
  }

  /* ------------------------------------------------------------ your week */

  const check = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';

  /* ------------------------------------------- Journey Level 1 (Onboarding 2.0) */

  // A motivational starting point after the six questions: a preliminary Week 1 proposal built only
  // from the person's own answers. No usage data, scores or percentages are invented; nothing is active.
  const SETUP_LABELS = {
    apps: { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube / Shorts', facebook: 'Facebook', x: 'X', snapchat: 'Snapchat', other: 'other apps' },
    scroll: { 'under-60': 'Less than 1 hour', '60-120': '1–2 hours', '120-240': '2–4 hours', 'over-240': '4+ hours', '240-360': '4–6 hours', 'over-360': '6+ hours', 'under-30': 'Under 30 minutes', '30-60': '30–60 minutes', '120-180': '2–3 hours', 'over-180': 'More than 3 hours' }
  };
  const SHORT_ACTIVITY = { 'walking-sports': 'Walk or move', 'reading-learning': 'Read or learn', 'drawing-creativity': 'Draw or make', 'friends-family': 'Time together', hobbies: 'Hobby time', other: 'Offline time' };
  const planIcon = name => `<span class="level0-icon" aria-hidden="true"><img src="assets/home-kit/icons/${name}.svg" alt="" width="22" height="22"></span>`;
  const planFact = (icon, label, value) => `<div><dt>${planIcon(icon)}${esc(label)}</dt><dd>${esc(value)}</dd></div>`;

  function renderLevelZero(account) {
    const profile = account.profile();
    const setup = profile.setup || {};
    const draft = account.preview() || {};
    const cycleNumber = account.serverRecovery()?.cycleNumber || 1;
    const goal = window.DeepSprout?.GOALS?.[draft.goal] || profile.goal?.label || '';
    const minutes = Number(draft.commitment?.minutes) || Number(setup.dailyMinutes) || Number(draft.commitment?.durationMinutes) || Number(draft.minutes) || 10;
    const practiceSlots = Math.min(5, Math.max(2, Number(draft.days) || 3));
    const slots = Array.from({ length: practiceSlots }, (_, i) => Math.round(i * 6 / practiceSlots));
    const chosen = (setup.makeTimeFor || []).map(key => SHORT_ACTIVITY[key]).filter(Boolean);
    const rotation = chosen.length ? chosen : ['Offline time'];
    const days = Array.from({ length: 7 }, (_, offset) => {
      const day = draft.weekOne?.[offset];
      const practice = day ? Boolean(day.activityType) : slots.includes(offset) && offset !== 6;
      const review = day ? day.review : offset === 6;
      const routine = !day || day.routine;
      const routineTitle = day ? draft.commitment?.title || rotation[0] : rotation[offset % rotation.length];
      const title = practice ? (day?.activityType && account.activityType(day.activityType)?.title) || 'Focused practice'
        : routine ? routineTitle : review ? 'Weekly review' : 'Rest day';
      const details = [routine ? `${minutes} min offline` : '',
        practice ? `${Number(draft.minutes) || Math.min(15, minutes)} min practice` : '',
        review && (routine || practice) ? 'Weekly review' : ''].filter(Boolean);
      return {offset, title, details, routine, practice, review};
    });
    const dayCard = ({offset, title, details}) => `<li class="level0-day${offset === 0 ? ' is-first' : ''}">
      <b>Day ${offset + 1}</b><strong>${esc(title)}</strong>${details.length ? `<small>${esc(details.join(' · '))}</small>` : ''}</li>`;
    const practiceCount = days.filter(day => day.practice).length;
    const includes = [days.some(day => day.routine) ? 'Offline routine' : '', practiceCount ? plural(practiceCount, 'short practice') : '',
      days.some(day => day.review) ? 'Weekly review' : ''].filter(Boolean).join(' · ');
    const apps = (setup.distracting || []).map(key => SETUP_LABELS.apps[key] || key);
    const scroll = SETUP_LABELS.scroll[setup.baselineMinutes];
    $('week-eyebrow').textContent = cycleNumber>1?`Cycle ${cycleNumber} · Preview`:'Journey Level 1 · New Beginning';
    $('week-heading').textContent = 'Your Week 1 Plan';
    $('week-sub').textContent = cycleNumber > 1 ? 'A fresh week shaped by your saved plan and review choices.'
      : 'A starter plan built from your six answers. You choose when to begin.';
    $('goal-chip').hidden = true;
    const host = $('week-preview');
    const expanded = host.querySelector('#week-extra-days')?.hidden === false;
    const step = nextStep(account);
    const saved = account.serverAuthenticated();
    const previewPath = 'src/pages/member/onboarding/starting-point.html';
    const path = saved ? step?.href : previewPath;
    const label = !saved || path?.startsWith('/' + previewPath) ? 'Review plan' : step && stepLabel(step);
    const previewLink = path ? `<a class="week-cta" href="${esc(path)}">${esc(label)} <span aria-hidden="true">→</span></a>` : '';
    host.innerHTML = `<div class="level0">
      <div class="level0-main">
        <dl class="level0-summary">
          ${planFact('calendar', 'Daily commitment', `${minutes} minutes a day`)}
          ${planFact('activities', 'This week includes', includes)}
          ${planFact('route', 'Status', 'Not started yet')}
        </dl>
        <div class="level0-head"><h3 id="level0-title">Weekly plan</h3><p>A 7-day plan to build healthier habits, step by step.</p></div>
        <ul class="level0-days" aria-labelledby="level0-title">
          ${days.slice(0, 3).map(dayCard).join('')}
          <li class="level0-more"><button type="button" aria-controls="week-extra-days" aria-expanded="${expanded}">
            <img src="assets/home-kit/icons/chevron-down.svg" width="18" height="18" alt="">
            <strong>${expanded ? 'Hide' : 'More'}</strong><small>Days 4–6</small>
          </button></li>
          ${dayCard(days[6])}
        </ul>
        <ol class="level0-days level0-extra" id="week-extra-days" start="4" aria-label="Days 4 to 6"${expanded ? '' : ' hidden'}>${days.slice(3, 6).map(dayCard).join('')}</ol>
        <div class="level0-actions">${previewLink}<a class="level0-link" href="src/pages/member/onboarding/onboarding.html?step=setup">Edit answers</a></div>
      </div>
      <aside class="level0-side" aria-labelledby="level0-overview">
        <h3 id="level0-overview">${planIcon('route')}Plan overview</h3>
        <dl class="level0-status">
          ${goal ? planFact('target', 'Goal', goal) : ''}
          ${apps.length ? planFact('activities', 'Apps', apps.join(', ')) : ''}
          ${scroll ? planFact('insights', 'Estimated usage', `${scroll}/day (self-reported)`) : ''}
          ${planFact('calendar', 'Start', 'You choose when to begin')}
        </dl>
        ${saved ? `<p class="level0-note">${esc(step ? `${guidance.wordingSource} · ${step.source}. ${step.reason}` : guidance?.emptyMessage || guidanceUnavailable)}</p>` : ''}
      </aside>
    </div>`;
    const more = host.querySelector('.level0-more button');
    const extra = $('week-extra-days');
    more.addEventListener('click', () => {
      extra.hidden = !extra.hidden;
      more.setAttribute('aria-expanded', String(!extra.hidden));
      more.querySelector('strong').textContent = extra.hidden ? 'More' : 'Hide';
    });
  }

  function renderWeek(account) {
    const fmt = Account.format;
    const plan = account.plan();
    const section = document.querySelector('.week-section');
    section.setAttribute('aria-busy', 'false');
    const hasPreview = !plan && Boolean(account.profile().setup && account.profile().goal);
    $('week-preview').hidden = true;
    $('week-preview-mark').hidden = true;
    section.classList.remove('is-week-preview');
    const params = new URLSearchParams(location.search);
    if (!account.serverAuthenticated() && params.get('account') !== 'demo' && params.get('demo') !== '1') {
      $('week-eyebrow').textContent = 'Your journey';
      $('week-heading').textContent = 'You’re not signed in';
      $('week-sub').textContent = 'Log in to see your Recovery Plan and track your progress.';
      $('week-active').hidden = true;
      $('week-empty').hidden = false;
      $('start-steps').hidden = true;
      const link = $('start-cta');
      link.hidden = false;
      link.href = '/src/pages/auth/login/login.html';
      link.textContent = 'Log in';
      return;
    }
    $('week-active').hidden = !plan;
    $('week-empty').hidden = Boolean(plan);

    if (hasPreview) {
      section.classList.add('is-week-preview');
      $('week-preview').hidden = false;
      $('week-preview-mark').hidden = false;
      $('start-steps').hidden = true;
      $('start-cta').hidden = true;
      renderLevelZero(account);
      return;
    }
    if (!plan) {
      $('start-steps').hidden = false;
      // The genuine empty state: three steps, each showing its real status.
      const profile = account.profile();
      const done = {
        setup: Boolean(profile.goal),
        plan: false
      };
      const steps = [
        ['setup', 'Answer six quick questions', 'Your goal, the apps that pull you in, the time you have.', 'src/pages/member/onboarding/onboarding.html'],
        ['story', 'Watch a short story', 'How attention drifts, and the way back.', 'hero-reels-lab.html?flow=onboarding'],
        ['plan', 'Review your Week 1 proposal', 'You choose when it starts.', 'src/pages/member/onboarding/starting-point.html']
      ];
      done.story = false;
      const current = steps.find(([id]) => !done[id]);
      $('start-steps').innerHTML = steps.map(([id, title, note], index) => {
        const state = done[id] ? 'is-done' : id === current?.[0] ? 'is-current' : '';
        const tag = done[id] ? 'Done' : state ? 'Start here' : 'Then';
        return `<li class="${state}"><span>${done[id] ? check : index + 1}</span><strong>${esc(title)}</strong><small>${esc(note)}</small><em>${tag}</em></li>`;
      }).join('');
      const cta = $('start-cta');
      const savedStep = account.serverAuthenticated() && nextStep(account);
      if (account.serverAuthenticated()) {
        cta.hidden = !savedStep;
        if (savedStep) {
          cta.href = savedStep.href;
          cta.innerHTML = `${esc(stepLabel(savedStep))} <span aria-hidden="true">→</span>`;
        }
      } else if (current) {
        cta.hidden = false;
        cta.href = current[3];
        cta.innerHTML = `${current[0] === 'setup' ? 'Start your journey' : esc(current[1])} <span aria-hidden="true">→</span>`;
      }
      $('week-eyebrow').textContent = 'Getting started';
      $('week-heading').textContent = 'Three small steps to begin';
      $('week-sub').textContent = account.serverAuthenticated()
        ? (savedStep ? `${guidance.wordingSource} · ${savedStep.source}. ${savedStep.reason}` : guidance?.emptyMessage || guidanceUnavailable)
        : 'Your week appears here once your plan is active. Nothing is estimated before then.';
      $('goal-chip').hidden = true;
      return;
    }

    const goal = account.profile().goal;
    const days = account.schedule();
    const adherence = account.adherence();
    const routine = account.routine();
    const reviews = account.reviews();
    const week = plan.direction[plan.week - 1];
    const closed = ['Cycle Review Due','Reviewed'].includes(plan.status);
    $('week-eyebrow').textContent = closed?`Cycle ${plan.cycleNumber} · ${plan.status==='Reviewed'?'Review saved':'Ended'}`:`Week ${plan.week} of ${plan.weeks} · day ${plan.day}`;
    $('week-heading').textContent = closed?'Your final week, as recorded':'Your week so far';
    $('week-sub').textContent = `${week.title} · ${fmt.date(days[0].date)} – ${fmt.date(days[6].date)}`;
    const chip = $('goal-chip');
    chip.textContent = goal.label;
    chip.hidden = false;

    // One primary thing: the next action, with its reason.
    const step = nextStep(account);
    const today = days.find(day => day.isToday);
    const todayLine = today?.action?.kind === 'practice'
      ? `<p class="week-today">${today.state === 'completed' ? `<i>${check}</i>` : ''}<span>Today · <b>${esc(today.action.type?.title)}</b> — ${today.state === 'completed' ? 'done' : 'not done yet'}</span></p>`
      : today ? `<p class="week-today"><span>Today · <b>${esc(STATE_LABELS[today.state])}</b></span></p>` : '';
    $('week-next').innerHTML = step
      ? `<p class="week-next-kicker">${esc(guidance?.wordingSource || 'Next for you')}</p><h3 id="week-next-title">${esc(step.title)}</h3><p>${esc(step.reason)}</p>${step.source ? `<p class="week-next-kicker">${esc(step.source)}</p>` : ''}<a class="week-cta" href="${esc(step.href)}">${esc(stepLabel(step))} <span aria-hidden="true">→</span></a>${todayLine}`
      : `<p class="week-next-kicker">${esc(guidance?.wordingSource || 'Next for you')}</p><h3 id="week-next-title">${account.serverAuthenticated() ? (guidance ? 'No next action available' : 'Guidance unavailable') : 'You’re up to date'}</h3><p>${esc(account.serverAuthenticated() ? guidance?.emptyMessage || guidanceUnavailable : 'Nothing needs your attention right now.')}</p>${todayLine}`;

    $('week-days').innerHTML = days.map((day, index) => {
      const what = !day.action ? 'Nothing scheduled' : day.action.kind === 'rest' ? 'Rest day' : day.action.kind === 'review' ? 'Review' : day.action.type?.skill || 'Practice';
      return `<li class="week-day${day.isToday ? ' is-today' : ''}"><span class="week-day-mark" data-state="${day.state}" style="--i:${index}" role="img" aria-label="${esc(`${fmt.date(day.date, { weekday: true })} · ${what} · ${STATE_LABELS[day.state]}${day.isToday ? ' · today' : ''}`)}"></span><b>${fmt.weekday(day.date)} ${day.date.getDate()}</b><small>${esc(what)}</small></li>`;
    }).join('');

    const reviewFact = reviews.nextDue
      ? { value: fmt.relativeDays(Account.daysBetween(account.today, reviews.nextDue)).replace(/^./, c => c.toUpperCase()), label: `weekly review · ${fmt.date(reviews.nextDue, { weekday: true })}` }
      : { value: `${reviews.completed} of ${reviews.expected}`, label: 'weekly reviews done' };
    $('week-facts').innerHTML = `
      <li><a class="week-fact" href="src/pages/member/recovery-plan/recovery-plan.html#week"><strong>${adherence.completed} of ${adherence.due}</strong><span>due practices done</span><em>${adherence.provenance.label}</em></a></li>
      <li><a class="week-fact" href="src/pages/member/training/training.html#offline-routine"><strong>${routine.week ? `${routine.week.done} of ${routine.week.scheduled}` : '—'}</strong><span>${routine.primary ? `days · ${esc(routine.primary.title)}` : routine.week?.done ? 'days · no routine scheduled now' : 'no routine yet'}</span><em class="is-self">${routine.provenance.label}</em></a></li>
      <li><a class="week-fact" href="src/pages/member/weekly-review/weekly-review.html"><strong>${esc(reviewFact.value)}</strong><span>${esc(reviewFact.label)}</span></a></li>`;
  }

  /* -------------------------------------------------------------- closing */

  function renderClosing(account) {
    const cta = $('closing-cta');
    const step = nextStep(account);
    if (!cta || !step) return;
    cta.href = step.href;
    cta.innerHTML = `${esc(stepLabel(step))} <span aria-hidden="true">→</span>`;
  }

  if (Account) {
    Account.load().then(async account => {
      if (account.serverAuthenticated()) guidance = await Account.readGuidance().catch(() => null);
      const render = () => {
        renderSpaces(account);
        renderWeek(account);
        renderClosing(account);
        const host = account.plan() ? $('week-next') : $('week-empty').querySelector('.level0-main') || $('week-empty');
        window.DeepSproutGemini?.mount(host, guidance);
      };
      render();
      window.addEventListener('deepsprout:account', render);
    }).catch(() => {
      document.querySelector('.week-section')?.setAttribute('aria-busy', 'false');
      $('week-sub').textContent = 'Your week couldn’t be loaded, so nothing is shown rather than zeros.';
    });
  }

  /* --------------------------------------------------- reveal on scroll */

  if ('IntersectionObserver' in window && !reducedMotion) {
    const observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-visible');
      observer.unobserve(entry.target);
    }), { threshold: .15 });
    document.querySelectorAll('.space-card, .week-section, .outside-section, .event-card, .story-card').forEach((node, index) => {
      node.classList.add('reveal-up');
      node.style.setProperty('--reveal-delay', `${(index % 4) * 90}ms`);
      observer.observe(node);
    });
  }

  /* ------------------------------------------------------------ the journey */

  const track = document.querySelector('.journey-track');
  const route = $('journey-route');
  if (!track || !route || typeof route.getTotalLength !== 'function') return;
  const world = document.querySelector('.journey-world');
  const walked = document.querySelector('.jp-walked');
  const bimo = $('journey-bimo');
  const stops = [...document.querySelectorAll('.stop')];
  const cards = [...document.querySelectorAll('.stop-card')];
  const VIEW = { w: 1200, h: 420 };
  let length = 0;
  try { length = route.getTotalLength(); } catch { length = 0; }
  if (!length) return;

  if (Art) {
    $('journey-garden').innerHTML = `${Art.defs}${Art.tile(450, 250, 4)}${Art.flowerBed(450, 250, 4)}<g class="journey-tree" style="transform-origin:450px 254px">${Art.plant(4, 450, 254, 4)}</g>`;
  }

  // Place each stop on the route itself, at its share of the path's length.
  stops.forEach(stop => {
    const point = route.getPointAtLength(Number(stop.dataset.at) * length);
    stop.style.setProperty('--x', `${(point.x / VIEW.w) * 100}%`);
    stop.style.setProperty('--y', `${(point.y / VIEW.h) * 100}%`);
  });
  walked.style.strokeDasharray = `${length}`;

  const staticLayout = () => reducedMotion || window.innerWidth <= 760;
  let walking;
  let frame = 0;
  let lastProgress = -1;

  function update() {
    frame = 0;
    if (staticLayout()) {
      world.classList.add('is-static');
      [...stops, ...cards].forEach(node => node.classList.add('is-reached'));
      walked.style.strokeDashoffset = '0';
      return;
    }
    world.classList.remove('is-static');
    const rect = track.getBoundingClientRect();
    const travel = Math.max(1, track.offsetHeight - window.innerHeight);
    const progress = Math.min(1, Math.max(0, -rect.top / travel));
    walked.style.strokeDashoffset = `${length * (1 - progress)}`;
    const point = route.getPointAtLength(progress * length);
    bimo.style.left = `${(point.x / VIEW.w) * 100}%`;
    bimo.style.top = `${(point.y / VIEW.h) * 100}%`;
    stops.forEach((stop, index) => {
      const reached = progress >= Number(stop.dataset.at) - .025;
      stop.classList.toggle('is-reached', reached);
      cards[index]?.classList.toggle('is-reached', reached);
    });
    if (progress !== lastProgress) {
      bimo.classList.add('is-walking');
      bimo.classList.toggle('is-back', progress < lastProgress);
      clearTimeout(walking);
      walking = setTimeout(() => bimo.classList.remove('is-walking'), 180);
      lastProgress = progress;
    }
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  update();
})();
