(() => {
  const allowed = ['https://www.furzl.cn', 'http://localhost:5173', 'http://127.0.0.1:5173'];
  if (!allowed.includes(location.origin)) return;
  const onPage = () => /^\/educlient\/?$/.test(location.pathname);
  const post = (event, detail = {}) => window.postMessage({ source: 'furzl-curriculum-extension', event, ...detail }, location.origin);
  let active = '';

  function cancel() {
    if (active) void chrome.runtime.sendMessage({ type: 'PLAN_CANCEL', id: active }).catch(() => {});
    active = '';
  }

  window.addEventListener('pagehide', cancel);
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'furzl-curriculum-page') return;
    if (event.data.type === 'ping' && onPage()) post('ready');
    if (event.data.type === 'cancel' && active && event.data.id === active) cancel();
    if (event.data.type === 'pdf-result' && active && event.data.id === active) {
      void chrome.runtime.sendMessage({ type: 'PLAN_PDF_RESULT', id: active, ok: event.data.ok === true }).catch(() => {});
      if (event.data.ok === true) active = '';
    }
  });
  document.addEventListener('click', async event => {
    if (!event.isTrusted || !onPage() || !(event.target instanceof Element)) return;
    const button = event.target.closest('button[data-plan-sync]');
    const panel = button?.closest('[data-plan-id]');
    if (!panel || button.disabled) return;
    const { planId: id, planOwner: owner, planRoute: route } = panel.dataset;
    active = id;
    const response = await chrome.runtime.sendMessage({ type: 'PLAN_START', id, owner, route }).catch(() => null);
    if (!response?.ok && active === id) {
      active = '';
      post('error', { id, reason: response?.reason || 'open' });
    }
  }, true);
  chrome.runtime.onMessage.addListener((m, sender, respond) => {
    if (m?.type !== 'PLAN_EVENT') return;
    const matches = onPage() && active && active === m.id;
    if (matches) {
      post(m.event, { id: m.id, plan: m.plan, pdf: m.pdf, reason: m.reason });
      if (['result', 'error', 'closed'].includes(m.event)) active = '';
    }
    respond({ active: !!matches });
  });
})();
