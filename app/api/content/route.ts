import { NextResponse } from 'next/server';
import { loadDb, logActivity, nextId, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// Adiciona um conteúdo à biblioteca por link: o usuário cola o link do
// post do Instagram e o sistema já cria a postagem (vídeo MP4 ou imagem
// PNG, com descrição e link). A mídia (videoUrl/thumbnailUrl) pode ser
// informada junto; sem ela, o item fica salvo com o link e a legenda e
// pode ser completado depois pelo agente de download.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const postUrl = String(body.postUrl ?? '').trim();
  const sourceUsername = String(body.sourceUsername ?? '').trim().replace(/^@/, '').toLowerCase();
  if (!postUrl || !/^https?:\/\/.+/.test(postUrl)) {
    return NextResponse.json({ error: 'Cole um link válido do post do Instagram.' }, { status: 400 });
  }
  if (!sourceUsername) {
    return NextResponse.json({ error: 'Informe o @ do perfil dono do conteúdo.' }, { status: 400 });
  }
  const mediaType = String(body.mediaType ?? 'video');
  const isImage = mediaType === 'image' || /\.(png|jpe?g|webp)(\?|$)/i.test(String(body.mediaUrl ?? ''));
  const db = await loadDb();
  const instagramPostId = String(
    body.instagramPostId ?? `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  if (db.videos.some((v) => v.instagramPostId === instagramPostId || v.postUrl === postUrl)) {
    return NextResponse.json({ error: 'Esse conteúdo já está na biblioteca.' }, { status: 409 });
  }
  const video = {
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
    status: 'baixado' as const,
    createdAt: new Date().toISOString(),
  };
  db.videos.unshift(video);
  logActivity(db, 'video', `Conteúdo de @${sourceUsername} adicionado à biblioteca por link (${video.mediaType === 'image' ? 'PNG' : 'MP4'}).`);
  await saveDb(db);
  return NextResponse.json(video, { status: 201 });
}
