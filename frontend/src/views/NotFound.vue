<script setup lang="ts">
import { RouterLink } from 'vue-router'
</script>

<template>
  <div class="max-w-[560px] mx-auto px-5 py-20">
    <div class="glass-card p-8 md:p-10 text-center">
      <div class="w-20 h-20 mx-auto mb-4 rounded-full bg-honey-soft border-2 border-ink shadow-[4px_5px_0_#D6E1DD] grid place-items-center -rotate-6">
        <span class="font-display text-2xl font-bold text-orange-deep">404</span>
      </div>
      <h1 class="font-display text-2xl md:text-3xl font-bold text-ink">页面走丢啦</h1>
      <p class="mt-2.5 text-sub text-sm leading-[1.85]">你访问的页面不存在，可能已经被移动或删除。</p>
      <div class="mt-6 flex justify-center gap-3">
        <RouterLink to="/" class="btn-primary">回到首页</RouterLink>
        <RouterLink to="/events" class="btn-ghost">看看活动</RouterLink>
      </div>
    </div>
  </div>
</template>
