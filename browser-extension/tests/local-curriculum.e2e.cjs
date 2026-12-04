const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright-core');

const origin = process.env.EDU_TEST_ORIGIN || 'http://localhost:5173';
const site = origin + '/educlient';
const school = 'https://jwglxt-443.webvpn.zstu.edu.cn';
const sso = 'https://sso-443.webvpn.zstu.edu.cn';
const menu = '/jwglxt/xtgl/index_initMenu.html';
const profile = '/jwglxt/xsxxxggl/xsgrxxwh_cxXsgrxx.html';
const teaching = '/jwglxt/jxzxjhgl/jxzxjhxxwh_cxJxzxjhxxwhIndex.html';
const curriculum = '/jwglxt/xsxy/xsxyqk_cxXsxyqkIndex.html';
const extension = path.resolve(__dirname, '..');
const owner = '00000000-0000-4000-8000-000000000119';
const table = '<table><thead><tr><th>修读状态</th><th>课程号</th><th>课程名称</th><th>课程性质</th><th>学分</th><th>课程类别</th><th>建议修读学年</th><th>学期</th></tr></thead><tbody>' +
  ['已修', '未修', '在修'].map((status, i) => '<tr><td><div title="' + status + '"></div></td><td>0020' + i +
    '</td><td>模拟专业课' + i + '</td><td>必修课</td><td>2</td><td>专业课</td><td>2025-2026</td><td>1</td></tr>').join('') +
  '</tbody></table>';
const academic = '<ul><li id="limajor"><span>专业课 要求学分:6.0 获得学分:2.0 未获得学分:4.0</span>' +
  '<ul><li id="lirequired"><span>必修课 要求学分:6.0 获得学分:2.0 未获得学分:4.0</span>' +
  '<div id="kcxxrequired" class="more_con">' + table + '</div></li></ul></li></ul>';
const pdfData = '%PDF-1.4\n% curriculum-regression';
const pdfPlan = { title: '模拟学校 PDF 方案', courses: [
  { code: '00100', name: 'PDF 专业课程', scope: 'major', nature: 'required', credits: 2, module: '', page: 1, term: 1 },
], targets: {}, notes: [], warnings: [] };

(async () => {
  const ctx = await chromium.launchPersistentContext('', { channel: process.env.EDU_TEST_CHANNEL || 'msedge', headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] });
  try {
    ctx.setDefaultTimeout(16000);
    await ctx.addInitScript(siteOrigin => { if (location.origin === siteOrigin) localStorage.setItem('auth_session', '1'); }, origin);
    let importedPdf = 0;
    let authenticated = false;
    let mode = 'official';
    let schoolPdfGets = 0;
    await ctx.route('**/api/v1/**', async route => {
      const name = new URL(route.request().url()).pathname.split('/v1/')[1];
      let data = { items: [] };
      if (name === 'auth/me') data = { id: owner, username: 'fixture', role: 'member' };
      if (name === 'auth/refresh') data = { access_token: 'fixture' };
      if (name === 'educlient/grade-snapshot') data = { owner_id: owner, revision: 0, synced_at: null, grades: [] };
      if (name === 'educlient/curriculum-preview') {
        importedPdf++;
        assert.equal(route.request().method(), 'POST');
        assert.ok(route.request().postDataBuffer().includes(Buffer.from(pdfData)));
        data = pdfPlan;
      }
      return route.fulfill({ json: { success: true, data } });
    });
    await ctx.route(/^https:\/\/(?:[\w-]+\.)*zstu\.edu\.cn\//, async route => {
      const url = new URL(route.request().url());
      let body;
      if (url.origin === sso) body = '<h1>刷脸认证</h1>即将开启摄像头<a href="https://webvpn.zstu.edu.cn/">完成模拟验证</a>';
      if (url.origin === 'https://webvpn.zstu.edu.cn') {
        authenticated = true;
        body = '<a href="' + school + menu + '">教务</a>';
      }
      if (url.pathname === menu) body = authenticated ? '<h1>我的教务</h1>' :
        '<script>location.replace(' + JSON.stringify(sso + '/login') + ')</script>';
      if (url.pathname === profile) body = '<div id="col_xh">FIXTURE01</div><div id="col_njdm_id">2025级</div><div id="col_zyh_id">测试专业</div>';
      if (url.pathname === teaching) {
        const row = (major, link) => '<tr class="jqgrow"><td aria-describedby="tabGrid_njdm">2025</td>' +
          '<td aria-describedby="tabGrid_zymc">' + major + '</td><td aria-describedby="tabGrid_fjsc">' + link + '</td></tr>';
        body = '<select id="nj_cx"><option value="">全选</option><option value="2025">2025</option></select>' +
          '<select id="zyh_id_cx"><option value="">全选</option><option value="m1">测试专业</option></select>' +
          '<button onclick="searchResult()">查询</button><div id="gbox_tabGrid"><table id="tabGrid"><tbody></tbody></table></div><script>function searchResult(){' +
          'if(nj_cx.value==="2025" && zyh_id_cx.value==="m1")tabGrid.tBodies[0].innerHTML=' +
          JSON.stringify(row('其他专业', '<a href="/other.pdf">培养方案.pdf</a>') +
            row('测试专业', mode === 'pdf' ? '<a href="/plan.pdf">培养方案.pdf</a>' : '<span>无附件</span>')) + '}</script>';
      }
      if (url.pathname === curriculum) body = academic;
      if (url.pathname === '/plan.pdf') {
        schoolPdfGets++;
        return route.fulfill({ contentType: 'application/pdf', body: pdfData });
      }
      if (body !== undefined) return route.fulfill({ contentType: 'text/html; charset=utf-8', body });
      return route.abort();
    });
    const page = await ctx.newPage();
    await page.goto(site);
    const plan = page.locator('#curriculum');
    const opening = ctx.waitForEvent('page');
    await plan.getByRole('button', { name: '从学校同步培养计划' }).click();
    const schoolPage = await opening;
    await plan.getByText(/学校窗口完成登录或身份验证/).waitFor();
    await schoolPage.getByText('完成模拟验证').click();
    await plan.getByText(/3 门课程 · 学校学业明细/).waitFor();
    await plan.getByRole('row').filter({ hasText: '00200' }).getByText('已完成', { exact: true }).waitFor();
    await plan.getByRole('row').filter({ hasText: '00201' }).getByText('学校标记未修').waitFor();
    await plan.getByRole('row').filter({ hasText: '00202' }).getByText('学校标记在修').waitFor();
    await plan.getByText('必修 2 / 6 学分').waitFor();
    assert.equal(await plan.locator('#recommend-heading').count(), 1);
    assert.equal(await plan.locator('[aria-labelledby=recommend-heading]').getByText('模拟专业课2').count(), 0);
    assert.equal(importedPdf, 0);
    await schoolPage.close();
    await page.reload();
    await plan.getByText(/3 门课程 · 学校学业明细/).waitFor();
    mode = 'pdf';
    const openPdf = ctx.waitForEvent('page');
    await plan.getByRole('button', { name: '重新同步培养计划' }).click();
    const pdfPage = await openPdf;
    await plan.getByText('模拟学校 PDF 方案').waitFor();
    await plan.getByText(/1 门课程 · 学校培养计划 PDF/).waitFor();
    assert.equal(schoolPdfGets, 1);
    assert.equal(importedPdf, 1);
    if (!pdfPage.isClosed()) await pdfPage.waitForEvent('close');
    console.log('PASS: real Edge extension bridge, verification resumes, school data/status/requirements, private browser cache, school PDF fetched and handed to existing parser');
  } finally { await ctx.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
