import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const controller = readFileSync(new URL('../android/app/src/main/res/raw/school_enrollment.js', import.meta.url), 'utf8')
const origin = 'https://example.invalid'
const pathname = '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html'
const matching = (items, accept) => items.filter(accept)

test('安卓选课中心只读时可查课，账号、轮次变动和只读模式均阻止写入', () => {
  const window = {}
  window.top = window
  const create = runInNewContext(controller, { window, location: { origin, pathname } })
  for (const readOnly of [true, false]) {
    let student = 'TEST0011', round = 1
    const actions = []
    const api = create(() => ({
      schoolAccount: () => student,
      start: options => assert.equal(options.canSubmit, !readOnly),
      collect: () => ({ term: '2026-2', round, rows: Array.from({ length: 26 }, (_, i) => ({ code: String(10000 + Math.floor(i / 2)) })) }),
      control: message => { actions.push(message.action); return { ok: true } },
    }), origin, 'current', 'session', readOnly, false, true)
    const call = data => api('session', data)
    assert.equal(call({ op: 'list' }).rows.length, 20)
    assert.equal(call({ op: 'list' }).courseCount, 13)
    assert.equal(call({ op: 'list', offset: 80 }).offset, 20)
    assert.equal(call({ op: 'list', offset: 20 }).rows.length, 6)
    call({ op: 'search', id: 'q', query: 'A101' })
    const write = { term: '2026-2', round: 1, code: 'A101', group: '01' }
    round = 2
    for (const op of ['withdraw', 'enroll']) assert.ok(call({ op, ...write }).error)
    round = 1
    if (readOnly) for (const op of ['withdraw', 'enroll']) assert.ok(call({ op, ...write }).error)
    student = 'OTHER0011'
    assert.equal(call({ op: 'withdraw', ...write }).error, 'account')
    assert.deepEqual(actions, ['search'])
  }
})

test('安卓仅在用户追加、原课程仍在且不再提供翻页时提示末页', () => {
  const window = {}
  window.top = window
  const create = runInNewContext(controller, { window, location: { origin, pathname } })
  let codes = ['A', 'A', 'B'], pages = [{ name: '点此查看更多', id: 'more' }]
  const api = create(() => ({
    schoolAccount: () => 'TEST0011',
    start() {},
    collect: () => ({ term: '2026-2', round: 1, rows: codes.map(code => ({ code })), pages }),
    control: () => ({ ok: true }),
  }), origin, 'current', 'session', true, false, true)
  const list = () => api('session', { op: 'list' })
  const more = () => api('session', { op: 'page', id: 'more' })
  assert.equal(list().courseCount, 2)
  more()
  pages = []
  assert.equal(list().atEnd, false)
  codes = ['C', 'D', 'E']
  assert.equal(list().atEnd, false)
  pages = [{ name: '点此查看更多', id: 'more' }]
  more()
  pages = []
  codes.push('F')
  assert.equal(list().atEnd, true)
  codes[0] = 'G'
  assert.equal(list().atEnd, false)
  codes.push('')
  assert.equal(list().courseCount, null)
})

test('Android 只在选课页面顶层文档初始化，其他页面不读取学校身份', () => {
  const window = {}
  window.top = window
  for (const [frame, url] of [
    [{ top: window }, { origin, pathname }],
    [window, { origin: 'https://wrong.invalid', pathname }],
    [window, { origin, pathname: pathname + '/login' }],
  ]) {
    const create = runInNewContext(controller, { window: frame, location: url })
    assert.equal(create(() => assert.fail('来源校验必须先于页面读取'), origin, '2026-2', 'session', true), undefined)
  }
})

