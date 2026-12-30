<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AcademicNav from '@/components/schedule/AcademicNav.vue'
import { useDialog } from '@/composables/useDialog'
import { fetchSiteConfig, useSiteConfig } from '@/composables/useSiteConfig'
import { useAuthStore } from '@/stores/auth'
import { resumeOnlineSession } from '@/api/bootstrap'
import { CommitUnknownError } from '@/api/client'
import { useOfflineState } from '@/utils/offlineCache'
import {
  applyPendingCalendarOps,
  flushOfflineCalendarQueue,
  loadOfflineCalendarQueue,
} from '@/utils/offlineQueue'
import {
  loadOfflineAppointments,
  loadOfflineCalendar,
  loadOfflineSchedules,
  saveOfflineAppointments,
  saveOfflineCalendar,
  saveOfflineSchedules,
} from '@/utils/offlineSchedule'
import Step1Upload from '@/components/schedule/Step1Upload.vue'
import Step2Partner from '@/components/schedule/Step2Partner.vue'
import Step3Result from '@/components/schedule/Step3Result.vue'
import CalendarAgenda from '@/components/schedule/CalendarAgenda.vue'
import ScheduleInvitationDialog from '@/components/schedule/ScheduleInvitationDialog.vue'
import ScheduleSlotEditor from '@/components/schedule/ScheduleSlotEditor.vue'
import ScheduleImportDialog from '@/components/schedule/ScheduleImportDialog.vue'
import SchoolImportDialog from '@/components/schedule/SchoolImportDialog.vue'
import { schoolImport, schoolImportAvailable, schoolSlots, takeSchoolPdf, type SchoolRoute } from '@/utils/schoolSchedule'
import { ensureSchoolSession, refreshSchoolSession } from '@/utils/schoolSession'
import type { ScheduleUploadIntent } from '@/types'
import ScheduleGroupPanel from '@/components/schedule/ScheduleGroupPanel.vue'
import { DAYS, appendSchedulePeriod, calendarEntryGridPosition, mergeScheduleSlots, normalizeScheduleTiming, scheduleWeeks } from '@/components/schedule/calendar'
import ScheduleTimingEditor from '@/components/schedule/ScheduleTimingEditor.vue'
import {
  compareSchedules,
  cancelAppointment,
  createFixedAppointment,
  createManualSchedule,
  saveScheduleOrder,
  saveScheduleSlots, saveScheduleTiming,
  completeScheduleUpload,
  createScheduleUploadIntent,
  deleteSchedule,
  getAppointments, getCalendar, getAppointment,
  getMySchedules,
  getSharedSchedule,
  previewSchedulePdf,
  previewScheduleText,
  respondAppointment,
  setScheduleVisibility,
  updateScheduleMeta,
} from '@/api/schedule'
import type { CalendarEntry, AppointmentDetail, CompareFreeSlot, ScheduleCompareResult, ScheduleGroupMember, ScheduleRecord, ScheduleSlot, ScheduleTiming } from '@/types'
import {chaoxingSchedule2ics} from '@/utils/chaoxingPlug'



const step = ref(1)
const route = useRoute()
const auth = useAuthStore()
const { showToast, showConfirm } = useDialog()
const { scheduleConfig } = useSiteConfig()
const { isEffectivelyOffline } = useOfflineState()

// ---------- 我的课表 ----------
const mySchedules = ref<ScheduleRecord[]>([])
const activeSchedule = ref<ScheduleRecord | null>(null)
const loadingMine = ref(true)
const offlineBannerAt = ref<string | null>(null)
type ScheduleInput = { name: string; slots: ScheduleSlot[]; timing: ScheduleTiming }
type Preview = {
  id: string; owner: string; title: string; name: string; slots: ScheduleSlot[]
  notices?: string[]; extensionId?: string
}
const preview = ref<Preview | null>(null)
const importSaving = ref(false)
const importError = ref('')
const pendingCheck = ref<{ value: ScheduleInput; knownIds: Set<string> } | null>(null)
type DirectCreation = {
  owner: string; name: string; id: string; knownIds: Set<string>
  object?: Pick<ScheduleUploadIntent, 'bucket' | 'object_key'>
}
const pendingDirect = ref<DirectCreation | null>(null)
const canRetryDirect = ref(false)
const checkingDirect = ref(false)
let listVersion = 0
let disposed = false

function newRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

function openPreview(data: Omit<Preview, 'id' | 'owner'>, owner = auth.user?.id) {
  if (disposed || !owner || auth.user?.id !== owner || preview.value) return
  preview.value = { ...data, owner, id: newRequestId() }
  importError.value = ''
  pendingCheck.value = null
}

function selectSchedule(schedule: ScheduleRecord) {
  activeSchedule.value = schedule
  if (auth.user?.id) {
    try { localStorage.setItem('furzl_active_schedule:' + auth.user.id, schedule.id) } catch { /* 缓存不可写 */ }
  }
}

function updateShelf() {
  ++listVersion
  loadingMine.value = false
  if (auth.user?.id) void saveOfflineSchedules(auth.user.id, mySchedules.value)
}

function acceptCreated(record: ScheduleRecord) {
  const created = normalizeSchedule(record)
  mySchedules.value = [created, ...mySchedules.value.filter(s => s.id !== created.id)]
  selectSchedule(created)
  updateShelf()
  result.value = null
  step.value = 1
}

function normalizeSchedule(schedule: ScheduleRecord): ScheduleRecord {
  return {
    ...schedule,
    // 编辑接口是整表写回。保留用户原始行，展示层的折叠结果不能作为写入源。
    slots: schedule.slots ?? [],
    timing: normalizeScheduleTiming(schedule.timing),
  }
}

function scheduleLessonCount(schedule: ScheduleRecord) {
  return normalizeScheduleTiming(schedule.timing).periods.length
}

function usedLessonCount(schedule: ScheduleRecord) {
  return Math.max((schedule.slots ?? []).reduce((max, slot) => Math.max(max, slot.lesson_end), 0), 0)
}

function formatOfflineTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function applyScheduleList(rawItems: ScheduleRecord[]) {
  const schedules = rawItems.map(normalizeSchedule)
  mySchedules.value = schedules
  const firstCurrent = schedules.find(item => !item.is_archived) ?? schedules[0] ?? null
  let preferred: string | null = null
  try { preferred = localStorage.getItem('furzl_active_schedule:' + auth.user?.id) } catch { /* 仅用内存 */ }
  activeSchedule.value = schedules.find(item => item.id === preferred && !item.is_archived)
    ?? schedules.find(item => item.id === activeSchedule.value?.id && !item.is_archived) ?? firstCurrent
}

