import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// Feed do Instagram dentro do painel: GET /api/feed?username=allefdosgemeos
// devolve os conteúdos REAIS daquele perfil já salvos na biblioteca
// (lidos do Instagram pelo agente via `instagram-cli posts --username
// <perfil> --post-types POST,REEL`), mais recentes primeiro, com tipo,
// legenda, data, curtidas, comentários, avatar e link do post.
// O app na Vercel não tem credencial da Meta nem navegador: a leitura ao
// vivo é feita pelo agente de verificação (conta @magaobombado), que salva
// os novos posts via POST /api/videos. O POST abaixo registra o pedido de
// busca — a próxima verificação (automática, a cada 30 min) traz os novos
// conteúdos para o feed.
export async function GET(req: Request) {
  const username = new URL(req.url).searchParams.get('username')?.replace(/^@/, '').toLowerCase() || '';
  if (!username) return NextResponse.json({ error: 'Informe o username.' }, { status: 400 });
  const db = await loadDb();
  const items = db.videos
    .filter((v) => v.sourceUsername === username)
    .sort((a, b) => +new Date(b.postCreatedAt ?? b.createdAt) - +new Date(a.postCreatedAt ?? a.createdAt))
    .map((v) => ({
      id: v.id,
      instagramPostId: v.instagramPostId,
      type: v.postUrl.includes('/reel/') ? 'REEL' : 'POST',
      mediaType: v.mediaType,
      caption: v.caption,
      postUrl: v.postUrl,
      postCreatedAt: v.postCreatedAt,
      likes: v.likes ?? null,
      comments: v.comments ?? null,
      profilePictureUrl: v.profilePictureUrl ?? null,
      videoUrl: v.videoUrl,
      thumbnailUrl: v.thumbnailUrl,
      status: v.status,
    }));
  return NextResponse.json({
    username,
    count: items.length,
    items,
    source: 'instagram-cli posts --username ' + username + ' --post-types POST,REEL (conta @magaobombado)',
  });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const username = String(body.username ?? '').replace(/^@/, '').toLowerCase().trim();
  if (!username) return NextResponse.json({ error: 'Informe o username.' }, { status: 400 });
  const db = await loadDb();
  logActivity(
    db,
    'feed',
    `Busca do feed de @${username} solicitada — o agente lê o Instagram (instagram-cli posts --username ${username} --post-types POST,REEL) e salva os novos conteúdos aqui.`,
  );
  await saveDb(db);
  return NextResponse.json({
    ok: true,
    requested: true,
    username,
    message: `Pedido de busca registrado. O agente lê o Instagram de @${username} e os novos conteúdos aparecem neste feed — a verificação automática roda a cada ${db.settings.checkIntervalMinutes} minutos.`,
  });
}
