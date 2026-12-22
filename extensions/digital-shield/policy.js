export const VERSION = '0.2.0';
export const POLICY = 'active-domain-1';
// Exact DeepSprout origins. https://localhost:7443 is the DeepSprout.Web launch profile; the two
// loopback 8897 origins remain for the existing native integration suite. Keep bridge.js in sync.
export const ORIGINS = ['https://localhost:7443', 'http://127.0.0.1:8897', 'http://localhost:8897'];
export const APP_ORIGIN = ORIGINS[0];
export const SITES = ['instagram.com', 'youtube.com', 'tiktok.com', 'facebook.com', 'x.com', 'reddit.com', 'snapchat.com', 'netflix.com', 'twitch.tv', 'pinterest.com'];
export const isPerson = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,119}$/.test(value) && value !== 'preview';
export function appURL(value) {
  try {
    const u = new URL(value);
    const memberPage = u.pathname.startsWith('/member/') || u.pathname.startsWith('/src/pages/member/');
    return ORIGINS.includes(u.origin) && memberPage && !u.username && !u.password;
  } catch { return false; }
}
export function domains(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > SITES.length) throw new Error('Choose at least one supported domain.');
  const result = [...new Set(value.map(v => typeof v === 'string' ? v.toLowerCase().replace(/\.$/, '').replace(/^www\./, '') : ''))];
  if (result.some(v => !SITES.includes(v))) throw new Error('Unsupported domain. Choose from the apps listed in Digital Shield.');
  return result.sort();
}
export function siteOf(value) {
  try { const u = new URL(value); if (!['http:', 'https:'].includes(u.protocol)) return null; return SITES.find(s => u.hostname === s || u.hostname.endsWith('.' + s)) || null; } catch { return null; }
}
export function envelope(m) {
  return !!m && Object.getPrototypeOf(m) === Object.prototype && m.protocol === 1 && typeof m.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(m.id) && typeof m.command === 'string' && JSON.stringify(m).length <= 12000;
}
