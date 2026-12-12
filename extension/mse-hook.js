// Baixador de Vídeos — captura de player (MSE). Roda no mundo da página, só quando ligada nos Ajustes.
// Guarda uma cópia dos pedaços que o player entrega ao navegador, para salvar o vídeo depois.
(() => {
  if (window.__baixadorMse) return;
  window.__baixadorMse = true;
  const MS = window.MediaSource;
  if (!MS || !window.SourceBuffer) return;

  const CAP = 1.5 * 1024 * 1024 * 1024; // limite de memória por página
  let total = 0;
  const recs = [];
  const recOf = new WeakMap();
  const sbInfo = new WeakMap();
  const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  function rec(ms) {
    let r = recOf.get(ms);
    if (!r) { r = { id: rid(), tracks: [], blobUrls: [], t: 0 }; recOf.set(ms, r); recs.push(r); }
    return r;
  }
  function notify(r) {
    if (r.t) return;
    r.t = setTimeout(() => {
      r.t = 0;
      window.postMessage({ __bvMse: 'update', msId: r.id, tracks: r.tracks.map((t) => ({ mime: t.mime, bytes: t.bytes })), blobUrls: r.blobUrls }, '*');
    }, 1000);
  }

  const add = MS.prototype.addSourceBuffer;
  MS.prototype.addSourceBuffer = function (mime) {
    const sb = add.call(this, mime);
    try {
      const r = rec(this);
      const t = { mime: String(mime), chunks: [], bytes: 0 };
      r.tracks.push(t);
      sbInfo.set(sb, { r, t });
    } catch {}
    return sb;
  };

  const append = SourceBuffer.prototype.appendBuffer;
  SourceBuffer.prototype.appendBuffer = function (data) {
    try {
      const info = sbInfo.get(this);
      if (info && total < CAP) {
        const copy = data instanceof ArrayBuffer ? data.slice(0) : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        info.t.chunks.push(copy);
        info.t.bytes += copy.byteLength;
        total += copy.byteLength;
        notify(info.r);
      }
    } catch {}
    return append.call(this, data);
  };

  const create = URL.createObjectURL;
  URL.createObjectURL = function (obj) {
    const url = create.call(URL, obj);
    try {
      if (obj instanceof MS) { const r = rec(obj); r.blobUrls.push(url); notify(r); }
    } catch {}
    return url;
  };

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__bvMseCmd !== 'export') return;
    const r = recs.find((x) => x.id === e.data.msId);
    window.postMessage({
      __bvMse: 'export', nonce: e.data.nonce,
      tracks: r ? r.tracks.filter((t) => t.bytes).map((t) => ({ mime: t.mime, chunks: t.chunks })) : [],
    }, '*');
  });
})();
