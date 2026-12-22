/**
 * Which Initiative an Institution page shows. Order: the one named in the URL,
 * the one the Representative last worked in (kept per Institution for this
 * browser tab), the running one, an upcoming one, then the most recent.
 * The API list is newest first, so taking its first item shows an Initiative
 * that has not started yet while the running ones sit lower in the list.
 */
const OPEN = ['Published', 'RegistrationClosed'];
const remembered = institutionId => {
  try { return sessionStorage.getItem('deepsprout.initiative.'+institutionId) || ''; } catch { return ''; }
};
export const rememberInitiative = (institutionId, id) => {
  try { sessionStorage.setItem('deepsprout.initiative.'+institutionId, id); } catch { /* the choice then lasts for this page only */ }
};
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };

/** running = open Initiative inside its start and end dates; upcoming = open and not started; otherwise past or not live. */
export function initiativePhase(item, today = todayIso()) {
  if (!OPEN.includes(item.status)) return item.status === 'Completed' ? 'completed' : 'other';
  if (item.start && item.start > today) return 'upcoming';
  if (item.end && item.end < today) return 'ended';
  return 'running';
}

/** Returns {chosen, missing}: `missing` is true when the URL names an Initiative this list does not hold. */
export function chooseInitiative(list, route, institutionId) {
  const named = route.query.get('initiative');
  if (named) {
    const chosen = list.find(item => item.id === named) || null;
    if (chosen) rememberInitiative(institutionId, chosen.id);
    return {chosen, missing:!chosen};
  }
  const last = list.find(item => item.id === remembered(institutionId));
  const rank = {running:0, upcoming:1, ended:2, completed:2, other:3};
  const best = [...list].sort((a, b) => rank[initiativePhase(a)] - rank[initiativePhase(b)])[0] || null;
  const chosen = last || best;
  if (chosen) rememberInitiative(institutionId, chosen.id);
  return {chosen, missing:false};
}
