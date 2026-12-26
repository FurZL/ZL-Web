import assert from 'node:assert/strict'
import test from 'node:test'
import { compareSection, reviewCodes } from '../src/utils/enrollmentReview.ts'
import {
  checkPlan, courseConflicts, courseQuery, filterCourses, requiresReview, reviewPlan, schoolSource,
  selectionTermLabel,
} from '../src/utils/preselection.ts'

const slot = { weekday: 0, lesson_start: 1, lesson_end: 2, weeks: [1, 3, 5, 7] }
const course = {
  id: 'a', name: '线性代数', code: 'MA101', group: '01', teacher: '王老师', category: '专业课',
  campus: '下沙', time: '周一 1-2 节 1-7 单周', location: '教学楼 101', slots: [slot], warning: '',
}
const other = { ...course, id: 'b', group: '02', teacher: '李老师', slots: [{ ...slot, weeks: [2, 4, 6, 8] }] }
const unknown = { ...course, id: 'c', campus: '临平', category: '公选', slots: [], time: '待定' }
const options = [course, other, unknown]
const catalog = new Map(options.map(c => [c.id, c]))
const term = '2026-2'

test('整表只核对有效课号，保留前导零并合并同课异班', () => {
  const rows = [course, other, { ...course, code: ' 0012 ' }, { ...course, code: '12' },
    { ...course, code: '' }, { ...course, group: '', code: 'no-group' }, { ...course, code: 'a'.repeat(101) }]
  assert.deepEqual(reviewCodes(rows), ['MA101', '0012', '12'])
})

test('只有课号和教学班唯一匹配才显示学校结果，保留未查明状态', () => {
  const row = { ...course, state: '已选', places: '0' }
  assert.deepEqual(compareSection(course, [row]), { state: '已选', details: ['剩余 0'] })
  for (const rows of [undefined, [], [row, row], [{ ...row, group: '1' }], [{ ...row, code: 'MA102' }],
    [{ ...row, state: '已请求，请核对学校结果' }], [{ ...row, state: '已申请' }]]) {
    assert.equal(compareSection(course, rows).state, '待核对')
  }
  assert.equal(compareSection({ ...course, group: '' }, [{ ...row, group: '' }]).state, '待核对')
})

test('教务状态和字段变更单独呈现，缺值、空白、全角、合并时间地点不报虚假变更', () => {
  const row = { ...course, state: '已满', teacher: '李老师', time: '星期一 １–２ 节 1-7 单周', campus: '', location: undefined }
  const result = compareSection(course, [row])
  assert.equal(result.state, '已满')
  assert.deepEqual(result.details, ['教师变更提示 · 教务显示 李老师'])
  const changed = compareSection(course, [{ ...row, time: '周三', campus: '临平', location: '302' }])
  assert.equal(changed.details.length, 4)
  assert.ok(!compareSection(course, [{ ...row, time: '周一 教学楼101', combinedTime: true }])
    .details.some(text => text.includes('时间变更')))
})

test('搜索支持多个词、全角字符、编号和校区类别日期组合筛选', () => {
  assert.deepEqual(filterCourses(options, ' ｍａ１０１  王 ', '下沙', '专业课', 0), [course])
  assert.deepEqual(filterCourses(options, '02', '', '', null), [other])
  assert.deepEqual(filterCourses(options, '', '', '', 1), [])
  assert.deepEqual(filterCourses(options, '', '', '公选', -1), [unknown])
  assert.deepEqual(filterCourses(options, '', '', '', null), options)
})

test('冲突需同时满足星期、节次、周次，跨多个时间段时合并去重', () => {
  assert.deepEqual(courseConflicts(course, [course, other, unknown]), [])
  const overlap = { ...other, slots: [
    { ...slot, lesson_start: 2, lesson_end: 3, weeks: [7, 5] },
    { ...slot, weeks: [3, 5] },
    { ...slot, weekday: 2 },
    { ...slot, lesson_start: 3, lesson_end: 4 },
  ] }
  assert.deepEqual(courseConflicts(course, [overlap]), [3, 5, 7])
  const review = reviewPlan([course, overlap], new Map([[course.id, course], [overlap.id, overlap]]))
  assert.equal(review.conflicts, 2)
  assert.deepEqual(review.rows[1].conflicts, [3, 5, 7])
})

test('时间缺失、越界和只解析部分时段的记录需人工核对，缺周次不视为每周上课', () => {
  const partial = { ...other, slots: [other.slots[0], { ...slot, weeks: [] }, { ...slot, weekday: 7 },
    { ...slot, lesson_end: 0 }, { ...slot, weeks: [54] }] }
  assert.equal(requiresReview({ ...course, warning: '另有实习安排' }), true)
  const result = reviewPlan([course, partial, unknown], catalog)
  assert.equal(result.incomplete, 2)
  assert.equal(result.conflicts, 0)
  assert.deepEqual(result.slots, [slot, other.slots[0]])
})

test('历史快照即使课号和班号相同也不可自动替换、排课或带入查询', () => {
  const outdated = { ...course, id: 'old' }
  const result = reviewPlan([outdated, course], catalog)
  assert.equal(result.stale, 1)
  assert.equal(result.rows[0].course, outdated)
  assert.deepEqual(result.slots, [slot])
  assert.equal(result.conflicts, 0)
  assert.equal(courseQuery(outdated, term, catalog), null)
  const query = courseQuery(course, term, catalog)
  assert.equal(query.code, course.code)
  assert.equal(query.planned.group, course.group)
  assert.equal(query.planned.term, '2026–2027 学年 第二学期')
  assert.equal(selectionTermLabel('unknown'), 'unknown')
  const noCode = { ...course, code: '' }
  assert.equal(courseQuery(noCode, term, new Map([[course.id, noCode]])).code, course.name)
})

test('按本人、学期和保存顺序恢复清单。拒绝错账号、错学期、丢失或重复记录', () => {
  const plan = { term, owner_id: 'member', course_ids: ['b', 'a'], courses: [course, other] }
  assert.deepEqual(checkPlan(plan, 'member', term), [other, course])
  assert.throws(() => checkPlan(plan, 'another', term), /账号/)
  assert.throws(() => checkPlan(plan, 'member', '2026-1'), /学期/)
  for (const change of [{ courses: [course] }, { courses: [other, other] }, { course_ids: ['a', 'c'] }, { course_ids: ['b', 'b'] }]) {
    assert.throws(() => checkPlan({ ...plan, ...change }, 'member', term), /不完整/)
  }
})

test('原文和附件仅允许学校域名，拒绝伪装地址和脚本', () => {
  const url = 'https://jwc.zstu.edu.cn/news/notice.htm'
  assert.equal(schoolSource(url), url)
  for (const unsafe of ['', 'javascript:alert(1)', 'https://zstu.edu.cn.evil.invalid', 'https://x@jwc.zstu.edu.cn', 'https://fakezstu.edu.cn']) {
    assert.equal(schoolSource(unsafe), undefined)
  }
})
