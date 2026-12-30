import type { ScheduleSlot } from '@/types'
import type { LiveSelectionSnapshot } from '@/utils/liveSelection'
import { readCachedCatalog, writeCachedCatalog } from '@/utils/catalogCache'
import { getOfflineCacheUserId } from '@/utils/offlineCache'
import { request, requestConditional } from './client'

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

export type CenterNotice = SelectionNotice & {
  phase?: 'open' | 'upcoming' | 'unknown'
  round?: number | null
  starts_at?: string | null
  ends_at?: string | null
}

export interface PrivateSelection {
  owner_id: string
  term: string
  revision: number
  synced_at: string | null
  selection: LiveSelectionSnapshot | null
}
const selectionUrl = (term: string) => base + '/selection/' + encodeURIComponent(term)

export function readSelection(term: string, signal: AbortSignal, after?: number) {
  return request<PrivateSelection>({ method: 'GET', url: selectionUrl(term), signal,
    params: after === undefined ? undefined : { after }, timeout: 25_000 }, live)
}

export function writeSelection(term: string, owner_id: string, base_revision: number, selection: LiveSelectionSnapshot | null) {
  const data = { owner_id, base_revision }
  return request<PrivateSelection>({
    method: selection ? 'PUT' : 'DELETE', url: selectionUrl(term),
    data: selection ? { ...data, selection, confirmed: true } : data,
  }, live)
}

export function listSelectionNotices() {
  return request<{ items: CenterNotice[]; active_term?: string | null; as_of?: string; sync_note: string; checked_at: string | null }>(
    { method: 'GET', url: base + '/notices' }, live,
  )
}

export async function getCourseCatalog(term: string): Promise<{ notice: SelectionNotice; courses: CourseOption[] }> {
  const ownerId = getOfflineCacheUserId()
  const cached = ownerId ? await readCachedCatalog(ownerId, term) : null
  const result = await requestConditional<{ notice: SelectionNotice; courses: CourseOption[] }>(
    { method: 'GET', url: base + '/catalog/' + encodeURIComponent(term), timeout: 45_000 },
    cached?.etag ? { etag: cached.etag, cachedData: { notice: cached.notice, courses: cached.courses } } : {},
  )
  if (!result.notModified && ownerId && result.etag && result.data) {
    void writeCachedCatalog(ownerId, term, result.etag, result.data.notice, result.data.courses)
  }
  return result.data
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
