# Baixador de Vídeos (extensão do Chrome)

Detecta os vídeos que a página carrega e baixa com um clique.

## Instalar
1. Descompacte o arquivo `baixador-videos-chrome.zip` numa pasta que não vai apagar.
2. No Chrome, abra `chrome://extensions`.
3. Ligue **Modo do desenvolvedor** (canto superior direito).
4. Clique em **Carregar sem compactação** e escolha a pasta descompactada.
5. Fixe o ícone azul na barra (ícone de quebra-cabeça → alfinete).

## Usar
1. Abra a página com o vídeo e dê play.
2. O ícone mostra quantos vídeos foram encontrados.
3. Clique no ícone e em **Baixar** no vídeo desejado. A lista vem do maior para o menor,
   então o vídeo principal costuma ser o primeiro.

## O que baixa
- Arquivos diretos: MP4, WebM, MOV, M4V, MKV.
- Transmissões HLS (`.m3u8`): escolhe a melhor qualidade, junta os pedaços e salva
  (`.ts` ou `.mp4`). Abre uma aba que mostra o progresso; deixe-a aberta até terminar.
  Se o áudio vier numa faixa separada, ele é salvo em outro arquivo.

## O que não baixa
- Vídeos protegidos com criptografia/DRM (Netflix, Prime Video etc.). A extensão avisa
  e não tenta burlar a proteção.
- Players que montam o vídeo em pedaços pelo navegador (MSE/DASH) podem não aparecer.

Baixe apenas vídeos que você tem direito de baixar (os seus, de clientes que autorizaram
ou de licença livre) e respeite os termos de uso de cada site.
