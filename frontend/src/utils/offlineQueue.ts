/**
 * 断网个人日程离线暂存队列（无缝回放同步）：
 * - 离线时支持新增、编辑、删除个人日程，立即乐观更新本机日程列表；
 * - 队列按用户双写至 localStorage 与原生 Preferences，联网后自动按顺序回放提交并刷新。
 */
import type { CalendarEntry } from '@/types'
import { deleteCalendarEntry, saveCalendarEntry } from '@/api/schedule'
import { getStoredValue, removeStoredValue, setStoredValue } from '@/utils/native'

const QUEUE_KEY_PREFIX = 'furzl_offline_cal_queue_v1:'

export interface CalendarWritePayload {
  title: string
  location: string | null
  starts_at: string
  ends_at: string
}

export type OfflineCalendarOp =
  | {
      opId: string
      type: 'create'
      tempId: string
      payload: CalendarWritePayload
      createdAt: string
    }
  | {
      opId: string
      type: 'update'
      entryId: string
      payload: CalendarWritePayload
      createdAt: string
    }
  | {
      opId: string
      type: 'delete'
      entryId: string
      createdAt: string
    }

function queueKey(userId: string): string {
  return `${QUEUE_KEY_PREFIX}${userId}`
}

function genId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10)
  return `${prefix}_${Date.now().toString(36)}_${rand}`
}

export function isOfflineTempCalendarId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith('offline_cal_')
}

export async function loadOfflineCalendarQueue(userId: string): Promise<OfflineCalendarOp[]> {
  if (!userId) return []
  let raw: string | null = null
  try {
    raw = localStorage.getItem(queueKey(userId))
  } catch {
    raw = null
  }
  if (!raw) {
    raw = await getStoredValue(queueKey(userId))
  }
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as OfflineCalendarOp[]) : []
  } catch {
    return []
  }
}

async function saveOfflineCalendarQueue(userId: string, ops: OfflineCalendarOp[]): Promise<void> {
  if (!userId) return
  const key = queueKey(userId)
  if (!ops.length) {
    try {
      localStorage.removeItem(key)
    } catch {
      // ignore
    }
    await removeStoredValue(key)
    return
  }
  const serialized = JSON.stringify(ops)
  try {
    localStorage.setItem(key, serialized)
  } catch {
    // ignore
  }
  await setStoredValue(key, serialized)
}

export async function clearOfflineCalendarQueue(userId: string): Promise<void> {
  await saveOfflineCalendarQueue(userId, [])
}

export async function enqueueOfflineCalendarSave(
  userId: string,
  entryId: string | null,
  payload: CalendarWritePayload,
): Promise<OfflineCalendarOp[]> {
  const ops = await loadOfflineCalendarQueue(userId)
  if (!entryId) {
    ops.push({
      opId: genId('op'),
      type: 'create',
      tempId: genId('offline_cal'),
      payload,
      createdAt: new Date().toISOString(),
    })
  } else if (isOfflineTempCalendarId(entryId)) {
    const existing = ops.find((op) => op.type === 'create' && op.tempId === entryId)
    if (existing && existing.type === 'create') {
      existing.payload = payload
    }
  } else {
    const filtered = ops.filter((op) => !(op.type === 'update' && op.entryId === entryId))
    filtered.push({
      opId: genId('op'),
      type: 'update',
      entryId,
      payload,
      createdAt: new Date().toISOString(),
    })
    await saveOfflineCalendarQueue(userId, filtered)
    return filtered
  }
  await saveOfflineCalendarQueue(userId, ops)
  return ops
}

export async function enqueueOfflineCalendarDelete(
  userId: string,
  entryId: string,
): Promise<OfflineCalendarOp[]> {
  const ops = await loadOfflineCalendarQueue(userId)
  if (isOfflineTempCalendarId(entryId)) {
    const next = ops.filter((op) => !(op.type === 'create' && op.tempId === entryId))
    await saveOfflineCalendarQueue(userId, next)
    return next
  }
  const next = ops.filter(
    (op) => !((op.type === 'update' || op.type === 'delete') && op.entryId === entryId),
  )
  next.push({
    opId: genId('op'),
    type: 'delete',
    entryId,
    createdAt: new Date().toISOString(),
  })
  await saveOfflineCalendarQueue(userId, next)
  return next
}

/** 将未同步的离线增删改乐观叠加到本机日程列表中，保证界面立即响应且无割裂感。 */
export function applyPendingCalendarOps(
  baseEntries: CalendarEntry[],
  ops: OfflineCalendarOp[],
): CalendarEntry[] {
  if (!ops.length) return baseEntries
  const list = baseEntries.map((item) => ({ ...item }))
  for (const op of ops) {
    if (op.type === 'create') {
      if (!list.some((item) => item.id === op.tempId)) {
        list.push({
          id: op.tempId,
          appointment_id: null,
          title: op.payload.title,
          location: op.payload.location,
          starts_at: op.payload.starts_at,
          ends_at: op.payload.ends_at,
        })
      }
    } else if (op.type === 'update') {
      const target = list.find((item) => item.id === op.entryId)
      if (target) {
        target.title = op.payload.title
        target.location = op.payload.location
        target.starts_at = op.payload.starts_at
        target.ends_at = op.payload.ends_at
      }
    } else if (op.type === 'delete') {
      const idx = list.findIndex((item) => item.id === op.entryId)
      if (idx >= 0) list.splice(idx, 1)
    }
  }
  list.sort((a, b) => a.starts_at.localeCompare(b.starts_at))
  return list
}

let flushing: Promise<{ synced: number; remaining: number }> | null = null

function isLikelyNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return /暂无网络|网络|timeout|Network Error|Failed to fetch/i.test(err.message)
}

/** 联网后按顺序静默回放所有暂存日程变更；遇到纯断网立即中止保留队列。 */
export function flushOfflineCalendarQueue(
  userId: string,
): Promise<{ synced: number; remaining: number }> {
  if (!userId) return Promise.resolve({ synced: 0, remaining: 0 })
  if (flushing) return flushing

  flushing = (async () => {
    const ops = await loadOfflineCalendarQueue(userId)
    if (!ops.length) return { synced: 0, remaining: 0 }

    let synced = 0
    const remaining: OfflineCalendarOp[] = []

    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i]
      try {
        if (op.type === 'create') {
          await saveCalendarEntry(null, op.payload)
        } else if (op.type === 'update') {
          await saveCalendarEntry(op.entryId, op.payload)
        } else if (op.type === 'delete') {
          await deleteCalendarEntry(op.entryId)
        }
        synced += 1
      } catch (err) {
        if (isLikelyNetworkError(err)) {
          remaining.push(...ops.slice(i))
          break
        }
        // 非网络错误（如服务端已删除或校验拒绝）丢弃该条防止阻塞后续队列
      }
    }

    await saveOfflineCalendarQueue(userId, remaining)
    return { synced, remaining: remaining.length }
  })().finally(() => {
    flushing = null
  })

  return flushing
}
