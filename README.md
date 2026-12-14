# Baixador de Vídeos (extensão do Chrome) — v2

Detecta os vídeos das páginas que você abre e baixa em volume: arquivo direto (MP4/WebM), streaming HLS (.m3u8) e DASH (.mpd), já convertidos para MP4 com o áudio junto. Também envia direto para o nosso CDN (https://cdn-videos-eight.vercel.app) e devolve o link público.

## Instalar (modo desenvolvedor)

1. Baixe este repositório (Code → Download ZIP) e descompacte, ou use o `baixador-videos-chrome.zip` da versão.
2. Abra `chrome://extensions` e ligue **Modo do desenvolvedor** (canto superior direito).
3. Clique em **Carregar sem compactação** e escolha a pasta **`extension/`**.
4. Fixe o ícone na barra do Chrome.

Para usar o CDN: ícone de engrenagem → **Integrações** → cole a senha de envio → **Testar conexão**. A senha fica só no seu navegador; ela não está no código.

## O que tem

**Popup (Alt+Shift+V)**
- **Vídeos**: lista desta aba ou de todas as abas, com miniatura, duração, qualidade e tamanho. Filtros (MP4, HLS, DASH, Player), ocultar arquivos < 1 MB, ordenar, selecionar vários. Por vídeo: **▶ Ver** (player pequeno ali mesmo, para MP4, HLS e DASH; clique também na miniatura), **Na página** (rola o site até o vídeo e o destaca), Baixar, CDN, Áudio (M4A), copiar link e escolher a qualidade de HLS/DASH. Rodapé: Exportar links, Enviar ao CDN, Baixar todos.
- **Fila**: vários downloads ao mesmo tempo (1 a 6), pausar, retomar, cancelar, tentar de novo, novas tentativas automáticas, progresso geral.
- **Lote**: cole uma lista de links (ou abra um .txt); a extensão confere cada um e põe na fila, com opção de mandar ao CDN.
- **Histórico**: busca, agrupado por dia, mostrar na pasta, copiar link do CDN, exportar CSV. Vídeos já baixados são pulados na próxima vez (dá para desligar).

**Na página**
- Botão **Baixar / CDN** ao passar o mouse sobre um vídeo.
- **Coletar rolando** (Alt+Shift+C): rola feeds infinitos sozinho, junta os vídeos e para quando a página não carrega mais; depois "Baixar os N".
- Menu do botão direito: baixar este vídeo, enviar ao CDN, copiar link, baixar todos da página.
- **Captura de player (MSE)**, opcional nos Ajustes: guarda o que o player recebe para sites que montam o vídeo em pedaços. Assista do começo ao fim e baixe o item "Player".

**Instagram (reels e posts)**: o player do Instagram busca o vídeo em trechos (`bytestart`/`byteend`), e um trecho sozinho não abre (só `moof`+`mdat`, sem `moov`) e não tem som. A extensão ignora esses trechos e registra o **post** (item "Instagram", pelo código do link). Ao baixar, ela lê os dados do post com a sua sessão logada:
1. **MP4 progressivo** (`video_versions`/`video_url`), que já tem imagem e som, na maior resolução;
2. se não houver, ou se ele vier sem som: o **DASH do post** (`video_dash_manifest`), com a melhor representação de vídeo e a de áudio, cada uma **inteira**, juntadas sem recodificar (`-c copy`).

Antes de salvar ou enviar ao CDN, o arquivo passa pelo ffprobe (ffmpeg.wasm), e é recusado se: não abrir sem erro; não tiver 1 faixa de vídeo e 1 de áudio; ou a duração diferir da do post em mais de 0,5 s. O arquivo leva o código do post (`DeHG6EOIMbm.mp4`, na pasta do modelo) e a fila/histórico mostram duração, resolução e "tem áudio". Post sem som no próprio Instagram (`has_audio: false`) é aceito só com vídeo. É preciso estar logado no Instagram nesse Chrome.

**Ajustes**: modelo de nome com pastas (`{site}/{data}/{titulo}-{n}`), JSON com link e data junto do vídeo, qualidade padrão, conversão para MP4, velocidade e limite da coleta, notificações, atalhos.

**Limites**: vídeos com DRM ou criptografia (Netflix, YouTube protegido, Widevine, HLS com chave) são recusados. Use só em conteúdo que você tem direito de baixar.

**Em breve**: envio ao Google Drive.

## Desenvolvimento

```bash
npm install
```

```bash
npm run build
```

O build junta `src/offscreen.js` (HLS, DASH, ffmpeg.wasm, envio ao CDN) em `extension/offscreen.js` e copia o ffmpeg para `extension/vendor/ffmpeg/`. Os dois já vêm prontos no repositório, então a pasta `extension/` funciona sem build.

```bash
npm test
```

Testa o módulo do Instagram e roda o teste de ponta a ponta no Chromium com a extensão carregada (Instagram simulado, vídeos gerados com o ffmpeg do sistema): 3 reels baixam inteiros com som e 2 arquivos ruins são recusados, inclusive o só `moof`+`mdat`, sem chegar ao CDN.

```bash
npm run zip
```

Gera `baixador-videos-chrome.zip` para a Chrome Web Store. Textos da loja: [STORE.md](STORE.md).

## Licenças de terceiros

- ffmpeg.wasm (`@ffmpeg/ffmpeg`, `@ffmpeg/core`) — MIT / núcleo do FFmpeg sob GPL‑2.0 ou posterior.
- `@vercel/blob` — Apache‑2.0.
- hls.js (player do preview HLS) — Apache‑2.0.
- dash.js (player do preview DASH) — BSD‑3‑Clause.
