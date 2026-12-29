import assert from 'node:assert/strict'
import test from 'node:test'
import { compareLiveSelection, parseLiveSelection } from '../src/utils/liveSelection.ts'

const term = '2031-2'
const row = {
  code: '00101', group: '(2031-2032-2)-00101-02', course: '模拟课程（甲）', state: '待筛选', teacher: '测试教师',
  time: '周一 1-2 节 1-8 周', location: '模拟楼 101', credits: '2.00', taken: '62', capacity: '50',
}
const snapshot = { term, firstRound: true, identity: 'verified', complete: true, rows: [row] }

test('保留完整班号、待筛选和超容量信息，实时更新不复用源数据对象', () => {
  const source = { ...snapshot, rows: [{ ...row }] }
  const first = parseLiveSelection(source, term)
  assert.deepEqual(first, snapshot)
  source.rows[0].state = '未选上'
  source.rows[0].taken = '0'
  source.rows[0].capacity = '0'
  assert.deepEqual(parseLiveSelection(source, term), source)
  assert.deepEqual(first, snapshot)
})

test('缺失账号可临时展示，冲突和跨学期记录必须清除', () => {
  const partial = { ...snapshot, identity: 'missing', complete: false }
  assert.deepEqual(parseLiveSelection(partial, term), partial)
  assert.equal(parseLiveSelection(snapshot, '2031-1'), null)
  assert.equal(parseLiveSelection(null, term), null)
  assert.equal(parseLiveSelection({}, term), null)
  for (const bad of [{ identity: 'conflict' }, { identity: 'conflict', rows: [] }, { term: '2030-2' },
    { rows: [row, row] }, { rows: null }, { complete: 1 }, { firstRound: 'true' },
    { owner: 'other' }, { accountHint: '不应进入快照' }]) assert.equal(parseLiveSelection({ ...snapshot, ...bad }, term), null)
})

test('单次最多接收 60 个不同教学班，超限不静默截断', () => {
  const rows = Array.from({ length: 61 }, (_, index) => ({ ...row, group: '(2031-2032-2)-00101-' + (10 + index) }))
  assert.equal(parseLiveSelection({ ...snapshot, rows: rows.slice(0, 60) }, term)?.rows.length, 60)
  assert.equal(parseLiveSelection({ ...snapshot, rows }, term), null)
})

test('只接受明确的课号、完整班号和展示字段，拒收操作指令或畸形记录', () => {
  for (const patch of [
    { group: '02' }, { group: '(2031-2032-1)-00101-02' }, { group: '(2031-2032-2)-00102-02' },
    { group: '(2031-2032-2)-00101-2' }, { group: '(2031-2032-2)-00101-02A1' }, { code: '101' },
    { state: '已申请' }, { action: 'enroll' }, { canApply: true }, { teacher: '<b>异常</b>' },
    { course: '' }, { credits: '-2' }, { credits: '2.0 学分' }, { location: '教室'.repeat(251) },
    { capacity: '50人' }, { time: ['周一'] }, { taken: 62 }, { course: '异常\u0000内容' },
  ]) assert.equal(parseLiveSelection({ ...snapshot, rows: [{ ...row, ...patch }] }, term), null)
  for (const suffix of ['02A', '0101']) {
    const valid = { ...row, group: '(2031-2032-2)-00101-' + suffix, credits: '', capacity: '', taken: '' }
    assert.deepEqual(parseLiveSelection({ ...snapshot, rows: [valid] }, term)?.rows, [valid])
  }
})

test('保留仅学校可见的记录，同课异班只标待核对，不改预选也不推断退选', () => {
  const planned = [{ id: 'a', code: row.code, group: row.group }, { id: 'b', code: row.code, group: '(2031-2032-2)-00101-03' }]
  const extra = { ...row, group: '(2031-2032-2)-00101-04', state: '已选' }
  const planBefore = structuredClone(planned)
  for (const complete of [false, true]) {
    const current = { ...snapshot, complete, rows: [row, extra] }
    assert.deepEqual(compareLiveSelection(current, planned), {
      rows: [{ row, inPlan: true }, { row: extra, inPlan: false }],
      unmatched: [planned[1]],
    })
    assert.deepEqual(compareLiveSelection({ ...current, rows: [] }, planned), { rows: [], unmatched: planned })
  }
  assert.deepEqual(planned, planBefore)
})
