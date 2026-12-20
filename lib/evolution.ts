// Cliente do serviço de conexão do WhatsApp — pareamento por QR Code
// e envio para grupos dentro do próprio painel. É o caminho único
// mostrado na interface (sem nome de fornecedor para o usuário); o
// wa-service (lib/wa-service.ts) fica só como fallback silencioso
// quando este serviço não está configurado.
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

import { normalizeWhatsappNumber } from './phone';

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

// A Evolution devolve erro em vários formatos conforme o endpoint:
//   { message: "texto" }
//   { status, error, message: { message: ["texto", ...] } }
//   { message: ["texto"], error: "..." }
// Extrai o texto real de qualquer um deles (string, array ou objeto
// aninhado), sem despejar o corpo inteiro no log.
function extractErrorMessage(value: unknown, depth = 0): string {
  if (depth > 5 || value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.map((item) => extractErrorMessage(item, depth + 1)).filter(Boolean).join('; ');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const field of ['message', 'error', 'details', 'description', 'response']) {
      const text = extractErrorMessage(record[field], depth + 1);
      if (text) return text;
    }
  }
  return '';
}

// Nunca deixar a chave/token vazar para log ou mensagem de erro,
// mesmo se o serviço ecoar algo inesperado no corpo da resposta.
function redactSecrets(text: string): string {
  let out = text;
  for (const secret of [apiKey(), instanceToken()]) {
    if (secret) out = out.split(secret).join('[redacted]');
  }
  return out;
}

