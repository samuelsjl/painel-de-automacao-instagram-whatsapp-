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

// QR Code da Evolution dentro do próprio painel (aba Conexões →
// "Por QR Code (Evolution)"), sem abrir o Manager separado.
// A Evolution devolve a imagem pronta (data URL PNG); o painel
// mostra ela e atualiza sozinha enquanto aguarda o escaneamento.
//
// Se a instância ainda não existir, ela é criada aqui (a pedido do
// botão — não em segundo plano). Sem EVOLUTION_API_URL/KEY,
// devolve 503 com erro limpo em vez de quebrar.
export async function GET() {
  if (!evolutionConfigured()) {
    return NextResponse.json(
      { error: 'A Evolution ainda não está configurada no painel. Configure EVOLUTION_API_URL e EVOLUTION_API_KEY na Vercel.' },
      { status: 503 },
    );
  }
  try {
    const status = await getEvolutionStatus();
    if (status.connected) {
      const db = await loadDb();
      if (db.settings.whatsappStatus !== 'conectado') {
        db.settings.whatsappStatus = 'conectado';
        logActivity(db, 'whatsapp', 'WhatsApp conectado pela Evolution e pronto para postar nos grupos.');
        await saveDb(db);
      }
      return NextResponse.json({ status: 'conectado', connected: true, instance: status.instance });
    }
    if (!status.instanceExists) {
      const created = await createInstance();
      if (!created.created && !created.alreadyExists) {
        return NextResponse.json({ error: 'A instância da Evolution ainda não foi criada. Toque em "Criar instância".' }, { status: 404 });
      }
    }
    const { qrUrl } = await getEvolutionQr();
    if (!qrUrl) {
      return NextResponse.json({ error: 'A Evolution ainda não emitiu o QR Code. Aguarde alguns segundos e toque em "Gerar QR Code" de novo.' }, { status: 404 });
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
              logActivity(fresh, 'whatsapp', 'WhatsApp pareado por QR Code (Evolution) e pronto para postar nos grupos.');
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
    console.error('[evolution] QR falhou:', e instanceof Error ? e.message : String(e));
    return NextResponse.json({ error: evolutionErrorMessage(e) }, { status: 502 });
  }
}
