import { NextResponse } from 'next/server';
import { loadDb, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// DELETE /api/activity — apaga TODO o histórico de atividades.
// Não registra uma nova entrada no log (o objetivo é deixar o
// histórico vazio) e não toca em perfis, grupos, vídeos, contatos
// nem agendamentos.
export async function DELETE() {
  const db = await loadDb();
  const removed = db.activity.length;
  db.activity = [];
  await saveDb(db);
  return NextResponse.json({ ok: true, removed });
}
