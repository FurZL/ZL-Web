import type { ChaoxingScheduleLesson, ChaoxingScheduleRoot } from '@/types'
// import { readFileSync } from 'node:fs';

const pad = (value: number) => String(value).padStart(2, '0')

function escapeText(value: string) {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
}

function formatIcsDate(date: Date) {
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
}

function parseDateOnly(value: string) {
  const match = /^\d{4}-\d{2}-\d{2}$/.exec(value)
  if (!match) return null
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return Number.isNaN(date.getTime()) ? null : date
}

function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * 86400000)
}

function timestampToDateOnly(value: number | string | null | undefined) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value)
    if (!Number.isNaN(date.getTime())) return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  }
  if (typeof value === 'string') {
    const number = Number(value)
    if (Number.isFinite(number) && number > 100000000000) {
      const date = new Date(number)
      if (!Number.isNaN(date.getTime())) return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
    }
  }
  return null
}

function parseWeeks(raw: string | number | number[] | undefined) {
  if (Array.isArray(raw)) return [...new Set(raw.map(Number).filter(Number.isFinite))].sort((a, b) => a - b)
  if (raw === undefined || raw === null || raw === '') return []

  const text = String(raw)
  const weeks = new Set<number>()
  for (const match of text.matchAll(/(\d+)\s*(?:-|~|～)\s*(\d+)/g)) {
    const start = Number(match[1])
    const end = Number(match[2])
    for (let week = Math.min(start, end); week <= Math.max(start, end); week += 1) weeks.add(week)
  }
  for (const match of text.matchAll(/(^|[^\d-])(\d+)(?!\s*(?:-|~|～)\s*\d)/g)) {
    const week = Number(match[2])
    if (week > 0) weeks.add(week)
  }
  return [...weeks].sort((a, b) => a - b)
}

function parseTime(value: string | undefined) {
  const match = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(value ?? '')
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return null
  return hour * 60 + minute
}

function sectionTimeRange(
  beginNumber: number,
  length: number,
  config: ChaoxingScheduleRoot['curriculum'],
) {
  const list = config?.lessonTimeConfigArray ?? []
  if (beginNumber > 0 && length > 0) {
    const startConfig = list[beginNumber - 1]
    const endConfig = list[beginNumber + length - 2]
    const start = parseTime(startConfig?.split('-')[0])
    const end = parseTime(endConfig?.split('-')[1])
    if (start !== null && end !== null) return { start, end }
  }

  const firstSection = beginNumber > 0 ? beginNumber : 1
  const sectionCount = Math.max(1, length)
  const sectionLength = config?.sectionTime && config.sectionTime > 0 ? config.sectionTime : 40
  const breakLength = config?.breakTime && config.breakTime >= 0 ? config.breakTime : 10
  const morning = parseTime(config?.morningTime)
  const afternoon = parseTime(config?.afternoonTime)
  const evening = parseTime(config?.eveningTime)
  const startMinutes = morning ?? afternoon ?? evening ?? 8 * 60
  let start = startMinutes
  if (firstSection > 1) start += (firstSection - 1) * (sectionLength + breakLength)
  const end = start + sectionCount * sectionLength + Math.max(0, sectionCount - 1) * breakLength
  return { start, end }
}

function timeToText(minutes: number) {
  return `${pad(Math.floor(minutes / 60))}${pad(minutes % 60)}00`
}

function stableUid(seed: string) {
  let hash = 2166136261
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `chaoxing-${(hash >>> 0).toString(16)}@zl-web`
}
/** HAR 抓取包提取出每周课表，并返回每周的超星课表 JSON 字符串列表。 */
function chaoxingHAR2JSON(harFile: string): string[] {
  if (typeof harFile !== 'string' || !harFile.trim()) throw new Error('HAR 文件内容不能为空')

  let parsed: unknown
  try { parsed = JSON.parse(harFile) } catch { throw new Error('HAR 文件不是有效的 JSON') }

  if (isChaoxingPayload(parsed)) {
    return hasChaoxingLessons(parsed) ? [JSON.stringify(parsed)] : []
  }

  const har = parsed as {
    log?: {
      entries?: Array<{
        request?: { url?: string }
        response?: { content?: { text?: string; encoding?: string } }
      }>
    }
  }
  const entries = har?.log?.entries
  if (!Array.isArray(entries)) throw new Error('未找到 HAR entries')

  const weeklyPayloads = new Map<number, string>()
  for (const entry of entries) {
    const url = entry?.request?.url
    if (!url || !/\/curriculum\/getMyLessons(?:\?|$)/.test(url)) continue

    let text = entry?.response?.content?.text
    if (!text) continue
    if (entry.response?.content?.encoding === 'base64') text = decodeBase64Text(text)

    let payload: unknown
    try { payload = JSON.parse(text) } catch { continue }
    if (!isChaoxingPayload(payload) || !hasChaoxingLessons(payload)) continue

    const weekMatch = /[?&]week=(\d+)/.exec(url)
    const week = weekMatch ? Number(weekMatch[1]) : getPayloadWeek(payload)
    if (!week || !Number.isFinite(week)) continue
    weeklyPayloads.set(week, text)
  }

  if (!weeklyPayloads.size) return []
  return [...weeklyPayloads.entries()].sort((a, b) => a[0] - b[0]).map(([, text]) => text)
}

