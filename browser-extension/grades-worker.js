const origins = { webvpn: 'https://jwglxt-443.webvpn.zstu.edu.cn', direct: 'https://jwglxt.zstu.edu.cn' };
const sites = new Set(['https://www.furzl.cn', 'http://localhost:5173', 'http://127.0.0.1:5173']);
const signIn = new Set(['https://sso-443.webvpn.zstu.edu.cn', 'https://sso.zstu.edu.cn']);
const menu = '/jwglxt/xtgl/index_initMenu.html';
const grades = '/jwglxt/cjcx/cjcx_cxDgXscj.html';
const enrollment = '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html';
const curriculum = '/jwglxt/xsxy/xsxyqk_cxXsxyqkIndex.html';
const studentProfile = '/jwglxt/xsxxxggl/xsgrxxwh_cxXsgrxx.html';
const teachingPlan = '/jwglxt/jxzxjhgl/jxzxjhxxwh_cxJxzxjhxxwhIndex.html';
const personalPlanQuery = '?echarts=1&gnmkdm=N105515&layout=default';
const prefix = 'gradeWindow:';

async function tell(job, event, data = {}) {
  try {
    const type = job.kind === 'curriculum' ? 'PLAN_EVENT' : job.kind === 'enrollment' ? 'ENROLL_EVENT' : 'GRADE_EVENT';
    const reply = await chrome.tabs.sendMessage(job.site, { type, event, id: job.id, ...data },
      { documentId: job.document });
    return reply?.active === true;
  } catch { return false; }
}

async function jobs() {
  return Object.entries(await chrome.storage.session.get(null)).filter(([key]) => key.startsWith(prefix));
}

async function finish(key, job) {
  await chrome.storage.session.remove(key);
  if (job.kind === 'enrollment' && job.interactive && job.courseDocument) {
    await chrome.tabs.sendMessage(Number(key.slice(prefix.length)), { type: 'ENROLL_STOP' },
      { documentId: job.courseDocument }).catch(() => {});
  }
  if (!job.interactive) await chrome.tabs.remove(Number(key.slice(prefix.length))).catch(() => {});
}

async function fingerprint(owner, student) {
  const bytes = new TextEncoder().encode(owner + '\n' + student);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
}

async function fromSite(m, sender, url) {
  const grantKey = 'gradeGrant:' + url.origin;
  if (m.type === 'GRADE_CANCEL') {
    for (const [key, job] of await jobs()) {
      if (!job.kind && job.site === sender.tab.id && job.document === sender.documentId && job.id === m.id) await finish(key, job);
    }
    return;
  }
  if (typeof m.owner !== 'string' || !/^[\w-]{1,64}$/.test(m.owner)) return;
  let grant = (await chrome.storage.local.get(grantKey))[grantKey];
  const settings = /^\/educlient\/?$/.test(url.pathname);
  if (m.type === 'GRADE_ENABLE' && settings && Object.hasOwn(origins, m.route) &&
      typeof m.student === 'string' && /^[0-9A-Za-z-]{4,32}$/.test(m.student)) {
    grant = { owner: m.owner, route: m.route, binding: await fingerprint(m.owner, m.student) };
    await chrome.storage.local.set({ [grantKey]: grant });
  }
  if (m.type === 'GRADE_DISABLE' && settings && grant?.owner === m.owner) {
    await chrome.storage.local.remove(grantKey);
    for (const [key, job] of await jobs()) {
      if (!job.kind && job.siteOrigin === url.origin && job.owner === m.owner) {
        await tell(job, 'closed');
        await finish(key, job);
      }
    }
    grant = null;
  }
  if (m.type !== 'GRADE_START') return { enabled: grant?.owner === m.owner, route: grant?.owner === m.owner ? grant.route : null };
  if (grant?.owner !== m.owner || !/^[\da-f-]{36}$/i.test(m.id)) return { ok: false, reason: 'permission' };
  for (const [key, pending] of await jobs()) {
    if (pending.kind || pending.owner !== m.owner || pending.siteOrigin !== url.origin) continue;
    if (await tell(pending, 'probe')) return { ok: false, reason: 'busy' };
    await finish(key, pending);
  }
  return openAcademicTab(sender, { id: m.id, owner: m.owner, siteOrigin: url.origin, binding: grant.binding, origin: origins[grant.route] });
}

