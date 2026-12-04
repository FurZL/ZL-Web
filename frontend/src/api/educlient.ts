import { request } from './client'

export interface EduGrade {
  year: string
  semester: string
  course_code: string
  course_name: string
  credits: string
  score: string
  grade_point: string
}

export interface GradeSnapshot {
  owner_id: string
  revision: number
  synced_at: string | null
  grades: EduGrade[]
}

export function loadGradeSnapshot() {
  return request<GradeSnapshot>({ method: 'GET', url: '/educlient/grade-snapshot' })
}

export function saveGradeSnapshot(owner_id: string, base_revision: number, school_binding: string, grades: EduGrade[]) {
  return request<GradeSnapshot>({
    method: 'PUT', url: '/educlient/grade-snapshot', data: { owner_id, base_revision, school_binding, grades },
  })
}
