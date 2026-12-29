<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import {
  getCourseCatalog, getStudyPlan, listSelectionNotices, saveStudyPlan,
  type CourseOption, type SelectionNotice, type StudyPlan,
} from '@/api/preselection'
import { useAuthStore } from '@/stores/auth'
import { useDialog } from '@/composables/useDialog'
import { isAppMode } from '@/utils/native'
import {
  checkPlan, courseConflicts, courseQuery, filterCourses, MAX_PLAN_COURSES, requiresReview,
  matchesGap, overlappingWeeks, referenceConflicts, referenceSlots, reviewPlan, scheduledSlots, schoolSource, selectionTermLabel, type PlannedQuery,
} from '@/utils/preselection'
import { DAYS, describeWeeks, scheduleWeeks } from './schedule/calendar'
import ScheduleWeekPicker from './schedule/ScheduleWeekPicker.vue'
import ScheduleWeekGrid from './schedule/ScheduleWeekGrid.vue'
import ReferenceSchedule from './preselection/ReferenceSchedule.vue'
import type { ScheduleRecord } from '@/types'
import ListedCapacity from './preselection/ListedCapacity.vue'
import CourseSuggestions from './preselection/CourseSuggestions.vue'
import EnrollmentReview from './preselection/EnrollmentReview.vue'
import LiveSelection from './preselection/LiveSelection.vue'
import { useLiveSelection } from '@/composables/useLiveSelection'
import { usePrivateSelection } from '@/composables/usePrivateSelection'
import { nativeEnrollmentAvailable } from '@/utils/schoolEnrollment'
import type { EnrollmentLink, ReviewResult } from '@/utils/enrollmentReview'
import { curriculumTerm, type CurriculumAdvice } from '@/utils/courseSuggestions'

const props = defineProps<{ visible?: boolean; advice?: CurriculumAdvice | null; suggestionRequest: number; link?: EnrollmentLink }>()
const emit = defineEmits<{ search: [query: PlannedQuery]; close: []; resetQuery: []; study: [target: string] }>()
const auth = useAuthStore()
const appMode = isAppMode()
const { showConfirm, showToast } = useDialog()
const owner = auth.user?.id
let disposed = false
const current = () => !disposed && owner && owner === auth.user?.id
const loading = ref(false)
const saving = ref(false)
const checks = ref<InstanceType<typeof EnrollmentReview>>()
const reviewing = computed(() => !!checks.value?.running)
const busy = computed(() => loading.value || saving.value || reviewing.value || !!props.link?.busy)
const loadError = ref('')
const saveError = ref('')
const listing = shallowRef<Awaited<ReturnType<typeof listSelectionNotices>>>()
const notice = shallowRef<SelectionNotice>()
const { live, start: startLive, stop: stopLive } = useLiveSelection(
  () => notice.value?.term, () => auth.user?.id, () => props.link,
)
const cloudEnabled = import.meta.env.VITE_PLANNER_READ_ONLY !== 'true' && !import.meta.env.VITE_PLANNER_FIXTURE
const { cloud, publish, pause, erase } = usePrivateSelection(
  () => cloudEnabled && props.visible !== false ? notice.value?.term : undefined,
  () => auth.user?.id, live,
)
async function eraseSelection() {
  const previous = cloud.data
  if (!previous || !await showConfirm('从小站账号删除本学期的选课记录？各设备的账号记录将清除，已打开的教务窗口仍可显示本机结果。学校选课和本地预选不受影响。')) return
  if (current() && previous === cloud.data) await erase()
}
const saved = shallowRef<StudyPlan>()
const catalog = shallowRef<CourseOption[]>([])
const selected = shallowRef<CourseOption[]>([])
const selectedIds = computed(() => new Set(selected.value.map(c => c.id)))
const byId = computed(() => new Map(catalog.value.map(c => [c.id, c])))
const reference = shallowRef<ScheduleRecord | null>(null)
const referenceTimes = computed(() => reference.value ? referenceSlots(reference.value) : [])
const review = computed(() => reviewPlan(selected.value, byId.value, referenceTimes.value))
const dirty = computed(() => {
  const ids = saved.value?.course_ids ?? []
  return ids.length !== selected.value.length || ids.some((id, i) => id !== selected.value[i].id)
})

