<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { useGradeSync } from '@/stores/gradeSync'
import type { PlannedQuery } from '@/utils/preselection'
import type { EnrollmentLink, SchoolRow } from '@/utils/enrollmentReview'

const props = defineProps<{ courseQuery?: PlannedQuery; reviewing?: boolean }>()
const emit = defineEmits<{ backToPlan: []; clearPlan: [] }>()

interface CourseView {
  state: 'closed' | 'open' | 'empty' | 'category' | 'unknown' | 'school'
  term?: string
  notice: string
  search: string
  categories: { id: string; name: string; selected: boolean }[]
  rows: SchoolRow[]
}
const auth = useAuthStore()
const grade = useGradeSync()
const ready = ref(false)
const supportsReview = ref(false)
const linked = ref(false)
const id = ref(crypto.randomUUID?.() ?? '')
const route = ref<'direct' | 'webvpn'>(grade.route)
const view = shallowRef<CourseView | null>(null)
const link = computed<EnrollmentLink>(() => ({
  id: id.value, ready: ready.value, linked: linked.value, supportsReview: supportsReview.value,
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
const rows = computed(() => {
  const q = term.value.trim().toLowerCase()
  return (view.value?.rows ?? []).filter(r => !q || [r.course, r.code, r.group, r.teacher, r.time, r.state].some(s => s.toLowerCase().includes(q)))
})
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
function disconnect() {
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
function receive(event: MessageEvent) {
  if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'furzl-enrollment-extension') return
  const m = event.data
  if (m.event === 'ready') { ready.value = true; supportsReview.value = m.review === true; return }
  if (m.event === 'review-result') {
    if (props.reviewing) schoolQuery.value = m.code
    return
  }
  if (m.event === 'review-end') return
  if (!linked.value || m.id !== id.value) return
  if (m.event === 'action-error') { error.value = '学校页面已变化，请刷新列表后重新选择。'; return }
  error.value = ''
  if (m.event === 'checking' || m.event === 'reading') {
    view.value = null
    confirming.value = ''
    status.value = m.event === 'checking' ? '正在检查学校登录状态…' : '正在读取学校选课页面…'
    waitForPage()
  } else if (m.event === 'waiting') {
    clearTimeout(timer)
    view.value = null
    confirming.value = ''
    status.value = '请在学校窗口完成验证，选课工具会继续连接。'
  } else if (m.event === 'view') {
    clearTimeout(timer)
    view.value = m.view
    if (!view.value?.rows.some(r => r.id === confirming.value && r.action === 'enroll')) confirming.value = ''
    status.value = ''
  } else if (m.event === 'closed' || m.event === 'error') {
    disconnect()
    if (m.event === 'closed') error.value = '学校窗口已关闭。'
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
  <section class="glass-card p-5 sm:p-6" aria-labelledby="enrollment-heading" :data-enrollment-id="id" :data-owner="auth.user?.id" :data-route="route">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 id="enrollment-heading" tabindex="-1" class="scroll-mt-24 text-lg font-bold text-ink">选课工具</h2>
      <button v-if="!planned" type="button" class="btn-sm" @click="emit('backToPlan')">查看我的预选清单</button>
    </div>
    <p class="mt-2 text-sm leading-6 text-sub">使用此浏览器当前登录的学校账号。选择教学班并确认后，扩展会在学校页面提交选课。学校如有进一步提示，请在打开的窗口完成。</p>
    <div v-if="planned" class="mt-3 rounded-2xl bg-honey-soft p-4 text-sm leading-6 text-ink [overflow-wrap:anywhere]">
      <p class="font-semibold">预选参考 · {{ planned.term }}</p>
      <p>{{ [planned.name, planned.code, planned.group, planned.teacher].filter(Boolean).join(' · ') }}</p>
      <p>{{ [planned.time, planned.campus, planned.location].filter(Boolean).join(' · ') }}</p>
      <p class="my-2 text-xs leading-5 text-sub">带入只填写查询词。请核对当前学校账号、学期、班号、教师和时间，再决定是否选课。</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="btn-sm" @click="emit('backToPlan')">返回预选清单</button>
        <button type="button" class="btn-sm" @click="emit('clearPlan')">清除预选提示</button>
      </div>
    </div>
    <p v-if="schoolQuery && !view?.search" class="mt-2 text-sm text-sub">待查询 <strong>{{ schoolQuery }}</strong></p>
    <div class="mt-4 flex flex-wrap items-end gap-3">
      <label v-if="!linked" class="label">选课线路
        <select v-model="route" class="input mt-1" aria-label="选课线路"><option value="webvpn">学校 WebVPN（校外推荐）</option><option value="direct">教务系统直连（仅校内网络）</option></select>
      </label>
      <button v-if="ready && !linked" type="button" class="btn-primary" data-enrollment-action="open" @click="connect">连接学校选课</button>
      <template v-if="linked">
        <button class="btn-primary" data-enrollment-action="show">打开学校选课窗口</button>
        <button v-if="view && !reviewing" class="btn-ghost" data-enrollment-action="refresh">刷新当前列表</button>
        <button class="btn-ghost" @click="disconnect">断开连接</button>
      </template>
      <template v-else-if="!ready">
        <a :href="official" target="_blank" rel="noopener noreferrer" class="btn-primary">在学校官网选课</a>
        <a href="/downloads/furzl-school-helper.zip" download class="btn-ghost">下载选课扩展</a>
      </template>
    </div>
    <p v-if="!ready" class="mt-2 text-xs text-sub">请在桌面 Edge 或 Chrome 加载教务助手扩展并刷新小站。整张预选清单核对需要 0.6.0 或更高版本。</p>
    <p v-if="error" class="mt-3 text-sm text-red-700" role="alert">{{ error }}</p>
    <p v-if="status" class="mt-3 text-sm text-sub" role="status">{{ status }}</p>
    <p v-if="reviewing" class="mt-4 text-sm text-sub" role="status">正在逐门核对预选，请等核对结束再手动查询或选课。<a href="#review-heading" class="underline">查看进度</a></p>
    <template v-else-if="view">
      <div v-if="view.categories.length" aria-label="学校课程分类" class="mt-4 flex flex-wrap gap-2">
        <button v-for="c in view.categories" :key="c.id" :class="c.selected ? 'btn-primary' : 'btn-ghost'" data-enrollment-action="category" :data-item="c.id" :aria-pressed="c.selected">{{ c.name }}</button>
      </div>
      <p v-if="hints[view.state]" class="mt-4 text-sm text-sub" role="status">{{ hints[view.state] }}</p>
      <p v-if="view.notice" class="mt-2 text-sm font-semibold" role="status">学校提示：{{ view.notice }}</p>
      <div v-if="view.search" class="mt-4 flex flex-wrap items-end gap-2">
        <label class="label">在学校选课库查询<input v-model="schoolQuery" type="search" maxlength="100" class="input mt-1" data-school-search placeholder="课程号、课程名、教学班或教师" /></label>
        <button type="button" class="btn-ghost" data-enrollment-action="search" :data-item="view.search">查询学校课程</button>
      </div>
      <template v-if="view.rows.length">
        <label class="label mt-4 block max-w-md">筛选当前列表<input v-model="term" type="search" class="input mt-1" placeholder="课程、教学班或教师" /></label>
        <p v-if="!rows.length" class="mt-3 text-sm text-sub">当前列表没有匹配项。</p>
        <div v-else class="mt-3 max-h-96 overflow-auto">
          <table class="w-full text-left text-sm">
            <caption class="sr-only">学校选课列表</caption>
            <thead><tr><th v-for="c in ['课程 / 教学班', '教师 / 时间', '人数', '状态', '操作']" :key="c" scope="col" class="whitespace-nowrap border-b p-2">{{ c }}</th></tr></thead>
            <tbody><tr v-for="r in rows" :key="r.id" :class="{ 'bg-mint-soft': matchingRow === r.id }">
              <td class="border-b p-2"><strong>{{ r.course || r.group }}</strong><div class="text-xs text-sub">{{ [r.code, r.group !== r.course ? r.group : ''].filter(Boolean).join(' · ') }}</div>
                <span v-if="matchingRow === r.id" class="text-xs font-bold text-primary-700">课号与教学班相同，请核对</span>
              </td>
              <td class="border-b p-2">{{ r.teacher || '—' }}<div class="text-xs text-sub">{{ [r.time, r.campus, r.location].filter(Boolean).join(' · ') }}</div></td>
              <td class="whitespace-nowrap border-b p-2">{{ r.places ? '剩余 ' + r.places : r.capacity ? (r.taken || '—') + ' / ' + r.capacity : '—' }}</td>
              <td class="whitespace-nowrap border-b p-2">{{ r.state || '—' }}</td>
              <td class="border-b p-2">
                <template v-if="confirming === r.id && r.action === 'enroll'">
                  <p class="mb-2">确认选修「{{ r.course }}」的 {{ r.group }}？</p>
                  <button type="button" class="btn-primary" data-enrollment-action="enroll" :data-item="r.id" @click="confirming = ''">确认选这个教学班</button>
                  <button type="button" class="btn-ghost" @click="confirming = ''">取消</button>
                </template>
                <button v-else-if="r.action === 'enroll'" type="button" class="btn-ghost" @click="confirming = r.id">选择教学班</button>
                <button v-else-if="r.action === 'expand'" type="button" class="btn-ghost" data-enrollment-action="expand" :data-item="r.id">展开教学班</button>
                <button v-else-if="r.action" type="button" class="btn-ghost" data-enrollment-action="locate" :data-item="r.id">{{ r.action === 'details' ? '在学校展开' : '去学校确认选课' }}</button>
              </td>
            </tr></tbody>
          </table>
        </div>
      </template>
    </template>
  </section>
</template>
