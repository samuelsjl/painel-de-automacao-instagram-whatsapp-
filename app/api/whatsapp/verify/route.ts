import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';
import { checkWhatsAppConnection, clearWhatsAppAuth } from '@/lib/whatsapp';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// "Verificar conexão": reconecta com as credenciais persistidas e diz
// se o WhatsApp aceitou o pareamento (ou seja, se o Samuel já digitou
// o código no celular). Se a sessão tiver caído (logout), limpa as
// credenciais para permitir gerar um código novo do zero.
export async function POST() {
  const db = await loadDb();
  try {
    // 15 s por tentativa: checkWhatsAppConnection já faz até 2
    // tentativas (a 2ª cobre o reinício pós-pareamento), então 30 s
    // por tentativa estouraria o limite de 60 s da função.
    const { connected, loggedOut } = await checkWhatsAppConnection(15_000);
    console.log(`[whatsapp] verify: connected=${connected} loggedOut=${loggedOut}`);
    if (connected) {
      db.settings.whatsappStatus = 'conectado';
      db.settings.whatsappPhoneCode = null;
      db.settings.whatsappPhoneCodeAt = null;
      db.settings.whatsappPhoneCodeExpiresAt = null;
      logActivity(db, 'whatsapp', 'Conexão do WhatsApp confirmada — pareado e pronto para postar nos grupos.');
      await saveDb(db);
      return NextResponse.json({ connected: true, status: 'conectado', message: 'WhatsApp conectado.' });
    }
    if (loggedOut) {
      await clearWhatsAppAuth();
      db.settings.whatsappStatus = 'desconectado';
      logActivity(db, 'whatsapp', 'Sessão do WhatsApp caiu (logout). Gere um código novo para parear de novo.');
      await saveDb(db);
      return NextResponse.json({
        connected: false,
        status: 'desconectado',
        message: 'A sessão do WhatsApp caiu. Gere um código novo para parear de novo.',
      });
    }
    db.settings.whatsappStatus = 'aguardando_pareamento';
    await saveDb(db);
    return NextResponse.json({
      connected: false,
      status: 'aguardando_pareamento',
      message: 'Ainda não pareado. Digite o código no WhatsApp do celular e toque em "Verificar conexão" de novo.',
    });
  } catch {
    return NextResponse.json(
      { connected: false, error: 'Não consegui falar com o WhatsApp agora. Tente verificar de novo.' },
      { status: 502 },
    );
  }
}