const mode = ref<'catalog' | 'suggestions' | 'grid' | 'review'>(props.suggestionRequest ? 'suggestions' : 'catalog')
watch(() => props.suggestionRequest, request => { if (request) mode.value = 'suggestions' })
const advice = computed(() => props.advice?.owner === owner ? props.advice : null)
const semester = ref<number | null>(null)
watch([() => notice.value?.term, () => advice.value?.owner, () => advice.value?.startYear], ([term, , year]) => {
  semester.value = term ? curriculumTerm(term, year) : null
})
const currentCourses = computed(() => selected.value.filter(c => byId.value.has(c.id)))
const week = ref<number | null>(null)
const grid = ref<HTMLElement>()
const checklist = ref<HTMLElement>()
const filters = ref<HTMLElement>()
const controls = ref<HTMLElement>()
const gap = ref<{ day: number; lesson: number; week: number | null }>()
const replacement = shallowRef<CourseOption>()
const gridSlots = computed(() => review.value.slots.concat(referenceTimes.value))

function resultFor(course: CourseOption): ReviewResult | undefined {
  const snapshot = live.value.selection
  const row = snapshot?.identity === 'verified' &&
    snapshot.rows.find(r => r.code === course.code.trim() && r.group === course.group.trim())
  if (row) return {
    state: row.state === '未选上' ? '已拒绝' : row.state, canApply: false,
    details: ['本次教务核验', row.teacher, row.time, row.location].filter(Boolean),
  }
  const feedback = notice.value && props.link?.feedback?.(course, notice.value.term)
  return feedback ?? checks.value?.results.get(course.id)
}
function canCheckClass(course: CourseOption, result?: ReviewResult) {
  if (import.meta.env.VITE_PLANNER_READ_ONLY === 'true') return false
  const link = props.link
  const term = notice.value?.term
  if (!term || !link || !course.code.trim() || !course.group.trim() || !selectedIds.value.has(course.id) ||
    !byId.value.has(course.id) || link.feedback?.(course, term)) return false
  if (result && !result.canApply) return false
  if (currentCourses.value.some(c => c.id !== course.id && c.code.trim() === course.code.trim() &&
    c.group.trim() === course.group.trim())) return false
  return !!link.native || !!(link.linked && link.supportsApply && link.run && link.prepare &&
    link.term === term && link.search && ['open', 'empty', 'category'].includes(link.state || ''))
}
const blocked = computed(() => busy.value || dirty.value || !!loadError.value || !!saveError.value)
const plannedSlots = computed(() => review.value.rows.flatMap(({ course, stale, conflicts }) => {
  if (stale) return []
  const others = conflicts.length ? currentCourses.value.filter(c => c.id !== course.id)
    .flatMap(scheduledSlots).concat(referenceTimes.value) : []
  return scheduledSlots(course).map(slot => ({ course, conflicts: overlappingWeeks({ slots: [slot] }, others) }))
}))
const planStyles = computed(() => {
  const styles: Array<'planned' | 'pending' | 'conflict' | 'reference'> = []
  for (const { course, conflicts } of plannedSlots.value) {
    const overlap = week.value === null ? conflicts.length : conflicts.includes(week.value)
    styles.push(overlap ? 'conflict' : resultFor(course)?.state === '待筛选' ? 'pending' : 'planned')
  }
  styles.push(...referenceTimes.value.map(() => 'reference' as const))
  return styles
})

function jump(element?: HTMLElement | null) {
  element?.focus({ preventScroll: true })
  element?.scrollIntoView({ block: 'start' })
}
function focusCourse(index: number) {
  const item = plannedSlots.value[index]
  if (!item) {
    const slot = gridSlots.value[index]
    if (slot) showToast(['原课表', slot.name, slot.location, describeWeeks(slot.weeks)].filter(Boolean).join(' · '))
    return
  }
  jump(checklist.value?.children[selected.value.findIndex(c => c.id === item.course.id)] as HTMLElement)
}
async function findGap(day: number, lesson: number) {
  if (busy.value) return
  clearFilters()
  gap.value = { day, lesson, week: week.value }
  mode.value = 'catalog'
  await nextTick()
  jump(filters.value)
}
const classDays = computed(() => {
  const days = gridSlots.value
    .filter(slot => week.value === null || slot.weeks.includes(week.value))
    .map(slot => slot.weekday)
  return [...new Set(days)].sort((a, b) => a - b)
})
function showDay(index: number) {
  const scroll = grid.value?.querySelector<HTMLElement>('.schedule-board__scroll')
  const headers = scroll?.querySelectorAll<HTMLElement>('.schedule-day')
  if (scroll && headers?.[index]) scroll.scrollLeft = headers[index].offsetLeft - headers[0].offsetLeft
}
watch([grid, classDays], () => showDay(classDays.value[0] ?? 0), { flush: 'post' })
const weeks = computed(() => scheduleWeeks(gridSlots.value))
watch(weeks, values => { if (week.value !== null && !values.includes(week.value)) week.value = null })

