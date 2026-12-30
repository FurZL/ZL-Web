<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { isEffectivelyOffline } from '@/utils/offlineCache'
import { changeSchoolSession, nativeSession, schoolSession as session, useSchoolRoute, type SchoolFeature } from '@/utils/schoolSession'

const props = defineProps<{ expanded?: boolean }>()
const readOnly = import.meta.env.VITE_PLANNER_READ_ONLY === 'true'
const route = useSchoolRoute(() => session.owner)
const disconnecting = ref(false)
const checking = ref(false)
const tests: { id: SchoolFeature; label: string }[] = [
  { id: 'schedule', label: '个人课表' }, { id: 'enrollment', label: '自主选课' },
  { id: 'curriculum', label: '培养计划' }, { id: 'grades', label: '成绩查询' },
]
const results = ref<string[]>([])
const checkLabels = {
  reached: '已进入', missing: '未找到唯一入口', blocked: '校方未开放或发生跳转',
  expired: '登录已失效', unconfirmed: '未确认', skipped: '已停止',
}
const visibleResults = computed(() => nativeSession ? results.value : tests.flatMap(feature => {
  const result = session.checks[feature.id]
  return result && route.value === session.route ? [feature.label + ' · ' + checkLabels[result]] : []
}))
const statusText = computed(() => {
  if (!session.available) return '未连接助手'
  return {
    none: session.remember ? '等待登录' : (nativeSession ? '临时登录' : '未关联'),
    checking: '正在连接', waiting: '等待校方验证', connected: '上次验证通过',
    expired: '需要登录', changed: '需重新确认账号', error: '未能确认状态',
  }[session.status]
})
const lastCheck = computed(() => session.checkedAt
  ? new Date(session.checkedAt).toLocaleString('zh-CN', { hour12: false }) : '')
const disabled = computed(() => session.busy || checking.value)
watch(() => session.owner, () => { disconnecting.value = false; results.value = [] })
async function change(action: 'remember' | 'connect' | 'forget', event: MouseEvent) {
  if (!event.isTrusted || disabled.value) return
  disconnecting.value = false
  results.value = []
  await changeSchoolSession(action, route.value)
}

async function probe(event: MouseEvent) {
  if (!nativeSession && session.probeReady && event.isTrusted && !disabled.value) {
    await changeSchoolSession('probe', route.value)
    return
  }
  if (!readOnly || !nativeSession || !event.isTrusted || !session.remember || disabled.value ||
      !session.checkedAt || route.value !== session.route || isEffectivelyOffline.value) return
  const owner = session.owner
  checking.value = true
  results.value = []
  try {
    for (const feature of tests) {
      if (owner !== session.owner) break
      const result = await changeSchoolSession('probe', route.value, feature.id)
      if (owner !== session.owner) break
      results.value.push(feature.label + (result?.reached
        ? result.loginRequired ? ' · 需要再次验证' : ' · 已进入'
        : result?.loginRequired ? ' · 登录已失效' : ' · 未确认'))
      if (!result?.checkedAt || result.loginRequired || !result.remember || result.route !== route.value) break
    }
  } finally { checking.value = false }
}
</script>

