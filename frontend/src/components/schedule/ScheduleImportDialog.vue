<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { ScheduleSlot, ScheduleTiming } from '@/types'
import { DEFAULT_LESSON_COUNT, MAX_LESSON, conflictingWeeks, defaultScheduleSegments, describeWeeks } from './calendar'
import ScheduleSlotEditor from './ScheduleSlotEditor.vue'

const props = withDefaults(defineProps<{
  importId: string
  initialName: string
  slots: ScheduleSlot[]
  existingNames: string[]
  saving: boolean
  error: string
  title?: string
  notices?: string[]
  checking?: boolean
}>(), {
  title: '确认导入教务课表',
  notices: () => [],
})

const emit = defineEmits<{
  close: []
  check: []
  save: [value: { importId: string; name: string; slots: ScheduleSlot[]; timing: ScheduleTiming }]
}>()

const form = reactive({
  name: props.initialName || '浙江理工课表',
  term_start: '',
  first_start: '08:00',
  lesson_minutes: 45,
  break_minutes: 10,
})
const validation = ref('')
const entries = ref(props.slots.map(slot => ({ ...slot, weeks: [...slot.weeks] })))
const editing = ref<number | null>(null)
const settings = ref<HTMLDetailsElement | null>(null)

function showSettings() {
  if (settings.value) settings.value.open = true
}

function handleBack(event: Event) {
  event.preventDefault()
  if (props.saving || props.checking) return
  if (editing.value !== null) editing.value = null
  else emit('close')
}
onMounted(() => window.addEventListener('furzl:native-back', handleBack))
onBeforeUnmount(() => window.removeEventListener('furzl:native-back', handleBack))
const missing = computed(() => entries.value.filter(s => !s.weeks.length).length)
const overlaps = computed(() => conflictingWeeks(entries.value))
const hasConflict = computed(() => overlaps.value.some(list => list.length > 0))
const keepConflicts = ref(false)
const sameName = computed(() => props.existingNames.includes(form.name.trim()))
const keepName = ref(false)
watch(() => form.name, () => { keepName.value = false })
const blocked = computed(() => !entries.value.length || entries.value.length > 500 ||
  missing.value > 0 || (hasConflict.value && !keepConflicts.value) || (sameName.value && !keepName.value))
const knownWeeks = computed(() => {
  const last = Math.max(0, ...entries.value.flatMap(s => s.weeks))
  return Array.from({ length: last }, (_, index) => index + 1)
})

function applyChange(slot?: ScheduleSlot) {
  if (editing.value === null) return
  if (slot) entries.value[editing.value] = slot
  else entries.value.splice(editing.value, 1)
  editing.value = null
  validation.value = ''
  keepConflicts.value = false
}

const lessonCount = computed(() => Math.min(MAX_LESSON, Math.max(
  DEFAULT_LESSON_COUNT,
  ...entries.value.map((slot) => slot.lesson_end),
)))

function minutes(value: string) {
  const [hour, minute] = value.split(':').map(Number)
  return hour * 60 + minute
}

function clock(value: number) {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
}

const timing = computed<ScheduleTiming | null>(() => {
  const start = minutes(form.first_start)
  const lesson = Number(form.lesson_minutes)
  const gap = Number(form.break_minutes)
  if (!Number.isFinite(start) || !Number.isFinite(lesson) || !Number.isFinite(gap)) return null
  const periods: [string, string][] = []
  for (let index = 0; index < lessonCount.value; index += 1) {
    const begins = start + index * (lesson + gap)
    const ends = begins + lesson
    if (ends >= 24 * 60) return null
    periods.push([clock(begins), clock(ends)])
  }
  return {
    term_start: form.term_start || null,
    first_start: form.first_start,
    lesson_minutes: lesson,
    break_minutes: gap,
    segments: defaultScheduleSegments(),
    periods,
  }
})

function dayName(day: number) {
  return ['周一', '周二', '周三', '周四', '周五', '周六', '周日'][day] ?? '未知星期'
}

