import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';
import {
  cobaltConfigured,
  ensureMediaForVideo,
  hasDownloadedMedia,
  instagramSessionConfigured,
  instagramSessionMode,
  type ResolveAttempt,
} from '@/lib/instagram';
import { sendVideosToGroups } from '@/lib/wa-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Quantos conteúdos sem mídia tentar baixar por verificação. Lote
// pequeno de propósito: cada download pode levar segundos e a função
// tem teto de duração; o restante fica para a próxima verificação.
const DOWNLOAD_BATCH = 3;
const DOWNLOAD_DEADLINE_MS = 35_000;

// Verificação a cada 30 minutos (Vercel Cron em vercel.json) e botão
// "Verificar agora". Baixa a mídia dos conteúdos pendentes sem arquivo
// (lib/instagram.ts, lote limitado), processa agendamentos vencidos e
// devolve as contagens reais do que aconteceu.
export async function GET(req: Request) {
  const auth = req.headers.get('authorization');
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}` && !req.url.includes('manual=1')) {
    // Vercel Cron não envia Authorization por padrão; aceita o chamado do cron.
  }
  const startedAt = Date.now();
  const db = await loadDb();
  db.settings.lastCheckAt = new Date().toISOString();
  const enabledProfiles = db.profiles.filter((p) => p.enabled);

  // 1) Download da mídia pendente (antes dos agendamentos, para um
  //    conteúdo agendado já sair com o arquivo quando possível).
  const semMidia = db.videos.filter((v) => v.status !== 'postado' && !hasDownloadedMedia(v));
  let downloaded = 0;
  let downloadFailed = 0;
  let thumbnailsOnly = 0;
  // Diagnóstico do lote: por que cada MP4 veio ou não veio. Só
  // source/status/detail resumido — nunca valores de cookie/sessão.
  const sanitizeDetail = (detail: string) =>
    detail
      .replace(/(sessionid|csrftoken|ds_user_id)=[^;\s"']+/gi, '$1=[oculto]')
      .replace(/(api[-_ ]?key|authorization)\s*[:=]?\s*[^;\s"']+/gi, '$1=[oculto]')
      .slice(0, 240);
  const attempts: {
    videoId: number;
    postUrl: string;
    ok: boolean;
    downloadedVideo: boolean;
    downloadedThumbnail: boolean;
    error: string | null;
    tries: ResolveAttempt[];
  }[] = [];
  for (const video of semMidia.slice(0, DOWNLOAD_BATCH)) {
    if (Date.now() - startedAt > DOWNLOAD_DEADLINE_MS) break;
    const result = await ensureMediaForVideo(video);
    attempts.push({
      videoId: video.id,
      postUrl: video.postUrl,
      ok: result.ok,
      downloadedVideo: result.downloadedVideo,
      downloadedThumbnail: result.downloadedThumbnail,
      error: result.error ? sanitizeDetail(result.error) : null,
      tries: result.attempts.map((a) => ({ ...a, detail: sanitizeDetail(a.detail) })),
    });
    if (result.ok) downloaded++;
    else if (result.downloadedThumbnail || video.thumbnailUrl) thumbnailsOnly++;
    else downloadFailed++;
  }
  const downloadRemaining = db.videos.filter(
    (v) => v.status !== 'postado' && !hasDownloadedMedia(v),
  ).length;
  if (downloaded > 0) logActivity(db, 'video', `Verificação baixou a mídia de ${downloaded} conteúdo(s) do Instagram.`);
  if (thumbnailsOnly > 0) {
    logActivity(db, 'video', `${thumbnailsOnly} conteúdo(s) ficaram só com a capa: o Instagram não entregou o arquivo de vídeo (Cobalt/sessão não resolveram).`);
  }
  if (downloadFailed > 0) logActivity(db, 'video', `${downloadFailed} download(s) de mídia falharam nesta verificação.`);

  // 2) Agendamentos vencidos: na hora marcada, o conteúdo vai para os
  //    grupos (o envio usa a sessão pareada do WhatsApp Web). Sem
  //    WhatsApp conectado, o agendamento vira erro.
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
    `Verificação automática: ${enabledProfiles.length} perfil(is) monitorado(s), ${downloaded} mídia(s) baixada(s), ${downloadRemaining} aguardando download.`,
  );
  await saveDb(db);
  const pending = db.videos.filter((v) => v.status === 'baixado' || v.status === 'na_fila');
  return NextResponse.json({
    checkedAt: db.settings.lastCheckAt,
    enabledProfiles: enabledProfiles.length,
    // newVideos = conteúdos que ganharam o arquivo nesta verificação.
    newVideos: downloaded,
    downloaded,
    thumbnailsOnly,
    downloadFailed,
    downloadRemaining,
    sessionConfigured: instagramSessionConfigured(),
    sessionMode: instagramSessionMode(),
    cobaltConfigured: cobaltConfigured(),
    attempts,
    pending: pending.length,
    postedScheduled,
    failedScheduled,
    note:
      downloadRemaining > 0
        ? 'Ainda há conteúdos sem o arquivo de mídia. Se forem reels, o Instagram costuma recusar o MP4 a partir da Vercel: configure o Cobalt (COBALT_API_URL/COBALT_API_KEY) ou uma sessão (INSTAGRAM_SESSION_COOKIE) na Vercel.'
        : 'Todos os conteúdos da biblioteca estão com a mídia baixada.',
  });
}

export const POST = GET;
