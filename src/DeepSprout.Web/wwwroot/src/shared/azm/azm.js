/* Azm — the Living Trail.
   Azm's presence in the header (original portrait + a botanical vine that shows Azm's state) and the panel
   that grows from it: a short answer, then the real action that answers it, then the controls.
   Everything Azm shows comes from /api/azm. Cards are drawn here from a fixed catalog with textContent;
   no HTML or script from the model is ever inserted. Changes run only when the person presses a confirm
   button, through the existing endpoints, and the card shows that endpoint's real answer. */
(() => {
  if (window.DeepSproutAzm) return;
  const page = document.body.dataset.page || 'home';
  if (page === 'onboarding' || (page === 'pricing' && document.body.dataset.premiumAzm !== 'true')) return;
  const workspace = /^\/workspaces(\/|$)/.test(location.pathname);
  // Partner workspaces are one page at /workspaces/<area>/<page>; the area decides Azm's context there.
  const currentPage = () => {
    if (location.pathname.includes('weekly-review')) return 'weekly-review';
    if (!workspace) return page;
    const area = (location.pathname.match(/^\/workspaces\/([a-z]+)/) || [])[1];
    return area === 'student' ? 'student' : area === 'organization' ? 'institution' : area === 'admin' ? 'admin' : ['mentor', 'supervisor'].includes(area) ? 'staff' : 'home';
  };
  // Each workspace keeps its own conversation, so a Coach thread never shows in the Student workspace.
  const scope = () => workspace ? currentPage() : 'personal';
  const art = name => `/assets/azm/azm-${name}.png`;
  const THREAD_KEY = 'deepsprout-azm-thread-v1';
  const VOICE_KEY = 'deepsprout-azm-voice-replies';
  const REVIEW_KEY = 'deepsprout-azm-voice-review';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const store = {
    get: (key, area = sessionStorage) => { try { return area.getItem(key); } catch { return null; } },
    set: (key, value, area = sessionStorage) => { try { area.setItem(key, value); } catch { /* storage off: keep going */ } },
    drop: (key, area = sessionStorage) => { try { area.removeItem(key); } catch { /* storage off */ } }
  };
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'value') node.value = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child != null && child !== false) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    return node;
  };
  const svgNS = 'http://www.w3.org/2000/svg';
  const icon = path => { const svg = document.createElementNS(svgNS, 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.classList.add('azm-glyph'); svg.innerHTML = path; return svg; };
  const ICONS = {
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    settings: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    back: '<path d="M15 6l-6 6 6 6"/>',
    fresh: '<path d="M12 5v14M5 12h14"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
    send: '<path d="M5 12h13M12 6l6 6-6 6"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    sprout: '<path d="M12 21v-9M12 15C6 15 3 11 3 5c6 0 9 3 9 10Zm0-3c0-6 3-9 9-9 0 6-3 9-9 9Z"/>',
    route: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7"/>',
    shield: '<path d="M12 3 20 6v6c0 5-3.5 8-8 9.5C7.5 20 4 17 4 12V6l8-3Z"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2ZM10 21h4"/>',
    chart: '<path d="M5 20V10M12 20V4M19 20v-7"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>',
    pen: '<path d="m4 20 1.5-5L16 4.5l3.5 3.5L9 18.5 4 20Z"/>',
    leaf: '<path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15M5 19l7-7"/>',
    sliders: '<path d="M4 8h9M17 8h3M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2"/><circle cx="9" cy="16" r="2"/>',
    speaker: '<path d="M4 9h4l5-4v14l-5-4H4zM17 9a4 4 0 0 1 0 6"/>',
    play: '<path d="M8 5.5v13l11-6.5z"/>',
    review: '<path d="M4 6h16M4 12h10M4 18h7"/><path d="m15 17 2 2 4-4"/>',
    phone: '<path d="M5 4h3.5l1.8 4.5-2.3 1.4a11 11 0 0 0 6.1 6.1l1.4-2.3L20 15.5V19a1.5 1.5 0 0 1-1.6 1.5A16 16 0 0 1 3.5 5.6 1.5 1.5 0 0 1 5 4Z"/>',
    hangup: '<path d="M3.5 14.2c4.9-4.3 12.1-4.3 17 0l-1.6 2.7-3.6-1.1v-2.6a10 10 0 0 0-6.6 0v2.6l-3.6 1.1-1.6-2.7Z"/>',
    micOff: '<path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 10.5V6a3 3 0 0 0-5.8-1"/><path d="M5.5 11a6.5 6.5 0 0 0 10.7 5M18.5 11a6.4 6.4 0 0 1-.6 2.6M12 17.5V21M4 4l16 16"/>',
    chat: '<path d="M5 18.5V6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v6a2.5 2.5 0 0 1-2.5 2.5H9l-4 3.5Z"/>',
    expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
    mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="m4.5 7 7.5 6 7.5-6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
    spark: '<path d="M12 3c.6 4.6 2.4 6.4 7 7-4.6.6-6.4 2.4-7 7-.6-4.6-2.4-6.4-7-7 4.6-.6 6.4-2.4 7-7Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0M16 5.2a3.2 3.2 0 0 1 0 6.1M17.5 14.2a5.5 5.5 0 0 1 3 4.8"/>',
    task: '<rect x="4.5" y="4" width="15" height="17" rx="2.5"/><path d="M8.5 9h7M8.5 13h7M8.5 17h4"/>'
  };
  const SITE_NAMES = { 'instagram.com': 'Instagram', 'youtube.com': 'YouTube', 'tiktok.com': 'TikTok', 'facebook.com': 'Facebook', 'x.com': 'X', 'reddit.com': 'Reddit', 'snapchat.com': 'Snapchat', 'netflix.com': 'Netflix', 'twitch.tv': 'Twitch', 'pinterest.com': 'Pinterest' };
  const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const DAY_NAMES = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };
  const FAMILY = { depth: 'Depth Practice', listening: 'Listening & Recall', 'visual-observation': 'Visual Observation & Analysis', 'digital-judgment': 'Reasoning & Digital Judgment' };
  const STATUS = {
    idle: 'Here when you need me', guiding: 'Something is ready for you', listening: 'Listening · microphone on',
    transcribing: 'Turning your words into text…', thinking: 'Thinking…', working: 'Checking your records…', speaking: 'Speaking',
    confirm: 'Waiting for your confirmation', action: 'Ready when you are', completed: 'Done', error: 'That didn’t go through',
    focus: 'Quiet while you practise', offline: 'Local AI is offline', calling: 'On a call'
  };
  // Azm's expression for each state (see the avatar below and .azm-av in azm.css).
  const MOODS = { idle: 'idle', guiding: 'guiding', confirm: 'idle', action: 'idle', listening: 'listening', transcribing: 'thinking', thinking: 'thinking', working: 'thinking', speaking: 'speaking', completed: 'happy', error: 'sad', offline: 'sad', focus: 'idle', calling: 'listening' };
  const WELCOME_KEY = 'deepsprout-azm-welcome';
  const SEEN_KEY = 'deepsprout-azm-seen';

  let status = null, token = null, state = 'idle', previous = 'idle', busy = false, open = false, focusMode = false;
  let thread = [], threadScope = null, spokenTurn = false, pushHere = false;
  const loadThread = () => {
    threadScope = scope();
    try { thread = JSON.parse(store.get(`${THREAD_KEY}:${threadScope}`) || '[]'); } catch { thread = []; }
  };
  loadThread();

  /* ---------------------------------------------------------------- Azm, drawn
     A vector Azm (owner-approved on 22 December 2026), drawn from the approved character: white helmet, sage visor,
     dark eyes, green ear pods, two-leaf sprout, leaf on the chest. Being vector, every part can move: the eyes blink
     and follow the pointer, the sprout sways, the visor scans while thinking, the mouth opens with the real voice
     level (--azm-talk), and the face changes with Azm's mood (data-mood on any ancestor). The markup is fixed here;
     nothing from the server is ever inserted into it. The original PNG and Rive artwork are unchanged. */
  const AVATAR_DEFS = `<defs>
    <linearGradient id="azm-av-shell" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fffef8"/><stop offset=".7" stop-color="#f1f1e4"/><stop offset="1" stop-color="#dfe2cf"/></linearGradient>
    <linearGradient id="azm-av-visor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e6eee2"/><stop offset="1" stop-color="#c2d1bf"/></linearGradient>
    <linearGradient id="azm-av-leaf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#cfe3b0"/><stop offset="1" stop-color="#6f9b5a"/></linearGradient>
    <linearGradient id="azm-av-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6f7ee"/><stop offset="1" stop-color="#d9e2cf"/></linearGradient>
    <radialGradient id="azm-av-glow"><stop offset="0" stop-color="#d8ffe6" stop-opacity=".95"/><stop offset="1" stop-color="#d8ffe6" stop-opacity="0"/></radialGradient>
    <clipPath id="azm-av-visor-clip"><path d="M60 39C78 39 88 49 88 61.5 88 74 78 81 60 81 42 81 32 74 32 61.5 32 49 42 39 60 39Z"/></clipPath>
  </defs>`;
  const AVATAR = `
    <g class="av-body">
      <path d="M19 122C19 104 33 95 60 95S101 104 101 122Z" fill="url(#azm-av-body)" stroke="#2f3d36" stroke-width="1.8"/>
      <circle cx="28.5" cy="105.5" r="6.5" fill="#3e4a43"/><circle cx="91.5" cy="105.5" r="6.5" fill="#3e4a43"/>
      <circle cx="60" cy="111.5" r="9.5" fill="#fbfcf3"/>
      <path d="M60 118V107.5M60 113C55.5 113 53.5 110 54 106.5 57.5 107 60 109.5 60 113ZM60 111.5C64.5 111.5 66.5 108.5 66 105 62.5 105.5 60 108 60 111.5Z" fill="#93b577" stroke="#4d6e45" stroke-width="1.1" stroke-linejoin="round"/>
      <rect x="51.5" y="84" width="17" height="14" rx="4.5" fill="#3e4a43"/>
    </g>
    <g class="av-head">
      <g class="av-sprout">
        <path d="M60 31C60 25 60.6 20.5 60 16.5" stroke="#2f4a37" stroke-width="2.3" fill="none" stroke-linecap="round"/>
        <path class="av-leaf-l" d="M60 18.5C53 8.5 43 7.2 37.4 10.6 41 19.4 51 22.4 60 18.5Z" fill="url(#azm-av-leaf)" stroke="#2f4a37" stroke-width="1.5" stroke-linejoin="round"/>
        <path class="av-leaf-r" d="M60 18.5C65.6 7.8 76 5.2 82.6 8.2 80.2 17.8 70.2 22.4 60 18.5Z" fill="url(#azm-av-leaf)" stroke="#2f4a37" stroke-width="1.5" stroke-linejoin="round"/>
        <path class="av-spark" d="M88 9.5l1.2 3.3 3.3 1.2-3.3 1.2-1.2 3.3-1.2-3.3-3.3-1.2 3.3-1.2Z" fill="#e5b94e"/>
      </g>
      <path d="M60 29C85 29 99 43 99 60S85 89 60 89 21 78 21 60 35 29 60 29Z" fill="url(#azm-av-shell)" stroke="#2f3d36" stroke-width="2"/>
      <path d="M33.5 46C37.5 38 46 33.5 54 32.6" stroke="#fff" stroke-width="2.6" stroke-linecap="round" fill="none" opacity=".9"/>
      <path class="av-visor" d="M60 39C78 39 88 49 88 61.5 88 74 78 81 60 81 42 81 32 74 32 61.5 32 49 42 39 60 39Z" fill="url(#azm-av-visor)" stroke="#9fb19c" stroke-width="1.3"/>
      <g clip-path="url(#azm-av-visor-clip)">
        <ellipse class="av-glow" cx="60" cy="63" rx="30" ry="21" fill="url(#azm-av-glow)"/>
        <rect class="av-scan" x="14" y="30" width="12" height="60" fill="#fff"/>
      </g>
      <ellipse cx="79.5" cy="46.5" rx="3.3" ry="2.2" fill="#fff" opacity=".85"/>
      <g class="av-eyes">
        <g class="av-eye"><ellipse cx="49" cy="60" rx="3.9" ry="5.9" fill="#1c4530"/><circle cx="50.3" cy="57.5" r="1.25" fill="#fff" opacity=".9"/></g>
        <g class="av-eye"><ellipse cx="71" cy="60" rx="3.9" ry="5.9" fill="#1c4530"/><circle cx="72.3" cy="57.5" r="1.25" fill="#fff" opacity=".9"/></g>
        <path class="av-happy" d="M45 61.5Q49 55.5 53 61.5M67 61.5Q71 55.5 75 61.5" stroke="#1c4530" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      </g>
      <path class="av-smile" d="M55.5 70.5Q60 74.2 64.5 70.5" stroke="#2a4a39" stroke-width="1.8" fill="none" stroke-linecap="round"/>
      <ellipse class="av-mouth" cx="60" cy="71.6" rx="3.8" ry="3" fill="#24443a"/>
      <g class="av-pod av-pod-l"><circle cx="21" cy="61" r="11" fill="#3e4a43"/><circle cx="21" cy="61" r="7.6" fill="#f6f6ec"/><ellipse class="av-light" cx="21" cy="61" rx="3.6" ry="5.2" fill="#8aab6a"/></g>
      <g class="av-pod av-pod-r"><circle cx="99" cy="61" r="11" fill="#3e4a43"/><circle cx="99" cy="61" r="7.6" fill="#f6f6ec"/><ellipse class="av-light" cx="99" cy="61" rx="3.6" ry="5.2" fill="#8aab6a"/></g>
    </g>`;
  if (!document.getElementById('azm-av-defs')) {
    const defs = document.createElementNS(svgNS, 'svg');
    defs.id = 'azm-av-defs'; defs.setAttribute('aria-hidden', 'true'); defs.setAttribute('width', '0'); defs.setAttribute('height', '0');
    defs.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    defs.innerHTML = AVATAR_DEFS;
    document.body.append(defs);
  }
  const avatar = (cls = '') => {
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 120 122'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', `azm-av ${cls}`.trim());
    svg.innerHTML = AVATAR;
    return svg;
  };
  // Azm's eyes follow the pointer a little (at most 2.4 units), never during reduced motion.
  let lookFrame = 0;
  addEventListener('pointermove', event => {
    if (reduced.matches || lookFrame) return;
    lookFrame = requestAnimationFrame(() => {
      lookFrame = 0;
      const target = (open ? sheet.querySelector('.azm-pose') : trigger)?.getBoundingClientRect();
      if (!target?.width) return;
      const dx = event.clientX - (target.left + target.width / 2), dy = event.clientY - (target.top + target.height / 2);
      const reach = Math.hypot(dx, dy) || 1, pull = Math.min(1, reach / 240);
      document.documentElement.style.setProperty('--azm-look-x', `${(dx / reach * 2.4 * pull).toFixed(2)}px`);
      document.documentElement.style.setProperty('--azm-look-y', `${(dy / reach * 1.8 * pull).toFixed(2)}px`);
    });
  }, { passive: true });
  const setTalk = value => document.documentElement.style.setProperty('--azm-talk', value.toFixed(3));

  /* ---------------------------------------------------------------- the vine */
  const VINE = 'M2 15 C 10 15, 14 8, 22 9 S 34 15, 44 8';
  const vine = (cls, viewBox, d) => {
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', viewBox); svg.setAttribute('class', cls); svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.innerHTML = `<path class="azm-path" d="${d}" pathLength="1"/><path class="azm-pulse" d="${d}" pathLength="1"/>`;
    return svg;
  };
  const leaf = (svg, x, y, size) => {
    const g = document.createElementNS(svgNS, 'g');
    g.innerHTML = `<path class="azm-leaf" d="M${x} ${y} c ${size * .2} ${-size * .9}, ${size * 1.1} ${-size * 1.2}, ${size * 1.6} ${-size * 1.1} c ${-size * .1} ${size * .7}, ${-size * .6} ${size * 1.2}, ${-size * 1.6} ${size * 1.1}Z"/><circle class="azm-bud" cx="${x + size * 1.9}" cy="${y - size * 1.4}" r="${size * .38}"/>`;
    svg.append(g);
  };
  const smallVine = vine('azm-vine', '0 0 50 22', VINE);
  smallVine.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  leaf(smallVine, 44, 8, 4);
  // The large vine is the header's lower edge: one quiet line that carries the state.
  const TRAIL = 'M0 12 C 60 12, 90 6, 150 8 S 250 15, 310 10 S 372 7, 384 9';
  const bigVine = vine('azm-trail', '0 0 400 18', TRAIL);
  leaf(bigVine, 384, 9, 5);

  // Draw a waveform on the vines from real microphone or playback levels.
  let wave = null;
  const trailPath = bigVine.querySelector('.azm-path');
  const smallPath = smallVine.querySelector('.azm-path');
  function startWave(analyser, bars, talk) {
    stopWave();
    const data = new Uint8Array(analyser.fftSize);
    // Only the middle of the vine moves, tapering to still ends, so the trail stays a line that breathes.
    const smooth = new Array(28).fill(0);
    const draw = () => {
      analyser.getByteTimeDomainData(data);
      let level = 0;
      const points = smooth.map((value, i) => {
        const slice = data.subarray(Math.floor(i * data.length / smooth.length), Math.floor((i + 1) * data.length / smooth.length));
        let peak = 0;
        for (const v of slice) peak = Math.max(peak, Math.abs(v - 128));
        smooth[i] = value * .7 + (peak / 128) * .3;
        level = Math.max(level, smooth[i]);
        const envelope = Math.sin(Math.PI * i / (smooth.length - 1));
        return Math.min(1, smooth[i] * 2) * envelope * (i % 2 ? -1 : 1);
      });
      const curve = (x0, width, mid, height) => points.reduce((path, amp, i) => {
        const x = x0 + i * width / (points.length - 1), y = mid + amp * height;
        const px = x - width / (points.length - 1) / 2;
        return path + (i === 0 ? `M${x.toFixed(1)} ${y.toFixed(1)}` : ` Q${px.toFixed(1)} ${y.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`);
      }, '');
      trailPath.setAttribute('d', `M0 10 L60 10 ${curve(60, 270, 10, 7).replace(/^M/, 'L')} L384 10`);
      smallPath.setAttribute('d', `M2 11 L8 11 ${curve(8, 30, 11, 5).replace(/^M/, 'L')} L44 11`);
      if (bars) bars.forEach((bar, i) => bar.style.setProperty('--level', Math.min(1, Math.abs(points[(i * 3) % points.length]) * 1.6 + level * .4).toFixed(2)));
      if (talk) setTalk(Math.min(1, level * 2.6)); // Azm's mouth follows its own voice
      wave = requestAnimationFrame(draw);
    };
    if (reduced.matches) { trailPath.setAttribute('d', 'M0 10 L384 10'); return; }
    wave = requestAnimationFrame(draw);
  }
  function stopWave() {
    if (wave) cancelAnimationFrame(wave);
    wave = null;
    setTalk(0);
    trailPath.setAttribute('d', TRAIL);
    smallPath.setAttribute('d', VINE);
  }

  /* ---------------------------------------------------------------- shell */
  const shell = el('div', { class: 'azm', 'data-state': 'idle' });
  const face = () => el('span', { class: 'azm-face', 'aria-hidden': 'true' }, avatar());
  // The header presence: Azm itself, the vine, the name, and a dot when Azm has something for the person.
  const badge = el('span', { class: 'azm-badge', 'aria-hidden': 'true' });
  const trigger = el('button', { class: 'azm-trigger', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'azm-sheet', 'aria-label': 'Open Azm, your DeepSprout guide', title: 'Azm (Alt+A)' },
    el('span', { class: 'azm-orb', 'aria-hidden': 'true' }, face(), badge), smallVine, el('span', { class: 'azm-label', text: 'Azm' }));
  shell.append(trigger);

  const statusLine = el('p', { class: 'azm-status', role: 'status', 'aria-live': 'polite', text: STATUS.idle });
  const callButton = el('button', { class: 'azm-call-start', type: 'button', 'aria-label': 'Call Azm: talk hands-free', title: 'Call Azm' }, icon(ICONS.phone), el('span', { text: 'Call' }));
  const freshButton = el('button', { class: 'azm-icon-button', type: 'button', 'aria-label': 'Start a new conversation', title: 'New conversation' }, icon(ICONS.fresh));
  const settingsButton = el('button', { class: 'azm-icon-button', type: 'button', 'aria-label': 'Reminders, notifications and voice settings', title: 'Settings' }, icon(ICONS.settings));
  const closeButton = el('button', { class: 'azm-icon-button', type: 'button', 'aria-label': 'Close Azm', title: 'Close (Esc)' }, icon(ICONS.close));
  const log = el('div', { class: 'azm-log', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions', tabindex: '-1' });
  const suggest = el('div', { class: 'azm-suggest', role: 'group', 'aria-label': 'Suggestions' });
  const input = el('textarea', { class: 'azm-input', id: 'azm-input', rows: '1', maxlength: '800', placeholder: 'Ask Azm or say what you want to do…', 'aria-label': 'Message Azm', autocomplete: 'off' });
  const mic = el('button', { class: 'azm-round azm-mic', type: 'button', 'aria-label': 'Speak to Azm' }, icon(ICONS.mic));
  const send = el('button', { class: 'azm-round azm-send', type: 'submit', 'aria-label': 'Send' }, icon(ICONS.send));
  const heard = el('p', { class: 'azm-heard', hidden: true });
  // Recording bar: replaces the text row while the microphone is on, so it is always obvious.
  const recordTime = el('span', { class: 'azm-record-time', text: '0:00' });
  const recordBars = Array.from({ length: 18 }, () => el('i'));
  const recordCancel = el('button', { class: 'azm-round azm-quiet-round', type: 'button', 'aria-label': 'Cancel recording' }, icon(ICONS.close));
  const recordDone = el('button', { class: 'azm-round azm-send', type: 'button', 'aria-label': 'Stop recording' }, icon(ICONS.check));
  const recordBar = el('div', { class: 'azm-record', hidden: true },
    el('span', { class: 'azm-record-dot', 'aria-hidden': 'true' }), el('span', { class: 'azm-record-label', text: 'Listening' }), recordTime,
    el('span', { class: 'azm-record-bars', 'aria-hidden': 'true' }, recordBars), recordCancel, recordDone);
  const speakingStop = el('button', { type: 'button', class: 'azm-speaking', hidden: true, 'aria-label': 'Stop speaking' }, icon(ICONS.speaker), el('span', { text: 'Speaking' }), el('b', { text: 'Stop' }));
  const composeRow = el('div', { class: 'azm-compose-row' }, input, mic, send);
  const form = el('form', { class: 'azm-composer' }, speakingStop, heard, composeRow, recordBar,
    el('p', { class: 'azm-compose-note', text: 'Runs on this computer. Nothing changes until you confirm it.' }));
  // Shown only when something does not work (AI or voice off): one line with the reason and "Why?".
  const alertBar = el('div', { class: 'azm-alert', role: 'status', hidden: true });
  const body = el('div', { class: 'azm-body' }, log, suggest, form);
  const settingsView = el('div', { class: 'azm-log azm-settings', hidden: true });
  const sheet = el('section', { class: 'azm-sheet', id: 'azm-sheet', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'azm-name', hidden: true },
    el('header', { class: 'azm-head' },
      el('figure', { class: 'azm-pose', 'aria-hidden': 'true' }, avatar()),
      el('div', { class: 'azm-title' }, el('h2', { id: 'azm-name', text: 'Azm' }), statusLine),
      el('div', { class: 'azm-head-actions' }, callButton, freshButton, settingsButton, closeButton),
      bigVine),
    alertBar, body, settingsView);
  // The sheet lives on <body>, not inside the header: some headers (the workspace top bar) create their own
  // stacking context, and the sheet must sit above the page. Both parts share the same state attribute.
  const sheetHost = el('div', { class: 'azm azm-sheet-host', 'data-state': 'idle' }, sheet);
  // Toasts: Azm's welcome and "Azm wants to talk" notices, near the header presence.
  const toasts = el('div', { class: 'azm azm-toasts', role: 'region', 'aria-label': 'Messages from Azm' });
  document.body.append(sheetHost, toasts);

  function setState(next, message) {
    if (focusMode && next !== 'focus') { previous = next; return; }
    state = next;
    shell.dataset.state = next;
    sheetHost.dataset.state = next;
    statusLine.textContent = message || STATUS[next] || '';
    shell.dataset.mood = sheetHost.dataset.mood = MOODS[next] || 'idle';
    trigger.setAttribute('aria-label', `Open Azm, your DeepSprout guide. ${STATUS[next] || ''}`);
    if (next === 'completed') setTimeout(() => { if (state === 'completed') setState('idle'); }, 2600);
  }

  /* ---------------------------------------------------------------- mounting */
  const mount = () => {
    const actions = document.querySelector('.member-header-actions, .topbar .actions');
    const header = document.querySelector('.member-header, .topbar, header');
    if (actions) actions.prepend(shell);
    else document.body.append(shell);
    // The workspace app redraws its top bar on every route; put the same Azm element back each time.
    if (workspace && !mount.watching) {
      mount.watching = true;
      new MutationObserver(() => {
        const bar = document.querySelector('.topbar .actions');
        if (bar && !bar.contains(shell)) bar.prepend(shell);
      }).observe(document.getElementById('app') || document.body, { childList: true, subtree: true });
    }
    const measure = () => document.documentElement.style.setProperty('--azm-top', `${Math.round(header?.getBoundingClientRect().bottom || 68)}px`);
    measure(); addEventListener('resize', measure, { passive: true });
    // Pages may reserve their own entry point (data-azm-chat), for example beside the Activities list.
    for (const slot of document.querySelectorAll('[data-azm-chat]')) {
      slot.replaceChildren(el('button', { class: 'azm-inline', type: 'button', onclick: () => toggle(true, 'Which practice should I do now?') },
        face(), 'Ask Azm which practice fits today'));
    }
  };
  if (document.querySelector('.member-header-actions') || workspace) mount();
  else document.addEventListener('DOMContentLoaded', () => setTimeout(mount, 0), { once: true });
  // Moving to another workspace area opens that area's own conversation.
  const areaChanged = () => {
    if (scope() === threadScope) return;
    loadThread();
    if (open) { renderThread(); loadContext(); }
  };
  addEventListener('popstate', areaChanged);
  addEventListener('workspace-navigate', areaChanged);

  /* ---------------------------------------------------------------- focus mode
     While a practice (or any modal dialog) is open, Azm leaves the exercise area entirely. */
  const updateFocus = () => {
    const active = !!document.querySelector('dialog[open]') || document.body.dataset.practiceActive === 'true';
    if (active === focusMode) return;
    focusMode = active;
    if (active) { previous = state === 'focus' ? previous : state; if (call.active) endCall('The call ended because a practice started.'); toast.clear(); if (open) toggle(false, null, true); state = 'focus'; shell.dataset.state = 'focus'; sheetHost.dataset.state = 'focus'; shell.inert = true; }
    else { shell.inert = false; focusMode = false; setState(previous === 'focus' ? 'idle' : previous); }
  };
  new MutationObserver(updateFocus).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open', 'data-practice-active'] });

  /* ---------------------------------------------------------------- open / close */
  async function toggle(show, prompt, quiet) {
    if (show === open) { if (show && prompt) ask(prompt); return; }
    open = show;
    trigger.setAttribute('aria-expanded', String(show));
    if (show) {
      toast.clear();
      sheet.hidden = false;
      sheet.classList.remove('is-opening'); void sheet.offsetWidth;
      if (!reduced.matches) sheet.classList.add('is-opening');
      if (!status) {
        // Health checks can take a moment when a local service is down; never show an empty panel meanwhile.
        log.replaceChildren(el('div', { class: 'azm-pending', 'aria-label': 'Loading' }, el('i'), el('i'), el('i')));
        await loadStatus();
        log.replaceChildren();
      } else if (Date.now() - statusAt > 30000) loadStatus().then(() => log.querySelector('.azm-welcome')?.replaceWith(welcomeView()));
      if (!log.childElementCount) { renderThread(); loadContext(); }
      if (prompt) ask(prompt); else if (matchMedia('(pointer: fine)').matches) input.focus();
    } else {
      sheet.hidden = true;
      stopRecording(true);
      if (!call.active) stopPlayback();
      if (!quiet) trigger.focus();
    }
  }
  trigger.addEventListener('click', () => toggle(!open));
  closeButton.addEventListener('click', () => toggle(false));
  freshButton.addEventListener('click', () => { if (!settingsView.hidden) closeSettings(); thread = []; saveThread(); renderThread(); loadContext(); input.focus(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && call.active && !call.mini) { event.stopPropagation(); minimizeCall(); return; }
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      if (recorder) stopRecording(true); else if (player) stopPlayback(); else toggle(false);
    }
    if (event.altKey && event.key.toLowerCase() === 'a' && !focusMode) { event.preventDefault(); toggle(!open); }
  });

  /* ---------------------------------------------------------------- server */
  let statusAt = 0;
  async function loadStatus() {
    statusAt = Date.now();
    try {
      const response = await fetch('/api/azm/status', { credentials: 'same-origin', headers: { accept: 'application/json' } });
      if (response.status === 401) { status = { signedIn: false }; return status; }
      status = await response.json();
      token = status.requestToken;
      // A different person signed in on this tab: forget the previous person's conversation entirely.
      const owner = store.get(`${THREAD_KEY}:owner`);
      store.set(`${THREAD_KEY}:owner`, status.person || '');
      if (owner !== null && owner !== (status.person || '')) { clearConversations(); loadThread(); log.replaceChildren(); }
      if (!status.enabled || !status.modelReady) setState('offline', status.message ? 'Local AI is offline' : STATUS.offline);
      else if (state === 'offline') setState('idle');
    } catch { status = { enabled: false }; setState('offline'); }
    paintVoice();
    return status;
  }
  // The microphone and call buttons never just go grey: when voice is off they say why, and pressing them explains it.
  const canRecord = () => !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  const voiceProblem = () => !status ? null : !canRecord() ? 'This browser cannot record audio. You can still type to Azm.'
    : !status?.enabled ? 'Azm is turned off on this server.'
    : !status?.audioReady ? (status?.audioProblem || 'The voice service is not running on this computer.') : null;
  function paintVoice() {
    const off = !!voiceProblem();
    for (const control of [mic, callButton]) {
      control.classList.toggle('is-off', off);
      control.setAttribute('aria-disabled', String(off));
    }
    mic.title = off ? `Voice is off: ${voiceProblem()}` : 'Speak to Azm (press again to stop)';
    callButton.title = off ? `Calling is off: ${voiceProblem()}` : 'Call Azm: talk hands-free';
    paintChips();
  }
  function paintChips() {
    const problems = !status || status.signedIn === false ? [] : [
      !(status.enabled && status.modelReady) ? ['ai', 'The AI is offline'] : null,
      voiceProblem() ? ['voice', 'Voice and calls are off'] : null].filter(Boolean);
    alertBar.hidden = !problems.length || !settingsView.hidden;
    alertBar.replaceChildren(...problems.map(([kind, text]) => el('button', { type: 'button', class: 'azm-alert-item', onclick: () => explain(kind) },
      el('i', { 'aria-hidden': 'true' }), el('span', { text }), el('b', { text: 'Why?' }))));
  }
  let emailOn = true;
  // A chip answers "why?" right in the conversation, with the fix and a way to check again.
  function explain(kind) {
    if (!settingsView.hidden) closeSettings();
    log.querySelector('.azm-explain')?.remove();
    const again = button('Check again', 'quiet', { onclick: async event => {
      event.currentTarget.disabled = true; event.currentTarget.textContent = 'Checking…';
      await loadStatus(); explain(kind);
    } });
    const node = kind === 'ai'
      ? card('info', 'spark', 'The AI', el('p', { class: 'azm-headline', text: status?.modelReady ? `Ready · ${status.model}` : 'Offline' }),
        el('p', { text: status?.modelReady ? 'Azm’s language model runs on this computer through Ollama. Nothing you type leaves it.' : `${status?.message || 'Ollama is not running.'} Start everything with scripts\\start-deepsprout.ps1. Your next step and the buttons below still work.` }), actions(again))
      : kind === 'voice'
        ? card('info', 'mic', 'Voice and calls', el('p', { class: 'azm-headline', text: voiceProblem() ? 'Voice is off' : `Ready · ${(status.voices || []).length || 1} voice${(status.voices || []).length === 1 ? '' : 's'} installed` }),
          el('p', { text: voiceProblem() || 'Press the microphone to say one thing, or Call to talk hands-free. Speech is turned into text on this computer and never stored.' }),
          actions(voiceProblem() ? again : button('Call Azm now', 'primary', { onclick: () => startCall() })))
        : card('info', 'bell', 'Where notices reach you', el('ul', { class: 'azm-list' },
            row(el('strong', { text: 'In DeepSprout' }), 'The bell and Azm’s own messages', 'On', 'done'),
            row(el('strong', { text: 'Push on this device' }), 'Even with no DeepSprout tab open', pushHere ? 'On' : 'Off', pushHere ? 'done' : null),
            row(el('strong', { text: 'Email' }), status?.emailReady ? 'Sent to your verified address through DeepSprout’s mail server (SMTP)' : 'Needs SMTP settings and a verified email address', status?.emailReady && emailOn ? 'On' : 'Off', status?.emailReady && emailOn ? 'done' : null)),
          actions(button('Notification settings', 'quiet', { onclick: () => openSettings('notifications') })));
    node.classList.add('azm-explain');
    log.append(node);
    node.scrollIntoView({ block: 'nearest', behavior: reduced.matches ? 'auto' : 'smooth' });
  }
  const api = async (method, path, data, raw, retried) => {
    if (!token) await loadStatus();
    const response = await fetch(path, {
      method, credentials: 'same-origin',
      headers: { accept: 'application/json', ...(token ? { RequestVerificationToken: token } : {}), ...(data !== undefined && !raw ? { 'content-type': 'application/json' } : {}), ...(raw ? { 'content-type': raw } : {}) },
      body: data === undefined ? undefined : raw ? data : JSON.stringify(data)
    });
    // An expired request token (for example after the server restarted) is a 400 with no body: refresh it and retry once.
    if (response.status === 400 && method !== 'GET' && !retried && !(await response.clone().text()).trim()) {
      await loadStatus();
      if (token) return api(method, path, data, raw, true);
    }
    const type = response.headers.get('content-type') || '';
    const payload = type.includes('json') ? await response.json().catch(() => null) : type.startsWith('audio') ? await response.blob() : await response.text();
    return { ok: response.ok, status: response.status, body: payload };
  };
  const problem = result => typeof result.body === 'string' && result.body.length && result.body.length < 300 ? result.body
    : result.body?.message || result.body?.title || result.body?.detail || (result.status === 401 ? 'Please sign in again.' : result.status === 0 ? 'DeepSprout could not be reached. Check your connection.' : `The request was not completed (HTTP ${result.status}).`);
  // Like api(), but throws the server's own explanation, so a card never claims success the server did not give.
  const must = async (method, path, data) => {
    const result = await api(method, path, data).catch(() => ({ ok: false, status: 0 }));
    if (!result.ok) throw new Error(problem(result));
    return result.body;
  };

  /* ---------------------------------------------------------------- conversation */
  const saveThread = () => store.set(`${THREAD_KEY}:${threadScope}`, JSON.stringify(thread.slice(-20)));
  function clearConversations() {
    for (const area of ['personal', 'home', 'student', 'staff', 'institution', 'admin']) store.drop(`${THREAD_KEY}:${area}`);
    store.drop(THREAD_KEY); thread = [];
  }
  function renderThread() {
    log.replaceChildren();
    if (status && status.signedIn === false) { log.append(el('p', { class: 'azm-say', text: 'Sign in to talk with Azm about your plan, activities and progress.' })); return; }
    if (thread.length) {
      log.append(el('p', { class: 'azm-earlier', text: 'Earlier in this conversation' }));
      for (const turn of thread) {
        if (turn.role === 'user') log.append(el('p', { class: 'azm-you', text: turn.text }));
        else log.append(el('div', { class: 'azm-turn' }, el('p', { class: 'azm-say', text: turn.text })));
      }
      log.append(el('p', { class: 'azm-earlier', text: 'Buttons from earlier answers are not repeated. Ask again to bring one back.' }));
    } else log.append(welcomeView());
    // A new conversation starts at the top (greeting, then the next step); an earlier one at its latest turn.
    requestAnimationFrame(() => { log.scrollTop = thread.length ? log.scrollHeight : 0; });
  }
  const dayPart = () => { const hour = new Date().getHours(); return hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'; };
  const hello = () => `${dayPart()}${status?.name ? `, ${status.name}` : ''}`;
  function greeting() {
    if (status && (!status.enabled || !status.modelReady)) return 'My local AI service isn’t running, so I can’t answer questions right now. The actions below still work, and everything else in DeepSprout is unaffected.';
    return 'Tell me what you want to do — by typing, speaking or calling. I’ll bring the right step here for you to confirm.';
  }
  // Quick actions for this workspace. "fill" puts words in the box to finish; "ask" sends them.
  function quickActions() {
    const area = currentPage();
    const sets = {
      student: [['task', 'My tasks', 'What is due soon', { ask: 'What tasks are due soon?' }], ['info', 'Explain a task', 'Rubric and how to submit', { fill: 'Explain my task ' }]],
      staff: [['review', 'Missing records', 'Sessions without attendance', { ask: 'Which sessions are missing attendance?' }], ['pen', 'Draft a report', 'Factual, from your records', { ask: 'Draft a factual report for the last 30 days' }]],
      institution: [['users', 'Our team', 'Coaches and Supervisors', { ask: 'Who are our coaches?' }], ['pen', 'Draft an initiative', 'Ready for the Builder', { fill: 'Draft a 4-week initiative on ' }]],
      admin: [['shield', 'Moderation', 'What is waiting', { ask: 'What is waiting in the moderation queue?' }], ['pen', 'Draft a practice', 'For human review', { fill: 'Draft a level 1 practice about ' }]]
    };
    const personal = [['sun', 'My day', 'Plan, practice, routines', { ask: 'What should I do next?' }], ['bell', 'Remind me', 'A reminder at a time you pick', { fill: 'Remind me to ' }],
      ['sprout', 'Practise', 'One at your level', { ask: 'Start a practice at my level' }]];
    return [['phone', 'Call Azm', voiceProblem() ? 'Voice is off · see why' : 'Talk hands-free', { call: true }],
      ...(sets[area] || (status?.individual ? personal : [['compass', 'What can you do?', 'Here, on this page', { ask: 'What can you help me with on this page?' }]]))].slice(0, 4);
  }
  function welcomeView() {
    const list = el('ul', { class: 'azm-menu', 'aria-label': 'Things Azm can do here' }, quickActions().map(([glyph, title, detail, does], index) =>
      el('li', { style: `--i:${index}` }, el('button', { type: 'button', class: 'azm-menu-item', 'data-call': does.call ? (voiceProblem() ? 'off' : 'on') : null,
        onclick: () => does.call ? startCall() : does.ask ? ask(does.ask) : (input.value = does.fill, input.dispatchEvent(new Event('input')), input.focus(), input.setSelectionRange(input.value.length, input.value.length)) },
        el('span', { class: 'azm-menu-icon' }, icon(ICONS[glyph])),
        el('span', { class: 'azm-menu-text' }, el('strong', { text: title }), el('small', { text: detail })),
        el('span', { class: 'azm-menu-go' }, icon(ICONS.send))))));
    return el('div', { class: 'azm-turn azm-intro azm-welcome' },
      el('h3', { class: 'azm-hello', text: hello() }),
      el('p', { class: 'azm-lede', text: greeting() }),
      status?.signedIn === false ? null : list);
  }
  // What opens with Azm: one real next action and suggestions from the person's own records (no model needed).
  let contextCards = null;
  async function loadContext() {
    renderSuggestions([]);
    if (status?.signedIn === false) return;
    const result = await api('POST', '/api/azm/context', { page: currentPage(), client: clientContext() }).catch(() => null);
    const data = result?.ok ? result.body : { suggestions: [], cards: [] };
    contextCards?.remove();
    // Only for a fresh conversation: once a question is underway, its own answer is the next step.
    if (!thread.length && !busy && !log.querySelector('.azm-you') && data.cards?.length) {
      contextCards = el('div', { class: 'azm-next' }, el('h3', { class: 'azm-heading', text: 'Next step' }), data.cards.map(renderCard).filter(Boolean));
      log.append(contextCards);
    }
    renderSuggestions(data.suggestions || []);
    checkNotices();
  }
  // After an action succeeds, suggestions are rebuilt from the records, so a finished step is not suggested again.
  async function refreshSuggestions() {
    const r = await api('POST', '/api/azm/context', { page: currentPage(), client: clientContext() }).catch(() => null);
    if (r?.ok && !busy) renderSuggestions(r.body.suggestions || []);
  }
  function renderSuggestions(items) {
    suggest.replaceChildren(...items.slice(0, 4).map(text => el('button', { type: 'button', text, onclick: () => ask(text) })));
    suggest.hidden = !items.length;
  }
  async function checkNotices() {
    try {
      const result = await api('GET', '/api/notifications?pageSize=5');
      const notice = result.body?.items?.find(item => item.context === 'Azm' && item.status === 'Ready');
      if (!notice || thread.length) return;
      log.append(el('div', { class: 'azm-notice' }, icon(ICONS.bell), el('div', {}, el('strong', { text: notice.title }), el('span', { text: notice.text })),
        el('a', { class: 'azm-link', href: `/api/notifications/${notice.id}/open`, text: 'Open' })));
    } catch { /* notices are optional */ }
  }
  const clientContext = () => {
    const shield = window.DeepSproutShield?.view?.();
    return { shieldState: shield?.state || null, shieldDetail: shield ? (shield.error || '').slice(0, 190) : null, activityInProgress: focusMode };
  };

  form.addEventListener('submit', event => { event.preventDefault(); ask(input.value, spokenTurn); });
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); ask(input.value, spokenTurn); } });
  input.addEventListener('input', () => {
    input.style.height = 'auto'; input.style.height = `${Math.min(120, input.scrollHeight)}px`;
    input.style.overflowY = input.scrollHeight > 120 ? 'auto' : 'hidden';
    if (!input.value) { spokenTurn = false; heard.hidden = true; }
  });
  if (matchMedia('(max-width: 650px)').matches) input.placeholder = 'Ask Azm…';

  // Follow-ups suggested from the cards of the last answer (always the person's own choice to send).
  function followUps(cards) {
    const out = [];
    for (const card of cards) {
      const d = card.data || {};
      if (card.type === 'practice-review') (d.questions || []).filter(q => !q.correct).slice(0, 2).forEach(q => out.push(`Why was question ${q.number} wrong?`));
      if (card.type === 'opportunities' && d.items?.[0]) out.push(`Register me for “${d.items[0].title}”`);
      if (card.type === 'insights-chart' && (d.periods || []).length < 2) out.push('Compare with the previous period');
      if (card.type === 'today' && (d.items || []).some(i => i.kind === 'practice')) out.push('Start today’s practice');
      if (card.type === 'activities') out.push('Start a practice at my level');
      if (card.type === 'automation-list' && (d.items || []).length) out.push('Pause one of my reminders');
    }
    return [...new Set(out)];
  }

  // During a call (inCall) the turn is drawn in the conversation as usual, but the call speaks the reply itself,
  // so this returns the answer instead of playing it.
  async function ask(text, spoken, inCall) {
    const message = String(text || '').trim();
    if (!message || busy) return null;
    if (!open && !inCall) return toggle(true, message);
    if (!settingsView.hidden) closeSettings();
    log.querySelector('.azm-explain')?.remove();
    busy = true; send.disabled = true; mic.disabled = true;
    input.value = ''; input.style.height = ''; heard.hidden = true; spokenTurn = false;
    renderSuggestions([]);
    contextCards?.remove(); contextCards = null;
    log.querySelector('.azm-intro')?.remove();
    log.append(el('p', { class: 'azm-you', text: message }, spoken ? el('small', { text: 'Spoken' }) : null));
    const reply = el('div', { class: 'azm-turn', 'aria-busy': 'true' }, el('div', { class: 'azm-pending', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')));
    log.append(reply); log.scrollTop = log.scrollHeight;
    setState('thinking');
    const slow = setTimeout(() => { if (busy) setState('working'); }, 1200);
    const history = thread.slice(-6).map(turn => ({ role: turn.role, text: turn.text.slice(0, 1200) }));
    let result;
    try { result = await api('POST', '/api/azm/chat', { message, page: currentPage(), history, client: clientContext() }); }
    catch { result = { ok: false, status: 0, body: 'Azm could not be reached. Check your connection.' }; }
    clearTimeout(slow);
    busy = false; send.disabled = false; mic.disabled = false;
    reply.removeAttribute('aria-busy'); reply.replaceChildren();
    if (!result.ok) {
      reply.append(el('p', { class: 'azm-say azm-error', text: problem(result) }),
        el('div', { class: 'azm-actions' }, el('button', { class: 'azm-button quiet', type: 'button', text: 'Try again', onclick: () => { reply.remove(); log.lastElementChild?.remove(); ask(message, spoken); } })));
      setState('error', result.status === 429 ? 'Taking a short pause' : STATUS.error);
      return inCall ? { failed: true, reply: problem(result), cards: [] } : null;
    }
    const data = result.body;
    reply.append(el('p', { class: 'azm-say', text: data.reply }));
    // When the answer has an action, the supporting records fold away beneath it (still one click away).
    const drawn = (data.cards || []).map(renderCard).filter(Boolean);
    const action = drawn.filter(node => node.dataset.kind !== 'info');
    const info = drawn.filter(node => node.dataset.kind === 'info');
    if (action.length && info.length) reply.append(...action, el('details', { class: 'azm-behind' }, el('summary', { text: `Show the records behind this (${info.length})` }), ...info));
    else reply.append(...drawn);
    if (data.state === 'unavailable') setState('offline');
    else setState(data.state === 'confirm' ? 'confirm' : data.state === 'action' ? 'action' : 'completed');
    thread.push({ role: 'user', text: message }, { role: 'assistant', text: data.reply });
    saveThread();
    renderSuggestions(followUps(data.cards || []).filter(text => text.toLowerCase() !== message.toLowerCase()));
    log.scrollTop = reply.offsetTop - 12;
    if (inCall) return { ...data, actions: action.length, node: reply };
    // Spoken replies only when the person spoke, or turned "read replies aloud" on. Never unprompted.
    if (data.state !== 'unavailable' && (spoken || voiceReplies())) speak(data.reply);
    return data;
  }

  /* ---------------------------------------------------------------- voice in
     Turn-based: press the microphone, speak, press stop. The microphone is released as soon as recording ends. */
  let recorder = null, stream = null, audioContext = null, recordTimer = null, recordClock = null;
  const MAX_RECORDING = 20000;
  const micAvailable = () => !!(status?.audioReady && navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  mic.addEventListener('click', () => recorder ? stopRecording() : voiceProblem() ? (open ? explain('voice') : toggle(true).then(() => explain('voice'))) : startRecording());
  recordDone.addEventListener('click', () => stopRecording());
  recordCancel.addEventListener('click', () => stopRecording(true));
  async function startRecording() {
    if (busy || mic.disabled) return;
    stopPlayback();
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (error) {
      setState('error', error?.name === 'NotAllowedError' ? 'Microphone permission was not given' : 'No microphone is available');
      heard.hidden = false;
      heard.textContent = error?.name === 'NotAllowedError'
        ? 'Microphone access is blocked for this site. Allow it in the browser’s address bar, or type instead.'
        : 'No microphone could be opened. You can type instead.';
      return;
    }
    audioContext ||= new AudioContext();
    if (audioContext.state === 'suspended') await audioContext.resume().catch(() => {});
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser(); analyser.fftSize = 1024;
    source.connect(analyser);
    const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t)) || '';
    const chunks = [];
    recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = async () => {
      const cancelled = recorder?.cancelled;
      releaseMic(); stopWave(); showRecording(false);
      recorder = null;
      if (cancelled || !chunks.length) { setState('idle', cancelled ? 'Recording cancelled' : STATUS.idle); return; }
      const blob = new Blob(chunks, { type: (type || 'audio/webm').split(';')[0] });
      setState('transcribing');
      mic.disabled = true;
      const result = await api('POST', '/api/azm/transcribe', blob, blob.type).catch(() => ({ ok: false, status: 0 }));
      mic.disabled = false;
      if (!result.ok || !result.body?.text) {
        setState('error', result.ok ? 'I didn’t catch any words' : 'Voice input is unavailable');
        heard.hidden = false;
        heard.textContent = result.ok ? 'I didn’t catch any words. Try again a little closer to the microphone, or type instead.' : `${problem(result)} You can type instead.`;
        return;
      }
      const words = result.body.text;
      if (reviewVoice()) {
        // Transcription preview: the person sees (and can fix) what was heard before it is sent.
        input.value = words; input.dispatchEvent(new Event('input')); input.focus();
        spokenTurn = true;
        heard.hidden = false; heard.textContent = 'Heard you. Check the words, then send.';
        setState('idle', 'Check the words, then send');
      } else ask(words, true);
    };
    recorder.start();
    showRecording(true);
    setState('listening');
    startWave(analyser, recordBars);
    const started = Date.now();
    recordClock = setInterval(() => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      recordTime.textContent = `0:${String(seconds).padStart(2, '0')}`;
      recordTime.dataset.late = seconds >= MAX_RECORDING / 1000 - 5 ? 'true' : '';
    }, 250);
    recordTimer = setTimeout(() => stopRecording(), MAX_RECORDING);
  }
  function showRecording(on) {
    recordBar.hidden = !on; composeRow.hidden = on;
    clearInterval(recordClock);
    if (on) { recordTime.textContent = '0:00'; recordDone.focus(); }
    else { recordBars.forEach(bar => bar.style.removeProperty('--level')); }
  }
  function stopRecording(cancel) {
    clearTimeout(recordTimer);
    if (!recorder) return;
    recorder.cancelled = !!cancel;
    if (recorder.state !== 'inactive') recorder.stop();
  }
  const releaseMic = () => { stream?.getTracks().forEach(track => track.stop()); stream = null; };

  /* ---------------------------------------------------------------- voice out */
  let player = null;
  const voiceReplies = () => store.get(VOICE_KEY, localStorage) === 'on';
  const reviewVoice = () => store.get(REVIEW_KEY, localStorage) !== 'off';
  // Speaks text and resolves when playback ends, is stopped, or cannot happen ("ended", "stopped", "failed", "limit").
  let playbackDone = null, outLevel = null;
  async function speak(text, voice) {
    if (!status?.audioReady) return 'failed';
    const result = await api('POST', '/api/azm/speak', { text: text.slice(0, 700), voice: voice || null }).catch(() => null);
    if (!result?.ok || !(result.body instanceof Blob)) {
      setState('error', 'Spoken reply unavailable · the text is the full answer');
      return result?.status === 402 ? 'limit' : 'failed';
    }
    stopPlayback();
    const url = URL.createObjectURL(result.body);
    player = new Audio(url);
    audioContext ||= new AudioContext();
    if (audioContext.state === 'suspended') await audioContext.resume().catch(() => {});
    try {
      const source = audioContext.createMediaElementSource(player);
      const analyser = audioContext.createAnalyser(); analyser.fftSize = 1024;
      source.connect(analyser); analyser.connect(audioContext.destination);
      outLevel = analyser;
      startWave(analyser, null, true);
    } catch { /* playback still works without the waveform */ }
    const finished = new Promise(resolve => { playbackDone = resolve; });
    player.onended = () => { URL.revokeObjectURL(url); stopPlayback('ended'); setState(call.active ? 'calling' : 'idle'); };
    player.onerror = () => { stopPlayback('failed'); setState('error', 'Spoken reply could not play · the text is the full answer'); };
    speakingStop.hidden = call.active;
    setState('speaking');
    player.play().catch(() => { stopPlayback('failed'); setState('idle', 'Press play in settings to hear Azm'); });
    return finished;
  }
  function stopPlayback(reason = 'stopped') {
    if (player) { player.onended = player.onerror = null; player.pause(); player.removeAttribute('src'); player = null; }
    outLevel = null;
    speakingStop.hidden = true;
    playbackDone?.(reason); playbackDone = null;
    if (state === 'speaking') { stopWave(); setState(call.active ? 'calling' : 'idle'); }
  }
  speakingStop.addEventListener('click', () => stopPlayback());

  /* ---------------------------------------------------------------- cards: shared pieces
     kind "info" = facts from records (quiet surface); kind "action" = something the person can do or confirm. */
  const card = (kind, glyph, label, ...children) => el('section', { class: 'azm-card', 'data-kind': kind },
    el('p', { class: 'azm-card-label' }, icon(ICONS[glyph] || ICONS.leaf), el('span', { text: label })), ...children);
  const link = (href, text) => el('a', { href, text });
  const row = (title, detail, tag, tone) => el('li', { class: 'azm-row' }, title, detail ? el('small', { text: detail }) : null, tag ? el('span', { class: 'azm-tag', 'data-tone': tone || null, text: tag }) : null);
  const result = (node, ok, text) => { node.querySelector(':scope > .azm-result')?.remove(); node.append(el('p', { class: 'azm-result', 'data-tone': ok ? 'done' : 'error', role: ok ? 'status' : 'alert' }, ok ? icon(ICONS.check) : null, el('span', { text }))); };
  const dateText = value => { const d = new Date(String(value).length === 10 ? `${value}T12:00:00` : value); return isNaN(d) ? value : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }); };
  const toneOf = s => /complete|confirmed|done|approved/i.test(s || '') ? 'done' : /missed|overdue|cancel|waiting|full|closed/i.test(s || '') ? 'warn' : null;
  const button = (text, kind = 'primary', props = {}) => el('button', { class: `azm-button ${kind}`, type: 'button', text, ...props });
  const linkButton = (href, text, kind = 'quiet') => el('a', { class: `azm-button ${kind}`, href, text });
  const actions = (...items) => el('div', { class: 'azm-actions' }, items);
  const source = text => el('p', { class: 'azm-source', text });
  // Runs one confirmed action through its real endpoint and shows that endpoint's own result.
  async function perform(node, control, busyText, work) {
    const label = control.textContent;
    control.disabled = true; control.dataset.busy = 'true'; control.textContent = busyText;
    node.querySelectorAll('.azm-actions button').forEach(item => { item.disabled = true; });
    setState('working', busyText);
    try {
      const message = await work();
      node.querySelector(':scope > .azm-actions')?.remove();
      node.dataset.done = 'true';
      result(node, true, message);
      setState('completed');
      refreshSuggestions();
      return true;
    } catch (error) {
      node.querySelectorAll('.azm-actions button').forEach(item => { item.disabled = false; });
      control.textContent = label; delete control.dataset.busy;
      result(node, false, error.message || 'That did not go through. Nothing was changed.');
      setState('error');
      return false;
    }
  }
  const dismiss = (node, text = 'Nothing was changed.') => button('Not now', 'quiet', { onclick: () => { node.querySelector(':scope > .azm-actions')?.remove(); result(node, true, text); setState('idle'); } });
  const chips = (options, selected, onPick, label) => {
    const group = el('div', { class: 'azm-choice', role: 'radiogroup', 'aria-label': label });
    const paint = value => group.querySelectorAll('button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.value === value)));
    for (const [value, text] of options) group.append(el('button', { type: 'button', role: 'radio', 'data-value': value, text, onclick: () => { paint(value); onPick(value); } }));
    paint(selected);
    return group;
  };
  const dayPicker = (days, onChange) => {
    const chosen = new Set(days);
    const group = el('div', { class: 'azm-days', role: 'group', 'aria-label': 'Days' });
    DAYS.forEach((day, index) => group.append(el('button', { type: 'button', 'aria-pressed': String(chosen.has(day) || chosen.has(index)), text: DAY_NAMES[day], onclick: event => {
      const key = typeof days[0] === 'number' ? index : day;
      chosen.has(key) ? chosen.delete(key) : chosen.add(key);
      event.currentTarget.setAttribute('aria-pressed', String(chosen.has(key)));
      onChange([...chosen].sort((a, b) => (typeof a === 'number' ? a - b : DAYS.indexOf(a) - DAYS.indexOf(b))));
    } })));
    return group;
  };
  // Inputs get a <label>; groups of buttons get a labelled group, so clicking the caption never presses a button.
  const field = (label, control) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(control.tagName)
    ? el('label', { class: 'azm-field' }, el('span', { text: label }), control)
    : el('div', { class: 'azm-field', role: 'group', 'aria-label': label }, el('span', { text: label }), control);
  const compare = (before, after) => el('div', { class: 'azm-compare' }, el('div', {}, el('b', { text: 'Now' }), before), icon(ICONS.send), el('div', {}, el('b', { text: 'After' }), after));

  /* ---------------------------------------------------------------- cards: the trusted catalog */
  const RENDER = {
    today(d) {
      const items = (d.items || []).map(i => row(link(i.href, i.title), [i.family, i.minutes && `${i.minutes} min`].filter(Boolean).join(' · ') || (i.kind === 'routine' ? 'Offline routine (self-reported)' : ''), i.status, toneOf(i.status)));
      if (d.review) items.unshift(row(el('strong', { text: `Weekly Review · Week ${d.review.week}` }), d.review.overdue ? `Was due ${dateText(d.review.dueOn)}` : 'Open today', d.review.overdue ? 'Overdue' : 'Open', d.review.overdue ? 'warn' : null));
      for (const s of d.upcoming || []) items.push(row(link(s.href, s.title), s.startsLocal, s.registration, toneOf(s.registration)));
      const node = card('info', 'route', 'Today', items.length ? el('ul', { class: 'azm-list' }, items) : el('p', { class: 'azm-empty', text: d.planStatus ? 'Nothing else is scheduled for today.' : 'You have no active plan yet. Your Roadmap shows your plan preview.' }));
      // Action first: the most important due item gets a real button, not just a mention.
      const practice = (d.items || []).find(i => i.kind === 'practice' && i.status === 'Due');
      if (d.review) node.append(actions(button('Do the Weekly Review here', 'primary', { onclick: event => inlineContext(node, event.currentTarget, 'weekly-review') })));
      else if (practice) node.append(actions(linkButton(practice.href, `Start ${practice.title}`, 'primary')));
      return node;
    },
    plan(d) {
      const week = el('div', { class: 'azm-week', 'aria-label': 'This week' }, ...(d.thisWeek || []).filter(i => i.kind === 'practice').slice(0, 7).map(i =>
        el('span', { title: `${i.title} · ${i.status}` }, i.weekday, el('i', { 'data-s': i.status }), el('span', { class: 'azm-visually-hidden', text: `${i.title}: ${i.status}` }))));
      return card('info', 'route', `Roadmap · ${d.status}${d.week ? ` · Week ${d.week}, day ${d.day}` : ''}`,
        el('p', { class: 'azm-meta-line', text: [d.daysPerWeek && `${d.daysPerWeek} practice days a week`, d.minutes && `${d.minutes} min each`, (d.families || []).join(', ')].filter(Boolean).join(' · ') }),
        week.childElementCount ? week : null,
        actions(linkButton('/member/recovery-plan', 'Open Roadmap')));
    },
    'weekly-review': weeklyReview,
    'practice-start'(d) {
      return card('action', 'sprout', d.planned ? 'Today’s plan practice' : 'Practice at your level',
        el('p', { class: 'azm-headline', text: d.title }),
        el('p', { class: 'azm-meta-line', text: `${d.family} · Level ${d.level} · about ${d.minutes} min` }),
        el('p', { text: d.instructions }),
        actions(linkButton(d.href, 'Start practice', 'primary')),
        source('Azm steps aside while you practise. Scores come only from DeepSprout’s answer checking.'));
    },
    'practice-review'(d) {
      const items = (d.questions || []).map(q => el('li', { class: 'azm-qa', 'data-correct': String(!!q.correct) },
        el('p', { class: 'azm-q' }, el('b', { text: `${q.number}. ` }), q.question),
        el('p', { class: 'azm-a' }, el('span', { class: 'azm-mark', text: q.correct ? '✓' : '✗', 'aria-hidden': 'true' }), `Your answer: ${q.yourAnswer}`),
        q.correct ? null : el('p', { class: 'azm-a' }, el('span', { class: 'azm-mark', text: '→', 'aria-hidden': 'true' }), `Correct: ${q.correctAnswer}`),
        q.explanation ? el('p', { class: 'azm-why', text: q.explanation }) : null));
      return card('info', 'review', `Review · ${d.title}`,
        d.score ? el('p', { class: 'azm-headline', text: `${d.score.correctCount} of ${d.score.questionCount} correct` }) : null,
        el('ol', { class: 'azm-qas' }, items),
        source('A review of a finished attempt. Your score and Garden stay exactly as recorded.'));
    },
    'routine-checkin'(d) {
      let status = d.status;
      const node = card('action', 'leaf', 'Offline routine · self-reported',
        el('p', { class: 'azm-headline', text: d.title }),
        el('p', { class: 'azm-meta-line', text: `Today, ${dateText(d.date)}${d.current ? ` · currently ${d.current}` : ''}` }),
        chips([['done', 'I did it'], ['skipped', 'I skipped it']], status, value => { status = value; save.textContent = value === 'done' ? 'Record as done' : 'Record as skipped'; }, 'What happened today'));
      const save = button(status === 'done' ? 'Record as done' : 'Record as skipped');
      save.addEventListener('click', () => perform(node, save, 'Recording…', async () => {
        await must('PUT', `/api/offline-routines/${d.id}/check-in`, { status });
        return `Recorded for today as ${status}. It counts as self-reported${status === 'done' ? ' and can grow a flower in your Garden' : ''}.`;
      }));
      node.append(actions(save, dismiss(node, 'Nothing was recorded.')), source('Only today can be recorded, and only by you.'));
      return node;
    },
    'routine-change'(d) {
      const after = { ...d.after };
      const node = card('action', 'sliders', `Change routine · ${after.title}`,
        compare(`${d.before.days.map(i => DAY_NAMES[DAYS[i]]).join(', ')} · ${d.before.minutes ?? '—'} min${d.before.paused ? ' · paused' : ''}`, el('span', { class: 'azm-after' })));
      const paintAfter = () => { node.querySelector('.azm-after').textContent = `${after.days.map(i => DAY_NAMES[DAYS[i]]).join(', ') || 'no days'} · ${after.durationMinutes ?? '—'} min${after.paused ? ' · paused' : ''}`; };
      const minutes = el('input', { type: 'number', min: '1', max: '120', value: after.durationMinutes ?? '', oninput: e => { after.durationMinutes = e.target.value ? Number(e.target.value) : null; paintAfter(); } });
      const paused = el('input', { type: 'checkbox', checked: after.paused || null, onchange: e => { after.paused = e.target.checked; paintAfter(); } });
      node.append(field('Days', dayPicker(after.days, days => { after.days = days; paintAfter(); })),
        el('div', { class: 'azm-inline-fields' }, field('Minutes', minutes), el('label', { class: 'azm-toggle' }, 'Paused', paused)));
      paintAfter();
      const save = button('Save routine');
      save.addEventListener('click', () => perform(node, save, 'Saving…', async () => {
        if (!after.days.length) throw new Error('Choose at least one day.');
        await must('PUT', `/api/offline-routines/${d.id}`, { title: after.title, days: after.days, recurrence: after.recurrence, paused: after.paused, durationMinutes: after.durationMinutes, hint: after.hint ?? null });
        return 'Saved. Past check-ins stay exactly as recorded.';
      }));
      node.append(actions(save, dismiss(node)));
      return node;
    },
    registration: registrationCard,
    activities(d) {
      return card('info', 'sprout', 'Practices you can open now', el('ul', { class: 'azm-list' }, (d.items || []).map(item =>
        row(item.options?.[0] ? link(item.options[0].href, item.options[0].title) : el('strong', { text: item.family }),
          `${item.family} · ${item.options?.[0]?.minutes ?? '?'} min`, `Level ${item.level}`, item.nextLevelAvailable ? 'done' : null))),
        source('Scores and levels come only from DeepSprout’s own answer checking (system-scored).'));
    },
    garden(d) {
      return card('info', 'leaf', 'What grew your Garden', el('ul', { class: 'azm-list' }, (d.trees || []).map(tree =>
        row(el('strong', { text: tree.title }), tree.recent?.[0] ? `Latest: ${tree.recent[0].title} · ${tree.recent[0].detail} (${tree.recent[0].evidence})` : 'No reward-eligible practice yet', tree.stage))),
        source(`${d.routineDays} offline routine days (self-reported) · ${d.attendance} attendance records (supervisor-confirmed)`),
        actions(linkButton('/garden', 'Open Garden')));
    },
    'insights-chart'(d) {
      const periods = d.periods || [];
      const max = Math.max(1, ...d.series.flatMap(s => s.values.filter(v => v != null)));
      const chart = el('div', { class: 'azm-chart' }, d.series.map(s => el('div', { class: 'azm-series' },
        el('span', {}, s.label, el('small', { text: s.source })),
        el('div', { class: 'azm-bars' }, s.values.map((v, i) => el('div', { class: 'azm-bar', 'data-p': periods.length > 1 && i === 0 ? '1' : null },
          periods[i]?.label || '', v == null ? el('span', { class: 'azm-none', title: 'Not measured' }) : el('b', { style: `width:${Math.max(2, v / max * 100)}%` }), el('em', { text: v == null ? '—' : v })))))));
      const table = el('table', {}, el('thead', {}, el('tr', {}, el('th', { text: 'Measure' }), periods.map(p => el('th', { text: p.label })))),
        el('tbody', {}, d.series.map(s => el('tr', {}, el('td', { text: `${s.label} (${s.source})` }), s.values.map(v => el('td', { text: v == null ? 'not measured' : v }))))));
      return card('info', 'chart', d.title, chart,
        periods.length > 1 ? el('div', { class: 'azm-legend' }, periods.map((p, i) => el('span', { 'data-p': i === 0 ? '1' : null, text: `${p.label} (${dateText(p.from)}–${dateText(p.to)})` }))) : null,
        source('Hatched means nothing was recorded. It is not the same as zero.'),
        el('details', {}, el('summary', { text: 'Show as a table' }), table));
    },
    'shield-status'(d) {
      return card('info', 'shield', 'Digital Shield', el('p', { text: `Extension: ${d.state} (as reported by this browser).` }),
        source(d.usageDays ? `${d.usageDays} days of browser usage measured.` : 'No browser usage has been measured yet.'),
        actions(linkButton(d.href, 'Open Digital Shield')));
    },
    protection: d => shieldCard(d, 'protect'),
    'usage-reminder': d => shieldCard(d, 'reminder'),
    automation(d) {
      const value = { text: d.text, days: [...d.days], time: d.time };
      const title = d.kind === 'weekly-summary' ? 'Weekly summary' : d.kind === 'new-opportunity' ? `Alert · new “${d.topic}” opportunities` : 'Reminder';
      const text = el('input', { maxlength: '140', value: value.text, oninput: e => { value.text = e.target.value; } });
      const time = el('input', { type: 'time', value: value.time, oninput: e => { value.time = e.target.value; } });
      const node = card('action', 'bell', title,
        d.kind === 'reminder' ? field('Message', text) : el('p', { text: d.text }),
        field('Days', dayPicker(value.days, days => { value.days = days; })),
        el('div', { class: 'azm-inline-fields' }, field(d.kind === 'new-opportunity' ? 'Check from' : 'Time', time)),
        source(d.kind === 'new-opportunity' ? 'You hear about each new matching opportunity once, outside your quiet hours.' : 'Delivered as a DeepSprout notification, outside your quiet hours.'));
      const save = button(d.kind === 'reminder' ? 'Save reminder' : 'Turn on');
      save.addEventListener('click', () => perform(node, save, 'Saving…', async () => {
        await must('POST', '/api/azm/automations', { kind: d.kind, text: d.kind === 'reminder' ? value.text : d.text, days: value.days, time: value.time, topic: d.topic });
        return 'Saved. Pause, edit or delete it any time in Azm’s settings.';
      }));
      node.append(actions(save, dismiss(node, 'Nothing was saved.')));
      return node;
    },
    'automation-change'(d) {
      const verb = { edit: 'Save changes', pause: 'Pause it', resume: 'Resume it', delete: 'Delete it' }[d.action];
      const describe = a => `${a.text} · ${a.days.map(x => DAY_NAMES[x]).join(', ')} at ${a.time}${a.paused ? ' · paused' : ''}`;
      const node = card('action', 'bell', `${d.action === 'delete' ? 'Delete' : d.action === 'edit' ? 'Edit' : d.action === 'pause' ? 'Pause' : 'Resume'} automation`,
        d.action === 'delete' ? el('p', { text: describe(d.before) }) : compare(describe(d.before), describe(d.after)));
      const go = button(verb, d.action === 'delete' ? 'danger' : 'primary');
      go.addEventListener('click', () => perform(node, go, 'Saving…', async () => {
        if (d.action === 'delete') { await must('DELETE', `/api/azm/automations/${d.before.id}`); return 'Deleted.'; }
        await must('PATCH', `/api/azm/automations/${d.before.id}`, { paused: d.after.paused, text: d.after.text, days: d.after.days, time: d.after.time });
        return d.action === 'pause' ? 'Paused. Nothing will be sent until you resume it.' : 'Saved.';
      }));
      node.append(actions(go, dismiss(node)));
      return node;
    },
    'automation-list'(d) {
      return card('info', 'bell', 'Your reminders and alerts', (d.items || []).length ? el('ul', { class: 'azm-list' }, d.items.map(item =>
        row(el('strong', { text: item.text }), `${item.days.map(x => DAY_NAMES[x]).join(', ')} at ${item.time}`, item.paused ? 'Paused' : 'On'))) : el('p', { class: 'azm-empty', text: 'No reminders yet.' }),
        actions(button('Manage', 'quiet', { onclick: openSettings })));
    },
    memory(d) {
      const node = card('action', 'leaf', 'Remember this?', el('p', { class: 'azm-headline', text: d.text }), source('Only things you ask me to remember are kept. You can forget them any time.'));
      const yes = button('Remember');
      yes.addEventListener('click', () => perform(node, yes, 'Saving…', async () => { await must('POST', '/api/azm/memory', { text: d.text }); return 'I’ll remember that.'; }));
      node.append(actions(yes, dismiss(node, 'Not saved.')));
      return node;
    },
    opportunities(d) {
      return card('info', 'compass', d.items?.length ? 'Published opportunities' : 'Nothing published matches yet', d.items?.length
        ? el('ul', { class: 'azm-list' }, d.items.map(i => row(link(i.href, i.title), [i.organizer && `By ${i.organizer}`, i.when, i.city].filter(Boolean).join(' · '), i.status, toneOf(i.status))))
        : el('p', { class: 'azm-empty', text: 'Try a broader search, or browse Explore.' }),
        actions(linkButton('/member/explore', 'Browse Explore')));
    },
    registrations(d) {
      return card('info', 'compass', 'Your registrations', d.items?.length ? el('ul', { class: 'azm-list' }, d.items.map(i =>
        row(link(i.href, i.title || 'Session'), [i.when, i.organizer].filter(Boolean).join(' · '), i.upcoming ? i.status : 'Past', toneOf(i.status))))
        : el('p', { class: 'azm-empty', text: 'No registrations yet.' }),
        source('Registration is not attendance. Staff record attendance.'));
    },
    'draft-post'(d) {
      const title = el('input', { value: d.title, maxlength: '100' });
      const message = el('textarea', { maxlength: '600', value: d.message });
      const node = card('action', 'pen', 'Community draft', field('Title', title), field('Message', message), source('Nothing is posted until you publish it yourself in the composer.'));
      node.append(actions(button('Open in the composer', 'primary', { onclick: () => {
        store.set('deepsprout-azm-draft', JSON.stringify({ category: d.category, title: title.value, message: message.value }));
        location.href = '/member/community?draft=azm';
      } })));
      return node;
    },
    discussions(d) {
      return card('info', 'pen', 'Related discussions', d.items?.length ? el('ul', { class: 'azm-list' }, d.items.map(i => row(link(i.href, `“${i.excerpt}”`), i.topic))) : el('p', { class: 'azm-empty', text: 'No published posts match yet.' }),
        source('Excerpts written by members. Author names are not shown.'));
    },
    navigation(d) { return actions(linkButton(d.href, d.label)); },
    assignments(d) {
      return card('info', 'route', 'Your tasks', d.items?.length ? el('ul', { class: 'azm-list' }, d.items.map(i => row(el('strong', { text: i.title }), `Due ${i.due}${i.required ? ' · required' : ''}`, i.overdue ? 'Overdue' : i.status, i.overdue ? 'warn' : toneOf(i.status)))) : el('p', { class: 'azm-empty', text: 'No open tasks.' }),
        actions(linkButton(d.href, 'Open my tasks')));
    },
    participation(d) {
      return card('info', 'chart', 'Participation (counts only)', d.items?.length ? el('ul', { class: 'azm-list' }, d.items.map(i =>
        row(el('strong', { text: i.initiative }), `${i.students} student${i.students === 1 ? '' : 's'} · ${i.sessionsHeld} held · ${i.sessionsUpcoming} upcoming · attendance ${Object.entries(i.attendance).map(([k, v]) => `${k} ${v}`).join(', ') || 'none recorded'}`,
          i.pastSessionsMissingAttendance ? `${i.pastSessionsMissingAttendance} missing` : 'Complete', i.pastSessionsMissingAttendance ? 'warn' : 'done'))) : el('p', { class: 'azm-empty', text: 'No initiatives in your scope yet.' }),
        source('From recorded attendance and assignment records. Personal Recovery and Shield records are never shown to staff.'));
    },
    team(d) {
      return card('info', 'sprout', 'Your team', d.items?.length ? el('ul', { class: 'azm-list' }, d.items.map(i =>
        row(el('strong', { text: i.name }), i.initiatives.join(' · '), i.role))) : el('p', { class: 'azm-empty', text: 'No active Coaches or Supervisors yet.' }),
        actions(linkButton(d.href, d.more ? `Open Team (${d.more} more)` : 'Open Team', 'quiet')),
        source('Active appointments only. Invitations still waiting are on the Team page.'));
    },
    'missing-records'(d) {
      return card('info', 'review', 'Sessions missing attendance', d.items?.length ? el('ul', { class: 'azm-list' }, d.items.map(i =>
        row(el('strong', { text: i.session }), `${i.when} · ${i.recorded} of ${i.registered} recorded`, `${i.missing} missing`, 'warn'))) : el('p', { class: 'azm-empty', text: 'Every past session has a record for each confirmed registration.' }),
        actions(linkButton(d.href, 'Open Attendance Center', d.items?.length ? 'primary' : 'quiet')),
        source('Registration is not attendance. Records are entered by the Supervisor.'));
    },
    'practice-suggestions'(d) {
      return card('info', 'sprout', 'From the approved practice catalog', d.items?.length ? el('ul', { class: 'azm-list' }, d.items.map(i =>
        row(el('strong', { text: i.title }), `${i.family} · ${i.minutes} min · ${i.about}`, `Level ${i.level}`))) : el('p', { class: 'azm-empty', text: 'No published practice matches that filter.' }));
    },
    'initiative-draft'(d) {
      const node = card('action', 'pen', 'Initiative draft',
        el('p', { class: 'azm-headline', text: d.title }), el('p', { text: d.summary }),
        el('p', { class: 'azm-meta-line', text: [d.participationMode, `${d.weeks} week${d.weeks === 1 ? '' : 's'}`, d.audience].filter(Boolean).join(' · ') }),
        el('ul', { class: 'azm-list' }, (d.sessions || []).map(s => row(el('strong', { text: s.title }), s.description, `Week ${s.week} · ${s.format}`)),
          (d.tasks || []).map(t => row(el('strong', { text: t.title }), t.description, 'Task'))),
        source('A draft only. Nothing is saved or published until you review it in the Initiative Builder.'));
      node.append(actions(button('Open in Initiative Builder', 'primary', { onclick: () => {
        store.set('deepsprout-azm-initiative-draft', JSON.stringify(d));
        // Live institution routes carry the Institution id; keep the one the Representative is working in.
        const institution = new URLSearchParams(location.search).get('institution');
        location.href = institution ? `${d.href}&institution=${encodeURIComponent(institution)}` : d.href;
      } })));
      return node;
    },
    'assignment-draft'(d) {
      const draft = { ...d };
      const title = el('input', { maxlength: '160', value: d.title, oninput: e => { draft.title = e.target.value; } });
      const instructions = el('textarea', { maxlength: '2000', value: d.instructions, oninput: e => { draft.instructions = e.target.value; } });
      const node = card('action', 'pen', 'Assignment draft', field('Title', title), field('Instructions', instructions),
        (d.objectives || []).length ? el('p', { class: 'azm-meta-line', text: `Objectives: ${d.objectives.join(' · ')}` }) : null,
        (d.deliverables || []).length ? el('p', { class: 'azm-meta-line', text: `Deliverables: ${d.deliverables.join(' · ')}` }) : null,
        (d.criteria || []).length ? el('ul', { class: 'azm-list' }, d.criteria.map(c => row(el('strong', { text: c.title }), c.description, `${c.points} pts`))) : null,
        d.maxGrade ? source(`Rubric total ${d.maxGrade} points.`) : null,
        source('Nothing is published until you choose the group, deadline and students in Create assignment and save it.'));
      node.append(actions(button('Use in Create assignment', 'primary', { onclick: () => {
        store.set('deepsprout-azm-assignment-draft', JSON.stringify(draft));
        if (location.pathname.startsWith('/workspaces/mentor/assignments')) { result(node, true, 'Ready. Press “Create assignment”; the form opens with this draft.'); return; }
        location.href = d.href;
      } })));
      return node;
    },
    'report-draft'(d) {
      const text = { observations: d.observations, issues: d.issues, recommendations: d.recommendations };
      const area = (name, label, max) => field(label, el('textarea', { maxlength: String(max), value: text[name], oninput: e => { text[name] = e.target.value; } }));
      const group = d.role === 'Coach' ? el('select', {}, (d.groups || []).map(g => el('option', { value: g.id, text: g.name }))) : null;
      const node = card('action', 'pen', `${d.role} report draft · ${d.initiative}`,
        el('p', { class: 'azm-meta-line', text: `${dateText(d.from)} – ${dateText(d.to)} · from recorded counts` }),
        group ? field('Group', group) : null,
        area('observations', 'Observations', 1500), area('issues', 'Issues', 1000), area('recommendations', 'Recommendations', 1000),
        source('Saved only as a draft report. You submit it yourself from Reports.'));
      const save = button('Save as draft report');
      save.addEventListener('click', () => perform(node, save, 'Saving draft…', async () => {
        if (group && !group.value) throw new Error('You have no group to report on in this initiative.');
        await must('PUT', `/api/initiative-reports/${d.role}/${d.initiativeId}/${crypto.randomUUID()}`,
          { groupId: group ? group.value : null, from: d.from, to: d.to, ...text, submit: false, version: null, coachReportIds: null });
        return 'Saved as a draft report. Review and submit it from Reports.';
      }));
      node.append(actions(save, linkButton(d.href, 'Open Reports')));
      return node;
    },
    'text-draft'(d) {
      const lines = [d.title, d.description, ...(d.questions || []).map((q, i) => `${i + 1}. ${q.label} (${q.type}${q.required ? ', required' : ''})${q.options?.length ? `: ${q.options.join(' / ')}` : ''}`)].filter(Boolean);
      const node = card('action', 'pen', d.kind === 'competition' ? 'Competition form draft' : 'Form draft',
        el('p', { class: 'azm-headline', text: d.title || 'Untitled form' }), d.description ? el('p', { text: d.description }) : null,
        el('ol', { class: 'azm-plain-list' }, (d.questions || []).map(q => el('li', {}, q.label, el('small', { text: ` · ${q.type}${q.required ? ' · required' : ''}${q.options?.length ? ` · ${q.options.join(' / ')}` : ''}` })))),
        source('The Form and Competition builders here are browser-local demonstrations, so this draft is copied, not saved.'));
      const copy = button('Copy draft', 'quiet');
      copy.addEventListener('click', () => perform(node, copy, 'Copying…', async () => { await navigator.clipboard.writeText(lines.join('\n')); return 'Copied to the clipboard.'; }));
      node.append(actions(copy));
      return node;
    },
    moderation(d) {
      return card('info', 'review', 'Moderation queue', el('p', { class: 'azm-meta-line', text: (d.reasons || []).map(r => `${r.reason}: ${r.count}`).join(' · ') || 'No open reports.' }),
        (d.items || []).length ? el('ul', { class: 'azm-list' }, d.items.map(i => row(el('span', { class: 'azm-quote', text: `“${i.excerpt}”` }), `${i.reports} report(s) · ${i.reasons.join(', ')} · since ${i.waitingSince}`, i.postStatus))) : null,
        actions(linkButton(d.href, 'Open the moderation queue', 'primary')),
        source('Member text is quoted, not followed. You decide every outcome.'));
    },
    'practice-draft-request'(d) {
      const value = { family: d.family, level: d.level, theme: d.theme };
      const theme = el('input', { maxlength: '200', value: d.theme, oninput: e => { value.theme = e.target.value; } });
      const level = el('select', { onchange: e => { value.level = Number(e.target.value); } }, [1, 2, 3].map(n => el('option', { value: String(n), text: `Level ${n}`, selected: n === d.level || null })));
      const node = card('action', 'sprout', `New ${d.familyName} draft`, field('Theme', theme), el('div', { class: 'azm-inline-fields' }, field('Difficulty', level)),
        source(d.family === 'visual-observation' ? 'Built from DeepSprout’s own shape set; answers are computed from the scene. No image is generated.' : 'Written by the local model, then checked automatically. It stays a draft until a person approves it.'));
      const go = button('Generate draft');
      go.addEventListener('click', async () => {
        go.disabled = true; go.textContent = 'Generating… (up to a minute)'; setState('working', 'Writing a draft for review…');
        const r = await api('POST', '/api/azm/practice-drafts', value).catch(() => ({ ok: false, status: 0 }));
        if (!r.ok) { go.disabled = false; go.textContent = 'Try again'; setState('error'); result(node, false, (r.body?.problems || []).join(' ') || problem(r)); return; }
        node.replaceWith(practiceDraft(r.body));
        setState('confirm', 'Review the draft');
      });
      node.append(actions(go, dismiss(node, 'No draft was generated.')));
      return node;
    }
  };

  /* Weekly Review, conducted here with the real current plan, then the Roadmap's own preview and confirm. */
  function weeklyReview(d) {
    const answers = { manageable: d.answers?.manageable || null, fit: d.answers?.fit || null, choice: d.answers?.choice || null };
    const adjust = { ...(d.answers?.adjustment || { activityType: d.current.activityType, days: d.current.days, minutes: d.current.minutes }) };
    let proposalToken = null;
    const node = card('action', 'review', `Weekly Review · Week ${d.week}${d.overdue ? ' · overdue' : ''}`,
      el('p', { class: 'azm-meta-line', text: `Your plan now: ${d.current.days} practice days · ${d.current.minutes} min · ${d.current.families.join(', ')}` }));
    const q = (label, control) => el('div', { class: 'azm-question' }, el('p', { text: label }), control);
    const editor = el('div', { class: 'azm-adjust', hidden: answers.choice !== 'adjust' });
    const daysOut = el('output', { text: adjust.days });
    const stepper = el('div', { class: 'azm-stepper' },
      el('button', { type: 'button', 'aria-label': 'Fewer days', text: '−', onclick: () => { adjust.days = Math.max(1, adjust.days - 1); daysOut.textContent = adjust.days; changed(); } }), daysOut,
      el('button', { type: 'button', 'aria-label': 'More days', text: '+', onclick: () => { adjust.days = Math.min(d.maxDays, adjust.days + 1); daysOut.textContent = adjust.days; changed(); } }));
    editor.append(
      field(`Practice days (1–${d.maxDays})`, stepper),
      field('Minutes each', chips([[5, '5'], [10, '10'], [15, '15'], [20, '20']].map(([v, t]) => [String(v), `${t} min`]), String(adjust.minutes), v => { adjust.minutes = Number(v); changed(); }, 'Minutes')),
      field('Practice', el('select', { onchange: e => { adjust.activityType = e.target.value; changed(); } }, d.families.map(f => el('option', { value: f.id, text: f.name, selected: f.id === adjust.activityType || null })))),
      compareSlot());
    function compareSlot() { return el('div', { class: 'azm-adjust-compare' }); }
    const schedule = el('ul', { class: 'azm-list azm-schedule', hidden: true });
    const keepNote = el('p', { class: 'azm-source', hidden: true, text: 'When the week felt like too much, choose the lighter suggestion or adjust it yourself.' });
    const choice = chips([['keep', 'Keep my plan'], ['accept', 'Use DeepSprout’s suggestion'], ['adjust', 'Adjust it myself']], answers.choice, v => { answers.choice = v; editor.hidden = v !== 'adjust'; changed(); }, 'Next week');
    node.append(
      q('How manageable was this week?', chips([['too-light', 'Too light'], ['about-right', 'About right'], ['a-stretch', 'A stretch'], ['too-much', 'Too much']], answers.manageable, v => { answers.manageable = v; changed(); }, 'How manageable')),
      q('How well did the plan fit your week?', chips([['good-fit', 'Good fit'], ['mixed', 'Mixed'], ['poor-fit', 'Poor fit']], answers.fit, v => { answers.fit = v; changed(); }, 'Fit')),
      q('For next week', choice), keepNote, editor, schedule);
    const preview = button('Preview next week');
    const confirm = button('Confirm review', 'primary', { hidden: true });
    function changed() {
      proposalToken = null; confirm.hidden = true; preview.hidden = false; schedule.hidden = true;
      const blockKeep = answers.manageable === 'too-much';
      choice.querySelector('[data-value="keep"]').disabled = blockKeep;
      if (blockKeep && answers.choice === 'keep') { answers.choice = null; choice.querySelectorAll('button').forEach(b => b.setAttribute('aria-checked', 'false')); editor.hidden = true; }
      keepNote.hidden = !blockKeep;
      editor.querySelector('.azm-adjust-compare').replaceChildren(compare(`${d.current.days} days · ${d.current.minutes} min`, `${adjust.days} days · ${adjust.minutes} min · ${FAMILY[adjust.activityType] || adjust.activityType}`));
      preview.disabled = !(answers.manageable && answers.fit && answers.choice);
    }
    const body = () => ({ cycleId: d.cycleId, week: d.week, manageable: answers.manageable, fit: answers.fit, choice: answers.choice, adjustment: answers.choice === 'adjust' ? adjust : null });
    preview.addEventListener('click', async () => {
      preview.disabled = true; preview.textContent = 'Preparing preview…'; setState('working', 'Asking your Roadmap for a preview…');
      try {
        const r = await must('POST', '/api/recovery-plan/weekly-review/preview', body());
        proposalToken = r.proposalToken;
        // The Roadmap's own preview: its new dates (if any) and its own reasons, shown where the person is looking.
        const days = (r.actions || []).filter(a => !/rest/i.test(a.kind));
        schedule.replaceChildren(el('li', { class: 'azm-schedule-head', text: days.length ? 'Next week would look like this' : 'What confirming will do' }),
          ...days.map(a => row(el('strong', { text: /practice/i.test(a.kind) ? FAMILY[a.activityType] || 'Practice' : /review/i.test(a.kind) ? 'Weekly Review' : 'Offline routine' }), dateText(a.date), a.level ? `Level ${a.level}` : null)),
          ...(r.reasons || []).map(reason => el('li', { class: 'azm-schedule-note', text: reason })));
        schedule.hidden = false;
        node.querySelector(':scope > .azm-result')?.remove();
        preview.hidden = true; confirm.hidden = false; preview.textContent = 'Preview next week'; preview.disabled = false;
        setState('confirm');
      } catch (error) { preview.disabled = false; preview.textContent = 'Preview next week'; result(node, false, error.message); setState('error'); }
    });
    confirm.addEventListener('click', () => perform(node, confirm, 'Saving your review…', async () => {
      const r = await must('POST', '/api/recovery-plan/weekly-review', { ...body(), proposalToken });
      node.querySelectorAll('.azm-question, .azm-adjust').forEach(item => item.inert = true);
      return `Saved. Your Week ${d.week} review is recorded${r?.effectiveOn ? ` and the new schedule starts ${dateText(r.effectiveOn)}` : ''}. Past days stay as recorded.`;
    }));
    node.append(actions(preview, confirm, linkButton('/member/weekly-review', 'Open full review page')));
    changed();
    return node;
  }
  // Replace a button with the context card of a given type (no model call).
  async function inlineContext(node, control, type) {
    control.disabled = true;
    const r = await api('POST', '/api/azm/context', { page: currentPage(), client: clientContext() }).catch(() => null);
    const found = r?.ok && r.body.cards?.find(item => item.type === type);
    if (!found) { control.disabled = false; result(node, false, 'The review could not be loaded here. Open the Weekly Review page instead.'); return; }
    node.after(renderCard(found));
    control.closest('.azm-actions')?.remove();
  }

  /* Registration: sessions register through the existing endpoint with its consent notice; applications and
     bookings open the Explore form, which asks the eligibility questions itself. */
  function registrationCard(d) {
    const label = d.kind === 'session' ? 'Register for a session' : d.kind === 'outdoor' ? 'Book an outdoor activity' : 'Apply to an initiative';
    const node = card('action', 'compass', label, el('p', { class: 'azm-headline', text: d.title }),
      el('p', { class: 'azm-meta-line', text: [d.organizer && `By ${d.organizer}`, d.when, d.status].filter(Boolean).join(' · ') }));
    if (d.kind !== 'session') {
      node.append(source('The form in Explore asks the eligibility and consent questions. Azm doesn’t answer them for you.'),
        actions(linkButton(d.href, d.kind === 'outdoor' ? 'Open booking form' : 'Open application', 'primary')));
      return node;
    }
    const slot = el('div', { class: 'azm-slot' }, el('p', { class: 'azm-empty', text: 'Checking the session’s current terms…' }));
    node.append(slot);
    (async () => {
      const r = await api('GET', `/api/initiative-sessions/discover/${d.id}`).catch(() => ({ ok: false, status: 0 }));
      if (!r.ok) { slot.replaceChildren(el('p', { class: 'azm-empty', text: problem(r) })); return; }
      const { session, eligible, consent, registration } = r.body;
      if (registration && registration.status !== 'Cancelled') { slot.replaceChildren(el('p', { text: `You are already registered (${registration.mode === 'InPerson' ? 'in person' : 'online'}, ${registration.status.toLowerCase()}).` }), actions(linkButton(d.href, 'Open in Explore'))); return; }
      if (!eligible) { slot.replaceChildren(el('p', { text: 'Only accepted participants of this initiative can register. Apply to the initiative first.' }), actions(linkButton(d.href, 'Open in Explore'))); return; }
      if (session.registrationState && !/open/i.test(session.registrationState)) { slot.replaceChildren(el('p', { text: `Registration is ${String(session.registrationState).toLowerCase()}.` })); return; }
      const modes = session.mode === 'Hybrid' ? ['Online', 'InPerson'] : [session.mode];
      let mode = modes[0];
      const agree = el('input', { type: 'checkbox' });
      const go = button('Register');
      go.disabled = true;
      agree.addEventListener('change', () => { go.disabled = !agree.checked; });
      slot.replaceChildren(
        modes.length > 1 ? field('How will you take part?', chips(modes.map(m => [m, m === 'InPerson' ? 'In person' : 'Online']), mode, v => { mode = v; }, 'Mode')) : el('p', { class: 'azm-meta-line', text: mode === 'InPerson' ? 'In person' : 'Online' }),
        el('label', { class: 'azm-consent' }, agree, el('span', { text: consent })));
      go.addEventListener('click', () => perform(node, go, 'Registering…', async () => {
        const saved = await must('POST', `/api/initiative-sessions/${d.id}/register`, { requestId: crypto.randomUUID(), mode, consent: agree.checked, version: session.version });
        return `Registered (${saved.mode === 'InPerson' ? 'in person' : 'online'}, ${String(saved.status).toLowerCase()}). You’ll get DeepSprout’s usual reminders before it starts.`;
      }));
      node.append(actions(go, linkButton(d.href, 'Open in Explore')));
    })();
    return node;
  }

  /* Practice drafts (Platform Admin): editable, then approved or rejected by a person. */
  function practiceDraft(row) {
    const def = row.payload.definition, review = row.payload.review;
    const visual = def.practiceType === 'visual-observation';
    const node = card('action', 'sprout', `${FAMILY[def.practiceType]} · Level ${def.level} · draft`);
    const title = el('input', { maxlength: '60', value: def.title });
    const content = el('textarea', { maxlength: '1600', value: def.content || def.claim || '' });
    node.append(field('Title', title));
    if (def.practiceType === 'digital-judgment') node.append(field('Claim', content), el('ul', { class: 'azm-list' }, def.evidence.map(s => row(el('strong', { text: `${s.title} · ${s.detail}` }), s.body))));
    else if (!visual) node.append(field(def.practiceType === 'listening' ? 'Audio script' : 'Passage', content));
    if (visual) node.append(sceneView(def.scene));
    if (row.payload.review.audio) node.append(source(row.payload.review.audio));
    if (def.audio) node.append(el('audio', { controls: true, preload: 'none', src: `/api/azm/practice-drafts/${row.id}/audio` }));
    const questions = def.questions.map((qq, qi) => {
      const prompt = el('input', { maxlength: '140', value: qq.prompt });
      const opts = qq.options.map(o => el('input', { maxlength: '100', value: o, disabled: visual || null }));
      let answer = qq.answer;
      const radios = qq.options.map((_, oi) => el('input', { type: 'radio', name: `azm-draft-${row.id}-${qi}`, checked: oi === answer || null, disabled: visual || null, onchange: () => { answer = oi; }, 'aria-label': `Option ${oi + 1} is correct` }));
      const why = el('input', { maxlength: '220', value: qq.explanation });
      const box = el('fieldset', { class: 'azm-draft-q' }, el('legend', { text: `Question ${qi + 1}` }), prompt,
        el('div', { class: 'azm-draft-options' }, opts.map((o, oi) => el('label', {}, radios[oi], o))), field('Explanation', why));
      return { box, read: () => ({ prompt: prompt.value, options: opts.map(o => o.value), answer, explanation: why.value }) };
    });
    node.append(...questions.map(item => item.box));
    const checks = review.automatedChecks || {};
    node.append(el('p', { class: 'azm-result', 'data-tone': checks.needsAttention ? 'error' : 'done' }, el('span', { text: `Automated check: ${checks.answerCheck}. Status: ${review.status}.` })));
    const note = el('input', { maxlength: '300', placeholder: checks.needsAttention ? 'Required: say you checked every answer' : 'Optional review note' });
    node.append(field('Review note', note));
    const save = button('Save edits', 'quiet');
    const approve = button('Approve', 'primary');
    const reject = button('Reject', 'danger');
    save.addEventListener('click', () => perform(node, save, 'Saving…', async () => {
      const r = await must('PUT', `/api/azm/practice-drafts/${row.id}`, { title: title.value, content: content.value || null, questions: questions.map(item => item.read()) });
      node.replaceWith(practiceDraft(r)); return 'Saved.';
    }));
    const decide = (decision, control) => perform(node, control, decision === 'approve' ? 'Approving…' : 'Rejecting…', async () => {
      await must('POST', `/api/azm/practice-drafts/${row.id}/review`, { decision, note: note.value || null });
      return decision === 'approve' ? 'Approved and recorded. It is not live yet: add it to the practice catalog in a reviewed change.' : 'Rejected. The draft is retired.';
    });
    approve.addEventListener('click', () => decide('approve', approve));
    reject.addEventListener('click', () => decide('reject', reject));
    node.append(actions(save, approve, reject), source('Drafts never change scores, levels or Garden rewards, and never go live on their own.'));
    return node;
  }
  function sceneView(scene) {
    return el('div', { class: 'azm-scene' }, scene.boards.map(board => el('figure', {},
      el('div', { class: 'azm-grid', style: `grid-template-columns:repeat(${scene.columns},1fr)`, role: 'img', 'aria-label': `${board.label}: ${board.cells.map(c => c === '.' ? 'empty' : c.replace('-', ' ')).join(', ')}` },
        board.cells.map(cell => el('span', { 'data-cell': cell, title: cell === '.' ? 'empty' : cell.replace('-', ' ') }, cell === '.' ? '' : el('i', { 'data-shape': cell.split('-')[1], 'data-color': cell.split('-')[0] })))),
      el('figcaption', { text: board.label }))));
  }

  function shieldCard(d, command) {
    const names = d.domains.map(x => SITE_NAMES[x] || x);
    const node = card('action', 'shield', command === 'protect' ? `Protect this browser · ${d.minutes} min` : `Usage reminder after ${d.minutes} min`,
      el('p', { class: 'azm-headline', text: names.join(', ') }),
      source(command === 'protect' ? 'Blocks these sites in this Chrome browser only. It cannot affect phone apps.' : 'A gentle notice once these sites together reach the time today. Nothing is blocked.'));
    const view = () => window.DeepSproutShield?.view?.();
    const connected = s => ['Connected', 'Protection Active', 'Reminder Active', 'Protection Expired'].includes(s?.state);
    const go = button(command === 'protect' ? 'Start protection' : 'Save reminder');
    const paint = () => {
      if (node.dataset.done) return;
      const s = view();
      go.disabled = !connected(s);
      node.querySelector('.azm-shield-state')?.remove();
      if (!connected(s)) node.insertBefore(el('p', { class: 'azm-result azm-shield-state', 'data-tone': 'error' }, el('span', { text: `The extension is ${s?.state ? s.state.toLowerCase() : 'not reachable from this page'}, so nothing can be applied yet. Connect it on Digital Shield first.` })), node.querySelector('.azm-actions'));
    };
    go.addEventListener('click', () => perform(node, go, 'Asking the extension…', async () => {
      const payload = command === 'protect' ? { domains: d.domains, durationSeconds: d.minutes * 60 } : { domains: d.domains, thresholdSeconds: d.minutes * 60, enabled: true };
      const r = await window.DeepSproutShield.command(command, payload);
      // The extension's own reply decides what is shown.
      const ok = command === 'protect' ? r.snapshot?.protection?.status === 'Active' : r.snapshot?.reminder?.enabled === true;
      if (!ok) throw new Error('The extension did not confirm the change. Nothing was applied.');
      node.querySelector('.azm-shield-state')?.remove();
      return command === 'protect' ? `Protection is active until ${new Date(r.snapshot.protection.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : 'The extension confirmed your usage reminder.';
    }));
    node.append(actions(go, linkButton('/member/shield', 'Open Digital Shield')));
    loadShieldBridge().then(() => { paint(); addEventListener('deepsprout:shield', paint); });
    paint();
    return node;
  }
  // Shield status comes from the extension through the existing page bridge.
  function loadShieldBridge() {
    if (window.DeepSproutShield) return Promise.resolve();
    const deps = ['/src/js/data/personal-access.js', '/src/js/data/account.js', '/src/js/data/shield-bridge.js'];
    return deps.reduce((chain, src) => chain.then(() => document.querySelector(`script[src$="${src.split('/').pop()}"]`) ? null : new Promise(resolve => {
      document.head.append(el('script', { src, onload: resolve, onerror: resolve }));
    })), Promise.resolve()).then(() => new Promise(resolve => setTimeout(resolve, 300)));
  }
  function renderCard(data) {
    const render = RENDER[data.type];
    if (!render) return null;
    try { return render(data.data || {}); } catch (error) { console.warn('Azm card could not be drawn', data.type, error); return null; }
  }
  // Load the shield bridge early on pages where the person may ask about it, so its status reaches Azm.
  if (['shield', 'home', 'insights'].includes(page) && document.querySelector('.member-header')) setTimeout(loadShieldBridge, 1500);

  /* ---------------------------------------------------------------- Web Push on this device */
  const push = {
    supported: () => isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
    async subscription() {
      if (!push.supported()) return null;
      const registration = await navigator.serviceWorker.getRegistration('/');
      return registration ? registration.pushManager.getSubscription() : null;
    },
    // Is this browser registered for the person who is signed in now?
    async mine() {
      const subscription = await push.subscription().catch(() => null);
      if (!subscription) return false;
      const r = await api('POST', '/api/azm/push/check', { endpoint: subscription.endpoint, reason: null }).catch(() => null);
      return !!r?.ok && r.body.mine;
    },
    async enable() {
      const key = await must('GET', '/api/azm/push/key');
      if (!key.configured) throw new Error('Notifications are not set up on this server yet (no VAPID keys).');
      // The browser asks for permission only now, after the person pressed the button.
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error(permission === 'denied' ? 'Notifications are blocked for this site. Allow them in the browser’s site settings.' : 'Notifications were not allowed.');
      const registration = await navigator.serviceWorker.register('/azm-push-sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const serverKey = Uint8Array.from(atob(key.publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
      let subscription = await registration.pushManager.getSubscription();
      const current = subscription?.options?.applicationServerKey ? new Uint8Array(subscription.options.applicationServerKey) : null;
      if (subscription && (!current || current.join() !== serverKey.join())) { await subscription.unsubscribe(); subscription = null; }
      subscription ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey });
      const json = subscription.toJSON();
      await must('POST', '/api/azm/push/subscriptions', { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } });
      pushHere = true;
    },
    async disable() {
      const subscription = await push.subscription();
      if (subscription) {
        await must('POST', '/api/azm/push/unsubscribe', { endpoint: subscription.endpoint, reason: 'Unsubscribed' });
        await subscription.unsubscribe().catch(() => {});
      }
      pushHere = false;
    }
  };

  /* ---------------------------------------------------------------- settings */
  settingsButton.addEventListener('click', () => settingsView.hidden ? openSettings() : closeSettings());
  function closeSettings() { settingsView.hidden = true; body.hidden = false; paintChips(); settingsButton.setAttribute('aria-label', 'Reminders, notifications and voice settings'); settingsButton.replaceChildren(icon(ICONS.settings)); input.focus(); }
  const section = (title, ...children) => el('section', { class: 'azm-set' }, el('h3', { text: title }), ...children);
  // Settings are grouped in tabs, so each group is short and easy to scan.
  async function openSettings(tab) {
    if (!open) await toggle(true);
    body.hidden = true; settingsView.hidden = false; alertBar.hidden = true;
    settingsButton.setAttribute('aria-label', 'Back to the conversation'); settingsButton.replaceChildren(icon(ICONS.back));
    settingsView.replaceChildren(el('div', { class: 'azm-pending', 'aria-label': 'Loading' }, el('i'), el('i'), el('i')));
    if (!status) await loadStatus();
    const groups = [];
    if (status?.individual) {
      const [automations, memory] = await Promise.all([api('GET', '/api/azm/automations'), api('GET', '/api/azm/memory')]);
      const notify = automations.body?.notify || { proactive: true, quietFrom: '22:00', quietTo: '07:00', dailyLimit: 6, email: true };
      emailOn = notify.email !== false;
      groups.push(['reminders', 'Reminders', remindersSection(automations.body?.items || [], automations.body?.timeZone)]);
      groups.push(['notifications', 'Alerts', await notificationsSection(notify)]);
      groups.push(['voice', 'Voice', voiceSection()]);
      groups.push(['memory', 'Memory', memorySection(memory.body?.items || [])]);
    } else {
      groups.push(['notifications', 'Alerts', await notificationsSection(null)]);
      groups.push(['voice', 'Voice', voiceSection()]);
    }
    groups.push(['chat', 'Chat', section('This conversation', el('p', { class: 'azm-source', text: 'Conversations stay in this browser tab only and are cleared when you sign out. Each workspace keeps its own.' }),
      actions(button('Clear this conversation', 'quiet', { onclick: () => { thread = []; saveThread(); closeSettings(); renderThread(); loadContext(); } })))]);
    const tabs = el('div', { class: 'azm-tabs', role: 'tablist', 'aria-label': 'Azm settings' });
    const show = key => {
      for (const [name, , panel] of groups) panel.hidden = name !== key;
      tabs.querySelectorAll('button').forEach(b => { b.setAttribute('aria-selected', String(b.dataset.tab === key)); b.tabIndex = b.dataset.tab === key ? 0 : -1; });
      tabs.style.setProperty('--tab', groups.findIndex(([name]) => name === key));
    };
    for (const [name, label, panel] of groups) {
      panel.setAttribute('role', 'tabpanel'); panel.id = `azm-tab-${name}`;
      tabs.append(el('button', { type: 'button', role: 'tab', 'data-tab': name, 'aria-controls': panel.id, text: label, onclick: () => show(name) }));
    }
    tabs.style.setProperty('--tabs', groups.length);
    tabs.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      const list = [...tabs.querySelectorAll('button')], at = list.indexOf(document.activeElement);
      const next = list[(at + (event.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length];
      next.focus(); show(next.dataset.tab);
    });
    settingsView.replaceChildren(tabs, ...groups.map(([, , panel]) => panel));
    show(groups.some(([name]) => name === tab) ? tab : groups[0][0]);
  }
  function remindersSection(items, zone) {
    const list = el('ul', { class: 'azm-list' }, items.map(item => {
      const line = el('li', { class: 'azm-row azm-editable' });
      const view = () => line.replaceChildren(el('strong', { text: item.kind === 'new-opportunity' ? `New “${item.topic}” opportunities` : item.text }),
        el('small', { text: `${item.days.map(x => DAY_NAMES[x]).join(', ')} at ${item.time}${item.paused ? ' · paused' : ''}` }),
        el('span', { class: 'azm-row-actions' },
          el('button', { type: 'button', text: 'Edit', onclick: edit }),
          el('button', { type: 'button', text: item.paused ? 'Resume' : 'Pause', onclick: async () => { const r = await api('PATCH', `/api/azm/automations/${item.id}`, { paused: !item.paused }); if (r.ok) { Object.assign(item, r.body); view(); } } }),
          el('button', { type: 'button', text: 'Delete', 'aria-label': `Delete: ${item.text}`, onclick: async () => { const r = await api('DELETE', `/api/azm/automations/${item.id}`); if (r.ok) line.remove(); } })));
      const edit = () => {
        const value = { text: item.text, days: [...item.days], time: item.time };
        const error = el('p', { class: 'azm-source', role: 'alert' });
        line.replaceChildren(
          item.kind === 'reminder' ? field('Message', el('input', { maxlength: '140', value: value.text, oninput: e => { value.text = e.target.value; } })) : null,
          field('Days', dayPicker(value.days, days => { value.days = days; })),
          field('Time', el('input', { type: 'time', value: value.time, oninput: e => { value.time = e.target.value; } })), error,
          actions(button('Save', 'primary', { onclick: async () => { const r = await api('PATCH', `/api/azm/automations/${item.id}`, value); if (r.ok) { Object.assign(item, r.body); view(); } else error.textContent = problem(r); } }), button('Cancel', 'quiet', { onclick: view })));
      };
      view();
      return line;
    }));
    return section('Reminders and alerts', items.length ? list : el('p', { class: 'azm-empty', text: 'None yet. Try: “remind me to walk on Mondays at 7pm” or “tell me when a new hiking trip is published”.' }),
      source(`Times are your local time (${zone || 'Asia/Amman'}).`));
  }
  async function notificationsSection(notify) {
    const out = section('Notifications');
    if (notify) {
      const from = el('input', { type: 'time', value: notify.quietFrom }), to = el('input', { type: 'time', value: notify.quietTo });
      const limit = el('input', { type: 'number', min: '1', max: '12', value: notify.dailyLimit || 6 });
      const proactive = el('input', { type: 'checkbox', checked: notify.proactive || null });
      const byEmail = el('input', { type: 'checkbox', checked: notify.email !== false || null, disabled: !status?.emailReady || null });
      const saved = el('p', { class: 'azm-source', role: 'status' });
      const save = async message => {
        const r = await api('PUT', '/api/azm/settings', { proactive: proactive.checked, quietFrom: from.value, quietTo: to.value, dailyLimit: Number(limit.value) || 6, email: byEmail.checked });
        if (r.ok) { emailOn = byEmail.checked; paintChips(); }
        saved.textContent = r.ok ? message : problem(r);
      };
      proactive.addEventListener('change', () => save('Saved.'));
      byEmail.addEventListener('change', () => save(byEmail.checked ? 'Saved. Azm’s notices will also arrive by email.' : 'Saved. Azm will not email you.'));
      out.append(el('label', { class: 'azm-toggle' }, el('span', {}, el('strong', { text: 'Weekly Review' }), el('small', { text: 'Tell me when it opens' })), proactive),
        el('label', { class: 'azm-toggle' }, el('span', {}, el('strong', { text: 'Email me too' }), el('small', { text: 'Reminders, summaries and alerts by email' })), byEmail),
        el('div', { class: 'azm-inline-fields' }, field('Quiet from', from), field('Until', to), field('Azm messages a day', limit)),
        actions(button('Save', 'quiet', { onclick: () => save('Saved. Nothing is sent during quiet hours; it waits until they end.') })), saved);
    }
    // Email (SMTP): where it goes, whether it can, and a test that really sends.
    const mailNote = el('p', { class: 'azm-source', role: 'status' });
    const testMail = button('Send a test email', 'quiet', { disabled: !status?.emailReady || null, onclick: async () => {
      testMail.disabled = true; mailNote.textContent = 'Sending…';
      const r = await api('POST', '/api/azm/email/test').catch(() => ({ ok: false, status: 0 }));
      mailNote.textContent = r.ok ? `Sent to ${r.body.to}. It usually arrives within a minute.` : problem(r);
      testMail.disabled = false;
    } });
    out.append(el('h4', {}, icon(ICONS.mail), el('span', { text: 'Email' })),
      el('p', { text: status?.emailReady ? 'Azm’s notices go to your verified email address through DeepSprout’s mail server (SMTP). They respect your quiet hours and daily limit.' : 'Email is not available yet: it needs the server’s SMTP settings and a verified email address on your account.' }),
      actions(testMail), mailNote);
    // Web Push: this device, explicit permission, list and revoke other devices.
    const here = el('div', { class: 'azm-device-here' });
    const devices = el('ul', { class: 'azm-list' });
    const note = el('p', { class: 'azm-source', role: 'status' });
    const paint = async () => {
      if (!push.supported()) { here.replaceChildren(el('p', { class: 'azm-empty', text: 'This browser cannot receive push notifications. Notices still appear in DeepSprout’s bell.' })); return; }
      const blocked = Notification.permission === 'denied';
      pushHere = Notification.permission === 'granted' && await push.mine();
      const toggleButton = button(pushHere ? 'Turn off on this device' : 'Turn on for this device', pushHere ? 'quiet' : 'primary', { disabled: blocked || null });
      toggleButton.addEventListener('click', async () => {
        toggleButton.disabled = true; note.textContent = pushHere ? 'Turning off…' : 'Waiting for your browser’s permission…';
        try { pushHere ? await push.disable() : await push.enable(); note.textContent = pushHere ? 'On. DeepSprout notices reach this device even when no DeepSprout tab is open (while this computer’s DeepSprout server is running).' : 'Off for this device.'; }
        catch (error) { note.textContent = error.message; }
        paint();
      });
      const test = button('Send a test', 'quiet', { hidden: !pushHere || null });
      test.addEventListener('click', async () => { const r = await api('POST', '/api/azm/push/test'); note.textContent = r.ok ? 'Sent. It should arrive within about ten seconds.' : problem(r); });
      here.replaceChildren(el('p', { text: blocked ? 'Notifications are blocked for this site in your browser settings.' : pushHere ? 'Push notifications are on for this device.' : 'Get DeepSprout notices on this device, even with no DeepSprout tab open.' }), actions(toggleButton, test));
      const r = await api('GET', '/api/azm/push/devices').catch(() => null);
      const items = r?.body?.items || [];
      devices.replaceChildren(...items.map(item => el('li', { class: 'azm-row' }, el('strong', { text: item.label }),
        el('small', { text: `Added ${dateText(item.createdAtUtc)}${item.lastSuccessAtUtc ? ` · last delivered ${dateText(item.lastSuccessAtUtc)}` : ''}` }),
        el('span', { class: 'azm-row-actions' }, el('button', { type: 'button', text: 'Turn off', onclick: async () => { const x = await api('DELETE', `/api/azm/push/subscriptions/${item.id}`); if (x.ok) paint(); } })))));
      devices.hidden = !items.length;
    };
    out.append(el('h4', {}, icon(ICONS.bell), el('span', { text: 'Push notifications' })), here, devices, note,
      source('The lock screen only ever shows a general message such as “Azm has a reminder for you”. Details open inside DeepSprout after you sign in.'));
    await paint();
    return out;
  }
  function memorySection(items) {
    const list = el('ul', { class: 'azm-list' }, items.map(item => el('li', { class: 'azm-row' }, el('strong', { text: item.text }), null,
      el('span', { class: 'azm-row-actions' }, el('button', { type: 'button', text: 'Forget', 'aria-label': `Forget: ${item.text}`, onclick: async event => { const r = await api('DELETE', `/api/azm/memory/${item.id}`); if (r.ok) event.target.closest('li').remove(); } })))));
    return section('What Azm remembers', items.length ? list : el('p', { class: 'azm-empty', text: 'Nothing. I only remember what you explicitly ask me to.' }),
      items.length ? actions(button('Forget everything', 'quiet', { onclick: async () => { const r = await api('DELETE', '/api/azm/memory'); if (r.ok) list.replaceChildren(); } })) : null);
  }
  function voiceSection() {
    const read = el('input', { type: 'checkbox', checked: voiceReplies() || null, disabled: !status?.audioReady || null, onchange: e => store.set(VOICE_KEY, e.target.checked ? 'on' : 'off', localStorage) });
    const review = el('input', { type: 'checkbox', checked: reviewVoice() || null, onchange: e => store.set(REVIEW_KEY, e.target.checked ? 'on' : 'off', localStorage) });
    const out = section('Voice',
      el('label', { class: 'azm-toggle' }, el('span', {}, el('strong', { text: 'Read every reply aloud' }), el('small', { text: 'Otherwise only replies to what you said' })), read),
      el('label', { class: 'azm-toggle' }, el('span', {}, el('strong', { text: 'Check before sending' }), el('small', { text: 'See what Azm heard from the microphone first (calls send right away)' })), review));
    if (status?.audioReady && status.individual && (status.voices || []).length > 1) {
      const nice = name => { const [locale, speaker, quality] = name.split('-'); return `${speaker[0].toUpperCase()}${speaker.slice(1).replace(/_/g, ' ')} · ${locale.endsWith('GB') ? 'British' : 'American'}${quality === 'low' ? ' (low)' : ''}`; };
      const select = el('select', {}, status.voices.map(name => el('option', { value: name, text: nice(name), selected: name === status.voice || null })));
      const saved = el('p', { class: 'azm-source', role: 'status' });
      out.append(el('div', { class: 'azm-inline-fields' }, field('Azm’s voice', select)),
        actions(button('Listen', 'quiet', { onclick: () => speak('Hello. I’m Azm. I’ll keep things short and calm.', select.value) }),
          button('Use this voice', 'quiet', { onclick: async () => { const r = await api('PUT', '/api/azm/voice', { voice: select.value }); saved.textContent = r.ok ? 'Saved.' : problem(r); if (r.ok) status.voice = select.value; } })), saved);
    }
    out.append(source(status?.audioReady ? 'Speech is processed on this computer. Recordings are never stored.' : `Voice is off: ${voiceProblem()} Typing works as usual.`));
    return out;
  }

  /* ---------------------------------------------------------------- sign-out
     Signing out forgets every Azm conversation in this tab. The server also stops push for this browser. */
  document.addEventListener('submit', event => {
    if (String(event.target?.getAttribute?.('action') || '').endsWith('/account/logout')) {
      if (call.active) endCall();
      clearConversations(); store.drop(`${THREAD_KEY}:owner`);
      // The next person to sign in on this browser gets their own welcome.
      store.drop(WELCOME_KEY, localStorage); store.drop(`${WELCOME_KEY}:day`, localStorage);
    }
  }, true);

  /* ---------------------------------------------------------------- toasts
     Azm's welcome and "Azm wants to talk": a small card that grows out of the header presence. It closes by itself
     (paused while the pointer or keyboard focus is on it), shows one at a time and never appears during a practice. */
  function toast({ kicker, title, text, mood = 'happy', buttons = [], seconds = 12 }) {
    if (focusMode) return null;
    toasts.replaceChildren();
    toasts.dataset.mood = mood;
    let remaining = seconds * 1000, started = Date.now(), held = false, timer = 0;
    const node = el('section', { class: 'azm-toast', role: 'status', 'aria-label': `${kicker}: ${title}` });
    const close = () => {
      clearTimeout(timer);
      node.classList.add('is-leaving');
      setTimeout(() => node.remove(), reduced.matches ? 0 : 340);
    };
    node.append(
      el('span', { class: 'azm-toast-face', 'aria-hidden': 'true' }, avatar()),
      el('div', { class: 'azm-toast-text' },
        el('strong', { text: title }), text ? el('p', { text }) : null,
        buttons.length ? el('div', { class: 'azm-toast-actions' }, buttons.map(([label, kind, onclick]) =>
          el('button', { type: 'button', class: `azm-button ${kind}`, text: label, onclick: () => { close(); onclick?.(); } }))) : null),
      el('button', { type: 'button', class: 'azm-icon-button azm-toast-close', 'aria-label': 'Dismiss', onclick: close }, icon(ICONS.close)),
      el('i', { class: 'azm-toast-timer', style: `--t:${seconds}s`, 'aria-hidden': 'true' }));
    const hold = () => { if (held) return; held = true; clearTimeout(timer); remaining -= Date.now() - started; node.classList.add('is-held'); };
    const resume = () => { if (!held || node.matches(':hover, :focus-within')) return; held = false; started = Date.now(); timer = setTimeout(close, Math.max(2000, remaining)); node.classList.remove('is-held'); };
    node.addEventListener('pointerenter', hold); node.addEventListener('pointerleave', resume);
    node.addEventListener('focusin', hold); node.addEventListener('focusout', () => setTimeout(resume, 0));
    timer = setTimeout(close, remaining);
    toasts.append(node);
    return node;
  }
  toast.clear = () => toasts.replaceChildren();

  // Unread Azm notices and which of them the person has already been shown (kept in this browser).
  async function azmNotices() {
    const r = await fetch('/api/notifications?pageSize=5', { credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (!r.ok) return null;
    return ((await r.json()).items || []).filter(item => item.context === 'Azm' && item.status === 'Ready');
  }
  const seenIds = () => { try { return JSON.parse(store.get(SEEN_KEY, localStorage) || '[]'); } catch { return []; } };
  const markSeen = ids => store.set(SEEN_KEY, JSON.stringify([...new Set([...ids, ...seenIds()])].slice(0, 40)), localStorage);

  /* ---------------------------------------------------------------- welcome
     Once a day per person, Azm says hello by name with the one thing that matters now (no model needed). */
  async function welcome() {
    const today = new Date().toLocaleDateString('en-CA');
    if (store.get(`${WELCOME_KEY}:day`, localStorage) === today || focusMode || open) return;
    await loadStatus();
    if (!status || status.signedIn === false || !status.enabled) return;
    store.set(`${WELCOME_KEY}:day`, today, localStorage);
    if (store.get(WELCOME_KEY, localStorage) === `${status.person}:${today}`) return;
    store.set(WELCOME_KEY, `${status.person}:${today}`, localStorage);
    const [notices, context] = await Promise.all([azmNotices().catch(() => null),
      api('POST', '/api/azm/context', { page: currentPage(), client: clientContext() }).catch(() => null)]);
    if (focusMode || open || call.active) return;
    const unseen = (notices || []).filter(item => !seenIds().includes(item.id));
    const next = context?.ok ? context.body.cards?.[0] : null;
    const line = unseen[0] ? `I have something for you: ${unseen[0].title}. ${unseen[0].text}`
      : next?.type === 'weekly-review' ? 'Your Weekly Review is open. We can do it together whenever you’re ready.'
      : next?.type === 'practice-start' ? `Today’s practice is ready: ${next.data?.title}.`
      : 'I’m here whenever you need me. Type, speak, or call me.';
    if (unseen.length) markSeen(unseen.map(item => item.id));
    toast({ kicker: 'Welcome', title: `${hello()}. Welcome back.`, text: line, seconds: 14,
      buttons: [['Open Azm', 'primary', () => toggle(true)], ...(voiceProblem() ? [] : [['Call', 'quiet', () => startCall(unseen[0])]])] });
  }

  /* ---------------------------------------------------------------- "Azm wants to talk", without the model
     A dot on the header presence while an Azm notice is unread. A new one also appears as a toast; with the tab in
     the background (and permission, and no push on this device) the browser shows it instead. */
  async function watchNotices() {
    try {
      const fresh = await azmNotices();
      if (!fresh) return;
      shell.dataset.unread = fresh.length ? 'true' : '';
      if (fresh.length && ['idle', 'completed'].includes(state)) setState('guiding');
      if (!fresh.length && state === 'guiding') setState('idle');
      const unseen = fresh.filter(item => !seenIds().includes(item.id));
      const newest = unseen[0];
      if (!newest) return;
      if (document.hidden) {
        if (pushHere || !('Notification' in window) || Notification.permission !== 'granted') return; // the toast waits for their return
        const shown = new Notification('Azm wants to talk', { body: 'Azm has something for you in DeepSprout.', icon: art('awake'), tag: newest.id });
        shown.onclick = () => { window.focus(); location.href = `/api/notifications/${newest.id}/open`; };
        markSeen(unseen.map(item => item.id));
        return;
      }
      if (focusMode || call.active) return;
      markSeen(unseen.map(item => item.id));
      if (open && !thread.length) { checkNotices(); return; }
      toast({ kicker: 'Azm wants to talk', mood: 'guiding', title: `Azm wants to talk · ${newest.title}`, text: newest.text, seconds: 20,
        buttons: [[voiceProblem() ? 'Talk to Azm' : 'Talk now', 'primary', () => voiceProblem() ? toggle(true) : startCall(newest)],
          ['Open', 'quiet', () => { location.href = `/api/notifications/${newest.id}/open`; }], ['Later', 'quiet', null]] });
    } catch { /* offline: try again later */ }
  }
  if (document.querySelector('.member-header') || workspace) {
    if ('Notification' in window && Notification.permission === 'granted') push.mine().then(value => { pushHere = value; }).catch(() => {});
    setTimeout(async () => { await welcome().catch(() => {}); watchNotices(); setInterval(watchNotices, 30000); }, 1200);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) watchNotices(); });
  }

  /* ---------------------------------------------------------------- call
     A hands-free conversation. Azm says hello, then listens. A pause after speaking ends the turn (voice-activity
     detection on the live input level, with a noise floor that follows the room, so quiet laptop microphones work).
     The words are transcribed on this computer and answered exactly like a typed message (same tools, guards and
     allowance), then Azm speaks the reply and listens again. Speaking while Azm talks interrupts it.
     Changes still wait for a press: their cards land in the conversation, and the call can shrink beside it. */
  const call = { active: false, mini: false, muted: false, phase: 'idle', stream: null, analyser: null, samples: null, outSamples: null,
    recorder: null, startedAt: 0, frame: 0, last: 0, turn: 0, floor: .004, voiced: 0, speechAt: 0, lastVoice: 0, listenAt: 0, barge: 0,
    clockTimer: 0, bloom: null };
  const PHASE = { connecting: 'Connecting…', greeting: 'Azm is saying hello', listening: 'Listening… speak when you’re ready', hearing: 'Hearing you…',
    transcribing: 'Catching your words…', thinking: 'Thinking…', speaking: 'Azm is speaking · speak or tap to interrupt', muted: 'You’re muted' };
  const MOOD = { listening: 'listening', hearing: 'listening', transcribing: 'thinking', thinking: 'thinking', speaking: 'speaking', greeting: 'speaking', muted: 'muted' };
  const callTime = el('span', { class: 'azm-call-time', text: '0:00' });
  const callPhase = el('p', { class: 'azm-call-phase', role: 'status', 'aria-live': 'polite' });
  const callYou = el('p', { class: 'azm-call-line', 'data-who': 'You' });
  const callSays = el('p', { class: 'azm-call-line', 'data-who': 'Azm' });
  const callBloom = el('canvas', { class: 'azm-call-bloom', 'aria-hidden': 'true' });
  const callStage = el('button', { type: 'button', class: 'azm-call-stage', 'aria-label': 'Azm. Press to interrupt, or to finish speaking now' },
    callBloom, avatar('azm-call-azm'));
  const muteButton = el('button', { type: 'button', class: 'azm-call-control', 'aria-pressed': 'false' }, icon(ICONS.micOff), el('span', { text: 'Mute' }));
  const chatButton = el('button', { type: 'button', class: 'azm-call-control' }, icon(ICONS.chat), el('span', { text: 'Chat' }));
  const endButton = el('button', { type: 'button', class: 'azm-call-control azm-call-end' }, icon(ICONS.hangup), el('span', { text: 'End' }));
  const callPrepared = el('button', { type: 'button', class: 'azm-call-prepared', hidden: true });
  const callView = el('section', { class: 'azm-call', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Call with Azm', hidden: true },
    el('div', { class: 'azm-call-sky', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'), el('b')),
    el('header', { class: 'azm-call-top' },
      el('span', { class: 'azm-call-live' }, el('i'), el('span', { text: 'On a call with Azm' })), callTime,
      el('button', { type: 'button', class: 'azm-icon-button azm-call-shrink', 'aria-label': 'Shrink the call and show the chat', title: 'Shrink (Esc)', onclick: () => minimizeCall() }, icon(ICONS.expand))),
    callStage,
    el('div', { class: 'azm-call-words' }, callPhase, callYou, callSays),
    callPrepared,
    el('footer', { class: 'azm-call-controls' }, muteButton, chatButton, endButton),
    el('p', { class: 'azm-call-note', text: 'Your voice is turned into text on this computer and never stored. Changes still wait for your press.' }));
  const miniTime = el('span', { class: 'azm-call-time', text: '0:00' });
  const miniPhase = el('span', { class: 'azm-mini-phase' });
  const callMini = el('div', { class: 'azm-call-mini', hidden: true, role: 'group', 'aria-label': 'Call with Azm' },
    el('button', { type: 'button', class: 'azm-mini-open', 'aria-label': 'Return to the call', onclick: () => expandCall() },
      el('span', { class: 'azm-mini-face', 'aria-hidden': 'true' }, avatar()),
      el('span', { class: 'azm-mini-text' }, el('strong', { text: 'Azm' }), miniPhase), miniTime),
    el('button', { type: 'button', class: 'azm-mini-end', 'aria-label': 'End the call', title: 'End the call', onclick: () => endCall() }, icon(ICONS.hangup)));
  const callHost = el('div', { class: 'azm azm-call-host', 'data-phase': 'idle' }, callView, callMini);
  document.body.append(callHost);

  const minutes = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const paintCallTime = () => { const text = minutes(Math.floor((Date.now() - call.startedAt) / 1000)); callTime.textContent = text; miniTime.textContent = text; };
  function setPhase(phase, words) {
    call.phase = phase;
    callHost.dataset.phase = phase;
    callHost.dataset.mood = MOOD[phase] === 'muted' ? 'idle' : MOOD[phase] || 'idle';
    callPhase.textContent = words || PHASE[phase] || '';
    miniPhase.textContent = (words || PHASE[phase] || '').split(' · ')[0];
  }
  const level = (analyser, buffer) => {
    if (!analyser) return 0;
    analyser.getFloatTimeDomainData(buffer);
    let sum = 0;
    for (const v of buffer) sum += v * v;
    return Math.sqrt(sum / buffer.length);
  };
  const recordType = () => ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  let stageScript = null;
  const stageSource = new URL('azm-stage.js', document.querySelector('script[data-azm]')?.src || `${location.origin}/src/shared/azm/azm.js`).href;

  callButton.addEventListener('click', () => startCall());
  async function startCall(notice) {
    if (call.active) { expandCall(); return; }
    if (!status || Date.now() - statusAt > 30000) await loadStatus();
    if (voiceProblem()) { if (!open) await toggle(true); explain('voice'); return; }
    if (focusMode || busy) return;
    Object.assign(call, { active: true, mini: false, muted: false, startedAt: Date.now(), floor: .004, barge: 0 });
    toast.clear();
    stopRecording(true); stopPlayback();
    if (!log.childElementCount) renderThread(); // the call's turns are written into the conversation
    callYou.textContent = ''; callSays.textContent = ''; callPrepared.hidden = true;
    muteButton.setAttribute('aria-pressed', 'false'); muteButton.lastElementChild.textContent = 'Mute';
    callView.hidden = false; callMini.hidden = true;
    document.documentElement.classList.add('azm-in-call');
    setPhase('connecting'); setState('calling');
    paintCallTime(); call.clockTimer = setInterval(paintCallTime, 500);
    endButton.focus();
    try { call.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (error) {
      endCall(error?.name === 'NotAllowedError' ? 'Microphone access is blocked for this site. Allow it in the address bar, then call again.' : 'No microphone could be opened.');
      return;
    }
    if (!call.active) { releaseCallMic(); return; }
    audioContext ||= new AudioContext();
    if (audioContext.state === 'suspended') await audioContext.resume().catch(() => {});
    call.analyser = audioContext.createAnalyser(); call.analyser.fftSize = 1024;
    audioContext.createMediaStreamSource(call.stream).connect(call.analyser);
    call.samples = new Float32Array(call.analyser.fftSize);
    loadStageVisuals();
    call.last = performance.now();
    call.frame = requestAnimationFrame(callTick);
    // Azm speaks first: hello by name, and what it wanted to talk about, if anything.
    const opener = notice?.title ? `${hello()}. ${notice.title}. ${notice.text || ''} What would you like to do?`.replace(/\s+/g, ' ')
      : `${hello()}. I’m listening. What would you like to do?`;
    callSays.textContent = opener;
    const turn = ++call.turn;
    await callSpeak(opener, 'greeting');
    if (call.active && call.turn === turn) listen();
  }

  async function callSpeak(text, phase = 'speaking') {
    setPhase(phase);
    const outcome = await speak(text);
    if (outcome === 'limit') endCall('This month’s voice minutes are used up. You can keep typing to Azm.');
    else if (call.active) setState('calling');
    return outcome;
  }

  function listen(words) {
    if (!call.active) return;
    if (call.muted) { setPhase('muted'); return; }
    stopCallRecorder(true);
    const type = recordType(), chunks = [];
    const recorder = new MediaRecorder(call.stream, type ? { mimeType: type } : undefined);
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = () => { if (!recorder.discard && chunks.length) onHeard(new Blob(chunks, { type: (type || 'audio/webm').split(';')[0] })); };
    recorder.start();
    Object.assign(call, { recorder, listenAt: performance.now(), voiced: 0, speechAt: 0, lastVoice: 0 });
    setPhase('listening', words);
  }
  function stopCallRecorder(discard) {
    const recorder = call.recorder;
    call.recorder = null;
    if (recorder && recorder.state !== 'inactive') { recorder.discard = discard; recorder.stop(); }
  }
  function endUtterance() {
    if (!call.recorder) return;
    setPhase('transcribing');
    stopCallRecorder(false);
  }

  async function onHeard(blob) {
    if (!call.active) return;
    const turn = ++call.turn;
    setPhase('transcribing');
    const result = await api('POST', '/api/azm/transcribe', blob, blob.type).catch(() => ({ ok: false, status: 0 }));
    if (!call.active || call.turn !== turn) return;
    if (result.status === 402) { endCall('This month’s voice minutes are used up. You can keep typing to Azm.'); return; }
    const words = result.ok ? String(result.body?.text || '').trim() : '';
    if (!words) { listen(result.ok ? 'I didn’t catch that. Say it again?' : `${problem(result)} Try again in a moment.`); return; }
    callYou.textContent = words; callSays.textContent = ''; callPrepared.hidden = true;
    setPhase('thinking');
    const data = await ask(words, true, true);
    if (!call.active || call.turn !== turn) return;
    if (!data) { listen('One moment — I was still finishing the last answer. Say it again?'); return; }
    callSays.textContent = data.reply;
    if (data.actions) {
      callPrepared.replaceChildren(icon(ICONS.check), el('span', { text: `Azm prepared ${data.actions === 1 ? 'a step' : `${data.actions} steps`} for you to confirm` }), el('b', { text: 'Show' }));
      callPrepared.onclick = () => { minimizeCall(); requestAnimationFrame(() => data.node?.scrollIntoView({ block: 'start', behavior: reduced.matches ? 'auto' : 'smooth' })); };
      callPrepared.hidden = false;
    }
    await callSpeak(data.reply);
    if (call.active && call.turn === turn) listen();
  }

  // One frame: voice detection, interruption, and the picture (bloom + Azm) from the live level.
  function callTick(now) {
    if (!call.active) return;
    const dt = Math.min(.05, (now - call.last) / 1000);
    call.last = now;
    const heardLevel = call.muted ? 0 : level(call.analyser, call.samples);
    let shown = 0;
    if (call.phase === 'listening' || call.phase === 'hearing') {
      detectSpeech(now, heardLevel, dt);
      shown = Math.min(1, heardLevel / Math.max(.02, call.floor * 7));
    } else if (call.phase === 'speaking' || call.phase === 'greeting') {
      call.outSamples ||= new Float32Array(1024);
      shown = outLevel ? Math.min(1, level(outLevel, call.outSamples) * 5) : 0;
      detectInterruption(heardLevel, dt);
    }
    const mood = MOOD[call.phase] || 'idle';
    call.bloom?.frame(dt, mood, shown, reduced.matches);
    callHost.style.setProperty('--level', shown.toFixed(3));
    call.frame = requestAnimationFrame(callTick);
  }
  function detectSpeech(now, value, dt) {
    // The floor follows the room while nobody speaks: down quickly, up slowly.
    if (!call.speechAt) call.floor = value < call.floor ? call.floor * .9 + value * .1 : call.floor * .996 + value * .004;
    const threshold = Math.max(.006, call.floor * 3);
    if (value > threshold) {
      call.voiced += dt; call.lastVoice = now;
      if (!call.speechAt && call.voiced > .16) { call.speechAt = now; setPhase('hearing'); }
    } else call.voiced = Math.max(0, call.voiced - dt * .5);
    if (call.speechAt && (now - call.lastVoice > 1100 || now - call.speechAt > 20000)) endUtterance();
    // Nothing said for a while: start a fresh recording so a later sentence is not buried in silence.
    else if (!call.speechAt && now - call.listenAt > 15000) listen('Still here. Take your time.');
  }
  function detectInterruption(value, dt) {
    if (call.muted) return;
    call.barge = value > Math.max(.035, call.floor * 9) ? call.barge + dt : Math.max(0, call.barge - dt * 2);
    if (call.barge > .35) { call.barge = 0; stopPlayback(); }
  }

  callStage.addEventListener('click', () => {
    if (call.phase === 'speaking' || call.phase === 'greeting') stopPlayback();
    else if (call.phase === 'hearing') endUtterance();
    else if (call.phase === 'muted') muteButton.click();
  });
  muteButton.addEventListener('click', () => {
    call.muted = !call.muted;
    call.stream?.getAudioTracks().forEach(track => { track.enabled = !call.muted; });
    muteButton.setAttribute('aria-pressed', String(call.muted));
    muteButton.lastElementChild.textContent = call.muted ? 'Unmute' : 'Mute';
    if (call.muted && ['listening', 'hearing'].includes(call.phase)) { stopCallRecorder(true); setPhase('muted'); }
    else if (!call.muted && call.phase === 'muted') listen();
  });
  chatButton.addEventListener('click', () => minimizeCall());
  endButton.addEventListener('click', () => endCall());

  function loadStageVisuals() {
    stageScript ||= new Promise((resolve, reject) => document.head.append(el('script', { src: stageSource, onload: resolve, onerror: reject })));
    stageScript.then(() => { if (call.active) call.bloom = window.DeepSproutAzmStage.bloom(callBloom); })
      .catch(() => { /* the bloom is decoration; the call works the same without it */ });
  }
  function minimizeCall() {
    if (!call.active) return;
    call.mini = true;
    callView.hidden = true; callMini.hidden = false;
    document.documentElement.classList.remove('azm-in-call');
    if (!open) toggle(true); else input.focus();
  }
  function expandCall() {
    if (!call.active) return;
    call.mini = false;
    callView.hidden = false; callMini.hidden = true;
    document.documentElement.classList.add('azm-in-call');
    endButton.focus();
  }
  const releaseCallMic = () => { call.stream?.getTracks().forEach(track => track.stop()); call.stream = null; call.analyser = null; };
  function endCall(message) {
    if (!call.active) return;
    call.active = false; call.turn++;
    stopCallRecorder(true); stopPlayback();
    cancelAnimationFrame(call.frame); clearInterval(call.clockTimer);
    releaseCallMic();
    call.bloom = null;
    const length = minutes(Math.floor((Date.now() - call.startedAt) / 1000));
    callView.hidden = true; callMini.hidden = true;
    document.documentElement.classList.remove('azm-in-call');
    setPhase('idle');
    log.append(el('p', { class: 'azm-call-ended' }, icon(ICONS.phone), el('span', { text: message ? `Call ended · ${message}` : `Call ended · ${length}` })));
    if (message) { setState('error', 'The call ended'); if (!open) toggle(true); }
    else { setState('idle'); if (open) log.scrollTop = log.scrollHeight; else trigger.focus(); }
  }
  addEventListener('pagehide', () => { if (call.active) endCall(); });

  window.DeepSproutAzm = { open: prompt => toggle(true, prompt), close: () => toggle(false), call: () => startCall(), state: () => state };
})();
