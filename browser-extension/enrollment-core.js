(() => {
  const path = '/jwglxt/xsxk/zzxkyzb_cxZzxkYzbIndex.html';
  if (location.pathname !== path) return;

  const columns = {
    code: /^(课程代码|课程号|课程编号|课程编码|课号)$/, course: /^课程名(称)?$/,
    group: /^教学班(号|名|名称|代码|编号)?$/, teacher: /^(任课教师|授课教师|上课教师|教师(姓名|名称)?|教学班教师)$/,
    time: /^(上课时间(及地点)?|时间地点)$/, location: /^(上课地点|教学地点|上课教室|教室|上课场地|场地|地点|场地名称)$/, campus: /^(上课|开课|所属)?校区$/,
    capacity: /^(容量|教学班容量|可选人数|人数上限)$/, taken: /^(已选人数|已选|申请人数|已申请人数|预选人数)$/,
    places: /^(余量|余数|剩余(容量|人数|名额)?)$/, state: /^(选课状态|状态|选中状态)$/,
  };
  const keys = new WeakMap();
  let submitted, current;
  let previous = '';
  let scheduled = false;
  let watching = false;
  let canSubmit = false;
  let manageCourses = false;
  let onChange, onLeave;
  let reviewing = false, prepared;
  let generation = 0;
  const confirmationLifetime = 120000;

  // 安卓在校方页面的脚本环境执行。只读路径不依赖页面可能重新定义的 Map 和 Set 方法。
  // 校方脚本在 Android 的页面环境中改变了 some/filter 的回调语义。
  // 按实际元素遍历，不修改学校页面的原型或运行环境。
  function matching(items, accept) {
    const result = [];
    for (const item of items) if (accept(item)) result.push(item);
    return result;
  }
  function anyMatch(items, accept) {
    for (const item of items) if (accept(item)) return true;
    return false;
  }

  function addDistinct(values, value) {
    if (!values.includes(value)) values.push(value);
  }
  function schoolIdentity() {
    const ids = [];
    for (const node of document.querySelectorAll('input[type=hidden][name=xh],input[type=hidden]#xh')) {
      if (node.value.trim()) addDistinct(ids, node.value.trim());
    }
    for (const match of document.body.innerText.matchAll(/(?:^|\s)学号\s*[:：]\s*([A-Za-z0-9-]{4,32})(?=\s|$)/g)) addDistinct(ids, match[1]);
    const account = ids.length === 1 && /^[\w-]{4,32}$/.test(ids[0]) ? ids[0] : '';
    return { account, identity: account ? 'verified' : ids.length ? 'conflict' : 'missing',
      malformed: !account && ids.length === 1 };
  }
  const schoolAccount = () => schoolIdentity().account;
  // 只读窗口只接收字段状态。选课操作仍须用完整账号独立校验。
  function selectionStatus() {
    const { identity, malformed } = schoolIdentity();
    return { identity: malformed ? 'invalid' : identity, term: schoolTerm(document.body.innerText) };
  }
  const newId = () => crypto.randomUUID?.() ||
    Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  let linkedAccount;
  let cancelReview;
  let interaction = 0;
  const inputEvents = ['pointerdown', 'keydown', 'input', 'change'];
  const emptyMessage = /暂无(?:可选)?课程|没有符合条件的(?:课程|教学班)|无符合条件的记录/;

  function visible(el) {
    return el && typeof el.closest === 'function' && typeof el.getClientRects === 'function' && !el.closest('[hidden],[aria-hidden=true],[inert]') && el.getClientRects().length > 0 &&
      (el.checkVisibility ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) :
        getComputedStyle(el).visibility === 'visible' && getComputedStyle(el).opacity !== '0');
  }
  function anyVisible(selector) {
    for (const el of document.querySelectorAll(selector)) if (visible(el)) return true;
    return false;
  }
  function label(el) {
    return (el?.innerText || (el?.matches('input[type=button],input[type=submit]') ? el.value : '') || '')
      .replace(/\s+/g, ' ').trim().slice(0, 250);
  }
  function entry(el, signature, action, controls, field) {
    let item = keys.get(el);
    if (!item || item.signature !== signature || item.field !== field) {
      item = { id: newId(), signature, field };
      keys.set(el, item);
    }
    controls.set(item.id, { el, action, field });
    return item.id;
  }
  function disabled(el) {
    return el.matches(':disabled') || !!el.closest('[aria-disabled=true],.disabled');
  }

  // Use displayed semester labels. An opaque xqm option value is not a semester number.
  function schoolTerm(text) {
    const years = [], terms = [];
    const addYear = ([, year, end]) => addDistinct(years, end && +end !== +year + 1 ? 'ambiguous' : year);
    const addTerm = part => addDistinct(terms, Number(part) || '一二三'.indexOf(part) + 1);
    for (const el of document.querySelectorAll('select#xnm,select[name=xnm],select#xqm,select[name=xqm]')) {
      if (!visible(el.parentElement)) continue;
      for (const option of el.selectedOptions) {
        const value = option.textContent.replace(/\s/g, '');
        if (el.matches('#xnm,[name=xnm]')) {
          const year = value.match(/^(20\d\d)(?:[-~—–至](20\d\d))?(?:学年)?$/);
          if (year) addYear(year);
        } else {
          const session = value.match(/^第?([一二三123])(?:学期)?$/);
          if (session) addTerm(session[1]);
        }
      }
    }
    for (const match of text.matchAll(/(20\d\d)\s*[-~—–至]\s*(20\d\d)(?:\s*学年\s*|[ \t]*)第?\s*([一二三123])\s*学期/g)) {
      addYear(match);
      addTerm(match[3]);
    }
    if (years.includes('ambiguous') || years.length > 1 || terms.length > 1) return 'ambiguous';
    return years.length && terms.length ? years[0] + '-' + terms[0] : '';
  }

  // Only an unambiguous current round on the school page can override a numeric capacity.
  // Zero is unknown, including conflicting rounds or only historical instructions.
  function schoolRound(text) {
    const rounds = [];
    const pattern = /第([一二三四五六七八九十\d]+)轮|(?:选课轮次|当前轮次|选课阶段|选课批次|当前阶段)[:：]?第?([一二三四五六七八九十\d]+)轮?/g;
    const compact = text.replace(/[^\S\n]/g, '');
    for (const m of compact.matchAll(pattern)) {
      const value = m[1] || m[2];
      addDistinct(rounds, /^\d+$/.test(value) ? Number(value) : [...'一二三四五六七八九十'].indexOf(value) + 1);
    }
    if (rounds.length !== 1) return 0;
    // 正方将轮次、时间范围和学分统计放在同一行。不把通知里的历史说明当作当前轮次。
    for (const h of document.querySelectorAll('h5')) {
      if (visible(h) && /^20\d\d[-–—]20\d\d学年第?[一二三123]学期第[一二三四五六七八九十1-9]轮[（(]选课时间[:：]20\d\d-\d{1,2}-\d{1,2}/.test(label(h).replace(/\s/g, ''))) return rounds[0];
    }
    // Instructions, e.g. “第一轮选课结束后…”, are not a round indicator.
    for (const line of compact.split('\n')) {
      if (/(?:^|学期|当前(?:选课)?轮次[:：]?|选课(?:阶段|批次|轮次)[:：]?|当前阶段[:：]?)第?[一二三四五六七八九十1-9]轮(?:选课|预选)?(?:进行中)?$/.test(line) ||
        /(?:当前轮次|选课轮次)[:：]?[一二三四五六七八九十1-9]$/.test(line)) return rounds[0];
    }
    return 0;
  }

  function classify(row, usable, withdrawal, submitted, round) {
    const state = row.state.replace(/\s/g, '');
    const first = row.firstRound;
    if (/^(已选上|已中选|已入选|已录取|中签)$/.test(state)) return '已选';
    if (/待(?:本人|学校|校方)?确认|尚?未确认/.test(state)) return '结果待核对';
    if (/^(待筛选|待抽签|已申请|已提交|待审核|待选中|申请成功|选课申请成功|预选成功)(?:[，,·（(]?待(?:筛选|审核|抽签)[）)]?)?$/.test(state)) return '待筛选';
    if (/^(已选|已选中|选课成功)$/.test(state)) return first ? '待筛选' : round > 1 ? '已选' : '结果待核对';
    if (/^(未受理|选课失败|申请失败|已拒绝|已驳回)$/.test(state)) return '学校未受理';
    if (submitted || withdrawal) return '结果待核对';
    const counted = /^\d+$/.test(row.capacity) && /^\d+$/.test(row.taken);
    const over = (counted && +row.taken > +row.capacity) || /^-\d+$/.test(row.places);
    const full = over || /^(已满|满额|容量已满|人数已满)$/.test(state) ||
      /^0+$/.test(row.places) || (counted && +row.taken === +row.capacity);
    if (state && !/^(已满|满额|容量已满|人数已满|可选|未选|可申请|未选课|可选课|正常|允许选课|可预选)$/.test(state)) {
      return allowed(state) ? '待核对' : row.state;
    }
    if (!usable) return full ? '已满' : '暂不可选';
    if (full) return first ? over ? '超容量仍可申请' : '满额仍可申请' : '已满';
    return '可选';
  }

  const keyOf = (term, row) => JSON.stringify([term, row.code, row.group]);
  function schoolPanel(panel) {
    const name = panel?.querySelector('.kc_head .panel-title .kcmc');
    if (!name || !visible(name)) return;
    const code = label(name).match(/^[（(]([A-Za-z0-9_-]{1,100})[)）]/)?.[1];
    const course = label(name.querySelector('a'));
    if (code && course) return { code, course };
  }

  function sectionState(action, remark, count) {
    const values = [action, remark].map(el => (el?.innerText || '').replace(/\s/g, ''));
    const text = values.join(' ');
    if (/禁选|(?:不可|不能|不得|禁止|不允许|暂停|限制)(?:选|申请)|不符合选课|无选课资格|未开放/.test(text)) return '不可选';
    if (/待(?:本人|学校|校方)?确认|尚?未确认/.test(text)) return '待确认';
    // 只有明确的状态短语可以作为回执。备注里的说明文字最多阻止申请。
    if (anyMatch(values, v => /^(?:选课|退选)?(?:待筛选|待审核|待抽签|已申请|已提交|申请成功)(?:选课|退选)?$/.test(v))) return '待筛选';
    if (/待筛选|待审核|待抽签|已申请|已提交|已选|申请成功|选课成功/.test(text)) return '待核对';
    return count && action ? '' : '待核对';
  }

  // 目录和个人记录均核实完整班号，不能按班号尾缀跨课或跨学期合并。
  function matchesSection(term, code, group) {
    const [year, semester] = term.split('-');
    const prefix = '(' + year + '-' + (+year + 1) + '-' + semester + ')-' + code + '-';
    return group.slice(0, prefix.length) === prefix && /^(?:\d{2}[A-Z]?|\d{4})$/.test(group.slice(prefix.length));
  }

  // 正方在可见列之间插入若干隐藏 ID 和人数。只读取显示的教学班、教师和人数。
  function schoolSection(tr, heading, term) {
    if (!heading || !/^20\d\d-[123]$/.test(term)) return;
    const cell = field => [...tr.cells].find(c => c.classList.contains(field) && visible(c));
    const group = label(cell('jxbmc'));
    if (!matchesSection(term, heading.code, group)) return;
    // 两种模板分别把姓名或职称放在【】内。无法辨别时保留原文。
    const staff = label(cell('jsxmzc'));
    const parts = staff.match(/^【([^】]+)】\s*(.*)$/);
    const titles = s => s.split(/[、,，]/).every(t => /^(?:副?教授|讲师|助教|副?研究员|高级实验师|实验师|工程师)$/.test(t.trim()));
    const teacher = !parts ? staff : parts[2] && titles(parts[1]) ? parts[2]
      : !parts[2] || titles(parts[2]) ? parts[1] : staff;
    const count = label(cell('rsxx')).match(/^(\d+)\s*\/\s*(\d+)$/);
    const action = cell('an');
    return { ...heading, group, teacher, time: label(cell('sksj')), location: label(cell('jxdd')),
      campus: '', taken: count?.[1] || '', capacity: count?.[2] || '', places: '',
      state: sectionState(action, cell('xkbz'), count) };
  }
  const allowed = state => ['可选', '满额仍可申请', '超容量仍可申请'].includes(state);
  const blocked = () => /(?:操作|请求|查询|访问)(?:过于|太)?频繁|请勿频繁|系统繁忙|登录已失效|请重新登录|请输入验证码|访问受限/.test(document.body.innerText);

  // 个人记录区的表头可能与行分属两个 table。以课程标题所在的最小容器配对，
  // 不按「退选」按钮、目录中显示的已选人数或课程名推断报名。
  function selectionPanel(header) {
    for (let part = header; part.parentElement && part.parentElement !== document.body; part = part.parentElement) {
      for (let prev = part.previousElementSibling; prev; prev = prev.previousElementSibling) {
        if (!visible(prev)) continue;
        if (prev.querySelector('tr,[role=row]')) break;
        const match = label(prev).match(/^[（(]([A-Za-z0-9_-]{1,100})[)）]\s*(.+)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*学分\s*$/);
        if (match) return { panel: part.parentElement, code: match[1], course: match[2].trim(), credits: match[3] };
      }
    }
  }

  function selectedState(value, round) {
    const state = value.replace(/\s/g, '');
    if (/^(?:未选上|未中选|未录取|落选|未中签|未通过|未入选|已淘汰)$/.test(state)) return '未选上';
    if (/^(?:是|选上|已中签)$/.test(state)) return '已选';
    const result = classify({ state, firstRound: round === 1 }, false, true, false, round);
    return result === '已选' || result === '待筛选' ? result : '待核对';
  }

  function cellsOf(row) {
    const cells = [];
    for (const cell of row.cells || row.children) if (visible(cell)) cells.push(cell);
    return cells;
  }

  // 正方的已选区会把整格班号缩成「(20…」。只在这一格里找完整值，绝不从目录或尾号猜班。
  const detailAttributes = ['title', 'data-original-title', 'data-bs-original-title', 'aria-label'];
  function selectedGroup(cell, term, code) {
    const shown = label(cell);
    const clipped = /^(.+?)(?:…+|\.{3})$/.exec(shown);
    if (!clipped && !matchesSection(term, code, shown)) return '';
    const values = [];
    function consider(raw) {
      const value = raw?.trim();
      if (value && /^\(20\d{2}-20\d{2}-[123]\)-/.test(value) && !/(?:…+|\.{3})$/.test(value)) {
        addDistinct(values, value);
      }
    }
    consider(shown);
    for (const node of [cell, ...cell.querySelectorAll('*')]) {
      if (node !== cell && !visible(node)) continue;
      for (const attr of detailAttributes) consider(node.getAttribute(attr));
      if (node !== cell) consider(node.innerText);
    }
    if (values.length !== 1 || !matchesSection(term, code, values[0])) return '';
    if (clipped && values[0].slice(0, clipped[1].length) !== clipped[1]) return '';
    return values[0];
  }

  function selectionRecords(text, term, round, panels, phase, countsOnly, actions) {
    if (!/^20\d\d-[123]$/.test(term) || blocked() || loading()) return null;
    const totals = [...text.matchAll(/选课信息\s*已选\s*[:：]?\s*[（(]?(\d{1,3})(?![\d.]|\s*(?:学分|元))/g)];
    const total = totals.length === 1 ? Number(totals[0][1]) : null;
    if (countsOnly) countsOnly.total = total ?? -1;
    if (total == null && !text.includes('选上否')) return null;
    const { account, identity } = schoolIdentity();
    const snapshot = { term, firstRound: round === 1, identity, complete: false, rows: [] };
    if (identity === 'conflict' || (watching && account !== linkedAccount)) return { ...snapshot, identity: 'conflict' };
    const rows = snapshot.rows;
    const byGroup = Object.create(null);
    let incomplete = false;
    phase?.('columns');
    for (const header of document.querySelectorAll('tr,[role=row]')) {
      if (!visible(header) || !header.innerText?.includes('选上否')) continue;
      if (countsOnly) countsOnly.headers++;
      const names = [];
      for (const cell of cellsOf(header)) names.push(label(cell).replace(/\s/g, ''));
      const indexOf = pattern => {
        for (let i = 0; i < names.length; i++) if (pattern.test(names[i])) return i;
        return -1;
      };
      const stateIndex = indexOf(/^选上否$/);
      const groupIndex = indexOf(columns.group);
      const teacherIndex = names.includes('教师/职称') ? names.indexOf('教师/职称') : indexOf(columns.teacher);
      const timeIndex = indexOf(columns.time);
      const placeIndex = indexOf(columns.location);
      if ([stateIndex, groupIndex, teacherIndex, timeIndex, placeIndex].includes(-1)) continue;
      if (countsOnly) countsOnly.matched++;
      const section = selectionPanel(header);
      if (!section) { incomplete = true; continue; }
      const { panel, code, course, credits } = section;
      if (panels.includes(panel)) continue;
      panels.push(panel);
      if (countsOnly) countsOnly.panels++;
      phase?.('records');
      let found = false;
      for (const row of panel.querySelectorAll('tr,[role=row],li,li div')) {
        if (!visible(row) || row === header || row.querySelector('tr,[role=row],li')) continue;
        const cells = cellsOf(row);
        if (cells.length !== names.length) continue;
        if (countsOnly) countsOnly.aligned++;
        if (label(cells[groupIndex]) === names[groupIndex]) continue;
        const group = selectedGroup(cells[groupIndex], term, code);
        if (!course || !group || group.length > 100 || byGroup[group] || rows.length >= 60) {
          if (countsOnly) countsOnly.rejected++;
          incomplete = true;
          continue;
        }
        found = true;
        const detail = index => (cells[index].innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500);
        const entry = { code, group, course, credits, teacher: label(cells[teacherIndex]),
          time: detail(timeIndex), location: detail(placeIndex), state: selectedState(label(cells[stateIndex]), round),
          taken: '', capacity: '' };
        byGroup[group] = entry;
        rows.push(entry);
        if (actions && names.at(-1) === '操作') {
          const buttons = matching(cells.at(-1).querySelectorAll('button'), visible);
          if (buttons.length === 1 && label(buttons[0]) === '退选' && !disabled(buttons[0])) {
            actions.push({ record: entry, button: buttons[0] });
          }
        }
      }
      if (!found) incomplete = true;
      phase?.('columns');
    }
    if (!rows.length && total == null) return null;
    // 人数并非个人选课状态。仅在目录恰好显示相同班号时补充，绝不自动展开或发起查询。
    phase?.('counts');
    const counts = Object.create(null);
    for (const row of document.querySelectorAll('#contentBox .tjxk_list .panel tr.body_tr')) {
      if (!visible(row)) continue;
      const group = row.querySelector('.jxbmc');
      const count = row.querySelector('.rsxx');
      if (!visible(group) || !visible(count) || !byGroup[label(group)]) continue;
      const key = label(group);
      counts[key] = key in counts ? null : label(count).match(/^(\d+)\s*\/\s*(\d+)$/);
    }
    for (const [group, count] of Object.entries(counts)) {
      if (count) Object.assign(byGroup[group], { taken: count[1], capacity: count[2] });
    }
    snapshot.complete = !incomplete && total === rows.length;
    return snapshot;
  }

  function pageBlocked(text) {
    if (/当前不属于选课阶段|当前不在.{0,12}选课.{0,8}时间|不在选课开放时间|选课(?:尚未开始|未开始|已结束|未开放)|当前不是选课时间/.test(text) ||
        document.querySelector('input[type=hidden]#iskxk,input[type=hidden][name=iskxk]')?.value === '0') return 'closed';
    if (anyVisible('dialog[open],[role=dialog],.modal,.layui-layer-dialog,.bootbox,input[type=password],input[autocomplete=one-time-code],input[name=captcha]')) return 'school';
  }

  function selectionSnapshot(phase, countsOnly) {
    if (location.pathname !== path) return null;
    phase?.('round');
    const text = document.body.innerText;
    if (pageBlocked(text)) return null;
    return selectionRecords(text, schoolTerm(text), schoolRound(text), [], phase, countsOnly);
  }

  function collect() {
    const controls = new Map();
    const categories = [];
    const rows = [];
    const text = document.body.innerText;
    const term = schoolTerm(text);
    const round = schoolRound(text);
    const firstRound = round === 1;
    const accountHint = linkedAccount ? '尾号 ' + linkedAccount.slice(linkedAccount.length > 4 ? -4 : -2) : '';
    const dialog = [...document.querySelectorAll('dialog[open],[role=dialog],.modal,.layui-layer-dialog,.bootbox')].find(visible);
    const alerts = matching(document.querySelectorAll('[role=alert],.alert,.toast'), visible);
    const notice = [dialog, ...alerts].map(label).join(' ').match(/退选成功|退课成功|选课申请成功|申请成功|申请失败|选课成功|选课失败|选课人数已满|名额已满|上课时间冲突|选课时间冲突|重复选课/)?.[0] || '';
    const unavailable = pageBlocked(text);
    let search = '';
    if (unavailable) {
      prepared = undefined;
      current = controls;
      return { categories, rows, state: unavailable, notice, search, term, firstRound, accountHint, selection: null };
    }
    const personalPanels = [];
    const candidates = [], withdrawals = [];
    const selection = selectionRecords(text, term, round, personalPanels, undefined, undefined, manageCourses ? candidates : null);
    const personal = el => anyMatch(personalPanels, panel => panel.contains(el));
    const selectedGroups = new Set(selection?.rows.map(row => row.group));
    const fields = matching(document.querySelectorAll('input[placeholder]'), el =>
      visible(el) && !disabled(el) && !el.readOnly && /课程号|课程名称/.test(el.placeholder) && /教学班|教师/.test(el.placeholder));
    const buttons = matching(document.querySelectorAll('button,input[type=button],input[type=submit],a.btn'), el =>
      visible(el) && !disabled(el) && /^(查询|搜索)$/.test(label(el)));
    for (const el of document.querySelectorAll('[onclick*="queryCourse("]')) {
      if (!visible(el) || disabled(el) || !/^\s*(?:return\s+)?queryCourse\(\s*this\s*,/.test(el.getAttribute('onclick'))) continue;
      const name = label(el);
      if (name) categories.push({ id: entry(el, JSON.stringify([name, el.getAttribute('onclick'), el.dataset]), 'category', controls), name,
        selected: !!el.closest('.active,[aria-selected=true]') });
    }
    const selected = matching(categories, c => c.selected).map(c => c.id);
    const tabs = document.querySelector('#nav_tab');
    const activeTabs = tabs && matching(tabs.querySelectorAll('a[role=tab]'), el =>
      visible(el) && el.closest('.active,[aria-selected=true]'));
    const tabMatches = !tabs || (activeTabs.length === 1 && selected.length === 1 && controls.get(selected[0])?.el === activeTabs[0]);
    if (tabMatches && fields.length === 1 && buttons.length === 1) {
      search = entry(buttons[0], interaction + ':' + fields[0].placeholder, 'search', controls, fields[0]);
    }
    const counts = new Map();
    for (const table of document.querySelectorAll('table')) {
      if (!visible(table) || personal(table)) continue;
      const tableRows = [...table.rows];
      const header = tableRows.find(tr => anyMatch(tr.cells, cell =>
        anyMatch(Object.values(columns), re => re.test(label(cell).replace(/\s/g, '')))));
      if (!header) continue;
      const headings = [...header.cells].map(c => label(c).replace(/\s/g, ''));
      if (headings.includes('选上否')) continue;
      const indices = Object.fromEntries(Object.entries(columns).map(([key, re]) => [key, headings.findIndex(h => re.test(h))]));
      if (indices.course < 0 && indices.group < 0 && indices.teacher < 0) continue;
      const panel = table.closest('.panel');
      const title = label(panel?.querySelector('.panel-heading .panel-title,.panel-heading'));
      const grouped = !!table.closest('#contentBox .tjxk_list .panel');
      const heading = grouped && schoolPanel(panel);
      for (const tr of tableRows.slice(tableRows.indexOf(header) + 1)) {
        if (!visible(tr) || tr.closest('table') !== table || tr.querySelector('table')) continue;
        if (grouped ? !tr.matches('.body_tr') : tr.cells.length !== headings.length) continue;
        const row = grouped ? schoolSection(tr, heading, term) :
          Object.fromEntries(Object.entries(indices).map(([key, i]) => [key, label(tr.cells[i])]));
        if (!row) continue;
        if (headings[indices.time]?.includes('地点')) row.combinedTime = true;
        row.course ||= title;
        if (!row.course && !row.group) continue;
        const buttons = matching(tr.querySelectorAll('button,a,input[type=button],input[type=submit],.btn'), visible);
        const choices = matching(buttons, el => /^(选课|选择|选定)$/.test(label(el)) && (!grouped || el.matches('td.an button')));
        const choose = choices.length === 1 ? choices[0] : null;
        const withdrawal = anyMatch(buttons, el => /^(退选|退课|已选)$/.test(label(el)));
        const key = keyOf(term, row);
        const raw = row.state;
        row.firstRound = firstRound;
        const sent = submitted?.has(key);
        row.state = classify(row, choose && !disabled(choose), withdrawal, sent, round);
        // 仅补全本次提交的回执。退选按钮、人数变化或课程标题本身都不能证明已受理。
        if (sent && withdrawal && !choose && row.state === '结果待核对' && !raw &&
            selection?.complete && selection.identity === 'verified' && linkedAccount) {
          const record = selection.rows.find(r => r.code === row.code && r.group === row.group && r.course === row.course);
          if (record?.state === '待筛选' || record?.state === '已选') row.state = record.state;
        }
        // Bind the token to the live element, class, account session, round and school controls.
        const identity = JSON.stringify([generation, interaction, term, round, selected, raw, row,
          tr.id, tr.dataset, choose?.id, label(choose), choose?.getAttribute('onclick'), choose?.getAttribute('href'), choose?.dataset]);
        row.id = entry(choose || tr, identity, '', controls);
        if (row.code && row.group) counts.set(key, (counts.get(key) || 0) + 1);
        if (choose && !disabled(choose) && allowed(row.state) && !selectedGroups.has(row.group)) {
          const target = controls.get(row.id);
          target.key = key;
          target.specific = choose && label(choose) === '选课' && row.code && row.group;
        }
        rows.push(row);
      }
    }
    const context = canSubmit && linkedAccount && tabMatches && /^20\d\d-[123]$/.test(term) &&
      (!categories.length || selected.length === 1) && !blocked() && !loading();
    if (context && round > 0 && selection?.complete && selection.identity === 'verified') {
      for (const { record, button } of candidates) {
        if (record.state !== '已选' && record.state !== '待筛选') continue;
        const key = 'withdraw:' + keyOf(term, record);
        if (submitted?.has(key)) continue;
        const signature = JSON.stringify([key, generation, interaction, round, selected, record,
          button.id, button.dataset, button.getAttribute('onclick')]);
        const id = entry(button, signature, 'withdraw', controls);
        controls.get(id).key = key;
        withdrawals.push({ id, code: record.code, group: record.group });
      }
    }
    for (const row of rows) {
      const target = controls.get(row.id);
      const eligible = !!(context && target.specific && counts.get(target.key) === 1);
      row.canApply = eligible;
      // A batch result never grants the ability to click. A prepared ID is valid for this one query only.
      const authorized = !reviewing || (prepared?.id === row.id && performance.now() < prepared.expires && prepared.search === search &&
        controls.get(search)?.field?.value === row.code);
      target.action = eligible && authorized ? 'enroll' : target.key && !eligible ? 'locate' : '';
      row.action = target.action;
    }
    if (prepared && !anyMatch(rows, row => row.id === prepared.id && row.action === 'enroll')) prepared = undefined;
    // Some categories show a course heading before its teaching classes.
    for (const el of document.querySelectorAll('.panel-heading [data-toggle=collapse],.panel-title a[href^="#"],#contentBox .tjxk_list .kc_head a.expand_close.expand1')) {
      if (personal(el)) continue;
      const grouped = !!el.closest('#contentBox .tjxk_list .panel');
      const heading = grouped && schoolPanel(el.closest('.panel'));
      if (grouped && (!heading || !el.matches('.kc_head a.expand_close.expand1') || label(el) !== '展开关闭')) continue;
      const name = heading ? heading.course : label(el);
      if (!visible(el) || !name || el.getAttribute('aria-expanded') === 'true') continue;
      const ref = el.getAttribute('data-target') || el.getAttribute('href');
      const collapsible = grouped || (ref?.startsWith('#') && document.getElementById(ref.slice(1))?.classList.contains('panel-collapse'));
      const id = entry(el, name, collapsible ? 'expand' : 'locate', controls);
      rows.push({ id, course: name, group: '', code: heading?.code || '', teacher: '', time: '', capacity: '', taken: '', places: '',
        state: '可查看教学班', action: collapsible ? 'expand' : 'details' });
    }
    const empty = emptyMessage.test(text);
    const state = rows.length ? 'open' : empty ? 'empty' : categories.length || search ? 'category' : 'unknown';
    current = controls;
    const pages = [];
    if (manageCourses && !loading()) {
      for (const el of document.querySelectorAll('#innerContainer #more a,#contentBox .pagination a,#contentBox button,#contentBox a[rel=next],#contentBox a[rel=prev]')) {
        const name = label(el);
        if (!visible(el) || disabled(el) || el.closest('.disabled') || personal(el) ||
            !/^(上一页|下一页|加载更多|查看更多课程|点此查看更多)$/.test(name)) continue;
        pages.push({ name, id: entry(el, JSON.stringify([generation, name, el.getAttribute('href'), el.getAttribute('onclick')]), 'page', controls) });
      }
    }
    return { categories, rows, state, notice, search, term, firstRound, round, accountHint, selection, withdrawals, pages };
  }
  function sameAccount() {
    if (!watching) return false;
    if (schoolAccount() === linkedAccount) return true;
    stop();
    onLeave?.('account-changed');
    return false;
  }
  function publish(force = false) {
    if (!sameAccount()) return;
    const view = collect();
    const serialized = JSON.stringify(view);
    if (!force && serialized === previous) return;
    previous = serialized;
    onChange?.(view);
  }
  function queue() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; publish(); }, 100);
  }

  function fillQuery(field, value) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function interrupt(event) {
    if (!event.isTrusted) return;
    // Invalidate the search id even if the user intervenes between two queries.
    interaction++;
    cancelReview?.();
    queue();
  }

  function loading() {
    return anyVisible('[aria-busy=true],.loading,.layui-layer-loading,.blockUI') ||
      /正在(?:加载|查询)|加载中|查询中/.test(document.body.innerText);
  }

  function reviewGuard(m, view, target) {
    if (!sameAccount() || location.pathname !== path ||
        view.state === 'closed' || view.state === 'school' ||
        blocked()) return 'blocked';
    if (view.term !== m.schoolTerm || (view.term && view.term !== m.term)) return 'term';
    if (!target || target.action !== 'search' || !view.search || view.search !== m.item ||
        current.get(view.search)?.field !== target.field ||
        matching(view.categories, c => c.selected).map(c => c.id).join(',') !== m.category) return 'changed';
    return '';
  }

  // One query only. Ignore unrelated mutations, especially a keyword echo above the old table.
  function review(m, respond) {
    const fail = reason => respond({ ok: false, reason });
    if (cancelReview || typeof m.query !== 'string' || !m.query || m.query.length > 100 ||
        m.query.trim() !== m.query || /[\x00-\x1f\x7f]/.test(m.query) || !/^20\d\d-[123]$/.test(m.term)) return fail('changed');
    if (m.prepareGroup !== undefined && (typeof m.prepareGroup !== 'string' || !m.prepareGroup.trim() ||
        m.prepareGroup.trim() !== m.prepareGroup || m.prepareGroup.length > 250 || !m.schoolTerm)) return fail('changed');
    prepared = undefined;
    reviewing = true;
    generation++;
    const before = collect();
    const target = current.get(m.item);
    const reason = reviewGuard(m, before, target);
    if (reason || loading()) return fail(reason || 'blocked');
    fillQuery(target.field, m.query);
    // Input/change handlers may have replaced the search control or opened a school prompt.
    const initial = collect();
    const changed = reviewGuard(m, initial, target);
    if (changed || target.field.value !== m.query || loading()) return fail(changed || 'changed');
    // 折叠标题会先于异步教学班出现。只用真正的班行或可见教学班单元格判断结果是否刷新。
    const sections = view => matching(view.rows, r => r.code === m.query && r.group);
    const node = row => {
      const el = current.get(row.id).el;
      const tr = el.closest('tr') || el;
      return [...(tr.cells || [])].find(c => c.classList?.contains('jxbmc') && visible(c)) || tr;
    };
    // A live seat counter or disabled button on an old row is not evidence of a new result.
    const identity = r => JSON.stringify([r.code, r.group, r.course, r.teacher, r.time, r.location, r.campus]);
    const old = new Map(sections(initial).map(row => [node(row), identity(row)]));
    let settle, emptyUpdated = initial.state !== 'empty';
    const timeout = setTimeout(() => finish({ ok: false, reason: 'timeout' }), 9000);
    function cancel() { finish({ ok: false, reason: 'changed' }); }
    function finish(reply) {
      if (cancelReview !== cancel) return;
      cancelReview = undefined;
      results.disconnect();
      clearTimeout(timeout);
      clearTimeout(settle);
      respond(reply);
    }
    function check() {
      if (loading()) return;
      const view = collect();
      const reason = reviewGuard(m, view, target);
      if (reason || target.field.value !== m.query) return finish({ ok: false, reason: reason || 'changed' });
      const fresh = row => old.get(node(row)) !== identity(row);
      const rows = sections(view);
      if (view.state === 'empty' ? !emptyUpdated : !rows.length || !rows.every(fresh)) return;
      if (m.prepareGroup) {
        const matches = matching(rows, r => r.group === m.prepareGroup);
        if (matches.length === 1 && matches[0].canApply) {
          prepared = { id: matches[0].id, search: view.search, expires: performance.now() + confirmationLifetime };
          matches[0].action = 'enroll';
        }
      }
      publish(true);
      finish({ ok: true, rows, term: view.term });
    }
    const results = new MutationObserver(records => {
      if (!emptyUpdated) emptyUpdated = anyMatch(records, r => r.type === 'characterData' ? emptyMessage.test(r.target.data) :
        anyMatch(r.addedNodes, n => emptyMessage.test(n.textContent)));
      clearTimeout(settle);
      settle = setTimeout(check, 450);
    });
    cancelReview = cancel;
    results.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['hidden', 'aria-hidden', 'aria-busy', 'disabled', 'class', 'style', 'open'] });
    target.el.click();
  }

  const observer = new MutationObserver(queue);
  function start({ canSubmit: allow, center = false, onChange: notify, onLeave: leave, locks = [] }) {
    if (watching || location.pathname !== path) return;
    linkedAccount = schoolAccount();
    onChange = notify;
    onLeave = leave;
    submitted ??= new Set();
    for (const key of locks) submitted.add(key);
    for (const name of inputEvents) document.addEventListener(name, interrupt, true);
    watching = true;
    canSubmit = allow === true;
    manageCourses = center === true;
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-hidden', 'aria-busy', 'disabled', 'aria-disabled', 'aria-expanded', 'aria-selected', 'value', 'onclick', 'href', ...detailAttributes] });
    publish(true);
  }

  function stop() {
    cancelReview?.();
    linkedAccount = undefined;
    for (const name of inputEvents) document.removeEventListener(name, interrupt, true);
    watching = false;
    prepared = undefined;
    generation++;
    observer.disconnect();
    current?.clear();
  }

  function control(m) {
    const stale = { ok: false, reason: 'stale' };
    if (!sameAccount() || location.pathname !== path) return stale;
    if (m.action !== 'refresh') cancelReview?.();
    const view = collect();
    if (m.action === 'refresh') { publish(true); return { ok: true }; }
    const target = current.get(m.item);
    if (!target || !m.action || target.action !== m.action || !visible(target.el) || disabled(target.el)) return stale;
    if (m.action === 'withdraw') {
      if (!manageCourses || !canSubmit || !m.target || !target.key || submitted.has(target.key) ||
          'withdraw:' + keyOf(m.target.term, m.target) !== target.key || !sameAccount()) return stale;
      submitted.add(target.key);
      prepared = undefined;
      target.el.click();
      queue();
      return { ok: true, sent: true };
    }
    if (m.action === 'enroll') {
      if (!target.key || (m.target && keyOf(m.target.term, m.target) !== target.key) ||
          (m.prepared === true) !== reviewing || submitted.has(target.key) ||
          (reviewing && prepared?.id !== m.item)) return stale;
      const row = view.rows.find(r => r.id === m.item);
      if (!row || !row.canApply || !row.code || !row.group || !sameAccount()) return stale;
      submitted.add(target.key);
      prepared = undefined;
      target.el.click();
      queue();
      return { ok: true, sent: true, term: view.term, code: row.code, group: row.group };
    }
    if (m.action === 'search') {
      if (typeof m.query !== 'string' || m.query.length > 100 || loading() || blocked()) return stale;
      fillQuery(target.field, m.query);
      if (!sameAccount() || !target.el.isConnected || disabled(target.el)) return stale;
      reviewing = false;
      generation++;
      prepared = undefined;
      target.el.click();
      queue();
    } else if (m.action === 'category' || m.action === 'expand' || m.action === 'page') {
      generation++;
      prepared = undefined;
      reviewing = false;
      target.el.click();
      queue();
    } else if (m.action === 'locate') {
      target.el.scrollIntoView({ block: 'center' });
      target.el.focus({ preventScroll: true });
      target.el.animate([{ outline: '3px solid #267456' }, { outline: '3px solid transparent' }], 2500);
    } else return stale;
    return { ok: true };
  }
  const adapter = { matching, start, stop, collect, control, review, schoolAccount, selectionSnapshot, selectionStatus };
  // Extension scripts run in the isolated content-script world. Android evaluates this expression privately.
  if (typeof chrome !== 'undefined' && chrome.runtime?.id) globalThis.FurZLEnrollment = adapter;
  return adapter;
})()
