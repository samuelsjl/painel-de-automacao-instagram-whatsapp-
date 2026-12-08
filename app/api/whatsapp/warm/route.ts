import { NextResponse } from 'next/server';
import { warmWhatsAppSession } from '@/lib/wa-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// Pré-aquecimento do pareamento: abre o socket do WhatsApp (import do
// Baileys, carga das credenciais do Blob e handshake do websocket) e
// fecha. A tela de Conexões chama esta rota ao abrir, sem bloquear
// nada — quando o Samuel tocar em "Gerar código", o trabalho pesado
// já foi feito e o código sai em poucos segundos. Nunca devolve
// código nem credencial; só diz se o socket abriu e quanto levou.
export async function POST() {
  const { ready, ms } = await warmWhatsAppSession();
  return NextResponse.json({ ready, warmMs: ms });
}
