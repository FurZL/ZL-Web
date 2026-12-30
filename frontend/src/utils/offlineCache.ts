/**
 * 全站离线优先缓存与网络状态中心：
 * - 统一缓存安全只读 GET 接口响应（按公共 / 当前用户隔离，登出即清理用户缓存）；
 * - 持久化非敏感用户基础快照，支持飞行模式冷启动进入已登录离线态查看课表与已缓存页面；
 * - 联网恢复后自动切换回在线状态并触发后台同步。
 */
import { computed, ref } from 'vue'
import type { User } from '@/types'
import {
  clearNativeImageCache,
  getNativeImageCacheBytes,
  getStoredValue,
  removeStoredValue,
  setStoredValue,
} from '@/utils/native'
import { clearCachedCatalogs, estimateCatalogCacheBytes } from '@/utils/catalogCache'
import {
  clearPrivateMediaCache,
  getPrivateMediaCacheBytes,
  setPrivateMediaCacheOwner,
} from '@/utils/privateMediaCache'
import { clearWebServiceWorkerCaches, getWebServiceWorkerCacheBytes } from '@/utils/webSw'

const CACHE_PREFIX = 'furzl_api_cache_v1:'
const USER_KEY = 'furzl_offline_user_v1'
const MAX_CACHE_ENTRIES = 64
const MAX_ENTRY_BYTES = 512 * 1024

interface CacheEnvelope<T = unknown> {
  savedAt: number
  data: T
}

const isOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true)
const isOfflineSession = ref(false)
const servedFromCache = ref(false)
let activeUserId: string | null = null

export const isEffectivelyOffline = computed(() => !isOnline.value || isOfflineSession.value)

export function useOfflineState() {
  return {
    isOnline,
    isOfflineSession,
    servedFromCache,
    isEffectivelyOffline,
  }
}

export function setOfflineCacheUserId(userId: string | null): void {
  activeUserId = userId || null
  setPrivateMediaCacheOwner(activeUserId)
}

export function getOfflineCacheUserId(): string | null {
  return activeUserId
}

export function setOfflineSession(offline: boolean): void {
  isOfflineSession.value = offline
  if (offline) {
    servedFromCache.value = true
  }
}

export function markOnline(): void {
  isOnline.value = true
  if (!isOfflineSession.value) {
    servedFromCache.value = false
  }
}

export function markOfflineFallback(): void {
  servedFromCache.value = true
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    isOnline.value = false
  }
}

export function setBrowserOnlineFlag(online: boolean): void {
  isOnline.value = online
  if (!online) {
    servedFromCache.value = true
  }
}

/** 判断某个 GET 接口是否允许离线缓存（排除鉴权挑战、一次性票据与必须实时验签的接口）。 */
export function isCacheableGet(url: string): boolean {
  const path = url.split('?')[0] || ''
  if (!path) return false
  const blockedPrefixes = [
    '/auth/refresh',
    '/auth/passkeys',
    '/auth/check-username',
    '/auth/oauth',
    '/captcha',
    '/images/upload',
    '/admin/audit/verify',
    '/educlient/preselection/',
    '/admin/preselection/',
    '/app/release',
  ]
  if (blockedPrefixes.some((p) => path.startsWith(p))) return false
  if (path.endsWith('/url')) return false
  return true
}

/**
 * 对低频变动的公开只读元数据启用短时新鲜本地直出（毫秒），减少切页与冷启动重复在线拉取；
 * App 模式 5 分钟，Web 网页端 2 分钟；写操作成功后由 invalidateApiCacheForMutation 自动失效。
 * 严格排除选课预排、课表、活动、图库、个人与管理接口，返回 0 表示始终在线拉取（断网再回退缓存）。
 */
export function getFreshCacheTtlMs(url: string, appMode = false): number {
  const path = (url.split('?')[0] || '').replace(/\/+$/, '') || '/'
  if (
    path === '/site/public-config' ||
    path === '/site/footer' ||
    path === '/site/legal' ||
    path === '/club/intro' ||
    path === '/club/stats'
  ) {
    return appMode ? 5 * 60 * 1000 : 2 * 60 * 1000
  }
  if (appMode && path === '/profile/members') {
    return 5 * 60 * 1000
  }
  return 0
}

/** 兼容旧调用名称（等价于 getFreshCacheTtlMs(url, true)）。 */
export function getAppFreshCacheTtlMs(url: string): number {
  return getFreshCacheTtlMs(url, true)
}

