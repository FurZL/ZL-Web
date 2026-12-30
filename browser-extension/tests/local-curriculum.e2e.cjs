const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright-core');

const origin = process.env.EDU_TEST_ORIGIN || 'http://localhost:5173';
const site = origin + '/educlient';
const school = 'https://jwglxt-443.webvpn.zstu.edu.cn';
const sso = 'https://sso-443.webvpn.zstu.edu.cn';
const menu = '/jwglxt/xtgl/index_initMenu.html';
const profile = '/jwglxt/xsxxxggl/xsgrxxwh_cxXsgrxx.html';
const teaching = '/jwglxt/jxzxjhgl/jxzxjhxxwh_cxJxzxjhxxwhIndex.html';
const preview = '/jwglxt/jxzxjhgl/jxzxjhxxwh_cxDyJxzxjhxx.html';
const previewQuery = '?jxzxjhxx_id=FAKE01&dlbs=1&gnmkdm=N153505';
const curriculum = '/jwglxt/xsxy/xsxyqk_cxXsxyqkIndex.html';
const extension = path.resolve(__dirname, '..');
const owner = '00000000-0000-4000-8000-000000000119';
const notice = { term: '2025-1', title: '模拟选课通知', rounds: [], warnings: [], revision: 1,
  url: '', attachment_url: '', course_count: 3, updated_at: '2025-07-14T10:00:00Z' };
const sections = [0, 1, 2].map(i => ({
  id: String(i), code: '0020' + i, name: '模拟专业课' + i, group: '模拟班', credits: '2', teacher: '模拟教师',
  category: '专业课', campus: '模拟校区', location: '模拟教室', time: '', warning: '', audience: '',
  slots: [{ weekday: i, weeks: [1, 2], lesson_start: 1, lesson_end: 2, location: '模拟教室' }],
}));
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

// 可选的真实解析验证只走本机。常规回归既不读文件，也不需要后端。
const localFile = process.env.EDU_TEST_PLAN_PDF;
const localApi = process.env.EDU_TEST_PLAN_API;
let stage = 'configuration';