async function loadMine(silent = false) {
  const version = ++listVersion
  const owner = auth.user?.id
  const current = () => !disposed && version === listVersion && auth.user?.id === owner
  const hadData = mySchedules.value.length > 0
  if (!silent && !hadData) {
    loadingMine.value = true
  }

  // 优先秒开本机缓存，实现离线/弱网零白屏、零闪烁
  const cached = auth.user?.id ? await loadOfflineSchedules(auth.user.id) : null
  if (!current()) return
  if (!hadData && cached && cached.items.length) {
    applyScheduleList(cached.items)
    loadingMine.value = false
  }

  // 明确离线或离线冷启动态：直接停留在缓存课表，不发无意义超时请求
  if (isEffectivelyOffline.value) {
    if (cached && cached.items.length) {
      offlineBannerAt.value = formatOfflineTime(cached.savedAt)
    }
    loadingMine.value = false
    return
  }

  try {
    const data = await getMySchedules(true)
    if (!current()) return
    applyScheduleList(data.items)
    offlineBannerAt.value = null
    if (auth.user?.id) {
      void saveOfflineSchedules(auth.user.id, data.items)
    }
  } catch (e) {
    if (!current()) return
    if (cached && cached.items.length) {
      if (!mySchedules.value.length) applyScheduleList(cached.items)
      offlineBannerAt.value = formatOfflineTime(cached.savedAt)
    } else if (!silent) {
      showToast(e instanceof Error ? e.message : '课表加载失败')
    }
  } finally {
    if (current()) loadingMine.value = false
  }
}

async function retryOnlineSync() {
  loadingMine.value = true
  await resumeOnlineSession()
  await Promise.all([loadMine(true), loadAppointments(true)])
}

function validBrowserImport(value: unknown) {
  if (!value || typeof value !== 'object') return null
  const pending = value as { id?: unknown; targetOrigin?: unknown; schedule?: { name?: unknown; slots?: unknown } }
  if (typeof pending.id !== 'string' || pending.id.length > 64 || pending.targetOrigin !== window.location.origin) return null
  const schedule = pending.schedule
  if (!schedule || typeof schedule.name !== 'string') return null
  const slots = schoolSlots(schedule.slots)
  return slots ? { id: pending.id, schedule: { name: schedule.name.slice(0, 255), slots } } : null
}

const uploadStep = ref<InstanceType<typeof Step1Upload> | null>(null)
const schoolDialog = ref(schoolImportAvailable && route.query.import === 'school')
const schoolId = ref('')
const schoolError = ref('')
const readingSchoolPdf = ref(false)

function closeSchool() {
  schoolDialog.value = false
  schoolId.value = ''
  schoolError.value = ''
  readingSchoolPdf.value = false
}

function handleSchoolBack(event: Event) {
  if (!schoolDialog.value) return
  event.preventDefault()
  if (!schoolId.value) closeSchool()
}

function pickFile() {
  closeSchool()
  uploadStep.value?.openFile()
}

async function openSchool(route: SchoolRoute) {
  const owner = auth.user?.id
  if (!owner || schoolId.value || !schoolDialog.value || !schoolImportAvailable || preview.value
    || uploading.value || importSaving.value || isEffectivelyOffline.value) return
  const id = newRequestId()
  const current = () => !disposed && auth.user?.id === owner && schoolId.value === id
  schoolId.value = id
  schoolError.value = ''
  try {
    const allowPdf = scheduleConfig.value.file_import_enabled && !loadingMine.value
    await ensureSchoolSession(owner)
    if (!current()) return
    const result = await schoolImport.open({ id, owner, route, allowPdf })
    if (!current() || 'cancelled' in result) return
    if (result.id !== id) throw new Error('教务导入已过期，请重新读取。')
    if ('pdf' in result) {
      if (!allowPdf || !scheduleConfig.value.file_import_enabled) throw new Error('PDF 导入已关闭，请改用页面读取。')
      readingSchoolPdf.value = true
      const file = await takeSchoolPdf(id)
      if (!current()) return
      if (isEffectivelyOffline.value) throw new Error('当前离线，PDF 未发送。请联网后重新读取。')
      const data = await previewSchedulePdf(file)
      if (!current()) return
      const slots = schoolSlots(data.slots)
      if (!slots || new Set(slots.flatMap(slot => slot.weeks)).size < 2 || data.warnings.length) {
        throw new Error('PDF 中有课程无法完整识别或只包含一周，未保存。请重新查询整学期，或选“只读页面”。')
      }
      const term = data.suggested_name.match(/^(20\d{2})-(20\d{2})-([123]) 课表$/)
      if (term && result.term !== term[1] + '–' + term[2] + ' 第' + '一二三'[Number(term[3]) - 1] + '学期') {
        throw new Error('PDF 与查询的学期不一致，未保存。请在教务页重新查询后再读取。')
      }
      closeSchool()
      openPreview({
        title: '核对教务 PDF 课表',
        name: result.term + '课表',
        slots,
        notices: [term ? '小站已解析学校导出的 PDF。请核对周次和教室，确认后才会新建私有课表。'
          : 'PDF 中没有可核对的学期标题，已采用查询页的学期。请逐项核对后再保存。'],
      }, owner)
      return
    }
    const slots = schoolSlots(result.slots)
    if (!slots) {
      schoolError.value = '没有读到完整的课表，请重新查询全部周次。'
      return
    }
    closeSchool()
    openPreview({
      title: '核对教务课表',
      name: result.term ? result.term + '课表' : '浙江理工大学课表',
      slots,
      notices: ['请对照学校课表核对学期、周次和教室。当前只在手机上预览。'],
    }, owner)
  } catch (error) {
    if (current()) schoolError.value = error instanceof Error ? error.message : '无法打开教务窗口，请尝试文件导入。'
  } finally {
    void refreshSchoolSession()
    if (current()) {
      schoolId.value = ''
      readingSchoolPdf.value = false
    }
  }
}

function onScheduleExtensionMessage(event: MessageEvent) {
  if (event.source !== window || event.origin !== window.location.origin) return
  const message = event.data
  if (message?.source !== 'furzl-schedule-extension' || message.type !== 'SCHEDULE_IMPORT') return
  const imported = validBrowserImport(message.payload)
  if (!imported || preview.value || schoolDialog.value || uploading.value || creating.value || pendingDirect.value || importSaving.value) return
  openPreview({ ...imported.schedule, title: '确认导入教务课表', extensionId: imported.id })
}

function acknowledgeBrowserImport(importId: string) {
  window.postMessage({ source: 'furzl-schedule-page', type: 'ACK_IMPORT', id: importId }, window.location.origin)
}

onMounted(() => {
  void fetchSiteConfig(true)
  void loadMine()
  window.addEventListener('message', onScheduleExtensionMessage)
  window.addEventListener('furzl:native-back', handleSchoolBack)
  window.postMessage({ source: 'furzl-schedule-page', type: 'READY' }, window.location.origin)
})
onUnmounted(() => {
  disposed = true
  pendingDirect.value = null
  closeSchool()
  window.removeEventListener('furzl:native-back', handleSchoolBack)
  preview.value = null
  pendingCheck.value = null
  window.removeEventListener('message', onScheduleExtensionMessage)
})

