/**
 * 课表、个人日程与约定离线缓存：
 * - 联网拉取成功后同时双写原生 Preferences 与 localStorage，保证飞行模式冷启动秒开；
 * - 在教学楼弱网/彻底断网时自动降级展示最近一次同步的课表与日程快照。
 */
import type { AppointmentDetail, CalendarEntry, ScheduleRecord } from '@/types'
import { getStoredValue, setStoredValue } from '@/utils/native'

const SCHEDULE_KEY_PREFIX = 'furzl_offline_schedules_v1:'
const CALENDAR_KEY_PREFIX = 'furzl_offline_calendar_v1:'
const APPOINTMENTS_KEY_PREFIX = 'furzl_offline_appointments_v1:'

export interface OfflineScheduleCache {
  savedAt: string
  items: ScheduleRecord[]
}

export interface OfflineCalendarCache {
  savedAt: string
  items: CalendarEntry[]
}

export interface OfflineAppointmentsCache {
  savedAt: string
  items: AppointmentDetail[]
}

async function writeDual(key: string, serialized: string): Promise<void> {
  try {
    localStorage.setItem(key, serialized)
  } catch {
    // ignore quota errors
  }
  await setStoredValue(key, serialized)
}

async function readDual(key: string): Promise<string | null> {
  try {
    const fast = localStorage.getItem(key)
    if (fast) return fast
  } catch {
    // fallback to native Preferences
  }
  return getStoredValue(key)
}

export async function saveOfflineSchedules(userId: string, items: ScheduleRecord[]): Promise<void> {
  if (!userId) return
  const payload: OfflineScheduleCache = {
    savedAt: new Date().toISOString(),
    items,
  }
  await writeDual(`${SCHEDULE_KEY_PREFIX}${userId}`, JSON.stringify(payload))
}

export async function loadOfflineSchedules(userId: string): Promise<OfflineScheduleCache | null> {
  if (!userId) return null
  const raw = await readDual(`${SCHEDULE_KEY_PREFIX}${userId}`)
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

export async function saveOfflineCalendar(userId: string, items: CalendarEntry[]): Promise<void> {
  if (!userId) return
  const payload: OfflineCalendarCache = {
    savedAt: new Date().toISOString(),
    items,
  }
  await writeDual(`${CALENDAR_KEY_PREFIX}${userId}`, JSON.stringify(payload))
}

export async function loadOfflineCalendar(userId: string): Promise<OfflineCalendarCache | null> {
  if (!userId) return null
  const raw = await readDual(`${CALENDAR_KEY_PREFIX}${userId}`)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<OfflineCalendarCache>
    if (typeof parsed.savedAt === 'string' && Array.isArray(parsed.items)) {
      return { savedAt: parsed.savedAt, items: parsed.items }
    }
  } catch {
    // 忽略损坏缓存
  }
  return null
}

export async function saveOfflineAppointments(userId: string, items: AppointmentDetail[]): Promise<void> {
  if (!userId) return
  const payload: OfflineAppointmentsCache = {
    savedAt: new Date().toISOString(),
    items,
  }
  await writeDual(`${APPOINTMENTS_KEY_PREFIX}${userId}`, JSON.stringify(payload))
}

export async function loadOfflineAppointments(userId: string): Promise<OfflineAppointmentsCache | null> {
  if (!userId) return null
  const raw = await readDual(`${APPOINTMENTS_KEY_PREFIX}${userId}`)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<OfflineAppointmentsCache>
    if (typeof parsed.savedAt === 'string' && Array.isArray(parsed.items)) {
      return { savedAt: parsed.savedAt, items: parsed.items }
    }
  } catch {
    // 忽略损坏缓存
  }
  return null
}
