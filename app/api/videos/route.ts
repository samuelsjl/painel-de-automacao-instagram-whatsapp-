import { NextResponse } from 'next/server';
import { loadDb, logActivity, nextId, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// Salva vídeos descobertos pela verificação, sem duplicar por instagramPostId.
// É o mesmo contrato da ação savediscoveredvideos do painel original e o
// ponto de integração do agente que baixa os vídeos do Instagram.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const videos = Array.isArray(body.videos) ? body.videos : [];
  if (videos.length === 0 || videos.length > 100) {
    return NextResponse.json({ error: 'Envie de 1 a 100 vídeos.' }, { status: 400 });
  }
  const db = await loadDb();
  let saved = 0;
  let skipped = 0;
  for (const v of videos) {
    const instagramPostId = String(v.instagramPostId ?? '').trim();
    const sourceUsername = String(v.sourceUsername ?? '').trim().replace(/^@/, '').toLowerCase();
    const postUrl = String(v.postUrl ?? '').trim();
    if (!instagramPostId || !sourceUsername || !postUrl) { skipped++; continue; }
    if (db.videos.some((x) => x.instagramPostId === instagramPostId)) { skipped++; continue; }
    db.videos.unshift({
      id: nextId(db.videos),
      instagramPostId,
      sourceUsername,
      postUrl,
      caption: String(v.caption ?? '').slice(0, 5000),
      mediaType: String(v.mediaType ?? 'video'),
      videoUrl: v.videoUrl ?? null,
      thumbnailUrl: v.thumbnailUrl ?? null,
      profilePictureUrl: v.profilePictureUrl ?? null,
      likes: typeof v.likes === 'number' ? v.likes : null,
      comments: typeof v.comments === 'number' ? v.comments : null,
      postCreatedAt: v.postCreatedAt ?? null,
      status: 'baixado',
      createdAt: new Date().toISOString(),
    });
    saved++;
  }
  if (saved > 0) logActivity(db, 'video', `${saved} vídeo(s) novo(s) baixado(s) e salvo(s).`);
  await saveDb(db);
  return NextResponse.json({ saved, skipped });
}
