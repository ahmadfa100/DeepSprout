// Contextual, non-blocking upgrade note. The server decides every limit; when it refuses an action because of
// the plan it adds the X-DeepSprout-Plan-Limit header (plus or growth). This script only notices that header and
// offers a quiet note next to the page's own message. While Subscriptions:EnforcementEnabled is false the server
// never sends the header, so nothing here ever appears.
(() => {
  if (window.__deepSproutPlanLimit) return;
  window.__deepSproutPlanLimit = true;
  const copy = {
    plus: { title: 'This is beyond the Free plan', text: 'DeepSprout Plus adds more room for practice, Azm and reminders. Your current progress is unaffected.', href: '/pricing?for=personal', action: 'See Plus' },
    growth: { title: 'This is beyond the Starter plan', text: 'Organization Growth adds more Initiatives, enrollments, activities and shared Azm requests. Existing work is unaffected.', href: '/pricing?for=organizations', action: 'See Growth' }
  };
  let shownAt = 0;
  const show = plan => {
    const content = copy[plan];
    if (!content || Date.now() - shownAt < 4000) return;
    shownAt = Date.now();
    document.querySelector('.plan-limit-note')?.remove();
    if (!document.getElementById('plan-limit-style')) {
      const style = document.createElement('style');
      style.id = 'plan-limit-style';
      style.textContent = `.plan-limit-note{position:fixed;z-index:2147483000;right:20px;bottom:20px;width:min(360px,calc(100vw - 32px));padding:16px 18px;border:1px solid #d7dcd5;border-radius:15px;background:#fffdfa;color:#12392d;box-shadow:0 18px 40px -24px rgb(18 57 45 / .45);font:500 14px/1.45 'DM Sans',system-ui,sans-serif;animation:plan-limit-in .25s ease both}
.plan-limit-note strong{display:block;margin-bottom:4px;font-size:15px;font-weight:800}.plan-limit-note p{margin:0;color:#43514d}
.plan-limit-note div{display:flex;gap:10px;margin-top:12px}.plan-limit-note a,.plan-limit-note button{display:inline-flex;align-items:center;min-height:36px;padding:0 13px;border-radius:9px;font:700 14px/1 'DM Sans',system-ui,sans-serif;text-decoration:none;cursor:pointer}
.plan-limit-note a{background:#12392d;color:#fff;border:1px solid transparent}.plan-limit-note button{background:transparent;color:#12392d;border:1px solid #d7dcd5}
@keyframes plan-limit-in{from{opacity:0;transform:translateY(8px)}}@media (prefers-reduced-motion:reduce){.plan-limit-note{animation:none}}`;
      document.head.append(style);
    }
    const note = document.createElement('aside');
    note.className = 'plan-limit-note';
    note.setAttribute('role', 'status');
    note.innerHTML = `<strong></strong><p></p><div><a></a><button type="button">Not now</button></div>`;
    note.querySelector('strong').textContent = content.title;
    note.querySelector('p').textContent = content.text;
    const link = note.querySelector('a');
    link.textContent = content.action;
    link.href = content.href;
    note.querySelector('button').addEventListener('click', () => note.remove());
    document.body.append(note);
  };
  const original = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await original(...args);
    const plan = response.headers.get('X-DeepSprout-Plan-Limit');
    if (plan) show(plan);
    return response;
  };
})();
