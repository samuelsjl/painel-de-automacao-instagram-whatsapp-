import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

const STATUSES = ['baixado', 'na_fila', 'postado', 'erro'] as const;

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const body = await req.json().catch(() => ({}));
  if (!STATUSES.includes(body.status)) {
    return NextResponse.json({ error: 'Status inválido.' }, { status: 400 });
  }
  const db = await loadDb();
  const video = db.videos.find((v) => v.id === id);
  if (!video) return NextResponse.json({ error: 'Vídeo não encontrado.' }, { status: 404 });
  video.status = body.status;
  logActivity(db, 'video', `Vídeo de @${video.sourceUsername} marcado como ${body.status}.`);
  await saveDb(db);
  return NextResponse.json(video);
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const db = await loadDb();
  const idx = db.videos.findIndex((v) => v.id === id);
  if (idx < 0) return NextResponse.json({ error: 'Vídeo não encontrado.' }, { status: 404 });
  db.videos.splice(idx, 1);
  await saveDb(db);
  return NextResponse.json({ ok: true });
}
