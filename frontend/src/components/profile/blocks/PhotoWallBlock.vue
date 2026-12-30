<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { peekPrivateMediaUrl, resolvePrivateMediaUrl } from '@/utils/privateMediaCache'
import type { BlockProps } from './types'
import { num, strList } from './types'

const props = defineProps<BlockProps>()
const keys = computed(() => strList(props.block, 'object_keys').slice(0, 12))

const gridClass = computed(() =>
  num(props.block, 'columns', 3) === 2
    ? 'columns-2 gap-2'
    : 'columns-2 md:columns-3 gap-2',
)

const resolvedUrls = ref<Record<string, string>>({})

const cells = computed(() =>
  keys.value.map((key) => {
    const item = props.media[key]
    const raw = item?.thumb_url ?? item?.display_url ?? null
    return {
      key,
      raw,
      src: raw ? (resolvedUrls.value[key] ?? peekPrivateMediaUrl(raw) ?? raw) : null,
      width: item?.width ?? null,
      height: item?.height ?? null,
    }
  }),
)

watch(
  () => keys.value.map((k) => `${k}|${props.media[k]?.thumb_url ?? props.media[k]?.display_url ?? ''}`).join(';'),
  () => {
    for (const c of cells.value) {
      if (!c.raw) continue
      const k = c.key
      void resolvePrivateMediaUrl(c.raw).then((url) => {
        if (url && url !== resolvedUrls.value[k]) {
          resolvedUrls.value = { ...resolvedUrls.value, [k]: url }
        }
      })
    }
  },
  { immediate: true },
)
</script>

<template>
  <div v-if="cells.length" :class="gridClass">
    <div
      v-for="c in cells"
      :key="c.key"
      class="mb-2 break-inside-avoid overflow-hidden rounded-xl bg-primary-50"
    >
      <img
        v-if="c.src"
        :src="c.src"
        :width="c.width ?? undefined"
        :height="c.height ?? undefined"
        alt=""
        class="block h-auto w-full"
        loading="lazy"
      />
      <div v-else class="aspect-[4/3] flex items-center justify-center text-[10px] text-faint">
        不可见
      </div>
    </div>
  </div>
  <div v-else class="text-sm text-faint">还没有往里放照片</div>
</template>
