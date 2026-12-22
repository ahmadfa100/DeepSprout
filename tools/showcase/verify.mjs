// Signs in as every showcase account and checks each role's real API views and access boundaries.
//   node --use-system-ca tools/showcase/verify.mjs            (app running on https://localhost:7461)
//   BASE=https://localhost:7443 node --use-system-ca tools/showcase/verify.mjs
const base = process.env.BASE ?? 'https://localhost:7461';
const password = process.env.SHOWCASE_PASSWORD ?? 'DeepSprout@2026!';
const domains = { nebras: 'nebras-academy.test', green: 'greenhorizons.test', mail: 'jomail.test' };
const accounts = {
  admin: 'ahmad100.fa100@gmail.com',
  rania: `rania.tamimi@${domains.nebras}`, khaled: `khaled.momani@${domains.nebras}`, omar: `omar.khalil@${domains.nebras}`, lina: `lina.masri@${domains.nebras}`,
  samer: `samer.khasawneh@${domains.green}`, nadia: `nadia.zubi@${domains.green}`, ibrahim: `ibrahim.sharif@${domains.green}`,
};
const students = ['hamza.khatib', 'ahmad.hamdan', 'mohammad.zoubi', 'ali.najjar', 'sara.hassan', 'noor.shami', 'yazan.haddad', 'dana.rawashdeh',
  'tariq.obeidat', 'rawan.fayez', 'laith.ajlouni', 'maya.khoury', 'zaid.smadi', 'hala.qudah', 'kareem.nasser', 'jana.bitar', 'faris.hiyari',
  'leen.abughazaleh', 'basel.omari', 'reem.saleh', 'abdullah.kurdi', 'ruba.haddadin', 'mustafa.tal', 'aya.mansour', 'hussein.natsheh',
  'salma.jabari', 'majd.rifai', 'tala.barakat', 'qais.shdeifat', 'yara.dajani', 'yousef.tarawneh', 'mais.hourani', 'anas.bakri', 'ghaida.shboul'];
for (const s of students) accounts[s.split('.')[0]] = `${s}@${domains.mail}`;