watch(() => auth.user?.id, () => {
  ++listVersion
  closeSchool()
  pendingDirect.value = null
  uploadError.value = ''
  preview.value = null
  pendingCheck.value = null
  mySchedules.value = []
  activeSchedule.value = null
  if (auth.user?.id) void loadMine()
})

// ---------- 课表内的约定邀请 ----------
const appointments = ref<AppointmentDetail[]>([])
const appointmentLoading = ref(true)
const appointmentWorking = ref(false)
const appointmentError = ref('')
const selectedInvitation = ref<AppointmentDetail | null>(null)
const invitationError = ref('')
const gridInvitations = computed(() => appointments.value.filter(item => (
  item.mode === 'fixed'
  && item.status === 'pending'
  && item.viewer_participant.role === 'invitee'
  && item.viewer_participant.status === 'invited'
  && !item.is_group
)))
const groupInvitations = computed(() => appointments.value.filter(item => item.is_group && ['pending', 'confirmed'].includes(item.status)))
const invitationSchedules = computed(() => mySchedules.value.filter(item => !item.is_archived))

const focusInvitationId = ref<string | null>(null)
const focusedGroupId = ref<string | null>(null)
const focusInvitation = computed(() => (
  focusInvitationId.value
    ? appointments.value.find(item => item.id === focusInvitationId.value) ?? null
    : null
))
const focusWeek = computed(() => focusInvitation.value?.fixed?.week ?? null)
const focusAt = computed(() => typeof route.query.focusAt === 'string' ? route.query.focusAt : '')

interface CalendarFocus {
  week: number
  weekday: number
  start: number
  end: number
  key: string
}
const calendarFocus = ref<CalendarFocus | null>(null)

function focusCalendarEntry(entry: CalendarEntry) {
  step.value = 1
  const schedule = activeSchedule.value
  if (!schedule) {
    showToast('课表还没加载好，请稍后再试')
    return
  }
  if (!schedule.timing.term_start) {
    showToast('先在「作息设置」里填写学期第一周周一，才能定位到具体周')
    return
  }
  const position = calendarEntryGridPosition(entry, schedule.timing)
  if (!position) {
    showToast('这条日程不在当前学期的周次范围内')
    return
  }
  calendarFocus.value = {
    ...position,
    key: `${entry.id}-${Date.now()}`,
  }
  showToast(`已定位到第 ${position.week} 周 ${DAYS[position.weekday]}第 ${position.start}${position.end > position.start ? `–${position.end}` : ''} 节`)
}

watch(
  () => [route.query.focusInvitation, route.query.focusAt] as const,
  ([id]) => {
    if (typeof id !== 'string' || !id) return
    step.value = 1
    focusInvitationId.value = id
  },
  { immediate: true },
)

let focusedGroupTimer: ReturnType<typeof setTimeout> | null = null
watch(
  [focusInvitation, () => step.value],
  async ([invitation]) => {
    if (!invitation?.is_group || step.value !== 1) return
    await nextTick()
    const element = document.querySelector<HTMLElement>(`[data-group-invitation-id="${invitation.id}"]`)
    if (!element) return
    element.scrollIntoView({ block: 'center', behavior: 'smooth' })
    element.focus({ preventScroll: true })
    focusedGroupId.value = invitation.id
    if (focusedGroupTimer !== null) clearTimeout(focusedGroupTimer)
    focusedGroupTimer = setTimeout(() => {
      if (focusedGroupId.value === invitation.id) focusedGroupId.value = null
      focusedGroupTimer = null
    }, 1800)
  },
)

const calendarEntries = ref<CalendarEntry[]>([])
let generation = 0
async function loadAppointments(silent = false) {
  const version = ++generation
  const uid = auth.user?.id
  const pendingOps = uid ? await loadOfflineCalendarQueue(uid) : []
  if (version !== generation) return

  // 优先秒开本机缓存日程与约定（叠加离线待同步变更）
  if (uid && (!appointments.value.length || !calendarEntries.value.length || isEffectivelyOffline.value)) {
    const [cachedMeals, cachedCal] = await Promise.all([
      loadOfflineAppointments(uid),
      loadOfflineCalendar(uid),
    ])
    if (version !== generation) return
    if (cachedMeals?.items.length) appointments.value = cachedMeals.items
    calendarEntries.value = applyPendingCalendarOps(cachedCal?.items ?? [], pendingOps)
  }

  if (isEffectivelyOffline.value) {
    appointmentError.value = ''
    appointmentLoading.value = false
    return
  }

  if (!silent && !calendarEntries.value.length) {
    appointmentLoading.value = true
  }
  try {
    // 联网时先静默回放断网期间暂存的个人日程变更
    if (uid && pendingOps.length) {
      await flushOfflineCalendarQueue(uid)
      if (version !== generation) return
    }
    const [meals, calendar] = await Promise.all([getAppointments(), getCalendar()])
    if (version !== generation) return
    const remainingOps = uid ? await loadOfflineCalendarQueue(uid) : []
    if (version !== generation) return
    const newlyConfirmed = meals.items.find(m => m.status === 'confirmed' && appointments.value.some(old => old.id===m.id && old.status !== 'confirmed'))
    if (newlyConfirmed) showToast(newlyConfirmed.title + '已约定，已加入我的日程')
    appointments.value = meals.items
    calendarEntries.value = applyPendingCalendarOps(calendar.items, remainingOps)
    appointmentError.value = ''
    if (uid) {
      void saveOfflineAppointments(uid, meals.items)
      void saveOfflineCalendar(uid, calendar.items)
    }
    window.dispatchEvent(new CustomEvent('schedule-notices-changed'))
  } catch (error) {
    if (version !== generation) return
    if (uid) {
      const [cachedMeals, cachedCal, latestOps] = await Promise.all([
        loadOfflineAppointments(uid),
        loadOfflineCalendar(uid),
        loadOfflineCalendarQueue(uid),
      ])
      if (version !== generation) return
      if (cachedMeals?.items.length) appointments.value = cachedMeals.items
      calendarEntries.value = applyPendingCalendarOps(cachedCal?.items ?? [], latestOps)
    }
    if (!isEffectivelyOffline.value && !silent) {
      appointmentError.value = error instanceof Error ? error.message : '邀请加载失败'
    }
  } finally {
    if (version === generation) appointmentLoading.value = false
  }
}

