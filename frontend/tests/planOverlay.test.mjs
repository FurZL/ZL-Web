import assert from 'node:assert/strict'
import test from 'node:test'
import { matchesGap, privateSchedules, referenceSlots, reviewPlan } from '../src/utils/preselection.ts'
import { suggestClasses } from '../src/utils/courseSuggestions.ts'

const slot = { name: '参照课', weekday: 2, lesson_start: 1, lesson_end: 3, weeks: [1, 3, 5, 7] }
const record = { id: 's', is_archived: false, is_public: false, slots: [slot], owner: { id: 'self' } }
const course = {
  id: 'a', name: '测试课程', code: '0001', group: '01', campus: '下沙', credits: '2', slots: [
    { ...slot, name: '测试课程', lesson_start: 3, lesson_end: 4, weeks: [3, 4, 5] },
  ],
}

test('参照仅限本人私有未存档课表，忽略个人日程和缺周次记录', () => {
  assert.deepEqual(privateSchedules([
    record, { ...record, is_public: true }, { ...record, is_archived: true }, { ...record, owner: { id: 'other' } },
  ], 'self'), [record])
  assert.deepEqual(privateSchedules([record], ''), [])
  assert.deepEqual(referenceSlots({ ...record, slots: [slot, { ...slot, kind: 'event' }, { ...slot, weeks: [] }] }), [slot])
})

test('按实际重叠周次标记冲突，不把参照课写入预选或替换原清单', () => {
  const catalog = new Map([['a', course]])
  const result = reviewPlan([course], catalog, referenceSlots(record))
  assert.equal(result.conflicts, 1)
  assert.deepEqual(result.rows[0].references, ['参照课'])
  assert.deepEqual(result.rows[0].conflicts, [3, 5])
  assert.deepEqual(result.slots, course.slots)
  assert.equal(reviewPlan([course], catalog).conflicts, 0)
  assert.equal(reviewPlan([course], new Map(), [slot]).conflicts, 0)
})

test('空档筛选遵循当前教学周、星期和节次，只使用完整排课', () => {
  assert.ok(matchesGap(course, 2, 3, null))
  assert.ok(matchesGap(course, 2, 4, 5))
  assert.ok(!matchesGap(course, 2, 3, 1))
  assert.ok(!matchesGap(course, 2, 2, 3))
  assert.ok(!matchesGap(course, 1, 3, 3))
  assert.ok(!matchesGap({ ...course, slots: [{ ...slot, weeks: [] }] }, 2, 1, null))
})

test('培养计划推荐避开确认叠加的时段，不通过课名推断是否已选', () => {
  const row = { name: course.name, code: course.code, credits: 2, term: 1, scope: 'major', nature: 'required', status: 'missing' }
  const advice = { ready: true, rows: [row], groups: [{ scope: 'major', required: [row], elective: 0 }] }
  const alternative = { ...course, id: 'b', group: '02', slots: [{ ...slot, weekday: 3 }] }
  const result = suggestClasses(advice, 1, [course, alternative], [], '', [slot])
  assert.deepEqual(result.picks.map(p => p.course.id), ['b'])
})

test('缺成绩时仅列本学期计划内开课，不判断缺学分或猜测学期', () => {
  const row = { name: course.name, code: course.code, credits: 2, term: 1, scope: 'major', nature: 'required', status: 'review' }
  const advice = { ready: false, rows: [row], groups: [] }
  const find = (term, reference = []) => suggestClasses(advice, term, [course], [], '', reference).picks
  assert.deepEqual(find(1), [{ course, row, gap: undefined, alternatives: 0 }])
  assert.deepEqual(find(2), [])
  assert.deepEqual(find(null), [])
  assert.deepEqual(find(1, [slot]), [])
  assert.equal(row.status, 'review')
})