const keyword = ref('')
const campus = ref('')
const category = ref('')
const weekday = ref<number | null>(null)
const page = ref(1)
const PAGE_SIZE = 8
const campuses = computed(() => [...new Set(catalog.value.map(c => c.campus).filter(Boolean))])
const categories = computed(() => [...new Set(catalog.value.map(c => c.category).filter(Boolean))])
const filtered = computed(() => {
  const found = filterCourses(catalog.value, keyword.value, campus.value, category.value, weekday.value)
  const slot = gap.value
  const previous = replacement.value
  if (slot) return found.filter(c => !selectedIds.value.has(c.id) && matchesGap(c, slot.day, slot.lesson, slot.week))
  if (previous) return found.filter(c => !selectedIds.value.has(c.id) && c.code.trim() === previous.code.trim())
  return found
})
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / PAGE_SIZE)))
watch(pageCount, count => { page.value = Math.min(page.value, count) })
watch(selectedIds, ids => { if (replacement.value && !ids.has(replacement.value.id)) clearFilters() })
watch(mode, next => { if (next !== 'catalog' && (gap.value || replacement.value)) clearFilters() })
const visibleRows = computed(() => {
  if (mode.value === 'suggestions') return []
  if (mode.value !== 'catalog') return review.value.rows.map(row => ({
    ...row, result: row.stale ? undefined : resultFor(row.course),
  }))
  const start = (page.value - 1) * PAGE_SIZE
  return filtered.value.slice(start, start + PAGE_SIZE).map(course => ({
    course, result: undefined, stale: false, needsReview: requiresReview(course),
    conflicts: courseConflicts(course, currentCourses.value.filter(c => c.id !== replacement.value?.id), referenceTimes.value),
    references: referenceConflicts(course, referenceTimes.value),
  }))
})
watch([keyword, campus, category, weekday], () => { page.value = 1 })

function clearFilters() {
  gap.value = replacement.value = undefined
  keyword.value = campus.value = category.value = ''
  weekday.value = null
  page.value = 1
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
})
function stamp(value: string) {
  const d = new Date(value)
  return Number.isFinite(d.getTime()) ? timeFormat.format(d) : ''
}

async function refresh(term?: string) {
  if (!current() || busy.value) return
  if (dirty.value && !await showConfirm('预选有未保存的修改。要放弃这些修改，重新读取账号中的预选吗？')) return
  if (!current() || busy.value) return
  loading.value = true
  loadError.value = ''
  emit('resetQuery')
  try {
    const next = await listSelectionNotices()
    if (!current()) return
    const target = term || notice.value?.term || next.items.find(item => item.term === next.active_term)?.term || next.items[0]?.term
    if (!target) {
      listing.value = next
      return
    }
    if (!next.items.some(item => item.term === target)) {
      throw new Error('此学期的通知已更新，请重新打开选课预排。')
    }
    if (!saved.value) {
      listing.value = next
      notice.value = next.items.find(item => item.term === target)
    }
    // 目录与本人清单均加载成功后再一起切换，失败时保留原有草稿。
    const [data, plan] = await Promise.all([getCourseCatalog(target), getStudyPlan(target)])
    if (!current() || !owner) return
    if (data.notice.term !== target) throw new Error('读取的课程目录与所选学期不一致，请刷新。')
    const courses = checkPlan(plan, owner, target)
    if (saved.value?.term !== target) {
      reference.value = null
      week.value = null
      clearFilters()
      if (mode.value !== 'suggestions') mode.value = courses.length ? 'grid' : 'catalog'
    }
    listing.value = next
    notice.value = data.notice
    catalog.value = data.courses
    saved.value = plan
    selected.value = courses
    if (!campuses.value.includes(campus.value)) campus.value = ''
    if (!categories.value.includes(category.value)) category.value = ''
    page.value = Math.min(page.value, pageCount.value)
    saveError.value = ''
  } catch (error) {
    if (current()) loadError.value = error instanceof Error ? error.message : '读取选课通知失败，请稍后再试。'
  } finally {
    if (current()) loading.value = false
  }
}

function changeTerm(event: Event) {
  const select = event.target as HTMLSelectElement
  const next = select.value
  select.value = notice.value?.term ?? ''
  void refresh(next)
}

function toggle(course: CourseOption) {
  if (!current() || busy.value) return
  if (selectedIds.value.has(course.id)) {
    selected.value = selected.value.filter(c => c.id !== course.id)
    emit('resetQuery')
  } else if (byId.value.has(course.id)) {
    if (selected.value.length >= MAX_PLAN_COURSES) {
      showToast(`每学期最多预选 ${MAX_PLAN_COURSES} 个教学班。`)
      return
    }
    selected.value = [...selected.value, course]
  }
}

async function findAlternative(course: CourseOption, swap = false) {
  clearFilters()
  if (swap && course.code.trim()) replacement.value = course
  else keyword.value = course.code || course.name
  mode.value = 'catalog'
  await nextTick()
  jump(filters.value)
}

