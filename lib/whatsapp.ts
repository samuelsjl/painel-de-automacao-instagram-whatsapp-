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

// Cache em memória da última carga do Blob: numa instância quente da
// Vercel (/tmp persiste entre invocações), recarregar o Blob a cada
// chamada custava segundos e, somado às esperas do socket, estourava
// o limite de 60 s da função — foi o que travou a geração do código
// em 2026-12-07 (10 timeouts seguidos em /api/whatsapp/pairing).
// Seguro: qualquer escrita nova no Blob parte de um socket cujo
// persist() também escreveu em /tmp nesta mesma instância, então
// arquivos frescos em /tmp implicam Blob atualizado.
let authCacheAt = 0;
const AUTH_CACHE_MS = 90_000;

async function loadAuthFromBlob(force = false): Promise<void> {
  if (!blobToken()) return;
  await fs.mkdir(AUTH_DIR, { recursive: true });
  if (!force && Date.now() - authCacheAt < AUTH_CACHE_MS) {
    try {
      const files = await fs.readdir(AUTH_DIR);
      if (files.length > 0) return;
    } catch {
      // sem arquivos: carrega do Blob abaixo.
    }
  }
  try {
    const { blobs } = await list({ prefix: AUTH_PREFIX });
    // Busca em paralelo: a versão sequencial somava um round-trip
    // por arquivo de credencial antes mesmo de abrir o socket.
    await Promise.all(
      blobs.map(async (blob) => {
        const name = blob.pathname.slice(AUTH_PREFIX.length);
        if (!name || name.includes('/')) return;
        const res = await fetch(blob.url, { cache: 'no-store' });
        if (!res.ok) return;
        const buf = Buffer.from(await res.arrayBuffer());
        await fs.writeFile(path.join(AUTH_DIR, name), buf);
      }),
    );
    authCacheAt = Date.now();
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
type AuthState = Awaited<ReturnType<typeof useMultiFileAuthState>>;

async function openSocket(preloaded?: AuthState): Promise<{
  sock: SocketHandle;
  saveCreds: () => Promise<void>;
  persist: () => Promise<void>;
}> {
  // Quem já carregou o estado (ex.: requestPairingCode, que precisa
  // inspecionar as credenciais antes de abrir o socket) passa ele
  // aqui — antes o estado era carregado 2x por chamada (pré-checagem
  // + openSocket), cada vez com list + fetch no Blob.
  const { state, saveCreds } = preloaded ?? (await (async () => {
    await loadAuthFromBlob();
    return useMultiFileAuthState(AUTH_DIR);
  })());
  // Sem fetchLatestBaileysVersion: a consulta remota ao GitHub custava
  // segundos e era um ponto de falha — a versão embutida na lib basta.
  const sock = makeWASocket({
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    logger,
    printQRInTerminal: false,
    browser: ['Painel Samuel', 'Chrome', '1.0'],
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

// Espera a conexão abrir. O Baileys reconecta sozinho quando o socket
// cai (exceto logout): um 'close' no meio do caminho NÃO é falha final,
// então só resolvemos antes do prazo se abrir ou se for logout (401).
// Resolver no primeiro 'close' era o bug que matava o pareamento.
function waitForConnection(
  sock: SocketHandle,
  timeoutMs: number,
): Promise<'open' | 'close'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      sock.ev.off('connection.update', handler);
      resolve('close');
    }, timeoutMs);
    const handler = (u: { connection?: string }) => {
      if (u.connection === 'open') {
        clearTimeout(timer);
        sock.ev.off('connection.update', handler);
        resolve('open');
      } else if (u.connection === 'close' && lastDisconnectCode(sock) === DisconnectReason.loggedOut) {
        clearTimeout(timer);
        sock.ev.off('connection.update', handler);
        resolve('close');
      }
    };
    sock.ev.on('connection.update', handler);
  });
}

