import { NextResponse } from 'next/server';
import { loadDb, logActivity, nextId, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// GET /api/contacts?q=busca — lista os contatos salvos no painel
// (nome + número), com busca por nome, número ou grupo.
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get('q')?.trim().toLowerCase() || '';
  const db = await loadDb();
  const items = db.contacts
    .filter((c) => {
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.phone.includes(q.replace(/\D/g, '')) ||
        (c.groupName ?? '').toLowerCase().includes(q)
      );
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  return NextResponse.json({ count: items.length, contacts: items });
}

// POST /api/contacts { name, phone, groupName? } — cadastra um contato
// manualmente no painel. Sem duplicar o mesmo número no mesmo grupo.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim().slice(0, 100);
  const phone = String(body.phone ?? '').replace(/\D/g, '').slice(0, 20);
  const groupName = String(body.groupName ?? '').trim().slice(0, 80) || null;
  if (!name) return NextResponse.json({ error: 'Informe o nome do contato.' }, { status: 400 });
  if (phone.length < 8) return NextResponse.json({ error: 'Informe o número com DDD.' }, { status: 400 });
  const db = await loadDb();
  if (db.contacts.some((c) => c.phone === phone && (c.groupName ?? null) === groupName)) {
    return NextResponse.json({ error: 'Esse contato já está salvo.' }, { status: 409 });
  }
  const contact = {
    id: nextId(db.contacts),
    name,
    phone,
    source: 'manual' as const,
    groupName,
    createdAt: new Date().toISOString(),
  };
  db.contacts.push(contact);
  logActivity(db, 'contact', `Contato "${name}" (${phone}) salvo no painel.`);
  await saveDb(db);
  return NextResponse.json(contact, { status: 201 });
}
