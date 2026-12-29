import type { CourseOption } from '@/api/preselection'

export interface EnrollmentLink {
  id: string
  ready: boolean
  linked: boolean
  supportsReview: boolean
  supportsApply?: boolean
  supportsLive?: boolean
  startLive?: (route: 'webvpn' | 'campus', receive: (selection: unknown, note?: string) => void) => void
  stopLive?: () => void
  native?: boolean
  busy?: boolean
  run?: string
  prepare?: (course: CourseOption, term: string, event: MouseEvent) => void
  feedback?: (course: CourseOption, term: string) => ReviewResult | undefined
  remember?: (course: CourseOption, term: string, result: ReviewResult) => void
  state?: 'closed' | 'open' | 'empty' | 'category' | 'unknown' | 'school'
  term: string
  category: string
  search: boolean
}

export interface SchoolRow {
  id: string; code: string; course: string; group: string; teacher: string; time: string
  location?: string; campus?: string; combinedTime?: boolean
  firstRound?: boolean; canApply?: boolean
  capacity: string; taken: string; places: string; state: string; action: '' | 'locate' | 'details' | 'enroll' | 'expand'
}

export const sectionStates = ['已选', '待筛选', '结果待核对', '已拒绝', '已满', '可选', '满额仍可申请', '超容量仍可申请', '不可选', '待核对'] as const
export interface ReviewResult {
  state: (typeof sectionStates)[number]
  details: string[]
  canApply?: boolean
}

export const keyForSection = (term: string, row: Pick<SchoolRow, 'code' | 'group'>) =>
  JSON.stringify([term, row.code.trim(), row.group.trim()])

export function applicationState(row: SchoolRow): ReviewResult['state'] {
  if (row.state === '暂不可选') return '不可选'
  if (row.state === '学校未受理') return '已拒绝'
  return sectionStates.find(s => s === row.state) ?? '待核对'
}

export function eligible(row: SchoolRow) {
  return row.canApply === true && (row.state === '可选' ||
    (row.firstRound === true && ['满额仍可申请', '超容量仍可申请'].includes(row.state)))
}

export function headcount(row: SchoolRow) {
  if (row.capacity && row.taken) return row.taken + (row.firstRound ? ' 人申请 / 容量 ' : ' / ') + row.capacity
  if (row.firstRound && row.capacity) return '容量 ' + row.capacity
  return row.places ? '剩余 ' + row.places : row.capacity ? '容量 ' + row.capacity : ''
}

export const roundWarning = '第一轮满额仍可申请。超出容量时学校可能随机筛选，申请后仍可能落选。'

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
  const state = applicationState(row)
  const details: string[] = []
  if (state === '待核对') details.push(row.state || '学校未显示明确状态')
  const count = headcount(row)
  if (count) details.push(count)
  if (row.firstRound && eligible(row)) details.push(roundWarning)
  if (state === '待筛选') details.push('学校已受理，筛选结果公布前不会写入正式课表')
  if (state === '结果待核对') details.push('请先查看学校申请记录，不要重复申请')
  function check(field: string, before: string, after?: string) {
    if (before && after && comparable(before) !== comparable(after)) details.push(field + '变更提示 · 教务显示 ' + after)
  }
  check('教师', course.teacher, row.teacher)
  if (row.combinedTime) details.push('教务时间地点 · ' + row.time)
  else check('时间', course.time, row.time)
  check('地点', course.location, row.location)
  check('校区', course.campus, row.campus)
  return { state, details, ...(typeof row.canApply === 'boolean' ? { canApply: eligible(row) } : {}) }
}
