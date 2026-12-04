(() => {
  const menuPath = '/jwglxt/xtgl/index_initMenu.html';
  const gradesPath = '/jwglxt/cjcx/cjcx_cxDgXscj.html';
  const vpn = location.origin === 'https://webvpn.zstu.edu.cn';
  const menu = location.pathname === menuPath;
  const grades = location.pathname === gradesPath;
  // On sign-in pages only detect visible controls. Credentials and biometric data stay at school.
  let reportedLoginStep = '';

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
    const faceStep = /刷脸认证|人脸(?:识别|认证|验证)|刷脸登录/.test(text);
    const instruction = /(?:^|\n)\s*(?:请(?:您)?(?:先|继续)?|必须|需要|须)(?:先)?(?:进行|完成)?(?:人脸|刷脸|面部|身份|二次)(?:识别|验证|认证)(?:后|继续|以继续|[。！!，,：:\s]|$)/;
    return instruction.test(text) || (faceStep &&
      (/(?:^|\n)\s*(?:即将|正在)(?:为您)?(?:开启|打开|启动)摄像头/.test(text) || visible('video')));
  }

  function pageStudent() {
    const field = document.querySelector('input[type=hidden][name=xh], input[type=hidden]#xh');
    if (field?.value.trim()) return field.value.trim();
    return document.body.innerText.match(/(?:^|\s)学号\s*[:：]\s*([A-Za-z0-9-]{4,32})(?=\s|$)/)?.[1] || '';
  }

  function ready(text) {
    if (vpn) return Array.from(document.querySelectorAll('a[href]')).some(a =>
      a.href.startsWith('https://jwglxt-443.webvpn.zstu.edu.cn/jwglxt/') && shown(a));
    if (menu) return visible('#cdNav,#navbar_container,a[href*="logout"],a[data-addtab]') ||
      /我的教务|信息查询|学生成绩查询|选课报名|退出登录|注销登录/.test(text);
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
      const students = new Set([pageStudent(), ...items.map(item => value(item, 'xh'))].filter(Boolean));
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

  async function proceed() {
    const step = vpn ? 'GRADE_PORTAL' : menu ? 'GRADE_MENU' : 'GRADE_FILTERS';
    const reply = await chrome.runtime.sendMessage({ type: step, student: menu ? pageStudent() : undefined });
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
    observer.disconnect();
    void proceed().catch(() => {});
  }
  chrome.runtime.sendMessage({ type: 'GRADE_WATCH' }).then(reply => {
    if (!reply?.watch) return;
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    check();
  }).catch(() => {});
})();
