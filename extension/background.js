// Baixador de Vídeos — service worker.
// Detecta vídeos, mantém a fila de downloads, o histórico, os menus e os atalhos.
import './lib/instagram.js';
import { getSettings, classify, mediaKey, extFromUrl, fileLabel, siteOf, buildName, uid, mb } from './lib/common.js';

/* ---------------- Detecção ---------------- */

function header(headers, name) {
  const h = (headers || []).find((x) => x.name.toLowerCase() === name);
  return h ? h.value : '';
}
function totalSize(headers) {
  const m = header(headers, 'content-range').match(/\/(\d+)$/);
  if (m) return Number(m[1]);
  return Number(header(headers, 'content-length')) || 0;
}

let tabChain = Promise.resolve();
function addMedia(tabId, list) {
  tabChain = tabChain
    .then(async () => {
      const key = 'tab_' + tabId;
      const data = (await chrome.storage.session.get(key))[key] || [];
      let changed = false;
      for (const item of list) {
        const found = data.find((x) => x.url === item.url || (item.msId && x.msId === item.msId));
        if (found) {
          for (const k of ['size', 'title', 'bytes', 'tracks', 'duration']) {
            if (item[k] && item[k] !== found[k]) { found[k] = item[k]; changed = true; }
          }
        } else {
          data.push({ foundAt: Date.now(), size: 0, ...item });
          changed = true;
        }
      }
      if (changed) {
        await chrome.storage.session.set({ [key]: data.slice(-1000) });
        badge(tabId, data.length);
      }
    })
    .catch(() => {});
  return tabChain;
}
async function tabItems(tabId) {
  await tabChain;
  const key = 'tab_' + tabId;
  return (await chrome.storage.session.get(key))[key] || [];
}
function badge(tabId, n) {
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#3a6ad8' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: n ? (n > 999 ? '999+' : String(n)) : '' }).catch(() => {});
}

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    if (d.tabId < 0 || d.method !== 'GET' || d.statusCode >= 400) return;
    if (!/^https?:/i.test(d.url)) return;
    // Instagram/Facebook: o player busca o vídeo em trechos (bytestart/byteend). Um trecho não é o vídeo;
    // o post entra pelo content script (tipo "instagram") e é baixado inteiro a partir dos dados da página.
    if (globalThis.BvIg.isFragment(d.url)) return;
    const ct = header(d.responseHeaders, 'content-type');
    const kind = classify(d.url, ct);
    if (!kind) return;
    // Pedaços de transmissão (.ts, .m4s) não são vídeos inteiros.
    if (kind === 'video' && /\.(ts|m4s|m4v)(\?|$)/i.test(d.url) && /seg|chunk|frag|part|init|range/i.test(d.url)) return;
    addMedia(d.tabId, [{ url: d.url, kind, source: 'net', contentType: ct, size: kind === 'video' ? totalSize(d.responseHeaders) : 0 }]);
  },
  { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object'] },
  ['responseHeaders']
);

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading' && info.url) {
    chrome.storage.session.remove('tab_' + tabId);
    badge(tabId, 0);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove('tab_' + tabId));

/* ---------------- Fila ---------------- */

let jobs = [];
const ready = chrome.storage.local.get('jobs').then(({ jobs: saved }) => {
  jobs = saved || [];
  // Trabalhos feitos fora do Chrome (offscreen) não sobrevivem a um reinício do navegador.
  for (const j of jobs) if (j.status === 'running' && !j.downloadId) j.status = 'queued';
});

let saveTimer = null;
function saveJobs(now = false) {
  clearTimeout(saveTimer);
  const write = () => chrome.storage.local.set({ jobs: jobs.slice(-500) });
  if (now) return write();
  saveTimer = setTimeout(write, 400);
}
const jobById = (id) => jobs.find((j) => j.id === id);

async function historyList() {
  return (await chrome.storage.local.get('history')).history || [];
}

