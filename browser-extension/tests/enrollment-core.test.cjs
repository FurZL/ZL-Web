// No school or browser access. The same fixed script runs in the extension and the Android window.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const source = readFileSync(path.join(__dirname, '..', 'enrollment-core.js'), 'utf8');
const pathname = '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html';
const heading = '2026-2027学年第2学期\n';
const term = '2026-2';
const code = '00101', group = '甲班';

function fixture(round = '第一轮选课', locks = []) {
  const state = { calls: 0, student: { value: 'TEST0123' }, round, term: heading, active: '必修', replaced: true };
  const node = (innerText = '') => ({
    innerText, matches: () => false, closest: () => null, checkVisibility: () => true,
    getClientRects: () => [1], getAttribute: () => '', querySelector: () => null,
  });
  const header = { ...node(), cells: ['课号', '课程名称', '教学班号', '容量', '申请人数', '状态', '教师'].map(node) };
  const table = { ...node(), rows: [header] };
  function newRow() {
    const button = { ...node('选课'), matches: selector => selector === ':disabled' && state.disabled,
      click: () => { state.calls++; } };
    const row = { ...node(), cells: [code, '模拟课程', group, '50', '62', '', '老师'].map(node),
      closest: selector => selector === 'table' ? table : null,
      querySelectorAll: () => [button] };
    button.closest = selector => selector === 'tr' ? row : null;
    state.button = button;
    return row;
  }
  state.replace = () => { table.rows = [header, newRow()]; };
  state.duplicate = () => table.rows.push(newRow());
  state.replace();
  state.set = (column, text) => { table.rows[1].cells[column].innerText = text; };
  state.hiddenRefresh = () => {
    const hidden = () => ({ ...node('metadata'), getClientRects: () => [] });
    for (const row of table.rows) row.cells.unshift(hidden());
    state.replace = () => { table.rows[1].cells[0] = hidden(); };
  };
  const category = { ...node(), getAttribute: () => 'queryCourse(this,1)',
    closest: selector => selector.startsWith('.active') ? category : null };
  state.setTabs = (recognized, extra) => {
    const tabs = recognized ? [category] : [];
    if (extra) tabs.push({ ...category, getAttribute: () => 'other(this)' });
    state.tabs = { querySelectorAll: () => tabs };
  };
  const field = { ...node(), placeholder: '课程号/教学班', dispatchEvent() {} };
  let response;
  const lookup = { ...node('查询'), click() { if (state.replaced) state.replace(); response([]); } };
  const document = {
    body: { get innerText() { return state.term + state.round; } },
    addEventListener() {}, removeEventListener() {}, querySelector: selector => selector === '#nav_tab' ? state.tabs : null,
    querySelectorAll(selector) {
      if (selector.startsWith('input[type=hidden]')) return [state.student];
      if (selector.startsWith('[onclick')) { category.innerText = state.active; return [category]; }
      if (selector === 'table') return [table];
      if (selector === 'input[placeholder]') return [field];
      if (selector.startsWith('button,')) return [lookup];
      return [];
    },
  };
  const timers = new Map();
  const api = vm.runInNewContext(source, {
    document, location: { pathname }, Event, crypto: webcrypto, performance: { now: () => state.elapsed || 0 },
    MutationObserver: class { constructor(fn) { response = fn; } observe() {} disconnect() {} },
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; }, clearTimeout(ms) { timers.delete(ms); },
  });
  api.start({ canSubmit: true, locks, onLeave: reason => { state.reason = reason; } });
  state.read = () => api.collect().rows[0];
  state.submit = (row, prepared = false) => api.control({ action: 'enroll', item: row.id, prepared });
  state.review = prepareGroup => {
    const view = api.collect();
    let result;
    api.review({ item: view.search, query: code, term, schoolTerm: term, category: view.categories[0].id, prepareGroup },
      reply => { result = reply; });
    timers.get(450)?.();
    timers.get(9000)?.();
    return result;
  };
  return state;
}

