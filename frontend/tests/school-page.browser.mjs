// 在本机 Chrome 运行。所有页面均由内存路由提供，不连接学校或小站。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const parser = source('../../browser-extension/portal-parser.js')
const extract = source('../android/app/src/main/res/raw/school_schedule.js')
const exportPdf = source('../android/app/src/main/res/raw/school_pdf.js')
const grid = source('./fixtures/school-grid.html')
const list = source('./fixtures/school-list.html')
const grouped = source('./fixtures/school-grouped.html')
const origin = 'https://qa.invalid'
const personal = '/jwglxt/kbcx/xskbcx_cxXskbcxIndex.html'
const menu = '/jwglxt/xtgl/index_initMenu.html'
const frame = '<iframe src="' + personal + '"></iframe>'
const expression = '((globalThis,module)=>{\n' + parser + '\n' + extract +
  '\nreturn readSchoolSchedule(window,"' + origin + '",module.exports.parsePortalResponse)})({}, {exports:{}})'

test('user-initiated Android timetable reader with synthetic documents', async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  let html = grid
  let shell = frame
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (!['qa.invalid', 'other.invalid'].includes(url.host)) return route.abort()
    return route.fulfill({ contentType: 'text/html;charset=utf-8', body: url.pathname === menu ? shell : html })
  })

  async function read(body, path = personal, host = origin) {
    html = body
    await page.goto(host + path)
    return page.evaluate(expression)
  }

  await t.test('grid projects merged cells, two rooms, gaps and term without other fields', async () => {
    const actual = await read(grid)
    assert.equal(actual.term, '2026–2027 第一学期')
    assert.equal(actual.confirmScope, false)
    assert.deepEqual(actual.slots.map(s => [s.weekday, s.lesson_start, s.lesson_end, s.location]),
      [[0, 1, 2, '2-N130'], [4, 3, 4, '实验楼 A101'], [4, 3, 4, '实验楼 B202']])
    assert.equal(actual.slots[0].campus, '下沙校区')
    assert.equal(actual.slots[0].weeks.includes(9), false)
    assert.deepEqual(actual.slots[2].weeks, [2, 4, 6, 8, 10, 12, 14, 16])
    assert.ok(!JSON.stringify(actual).includes('教师'))
    assert.equal(await page.evaluate(() => typeof window.SchedulePortalParser), 'undefined')
  })
  await t.test('table with no week filter requires explicit confirmation', async () => {
    const actual = await read(list)
    assert.equal(actual.confirmScope, true)
    assert.deepEqual(actual.slots[0].weeks, [1, 3, 5, 7, 10, 12, 14, 16])
    assert.equal(actual.slots[0].weekday, 6)
    assert.ok(!JSON.stringify(actual).includes('教师'))
  })
  await t.test('labeled values, compact layout and custom table wrapper keep their own data', async () => {
    const labeled = grid
      .replace('<i class="glyphicon-time"></i><span class="font">', '<span title="上课时间">')
      .replace('<i class="glyphicon-map-marker"></i><span>', '<span title="上课地点">')
      .replace('<i title="校区"></i><span>', '<span title="校区">')
    const actual = await read(labeled)
    assert.ok(actual.slots)
    assert.equal(actual.slots[0].location, '2-N130')
    assert.equal(actual.slots[0].campus, '下沙校区')
    const wrapped = await read(labeled.replace('<table id="kbtable">', '<table><tr><td><table id="kbtable">') + '</td></tr></table>')
    assert.deepEqual(wrapped.slots, actual.slots)
  })
  await t.test('weekday groups, merged rows and labeled information share one list', async () => {
    const result = await read(grouped)
    assert.equal(result.term, '2026–2027 第一学期')
    assert.equal(result.confirmScope, true)
    assert.deepEqual(result.slots.map(s => [s.name, s.weekday, s.lesson_start, s.lesson_end, s.location]), [
      ['高等数学', 0, 1, 2, '2-N130'], ['线性代数', 0, 3, 4, '基础楼 205'],
      ['换教室实验', 4, 3, 4, '实验楼 A101'], ['换教室实验', 4, 3, 4, '实验楼 B202'],
    ])
    assert.equal(result.slots[0].campus, '下沙校区')
    assert.equal(result.slots[0].weeks.includes(9), false)
    assert.deepEqual(result.slots[1].weeks, result.slots[3].weeks)
    assert.deepEqual(result.slots[2].weeks, [1, 3, 5, 7, 9, 11, 13, 15])
    assert.deepEqual(result.slots[3].weeks, [2, 4, 6, 8, 10, 12, 14, 16])
    assert.doesNotMatch(JSON.stringify(result), /不应返回|教师|教学班|学分|样本/)
  })
  await t.test('narrow grid with explicit line breaks and text siblings of icons', async () => {
    const narrow = grid.replace(/星期([一二三四五六日])/g, '星<br>期<br>$1')
      .replace('<i class="glyphicon-time"></i><span class="font">(1-2节)1-8周,10-16周</span>',
        '<p><span data-original-title="节/周"></span>(第1,2节)1-8周,10-16周</p>')
      .replace('<i class="glyphicon-map-marker"></i><span>2-N130</span>',
        '<p><span class="glyphicon-map-marker"></span>2-N130<span data-original-title="教师"></span>保密</p>')
    assert.deepEqual(await read(narrow), await read(grid))
  })
  await t.test('two-column list and combined times do not require a separate period column', async () => {
    const two = '<table><tr><th>星期</th><th>课表</th></tr><tr><td>日</td><td>' +
      '<div class="timetable_con"><p class="title">合成课程</p><p>节/周：(10-11节)1-8周(单),10-16周(双)</p></div></td></tr></table>'
    const flat = '<table><tr><th>课<br>程名称</th><th>上课时间</th></tr><tr><td>合成课程</td>' +
      '<td>星期日 第10-11节 1-8周(单),10-16周(双)</td></tr></table>'
    const result = await read(two)
    assert.equal(result.slots[0].weekday, 6)
    assert.deepEqual(result.slots[0].weeks, [1, 3, 5, 7, 10, 12, 14, 16])
    assert.deepEqual(await read(flat), result)
  })
  await t.test('only the active tab can contribute courses and filter state', async () => {
    const inactive = '<section aria-hidden="true">' + grid.replace('全部周次', '第2周').replace('2026-2027', '2023-2024') + '</section>'
    const selected = await read(grouped)
    assert.ok(selected.slots)
    assert.deepEqual(await read(inactive + grouped), selected)
    assert.deepEqual(await read('<div style="opacity:0">' + grid + '</div>' + grouped), selected)
    assert.ok((await read(grid + grouped)).error)
  })
  await t.test('teacher and class badges cannot become part of course name, campus or room', async () => {
    const badges = grouped
      .replace('高等数学</span>★', '高等数学</span>★<span class="teacher">合成教师甲</span>')
      .replace('2-N130　教师：不应返回教师字段', '2-N130<span class="glyphicon" data-original-title="教师"></span>合成教师乙')
      .replace('实验楼 B202</p>', '实验楼 B202<span title="教学班名称"></span>合成教学班</p>')
    assert.deepEqual(await read(badges), await read(grouped))
    const mixed = grouped
      .replace('高等数学</span>★', '高等数学</span>★ 教师姓名：合成教师')
      .replace('2-N130　教师：', '2-N130　上课教师：')
    assert.deepEqual(await read(mixed), await read(grouped))
    const flat = list.replace('艺术楼 202', '艺术楼 202 教学班：合成班')
      .replace('下沙校区', '下沙校区 教师：合成教师')
    assert.deepEqual(await read(flat), await read(list))
  })
  await t.test('a separate time label works even if a heading is wrapped across lines', async () => {
    const separate = grouped.replace('<td>1-2</td>', '<td></td>')
      .replace('周次：1-8周', '节次：第1-2节　周次：1-8周')
      .replace('课表信息', '课表<br>信息')
    assert.deepEqual(await read(separate), await read(grouped))
  })
  await t.test('grouped cards identify the detail column and accept an explicit standalone lesson and week range', async () => {
    const cards = grouped.replace('课表信息', '课表详情')
      .replace('<span class="glyphicon glyphicon-time" data-original-title="节/周"></span>', '')
      .replace('节/周：(3-4节)1-15周(单周)　校区：', '(3-4节)1-15周(单周)</p><p>校区：')
    assert.deepEqual(await read(cards), await read(grouped))
    assert.deepEqual(await read(cards.replace('课表详情', '')), await read(grouped))
    const withTime = grouped.replace('周次：1-8周', '周次：(1-2节)1-8周')
    assert.deepEqual(await read(withTime), await read(grouped))
  })
  await t.test('an unrecognized second timetable or conflicting fields cannot silently drop a course', async () => {
    const extra = '<table><tr><td><div class="timetable_con"><p class="title">另一门课</p></div></td></tr></table>'
    for (const invalid of [
      grouped + extra, grouped.replace('上课地点：2-N130', '节次：3-4节　上课地点：2-N130'),
      grouped.replace('（3-4节）', '星期四（3-4节）'),
      grouped.replace('2-16周（双周）</p>', '2-16周（双周）</p><p>节/周：(7-8节)1-16周</p>'),
    ]) {
      assert.equal((await read(invalid)).error, 'partial')
    }
  })
  await t.test('never infer missing periods from credits, calendar weeks or unrelated labels', async () => {
    for (const invalid of [
      grouped.replace('<td>1-2</td>', '<td></td>'),
      grouped.replace('1-8周,10-16周', '未知'),
      grouped.replace('<td>周五</td>', '<td>未知</td>'),
      grouped.replace('（3-4节）', '（5-6节）'),
      grouped.replace('（3-4节）', '（3,5节）'),
      grouped.replace('<span>高等数学</span>★', ''),
    ]) {
      const result = await read(invalid)
      assert.ok(result.error)
      assert.equal(result.slots, undefined)
    }
  })
  await t.test('never use a partial filter even when the visible rows contain other weeks', async () => {
    const one = grid.replace('id="zc"', 'name="zhouci"').replace('全部周次', '第3周')
    assert.equal((await read(one)).error, 'week')
  })
  await t.test('one visible same-origin personal frame only', async () => {
    shell = frame + frame.replace('<iframe', '<iframe hidden')
    assert.equal((await read(grid, menu)).slots.length, 3)
    shell = frame + frame
    assert.equal((await read(grid, menu)).error, 'empty')
    shell = frame.replace('src="/', 'src="https://other.invalid/')
    assert.equal((await read(grid, menu)).error, 'empty')
  })
  await t.test('no login, other origin, grade, class timetable or hidden data', async () => {
    for (const path of ['/login', '/jwglxt/cjcx/grades.html', '/jwglxt/kbcx/bjkbcx_list.html']) {
      assert.equal((await read(grid, path)).error, 'empty')
    }
    assert.equal((await read(grid, personal, 'https://other.invalid')).error, 'empty')
    assert.equal((await read(grid + '<input type="password">')).error, 'empty')
    assert.equal((await read(grid.replace('<table', '<table hidden'))).error, 'empty')
  })
  await t.test('reject single week, missing values, inactive pages and incomplete lists', async () => {
    assert.equal((await read(grid.replace('全部周次', '第2周'))).error, 'week')
    assert.equal((await read(grid.replace('1-8周,10-16周', '每周'))).error, 'partial')
    assert.equal((await read(list.replace('3-4', '3,5'))).error, 'partial')
    assert.equal((await read(list.replace('2-16周(双周)', ''))).error, 'partial')
    assert.equal((await read(list + '<p aria-busy="true">加载中</p>')).error, 'partial')
    assert.equal((await read(list.replace('</table>', '</table><div class="pagination"><a class="next">下一页</a></div>'))).error, 'partial')
  })
})