async function enqueue(items, opts = {}) {
  await ready;
  const s = await getSettings();
  const hist = await historyList();
  const done = new Set(hist.map((h) => h.key));
  const mode = (o) => (o.audioOnly ? 'a:' : o.cdnOnly ? 'c:' : 'v:');
  const queuedKeys = new Set(jobs.filter((j) => ['queued', 'running', 'paused'].includes(j.status)).map((j) => mode(j) + mediaKey(j.url || j.msId)));
  let added = 0, skipped = 0;
  items.forEach((it, i) => {
    const key = mediaKey(it.url || it.msId);
    const already = done.has(key) && !opts.force && !opts.cdnOnly && !opts.audioOnly;
    if ((s.skipDownloaded && already) || queuedKeys.has(mode(opts) + key)) { skipped++; return; }
    queuedKeys.add(mode(opts) + key);
    const site = siteOf(it.pageUrl || it.url);
    let name = buildName(s.template, {
      site, title: it.title, fileName: it.fileName || fileLabel(it.url || ''), n: i + 1, quality: it.qualityLabel || '',
    });
    // Instagram: o arquivo leva o código do post (ex.: DeHG6EOIMbm.mp4), na pasta do modelo.
    if (it.kind === 'instagram' && it.code) name = [...name.split('/').slice(0, -1), it.code].join('/');
    jobs.push({
      id: uid(), url: it.url || '', kind: it.kind || 'video', title: it.title || '', pageUrl: it.pageUrl || '',
      site, name, contentType: it.contentType || '', size: it.size || 0,
      variantUrl: it.variantUrl || '', quality: it.quality || '', qualityLabel: it.qualityLabel || '',
      msId: it.msId || '', code: it.code || '', tabId: it.tabId ?? null, frameId: it.frameId ?? 0,
      toCdn: !!opts.toCdn, cdnOnly: !!opts.cdnOnly, audioOnly: !!opts.audioOnly,
      status: 'queued', progress: 0, detail: 'Aguardando vaga', attempts: 0, createdAt: Date.now(),
    });
    added++;
  });
  saveJobs(true);
  pump();
  return { added, skipped };
}

let pumping = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    await ready;
    const s = await getSettings();
    let running = jobs.filter((j) => j.status === 'running').length;
    for (const j of jobs) {
      if (running >= s.concurrency) break;
      if (j.status !== 'queued') continue;
      running++;
      startJob(j, s).catch((e) => fail(j, e.message || String(e)));
    }
  } finally {
    pumping = false;
  }
  watchProgress();
}

async function startJob(j, s) {
  Object.assign(j, { status: 'running', error: '', progress: 0, attempts: j.attempts + 1, dlDone: false, cdnDone: false, startedAt: Date.now() });
  j.detail = j.attempts > 1 ? `Tentativa ${j.attempts} de ${s.retries}` : 'Começando…';
  saveJobs();

  const direct = j.kind === 'video' && !j.audioOnly;
  if (direct) {
    if (!j.cdnOnly) {
      const ext = extFromUrl(j.url, j.contentType);
      j.downloadId = await chrome.downloads.download({ url: j.url, filename: `${j.name}.${ext}`, conflictAction: 'uniquify', saveAs: false });
    } else j.dlDone = true;
    if (j.toCdn || j.cdnOnly) {
      await offscreen({ type: 'process', job: { ...j, uploadOnly: true }, settings: s });
    } else j.cdnDone = true;
    saveJobs();
    return;
  }
  if (j.kind === 'mse') {
    j.detail = 'Copiando o vídeo do player…';
    saveJobs();
    await exportMse(j);
  }
  if (j.kind === 'instagram') {
    j.detail = 'Lendo os dados do post…';
    saveJobs();
    j.ig = await resolveIg(j);
  }
  await offscreen({ type: 'process', job: j, settings: s });
}

function fail(j, msg) {
  if (!j || ['canceled', 'done'].includes(j.status)) return;
  getSettings().then((s) => {
    const fatal = /protegido|não suportado|não é um vídeo|senha|configure/i.test(msg);
    if (!fatal && j.attempts < s.retries) {
      j.status = 'queued';
      j.detail = `Falhou (${msg}) · nova tentativa em ${3 * j.attempts} s`;
      saveJobs();
      setTimeout(pump, 3000 * j.attempts);
    } else {
      j.status = 'error';
      j.error = msg;
      j.detail = msg;
      saveJobs(true);
      pump();
    }
  });
}

