// Ponte da captura do player: recebe os pedaços da página e guarda no banco da extensão,
// onde o documento offscreen junta e salva o vídeo.
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('baixador', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('mse');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
window.addEventListener('message', async (e) => {
  const { token, key, tracks } = e.data || {};
  if (!token || !key || !Array.isArray(tracks)) return;
  const answer = (ok, error) => e.source?.postMessage({ bvBridge: token, ok, error }, e.origin);
  try {
    const valid = await chrome.runtime.sendMessage({ type: 'bridge-verify', token });
    if (!valid) return answer(false, 'pedido não reconhecido');
    const clean = tracks.filter((t) => t && t.blob instanceof Blob).map((t) => ({ mime: String(t.mime || ''), blob: t.blob }));
    const db = await idb();
    await new Promise((res, rej) => {
      const tx = db.transaction('mse', 'readwrite');
      tx.objectStore('mse').put({ tracks: clean, at: Date.now() }, key);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    await chrome.runtime.sendMessage({ type: 'bridge-stored', token });
    answer(true);
  } catch (err) {
    answer(false, err.message);
  }
});
