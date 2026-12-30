/* Label via service worker — PWA install + offline app shell.
   Bump CACHE_VERSION whenever the app shell changes in a way old
   clients must not keep (the HTML itself is network-first, so normal
   site updates still arrive without a version bump). */
const CACHE_VERSION = 'labelvia-v1';
const SHELL_CACHE = CACHE_VERSION + '-shell';
const RUNTIME_CACHE = CACHE_VERSION + '-runtime';
const IMAGE_CACHE = CACHE_VERSION + '-images';
const MAX_IMAGE_ENTRIES = 60;

const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.json',
  '/offline.html',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/favicon-32.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.indexOf(CACHE_VERSION) !== 0)
            .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function trimCache(cacheName, maxEntries) {
  return caches.open(cacheName).then((cache) =>
    cache.keys().then((keys) => {
      if (keys.length <= maxEntries) return undefined;
      return Promise.all(keys.slice(0, keys.length - maxEntries).map((k) => cache.delete(k)));
    })
  );
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  /* Never intercept auth / API traffic: Supabase (OTP, backend) and
     Google sign-in must always hit the network untouched. */
  if (url.hostname.endsWith('.supabase.co') || url.hostname === 'accounts.google.com') return;

  /* Page navigations: network-first so visitors always get the newest
     site; fall back to the cached shell, then the offline page. */
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && url.origin === self.location.origin) {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(() =>
          caches.match('/index.html', { ignoreSearch: true })
            .then((cached) => cached || caches.match('/offline.html'))
        )
    );
    return;
  }

  /* Same-origin static files (manifest, icons, policy pages):
     stale-while-revalidate for instant repeat loads. */
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request, { ignoreSearch: true }).then((cached) => {
        const network = fetch(request)
          .then((response) => {
            if (response && response.ok) {
              const copy = response.clone();
              caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          })
          .catch(() => cached);
        return cached || network;
      })
    );
    return;
  }

  /* Cross-origin images (product photos): cache-first, capped size,
     so repeat visits and slow connections stay fast. */
  if (request.destination === 'image') {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && (response.ok || response.type === 'opaque')) {
            const copy = response.clone();
            caches.open(IMAGE_CACHE)
              .then((cache) => cache.put(request, copy))
              .then(() => trimCache(IMAGE_CACHE, MAX_IMAGE_ENTRIES));
          }
          return response;
        });
      })
    );
  }
  /* Everything else cross-origin goes straight to the network. */
});