let poll: ReturnType<typeof setInterval> | null = null
function refreshVisible() {
  if (!document.hidden && !isEffectivelyOffline.value && !appointmentWorking.value && !appointmentLoading.value) {
    void loadAppointments(true)
  }
}
function onOnlineResumed() {
  void fetchSiteConfig(true)
  void loadMine(true)
  void loadAppointments(true)
}
onMounted(() => {
  void loadAppointments()
  poll = setInterval(refreshVisible, 30000)
  window.addEventListener('focus', refreshVisible)
  window.addEventListener('furzl-online-resumed', onOnlineResumed)
  document.addEventListener('visibilitychange', refreshVisible)
})
onUnmounted(() => {
  if (poll !== null) {
    clearInterval(poll)
    poll = null
  }
  if (focusedGroupTimer !== null) {
    clearTimeout(focusedGroupTimer)
    focusedGroupTimer = null
  }
  window.removeEventListener('focus', refreshVisible)
  window.removeEventListener('furzl-online-resumed', onOnlineResumed)
  document.removeEventListener('visibilitychange', refreshVisible)
})

function replaceAppointment(updated: AppointmentDetail) {
  const index = appointments.value.findIndex(item => item.id === updated.id)
  if (index === -1) appointments.value.unshift(updated)
  else appointments.value[index] = updated
}

function openInvitation(id: string) {
  selectedInvitation.value = appointments.value.find(item => item.id === id) ?? null
  invitationError.value = ''
}

async function respondInvitation(id: string, accepted: boolean, scheduleId?: string) {
  if (appointmentWorking.value) return
  appointmentWorking.value = true
  invitationError.value = ''
  try {
    const updated = await respondAppointment(id, accepted, scheduleId)
    ++generation
    replaceAppointment(updated)
    selectedInvitation.value = updated
    showToast(updated.status === 'confirmed' ? '约定已确认，已加入参与者日程' : accepted ? '已接受，等待其他成员回应' : '已婉拒这次约定')
    await loadAppointments()
    if (updated.status !== 'pending') selectedInvitation.value = null
  } catch (error) {
    invitationError.value = error instanceof Error ? error.message : '处理约定失败'
  } finally {
    appointmentWorking.value = false
  }
}

async function cancelInvitation(id: string) {
  if (!(await showConfirm('取消这次约定后，参与者已写入的日程也会移除。确定继续吗？'))) return
  if (appointmentWorking.value) return
  appointmentWorking.value = true
  invitationError.value = ''
  try {
    const updated = await cancelAppointment(id)
    ++generation
    replaceAppointment(updated)
    selectedInvitation.value = null
    showToast('约定已取消')
    await loadAppointments()
  } catch (error) {
    invitationError.value = error instanceof Error ? error.message : '取消约定失败'
  } finally {
    appointmentWorking.value = false
  }
}

const creating = ref(false)
const saving = ref(false)
const editError = ref('')
const editing = ref<{ schedule: ScheduleRecord; index: number | null; initial: ScheduleSlot } | null>(null)
const timingEditing = ref<ScheduleRecord | null>(null)
const timingSaving = ref(false)
const timingError = ref('')
const timingAdding = ref(false)
const slotMoving = ref(false)
const metaSaving = ref(false)

/** 后端返回的整份课表统一落到列表与当前课表，避免两处 revision 漂移。 */
function applyScheduleUpdate(updated: ScheduleRecord) {
  const normalized = normalizeSchedule(updated)
  mySchedules.value = mySchedules.value.map(item => item.id === normalized.id ? normalized : item)
  if (activeSchedule.value?.id === normalized.id) activeSchedule.value = normalized
  updateShelf()
  result.value = null
  return normalized
}

async function createBlank(name: string) {
  const owner = auth.user?.id
  if (!owner || creating.value || uploading.value || pendingDirect.value || preview.value) return
  if (isEffectivelyOffline.value) return showToast('当前离线，请联网后再新建课表')
  creating.value = true
  try {
    await submitDirect({ owner, name, id: newRequestId(), knownIds: new Set(mySchedules.value.map(s => s.id)) })
  } finally { creating.value = false }
}

// 空表和 ICS / TXT 没有预览弹窗。回执不明时留在课表架，只保留原创建标识或对象键。
async function submitDirect(entry: DirectCreation) {
  const current = () => !disposed && auth.user?.id === entry.owner
  if (!current()) return
  uploadError.value = ''
  try {
    const record = entry.object
      ? await completeScheduleUpload(entry.object, entry.name)
      : await createManualSchedule(entry.name, undefined, undefined, entry.id)
    if (!current()) return
    pendingDirect.value = null
    acceptCreated(record)
    if (entry.object) showToast('已导入 ' + record.slots.length + ' 条，默认仅自己可见')
  } catch (error) {
    if (!current()) return
    if (error instanceof CommitUnknownError) {
      pendingDirect.value = entry
      await verifyDirect(entry)
    } else {
      pendingDirect.value = null
      uploadError.value = error instanceof Error ? error.message : '无法新建课表'
    }
  }
}

async function verifyDirect(entry: DirectCreation) {
  const current = () => !disposed && auth.user?.id === entry.owner && pendingDirect.value?.id === entry.id
  canRetryDirect.value = false
  uploadError.value = '正在核对「' + entry.name + '」的保存结果…'
  try {
    const { items } = await getMySchedules(true)
    if (!current()) return
    const format = entry.object ? entry.name.split('.').pop()?.toLowerCase() : 'manual'
    const matches = items.filter(s => !entry.knownIds.has(s.id) && s.original_name === entry.name && s.format === format)
    if (!matches.length) {
      canRetryDirect.value = true
      uploadError.value = '在线课表架暂未找到「' + entry.name + '」，可以重试本次保存。'
      return
    }
    pendingDirect.value = null
    const record = matches[0]
    if (matches.length === 1 && !record.is_public && !record.is_archived && (entry.object || !record.slots.length)) {
      uploadError.value = ''
      acceptCreated(record)
      showToast('课表架中已找到「' + entry.name + '」，请核对内容')
    } else {
      applyScheduleList(items)
      updateShelf()
      uploadError.value = '课表架出现同名记录，请核对后再继续。'
    }
  } catch {
    if (current()) uploadError.value = '无法确认「' + entry.name + '」是否已保存，请联网后核对。'
  }
}

async function resumeDirect() {
  const entry = pendingDirect.value
  if (!entry || checkingDirect.value || uploading.value || creating.value || entry.owner !== auth.user?.id) return
  checkingDirect.value = true
  try {
    if (canRetryDirect.value) await submitDirect(entry)
    else await verifyDirect(entry)
  } finally { checkingDirect.value = false }
}

async function discardDirect() {
  if (checkingDirect.value || !pendingDirect.value) return
  const id = pendingDirect.value.id
  if (await showConfirm('这次保存可能已完成。放弃核对后请先检查课表架，避免重复导入。')) {
    if (pendingDirect.value?.id !== id || checkingDirect.value) return
    pendingDirect.value = null
    uploadError.value = ''
    void loadMine()
  }
}

