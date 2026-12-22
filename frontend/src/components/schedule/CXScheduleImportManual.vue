<script setup lang="ts">
import { RouterLink } from 'vue-router'
</script>

<template>
  <section id="cx_manual" class="glass-card mt-5 space-y-3 p-5 sm:p-7">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2">
        <span class="h-2 w-2 rounded-full bg-teal-500" aria-hidden="true"></span>
        <h2 class="font-display text-xl font-bold text-ink">超星课表导入手册</h2>
      </div>
      <RouterLink to="/schedule" class="btn-ghost !px-3.5 !py-1.5 !text-xs">去课表页上传 .har →</RouterLink>
    </div>
    <p class="text-sm text-sub">1. 登录超星后，进入课表界面</p>
    <p class="text-sm text-sub">2. 将课表调整到第二周，并按下 F12</p>
    <p class="text-sm text-sub">3. 之后将课表调整到第一周，并连续切换下一周直到放假</p>
    <p class="text-sm text-sub">4. 找到 F12 窗口上部的下载导出按钮，并将下载的 `.har` 文件在课表页上传</p>
  </section>
</template>
