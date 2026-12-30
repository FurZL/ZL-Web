<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { getMySchedules } from '@/api/schedule'
import type { ScheduleRecord } from '@/types'
import { useAuthStore } from '@/stores/auth'
import { privateSchedules, referenceSlots, selectionTermLabel } from '@/utils/preselection'

const props = defineProps<{ term: string; disabled: boolean }>()
const reference = defineModel<ScheduleRecord | null>({ required: true })
const auth = useAuthStore()
const records = shallowRef<ScheduleRecord[]>([])
const selectedId = ref('')
const selected = computed(() => records.value.find(item => item.id === selectedId.value))
const confirmed = ref(false)
const expanded = ref(false)
const loading = ref(false)
const error = ref('')
let requestId = 0

function close() {
  requestId++
  expanded.value = loading.value = confirmed.value = false
  selectedId.value = error.value = ''
  records.value = []
}
watch(() => props.term, close)
watch(selectedId, () => { confirmed.value = false })
onBeforeUnmount(close)

async function open() {
  const owner = auth.user?.id
  if (!owner || props.disabled || loading.value) return
  const id = ++requestId
  expanded.value = loading.value = true
  error.value = ''
  try {
    const { items } = await getMySchedules(true)
    if (id !== requestId || owner !== auth.user?.id) return
    records.value = privateSchedules(items, owner)
    if (records.value.length === 1) selectedId.value = records.value[0].id
  } catch {
    if (id === requestId) error.value = '无法读取课表架，请检查网络后重试。'
  } finally {
    if (id === requestId) loading.value = false
  }
}

function apply() {
  if (!selected.value || !confirmed.value || props.disabled || !referenceSlots(selected.value).length) return
  reference.value = selected.value
  close()
}
</script>

<template>
  <div class="my-3 rounded-xl bg-cream p-3 text-xs leading-5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <p v-if="reference"><strong>已叠加 · {{ reference.original_name || '私有课表' }}</strong> · {{ referenceSlots(reference).length }} 个时段</p>
      <p v-else>当前仅检查预选班之间的冲突。</p>
      <div class="flex flex-wrap gap-2">
        <button v-if="reference" type="button" class="btn-sm" :disabled="disabled" @click="reference = null; close()">关闭叠加</button>
        <button type="button" class="btn-sm" :disabled="disabled" :aria-expanded="expanded" @click="expanded ? close() : open()">
          {{ expanded ? '取消选择' : reference ? '换一张课表' : '叠加我的课表' }}
        </button>
      </div>
    </div>
    <p v-if="reference || expanded" class="mt-1 text-sub">不改原课表。日程和时间不全的课程不参与检查。</p>
    <template v-if="expanded">
      <p v-if="loading" class="mt-2" role="status">正在读取私有课表…</p>
      <p v-else-if="error" class="mt-2" role="alert">{{ error }} <button type="button" class="btn-sm" @click="open">重试</button></p>
      <p v-else-if="!records.length" class="mt-2">没有未存档的私有课表。可先在「我的课表」里导入。</p>
      <div v-else class="mt-3 space-y-2">
        <select v-model="selectedId" class="input" :disabled="disabled" aria-label="参照课表">
          <option disabled value="">请选择同学期的私有课表</option>
          <option v-for="item in records" :key="item.id" :value="item.id">
            {{ item.original_name || '私有课表' }} · {{ item.timing?.term_start || '开学日未设置' }} · {{ referenceSlots(item).length }} 个时段
          </option>
        </select>
        <template v-if="selected">
          <p v-if="!referenceSlots(selected).length">该课表没有可核对的课程时段。</p>
          <template v-else>
            <p>{{ selected.timing?.term_start || '开学日未设置' }} · {{ selected.timing?.periods?.length || '未设置' }} 节
              <span v-if="selected.timing?.periods?.length"> · 第一节 {{ selected.timing.periods[0].join('–') }}</span>
            </p>
            <details v-if="selected.timing?.periods?.length">
              <summary class="cursor-pointer font-bold">查看全部节次作息</summary>
              <div class="mt-1 grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
                <span v-for="(period, i) of selected.timing.periods" :key="i">第 {{ i + 1 }} 节 · {{ period.join('–') }}</span>
              </div>
            </details>
            <label class="flex items-start gap-2">
              <input v-model="confirmed" :disabled="disabled" type="checkbox" class="mt-1">
              <span>已确认这张课表属于 {{ selectionTermLabel(term) }}，教学周起点和节次作息一致。</span>
            </label>
            <button type="button" class="btn-sm-primary" :disabled="!confirmed || disabled" @click="apply">确认叠加</button>
          </template>
        </template>
      </div>
    </template>
  </div>
</template>
