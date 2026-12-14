// Teste de ponta a ponta do Instagram com a extensão carregada no Chromium.
// O Instagram é simulado: as páginas /reel/CODE/ (www.instagram.com, interceptadas) trazem o JSON do post
// e os vídeos são arquivos gerados com o ffmpeg no mesmo formato do Instagram (DASH em arquivo único
// com VP9 + áudio AAC separado; MP4 progressivo). Uso: node test/e2e-instagram.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const EXT = path.join(ROOT, 'extension');
const MEDIA = process.env.MEDIA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'igmedia-'));
const ff = (...a) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...a], { cwd: MEDIA });
const FRAG = ['-movflags', '+frag_keyframe+empty_moov+default_base_moof+dash'];

function fixtures() {
  if (fs.existsSync(path.join(MEDIA, 'quebrado.mp4'))) return;
  console.log('Gerando vídeos de teste em', MEDIA);
  const vp9 = (size, t, out, br) => ff('-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`, '-t', String(t), '-c:v', 'libvpx-vp9', '-b:v', br, '-deadline', 'realtime', '-cpu-used', '8', '-g', '300', ...FRAG, out);
  vp9('1080x1920', 20, 'v1080.mp4', '300k');
  vp9('540x960', 20, 'v540.mp4', '150k');
  vp9('720x1280', 12, 'v12.mp4', '200k');
  ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=20', '-c:a', 'aac', '-b:a', '64k', ...FRAG, 'a.mp4');
  ff('-f', 'lavfi', '-i', 'sine=frequency=330:duration=12', '-c:a', 'aac', '-b:a', '64k', ...FRAG, 'a12.mp4');
  const prog = (size, out, br) => ff('-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`, '-f', 'lavfi', '-i', 'sine=frequency=660', '-t', '15', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', br, '-c:a', 'aac', '-shortest', '-movflags', '+faststart', out);
  prog('720x1280', 'prog720.mp4', '400k');
  prog('480x854', 'prog480.mp4', '200k');
  ff('-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=30', '-t', '12', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '300k', '-an', 'prog_mudo.mp4');
  // O defeito medido: só moof + mdat, sem ftyp/moov.
  const d = fs.readFileSync(path.join(MEDIA, 'v1080.mp4'));
  const parts = [];
  for (let i = 0; i < d.length;) {
    const size = d.readUInt32BE(i), type = d.toString('latin1', i + 4, i + 8);
    if (type === 'moof' || type === 'mdat') parts.push(d.subarray(i, i + size));
    i += size;
  }
  fs.writeFileSync(path.join(MEDIA, 'quebrado.mp4'), Buffer.concat(parts));
}

// Servidor dos "CDNs": exige que o pedido NÃO tenha bytestart/byteend (o vídeo tem de vir inteiro).
const hits = [];
const uploads = [];
function serve() {
  return new Promise((res) => {
    const s = http.createServer((req, rsp) => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/api/upload') {
        // CDN simulado: só registra o pedido de envio (nome do arquivo) e recusa.
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => { uploads.push(body); rsp.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); rsp.end('{"error":"cdn de teste"}'); });
        return;
      }
      hits.push(u.pathname + u.search);
      const f = path.join(MEDIA, path.basename(u.pathname));
      if (!fs.existsSync(f)) { rsp.writeHead(404); return rsp.end(); }
      if (u.searchParams.has('bytestart')) { rsp.writeHead(400); return rsp.end('trecho'); }
      const b = fs.readFileSync(f);
      rsp.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': b.length, 'Access-Control-Allow-Origin': '*' });
      rsp.end(b);
    });
    s.listen(0, '127.0.0.1', () => res(s));
  });
}

