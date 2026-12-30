// Fresh, headless profile. Every request is intercepted, including the fake
// school's HttpOnly session cookie. No user profile, Vite or server is needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright-core');

const extension = path.resolve(__dirname, '..');
// Android wraps the same script locally, including on repeated checks of the same document.
const menuSource = fs.readFileSync(path.join(extension, 'school-menu.js'), 'utf8');
const vm = require('node:vm');
const doc = vm.createContext({ document: { readyState: 'loading' } });
for (const feature of ['schedule', 'enrollment']) {
  assert.equal(vm.runInContext(`(() => {\n${menuSource}\nreturn readSchoolMenu(${JSON.stringify(feature)});\n})()`, doc), 'pending');
}
const school = 'https://jwglxt-443.webvpn.zstu.edu.cn';
const campus = 'https://jwglxt.zstu.edu.cn';
const menu = '/jwglxt/xtgl/index_initMenu.html';
const enroll = '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html';
const profile = '/jwglxt/xsxxxggl/xsgrxxwh_cxXsgrxx.html';
const plan = '/jwglxt/jxzxjhgl/jxzxjhxxwh_cxJxzxjhxxwhIndex.html';
const grades = '/jwglxt/cjcx/cjcx_cxDgXscj.html';
const schedule = '/jwglxt/kbcx/xskbcx_cxXskbcxIndex.html';
const owner = 'fixture-person';
const site = 'http://127.0.0.1:5173';
const alt = 'http://localhost:5173';
const fixture = `
  <button data-school-session="connect">connect</button>
  <button data-school-session="probe">probe</button>
  <button data-school-session="forget">forget</button>
  <button data-enrollment-id="${randomUUID()}" data-enrollment-action="open" data-read-only="true"
    data-owner="${owner}" data-route="webvpn">enrollment</button>
  <button data-plan-sync data-plan-id="${randomUUID()}" data-plan-owner="${owner}" data-plan-route="webvpn">plan</button>
  <button data-grade-permission="enable">enable grades</button>
  <script>
    window.received = [];
    window.addEventListener('message', e => {
      if (e.origin === location.origin && e.data?.source?.startsWith('furzl-')) received.push(e.data);
    });
    document.addEventListener('click', () => {
      if (window.next) window.postMessage(next, location.origin);
      window.next = null;
    });
  </script>`;

