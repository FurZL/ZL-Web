/**
 * 私有相册图片单次会话内存缓存（绝不落盘，安全边界零妥协）：
 * - 针对 `/api/v1/profile/media/{image_id}/{variant}?ticket=...` 动态短期票据 URL，
 *   剥离短期 ticket 后按 `(ownerScope, image_id, variant)` 做有界内存 LRU 缓存（上限 40 张）；
 * - 个人空间、主页编辑器与公开主页预览反复切换时 0ms 秒出，避免重复走后端代理拉取 COS；
 * - 退出登录、401 失效、清除缓存或页面关闭（pagehide）时立即 revokeObjectURL 彻底销毁内存。
 */
import { ref, watch, type Ref } from 'vue'

const MAX_ENTRIES = 40
const PRIVATE_MEDIA_RE = /\/profile\/media\/([0-9a-fA-F-]{36})\/(thumb|original)(?:\?|$)/

interface MemEntry {
  objectUrl: string
  bytes: number
}

const cache = new Map<string, MemEntry>()
const inflight = new Map<string, Promise<string | null>>()
let activeOwnerScope = 'anon'
let pagehideHooked = false

export function setPrivateMediaCacheOwner(userId: string | null): void {
  const next = userId || 'anon'
  if (next !== activeOwnerScope) {
    clearPrivateMediaCache()
    activeOwnerScope = next
  }
}

/** 从动态票据 URL 中提取稳定的内存缓存键；非私有媒体链接返回 null。 */
export function extractPrivateMediaKey(rawUrl: string | null | undefined, ownerScope = activeOwnerScope): string | null {
  if (!rawUrl) return null
  const match = rawUrl.match(PRIVATE_MEDIA_RE)
  if (!match) return null
  return `${ownerScope}:${match[1].toLowerCase()}:${match[2]}`
}

function ensurePagehideCleanup(): void {
  if (pagehideHooked || typeof window === 'undefined') return
  pagehideHooked = true
  window.addEventListener('pagehide', () => {
    clearPrivateMediaCache()
  })
}

function touchLRU(key: string, entry: MemEntry): void {
  cache.delete(key)
  cache.set(key, entry)
}

function putLRU(key: string, entry: MemEntry): void {
  const existing = cache.get(key)
  if (existing) {
    try {
      URL.revokeObjectURL(existing.objectUrl)
    } catch {
      // ignore
    }
    cache.delete(key)
  }
  cache.set(key, entry)
  while (cache.size > MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value as string | undefined
    if (!oldestKey) break
    const oldest = cache.get(oldestKey)
    cache.delete(oldestKey)
    if (oldest) {
      try {
        URL.revokeObjectURL(oldest.objectUrl)
      } catch {
        // ignore
      }
    }
  }
}

/** 立即销毁全部内存中的私有图片 ObjectURL。 */
export function clearPrivateMediaCache(): void {
  for (const entry of cache.values()) {
    try {
      URL.revokeObjectURL(entry.objectUrl)
    } catch {
      // ignore
    }
  }
  cache.clear()
  inflight.clear()
}

export function getPrivateMediaCacheBytes(): number {
  let total = 0
  for (const entry of cache.values()) total += entry.bytes
  return total
}

/** 若命中内存缓存则同步返回 blob: URL，否则返回 null。 */
export function peekPrivateMediaUrl(rawUrl: string | null | undefined): string | null {
  const key = extractPrivateMediaKey(rawUrl)
  if (!key) return null
  const hit = cache.get(key)
  if (!hit) return null
  touchLRU(key, hit)
  return hit.objectUrl
}

/** 异步拉取并缓存私有图片为内存 blob: URL；失败时回退原 URL。 */
export async function resolvePrivateMediaUrl(rawUrl: string): Promise<string> {
  const key = extractPrivateMediaKey(rawUrl)
  if (!key || typeof fetch !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return rawUrl
  }
  ensurePagehideCleanup()

  const hit = cache.get(key)
  if (hit) {
    touchLRU(key, hit)
    return hit.objectUrl
  }

  const pending = inflight.get(key)
  if (pending) {
    const resolved = await pending
    return resolved ?? rawUrl
  }

  const task = (async (): Promise<string | null> => {
    try {
      const res = await fetch(rawUrl, { credentials: 'omit', cache: 'no-store' })
      if (!res.ok) return null
      const ct = (res.headers.get('content-type') || '').toLowerCase()
      if (!ct.startsWith('image/')) return null
      const blob = await res.blob()
      if (!blob.size || blob.size > 10 * 1024 * 1024) return null
      // 防止异步拉取期间用户已登出或切换账号
      if (!key.startsWith(`${activeOwnerScope}:`)) return null
      const objectUrl = URL.createObjectURL(blob)
      putLRU(key, { objectUrl, bytes: blob.size })
      return objectUrl
    } catch {
      return null
    } finally {
      inflight.delete(key)
    }
  })()

  inflight.set(key, task)
  const resolved = await task
  return resolved ?? rawUrl
}

/** Vue 响应式封装：公开图原样透传，私有图自动复用单次会话内存缓存。 */
export function useCachedMediaUrl(source: () => string | null | undefined): Ref<string | null> {
  const resolved = ref<string | null>(null)
  let seq = 0

  watch(
    source,
    (next) => {
      seq += 1
      const currentSeq = seq
      if (!next) {
        resolved.value = null
        return
      }
      if (!extractPrivateMediaKey(next)) {
        resolved.value = next
        return
      }
      const syncHit = peekPrivateMediaUrl(next)
      if (syncHit) {
        resolved.value = syncHit
        return
      }
      // 未命中时异步获取并写入内存缓存（完成后直接切换为 blob: URL）
      void resolvePrivateMediaUrl(next).then((url) => {
        if (currentSeq === seq) {
          resolved.value = url
        }
      })
    },
    { immediate: true },
  )

  return resolved
}
