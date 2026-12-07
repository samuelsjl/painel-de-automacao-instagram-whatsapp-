// Pareamento real do WhatsApp Web via protocolo (Baileys), sem navegador.
//
// Por que Baileys e não um navegador na Vercel: uma função serverless não
// tem Chromium persistente nem sessão de navegador — e o código de 8
// caracteres do WhatsApp Web só é emitido por uma sessão viva do WhatsApp
// Web. A biblioteca Baileys fala o protocolo do WhatsApp Web direto por
// websocket: `requestPairingCode(numero)` pede ao servidor do WhatsApp
// um código real, que o celular aceita em
// Aparelhos conectados → Conectar um aparelho → Conectar com número de
// telefone. Nenhum código é inventado: se o WhatsApp não devolver um
// código, a rota devolve erro (e a tela mostra "tentar de novo").
//
// Persistência da sessão: as credenciais da identidade (chaves de
// registro, sem as quais o código digitado não vira uma sessão) ficam
// em arquivos `wa-auth-*` no Vercel Blob (mesmo store do painel), e
// são restauradas a cada chamada. O arquivo de credenciais nunca é
// devolvido por nenhuma API do painel — só as rotas de pareamento, no
// servidor, o leem.
//
// Ciclo de vida do código: o código vale cerca de 60 segundos. A rota
// de pareamento devolve o código na hora e, em segundo plano
// (`waitUntil`), mantém o socket aberto esperando a confirmação: se o
// Samuel digitar o código no celular dentro desse tempo, o socket
// recebe as credenciais e o painel marca "conectado" sozinho. Se o
// socket de fundo morrer antes, o botão "Verificar conexão" reconecta
// com as credenciais persistidas — se o celular já autorizou aquela
// identidade, a conexão abre e o painel marca "conectado".
import { del, list, put } from '@vercel/blob';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  initAuthCreds,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type AuthenticationCreds,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { promises as fs } from 'fs';
import path from 'path';

const AUTH_DIR = path.join('/tmp', 'wa-auth');
const AUTH_PREFIX = 'wa-auth-';
const CODE_TTL_MS = 60_000;

const logger = pino({ level: 'silent' });
const blobToken = () => process.env.BLOB_READ_WRITE_TOKEN || '';

export const PAIRING_CODE_TTL_SECONDS = 60;

export class PairingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PairingError';
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Persistência das credenciais no Blob (ou só /tmp em dev) ---

async function loadAuthFromBlob(): Promise<void> {
  if (!blobToken()) return;
  await fs.mkdir(AUTH_DIR, { recursive: true });
  try {
    const { blobs } = await list({ prefix: AUTH_PREFIX });
    for (const blob of blobs) {
      const name = blob.pathname.slice(AUTH_PREFIX.length);
      if (!name || name.includes('/')) continue;
      const res = await fetch(blob.url, { cache: 'no-store' });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      await fs.writeFile(path.join(AUTH_DIR, name), buf);
    }
  } catch {
    // Sem credenciais salvas ainda: começa uma identidade nova.
  }
}

async function saveAuthToBlob(): Promise<void> {
  if (!blobToken()) return;
  try {
    const files = await fs.readdir(AUTH_DIR);
    for (const file of files) {
      const data = await fs.readFile(path.join(AUTH_DIR, file));
      await put(`${AUTH_PREFIX}${file}`, data, {
        access: 'public',
        addRandomSuffix: false,
        contentType: 'application/json',
      });
    }
  } catch {
    // Best-effort: a identidade em /tmp ainda vale nesta invocação.
  }
}

