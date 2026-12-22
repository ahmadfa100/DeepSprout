// Live Web Push check with a real browser subscription (the person turned push on in Azm settings first).
//   node --use-system-ca tools/azm-bench/push-live.mjs prepare EMAIL MINUTES   -> test push now + a reminder MINUTES from now
//   node --use-system-ca tools/azm-bench/push-live.mjs report  EMAIL           -> devices and today's Azm notices
import { login, call } from './azm-client.mjs';

const [command, email, minutes = '3'] = process.argv.slice(2);
const person = await login(email);
if (command === 'prepare') {
  await call(person, 'PUT', '/api/azm/settings', { proactive: true, quietFrom: '22:00', quietTo: '07:00', dailyLimit: 12 });
  const at = new Date(Date.now() + Number(minutes) * 60_000);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Amman', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false })
    .formatToParts(at).map(part => [part.type, part.value]));
  const reminder = await call(person, 'POST', '/api/azm/automations',
    { kind: 'reminder', text: 'Push restart test: stretch for two minutes', days: [parts.weekday.toLowerCase().slice(0, 3)], time: `${parts.hour}:${parts.minute}` });
  const test = await call(person, 'POST', '/api/azm/push/test');
  console.log(JSON.stringify({ reminder: reminder.status, at: `${parts.hour}:${parts.minute} Amman`, id: reminder.body?.id, test: test.status }));
} else {
  const devices = (await call(person, 'GET', '/api/azm/push/devices')).body.items;
  const notices = (await call(person, 'GET', '/api/notifications?pageSize=10')).body.items.filter(item => item.context === 'Azm')
    .map(item => `${item.createdAtUtc} ${item.title}: ${item.text}`);
  console.log(JSON.stringify({ devices, notices }, null, 2));
}
