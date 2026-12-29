import { computed, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { schoolSession } from '@/utils/schoolSession'
import { loadGradeSnapshot, saveGradeSnapshot, type GradeSnapshot } from '@/api/educlient'
import { ApiDetailError } from '@/api/client'

export const useGradeSync = defineStore('gradeSync', () => {
  const auth = useAuthStore()
  const owner = computed(() => auth.user?.id || '')
  const snapshot = shallowRef<GradeSnapshot | null>(null)
  const extension = ref(false)
  const enabled = ref(false)
  const route = ref<'webvpn' | 'direct'>('webvpn')
  const progress = ref('')
  const error = ref('')
  const busy = ref(false)
  let attempted = false
  let active = ''
  let baseRevision = 0
  let timeout: ReturnType<typeof setTimeout> | undefined
  let channel: BroadcastChannel | undefined
  let fetching: Promise<void> | undefined
  let generation = 0
  const onGradePage = () => /^\/educlient\/?$/.test(location.pathname)

  function send(type: string, data = {}) {
    window.postMessage({ source: 'furzl-grades-page', type, owner: owner.value, ...data }, location.origin)
  }
  function finish() {
    clearTimeout(timeout)
    active = ''
    busy.value = false
    progress.value = ''
  }
  function cancel() {
    if (active) send('cancel', { id: active })
    finish()
  }
  function accept(value: GradeSnapshot) {
    if (value.owner_id === owner.value && value.revision >= (snapshot.value?.revision ?? 0)) snapshot.value = value
  }
  function refresh() {
    if (!owner.value || fetching) return fetching
    const session = generation
    fetching = loadGradeSnapshot().then(value => {
      if (session === generation) accept(value)
    }).catch(e => {
      if (session === generation) error.value = e.message || '读取已保存的成绩失败'
    }).finally(() => {
      if (session === generation) { fetching = undefined; autoSync() }
    })
    return fetching
  }
  function waitForSchool() {
    clearTimeout(timeout)
    timeout = setTimeout(() => {
      cancel()
      error.value = '学校页面未响应，可稍后重新同步。'
    }, 90000)
  }
  function start() {
    if (!owner.value || !enabled.value || busy.value || !snapshot.value) return
    attempted = true
    active = crypto.randomUUID()
    baseRevision = snapshot.value.revision
    busy.value = true
    error.value = ''
    progress.value = '正在检查学校登录状态…'
    waitForSchool()
    send('start', { id: active })
  }
  function autoSync() {
    if (!attempted && document.visibilityState === 'visible') start()
  }
  async function retry() {
    attempted = true
    await refresh()
    start()
  }
  function permission(enable: boolean, student = '') {
    if (!enable) cancel()
    attempted = !enable
    error.value = ''
    send(enable ? 'enable' : 'disable', { route: route.value, student: student.trim() })
  }
  async function receive(e: MessageEvent) {
    if (e.source !== window || e.origin !== location.origin || e.data?.source !== 'furzl-local-grades' || e.data.version !== 3 || !owner.value) return
    const m = e.data
    if (m.event === 'hello') { send('ping'); return }
    if (m.event === 'state' && m.owner === owner.value) {
      extension.value = true
      enabled.value = m.enabled === true
      if (m.reason === 'school-session') error.value = '请先在教务账号管理确认学校账号并重新连接。'
      if (enabled.value && m.route) route.value = m.route
      if (enabled.value && !snapshot.value) void refresh()
      else autoSync()
      return
    }
    if (!active || m.id !== active) return
    if (m.event === 'checking') { waitForSchool(); progress.value = '正在检查学校登录状态…'; return }
    if (m.event === 'waiting') {
      clearTimeout(timeout)
      progress.value = '学校要求本人验证，请在学校窗口完成登录或刷脸。'
      return
    }
    if (m.event === 'reading') { waitForSchool(); progress.value = '正在读取学校成绩…'; return }
    if (m.event === 'result' && Array.isArray(m.rows)) {
      clearTimeout(timeout)
      const id = active
      const account = owner.value
      progress.value = '正在保存到我的小站账号…'
      try {
        const saved = await saveGradeSnapshot(account, baseRevision, m.binding, m.rows)
        if (id === active && account === owner.value) {
          accept(saved)
          channel?.postMessage({ owner: account })
        }
      } catch (e) {
        if (id === active) {
          error.value = e instanceof Error ? e.message : '保存失败，已保留上次成绩'
          if (e instanceof ApiDetailError && e.code === 'GRADE_REVISION_CHANGED') await refresh()
        }
      } finally { if (id === active) finish() }
      return
    }
    if (m.event === 'closed') error.value = '学校窗口已关闭，已保留上次成绩。'
    else if (m.reason === 'identity') error.value = '无法确认当前教务学号与绑定学号一致，已保留上次成绩。请核对学校账号或重新设置本机同步。'
    else if (m.reason === 'school-session') error.value = '请先在教务账号管理确认学校账号并重新连接。'
    else if (m.reason === 'session') error.value = '学校登录已失效，请重新同步。'
    else if (m.reason === 'busy') progress.value = ''
    else error.value = '同步未完成，已保留上次成绩。'
    finish()
  }
  function attach() {
    function visible() {
      if (document.visibilityState !== 'visible') return
      if (!busy.value && onGradePage()) void refresh()
      autoSync()
    }
    function restored(event: PageTransitionEvent) {
      if (event.persisted) {
        attempted = false
        send('ping')
        if (onGradePage() || enabled.value) void refresh()
      }
    }
    window.addEventListener('message', receive)
    window.addEventListener('pagehide', cancel)
    window.addEventListener('pageshow', restored)
    document.addEventListener('visibilitychange', visible)
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('furzl-grades-updated')
      channel.onmessage = e => { if (e.data?.owner === owner.value && (enabled.value || onGradePage())) void refresh() }
    }
    const stopRoute = watch(() => schoolSession.route, routeChoice => {
      if (routeChoice && owner.value === schoolSession.owner && !enabled.value) {
        route.value = routeChoice === 'campus' ? 'direct' : 'webvpn'
      }
    })
    const stop = watch(owner, id => {
      cancel()
      generation++
      fetching = undefined
      snapshot.value = null
      enabled.value = false
      extension.value = false
      error.value = ''
      attempted = false
      route.value = 'webvpn'
      if (id) {
        send('ping')
        if (onGradePage()) void refresh()
      }
    }, { immediate: true, flush: 'sync' })
    return () => {
      stop()
      stopRoute()
      cancel()
      window.removeEventListener('message', receive)
      window.removeEventListener('pagehide', cancel)
      window.removeEventListener('pageshow', restored)
      document.removeEventListener('visibilitychange', visible)
      channel?.close()
    }
  }
  return { snapshot, extension, enabled, route, progress, error, busy, refresh, retry, permission, cancel, attach }
})