function closeImport() {
  if (importSaving.value) return
  const current = preview.value
  if (current?.extensionId) acknowledgeBrowserImport(current.extensionId)
  preview.value = null
  importError.value = ''
  if (pendingCheck.value) {
    showToast('保存状态待核对，请先检查课表架')
    pendingCheck.value = null
    void loadMine()
  }
}

function completeImport(current: Preview, created: ScheduleRecord) {
  if (disposed || current.owner !== auth.user?.id || preview.value?.id !== current.id) return
  acceptCreated(created)
  if (current.extensionId) acknowledgeBrowserImport(current.extensionId)
  preview.value = null
  pendingCheck.value = null
  showToast(`已导入 ${created.slots.length} 条，默认仅自己可见`)
}

function matchesDraft(record: ScheduleRecord, value: ScheduleInput) {
  if (record.format !== 'manual' || record.original_name !== value.name || record.is_public ||
      record.is_archived || record.slots.length !== value.slots.length) return false
  const timing = record.timing
  if (timing.term_start !== value.timing.term_start ||
      JSON.stringify(timing.periods) !== JSON.stringify(value.timing.periods)) return false
  return record.slots.every((slot, i) => {
    const expected = value.slots[i]
    return slot.name === expected.name && slot.location === expected.location &&
      (slot.kind ?? 'course') === (expected.kind ?? 'course') &&
      (slot.campus ?? '') === (expected.campus ?? '') && slot.weekday === expected.weekday &&
      slot.lesson_start === expected.lesson_start && slot.lesson_end === expected.lesson_end &&
      slot.weeks.join(',') === expected.weeks.join(',')
  })
}

async function checkImport() {
  const current = preview.value
  const pending = pendingCheck.value
  if (!current || !pending || importSaving.value || current.owner !== auth.user?.id) return
  importSaving.value = true
  importError.value = '正在在线核对课表架…'
  try {
    // 不能用离线快照证明刚才的写操作是否成功。
    const { items } = await getMySchedules(true)
    if (disposed || preview.value?.id !== current.id || auth.user?.id !== current.owner) return
    const added = items.filter(s => !pending.knownIds.has(s.id))
    const matches = added.filter(s => matchesDraft(s, pending.value))
    if (matches.length === 1) {
      completeImport(current, matches[0])
    } else if (added.some(s => s.original_name === pending.value.name)) {
      importError.value = '有多条或内容不同的同名课表，请返回课表架核对，避免重复保存。'
    } else {
      pendingCheck.value = null
      importError.value = '刚才的保存没有回执，在线课表架暂未发现新表。可以用本次导入标识重试。'
    }
  } catch {
    importError.value = '暂时无法确认是否已保存，联网后请先核对保存结果。'
  } finally {
    importSaving.value = false
  }
}

async function saveImport(value: ScheduleInput & { importId: string }) {
  const current = preview.value
  if (!current || current.id !== value.importId || importSaving.value || pendingCheck.value) return
  if (current.owner !== auth.user?.id || disposed) return
  if (isEffectivelyOffline.value) {
    importError.value = '当前离线，请联网后再保存'
    return
  }
  const knownIds = new Set(mySchedules.value.map(s => s.id))
  importSaving.value = true
  importError.value = ''
  try {
    const created = await createManualSchedule(value.name, value.slots, value.timing, current.id)
    completeImport(current, created)
  } catch (error) {
    if (disposed || preview.value?.id !== current.id || auth.user?.id !== current.owner) return
    if (error instanceof CommitUnknownError) pendingCheck.value = { value, knownIds }
    else importError.value = error instanceof Error ? error.message : '课表导入失败，请重试'
  } finally {
    importSaving.value = false
  }
  if (pendingCheck.value) await checkImport()
}

function openEditor(index: number | null, weekday: number, lesson: number, week: number | null) {
  const schedule = activeSchedule.value
  if (!schedule || slotMoving.value) return
  const initial: ScheduleSlot = index === null ? {
    kind: 'event', name: '', location: '', campus: null, weekday,
    lesson_start: lesson, lesson_end: lesson, weeks: week === null ? [] : [week],
  } : { kind: 'course', ...schedule.slots[index] }
  editing.value = { schedule, index, initial: { ...initial, weeks: [...initial.weeks] } }
  editError.value = ''
}

async function persistEdit(slot: ScheduleSlot | null) {
  const context = editing.value
  if (!context || saving.value) return
  const slots = [...context.schedule.slots]
  if (context.index === null) {
    if (!slot) return
    slots.push(slot)
  } else if (slot) slots[context.index] = slot
  else slots.splice(context.index, 1)
  saving.value = true
  editError.value = ''
  try {
    applyScheduleUpdate(await saveScheduleSlots(context.schedule.id, slots, context.schedule.revision))
    editing.value = null
    showToast(slot ? '已保存，日程会参与忙闲计算' : '已删除')
  } catch (error) {
    editError.value = error instanceof Error ? error.message : '保存失败，请重试'
  } finally { saving.value = false }
}

function openTimingEditor() {
  if (!activeSchedule.value) return
  const schedule = normalizeSchedule(activeSchedule.value)
  activeSchedule.value = schedule
  mySchedules.value = mySchedules.value.map(item => item.id === schedule.id ? schedule : item)
  timingEditing.value = schedule
  timingError.value = ''
}

async function persistTiming(timing: ScheduleTiming) {
  const schedule = timingEditing.value
  if (!schedule || timingSaving.value) return
  timingSaving.value = true
  timingError.value = ''
  try {
    applyScheduleUpdate(await saveScheduleTiming(schedule.id, timing, schedule.revision))
    timingEditing.value = null
    showToast('作息已保存，课表与约饭会使用新时间')
  } catch (error) {
    timingError.value = error instanceof Error ? error.message : '作息保存失败，请重试'
  } finally { timingSaving.value = false }
}

/** 网格底部“添加一节”：按当前作息规则追加，并沿用 revision 校验。 */
async function addGridLesson() {
  const schedule = activeSchedule.value
  if (!schedule || timingAdding.value || slotMoving.value) return
  const nextTiming = appendSchedulePeriod(normalizeScheduleTiming(schedule.timing))
  if (!nextTiming) {
    showToast('当天剩余时间不足，无法再加一节')
    return
  }
  timingAdding.value = true
  try {
    applyScheduleUpdate(await saveScheduleTiming(schedule.id, nextTiming, schedule.revision))
    const added = nextTiming.periods[nextTiming.periods.length - 1]
    showToast(`已添加第 ${nextTiming.periods.length} 节 ${added[0]}–${added[1]}`)
  } catch (error) {
    showToast(error instanceof Error ? error.message : '添加节次失败，请重试')
  } finally { timingAdding.value = false }
}

