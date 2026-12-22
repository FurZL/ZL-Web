// 仅由 readSchoolSchedule 在个人课表页调用。探测时不触发校方操作。
// 确认后只使用该页“输出 PDF”提供的导出目标和表单，不猜接口、学期代码或登录凭据。
function schoolPdf(top, context, request) {
  const { doc, all, controls, term, confirmScope, unchanged } = context;
  const win = doc.defaultView;
  const buttons = all(doc, 'button,a,input[type=button],input[type=submit],[role=button]').filter(el => {
    const label = el.tagName === 'INPUT' ? el.value : el.innerText;
    return !el.disabled && el.getAttribute('aria-disabled') !== 'true'
      && /^(?:输出|导出|下载)(?:课表)?PDF$/i.test((label || '').replace(/\s+/g, ''));
  });
  const year = controls(doc, 'select#xnm,select[name=xnm]');
  const session = controls(doc, 'select#xqm,select[name=xqm]');
  const eligible = term && buttons.length === 1 && year.length === 1 && session.length === 1
    && !doc.querySelector('input[type=password]') && all(doc, 'table,.timetable_con,.course-block').length;
  if (!request) return eligible ? { pdf: true, term, confirmScope } : null;
  if (!eligible || request.term !== term || request.confirmScope !== confirmScope) return { error: 'changed' };

  const max = 10 * 1024 * 1024;
  const key = request.key;
  if (!/^__zlPdf_[a-f0-9]{32}$/.test(key) || key in top) return { error: 'changed' };
  const href = doc.location.href;
  const origin = doc.location.origin;
  const xnm = year[0].value, xqm = session[0].value;
  const current = () => win.document === doc && doc.location.href === href
    && buttons[0].isConnected && year[0].isConnected && session[0].isConnected
    && year[0].value === xnm && session[0].value === xqm
    && unchanged();
  const controller = new AbortController();
  let bytes, failure, takeNavigation, cursor = 0;
  const finish = () => {
    clearTimeout(deadline);
    controller.abort();
    bytes = null;
    delete top[key];
  };
  const deadline = setTimeout(finish, 25000);
  // WebView 的返回值仅包含状态或本次文件的一小块。页面不能调用任何原生方法。
  Object.defineProperty(top, key, { configurable: true, value(cancel, navigation) {
    try {
      if (cancel || !current()) failure = 'changed';
    } catch { failure = 'changed'; }
    if (failure) {
      finish();
      return { error: failure };
    }
    if (navigation) {
      takeNavigation?.({ action: navigation, method: 'GET' });
      return;
    }
    if (!bytes) return { waiting: true };
    const end = Math.min(bytes.length, cursor + 48 * 1024);
    const value = { size: bytes.length, chunk: btoa(String.fromCharCode(...bytes.subarray(cursor, end))) };
    cursor = end;
    if (cursor === bytes.length) finish();
    return value;
  } });

  async function download() {
    // location.href 方式没有返回值。WebView 可在首次导航发出前将该导出地址交还给本次操作。
    const target = schoolPdfTarget(win, doc, buttons[0]) || await new Promise(resolve => {
      takeNavigation = resolve;
      setTimeout(() => resolve(null), 1500);
    });
    takeNavigation = null;
    if (!target) return 'export';
    const url = new URL(target.action, doc.baseURI);
    if (url.origin !== origin || url.username || url.password || url.hash
      || !/^\/jwglxt\/kbcx\/(?:xskbcx|xsgrkb)_[a-z0-9_]+\.(?:html|pdf)$/i.test(url.pathname)) return 'export';
    if (!current()) return 'changed';
    const { method, fields, multipart } = target;
    if (method === 'GET' && fields) {
      for (const [name, value] of fields) url.searchParams.append(name, value);
    }
    // 拒绝仍指向上次查询学期的按钮。校方未附带学期参数时，预览端再核对 PDF 标题。
    for (const params of [url.searchParams, fields].filter(Boolean)) {
      if (params.getAll('xnm').some(v => v && v !== xnm && v !== term.slice(0, 4))
        || params.getAll('xqm').some(v => v && v !== xqm)) return 'changed';
      if (['zc', 'zcd', 'zhouci', 'week'].some(k => params.getAll(k).some(v => /^[1-9]\d?$/.test(v)))) return 'changed';
    }
    const response = await win.fetch(url.href, {
      method, body: method === 'POST' ? (multipart ? fields : new URLSearchParams(fields)) : undefined,
      credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
      signal: controller.signal,
    });
    if (response.status !== 200 || !response.body) return 'export';
    const type = (response.headers.get('content-type') || '').split(';')[0].trim();
    if (type && !/^application\/(?:pdf|x-pdf|octet-stream|force-download)$/i.test(type)) return 'invalid';
    if (Number(response.headers.get('content-length')) > max) return 'large';
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) return 'large';
      chunks.push(value);
    }
    const file = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      file.set(chunk, offset);
      offset += chunk.length;
    }
    if (String.fromCharCode(...file.subarray(0, 5)) !== '%PDF-'
      || !String.fromCharCode(...file.subarray(-1024)).includes('%%EOF')) return 'invalid';
    if (!current()) return 'changed';
    bytes = file;
    return null;
  }
  download().then(error => { failure = error; }).catch(() => { failure = 'export'; });
  return { waiting: true };
}

// 普通下载链接直接读取。动态按钮只在本次同步点击内接收其 window.open 或表单提交，
// 随即还原。既不监听全页请求，也不重放网页已发出的请求。
function schoolPdfTarget(win, doc, button) {
  const validLink = url => url && !/^(?:#|javascript:|about:blank)/i.test(url.trim());
  if (button.tagName === 'A' && validLink(button.getAttribute('href'))) {
    return { action: button.href, method: 'GET' };
  }
  const targets = [];
  const formType = win.HTMLFormElement.prototype;
  const submit = formType.submit, open = win.open;
  function formTarget(form, sender) {
    if (form.querySelector('input[type=password],input[type=file]')) return;
    const action = sender?.getAttribute('formaction') || form.getAttribute('action');
    const method = (sender?.getAttribute('formmethod') || form.method).toUpperCase();
    if (!validLink(action) || !['GET', 'POST'].includes(method)) return;
    const fields = new win.FormData(form);
    if (sender?.name) fields.append(sender.name, sender.value);
    if ([...fields.values()].some(value => typeof value !== 'string')) return;
    targets.push({ action, method, fields, multipart: form.enctype === 'multipart/form-data' });
  }
  function onSubmit(event) {
    event.preventDefault();
    formTarget(event.target, event.submitter);
  }
  function onLink(event) {
    const anchor = event.target.closest('a');
    if (!anchor) return;
    event.preventDefault();
    if (validLink(anchor.getAttribute('href'))) targets.push({ action: anchor.href, method: 'GET' });
  }
  try {
    doc.addEventListener('submit', onSubmit, true);
    doc.addEventListener('click', onLink, true);
    formType.submit = function () { formTarget(this); };
    win.open = function (url) {
      if (typeof url === 'string' && validLink(url)) targets.push({ action: url, method: 'GET' });
      return null;
    };
    button.click();
  } finally {
    win.open = open;
    formType.submit = submit;
    doc.removeEventListener('submit', onSubmit, true);
    doc.removeEventListener('click', onLink, true);
  }
  return targets.length === 1 ? targets[0] : null;
}
