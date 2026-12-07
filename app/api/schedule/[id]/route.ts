import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// Cancela (status=cancelado) ou reativa um agendamento.
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const body = await req.json().catch(() => ({}));
  const db = await loadDb();
  const item = db.scheduledPosts.find((s) => s.id === id);
  if (!item) return NextResponse.json({ error: 'Agendamento não encontrado.' }, { status: 404 });
  if (body.status === 'cancelado' || body.status === 'agendado') {
    item.status = body.status;
    logActivity(db, 'schedule', `Agendamento #${id} ${body.status === 'cancelado' ? 'cancelado' : 'reativado'}.`);
  } else {
    return NextResponse.json({ error: 'Status inválido.' }, { status: 400 });
  }
  await saveDb(db);
  return NextResponse.json(item);
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const db = await loadDb();
  const idx = db.scheduledPosts.findIndex((s) => s.id === id);
  if (idx < 0) return NextResponse.json({ error: 'Agendamento não encontrado.' }, { status: 404 });
  db.scheduledPosts.splice(idx, 1);
  logActivity(db, 'schedule', `Agendamento #${id} removido.`);
  await saveDb(db);
  return NextResponse.json({ ok: true });
}
