import { Capacitor, registerPlugin } from '@capacitor/core'
import type { ScheduleSlot } from '@/types'

export type SchoolRoute = 'webvpn' | 'campus'
type SchoolResult = { cancelled: true } | { id: string; term: string; slots: unknown } | { id: string; term: string; pdf: true }

export const schoolImportAvailable = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('ScheduleImport')
export const schoolImport = registerPlugin<{
  open(request: { id: string; owner: string; route: SchoolRoute; allowPdf: boolean }): Promise<SchoolResult>
}>('ScheduleImport')

// 仅从主窗口的一次性内存响应取文件。网址、文件名和内容类型不由校方页面指定。
export async function takeSchoolPdf(id: string): Promise<File> {
  if (!schoolImportAvailable || location.origin !== 'https://app.furzl.cn' || !/^[\da-f]{32}$/.test(id)) {
    throw new Error('教务导入已过期，请重新读取。')
  }
  const response = await fetch('/_schedule/export.pdf', {
    headers: { 'X-Schedule-Import': id }, mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
  })
  if (!response.ok || response.headers.get('content-type') !== 'application/pdf') {
    throw new Error('未取得教务 PDF，请重新读取。')
  }
  const file = await response.blob()
  if (file.size > 10 * 1024 * 1024 || await file.slice(0, 5).text() !== '%PDF-') {
    throw new Error('校方 PDF 无效或超过 10 MB，请改用“只读页面”。')
  }
  return new File([file], 'schedule.pdf', { type: 'application/pdf' })
}

// 电脑扩展和独立安卓窗口共用同一个入口校验。任意一条不完整都需要重新查询。
export function schoolSlots(value: unknown): ScheduleSlot[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 500) return null
  const slots: ScheduleSlot[] = []
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object') return null
    const slot = candidate as Partial<ScheduleSlot>
    if (typeof slot.name !== 'string' || !slot.name.trim() || slot.name.length > 255
      || (slot.location != null && (typeof slot.location !== 'string' || slot.location.length > 255))
      || (slot.campus != null && (typeof slot.campus !== 'string' || slot.campus.length > 128))
      || !Number.isInteger(slot.weekday) || slot.weekday! < 0 || slot.weekday! > 6
      || !Number.isInteger(slot.lesson_start) || slot.lesson_start! < 1 || slot.lesson_start! > 24
      || !Number.isInteger(slot.lesson_end) || slot.lesson_end! < slot.lesson_start! || slot.lesson_end! > 24
      || !Array.isArray(slot.weeks) || !slot.weeks.length || slot.weeks.length > 53
      || !slot.weeks.every((week) => Number.isInteger(week) && week >= 1 && week <= 53)) return null
    slots.push({
      kind: 'course',
      name: slot.name.trim(),
      location: slot.location || '',
      campus: slot.campus || null,
      weekday: slot.weekday!,
      lesson_start: slot.lesson_start!,
      lesson_end: slot.lesson_end!,
      weeks: [...new Set(slot.weeks)].sort((a, b) => a - b),
    })
  }
  return slots
}
