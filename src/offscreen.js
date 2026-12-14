// Documento offscreen: junta transmissões (HLS/DASH), converte com ffmpeg.wasm,
// recupera capturas de player (MSE) e envia vídeos ao CDN.
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { upload } from '@vercel/blob/client';
import '../extension/lib/instagram.js';

const IG = globalThis.BvIg;

const ctl = new Map(); // id -> { paused, canceled, wake[] }
const send = (msg) => chrome.runtime.sendMessage({ target: 'bg-event', ...msg }).catch(() => {});

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg.target !== 'offscreen') return;
  const c = ctl.get(msg.id);
  switch (msg.type) {
    case 'process':
      run(msg.job, msg.settings);
      reply(true);
      break;
    case 'pause':
      if (c) c.paused = true;
      reply(true);
      break;
    case 'resume':
      if (c) { c.paused = false; c.wake.splice(0).forEach((f) => f()); }
      reply(true);
      break;
    case 'cancel':
      if (c) { c.canceled = true; c.paused = false; c.wake.splice(0).forEach((f) => f()); }
      reply(true);
      break;
    case 'revoke':
      if (msg.url) setTimeout(() => URL.revokeObjectURL(msg.url), 5000);
      reply(true);
      break;
    case 'copy':
      copy(msg.text);
      reply(true);
      break;
    case 'ig-resolve':
      // Sem aba do Instagram aberta: tenta com os cookies do navegador.
      IG.resolve(msg.code).then((data) => reply({ ok: true, data }), (e) => reply({ ok: false, error: e.message }));
      return true;
  }
  return false;
});

function copy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

class Canceled extends Error {}
async function gate(c) {
  if (c.canceled) throw new Canceled('cancelado');
  while (c.paused) await new Promise((r) => c.wake.push(r));
  if (c.canceled) throw new Canceled('cancelado');
}

async function run(job, settings) {
  const c = { paused: false, canceled: false, wake: [] };
  ctl.set(job.id, c);
  const uploadOnly = !!job.uploadOnly;
  const progress = (p, detail) => send({ type: 'job-progress', id: job.id, progress: Math.max(0, Math.min(1, p)), detail, uploadOnly });
  try {
    if (uploadOnly) {
      // Vídeo direto: baixa os bytes e envia ao CDN (o download do Chrome corre em paralelo).
      progress(0, 'Lendo o vídeo para o CDN…');
      const blob = await fetchBlob(job.url, c, (p) => progress(p * 0.5, `Lendo para o CDN ${Math.round(p * 100)}%`));
      const cdnUrl = await toCdn(blob, extOf(job.url, blob.type), job, settings, c, (p) => progress(0.5 + p * 0.5, `Enviando ao CDN ${Math.round(p * 100)}%`));
      send({ type: 'job-result', id: job.id, cdnUrl, uploadOnly: true });
      return;
    }

    let out; // { blob, ext, note, extras: [{blob, ext, suffix}] }
    if (job.kind === 'hls') out = await doHls(job, settings, c, progress);
    else if (job.kind === 'dash') out = await doDash(job, settings, c, progress);
    else if (job.kind === 'mse') out = await doMse(job, settings, c, progress);
    else if (job.kind === 'instagram') out = await doInstagram(job, settings, c, progress);
    else {
      // Vídeo direto pedindo só o áudio.
      const blob = await fetchBlob(job.url, c, (p) => progress(p * 0.7, `Baixando ${Math.round(p * 100)}%`));
      out = { blob, ext: extOf(job.url, blob.type) };
    }

    if (job.audioOnly) {
      progress(0.9, 'Extraindo o áudio…');
      const a = await ffAudio(out.blob, out.ext);
      if (!a) throw new Error('não consegui extrair o áudio deste vídeo');
      out = { blob: a, ext: 'm4a' };
    }

    let cdnUrl = '';
    if (job.toCdn || job.cdnOnly) {
      if (job.audioOnly) throw new Error('o CDN aceita só vídeos, não áudio');
      cdnUrl = await toCdn(out.blob, out.ext, job, settings, c, (p) => progress(0.9 + p * 0.1, `Enviando ao CDN ${Math.round(p * 100)}%`));
    }
    const result = { type: 'job-result', id: job.id, note: out.note || '', cdnUrl, media: out.media || null };
    if (!job.cdnOnly) {
      result.blobUrl = URL.createObjectURL(out.blob);
      result.ext = out.ext;
      result.size = out.blob.size;
      result.extras = (out.extras || []).map((e) => ({ blobUrl: URL.createObjectURL(e.blob), ext: e.ext, suffix: e.suffix }));
    }
    send(result);
  } catch (e) {
    if (e instanceof Canceled) return;
    send({ type: 'job-error', id: job.id, error: e.message || String(e), uploadOnly });
  } finally {
    ctl.delete(job.id);
  }
}