function isChaoxingPayload(payload: unknown): payload is Record<string, unknown> {
  if (!payload || typeof payload !== 'object') return false
  const object = payload as Record<string, unknown>
  if (object.data && typeof object.data === 'object') {
    const data = object.data as Record<string, unknown>
    return Array.isArray(data.lessonArray) || !!data.curriculum
  }
  return Array.isArray(object.lessonArray) || !!object.curriculum
}

function getPayloadWeek(payload: unknown) {
  if (!payload || typeof payload !== 'object') return 0
  const root = payload as Record<string, unknown>
  const data = root.data && typeof root.data === 'object' ? root.data as Record<string, unknown> : root
  const curriculum = data.curriculum && typeof data.curriculum === 'object'
    ? data.curriculum as Record<string, unknown>
    : undefined
  return Number(curriculum?.currentWeek ?? 0)
}

function decodeBase64Text(text: string) {
  try {
    if (typeof atob === 'function') {
      const binary = atob(text)
      const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
      return new TextDecoder().decode(bytes)
    }
  } catch {
    // 回退到原始文本，后续 JSON 解析会给出明确错误。
  }
  return text
}

function hasChaoxingLessons(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const object = payload as Record<string, unknown>
  const data = object.data && typeof object.data === 'object'
    ? object.data as Record<string, unknown>
    : object
  return Array.isArray(data.lessonArray) && data.lessonArray.length > 0
}


function buildCalendarHeader() {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Chaoxing//超星课表//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:超星课表',
    'X-WR-TIMEZONE:Asia/Shanghai',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'X-LIC-LOCATION:Asia/Shanghai',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
  ]
}

function formatIcsUtcStamp(date: Date) {
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
}

function formatWeeksSummary(weeks: number[]) {
  if (!weeks.length) return ''
  const sorted = [...weeks].sort((a, b) => a - b)
  const consecutive = sorted.every((w, i) => i === 0 || w === sorted[i - 1] + 1)
  if (consecutive) {
    return sorted.length === 1 ? `${sorted[0]}周` : `${sorted[0]}-${sorted[sorted.length - 1]}周`
  }
  return `${sorted.join(',')}周`
}

/** 每周独立的 ICS 合并为一个 ICS，并按 UID 去重。 */
function icsMerger(icsList: string[]) {
  const headerLines = buildCalendarHeader()
  const events = new Map<string, string>()

  for (const ics of icsList) {
    if (!ics) continue
    const normalized = ics.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    for (const event of normalized.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) ?? []) {
      const uidMatch = /^UID:(.+)$/m.exec(event)
      const uid = uidMatch?.[1]?.trim()
      events.set(uid || event, event)
    }
  }

  return [...headerLines, ...events.values(), 'END:VCALENDAR'].join('\r\n')
}

