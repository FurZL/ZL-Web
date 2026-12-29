// 本机 Vite 提供前端静态资源。账号、预选与教务页面均为合成数据，禁止访问真实教务。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');

const origin = process.env.EDU_TEST_ORIGIN || 'http://localhost:5173';
const school = 'https://jwglxt-443.webvpn.zstu.edu.cn';
const menu = '/jwglxt/xtgl/index_initMenu.html';
const enrollment = '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html';
const extension = path.resolve(__dirname, '..');
const owner = '00000000-0000-4000-8000-000000000119';
const term = '2026-2';
const courses = [
  ['00101', '模拟数学', '甲班'], ['00101', '模拟数学', '乙班'],
  ['00102', '模拟物理', '丙班'], ['00103', '模拟化学', '丁班'],
  ['00103', '模拟化学', '戊班'], ['00104', '缺班号', ''], ['00105', '目录已撤下', '旧班'],
].map(([code, name, group], i) => ({
  id: String(i + 1).padStart(64, '0'), code, group, name, teacher: '原教师', credits: '2',
  category: '专业课', audience: '', campus: '', location: '', time: '周三', warning: '',
  slots: [{ name, weekday: 2, lesson_start: 1, lesson_end: 2, weeks: [i + 1], campus: '', location: '' }],
}));
const catalog = courses.slice(0, -1);
const notice = { term, title: '测试选课通知', rounds: [], warnings: [], revision: 2, url: '', attachment_url: '',
  course_count: catalog.length, updated_at: '2026-12-25T08:00:00Z' };
const plan = { term, owner_id: owner, revision: 1, courses, course_ids: courses.map(c => c.id), updated_at: notice.updated_at };

function result(index, places, state, teacher = '原教师') {
  const { code, name, group } = courses[index];
  const cells = [code, name, group, teacher, '周三', places, state].map(value => '<td>' + value + '</td>');
  return '<tr>' + cells.join('') + '<td><button onclick="window.submits++">' + (state === '已选上' ? '退选' : '选课') + '</button></td></tr>';
}
const responses = {
  '00101': result(0, 0, '已选上') + result(1, 0, ''),
  '00102': result(2, 3, '可选', '新教师'),
  // 同班出现两次且结果冲突。另一预选班没有出现，两者都需人工确认。
  '00103': result(3, 0, '已满') + result(3, 5, '已选上'),
};
function schoolPage(semester) {
  const heading = semester ? '<h1>2026-2027学年第' + semester + '学期</h1>' +
    '<select id="xnm"><option>2026-2027</option></select><select id="xqm"><option>' + semester + '</option></select>' : '';
  return `
    ${heading}
    <input type="hidden" name="xh" value="TEST101">
    <a href="#" onclick="queryCourse(this,'01');return false">模拟分类</a>
    <input id="keyword" placeholder="可输入课程号/课程名称/教学班名称/教师姓名">
    <button id="lookup">查询</button>
    <table><thead><tr><th>课程号</th><th>课程名称</th><th>教学班号</th><th>教师</th>
      <th>上课时间</th><th>剩余名额</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${result(0, 0, '已满')}</tbody>
    </table>
    <script>
      function queryCourse(el) { window.atSwitch = window.queries.slice(); el.classList.add('active'); }
      const responses = ${JSON.stringify(responses)};
      window.queries = [];
      window.submits = 0;
      window.overlap = false;
      document.querySelector('#lookup').onclick = () => {
        const code = document.querySelector('#keyword').value;
        window.queries.push(code);
        if (window.pending) window.overlap = true;
        window.pending = () => {
          document.querySelector('tbody').innerHTML = responses[code] || '';
          window.pending = null;
        };
        if (!window.hold) setTimeout(window.pending, 250);
      };
    </script>`;
}