/* ---------------- Rede ---------------- */

async function fetchBytes(url, c, range) {
  for (let i = 1; ; i++) {
    await gate(c);
    try {
      const headers = range ? { Range: `bytes=${range[0]}-${range[1]}` } : {};
      const r = await fetch(url, { credentials: 'include', headers });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) {
      if (e instanceof Canceled) throw e;
      if (i >= 4) throw new Error(`falha ao baixar um pedaço (${e.message})`);
      await new Promise((res) => setTimeout(res, 700 * i));
    }
  }
}

async function fetchText(url) {
  const r = await fetch(url, { credentials: 'include' });
  if (!r.ok) throw new Error(`não consegui ler a lista do vídeo (HTTP ${r.status})`);
  return r.text();
}

async function fetchBlob(url, c, onProgress) {
  await gate(c);
  const r = await fetch(url, { credentials: 'include' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const total = Number(r.headers.get('content-length')) || 0;
  const reader = r.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    await gate(c);
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (total) onProgress(got / total);
  }
  return new Blob(parts, { type: r.headers.get('content-type') || '' });
}

// Baixa uma lista de pedaços com 6 conexões, mantendo a ordem.
async function fetchSegments(segs, c, onProgress) {
  const parts = new Array(segs.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < segs.length) {
      const i = next++;
      parts[i] = await fetchBytes(segs[i].url, c, segs[i].range);
      done++;
      onProgress(done, segs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, segs.length) }, worker));
  return parts;
}

const abs = (u, base) => new URL(u, base).href;
const attr = (line, name) => {
  const m = line.match(new RegExp('(?:^|[:,])' + name + '=("([^"]*)"|[^,]*)'));
  return m ? (m[2] ?? m[1]) : null;
};
function extOf(url, type = '') {
  const m = String(url).split(/[?#]/)[0].match(/\.(mp4|webm|mov|m4v|mkv|ogv)$/i);
  if (m) return m[1].toLowerCase();
  if (type.includes('webm')) return 'webm';
  if (type.includes('quicktime')) return 'mov';
  return 'mp4';
}

function pickByQuality(list, pref) {
  // list: [{ height, bw, ... }]
  const sorted = [...list].sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bw || 0) - (a.bw || 0));
  if (!sorted.length) return null;
  if (pref === 'worst') return sorted[sorted.length - 1];
  const h = Number(pref);
  if (!h) return sorted[0];
  return sorted.find((v) => (v.height || 0) <= h) || sorted[sorted.length - 1];
}

/* ---------------- HLS ---------------- */