async function swapClass(course: CourseOption) {
  const previous = replacement.value
  if (!previous || busy.value || !previous.code.trim() || previous.code.trim() !== course.code.trim()) return
  if (!await showConfirm(`将「${previous.name}」${previous.group} 换成 ${course.group}（${course.teacher}）？仅调整小站预选，不会在学校退选或申请。`)) return
  if (!current() || busy.value || previous !== replacement.value || !selectedIds.value.has(previous.id) ||
      selectedIds.value.has(course.id) || byId.value.get(course.id) !== course) return
  selected.value = selected.value.map(c => c.id === previous.id ? course : c)
  emit('resetQuery')
  clearFilters()
  mode.value = 'grid'
  await nextTick()
  jump(controls.value)
}

async function save() {
  if (!current() || !owner || busy.value || !dirty.value || !notice.value || !saved.value) return
  const term = notice.value.term
  saving.value = true
  saveError.value = ''
  try {
    const plan = await saveStudyPlan({
      term, owner_id: owner, base_revision: saved.value.revision,
      catalog_revision: notice.value.revision, course_ids: selected.value.map(c => c.id),
    })
    if (!current()) return
    selected.value = checkPlan(plan, owner, term)
    saved.value = plan
    showToast('已保存到本人账号，其他设备可刷新查看。')
  } catch (error) {
    if (!current()) return
    saveError.value = error instanceof Error ? error.message : '未确认保存结果，请刷新后核对。'
    emit('resetQuery')
  } finally {
    if (current()) saving.value = false
  }
}

async function openReview() {
  // 从另一台设备回来核对时读取最新清单，未保存的本地修改仍优先保留。
  if (!dirty.value && !busy.value) await refresh()
  if (current()) {
    mode.value = 'review'
    await nextTick()
    jump(controls.value)
  }
}
const bulletin = computed(() => listing.value?.items.find(item => item.term === notice.value?.term))
defineExpose({ bulletin, openReview, reviewing, stopReview: () => checks.value?.stop() })

function handoff(course: CourseOption) {
  if (!current() || busy.value || !notice.value || !selectedIds.value.has(course.id) || loadError.value || saveError.value) return
  const query = courseQuery(course, notice.value.term, byId.value)
  if (query) emit('search', query)
  else showToast('无法预填查询词，请在学校页面手动核对。')
}

onMounted(() => { void refresh() })
onBeforeUnmount(() => { disposed = true })
onBeforeRouteLeave(() => {
  if (!current()) return true
  if (saving.value) {
    showToast('正在保存预选，请稍候。')
    return false
  }
  return !dirty.value || showConfirm('预选有未保存的修改，离开会丢失这些修改。仍要离开吗？')
})
</script>


