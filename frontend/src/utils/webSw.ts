/**
 * 网页端 / iOS 主屏 PWA Service Worker 注册与缓存清理工具。
 * 原生 Capacitor App 已有 APK 本地资源与原生 CosImageCache，跳过 SW 注册避免重复缓存。
 */
import { isNativeApp } from '@/utils/native'

const SW_CACHE_PREFIX = 'furzl-'

export function registerWebServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return
  if (isNativeApp()) return
  if (!import.meta.env.PROD) return

  window.addEventListener(
    'load',
    () => {
      void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        // 静默降级：隐私浏览模式或旧内核不支持 SW 时不影响正常访问
      })
    },
    { once: true },
  )
}

export async function clearWebServiceWorkerCaches(): Promise<void> {
  if (typeof caches === 'undefined') return
  try {
    const keys = await caches.keys()
    await Promise.all(
      keys
        .filter((k) => k.startsWith(SW_CACHE_PREFIX))
        .map((k) => caches.delete(k)),
    )
  } catch {
    // ignore
  }
}

export async function getWebServiceWorkerCacheBytes(): Promise<number> {
  if (typeof caches === 'undefined') return 0
  try {
    const keys = await caches.keys()
    let total = 0
    for (const k of keys) {
      if (!k.startsWith(SW_CACHE_PREFIX)) continue
      const cache = await caches.open(k)
      const reqs = await cache.keys()
      // 仅对响应头含 Content-Length 的条目累加估算，避免遍历全量 blob 拖慢界面
      for (const req of reqs) {
        const res = await cache.match(req)
        const len = Number(res?.headers.get('content-length') || 0)
        if (Number.isFinite(len) && len > 0) total += len
      }
    }
    return total
  } catch {
    return 0
  }
}