/** 清除匹配接口前缀的本地缓存（用于显式强制刷新或写操作后的即时失效）。 */
export function invalidateApiCachePrefix(urlPrefix: string): void {
  try {
    const toRemove: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (!k || !k.startsWith(CACHE_PREFIX)) continue
      const rest = k.slice(CACHE_PREFIX.length)
      const pathIdx = rest.indexOf(':/')
      const path = pathIdx >= 0 ? rest.slice(pathIdx + 1) : ''
      if (path.startsWith(urlPrefix)) {
        toRemove.push(k)
      }
    }
    for (const k of toRemove) {
      localStorage.removeItem(k)
    }
  } catch {
    // ignore
  }
}

/** 写操作成功后自动失效相关公开元数据的新鲜缓存，确保修改立即可见。 */
export function invalidateApiCacheForMutation(url: string): void {
  const path = url.split('?')[0] || ''
  if (path.startsWith('/admin/settings') || path.startsWith('/site/')) {
    invalidateApiCachePrefix('/site/')
  }
  if (path.startsWith('/club/')) {
    invalidateApiCachePrefix('/club/')
  }
  if (path.startsWith('/profile/') || path.startsWith('/admin/users')) {
    invalidateApiCachePrefix('/profile/members')
    invalidateApiCachePrefix('/club/stats')
  }
  if (path.startsWith('/events/') || path.startsWith('/admin/events') || path.startsWith('/images') || path.startsWith('/admin/images')) {
    invalidateApiCachePrefix('/club/stats')
  }
}

function stableParamsKey(params: unknown): string {
  if (!params || typeof params !== 'object') return ''
  const entries = Object.entries(params as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .sort(([a], [b]) => a.localeCompare(b))
  if (!entries.length) return ''
  try {
    return JSON.stringify(entries)
  } catch {
    return ''
  }
}

function buildCacheKey(url: string, params?: unknown): string {
  const isPublicEndpoint =
    url.startsWith('/site/') ||
    url.startsWith('/club/') ||
    url === '/profile/members' ||
    url.startsWith('/announcements') ||
    url.startsWith('/pages/') ||
    url.startsWith('/images') ||
    url.startsWith('/gallery') ||
    url.startsWith('/events')
  const scope = activeUserId && !isPublicEndpoint ? `u:${activeUserId}` : 'pub'
  const pq = stableParamsKey(params)
  return `${CACHE_PREFIX}${scope}:${url}${pq ? `?${pq}` : ''}`
}

function evictOldestCacheEntries(targetCount = 10): void {
  try {
    const items: Array<{ key: string; savedAt: number }> = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (!k || !k.startsWith(CACHE_PREFIX)) continue
      try {
        const parsed = JSON.parse(localStorage.getItem(k) || '') as Partial<CacheEnvelope>
        items.push({ key: k, savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0 })
      } catch {
        items.push({ key: k, savedAt: 0 })
      }
    }
    items.sort((a, b) => a.savedAt - b.savedAt)
    for (const item of items.slice(0, targetCount)) {
      localStorage.removeItem(item.key)
    }
  } catch {
    // ignore storage errors
  }
}

export function writeApiCache<T>(url: string, params: unknown, data: T): void {
  if (!isCacheableGet(url)) return
  try {
    const payload = JSON.stringify({ savedAt: Date.now(), data } satisfies CacheEnvelope<T>)
    if (payload.length > MAX_ENTRY_BYTES) return
    const key = buildCacheKey(url, params)

    let count = 0
    for (let i = 0; i < localStorage.length; i += 1) {
      if (localStorage.key(i)?.startsWith(CACHE_PREFIX)) count += 1
    }
    if (count >= MAX_CACHE_ENTRIES && !localStorage.getItem(key)) {
      evictOldestCacheEntries(Math.max(8, count - MAX_CACHE_ENTRIES + 8))
    }

    try {
      localStorage.setItem(key, payload)
    } catch {
      evictOldestCacheEntries(16)
      try {
        localStorage.setItem(key, payload)
      } catch {
        // ignore quota exceeded
      }
    }
  } catch {
    // ignore serialize error
  }
}

export function readApiCache<T>(url: string, params?: unknown): CacheEnvelope<T> | null {
  if (!isCacheableGet(url)) return null
  try {
    const key = buildCacheKey(url, params)
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CacheEnvelope<T>>
    if (typeof parsed.savedAt === 'number' && 'data' in parsed) {
      return { savedAt: parsed.savedAt, data: parsed.data as T }
    }
  } catch {
    // ignore corrupted cache
  }
  return null
}

