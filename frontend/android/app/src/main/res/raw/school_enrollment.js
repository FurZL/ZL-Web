// 仅在目标学校的顶层选课页执行。由 APK 拼接已签入包的共享适配器表达式。
// 回调轮询只看本页内存，不产生网络请求。校方页面不获得原生调用入口。
(function nativeEnrollment(makeCore, origin, term, nonce, readOnly, syncOnly = false, center = false) {
  const path = '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html'
  if (window.top !== window || location.origin !== origin || location.pathname !== path) return
  let core
  try { core = makeCore() } catch {
    if (syncOnly) return () => ({ error: 'init' })
    return
  }
  let student, left = false, context, answer, prepared
  let changes, changed = true, last, stage
  function leave() {
    left = true
    changes?.disconnect()
    student = context = answer = prepared = last = undefined
  }
  const category = view => core.matching(view.categories, c => c.selected)
  const signature = view => JSON.stringify([view.search, category(view).map(c => c.id), view.firstRound])
  const failure = reason => ({ error: reason })
  const match = (rows, code, group) => core.matching(rows, r => r.code === code && r.group === group)

  // 比较受限的展示字段，不把选课数据交给页面可能重写的 JSON 序列化函数。
  function sameSelection(a, b) {
    if (a === b) return true
    if (!a || !b || a.term !== b.term || a.identity !== b.identity || a.firstRound !== b.firstRound ||
        a.complete !== b.complete || a.rows.length !== b.rows.length) return false
    for (let i = 0; i < a.rows.length; i++) {
      for (const field of Object.keys(a.rows[i])) if (a.rows[i][field] !== b.rows[i][field]) return false
    }
    return true
  }

  // 本机只读观察。校方 DOM 变动时才重读已选区，绝不调用查课、申请、退选或发送请求。
  function observe(force, counts) {
    stage = 'init'
    if (!document.body) return { waitingTerm: true, selection: null }
    if (!changes) {
      changes = new MutationObserver(() => { changed = true })
      changes.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true })
    }
    stage = 'status'
    const account = core.schoolAccount()
    if (student && student !== account) {
      leave()
      return failure('account')
    }
    const status = core.selectionStatus()
    if (status.identity === 'invalid' || status.identity === 'conflict') {
      leave()
      return failure(status.identity)
    }
    if (student !== account) changed = true
    student = account
    // 学期选择器和成绩页脚可能异步更新，未识别到唯一学期时不能沿用上次结果。
    if (!/^20\d\d-[123]$/.test(status.term)) {
      if (last === 'waiting' && !force) return { unchanged: true, bound: !!student }
      changed = true
      last = 'waiting'
      return { waitingTerm: true, selection: null, bound: !!student }
    }
    if (status.term !== term) {
      leave()
      return failure('term')
    }
    if (!changed && !force) return { unchanged: true, bound: !!student }
    changed = false
    stage = 'records'
    const selection = core.selectionSnapshot(value => { stage = value }, counts)
    stage = 'records'
    if (selection && (selection.identity === 'conflict' || (selection.identity === 'verified') !== !!student)) {
      leave()
      return failure('account')
    }
    if (selection && selection.term !== term) {
      leave()
      return failure('term')
    }
    if (!force && sameSelection(last, selection)) return { unchanged: true, bound: !!student }
    last = selection
    return { selection, bound: !!student }
  }

  let revision = 0
  let appendFrom, completed
  function courseCodes(rows) {
    const codes = new Set()
    for (const row of rows) codes.add(String(row.code || '').trim())
    return codes.has('') ? null : codes
  }
  function stillListed(original, current) {
    for (const code of original) if (!current.has(code)) return false
    return true
  }
  function centerView(request) {
    const account = core.schoolAccount()
    if (student === undefined) {
      if (request.op !== 'list') return failure('changed')
      if (!account && core.selectionStatus().identity !== 'missing') return failure('identity')
      student = account
      core.start({ canSubmit: !!account && !readOnly, center: true, onChange() { revision++ }, onLeave: leave })
    }
    if (left || account !== student) return failure('account')
    if (request.op === 'list' && request.after === revision) return { unchanged: true }
    const view = core.collect()
    if (view.state === 'school') return { prompt: true }
    if (view.state === 'closed') return failure('closed')
    if (term === 'current' && /^20\d\d-[123]$/.test(view.term)) term = view.term
    if (!/^20\d\d-[123]$/.test(term) || view.term !== term) return failure('term')
    if (request.op !== 'list') {
      if (!['category', 'expand', 'search', 'page', 'enroll', 'withdraw'].includes(request.op)) return failure('changed')
      const write = request.op === 'enroll' || request.op === 'withdraw'
      if (write && (!student || readOnly || request.term !== term || request.round !== view.round || !view.round)) return failure('readonly')
      const result = core.control({ action: request.op, item: request.id, query: request.query,
        target: write ? { term, code: request.code, group: request.group } : undefined })
      if (!result.ok) return failure('changed')
      if (request.op === 'page' || request.op === 'category' || request.op === 'search') {
        appendFrom = completed = undefined
        if (request.op === 'page') {
          for (const page of view.pages) {
            if (page.id === request.id && /^(点此查看更多|加载更多|查看更多课程)$/.test(page.name)) {
              appendFrom = courseCodes(view.rows)
            }
          }
        }
      }
      revision++
      return { sent: !!result.sent }
    }
    // Bound the bridge payload. The web page has no native handles and cannot dispatch commands.
    const total = view.rows.length
    const offset = Math.min(Math.max(0, request.offset | 0), Math.max(0, Math.floor((total - 1) / 20) * 20))
    // Count before slicing. Multiple sections share a course code; an unknown code is not a course.
    const codes = courseCodes(view.rows)
    // A missing pager alone can also mean the school is still loading.
    if (view.pages?.length || !codes || (completed && (completed.size !== codes.size || !stillListed(completed, codes)))) {
      completed = undefined
    }
    if (appendFrom && codes && codes.size > appendFrom.size) {
      if (view.pages?.length === 0 && stillListed(appendFrom, codes)) completed = codes
      appendFrom = undefined
    }
    return { ...view, revision, total, courseCount: codes?.size ?? null, atEnd: !!completed,
      offset, rows: view.rows.slice(offset, offset + 20) }
  }

  return (token, request) => {
    if (token !== nonce) return failure('changed')
    if (location.origin !== origin || location.pathname !== path || left) return failure('account')
    if (center) {
      try { return centerView(request) } catch { return failure('context') }
    }
    if (syncOnly) {
      if (request.op !== 'observe') return failure('readonly')
      // 只读调试包只在原生弹窗展示聚合计数，绝不将诊断并入 selection。
      const counts = readOnly && request.counts === true
        ? { total: -1, headers: 0, matched: 0, panels: 0, aligned: 0, rejected: 0 } : undefined
      try {
        const result = observe(request.force, counts)
        if (counts && !result.unchanged && !result.error) result.counts = counts
        return result
      } catch {
        // 只传失败阶段。异常消息可能包含网页内容或账号，不进入原生桥。
        leave()
        return counts ? { error: stage, counts } : failure(stage)
      }
    }
    if (request.op === 'observe' || (readOnly && request.op !== 'connect')) return failure('readonly')
    // 首次页面尚未显示唯一学号时保持未绑定。仅本人再次点核对时重读，不读取课程。
    if (!student) {
      if (request.op !== 'connect') return failure('changed')
      student = core.schoolAccount()
      if (!student) return failure('identity')
      core.start({ canSubmit: !readOnly, onChange() {}, onLeave: leave })
    }
    // 已绑定后丢失身份与账号切换都不能在原会话重新绑定。
    if (left || core.schoolAccount() !== student) {
      core.stop()
      leave()
      return failure('account')
    }
    const view = core.collect()
    if (view.state === 'closed') return failure('closed')
    if (view.state === 'school') return request.op === 'receipt' ? { prompt: true } : failure('school')
    if (view.term !== term) return failure('term')
    if (request.op === 'receipt') {
      const rows = match(view.rows, request.code, request.group)
      if (!context || category(view).map(c => c.id).join(',') !== context.category ||
          rows.length !== 1 || !['待筛选', '已选', '学校未受理'].includes(rows[0].state)) return { waiting: true }
      return { row: rows[0] }
    }
    if (request.op === 'connect') {
      if (view.accountHint !== '尾号 ' + student.slice(student.length === 4 ? -2 : -4)) {
        core.stop()
        leave()
        return failure('mask')
      }
      const selected = category(view)
      if (!view.search || (view.categories.length && selected.length !== 1)) return failure('category')
      context = { key: signature(view), category: selected.map(c => c.id).join(',') }
      const sections = core.matching(view.rows, r => r.code && r.group)
      return { account: view.accountHint, category: selected[0]?.name || '当前分类', firstRound: view.firstRound,
        sections: sections.length, counted: core.matching(sections, r => /^\d+$/.test(r.taken) && /^\d+$/.test(r.capacity)).length }
    }
    if (!context || context.key !== signature(view)) return failure('changed')
    if (request.op === 'review') {
      const { code, group, serial } = request
      answer = prepared = null
      core.review({ action: 'review', item: view.search, query: code, term, schoolTerm: view.term,
        category: context.category, prepareGroup: group || undefined }, reply => {
        if (!reply.ok) { answer = { serial, error: reply.reason }; return }
        const rows = core.matching(reply.rows, r => r.code === code && request.groups.includes(r.group))
        if (group) {
          const hits = match(rows, code, group)
          if (hits.length === 1 && hits[0].action === 'enroll') prepared = hits[0]
        }
        answer = { serial, rows }
      })
      return { waiting: true }
    }
    if (request.op === 'read') return answer?.serial === request.serial ? answer : { waiting: true }
    if (request.op === 'apply' && prepared && prepared.id === request.id && prepared.code === request.code &&
        prepared.group === request.group) {
      prepared = null
      return core.control({ action: 'enroll', item: request.id, prepared: true })
    }
    return failure('changed')
  }
})
