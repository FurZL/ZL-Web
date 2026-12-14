<script setup lang="ts">
import { nextTick, ref } from 'vue'
import EduCurriculum from '@/components/EduCurriculum.vue'
import EduEnrollment from '@/components/EduEnrollment.vue'
import EduGrades from '@/components/EduGrades.vue'
import { isNativeApp } from '@/utils/native'

const nativeApp = isNativeApp()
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
    <header class="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <span class="sticker honey"><span class="dot"></span>教务扩展联机</span>
        <h1 class="mt-3 font-display text-2xl font-bold text-ink sm:text-4xl">浙理教务助手</h1>
        <p class="mt-2 max-w-2xl text-sm leading-6 text-sub">查成绩、核查培养计划、选课和导入课表。</p>
      </div>
      <RouterLink to="/schedule" class="btn-ghost text-sm">导入或查看我的课表</RouterLink>
    </header>
    <div v-if="nativeApp" class="note-card pinned mb-5 px-4 py-3.5 text-sm">
      <p class="font-display font-bold text-ink">App 端使用提示</p>
      <p class="mt-1 text-xs leading-5 text-sub">
        手机 App 可直接查看已同步到云端的成绩与培养计划；首次从学校教务系统抓取或使用选课扩展，请在电脑端 Edge / Chrome 浏览器完成同步。
      </p>
    </div>
    <nav class="mb-6 flex flex-wrap gap-2" aria-label="教务功能">
      <a href="#local-grades-heading" class="link-sticker">我的成绩</a>
      <a href="#curriculum" class="link-sticker">培养计划核查</a>
      <a href="#enrollment-heading" class="link-sticker">选课工具</a>
    </nav>
    <EduGrades />
    <EduCurriculum @search="findCourse" />
    <EduEnrollment :course-query="courseQuery" />
  </main>
</template>
