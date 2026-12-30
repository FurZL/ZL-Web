<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { CourseOption } from '@/api/preselection'
import { selectionTermLabel } from '@/utils/preselection'
import { compareSection, reviewCodes, sectionStates, type EnrollmentLink, type ReviewResult } from '@/utils/enrollmentReview'
import { nativeEnrollmentAvailable, openSchoolWindow, schoolEnrollment } from '@/utils/schoolEnrollment'
import { openExternalUrl } from '@/utils/native'
import { useSchoolRoute } from '@/utils/schoolSession'

const props = defineProps<{
  owner: string
  courses: CourseOption[]
  term: string
  link?: EnrollmentLink
  disabled: boolean
}>()
const codes = computed(() => reviewCodes(props.courses))
const readOnly = import.meta.env.VITE_PLANNER_READ_ONLY === 'true'
// 只展示本地固定提示，不把校方页面、系统异常或身份字段带回小站。
function readOnlyFailure(error: unknown) {
  const message = typeof error === 'object' && error && 'message' in error ? error.message : ''
  switch (message) {
    case '已绑定的学校账号发生变化或无法继续核实，窗口已关闭。':
    case '无法校验学校账号的脱敏标识，窗口已关闭。':
    case '本次教务窗口已达 12 分钟时限。':
    case '连续 12 分钟未操作，选课窗口已关闭。请重新进入选课中心。':
    case '系统 WebView 已中断，教务窗口已关闭。':
    case '校方页面证书验证失败，已停止登录。':
      return message
    default:
      return '本次只读核对未完成。'
  }
}
const route = useSchoolRoute(() => props.owner)
const schoolUrl = computed(() => (route.value === 'webvpn' ? 'https://jwglxt-443.webvpn.zstu.edu.cn' : 'https://jwglxt.zstu.edu.cn') +
  '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html?gnmkdm=N253512&layout=default')
let nativeId = ''
const confirmed = ref(false)
const run = ref(crypto.randomUUID?.() ?? '')
const running = ref(false)
const count = ref(0)
const note = ref('')
const results = shallowRef(new Map<string, ReviewResult>())
const summary = computed(() => {
  const values = [...results.value.values()]
  return sectionStates.map(state => {
    const number = values.filter(result => result.state === state).length
    return number ? state + ' ' + number : ''
  }).filter(Boolean).join(' · ')
})
const startedAt = ref('')
const warning = computed(() => {
  const link = props.link
  if (!codes.value.length) return '没有同时提供课号和班号的有效教学班，请逐门核对。'
  if (!link?.linked) return '请先在选课工具连接学校选课，核对账号和课程分类后返回。'
  if (!link.state) return '正在等待学校选课页，请按学校提示完成登录。'
  if (link.state === 'closed') return '学校尚未开放选课。'
  if (link.state === 'school') return '请先在学校窗口处理当前提示。'
  if (link.term === 'ambiguous') return '学校页面有多个学期，请先在学校核对。'
  if (link.term && link.term !== props.term) return '学校当前学期与预选不一致，请先切换到 ' + selectionTermLabel(props.term) + '。'
  if (!link.search) return '未找到唯一的学校查询框，请在选课工具选择课程分类或逐门核对。'
  return ''
})
let timer: ReturnType<typeof setTimeout> | undefined
let connection = ''
function finish(message: string) {
  clearTimeout(timer)
  running.value = false
  run.value = crypto.randomUUID?.() ?? ''
  note.value = message
}
function stop(message = '已停止核对，未查询的班级仍需核对。') {
  if (!running.value) return
  if (nativeId) {
    void schoolEnrollment.close({ id: nativeId }).catch(() => {})
    nativeId = ''
    finish(message)
    return
  }
  window.postMessage({ source: 'furzl-enrollment-page', type: 'cancel-review', id: connection, run: run.value }, location.origin)
  finish(message)
}
function awaitResult() {
  clearTimeout(timer)
  timer = setTimeout(() => stop('未收到扩展回复，已停止核对。请检查连接。'), 20000)
}
function start(event: MouseEvent) {
  if (!event.isTrusted || !props.link || running.value || props.disabled || warning.value ||
      !props.link.supportsReview || (!props.link.term && !confirmed.value)) return
  connection = props.link.id
  startedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
  count.value = 0
  note.value = ''
  results.value = new Map(props.courses.map(c => [c.id, compareSection(c)]))
  running.value = true
  awaitResult()
}
async function openNative(course: CourseOption | undefined, event: MouseEvent) {
  if (!event.isTrusted || !props.link?.native || !nativeEnrollmentAvailable || running.value || props.disabled) return
  const id = nativeId = crypto.randomUUID().replace(/-/g, '')
  startedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
  running.value = true
  count.value = 0
  note.value = ''
  try {
    const data = await openSchoolWindow(id, props.owner, route.value, props.term, props.courses, props.link, course)
    if (nativeId !== id) return
    if (readOnly) {
      note.value = '已返回演示清单。小站未发起查课或选课。'
      return
    }
    if (typeof data === 'string') { note.value = data; return }
    for (const c of props.courses) {
      const r = data.results.get(c.id)
      if (r) props.link.remember?.(c, props.term, r)
    }
    results.value = data.results
    count.value = data.count
    note.value = '已返回待选清单，未查到的班次请在学校核对。'
  } catch (error) {
    if (nativeId !== id) return
    if (readOnly) {
      note.value = readOnlyFailure(error) + '小站未发起查课或选课。'
      return
    }
    note.value = '未取得有效结果。请先到学校查看申请记录，不要重复申请。'
    // 一个窗口内可连续核对多班。回执损坏时无法确定哪些班已经操作，只允许查询。
    for (const c of props.courses) {
      if (!props.link.feedback?.(c, props.term)) props.link.remember?.(c, props.term, {
        state: '结果待核对', details: ['请先查学校申请记录。'], canApply: false,
      })
    }
  } finally {
    if (nativeId === id) {
      nativeId = ''
      running.value = false
    }
  }
}
function receive(event: MessageEvent) {
  if (nativeId) return
  const m = event.data
  if (!running.value || event.source !== window || event.origin !== location.origin ||
      m?.source !== 'furzl-enrollment-extension' || m.id !== connection || m.run !== run.value) return
  if (m.event === 'review-result' && m.code === codes.value[count.value] && Array.isArray(m.rows)) {
    const next = new Map(results.value)
    for (const course of props.courses) {
      if (course.code.trim() === m.code) next.set(course.id, compareSection(course, m.rows))
    }
    results.value = next
    count.value++
    awaitResult()
  } else if (m.event === 'review-end') {
    if (!m.reason && count.value === codes.value.length) finish('查询完成')
    else if (m.reason === 'timeout') finish('学校查询超时，已停止核对。')
    else if (m.reason === 'blocked') finish('学校页面需要处理，已停止核对。')
    else finish('学校页面或查询条件有变化，已停止核对。')
  }
}
function reset() {
  stop()
  confirmed.value = false
  results.value = new Map()
  count.value = 0
  note.value = ''
}
watch([() => props.link?.id, () => props.link?.term, () => props.link?.category, () => props.link?.linked,
  () => !!props.link?.state, () => props.term, () => props.courses.map(c => c.id).join(',')], reset)
