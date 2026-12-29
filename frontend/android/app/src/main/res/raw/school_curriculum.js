// 只在用户确认后执行。使用学校已生成的预览链接，不读取个人资料或操纵教务选项。
function readSchoolCurriculum(page, origin, request, readPdf) {
  const path = '/jwglxt/jxzxjhgl/jxzxjhxxwh_cxJxzxjhxxwhIndex.html';
  const preview = '/jwglxt/jxzxjhgl/jxzxjhxxwh_cxDyJxzxjhxx.html';
  const key = request.key;
  if (page.top !== page || page.location.origin !== origin || page.location.pathname !== path ||
      !/^__zlPdf_[0-9a-f]{32}$/.test(key) || key in page) return { error: 'invalid' };
  const doc = page.document;
  const shown = node => node.getClientRects().length && page.getComputedStyle(node).visibility !== 'hidden';
  function current() {
    if (page.location.pathname !== path || page.location.origin !== origin) return null;
    const tabs = Array.from(doc.querySelectorAll('[role="tab"],[data-toggle="tab"]'))
      .filter(tab => shown(tab) && tab.textContent.trim() === '执行计划预览');
    if (tabs.length !== 1) return null;
    const tab = tabs[0];
    const href = tab.getAttribute('href') || '';
    const panel = doc.getElementById(tab.getAttribute('aria-controls') || (href.startsWith('#') ? href.slice(1) : ''));
    const frames = Array.from(doc.querySelectorAll('iframe')).filter(frame => shown(frame) &&
      (frame.matches('#mainlyContent #jxzxjhFrame') || panel?.contains(frame)));
    if (frames.length !== 1) return null;
    let url;
    try { url = new URL(frames[0].src); } catch { return null; }
    const ids = url.searchParams.getAll('jxzxjhxx_id');
    if (url.origin !== origin || url.protocol !== 'https:' || url.pathname !== preview ||
        url.username || url.password || url.hash || ids.length !== 1 || !ids[0].trim()) return null;
    // 切到预览后教务有时会移除原表格。若保留了选中行，则必须与预览完全一致。
    const selected = Array.from(doc.querySelectorAll('#tabGrid tr.jqgrow')).filter(row =>
      row.matches('[aria-selected="true"],.ui-state-highlight') || row.querySelector('[aria-describedby="tabGrid_cb"] input:checked'));
    const row = selected[0];
    const id = row?.querySelector('[aria-describedby="tabGrid_jxzxjhxx_id"]')?.textContent.trim() || row?.id;
    if (selected.length > 1 || (row && id !== ids[0])) return null;
    return url.href;
  }
  const link = current();
  if (!link) return { error: 'invalid' };
  let encoded, size, offset = 0;
  const poll = cancel => {
    if (cancel || current() !== link) {
      delete page[key];
      encoded = null;
      return { error: 'changed' };
    }
    if (encoded === undefined) return { waiting: true };
    if (!encoded) return { error: 'invalid' };
    // SchedulePdfReader 每次接收 48 KiB，Base64 编码后为 64 KiB。
    const chunk = encoded.slice(offset, offset + 64 * 1024);
    offset += chunk.length;
    return { size, chunk };
  };
  page[key] = poll;
  readPdf(link).then(value => {
    if (page[key] !== poll) return;
    encoded = value || null;
    if (encoded) size = encoded.length / 4 * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
  }).catch(() => { encoded = null; });
  return { waiting: true };
}
