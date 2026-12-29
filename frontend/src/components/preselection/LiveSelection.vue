<script setup lang="ts">
import { computed } from 'vue'
import { useSchoolRoute } from '@/utils/schoolSession'
import type { CourseOption } from '@/api/preselection'
import { compareLiveSelection, type LiveSelectionSnapshot, type LiveSelectionState, type LiveRow } from '@/utils/liveSelection'
import { selectionTermLabel } from '@/utils/preselection'
import type { SchoolRoute } from '@/utils/schoolSchedule'

const props = defineProps<{
  live: LiveSelectionState
  cloudEnabled: boolean
  cloud: {
    data: LiveSelectionSnapshot | null
    stamp: string | null
    ready: boolean
    saving: boolean
    publishing: boolean
    error: string
  }
  term: string
  planned: CourseOption[]
  native: boolean
  busy: boolean
  linked: boolean
  enrollmentId: string
  owner: string
}>()
const emit = defineEmits<{ start: [route: SchoolRoute]; stop: []; publish: []; pause: []; erase: [] }>()
const route = useSchoolRoute(() => props.owner)

function forTerm(data: LiveSelectionSnapshot | null) {
  return data?.term === props.term && data.identity !== 'conflict' ? data : null
}
const local = computed(() => forTerm(props.live.selection))
const saved = computed(() => props.cloudEnabled && props.owner && props.cloud.ready ? forTerm(props.cloud.data) : null)
const snapshot = computed(() => local.value ?? saved.value)
const beforeNative = computed(() => props.cloudEnabled && props.native && !!props.owner &&
  !props.live.active && !local.value && props.cloud.ready)
