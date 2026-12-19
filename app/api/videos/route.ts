import { NextResponse } from 'next/server';
import { loadDb, logActivity, nextId, saveDb, type Video } from '@/lib/db';
import { hasDownloadedMedia } from '@/lib/instagram';

export const dynamic = 'force-dynamic';

// Salva vídeos descobertos pela verificação, sem duplicar por
// instagramPostId/postUrl. É um upsert: se o conteúdo já existe, os
// campos vazios são completados (principalmente videoUrl/thumbnailUrl,
// que é como um item descoberto sem arquivo ganha a mídia depois) em
// vez de o registro ser ignorado. Status só vira 'baixado' quando há
// arquivo/URL de mídia de verdade; sem mídia, fica 'na_fila'.
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const videos = Array.isArray(body.videos) ? body.videos : [];
  if (videos.length === 0 || videos.length > 100) {
    return NextResponse.json({ error: 'Envie de 1 a 100 vídeos.' }, { status: 400 });
  }
  const db = await loadDb();
  let saved = 0;
  let updated = 0;
  let skipped = 0;
  for (const v of videos) {
    const instagramPostId = String(v.instagramPostId ?? '').trim();
    const sourceUsername = String(v.sourceUsername ?? '').trim().replace(/^@/, '').toLowerCase();
    const postUrl = String(v.postUrl ?? '').trim();
    if (!instagramPostId && !postUrl) { skipped++; continue; }

    const existing = db.videos.find(
      (x) =>
        (instagramPostId && x.instagramPostId === instagramPostId) ||
        (postUrl && x.postUrl === postUrl),
    );
    if (existing) {
      let changed = false;
      const fill = <K extends keyof Video>(key: K, value: Video[K]) => {
        if ((existing[key] === null || existing[key] === '' || existing[key] === undefined) && value) {
          existing[key] = value;
          changed = true;
        }
      };
      fill('videoUrl', v.videoUrl ?? null);
      fill('thumbnailUrl', v.thumbnailUrl ?? null);
      fill('profilePictureUrl', v.profilePictureUrl ?? null);
      fill('caption', String(v.caption ?? '').slice(0, 5000));
      fill('postCreatedAt', v.postCreatedAt ?? null);
      if (sourceUsername && !existing.sourceUsername) {
        existing.sourceUsername = sourceUsername;
        changed = true;
      }
      if (typeof v.likes === 'number' && v.likes !== existing.likes) { existing.likes = v.likes; changed = true; }
      if (typeof v.comments === 'number' && v.comments !== existing.comments) { existing.comments = v.comments; changed = true; }
      if (hasDownloadedMedia(existing) && existing.status !== 'postado' && existing.status !== 'baixado') {
        existing.status = 'baixado';
        changed = true;
      }
      if (changed) updated++;
      else skipped++;
      continue;
    }

    if (!postUrl) { skipped++; continue; }
    const video: Video = {
      id: nextId(db.videos),
      instagramPostId: instagramPostId || `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
      status: 'na_fila',
      createdAt: new Date().toISOString(),
    };
    if (hasDownloadedMedia(video)) video.status = 'baixado';
    db.videos.unshift(video);
    saved++;
  }
  if (saved > 0 || updated > 0) {
    logActivity(db, 'video', `${saved} conteúdo(s) novo(s) salvo(s), ${updated} completado(s) com mídia/dados.`);
  }
  await saveDb(db);
  return NextResponse.json({ saved, updated, skipped });
}
