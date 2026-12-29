<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useGradeSync } from '@/stores/gradeSync'
import { selectionTermLabel, type PlannedQuery } from '@/utils/preselection'
import { nativeEnrollmentAvailable, schoolEnrollment } from '@/utils/schoolEnrollment'
import { useSchoolRoute, ensureSchoolSession, refreshSchoolSession } from '@/utils/schoolSession'
import { parseLiveSelection, type LiveSelectionSnapshot } from '@/utils/liveSelection'
import { type CourseOption, type CenterNotice } from '@/api/preselection'
import CourseMark from './preselection/CourseMark.vue'
import SchoolCourseList from './preselection/SchoolCourseList.vue'
import CenterRoster from './preselection/CenterRoster.vue'
import { compareSection, keyForSection, applicationState, eligible, roundWarning,
  type EnrollmentLink, type SchoolRow, type ReviewResult } from '@/utils/enrollmentReview'

const props = defineProps<{ active?: boolean; bulletin?: CenterNotice; courseQuery?: PlannedQuery; reviewing?: boolean }>()
const emit = defineEmits<{ backToPlan: []; clearPlan: [] }>()

interface CourseView {
  state: 'closed' | 'open' | 'empty' | 'category' | 'unknown' | 'school'
  term?: string
  firstRound?: boolean
  round?: number
  pages?: { id: string; name: string }[]
  withdrawals?: { id: string; code: string; group: string }[]
  accountHint?: string
  selection?: unknown
  notice: string
  search: string
  categories: { id: string; name: string; selected: boolean }[]
  rows: SchoolRow[]
}
const auth = useAuthStore()
const syncOnly = ref(false)
const readOnly = computed(() => import.meta.env.VITE_PLANNER_READ_ONLY === 'true' || syncOnly.value)
const supportsLive = ref(false)
const supportsCenter = ref(false)
const canSync = !import.meta.env.VITE_PLANNER_FIXTURE && import.meta.env.VITE_PLANNER_READ_ONLY !== 'true'
const nativeBusy = ref(false)
const nativeRecords = shallowRef<LiveSelectionSnapshot | null>(null)
const schoolRoute = useSchoolRoute(() => auth.user?.id || '')
let nativeRequest = ''
const withdrawal = ref('')
let receiveLive: ((selection: unknown, note?: string) => void) | undefined
const grade = useGradeSync()
const ready = ref(false)
const supportsReview = ref(false)
const linked = ref(false)
const id = ref(crypto.randomUUID?.() ?? '')
const route = ref<'direct' | 'webvpn'>(grade.route)
const view = shallowRef<CourseView | null>(null)
const roster = computed(() => nativeEnrollmentAvailable ? nativeRecords.value :
  supportsCenter.value && view.value?.term && !readOnly.value ? parseLiveSelection(view.value.selection, view.value.term) : null)
