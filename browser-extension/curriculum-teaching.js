(() => {
  const isProfile = location.pathname === '/jwglxt/xsxxxggl/xsgrxxwh_cxXsgrxx.html';
  const normalized = text => (text ?? '').normalize('NFKC').replace(/\s+/g, '').trim();
  const text = node => normalized(node?.textContent);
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
      const url = new URL(raw, location.href);
      if (url.origin !== location.origin) continue;
      const label = text(node) + (node.title || '') + (node.getAttribute('download') || '');
      if (/\.pdf(?:$|[?#&])/i.test(url.href) || /\.pdf\b/i.test(label)) links.add(url.href);
    }
    return links.size === 1 ? [...links][0] : null;
  }

  async function findAttachment(person) {
    await waitFor(() => {
      const grid = document.querySelector('#gbox_tabGrid');
      const loading = document.querySelector('#load_tabGrid');
      return grid && (!loading || !loading.getClientRects().length);
    });
    const year = await waitFor(() => pick('#nj_cx', option => normalized(option.value) === person.year || text(option) === person.year));
    if (!year) return null;
    choose(year);
    const major = await waitFor(() => pick('#zyh_id_cx', option => text(option) === person.major));
    if (!major) return null;
    choose(major);
    await sleep();
    if (major.select.value !== major.option.value) return null;
    const search = Array.from(document.querySelectorAll('button[onclick]')).find(button => /^\s*searchResult\s*\(/.test(button.getAttribute('onclick')));
    if (!search || search.disabled) return null;
    search.click();
    const attachment = await waitFor(() => {
      const cell = (row, name) => row.querySelector('td[aria-describedby="tabGrid_' + name + '"]');
      const all = Array.from(document.querySelectorAll('#tabGrid tr.jqgrow'));
      const isYear = row => [text(cell(row, 'njdm')), text(cell(row, 'njmc'))].some(year => year.match(/^20\d\d/)?.[0] === person.year);
      const isMajor = row => text(cell(row, 'zyh_id')) === normalized(major.option.value) || text(cell(row, 'zymc')) === person.major;
      const rows = all.filter(row => isYear(row) && isMajor(row));
        if (rows.length !== 1) return null;
      const entry = cell(rows[0], 'fjsc');
      if (!entry) return null;
      return { row: rows[0], entry };
    });
    if (!attachment) return null;
    return pdfUrl(attachment.entry.querySelectorAll('a,iframe,object,embed')) ??
      pdfUrl(attachment.row.querySelectorAll('a,iframe,object,embed'));
  }

  async function teaching() {
    const person = await chrome.runtime.sendMessage({ type: 'PLAN_TEACHING_WATCH' });
    if (!person?.year || !person?.major) return;
    const url = await findAttachment(person);
    const pdf = url ? await globalThis.furzlReadCurriculumPdf(url).catch(() => null) : null;
    const reply = await chrome.runtime.sendMessage({ type: 'PLAN_ATTACHMENT', pdf });
    if (reply?.url) location.assign(reply.url);
  }

  void (isProfile ? profile() : teaching()).catch(() => {});
})();
