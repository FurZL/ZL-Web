(() => {
  const menuPath = '/jwglxt/xtgl/index_initMenu.html';
  const gradesPath = '/jwglxt/cjcx/cjcx_cxDgXscj.html';
  const vpn = location.origin === 'https://webvpn.zstu.edu.cn';
  const menu = location.pathname === menuPath;
  const grades = location.pathname === gradesPath;
  // On sign-in pages only detect visible controls. Credentials and biometric data stay at school.
  let reportedLoginStep = '';
  let requested = [], started, pending;

  function shown(node) {
    if (node.closest('[hidden], [inert], [aria-hidden="true"]') || !node.getClientRects().length) return false;
    if (node.checkVisibility) return node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    return getComputedStyle(node).visibility === 'visible' && getComputedStyle(node).opacity !== '0';
  }

  function visible(selector) {
    return Array.from(document.querySelectorAll(selector)).some(shown);
  }

  function needsVerification(text) {
    if (visible('input[autocomplete=one-time-code],input[name=captcha]')) return true;
    // 校方公告可能带有菜单文字，需要本人阅读后再判断首页状态。
    if (menu && Array.from(document.querySelectorAll('button,a,[role=button]')).some(node =>
      shown(node) && (node.innerText?.trim() === '已阅读' || node.getAttribute('aria-label') === '已阅读'))) return true;
    const faceStep = /刷脸认证|人脸(?:识别|认证|验证)|刷脸登录/.test(text);
    const instruction = /(?:^|\n)\s*(?:请(?:您)?(?:先|继续)?|必须|需要|须)(?:先)?(?:进行|完成)?(?:人脸|刷脸|面部|身份|二次)(?:识别|验证|认证)(?:后|继续|以继续|[。！!，,：:\s]|$)/;
    return instruction.test(text) || (faceStep &&
      (/(?:^|\n)\s*(?:即将|正在)(?:为您)?(?:开启|打开|启动)摄像头/.test(text) || visible('video')));
  }

  function pageStudent() {
    const fields = document.querySelectorAll('input[type=hidden][name=xh], input[type=hidden]#xh');
    const ids = new Set(Array.from(fields, field => field.value.trim()).filter(Boolean));
    for (const m of document.body.innerText.matchAll(/(?:^|\s)学号\s*[:：]\s*([A-Za-z0-9-]{4,32})(?=\s|$)/g)) ids.add(m[1]);
    const [value = ''] = ids;
    if (ids.size > 1 || (value && !/^[A-Za-z0-9-]{4,32}$/.test(value))) return null;
    return value;
  }

  function ready(text) {
    if (vpn) return Array.from(document.querySelectorAll('a[href]')).some(a =>
      a.href.startsWith('https://jwglxt-443.webvpn.zstu.edu.cn/jwglxt/') && shown(a));
    if (menu) {
      if (visible('#cdNav,#navbar_container,a[href*="logout"],a[data-addtab]')) return true;
      const controls = Array.from(document.querySelectorAll('a,button,[role=button],h1,h2,h3,.navbar-brand')).filter(shown);
      const labels = controls.flatMap(node => [node.innerText, node.getAttribute('aria-label'), node.title])
        .filter(Boolean).map(value => value.trim());
      return labels.some(label => /我的教务|信息查询|学生成绩查询|选课报名|退出登录|注销登录/.test(label)) ||
        (labels.includes('退出') && labels.includes('功能菜单'));
    }
    return grades && (visible('#tabGrid,#xnm,#xqm,#search_go') || /学生成绩查询|学期成绩查询|学生个人成绩/.test(text));
  }

  function value(item, ...keys) {
    for (const key of keys) {
      const v = item[key];
      if (typeof v === 'number' || (typeof v === 'string' && v.trim())) return String(v).trim();
    }
    return '';
  }

  async function fetchPage(page) {
    const response = await fetch(gradesPath + '?doType=query&gnmkdm=N305005', {
      method: 'POST', credentials: 'same-origin', redirect: 'manual', cache: 'no-store',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
      body: new URLSearchParams({
        xnm: '', xqm: '', _search: 'false', nd: String(Date.now()),
        'queryModel.showCount': '5000', 'queryModel.currentPage': String(page),
        'queryModel.sortName': 'xnm,xqm,kch', 'queryModel.sortOrder': 'desc', time: '1',
      }),
    });
    if (response.type === 'opaqueredirect' || response.status === 401) {
      throw new Error('session');
    }
    if (!response.ok) throw new Error('query');
    const body = await response.text();
    if (body.trimStart().startsWith('<')) throw new Error('session');
    const payload = JSON.parse(body);
    const status = [payload.code, payload.status].filter(v => v != null && v !== '');
    if (!Array.isArray(payload.items) || payload.success === false || payload.error ||
        status.some(v => !['0', '200', 'success', 'ok', 'true'].includes(String(v).toLowerCase()))) throw new Error('query');
    if (payload.currentPage != null && Number(payload.currentPage) !== page && payload.items.length) throw new Error('query');
    return payload;
  }

  async function fetchAll() {
    const first = await fetchPage(1);
    const count = first.totalResult ?? first.totalCount;
    const pages = Math.max(1, Number(first.totalPage ?? 1));
    if (!Number.isInteger(pages) || pages > 100 || Number(count) > 5000) throw new Error('query');
    const items = first.items;
    const seen = new Set();
    if (pages > 1) seen.add(JSON.stringify(items));
    for (let page = 2; page <= pages; page++) {
      const part = await fetchPage(page);
      const key = JSON.stringify(part.items);
      if (!part.items.length || seen.has(key) || Number(part.totalPage ?? pages) !== pages ||
          items.length + part.items.length > 5000) throw new Error('query');
      seen.add(key);
      items.push(...part.items);
    }
    if (items.length > 5000 || (count != null && Number(count) !== items.length)) throw new Error('query');
    return items;
  }

  async function readGrades(account) {
    let result;
    try {
      const items = await fetchAll();
      const current = pageStudent();
      if (current === null) throw new Error('identity');
      const students = new Set([current, ...items.map(item => value(item, 'xh'))].filter(Boolean));
      if (!students.size && !account.menuVerified) throw new Error('identity');
      for (const student of students) {
        const data = new TextEncoder().encode(account.owner + '\n' + student);
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), b => b.toString(16).padStart(2, '0')).join('');
        if (hash !== account.binding) throw new Error('identity');
      }
      const rows = items.map(item => {
        if (!item || !value(item, 'kcmc')) throw new Error('query');
        return { year: value(item, 'xnmmc', 'xnm'), semester: value(item, 'xqmmc', 'xqm'),
          course_code: value(item, 'kch', 'kch_id'), course_name: value(item, 'kcmc'),
          credits: value(item, 'xf'), score: value(item, 'cj', 'bfzcj'), grade_point: value(item, 'jd') };
      });
      result = { rows };
    } catch (err) {
      result = { reason: ['session', 'identity'].includes(err.message) ? err.message : 'query' };
    }
    const next = await chrome.runtime.sendMessage({ type: 'GRADE_FINISHED', ...result });
    if (next?.url) location.assign(next.url);
  }

  // Parse the entry document in an inert template. No page scripts, form submissions,
  // grade queries, schedule capture or enrollment commands are part of this check.
  const markers = {
    schedule: ['#kbgrid_table_0,#kbgrid_table_1,#kbgrid_table,select[name=xnm],select[name=xqm]', /个人课表查询|学生课表查询/],
    enrollment: ['#contentBox,#nav_tab,#kklx,[id^=tab_kklx_],#kcmc,#yixuanBox', /自主选课|选课信息/],
    curriculum: ['#jxzxjh,#tab_kcxx,#zxjhyl', /教学执行计划|执行计划预览|课程信息/],
    grades: ['#tabGrid,#cjcx,#search_go,#xnm_chosen,#xqm_chosen', /成绩查询|学生个人成绩/],
  };

  async function checkEntry(kind, path) {
    if (!path) return 'missing';
    try {
      const target = new URL(path, location.origin);
      if (target.origin !== location.origin) return 'blocked';
      const response = await fetch(target, { method: 'GET', credentials: 'same-origin', mode: 'same-origin',
        cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(12000) });
      if (response.status === 401) return 'expired';
      if (!response.ok || response.url !== target.href || !response.headers.get('content-type')?.includes('text/html')) return 'blocked';
      const template = document.createElement('template');
      template.innerHTML = await response.text();
      const root = template.content;
      if (root.querySelector('input[type=password],input[name=captcha],input[autocomplete=one-time-code]')) return 'expired';
      const [selector, label] = markers[kind];
      const title = root.querySelector('title')?.textContent || '';
      if (/登录失效|请重新登录/.test(title)) return 'expired';
      if (/权限不足|访问提示|无权访问|系统异常|错误提示/.test(title)) return 'blocked';
      const heading = [...root.querySelectorAll('h1,h2,h3,h4,.navbar-brand,.panel-title,.page-header,.title,[role=heading]')]
        .some(n => label.test(n.textContent));
      if (root.querySelector(selector) || heading || (label.test(title) && root.querySelector('form,table,select'))) return 'reached';
      return 'unconfirmed';
    } catch { return 'unconfirmed'; }
  }

  async function proceed(entries) {
    const step = vpn ? 'GRADE_PORTAL' : menu ? 'GRADE_MENU' : 'GRADE_FILTERS';
    const student = menu ? pageStudent() : undefined;
    const reply = await chrome.runtime.sendMessage({ type: step, student, conflict: student === null, entries });
    if (menu && reply?.entries) {
      const checks = {};
      for (const kind of Object.keys(markers)) {
        if (!(await chrome.runtime.sendMessage({ type: 'GRADE_WATCH' }))?.probe) return;
        checks[kind] = Object.values(checks).includes('expired') ? 'skipped' : await checkEntry(kind, reply.entries[kind]);
      }
      await chrome.runtime.sendMessage({ type: 'GRADE_PROBE_DONE', checks });
      return;
    }
    if (reply?.url) location.assign(reply.url);
    else if (grades && reply?.binding) await readGrades(reply);
  }

  const observer = new MutationObserver(check);
  function check() {
    const text = document.body.innerText;
    const verification = needsVerification(text);
    const academicLogin = !verification && location.pathname === '/jwglxt/xtgl/login_slogin.html' &&
      visible('input#yhm') && visible('input#mm') && visible('#dl');
    if (academicLogin || verification || visible('input[type=password]')) {
      const step = academicLogin ? 'GRADE_ACADEMIC_LOGIN' : 'GRADE_NEEDS_USER';
      if (reportedLoginStep !== step) {
        reportedLoginStep = step;
        void chrome.runtime.sendMessage({ type: step }).then(reply => {
          if (reply?.url && reportedLoginStep === step && !needsVerification(document.body.innerText)) {
            location.replace(reply.url);
          }
        }).catch(() => {});
      }
      return;
    }
    reportedLoginStep = '';
    if (!ready(text)) return;
    const entries = {};
    if (menu && requested.length) {
      started ??= performance.now();
      for (const kind of requested) entries[kind] = readSchoolMenu(kind);
      if (Object.values(entries).some(v => v === 'pending' || v === 'missing-link') &&
          performance.now() - started < (requested.length > 1 ? 5000 : 900)) {
        clearTimeout(pending);
        pending = setTimeout(check, 300);
        return;
      }
    }
    clearTimeout(pending);
    observer.disconnect();
    void proceed(entries).catch(() => {});
  }
  chrome.runtime.sendMessage({ type: 'GRADE_WATCH' }).then(reply => {
    if (!reply?.watch) return;
    if (menu) requested = reply.probe ? Object.keys(markers) : reply.kind === 'session' ? [] : [reply.kind];
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    check();
  }).catch(() => {});
})();
