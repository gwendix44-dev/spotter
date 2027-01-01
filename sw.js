// Réseau d'abord, copie locale si la connexion manque : l'appli s'ouvre même hors ligne
// avec les derniers mouvements chargés.
const CACHE = 'spotter-26';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const key = url.origin + url.pathname;
  // no-cache : toujours vérifier auprès du site (304 si rien n'a changé), pour ne jamais garder une vieille version.
  e.respondWith(fetch(e.request.url, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(key, copy)); }
    return r;
  }).catch(() => caches.match(key).then(r => r || Response.error())));
});

// Notifications envoyées par le robot d'alertes.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: 'Spotter', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Spotter', {
    body: d.body || '', icon: 'icon-192.png', badge: 'icon-192.png', tag: d.reg || 'spotter', renotify: true,
    data: { url: './' + (d.reg ? '?avion=' + encodeURIComponent(d.reg) : '') },
  }));
});
// Toucher la notification ouvre l'appli sur la fiche de l'avion.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if (c.url.startsWith(self.registration.scope) && 'focus' in c) { c.navigate(url); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