function parseMediaPlaylist(text, base) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = { segs: [], init: null, encrypted: false, live: !text.includes('#EXT-X-ENDLIST'), duration: 0 };
  let pendingRange = null, offset = 0, lastUrl = null;
  for (const l of lines) {
    if (l.startsWith('#EXT-X-KEY') || l.startsWith('#EXT-X-SESSION-KEY')) {
      const method = (attr(l, 'METHOD') || '').toUpperCase();
      if (method && method !== 'NONE') out.encrypted = true;
    } else if (l.startsWith('#EXT-X-MAP')) {
      const uri = abs(attr(l, 'URI'), base);
      const br = attr(l, 'BYTERANGE');
      let range = null;
      if (br) { const [len, start] = br.split('@').map(Number); range = [start || 0, (start || 0) + len - 1]; }
      out.init = { url: uri, range };
    } else if (l.startsWith('#EXTINF')) {
      out.duration += parseFloat(l.slice(8)) || 0;
    } else if (l.startsWith('#EXT-X-BYTERANGE')) {
      const [len, start] = l.slice(17).split('@').map(Number);
      pendingRange = [len, start];
    } else if (!l.startsWith('#')) {
      const url = abs(l, base);
      let range = null;
      if (pendingRange) {
        const [len, start] = pendingRange;
        const s = Number.isFinite(start) ? start : url === lastUrl ? offset : 0;
        range = [s, s + len - 1];
        offset = s + len;
        pendingRange = null;
      }
      lastUrl = url;
      out.segs.push({ url, range });
    }
  }
  return out;
}

async function doHls(job, settings, c, progress) {
  progress(0, 'Lendo a lista de qualidades…');
  let mediaUrl = job.variantUrl || job.url;
  let audioUrl = null;
  const text = await fetchText(job.url);
  if (text.includes('#EXT-X-STREAM-INF') && !job.variantUrl) {
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    const variants = [];
    lines.forEach((l, i) => {
      if (!l.startsWith('#EXT-X-STREAM-INF')) return;
      const uri = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
      const res = attr(l, 'RESOLUTION');
      if (uri) variants.push({ url: abs(uri, job.url), bw: Number(attr(l, 'BANDWIDTH') || 0), height: res ? Number(res.split('x')[1]) : 0, audio: attr(l, 'AUDIO') });
    });
    const best = pickByQuality(variants, job.quality || settings.hlsQuality);
    if (!best) throw new Error('não encontrei as qualidades disponíveis');
    mediaUrl = best.url;
    if (best.audio) {
      const a = lines.find((l) => l.startsWith('#EXT-X-MEDIA') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'GROUP-ID') === best.audio && attr(l, 'URI') && (attr(l, 'DEFAULT') || '').toUpperCase() === 'YES')
        || lines.find((l) => l.startsWith('#EXT-X-MEDIA') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'GROUP-ID') === best.audio && attr(l, 'URI'));
      if (a) audioUrl = abs(attr(a, 'URI'), job.url);
    }
  } else if (job.variantUrl && text.includes('#EXT-X-STREAM-INF')) {
    // Qualidade escolhida no popup: procura o áudio do grupo dela.
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    const idx = lines.findIndex((l, i) => !l.startsWith('#') && l && abs(l, job.url) === job.variantUrl && lines[i - 1]?.startsWith('#EXT-X-STREAM-INF'));
    const group = idx > 0 ? attr(lines[idx - 1], 'AUDIO') : null;
    const a = group && lines.find((l) => l.startsWith('#EXT-X-MEDIA') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'GROUP-ID') === group && attr(l, 'URI'));
    if (a) audioUrl = abs(attr(a, 'URI'), job.url);
  }

  const grab = async (url, label, from, span) => {
    const m = parseMediaPlaylist(url === job.url ? text : await fetchText(url), url);
    if (m.encrypted) throw new Error('este vídeo é protegido (criptografado/DRM) e não pode ser baixado');
    if (!m.segs.length) throw new Error('a lista não tem pedaços de vídeo');
    const parts = await fetchSegments(m.segs, c, (d, t) => progress(from + (d / t) * span, `${label}: pedaço ${d} de ${t}`));
    if (m.init) parts.unshift(await fetchBytes(m.init.url, c, m.init.range));
    return { blob: new Blob(parts), ext: m.init ? 'mp4' : 'ts', live: m.live };
  };

  const video = await grab(mediaUrl, 'Vídeo', 0, audioUrl ? 0.65 : 0.8);
  const audio = audioUrl ? await grab(audioUrl, 'Áudio', 0.65, 0.15) : null;
  const note = video.live ? 'transmissão ao vivo: salvo o trecho disponível' : '';

  if (settings.toMp4 || audio) {
    progress(0.82, 'Convertendo para MP4…');
    const mp4 = await ffMerge(video, audio, (p) => progress(0.82 + p * 0.08, `Convertendo para MP4 ${Math.round(p * 100)}%`));
    if (mp4) return { blob: mp4, ext: 'mp4', note };
  }
  // Sem conversão (ou ela falhou): entrega os arquivos como vieram.
  return {
    blob: video.blob, ext: video.ext, note: [note, audio ? 'áudio salvo em arquivo separado' : ''].filter(Boolean).join(' · '),
    extras: audio ? [{ blob: audio.blob, ext: audio.ext === 'mp4' ? 'm4a' : 'ts', suffix: ' (audio)' }] : [],
  };
}

