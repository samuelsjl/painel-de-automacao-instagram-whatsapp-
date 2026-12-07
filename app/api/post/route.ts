import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// Enfileira os vídeos baixados para postagem nos grupos ativos.
// Aceita seleção manual: body { videoIds?: number[], groupIds?: number[] }.
// Sem seleção, enfileira todos os baixados. Cada postagem leva vídeo +
// legenda original + link do post. O envio real ao WhatsApp usa a sessão
// pareada do WhatsApp Web (agente de postagem); aqui o vídeo vai para
// "na_fila" e o log registra.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const db = await loadDb();
  if (db.settings.whatsappStatus !== 'conectado') {
    return NextResponse.json(
      { error: 'WhatsApp ainda não está conectado. Faça o pareamento em Conexões.', queued: 0 },
      { status: 409 },
    );
  }
  const targetGroups = Array.isArray(body.groupIds) && body.groupIds.length > 0
    ? db.groups.filter((g) => body.groupIds.map(Number).includes(g.id) && g.enabled)
    : db.groups.filter((g) => g.enabled);
  if (targetGroups.length === 0) {
    return NextResponse.json({ error: 'Cadastre e ative ao menos um grupo de destino.', queued: 0 }, { status: 409 });
  }
  const pending = Array.isArray(body.videoIds) && body.videoIds.length > 0
    ? db.videos.filter((v) => body.videoIds.map(Number).includes(v.id) && v.status === 'baixado')
    : db.videos.filter((v) => v.status === 'baixado');
  for (const video of pending) video.status = 'na_fila';
  if (pending.length > 0) {
    logActivity(db, 'post', `${pending.length} vídeo(s) enfileirado(s) para ${targetGroups.length} grupo(s).`);
  }
  await saveDb(db);
  return NextResponse.json({ queued: pending.length, groups: targetGroups.map((g) => g.name) });
}
