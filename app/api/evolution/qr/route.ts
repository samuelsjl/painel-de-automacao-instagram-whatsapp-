import { NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import {
  createInstance,
  evolutionConfigured,
  evolutionErrorMessage,
  getEvolutionQr,
  getEvolutionStatus,
} from '@/lib/evolution';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// QR Code de conexão do WhatsApp dentro do próprio painel (aba
// Conexões → "Gerar QR Code"). A imagem vem pronta (data URL PNG);
// o painel mostra ela e atualiza sozinha enquanto aguarda o
// escaneamento. Se a sessão ainda não existir, ela é preparada
// aqui, a pedido do botão. Sem configuração, devolve 503 com
// erro limpo em vez de quebrar.
export async function GET() {
  if (!evolutionConfigured()) {
    return NextResponse.json(
      { error: 'A conexão do WhatsApp ainda não está pronta. Tente de novo em alguns instantes.' },
      { status: 503 },
    );
  }
  try {
    const status = await getEvolutionStatus();
    if (status.connected) {
      const db = await loadDb();
      if (db.settings.whatsappStatus !== 'conectado') {
        db.settings.whatsappStatus = 'conectado';
        logActivity(db, 'whatsapp', 'WhatsApp conectado e pronto para postar nos grupos.');
        await saveDb(db);
      }
      return NextResponse.json({ status: 'conectado', connected: true, instance: status.instance });
    }
    if (!status.instanceExists) {
      const created = await createInstance();
      if (!created.created && !created.alreadyExists) {
        return NextResponse.json({ error: 'A conexão do WhatsApp ainda não foi preparada. Toque em "Gerar QR Code" de novo.' }, { status: 404 });
      }
    }
    const { qrUrl } = await getEvolutionQr();
    if (qrUrl) {
      const db = await loadDb();
      if (db.settings.whatsappStatus !== 'conectado' && db.settings.whatsappStatus !== 'aguardando_pareamento') {
        db.settings.whatsappStatus = 'aguardando_pareamento';
        await saveDb(db);
      }
    }
    if (!qrUrl) {
      return NextResponse.json({ error: 'O QR Code ainda não foi gerado. Aguarde alguns segundos e toque em "Gerar QR Code" de novo.' }, { status: 404 });
    }
    // Em segundo plano, observa a conexão: quando o Samuel escanear
    // o QR, marca "conectado" no painel sozinho.
    waitUntil(
      (async () => {
        try {
          const deadline = Date.now() + 47_000;
          while (Date.now() < deadline) {
            const s = await getEvolutionStatus().catch(() => null);
            if (s?.connected) {
              const fresh = await loadDb();
              fresh.settings.whatsappStatus = 'conectado';
              logActivity(fresh, 'whatsapp', 'WhatsApp conectado por QR Code e pronto para postar nos grupos.');
              await saveDb(fresh);
              return;
            }
            await new Promise((r) => setTimeout(r, 3000));
          }
        } catch {
          // Observador de fundo nunca derruba a resposta.
        }
      })(),
    );
    return NextResponse.json({
      status: 'aguardando_pareamento',
      connected: false,
      instance: status.instance,
      qrUrl,
      updatedAt: new Date().toISOString(),
      message: 'Escaneie o QR Code com o WhatsApp do celular em Aparelhos conectados → Conectar um aparelho.',
    });
  } catch (e) {
    console.error('[whatsapp] QR falhou:', e instanceof Error ? e.message : String(e));
    return NextResponse.json({ error: evolutionErrorMessage(e) }, { status: 502 });
  }
}