/* ---------------- DASH ---------------- */

const kids = (el, name) => (el ? [...el.children].filter((c) => c.localName === name) : []);
const kid = (el, name) => kids(el, name)[0] || null;

function isoDur(s) {
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/.exec(s || '');
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

function fillTemplate(t, rep, number, time) {
  return t.replace(/\$(RepresentationID|Number|Time|Bandwidth)(%0(\d+)d)?\$|\$\$/g, (all, name, _f, width) => {
    if (all === '$$') return '$';
    const v = { RepresentationID: rep.id, Number: number, Time: time, Bandwidth: rep.bw }[name];
    return width ? String(v).padStart(Number(width), '0') : String(v);
  });
}

function dashSegments(rep) {
  const { base, tpl, list, duration } = rep;
  if (tpl) {
    const timescale = Number(tpl.getAttribute('timescale') || 1);
    const start = Number(tpl.getAttribute('startNumber') || 1);
    const init = tpl.getAttribute('initialization');
    const media = tpl.getAttribute('media');
    const segs = [];
    const tl = kid(tpl, 'SegmentTimeline');
    if (tl) {
      let n = start, t = 0;
      for (const s of kids(tl, 'S')) {
        if (s.getAttribute('t') !== null) t = Number(s.getAttribute('t'));
        const d = Number(s.getAttribute('d'));
        let r = Number(s.getAttribute('r') || 0);
        if (r < 0) r = Math.max(0, Math.ceil((duration * timescale - t) / d) - 1);
        for (let k = 0; k <= r; k++) { segs.push({ url: abs(fillTemplate(media, rep, n++, t), base) }); t += d; }
      }
    } else {
      const d = Number(tpl.getAttribute('duration'));
      const count = Math.max(1, Math.ceil((duration * timescale) / d));
      for (let k = 0; k < count; k++) segs.push({ url: abs(fillTemplate(media, rep, start + k, k * d), base) });
    }
    return { init: init ? { url: abs(fillTemplate(init, rep, start, 0), base) } : null, segs };
  }
  if (list) {
    const ini = kid(list, 'Initialization');
    const range = (r) => (r ? r.split('-').map(Number) : null);
    return {
      init: ini ? { url: abs(ini.getAttribute('sourceURL') || base, base), range: range(ini.getAttribute('range')) } : null,
      segs: kids(list, 'SegmentURL').map((s) => ({ url: abs(s.getAttribute('media') || base, base), range: range(s.getAttribute('mediaRange')) })),
    };
  }
  return { init: null, segs: [{ url: base }] }; // arquivo único
}

function parseMpd(text, url) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const mpd = doc.documentElement;
  if (mpd.localName !== 'MPD') throw new Error('o arquivo DASH não pôde ser lido');
  if (doc.getElementsByTagNameNS('*', 'ContentProtection').length) throw new Error('este vídeo é protegido (DRM) e não pode ser baixado');
  const live = mpd.getAttribute('type') === 'dynamic';
  const period = kid(mpd, 'Period');
  const duration = isoDur(mpd.getAttribute('mediaPresentationDuration')) || isoDur(period?.getAttribute('duration'));
  const baseOf = (el, parent) => { const b = kid(el, 'BaseURL'); return b ? abs(b.textContent.trim(), parent) : parent; };
  const mpdBase = baseOf(mpd, url);
  const periodBase = baseOf(period, mpdBase);
  const reps = { video: [], audio: [] };
  for (const set of kids(period, 'AdaptationSet')) {
    const setBase = baseOf(set, periodBase);
    const setType = (set.getAttribute('contentType') || set.getAttribute('mimeType') || '').split('/')[0];
    for (const r of kids(set, 'Representation')) {
      const type = (r.getAttribute('mimeType') || '').split('/')[0] || setType;
      if (type !== 'video' && type !== 'audio') continue;
      reps[type].push({
        id: r.getAttribute('id'), bw: Number(r.getAttribute('bandwidth') || 0), height: Number(r.getAttribute('height') || set.getAttribute('height') || 0),
        mime: r.getAttribute('mimeType') || set.getAttribute('mimeType') || '', base: baseOf(r, setBase), duration,
        tpl: kid(r, 'SegmentTemplate') || kid(set, 'SegmentTemplate') || kid(period, 'SegmentTemplate'),
        list: kid(r, 'SegmentList') || kid(set, 'SegmentList'),
      });
    }
  }
  return { reps, live, duration };
}

