import { NextResponse } from 'next/server';
import { evolutionConfigured, evolutionErrorMessage, getEvolutionStatus } from '@/lib/evolution';
import { loadDb, saveDb } from '@/lib/db';
import { refreshWhatsappStatus } from '@/lib/whatsapp-channel';

export const dynamic = 'force-dynamic';

// Estado da conexão do WhatsApp para a aba Conexões: se está
// pronta, se a sessão existe e se está conectada (state "open").
// Também atualiza o status guardado no painel. Sem configuração,
// devolve configured: false em vez de erro.
export async function GET() {
  try {
    if (!evolutionConfigured()) {
      return NextResponse.json({
        configured: false,
        instance: 'samuel',
        instanceExists: null,
        state: 'unknown',
        connected: false,
        connectedNumber: null,
        message: 'A conexão do WhatsApp ainda não está pronta.',
      });
    }
    const status = await getEvolutionStatus();
    // O status guardado no painel acompanha o estado real.
    const db = await loadDb();
    const before = db.settings.whatsappStatus;
    const beforePhone = db.settings.whatsappPhone;
    await refreshWhatsappStatus(db);
    if (db.settings.whatsappStatus !== before || db.settings.whatsappPhone !== beforePhone) await saveDb(db);
    return NextResponse.json({
      ...status,
      whatsappStatus: db.settings.whatsappStatus,
      connectedNumber: status.connected ? (status.connectedNumber ?? db.settings.whatsappPhone) : null,
    });
  } catch (e) {
    return NextResponse.json({ error: evolutionErrorMessage(e) }, { status: 502 });
  }
}
