import { Capacitor, registerPlugin } from '@capacitor/core'
import { computed, reactive, ref, watch } from 'vue'
import type { SchoolRoute } from './schoolSchedule'
import { isEffectivelyOffline } from './offlineCache'

export type SchoolFeature = 'schedule' | 'enrollment' | 'curriculum' | 'grades'
const probeStates = ['reached', 'missing', 'blocked', 'expired', 'unconfirmed', 'skipped'] as const
type ProbeResult = Partial<Record<SchoolFeature, typeof probeStates[number]>>
type Scope = { owner: string }
type State = { remember: boolean; checkedAt: number | null; route: SchoolRoute | null }
type Check = State & { reached: boolean; loginRequired: boolean }
const native = registerPlugin<{
  status(options: Scope): Promise<State>
  setRemember(options: Scope & { remember: boolean }): Promise<State>
  clear(options: { owner?: string }): Promise<State>
  connect(options: Scope & { route: SchoolRoute }): Promise<Check>
  probe(options: Scope & { route: SchoolRoute; feature: SchoolFeature }): Promise<Check>
}>('SchoolSession')
export const nativeSession = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('SchoolSession')
const states = ['none', 'checking', 'waiting', 'connected', 'expired', 'changed', 'error'] as const
type Status = typeof states[number]
function empty() {
  return { owner: '', available: nativeSession, remember: false, probeReady: false, checks: {} as ProbeResult, probing: false, route: null as SchoolRoute | null,
    checkedAt: null as number | null, status: 'none' as Status, busy: false }
}

// 只保留导航线路和上次验证时间。登录凭据始终在独立教务窗口或浏览器内。
export const schoolSession = reactive(empty())
let task = ''
let request = ''
let generation = 0
let timer: ReturnType<typeof setTimeout> | undefined
let clearing: Promise<void> = Promise.resolve()
const pendingClear = 'school-session.clear-pending'
let pending = false

export function preferredSchoolRoute(owner: string): SchoolRoute {
  return schoolSession.owner === owner && schoolSession.route === 'campus' ? 'campus' : 'webvpn'
}

export function useSchoolRoute(owner: () => string) {
  const choice = ref<SchoolRoute>()
  watch(owner, () => { choice.value = undefined })
  watch(() => schoolSession.route, route => {
    if (route && schoolSession.owner === owner()) choice.value = undefined
  })
  return computed({
    get: () => choice.value ?? preferredSchoolRoute(owner()),
    set: (value: SchoolRoute) => { choice.value = value },
  })
}

function send(type: 'state' | 'connect' | 'forget' | 'logout' | 'probe', owner: string, route?: SchoolRoute) {
  if (!crypto.randomUUID) return
  const id = crypto.randomUUID()
  if (type === 'state') request = id
  if (type === 'forget' || type === 'connect' || type === 'probe') {
    schoolSession.checks = {}
    schoolSession.probing = type === 'probe'
    task = id
    request = ''
    clearTimeout(timer)
    schoolSession.busy = true
    schoolSession.status = 'checking'
    timer = setTimeout(() => {
      if (task !== id) return
      if (type === 'connect' || type === 'probe') {
        window.postMessage({ source: 'furzl-school-session-page', type: 'cancel', owner, id }, location.origin)
      }
      task = ''
      schoolSession.busy = false
      schoolSession.probing = false
      schoolSession.status = 'error'
    }, 120_000)
  }
  window.postMessage({ source: 'furzl-school-session-page', type, owner, id,
    route: route === 'campus' ? 'direct' : 'webvpn' }, location.origin)
}

function receive(event: MessageEvent) {
  const m = event.data
  const owner = schoolSession.owner
  if (nativeSession || !owner || event.source !== window || event.origin !== location.origin ||
      m?.source !== 'furzl-school-session' || m.version !== 1) return
  if (m.event === 'hello') { if (!task) send('state', owner); return }
  if (m.event !== 'state' || m.owner !== owner || !m.id || m.id !== (task || request) ||
      !states.includes(m.status) || typeof m.keep !== 'boolean' ||
      ![null, 'direct', 'webvpn'].includes(m.route)) return
  schoolSession.available = true
  schoolSession.probeReady = m.probeReady === true
  if (!m.keep || m.status === 'changed') schoolSession.checks = {}
  if (task && schoolSession.probing && m.keep && m.checks) {
    for (const feature of ['schedule', 'enrollment', 'curriculum', 'grades'] as const) {
      const result = m.checks[feature]
      schoolSession.checks[feature] = probeStates.includes(result) ? result : 'unconfirmed'
    }
  }
  schoolSession.status = m.status
  schoolSession.remember = m.keep
  schoolSession.route = m.route === 'direct' ? 'campus' : m.route
  schoolSession.checkedAt = Number.isSafeInteger(m.checkedAt) && m.checkedAt > 0 ? m.checkedAt : null
  if (task && !['waiting', 'checking'].includes(m.status)) {
    task = ''
    clearTimeout(timer)
    schoolSession.busy = false
    schoolSession.probing = false
  }
}

