<script setup lang="ts">
import { defineAsyncComponent, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import EduCurriculum from '@/components/EduCurriculum.vue'
import EduEnrollment from '@/components/EduEnrollment.vue'
import EduGrades from '@/components/EduGrades.vue'
import SchoolSessionCard from '@/components/SchoolSessionCard.vue'
import AcademicNav from '@/components/schedule/AcademicNav.vue'
import { nativeEnrollmentAvailable } from '@/utils/schoolEnrollment'
import CXScheduleImportManual from '@/components/schedule/CXScheduleImportManual.vue'
import { isNativeApp } from '@/utils/native'
import { schoolImportAvailable } from '@/utils/schoolSchedule'
import { useAuthStore } from '@/stores/auth'
import type { PlannedQuery } from '@/utils/preselection'
import type { CenterNotice } from '@/api/preselection'
import type { EnrollmentLink } from '@/utils/enrollmentReview'
import type { CurriculumAdvice } from '@/utils/courseSuggestions'

const EduPreselection = defineAsyncComponent(() => import('@/components/EduPreselection.vue'))

type SystemCategory = 'school' | 'third-party'
type SupportedSchool = 'zstu'
type ThirdPartySystem = 'chaoxing'

const STORAGE_KEY = 'zl-educlient-category'

const route = useRoute()
const nativeApp = isNativeApp()
const readOnly = import.meta.env.VITE_PLANNER_READ_ONLY === 'true'
const showSession = readOnly || !import.meta.env.VITE_PLANNER_FIXTURE
const auth = useAuthStore()
const courseQuery = ref<PlannedQuery>()
const planLoaded = ref(false)
const planVisible = ref(false)
const preselection = ref<{ bulletin?: CenterNotice; openReview: () => Promise<void>; reviewing: boolean; stopReview: () => void }>()
const enrollment = ref<{ link: EnrollmentLink }>()
const curriculum = shallowRef<{ advice: CurriculumAdvice | null }>()
const suggestionRequest = ref(0)

const category = ref<SystemCategory>('school')
const selectedSchool = ref<SupportedSchool>('zstu')
const selectedThirdParty = ref<ThirdPartySystem>('chaoxing')

const schools: Array<{ id: SupportedSchool; name: string; desc: string }> = [
  {
    id: 'zstu',
    name: '浙江理工大学',
    desc: '支持成绩同步、培养计划核查、选课辅助与教务课表导入',
  },
]

const thirdPartySystems: Array<{ id: ThirdPartySystem; name: string; desc: string }> = [
  {
    id: 'chaoxing',
    name: '超星课表',
    desc: '适用于使用超星（学习通）第三方教务的学校，抓包导出 .har 后即可转换导入',
  },
]

onMounted(() => {
  if (route.query.plan === '1') {
    if (readOnly && !nativeEnrollmentAvailable) return
    void openPlan()
    return
  }
  const q = String(route.query.system || route.query.tab || '').toLowerCase()
  if (q === 'chaoxing' || q === 'third-party') {
    category.value = 'third-party'
    return
  }
  if (q === 'zstu' || q === 'school') {
    category.value = 'school'
    return
  }
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === 'school' || saved === 'third-party') {
      category.value = saved
    }
  } catch {
    // ignore storage errors
  }
})

watch(category, (val) => {
  courseQuery.value = undefined
  try {
    localStorage.setItem(STORAGE_KEY, val)
  } catch {
    // ignore storage errors
  }
})

watch(() => route.query.plan, plan => {
  if (plan === '1') void openPlan()
})
watch(() => auth.user?.id, () => {
  courseQuery.value = undefined
  suggestionRequest.value = 0
}, { flush: 'sync' })

function openSuggestions() {
  suggestionRequest.value++
  void openPlan()
}

