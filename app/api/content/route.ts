import { NextResponse } from 'next/server';
import { loadDb, logActivity, nextId, saveDb, type Video } from '@/lib/db';
import { ensureMediaForVideo, extractShortcode, hasDownloadedMedia } from '@/lib/instagram';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Adiciona um conteúdo à biblioteca por link: o usuário cola o link do
// post do Instagram e o painel resolve e baixa a mídia automaticamente
// (lib/instagram.ts), salvando o arquivo no Blob quando configurado.
// Se mediaUrl for informado, usa ele direto. Se a resolução falhar, o
// item ainda é salvo como 'na_fila' (a verificação periódica tenta de
// novo) e a resposta traz downloadError com o motivo honesto.
// Colar um link que já está na biblioteca completa a mídia dele em vez
// de só devolver conflito.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const postUrl = String(body.postUrl ?? '').trim();
  let sourceUsername = String(body.sourceUsername ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!postUrl || !/^https?:\/\/.+/.test(postUrl)) {
    return NextResponse.json({ error: 'Cole um link válido do post do Instagram.' }, { status: 400 });
  }
  const db = await loadDb();
  const shortcode = extractShortcode(postUrl);
  const instagramPostId = String(
    body.instagramPostId ?? (shortcode ? `shortcode-${shortcode}` : `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
  );
  const existing = db.videos.find(
    (v) => v.instagramPostId === instagramPostId || v.postUrl === postUrl ||
      (shortcode !== null && extractShortcode(v.postUrl) === shortcode),
  );
  if (existing) {
    if (hasDownloadedMedia(existing)) {
      return NextResponse.json({ error: 'Esse conteúdo já está na biblioteca, com a mídia baixada.' }, { status: 409 });
    }
    const result = await ensureMediaForVideo(existing);
    await saveDb(db);
    return NextResponse.json(
      { ...existing, downloadError: result.ok ? null : result.error, attempts: result.attempts },
      { status: 200 },
    );
  }

  const mediaUrl = body.mediaUrl ?? body.videoUrl ?? body.thumbnailUrl ?? null;
  const declaredType = String(body.mediaType ?? '');
  const isImage =
    declaredType === 'image' ||
    /\.(png|jpe?g|webp)(\?|$)/i.test(String(mediaUrl ?? ''));
  const video: Video = {
    id: nextId(db.videos),
    instagramPostId,
    sourceUsername,
    postUrl,
    caption: String(body.caption ?? '').slice(0, 5000),
    mediaType: isImage ? 'image' : 'video',
    videoUrl: isImage ? null : (body.mediaUrl ?? body.videoUrl ?? null),
    thumbnailUrl: isImage ? (body.mediaUrl ?? body.thumbnailUrl ?? null) : (body.thumbnailUrl ?? null),
    profilePictureUrl: body.profilePictureUrl ?? null,
    likes: typeof body.likes === 'number' ? body.likes : null,
    comments: typeof body.comments === 'number' ? body.comments : null,
    postCreatedAt: body.postCreatedAt ?? null,
    status: 'na_fila',
    createdAt: new Date().toISOString(),
  };

  let downloadError: string | null = null;
  let attempts: unknown = undefined;
  if (!hasDownloadedMedia(video)) {
    const result = await ensureMediaForVideo(video);
    if (!result.ok) {
      downloadError = result.error;
      attempts = result.attempts;
    }
  }
  if (hasDownloadedMedia(video)) video.status = 'baixado';
  sourceUsername = video.sourceUsername;
  if (!sourceUsername) {
    return NextResponse.json(
      { error: 'Informe o @ do perfil dono do conteúdo (não consegui identificar pelo link).' },
      { status: 400 },
    );
  }
  db.videos.unshift(video);
  logActivity(
    db,
    'video',
    video.status === 'baixado'
      ? `Conteúdo de @${sourceUsername} adicionado por link, com mídia baixada (${video.mediaType === 'image' ? 'imagem' : 'MP4'}).`
      : `Conteúdo de @${sourceUsername} adicionado por link, aguardando download da mídia.`,
  );
  await saveDb(db);
  return NextResponse.json({ ...video, downloadError, attempts }, { status: 201 });
}
