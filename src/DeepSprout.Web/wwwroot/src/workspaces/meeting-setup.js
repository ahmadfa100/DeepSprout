import * as u from './ui.js';
import {MEETING_PLATFORMS,meetingPlatform,meetingUrl} from './session-access.js';

const {esc} = u;
const GLYPH_PATH = {
  meet:'M3.5 7.5A2.5 2.5 0 0 1 6 5h6.5A2.5 2.5 0 0 1 15 7.5v9a2.5 2.5 0 0 1-2.5 2.5H6a2.5 2.5 0 0 1-2.5-2.5Z M15 10l5.5-3.5v11L15 14',
  zoom:'M2.5 8a3 3 0 0 1 3-3h7a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7a3 3 0 0 1-3-3Z M15.5 10.5 21 7v10l-5.5-3.5',
  teams:'M3 6.5h11v3H10v9H7v-9H3Z M18 5.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4 M15.5 12h5v4a2.5 2.5 0 0 1-5 0Z',
  link:'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'
};
export const glyph = (platform, cls = '') => `<span class="ms-glyph is-${esc(platform || 'link')}${cls ? ` ${cls}` : ''}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${GLYPH_PATH[platform] || GLYPH_PATH.link}"/></svg></span>`;

const toMin = t => { const [h, m] = String(t || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const toTime = n => { const v = Math.max(0, Math.min(23 * 60 + 59, n)); return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`; };
export const addMinutes = (time, minutes) => toTime(toMin(time) + Number(minutes || 0));
export const minutesBetween = (a, b) => toMin(b) - toMin(a);

const setup = {
  meet:['https://meet.google.com/','New meeting → Create a meeting for later'],
  zoom:[MEETING_PLATFORMS.zoom.newUrl,'Schedule a meeting, then copy its invite link'],
  teams:[MEETING_PLATFORMS.teams.newUrl,'Create a calendar meeting, then copy its join link']
};

export function meetingField({url = '', name = 'meeting'} = {}) {
  const href = meetingUrl(url);
  return `<div class="ms-field" data-ms-field>
    ${u.field(name,'Meeting Invitation Link',url,'url',false,'maxlength="2000" placeholder="https://meet.google.com/abc-defg-hij" autocomplete="off"')}
    <p class="iw-muted">Paste an existing invitation or create one below. DeepSprout saves the link and session schedule independently. Closing the provider tab leaves the saved link in place.</p>
    <div class="actions"><span data-ms-provider aria-live="polite"></span>
      <a class="text-link" data-ms-link ${href ? `href="${esc(href)}"` : 'hidden'} target="_blank" rel="noopener noreferrer">Open invitation (new tab)</a></div>
    <details><summary>Create an external meeting</summary><ul>${Object.entries(setup).map(([platform,[url,instruction]])=>`
      <li><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${MEETING_PLATFORMS[platform].name} (new tab)</a> · ${instruction}</li>`).join('')}</ul>
      <p class="iw-muted">Saving here creates no external calendar event. Manage room access, host permissions and schedule changes with the provider.</p>
    </details>
  </div>`;
}

export function mountMeetingField(field) {
  if (!field || field.dataset.mounted) return;
  field.dataset.mounted = 'true';
  const input = field.querySelector('input[type=url]'), link = field.querySelector('[data-ms-link]');
  const sync = () => {
    const href = meetingUrl(input.value);
    const provider = field.querySelector('[data-ms-provider]');
    if (provider) provider.textContent = href ? MEETING_PLATFORMS[meetingPlatform(href)].name : '';
    link.hidden = !href;
    if (href) link.href = href;
    else link.removeAttribute('href');
    input.setCustomValidity(input.value && !href ? 'Paste a Google Meet, Zoom or Microsoft Teams invitation link.' : '');
  };
  input.addEventListener('input',sync);
  sync();
}

export function guardMeeting(form, field, isOnline) {
  const guard = event => {
    const input = field?.querySelector('input[type=url]');
    if (!isOnline() || meetingUrl(input?.value)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (input) input.focus();
    const message = document.getElementById('dialog-error');
    if (message) message.textContent = 'Paste the invitation link from your meeting provider.';
  };
  form.addEventListener('submit',guard,true);
  form.closest('dialog')?.addEventListener('close',()=>form.removeEventListener('submit',guard,true),{once:true});
}