/** 拖动课程/日程或拉伸结束节次后保存；先乐观更新，失败回滚并提示。 */
async function moveSlot(index: number, weekday: number, lessonStart: number, lessonEnd: number) {
  const schedule = activeSchedule.value
  if (!schedule || slotMoving.value || timingAdding.value) return
  const existing = schedule.slots[index]
  if (!existing) return
  if (existing.weekday === weekday && existing.lesson_start === lessonStart && existing.lesson_end === lessonEnd) return
  const slots = schedule.slots.map((slot, i) => (i === index
    ? { ...slot, weekday, lesson_start: lessonStart, lesson_end: lessonEnd }
    : slot))
  const previous = schedule
  const optimistic: ScheduleRecord = { ...schedule, slots }
  activeSchedule.value = optimistic
  mySchedules.value = mySchedules.value.map(item => item.id === schedule.id ? optimistic : item)
  slotMoving.value = true
  try {
    applyScheduleUpdate(await saveScheduleSlots(schedule.id, slots, schedule.revision))
    const range = lessonStart === lessonEnd ? `第 ${lessonStart} 节` : `第 ${lessonStart}–${lessonEnd} 节`
    showToast(`已更新到${DAYS[weekday]}${range}`)
  } catch (error) {
    if (activeSchedule.value?.id === schedule.id) activeSchedule.value = previous
    mySchedules.value = mySchedules.value.map(item => item.id === schedule.id ? previous : item)
    showToast(error instanceof Error ? error.message : '移动失败，请重试')
  } finally { slotMoving.value = false }
}

// ---------- 课表架：命名与存档 ----------
async function renameSchedule(schedule: ScheduleRecord, name: string) {
  const trimmed = name.trim()
  if (!trimmed || metaSaving.value) return
  if (trimmed === (schedule.original_name ?? '')) return
  metaSaving.value = true
  try {
    applyScheduleUpdate(await updateScheduleMeta(schedule.id, { original_name: trimmed }))
    showToast('课表已命名')
  } catch (error) {
    showToast(error instanceof Error ? error.message : '命名失败，请重试')
  } finally { metaSaving.value = false }
}

async function archiveSchedule(schedule: ScheduleRecord) {
  if (metaSaving.value) return
  metaSaving.value = true
  try {
    applyScheduleUpdate(await updateScheduleMeta(schedule.id, { is_archived: true }))
    if (activeSchedule.value?.id === schedule.id) {
      activeSchedule.value = mySchedules.value.find(item => !item.is_archived) ?? null
    }
    showToast('已存档到历史课表，可随时恢复')
  } catch (error) {
    showToast(error instanceof Error ? error.message : '存档失败，请重试')
  } finally { metaSaving.value = false }
}

async function restoreSchedule(schedule: ScheduleRecord) {
  if (metaSaving.value) return
  metaSaving.value = true
  try {
    applyScheduleUpdate(await updateScheduleMeta(schedule.id, { is_archived: false }))
    showToast('已恢复到课表架')
  } catch (error) {
    showToast(error instanceof Error ? error.message : '恢复失败，请重试')
  } finally { metaSaving.value = false }
}

async function reorderSchedules(ids: string[]) {
  if (metaSaving.value) return
  metaSaving.value = true
  try {
    const data = await saveScheduleOrder(ids)
    mySchedules.value = data.items.map(normalizeSchedule)
    if (activeSchedule.value) {
      activeSchedule.value = mySchedules.value.find(item => item.id === activeSchedule.value!.id) ?? null
    }
    showToast('课表顺序已保存')
  } catch (error) {
    showToast(error instanceof Error ? error.message : '排序保存失败，正在重新加载')
    await loadMine()
  } finally { metaSaving.value = false }
}

// ---------- 上传 ----------
const uploading = ref(false)
const uploadError = ref('')

async function parseHarToIcsFile(file: File): Promise<File | null> {
  try {
    const icsText = chaoxingSchedule2ics(await file.text())
    return new File([icsText], 'schedule.ics', {
      type: 'text/calendar',
      lastModified: Date.now(),
    })
  } catch (error) {
    uploadError.value = error instanceof Error ? error.message : 'HAR 解析失败'
    return null
  }
}
async function uploadFile(f: File) {
  const owner = auth.user?.id
  const current = () => !disposed && auth.user?.id === owner
  if (uploading.value || creating.value || pendingDirect.value || preview.value || schoolDialog.value || !owner) return
  const name = f.name.toLowerCase()
  if (!/\.(pdf|csv|html?|ics|txt|har)$/.test(name)) {
    uploadError.value = '仅支持 .ics / .txt / .pdf / .csv / .html / .har 文件'
    return
  }
  if (isEffectivelyOffline.value) {
    uploadError.value = '当前离线，请联网后再导入'
    return
  }
  uploading.value = true
  uploadError.value = ''

  if (name.endsWith('.har')) {
    const converted = await parseHarToIcsFile(f)
    if (!converted) {
      uploading.value = false
      return
    }
    f = converted
  }

  // fetch发送到cos
  try {
    if (/\.(pdf|csv|html?)$/.test(name)) {
      const pdf = name.endsWith('.pdf')
      const data = await (pdf ? previewSchedulePdf(f) : previewScheduleText(f))
      openPreview({
        name: data.suggested_name || '导入课表',
        slots: data.slots,
        title: pdf ? '确认导入 PDF 课表' : '确认导入 HTML / CSV 课表',
        notices: data.warnings,
      }, owner)
      return
    }
    const knownIds = new Set(mySchedules.value.map(s => s.id))
    const intent = await createScheduleUploadIntent(f.name, f.size)
    if (!current()) return
    const put = await fetch(intent.upload_url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: f,
    })
    if (!current()) return
    if (!put.ok) throw new Error('文件上传到存储失败，请重试')
    await submitDirect({
      owner, name: f.name, id: newRequestId(), knownIds,
      object: { bucket: intent.bucket, object_key: intent.object_key },
    })

  } catch (error) {
    if (current()) uploadError.value = error instanceof Error ? error.message : '课表导入失败'
  } finally {
    uploading.value = false
  }
}

// ---------- 分享 / 删除 ----------
async function toggleShare(s: ScheduleRecord) {
  try {
    const updated = normalizeSchedule(await setScheduleVisibility(s.id, !s.is_public))
    const idx = mySchedules.value.findIndex((x) => x.id === s.id)
    if (idx >= 0) mySchedules.value[idx] = updated
    if (activeSchedule.value?.id === s.id) activeSchedule.value = updated
  } catch (e) {
    showToast(e instanceof Error ? e.message : '操作失败')
  }
}

async function removeSchedule(s: ScheduleRecord) {
  if (!(await showConfirm(`确定删除课表「${s.original_name ?? '未命名'}」吗？`))) return
  try {
    await deleteSchedule(s.id)
    mySchedules.value = mySchedules.value.filter((x) => x.id !== s.id)
    if (activeSchedule.value?.id === s.id) {
      activeSchedule.value = mySchedules.value.find(item => !item.is_archived) ?? null
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : '删除失败')
  }
}