async function doDash(job, settings, c, progress) {
  progress(0, 'Lendo o arquivo DASH…');
  const { reps, live } = parseMpd(await fetchText(job.url), job.url);
  const v = pickByQuality(reps.video, job.quality || settings.hlsQuality);
  const a = [...reps.audio].sort((x, y) => y.bw - x.bw)[0];
  if (!v && !a) throw new Error('não encontrei faixas de vídeo neste DASH');
  const grab = async (rep, label, from, span) => {
    const { init, segs } = dashSegments(rep);
    const parts = await fetchSegments(segs, c, (d, t) => progress(from + (d / t) * span, `${label}: pedaço ${d} de ${t}`));
    if (init) parts.unshift(await fetchBytes(init.url, c, init.range));
    return { blob: new Blob(parts), ext: rep.mime.includes('webm') ? 'webm' : 'mp4' };
  };
  const video = v ? await grab(v, 'Vídeo', 0, a ? 0.65 : 0.8) : null;
  const audio = a ? await grab(a, 'Áudio', video ? 0.65 : 0, video ? 0.15 : 0.8) : null;
  const note = live ? 'transmissão ao vivo: salvo o trecho disponível' : '';
  const main = video || audio;
  if (video && audio) {
    progress(0.82, 'Juntando vídeo e áudio…');
    const merged = await ffMerge(video, audio, (p) => progress(0.82 + p * 0.08, `Juntando ${Math.round(p * 100)}%`));
    if (merged) return { blob: merged, ext: video.ext === 'webm' && audio.ext === 'webm' ? 'webm' : 'mp4', note };
    return { blob: video.blob, ext: video.ext, note: 'áudio salvo em arquivo separado', extras: [{ blob: audio.blob, ext: audio.ext === 'webm' ? 'webm' : 'm4a', suffix: ' (audio)' }] };
  }
  return { blob: main.blob, ext: main.ext, note };
}

/* ---------------- Instagram ---------------- */

