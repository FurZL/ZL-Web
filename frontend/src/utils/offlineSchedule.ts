/**
 * 课表离线缓存：
 * - 联网拉取我的课表成功后自动写入本机存储（App 端为 Capacitor Preferences，Web 端为 localStorage）；
 * - 在教学楼弱网/断网时自动降级展示最近一次同步的课表快照。
 */
import type { ScheduleRecord } from '@/types'
import { getStoredValue, setStoredValue } from '@/utils/native'

const KEY_PREFIX = 'furzl_offline_schedules_v1:'

export interface OfflineScheduleCache {
  savedAt: string
  items: ScheduleRecord[]
}

export async function saveOfflineSchedules(userId: string, items: ScheduleRecord[]): Promise<void> {
  if (!userId) return
  const payload: OfflineScheduleCache = {
    savedAt: new Date().toISOString(),
    items,
  }
  await setStoredValue(`${KEY_PREFIX}${userId}`, JSON.stringify(payload))
}

export async function loadOfflineSchedules(userId: string): Promise<OfflineScheduleCache | null> {
  if (!userId) return null
  const raw = await getStoredValue(`${KEY_PREFIX}${userId}`)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<OfflineScheduleCache>
    if (typeof parsed.savedAt === 'string' && Array.isArray(parsed.items)) {
      return { savedAt: parsed.savedAt, items: parsed.items }
    }
  } catch {
    // 忽略损坏缓存
  }
  return null
}