// ---------- 对比对象 ----------
const partnerName = ref('')
const partnerSearching = ref(false)
const partnerError = ref('')
const partner = ref<ScheduleRecord | null>(null)
watch(partnerName, () => { partner.value = null; result.value = null })

async function searchPartner() {
  const q = partnerName.value.trim()
  if (!q || partnerSearching.value) return
  partnerSearching.value = true
  partnerError.value = ''
  partner.value = null
  try {
    const found = await getSharedSchedule(q)
    if (partnerName.value.trim() === q) partner.value = normalizeSchedule(found)
  } catch (e) {
    partnerError.value = e instanceof Error ? e.message : '未找到该用户公开的课表'
  } finally {
    partnerSearching.value = false
  }
}

// ---------- 对比结果 ----------
const comparing = ref(false)
const compareError = ref('')
const result = ref<ScheduleCompareResult | null>(null)
const compareWeek = ref<number | null>(null)
const activeGroupId = ref<string | null>(null)
const groupCompareLoading = ref(false)
let compareSequence = 0

async function runCompare(week: number | null = null) {
  if (!activeSchedule.value || !partner.value) return
  activeGroupId.value = null
  meetupInvite.value = null
  meetupError.value = ''
  comparing.value = true
  compareError.value = ''
  compareWeek.value = week
  result.value = null
  const sequence = ++compareSequence
  try {
    // 每次重新读取已保存课表，尊重圈友撤销公开及最新日程。
    const [mine, shared] = await Promise.all([getMySchedules(), getSharedSchedule(partner.value.owner!.username)])
    if (sequence !== compareSequence) return
    const schedules = mine.items.map(normalizeSchedule)
    const current = schedules.find(s => s.id === activeSchedule.value?.id)
    if (!current) throw new Error('当前课表已删除，请重新选择')
    activeSchedule.value = current
    mySchedules.value = schedules
    partner.value = normalizeSchedule(shared)
    const compared = await compareSchedules(current.slots, partner.value.slots, week)
    if (sequence !== compareSequence) return
    result.value = compared
    step.value = 3
  } catch (e) {
    if (sequence !== compareSequence) return
    compareError.value = e instanceof Error ? e.message : '对比失败'
  } finally {
    if (sequence === compareSequence) comparing.value = false
  }
}

// ---------- 从比较结果发起固定时间约定 ----------
const meetupInvite = ref<AppointmentDetail | null>(null)
const meetupInviting = ref(false)
const meetupError = ref('')

async function inviteMeetup(payload: { free: CompareFreeSlot; week: number; title: string }) {
  if (!activeSchedule.value || !partner.value?.owner || meetupInviting.value) return
  meetupInviting.value = true
  meetupError.value = ''
  try {
    const created = await createFixedAppointment({
      schedule_id: activeSchedule.value.id,
      invitee_username: partner.value.owner.username,
      title: payload.title,
      week: payload.week,
      weekday: payload.free.weekday,
      lesson_start: payload.free.lesson_start,
      lesson_end: payload.free.lesson_end,
    })
    meetupInvite.value = created
    showToast('约定邀请已发送，对方同意后会加入双方日程')
  } catch (e) {
    meetupError.value = e instanceof Error ? e.message : '约定邀请发送失败'
  } finally {
    meetupInviting.value = false
  }
}

async function refreshMeetupInvite() {
  if (!meetupInvite.value) return
  try {
    const latest = await getAppointment(meetupInvite.value.id)
    meetupInvite.value = latest
    if (latest.status === 'confirmed') showToast('对方已同意，约定已加入双方日程')
  } catch (e) {
    meetupError.value = e instanceof Error ? e.message : '刷新约定状态失败'
  }
}

interface GroupComparePayload {
  groupId: string
  groupName: string
  member: ScheduleGroupMember
  week: number | null
  myScheduleId: string
}

async function compareGroupMember(payload: GroupComparePayload) {
  if (groupCompareLoading.value) return
  const mine = mySchedules.value.find((item) => item.id === payload.myScheduleId && !item.is_archived)
  if (!mine) {
    showToast('找不到共享给群组的课表，请重新选择共享课表')
    return
  }
  if (!payload.member.slots.length) {
    showToast('对方还没有共享可对比的课表')
    return
  }
  groupCompareLoading.value = true
  compareError.value = ''
  result.value = null
  try {
    const compared = await compareSchedules(mine.slots, payload.member.slots, payload.week)
    partner.value = {
      id: payload.member.schedule_id ?? `group-${payload.member.user_id}`,
      revision: 0,
      original_name: payload.member.schedule_name ?? `${payload.member.display_name}的课表`,
      format: 'group',
      slots: mergeScheduleSlots(payload.member.slots),
      timing: normalizeScheduleTiming(payload.member.timing),
      is_public: false,
      is_archived: false,
      created_at: null,
      expires_at: null,
      owner: {
        id: payload.member.user_id,
        username: payload.member.username,
        display_name: payload.member.display_name,
      },
    }
    result.value = compared
    compareWeek.value = payload.week
    activeGroupId.value = payload.groupId
    activeSchedule.value = mine
    step.value = 3
  } catch (e) {
    showToast(e instanceof Error ? e.message : '群组对比失败')
  } finally {
    groupCompareLoading.value = false
  }
}
</script>

