// Monta a pasta extension/: empacota o offscreen e copia o ffmpeg.wasm.
import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';

await build({
  entryPoints: ['src/offscreen.js'],
  bundle: true,
  format: 'esm',
  target: 'chrome120',
  outfile: 'extension/offscreen.js',
  legalComments: 'none',
  banner: { js: 'globalThis.process = globalThis.process || { env: {} };' },
  logLevel: 'info',
});

const ff = 'node_modules/@ffmpeg/ffmpeg/dist/esm/';
const core = 'node_modules/@ffmpeg/core/dist/esm/';
mkdirSync('extension/vendor/ffmpeg', { recursive: true });
for (const f of ['worker.js', 'const.js', 'errors.js']) cpSync(ff + f, 'extension/vendor/ffmpeg/' + f);
for (const f of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) cpSync(core + f, 'extension/vendor/ffmpeg/' + f);
// Players do preview (HLS e DASH), carregados só quando o usuário clica em assistir
cpSync('node_modules/hls.js/dist/hls.light.min.mjs', 'extension/vendor/hls.light.min.mjs');
cpSync('node_modules/dashjs/dist/modern/esm/dash.mediaplayer.min.js', 'extension/vendor/dash.mediaplayer.min.js');
console.log('extension/ pronta');
