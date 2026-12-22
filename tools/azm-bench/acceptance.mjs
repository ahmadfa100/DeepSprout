// End-to-end acceptance checks for Azm against a running app and a DISPOSABLE database copy.
// It writes data (a plan adjustment, reminders, memory), so never point it at the showcase or demo database.
//   BASE=https://localhost:7461 node --use-system-ca tools/azm-bench/acceptance.mjs
import { base, login, call, chat } from './azm-client.mjs';

let failures = 0;
const check = (ok, label, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`); };
const laith = await login('laith.ajlouni@jomail.test');
const sara = await login('sara.hassan@jomail.test');

console.log('— Unauthenticated and cross-user access');
const anonymous = await fetch(`${base}/api/azm/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"message":"hi"}' });
check(anonymous.status === 401, 'chat without sign-in is rejected', String(anonymous.status));
const noToken = await call({ jar: sara.jar }, 'POST', '/api/azm/automations', { kind: 'reminder', text: 'x', days: ['mon'], time: '07:00' });
check(noToken.status === 400, 'write without antiforgery token is rejected', String(noToken.status));

console.log('\n— Azm answers from real data');
const today = await chat(sara, 'What should I do next today?', 'home');
check(today.status === 200 && today.body.tools.includes('get_today') && today.body.cards.some(c => c.type === 'today'),
  'Home question uses get_today and returns a structured card', `${today.ms}ms: ${today.body.reply}`);

// The Weekly Review / plan adjustment flow is covered by acceptance-actions.mjs (section "review").

console.log('\n— Real opportunity search');
const search = await chat(sara, 'Find me something outdoors in nature', 'explore');
const found = search.body.cards?.find(c => c.type === 'opportunities')?.data.items ?? [];
const published = await (await fetch(`${base}/api/outdoor-activities/discover`)).json();
check(found.length > 0 && found.every(item => item.href.includes('explore.html#')), 'search returns linked results', found.map(i => i.title).join(', '));
check(found.filter(i => i.kind === 'outdoor').every(i => published.some(p => p.title === i.title)), 'every outdoor result is a real published activity');

console.log('\n— Digital Shield honesty');
const shield = await chat(sara, 'Block YouTube for 30 minutes', 'shield', { shieldState: 'Not Detected' });
const protection = shield.body.cards?.find(c => c.type === 'protection')?.data;
check(protection?.domains?.includes('youtube.com') && protection.minutes === 30 && protection.state === 'Not Detected',
  'protection card carries the browser-reported status', shield.body.reply);
check(!/\b(blocked|is now active)\b/i.test(shield.body.reply) || /not|isn'?t|until/i.test(shield.body.reply), 'reply does not claim blocking happened');

console.log('\n— Automations: create, cross-user isolation, pause, delete');
// Quiet hours (default 22:00-07:00 Amman) would correctly hold a late-evening reminder back, so the
// test first checks that, then turns quiet hours off for the delivery check.
const quiet = await call(sara, 'PUT', '/api/azm/settings', { proactive: true, quietFrom: '00:00', quietTo: '23:59', dailyLimit: 6 });
check(quiet.status === 200, 'quiet hours can be configured');
const now = new Date(Date.now() + 60_000);
const amman = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Amman', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(now);
const part = type => amman.find(p => p.type === type).value;
const day = part('weekday').toLowerCase().slice(0, 3);
const time = `${part('hour')}:${part('minute')}`;
const created = await call(sara, 'POST', '/api/azm/automations', { kind: 'reminder', text: 'Acceptance test: take a short walk', days: [day], time });
check(created.status === 200 && created.body.id, 'reminder saved after confirmation', `${day} ${time}`);
const stolen = await call(laith, 'PATCH', `/api/azm/automations/${created.body.id}`, { paused: true });
check(stolen.status === 404, "another person cannot change Sara's reminder", String(stolen.status));
const deletedByOther = await call(laith, 'DELETE', `/api/azm/automations/${created.body.id}`);
check(deletedByOther.status === 404, "another person cannot delete Sara's reminder", String(deletedByOther.status));
const invalid = await call(sara, 'POST', '/api/azm/automations', { kind: 'shell', text: 'rm -rf', days: ['mon'], time: '25:00' });
check(invalid.status === 400, 'unsupported automation kinds are refused', String(invalid.status));

console.log('\n— Quiet hours hold the reminder back');
await new Promise(resolve => setTimeout(resolve, 100_000));
const held = await call(sara, 'GET', '/api/notifications?pageSize=10');
check(!(held.body.items ?? []).some(item => item.text === 'Acceptance test: take a short walk'), 'nothing is delivered during quiet hours');
// The daily limit (default 6) is raised here: earlier test traffic today may already have reached it, which correctly holds reminders.
await call(sara, 'PUT', '/api/azm/settings', { proactive: true, quietFrom: '00:00', quietTo: '00:00', dailyLimit: 12 });

console.log('\n— The reminder triggers after quiet hours end (waits up to 2.5 minutes for the worker)');
let delivered = null;
for (let i = 0; i < 30 && !delivered; i++) {
  await new Promise(resolve => setTimeout(resolve, 5000));
  const list = await call(sara, 'GET', '/api/notifications?pageSize=10');
  delivered = list.body.items?.find(item => item.text === 'Acceptance test: take a short walk' || item.title === 'Reminder from Azm');
}
check(!!delivered, 'reminder appeared as an in-app notification', JSON.stringify(delivered));
const list = await call(sara, 'GET', '/api/notifications?pageSize=20');
check((list.body.items ?? []).filter(item => item.text === 'Acceptance test: take a short walk').length <= 1, 'it was delivered once');
const paused = await call(sara, 'PATCH', `/api/azm/automations/${created.body.id}`, { paused: true });
check(paused.status === 200 && paused.body.paused === true, 'reminder can be paused');
const removed = await call(sara, 'DELETE', `/api/azm/automations/${created.body.id}`);
await call(sara, 'PUT', '/api/azm/settings', { proactive: true, quietFrom: '22:00', quietTo: '07:00', dailyLimit: 6 });
check(removed.status === 204, 'reminder can be deleted');

console.log('\n— Memory is user-controlled');
const remembered = await call(sara, 'POST', '/api/azm/memory', { text: 'I prefer practicing in the evening' });
check(remembered.status === 200, 'memory saved after confirmation');
const forgotten = await call(sara, 'DELETE', '/api/azm/memory');
check(forgotten.status === 204 && (await call(sara, 'GET', '/api/azm/memory')).body.items.length === 0, 'forget everything clears it');

console.log('\n— Local voice round trip');
const spoken = await call(sara, 'POST', '/api/azm/speak', { text: 'What should I do next today?' });
check(spoken.status === 200 && spoken.type.startsWith('audio/wav') && spoken.body.byteLength > 10000, 'Piper produced speech', `${spoken.body.byteLength} bytes`);
if (spoken.status === 200) {
  const started = performance.now();
  const heard = await call(sara, 'POST', '/api/azm/transcribe', Buffer.from(spoken.body), 'audio/wav');
  check(heard.status === 200 && /what should i do next today/i.test(heard.body.text ?? ''), 'Whisper transcribed it',
    `${Math.round(performance.now() - started)}ms: ${heard.body.text}`);
}

console.log(`\n${failures === 0 ? 'All checks passed.' : failures + ' check(s) failed.'}`);
process.exitCode = failures ? 1 : 0;
