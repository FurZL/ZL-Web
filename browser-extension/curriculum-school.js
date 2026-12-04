(() => {
  const value = element => (element?.textContent ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  const compact = text => text.replace(/\s+/g, '');
  const credit = text => /^\d{1,3}(?:\.\d{1,2})?$/.test(text) ? Number(text) : null;
  const section = text => /实践/.test(text) ? 'practice' : /通识|公共/.test(text) ? 'general' :
    /基础/.test(text) ? 'foundation' : /专业/.test(text) ? 'major' : 'other';
  const nature = text => /必修/.test(text) ? 'required' : /选修|限选|任选/.test(text) ? 'elective' : 'unknown';

  function heading(node) {
    if (!node) return '';
    const copy = node.cloneNode(true);
    copy.querySelectorAll('ul,.more_con,table').forEach(child => child.remove());
    return value(copy);
  }

  function requirements() {
    const summaries = new Map();
    for (const node of document.querySelectorAll('li[id^=li]')) {
      const text = heading(node);
      const match = text.match(/^(.{1,54}?)\s*要求学分\s*:\s*(\d+(?:\.\d+)?)\s+获得学分\s*:\s*(\d+(?:\.\d+)?)\s+未获得学分\s*:\s*(\d+(?:\.\d+)?)/);
      if (!match) continue;
      const [, title, target, earned, remaining] = match;
      const category = node.parentElement?.closest('li');
      const categoryHeading = heading(category);
      const scope = section(categoryHeading.split('要求学分')[0]);
      const kind = scope === 'practice' ? /^实践(必修|选修)$/.test(title) : /^(必修课|选修课)$/.test(title);
      if (!kind || scope === 'other') continue;
      const key = scope + ':' + nature(title);
      if (!summaries.has(key)) summaries.set(key, { scope, nature: nature(title), target: Number(target), earned: Number(earned), remaining: Number(remaining) });
    }
    return [...summaries.values()];
  }

  function collect() {
    const containers = [...document.querySelectorAll('.more_con[id^=kcxx]')];
    if (!containers.length) return null;
    const courses = [];
    for (const box of containers) {
      if (box.id === 'kcxxqtkcxfyq') continue;
      const table = box.querySelector('table');
      if (!table?.tHead?.rows.length) continue;
      const columns = Array.from(table.tHead.rows[0].cells, cell => compact(value(cell)));
      const required = ['修读状态', '课程号', '课程名称', '课程性质', '学分', '课程类别'];
      if (!required.every(label => columns.includes(label))) continue;
      const planYear = columns.indexOf('建议修读学年');
      const planTerm = planYear >= 0 ? columns.indexOf('学期', planYear + 1) : -1;
      const leaf = heading(box.closest('li')).split('要求学分')[0].trim().slice(0, 100);
      for (const body of table.tBodies) {
        for (const row of body.rows) {
          const cell = label => row.cells[columns.indexOf(label)];
          const code = compact(value(cell('课程号')));
          const name = value(cell('课程名称'));
          const credits = credit(compact(value(cell('学分'))));
          if (!/^[A-Za-z0-9_-]{2,32}$/.test(code) || !name || credits === null) continue;
          const category = section(value(cell('课程类别')));
          const kind = nature(value(cell('课程性质')));
          const mark = cell('修读状态')?.querySelector('[title]')?.getAttribute('title') ?? value(cell('修读状态'));
          const status = /^(已修|已通过|通过|免修)$/.test(mark) ? 'complete' : /^(未修|未选)$/.test(mark) ? 'missing' :
            /^(未通过|不通过|不及格)$/.test(mark) ? 'failed' : 'review';
          const year = value(row.cells[planYear]).match(/^20\d\d/)?.[0];
          const semester = compact(value(row.cells[planTerm]));
          courses.push({ code, name: name.slice(0, 180), credits, scope: category, nature: kind, module: leaf,
            year: year && /^[12]$/.test(semester) ? Number(year) : null, semester: Number(semester),
            official_status: status, in_progress: mark === '在修' });
        }
      }
    }
    if (!courses.length || courses.length > 700) return null;
    const years = courses.flatMap(course => course.year ? [course.year] : []);
    const first = years.length ? Math.min(...years) : null;
    const rows = courses.map(({year, semester, ...course}) => ({
      ...course, term: year && first && year - first < 6 ? (year - first) * 2 + semester : null,
    }));
    return { title: '学校个人培养计划', courses: rows, targets: {}, notes: [], warnings: [],
      school_requirements: requirements(), start_year: first };
  }


  async function start() {
    const student = document.querySelector('input[type=hidden][name=xh],input[type=hidden]#xh_id')?.value.trim();
    const reply = await chrome.runtime.sendMessage({ type: 'PLAN_WATCH', student });
    if (!reply?.watch) return;
    const started = Date.now();
    let last = '';
    let stableSince = 0;
    while (Date.now() - started < 26000) {
      const plan = collect();
      const signature = JSON.stringify(plan);
      const now = Date.now();
      if (signature !== last) {
        last = signature;
        stableSince = now;
      }
      if (plan && now - stableSince >= 2200) {
        await chrome.runtime.sendMessage({ type: 'PLAN_FINISHED', plan });
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    await chrome.runtime.sendMessage({ type: 'PLAN_FINISHED', reason: 'layout' });
  }

  void start().catch(() => {});
})();
