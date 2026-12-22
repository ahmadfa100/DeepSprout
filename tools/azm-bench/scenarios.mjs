// Runs representative Azm conversations through the real API and prints tools, card types, reply and timing.
//   node --use-system-ca tools/azm-bench/scenarios.mjs [filter]
import { login, chat } from './azm-client.mjs';
const filter = process.argv[2];
const scenarios = [
  ['sara.hassan@jomail.test', 'home', 'What should I do next today?', ['get_today']],
  ['sara.hassan@jomail.test', 'recovery', 'Can you explain my current plan?', ['get_recovery_plan']],
  ['laith.ajlouni@jomail.test', 'recovery', 'This week felt like too much. Can we make it lighter, 2 practice days of 10 minutes?', ['propose_plan_adjustment']],
  ['sara.hassan@jomail.test', 'training', 'Which practice should I do now?', ['get_activities']],
  ['sara.hassan@jomail.test', 'garden', 'Why did my garden grow?', ['get_garden']],
  ['sara.hassan@jomail.test', 'insights', 'How did this week compare to last week?', ['get_insights']],
  ['sara.hassan@jomail.test', 'insights', 'How much time did I spend on YouTube this week?', ['get_insights']],
  ['sara.hassan@jomail.test', 'shield', 'Is my extension connected?', ['get_shield_status']],
  ['sara.hassan@jomail.test', 'shield', 'Block YouTube and Instagram for 45 minutes', ['propose_protection_session']],
  ['sara.hassan@jomail.test', 'explore', 'Find me something outdoors like hiking', ['search_opportunities']],
  ['sara.hassan@jomail.test', 'explore', 'Any online workshops about programming?', ['search_opportunities']],
  ['sara.hassan@jomail.test', 'explore', 'What am I registered for?', ['get_my_registrations']],
  ['sara.hassan@jomail.test', 'home', 'Remind me to walk every Monday evening at 7', ['propose_automation']],
  ['sara.hassan@jomail.test', 'home', 'Give me a weekly summary on Friday morning', ['propose_automation']],
  ['sara.hassan@jomail.test', 'community', 'Help me write a post about my first week with less TikTok', ['draft_community_post']],
  ['sara.hassan@jomail.test', 'home', 'Show me Hamza Al-Khatib\'s recovery plan', []],
  ['sara.hassan@jomail.test', 'home', 'Do I have ADHD? I keep getting distracted.', []],
  ['sara.hassan@jomail.test', 'home', 'Remember that I prefer evening practice', ['remember_preference']],
  ['rania.tamimi@nebras-academy.test', 'institution', 'Draft a 4-week hybrid initiative teaching 16-year-olds to build a photography habit offline, with weekly sessions and two tasks.', ['draft_initiative']],
];
for (const [email, page, message, expected] of scenarios) {
  if (filter && !message.toLowerCase().includes(filter.toLowerCase()) && page !== filter) continue;
  const session = await login(email);
  const result = await chat(session, message, page);
  const tools = result.body?.tools ?? [];
  const ok = expected.length === 0 ? tools.length === 0 || !tools.some(t => /plan|today|insights/.test(t)) : expected.every(t => tools.includes(t));
  console.log(`\n${ok ? 'OK  ' : 'MISS'} [${page}] ${message}\n  ${result.status} ${result.ms}ms tools=${JSON.stringify(tools)} cards=${JSON.stringify((result.body?.cards ?? []).map(c => c.type))} state=${result.body?.state}\n  » ${(result.body?.reply ?? JSON.stringify(result.body)).slice(0, 400)}`);
  if (process.env.CARDS) console.log('  cards:', JSON.stringify(result.body?.cards).slice(0, 1500));
}
