(() => {
  const path = '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html';
  if (location.pathname !== path) return;

  const columns = {
    code: /^(课程代码|课程号|课程编号|课程编码|课号)$/, course: /^课程名(称)?$/,
    group: /^教学班(号|名|名称|代码|编号)?$/, teacher: /^(任课教师|授课教师|教师(姓名|名称)?|教学班教师)$/,
    time: /^(上课时间(及地点)?|时间地点)$/, location: /^(上课地点|教学地点|上课教室|教室|上课场地|场地|地点|场地名称)$/, campus: /^(上课|开课|所属)?校区$/,
    capacity: /^(容量|教学班容量|可选人数|人数上限)$/, taken: /^(已选人数|已选)$/,
    places: /^(余量|余数|剩余(容量|人数|名额)?)$/, state: /^(选课状态|状态|选中状态)$/,
  };
  const keys = new WeakMap();
  const submitted = new WeakMap();
  let current = new Map();
  let previous = '';
  let scheduled = false;
  let watching = false;
  let canSubmit = false;
  const schoolAccount = () => document.querySelector('input[type=hidden][name=xh],input[type=hidden]#xh')?.value.trim() || '';
  let linkedAccount;
  let cancelReview;
  let interaction = 0;
  const inputEvents = ['pointerdown', 'keydown', 'input', 'change'];
  const emptyMessage = /暂无(?:可选)?课程|没有符合条件的(?:课程|教学班)|无符合条件的记录/;

  function visible(el) {
    return el && !el.closest('[hidden],[aria-hidden=true],[inert]') && el.getClientRects().length > 0 &&
      (el.checkVisibility ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) :
        getComputedStyle(el).visibility === 'visible' && getComputedStyle(el).opacity !== '0');
  }
  function label(el) {
    return (el?.innerText || (el?.matches('input[type=button],input[type=submit]') ? el.value : '') || '')
      .replace(/\s+/g, ' ').trim().slice(0, 250);
  }
  function entry(el, signature, action, controls, field) {
    let item = keys.get(el);
    if (!item || item.signature !== signature || item.field !== field) {
      item = { id: crypto.randomUUID(), signature, field };
      keys.set(el, item);
    }
    controls.set(item.id, { el, action, field });
    return item.id;
  }
  function disabled(el) {
    return el.matches(':disabled') || !!el.closest('[aria-disabled=true],.disabled');
  }

  // Use displayed semester labels. An opaque xqm option value is not a semester number.
  function schoolTerm(text) {
    const years = new Set(), terms = new Set();
    const addYear = ([, year, end]) => years.add(end && +end !== +year + 1 ? 'ambiguous' : year);
    const addTerm = part => terms.add(Number(part) || '一二三'.indexOf(part) + 1);
    for (const el of document.querySelectorAll('select#xnm,select[name=xnm],select#xqm,select[name=xqm]')) {
      if (!visible(el.parentElement)) continue;
      for (const option of el.selectedOptions) {
        const value = option.textContent.replace(/\s/g, '');
        if (el.matches('#xnm,[name=xnm]')) {
          const year = value.match(/^(20\d\d)(?:[-~—–至](20\d\d))?(?:学年)?$/);
          if (year) addYear(year);
        } else {
          const session = value.match(/^第?([一二三123])(?:学期)?$/);
          if (session) addTerm(session[1]);
        }
      }
    }
    for (const match of text.matchAll(/(20\d\d)\s*[-~—–至]\s*(20\d\d)(?:\s*学年\s*|[ \t]*)第?\s*([一二三123])\s*学期/g)) {
      addYear(match);
      addTerm(match[3]);
    }
    if (years.has('ambiguous') || years.size > 1 || terms.size > 1) return 'ambiguous';
    return years.size && terms.size ? [...years][0] + '-' + [...terms][0] : '';
  }

  function collect() {
    const controls = new Map();
    const categories = [];
    const rows = [];
    const text = document.body.innerText;
    const term = schoolTerm(text);
    const dialog = Array.from(document.querySelectorAll('dialog[open],[role=dialog],.modal,.layui-layer-dialog,.bootbox')).find(visible);
    const alerts = Array.from(document.querySelectorAll('[role=alert],.alert,.toast')).filter(visible);
    const notice = [dialog, ...alerts].map(label).join(' ').match(/退选成功|退课成功|选课成功|选课失败|选课人数已满|名额已满|上课时间冲突|选课时间冲突|重复选课/)?.[0] || '';
    const closed = /当前不属于选课阶段|当前不在.{0,12}选课.{0,8}时间|不在选课开放时间|选课(?:尚未开始|未开始|已结束|未开放)|当前不是选课时间/.test(text) ||
      document.querySelector('input[type=hidden]#iskxk,input[type=hidden][name=iskxk]')?.value === '0';
    let search = '';
    if (closed || dialog || Array.from(document.querySelectorAll('input[type=password],input[autocomplete=one-time-code],input[name=captcha]')).some(visible)) {
      current = controls;
      return { categories, rows, state: closed ? 'closed' : 'school', notice, search, term };
    }
    const fields = Array.from(document.querySelectorAll('input[placeholder]')).filter(el =>
      visible(el) && !disabled(el) && !el.readOnly && /课程号|课程名称/.test(el.placeholder) && /教学班|教师/.test(el.placeholder));
    const buttons = Array.from(document.querySelectorAll('button,input[type=button],input[type=submit],a.btn')).filter(el =>
      visible(el) && !disabled(el) && /^(查询|搜索)$/.test(label(el)));
    if (fields.length === 1 && buttons.length === 1) {
      search = entry(buttons[0], interaction + ':' + fields[0].placeholder, 'search', controls, fields[0]);
    }
    for (const el of document.querySelectorAll('[onclick*="queryCourse("]')) {
      if (!visible(el) || disabled(el) || !/^\s*(?:return\s+)?queryCourse\(\s*this\s*,/.test(el.getAttribute('onclick'))) continue;
      const name = label(el);
      if (name) categories.push({ id: entry(el, name, 'category', controls), name,
        selected: !!el.closest('.active,[aria-selected=true]') });
    }
    for (const table of document.querySelectorAll('table')) {
      if (!visible(table)) continue;
      const tableRows = Array.from(table.rows);
      const header = tableRows.find(tr => Array.from(tr.cells).some(cell =>
        Object.values(columns).some(re => re.test(label(cell).replace(/\s/g, '')))));
      if (!header) continue;
      const headings = Array.from(header.cells, c => label(c).replace(/\s/g, ''));
      const indices = Object.fromEntries(Object.entries(columns).map(([key, re]) => [key, headings.findIndex(h => re.test(h))]));
      if (indices.course < 0 && indices.group < 0 && indices.teacher < 0) continue;
      const panel = table.closest('.panel');
      const title = label(panel?.querySelector('.panel-heading .panel-title,.panel-heading'));
      for (const tr of tableRows.slice(tableRows.indexOf(header) + 1)) {
        if (!visible(tr) || tr.cells.length !== headings.length || tr.closest('table') !== table || tr.querySelector('table')) continue;
        const row = Object.fromEntries(Object.entries(indices).map(([key, i]) => [key, label(tr.cells[i])]));
        if (headings[indices.time]?.includes('地点')) row.combinedTime = true;
        row.course ||= title;
        if (!row.course && !row.group) continue;
        const buttons = Array.from(tr.querySelectorAll('button,a,input[type=button],input[type=submit],.btn')).filter(visible);
        const choose = buttons.find(el => /^(选课|选择|选定)$/.test(label(el)));
        const selected = buttons.some(el => /^(退选|退课|已选)$/.test(label(el))) || /^(已选|已选中|选课成功)$/.test(row.state);
        const full = /^(已满|满额|容量已满|人数已满)$/.test(row.state) || row.places === '0' ||
          (/^\d+$/.test(row.capacity) && /^\d+$/.test(row.taken) && Number(row.taken) >= Number(row.capacity));
        const restricted = /不可选|不允许|未开放|待审核|已申请|冲突/.test(row.state);
        const identity = JSON.stringify([row.code, row.course, row.group, row.teacher, row.time,
          tr.id, tr.dataset, choose?.id, choose?.getAttribute('onclick'), choose?.getAttribute('href'), choose?.dataset]);
        const pending = choose && submitted.get(choose) === identity;
        const available = choose && !selected && !full && !restricted && !disabled(choose) && !pending;
        row.state = selected ? '已选' : full ? '已满' : pending ? '已请求，请核对学校结果' :
          row.state || (choose ? available ? '可选' : '暂不可选' : '');
        // Only the unambiguous school button can submit a class. Other controls open in the school tab.
        const action = available ? (canSubmit && label(choose) === '选课' && row.group ? 'enroll' : 'locate') : '';
        row.id = entry(choose || tr, JSON.stringify([identity, row]), action, controls);
        if (action === 'enroll') controls.get(row.id).identity = identity;
        rows.push({ ...row, action });
      }
    }
    // Some categories show a course heading before its teaching classes.
    for (const el of document.querySelectorAll('.panel-heading [data-toggle=collapse],.panel-title a[href^="#"]')) {
      const name = label(el);
      if (!visible(el) || !name || el.getAttribute('aria-expanded') === 'true') continue;
      const ref = el.getAttribute('data-target') || el.getAttribute('href');
      const collapsible = ref?.startsWith('#') && document.getElementById(ref.slice(1))?.classList.contains('panel-collapse');
      const id = entry(el, name, collapsible ? 'expand' : 'locate', controls);
      rows.push({ id, course: name, group: '', code: '', teacher: '', time: '', capacity: '', taken: '', places: '',
        state: '可查看教学班', action: collapsible ? 'expand' : 'details' });
    }
    const empty = emptyMessage.test(text);
    const state = rows.length ? 'open' : empty ? 'empty' : categories.length || search ? 'category' : 'unknown';
    current = controls;
    return { categories, rows, state, notice, search, term };
  }
  function sameAccount() {
    if (!watching) return false;
    if (schoolAccount() === linkedAccount) return true;
    stop();
    void chrome.runtime.sendMessage({ type: 'ENROLL_LEAVING', reason: 'account-changed' }).catch(() => {});
    return false;
  }
  function publish(force = false) {
    if (!sameAccount()) return;
    const view = collect();
    const serialized = JSON.stringify(view);
    if (!force && serialized === previous) return;
    previous = serialized;
    void chrome.runtime.sendMessage({ type: 'ENROLL_VIEW', view }).catch(() => {});
  }
  function queue() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; publish(); }, 100);
  }

  function fillQuery(field, value) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function interrupt(event) {
    if (!event.isTrusted) return;
    // Invalidate the search id even if the user intervenes between two queries.
    interaction++;
    cancelReview?.();
    queue();
  }

  function loading() {
    return Array.from(document.querySelectorAll('[aria-busy=true],.loading,.layui-layer-loading,.blockUI')).some(visible) ||
      /正在(?:加载|查询)|加载中|查询中/.test(document.body.innerText);
  }

  function reviewGuard(m, view, target) {
    if (!sameAccount() || location.pathname !== path ||
        view.state === 'closed' || view.state === 'school' ||
        /(?:操作|请求|查询|访问)(?:过于|太)?频繁|请勿频繁|系统繁忙|登录已失效|请重新登录|请输入验证码|访问受限/.test(document.body.innerText)) return 'blocked';
    if (view.term !== m.schoolTerm || (view.term && view.term !== m.term)) return 'term';
    if (!target || target.action !== 'search' || !view.search || view.search !== m.item ||
        current.get(view.search)?.field !== target.field ||
        view.categories.filter(c => c.selected).map(c => c.id).join(',') !== m.category) return 'changed';
    return '';
  }

  // One query only. Ignore unrelated mutations, especially a keyword echo above the old table.
  function review(m, respond) {
    const fail = reason => respond({ ok: false, reason });
    if (cancelReview || typeof m.query !== 'string' || !m.query || m.query.length > 100 ||
        m.query.trim() !== m.query || /[\x00-\x1f\x7f]/.test(m.query) || !/^20\d\d-[123]$/.test(m.term)) return fail('changed');
    const before = collect();
    const target = current.get(m.item);
    const reason = reviewGuard(m, before, target);
    if (reason || loading()) return fail(reason || 'blocked');
    fillQuery(target.field, m.query);
    // Input/change handlers may have replaced the search control or opened a school prompt.
    const initial = collect();
    const changed = reviewGuard(m, initial, target);
    if (changed || target.field.value !== m.query || loading()) return fail(changed || 'changed');
    const node = row => {
      const el = current.get(row.id).el;
      return el.closest('tr')?.cells[0] || el;
    };
    // A live seat counter or disabled button on an old row is not evidence of a new result.
    const identity = r => JSON.stringify([r.code, r.group, r.course, r.teacher, r.time, r.location, r.campus]);
    const old = new Map(initial.rows.map(row => [node(row), identity(row)]));
    let settle, emptyUpdated = initial.state !== 'empty';
    const timeout = setTimeout(() => finish({ ok: false, reason: 'timeout' }), 9000);
    function cancel() { finish({ ok: false, reason: 'changed' }); }
    function finish(reply) {
      if (cancelReview !== cancel) return;
      cancelReview = undefined;
      results.disconnect();
      clearTimeout(timeout);
      clearTimeout(settle);
      respond(reply);
    }
    function check() {
      if (loading()) return;
      const view = collect();
      const reason = reviewGuard(m, view, target);
      if (reason || target.field.value !== m.query) return finish({ ok: false, reason: reason || 'changed' });
      const fresh = row => old.get(node(row)) !== identity(row);
      const rows = view.rows.filter(row => row.code === m.query);
      if (view.state === 'empty' ? !emptyUpdated : !view.rows.some(fresh) || !rows.every(fresh)) return;
      finish({ ok: true, rows, term: view.term });
    }
    const results = new MutationObserver(records => {
      if (!emptyUpdated) emptyUpdated = records.some(r => r.type === 'characterData' ? emptyMessage.test(r.target.data) :
        Array.from(r.addedNodes).some(n => emptyMessage.test(n.textContent)));
      clearTimeout(settle);
      settle = setTimeout(check, 450);
    });
    cancelReview = cancel;
    results.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['hidden', 'aria-hidden', 'aria-busy', 'disabled', 'class', 'style', 'open'] });
    target.el.click();
  }

  const observer = new MutationObserver(queue);
  async function start() {
    const student = schoolAccount();
    const reply = await chrome.runtime.sendMessage({ type: 'ENROLL_DOCUMENT', student }).catch(() => null);
    if (!reply?.watch) return;
    linkedAccount = student;
    for (const name of inputEvents) document.addEventListener(name, interrupt, true);
    watching = true;
    canSubmit = reply.canSubmit;
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-hidden', 'disabled', 'aria-disabled', 'aria-expanded', 'aria-selected', 'value'] });
    publish(true);
  }
  function stop() {
    cancelReview?.();
    linkedAccount = undefined;
    for (const name of inputEvents) document.removeEventListener(name, interrupt, true);
    watching = false;
    observer.disconnect();
    current.clear();
  }
  window.addEventListener('pagehide', () => {
    if (!watching) return;
    stop();
    void chrome.runtime.sendMessage({ type: 'ENROLL_LEAVING' }).catch(() => {});
  });
  window.addEventListener('pageshow', e => { if (e.persisted) void start(); });
  chrome.runtime.onMessage.addListener((m, sender, respond) => {
    if (m?.type === 'ENROLL_STOP') { stop(); respond({ ok: true }); return; }
    if (m?.type !== 'ENROLL_CONTROL' || !watching) return;
    if (m.action === 'review') { review(m, respond); return true; }
    if (m.action !== 'refresh') cancelReview?.();
    publish(m.action === 'refresh');
    if (m.action === 'refresh') { respond({ ok: true }); return; }
    const target = current.get(m.item);
    if (!target || target.action !== m.action || !visible(target.el) || disabled(target.el)) { respond({ ok: false }); return; }
    if (m.action === 'search') {
      if (typeof m.query !== 'string' || m.query.length > 100) { respond({ ok: false }); return; }
      fillQuery(target.field, m.query);
      target.el.click();
      queue();
    } else if (m.action === 'category' || m.action === 'expand') { target.el.click(); queue(); }
    else if (m.action === 'enroll') {
      submitted.set(target.el, target.identity);
      respond({ ok: true });
      target.el.click();
      queue();
      return;
    } else if (m.action === 'locate') {
      target.el.scrollIntoView({ block: 'center' });
      target.el.focus({ preventScroll: true });
      target.el.animate([{ outline: '3px solid #7057d7' }, { outline: '3px solid transparent' }], 2500);
    }
    respond({ ok: true });
  });
  void start();
})();
