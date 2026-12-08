// Cliente do serviço persistente do WhatsApp (wa-service/).
//
// Quando WA_SERVICE_URL está configurada, o painel fala por HTTP com o
// serviço sempre ligado (o socket do Baileys fica vivo lá) em vez de
// abrir um socket novo a cada chamada serverless — era o socket
// morrendo aos 60 s que fazia o WhatsApp rejeitar o código mesmo
// dentro do prazo. Sem WA_SERVICE_URL, usa o Baileys local
// (lib/whatsapp.ts) como antes — o fallback é automático.
//
// Autenticação: cada chamada leva o header x-wa-service-token com
// WA_SERVICE_TOKEN, o mesmo valor configurado no serviço. Sem o
// token, o serviço devolve 401 e o painel trata como erro de conexão.
import {
  PAIRING_CODE_TTL_SECONDS,
  PairingError,
  checkWhatsAppConnection as localCheck,
  clearWhatsAppAuth as localClear,
  pairingErrorMessage as localErrorMessage,
  pairingIdentityMatches as localIdentityMatches,
  requestPairingCode as localRequest,
  sendVideosToGroups as localSend,
  syncWhatsAppContacts as localSync,
  warmWhatsAppSession as localWarm,
  type SendResult,
  type SyncedContact,
  type SyncedGroup,
  type VideoToSend,
} from './whatsapp';

export { PAIRING_CODE_TTL_SECONDS, PairingError };
export type { SendResult, SyncedContact, SyncedGroup, VideoToSend };

const serviceUrl = () => (process.env.WA_SERVICE_URL || '').replace(/\/+$/, '');
const serviceToken = () => process.env.WA_SERVICE_TOKEN || '';
const enabled = () => Boolean(serviceUrl() && serviceToken());

