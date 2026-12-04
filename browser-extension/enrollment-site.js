(() => {
  if (!['https://www.furzl.cn', 'http://localhost:5173', 'http://127.0.0.1:5173'].includes(location.origin)) return;
  const onCoursePage = () => /^\/educlient\/?$/.test(location.pathname);
  const post = (event, data = {}) => window.postMessage({ source: 'furzl-enrollment-extension', event, ...data }, location.origin);
  let active = '';

  function end() {
    if (active) void chrome.runtime.sendMessage({ type: 'ENROLL_END', id: active }).catch(() => {});
    active = '';
  }
  window.addEventListener('pagehide', end);
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'furzl-enrollment-page') return;
    if (event.data.type === 'ping' && onCoursePage()) post('ready');
    if (event.data.type === 'end' && event.data.id === active) end();
  });

  // School interactions are initiated only by real clicks on the site's enrollment controls.
  document.addEventListener('click', async event => {
    if (!event.isTrusted || !onCoursePage() || !(event.target instanceof Element)) return;
    const button = event.target.closest('button[data-enrollment-action]');
    const panel = button?.closest('[data-enrollment-id]');
    if (!panel || button.disabled) return;
    const { enrollmentId: id, owner, route } = panel.dataset;
    const { enrollmentAction: action, item } = button.dataset;
    if (action !== 'open' && active !== id) return;
    if (action === 'open') active = id;
    try {
      const reply = await chrome.runtime.sendMessage({
        type: action === 'open' ? 'ENROLL_OPEN' : 'ENROLL_ACTION', id, owner, route, action, item,
        query: action === 'search' ? panel.querySelector('input[data-school-search]')?.value : undefined,
      });
      if (reply?.ok || id !== active) return;
      if (action === 'open') active = '';
      post(action === 'open' ? 'error' : 'action-error', { id, reason: reply?.reason });
    } catch {
      if (id === active) {
        if (action === 'open') active = '';
        post(action === 'open' ? 'error' : 'action-error', { id });
      }
    }
  }, true);

  chrome.runtime.onMessage.addListener((m, sender, respond) => {
    if (m?.type !== 'ENROLL_EVENT') return;
    const matches = onCoursePage() && !!active && m.id === active;
    if (matches && m.event !== 'probe') {
      post(m.event, { id: m.id, view: m.view, reason: m.reason });
      if (m.event === 'closed' || m.event === 'error') active = '';
    }
    respond({ active: matches });
  });
  if (onCoursePage()) post('ready');
})();
