const CACHE_VERSION = 'finance-v1.64.0'
const APP_V = CACHE_VERSION.replace('finance-v', '')
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './mobile.css',
  './mobile/mobile-detect.js',
  './mobile/shell.js',
  './mobile/dashboard.js',
  './mobile/transactions.js',
  './mobile/analysis.js',
  './mobile/property.js',
  './app.js',
  './core.js',
  './txmatch.js',
  './source.js',
  './ui.js',
  './uikit.js',
  './icons.js',
  './templates.js',
  './wizard.js',
  './budget.js',
  './budgetGen.js', './outlook.js',
  './recurring.js',
  './dashboard.js',
  './transactions.js',
  './import.js',
  './analysis.js',
  './settings.js',
  './merge.js',
  './drive.js',
  './backupLocal.js',
  './connections.js',
  './autocat.js',
  './detect.js',
  './property.js',
  './propertyDocs.js',
  './invest.js',
  './reports.js',
  './feedback.js',
  './scrollMirror.js',
  './palette.js',
  './insights.js', './agent.js', './chat.js',
  './anomalies.js',
  './vendor/chart-4.6.3.min.js',
  './vendor/xlsx-0.20.3.min.js',
  './vendor/xlsx-js-style-1.2.0.min.js',
  './vendor/heebo-hebrew.woff2',
  './vendor/heebo-latin.woff2',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
  './icons/favicon-16.png',
  './icons/favicon.ico',
]

// GitHub Pages lets the browser keep a file for ten minutes. Without `reload`, a
// new version could fill its cache from those copies and keep the old code for good.
self.addEventListener('install', e => {
  self.skipWaiting()
  e.waitUntil(caches.open(CACHE_VERSION).then(c =>
    c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))))
})

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k)))
    )
  )
  self.clients.claim()
})

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url)

  // Google, the AI service and GitHub are not ours to answer for.
  if (url.origin !== self.location.origin || e.request.method !== 'GET') return

  // The portfolio app under /invest/ shares our origin, so it falls inside this
  // worker's scope even though it is a separate app on its own release cycle.
  // Hand it back to the network untouched: it busts its own module graph with a
  // versioned importmap, and the cache-match branch below strips query params —
  // which would serve it stale modules across one of its deploys.
  if (url.pathname.startsWith('/invest/')) return

  // The page itself and version.json: the network first, so a release is seen at once.
  if (url.pathname.endsWith('.html') || url.pathname.endsWith('version.json') || url.pathname.endsWith('/')) {
    e.respondWith(fetch(e.request).catch(async err =>
      (await caches.match(e.request, { ignoreSearch: true })) || Promise.reject(err)))
    return
  }

  const cached = () => caches.match(url.origin + url.pathname)

  // The page asks for its files by version. Right after a release it is already
  // the new page while this is still the old worker: answering from the old cache
  // would mix two versions. The old copy is only for when there is no network.
  const asked = url.searchParams.get('v')
  if (asked && asked !== APP_V) {
    e.respondWith(fetch(e.request).catch(async err => (await cached()) || Promise.reject(err)))
    return
  }
  e.respondWith(cached().then(r => r || fetch(e.request)))
})

self.addEventListener('message', e => {
  if (e.data === 'SKIP_WAITING') self.skipWaiting()
})
