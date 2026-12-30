<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { previewCurriculum } from '@/api/curriculum'
import { checkCurriculum, recommendCourses, scopes, statusLabels, summarizeCurriculum, termLabel } from '@/utils/curriculum'
import type { CourseCheck, CurriculumPlan, Scope } from '@/utils/curriculum'
import type { CurriculumAdvice } from '@/utils/courseSuggestions'
import { useAuthStore } from '@/stores/auth'
import { useGradeSync } from '@/stores/gradeSync'
import { academicAvailable, openAcademic } from '@/utils/schoolAcademic'
import { takeSchoolPdf } from '@/utils/schoolSchedule'
import { useSchoolRoute } from '@/utils/schoolSession'

const emit = defineEmits<{ search: [query: string]; recommend: [] }>()
const auth = useAuthStore()
const grades = useGradeSync()
const appRoute = useSchoolRoute(() => auth.user?.id ?? '')
const saved = shallowRef<{ plan: CurriculumPlan; filename: string; source?: 'school' | 'pdf'; syncedAt?: string } | null>(null)
const busy = ref(false)
const error = ref('')
const extensionReady = ref(false)
const syncId = ref(crypto.randomUUID?.() ?? '')
const progress = ref('')
const schoolRoute = ref<'webvpn' | 'direct'>(grades.route)
const term = ref<number | null>(null)
const scope = ref<Scope | ''>('')
const filter = ref<'required' | 'complete' | 'review' | 'all'>('all')
const query = ref('')
const expanded = ref(false)
const storageKey = computed(() => auth.user?.id ? 'furzl-curriculum-v1:' + auth.user.id : '')
const plan = computed(() => saved.value?.plan)
const hasGrades = computed(() => !!grades.snapshot?.synced_at && grades.snapshot.owner_id === auth.user?.id)
const schoolData = computed(() => saved.value?.source === 'school')
const hasAudit = computed(() => hasGrades.value || schoolData.value)
const audit = computed(() => plan.value ? checkCurriculum(plan.value, hasGrades.value ? grades.snapshot!.grades : null) : null)
const groups = computed(() => plan.value && audit.value ? summarizeCurriculum(plan.value, audit.value.rows) : [])
const required = computed(() => groups.value.flatMap(group => group.required))
const completed = computed(() => required.value.filter(row => row.status === 'complete').length)
const allCompleted = computed(() => audit.value?.rows.filter(row => row.status === 'complete').length ?? 0)
const missing = computed(() => required.value.filter(row => row.status === 'missing' || row.status === 'failed').length)
const reviewCount = computed(() => audit.value?.rows.filter(row => row.status === 'review').length ?? 0)
const percent = computed(() => required.value.length ? Math.round(completed.value * 100 / required.value.length) : 0)
const terms = computed(() => [...new Set(audit.value?.rows.map(row => row.term).filter((value): value is number => value !== null) ?? [])].sort((a, b) => a - b))
const recommended = computed(() => hasAudit.value && audit.value ? recommendCourses(audit.value.rows, groups.value, term.value) : null)
const advice = computed<CurriculumAdvice | null>(() => {
  if (!auth.user || !plan.value || !audit.value) return null
  return {
    owner: auth.user.id, startYear: plan.value.start_year, ready: hasAudit.value,
    school: schoolData.value, rows: audit.value.rows, groups: groups.value,
  }
})
defineExpose({ advice })
const gradeDate = computed(() => hasGrades.value ? new Date(grades.snapshot!.synced_at!).toLocaleString('zh-CN') : '')
const school = computed(() => (schoolRoute.value === 'direct' ? 'https://jwglxt.zstu.edu.cn' : 'https://jwglxt-443.webvpn.zstu.edu.cn') +
  '/jwglxt/xtgl/index_initMenu.html?jsdm=xs')
