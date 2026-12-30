import { Capacitor, registerPlugin } from '@capacitor/core'
import type { CourseOption } from '@/api/preselection'
import type { SchoolRoute } from './schoolSchedule'
import { ensureSchoolSession, refreshSchoolSession } from './schoolSession'
import { compareSection, keyForSection, type EnrollmentLink, type ReviewResult, type SchoolRow } from './enrollmentReview'

export const nativeEnrollmentAvailable = Capacitor.getPlatform() === 'android' &&
  Capacitor.isPluginAvailable('SchoolEnrollment')

type Identifier = Pick<CourseOption, 'code' | 'group'>
type Section = Identifier & Pick<CourseOption, 'name' | 'teacher' | 'time' | 'location' | 'campus'> & { checkOnly: boolean }
interface NativeReview extends Identifier {
  row?: SchoolRow
  status: 'checked' | 'uncertain' | 'pending' | 'rejected' | 'unknown'
  reason: string
}

export const schoolEnrollment = registerPlugin<{
  open(options: { id: string; owner: string; route: SchoolRoute; term: string; courses: Section[]; target?: Identifier; syncOnly?: true; center?: true }):
    Promise<{ cancelled: true } | { id: string; term: string; results: NativeReview[]; selection?: unknown }>
  addListener(name: 'selectionChanged', callback: (data: { id: string; selection: unknown }) => void):
    Promise<{ remove: () => Promise<void> }>
  close(options: { id: string }): Promise<void>
}>('SchoolEnrollment')

// 仅传清单中的核对字段。登录、逐班确认和校方操作标识均留在独立原生窗口。
export async function openSchoolWindow(
  id: string, owner: string, route: SchoolRoute, term: string, list: CourseOption[], link: EnrollmentLink, course?: CourseOption,
) {
  const bySection = new Map<string, CourseOption>()
  const duplicates = new Set<string>()
  for (const c of list) {
    if (!c.code.trim() || !c.group.trim() || c.code.trim().length > 100 || c.group.trim().length > 100) continue
    const key = keyForSection(term, c)
    if (bySection.has(key)) duplicates.add(key)
    bySection.set(key, c)
  }
  for (const key of duplicates) bySection.delete(key)
  if (!bySection.size || (course && bySection.get(keyForSection(term, course))?.id !== course.id)) {
    return '无法唯一匹配课号和班号，请在学校官网核对。'
  }
  const courses = [...bySection.values()].map(c => ({
    code: c.code.trim(), group: c.group.trim(), name: c.name, teacher: c.teacher,
    time: c.time, location: c.location, campus: c.campus, checkOnly: !!link.feedback?.(c, term),
  }))
  const target = course ? { code: course.code.trim(), group: course.group.trim() } : undefined
  try { await ensureSchoolSession(owner) } catch (error) {
    return error instanceof Error ? error.message : '请先核对教务登录状态。'
  }
  const data = await schoolEnrollment.open({ id, owner, term, route, courses, target }).finally(refreshSchoolSession)
  if ('cancelled' in data) return '已返回清单。如曾发出申请，请先查学校记录。'
  if (data.id !== id || data.term !== term || !Array.isArray(data.results) || data.results.length > courses.length) throw new Error()
  const results = new Map<string, ReviewResult>()
  const queried = new Set<string>()
  for (const r of data.results) {
    const key = keyForSection(term, r)
    const c = bySection.get(key)
    if (!c || results.has(c.id) || (r.row && keyForSection(term, r.row) !== key) ||
      !['checked', 'uncertain', 'pending', 'rejected', 'unknown'].includes(r.status) ||
      (r.status === 'checked' && !r.row) || (r.status === 'pending' && r.row?.state !== '待筛选')) throw new Error()
    const result = compareSection(c, r.row && [r.row])
    if (r.status !== 'checked') {
      result.state = r.status === 'uncertain' ? '结果待核对' : r.status === 'pending' ? '待筛选'
        : r.status === 'rejected' ? '已拒绝' : '待核对'
      result.canApply = false
      if (!r.row || r.status === 'uncertain') result.details = [r.reason || '请查看学校申请记录']
    }
    queried.add(c.code.trim())
    results.set(c.id, result)
  }
  return { results, count: queried.size }
}
