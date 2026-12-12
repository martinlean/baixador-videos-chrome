const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mb = (n) => (n ? (n / 1048576).toFixed(1) + ' MB' : '');
let tab;

function safeName(s) {
  return (s || 'video').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'video';
}
function extFrom(url, contentType) {
  const m = url.split(/[?#]/)[0].match(/\.(mp4|webm|mov|m4v|mkv|ogv)$/i);
  if (m) return m[1].toLowerCase();
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('webm')) return 'webm';
  if (ct.includes('quicktime')) return 'mov';
  return 'mp4';
}
function fileLabel(url) {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    return last || new URL(url).hostname;
  } catch { return url.slice(0, 60); }
}

// Vídeos que aparecem direto no HTML da página (<video src> e <source>).
async function scanPage() {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => {
        const urls = new Set();
        document.querySelectorAll('video, video source').forEach((el) => {
          [el.currentSrc, el.src, el.getAttribute('src')].forEach((u) => {
            if (u && /^https?:/i.test(u)) urls.add(new URL(u, location.href).href);
          });
        });
        return [...urls];
      },
    });
    return results.flatMap((r) => r.result || []);
  } catch { return []; }
}

async function load() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const key = 'tab_' + tab.id;
  const net = (await chrome.storage.session.get(key))[key] || [];
  const items = [...net];
  for (const url of await scanPage()) {
    if (!items.some((x) => x.url === url)) {
      items.push({ url, kind: /\.m3u8(\?|#|$)/i.test(url) ? 'hls' : 'video', size: 0, contentType: '' });
    }
  }
  render(items);
}

function render(items) {
  if (!items.length) {
    $('#list').innerHTML = '<div class="empty">Nenhum vídeo encontrado nesta página ainda.</div>';
    return;
  }
  // Maiores primeiro (normalmente o vídeo principal); HLS logo depois.
  items.sort((a, b) => (b.size || 0) - (a.size || 0));
  $('#list').innerHTML = items.map((it, i) => `
    <div class="item">
      <div class="name" title="${esc(it.url)}">${esc(fileLabel(it.url))}</div>
      <div class="meta">
        <span class="tag ${it.kind}">${it.kind === 'hls' ? 'HLS' : extFrom(it.url, it.contentType)}</span>
        <span>${esc(mb(it.size))}</span>
      </div>
      <div class="acts">
        <button class="primary" data-dl="${i}">Baixar</button>
        <button data-copy="${i}">Copiar link</button>
      </div>
    </div>`).join('');

  document.querySelectorAll('[data-dl]').forEach((b) => (b.onclick = () => download(items[b.dataset.dl], b)));
  document.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = async () => {
    await navigator.clipboard.writeText(items[b.dataset.copy].url);
    b.textContent = 'Copiado!'; setTimeout(() => (b.textContent = 'Copiar link'), 1200);
  }));
}

async function download(item, btn) {
  const base = safeName(tab.title);
  if (item.kind === 'hls') {
    // Pedaços HLS são juntados numa aba própria, para não parar se o popup fechar.
    const u = chrome.runtime.getURL('hls.html') + '#' + new URLSearchParams({ src: item.url, name: base });
    chrome.tabs.create({ url: u });
    return;
  }
  btn.disabled = true;
  try {
    await chrome.downloads.download({ url: item.url, filename: `${base}.${extFrom(item.url, item.contentType)}`, saveAs: false });
    btn.textContent = 'Baixando ✓';
    btn.classList.add('done');
  } catch (e) {
    btn.textContent = 'Erro';
    btn.title = e.message;
  }
}

$('#refresh').onclick = load;
load();
