// Resolução e download de mídia de posts/reels públicos do Instagram.
//
// Como funciona (nesta ordem, parando na primeira que entregar o vídeo):
//   1. API de mídia do Instagram (`/api/v1/media/<id>/info/`) — é a única
//      que entrega o MP4 de forma confiável, mas hoje responde
//      401 `require_login` para requisições sem sessão (verificado em
//      2026-12-19 contra um reel público). Com uma sessão configurada
//      nas variáveis de ambiente abaixo, ela passa a funcionar.
//   2. Página pública do post com User-Agent de crawler social — entrega
//      os metadados Open Graph (capa em og:image, legenda, autor) sem
//      login, e o MP4 quando o Instagram inclui og:video no HTML.
//   3. GraphQL web (`doc_id` do Polaris) — também exige login hoje;
//      fica como tentativa extra, útil com sessão configurada.
//
// Sessão opcional (nunca hardcodar; definir só na Vercel):
//   INSTAGRAM_SESSION_COOKIE  cookie completo da sessão logada, ex.:
//                             "sessionid=...; csrftoken=...; ds_user_id=..."
//   INSTAGRAM_SESSIONID       alternativa: só o valor do cookie sessionid
// Sem sessão, o painel ainda resolve capa/legenda/autor de posts
// públicos e baixa a imagem de posts de foto; o MP4 de reels só vem
// quando o Instagram o expõe sem login (nem sempre) ou com sessão.
//
// O arquivo baixado é salvo no Vercel Blob (URL estável) quando
// BLOB_READ_WRITE_TOKEN existe — URL do CDN do Instagram expira.
// Sem Blob, guarda-se a URL resolvida do CDN como fallback.
import { createHash } from 'node:crypto';
import { put } from '@vercel/blob';
import type { Video } from './db';

export interface ResolveAttempt {
  source: string;
  status: number | null;
  detail: string;
}

export interface ResolvedMedia {
  shortcode: string;
  mediaId: string | null;
  videoUrl: string | null;
  thumbnailUrl: string | null;
  caption: string | null;
  username: string | null;
  mediaType: 'video' | 'image' | null;
  source: string;
  attempts: ResolveAttempt[];
}

export class InstagramResolveError extends Error {
  attempts: ResolveAttempt[];
  constructor(message: string, attempts: ResolveAttempt[]) {
    super(message);
    this.name = 'InstagramResolveError';
    this.attempts = attempts;
  }
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// A página pública só inclui as tags og: (capa/legenda/autor) para
// crawlers sociais; com UA de navegador ela vem sem metadados do post.
const CRAWLER_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const IG_APP_ID = '936619743392459';
const MAX_MEDIA_BYTES = 80 * 1024 * 1024;

export function extractShortcode(postUrl: string): string | null {
  const match = String(postUrl ?? '').match(
    /instagram\.com\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i,
  );
  return match ? match[1] : null;
}

// Shortcode do Instagram é o media id em base64 com alfabeto próprio.
export function shortcodeToMediaId(shortcode: string): string | null {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let id = BigInt(0);
  for (const ch of shortcode) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) return null;
    id = id * BigInt(64) + BigInt(idx);
  }
  return id.toString();
}

