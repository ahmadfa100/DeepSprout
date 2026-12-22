/* DeepSprout Web Push service worker.
   It only shows notifications and opens DeepSprout when one is tapped. It has no fetch handler and caches nothing.
   The payload holds a generic sentence and a same-site link; the server authorizes that link again when it opens. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const title = typeof data.title === 'string' ? data.title.slice(0, 60) : 'DeepSprout';
  const body = typeof data.body === 'string' ? data.body.slice(0, 160) : 'You have a new update.';
  const url = typeof data.url === 'string' && data.url.startsWith('/') && !data.url.startsWith('//') ? data.url : '/';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag: typeof data.tag === 'string' ? data.tag.slice(0, 64) : 'deepsprout',
    icon: '/assets/azm/azm-awake.png',
    badge: '/assets/azm/azm-awake.png',
    data: { url }
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((client) => new URL(client.url).origin === self.location.origin && 'navigate' in client);
    if (open) {
      try {
        await open.focus();
        if (await open.navigate(target.href)) return;
      } catch { /* a page this worker does not control cannot be navigated: open a new window instead */ }
    }
    await self.clients.openWindow(target.href);
  })());
});