// Baixa o reel inteiro: 1) MP4 progressivo (imagem + som) na maior resolução;
// 2) se não houver ou não passar na conferência, o DASH do post: a melhor representação de vídeo
// e a de áudio, cada uma inteira, juntadas sem recodificar.
// Só devolve o arquivo se passar em verifyMedia (ffprobe abre, 1 vídeo + 1 áudio, duração do post).
async function doInstagram(job, settings, c, progress) {
  const ig = job.ig;
  if (!ig) throw new Error('faltaram os dados do post do Instagram');
  const expected = ig.duration || 0;
  const problems = [];

  for (const [i, p] of ig.progressive.slice(0, 2).entries()) {
    await gate(c);
    progress(0.02, `Baixando o MP4 ${p.width && p.height ? `${p.width}x${p.height}` : ''}…`);
    let blob;
    try {
      blob = await fetchBlob(p.url, c, (x) => progress(0.02 + x * 0.6, `Baixando o MP4 ${Math.round(x * 100)}%`));
    } catch (e) {
      if (e instanceof Canceled) throw e;
      problems.push(`MP4 ${i + 1}: ${e.message}`);
      continue;
    }
    progress(0.65, 'Conferindo o arquivo…');
    const check = await verifyMedia(blob, expected, ig.hasAudio);
    if (check.ok) return igResult(blob, check, 'MP4 do post');
    problems.push(`MP4 ${i + 1}: ${check.why}`);
    if (!check.media?.audio && ig.dash) break; // MP4 sem som: o DASH tem o áudio separado
  }

  if (ig.dash) {
    progress(0.05, 'Lendo o manifesto DASH do post…');
    const { reps, duration } = parseMpd(ig.dash, 'https://www.instagram.com/');
    const v = pickByQuality(reps.video, 'best');
    const a = [...reps.audio].sort((x, y) => y.bw - x.bw)[0];
    if (!v) throw new Error('o manifesto do post não tem vídeo');
    const whole = async (rep, label, from, span) => {
      // A representação é um arquivo único (SegmentBase): baixa inteiro, sem parâmetros de trecho.
      const url = IG.stripRange(rep.base);
      const blob = await fetchBlob(url, c, (x) => progress(from + x * span, `${label} ${Math.round(x * 100)}%`));
      return { blob, ext: rep.mime.includes('webm') ? 'webm' : 'mp4' };
    };
    const video = await whole(v, `Vídeo ${v.height ? v.height + 'p' : ''}`.trim(), 0.1, a ? 0.5 : 0.7);
    const audio = a ? await whole(a, 'Áudio', 0.6, 0.15) : null;
    let blob = video.blob;
    if (audio) {
      progress(0.78, 'Juntando vídeo e áudio (sem recodificar)…');
      blob = await ffMerge(video, audio, (x) => progress(0.78 + x * 0.1, `Juntando ${Math.round(x * 100)}%`));
      if (!blob) throw new Error('não consegui juntar o vídeo e o áudio do post');
    } else if (ig.hasAudio !== false) {
      problems.push('DASH sem faixa de áudio');
    }
    progress(0.9, 'Conferindo o arquivo…');
    const check = await verifyMedia(blob, expected || duration, ig.hasAudio);
    if (check.ok) return igResult(blob, check, 'DASH do post (vídeo + áudio)');
    problems.push(`DASH: ${check.why}`);
  }
  throw new Error('o vídeo do Instagram não passou na conferência: ' + (problems.join('; ') || 'o post não tem vídeo'));
}

function igResult(blob, check, via) {
  const m = check.media;
  const note = [`${m.duration.toFixed(1).replace('.', ',')} s`, `${m.width}x${m.height}`, `tem áudio: ${m.audio ? 'sim' : 'não'}`].join(' · ');
  return { blob: new Blob([blob], { type: 'video/mp4' }), ext: 'mp4', note, media: { ...m, via } };
}

// Confere o arquivo com o ffprobe (ffmpeg.wasm): abre sem erro, 1 faixa de vídeo e 1 de áudio,
// duração igual à do post (±0,5 s). hasAudio === false: o post não tem som (aceita só vídeo).
async function verifyMedia(blob, expected, hasAudio) {
  const p = await ffProbe(blob);
  if (!p) return { ok: false, why: 'o ffprobe não conseguiu abrir o arquivo' };
  const vids = p.streams.filter((s) => s.codec_type === 'video');
  const auds = p.streams.filter((s) => s.codec_type === 'audio');
  const duration = Number(p.format?.duration) || 0;
  const v = vids[0] || {};
  const media = { duration, width: Number(v.width) || 0, height: Number(v.height) || 0, audio: auds.length > 0, videoCodec: v.codec_name || '', audioCodec: auds[0]?.codec_name || '' };
  if (p.errors.length) return { ok: false, why: 'o ffprobe acusou erro: ' + p.errors[0], media };
  if (vids.length !== 1) return { ok: false, why: `${vids.length} faixas de vídeo (esperado 1)`, media };
  if (hasAudio === false ? auds.length > 1 : auds.length !== 1) return { ok: false, why: `${auds.length} faixas de áudio (esperado 1)`, media };
  if (!duration) return { ok: false, why: 'duração ilegível', media };
  if (expected && Math.abs(duration - expected) > 0.5) {
    return { ok: false, why: `duração ${duration.toFixed(2)} s, o post tem ${expected.toFixed(2)} s`, media };
  }
  return { ok: true, media };
}

