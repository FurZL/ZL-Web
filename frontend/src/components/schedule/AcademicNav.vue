<script setup lang="ts">
defineProps<{ active: 'schedule' | 'plan' | 'study' }>()
defineEmits<{ plan: []; study: [] }>()
</script>

<template>
  <nav aria-label="课表与教务" class="academic-nav mb-5 grid grid-cols-3 gap-1 rounded-2xl bg-mint-soft p-1 text-sm font-bold">
    <RouterLink to="/schedule" :aria-current="active === 'schedule' ? 'page' : undefined">我的课表</RouterLink>
    <template v-if="active === 'schedule'">
      <RouterLink to="/educlient?system=zstu&amp;plan=1">选课</RouterLink>
      <RouterLink to="/educlient?system=zstu">学业</RouterLink>
    </template>
    <template v-else>
      <button type="button" :aria-current="active === 'plan' ? 'page' : undefined" @click="$emit('plan')">选课</button>
      <button type="button" :aria-current="active === 'study' ? 'page' : undefined" @click="$emit('study')">学业</button>
    </template>
  </nav>
</template>

<style scoped>
.academic-nav { max-width: 31rem; }
.academic-nav > * {
  display: grid;
  place-items: center;
  min-height: 2.75rem;
  border-radius: .8rem;
  color: var(--sub);
}
.academic-nav > :is([aria-current="page"], :hover, :focus-visible) {
  color: var(--ink);
  background: var(--paper);
  box-shadow: 0 2px 0 var(--shadow);
}
</style>
