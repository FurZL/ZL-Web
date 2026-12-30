import { onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { emptySelectionState as empty, parseLiveSelection } from '@/utils/liveSelection'
import type { EnrollmentLink } from '@/utils/enrollmentReview'
import { nativeEnrollmentAvailable, schoolEnrollment } from '@/utils/schoolEnrollment'
import type { SchoolRoute } from '@/utils/schoolSchedule'
import { ensureSchoolSession, refreshSchoolSession } from '@/utils/schoolSession'

const messages: Record<string, string> = {
  SYNC_IDENTITY_INVALID: '学校账号字段的格式无法识别。',
  SYNC_IDENTITY_CONFLICT: '学校页面显示了多个账号，无法确认本次记录归属。',
  SYNC_IDENTITY_CHANGED: '学校账号已切换或无法继续确认。',
  SYNC_TERM_UNKNOWN: '尚未识别唯一的选课学期。',
  SYNC_TERM_MISMATCH: '学校当前选课学期与小站不同。',
  SYNC_RELOADED: '学校页面已重载或离开，请重新核验。',
  SYNC_CONTEXT: '请在教务窗口中打开学校的自主选课主页面。',
  SYNC_INIT: '无法在当前学校页面启动只读同步。',
  SYNC_STATUS: '读取学校账号标识和学期时发生错误。',
  SYNC_ROUND: '核对学校选课页面状态和轮次时发生错误。',
  SYNC_COLUMNS: '识别已选课程标题和表头时发生错误。',
  SYNC_COUNTS: '读取教学班人数时发生错误。',
  SYNC_RECORDS: '读取已选教学班列表时发生错误。',
  SYNC_SCRIPT: '学校页面暂时无法读取。',
  SYNC_DATA: '学校返回的教学班信息未通过校验。',
  SYNC_SIZE: '本次选课记录超过读取上限。',
  SYNC_PAGE: '学校页面加载异常，请检查教务连接。',
  SYNC_TIMEOUT: '本次学校连接已超时。',
  SYNC_EXPIRED: '学校窗口已失效，请重新连接。',
}

// 只保留当前账号、学期和连接的一份内存结果。原始清单不进入 Pinia、缓存或预选保存接口。
export function useLiveSelection(term: () => string | undefined, owner: () => string | undefined,
  link: () => EnrollmentLink | undefined) {
  const live = shallowRef(empty())
  let close: (() => void) | undefined
  let generation = 0
  function stop() {
    generation++
    const release = close
    close = undefined
    live.value = empty()
    release?.()
  }
  watch([term, owner], stop, { flush: 'sync' })
  watch(() => link()?.id, () => {
    if (!nativeEnrollmentAvailable && live.value.active) {
      // 扩展已结束旧会话，不能把结束消息发给新会话。
      generation++
      close = undefined
      live.value = empty('学校连接已断开，本机记录已清除。')
    }
  }, { flush: 'sync' })
  onMounted(() => window.addEventListener('pagehide', stop))
  onBeforeUnmount(() => { window.removeEventListener('pagehide', stop); stop() })

  async function start(route: SchoolRoute) {
    const semester = term()
    const account = owner()
    if (!semester || !account || live.value.active) return
    const session = ++generation
    const current = link()
    live.value = { ...empty('请在学校窗口登录并进入自主选课，保持该页打开。'), active: true }
    function update(raw: unknown, note = '') {
      if (generation !== session) return
      const selection = parseLiveSelection(raw, semester!)
      if (!selection) {
        live.value = { ...empty(note || '暂未读到本学期的已选记录，请在学校页面打开「选课信息」。'), active: true }
        return
      }
      if (live.value.selection?.identity === 'verified' && selection.identity !== 'verified') {
        stop()
        live.value = empty('学校账号无法继续核实，已停止同步。')
        return
      }
      if (JSON.stringify(selection) === JSON.stringify(live.value.selection)) return
      live.value = { selection, active: true, connected: true, updatedAt: Date.now(), note: '' }
    }
    if (!nativeEnrollmentAvailable) {
      if (!current?.supportsLive || !current.startLive) {
        live.value = empty('请启用教务助手 0.8.0 或更新版本，刷新小站后再核验。')
        return
      }
      close = current.stopLive
      current.startLive(route, update)
      return
    }
    const id = crypto.randomUUID().replace(/-/g, '')
    let listener: { remove: () => Promise<void> } | undefined
    try {
      await ensureSchoolSession(account)
      if (generation !== session) return
      listener = await schoolEnrollment.addListener('selectionChanged', data => {
        if (data.id === id) update(data.selection)
      })
      if (generation !== session) return
      close = () => { void schoolEnrollment.close({ id }).catch(() => {}) }
      const result = await schoolEnrollment.open({ id, owner: account, route, term: semester, courses: [], syncOnly: true })
      if (generation !== session) return
      if ('cancelled' in result || result.id !== id || result.term !== semester) {
        live.value = empty('同步已取消，未保留学校记录。')
        return
      }
      update(result.selection)
      live.value = { ...live.value, connected: false, active: false,
        note: live.value.selection ? '已返回小站，显示本次最后读取的结果。' : '未能核验本学期的已选记录。' }
    } catch (error) {
      const code = (error as { code?: string } | null)?.code
      const reason = code && Object.prototype.hasOwnProperty.call(messages, code) ? messages[code] : '学校连接已结束，请重新核验。'
      if (generation === session) live.value = empty(reason + '本机临时记录已清除。')
    } finally {
      if (generation === session) { generation++; close = undefined }
      await listener?.remove().catch(() => {})
      void refreshSchoolSession()
    }
  }
  return { live, start, stop }
}
