import type { EduGrade } from '@/api/educlient'

export const scopes = {
  general: '通识教育',
  foundation: '学科基础',
  major: '专业教育',
  practice: '实践教学',
  other: '其他要求',
} as const

export type Scope = keyof typeof scopes
export type Nature = 'required' | 'elective' | 'unknown'
export type Status = 'complete' | 'missing' | 'failed' | 'review'

export interface PlanCourse {
  code: string
  name: string
  credits: number
  scope: Scope
  nature: Nature
  module: string
  term: number | null
  page?: number
  official_status?: Status
  in_progress?: boolean
}

export interface CurriculumPlan {
  title: string
  courses: PlanCourse[]
  targets: Partial<Record<Scope, number>>
  notes: { scope: Scope; page: number; text: string }[]
  warnings: string[]
  school_requirements?: { scope: Scope; nature: Nature; target: number; earned: number; remaining: number }[]
  start_year?: number | null
}

export interface CourseCheck extends PlanCourse {
  status: Status
  evidence: string
  earned: number
}

const compact = (value: string) => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase()
const nameKey = (value: string) => compact(value).replace(/[*★]+$/u, '')
const codeKey = (value: string) => /^[a-z\d_-]+$/u.test(compact(value)) ? compact(value) : ''

function indexBy<T>(items: T[], key: (item: T) => string) {
  const index = new Map<string, T[]>()
  for (const item of items) {
    const name = key(item)
    if (!name) continue
    const rows = index.get(name) ?? []
    rows.push(item)
    index.set(name, rows)
  }
  return index
}

function verdict(raw: string) {
  const score = compact(raw)
  if (/^\d{1,3}(?:\.\d+)?$/u.test(score) && Number(score) <= 100) return Number(score) >= 60 ? 'pass' : 'fail'
  if (/^(优|优秀|良|良好|中|中等|及格|合格|通过|优秀通过|excellent|good|pass)$/u.test(score)) return 'pass'
  if (/^(不及格|不合格|不通过|未通过|fail|failed)$/u.test(score)) return 'fail'
  return 'review'
}

export function termLabel(term: number | null, startYear?: number | null) {
  if (term && startYear) {
    const year = startYear + Math.floor((term - 1) / 2)
    return year + '–' + (year + 1) + (term % 2 ? ' 上' : ' 下')
  }
  return term ? '大' + '一二三四五六'[Math.floor((term - 1) / 2)] + (term % 2 ? '上' : '下') : '学期未注明'
}

export const statusLabels: Record<Status, string> = {
  complete: '已完成',
  missing: '暂无成绩',
  failed: '未通过',
  review: '待核对',
}

