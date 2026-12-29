// 从 frontend 运行 node --test tests/preselection.browser.mjs。仅使用内存构建、全新浏览器上下文和合成数据。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const origin = 'https://qa.invalid'
const base = '/api/v1/educlient/preselection'
const term = '2026-2'
const now = '2026-12-21T01:00:00Z'
const owner_id = 'test-member'
const notice = {
  term, title: '测试学期选课通知', url: 'https://jwc.zstu.edu.cn/test.htm', published_on: '2026-12-20',
  attachment: '测试教学班.xlsx', attachment_url: 'https://jwc.zstu.edu.cn/test.xlsx', manual: false,
  rounds: ['第一轮 12 月 25 日上午 9 时起'], warnings: [], course_count: 3, revision: 3, updated_at: now,
}
const later = { ...notice, term: '2027-1', title: '仅有通知', course_count: 0, url: '', attachment_url: '' }
function course(id, name, group, weeks) {
  const location = '测试教室 ' + group
  const campus = '测试校区'
  return {
    id, code: 'XX' + group, name, group, teacher: '测试教师', category: '专业课', credits: '2', campus, location,
    audience: '测试专业', time: weeks.length ? '周四第 1–2 节' : '时间待定', warning: weeks.length ? '' : '请核对授课时间',
    slots: weeks.length ? [{ name, weekday: 3, lesson_start: 1, lesson_end: 2, location, campus, weeks }] : [],
  }
}

let applicationAssets
async function application() {
  if (applicationAssets) return applicationAssets
  const { output } = await build({
    root: fileURLToPath(new URL('../', import.meta.url)), configFile: false, envFile: false, logLevel: 'error',
    plugins: [vue()], resolve: { alias: { '@': fileURLToPath(new URL('../src/', import.meta.url)) } },
    build: { write: false, minify: false },
  })
  applicationAssets = new Map(output.map(asset => ['/' + asset.fileName, asset.type === 'chunk' ? asset.code : asset.source]))
  return applicationAssets
}

function serveAsset(route, assets, path) {
  const key = ['/educlient', '/admin/schedule'].includes(path) ? '/index.html' : path
  const body = assets.get(key)
  if (!body) return route.abort()
  const contentType = key.endsWith('.js') ? 'application/javascript' : key.endsWith('.css') ? 'text/css' : 'text/html'
  return route.fulfill({ body: typeof body === 'string' ? body : Buffer.from(body), contentType })
}

