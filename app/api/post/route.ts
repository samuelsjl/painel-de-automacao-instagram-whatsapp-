import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';
import { refreshWhatsappStatus, sendVideosToGroups, whatsappErrorMessage } from '@/lib/whatsapp-channel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Posta de verdade nos grupos: conecta com a sessão pareada do
// WhatsApp Web e envia cada vídeo (ou a capa, ou só o texto) com a
// legenda original + link do post. Sem WhatsApp conectado, bloqueia
// com 409 — não marca como postado sem enviar.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const db = await loadDb();
  // Estado real da conexão antes de decidir: o status guardado pode
  // estar atrasado (pareou ou caiu fora do painel).
  await refreshWhatsappStatus(db);
  if (db.settings.whatsappStatus !== 'conectado') {
    await saveDb(db);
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
  if (pending.length === 0) {
    return NextResponse.json({ error: 'Nenhum conteúdo baixado para postar.', queued: 0 }, { status: 409 });
  }
  let results;
  try {
    results = await sendVideosToGroups(
      pending.map((v) => ({ id: v.id, caption: v.caption, postUrl: v.postUrl, videoUrl: v.videoUrl, thumbnailUrl: v.thumbnailUrl })),
      targetGroups.map((g) => g.name),
      db.settings.postLink,
    );
  } catch (e) {
    return NextResponse.json({ error: whatsappErrorMessage(e), queued: 0 }, { status: 502 });
  }
  const sent = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  const sentVideoIds = new Set(sent.map((r) => r.videoId));
  for (const video of pending) {
    if (sentVideoIds.has(video.id)) video.status = 'postado';
    else if (results.some((r) => r.videoId === video.id)) video.status = 'erro';
  }
  logActivity(
    db,
    'post',
    sent.length > 0
      ? `${sent.length} postagem(ns) enviada(s) ao WhatsApp para ${new Set(sent.map((r) => r.group)).size} grupo(s).${failed.length > 0 ? ` ${failed.length} falharam: ${[...new Set(failed.map((r) => `${r.group} (${r.error})`))].join(', ')}.` : ''}`
      : `Nenhuma postagem enviada: ${[...new Set(failed.map((r) => `${r.group} (${r.error})`))].join(', ')}.`,
  );
  await saveDb(db);
  return NextResponse.json({
    sent: sent.length,
    failed: failed.length,
    groups: [...new Set(sent.map((r) => r.group))],
    failures: failed.map((r) => ({ videoId: r.videoId, group: r.group, error: r.error })),
  });
}
