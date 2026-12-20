import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';
import { evolutionConfigured, setEvolutionWebhook } from '@/lib/evolution';
import { syncWhatsappGroups, whatsappErrorMessage } from '@/lib/whatsapp-channel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// POST /api/whatsapp/capture/setup — liga a captura automática:
// sincroniza os grupos (para guardar o JID de cada um, que é como
// o webhook reconhece a origem) e aponta o webhook de mensagens
// recebidas para /api/whatsapp/incoming deste painel. Chamado pelo
// botão "Ligar captura automática"; pode apertar de novo sem
// problema (reconfigura o mesmo webhook).
export async function POST(req: Request) {
  if (!evolutionConfigured()) {
    return NextResponse.json(
      { error: 'A conexão do WhatsApp ainda não está pronta. Conecte em Conexões e tente de novo.' },
      { status: 503 },
    );
  }
  const db = await loadDb();
  try {
    // Best-effort: sem sincronizar, grupo sem JID ainda é resolvido
    // pelo nome na primeira mensagem (ver rota incoming).
    await syncWhatsappGroups(db).catch(() => undefined);

    const base = (process.env.PANEL_PUBLIC_URL || new URL(req.url).origin).replace(/\/+$/, '');
    const url = `${base}/api/whatsapp/incoming`;
    await setEvolutionWebhook(url, process.env.EVOLUTION_WEBHOOK_SECRET || undefined);

    const captureGroups = db.groups.filter((g) => g.captureFrom).map((g) => g.name);
    const targets = db.groups.filter((g) => g.enabled).map((g) => g.name);
    logActivity(
      db,
      'whatsapp',
      captureGroups.length > 0
        ? `Captura automática ligada: conteúdo de ${captureGroups.join(', ')} será postado nos grupos ativos.`
        : 'Captura automática ligada, mas nenhum grupo está marcado como origem ainda.',
    );
    await saveDb(db);
    return NextResponse.json({
      ok: true,
      url,
      captureGroups,
      targets,
      message:
        captureGroups.length > 0
          ? `Captura automática ligada: texto, foto, vídeo, áudio, documento e figurinha que caírem em ${captureGroups.join(', ')} postam sozinhos nos grupos ativos.`
          : 'Captura ligada, mas falta marcar um grupo como origem: toque em "Capturar daqui" no grupo certo.',
    });
  } catch (e) {
    return NextResponse.json({ error: whatsappErrorMessage(e) }, { status: 502 });
  }
}