test('成员直接预选、跨设备恢复、正式核对和目录变更', async t => {
  const assets = await application()
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' })
  context.setDefaultTimeout(6000)
  const errors = []
  const writes = []
  const consultations = []
  const schedules = []
  const sample = [
    { ...course('a', '测试数学', '01', [1, 2]), capacity: 45 },
    { ...course('b', '测试物理', '02', [2]), capacity: 0 },
    course('c', '测试实践', '03', []),
  ]
  let catalog = sample
  let role = 'member'
  let plan = { term, owner_id, revision: 0, course_ids: [], courses: [], updated_at: null }
  let rejectSave = false
  let unavailable = false
  let tokenOwner = owner_id

  await context.route('**/*', route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    const path = url.pathname
    const reply = data => route.fulfill({ json: { success: true, data } })
    if (path === '/api/v1/auth/refresh') return reply({ access_token: 'test.' + btoa(JSON.stringify({ sub: tokenOwner })) + '.test' })
    if (path === '/api/v1/auth/me') return reply({ id: owner_id, role, username: 'tester', display_name: '测试' })
    if (path === '/api/v1/schedule/mine') {
      schedules.push(req.method())
      const item = {
        id: 'mine', original_name: '我的春季课表', is_public: false, is_archived: false,
        slots: [{ ...sample[0].slots[0], name: '私有参照课', weeks: [1] }],
        timing: { term_start: '2027-03-01', periods: [['08:00', '08:45']] },
      }
      return reply({ items: [
        item, { ...item, id: 'public', original_name: '公开表', is_public: true },
        { ...item, id: 'archive', original_name: '已存档', is_archived: true },
        { ...item, id: 'foreign', original_name: '他人的课表', owner: { id: 'other' } },
      ] })
    }
    if (path === '/api/v1/admin/schedule/overview') return reply({ appointments_by_status: {} })
    if (path === '/api/v1/admin/schedule/audit') return reply({ items: [] })
    if (path === '/api/v1/admin/preselection/preview') {
      return reply({ notice: { ...later, course_count: sample.length, manual: true }, sample, base_revision: 0, digest: 'test' })
    }
    if (path.startsWith(base)) {
      if (path.startsWith(base + '/selection/') && req.method() === 'GET') {
        return reply({ owner_id, term: path.split('/').pop(), revision: 0, synced_at: null, selection: null })
      }
      consultations.push(path)
      if (unavailable) return route.fulfill({ status: 503, json: { detail: '通知加载失败' } })
      if (path === base + '/notices') return reply({
        items: [later, { ...notice, round: 2, phase: 'open', ends_at: '2026-12-23T17:00:00+08:00' }],
        active_term: term, as_of: now, sync_note: '', checked_at: now,
      })
      if (path === base + '/catalog/' + term) return reply({ notice, courses: catalog })
      if (path === base + '/catalog/' + later.term) return reply({ notice: later, courses: [] })
      if (path === base + '/plan/' + later.term) return reply({ ...plan, term: later.term, courses: [], course_ids: [] })
      if (path === base + '/plan/' + term) {
        if (req.method() === 'PUT') {
          const data = req.postDataJSON()
          writes.push(data)
          if (tokenOwner !== owner_id) return route.fulfill({ status: 401, json: { detail: '登录已过期' } })
          if (rejectSave) return route.fulfill({ status: 409, json: { detail: '其他设备已更新预选' } })
          const courses = data.course_ids.map(id => catalog.find(c => c.id === id))
          plan = { term, owner_id, revision: plan.revision + 1, course_ids: data.course_ids, courses, updated_at: now }
        }
        return reply(plan)
      }
      errors.push(path)
    }
    if (path.startsWith('/api/')) return reply({})
    return serveAsset(route, assets, path)
  })
  await context.addInitScript(() => {
    localStorage.setItem('auth_session', '1')
    window.schoolActions = []
    window.addEventListener('click', event => {
      const action = event.target.closest('[data-enrollment-action]')?.dataset.enrollmentAction
      if (action) window.schoolActions.push(action)
    }, true)
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  const panel = page.locator('#preselection')
  const row = name => panel.getByRole('listitem').filter({ hasText: name })
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const open = origin + '/educlient?system=zstu&plan=1'

  await t.test('按需加载、手机查找、冲突提示和分周预览', async () => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(origin + '/educlient?system=zstu')
    await button('选课通知与预排').waitFor()
    assert.deepEqual(consultations, [])
    await page.goto(open)
    await row('测试数学').waitFor()
    const center = page.getByRole('region', { name: '选课中心' })
    await center.getByText('通知 · 第 2 轮开放时段').waitFor()
    assert.equal(consultations.filter(path => path === base + '/notices').length, 1)
    assert.equal(consultations.includes(base + '/catalog/' + later.term), false)
    assert.equal(await center.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    await row('测试数学').getByText('表列容量 45 人 · 非实时余量').waitFor()
    await row('测试物理').getByText('表列容量 0 人 · 非实时余量').waitFor()
    assert.equal(await row('测试实践').getByText(/表列容量/).count(), 0)
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    await page.setViewportSize({ width: 320, height: 640 })
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    await page.setViewportSize({ width: 375, height: 812 })
    assert.equal(await panel.getByRole('link', { name: /原文/ }).getAttribute('href'), notice.url)
    await panel.getByText(notice.rounds[0]).waitFor()
    await panel.getByRole('searchbox').fill('xx01')
    assert.equal(await row('测试物理').count(), 0)
    await button('加入预选', row('测试数学')).click()
    await button('清除筛选').click()
    await row('测试物理').getByText(/时间冲突/).waitFor()
    await button('加入预选', row('测试物理')).click()
    await button('加入预选', row('测试实践')).click()
    await panel.getByText(/2 个教学班有时间冲突/).waitFor()
    await button('预选课表').click()
    const grid = panel.locator('.schedule-board')
    await grid.getByText('测试物理').first().waitFor()
    assert.ok(await grid.locator('.schedule-board__scroll').evaluate(el => el.scrollLeft > 0))
    await panel.getByRole('group', { name: '跳转到上课日' }).getByText('周四').click()
    await panel.getByLabel('选择查看周次').selectOption({ label: '第 1 周' })
    await grid.getByText('测试数学').first().waitFor()
    assert.equal(await grid.getByText('测试物理').count(), 0)
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    assert.deepEqual(writes, [])
    await button('保存预选').click()
    await panel.getByText(/已保存 ·/).waitFor()
    assert.deepEqual(writes, [{ owner_id, base_revision: 0, catalog_revision: 3, course_ids: ['a', 'b', 'c'] }])
  })

  await t.test('私有课表按需读取、本人与学期确认后叠加，点击空档只筛课不提交', async () => {
    assert.deepEqual(schedules, [])
    await button('叠加我的课表', panel).click()
    const apply = button('确认叠加', panel)
    await apply.waitFor()
    const chooser = panel.getByLabel('参照课表')
    assert.equal(await chooser.locator('option').count(), 2)
    assert.doesNotMatch(await chooser.innerText(), /公开表|已存档|他人的课表/)
    assert.equal(await apply.isDisabled(), true)
    await panel.getByRole('checkbox', { name: /教学周起点/ }).check()
    await apply.click()
    await panel.locator('[data-plan-style="reference"]').getByText('私有参照课').waitFor()
    await row('测试数学').getByText(/涉及原课表 · 私有参照课/).waitFor()
    assert.equal(await row('测试物理').getByText(/涉及原课表/).count(), 0)
    assert.deepEqual(schedules, ['GET'])
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    await button('关闭叠加').click()
    assert.equal(await panel.locator('[data-plan-style="reference"]').count(), 0)
    await button('周四第3节找课', panel).click()
    await panel.getByText(/空档找课/).waitFor()
    assert.equal(await row('测试数学').count(), 0)
    await button('返回预选课表').click()
    assert.equal(writes.length, 1)
    assert.deepEqual(await page.evaluate(() => window.schoolActions), [])
  })

  await t.test('保持学校登录仅凭用户点击，培养计划和成绩沿用本机线路，清理失败不继续', async t => {
    const app = await context.newPage()
    t.after(() => app.close())
    app.on('pageerror', e => errors.push(e.message))
    app.setDefaultTimeout(8000)
    await app.addInitScript(() => {
      window.CapacitorCustomPlatform = { name: 'android' }
      const empty = { remember: false, route: null, checkedAt: null }
      let state = { ...empty }
      window.academicCalls = []
      const header = (name, methods) => ({ name, methods: methods.map(name => ({ name, rtype: 'promise' })) })
      window.Capacitor = {
        PluginHeaders: [header('SchoolSession', ['status', 'setRemember', 'clear', 'connect']),
          header('SchoolAcademic', ['open'])],
        async nativePromise(plugin, method, data) {
          if (plugin === 'SchoolAcademic') { window.academicCalls.push(data); return { cancelled: true } }
          if (plugin !== 'SchoolSession') return {}
          if (method === 'setRemember') state.remember = data.remember
          if (method === 'clear') {
            if (window.fail) throw new Error('cleanup failed')
            state = { ...empty }
          }
          if (method === 'connect') state = { ...state, reached: true, route: data.route, checkedAt: Date.now() }
          return { ...state }
        },
      }
    })
    await app.setViewportSize({ width: 390, height: 844 })
    await app.goto(origin + '/educlient?system=zstu')
    const session = app.locator('#school-session')
    await session.locator('summary').click()
    const toggle = session.getByRole('switch')
    await toggle.evaluate(el => el.click())
    assert.equal(await toggle.getAttribute('aria-checked'), 'false')
    await toggle.click()
    await session.getByLabel('教务登录线路').selectOption('campus')
    await button('登录学校', session).click()
    await session.getByText('上次验证通过').waitFor()
    for (const width of [320, 390, 1280]) {
      await app.setViewportSize({ width, height: 840 })
      assert.equal(await session.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
    }
    await button('在学校查成绩', app).click()
    await button('从学校同步培养计划', app).click()
    await app.waitForFunction(() => window.academicCalls.length === 2)
    assert.deepEqual(await app.evaluate(() => window.academicCalls), ['grades', 'curriculum'].map(type => ({
      owner: owner_id, route: 'campus', type,
    })))
    await button('退出学校账号', session).click()
    await button('取消', session).click()
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    await app.evaluate(() => { window.fail = true })
    await button('退出学校账号', session).click()
    await button('确认断开', session).click()
    await session.getByRole('alert').waitFor()
    await button('在学校查成绩', app).click()
    assert.equal(await app.evaluate(() => window.academicCalls.length), 2)
    await app.evaluate(() => { window.fail = false })
    await toggle.click()
    await button('确认断开', session).click()
    await session.getByText('临时登录', { exact: true }).waitFor()
    assert.equal(await app.evaluate(() => localStorage.getItem('school-session.clear-pending')), null)
  })

  await t.test('安卓界面与模拟 Capacitor 的交互，限定目标班次、学期和账号', async t => {
    // 在独立页面模拟原生返回值。沿用上面的 qa.invalid 拦截，绝不打开真实教务页。
    const mobile = await context.newPage()
    t.after(() => mobile.close())
    mobile.on('pageerror', error => errors.push(error.message))
    await mobile.addInitScript(() => {
      window.CapacitorCustomPlatform = { name: 'android' }
      window.opened = []
      window.Capacitor = {
        PluginHeaders: [{ name: 'SchoolEnrollment', methods: ['open', 'close'].map(name => ({ name, rtype: 'promise' })) }],
        async nativePromise(plugin, method, data) {
          if (plugin !== 'SchoolEnrollment' || method !== 'open') return {}
          window.opened.push(data)
          const results = data.courses.map(({ code, group, checkOnly }) => {
            const focused = data.target?.code === code && data.target.group === group
            const pending = checkOnly || focused
            const row = {
              code, group, canApply: !pending, firstRound: true,
              state: pending ? '待筛选' : '超容量仍可申请', taken: '62', capacity: '50',
            }
            return { code, group, status: pending ? 'pending' : 'checked', row }
          })
          if (window.invalid === 'term') return { id: data.id, term: '1999-2', results }
          if (window.invalid === 'duplicate') return { id: data.id, term: data.term, results: [results[0], results[0]] }
          return { id: data.id, term: data.term, results }
        },
      }
    })
    await mobile.setViewportSize({ width: 390, height: 844 })
    await mobile.goto(open)
    const planner = mobile.locator('#preselection')
    const item = name => planner.getByRole('listitem').filter({ hasText: name })
    const check = button('连接学校核对', planner)
    const apply = button('核对并申请', item('测试数学'))
    await check.waitFor()
    assert.equal(await planner.locator('[data-review-run]').count(), 0)
    for (const width of [320, 390, 768]) {
      await mobile.setViewportSize({ width, height: 800 })
      assert.equal(await planner.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
      if (width <= 390) {
        const bar = await mobile.getByRole('navigation', { name: '底部主导航' }).boundingBox()
        const action = await button('待选清单', planner).boundingBox()
        assert.ok(bar && action && action.y + action.height <= bar.y, '待选清单入口不应被安卓底栏挡住')
      }
    }
    await mobile.setViewportSize({ width: 390, height: 844 })
    await check.evaluate(el => el.click())
    assert.deepEqual(await mobile.evaluate(() => window.opened), [])
    await check.click()
    await item('测试数学').getByText(/62 人申请/).waitFor()
    await apply.click()
    await item('测试数学').getByText(/已申请 · 待筛选/).waitFor()
    assert.equal(await apply.count(), 0)
    await planner.getByLabel('选课线路').selectOption('campus')
    await check.click()
    await planner.getByText(/已返回待选清单/).waitFor()
    const calls = await mobile.evaluate(() => window.opened)
    assert.deepEqual(calls.map(c => c.term), [term, term, term])
    assert.ok(calls.every(c => c.owner === owner_id))
    assert.deepEqual(calls.map(c => c.route), ['webvpn', 'webvpn', 'campus'])
    assert.deepEqual(calls.map(c => c.target), [undefined, { code: 'XX01', group: '01' }, undefined])
    assert.equal(calls[2].courses[0].checkOnly, true)
    assert.equal(calls[2].courses[1].checkOnly, false)
    assert.deepEqual(Object.keys(calls[0].courses[0]).sort(), ['campus', 'checkOnly', 'code', 'group', 'location', 'name', 'teacher', 'time'])
    await button('移除', item('测试实践')).click()
    assert.ok(await check.isDisabled())
    assert.ok(await button('核对并申请', item('测试物理')).isDisabled())
    for (const invalid of ['term', 'duplicate']) {
      await mobile.reload()
      await mobile.evaluate(value => { window.invalid = value }, invalid)
      await check.click()
      await planner.getByText(/未取得有效结果/).waitFor()
      assert.equal(await planner.getByText(/已申请 · 待筛选/).count(), 0)
      assert.equal(await button('核对并申请', planner).count(), 0)
      await item('测试数学').getByText(/结果待核对/).waitFor()
    }
    const previous = plan
    try {
      plan = { ...plan, owner_id: 'other-account' }
      await mobile.reload()
      await planner.getByText(/账号或学期已变化/).waitFor()
      assert.equal(await check.count(), 0)
      assert.deepEqual(await mobile.evaluate(() => window.opened), [])
    } finally { plan = previous }
    assert.equal(writes.length, 1)
  })

  await t.test('安卓授权上传在退出前后完成，均跟随其他设备的更新和删除，未授权预览保持本地', async t => {
    const mobile = await context.newPage()
    t.after(() => mobile.close())
    mobile.on('pageerror', error => errors.push(error.message))
    await mobile.setViewportSize({ width: 360, height: 800 })
    const row = { code: '00101', group: '(2026-2027-2)-00101-02', state: '待筛选', course: '模拟课程',
      teacher: '测试教师', time: '周三第 1–2 节', location: '教室 A', credits: '2', capacity: '50', taken: '62' }
    const a = { term, firstRound: true, identity: 'missing', complete: true, rows: [row] }
    const b = { ...a, rows: [{ ...row, state: '已选', location: '教室 B' }] }
    let cloud = { term, owner_id, revision: 0, selection: null, synced_at: null }
    const replace = selection => { cloud = { ...cloud, revision: cloud.revision + 1, selection, synced_at: selection ? now : null } }
    const puts = []
    let gate
    await mobile.route(origin + base + '/selection/' + term + '*', async route => {
      const req = route.request()
      if (req.method() === 'PUT') {
        const data = req.postDataJSON()
        puts.push(data)
        await gate
        // 服务端与安卓返回的字段顺序不同，内容相同不应重复上传。
        replace({ ...data.selection, rows: data.selection.rows.map(r => Object.fromEntries(Object.entries(r).reverse())) })
      } else if (req.method() !== 'GET') errors.push(req.method())
      return route.fulfill({ json: { success: true, data: cloud } })
    })
    await mobile.addInitScript(selection => {
      window.CapacitorCustomPlatform = { name: 'android' }
      let notify
      window.Capacitor = {
        PluginHeaders: [{ name: 'SchoolEnrollment', methods: ['open', 'close', 'addListener', 'removeListener']
          .map(name => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })) }],
        nativeCallback(plugin, method, options, callback) {
          if (plugin === 'SchoolEnrollment' && method === 'addListener' && options.eventName === 'selectionChanged') notify = callback
          return 'mock'
        },
        async nativePromise(plugin, method, data) {
          if (plugin !== 'SchoolEnrollment' || method !== 'open') return {}
          if (!data.syncOnly || data.courses.length) throw new Error('只允许读取已选记录')
          return new Promise(resolve => {
            window.exitSchool = () => resolve({ id: data.id, term: data.term, selection })
            notify({ id: data.id, selection })
          })
        },
      }
    }, a)
    await mobile.goto(open)
    const records = mobile.getByRole('region', { name: '学校选课记录' })
    const consent = records.getByRole('checkbox', { name: /确认学校账号是本人/ })
    const start = button('核验并同步', records)
    const pending = records.getByText('待筛选 1', { exact: true })
    const selected = records.getByText('已选 1', { exact: true })
    for (const exitFirst of [false, true]) {
      const revision = cloud.revision
      let release
      gate = exitFirst ? new Promise(resolve => { release = resolve }) : undefined
      await consent.check()
      await start.click()
      await pending.waitFor()
      if (exitFirst) {
        await records.getByText('正在更新账号记录…').waitFor()
        await mobile.evaluate(() => window.exitSchool())
        await records.getByText(/已返回小站/).waitFor()
        release()
      } else {
        await records.getByText(/云端保存于/).waitFor()
        await mobile.evaluate(() => window.exitSchool())
      }
      await records.getByText(/来自小站账号/).waitFor()
      assert.deepEqual(puts.splice(0), [{ owner_id, base_revision: revision, confirmed: true, selection: a }])
      replace(b)
      await selected.waitFor()
      assert.equal(await pending.count(), 0)
      replace(null)
      await selected.waitFor({ state: 'detached' })
      assert.equal(await records.getByText(/学校明细/).count(), 0)
    }
    assert.equal(await consent.isChecked(), false)
    await start.click()
    await pending.waitFor()
    await mobile.evaluate(() => window.exitSchool())
    await records.getByText(/已返回小站/).waitFor()
    replace(b)
    await records.getByText(/云端保存于/).waitFor()
    assert.ok(await pending.isVisible())
    await button('清除记录', records).click()
    await selected.waitFor()
    assert.deepEqual(puts, [])
  })

  await t.test('换班只替换同一课号的预选，不自动保存、选课或退选', async () => {
    const previous = catalog
    const replacement = { ...course('d', '测试数学', '04', [3]), code: 'XX01', teacher: '测试替代班' }
    try {
      catalog = [...sample, replacement]
      await page.goto(open)
      await button('换班', row('测试数学')).click()
      assert.equal(await row('测试物理').count(), 0)
      await button('替换预选', row('测试替代班')).click()
      await button('取消').click()
      await button('替换预选', row('测试替代班')).click()
      await button('确定').click()
      await panel.getByText('修改未保存').waitFor()
      await panel.getByText('已预选 3 个教学班').waitFor()
      await row('测试替代班').getByText(/XX01 · 04/).waitFor()
      assert.equal(writes.length, 1)
      assert.deepEqual(await page.evaluate(() => window.schoolActions), [])
    } finally { catalog = previous }
  })

  await t.test('重新打开直接恢复清单，带入只预填，换课程撤销旧确认', async () => {
    await page.setViewportSize({ width: 1280, height: 860 })
    await page.goto(origin + '/educlient?system=zstu')
    await button('查看我的预选清单').click()
    await row('测试物理').getByText('表列容量 0 人 · 非实时余量').waitFor()
    await button('带入选课查询', row('测试数学')).click()
    const enrollment = page.locator('[data-enrollment-id]')
    await enrollment.getByText(/预选参考/).waitFor()
    await enrollment.getByText('XX01', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.schoolActions), [])
    const extension = (event, view) => enrollment.evaluate((el, message) => {
      window.postMessage({ source: 'furzl-enrollment-extension', id: el.dataset.enrollmentId, ...message }, location.origin)
    }, { event, view, apply: event === 'ready', review: event === 'ready' })
    await extension('ready')
    await button('连接学校选课').click()
    const schoolRow = { ...catalog[0], course: catalog[0].name, id: 'school-1', action: 'enroll', state: '可选', canApply: true, capacity: '50', places: '7' }
    await extension('view', { state: 'open', term, notice: '', search: 'search', categories: [], rows: [schoolRow] })
    await enrollment.getByText(/课号与教学班相同/).waitFor()
    await enrollment.getByText('剩余 7').waitFor()
    assert.equal(await enrollment.getByText(/表列容量/).count(), 0)
    await button('选择教学班').click()
    await button('确认选这个教学班').waitFor()
    await button('返回预选清单').click()
    await button('带入选课查询', row('测试物理')).click()
    assert.equal(await enrollment.locator('input[data-school-search]').inputValue(), 'XX02')
    assert.equal(await button('确认选这个教学班').count(), 0)
    assert.deepEqual(await page.evaluate(() => window.schoolActions), ['open'])
    assert.equal(writes.length, 1)
  })

  await t.test('选课列表按课号计数，末页只在增量返回后提示，筛选不请求学校', async t => {
    const client = await context.newPage()
    t.after(() => client.close())
    client.on('pageerror', error => errors.push(error.message))
    await client.goto(origin + '/educlient?system=zstu')
    const center = client.getByRole('region', { name: '选课中心' })
    const notify = (event, view) => center.evaluate((el, message) => {
      window.postMessage({ source: 'furzl-enrollment-extension', id: el.dataset.enrollmentId, ...message }, location.origin)
    }, { event, view, center: true, apply: true })
    await notify('ready')
    await button('连接学校选课', center).click()
    const a = { ...sample[0], course: sample[0].name, id: 'a', action: 'enroll', state: '可选', taken: '5', capacity: '30' }
    const view = { state: 'open', term, notice: '', search: 'field', categories: [], pages: [],
      rows: [a, { ...a, id: 'b', group: '02', teacher: '另一位老师' }] }
    await notify('view', { ...view, pages: [{ id: 'pg1', name: '点此查看更多' }] })
    await center.getByText('已加载 1 门课程', { exact: true }).waitFor()
    await button('点此查看更多', center).click()
    await notify('view', view)
    await button('点此查看更多', center).waitFor({ state: 'detached' })
    assert.equal(await center.getByText(/已加载全部/).count(), 0)
    const other = { ...a, code: 'AB103', id: 'c', course: '跨学科课程与公共文化研究', action: 'expand', group: '' }
    await notify('view', { ...view, rows: [...view.rows, other] })
    await center.getByText('已加载全部 2 门课程').waitFor()
    for (const width of [320, 390, 768, 1280]) {
      await client.setViewportSize({ width, height: 820 })
      assert.equal(await center.evaluate(el => [el, el.querySelector('table')].every(n => n.scrollWidth <= n.clientWidth + 1)), true)
    }
    assert.equal(await center.evaluate(el => el.getAnimations({ subtree: true }).length), 0)
    await button('选择教学班', center).first().click()
    await button('确认选这个教学班', center).waitFor()
    const filter = center.getByLabel('筛选当前列表')
    await filter.fill('另一位老师')
    assert.equal(await center.getByRole('row').count(), 2)
    await filter.fill('不存在的课号')
    await button('清空筛选', center).click()
    assert.equal(await button('确认选这个教学班', center).count(), 0)
    assert.deepEqual(await client.evaluate(() => window.schoolActions), ['open', 'page'])
  })

  await t.test('刷新失败保留快照，失效教学班不可带入，并发保存失败保留草稿', async () => {
    unavailable = true
    await button('刷新通知与预选').click()
    await panel.getByText(/通知加载失败/).waitFor()
    assert.equal(await button('带入选课查询', row('测试数学')).isDisabled(), true)
    unavailable = false
    catalog = catalog.slice(1)
    notice.revision++
    await button('重新加载').click()
    await button('重新挑选', row('测试数学')).waitFor()
    assert.equal(await button('带入选课查询', row('测试数学')).count(), 0)
    await button('移除', row('测试数学')).click()
    rejectSave = true
    await button('保存预选').click()
    await panel.getByText(/其他设备已更新预选/).waitFor()
    await panel.getByText('已预选 2 个教学班').waitFor()
    assert.deepEqual(writes.at(-1), { owner_id, base_revision: 1, catalog_revision: 4, course_ids: ['b', 'c'] })
    await panel.getByLabel('预选学期').selectOption(later.term)
    await button('取消').click()
    await panel.getByText('已预选 2 个教学班').waitFor()
    await panel.getByLabel('预选学期').selectOption(later.term)
    await button('确定').click()
    await panel.getByText('课程目录待更新。', { exact: true }).waitFor()
    await panel.getByText('登录教务平台查看原文和附件。', { exact: true }).waitFor()
    assert.equal(await panel.getByRole('link').count(), 0)
    assert.equal(await row('测试物理').count(), 0)
    assert.deepEqual(await page.evaluate(() => window.schoolActions), ['open'])
  })
  await t.test('登录刷新切换了账号时，不向新账号重放旧的保存请求', async () => {
    rejectSave = false
    await panel.getByLabel('预选学期').selectOption(term)
    await button('移除', row('测试数学')).click()
    const before = writes.length
    tokenOwner = 'different-account'
    await button('保存预选').click()
    await panel.getByText(/小站登录账号已变化，请刷新后重新打开预选/).waitFor()
    assert.equal(writes.length, before + 1)
    assert.equal(await button('带入选课查询', row('测试物理')).isDisabled(), true)
  })
  await t.test('管理端可补录无公开链接的通知，样例中区分零容量和未提供容量', async () => {
    tokenOwner = owner_id
    role = 'admin'
    await page.goto(origin + '/admin/schedule')
    const admin = page.locator('[aria-labelledby="selection-heading"]')
    await admin.getByText(/专用 WebVPN 会话/).waitFor()
    await button('补录该学期', admin.getByRole('listitem').filter({ hasText: later.title })).click()
    assert.equal(await admin.locator('input[type="url"]').inputValue(), '')
    await admin.locator('input[type="file"]').setInputFiles({
      name: '测试教学班.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from('mock-preview-only'),
    })
    await button('预览课程目录', admin).click()
    await admin.getByText('表列容量 45 人 · 非实时余量').waitFor()
    await admin.getByText('表列容量 0 人 · 非实时余量').waitFor()
    assert.equal(await admin.getByText(/表列容量/).count(), 2)
  })
  assert.deepEqual(errors, [])
})

