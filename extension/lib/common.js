// Peças usadas pelo background, popup e ajustes.

export const DEFAULTS = {
  template: '{site}/{data}/{titulo}-{n}',
  saveMeta: false,
  concurrency: 3,
  retries: 3,
  collectLimit: 200,
  collectDelay: 1500,
  skipDownloaded: true,
  hlsQuality: 'best', // best | 2160 | 1440 | 1080 | 720 | 480 | 360 | worst
  toMp4: true,
  offerAudio: true,
  captureMse: false,
  hideSmall: true,
  cdnUrl: 'https://cdn-videos-eight.vercel.app',
  cdnPassword: '',
  cdnCopy: true,
  floatButton: true,
  contextMenu: true,
  notify: true,
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULTS, ...(settings || {}) };
}
export async function saveSettings(patch) {
  const cur = await getSettings();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

export const VIDEO_EXT = /\.(mp4|webm|mov|m4v|mkv|ogv)(\?|#|$)/i;
export const HLS_EXT = /\.m3u8(\?|#|$)/i;
export const DASH_EXT = /\.mpd(\?|#|$)/i;
const HLS_TYPES = ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'];

export function classify(url, contentType = '') {
  const ct = contentType.toLowerCase().split(';')[0].trim();
  if (HLS_TYPES.includes(ct) || HLS_EXT.test(url)) return 'hls';
  if (ct === 'application/dash+xml' || DASH_EXT.test(url)) return 'dash';
  if (ct.startsWith('video/')) return 'video';
  if (VIDEO_EXT.test(url) && !ct.startsWith('text/') && !ct.includes('json') && !ct.includes('html')) return 'video';
  return null;
}

// Chave para reconhecer o mesmo vídeo mesmo com parâmetros diferentes no link.
export function mediaKey(url) {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url;
  }
}

export function extFromUrl(url, contentType = '') {
  const m = String(url).split(/[?#]/)[0].match(/\.(mp4|webm|mov|m4v|mkv|ogv)$/i);
  if (m) return m[1].toLowerCase();
  const ct = contentType.toLowerCase();
  if (ct.includes('webm')) return 'webm';
  if (ct.includes('quicktime')) return 'mov';
  if (ct.includes('matroska')) return 'mkv';
  return 'mp4';
}

export function fileLabel(url) {
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    return last || u.hostname;
  } catch {
    return String(url).slice(0, 60);
  }
}

export function siteOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'site';
  }
}

const clean = (s) =>
  String(s || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80);

// Monta o caminho final (sem extensão) a partir do modelo dos ajustes.
export function buildName(template, info) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const vars = {
    site: info.site || 'site',
    data: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    titulo: info.title || 'video',
    arquivo: (info.fileName || 'video').replace(/\.[a-z0-9]{2,4}$/i, ''),
    n: String(info.n ?? 1),
    qualidade: info.quality || '',
  };
  const path = String(template || DEFAULTS.template)
    .split('/')
    .map((seg) => clean(seg.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : ''))).replace(/-+$/, ''))
    .filter((seg) => seg && seg !== '..')
    .join('/');
  return path || 'video';
}

export const mb = (n) => (n ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : '');
export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
