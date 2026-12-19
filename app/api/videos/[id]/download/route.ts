import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';
import { ensureMediaForVideo, hasDownloadedMedia, primaryMediaUrl } from '@/lib/instagram';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Download manual de um conteúdo da biblioteca (PNG/JPG para imagem,
// MP4 para vídeo). Se o arquivo ainda não estiver salvo, resolve e
// baixa a mídia do Instagram na hora (lib/instagram.ts), guarda a URL
// estável no registro e redireciona para ela. Só devolve erro quando
// a resolução/download falha de verdade — com o motivo e as tentativas.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const db = await loadDb();
  const video = db.videos.find((v) => v.id === id);
  if (!video) return NextResponse.json({ error: 'Conteúdo não encontrado.' }, { status: 404 });

  if (!hasDownloadedMedia(video)) {
    const result = await ensureMediaForVideo(video);
    // Salva mesmo em falha parcial (ex.: capa baixada, MP4 não exposto)
    // para o feed aproveitar a miniatura e não repetir o trabalho.
    if (result.downloadedVideo || result.downloadedThumbnail) {
      logActivity(
        db,
        'video',
        result.ok
          ? `Mídia de @${video.sourceUsername} baixada do Instagram (${result.bytes} bytes${result.storedInBlob ? ', salva no Blob' : ''}).`
          : `Capa de @${video.sourceUsername} baixada, mas o arquivo de vídeo não foi entregue pelo Instagram.`,
      );
      await saveDb(db);
    }
    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error || 'Não consegui baixar a mídia deste conteúdo agora.',
          attempts: result.attempts,
          thumbnailUrl: video.thumbnailUrl,
        },
        { status: 502 },
      );
    }
  }

  const url = primaryMediaUrl(video);
  if (!url) {
    return NextResponse.json(
      { error: 'Este conteúdo ainda não tem arquivo de mídia baixado.' },
      { status: 409 },
    );
  }
  return NextResponse.redirect(url);
}
