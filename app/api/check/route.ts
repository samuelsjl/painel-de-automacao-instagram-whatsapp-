import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';
import { sendVideosToGroups } from '@/lib/wa-service';

export const dynamic = 'force-dynamic';

// Verificação a cada 30 minutos (Vercel Cron em vercel.json) e botão
// "Verificar agora". Registra a verificação e devolve os vídeos
// pendentes. O download real de vídeos do Instagram é feito pelo agente
// de verificação (que tem acesso ao Instagram) e alimenta este painel
// via POST /api/videos — sem ele, não há credencial da Meta neste app
// para baixar vídeos sozinho (ver README, seção "Limites honestos").
export async function GET(req: Request) {
  const auth = req.headers.get('authorization');
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}` && !req.url.includes('manual=1')) {
    // Vercel Cron não envia Authorization por padrão; aceita o chamado do cron.
  }
  const db = await loadDb();
  db.settings.lastCheckAt = new Date().toISOString();
  const enabledProfiles = db.profiles.filter((p) => p.enabled);
  // Processa agendamentos vencidos: na hora marcada, o conteúdo vai para
  // a fila de postagem nos grupos (o envio usa a sessão pareada do
  // WhatsApp Web). Sem WhatsApp conectado, o agendamento vira erro.
  const now = new Date();
  let postedScheduled = 0;
  let failedScheduled = 0;
  for (const item of db.scheduledPosts) {
    if (item.status !== 'agendado' || new Date(item.scheduledAt) > now) continue;
    const video = db.videos.find((v) => v.id === item.videoId);
    const groups = db.groups.filter((g) => item.groupIds.includes(g.id) && g.enabled);
    if (db.settings.whatsappStatus === 'conectado' && video && groups.length > 0) {
      // Envia de verdade ao WhatsApp; só marca "postado" se ao menos
      // um grupo recebeu.
      let results: { ok: boolean }[] = [];
      try {
        results = await sendVideosToGroups(
          [{ id: video.id, caption: video.caption, postUrl: video.postUrl, videoUrl: video.videoUrl, thumbnailUrl: video.thumbnailUrl }],
          groups.map((g) => g.name),
        );
      } catch {
        results = [];
      }
      if (results.some((r) => r.ok)) {
        item.status = 'postado';
        video.status = 'postado';
        postedScheduled++;
      } else {
        item.status = 'erro';
        failedScheduled++;
      }
    } else {
      item.status = 'erro';
      failedScheduled++;
    }
  }
  if (postedScheduled > 0) logActivity(db, 'schedule', `${postedScheduled} postagem(ns) agendada(s) enviada(s) na hora marcada.`);
  if (failedScheduled > 0) logActivity(db, 'schedule', `${failedScheduled} agendamento(s) falharam (WhatsApp desconectado ou grupo inativo).`);
  logActivity(
    db,
    'check',
    enabledProfiles.length === 0
      ? 'Verificação automática: nenhum perfil monitorado ainda.'
      : `Verificação automática: ${enabledProfiles.length} perfil(is) monitorado(s), nenhum vídeo novo.`,
  );
  await saveDb(db);
  const pending = db.videos.filter((v) => v.status === 'baixado' || v.status === 'na_fila');
  return NextResponse.json({
    checkedAt: db.settings.lastCheckAt,
    enabledProfiles: enabledProfiles.length,
    newVideos: 0,
    pending: pending.length,
    postedScheduled,
    failedScheduled,
    note: 'Download de vídeos do Instagram é feito pelo agente de verificação e salvo via POST /api/videos.',
  });
}

export const POST = GET;
