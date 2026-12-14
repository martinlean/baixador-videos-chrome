import './lib/instagram.js';
import { getSettings, saveSettings, classify, mediaKey, extFromUrl, fileLabel, siteOf, mb, esc } from './lib/common.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const send = (msg) => chrome.runtime.sendMessage(msg);

let settings;
let tab;
let scope = 'tab';
let filter = 'all';
let items = [];
let doneKeys = new Set();
const selected = new Set();
const streamInfo = new Map(); // url -> { variants, duration, chosen }

function toast(text, err = false) {
  const t = $('#toast');
  t.textContent = text;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = 'toast'), 2200);
}
async function copy(text, label = 'Link copiado!') {
  try { await navigator.clipboard.writeText(text); toast(label); } catch { await send({ type: 'copy', text }); toast(label); }
}
const keyOf = (it) => it.url || it.msId;
const kindLabel = { video: null, hls: 'HLS', dash: 'DASH', mse: 'Player', instagram: 'Instagram' };
const icon = {
  play: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
  copy: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  folder: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
};

/* ---------------- Abas do popup ---------------- */

$$('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
function showTab(name) {
  $$('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $$('.pane').forEach((p) => (p.hidden = p.id !== 'tab-' + name));
  if (name === 'fila') renderJobs();
  if (name === 'hist') renderHistory();
  localStorage.setItem('lastTab', name);
}
$('#openOptions').onclick = () => chrome.runtime.openOptionsPage();

/* ---------------- Vídeos ---------------- */

$$('[data-scope]').forEach((b) => (b.onclick = () => {
  scope = b.dataset.scope;
  $$('[data-scope]').forEach((x) => x.classList.toggle('on', x === b));
  selected.clear();
  loadItems(true);
}));
$$('[data-filter]').forEach((b) => (b.onclick = () => {
  filter = b.dataset.filter;
  $$('[data-filter]').forEach((x) => x.classList.toggle('on', x === b));
  renderList();
}));
$('#hideSmall').onclick = async () => {
  settings = await saveSettings({ hideSmall: !settings.hideSmall });
  $('#hideSmall').classList.toggle('on', settings.hideSmall);
  renderList();
};
$('#sort').onchange = () => { localStorage.setItem('sort', $('#sort').value); renderList(); };
$('#collect').onclick = async () => {
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'start-collect' });
    window.close();
  } catch {
    toast('Não dá para coletar nesta página.', true);
  }
};

async function scanDom() {
  if (scope !== 'tab' || !/^https?:/i.test(tab.url || '')) return;
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => {
        const out = new Set();
        document.querySelectorAll('video, video source, audio source').forEach((el) => {
          for (const u of [el.currentSrc, el.src, el.getAttribute('src')]) {
            if (u && !u.startsWith('blob:') && !u.startsWith('data:')) { try { out.add(new URL(u, location.href).href); } catch {} }
          }
        });
        return [...out];
      },
    });
    const urls = res.flatMap((r) => r.result || []);
    const fresh = urls.filter((u) => !items.some((i) => i.url === u)).map((u) => ({ url: u, kind: classify(u) || 'video', size: 0, source: 'dom', tabId: tab.id, title: tab.title, pageUrl: tab.url }));
    items.push(...fresh);
  } catch {}
}

let lastSig = '';
async function loadItems(force = false) {
  const res = await send({ type: 'get-items', tabId: tab.id, all: scope === 'all' });
  items = Array.isArray(res) ? res : [];
  await scanDom();
  const sig = items.map((i) => keyOf(i) + ':' + (i.size || i.bytes || 0)).join('|');
  if (force || sig !== lastSig) {
    if (player && !force) { pendingRender = true; return; }
    lastSig = sig;
    renderList();
  }
}

function visibleItems() {
  let list = items.filter((i) => filter === 'all' || i.kind === filter);
  if (settings.hideSmall) list = list.filter((i) => !(i.kind === 'video' && i.size && i.size < 1048576));
  const sort = $('#sort').value;
  if (sort === 'size') list.sort((a, b) => (b.size || b.bytes || 0) - (a.size || a.bytes || 0) || (b.kind !== 'video') - (a.kind !== 'video'));
  if (sort === 'recent') list.sort((a, b) => (b.foundAt || 0) - (a.foundAt || 0));
  if (sort === 'name') list.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  return list;
}
const nameOf = (it) => (it.kind === 'instagram' ? `Post ${it.code || ''} (vídeo inteiro, com som)` : it.kind === 'mse' ? 'Vídeo do player' + (it.tracks ? ` (${it.tracks} faixas)` : '') : fileLabel(it.url));

