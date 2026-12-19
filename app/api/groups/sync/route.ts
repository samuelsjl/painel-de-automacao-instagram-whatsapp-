import { NextResponse } from 'next/server';
import { loadDb, saveDb } from '@/lib/db';
import { syncWhatsappGroups, whatsappErrorMessage } from '@/lib/whatsapp-channel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// POST /api/groups/sync — lê os grupos da conta do WhatsApp
// conectado e cadastra os novos no painel como pausados; o dono
// ativa só os que quer usar como destino. Sem conexão, 409.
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
