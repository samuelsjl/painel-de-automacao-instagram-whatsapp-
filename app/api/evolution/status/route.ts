import { NextResponse } from 'next/server';
import { evolutionConfigured, evolutionErrorMessage, getEvolutionStatus } from '@/lib/evolution';

export const dynamic = 'force-dynamic';

// Estado da instância da Evolution para a aba Conexões: se ela
// está configurada, se a instância existe e se o WhatsApp está
// conectado (state "open"). Sem configuração, devolve
// configured: false em vez de erro — o painel mostra o aviso e
// continua com o pareamento por código/QR do wa-service.
export async function GET() {
  try {
    if (!evolutionConfigured()) {
      return NextResponse.json({
        configured: false,
        instance: 'samuel',
        instanceExists: null,
        state: 'unknown',
        connected: false,
        message: 'A Evolution ainda não está configurada no painel.',
      });
    }
    const status = await getEvolutionStatus();
    return NextResponse.json(status);
  } catch (e) {
    return NextResponse.json({ error: evolutionErrorMessage(e) }, { status: 502 });
  }
}
