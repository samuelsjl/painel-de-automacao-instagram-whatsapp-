import { NextResponse } from 'next/server';
import { createInstance, evolutionConfigured, evolutionErrorMessage } from '@/lib/evolution';

export const dynamic = 'force-dynamic';

// Cria a instância da Evolution ("samuel") quando o Samuel toca em
// "Criar instância" no painel. Se ela já existir, devolve
// alreadyExists sem criar outra. Sem configuração, erro limpo.
export async function POST() {
  if (!evolutionConfigured()) {
    return NextResponse.json(
      { error: 'A Evolution ainda não está configurada no painel. Configure EVOLUTION_API_URL e EVOLUTION_API_KEY na Vercel.' },
      { status: 503 },
    );
  }
  try {
    const result = await createInstance();
    return NextResponse.json({
      instance: 'samuel',
      created: result.created,
      alreadyExists: result.alreadyExists,
      message: result.alreadyExists ? 'A instância já existe — pode gerar o QR Code.' : 'Instância criada. Agora gere o QR Code.',
    });
  } catch (e) {
    console.error('[evolution] criar instância falhou:', e instanceof Error ? e.message : String(e));
    return NextResponse.json({ error: evolutionErrorMessage(e) }, { status: 502 });
  }
}