async function finishIfDone(j) {
  if (!(j.dlDone && j.cdnDone) || j.status === 'done') return;
  const s = await getSettings();
  j.status = 'done';
  j.progress = 1;
  j.finishedAt = Date.now();
  const parts = [];
  if (j.finalSize) parts.push(mb(j.finalSize));
  if (j.cdnUrl) parts.push(s.cdnCopy ? 'link do CDN copiado' : 'no CDN');
  if (j.note) parts.push(j.note);
  j.detail = parts.join(' · ') || 'Concluído';
  saveJobs(true);

  const hist = await historyList();
  hist.unshift({
    id: j.id, url: j.url, key: mediaKey(j.url || j.msId), name: j.savedAs || j.name, site: j.site, pageUrl: j.pageUrl,
    size: j.finalSize || j.size || 0, date: Date.now(), downloadId: j.downloadId || j.blobDownloadId || null,
    cdnUrl: j.cdnUrl || '', kind: j.kind, title: j.title, media: j.media || null,
  });
  await chrome.storage.local.set({ history: hist.slice(0, 5000) });

  if (s.saveMeta && !j.cdnOnly) {
    const meta = { video: j.url || '(capturado do player)', pagina: j.pageUrl, titulo: j.title, site: j.site, baixadoEm: new Date().toISOString(), cdn: j.cdnUrl || null };
    chrome.downloads.download({
      url: 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(meta, null, 2)),
      filename: `${j.name}.json`, conflictAction: 'uniquify', saveAs: false,
    }).catch(() => {});
  }
  if (j.cdnUrl && s.cdnCopy) copyText(j.cdnUrl);
  if (s.notify) {
    chrome.notifications.create('job-' + j.id, {
      type: 'basic', iconUrl: 'icons/128.png', title: j.cdnOnly ? 'Enviado ao CDN' : 'Download concluído',
      message: `${(j.savedAs || j.name).split('/').pop()}${j.detail ? ' · ' + j.detail : ''}`,
    });
  }
  pump();
}

chrome.notifications.onClicked.addListener(async (nid) => {
  const j = jobById(nid.replace(/^job-/, ''));
  const id = j && (j.downloadId || j.blobDownloadId);
  if (id) chrome.downloads.show(id);
});

chrome.downloads.onChanged.addListener(async (delta) => {
  await ready;
  const j = jobs.find((x) => x.downloadId === delta.id || x.blobDownloadId === delta.id);
  if (!j) return;
  if (delta.filename?.current) j.savedAs = delta.filename.current.split(/[\\/]Downloads[\\/]/).pop();
  if (delta.state?.current === 'complete') {
    const [d] = await chrome.downloads.search({ id: delta.id });
    j.finalSize = d?.fileSize || d?.totalBytes || j.finalSize;
    if (d?.filename) j.savedAs = d.filename.split(/[\\/]Downloads[\\/]/).pop();
    if (delta.id === j.blobDownloadId) offscreen({ type: 'revoke', url: j.blobUrl }).catch(() => {});
    j.dlDone = true;
    finishIfDone(j);
  } else if (delta.state?.current === 'interrupted' || delta.error?.current) {
    if (j.status === 'canceled') return;
    if (delta.id === j.blobDownloadId) offscreen({ type: 'revoke', url: j.blobUrl }).catch(() => {});
    j.downloadId = null;
    fail(j, delta.error?.current || 'download interrompido');
  }
});

// Atualiza o progresso dos downloads diretos enquanto houver algum rodando.
let progressTimer = null;
function watchProgress() {
  if (progressTimer) return;
  progressTimer = setInterval(async () => {
    const active = jobs.filter((j) => j.status === 'running' && j.downloadId && !j.dlDone);
    if (!active.length && !jobs.some((j) => j.status === 'running')) {
      clearInterval(progressTimer);
      progressTimer = null;
      return;
    }
    for (const j of active) {
      const [d] = await chrome.downloads.search({ id: j.downloadId });
      if (!d) continue;
      const total = d.totalBytes > 0 ? d.totalBytes : j.size;
      j.size = total || j.size;
      const dl = total ? d.bytesReceived / total : 0;
      j.progress = j.toCdn ? (dl + (j.cdnProgress || 0)) / 2 : dl;
      j.detail = total ? `${mb(d.bytesReceived)} de ${mb(total)}` : mb(d.bytesReceived);
      if (j.toCdn) j.detail += ' · enviando também ao CDN';
    }
    saveJobs();
  }, 1000);
}

