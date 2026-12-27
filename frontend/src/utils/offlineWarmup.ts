/**
 * 静默后台预热中心：
 * - 在 App 联网登录、冷启动恢复在线态或清理缓存后，于后台低优先级静默预拉取
 *   「站点配置（含雪花/课表开关）+ 页脚法律 + 首页公告/社团简介/成员墙 + 活动 + 图库首屏 + 我的课表/日程/约定/群组」并落盘；
 * - 在原生 App 非省流量模式下，顺带预缓存至多 24 张公开小图/头像至 CosImageCache 原生磁盘缓存，
 *   减少后续翻页的在线拉取并保障无网环境下秒开。
 */
import { request } from '@/api/client'
import { listEvents } from '@/api/events'
import { getAppointments, getCalendar, getMySchedules, getScheduleGroups } from '@/api/schedule'
import { getClubIntro, getClubStats, getFooter, getLegal, getPublishedAnnouncements } from '@/api/site'
import { fetchSiteConfig } from '@/composables/useSiteConfig'
import type { GalleryImage } from '@/types'
import { isAppMode, isNativeApp } from '@/utils/native'
import { useOfflineState } from '@/utils/offlineCache'
import {
  saveOfflineAppointments,
  saveOfflineCalendar,
  saveOfflineSchedules,
} from '@/utils/offlineSchedule'

const WARMUP_COOLDOWN_MS = 10 * 60 * 1000
const MAX_PREFETCH_IMAGES = 24
const CACHEABLE_IMAGE_HOSTS = new Set(['cos.ap-zl.furzl.cn', 'www.furzl.cn'])
let lastWarmupAt = 0
let lastWarmupUserId: string | null = null
let warmupInFlight: Promise<void> | null = null

function isPrefetchablePublicImage(url?: string | null): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && CACHEABLE_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

async function prefetchPublicImages(urls: string[]): Promise<void> {
  if (!isNativeApp() || typeof window === 'undefined' || !urls.length) return
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  if (conn?.saveData || navigator.onLine === false) return

  const unique = [...new Set(urls.filter(isPrefetchablePublicImage))].slice(0, MAX_PREFETCH_IMAGES)
  if (!unique.length) return

  // 每次并发 2 张低优先级预拉，交由原生 CosImageCache 落盘，不抢占前台带宽
  const { isEffectivelyOffline } = useOfflineState()
  for (let i = 0; i < unique.length; i += 2) {
    if (isEffectivelyOffline.value) break
    const batch = unique.slice(i, i + 2)
    await Promise.allSettled(
      batch.map(
        (src) =>
          new Promise<void>((resolve) => {
            const img = new Image()
            const done = () => resolve()
            img.onload = done
            img.onerror = done
            img.decoding = 'async'
            img.src = src
          }),
      ),
    )
  }
}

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

    const imageCandidates: string[] = []
    const tasks: Array<Promise<unknown>> = [
      fetchSiteConfig(force),
      getFooter(),
      getLegal(),
      getPublishedAnnouncements(),
      getClubIntro(),
      getClubStats(),
      listEvents(),
      request<{ items: GalleryImage[] }>({ method: 'GET', url: '/images/' }).then((data) => {
        for (const img of data.items.slice(0, 12)) {
          if (img.thumb_url) imageCandidates.push(img.thumb_url)
          if (img.photographer_avatar) imageCandidates.push(img.photographer_avatar)
        }
      }),
      request<{ items: Array<{ avatar_url?: string | null }> }>({
        method: 'GET',
        url: '/profile/members',
      }).then((data) => {
        for (const member of data.items.slice(0, 12)) {
          if (member.avatar_url) imageCandidates.push(member.avatar_url)
        }
      }),
    ]

    if (userId) {
      tasks.push(
        getMySchedules().then((data) => saveOfflineSchedules(userId, data.items)),
        getCalendar().then((data) => saveOfflineCalendar(userId, data.items)),
        getAppointments().then((data) => saveOfflineAppointments(userId, data.items)),
        getScheduleGroups(),
      )
    }

    await Promise.allSettled(tasks)
    if (imageCandidates.length) {
      void prefetchPublicImages(imageCandidates)
    }
  })().finally(() => {
    warmupInFlight = null
  })

  return warmupInFlight
}
