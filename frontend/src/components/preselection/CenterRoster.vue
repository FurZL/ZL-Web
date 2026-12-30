<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { usePrivateSelection } from '@/composables/usePrivateSelection'
import { emptySelectionState, type LiveSelectionSnapshot, type LiveRow } from '@/utils/liveSelection'

const props = defineProps<{
  owner: string
  selection: LiveSelectionSnapshot
  withdrawals: { id: string; group: string; code: string }[]
  connected: boolean
  busy: boolean
  canSync: boolean
}>()
const emit = defineEmits<{ withdrawing: [group: string] }>()
const expanded = ref(false)
const pending = ref('')
const consent = ref(false)
const live = shallowRef(emptySelectionState())
const sync = ref(false)
const { cloud, publish, pause } = usePrivateSelection(
  () => sync.value ? props.selection.term : undefined, () => props.owner, live)
watch(() => props.selection, selection => {
  if (live.value.active === props.connected && JSON.stringify(live.value.selection) === JSON.stringify(selection)) return
  if (!selection.complete || selection.identity !== 'verified') { pause(); consent.value = false }
  live.value = { selection, active: props.connected, connected: props.connected, note: '', updatedAt: Date.now() }
}, { immediate: true })
const tokens = computed(() => new Map(props.withdrawals.map(w => [w.group, w])))
function token(row: LiveRow) {
  const item = tokens.value.get(row.group)
  return item?.code === row.code ? item.id : ''
}
function confirmDrop(row: LiveRow) {
  if (pending.value !== token(row)) return
  pending.value = ''
  emit('withdrawing', row.group)
}
watch(() => props.withdrawals, items => {
  if (!items.some(w => w.id === pending.value)) pending.value = ''
})
</script>

<template>
  <div class="roster mt-3 rounded-2xl bg-mint-soft px-3 py-1 text-sm text-ink">
    <button type="button" class="flex min-h-11 w-full flex-wrap items-center gap-2 text-left font-bold" :aria-expanded="expanded"
      @click="expanded = !expanded; pending = ''">
      <span>我的已选 · {{ selection.rows.length }} 班</span>
      <span v-if="selection.rows.some(r => r.state === '待筛选')" class="rounded-full bg-honey-soft px-2 py-1 text-xs">
        {{ selection.rows.filter(r => r.state === '待筛选').length }} 班待筛选
      </span>
      <span class="ml-auto text-xs text-sub">{{ expanded ? '收起' : '查看' }}</span>
      <svg class="chevron" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
    </button>
    <p v-if="!selection.complete || selection.identity !== 'verified'" class="mt-2">本人记录尚未完整核实，已暂停退选和上传。</p>
    <div v-if="expanded" class="roster-content pb-2">
      <p v-if="!connected" class="mt-1 text-xs">上次连接的记录，重新进入可更新。</p>
      <ul class="mt-2 grid max-h-96 gap-2 overflow-auto sm:grid-cols-2">
        <li v-for="row in selection.rows" :key="row.group" class="rounded-xl bg-white p-3 leading-6 [overflow-wrap:anywhere]">
          <div class="flex flex-wrap justify-between gap-1"><strong>{{ row.course }}</strong><span>{{ row.state }}</span></div>
          <p>{{ row.group }} · {{ row.credits || '—' }} 学分</p>
          <p class="text-sub">{{ [row.teacher, row.time, row.location].filter(Boolean).join(' · ') }}</p>
          <div v-if="token(row)" class="mt-2">
            <template v-if="pending === token(row)">
              <p role="alert" class="mb-2 font-bold text-red-800">确认从学校退掉「{{ row.course }}」{{ row.group }}？退选后名额可能无法恢复。</p>
              <button type="button" class="btn-sm !bg-red-800 !text-white" data-enrollment-action="withdraw"
                :data-item="token(row)" :disabled="busy" @click="confirmDrop(row)">确认退选此班</button>
              <button type="button" class="btn-sm ml-2" @click="pending = ''">取消</button>
            </template>
            <button v-else type="button" class="btn-sm" data-enrollment-action="prepare-withdraw" :data-item="token(row)"
              :disabled="busy" @click="pending = token(row)">退选此班</button>
          </div>
        </li>
      </ul>
      <div v-if="canSync && selection.complete && selection.identity === 'verified'" class="mt-2">
        <button v-if="!sync" type="button" class="btn-sm" @click="sync = true">跨设备同步设置</button>
        <template v-else>
          <p>同步将用本学期全部课程和状态替换当前账号的旧记录。不会上传密码或修改正式课表。</p>
          <p v-if="cloud.error" role="alert">{{ cloud.error }}</p>
          <p v-if="cloud.stamp">小站记录更新于 {{ new Date(cloud.stamp).toLocaleString() }}</p>
          <button v-if="cloud.publishing" type="button" class="btn-sm" @click="pause">暂停同步</button>
          <template v-else>
            <label class="block my-2"><input type="checkbox" v-model="consent"> 确认是本人，允许同步当前记录{{ connected ? '及本次连接期间的变化' : '' }}</label>
            <button type="button" class="btn-sm-primary" :disabled="!consent || !cloud.ready || cloud.saving"
              @click="publish(); consent = false">确认同步</button>
          </template>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.roster { border: 1px solid var(--line-strong); }
[aria-expanded=true] .chevron { transform: rotate(180deg); }
@media (prefers-reduced-motion: no-preference) {
  .chevron { transition: transform .26s var(--ease-out); }
  .roster-content { animation: open-roster .32s var(--ease-out); }
  @keyframes open-roster { from { opacity: 0; transform: translateY(-12px); } }
}
</style>
