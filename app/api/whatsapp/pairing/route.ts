import { NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { loadDb, logActivity, saveDb } from '@/lib/db';
import { pairingErrorMessage, pairingIdentityMatches, requestPairingCode } from '@/lib/wa-service';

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
  // Sem pré-checagem de conexão aqui: ela abriria um segundo socket
  // do WhatsApp e custava segundos — o requestPairingCode já detecta
  // credenciais registradas e devolve ALREADY_CONNECTED/REGISTERED.
  //
  // CORREÇÃO (2026-12-07): se já existe um código ainda válido (mais
  // de 15 s restantes), devolve ELE em vez de gerar outro. Gerar um
  // código novo descarta a identidade do anterior — então um segundo
  // clique em "Gerar código" invalidava o código que o Samuel já
  // tinha copiado, e o código colado dentro do tempo não conectava.
  const existingCode = db.settings.whatsappPhoneCode;
  const existingExpiresAt = db.settings.whatsappPhoneCodeExpiresAt;
  const existingExpiresMs = existingExpiresAt ? Date.parse(existingExpiresAt) : 0;
  if (
    existingCode &&
    existingExpiresAt &&
    !Number.isNaN(existingExpiresMs) &&
    existingExpiresMs - Date.now() > 15_000 &&
    db.settings.whatsappStatus === 'aguardando_pareamento' &&
    // CORREÇÃO (2026-12-07): só devolve o código guardado se a
    // identidade por trás dele ainda existir. Se a sessão foi limpa
    // (por exemplo, por um "Verificar conexão" que detectou logout),
    // o código guardado estaria morto e o WhatsApp daria erro ao
    // digitar — nesse caso cai para gerar um código novo abaixo.
    (await pairingIdentityMatches(existingCode))
  ) {
    await saveDb(db);
    return NextResponse.json({
      method,
      status: 'aguardando_pareamento',
      code: existingCode,
      expiresAt: existingExpiresAt,
      generatedInMs: 0,
      message: 'O código anterior ainda vale — use ele, sem gerar outro.',
    });
  }
  db.settings.whatsappPhoneCode = null;
  db.settings.whatsappPhoneCodeAt = null;
  db.settings.whatsappPhoneCodeExpiresAt = null;
  logActivity(db, 'whatsapp', 'Pareamento por número iniciado pelo painel — gerando código de 8 caracteres.');
  await saveDb(db);

  const pairingStartedAt = Date.now();
  try {
    const { code, expiresAt, watch } = await requestPairingCode(phone);
    const generatedInMs = Date.now() - pairingStartedAt;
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
            // Segurança: resolve de qualquer forma bem antes do limite
            // de 60 s da função, para não gerar erro de timeout no log
            // a cada pareamento (a versão anterior resolvia aos 56 s
            // e a função era morta no meio — 11 erros de timeout nos
            // logs). O observador cobre 42 s; o restante da
            // confirmação fica por conta do "Verificar conexão".
            setTimeout(resolve, 47_000);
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
      generatedInMs,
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
    if (e instanceof Error && e.message === 'ALREADY_REGISTERED') {
      return NextResponse.json({ error: pairingErrorMessage(e) }, { status: 409 });
    }
    if (e instanceof Error && e.message === 'RATE_LIMITED') {
      return NextResponse.json({ error: pairingErrorMessage(e) }, { status: 429 });
    }
    const db3 = await loadDb();
    logActivity(db3, 'whatsapp', `Falha ao gerar o código de pareamento: ${pairingErrorMessage(e)}`);
    await saveDb(db3);
    console.error('[whatsapp] pairing falhou:', e instanceof Error ? `${e.message} — ${e.stack ?? ''}` : String(e));
    return NextResponse.json({ error: pairingErrorMessage(e) }, { status: 502 });
  }
}
