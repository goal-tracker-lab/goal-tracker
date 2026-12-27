// Service worker. The build fills in the file list and a version name below.
// - On install, every built file is cached, so the app opens offline after the first visit.
// - A new version waits until the next launch to take over; it never swaps code under a running app.
// - Pages: network first (so a new version is noticed), but only a good answer within a few seconds counts:
//   a slow connection, an error page or a captive-portal reply falls back to the cached copy. Everything else: cached copy.
const PAGE_WAIT_MS = 3000
const CACHE = 'goal-tracker-__VERSION__'
const FILES = __FILES__

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(['', ...FILES].map(f => new Request(new URL(f, self.registration.scope).href, { cache: 'reload' })))))
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('goal-tracker-') && k !== CACHE).map(k => caches.delete(k))))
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
  event.respondWith(caches.match(request).then(hit => hit ?? fetch(request)))
})

async function page(request) {
  const cached = () => caches.match(new URL('./', self.registration.scope).href)
  try {
    const response = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), PAGE_WAIT_MS)),
    ])
    if (response.ok) return response
  } catch { /* offline or slow: use the copy from the last visit */ }
  return (await cached()) ?? Response.error()
}
