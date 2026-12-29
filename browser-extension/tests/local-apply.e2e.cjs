// A saved plan + the actual unpacked extension. Every school page and all API responses are synthetic.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');

const origin = process.env.EDU_TEST_ORIGIN || 'http://localhost:5173';
const school = 'https://jwglxt-443.webvpn.zstu.edu.cn';
const enrollment = '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html';
const extension = path.resolve(__dirname, '..');
const owner = '00000000-0000-4000-8000-000000000119';
const term = '2026-2';
const panelGroup = '(2026-2027-2)-00101-02';
const basicCourse = {
  id: '1'.repeat(64), code: '00101', name: '模拟化学', group: '甲班', teacher: '原教师',
  category: '专业课', credits: '2', audience: '', campus: '', location: '', time: '周三', warning: '',
  slots: [{ name: '模拟化学', weekday: 2, lesson_start: 1, lesson_end: 2, weeks: [1], campus: '', location: '' }],
};
const notice = { term, title: '第一轮选课通知', rounds: [], warnings: [], revision: 2, url: '', attachment_url: '',
  course_count: 1, updated_at: '2026-12-25T08:00:00Z' };
const basicTable = `
  <h1>2026-2027学年第2学期</h1><h2>第一轮选课</h2>
  <input type="hidden" name="xh" value="TEST0123">
  <a class="active" onclick="queryCourse(this,1)">模拟分类</a>
  <input id="keyword" placeholder="课程号/教学班"><button id="lookup">查询</button>
  <table><thead><tr><th>课号</th><th>课程名称</th><th>教学班号</th><th>教师</th><th>上课时间</th>
    <th>教学班容量</th><th>申请人数</th><th>状态</th><th>操作</th></tr></thead>
    <tbody><tr><td>00101</td><td>模拟化学</td><td>甲班</td><td>原教师</td><td>周三</td>
      <td>50</td><td>62</td><td>已满</td><td><button onclick="window.submits++;approval.showModal()">选课</button></td></tr></tbody>
  </table>
`;

// The panel heading contains the only course code/name. Hidden metadata makes raw td indexes unreliable.
const panelTable = `
  <h5>2026-2027 学年 2 学期&nbsp;第1轮 （选课时间：2026-12-28 13:00:00 - 2027-01-04 13:00:00） 本学期选课要求</h5>
  <input type="hidden" name="xh" value="TEST0123">
  <ul id="nav_tab"><li class="active"><a role="tab" onclick="queryCourse(this,1)">模拟分类</a></li></ul>
  <input id="keyword" placeholder="课程号/教学班"><button id="lookup">查询</button>
  <div id="contentBox"><div class="tjxk_list"><div class="panel">
    <div class="panel-heading kc_head"><h3 class="panel-title">
      <span class="kcmc">(00101)<a>模拟化学</a><i> - 2.0 学分</i></span>
      <a class="expand_close expand1" onclick="window.expansions++">展开关闭</a>
    </h3></div>
    <div class="panel-body"><table><thead><tr>
      <th>教学班</th><th>上课教师</th><th>上课时间</th><th>教学地点</th><th>开课学院</th>
      <th>选课备注</th><th>课程类别</th><th>课程性质</th><th>教学模式</th><th>已选/容量</th><th>操作</th>
    </tr></thead><tbody><tr class="body_tr">
      <td style="display:none">99999</td><td style="display:none">隐藏班次</td>
      <td style="display:none">隐藏课程</td><td style="display:none">999/10</td>
      <td class="jxbmc"><a class="clj showJc">${panelGroup}</a></td>
      <td class="jsxmzc">【讲师】<br><a>原教师</a></td>
      <td class="sksj">周三</td><td class="jxdd">模拟教室</td><td class="kkxymc">模拟学院</td>
      <td class="xkbz"></td><td class="kclb">专业课</td><td class="kcxz">必修</td>
      <td class="jxms">线下</td><td class="full" style="display:none">0</td>
      <td class="rsxx">62/50</td><td class="wdrsxx" style="display:none">0/99</td>
      <td class="an"><button onclick="window.submits++;approval.showModal()">选课</button></td>
    </tr></tbody></table></div>
  </div></div></div>
`;

