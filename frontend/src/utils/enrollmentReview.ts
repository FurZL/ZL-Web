import type { CourseOption } from '@/api/preselection'

export interface EnrollmentLink {
  id: string
  ready: boolean
  linked: boolean
  supportsReview: boolean
  state?: 'closed' | 'open' | 'empty' | 'category' | 'unknown' | 'school'
  term: string
  category: string
  search: boolean
}

export interface SchoolRow {
  id: string; code: string; course: string; group: string; teacher: string; time: string
  location?: string; campus?: string; combinedTime?: boolean
  capacity: string; taken: string; places: string; state: string; action: '' | 'locate' | 'details' | 'enroll' | 'expand'
}

export interface ReviewResult {
  state: '已选' | '已满' | '可选' | '待核对'
  details: string[]
}

export function reviewCodes(courses: CourseOption[]) {
  const codes = new Set<string>()
  for (const course of courses) {
    const code = course.code.trim()
    if (code && code.length <= 100 && !/[\x00-\x1f\x7f]/.test(code) && course.group.trim()) codes.add(code)
  }
  return [...codes]
}

function comparable(value: string) {
  return value.normalize('NFKC').replace(/\s/g, '').replace(/[–—]/g, '-').replace(/星期/g, '周')
}

// Never infer availability from the catalogue, a title, a pending request or another section.
export function compareSection(course: CourseOption, rows?: SchoolRow[]): ReviewResult {
  const pending = (reason: string): ReviewResult => ({ state: '待核对', details: [reason] })
  const code = course.code.trim()
  const group = course.group.trim()
  if (!code || !group || code.length > 100) return pending('课号或教学班不完整')
  if (!rows) return pending('尚未取得本次查询结果')
  const matches = rows.filter(row => row.code?.trim() === code && row.group?.trim() === group)
  if (!matches.length) return pending('当前分类未找到相同课号和班号，请在学校展开核对')
  if (matches.length !== 1) return pending('学校有多条同课号同班号记录')
  const [row] = matches
  const state = row.state === '已选' || row.state === '已满' || row.state === '可选' ? row.state : '待核对'
  const details: string[] = []
  if (state === '待核对') details.push(row.state || '学校未显示明确状态')
  if (/^\d+$/.test(row.places)) details.push('剩余 ' + row.places)
  function check(field: string, before: string, after?: string) {
    if (before && after && comparable(before) !== comparable(after)) details.push(field + '变更提示 · 教务显示 ' + after)
  }
  check('教师', course.teacher, row.teacher)
  if (row.combinedTime) details.push('教务时间地点 · ' + row.time)
  else check('时间', course.time, row.time)
  check('地点', course.location, row.location)
  check('校区', course.campus, row.campus)
  return { state, details }
}