async function call<T>(path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
  const res = await fetch(`${serviceUrl()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-wa-service-token': serviceToken() },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = String(data.error ?? 'CONNECTION_FAILED');
    throw new PairingError(code);
  }
  return data as T;
}

async function get<T>(path: string, timeoutMs = 10_000): Promise<T> {
  const res = await fetch(`${serviceUrl()}${path}`, {
    headers: { 'x-wa-service-token': serviceToken() },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = String(data.error ?? 'CONNECTION_FAILED');
    throw new PairingError(code);
  }
  return data as T;
}

async function getStatus(): Promise<{ connected: boolean; registered: boolean; pendingCode: string | null; phoneCodeExpiresAt: string | null; loggedOut: boolean }> {
  return get<{ connected: boolean; registered: boolean; pendingCode: string | null; phoneCodeExpiresAt: string | null; loggedOut: boolean }>('/status', 10_000);
}

// QR de pareamento do serviço persistente. `waitMs` é quanto tempo
// esperar o Baileys emitir o QR (o socket emite quando conecta e o
// servidor envia o stanza pair-device). Sem WA_SERVICE_URL o QR não
// existe: o fallback local (serverless) nunca emite QR.
export async function getWhatsAppQr(waitMs = 25_000): Promise<{ qr: string; updatedAt: string } | null> {
  if (!enabled()) throw new PairingError('QR_UNAVAILABLE');
  try {
    return await get<{ qr: string; updatedAt: string }>(`/qr?waitMs=${Math.min(Math.max(waitMs, 0), 55_000)}`, waitMs + 10_000);
  } catch (e) {
    // 404 = o socket ainda não emitiu QR (ex.: rede bloqueada ou
    // servidor fechou a conexão antes do pair-device). Não é erro
    // fatal: o painel mostra "gerando…" e tenta de novo.
    if (e instanceof PairingError && e.message === 'NO_QR_YET') return null;
    throw e;
  }
}

export async function requestPairingCode(phoneDigits: string): Promise<{
  code: string;
  expiresAt: string;
  watch: (onConnected: () => Promise<void>) => void;
}> {
  if (!enabled()) return localRequest(phoneDigits);
  const startedAt = Date.now();
  const data = await call<{ code: string; expiresAt: string; generatedInMs: number }>('/pairing', { phone: phoneDigits }, 30_000);
  // No serviço persistente o socket já está vivo: o observador só
  // precisa perguntar ao serviço se já conectou — não há função
  // serverless morrendo no meio do caminho.
  const watch = (onConnected: () => Promise<void>) => {
    void (async () => {
      const deadline = Date.now() + 55_000;
      while (Date.now() < deadline) {
        try {
          const s = await getStatus();
          if (s.registered) { await onConnected(); return; }
        } catch { /* tenta de novo */ }
        await new Promise((r) => setTimeout(r, 2_000));
      }
    })();
  };
  return { code: data.code, expiresAt: data.expiresAt, watch, generatedInMs: Date.now() - startedAt } as { code: string; expiresAt: string; watch: (onConnected: () => Promise<void>) => void };
}

export async function checkWhatsAppConnection(timeoutMs = 20_000): Promise<{ connected: boolean; loggedOut: boolean }> {
  if (!enabled()) return localCheck(timeoutMs);
  const data = await call<{ connected: boolean; registered: boolean; loggedOut: boolean }>('/verify', { timeoutMs }, Math.min(timeoutMs + 10_000, 55_000));
  return { connected: data.connected, loggedOut: data.loggedOut };
}

export async function clearWhatsAppAuth(): Promise<void> {
  if (!enabled()) return localClear();
  await call('/disconnect', {});
}

export async function pairingIdentityMatches(code: string): Promise<boolean> {
  if (!enabled()) return localIdentityMatches(code);
  try {
    const s = await getStatus();
    if (s.registered) return true;
    const pending = String(s.pendingCode ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const wanted = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    return Boolean(pending && wanted && pending === wanted);
  } catch {
    return false;
  }
}

export async function warmWhatsAppSession(): Promise<{ ready: boolean; ms: number }> {
  if (!enabled()) return localWarm();
  const data = await call<{ ready: boolean; ms: number }>('/warm', {}, 15_000);
  return data;
}

export async function syncWhatsAppContacts(): Promise<{ connected: boolean; groups: SyncedGroup[]; contacts: SyncedContact[] }> {
  if (!enabled()) return localSync();
  return call<{ connected: boolean; groups: SyncedGroup[]; contacts: SyncedContact[] }>('/contacts/sync', {}, 55_000);
}

export async function sendVideosToGroups(videos: VideoToSend[], groupNames: string[]): Promise<SendResult[]> {
  if (!enabled()) return localSend(videos, groupNames);
  const data = await call<{ results: SendResult[] }>('/send', { videos, groups: groupNames }, 55_000);
  return data.results;
}

export function pairingErrorMessage(e: unknown): string {
  if (!enabled()) return localErrorMessage(e);
  if (e instanceof PairingError) {
    switch (e.message) {
      case 'ALREADY_CONNECTED': return 'WhatsApp já está pareado.';
      case 'ALREADY_REGISTERED': return 'WhatsApp já pareado neste aparelho, mas a conexão não abriu agora. Toque em "Verificar conexão".';
      case 'TIMEOUT': return 'O WhatsApp demorou demais para responder. Tente gerar o código de novo.';
      case 'RATE_LIMITED': return 'O WhatsApp bloqueou novas tentativas por enquanto (muitas tentativas seguidas). Aguarde alguns minutos e gere um código novo.';
      case 'QR_UNAVAILABLE': return 'O QR Code precisa do serviço do WhatsApp sempre ligado, que não está configurado. Use o pareamento por código.';
      case 'PAIRING_CODE_PENDING': return 'Há um código de pareamento válido agora — use ele, ou espere expirar para gerar o QR.';
      case 'NO_QR_YET': return 'O WhatsApp ainda não emitiu o QR Code. Aguarde alguns segundos e toque em "Gerar QR Code" de novo.';
      case 'CONNECTION_FAILED': return 'Não consegui falar com o serviço do WhatsApp agora. Confira se ele está no ar e tente de novo.';
      default: return e.message;
    }
  }
  return 'Não consegui gerar o código agora. Tente de novo.';
}
