// public/sw.js
// 只为 MediaPipe 的 wasm / 模型做本地缓存。
// 资源和模型现在是自托管的（public/mediapipe），不再走 CDN，
// 所以匹配规则改为同源 /mediapipe/ 路径，并升级缓存名让旧缓存失效。

const CACHE_NAME = 'mediapipe-hand-v2'
const MEDIAPIPE_PREFIX = '/mediapipe/'

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return
  const url = new URL(event.request.url)
  // 只接管同源的 MediaPipe 资源（wasm / js glue / .task 模型）
  if (url.origin !== self.location.origin || !url.pathname.startsWith(MEDIAPIPE_PREFIX)) return

  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(event.request).then(
        (cached) =>
          cached ||
          fetch(event.request).then((response) => {
            if (response && response.status === 200 && response.type === 'basic') {
              cache.put(event.request, response.clone())
            }
            return response
          })
      )
    )
  )
})
