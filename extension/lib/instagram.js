// Instagram: acha o vídeo inteiro de um post/reel a partir dos dados da página.
// Script clássico (sem import/export) para servir ao content script, ao background e ao offscreen:
// tudo fica em globalThis.BvIg.
(() => {
  if (globalThis.BvIg) return;

  const APP_ID = '936619743392459'; // app web do Instagram (o mesmo que o site manda)
  const HOST = /(^|\.)instagram\.com$/i;
  const CDN = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i;
  const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  const isIgPage = (url) => { try { return HOST.test(new URL(url).hostname); } catch { return false; } };

  // Código do post no link: /reel/CODE, /reels/CODE, /p/CODE, /tv/CODE (com ou sem /usuario/ antes).
  function codeFromUrl(url) {
    try {
      const u = new URL(url, 'https://www.instagram.com/');
      if (!HOST.test(u.hostname)) return null;
      const m = u.pathname.match(/\/(?:reels?|p|tv)\/([A-Za-z0-9_-]{5,})/);
      return m ? m[1] : null;
    } catch { return null; }
  }

  // Pedaço de transmissão do player (bytestart/byteend): nunca é o vídeo inteiro.
  function isFragment(url) {
    try {
      const u = new URL(url);
      return CDN.test(u.hostname) && (u.searchParams.has('bytestart') || u.searchParams.has('byteend'));
    } catch { return false; }
  }
  function stripRange(url) {
    try {
      const u = new URL(url);
      u.searchParams.delete('bytestart');
      u.searchParams.delete('byteend');
      return u.href;
    } catch { return url; }
  }

  // CODE -> id numérico da mídia (base64 do Instagram).
  function codeToId(code) {
    let id = 0n;
    for (const ch of String(code).slice(0, 11)) {
      const v = ALPHA.indexOf(ch);
      if (v < 0) return null;
      id = id * 64n + BigInt(v);
    }
    return id.toString();
  }

  // Procura, em qualquer JSON do Instagram, o nó do post com o vídeo.
  // Formatos aceitos: API v1 (code, video_versions, video_dash_manifest) e GraphQL antigo
  // (shortcode, video_url, dash_info.video_dash_manifest).
  function findMedia(root, code) {
    const seen = new Set();
    const stack = [root];
    let fallback = null;
    while (stack.length) {
      const o = stack.pop();
      if (!o || typeof o !== 'object' || seen.has(o)) continue;
      seen.add(o);
      const hasVideo = Array.isArray(o.video_versions) || typeof o.video_url === 'string' || typeof o.video_dash_manifest === 'string' || o.dash_info;
      if (hasVideo) {
        const c = o.code || o.shortcode;
        if (c === code) return normalize(o, code);
        if (!c && !fallback) fallback = o;
      }
      // Carrossel: o vídeo fica num filho, o código no pai.
      if ((o.code === code || o.shortcode === code) && !hasVideo) {
        const kids = o.carousel_media || o.edge_sidecar_to_children?.edges?.map((e) => e.node) || [];
        const v = kids.find((k) => Array.isArray(k?.video_versions) || k?.video_url);
        if (v) return normalize({ ...v, code }, code);
      }
      for (const k in o) {
        const v = o[k];
        if (v && typeof v === 'object') stack.push(v);
      }
    }
    return fallback && !code ? normalize(fallback, code) : null;
  }

  function normalize(o, code) {
    const progressive = [];
    for (const v of o.video_versions || []) {
      if (v?.url) progressive.push({ url: v.url, width: Number(v.width) || 0, height: Number(v.height) || 0 });
    }
    if (typeof o.video_url === 'string') {
      const d = o.dimensions || {};
      progressive.push({ url: o.video_url, width: Number(d.width) || 0, height: Number(d.height) || 0 });
    }
    progressive.sort((a, b) => b.width * b.height - a.width * a.height);
    const dash = o.video_dash_manifest || o.dash_info?.video_dash_manifest || '';
    const duration = Number(o.video_duration) || 0;
    const hasAudio = typeof o.has_audio === 'boolean' ? o.has_audio : null;
    const title = (o.caption?.text || o.edge_media_to_caption?.edges?.[0]?.node?.text || '').slice(0, 80);
    const user = o.user?.username || o.owner?.username || '';
    if (!progressive.length && !dash) return null;
    return { code: code || o.code || o.shortcode || '', progressive, dash, duration, hasAudio, title, user };
  }

  // JSONs embutidos no HTML (<script type="application/json">).
  function fromHtml(html, code) {
    const re = /<script[^>]*type="application\/(?:json|ld\+json)"[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
      const t = m[1];
      if (!t.includes(code) || !/video_versions|video_url|video_dash_manifest/.test(t)) continue;
      try {
        const r = findMedia(JSON.parse(t), code);
        if (r) return r;
      } catch {}
    }
    return null;
  }
  function fromDocument(doc, code) {
    for (const s of doc.querySelectorAll('script[type="application/json"]')) {
      const t = s.textContent || '';
      if (!t.includes(code) || !/video_versions|video_url|video_dash_manifest/.test(t)) continue;
      try {
        const r = findMedia(JSON.parse(t), code);
        if (r) return r;
      } catch {}
    }
    return null;
  }

  // Resolve o post usando a sessão do navegador. doc: documento da aba (quando houver).
  async function resolve(code, { doc, fetchFn = fetch, base = 'https://www.instagram.com' } = {}) {
    const tries = [];
    if (doc) {
      const r = fromDocument(doc, code);
      if (r) return { ...r, via: 'página' };
    }
    const headers = { 'X-IG-App-ID': APP_ID, 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' };
    const id = codeToId(code);
    if (id) {
      try {
        const res = await fetchFn(`${base}/api/v1/media/${id}/info/`, { credentials: 'include', headers });
        if (res.ok) { const r = findMedia(await res.json(), code); if (r) return { ...r, via: 'api' }; }
        tries.push('api ' + res.status);
      } catch (e) { tries.push('api ' + e.message); }
    }
    try {
      const res = await fetchFn(`${base}/p/${code}/?__a=1&__d=dis`, { credentials: 'include', headers });
      if (res.ok) {
        const text = await res.text();
        try { const r = findMedia(JSON.parse(text), code); if (r) return { ...r, via: 'json' }; } catch {}
      }
      tries.push('json ' + res.status);
    } catch (e) { tries.push('json ' + e.message); }
    try {
      const res = await fetchFn(`${base}/reel/${code}/`, { credentials: 'include', headers: { Accept: 'text/html' } });
      if (res.ok) { const r = fromHtml(await res.text(), code); if (r) return { ...r, via: 'html' }; }
      tries.push('html ' + res.status);
    } catch (e) { tries.push('html ' + e.message); }
    const err = new Error('não achei o vídeo do post no Instagram (entre na sua conta e abra o reel) [' + tries.join(', ') + ']');
    err.tries = tries;
    throw err;
  }

  globalThis.BvIg = { APP_ID, isIgPage, codeFromUrl, isFragment, stripRange, codeToId, findMedia, fromHtml, fromDocument, resolve };
})();