function localFixture() {
  if (!localFile && !localApi) return null;
  assert.ok(localFile && localApi && !/^[/\\]{2}/.test(localFile));
  const endpoint = new URL(localApi);
  assert.ok(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1' && endpoint.port &&
    !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
  const stat = fs.statSync(localFile);
  assert.ok(stat.isFile() && stat.size <= 10 * 1024 * 1024);
  const bytes = fs.readFileSync(localFile);
  assert.ok(bytes.subarray(0, 5).toString() === '%PDF-');
  return { endpoint, bytes };
}

function teachingPage(mode) {
  const withTab = mode !== 'pdf' && mode !== 'official';
  const updateFrame = mode === 'updated' || mode === 'cross-origin';
  const withCell = updateFrame || mode === 'verified';
  const code = withTab ? '3140' : 'm1';
  const options = withTab ? '<option value="5140">测试专业(留学生)(5140)</option><option value="3140">测试专业(3140)</option>'
    : '<option value="m1">测试专业</option>';
  const row = (major, number, key, link) => {
    const cell = (field, value, hide = false) => '<td aria-describedby="tabGrid_' + field + '"' +
      (hide ? ' hidden' : '') + '>' + value + '</td>';
    return '<tr class="jqgrow" id="' + (withCell ? number : key) + '">' +
      (withTab ? cell('cb', '<input type="checkbox" class="cbox">') : '') +
      (withCell ? cell('jxzxjhxx_id', key, true) : '') +
      (withTab ? cell('zyh_id', number, true) + cell('njmc', '2025级') + cell('zyh', number) + cell('dlbs', '1', true) : '') +
      cell('njdm', '2025') + cell('zymc', major) + cell('fjsc', link) + '</tr>';
  };
  const rows = row(withTab ? '测试专业(留学生)' : '其他专业', '5140', 'OTHER01', '<a href="/other.pdf">培养方案.pdf</a>') +
    row('测试专业', code, 'FAKE01', mode === 'pdf' ? '<a href="/plan.pdf">培养方案.pdf</a>' : '<span>无附件</span>');
  const src = (mode === 'cross-origin' ? 'https://jwglxt.zstu.edu.cn' : '') + preview +
    (mode === 'wrong-id' ? previewQuery.replace('FAKE01', 'OTHER01') : previewQuery);
  return '<div id="mainlyContent"><select id="nj_cx"><option value="">全选</option><option value="2025">2025</option></select>' +
    '<select id="zyh_id_cx"><option value="">全选</option>' + options + '</select>' +
    '<button onclick="searchResult()">查询</button><div id="gbox_tabGrid"><table id="tabGrid"><tbody></tbody></table></div></div>' +
    '<script>function searchResult(){if(nj_cx.value==="2025" && zyh_id_cx.value==="' + code + '")tabGrid.tBodies[0].innerHTML=' +
    JSON.stringify(rows) + '}</script>' + (!withTab ? '' : `
      <ul class="nav nav-tabs"><li class="tab_9"><a href="#" role="tab" data-toggle="tab">执行计划预览</a></li></ul>
      <script>
        const panel = document.getElementById('mainlyContent');
        if (${updateFrame}) panel.insertAdjacentHTML('beforeend', '<iframe id="jxzxjhFrame" src="about:blank"></iframe>');
        let selected = '';
        tabGrid.addEventListener('click', e => {
          const row = e.target.closest('tr.jqgrow');
          if (!row) return;
          selected = row.querySelector('[aria-describedby="tabGrid_jxzxjhxx_id"]')?.textContent || row.id;
          row.setAttribute('aria-selected', 'true');
          row.classList.add('ui-state-highlight');
          row.querySelector('.cbox').checked = true;
        });
        document.querySelector('[data-toggle=tab]').addEventListener('click', e => {
          e.preventDefault();
          if (selected !== 'FAKE01') return;
          const previous = panel.querySelector('#jxzxjhFrame');
          for (const child of [...panel.children]) if (child !== previous) child.remove();
          setTimeout(() => {
            const frame = previous || panel.appendChild(document.createElement('iframe'));
            frame.id = 'jxzxjhFrame';
            frame.src = ${JSON.stringify(src)};
          }, 300);
        });
      </script>`);
}

(async () => {
  assert.ok(['http://localhost:5173', 'http://127.0.0.1:5173'].includes(origin));
  const fixture = localFixture();
  stage = 'synthetic regression';
  const ctx = await chromium.launchPersistentContext('', { channel: process.env.EDU_TEST_CHANNEL || 'msedge', headless: true,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension] });
  try {
    ctx.setDefaultTimeout(16000);
    await ctx.addInitScript(siteOrigin => { if (location.origin === siteOrigin) localStorage.setItem('auth_session', '1'); }, origin);
    let importedPdf = 0;
    let authenticated = false;
    let mode = 'official';
    let schoolPdfGets = 0;
    let parsedCount = 0;
    let fallbackLoads = 0;
    const frameLoads = [];
    const previewReads = [];
    // 后注册的拦截器优先。仅允许本机 Vite 资源通过，拦截未模拟的所有外部请求。
    await ctx.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await ctx.route('**/api/v1/**', async route => {
      if (new URL(route.request().url()).origin !== origin) return route.abort();
      const name = new URL(route.request().url()).pathname.split('/v1/')[1];
      let data = { items: [] };
      if (name === 'auth/me') data = { id: owner, username: 'fixture', display_name: '测试成员', role: 'member' };
      if (name === 'auth/refresh') data = { access_token: 'test.' + btoa(JSON.stringify({ sub: owner })) + '.test' };
      if (name === 'educlient/grade-snapshot') data = { owner_id: owner, revision: 0, synced_at: null, grades: [] };
      if (name.startsWith('educlient/preselection/')) {
        assert.equal(route.request().method(), 'GET');
        if (name.endsWith('notices')) data = { items: [notice] };
        if (name.endsWith('catalog/2025-1')) data = { notice, courses: sections };
        if (name.endsWith('plan/2025-1')) data = { term: notice.term, owner_id: owner, revision: 0, courses: [], course_ids: [] };
      }
      if (name === 'educlient/curriculum-preview') {
        importedPdf++;
        assert.equal(route.request().method(), 'POST');
        const multipart = route.request().postDataBuffer();
        const contentType = route.request().headers()['content-type'];
        assert.match(contentType, /^multipart\/form-data;\s*boundary=/i);
        if (mode === 'verified' && fixture) {
          stage = 'local multipart validation';
          try {
            assert.ok(multipart.includes(fixture.bytes));
            const response = await fetch(fixture.endpoint, {
              method: 'POST', body: multipart, headers: { 'Content-Type': contentType },
              redirect: 'error', signal: AbortSignal.timeout(20000),
            });
            assert.ok(response.ok);
            const result = await response.json();
            assert.ok(result.success && Array.isArray(result.data?.courses));
            parsedCount = new Set(result.data.courses.map(c => c.code.trim().normalize('NFKC').toLowerCase())).size;
            assert.ok(parsedCount > 0);
            stage = 'local preview count';
            return route.fulfill({ json: result });
          } catch {
            return route.fulfill({ status: 422, json: { detail: '本地验证未通过' } });
          }
        }
        assert.ok(multipart.includes(Buffer.from(pdfData)));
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
      if (url.pathname === teaching) body = teachingPage(mode);
      if (url.pathname === preview) {
        // 浏览器会自动加载 iframe 文档。单独记录扩展发起的读取，不能把显示 PDF 视作已安全匹配。
        if (route.request().isNavigationRequest()) {
          frameLoads.push(mode);
          return route.fulfill({ contentType: 'application/pdf', body: pdfData });
        }
        previewReads.push(url.href);
        if (mode === 'expired') return route.fulfill({ contentType: 'text/html', body: '<h1>请重新登录</h1>' });
        if (mode === 'invalid') return route.fulfill({ contentType: 'application/pdf', body: 'not a PDF' });
        const matched = url.href === school + preview + previewQuery;
        return route.fulfill({ contentType: 'application/pdf', body:
          mode === 'verified' && matched && fixture ? fixture.bytes : pdfData });
      }
      if (url.pathname === curriculum) { fallbackLoads++; body = academic; }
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
    const navigation = page.getByRole('navigation', { name: '课表与教务' });
    const study = () => navigation.getByRole('button', { name: '学业', exact: true }).click();
    const preselect = () => navigation.getByRole('button', { name: '选课', exact: true }).click();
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
    await plan.getByRole('button', { name: '查看预选推荐' }).click();
    const suggested = page.locator('[aria-labelledby="course-suggestions-heading"]');
    await suggested.getByText('模拟专业课1', { exact: false }).waitFor();
    assert.equal(await suggested.locator('li').count(), 1);
    await suggested.getByRole('button', { name: '加入预选' }).click();
    await page.getByText('已预选 1 个教学班').waitFor();
    assert.equal(await suggested.locator('li').count(), 0);
    console.log('PASS: extension curriculum -> one eligible section -> unsaved selection');
    await study();
    mode = 'pdf';
    const openPdf = ctx.waitForEvent('page');
    await plan.getByRole('button', { name: '重新同步培养计划' }).click();
    const pdfPage = await openPdf;
    await plan.getByText('模拟学校 PDF 方案').waitFor();
    await plan.getByText(/1 门课程 · 学校培养计划 PDF/).waitFor();
    await preselect();
    await suggested.getByRole('button', { name: '去同步成绩' }).waitFor();
    await page.getByText('已预选 1 个教学班').waitFor();
    await study();
    assert.equal(schoolPdfGets, 1);
    assert.equal(importedPdf, 1);
    if (!pdfPage.isClosed()) await pdfPage.waitForEvent('close');
    console.log('PASS: real Edge extension bridge, verification resumes, school data/status/requirements, private browser cache, school PDF fetched and handed to existing parser');

    async function checkPreview(scenario, accepted, shouldFetch = accepted) {
      mode = scenario;
      stage = 'preview ' + scenario;
      const imports = importedPdf;
      const reads = previewReads.length;
      const fallbacks = fallbackLoads;
      await plan.getByRole('button', { name: '清除本机计划' }).click();
      const opening = ctx.waitForEvent('page');
      await plan.getByRole('button', { name: '从学校同步培养计划' }).click();
      const tab = await opening;
      const expected = !accepted ? /^3 门课程 · 学校学业明细/ :
        mode === 'verified' ? /^\d+ 门课程 · 学校培养计划 PDF/ : /^1 门课程 · 学校培养计划 PDF/;
      await plan.getByText(expected).waitFor({ timeout: 35000 });
      if (mode === 'verified') await plan.getByText(new RegExp('^' + parsedCount + ' 门课程 · 学校培养计划 PDF')).waitFor();
      if (!tab.isClosed()) await tab.waitForEvent('close');
      assert.ok(frameLoads.includes(scenario), scenario + ': missing iframe navigation');
      assert.deepEqual(previewReads.slice(reads), shouldFetch ? [school + preview + previewQuery] : []);
      assert.equal(importedPdf, imports + Number(accepted));
      assert.equal(fallbackLoads, fallbacks + Number(!accepted));
      assert.equal(schoolPdfGets, 1);
      await preselect();
      await page.getByText('已预选 1 个教学班').waitFor();
      await study();
    }
    await checkPreview('inserted', true);
    await checkPreview('updated', true);
    await checkPreview('wrong-id', false);
    await checkPreview('cross-origin', false);
    await checkPreview('expired', false, true);
    await checkPreview('invalid', false, true);
    console.log('PASS: delayed and reused preview, wrong ID, cross-origin, expired session and invalid PDF fallback');
    if (fixture) {
      await checkPreview('verified', true);
      stage = 'local reload';
      await page.reload();
      await plan.getByText(new RegExp('^' + parsedCount + ' 门课程 · 学校培养计划 PDF')).waitFor();
      console.log('PASS: loopback multipart parser and browser reload');
    }
  } finally { await ctx.close(); }
})().catch(err => {
  console.error(localFile || localApi ? 'FAIL: ' + stage : err);
  process.exitCode = 1;
});