const schoolControls = `
  <dialog id="approval"><p>请再次确认教学班</p><button id="accept">校方确认</button></dialog>
  <script>
    window.queries = [];
    window.submits = 0;
    window.expansions = 0;
    const table = document.querySelector('tbody');
    const initial = table.innerHTML;
    document.querySelector('#lookup').onclick = () => {
      window.queries.push(document.querySelector('#keyword').value);
      const toggle = document.querySelector('.expand_close');
      if (toggle && window.queries.length === 1) {
        // A new heading arrives first. Subsequent queries reuse it and only update the actual teaching rows.
        toggle.replaceWith(toggle.cloneNode(true));
        table.innerHTML = '';
        setTimeout(() => { table.innerHTML = initial; }, 850);
        return;
      }
      table.innerHTML = initial;
    };
    document.querySelector('#accept').onclick = () => {
      if (!table.querySelector('.body_tr')) table.rows[0].cells[7].textContent = '待筛选';
      table.querySelector('button').textContent = '退选';
      document.querySelector('dialog').close();
    };
  </script>
`;

async function run(panel, live = false) {
  const course = panel ? { ...basicCourse, group: panelGroup, location: '模拟教室' } : basicCourse;
  const plan = { term, owner_id: owner, revision: 1, courses: [course], course_ids: [course.id], updated_at: notice.updated_at };
  const catalog = (panel ? panelTable : basicTable) + schoolControls + (live ? `
    <div>选课信息 已选 <span id="count">1</span></div>
    <section id="personal"><h4>(00700)教务新增模拟课 - 2.00 学分</h4>
      <table><tr><th>选上否</th><th>教学班</th><th>教师/职称</th><th>上课时间</th><th>教学地点</th></tr>
      <tr><td id="chosen">待筛选</td><td>(2026-2027-2)-00700-03</td><td>甲教师</td>
        <td>周五</td><td id="room">模拟楼</td></tr></table>
    </section>` : '');
  assert.ok(['http://localhost:5173', 'http://127.0.0.1:5173'].includes(origin));
  const ctx = await chromium.launchPersistentContext('', {
    channel: process.env.EDU_TEST_CHANNEL || 'msedge', headless: true, reducedMotion: 'reduce',
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  try {
    const errors = [];
    let cloud = { owner_id: owner, term, revision: 0, selection: null, synced_at: null };
    ctx.setDefaultTimeout(10000);
    ctx.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    await ctx.addInitScript(site => { if (location.origin === site) localStorage.setItem('auth_session', '1'); }, origin);
    await ctx.route('**/*', async route => {
      const request = route.request();
      const { origin: host, pathname } = new URL(request.url());
      if (host === origin && !pathname.startsWith('/api/') && request.method() === 'GET') return route.continue();
      if (host === origin && pathname.startsWith('/api/v1/')) {
        const key = pathname.slice('/api/v1/'.length);
        const reply = data => route.fulfill({ json: { success: true, data } });
        if (key === 'auth/refresh') return reply({ access_token: 'test.' + btoa(JSON.stringify({ sub: owner })) + '.test' });
        if (key === 'educlient/preselection/selection/' + term) {
          if (request.method() === 'GET') {
            const after = new URL(request.url()).searchParams.get('after');
            if (after === String(cloud.revision)) await new Promise(resolve => setTimeout(resolve, 160));
            return reply(cloud);
          }
          const body = request.postDataJSON();
          if (!live || request.method() !== 'PUT' || body.owner_id !== owner || body.base_revision !== cloud.revision ||
              body.confirmed !== true || !body.selection?.complete || /TEST0123|cookie|password|accountHint/i.test(request.postData())) {
            errors.push('invalid private update');
            return route.abort();
          }
          cloud = { ...cloud, revision: cloud.revision + 1, selection: body.selection, synced_at: new Date().toISOString() };
          return reply(cloud);
        }
        if (request.method() !== 'GET') errors.push(request.method() + ' ' + key);
        if (key === 'auth/me') return reply({ id: owner, username: 'fixture', display_name: '模拟成员', role: 'member' });
        if (key === 'educlient/grade-snapshot') return reply({ owner_id: owner, revision: 0, grades: [], synced_at: null });
        if (key === 'educlient/preselection/notices') return reply({ items: [notice] });
        if (key === 'educlient/preselection/catalog/' + term) return reply({ notice, courses: [course] });
        if (key === 'educlient/preselection/plan/' + term) return reply(plan);
        if (key.startsWith('educlient/')) errors.push(key);
        return reply({ items: [] });
      }
      if (host === school && request.method() === 'GET' && ['/jwglxt/xtgl/index_initMenu.html', enrollment].includes(pathname)) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: pathname === enrollment ? catalog : '<h1>我的教务</h1>' });
      }
      if (host.endsWith('.zstu.edu.cn') || host === origin) errors.push(request.method() + ' ' + pathname);
      return route.abort();
    });
    const page = await ctx.newPage();
    await page.goto(origin + '/educlient?system=zstu&plan=1');
    const planner = page.locator('#preselection');
    const row = planner.getByRole('list', { name: '教学班列表' }).getByRole('listitem').filter({ hasText: course.group });
    await row.waitFor();
    const opening = ctx.waitForEvent('page');
    if (live) {
      const records = planner.getByRole('region', { name: '学校选课记录' });
      await records.locator('button[data-live-sync][data-enrollment-action=open]').click();
      const doc = await opening;
      await records.getByText('待筛选 1', { exact: true }).waitFor();
      await records.locator('summary').first().click();
      await records.getByText('未列入本地预选', { exact: true }).waitFor();
      assert.equal(cloud.revision, 0, 'local preview does not authorize sharing');
      const phone = await ctx.newPage();
      await phone.setViewportSize({ width: 375, height: 780 });
      await phone.goto(origin + '/educlient?system=zstu&plan=1');
      const remote = phone.getByRole('region', { name: '学校选课记录' });
      await remote.getByText('学校选课记录', { exact: true }).waitFor();
      await records.getByRole('button', { name: '确认是本人，开启跨设备同步' }).click();
      await remote.getByText('待筛选 1', { exact: true }).waitFor();
      await remote.locator('summary').first().click();
      assert.equal(cloud.revision, 1);
      await doc.evaluate(() => {
        document.querySelector('#chosen').textContent = '已选上';
        document.querySelector('#room').textContent = '变更教室';
      });
      await records.getByText('已选 1', { exact: true }).waitFor();
      await records.getByText(/变更教室/).waitFor();
      await remote.getByText(/变更教室/).waitFor();
      await remote.getByText('已选 1', { exact: true }).waitFor();
      assert.equal(cloud.revision, 2);
      assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      assert.equal(await records.getByText('待筛选 1', { exact: true }).count(), 0);
      await doc.evaluate(() => {
        document.querySelector('#personal').remove();
        document.querySelector('#count').textContent = '0';
      });
      await records.getByText('学校当前列表为空。').waitFor();
      await records.getByText(/学校返回空列表/).waitFor();
      assert.equal(cloud.revision, 2, 'an empty refresh cannot erase the stored selection');
      assert.equal(await records.getByText(/变更教室/).count(), 0);
      assert.deepEqual(await doc.evaluate(() => [window.queries, window.submits, window.expansions]), [[], 0, 0]);
      await records.getByRole('button', { name: '停止并清除' }).click();
      await records.getByRole('button', { name: '核验并同步' }).waitFor();
      assert.equal(await records.getByText('学校当前列表为空。').count(), 0);
      assert.deepEqual(errors, []);
      assert.equal(cloud.revision, 2);
      console.log('PASS: live class, opt-in, desktop to mobile, status/location changes, empty protection, stop, no school requests');
      return;
    }
    await page.locator('[data-enrollment-id]').getByRole('button', { name: '连接学校选课' }).click();
    const official = await opening;
    const check = planner.getByRole('button', { name: '核对教务', exact: true });
    const apply = row.getByRole('button', { name: '核对并申请' });
    const dialog = page.getByRole('dialog', { name: /核对并申请/ });
    const confirm = dialog.getByRole('button', { name: '确认向学校申请此班' });
    const calls = () => official.evaluate(() => [window.queries, window.submits]);
    if (panel) {
      const section = page.locator('[data-enrollment-id]').getByRole('row').filter({ hasText: course.group }).first();
      await section.waitFor();
      const staff = section.locator('td:nth-child(2)');
      assert.match(await staff.innerText(), /^原教师\s*周三/);
      await official.locator('td.jsxmzc').evaluate(el => {
        el.innerHTML = '【<font>示例甲</font>、<font>示例乙</font>】<br>讲师、助教';
      });
      await staff.filter({ hasText: /^示例甲、示例乙\s*周三/ }).waitFor();
      await official.locator('td.xkbz').evaluate(el => { el.textContent = '本班不可选'; });
      await section.getByText('不可选', { exact: true }).waitFor();
      await official.evaluate(() => {
        document.querySelector('td.xkbz').textContent = '';
        document.querySelector('td.an').prepend('待筛选');
      });
      await section.getByText('待筛选', { exact: true }).waitFor();
      assert.deepEqual(await calls(), [[], 0]);
    }
    await check.click();
    await row.getByText(/超容量仍可申请/).waitFor();
    await planner.getByText('查询完成', { exact: true }).waitFor();
    assert.match(await row.innerText(), /62 人申请 \/ 容量 50/);
    assert.deepEqual(await calls(), [['00101'], 0]);

    await apply.click();
    await confirm.waitFor();
    assert.match(await dialog.innerText(), /可能随机筛选/);
    assert.match(await dialog.innerText(), /尾号 0123/);
    if (panel) {
      const summary = await dialog.innerText();
      assert.ok(summary.includes('模拟化学 · 00101 · ' + panelGroup));
      assert.match(summary, /原教师 · 周三 · 模拟教室/);
      assert.doesNotMatch(summary, /隐藏|99999|0\/99|教师变更提示/);
    }
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(await calls(), [['00101', '00101'], 0]);

    await apply.click();
    await confirm.waitFor();
    await official.evaluate(() => {
      const row = document.querySelector('tbody tr');
      row.replaceWith(row.cloneNode(true));
    });
    await dialog.getByText(/已取消本次确认/).waitFor();
    assert.equal(await confirm.count(), 0);
    await dialog.getByRole('button', { name: '返回清单' }).click();
    assert.deepEqual(await calls(), [['00101', '00101', '00101'], 0]);

    await apply.click();
    await confirm.waitFor();
    await confirm.evaluate(button => button.click());
    assert.equal((await calls())[1], 0, 'Untrusted click must be ignored');
    await confirm.click();
    await official.getByText('请再次确认教学班').waitFor();
    await page.locator('[data-enrollment-id]').getByText(/请在学校窗口处理当前提示/).waitFor();
    await row.getByText(/教务.*结果待核对/).waitFor();
    assert.equal(await apply.count(), 0);
    await official.getByRole('button', { name: '校方确认' }).click();
    if (panel) {
      // No status column. A withdrawal button alone cannot confirm an application or final placement.
      // Wait for the school's status column. The local action lock has the same text even before confirmation.
      await page.locator('[data-enrollment-id]').getByRole('row').filter({ hasText: course.group })
        .locator('td:nth-child(4)').filter({ hasText: /^结果待核对$/ }).waitFor();
      assert.match(await row.innerText(), /教务.*结果待核对/);
      assert.doesNotMatch(await row.innerText(), /教务.*(?:已选|待筛选)/);
      const result = page.locator('[data-enrollment-id]').getByRole('row').filter({ hasText: course.group }).locator('td:nth-child(4)');
      await official.evaluate(group => {
        window.drops = 0;
        document.body.insertAdjacentHTML('beforeend', `
          <div id="total">选课信息 已选 1</div>
          <section id="mine"><h6>(00101)模拟化学-2.0学分</h6>
            <table><tr><th>志愿</th><th hidden>排序</th><th>选上否</th><th>教学班</th><th>教师/职称</th><th>上课时间</th><th>教学地点</th><th>自选否</th><th>操作</th></tr></table>
            <ul><li><table><tr><td>1</td><td hidden></td><td><p>待筛选</p></td><td><p title="${group}">(20…</p></td>
              <td>原教师</td><td>周三</td><td>模拟教室</td><td>自选上</td><td><button onclick="window.drops++">退选</button></td></tr></table></li></ul>
          </section>`);
      }, course.group);
      await result.filter({ hasText: /^待筛选$/ }).waitFor();
      await row.getByText(/已申请 · 待筛选/).waitFor();
      const center = page.locator('[data-enrollment-id]');
      await center.getByRole('button', { name: /我的已选 · 1 班/ }).click();
      const prepareDrop = center.getByRole('button', { name: '退选此班', exact: true });
      const drop = center.getByRole('button', { name: '确认退选此班' });
      await prepareDrop.click();
      await center.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await official.evaluate(() => window.drops), 0);
      await prepareDrop.click();
      await official.locator('#mine button').evaluate(el => { el.disabled = true; });
      await drop.waitFor({ state: 'detached' });
      await official.locator('#mine button').evaluate(el => { el.disabled = false; });
      await prepareDrop.click();
      await drop.click();
      await official.waitForFunction(() => window.drops === 1);
      await prepareDrop.waitFor({ state: 'detached' });
      assert.equal(await official.evaluate(() => window.drops), 1);
      await official.locator('#mine p[title]').evaluate(el => { el.title = '(2026-2027-2)-00101-99'; });
      await result.filter({ hasText: /^结果待核对$/ }).waitFor();
      await row.getByText(/教务.*结果待核对/).waitFor();
      await official.evaluate(() => {
        document.querySelector('#mine').remove();
        document.querySelector('#total').remove();
      });
    } else {
      await row.getByText(/已申请 · 待筛选/).waitFor();
    }
    assert.equal(await apply.count(), 0);
    assert.deepEqual(await calls(), [['00101', '00101', '00101', '00101'], 1]);

    // A subsequent read must not reactivate a CTA even if the school renders the old row again.
    await check.click();
    await planner.getByText('查询完成', { exact: true }).waitFor().catch(async error => {
      console.error('simulated calls', await calls(), 'review panel', await planner.locator('[aria-labelledby="review-heading"]').innerText());
      throw error;
    });
    assert.equal(await apply.count(), 0);
    assert.deepEqual(await calls(), [['00101', '00101', '00101', '00101', '00101'], 1]);
    assert.equal(await official.evaluate(() => window.expansions), 0);
    assert.deepEqual(errors, []);
    console.log('PASS:', panel ? 'panel with hidden metadata, withdrawal requires review' : 'plain table, pending receipt',
      '— saved plan, 62/50 first round, fresh lookup, cancel, stale row, trusted confirmation, no repeat or site writes');
  } finally { await ctx.close(); }
}

(async () => {
  await run(true, true);
  await run(false);
  await run(true);
})().catch(error => { console.error(error); process.exitCode = 1; });