/* ---------------- Captura do player (MSE) ---------------- */

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('baixador', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('mse');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function takeMse(key) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('mse', 'readwrite');
    const st = tx.objectStore('mse');
    const g = st.get(key);
    g.onsuccess = () => { st.delete(key); res(g.result); };
    g.onerror = () => rej(g.error);
  });
}

async function doMse(job, settings, c, progress) {
  progress(0.3, 'Lendo a captura do player…');
  const data = await takeMse(job.id);
  if (!data?.tracks?.length) throw new Error('a captura do player está vazia; dê play no vídeo e tente de novo');
  const tracks = data.tracks.map((t) => ({
    blob: t.blob,
    ext: /webm/i.test(t.mime) ? 'webm' : 'mp4',
    audio: /^audio\//i.test(t.mime) || (/(mp4a|opus|vorbis|ac-3|ec-3)/i.test(t.mime) && !/(avc|hvc|hev|vp0?8|vp0?9|av01)/i.test(t.mime)),
  }));
  const video = tracks.filter((t) => !t.audio).sort((a, b) => b.blob.size - a.blob.size)[0];
  const audio = tracks.filter((t) => t.audio).sort((a, b) => b.blob.size - a.blob.size)[0];
  if (video && audio) {
    progress(0.5, 'Juntando vídeo e áudio…');
    const sameWebm = video.ext === 'webm' && audio.ext === 'webm';
    const merged = await ffMerge(video, audio, (p) => progress(0.5 + p * 0.4, `Juntando ${Math.round(p * 100)}%`), sameWebm ? 'webm' : video.ext === audio.ext ? 'mp4' : 'mkv');
    if (merged) return { blob: merged, ext: sameWebm ? 'webm' : video.ext === audio.ext ? 'mp4' : 'mkv' };
    return { blob: video.blob, ext: video.ext, note: 'áudio salvo em arquivo separado', extras: [{ blob: audio.blob, ext: audio.ext === 'webm' ? 'webm' : 'm4a', suffix: ' (audio)' }] };
  }
  const one = video || audio;
  return { blob: one.blob, ext: audio && !video ? (one.ext === 'webm' ? 'webm' : 'm4a') : one.ext };
}

/* ---------------- ffmpeg.wasm ---------------- */

let ff = null;
async function ffmpeg() {
  if (ff) return ff;
  const f = new FFmpeg();
  await f.load({
    coreURL: chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.js'),
    wasmURL: chrome.runtime.getURL('vendor/ffmpeg/ffmpeg-core.wasm'),
    classWorkerURL: chrome.runtime.getURL('vendor/ffmpeg/worker.js'),
  });
  ff = f;
  return f;
}

let ffQueue = Promise.resolve();
function withFf(fn) {
  // Um processo de conversão por vez (o ffmpeg.wasm usa uma única memória).
  const p = ffQueue.then(fn, fn);
  ffQueue = p.catch(() => {});
  return p;
}

async function ffRun(inputs, args, outName, onProgress) {
  return withFf(async () => {
    const f = await ffmpeg();
    const handler = ({ progress }) => onProgress?.(Math.max(0, Math.min(1, progress || 0)));
    f.on('progress', handler);
    try {
      for (const [name, blob] of inputs) await f.writeFile(name, new Uint8Array(await blob.arrayBuffer()));
      const code = await f.exec(args);
      if (code !== 0) return null;
      const data = await f.readFile(outName);
      return data?.length ? data : null;
    } catch {
      return null;
    } finally {
      f.off('progress', handler);
      for (const n of [...inputs.map((i) => i[0]), outName]) await f.deleteFile(n).catch(() => {});
    }
  });
}