onMounted(() => window.addEventListener('message', receive))
onBeforeUnmount(() => {
  stop()
  window.removeEventListener('message', receive)
})
defineExpose({ running, results, stop, openNative })
</script>

<template>
  <section class="mt-3 rounded-2xl bg-mint-soft px-4 py-3 leading-6" aria-labelledby="review-heading">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 id="review-heading" class="scroll-mt-24 font-bold">教务核对 · {{ codes.length }} 个课号</h3>
      <div v-if="link?.native" class="flex flex-wrap items-center gap-2">
        <label class="sr-only" for="native-route">选课线路</label>
        <select id="native-route" v-model="route" class="input !w-auto !py-1.5" :disabled="running">
          <option value="webvpn">校外 WebVPN</option><option value="campus">校内直连</option>
        </select>
        <button type="button" class="btn-sm-primary" :disabled="disabled || running || !codes.length"
          @click="openNative(undefined, $event)">连接学校核对</button>
        <button v-if="!readOnly" type="button" class="btn-sm" :disabled="running" @click="openExternalUrl(schoolUrl)">学校官网</button>
      </div>
      <a v-else-if="!link?.supportsReview" href="/downloads/furzl-school-helper.zip" class="btn-sm" download>下载教务助手 0.11.1</a>
      <a v-else-if="!link.linked || (!running && warning)" href="#enrollment-heading" class="btn-sm">前往选课工具</a>
      <div v-else class="flex flex-wrap gap-2">
        <button type="button" class="btn-sm-primary" :data-review-for="link.id" :data-review-run="run"
          :data-review-term="term" :data-review-codes="JSON.stringify(codes)"
          :disabled="disabled || running || !!warning || (!link.term && !confirmed)" @click="start">核对教务</button>
        <button v-if="running" type="button" class="btn-sm" @click="stop()">停止核对</button>
      </div>
    </div>
    <p v-if="readOnly" class="mt-1">选择分类后点「核对待选课程」。只读测试，请勿在官网选退课。</p>
    <p v-else-if="link?.native" class="mt-1">{{ disabled ? '请先保存当前预选，核实学期和学校账号。' : '在独立教务窗口登录后可连续核对多门。点「完成并返回」查看结果，无法验证时可去官网手动核对。' }}</p>
    <p v-else-if="!link?.supportsReview" class="mt-1">请使用教务助手或新版安卓 App。也可逐门带入查询。</p>
    <p v-else-if="!running && warning" class="mt-1">{{ warning }}</p>
    <label v-else-if="!link.term && !running" class="mt-2 flex items-start gap-2">
      <input v-model="confirmed" type="checkbox" class="mt-1.5">
      <span>学校未显示明确学期。我已在学校窗口核对当前为 {{ selectionTermLabel(term) }}。</span>
    </label>
    <p v-if="link?.supportsReview && !link.native && !link.supportsApply" class="mt-1">从清单逐班申请需要教务助手 0.7.0，请更新扩展后刷新页面。</p>
    <p v-if="!readOnly" class="mt-1 text-xs leading-5 text-sub">按当前分类核对，不占名额。结果需手动刷新，选课需逐门确认。</p>
    <div v-if="running || note" class="mt-2" role="status">
      <span v-if="readOnly" class="font-semibold">{{ running ? '请在学校窗口完成只读核对' : note }}</span>
      <template v-else>
        <progress v-if="running" class="block w-full accent-emerald-700" :value="count" :max="codes.length" aria-label="核对进度" />
        <span class="font-semibold">{{ running ? '正在核对' : note }}</span>
        · 已查 {{ count }} / {{ codes.length }} 个课号
        <p class="text-xs">{{ startedAt }} 开始 · {{ summary }}</p>
      </template>
    </div>
  </section>
</template>
