const shell = 'cospeak-shell-v1';
const assets = [
  '/', '/static/app.js', '/static/style.css', '/static/transcript.mjs', '/static/recordings.mjs', '/static/job-history.mjs',
  '/static/mic-monitor.mjs', '/static/primary-tint.mjs', '/static/recorder-worklet.js',
  '/static/fonts/geist.woff2', '/static/cospeak-32.png', '/static/cospeak-192.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(shell).then((cache) => cache.addAll(assets)));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !assets.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(shell);
    try {
      const response = await fetch(event.request);
      if (response.ok) await cache.put(url.pathname, response.clone());
      else if (response.status >= 500) return await cache.match(url.pathname) ?? response;
      return response;
    } catch (error) {
      const cached = await cache.match(url.pathname);
      if (cached) return cached;
      throw error;
    }
  })());
});
