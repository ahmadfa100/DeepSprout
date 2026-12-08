/**
 * Explore — listings from the platform catalogue, registrations on the account.
 *
 * Honest throughout: registering for an initiative does NOT book its
 * sessions; attending is not completing; a full listing offers the waiting
 * list instead of pretending there is room. Every place count and date is
 * computed by DeepSproutAccount.
 *
 * Motion (transform and opacity only, all off under reduced motion):
 *  - a three-layer hero moving at different speeds on scroll
 *  - cards entering, staggered, as they reach the viewport
 *  - the grid animating between filter states (FLIP via the Web Animations API)
 *  - the detail sheet growing out of the card that opened it
 */
(() => {
  if (window.DeepSproutPersonal?.denied()) { try { window.DeepSproutPersonal.requireAccess(); } catch {} return; }
  const Account = window.DeepSproutAccount;
  if (!Account) return;
  const fmt = Account.format;
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const icon = name => `<svg aria-hidden="true"><use href="#${name}"/></svg>`;
  const media = query => typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const reduced = () => media('(prefers-reduced-motion: reduce)');
  const root = document.body.dataset.root || '../../../../';
  const KIND_ICON = { initiative: 'i-flag', session: 'i-calendar', experience: 'i-tent', competition: 'i-trophy' };
  const STATUS = {
    confirmed: { label: 'Confirmed', icon: 'i-check' },
    pending: { label: 'Pending', icon: 'i-hourglass' },
    waitlisted: { label: 'Waitlisted', icon: 'i-clock' },
    cancelled: { label: 'Cancelled', icon: 'i-x' }
  };

  // The browser bridge serves labelled previews. Live Outdoor Activity commands use the server.
  const Repo = () => window.DeepSproutRepo || null;
  const signedIn = document.body.dataset.exploreSignedIn === 'yes';
  const demoApplications = !signedIn || new URLSearchParams(location.search).get('account') === 'demo';
  const initiativeApi = '/api/initiatives/explore';
  const applicationApi = '/api/initiative-applications';
  let publishedInitiatives = [];
  let myApplications = [], applicationsError = '';
  let publishedSessions = [], mySessions = [], sessionHistoryError = '', sessionApi;
  let myAttendance = [], attendanceApi, attendanceError = '';
  let publishedOutdoor = [], myOutdoor = {bookings:[],notices:[]}, outdoorApi, outdoorHistoryError = '', outdoorAttendanceDisplay;
  const outdoorError = message => {
    const node = $('ex-outdoor-error');
    if (node) { node.textContent = message; node.hidden = !message; }
  };
  async function loadOutdoor() {
    try {
      outdoorApi ||= (await import('../../../workspaces/outdoor-api.js')).outdoorRequest;
      publishedOutdoor = (await outdoorApi('/discover')).map(sqlOutdoor);
      outdoorError('');
    } catch (error) { outdoorError(error.message); }
    if (signedIn && outdoorApi) {
      try { myOutdoor = await outdoorApi('/mine'); outdoorHistoryError = ''; }
      catch (error) { myOutdoor = {bookings:[],notices:[]}; outdoorHistoryError = error.message; }
    }
  }
  function sqlOutdoor(row) {
    const details = row.details || {};
    const startDate = details.start || row.startsAtUtc?.slice(0,10);
    const endDate = details.end || row.endsAtUtc?.slice(0,10);
    return {...row,listing:'sql-outdoor',kind:'experience',kindLabel:row.kind === 'Experience' ? 'Outdoor Activity' : row.kind,
      startDate,endDate,start:Account.parse(startDate),end:Account.parse(endDate),startTime:details.sessions?.[0]?.time || '',
      mode:row.modes.length > 1 || row.modes[0] === 'Hybrid' ? 'hybrid' : row.modes[0] === 'Online' ? 'online' : 'in-person',
      image:details.cover,imageAlt:details.coverAlt,summary:details.description};
  }
  const outdoorPrice = item => item.costKind === 'Paid' ? `${item.price} ${item.currency} · price disclosure` : 'Free';
  const outdoorAvailability = item => ({Open:`${item.remaining} places left`,'Waiting list':'Full · waiting list open',Upcoming:'Bookings open soon',Full:'Full',Closed:'Bookings closed',Unavailable:'Online booking unavailable'})[item.window] || item.window;
  const sessionError = message => {
    const node = $('ex-session-error');
    if (node) { node.textContent = message; node.hidden = !message; }
  };
  async function loadSessions() {
    try {
      sessionApi = await import('../../../workspaces/session-api.js');
      publishedSessions = (await sessionApi.sessionRequest('/discover')).map(sqlSession);
      sessionError('');
    } catch { sessionError('Live sessions could not be loaded. Reload to try again.'); }
  }
  async function loadMySessions() {
    if (!signedIn || !sessionApi) return;
    try { mySessions = await sessionApi.sessionRequest('/mine'); sessionHistoryError = ''; }
    catch { mySessions = []; sessionHistoryError = 'Your live session registrations could not be loaded.'; }
    try {
      attendanceApi = await import('../../../workspaces/attendance-api.js');
      myAttendance = await attendanceApi.attendanceRequest('/mine');
      attendanceError = '';
    } catch { myAttendance = []; attendanceError = 'Your attendance could not be loaded.'; }
  }
  function sqlSession(session) {
    return {...session,city:session.location?.city,sessionMode:session.mode,listing:'sql-session',kind:'session',kindLabel:'Session / Workshop',
      mode:{Online:'online',Hybrid:'hybrid',InPerson:'in-person'}[session.mode],
      summary:session.initiative,startDate:session.startsAtUtc.slice(0,10),endDate:session.endsAtUtc.slice(0,10)};
  }
  const sessionRegistration = id => mySessions.find(row=>row.session.id === id && row.registration.status !== 'Cancelled')?.registration;
  const initiativeError = message => {
    const node = $('ex-initiative-error');
    node.textContent = message;
    node.hidden = !message;
  };
  async function requestInitiatives(id) {
    const response = await fetch(initiativeApi+(id ? '/'+encodeURIComponent(id) : ''),{cache:'no-store'});
    if (!response.ok) throw new Error(response.status === 404 ? 'This Initiative is unavailable.' :
      response.status === 401 ? 'Sign in again to view live Initiatives.' : 'Live Initiatives could not be loaded. Reload to try again.');
    return response.json();
  }
  async function requestApplications(path, payload) {
    const headers = {Accept:'application/json'};
    if (payload !== undefined) {
      const session = await memberSession();
      headers.RequestVerificationToken = session.requestToken;
      headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(applicationApi+path,{cache:'no-store',headers,
      method:payload === undefined ? 'GET' : 'POST',
      body:payload === undefined ? undefined : JSON.stringify(payload)});
    if (!response.ok) {
      if (response.status === 401) throw new Error('Sign in again to continue.');
      if (response.status === 404) throw new Error('This application is unavailable.');
      const type = response.headers.get('content-type') || '';
      if (response.status < 500 && type.includes('text/plain')) throw new Error(await response.text());
      if (response.status < 500 && type.includes('json')) {
        const problem = await response.json();
        if (typeof problem === 'string') throw new Error(problem);
        if (response.status === 400) throw new Error(Object.values(problem.errors || {}).flat().join(' ') || 'Check your application and try again.');
      }
      throw new Error('Application data could not be loaded or saved. Try again.');
    }
    return response.json();
  }
  async function memberSession() {
    const response = await fetch('/account/session',{cache:'no-store',redirect:'manual'});
    if (!response.ok) throw new Error('Sign in again to continue.');
    return response.json();
  }
  async function loadMyApplications() {
    if (!signedIn) return;
    try { myApplications = await requestApplications('/mine'); applicationsError = ''; }
    catch (error) { myApplications = []; applicationsError = error.message; }
  }
  const myApplication = id => myApplications.find(item => item.initiativeId === id);
  const cannotReapply = ['Pending','Queued','Offered','Accepted','Suspended','Blocked','Completed'];
  const applicationCode = id => 'APP-'+id.replaceAll('-','').slice(0,12).toUpperCase();
  function sqlItem(item) {
    return {...item,listing:'sql',kind:'initiative',kindLabel:'Initiative',
      mode:{Online:'online',InPerson:'in-person',Hybrid:'hybrid'}[item.participationMode],
      modes:item.participationMode === 'Hybrid' ? ['Online','In-person'] : [item.participationMode === 'InPerson' ? 'In-person' : 'Online'],
      eligibility:item.audience+(item.minAge != null || item.maxAge != null ? ` · Ages ${item.minAge ?? 0}–${item.maxAge ?? 'any'}` : ''),
      startDate:item.start,endDate:item.end,start:Account.parse(item.start),end:Account.parse(item.end),
      image:item.cover?.image,imageAlt:item.cover?.alt};
  }
  const APP_STATUS = {
    Pending: { label: 'Pending review', icon: 'i-hourglass', tone: 'pending' },
    Accepted: { label: 'Accepted', icon: 'i-check', tone: 'confirmed' },
    Confirmed: { label: 'Confirmed', icon: 'i-check', tone: 'confirmed' },
    ActivityRevised: { label: 'Activity updated', icon: 'i-info', tone: 'pending' },
    ActivitySuspended: { label: 'Activity publication suspended', icon: 'i-info', tone: 'warning' },
    ActivityRestored: { label: 'Activity publication restored', icon: 'i-info', tone: 'confirmed' },
    BookingsClosed: { label: 'Booking window closed', icon: 'i-info', tone: 'pending' },
    Queued: { label: 'Waiting list', icon: 'i-clock', tone: 'waitlisted' },
    Offered: { label: 'Seat offered', icon: 'i-ticket', tone: 'offered' },
    Suspended: { label: 'Suspended', icon: 'i-info', tone: 'warning' },
    Rejected: { label: 'Not accepted', icon: 'i-x', tone: 'cancelled' },
    Removed: { label: 'Removed', icon: 'i-x', tone: 'cancelled' },
    Blocked: { label: 'Blocked', icon: 'i-x', tone: 'cancelled' },
    Withdrawn: { label: 'Withdrawn', icon: 'i-x', tone: 'cancelled' },
    Declined: { label: 'Offer declined', icon: 'i-x', tone: 'cancelled' },
    Expired: { label: 'Offer expired', icon: 'i-clock', tone: 'cancelled' },
    OfferDeclined: { label: 'Offer declined', icon: 'i-x', tone: 'cancelled' },
    OfferExpired: { label: 'Offer expired', icon: 'i-clock', tone: 'cancelled' },
    BlockLifted: { label: 'Block lifted', icon: 'i-info', tone: 'confirmed' },
    Cancelled: { label: 'Cancelled', icon: 'i-x', tone: 'cancelled' },
    Completed: { label: 'Completed', icon: 'i-check', tone: 'complete' },
    Closed: { label: 'Closed', icon: 'i-x', tone: 'cancelled' }
  };
  const appChip = status => { const s = APP_STATUS[status] || { label: status, icon: 'i-info', tone: 'pending' }; return `<span class="ex-status" data-status="${s.tone}">${icon(s.icon)}${esc(s.label)}</span>`; };
  const liveById = id => {
    const repo = Repo();
    if (!repo) return null;
    const card = demoApplications && repo.selectors.myInitiatives(repo.read(), repo.me()?.id).map(entry => entry.initiative).find(item => item.id === id);
    if(card)return toItem(card);
    const activity=repo.selectors.exploreOutdoorActivities(repo.read(),repo.me()?.id).find(e=>e.id===id)||repo.selectors.myActivityBookings(repo.read(),repo.me()?.id).find(b=>b.experienceId===id)?.experience;
    return activity ? outdoorItem(activity) : null;
  };
  function toItem(card) {
    const start = Account.parse(card.start); const end = Account.parse(card.end);
    return {
      ...card, start, end, startDate: card.start, endDate: card.end, startTime: card.sessions[0]?.time || '',
      city: card.organizerCity, listing: 'live', eligibility: `${card.audience}${card.minAge || card.maxAge ? ` · ages ${card.minAge || 0}–${card.maxAge || 'any'}` : ''}`,
      remaining: card.seatsLeft, past: false,
      objectives: card.objective ? [card.objective] : [], commitment: card.policies.completion || card.withdrawal || ''
    };
  }
  const outdoorItem = e => ({...e,listing:'outdoor',startDate:e.start,endDate:e.end,start:Account.parse(e.start),end:Account.parse(e.end),startTime:e.sessions[0]?.time||'',mode:e.modes.includes('Hybrid')||e.modes.length>1?'hybrid':e.modes[0]==='Online'?'online':'in-person',past:false});
  const outdoorPreviews = () => { const repo = Repo(); return repo ? repo.selectors.exploreOutdoorActivities(repo.read(),repo.me()?.id).map(outdoorItem) : []; };
  const countdown = iso => { const ms = Date.parse(iso) - (Repo()?.nowMs() || Date.now()); if (ms <= 0) return 'expired'; const h = Math.floor(ms / 3600000); const m = Math.floor((ms % 3600000) / 60000); return h ? `${h} h ${m} min left` : `${m} min left`; };
  const qrSvg = code => { try { const qr = window.qrcode(0, 'M'); qr.addData(code); qr.make(); return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch { return ''; } };
  const passMarkup = (title, qrData, code, detail = '') => `<section class="ex-pass" aria-label="Booking pass for ${esc(title)}">
    <div class="ex-pass-heading"><span class="ex-pass-mark" aria-hidden="true">DS</span><div><span class="ex-pass-kicker">DEEPSPROUT · SESSION PASS</span><strong>${esc(title)}</strong></div><span class="ex-pass-state">Confirmed</span></div>
    <div class="ex-pass-main"><div class="ex-pass-qr" role="img" aria-label="Booking QR for ${esc(title)}">${qrSvg(qrData) || '<span>QR unavailable<br>Use the code</span>'}</div><div class="ex-pass-details"><span class="ex-pass-step">01 / SHOW AT THE VENUE</span><p>Your Supervisor scans this pass during check-in.</p><span class="ex-pass-code-label">Or read out your code</span><strong class="ex-pass-code">${esc(code)}</strong>${detail ? `<small>${esc(detail)}</small>` : ''}</div></div>
    <div class="ex-pass-foot"><span>Browser demo credential</span><span>Attendance is confirmed separately</span></div></section>`;

  let account = null;
  const filters = { kind: 'all', mode: 'all', search: '' };

  /* -------------------------------------------------------------- helpers */

  const when = item => {
    if (item.listing === 'sql-session') return sessionApi.sessionWhen(item);
    const sameDay = item.startDate === item.endDate;
    if (item.kind === 'initiative' || item.kind === 'competition' || !sameDay) {
      return `${fmt.date(item.start)} – ${fmt.date(item.end, { year: true })}`;
    }
    return `${fmt.date(item.start, { weekday: true, year: true })} · ${item.startTime}`;
  };
  const where = item => (item.mode === 'online' ? 'Online'
    : item.mode === 'hybrid' ? `${item.city || item.venue || 'In person'} or online` : item.venue || item.city || 'In person');
  const places = item => {
    if (item.capacity === null) return { text: 'Open — no limit on places', full: false };
    if (item.full) return { text: 'Full — waiting list open', full: true };
    return { text: `${item.remaining} of ${item.capacity} places left`, full: false };
  };
  // Live listings come from a verified Institution's published record. Fixture
  // listings are static preview samples and say so, whatever organiser they name.
  const trust = item => item.listing==='outdoor' || item.listing==='live' ? '<span class="ex-trust is-demo">Browser demo</span>' : (item.listing==='sql-outdoor' && !item.verified) ? '' : (['sql','sql-session','sql-outdoor'].includes(item.listing)
    ? `<span class="ex-trust is-verified is-live" title="Published by an Institution verified by DeepSprout">${icon('i-shield-check')}Verified institution</span>`
    : '<span class="ex-trust is-demo" title="Static sample listing in this preview — not a live record">Sample listing</span>');
  const statusChip = status => `<span class="ex-status" data-status="${status}">${icon(STATUS[status].icon)}${STATUS[status].label}</span>`;
  const reference = (item, on) => {
    let hash = 0;
    for (const char of `${item.id}|${account.id}|${on}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return `DS-${hash.toString(36).toUpperCase().padStart(6, '0').slice(-6)}`;
  };

  /* ------------------------------------------------------------- the grid */

  const grid = $('ex-grid');
  let cards = new Map();

  function cardHtml(item) {
    const isSession = item.listing === 'sql-session';
    const isOutdoor = item.listing === 'sql-outdoor';
    const place = isOutdoor ? {text:outdoorAvailability(item),full:['Full','Waiting list'].includes(item.window)} : isSession ? {text:item.registrationState === 'Full' ? 'Full' :
      sessionApi.modeSeats({...item,mode:item.sessionMode}),full:item.registrationState === 'Full'} :
      item.listing==='sql' ? {text:sqlAvailability(item),full:false} : item.listing==='outdoor' ? {text:!item.canBook?'Booking unavailable':`${item.remaining} places left${!item.remaining&&item.waitlist?' · waiting list':''}`,full:!item.remaining} : places(item);
    const sqlMine = item.listing === 'sql' ? myApplication(item.id) : null;
    const liveRegistration = isSession ? sessionRegistration(item.id) : null;
    const mine = ['live','outdoor','sql','sql-session','sql-outdoor'].includes(item.listing) ? null : item.mine;
    // Listings without an approved photo get a calm kind-tinted art panel, never a stock image.
    return `${item.image ? `<div class="ex-card-media"><img src="${root}${esc(item.image)}" alt="${esc(item.imageAlt || '')}" loading="lazy"></div>` : `<div class="ex-card-media is-art" data-kind="${esc(item.kind)}" aria-hidden="true"><span>${icon(KIND_ICON[item.kind])}</span></div>`}
      <div class="ex-card-band"><span class="ex-kind">${icon(KIND_ICON[item.kind])}${esc(item.kindLabel)}</span>${trust(item)}</div>
      <div class="ex-card-body">
        <h3>${esc(item.title)}</h3>
        <p class="ex-organiser">Organized by ${esc(item.organizer)}</p>
        <ul class="ex-facts">
          <li>${icon('i-calendar')}<span>${esc(when(item))}</span></li>
          <li>${icon(item.mode === 'online' ? 'i-globe' : item.mode === 'hybrid' ? 'i-compass' : 'i-pin')}<span>${esc(where(item))}</span></li>
          <li>${icon('i-users')}<span class="ex-places${place.full ? ' is-full' : ''}">${esc(place.text)}</span></li>
          ${isOutdoor ? `<li>${icon('i-ticket')}<span>${esc(outdoorPrice(item))}</span></li>` : item.listing==='outdoor'?`<li>${icon('i-ticket')}<span>${esc(item.cost?.type==='Paid'?`${item.cost.price} ${item.cost.currency}`:'Free')}</span></li>`:''}
        </ul>
        <p class="ex-reveal">${esc(item.summary)}</p>
        <div class="ex-card-foot">
          <button type="button" class="ex-card-link" data-open="${item.id}" ${isSession ? 'data-sql-session-link' : ''} ${isOutdoor ? 'data-sql-outdoor-link' : ''} aria-label="${esc(`View ${item.title}`)}">View details ${icon('i-arrow')}</button>
          ${isOutdoor && outdoorBooking(item.id) ? appChip(outdoorBooking(item.id).status) : ''}${liveRegistration ? appChip(liveRegistration.status) : ''}${mine ? statusChip(mine.status) : ''}${sqlMine ? appChip(sqlMine.status) : ''}${['live','outdoor'].includes(item.listing) && item.mine ? appChip(item.mine.status) : ''}
        </div>
      </div>`;
  }

  function livePlaces(item) {
    if (item.registration !== 'Open') return { text: item.registration === 'Opens soon' ? `Applications open ${fmt.date(Account.parse(item.registrationOpen))}` : 'Applications closed', full: false };
    if (item.full) return { text: item.waitlist ? `All ${item.capacity} seats taken — waiting list open` : 'All seats taken', full: true };
    return { text: `${item.seatsLeft} of ${item.capacity} student seats left`, full: false };
  }

  function renderGrid() {
    const items = [...publishedInitiatives, ...publishedSessions, ...publishedOutdoor, ...outdoorPreviews(), ...account.listings()
      .filter(item => !item.past && (demoApplications || !['initiative','session'].includes(item.kind)))];
    const seen = new Set();
    items.forEach((item, index) => {
      let card = cards.get(item.id);
      if (!card) {
        card = document.createElement('article');
        card.className = 'ex-card';
        card.dataset.id = item.id;
        card.style.setProperty('--delay', `${(index % 3) * 90}ms`);
        grid.append(card);
        cards.set(item.id, card);
        observeCard(card);
      }
      card.dataset.kind = item.kind;
      card.dataset.mode = item.mode;
      card.dataset.search = [item.title,item.organizer,item.summary,item.topic].filter(Boolean).join(' ').toLowerCase();
      card.innerHTML = cardHtml(item);
      seen.add(item.id);
    });
    cards.forEach((card, id) => { if (!seen.has(id)) { card.remove(); cards.delete(id); } });
    applyFilters(false);
    const registered = account.allRegistrations().filter(entry => entry.status !== 'cancelled' &&
      (demoApplications || !['initiative','session'].includes(entry.listing?.kind))).length
      + myApplications.filter(entry => entry.status === 'Accepted').length + mySessions.filter(row=>row.registration.status==='Confirmed').length;
    const live = publishedInitiatives.length + publishedSessions.length;
    $('ex-hero-meta').innerHTML = `<span>${icon('i-compass')}${items.length} listings</span><span>${icon('i-shield-check')}${live} live from verified institutions</span>${registered ? `<span>${icon('i-check')}${registered} you’re registered for</span>` : ''}`;
  }

  const matches = card => (filters.kind === 'all' || card.dataset.kind === filters.kind)
    && (filters.mode === 'all' || card.dataset.mode === filters.mode)
    && card.dataset.search.includes(filters.search);
  $('ex-search')?.addEventListener('input',event=>{
    filters.search=event.target.value.trim().toLowerCase();
    applyFilters(false);
  });

  /** Show the cards that match; animate the change (FLIP) unless motion is reduced. */
  function applyFilters(animate = true) {
    const all = [...cards.values()];
    const before = new Map(all.filter(card => !card.hidden).map(card => [card, card.getBoundingClientRect()]));
    const leaving = all.filter(card => !card.hidden && !matches(card));
    const entering = all.filter(card => card.hidden && matches(card));
    const finish = () => {
      all.forEach(card => { card.hidden = !matches(card); });
      const shown = all.filter(card => !card.hidden);
      $('ex-count').textContent = `${shown.length} ${shown.length === 1 ? 'listing' : 'listings'}${filters.kind !== 'all' || filters.mode !== 'all' || filters.search ? ' match these filters' : ''}`;
      const empty = $('ex-empty');
      empty.hidden = shown.length > 0;
      if (!shown.length) {
        const kind = filters.kind === 'all' ? 'listings' : `${filters.kind}s`;
        const mode = filters.mode === 'all' ? '' : ` ${{ online: 'online', 'in-person': 'in person', hybrid: 'in a hybrid format' }[filters.mode]}`;
        $('ex-empty-text').textContent = `No ${kind}${mode} right now. Nothing is shown in their place.`;
      }
      if (!animate || reduced()) return;
      shown.forEach(card => {
        const first = before.get(card);
        const last = card.getBoundingClientRect();
        if (first) {
          const dx = first.left - last.left; const dy = first.top - last.top;
          if (dx || dy) card.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2,.7,.2,1)' });
        } else {
          card.animate([{ opacity: 0, transform: 'scale(.94) translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: 80 + entering.indexOf(card) * 50, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' });
        }
      });
    };
    if (!animate || reduced() || !leaving.length) { finish(); return; }
    Promise.all(leaving.map(card => card.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }], { duration: 180, easing: 'ease-in' }).finished))
      .then(finish, finish);
  }

  const setFilter = (group, value) => {
    filters[group] = value;
    document.querySelectorAll(`[data-${group}]`).forEach(button => button.setAttribute('aria-pressed', String(button.dataset[group] === value)));
    applyFilters(true);
  };
  document.querySelectorAll('[data-kind]').forEach(button => button.addEventListener('click', () => setFilter('kind', button.dataset.kind)));
  document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => setFilter('mode', button.dataset.mode)));
  $('ex-clear').addEventListener('click', () => {
    filters.search=''; $('ex-search').value='';
    setFilter('kind', 'all'); setFilter('mode', 'all');
  });

  /* Staggered entrance as cards reach the viewport. */
  let observer = null;
  function observeCard(card) {
    if (!observer) { card.classList.add('is-in'); return; }
    observer.observe(card);
  }
  if ('IntersectionObserver' in window && !reduced()) {
    document.body.classList.add('ex-motion');
    observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-in');
      observer.unobserve(entry.target);
    }), { threshold: 0.12 });
  }

  /* -------------------------------------------------------- my registrations */

  function renderMine() {
    renderOutdoorBookings();
    const list = $('ex-mine-list');
    const entries = account.allRegistrations().filter(entry => entry.listing && (demoApplications || !['initiative','session'].includes(entry.listing.kind)))
      .sort((a, b) => (a.status === 'cancelled') - (b.status === 'cancelled') || a.listing.startDate.localeCompare(b.listing.startDate));
    const outdoorEntries=activityRegistrations();
    const sessionEntries = mySessions.map(({session,registration})=>{
      const fact = myAttendance.find(row=>row.registrationId === registration.id);
      return `<li class="ex-mine-item" data-session-registration="${esc(registration.id)}">
        <div><strong>${esc(session.title)}</strong><small>${esc(session.organizer)} · ${esc(sessionApi.sessionMode(registration.mode))} · ${esc(sessionApi.sessionWhen(session))}
        ${fact?.attendanceRequired ? ' · '+esc(attendanceApi.attendanceLabel(fact.status,fact.excuse?.status)) : ''}</small></div>
        <div class="ex-mine-actions">${appChip(registration.status)}<button type="button" class="ex-card-link" data-open="${esc(session.id)}" data-sql-session-link>View session</button></div></li>`;
    }).join('');
    if (!entries.length && !outdoorEntries && !sessionEntries && !sessionHistoryError) {
      list.innerHTML = '<li><p class="ex-mine-empty">You haven’t registered for anything yet. When you do, it appears here with its real status.</p></li>';
      return;
    }
    list.innerHTML = entries.map(entry => {
      const item = entry.listing;
      const attended = entry.attendance?.length ? ` · attended ${entry.attendance.length} ${entry.attendance.length === 1 ? 'part' : 'parts'} (organiser-confirmed)` : '';
      return `<li class="ex-mine-item${entry.status === 'cancelled' ? ' is-cancelled' : ''}">
        <div><strong>${esc(item.title)}</strong><small>${esc(item.kindLabel)} · ${esc(when(item))} · ${esc(where(item))}${entry.reference ? ` · ${esc(entry.reference)}` : ''}${esc(attended)}</small></div>
        <div class="ex-mine-actions">${statusChip(entry.status)}<button type="button" class="ex-card-link" data-open="${item.id}" aria-label="${esc(`View ${item.title}`)}">View</button></div>
      </li>`;
    }).join('')+sessionEntries+outdoorEntries+(sessionHistoryError ? '<li class="ex-error" role="alert">'+esc(sessionHistoryError)+'</li>' : '');
  }

  /* -------------------------------------------------------------- the sheet */

  const sheet = $('ex-sheet');
  const panel = $('ex-sheet-panel');
  const body = $('ex-sheet-body');
  let openedFrom = null;
  let current = null;
  let draft = {};

  let sheetRequest = 0;
  async function openSheet(id, origin, isSession = origin?.hasAttribute('data-sql-session-link'),
    isOutdoor = origin?.hasAttribute('data-sql-outdoor-link'), bookingId = origin?.dataset.booking) {
    const operation = ++sheetRequest;
    const fromSql = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
    if (fromSql && isOutdoor) {
      try {
        const data = await outdoorApi('/discover/'+encodeURIComponent(id));
        if (operation !== sheetRequest) return;
        const booking = bookingId ? data.bookings.find(row=>row.id === bookingId) : data.bookings[0];
        let evidence, evidenceError;
        if (booking) {
          try {
            outdoorAttendanceDisplay ||= await import('../../../workspaces/attendance-api.js');
            evidence = await outdoorApi('/attendance/'+id+'/mine/'+booking.id);
          } catch (error) { evidenceError = error.message; }
        }
        if (operation !== sheetRequest) return;
        current = {...sqlOutdoor(data.activity),participation:data,bookingId,evidence,evidenceError};
        history.replaceState(history.state,'','#experience='+id+(bookingId ? '&booking='+encodeURIComponent(bookingId) : ''));
      } catch (error) { if (operation === sheetRequest) outdoorError(error.message); return; }
    } else if (fromSql && isSession) {
      try {
        const details = await sessionApi.sessionRequest('/discover/'+encodeURIComponent(id));
        if (operation !== sheetRequest) return;
        current = {...sqlSession(details.session),details};
        history.replaceState(history.state,'','#session='+id);
      } catch (error) { if (operation === sheetRequest) sessionError(error.message); return; }
    } else if (fromSql) {
      try {
        const item = sqlItem(await requestInitiatives(id));
        if (operation !== sheetRequest) return;
        current = item;
        history.replaceState(history.state,'','#initiative='+item.id);
      } catch (error) {
        if (operation === sheetRequest) initiativeError(error.message);
        return;
      }
    } else {
      current = liveById(id) || account.listingById(id);
      if (!demoApplications && current?.kind === 'initiative') return;
    }
    if (!current) return;
    openedFrom = origin || null;
    draft = {};
    showDetail();
    if (!sheet.open) sheet.showModal();
    $('ex-sheet-close').focus();
    if (reduced() || !origin) return;
    // Grow out of the card: start at the card's box, end at the sheet's.
    const from = origin.closest('.ex-card, .ex-mine-item')?.getBoundingClientRect();
    const to = panel.getBoundingClientRect();
    if (!from) return;
    panel.animate([
      { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`, opacity: 0.4 },
      { transform: 'none', opacity: 1 }
    ], { duration: 420, easing: 'cubic-bezier(.2,.7,.2,1)' });
    body.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: 160, fill: 'backwards' });
  }

  function closeSheet() {
    sheetRequest++;
    if (['sql','sql-session','sql-outdoor'].includes(current?.listing)) history.replaceState(history.state,'',location.pathname+location.search);
    const done = () => { sheet.close(); openedFrom?.focus?.(); };
    if (reduced()) { done(); return; }
    panel.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(24px)' }], { duration: 200, easing: 'ease-in' }).finished.then(done, done);
  }
  $('ex-sheet-close').addEventListener('click', closeSheet);
  sheet.addEventListener('cancel', event => { event.preventDefault(); closeSheet(); });
  sheet.addEventListener('click', event => { if (event.target === sheet) closeSheet(); });

  const view = html => {
    body.innerHTML = `<div class="ex-view">${html}</div>`;
    body.scrollTop = 0;
  };
  /**
   * One detail layout for every kind of listing: a readable article on the
   * left and a short "at a glance" panel with the single next action on the
   * right (stacked on narrow screens). Only presentation lives here.
   */
  const fmtDay = key => key ? fmt.date(Account.parse(key), { weekday: true }) : '';
  const dateRange = (from, to) => !from ? '' : !to || to === from ? fmt.date(Account.parse(from), { weekday: true, year: true }) : `${fmt.date(Account.parse(from))} – ${fmt.date(Account.parse(to), { year: true })}`;
  const tip = (label, text) => window.DeepSproutUI ? window.DeepSproutUI.help(label, text) : '';
  const frame = ({ wrap, media, kind, badge, title, by, lead, facts, action, sections, foot }) => `<div ${wrap}>
      <header class="exd-hero${media ? ' has-media' : ''}">${media ? `<img src="${media.src}" alt="${esc(media.alt || '')}">` : `<span class="exd-hero-glyph" aria-hidden="true">${icon(kind.icon)}</span>`}</header>
      <div class="exd-head">
        <div class="exd-tags"><span class="ex-kind">${icon(kind.icon)}${esc(kind.label)}</span>${badge || ''}</div>
        <h2 id="sheet-title">${esc(title)}</h2>
        <p class="exd-by">${by}</p>
      </div>
      <div class="exd-grid">
        <div class="exd-main">
          ${lead ? `<p class="exd-lead">${esc(lead)}</p>` : ''}
          ${sections.filter(Boolean).join('')}
          ${foot ? `<p class="exd-foot">${foot}</p>` : ''}
        </div>
        <aside class="exd-aside" aria-label="At a glance">
          <dl class="exd-facts">${facts.filter(([, v]) => v).map(([k, v, i]) => `<div><dt>${i ? icon(i) : ''}${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>
          <div class="ex-sheet-actions exd-action">${action}</div>
        </aside>
      </div>
    </div>`;
  const section = (heading, html, extra = '') => html ? `<section class="exd-section"><h3>${esc(heading)}${extra}</h3>${html}</section>` : '';

  const steps = stage => `<ol class="ex-steps" aria-label="Registration steps">${['Your details', 'Review', 'Done'].map((label, index) =>
    `<li class="${index < stage ? 'is-done' : index === stage ? 'is-now' : ''}"${index === stage ? ' aria-current="step"' : ''}>${label}</li>`).join('')}</ol>`;

  function showDetail() {
    if (current?.listing === 'sql-outdoor') { showSqlOutdoor(); return; }
    if (current?.listing === 'sql-session') { showSqlSession(); return; }
    if (current?.listing === 'sql') { showSqlInitiative(); return; }
    if (current?.listing === 'outdoor') { showActivityDetail(); return; }
    if (current?.listing === 'live') { showLiveDetail(); return; }
    const item = current;
    const place = places(item);
    const outcome = account.registrationOutcome(item.id);
    const mine = item.mine;
    const parts = item.components.length
      ? `<h3>Its parts — each registered separately</h3><ul class="ex-parts">${item.components.map(part =>
        `<li><span>${esc(part.title)}<br><small>${esc(part.type)}</small></span><small>${esc(fmt.date(part.date, { weekday: true }))}</small></li>`).join('')}</ul>`
      : '';
    let action;
    if (mine) {
      action = `${statusChip(mine.status)}<span class="ex-muted">You registered ${esc(fmt.date(mine.registeredOn))}${mine.reference ? ` · ${esc(mine.reference)}` : ''}</span>
        ${item.past ? '' : '<button type="button" class="ex-button is-danger" data-act="cancel">Cancel registration</button>'}`;
    } else if (item.past) {
      action = '<span class="ex-muted">This has finished.</span>';
    } else {
      const label = outcome === 'waitlisted' ? 'Join the waiting list' : outcome === 'pending' ? 'Request a place' : item.kind === 'initiative' ? 'Join the initiative' : item.kind === 'competition' ? 'Enter the competition' : 'Register';
      action = `<button type="button" class="ex-button" data-act="start">${esc(label)} ${icon('i-arrow')}</button>
        <span class="ex-muted">${outcome === 'waitlisted' ? 'No place is held until one opens.' : outcome === 'pending' ? 'The organiser confirms places.' : 'Confirmed straight away.'}</span>`;
    }
    view(frame({
      wrap: 'data-listing-view="detail"',
      media: item.image ? { src: `${root}${esc(item.image)}`, alt: item.imageAlt } : null,
      kind: { icon: KIND_ICON[item.kind], label: item.kindLabel },
      badge: trust(item),
      title: item.title,
      by: `Organized by <strong>${esc(item.organizer)}</strong>${item.listing === 'verified' ? ' · organiser verified by DeepSprout' : ' · sample listing in this preview'}`,
      lead: item.summary,
      facts: [
        ['When', esc(when(item)), 'i-calendar'],
        ['Where', esc(item.mode === 'online' ? 'Online — link on your registration' : item.mode === 'hybrid' ? `${item.venue}, or online` : item.venue), item.mode === 'online' ? 'i-globe' : 'i-pin'],
        ['Places', esc(place.text), 'i-users'],
        ['Confirmation', item.approval === 'organiser' ? 'The organiser approves places' : 'Automatic', 'i-check']
      ],
      action: `<div class="exd-action-row">${action}</div>`,
      sections: [
        section('What it’s for', `<ul class="exd-list">${item.objectives.map(objective => `<li>${esc(objective)}</li>`).join('')}</ul>`),
        section('Who can join', `<p>${esc(item.eligibility)}</p>`),
        item.components.length ? section('Its parts', `<ol class="exd-timeline">${item.components.map(part => `<li><span class="exd-when">${esc(fmtDay(part.date))}</span><strong>${esc(part.title)}</strong><small>${esc(part.type)}</small></li>`).join('')}</ol>`, tip('parts', 'Each part is registered separately, with its own date and places.')) : '',
        `<div class="ex-commit exd-commit"><p><strong>What registering commits you to.</strong> ${esc(item.commitment)}</p></div>`
      ],
      foot: `Times in ${esc(item.timezone)}`
    }));
    body.querySelector('[data-act="start"]')?.addEventListener('click', showForm);
    const cancel = body.querySelector('[data-act="cancel"]');
    cancel?.addEventListener('click', () => {
      // Two steps, inline: never a one-click destructive action.
      if (cancel.dataset.armed !== '1') {
        cancel.dataset.armed = '1';
        cancel.textContent = 'Yes, cancel — release my place';
        cancel.insertAdjacentHTML('afterend', '<button type="button" class="ex-button is-quiet" data-act="keep">Keep it</button>');
        body.querySelector('[data-act="keep"]').addEventListener('click', showDetail);
        body.querySelector('[data-act="keep"]').focus();
        return;
      }
      account.mutate({ type: 'registration.cancel', opportunityId: item.id });
      current = account.listingById(item.id);
      showDetail();
    });
  }

  function sqlAvailability(item) {
    if (item.status === 'Suspended') return 'Initiative publication suspended';
    return item.registration === 'Closed' ? 'Applications closed' :
      item.registration === 'Upcoming' ? 'Applications scheduled for '+fmtDay(item.registrationOpen) :
      item.seatsLeft ? `${item.seatsLeft} of ${item.capacity} student seats open` : 'All student seats are taken';
  }

  function showSqlInitiative() {
    const item=current;
    const ages = item.minAge != null || item.maxAge != null
      ? ' · Ages '+(item.minAge ?? 'any')+'–'+(item.maxAge ?? 'any') : '';
    const delivery = sessionApi?.sessionMode(item.participationMode) || item.participationMode;
    const dates = [item.registrationOpen,item.registrationClose].map(fmtDay).filter(Boolean).join(' – ');
    const mine = myApplication(item.id);
    const canApply = signedIn && !applicationsError && item.applicationFormAvailable && item.registration === 'InWindow'
      && !cannotReapply.includes(mine?.status);
    view(frame({
      wrap:'data-sql-initiative="'+esc(item.id)+'"',
      media:item.image ? {src:root+item.image,alt:item.imageAlt} : null,
      kind:{icon:'i-flag',label:'Initiative'},badge:item.historical ? 'Historical Initiative' : trust(item),
      title:item.title,by:'Organized by <strong>'+esc(item.organizer)+'</strong>',lead:item.summary,
      facts:[['When',esc(when(item)),'i-calendar'],['Initiative Delivery Mode',esc(delivery),'i-globe'],
        ['Capacity',esc(item.capacity)+' students','i-users'],['Application window',esc(dates || 'No dates listed'),'i-clock']],
      action:`<p class="ex-muted">${esc(sqlAvailability(item))}</p>${mine ? appChip(mine.status) : ''}
        ${canApply ? '<button type="button" class="ex-button" data-act="apply">Apply to join '+icon('i-arrow')+'</button>' : ''}
        ${mine ? '<button type="button" class="ex-button is-quiet" data-act="my-initiatives">See My Initiatives</button>' : ''}
        ${applicationsError ? '<p class="ex-error" role="alert">'+esc(applicationsError)+'</p>' : ''}
        ${!item.applicationFormAvailable ? '<p class="ex-muted">This Initiative’s registration form is unavailable here.</p>' : ''}`,
      sections:[
        section('What it’s for',[item.objective,item.description].filter(Boolean).map(text=>'<p>'+esc(text)+'</p>').join('')),
        section('Who can join','<p>'+esc(item.audience+ages)+'</p>'+
          [item.country==='Other'?item.countryOther:item.country,item.requirements].filter(Boolean).map(text=>'<p>'+esc(text)+'</p>').join('')),
        section('Components',item.components?.length ? '<ul class="exd-list">'+item.components.map(component=>
          '<li><strong>'+esc(component.title)+'</strong> · '+esc(component.type)+
          (component.date?' · '+esc(fmtDay(component.date)+' · '+component.time+'–'+component.endTime+' · '+component.format):'')+
          (component.description?'<p>'+esc(component.description)+'</p>':'')+'</li>').join('')+'</ul>' : ''),
        section('Sessions & workshops',initiativeSessions(item.id)),
        section('Outdoor Activities',item.activities?.length ? '<ul class="ex-session-list">'+item.activities.map(activity=>
          `<li class="ex-session"><strong>${esc(activity.title)}</strong><button type="button" class="ex-button is-quiet ex-small"
            data-open="${esc(activity.id)}" data-sql-outdoor-link>View activity</button></li>`).join('')+'</ul>' : ''),
        section('Participation rules',[item.consent,item.completion,item.withdrawal].filter(Boolean).map(text=>'<p>'+esc(text)+'</p>').join(''))
      ],foot:'Times in '+esc(item.timezone)
    }));
    body.querySelector('[data-act="apply"]')?.addEventListener('click', showLiveForm);
    body.querySelector('[data-act="my-initiatives"]')?.addEventListener('click', goToMyInitiatives);
  }

  function initiativeSessions(initiativeId) {
    const sessions = publishedSessions.filter(item=>item.initiativeId === initiativeId);
    return sessions.length ? '<ul class="ex-session-list">'+sessions.map(item=>
      `<li class="ex-session"><strong>${esc(item.title)}</strong><small>${esc(when(item))}</small>
        <button type="button" class="ex-button is-quiet ex-small" data-open="${esc(item.id)}" data-sql-session-link>View session</button></li>`).join('')+'</ul>' : '';
  }

  function showSqlSession() {
    const item = current;
    const {session,registration,eligible,consent,meetingLink} = item.details;
    const fact = myAttendance.find(row=>row.registrationId === registration?.id);
    const modes = sessionApi.sessionModes(session).filter(row=>row.remaining !== 0);
    const signIn = '/src/pages/auth/login/login.html?returnUrl='+encodeURIComponent(location.pathname+location.search+'#session='+session.id);
    const registrationForm = !signedIn ? `<a class="ex-button" href="${esc(signIn)}">Sign in to register</a>` :
      !eligible ? '<p class="ex-muted">Your Initiative application must be accepted before you can register.</p>' :
      session.registrationState !== 'Open' ? '' :
      `<form class="ex-form" data-live-session-register data-request-id="${crypto.randomUUID()}">
        <label class="ex-field">Participation mode<select name="mode">${modes.map(({mode})=>
          `<option value="${mode}">${esc(sessionApi.sessionMode(mode))}</option>`).join('')}</select></label>
        <label class="ex-consent"><input type="checkbox" name="consent" required><span>${esc(consent)}</span></label>
        <button type="submit" class="ex-button">Register for this session</button></form>`;
    view(frame({wrap:'data-sql-session="'+esc(session.id)+'"',kind:{icon:'i-calendar',label:'Session / Workshop'},badge:trust(item),
      title:session.title,by:'Organized by <strong>'+esc(session.organizer)+'</strong>',
      lead:session.description,
      facts:[['When',esc(when(item)),'i-calendar'],['Where',esc(registration?.mode === 'Online' ? 'Online' : where(item)),'i-pin'],
        ['Seats',esc(sessionApi.modeSeats(session)),'i-users'],['Registration',esc(session.registrationState),'i-clock'],
        ...(session.hostName ? [['Session Host',esc(session.hostName),'i-users']] : [])],
      sections:[section('Initiative',`<button type="button" class="ex-button is-quiet ex-small" data-open="${esc(session.initiativeId)}">${esc(session.initiative)}</button>`),
        registration?.mode !== 'Online' && session.venue ? section('Venue and arrival',sessionApi.venueMarkup(session)) : '',
        session.cancelReason ? section('Cancellation','<p>'+esc(session.cancelReason)+'</p>') : '',
        fact?.attendanceRequired ? section('Attendance and excuse','<div data-live-participant-attendance>'+
          attendanceApi.participantAttendance(fact,'ex-button')+'</div>') :
          registration && attendanceError ? section('Attendance','<p class="ex-error" role="alert">'+esc(attendanceError)+'</p>') : ''],
      action:(registration ? '<div>'+appChip(registration.status)+' · '+esc(sessionApi.sessionMode(registration.mode))+'</div>' : '')+
        (sessionApi.sessionAccessStatus(item.details) ? '<p>'+esc(sessionApi.sessionAccessStatus(item.details))+'</p>' : '')+
        (meetingLink ? `<a class="ex-button" href="${sessionApi.joinSession(session.id)}" target="_blank" rel="noopener noreferrer">Join Session</a>` : '')+
        (registration?.canCancel ? '<button type="button" class="ex-button is-quiet" data-live-session-cancel>Cancel registration</button>' : '')+
        (!registration || registration.status === 'Cancelled' ? registrationForm : '')+
        '<p class="ex-error" role="alert" data-live-session-error hidden></p>'}));
    body.querySelector('[data-live-session-register]')?.addEventListener('submit',event=>{
      event.preventDefault();
      const form = event.currentTarget;
      changeSessionRegistration(form.querySelector('button'),session,()=>
        sessionApi.registerSession(session,form.elements.mode.value,form.elements.consent.checked,form.dataset.requestId));
    });
    body.querySelector('[data-live-session-cancel]')?.addEventListener('click',event=>
      changeSessionRegistration(event.currentTarget,session,()=>sessionApi.cancelSessionRegistration(session.id,registration.id)));
    attendanceApi?.bindParticipantAttendance(body.querySelector('[data-live-participant-attendance]'),fact,async ()=>{
      await loadMySessions();
      renderMine();
      if (sheet.open && current?.id === session.id) showSqlSession();
    });
  }

  async function changeSessionRegistration(button,session,save) {
    const error = body.querySelector('[data-live-session-error]');
    error.hidden = true;
    button.disabled = true;
    try {
      await save();
      await Promise.all([loadSessions(),loadMySessions()]);
      renderGrid();
      renderMine();
      renderMyInitiatives();
      if (sheet.open && current?.id === session.id) await openSheet(session.id,openedFrom,true);
    } catch (failure) { error.textContent = failure.message; error.hidden = false; }
    finally { button.disabled = false; }
  }

  function showForm() {
    const item = current;
    const outcome = account.registrationOutcome(item.id);
    const profile = account.profile();
    view(`<div style="height:var(--space-22)"></div>
      <p class="ex-eyebrow">${outcome === 'waitlisted' ? 'Waiting list' : 'Registration'}</p>
      <h2 id="sheet-title">${esc(item.title)}</h2>
      ${steps(0)}
      <form class="ex-form" id="ex-form" novalidate>
        <label class="ex-field"><span>Your name</span><input name="name" autocomplete="name" required value="${esc(draft.name ?? profile.name ?? '')}"></label>
        <label class="ex-field"><span>Email for updates</span><input name="email" type="email" autocomplete="email" required value="${esc(draft.email ?? profile.email ?? '')}" placeholder="you@example.com"></label>
        ${item.mode === 'hybrid' ? `<label class="ex-field"><span>How will you join?</span><select name="attend"><option value="in-person"${draft.attend === 'online' ? '' : ' selected'}>In person — ${esc(item.venue)}</option><option value="online"${draft.attend === 'online' ? ' selected' : ''}>Online</option></select></label>` : ''}
        ${item.kind === 'experience' ? `<label class="ex-field"><span>Anything the organiser should know (optional)</span><textarea name="note" rows="3" placeholder="Access needs, dietary needs…">${esc(draft.note || '')}</textarea></label>` : ''}
        <label class="ex-consent"><input type="checkbox" name="consent"${draft.consent ? ' checked' : ''} required><span>I understand what this ${outcome === 'waitlisted' ? 'waiting-list place' : 'registration'} commits me to: ${esc(item.commitment)}</span></label>
        <p class="ex-error" id="ex-form-error" role="alert" hidden></p>
        <div class="ex-sheet-actions">
          <button type="button" class="ex-button is-quiet" data-act="back">${icon('i-back')} Back</button>
          <button type="submit" class="ex-button">Review ${icon('i-arrow')}</button>
        </div>
      </form>`);
    const form = $('ex-form');
    form.elements.namedItem('name').focus();
    body.querySelector('[data-act="back"]').addEventListener('click', showDetail);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const fields = form.elements;
      draft = {
        name: fields.namedItem('name').value.trim(),
        email: fields.namedItem('email').value.trim(),
        attend: fields.namedItem('attend')?.value,
        note: fields.namedItem('note')?.value.trim(),
        consent: fields.namedItem('consent').checked
      };
      const error = $('ex-form-error');
      const problem = !draft.name ? 'Add your name.' : !/^\S+@\S+\.\S+$/.test(draft.email) ? 'Add an email address the organiser can reach.' : !draft.consent ? 'Tick the box to confirm you understand what this commits you to.' : '';
      if (problem) { error.textContent = problem; error.hidden = false; return; }
      showReview();
    });
  }

  function showReview() {
    const item = current;
    const outcome = account.registrationOutcome(item.id);
    const rows = [
      ['What', `${item.kindLabel}: ${item.title}`],
      ['Organized by', item.organizer],
      ['When', `${when(item)} · ${item.timezone}`],
      ['Where', draft.attend === 'online' || item.mode === 'online' ? 'Online' : item.venue],
      ['Name', draft.name],
      ['Email', draft.email],
      ['Result', outcome === 'waitlisted' ? 'Waiting list — no place held yet' : outcome === 'pending' ? 'Request sent to the organiser — pending' : 'Confirmed straight away']
    ];
    if (draft.note) rows.push(['Note to organiser', draft.note]);
    view(`<div style="height:var(--space-22)"></div>
      <p class="ex-eyebrow">Review</p>
      <h2 id="sheet-title">Check before you confirm</h2>
      ${steps(1)}
      <dl class="ex-review">${rows.map(([term, value]) => `<div><dt>${esc(term)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
      ${item.kind === 'initiative' ? '<div class="ex-commit"><p><strong>Joining does not book its sessions.</strong> Each talk, workshop and trip asks you separately.</p></div>' : ''}
      <div class="ex-sheet-actions">
        <button type="button" class="ex-button is-quiet" data-act="edit">${icon('i-back')} Edit details</button>
        <button type="button" class="ex-button" data-act="confirm">${outcome === 'waitlisted' ? 'Join the waiting list' : outcome === 'pending' ? 'Send my request' : 'Confirm registration'} ${icon('i-check')}</button>
      </div>`);
    body.querySelector('[data-act="edit"]').addEventListener('click', showForm);
    body.querySelector('[data-act="confirm"]').addEventListener('click', confirmRegistration);
  }

  function confirmRegistration() {
    const item = current;
    const status = account.registrationOutcome(item.id);
    const ref = reference(item, account.todayKey);
    account.mutate({
      type: 'registration.add',
      registration: {
        opportunityId: item.id, registeredOn: account.todayKey, status, reference: ref,
        attend: draft.attend || item.mode, note: draft.note || '', attendance: [], completion: null
      }
    });
    current = account.listingById(item.id);
    showDone(status, ref);
  }

  function calendarLink(item, ref) {
    const stamp = date => date.replace(/-/g, '');
    const [hours, minutes] = item.startTime.split(':');
    const start = `${stamp(item.startDate)}T${hours}${minutes}00`;
    const end = item.durationMinutes
      ? `DURATION:PT${item.durationMinutes}M`
      : `DTEND;VALUE=DATE:${stamp(Account.keyOf(Account.addDays(item.end, 1)))}`;
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//DeepSprout//Explore//EN', 'BEGIN:VEVENT',
      `UID:${ref}@deepsprout`, `DTSTAMP:${stamp(account.todayKey)}T000000Z`, `DTSTART;TZID=Asia/Amman:${start}`, end,
      `SUMMARY:${item.title}`, `LOCATION:${item.mode === 'online' ? 'Online' : item.venue}`,
      `DESCRIPTION:Booking reference ${ref}. Organized by ${item.organizer}.`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    return `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`;
  }

  function showDone(status, ref) {
    const item = current;
    const title = { confirmed: item.kind === 'initiative' ? 'You’ve joined' : item.kind === 'competition' ? 'You’re entered' : 'You’re registered', pending: 'Request sent', waitlisted: 'You’re on the waiting list' }[status];
    const next = [];
    if (status === 'pending') next.push(`The organiser reviews requests and confirms places. It isn’t a booking until they do — you’ll see it change to Confirmed in My registrations.`);
    if (status === 'waitlisted') next.push('No place is held yet. If one opens you’re offered it in order, and have 24 hours to accept.');
    if (item.kind === 'initiative') next.push('Joining does not book its sessions. Each part has its own registration, capacity and date.');
    if (item.mode !== 'in-person' && status === 'confirmed') next.push('The online link appears on your registration an hour before it starts.');
    if (item.mode !== 'online' && status === 'confirmed') next.push(`Arrive ten minutes early at ${item.venue}.`);
    if (item.kind === 'competition') next.push(`Submit your entry before ${fmt.date(item.end, { weekday: true })}. Entering is not winning.`);
    next.push('Attendance is confirmed by the organiser on the day — and attending is not the same as completing.');
    view(`<div class="ex-done">
      ${steps(2)}
      <span class="ex-done-mark" data-status="${status}">${icon(status === 'confirmed' ? 'i-check' : status === 'pending' ? 'i-hourglass' : 'i-clock')}</span>
      <h2 id="sheet-title">${esc(title)}</h2>
      <p>${esc(item.title)} · ${esc(when(item))}</p>
      <div>${statusChip(status)}</div>
      <div class="ex-ref" aria-label="${esc(`Booking reference ${ref}`)}">${esc(ref)}</div>
      <dl class="ex-review">
        <div><dt>When</dt><dd>${esc(when(item))} · ${esc(item.timezone)}</dd></div>
        <div><dt>Where</dt><dd>${esc(draft.attend === 'online' || item.mode === 'online' ? 'Online' : item.venue)}</dd></div>
        <div><dt>Organized by</dt><dd>${esc(item.organizer)}</dd></div>
      </dl>
      <h3>What happens next</h3>
      <ul class="ex-next">${next.map(line => `<li>${icon('i-arrow')}<span>${esc(line)}</span></li>`).join('')}</ul>
      <div class="ex-sheet-actions">
        ${status === 'confirmed' ? `<a class="ex-button is-quiet" href="${calendarLink(item, ref)}" download="${esc(item.id)}.ics">${icon('i-download')} Add to calendar</a>` : ''}
        <button type="button" class="ex-button" data-act="mine">See my registrations ${icon('i-arrow')}</button>
      </div>
    </div>`);
    body.querySelector('[data-act="mine"]').addEventListener('click', () => {
      closeSheet();
      setTimeout(() => $('my-registrations').scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' }), 220);
    });
  }

  /* Outdoor Activity views read the same booking records as the organizing Institution and its Supervisors. */
  const outdoorBooking = id => myOutdoor.bookings.find(row=>row.activityId === id)?.booking;
  const outdoorMode = mode => ({InPerson:'In person',Online:'Online',Hybrid:'In person and online'})[mode] || mode;
  const outdoorTime = (iso, zone = 'Asia/Amman') => iso ?
    new Date(iso).toLocaleString('en-GB',{timeZone:zone,dateStyle:'medium',timeStyle:'short'})+' · '+zone : '';

  function renderOutdoorBookings() {
    const list = $('ex-outdoor-bookings'), notices = $('ex-outdoor-notices');
    if (!list || !notices) return;
    const button = (id,booking,label) => `<button type="button" class="ex-card-link" data-open="${esc(id)}"
      data-sql-outdoor-link data-booking="${esc(booking)}">${esc(label)}</button>`;
    list.innerHTML = myOutdoor.bookings.map(({activityId,name,title,booking,activityStatus})=>
      `<li class="ex-mine-item" data-live-booking="${esc(booking.id)}"><div><strong>${esc(title)}</strong><small>${esc(name)}
        ${activityStatus === 'Suspended' ? ' · Activity publication suspended' : ''}
        ${booking.canDecline ? ' · Held until '+esc(outdoorTime(booking.offerExpiresAtUtc)) : ''}</small></div>
        <div class="ex-mine-actions">${appChip(booking.status)}${button(activityId,booking.id,'View booking')}</div></li>`).join('') ||
      (outdoorHistoryError ? `<li class="ex-error" role="alert">${esc(outdoorHistoryError)}</li>` :
        `<li class="ex-mine-empty">${signedIn ? 'Your Outdoor Activity bookings and waiting-list places appear here.' : 'Sign in to view your bookings.'}</li>`);
    notices.innerHTML = myOutdoor.notices.length ? `<details><summary>Booking notices</summary><ol class="ex-mine-list">
      ${myOutdoor.notices.map(notice=>`<li class="ex-mine-item"><div><strong>${esc(notice.title)}</strong>
        <small>${esc(outdoorTime(notice.createdAtUtc))}</small></div><div class="ex-mine-actions">
        ${appChip(notice.templateCode.split('.').at(-1))}
        ${button(notice.activityId,notice.bookingId,'Open booking')}</div></li>`).join('')}</ol></details>` : '';
  }

  function outdoorEvidence(item) {
    if (item.evidenceError) return section('Attendance',`<p class="ex-error" role="alert">${esc(item.evidenceError)}</p>`);
    const evidence = item.evidence;
    if (!evidence || evidence.status !== 'Confirmed' && !evidence.sessions.length) return '';
    const rows = evidence.sessions.map(row=>`<li data-outdoor-attendance="${esc(row.sessionId)}">
      <strong>${esc(row.title)}</strong><p><span>${esc(row.available ? outdoorAttendanceDisplay.attendanceLabel(row.status) :
        'Verification unavailable')}</span>${row.available && row.needsSupervisor && row.status === 'NotRecorded' ? ' · Needs Supervisor' : ''}
      ${row.method ? ' · '+esc(outdoorAttendanceDisplay.attendanceMethod(row.method)) : ''}</p>
      ${row.available && row.mode === 'InPerson' && row.status === 'NotRecorded' ?
        `<p>Check-in opens ${esc(outdoorTime(row.opensAtUtc,row.timeZoneId))} and closes ${esc(outdoorTime(row.closesAtUtc,row.timeZoneId))}.</p>` : ''}
      ${row.canIssue ? '<button type="button" class="ex-button is-quiet" data-outdoor-pass>Show check-in pass</button><div data-outdoor-pass-result></div>' : ''}
      ${row.meetingLink ? `<a class="ex-button is-quiet" href="${esc(row.meetingLink)}" target="_blank" rel="noopener noreferrer">Open meeting invitation</a>` : ''}
      <p class="ex-error" data-outdoor-pass-error role="alert" hidden></p></li>`).join('');
    return section('Attendance',rows ? `<ul class="exd-list">${rows}</ul>` : '<p>Attendance verification is unavailable for this schedule.</p>')+
      (evidence.isCamp ? section('Camp completion',`<p>${esc(({Completed:'Verified completion',NotMet:'Criteria not met',
        Pending:'Pending verification',Unavailable:'Verification unavailable'})[evidence.completion])}</p>
        ${evidence.birdhousePending ? '<p>Birdhouse reward pending policy approval.</p>' : ''}`) : '');
  }

  function showSqlOutdoor() {
    const item = current, data = item.participation, details = item.details || {};
    const booking = item.bookingId ? data.bookings.find(row=>row.id === item.bookingId) : data.bookings[0];
    const active = data.bookings.some(row=>['Pending','Queued','Offered','Confirmed'].includes(row.status));
    const wait = item.window === 'Waiting list';
    const cost = outdoorPrice(item);
    const scheduled = (details.sessions || []).map(row=>`<li><span class="exd-when">${esc(fmtDay(row.date))} ·
      ${esc(row.time)}–${esc(row.endTime)}</span><strong>${esc(row.title)}</strong><small>${esc(row.format)}</small></li>`).join('');
    const form = data.canParticipate && !item.bookingId && !active && (item.window === 'Open' || wait) ?
      `<form class="ex-form" data-live-outdoor-book data-request-id="${crypto.randomUUID()}">
        <h3>${wait ? 'Join the waiting list' : 'Book a place'}</h3>
        ${item.minAge > 0 || item.maxAge != null ? '<label class="ex-field">Your age (self-reported)<input name="age" type="number" min="1" max="120" required></label>' : ''}
        <label class="ex-field">Participation mode<select name="mode">${item.modes.map(mode=>
          `<option value="${esc(mode)}">${esc(outdoorMode(mode))}</option>`).join('')}</select></label>
        <label class="ex-consent"><input name="eligibility" type="checkbox" required><span>I meet the published eligibility requirements.</span></label>
        <label class="ex-consent"><input name="consent" type="checkbox" required><span>${esc(details.consent)}</span></label>
        ${item.costKind === 'Paid' ? `<label class="ex-consent"><input name="price" type="checkbox" required><span>I acknowledge the price of ${esc(item.price)} ${esc(item.currency)}.</span></label>` : ''}
        <button class="ex-button" type="submit">${wait ? 'Join waiting list' : 'Confirm booking'}</button></form>` : '';
    const bookingView = booking ? `<section class="exd-booking" data-activity-booking="${esc(booking.id)}">
      <p class="exd-booking-head"><span>Your booking</span>${appChip(booking.status)}</p>
      <p class="exd-ref-line">Booking reference <strong class="ex-code">${esc(booking.id)}</strong></p>
      <details class="exd-terms"><summary>Agreed terms · version ${esc(booking.revisionNo)}</summary>
        <p>${esc(booking.consent || '')}</p><p>${esc(booking.cancellationPolicyRef || '')}</p><p>${esc(outdoorPrice(booking))}</p></details>
      ${booking.canDecline ? `<div class="exd-offer"><p>Your seat is held until ${esc(outdoorTime(booking.offerExpiresAtUtc,item.timeZoneId))}.</p>
        ${booking.canAccept ? '<button class="ex-button" type="button" data-live-outdoor-action="accept">Accept seat offer</button>' : ''}
        <button class="ex-button is-quiet" type="button" data-live-outdoor-action="decline">Decline offer</button></div>` : ''}
      ${booking.canCancel && !booking.canDecline ? `<button class="ex-button is-quiet" type="button" data-live-outdoor-action="cancel">${booking.status === 'Queued' ? 'Leave waiting list' : 'Cancel booking'}</button>` : ''}
      ${booking.cancelReason ? `<p>${esc(booking.cancelReason)}</p>` : ''}</section>` :
      item.bookingId ? '<p>This booking is unavailable to your account.</p>' : '';
    view(frame({wrap:'data-sql-outdoor="'+esc(item.id)+'"',kind:{icon:'i-tent',label:item.kindLabel},badge:trust(item),
      title:item.title,by:'Organized by <strong>'+esc(item.organizer)+'</strong>',summary:item.summary,
      facts:[['When',esc(when(item)+' · '+item.timeZoneId),'i-calendar'],['Where',esc(where(item)),'i-pin'],
        ['Availability',esc(outdoorAvailability(item)),'i-users'],['Price',esc(cost),'i-ticket']],
      sections:[
        item.initiativeId ? section('Linked Initiative',`<button type="button" class="ex-button is-quiet ex-small"
          data-open="${esc(item.initiativeId)}">View Initiative</button>`) : '',
        item.costKind === 'Paid' || booking?.costKind === 'Paid' ? '<p class="ex-muted">DeepSprout does not collect payment for this booking.</p>' : '',
        scheduled ? section('Schedule',`<ol class="exd-timeline">${scheduled}</ol>`) : '',
        section('Eligibility and consent',`<p>${esc(details.eligibility || item.audienceCode)}</p>
          <p>${esc(details.consent || '')}</p>${details.conditions ? `<p>${esc(details.conditions)}</p>` : ''}
          ${item.minAge > 0 || item.maxAge != null ? `<p>Eligible ages ${esc(item.minAge || 0)}–${esc(item.maxAge ?? 'any')}</p>` : ''}`),
        section('Safety and logistics',`<p>${esc(details.safety || '')}</p><p>${esc(details.contact || '')}</p>
          <p>${esc([details.meetingPoint,details.address,details.transport,details.accessibility].filter(Boolean).join(' · '))}</p>`),
        section('Booking terms',`<p>${esc(item.cancellationPolicyRef || '')}</p>
          ${item.window === 'Upcoming' && item.bookingOpensAtUtc ? `<p>Booking opens ${esc(outdoorTime(item.bookingOpensAtUtc,item.timeZoneId))}</p>` : ''}
          ${item.bookingClosesAtUtc ? `<p>Booking closes ${esc(outdoorTime(item.bookingClosesAtUtc,item.timeZoneId))}</p>` : ''}
          ${item.cancellationReason ? `<p>${esc(item.cancellationReason)}</p>` : ''}`),
        outdoorEvidence(item)
      ],action:bookingView+form+(!signedIn ? signInNote() : !data.canParticipate ? '<p>Individual access is required to book.</p>' : '')+
        '<p class="ex-error" data-live-outdoor-error role="alert" hidden></p>'}));
    body.querySelectorAll('[data-outdoor-pass]').forEach(button=>button.addEventListener('click',async ()=>{
      const row = button.closest('[data-outdoor-attendance]');
      const error = row.querySelector('[data-outdoor-pass-error]');
      error.hidden = true;
      button.disabled = true;
      try {
        const sessionId = row.dataset.outdoorAttendance;
        const result = await outdoorApi('/attendance/'+item.id+'/sessions/'+sessionId+'/bookings/'+booking.id+'/pass','POST');
        body.querySelectorAll('[data-outdoor-pass-result]').forEach(panel=>{ panel.innerHTML = ''; });
        row.querySelector('[data-outdoor-pass-result]').innerHTML = outdoorAttendanceDisplay.attendancePass(result);
      } catch (failure) { error.textContent = failure.message; error.hidden = false; }
      finally { button.disabled = false; }
    }));
    body.querySelector('[data-live-outdoor-book]')?.addEventListener('submit',event=>{
      event.preventDefault();
      const f = event.currentTarget;
      changeOutdoor(f.querySelector('button'),item,'/bookings',{
        requestId:f.dataset.requestId,revision:item.revision,mode:f.elements.mode.value,
        age:f.elements.age ? Number(f.elements.age.value) : null,eligibility:f.elements.eligibility.checked,
        consent:f.elements.consent.checked,joinWaitingList:wait,priceAcknowledged:!!f.elements.price?.checked
      });
    });
    body.querySelectorAll('[data-live-outdoor-action]').forEach(button=>button.addEventListener('click',()=>
      changeOutdoor(button,item,'/bookings/'+booking.id+'/'+button.dataset.liveOutdoorAction)));
  }

  async function changeOutdoor(button,item,path,payload) {
    button.closest('.ex-form, .exd-booking').inert = true;
    let message = '';
    try { await outdoorApi('/'+item.id+path,'POST',payload); }
    catch (error) { message = error.message; }
    finally { button.closest('.ex-form, .exd-booking').inert = false; }
    await loadOutdoor();
    renderGrid();
    renderMine();
    if (sheet.open && current === item) {
      await openSheet(item.id,null,false,true,item.bookingId);
      const alert = body.querySelector('[data-live-outdoor-error]');
      if (alert && message) { alert.textContent = message; alert.hidden = false; }
    }
  }

  function activityRegistrations(){
    const r=Repo(),me=r?.me();if(!me)return '';
    return r.selectors.myActivityBookings(r.read(),me.id).map(b=>`<li class="ex-mine-item" data-booking-id="${esc(b.id)}"><div><strong>${esc(b.experience.title)}</strong><small>${esc(b.experience.organizer)} · ${esc(b.id)} · ${esc(b.status)}</small></div><div class="ex-mine-actions">${appChip(b.status)}<button class="ex-card-link" data-open="${esc(b.experienceId)}">View booking</button></div></li>`).join('');
  }
  function showActivityDetail(){
    const r=Repo(),me=r?.me();current=liveById(current.id)||current;
    const e=current,b=r.selectors.myActivityBookings(r.read(),me?.id).filter(b=>b.experienceId===e.id).at(-1);
    const needsReconfirmation=b&&['Waitlisted','Seat Offered','Pending Approval'].includes(b.status)&&b.eligibility?.version!==e.version;
    const registered=b&&!['Cancelled','Rejected','Declined','Offer Expired'].includes(b.status);
    const bookingHtml=b?`<section class="exd-booking" data-activity-booking="${esc(b.id)}"><p class="exd-booking-head"><span>Your booking</span>${esc(b.status)}</p><p class="exd-ref-line">Booking reference <strong class="ex-code">${esc(b.id)}</strong></p>${b.terms?`<details class="exd-terms"><summary>Agreed terms · version ${b.terms.version}</summary><p>${esc(b.terms.consent)} · ${esc(b.terms.completion)} · ${esc(b.terms.cancellation)}</p><p>${esc(b.terms.cost?.type==='Paid'?`${b.terms.cost.price} ${b.terms.cost.currency} · simulated payment`:'Free')}</p></details>`:''}${b.offer?.status==='Offered'?`<div class="exd-offer"><p>A seat is held for you until ${esc(b.offer.expires)} · <span data-countdown="${esc(b.offer.expires)}">${esc(countdown(b.offer.expires))}</span></p>${e.canBook&&!needsReconfirmation?'<button class="ex-button" data-activity-action="accept">Accept seat offer</button>':''}<button class="ex-button is-quiet" data-activity-action="decline">Decline offer</button></div>`:''}
      ${b.status==='Waitlisted'?'<p class="ex-muted">You are on the waiting list. No place is held until one opens; you are then offered it in order.</p>':''}
      ${e.canAttend&&['Confirmed','Checked In','Completed'].includes(b.status)?e.sessions.filter(ss=>ss.format!=='Online'&&(b.sessionModes[ss.id]||b.mode)!=='Online').map(ss=>`<div class="ex-credential" data-session-id="${esc(ss.id)}">${passMarkup(ss.title, `${b.credential}|${ss.id}`, b.credential, `Session ${ss.id}`)}</div>`).join(''):''}
      ${b.attendance.length?`<ul class="exd-list">${b.attendance.map(a=>`<li>${esc(e.sessions.find(ss=>ss.id===a.sessionId)?.title||a.sessionId)}: ${esc(a.status)} · ${esc(a.method)}</li>`).join('')}</ul>`:''}
      ${b.completion?`<p>Camp completion: ${esc(b.completion.status)} · ${esc(b.completion.id)}</p>`:''}
      ${b.canCancel?'<button class="ex-button is-quiet" data-activity-action="cancel">Cancel booking</button>':''}</section>`:'';
    const formHtml=(!registered||needsReconfirmation)&&e.canBook&&me?`<form class="ex-form" data-activity-book><h3>${needsReconfirmation?'Reconfirm updated terms':e.remaining?'Book a place':'Join the waiting list'}</h3><label class="ex-field">Your age<input name="age" type="number" min="1" max="120" required></label><label class="ex-field">Participation mode<select name="mode">${(e.modes.includes('Hybrid')?['In-person','Online']:e.modes).map(m=>`<option>${esc(m)}</option>`).join('')}</select></label>${e.sessions.filter(ss=>ss.format==='Hybrid').map(ss=>`<label class="ex-field">${esc(ss.title)} mode<select name="mode-${esc(ss.id)}"><option>In-person</option><option>Online</option></select></label>`).join('')}${(e.participantForm?.questions||[]).map(q=>`<label class="ex-field">${esc(q.label)}${q.type==='choice'?`<select name="q-${esc(q.id)}" ${q.required?'required':''}><option value="">Choose</option>${q.options.map(o=>`<option>${esc(o)}</option>`).join('')}</select>`:`<input name="q-${esc(q.id)}" ${q.required?'required':''}>`}</label>`).join('')}<label class="ex-consent"><input name="consent" type="checkbox" required><span>${esc(e.consent)} · form/consent version ${e.participantForm?.version||1}</span></label>${e.cost?.type==='Paid'?`<label class="ex-consent"><input name="payment" type="checkbox" required><span>I understand the ${esc(costText(e))}.</span></label>`:''}<p class="ex-error" role="alert" hidden></p><button class="ex-button">${needsReconfirmation?'Reconfirm this booking':e.remaining?'Confirm booking':'Join waiting list'}</button></form>`:!me?signInNote():'';
    const completion=`${e.completion}${e.completionRule?.kind==='minimum'?` · at least ${e.completionRule.minimum} qualifying sessions`:''}${e.completionRule?.conditions?` · ${e.completionRule.conditions}`:''}`;
    view(frame({
      wrap:'data-activity-view="detail"',
      media:e.image?{src:`${root}${e.image}`,alt:e.imageAlt}:null,
      kind:{icon:'i-tent',label:e.kindLabel||'Outdoor Activity'},
      badge:trust(e),
      title:e.title,
      by:`Organized by <strong>${esc(e.organizer)}</strong> · verified institution`,
      lead:e.description,
      facts:[
        ['When',esc(dateRange(e.startDate,e.endDate)),'i-calendar'],
        ['Where',esc([e.venue,e.city].filter(Boolean).join(' · ')),'i-pin'],
        ['How',esc(e.modes.join(' · ')),'i-globe'],
        ['Places',e.canBook?`${e.remaining?`${esc(e.remaining)} ${e.remaining===1?'place':'places'} left`:'Full'}${e.waitlist?' · waiting list open':''}`:'Booking unavailable','i-users'],
        ['Cost',esc(costText(e)),'i-ticket']
      ],
      action:`${bookingHtml}${formHtml}<p class="ex-error" data-activity-error role="alert" hidden></p>`,
      sections:[
        section('Schedule',`<ol class="exd-timeline">${e.sessions.map(ss=>`<li><span class="exd-when">${esc(fmtDay(ss.date))} · ${esc(ss.time)}–${esc(ss.endTime)}</span><strong>${esc(ss.title)}</strong><small>${esc(ss.format)}${ss.needsSupervisor?' · Supervisor attends':''}</small></li>`).join('')}</ol>`),
        section('Who can join',`<p>${esc(e.eligibility||'Not specified')}</p>${e.accessibility?`<p class="ex-muted">Accessibility: ${esc(e.accessibility)}</p>`:''}`),
        `<div class="exd-safety"><h3>${icon('i-shield-check')}Safety and consent</h3><p>${esc(e.safety||'Not specified')}</p><p><strong>You agree:</strong> ${esc(e.consent||'Not specified')}</p>${e.contact?`<p class="ex-muted">Contact: ${esc(e.contact)}</p>`:''}</div>`,
        `<dl class="ex-review exd-terms-list"><div><dt>Address</dt><dd>${esc([e.venue,e.address,e.city].filter(Boolean).join(' · ')||'Not specified')}</dd></div><div><dt>Cancellation</dt><dd>${esc(e.cancellation||'Not specified')}</dd></div><div><dt>Completion ${tip('Garden growth from this experience','Verified Present or Late attendance may add one bounded rabbit to your Garden; verified Camp completion may add one bounded birdhouse. Booking and the QR code alone earn neither. Corrections update eligibility while keeping the original evidence.')}</dt><dd>${esc(completion)}</dd></div></dl>`
      ],
      foot:`Times in ${esc(e.timezone||'Asia/Amman')} · listing version ${e.version||1}`
    }));
    body.querySelector('[data-activity-book]')?.addEventListener('submit',event=>{
      event.preventDefault();const f=event.currentTarget;
      try{r.run(needsReconfirmation?'member.booking.reconfirm':'member.experience.book',{id:needsReconfirmation?b.id:undefined,experienceId:e.id,version:e.version||1,answers:Object.fromEntries((e.participantForm?.questions||[]).map(q=>[q.id,f.elements[`q-${q.id}`]?.value||''])),sessionModes:Object.fromEntries(e.sessions.filter(ss=>ss.format==='Hybrid').map(ss=>[ss.id,f.elements[`mode-${ss.id}`].value])),age:Number(f.elements.age.value),mode:f.elements.mode.value,consent:f.elements.consent.checked,paymentConfirmed:f.elements.payment?.checked});renderGrid();renderMine();showActivityDetail();}
      catch(error){const n=f.querySelector('.ex-error');n.textContent=error.message;n.hidden=false;}
    });
    body.querySelectorAll('[data-activity-action]').forEach(button=>button.addEventListener('click',()=>{
      try{const kind=button.dataset.activityAction;r.run(kind==='cancel'?'member.booking.cancel':`member.booking.offer.${kind}`,{id:kind==='cancel'?b.id:b.offer.id});renderGrid();renderMine();showActivityDetail();}
      catch(error){const n=body.querySelector('[data-activity-error]');n.textContent=error.message;n.hidden=false;}
    }));
  }

  /* ------------------------------------------- live Institution Initiatives */

  const costText = item => item.cost?.type === 'Paid' ? `${item.cost.price} ${item.cost.currency} · payment is simulated in this demo — nothing is charged` : 'Free';
  const modesText = item => item.modes.join(' · ');
  const liveRun = (action, payload) => Repo().run(action, payload);
  const signInNote = () => `<p class="ex-muted">You need a DeepSprout account to apply. <a class="ex-inline-link" href="${root}login.html">Log in</a> or <a class="ex-inline-link" href="${root}register.html">create an account</a>.</p>`;

  function showLiveDetail() {
    const item = current;
    const repo = Repo();
    const me = repo?.me();
    const mine = item.mine;
    const place = livePlaces(item);
    let action;
    if (mine && !['Withdrawn', 'Rejected', 'Declined', 'Expired'].includes(mine.status)) {
      action = `${appChip(mine.status)}<span class="ex-muted">Application <strong class="ex-code">${esc(mine.code)}</strong>${mine.position ? ` · position ${mine.position} on the waiting list` : ''}</span>
        <button type="button" class="ex-button is-quiet" data-act="my-initiatives">Open in My Initiatives ${icon('i-arrow')}</button>`;
    } else if (!me || !repo.canAct()) {
      action = signInNote();
    } else if (item.registration !== 'Open') {
      action = `<span class="ex-muted">${item.registration === 'Opens soon' ? `Applications open on ${esc(fmt.date(Account.parse(item.registrationOpen), { year: true }))}.` : 'Applications are closed for this initiative.'}</span>`;
    } else {
      action = `<button type="button" class="ex-button" data-act="apply">${item.full ? 'Apply — waiting list' : 'Apply to join'} ${icon('i-arrow')}</button>
        <span class="ex-muted">${item.full ? 'All seats are taken. Eligible applicants wait in order and are offered a seat when one opens.' : 'The institution reviews every application once.'}</span>`;
      if (mine) action += `<span class="ex-muted">Your previous application ${esc(mine.code)} is ${esc(APP_STATUS[mine.status]?.label.toLowerCase() || mine.status)}.</span>`;
    }
    const sessions = item.sessions.filter(ss => ss.status === 'Published');
    const policies = [['Admission', item.policies.admission], ['Waiting list', item.waitlist ? item.offerManual ? 'Seats are offered in order. The institution decides when an unaccepted offer ends.' : `Seats are offered in order and held for ${item.offerHours} hours.` : 'No waiting list.'], ['Withdrawal', item.withdrawal], ['Attendance', item.policies.attendance], ['Excuses', item.policies.excuse], ['Conduct', item.policies.discipline], ['Privacy', item.policies.privacy], ['Notices', item.policies.notifications]].filter(([, v]) => v);
    view(frame({
      wrap: 'data-live-view="detail"',
      media: item.image ? { src: `${root}${esc(item.image)}`, alt: item.imageAlt } : null,
      kind: { icon: 'i-flag', label: `Initiative · ${item.topic}` },
      badge: trust(item),
      title: item.title,
      by: `Organized by <strong>${esc(item.organizer)}</strong> · institution verified by DeepSprout`,
      lead: item.summary,
      facts: [
        ['When', esc(when(item)), 'i-calendar'],
        ['How', esc(modesText(item)), 'i-globe'],
        ['Where', esc([item.venue, item.modes.includes('Online') ? 'online' : ''].filter(Boolean).join(' · ') || 'Online'), 'i-pin'],
        ['Seats', esc(place.text), 'i-users'],
        ['Cost', esc(costText(item)), 'i-ticket'],
        ['Applications', `${esc(item.registration)}${item.registrationClose ? ` · close ${esc(fmt.date(Account.parse(item.registrationClose)))}` : ''}`, 'i-clock']
      ],
      action: `<div class="exd-action-row">${action}</div>`,
      sections: [
        section('What it’s for', `<p>${esc(item.objective)}</p>${item.description ? `<p>${esc(item.description)}</p>` : ''}`),
        section('Who can join', `<p>${esc(item.eligibility)}</p><p class="ex-muted">Eligible area: ${esc(item.coverage || item.country)}</p>`),
        item.requirements ? section('What it asks of you', `<p>${esc(item.requirements)}</p>`) : '',
        section('Its parts', `<ol class="exd-timeline">${item.components.map(part => `<li><span class="exd-when">${part.planned ? 'Planned' : 'Anytime'}</span><strong>${esc(part.title)}</strong><small>${esc(part.type)}${part.planned ? ' · details to follow' : ''}</small></li>`).join('')}${sessions.map(ss => `<li><span class="exd-when">${esc(fmtDay(ss.date))} · ${esc(ss.time)}</span><strong>${esc(ss.title)}</strong><small>Session · ${esc(ss.format)}</small></li>`).join('')}</ol>`, tip('initiative parts', 'Published sessions have their own registration and places. Planned parts will receive details later.')),
        outdoorLinks(item),
        `<div class="ex-commit exd-commit"><p><strong>Joining is not booking.</strong> Attendance is confirmed by a Supervisor on the day, and completion follows the published criteria: ${esc(item.policies.completion || 'see the institution’s rules')}.</p></div>`,
        `<details class="ex-policy ds-disclosure"><summary>Participation rules &amp; privacy</summary><dl class="ex-review">${policies.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl></details>`
      ],
      foot: `Times in ${esc(item.timezone)} · listing version ${esc(item.version)}`
    }));
    body.querySelector('[data-act="apply"]')?.addEventListener('click', showLiveForm);
    body.querySelector('[data-act="my-initiatives"]')?.addEventListener('click', () => { closeSheet(); setTimeout(() => $('my-initiatives').scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' }), 220); });
  }

  async function showLiveForm() {
    const item = current;
    const sql = item.listing === 'sql';
    const operation = sheetRequest;
    let me = Repo()?.me();
    if (sql) {
      try { me = await memberSession(); }
      catch (error) { if (operation === sheetRequest) initiativeError(error.message); return; }
      if (operation !== sheetRequest) return;
    }
    view(`<div style="height:var(--space-22)"></div>
      <p class="ex-eyebrow">Application</p>
      <h2 id="sheet-title">${esc(item.title)}</h2>
      ${steps(0)}
      <form class="ex-form" id="ex-live-form" novalidate>
        <p class="ex-muted">Applying as <strong>${esc(me.displayName || me.name)}</strong> · ${esc(me.email)}</p>
        <label class="ex-field"><span>Your age</span><input name="age" type="number" inputmode="numeric" min="1" max="120" required value="${esc(draft.age || '')}"><small>${esc(item.eligibility)}</small></label>
        ${item.modes.length > 1 ? sql ? '<p>Choose Online or Face-to-Face when registering for each session.</p>' : `<label class="ex-field"><span>How would you mostly take part?</span><select name="mode">${item.modes.map(m => `<option${draft.mode === m ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></label>` : ''}
        <label class="ex-field"><span>Why would you like to join? (optional)</span><textarea name="motivation" rows="3" maxlength="400">${esc(draft.motivation || '')}</textarea></label>
        ${item.cost?.type === 'Paid' ? `<div class="ex-commit"><p><strong>Paid initiative · ${esc(item.cost.price)} ${esc(item.cost.currency)}.</strong> Payment is simulated in this demo. No card is requested and nothing is charged.</p></div>` : ''}
        ${sql ? `<label class="ex-consent"><input type="checkbox" name="eligible"${draft.eligible ? ' checked' : ''} required><span>I meet the published eligibility requirements.${item.requirements ? ' '+esc(item.requirements) : ''}</span></label>` : ''}
        <label class="ex-consent"><input type="checkbox" name="consent"${draft.consent ? ' checked' : ''} required><span>${esc(item.consent || 'I agree to the participation terms.')}</span></label>
        <p class="ex-error" id="ex-form-error" role="alert" hidden></p>
        <div class="ex-sheet-actions">
          <button type="button" class="ex-button is-quiet" data-act="back">${icon('i-back')} Back</button>
          <button type="submit" class="ex-button">Review ${icon('i-arrow')}</button>
        </div>
      </form>`);
    const form = $('ex-live-form');
    form.elements.namedItem('age').focus();
    body.querySelector('[data-act="back"]').addEventListener('click', showDetail);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const f = form.elements;
      draft = { ...draft, age: f.namedItem('age').value, mode: f.namedItem('mode')?.value || item.modes[0],
        motivation: f.namedItem('motivation').value.trim(), consent: f.namedItem('consent').checked,
        eligible: f.namedItem('eligible')?.checked };
      const age = Number(draft.age);
      const outsideRange = age < (item.minAge || 0) ||
        (sql ? item.maxAge != null : Boolean(item.maxAge)) && age > item.maxAge;
      const problem = !Number.isInteger(age) || age < 1 || age > 120 ? 'Enter an age from 1 to 120.'
        : outsideRange ? `This initiative is for ages ${item.minAge || 0}–${item.maxAge ?? 'any'}.`
        : sql && !draft.eligible ? 'Confirm that you meet the published requirements.'
        : !draft.consent ? 'Tick the consent box to continue.' : '';
      const error = $('ex-form-error');
      if (problem) { error.textContent = problem; error.hidden = false; return; }
      showLiveReview();
    });
  }

  function showLiveReview() {
    const item = current;
    const sql = item.listing === 'sql';
    const rows = [['Initiative', item.title], ['Institution', item.organizer], ['When', `${when(item)} · ${item.timezone}`], ['Your age', draft.age], ['Participation', item.listing === 'sql' && item.mode === 'hybrid' ? 'Choose for each session' : draft.mode], ['Cost', costText(item)],
      ['What happens', sql ? 'The Institution Representative reviews your application' : item.full ? 'Eligible applicants join the waiting list in order' : 'The Representative or a Supervisor reviews your application once']];
    if (draft.motivation) rows.push(['Why you’re joining', draft.motivation]);
    view(`<div style="height:var(--space-22)"></div>
      <p class="ex-eyebrow">Review</p>
      <h2 id="sheet-title">Check before you apply</h2>
      ${steps(1)}
      <dl class="ex-review">${rows.map(([term, value]) => `<div><dt>${esc(term)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
      <p class="ex-error" id="ex-live-error" role="alert" hidden></p>
      <div class="ex-sheet-actions">
        <button type="button" class="ex-button is-quiet" data-act="edit">${icon('i-back')} Edit</button>
        <button type="button" class="ex-button" data-act="confirm">Submit application ${icon('i-check')}</button>
      </div>`);
    body.querySelector('[data-act="edit"]').addEventListener('click', showLiveForm);
    body.querySelector('[data-act="confirm"]').addEventListener('click', async event => {
      const button = event.currentTarget;
      const operation = sheetRequest;
      button.disabled = true;
      const edit = body.querySelector('[data-act="edit"]');
      edit.disabled = true;
      try {
        if (sql) {
          const saved = await requestApplications('/'+item.id+'/apply', {
            requestId:draft.requestId ||= crypto.randomUUID(), revision:item.revisionNo, age:Number(draft.age),
            mode:item.mode === 'hybrid' ? null : draft.mode === 'In-person' ? 'InPerson' : 'Online', motivation:draft.motivation,
            consent:draft.consent, meetsRequirements:draft.eligible
          });
          await loadMyApplications();
          renderGrid();
          renderMyInitiatives();
          if (operation === sheetRequest) showLiveDone(saved.id, saved);
          return;
        }
        const appId = liveRun('member.application.submit', { initiativeId: item.id, age: Number(draft.age), mode: draft.mode, motivation: draft.motivation, consent: draft.consent });
        current = liveById(item.id) || current;
        showLiveDone(appId);
      } catch (error) {
        if (operation !== sheetRequest) return;
        const node = $('ex-live-error'); node.textContent = error.message; node.hidden = false; button.disabled = false; edit.disabled = false;
      }
    });
  }

  function goToMyInitiatives() {
    closeSheet();
    setTimeout(() => $('my-initiatives').scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' }), 220);
  }

  function showLiveDone(appId, saved) {
    const item = current;
    const app = saved ? {...saved,code:applicationCode(appId)} : Repo().read().admissions.find(entry => entry.id === appId);
    view(`<div class="ex-done">
      ${steps(2)}
      <span class="ex-done-mark" data-status="pending">${icon('i-hourglass')}</span>
      <h2 id="sheet-title">Application sent</h2>
      <p>${esc(item.title)} · ${esc(item.organizer)}</p>
      <div>${appChip(app.status)}</div>
      <div class="ex-ref" aria-label="${esc(`Application ID ${app.code}`)}">${esc(app.code)}</div>
      <h3>What happens next</h3>
      <ul class="ex-next">
        <li>${icon('i-arrow')}<span>${saved ? 'The Institution Representative reviews your application. You’ll see the decision in My Initiatives.' : 'The Representative or an active Supervisor reviews this same application once. You’ll see the decision in My Initiatives.'}</span></li>
        <li>${icon('i-arrow')}<span>${saved ? 'Pending applications don’t hold a seat.' : item.full ? 'Seats are full right now: if you are eligible you join the waiting list and are offered a seat in order.' : `Pending applications don’t hold a seat. ${item.seatsLeft} of ${item.capacity} seats are open now.`}</span></li>
        ${saved ? '' : `<li>${icon('i-arrow')}<span>Once accepted, you register for each session separately and your Coach’s tasks appear in Activities → Assigned.</span></li>`}
      </ul>
      <div class="ex-sheet-actions"><button type="button" class="ex-button" data-act="my-initiatives">See My Initiatives ${icon('i-arrow')}</button></div>
    </div>`);
    body.querySelector('[data-act="my-initiatives"]').addEventListener('click', goToMyInitiatives);
  }

  /* ---------------------------------------------------------- My Initiatives */

  const openDetails = new Set();
  const flash = new Map();   // admission id → last success message, shown after re-render
  const fmtWhen = iso => fmt.date(Account.parse(String(iso).slice(0, 10)), { year: true });
  function questionHtml(formId, q) {
    const name = `q-${q.id}`, req = q.required ? ' required' : '', label = `<span>${esc(q.label)}${q.required ? ' *' : ''}</span>`;
    if (q.type === 'Long text') return `<label class="ex-field">${label}<textarea name="${name}" rows="3"${req}></textarea></label>`;
    if (q.type === 'Single choice') return `<label class="ex-field">${label}<select name="${name}"${req}><option value="">Choose an answer</option>${q.options.map(o => `<option>${esc(o)}</option>`).join('')}</select></label>`;
    if (q.type === 'Multiple choice') return `<fieldset class="ex-field ex-choices"><legend>${esc(q.label)}${q.required ? ' *' : ''}</legend>${q.options.map(o => `<label><input type="checkbox" name="${name}" value="${esc(o)}"> ${esc(o)}</label>`).join('')}</fieldset>`;
    if (q.type === 'Rating') return `<fieldset class="ex-field ex-rating"><legend>${esc(q.label)}${q.required ? ' *' : ''}</legend>${[1, 2, 3, 4, 5].map(n => `<label><input type="radio" name="${name}" value="${n}"${req}><span>${n}</span></label>`).join('')}</fieldset>`;
    const type = q.type === 'Number' ? 'number' : q.type === 'Date' ? 'date' : 'text';
    return `<label class="ex-field">${label}<input type="${type}" name="${name}"${req}>${q.type === 'File preview' ? '<small>Type the file name — files are not uploaded on forms in this demo.</small>' : ''}</label>`;
  }
  function formsBlock(entry) {
    if (!entry.forms.length) return '';
    return `<h4>Forms &amp; surveys</h4><ul class="ex-form-list">${entry.forms.map(f => `<li class="ex-session"><div class="ex-session-head"><div><strong>${esc(f.title)}</strong><small>${esc(f.purpose)} · version ${f.version} · identified — the institution sees your name with your answers</small></div><div class="ex-mine-actions">${f.response ? `<span class="ex-status" data-status="confirmed">${icon('i-check')}Submitted ${esc(fmtWhen(f.response.submitted))}</span>` : f.canRespond ? `<button type="button" class="ex-button ex-small" data-form-open="${f.id}">Answer</button>` : `<span class="ex-muted">${f.status !== 'Published' ? 'Closed' : f.permitted ? 'Not open' : 'For accepted participants'}</span>`}</div></div>
      ${f.response ? `<details class="ex-policy"><summary>Your answers (version ${f.response.version})</summary><dl class="ex-review">${f.questions.map(q => `<div><dt>${esc(q.label)}</dt><dd>${esc([].concat(f.response.answers[q.id] ?? '—').join(', '))}</dd></div>`).join('')}</dl></details>` : ''}
      <form class="ex-form ex-inline-form" data-form-respond="${f.id}" data-version="${f.version}" hidden>${f.questions.map(q => questionHtml(f.id, q)).join('')}<p class="ex-error" role="alert" hidden></p><div class="ex-sheet-actions"><button class="ex-button ex-small">Submit answers</button><button type="button" class="ex-button is-quiet ex-small" data-form-cancel="${f.id}">Cancel</button></div></form></li>`).join('')}</ul>`;
  }
  const quizWhen = iso => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Amman' }).format(new Date(iso));
  const ordinal = n => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
  /** Live quiz rounds (Kahoot-style): join the room, then play on the full-screen game screen. */
  const QUIZ_SHAPES = ['<path d="M16 4.5 29 27.5H3Z"/>', '<path d="M16 2.5 29.5 16 16 29.5 2.5 16Z"/>', '<circle cx="16" cy="16" r="13"/>', '<rect x="4" y="4" width="24" height="24" rx="3.5"/>'];
  const quizHue = v => [...String(v || '')].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 17);
  const quizFace = name => `<span class="ex-quiz-face" style="--h:${quizHue(name)}" title="${esc(name)}">${esc(name.split(/\s+/).map(x => x[0]).slice(0, 2).join('').toUpperCase())}</span>`;
  const quizClock = ms => { const t = Math.max(0, Math.ceil(ms / 1000)), d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), m = Math.floor(t % 3600 / 60), s = t % 60, p = x => String(x).padStart(2, '0'); return d ? `${d}d ${p(h)}h ${p(m)}m` : h ? `${h}h ${p(m)}m ${p(s)}s` : `${p(m)}:${p(s)}`; };
  /** Live quiz rounds (Kahoot-style): a small dark game card; the round itself plays on the full-screen game screen. */
  function quizItem(c) {
    const finished = c.phase === 'podium', live = c.label === 'Live now';
    const label = c.label === 'Cancelled' ? '' : finished ? (c.joined ? 'See your result' : 'See the podium')
      : c.joined ? (c.phase === 'lobby' ? 'Open the room' : 'Play now') : c.canJoin ? (c.phase === 'lobby' ? 'Join the room' : 'Jump in') : '';
    const now = Repo()?.nowMs() ?? Date.now();
    const info = finished
      ? `<span class="ex-quiz-clock"><small>${c.myRank ? 'You finished' : 'Winner'}</small><b>${c.myRank ? ordinal(c.myRank) : esc(c.winner?.name || '—')}</b></span>${c.podium?.length ? `<span class="ex-quiz-podium" aria-label="Top three">${[1, 0, 2].map(k => c.podium[k] ? `<span class="ex-quiz-step is-${k + 1}">${quizFace(c.podium[k].name)}<i></i></span>` : '').join('')}</span>` : ''}`
      : live ? '<span class="ex-quiz-clock"><small>On air</small><b>Playing now</b></span>'
      : c.label === 'Cancelled' ? '<span class="ex-quiz-clock"><small>Cancelled</small><b>Called off</b></span>'
      : `<span class="ex-quiz-clock"><small>Starts in</small><b data-quiz-until="${c.startMs}">${quizClock(c.startMs - now)}</b></span>`;
    const room = c.players ? `<span class="ex-quiz-room"><span class="ex-quiz-stack">${(c.avatars || []).map(quizFace).join('')}</span>${c.players} ${finished ? 'played' : 'in the room'}${c.joined && !finished ? ' · you’re in' : ''}</span>` : '<span class="ex-quiz-room">Be the first in the room</span>';
    return `<li class="ex-quiz${live ? ' is-live' : ''}${finished ? ' is-finished' : ''}${c.label === 'Cancelled' ? ' is-cancelled' : ''}">
      <span class="ex-quiz-glyphs" aria-hidden="true">${QUIZ_SHAPES.map((s, i) => `<svg class="g${i}" viewBox="0 0 32 32">${s}</svg>`).join('')}</span>
      <div class="ex-quiz-main"><span class="ex-quiz-top"><span class="ex-quiz-pill">${live ? '<i class="rec"></i>' : c.phase === 'lobby' ? '<i></i>' : ''}${esc(c.label)}</span><span>Live quiz · ${c.questionCount} questions · ${esc(quizWhen(c.startAt))}</span></span>
        <strong class="ex-quiz-title">${esc(c.title)}</strong>
        <span class="ex-quiz-info">${info}${room}</span></div>
      <div class="ex-quiz-cta">${label ? `<button type="button" class="ex-quiz-btn" data-quiz-open="${c.id}"><span>${label}</span><span class="ex-quiz-btn-icon">${icon('i-arrow')}</span></button>` : !finished && c.label !== 'Cancelled' && !c.joined ? '<span class="ex-quiz-note">For accepted participants</span>' : ''}</div></li>`;
  }
  // Countdowns on quiz cards tick in place; the list re-renders when a round starts.
  setInterval(() => {
    const nodes = document.querySelectorAll('[data-quiz-until]');
    if (!nodes.length || !Repo()) return;
    const now = Repo().nowMs(); let started = false;
    nodes.forEach(n => { const left = Number(n.dataset.quizUntil) - now; if (left <= 0) started = true; n.textContent = quizClock(left); });
    if (started && !document.querySelector('dialog.qa[open]')) renderMyInitiatives();
  }, 1000);
  if (!document.querySelector('link[href*="Bricolage+Grotesque"]')) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600..800&display=swap' }));
  function competitionsBlock(entry) {
    if (!entry.competitions.length) return '';
    const quizzes = entry.competitions.filter(c => c.format === 'Quiz'), written = entry.competitions.filter(c => c.format !== 'Quiz');
    return `<h4>Competitions</h4>${quizzes.length ? `<ul class="ex-quiz-list">${quizzes.map(quizItem).join('')}</ul>` : ''}${written.length ? `<ul class="ex-form-list">${written.map(c => `<li class="ex-session"><div class="ex-session-head"><div><strong>${esc(c.title)}</strong><small>${esc(c.topic || '')} · entries ${esc(fmtWhen(c.open))} – ${esc(fmtWhen(c.deadline))}</small></div><div class="ex-mine-actions">${c.entry ? `<span class="ex-status" data-status="${c.resultsPublished ? 'complete' : 'pending'}">${esc(c.resultsPublished ? 'Results published' : c.entry.status === 'Reviewed' ? 'Reviewed · results pending' : 'Entry submitted')}</span>` : c.canEnter ? `<button type="button" class="ex-button ex-small" data-entry-open="${c.id}">Enter</button>` : `<span class="ex-muted">${!c.windowOpen ? 'Submission window closed' : 'For accepted participants'}</span>`}</div></div>
      <details class="ex-policy"><summary>Rules &amp; judging criteria</summary><p>${esc(c.rules)}</p><p class="ex-muted">${esc(c.eligibility || '')}</p><ul>${c.criteria.map(k => `<li>${esc(k)}</li>`).join('')}</ul></details>
      ${c.entry ? `<div class="ex-excuse"><p><strong>Your entry</strong> · ${esc(fmtWhen(c.entry.created))}</p><p>${esc(c.entry.text)}</p>${c.resultsPublished ? `<p><strong>Feedback:</strong> ${esc(c.entry.feedback || '—')}</p><ul>${Object.entries(c.entry.scores || {}).map(([k, v]) => `<li>${esc(k)}: ${esc(v)}/5</li>`).join('')}</ul>` : '<p class="ex-muted">Scores and feedback appear here when the institution publishes results.</p>'}</div>` : ''}
      <form class="ex-form ex-inline-form" data-entry-form="${c.id}" data-version="${c.version || 1}" hidden><label class="ex-field"><span>Your original entry</span><textarea name="text" rows="5" maxlength="4000" required></textarea><small>No sensitive personal information. Entering is not winning, and it adds nothing to your Garden.</small></label><label class="ex-consent"><input type="checkbox" name="consent" required><span>I meet the eligibility conditions and this is my original work.</span></label><p class="ex-error" role="alert" hidden></p><div class="ex-sheet-actions"><button class="ex-button ex-small">Submit entry</button><button type="button" class="ex-button is-quiet ex-small" data-entry-cancel="${c.id}">Cancel</button></div></form></li>`).join('')}</ul>` : ''}`;
  }
  const sessionWhen = ss => `${fmt.date(Account.parse(ss.date), { weekday: true, year: true })} · ${ss.time}–${ss.endTime} (${ss.timezone || 'Asia/Amman'})`;
  const ATTEND_TONE = { Present: 'confirmed', Late: 'pending', Absent: 'cancelled', 'Excused Absence': 'waitlisted', Registered: 'pending', 'Not registered': 'cancelled' };
  const attendChip = label => `<span class="ex-status" data-status="${ATTEND_TONE[label] || 'pending'}">${esc(label)}</span>`;

  function statusMessage(entry) {
    const a = entry.admission;
    const last = [...(a.history || [])].reverse().find(h => h.reason);
    switch (a.status) {
      case 'Pending': return 'Waiting for one review by the Representative or an active Supervisor. Pending applications don’t hold a seat.';
      case 'Queued': return `You’re eligible and on the waiting list${a.position ? ` — position ${a.position}` : ''}. You’ll be offered a seat when one opens.`;
      case 'Offered': return a.offer?.expires ? `A seat is held for you. Accept before it expires (<span data-countdown="${esc(a.offer.expires)}">${esc(countdown(a.offer.expires))}</span>).` : 'A seat is held for you. This offer has no automatic expiry.';
      case 'Accepted': return entry.group ? `You’re in ${esc(entry.group.name)}${entry.group.coach ? ` with Coach ${esc(entry.group.coach)}` : ' · Coach to be assigned'}.` : 'You’re accepted. Your group will be assigned by the institution.';
      case 'Suspended': return `Participation is suspended. ${esc(last?.reason || '')} Your history is kept.`;
      case 'Completed': return 'Completed — recorded in your participation history.';
      case 'Rejected': case 'Removed': case 'Blocked': return esc(last?.reason ? `Reason: ${last.reason}` : 'The institution recorded a decision.');
      default: return esc(last?.reason || '');
    }
  }

  function sessionBlock(entry, ss) {
    const accepted = entry.admission.status === 'Accepted';
    const reg = ss.registration?.status === 'Confirmed' ? ss.registration : null;
    let actions = '';
    if (ss.status === 'Cancelled') actions = `<span class="ex-muted">Cancelled${ss.cancelReason ? ` — ${esc(ss.cancelReason)}` : ''}</span>`;
    else if (ss.attendance) {
      actions = attendChip(ss.display);
      if (ss.attendance.status === 'Absent' && !ss.excuse && accepted) actions += `<button type="button" class="ex-button is-quiet ex-small" data-excuse="${ss.attendance.id}">Explain this absence</button>`;
    } else if (reg) {
      actions = `${attendChip('Registered')}<button type="button" class="ex-button is-quiet ex-small" data-session-cancel="${reg.id}">Cancel registration</button>`;
    } else if (accepted && ss.open) {
      const modes = ss.format === 'Hybrid' ? ['In-person', 'Online'] : [ss.format];
      actions = `<label class="ex-inline-field"><span class="visually-hidden">Mode</span><select data-mode-for="${ss.id}">${modes.map(m => { const remaining = m === 'Online' ? ss.seats.online : ss.seats.inPerson; return `<option value="${m}"${remaining !== null && remaining < 1 ? ' disabled' : ''}>${m} · ${remaining === null ? 'no seat limit' : `${remaining} left`}</option>`; }).join('')}</select></label><button type="button" class="ex-button ex-small" data-session-register="${ss.id}">Register</button>`;
    } else actions = `<span class="ex-muted">${accepted ? 'Registration closed' : 'For accepted students'}</span>`;
    const credential = reg && !ss.attendance ? (reg.mode === 'In-person'
      ? passMarkup(ss.title, reg.code, reg.code, ss.venue || 'Venue in session details')
      : `<p class="ex-muted">${icon('i-globe')} Online · ${esc(ss.meeting || 'The meeting link is shared with confirmed registrants.')} A Supervisor confirms attendance from the roster — opening the link alone doesn’t count.</p>`) : '';
    const excuse = ss.excuse ? `<div class="ex-excuse"><p><strong>Your explanation</strong> · ${esc(fmt.date(Account.parse(ss.excuse.created.slice(0, 10))))}</p><p>${esc(ss.excuse.reason)}</p>${ss.excuse.attachment?.id ? `<p><button type="button" class="ex-inline-link ex-link-button" data-evidence="${ss.excuse.id}">View your attachment (${esc(ss.excuse.attachment.name)})</button></p>` : ''}${ss.excuse.recommendationNote ? `<p class="ex-muted">Request from your Supervisor: ${esc(ss.excuse.recommendationNote)}</p>` : ''}
      <ol class="ex-steps ex-steps-compact" aria-label="Excuse progress"><li class="is-done">Submitted</li><li class="${ss.excuse.recommendation ? 'is-done' : 'is-now'}">Supervisor review</li><li class="${ss.excuse.decision ? 'is-done' : ss.excuse.recommendation ? 'is-now' : ''}">Final decision</li></ol>
      ${ss.excuse.status === 'Info Requested' ? `<form class="ex-form" data-excuse-respond="${ss.excuse.id}"><label class="ex-field"><span>Your Supervisor asked for more information</span><textarea name="text" rows="2" required></textarea></label><button class="ex-button ex-small">Send</button></form>` : ''}
      ${ss.excuse.decision ? `<p>${attendChip(ss.excuse.status === 'Accepted' ? 'Excused Absence' : 'Absent')} ${esc(ss.excuse.decision.reason)}</p><p class="ex-muted">Factual attendance stays “Absent”. An accepted excuse is a separate decision and never counts as attendance.</p>` : ''}</div>` : '';
    return `<li class="ex-session"><div class="ex-session-head"><div><strong>${esc(ss.title)}</strong><small>${esc(sessionWhen(ss))} · ${esc(ss.format)}${ss.venue ? ` · ${esc(ss.venue)}` : ''}</small></div><div class="ex-mine-actions">${actions}</div></div>${credential}${excuse}<div class="ex-excuse-slot" data-slot="${ss.attendance?.id || ''}"></div></li>`;
  }

  function outdoorLinks(item){return item.linkedExperiences?.length?`<h3>Outdoor Activities in this initiative · booked separately</h3><ul class="ex-parts">${item.linkedExperiences.map(e=>`<li><span>${esc(e.title)} · ${esc(e.organizer)} · ${e.remaining} places</span><button type="button" class="ex-card-link" data-open="${esc(e.id)}">View Outdoor Activity</button></li>`).join('')}</ul>`:'';}

  function renderMyInitiatives() {
    const host = $('ex-my-initiatives');
    if (!host) return;
    if (signedIn) {
      $('my-initiatives-who').textContent = '';
      host.innerHTML = applicationsError ? `<p class="ex-error" role="alert">${esc(applicationsError)}</p>` :
        myApplications.length ? myApplications.map(a => `<article class="ex-initiative" data-admission="${esc(a.id)}">
          <header class="ex-initiative-head">
            <span class="ex-initiative-mark">${icon('i-flag')}</span>
            <div><p class="ex-eyebrow">${esc(a.organizer)}</p><h3>${esc(a.title)}</h3><small>Application <strong class="ex-code">${esc(applicationCode(a.id))}</strong> · applied ${esc(fmtWhen(a.submittedAtUtc))}</small></div>
            <div class="ex-initiative-status">${appChip(a.status)}</div>
          </header>
          ${a.initiativeStatus === 'Suspended' ? '<p class="ex-muted">Initiative publication suspended</p>' : ''}
          ${flash.has(a.id) ? `<p class="ex-flash" role="status">${icon('i-check')}${esc(flash.get(a.id))}</p>` : ''}
          <div class="ex-sheet-actions">
            <button type="button" class="ex-card-link" data-open="${esc(a.initiativeId)}">View Initiative</button>
            ${a.status === 'Accepted' && a.operational ? `<a class="ex-card-link" href="/workspaces.html?partner=live#/student/dashboard?initiative=${esc(a.initiativeId)}">Open Student workspace</a>` : ''}
            ${a.status === 'Offered' ? `<button type="button" class="ex-button ex-small" data-sql-offer="accept" data-application="${esc(a.id)}">Accept seat</button><button type="button" class="ex-button is-quiet ex-small" data-sql-offer="decline" data-application="${esc(a.id)}">Decline offer</button>` : ''}
            ${['Pending','Queued','Offered'].includes(a.status) ? `<a class="ex-button is-quiet ex-small" href="/account/initiative-terms/${esc(a.id)}">Review participation terms</a>` : ''}
            ${a.canWithdraw ? `<button type="button" class="ex-button is-danger ex-small" data-sql-withdraw="${esc(a.id)}">Withdraw application</button>` : ''}
          </div>
          ${a.status === 'Offered' && a.offerExpiresAtUtc ? `<p class="ex-muted">A seat is held for you until ${esc(new Date(a.offerExpiresAtUtc).toLocaleString())}.</p>` : ''}
          ${a.status === 'Accepted' ? initiativeSessions(a.initiativeId) : ''}
          <details class="ex-initiative-body" data-sql-details="${esc(a.id)}"><summary>Application details and decision history</summary><div data-sql-history></div></details>
          <p class="ex-error" role="alert" hidden></p>
        </article>`).join('') : '<p class="ex-mine-empty">Your applications and the Institution’s decisions will appear here.</p>';
      if (demoApplications) {
        const demoHost = $('ex-demo-initiatives');
        demoHost.hidden = false;
        renderDemoInitiatives(demoHost, true);
      }
      return;
    }
    renderDemoInitiatives(host);
  }

  function renderDemoInitiatives(host, label = false) {
    const repo = Repo();
    const me = repo?.me();
    if (!repo || !me) { host.innerHTML = `<p class="ex-mine-empty">Sign in to see initiatives you have applied to.</p>`; return; }
    const entries = repo.selectors.myInitiatives(repo.read(), me.id);
    if (!signedIn) $('my-initiatives-who').textContent = `Browser demo · ${me.name}`;
    if (!entries.length) { host.innerHTML = '<p class="ex-mine-empty">No initiative applications yet. When you apply, the institution’s decision and your sessions appear here — from the same record the institution sees.</p>'; return; }
    host.innerHTML = (label ? '<h3>Browser demo participation</h3>' : '')+entries.map(entry => {
      const a = entry.admission, item = entry.initiative;
      const live = ['Pending', 'Queued', 'Offered', 'Accepted', 'Suspended'].includes(a.status);
      const tasks = entry.tasks;
      const open = openDetails.has(a.id) || entries.length === 1 || a.status === 'Offered';
      return `<article class="ex-initiative${live ? '' : ' is-ended'}" data-admission="${a.id}">
        <header class="ex-initiative-head">
          ${item.image ? `<img src="${root}${esc(item.image)}" alt="" loading="lazy">` : `<span class="ex-initiative-mark">${icon('i-flag')}</span>`}
          <div><p class="ex-eyebrow">${esc(item.organizer)}</p><h3>${esc(item.title)}</h3><small>Application <strong class="ex-code">${esc(a.code)}</strong> · applied ${esc(fmt.date(Account.parse(a.created.slice(0, 10)), { year: true }))}</small></div>
          <div class="ex-initiative-status">${appChip(a.status)}${item.status !== 'Published' && item.status !== 'Completed' ? `<span class="ex-status" data-status="warning">Initiative ${esc(item.status.toLowerCase())}</span>` : ''}</div>
        </header>
        <p class="ex-initiative-message">${statusMessage(entry)}</p>${flash.has(a.id) ? `<p class="ex-flash" role="status">${icon('i-check')}${esc(flash.get(a.id))}</p>` : ''}
        ${a.status === 'Offered' ? `<div class="ex-sheet-actions"><button type="button" class="ex-button" data-offer-accept="${a.id}">Accept seat ${icon('i-check')}</button><button type="button" class="ex-button is-quiet" data-offer-decline="${a.id}">Decline</button></div>` : ''}
        <details class="ex-initiative-body" data-details="${a.id}"${open ? ' open' : ''}><summary>Sessions, tasks and history</summary>
          ${entry.sessions.length ? `<h4>Sessions</h4><ol class="ex-session-list">${entry.sessions.map(ss => sessionBlock(entry, ss)).join('')}</ol>` : '<p class="ex-muted">No published sessions yet.</p>'}
          <h4>Coach tasks</h4>${tasks.length ? `<p>${tasks.filter(t => t.status === 'Approved').length} of ${tasks.length} approved · ${tasks.filter(t => ['Assigned', 'In Progress', 'Needs Revision'].includes(t.status)).length} to do. <a class="ex-inline-link" href="${root}src/pages/member/training/training.html#assigned">Open Activities → Assigned</a></p>` : '<p class="ex-muted">No tasks assigned yet.</p>'}
          ${outdoorLinks(item)}${formsBlock(entry)}${competitionsBlock(entry)}
          ${entry.completion ? `<p class="ex-complete">${icon('i-check')} ${entry.completion.status} · ${esc(fmt.date(Account.parse(entry.completion.at.slice(0, 10)), { year: true }))}. Completion is recorded in your history and Insights; it doesn’t add a Garden object.</p>` : ''}
          <h4>Decision history</h4><ol class="ex-history">${a.history.map(h => `<li><span>${esc(fmt.date(Account.parse(String(h.at).slice(0, 10))))}</span><span>${esc(h.to || '')}${h.reason ? ` — ${esc(h.reason)}` : ''}</span></li>`).join('')}</ol>
          ${live ? `<div class="ex-sheet-actions"><button type="button" class="ex-button is-danger ex-small" data-withdraw="${a.id}">Withdraw from this initiative</button></div>` : ''}
        </details>
        <p class="ex-error" role="alert" hidden></p>
      </article>`;
    }).join('');
  }

  $('ex-my-initiatives')?.addEventListener('toggle', async event => {
    const details = event.target;
    if (!details.open || !details.dataset.sqlDetails) return;
    const history = details.querySelector('[data-sql-history]');
    if (history.dataset.loaded) return;
    history.textContent = 'Loading application history…';
    try {
      const record = await requestApplications('/mine/'+details.dataset.sqlDetails);
      history.dataset.loaded = 'yes';
      const mode = record.application.participationMode;
      history.innerHTML = `<dl class="ex-review">
        <div><dt>Participation mode</dt><dd>${esc(mode === 'InPerson' ? 'In person' : mode || '—')}</dd></div>
        ${record.answers ? `<div><dt>Age at application</dt><dd>${esc(record.answers.age)}</dd></div>
          ${record.answers.motivation ? `<div><dt>Why you applied</dt><dd>${esc(record.answers.motivation)}</dd></div>` : ''}` : ''}
        <div><dt>Consent · revision ${esc(record.revisionNo)}</dt><dd>${esc(record.consent || 'Recorded')} · ${esc(fmtWhen(record.consentAtUtc))}</dd></div>
        <div><dt>Withdrawal deadline</dt><dd>${esc(new Date(record.application.withdrawalCutoffAtUtc).toLocaleString())}</dd></div>
      </dl><h4>Decision history</h4>${record.history.length ? `<ol class="ex-history">${record.history.map(h =>
        `<li><span>${esc(fmtWhen(h.atUtc))}</span><span>${esc(APP_STATUS[h.afterStatus]?.label || h.afterStatus || h.action)}
        ${h.actorCapacity ? ' · '+esc(h.actorCapacity) : ''}${h.reason ? ' · '+esc(h.reason) : ''}</span></li>`).join('')}</ol>` :
        '<p class="ex-muted">No decision history was recorded.</p>'}`;
    } catch (error) { history.textContent = error.message; }
  }, true);

  $('ex-my-initiatives')?.addEventListener('click', async event => {
    const offer = event.target.closest('[data-sql-offer]');
    if (offer) {
      const application = myApplications.find(item => item.id === offer.dataset.application);
      if (!application) return;
      const errorNode = offer.closest('article').querySelector('.ex-error');
      offer.disabled = true;
      try {
        await requestApplications(`/mine/${application.initiativeId}/${application.id}/offer/${offer.dataset.sqlOffer}`, {});
        flash.set(application.id, offer.dataset.sqlOffer === 'accept' ? 'Seat accepted.' : 'Seat offer declined.');
        await Promise.all([loadMyApplications(),loadCatalog()]);
        renderMyInitiatives();
        renderGrid();
      } catch (error) {
        errorNode.textContent = error.message;
        errorNode.hidden = false;
        offer.disabled = false;
      }
      return;
    }
    const button = event.target.closest('[data-sql-withdraw]');
    if (!button) return;
    if (!button.dataset.armed) { button.dataset.armed = 'yes'; button.textContent = 'Yes, withdraw'; return; }
    const application = myApplications.find(item => item.id === button.dataset.sqlWithdraw);
    if (!application) return;
    const errorNode = button.closest('article').querySelector('.ex-error');
    button.disabled = true;
    try {
      await requestApplications(`/mine/${application.initiativeId}/${application.id}/withdraw`, {});
      flash.set(application.id, 'Application withdrawn.');
      await Promise.all([loadMyApplications(),loadCatalog()]);
      renderMyInitiatives();
      renderGrid();
    } catch (error) {
      errorNode.textContent = error.message;
      errorNode.hidden = false;
      button.disabled = false;
    }
  });

  function liveAction(node, run, success = '') {
    const card = node.closest('.ex-initiative');
    const error = node.closest('form')?.querySelector('.ex-error') || card?.querySelector(':scope > .ex-error');
    try { if (success && card) flash.set(card.dataset.admission, success); run(); }
    catch (e) { if (card) flash.delete(card.dataset.admission); if (error) { error.textContent = e.message; error.hidden = false; error.focus?.(); } else window.alert?.(e.message); return false; }
    return true;
  }
  document.addEventListener('toggle', event => { const id = event.target.dataset?.details; if (id) { if (event.target.open) openDetails.add(id); else openDetails.delete(id); } }, true);
  document.addEventListener('click', event => {
    const opener = event.target.closest('[data-form-open],[data-form-cancel],[data-entry-open],[data-entry-cancel],[data-evidence]');
    if (opener) {
      const card = opener.closest('.ex-initiative'); if (card) openDetails.add(card.dataset.admission);
      const toggle = (selector, show) => { const f = card.querySelector(selector); f.hidden = !show; if (show) f.querySelector('input,textarea,select')?.focus(); };
      if (opener.dataset.formOpen) toggle(`[data-form-respond="${opener.dataset.formOpen}"]`, true);
      if (opener.dataset.formCancel) toggle(`[data-form-respond="${opener.dataset.formCancel}"]`, false);
      if (opener.dataset.entryOpen) toggle(`[data-entry-form="${opener.dataset.entryOpen}"]`, true);
      if (opener.dataset.entryCancel) toggle(`[data-entry-form="${opener.dataset.entryCancel}"]`, false);
      if (opener.dataset.evidence) Repo().openEvidence(opener.dataset.evidence).then(record => { const url = URL.createObjectURL(record.blob); window.open(url, '_blank', 'noopener'); setTimeout(() => URL.revokeObjectURL(url), 60000); }, e => liveAction(opener, () => { throw e; }));
      return;
    }
    const quiz = event.target.closest('[data-quiz-open]');
    if (quiz) { const card = quiz.closest('.ex-initiative'); if (card) openDetails.add(card.dataset.admission); Repo()?.openCompetition(quiz.dataset.quizOpen); return; }
    const t = event.target.closest('[data-session-register],[data-session-cancel],[data-offer-accept],[data-offer-decline],[data-withdraw],[data-excuse]');
    if (!t) return;
    const card = t.closest('.ex-initiative'); if (card) openDetails.add(card.dataset.admission);
    if (t.dataset.sessionRegister) liveAction(t, () => liveRun('member.session.register', { sessionId: t.dataset.sessionRegister, mode: card.querySelector(`[data-mode-for="${t.dataset.sessionRegister}"]`)?.value, consent: true }), 'Session booked. Your booking credential is below.');
    if (t.dataset.sessionCancel) liveAction(t, () => liveRun('member.session.cancel', { id: t.dataset.sessionCancel }));
    if (t.dataset.offerAccept) liveAction(t, () => liveRun('member.offer.accept', { id: t.dataset.offerAccept }), 'Seat accepted. You are now an accepted participant.');
    if (t.dataset.offerDecline) liveAction(t, () => liveRun('member.offer.decline', { id: t.dataset.offerDecline }));
    if (t.dataset.withdraw) {
      if (t.dataset.armed !== '1') { t.dataset.armed = '1'; t.textContent = 'Yes, withdraw — release my seat'; return; }
      liveAction(t, () => liveRun('member.application.withdraw', { id: t.dataset.withdraw }));
    }
    if (t.dataset.excuse) {
      const slot = card.querySelector(`[data-slot="${t.dataset.excuse}"]`);
      slot.innerHTML = `<form class="ex-form ex-excuse" data-excuse-form="${t.dataset.excuse}">
        <label class="ex-field"><span>Briefly explain why you missed this session</span><textarea name="reason" rows="3" maxlength="600" required></textarea><small>Seen by the initiative’s Supervisor and Representative only.</small></label>
        <label class="ex-field"><span>Supporting document (optional · PDF, JPG or PNG · up to 2 MB)</span><input type="file" name="attachment" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"><small>Stored only in this browser for the demo and shown only to you, this initiative’s Supervisors and its Representative. It is not encrypted production storage.</small></label>
        <div class="ex-sheet-actions"><button class="ex-button ex-small">Send explanation</button></div></form>`;
      slot.querySelector('textarea').focus();
    }
  });
  document.addEventListener('submit', async event => {
    const form = event.target;
    if (form.dataset.excuseForm) {
      event.preventDefault();
      const file = form.elements.attachment.files?.[0];
      const error = form.querySelector('.ex-error') || form.insertAdjacentElement('beforeend', Object.assign(document.createElement('p'), { className: 'ex-error', role: 'alert' }));
      const problem = file ? Repo().attachments.validate(file) : '';
      if (problem) { error.textContent = problem; error.hidden = false; return; }
      const button = form.querySelector('button'); button.disabled = true; button.textContent = file ? 'Saving attachment…' : 'Sending…';
      let meta = null;
      try { if (file) meta = await Repo().attachments.save(file, { ownerId: Repo().me()?.id }); }
      catch (e) { error.textContent = e.message; error.hidden = false; button.disabled = false; button.textContent = 'Send explanation'; return; }
      const ok = liveAction(form, () => liveRun('member.excuse.submit', { attendanceId: form.dataset.excuseForm, reason: form.elements.reason.value, attachment: meta }), 'Explanation sent to the Supervisor for a recommendation.');
      if (!ok) { if (meta) Repo().attachments.remove(meta.id).catch(() => {}); button.disabled = false; button.textContent = 'Send explanation'; }
    }
    if (form.dataset.excuseRespond) { event.preventDefault(); liveAction(form, () => liveRun('member.excuse.respond', { id: form.dataset.excuseRespond, text: form.elements.text.value }), 'Information sent to your Supervisor.'); }
    if (form.dataset.formRespond) {
      event.preventDefault();
      const answers = {};
      [...new FormData(form).entries()].forEach(([key, value]) => { const qid = key.slice(2); if (form.querySelectorAll(`[name="${key}"][type=checkbox]`).length) answers[qid] = [...(answers[qid] || []), value]; else answers[qid] = value; });
      liveAction(form, () => liveRun('member.form.respond', { formId: form.dataset.formRespond, version:Number(form.dataset.version), answers }), 'Answers submitted. The institution sees them with your name, pinned to this form version.');
    }
    if (form.dataset.entryForm) { event.preventDefault(); liveAction(form, () => liveRun('member.competition.enter', { competitionId: form.dataset.entryForm, version:Number(form.dataset.version), consent:form.elements.consent.checked, text: form.elements.text.value }), 'Entry submitted. You will see the outcome here when results are published.'); }
  });

  document.addEventListener('click', event => {
    const opener = event.target.closest('[data-open]');
    if (opener) openSheet(opener.dataset.open, opener);
  });

  /* ------------------------------------------------------- hero parallax */

  const layers = [...document.querySelectorAll('.ex-hero-layer[data-depth]')];
  let ticking = false;
  const parallax = () => {
    ticking = false;
    const y = Math.min(window.scrollY, 700);
    layers.forEach(layer => { layer.style.transform = `translate3d(0, ${(y * Number(layer.dataset.depth)).toFixed(1)}px, 0)`; });
  };
  if (!reduced() && media('(min-width: 761px)')) {
    window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(parallax); } }, { passive: true });
  }

  /* ---------------------------------------------------------------- start */

  const loadCatalog = () => requestInitiatives().then(items=>{ publishedInitiatives=items.map(sqlItem); initiativeError(''); })
    .catch(error=>initiativeError(error.message));
  Promise.all([Account.load(),loadCatalog(),loadMyApplications(),loadSessions().then(loadMySessions),loadOutdoor()]).then(([loaded]) => {
    account = loaded;
    renderGrid();
    renderMine();
    renderMyInitiatives();
    const requested = new URLSearchParams(location.hash.slice(1));
    const requestedInitiative = requested.get('initiative');
    if (requestedInitiative && /^[0-9a-f-]{36}$/i.test(requestedInitiative)) openSheet(requestedInitiative);
    const requestedSession = requested.get('session');
    if (requestedSession && /^[0-9a-f-]{36}$/i.test(requestedSession)) openSheet(requestedSession,null,true);
    const requestedExperience=requested.get('experience');
    if (requestedExperience) openSheet(requestedExperience,null,false,/^[0-9a-f-]{36}$/i.test(requestedExperience),requested.get('booking'));
    if (location.hash === '#my-bookings') $('my-bookings').scrollIntoView({ block: 'start' });
    if (location.hash === '#my-registrations') $('my-registrations').scrollIntoView({ block: 'start' });
    if (location.hash === '#my-initiatives') $('my-initiatives').scrollIntoView({ block: 'start' });
    if (signedIn) {
      const source = new URLSearchParams(location.search);
      const application = source.get('application'), booking = source.get('booking'), session = source.get('session');
      if (application && location.hash === '#my-initiatives') {
        const entry = myApplications.find(row=>row.id === application && ['Published','RegistrationClosed','Completed'].includes(row.initiativeStatus));
        const detail = entry && document.querySelector(`[data-sql-details="${CSS.escape(entry.id)}"]`);
        if (detail) { detail.open = true; detail.scrollIntoView({block:'center'}); }
        else showUnavailableSource('my-initiatives');
      }
      if (booking && location.hash === '#my-bookings') {
        const entry = myOutdoor.bookings.find(row=>row.booking.id === booking && ['Published','Completed','Cancelled'].includes(row.activityStatus));
        if (entry) openSheet(entry.activityId,null,false,true,entry.booking.id);
        else showUnavailableSource('my-bookings');
      }
      if (session && location.hash === '#my-registrations') {
        if (mySessions.some(row=>row.session.id === session)) openSheet(session,null,true);
        else showUnavailableSource('my-registrations');
      }
    }
    // Notification links open a live quiz directly: explore.html#competition=<id>
    const requestedQuiz = new URLSearchParams(location.hash.slice(1)).get('competition');
    if (requestedQuiz && Repo()?.read().competitions.some(c => c.id === requestedQuiz)) { $('my-initiatives')?.scrollIntoView({ block: 'start' }); Repo().openCompetition(requestedQuiz); }
    window.addEventListener('deepsprout:account', () => { renderGrid(); renderMine(); });
    // Another workspace (or tab) changed a shared record: re-read, never cache.
    window.addEventListener('deepsprout:repo', () => {
      renderGrid(); renderMine(); renderMyInitiatives();
      if(sheet.open&&current?.listing==='outdoor'&&body.querySelector('[data-activity-view=detail]'))showActivityDetail();
      if (sheet.open && current?.listing === 'live' && body.querySelector('[data-live-view="detail"]')) { current = liveById(current.id) || current; showLiveDetail(); }
    });
    const subject=window.DeepSproutPersonal?.subject();
    setInterval(() => {if(window.DeepSproutPersonal?.subject()!==subject)return;document.querySelectorAll('[data-countdown]').forEach(node=>{const text=countdown(node.dataset.countdown);node.textContent=text;if(text==='expired'&&current?.listing==='outdoor'){renderMine();showActivityDetail();}});},30000);
  }).catch(() => {
    $('ex-count').textContent = 'Listings couldn’t be loaded, so none are shown.';
  });

  function showUnavailableSource(section) {
    const message = document.createElement('p');
    message.className = 'ex-error';
    message.setAttribute('role','alert');
    message.textContent = 'The related record is unavailable.';
    $(section)?.prepend(message);
  }
})();
