import { NextResponse } from 'next/server';
import QRCode from 'qrcode';
import { loadDb, saveDb } from '@/lib/db';
import { getWhatsAppQr, pairingErrorMessage } from '@/lib/wa-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Devolve o QR Code atual do WhatsApp para o painel atualizar a
// imagem enquanto aguarda pareamento (o QR gira a cada ~20-60 s).
// GET sem espera longa: se ainda não há QR fresco, devolve 404 e o
// painel tenta de novo em alguns segundos.
export async function GET() {
  try {
    const found = await getWhatsAppQr(5_000);
    if (!found) {
      return NextResponse.json({ error: 'NO_QR_YET' }, { status: 404 });
    }
    const qrUrl = await QRCode.toDataURL(found.qr, { width: 320, margin: 1 });
    const db = await loadDb();
    db.settings.whatsappQrUrl = qrUrl;
    db.settings.whatsappQrAt = found.updatedAt;
    await saveDb(db);
    return NextResponse.json({ qrUrl, updatedAt: found.updatedAt });
  } catch (e) {
    if (e instanceof Error && e.message === 'ALREADY_REGISTERED') {
      const db = await loadDb();
      db.settings.whatsappStatus = 'conectado';
      db.settings.whatsappQrUrl = null;
      db.settings.whatsappQrAt = null;
      await saveDb(db);
      return NextResponse.json({ status: 'conectado' });
    }
    return NextResponse.json({ error: pairingErrorMessage(e) }, { status: 502 });
  }
}