/** 转换 Chaoxing JSON (单周) 为 RFC 5545 iCalendar text (ICS). */
function singleChaoxingSchedule2singleIcs(cxSchedule: string) {
  if (typeof cxSchedule !== 'string' || !cxSchedule.trim()) {
    throw new Error('超星课表内容不能为空')
  }

  let parsed: unknown
  try {
    const payload = JSON.parse(cxSchedule)["data"]
    if (payload && typeof payload === 'object' && 'data' in payload) {
      parsed = (payload as { data: unknown }).data
    } else {
      parsed = payload
    }
  } catch {
    throw new Error('超星课表不是有效的 JSON')
  }

  const root = parsed as ChaoxingScheduleRoot
  const lessons = Array.isArray(root?.lessonArray)
    ? root.lessonArray
    : Array.isArray(parsed)
      ? parsed as ChaoxingScheduleLesson[]
      : []
  if (!lessons.length) throw new Error('未在课表 JSON 中找到 lessonArray')

  const config = root?.curriculum
  const dtStamp = formatIcsUtcStamp(new Date())
  const lines = buildCalendarHeader()

  for (const lesson of lessons) {
    const name = lesson.name?.trim() || lesson.className?.trim() || '未命名课程'
    const beginNumber = Number(lesson.beginNumber) || 1
    const length = Math.max(1, Number(lesson.length) || 1)
    const range = sectionTimeRange(beginNumber, length, config)

    let firstDate: Date | null = null
    if (lesson.wholeDay) firstDate = parseDateOnly(lesson.wholeDay)

    const weeks = parseWeeks(lesson.weeks)
    const selected = weeks.filter(week => {
      if (lesson.weekType === 1) return week % 2 === 1
      if (lesson.weekType === 2) return week % 2 === 0
      return true
    })

    const firstWeek = timestampToDateOnly(config?.firstWeekDateReal ?? config?.firstWeekDate)
    if (selected.length > 1 && firstWeek) {
      const targetWeek = selected[0]
      const dayOffset = Math.max(0, Math.min(6, Number(lesson.dayOfWeek) - 1 || 0))
      firstDate = addDays(firstWeek, (targetWeek - 1) * 7 + dayOffset)
    } else if (!firstDate && firstWeek) {
      let targetWeek = selected[0]
      if (lesson.weekType === 1) targetWeek = selected.find(week => week % 2 === 1) ?? targetWeek
      if (lesson.weekType === 2) targetWeek = selected.find(week => week % 2 === 0) ?? targetWeek
      if (targetWeek && targetWeek > 0) {
        const dayOffset = Math.max(0, Math.min(6, Number(lesson.dayOfWeek) - 1 || 0))
        firstDate = addDays(firstWeek, (targetWeek - 1) * 7 + dayOffset)
      }
    }

    if (!firstDate) continue

    const day = Number(lesson.dayOfWeek)
    const dayName = day === 1 ? 'MO' : day === 2 ? 'TU' : day === 3 ? 'WE' : day === 4 ? 'TH' : day === 5 ? 'FR' : day === 6 ? 'SA' : day === 7 ? 'SU' : null
    const teacher = lesson.teacherName?.trim()
    const location = lesson.location?.trim()
    const weeksSummary = formatWeeksSummary(selected)
    const sectionText = `${beginNumber}-${beginNumber + length - 1}节`
    const weekSectionLine = weeksSummary ? `周次节次：${weeksSummary}（${sectionText}）` : `节次：${sectionText}`
    const description = [
      teacher ? `任课教师：${teacher}` : '',
      weekSectionLine,
      lesson.className ? `班级：${lesson.className}` : '',
      lesson.courseNo ? `课程号：${lesson.courseNo}` : '',
    ].filter(Boolean).join('\n')

    lines.push('BEGIN:VEVENT')
    lines.push(`UID:${stableUid([lesson.lessonId, lesson.lessonConfigUuid, name, firstDate.toISOString(), beginNumber, length].join('|'))}`)
    lines.push(`DTSTAMP:${dtStamp}`)
    lines.push(`SUMMARY:${escapeText(name)}`)
    const dtStartDate = formatIcsDate(firstDate)
    lines.push(`DTSTART;TZID=Asia/Shanghai:${dtStartDate}T${timeToText(range.start)}`)
    lines.push(`DTEND;TZID=Asia/Shanghai:${dtStartDate}T${timeToText(range.end)}`)

    if (selected.length > 1 && dayName) {
      const sorted = [...selected].sort((a, b) => a - b)
      const consecutive = sorted.every((week, index) => index === 0 || week === sorted[index - 1] + 1)
      const everyTwo = sorted.length > 1 && sorted.every((week, index) => index === 0 || week === sorted[index - 1] + 2)
      if (consecutive) {
        lines.push(`RRULE:FREQ=WEEKLY;COUNT=${sorted.length}`)
      } else if (everyTwo) {
        lines.push(`RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=${sorted.length}`)
      } else {
        const firstWeek = timestampToDateOnly(config?.firstWeekDateReal ?? config?.firstWeekDate)
        const rdates: string[] = []
        for (const week of sorted) {
          if (firstWeek) {
            const date = addDays(firstWeek, (week - 1) * 7 + Math.max(0, Math.min(6, day - 1)))
            rdates.push(`${formatIcsDate(date)}T${timeToText(range.start)}`)
          }
        }
        if (rdates.length) lines.push(`RDATE;TZID=Asia/Shanghai:${rdates.join(',')}`)
      }
    }

    if (location) lines.push(`LOCATION:${escapeText(location)}`)
    if (description) lines.push(`DESCRIPTION:${escapeText(description)}`)
    lines.push('BEGIN:VALARM')
    lines.push('ACTION:DISPLAY')
    lines.push('DESCRIPTION:上课提醒')
    lines.push('TRIGGER:-PT15M')
    lines.push('END:VALARM')
    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR')
  return lines.join('\r\n')
}


/** 超星课表（har抓包文件）转换为 ics课表数据 */
export function chaoxingSchedule2ics(harFile: string){
  // 读取har，并存取每周课表json列表
  const jsonList = chaoxingHAR2JSON(harFile) 

  // 循环遍历，转换为ics列表并存取
  const icsList: string[] = []
  for (const singleWeek of jsonList) {
    icsList.push(singleChaoxingSchedule2singleIcs(singleWeek))
  }
  // 将ics列表合并
    const icsFile = icsMerger(icsList)
  // 上传ics文件
    return icsFile
}

/**
const cx_class = readFileSync("analyse_Alkali/i.chaoxing.com.har", 'utf-8')

console.log(JSON.parse(cx_class))
console.log(chaoxingSchedule2ics(cx_class))
 */