export async function clearWhatsAppAuth(): Promise<void> {
  try {
    await fs.rm(AUTH_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }
  if (!blobToken()) return;
  try {
    const { blobs } = await list({ prefix: AUTH_PREFIX });
    const urls = blobs.map((b) => b.url);
    if (urls.length > 0) await del(urls);
  } catch {
    // ignore
  }
}

type SocketHandle = Awaited<ReturnType<typeof makeWASocket>>;

async function openSocket(): Promise<{
  sock: SocketHandle;
  saveCreds: () => Promise<void>;
  persist: () => Promise<void>;
}> {
  await loadAuthFromBlob();
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  let version: [number, number, number] | undefined;
  try {
    const v = await fetchLatestBaileysVersion();
    version = v.version as [number, number, number];
  } catch {
    version = undefined;
  }
  const sock = makeWASocket({
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    logger,
    printQRInTerminal: false,
    browser: ['Painel Samuel', 'Chrome', '1.0'],
    version,
    syncFullHistory: false,
  });
  const persist = async () => {
    try {
      await saveCreds();
    } catch {
      // ignore
    }
    await saveAuthToBlob();
  };
  sock.ev.on('creds.update', () => void persist());
  return { sock, saveCreds, persist };
}

function waitForConnection(
  sock: SocketHandle,
  timeoutMs: number,
): Promise<'open' | 'close'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('close'), timeoutMs);
    const handler = (u: { connection?: string }) => {
      if (u.connection === 'open') {
        clearTimeout(timer);
        sock.ev.off('connection.update', handler);
        resolve('open');
      } else if (u.connection === 'close') {
        clearTimeout(timer);
        sock.ev.off('connection.update', handler);
        resolve('close');
      }
    };
    sock.ev.on('connection.update', handler);
  });
}

function lastDisconnectCode(sock: SocketHandle): number | undefined {
  try {
    const err = (sock as unknown as { lastDisconnect?: { error?: { output?: { statusCode?: number } } } })
      .lastDisconnect?.error as { output?: { statusCode?: number } } | undefined;
    return err?.output?.statusCode;
  } catch {
    return undefined;
  }
}

// Pede um código real de pareamento ao WhatsApp. Retorna o código e
// quando ele expira. Mantém o socket aberto para o observador de fundo
// (`watchPairing`) confirmar a conexão quando o código for digitado.
export async function requestPairingCode(phoneDigits: string): Promise<{
  code: string;
  expiresAt: string;
  watch: (onConnected: () => Promise<void>) => void;
}> {
  const phone = phoneDigits.replace(/\D/g, '');
  if (phone.length < 10) throw new PairingError('Informe o número de WhatsApp com DDD.');
  const fullPhone = phone.startsWith('55') ? phone : `55${phone}`;

  const { sock, persist } = await openSocket();
  try {
    // Se as credenciais já estiverem registradas, não há código a pedir.
    const creds = (sock.authState as { creds: AuthenticationCreds }).creds;
    if (creds.registered) {
      const state = await waitForConnection(sock, 15_000);
      if (state === 'open') {
        await persist();
        try {
          sock.end(undefined);
        } catch {
          // ignore
        }
        throw new PairingError('ALREADY_CONNECTED');
      }
    }

    // Aguarda o websocket abrir (ou falha rápido, sem travar a tela).
    // O Baileys só emite 'open' depois do handshake de autenticação,
    // que para uma identidade ainda não pareada pode demorar — mas o
    // pedido do código só precisa do websocket aberto (sendRawMessage
    // verifica ws.isOpen), então 10 s bastam; depois disso tentamos
    // pedir o código mesmo assim e falhamos rápido se o socket morreu.
    const opened = await Promise.race([
      waitForConnection(sock, 10_000),
      sleep(10_000).then(() => 'close' as const),
    ]);
    if (opened !== 'open') {
      // Credenciais novas costumam ficar "connecting" até o pareamento;
      // tenta pedir o código mesmo assim — o Baileys enfileira o pedido.
      // Se o socket estiver morto, requestPairingCode lança.
      const code0 = await Promise.race([
        sock.requestPairingCode(fullPhone),
        sleep(20_000).then(() => {
          throw new PairingError('TIMEOUT');
        }),
      ]).catch((e: unknown) => {
        if (e instanceof PairingError) throw e;
        throw new PairingError('CONNECTION_FAILED');
      });
      const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
      await persist();
      return { code: formatPairingCode(code0), expiresAt, watch: makeWatcher(sock, persist) };
    }

    const code = await Promise.race([
      sock.requestPairingCode(fullPhone),
      sleep(20_000).then(() => {
        throw new PairingError('TIMEOUT');
      }),
    ]).catch((e: unknown) => {
      if (e instanceof PairingError) throw e;
      throw new PairingError('CONNECTION_FAILED');
    });
    const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
    await persist();
    return { code: formatPairingCode(code), expiresAt, watch: makeWatcher(sock, persist) };
  } catch (e) {
    try {
      sock.end(undefined);
    } catch {
      // ignore
    }
    if (e instanceof PairingError) throw e;
    throw new PairingError('CONNECTION_FAILED');
  }
}