(async () => {
  assert.ok(['http://localhost:5173', 'http://127.0.0.1:5173'].includes(origin));
  const ctx = await chromium.launchPersistentContext('', {
    channel: process.env.EDU_TEST_CHANNEL || 'msedge', headless: true, reducedMotion: 'reduce',
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  try {
    let semester = 2;
    const errors = [];
    ctx.setDefaultTimeout(16000);
    ctx.on('page', current => {
      current.on('pageerror', err => errors.push(err.stack || err.message));
      current.on('console', msg => {
        if (msg.type() === 'error' && !msg.text().includes('net::ERR_FAILED')) errors.push(msg.text());
      });
    });
    await ctx.addInitScript(site => { if (location.origin === site) localStorage.setItem('auth_session', '1'); }, origin);
    await ctx.route('**/*', route => {
      const req = route.request();
      const { origin: host, pathname } = new URL(req.url());
      if (host === origin && !pathname.startsWith('/api/') && req.method() === 'GET') return route.continue();
      if (host === origin && pathname.startsWith('/api/v1/')) {
        const key = pathname.slice('/api/v1/'.length);
        const reply = data => route.fulfill({ json: { success: true, data } });
        if (key === 'auth/refresh') return reply({ access_token: 'test.' + btoa(JSON.stringify({ sub: owner })) + '.test' });
        if (req.method() !== 'GET') errors.push(req.method() + ' ' + key);
        if (key === 'auth/me') return reply({ id: owner, username: 'fixture', display_name: '模拟成员', role: 'member' });
        if (key === 'educlient/grade-snapshot') return reply({ owner_id: owner, revision: 0, grades: [], synced_at: null });
        if (key === 'educlient/preselection/notices') return reply({ items: [notice] });
        if (key === 'educlient/preselection/catalog/' + term) return reply({ notice, courses: catalog });
        if (key === 'educlient/preselection/plan/' + term) return reply(plan);
        if (key === 'educlient/preselection/selection/' + term) return reply({ owner_id: owner, term, revision: 0, synced_at: null, selection: null });
        if (key.startsWith('educlient/')) errors.push(key);
        return reply({ items: [] });
      }
      if (host === school && req.method() === 'GET' && [menu, enrollment].includes(pathname)) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8',
          body: pathname === menu ? '<h1>我的教务</h1>' : schoolPage(semester) });
      }
      if (host.endsWith('.zstu.edu.cn') || host === origin) errors.push(req.method() + ' ' + pathname);
      return route.abort();
    });

    const page = await ctx.newPage();
    await page.goto(origin + '/educlient?system=zstu&plan=1');
    const panel = page.locator('#preselection');
    const connection = page.locator('[data-enrollment-id]');
    const row = text => panel.getByRole('list', { name: '教学班列表' }).getByRole('listitem').filter({ hasText: text });
    const check = panel.getByRole('button', { name: '核对教务', exact: true });
    const cancel = panel.getByRole('button', { name: '停止核对' });
    await row('旧班').getByRole('button', { name: '重新挑选' }).waitFor();
    async function connect() {
      const opening = ctx.waitForEvent('page');
      await connection.getByRole('button', { name: '连接学校选课' }).click();
      const tab = await opening;
      await connection.getByRole('button', { name: '查询学校课程' }).waitFor();
      return tab;
    }
    async function disconnect() {
      await connection.getByRole('button', { name: '断开连接' }).click();
      await connection.getByRole('button', { name: '连接学校选课' }).waitFor();
      assert.doesNotMatch(await panel.getByRole('list', { name: '教学班列表' }).innerText(), /已选|已满|新教师/);
    }
    const official = await connect();
    await check.waitFor();
    assert.equal(await check.isEnabled(), true);
    await check.evaluate(button => button.click());
    await page.waitForTimeout(350);
    assert.deepEqual(await official.evaluate(() => window.queries), []);

    await check.click();
    await cancel.waitFor();
    await row('丙班').getByText(/新教师/).first().waitFor();
    await cancel.waitFor({ state: 'hidden' });
    assert.deepEqual(await official.evaluate(() => window.queries), ['00101', '00102', '00103']);
    assert.equal(await official.evaluate(() => window.overlap), false);
    assert.match(await row('甲班').innerText(), /已选/);
    assert.match(await row('乙班').innerText(), /已满/);
    assert.match(await row('丙班').innerText(), /变更/);
    assert.match(await row('丙班').innerText(), /剩余\s*3/);
    for (const group of ['丁班', '戊班', '缺班号']) {
      const line = await row(group).innerText();
      assert.match(line, /待核对/);
      assert.doesNotMatch(line, /已选|已满|停开/);
    }
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 850 });
      if (process.env.EDU_REVIEW_SHOTS) {
        await panel.locator('#review-heading').scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(process.env.EDU_REVIEW_SHOTS, 'review-' + width + '.png') });
      }
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    }

    assert.equal(await official.evaluate(() => window.submits), 0);
    await disconnect();

    // 正在查询时停止，再让这一次学校响应迟到。后续课号不得继续触发。
    const second = await connect();
    await second.evaluate(() => { window.hold = true; });
    await check.click();
    await second.waitForFunction(() => window.queries.length === 1);
    await cancel.click();
    await second.evaluate(() => window.pending());
    await page.waitForTimeout(3000);
    assert.deepEqual(await second.evaluate(() => [window.queries.length, window.submits]), [1, 0]);
    assert.doesNotMatch(await row('甲班').innerText(), /已选/);
    semester = 1;
    await second.reload();
    await connection.getByRole('button', { name: '查询学校课程' }).waitFor();
    await panel.getByText(/学期.*不[一符同]|不[一符同].*学期/).first().waitFor();
    assert.ok(!await check.isVisible() || await check.isDisabled());
    assert.deepEqual(await second.evaluate(() => [window.queries.length, window.submits]), [0, 0]);
    await disconnect();

    // 学期缺失时由本人核对。只有输入框回显，原表没刷新，不能把首行的旧「已满」算作查询结果。
    semester = 0;
    const unknown = await connect();
    await check.waitFor();
    assert.ok(await check.isDisabled());
    await panel.getByRole('checkbox', { name: /学期/ }).check();
    await unknown.evaluate(() => {
      window.hold = true;
      const echo = document.body.appendChild(document.createElement('output'));
      document.querySelector('#lookup').addEventListener('click', () => { echo.textContent = document.querySelector('#keyword').value; });
    });
    await check.click();
    await panel.getByText(/学校查询超时/).waitFor();
    assert.match(await row('甲班').innerText(), /待核对/);
    assert.doesNotMatch(await row('甲班').innerText(), /已满/);
    assert.deepEqual(await unknown.evaluate(() => [window.queries.length, window.submits]), [1, 0]);
    await disconnect();

    semester = 2;
    const blocked = await connect();
    await blocked.evaluate(() => {
      window.hold = true;
      document.querySelector('#lookup').addEventListener('click', () => {
        const dialog = document.body.appendChild(document.createElement('dialog'));
        dialog.textContent = '需要验证';
        dialog.showModal();
      });
    });
    await check.click();
    await blocked.locator('dialog').waitFor();
    await cancel.waitFor({ state: 'hidden' });
    await blocked.waitForTimeout(1800);
    assert.deepEqual(await blocked.evaluate(() => [window.queries.length, window.submits]), [1, 0]);
    await disconnect();

    // 切换分类或账号时，停止本轮并清掉上一分类、上一账号已经返回的状态。
    const changed = await connect();
    await check.click();
    await row('甲班').getByText(/教务.*已选/).waitFor();
    await changed.getByText('模拟分类').click();
    await cancel.waitFor({ state: 'hidden' });
    await changed.waitForTimeout(1500);
    assert.doesNotMatch(await row('甲班').innerText(), /已选/);
    // 后台标签的真实点击可能晚于第二门开始。以校方收到切换操作的时刻为界。
    const switchState = await changed.evaluate(() => [window.atSwitch, window.queries, window.submits]);
    assert.ok(switchState[0].length >= 1 && switchState[0].length < 3);
    assert.deepEqual(switchState[1], switchState[0]);
    assert.equal(switchState[2], 0);
    await check.click();
    await row('甲班').getByText(/教务.*已选/).waitFor();
    await changed.evaluate(() => {
      document.querySelector('[name=xh]').value = 'TEST102';
      document.body.append('学校账号变化');
    });
    await connection.getByText(/学校账号.*(变化|不符)/).waitFor({ timeout: 4500 });
    await connection.getByRole('button', { name: '连接学校选课' }).waitFor();
    assert.doesNotMatch(await row('甲班').innerText(), /已选/);
    assert.deepEqual(errors, []);
    console.log('PASS: trusted batch, distinct codes, fresh rows, selected/full/changed/ambiguous, mobile and desktop, cancellation, semester guard, timeout, dialog, category and account switch, disconnect, zero submissions');
  } finally { await ctx.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
