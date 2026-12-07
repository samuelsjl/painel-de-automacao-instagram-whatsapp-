import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const body = await req.json().catch(() => ({}));
  const db = await loadDb();
  const profile = db.profiles.find((p) => p.id === id);
  if (!profile) return NextResponse.json({ error: 'Perfil não encontrado.' }, { status: 404 });
  if (typeof body.enabled === 'boolean') profile.enabled = body.enabled;
  if (typeof body.includeReels === 'boolean') profile.includeReels = body.includeReels;
  if (typeof body.includeStories === 'boolean') profile.includeStories = body.includeStories;
  if (typeof body.includeVideoPosts === 'boolean') profile.includeVideoPosts = body.includeVideoPosts;
  logActivity(db, 'profile', `Perfil @${profile.username} atualizado.`);
  await saveDb(db);
  return NextResponse.json(profile);
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const db = await loadDb();
  const idx = db.profiles.findIndex((p) => p.id === id);
  if (idx < 0) return NextResponse.json({ error: 'Perfil não encontrado.' }, { status: 404 });
  const [removed] = db.profiles.splice(idx, 1);
  logActivity(db, 'profile', `Perfil @${removed.username} removido do monitoramento.`);
  await saveDb(db);
  return NextResponse.json({ ok: true });
}
