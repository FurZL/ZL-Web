/**
 * 刷新/冷启动后的登录态恢复与离线-在线无缝衔接：
 * - 路由守卫会在需要登录时先 await bootstrapAuth()；
 * - 若设备处于飞行模式或纯断网状态，且本机存在 Keystore/会话标记与离线用户快照，
 *   立即无缝恢复离线只读态（保障冷启动可秒开课表与已缓存页面），绝不误清本地令牌；
 * - 网络恢复后调用 resumeOnlineSession() 静默换取真实 Access Token 并广播刷新事件。
 */
import { ensureAccessTokenDetailed } from './client'
import { getAccessToken, getNativeRefreshToken, hasSessionMarker } from './token'
import { useAuthStore } from '@/stores/auth'
import { fetchSiteConfig } from '@/composables/useSiteConfig'
import {
  loadOfflineUser,
  markOfflineFallback,
  markOnline,
  setOfflineSession,
  useOfflineState,
} from '@/utils/offlineCache'
import { flushOfflineCalendarQueue } from '@/utils/offlineQueue'
import { scheduleOfflineWarmup } from '@/utils/offlineWarmup'

let pending: Promise<void> | null = null
let done = false
let resuming: Promise<boolean> | null = null

export function bootstrapAuth(): Promise<void> {
  if (done) return Promise.resolve()
  if (pending) return pending

  pending = (async () => {
    const hasNative = !!(await getNativeRefreshToken())
    if (!hasSessionMarker() && !hasNative) return

    const cachedUser = await loadOfflineUser()
    const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false

    // 明确离线时 0ms 恢复离线只读态，不阻塞首屏
    if (browserOffline && cachedUser) {
      useAuthStore().restoreOfflineSession(cachedUser)
      markOfflineFallback()
      return
    }

    try {
      const outcome = await ensureAccessTokenDetailed()
      if (outcome.status === 'ok') {
        const me = await useAuthStore().fetchMe()
        setOfflineSession(false)
        markOnline()
        void flushOfflineCalendarQueue(me.id)
        scheduleOfflineWarmup(me.id)
        return
      }
      if (outcome.status === 'network-error' && cachedUser) {
        useAuthStore().restoreOfflineSession(cachedUser)
        markOfflineFallback()
        return
      }
      if (outcome.status === 'unauthorized') {
        useAuthStore().clearSession()
      }
    } catch {
      if (cachedUser) {
        useAuthStore().restoreOfflineSession(cachedUser)
        markOfflineFallback()
      }
    }
  })().finally(() => {
    done = true
    pending = null
  })

  return pending
}

/**
 * 网络恢复或切回前台时静默接续在线会话，不刷新整页、不打断当前浏览。
 */
export function resumeOnlineSession(): Promise<boolean> {
  if (resuming) return resuming

  resuming = (async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return false
    }

    const { isOfflineSession, isOnline, servedFromCache } = useOfflineState()
    const hasNative = !!(await getNativeRefreshToken())
    const shouldRefreshAuth =
      isOfflineSession.value || ((hasSessionMarker() || hasNative) && !getAccessToken())

    let recovered = false

    if (shouldRefreshAuth) {
      const outcome = await ensureAccessTokenDetailed()
      if (outcome.status === 'ok') {
        try {
          await useAuthStore().fetchMe()
        } catch {
          // 即使 fetchMe 偶发波动，已有新 Access Token，仍继续在线同步
        }
        setOfflineSession(false)
        markOnline()
        recovered = true
      } else if (outcome.status === 'unauthorized') {
        useAuthStore().clearSession()
        return false
      } else {
        return false
      }
    } else if (!isOnline.value || servedFromCache.value) {
      // 游客态或已持令牌态：探测站点配置连通性，成功即转回在线
      const ok = await fetchSiteConfig(true)
      if (!ok) return false
      markOnline()
      recovered = true
    }

    if (recovered) {
      const uid = useAuthStore().user?.id ?? null
      if (uid) {
        await flushOfflineCalendarQueue(uid)
      }
      void fetchSiteConfig(true)
      window.dispatchEvent(new CustomEvent('furzl-online-resumed'))
      scheduleOfflineWarmup(uid)
    }
    return recovered
  })().finally(() => {
    resuming = null
  })

  return resuming
}
