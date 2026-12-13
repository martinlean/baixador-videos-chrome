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
npm run zip
```

Gera `baixador-videos-chrome.zip` para a Chrome Web Store. Textos da loja: [STORE.md](STORE.md).

## Licenças de terceiros

- ffmpeg.wasm (`@ffmpeg/ffmpeg`, `@ffmpeg/core`) — MIT / núcleo do FFmpeg sob GPL‑2.0 ou posterior.
- `@vercel/blob` — Apache‑2.0.
- hls.js (player do preview HLS) — Apache‑2.0.
- dash.js (player do preview DASH) — BSD‑3‑Clause.