async function jobAction(id, action) {
  await ready;
  const j = jobById(id);
  if (!j) return;
  const dlId = j.downloadId && !j.dlDone ? j.downloadId : null;
  if (action === 'pause') {
    if (j.status === 'running') {
      if (dlId) await chrome.downloads.pause(dlId).catch(() => {});
      else offscreen({ type: 'pause', id }).catch(() => {});
    }
    if (['running', 'queued'].includes(j.status)) { j.prevStatus = j.status; j.status = 'paused'; j.detail = 'Pausado'; }
  } else if (action === 'resume') {
    if (j.status === 'paused') {
      if (j.prevStatus === 'running') {
        j.status = 'running';
        if (dlId) await chrome.downloads.resume(dlId).catch(() => {});
        else offscreen({ type: 'resume', id }).catch(() => {});
      } else j.status = 'queued';
    }
  } else if (action === 'cancel') {
    if (dlId) await chrome.downloads.cancel(dlId).catch(() => {});
    if (j.status === 'running' || j.status === 'paused') offscreen({ type: 'cancel', id }).catch(() => {});
    j.status = 'canceled';
    j.detail = 'Cancelado';
  } else if (action === 'retry') {
    Object.assign(j, { status: 'queued', attempts: 0, error: '', detail: 'Aguardando vaga', downloadId: null, blobDownloadId: null });
  } else if (action === 'remove') {
    if (['running', 'paused'].includes(j.status)) await jobAction(id, 'cancel');
    jobs = jobs.filter((x) => x.id !== id);
  } else if (action === 'open') {
    const dl = j.downloadId || j.blobDownloadId;
    if (dl) chrome.downloads.show(dl);
    return;
  }
  saveJobs(true);
  pump();
}

async function jobsAction(action) {
  await ready;
  if (action === 'pauseAll') for (const j of jobs) if (['running', 'queued'].includes(j.status)) await jobAction(j.id, 'pause');
  if (action === 'resumeAll') for (const j of jobs) if (j.status === 'paused') await jobAction(j.id, 'resume');
  if (action === 'clearDone') jobs = jobs.filter((j) => !['done', 'canceled', 'error'].includes(j.status));
  saveJobs(true);
  pump();
}

/* ---------------- Documento offscreen (HLS, DASH, conversão, CDN) ---------------- */

let creatingOffscreen = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: ['BLOBS', 'WORKERS', 'CLIPBOARD'],
        justification: 'Juntar pedaços de vídeo, converter para MP4, enviar ao CDN e copiar links.',
      })
      .finally(() => (creatingOffscreen = null));
  }
  await creatingOffscreen;
}
async function offscreen(msg) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
}
async function copyText(text) {
  try {
    await offscreen({ type: 'copy', text });
  } catch {}
}

async function onOffscreenEvent(msg) {
  await ready;
  const j = jobById(msg.id);
  if (!j || j.status === 'canceled') return;
  if (msg.type === 'job-progress') {
    if (msg.uploadOnly) {
      j.cdnProgress = msg.progress;
      if (j.cdnOnly) { j.progress = msg.progress; j.detail = msg.detail; }
    } else {
      j.progress = msg.progress;
      j.detail = msg.detail;
    }
    saveJobs();
  } else if (msg.type === 'job-result') {
    if (msg.note) j.note = msg.note;
    if (msg.media) j.media = msg.media;
    if (msg.cdnUrl) { j.cdnUrl = msg.cdnUrl; j.cdnDone = true; }
    if (msg.uploadOnly) {
      j.cdnDone = true;
    } else {
      if (!j.toCdn && !j.cdnOnly) j.cdnDone = true;
      if (msg.blobUrl) {
        j.blobUrl = msg.blobUrl;
        j.finalSize = msg.size;
        j.detail = 'Salvando o arquivo…';
        j.blobDownloadId = await chrome.downloads.download({ url: msg.blobUrl, filename: `${j.name}.${msg.ext}`, conflictAction: 'uniquify', saveAs: false });
        for (const extra of msg.extras || []) {
          chrome.downloads.download({ url: extra.blobUrl, filename: `${j.name}${extra.suffix}.${extra.ext}`, conflictAction: 'uniquify', saveAs: false });
        }
      } else j.dlDone = true;
    }
    saveJobs();
    finishIfDone(j);
  } else if (msg.type === 'job-error') {
    if (msg.uploadOnly && !j.cdnOnly) {
      // O download em si continua; só o envio ao CDN falhou.
      j.cdnDone = true;
      j.note = 'CDN: ' + msg.error;
      finishIfDone(j);
      return;
    }
    fail(j, msg.error);
  }
}

/* ---------------- Instagram ---------------- */