// Espera só o websocket abrir (TCP/TLS + handshake WS, tipicamente
// 1–3 s). É o que `requestPairingCode` realmente precisa: o envio do
// código só exige `ws.isOpen`.
// BUG CORRIGIDO (2026-12-07): a geração esperava `waitForConnection`
// de até 25 s por `connection.update: 'open'` — mas, para uma
// identidade AINDA NÃO pareada, o 'open' do Baileys NUNCA chega antes
// do pareamento (o login só acontece depois que o celular digita o
// código). A espera sempre estourava os 25 s e, somada ao resto,
// a rota morria no timeout de 60 s da Vercel sem devolver o código
// (10 timeouts seguidos nos logs de produção em 2026-12-07).
async function waitForSocketOpen(sock: SocketHandle, timeoutMs: number): Promise<boolean> {
  try {
    const ws = (sock as unknown as { ws?: { isOpen?: boolean } }).ws;
    if (ws?.isOpen) return true;
    const wait = (sock as unknown as { waitForSocketOpen?: () => Promise<void> }).waitForSocketOpen;
    if (typeof wait !== 'function') return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        wait.call(sock),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('ws-timeout')), timeoutMs);
        }),
      ]);
      return true;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    return false;
  }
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

  // Código antigo pendente (gerado e nunca digitado) trava o handshake:
  // as três tentativas depois do primeiro código (21:31) falharam com o
  // socket sem abrir, sempre com `pairingCode` + `me.id` persistidos.
  // Identidade não registrada com código pendente = descartar e começar
  // uma identidade limpa, exatamente como na primeira tentativa, que
  // funcionou. Identidade registrada (pareamento concluído) nunca é
  // descartada aqui.
  const startedAt = Date.now();
  await loadAuthFromBlob();
  const pre = await useMultiFileAuthState(AUTH_DIR);
  if (!pre.state.creds.registered && pre.state.creds.pairingCode) {
    await clearWhatsAppAuth();
    authCacheAt = 0;
  }
  // Reaproveita o estado já carregado: evita o 2º load do Blob.
  const { sock, persist } = await openSocket(
    !pre.state.creds.registered && pre.state.creds.pairingCode
      ? undefined
      : pre,
  );
  try {
    // Se as credenciais já estiverem registradas, não há código a pedir.
    const creds = (sock.authState as { creds: AuthenticationCreds }).creds;
    if (creds.registered) {
      const state = await waitForConnection(sock, 10_000);
      await persist();
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
      if (state === 'open') throw new PairingError('ALREADY_CONNECTED');
      throw new PairingError('ALREADY_REGISTERED');
    }

    // Aguarda SÓ o websocket abrir (1–3 s). O pedido do código só
    // precisa de `ws.isOpen`; esperar o 'open' do Baileys aqui era o
    // bug que custava 25 s sempre (ver waitForSocketOpen).
    // Se o socket não abrir em 10 s, tenta uma vez com um socket novo
    // antes de desistir — o handshake do WhatsApp às vezes cai na
    // primeira tentativa e abre na segunda.
    let opened = await waitForSocketOpen(sock, 10_000);
    if (!opened) {
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
      const retry = await openSocket();
      try {
        opened = await waitForSocketOpen(retry.sock, 10_000);
        if (!opened) throw new PairingError('TIMEOUT');
        const code = await requestCodeOnce(retry.sock, fullPhone);
        const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
        await retry.persist();
        console.log(`[whatsapp] código gerado em ${Date.now() - startedAt}ms (2ª tentativa de socket).`);
        return { code: formatPairingCode(code), expiresAt, watch: makeWatcher(retry.sock, retry.persist) };
      } catch (e) {
        try {
          retry.sock.end(undefined);
        } catch {
          // ignore
        }
        throw e;
      }
    }
    const code = await requestCodeOnce(sock, fullPhone);
    const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
    await persist();
    console.log(`[whatsapp] código gerado em ${Date.now() - startedAt}ms.`);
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

// Uma tentativa de pedir o código, com prazo curto: o envio é
// imediato quando o websocket está aberto; se travar, falha rápido
// em vez de comer o orçamento de 60 s da função.
async function requestCodeOnce(sock: SocketHandle, fullPhone: string): Promise<string> {
  return Promise.race([
    sock.requestPairingCode(fullPhone),
    sleep(12_000).then(() => {
      throw new PairingError('TIMEOUT');
    }),
  ]).catch((e: unknown) => {
    if (e instanceof PairingError) throw e;
    // Loga o erro real no log da Vercel para diagnosticar a próxima
    // falha — sem isso só veríamos "CONNECTION_FAILED".
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[whatsapp] requestPairingCode falhou:', msg);
    // Bloqueio por tentativas demais: o WhatsApp limita pedidos de
    // código por número. Antes caía no genérico CONNECTION_FAILED e o
    // Samuel não sabia que era só esperar alguns minutos.
    if (/too many|rate limit|429/i.test(msg)) throw new PairingError('RATE_LIMITED');
    throw new PairingError('CONNECTION_FAILED');
  });
}

// Diz se ainda existe uma identidade de pareamento válida para o
// código guardado no banco: credenciais registradas OU com um código
// pendente igual ao guardado. Sem identidade, um código devolvido
// pelo caminho idempotente da rota de pareamento estaria morto — a
// tela mostraria um código "válido" que o WhatsApp recusaria ao
// digitar, porque a identidade por trás dele foi descartada (por
// exemplo, por um "Verificar conexão" que detectou logout e limpou
// a sessão). Nesse caso a rota deve gerar um código novo, não
// devolver o guardado.
export async function pairingIdentityMatches(code: string): Promise<boolean> {
  try {
    await loadAuthFromBlob();
    const { state } = await useMultiFileAuthState(AUTH_DIR);
    if (state.creds.registered) return true;
    const pending = String((state.creds as { pairingCode?: unknown }).pairingCode ?? '')
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase();
    const wanted = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    return Boolean(pending && wanted && pending === wanted);
  } catch {
    return false;
  }
}

// O pareamento se confirma por `creds.update` (o servidor marca as
// credenciais como registradas e pede reinício da conexão) — o evento
// `connection.update` com `connection: 'open'` só vem depois do
// reinício. O observador escuta os dois E verifica `registered` por
// polling a cada 1 s (o evento pode chegar antes do listener ou se
// perder na reconexão — o polling não deixa a confirmação passar
// batida), com prazo de 42 s.
// BUG CORRIGIDO (2026-12-07): o código digitado dentro do tempo não
// conectava porque (1) o observador morria antes do código expirar
// e (2) o "Verificar conexão" desistia sem deixar o socket conectar
// quando as credenciais salvas ainda diziam não registradas — as
// credenciais registradas só chegam PELO SOCKET, ao (re)conectar.
// Agora a confirmação confiável é o "Verificar conexão", que espera
// o registro chegar pelo socket (ver checkWhatsAppConnection).
function makeWatcher(sock: SocketHandle, persist: () => Promise<void>) {
  return (onConnected: () => Promise<void>) => {
    void (async () => {
      // A função da Vercel morre aos 60 s (maxDuration) e o observador
      // precisa terminar LIMPO antes disso — na versão anterior ele ia
      // até 52 s e a função era morta no meio, deixando um erro de
      // timeout no log a cada pareamento. Agora o observador cobre
      // 42 s e termina sozinho; o restante da confirmação fica por
      // conta do botão "Verificar conexão", que agora reconecta e
      // espera o registro chegar pelo socket (ver
      // checkWhatsAppConnection) — ele é o caminho confiável, não o
      // observador.
      const deadline = Date.now() + 42_000;
      let done = false;
      const finish = async () => {
        if (done) return;
        done = true;
        console.log('[whatsapp] observador: pareamento confirmado, persistindo credenciais.');
        // Persiste ANTES de avisar: se o "Verificar conexão" rodar
        // em outra instância, ele precisa ler as credenciais já
        // registradas no Blob — antes, a corrida entre persist e
        // verify fazia o verify ver credenciais antigas e devolver
        // connected:false mesmo com o pareamento concluído.
        await persist();
        await onConnected();
      };
      const onCreds = (creds: { registered?: boolean }) => {
        if (creds.registered) void finish();
      };
      const onConn = (u: { connection?: string }) => {
        if (u.connection === 'open') void finish();
        // CORREÇÃO (2026-12-07): registrar quando o socket cai durante
        // a espera. No caso do código MC33-ZTAH (22:11), o observador
        // encerrou sem confirmação e não havia nenhum registro de
        // queda do socket — sem isso é impossível saber se o WhatsApp
        // rejeitou o código ou se a sessão morreu antes de ele digitar.
        if (u.connection === 'close') {
          console.log(
            '[whatsapp] observador: socket fechou durante a espera, disconnect=',
            lastDisconnectCode(sock),
          );
        }
      };
      sock.ev.on('creds.update', onCreds);
      sock.ev.on('connection.update', onConn);
      try {
        // As credenciais podem já estar registradas (pareamento rápido).
        const creds = (sock.authState as { creds: { registered?: boolean } }).creds;
        if (creds.registered) await finish();
        while (!done && Date.now() < deadline) {
          await sleep(1_000);
          const now = (sock.authState as { creds: { registered?: boolean } }).creds;
          if (now.registered) await finish();
          if (lastDisconnectCode(sock) === DisconnectReason.loggedOut) break;
        }
        if (!done) {
          console.log('[whatsapp] observador: encerrou sem confirmação — se o código foi digitado depois, use "Verificar conexão".');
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
//
// CAUSA RAIZ DO BUG DE 2026-12-07 (código digitado dentro do tempo e
// mesmo assim "não conectou"): a versão anterior desistia no ato quando
// as credenciais salvas ainda diziam `registered: false` — fechava o
// socket sem nem deixar ele conectar. Mas as credenciais registradas só
// chegam PELO SOCKET: quando o celular aceita o código, o servidor do
// WhatsApp entrega as credenciais ao (re)conectar com aquela identidade.
// O observador de fundo morre aos ~42 s (a função serverless é morta
// aos 60 s) e o código vale 60 s — quem digitava depois do observador
// morrer ficava sem nenhum caminho de confirmação, porque o
// "Verificar conexão" também não deixava o socket conectar. Agora esta
// função ESPERA o registro chegar pelo socket (até o prazo) antes de
// declarar "não pareado" — ela é o caminho confiável de confirmação,
// e não o observador.
export async function checkWhatsAppConnection(timeoutMs = 20_000): Promise<{
  connected: boolean;
  loggedOut: boolean;
}> {
  const attempt = async (): Promise<{ connected: boolean; loggedOut: boolean; registered: boolean }> => {
    const { sock, persist } = await openSocket();
    const deadline = Date.now() + timeoutMs;
    try {
      // Se as credenciais ainda não estão registradas, espera o registro
      // chegar pelo socket: o celular pode já ter aceitado o código e o
      // servidor entrega as credenciais registradas ao (re)conectar com
      // esta identidade. Desistir aqui sem esperar era o bug.
      const waitRegistered = async (): Promise<boolean> => {
        while (Date.now() < deadline) {
          if ((sock.authState as { creds: { registered?: boolean } }).creds.registered) return true;
          if (lastDisconnectCode(sock) === DisconnectReason.loggedOut) return false;
          await sleep(500);
        }
        return (sock.authState as { creds: { registered?: boolean } }).creds.registered ?? false;
      };
      const registered = (sock.authState as { creds: AuthenticationCreds }).creds.registered
        ? true
        : await waitRegistered();
      if (!registered) {
        const loggedOut = lastDisconnectCode(sock) === DisconnectReason.loggedOut;
        if (loggedOut) await clearWhatsAppAuth();
        console.log('[whatsapp] verify: credenciais ainda não registradas após esperar — código não aceito ou expirado.');
        return { connected: false, loggedOut, registered: false };
      }
      const remaining = Math.max(3_000, deadline - Date.now());
      const state = await waitForConnection(sock, remaining);
      if (state === 'open') {
        await persist();
        console.log('[whatsapp] verify: conectado.');
        return { connected: true, loggedOut: false, registered: true };
      }
      const code = lastDisconnectCode(sock);
      const loggedOut = code === DisconnectReason.loggedOut;
      if (loggedOut) await clearWhatsAppAuth();
      console.log('[whatsapp] verify: registrado mas a conexão não abriu.');
      return { connected: false, loggedOut, registered: true };
    } catch {
      return { connected: false, loggedOut: false, registered: false };
    } finally {
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
    }
  };

  const first = await attempt();
  if (first.connected || first.loggedOut || !first.registered) return first;
  // Identidade registrada mas a conexão não abriu: logo após o
  // pareamento o socket do Baileys às vezes precisa de uma segunda
  // tentativa (o servidor pede reinício da conexão). Uma tentativa
  // só devolvia connected:false mesmo com o código digitado certo.
  const second = await attempt();
  return second;
}

// Pré-aquecimento: abre o socket do WhatsApp e fecha. Serve para a
// tela de Conexões chamar ao abrir — o import do Baileys, a carga do
// Blob e o handshake do websocket acontecem antes do clique em
// "Gerar código", que aí só precisa pedir o código. Não deixa o
// socket aberto (duas sessões com a mesma identidade brigariam).
export async function warmWhatsAppSession(): Promise<{ ready: boolean; ms: number }> {
  const startedAt = Date.now();
  try {
    const { sock, persist } = await openSocket();
    try {
      const ready = await waitForSocketOpen(sock, 10_000);
      await persist();
      return { ready, ms: Date.now() - startedAt };
    } finally {
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
    }
  } catch {
    return { ready: false, ms: Date.now() - startedAt };
  }
}

// Sincroniza os contatos do WhatsApp: lê todos os grupos em que a
// conta participa (groupFetchAllParticipating) e salva os participantes
// de cada grupo (nome + número) e os próprios grupos. Exige a sessão
// pareada — sem pareamento, devolve { connected: false } e quem chama
// mostra o erro, sem inventar contatos.
export interface SyncedContact {
  name: string;
  phone: string;
  groupName: string;
}

export interface SyncedGroup {
  name: string;
  memberCount: number;
}

export async function syncWhatsAppContacts(): Promise<{
  connected: boolean;
  groups: SyncedGroup[];
  contacts: SyncedContact[];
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
      return { connected: false, groups: [], contacts: [] };
    }
    const state = await waitForConnection(sock, 25_000);
    if (state !== 'open') {
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
      return { connected: false, groups: [], contacts: [] };
    }
    const all = await Promise.race([
      sock.groupFetchAllParticipating(),
      sleep(20_000).then(() => {
        throw new PairingError('TIMEOUT');
      }),
    ]).catch((e: unknown) => {
      if (e instanceof PairingError) throw e;
      throw new PairingError('CONNECTION_FAILED');
    });
    const groups: SyncedGroup[] = [];
    const contacts: SyncedContact[] = [];
    const seen = new Set<string>();
    for (const meta of Object.values(all)) {
      const groupName = String((meta as { subject?: string }).subject ?? '').trim();
      if (!groupName) continue;
      const participants = Array.isArray((meta as { participants?: unknown[] }).participants)
        ? ((meta as { participants?: unknown[] }).participants as Array<{ id?: string; notify?: string }>)
        : [];
      const members = participants.filter((p) => typeof p.id === 'string' && p.id.endsWith('@s.whatsapp.net'));
      groups.push({ name: groupName, memberCount: members.length });
      for (const p of members) {
        const phone = p.id!.replace('@s.whatsapp.net', '').replace(/\D/g, '');
        const key = `${groupName}|${phone}`;
        if (!phone || seen.has(key)) continue;
        seen.add(key);
        contacts.push({ name: (p.notify ?? '').trim() || phone, phone, groupName });
      }
    }
    await persist();
    try {
      sock.end(undefined);
    } catch {
      // ignore
    }
    return { connected: true, groups, contacts };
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

// Envio real ao WhatsApp: conecta com a sessão pareada, localiza cada
// grupo pelo nome (groupFetchAllParticipating) e envia o vídeo com a
// legenda original + link do post. Sem arquivo de vídeo (posts de
// terceiros não entregam MP4 — ver README), envia a imagem da capa se
// houver, senão o texto com legenda + link. Sem pareamento, devolve
// ok:false para todos, sem inventar envio.
export interface VideoToSend {
  id: number;
  caption: string;
  postUrl: string;
  videoUrl: string | null;
  thumbnailUrl: string | null;
}

export interface SendResult {
  videoId: number;
  group: string;
  ok: boolean;
  error?: string;
}

export async function sendVideosToGroups(
  videos: VideoToSend[],
  groupNames: string[],
): Promise<SendResult[]> {
  const failAll = (error: string): SendResult[] =>
    videos.flatMap((v) => groupNames.map((g) => ({ videoId: v.id, group: g, ok: false, error })));
  const { sock, persist } = await openSocket();
  try {
    const creds = (sock.authState as { creds: AuthenticationCreds }).creds;
    if (!creds.registered) {
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
      return failAll('whatsapp-nao-conectado');
    }
    const state = await waitForConnection(sock, 25_000);
    if (state !== 'open') {
      try {
        sock.end(undefined);
      } catch {
        // ignore
      }
      return failAll('whatsapp-nao-abriu');
    }
    const all = await Promise.race([
      sock.groupFetchAllParticipating(),
      sleep(20_000).then(() => {
        throw new PairingError('TIMEOUT');
      }),
    ]).catch((e: unknown) => {
      if (e instanceof PairingError) throw e;
      throw new PairingError('CONNECTION_FAILED');
    });
    const jidByName = new Map<string, string>();
    for (const meta of Object.values(all)) {
      const subject = String((meta as { subject?: string }).subject ?? '').trim();
      if (subject) jidByName.set(subject.toLowerCase(), (meta as { id: string }).id);
    }
    const results: SendResult[] = [];
    for (const video of videos) {
      const text = `${video.caption ? `${video.caption}\n\n` : ''}${video.postUrl}`;
      for (const name of groupNames) {
        const jid = jidByName.get(name.toLowerCase());
        if (!jid) {
          results.push({ videoId: video.id, group: name, ok: false, error: 'grupo-nao-encontrado-no-whatsapp' });
          continue;
        }
        try {
          if (video.videoUrl) {
            await sock.sendMessage(jid, { video: { url: video.videoUrl }, caption: text });
          } else if (video.thumbnailUrl) {
            await sock.sendMessage(jid, { image: { url: video.thumbnailUrl }, caption: text });
          } else {
            await sock.sendMessage(jid, { text });
          }
          results.push({ videoId: video.id, group: name, ok: true });
        } catch (e) {
          console.error('[whatsapp] falha ao enviar ao grupo', name, ':', e instanceof Error ? e.message : String(e));
          results.push({ videoId: video.id, group: name, ok: false, error: 'falha-envio' });
        }
      }
    }
    await persist();
    try {
      sock.end(undefined);
    } catch {
      // ignore
    }
    return results;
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

export function pairingErrorMessage(e: unknown): string {
  if (e instanceof PairingError) {
    switch (e.message) {
      case 'ALREADY_CONNECTED':
        return 'WhatsApp já está pareado.';
      case 'ALREADY_REGISTERED':
        return 'WhatsApp já pareado neste aparelho, mas a conexão não abriu agora. Toque em "Verificar conexão".';
      case 'TIMEOUT':
        return 'O WhatsApp demorou demais para responder. Tente gerar o código de novo.';
      case 'RATE_LIMITED':
        return 'O WhatsApp bloqueou novas tentativas por enquanto (muitas tentativas seguidas). Aguarde alguns minutos e gere um código novo.';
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