async function openPlan(checklist = false) {
  category.value = 'school'
  planLoaded.value = planVisible.value = true
  if (readOnly) return
  await nextTick()
  const target = document.getElementById(checklist ? 'preselection' : 'enrollment-heading')
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'start' })
}
function closePlan() {
  if (!planVisible.value) return
  preselection.value?.stopReview()
  planVisible.value = false
  void nextTick(() => document.getElementById('open-preselection')?.focus())
}
async function openStudy(target: string) {
  closePlan()
  await nextTick()
  const el = document.getElementById(target)
  el?.focus({ preventScroll: true })
  el?.scrollIntoView({ block: 'start' })
}
function openChecklist() {
  // 首次加载会按保存记录自动切换到核对。已有面板则主动对齐跨设备版本。
  void preselection.value?.openReview()
  void openPlan(true)
}
function clearPlannedQuery() {
  if (courseQuery.value?.planned) courseQuery.value = undefined
}

async function findCourse(query: string | PlannedQuery) {
  courseQuery.value = typeof query === 'string' ? { code: query } : query
  await nextTick()
  document.getElementById('enrollment-heading')?.focus({ preventScroll: true })
  document.getElementById('enrollment-heading')?.scrollIntoView({ block: 'start' })
}
</script>

<template>
  <main class="mx-auto max-w-6xl px-4 py-5 sm:py-8">
    <p v-if="readOnly" class="mb-3 rounded-xl bg-honey-soft p-3 font-bold">只读演示 · 预选为示例数据，请勿在学校页面选退课。</p>
    <AcademicNav v-else :active="planVisible ? 'plan' : 'study'" @plan="openPlan" @study="category = 'school'; closePlan()" />
    <header v-show="!planVisible && !readOnly" class="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <span class="sticker honey">
          <span class="dot"></span>
          {{ category === 'third-party' ? '第三方教务支持' : schoolImportAvailable ? '手机教务' : '教务扩展联机' }}
        </span>
        <h1 class="mt-3 font-display text-2xl font-bold text-ink sm:text-4xl">啫喱教务助手</h1>
        <p class="mt-2 max-w-2xl text-sm leading-6 text-sub">
          使用超星课表时请选择「第三方教务」。
        </p>
      </div>
      <RouterLink
        v-if="category === 'school' && schoolImportAvailable"
        to="/schedule?import=school"
        class="btn-primary text-sm"
      >
        从教务导入课表
      </RouterLink>
      <RouterLink v-else to="/schedule" class="btn-ghost text-sm">
        {{ category === 'third-party' ? '去课表页上传 .har' : '导入或查看我的课表' }}
      </RouterLink>
    </header>
    <SchoolSessionCard v-if="showSession && auth.user && category === 'school'" :expanded="readOnly && nativeApp" />

    <!-- 教务类型与学校选择器 -->
    <section v-show="!planVisible && !readOnly" class="glass-card mb-6 p-5 sm:p-6 space-y-5" aria-label="教务系统选择">
      <div>
        <p class="text-xs font-bold uppercase tracking-[0.16em] text-faint mb-2.5">第一步 · 选择教务系统类型</p>
        <div class="inline-flex flex-wrap gap-2" role="tablist" aria-label="教务系统类型">
          <button
            type="button"
            role="tab"
            :aria-selected="category === 'school'"
            class="rounded-full border-2 px-4 py-2 text-sm font-bold transition"
            :class="category === 'school' ? 'bg-honey text-ink border-ink shadow-[2px_3px_0_#D6E1DD] -rotate-1' : 'bg-white text-sub border-[#C4D6D0] hover:bg-honey-soft hover:text-ink'"
            @click="category = 'school'"
          >
            自有教务系统的学校
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="category === 'third-party'"
            class="rounded-full border-2 px-4 py-2 text-sm font-bold transition"
            :class="category === 'third-party' ? 'bg-honey text-ink border-ink shadow-[2px_3px_0_#D6E1DD] -rotate-1' : 'bg-white text-sub border-[#C4D6D0] hover:bg-honey-soft hover:text-ink'"
            @click="category = 'third-party'"
          >
            第三方教务系统
          </button>
        </div>
      </div>

      <div v-if="category === 'school'" class="border-t border-dashed border-[#C4D6D0] pt-4">
        <p class="text-xs font-bold uppercase tracking-[0.16em] text-faint mb-2.5">第二步 · 选择学校</p>
        <div class="flex flex-wrap gap-3">
          <button
            v-for="s in schools"
            :key="s.id"
            type="button"
            class="flex flex-col items-start rounded-2xl border-2 px-4 py-3 text-left transition"
            :class="selectedSchool === s.id ? 'border-ink bg-mint-soft shadow-[3px_4px_0_#D6E1DD]' : 'border-[#C4D6D0] bg-white hover:bg-cream'"
            @click="selectedSchool = s.id"
          >
            <span class="flex items-center gap-2 text-sm font-bold text-ink">
              <span class="h-2 w-2 rounded-full bg-primary-600" aria-hidden="true"></span>
              {{ s.name }}
            </span>
            <span class="mt-1 text-xs text-sub">{{ s.desc }}</span>
          </button>
        </div>
      </div>

      <div v-else class="border-t border-dashed border-[#C4D6D0] pt-4">
        <p class="text-xs font-bold uppercase tracking-[0.16em] text-faint mb-2.5">第二步 · 选择第三方教务平台</p>
        <div class="flex flex-wrap gap-3">
          <button
            v-for="tp in thirdPartySystems"
            :key="tp.id"
            type="button"
            class="flex flex-col items-start rounded-2xl border-2 px-4 py-3 text-left transition"
            :class="selectedThirdParty === tp.id ? 'border-ink bg-mint-soft shadow-[3px_4px_0_#D6E1DD]' : 'border-[#C4D6D0] bg-white hover:bg-cream'"
            @click="selectedThirdParty = tp.id"
          >
            <span class="flex items-center gap-2 text-sm font-bold text-ink">
              <span class="h-2 w-2 rounded-full bg-orange-deep" aria-hidden="true"></span>
              {{ tp.name }}
            </span>
            <span class="mt-1 text-xs text-sub">{{ tp.desc }}</span>
          </button>
        </div>
      </div>
    </section>

    <!-- 校方自有教务：浙江理工大学 -->
    <template v-if="category === 'school' && selectedSchool === 'zstu'">
      <nav v-show="!planVisible && !readOnly" class="mb-6 flex flex-wrap gap-2" aria-label="教务功能">
        <button id="open-preselection" type="button" class="link-sticker !bg-honey-soft"
          :aria-expanded="planVisible" :aria-controls="planLoaded ? 'preselection' : undefined"
          @click="planVisible ? closePlan() : openPlan()">选课通知与预排</button>
        <a href="#local-grades-heading" class="link-sticker">我的成绩</a>
        <a href="#curriculum" class="link-sticker">培养计划核查</a>
        <a href="#enrollment-heading" class="link-sticker">选课中心</a>
      </nav>
    </template>

    <EduEnrollment v-if="category === 'school' && selectedSchool === 'zstu'" ref="enrollment" class="mb-6"
      :active="planVisible" :bulletin="preselection?.bulletin" :course-query="courseQuery" :reviewing="preselection?.reviewing"
      @back-to-plan="openChecklist" @clear-plan="clearPlannedQuery" />
    <div v-if="planLoaded && auth.user" v-show="category === 'school' && planVisible" id="preselection" :key="auth.user.id"
      tabindex="-1" class="scroll-mt-24 mb-6">
      <Suspense>
        <EduPreselection ref="preselection" :visible="planVisible && category === 'school'" :advice="curriculum?.advice" :suggestion-request="suggestionRequest" :link="enrollment?.link"
          @search="findCourse" @study="openStudy" @close="closePlan" @reset-query="clearPlannedQuery" />
        <template #fallback><p class="text-sm text-sub" role="status">正在加载选课预排…</p></template>
      </Suspense>
    </div>

    <template v-if="category === 'school' && selectedSchool === 'zstu'">
      <div v-if="!readOnly" v-show="!planVisible">
        <EduGrades />
        <EduCurriculum ref="curriculum" @search="findCourse" @recommend="openSuggestions" />
      </div>
    </template>

    <!-- 第三方教务：超星课表 -->
    <template v-else-if="category === 'third-party' && selectedThirdParty === 'chaoxing'">
      <CXScheduleImportManual />
    </template>
  </main>
</template>
