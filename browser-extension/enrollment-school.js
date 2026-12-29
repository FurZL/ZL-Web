(() => {
  const adapter = globalThis.FurZLEnrollment;
  if (!adapter) return;
  let watching = false;
  let published;

  function send(message) {
    return chrome.runtime.sendMessage(message).catch(() => null);
  }
  function leave(reason) {
    if (!watching) return;
    watching = false;
    adapter.stop();
    void send({ type: 'ENROLL_LEAVING', reason });
  }
  async function start() {
    const student = adapter.schoolAccount();
    const reply = await send({ type: 'ENROLL_DOCUMENT', student });
    if (!reply?.watch) return;
    watching = true;
    if (student !== adapter.schoolAccount()) { leave('account-changed'); return; }
    adapter.start({
      canSubmit: reply.canSubmit,
      center: reply.center,
      locks: reply.locks,
      onChange: view => { published = send({ type: 'ENROLL_VIEW', view }); },
      onLeave: leave,
    });
  }
  window.addEventListener('pagehide', () => leave());
  window.addEventListener('pageshow', e => { if (e.persisted) void start(); });
  chrome.runtime.onMessage.addListener((m, sender, respond) => {
    if (m?.type === 'ENROLL_STOP') {
      watching = false;
      adapter.stop();
      respond({ ok: true });
      return;
    }
    if (m?.type !== 'ENROLL_CONTROL' || !watching) return;
    if (m.action === 'review') {
      adapter.review(m, async reply => {
        // Deliver the fresh view before the site renders a confirmation tied to its ID.
        if (reply.ok && m.prepareGroup) await published;
        respond(watching ? reply : { ok: false, reason: 'changed' });
      });
      return true;
    }
    respond(adapter.control(m));
  });
  void start();
})();
