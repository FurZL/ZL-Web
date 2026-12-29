import { onBeforeUnmount, onMounted, shallowReactive, watch, type Ref } from 'vue'
import { readSelection, writeSelection, type PrivateSelection } from '@/api/preselection'
import { emptySelectionState, parseLiveSelection, type LiveSelectionSnapshot, type LiveSelectionState } from '@/utils/liveSelection'

function initial() {
  return { data: null as LiveSelectionSnapshot | null, stamp: null as string | null,
    ready: false, saving: false, publishing: false, error: '' }
}

/** 只等待小站账号的版本变动。校方登录和页面观察始终留在发起核验的设备。 */
export function usePrivateSelection(term: () => string | undefined, owner: () => string | undefined,
  live: Ref<LiveSelectionState>) {
  const cloud = shallowReactive(initial())
  let revision = 0
  let session = 0
  let pending: AbortController | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let send: ReturnType<typeof setTimeout> | undefined
  let writeMessage = ''

  function pause() {
    cloud.publishing = false
    clearTimeout(send)
  }
  function cancelRead() {
    clearTimeout(retry)
    pending?.abort()
    pending = undefined
  }
  function reset() {
    session++
    pause()
    cancelRead()
    revision = 0
    writeMessage = ''
    Object.assign(cloud, initial())
  }
  function accept(response: PrivateSelection) {
    if (response.owner_id !== owner() || response.term !== term() || !Number.isSafeInteger(response.revision) ||
        response.revision < revision) throw new Error('selection scope')
    const selection = parseLiveSelection(response.selection, response.term)
    if (response.selection !== null && !selection?.complete) throw new Error('selection data')
    if (cloud.ready && revision !== response.revision && cloud.publishing && !cloud.saving) {
      pause()
      writeMessage = '另一台设备已更新记录，本次上传已暂停。'
    }
    if (!cloud.ready || revision !== response.revision) {
      cloud.data = selection
      cloud.stamp = response.synced_at
    }
    revision = response.revision
    cloud.ready = true
    cloud.error = writeMessage
  }
  async function listen(now = false) {
    const semester = term()
    if (!semester || !owner() || cloud.saving || pending || document.hidden) return
    clearTimeout(retry)
    const reader = pending = new AbortController()
    const after = !now && cloud.ready ? revision : undefined
    let delay = 0
    try {
      const response = await readSelection(semester, reader.signal, after)
      if (pending !== reader) return
      accept(response)
      if (after === revision) delay = 1000
    } catch {
      if (pending !== reader) return
      cloud.error = '小站账号同步暂不可用，学校当前页面仍可在本机查看。'
      delay = 15_000
    } finally {
      if (pending === reader) {
        pending = undefined
        retry = setTimeout(() => void listen(), delay)
      }
    }
  }
  function finishIfSaved(data: LiveSelectionSnapshot) {
    // 安卓退出与服务器回执可能先后到达。只移除已成功同步的最后一份本机副本。
    if (!cloud.publishing || live.value.active || live.value.selection !== data) return
    pause()
    live.value = emptySelectionState()
  }
  async function save(data: LiveSelectionSnapshot | null) {
    const id = owner(), semester = term(), started = session
    if (!id || !semester || !cloud.ready || cloud.saving) return
    cancelRead()
    cloud.saving = true
    writeMessage = ''
    try {
      const response = await writeSelection(semester, id, revision, data)
      if (session !== started) return
      if (response.revision !== revision + 1) throw new Error('selection revision')
      accept(response)
      if (data) {
        if (JSON.stringify(data) !== JSON.stringify(cloud.data)) throw new Error('selection acknowledgement')
        finishIfSaved(data)
      }
    } catch {
      if (session !== started) return
      pause()
      cloud.ready = false
      writeMessage = cloud.error = '写入未确认或另一台设备已更新。已暂停上传，正在重新读取小站记录。'
    } finally {
      if (session === started) {
        cloud.saving = false
        if (cloud.publishing && live.value.selection !== data) schedule()
        else if (!live.value.active) pause()
        void listen()
      }
    }
  }
  function schedule(explicit = false) {
    clearTimeout(send)
    if (!cloud.publishing || cloud.saving) return
    const data = live.value.selection
    if (!data?.complete) {
      if (!live.value.active && !explicit) pause()
      return
    }
    if (!explicit && !data.rows.length && cloud.data?.rows.length) {
      pause()
      writeMessage = cloud.error = '学校返回空列表，已保留原记录。确认当前确实没有课程后，可重新开启同步。'
      return
    }
    if (JSON.stringify(data) === JSON.stringify(cloud.data)) {
      finishIfSaved(data)
      return
    }
    // 合并同一轮 DOM 更新，发送前再次检查页面是否切换。
    send = setTimeout(() => {
      if (live.value.selection === data && cloud.publishing) void save(data)
    }, 350)
  }
  function publish() {
    if (!term() || !owner() || !cloud.ready || cloud.saving) return
    writeMessage = cloud.error = ''
    cloud.publishing = true
    schedule(true)
  }
  async function erase() {
    pause()
    await save(null)
  }
  function visible() {
    if (document.hidden) cancelRead()
    else void listen(true)
  }
  watch([term, owner], () => { reset(); void listen(true) }, { immediate: true, flush: 'sync' })
  watch(live, (next, previous) => {
    if (!cloud.publishing) return
    if (previous.selection && !next.selection) {
      pause()
      writeMessage = cloud.error = '本次学校记录已失效，上传已暂停。'
    } else schedule()
  }, { flush: 'sync' })
  onMounted(() => document.addEventListener('visibilitychange', visible))
  onBeforeUnmount(() => { reset(); document.removeEventListener('visibilitychange', visible) })
  return { cloud, publish, pause, erase }
}
