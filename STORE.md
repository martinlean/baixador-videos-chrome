# Chrome Web Store — textos e justificativas

## Passo a passo para publicar
1. **Conta de desenvolvedor** (https://chrome.google.com/webstore/devconsole), com a taxa de US$ 5 paga. Em **Conta**:
   - confirme o e-mail de contato (a loja não deixa publicar sem e-mail verificado);
   - preencha o nome do editor;
   - responda à declaração de **comerciante (trader)**: empresa (Digital Mastery Hub LTDA) ou pessoa física.
2. **Novo item** → envie o `baixador-videos-chrome.zip`.
3. Aba **Ficha da loja**: use os textos abaixo. Imagens em `store/`:
   - ícone 128x128: já vai dentro do pacote;
   - capturas 1280x800: `store/screenshot-1.png` a `screenshot-5.png`;
   - ícone promocional pequeno 440x280: `store/promo-440x280.png`.
4. Aba **Privacidade**: finalidade única e justificativas abaixo, "não usa código remoto", marque que não coleta dados e confirme as 3 declarações.
   - URL da política de privacidade: https://tiktok-ads-console.vercel.app/extensao/privacidade
5. Aba **Distribuição**:
   - **Não listado** (só quem tiver o link instala; revisão costuma ser mais tranquila) ou **Público**;
   - países: todos ou só o Brasil.
6. **Enviar para revisão**. Com `<all_urls>`, a revisão pode levar de alguns dias a algumas semanas.

Enquanto a revisão corre, dá para usar já pelo modo desenvolvedor (veja o README).

Taxa única de cadastro de desenvolvedor: US$ 5 (https://chrome.google.com/webstore/devconsole). Envie o `baixador-videos-chrome.zip` gerado com `npm run zip`.

## Ficha

**Nome:** Baixador de Vídeos

**Resumo (até 132 caracteres):**
Detecta e baixa vídeos das páginas em volume: MP4, HLS e DASH em MP4, fila, lote de links, coleta de feeds e envio ao seu CDN.

**Descrição:**
O Baixador de Vídeos encontra os vídeos da página que você está vendo e baixa do jeito certo, sem programas extras.

• Arquivos diretos (MP4, WebM) e streaming HLS (.m3u8) e DASH (.mpd), convertidos em MP4 com o áudio junto
• Escolha de qualidade e opção de baixar só o áudio (M4A)
• Fila com vários downloads ao mesmo tempo, pausa, retomada e novas tentativas
• Lote: cole uma lista de links e baixe todos
• Coleta automática: rola feeds infinitos e junta os vídeos para baixar de uma vez
• Botão "Baixar" sobre o vídeo e opções no menu do botão direito
• Histórico com busca e exportação CSV; pula vídeos já baixados
• Nomes e pastas automáticos ({site}/{data}/{titulo})
• Envio opcional para o seu próprio CDN, com link público copiado

Não baixa conteúdo protegido por DRM ou criptografia. Use apenas com conteúdo que você tem direito de baixar.

**Categoria:** Ferramentas (Tools) · **Idioma:** Português (Brasil)

Não cite YouTube nas imagens, no nome ou na descrição: a loja recusa extensões apresentadas como baixadores do YouTube.

## Justificativas de permissões (aba "Privacidade")

**Finalidade única:** detectar vídeos nas páginas abertas pelo usuário e salvá-los no computador ou no CDN configurado por ele.

| Permissão | Justificativa |
|---|---|
| downloads | Salvar os vídeos e mostrar o arquivo na pasta. |
| webRequest | Ver quais endereços de vídeo (MP4, m3u8, mpd) a página carrega, para listá-los. Não altera nem bloqueia requisições. |
| host permissions (`<all_urls>`) | Os vídeos podem estar em qualquer site; é preciso ler os manifestos e segmentos para juntar o vídeo. |
| scripting | Ligar a captura de player (MSE) só quando o usuário ativa a opção. |
| tabs | Saber título e endereço da aba para nomear arquivos e listar vídeos de todas as abas. |
| storage / unlimitedStorage | Guardar fila, histórico, ajustes e os pedaços capturados do player antes de juntar. |
| contextMenus | Opções "Baixar este vídeo" no botão direito. |
| notifications | Avisar quando um download termina (pode ser desligado). |
| offscreen | Juntar HLS/DASH e converter para MP4 (ffmpeg.wasm) fora da página. |

**Código remoto:** não. Todo o código, inclusive o ffmpeg.wasm e os players de preview (hls.js, dash.js), vem dentro do pacote.

**Dados do usuário:** a extensão não coleta nem envia dados a terceiros. Só envia vídeos ao endereço de CDN que o próprio usuário configurar.
