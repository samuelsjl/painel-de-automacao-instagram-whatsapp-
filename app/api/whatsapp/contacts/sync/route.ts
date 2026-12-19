import { NextResponse } from 'next/server';
import { loadDb, saveDb } from '@/lib/db';
import { syncWhatsappGroups, whatsappErrorMessage } from '@/lib/whatsapp-channel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// POST /api/whatsapp/contacts/sync — sincroniza os grupos da conta
// do WhatsApp conectado com o painel (grupo novo entra pausado).
// Mantido por compatibilidade; o botão do painel usa
// /api/groups/sync, que faz o mesmo.
export async function POST() {
  const db = await loadDb();
  try {
    const result = await syncWhatsappGroups(db);
    await saveDb(db);
    if (!result.connected) {
      return NextResponse.json(
        { error: 'WhatsApp ainda não está conectado. Conecte em Conexões para sincronizar os grupos.' },
        { status: 409 },
      );
    }
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: whatsappErrorMessage(e) }, { status: 502 });
  }
}
