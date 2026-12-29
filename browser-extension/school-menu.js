// 扩展与 Android 共用。只读菜单属性，不执行校方 onclick 或导航到原始链接。
const readSchoolMenu = function (feature) {
  const labels = {
    schedule: /^(个人课表查询|学生课表查询|我的课表|个人课表)$/,
    enrollment: /^(自主选课|学生自主选课)$/,
    grades: /^(学生成绩查询|学生个人成绩查询|个人成绩查询|成绩查询)$/,
    curriculum: /^(教学执行计划|教学执行计划查询|执行计划预览)$/
  }
  const label = labels[feature]
  if (!label || document.readyState === 'loading') return 'pending'
  // 选课菜单和信息查询可能都有同名的个人课表，模块号不能混用。
  function inQueryMenu(item) {
    for (let group = item.parentElement; group && group !== document.body; group = group.parentElement) {
      for (const title of group.querySelectorAll(':scope > a,:scope > button,:scope > [role=button],:scope > .panel-heading,:scope > .dropdown-toggle')) {
        if (title.textContent.replace(/\s/g, '') === '信息查询') return true
      }
    }
    return false
  }
  const entries = new Set(), queryEntries = new Set()
  let matched = false
  for (const item of document.querySelectorAll('a,button,[role=menuitem],[onclick],[data-url],[data-href],[data-gnmkdm]')) {
    const name = (item.textContent || '').replace(/\s/g, '')
    if (!label.test(name) && !label.test(item.title) && !label.test(item.getAttribute('aria-label'))) continue
    matched = true
    const parts = []
    for (const attr of item.attributes) {
      if (/^(href|onclick|id|data-[\w-]+|name|gnmkdm|url)$/i.test(attr.name)) parts.push(attr.value)
    }
    const paths = new Set(), codes = new Set()
    for (const part of parts) {
      // 只识别静态字段。WebVPN 的地址、用户标识、令牌和其他参数不离开页面。
      const re = /(?:https?:\/\/[^/'"\s]+)?(?:\/jwglxt)?\/?(?:kbcx|cjcx|xsxk|jxzxjhgl)\/\w+\.html\b/gi
      for (let m; (m = re.exec(part));) {
        if (m.index && !/['"\s(,=]/.test(part[m.index - 1])) continue
        if (/^https?:/i.test(m[0]) && new URL(m[0]).origin !== location.origin) continue
        paths.add(m[0].replace(/^https?:\/\/[^/]+/i, '').replace(/^\/?(?:jwglxt\/)?/, ''))
      }
      const id = /(?:^|[="'\s,(])N\d{3,8}(?=$|[&"'\s,)])/g
      for (let m; (m = id.exec(part));) codes.add(m[0].slice(m[0].indexOf('N')))
    }
    if (paths.size > 1 || codes.size > 1) return 'ambiguous'
    if (!paths.size) continue
    const entry = [...paths][0] + '|' + ([...codes][0] || '')
    entries.add(entry)
    if (feature === 'schedule' && inQueryMenu(item)) queryEntries.add(entry)
  }
  if (queryEntries.size === 1) return [...queryEntries][0]
  if (entries.size > 1) return 'ambiguous'
  return [...entries][0] || (matched ? 'missing-link' : 'pending')
};