function update(state: State) {
  schoolSession.remember = state.remember
  schoolSession.route = state.route
  schoolSession.checkedAt = state.checkedAt
  schoolSession.status = state.checkedAt && state.remember ? 'connected' : 'none'
}

function needsClear() {
  try { return pending || !!localStorage.getItem(pendingClear) } catch { return pending }
}

function clearNative(owner?: string) {
  pending = true
  try { localStorage.setItem(pendingClear, '1') } catch { /* still clear in the school process */ }
  const next = clearing.then(async () => {
    await native.clear({ owner })
    if (clearing !== next) return
    pending = false
    try { localStorage.removeItem(pendingClear) } catch { /* retry on next launch */ }
  }).catch(() => {
    if (clearing === next) schoolSession.status = 'error'
  })
  clearing = next
  return next
}

export function clearUnclaimedSchoolSession() {
  if (nativeSession && !schoolSession.owner) void clearNative()
}

export async function ensureSchoolSession(owner: string) {
  if (isEffectivelyOffline.value) throw new Error('当前处于离线模式，请联网并登录小站后再打开教务。')
  if (!nativeSession) return
  await clearing
  if (!owner || owner !== schoolSession.owner || needsClear() || schoolSession.busy) {
    throw new Error('未能确认本机学校登录，请先在教务账号管理中断开并重新连接。')
  }
}

export async function refreshSchoolSession() {
  const { owner, busy } = schoolSession
  if (!owner || busy) return
  if (!nativeSession) {
    if (!Capacitor.isNativePlatform()) send('state', owner)
    return
  }
  const version = ++generation
  try {
    await clearing
    if (version !== generation) return
    if (needsClear()) await clearNative()
    if (needsClear()) throw new Error('cleanup')
    if (version !== generation) return
    const result = await native.status({ owner })
    if (version === generation) update(result)
  } catch {
    if (version === generation) schoolSession.status = 'error'
  }
}

export function attachSchoolSession(owner: () => string | undefined) {
  const visible = () => { if (!document.hidden) void refreshSchoolSession() }
  window.addEventListener('message', receive)
  document.addEventListener('visibilitychange', visible)
  const stop = watch(owner, (next, previous) => {
    generation++
    task = request = ''
    clearTimeout(timer)
    Object.assign(schoolSession, empty(), { owner: next ?? '' })
    if (previous) {
      if (nativeSession) clearNative(previous)
      else if (!Capacitor.isNativePlatform()) send('logout', previous)
    }
    if (next) void refreshSchoolSession()
  }, { flush: 'sync', immediate: true })
  return () => {
    stop()
    generation++
    clearTimeout(timer)
    window.removeEventListener('message', receive)
    document.removeEventListener('visibilitychange', visible)
  }
}

export async function changeSchoolSession(action: 'connect' | 'forget' | 'remember' | 'probe',
  route: SchoolRoute, feature?: SchoolFeature): Promise<Check | undefined> {
  const { owner, busy } = schoolSession
  if (!owner || busy) return
  if (action !== 'forget' && isEffectivelyOffline.value) return
  if (!nativeSession) {
    if (action === 'probe' && schoolSession.probeReady && schoolSession.remember && schoolSession.route === route &&
        schoolSession.status === 'connected') send('probe', owner, route)
    else if (schoolSession.available && (action === 'connect' || action === 'forget')) send(action, owner, route)
    return
  }
  const version = ++generation
  schoolSession.busy = true
  try {
    await clearing
    if (version !== generation) return
    if (action === 'forget') {
      await clearNative(owner)
      if (needsClear()) throw new Error('cleanup')
      if (version === generation) update({ remember: false, checkedAt: null, route: null })
      return
    }
    if (needsClear()) throw new Error('cleanup')
    if (action === 'remember') {
      const result = await native.setRemember({ owner, remember: true })
      if (version === generation) update(result)
      return
    }
    if (!schoolSession.remember) return
    schoolSession.status = 'checking'
    const result = action === 'probe' && feature && import.meta.env.VITE_PLANNER_READ_ONLY === 'true'
      ? await native.probe({ owner, route, feature }) : await native.connect({ owner, route })
    if (version !== generation) return
    update(result)
    if (!result.reached && (result.loginRequired || action !== 'probe')) {
      schoolSession.status = result.loginRequired ? 'expired' : 'none'
    }
    return result
  } catch {
    if (version === generation) schoolSession.status = 'error'
  } finally {
    if (version === generation) schoolSession.busy = false
  }
}
