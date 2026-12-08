// Cliente da Evolution API (v2.3.8) — pareamento por QR Code e envio
// para grupos dentro do próprio painel, sem abrir o Manager separado.
//
// A Evolution é o segundo caminho de conexão do WhatsApp, ao lado do
// wa-service (lib/wa-service.ts), que continua sendo o fallback. A
// Evolution usa o Baileys por baixo, mas é um servidor pronto com
// Manager próprio — e o QR dela é emitido pela API, então o painel
// pode mostrar o QR aqui mesmo, na aba Conexões.
//
// Autenticação: a Evolution aceita a chave global (AUTHENTICATION_API_KEY)
// no header `apikey` em todos os endpoints. Para os endpoints da
// instância (conectar, estado, enviar, grupos) dá para usar também o
// token da própria instância — se EVOLUTION_INSTANCE_TOKEN estiver
// configurado, ele é usado nesses endpoints e a chave global fica só
// para criar/listar instâncias.
//
// Variáveis de ambiente (Vercel):
//   EVOLUTION_API_URL      URL pública da Evolution na Railway
//   EVOLUTION_API_KEY      AUTHENTICATION_API_KEY da Evolution (sensitive)
//   EVOLUTION_INSTANCE     nome da instância (padrão: samuel)
//   EVOLUTION_INSTANCE_TOKEN  (opcional) token da instância
// Sem EVOLUTION_API_URL/EVOLUTION_API_KEY, tudo devolve
// 'EVOLUTION_NOT_CONFIGURED' e as rotas respondem erro limpo —
// o painel nunca quebra por falta de configuração.

export class EvolutionError extends Error {
  status?: number;
  constructor(code: string, status?: number) {
    super(code);
    this.name = 'EvolutionError';
    this.status = status;
  }
}

const apiUrl = () => (process.env.EVOLUTION_API_URL || '').replace(/\/+$/, '');
const apiKey = () => process.env.EVOLUTION_API_KEY || '';
const instanceName = () => process.env.EVOLUTION_INSTANCE || 'samuel';
const instanceToken = () => process.env.EVOLUTION_INSTANCE_TOKEN || '';

export function evolutionConfigured(): boolean {
  return Boolean(apiUrl() && apiKey());
}

export function evolutionInstance(): string {
  return instanceName();
}

async function evo(path: string, init: RequestInit = {}, useInstanceToken = false): Promise<unknown> {
  if (!evolutionConfigured()) throw new EvolutionError('EVOLUTION_NOT_CONFIGURED');
  const key = useInstanceToken && instanceToken() ? instanceToken() : apiKey();
  const res = await fetch(`${apiUrl()}${path}`, {
    ...init,
    headers: { apikey: key, 'Content-Type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(30_000),
  });
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data as Record<string, unknown>)?.message;
    throw new EvolutionError(typeof msg === 'string' && msg ? msg : `Evolution ${res.status}`, res.status);
  }
  return data;
}

export type EvolutionState = 'open' | 'connecting' | 'close' | 'unknown';

export interface EvolutionStatus {
  configured: boolean;
  instance: string;
  instanceExists: boolean | null; // null = não deu para listar
  state: EvolutionState;
  connected: boolean;
}

function normalizeState(raw: unknown): EvolutionState {
  const s = (raw as { instance?: { state?: string }; state?: string }) ?? {};
  const state = String(s.instance?.state ?? s.state ?? '').toLowerCase();
  if (state === 'open') return 'open';
  if (state === 'connecting') return 'connecting';
  if (state === 'close' || state === 'closed') return 'close';
  return 'unknown';
}

// Lista as instâncias (chave global) e diz se a nossa já existe.
export async function fetchInstances(): Promise<{ name: string; state: EvolutionState }[]> {
  const data = (await evo('/instance/fetchInstances')) as unknown;
  const list = Array.isArray(data) ? data : [];
  return list.map((i) => {
    const item = i as { instance?: { instanceName?: string; state?: string }; name?: string; state?: string };
    return {
      name: String(item.instance?.instanceName ?? item.name ?? ''),
      state: normalizeState(item),
    };
  });
}

export async function instanceExists(): Promise<boolean> {
  try {
    const list = await fetchInstances();
    return list.some((i) => i.name === instanceName());
  } catch {
    return false;
  }
}