// Pede os dados do post à aba do Instagram (usa a sessão logada); se a aba não responder,
// tenta pelo documento offscreen, que também manda os cookies do navegador.
async function resolveIg(j) {
  const code = j.code || globalThis.BvIg.codeFromUrl(j.url || j.pageUrl);
  if (!code) throw new Error('não achei o código do post do Instagram');
  j.code = code;
  const errors = [];
  const tabs = [];
  if (j.tabId != null) tabs.push(j.tabId);
  for (const t of await chrome.tabs.query({ url: '*://*.instagram.com/*' }).catch(() => [])) if (!tabs.includes(t.id)) tabs.push(t.id);
  for (const tabId of tabs) {
    const r = await chrome.tabs.sendMessage(tabId, { type: 'ig-resolve', code }, { frameId: 0 }).catch((e) => ({ ok: false, error: e.message }));
    if (r?.ok) return r.data;
    if (r?.error) errors.push(r.error);
  }
  const r = await offscreen({ type: 'ig-resolve', code }).catch((e) => ({ ok: false, error: e.message }));
  if (r?.ok) return r.data;
  throw new Error(r?.error || errors[0] || 'não consegui ler o post do Instagram');
}

/* ---------------- Captura de players (MSE) ---------------- */

const bridgeTokens = new Map();
function exportMse(j) {
  return new Promise((resolve, reject) => {
    const token = uid() + uid();
    const timer = setTimeout(() => { bridgeTokens.delete(token); reject(new Error('o player não respondeu; deixe a aba aberta')); }, 120000);
    bridgeTokens.set(token, { jobId: j.id, resolve: () => { clearTimeout(timer); resolve(); } });
    chrome.tabs
      .sendMessage(j.tabId, { type: 'mse-export', msId: j.msId, token, key: j.id }, { frameId: j.frameId || 0 })
      .then((r) => { if (!r?.ok) { clearTimeout(timer); bridgeTokens.delete(token); reject(new Error(r?.error || 'a aba do vídeo foi fechada')); } })
      .catch(() => { clearTimeout(timer); bridgeTokens.delete(token); reject(new Error('a aba do vídeo foi fechada ou recarregada')); });
  });
}

async function syncMseHook() {
  const s = await getSettings();
  const reg = await chrome.scripting.getRegisteredContentScripts({ ids: ['mse-hook'] }).catch(() => []);
  if (s.captureMse && !reg.length) {
    await chrome.scripting.registerContentScripts([{
      id: 'mse-hook', js: ['mse-hook.js'], matches: ['<all_urls>'], runAt: 'document_start', allFrames: true, world: 'MAIN', persistAcrossSessions: true,
    }]).catch(() => {});
  } else if (!s.captureMse && reg.length) {
    await chrome.scripting.unregisterContentScripts({ ids: ['mse-hook'] }).catch(() => {});
  }
}

/* ---------------- Escolha do vídeo principal ---------------- */

function bestItem(items, src, igCode) {
  const igs = items.filter((i) => i.kind === 'instagram');
  if (igs.length) {
    return (igCode && igs.find((i) => i.code === igCode)) || (igCode ? { url: `https://www.instagram.com/reel/${igCode}/`, kind: 'instagram', code: igCode } : igs[igs.length - 1]);
  }
  if (igCode) return { url: `https://www.instagram.com/reel/${igCode}/`, kind: 'instagram', code: igCode };
  if (src && /^https?:/i.test(src)) {
    const exact = items.find((i) => i.url === src);
    return exact || { url: src, kind: classify(src) || 'video', size: 0 };
  }
  if (src && src.startsWith('blob:')) {
    const mse = items.find((i) => i.kind === 'mse' && i.blobUrls?.includes(src));
    if (mse) return mse;
  }
  const streams = items.filter((i) => i.kind === 'hls' || i.kind === 'dash');
  if (streams.length) return streams[streams.length - 1];
  const vids = items.filter((i) => i.kind === 'video').sort((a, b) => (b.size || 0) - (a.size || 0));
  if (vids.length) return vids[0];
  return items.find((i) => i.kind === 'mse') || null;
}

async function enqueueFromTab(tab, item, opts) {
  if (!item) return { added: 0, skipped: 0, none: true };
  return enqueue([{ ...item, title: tab.title, pageUrl: tab.url, tabId: tab.id, frameId: item.frameId ?? 0 }], opts);
}

/* ---------------- Menus, atalhos e instalação ---------------- */

