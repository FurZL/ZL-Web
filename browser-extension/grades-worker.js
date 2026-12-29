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
const sessionKey = origin => 'schoolSession:' + origin;
const entryPaths = {
  schedule: ['/jwglxt/kbcx/xskbcx_cxXskbcxIndex.html', '/jwglxt/kbcx/xsgrkb_cxXsgrkbIndex.html'],
  enrollment: [enrollment], curriculum: [teachingPlan], grades: [grades],
};

// Never navigate to a page-supplied URL. Keep only a known path and a numeric module code.
function menuEntry(feature, raw) {
  if (typeof raw !== 'string' || raw.length > 130) return null;
  const [relative, code, extra] = raw.split('|');
  if (extra !== undefined || code === undefined || !/^(?:N\d{3,8})?$/.test(code)) return null;
  const path = '/jwglxt/' + relative;
  if (!entryPaths[feature].includes(path)) return null;
  return path + (code ? '?gnmkdm=' + code + '&layout=default' : '');
}

// Browser cookies stay entirely under the school's control. This is a local
// association and the time of the last successful menu check, not a credential.
function publicState(saved, status = saved?.status || 'none') {
  return { status, keep: !!saved?.owner, checkedAt: saved?.checkedAt || null, route: saved?.route || null };
}

async function association(origin) {
  const key = sessionKey(origin);
  return (await chrome.storage.local.get(key))[key];
}

