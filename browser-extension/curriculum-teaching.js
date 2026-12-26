(() => {
  const isProfile = location.pathname === '/jwglxt/xsxxxggl/xsgrxxwh_cxXsgrxx.html';
  const normalized = text => (text ?? '').normalize('NFKC').replace(/\s+/g, '').trim();
  const text = node => normalized(node?.textContent);
  const previewPath = '/jwglxt/jxzxjhgl/jxzxjhxxwh_cxDyJxzxjhxx.html';
  const cell = (row, name) => row.querySelector('td[aria-describedby="tabGrid_' + name + '"]');
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
  const sleep = () => new Promise(resolve => setTimeout(resolve, 225));

  async function waitFor(find, timeout = 6000) {
    const stop = Date.now() + timeout;
    while (Date.now() < stop) {
      const result = find();
      if (result) return result;
      await sleep();
    }
    return null;
  }

  async function profile() {
    if (!(await chrome.runtime.sendMessage({ type: 'GRADE_WATCH' }))?.watch) return;
    const major = await waitFor(() => text(document.querySelector('#col_zyh_id')));
    const year = text(document.querySelector('#col_njdm_id')).match(/20\d\d/)?.[0];
    const student = text(document.querySelector('#col_xh'));
    const reply = await chrome.runtime.sendMessage({ type: 'PLAN_PROFILE', major, year, student });
    if (reply?.url) location.assign(reply.url);
  }

  function pick(selector, match) {
    const select = document.querySelector(selector);
    if (!select || select.disabled) return null;
    const options = Array.from(select.options).filter(option => !option.disabled && option.value && match(option));
    if (options.length !== 1) return null;
    return { select, option: options[0] };
  }

  function choose(item) {
    item.select.value = item.option.value;
    item.select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function pdfUrl(anchors) {
    const links = new Set();
    for (const node of anchors) {
      const raw = node.getAttribute('href') || node.getAttribute('src') || node.getAttribute('data');
      if (!raw || raw.startsWith('#')) continue;
      let url;
      try { url = new URL(raw, location.href); } catch { continue; }
      if (url.origin !== location.origin || url.username || url.password || url.pathname === previewPath) continue;
      const label = text(node) + (node.title || '') + (node.getAttribute('download') || '');
      if (/\.pdf(?:$|[?#&])/i.test(url.href) || /\.pdf\b/i.test(label)) links.add(url.href);
    }
    return links.size === 1 ? [...links][0] : null;
  }

  // 学校在选项后追加括号内的专业代码。保留方向、留学生等名称限定词。
  function sameMajor(left, right) {
    const suffix = /\((\d+)\)$/;
    const a = left.match(suffix)?.[1];
    const b = right.match(suffix)?.[1];
    return (!a || !b || a === b) && left.replace(suffix, '') === right.replace(suffix, '');
  }

  function loading() {
    const indicator = document.querySelector('#load_tabGrid');
    return indicator && visible(indicator);
  }

  async function findPlanRow(person) {
    if (!await waitFor(() => document.querySelector('#gbox_tabGrid') && !loading())) return null;
    const year = await waitFor(() => pick('#nj_cx', option => normalized(option.value) === person.year || text(option) === person.year));
    if (!year) return null;
    choose(year);
    const major = await waitFor(() => pick('#zyh_id_cx', option => sameMajor(text(option), person.major)));
    if (!major) return null;
    choose(major);
    await sleep();
    const filtersMatch = () => year.select.value === year.option.value && major.select.value === major.option.value;
    if (!filtersMatch()) return null;
    const search = Array.from(document.querySelectorAll('button[onclick]')).find(button => /^\s*searchResult\s*\(/.test(button.getAttribute('onclick')));
    if (!search || search.disabled) return null;
    search.click();
    await sleep();
    return waitFor(() => {
      if (loading() || !filtersMatch()) return null;
      const all = Array.from(document.querySelectorAll('#tabGrid tr.jqgrow'));
      const isYear = row => [text(cell(row, 'njdm')), text(cell(row, 'njmc'))].some(year => year.match(/^20\d\d/)?.[0] === person.year);
      const isMajor = row => {
        const id = text(cell(row, 'zyh_id'));
        const name = text(cell(row, 'zymc'));
        if (id && id !== normalized(major.option.value)) return false;
        return name ? sameMajor(name, text(major.option)) : !!id;
      };
      const rows = all.filter(row => isYear(row) && isMajor(row));
      return rows.length === 1 ? rows[0] : null;
    });
  }

  // 只使用教务页面生成的 URL。切换选项卡时学校会移除原表格或复用上次的 iframe。
  function previewUrl(id, panel) {
    const frames = Array.from(document.querySelectorAll('iframe')).filter(frame =>
      visible(frame) && (frame.matches('#mainlyContent #jxzxjhFrame') || panel?.contains(frame)));
    if (frames.length !== 1) return null;
    const raw = frames[0].getAttribute('src');
    if (!raw) return null;
    let url;
    try { url = new URL(raw, document.baseURI); } catch { return null; }
    if (url.origin !== location.origin || url.pathname !== previewPath || url.username || url.password) return null;
    const ids = url.searchParams.getAll('jxzxjhxx_id');
    if (ids.length !== 1 || ids[0] !== id) return null;
    return url.href;
  }

  async function readPreview(row) {
    const id = text(cell(row, 'jxzxjhxx_id')) || row.id;
    if (!id || !visible(row)) return null;
    const tabs = Array.from(document.querySelectorAll('[role="tab"],[data-toggle="tab"]'))
      .filter(tab => visible(tab) && text(tab) === '执行计划预览');
    if (tabs.length !== 1) return null;
    const tab = tabs[0];
    const href = tab.getAttribute('href') || '';
    if ((href && !href.startsWith('#')) || tab.matches('[disabled],[aria-disabled="true"]')) return null;
    const panel = document.getElementById(tab.getAttribute('aria-controls') || href.slice(1));
    const selected = () => Array.from(document.querySelectorAll('#tabGrid tr.jqgrow')).filter(r =>
      r.matches('[aria-selected="true"],.ui-state-highlight') || cell(r, 'cb')?.querySelector('input:checked'));
    if (selected().some(r => r !== row)) return null;
    if (!selected().length) {
      const checkbox = cell(row, 'cb')?.querySelector('input[type="checkbox"]');
      if (checkbox?.disabled) return null;
      (checkbox || cell(row, 'zymc') || row).click();
    }
    if (!await waitFor(() => {
      const rows = selected();
      return rows.length === 1 && rows[0] === row && !loading();
    }, 1500)) return null;
    tab.click();
    const url = await waitFor(() => previewUrl(id, panel));
    if (!url) return null;
    const pdf = await globalThis.furzlReadCurriculumPdf(url);
    return url === previewUrl(id, panel) ? pdf : null;
  }

  async function readPlan(person) {
    const row = await findPlanRow(person);
    if (!row) return null;
    const entry = cell(row, 'fjsc');
    const selector = 'a,iframe,object,embed';
    const attachment = pdfUrl(entry?.querySelectorAll(selector) ?? []) ?? pdfUrl(row.querySelectorAll(selector));
    const pdf = await readPreview(row).catch(() => null);
    if (pdf || !attachment) return pdf;
    return globalThis.furzlReadCurriculumPdf(attachment);
  }

  async function teaching() {
    const person = await chrome.runtime.sendMessage({ type: 'PLAN_TEACHING_WATCH' });
    if (!person?.year || !person?.major) return;
    const pdf = await readPlan(person).catch(() => null);
    const reply = await chrome.runtime.sendMessage({ type: 'PLAN_ATTACHMENT', pdf });
    if (reply?.url) location.assign(reply.url);
  }

  void (isProfile ? profile() : teaching()).catch(() => {});
})();
