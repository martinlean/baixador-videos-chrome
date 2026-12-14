// Baixador de Vídeos — roda dentro das páginas.
// Botão flutuante sobre vídeos, coleta com rolagem, avisos e a ponte da captura do player.
(() => {
  if (window.__baixadorContent) return;
  window.__baixadorContent = true;

  const TOP = window === window.top;
  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let settings = { floatButton: true, collectLimit: 200, collectDelay: 1500 };
  chrome.storage.local.get('settings').then(({ settings: s }) => (settings = { ...settings, ...(s || {}) }));
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.settings) settings = { ...settings, ...(ch.settings.newValue || {}) };
  });

  /* ---------- Interface isolada (shadow DOM) ---------- */
  let ui;
  function root() {
    if (ui) return ui;
    const host = document.createElement('baixador-videos-ui');
    host.style.cssText = 'all: initial; position: fixed; inset: 0 auto auto 0; z-index: 2147483647; width: 0; height: 0;';
    const sh = host.attachShadow({ mode: 'closed' });
    sh.innerHTML = `<style>
      * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
      button { font: inherit; cursor: pointer; }
      .float { position: fixed; display: none; gap: 4px; }
      .float button { background: #0b0d12e6; color: #fff; border: 1px solid #3a4255; border-radius: 7px; padding: 5px 9px; font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 5px; }
      .float button:hover { border-color: #5b8cff; background: #141821; }
      .toast { position: fixed; top: 16px; right: 16px; width: 300px; background: #141821; color: #e8ebf2; border: 1px solid #262c3a; border-radius: 10px; padding: 10px 12px; font-size: 13px; box-shadow: 0 6px 20px #0006; display: none; }
      .panel { position: fixed; right: 20px; bottom: 20px; width: 330px; background: #0b0d12; color: #e8ebf2; border: 1px solid #262c3a; border-radius: 12px; padding: 14px; box-shadow: 0 10px 30px #0008; display: none; flex-direction: column; gap: 10px; font-size: 13px; }
      .head { display: flex; align-items: center; gap: 8px; }
      .head strong { flex: 1; }
      .live { width: 9px; height: 9px; border-radius: 99px; background: #35c48a; }
      .stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; text-align: center; }
      .stats div { background: #141821; border-radius: 8px; padding: 8px; }
      .stats b { display: block; font-size: 20px; }
      .stats span, .muted { color: #8b93a7; font-size: 11.5px; }
      .acts { display: flex; gap: 8px; }
      .acts button { flex: 1; background: #1b202b; color: #e8ebf2; border: 1px solid #262c3a; border-radius: 8px; padding: 8px; font-size: 12px; }
      .acts .primary { flex: 2; background: #3a6ad8; border-color: #3a6ad8; color: #fff; font-weight: 600; }
      .x { background: none; border: 0; color: #8b93a7; font-size: 16px; padding: 0 4px; }
    </style>
    <div class="float"><button data-a="dl"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 4v11M6 10l6 6 6-6M5 20h14"/></svg>Baixar</button><button data-a="cdn">CDN</button></div>
    <div class="toast" role="status"></div>
    <div class="panel" role="dialog" aria-label="Coleta com rolagem">
      <div class="head"><span class="live"></span><strong>Coletando com rolagem</strong><span class="muted time">0:00</span><button class="x" aria-label="Fechar">✕</button></div>
      <div class="stats"><div><b class="n">0</b><span>vídeos</span></div><div><b class="r">0</b><span>rolagens</span></div><div><b class="d">0</b><span>repetidos</span></div></div>
      <div class="muted msg">Para sozinho quando a página não carregar mais nada.</div>
      <div class="acts"><button class="stop">Parar</button><button class="primary go">Baixar os 0</button></div>
    </div>`;
    (document.body || document.documentElement).appendChild(host);
    ui = { host, sh, float: sh.querySelector('.float'), toast: sh.querySelector('.toast'), panel: sh.querySelector('.panel') };
    return ui;
  }

  function toast(text) {
    if (!TOP) return;
    const t = root().toast;
    t.textContent = text;
    t.style.display = 'block';
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (t.style.display = 'none'), 3500);
  }

  /* ---------- Vídeos no HTML ---------- */
  const reported = new Set();
  let repeated = new Set();
  function scanDom() {
    const fresh = [];
    document.querySelectorAll('video, video source').forEach((el) => {
      for (const u of [el.currentSrc, el.src, el.getAttribute && el.getAttribute('src')]) {
        if (!u || u.startsWith('blob:') || u.startsWith('data:')) continue;
        let abs;
        try { abs = new URL(u, location.href).href; } catch { continue; }
        if (!/^https?:/i.test(abs)) continue;
        if (globalThis.BvIg?.isFragment(abs)) continue; // trecho do player do Instagram, não o vídeo
        if (reported.has(abs)) { if (collecting) repeated.add(abs); continue; }
        reported.add(abs);
        fresh.push({ url: abs, kind: /\.m3u8(\?|$)/i.test(abs) ? 'hls' : /\.mpd(\?|$)/i.test(abs) ? 'dash' : 'video', source: 'dom' });
      }
    });
    if (fresh.length) send({ type: 'add-media', items: fresh });
    return fresh.length;
  }
  setInterval(() => { if (document.visibilityState === 'visible' && document.querySelector('video')) scanDom(); }, 4000);

  /* ---------- Instagram: registra o post (código), não os pedaços do player ---------- */
  const IG = globalThis.BvIg && BvIg.isIgPage(location.href) ? BvIg : null;
  const igSeen = new Set();
  // Código do post de um vídeo: o link /p/ ou /reel/ mais próximo; senão o endereço da página.
  function igCodeFor(v) {
    for (let el = v; el && el !== document.body; el = el.parentElement) {
      const a = el.querySelector?.('a[href*="/reel/"], a[href*="/p/"], a[href*="/reels/"], a[href*="/tv/"]');
      if (a) { const c = IG.codeFromUrl(a.href); if (c) return c; }
      if (el.tagName === 'ARTICLE') break;
    }
    return IG.codeFromUrl(location.href);
  }
  function scanIg() {
    if (!IG) return;
    const codes = new Set();
    const own = IG.codeFromUrl(location.href);
    if (own) codes.add(own);
    document.querySelectorAll('video').forEach((v) => { const c = igCodeFor(v); if (c) codes.add(c); });
    const fresh = [...codes].filter((c) => !igSeen.has(c)).map((c) => {
      igSeen.add(c);
      return { url: `https://www.instagram.com/reel/${c}/`, kind: 'instagram', code: c, source: 'ig' };
    });
    if (fresh.length) send({ type: 'add-media', items: fresh });
  }
  if (IG) {
    setInterval(() => { if (document.visibilityState === 'visible') scanIg(); }, 2500);
    setTimeout(scanIg, 1200);
  }
  setTimeout(scanDom, 1500);

  /* ---------- Botão flutuante ---------- */
  let current = null;
  let moveTimer = 0;
  function videoAt(x, y) {
    let best = null;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      if (r.width < 120 || r.height < 80) continue;
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        if (!best || r.width * r.height < best.r.width * best.r.height) best = { v, r };
      }
    }
    return best;
  }
  document.addEventListener('mousemove', (e) => {
    if (!settings.floatButton) return;
    if (Date.now() - moveTimer < 120) return;
    moveTimer = Date.now();
    const hit = videoAt(e.clientX, e.clientY);
    const f = ui?.float;
    if (!hit) {
      if (f && f.style.display !== 'none' && !f.matches(':hover')) f.style.display = 'none';
      current = null;
      return;
    }
    current = hit.v;
    const el = root().float;
    el.style.display = 'flex';
    el.style.top = Math.max(4, hit.r.top + 8) + 'px';
    el.style.left = Math.max(4, Math.min(innerWidth - 150, hit.r.right - 140)) + 'px';
  }, { passive: true });

  root.bind = () => {
    root().float.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b || !current) return;
      e.preventDefault();
      e.stopPropagation();
      const src = current.currentSrc || current.src || '';
      const igCode = IG ? igCodeFor(current) : null;
      if (igCode) scanIg();
      const r = await send({ type: 'download-element', src, igCode, opts: b.dataset.a === 'cdn' ? { cdnOnly: true, force: true } : {} });
      b.textContent = r?.added ? '✓' : b.textContent;
    });
  };
  if (document.body) root.bind(); else document.addEventListener('DOMContentLoaded', () => root.bind());

  /* ---------- Coleta com rolagem ---------- */
  let collecting = false;
  let collectCount = 0;

  function scroller() {
    const se = document.scrollingElement || document.documentElement;
    if (se.scrollHeight > se.clientHeight + 50) return se;
    let best = null;
    for (const el of document.querySelectorAll('body *')) {
      if (el.scrollHeight <= el.clientHeight + 50 || el.clientHeight < 200) continue;
      const oy = getComputedStyle(el).overflowY;
      if (oy !== 'auto' && oy !== 'scroll') continue;
      if (!best || el.clientHeight * el.clientWidth > best.clientHeight * best.clientWidth) best = el;
    }
    return best || se;
  }

  async function startCollect() {
    if (!TOP || collecting) return;
    collecting = true;
    const u = root();
    const p = u.panel;
    p.style.display = 'flex';
    p.querySelector('.live').style.background = '#35c48a';
    p.querySelector('strong').textContent = 'Coletando com rolagem';
    p.querySelector('.msg').textContent = `Para sozinho quando a página não carregar mais nada ou ao chegar em ${settings.collectLimit} vídeos.`;
    p.querySelector('.stop').textContent = 'Parar';
    const t0 = Date.now();
    let rounds = 0, stale = 0, lastH = 0, lastN = -1;
    repeated = new Set();
    const tick = setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      p.querySelector('.time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }, 1000);
    while (collecting) {
      const sc = scroller();
      sc.scrollBy({ top: Math.max(300, sc.clientHeight * 0.9), behavior: 'smooth' });
      if (sc === document.scrollingElement) window.dispatchEvent(new Event('scroll'));
      rounds++;
      await sleep(settings.collectDelay);
      scanDom();
      scanIg();
      collectCount = (await send({ type: 'tab-count' })) || 0;
      p.querySelector('.n').textContent = collectCount;
      p.querySelector('.r').textContent = rounds;
      p.querySelector('.d').textContent = repeated.size;
      p.querySelector('.go').textContent = `Baixar os ${collectCount}`;
      const h = sc.scrollHeight;
      const atEnd = sc.scrollTop + sc.clientHeight >= h - 20;
      if (h === lastH && collectCount === lastN && atEnd) stale++;
      else stale = 0;
      lastH = h;
      lastN = collectCount;
      if (stale >= 4) { finish('A página não carregou mais vídeos.'); break; }
      if (collectCount >= settings.collectLimit) { finish(`Chegou ao limite de ${settings.collectLimit} vídeos.`); break; }
    }
    clearInterval(tick);
  }
  function finish(msg) {
    collecting = false;
    if (!ui) return;
    const p = ui.panel;
    p.querySelector('.live').style.background = '#8b93a7';
    p.querySelector('strong').textContent = 'Coleta concluída';
    p.querySelector('.msg').textContent = msg;
    p.querySelector('.stop').textContent = 'Continuar';
  }
  function bindPanel() {
    const p = root().panel;
    p.querySelector('.stop').onclick = () => (collecting ? finish('Parado por você.') : startCollect());
    p.querySelector('.x').onclick = () => { collecting = false; p.style.display = 'none'; };
    p.querySelector('.go').onclick = async () => {
      const r = await send({ type: 'enqueue-tab-all' });
      if (r) toast(`${r.added} vídeos foram para a fila.` + (r.skipped ? ` ${r.skipped} já baixados foram pulados.` : ''));
    };
  }

  /* ---------- Captura do player (MSE) ---------- */
  const mse = new Map(); // msId -> info
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__bvMse !== 'update') return;
    const { msId, tracks, blobUrls } = e.data;
    const bytes = tracks.reduce((s, t) => s + t.bytes, 0);
    if (bytes < 200 * 1024) return;
    mse.set(msId, { tracks, blobUrls });
    send({ type: 'add-media', items: [{ url: '', msId, kind: 'mse', bytes, tracks: tracks.filter((t) => t.bytes).length, blobUrls, source: 'mse' }] });
  });

  function askHook(msId) {
    return new Promise((resolve, reject) => {
      const nonce = Math.random().toString(36).slice(2);
      const onMsg = (e) => {
        if (e.source !== window || e.data?.__bvMse !== 'export' || e.data.nonce !== nonce) return;
        window.removeEventListener('message', onMsg);
        clearTimeout(timer);
        resolve(e.data.tracks || []);
      };
      const timer = setTimeout(() => { window.removeEventListener('message', onMsg); reject(new Error('o player não respondeu')); }, 20000);
      window.addEventListener('message', onMsg);
      window.postMessage({ __bvMseCmd: 'export', msId, nonce }, '*');
    });
  }

  let bridge;
  function getBridge() {
    if (bridge) return bridge;
    bridge = new Promise((resolve, reject) => {
      const f = document.createElement('iframe');
      f.src = chrome.runtime.getURL('bridge.html');
      f.style.cssText = 'display:none !important';
      f.setAttribute('aria-hidden', 'true');
      const timer = setTimeout(() => { bridge = null; reject(new Error('a página bloqueou a captura')); }, 10000);
      f.onload = () => { clearTimeout(timer); resolve(f); };
      (document.body || document.documentElement).appendChild(f);
    });
    return bridge;
  }

  async function exportMse(msId, token, key) {
    const tracks = await askHook(msId);
    const usable = tracks.filter((t) => t.chunks?.length);
    if (!usable.length) throw new Error('a captura está vazia; dê play no vídeo');
    const payload = usable.map((t) => ({ mime: t.mime, blob: new Blob(t.chunks, { type: t.mime.split(';')[0] }) }));
    const f = await getBridge();
    const origin = new URL(f.src).origin;
    await new Promise((resolve, reject) => {
      const onMsg = (e) => {
        if (e.origin !== origin || e.data?.bvBridge !== token) return;
        window.removeEventListener('message', onMsg);
        clearTimeout(timer);
        e.data.ok ? resolve() : reject(new Error(e.data.error || 'falha ao guardar a captura'));
      };
      const timer = setTimeout(() => { window.removeEventListener('message', onMsg); reject(new Error('falha ao guardar a captura')); }, 60000);
      window.addEventListener('message', onMsg);
      f.contentWindow.postMessage({ token, key, tracks: payload }, origin);
    });
  }

  /* ---------- Mensagens do background e do popup ---------- */
  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg.type === 'toast') { toast(msg.text); return; }
    if (msg.type === 'start-collect' && TOP) { bindPanel(); startCollect(); reply(true); return; }
    if (msg.type === 'toggle-collect' && TOP) {
      bindPanel();
      if (collecting) finish('Parado por você.'); else startCollect();
      return;
    }
    if (msg.type === 'reveal') {
      const vids = [...document.querySelectorAll('video')];
      const same = (u) => u && msg.url && (u === msg.url || u.split('?')[0] === msg.url.split('?')[0]);
      let v = vids.find((x) => same(x.currentSrc) || same(x.src) || [...x.querySelectorAll('source')].some((s) => same(s.src)));
      // Streams (HLS/DASH/player) tocam por blob: — mostra o maior vídeo da página principal
      if (!v && msg.kind !== 'video' && TOP) v = vids.filter((x) => x.offsetWidth * x.offsetHeight > 0).sort((a, b) => b.offsetWidth * b.offsetHeight - a.offsetWidth * a.offsetHeight)[0];
      if (!v) return;
      v.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const old = v.style.outline, oldOff = v.style.outlineOffset;
      v.style.outline = '4px solid #5b8cff'; v.style.outlineOffset = '-4px';
      setTimeout(() => { v.style.outline = old; v.style.outlineOffset = oldOff; }, 3000);
      toast('Este é o vídeo');
      reply({ found: true });
      return;
    }
    if (msg.type === 'ig-resolve') {
      if (!TOP || !IG) return;
      IG.resolve(msg.code, { doc: IG.codeFromUrl(location.href) === msg.code ? document : null })
        .then((r) => reply({ ok: true, data: r }), (e) => reply({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type === 'mse-export') {
      if (!mse.has(msg.msId)) return; // outro frame responde
      exportMse(msg.msId, msg.token, msg.key).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message }));
      return true;
    }
  });
})();