<template>
  <div class="mx-auto max-w-[1440px] px-4 py-5 sm:py-8">
    <AcademicNav active="schedule" />
    <div class="flex flex-wrap items-end justify-between gap-5">
      <div>
        <h1 class="font-display text-2xl font-bold tracking-tight text-ink sm:text-3xl">我的课表</h1>
        <p class="mt-2 max-w-xl text-sm leading-6 text-sub">在「选课」里试排课程，不影响正式课表。</p>
      </div>
      <div class="hidden rounded-2xl border-2 border-ink bg-honey-soft px-5 py-3 text-right shadow-[4px_5px_0_var(--shadow)] sm:block">
        <p class="text-[11px] font-hand text-sub">当前模式</p>
        <p class="mt-0.5 font-display text-sm font-bold text-ink">{{ step === 1 ? '我的课表' : step === 2 ? '寻找搭子' : '对比结果' }}</p>
      </div>
    </div>

    <!-- 步骤指示 -->
    <div class="mt-8 flex max-w-2xl items-center gap-2 text-sm">
      <template v-for="(label, i) in ['导入课表', '选择对象', '查看结果']" :key="label">
        <div class="flex shrink-0 items-center gap-2">
          <span
            class="flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold border-2 transition"
            :class="step > i + 1
              ? 'bg-mint-soft border-ink text-ink'
              : step === i + 1
                ? 'bg-honey border-ink text-ink shadow-[2px_3px_0_var(--shadow)]'
                : 'bg-white text-faint border-[#C4D6D0]'"
          >
            {{ i + 1 }}
          </span>
          <span class="hidden sm:inline" :class="step === i + 1 ? 'font-bold text-ink' : 'text-faint'">{{ label }}</span>
        </div>
        <span v-if="i < 2" class="h-0 min-w-6 flex-1 border-t-2 border-dashed border-[#C4D6D0] sm:min-w-12"></span>
      </template>
    </div>

    <!-- 离线缓存提示（轻量静默条，联网后自动淡出） -->
    <div v-if="offlineBannerAt || isEffectivelyOffline" class="note-card pinned mb-5 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm">
      <div class="min-w-0">
        <p class="font-bold text-ink text-[13px]">当前离线 · 课表与日程可正常离线查看</p>
        <p class="text-xs text-sub mt-0.5">
          {{ offlineBannerAt ? `上次同步于 ${offlineBannerAt}，` : '' }}恢复网络后会自动静默更新。
        </p>
      </div>
      <button type="button" class="btn-sm-primary shrink-0" :disabled="loadingMine" @click="retryOnlineSync">重新同步</button>
    </div>

    <!-- Step 1 -->
    <SchoolImportDialog v-if="schoolDialog" :busy="!!schoolId" :error="schoolError" :reading-pdf="readingSchoolPdf"
      :offline="isEffectivelyOffline" :allow-file="scheduleConfig.file_import_enabled && !loadingMine"
      @close="closeSchool" @open="openSchool" @file="pickFile" />
    <Step1Upload
      ref="uploadStep"
      v-if="step === 1"
      :schedules="mySchedules"
      :active-schedule="activeSchedule"
      :loading="loadingMine"
      :creating="creating"
      :uploading="uploading"
      :pending-creation="pendingDirect ? (canRetryDirect ? 'retry' : 'check') : null"
      :checking-creation="checkingDirect"
      :upload-error="uploadError"
      :adding-lesson="timingAdding"
      :slot-moving="slotMoving"
      :meta-saving="metaSaving"
      :invitations="gridInvitations"
      :focus-invitation-id="focusInvitation && !focusInvitation.is_group ? focusInvitation.id : null"
      :focus-week="focusWeek"
      :focus-at="focusAt"
      :focus-record="calendarFocus"
      :calendar-entries="calendarEntries"
      :file-import-enabled="scheduleConfig.file_import_enabled"
      :public-share-enabled="scheduleConfig.public_share_enabled"
      @select="selectSchedule"
      @toggle-share="toggleShare"
      @remove="removeSchedule"
      @upload="uploadFile"
      @school="schoolDialog = true"
      @verify-creation="resumeDirect"
      @discard-creation="discardDirect"
      @create="createBlank"
      @edit="openEditor"
      @reload="loadMine"
      @clear-error="uploadError = ''"
      @timing="openTimingEditor"
      @next="step = 2"
      @move="moveSlot"
      @add-lesson="addGridLesson"
      @rename="renameSchedule"
      @archive="archiveSchedule"
      @restore="restoreSchedule"
      @reorder="reorderSchedules"
      @invitation="openInvitation"
    />
    <template v-if="step === 1">
    <CalendarAgenda :entries="calendarEntries" :appointments="appointments" @refresh="loadAppointments" @focus="focusCalendarEntry" />
    <section v-if="groupInvitations.length" class="mt-6 border-t-2 border-dashed border-[#C4D6D0] pt-5">
      <h2 class="font-display text-lg font-bold text-ink">群组邀约</h2>
      <button v-for="invitation in groupInvitations" :key="invitation.id"
        :data-group-invitation-id="invitation.id"
        class="note-card mt-2.5 flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left text-sm"
        :class="{ 'pinned': focusedGroupId === invitation.id }"
        @click="openInvitation(invitation.id)">
        <span class="font-bold text-ink">{{ invitation.title }}</span><span class="text-sub">{{ invitation.status === 'confirmed' ? '已确认' : invitation.viewer_participant.status === 'invited' ? '待你回应' : '等待成员回应' }} · {{ invitation.fixed ? new Date(invitation.fixed.starts_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '' }}</span>
      </button>
    </section>
    </template>

    <!-- Step 2 -->
    <template v-else-if="step === 2">
      <Step2Partner
        v-model:partner-name="partnerName"
        :partner="partner"
        :partner-searching="partnerSearching"
        :partner-error="partnerError"
        :compare-error="compareError"
        :comparing="comparing"
        @search="searchPartner"
        @back="step = 1"
        @compare="runCompare"
      />
      <ScheduleGroupPanel
        :join-enabled="scheduleConfig.group_join_enabled"
        :schedules="mySchedules"
        :initial-group-id="activeGroupId"
        :comparing="groupCompareLoading"
        :invite-enabled="scheduleConfig.fixed_invite_enabled"
        @compare="compareGroupMember"
        @created="(appointment) => { replaceAppointment(appointment); selectedInvitation = appointment; void loadAppointments() }"
      />
    </template>

    <!-- Step 3 -->
    <Step3Result
      v-else
      :my-schedule="activeSchedule"
      :partner="partner"
      :result="result"
      :week="compareWeek"
      :loading="comparing"
      :error="compareError"
      :invite="meetupInvite"
      :inviting="meetupInviting"
      :invite-error="meetupError"
      :invite-enabled="scheduleConfig.fixed_invite_enabled"
      @week="runCompare"
      @back="step = 2"
      @invite="inviteMeetup"
      @refresh-invite="refreshMeetupInvite"
    />
    <ScheduleInvitationDialog
      v-if="selectedInvitation"
      :invitation="selectedInvitation"
      :schedules="invitationSchedules"
      :active-schedule="activeSchedule"
      :saving="appointmentWorking"
      :error="invitationError"
      @close="!appointmentWorking && (selectedInvitation = null)"
      @respond="respondInvitation"
      @cancel="cancelInvitation"
    />
    <ScheduleSlotEditor v-if="editing" :initial="editing.initial" :editing="editing.index !== null"
      :saving="saving" :error="editError" :term-weeks="scheduleWeeks(editing.schedule.slots)"
      :max-lesson="scheduleLessonCount(editing.schedule)"
      @close="!saving && (editing = null)" @save="persistEdit" @remove="persistEdit(null)" />
    <ScheduleTimingEditor v-if="timingEditing" :initial="timingEditing.timing" :saving="timingSaving" :error="timingError"
      :used-lesson="usedLessonCount(timingEditing)"
      @close="!timingSaving && (timingEditing = null)" @save="persistTiming" />
    <ScheduleImportDialog v-if="preview" :key="preview.id"
      :import-id="preview.id" :initial-name="preview.name" :slots="preview.slots"
      :existing-names="mySchedules.map(item => item.original_name?.trim() || '')"
      :title="preview.title" :notices="preview.notices" :checking="!!pendingCheck"
      :saving="importSaving || loadingMine" :error="importError"
      @close="closeImport" @check="checkImport" @save="saveImport" />
  </div>
</template>
