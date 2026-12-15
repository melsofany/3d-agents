// Offline shell for the PWA.
// Bump VERSION whenever the app files change so phones pick up the new build.

const VERSION = 'layla-v80-room-materials';
const SHELL = [
  './',
  'index.html',
  'css/styles.css',
  'js/app.js',
  'js/avatar.js',
  'js/portrait.js?v=2026-12-14p10',
  'js/panorama.js?v=2026-12-16q8',
  'js/scenes.js?v=2026-12-14s2',
  'assets/scenes/office-1.jpg',
  'assets/scenes/office-2.jpg',
  'assets/scenes/office-3.jpg',
  'assets/panorama/office-360.jpg?v=2026-12-16r2',
  'assets/portrait/scene-office-clean.webp?v=2026-12-14p10',
  'assets/brand/al-khedivi-logo.jpg?v=2026-12-14p6',
  'assets/brand/alkhedivi-logo.png',
  'js/chat.js',
  'js/memory.js',
  'js/persona.js',
  'js/reactions.js',
  'js/voice.js',
  'js/openhands.js',
  'js/api.js',
  'js/audio.js',
  'js/phrases.js',
  'js/office.js',
  'js/office-details.js',
  'assets/env/desk.glb',
  'assets/env/chair.glb',
  'assets/env/lamp.glb',
  'assets/env/plant.glb',
  'assets/env/plant-small.glb',
  'assets/env/shelf.glb',
  'assets/env/books.glb',
  'assets/env/hdri/night_interior_1k.hdr',
  'assets/env/tex/4-floor.webp',
  'assets/env/tex/5-floor_nor.webp',
  'assets/env/tex/6-floor_arm.webp',
  'assets/env/tex/7-wall.webp',
  'assets/env/tex/8-wall_nor.webp',
  'assets/env/tex/9-wall_arm.webp',
  'assets/env/tex/rug.webp',
  'assets/env/tex/rug_nor.webp',
  'assets/env/tex/rug_arm.webp',
  'assets/env/tex/window.webp',
  'assets/env/tex/18-fabric.webp',
  'assets/env/tex/19-fabric_nor.webp',
  'assets/env/tex/20-fabric_arm.webp',
  'assets/env/tex/21-wood.webp',
  'assets/env/tex/22-wood_nor.webp',
  'assets/env/tex/23-wood_arm.webp',
  'assets/env/tex/2-metal.webp',
  'assets/env/tex/metal_nor.webp',
  'assets/env/tex/3-metal_arm.webp',
  'assets/audio/manifest.json',
  'manifest.webmanifest',
  'vendor/three.module.js',
  'vendor/addons/loaders/GLTFLoader.js',
  'vendor/addons/utils/BufferGeometryUtils.js',
  'vendor/addons/libs/meshopt_decoder.module.js',
  'vendor/addons/environments/RoomEnvironment.js',
  'vendor/addons/loaders/RGBELoader.js',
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

// Code (html/js/css) is network first, so a deploy lands on the next open even
// when GitHub Pages hands out a 10-minute cached copy. Heavy media (3D models,
// audio, images) stays cache first: it never changes under the same name and it
// is what makes the app feel instant and work offline.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // the /preview/ build is a separate app: never serve it from the live site's cache
  if (url.pathname.includes('/preview/')) return;

  const isCode = /\.(js|css|webmanifest)$/.test(url.pathname)
    || url.pathname.endsWith('/')
    || url.pathname.endsWith('.html');

  const store = (res) => {
    const copy = res.clone();
    caches.open(VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
    return res;
  };

  if (isCode) {
    // `cache: 'reload'` is the point: a plain fetch here can still be answered by
    // the browser's own 10-minute HTTP cache, which is how a deploy took ten
    // minutes to appear. Reload goes to the network every time.
    event.respondWith(
      fetch(req, { cache: 'reload' }).then(store).catch(() => caches.match(req))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then(store).catch(() => cached);
    })
  );
});
