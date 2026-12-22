import test from 'node:test'
import assert from 'node:assert/strict'
import { schoolSlots } from '../src/utils/schoolSchedule.ts'
import { mergeScheduleSlots, formatWeeks, parseWeekSelection, describeWeeks, conflictingWeeks } from '../src/components/schedule/calendar.ts'

const base = { kind: 'course', name: '换教室实验', weekday: 4, lesson_start: 3, lesson_end: 4, campus: '下沙', location: 'A101', weeks: [1, 3] }

test('preserve distinct rooms, campuses, week sets and unknown weeks during editing', () => {
  const raw = [base, { ...base, location: 'B202', weeks: [2, 4] }, { ...base, campus: '临平' }, { ...base, weeks: [] }]
  assert.deepEqual(mergeScheduleSlots([...raw, structuredClone(base)]), raw)
  assert.deepEqual(mergeScheduleSlots([base, { ...base, weeks: [2, 4] }]).length, 2)
})

test('week selection preserves gaps and parity', () => {
  assert.deepEqual(parseWeekSelection(formatWeeks([1, 2, 3, 5, 7, 9])), [1, 2, 3, 5, 7, 9])
  assert.equal(describeWeeks([1, 3, 5, 7]), '1–7 周 · 单周')
  assert.equal(describeWeeks([2, 4, 6, 8]), '2–8 周 · 双周')
  assert.equal(describeWeeks([1, 2, 3, 5, 6]), '1–3、5–6 周')
  assert.equal(describeWeeks([]), '待补周次')
})

test('time conflicts require overlap in weekday, lessons and actual weeks', () => {
  const even = { ...base, weeks: [2, 4] }
  const overlap = { ...base, lesson_start: 4, weeks: [3, 5] }
  const otherDay = { ...base, weekday: 3 }
  assert.deepEqual(conflictingWeeks([base, even, overlap, otherDay]), [[3], [], [3], []])
})

test('return only validated course fields and never silently drop a malformed row', () => {
  const incoming = { ...base, weeks: [3, 1, 3], teacher: 'synthetic', nested: { field: 'ignored' } }
  assert.deepEqual(schoolSlots([incoming]), [base])
  assert.deepEqual(incoming.weeks, [3, 1, 3])
  for (const bad of [
    { name: ' ' }, { lesson_start: 0 }, { lesson_end: 2 }, { lesson_end: 25 }, { weekday: 7 },
    { weeks: [] }, { weeks: [54] }, { weeks: ['1'] }, { location: 'a'.repeat(256) }, { campus: {} },
  ]) assert.equal(schoolSlots([base, { ...base, ...bad }]), null)
  assert.equal(schoolSlots(Array(501).fill(base)), null)
})
