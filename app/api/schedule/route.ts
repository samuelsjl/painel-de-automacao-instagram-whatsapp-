import { NextResponse } from 'next/server';
import { loadDb, logActivity, nextId, saveDb, type ScheduledPost } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const db = await loadDb();
  return NextResponse.json(db.scheduledPosts);
}

// Agenda a postagem de vários itens em vários horários e grupos.
// body: { videoIds: number[], groupIds: number[], times: string[] (ISO) }
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const videoIds: number[] = Array.isArray(body.videoIds) ? body.videoIds.map(Number) : [];
  const groupIds: number[] = Array.isArray(body.groupIds) ? body.groupIds.map(Number) : [];
  const times: string[] = Array.isArray(body.times) ? body.times : [];
  if (videoIds.length === 0) return NextResponse.json({ error: 'Selecione ao menos 1 conteúdo.' }, { status: 400 });
  if (groupIds.length === 0) return NextResponse.json({ error: 'Selecione ao menos 1 grupo.' }, { status: 400 });
  if (times.length === 0) return NextResponse.json({ error: 'Informe ao menos 1 horário.' }, { status: 400 });
  const db = await loadDb();
  const validVideos = db.videos.filter((v) => videoIds.includes(v.id));
  const validGroups = db.groups.filter((g) => groupIds.includes(g.id) && g.enabled);
  if (validVideos.length === 0) return NextResponse.json({ error: 'Nenhum conteúdo selecionado foi encontrado.' }, { status: 404 });
  if (validGroups.length === 0) return NextResponse.json({ error: 'Nenhum grupo selecionado está ativo.' }, { status: 404 });
  const created: ScheduledPost[] = [];
  for (const video of validVideos) {
    for (const t of times) {
      const scheduledAt = new Date(t);
      if (Number.isNaN(scheduledAt.getTime())) continue;
      created.push({
        id: nextId([...db.scheduledPosts, ...created]),
        videoId: video.id,
        groupIds: validGroups.map((g) => g.id),
        scheduledAt: scheduledAt.toISOString(),
        status: 'agendado' as const,
        createdAt: new Date().toISOString(),
      });
    }
  }
  if (created.length === 0) return NextResponse.json({ error: 'Nenhum horário válido.' }, { status: 400 });
  db.scheduledPosts.push(...created);
  logActivity(db, 'schedule', `${created.length} postagem(ns) agendada(s): ${validVideos.length} conteúdo(s) em ${times.length} horário(s) para ${validGroups.length} grupo(s).`);
  await saveDb(db);
  return NextResponse.json({ created: created.length, scheduled: created }, { status: 201 });
}
