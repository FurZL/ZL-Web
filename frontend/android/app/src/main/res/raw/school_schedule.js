// 两种读取方式共用来源、当前个人课表和学期范围检查。普通页面读取不发网络请求。
function readSchoolSchedule(top, origin, parse, offerPdf) {
  const personal = /^\/jwglxt\/kbcx\/(?:xskbcx|xsgrkb)_[a-z0-9_]+\.html$/i;
  const menu = '/jwglxt/xtgl/index_initMenu.html';
  const cards = '.timetable_con,.course-block';
  const titles = '.title,.course-name,.kcmc,.timetable_con_title';
  const hidden = new WeakMap();
  function inactive(el) {
    if (!el) return false;
    if (!hidden.has(el)) {
      const css = el.ownerDocument.defaultView.getComputedStyle(el);
      hidden.set(el, el.hidden || el.getAttribute('aria-hidden') === 'true' || css.display === 'none'
        || css.visibility === 'hidden' || css.opacity === '0' || inactive(el.parentElement));
    }
    return hidden.get(el);
  }
  const visible = el => !!el && !!el.getClientRects().length && !inactive(el);
  const text = el => visible(el) ? (el.innerText || '').replace(/\s+/g, ' ').trim() : '';
  const compact = value => value.replace(/\s+/g, '');
  const all = (node, selector) => Array.from(node.querySelectorAll(selector)).filter(visible);
  const first = (parent, selector) => all(parent, selector)[0];
  // 有些自绘下拉框会隐藏原始 select，但仍须检查其值；仅跳过不活动的整个面板。
  const controls = (doc, selector) => Array.from(doc.querySelectorAll(selector)).filter(el => !inactive(el.parentElement));
  const choose = (doc, selector) => controls(doc, selector)[0]?.selectedOptions?.[0]?.textContent?.trim() || '';
  const partial = reason => ({ error: 'partial', reason });

  function findPage() {
    if (top.location.origin !== origin) return null;
    if (personal.test(top.location.pathname)) return top.document;
    if (top.location.pathname !== menu) return null;
    const pages = [];
    for (const frame of all(top.document, 'iframe')) {
      const doc = frame.contentDocument;
      if (doc && doc.location.origin === origin && personal.test(doc.location.pathname)) pages.push(doc);
    }
    return pages.length === 1 ? pages[0] : null;
  }

  function termName(doc) {
    const year = choose(doc, 'select#xnm,select[name=xnm]').match(/^(20\d{2})/);
    const session = choose(doc, 'select#xqm,select[name=xqm]').match(/^第?([一二三123])学期$|^([123])$/);
    if (!year || !session) return '';
    const part = session[1] || session[2];
    const label = '一二三'[Number(part) - 1] || part;
    return year[1] + '–' + (Number(year[1]) + 1) + ' 第' + label + '学期';
  }

  function weekday(value) {
    const day = compact(value).replace(/^(星期|周|礼拜)/, '');
    if (/^[1-7]$/.test(day)) return Number(day);
    return day.length === 1 ? Math.min('一二三四五六日天'.indexOf(day) + 1, 7) : 0;
  }

  // 部分模板把节次和周次放在一起，顺序可能是「(1-2节)1-8周」或「1-8周(1-2节)」。
  // 不用行号、学时、学分或上课时间推算节次。
  function timed(row, value) {
    if (!value) return row;
    let time = compact(value).replace(/（/g, '(').replace(/）/g, ')').replace(/[~～—–至到]/g, '-');
    const day = time.match(/^(?:星期|礼拜|周)[一二三四五六日天]/)?.[0];
    if (day) {
      if (row.xqj && row.xqj !== weekday(day)) return null;
      row.xqj = weekday(day);
      time = time.slice(day.length);
    }
    const lesson = time.match(/[(\[]?第?(\d{1,2}(?:[-,，、]\d{1,2})*)节[)\]]?/);
    if (lesson) {
      if (row.jcs && !samePeriods(row.jcs, lesson[1])) return null;
      row.jcs = lesson[1];
      time = time.replace(lesson[0], '');
    }
    const rest = time.replace(/^[,，、:：/;；]+|[,，、:：/;；]+$/g, '').replace(/^周次[:：]?/, '');
    if (rest) {
      if (!rest.includes('周') && !lesson) return null;
      if (row.zcd && compact(row.zcd) !== rest) return null;
      row.zcd = rest;
    }
    return row;
  }

  function samePeriods(a, b) {
    function key(source) {
      const s = compact(source).replace(/^第|节$/g, '').replace(/[~～—–至到]/g, '-');
      if (/^\d{1,2}(-\d{1,2})?$/.test(s)) return s.split('-').map(Number).join('-');
      const list = s.split(/[,，、]/).map(Number);
      return list.length > 1 && list.every((n, i) => n === list[0] + i) ? list[0] + '-' + list.at(-1) : '';
    }
    return !!key(a) && key(a) === key(b);
  }

  // 正方的字段名可能是可见文字，也可能从 title 移到了图标的 data-original-title。
  const fields = new Map([
    ['节/周', 'when'], ['节／周', 'when'], ['上课时间', 'when'], ['时间', 'when'],
    ['节次', 'jcs'], ['上课节次', 'jcs'], ['周次', 'zcd'], ['上课周次', 'zcd'],
    ['上课地点', 'cdmc'], ['教学地点', 'cdmc'], ['地点', 'cdmc'], ['教室', 'cdmc'], ['场地', 'cdmc'],
    ['校区', 'xqmc'], ['上课校区', 'xqmc'],
  ]);
  const nextField = /(?:节[/／]周|(?:上课)?(?:时间|节次|周次|地点|校区)|教学地点|教室|场地|(?:任课|授课|上课)?教师(?:姓名)?|老师|教学班(?:组成|名称)?|课程性质|备注|学号|姓名|学分|(?:周|总)?学时(?:组成)?)\s*[:：]/g;
  function metadata(el) {
    return el.matches('.teacher,.teacher-name,.jsxm,.jxbmc,input,textarea,script,style')
      || /^(?:(?:任课|授课|上课)?教[师员](?:姓名)?|老师|教学班(?:组成|名称)?|备注|学号|姓名|学分|(?:周|总)?学时(?:组成)?)[:：]?$/
        .test(compact(el.getAttribute('data-original-title') || el.title || ''));
  }

  // 图标本身可能没有文字。保留文字前的字段边界，避免把后面的教师或教学班拼进地点。
  function courseText(el) {
    if (!visible(el) || metadata(el)) return '';
    const pieces = [];
    function collect(parent) {
      for (const child of parent.childNodes) {
        if (child.nodeType === 3) pieces.push(child.nodeValue);
        if (child.nodeType !== 1) continue;
        if (metadata(child)) return false;
        if (child.tagName === 'BR') pieces.push(' ');
        if (!inactive(child) && !collect(child)) return false;
      }
      return true;
    }
    collect(el);
    return pieces.join('').replace(/\s+/g, ' ').trim();
  }

  const fieldValue = el => courseText(el).split(nextField, 1)[0].trim();

  function cardFields(block) {
    const data = {};
    function take(key, raw) {
      const value = raw.replace(/^[:：\s]+|[\/\s]+$/g, '');
      if (!key || !value) return;
      if (key === 'zcd' && /\d\s*节/.test(value)) key = 'when';
      if (data[key] && compact(data[key]) !== compact(value)) data.conflict = true;
      data[key] = value;
    }
    function labeled(line, initial) {
      let key = initial, start = 0;
      for (const m of line.matchAll(nextField)) {
        take(key, line.slice(start, m.index));
        key = fields.get(compact(m[0]).slice(0, -1));
        start = m.index + m[0].length;
      }
      take(key, line.slice(start));
    }
    const markers = '[data-original-title],[title],.glyphicon,.glyphicon-time,.glyphicon-map-marker,.period-weeks';
    for (const el of block.querySelectorAll(markers)) {
      const label = compact(el.getAttribute('data-original-title') || el.title || '').replace(/[:：]$/, '');
      const key = fields.get(label) || (el.matches('.glyphicon-time,.period-weeks') ? 'when'
        : el.matches('.glyphicon-map-marker') ? 'cdmc' : null);
      if (!key || inactive(el.parentElement)) continue;
      let value = courseText(el);
      if (compact(value).replace(/[:：]$/, '') === label) value = '';
      // 值可直接写在图标后面，未必另有 span。只取相邻值，遇到下一个字段立即停止。
      for (let n = el.nextSibling; !value && n; n = n.nextSibling) {
        if (n.nodeType === 1 && (metadata(n) || n.matches(markers + ',br,p,div'))) break;
        value = (n.nodeType === 3 ? n.nodeValue.trim() : n.nodeType === 1 ? courseText(n) : '');
        if (/^[:：]$/.test(value)) value = '';
      }
      if (value) labeled(value, key);
    }
    for (const p of all(block, 'p,li,.timetable_con_info,.course-info')) {
      if (p.querySelector('p,li') || p.matches(titles)) continue;
      const line = courseText(p);
      if (/[：:]/.test(line)) labeled(line);
      else if (/^[（(]?第?\d[\d,，、~～至到—–-]*节[)）]?[第\d].*周/.test(compact(line))) take('when', line);
    }
    return data;
  }

  function blockRow(block, day, period, weeks) {
    const name = fieldValue(first(block, titles)).replace(/^[★☆●○]\s*|\s*[★☆●○]$/g, '');
    const data = cardFields(block);
    if (data.conflict || (period && data.jcs && !samePeriods(period, data.jcs))
      || (weeks && data.zcd && compact(weeks) !== compact(data.zcd))) return null;
    return timed({
      kcmc: name, xqj: day, jcs: data.jcs || period, zcd: data.zcd || weeks,
      cdmc: data.cdmc || '', xqmc: data.xqmc || '',
    }, data.when);
  }

  // 按真实行列还原合并单元格，例如列表左侧一个“星期一”对应多条课程。
  function logicalRows(table) {
    const spans = [], rows = [];
    for (const [i, tr] of Array.from(table.rows).entries()) {
      const cells = spans.map(span => span.until > i ? span.cell : null);
      let column = 0;
      for (const cell of tr.cells) {
        while (cells[column]) column++;
        for (let n = 0; n < cell.colSpan; n++) {
          spans[column] = { cell, until: cell.rowSpan ? i + cell.rowSpan : table.rows.length };
          cells[column++] = cell;
        }
      }
      if (visible(tr)) rows.push({ tr, cells });
    }
    return rows;
  }

  function listColumns(labels, rows) {
    const find = pattern => labels.findIndex(label => pattern.test(label));
    const name = find(/^(课程名称|课程名)$/);
    const day = find(/^(星期|星期几|上课星期|周几)$/);
    let info = find(/^(课表|课程|课表信息|课程信息|课表内容|上课信息|课程安排|课程详情|课表详情)$/);
    if (info < 0 && day >= 0 && name < 0) {
      // 详情列表有时省略右侧标题。只有所有卡片都位于同一列时才能定位它。
      const columns = new Set();
      for (const { cells } of rows) cells.forEach((cell, i) => {
        if (cell && first(cell, cards)) columns.add(i);
      });
      if (columns.size === 1 && !columns.has(day)) info = [...columns][0];
    }
    const time = find(/^(节[/／]周|节次[/／]周次|上课时间|时间)$/);
    const periods = find(/^(节次|上课节次|节数)$/);
    const weeks = find(/^(周次|上课周次|周数)$/);
    if (!(info >= 0 && day >= 0) && !(name >= 0 && (time >= 0 || (day >= 0 && periods >= 0 && weeks >= 0)))) return null;
    const room = find(/^(地点|上课地点|教室|场地|教学地点)$/);
    const campus = find(/^(校区|上课校区)$/);
    return { name, day, info, time, periods, weeks, room, campus };
  }

  function listRows(rows, cols) {
    const result = [];
    for (const { cells } of rows) {
      const day = weekday(text(cells[cols.day]));
      const periods = text(cells[cols.periods]);
      const weeks = text(cells[cols.weeks]);
      if (cols.info >= 0) {
        const cell = cells[cols.info];
        if (!text(cell)) continue;
        const blocks = all(cell, cards);
        if (!blocks.length) {
          const headings = all(cell, titles);
          if (headings.length !== 1) return [null];
          blocks.push(cell);
        }
        for (const block of blocks) result.push(blockRow(block, day, periods, weeks));
      } else {
        if (!cells.some(cell => text(cell))) continue;
        result.push(timed({
          kcmc: fieldValue(cells[cols.name]), xqj: day, jcs: periods, zcd: weeks,
          cdmc: fieldValue(cells[cols.room]), xqmc: fieldValue(cells[cols.campus]),
        }, text(cells[cols.time])));
      }
    }
    return result;
  }

  function tableRows(table) {
    const rows = logicalRows(table);
    // 表格和列表均可能使用相同的课程卡片类名。先看表头，再决定星期来自行还是列。
    for (const [i, { cells, tr }] of rows.entries()) {
      if (first(tr, cards)) break;
      if (cells.some(cell => cell?.querySelector('table'))) continue;
      const labels = cells.map(cell => compact(text(cell)));
      const cols = listColumns(labels, rows.slice(i + 1));
      if (cols) return listRows(rows.slice(i + 1), cols);
      const days = labels.map(label => weekday(label.match(/^(?:星期|周|礼拜)[一二三四五六日天]/)?.[0] || ''));
      if (!days.some(Boolean)) continue;
      const result = [];
      for (const row of rows.slice(i + 1)) {
        for (const cell of row.tr.cells) {
          if (!visible(cell)) continue;
          const day = days[row.cells.indexOf(cell)];
          const blocks = all(cell, cards);
          if (!blocks.length && day && /\d\s*周/.test(text(cell))) return [null];
          for (const block of blocks) {
            if (text(block)) result.push(blockRow(block, day, '', ''));
          }
        }
      }
      return result;
    }
    return null;
  }

  try {
    const doc = findPage();
    if (!doc || all(doc, 'input[type=password]').length) return { error: 'empty' };
    if (doc.readyState !== 'complete' || all(doc, '[aria-busy=true],.loading-mask,.pagination .next:not(.disabled)').length) {
      return partial('loading');
    }
    const selectors = 'select#zc,select[name=zc],select#zcd,select[name=zcd],select#zs,select#zhouci,select[name=zhouci],select#week';
    const weekFilters = () => controls(doc, selectors).map(el => el.selectedOptions[0]?.textContent?.trim()).filter(Boolean);
    const scopes = weekFilters();
    if (scopes.some(s => !/^(全部(周次|周)?|所有周次|全学期|整学期|不限)$/.test(s))) return { error: 'week' };

    if (offerPdf) {
      const unchanged = () => findPage() === doc && JSON.stringify(weekFilters()) === JSON.stringify(scopes);
      const offer = offerPdf({ doc, all, controls, term: termName(doc), confirmScope: !scopes.length, unchanged });
      if (offer) return offer;
    }

    const candidates = new Set(all(doc, cards).map(block => block.closest('table')));
    const lists = [];
    for (const table of all(doc, 'table')) {
      const rows = tableRows(table);
      if (rows?.length) {
        candidates.add(table);
        lists.push(rows);
      }
    }
    if (candidates.size > 1) return partial('multiple');
    const rows = lists[0];
    if (!rows) return first(doc, cards) ? partial('layout') : { error: 'empty' };
    if (rows.length > 500) return { error: 'limit' };
    for (const row of rows) {
      if (!row) return partial('layout');
      if (!row.kcmc) return partial('name');
      if (!row.xqj) return partial('day');
      if (!row.jcs) return partial('period');
      if (!row.zcd) return partial('weeks');
    }
    const slots = parse(rows);
    if (!slots) return partial('time');
    if (new Set(slots.flatMap(slot => slot.weeks)).size < 2) return { error: 'week' };
    return { slots, term: termName(doc), confirmScope: !scopes.length };
  } catch {
    return partial('layout');
  }
}