const esc = (x) => x.replace(/&/g, '&amp;');
function mpd(base, dur, videos, audio) {
  const rep = (id, file, mime, codecs, w, h, bw) =>
    `<Representation id="${id}" mimeType="${mime}" codecs="${codecs}" ${w ? `width="${w}" height="${h}"` : 'audioSamplingRate="44100"'} bandwidth="${bw}" FBQualityLabel="${h || ''}p">` +
    `<BaseURL>${esc(`${base}/${file}?_nc_cat=1&ccb=7-5&oh=00_assinatura&oe=6767ABCD&efg=eyJ2ZW5jb2RlX3RhZyI6ImRhc2gifQ`)}</BaseURL>` +
    `<SegmentBase indexRangeExact="true" indexRange="900-1200" FBFirstSegmentRange="1201-90000"><Initialization range="0-899"/></SegmentBase></Representation>`;
  return `<?xml version="1.0" encoding="UTF-8"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" minBufferTime="PT1.5S" type="static" mediaPresentationDuration="PT${dur}S" maxSegmentDuration="PT0S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011,http://dashif.org/guidelines/dash264"><Period duration="PT${dur}S">` +
    `<AdaptationSet segmentAlignment="true" maxWidth="1080" maxHeight="1920" maxFrameRate="30" par="9:16" lang="und" subsegmentAlignment="true" subsegmentStartsWithSAP="1">` +
    videos.map((v, i) => rep(`v${i}`, v.file, 'video/mp4', 'vp09.00.40.08.00.01.01.01.00', v.w, v.h, v.bw)).join('') + '</AdaptationSet>' +
    (audio ? `<AdaptationSet segmentAlignment="true" lang="und" subsegmentAlignment="true" subsegmentStartsWithSAP="1">${rep('a0', audio, 'audio/mp4', 'mp4a.40.5', 0, 0, 64000)}</AdaptationSet>` : '') +
    '</Period></MPD>';
}

function reelPage(code, media) {
  const data = { require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [['RelayPrefetchedStreamCache', 'next', [], ['adp', { __bbox: { result: { data: {
    xdt_api__v1__media__shortcode__web_info: { items: [{ code, pk: '1', media_type: 2, user: { username: 'perfil_teste' }, caption: { text: 'Reel de teste' }, ...media }] },
  } } } }]]] } }]]] };
  // Como no Instagram: o vídeo toca por blob: e há um trecho do player num <video> escondido (deve ser ignorado).
  return `<!doctype html><html><head><title>Reel ${code}</title></head><body>
    <article><a href="/reel/${code}/">post</a><video width="360" height="640" src="https://scontent-gru2-1.cdninstagram.com/o1/v/t16/x.mp4?efg=1&bytestart=0&byteend=4104334"></video></article>
    <script type="application/json" data-sjs>${JSON.stringify(data)}</script></body></html>`;
}

fixtures();
const server = await serve();
const BASE = `http://127.0.0.1:${server.address().port}`;
const DL = fs.mkdtempSync(path.join(os.tmpdir(), 'igdl-'));

// Cenários: 3 reels que têm de baixar e 2 que têm de ser recusados.
const reels = {
  DeHG6EOIMbm: { // só DASH (o caso do defeito): VP9 1080x1920 + áudio, 20 s
    want: { ok: true, w: 1080, h: 1920, dur: 20, audio: true, via: 'DASH' },
    media: { video_duration: 20.0, has_audio: true, video_dash_manifest: mpd(BASE, '20.0', [{ file: 'v540.mp4', w: 540, h: 960, bw: 400000 }, { file: 'v1080.mp4', w: 1080, h: 1920, bw: 1200000 }], 'a.mp4') },
  },
  Cprog720abc: { // MP4 progressivo (2 resoluções) + DASH: usa o MP4 de maior resolução
    want: { ok: true, w: 720, h: 1280, dur: 15, audio: true, via: 'MP4' },
    media: { video_duration: 15.0, has_audio: true, video_versions: [{ type: 101, width: 480, height: 854, url: `${BASE}/prog480.mp4?oh=1&oe=2` }, { type: 102, width: 720, height: 1280, url: `${BASE}/prog720.mp4?oh=1&oe=2` }], video_dash_manifest: mpd(BASE, '20.0', [{ file: 'v1080.mp4', w: 1080, h: 1920, bw: 1 }], 'a.mp4') },
  },
  Cmudo12abcd: { // MP4 progressivo sem som -> cai para o DASH (vídeo + áudio)
    want: { ok: true, w: 720, h: 1280, dur: 12, audio: true, via: 'DASH' },
    media: { video_duration: 12.0, has_audio: true, video_versions: [{ width: 720, height: 1280, url: `${BASE}/prog_mudo.mp4` }], video_dash_manifest: mpd(BASE, '12.0', [{ file: 'v12.mp4', w: 720, h: 1280, bw: 500000 }], 'a12.mp4') },
  },
  Cdurerrada1: { // duração do arquivo (20 s) não bate com a do post (25 s): recusa
    want: { ok: false, err: /duração/ },
    media: { video_duration: 25.0, has_audio: true, video_dash_manifest: mpd(BASE, '25.0', [{ file: 'v1080.mp4', w: 1080, h: 1920, bw: 1 }], 'a.mp4') },
  },
  Cquebrado12: { // o arquivo do defeito (moof+mdat): o ffprobe não abre, recusa
    want: { ok: false, err: /ffprobe/ },
    media: { video_duration: 20.0, has_audio: true, video_versions: [{ width: 1080, height: 1920, url: `${BASE}/quebrado.mp4` }] },
  },
};