const savedAt = computed(() => {
  if (!saved.value || !props.cloud.stamp) return ''
  const date = new Date(props.cloud.stamp)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { hour12: false })
})
const comparison = computed(() => snapshot.value && compareLiveSelection(snapshot.value, props.planned))
const stamp = computed(() => props.live.updatedAt > 0
  ? new Date(props.live.updatedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '')
const summary = computed(() => {
  const counts: Record<LiveRow['state'], number> = { 已选: 0, 待筛选: 0, 未选上: 0, 待核对: 0 }
  for (const row of snapshot.value?.rows || []) counts[row.state]++
  return Object.entries(counts).filter(([, n]) => n).map(([state, n]) => state + ' ' + n).join(' · ')
})

function start(event: MouseEvent) {
  if (event.isTrusted && !props.busy && !props.live.active) emit('start', route.value)
}

function consent(event: MouseEvent) {
  if (!event.isTrusted || !beforeNative.value || !(event.target instanceof HTMLInputElement)) {
    event.preventDefault()
    return
  }
  if (event.target.checked) emit('publish')
  else emit('pause')
}
</script>

<template>
  <section class="my-3 min-w-0 rounded-2xl border border-primary-200 bg-primary-50 p-3 text-sm leading-6 [overflow-wrap:anywhere]"
    aria-labelledby="live-selection-heading">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-x-2">
        <h3 id="live-selection-heading" class="font-bold">学校选课记录</h3>
        <span v-if="live.active || local" class="text-xs font-semibold"
          :class="live.active && live.connected ? 'text-primary-800' : 'text-sub'">
          {{ live.active ? (live.connected ? '跟随学校页面更新' : '等待连接') : '已停止更新' }}
        </span>
        <span v-else-if="saved" class="rounded-full bg-mint-soft px-2 text-xs font-semibold leading-6 text-primary-800">账号私密记录</span>
      </div>
      <div v-if="beforeNative" class="w-full text-xs leading-5">
        <label class="flex cursor-pointer items-start gap-2">
          <input type="checkbox" class="mt-0.5 size-4 shrink-0 accent-primary" :checked="cloud.publishing"
            :disabled="cloud.saving && !cloud.publishing" @click="consent">
          <span>确认学校账号是本人，本次同步到我的小站账号</span>
        </label>
        <p class="pl-6 text-sub">勾选后，本次核验的课程明细与状态会自动上传，仅同一账号可见。</p>
      </div>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <template v-if="!live.active">
          <select v-if="native || !linked" v-model="route" aria-label="同步线路"
            class="input !w-auto !py-1.5" :disabled="busy">
            <option value="webvpn">校外 WebVPN</option>
            <option value="campus">校内直连</option>
          </select>
          <button type="button" class="btn-sm-primary" :disabled="busy || !term"
            :data-enrollment-action="native || !enrollmentId || busy || live.active ? undefined : (linked ? 'refresh' : 'open')"
            :data-live-id="enrollmentId" :data-owner="owner" :data-route="route === 'campus' ? 'direct' : 'webvpn'"
            data-live-sync="true" data-read-only="true" @click="start">核验并同步</button>
        </template>
        <button v-if="live.active || local" type="button" class="btn-sm" @click="emit('stop')">
          {{ live.active ? '停止并清除' : '清除记录' }}
        </button>
      </div>
    </div>
    <p v-if="!live.active && !snapshot" class="mt-1 text-xs leading-5 text-sub">
      打开「自主选课」后随校方页面更新。{{ cloudEnabled ? '' : '仅本机查看。' }}核验不选退课、不改课表。
    </p>
    <p v-if="live.active" class="mt-1 text-xs leading-5 text-sub">
      请保持教务窗口开启，整页刷新后需重新核验。
    </p>
    <div role="status" aria-atomic="true">
      <p v-if="live.note" class="mt-1">{{ live.note }}</p>
      <template v-if="snapshot">
        <p v-if="!local" class="mt-2 font-semibold text-primary-800">
          来自小站账号 · 上次同步 {{ savedAt || '时间未知' }}
        </p>
        <p class="mt-2 text-xs text-sub">
          <span v-if="local && cloudEnabled">本次核验 · </span>{{ selectionTermLabel(term) }}<span v-if="snapshot.firstRound"> · 第一轮</span>
          <span v-if="local && stamp"> · 最近更新 {{ stamp }}</span>
        </p>
        <p v-if="summary" class="font-semibold tabular-nums">{{ summary }}</p>
        <p v-else-if="!snapshot.complete">尚未读到完整的班次信息。</p>
        <p v-else>{{ local ? '学校当前列表为空。' : '上次同步时学校列表为空。' }}</p>
      </template>
    </div>
    <p v-if="snapshot?.identity === 'missing'" class="mt-1 rounded-lg bg-honey-soft px-2 py-1 text-xs leading-5">
      账号未核实。<template v-if="!cloudEnabled">仅限本机查看。</template>请先核对学校账号，勿据此选课。
    </p>
    <div v-if="cloudEnabled && owner" class="mt-2 border-t border-primary-200 pt-2 text-xs leading-5">
      <p v-if="cloud.error" role="alert" class="rounded-lg bg-honey-soft px-2 py-1">{{ cloud.error }}</p>
      <p v-else-if="!cloud.ready" role="status" class="text-sub">正在读取账号的私密记录…</p>
      <template v-if="cloud.ready">
        <p v-if="cloud.saving" role="status" class="font-semibold text-primary-800">正在更新账号记录…</p>
        <div v-if="cloud.publishing && !beforeNative" class="flex flex-wrap items-center justify-between gap-2">
          <p class="min-w-0 flex-1 basis-48">跨设备同步中，更新后自动上传完整记录。</p>
          <button type="button" class="btn-sm" @click="$event.isTrusted && emit('pause')">暂停上传</button>
        </div>
        <template v-else-if="local?.complete">
          <p class="text-sub">确认后，本次核验的课程明细与状态会自动上传到当前小站账号，仅同一账号可见。</p>
          <button type="button" class="btn-sm-primary mt-1.5 max-w-full whitespace-normal" :disabled="cloud.saving"
            @click="$event.isTrusted && emit('publish')">确认是本人，开启跨设备同步</button>
        </template>
        <p v-else-if="!beforeNative && !saved" class="text-sub">
          {{ local ? '记录不完整，暂不上传。' : '核验后可开启跨设备同步。本人确认前不会上传选课记录。' }}
        </p>
        <div v-if="saved" class="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-sub">
          <p v-if="local" class="min-w-0 flex-1 basis-48">云端保存于 {{ savedAt || '未知时间' }}。清除本机记录后可查看云端版本。</p>
          <p v-else class="min-w-0 flex-1 basis-48">仅同一小站账号可见。核验可获取学校最新结果。</p>
          <button type="button" class="btn-sm-danger" :disabled="cloud.saving"
            @click="$event.isTrusted && emit('erase')">删除云端记录</button>
        </div>
      </template>
    </div>
    <template v-if="snapshot && comparison">
      <p v-if="!snapshot.complete" class="mt-1 text-xs leading-5">
        仅读到部分记录，未显示的班次仍需在教务系统核对。
      </p>
      <p v-if="snapshot.firstRound" class="mt-1 text-xs leading-5 text-sub">
        「待筛选」表示已申请，超额可能随机筛选。
      </p>
      <details v-if="comparison.rows.length" class="mt-2 rounded-xl bg-white px-3">
        <summary class="cursor-pointer py-2 font-semibold">学校明细 · {{ comparison.rows.length }} 个教学班</summary>
        <ul class="divide-y divide-dashed divide-ink/20">
          <li v-for="{ row, inPlan } in comparison.rows" :key="row.group" class="py-3">
            <div class="flex flex-wrap items-center gap-2">
              <strong>{{ row.course }}</strong>
              <span class="rounded-md px-2 py-0.5 text-xs font-semibold"
                :class="row.state === '已选' ? 'bg-mint-soft' : row.state === '未选上' ? 'bg-orange-soft' : 'bg-honey-soft'">
                {{ row.state }}
              </span>
              <span v-if="!inPlan" class="tag-badge">未列入本地预选</span>
            </div>
            <p class="mt-1 text-xs leading-5 text-sub">课号 {{ row.code }} · 班号 {{ row.group }}</p>
            <p v-if="row.teacher || row.credits || row.taken || row.capacity" class="flex flex-wrap gap-x-3">
              <span v-if="row.teacher">{{ row.teacher }}</span>
              <span v-if="row.credits">{{ row.credits }} 学分</span>
              <span v-if="row.taken || row.capacity" class="tabular-nums">
                {{ snapshot.firstRound ? '申请人数' : '人数' }} {{ row.taken || '—' }} / 容量 {{ row.capacity || '—' }}
              </span>
            </p>
            <p>{{ row.time || '时间待核对' }} · {{ row.location || '地点待核对' }}</p>
          </li>
        </ul>
      </details>
      <details v-if="comparison.unmatched.length" class="mt-2 rounded-xl bg-white px-3">
        <summary class="cursor-pointer py-2 font-semibold">本地预选待核对 · {{ comparison.unmatched.length }} 个教学班</summary>
        <p class="mb-1 text-xs text-sub">学校记录中未匹配到相同课号和班号，请到学校确认。</p>
        <ul class="divide-y divide-dashed divide-ink/20">
          <li v-for="course in comparison.unmatched" :key="course.id" class="py-2">
            <strong>{{ course.name }}</strong>
            <p class="text-xs text-sub">课号 {{ course.code }} · 班号 {{ course.group }}</p>
          </li>
        </ul>
      </details>
    </template>
  </section>
</template>
