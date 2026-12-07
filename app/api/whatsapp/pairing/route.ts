import { NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { loadDb, logActivity, saveDb } from '@/lib/db';
import {
  checkWhatsAppConnection,
  pairingErrorMessage,
  requestPairingCode,
} from '@/lib/whatsapp';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Gera o código real de pareamento do WhatsApp Web por número de
// telefone, dentro do painel da Vercel. O código vem do servidor do
// WhatsApp (via Baileys): a rota pede o código, salva ele no banco
// com a expiração e devolve na hora — sem depender do agente do Muse
// nem de navegador. Em segundo plano, o socket fica aberto esperando
// o Samuel digitar o código no celular; quando ele digita, o painel
// marca "conectado" sozinho.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const method = body.method === 'phone' ? 'phone' : 'qr';
  const db = await loadDb();
  db.settings.whatsappPairingMethod = method;
  db.settings.whatsappStatus = 'aguardando_pareamento';

  if (method === 'qr') {
    db.settings.whatsappQrUrl = null;
    db.settings.whatsappQrAt = null;
    logActivity(db, 'whatsapp', 'Pareamento iniciado pelo painel — gerando o QR Code do WhatsApp Web.');
    await saveDb(db);
    return NextResponse.json({
      method,
      status: 'aguardando_pareamento',
      message: 'O QR Code do WhatsApp Web ainda depende da sessão do agente. Use o pareamento por código, que gera na hora aqui mesmo.',
    });
  }

  const phone = String(body.phone ?? db.settings.whatsappPhone ?? '').replace(/\D/g, '').slice(0, 20);
  if (phone.length < 8) {
    return NextResponse.json({ error: 'Informe o número de WhatsApp com DDD.' }, { status: 400 });
  }
  db.settings.whatsappPhone = phone;
  // Se já estiver pareado, não gera código novo à toa.
  try {
    const already = await checkWhatsAppConnection(10_000);
    if (already.connected) {
      db.settings.whatsappStatus = 'conectado';
      db.settings.whatsappPhoneCode = null;
      db.settings.whatsappPhoneCodeAt = null;
      db.settings.whatsappPhoneCodeExpiresAt = null;
      logActivity(db, 'whatsapp', 'WhatsApp já estava pareado — conexão confirmada.');
      await saveDb(db);
      return NextResponse.json({ method, status: 'conectado', message: 'WhatsApp já está pareado.' });
    }
  } catch {
    // Segue para gerar o código normalmente.
  }

  db.settings.whatsappPhoneCode = null;
  db.settings.whatsappPhoneCodeAt = null;
  db.settings.whatsappPhoneCodeExpiresAt = null;
  logActivity(db, 'whatsapp', 'Pareamento por número iniciado pelo painel — gerando código de 8 caracteres.');
  await saveDb(db);

  try {
    const { code, expiresAt, watch } = await requestPairingCode(phone);
    const db2 = await loadDb();
    db2.settings.whatsappPhoneCode = code;
    db2.settings.whatsappPhoneCodeAt = new Date().toISOString();
    db2.settings.whatsappPhoneCodeExpiresAt = expiresAt;
    db2.settings.whatsappStatus = 'aguardando_pareamento';
    logActivity(db2, 'whatsapp', 'Código de pareamento por número disponível no painel.');
    await saveDb(db2);

    // Em segundo plano, espera o Samuel digitar o código no celular.
    waitUntil(
      (async () => {
        try {
          await new Promise<void>((resolve) => {
            watch(async () => {
              const fresh = await loadDb();
              fresh.settings.whatsappStatus = 'conectado';
              fresh.settings.whatsappPhoneCode = null;
              fresh.settings.whatsappPhoneCodeAt = null;
              fresh.settings.whatsappPhoneCodeExpiresAt = null;
              logActivity(fresh, 'whatsapp', 'WhatsApp pareado e pronto para postar nos grupos.');
              await saveDb(fresh);
              resolve();
            });
            // Segurança: resolve de qualquer forma após o prazo do código.
            setTimeout(resolve, 115_000);
          });
        } catch {
          // Observador de fundo nunca derruba a resposta.
        }
      })(),
    );

    return NextResponse.json({
      method,
      status: 'aguardando_pareamento',
      code,
      expiresAt,
      message: 'Código gerado. Digite agora no WhatsApp, em Aparelhos conectados → Conectar um aparelho → Conectar com número de telefone.',
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'ALREADY_CONNECTED') {
      const db3 = await loadDb();
      db3.settings.whatsappStatus = 'conectado';
      db3.settings.whatsappPhoneCode = null;
      db3.settings.whatsappPhoneCodeAt = null;
      db3.settings.whatsappPhoneCodeExpiresAt = null;
      logActivity(db3, 'whatsapp', 'WhatsApp já estava pareado — conexão confirmada.');
      await saveDb(db3);
      return NextResponse.json({ method, status: 'conectado', message: 'WhatsApp já está pareado.' });
    }
    const db3 = await loadDb();
    logActivity(db3, 'whatsapp', `Falha ao gerar o código de pareamento: ${pairingErrorMessage(e)}`);
    await saveDb(db3);
    return NextResponse.json({ error: pairingErrorMessage(e) }, { status: 502 });
  }
}
