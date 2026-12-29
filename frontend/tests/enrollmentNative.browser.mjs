// 只运行在全新、离线、无头的 Edge 中。测试文档及全部教师、课程和日期均为虚构。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const core = source('../../browser-extension/enrollment-core.js')
const controller = source('../android/app/src/main/res/raw/school_enrollment.js')
const origin = 'https://enrollment.invalid'
const url = origin + '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html'
const code = '00790'
const group = '(2031-2032-2)-00790-07'

// 正方 H5 的课程号在面板标题中。班次列前后夹有隐藏字段，不能按原始 td 下标读取。
const fixture = `<!doctype html><html lang="zh-CN"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline';form-action 'none'">
  </head><body>
  <h5>2031-2032 学年 2 学期&nbsp;第1轮 （选课时间：2031-12-15 13:00:00 - 2032-01-04 13:00:00） 本学期选课要求</h5>
  <input type="hidden" name="xh" value="SYNTH0123">
  <ul id="nav_tab"><li class="active"><a role="tab" onclick="queryCourse(this,1)">模拟分类</a></li></ul>
  <input id="keyword" placeholder="课程号/教学班"><button id="lookup">查询</button>
  <div id="contentBox"><div class="tjxk_list"><div class="panel">
    <div class="panel-heading kc_head"><h3 class="panel-title">
      <span class="kcmc">(${code})<a>合成实验课</a><i> - 2.0 学分</i></span>
    </h3></div>
    <div class="panel-body"><table>
      <thead><tr><th>教学班</th><th>上课教师</th><th>上课时间</th><th>教学地点</th>
        <th>开课学院</th><th>选课备注</th><th>课程类别</th><th>课程性质</th><th>教学模式</th><th>已选/容量</th><th>操作</th>
      </tr></thead>
      <tbody><tr class="body_tr">
        <td style="display:none">99999</td><td style="display:none">隐藏班次</td><td hidden>隐藏教师</td>
        <td class="jxbmc"><a class="clj showJc">${group}</a></td>
        <td class="jsxmzc">【讲师】<br><a>模拟教师</a></td>
        <td class="sksj">周二</td><td class="jxdd">模拟教室</td><td class="kkxymc">模拟学院</td>
        <td class="xkbz"></td><td class="kclb">专业课</td><td class="kcxz">必修</td><td class="jxms">线下</td>
        <td class="full" style="display:none">0</td><td class="rsxx">57/40</td>
        <td class="wdrsxx" style="display:none">0/99</td>
        <td class="an"><button onclick="window.calls.applied++">选课</button></td>
      </tr></tbody>
    </table></div>
  </div></div></div>
  <script>
    window.calls = { queried: [], applied: 0 }
    document.querySelector('#lookup').onclick = () => {
      window.calls.queried.push(document.querySelector('#keyword').value)
      const row = document.querySelector('tbody tr')
      row.replaceWith(row.cloneNode(true))
    }
  </script></body></html>`

