import { NextResponse } from 'next/server';
import { loadDb, logActivity, nextId, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

function cleanUsername(raw: unknown): string {
  return String(raw ?? '').trim().replace(/^@/, '').toLowerCase();
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const username = cleanUsername(body.username);
  if (!username || username.length > 40 || !/^[a-z0-9._]+$/.test(username)) {
    return NextResponse.json({ error: 'Informe um @ válido do Instagram.' }, { status: 400 });
  }
  const db = await loadDb();
  if (db.profiles.some((p) => p.username === username)) {
    return NextResponse.json({ error: 'Esse @ já está sendo monitorado.' }, { status: 409 });
  }
  const profile = {
    id: nextId(db.profiles),
    username,
    enabled: true,
    includeReels: true,
    includeStories: true,
    includeVideoPosts: true,
    createdAt: new Date().toISOString(),
  };
  db.profiles.push(profile);
  logActivity(db, 'profile', `Perfil @${username} adicionado ao monitoramento.`);
  await saveDb(db);
  return NextResponse.json(profile, { status: 201 });
}