<template>
  <section aria-labelledby="plan-heading" class="glass-card p-4 sm:p-6 text-sm text-ink plan-panel">
    <div class="flex items-center justify-between gap-3 flex-wrap">
      <h2 id="plan-heading" class="font-display text-xl font-bold">选课通知与预排</h2>
      <div class="flex items-center gap-2">
        <button type="button" class="btn-sm" :disabled="busy" @click="refresh()">刷新通知与预选</button>
        <button type="button" class="btn-sm" @click="emit('close')">收起</button>
      </div>
    </div>
    <p class="mt-2 text-sub">预选不占名额。第一轮满额仍可按校方规则申请，超额可能随机筛选。</p>
    <p v-if="loading" role="status" class="mt-3 text-sub">正在加载预选…</p>
    <div v-if="loadError" role="alert" class="mt-3 rounded-xl bg-honey-soft p-3">
      {{ loadError }} <span v-if="saved">下方保留的是上一次加载的内容。</span>
      <button class="btn-sm ml-2" type="button" :disabled="busy" @click="refresh()">重新加载</button>
    </div>
    <p v-if="listing?.sync_note && !notice?.manual" class="mt-3 text-sub" role="status">{{ listing.sync_note }}</p>
    <p v-if="!loading && !loadError && !notice" class="mt-4 rounded-2xl bg-cream p-5">
      暂无选课通知。
    </p>
    <template v-if="notice">
      <div class="mt-4 rounded-2xl bg-cream p-4 leading-6">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label v-if="listing && listing.items.length > 1" class="flex flex-wrap items-center gap-1 min-w-0 font-bold">学期
            <select class="input !w-auto max-w-full !py-1" aria-label="预选学期" :value="notice.term" :disabled="busy" @change="changeTerm">
              <option v-for="item in listing.items" :key="item.term" :value="item.term">{{ selectionTermLabel(item.term) }}</option>
            </select>
          </label>
          <span v-else class="font-bold">{{ selectionTermLabel(notice.term) }}</span>
          <span v-if="notice.published_on" class="text-xs text-sub">{{ notice.published_on }} 发布</span>
          <span v-if="notice.manual" class="text-xs text-sub">目录由管理员补录</span>
          <span v-else-if="listing?.checked_at" class="text-xs text-sub">最近检查 {{ stamp(listing.checked_at) }}</span>
        </div>
        <h3 class="mt-2 font-display font-bold text-base">{{ notice.title }}</h3>
        <ol v-if="notice.rounds.length" class="mt-2 space-y-1 list-disc pl-5">
          <li v-for="(round, i) in notice.rounds" :key="i" class="whitespace-pre-line">{{ round }}</li>
        </ol>
        <p v-else-if="schoolSource(notice.url)" class="mt-1 text-sub">轮次和时间见通知原文。</p>
        <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <a v-if="schoolSource(notice.url)" class="source" :href="schoolSource(notice.url)" target="_blank" rel="noopener noreferrer">查看通知原文 ↗</a>
          <a v-if="schoolSource(notice.attachment_url)" class="source" :href="schoolSource(notice.attachment_url)" target="_blank" rel="noopener noreferrer">
            {{ notice.attachment || '查看课程附件' }} ↗
          </a>
          <span v-else-if="notice.attachment" class="text-sub">附件 · {{ notice.attachment }}</span>
          <span v-if="notice.sheet_name && notice.sheet_name !== notice.attachment" class="text-sub">课程表 · {{ notice.sheet_name }}</span>
        </div>
        <p v-if="!schoolSource(notice.url) || !schoolSource(notice.attachment_url)" class="mt-1 text-sub">
          登录教务平台查看原文和附件。
        </p>
        <p v-if="notice.retained_from" class="mt-2 rounded-lg bg-honey-soft px-3 py-1.5">
          通知已更新，课程暂用旧目录。
          <a v-if="schoolSource(notice.retained_from) && notice.retained_from !== notice.url" class="source" :href="schoolSource(notice.retained_from)" target="_blank" rel="noopener noreferrer">查看目录来源 ↗</a>
        </p>
        <p v-for="(warning, i) in notice.warnings" :key="i" class="mt-2 rounded-lg bg-honey-soft px-3 py-1.5">{{ warning }}</p>
      </div>
      <template v-if="saved">
        <div class="plan-actions mt-4 flex items-center justify-between gap-2" :class="{ 'plan-app': appMode }">
          <div class="min-w-0" aria-live="polite">
            <strong>已预选 {{ selected.length }} 个教学班</strong>
            <span class="block text-xs text-sub sm:ml-2 sm:inline">{{ dirty ? '修改未保存' : saved.updated_at ? '已保存 · ' + stamp(saved.updated_at) : '最多 ' + MAX_PLAN_COURSES + ' 个' }}</span>
          </div>
          <button v-if="dirty || saving" type="button" class="btn-primary shrink-0" :disabled="busy || !dirty" @click="save">
            {{ saving ? '正在保存…' : '保存预选' }}
          </button>
          <button v-else-if="selected.length" type="button" class="btn-sm-primary shrink-0"
            @click="mode = mode === 'review' ? 'grid' : 'review'; jump(controls)">
            {{ mode === 'review' ? '返回周表' : '待选清单' }}
          </button>
          <button v-else-if="catalog.length" type="button" class="btn-sm-primary shrink-0" @click="mode = 'catalog'; jump(controls)">
            找课
          </button>
        </div>
        <p v-if="saveError" class="mt-3 rounded-xl bg-honey-soft p-3" role="alert">{{ saveError }} 本页仍保留你的修改。</p>
        <p v-if="review.stale || review.incomplete || review.conflicts" class="mt-3 rounded-xl bg-honey-soft px-3 py-2 leading-6" role="status">
          <span v-if="review.stale">{{ review.stale }} 个教学班已变更或失效，保留在核对清单中，暂不排入网格。 </span>
          <span v-if="review.incomplete">{{ review.incomplete }} 个教学班待核对，未识别的时段不参与冲突检查。 </span>
          <span v-if="review.conflicts">{{ review.conflicts }} 个教学班有时间冲突，请核对具体周次。 </span>
        </p>
        <div ref="controls" tabindex="-1" class="my-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" role="group" aria-label="选课预排视图">
          <button type="button" class="btn-sm" :aria-pressed="mode === 'catalog'" @click="mode = 'catalog'">可选课程</button>
          <button type="button" class="btn-sm" :aria-pressed="mode === 'suggestions'" @click="mode = 'suggestions'">培养计划推荐</button>
          <button type="button" class="btn-sm" :aria-pressed="mode === 'grid'" @click="mode = 'grid'">预选课表</button>
          <button type="button" class="btn-sm" :disabled="busy" :aria-pressed="mode === 'review'" @click="openReview">正式选课核对</button>
        </div>
        <p v-if="dirty && selected.length" class="mb-2 text-sub">保存后可核对教务。</p>
        <LiveSelection :live="live" :term="notice.term" :planned="selected" :native="nativeEnrollmentAvailable"
          :cloud="cloud" :cloud-enabled="cloudEnabled" @publish="publish" @pause="pause" @erase="eraseSelection"
          :busy="busy" :owner="owner || ''" :linked="!!link?.linked"
          :enrollment-id="link?.supportsLive ? link.id : ''" @start="startLive" @stop="stopLive" />
        <a v-if="!nativeEnrollmentAvailable && !link?.supportsLive && live.note" class="btn-sm" download
          href="/downloads/furzl-school-helper.zip">下载教务助手 0.11.1</a>
        <EnrollmentReview v-if="selected.length" v-show="(mode === 'review' || mode === 'grid' || reviewing) && !live.active"
          :owner="owner || ''"
          ref="checks" :key="[notice.term, notice.revision, !!loadError, !!saveError].join('/')" :courses="currentCourses" :term="notice.term" :link="link"
          :disabled="loading || saving || !!loadError || !!saveError || dirty || !!link?.busy" />
        <ReferenceSchedule v-model="reference" :term="notice.term" :disabled="busy" />
        <CourseSuggestions v-if="mode === 'suggestions'" v-model:campus="campus" v-model:semester="semester"
          :advice="advice" :catalog="catalog" :reference="referenceTimes"
          :campuses="campuses" :selected="currentCourses" :busy="busy || !!loadError"
          :incomplete="!!(review.incomplete || review.stale)" @add="toggle" @browse="findAlternative" @study="emit('study', $event)" />
        <template v-else-if="mode === 'catalog'">
          <p v-if="!catalog.length" class="rounded-xl bg-cream p-4">课程目录待更新。</p>
          <template v-else>
            <div ref="filters" tabindex="-1" class="filters">
              <div v-if="gap || replacement" class="w-full rounded-xl bg-mint-soft p-3">
                <p v-if="gap">空档找课 · {{ gap.week ? '第 ' + gap.week + ' 周' : '全学期' }} {{ DAYS[gap.day] }} 第 {{ gap.lesson }} 节</p>
                <p v-if="replacement">为 {{ replacement.name }} · {{ replacement.group }} 班选替代班次，按替换后的课表检查冲突。</p>
                <button type="button" class="mt-1 text-xs font-bold underline" @click="clearFilters(); mode = 'grid'">返回预选课表</button>
              </div>
              <label class="label search">查找课程
                <input v-model="keyword" class="input mt-1" type="search" placeholder="课程名、课程号、教学班或教师" maxlength="100">
              </label>
              <label v-if="campuses.length" class="label">校区
                <select v-model="campus" class="input mt-1"><option value="">全部校区</option>
                  <option v-for="area in campuses" :key="area" :value="area">{{ area }}</option>
                </select>
              </label>
              <label v-if="categories.length" class="label">类别
                <select v-model="category" class="input mt-1"><option value="">全部类别</option>
                  <option v-for="kind in categories" :key="kind" :value="kind">{{ kind }}</option>
                </select>
              </label>
              <label class="label">上课日
                <select v-model="weekday" class="input mt-1"><option :value="null">全部日期</option>
                  <option v-for="(day, i) in DAYS" :key="day" :value="i">{{ day }}</option>
                  <option :value="-1">时间待核对</option>
                </select>
              </label>
            </div>
            <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
              <p class="text-xs text-sub" role="status">{{ filtered.length ? '匹配 ' + filtered.length + ' / ' + catalog.length + ' 条' : '未找到匹配的课程' }}</p>
              <button type="button" class="btn-sm" @click="clearFilters">清除筛选</button>
            </div>
          </template>
        </template>
        <div v-else-if="mode === 'review' && !selected.length" class="flex flex-wrap items-center gap-3 rounded-xl bg-cream p-4">
          <span>你还没有预选教学班。</span>
          <button type="button" class="btn-sm-primary" @click="mode = 'catalog'">查看可选课程</button>
        </div>
        <div :class="{ 'plan-split': mode === 'grid' }">
          <div v-if="mode === 'grid'" class="min-w-0">
            <ScheduleWeekPicker v-model="week" :weeks="weeks" compact />
            <p class="my-2 text-xs leading-5 text-sub">点「＋」找课，点课程查看清单。冲突按整学期检查。</p>
            <div ref="grid">
              <div v-if="classDays.length" class="mb-2 flex flex-wrap gap-2 lg:hidden" role="group" aria-label="跳转到上课日">
                <button v-for="day in classDays" :key="day" type="button" class="btn-sm" @click="showDay(day)">{{ DAYS[day] }}</button>
              </div>
              <ScheduleWeekGrid :slots="gridSlots" :week="week" :plan-styles="planStyles"
                @plan-search="findGap" @plan-focus="focusCourse" compact />
            </div>
          </div>
          <div class="min-w-0">
            <template v-if="mode === 'grid' || mode === 'review'">
              <h3 class="mt-2 font-display text-base font-bold">待选清单 · 全学期</h3>
              <p v-if="selected.length" class="mt-1 text-xs leading-5 text-sub">移除或换班只改预选，不会在学校退选。</p>

            </template>
            <ul v-if="visibleRows.length" ref="checklist" class="mt-3 divide-y divide-dashed divide-ink/20" aria-label="教学班列表">
              <li v-for="{ course, stale, conflicts, references, needsReview, result } in visibleRows" :key="course.id" tabindex="-1" class="course-row">
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-2">
                    <h4 class="font-bold">{{ course.name }}</h4>
                    <span v-if="course.credits" class="tag-badge">{{ course.credits }} 学分</span>
                    <span v-if="course.category" class="text-xs text-sub">{{ course.category }}</span>
                  </div>
                  <p class="selectable mt-1">{{ [course.code, course.group, course.teacher].filter(Boolean).join(' · ') }}</p>
                  <p v-if="course.audience" class="text-xs text-sub">面向 {{ course.audience }}</p>
                  <ListedCapacity :capacity="course.capacity" />
                  <div v-if="result" class="mt-2 text-xs leading-5">
                    <strong class="inline-block rounded-md px-2 py-0.5"
                      :class="['已选', '可选'].includes(result.state) ? 'bg-mint-soft' : 'bg-honey-soft'">
                      教务 · {{ result.state === '待筛选' ? '已申请 · 待筛选' : result.state }}
                    </strong>
                    <p v-for="line in result.details" :key="line" :class="line.includes('变更提示') ? 'warning' : 'mt-0.5'">{{ line }}</p>
                  </div>
                </div>
                <div class="min-w-0 text-sub">
                  <p v-if="course.time" class="whitespace-pre-line">{{ course.time }}</p>
                  <template v-else>
                    <p v-for="(slot, i) in course.slots" :key="i">{{ DAYS[slot.weekday] }} 第 {{ slot.lesson_start }}–{{ slot.lesson_end }} 节 · {{ describeWeeks(slot.weeks) }}</p>
                  </template>
                  <p v-if="course.location || course.campus" class="text-xs whitespace-pre-line">{{ [course.campus, course.location].filter(Boolean).join(' · ') }}</p>
                  <p v-if="stale" class="warning">目录已变更或失效，请重新挑选教学班。</p>
                  <p v-if="needsReview" class="warning">{{ course.warning || '上课时间待核对' }}</p>
                  <p v-if="conflicts.length" class="warning">时间冲突 · {{ describeWeeks(conflicts) }}</p>
                  <p v-if="references.length" class="mt-1 text-xs">涉及原课表 · {{ references.join('、') }}</p>
                </div>
                <div class="actions flex flex-wrap items-center gap-2 sm:justify-end">
                  <button v-if="stale" type="button" class="btn-sm-primary" @click="findAlternative(course)">重新挑选</button>
                  <template v-else-if="mode === 'review' || mode === 'grid'">
                    <template v-if="link && canCheckClass(course, result)">
                      <button v-if="link.native" type="button" class="btn-sm-primary" :disabled="blocked"
                        @click="checks?.openNative(course, $event)">核对并申请</button>
                      <button v-else type="button" class="btn-sm-primary" :disabled="blocked"
                        :data-review-for="link.id" :data-review-run="link.run" :data-review-term="notice.term"
                        :data-review-codes="JSON.stringify([course.code.trim()])" :data-prepare-group="course.group.trim()"
                        @click="link.prepare?.(course, notice.term, $event)">核对并申请</button>
                    </template>
                    <button v-if="!link?.native" type="button" class="btn-sm"
                      :disabled="busy || !!loadError || !!saveError" @click="handoff(course)">带入选课查询</button>
                    <button v-if="course.code.trim()" type="button" class="btn-sm" :disabled="busy" @click="findAlternative(course, true)">换班</button>
                  </template>
                  <button v-if="selectedIds.has(course.id)" type="button" class="btn-sm" :disabled="busy" @click="toggle(course)">
                    {{ mode === 'catalog' ? '已预选 · 移除' : '移除' }}
                  </button>
                  <button v-else-if="replacement && mode === 'catalog'" type="button" class="btn-sm-primary" :disabled="busy" @click="swapClass(course)">替换预选</button>
                  <button v-else type="button" class="btn-sm-primary" :disabled="busy" @click="toggle(course)">加入预选</button>
                </div>
              </li>
            </ul>
          </div>
        </div>
        <nav v-if="mode === 'catalog' && pageCount > 1" class="mt-3 flex flex-wrap items-center justify-center gap-3" aria-label="课程目录翻页">
          <button type="button" class="btn-sm" :disabled="page <= 1" @click="page--">上一页</button>
          <span class="text-sub" aria-live="polite">{{ page }} / {{ pageCount }}</span>
          <button type="button" class="btn-sm" :disabled="page >= pageCount" @click="page++">下一页</button>
        </nav>
      </template>
    </template>
  </section>