const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'igprof-'));
const ctx = await chromium.launchPersistentContext(userDir, {
  headless: true,
  channel: 'chromium', // Chromium completo (o headless shell não carrega extensões)
  acceptDownloads: true,
  downloadsPath: DL,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let failures = 0;
try {
  await ctx.route('https://www.instagram.com/**', (route) => {
    const code = new URL(route.request().url()).pathname.match(/\/reel\/([^/]+)/)?.[1];
    if (code && reels[code]) return route.fulfill({ status: 200, contentType: 'text/html', body: reelPage(code, reels[code].media) });
    return route.fulfill({ status: 404, body: '' });
  });
  await ctx.route('https://*.cdninstagram.com/**', (route) => route.fulfill({ status: 206, contentType: 'video/mp4', body: fs.readFileSync(path.join(MEDIA, 'quebrado.mp4')) }));
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const extId = sw.url().split('/')[2];

  const pages = {};
  for (const code of Object.keys(reels)) {
    pages[code] = await ctx.newPage();
    await pages[code].goto(`https://www.instagram.com/reel/${code}/`);
  }
  await new Promise((r) => setTimeout(r, 3500)); // o content script registra os posts
  const ui = await ctx.newPage();
  await ui.goto(`chrome-extension://${extId}/popup.html`);

  // 1) Itens detectados: o post (tipo instagram), nunca o trecho bytestart/byteend.
  const tabs = await ui.evaluate(() => chrome.tabs.query({ url: '*://www.instagram.com/*' }));
  const items = await ui.evaluate((id) => chrome.runtime.sendMessage({ type: 'get-items', tabId: id }), tabs.find((t) => t.url.includes('DeHG6EOIMbm')).id);
  console.log('Itens na aba do reel:', items.map((i) => `${i.kind} ${i.code || i.url.slice(0, 60)}`).join(' | '));
  assert.ok(items.some((i) => i.kind === 'instagram' && i.code === 'DeHG6EOIMbm'), 'o post não foi detectado');
  assert.ok(!items.some((i) => /bytestart|byteend/.test(i.url)), 'um trecho do player entrou na lista');
  console.log('  ✓ detecta o post e ignora o trecho do player');

  // 2) Baixa cada reel pela fila (mesmo caminho do botão "Baixar").
  await ui.evaluate(() => chrome.storage.local.set({ settings: { template: 'instagram/{titulo}', skipDownloaded: false, notify: false, toMp4: true } }));
  for (const [code, sc] of Object.entries(reels)) {
    const tab = tabs.find((t) => t.url.includes(code));
    const its = await ui.evaluate((id) => chrome.runtime.sendMessage({ type: 'get-items', tabId: id }), tab.id);
    const it = its.find((i) => i.kind === 'instagram' && i.code === code);
    await ui.evaluate((it) => chrome.runtime.sendMessage({ type: 'enqueue', items: [it], opts: { force: true } }), it);
    let job;
    for (let i = 0; i < 240; i++) {
      job = await ui.evaluate((code) => chrome.storage.local.get('jobs').then(({ jobs }) => (jobs || []).filter((j) => j.code === code).pop()), code);
      if (job && ['done', 'error'].includes(job.status)) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const label = `${code}: ${job?.status} · ${job?.detail}`;
    try {
      if (!sc.want.ok) {
        assert.equal(job.status, 'error', label);
        assert.match(job.error, sc.want.err, label);
        console.log(`  ✓ recusado como esperado — ${code}: ${job.error.slice(0, 150)}`);
        continue;
      }
      assert.equal(job.status, 'done', label);
      assert.equal(job.media.width, sc.want.w, label);
      assert.equal(job.media.height, sc.want.h, label);
      assert.equal(job.media.audio, sc.want.audio, label);
      assert.ok(Math.abs(job.media.duration - sc.want.dur) <= 0.5, label);
      assert.ok(job.media.via.startsWith(sc.want.via), `${label} (via ${job.media.via})`);
      // O arquivo salvo: nome com o código e conferência independente com o ffprobe do sistema.
      const [d] = await ui.evaluate((id) => chrome.downloads.search({ id }), job.blobDownloadId);
      const file = d.filename;
      // Nome pedido ao Chrome: `${job.name}.mp4` (o Playwright regrava com um GUID; num Chrome normal fica este nome).
      // O CDN usa o mesmo final: videos/CODE.mp4.
      assert.equal(`${job.name.split('/').pop()}.mp4`, `${code}.mp4`, 'nome do arquivo');
      const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration,format_name', '-of', 'json', file]).toString());
      const v = probe.streams.filter((s) => s.codec_type === 'video'), a = probe.streams.filter((s) => s.codec_type === 'audio');
      assert.equal(v.length, 1); assert.equal(a.length, 1);
      // Decodifica tudo: tem de tocar do começo ao fim sem erro.
      execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-']);
      console.log(`  ✓ ${job.name}.mp4 — ${job.detail} · via ${job.media.via} · ffprobe do sistema: ${v[0].codec_name} ${v[0].width}x${v[0].height} + ${a[0].codec_name}, ${Number(probe.format.duration).toFixed(2)} s, decodifica inteiro`);
    } catch (e) {
      failures++;
      console.log('  ✗ ' + e.message);
    }
  }
  // 3) Conferência antes do CDN: o recusado não chega a pedir envio; o aprovado pede videos/CODE.mp4.
  await ui.evaluate((base) => chrome.storage.local.set({ settings: { template: 'instagram/{titulo}', skipDownloaded: false, notify: false, retries: 1, cdnUrl: base, cdnPassword: 'teste' } }), BASE);
  const runCdn = async (code) => {
    const tab = tabs.find((t) => t.url.includes(code));
    const its = await ui.evaluate((id) => chrome.runtime.sendMessage({ type: 'get-items', tabId: id }), tab.id);
    await ui.evaluate((it) => chrome.runtime.sendMessage({ type: 'enqueue', items: [it], opts: { cdnOnly: true, force: true } }), its.find((i) => i.code === code));
    for (let i = 0; i < 240; i++) {
      const job = await ui.evaluate((code) => chrome.storage.local.get('jobs').then(({ jobs }) => (jobs || []).filter((j) => j.code === code && j.cdnOnly).pop()), code);
      if (job && ['done', 'error'].includes(job.status)) return job;
      await new Promise((r) => setTimeout(r, 500));
    }
  };
  const bad = await runCdn('Cquebrado12');
  assert.equal(bad.status, 'error');
  assert.equal(uploads.length, 0, 'arquivo recusado foi enviado ao CDN');
  console.log('  ✓ arquivo reprovado não é enviado ao CDN (' + bad.error.slice(0, 70) + '…)');
  const good = await runCdn('DeHG6EOIMbm');
  assert.equal(uploads.length >= 1, true, 'o aprovado não tentou enviar');
  assert.match(uploads[0], /videos\/DeHG6EOIMbm\.mp4/);
  console.log('  ✓ aprovado segue para o CDN como videos/DeHG6EOIMbm.mp4 (CDN de teste recusou de propósito: ' + good.error.slice(0, 60) + ')');

  const frag = hits.filter((h) => /bytestart|byteend/.test(h));
  assert.equal(frag.length, 0, 'a extensão pediu trechos: ' + frag.join(', '));
  console.log(`  ✓ nenhum pedido com bytestart/byteend ao CDN (${hits.length} pedidos de arquivo inteiro)`);
} finally {
  await ctx.close();
  server.close();
}
if (failures) { console.log(`\n❌ ${failures} falha(s)`); process.exit(1); }
console.log('\n✅ TUDO PASSOU');
