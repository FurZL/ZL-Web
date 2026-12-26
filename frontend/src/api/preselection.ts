import type { ScheduleSlot } from '@/types'
import { request } from './client'

export interface CourseOption {
  id: string
  code: string
  name: string
  group: string
  teacher: string
  campus: string
  credits: string
  capacity?: number
  time: string
  location: string
  category: string
  audience: string
  slots: ScheduleSlot[]
  warning: string
}

export interface SelectionNotice {
  term: string
  title: string
  url: string
  published_on: string
  attachment: string
  attachment_url: string
  sheet_name: string
  manual: boolean
  retained_from: string
  rounds: string[]
  revision: number
  course_count: number
  updated_at: string
  warnings: string[]
}

export interface StudyPlan {
  owner_id: string
  revision: number
  term: string
  course_ids: string[]
  courses: CourseOption[]
  updated_at: string | null
}

const base = '/educlient/preselection'
const live = { networkOnly: true }

export function listSelectionNotices() {
  return request<{ items: SelectionNotice[]; sync_note: string; checked_at: string | null }>(
    { method: 'GET', url: base + '/notices' }, live,
  )
}

export function getCourseCatalog(term: string) {
  return request<{ notice: SelectionNotice; courses: CourseOption[] }>(
    { method: 'GET', url: base + '/catalog/' + encodeURIComponent(term), timeout: 45_000 }, live,
  )
}

export function getStudyPlan(term: string) {
  return request<StudyPlan>({ method: 'GET', url: base + '/plan/' + encodeURIComponent(term) }, live)
}

export function saveStudyPlan(data: {
  owner_id: string
  term: string
  base_revision: number
  catalog_revision: number
  course_ids: string[]
}) {
  const { term, ...body } = data
  return request<StudyPlan>({
    method: 'PUT', url: base + '/plan/' + encodeURIComponent(term), data: body,
  }, live)
}