async function openAcademicTab(sender, details) {
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false, windowId: sender.tab.windowId });
  const key = prefix + tab.id;
  const job = { ...details, site: sender.tab.id, document: sender.documentId, phase: 'login', interactive: false };
  try {
    await chrome.storage.session.set({ [key]: job });
    if (!await tell(job, 'checking')) { await finish(key, job); return; }
    await chrome.tabs.update(tab.id, { url: job.origin + menu + '?jsdm=xs' });
    return { ok: true };
  } catch (err) {
    await finish(key, job);
    throw err;
  }
}

async function enrollmentFromSite(m, sender, url) {
  const linked = (await jobs()).find(([, job]) => job.kind === 'enrollment' &&
    job.site === sender.tab.id && job.document === sender.documentId && job.siteOrigin === url.origin);
  if (m.type === 'ENROLL_END') {
    if (linked && linked[1].id === m.id) await finish(...linked);
    return;
  }
  if (!/^\/educlient\/?$/.test(url.pathname) || !/^[\da-f-]{36}$/i.test(m.id) ||
      typeof m.owner !== 'string' || !/^[\w-]{1,64}$/.test(m.owner)) return;
  if (m.type === 'ENROLL_OPEN') {
    if (!Object.hasOwn(origins, m.route)) return;
    if (linked) await finish(...linked);
    const grantKey = 'gradeGrant:' + url.origin;
    const grant = (await chrome.storage.local.get(grantKey))[grantKey];
    return openAcademicTab(sender, { kind: 'enrollment', id: m.id, owner: m.owner, siteOrigin: url.origin,
      origin: origins[m.route], binding: grant?.owner === m.owner ? grant.binding : null });
  }
  if (!linked) return;
  const [key, job] = linked;
  if (m.type !== 'ENROLL_ACTION' || job.id !== m.id || job.owner !== m.owner) return;
  const tabId = Number(key.slice(prefix.length));
  if (m.action !== 'show') {
    if (job.phase !== 'menu' || !job.courseDocument) return;
    if (m.action === 'review') {
      // Bind this read to the current document under the lock, then wait for the table outside it.
      const reviewResult = chrome.tabs.sendMessage(tabId, {
        type: 'ENROLL_CONTROL', action: 'review', item: m.item, query: m.query,
        term: m.term, schoolTerm: m.schoolTerm, category: m.category,
      }, { documentId: job.courseDocument }).catch(() => null);
      return { reviewResult };
    }
    if (!['category', 'search', 'expand', 'locate', 'enroll', 'refresh'].includes(m.action)) return;
    if (m.action === 'enroll') {
      const tab = await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      await chrome.storage.session.set({ [key]: { ...job, interactive: true, returnToSite: false } });
    }
    const reply = await chrome.tabs.sendMessage(tabId, {
      type: 'ENROLL_CONTROL', action: m.action, item: m.item, query: m.action === 'search' ? m.query : undefined,
    }, { documentId: job.courseDocument }).catch(() => null);
    if (!reply?.ok) return { ok: false, reason: 'stale' };
    if (m.action !== 'locate') return { ok: true };
  }
  const tab = await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.storage.session.set({ [key]: { ...job, interactive: true, returnToSite: false } });
  return { ok: true };
}

