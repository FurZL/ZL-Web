import type { CourseOption, StudyPlan } from '@/api/preselection'
import type { ScheduleRecord, ScheduleSlot } from '@/types'
import { MAX_LESSON, MAX_WEEK } from '../components/schedule/calendar.ts'

export const MAX_PLAN_COURSES = 60

export interface PlannedQuery {
  code: string
  planned?: Pick<CourseOption, 'code' | 'name' | 'group' | 'teacher' | 'time' | 'location' | 'campus'> & { term: string }
}

export function selectionTermLabel(term: string) {
  const m = /^(\d{4})-([123])$/.exec(term)
  return m ? `${m[1]}–${Number(m[1]) + 1} 学年 第${'一二三'[Number(m[2]) - 1]}学期` : term
}

export function schoolSource(value: string) {
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      && !url.port && /(^|\.)zstu\.edu\.cn$/i.test(url.hostname)) return url.href
  } catch { /* 缺少可信原文地址时不显示链接。 */ }
  return undefined
}

export function checkPlan(plan: StudyPlan, owner: string, term: string) {
  if (plan.owner_id !== owner || plan.term !== term) throw new Error('账号或学期已变化，请重新加载预选。')
  const byId = new Map(plan.courses.map(c => [c.id, c]))
  if (plan.course_ids.length !== byId.size || plan.courses.length !== byId.size ||
    new Set(plan.course_ids).size !== byId.size || !plan.course_ids.every(id => byId.has(id))) {
    throw new Error('预选清单不完整，请重新加载后再保存。')
  }
  return plan.course_ids.map(id => byId.get(id)!)
}

// 只有完整的上课时间能参与排课。周次为空的记录不能被周网格当成每周上课。
export function scheduledSlots(course: Pick<CourseOption, 'slots'>): ScheduleSlot[] {
  return course.slots.filter(s => Number.isInteger(s.weekday) && s.weekday >= 0 && s.weekday <= 6 &&
    Number.isInteger(s.lesson_start) && Number.isInteger(s.lesson_end) &&
    s.lesson_start >= 1 && s.lesson_start <= s.lesson_end && s.lesson_end <= MAX_LESSON &&
    s.weeks.length > 0 && s.weeks.every(w => Number.isInteger(w) && w >= 1 && w <= MAX_WEEK))
}

export function requiresReview(course: CourseOption) {
  return Boolean(course.warning) || !course.slots.length || scheduledSlots(course).length !== course.slots.length
}

// 只读使用本人未存档的私有课表。课表没有可靠的学期编码，仍需本人确认学期和作息。
export function privateSchedules(schedules: ScheduleRecord[], owner: string) {
  return schedules.filter(item => !!owner && (!item.owner || item.owner.id === owner) &&
    item.is_archived === false && item.is_public === false)
}

export function referenceSlots(record: ScheduleRecord) {
  return scheduledSlots(record).filter(slot => slot.kind !== 'event')
}

export function overlappingWeeks(course: Pick<CourseOption, 'slots'>, others: ScheduleSlot[]) {
  const slots = scheduledSlots(course)
  const weeks = new Set<number>()
  for (const b of others) {
    for (const a of slots) {
      if (a.weekday !== b.weekday || a.lesson_start > b.lesson_end || b.lesson_start > a.lesson_end) continue
      for (const week of a.weeks) if (b.weeks.includes(week)) weeks.add(week)
    }
  }
  return [...weeks].sort((a, b) => a - b)
}

export function courseConflicts(course: CourseOption, selected: CourseOption[], reference: ScheduleSlot[] = []) {
  const others = selected.filter(other => other.id !== course.id).flatMap(scheduledSlots)
  return overlappingWeeks(course, others.concat(reference))
}

export function referenceConflicts(course: CourseOption, reference: ScheduleSlot[]) {
  return [...new Set(reference.filter(slot => overlappingWeeks(course, [slot]).length).map(slot => slot.name))]
}

export function matchesGap(course: CourseOption, weekday: number, lesson: number, week: number | null) {
  return scheduledSlots(course).some(slot => slot.weekday === weekday &&
    slot.lesson_start <= lesson && lesson <= slot.lesson_end && (week === null || slot.weeks.includes(week)))
}

// 保留保存时的原始教学班，目录更新后不能仅凭相同名称或课号自动替换。
export function reviewPlan(selected: CourseOption[], catalog: Map<string, CourseOption>, reference: ScheduleSlot[] = []) {
  const current = selected.filter(c => catalog.has(c.id))
  const rows = selected.map(course => {
    const stale = !catalog.has(course.id)
    return {
      course, stale,
      conflicts: stale ? [] : courseConflicts(course, current, reference),
      references: stale ? [] : referenceConflicts(course, reference),
      needsReview: !stale && requiresReview(course),
    }
  })
  return {
    rows,
    slots: current.flatMap(scheduledSlots),
    conflicts: rows.filter(r => r.conflicts.length).length,
    stale: rows.filter(r => r.stale).length,
    incomplete: rows.filter(r => r.needsReview).length,
  }
}

export function courseQuery(course: CourseOption, term: string, catalog: Map<string, CourseOption>): PlannedQuery | null {
  const current = catalog.get(course.id)
  if (!current) return null
  const { code, name, group, teacher, time, location, campus } = current
  const keyword = code.trim() || name.trim()
  if (!keyword || keyword.length > 100) return null
  return { code: keyword, planned: { term: selectionTermLabel(term), code, name, group, teacher, time, location, campus } }
}

export function filterCourses(
  courses: CourseOption[], keyword: string, campus: string, category: string, weekday: number | null,
) {
  const tokens = keyword.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean)
  return courses.filter(c => {
    if (campus && c.campus !== campus || category && c.category !== category) return false
    if (weekday !== null && (weekday === -1 ? !requiresReview(c) : !c.slots.some(s => s.weekday === weekday))) return false
    if (!tokens.length) return true
    const text = [c.code, c.name, c.group, c.teacher, c.location, c.audience, c.campus, c.category]
      .join(' ').normalize('NFKC').toLowerCase()
    return tokens.every(t => text.includes(t))
  })
}
