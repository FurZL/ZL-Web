<script setup lang="ts">
defineProps<{ capacity?: number }>()
</script>

<template>
  <p v-if="capacity !== undefined && Number.isSafeInteger(capacity) && capacity >= 0" class="mt-1 text-xs text-sub">
    表列容量 {{ capacity }} 人 · 非实时余量
  </p>
</template>
