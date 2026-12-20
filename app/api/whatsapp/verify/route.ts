import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';
import { clearWhatsappGroups, refreshWhatsappStatus, whatsappChannelConfigured } from '@/lib/whatsapp-channel';
import { checkWhatsAppConnection, clearWhatsAppAuth } from '@/lib/wa-service';
import { formatWhatsappNumber } from '@/lib/phone';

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
      const connectedNumber = connected ? db.settings.whatsappPhone : null;
      const formatted = formatWhatsappNumber(connectedNumber);
      return NextResponse.json({
        connected,
        status: db.settings.whatsappStatus,
        connectedNumber,
        message: connected
          ? formatted
            ? `WhatsApp conectado: ${formatted}.`
            : 'WhatsApp conectado.'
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
      return NextResponse.json({ connected: true, status: 'conectado', connectedNumber: db.settings.whatsappPhone, message: 'WhatsApp conectado.' });
    }
    if (loggedOut) {
      await clearWhatsAppAuth().catch(() => undefined);
      db.settings.whatsappStatus = 'desconectado';
      db.settings.whatsappPhone = null;
      db.settings.whatsappPhoneCode = null;
      db.settings.whatsappPhoneCodeAt = null;
      db.settings.whatsappPhoneCodeExpiresAt = null;
      // Sessão encerrada = grupos somem do painel, igual à
      // desconexão manual. Conteúdos/perfis ficam.
      const removedGroups = clearWhatsappGroups(db);
      logActivity(
        db,
        'whatsapp',
        removedGroups > 0
          ? `Sessão do WhatsApp encerrada. ${removedGroups} grupo(s) removido(s) do painel.`
          : 'Sessão do WhatsApp encerrada.',
      );
      await saveDb(db);
      return NextResponse.json({
        connected: false,
        status: 'desconectado',
        connectedNumber: null,
        message: 'A sessão do WhatsApp caiu. Gere um QR Code novo para conectar de novo.',
      });
    }
    db.settings.whatsappStatus = 'aguardando_pareamento';
    await saveDb(db);
    return NextResponse.json({
      connected: false,
      status: 'aguardando_pareamento',
      connectedNumber: null,
      message: 'Ainda não conectado. Escaneie o QR Code com o WhatsApp do celular e toque em "Verificar conexão" de novo.',
    });
  } catch {
    return NextResponse.json(
      { connected: false, error: 'Não consegui falar com o WhatsApp agora. Tente verificar de novo.' },
      { status: 502 },
    );
  }
}