let thumbObserver;
function renderList() {
  closePlayer();
  const list = visibleItems();
  $('#cVideos').textContent = items.length || '';
  for (const k of [...selected]) if (!list.some((i) => keyOf(i) === k)) selected.delete(k);
  if (!list.length) {
    $('#list').innerHTML = `<div class="empty">${items.length ? 'Nenhum vídeo com esses filtros.' : 'Nenhum vídeo encontrado ainda.<br>Dê play no vídeo ou use “Coletar rolando”.'}</div>`;
    updateFooter(list);
    return;
  }
  $('#list').innerHTML = list.map((it, i) => {
    const k = keyOf(it);
    const isDone = doneKeys.has(mediaKey(k));
    const kl = kindLabel[it.kind] || extFromUrl(it.url, it.contentType);
    const size = it.kind === 'mse' ? mb(it.bytes) + ' capturados' : mb(it.size);
    return `<div class="item ${selected.has(k) ? 'sel' : ''}" data-i="${i}">
      <input type="checkbox" data-sel="${i}" ${selected.has(k) ? 'checked' : ''} aria-label="Selecionar">
      <div class="thumb" data-thumb="${i}" data-act="play" data-i="${i}" title="Assistir aqui">${icon.play}<span class="dur" hidden></span><span class="pbadge">${icon.play}</span></div>
      <div class="body">
        <div class="name" title="${esc(it.url || '')}">${esc(nameOf(it))}</div>
        <div class="meta"><span class="tag ${it.kind}">${esc(kl)}</span><span class="q" data-q="${i}"></span>${it.size || it.bytes ? `<span>· ${esc(size)}</span>` : ''}
          ${scope === 'all' ? `<span>· ${esc(siteOf(it.pageUrl))}</span>` : ''}${isDone ? '<span class="done-t">✓ já baixado</span>' : ''}</div>
        <div class="acts">
          <button class="btn tiny primary" data-act="dl" data-i="${i}">Baixar</button>
          <button class="btn tiny" data-act="play" data-i="${i}" title="Assistir aqui">▶ Ver</button>
          <button class="btn tiny" data-act="reveal" data-i="${i}" title="Rolar a página até este vídeo e destacá-lo">Na página</button>
          ${it.kind !== 'mse' || true ? `<button class="btn tiny" data-act="cdn" data-i="${i}">CDN</button>` : ''}
          <button class="btn tiny" disabled title="Em breve: conexão com o Google Drive">Drive</button>
          ${settings.offerAudio ? `<button class="btn tiny" data-act="audio" data-i="${i}" title="Baixar só o áudio (M4A)">Áudio</button>` : ''}
          ${it.url ? `<button class="btn tiny" data-act="copy" data-i="${i}" aria-label="Copiar link" title="Copiar link">${icon.copy}</button>` : ''}
        </div>
      </div>
      <div class="player" data-player="${i}" hidden></div>
    </div>`;
  }).join('');

  $$('[data-sel]').forEach((cb) => (cb.onchange = () => {
    const k = keyOf(list[cb.dataset.sel]);
    cb.checked ? selected.add(k) : selected.delete(k);
    cb.closest('.item').classList.toggle('sel', cb.checked);
    updateFooter(list);
  }));
  $$('[data-act]').forEach((b) => (b.onclick = () => act(b.dataset.act, list[b.dataset.i], b)));

  // Miniaturas e qualidades carregam só quando aparecem na tela.
  thumbObserver?.disconnect();
  thumbObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbObserver.unobserve(e.target);
      const i = Number(e.target.dataset.thumb);
      enrich(list[i], e.target, $(`[data-q="${i}"]`));
    }
  }, { root: $('#list') });
  $$('[data-thumb]').forEach((t) => thumbObserver.observe(t));
  updateFooter(list);
}

