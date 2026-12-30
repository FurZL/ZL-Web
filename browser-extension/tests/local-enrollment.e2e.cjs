// With Vite at localhost:5173 and playwright-core on NODE_PATH. All school traffic is intercepted.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');

const origin = process.env.EDU_TEST_ORIGIN || 'http://localhost:5173';
const site = origin + '/educlient';
const school = 'https://jwglxt-443.webvpn.zstu.edu.cn';
const sso = 'https://sso-443.webvpn.zstu.edu.cn';
const menu = '/jwglxt/xtgl/index_initMenu.html';
const course = '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html';
const extension = path.resolve(__dirname, '..');
const owner = '00000000-0000-4000-8000-000000000119';
const panelSelector = '[data-enrollment-id]';
const catalogue = [
  '<h1>2026-2027 学年第 2 学期</h1>',
  '<input id="keyword" placeholder="可输入课程号/课程名称/教学班名称/教师姓名/教师工号查询!">',
  '<button onclick="document.querySelector(\'#queries\').textContent=keyword.value;list.hidden=false">查询</button><output id="queries"></output>',
  '<a href="#" onclick="queryCourse(this,\'01\',\'tab\',\'01\',\'01\');return false">通识课</a>',
  '<div class="panel"><h2 class="panel-heading"><a href="#list" data-toggle="collapse" aria-expanded="false" onclick="list.hidden=false;this.setAttribute(\'aria-expanded\',true);return false">模拟课程</a></h2>',
  '<div id="list" class="panel-collapse" hidden><table><thead><tr><th>课程号</th><th>课程名称</th><th>教学班名称</th><th>教师</th><th>上课时间</th><th>剩余名额</th><th>状态</th><th>操作</th></tr></thead><tbody>',
  '<tr><td>00101</td><td>模拟课程</td><td>甲班</td><td>甲老师</td><td>周二</td><td>5</td><td id="result"></td><td><button id="choose" onclick="window.calls++;approval.showModal()">选课</button></td></tr>',
  '<tr><td>00101</td><td>模拟课程</td><td>乙班</td><td>乙老师</td><td>周四</td><td>0</td><td>已满</td><td><button>选课</button></td></tr></tbody></table></div></div>',
  '<dialog id="approval"><p>确认选择该教学班？</p><button onclick="approval.close();choose.textContent=\'退选\';result.textContent=\'已选上\';notice.textContent=\'选课成功\'">校方确认</button></dialog>',
  '<p id="notice" role="alert"></p><script>window.calls=0;function queryCourse(el){el.classList.add("active")}</script>',
].join('');
(async () => {
  assert.ok(['http://localhost:5173', 'http://127.0.0.1:5173'].includes(origin));
  const ctx = await chromium.launchPersistentContext('', { channel: process.env.EDU_TEST_CHANNEL || 'msedge', headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] });
  try {
    ctx.setDefaultTimeout(10000);
    await ctx.addInitScript(siteOrigin => { if (location.origin === siteOrigin) localStorage.setItem('auth_session', '1'); }, origin);
    const unexpected = [];
    await ctx.route('**/api/v1/**', async route => {
      const name = new URL(route.request().url()).pathname.split('/v1/')[1];
      let data = { items: [] };
      if (name === 'auth/refresh') data = { access_token: 'fixture' };
      if (name === 'auth/me') data = { id: owner, username: 'fixture', display_name: '模拟成员', role: 'member' };
      if (name === 'educlient/grade-snapshot' && route.request().method() === 'GET') {
        data = { owner_id: owner, synced_at: null, grades: [], revision: 0 };
      } else if (name.startsWith('educlient/')) unexpected.push(name);
      return route.fulfill({ json: { success: true, data } });
    });
    let authenticated = false, needSso = true, mode = 'open', visits = 0, ssoVisits = 0, schoolStudent = 'TEST101';
    const jump = url => '<script>location.replace(' + JSON.stringify(url) + ')</script>';
    await ctx.route(/^https:\/\/(?:[\w-]+\.)*zstu\.edu\.cn\//, async route => {
      const u = new URL(route.request().url());
      let body;
      if (u.origin === sso) body = '<h1>刷脸认证</h1>即将开启摄像头<a href="https://webvpn.zstu.edu.cn/">完成模拟验证</a>';
      else if (u.origin === 'https://webvpn.zstu.edu.cn') {
        authenticated = true;
        body = '<a href="' + school + menu + '">教务</a>';
      } else if (u.pathname === menu) {
        body = !authenticated ? jump(sso + '/login') : needSso ? jump('/jwglxt/xtgl/login_slogin.html') : '<h1>我的教务</h1><a>刷脸登录</a>';
      } else if (u.pathname === '/jwglxt/xtgl/login_slogin.html') body = '<input id="yhm"><input id="mm"><button id="dl">登录</button>';
      else if (u.pathname === '/sso/jasiglogin') { needSso = false; ssoVisits++; body = jump(menu); }
      else if (u.pathname === course && route.request().method() === 'GET') {
        visits++;
        body = mode === 'open' ? catalogue : mode === 'closed' ? '对不起，当前不属于选课阶段，如有需要，请与管理员联系！' :
          mode === 'empty' ? '暂无可选课程' : '<h2>系统维护</h2>';
        if (schoolStudent) body += '<input type="hidden" name="xh" value="' + schoolStudent + '">';
      }
      if (body === undefined) { unexpected.push(u.pathname); return route.abort(); }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
    });
    const page = await ctx.newPage();
    await page.goto(site);
    const panel = page.locator(panelSelector);
    const connect = panel.getByRole('button', { name: '连接学校选课' });
    await connect.waitFor();
    assert.equal(visits, 0);
    const opening = ctx.waitForEvent('page');
    await connect.click();
    const official = await opening;
    await panel.getByText(/学校窗口完成验证/).waitFor();
    assert.equal(visits, 0);
    await official.getByText('完成模拟验证').click();
    const getRows = text => panel.getByRole('row').filter({ hasText: text });
    await panel.getByRole('button', { name: '通识课' }).click();
    await page.waitForFunction(() => document.querySelector('[data-enrollment-action=category]')?.getAttribute('aria-pressed') === 'true');
    assert.equal(ssoVisits, 1);
    assert.equal(visits, 1);
    await panel.getByRole('button', { name: '展开教学班' }).click();
    await getRows('甲班').waitFor();
    assert.equal(await getRows('乙班').getByRole('button').count(), 0);
    // 学校追加课程的链接在课程容器之外，必须从小站本人点击才能加载。
    await official.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<div id="innerContainer"><div id="more"><font><a href="#">点此查看更多</a></font></div></div>');
      document.querySelector('#more a').onclick = () => {
        const row = document.querySelector('#list tbody tr:last-child').cloneNode(true);
        row.cells[2].textContent = '追加丙班';
        document.querySelector('#list tbody').appendChild(row);
        document.querySelector('#more').remove();
        return false;
      };
    });
    const more = panel.getByRole('button', { name: '点此查看更多' });
    await more.waitFor();
    assert.equal(await getRows('追加丙班').count(), 0);
    await more.click();
    await getRows('追加丙班').waitFor();
    assert.equal(await more.count(), 0);
    assert.equal(await official.evaluate(() => window.calls), 0);
    await panel.getByLabel('在学校选课库查询').fill('甲老师');
    await page.evaluate(() => {
      window.searchUpdated = false;
      window.addEventListener('message', function watch(event) {
        if (event.data?.source !== 'furzl-enrollment-extension' || event.data.event !== 'view') return;
        window.searchUpdated = true;
        window.removeEventListener('message', watch);
      });
    });
    await panel.getByRole('button', { name: '查询学校课程' }).click();
    await official.waitForFunction(() => document.querySelector('#queries').textContent === '甲老师');
    await page.waitForFunction(() => window.searchUpdated);
    await panel.getByLabel('筛选当前列表').fill('周四');
    assert.equal(await getRows('甲班').count(), 0);
    await panel.getByLabel('筛选当前列表').fill('');
    const choose = () => getRows('甲班').getByRole('button', { name: '选择教学班' }).click();
    const confirm = () => panel.getByRole('button', { name: '确认选这个教学班' });
    await choose();
    await panel.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await official.evaluate(() => window.calls), 0);
    await choose();
    const oldId = await confirm().getAttribute('data-item');
    // Replace the native row with an identical-looking one while confirmation is pending.
    await official.evaluate(() => { const row = document.querySelector('#choose').closest('tr'); row.replaceWith(row.cloneNode(true)); });
    await confirm().waitFor({ state: 'hidden' });
    await choose();
    const currentId = await confirm().getAttribute('data-item');
    assert.notEqual(currentId, oldId);
    await confirm().evaluate((el, stale) => { el.dataset.item = stale; }, oldId);
    await confirm().click();
    await panel.getByText(/学校页面已变化/).waitFor();
    assert.equal(await official.evaluate(() => window.calls), 0);
    const other = await ctx.newPage();
    await other.goto(site);
    await other.getByRole('button', { name: '连接学校选课' }).waitFor();
    assert.equal(await other.locator(panelSelector).getByRole('row').count(), 0);
    await choose();
    await confirm().click();
    await official.getByText('确认选择该教学班？').waitFor();
    await panel.getByText(/处理当前提示/).waitFor();
    assert.equal(await official.evaluate(() => window.calls), 1);
    // The final school button exists only in this intercepted fixture.
    await official.getByRole('button', { name: '校方确认' }).click();
    await getRows('甲班').getByRole('cell', { name: '已选', exact: true }).first().waitFor();
    await panel.getByText('学校提示：选课成功').waitFor();
    assert.equal(await getRows('甲班').getByRole('button').count(), 0);
    assert.equal(await other.locator(panelSelector).getByRole('row').count(), 0);
    assert.equal(await official.evaluate(() => window.calls), 1);
    for (const [next, hint] of [['closed', '学校当前未开放选课。'], ['empty', '学校页面显示当前没有可选课程。'], ['unknown', /当前学校页面还没有可识别/]]) {
      mode = next;
      await official.reload();
      await panel.getByText(hint).waitFor();
      assert.equal(await panel.getByRole('button', { name: '选择教学班' }).count(), 0);
    }
    await official.close();
    await panel.getByText('学校窗口已关闭。').waitFor();
    mode = 'open';
    await panel.getByLabel('选课线路').selectOption('direct');
    const directTab = ctx.waitForEvent('page');
    await connect.click();
    const direct = await directTab;
    await panel.getByRole('button', { name: '通识课' }).waitFor();
    assert.equal(new URL(direct.url()).origin, 'https://jwglxt.zstu.edu.cn');
    const closed = direct.waitForEvent('close');
    await panel.getByRole('button', { name: '断开连接' }).click();
    await closed;
    await connect.waitFor();
    const worker = ctx.serviceWorkers()[0];
    await worker.evaluate(({ owner, origin }) => chrome.storage.local.set({ ['gradeGrant:' + origin]:
      { owner, binding: '0'.repeat(64), route: 'direct' } }), { owner, origin });
    schoolStudent = 'TEST101';
    await connect.click();
    await panel.getByText(/当前学校账号与本机绑定学号不符/).waitFor();
    assert.equal(await panel.getByRole('row').count(), 0);
    schoolStudent = '';
    await connect.click();
    await panel.getByRole('button', { name: '展开教学班' }).click();
    await getRows('甲班').getByRole('button', { name: '去学校确认选课' }).waitFor();
    assert.equal(await panel.getByRole('button', { name: '选择教学班' }).count(), 0);
    await panel.getByRole('button', { name: '断开连接' }).click();
    assert.deepEqual(unexpected, []);
    console.log('PASS: MFA and SSO, both routes, category, search, sections, disabled/full class, cancel, stale target, one confirmed choice, official result, site isolation, closed/empty/unknown, disconnect; no server enrollment calls');
  } finally { await ctx.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