</template>


<style scoped>
.plan-panel { overflow-wrap: anywhere; }
.plan-panel [tabindex="-1"] { scroll-margin: calc(var(--header-h) + 5.5rem) 0; }
.plan-panel .course-row:focus { outline: 2px solid var(--sky); outline-offset: 3px; border-radius: .6rem; }
.plan-actions { background: var(--card); padding: .5rem 0; }
.plan-split { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
.plan-split .course-row { grid-template-columns: minmax(0, 1fr); gap: .5rem; }
.plan-split .actions { max-width: none; justify-content: flex-start; }
@media (min-width: 1024px) {
  .plan-split { grid-template-columns: minmax(0, 1fr) minmax(19rem, 32%); gap: 1.5rem; }
}
.plan-split :deep(.schedule-course[data-plan-style]) { padding: .25rem; }
.plan-split :deep(.schedule-course__name) { overflow-wrap: anywhere; }
.plan-split :deep(.schedule-cell__add) { opacity: .7; color: var(--sky); }
.plan-split :deep(.schedule-course[data-plan-style="reference"]) {
  background: var(--paper-deep);
  border-color: var(--sub);
}
.plan-split :deep(.schedule-course[data-plan-style="conflict"]) {
  background: var(--honey-soft);
  border-color: var(--orange-deep);
}
.plan-split :deep(.schedule-course[data-plan-style="pending"]) { border-style: dashed; border-color: var(--sky); }
.plan-panel button:disabled { cursor: not-allowed; opacity: .55; }
.plan-panel button[aria-pressed="true"] {
  background: var(--mint-soft);
  border-color: var(--sky);
  color: var(--ink);
}
.source {
  color: var(--sky);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: .2em;
}
.filters { display: flex; flex-wrap: wrap; gap: .75rem; align-items: flex-end; }
.filters > label { flex: 1 1 8rem; min-width: 0; margin: 0; }
.filters .search { flex: 2 1 17rem; }
.course-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  align-items: center;
  gap: 1rem;
  line-height: 1.65;
  padding: 1rem 0;
}
.actions { max-width: 11rem; }
.warning {
  width: fit-content;
  margin-top: .25rem;
  padding: .1rem .45rem;
  border-radius: .5rem;
  font-size: .8rem;
  color: var(--ink);
  background: var(--honey-soft);
}
.plan-panel :deep(.schedule-course--single) { background: var(--mint-soft); color: var(--ink); }
.plan-panel :deep(.schedule-day) { background: var(--paper-deep); color: var(--ink); }
.plan-panel :deep(.week-compact__arrow),
.plan-panel :deep(.week-compact__select) { color: var(--sky); }
.plan-panel :deep(.schedule-day small),
.plan-panel :deep(.schedule-time span) { color: var(--sub); }
.plan-panel :deep(.schedule-time),
.plan-panel :deep(.schedule-corner) {
  position: sticky;
  left: 0;
  z-index: 5;
  background: var(--paper);
  color: var(--ink);
  border-radius: .6rem;
}
.plan-panel :deep(.schedule-course__week),
.plan-panel :deep(.schedule-course__location) { color: var(--sub); }
@media (max-width: 720px) {
  .filters .search { flex-basis: 100%; }
  .plan-panel button { min-height: 2.75rem; }
  .plan-panel { display: flex; flex-direction: column; }
  .plan-panel > * { min-width: 0; }
  .plan-panel .plan-actions {
    order: 1;
    position: sticky;
    bottom: env(safe-area-inset-bottom, 0px);
    z-index: 10;
    padding: .65rem 3rem .65rem .25rem;
    box-shadow: 0 -1px 0 var(--line), 0 -.5rem 1rem var(--paper);
  }
  .plan-panel .plan-actions.plan-app { bottom: calc(4.25rem + env(safe-area-inset-bottom, 0px)); }
  .plan-panel .plan-actions button { padding: .45rem .6rem; font-size: .8rem; }
  .plan-panel .plan-actions strong { font-size: .8rem; }
  .plan-panel :deep(.schedule-board__scroll) { padding: .25rem; }
  .course-row { grid-template-columns: minmax(0, 1fr); gap: .5rem; }
  .actions { max-width: none; }
}
</style>