const notice = computed(() => {
  const term = view.value?.term || nativeRecords.value?.term
  return !term || props.bulletin?.term === term ? props.bulletin : undefined
})
const supportsApply = ref(false)
const run = ref(crypto.randomUUID?.() ?? '')
const decision = ref<HTMLDialogElement>()
const request = shallowRef<{ course: CourseOption; term: string; category: string; row?: SchoolRow }>()
const locked = ref(new Map<string, ReviewResult>())
const message = ref('')
const sending = shallowRef<{ row: SchoolRow; term: string }>()
const preparedId = ref('')
const acknowledge = ref(false)
const details = computed(() => {
  const job = request.value
  return job?.row ? compareSection(job.course, [job.row]).details : []
})
const changed = computed(() => details.value.some(text => text.includes('变更提示')))
let consentTimer: ReturnType<typeof setTimeout> | undefined
let sendTimer: ReturnType<typeof setTimeout> | undefined
function feedback(c: Pick<CourseOption, 'code' | 'group'>, semester: string) {
  return locked.value.get(keyForSection(semester, c))
}
function remember(c: Pick<CourseOption, 'code' | 'group'>, semester: string, receipt: ReviewResult) {
  if (['待筛选', '已选', '结果待核对', '已拒绝'].includes(receipt.state)) {
    locked.value.set(keyForSection(semester, c), { ...receipt, canApply: false })
  }
}
function dismiss() {
  clearTimeout(consentTimer)
  if (request.value && !request.value.row) {
    window.postMessage({ source: 'furzl-enrollment-page', type: 'cancel-review', id: id.value, run: run.value }, location.origin)
  }
  decision.value?.close()
  request.value = undefined
  message.value = ''
  acknowledge.value = false
  run.value = crypto.randomUUID?.() ?? ''
}
function pause(reason: string) {
  clearTimeout(consentTimer)
  message.value = reason
}
function prepare(course: CourseOption, semester: string, event: MouseEvent) {
  if (!event.isTrusted || !linked.value || !supportsApply.value || props.reviewing || request.value ||
    sending.value || !view.value?.search || view.value.term !== semester || feedback(course, semester)) return
  confirming.value = term.value = ''
  schoolQuery.value = course.code.trim()
  request.value = { course, term: semester, category: link.value.category }
  decision.value?.showModal()
  consentTimer = setTimeout(() => pause('学校查询超时，本次没有申请。请关闭后重新核对。'), 20000)
}
function acceptLookup(rows: SchoolRow[]) {
  const job = request.value
  if (!job || job.row || message.value) return
  const matches = rows.filter(r => r.code === job.course.code.trim() && r.group === job.course.group.trim())
  const row = matches[0]
  if (matches.length !== 1 || !row.id || row.action !== 'enroll' || !eligible(row) ||
      !view.value?.rows.some(r => r.id === row.id && r.action === 'enroll') ||
      link.value.term !== job.term || link.value.category !== job.category) {
    const result = compareSection(job.course, rows)
    remember(job.course, job.term, result)
    pause('无法确认当前教学班可申请，本次未提交。' + [result.state, ...result.details].join(' · '))
    return
  }
  preparedId.value = row.id
  request.value = { ...job, row }
  clearTimeout(consentTimer)
  consentTimer = setTimeout(() => pause('本次确认已过期，请重新核对教学班。'), 60000)
}
// 只有扩展捕获到用户的真实确认点击才执行选课。业务层只维护回执，不发选课请求。
function dispatch(row: SchoolRow, event: MouseEvent) {
  if (!event.isTrusted || !view.value?.term || sending.value) return
  confirming.value = ''
  sending.value = { row, term: view.value.term }
  remember(row, view.value.term, { state: '结果待核对', details: ['请在学校窗口完成确认，未收到回执前不要重复申请。'] })
  clearTimeout(sendTimer)
  sendTimer = setTimeout(() => {
    sending.value = undefined
    status.value = '未收到明确回执，请核对学校记录，不要重复申请。'
  }, 15000)
  if (request.value) dismiss()
}
function updateReceipts(snapshot: CourseView) {
  if (!snapshot.term || !locked.value.size) return
  for (const row of snapshot.rows) {
    const previous = feedback(row, snapshot.term)
    if (!previous) continue
    if (snapshot.rows.filter(other => other.code === row.code && other.group === row.group).length !== 1) continue
    if (row.state === '结果待核对' && ['已选', '待筛选'].includes(previous.state)) {
      remember(row, snapshot.term, { state: '结果待核对', details: ['当前班次的回执已变化，请核实学校选课信息，不要重复申请。'] })
      continue
    }
    const state = applicationState(row)
    if (!['已选', '待筛选', '已拒绝'].includes(state)) continue
    const note = state === '待筛选' ? '学校已受理，待筛选。结果公布后再导入课表。'
      : state === '已选' ? '学校已确认选上，请核实正式课表。' : '学校未受理，请查看校方提示。'
    remember(row, snapshot.term, { state, details: [note] })
  }
}
function stopSending() {
  clearTimeout(sendTimer)
  sending.value = undefined
}
const link = computed<EnrollmentLink>(() => ({
  id: id.value, ready: ready.value, linked: linked.value, supportsReview: supportsReview.value && !syncOnly.value,
  supportsLive: supportsLive.value, startLive, stopLive,
  native: nativeEnrollmentAvailable, supportsApply: supportsApply.value && !syncOnly.value, run: run.value, prepare, feedback, remember,
  busy: !!request.value || !!sending.value,
  state: view.value?.state, term: view.value?.term ?? '', search: !!view.value?.search,
  category: view.value?.categories.filter(c => c.selected).map(c => c.id).join(',') ?? '',
}))
defineExpose({ link })
const status = ref('')
const error = ref('')
const term = ref('')
const schoolQuery = ref(props.courseQuery?.code ?? '')
const confirming = ref('')
const planned = computed(() => props.courseQuery?.planned)
const matchingRow = computed(() => {
  const p = planned.value
  if (!p?.code || !p.group || schoolQuery.value !== props.courseQuery?.code) return
  const matches = view.value?.rows.filter(row => row.code === p.code && row.group === p.group)
  if (matches?.length === 1) return matches[0].id
})
const searchRevision = ref(0)
const official = computed(() => (route.value === 'direct' ? 'https://jwglxt.zstu.edu.cn' : 'https://jwglxt-443.webvpn.zstu.edu.cn') +
  '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html?gnmkdm=N253512&layout=default')
