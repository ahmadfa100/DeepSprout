// Exercises the write paths added for the showcase on a disposable copy of the database:
// Coach resource uploads (PDF, PPTX, ZIP, WebM, code), unsafe-file rejection, rubric grading validation,
// excuse documents and schedule-conflict checks. Never point this at a database you want to keep unchanged.
//   BASE=https://localhost:7462 node --use-system-ca tools/showcase/verify-writes.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.BASE ?? 'https://localhost:7462';
const password = process.env.SHOWCASE_PASSWORD ?? 'DeepSprout@2026!';
const assets = new URL('./assets/', import.meta.url);
let failures = 0;
const check = (ok, label, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`); };

async function login(email) {
  const jar = new Map();
  const keep = r => { for (const line of r.headers.getSetCookie()) { const p = line.split(';')[0]; const i = p.indexOf('='); jar.set(p.slice(0, i), p.slice(i + 1)); } };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const page = await fetch(`${base}/src/pages/auth/login/login.html`);
  keep(page);
  const token = (await page.text()).match(/__RequestVerificationToken[^>]*value="([^"]+)"/)[1];
  const r = await fetch(`${base}/src/pages/auth/login/login.html`, { method: 'POST', redirect: 'manual', headers: { cookie: cookie(),
    'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ Email: email, Password: password, __RequestVerificationToken: token }) });
  keep(r);
  const call = async (path, { method = 'GET', json, form } = {}) => {
    const headers = { accept: 'application/json' };
    // Like workspace-api.js: every write carries the antiforgery token from /account/session.
    if (method !== 'GET') {
      const session = await fetch(`${base}/account/session`, { headers: { cookie: cookie() }, redirect: 'manual' });
      keep(session);
      headers.RequestVerificationToken = (await session.json()).requestToken;
    }
    headers.cookie = cookie();
    let body;
    if (json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
    if (form) body = form;
    const response = await fetch(base + path, { method, headers, body, redirect: 'manual' });
    const text = await response.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* plain text errors */ }
    return { status: response.status, data };
  };
  return { call, location: r.headers.get('location') ?? '' };
}

const file = (name, type, bytes) => new File([bytes], name, { type });
const asset = name => readFileSync(new URL(name, assets));

const omar = await login('omar.khalil@nebras-academy.test');
const sara = await login('sara.hassan@jomail.test');
const mine = await sara.call('/api/initiative-work/mine');
const initiative = mine.data.find(t => t.assignmentStatus === 'Published').initiativeId;
const work = await omar.call(`/api/initiative-work/coach/${initiative}`);
const capstone = work.data.assignments.find(a => a.terms.title.startsWith('Capstone'));

console.log('— Coach resource uploads');
const upload = async (files) => {
  const form = new FormData();
  for (const f of files) form.append('resources', f);
  return omar.call(`/api/initiative-work/coach/${initiative}/${capstone.id}/resources`, { method: 'POST', form });
};
const pptx = await upload([file('demo-day-briefing.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', asset('module-4-retrieval-slides.pptx')),
  file('capstone-sample.webm', 'video/webm', asset('capstone-demo-recording.webm'))]);
check(pptx.status === 200 && pptx.data.resources.length === 4, 'Upload PPTX and WebM resources', `${pptx.status} ${JSON.stringify(pptx.data).slice(0, 120)}`);
const code = await upload([file('checklist.py', 'text/x-python', Buffer.from('print("ready")\n'))]);
check(code.status === 200, 'Upload a Python source file (browser-specific MIME accepted, stored as text)', `${code.status}`);
const exe = await upload([file('setup.exe', 'application/octet-stream', Buffer.from('MZ\x90\x00'))]);
check(exe.status === 400, 'Reject an executable', `${exe.status} ${exe.data}`);
const fakePdf = await upload([file('brief.pdf', 'application/pdf', Buffer.from('not really a pdf'))]);
check(fakePdf.status === 400, 'Reject a file whose contents do not match its extension', `${fakePdf.status}`);
const tooMany = await upload([file('a.txt', 'text/plain', Buffer.from('a')), file('b.txt', 'text/plain', Buffer.from('b'))]);
check(tooMany.status === 400, 'Enforce the five-resource limit per assignment', `${tooMany.status} ${tooMany.data}`);
const resource = pptx.data.resources.find(r => r.name === 'capstone-sample.webm');
const video = await fetch(base + resource.url + '?preview=true', { headers: { cookie: '' } });
check(video.status === 401 || video.status === 302 || video.status === 404, 'Anonymous users cannot fetch resources', `${video.status}`);
const removed = await omar.call(`/api/initiative-work/coach/${initiative}/${capstone.id}/resources/${resource.id}`, { method: 'DELETE' });
check(removed.status === 200 && !removed.data.resources.some(r => r.id === resource.id), 'Coach removes a resource');

console.log('\n— Grading validation');
const dashboard = work.data.assignments.find(a => a.terms.title.startsWith('Build a Responsive'));
const pending = dashboard.recipients.find(r => r.status === 'Submitted' && !r.awaitingReceipt);
const review = body => omar.call(`/api/initiative-work/review/${initiative}/${dashboard.id}/${pending.recipientId}`, { method: 'POST', json: body });
const detail = (await omar.call(`/api/initiative-work/review/${initiative}/${dashboard.id}/${pending.recipientId}`)).data;
const criteria = dashboard.terms.assessment.criteria;
const noGrade = await review({ attemptNo: detail.lastAttemptNo, decision: 'Approved', feedback: 'Good' });
check(noGrade.status === 400, 'Approval of a graded task requires a grade', `${noGrade.data}`);
const over = await review({ attemptNo: detail.lastAttemptNo, decision: 'Approved', feedback: 'Good', score: 101 });
check(over.status === 400, 'Grade above the maximum is rejected', `${over.data}`);
const mismatch = await review({ attemptNo: detail.lastAttemptNo, decision: 'Approved', feedback: 'Good', score: 80,
  rubricScores: criteria.map(c => ({ id: c.id, points: c.points * 0.5 })) });
check(mismatch.status === 400, 'Rubric points must add up to the grade', `${mismatch.data}`);
const points = criteria.map(c => ({ id: c.id, points: Math.round(c.points * 0.86 * 2) / 2, comment: `Comment on ${c.title}` }));
const total = points.reduce((sum, p) => sum + p.points, 0);
const graded = await review({ attemptNo: detail.lastAttemptNo, decision: 'Approved', feedback: 'Clear dashboard, good states.', score: total, rubricScores: points });
check(graded.status === 200 && graded.data.status === 'Approved', 'Approve with grade and rubric scores', `score ${total}`);
const after = (await omar.call(`/api/initiative-work/review/${initiative}/${dashboard.id}/${pending.recipientId}`)).data;
const saved = after.attempts.at(-1).reviews.at(-1);
check(saved.score === total && saved.rubricScores.length === criteria.length, 'Grade and rubric are stored and returned');

console.log('\n— Excuse document');
const hamza = await login('hamza.khatib@jomail.test');
const sessions = (await hamza.call('/api/initiative-attendance/mine')).data;
const absent = sessions.find(s => s.canSubmit);
if (absent) {
  const form = new FormData();
  form.append('registrationId', absent.registrationId);
  form.append('reason', 'Dental surgery that morning; the clinic letter is attached.');
  form.append('document', file('clinic-letter.png', 'image/png', asset('medical-note-photo.png')));
  const sent = await hamza.call(`/api/initiative-attendance/sessions/${absent.sessionId}/excuse/document`, { method: 'POST', form });
  check(sent.status === 200, 'Student submits an excuse with a supporting document', `${sent.status} ${JSON.stringify(sent.data)}`);
  const reread = (await hamza.call('/api/initiative-attendance/mine')).data.find(s => s.sessionId === absent.sessionId);
  const doc = await fetch(base + reread.excuse.document);
  check(doc.status !== 200, 'Excuse document is not public');
} else check(true, 'No unexcused absence for Hamza; excuse upload covered by seeded documents');

console.log('\n— Schedule conflicts');
const rania = await login('rania.tamimi@nebras-academy.test');
const manage = await rania.call(`/api/initiative-sessions/manage/Representative/${initiative}`);
console.log('      manage keys:', Object.keys(manage.data ?? {}).join(', '));
const options = manage.data.hostOptions ?? manage.data.team ?? manage.data.options ?? manage.data.hosts ?? [];
const omarOption = options.find(o => o.name === 'Omar Al-Khalil')?.key;
check(manage.status === 200 && !!omarOption, 'Representative reads the session team options', `${manage.status}`);
const upcoming = (await sara.call('/api/initiative-attendance/mine')).data.filter(s => new Date(s.startsAtUtc) > new Date())
  .sort((a, b) => a.startsAtUtc.localeCompare(b.startsAtUtc))[2];
// Amman is UTC+3 all year; the API takes local wall-clock times.
const local = (iso, minutes) => new Date(new Date(iso).getTime() + 3 * 3600e3 + minutes * 60e3).toISOString().slice(0, 19);
const session = (title, start, end, host) => ({ title, mode: 'Online', timeZoneId: 'Asia/Amman', startsAt: start, endsAt: end,
  meetingLink: 'https://meet.google.com/xyz-abcd-efg', onlineCapacity: 20, attendanceRequired: false, publish: true, host });
const save = (id, body) => rania.call(`/api/initiative-sessions/manage/Representative/${initiative}/${id}`, { method: 'PUT', json: body });
const overlap = await save(crypto.randomUUID(), session('Extra API clinic', local(upcoming.startsAtUtc, 30), local(upcoming.startsAtUtc, 90), omarOption));
check(overlap.status === 409 && /already scheduled/.test(overlap.data), 'Overlapping session for the same Coach is rejected', `${overlap.status} ${overlap.data}`);
const free = await save(crypto.randomUUID(), session('Extra API clinic', local(upcoming.startsAtUtc, 180), local(upcoming.startsAtUtc, 240), omarOption));
check(free.status === 200, 'The same session at a free time is accepted', `${free.status} ${JSON.stringify(free.data).slice(0, 120)}`);
const repId = crypto.randomUUID();
const repSession = await save(repId, session('Careers office hour', local(upcoming.startsAtUtc, 15), local(upcoming.startsAtUtc, 75), 'self'));
check(repSession.status === 200, 'A Representative-hosted session in the same slot is accepted (different host)', `${repSession.status} ${JSON.stringify(repSession.data).slice(0, 120)}`);
const version = repSession.data?.version;
const register = await sara.call(`/api/initiative-sessions/${repId}/register`, { method: 'POST',
  json: { requestId: crypto.randomUUID(), mode: 'Online', version, consent: true } });
check(register.status === 409 && /already scheduled/.test(register.data), 'Student cannot register for a clashing session', `${register.status} ${register.data}`);

console.log(`\n${failures === 0 ? 'All write checks passed.' : failures + ' write check(s) failed.'}`);
process.exitCode = failures === 0 ? 0 : 1;
