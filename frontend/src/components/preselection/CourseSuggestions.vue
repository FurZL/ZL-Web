<script setup lang="ts">
import { computed } from 'vue'
import type { CourseOption } from '@/api/preselection'
import type { ScheduleSlot } from '@/types'
import { scopes, termLabel, type CourseCheck } from '@/utils/curriculum'
import { suggestClasses, type CurriculumAdvice } from '@/utils/courseSuggestions'
import { DAYS, describeWeeks } from '../schedule/calendar'
import ListedCapacity from './ListedCapacity.vue'

const props = defineProps<{
  advice?: CurriculumAdvice | null
  catalog: CourseOption[]
  selected: CourseOption[]
  reference: ScheduleSlot[]
  campuses: string[]
  busy: boolean
  incomplete: boolean
}>()
const emit = defineEmits<{ add: [course: CourseOption]; browse: [course: CourseOption]; study: [target: string] }>()
const campus = defineModel<string>('campus', { required: true })
const semester = defineModel<number | null>('semester', { required: true })
const hasTerms = computed(() => props.advice?.rows.some(row => row.term !== null))
const suggestions = computed(() => {
  if (!props.advice || (hasTerms.value && !semester.value)) return null
  return suggestClasses(props.advice, semester.value, props.catalog, props.selected, campus.value, props.reference)
})

function reason(row: CourseCheck, gap?: number) {
  if (!props.advice?.ready) return '计划内开课 · ' + (row.nature === 'required' ? '必修' : '选修')
  if (gap !== undefined) return scopes[row.scope] + '选修 · 计入当前预选后还差 ' + gap + ' 学分'
  if (row.status === 'failed') return '必修未通过 · 请核对重修资格'
  if (row.term && semester.value && row.term < semester.value) return '往期必修 · ' + row.evidence
  return (row.term ? '本学期必修' : '必修') + ' · ' + row.evidence
}

</script>

<template>
  <section class="rounded-2xl border bg-cream p-3 sm:p-4" aria-labelledby="course-suggestions-heading">
    <h3 id="course-suggestions-heading" class="font-display text-base font-bold">按培养计划推荐</h3>
    <div v-if="!advice" class="mt-2 flex flex-wrap items-center justify-between gap-3">
      <p class="text-sub">同步培养计划或导入 PDF，查看本学期推荐。</p>
      <button type="button" class="btn-sm-primary" @click="emit('study', 'curriculum-heading')">去同步培养计划</button>
    </div>
    <p v-else-if="!catalog.length" class="mt-2 text-sub">暂无本学期课程目录。</p>
    <template v-else>
      <div v-if="!advice.ready" class="mt-2 flex flex-wrap items-center justify-between gap-3">
        <p class="text-sub">尚未同步成绩，请核对已修课程。</p>
          <button type="button" class="btn-sm" @click="emit('study', 'local-grades-heading')">去同步成绩</button>
      </div>
      <p class="mt-1 text-xs leading-5 text-sub"><span v-if="advice.ready">优先推荐必修。</span>最多 3 门，已避开{{ reference.length ? '预选和原课表' : '预选' }}中的已知冲突。先修和资格以学校为准。</p>
      <div class="mt-3 flex flex-wrap items-end gap-3">
        <label v-if="hasTerms" class="label min-w-0 flex-1">对应的培养计划学期
          <select v-model="semester" class="input mt-1">
            <option :value="null" disabled>请选择学期</option>
            <option v-for="n in 12" :key="n" :value="n">第 {{ n }} 学期 · {{ termLabel(n, advice.startYear) }}</option>
          </select>
        </label>
        <label v-if="campuses.length" class="label min-w-0 flex-1">上课校区
          <select v-model="campus" class="input mt-1">
            <option value="">全部校区</option>
            <option v-for="area in campuses" :key="area" :value="area">{{ area }}</option>
          </select>
        </label>
      </div>
      <p v-if="!suggestions" class="mt-2 text-sub">请选择对应的培养计划学期。</p>
      <template v-else>
        <p v-if="advice.ready && !advice.school" class="mt-2 text-xs text-sub">暂无成绩的课程可能正在修读。</p>
        <p v-if="incomplete" class="mt-2 text-xs text-sub">预选里有时间不完整或已变更的班级，无法排除所有冲突。</p>
        <ul v-if="suggestions.picks.length" class="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <li v-for="{ course, row, gap, alternatives } in suggestions.picks" :key="course.id"
            class="flex min-w-0 flex-col rounded-xl border bg-[var(--paper)] p-3 leading-6">
            <p class="text-xs font-semibold leading-5 text-[var(--sky)]">{{ reason(row, gap) }}</p>
            <h4 class="my-1 font-bold">{{ course.name }} <span class="text-xs font-normal">{{ row.credits }} 学分</span></h4>
            <p class="text-xs leading-5 text-sub">{{ [course.code, course.group, course.teacher].filter(Boolean).join(' · ') }}</p>
            <p v-for="(slot, i) in course.slots" :key="i" class="mt-1 text-xs leading-5">
              {{ DAYS[slot.weekday] }} 第 {{ slot.lesson_start }}–{{ slot.lesson_end }} 节 · {{ describeWeeks(slot.weeks) }}
            </p>
            <p class="text-xs leading-5 text-sub">{{ [course.campus, course.location].filter(Boolean).join(' · ') }}</p>
            <ListedCapacity :capacity="course.capacity" />
            <div class="mt-auto flex flex-wrap gap-2 pt-3">
              <button type="button" class="btn-sm-primary" :disabled="busy" @click="emit('add', course)">加入预选</button>
              <button v-if="alternatives" type="button" class="btn-sm" :disabled="busy" @click="emit('browse', course)">其他教学班</button>
            </div>
          </li>
        </ul>
        <p v-else class="mt-3" role="status">暂无合适班次，可切换校区或查看课程目录。</p>
        <p v-if="!suggestions.picks.length && (suggestions.conflicts || suggestions.pending)" class="mt-1 text-xs text-sub">
          {{ suggestions.conflicts }} 门有时间冲突，{{ suggestions.pending }} 门时间待核对。
        </p>
      </template>
    </template>
  </section>
</template>
