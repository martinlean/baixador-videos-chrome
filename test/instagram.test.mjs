// Testes do módulo do Instagram (sem rede): node test/instagram.test.mjs
import assert from 'node:assert/strict';
import '../extension/lib/instagram.js';

const IG = globalThis.BvIg;
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('  ✓ ' + name); };

await t('código do post a partir do link', () => {
  assert.equal(IG.codeFromUrl('https://www.instagram.com/reel/DeHG6EOIMbm/'), 'DeHG6EOIMbm');
  assert.equal(IG.codeFromUrl('https://www.instagram.com/reels/DeHG6EOIMbm/?igsh=abc'), 'DeHG6EOIMbm');
  assert.equal(IG.codeFromUrl('https://instagram.com/p/C1a-b_c2D3e/'), 'C1a-b_c2D3e');
  assert.equal(IG.codeFromUrl('https://www.instagram.com/fulano/reel/DeHG6EOIMbm/'), 'DeHG6EOIMbm');
  assert.equal(IG.codeFromUrl('https://www.instagram.com/fulano/'), null);
  assert.equal(IG.codeFromUrl('https://example.com/reel/DeHG6EOIMbm/'), null);
});

await t('trecho do player (bytestart/byteend) é reconhecido e limpo', () => {
  const frag = 'https://scontent-gru2-1.cdninstagram.com/o1/v/t16/f2/m69/AQx.mp4?efg=abc&_nc_ht=x&oh=1&oe=2&bytestart=0&byteend=1234';
  assert.ok(IG.isFragment(frag));
  assert.ok(IG.isFragment('https://video.fgru2-1.fna.fbcdn.net/v/t42/x.mp4?bytestart=10&byteend=20'));
  assert.ok(!IG.isFragment('https://scontent.cdninstagram.com/v/x.mp4?oh=1&oe=2'));
  assert.ok(!IG.isFragment('https://example.com/x.mp4?bytestart=0&byteend=9'));
  const clean = IG.stripRange(frag);
  assert.ok(!/bytestart|byteend/.test(clean) && /oh=1/.test(clean) && /efg=abc/.test(clean));
});

await t('código -> id da mídia', () => {
  assert.equal(IG.codeToId('B'), '1');
  assert.equal(IG.codeToId('BA'), '64');
  assert.equal(IG.codeToId('_'), '63');
  assert.match(IG.codeToId('DeHG6EOIMbm'), /^\d{18,20}$/);
});

const dash = '<?xml version="1.0"?><MPD mediaPresentationDuration="PT20.0S"><Period/></MPD>';
const api = {
  items: [{
    code: 'DeHG6EOIMbm', video_duration: 20.0, has_audio: true, user: { username: 'perfil' }, caption: { text: 'legenda' },
    video_versions: [
      { width: 480, height: 854, url: 'https://cdn/480.mp4' },
      { width: 720, height: 1280, url: 'https://cdn/720.mp4' },
    ],
    video_dash_manifest: dash,
  }],
};

await t('acha o post no formato da API v1 e escolhe a maior resolução', () => {
  const r = IG.findMedia(api, 'DeHG6EOIMbm');
  assert.equal(r.progressive[0].url, 'https://cdn/720.mp4');
  assert.equal(r.progressive.length, 2);
  assert.equal(r.duration, 20);
  assert.equal(r.hasAudio, true);
  assert.equal(r.dash, dash);
  assert.equal(r.user, 'perfil');
});

await t('ignora outros posts no mesmo JSON (ex.: sugeridos)', () => {
  const j = { a: { code: 'OUTRO1234ab', video_versions: [{ url: 'https://cdn/outro.mp4', width: 1, height: 1 }] }, b: api };
  assert.equal(IG.findMedia(j, 'DeHG6EOIMbm').progressive[0].url, 'https://cdn/720.mp4');
  assert.equal(IG.findMedia(j, 'NAOEXISTE00'), null);
});

await t('formato GraphQL antigo (shortcode, video_url, dash_info)', () => {
  const g = { data: { shortcode_media: { shortcode: 'C1a-b_c2D3e', video_url: 'https://cdn/g.mp4', dimensions: { width: 1080, height: 1920 }, video_duration: 9.5, has_audio: false, dash_info: { video_dash_manifest: dash } } } };
  const r = IG.findMedia(g, 'C1a-b_c2D3e');
  assert.equal(r.progressive[0].url, 'https://cdn/g.mp4');
  assert.equal(r.progressive[0].height, 1920);
  assert.equal(r.hasAudio, false);
  assert.equal(r.dash, dash);
});

await t('carrossel: vídeo dentro do post', () => {
  const c = { code: 'CARROSSEL01', carousel_media: [{ image_versions2: {} }, { video_versions: [{ url: 'https://cdn/c.mp4', width: 720, height: 1280 }], video_duration: 7 }] };
  assert.equal(IG.findMedia({ x: c }, 'CARROSSEL01').progressive[0].url, 'https://cdn/c.mp4');
});

await t('JSON embutido no HTML da página', () => {
  const html = `<html><script type="application/json" data-sjs>{"require":[["x",{"__bbox":{"result":{"data":{"xdt_api__v1__media__shortcode__web_info":${JSON.stringify(api)}}}}}]]}</script></html>`;
  assert.equal(IG.fromHtml(html, 'DeHG6EOIMbm').progressive[0].url, 'https://cdn/720.mp4');
});

await t('resolve: usa a sessão (credentials include + X-IG-App-ID) e cai para o HTML', async () => {
  const calls = [];
  const fake = async (url, opts) => {
    calls.push({ url, opts });
    if (url.includes('/api/v1/media/')) return { ok: false, status: 401 };
    if (url.includes('__a=1')) return { ok: false, status: 404 };
    return { ok: true, status: 200, text: async () => `<script type="application/json">${JSON.stringify(api)}</script>` };
  };
  const r = await IG.resolve('DeHG6EOIMbm', { fetchFn: fake });
  assert.equal(r.via, 'html');
  assert.equal(r.progressive[0].url, 'https://cdn/720.mp4');
  assert.ok(calls.every((c) => c.opts.credentials === 'include'));
  assert.equal(calls[0].opts.headers['X-IG-App-ID'], IG.APP_ID);
  assert.ok(calls[0].url.includes(`/api/v1/media/${IG.codeToId('DeHG6EOIMbm')}/info/`));
});

await t('resolve: erro claro quando nada funciona', async () => {
  const fake = async () => ({ ok: false, status: 403 });
  await assert.rejects(IG.resolve('DeHG6EOIMbm', { fetchFn: fake }), /entre na sua conta/);
});

console.log(`\n${n} testes passaram`);
