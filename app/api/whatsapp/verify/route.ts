import { NextResponse } from 'next/server';
import { loadDb, saveDb } from '@/lib/db';
import { refreshWhatsappStatus, whatsappChannelConfigured } from '@/lib/whatsapp-channel';
import { checkWhatsAppConnection, clearWhatsAppAuth } from '@/lib/wa-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// "Verificar conexão": confere o estado real do WhatsApp e atualiza
// o painel. Não marca como conectado sem confirmar.
export async function POST() {
  const db = await loadDb();
  try {
    if (whatsappChannelConfigured()) {
      const connected = await refreshWhatsappStatus(db);
      await saveDb(db);
      return NextResponse.json({
        connected,
        status: db.settings.whatsappStatus,
        message: connected
          ? 'WhatsApp conectado.'
          : 'Ainda não conectado. Escaneie o QR Code com o WhatsApp do celular e toque em "Verificar conexão" de novo.',
      });
    }
    // Fallback silencioso (serviço de conexão não configurado).
    const { connected, loggedOut } = await checkWhatsAppConnection(15_000);
    if (connected) {
      db.settings.whatsappStatus = 'conectado';
      db.settings.whatsappPhoneCode = null;
      db.settings.whatsappPhoneCodeAt = null;
      db.settings.whatsappPhoneCodeExpiresAt = null;
      await saveDb(db);
      return NextResponse.json({ connected: true, status: 'conectado', message: 'WhatsApp conectado.' });
    }
    if (loggedOut) {
      await clearWhatsAppAuth().catch(() => undefined);
      db.settings.whatsappStatus = 'desconectado';
      db.settings.whatsappPhoneCode = null;
      db.settings.whatsappPhoneCodeAt = null;
      db.settings.whatsappPhoneCodeExpiresAt = null;
      await saveDb(db);
      return NextResponse.json({
        connected: false,
        status: 'desconectado',
        message: 'A sessão do WhatsApp caiu. Gere um QR Code novo para conectar de novo.',
      });
    }
    db.settings.whatsappStatus = 'aguardando_pareamento';
    await saveDb(db);
    return NextResponse.json({
      connected: false,
      status: 'aguardando_pareamento',
      message: 'Ainda não conectado. Escaneie o QR Code com o WhatsApp do celular e toque em "Verificar conexão" de novo.',
    });
  } catch {
    return NextResponse.json(
      { connected: false, error: 'Não consegui falar com o WhatsApp agora. Tente verificar de novo.' },
      { status: 502 },
    );
  }
}
