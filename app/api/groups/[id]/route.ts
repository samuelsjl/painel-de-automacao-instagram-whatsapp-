import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const body = await req.json().catch(() => ({}));
  const db = await loadDb();
  const group = db.groups.find((g) => g.id === id);
  if (!group) return NextResponse.json({ error: 'Grupo não encontrado.' }, { status: 404 });
  if (typeof body.enabled === 'boolean') group.enabled = body.enabled;
  if (typeof body.captureFrom === 'boolean') group.captureFrom = body.captureFrom;
  logActivity(
    db,
    'group',
    typeof body.captureFrom === 'boolean'
      ? `Captura automática de vídeos do grupo "${group.name}" ${group.captureFrom ? 'ligada' : 'desligada'}.`
      : `Grupo "${group.name}" ${group.enabled ? 'ativado' : 'pausado'}.`,
  );
  await saveDb(db);
  return NextResponse.json(group);
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const db = await loadDb();
  const idx = db.groups.findIndex((g) => g.id === id);
  if (idx < 0) return NextResponse.json({ error: 'Grupo não encontrado.' }, { status: 404 });
  const [removed] = db.groups.splice(idx, 1);
  logActivity(db, 'group', `Grupo "${removed.name}" removido.`);
  await saveDb(db);
  return NextResponse.json({ ok: true });
}