async function handle(m, sender) {
  if (sender.frameId !== 0 || !sender.documentId || !Number.isInteger(sender.tab?.id)) return;
  const url = new URL(sender.url);
  if (sites.has(url.origin)) {
    if (m.type.startsWith('ENROLL_')) return enrollmentFromSite(m, sender, url);
    if (m.type.startsWith('PLAN_')) {
      const linked = (await jobs()).find(([, job]) => job.kind === 'curriculum' && job.site === sender.tab.id &&
        job.document === sender.documentId && job.siteOrigin === url.origin);
      if (m.type === 'PLAN_CANCEL') {
        if (linked?.[1].id === m.id) await finish(...linked);
        return;
      }
      if (m.type === 'PLAN_PDF_RESULT' && linked?.[1].id === m.id && linked[1].awaitingPdf) {
        const [key, job] = linked;
        if (m.ok === true) await finish(key, job);
        else {
          await chrome.storage.session.set({ [key]: { ...job, awaitingPdf: false } });
          await chrome.tabs.update(Number(key.slice(prefix.length)), { url: job.origin + curriculum + personalPlanQuery });
        }
        return;
      }
      if (m.type !== 'PLAN_START' || !/^\/educlient\/?$/.test(url.pathname) || !/^[\da-f-]{36}$/i.test(m.id) ||
          typeof m.owner !== 'string' || !/^[\w-]{1,64}$/.test(m.owner) || !Object.hasOwn(origins, m.route)) return;
      if (linked) await finish(...linked);
      const key = 'gradeGrant:' + url.origin;
      const grant = (await chrome.storage.local.get(key))[key];
      return openAcademicTab(sender, { kind: 'curriculum', id: m.id, owner: m.owner, siteOrigin: url.origin,
        origin: origins[m.route], binding: grant?.owner === m.owner ? grant.binding : null });
    }
    return fromSite(m, sender, url);
  }
  const key = prefix + sender.tab.id;
  const job = (await chrome.storage.session.get(key))[key];
  if (!job) return;
  const portal = url.origin === 'https://webvpn.zstu.edu.cn' && job.origin === origins.webvpn;
  const academic = url.origin === job.origin;
  if (!portal && !academic && !signIn.has(url.origin)) return;
  if (m.type === 'GRADE_WATCH') return { watch: true };
  const academicLogin = m.type === 'GRADE_ACADEMIC_LOGIN' && academic && url.pathname === '/jwglxt/xtgl/login_slogin.html';
  if (academicLogin && !job.triedAcademicSso) {
    if (!await tell(job, 'checking')) { await finish(key, job); return; }
    // WebVPN authentication and the academic session are separate. Use the school's
    // SSO entry once in this tab; a return to the login form stays interactive.
    await chrome.storage.session.set({ [key]: { ...job, courseDocument: null, phase: 'login', menuVerified: false, triedAcademicSso: true } });
    return { url: job.origin + '/sso/jasiglogin' };
  }
  if (m.type === 'GRADE_NEEDS_USER' || academicLogin) {
    if (!await tell(job, job.interactive ? 'waiting' : 'checking')) { await finish(key, job); return; }
    if (!job.interactive) {
      try {
        await chrome.windows.create({ tabId: sender.tab.id, type: 'popup', width: 1050, height: 780, focused: true });
      } catch {
        await tell(job, 'error', { reason: 'open' });
        await finish(key, job);
        return;
      }
      await chrome.storage.session.set({ [key]: { ...job, interactive: true, returnToSite: job.kind === 'enrollment' } });
      await tell(job, 'waiting');
    }
    return;
  }
  if (portal && m.type === 'GRADE_PORTAL') return { url: job.origin + menu + '?jsdm=xs' };
  if (!academic) return;
  if (m.type === 'GRADE_MENU' && url.pathname === menu) {
    if (!await tell(job, 'reading')) { await finish(key, job); return; }
    const menuVerified = !!m.student && (await fingerprint(job.owner, m.student)) === job.binding;
    if (m.student && job.binding && !menuVerified) {
      await tell(job, 'error', { reason: 'identity' });
      await finish(key, job);
      return;
    }
    await chrome.storage.session.set({ [key]: { ...job, courseDocument: null, phase: 'menu', menuVerified } });
    if (job.kind === 'enrollment') return { url: job.origin + enrollment + '?gnmkdm=N253512&layout=default' };
    if (job.kind === 'curriculum') return { url: job.origin + studentProfile + '?gnmkdm=N100801&layout=default' };
    return { url: job.origin + grades + '?gnmkdm=N305005&layout=default' };
  }
  if (job.kind === 'curriculum') {
    if (job.phase !== 'menu') return;
    if (url.pathname === studentProfile && m.type === 'PLAN_PROFILE') {
      if (m.student && job.binding && (await fingerprint(job.owner, m.student)) !== job.binding) {
        await tell(job, 'error', { reason: 'identity' });
        await finish(key, job);
        return;
      }
      if (!await tell(job, 'reading')) { await finish(key, job); return; }
      if (!/^20\d\d$/.test(m.year) || typeof m.major !== 'string' || !m.major || m.major.length > 120) {
        return { url: job.origin + curriculum + personalPlanQuery };
      }
      await chrome.storage.session.set({ [key]: { ...job, profile: { year: m.year, major: m.major } } });
      return { url: job.origin + teachingPlan + '?gnmkdm=N153505&layout=default' };
    }
    if (url.pathname === teachingPlan && job.profile) {
      if (m.type === 'PLAN_TEACHING_WATCH') {
        await chrome.storage.session.set({ [key]: { ...job, planDocument: sender.documentId } });
        return job.profile;
      }
      if (m.type === 'PLAN_ATTACHMENT' && job.planDocument === sender.documentId && !job.awaitingPdf) {
        if (!m.pdf) return { url: job.origin + curriculum + personalPlanQuery };
        await chrome.storage.session.set({ [key]: { ...job, awaitingPdf: true } });
        if (!await tell(job, 'pdf', { pdf: m.pdf })) await finish(key, job);
        return;
      }
    }
    if (url.pathname !== curriculum) return;
    if (m.type === 'PLAN_WATCH') {
      if (m.student && job.binding && (await fingerprint(job.owner, m.student)) !== job.binding) {
        await tell(job, 'error', { reason: 'identity' });
        await finish(key, job);
        return;
      }
      if (!await tell(job, 'reading')) { await finish(key, job); return; }
      await chrome.storage.session.set({ [key]: { ...job, planDocument: sender.documentId } });
      return { watch: true };
    }
    if (m.type === 'PLAN_FINISHED' && job.planDocument === sender.documentId) {
      const received = await tell(job, m.plan ? 'result' : 'error', { plan: m.plan, reason: m.reason });
      if (received && job.interactive) {
        const site = await chrome.tabs.get(job.site).catch(() => null);
        if (site?.active) await chrome.windows.update(site.windowId, { focused: true }).catch(() => {});
      }
      await finish(key, job);
    }
    return;
  }
  if (job.kind === 'enrollment') {
    if (url.pathname !== enrollment || job.phase !== 'menu') return;
    if (m.type === 'ENROLL_DOCUMENT') {
      if (!await tell(job, 'reading')) { await finish(key, job); return; }
      if (m.student && job.binding && (await fingerprint(job.owner, m.student)) !== job.binding) {
        await tell(job, 'error', { reason: 'identity' });
        await finish(key, job);
        return;
      }
      await chrome.storage.session.set({ [key]: { ...job, courseDocument: sender.documentId } });
      return { watch: true, canSubmit: !job.binding || job.menuVerified || !!m.student };
    }
    if (m.type === 'ENROLL_LEAVING' && job.courseDocument === sender.documentId) {
      if (m.reason === 'account-changed') {
        await tell(job, 'error', { reason: m.reason });
        await finish(key, job);
        return;
      }
      await chrome.storage.session.set({ [key]: { ...job, courseDocument: null } });
      if (!await tell(job, 'reading')) await finish(key, job);
      return;
    }
    if (m.type === 'ENROLL_VIEW' && job.courseDocument === sender.documentId) {
      if (!await tell(job, 'view', { view: m.view })) { await finish(key, job); return; }
      if (job.returnToSite && m.view.state !== 'school') {
        await chrome.storage.session.set({ [key]: { ...job, returnToSite: false } });
        const site = await chrome.tabs.get(job.site).catch(() => null);
        const front = await chrome.windows.getLastFocused().catch(() => null);
        if (site?.active && front?.id === sender.tab.windowId) await chrome.windows.update(site.windowId, { focused: true }).catch(() => {});
      }
    }
    return;
  }
  if (url.pathname !== grades || job.phase !== 'menu') return;
  if (m.type === 'GRADE_FILTERS') {
    if (await tell(job, 'reading')) return { owner: job.owner, binding: job.binding, menuVerified: job.menuVerified };
    await finish(key, job);
  }
  if (m.type === 'GRADE_FINISHED') {
    if (m.reason === 'session' && !job.rechecked) {
      await chrome.storage.session.set({ [key]: { ...job, phase: 'login', rechecked: true } });
      return { url: job.origin + menu + '?jsdm=xs' };
    }
    const grant = (await chrome.storage.local.get('gradeGrant:' + job.siteOrigin))['gradeGrant:' + job.siteOrigin];
    if (grant?.binding === job.binding && grant.owner === job.owner && Array.isArray(m.rows) && m.rows.length <= 5000) {
      const received = await tell(job, 'result', { rows: m.rows, binding: job.binding });
      if (received && job.interactive) {
        const site = await chrome.tabs.get(job.site).catch(() => null);
        if (site?.active) await chrome.windows.update(site.windowId, { focused: true }).catch(() => {});
      }
    } else {
      await tell(job, 'error', { reason: m.reason || 'query' });
    }
    await finish(key, job);
  }
}

chrome.runtime.onMessage.addListener((m, sender, respond) => {
  if (!m?.type?.startsWith('GRADE_') && !m?.type?.startsWith('ENROLL_') && !m?.type?.startsWith('PLAN_')) return;
  // Serialize the short transitions, including starts from different small-site tabs.
  navigator.locks.request('grade-state', () => handle(m, sender))
    .then(v => v?.reviewResult ?? v).then(v => respond(v ?? null), () => respond(null));
  return true;
});
chrome.tabs.onRemoved.addListener(tabId => {
  void navigator.locks.request('grade-state', async () => {
    for (const [key, job] of await jobs()) {
      if (key === prefix + tabId) {
        await chrome.storage.session.remove(key);
        await tell(job, 'closed');
      } else if (job.site === tabId) await finish(key, job);
    }
  });
});