const fmtDur = (s) => (s && isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
const qLabel = (h) => (h ? (h >= 2160 ? '4K' : h + 'p') : '');

async function enrich(it, thumbEl, qEl) {
  const dur = $('.dur', thumbEl);
  const setDur = (s) => { const t = fmtDur(s); if (t) { dur.textContent = t; dur.hidden = false; } };
  if (it.kind === 'video' && it.url) {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'metadata';
    v.src = it.url + '#t=0.5';
    v.onloadedmetadata = () => {
      setDur(v.duration);
      if (qEl && v.videoHeight) qEl.textContent = qLabel(Math.min(v.videoHeight, v.videoWidth) >= 2160 ? 2160 : v.videoHeight);
    };
    v.onloadeddata = () => { thumbEl.firstChild?.remove?.(); thumbEl.prepend(v); };
    return;
  }
  if (it.kind === 'hls' || it.kind === 'dash') {
    try {
      const info = streamInfo.get(it.url) || (await (it.kind === 'hls' ? hlsInfo(it.url) : dashInfo(it.url)));
      streamInfo.set(it.url, info);
      setDur(info.duration);
      if (info.encrypted) { qEl.innerHTML = '<span style="color:var(--err)">protegido</span>'; return; }
      if (info.variants.length > 1 && qEl) {
        qEl.innerHTML = `<select aria-label="Qualidade">${info.variants.map((v, k) => `<option value="${k}" ${k === (info.chosen ?? 0) ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select>`;
        $('select', qEl).onchange = (e) => (info.chosen = Number(e.target.value));
      } else if (qEl && info.variants[0]) qEl.textContent = info.variants[0].label;
    } catch {}
  }
}

const attr = (line, name) => {
  const m = line.match(new RegExp('(?:^|[:,])' + name + '=("([^"]*)"|[^,]*)'));
  return m ? (m[2] ?? m[1]) : null;
};
async function hlsInfo(url) {
  const text = await (await fetch(url, { credentials: 'include' })).text();
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const variants = [];
  lines.forEach((l, i) => {
    if (!l.startsWith('#EXT-X-STREAM-INF')) return;
    const uri = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
    const res = attr(l, 'RESOLUTION');
    const h = res ? Number(res.split('x')[1]) : 0;
    const bw = Number(attr(l, 'BANDWIDTH') || 0);
    if (uri) variants.push({ url: new URL(uri, url).href, height: h, bw, label: h ? qLabel(h) : Math.round(bw / 1000) + ' kbps' });
  });
  variants.sort((a, b) => b.height - a.height || b.bw - a.bw);
  let duration = 0, encrypted = /#EXT-X-KEY:.*METHOD=(?!NONE)/.test(text);
  try {
    const media = variants.length ? await (await fetch(variants[0].url, { credentials: 'include' })).text() : text;
    duration = [...media.matchAll(/#EXTINF:([\d.]+)/g)].reduce((s, m) => s + Number(m[1]), 0);
    encrypted = encrypted || /#EXT-X-KEY:.*METHOD=(?!NONE)/.test(media);
  } catch {}
  return { variants, duration, encrypted, chosen: 0 };
}
async function dashInfo(url) {
  const text = await (await fetch(url, { credentials: 'include' })).text();
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const reps = [...doc.getElementsByTagNameNS('*', 'Representation')]
    .map((r) => ({ height: Number(r.getAttribute('height') || r.parentElement.getAttribute('height') || 0), bw: Number(r.getAttribute('bandwidth') || 0) }))
    .filter((r) => r.height);
  const seen = new Set();
  const variants = reps.sort((a, b) => b.height - a.height).filter((r) => !seen.has(r.height) && seen.add(r.height)).map((r) => ({ ...r, label: qLabel(r.height) }));
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/.exec(doc.documentElement.getAttribute('mediaPresentationDuration') || '');
  const duration = m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0;
  return { variants, duration, encrypted: doc.getElementsByTagNameNS('*', 'ContentProtection').length > 0, chosen: 0 };
}

function payload(it) {
  const p = { url: it.url, kind: it.kind, size: it.size || 0, contentType: it.contentType || '', title: it.title || tab.title, pageUrl: it.pageUrl || tab.url, tabId: it.tabId ?? tab.id, frameId: it.frameId ?? 0, msId: it.msId || '', code: it.code || '' };
  const info = streamInfo.get(it.url);
  if (info?.variants?.length) {
    const v = info.variants[info.chosen ?? 0];
    if (it.kind === 'hls') p.variantUrl = v.url;
    if (it.kind === 'dash') p.quality = String(v.height);
    p.qualityLabel = v.label;
  }
  return p;
}

async function enqueue(list, opts = {}) {
  if (!list.length) return toast('Nada selecionado.', true);
  if ((opts.toCdn || opts.cdnOnly) && !settings.cdnPassword) {
    toast('Configure a senha do CDN nos Ajustes.', true);
    setTimeout(() => chrome.runtime.openOptionsPage(), 900);
    return;
  }
  const r = await send({ type: 'enqueue', items: list.map(payload), opts });
  if (r?.error) return toast(r.error, true);
  if (r.added) toast(`${r.added} na fila` + (r.skipped ? ` · ${r.skipped} já baixado(s) pulado(s)` : ''));
  else toast(r.skipped ? 'Já baixado ou já na fila. Veja o Histórico.' : 'Nada adicionado.', !r.skipped);
}

async function act(action, it, btn) {
  if (action === 'play') return togglePlayer(it, btn.closest('.item').querySelector('.player'));
  if (action === 'reveal') return revealInPage(it);
  if (action === 'copy') return copy(it.url);
  if (action === 'dl') await enqueue([it], { force: true });
  if (action === 'cdn') await enqueue([it], { cdnOnly: true, force: true });
  if (action === 'audio') await enqueue([it], { audioOnly: true, force: true });
  btn.textContent = '✓';
}

function selectedItems() {
  const list = visibleItems();
  return selected.size ? list.filter((i) => selected.has(keyOf(i))) : list;
}
function updateFooter(list) {
  const n = selected.size;
  const sel = n ? list.filter((i) => selected.has(keyOf(i))) : [];
  const total = sel.reduce((s, i) => s + (i.size || i.bytes || 0), 0);
  $('#selAll').checked = n > 0 && n === list.length;
  $('#selAll').indeterminate = n > 0 && n < list.length;
  $('#selInfo').textContent = n ? `${n} de ${list.length} selecionados` : 'Selecionar todos';
  $('#footInfo').textContent = n ? `${n} selecionado${n > 1 ? 's' : ''}${total ? ' · ' + mb(total) : ''}` : list.length ? `${list.length} na lista` : '';
  $('#dlSel').textContent = n ? `Baixar ${n}` : `Baixar todos${list.length ? ' (' + list.length + ')' : ''}`;
  $('#dlSel').disabled = !list.length;
  $('#cdnSel').disabled = !list.length;
  $('#exportLinks').disabled = !list.length;
}
$('#selAll').onchange = (e) => {
  const list = visibleItems();
  selected.clear();
  if (e.target.checked) list.forEach((i) => selected.add(keyOf(i)));
  renderList();
};
$('#dlSel').onclick = () => enqueue(selectedItems());
$('#cdnSel').onclick = () => enqueue(selectedItems(), { cdnOnly: true });
$('#exportLinks').onclick = () => {
  const links = selectedItems().filter((i) => i.url).map((i) => i.url);
  const blob = new Blob([links.join('\n') + '\n'], { type: 'text/plain' });
  chrome.downloads.download({ url: URL.createObjectURL(blob), filename: `links-videos-${siteOf(tab.url)}.txt`, conflictAction: 'uniquify' });
  copy(links.join('\n'), `${links.length} links copiados e salvos em .txt`);
};

/* ---------------- Fila ---------------- */

const ORDER = { running: 0, paused: 1, queued: 2, error: 3, done: 4, canceled: 5 };
const STATUS = {
  running: { dot: 'var(--accent)', text: (j) => Math.round((j.progress || 0) * 100) + '%', acts: [['pause', 'Pausar'], ['cancel', 'Cancelar']] },
  paused: { dot: 'var(--muted)', text: () => 'pausado', acts: [['resume', 'Retomar'], ['cancel', 'Cancelar']] },
  queued: { dot: 'var(--muted)', text: () => 'na fila', acts: [['pause', 'Pausar'], ['remove', 'Remover']] },
  error: { dot: 'var(--err)', text: () => 'erro', acts: [['retry', 'Tentar de novo'], ['remove', 'Remover']] },
  done: { dot: 'var(--ok)', text: () => '✓ concluído', acts: [['open', 'Abrir'], ['remove', 'Remover']] },
  canceled: { dot: 'var(--muted)', text: () => 'cancelado', acts: [['retry', 'Refazer'], ['remove', 'Remover']] },
};
let jobs = [];
async function loadJobs() {
  jobs = (await chrome.storage.local.get('jobs')).jobs || [];
  const active = jobs.filter((j) => ['running', 'queued', 'paused'].includes(j.status)).length;
  $('#cFila').hidden = !active;
  $('#cFila').textContent = active;
}
function renderJobs() {
  const live = jobs.filter((j) => j.status !== 'canceled');
  const done = live.filter((j) => j.status === 'done').length;
  const total = live.length;
  $('#qSummary').textContent = total ? `${done} de ${total} concluídos` : 'Fila vazia';
  const bytesTotal = live.reduce((s, j) => s + (j.size || j.finalSize || 0), 0);
  const bytesDone = live.reduce((s, j) => s + (j.status === 'done' ? j.finalSize || j.size || 0 : (j.size || 0) * (j.progress || 0)), 0);
  $('#qBytes').textContent = bytesTotal ? `${mb(bytesDone)} de ${mb(bytesTotal)}` : '';
  const prog = total ? live.reduce((s, j) => s + (j.status === 'done' ? 1 : j.progress || 0), 0) / total : 0;
  $('#qBar').style.width = prog * 100 + '%';
  const anyActive = jobs.some((j) => ['running', 'queued'].includes(j.status));
  $('#pauseAll').textContent = anyActive ? 'Pausar tudo' : 'Retomar tudo';
  $('#pauseAll').disabled = !jobs.some((j) => ['running', 'queued', 'paused'].includes(j.status));
  if (!jobs.length) {
    $('#jobs').innerHTML = '<div class="empty">Nenhum download ainda.<br>Escolha vídeos na aba Vídeos ou cole links no Lote.</div>';
    return;
  }
  const sorted = [...jobs].sort((a, b) => ORDER[a.status] - ORDER[b.status] || (b.createdAt || 0) - (a.createdAt || 0));
  $('#jobs').innerHTML = sorted.map((j) => {
    const st = STATUS[j.status] || STATUS.queued;
    const label = (j.name || '').split('/').pop() + (j.qualityLabel ? ` (${j.qualityLabel})` : '');
    const flags = [j.cdnOnly ? 'só CDN' : j.toCdn ? '+ CDN' : '', j.audioOnly ? 'só áudio' : '', j.kind !== 'video' ? j.kind.toUpperCase() : ''].filter(Boolean).join(' · ');
    return `<div class="job">
      <div class="row"><span class="dot" style="background:${st.dot}"></span>
        <span class="name grow" title="${esc(j.url)}">${esc(label)}</span>
        <span class="small-t" style="color:${st.dot}">${st.text(j)}</span>
        ${st.acts.map(([a, l]) => `<button class="btn tiny" data-job="${j.id}" data-a="${a}">${l}</button>`).join('')}</div>
      <div class="progress thin"><i style="width:${(j.status === 'done' ? 1 : j.progress || 0) * 100}%;background:${st.dot}"></i></div>
      <div class="detail">${esc(j.detail || '')}${flags ? ' · ' + esc(flags) : ''}${j.cdnUrl ? ` · <a href="#" data-cdn="${esc(j.cdnUrl)}" style="color:#8fb0ff">copiar link do CDN</a>` : ''}</div>
    </div>`;
  }).join('');
  $$('[data-job]').forEach((b) => (b.onclick = () => send({ type: 'job-action', id: b.dataset.job, action: b.dataset.a })));
  $$('[data-cdn]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); copy(a.dataset.cdn, 'Link do CDN copiado!'); }));
}
$('#pauseAll').onclick = () => send({ type: 'jobs-action', action: $('#pauseAll').textContent.startsWith('Pausar') ? 'pauseAll' : 'resumeAll' });
$('#clearDone').onclick = () => send({ type: 'jobs-action', action: 'clearDone' });
$('#concurrency').onchange = async (e) => { settings = await saveSettings({ concurrency: Number(e.target.value) }); };

/* ---------------- Lote ---------------- */

let checked = [];
let checkTimer;
$('#links').oninput = () => { clearTimeout(checkTimer); checkTimer = setTimeout(verifyLinks, 500); };
$('#pasteLinks').onclick = async () => {
  try {
    $('#links').value = (await navigator.clipboard.readText()).trim();
    verifyLinks();
  } catch {
    toast('Clique na caixa e use Ctrl+V.', true);
    $('#links').focus();
  }
};
$('#openTxt').onclick = () => $('#txtFile').click();
$('#txtFile').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  $('#links').value = (await f.text()).trim();
  verifyLinks();
};

async function probe(url) {
  const igCode = globalThis.BvIg.codeFromUrl(url);
  if (igCode) return { kind: 'instagram', ok: true, code: igCode };
  if (globalThis.BvIg.isFragment(url)) return { ok: false, why: 'trecho do player do Instagram: cole o link do reel' };
  const k = classify(url);
  if (k) return { kind: k, ok: true };
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-0' }, credentials: 'include' });
    const ct = r.headers.get('content-type') || '';
    const kind = classify(url, ct);
    const size = Number((r.headers.get('content-range') || '').split('/')[1]) || Number(r.headers.get('content-length')) || 0;
    r.body?.cancel();
    return kind ? { kind, ok: true, size, contentType: ct } : { ok: false, why: r.ok ? 'não é vídeo' : 'erro ' + r.status };
  } catch {
    return { ok: false, why: 'não abriu' };
  }
}
async function verifyLinks() {
  const urls = [...new Set($('#links').value.split(/\s+/).map((s) => s.trim()).filter((s) => /^https?:\/\//i.test(s)))].slice(0, 500);
  if (!urls.length) {
    checked = [];
    $('#checks').innerHTML = '<div class="empty small-t">Os links aparecem aqui depois de colados.</div>';
    updateLote();
    return;
  }
  checked = urls.map((url) => ({ url, state: 'checking' }));
  renderChecks();
  let next = 0;
  const worker = async () => {
    while (next < checked.length) {
      const c = checked[next++];
      Object.assign(c, await probe(c.url), { state: 'done' });
      renderChecks();
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}
function renderChecks() {
  $('#checks').innerHTML = checked.map((c) => {
    const st = c.state === 'checking' ? '<span class="muted">verificando…</span>'
      : c.ok ? `<span class="done-t">✓ ${esc(c.kind === 'video' ? extFromUrl(c.url, c.contentType).toUpperCase() : c.kind.toUpperCase())}${c.size ? ' · ' + mb(c.size) : ''}</span>`
      : `<span style="color:var(--err)">✕ ${esc(c.why)}</span>`;
    return `<div class="check"><span class="u" title="${esc(c.url)}">${esc(c.url)}</span>${st}</div>`;
  }).join('');
  updateLote();
}
function updateLote() {
  const ok = checked.filter((c) => c.ok);
  const pending = checked.some((c) => c.state === 'checking');
  $('#loteInfo').textContent = checked.length ? `${ok.length} válido${ok.length !== 1 ? 's' : ''} de ${checked.length}${pending ? '…' : ''}` : '';
  $('#loteAdd').disabled = !ok.length;
  $('#loteAdd').textContent = ok.length ? `Adicionar ${ok.length} à fila` : 'Adicionar à fila';
}
$('#loteAdd').onclick = async () => {
  const ok = checked.filter((c) => c.ok);
  const toCdn = $('#loteCdn').checked;
  if (toCdn && !settings.cdnPassword) return toast('Configure a senha do CDN nos Ajustes.', true);
  const list = ok.map((c) => ({ url: c.url, kind: c.kind, size: c.size || 0, contentType: c.contentType || '', title: fileLabel(c.url).replace(/\.[a-z0-9]+$/i, ''), pageUrl: c.url, code: c.code || '', quality: $('#loteBest').checked ? 'best' : '' }));
  const r = await send({ type: 'enqueue', items: list, opts: { toCdn } });
  toast(`${r.added} na fila` + (r.skipped ? ` · ${r.skipped} pulado(s)` : ''));
  if (r.added) showTab('fila');
};

/* ---------------- Histórico ---------------- */

let history = [];
async function loadHistory() {
  history = (await chrome.storage.local.get('history')).history || [];
  doneKeys = new Set(history.map((h) => h.key));
}
function renderHistory() {
  const q = $('#hSearch').value.trim().toLowerCase();
  const list = history.filter((h) => !q || `${h.name} ${h.site} ${h.title || ''}`.toLowerCase().includes(q));
  const total = history.reduce((s, h) => s + (h.size || 0), 0);
  $('#hInfo').textContent = history.length ? `${history.length} vídeos · ${mb(total)}` : '';
  $('#hClear').disabled = !history.length;
  if (!list.length) {
    $('#hist').innerHTML = `<div class="empty">${history.length ? 'Nada encontrado.' : 'Os vídeos que você baixar aparecem aqui.'}</div>`;
    return;
  }
  const dayName = (t) => {
    const d = new Date(t), today = new Date();
    const diff = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 86400000);
    return diff === 0 ? 'Hoje' : diff === 1 ? 'Ontem' : d.toLocaleDateString('pt-BR');
  };
  let html = '', last = '';
  list.slice(0, 300).forEach((h, i) => {
    const day = dayName(h.date);
    if (day !== last) { html += `<div class="day">${day}</div>`; last = day; }
    const time = new Date(h.date).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    html += `<div class="hrow">
      <div class="grow"><div class="name" title="${esc(h.name)}">${esc(h.name.split('/').pop())}</div>
      <div class="detail">${esc(h.site)} · ${[mb(h.size), h.media ? `${String(h.media.duration.toFixed(1)).replace('.', ',')} s · ${h.media.width}x${h.media.height} · tem áudio: ${h.media.audio ? 'sim' : 'não'}` : '', time].filter(Boolean).join(' · ')}</div></div>
      ${h.cdnUrl ? `<button class="badge" data-hcdn="${i}" title="Copiar link do CDN">NO CDN</button>` : ''}
      ${h.downloadId ? `<button class="icon" data-hopen="${i}" aria-label="Mostrar na pasta" title="Mostrar na pasta">${icon.folder}</button>` : ''}
      ${h.url ? `<button class="icon" data-hcopy="${i}" aria-label="Copiar link de origem" title="Copiar link de origem">${icon.copy}</button>` : ''}
    </div>`;
  });
  $('#hist').innerHTML = html;
  $$('[data-hcdn]').forEach((b) => (b.onclick = () => copy(list[b.dataset.hcdn].cdnUrl, 'Link do CDN copiado!')));
  $$('[data-hopen]').forEach((b) => (b.onclick = () => chrome.downloads.show(list[b.dataset.hopen].downloadId)));
  $$('[data-hcopy]').forEach((b) => (b.onclick = () => copy(list[b.dataset.hcopy].url)));
}
$('#hSearch').oninput = renderHistory;
$('#hCsv').onclick = () => {
  const rows = [['data', 'nome', 'site', 'tamanho_bytes', 'link_origem', 'pagina', 'link_cdn']].concat(
    history.map((h) => [new Date(h.date).toISOString(), h.name, h.site, h.size || 0, h.url, h.pageUrl, h.cdnUrl || ''])
  );
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob(['﻿' + csv], { type: 'text/csv' });
  chrome.downloads.download({ url: URL.createObjectURL(blob), filename: 'historico-baixador-de-videos.csv', conflictAction: 'uniquify' });
};
$('#hClear').onclick = async () => {
  if (!confirm('Apagar todo o histórico? Os arquivos baixados continuam no computador.')) return;
  await chrome.storage.local.set({ history: [] });
};

/* ---------------- Início ---------------- */

chrome.storage.onChanged.addListener(async (ch, area) => {
  if (area !== 'local') return;
  if (ch.jobs) { await loadJobs(); if (!$('#tab-fila').hidden) renderJobs(); }
  if (ch.history) { await loadHistory(); if (!$('#tab-hist').hidden) renderHistory(); renderList(); }
  if (ch.settings) settings = await getSettings();
});

(async () => {
  settings = await getSettings();
  const forced = Number(new URLSearchParams(location.search).get('tab'));
  tab = forced ? await chrome.tabs.get(forced) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  $('#hideSmall').classList.toggle('on', settings.hideSmall);
  $('#concurrency').value = String(settings.concurrency);
  $('#sort').value = localStorage.getItem('sort') || 'size';
  const tabs = await chrome.tabs.query({});
  $('#cTabs').textContent = `(${tabs.length})`;
  await Promise.all([loadHistory(), loadJobs()]);
  await loadItems(true);
  const last = localStorage.getItem('lastTab');
  if (last && last !== 'videos') showTab(last);
  setInterval(loadItems, 2000);
})();


/* ---------- Player na lista: assistir antes de baixar ---------- */
// MP4/WebM tocam direto; HLS com hls.js e DASH com dash.js (ambos dentro do pacote, carregados só quando usados).
let player = null, pendingRender = false;
function closePlayer() {
  if (!player) return;
  try { player.destroy(); } catch {}
  player.box.innerHTML = '';
  player.box.hidden = true;
  const it0 = player.box.closest('.item');
  it0?.classList.remove('playing');
  it0?.querySelectorAll('button[data-act="play"]').forEach((b) => (b.textContent = '▶ Ver'));
  player = null;
  if (pendingRender) { pendingRender = false; setTimeout(() => loadItems(true), 0); }
}
async function togglePlayer(it, box) {
  if (!box) return;
  if (player?.box === box) return closePlayer();
  closePlayer();
  box.hidden = false;
  box.closest('.item').classList.add('playing');
  box.closest('.item').querySelectorAll('button[data-act="play"]').forEach((b) => (b.textContent = '✕ Fechar'));
  box.innerHTML = '<video controls autoplay playsinline></video><div class="pmsg"></div>';
  const v = box.querySelector('video'), msg = box.querySelector('.pmsg');
  const me = { box, destroy: () => { v.pause(); v.removeAttribute('src'); v.load(); } };
  player = me;
  const fail = (text) => {
    if (player !== me) return;
    v.hidden = true;
    msg.innerHTML = `${esc(text)} <button class="btn tiny" data-reveal>Ver na página</button>`;
    msg.querySelector('[data-reveal]').onclick = () => revealInPage(it);
  };
  v.addEventListener('error', () => fail('Este site não deixa tocar o vídeo fora da página.'));
  try {
    if (it.kind === 'mse') return fail('Vídeo capturado do player: ele só toca na página.');
    if (it.kind === 'instagram') return fail('Post do Instagram: ele toca na página. Baixe para assistir aqui.');
    if (streamInfo.get(it.url)?.encrypted) return fail('Vídeo protegido: não dá para tocar nem baixar.');
    if (it.kind === 'hls') {
      const { default: Hls } = await import('./vendor/hls.light.min.mjs');
      if (player !== me) return;
      if (!Hls.isSupported()) { v.src = it.url; return; }
      const h = new Hls({ maxBufferLength: 15, xhrSetup: (x) => { x.withCredentials = true; } });
      h.on(Hls.Events.ERROR, (_e, d) => { if (d.fatal) fail('Não foi possível tocar este stream aqui.'); });
      h.loadSource(it.url);
      h.attachMedia(v);
      me.destroy = () => h.destroy();
      return;
    }
    if (it.kind === 'dash') {
      const m = await import('./vendor/dash.mediaplayer.min.js');
      if (player !== me) return;
      const p = (m.MediaPlayer || m.default?.MediaPlayer)().create();
      p.initialize(v, it.url, true);
      p.on('error', () => fail('Não foi possível tocar este stream aqui.'));
      me.destroy = () => p.reset();
      return;
    }
    v.src = it.url;
  } catch { fail('Não foi possível tocar aqui.'); }
}

// Rola a página até o vídeo e destaca (funciona também quando o site não deixa tocar fora)
async function revealInPage(it) {
  const tabId = it.tabId ?? tab.id;
  try {
    const r = await chrome.tabs.sendMessage(tabId, { type: 'reveal', url: it.url || '', kind: it.kind });
    await chrome.tabs.update(tabId, { active: true });
    if (!r?.found) toast('Não achei esse vídeo visível na página', true);
  } catch { toast('Recarregue a página e tente de novo', true); }
}
