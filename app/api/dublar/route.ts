import { NextResponse } from 'next/server';
import { put } from '@vercel/blob';
import { loadDb, logActivity, saveDb } from '@/lib/db';
import { downloadMediaFile, ensureMediaForVideo } from '@/lib/instagram';
import { DublagemConfigError, dublarVideo, dublagemMissing } from '@/lib/dublagem';
import { publicarDubladoInstagram, publicarDubladoTiktok } from '@/lib/publicacao';

export const dynamic = 'force-dynamic';
// Dublagem chama transcrição + tradução + TTS por trecho: pode levar
// minutos em vídeo longo. 300s é o teto das funções na Vercel (plano
// Pro); no Hobby o teto é menor e vídeo longo pode estourar — nesse
// caso, dublar fora da Vercel ou encurtar. Ver DUBLAGEM.md.
export const maxDuration = 300;

// POST /api/dublar { videoId: number, publicar?: boolean }
// Dubla um vídeo da biblioteca (en → pt-BR, voz por personagem), salva
// o MP4 dublado no Blob e grava status/resultado no registro.
// Sem as chaves de API configuradas, responde 501 listando o que falta
// (nenhuma API é chamada, nada é cobrado). Rota protegida pelo
// middleware (chave de acesso do painel), como as demais.
// GET /api/dublar → estado da configuração (sem expor valores).
export async function GET() {
  const missing = dublagemMissing();
  return NextResponse.json({
    pronta: missing.length === 0,
    faltando: missing,
    // Só presença da chave, nunca o valor — para a tela de Dublagem.
    openaiConfigurada: Boolean(process.env.OPENAI_API_KEY),
    elevenlabsConfigurada: Boolean(process.env.ELEVENLABS_API_KEY),
    blobConfigurado: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
  });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const videoId = Number(body.videoId);
  if (!Number.isInteger(videoId) || videoId <= 0) {
    return NextResponse.json({ error: 'Informe videoId (id do vídeo na biblioteca).' }, { status: 400 });
  }

  const missing = dublagemMissing();
  if (missing.length > 0) {
    return NextResponse.json(
      { error: new DublagemConfigError(missing).message, faltando: missing },
      { status: 501 },
    );
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return NextResponse.json(
      { error: 'BLOB_READ_WRITE_TOKEN não configurado: sem Blob não há onde salvar o vídeo dublado.' },
      { status: 501 },
    );
  }

  const db = await loadDb();
  const video = db.videos.find((v) => v.id === videoId);
  if (!video) {
    return NextResponse.json({ error: `Vídeo ${videoId} não encontrado na biblioteca.` }, { status: 404 });
  }
  if (video.mediaType === 'image') {
    return NextResponse.json({ error: 'Esse conteúdo é imagem, não vídeo; nada para dublar.' }, { status: 400 });
  }

  video.dubStatus = 'dublando';
  video.dubError = null;
  await saveDb(db);

  try {
    // Garante o arquivo original (baixa do Instagram se ainda não tiver).
    if (!video.videoUrl) {
      const ensured = await ensureMediaForVideo(video);
      if (!ensured.ok || !video.videoUrl) {
        throw new Error(ensured.error || 'Não consegui baixar o arquivo original do vídeo.');
      }
    }
    const original = await downloadMediaFile(video.videoUrl, 60_000);
    const resultado = await dublarVideo(original.buffer);

    const { url } = await put(`dublados/${video.id}-${Date.now()}.mp4`, resultado.video, {
      access: 'public',
      addRandomSuffix: true,
      contentType: 'video/mp4',
    });

    video.dubStatus = 'dublado';
    video.dubbedVideoUrl = url;
    video.dubbedAt = new Date().toISOString();
    video.dubError = null;
    video.dubInfo = {
      speakers: Object.keys(resultado.vozes).length,
      voices: resultado.vozes,
      segments: resultado.trechos.length,
      transcriber: resultado.transcriber,
      tts: resultado.tts,
    };
    logActivity(
      db,
      'dublagem',
      `Vídeo ${video.id} (@${video.sourceUsername}) dublado para pt-BR: ` +
        `${video.dubInfo.speakers} personagem(ns), ${video.dubInfo.segments} trecho(s).`,
    );
    await saveDb(db);

    // Publicação é stub até as contas novas existirem: só tenta se o
    // chamador pedir, e o resultado pendente vai na resposta sem
    // marcar nada como publicado.
    let publicacao: unknown = null;
    if (body.publicar === true) {
      publicacao = {
        instagram: await publicarDubladoInstagram(video),
        tiktok: await publicarDubladoTiktok(video),
      };
    }

    return NextResponse.json({
      ok: true,
      videoId: video.id,
      dubbedVideoUrl: url,
      dubInfo: video.dubInfo,
      duracaoSec: resultado.duracaoSec,
      publicacao,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    video.dubStatus = 'erro';
    video.dubError = message.slice(0, 500);
    logActivity(db, 'dublagem', `Dublagem do vídeo ${video.id} falhou: ${video.dubError}`);
    await saveDb(db).catch(() => {});
    const status = e instanceof DublagemConfigError ? 501 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
