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
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' })
  context.setDefaultTimeout(6000)
  const errors = []
  const writes = []
  const consultations = []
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
    if (path === '/api/v1/admin/schedule/overview') return reply({ appointments_by_status: {} })
    if (path === '/api/v1/admin/schedule/audit') return reply({ items: [] })
    if (path === '/api/v1/admin/preselection/preview') {
      return reply({ notice: { ...later, course_count: sample.length, manual: true }, sample, base_revision: 0, digest: 'test' })
    }
    if (path.startsWith(base)) {
      consultations.push(path)
      if (unavailable) return route.fulfill({ status: 503, json: { detail: '通知加载失败' } })
      if (path === base + '/notices') return reply({ items: [notice, later], sync_note: '', checked_at: now })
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
    }, { event, view })
    await extension('ready')
    await button('连接学校选课').click()
    const schoolRow = { ...catalog[0], course: catalog[0].name, id: 'school-1', action: 'enroll', capacity: '50', places: '7' }
    await extension('view', { state: 'open', notice: '', search: 'search', categories: [], rows: [schoolRow] })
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
    await panel.getByText(/课程目录待补充/).waitFor()
    await panel.getByText(/请登录教务平台/).waitFor()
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
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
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
  await button('清除本机计划', curriculum).click()
  await button('去同步培养计划').waitFor()
  assert.equal(await card('模拟设计专题').count(), 0)
  await panel.getByText('已预选 2 个教学班').waitFor()
  assert.deepEqual(await page.evaluate(() => window.schoolActions), ['sync'])
  assert.deepEqual(unexpected, [])
})