const hints = {
  school: '请在学校窗口处理当前提示，完成后这里会自动更新。',
  closed: '学校当前未开放选课。', empty: '学校页面显示当前没有可选课程。',
  category: '可以按学校提供的分类或查询条件查看课程。', unknown: '当前学校页面还没有可识别的课程列表，可在学校窗口查看通知、查询或展开教学班。', open: '',
}
let timer: ReturnType<typeof setTimeout> | undefined
function send(type: string) {
  window.postMessage({ source: 'furzl-enrollment-page', type, id: id.value }, location.origin)
}
function startLive(line: 'webvpn' | 'campus', receive: (selection: unknown, note?: string) => void) {
  receiveLive = receive
  if (!linked.value) {
    route.value = line === 'campus' ? 'direct' : 'webvpn'
    syncOnly.value = true
    connect()
  }
}
function stopLive() {
  receiveLive = undefined
  if (syncOnly.value) disconnect()
  else if (linked.value) send('stop-live')
}
function disconnect() {
  if (nativeRequest) void schoolEnrollment.close({ id: nativeRequest }).catch(() => {})
  nativeRequest = ''
  nativeBusy.value = false
  nativeRecords.value = null
  withdrawal.value = ''
  receiveLive = undefined
  syncOnly.value = false
  dismiss()
  stopSending()
  locked.value.clear()
  preparedId.value = ''
  clearTimeout(timer)
  send('end')
  linked.value = false
  view.value = null
  term.value = status.value = error.value = ''
  confirming.value = ''
  id.value = crypto.randomUUID?.() ?? ''
}
function waitForPage() {
  clearTimeout(timer)
  timer = setTimeout(() => {
    status.value = '学校页面尚未就绪，可打开学校窗口查看进度。'
  }, 45000)
}
function connect() {
  linked.value = true
  status.value = '正在连接本机浏览器中的教务系统…'
  error.value = ''
  waitForPage()
}
async function enterCenter() {
  const owner = auth.user?.id
  if (!owner || nativeBusy.value || !nativeEnrollmentAvailable) return
  const key = crypto.randomUUID().replace(/-/g, '')
  nativeRequest = key
  nativeBusy.value = true
  nativeRecords.value = null
  error.value = ''
  try {
    await ensureSchoolSession(owner)
    if (nativeRequest !== key || owner !== auth.user?.id) return
    const reply = await schoolEnrollment.open({ id: key, owner, route: schoolRoute.value, term: 'current', courses: [], center: true })
    if (nativeRequest !== key || owner !== auth.user?.id) return
    if ('cancelled' in reply) { status.value = '已返回小站。如有操作，请在「我的已选」核对。'; return }
    if (reply.id !== key || reply.term !== 'current') throw new Error()
    const snap = parseLiveSelection(reply.selection, (reply.selection as { term?: string })?.term || '')
    nativeRecords.value = snap?.complete && snap.identity === 'verified' ? snap : null
    status.value = nativeRecords.value ? '' : '暂未取得完整的学校记录，请重新连接核实。'
  } catch (e) {
    if (nativeRequest === key) error.value = e instanceof Error && e.message ? e.message : '学校连接未确认，请核实后再操作。'
  } finally {
    if (nativeRequest === key) {
      nativeBusy.value = false
      nativeRequest = ''
      void refreshSchoolSession()
    }
  }
}
function receive(event: MessageEvent) {
  if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'furzl-enrollment-extension') return
  const m = event.data
  if (m.event === 'ready') {
    ready.value = true
    supportsReview.value = m.review === true
    supportsApply.value = m.apply === true
    supportsLive.value = m.live === true
    supportsCenter.value = m.center === true
    return
  }
  if (!linked.value || m.id !== id.value) return
  if (m.event === 'review-result') {
    if (props.reviewing) schoolQuery.value = m.code
    if (request.value && m.run === run.value && m.code === request.value.course.code.trim() && Array.isArray(m.rows)) acceptLookup(m.rows)
    return
  }
  if (m.event === 'review-end') {
    if (request.value && m.run === run.value && !request.value.row && !message.value) pause('学校页面发生变化或未返回有效结果，本次没有申请。')
    return
  }
  if (m.event === 'sent') {
    if (sending.value?.row.id === m.item) stopSending()
    if (view.value) updateReceipts(view.value)
    return
  }
  if (m.event === 'action-error') {
    withdrawal.value = ''
    const attempt = sending.value
    if (attempt && m.reason === 'stale') locked.value.delete(keyForSection(attempt.term, attempt.row))
    stopSending()
    error.value = '学校页面已变化，请刷新列表后重新选择。'
    return
  }
  error.value = ''
  if (m.event === 'checking' || m.event === 'reading') {
    receiveLive?.(null, '正在连接教务，请保持学校窗口打开。')
    view.value = null
    confirming.value = ''
    status.value = m.event === 'checking' ? '正在检查学校登录状态…' : '正在读取学校选课页面…'
    waitForPage()
  } else if (m.event === 'waiting') {
    receiveLive?.(null, '请在学校窗口完成登录和验证。')
    clearTimeout(timer)
    view.value = null
    confirming.value = ''
    status.value = '请在学校窗口完成验证，选课中心会继续连接。'
  } else if (m.event === 'view') {
    clearTimeout(timer)
    const { selection, ...rest } = m.view
    receiveLive?.(selection)
    view.value = supportsCenter.value && !readOnly.value ? { ...rest, selection } : rest
    if (view.value) updateReceipts(view.value)
    const job = request.value
    if (job?.row && (job.term !== link.value.term || job.category !== link.value.category ||
        !view.value?.rows.some(r => r.id === job.row?.id && r.action === 'enroll'))) {
      pause('学校页面的班次、账号或可选状态已变化。已取消本次确认，请重新核对。')
    }
    if (preparedId.value && !view.value?.rows.some(r => r.id === preparedId.value)) preparedId.value = ''
    if (!view.value?.rows.some(r => r.id === confirming.value && r.action === 'enroll')) confirming.value = ''
    status.value = ''
  } else if (m.event === 'closed' || m.event === 'error') {
    disconnect()
    if (m.event === 'closed') error.value = '学校窗口已关闭。'
    else if (m.reason === 'school-session') error.value = '请先在教务账号管理确认学校账号并重新连接。'
    else if (m.reason === 'identity') error.value = '当前学校账号与本机绑定学号不符，请核对学校账号。'
    else if (m.reason === 'account-changed') error.value = '学校账号信息发生变化，已断开连接。请核对后重新连接。'
    else error.value = '未能连接学校窗口，请检查扩展并重新连接。'
  }
}
watch(() => auth.user?.id, () => {
  disconnect()
  schoolQuery.value = ''
}, { flush: 'sync' })
watch(() => grade.route, value => { if (!linked.value) route.value = value })
watch(() => props.courseQuery, value => {
  confirming.value = term.value = ''
  schoolQuery.value = value?.code ?? ''
})
watch([schoolQuery, term], () => { confirming.value = '' })
watch(() => props.reviewing, active => {
  if (active) {
    confirming.value = term.value = ''
    emit('clearPlan')
  }
})
onMounted(() => {
  window.addEventListener('message', receive)
  window.addEventListener('pagehide', disconnect)
  send('ping')
})
onBeforeUnmount(() => {
  disconnect()
  window.removeEventListener('message', receive)
  window.removeEventListener('pagehide', disconnect)
})
</script>

