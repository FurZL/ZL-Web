globalThis.furzlReadCurriculumPdf = (() => {
  const maxBytes = 10 * 1024 * 1024;
  async function readPdf(link) {
    const url = new URL(link, location.href);
    if (url.origin !== location.origin || url.protocol !== 'https:' || url.username || url.password) return null;
    const response = await fetch(url, {
      credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    });
    if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > maxBytes ||
        /^(text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      size += chunk.length;
      if (size > maxBytes) { await reader.cancel(); return null; }
      chunks.push(chunk);
    }
    const blob = new Blob(chunks, { type: 'application/pdf' });
    if (await blob.slice(0, 5).text() !== '%PDF-') return null;
    return new Promise((resolve, reject) => {
      const file = new FileReader();
      file.onload = () => resolve(String(file.result).split(',')[1]);
      file.onerror = reject;
      file.readAsDataURL(blob);
    });
  }
  return readPdf;
})();
