<script setup lang="ts">
import { computed, ref } from 'vue'
import { deleteCalendarEntry, saveCalendarEntry } from '@/api/schedule'
import { useDialog } from '@/composables/useDialog'
import { useAuthStore } from '@/stores/auth'
import { useOfflineState } from '@/utils/offlineCache'
import {
  enqueueOfflineCalendarDelete,
  enqueueOfflineCalendarSave,
  isOfflineTempCalendarId,
} from '@/utils/offlineQueue'
import UserAvatar from '@/components/UserAvatar.vue'
import type { AppointmentDetail, CalendarEntry } from '@/types'

const props = defineProps<{
  entries: CalendarEntry[]
  appointments?: AppointmentDetail[]
}>()
const emit = defineEmits<{
  refresh: []
  focus: [entry: CalendarEntry]
}>()
const participantMap = computed(() => new Map(
  (props.appointments ?? []).map(appointment => [appointment.id, appointment.participants]),
))

function participantsFor(entry: CalendarEntry) {
  return entry.appointment_id ? participantMap.value.get(entry.appointment_id) ?? [] : []
}
const auth = useAuthStore()
const { showConfirm, showToast } = useDialog()
const { isEffectivelyOffline } = useOfflineState()
const title = ref('')
const location = ref('')
const start = ref('')
const end = ref('')
const id = ref<string | null>(null)
const opened = ref(false)
const error = ref('')
const busy = ref(false)

function edit(entry?: CalendarEntry) {
  title.value = entry?.title ?? ''
  location.value = entry?.location ?? ''
  id.value = entry?.id ?? null
  start.value = entry?.starts_at.slice(0, 16) ?? ''
  end.value = entry?.ends_at.slice(0, 16) ?? ''
  opened.value = true
  error.value = ''
}

function isNetworkFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return /暂无网络|网络|timeout|Network Error|Failed to fetch/i.test(err.message)
}

async function save() {
  if (busy.value) return
  if (end.value <= start.value) {
    error.value = '结束时间必须晚于开始时间'
    return
  }
  const payload = {
    title: title.value,
    location: location.value || null,
    starts_at: start.value + ':00+08:00',
    ends_at: end.value + ':00+08:00',
  }
  busy.value = true
  try {
    if (isEffectivelyOffline.value || isOfflineTempCalendarId(id.value)) {
      if (auth.user?.id) {
        await enqueueOfflineCalendarSave(auth.user.id, id.value, payload)
        opened.value = false
        error.value = ''
        showToast('已暂存到本机，联网后将自动同步')
        emit('refresh')
        return
      }
    }
    await saveCalendarEntry(id.value, payload)
    opened.value = false
    error.value = ''
    emit('refresh')
  } catch (error_) {
    if (auth.user?.id && isNetworkFailure(error_)) {
      await enqueueOfflineCalendarSave(auth.user.id, id.value, payload)
      opened.value = false
      error.value = ''
      showToast('当前离线，已暂存到本机，联网后将自动同步')
      emit('refresh')
      return
    }
    error.value = (error_ as Error).message
  } finally {
    busy.value = false
  }
}

async function remove(entry: CalendarEntry) {
  if (busy.value || !(await showConfirm('删除这条个人日程？'))) return
  busy.value = true
  try {
    if (isEffectivelyOffline.value || isOfflineTempCalendarId(entry.id)) {
      if (auth.user?.id) {
        await enqueueOfflineCalendarDelete(auth.user.id, entry.id)
        error.value = ''
        if (id.value === entry.id) opened.value = false
        showToast(isOfflineTempCalendarId(entry.id) ? '已删除本地暂存日程' : '已标记删除，联网后将自动同步')
        emit('refresh')
        return
      }
    }
    await deleteCalendarEntry(entry.id)
    error.value = ''
    if (id.value === entry.id) opened.value = false
    emit('refresh')
  } catch (error_) {
    if (auth.user?.id && isNetworkFailure(error_)) {
      await enqueueOfflineCalendarDelete(auth.user.id, entry.id)
      error.value = ''
      if (id.value === entry.id) opened.value = false
      showToast('当前离线，已标记删除，联网后将自动同步')
      emit('refresh')
      return
    }
    error.value = (error_ as Error).message
  } finally {
    busy.value = false
  }
}