const tabs = [
  { key: 'all', label: '全部课程' }, { key: 'required', label: '未完成必修' },
  { key: 'complete', label: '已完成' }, { key: 'review', label: '待核对' },
] as const
const statusClass = {
  complete: 'audit-ok', missing: 'audit-open', failed: 'audit-open', review: 'audit-review',
}
const kindLabel = { required: '必修', elective: '选修', unknown: '性质待核对' }
const matches = computed(() => {
  const keyword = query.value.normalize('NFKC').replace(/\s/g, '').toLowerCase()
  return (audit.value?.rows ?? []).filter(row => {
    if (scope.value && row.scope !== scope.value) return false
    if (filter.value === 'required' && (row.nature !== 'required' || !['missing', 'failed'].includes(row.status))) return false
    if (filter.value === 'complete' && row.status !== 'complete') return false
    if (filter.value === 'review' && row.status !== 'review') return false
    return !keyword || [row.name, row.code, row.module].some(value => value.toLowerCase().includes(keyword))
  })
})

let generation = 0
let deadline: ReturnType<typeof setTimeout> | undefined

function resetFilters() {
  term.value = null
  scope.value = ''
  query.value = ''
  filter.value = 'all'
  expanded.value = false
}

watch(storageKey, key => {
  cancelSync()
  generation++
  saved.value = null
  busy.value = false
  error.value = ''
  resetFilters()
  if (!key) return
  try {
    const cache = JSON.parse(localStorage.getItem(key) || 'null')
    if (cache && Array.isArray(cache.plan?.courses) && cache.plan.courses.length) saved.value = cache
  } catch { /* storage is optional */ }
}, { immediate: true, flush: 'sync' })

watch(() => grades.route, route => { if (!busy.value) schoolRoute.value = route })

function post(type: 'ping' | 'cancel' | 'pdf-result', ok?: boolean) {
  window.postMessage({ source: 'furzl-curriculum-page', type, id: syncId.value, ok }, location.origin)
}

function cancelSync() {
  clearTimeout(deadline)
  if (progress.value) {
    post('cancel')
    busy.value = false
    generation++
  }
  progress.value = ''
  syncId.value = crypto.randomUUID?.() ?? ''
}

function beginSync() {
  busy.value = true
  generation++
  error.value = ''
  updateProgress('正在检查学校登录状态…')
}

function updateProgress(value: string) {
  clearTimeout(deadline)
  progress.value = value
  deadline = setTimeout(() => {
    cancelSync()
    error.value = '学校页面暂未响应，请重试。'
  }, 48000)
}

function keepPlan(value: NonNullable<typeof saved.value>, key: string) {
  saved.value = value
  resetFilters()
  try { localStorage.setItem(key, JSON.stringify(value)) }
  catch { error.value = '浏览器存储不可用，刷新后需重新同步或导入。' }
}

async function receive(event: MessageEvent) {
  if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'furzl-curriculum-extension') return
  const message = event.data
  if (message.event === 'ready') { extensionReady.value = true; return }
  if (!progress.value || message.id !== syncId.value || !storageKey.value) return
  if (message.event === 'waiting') {
    clearTimeout(deadline)
    progress.value = '请在学校窗口完成登录或身份验证，随后会自动同步。'
    return
  }
  if (message.event === 'checking' || message.event === 'reading') {
    updateProgress(message.event === 'checking' ? '正在检查学校登录状态…' : '正在核对年级和专业，读取学校执行计划…')
    return
  }
  const attempt = generation
  const key = storageKey.value
  if (message.event === 'pdf') {
    updateProgress('正在解析学校培养计划 PDF…')
    try {
      if (typeof message.pdf !== 'string' || message.pdf.length > 14_000_000) throw new Error('PDF 文件过大')
      const bytes = Uint8Array.from(atob(message.pdf), char => char.charCodeAt(0))
      const plan = await previewCurriculum(new File([bytes], '学校培养计划.pdf', { type: 'application/pdf' }))
      if (attempt !== generation) return
      keepPlan({ plan, filename: '学校培养计划.pdf', source: 'pdf', syncedAt: new Date().toISOString() }, key)
      post('pdf-result', true)
      clearTimeout(deadline)
      progress.value = ''
      busy.value = false
      syncId.value = crypto.randomUUID?.() ?? ''
    } catch {
      if (attempt !== generation) return
      updateProgress('正在读取学校个人学业明细…')
      post('pdf-result', false)
    }
    return
  }
  if (message.event === 'result') {
    const plan: CurriculumPlan | undefined = message.plan
    if (plan?.courses?.length) keepPlan({ plan, filename: '学校个人培养计划', source: 'school', syncedAt: new Date().toISOString() }, key)
    else error.value = '学校页面暂无可同步的培养计划。'
    cancelSync()
  } else if (message.event === 'error' || message.event === 'closed') {
    cancelSync()
    error.value = message.event === 'closed' ? '学校登录窗口已关闭。' : message.reason === 'identity' ?
      '当前学校账号与已绑定的学号不符，请切换到本人学校账号后重试。' :
      message.reason === 'school-session' ? '请先在教务账号管理确认学校账号并重新连接。' :
      message.reason === 'layout' ? '学校页面暂无可同步的个人培养计划。' : '无法打开学校教务，请检查扩展后重试。'
  }
}

