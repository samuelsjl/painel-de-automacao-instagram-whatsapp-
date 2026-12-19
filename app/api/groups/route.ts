import { NextResponse } from 'next/server';
import { loadDb, logActivity, nextId, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim();
  if (!name || name.length > 80) {
    return NextResponse.json({ error: 'Informe o nome exato do grupo de WhatsApp.' }, { status: 400 });
  }
  const db = await loadDb();
  if (db.groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
    return NextResponse.json({ error: 'Esse grupo já está cadastrado.' }, { status: 409 });
  }
  const group = { id: nextId(db.groups), name, enabled: true, jid: null, captureFrom: false, createdAt: new Date().toISOString() };
  db.groups.push(group);
  logActivity(db, 'group', `Grupo "${name}" adicionado como destino.`);
  await saveDb(db);
  return NextResponse.json(group, { status: 201 });
}
