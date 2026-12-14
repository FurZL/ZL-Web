(() => {
  const NAME_FIELDS = ['kcmc', 'courseName', 'course_name', 'name', 'kc'];
  const DAY_FIELDS = ['xqj', 'weekday', 'dayOfWeek', 'day', 'weekDay'];
  const PERIOD_FIELDS = ['jcs', 'periods', 'lessonRange', 'lesson_range', 'period', 'jcdm'];
  const WEEK_FIELDS = ['zcd', 'weeks', 'weekText', 'week_range', 'zc'];
  const ROOM_FIELDS = ['cdmc', 'jxcdmc', 'location', 'classroom', 'room', 'cd'];
  const CAMPUS_FIELDS = ['xqmc', 'campus', 'campusName'];
  const DAY_NAMES = new Map([
    ['周一', 0], ['星期一', 0], ['周二', 1], ['星期二', 1],
    ['周三', 2], ['星期三', 2], ['周四', 3], ['星期四', 3],
    ['周五', 4], ['星期五', 4], ['周六', 5], ['星期六', 5],
    ['周日', 6], ['星期日', 6], ['星期天', 6], ['周天', 6],
  ]);

  function field(record, names) {
    for (const name of names) {
      if (Object.hasOwn(record, name) && record[name] !== null && record[name] !== undefined) {
        return { name, value: record[name] };
      }
    }
    return null;
  }

  function text(value) {
    if (typeof value === 'string' || typeof value === 'number') {
      return String(value).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
    }
    return '';
  }

  function periodRange(value) {
    const source = text(value).replace(/\s+/g, '').replace(/[~～—–至到]/g, '-');
    const range = source.match(/^第?(\d{1,2})(?:-(\d{1,2}))?节?$/);
    if (range) return [Number(range[1]), Number(range[2] || range[1])];
    // 不把「1,3」默认为第 1 节，或擅自填入第 2 节。
    const list = source.match(/^第?(\d{1,2}(?:[,、，]\d{1,2}){1,23})节?$/);
    if (!list) return null;
    const values = list[1].split(/[,、，]/).map(Number);
    return values.every((n, i) => n === values[0] + i) ? [values[0], values[values.length - 1]] : null;
  }

  function weekList(value) {
    if (Array.isArray(value)) {
      if (value.length > 53 || value.some(Array.isArray)) return [];
      const items = value.map(weekList);
      if (items.some(item => !item.length)) return [];
      return [...new Set(items.flat())].sort((a, b) => a - b);
    }
    const source = text(value).replace(/\s+/g, '').replace(/[，、；;]/g, ',')
      .replace(/[~～—–至到]/g, '-').replace(/（/g, '(').replace(/）/g, ')')
      .replace(/奇数周/g, '单周').replace(/偶数周/g, '双周');
    if (!source || source.length > 512) return [];
    // 只把限定词应用于当前组。1-8周,10-16周(双) 中的第一组保持连续。
    const group = /第?(\d{1,2}(?:-\d{1,2})?(?:,\d{1,2}(?:-\d{1,2})?)*)周?(?:\(([单双])周?\)周?|([单双])周?)?(?:,|$)/y;
    const weeks = new Set();
    while (group.lastIndex < source.length) {
      const match = group.exec(source);
      if (!match) return [];
      const parity = match[2] || match[3];
      for (const range of match[1].split(',')) {
        const [start, end = start] = range.split('-').map(Number);
        if (start < 1 || end > 53 || start > end) return [];
        for (let week = start; week <= end; week++) {
          if (!parity || week % 2 === (parity === '单' ? 1 : 0)) weeks.add(week);
        }
      }
    }
    return [...weeks].sort((a, b) => a - b);
  }

  function weekday(value, fieldName) {
    const source = text(value);
    for (const [label, day] of DAY_NAMES) {
      if (source.includes(label)) return day;
    }
    const number = Number(source);
    if (!Number.isInteger(number)) return null;
    if (fieldName === 'xqj') return number >= 1 && number <= 7 ? number - 1 : null;
    return number >= 0 && number <= 6 ? number : null;
  }

  function findArrays(root) {
    const results = [];
    const seen = new Set();
    const stack = [{ value: root, depth: 0 }];
    let visited = 0;
    while (stack.length && visited < 20000) {
      const { value, depth } = stack.pop();
      visited += 1;
      if (!value || typeof value !== 'object' || depth > 8 || seen.has(value)) continue;
      seen.add(value);
      if (Array.isArray(value)) {
        if (value.length && value.some((item) => item && typeof item === 'object' && !Array.isArray(item)
          && field(item, NAME_FIELDS) && field(item, DAY_FIELDS) && field(item, PERIOD_FIELDS))) {
          results.push(value);
        }
        for (const item of value) stack.push({ value: item, depth: depth + 1 });
      } else {
        for (const item of Object.values(value)) stack.push({ value: item, depth: depth + 1 });
      }
    }
    return results;
  }

  function parseRecord(record) {
    const courseName = field(record, NAME_FIELDS);
    const dayField = field(record, DAY_FIELDS);
    const periods = field(record, PERIOD_FIELDS);
    if (!courseName || !dayField || !periods) return null;
    const name = text(courseName.value);
    const day = weekday(dayField.value, dayField.name);
    const [lessonStart, lessonEnd] = periodRange(periods.value) || [];
    const weeksField = field(record, WEEK_FIELDS);
    const weeks = weeksField ? weekList(weeksField.value) : [];
    if (!name || name.length > 255 || day === null || !lessonStart || !lessonEnd || lessonStart > lessonEnd
      || lessonEnd > 24 || !weeks.length) return null;
    const room = field(record, ROOM_FIELDS);
    const campus = field(record, CAMPUS_FIELDS);
    if ((room && text(room.value).length > 255) || (campus && text(campus.value).length > 128)) return null;
    return {
      kind: 'course',
      name: name.slice(0, 255),
      location: room ? text(room.value).slice(0, 255) : '',
      weekday: day,
      lesson_start: lessonStart,
      lesson_end: lessonEnd,
      weeks,
      campus: campus ? (text(campus.value).slice(0, 128) || null) : null,
    };
  }

  function parsePortalResponse(response) {
    let root = response;
    if (typeof root === 'string') {
      try { root = JSON.parse(root); } catch { return null; }
    }
    const slots = [];
    for (const list of findArrays(root)) {
      if (list.length > 500) return null;
      for (const record of list) {
        if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
        const slot = parseRecord(record);
        if (!slot) return null;
        slots.push(slot);
      }
      if (slots.length) break;
    }
    if (!slots.length || slots.length > 500) return null;
    const unique = new Map();
    for (const slot of slots) {
      const key = JSON.stringify(slot);
      unique.set(key, slot);
    }
    return [...unique.values()];
  }

  const api = { parsePortalResponse, weekList };
  globalThis.SchedulePortalParser = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
