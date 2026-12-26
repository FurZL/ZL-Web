<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { CourseOption } from '@/api/preselection'
import { selectionTermLabel } from '@/utils/preselection'
import { compareSection, reviewCodes, type EnrollmentLink, type ReviewResult } from '@/utils/enrollmentReview'

const props = defineProps<{
  courses: CourseOption[]
  term: string
  link?: EnrollmentLink
  disabled: boolean
}>()
const codes = computed(() => reviewCodes(props.courses))
const confirmed = ref(false)
const run = ref(crypto.randomUUID?.() ?? '')
const running = ref(false)
const count = ref(0)
const note = ref('')
const results = shallowRef(new Map<string, ReviewResult>())
const summary = computed(() => {
  const values = [...results.value.values()]
  return ['已选', '已满', '可选', '待核对'].map(state => {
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
function receive(event: MessageEvent) {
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
defineExpose({ running, results, stop })
</script>

<template>
  <section class="mt-3 rounded-2xl bg-mint-soft px-4 py-3 leading-6" aria-labelledby="review-heading">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 id="review-heading" class="scroll-mt-24 font-bold">教务核对 · {{ codes.length }} 个课号</h3>
      <a v-if="!link?.supportsReview" href="/downloads/furzl-school-helper.zip" class="btn-sm" download>下载教务助手 0.6.0</a>
      <a v-else-if="!link.linked || (!running && warning)" href="#enrollment-heading" class="btn-sm">前往选课工具</a>
      <div v-else class="flex flex-wrap gap-2">
        <button type="button" class="btn-sm-primary" :data-review-for="link.id" :data-review-run="run"
          :data-review-term="term" :data-review-codes="JSON.stringify(codes)"
          :disabled="disabled || running || !!warning || (!link.term && !confirmed)" @click="start">核对教务</button>
        <button v-if="running" type="button" class="btn-sm" @click="stop()">停止核对</button>
      </div>
    </div>
    <p v-if="!link?.supportsReview" class="mt-1">整表核对需要在电脑 Edge 或 Chrome 加载教务助手 0.6.0 或更高版本，再刷新小站。仍可逐门带入查询。</p>
    <p v-else-if="!running && warning" class="mt-1">{{ warning }}</p>
    <label v-else-if="!link.term && !running" class="mt-2 flex items-start gap-2">
      <input v-model="confirmed" type="checkbox" class="mt-1.5">
      <span>学校未显示明确学期。我已在学校窗口核对当前为 {{ selectionTermLabel(term) }}。</span>
    </label>
    <p class="mt-1 text-xs leading-5 text-sub">按当前学校账号和分类查询，同课号只查一次。结果不会自动刷新。核对不占名额，选课须逐门确认。</p>
    <div v-if="running || note" class="mt-2" role="status">
      <progress v-if="running" class="block w-full accent-emerald-700" :value="count" :max="codes.length" aria-label="核对进度" />
      <span class="font-semibold">{{ running ? '正在核对' : note }}</span>
      · 已查 {{ count }} / {{ codes.length }} 个课号
      <p class="text-xs">{{ startedAt }} 开始 · {{ summary }}</p>
    </div>
  </section>
</template>
