// Service worker. The build fills in the file list and a version name below.
// - On install, every built file is cached, so the app opens offline after the first visit.
// - A new version waits until the app closes or the user chooses to update.
// - Pages: network first (so a new version is noticed), but only a good answer within a few seconds counts:
//   a slow connection, an error page or a captive-portal reply falls back to the cached copy. Everything else: cached copy.
const PAGE_WAIT_MS = 3000
const CACHE_PREFIX = 'goal-tracker-'
const CACHE = CACHE_PREFIX + '__VERSION__'
const FILES = __FILES__

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(['', ...FILES].map(f => new Request(new URL(f, self.registration.scope).href, { cache: 'reload' })))))
})

self.addEventListener('message', event => {
  if (event.data === 'apply-update') event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      // Keep the preceding build's hashed assets available to any tab that is still running it.
      .then(keys => keys.filter(k => k.startsWith(CACHE_PREFIX) && k !== CACHE).slice(0, -1))
      .then(older => Promise.all(older.map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return
  if (request.mode === 'navigate') {
    event.respondWith(page(request))
    return
  }
  event.respondWith(asset(request))
})

async function page(request) {
  const cache = await caches.open(CACHE)
  let timer
  try {
    const response = await Promise.race([
      fetch(request, { cache: 'no-cache' }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('slow')), PAGE_WAIT_MS) }),
    ])
    if (response.ok) return response
  } catch { /* offline or slow: use the installed build */ }
  finally { clearTimeout(timer) }
  return (await cache.match(new URL('./', self.registration.scope).href)) ?? Response.error()
}

async function asset(request) {
  const cache = await caches.open(CACHE)
  const hit = await cache.match(request)
  if (hit) return hit
  if (request.url.startsWith(new URL('assets/', self.registration.scope).href)) {
    const previous = (await caches.keys()).find(k => k.startsWith(CACHE_PREFIX) && k !== CACHE)
    const older = previous && await caches.match(request, { cacheName: previous })
    if (older) return older
  }
  return fetch(request)
}