function jumpToTimetable(entry: CalendarEntry) {
  emit('focus', entry)
}
</script>

<template>
  <section class="glass-card mt-5 space-y-3 p-5 sm:p-7">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2">
        <span class="h-2 w-2 rounded-full bg-teal-500" aria-hidden="true"></span>
        <h2 class="text-xl font-bold">我的日程</h2>
      </div>
      <button type="button" class="btn-xs" @click="edit()">＋ 添加个人日程</button>
    </div>
    <p class="text-sm text-sub">只发生一次的安排记在这里（北京时间）。点击日程可定位到对应周次的课表。</p>

    <form v-if="opened" class="grid gap-3 sm:grid-cols-2" @submit.prevent="save">
      <label class="label">名称<input required maxlength="128" class="input" v-model="title" /></label>
      <label class="label">地点<input maxlength="255" class="input" v-model="location" /></label>
      <label class="label">开始<input type="datetime-local" required class="input" v-model="start" /></label>
      <label class="label">结束<input type="datetime-local" required class="input" v-model="end" /></label>
      <button type="submit" class="btn-primary" :disabled="busy">保存</button>
      <button type="button" class="btn-ghost" @click="opened = false">返回</button>
    </form>

    <p v-if="error" role="alert" class="text-sm text-red-700">{{ error }}</p>
    <p v-if="!entries.length" class="text-sm text-sub">还没有一次性日程。确认的约定也会出现在这里。</p>

    <article
      v-for="entry in entries"
      :key="entry.id"
      role="button"
      tabindex="0"
      class="calendar-entry group flex cursor-pointer flex-col rounded-xl border border-teal-100/80 border-l-[3px] border-l-teal-400 bg-teal-50/70 p-3 text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-teal-300 hover:shadow-lg hover:shadow-teal-500/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-400"
      title="点击定位到对应周次课表"
      @click="jumpToTimetable(entry)"
      @keydown.enter="jumpToTimetable(entry)"
      @keydown.space.prevent="jumpToTimetable(entry)"
    >
      <div class="flex flex-wrap items-center gap-2">
        <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-teal-500" aria-hidden="true"></span>
        <strong class="text-teal-950">{{ entry.title }}</strong>
        <span
          v-if="isOfflineTempCalendarId(entry.id)"
          class="rounded-full border border-ink/30 bg-honey-soft px-2 py-0.5 text-[10.5px] font-bold text-ink"
        >
          待联网同步
        </span>
        <span class="text-xs text-teal-700/80">
          {{ entry.appointment_id ? '已确认约定' : '个人安排' }} · {{ entry.location || '未填地点' }}
        </span>
      </div>
      <p class="mt-1 text-sm text-teal-800/90">
        {{ entry.starts_at.slice(0, 16).replace('T', ' ') }} 至 {{ entry.ends_at.slice(0, 16).replace('T', ' ') }}
      </p>
      <div v-if="participantsFor(entry).length" class="mt-2 flex items-center gap-2" aria-label="参与人">
        <div class="flex -space-x-1.5">
          <UserAvatar
            v-for="participant in participantsFor(entry)"
            :key="participant.username"
            :name="participant.display_name || participant.username"
            :src="participant.avatar_url"
            :size="24"
            :title="`${participant.display_name || participant.username}（${participant.role === 'organizer' ? '发起人' : '参与人'}）`"
            class="ring-2 ring-teal-50"
          />
        </div>
        <span class="text-[11px] text-teal-700/75">参与人</span>
      </div>
      <div v-if="!entry.appointment_id" class="mt-2 flex gap-2">
        <button type="button" class="btn-xs" :disabled="busy" @click.stop="edit(entry)" @keydown.stop>编辑</button>
        <button type="button" class="btn-xs" :disabled="busy" @click.stop="remove(entry)" @keydown.stop>删除</button>
      </div>
    </article>
  </section>
</template>
