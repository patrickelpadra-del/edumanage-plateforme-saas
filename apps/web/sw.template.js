// Coquille de l'application disponible hors connexion. L'API n'est jamais mise en cache ici :
// les données consultées sont gérées par l'application, par utilisateur, et effacées à la déconnexion.
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = `edumanage-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('edumanage-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api')) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match('/index.html')));
    return;
  }
  event.respondWith(caches.match(event.request).then((hit) => hit || fetch(event.request)));
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data.json(); } catch { /* message sans contenu lisible */ }
  event.waitUntil(self.registration.showNotification(data.title || 'EduManage', { body: data.body || '', icon: '/icon-192.png', badge: '/icon-192.png', data: { link: data.link || '/' } }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data.link, location.origin);
  if (target.origin !== location.origin) return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((list) => {
      const open = list[0];
      return open ? open.navigate(target.href).then((c) => c && c.focus()) : self.clients.openWindow(target.href);
    }),
  );
});
