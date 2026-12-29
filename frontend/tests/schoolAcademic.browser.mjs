import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const reader = source('../../browser-extension/curriculum-pdf.js')
const current = source('../android/app/src/main/res/raw/school_curriculum.js')
const origin = 'https://study.invalid'
const path = '/jwglxt/jxzxjhgl/jxzxjhxxwh_'
const url = origin + path + 'cxJxzxjhxxwhIndex.html?gnmkdm=N153505&layout=default'
const link = origin + path + 'cxDyJxzxjhxx.html?jxzxjhxx_id=Fixture'
const key = '__zlPdf_' + 'a'.repeat(32)
const script = `((globalThis) => {
${reader}
${current}
return readSchoolCurriculum(window, "${origin}", {key:"${key}"}, globalThis.furzlReadCurriculumPdf)
})({})`
const fixture = `<!doctype html><meta charset="utf-8">
  <a role="tab" href="#panel">执行计划预览</a>
  <table id="tabGrid"><tr id="Fixture" class="jqgrow" aria-selected="true"><td>模拟专业</td></tr></table>
  <div id="panel"><iframe srcdoc="模拟文件" src="${link}"></iframe></div>`

test('安卓执行计划只读取唯一、同源且与选择一致的预览，按原生窗口协议分块返回', async t => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const page = await context.newPage()
  const requests = []
  let bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(52 * 1024, 42)])
  await context.route('**/*', route => {
    const req = route.request()
    if (req.url() === url && req.resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body: fixture })
    requests.push([req.method(), req.resourceType(), req.url()])
    if (req.url() === link && req.resourceType() === 'fetch') {
      return route.fulfill({ contentType: 'application/pdf', body: bytes })
    }
    return route.abort()
  })
  await page.goto(url)
  for (const bad of [link.replace(origin, 'https://other.invalid'), link + '&jxzxjhxx_id=Fixture',
    link.replace('Fixture', 'Other'), link.replace('cxDyJxzxjhxx', 'wrong')]) {
    await page.locator('iframe').evaluate((frame, next) => { frame.src = next }, bad)
    assert.equal((await page.evaluate(script)).error, 'invalid')
  }
  await page.locator('iframe').evaluate((frame, next) => { frame.src = next; frame.after(frame.cloneNode()) }, link)
  assert.equal((await page.evaluate(script)).error, 'invalid')
  assert.deepEqual(requests, [])
  await page.locator('iframe').last().evaluate(frame => frame.remove())
  const next = () => page.evaluate(async key => {
    for (let i = 0; i < 100; i++) {
      const data = window[key](false)
      if (!data.waiting) return data
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw Error('读取超时')
  }, key)
  assert.equal((await page.evaluate(script)).waiting, true)
  const first = await next()
  assert.equal(first.size, bytes.length)
  assert.equal(first.chunk.length, 64 * 1024)
  const second = await next()
  assert.equal(first.chunk + second.chunk, bytes.toString('base64'))
  await page.evaluate(key => window[key](true), key)
  assert.deepEqual(requests, [['GET', 'fetch', link]])
  bytes = Buffer.from('<html>学校登录</html>')
  await page.evaluate(script)
  assert.equal((await next()).error, 'invalid')
  await page.evaluate(key => window[key](true), key)
  await page.evaluate(script)
  await page.locator('iframe').evaluate(frame => frame.remove())
  assert.equal((await next()).error, 'changed')
  assert.equal(await page.evaluate(key => key in window, key), false)
})