let failures = 0;
const check = (ok, label, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`); };

function cookiesFrom(response, jar = new Map()) {
  for (const line of response.headers.getSetCookie?.() ?? []) {
    const [pair] = line.split(';');
    const index = pair.indexOf('=');
    jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
  return jar;
}
const header = jar => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

async function login(email) {
  const page = await fetch(`${base}/login`, { redirect: 'manual' });
  const jar = cookiesFrom(page);
  const token = (await page.text()).match(/name="__RequestVerificationToken" type="hidden" value="([^"]+)"/)?.[1]
    ?? (await (await fetch(`${base}/login`, { headers: { cookie: header(jar) } })).text())
      .match(/__RequestVerificationToken[^>]*value="([^"]+)"/)?.[1];
  const body = new URLSearchParams({ Email: email, Password: password, __RequestVerificationToken: token ?? '', ReturnUrl: '' });
  const response = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body,
    headers: { cookie: header(jar), 'content-type': 'application/x-www-form-urlencoded' } });
  cookiesFrom(response, jar);
  return { jar, status: response.status, location: response.headers.get('location') ?? '' };
}

async function get(session, path) {
  const response = await fetch(base + path, { headers: { cookie: header(session.jar), accept: 'application/json' }, redirect: 'manual' });
  const type = response.headers.get('content-type') ?? '';
  const body = type.includes('json') ? await response.json() : await response.arrayBuffer();
  return { status: response.status, body, type };
}

const sessions = {};
console.log('— Sign-in for every account');
for (const [key, email] of Object.entries(accounts)) {
  if (key === 'admin') continue; // The administrator signs in with their own password, which this script does not know.
  const session = await login(email);
  sessions[key] = session;
  check(session.status === 302 && !session.location.includes('login'), `login ${email}`, session.location);
}

console.log('\n— Students: tasks, grades, attendance and Garden');
const ids = {};
for (const key of ['sara', 'hamza', 'laith', 'ahmad', 'tariq', 'reem', 'abdullah', 'kareem', 'majd']) {
  const s = sessions[key];
  const work = await get(s, '/api/initiative-work/mine');
  const garden = await get(s, '/api/personal-garden');
  const attendance = await get(s, '/api/initiative-attendance/mine');
  const tally = {};
  for (const task of work.body) tally[task.status] = (tally[task.status] ?? 0) + 1;
  const graded = work.body.flatMap(t => t.attempts).flatMap(a => a.reviews).filter(r => r.score != null).length;
  if (work.body[0]) ids[key] = work.body.find(t => t.assignmentStatus === 'Published')?.initiativeId ?? work.body[0].initiativeId;
  const g = garden.body;
  const trees = g.types?.map(t => `${t.id} ${g.policy.stageNames[t.stage]} (${t.sources.length})`).join(', ');
  check(work.status === 200 && garden.status === 200 && attendance.status === 200, `${key} views`,
    `tasks ${JSON.stringify(tally)}, graded reviews ${graded}, sessions ${attendance.body.length}`);
  console.log(`      Garden ${key}: ${trees}; flowers ${g.flowers?.length}, rabbits ${g.rabbits?.length}, birdhouses ${g.birdhouses?.length}, routine days ${g.routineDays?.length}`);
}

console.log('\n— Trainers (Coach view, grading data, files)');
const omar = await get(sessions.omar, `/api/initiative-work/coach/${ids.sara}`);
check(omar.status === 200 && omar.body.assignments.length === 6, 'Omar sees 6 Initiative A assignments', `${omar.body.assignments?.length}`);
const a2 = omar.body.assignments.find(a => a.terms.title.startsWith('Design a Normalized'));
check(a2?.terms.assessment?.criteria?.length === 4 && a2.resources.length === 2, 'A2 has a 4-criterion rubric and 2 resource files');
const saraRow = a2.recipients.find(r => r.student === 'Sara Al-Hassan');
const detail = await get(sessions.omar, `/api/initiative-work/review/${ids.sara}/${a2.id}/${saraRow.recipientId}`);
const review = detail.body.attempts?.[0]?.reviews?.[0];
check(detail.status === 200 && review?.score >= 80 && review.rubricScores?.length === 4, 'Sara A2 review has a grade and rubric scores', `score ${review?.score}`);
const file = detail.body.attempts[0].files[0];
const download = await get(sessions.omar, file.url);
check(download.status === 200 && download.body.byteLength > 1000, `Coach downloads ${file.name}`, `${download.body.byteLength} bytes`);
const resource = await get(sessions.sara, a2.resources[0].url);
check(resource.status === 200 && resource.body.byteLength > 500, 'Student downloads the Coach resource', `${resource.body.byteLength} bytes`);
const linaA = await get(sessions.lina, `/api/initiative-work/coach/${ids.sara}`);
check(linaA.status === 404, 'Lina (B trainer) cannot open Initiative A coach view', `${linaA.status}`);
const omarB = await get(sessions.omar, `/api/initiative-work/coach/${ids.laith}`);
check(omarB.status === 404, 'Omar (A trainer) cannot open Initiative B coach view', `${omarB.status}`);
const ibrahim = await get(sessions.ibrahim, `/api/initiative-work/coach/${ids.abdullah}`);
check(ibrahim.status === 200 && ibrahim.body.assignments.length === 4, 'Dr. Ibrahim sees 4 field assignments', `${ibrahim.body.assignments?.length}`);

console.log('\n— Student isolation');
check((await get(sessions.hamza, file.url)).status === 404, "Hamza cannot download Sara's submission");
check((await get(sessions.hamza, `/api/initiative-work/coach/${ids.sara}`)).status === 404, 'Student cannot open the Coach view');
check((await get(sessions.hamza, `/api/initiative-gardens/${ids.laith}/Student`)).status === 404, "Hamza cannot read Initiative B's Garden");
const groupGarden = await get(sessions.laith, `/api/initiative-gardens/${ids.laith}/Student`);
check(groupGarden.status === 200 && groupGarden.body.contributionCount > 0, 'Initiative B Group Garden has contributions', `${groupGarden.body.contributionCount}`);

console.log('\n— Supervisors and excuses');
const exA = await get(sessions.khaled, `/api/initiative-attendance/Supervisor/${ids.sara}/excuses`);
const statuses = exA.body.map?.(e => e.status) ?? [];
check(exA.status === 200 && exA.body.length >= 5, 'Khaled sees Initiative A excuses', statuses.join(', '));
const documented = exA.body.find?.(e => e.document);
const doc = documented ? await get(sessions.khaled, documented.document) : { status: 0 };
check(doc.status === 200, 'Supervisor downloads an excuse document', `${doc.body?.byteLength} bytes`);
check((await get(sessions.khaled, `/api/initiative-attendance/Supervisor/${ids.abdullah}/excuses`)).status === 404, 'Khaled cannot read Green Horizons excuses');
const exE = await get(sessions.nadia, `/api/initiative-attendance/Supervisor/${ids.abdullah}/excuses`);
check(exE.status === 200 && exE.body.length === 3, 'Nadia sees the 3 field-program excuses');

console.log('\n— Institution representatives');
const institution = session => new URLSearchParams(session.location.split('?').pop()).get('institution');
const owned = await get(sessions.rania, `/api/initiatives/owned?institution=${institution(sessions.rania)}`);
check(owned.status === 200 && owned.body.length === 5, 'Rania lists the five Nebras initiatives', owned.body.map?.(row => row.status).join(', '));
const greenOwned = await get(sessions.samer, `/api/initiatives/owned?institution=${institution(sessions.samer)}`);
check(greenOwned.status === 200 && greenOwned.body.length === 1, 'Samer lists the Green Horizons initiative');
check((await get(sessions.samer, `/api/initiatives/owned?institution=${institution(sessions.rania)}`)).status === 404, 'Samer cannot list Nebras initiatives');
const repExcuses = await get(sessions.rania, `/api/initiative-attendance/Representative/${ids.sara}/excuses`);
check(repExcuses.status === 200 && repExcuses.body.some(e => e.canDecide), 'Rania has a recommended excuse awaiting her decision');
check((await get(sessions.samer, `/api/initiative-attendance/Representative/${ids.sara}/excuses`)).status === 404, 'Samer cannot read Nebras excuses');
const apps = await get(sessions.rania, `/api/initiative-applications/owned/${ids.laith}`);
check(apps.status === 200, 'Rania reads Initiative B applications', JSON.stringify(apps.body).match(/"status":"\w+"/g)?.join(' ').slice(0, 160));

console.log(`\n${failures === 0 ? 'All checks passed.' : failures + ' check(s) failed.'}`);
process.exitCode = failures === 0 ? 0 : 1;