export function checkCurriculum(plan: CurriculumPlan, grades: EduGrade[] | null) {
  const gradeByCode = indexBy(grades ?? [], grade => codeKey(grade.course_code))
  const gradeByName = indexBy(grades ?? [], grade => nameKey(grade.course_name))
  const unique = [...indexBy(plan.courses, course => codeKey(course.code)).values()]
    .map(copies => [...copies].sort((a, b) => Number(b.term !== null) - Number(a.term !== null)))
  const planByName = indexBy(unique.map(copies => copies[0]), course => nameKey(course.name))
  const recognized = new Set<EduGrade>()
  const rows: CourseCheck[] = unique.map(copies => {
    const course = { ...copies[0] }
    const comparable = course.official_status && course.term !== null ? copies.filter(other => other.term !== null) : copies
    const ambiguous = comparable.some(other => other.nature !== course.nature || other.scope !== course.scope ||
      other.credits !== course.credits || nameKey(other.name) !== nameKey(course.name))
    course.module = [...new Set(copies.map(c => c.module).filter(Boolean))].join(' / ')
    const result = (status: Status, evidence: string, earned = 0) => ({ ...course, status, evidence, earned })
    if (ambiguous) {
      course.nature = 'unknown'
      return result('review', '计划中同一课程号有不同的学分或课程要求')
    }
    if (course.official_status) {
      for (const grade of gradeByCode.get(codeKey(course.code)) ?? []) recognized.add(grade)
      const states = comparable.map(row => row.official_status)
      if (states.includes('complete')) return result('complete', '学校标记已修', course.credits)
      if (comparable.some(row => row.in_progress)) return result('review', '学校标记在修')
      if (states.includes('failed')) return result('failed', '学校标记未通过')
      if (states.every(status => status === 'missing')) return result('missing', '学校标记未修')
      return result('review', '请核对学校的修读状态')
    }
    if (!grades) return result('review', '成绩同步后核查')
    let matching = gradeByCode.get(codeKey(course.code)) ?? []
    const sameName = gradeByName.get(nameKey(course.name)) ?? []
    const byCode = matching.length > 0
    if (!byCode && sameName.length) {
      if (planByName.get(nameKey(course.name))?.length !== 1 || sameName.some(grade => codeKey(grade.course_code))) {
        return result('review', '有同名成绩，但课程号不同或有歧义')
      }
      matching = sameName
    }
    if (!matching.length) return result('missing', '成绩快照中没有此课')
    for (const grade of matching) recognized.add(grade)
    const passing = matching.filter(grade => verdict(grade.score) === 'pass')
    if (passing.length) {
      const earned = Math.max(0, ...passing.map(grade => {
        const value = compact(grade.credits)
        return /^\d{1,2}(\.\d{1,2})?$/u.test(value) ? Number(value) : 0
      }))
      if (earned < course.credits) return result('review', '成绩已通过，学分少于计划或未记载')
      return result('complete', byCode ? '课程号匹配 · 成绩通过' : '唯一同名 · 成绩通过', course.credits)
    }
    if (matching.every(grade => verdict(grade.score) === 'fail')) return result('failed', '成绩记录未通过')
    return result('review', '成绩未出，或需核对免修、替代等记录')
  })
  const unmatched = (grades ?? []).filter(grade => !recognized.has(grade) && verdict(grade.score) === 'pass')
  return { rows, unmatched }
}

export function summarizeCurriculum(plan: CurriculumPlan, rows: CourseCheck[]) {
  return (Object.keys(scopes) as Scope[]).map(scope => {
    const courses = rows.filter(row => row.scope === scope)
    const required = courses.filter(course => course.nature === 'required')
    const earned = (list: CourseCheck[]) => list.reduce((sum, row) => sum + row.earned, 0)
    const schoolRequired = plan.school_requirements?.find(item => item.scope === scope && item.nature === 'required')
    const schoolElective = plan.school_requirements?.find(item => item.scope === scope && item.nature === 'elective')
    const target = schoolElective?.target ?? plan.targets[scope] ?? null
    const elective = schoolElective?.earned ?? earned(courses.filter(course => course.nature === 'elective'))
    const notes = plan.notes.filter(note => note.scope === scope)
    return { scope, courses, required, requiredEarned: schoolRequired?.earned ?? earned(required),
      requiredTotal: schoolRequired?.target ?? required.reduce((sum, course) => sum + course.credits, 0),
      elective, target, notes, schoolGap: schoolElective?.remaining }
  }).filter(group => group.courses.length || group.target || group.notes.length)
}

export function recommendCourses(rows: CourseCheck[], groups: ReturnType<typeof summarizeCurriculum>, term: number | null) {
  const options = rows.filter(row => (row.status === 'missing' || row.status === 'failed') && (!term || !row.term || row.term <= term))
  const rank = (a: CourseCheck, b: CourseCheck) => (a.term ?? 99) - (b.term ?? 99) ||
    Number(b.status === 'failed') - Number(a.status === 'failed') || b.credits - a.credits || a.name.localeCompare(b.name, 'zh-CN')
  const required = options.filter(row => row.nature === 'required').sort(rank)
  const electives = groups.flatMap(group => {
    const gap = group.schoolGap ?? (group.target === null ? 0 : group.target - group.elective)
    if (gap <= 0) return []
    return options.filter(row => row.scope === group.scope && row.nature === 'elective').sort(rank)
      .map(row => ({ row, gap: Number(gap.toFixed(2)) }))
  })
  return { required, electives }
}