<template>
  <section class="glass-card enrollment" aria-labelledby="enrollment-heading" :data-enrollment-id="id" :data-owner="auth.user?.id" :data-route="route" :data-read-only="readOnly" :data-course-center="supportsCenter && !syncOnly">
    <dialog ref="decision" aria-labelledby="section-title" @cancel.prevent="dismiss"
      class="m-auto max-h-[90dvh] w-[min(94vw,30rem)] overflow-auto rounded-3xl bg-paper p-5 text-ink shadow-xl backdrop:bg-black/40 sm:p-6">
      <template v-if="request">
        <h3 id="section-title" class="text-lg font-bold">核对并申请 · {{ request.course.name }}</h3>
        <p class="mt-1 text-sm text-sub">{{ selectionTermLabel(request.term) }} · {{ view?.accountHint || '请核对学校账号' }}</p>
        <p v-if="message" class="my-4 text-sm leading-6" role="alert">{{ message }}</p>
        <template v-else-if="request.row">
          <div class="mt-4 space-y-1 rounded-2xl bg-mint-soft p-4 text-sm leading-6 [overflow-wrap:anywhere]">
            <p class="font-bold">{{ request.row.course }} · {{ request.row.code }} · {{ request.row.group }}</p>
            <p>{{ [request.row.teacher, request.row.time, request.row.campus, request.row.location].filter(Boolean).join(' · ') }}</p>
            <p>校方状态 · {{ request.row.state }}</p>
          </div>
          <div v-if="details.length" class="mt-3 rounded-xl bg-honey-soft p-3 text-sm leading-6">
            <p v-for="detail in details" :key="detail">{{ detail }}</p>
          </div>
          <label v-if="changed" class="mt-3 flex items-start gap-2 text-sm">
            <input v-model="acknowledge" type="checkbox" class="mt-1">我已核对变更，按学校当前信息申请
          </label>
          <p class="mt-3 text-sm leading-6">确认后将向学校申请一次。如需再次确认，请在校方页面完成。</p>
        </template>
        <p v-else class="my-4" role="status">正在重新核对课号和教学班，尚未申请…</p>
        <div class="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" class="btn-ghost" autofocus @click="dismiss">{{ message ? '返回清单' : '取消' }}</button>
          <button v-if="request.row && !message" type="button" class="btn-primary" data-enrollment-action="enroll"
            :data-item="request.row.id" data-prepared="true" :disabled="changed && !acknowledge"
            @click="dispatch(request.row, $event)">确认向学校申请此班</button>
        </div>
      </template>
    </dialog>
    <header class="center-head">
      <span class="center-mark"><CourseMark /></span>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id="enrollment-heading" tabindex="-1" class="center-title">选课中心</h2>
          <span class="round" v-if="view?.round">学校当前第 {{ view.round }} 轮</span>
          <span v-else-if="notice?.round" class="round">通知 · 第 {{ notice.round }} 轮{{ notice.phase === 'open' ? '开放时段' : '即将开放' }}</span>
        </div>
        <div class="headline">
          <span v-if="view?.term || notice">{{ selectionTermLabel(view?.term || notice?.term || '') }}</span>
          <span v-else>浙江理工大学</span>
          <span v-if="notice" class="hidden sm:inline">公告目录 {{ notice.course_count }} 班</span>
          <span v-if="notice?.ends_at && notice.phase === 'open' && (!view?.round || view.round === notice.round)">通知截止 {{ new Date(notice.ends_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) }}</span>
        </div>
      </div>
      <button v-if="!planned && !readOnly" type="button" aria-label="查看我的预选清单" class="btn-ghost checklist" @click="emit('backToPlan')">
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true">
          <rect x="3.5" y="3.5" width="13" height="14.5" rx="2"/><rect x="7" y="2" width="6" height="4" rx="1.5" fill="var(--card)"/><path d="m7 11 2 2 4-4"/>
        </svg>
        预选清单
      </button>
    </header>
    <p v-if="syncOnly" class="intro">正在同步已选。停止同步后可重新连接选课。</p>
    <p v-else-if="readOnly" class="intro">只读模式，仅查课，不选退。</p>
    <p v-else-if="!linked" class="intro">选课、退课均需逐班确认。</p>
    <div v-if="nativeEnrollmentAvailable" class="mt-3 flex flex-wrap items-center gap-2">
      <select v-model="schoolRoute" class="input min-w-0 !w-auto flex-1 !px-2 text-sm sm:flex-none" aria-label="选课线路" :disabled="nativeBusy">
        <option value="webvpn">校外 WebVPN</option><option value="campus">校内直连</option>
      </select>
      <button type="button" class="btn-primary !px-3" :disabled="nativeBusy || reviewing" @click="enterCenter">{{ readOnly ? '体验选课中心（只读）' : '进入选课中心' }}</button>
      <p v-if="status" role="status" class="text-sm">{{ status }}</p>
      <p v-if="error" role="alert" class="text-sm text-red-800">{{ error }}</p>
    </div>
    <CenterRoster v-if="roster && auth.user" :key="auth.user.id + roster.term" :owner="auth.user.id" :selection="roster"
      :withdrawals="view?.withdrawals || []" :connected="linked" :can-sync="canSync" :busy="!!reviewing || !!sending || !!request"
      @withdrawing="withdrawal = $event" />
    <p v-if="withdrawal" class="mt-2 rounded-xl bg-honey-soft p-3 text-sm" role="status">
      已请求退选 {{ withdrawal }}。请核实学校提示和「我的已选」，不要重复提交。
    </p>
    <template v-if="!nativeEnrollmentAvailable">
    <div v-if="planned" class="mt-3 rounded-2xl bg-honey-soft p-4 text-sm leading-6 text-ink [overflow-wrap:anywhere]">
      <p class="font-semibold">预选参考 · {{ planned.term }}</p>
      <p>{{ [planned.name, planned.code, planned.group, planned.teacher].filter(Boolean).join(' · ') }}</p>
      <p>{{ [planned.time, planned.campus, planned.location].filter(Boolean).join(' · ') }}</p>
      <p class="my-2 text-xs leading-5 text-sub">已填入查询词。申请前请核对账号、学期和班次信息。</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="btn-sm" @click="emit('backToPlan')">返回预选清单</button>
        <button type="button" class="btn-sm" @click="emit('clearPlan')">清除预选提示</button>
      </div>
    </div>
    <p v-if="schoolQuery && !view?.search" class="mt-2 text-sm text-sub">待查询 <strong>{{ schoolQuery }}</strong></p>
    <div class="connection" :class="{ connected: linked }">
      <label v-if="!linked" class="route">
        <select v-model="route" class="input" aria-label="选课线路"><option value="webvpn">学校 WebVPN（校外推荐）</option><option value="direct">教务系统直连（仅校内网络）</option></select>
      </label>
      <button v-if="ready && !linked && (!readOnly || supportsApply)" type="button" class="btn-primary" data-enrollment-action="open" @click="connect">连接学校选课</button>
      <template v-if="linked">
        <span class="school-state" :class="{ online: !!view && view.state !== 'school' }">
          <i aria-hidden="true"></i>
          {{ view ? view.state === 'school' ? '校方待确认' : '已连接教务' : '连接中' }}
          <span v-if="view?.accountHint && !readOnly"> · {{ view.accountHint }}</span>
        </span>
        <div class="school-actions">
          <button type="button" v-if="view && !reviewing" data-enrollment-action="refresh" aria-label="刷新当前列表">
            <svg viewBox="0 0 20 20" width="16" height="16" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.5 9a6.5 6.5 0 1 0-.8 4M16.5 4v5h-5"/></svg>
            刷新
          </button>
          <button type="button" :class="{ 'show-school': view?.state === 'school' }" data-enrollment-action="show" aria-label="打开学校选课窗口">学校窗口</button>
          <button type="button" aria-label="断开连接" @click="disconnect">断开</button>
        </div>
      </template>
      <span v-else-if="readOnly && !supportsApply" class="text-sm">只读核对需要教务助手 0.7.0 或更高版本，请仅启用一份扩展并刷新。</span>
      <template v-else-if="!ready">
        <a :href="official" target="_blank" rel="noopener noreferrer" class="btn-primary">在学校官网选课</a>
        <a href="/downloads/furzl-school-helper.zip" download class="btn-ghost">下载选课扩展</a>
      </template>
    </div>
    <p v-if="!ready && !readOnly" class="mt-2 text-xs text-sub">请在 Edge 或 Chrome 加载教务助手 0.11.1 或更新版，再刷新页面。</p>
    <details v-if="readOnly && view" class="diagnostics">
      <summary>只读核对结果</summary>
      <p role="status">账号{{ view.accountHint ? '已识别' : '未识别' }} · {{ view.term || '学期未识别' }} · 查询框{{ view.search ? '可用' : '未识别' }} · 第一轮{{ view.firstRound ? '已识别' : '未识别' }} · {{ view.rows.filter(r => r.code && r.group).length }} 个有课号和班号的教学班</p>
    </details>
    <p v-if="view?.firstRound" class="round-warning">
      <svg width="17" height="17" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="8"/><path d="M10 9v5m0-8v.1"/></svg>
      {{ roundWarning }}
    </p>
    <p v-if="error" class="mt-3 text-sm text-red-700" role="alert">{{ error }}</p>
    <p v-if="status" class="mt-3 text-sm text-sub" role="status">{{ status }}</p>
    <p v-if="reviewing" class="mt-4 text-sm text-sub" role="status">核对中，完成后可查课和申请。<a href="#review-heading" class="underline">查看进度</a></p>
    <template v-else-if="view && (!readOnly || (supportsCenter && !syncOnly))">
      <div v-if="view.categories.length" aria-label="学校课程分类" class="categories">
        <button v-for="c in view.categories" :key="c.id" type="button" data-enrollment-action="category" :data-item="c.id"
          :aria-pressed="c.selected" @click="term = confirming = ''; searchRevision++">{{ c.name }}</button>
      </div>
      <p v-if="hints[view.state]" class="mt-3 text-sm text-sub" role="status">{{ hints[view.state] }}</p>
      <p v-if="view.notice" class="mt-2 text-sm font-semibold" role="status">学校提示：{{ view.notice }}</p>
      <div v-if="view.search" class="search-school">
        <label class="relative min-w-0 flex-1">
          <svg class="lens" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="9" r="6.5"/><path d="m14 14 5.5 5.5"/></svg>
          <input v-model="schoolQuery" type="search" maxlength="100" class="input" data-school-search
            aria-label="在学校选课库查询" placeholder="课名、课号或教师" />
        </label>
        <button type="button" class="btn-primary" data-enrollment-action="search" :data-item="view.search"
          aria-label="查询学校课程" @click="term = confirming = ''; searchRevision++">查课</button>
      </div>
      <SchoolCourseList v-if="view.rows.length || view.pages?.length" v-model="term"
        :key="[view.term, view.round, link.category, searchRevision].join(':')" :rows="view.rows" :pages="view.pages" :matching-row="matchingRow">
        <template #default="{ row: r }">
          <span v-if="feedback(r, view.term || '')">{{ feedback(r, view.term || '')?.state }}</span>
          <span v-else-if="r.id === preparedId">请从清单重新核对</span>
          <div v-else-if="!readOnly && confirming === r.id && r.action === 'enroll'" class="confirm-section">
            <p>确认选修「{{ r.course }}」的 {{ r.group }}？</p>
            <button type="button" class="btn-primary" data-enrollment-action="enroll" :data-item="r.id" :disabled="!!sending || !supportsApply" @click="dispatch(r, $event)">确认选这个教学班</button>
            <button type="button" class="btn-sm" @click="confirming = ''">取消</button>
          </div>
          <button v-else-if="!readOnly && r.action === 'enroll' && supportsApply" type="button" class="btn-sm-primary min-h-10" @click="confirming = r.id">选择教学班</button>
          <button v-else-if="!readOnly && r.action && r.action !== 'enroll'" type="button" class="btn-sm min-h-10" data-enrollment-action="locate" :data-item="r.id">{{ r.action === 'details' ? '在学校展开' : '去学校确认选课' }}</button>
        </template>
      </SchoolCourseList>
    </template>
    </template>
  </section>