async function evo(path: string, init: RequestInit = {}, useInstanceToken = false): Promise<unknown> {
  if (!evolutionConfigured()) throw new EvolutionError('EVOLUTION_NOT_CONFIGURED');
  const key = useInstanceToken && instanceToken() ? instanceToken() : apiKey();
  const res = await fetch(`${apiUrl()}${path}`, {
    ...init,
    headers: { apikey: key, 'Content-Type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(30_000),
  });
  const raw = await res.text().catch(() => '');
  let data: unknown = {};
  if (raw) {
    try {
      data = JSON.parse(raw) as unknown;
    } catch {
      data = raw;
    }
  }
  if (!res.ok) {
    const message = redactSecrets(extractErrorMessage(data)) || `Evolution ${res.status}`;
    // Log só no servidor: método, caminho (sem query, que pode ter
    // número de telefone), status e a mensagem real. Sem chave.
    console.error(`[evolution] ${init.method ?? 'GET'} ${path.split('?')[0]} -> ${res.status}: ${message}`);
    throw new EvolutionError(message, res.status);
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
  // Número conectado (só dígitos, com DDI), vindo do ownerJid da
  // instância. Null quando desconectado ou não informado.
  connectedNumber: string | null;
}

// Número do dono da instância em qualquer formato que o serviço
// devolva: ownerJid ("5588...@s.whatsapp.net"), number ou phone,
// na raiz ou aninhado em `instance`.
function extractOwnerNumber(raw: unknown): string | null {
  const s = (raw as {
    instance?: { ownerJid?: unknown; owner?: unknown; number?: unknown; phone?: unknown; wuid?: unknown };
    ownerJid?: unknown;
    owner?: unknown;
    number?: unknown;
    phone?: unknown;
    wuid?: unknown;
  }) ?? {};
  for (const value of [
    s.ownerJid, s.instance?.ownerJid,
    s.number, s.instance?.number,
    s.phone, s.instance?.phone,
    s.owner, s.instance?.owner,
    s.wuid, s.instance?.wuid,
  ]) {
    const digits = normalizeWhatsappNumber(value);
    if (digits) return digits;
  }
  return null;
}

function normalizeState(raw: unknown): EvolutionState {
  // Formatos v2: fetchInstances traz `connectionStatus` no item;
  // connectionState traz { instance: { state } }. Aceita os dois
  // (e variantes antigas) em qualquer nível.
  const s = (raw as {
    instance?: { state?: string; connectionStatus?: string; status?: string };
    state?: string;
    connectionStatus?: string;
    status?: string;
  }) ?? {};
  const state = String(
    s.connectionStatus ?? s.instance?.connectionStatus ?? s.state ?? s.instance?.state ?? s.status ?? s.instance?.status ?? '',
  ).toLowerCase();
  if (state === 'open' || state === 'connected') return 'open';
  if (state === 'connecting') return 'connecting';
  if (state === 'close' || state === 'closed' || state === 'disconnected') return 'close';
  return 'unknown';
}

// Lista as instâncias (chave global). Formato v2.3.8: array de
// { id, name, connectionStatus, ownerJid, profileName, integration,
//   number, ... }. Versões antigas aninhavam em { instance: {...} }.
export async function fetchInstances(): Promise<{ name: string; state: EvolutionState; ownerNumber: string | null }[]> {
  const data = (await evo('/instance/fetchInstances')) as unknown;
  const list = Array.isArray(data)
    ? data
    : Array.isArray((data as { instances?: unknown })?.instances)
      ? ((data as { instances: unknown[] }).instances)
      : Array.isArray((data as { data?: unknown })?.data)
        ? ((data as { data: unknown[] }).data)
        : [];
  return list.map((i) => {
    const item = i as {
      instance?: { instanceName?: string; name?: string };
      instanceName?: string;
      name?: string;
    };
    return {
      name: String(item.name ?? item.instanceName ?? item.instance?.name ?? item.instance?.instanceName ?? ''),
      state: normalizeState(item),
      ownerNumber: extractOwnerNumber(item),
    };
  });
}

// exists=null quando não deu para listar (erro de rede/serviço):
// diferente de "não existe", para não tentar recriar à toa.
async function findInstance(): Promise<{ exists: boolean | null; state: EvolutionState; ownerNumber: string | null }> {
  try {
    const list = await fetchInstances();
    const found = list.find((i) => i.name === instanceName());
    return found
      ? { exists: true, state: found.state, ownerNumber: found.ownerNumber }
      : { exists: false, state: 'close', ownerNumber: null };
  } catch {
    return { exists: null, state: 'unknown', ownerNumber: null };
  }
}

export async function instanceExists(): Promise<boolean> {
  return (await findInstance()).exists === true;
}

// Estado da conexão da instância: open = WhatsApp conectado.
export async function getEvolutionStatus(): Promise<EvolutionStatus> {
  if (!evolutionConfigured()) {
    return { configured: false, instance: instanceName(), instanceExists: null, state: 'unknown', connected: false, connectedNumber: null };
  }
  const found = await findInstance();
  if (found.exists === false) {
    return { configured: true, instance: instanceName(), instanceExists: false, state: 'close', connected: false, connectedNumber: null };
  }
  try {
    const data = await evo(`/instance/connectionState/${instanceName()}`, {}, true);
    const state = normalizeState(data);
    // Se o connectionState vier sem estado reconhecível, usa o
    // connectionStatus da listagem.
    const finalState = state === 'unknown' ? found.state : state;
    const connected = finalState === 'open';
    return {
      configured: true,
      instance: instanceName(),
      instanceExists: true,
      state: finalState,
      connected,
      connectedNumber: connected ? (extractOwnerNumber(data) ?? found.ownerNumber) : null,
    };
  } catch (e) {
    if (found.exists === null && e instanceof EvolutionError && e.status === 404) {
      return { configured: true, instance: instanceName(), instanceExists: false, state: 'close', connected: false, connectedNumber: null };
    }
    return {
      configured: true,
      instance: instanceName(),
      instanceExists: found.exists,
      state: found.state,
      connected: found.state === 'open',
      connectedNumber: found.state === 'open' ? found.ownerNumber : null,
    };
  }
}

// Cria a instância se ela ainda não existir. Não é chamada
// automaticamente: o painel só cria quando o Samuel toca em
// "Gerar QR Code" sem instância. Se ela já existir (mesmo
// desconectada), devolve alreadyExists e o fluxo segue direto
// para o connect/QR, sem recriar.
export async function createInstance(): Promise<{ created: boolean; alreadyExists: boolean }> {
  if ((await findInstance()).exists === true) return { created: false, alreadyExists: true };
  try {
    // Payload v2.3.8: instanceName + qrcode + integration.
    await evo('/instance/create', {
      method: 'POST',
      body: JSON.stringify({ instanceName: instanceName(), qrcode: true, integration: 'WHATSAPP-BAILEYS' }),
    });
    return { created: true, alreadyExists: false };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const saysExists = /already exists|already in use|instance.*exists|já existe|ja existe|nome.*em uso/i.test(message);
    // Corrida/criação parcial: se a listagem agora mostra a
    // instância, trata como existente mesmo com outra mensagem.
    if (saysExists || (await findInstance()).exists === true) {
      return { created: false, alreadyExists: true };
    }
    throw e;
  }
}

// QR Code da Evolution para escanear no celular. Devolve a imagem
// pronta (data URL PNG, campo `base64` da Evolution) e, quando
// pedido com número, o código de 8 caracteres em vez do QR.
// Retorna null quando a Evolution ainda não emitiu o QR.
export async function getEvolutionQr(phoneDigits?: string): Promise<{ qrUrl: string | null; code: string | null }> {
  const suffix = phoneDigits ? `?number=${encodeURIComponent(phoneDigits)}` : '';
  const data = (await evo(`/instance/connect/${instanceName()}${suffix}`, {}, true)) as Record<string, unknown>;
  // v2.3.8 devolve { pairingCode, code, base64, count } na raiz;
  // algumas respostas aninham em { qrcode: { base64, code } }.
  const nested = (data.qrcode ?? {}) as Record<string, unknown>;
  const base64 = typeof data.base64 === 'string' && data.base64
    ? data.base64
    : typeof nested.base64 === 'string' && nested.base64
      ? nested.base64
      : null;
  const code = typeof data.code === 'string' && data.code
    ? data.code
    : typeof data.pairingCode === 'string' && data.pairingCode
      ? data.pairingCode
      : typeof nested.code === 'string' && nested.code
        ? nested.code
        : typeof nested.pairingCode === 'string' && nested.pairingCode
          ? nested.pairingCode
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

export async function sendEvolutionMediaToGroup(
  groupJid: string,
  mediaUrl: string,
  caption: string,
  mediatype: 'video' | 'image' | 'document',
  mimetype?: string,
  fileName?: string,
): Promise<unknown> {
  return evo(`/message/sendMedia/${instanceName()}`, {
    method: 'POST',
    body: JSON.stringify({
      number: groupJid,
      mediatype,
      mimetype: mimetype || (mediatype === 'video' ? 'video/mp4' : mediatype === 'image' ? 'image/jpeg' : 'application/octet-stream'),
      media: mediaUrl,
      caption,
      fileName: fileName || (mediatype === 'video' ? 'video.mp4' : mediatype === 'image' ? 'foto.jpg' : 'arquivo'),
    }),
  }, true);
}

// Áudio de voz/arquivo: endpoint próprio da Evolution
// (sendWhatsAppAudio), sem legenda — link/descrição vão em
// mensagem de texto separada quando houver.
export async function sendEvolutionAudioToGroup(groupJid: string, audioUrl: string): Promise<unknown> {
  return evo(`/message/sendWhatsAppAudio/${instanceName()}`, {
    method: 'POST',
    body: JSON.stringify({ number: groupJid, audio: audioUrl }),
  }, true);
}

// Figurinha (webp): endpoint sendSticker, também sem legenda.
export async function sendEvolutionStickerToGroup(groupJid: string, stickerUrl: string): Promise<unknown> {
  return evo(`/message/sendSticker/${instanceName()}`, {
    method: 'POST',
    body: JSON.stringify({ number: groupJid, sticker: stickerUrl }),
  }, true);
}

export async function sendEvolutionVideoToGroup(groupJid: string, mediaUrl: string, caption: string): Promise<unknown> {
  return sendEvolutionMediaToGroup(groupJid, mediaUrl, caption, 'video');
}

// Liga o webhook de mensagens recebidas apontando para o painel
// (captura automática de um grupo para outro). base64:
// true faz a mídia vir junto no payload, sem precisar baixar
// depois. O segredo, quando configurado, vai num header que o
// endpoint do painel confere antes de processar qualquer coisa.
export async function setEvolutionWebhook(url: string, secret?: string): Promise<unknown> {
  return evo(`/webhook/set/${instanceName()}`, {
    method: 'POST',
    body: JSON.stringify({
      webhook: {
        enabled: true,
        url,
        headers: secret ? { 'x-webhook-secret': secret } : {},
        byEvents: false,
        base64: true,
        events: ['MESSAGES_UPSERT'],
      },
    }),
  }, true);
}

// Baixa a mídia de uma mensagem recebida em base64 — caminho de
// reserva quando o webhook não trouxe o arquivo junto (em
// produção o webhook chegou sem base64 mesmo com base64:true).
//
// Importante: mandar SÓ a key não basta nesta instalação — a
// Evolution não guarda as mensagens recebidas no banco
// (DATABASE_SAVE_DATA_NEW_MESSAGE desligado), então ela não tem
// de onde recuperar a mídia e devolve erro/sem arquivo. O que
// funciona é mandar a mensagem COMPLETA como veio no webhook
// ({ key, message: { videoMessage/imageMessage: { url, mediaKey,
// ... } }, participant, ... }): é dela que o Baileys baixa e
// descriptografa o arquivo. Se a completa falhar, tenta a forma
// só-key como último recurso (instalações que salvam mensagens).
export async function getEvolutionMediaBase64(
  fullMessage: Record<string, unknown>,
): Promise<{ base64: string | null; mimetype: string | null }> {
  const key = (fullMessage.key ?? {}) as Record<string, unknown>;
  const attempts: Record<string, unknown>[] = [
    fullMessage,
    { key: { id: key.id, remoteJid: key.remoteJid, fromMe: key.fromMe ?? false, participant: key.participant } },
  ];
  let lastError: unknown = null;
  for (const message of attempts) {
    try {
      const data = (await evo(`/chat/getBase64FromMediaMessage/${instanceName()}`, {
        method: 'POST',
        body: JSON.stringify({ message, convertToMp4: false }),
      }, true)) as Record<string, unknown>;
      // Formatos de resposta: { base64, mimetype } na raiz (v2),
      // aninhado em media/data, ou com prefixo data:.
      const nested = [data, data.media, data.data].filter(
        (v): v is Record<string, unknown> => Boolean(v) && typeof v === 'object',
      );
      for (const item of nested) {
        if (typeof item.base64 === 'string' && item.base64.length > 100) {
          return {
            base64: item.base64.replace(/^data:[^;]+;base64,/, ''),
            mimetype: typeof item.mimetype === 'string' && item.mimetype ? item.mimetype : null,
          };
        }
      }
      lastError = new EvolutionError('resposta sem base64');
    } catch (e) {
      lastError = e;
    }
  }
  // Erro real para o chamador registrar (mensagem já sem segredos:
  // evo() redige a chave). Sem arquivo e sem erro = não acontece:
  // ou devolve base64, ou lança com o motivo.
  throw lastError instanceof Error ? lastError : new EvolutionError('sem arquivo');
}

export async function logoutEvolution(): Promise<void> {
  await evo(`/instance/logout/${instanceName()}`, { method: 'POST', body: '{}' }, true);
}

export function evolutionErrorMessage(e: unknown): string {
  if (e instanceof EvolutionError) {
    switch (e.message) {
      case 'EVOLUTION_NOT_CONFIGURED':
        return 'A conexão do WhatsApp ainda não está pronta. Tente de novo em alguns instantes.';
      case 'INSTANCE_NOT_FOUND':
        return 'A conexão do WhatsApp ainda não foi preparada. Toque em "Gerar QR Code" de novo.';
      default:
        return 'Não consegui falar com o WhatsApp agora. Tente de novo em alguns instantes.';
    }
  }
  return 'Não consegui falar com o WhatsApp agora. Tente de novo.';
}
