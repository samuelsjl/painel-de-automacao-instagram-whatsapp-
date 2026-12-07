import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// Inicia o pareamento do WhatsApp dentro do painel.
// O código de 8 caracteres / QR Code é gerado pela sessão do WhatsApp Web.
// Neste app standalone, a geração é registrada e o status vai para
// "aguardando_pareamento"; o agente de pareamento (o mesmo que alimenta
// este painel) grava o código/QR via POST /api/whatsapp/code.
// Sem chave, sem API paga — só a sessão do WhatsApp Web.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const method = body.method === 'phone' ? 'phone' : 'qr';
  const db = await loadDb();
  db.settings.whatsappPairingMethod = method;
  db.settings.whatsappStatus = 'aguardando_pareamento';
  if (method === 'phone') {
    const phone = String(body.phone ?? db.settings.whatsappPhone ?? '').replace(/\D/g, '').slice(0, 20);
    if (phone.length < 8) return NextResponse.json({ error: 'Informe o número de WhatsApp com DDD.' }, { status: 400 });
    db.settings.whatsappPhone = phone;
    db.settings.whatsappPhoneCode = null;
    db.settings.whatsappPhoneCodeAt = null;
    logActivity(db, 'whatsapp', 'Pareamento por número iniciado pelo painel — gerando código de 8 caracteres.');
  } else {
    db.settings.whatsappQrUrl = null;
    db.settings.whatsappQrAt = null;
    logActivity(db, 'whatsapp', 'Pareamento iniciado pelo painel — gerando o QR Code do WhatsApp Web.');
  }
  await saveDb(db);
  return NextResponse.json({
    method,
    status: 'aguardando_pareamento',
    message: 'Gerando... o código/QR aparece aqui mesmo, nesta seção, em alguns segundos. Deixe esta tela aberta.',
  });
}
