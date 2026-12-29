// 只访问拦截的合成页面，不连接学校，不使用当前浏览器配置。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const source = readFileSync(path.join(__dirname, '..', 'enrollment-core.js'), 'utf8');
const url = 'https://live.invalid/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html';
const term = '2031-2';
const group = '(2031-2032-2)-00101-02';
const columns = '<tr><th>志愿</th><th>排序</th><th>选上否</th><th>教学班</th><th>教师/职称</th>' +
  '<th>上课时间</th><th>教学地点</th><th>自选否</th><th>操作</th></tr>';

function section(code, state, split) {
  const tr = `<tr><td hidden>隐藏班号</td><td>1</td><td>调整</td><td class="state">${state}</td>
    <td style="display:none">隐藏教师</td><td class="group">(2031-2032-2)-${code}-02</td>
    <td>模拟教师(讲师)</td><td>周五第 3-4 节 1-8 周</td><td>模拟楼</td><td>是</td><td><button>退选</button></td></tr>`;
  return `<section class="record"><div>(${code})模拟课(甲) - 2.00 学分</div><table><thead>${columns}</thead>
    ${split ? '</table><ul><li><div><table>' : ''}<tbody>${tr}</tbody></table>${split ? '</div></li></ul>' : ''}</section>`;
}

const html = `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><body>
  <h5>2031-2032 学年 2 学期 第1轮（选课时间：2031-12-01）</h5>
  <div id="contentBox"><div class="tjxk_list"><div class="panel">
    <div class="kc_head"><h3 class="panel-title"><span class="kcmc">(00101)<a>模拟课(甲)</a></span></h3></div>
    <table><tr><th>教学班</th><th>已选/容量</th><th>操作</th></tr>
      <tr class="body_tr"><td class="jxbmc">${group}</td><td class="rsxx">61/50</td><td class="an"><button>选课</button></td></tr>
      <tr class="body_tr"><td class="jxbmc">(2031-2032-2)-00101-03</td><td class="rsxx">20/50</td><td class="an"><button>退选</button></td></tr>
    </table></div></div></div>
  <div id="summary">选课信息 <span>已选</span> <b>2</b></div>
  <main style="height: 20px;overflow:auto">${section('00101', '待筛选', true)}${section('00202', '已选', false)}</main>
</body></html>`;

