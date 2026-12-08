import { NextResponse } from 'next/server';
import { loadDb, logActivity, nextId, saveDb } from '@/lib/db';
import { pairingErrorMessage, syncWhatsAppContacts } from '@/lib/wa-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// POST /api/whatsapp/contacts/sync — depois que o WhatsApp está
// conectado, lê os grupos da conta e salva os contatos dos grupos
// (nome + número de cada participante) e os próprios grupos no painel.
// Grupos novos entram como pausados: o Samuel ativa só os que quer
// usar como destino de postagem. Sem pareamento, devolve 409.
export async function POST() {
  const db = await loadDb();
  try {
    const { connected, groups, contacts } = await syncWhatsAppContacts();
    if (!connected) {
      return NextResponse.json(
        { error: 'WhatsApp ainda não está conectado. Faça o pareamento em Conexões para sincronizar os contatos.' },
        { status: 409 },
      );
    }
    let addedContacts = 0;
    let addedGroups = 0;
    for (const g of groups) {
      if (!db.groups.some((x) => x.name.toLowerCase() === g.name.toLowerCase())) {
        db.groups.push({ id: nextId(db.groups), name: g.name, enabled: false, createdAt: new Date().toISOString() });
        addedGroups++;
      }
    }
    for (const c of contacts) {
      if (db.contacts.some((x) => x.phone === c.phone && (x.groupName ?? null) === c.groupName)) continue;
      db.contacts.push({
        id: nextId(db.contacts),
        name: c.name,
        phone: c.phone,
        source: 'grupo',
        groupName: c.groupName,
        createdAt: new Date().toISOString(),
      });
      addedContacts++;
    }
    logActivity(
      db,
      'contact',
      `Contatos sincronizados do WhatsApp: ${groups.length} grupo(s), ${contacts.length} contato(s) encontrado(s), ${addedContacts} novo(s) salvo(s), ${addedGroups} grupo(s) novo(s) cadastrado(s) como pausado(s).`,
    );
    await saveDb(db);
    return NextResponse.json({
      groupsFound: groups.length,
      contactsFound: contacts.length,
      addedContacts,
      addedGroups,
      groups: groups.map((g) => g.name),
    });
  } catch (e) {
    return NextResponse.json({ error: pairingErrorMessage(e) }, { status: 502 });
  }
}