// O pareamento se confirma por `creds.update` (o servidor marca as
// credenciais como registradas e pede reinício da conexão) — o evento
// `connection.update` com `connection: 'open'` só vem depois do
// reinício. O observador escuta os dois, com prazo de ~110 s.
function makeWatcher(sock: SocketHandle, persist: () => Promise<void>) {
  return (onConnected: () => Promise<void>) => {
    void (async () => {
      const deadline = Date.now() + 110_000;
      let done = false;
      const finish = async () => {
        if (done) return;
        done = true;
        await persist();
        await onConnected();
      };
      const onCreds = (creds: { registered?: boolean }) => {
        if (creds.registered) void finish();
      };
      const onConn = (u: { connection?: string }) => {
        if (u.connection === 'open') void finish();
      };
      sock.ev.on('creds.update', onCreds);
      sock.ev.on('connection.update', onConn);
      try {
        // As credenciais podem já estar registradas (pareamento rápido).
        const creds = (sock.authState as { creds: { registered?: boolean } }).creds;
        if (creds.registered) await finish();
        while (!done && Date.now() < deadline) {
          await sleep(2_000);
          if (lastDisconnectCode(sock) === DisconnectReason.loggedOut) break;
        }
      } catch {
        // Observador de fundo: nunca derruba a resposta.
      } finally {
        try {
          sock.ev.off('creds.update', onCreds);
          sock.ev.off('connection.update', onConn);
        } catch {
          // ignore
        }
        try {
          sock.end(undefined);
        } catch {
          // ignore
        }
      }
    })();
  };
}

function formatPairingCode(raw: string): string {
  const clean = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return clean;
}

// Reconecta com as credenciais persistidas e diz se o WhatsApp aceitou
// o pareamento (ou seja, se o Samuel já digitou o código no celular).
export async function checkWhatsAppConnection(timeoutMs = 25_000): Promise<{
  connected: boolean;
  loggedOut: boolean;
}> {
  const { sock, persist } = await openSocket();
  try {
    const creds = (sock.authState as { creds: AuthenticationCreds }).creds;
    if (!creds.registered) {
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
      return { connected: false, loggedOut: false };
    }
    const state = await waitForConnection(sock, timeoutMs);
    if (state === 'open') {
      await persist();
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
      return { connected: true, loggedOut: false };
    }
    const code = lastDisconnectCode(sock);
    const loggedOut = code === DisconnectReason.loggedOut;
    if (loggedOut) await clearWhatsAppAuth();
    try {
      sock.end(undefined);
    } catch {
      // ignore
    }
    return { connected: false, loggedOut };
  } catch {
    try {
      sock.end(undefined);
    } catch {
      // ignore
    }
    return { connected: false, loggedOut: false };
  }
}

export function pairingErrorMessage(e: unknown): string {
  if (e instanceof PairingError) {
    switch (e.message) {
      case 'ALREADY_CONNECTED':
        return 'WhatsApp já está pareado.';
      case 'TIMEOUT':
        return 'O WhatsApp demorou demais para responder. Tente gerar o código de novo.';
      case 'CONNECTION_FAILED':
        return 'Não consegui falar com o WhatsApp agora. Confira a internet e tente gerar o código de novo.';
      default:
        return e.message;
    }
  }
  return 'Não consegui gerar o código agora. Tente de novo.';
}

// Referência para não deixar import sem uso em builds estritos.
void initAuthCreds;