async function tell(job, event, data = {}) {
  try {
    if (job.kind === 'session') {
      const status = { waiting: 'waiting', connected: 'connected', closed: 'expired',
        error: data.reason === 'identity' ? 'changed' : 'error' }[event];
      const state = status && publicState(await association(job.siteOrigin), status);
      if (state && job.probe && data.checks) state.checks = data.checks;
      const reply = await chrome.tabs.sendMessage(job.site, {
        type: 'SCHOOL_SESSION_EVENT', owner: job.owner, id: job.id, state,
      }, { documentId: job.document });
      return reply?.active === true;
    }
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

async function disconnect(origin, status) {
  const saved = { blocked: true, status };
  await chrome.storage.local.set({ [sessionKey(origin)]: saved });
  await chrome.storage.local.remove('gradeGrant:' + origin);
  // A pending schedule can outlive the page that requested it. Never hand a
  // previous user's preview to the next person using this profile.
  await chrome.storage.session.remove(['captureArm', 'portalCapture', 'pendingImport', sessionKey(origin)]);
  for (const [key, job] of await jobs()) {
    if (job.siteOrigin !== origin) continue;
    await tell(job, 'error', { reason: 'identity' });
    await finish(key, job);
  }
  return publicState(saved);
}

async function sessionControl(m, sender, url) {
  const { origin } = url;
  if (![m.owner, m.id].every(v => typeof v === 'string' && /^[\w-]{1,64}$/.test(v))) return;
  const key = sessionKey(origin);
  const pending = (await jobs()).filter(([, j]) => j.siteOrigin === origin && j.kind === 'session');
  if (m.action === 'cancel') {
    for (const [task, job] of pending) {
      if (job.site === sender.tab.id && job.document === sender.documentId &&
          job.owner === m.owner && job.id === m.id) await finish(task, job);
    }
    return;
  }
  const saved = await association(origin);
  const grantKey = 'gradeGrant:' + origin;
  const grant = (await chrome.storage.local.get(grantKey))[grantKey];
  const owner = saved?.owner || grant?.owner || (await chrome.storage.session.get(key))[key];
  const settings = /^\/(educlient|account\/settings)\/?$/.test(url.pathname);
  if ((m.action === 'forget' || m.action === 'connect') && !settings) return;
  if (m.action === 'forget' || m.action === 'logout') {
    if (owner && owner !== m.owner) return publicState(null, 'changed');
    return disconnect(origin, m.action === 'forget' ? 'none' : 'changed');
  }
  if (owner && owner !== m.owner) return disconnect(origin, 'changed');
  await chrome.storage.session.set({ [key]: m.owner });
  if (m.action === 'state') {
    // pagehide delivery is best-effort. Never transfer a previous document's
    // pending state to a reload or another tab owned by the same person.
    const checking = pending.find(([, j]) => j.owner === m.owner &&
      j.site === sender.tab.id && j.document === sender.documentId);
    if (!checking || !await tell(checking[1], 'probe')) return publicState(saved);
    return publicState(saved, checking[1].interactive ? 'waiting' : 'checking');
  }
  const probe = m.action === 'probe';
  if (!settings || (!probe && m.action !== 'connect') || !Object.hasOwn(origins, m.route)) return;
  if (probe && (!saved?.checkedAt || saved.owner !== m.owner || saved.route !== m.route ||
      saved.status !== 'connected' || pending.length)) return publicState(saved, 'error');
  const changingRoute = (saved?.route && saved.route !== m.route) || (grant?.route && grant.route !== m.route);
  if (changingRoute) {
    // A grant for one school origin never authorizes an automatic read on the
    // other. Stop old jobs even if the new login is later cancelled.
    await disconnect(origin, 'changed');
    await chrome.storage.session.set({ [key]: m.owner });
  } else {
    for (const [task, job] of pending) await finish(task, job);
  }
  const opened = await openAcademicTab(sender, { kind: 'session', probe, owner: m.owner, id: m.id,
    route: m.route, origin: origins[m.route], siteOrigin: origin,
    binding: saved?.binding || (grant?.owner === m.owner ? grant.binding : null) });
  return publicState(changingRoute ? null : saved, opened?.ok ? 'checking' : 'error');
}

async function identityChanged(key, job, reason = 'identity') {
  if (job.kind === 'session' || job.managed) return disconnect(job.siteOrigin, 'changed');
  await tell(job, 'error', { reason });
  await finish(key, job);
}

// Some menus omit the student number. Use only the identity supplied by a
// feature the user already opened, without making a separate profile request.
async function matchesFeature(job, account) {
  if (!account) return true;
  if (job.binding && account !== job.binding) return false;
  if (!job.managed) return true;
  const saved = await association(job.siteOrigin);
  if (saved?.owner !== job.owner || (saved.binding && saved.binding !== account)) return false;
  if (!saved.binding) {
    await chrome.storage.local.set({ [sessionKey(job.siteOrigin)]: { ...saved, binding: account } });
  }
  job.binding = account;
  return true;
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
    const saved = await association(url.origin);
    const binding = await fingerprint(m.owner, m.student);
    const key = sessionKey(url.origin);
    const owner = saved?.owner || grant?.owner || (await chrome.storage.session.get(key))[key];
    if (saved?.blocked || (owner && owner !== m.owner) || (saved?.route && saved.route !== m.route) ||
        (saved?.binding && saved.binding !== binding)) {
      return { enabled: false, route: null, reason: 'school-session' };
    }
    grant = { owner: m.owner, route: m.route, binding };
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
  if (details.kind !== 'session') {
    const saved = await association(details.siteOrigin);
    const key = sessionKey(details.siteOrigin);
    const owner = saved?.owner || (await chrome.storage.session.get(key))[key];
    if (saved?.blocked || (owner && owner !== details.owner) || (saved?.route && origins[saved.route] !== details.origin) ||
        (details.binding && saved?.binding && details.binding !== saved.binding)) {
      return { ok: false, reason: 'school-session' };
    }
    if (saved?.owner) {
      details.managed = true;
      details.binding ||= saved.binding;
    }
  }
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
      readOnly: m.readOnly === true, center: m.center === true,
      origin: origins[m.route], binding: grant?.owner === m.owner ? grant.binding : null });
  }
  if (!linked) return;
  const [key, job] = linked;
  if (m.type !== 'ENROLL_ACTION' || job.id !== m.id || job.owner !== m.owner) return;
  if (job.readOnly && !['show', 'refresh'].includes(m.action) && !(job.center && ['category', 'search', 'page', 'expand'].includes(m.action))) return { ok: false, reason: 'readonly' };
  const tabId = Number(key.slice(prefix.length));
  if (m.action !== 'show') {
    if (job.phase !== 'menu' || !job.courseDocument) return;
    if (m.action === 'review') {
      // Bind this read to the current document under the lock, then wait for the table outside it.
      const reviewResult = chrome.tabs.sendMessage(tabId, {
        type: 'ENROLL_CONTROL', action: 'review', item: m.item, query: m.query,
        term: m.term, schoolTerm: m.schoolTerm, category: m.category, prepareGroup: m.prepareGroup,
      }, { documentId: job.courseDocument }).catch(() => null);
      return { reviewResult };
    }
    if (!['category', 'search', 'expand', 'locate', 'enroll', 'refresh', 'page', 'withdraw'].includes(m.action)) return;
    let locked;
    if (m.action === 'enroll' || m.action === 'withdraw') {
      if (job.readOnly || !job.sessionAccount || (m.action === 'withdraw' && !job.center)) return { ok: false, reason: 'stale' };
      const { term, code, group } = m.target || {};
      if (!/^20\d\d-[123]$/.test(term) || !code || !group) return { ok: false, reason: 'stale' };
      const token = (m.action === 'withdraw' ? 'withdraw:' : '') + JSON.stringify([term, code, group]);
      const reserved = (await jobs()).some(([, other]) => other.kind === 'enrollment' &&
        other.siteOrigin === job.siteOrigin && other.owner === job.owner &&
        other.sessionAccount === job.sessionAccount && other.locks?.includes(token));
      if (reserved) return { ok: false, reason: 'uncertain' };
      // Reserve before sending. A lost reply or reload must not enable another click for the same class.
      locked = { ...job, returnToSite: false, locks: [...(job.locks || []), token] };
      await chrome.storage.session.set({ [key]: locked });
    }
    const reply = await chrome.tabs.sendMessage(tabId, {
      type: 'ENROLL_CONTROL', action: m.action, item: m.item, prepared: m.prepared, target: m.target,
      query: m.action === 'search' ? m.query : undefined,
    }, { documentId: job.courseDocument }).catch(() => null);
    if (locked) {
      if (!reply) return { ok: false, reason: 'uncertain' };
      if (reply.sent) return reply;
      await chrome.storage.session.set({ [key]: { ...locked, locks: job.locks || [] } });
    }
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
    if (m.type === 'GRADE_SESSION') return sessionControl(m, sender, url);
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
  if (m.type === 'GRADE_WATCH') return { watch: true, probe: !!job.probe, kind: job.kind || 'grades' };
  const academicLogin = m.type === 'GRADE_ACADEMIC_LOGIN' && academic && url.pathname === '/jwglxt/xtgl/login_slogin.html';
  if (academicLogin && !job.triedAcademicSso) {
    if (!await tell(job, 'checking')) { await finish(key, job); return; }
    // WebVPN authentication and the academic session are separate. Use the school's
    // SSO entry once in this tab; a return to the login form stays interactive.
    await chrome.storage.session.set({ [key]: { ...job, courseDocument: null, phase: 'login', menuVerified: false, triedAcademicSso: true } });
    return { url: job.origin + '/sso/jasiglogin' };
  }
  if (m.type === 'GRADE_NEEDS_USER' || academicLogin) {
    const saved = await association(job.siteOrigin);
    if (saved?.owner === job.owner && saved.status !== 'expired') {
      await chrome.storage.local.set({ [sessionKey(job.siteOrigin)]: { ...saved, status: 'expired' } });
    }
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
  if (m.type === 'GRADE_PROBE_DONE' && job.probe && job.probeDocument === sender.documentId && url.pathname === menu) {
    const checks = {};
    for (const feature of Object.keys(entryPaths)) {
      const value = m.checks?.[feature];
      checks[feature] = ['reached', 'missing', 'expired', 'blocked', 'unconfirmed', 'skipped'].includes(value)
        ? value : 'unconfirmed';
    }
    const current = await association(job.siteOrigin);
    if (current?.owner !== job.owner || current.route !== job.route) { await finish(key, job); return; }
    const expired = Object.values(checks).includes('expired');
    if (expired) await chrome.storage.local.set({ [sessionKey(job.siteOrigin)]: { ...current, status: 'expired' } });
    await tell(job, expired ? 'closed' : 'connected', { checks });
    await finish(key, job);
    return;
  }
  if (m.type === 'GRADE_MENU' && url.pathname === menu) {
    if (job.probeDocument) return;
    if (!await tell(job, 'reading')) { await finish(key, job); return; }
    const account = m.student ? await fingerprint(job.owner, m.student) : null;
    const menuVerified = !!account && account === job.binding;
    if (m.conflict || (account && job.binding && !menuVerified)) {
      await identityChanged(key, job);
      return;
    }
    if (account && job.sessionAccount && account !== job.sessionAccount) {
      await identityChanged(key, job, 'account-changed');
      return;
    }
    if (job.kind === 'session' || job.managed) {
      const current = await association(job.siteOrigin);
      const binding = account || job.binding || current?.binding || null;
      if ((current?.owner && current.owner !== job.owner) || (current?.binding && binding !== current.binding)) {
        await identityChanged(key, job);
        return;
      }
      const saved = { owner: job.owner, binding, checkedAt: Date.now(), status: 'connected',
        route: job.route || current?.route };
      await chrome.storage.local.set({ [sessionKey(job.siteOrigin)]: saved });
      if (job.kind === 'session') {
        if (job.probe) {
          const entries = {};
          for (const feature of Object.keys(entryPaths)) entries[feature] = menuEntry(feature, m.entries?.[feature]);
          await chrome.storage.session.set({ [key]: { ...job, probeDocument: sender.documentId } });
          return { entries };
        }
        await tell(job, 'connected');
        await finish(key, job);
        return;
      }
      job.binding = binding;
    }
    if (job.kind === 'enrollment' && account) job.sessionAccount = account;
    const feature = job.kind || 'grades';
    const raw = m.entries?.[feature];
    const entry = menuEntry(feature, raw);
    // Legacy menus without link metadata previously used the fixed, scoped fallback.
    if (!entry && raw && raw !== 'pending' && raw !== 'missing-link') {
      await tell(job, 'error', { reason: 'school-session' });
      await finish(key, job);
      return;
    }
    if (job.kind === 'curriculum') job.teachingEntry = entry;
    await chrome.storage.session.set({ [key]: { ...job, courseDocument: null, phase: 'menu', menuVerified } });
    if (job.kind === 'enrollment') return { url: job.origin + (entry || enrollment + '?gnmkdm=N253512&layout=default') };
    if (job.kind === 'curriculum') return { url: job.origin + studentProfile + '?gnmkdm=N100801&layout=default' };
    return { url: job.origin + (entry || grades + '?gnmkdm=N305005&layout=default') };
  }
  if (job.kind === 'session') return;
  if (job.kind === 'curriculum') {
    if (job.phase !== 'menu') return;
    if (url.pathname === studentProfile && m.type === 'PLAN_PROFILE') {
      if (m.student && !await matchesFeature(job, await fingerprint(job.owner, m.student))) {
        await identityChanged(key, job);
        return;
      }
      if (!await tell(job, 'reading')) { await finish(key, job); return; }
      if (!/^20\d\d$/.test(m.year) || typeof m.major !== 'string' || !m.major || m.major.length > 120) {
        return { url: job.origin + curriculum + personalPlanQuery };
      }
      await chrome.storage.session.set({ [key]: { ...job, profile: { year: m.year, major: m.major } } });
      return { url: job.origin + (job.teachingEntry || teachingPlan + '?gnmkdm=N153505&layout=default') };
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
      if (m.student && !await matchesFeature(job, await fingerprint(job.owner, m.student))) {
        await identityChanged(key, job);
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
      const account = m.student ? await fingerprint(job.owner, m.student) : '';
      if ((account && job.sessionAccount && account !== job.sessionAccount) || !await matchesFeature(job, account)) {
        await identityChanged(key, job, job.binding ? 'identity' : 'account-changed');
        return;
      }
      await chrome.storage.session.set({ [key]: { ...job, sessionAccount: account || job.sessionAccount, courseDocument: sender.documentId } });
      return { watch: true, center: !!job.center, locks: job.locks || [], canSubmit: !job.readOnly && !!m.student };
    }
    if (m.type === 'ENROLL_LEAVING' && job.courseDocument === sender.documentId) {
      if (m.reason === 'account-changed') {
        await identityChanged(key, job, m.reason);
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
    if (m.reason === 'identity' && job.managed) {
      await identityChanged(key, job);
      return;
    }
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
