const SHELL_CACHE = 'bvb-shell-v6';
const DATA_CACHE = 'bvb-data-v1';
const CDN_CACHE = 'bvb-cdn-v1';

const CORE_FILES = [
  '/', '/index.html',
  '/styles.css', '/responsive.css', '/device-layout.css',
  '/custom-tools.css?v=62', '/structure-export.css?v=3',
  '/footer-community.css', '/offline.css',
  '/catalog-fallback.js', '/billing-client.js', '/bedrock-models.js',
  '/builder.js?v=75', '/custom-tools.js?v=63',
  '/structure-saves.js?v=2', '/structure-export.js?v=2', '/structure-move.js?v=1',
  '/visitor-tracker.js', '/block-icons.js', '/offline.js',
  '/data/sample-version.json', '/data/vanilla-blocks.json',
  '/data/block-states.json', '/data/terrain_texture.json',
  '/data/structure_void.png', '/data/models/shelf_mushroom_large.geo.json',
  '/data/models/shelf_mushroom_small.geo.json',
  '/data/models/straw_bed_foot.geo.json', '/data/models/straw_bed_head.geo.json',
  '/voxel-shapes.json', '/voxel-shapes.html', '/voxel-shapes.css', '/voxel-shapes.js'
];

// Download the module-map entry points during installation. Their relative
// imports are cached as the browser requests them on the first online visit.
const CORE_REMOTE_FILES = [
  'https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.js',
  'https://cdn.jsdelivr.net/npm/three@0.180.0/examples/jsm/controls/OrbitControls.js',
  'https://cdn.jsdelivr.net/npm/three@0.180.0/examples/jsm/loaders/TGALoader.js',
  'https://esm.sh/buffer@6.0.3?bundle',
  'https://esm.sh/prismarine-nbt@2.8.0?bundle'
];

const CDN_HOSTS = new Set([
  'cdn.jsdelivr.net', 'esm.sh', 'unpkg.com',
  'minecraft.wiki', 'images.minecraft.net',
  'static.wikia.nocookie.net', 'raw.githubusercontent.com'
]);

async function store(cacheName, request, response) {
  if (!response || !response.ok || response.type === 'opaque') return;
  try {
    const cache = await caches.open(cacheName);
    await cache.put(request, response.clone());
  } catch (error) {
    // Quota pressure must never prevent the app from continuing online.
    console.warn('[BVB offline] Cache write skipped:', error);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(CORE_FILES.map(async (path) => {
      const url = new URL(path.startsWith('/') ? path.slice(1) : path, self.registration.scope);
      try {
        const response = await fetch(new Request(url.href, { cache: 'reload' }));
        if (response.ok) await cache.put(url.href, response);
      } catch {
        // One missing optional asset should not cancel the whole installation.
      }
    }));
    await Promise.all(CORE_REMOTE_FILES.map(async (url) => {
      try {
        const response = await fetch(new Request(url, { mode: 'cors', cache: 'reload' }));
        if (response.ok && response.type !== 'opaque') await cache.put(url, response);
      } catch {
        // Keep the rest of the offline shell installable if a CDN is unavailable.
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, DATA_CACHE, CDN_CACHE]);
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('bvb-') && !keep.has(name))
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;
  const isCustomData = sameOrigin &&
    (url.pathname === '/api/custom-blocks' || url.pathname === '/api/custom-block-texture');

  if (!sameOrigin && !CDN_HOSTS.has(url.hostname)) return;
  // Do not cache account, billing, visitor, or other dynamic API responses.
  // Only the explicit private custom-block endpoints are stored for offline use.
  if (sameOrigin && url.pathname.startsWith('/api/') && !isCustomData) return;

  event.respondWith((async () => {
    if (isCustomData) {
      try {
        const response = await fetch(request);
        await store(DATA_CACHE, request, response);
        return response;
      } catch {
        const cached = await caches.match(request);
        if (cached) return cached;
        return new Response(JSON.stringify({ error: 'This item is not cached on this device yet.' }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        });
      }
    }

    if (request.mode === 'navigate') {
      try {
        const response = await fetch(request);
        if (response.ok) await store(SHELL_CACHE, new URL('./', self.registration.scope).href, response.clone());
        return response;
      } catch {
        const cached = await caches.match(request) ||
          await caches.match(new URL('index.html', self.registration.scope).href) ||
          await caches.match(new URL('./', self.registration.scope).href);
        if (cached) return cached;
        return new Response('Bedrock Voxel Builder is not available offline yet. Open it once while connected to the internet.', {
          status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    }

    const cacheName = sameOrigin ? SHELL_CACHE : CDN_CACHE;
    const cached = await caches.match(request);
    if (cached) {
      // Refresh static resources in the background when the network is available.
      event.waitUntil(fetch(request).then((response) => store(cacheName, request, response)).catch(() => {}));
      return cached;
    }

    try {
      const response = await fetch(request);
      await store(cacheName, request, response);
      return response;
    } catch {
      return new Response('', { status: 503, statusText: 'Offline asset not cached' });
    }
  })());
});