test('移动端将扩展同步的培养计划与本学期目录核对，只在本人点击后加入本地预选', async t => {
  const assets = await application()
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({
    serviceWorkers: 'block', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true,
    reducedMotion: 'reduce',
  })
  context.setDefaultTimeout(6000)
  const school = {
    title: '模拟个人培养计划', start_year: 2024, targets: { major: 2 }, notes: [], warnings: [],
    school_requirements: [{ scope: 'major', nature: 'elective', target: 2, earned: 0, remaining: 2 }],
    courses: [
      { code: 'XX01', name: '模拟已修', term: 3, official_status: 'complete' },
      { code: 'XX02', name: '模拟在修', term: 5, official_status: 'review', in_progress: true },
      { code: 'XX03', name: '模拟未来课程', term: 7 },
      { code: 'XX04', name: '模拟本期未开课' },
      { code: 'XX06', name: '模拟算法设计' },
      { code: 'XX07', name: '模拟设计专题', nature: 'elective' },
    ].map(row => ({
      scope: 'major', nature: 'required', term: 6, module: '模拟专业', credits: 2, official_status: 'missing', ...row,
    })),
  }
  // 已预选课占周四 1–2 节。把冲突的 A 班放在前面，检验是否优先推荐周五的 B 班。
  const seed = course('seed', '模拟已预选', '09', [1, 2])
  const section = (row, group, weekday) => {
    const item = course(row.code + group, row.name, group, [1, 2])
    return { ...item, code: row.code, time: ['周一', '周二', '周三', '周四', '周五'][weekday] + '第 1–2 节',
      slots: [{ ...item.slots[0], weekday }] }
  }
  const courses = [seed, ...school.courses.flatMap(row => {
    if (row.code === 'XX04') return []
    if (row.code === 'XX06') return [section(row, 'A班', 3), section(row, 'B班', 4)]
    return [section(row, '01班', row.code === 'XX07' ? 2 : 0)]
  })]
  const current = { ...notice, course_count: courses.length }
  const plan = { term, owner_id, revision: 1, course_ids: [seed.id], courses: [seed], updated_at: now }
  const unexpected = []
  await context.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) {
      if (url.hostname.endsWith('zstu.edu.cn')) unexpected.push('school')
      return route.abort()
    }
    const path = url.pathname
    const reply = data => route.fulfill({ json: { success: true, data } })
    if (path === '/api/v1/auth/refresh') return reply({ access_token: 'test.' + btoa(JSON.stringify({ sub: owner_id })) + '.test' })
    if (path === '/api/v1/auth/me') return reply({ id: owner_id, role: 'member', username: 'tester', display_name: '测试' })
    if (path.startsWith('/api/') && request.method() !== 'GET') unexpected.push(request.method() + ' ' + path)
    if (path === base + '/notices') return reply({ items: [current], sync_note: '', checked_at: now })
    if (path === base + '/selection/' + term) return reply({ owner_id, term, revision: 0, synced_at: null, selection: null })
    if (path === base + '/catalog/' + term) return reply({ notice: current, courses })
    if (path === base + '/plan/' + term) return reply(plan)
    if (path.startsWith('/api/')) return reply({})
    return serveAsset(route, assets, path)
  })
  await context.addInitScript(() => {
    localStorage.setItem('auth_session', '1')
    window.schoolActions = []
    window.addEventListener('click', event => {
      const target = event.target.closest('[data-plan-sync], [data-enrollment-action]')
      if (target) window.schoolActions.push(target.hasAttribute('data-plan-sync') ? 'sync' : target.dataset.enrollmentAction)
    }, true)
  })
  const page = await context.newPage()
  page.on('pageerror', error => unexpected.push(error.message))
  await page.goto(origin + '/educlient?system=zstu&plan=1')
  const panel = page.locator('#preselection')
  const curriculum = page.locator('#curriculum')
  const suggestions = panel.locator('[aria-labelledby="course-suggestions-heading"]')
  const card = name => suggestions.locator('li').filter({ hasText: name })
  const button = (name, scope = panel) => scope.getByRole('button', { name, exact: true })
  const extension = (event, plan) => curriculum.evaluate((el, payload) => {
    window.postMessage({ source: 'furzl-curriculum-extension', id: el.dataset.planId, ...payload }, location.origin)
  }, { event, plan })

  await button('培养计划推荐').click()
  await button('去同步培养计划').click()
  await extension('ready')
  await curriculum.locator('[data-plan-sync]').click()
  await extension('result', school)
  await button('查看预选推荐', curriculum).click()
  await card('模拟算法设计').first().waitFor()
  await card('模拟设计专题').first().waitFor()
  assert.match(await card('模拟算法设计').first().innerText(), /必修|未修/)
  assert.match(await card('模拟设计专题').first().innerText(), /选修|学分缺口/)
  assert.doesNotMatch(await suggestions.innerText(), /模拟已修|模拟在修|模拟未来课程|模拟本期未开课/)
  assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true)
  await panel.getByText('已预选 1 个教学班').waitFor()
  const semester = suggestions.getByLabel('对应的培养计划学期')
  assert.equal(await semester.inputValue(), '6')
  await semester.selectOption('5')
  assert.equal(await card('模拟算法设计').count(), 0)
  await button('预选课表').click()
  await button('培养计划推荐').click()
  assert.equal(await semester.inputValue(), '5')
  await semester.selectOption('6')
  await button('加入预选', card('模拟算法设计').first()).click()
  await panel.getByText('已预选 2 个教学班').waitFor()
  await panel.getByText('修改未保存').waitFor()
  await card('模拟设计专题').first().waitFor()
  assert.equal(await card('模拟算法设计').count(), 0)
  await button('预选课表').click()
  const selected = panel.getByRole('list', { name: '教学班列表' }).locator('li').filter({ hasText: '模拟算法设计' })
  await selected.waitFor()
  assert.match(await selected.innerText(), /B班/)
  assert.doesNotMatch(await selected.innerText(), /时间冲突/)
  await button('培养计划推荐').click()
  await card('模拟设计专题').first().waitFor()
  const nav = page.getByRole('navigation', { name: '课表与教务' })
  await button('学业', nav).click()
  await button('清除本机计划', curriculum).click()
  await button('选课', nav).click()
  await button('去同步培养计划').waitFor()
  assert.equal(await card('模拟设计专题').count(), 0)
  await panel.getByText('已预选 2 个教学班').waitFor()
  assert.deepEqual(await page.evaluate(() => window.schoolActions), ['sync'])
  assert.deepEqual(unexpected, [])
})
