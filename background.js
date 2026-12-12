// Observa as respostas de rede de cada aba e guarda os vídeos encontrados.
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|mkv|ogv)(\?|#|$)/i;
const HLS_EXT = /\.m3u8(\?|#|$)/i;
const HLS_TYPES = ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'];

function header(headers, name) {
  const h = (headers || []).find((x) => x.name.toLowerCase() === name);
  return h ? h.value : '';
}

function classify(url, contentType) {
  const ct = (contentType || '').toLowerCase().split(';')[0].trim();
  if (HLS_TYPES.includes(ct) || HLS_EXT.test(url)) return 'hls';
  if (ct.startsWith('video/')) return 'video';
  if (VIDEO_EXT.test(url) && !ct.startsWith('text/') && !ct.includes('json')) return 'video';
  return null;
}

function totalSize(details) {
  const range = header(details.responseHeaders, 'content-range'); // bytes 0-99/12345
  const m = range.match(/\/(\d+)$/);
  if (m) return Number(m[1]);
  const len = Number(header(details.responseHeaders, 'content-length'));
  return len || 0;
}

// Fila simples para não perder itens quando várias respostas chegam juntas.
let chain = Promise.resolve();
function addMedia(tabId, item) {
  chain = chain.then(async () => {
    const key = 'tab_' + tabId;
    const data = (await chrome.storage.session.get(key))[key] || [];
    const existing = data.find((x) => x.url === item.url);
    if (existing) {
      if (!existing.size && item.size) existing.size = item.size;
    } else {
      // Playlists HLS de variante (filhas) são escondidas quando a mestre já está na lista.
      data.push(item);
    }
    await chrome.storage.session.set({ [key]: data.slice(-200) });
    updateBadge(tabId, data.length);
  }).catch(() => {});
}

function updateBadge(tabId, n) {
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#5b8cff' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' }).catch(() => {});
}

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || details.method !== 'GET') return;
    if (details.statusCode >= 400) return;
    if (details.url.startsWith('blob:') || details.url.startsWith('data:')) return;
    const kind = classify(details.url, header(details.responseHeaders, 'content-type'));
    if (!kind) return;
    addMedia(details.tabId, {
      url: details.url,
      kind,
      size: kind === 'video' ? totalSize(details) : 0,
      contentType: header(details.responseHeaders, 'content-type'),
      foundAt: Date.now(),
    });
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object'] },
  ['responseHeaders']
);

// Limpa a lista quando a aba vai para outra página ou é fechada.
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading' && info.url) {
    chrome.storage.session.remove('tab_' + tabId);
    updateBadge(tabId, 0);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove('tab_' + tabId));
