import {workspaceRequest} from '../workspaces/workspace-api.js';
import {esc} from '../workspaces/ui.js';

const root = '/api/notifications';
const request = (path = '', payload) => workspaceRequest(root+path,payload);
export const unreadCount = () => request('/unread').then(reply=>reply.unread);

const date = value => new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Amman',dateStyle:'medium',timeStyle:'short'}).format(new Date(value));
const button = (label,action,id = '') => `<button type="button" class="button quiet small" data-notice="${action}" data-id="${esc(id)}">${esc(label)}</button>`;
const safeLink = value => /^\/(?:workspaces(?:\.html)?|member\/explore|src\/pages\/member\/explore\/explore\.html)\?/.test(value || '');

export function mountNotifications(host,{pageSize = 20,onUnread = ()=>{},empty = '<p>No in-app updates yet.</p>'} = {}) {
  let page = 1, data, detail, loading = false;
  const heading = '<strong>In-app updates</strong>';

  function show() {
    if (!data) return;
    const items = data.items.map(item=>`<li class="notice-row ${item.status === 'Ready' ? 'is-unread' : ''}">
      <div><time datetime="${esc(item.createdAtUtc)}">${esc(date(item.createdAtUtc))}</time> · ${esc(item.context)}</div>
      <strong>${esc(item.title)}</strong><p>${esc(item.text)}</p><div class="actions">
      ${button('Open update','detail',item.id)}${item.status === 'Ready' ? button('Mark as read','read',item.id) : '<small>Read</small>'}</div>
      ${detail?.notification.id === item.id ? `<div class="member-popover-link">${safeLink(detail.link) ?
        `<a href="${root}/${esc(item.id)}/open">Open related record</a>` : '<p>The related record is unavailable.</p>'}</div>` : ''}</li>`).join('');
    host.innerHTML = `${heading}<p>${data.unread} unread</p><p data-notice-error class="form-error" role="alert" hidden></p>
      ${data.unread ? button('Mark all as read','all') : ''}
      ${items ? `<ul>${items}</ul>` : empty}
      <div class="actions">${page > 1 ? button('Newer updates','newer') : ''}${data.hasMore ? button('Older updates','older') : ''}</div>`;
    onUnread(data.unread);
  }

  function failed(error) {
    if (error.status === 401 || error.status === 403) {
      data = null;
      detail = null;
      host.innerHTML = `${heading}<p data-notice-error class="form-error" role="alert"></p>${button('Retry','refresh')}`;
      onUnread(0);
    }
    const message = host.querySelector('[data-notice-error]');
    message.textContent = error.message || 'Notifications are unavailable. Try again.';
    message.hidden = false;
    host.querySelector('[data-notice-loading]')?.remove();
    host.querySelector('[data-notice="refresh"]')?.removeAttribute('hidden');
  }

  async function load(next = page, opened = detail) {
    data = await request('?'+new URLSearchParams({page:next,pageSize}));
    page = next;
    detail = opened;
    show();
  }

  async function run(operation,focus) {
    if (loading) return;
    loading = true;
    host.setAttribute('aria-busy','true');
    try { await operation(); }
    catch (error) { failed(error); }
    finally {
      loading = false;
      host.removeAttribute('aria-busy');
      if (focus) {
        const replacement = host.querySelector(`[data-notice="${focus.dataset.notice}"][data-id="${CSS.escape(focus.dataset.id)}"]`);
        if (replacement) replacement.focus();
        else if (!focus.isConnected) host.focus();
      }
    }
  }

  host.innerHTML = `${heading}<p data-notice-loading role="status">Loading notifications…</p><p data-notice-error class="form-error" role="alert" hidden></p>${button('Retry','refresh')}`;
  host.querySelector('[data-notice="refresh"]').hidden = true;
  host.tabIndex = -1;
  host.addEventListener('click',event=>{
    const target = event.target.closest('button[data-notice]');
    if (!target || !host.contains(target)) return;
    const {notice,id} = target.dataset;
    return run(async()=>{
      if (notice === 'detail') {
        const opened = await request('/'+id);
        if (opened.notification.status === 'Ready') await request('/'+id+'/read',{});
        return load(page,opened);
      }
      if (notice === 'read') await request('/'+id+'/read',{});
      if (notice === 'all') await request('/read-all',{});
      if (notice === 'older' || notice === 'newer') {
        return load(page+(notice === 'older' ? 1 : -1),null);
      }
      await load();
    },target);
  });
  const refresh = () => run(load);
  refresh();
  return {refresh};
}