test('a usable button and current first round are required for capacity overrides', () => {
  for (const title of ['第一轮选课', '第1轮选课', '选课轮次：1', '当前阶段：第一轮']) {
    const f = fixture(title);
    assert.equal(f.read().state, '超容量仍可申请');
    assert.equal(f.read().action, 'enroll');
    f.set(4, '50');
    assert.equal(f.read().state, '满额仍可申请');
    f.disabled = true;
    assert.equal(f.read().canApply, false);
    f.disabled = false;
    f.set(5, '限专业，不可选');
    assert.equal(f.read().canApply, false);
  }
  for (const title of ['', '第二轮选课', '第一轮选课\n第二轮选课', '第一轮选课结束后请查结果']) {
    const f = fixture(title);
    assert.equal(f.read().state, '已满');
    assert.equal(f.read().action, '');
  }
});

test('pending, submission, final placement and withdrawal are distinct', () => {
  const f = fixture();
  f.button.innerText = '退选';
  assert.equal(f.read().state, '结果待核对');
  for (const status of ['待筛选', '已申请', '已申请（待筛选）', '已选']) {
    f.set(5, status);
    assert.equal(f.read().state, '待筛选');
    assert.equal(f.read().action, '');
  }
  f.set(5, '已选上');
  assert.equal(f.read().state, '已选');
  f.set(5, '申请失败');
  assert.equal(f.read().state, '学校未受理');
});

test('a bare selected label requires a known round, and awaiting confirmation is never a receipt', () => {
  for (const [title, expected] of [
    ['', '结果待核对'], ['第1轮选课\n第2轮选课', '结果待核对'], ['第一轮选课结束后请查结果', '结果待核对'],
    ['第一轮选课', '待筛选'], ['第二轮选课', '已选'], ['选课轮次：3', '已选'],
  ]) {
    const f = fixture(title);
    for (const label of ['已选', '已选中', '选课成功']) {
      f.set(5, label);
      assert.equal(f.read().state, expected);
    }
    for (const label of ['待确认', '待本人确认', '已申请（待确认）']) {
      f.set(5, label);
      assert.equal(f.read().state, '结果待核对');
      assert.equal(f.read().canApply, false);
    }
    f.set(5, '已选上');
    assert.equal(f.read().state, '已选');
  }
});

test('only a fresh, unique, explicitly prepared section can be confirmed from the plan', () => {
  const f = fixture();
  const snapshot = f.read();
  const [batch] = f.review().rows;
  assert.equal(batch.canApply, true);
  assert.equal(batch.action, '');
  assert.equal(f.submit(batch).ok, false);
  assert.equal(f.submit(snapshot).ok, false);
  assert.equal(f.review('乙班').rows[0].action, '');
  f.replaced = false;
  assert.equal(f.review(group).reason, 'timeout');
  f.replaced = true;
  const [prepared] = f.review(group).rows;
  assert.equal(prepared.action, 'enroll');
  assert.equal(f.submit(prepared).ok, false);
  assert.equal(f.calls, 0);
  assert.equal(f.submit(prepared, true).sent, true);
  f.replace();
  assert.equal(f.submit(prepared, true).ok, false);
  assert.equal(f.review(group).rows[0].state, '结果待核对');
  assert.equal(f.calls, 1);
  const reload = fixture('第一轮选课', [JSON.stringify([term, code, group])]);
  assert.equal(reload.read().canApply, false);
});

test('a hidden metadata refresh never confirms a new teaching section', () => {
  const f = fixture();
  f.hiddenRefresh();
  assert.equal(f.review(group).reason, 'timeout');
  assert.equal(f.read().action, '');
});

test('the active school tab must uniquely match the recognized category at confirmation', () => {
  for (const tabs of [[false, false], [false, true], [true, true]]) {
    const f = fixture();
    f.setTabs(true, false);
    const [row] = f.review(group).rows;
    assert.equal(row.action, 'enroll');
    f.setTabs(...tabs);
    assert.equal(f.submit(row, true).ok, false);
    assert.equal(f.read().canApply, false);
    assert.equal(f.calls, 0);
  }
});

test('a stale selection cannot cross account, term, round, classification, teacher, button or row changes', () => {
  for (const change of [
    f => { f.term = '2026-2027学年第1学期\n'; }, f => { f.round = '第二轮选课'; },
    f => { f.active = '其他选修'; }, f => f.set(6, '新老师'), f => { f.disabled = true; },
    f => f.duplicate(), f => f.replace(), f => { f.student.value = 'TEST1234'; }, f => { f.elapsed = 121000; },
  ]) {
    const f = fixture();
    const [row] = f.review(group).rows;
    change(f);
    assert.equal(f.submit(row, true).ok, false);
    assert.equal(f.calls, 0);
  }
});
