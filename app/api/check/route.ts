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
import { refreshWhatsappStatus, sendVideosToGroups } from '@/lib/whatsapp-channel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Quantos conteúdos sem mídia tentar baixar por verificação. Lote
// pequeno de propósito: cada download pode levar segundos e a função
// tem teto de duração; o restante fica para a próxima verificação.
const DOWNLOAD_BATCH = 3;
const DOWNLOAD_DEADLINE_MS = 35_000;
// Postagens automáticas por verificação: lote pequeno pelo mesmo
// motivo (cada envio ao WhatsApp pode levar segundos).
const AUTO_POST_BATCH = 3;
const AUTO_POST_DEADLINE_MS = 50_000;

// Corte temporal do download: o dono decidiu em 2026-12-19 às 16:49
// (America/Fortaleza) que só quer baixar o que o perfil AINDA VAI
// postar — nada do backlog antigo da biblioteca. Conteúdo publicado
// antes ou exatamente neste instante é ignorado para download (não é
// apagado nem muda de status). Para mudar o corte sem mexer no código,
// defina DOWNLOAD_FROM_AT na Vercel (ISO 8601); valor inválido cai
// neste padrão.
const DOWNLOAD_FROM_DEFAULT = '2026-12-19T19:49:00Z';

function downloadFromAt(): Date {
  const fromEnv = process.env.DOWNLOAD_FROM_AT?.trim();
  if (fromEnv) {
    const parsed = new Date(fromEnv);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(DOWNLOAD_FROM_DEFAULT);
}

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
  // Estado real do WhatsApp: agendamento e postagem automática só
  // rodam com a conexão de verdade aberta, não com status atrasado.
  await refreshWhatsappStatus(db);
  db.settings.lastCheckAt = new Date().toISOString();
  const enabledProfiles = db.profiles.filter((p) => p.enabled);

  // Automação desligada = nada acontece: nem download, nem postagem
  // agendada. O dono liga quando colocar/ativar o perfil no painel.
  const paused = !db.settings.automationEnabled;

  // Só baixa conteúdo de perfil cadastrado E ativado. Conteúdo antigo
  // ou de perfil removido/desativado fica parado na biblioteca.
  const normalizeUsername = (value: string | null | undefined) =>
    (value ?? '').trim().replace(/^@+/, '').toLowerCase();
  const enabledUsernames = new Set(enabledProfiles.map((p) => normalizeUsername(p.username)));

  // 1) Download da mídia pendente (antes dos agendamentos, para um
  //    conteúdo agendado já sair com o arquivo quando possível).
  const semMidia = db.videos.filter((v) => v.status !== 'postado' && !hasDownloadedMedia(v));
  const doPerfil = semMidia.filter((v) => enabledUsernames.has(normalizeUsername(v.sourceUsername)));
  const skippedNoProfile = semMidia.length - doPerfil.length;
  // Corte temporal: só entra no lote o que foi publicado DEPOIS do
  // corte. Sem postCreatedAt, vale a data em que o registro entrou no
  // painel. Data inválida/ausente conta como antigo (não baixa).
  const cutoff = downloadFromAt();
  const publishedAt = (v: (typeof semMidia)[number]) => {
    const parsed = new Date(v.postCreatedAt ?? v.createdAt);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  };
  const elegiveis = doPerfil.filter((v) => {
    const at = publishedAt(v);
    return at !== null && at.getTime() > cutoff.getTime();
  });
  const skippedOld = doPerfil.length - elegiveis.length;
  // Posts futuros: automático (verificação baixa sozinha) ou manual
  // (aguardam o botão Baixar de cada card). DB antigo sem o campo
  // conta como automático. Conteúdo antigo é sempre manual.
  const autoDownloadNew = db.settings.autoDownloadNew !== false;
  const waitingManual = autoDownloadNew ? 0 : elegiveis.length;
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
  for (const video of paused || !autoDownloadNew ? [] : elegiveis.slice(0, DOWNLOAD_BATCH)) {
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
  // Pausado: agendamentos vencidos esperam, sem virar erro.
  for (const item of paused ? [] : db.scheduledPosts) {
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
          db.settings.postLink,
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

  // 3) Postagem automática: conteúdo futuro (depois do corte), de
  //    perfil ativado, já baixado e ainda não postado vai sozinho
  //    para os grupos ativados — inclusive o que foi baixado nesta
  //    verificação e o que ficou de verificações anteriores (ex.:
  //    WhatsApp estava desconectado). Conteúdo antigo NUNCA entra
  //    aqui. Roda depois dos agendamentos para não duplicar envio
  //    de um conteúdo que tinha agendamento vencido. DB antigo sem
  //    o campo conta como ligado.
  const autoPostNew = db.settings.autoPostNew !== false;
  const enabledGroups = db.groups.filter((g) => g.enabled);
  const autoPostCandidates = db.videos.filter((v) => {
    if (v.status !== 'baixado' || !hasDownloadedMedia(v)) return false;
    if (!enabledUsernames.has(normalizeUsername(v.sourceUsername))) return false;
    const at = publishedAt(v);
    return at !== null && at.getTime() > cutoff.getTime();
  });
  let autoPosted = 0;
  let autoPostFailed = 0;
  if (!paused && autoPostNew && db.settings.whatsappStatus === 'conectado' && enabledGroups.length > 0) {
    for (const video of autoPostCandidates.slice(0, AUTO_POST_BATCH)) {
      if (Date.now() - startedAt > AUTO_POST_DEADLINE_MS) break;
      // Mesmo caminho do agendamento: legenda + link original são
      // montados no envio. Só marca "postado" se ao menos um grupo
      // recebeu; se falhar, continua "baixado" e tenta de novo na
      // próxima verificação (sem virar erro definitivo).
      let results: { ok: boolean }[] = [];
      try {
        results = await sendVideosToGroups(
          [{ id: video.id, caption: video.caption, postUrl: video.postUrl, videoUrl: video.videoUrl, thumbnailUrl: video.thumbnailUrl }],
          enabledGroups.map((g) => g.name),
          db.settings.postLink,
        );
      } catch {
        results = [];
      }
      if (results.some((r) => r.ok)) {
        video.status = 'postado';
        autoPosted++;
      } else {
        autoPostFailed++;
      }
    }
  }
  if (autoPosted > 0) logActivity(db, 'post', `Postagem automática: ${autoPosted} conteúdo(s) enviado(s) aos grupos do WhatsApp.`);
  if (autoPostFailed > 0) logActivity(db, 'post', `Postagem automática falhou para ${autoPostFailed} conteúdo(s); eles continuam baixados e serão tentados na próxima verificação.`);
  logActivity(
    db,
    'check',
    paused
      ? 'Verificação pausada: automação desligada no painel. Nada foi baixado nem postado.'
      : `Verificação automática: ${enabledProfiles.length} perfil(is) monitorado(s), ${downloaded} mídia(s) baixada(s), ${autoPosted} postado(s) automaticamente nos grupos, ${downloadRemaining} aguardando download (${skippedNoProfile} ignorado(s) por perfil não cadastrado/desativado, ${skippedOld} ignorado(s) por serem anteriores ao corte ${cutoff.toISOString()}${autoDownloadNew ? '' : `, ${waitingManual} post(s) novo(s) aguardando download manual`}).`,
  );
  await saveDb(db);
  const pending = db.videos.filter((v) => v.status === 'baixado' || v.status === 'na_fila');
  return NextResponse.json({
    checkedAt: db.settings.lastCheckAt,
    paused,
    enabledProfiles: enabledProfiles.length,
    skippedNoProfile,
    downloadFromAt: cutoff.toISOString(),
    skippedOld,
    autoDownloadNew,
    waitingManual,
    autoPostNew,
    autoPosted,
    autoPostFailed,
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
    note: paused
      ? 'Automação desligada no painel: nada foi baixado nem postado. Ligue a automação e ative um perfil para começar.'
      : !autoDownloadNew && waitingManual > 0
        ? `${waitingManual} post(s) novo(s) aguardando download manual: use o botão Baixar de cada card, ou ligue "Baixar posts novos automaticamente" no painel.`
        : autoPostCandidates.length > autoPosted && (!autoPostNew || db.settings.whatsappStatus !== 'conectado' || enabledGroups.length === 0)
          ? `${autoPostCandidates.length - autoPosted} conteúdo(s) novo(s) já baixado(s) aguardando postagem: ${!autoPostNew ? 'a postagem automática está desligada no painel' : db.settings.whatsappStatus !== 'conectado' ? 'o WhatsApp não está conectado' : 'nenhum grupo está ativado no painel'}.`
        : downloadRemaining > 0
          ? `Ainda há conteúdos sem o arquivo de mídia. Só baixam os de perfis cadastrados e ativados publicados depois de ${cutoff.toISOString()}; o backlog antigo e os de outros perfis ficam parados (download manual pelo botão Baixar).`
          : 'Todos os conteúdos da biblioteca estão com a mídia baixada.',
  });
}

export const POST = GET;
