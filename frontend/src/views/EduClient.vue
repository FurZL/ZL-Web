<script setup lang="ts">
import { nextTick, ref } from 'vue'
import EduCurriculum from '@/components/EduCurriculum.vue'
import EduEnrollment from '@/components/EduEnrollment.vue'
import EduGrades from '@/components/EduGrades.vue'

const courseQuery = ref<{ code: string }>()

async function findCourse(query: string) {
  courseQuery.value = { code: query }
  await nextTick()
  document.getElementById('enrollment-heading')?.focus({ preventScroll: true })
  document.getElementById('enrollment-heading')?.scrollIntoView({ block: 'start' })
}
</script>

<template>
  <main class="mx-auto max-w-6xl px-4 py-10 sm:py-12">
    <header class="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <p class="text-xs font-semibold uppercase tracking-[0.18em] text-primary-600">ZSTU ACADEMIC HELPER</p>
        <h1 class="mt-1 text-2xl font-bold text-ink sm:text-3xl">浙理教务助手</h1>
        <p class="mt-2 max-w-2xl text-sm leading-6 text-sub">查成绩、核查培养计划、选课和导入课表。</p>
      </div>
      <RouterLink to="/schedule" class="btn-ghost">导入或查看我的课表</RouterLink>
    </header>
    <nav class="mb-4 flex flex-wrap gap-1.5" aria-label="教务功能">
      <a href="#local-grades-heading" class="btn-ghost text-sm">我的成绩</a>
      <a href="#curriculum" class="btn-ghost text-sm">培养计划核查</a>
      <a href="#enrollment-heading" class="btn-ghost text-sm">选课工具</a>
    </nav>
    <EduGrades />
    <EduCurriculum @search="findCourse" />
    <EduEnrollment :course-query="courseQuery" />
  </main>
</template>
