// Baixa uma transmissão HLS (.m3u8) sem criptografia e junta os pedaços num arquivo.
const params = new URLSearchParams(location.hash.slice(1));
const SRC = params.get('src');
const NAME = params.get('name') || 'video';
const $ = (id) => document.getElementById(id);
const status = (t, cls = '') => { $('status').textContent = t; $('status').className = cls; };

async function getText(url) {
  const r = await fetch(url, { credentials: 'include' });
  if (!r.ok) throw new Error(`Falha ao ler a playlist (HTTP ${r.status})`);
  return r.text();
}
async function getBytes(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { credentials: 'include' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.arrayBuffer();
    } catch (e) {
      if (i >= tries) throw new Error(`Falha ao baixar um pedaço (${e.message})`);
      await new Promise((res) => setTimeout(res, 800 * i));
    }
  }
}
const abs = (u, base) => new URL(u, base).href;
const attr = (line, name) => {
  const m = line.match(new RegExp(name + '=("([^"]*)"|[^,]*)'));
  return m ? (m[2] ?? m[1]) : null;
};

function parseMedia(text, base) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = { segments: [], init: null, encrypted: false, byterange: false, live: !text.includes('#EXT-X-ENDLIST') };
  for (const l of lines) {
    if (l.startsWith('#EXT-X-KEY') || l.startsWith('#EXT-X-SESSION-KEY')) {
      const method = (attr(l, 'METHOD') || '').toUpperCase();
      if (method && method !== 'NONE') out.encrypted = true;
    } else if (l.startsWith('#EXT-X-MAP')) {
      out.init = abs(attr(l, 'URI'), base);
      if (attr(l, 'BYTERANGE')) out.byterange = true;
    } else if (l.startsWith('#EXT-X-BYTERANGE')) {
      out.byterange = true;
    } else if (!l.startsWith('#')) {
      out.segments.push(abs(l, base));
    }
  }
  return out;
}

async function downloadPlaylist(url, label, weight, offset) {
  const media = parseMedia(await getText(url), url);
  if (media.encrypted) throw new Error('Este vídeo é protegido (criptografado/DRM) e não pode ser baixado.');
  if (media.byterange) throw new Error('Formato de transmissão não suportado (byte-range).');
  if (!media.segments.length) throw new Error('A playlist não tem pedaços de vídeo.');

  const parts = new Array(media.segments.length);
  let done = 0, next = 0;
  const worker = async () => {
    while (next < media.segments.length) {
      const i = next++;
      parts[i] = await getBytes(media.segments[i]);
      done++;
      const pct = done / media.segments.length;
      $('bar').style.width = (offset + pct * weight) * 100 + '%';
      status(`${label}: ${done} de ${media.segments.length} pedaços`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  if (media.init) parts.unshift(await getBytes(media.init));
  return { blob: new Blob(parts), ext: media.init ? 'mp4' : 'ts', live: media.live };
}

async function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  await chrome.downloads.download({ url, filename, saveAs: false });
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

(async () => {
  try {
    if (!SRC) throw new Error('Nenhum endereço de vídeo recebido.');
    $('title').textContent = NAME;
    let mediaUrl = SRC, audioUrl = null;
    const text = await getText(SRC);

    if (text.includes('#EXT-X-STREAM-INF')) {
      // Playlist mestre: escolhe a melhor qualidade.
      const lines = text.split(/\r?\n/).map((l) => l.trim());
      let best = null;
      lines.forEach((l, i) => {
        if (!l.startsWith('#EXT-X-STREAM-INF')) return;
        const bw = Number(attr(l, 'BANDWIDTH') || 0);
        const uri = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
        if (uri && (!best || bw > best.bw)) best = { bw, uri: abs(uri, SRC), audio: attr(l, 'AUDIO') };
      });
      if (!best) throw new Error('Não encontrei as qualidades disponíveis.');
      mediaUrl = best.uri;
      if (best.audio) {
        const a = lines.find((l) => l.startsWith('#EXT-X-MEDIA') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'GROUP-ID') === best.audio && attr(l, 'URI'));
        if (a) audioUrl = abs(attr(a, 'URI'), SRC);
      }
    }

    const video = await downloadPlaylist(mediaUrl, 'Vídeo', audioUrl ? 0.8 : 1, 0);
    status('Salvando o arquivo…');
    await save(video.blob, `${NAME}.${video.ext}`);
    let msg = `Pronto! Salvo como "${NAME}.${video.ext}" (${(video.blob.size / 1048576).toFixed(1)} MB).`;

    if (audioUrl) {
      const audio = await downloadPlaylist(audioUrl, 'Áudio', 0.2, 0.8);
      await save(audio.blob, `${NAME} (audio).${audio.ext === 'mp4' ? 'm4a' : 'ts'}`);
      msg += ' O áudio vinha numa faixa separada e foi salvo em outro arquivo.';
    }
    if (video.live) msg += ' Era uma transmissão ao vivo: foi salvo só o trecho disponível agora.';
    $('bar').style.width = '100%';
    status(msg, 'ok');
    document.title = 'Concluído ✓';
  } catch (e) {
    status(e.message, 'err');
    document.title = 'Erro no download';
  }
})();
