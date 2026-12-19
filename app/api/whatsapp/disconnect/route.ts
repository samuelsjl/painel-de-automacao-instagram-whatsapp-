import { NextResponse } from 'next/server';
import { loadDb, saveDb } from '@/lib/db';
import { disconnectWhatsapp } from '@/lib/whatsapp-channel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// POST /api/whatsapp/disconnect — desconecta o WhatsApp de verdade
// (encerra a sessão pareada) e marca o painel como desconectado.
export async function POST() {
  const db = await loadDb();
  await disconnectWhatsapp(db);
  await saveDb(db);
  return NextResponse.json({ connected: false, status: 'desconectado', message: 'WhatsApp desconectado.' });
}