onMounted(() => { window.addEventListener('message', receive); post('ping') })
onBeforeUnmount(() => { cancelSync(); generation++; window.removeEventListener('message', receive) })

async function importSchoolPlan(event: MouseEvent) {
  const key = storageKey.value
  const owner = auth.user?.id
  if (!event.isTrusted || !owner || !key || busy.value) return
  const attempt = ++generation
  busy.value = true
  error.value = ''
  try {
    const result = await openAcademic({ owner, route: appRoute.value, type: 'curriculum' })
    if (attempt !== generation || !('pdf' in result) || !result.pdf) return
    const file = await takeSchoolPdf(result.id)
    if (attempt !== generation) return
    const filename = '学校培养计划.pdf'
    const plan = await previewCurriculum(new File([file], filename, { type: 'application/pdf' }))
    if (attempt === generation) keepPlan({ plan, filename, source: 'pdf', syncedAt: new Date().toISOString() }, key)
  } catch (reason) {
    if (attempt === generation) error.value = reason instanceof Error ? reason.message : '读取培养计划失败，请重试。'
  } finally {
    if (attempt === generation) busy.value = false
  }
}

async function importPdf(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const key = storageKey.value
  if (!file || !key || busy.value) return
  error.value = ''
  if (file.size > 10 * 1024 * 1024) {
    error.value = 'PDF 文件不能超过 10 MB。'
    return
  }
  const attempt = ++generation
  busy.value = true
  try {
    const plan = await previewCurriculum(file)
    if (attempt !== generation) return
    keepPlan({ plan, filename: file.name }, key)
  } catch (reason) {
    if (attempt === generation) error.value = reason instanceof Error ? reason.message : '读取培养计划失败，请重试。'
  } finally {
    if (attempt === generation) busy.value = false
  }
}

function removePlan() {
  try { localStorage.removeItem(storageKey.value) }
  catch { error.value = '浏览器拒绝删除保存的计划，请检查站点存储权限。'; return }
  saved.value = null
  error.value = ''
  resetFilters()
}

function courseReason(row: CourseCheck) {
  if (row.status === 'failed') return '必修 · 原成绩未通过'
  if (schoolData.value && row.status === 'missing' && !term.value) return '必修 · 学校标记未修'
  if (term.value && row.term && row.term < term.value) return '必修 · 前序学期尚无成绩'
  if (term.value && row.term === term.value) return '必修 · 计划建议本学期修读'
  return '必修 · 尚无已通过成绩'
}

function jumpToCourses(next: typeof filter.value) {
  scope.value = ''
  filter.value = next
  document.getElementById('curriculum-courses')?.scrollIntoView({ block: 'start' })
}

function showScope(value: Scope) {
  scope.value = value
  filter.value = 'all'
  query.value = ''
  document.getElementById('curriculum-courses')?.scrollIntoView({ block: 'start' })
}
</script>

