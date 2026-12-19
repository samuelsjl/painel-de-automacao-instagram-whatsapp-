import { NextResponse } from 'next/server';
import { loadDb, logActivity, saveDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

// Atualiza configurações pessoais + conexão do Instagram.
// POST /api/settings/connect-instagram { username } conecta por @.
// POST /api/settings/disconnect-instagram desconecta.
export async function PATCH(req: Request) {
  const body = await req.json().catch(() => ({}));
  const db = await loadDb();
  const s = db.settings;
  if (typeof body.automationEnabled === 'boolean') s.automationEnabled = body.automationEnabled;
  if (typeof body.autoDownloadNew === 'boolean') s.autoDownloadNew = body.autoDownloadNew;
  if (typeof body.autoPostNew === 'boolean') s.autoPostNew = body.autoPostNew;
  if (typeof body.postLink === 'string') s.postLink = body.postLink.trim().slice(0, 500);
  if (body.captionMode === 'original' || body.captionMode === 'minha' || body.captionMode === 'automatica') {
    s.captionMode = body.captionMode;
  }
  if (typeof body.customCaption === 'string') s.customCaption = body.customCaption.trim().slice(0, 1000);
  if (typeof body.checkIntervalMinutes === 'number') {
    s.checkIntervalMinutes = Math.min(120, Math.max(15, Math.round(body.checkIntervalMinutes)));
  }
  if (typeof body.instagramUsername === 'string' && body.instagramUsername.trim()) {
    s.instagramUsername = body.instagramUsername.trim().replace(/^@/, '').toLowerCase();
    s.instagramConnected = true;
  }
  if (typeof body.whatsappPhone === 'string') s.whatsappPhone = body.whatsappPhone.replace(/\D/g, '').slice(0, 20) || null;
  if (body.whatsappStatus === 'desconectado' || body.whatsappStatus === 'aguardando_pareamento' || body.whatsappStatus === 'conectado') {
    s.whatsappStatus = body.whatsappStatus;
  }
  logActivity(db, 'settings', 'Configurações atualizadas.');
  await saveDb(db);
  return NextResponse.json(s);
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const db = await loadDb();
  if (body.action === 'disconnect-instagram') {
    db.settings.instagramConnected = false;
    db.settings.instagramUsername = null;
    logActivity(db, 'instagram', 'Instagram desconectado.');
  } else if (body.action === 'connect-instagram') {
    const username = String(body.username ?? '').trim().replace(/^@/, '').toLowerCase();
    if (!username) return NextResponse.json({ error: 'Informe o @ do Instagram.' }, { status: 400 });
    db.settings.instagramConnected = true;
    db.settings.instagramUsername = username;
    logActivity(db, 'instagram', `Instagram conectado como @${username}.`);
  } else {
    return NextResponse.json({ error: 'Ação desconhecida.' }, { status: 400 });
  }
  await saveDb(db);
  return NextResponse.json(db.settings);
}
