import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// Ponto de integração do agente de pareamento: grava o código de 8
// caracteres (ou o QR) capturado na sessão do WhatsApp Web e marca o
// WhatsApp como conectado quando a sessão já estava logada.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const db = await loadDb();
  if (body.alreadyConnected === true) {
    db.settings.whatsappStatus = 'conectado';
    logActivity(db, 'whatsapp', 'WhatsApp pareado e pronto para postar nos grupos.');
  } else if (typeof body.phoneCode === 'string' && body.phoneCode.trim()) {
    db.settings.whatsappPhoneCode = body.phoneCode.trim().toUpperCase();
    db.settings.whatsappPhoneCodeAt = new Date().toISOString();
    db.settings.whatsappStatus = 'aguardando_pareamento';
    logActivity(db, 'whatsapp', 'Código de pareamento por número disponível no painel.');
  } else if (typeof body.qrUrl === 'string' && body.qrUrl.trim()) {
    db.settings.whatsappQrUrl = body.qrUrl.trim();
    db.settings.whatsappQrAt = new Date().toISOString();
    db.settings.whatsappStatus = 'aguardando_pareamento';
    logActivity(db, 'whatsapp', 'QR Code do WhatsApp Web disponível no painel para leitura.');
  } else {
    return NextResponse.json({ error: 'Informe phoneCode, qrUrl ou alreadyConnected.' }, { status: 400 });
  }
  await saveDb(db);
  return NextResponse.json(db.settings);
}
