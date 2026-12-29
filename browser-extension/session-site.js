// Only site gestures can link or disconnect a browser. No school identifier is returned to the site.
(() => {
  if (!['https://www.furzl.cn', 'http://localhost:5173', 'http://127.0.0.1:5173'].includes(location.origin)) return;
  const post = (event, data = {}) => window.postMessage({
    source: 'furzl-school-session', version: 1, probeReady: true, event, ...data,
  }, location.origin);
  const valid = s => typeof s === 'string' && /^[\w-]{1,64}$/.test(s);
  let gesture, active;
  function cancel() {
    if (!active) return;
    const task = active;
    active = null;
    void chrome.runtime.sendMessage({ type: 'GRADE_SESSION', action: 'cancel', ...task }).catch(() => {});
  }
  document.addEventListener('click', e => {
    if (!e.isTrusted || !(e.target instanceof Element)) return;
    const button = e.target.closest('button[data-school-session]');
    gesture = button && !button.disabled ? { action: button.dataset.schoolSession, time: performance.now() } : null;
  }, true);
  window.addEventListener('message', async e => {
    if (e.source !== window || e.origin !== location.origin || e.data?.source !== 'furzl-school-session-page') return;
    const { type, owner, id, route } = e.data;
    if (!valid(owner) || !valid(id)) return;
    if (type === 'cancel') {
      if (active?.id === id && active.owner === owner) cancel();
      return;
    }
    if (!['state', 'connect', 'probe', 'forget', 'logout'].includes(type)) return;
    const starting = type === 'connect' || type === 'probe';
    if (starting || type === 'forget') {
      if (gesture?.action !== type || performance.now() - gesture.time > 3000) return;
      gesture = null;
      if (starting) active = { owner, id };
    }
    const reply = await chrome.runtime.sendMessage({ type: 'GRADE_SESSION', action: type, owner, id, route })
      .catch(() => null);
    if (starting && active?.id !== id) return;
    if ((type === 'forget' || type === 'logout') && active?.owner === owner) active = null;
    if (starting && reply?.status !== 'checking') active = null;
    post('state', { owner, id, ...(reply ?? { status: 'error', keep: false, checkedAt: null, route: null }) });
  });
  chrome.runtime.onMessage.addListener((m, sender, respond) => {
    if (m?.type !== 'SCHOOL_SESSION_EVENT') return;
    const matches = active?.owner === m.owner && active?.id === m.id;
    if (matches && m.state) {
      post('state', { owner: m.owner, id: m.id, ...m.state });
      if (!['checking', 'waiting'].includes(m.state.status)) active = null;
    }
    respond({ active: matches });
  });
  window.addEventListener('pagehide', cancel);
  post('hello');
})();