// Estado da conexão da instância: open = WhatsApp conectado.
export async function getEvolutionStatus(): Promise<EvolutionStatus> {
  if (!evolutionConfigured()) {
    return { configured: false, instance: instanceName(), instanceExists: null, state: 'unknown', connected: false };
  }
  const exists = await instanceExists().catch(() => false);
  if (!exists) {
    return { configured: true, instance: instanceName(), instanceExists: false, state: 'close', connected: false };
  }
  try {
    const data = await evo(`/instance/connectionState/${instanceName()}`, {}, true);
    const state = normalizeState(data);
    return { configured: true, instance: instanceName(), instanceExists: true, state, connected: state === 'open' };
  } catch {
    return { configured: true, instance: instanceName(), instanceExists: true, state: 'unknown', connected: false };
  }
}

// Cria a instância se ela ainda não existir. Não é chamada
// automaticamente: o painel só cria quando o Samuel toca em
// "Criar instância" (ou em "Gerar QR Code" sem instância).
export async function createInstance(): Promise<{ created: boolean; alreadyExists: boolean }> {
  if (await instanceExists()) return { created: false, alreadyExists: true };
  await evo('/instance/create', {
    method: 'POST',
    body: JSON.stringify({ instanceName: instanceName(), qrcode: true, integration: 'WHATSAPP-BAILEYS' }),
  });
  return { created: true, alreadyExists: false };
}

// QR Code da Evolution para escanear no celular. Devolve a imagem
// pronta (data URL PNG, campo `base64` da Evolution) e, quando
// pedido com número, o código de 8 caracteres em vez do QR.
// Retorna null quando a Evolution ainda não emitiu o QR.
export async function getEvolutionQr(phoneDigits?: string): Promise<{ qrUrl: string | null; code: string | null }> {
  const suffix = phoneDigits ? `?number=${encodeURIComponent(phoneDigits)}` : '';
  const data = (await evo(`/instance/connect/${instanceName()}${suffix}`, {}, true)) as Record<string, unknown>;
  const base64 = typeof data.base64 === 'string' && data.base64 ? data.base64 : null;
  const code = typeof data.code === 'string' && data.code
    ? data.code
    : typeof data.pairingCode === 'string' && data.pairingCode
      ? data.pairingCode
      : null;
  return { qrUrl: base64, code };
}

export async function getEvolutionPairingCode(phoneDigits = '5588994093255'): Promise<string | null> {
  const { code } = await getEvolutionQr(phoneDigits);
  return code;
}

export interface EvolutionGroup {
  id: string;
  subject: string;
  participants?: number;
}

export async function listEvolutionGroups(): Promise<EvolutionGroup[]> {
  const data = (await evo(`/group/fetchAllGroups/${instanceName()}?getParticipants=false`, {}, true)) as unknown;
  const list = Array.isArray(data) ? data : [];
  return list.map((g) => {
    const item = g as { id?: string; subject?: string; size?: number; participants?: unknown[] };
    return {
      id: String(item.id ?? ''),
      subject: String(item.subject ?? ''),
      participants: typeof item.size === 'number' ? item.size : Array.isArray(item.participants) ? item.participants.length : undefined,
    };
  });
}

export async function sendEvolutionTextToGroup(groupJid: string, text: string): Promise<unknown> {
  return evo(`/message/sendText/${instanceName()}`, {
    method: 'POST',
    body: JSON.stringify({ number: groupJid, text }),
  }, true);
}

export async function sendEvolutionVideoToGroup(groupJid: string, mediaUrl: string, caption: string): Promise<unknown> {
  return evo(`/message/sendMedia/${instanceName()}`, {
    method: 'POST',
    body: JSON.stringify({
      number: groupJid,
      mediatype: 'video',
      mimetype: 'video/mp4',
      media: mediaUrl,
      caption,
      fileName: 'reel.mp4',
    }),
  }, true);
}

export async function logoutEvolution(): Promise<void> {
  await evo(`/instance/logout/${instanceName()}`, { method: 'POST', body: '{}' }, true);
}

export function evolutionErrorMessage(e: unknown): string {
  if (e instanceof EvolutionError) {
    switch (e.message) {
      case 'EVOLUTION_NOT_CONFIGURED':
        return 'A Evolution ainda não está configurada no painel. Configure EVOLUTION_API_URL e EVOLUTION_API_KEY na Vercel.';
      case 'INSTANCE_NOT_FOUND':
        return 'A instância da Evolution ainda não foi criada. Toque em "Criar instância".';
      default:
        return e.message.startsWith('Evolution') ? 'Não consegui falar com a Evolution agora. Confira se ela está no ar e tente de novo.' : e.message;
    }
  }
  return 'Não consegui falar com a Evolution agora. Tente de novo.';
}
