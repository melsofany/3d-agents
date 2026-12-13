// Offline shell for the PWA.
// Bump VERSION whenever the app files change so phones pick up the new build.

const VERSION = 'layla-v4';
const SHELL = [
  './',
  'index.html',
  'css/styles.css',
  'js/app.js',
  'js/avatar.js',
  'js/chat.js',
  'js/memory.js',
  'js/persona.js',
  'js/reactions.js',
  'js/voice.js',
  'js/openhands.js',
  'js/api.js',
  'js/audio.js',
  'js/phrases.js',
  'assets/audio/manifest.json',
  'manifest.webmanifest',
  'vendor/three.module.js',
  'vendor/addons/loaders/GLTFLoader.js',
  'vendor/addons/utils/BufferGeometryUtils.js',
  'vendor/addons/libs/meshopt_decoder.module.js',
  'vendor/addons/environments/RoomEnvironment.js',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'assets/thumbs/agent-layla.png',
  'assets/thumbs/agent-karim.png',
  'assets/thumbs/agent-hala.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Cache first for the shell and the big 3D assets, network fallback.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isAsset = /\.(glb|png|webp|css|js|webmanifest|wav|mp3|json)$/.test(url.pathname) || url.pathname.endsWith('/');

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) {
        // refresh in the background for js/css
        if (!isAsset) return cached;
        return cached;
      }
      return fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
          return res;
        })
        .catch(() => cached);
    })
  );
});
