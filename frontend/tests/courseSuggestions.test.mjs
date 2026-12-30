import assert from 'node:assert/strict'
import test from 'node:test'
import { checkCurriculum, summarizeCurriculum } from '../src/utils/curriculum.ts'
import { curriculumTerm, suggestClasses } from '../src/utils/courseSuggestions.ts'

const course = (code, extra = {}) => ({
  code, name: `课程${code}`, credits: 2, term: 4, scope: 'major', nature: 'required', module: '', ...extra,
})
const section = ({ code, name, credits }, weekday = 0, group = '01', weeks = [1, 3]) => ({
  id: `${code}-${group}`, code, name, credits: String(credits), group, campus: '下沙', warning: '',
  slots: [{ weekday, lesson_start: 1, lesson_end: 2, weeks }],
})
const ids = result => result.picks.map(p => p.course.id)

function advice(courses, grades = [], extra = {}) {
  const plan = { courses, targets: {}, notes: [], ...extra }
  const { rows } = checkCurriculum(plan, grades)
  return { owner: 'student', ready: true, school: grades === null, rows, groups: summarizeCurriculum(plan, rows) }
}

test('用入学年换算学期，缺少起始年时不猜测有学期要求的课程', () => {
  assert.equal(curriculumTerm('2025-1', 2025), 1)
  assert.equal(curriculumTerm('2026-2', 2025), 4)
  assert.equal(curriculumTerm('2030-2', 2025), 12)
  for (const term of ['2024-2', '2031-1', '2026-3', '2026']) assert.equal(curriculumTerm(term, 2025), null)
  const semester = curriculumTerm('2026-2', null)
  assert.equal(semester, null)
  const a = course('A')
  const catalog = [section(a)]
  assert.deepEqual(ids(suggestClasses(advice([a]), semester, catalog, [], '')), [])
  assert.deepEqual(ids(suggestClasses(advice([{ ...a, term: null }]), semester, catalog, [], '')), ['A-01'])
  assert.deepEqual(ids(suggestClasses({ ...advice([a]), ready: false }, 4, catalog, [], '')), [])
})

test('教务核查只推荐本学期及之前未修或未通过的课，跳过已修和在修', () => {
  const rows = [
    course('A', { official_status: 'complete' }),
    course('B', { official_status: 'missing', in_progress: true }),
    course('C', { official_status: 'failed', term: 2 }),
    course('D', { official_status: 'missing' }),
    course('E', { official_status: 'missing', term: 5 }),
  ]
  const catalog = rows.map((r, i) => section(r, i))
  assert.deepEqual(ids(suggestClasses(advice(rows, null), 4, catalog, [], '')), ['C-01', 'D-01'])
})

test('成绩核查排除通过和待核对课程，同学期优先未通过的课', () => {
  const rows = ['A', 'B', 'C', 'D'].map(code => course(code))
  const grades = ['80', '缓考', '55'].map((score, i) => ({
    course_code: rows[i].code, course_name: rows[i].name, credits: '2', score,
  }))
  const catalog = rows.map((r, i) => section(r, i))
  assert.deepEqual(ids(suggestClasses(advice(rows, grades), 4, catalog, [], '')), ['C-01', 'D-01'])
})

test('同课多班按校区和周次选空闲班，区分时间待定和所有班次冲突', () => {
  const [a, b, c] = ['A', 'B', 'C'].map(code => course(code))
  const catalog = [
    { ...section(a, 1, '01'), campus: '临平' }, section(a, 0, '02'), section(a, 0, '03', [2, 4]),
    section(b), { ...section(c, 2), warning: '排课不完整' },
  ]
  const result = suggestClasses(advice([a, b, c]), 4, catalog, [section(course('X'))], '下沙')
  assert.deepEqual(ids(result), ['A-03'])
  assert.equal(result.picks[0].alternatives, 1)
  assert.equal(result.conflicts, 1)
  assert.equal(result.pending, 1)
})

test('同一课号选两个班只抵一次选修缺口，补足后停止推荐且不改学校学分', () => {
  const rows = ['A', 'B', 'C'].map((code, i) =>
    course(code, { nature: 'elective', term: i + 1, official_status: 'missing' }))
  const checked = advice(rows, null, {
    school_requirements: [{ scope: 'major', nature: 'elective', target: 6, earned: 2, remaining: 4 }],
  })
  const selected = [section(rows[0]), section(rows[0], 1, '02')]
  const catalog = rows.map((r, i) => section(r, i + 2, '03'))
  const result = suggestClasses(checked, 4, catalog, selected, '')
  assert.deepEqual(ids(result), ['B-03'])
  assert.equal(result.picks[0].gap, 2)
  assert.deepEqual(ids(suggestClasses(checked, 4, catalog, [...selected, catalog[1]], '')), [])
  assert.equal(checked.groups[0].elective, 2)
  assert.equal(checked.groups[0].schoolGap, 4)
})

test('预选中提前修读的选修计入同类缺口，但不会提前推荐其他后续课程', () => {
  const rows = [6, 4, 7].map((term, i) => course('E' + i, { nature: 'elective', term }))
  const state = advice(rows, [], { targets: { major: 2 } })
  const catalog = rows.map((r, i) => section(r, i))
  assert.deepEqual(ids(suggestClasses(state, 4, catalog, [], '')), ['E1-01'])
  assert.deepEqual(ids(suggestClasses(state, 4, catalog, [catalog[0]], '')), [])
})

test('课程号、名称和学分必须同时匹配，允许全角字符、空白和星标', () => {
  const row = course('MA01', { name: '高等数学★' })
  const base = section(row)
  const catalog = [
    { ...base, id: 'wrong-code', code: 'MA1' }, { ...base, id: 'wrong-name', name: '高等数学B' },
    { ...base, id: 'wrong-credits', credits: '3' }, { ...base, id: 'unknown-credits', credits: '' },
    { ...base, id: 'match', code: ' ｍａ０１', name: '高等 数学', credits: '２.０' },
  ]
  const result = suggestClasses(advice([row]), 4, catalog, [], '')
  assert.deepEqual(ids(result), ['match'])
  assert.equal(result.picks[0].alternatives, 0)
})

test('建议之间也要避开冲突，可切换同课其他班，最多推荐三门', () => {
  const [a, b, c, d, e] = ['A', 'B', 'C', 'D', 'E'].map((code, i) => course(code, { term: i + 1 }))
  const catalog = [section(a), section(b), section(c), section(c, 1, '02'), section(d, 2), section(e, 3)]
  const result = suggestClasses(advice([a, b, c, d, e]), 5, catalog, [], '')
  assert.deepEqual(ids(result), ['A-01', 'C-02', 'D-01'])
})