async function syncMenus() {
  const s = await getSettings();
  await chrome.contextMenus.removeAll();
  if (!s.contextMenu) return;
  const add = (id, title, contexts) => chrome.contextMenus.create({ id, title, contexts });
  add('dl-video', 'Baixar este vídeo', ['video']);
  add('cdn-video', 'Enviar este vídeo ao CDN', ['video']);
  add('copy-video', 'Copiar link do vídeo', ['video']);
  add('dl-all', 'Baixar todos os vídeos da página', ['page', 'video', 'link']);
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const items = await tabItems(tab.id);
  if (info.menuItemId === 'dl-all') {
    const all = items.map((i) => ({ ...i, title: tab.title, pageUrl: tab.url, tabId: tab.id }));
    return report(tab, await enqueue(all));
  }
  const item = bestItem(items, info.srcUrl, globalThis.BvIg.codeFromUrl(tab.url));
  if (info.menuItemId === 'copy-video') {
    if (item?.url) copyText(item.url);
    return;
  }
  const r = await enqueueFromTab(tab, item, info.menuItemId === 'cdn-video' ? { cdnOnly: true, force: true } : {});
  report(tab, r);
});

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  tab = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab) return;
  if (cmd === 'download-main') report(tab, await enqueueFromTab(tab, bestItem(await tabItems(tab.id), '', globalThis.BvIg.codeFromUrl(tab.url))));
  if (cmd === 'toggle-collect') chrome.tabs.sendMessage(tab.id, { type: 'toggle-collect' }).catch(() => {});
});

function report(tab, r) {
  let text = '';
  if (r.none) text = 'Nenhum vídeo encontrado nesta página. Dê play e tente de novo.';
  else if (r.added) text = `${r.added} ${r.added > 1 ? 'vídeos foram' : 'vídeo foi'} para a fila.` + (r.skipped ? ` ${r.skipped} já baixado(s) foram pulados.` : '');
  else if (r.skipped) text = 'Esse vídeo já foi baixado ou já está na fila.';
  if (text) chrome.tabs.sendMessage(tab.id, { type: 'toast', text }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => { syncMenus(); syncMseHook(); });
chrome.runtime.onStartup.addListener(() => { syncMenus(); syncMseHook(); pump(); });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) { syncMenus(); syncMseHook(); pump(); }
});

/* ---------------- Mensagens ---------------- */

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target === 'offscreen') return;
  if (msg.target === 'bg-event') { onOffscreenEvent(msg); return; }
  const tabId = sender.tab?.id;
  const handlers = {
    'get-items': async () => {
      if (msg.all) {
        const tabs = await chrome.tabs.query({});
        const out = [];
        for (const t of tabs) for (const i of await tabItems(t.id)) out.push({ ...i, tabId: t.id, title: t.title, pageUrl: t.url });
        return out;
      }
      const t = await chrome.tabs.get(msg.tabId);
      return (await tabItems(msg.tabId)).map((i) => ({ ...i, tabId: t.id, title: t.title, pageUrl: t.url }));
    },
    'enqueue': () => enqueue(msg.items, msg.opts),
    'job-action': () => jobAction(msg.id, msg.action),
    'jobs-action': () => jobsAction(msg.action),
    'copy': () => copyText(msg.text),
    'add-media': () => addMedia(tabId, (msg.items || []).filter((i) => !(i.url && globalThis.BvIg.isFragment(i.url))).map((i) => ({ ...i, frameId: sender.frameId }))).then(() => true),
    'tab-count': async () => (await tabItems(tabId)).length,
    'enqueue-tab-all': async () => {
      const tab = sender.tab;
      const all = (await tabItems(tab.id)).map((i) => ({ ...i, title: tab.title, pageUrl: tab.url, tabId: tab.id }));
      return enqueue(all, msg.opts);
    },
    'download-element': async () => {
      const tab = sender.tab;
      const item = bestItem(await tabItems(tab.id), msg.src, msg.igCode);
      const r = await enqueueFromTab(tab, item && { ...item, frameId: item.frameId ?? sender.frameId }, msg.opts || {});
      report(tab, r);
      return r;
    },
    'bridge-verify': async () => bridgeTokens.has(msg.token),
    'bridge-stored': async () => {
      const t = bridgeTokens.get(msg.token);
      if (t) { bridgeTokens.delete(msg.token); t.resolve(); }
      return true;
    },
    'show-download': async () => chrome.downloads.show(msg.downloadId),
    'open-options': async () => chrome.runtime.openOptionsPage(),
  };
  const h = handlers[msg.type];
  if (!h) return;
  Promise.resolve(h()).then(reply, (e) => reply({ error: e.message }));
  return true;
});

pump();