/** 显式登出或会话失效时，清除所有当前用户级离线接口缓存、选课目录缓存与私有图片内存缓存（保留公开站点缓存）。 */
export function clearOfflineUserCache(): void {
  clearPrivateMediaCache()
  void clearCachedCatalogs()
  try {
    const toRemove: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (k && k.startsWith(`${CACHE_PREFIX}u:`)) {
        toRemove.push(k)
      }
    }
    for (const k of toRemove) {
      localStorage.removeItem(k)
    }
  } catch {
    // ignore
  }
}

/** 保存非敏感用户基础档案快照，供飞行模式冷启动恢复离线只读态（绝不含令牌或密码）。 */
export async function saveOfflineUser(user: User): Promise<void> {
  const safeSnapshot: User = {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    avatar: user.avatar || '',
    bio: user.bio || '',
  }
  const serialized = JSON.stringify(safeSnapshot)
  try {
    localStorage.setItem(USER_KEY, serialized)
  } catch {
    // ignore
  }
  await setStoredValue(USER_KEY, serialized)
}

export async function loadOfflineUser(): Promise<User | null> {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(USER_KEY)
  } catch {
    raw = null
  }
  if (!raw) {
    raw = await getStoredValue(USER_KEY)
  }
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<User>
    if (typeof parsed.id === 'string' && typeof parsed.username === 'string' && typeof parsed.displayName === 'string') {
      return {
        id: parsed.id,
        username: parsed.username,
        displayName: parsed.displayName,
        role: parsed.role ?? 'member',
        avatar: parsed.avatar ?? '',
        bio: parsed.bio ?? '',
      }
    }
  } catch {
    // ignore corrupted user snapshot
  }
  return null
}

export async function clearOfflineUser(): Promise<void> {
  try {
    localStorage.removeItem(USER_KEY)
  } catch {
    // ignore
  }
  await removeStoredValue(USER_KEY)
}

const CLEARABLE_PREFIXES = [
  CACHE_PREFIX,
  'furzl_offline_schedules_v1:',
  'furzl_offline_calendar_v1:',
  'furzl_offline_appointments_v1:',
]

/** 估算本地数据缓存（localStorage + IndexedDB 选课目录）+ 图片缓存（原生磁盘 / SW / 私有内存）总占用字节数。 */
export async function getTotalAppCacheBytes(): Promise<{ totalBytes: number; imageBytes: number; dataBytes: number }> {
  let dataBytes = 0
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (!k || !CLEARABLE_PREFIXES.some((p) => k.startsWith(p))) continue
      const val = localStorage.getItem(k) || ''
      dataBytes += (k.length + val.length) * 2
    }
  } catch {
    // ignore
  }
  const [nativeImgBytes, swBytes, catalogBytes] = await Promise.all([
    getNativeImageCacheBytes(),
    getWebServiceWorkerCacheBytes(),
    estimateCatalogCacheBytes(),
  ])
  dataBytes += catalogBytes
  const imageBytes = nativeImgBytes + swBytes + getPrivateMediaCacheBytes()
  return { totalBytes: imageBytes + dataBytes, imageBytes, dataBytes }
}

/**
 * 一键清理图片磁盘缓存、Web SW 缓存、私有图片内存缓存、选课目录 IndexedDB 与本地接口/课表缓存：
 * - 严格保留 Keystore refresh_token、auth_session 与离线用户标识，清理后无需重新登录；
 * - 保留未同步的离线日程变更队列，避免丢失用户断网编辑内容。
 */
export async function clearAllAppCaches(userId?: string | null): Promise<number> {
  const before = await getTotalAppCacheBytes()
  clearPrivateMediaCache()
  await Promise.allSettled([
    clearNativeImageCache(),
    clearWebServiceWorkerCaches(),
    clearCachedCatalogs(),
  ])

  try {
    const keysToDelete: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (k && CLEARABLE_PREFIXES.some((p) => k.startsWith(p))) {
        keysToDelete.push(k)
      }
    }
    for (const k of keysToDelete) {
      localStorage.removeItem(k)
    }
  } catch {
    // ignore
  }

  if (userId) {
    await Promise.allSettled([
      removeStoredValue(`furzl_offline_schedules_v1:${userId}`),
      removeStoredValue(`furzl_offline_calendar_v1:${userId}`),
      removeStoredValue(`furzl_offline_appointments_v1:${userId}`),
    ])
  }

  return before.totalBytes
}

export function formatCacheSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
