/**
 * 静默后台预热中心：
 * - 在 App 联网登录、冷启动恢复在线态或清理缓存后，于后台低优先级静默预拉取
 *   「我的课表 + 我的日程 + 约定 + 首页公告/社团简介 + 活动 + 图库首屏」并落盘；
 * - 确保即使用户从未点开过课表页，进入无网教学楼/地铁也能 0ms 秒开离线课表。
 */
import { request } from '@/api/client'
import { listEvents } from '@/api/events'
import { getAppointments, getCalendar, getMySchedules } from '@/api/schedule'
import { getClubIntro, getClubStats, getPublishedAnnouncements } from '@/api/site'
import type { GalleryImage } from '@/types'
import { isAppMode } from '@/utils/native'
import { useOfflineState } from '@/utils/offlineCache'
import {
  saveOfflineAppointments,
  saveOfflineCalendar,
  saveOfflineSchedules,
} from '@/utils/offlineSchedule'

const WARMUP_COOLDOWN_MS = 10 * 60 * 1000
let lastWarmupAt = 0
let lastWarmupUserId: string | null = null
let warmupInFlight: Promise<void> | null = null

export function scheduleOfflineWarmup(userId: string | null, force = false): void {
  if (!isAppMode()) return
  const { isEffectivelyOffline } = useOfflineState()
  if (isEffectivelyOffline.value) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return

  const now = Date.now()
  if (!force && lastWarmupUserId === userId && now - lastWarmupAt < WARMUP_COOLDOWN_MS) {
    return
  }

  window.setTimeout(() => {
    void runOfflineWarmup(userId, force)
  }, force ? 200 : 1200)
}

export async function runOfflineWarmup(userId: string | null, force = false): Promise<void> {
  if (warmupInFlight) return warmupInFlight
  const { isEffectivelyOffline } = useOfflineState()
  if (isEffectivelyOffline.value) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return

  const now = Date.now()
  if (!force && lastWarmupUserId === userId && now - lastWarmupAt < WARMUP_COOLDOWN_MS) {
    return
  }

  warmupInFlight = (async () => {
    lastWarmupAt = Date.now()
    lastWarmupUserId = userId

    const tasks: Array<Promise<unknown>> = [
      getPublishedAnnouncements(),
      getClubIntro(),
      getClubStats(),
      listEvents(),
      request<{ items: GalleryImage[] }>({ method: 'GET', url: '/images/' }),
    ]

    if (userId) {
      tasks.push(
        getMySchedules().then((data) => saveOfflineSchedules(userId, data.items)),
        getCalendar().then((data) => saveOfflineCalendar(userId, data.items)),
        getAppointments().then((data) => saveOfflineAppointments(userId, data.items)),
      )
    }

    await Promise.allSettled(tasks)
  })().finally(() => {
    warmupInFlight = null
  })

  return warmupInFlight
}
