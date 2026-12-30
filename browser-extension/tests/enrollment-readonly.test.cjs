// Only the real worker runs. All browser APIs, tabs and identities are in memory.
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const worker = readFileSync(path.join(__dirname, '..', 'grades-worker.js'), 'utf8');
const site = { tab: { id: 11, windowId: 1 }, frameId: 0, documentId: 'site', url: 'http://localhost:5173/educlient' };
const school = { tab: { id: 22, windowId: 1 }, frameId: 0 };
const job = { id: '00000000-0000-4000-8000-000000000119', owner: 'fixture' };
const student = 'TEST0123';

function harness() {
  const session = {};
  const controls = [];
  const updates = [];
  const events = [];
  let listener;
  const chrome = {
    runtime: { onMessage: { addListener(fn) { listener = fn; } } },
    storage: {
      local: { async get() { return {}; } },
      session: {
        async get(key) { return structuredClone(key === null ? session : { [key]: session[key] }); },
        async set(items) { Object.assign(session, structuredClone(items)); },
        async remove(key) { delete session[key]; },
      },
    },
    tabs: {
      onRemoved: { addListener() {} },
      async create() { return school.tab; },
      async update(id, options) { updates.push({ id, ...options }); return school.tab; },
      async sendMessage(id, message, { documentId }) {
        if (id === site.tab.id && documentId === site.documentId) {
          events.push(message);
          return { active: true };
        }
        controls.push({ id, documentId, action: message.action });
        return { ok: true };
      },
    },
    windows: { async update() {} },
  };
  const navigator = { locks: { request: async (_, fn) => fn() } };
  vm.runInNewContext(worker, { chrome, navigator, URL, TextEncoder, crypto: webcrypto });
  function send(sender, message) {
    return new Promise(resolve => {
      assert.equal(listener(message, sender, value => resolve(structuredClone(value))), true);
    });
  }
  const action = (name, data) => send(site, { ...job, type: 'ENROLL_ACTION', action: name, ...data });
  return { send, action, controls, updates, events };
}

for (const route of ['webvpn', 'direct']) {
  test('read-only enrollment connection stays passive across document reloads (' + route + ')', async () => {
    const { send, action, controls, updates, events } = harness();
    const opened = await send(site, { ...job, type: 'ENROLL_OPEN', route, readOnly: true });
    assert.equal(opened.ok, true);
    const menu = { ...school, documentId: 'menu', url: updates[0].url };
    const { url } = await send(menu, { type: 'GRADE_MENU', student });
    const doc = { ...school, documentId: 'classes', url };
    const documentMessage = { type: 'ENROLL_DOCUMENT', student };
    const permission = await send(doc, documentMessage);
    assert.equal(permission.watch, true);
    assert.equal(permission.canSubmit, false);
    await send(doc, { type: 'ENROLL_VIEW', view: { state: 'open', rows: [] } });
    assert.equal(events.at(-1).event, 'view');

    const query = { item: 'search', term: '2026-2', schoolTerm: '2026-2', category: 'fixture', query: '00101' };
    const target = { term: query.term, code: query.query, group: '甲班' };
    const attempts = [
      ['search', query], ['category', { item: 'category' }], ['expand', { item: 'panel' }],
      ['locate', { item: 'row' }], ['review', query], ['review', { ...query, prepareGroup: target.group }],
      ['enroll', { item: 'row', target }], ['enroll', { item: 'row', target, prepared: true }],
    ];
    for (const [name, fields] of attempts) {
      // A later action cannot downgrade the readOnly flag captured at ENROLL_OPEN.
      for (const data of [fields, { ...fields, readOnly: false }]) {
        assert.deepEqual(await action(name, data), { ok: false, reason: 'readonly' }, name);
      }
    }
    assert.deepEqual(controls, []);
    assert.equal(updates.length, 1, 'denied actions must not activate or navigate the school tab');

    assert.equal((await action('show')).ok, true);
    assert.equal(updates.at(-1).active, true);
    await send(doc, { type: 'ENROLL_LEAVING' });
    const reload = await send({ ...doc, documentId: 'reloaded' }, documentMessage);
    assert.equal(reload.watch, true);
    assert.equal(reload.canSubmit, false);
    assert.deepEqual(await action('review', query), { ok: false, reason: 'readonly' });
    assert.deepEqual(await action('enroll', { item: 'row', target }), { ok: false, reason: 'readonly' });
    assert.equal((await action('refresh')).ok, true);
    assert.deepEqual(controls, [{ id: school.tab.id, documentId: 'reloaded', action: 'refresh' }]);
  });
}
