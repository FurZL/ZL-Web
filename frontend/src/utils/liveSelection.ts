import type { CourseOption } from '@/api/preselection'
import { keyForSection } from './enrollmentReview.ts'

const states = ['已选', '待筛选', '未选上', '待核对'] as const
const limits = {
  code: 100, group: 100, course: 250, teacher: 250, time: 500, location: 500,
  credits: 16, capacity: 10, taken: 10, state: 8,
}

export type LiveRow = Record<keyof typeof limits, string> & { state: typeof states[number] }

export interface LiveSelectionSnapshot {
  term: string
  firstRound: boolean
  identity: 'verified' | 'missing' | 'conflict'
  complete: boolean
  rows: LiveRow[]
}

export interface LiveSelectionState {
  selection: LiveSelectionSnapshot | null
  active: boolean
  connected: boolean
  updatedAt: number
  note: string
}

export const emptySelectionState = (note = ''): LiveSelectionState => ({
  selection: null, active: false, connected: false, updatedAt: 0, note,
})

function fieldsOnly(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
}

function isRow(row: unknown): row is LiveRow {
  return fieldsOnly(row, Object.keys(limits)) && Object.entries(limits).every(([key, limit]) => {
    const field = row[key]
    return typeof field === 'string' && field.length <= limit && field === field.trim() &&
      !/[\x00-\x1f\x7f<>]/.test(field)
  }) && states.some(state => row.state === state)
}

// 两端只接收展示字段。不能将校方按钮、动作标识或账号混入实时记录。
export function parseLiveSelection(raw: unknown, term: string): LiveSelectionSnapshot | null {
  if (!/^20\d\d-[123]$/.test(term) || !fieldsOnly(raw, ['term', 'firstRound', 'identity', 'complete', 'rows']) ||
      raw.term !== term || typeof raw.firstRound !== 'boolean' || typeof raw.complete !== 'boolean' ||
      (raw.identity !== 'verified' && raw.identity !== 'missing') || !Array.isArray(raw.rows) || raw.rows.length > 60) return null

  const [year, semester] = term.split('-')
  const seen = new Set<string>()
  const rows: LiveRow[] = []
  for (const row of raw.rows) {
    if (!isRow(row) || !row.course || !/^[A-Za-z0-9_-]+$/.test(row.code) ||
        (row.credits && !/^\d+(?:\.\d+)?$/.test(row.credits)) ||
        !/^\d*$/.test(row.capacity) || !/^\d*$/.test(row.taken)) return null
    const prefix = '(' + year + '-' + (+year + 1) + '-' + semester + ')-' + row.code + '-'
    if (!row.group.startsWith(prefix) || !/^(?:\d{2}[A-Z]?|\d{4})$/.test(row.group.slice(prefix.length)) ||
        seen.has(row.group)) return null
    seen.add(row.group)
    // 原生桥、扩展和后端的键顺序不同，统一后才能判断内容是否确实有变化。
    const { code, group, course, teacher, time, location, credits, capacity, taken, state } = row
    rows.push({ code, group, course, teacher, time, location, credits, capacity, taken, state })
  }
  return { term, firstRound: raw.firstRound, identity: raw.identity, complete: raw.complete, rows }
}

// 学校没显示某个班次时，仅标记为待核对。即便列表完整，也不推断退课或落选。
export function compareLiveSelection(snapshot: LiveSelectionSnapshot, planned: CourseOption[]) {
  const key = (row: Pick<LiveRow, 'code' | 'group'>) => keyForSection(snapshot.term, row)
  const local = new Set(planned.map(key))
  const school = new Set(snapshot.rows.map(key))
  return {
    rows: snapshot.rows.map(row => ({ row, inPlan: local.has(key(row)) })),
    unmatched: planned.filter(course => !school.has(key(course))),
  }
}
