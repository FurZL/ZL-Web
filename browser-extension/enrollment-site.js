(() => {
  if (!['https://www.furzl.cn', 'http://localhost:5173', 'http://127.0.0.1:5173'].includes(location.origin)) return;
  const onCoursePage = () => /^\/educlient\/?$/.test(location.pathname);
  const post = (event, data = {}) => window.postMessage({ source: 'furzl-enrollment-extension', event, ...data }, location.origin);
  let active = '';
  let view;
  let batch;
  const category = () => view?.categories.filter(c => c.selected).map(c => c.id).join(',');
  const ready = () => post('ready', { review: true });

  function finishReview(reason) {
    if (!batch) return;
    post('review-end', { id: active, run: batch.run, reason });
    batch = undefined;
  }

  // Only a trusted click can freeze a list. Messages from the page can cancel it, never extend it.
  async function review(button) {
    const panel = document.querySelector('[data-enrollment-id]');
    const { reviewFor: id, reviewRun: run, reviewTerm: term, reviewCodes } = button.dataset;
    if (!active || active !== id || panel?.dataset.enrollmentId !== id || batch) return;
    const owner = panel.dataset.owner;
    const job = { run };
    batch = job;
    try {
      const codes = JSON.parse(reviewCodes);
      if (!/^[\da-f-]{36}$/i.test(run) || !/^\d{4}-[123]$/.test(term) ||
          !Array.isArray(codes) || !codes.length || codes.length > 60 ||
          codes.some(s => typeof s !== 'string' || !s.trim() || s !== s.trim() || s.length > 100 || /[\x00-\x1f\x7f]/.test(s))) {
        return finishReview('changed');
      }
      const schoolTerm = view?.term;
      const selected = category();
      const item = view?.search;
      if (schoolTerm && schoolTerm !== term) return finishReview('term');
      for (const query of new Set(codes)) {
        if (query !== codes[0]) await new Promise(resolve => setTimeout(resolve, 1200));
        if (batch !== job) return;
        if (!onCoursePage() || !button.isConnected || button.dataset.reviewRun !== run ||
            button.dataset.reviewCodes !== reviewCodes || button.dataset.reviewTerm !== term ||
            !panel.isConnected || panel.dataset.owner !== owner || panel.dataset.enrollmentId !== id ||
            !item || item !== view?.search || schoolTerm !== view.term || selected !== category()) {
          return finishReview('changed');
        }
        const reply = await chrome.runtime.sendMessage({
          type: 'ENROLL_ACTION', action: 'review', id, owner, item, query, term, schoolTerm, category: selected,
        });
        if (batch !== job) return;
        if (!reply?.ok || !Array.isArray(reply.rows) || reply.term !== schoolTerm) return finishReview(reply?.reason || 'changed');
        post('review-result', { id, run, code: query, rows: reply.rows });
      }
      finishReview('');
    } catch {
      if (batch === job) finishReview('changed');
    }
  }

  function end() {
    finishReview('changed');
    view = undefined;
    if (active) void chrome.runtime.sendMessage({ type: 'ENROLL_END', id: active }).catch(() => {});
    active = '';
  }
  window.addEventListener('pagehide', end);
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'furzl-enrollment-page') return;
    if (event.data.type === 'ping' && onCoursePage()) ready();
    if (event.data.type === 'cancel-review' && event.data.id === active && batch?.run === event.data.run) finishReview('cancelled');
    if (event.data.type === 'end' && event.data.id === active) end();
  });

  // School interactions are initiated only by real clicks on the site's enrollment controls.
  document.addEventListener('click', async event => {
    if (!event.isTrusted || !onCoursePage() || !(event.target instanceof Element)) return;
    const check = event.target.closest('button[data-review-run]');
    if (check && !check.disabled) return review(check);
    const button = event.target.closest('button[data-enrollment-action]');
    const panel = button?.closest('[data-enrollment-id]');
    if (!panel || button.disabled) return;
    const { enrollmentId: id, owner, route } = panel.dataset;
    const { enrollmentAction: action, item } = button.dataset;
    if (action === 'review') return;
    if (action !== 'open' && active !== id) return;
    if (batch && action !== 'show') return;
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
      view = m.event === 'view' ? m.view : undefined;
      if (!view || ['school', 'closed'].includes(view.state)) finishReview('blocked');
      post(m.event, { id: m.id, view: m.view, reason: m.reason });
      if (m.event === 'closed' || m.event === 'error') active = '';
    }
    respond({ active: matches });
  });
  if (onCoursePage()) ready();
})();