// Monta o header Cookie da sessão.
//
// INSTAGRAM_SESSION_COOKIE (cookie completo) tem prioridade e vai
// intacto. Com só o INSTAGRAM_SESSIONID, completamos o conjunto que o
// navegador logado enviaria, porque a API web costuma responder
// require_login/checkpoint quando recebe só o sessionid:
//   - sessionid vai EXATAMENTE como copiado do DevTools. O valor
//     armazenado no navegador é URL-encoded (ex.: "123%3Aabc%3A..."),
//     e é assim que o navegador o envia; o servidor decodifica.
//     Decodificar aqui (virar "123:abc:...") muda o valor e pode
//     invalidar a sessão, então não decodificamos.
//   - ds_user_id é o prefixo numérico do sessionid (antes de %3A ou :),
//     o mesmo id que o cookie ds_user_id carregaria.
//   - csrftoken: o Instagram valida que o header x-csrftoken bate com
//     o cookie csrftoken; o valor em si não precisa ser o original do
//     navegador para requisições de leitura. Geramos um token estável
//     (32 caracteres, formato do csrftoken real) derivado por hash do
//     sessionid, para não mudar a cada requisição nem expor o segredo.
function sessionCookie(): string {
  const full = (process.env.INSTAGRAM_SESSION_COOKIE || '').trim();
  if (full) return full;
  let sessionId = (process.env.INSTAGRAM_SESSIONID || '').trim();
  if (!sessionId) return '';
  // Tolera colar "sessionid=..." ou o valor entre aspas.
  sessionId = sessionId.replace(/^sessionid=/i, '').replace(/^["']|["']$/g, '').trim();
  if (!sessionId) return '';
  const parts = [`sessionid=${sessionId}`];
  const userId = sessionId.match(/^(\d+)(?:%3A|:)/i)?.[1];
  if (userId) parts.push(`ds_user_id=${userId}`);
  const csrf = createHash('sha256')
    .update(`painel-csrftoken:${sessionId}`)
    .digest('base64')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 32);
  parts.push(`csrftoken=${csrf}`);
  return parts.join('; ');
}

export function instagramSessionConfigured(): boolean {
  return Boolean(sessionCookie());
}

// Só o modo, nunca o valor — para diagnóstico em /api/check.
export function instagramSessionMode(): 'cookie-completo' | 'sessionid' | 'nenhuma' {
  if ((process.env.INSTAGRAM_SESSION_COOKIE || '').trim()) return 'cookie-completo';
  if ((process.env.INSTAGRAM_SESSIONID || '').trim()) return 'sessionid';
  return 'nenhuma';
}

function igHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    'user-agent': BROWSER_UA,
    'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8',
    'x-ig-app-id': IG_APP_ID,
    'x-requested-with': 'XMLHttpRequest',
    referer: 'https://www.instagram.com/',
    ...extra,
  };
  const cookie = sessionCookie();
  if (cookie) {
    headers.cookie = cookie;
    const csrf = cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    if (csrf) headers['x-csrftoken'] = csrf[1];
  }
  return headers;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function unescapeJsonUrl(url: string): string {
  return decodeEntities(url).replace(/\\u0026/g, '&').replace(/\\\//g, '/');
}

function isHttpUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https:\/\//i.test(value);
}

// Procura recursivamente as chaves que o Instagram usa para mídia nos
// JSONs da API/GraphQL, sem depender de um caminho exato (o formato
// muda entre endpoints e versões).
function deepFindMedia(node: unknown, found: { videoUrl: string | null; thumbnailUrl: string | null }): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) deepFindMedia(item, found);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (!found.videoUrl) {
    const versions = obj.video_versions;
    if (Array.isArray(versions) && versions.length > 0) {
      const first = versions[0] as Record<string, unknown>;
      if (isHttpUrl(first?.url)) found.videoUrl = first.url;
    }
    if (!found.videoUrl && isHttpUrl(obj.video_url)) found.videoUrl = obj.video_url;
  }
  if (!found.thumbnailUrl) {
    const imageVersions = obj.image_versions2 as Record<string, unknown> | undefined;
    const candidates = imageVersions?.candidates;
    if (Array.isArray(candidates) && candidates.length > 0) {
      const first = candidates[0] as Record<string, unknown>;
      if (isHttpUrl(first?.url)) found.thumbnailUrl = first.url;
    }
    if (!found.thumbnailUrl && isHttpUrl(obj.display_url)) found.thumbnailUrl = obj.display_url;
    if (!found.thumbnailUrl && isHttpUrl(obj.thumbnail_url)) found.thumbnailUrl = obj.thumbnail_url;
  }
  for (const value of Object.values(obj)) {
    if (found.videoUrl && found.thumbnailUrl) return;
    deepFindMedia(value, found);
  }
}

