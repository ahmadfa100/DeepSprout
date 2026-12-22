// Run while the app is started with Azm pointing at unreachable AI and audio services.
// Checks that DeepSprout keeps working and Azm reports itself offline honestly.
//   BASE=https://localhost:7461 node --use-system-ca tools/azm-bench/offline-check.mjs
import { base, login, call, chat } from './azm-client.mjs';

let failures = 0;
const check = (ok, label, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + String(detail).slice(0, 240) : ''}`); };
const hamza = await login('hamza.khatib@jomail.test');
const status = (await call(hamza, 'GET', '/api/azm/status')).body;
check(status.modelReady === false && status.audioReady === false, 'status reports AI and audio offline', status.message);
const reply = await chat(hamza, 'What should I do next?', 'home');
check(reply.status === 200 && reply.body.state === 'unavailable' && /can'?t reach/i.test(reply.body.reply), 'chat says the AI is offline instead of failing', `${reply.ms}ms ${reply.body.reply}`);
const context = await call(hamza, 'POST', '/api/azm/context', { page: 'home' });
check(context.status === 200 && context.body.suggestions.length > 0, 'opening Azm still shows the next step and suggestions (no model needed)', JSON.stringify(context.body.cards.map(c => c.type)));
const speak = await call(hamza, 'POST', '/api/azm/speak', { text: 'Hello' });
check(speak.status === 503, 'speech says voice is unavailable', `${speak.status} ${speak.body}`);
const transcribe = await call(hamza, 'POST', '/api/azm/transcribe', Buffer.from('RIFF0000WAVE'), 'audio/wav');
check(transcribe.status === 503, 'transcription says voice is unavailable', `${transcribe.status} ${transcribe.body}`);
for (const path of ['/index.html', '/src/pages/member/training/training.html', '/src/pages/member/explore/explore.html', '/api/recovery-plan', '/api/offline-routines', '/api/notifications?pageSize=5', '/api/azm/automations'])
  check((await call(hamza, 'GET', path)).status === 200, `${path} works`);
const automation = await call(hamza, 'POST', '/api/azm/automations', { kind: 'reminder', text: 'Offline test reminder', days: ['mon'], time: '06:00' });
check(automation.status === 200, 'confirmed actions still work without the AI (automation saved)');
await call(hamza, 'DELETE', `/api/azm/automations/${automation.body.id}`);
console.log(`\n${failures === 0 ? 'All checks passed.' : failures + ' check(s) failed.'}`);
process.exitCode = failures ? 1 : 0;
