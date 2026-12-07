import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// DELETE /api/contacts/:id — remove um contato salvo no painel.
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  const db = await loadDb();
  const idx = db.contacts.findIndex((c) => c.id === id);
  if (idx < 0) return NextResponse.json({ error: 'Contato não encontrado.' }, { status: 404 });
  const [removed] = db.contacts.splice(idx, 1);
  logActivity(db, 'contact', `Contato "${removed.name}" (${removed.phone}) removido do painel.`);
  await saveDb(db);
  return NextResponse.json({ ok: true, removed: removed.id });
}