function deepFindString(node: unknown, keys: string[]): string | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = deepFindString(item, keys);
      if (hit) return hit;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (value && typeof value === 'object') {
      const text = (value as Record<string, unknown>).text;
      if (typeof text === 'string' && text.trim()) return text;
    }
  }
  for (const value of Object.values(obj)) {
    const hit = deepFindString(value, keys);
    if (hit) return hit;
  }
  return null;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

type PartialMedia = Partial<Omit<ResolvedMedia, 'shortcode' | 'mediaId' | 'attempts' | 'source'>>;

async function tryMediaApi(mediaId: string, attempts: ResolveAttempt[]): Promise<PartialMedia | null> {
  const url = `https://www.instagram.com/api/v1/media/${mediaId}/info/`;
  try {
    const res = await fetchWithTimeout(url, { headers: igHeaders({ accept: 'application/json' }) }, 15_000);
    const text = await res.text();
    if (!res.ok) {
      attempts.push({
        source: 'api-v1-media-info',
        status: res.status,
        detail: text.includes('require_login')
          ? 'Instagram exige login para entregar o arquivo (require_login). Configure INSTAGRAM_SESSION_COOKIE/INSTAGRAM_SESSIONID na Vercel.'
          : text.slice(0, 200),
      });
      return null;
    }
    const json = JSON.parse(text) as unknown;
    const found = { videoUrl: null as string | null, thumbnailUrl: null as string | null };
    deepFindMedia(json, found);
    if (!found.videoUrl && !found.thumbnailUrl) {
      attempts.push({ source: 'api-v1-media-info', status: res.status, detail: 'Resposta sem URL de mídia.' });
      return null;
    }
    attempts.push({ source: 'api-v1-media-info', status: res.status, detail: 'Mídia resolvida pela API.' });
    return {
      ...found,
      caption: deepFindString(json, ['caption']),
      username: deepFindString(json, ['username']),
      mediaType: found.videoUrl ? 'video' : 'image',
    };
  } catch (e) {
    attempts.push({ source: 'api-v1-media-info', status: null, detail: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

async function tryPublicPage(postUrl: string, attempts: ResolveAttempt[]): Promise<PartialMedia | null> {
  try {
    const res = await fetchWithTimeout(
      postUrl,
      { headers: { 'user-agent': CRAWLER_UA, 'accept-language': 'pt-BR,pt;q=0.9' }, redirect: 'follow' },
      15_000,
    );
    const html = await res.text();
    if (!res.ok) {
      attempts.push({ source: 'pagina-publica-og', status: res.status, detail: 'Página pública não respondeu OK.' });
      return null;
    }
    const meta = (property: string): string | null => {
      const match =
        html.match(new RegExp(`<meta[^>]+property="${property}"[^>]+content="([^"]*)"`, 'i')) ||
        html.match(new RegExp(`<meta[^>]+content="([^"]*)"[^>]+property="${property}"`, 'i'));
      return match ? unescapeJsonUrl(match[1]) : null;
    };
    let videoUrl = meta('og:video:secure_url') || meta('og:video');
    if (!videoUrl) {
      const mp4 = html.replace(/\\u0026/g, '&').replace(/\\\//g, '/').match(/https?:\/\/[^"'\\\s<>]+\.mp4[^"'\\\s<>]*/);
      if (mp4) videoUrl = unescapeJsonUrl(mp4[0]);
    }
    const thumbnailUrl = meta('og:image');
    const ogUrl = meta('og:url') || '';
    const usernameMatch = ogUrl.match(/instagram\.com\/([A-Za-z0-9._]+)\/(?:p|reel|reels|tv)\//i);
    const ogTitle = meta('og:title') || '';
    const ogDescription = meta('og:description') || '';
    // O texto muda com o idioma da resposta ("on Instagram" / "no Instagram").
    const captionMatch =
      ogTitle.match(/(?:on|no) Instagram:\s*"([\s\S]*)"\s*$/) ||
      ogDescription.match(/:\s*"([\s\S]*)"\.?\s*$/);
    if (!videoUrl && !thumbnailUrl) {
      attempts.push({
        source: 'pagina-publica-og',
        status: res.status,
        detail: 'Página pública veio sem og:video/og:image (post privado, removido ou bloqueio).',
      });
      return null;
    }
    attempts.push({
      source: 'pagina-publica-og',
      status: res.status,
      detail: videoUrl ? 'MP4 encontrado nos metadados públicos.' : 'Só a imagem (og:image) está pública; o arquivo de vídeo não é exposto sem login.',
    });
    return {
      videoUrl: isHttpUrl(videoUrl) ? videoUrl : null,
      thumbnailUrl: isHttpUrl(thumbnailUrl) ? thumbnailUrl : null,
      caption: captionMatch ? decodeEntities(captionMatch[1]) : null,
      username: usernameMatch ? usernameMatch[1].toLowerCase() : null,
      mediaType: videoUrl ? 'video' : null,
    };
  } catch (e) {
    attempts.push({ source: 'pagina-publica-og', status: null, detail: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

async function tryGraphql(shortcode: string, attempts: ResolveAttempt[]): Promise<PartialMedia | null> {
  const variables = encodeURIComponent(JSON.stringify({ shortcode }));
  const url = `https://www.instagram.com/graphql/query/?doc_id=8845758582119845&variables=${variables}`;
  try {
    const res = await fetchWithTimeout(url, { headers: igHeaders({ accept: 'application/json' }) }, 15_000);
    const text = await res.text();
    if (!res.ok) {
      attempts.push({
        source: 'graphql-web',
        status: res.status,
        detail: text.includes('require_login') ? 'GraphQL exige login (require_login).' : text.slice(0, 200),
      });
      return null;
    }
    const json = JSON.parse(text) as unknown;
    const found = { videoUrl: null as string | null, thumbnailUrl: null as string | null };
    deepFindMedia(json, found);
    if (!found.videoUrl && !found.thumbnailUrl) {
      attempts.push({ source: 'graphql-web', status: res.status, detail: 'Resposta sem URL de mídia.' });
      return null;
    }
    attempts.push({ source: 'graphql-web', status: res.status, detail: 'Mídia resolvida pelo GraphQL.' });
    return {
      ...found,
      caption: deepFindString(json, ['caption', 'text']),
      username: deepFindString(json, ['username']),
      mediaType: found.videoUrl ? 'video' : 'image',
    };
  } catch (e) {
    attempts.push({ source: 'graphql-web', status: null, detail: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

// Resolve as URLs de mídia de um post/reel a partir do link.
// Devolve o melhor resultado parcial (ex.: só capa) em vez de falhar;
// só lança InstagramResolveError quando nenhuma tentativa traz mídia.
export async function resolveInstagramMedia(postUrl: string): Promise<ResolvedMedia> {
  const shortcode = extractShortcode(postUrl);
  if (!shortcode) {
    throw new InstagramResolveError('Link não parece ser de um post/reel do Instagram.', []);
  }
  const mediaId = shortcodeToMediaId(shortcode);
  const canonical = `https://www.instagram.com/reel/${shortcode}/`;
  const attempts: ResolveAttempt[] = [];
  const merged: PartialMedia = { videoUrl: null, thumbnailUrl: null, caption: null, username: null, mediaType: null };
  let source = '';

  const merge = (partial: PartialMedia | null, from: string) => {
    if (!partial) return;
    if (!source && (partial.videoUrl || partial.thumbnailUrl)) source = from;
    merged.videoUrl = merged.videoUrl || partial.videoUrl || null;
    merged.thumbnailUrl = merged.thumbnailUrl || partial.thumbnailUrl || null;
    merged.caption = merged.caption || partial.caption || null;
    merged.username = merged.username || partial.username || null;
    merged.mediaType = merged.mediaType || partial.mediaType || null;
  };

  // Com sessão, a API é o caminho direto para o MP4. Sem sessão, ela
  // responde require_login — tentamos mesmo assim (registra a evidência
  // e funciona se o Instagram voltar a expor), mas a página pública vem
  // primeiro para garantir capa/legenda/autor.
  if (instagramSessionConfigured() && mediaId) {
    merge(await tryMediaApi(mediaId, attempts), 'api-v1-media-info');
    if (!merged.videoUrl) merge(await tryPublicPage(canonical, attempts), 'pagina-publica-og');
    if (!merged.videoUrl) merge(await tryGraphql(shortcode, attempts), 'graphql-web');
  } else {
    merge(await tryPublicPage(canonical, attempts), 'pagina-publica-og');
    if (!merged.videoUrl && mediaId) merge(await tryMediaApi(mediaId, attempts), 'api-v1-media-info');
    if (!merged.videoUrl && !merged.thumbnailUrl) merge(await tryGraphql(shortcode, attempts), 'graphql-web');
  }

  if (!merged.videoUrl && !merged.thumbnailUrl) {
    throw new InstagramResolveError(
      'Não consegui resolver a mídia deste post no Instagram. ' +
        'Ele pode ser privado/removido, ou o Instagram está exigindo login para este IP. ' +
        'Configurar INSTAGRAM_SESSION_COOKIE na Vercel costuma destravar o download.',
      attempts,
    );
  }
  return {
    shortcode,
    mediaId,
    videoUrl: merged.videoUrl ?? null,
    thumbnailUrl: merged.thumbnailUrl ?? null,
    caption: merged.caption ?? null,
    username: merged.username ?? null,
    mediaType:
      merged.mediaType ??
      (merged.videoUrl || /instagram\.com\/(?:[A-Za-z0-9._]+\/)?reels?\//i.test(postUrl) ? 'video' : null),
    source: source || 'desconhecida',
    attempts,
  };
}

export interface DownloadedFile {
  buffer: Buffer;
  contentType: string;
  bytes: number;
}

export async function downloadMediaFile(url: string, timeoutMs = 30_000): Promise<DownloadedFile> {
  const res = await fetchWithTimeout(
    url,
    { headers: { 'user-agent': BROWSER_UA, referer: 'https://www.instagram.com/' }, redirect: 'follow' },
    timeoutMs,
  );
  if (!res.ok) throw new Error(`Download da mídia falhou com HTTP ${res.status}.`);
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > MAX_MEDIA_BYTES) throw new Error('Arquivo de mídia grande demais para baixar no painel.');
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.byteLength === 0) throw new Error('Download da mídia devolveu arquivo vazio.');
  if (buffer.byteLength > MAX_MEDIA_BYTES) throw new Error('Arquivo de mídia grande demais para baixar no painel.');
  return {
    buffer,
    contentType: res.headers.get('content-type') || 'application/octet-stream',
    bytes: buffer.byteLength,
  };
}

function extensionFor(contentType: string, fallback: string): string {
  if (contentType.includes('mp4')) return 'mp4';
  if (contentType.includes('quicktime')) return 'mov';
  if (contentType.includes('png')) return 'png';
  if (contentType.includes('webp')) return 'webp';
  if (contentType.includes('jpeg') || contentType.includes('jpg')) return 'jpg';
  return fallback;
}

export interface StoredMedia {
  url: string;
  storedInBlob: boolean;
  bytes: number;
  contentType: string;
}

// Baixa o arquivo e, havendo Blob configurado, salva com URL estável.
// Sem Blob (ou se o Blob falhar), devolve a URL original do CDN — que
// expira, mas é melhor que nada e fica registrada como fallback.
export async function downloadAndStoreMedia(
  sourceUrl: string,
  shortcode: string,
  kind: 'video' | 'image',
): Promise<StoredMedia> {
  const file = await downloadMediaFile(sourceUrl);
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return { url: sourceUrl, storedInBlob: false, bytes: file.bytes, contentType: file.contentType };
  }
  const ext = extensionFor(file.contentType, kind === 'video' ? 'mp4' : 'jpg');
  const pathname = `instagram-media/${shortcode}${kind === 'image' ? '-capa' : ''}.${ext}`;
  try {
    const { url } = await put(pathname, file.buffer, {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: file.contentType,
    });
    return { url, storedInBlob: true, bytes: file.bytes, contentType: file.contentType };
  } catch {
    return { url: sourceUrl, storedInBlob: false, bytes: file.bytes, contentType: file.contentType };
  }
}

export function hasDownloadedMedia(video: Pick<Video, 'mediaType' | 'videoUrl' | 'thumbnailUrl'>): boolean {
  return video.mediaType === 'image' ? Boolean(video.thumbnailUrl) : Boolean(video.videoUrl);
}

export function primaryMediaUrl(video: Pick<Video, 'mediaType' | 'videoUrl' | 'thumbnailUrl'>): string | null {
  return video.mediaType === 'image' ? video.thumbnailUrl || video.videoUrl : video.videoUrl;
}

export interface EnsureMediaResult {
  ok: boolean;
  alreadyHadMedia: boolean;
  downloadedVideo: boolean;
  downloadedThumbnail: boolean;
  storedInBlob: boolean;
  bytes: number;
  error: string | null;
  attempts: ResolveAttempt[];
}

// Garante a mídia de um registro da biblioteca, mutando o objeto.
// Só marca status 'baixado' quando o arquivo principal existe de
// verdade (MP4 para vídeo, imagem para foto); capa sozinha não conta
// como vídeo baixado.
export async function ensureMediaForVideo(video: Video): Promise<EnsureMediaResult> {
  const base: EnsureMediaResult = {
    ok: false,
    alreadyHadMedia: false,
    downloadedVideo: false,
    downloadedThumbnail: false,
    storedInBlob: false,
    bytes: 0,
    error: null,
    attempts: [],
  };
  if (hasDownloadedMedia(video)) {
    if (video.status === 'na_fila' || video.status === 'erro') video.status = 'baixado';
    return { ...base, ok: true, alreadyHadMedia: true };
  }

  let resolved: ResolvedMedia;
  try {
    resolved = await resolveInstagramMedia(video.postUrl);
  } catch (e) {
    const attempts = e instanceof InstagramResolveError ? e.attempts : [];
    return { ...base, error: e instanceof Error ? e.message : String(e), attempts };
  }
  base.attempts = resolved.attempts;
  if (!video.caption && resolved.caption) video.caption = resolved.caption.slice(0, 5000);
  if ((!video.sourceUsername || video.sourceUsername === 'manual') && resolved.username) {
    video.sourceUsername = resolved.username;
  }
  if (resolved.mediaType === 'video') video.mediaType = 'video';

  try {
    if (resolved.videoUrl) {
      const stored = await downloadAndStoreMedia(resolved.videoUrl, resolved.shortcode, 'video');
      video.videoUrl = stored.url;
      video.mediaType = 'video';
      base.downloadedVideo = true;
      base.storedInBlob = stored.storedInBlob;
      base.bytes += stored.bytes;
    }
    if (resolved.thumbnailUrl && !video.thumbnailUrl) {
      try {
        const storedThumb = await downloadAndStoreMedia(resolved.thumbnailUrl, resolved.shortcode, 'image');
        video.thumbnailUrl = storedThumb.url;
        base.downloadedThumbnail = true;
        base.storedInBlob = base.storedInBlob || storedThumb.storedInBlob;
        base.bytes += storedThumb.bytes;
      } catch {
        // Capa é acessório: se falhar, guarda a URL do CDN mesmo assim.
        video.thumbnailUrl = resolved.thumbnailUrl;
      }
    }
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }

  if (hasDownloadedMedia(video)) {
    if (video.status !== 'postado') video.status = 'baixado';
    return { ...base, ok: true };
  }
  return {
    ...base,
    error:
      'O Instagram entregou só a capa deste conteúdo, sem o arquivo de vídeo. ' +
      'Sem uma sessão configurada (INSTAGRAM_SESSION_COOKIE na Vercel), o MP4 de reels ' +
      'nem sempre é exposto para download.',
  };
}
