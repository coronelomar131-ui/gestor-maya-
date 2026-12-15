// Service worker de la app Maya Check (/checar.html). Lo pide Android para ofrecer "Instalar".
// Siempre busca la versión nueva primero (red) y solo si no hay internet usa la copia guardada de la pantalla y los
// íconos, para que la app abra y diga que no hay conexión. Nunca guarda nada de /api: los registros van siempre al servidor.
const CACHE = 'maya-check-v1';
const ARCHIVOS = ['/checar.html', '/checar.webmanifest', '/mc-icono-192.png', '/mc-icono-512.png', '/maya-logo.jpg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(l => Promise.all(l.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/') || !ARCHIVOS.includes(u.pathname)) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copia = r.clone(); caches.open(CACHE).then(c => c.put(u.pathname, copia)); }
    return r;
  }).catch(() => caches.match(u.pathname)));
});
