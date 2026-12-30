// Use local Vite on localhost:5173 with playwright-core on NODE_PATH.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');

const site = process.env.EDU_TEST_ORIGIN || 'http://localhost:5173';
const school = 'https://jwglxt-443.webvpn.zstu.edu.cn';
const sso = 'https://sso-443.webvpn.zstu.edu.cn';
const academicLogin = '/jwglxt/xtgl/login_slogin.html';
const academicSso = '/sso/jasiglogin';
const menu = '/jwglxt/xtgl/index_initMenu.html';
const grades = '/jwglxt/cjcx/cjcx_cxDgXscj.html';
const extension = path.resolve(__dirname, '..');
const saved = new Map();
const owner = 'b3a33cdd-427d-477c-a652-a824510647e7';
let user = owner;
let writes = 0;
async function stubSite(ctx) {
  await ctx.addInitScript(origin => { if (location.origin === origin) localStorage.setItem('auth_session', '1'); }, site);
  await ctx.route('**/api/v1/**', async route => {
    const name = new URL(route.request().url()).pathname.split('/v1/')[1];
    let data = { items: [] };
    if (name === 'auth/refresh') data = { access_token: 'fixture' };
    if (name === 'auth/me') data = { id: user, username: 'fixture', display_name: '测试', role: 'member' };
    if (name === 'educlient/grade-snapshot') {
      data = saved.get(user) || { owner_id: user, revision: 0, synced_at: null, grades: [] };
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON();
        assert.equal(body.owner_id, user);
        assert.equal(body.base_revision, data.revision);
        assert.match(body.school_binding, /^[a-f\d]{64}$/);
        assert.ok(!JSON.stringify(body).includes('20250042'));
        data = { owner_id: user, revision: data.revision + 1, synced_at: new Date().toISOString(), grades: body.grades };
        saved.set(user, data);
        writes++;
      }
    } else assert.ok(!name.startsWith('educlient/'), 'no legacy backend login');
    return route.fulfill({ json: { success: true, data } });
  });
}
(async () => {
  const channel = process.env.EDU_TEST_CHANNEL || 'msedge';
  const ctx = await chromium.launchPersistentContext('', { channel, headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] });
  try {
    ctx.setDefaultTimeout(10000);
    await stubSite(ctx);
    let authenticated = true, challengeAtMenu = false, mode = 'normal', schoolUser = '20250042', menuVisits = 0;
    let needsAcademicLogin = false, ssoReturnsToLogin = false, verifyOnLogin = false;
    let ssoVisits = 0, firstSsoTab;
    const html = (route, body) => route.fulfill({ contentType: 'text/html; charset=utf-8', body });
    await ctx.route(/^https:\/\/(?:[\w-]+\.)*zstu\.edu\.cn\//, async route => {
      const u = new URL(route.request().url());
      if (u.origin === sso) return html(route, '<h1>刷脸认证</h1>即将开启摄像头<a href="https://webvpn.zstu.edu.cn/">完成测试验证</a>');
      if (u.origin === 'https://webvpn.zstu.edu.cn') {
        authenticated = true;
        return html(route, '<a href="' + school + menu + '">教务系统</a>');
      }
      if (u.origin === school && u.pathname === academicLogin) {
        return html(route, '<h1>用户登录</h1><input id="yhm"><input id="mm" type="text" placeholder="密码"><button id="dl">登 录</button>' +
          (verifyOnLogin ? '<dialog open>请完成身份验证<input autocomplete="one-time-code"><button onclick="this.parentElement.remove()">完成校方验证</button></dialog>' : ''));
      }
      if (u.origin === school && u.pathname === academicSso) {
        ssoVisits++;
        firstSsoTab ??= route.request().frame().page();
        needsAcademicLogin = ssoReturnsToLogin;
        return html(route, '<script>location.replace("' + (ssoReturnsToLogin ? academicLogin : menu) + '")</script>');
      }
      if (u.pathname === menu) {
        menuVisits++;
        if (!authenticated) return html(route, '<script>location.replace("' + sso + '/login")</script>');
        if (needsAcademicLogin) return html(route, '<script>location.replace("' + academicLogin + '")</script>');
        return html(route, '<h1>我的教务</h1><a>刷脸登录</a><input type="password" style="visibility:hidden">' +
          (challengeAtMenu ? '<dialog open>请完成身份验证<button onclick="this.parentElement.remove()">继续测试</button></dialog>' : ''));
      }
      if (u.pathname === grades && route.request().method() === 'GET')
        return html(route, '<h1>学生成绩查询</h1><input type="hidden" name="xh" value="' + schoolUser + '">');
      if (u.pathname === grades && route.request().method() === 'POST') {
        const form = new URLSearchParams(route.request().postData());
        assert.equal(form.get('xnm'), '');
        assert.equal(form.get('xqm'), '');
        if (mode === 'pages' || mode === 'partial') {
          const page = Number(form.get('queryModel.currentPage'));
          if (page === 2 && mode === 'partial') return route.fulfill({ status: 503, body: '学校维护' });
          return route.fulfill({ json: { currentPage: page, totalPage: 2, totalResult: 2,
            items: [{ xh: schoolUser, kcmc: '分页模拟课' + page, cj: 80 }] } });
        }
        if (mode === 'invalid') return route.fulfill({ json: { code: '901', items: [] } });
        if (mode === 'empty') return route.fulfill({ json: { items: [] } });
        return route.fulfill({ json: { items: [{ xh: schoolUser, xnm: '2025', xqmmc: '第一学期', kcmc: '模拟课', cj: 0, xf: 2, jd: 0 }] } });
      }
      return route.abort();
    });
    const page = await ctx.newPage();
    await page.goto(site + '/educlient');
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    const popups = () => worker.evaluate(async () => (await chrome.windows.getAll({ windowTypes: ['popup'] })).length);
    const manual = page.getByRole('button', { name: '立即同步' });
    await page.getByLabel('本人学号').fill('20250042');
    assert.equal(menuVisits, 0);
    await page.getByRole('button', { name: '在此浏览器开启自动同步' }).click();
    await page.getByText('1 条成绩 · 平均分 0.00 · 加权平均绩点 0.00').waitFor();
    assert.equal(writes, 1);
    assert.equal(await popups(), 0);

    const autoWrite = page.waitForResponse(r => r.url().endsWith('grade-snapshot') && r.request().method() === 'PUT');
    await page.goto(site + '/');
    await autoWrite;
    assert.equal(writes, 2);
    assert.equal(await popups(), 0);

    authenticated = false;
    needsAcademicLogin = true;
    const opening = ctx.waitForEvent('page');
    await page.goto(site + '/educlient');
    const popup = await opening;
    await page.getByText(/学校要求本人验证/).waitFor();
    await popup.getByText('刷脸认证').waitFor();
    await page.waitForFunction(() => document.body.innerText.includes('模拟课'));
    await page.clock.install();
    await page.clock.fastForward(180000);
    assert.equal(popup.isClosed(), false);
    assert.equal(await popups(), 1);
    assert.equal(writes, 2);
    const verified = page.waitForResponse(r => r.url().endsWith('grade-snapshot') && r.request().method() === 'PUT');
    await popup.getByRole('link').click();
    await verified;
    assert.equal(firstSsoTab, popup);
    assert.equal(ssoVisits, 1);
    await popup.close();
    assert.equal(writes, 3);

    // A genuine challenge on the academic page stays visible. If SSO then
    // sends us back to the same form, the user keeps control without a loop.
    needsAcademicLogin = true;
    verifyOnLogin = true;
    ssoReturnsToLogin = true;
    const nextWindow = ctx.waitForEvent('page');
    await manual.click();
    const blocked = await nextWindow;
    await blocked.getByRole('button', { name: '完成校方验证' }).waitFor();
    await page.getByText(/学校要求本人验证/).waitFor();
    assert.equal(ssoVisits, 1);
    verifyOnLogin = false;
    const returnedToLogin = blocked.waitForRequest(req => new URL(req.url()).pathname === academicLogin);
    await blocked.getByRole('button', { name: '完成校方验证' }).click();
    await returnedToLogin;
    await blocked.getByRole('button', { name: '登 录' }).waitFor();
    await page.getByText(/学校要求本人验证/).waitFor();
    assert.equal(ssoVisits, 2);
    assert.equal(writes, 3);
    await blocked.close();
    await page.getByText(/学校窗口已关闭/).waitFor();
    needsAcademicLogin = false;
    ssoReturnsToLogin = false;

    challengeAtMenu = true;
    const openMenu = ctx.waitForEvent('page');
    await manual.click();
    const protectedMenu = await openMenu;
    await protectedMenu.getByRole('button', { name: '继续测试' }).waitFor();
    await page.getByText(/学校要求本人验证/).waitFor();
    await protectedMenu.close();
    await page.getByText(/学校窗口已关闭/).waitFor();
    challengeAtMenu = false;
    schoolUser = '20259999';
    await manual.click();
    await page.getByText(/无法确认当前教务学号/).waitFor();
    assert.equal(writes, 3);
    schoolUser = '20250042';
    mode = 'invalid';
    await manual.click();
    await page.getByText(/同步未完成/).waitFor();
    await page.getByText('模拟课').waitFor();
    assert.equal(writes, 3);
    assert.equal(await popups(), 0);

    user = '8a497bf1-ae09-413d-8f9f-26708424cfc1';
    const visits = menuVisits;
    await page.reload();
    await page.getByRole('region', { name: '我的成绩' }).getByText(/^暂无成绩。/).waitFor();
    await page.getByRole('button', { name: '在此浏览器开启自动同步' }).waitFor();
    assert.equal(await page.getByText('模拟课').count(), 0);
    assert.equal(visits, menuVisits);
    user = owner;
    const mobile = await chromium.launch({ channel, headless: true });
    try {
      const phone = await mobile.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
      await stubSite(phone);
      const screen = await phone.newPage();
      await screen.goto(site + '/educlient');
      await screen.getByText('模拟课').waitFor();
      await screen.getByText(/上次同步/).waitFor();
      assert.equal(menuVisits, visits);
    } finally { await mobile.close(); }

    mode = 'empty';
    await page.reload();
    // The previous user switched accounts. Returning does not silently restore
    // an old authorization or start a new grade query.
    await page.getByRole('button', { name: '在此浏览器开启自动同步' }).waitFor();
    assert.equal(menuVisits, visits);
    const session = page.locator('#school-session').first();
    if (!await session.evaluate(el => el.open)) await session.locator('summary').click();
    await session.locator('button[data-school-session="connect"]').click();
    await session.getByText('上次验证通过').waitFor();
    await page.getByLabel('本人学号').fill('20250042');
    await page.getByRole('button', { name: '在此浏览器开启自动同步' }).click();
    await page.getByText('所选学年和学期暂无成绩。').waitFor();
    assert.equal(writes, 4);
    mode = 'pages';
    await manual.click();
    await page.getByText('分页模拟课2').waitFor();
    assert.equal(writes, 5);
    mode = 'partial';
    await manual.click();
    await page.getByText(/同步未完成/).waitFor();
    await page.getByText('分页模拟课2').waitFor();
    assert.equal(writes, 5);
    await page.getByRole('button', { name: '关闭本机自动同步' }).click();
    await page.getByRole('button', { name: '在此浏览器开启自动同步' }).waitFor();
    const endVisits = menuVisits;
    await page.reload();
    await page.getByRole('button', { name: '在此浏览器开启自动同步' }).waitFor();
    assert.equal(menuVisits, endVisits);
    console.log('PASS: opt-in, homepage auto-sync without popup, real challenge promotes same tab, verification wait, private account/identity isolation, mobile snapshot, rejected payload, empty verified result, opt-out');
  } finally { await ctx.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