</template>

<style scoped>
.enrollment { --pad: clamp(14px, 2.4vw, 26px); padding: 0 var(--pad) var(--pad); color: var(--ink); }
.center-head {
  display: flex; align-items: center; gap: 16px; padding: 18px var(--pad);
  margin: 0 calc(-1 * var(--pad)) 16px;
  border-radius: 22px 22px 0 0; border-bottom: 1px dashed var(--line-strong);
  background-color: var(--mint-soft);
  background-image: linear-gradient(100deg, transparent, var(--mint-soft) 44%, transparent),
    radial-gradient(var(--line-strong) .85px, transparent .95px);
  background-size: auto, 14px 14px;
}
.center-mark { width: 82px; flex: none; }
.center-mark :deep(svg) { width: 100%; }
.center-title { font: bold clamp(22px, 2.2vw, 28px)/1.3 var(--font-display); position: relative; isolation: isolate; scroll-margin-top: 128px; }
.center-title:focus { outline: none; }
.center-title::after {
  content: ''; position: absolute; inset: auto -2px 1px; height: 32%;
  z-index: -1; background: var(--honey); border-radius: 4px 2px 3px 1px; transform: rotate(-1.5deg); transform-origin: left;
}
.round { background: var(--card); border: 1px solid var(--line-strong); padding: 4px 10px; font-size: 12px; font-weight: bold; border-radius: 99px; }
.headline { display: flex; flex-wrap: wrap; gap: 3px 15px; color: var(--sub); font-size: 13px; margin-top: 6px; }
.checklist { padding: 9px 15px; }
.intro { font-size: 14px; line-height: 1.7; color: var(--sub); }
.connection { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-top: 14px; }
.route { min-width: 0; max-width: 100%; }
.connected { justify-content: space-between; gap: 3px 10px; margin-top: 8px; }
.school-state, .school-actions, .school-actions button { display: inline-flex; align-items: center; gap: 6px; }
.school-state { font-size: 13px; font-weight: bold; overflow-wrap: anywhere; }
.school-state i { width: 8px; height: 8px; border-radius: 50%; background: var(--orange); margin: 0 5px; }
.school-state.online i { background: var(--sky); box-shadow: 0 0 0 4px var(--mint-soft); }
.school-actions { flex-wrap: wrap; gap: 2px; }
.school-actions button { font-size: 13px; font-weight: 600; min-height: 38px; color: var(--sub); padding: 4px 10px; border-radius: 10px; }
.school-actions button:hover { color: var(--sky); background: var(--mint-soft); }
.school-actions .show-school { color: var(--ink); background: var(--honey); }
.diagnostics { font-size: 12px; color: var(--sub); margin: 4px 0; }
.diagnostics summary { width: fit-content; cursor: pointer; }
.round-warning { display: flex; align-items: center; gap: 8px; padding: 9px 12px; margin-top: 10px; font-size: 13px; line-height: 1.65; border-radius: 12px; background: var(--honey-soft); }
.round-warning svg { flex: none; }
.categories { margin: 14px 0; display: flex; flex-wrap: wrap; gap: 4px 6px; }
.categories button { position: relative; padding: 0 15px; border-radius: 12px; min-height: 40px; font-size: 14px; font-weight: bold; color: var(--sub); }
.categories button:hover { background: var(--paper-deep); }
.categories button[aria-pressed=true] { background: var(--mint-soft); color: var(--ink); }
.categories button[aria-pressed=true]::after { content: ''; position: absolute; left: 25%; right: 25%; bottom: 0; height: 3px; background: var(--sky); border-radius: 99px; }
.search-school { display: flex; align-items: center; gap: 12px; margin-top: 14px; }
.lens { position: absolute; width: 20px; height: 20px; left: 13px; top: calc(50% - 10px); color: var(--faint); }
.search-school input { height: 46px; padding-left: 42px; }
.search-school input::placeholder { color: var(--faint); }
.search-school button { min-width: 6.5rem; min-height: 42px; margin: 0 3px 3px 0; }
.confirm-section { display: flex; gap: 7px; flex-wrap: wrap; justify-content: flex-end; }
.confirm-section .btn-primary { padding: 10px 12px; font-size: 13px; }
.enrollment dialog { border: 2px solid var(--ink); background: var(--card); }
.enrollment dialog::backdrop { background: color-mix(in srgb, var(--ink) 34%, transparent); backdrop-filter: blur(24px); }
@media (max-width: 640px) {
  .center-head { padding-block: 15px; gap: 8px; flex-wrap: wrap; }
  .center-mark { width: 54px; }
  .headline { font-size: 12px; }
  .round { font-size: 11px; padding: 2px 6px; }
  .checklist { padding: 8px 10px; font-size: 13px; gap: 5px; }
  .categories { display: grid; grid-template-columns: repeat(auto-fit,minmax(5rem,1fr)); gap: 4px; }
  .categories button { padding-inline: 10px; font-size: 13px; }
  .connection:not(.connected) .route { flex: 1 1 8rem; }
  .connection .btn-primary, .connection .btn-ghost { padding: 10px 12px; font-size: 13px; }
  .school-actions button { padding-inline: 7px; min-height: 40px; }
  .search-school { gap: 8px; }
  .search-school button { padding: 0 14px; min-width: 0; }
  .search-school input { padding-left: 34px; padding-right: 4px; }
  .lens { left: 10px; width: 17px; }
  .intro { font-size: 13px; }
}
@media (max-width: 430px) {
  .checklist svg { display: none; }
  .center-mark { width: 43px; }
  .center-head:has(.checklist) .center-mark { display: none; }
  .categories { grid-template-columns: repeat(3,minmax(0,1fr)); }
  .categories button { padding-inline: 3px; }
  .route select { padding-inline: 6px; }
  .school-actions button { font-size: 12px; }
}
@media (prefers-reduced-motion: no-preference) {
  .center-title::after, .categories button[aria-pressed=true]::after { animation: underline-in .38s var(--ease-out) both; }
  .school-actions, .round, .round-warning, .confirm-section, dialog[open] { animation: pop-in .3s var(--ease-out); }
  .categories button, .school-actions button { transition: background-color .18s, color .18s, transform .2s var(--ease-out); }
  .categories button:active { transform: scale(.96); }
  .school-actions button:hover svg { transform: rotate(-40deg); transition: transform .3s var(--ease-out); }
  .search-school:focus-within .lens { transform: scale(1.1); color: var(--sky); transition: transform .18s; }
  @keyframes underline-in { from { scale: 0 1; } }
  @keyframes pop-in { from { opacity: 0; transform: translateY(12px); } }
}
@media (prefers-reduced-motion: reduce) {
  .enrollment :deep(*) { animation: none !important; transition: none !important; scroll-behavior: auto; }
  .enrollment :deep(button:hover), .enrollment :deep(a:hover) { transform: none !important; }
}
</style>
