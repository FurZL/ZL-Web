import { Capacitor, registerPlugin } from '@capacitor/core'
import { ensureSchoolSession, refreshSchoolSession } from '@/utils/schoolSession'
import type { SchoolRoute } from '@/utils/schoolSchedule'

type AcademicRequest = { owner: string; route: SchoolRoute; type: 'grades' | 'curriculum' }
type AcademicResult = { cancelled: true } | { pdf: true; id: string }
const academic = registerPlugin<{ open(request: AcademicRequest): Promise<AcademicResult> }>('SchoolAcademic')

export const academicAvailable = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('SchoolAcademic')
  && !import.meta.env.VITE_PLANNER_FIXTURE && import.meta.env.VITE_PLANNER_READ_ONLY !== 'true'

export async function openAcademic(request: AcademicRequest) {
  if (!academicAvailable || !request.owner) {
    throw new Error('请先在教务账号管理确认学校账号并重新连接。')
  }
  await ensureSchoolSession(request.owner)
  try {
    return await academic.open(request)
  } finally {
    void refreshSchoolSession()
  }
}