// ffprobe em JSON; errors: mensagens que ele imprimiu (com -v error, qualquer linha é erro).
async function ffProbe(blob) {
  return withFf(async () => {
    const f = await ffmpeg();
    const errors = [];
    const onLog = ({ message }) => { if (message && message.trim()) errors.push(message.trim()); };
    f.on('log', onLog);
    try {
      await f.writeFile('probe.mp4', new Uint8Array(await blob.arrayBuffer()));
      const code = await f.ffprobe(['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration', '-of', 'json', 'probe.mp4', '-o', 'probe.json']);
      const txt = new TextDecoder().decode(await f.readFile('probe.json'));
      const json = JSON.parse(txt || '{}');
      // O ffprobe do ffmpeg.wasm sai com -1 mesmo quando lê o arquivo; o que vale são as mensagens
      // de erro (com -v error, só erros são impressos) e as faixas que ele conseguiu ler.
      const streams = json.streams || [];
      if (!streams.length && !errors.length) errors.push(`não leu nenhuma faixa (código ${code})`);
      return { code, streams, format: json.format || {}, errors };
    } catch {
      return null;
    } finally {
      f.off('log', onLog);
      for (const n of ['probe.mp4', 'probe.json']) await f.deleteFile(n).catch(() => {});
    }
  });
}

async function ffMerge(video, audio, onProgress, outExt = 'mp4') {
  const out = 'saida.' + outExt;
  const inputs = [['v.' + video.ext, video.blob]];
  const args = ['-i', 'v.' + video.ext];
  if (audio) { inputs.push(['a.' + audio.ext, audio.blob]); args.push('-i', 'a.' + audio.ext, '-map', '0:v:0?', '-map', '1:a:0?'); }
  else args.push('-map', '0');
  args.push('-c', 'copy');
  if (outExt === 'mp4') args.push('-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart');
  args.push(out);
  const data = await ffRun(inputs, args, out, onProgress);
  return data ? new Blob([data], { type: outExt === 'webm' ? 'video/webm' : outExt === 'mkv' ? 'video/x-matroska' : 'video/mp4' }) : null;
}

async function ffAudio(blob, ext) {
  const name = 'in.' + (ext || 'mp4');
  let data = await ffRun([[name, blob]], ['-i', name, '-vn', '-c:a', 'copy', 'saida.m4a'], 'saida.m4a');
  if (!data) data = await ffRun([[name, blob]], ['-i', name, '-vn', '-c:a', 'aac', '-b:a', '192k', 'saida.m4a'], 'saida.m4a');
  return data ? new Blob([data], { type: 'audio/mp4' }) : null;
}

/* ---------------- CDN ---------------- */

async function toCdn(blob, ext, job, settings, c, onProgress) {
  if (!settings.cdnUrl || !settings.cdnPassword) throw new Error('configure o endereço e a senha do CDN nos Ajustes');
  await gate(c);
  const base = (job.name || 'video').split('/').pop().replace(/[^\w\-. ]+/g, '').trim().replace(/\s+/g, '-') || 'video';
  const type = blob.type && blob.type.startsWith('video/') ? blob.type : ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4';
  try {
    const res = await upload(`videos/${base}.${ext}`, blob, {
      access: 'public',
      handleUploadUrl: settings.cdnUrl.replace(/\/+$/, '') + '/api/upload',
      clientPayload: JSON.stringify({ password: settings.cdnPassword }),
      contentType: type,
      multipart: blob.size > 50 * 1048576,
      onUploadProgress: ({ percentage }) => onProgress(percentage / 100),
    });
    return res.url;
  } catch (e) {
    const m = String(e.message || e);
    throw new Error(/senha/i.test(m) ? 'senha do CDN incorreta (confira nos Ajustes)' : 'falha ao enviar ao CDN: ' + m);
  }
}