test('同步读取异常只返回失败阶段，拒绝传递学校数据和异常原文', () => {
  const window = {}
  window.top = window
  const create = runInNewContext(controller, {
    window, location: { origin, pathname }, document: { body: {} },
    MutationObserver: class { observe() {} disconnect() {} },
  })
  for (const stage of ['init', 'status', 'records']) {
    const fail = () => { throw new Error('模拟学校原文') }
    const run = create(stage === 'init' ? fail : () => ({
      schoolAccount: stage === 'status' ? fail : () => '',
      selectionStatus: () => ({ term: '2026-2', identity: 'missing' }), selectionSnapshot: fail,
    }), origin, '2026-2', 'session', true, true)
    assert.equal(JSON.stringify(run('session', { op: 'observe' })), JSON.stringify({ error: stage }))
  }
})

test('Android 联网只读窗口只允许读取识别结果，拒绝查询和申请', () => {
  const window = {}
  window.top = window
  const create = runInNewContext(controller, { window, location: { origin, pathname } })
  let student = 'TEST0123', term = '2026-2'
  const core = {
    matching,
    schoolAccount: () => student,
    start: options => assert.equal(options.canSubmit, false),
    stop() {},
    collect: () => ({
      term, accountHint: '尾号 0123', firstRound: true, search: 'q',
      categories: [{ selected: true, name: '模拟分类', id: 'C' }],
      rows: [{ code: 'A101', group: '01' }, { code: 'A102' }],
    }),
    review: () => assert.fail('只读窗口不能查询'),
    control: () => assert.fail('只读窗口不能操作校方控件'),
  }
  const call = create(() => core, origin, '2026-2', 'session', true)
  const summary = call('session', { op: 'connect' })
  assert.equal(summary.sections, 1)
  assert.equal(summary.firstRound, true)
  assert.equal(summary.rows, undefined)
  for (const op of ['review', 'read', 'apply', 'receipt']) {
    assert.equal(call('session', { op }).error, 'readonly')
  }
  assert.equal(call('old', { op: 'connect' }).error, 'changed')
  term = '2026-1'
  assert.equal(call('session', { op: 'connect' }).error, 'term')
  term = '2026-2'
  student = 'TEST4567'
  assert.equal(call('session', { op: 'connect' }).error, 'account')
})

test('首次没有唯一学号时不读取课程，等本人再次核对后只绑定一次，失效后不能重绑', () => {
  for (const readOnly of [true, false]) {
    const window = {}
    window.top = window
    const create = runInNewContext(controller, { window, location: { origin, pathname } })
    let student = '', starts = 0, reads = 0, stops = 0
    const core = {
      matching,
      schoolAccount: () => student,
      start(options) { starts++; assert.equal(options.canSubmit, !readOnly) },
      stop() { stops++ },
      collect() {
        reads++
        return { term: '2026-2', accountHint: '尾号 0123', categories: [], search: 'q', rows: [] }
      },
    }
    const call = create(() => core, origin, '2026-2', 'session', readOnly)
    const connect = () => call('session', { op: 'connect' })
    assert.equal(connect().error, 'identity')
    student = 'TEST0123'
    assert.equal(call('session', { op: 'review' }).error, readOnly ? 'readonly' : 'changed')
    assert.deepEqual([starts, reads], [0, 0])
    assert.equal(connect().account, '尾号 0123')
    assert.equal(connect().account, '尾号 0123')
    assert.deepEqual([starts, reads], [1, 2])
    student = ''
    assert.equal(connect().error, 'account')
    student = 'TEST0123'
    assert.equal(connect().error, 'account')
    assert.deepEqual([starts, reads, stops], [1, 2, 1])
  }
})

test('四位短学号若被错误地完整显示，拒绝回传并关闭本次连接', () => {
  const window = {}
  window.top = window
  const create = runInNewContext(controller, { window, location: { origin, pathname } })
  const core = {
    schoolAccount: () => 'X123',
    start() {},
    stop() {},
    collect: () => ({ term: '2026-2', accountHint: '尾号 X123', categories: [], search: 'q', rows: [] }),
  }
  const call = create(() => core, origin, '2026-2', 'session', true)
  const result = call('session', { op: 'connect' })
  assert.equal(result.error, 'mask')
  assert.doesNotMatch(JSON.stringify(result), /X123/)
  assert.equal(call('session', { op: 'connect' }).error, 'account')
})
