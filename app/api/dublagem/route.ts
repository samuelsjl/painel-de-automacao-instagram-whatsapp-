import { NextResponse } from 'next/server';
import { loadDb, logActivity, nextId, saveDb, type Db } from '@/lib/db';
import { dublagemMissing } from '@/lib/dublagem';

export const dynamic = 'force-dynamic';

// API da sessão de dublagem automática (app/dublagem).
// GET  → tudo que a sessão mostra: status da configuração (só
//        presença da chave, nunca o valor), perfis de dublagem,
//        vídeos da biblioteca, fila/postados e preferências.
// POST → ações: add-profile | remove-profile | toggle-profile |
//        settings | mark-posted | unmark-posted.
// A dublagem em si continua em POST /api/dublar. Rota protegida pelo
// middleware (chave de acesso do painel), como as demais. Nada aqui
// posta em rede social: mark-posted só registra o que o Samuel já
// postou manualmente (postagem automática é stub, lib/publicacao.ts).

function view(db: Db) {
  const missing = dublagemMissing();
  const videos = db.videos.filter((v) => v.mediaType !== 'image');
  const fila = videos
    .filter((v) => v.dubStatus === 'dublado' && v.dubbedVideoUrl && !v.publishedInstagramAt)
    .sort((a, b) => +new Date(a.dubbedAt ?? a.createdAt) - +new Date(b.dubbedAt ?? b.createdAt));
  const postados = videos
    .filter((v) => v.publishedInstagramAt)
    .sort((a, b) => +new Date(b.publishedInstagramAt ?? '') - +new Date(a.publishedInstagramAt ?? ''));
  return {
    config: {
      pronta: missing.length === 0,
      faltando: missing,
      openaiConfigurada: Boolean(process.env.OPENAI_API_KEY),
      elevenlabsConfigurada: Boolean(process.env.ELEVENLABS_API_KEY),
      blobConfigurado: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
      // Postagem automática real ainda não existe (stub).
      postagemAutomaticaPronta: false,
    },
    destino: db.settings.dubDestination,
    perfis: db.dubProfiles,
    videos,
    filaIds: fila.map((v) => v.id),
    postadosIds: postados.map((v) => v.id),
    settings: {
      dubAutoDownload: db.settings.dubAutoDownload,
      dubAutoDub: db.settings.dubAutoDub,
      dubAutoPost: db.settings.dubAutoPost,
      dubPostsPerDay: db.settings.dubPostsPerDay,
      dubDestination: db.settings.dubDestination,
    },
    counts: {
      perfis: db.dubProfiles.length,
      perfisAtivos: db.dubProfiles.filter((p) => p.enabled).length,
      videos: videos.length,
      dublados: videos.filter((v) => v.dubStatus === 'dublado').length,
      naFila: fila.length,
      postados: postados.length,
    },
    activity: db.activity.filter((a) => a.kind === 'dublagem').slice(0, 10),
  };
}

export async function GET() {
  const db = await loadDb();
  return NextResponse.json(view(db));
}

function cleanUsername(raw: unknown): string {
  return String(raw ?? '').trim().replace(/^@/, '').toLowerCase();
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const db = await loadDb();
  const s = db.settings;

  switch (body.action) {
    case 'add-profile': {
      const username = cleanUsername(body.username);
      if (!username || username.length > 40 || !/^[a-z0-9._]+$/.test(username)) {
        return NextResponse.json({ error: 'Informe um @ válido do Instagram.' }, { status: 400 });
      }
      if (db.dubProfiles.some((p) => p.username === username)) {
        return NextResponse.json({ error: 'Esse @ já está na lista de dublagem.' }, { status: 409 });
      }
      db.dubProfiles.push({
        id: nextId(db.dubProfiles),
        username,
        enabled: true,
        note: String(body.note ?? '').trim().slice(0, 120),
        createdAt: new Date().toISOString(),
      });
      logActivity(db, 'dublagem', `Perfil @${username} adicionado à dublagem.`);
      break;
    }
    case 'remove-profile': {
      const id = Number(body.id);
      const before = db.dubProfiles.length;
      const removed = db.dubProfiles.find((p) => p.id === id);
      db.dubProfiles = db.dubProfiles.filter((p) => p.id !== id);
      if (db.dubProfiles.length === before) {
        return NextResponse.json({ error: 'Perfil não encontrado.' }, { status: 404 });
      }
      logActivity(db, 'dublagem', `Perfil @${removed?.username} removido da dublagem.`);
      break;
    }
    case 'toggle-profile': {
      const profile = db.dubProfiles.find((p) => p.id === Number(body.id));
      if (!profile) return NextResponse.json({ error: 'Perfil não encontrado.' }, { status: 404 });
      profile.enabled = body.enabled === true;
      logActivity(db, 'dublagem', `Perfil @${profile.username} ${profile.enabled ? 'ativado' : 'pausado'} na dublagem.`);
      break;
    }
    case 'settings': {
      if (typeof body.dubAutoDownload === 'boolean') s.dubAutoDownload = body.dubAutoDownload;
      if (typeof body.dubAutoDub === 'boolean') s.dubAutoDub = body.dubAutoDub;
      if (typeof body.dubAutoPost === 'boolean') s.dubAutoPost = body.dubAutoPost;
      if (typeof body.dubPostsPerDay === 'number') {
        s.dubPostsPerDay = Math.min(10, Math.max(1, Math.round(body.dubPostsPerDay)));
      }
      if (typeof body.dubDestination === 'string') {
        const destino = cleanUsername(body.dubDestination);
        if (!destino || !/^[a-z0-9._]+$/.test(destino)) {
          return NextResponse.json({ error: 'Informe um @ de destino válido.' }, { status: 400 });
        }
        s.dubDestination = destino;
      }
      logActivity(db, 'dublagem', 'Configurações da dublagem atualizadas.');
      break;
    }
    case 'mark-posted': {
      const video = db.videos.find((v) => v.id === Number(body.videoId));
      if (!video) return NextResponse.json({ error: 'Vídeo não encontrado.' }, { status: 404 });
      if (video.dubStatus !== 'dublado' || !video.dubbedVideoUrl) {
        return NextResponse.json({ error: 'Esse vídeo ainda não foi dublado.' }, { status: 400 });
      }
      const url = String(body.url ?? '').trim().slice(0, 500);
      if (url && !/^https:\/\/(www\.)?instagram\.com\//.test(url)) {
        return NextResponse.json({ error: 'O link precisa ser do Instagram (https://www.instagram.com/…).' }, { status: 400 });
      }
      video.publishedInstagramAt = new Date().toISOString();
      video.publishedInstagramUrl = url || null;
      logActivity(db, 'dublagem', `Vídeo ${video.id} (@${video.sourceUsername}) marcado como postado em @${s.dubDestination}.`);
      break;
    }
    case 'unmark-posted': {
      const video = db.videos.find((v) => v.id === Number(body.videoId));
      if (!video) return NextResponse.json({ error: 'Vídeo não encontrado.' }, { status: 404 });
      video.publishedInstagramAt = null;
      video.publishedInstagramUrl = null;
      logActivity(db, 'dublagem', `Vídeo ${video.id} (@${video.sourceUsername}) voltou para a fila de postagem.`);
      break;
    }
    default:
      return NextResponse.json({ error: 'Ação desconhecida.' }, { status: 400 });
  }

  await saveDb(db);
  return NextResponse.json(view(db));
}