(async () => {
  const ctx = await chromium.launchPersistentContext('', {
    channel: process.env.EDU_TEST_CHANNEL || 'msedge', headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
  });
  try {
    ctx.setDefaultTimeout(10000);
    let student = 'TEST001', logins = 0, challenges = 0, menuIdentity = true;
    let offline = false, degraded = false;
    const visits = [], writes = [];
    const html = (route, body, headers) => route.fulfill({ contentType: 'text/html; charset=utf-8', body, headers });
    await ctx.route('**/*', async route => {
      const request = route.request();
      const { origin, pathname } = new URL(request.url());
      if (request.method() !== 'GET') {
        if (origin === school && pathname === grades && request.method() === 'POST') {
          visits.push('grade-query');
          return route.fulfill({ json: { items: [{ xh: student, kcmc: 'fixture', cj: 75 }] } });
        }
        writes.push(pathname);
        return route.abort();
      }
      if ((origin === site || origin === alt) && ['/educlient', '/account/settings'].includes(pathname)) return html(route, fixture);
      if (origin === campus && pathname === menu) {
        visits.push('direct-menu');
        return html(route, '<h1>我的教务</h1><input type="hidden" name="xh" value="' + student + '">');
      }
      if (origin !== school) return route.abort();
      if (offline && pathname === menu) return route.abort('connectionfailed');
      if (pathname === '/fixture-login') {
        logins++;
        return html(route, '<script>location.replace("' + menu + '")</script>', {
          'Set-Cookie': 'fixture_auth=1; Path=/; Secure; HttpOnly; SameSite=Lax',
        });
      }
      if (!(await request.headerValue('cookie'))?.includes('fixture_auth=1')) {
        challenges++;
        return html(route, '<input type="password"><a href="/fixture-login">finish verification</a>');
      }
      visits.push(pathname);
      const identity = '<input type="hidden" name="xh" value="' + student + '">';
      if (pathname === menu && visits.length === 1) return html(route, identity +
        '<div id="notice">信息查询 · 自主选课<button onclick="this.parentElement.remove()">已阅读</button></div>' +
        '<button aria-label="退出"></button><button>功能菜单</button>');
      if (pathname === menu) return html(route, '<h1>我的教务</h1>' + (menuIdentity ? identity : '') +
        '<nav hidden><a href="' + schedule + '?gnmkdm=N7000">个人课表查询</a>' +
        '<section><button>信息查询</button><a href="' + schedule + '?gnmkdm=N8001&bad=1">个人课表查询</a></section>' +
        '<a href="' + enroll + '?gnmkdm=N8002">自主选课</a><a href="' + plan + '?gnmkdm=N8003">教学执行计划</a>' +
        '<a href="' + grades + '?gnmkdm=N8004">学生成绩查询</a></nav>');
      if (request.resourceType() === 'fetch') {
        const index = [schedule, enroll, plan, grades].indexOf(pathname);
        const expected = '?gnmkdm=N800' + (index + 1) + '&layout=default';
        if (index < 0 || new URL(request.url()).search !== expected) return route.abort();
        if (degraded && pathname === schedule) return html(route, '<h1>尚在加载</h1>');
        if (degraded && pathname === enroll) return html(route, '<title>权限不足</title><h1>自主选课</h1>');
        if (degraded && pathname === plan) return html(route, '<input type="password"><h1>教学执行计划</h1>');
        return html(route, '<h1>' + ['个人课表查询','自主选课','教学执行计划','学生成绩查询'][index] + '</h1>' +
          '<script>fetch("/should-not-execute",{method:"POST"})</script>');
      }
      if (pathname === profile) return html(route, '<div id="col_zyh_id">测试</div>' +
        '<div id="col_njdm_id">2026</div><div id="col_xh">' + student + '</div>');
      if (pathname === grades) return html(route, '<h1>学生成绩查询</h1>' + identity);
      return html(route, identity + '<h1>fixture</h1>');
    });
    const page = await ctx.newPage();
    await page.goto(site + '/educlient');
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    const stored = () => worker.evaluate(() => chrome.storage.local.get(null));
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const send = data => page.evaluate(m => window.postMessage(m, location.origin), data);
    const waitMessage = async pattern => {
      const found = await page.waitForFunction(filter => received.find(m =>
        Object.entries(filter).every(([k, v]) => m[k] === v)), pattern);
      return found.jsonValue();
    };
    async function manage(type, status, user = owner, route = 'webvpn') {
      const m = { source: 'furzl-school-session-page', type, owner: user, id: randomUUID(), route };
      if (type === 'connect' || type === 'forget' || type === 'probe') {
        await page.evaluate(data => { window.next = data; }, m);
        await click(type);
      } else await send(m);
      const reply = await waitMessage({ source: 'furzl-school-session', event: 'state', owner: user, id: m.id, status });
      assert.deepEqual(Object.keys(reply).sort(), ['checkedAt', ...(type === 'probe' ? ['checks'] : []), 'event', 'id', 'keep', 'owner', 'probeReady', 'route', 'source', 'status', 'version']);
      return reply;
    }
    await send({ source: 'furzl-school-session-page', type: 'connect', owner, id: randomUUID(), route: 'webvpn' });
    assert.equal((await manage('state', 'none')).keep, false);
    assert.equal(challenges, 0);
    const opening = ctx.waitForEvent('page');
    const waiting = await manage('connect', 'waiting');
    const popup = await opening;
    await popup.getByRole('link', { name: 'finish verification' }).click();
    await popup.getByRole('button', { name: '已阅读' }).waitFor();
    await page.waitForFunction(id => received.filter(m => m.id === id && m.status === 'waiting').length >= 2, waiting.id);
    assert.equal(await page.evaluate(id => received.some(m => m.id === id && m.status === 'connected'), waiting.id), false);
    await popup.getByRole('button', { name: '已阅读' }).click();
    await waitMessage({ source: 'furzl-school-session', id: waiting.id, status: 'connected' });
    assert.equal(popup.isClosed(), false);
    const state = await manage('state', 'connected');
    assert.ok(state.keep && state.checkedAt > 0 && state.route === 'webvpn');
    assert.deepEqual(visits, [menu], 'connecting only checks the menu');
    await send({ source: 'furzl-school-session-page', type: 'probe', owner, id: randomUUID(), route: 'webvpn' });
    await manage('state', 'connected');
    assert.deepEqual(visits, [menu]);
    const probe = await manage('probe', 'connected');
    assert.deepEqual(probe.checks, { schedule: 'reached', enrollment: 'reached', curriculum: 'reached', grades: 'reached' });
    assert.deepEqual(visits, [menu, menu, schedule, enroll, plan, grades]);
    assert.equal(logins, 1);
    assert.deepEqual(writes, []);
    assert.equal((await stored())['gradeGrant:' + site], undefined);

    // Restart the site document, keep the school login. Reconnect should close
    // only its own temporary tab. The previous interactive window stays open.
    await page.reload();
    await manage('state', 'connected');
    await manage('connect', 'connected');
    assert.equal(popup.isClosed(), false);
    const reach = async (name, endpoint) => {
      const request = ctx.waitForEvent('request', req => req.url().startsWith(school + endpoint));
      await click(name);
      await request;
    };
    await reach('enrollment', enroll);
    await reach('plan', plan);
    const timetable = await ctx.newPage();
    await timetable.goto(school + schedule);
    const grant = { source: 'furzl-grades-page', owner, route: 'webvpn' };
    await page.evaluate(m => { window.next = m; }, { ...grant, type: 'enable', student });
    await click('enable grades');
    await waitMessage({ source: 'furzl-local-grades', event: 'state', enabled: true });
    await send({ ...grant, type: 'start', id: randomUUID() });
    await waitMessage({ source: 'furzl-local-grades', event: 'result' });
    for (const p of [enroll, plan, schedule, grades, 'grade-query']) assert.ok(visits.includes(p), p);
    assert.equal(logins, 1);
    assert.equal(challenges, 1);
    assert.ok(!JSON.stringify(await stored()).includes(student));

    // A network error leaves no school content script to report an outcome.
    // A fresh document sees the last successful check. A stale cancellation
    // cannot close anything; the correct timeout closes only the helper tab.
    const beforeTimeout = await stored();
    offline = true;
    const starting = ctx.waitForEvent('page');
    const failed = ctx.waitForEvent('requestfailed', req => req.url().startsWith(school + menu));
    const pending = await manage('connect', 'checking');
    const background = await starting;
    await failed;
    const other = await ctx.newPage();
    await other.goto(site + '/educlient');
    const bridge = { source: 'furzl-school-session-page', owner };
    await other.evaluate(m => window.postMessage(m, location.origin), { ...bridge, type: 'state', id: 'fresh' });
    await other.waitForFunction(() => received.some(m => m.id === 'fresh' && m.status === 'connected'));
    await other.close();
    await send({ ...bridge, type: 'cancel', id: randomUUID() });
    await manage('state', 'checking');
    assert.equal(background.isClosed(), false);
    const closed = background.waitForEvent('close');
    await send({ ...bridge, type: 'cancel', id: pending.id });
    await closed;
    offline = false;
    await page.reload();
    await manage('state', 'connected');
    assert.deepEqual(await stored(), beforeTimeout);
    assert.equal(popup.isClosed(), false);
    assert.equal(timetable.isClosed(), false);

    // Another small-site owner cannot inherit the previous association, grade
    // grant or outstanding schedule preview, even when school is still logged in.
    await worker.evaluate(() => chrome.storage.session.set({ pendingImport: { targetOrigin: location.origin } }));
    const visitsBefore = visits.length;
    assert.equal((await manage('state', 'changed', 'other-user')).keep, false);
    assert.equal((await stored())['gradeGrant:' + site], undefined);
    assert.deepEqual(await worker.evaluate(() => chrome.storage.session.get('pendingImport')), {});
    await page.locator('[data-plan-sync]').evaluate(btn => { btn.dataset.planOwner = 'other-user'; });
    await click('plan');
    await waitMessage({ source: 'furzl-curriculum-extension', event: 'error', reason: 'school-session' });
    assert.equal(visits.length, visitsBefore);
    assert.equal(popup.isClosed(), false);
    assert.equal(timetable.isClosed(), false);
    await manage('connect', 'connected', 'other-user');
    student = 'TEST002';
    await manage('connect', 'changed', 'other-user');
    await manage('connect', 'connected', 'other-user');
    degraded = true;
    const beforeExpiry = visits.length;
    const expired = await manage('probe', 'expired', 'other-user');
    assert.deepEqual(expired.checks, { schedule: 'unconfirmed', enrollment: 'blocked', curriculum: 'expired', grades: 'skipped' });
    assert.deepEqual(visits.slice(beforeExpiry), [menu, schedule, enroll, plan]);
    await manage('state', 'expired', 'other-user');
    degraded = false;
    await manage('forget', 'none', 'other-user');
    await manage('state', 'none', 'other-user');
    await manage('connect', 'connected', 'other-user');
    await manage('logout', 'changed', 'other-user');
    await manage('state', 'changed', owner);
    await page.goto(alt + '/account/settings');
    await manage('state', 'none');
    menuIdentity = false;
    await manage('connect', 'connected');
    assert.equal((await stored())['schoolSession:' + alt].binding, null);
    await page.goto(alt + '/educlient');
    await reach('plan', plan);
    assert.match((await stored())['schoolSession:' + alt].binding, /^[0-9a-f]{64}$/);
    student = 'TEST003';
    await click('plan');
    await waitMessage({ source: 'furzl-curriculum-extension', event: 'error', reason: 'identity' });
    await manage('state', 'changed');
    menuIdentity = true;
    await manage('connect', 'connected');
    await page.evaluate(m => { window.next = m; }, { ...grant, type: 'enable', student });
    await click('enable grades');
    await waitMessage({ source: 'furzl-local-grades', event: 'state', enabled: true });
    const beforeRouteChange = visits.length;
    const directState = await manage('connect', 'connected', owner, 'direct');
    assert.equal(directState.route, 'direct');
    await waitMessage({ source: 'furzl-local-grades', event: 'state', enabled: false });
    assert.equal((await stored())['gradeGrant:' + alt], undefined);
    await click('plan'); // Still configured for WebVPN, never use a stale route.
    await waitMessage({ source: 'furzl-curriculum-extension', event: 'error', reason: 'school-session' });
    assert.deepEqual(visits.slice(beforeRouteChange), ['direct-menu']);
    assert.equal(logins, 1);
    assert.equal(challenges, 1);
    assert.deepEqual(writes, []);
    console.log('PASS: one synthetic login, four entries, menu-only consent, timeout cancel and reload, owner + school + route changes, late profile identity, forget/logout, both loopback origins');
  } finally { await ctx.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
