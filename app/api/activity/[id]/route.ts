import { NextResponse } from 'next/server';
import { loadDb, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// DELETE /api/activity/:id — remove uma atividade individual do
// histórico. Não registra uma nova entrada no log.
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const db = await loadDb();
  const idx = db.activity.findIndex((a) => a.id === id);
  if (idx < 0) return NextResponse.json({ error: 'Atividade não encontrada.' }, { status: 404 });
  db.activity.splice(idx, 1);
  await saveDb(db);
  return NextResponse.json({ ok: true, removed: id });
}
