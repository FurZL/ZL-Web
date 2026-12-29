(() => {
  if (!['https://www.furzl.cn', 'http://localhost:5173', 'http://127.0.0.1:5173'].includes(location.origin)) return;
  const onCoursePage = () => /^\/educlient\/?$/.test(location.pathname);
  const post = (event, data = {}) => window.postMessage({ source: 'furzl-enrollment-extension', event, ...data }, location.origin);
  let active = '';
  let live = false;
  let center = false;
  let displayRoster = false;
  let removal;
  let view;
  let batch;
  let preparedItem;
  const category = () => view?.categories.filter(c => c.selected).map(c => c.id).join(',');
  const ready = () => post('ready', { review: true, apply: true, live: true, center: true });

  function finishReview(reason) {
    if (!batch) return;
    post('review-end', { id: active, run: batch.run, reason });
    batch = undefined;
  }

  // Only a trusted click can freeze a list. Messages from the page can cancel it, never extend it.
  async function review(button) {
    const panel = document.querySelector('[data-enrollment-id]');
    const { reviewFor: id, reviewRun: run, reviewTerm: term, reviewCodes, prepareGroup } = button.dataset;
    if (!active || active !== id || panel?.dataset.enrollmentId !== id || batch) return;
    const owner = panel.dataset.owner;
    preparedItem = undefined;
    const job = { run };
    batch = job;
    try {
      const codes = JSON.parse(reviewCodes);
      if ((prepareGroup !== undefined && (typeof prepareGroup !== 'string' || !prepareGroup.trim() || prepareGroup.trim() !== prepareGroup ||
          prepareGroup.length > 250 || codes.length !== 1)) || !/^[\da-f-]{36}$/i.test(run) || !/^\d{4}-[123]$/.test(term) ||
          !Array.isArray(codes) || !codes.length || codes.length > 60 ||
          codes.some(s => typeof s !== 'string' || !s.trim() || s !== s.trim() || s.length > 100 || /[\x00-\x1f\x7f]/.test(s))) {
        return finishReview('changed');
      }
      const schoolTerm = view?.term;
      const selected = category();
      const item = view?.search;
      if ((schoolTerm || prepareGroup) && schoolTerm !== term) return finishReview('term');
      for (const query of new Set(codes)) {
        if (query !== codes[0]) await new Promise(resolve => setTimeout(resolve, 1200));
        if (batch !== job) return;
        if (!onCoursePage() || !button.isConnected || button.dataset.reviewRun !== run ||
            button.dataset.reviewCodes !== reviewCodes || button.dataset.reviewTerm !== term || button.dataset.prepareGroup !== prepareGroup ||
            !panel.isConnected || panel.dataset.owner !== owner || panel.dataset.enrollmentId !== id ||
            !item || item !== view?.search || schoolTerm !== view.term || selected !== category()) {
          return finishReview('changed');
        }
        const reply = await chrome.runtime.sendMessage({
          type: 'ENROLL_ACTION', action: 'review', id, owner, item, query, term, schoolTerm, category: selected, prepareGroup,
        });
        if (batch !== job) return;
        if (!onCoursePage() || !panel.isConnected || panel.dataset.owner !== owner || panel.dataset.enrollmentId !== id ||
            button.dataset.prepareGroup !== prepareGroup || item !== view?.search || schoolTerm !== view?.term || selected !== category()) {
          return finishReview('changed');
        }
        if (!reply?.ok || !Array.isArray(reply.rows) || reply.term !== schoolTerm) return finishReview(reply?.reason || 'changed');
        if (prepareGroup) {
          const found = reply.rows.filter(r => r.code === query && r.group === prepareGroup);
          if (found.length === 1 && found[0].action === 'enroll') preparedItem = found[0].id;
        }
        post('review-result', { id, run, code: query, rows: reply.rows });
      }
      finishReview('');
    } catch {
      if (batch === job) finishReview('changed');
    }
  }

  function end() {
    live = false;
    center = false;
    displayRoster = false;
    removal = undefined;
    finishReview('changed');
    preparedItem = undefined;
    view = undefined;
    if (active) void chrome.runtime.sendMessage({ type: 'ENROLL_END', id: active }).catch(() => {});
    active = '';
  }
  window.addEventListener('pagehide', end);
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'furzl-enrollment-page') return;
    if (event.data.type === 'ping' && onCoursePage()) ready();
    if (event.data.type === 'stop-live' && event.data.id === active) live = false;
    if (event.data.type === 'cancel-review' && event.data.id === active && batch?.run === event.data.run) finishReview('cancelled');
    if (event.data.type === 'end' && event.data.id === active) end();
  });

  // School interactions are initiated only by real clicks on the site's enrollment controls.
  document.addEventListener('click', async event => {
    if (!event.isTrusted || !onCoursePage() || !(event.target instanceof Element)) return;
    const check = event.target.closest('button[data-review-run]');
    if (check && !check.disabled) return review(check);
    const button = event.target.closest('button[data-enrollment-action]');
    const sync = button?.dataset.liveSync === 'true';
    const panel = sync ? button : button?.closest('[data-enrollment-id]');
    if (!panel || button.disabled) return;
    const { owner, route } = panel.dataset;
    const id = sync ? panel.dataset.liveId : panel.dataset.enrollmentId;
    const { enrollmentAction: action, item } = button.dataset;
    if (sync && (!id || !['open', 'refresh'].includes(action))) return;
    if (action === 'review') return;
    if (action !== 'open' && active !== id) return;
    if (batch && action !== 'show') return;
    if (action === 'open') {
      active = id;
      live = false;
      view = undefined;
      center = !sync && panel.dataset.courseCenter === 'true';
      displayRoster = center && panel.dataset.readOnly === 'false';
    }
    if (sync) live = true;
    const dropping = action === 'withdraw';
    const prior = removal;
    removal = undefined;
    const row = dropping || action === 'prepare-withdraw'
      ? center && view?.withdrawals?.find(r => r.id === item)
      : action === 'enroll' && view?.rows.find(r => r.id === item && r.action === 'enroll');
    if (action === 'prepare-withdraw') {
      if (row && item) removal = { item, owner, id, until: performance.now() + 45000 };
      return;
    }
    if (dropping && (!row || !prior || prior.id !== id || prior.owner !== owner || prior.item !== item ||
        performance.now() > prior.until)) return post('action-error', { id, reason: 'stale' });
    const prepared = button.dataset.prepared === 'true';
    if (action === 'enroll' && (!row || (prepared && item !== preparedItem))) return post('action-error', { id, reason: 'stale' });
    if (action !== 'show' && action !== 'refresh') preparedItem = undefined;
    try {
      const reply = await chrome.runtime.sendMessage({
        type: action === 'open' ? 'ENROLL_OPEN' : 'ENROLL_ACTION', id, owner, route, action, item,
        readOnly: sync || panel.dataset.readOnly === 'true', center,
        prepared,
        target: row ? { term: view.term, code: row.code, group: row.group } : undefined,
        query: action === 'search' ? panel.querySelector('input[data-school-search]')?.value : undefined,
      });
      if (id !== active) return;
      if ((action === 'enroll' || dropping) && (reply?.sent || !reply || reply.reason === 'uncertain')) {
        post('sent', { id, item, code: row.code, group: row.group, action });
        return;
      }
      if (reply?.ok) return;
      if (action === 'open') active = '';
      post(action === 'open' ? 'error' : 'action-error', { id, reason: reply?.reason });
    } catch {
      if (id === active) {
        if (action === 'enroll') return post('sent', { id, item, code: row.code, group: row.group });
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
      if (preparedItem && !view?.rows.some(r => r.id === preparedItem && r.action === 'enroll')) preparedItem = undefined;
      if (!view || ['school', 'closed'].includes(view.state)) finishReview('blocked');
      // 本人明确连接的中心可本机显示已选，独立同步订阅单独控制。
      const deliver = m.view && { ...m.view };
      if (deliver && !live && !displayRoster) delete deliver.selection;
      if (deliver && !displayRoster) delete deliver.withdrawals;
      post(m.event, { id: m.id, view: deliver, reason: m.reason });
      if (m.event === 'closed' || m.event === 'error') { active = ''; live = false; }
    }
    respond({ active: matches });
  });
  if (onCoursePage()) ready();
})();
