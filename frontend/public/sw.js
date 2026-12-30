/**
 * 啫喱小站 Web / iOS PWA 轻量 Service Worker（严格白名单缓存）：
 * - 缓存站点外壳（index.html 网络优先离线兜底）、Vite 带 hash 资源（/assets/*）、
 *   本地子集字体（/fonts/*）、静态图标与公开 COS 图库图片（上限 120 张）；
 * - 严格禁止拦截 /api/、api.furzl.cn、/downloads/*.apk、/private/ 与一切非 GET 请求，
 *   所有鉴权与私有数据均由前端 offlineCache + IndexedDB 按用户隔离管理。
 */
const SHELL_CACHE = 'furzl-shell-v1'
const PUBLIC_IMG_CACHE = 'furzl-public-img-v1'
const ALLOWED_CACHES = new Set([SHELL_CACHE, PUBLIC_IMG_CACHE])
const MAX_PUBLIC_IMAGES = 120
const PUBLIC_COS_HOST = 'cos.ap-zl.furzl.cn'

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/site.webmanifest',
  '/logo-m-96.png',
  '/fonts/loader.js',
  '/fonts/fonts.css?v=20261214',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => (ALLOWED_CACHES.has(key) ? undefined : caches.delete(key))),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

function isStaticShellPath(pathname) {
  if (pathname.startsWith('/assets/') || pathname.startsWith('/fonts/') || pathname.startsWith('/oauth/')) {
    return true
  }
  return (
    pathname === '/favicon.ico' ||
    pathname === '/favicon-32x32.png' ||
    pathname === '/favicon.png' ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/icon-192.png' ||
    pathname === '/icon-512.png' ||
    pathname === '/logo-m.png' ||
    pathname === '/logo-m-96.png' ||
    pathname === '/site.webmanifest'
  )
}

async function trimCache(cacheName, maxItems) {
  try {
    const cache = await caches.open(cacheName)
    const keys = await cache.keys()
    if (keys.length <= maxItems) return
    const excess = keys.slice(0, keys.length - maxItems)
    await Promise.all(excess.map((req) => cache.delete(req)))
  } catch {
    // ignore trim failure
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return

  let url
  try {
    url = new URL(req.url)
  } catch {
    return
  }

  // 严格放行非 HTTP(S)、API 域、/api/ 路径、下载安装包与一切私有路径
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return
  if (url.hostname.startsWith('api.')) return
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/downloads/')) return
  if (url.pathname.includes('/private/')) return

  // 1. 同源 SPA 页面导航：网络优先，断网回退缓存外壳，保障 iOS 主屏 PWA 离线查看课表
  if (req.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone()
            void caches.open(SHELL_CACHE).then((c) => c.put('/index.html', copy))
          }
          return res
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE)
          return (await cache.match('/index.html')) || (await cache.match('/')) || Response.error()
        }),
    )
    return
  }

  // 2. 同源静态构建产物、字体与图标：缓存优先
  if (url.origin === self.location.origin && isStaticShellPath(url.pathname)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const hit = await cache.match(req)
        if (hit) return hit
        const res = await fetch(req)
        if (res && res.ok) {
          void cache.put(req, res.clone())
        }
        return res
      }),
    )
    return
  }

  // 3. 公开 COS 图片（仅 /public/ 前缀）：缓存优先 + 120 条有界淘汰
  if (url.hostname === PUBLIC_COS_HOST && url.pathname.startsWith('/public/')) {
    event.respondWith(
      caches.open(PUBLIC_IMG_CACHE).then(async (cache) => {
        const hit = await cache.match(req)
        if (hit) return hit
        const res = await fetch(req)
        if (res && (res.ok || res.type === 'opaque')) {
          void cache.put(req, res.clone()).then(() => trimCache(PUBLIC_IMG_CACHE, MAX_PUBLIC_IMAGES))
        }
        return res
      }),
    )
  }
})