test('安卓选课窗口与共享适配器识别正方 H5 班次', async t => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, offline: true, serviceWorkers: 'block',
  })
  const blocked = []
  await context.route('**/*', route => {
    const request = route.request()
    if (request.url() === url && request.method() === 'GET' && request.resourceType() === 'document') {
      return route.fulfill({ contentType: 'text/html;charset=utf-8', body: fixture })
    }
    blocked.push(request.url())
    return route.abort()
  })
  const page = await context.newPage()
  const call = command => page.evaluate(cmd => window.session('test', cmd), command)
  const calls = () => page.evaluate(() => window.calls)
  const setStudent = value => page.evaluate(id => { document.querySelector('[name=xh]').value = id }, value)
  async function open(readOnly, term = '2031-2', student = 'SYNTH0123', syncOnly = false) {
    await page.goto(url)
    await setStudent(student)
    // 使用与 EnrollmentPage 相同的闭包方式加载两个实际脚本，不模拟 core.collect 或 review。
    await page.evaluate(`Object.defineProperty(window, 'session', { value: ${controller}
      ((chrome) => (${core}), ${JSON.stringify(origin)}, ${JSON.stringify(term)}, 'test', ${readOnly}, ${syncOnly}) })`)
    return call({ op: syncOnly ? 'observe' : 'connect' })
  }

  await t.test('同步只观察选课信息，匿名预览与单班操作隔离，换号冲突立即失效', async () => {
    const selected = `<aside><div>选课信息 已选 1</div><section>
      <h4>(${code})合成实验课 - 2.0 学分</h4>
      <table><tr><th>选上否</th><th>教学班</th><th>教师/职称</th><th>上课时间</th><th>教学地点</th><th>操作</th></tr>
      <tr><td id="status">待筛选</td><td>${group}</td><td>模拟教师</td><td>周一</td><td>模拟教室</td>
        <td><button onclick="window.calls.applied++">退选</button></td></tr></table>
    </section></aside>`
    const observe = () => call({ op: 'observe' })
    for (const readOnly of [true, false]) {
      assert.deepEqual(await open(readOnly, '2031-2', '', true), { selection: null, bound: false })
      await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), selected)
      const { selection } = await observe()
      assert.equal(selection.identity, 'missing')
      assert.equal(selection.rows.length, 1)
      assert.equal(selection.rows[0].group, group)
      assert.equal(selection.rows[0].state, '待筛选')
      const summary = await call({ op: 'observe', force: true, counts: true })
      assert.deepEqual(summary.counts, readOnly
        ? { total: 1, headers: 1, matched: 1, panels: 1, aligned: 1, rejected: 0 }
        : undefined)
      assert.deepEqual(summary.selection, selection)
      assert.deepEqual(await observe(), { unchanged: true, bound: false })
      await page.evaluate(() => {
        const cell = document.querySelector('#status').nextElementSibling
        cell.setAttribute('aria-label', cell.textContent)
        cell.textContent = '(20…'
      })
      assert.deepEqual((await call({ op: 'observe', force: true })).selection, selection)
      await page.evaluate(() => { document.querySelector('#status').textContent = '未选上' })
      assert.equal((await observe()).selection.rows[0].state, '未选上')
      await setStudent('SYNTH0123')
      const verified = await observe()
      assert.equal(verified.selection.identity, 'verified')
      assert.doesNotMatch(JSON.stringify(verified), /SYNTH0123|accountHint|canApply|退选/)
      for (const op of ['connect', 'review', 'read', 'apply', 'receipt']) {
        assert.deepEqual(await call({ op }), { error: 'readonly' })
      }
      await setStudent('OTHER0123')
      assert.deepEqual(await observe(), { error: 'account' })
      await setStudent('SYNTH0123')
      assert.deepEqual(await observe(), { error: 'account' })
      assert.deepEqual(await calls(), { queried: [], applied: 0 })
    }
    await open(true, '2031-2', '', true)
    await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html +
      '<input type="hidden" name="xh" value="SYNTH1234"><input type="hidden" name="xh" value="SYNTH5678">'), selected)
    assert.deepEqual(await observe(), { error: 'conflict' })
    assert.deepEqual(await observe(), { error: 'account' })
    assert.deepEqual(await calls(), { queried: [], applied: 0 })

    // 在网页自己的脚本环境中注入，与扩展的隔离环境不同。
    await page.goto(url)
    await setStudent('')
    await page.evaluate(html => {
      window.originalCollections = { Map, Set }
      window.Map = function LegacyMap() { this.put = () => {} }
      window.Set = function LegacySet() { this.add = () => {} }
      document.body.insertAdjacentHTML('beforeend', '<svg role="row" width="60" height="60"></svg>' + html)
    }, selected)
    const reply = await page.evaluate(`(() => {
      const {from} = Array, {filter,findIndex} = Array.prototype, {startsWith} = String.prototype, {stringify} = JSON
      const unavailable = () => { throw new Error('页面替换了标准方法') }
      try {
        Array.from = Array.prototype.filter = Array.prototype.findIndex = String.prototype.startsWith = JSON.stringify = unavailable
        Object.defineProperty(window, 'session', {value: ${controller}
          ((chrome) => (${core}), ${JSON.stringify(origin)}, '2031-2', 'test', true, true)});
        return typeof window.session === 'function' ? window.session('test',{op:'observe', force:true}) : {error:'context'}
      } finally {
        Object.assign(window, window.originalCollections)
        Array.from = from
        Object.assign(Array.prototype, {filter,findIndex})
        String.prototype.startsWith = startsWith
        JSON.stringify = stringify
      }
    })()`)
    assert.equal(reply.selection.complete, true)
    assert.equal(reply.selection.rows[0].group, group)
    assert.equal(reply.selection.rows[0].taken, '57')
    assert.deepEqual(await calls(), { queried: [], applied: 0 })
  })

  await t.test('同步区分首次异常、等待学期、学期不符和绑定后身份丢失，不返回原文', async () => {
    const observe = () => call({ op: 'observe' })
    for (const readOnly of [true, false]) {
      assert.deepEqual(await open(readOnly, '2031-2', 'invalid value', true), { error: 'invalid' })
      assert.deepEqual(await open(readOnly, '2031-1', '', true), { error: 'term' })
      assert.deepEqual(await open(readOnly, '2031-2', '', true), { selection: null, bound: false })
      await page.evaluate(() => { document.querySelector('h5').textContent = '数据正在准备' })
      assert.deepEqual(await observe(), { waitingTerm: true, selection: null, bound: false })
      await setStudent('TEST7191')
      assert.deepEqual(await observe(), { unchanged: true, bound: true })
      await page.evaluate(() => { document.querySelector('h5').textContent = '2031-2032 学年 2 学期' })
      assert.deepEqual(await observe(), { selection: null, bound: true })
      await setStudent('')
      assert.deepEqual(await observe(), { error: 'account' })
      await setStudent('TEST7191')
      assert.deepEqual(await observe(), { error: 'account' })
      assert.deepEqual(await calls(), { queried: [], applied: 0 })
    }
  })

  await t.test('只读识别本学期、第 1 轮和班次数，不触碰查询或选课按钮', async () => {
    const info = await open(true)
    assert.deepEqual(info, { account: '尾号 0123', category: '模拟分类', firstRound: true, sections: 1, counted: 1 })
    await page.evaluate(() => { document.querySelector('.rsxx').textContent = '暂无数据' })
    assert.deepEqual(await call({ op: 'connect' }), { ...info, counted: 0 })
    await page.evaluate(() => document.querySelector('#nav_tab a').removeAttribute('onclick'))
    assert.deepEqual(await call({ op: 'connect' }), { error: 'category' })
    for (const op of ['review', 'read', 'apply', 'receipt']) {
      assert.deepEqual(await call({ op, serial: 1, code, group, groups: [group] }), { error: 'readonly' })
    }
    assert.deepEqual(await calls(), { queried: [], applied: 0 })
    assert.deepEqual(await open(true, '2031-1'), { error: 'term' })
    assert.deepEqual(await calls(), { queried: [], applied: 0 })
  })

  await t.test('同一页面等到唯一身份后可再核对，四位学号只显示最后两位，换号同尾也停止', async () => {
    const connect = () => call({ op: 'connect' })
    assert.deepEqual(await open(true, '2031-2', ''), { error: 'identity' })
    await setStudent('A023')
    await page.evaluate(() => {
      const extra = document.querySelector('[name=xh]').cloneNode()
      extra.value = 'B123'
      document.body.append(extra)
    })
    assert.deepEqual(await connect(), { error: 'identity' })
    await page.evaluate(() => document.querySelectorAll('[name=xh]')[1].remove())
    const result = await connect()
    assert.equal(result.account, '尾号 23')
    assert.equal(result.sections, 1)
    assert.doesNotMatch(JSON.stringify(result), /A023|B123/)
    await setStudent('B123')
    assert.deepEqual(await connect(), { error: 'account' })
    await setStudent('A023')
    assert.deepEqual(await connect(), { error: 'account' })
    assert.deepEqual(await calls(), { queried: [], applied: 0 })
  })

  await t.test('班号缺失、跨课号或跨学期时，不将其计为已识别班次', async () => {
    assert.equal((await open(true)).sections, 1)
    for (const invalid of ['07', group.replace(code, '00791'), group.replace('-2)', '-1)')]) {
      await page.evaluate(value => { document.querySelector('.jxbmc a').textContent = value }, invalid)
      assert.equal((await call({ op: 'connect' })).sections, 0, invalid)
    }
    assert.deepEqual(await calls(), { queried: [], applied: 0 })
  })

  await t.test('合成查询只返回完整班号，隐藏字段不参与课程、教师和人数匹配', async () => {
    assert.equal((await open(false)).firstRound, true)
    assert.ok((await call({ op: 'review', serial: 2, code, group, groups: [group] })).waiting)
    const handle = await page.waitForFunction(() => {
      const result = window.session('test', { op: 'read', serial: 2 })
      return result.waiting ? null : result
    }, undefined, { timeout: 11000 })
    const result = await handle.jsonValue()
    assert.equal(result.error, undefined)
    assert.equal(result.rows.length, 1)
    const [row] = result.rows
    assert.deepEqual([row.code, row.group, row.course, row.teacher, row.time, row.location],
      [code, group, '合成实验课', '模拟教师', '周二', '模拟教室'])
    assert.deepEqual([row.firstRound, row.taken, row.capacity, row.state, row.action],
      [true, '57', '40', '超容量仍可申请', 'enroll'])
    assert.doesNotMatch(JSON.stringify(result), /99999|隐藏|0\/99/)
    const request = { op: 'apply', id: row.id, code, group }
    assert.equal((await call({ ...request, group: '07' })).error, 'changed')
    assert.equal((await call({ ...request, code: '00791' })).error, 'changed')
    // 已核对后学校悄然换班。原令牌和原课号、班号都正确，仍须拦截。
    await page.evaluate(() => { document.querySelector('.jxbmc a').textContent = '(2031-2032-2)-00791-07' })
    assert.equal((await call(request)).ok, false)
    assert.deepEqual(await calls(), { queried: [code], applied: 0 })
  })
  assert.deepEqual(blocked, [])
})
