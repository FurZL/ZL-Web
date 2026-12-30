(() => {
  if (!['https://www.furzl.cn', 'http://localhost:5173', 'http://127.0.0.1:5173'].includes(location.origin)) return;
  const post = (event, data = {}) => window.postMessage({ source: 'furzl-local-grades', version: 3, event, ...data }, location.origin);
  let active = '';
  let requestedOwner = '';
  let gesture = '';
  let clicked = -Infinity;
  document.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element) || !/^\/educlient\/?$/.test(location.pathname)) return;
    gesture = event.target.closest('button[data-grade-permission]')?.dataset.gradePermission || '';
    clicked = performance.now();
  }, true);

  function cancel() {
    if (active) void chrome.runtime.sendMessage({ type: 'GRADE_CANCEL', id: active }).catch(() => {});
    active = '';
  }
  window.addEventListener('pagehide', cancel);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !requestedOwner) return;
    const grant = changes['gradeGrant:' + location.origin];
    if (grant?.oldValue?.owner === requestedOwner && !grant.newValue) {
      post('state', { owner: requestedOwner, enabled: false, route: null });
    }
  });
  window.addEventListener('message', async event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'furzl-grades-page') return;
    const m = event.data;
    if (m.type === 'cancel') { if (m.id === active) cancel(); return; }
    if (!['ping', 'enable', 'disable', 'start'].includes(m.type)) return;
    requestedOwner = m.owner;
    if (m.type === 'enable' || m.type === 'disable') {
      if (gesture !== m.type || performance.now() - clicked > 3000) return;
      gesture = '';
    }
    try {
      if (m.type === 'start') {
        if (active) return;
        active = m.id;
        const reply = await chrome.runtime.sendMessage({ type: 'GRADE_START', owner: m.owner, id: m.id });
        if (!reply?.ok && active === m.id) {
          active = '';
          post('error', { id: m.id, reason: reply?.reason || 'open' });
        }
        return;
      }
      const state = await chrome.runtime.sendMessage({
        type: { ping: 'GRADE_STATE', enable: 'GRADE_ENABLE', disable: 'GRADE_DISABLE' }[m.type],
        owner: m.owner, route: m.route, student: m.student,
      });
      if (state) post('state', { owner: m.owner, enabled: state.enabled, route: state.route, reason: state.reason });
    } catch {
      if (active === m.id) active = '';
      post('error', { id: m.id, reason: 'open' });
    }
  });
  chrome.runtime.onMessage.addListener((m, sender, respond) => {
    if (m?.type !== 'GRADE_EVENT') return;
    const matches = Boolean(active) && active === m.id;
    if (matches && m.event !== 'probe') {
      post(m.event, { id: m.id, rows: m.rows, reason: m.reason, binding: m.binding });
      if (['closed', 'result', 'error'].includes(m.event)) active = '';
    }
    respond({ active: matches });
  });
  post('hello');
})();
