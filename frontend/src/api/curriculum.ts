import { requestForm } from './client'
import type { CurriculumPlan } from '@/lib/curriculum'

export function previewCurriculum(file: File) {
  const form = new FormData()
  form.append('file', file)
  return requestForm<CurriculumPlan>('/educlient/curriculum-preview', form)
}
