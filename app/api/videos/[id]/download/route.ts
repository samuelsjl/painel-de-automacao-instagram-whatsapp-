import { NextResponse } from 'next/server';
import { loadDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// Download manual de um conteúdo da biblioteca (PNG para imagem,
// MP4 para vídeo). Redireciona para a mídia original.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const db = await loadDb();
  const video = db.videos.find((v) => v.id === id);
  if (!video) return NextResponse.json({ error: 'Conteúdo não encontrado.' }, { status: 404 });
  const url = video.videoUrl || video.thumbnailUrl;
  if (!url) {
    return NextResponse.json(
      { error: 'Este conteúdo ainda não tem arquivo de mídia baixado. O agente de download precisa baixar o vídeo/imagem do link original primeiro.' },
      { status: 409 },
    );
  }
  return NextResponse.redirect(url);
}
