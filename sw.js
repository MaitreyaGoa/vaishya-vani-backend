// Shows phone alerts, and keeps the last copy of the page so the site opens even on a weak connection.
const CACHE = 'vvp-1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.endsWith('admin.html')) return;
  // Always try the network first, so nobody is stuck on an old version
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok && !u.search.includes('invite')) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return r;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
});
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data.json(); } catch (x) { /* empty alert */ }
  e.waitUntil(self.registration.showNotification(d.title || 'Vaishya Vani Parivar', { body: d.body || '', icon: 'icon-192.png', badge: 'icon-192.png', data: /^#\//.test(d.link || '') ? d.link : '#/today', tag: d.link || 'vvp' }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close(); const url = new URL('./' + e.notification.data, self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((l) => { const w = l.find((c) => !c.url.includes('admin.html')); return w ? w.focus().then((f) => f.navigate(url)) : self.clients.openWindow(url); }));
});