function submit() {
  if (props.saving || blocked.value || props.checking || editing.value !== null) return
  validation.value = ''
  const selectedTiming = timing.value
  if (!form.name.trim()) {
    validation.value = '请填写课表名称'
    return
  }
  if (form.term_start && new Date(`${form.term_start}T12:00:00Z`).getUTCDay() !== 1) {
    validation.value = '学期第一周开始日期必须是周一'
    showSettings()
    return
  }
  if (!selectedTiming) {
    validation.value = '当前节数超出当天作息时间，请调整开始时间、课时或节间隔'
    showSettings()
    return
  }
  emit('save', {
    importId: props.importId,
    name: form.name.trim(),
    slots: entries.value,
    timing: selectedTiming,
  })
}
</script>

<template>
  <Teleport to="body">
    <div class="dialog-overlay schedule-import-overlay" role="dialog" aria-modal="true" aria-labelledby="schedule-import-title"
      @click.self="!saving && !checking && emit('close')" @keydown.esc.stop="!saving && !checking && editing === null && emit('close')">
      <form class="schedule-import-dialog" @submit.prevent="submit">
        <header class="flex items-start justify-between gap-3">
          <div>
            <h2 id="schedule-import-title" class="text-lg font-bold text-ink">{{ title }}</h2>
            <p class="mt-1 text-sm text-sub">共 {{ entries.length }} 条 · 新建私有课表，保留原表</p>
          </div>
          <button type="button" class="btn-sm" aria-label="关闭导入预览" :disabled="saving" @click="emit('close')">✕</button>
        </header>

        <fieldset class="min-w-0 space-y-4 overflow-y-auto overscroll-contain px-0.5 pb-1" :disabled="saving || checking">
          <ul v-if="notices.length" class="rounded-lg bg-honey-soft p-3 text-xs leading-5 text-ink">
            <li v-for="(notice, index) in notices" :key="index">· {{ notice }}</li>
          </ul>

          <label class="label">课表名称
            <input v-model="form.name" class="input mt-1" maxlength="255" required />
          </label>
          <label v-if="sameName" class="flex items-center gap-2 rounded-xl bg-honey-soft p-3 text-sm text-ink">
            <input v-model="keepName" type="checkbox" />已存在同名课表，确认再建一张
          </label>
          <details ref="settings" class="rounded-xl bg-primary-50 px-3 py-2" @invalid.capture="showSettings">
            <summary class="cursor-pointer text-sm font-bold text-ink">
              开学日期与作息
              <span class="ml-1 text-xs font-normal text-sub">{{ form.term_start || '未设日期' }} · {{ form.first_start }} 开始</span>
            </summary>
            <div class="mt-3 grid gap-3 sm:grid-cols-2">
              <label class="label">学期第一周周一（选填）
                <input v-model="form.term_start" type="date" class="input mt-1" />
              </label>
              <label class="label">第一节开始时间
                <input v-model="form.first_start" type="time" class="input mt-1" required />
              </label>
              <label class="label">每节课时长（分钟）
                <input v-model.number="form.lesson_minutes" type="number" class="input mt-1" min="15" max="180" required />
              </label>
              <label class="label">默认节间隔（分钟）
                <input v-model.number="form.break_minutes" type="number" class="input mt-1" min="0" max="180" required />
              </label>
            </div>
            <p class="mt-2 text-xs leading-5 text-sub">填第一周周一可按日期定位课程，午休和晚课时间可在保存后单独调整。</p>
          </details>

          <section class="overflow-hidden rounded-lg border border-primary-100">
            <div class="flex items-center justify-between border-b border-primary-100 bg-primary-50/70 px-3 py-2 text-xs font-semibold text-sub">
              <span>课程预览</span><span>{{ entries.length }} 条 · {{ lessonCount }} 节作息</span>
            </div>
            <div class="divide-y divide-primary-100/70">
              <article v-for="(slot, index) in entries" :key="index" class="grid grid-cols-2 gap-2 p-3 text-sm" :class="{ 'bg-honey-soft': !slot.weeks.length || overlaps[index].length }">
                <div class="min-w-0">
                  <p class="break-words font-semibold text-ink">{{ slot.name }}</p>
                  <p class="mt-1 break-words text-xs text-sub">{{ slot.location || '未填写教室' }}<span v-if="slot.campus"> · {{ slot.campus }}</span></p>
                </div>
                <div class="text-right text-xs text-sub">
                  <p class="font-semibold text-ink">{{ dayName(slot.weekday) }} · 第 {{ slot.lesson_start }}<template v-if="slot.lesson_end !== slot.lesson_start">–{{ slot.lesson_end }}</template> 节</p>
                  <p class="mt-1 break-words">{{ describeWeeks(slot.weeks) }}</p>
                </div>
                <div class="col-span-2 flex flex-wrap items-center justify-end gap-2">
                  <p v-if="overlaps[index].length" class="mr-auto text-xs text-red-700">{{ describeWeeks(overlaps[index]) }} 有重叠</p>
                  <button type="button" class="btn-xs" :aria-label="`核对第 ${index + 1} 条 ${slot.name}`" @click="editing = index">
                    {{ slot.weeks.length ? '编辑' : '补充周次' }}
                  </button>
                </div>
              </article>
            </div>
          </section>

          <label v-if="hasConflict" class="flex items-center gap-2 text-sm text-ink">
            <input v-model="keepConflicts" type="checkbox" />已核对重叠时段，仍要同时保留
          </label>
        </fieldset>
        <div class="space-y-2">
          <p v-if="!entries.length || entries.length > 500" role="alert" class="text-sm text-red-700">请保留 1–500 条课程</p>
          <p v-else-if="missing" role="alert" class="text-sm text-red-700">还有 {{ missing }} 条待补周次，请编辑或移除。</p>
          <p v-else-if="sameName && !keepName" role="alert" class="text-sm text-red-700">请修改名称或确认另建同名课表。</p>
          <p v-else-if="blocked" role="alert" class="text-sm text-red-700">有时段重叠，请核对后确认。</p>
          <p v-if="validation || error" role="alert" class="text-sm text-red-700">{{ validation || error }}</p>
          <footer class="flex flex-wrap justify-end gap-2">
            <button type="button" class="btn-ghost" :disabled="saving" @click="emit('close')">{{ checking ? '返回课表架' : '取消导入' }}</button>
            <button v-if="checking" type="button" class="btn-primary" :disabled="saving" @click="emit('check')">核对保存结果</button>
            <button v-else type="submit" class="btn-primary" :disabled="saving || blocked">{{ saving ? '正在保存…' : '确认并保存为私有课表' }}</button>
          </footer>
        </div>
      </form>
    </div>
    <ScheduleSlotEditor v-if="editing !== null" :initial="entries[editing]" editing importing
      :saving="false" error="" :term-weeks="knownWeeks" :max-lesson="MAX_LESSON"
      @close="editing = null" @save="applyChange" @remove="applyChange()" />
  </Teleport>
</template>

<style scoped>
.schedule-import-overlay {
  background: rgba(38, 53, 49, 0.34);
  backdrop-filter: blur(24px);
  -webkit-backdrop-filter: blur(24px);
}
.schedule-import-dialog {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  width: min(44rem, calc(100vw - 1.5rem));
  max-height: calc(100dvh - 1.5rem);
  gap: 0.8rem;
  overflow-y: auto;
  border-radius: 22px;
  border: 2px solid var(--ink);
  background: var(--card);
  padding: 1.25rem;
  color: var(--ink);
  box-shadow: 6px 7px 0 var(--shadow);
}
@media (min-width: 640px) { .schedule-import-dialog { padding: 1.75rem; } }
@media (max-width: 480px), (max-height: 520px) {
  .schedule-import-dialog { padding: 0.85rem; gap: 0.55rem; }
  .schedule-import-dialog footer button { padding: 0.65rem 0.8rem; font-size: 0.875rem; }
}
</style>
