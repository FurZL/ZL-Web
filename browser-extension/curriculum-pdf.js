globalThis.furzlReadCurriculumPdf = (() => {
  const maxBytes = 10 * 1024 * 1024;
  async function readPdf(link) {
    const response = await fetch(link, { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) return null;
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
