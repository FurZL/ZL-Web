import type { CourseOption } from '@/api/preselection'
import type { ScheduleSlot } from '@/types'
import { recommendCourses, type CourseCheck, type Scope, type summarizeCurriculum } from '../lib/curriculum.ts'
import { courseConflicts, requiresReview } from './preselection.ts'

// 核查结果只存在于当前教务页面。预选保存请求仍只提交教学班 ID。
export interface CurriculumAdvice {
  owner: string
  startYear?: number | null
  ready: boolean
  school: boolean
  rows: CourseCheck[]
  groups: ReturnType<typeof summarizeCurriculum>
}

export function curriculumTerm(term: string, firstYear?: number | null) {
  const parts = /^(\d{4})-([12])$/.exec(term)
  if (!parts || !firstYear || !Number.isInteger(firstYear)) return null
  const semester = (Number(parts[1]) - firstYear) * 2 + Number(parts[2])
  return semester >= 1 && semester <= 12 ? semester : null
}

const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase()
const nameKey = (value: string) => normalize(value).replace(/[*★]+$/u, '')

function matches(row: CourseCheck, course: CourseOption) {
  const credits = normalize(course.credits)
  return nameKey(course.name) === nameKey(row.name) &&
    /^\d+(?:\.\d+)?$/.test(credits) && Number(credits) === row.credits
}

export interface CourseSuggestion {
  course: CourseOption
  row: CourseCheck
  gap?: number
  alternatives: number
}

export function suggestClasses(
  advice: CurriculumAdvice, semester: number | null, catalog: CourseOption[],
  selected: CourseOption[], campus: string, reference: ScheduleSlot[] = [],
) {
  const picks: CourseSuggestion[] = []
  const result = { picks, conflicts: 0, pending: 0 }
  if (!semester && advice.rows.some(r => r.term !== null)) return result
  const chosen = new Set(selected.map(c => normalize(c.code)))
  const byCode = new Map<string, CourseOption[]>()
  for (const course of catalog) {
    if (campus && course.campus !== campus) continue
    const code = normalize(course.code)
    if (!code || chosen.has(code)) continue
    const list = byCode.get(code) ?? []
    list.push(course)
    byCode.set(code, list)
  }

  // 同一门课选多个班只计算一次。预选只影响建议，不改变学校的已获学分。
  const credits = new Map<Scope, number>()
  for (const row of advice.rows) {
    if (row.nature !== 'elective' || row.in_progress || (row.status !== 'missing' && row.status !== 'failed')) continue
    const code = normalize(row.code)
    if (chosen.has(code) && selected.some(c => normalize(c.code) === code && matches(row, c))) {
      credits.set(row.scope, (credits.get(row.scope) ?? 0) + row.credits)
    }
  }
  const reserved = new Map(credits)
  const consider = (row: CourseCheck, gap?: number) => {
    if (picks.length === 3 || row.in_progress) return
    const code = normalize(row.code)
    if (gap !== undefined && (reserved.get(row.scope) ?? 0) >= gap) return
    const available = byCode.get(code)?.filter(c => matches(row, c))
    if (!available?.length) return
    const scheduled = available.filter(c => !requiresReview(c))
    if (!scheduled.length) { result.pending++; return }
    const free = scheduled.filter(c => !courseConflicts(c, selected, reference).length)
    if (!free.length) { result.conflicts++; return }
    const course = free.find(c => !courseConflicts(c, picks.map(p => p.course)).length)
    if (!course) return
    picks.push({ row, course, gap: gap === undefined ? undefined :
      Number((gap - (credits.get(row.scope) ?? 0)).toFixed(2)), alternatives: available.length - 1 })
    if (gap !== undefined) reserved.set(row.scope, (reserved.get(row.scope) ?? 0) + row.credits)
  }
  // 有计划但没有成绩时，仅列出同学期、尚未核查的开课，不判定未修或学分缺口。
  if (!advice.ready) {
    const rows = advice.rows.filter(row => row.term === semester && row.nature !== 'unknown' &&
      row.status === 'review' && !row.official_status)
    rows.sort((a, b) => Number(b.nature === 'required') - Number(a.nature === 'required'))
    for (const row of rows) consider(row)
    return result
  }
  const options = recommendCourses(advice.rows, advice.groups, semester)
  for (const row of options.required) consider(row)
  for (const { row, gap } of options.electives) consider(row, gap)
  return result
}
