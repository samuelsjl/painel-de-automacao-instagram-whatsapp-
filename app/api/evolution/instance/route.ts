import { NextResponse } from 'next/server';
import { createInstance, evolutionConfigured, evolutionErrorMessage } from '@/lib/evolution';

export const dynamic = 'force-dynamic';

// Prepara a sessão de conexão do WhatsApp. Se ela já existir,
// devolve alreadyExists sem criar outra. Sem configuração, erro
// limpo. A interface não chama isto diretamente: o botão de QR já
// prepara tudo sozinho.
export async function POST() {
  if (!evolutionConfigured()) {
    return NextResponse.json(
      { error: 'A conexão do WhatsApp ainda não está pronta. Tente de novo em alguns instantes.' },
      { status: 503 },
    );
  }
  try {
    const result = await createInstance();
    return NextResponse.json({
      instance: 'samuel',
      created: result.created,
      alreadyExists: result.alreadyExists,
      message: result.alreadyExists ? 'Tudo pronto — pode gerar o QR Code.' : 'Tudo pronto. Agora gere o QR Code.',
    });
  } catch (e) {
    console.error('[whatsapp] preparar conexão falhou:', e instanceof Error ? e.message : String(e));
    return NextResponse.json({ error: evolutionErrorMessage(e) }, { status: 502 });
  }
}
