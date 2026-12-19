// Verificação manual do resolvedor de mídia do Instagram.
//
// Uso: node scripts/test-instagram-download.mjs [url-do-post]
// Padrão: um reel real da biblioteca inicial do painel.
//
// Compila lib/instagram.ts para /tmp com o TypeScript do projeto e
// roda resolveInstagramMedia + download do arquivo resolvido,
// imprimindo as tentativas e quantos bytes vieram. Não usa Blob
// (remove BLOB_READ_WRITE_TOKEN do ambiente do teste).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const postUrl = process.argv[2] || 'https://www.instagram.com/reel/DgqRQn-u9q3/';
const outDir = mkdtempSync(path.join(tmpdir(), 'ig-resolver-'));

execFileSync(
  path.join(root, 'node_modules', '.bin', 'tsc'),
  [
    'lib/instagram.ts',
    '--outDir', outDir,
    '--module', 'commonjs',
    '--target', 'es2022',
    '--moduleResolution', 'node',
    '--esModuleInterop',
    '--skipLibCheck',
  ],
  { cwd: root, stdio: 'inherit' },
);

delete process.env.BLOB_READ_WRITE_TOKEN;
process.env.NODE_PATH = path.join(root, 'node_modules');
const require = createRequire(import.meta.url);
require('node:module').Module._initPaths();
const ig = require(path.join(outDir, 'instagram.js'));

console.log('postUrl:', postUrl);
console.log('shortcode:', ig.extractShortcode(postUrl));
console.log('mediaId:', ig.shortcodeToMediaId(ig.extractShortcode(postUrl)));
console.log('sessao configurada:', ig.instagramSessionConfigured());

try {
  const resolved = await ig.resolveInstagramMedia(postUrl);
  console.log('tentativas:', JSON.stringify(resolved.attempts, null, 2));
  console.log('fonte:', resolved.source);
  console.log('autor:', resolved.username);
  console.log('legenda:', resolved.caption);
  console.log('videoUrl:', resolved.videoUrl ? resolved.videoUrl.slice(0, 120) + '…' : null);
  console.log('thumbnailUrl:', resolved.thumbnailUrl ? resolved.thumbnailUrl.slice(0, 120) + '…' : null);

  const target = resolved.videoUrl || resolved.thumbnailUrl;
  const kind = resolved.videoUrl ? 'video (MP4)' : 'capa (imagem)';
  const file = await ig.downloadMediaFile(target);
  console.log(`download OK (${kind}): ${file.bytes} bytes, content-type ${file.contentType}`);
  console.log(resolved.videoUrl ? 'RESULTADO: VIDEO_OK' : 'RESULTADO: SOMENTE_CAPA (MP4 nao exposto sem sessao)');
} catch (e) {
  console.log('tentativas:', JSON.stringify(e.attempts || [], null, 2));
  console.error('RESULTADO: FALHOU -', e.message);
  process.exitCode = 1;
}
