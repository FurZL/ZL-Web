<script setup lang="ts">
import { computed } from 'vue'
import { useCachedMediaUrl } from '@/utils/privateMediaCache'

const props = defineProps<{
  title: string
  aspect?: string // 例如 '3/4'
  src?: string | null
}>()

const resolvedSrc = useCachedMediaUrl(() => props.src)

const gradients = [
  ['#E2F3EE', '#98D9C8'],
  ['#FBF0DD', '#F2C983'],
  ['#EFF5F2', '#C4D6D0'],
  ['#FBE7D8', '#E5A45C'],
  ['#E7F4EF', '#6FC7B1'],
  ['#F8EFE0', '#E8C589'],
]

const idx = computed(() => {
  let h = 0
  for (const ch of props.title) h = (h * 131 + ch.charCodeAt(0)) % 1009
  return h % gradients.length
})

const bg = computed(() => {
  const [a, b] = gradients[idx.value]
  return `linear-gradient(135deg, ${a}, ${b})`
})
</script>

<template>
  <div class="relative w-full overflow-hidden flex items-center justify-center" :style="{ aspectRatio: aspect ?? '1 / 1', background: resolvedSrc ? 'transparent' : bg }">
    <img v-if="resolvedSrc" :src="resolvedSrc" :alt="title" class="absolute inset-0 w-full h-full object-cover" loading="lazy" decoding="async" />
    <template v-else>
      <svg viewBox="0 0 100 100" class="w-10 h-10 text-ink/25 transition-transform duration-500 group-hover:scale-110 group-hover:-rotate-6" fill="currentColor" aria-hidden="true">
        <ellipse cx="50" cy="63" rx="21" ry="17" />
        <ellipse cx="25" cy="38" rx="8.5" ry="11.5" />
        <ellipse cx="75" cy="38" rx="8.5" ry="11.5" />
        <ellipse cx="38" cy="21" rx="7.5" ry="10.5" />
        <ellipse cx="62" cy="21" rx="7.5" ry="10.5" />
      </svg>
    </template>
  </div>
</template>