test('实时只读核验仅同步本人记录，保持第一轮语义，不点击页面按钮', async t => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 850 } });
  const requests = [];
  await context.route('**/*', route => {
    if (route.request().url() === url) return route.fulfill({ contentType: 'text/html', body: html });
    requests.push(route.request().resourceType());
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(`window.adapter = ${source}`);
  await page.evaluate(() => {
    window.clicks = 0;
    document.addEventListener('click', () => window.clicks++);
    window.updates = [];
    window.adapter.start({ canSubmit: false, onChange: view => window.updates.push(view.selection) });
  });
  const read = () => page.evaluate(() => window.adapter.selectionSnapshot());
  const first = await read();
  assert.deepEqual(first, {
    term, firstRound: true, identity: 'missing', complete: true,
    rows: ['00101', '00202'].map((code, i) => ({
      code, group: group.replace('00101', code), course: '模拟课(甲)', credits: '2.00', state: '待筛选',
      teacher: '模拟教师(讲师)', time: '周五第 3-4 节 1-8 周', location: '模拟楼',
      taken: i ? '' : '61', capacity: i ? '' : '50',
    })),
  });
  assert.deepEqual(await page.evaluate(() => window.updates), [first]);
  assert.equal(await page.evaluate(() => window.adapter.collect().rows.length), 2);
  // 正方窄屏上可见文字可能只有「(20…」。两门课的缩写完全相同，不能靠它选择班号。
  await page.evaluate(() => {
    const cells = document.querySelectorAll('.group');
    const [a, b] = Array.from(cells, cell => cell.textContent);
    cells[0].textContent = '(20…';
    cells[0].title = a;
    const child = document.createElement('span');
    child.textContent = '(20…';
    child.setAttribute('data-original-title', b);
    cells[1].replaceChildren(child);
  });
  assert.deepEqual(await read(), first);
  const changed = group.replace(/02$/, '08');
  await page.evaluate(id => { document.querySelector('.group').title = id; }, changed);
  await page.waitForFunction(id => window.updates.at(-1)?.rows[0]?.group === id, changed, { timeout: 3000 });
  assert.equal((await read()).rows[0].capacity, '');
  for (const invalid of ['', group.replace('00101', '00303'), group.replace('2031-2032', '2030-2031'), '02', group + 'X1']) {
    await page.evaluate(id => { document.querySelector('.group').title = id; }, invalid);
    const partial = await read();
    assert.equal(partial.complete, false);
    assert.deepEqual(partial.rows, first.rows.slice(1));
  }
  await page.evaluate(({ group, changed }) => {
    const cell = document.querySelector('.group');
    cell.title = group;
    cell.setAttribute('aria-label', changed);
  }, { group, changed });
  assert.equal((await read()).complete, false);
  await page.evaluate(() => {
    const cell = document.querySelector('.group');
    cell.removeAttribute('aria-label');
    cell.textContent = '(21…';
  });
  assert.equal((await read()).complete, false);
  await page.evaluate(() => {
    for (const cell of document.querySelectorAll('.group')) {
      cell.textContent = cell.title || cell.firstElementChild.getAttribute('data-original-title');
      cell.removeAttribute('title');
    }
  });
  assert.deepEqual(await read(), first);
  await page.evaluate(() => {
    document.querySelector('.state').textContent = '已录取';
    document.querySelectorAll('.state')[1].textContent = '未选上';
    document.querySelector('.rsxx').textContent = '62/50';
  });
  await page.waitForFunction(() => window.updates.at(-1)?.rows[0].state === '已选', null, { timeout: 3000 });
  const current = await read();
  assert.deepEqual(current.rows.map(r => r.state), ['已选', '未选上']);
  assert.equal(current.rows[0].taken, '62');
  await page.evaluate(() => document.querySelector('main').lastElementChild.remove());
  assert.equal((await read()).complete, false);
  await page.evaluate(() => { document.querySelector('b').textContent = '1'; });
  assert.equal((await read()).complete, true);
  await page.evaluate(() => { document.querySelector('.group').textContent = '(2030-2031-2)-00101-02'; });
  assert.deepEqual((await read()).rows, []);
  await page.evaluate(id => { document.querySelector('.group').textContent = id; }, group);
  await page.evaluate(() => document.querySelector('.record').setAttribute('aria-busy', 'true'));
  assert.equal(await read(), null);
  await page.evaluate(() => {
    document.querySelector('.record').removeAttribute('aria-busy');
    window.adapter.stop();
    document.body.insertAdjacentHTML('beforeend', '<input type="hidden" name="xh" value="STUDENT1001">');
    window.adapter.start({canSubmit: true});
  });
  const verified = await read();
  assert.equal(verified.identity, 'verified');
  assert.ok(!JSON.stringify(verified).includes('STUDENT1001'));
  assert.equal(await page.evaluate(() => window.adapter.collect().rows[0].canApply), false);
  await page.evaluate(() => {
    window.adapter.stop();
    document.body.insertAdjacentHTML('beforeend', '<input type="hidden" name="xh" value="OTHER1001">');
  });
  assert.deepEqual(await read(), { term, identity: 'conflict', firstRound: true, complete: false, rows: [] });
  await page.evaluate(() => {
    document.querySelectorAll('[name=xh],.record').forEach(el => el.remove());
    document.querySelector('b').textContent = '0';
  });
  assert.deepEqual(await read(), { term, identity: 'missing', firstRound: true, complete: true, rows: [] });
  await page.evaluate(() => document.querySelector('#summary').remove());
  assert.equal(await read(), null);
  assert.equal(await page.evaluate(() => window.clicks), 0);
  assert.deepEqual(requests, []);
});

test('小站选课中心允许只读追加课程，校方替换数组方法不影响识别，禁止误退或重复退选', async t => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', r => r.request().url() === url ?
    r.fulfill({ contentType: 'text/html', body: html }) : r.abort());
  await page.goto(url);
  await page.evaluate(`window.adapter = ${source}`);
  const result = await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<input type="hidden" name="xh" value="TEST1234">' +
      '<div id="innerContainer"><div id="more"><font><a href="#">点此查看更多</a></font></div></div>');
    let more = 0, drops = 0;
    document.querySelector('#more a').onclick = () => { more++; return false; };
    const cancel = document.querySelector('main button');
    cancel.onclick = () => drops++;
    const saved = Array.from;
    const { filter, some } = Array.prototype;
    try {
      Array.from = () => { throw Error('school array override'); };
      Array.prototype.filter = Array.prototype.some = () => { throw Error('incompatible callback'); };
      const api = window.adapter;
      api.start({ center: true, canSubmit: false });
      const read = api.collect();
      const page = { action: 'page', item: read.pages[0].id };
      api.control(page);
      api.control(page);
      api.stop();
      api.start({ center: true, canSubmit: true });
      const view = api.collect();
      const item = view.withdrawals[0];
      const request = { action: 'withdraw', item: item.id, target: { ...item, term: view.term } };
      api.control({ ...request, target: { ...request.target, group: 'wrong' } });
      const before = drops;
      api.control(request);
      api.control(request);
      api.stop();
      return [read.withdrawals.length, read.selection.rows.length, more, before, drops];
    } finally {
      Array.from = saved;
      Array.prototype.filter = filter;
      Array.prototype.some = some;
    }
  });
  assert.deepEqual(result, [0, 2, 1, 0, 1]);
});