<template>
  <section id="curriculum" class="glass-card mb-5 scroll-mt-24 overflow-hidden" aria-labelledby="curriculum-heading"
    :data-plan-id="syncId" :data-plan-owner="auth.user?.id" :data-plan-route="schoolRoute">
    <header class="curriculum-head flex flex-wrap items-start justify-between gap-4 p-5 sm:p-6">
      <div class="min-w-0 flex-1 basis-64">
        <h2 id="curriculum-heading" tabindex="-1" class="scroll-mt-24 font-display text-xl font-bold text-ink">培养计划核查</h2>
        <p v-if="saved" class="mt-2 break-words text-sm font-medium text-ink">{{ plan?.title || saved.filename }}</p>
        <p v-else class="mt-2 max-w-xl text-sm leading-6 text-sub">同步或导入执行计划 PDF，查看修读进度和选课建议。</p>
        <p v-if="saved" class="mt-1 break-words text-xs text-sub">{{ audit?.rows.length }} 门课程 · {{ saved.syncedAt ? (schoolData ? '学校学业明细 ' : '学校培养计划 PDF ') + new Date(saved.syncedAt).toLocaleString('zh-CN') : gradeDate ? '成绩同步于 ' + gradeDate : '等待成绩同步' }}</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <template v-if="academicAvailable">
          <select v-model="appRoute" class="input w-auto py-1.5 text-sm" aria-label="培养计划同步线路" :disabled="busy">
            <option value="webvpn">学校 WebVPN</option><option value="campus">校内直连</option>
          </select>
          <button type="button" class="btn-primary" :disabled="busy || !storageKey" @click="importSchoolPlan">{{ saved?.syncedAt ? '重新同步培养计划' : '从学校同步培养计划' }}</button>
        </template>
        <template v-else-if="extensionReady">
          <select v-model="schoolRoute" class="input w-auto py-1.5 text-sm" aria-label="培养计划同步线路" :disabled="busy">
            <option value="webvpn">学校 WebVPN</option><option value="direct">校内直连</option>
          </select>
          <button type="button" class="btn-primary" data-plan-sync :disabled="busy" @click="beginSync">{{ saved?.syncedAt ? '重新同步培养计划' : '从学校同步培养计划' }}</button>
        </template>
        <a v-else-if="!saved" :href="school" target="_blank" rel="noopener noreferrer" class="btn-ghost">仅打开学校教务</a>
        <label class="btn-ghost cursor-pointer focus-within:ring-2 focus-within:ring-primary-500" :class="{ 'opacity-60': busy }">
          <span>{{ busy && !progress ? '正在读取 PDF…' : saved ? '更换计划 PDF' : '导入培养计划 PDF' }}</span>
          <input type="file" accept="application/pdf,.pdf" aria-label="导入培养计划 PDF" :disabled="busy" class="sr-only" @change="importPdf">
        </label>
      </div>
    </header>

    <div v-if="error || progress || !saved || !extensionReady" class="border-t px-5 py-3 text-sm sm:px-6">
      <p v-if="error" role="alert" class="text-red-700 dark:text-red-300">{{ error }}</p>
      <div v-else-if="progress" class="flex flex-wrap items-center justify-between gap-2"><p role="status">{{ progress }}</p><button type="button" class="btn-ghost py-1" @click="cancelSync">取消同步</button></div>
      <p v-else-if="academicAvailable" class="text-sub">选好年级和专业后，在「执行计划预览」点「读取当前执行计划」。确认后小站解析 PDF，结果仅保存在本机当前账号。</p>
      <p v-else-if="!extensionReady" class="text-sub">
        请在电脑上<a href="/downloads/furzl-school-helper.zip" download class="font-semibold text-primary-700">下载教务助手扩展</a>，用 Edge 或 Chrome 加载解压后的文件夹，再刷新。
      </p>
      <p v-else class="text-sub">同步时，教务助手会将执行计划 PDF 发给小站解析。</p>
    </div>

    <div v-if="saved && plan" class="grid gap-5 p-5 sm:p-6">
      <div v-if="!hasAudit" class="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-primary-50/70 px-4 py-3 text-sm dark:bg-primary-900/20">
        <p>先同步本人成绩，课程状态和选课建议会自动出现。</p>
        <a href="#local-grades-heading" class="font-semibold text-primary-700 dark:text-primary-300">去同步成绩</a>
      </div>
      <p v-for="warning in plan.warnings" :key="warning" class="text-sm text-amber-800 dark:text-amber-300">{{ warning }}</p>
      <div class="audit-metrics grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div class="min-w-0 rounded-xl border p-3 sm:p-4">
          <div class="text-xs font-medium text-sub">必修完成度</div>
          <strong class="mt-1 block text-xl text-ink sm:text-2xl">{{ hasAudit && required.length ? percent + '%' : '—' }}</strong>
          <progress v-if="hasAudit && required.length" :value="completed" :max="required.length" aria-label="必修完成度" class="audit-meter mt-2 w-full" />
          <div v-if="hasAudit && required.length" class="mt-1 text-xs text-sub">{{ completed }} / {{ required.length }} 门</div>
        </div>
        <button type="button" class="rounded-xl border p-3 text-left sm:p-4" @click="jumpToCourses('complete')">
          <span class="text-xs font-medium text-sub">已完成课程</span>
          <strong class="mt-1 block text-xl text-emerald-700 dark:text-emerald-300 sm:text-2xl">{{ hasAudit ? allCompleted : '—' }}</strong>
        </button>
        <button type="button" class="rounded-xl border p-3 text-left sm:p-4" @click="jumpToCourses('required')">
          <span class="text-xs font-medium text-sub">未完成必修</span>
          <strong class="mt-1 block text-xl text-amber-700 dark:text-amber-300 sm:text-2xl">{{ hasAudit ? missing : '—' }}</strong>
        </button>
        <button type="button" class="rounded-xl border p-3 text-left sm:p-4" @click="jumpToCourses('review')">
          <span class="text-xs font-medium text-sub">待核对课程</span>
          <strong class="mt-1 block text-xl text-ink sm:text-2xl">{{ hasAudit ? reviewCount : '—' }}</strong>
        </button>
      </div>

      <div>
        <h3 class="mb-2 text-base font-bold text-ink">各栏目的学分</h3>
        <div class="grid gap-2 sm:grid-cols-2">
          <button v-for="group in groups" :key="group.scope" type="button"
            class="rounded-xl border p-3 text-left" :aria-pressed="scope === group.scope"
            :class="scope === group.scope ? 'border-primary-500 bg-primary-50/70 dark:bg-primary-900/20' : ''"
            @click="showScope(group.scope)">
            <span class="block font-semibold text-ink">{{ scopes[group.scope] }}</span>
            <span class="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-sub">
              <span v-if="group.required.length || group.requiredTotal">必修 {{ hasAudit ? group.requiredEarned : '—' }} / {{ group.requiredTotal }} 学分</span>
              <span v-if="group.target !== null || group.courses.some(row => row.nature === 'elective')">
                选修 {{ hasAudit ? (group.schoolGap === undefined ? '已匹配 ' : '已获 ') + group.elective : '—' }}{{ group.target === null ? '' : ' / 目标 ' + group.target }} 学分
              </span>
              <span v-if="group.notes.length">{{ group.notes.length }} 条计划说明</span>
            </span>
          </button>
        </div>
      </div>

      <section v-if="recommended" class="rounded-2xl border border-primary-200 bg-primary-50/40 p-4 dark:border-primary-800 dark:bg-primary-900/10" aria-labelledby="recommend-heading">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 id="recommend-heading" class="font-bold text-ink">选课建议</h3>
            <p class="mt-1 text-xs leading-5 text-sub">按培养计划学期排序。开课、先修条件和可选范围以学校为准。</p>
          </div>
          <label class="flex items-center gap-2 whitespace-nowrap text-xs text-sub">计划选课学期
            <select v-model="term" class="input w-auto min-w-24 py-1.5" @change="expanded = false">
              <option :value="null">全部学期</option>
              <option v-for="semester in terms" :key="semester" :value="semester">{{ termLabel(semester, plan.start_year) }}</option>
            </select>
          </label>
        </div>
        <button type="button" class="btn-sm-primary mt-3" @click="emit('recommend')">查看预选推荐</button>
        <ul v-if="recommended.required.length" class="mt-3 divide-y">
          <li v-for="row in recommended.required.slice(0, expanded ? undefined : 4)" :key="row.code" class="flex flex-wrap items-center justify-between gap-2 py-2.5">
            <div>
              <strong class="text-sm text-ink">{{ row.name }}</strong>
              <p class="mt-0.5 text-xs text-sub">{{ courseReason(row) }} · {{ termLabel(row.term, plan.start_year) }} · {{ row.credits }} 学分</p>
            </div>
            <button type="button" class="btn-ghost py-1.5 text-xs" @click="emit('search', row.code)">去选课查询</button>
          </li>
        </ul>
        <button v-if="recommended.required.length > 4" type="button" class="mt-1 text-sm font-medium text-primary-700 dark:text-primary-300" @click="expanded = !expanded">
          {{ expanded ? '收起建议' : '查看全部 ' + recommended.required.length + ' 门必修建议' }}
        </button>
        <p v-if="!recommended.required.length" class="mt-3 text-sm text-sub">当前范围没有待补的必修建议。需要核对的课程见下方清单。</p>
        <details v-if="recommended.electives.length" class="mt-3 border-t pt-3 text-sm">
          <summary class="cursor-pointer font-medium">查看选修备选（{{ recommended.electives.length }} 门）</summary>
          <p class="mt-1 text-xs text-sub">按已匹配学分筛出备选。请先核对栏目说明、已认定学分及方向要求。</p>
          <ul class="mt-2 divide-y">
            <li v-for="{row, gap} in recommended.electives" :key="row.code" class="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{{ row.name }} <small class="text-sub">{{ scopes[row.scope] }} · {{ row.credits }} 学分 · {{ schoolData ? '学校显示栏目还差' : '按匹配结果栏目还差' }} {{ gap }} 学分</small></span>
              <button type="button" class="btn-ghost py-1.5 text-xs" @click="emit('search', row.code)">去选课查询</button>
            </li>
          </ul>
        </details>
      </section>

      <section id="curriculum-courses" class="min-w-0 scroll-mt-24" aria-labelledby="curriculum-courses-label">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 id="curriculum-courses-label" class="font-bold text-ink">{{ scope ? scopes[scope] + '课程' : '课程核查清单' }}</h3>
          <input v-model="query" type="search" class="input w-full max-w-xs py-1.5 text-sm" aria-label="筛选培养计划课程" placeholder="课程名称、课程号或模块">
        </div>
        <div class="mt-3 flex flex-wrap gap-1.5">
          <button v-if="scope" type="button" class="btn-ghost py-1.5 text-xs" @click="scope = ''">查看全部栏目</button>
          <button v-for="tab in tabs" :key="tab.key" type="button" :aria-pressed="tab.key === filter"
            :class="tab.key === filter ? 'btn-primary' : 'btn-ghost'" class="py-1.5 text-xs" @click="filter = tab.key">{{ tab.label }}</button>
        </div>
        <p v-if="!matches.length" class="mt-3 text-sm text-sub">此筛选下没有课程。</p>
        <div v-else class="mt-3 max-h-[31rem] overflow-auto rounded-xl border" tabindex="0" aria-label="培养计划课程表">
          <table class="w-full text-left text-sm sm:min-w-[32rem]">
            <thead class="sticky top-0 bg-cream text-xs text-sub">
              <tr><th scope="col" class="w-[53%] p-3 sm:w-auto">课程</th><th scope="col" class="hidden p-3 sm:table-cell">类别</th><th scope="col" class="hidden p-3 sm:table-cell">学分 / 学期</th><th scope="col" class="p-3">核查结果</th></tr>
            </thead>
            <tbody class="divide-y">
              <tr v-for="row in matches" :key="row.code">
                <td class="break-words p-3"><span class="font-medium text-ink">{{ row.name }}</span><div class="text-xs text-sub">{{ row.code }}<template v-if="row.page"> · PDF 第 {{ row.page }} 页</template></div>
                  <div class="mt-1 text-xs text-sub sm:hidden">{{ scopes[row.scope] }} · {{ kindLabel[row.nature] }} · {{ row.credits }} 学分 · {{ termLabel(row.term, plan.start_year) }}<span v-if="row.module"> · {{ row.module }}</span></div>
                </td>
                <td class="hidden p-3 sm:table-cell">{{ scopes[row.scope] }} · {{ kindLabel[row.nature] }}<div v-if="row.module" class="text-xs text-sub">{{ row.module }}</div></td>
                <td class="hidden whitespace-nowrap p-3 sm:table-cell">{{ row.credits }} · {{ termLabel(row.term, plan.start_year) }}</td>
                <td class="p-3"><span :class="statusClass[row.status]" class="inline-block rounded-md px-2 py-0.5 text-xs font-semibold">{{ row.evidence === '学校标记在修' ? '在修' : schoolData && row.status === 'missing' ? '未修' : statusLabels[row.status] }}</span><div class="mt-1 text-xs text-sub">{{ row.evidence }}</div></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <div class="space-y-2 text-sm">
        <details v-if="plan.notes.length" class="rounded-xl border px-3 py-2.5">
          <summary class="cursor-pointer font-semibold text-ink">培养计划原文说明</summary>
          <ul class="mt-2 space-y-2 text-sub">
            <li v-for="note in plan.notes" :key="note.page + note.text"><strong>{{ scopes[note.scope] }} · PDF 第 {{ note.page }} 页</strong><p>{{ note.text }}</p></li>
          </ul>
        </details>
        <details v-if="!schoolData && audit?.unmatched.length" class="rounded-xl border px-3 py-2.5">
          <summary class="cursor-pointer font-semibold text-ink">{{ audit.unmatched.length }} 条已通过成绩待确认计入</summary>
          <p class="mt-2 text-xs leading-5 text-sub">通识选修、免修或课程替代可在学校“学生学业情况查询”核对。</p>
          <ul class="mt-2 space-y-1 text-sub">
            <li v-for="(row, i) in audit.unmatched" :key="i">{{ row.course_name }} · {{ row.course_code || '无课程号' }} · {{ row.credits || '学分未记载' }} 学分</li>
          </ul>
        </details>
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-sub">
          <p>{{ schoolData ? '已同步学校学业明细，修读状态与学分以教务系统为准。' : '暂无成绩也可能是正在修读。请以教务系统的学分认定为准。' }}</p>
          <button type="button" class="btn-ghost text-xs" :disabled="busy" @click="removePlan">清除本机计划</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.curriculum-head {
  background: linear-gradient(120deg, rgba(226, 243, 238, 0.85) 0%, rgba(251, 240, 221, 0.48) 100%);
  border-bottom: 1.5px dashed rgba(38, 53, 49, 0.16);
}
.audit-meter {
  appearance: none;
  height: .375rem;
  display: block;
  overflow: hidden;
  border-radius: 1rem;
}
.audit-meter::-webkit-progress-bar { background: #DCE6E2; border-radius: 1rem; }
.audit-meter::-webkit-progress-value { background: #2F7D63; border-radius: 1rem; }
.audit-meter::-moz-progress-bar { background: #2F7D63; border-radius: 1rem; }
.audit-ok { background: #E2F3EE; color: #1E503F; }
.audit-open { background: #FBF0DD; color: #8A531C; }
.audit-review { background: #FBE7D8; color: #9A4A2E; }
</style>