<template>
  <details v-if="session.owner" :key="session.owner" class="school-session glass-card my-4 min-w-0 !rounded-[20px] px-4 py-3 sm:px-5"
    :open="props.expanded || session.status === 'changed'" id="school-session">
    <summary class="flex min-h-10 cursor-pointer items-center gap-2 text-ink">
      <span class="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-mint-soft text-primary-800">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m2 9 10-5 10 5-10 5L2 9Z M6 11v6c3 3 9 3 12 0v-6 M22 9v7"/>
        </svg>
      </span>
      <span class="min-w-0 flex-1 font-display text-base font-bold">教务账号管理</span>
      <span role="status" class="rounded-full px-2 py-1 text-xs font-bold"
        :class="session.status === 'connected' ? 'bg-mint-soft text-primary-800' : 'bg-honey-soft text-ink'">{{ statusText }}</span>
      <svg class="arrow shrink-0" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>
    </summary>
    <div class="mt-3 space-y-3 border-t border-dashed border-ink/20 pt-3 text-sm leading-6">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <strong>浙江理工大学</strong>
        <span v-if="lastCheck" class="text-xs text-sub">上次验证 {{ lastCheck }} · {{ session.route === 'campus' ? '校内直连' : '校外 WebVPN' }}</span>
      </div>
      <template v-if="session.available">
        <p v-if="isEffectivelyOffline" class="text-sub">请联网并登录小站。</p>
        <p v-if="nativeSession" class="text-sub">本机教务功能共用学校登录。换线路、换账号或退出小站会清除登录。</p>
        <p v-else class="text-sub">请确认浏览器登录的是本人。换线路或断开助手会停用成绩同步，学校账号需单独退出。</p>
        <p v-if="session.status === 'changed'" class="rounded-xl bg-honey-soft px-3 py-2">账号已变化。请在学校官网退出之前的账号，确认当前是你本人再连接。</p>
        <p v-else-if="session.status === 'waiting'" class="text-primary-800">请在校方完成验证，读完通知后回到小站。</p>
        <p v-else-if="session.status === 'error'" role="alert" class="text-red-700">{{ nativeSession ? '无法确认本机教务登录，请检查网络后重试。' : '未能确认学校登录。请检查校方窗口是否还有通知或验证。看到教务菜单后再连接，可以继续使用有效的学校登录。' }}</p>
        <div v-if="nativeSession" class="flex items-center gap-3">
          <button type="button" role="switch" aria-label="在此设备保持学校登录" :aria-checked="session.remember" :disabled="disabled || (isEffectivelyOffline && !session.remember)"
            class="flex min-h-11 items-center gap-2 font-bold" @click="session.remember ? disconnecting = true : change('remember', $event)">
            <span class="inline-flex h-6 w-11 items-center rounded-full p-1" :class="session.remember ? 'bg-primary-700' : 'bg-ink/30'">
              <span class="size-4 rounded-full bg-white transition-transform" :class="{ 'translate-x-5': session.remember }" />
            </span>
            在此设备保持学校登录
          </button>
        </div>
        <div v-if="disconnecting" class="rounded-xl bg-honey-soft px-3 py-2">
          <p>{{ nativeSession ? '关闭并清除本机的学校登录？下次打开教务时需要重新认证。' : '断开教务助手并停止本浏览器的成绩自动同步？' }}</p>
          <div class="mt-2 flex flex-wrap gap-2">
            <button type="button" class="btn-sm" @click="disconnecting = false">取消</button>
            <button type="button" class="btn-sm-danger" :disabled="disabled" data-school-session="forget" @click="change('forget', $event)">确认断开</button>
          </div>
        </div>
        <div v-else-if="!nativeSession || session.remember" class="flex flex-wrap items-center gap-2">
          <select v-model="route" aria-label="教务登录线路" class="input !w-auto !py-1.5" :disabled="disabled">
            <option value="webvpn">校外 WebVPN</option><option value="campus">校内直连</option>
          </select>
          <button class="btn-sm-primary min-h-10" type="button" data-school-session="connect" :disabled="disabled || isEffectivelyOffline"
            @click="change('connect', $event)">{{ session.status === 'changed' ? '已核对学校账号，重新连接' : session.checkedAt ? '重新连接' : nativeSession ? '登录学校' : '确认是本人，连接学校' }}</button>
          <button v-if="session.remember" type="button" class="btn-sm min-h-10" :disabled="disabled" @click="disconnecting = true">
            {{ nativeSession ? '退出学校账号' : '断开助手' }}
          </button>
        </div>
        <p class="text-xs leading-5 text-sub">登录凭据留在本机。成绩同步需单独授权。共用设备请勿保持登录。</p>
        <div v-if="session.remember && (nativeSession ? readOnly : session.probeReady)" class="rounded-xl bg-primary-50 p-3">
          <button type="button" data-school-session="probe" class="btn-sm-primary disabled:opacity-50" :disabled="disabled || !session.checkedAt || route !== session.route || isEffectivelyOffline || (!nativeSession && session.status !== 'connected')" @click="probe">
            {{ checking || session.probing ? '正在逐项验证' : '只读检查四个入口' }}
          </button>
          <p v-if="!session.checkedAt || route !== session.route" class="mt-1 text-xs leading-5 text-sub">请先登录学校。</p>
          <p v-else class="mt-1 text-xs leading-5 text-sub">仅检查入口，不查成绩、不导入、不选退。</p>
          <ul aria-live="polite" class="mt-1 space-y-1"><li v-for="result in visibleResults" :key="result">{{ result }}</li></ul>
        </div>
        <p v-else-if="!nativeSession && !session.probeReady" class="text-xs text-sub">升级到教务助手 0.10.0 并刷新小站后，即可只读检查四个入口。</p>
      </template>
      <template v-else>
        <p class="text-sub">请更新教务助手并刷新，或使用新版安卓 App。</p>
        <a href="/downloads/furzl-school-helper.zip" class="btn-sm" download>下载教务助手 0.11.1</a>
      </template>
    </div>
  </details>
</template>

<style scoped>
.school-session > summary::-webkit-details-marker { display: none; }
.school-session[open] .arrow { transform: rotate(180deg); }
</style>
