import { NextResponse } from 'next/server';
import { loadDb, saveDb } from '@/lib/db';
import { disconnectWhatsapp } from '@/lib/whatsapp-channel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// POST /api/whatsapp/disconnect — desconecta o WhatsApp de verdade
// (encerra a sessão pareada), marca o painel como desconectado e
// apaga os grupos cadastrados (pedido do dono: desconectou, os
// grupos somem; voltam só sincronizando após reconectar).
// Conteúdos e perfis não são apagados.
export async function POST() {
  const db = await loadDb();
  await disconnectWhatsapp(db);
  await saveDb(db);
  return NextResponse.json({
    connected: false,
    status: 'desconectado',
    groups: db.groups,
    message: 'WhatsApp desconectado. Os grupos foram removidos do painel.',
  });
}