test('school PDF export uses the current personal page only after confirmation', async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const pdfPath = '/jwglxt/kbcx/xskbcx_exportPdf.html'
  const key = '__zlPdf_' + 'a'.repeat(32)
  const file = Buffer.from('%PDF-1.5\n' + 'a'.repeat(110000) + '\n%%EOF')
  const link = '<a href="' + pdfPath + '?xnm=2026&amp;xqm=1">输出 PDF</a>'
  const term = '2026–2027 第一学期'
  const requests = []
  let html, reply
  await page.route('**/*', route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) {
      requests.push({ unexpected: true })
      return route.abort()
    }
    if ([personal, menu].includes(url.pathname)) {
      return route.fulfill({ contentType: 'text/html;charset=utf-8', body: url.pathname === menu ? frame : html })
    }
    requests.push({ path: url.pathname, method: req.method(), query: url.search, form: req.postData() })
    return route.fulfill(reply)
  })
  async function load(button = link, fixture = grouped, path = personal) {
    requests.length = 0
    reply = { contentType: 'application/pdf', body: file }
    html = fixture.replace('<button>表格</button>', button)
    await page.goto(origin + path)
    await page.evaluate(() => {
      const w = document.querySelector('iframe')?.contentWindow || window
      window.restored = [w.open, w.HTMLFormElement.prototype.submit]
    })
  }
  const run = request => page.evaluate('(() => {\n' + exportPdf + '\n' + extract +
    '\nreturn readSchoolSchedule(window,"' + origin + '",() => null, ctx => schoolPdf(window,ctx,' +
    JSON.stringify(request) + '))})()')
  const start = () => run({ term, key, confirmScope: true })
  async function receive() {
    const chunks = []
    for (let i = 0; i < 150; i++) {
      const result = await page.evaluate(k => window[k](), key)
      if (result.error) return result.error
      if (result.waiting) { await page.waitForTimeout(10); continue }
      const chunk = Buffer.from(result.chunk, 'base64')
      assert.ok(chunk.length <= 48 * 1024)
      chunks.push(chunk)
      if (chunks.reduce((n, c) => n + c.length, 0) === result.size) return Buffer.concat(chunks)
    }
    throw Error('PDF did not finish')
  }
  async function assertRestored() {
    assert.ok(await page.evaluate(k => {
      const w = document.querySelector('iframe')?.contentWindow || window
      return !(k in window) && w.open === restored[0] && w.HTMLFormElement.prototype.submit === restored[1]
    }, key))
  }
  await t.test('no requests on probe, direct link or synchronous popup makes one request', async () => {
    for (const button of [link, '<button onclick="window.open(\'' + pdfPath + '?xnm=2026&amp;xqm=1\')">输出PDF</button>']) {
      await load(button)
      assert.deepEqual(await run(null), { pdf: true, term, confirmScope: true })
      assert.deepEqual(requests, [])
      assert.deepEqual(await start(), { waiting: true })
      assert.deepEqual(await receive(), file)
      assert.deepEqual(requests, [{ path: pdfPath, method: 'GET', query: '?xnm=2026&xqm=1', form: null }])
      await assertRestored()
    }
  })
  await t.test('POST with the original term fields works inside a single visible personal iframe', async () => {
    for (const button of ['<button type="submit">输出PDF</button>',
      '<input type="button" onclick="this.form.submit()" value="输出 PDF">']) {
      await load('<form action="' + pdfPath + '" method="post"><input type="hidden" name="xnm" value="2026">' +
        '<input type="hidden" name="xqm" value="1">' + button + '</form>', grouped, menu)
      await start()
      assert.deepEqual(await receive(), file)
      assert.deepEqual(requests, [{ path: pdfPath, method: 'POST', query: '', form: 'xnm=2026&xqm=1' }])
      await assertRestored()
    }
  })
  await t.test('no export on stale selection, duplicate control, hidden control, password or filtered week', async () => {
    for (const button of [link + link, '<div hidden>' + link + '</div>', link + '<input type="password">']) {
      await load(button)
      assert.ok((await start()).error)
      assert.deepEqual(requests, [])
    }
    await load(link, grouped + '<select id="zc"><option>第3周</option></select>')
    assert.equal((await start()).error, 'week')
    await load(link)
    await page.evaluate(() => { document.getElementById('xqm').options[0].text = '2' })
    assert.equal((await start()).error, 'changed')
    assert.deepEqual(requests, [])
  })
  await t.test('unrelated targets and old term parameters never reach the network', async () => {
    for (const url of ['https://else.invalid' + pdfPath, '/login', '/jwglxt/kbcx/bjkbcx_exportPdf.html',
      pdfPath + '?xqm=2', pdfPath + '?xnm=2024', pdfPath + '?zc=3', 'https://user@qa.invalid' + pdfPath]) {
      await load('<a href="' + url + '">输出PDF</a>')
      await start()
      assert.ok(['export', 'changed'].includes(await receive()))
      assert.deepEqual(requests, [])
      await assertRestored()
    }
  })
  await t.test('reject HTML, forged MIME, oversized file, redirect and mid-download changes', async () => {
    for (const [response, error] of [
      [{ contentType: 'text/html', body: '<html>login</html>' }, 'invalid'],
      [{ contentType: 'application/pdf', body: '<html>login</html>' }, 'invalid'],
      [{ contentType: 'application/pdf', body: '%PDF-incomplete' }, 'invalid'],
      [{ contentType: 'application/octet-stream', body: Buffer.alloc(10 * 1024 * 1024 + 1) }, 'large'],
      [{ status: 302, headers: { location: 'https://else.invalid/' } }, 'export'],
    ]) {
      await load()
      reply = response
      await start()
      assert.equal(await receive(), error)
      assert.equal(requests.length, 1)
      await assertRestored()
    }
    await load()
    await start()
    await page.evaluate(() => { document.querySelector('#xnm').remove() })
    assert.equal(await receive(), 'changed')
    await assertRestored()
    await load()
    await start()
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<select id="zc"><option>第 3 周</option></select>')
    })
    assert.equal(await receive(), 'changed')
    await assertRestored()
    await load()
    await start()
    await page.evaluate(k => window[k](true), key)
    await assertRestored()
  })
  await t.test('a navigation handed back by Android must also match the page origin and selected term', async () => {
    for (const [target, expected] of [
      [origin + pdfPath, file], ['https://else.invalid' + pdfPath, 'export'], [origin + pdfPath + '?xqm=2', 'changed'],
    ]) {
      await load('<button type="button">输出PDF</button>')
      await start()
      await page.evaluate(([k, link]) => window[k](false, link), [key, target])
      assert.deepEqual(await receive(), expected)
      assert.equal(requests.length, expected === file ? 1 : 0)
      await assertRestored()
    }
  })
})
