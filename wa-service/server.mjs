// Serviço persistente do WhatsApp (Baileys) — sempre ligado.
//
// Por que existe: no serverless da Vercel cada função morre aos 60 s.
// O socket do Baileys morria junto, a identidade trocava e o WhatsApp
// rejeitava o código mesmo dentro do prazo (caso MC33-ZTAH, 22:11 de
// 2026-12-07: código com 25 s restantes e erro "Não foi possível
// conectar o dispositivo"). Aqui o processo fica vivo: o socket abre
// uma vez, reconecta sozinho quando cai, e o código de pareamento e a
// confirmação acontecem na MESMA sessão.
//
// O painel continua na Vercel; só o WhatsApp vive aqui. O painel fala
// com este serviço por HTTP (ver ../lib/wa-service.ts) quando a
// variável WA_SERVICE_URL estiver configurada. Sem ela, o painel usa
// o Baileys local (serverless, instável) como antes.
//
// Segurança: todas as rotas (menos /health) exigem o header
// `x-wa-service-token` igual a WA_SERVICE_TOKEN. Nunca coloque esse
// token no código nem no README — ele vai como variável de ambiente
// no Railway/Fly.io e na Vercel. As credenciais da identidade
// (wa-auth-*) ficam no disco persistente deste serviço e, quando
// BLOB_READ_WRITE_TOKEN estiver configurado, também são espelhadas no
// Vercel Blob com o mesmo prefixo que o painel usa, para o fallback
// local continuar funcionando.
//
// API:
//   GET  /health          { ok, connected, registered, uptimeSeconds }
//   POST /pairing {phone} { code, expiresAt, generatedInMs } | 409 ALREADY_REGISTERED | 429 RATE_LIMITED
//   POST /verify {timeoutMs?} { connected, registered, loggedOut }
//   POST /send   {videos:[{id,caption,postUrl,videoUrl,thumbnailUrl}], groups:[nome]}
//   POST /contacts/sync  { connected, groups, contacts }
//   POST /warm            { ready, ms }
//   POST /disconnect      { ok } — limpa a identidade (logout)
//   GET  /status          { connected, registered, pendingCode, phoneCodeExpiresAt }
//   GET  /qr?waitMs=25000 { qr, updatedAt } | 404 NO_QR_YET | 409 ALREADY_REGISTERED | 409 PAIRING_CODE_PENDING
//     — o QR mais recente emitido pelo Baileys (connection.update).
//     O painel converte a string em imagem e mostra para escanear.
//     O QR gira a cada ~20-60 s; o painel busca de novo enquanto
//     estiver aguardando pareamento.
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  initAuthCreds,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const AUTH_DIR = process.env.WA_AUTH_DIR || path.join(__dirname, 'wa-auth');
const STATE_FILE = path.join(AUTH_DIR, 'pairing-state.json');
const CODE_TTL_MS = 60_000;
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN || '';
const SERVICE_TOKEN = process.env.WA_SERVICE_TOKEN || '';
const logger = pino({ level: 'silent' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const startedAt = Date.now();

// --- estado do código pendente (memória + disco, sobrevive a restart) ---
let pairingState = { code: null, expiresAt: null, phone: null };
async function loadPairingState() {
  try {
    const raw = await fs.readFile(STATE_FILE, 'utf8');
    const s = JSON.parse(raw);
    if (s.expiresAt && Date.parse(s.expiresAt) > Date.now()) pairingState = s;
  } catch { /* sem estado pendente */ }
}
async function savePairingState() {
  try {
    await fs.mkdir(AUTH_DIR, { recursive: true });
    await fs.writeFile(STATE_FILE, JSON.stringify(pairingState));
  } catch { /* best-effort */ }
}
async function clearPairingState() {
  pairingState = { code: null, expiresAt: null, phone: null };
  await savePairingState();
}

// --- QR mais recente emitido pelo Baileys ---
// makeWASocket emite `connection.update` com `u.qr` (a string do QR)
// quando o socket não está pareado; o QR gira a cada rotação. O
// painel busca esse QR em GET /qr e mostra a imagem para escanear.
// Limpa quando a conexão abrir/registrar ou quando as credenciais
// forem descartadas (401), para nunca exibir um QR morto.
// TTL do QR no Baileys: o primeiro vale 60 s, os seguintes 20 s —
// por isso cada emissão guarda seu próprio ttlMs, e qrFresh() só
// aceita um QR dentro da validade (com 1 s de margem).
let latestQr = { qr: null, updatedAt: null, ttlMs: 0 };
let qrEmissions = 0; // emissões de QR do socket atual
function clearQr() {
  latestQr = { qr: null, updatedAt: null, ttlMs: 0 };
}
function qrFresh() {
  if (!latestQr.qr || !latestQr.updatedAt || !latestQr.ttlMs) return false;
  return Date.now() - Date.parse(latestQr.updatedAt) < latestQr.ttlMs - 1000;
}

// --- espelho das credenciais no Vercel Blob (best-effort) ---
// Todas as operações no espelho passam por uma fila serializada: um
// save disparado por um socket que depois tomou 401 nunca executa
// DEPOIS do delete da limpeza (ressuscitando a identidade morta), e
// o delete nunca apaga o espelho de uma identidade nova já salva.
let blobOpChain = Promise.resolve();
function queueBlobOp(fn) {
  const run = blobOpChain.then(fn, fn);
  blobOpChain = run.catch(() => {});
  return run;
}
// `gen` é a geração do socket dono das credenciais. Se a geração já
// morreu (401/limpeza/troca de socket), o save é descartado: nunca
// espelhar credencial de socket rejeitado pelo servidor.
function saveAuthToBlob(gen) {
  if (!BLOB_TOKEN) return Promise.resolve();
  return queueBlobOp(async () => {
    if (gen !== undefined && gen !== socketGeneration) return;
    if (cleanupPromise || loggedOutCleaned) return;
    try {
      const { put } = await import('@vercel/blob');
      const files = await fs.readdir(AUTH_DIR);
      for (const file of files) {
        if (file === 'pairing-state.json') continue;
        if (gen !== undefined && gen !== socketGeneration) return;
        const data = await fs.readFile(path.join(AUTH_DIR, file));
        await put(`wa-auth-${file}`, data, { access: 'public', addRandomSuffix: false, contentType: 'application/json', token: BLOB_TOKEN });
      }
    } catch { /* best-effort: o disco persistente é a fonte principal */ }
  });
}
// Apaga o espelho inteiro (wa-auth-*). Sem isso, o boot seguinte
// restaurava do Blob a identidade que o servidor já rejeitou com
// 401 e o ciclo connecting -> 401 se repetia para sempre.
function deleteAuthFromBlob(prefetchedBlobs) {
  if (!BLOB_TOKEN) return Promise.resolve();
  return queueBlobOp(async () => {
    try {
      const { list, del } = await import('@vercel/blob');
      const blobs = prefetchedBlobs ?? (await list({ prefix: 'wa-auth-', token: BLOB_TOKEN })).blobs;
      if (blobs.length) await del(blobs.map((b) => b.url), { token: BLOB_TOKEN });
    } catch { /* best-effort */ }
  });
}
async function readLocalCreds() {
  try { return JSON.parse(await fs.readFile(path.join(AUTH_DIR, 'creds.json'), 'utf8')); }
  catch { return null; }
}
// Boot: só restaura identidade REGISTRADA. Credencial não registrada
// (pareamento que nunca completou ou identidade rejeitada) travava o
// serviço: o socket abria com ela, tomava 401 antes de emitir QR e
// nenhum pareamento novo era possível. Sem identidade registrada em
// lugar nenhum, começa limpo — disco e espelho — e o primeiro
// GET /qr ou POST /pairing abre socket com identidade fresca.
async function restoreAuthOnBoot() {
  const localCreds = await readLocalCreds();
  if (localCreds?.registered) {
    console.log('[wa-service] boot: identidade registrada no disco — mantendo');
    return;
  }
  let blobs = null;
  if (BLOB_TOKEN) {
    try {
      const { list } = await import('@vercel/blob');
      blobs = (await list({ prefix: 'wa-auth-', token: BLOB_TOKEN })).blobs;
    } catch { blobs = null; /* Blob inacessível: não apaga o espelho às cegas */ }
  }
  const credsBlob = blobs?.find((b) => b.pathname === 'wa-auth-creds.json');
  let blobCredsUnreadable = false;
  if (credsBlob) {
    try {
      const res = await fetch(credsBlob.url, { cache: 'no-store' });
      const blobCreds = res.ok ? await res.json() : null;
      if (!blobCreds) blobCredsUnreadable = true;
      if (blobCreds?.registered) {
        console.log('[wa-service] boot: restaurando identidade registrada do Blob');
        await fs.rm(AUTH_DIR, { recursive: true, force: true });
        await fs.mkdir(AUTH_DIR, { recursive: true });
        await Promise.all(blobs.map(async (blob) => {
          const name = blob.pathname.slice('wa-auth-'.length);
          if (!name || name.includes('/')) return;
          const r = await fetch(blob.url, { cache: 'no-store' });
          if (!r.ok) return;
          await fs.writeFile(path.join(AUTH_DIR, name), Buffer.from(await r.arrayBuffer()));
        }));
        return;
      }
    } catch { blobCredsUnreadable = true; /* cai para o começo limpo abaixo */ }
  }
  if (localCreds || blobs?.length) {
    console.log('[wa-service] boot: sem identidade registrada — limpando credenciais locais e espelho do Blob');
    try { await fs.rm(AUTH_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
    // Só apaga o espelho quando deu para ler o creds.json dele e
    // confirmar que não é registrado; falha transitória de leitura
    // não pode destruir uma identidade registrada válida.
    if (blobs && !blobCredsUnreadable) await deleteAuthFromBlob(blobs);
  }
}

// --- socket persistente ---
let sock = null;
let saveCredsFn = null;
let socketOpen = false;
let lastDisconnectCode = null;
// Estado real do websocket — diferente de `socketOpen`, que só vira true
// no evento `connection.update: 'open'`, que NUNCA acontece num socket
// não pareado (ele fica em `connecting` até o pareamento completar).
// Usar `socketOpen` como "socket vivo" fazia o keepalive recriar o
// socket a cada 60 s enquanto não pareado — e recriar o socket pode
// invalidar o código de pareamento no lado do WhatsApp (caso 7G6E-TPQM).
let socketGeneration = 0; // incrementado a cada openSocket; handlers de
// geração antiga são ignorados, para o socket velho não reescrever
// creds.json por cima do diretório recém-limpo (corrida na troca de identidade).
let loggedOutCleaned = false; // true depois de um 401: AUTH_DIR limpo e
// socket NÃO recriado — só o próximo pedido de pareamento abre um novo.
let baileysVersion; // versão buscada no boot (fetchLatestBaileysVersion); undefined = padrão do pacote.
let lastConnectionState = null; // 'connecting' | 'open' | 'close' | null
let lastConnectionUpdateAt = 0;
let socketCreatedAt = 0;
let lastRecreateAt = 0;
let recreating = false;
let cleanupPromise = null; // limpeza pós-401 em andamento; /qr e
// /pairing aguardam ela terminar antes de abrir socket novo — sem
// isso o polling do painel reabria o socket relendo os creds velhos
// ainda não apagados e tomava 401 de novo, em ciclo.
let openingPromise = null; // serializa openSocket concorrentes (polling)
let credsSavePromise = null; // saveCreds em curso, aguardado na limpeza

function pendingCodeValid() {
  return !!(pairingState.code && pairingState.expiresAt && Date.parse(pairingState.expiresAt) > Date.now());
}
function wsAlive() {
  // WebSocket aberto = vivo.
  if (sock?.ws?.isOpen) return true;
  // Em conexão (connecting) recente = vivo, ainda tentando — não está morto.
  if (lastConnectionState === 'connecting' && Date.now() - lastConnectionUpdateAt < 120_000) return true;
  return false;
}
// Só recria o socket se o websocket estiver realmente morto — e NUNCA
// enquanto houver um código de pareamento válido, porque recriar o
// socket derruba a sessão que gerou o código.
async function maybeRecreateSocket(reason) {
  if (recreating) return;
  // Depois de um 401 as credenciais estão mortas e o AUTH_DIR foi limpo:
  // não recria o socket — só o próximo pedido de pareamento abre um novo.
  if (loggedOutCleaned || cleanupPromise) return;
  if (pendingCodeValid()) {
    console.log(`[wa-service] keepalive: código pendente válido — socket mantido (${reason})`);
    return;
  }
  if (wsAlive()) return;
  if (Date.now() - lastRecreateAt < 60_000) return;
  console.log(`[wa-service] keepalive: recriando socket (${reason})`);
  recreating = true;
  try { await recreateSocket(); } finally { recreating = false; }
}

async function loadBaileysVersion() {
  try {
    const { version, isLatest } = await fetchLatestBaileysVersion();
    baileysVersion = version;
    console.log(`[wa-service] versão do Baileys: ${version.join('.')} (mais recente: ${isLatest})`);
  } catch (e) {
    console.log('[wa-service] não foi possível buscar a versão mais recente do Baileys, usando a padrão do pacote:', e?.message ?? e);
  }
}

// Fecha o socket antigo de verdade antes de trocar de identidade:
// remove os listeners, aguarda o `end()` e só então devolve o controle.
// Sem o `await`, os listeners do socket antigo continuavam ativos
// enquanto o `rm` do AUTH_DIR e o `openSocket()` da identidade nova
// rodavam, e o `creds.update` do socket velho podia reescrever o
// creds.json antigo por cima do diretório recém-limpo.
async function closeSocket() {
  const old = sock;
  sock = null;
  socketGeneration += 1; // invalida handlers/saves do socket antigo
  if (!old) return;
  try { old.ev.removeAllListeners(); } catch { /* ignore */ }
  try { await old.end(undefined); } catch { /* ignore */ }
  if (credsSavePromise) { try { await Promise.race([credsSavePromise, sleep(5_000)]); } catch { /* ignore */ } }
}

// Limpeza completa de uma identidade morta/descartada (401, disconnect,
// código expirado): fecha o socket, apaga o AUTH_DIR E o espelho no
// Blob, e só devolve o controle quando tudo terminou. Quem chama
// openSocket em seguida (ou um /qr do polling) aguarda esta promise,
// então nenhum socket novo lê credencial velha. Idempotente: chamadas
// concorrentes compartilham a mesma limpeza.
function cleanupDeadAuth(reason) {
  if (cleanupPromise) return cleanupPromise;
  const old = sock;
  sock = null;
  socketOpen = false;
  loggedOutCleaned = true;
  socketGeneration += 1; // handlers e saves da identidade morta são ignorados
  clearQr();
  pairingState = { code: null, expiresAt: null, phone: null };
  cleanupPromise = (async () => {
    try { old?.ev?.removeAllListeners?.(); } catch { /* ignore */ }
    try { await old?.end?.(undefined); } catch { /* ignore */ }
    if (credsSavePromise) { try { await Promise.race([credsSavePromise, sleep(5_000)]); } catch { /* ignore */ } }
    await sleep(100); // deixa qualquer escrita já em curso terminar antes do rm
    try { await fs.rm(AUTH_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
    await deleteAuthFromBlob();
    await clearPairingState();
    clearQr();
    console.log(`[wa-service] credenciais limpas (${reason}) — disco e Blob; próximo pareamento usa identidade fresca`);
  })().finally(() => { cleanupPromise = null; });
  return cleanupPromise;
}
async function awaitCleanup() {
  if (cleanupPromise) { try { await cleanupPromise; } catch { /* ignore */ } }
}

function openSocket() {
  // Serializa aberturas concorrentes (polling do painel) e nunca abre
  // socket enquanto a limpeza pós-401 não terminou.
  if (openingPromise) return openingPromise;
  openingPromise = (async () => {
    await awaitCleanup();
    return openSocketInternal();
  })().finally(() => { openingPromise = null; });
  return openingPromise;
}
async function openSocketInternal() {
  // Defeito 1 (flag 401 travada): `lastDisconnectCode` só era zerado no
  // evento `open`, que nunca acontece sem pareamento. Depois do primeiro
  // 401, `/status` mostrava `loggedOut=true` para sempre e
  // `waitForRegistered`/`waitForOpen` retornavam false imediatamente.
  // Zera aqui: todo socket novo começa sem disconnect anterior.
  lastDisconnectCode = null;
  socketOpen = false;
  loggedOutCleaned = false;
  qrEmissions = 0;
  clearQr();
  const gen = ++socketGeneration;
  await fs.mkdir(AUTH_DIR, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  saveCredsFn = saveCreds;
  socketCreatedAt = Date.now();
  lastConnectionState = 'connecting';
  lastConnectionUpdateAt = Date.now();
  const s = makeWASocket({
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
    logger,
    printQRInTerminal: false,
    // Identidade de navegador: 'Painel Samuel' é um nome desconhecido que
    // o servidor pode sinalizar — o socket morria com 401 instantâneo
    // antes mesmo de emitir QR. Usa a identidade padrão de desktop do
    // WhatsApp Web oficial, como o Baileys faz por padrão.
    browser: ['Windows', 'Chrome', '121.0.0.0'],
    syncFullHistory: false,
    ...(baileysVersion ? { version: baileysVersion } : {}),
  });
  sock = s;
  s.ev.on('creds.update', () => {
    if (gen !== socketGeneration) return; // socket antigo/morto, ignorado
    credsSavePromise = (async () => {
      try { await saveCreds(); } catch { /* ignore */ }
      // Só espelha se esta geração continua viva — socket que tomou
      // 401 não re-espelha as credenciais mortas no Blob.
      if (gen === socketGeneration) await saveAuthToBlob(gen);
    })();
    if (s.authState?.creds?.registered) { void clearPairingState(); clearQr(); }
  });
  s.ev.on('connection.update', (u) => {
    if (gen !== socketGeneration) return; // socket antigo, ignorado
    const prevState = lastConnectionState;
    lastConnectionState = u.connection ?? lastConnectionState;
    lastConnectionUpdateAt = Date.now();
    const code = u.lastDisconnect?.error?.output?.statusCode;
    console.log(`[wa-service] connection.update: ${prevState ?? '-'} -> ${u.connection ?? '(sem estado)'}${code ? ` disconnect=${code}` : ''}${u.qr ? ' qr=sim' : ''}`);
    // QR de pareamento: o Baileys emite um novo a cada rotação.
    // Guarda o mais recente para GET /qr expor, com o TTL da
    // emissão (60 s o primeiro, 20 s os seguintes).
    if (u.qr) {
      qrEmissions += 1;
      latestQr = { qr: u.qr, updatedAt: new Date().toISOString(), ttlMs: qrEmissions === 1 ? 60_000 : 20_000 };
      console.log('[wa-service] QR de pareamento recebido');
    }
    if (u.connection === 'open') {
      socketOpen = true;
      lastDisconnectCode = null;
      clearQr(); // pareado: o QR não serve mais
      console.log('[wa-service] socket aberto');
    }
    if (u.connection === 'close') {
      socketOpen = false;
      lastDisconnectCode = code ?? null;
      console.log('[wa-service] socket fechou, disconnect=', code);
      if (code === DisconnectReason.loggedOut) {
        // 401 do servidor do WhatsApp: as credenciais desta identidade
        // estão mortas. Limpa o AUTH_DIR imediatamente e NÃO recria o
        // socket com as mesmas credenciais — só o próximo pedido de
        // pareamento abre um socket novo, com identidade fresca.
        console.log('[wa-service] logout detectado (401) — limpando credenciais, sem recriar o socket');
        // Limpeza aguardável (disco + espelho no Blob): um GET /qr ou
        // POST /pairing que chegue durante a limpeza espera ela
        // terminar e só então abre socket com identidade fresca.
        void cleanupDeadAuth('401');
        return;
      }
      // Baileys reconecta sozinho; só recria manualmente se o websocket
      // continuar morto depois de 30 s — e nunca com código pendente válido.
      setTimeout(() => { void maybeRecreateSocket('close há 30s sem reabrir'); }, 30_000);
    }
  });
  return s;
}
async function recreateSocket() {
  lastRecreateAt = Date.now();
  await closeSocket();
  try { sock = await openSocket(); } catch (e) { console.error('[wa-service] falha ao recriar socket:', e?.message ?? e); }
}
function waitForSocketOpen(timeoutMs) {
  return new Promise((resolve) => {
    if (sock?.ws?.isOpen) return resolve(true);
    const wait = sock?.waitForSocketOpen;
    if (typeof wait !== 'function') return resolve(false);
    const timer = setTimeout(() => resolve(false), timeoutMs);
    wait.call(sock).then(() => { clearTimeout(timer); resolve(true); }).catch(() => { clearTimeout(timer); resolve(false); });
  });
}
async function waitForRegistered(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (sock?.authState?.creds?.registered) return true;
    if (lastDisconnectCode === DisconnectReason.loggedOut) return false;
    await sleep(500);
  }
  return sock?.authState?.creds?.registered ?? false;
}
async function waitForOpen(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (socketOpen && sock?.authState?.creds?.registered) return true;
    if (lastDisconnectCode === DisconnectReason.loggedOut) return false;
    await sleep(500);
  }
  return socketOpen && (sock?.authState?.creds?.registered ?? false);
}
function formatCode(raw) {
  const clean = String(raw).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

// --- HTTP ---
function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}
async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}
function authorized(req) {
  if (!SERVICE_TOKEN) return false;
  return req.headers['x-wa-service-token'] === SERVICE_TOKEN;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') {
    return send(res, 200, { ok: true, connected: socketOpen && (sock?.authState?.creds?.registered ?? false), registered: sock?.authState?.creds?.registered ?? false, uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000) });
  }
  if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });
  if (req.method === 'GET' && url.pathname === '/status') {
    return send(res, 200, { connected: socketOpen && (sock?.authState?.creds?.registered ?? false), registered: sock?.authState?.creds?.registered ?? false, pendingCode: pairingState.code, phoneCodeExpiresAt: pairingState.expiresAt, loggedOut: lastDisconnectCode === DisconnectReason.loggedOut });
  }
  if (req.method === 'GET' && url.pathname === '/qr') {
    // QR de pareamento para escanear com o celular.
    // O Baileys só emite o QR quando o socket (não pareado) conecta
    // e o servidor envia o stanza pair-device — por isso espera-se
    // até waitMs (padrão 25 s) por um QR fresco antes de desistir.
    // Não força QR quando há código pendente válido: pedir código
    // e QR ao mesmo tempo mistura as identidades e pode invalidar o
    // código que o usuário já está digitando.
    await awaitCleanup(); // não lê credencial velha durante a limpeza pós-401
    if (sock?.authState?.creds?.registered) return send(res, 409, { error: 'ALREADY_REGISTERED' });
    if (pendingCodeValid()) return send(res, 409, { error: 'PAIRING_CODE_PENDING' });
    // Depois de um 401 o socket foi limpo e não recriado: abre um
    // novo aqui, com identidade fresca, para este pedido de QR.
    if (!sock) {
      try { sock = await openSocket(); } catch (e) { console.error('[wa-service] falha ao abrir socket para QR:', e?.message ?? e); }
    }
    const waitMs = Math.min(Math.max(Number(url.searchParams.get('waitMs') || 25_000), 0), 55_000);
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (qrFresh()) return send(res, 200, { qr: latestQr.qr, updatedAt: latestQr.updatedAt });
      if (sock?.authState?.creds?.registered) return send(res, 409, { error: 'ALREADY_REGISTERED' });
      await sleep(500);
    }
    if (qrFresh()) return send(res, 200, { qr: latestQr.qr, updatedAt: latestQr.updatedAt });
    return send(res, 404, { error: 'NO_QR_YET' });
  }
  if (req.method === 'POST' && url.pathname === '/warm') {
    await awaitCleanup();
    const t = Date.now();
    const ready = await waitForSocketOpen(10_000);
    return send(res, 200, { ready, ms: Date.now() - t });
  }
  if (req.method === 'POST' && url.pathname === '/pairing') {
    const started = Date.now();
    const body = await readBody(req);
    const phone = String(body.phone ?? '').replace(/\D/g, '');
    if (phone.length < 10) return send(res, 400, { error: 'Informe o número de WhatsApp com DDD.' });
    const fullPhone = phone.startsWith('55') ? phone : `55${phone}`;
    console.log(`[wa-service] pedido de pareamento recebido, phone=${fullPhone}`);
    await awaitCleanup(); // idem /qr: só abre socket depois da limpeza pós-401
    // Código ainda válido: devolve ele, sem descartar a identidade.
    if (pairingState.code && pairingState.expiresAt && Date.parse(pairingState.expiresAt) - Date.now() > 15_000) {
      console.log(`[wa-service] devolvendo código pendente válido para ${fullPhone}`);
      return send(res, 200, { code: pairingState.code, expiresAt: pairingState.expiresAt, generatedInMs: 0, message: 'O código anterior ainda vale — use ele, sem gerar outro.' });
    }
    if (sock?.authState?.creds?.registered) {
      const open = await waitForOpen(10_000);
      return send(res, open ? 409 : 409, { error: open ? 'ALREADY_CONNECTED' : 'ALREADY_REGISTERED' });
    }
    // Identidade não registrada com código pendente expirado: descarta e recomeça limpo.
    // Fecha o socket antigo com `await` e remove os listeners ANTES do `rm`,
    // senão o `creds.update` do socket velho reescreve o creds.json antigo
    // por cima do diretório recém-limpo.
    if (!sock?.authState?.creds?.registered && sock?.authState?.creds?.pairingCode) {
      // cleanupDeadAuth também apaga o espelho no Blob — sem isso o
      // boot seguinte restaurava a identidade descartada.
      await cleanupDeadAuth('codigo-expirado');
      sock = await openSocket();
      clearQr(); // identidade nova: o QR antigo (se houver) está morto
    }
    // Depois de um 401 o socket foi limpo e não recriado: abre um novo
    // aqui, com identidade fresca, para este pedido de pareamento.
    if (!sock) sock = await openSocket();
    const opened = await waitForSocketOpen(10_000);
    if (!opened) return send(res, 502, { error: 'TIMEOUT' });
    try {
      const code = await Promise.race([
        sock.requestPairingCode(fullPhone),
        sleep(12_000).then(() => { throw new Error('TIMEOUT'); }),
      ]);
      const formatted = formatCode(code);
      const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
      pairingState = { code: formatted, expiresAt, phone: fullPhone };
      await savePairingState();
      try { await saveCredsFn?.(); } catch { /* ignore */ }
      await saveAuthToBlob(socketGeneration);
      console.log(`[wa-service] código gerado em ${Date.now() - started}ms para ${fullPhone}, expira em ${expiresAt}`);
      return send(res, 200, { code: formatted, expiresAt, generatedInMs: Date.now() - started });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[wa-service] requestPairingCode falhou:', msg);
      if (/too many|rate limit|429/i.test(msg)) return send(res, 429, { error: 'RATE_LIMITED' });
      return send(res, 502, { error: 'CONNECTION_FAILED' });
    }
  }
  if (req.method === 'POST' && url.pathname === '/verify') {
    const body = await readBody(req);
    const timeoutMs = Math.min(Number(body.timeoutMs) || 20_000, 55_000);
    // Sem socket (limpo após um 401): não há o que esperar — e não recria
    // aqui; só o próximo pedido de pareamento abre um socket novo.
    if (!sock) return send(res, 200, { connected: false, registered: false, loggedOut: loggedOutCleaned });
    const genAtStart = socketGeneration;
    const registered = await waitForRegistered(timeoutMs);
    if (!registered) {
      const loggedOut = lastDisconnectCode === DisconnectReason.loggedOut;
      if (loggedOut) {
        // O handler do 401 já disparou a limpeza (geração mudou);
        // aguardar garante disco e Blob limpos antes de responder.
        // Se a geração não mudou, limpa aqui. Nunca limpa por cima
        // de um socket novo que um /qr concorrente já abriu.
        if (genAtStart === socketGeneration) await cleanupDeadAuth('401-verify');
        else await awaitCleanup();
      }
      return send(res, 200, { connected: false, registered: false, loggedOut });
    }
    const open = await waitForOpen(Math.max(3_000, timeoutMs - 5_000));
    return send(res, 200, { connected: open, registered: true, loggedOut: false });
  }
  if (req.method === 'POST' && url.pathname === '/send') {
    const body = await readBody(req);
    const videos = Array.isArray(body.videos) ? body.videos : [];
    const groups = Array.isArray(body.groups) ? body.groups : [];
    if (!sock?.authState?.creds?.registered) return send(res, 200, { results: videos.flatMap((v) => groups.map((g) => ({ videoId: v.id, group: g, ok: false, error: 'whatsapp-nao-conectado' }))) });
    const open = await waitForOpen(25_000);
    if (!open) return send(res, 200, { results: videos.flatMap((v) => groups.map((g) => ({ videoId: v.id, group: g, ok: false, error: 'whatsapp-nao-abriu' }))) });
    let all;
    try {
      all = await Promise.race([sock.groupFetchAllParticipating(), sleep(20_000).then(() => { throw new Error('TIMEOUT'); })]);
    } catch { return send(res, 502, { error: 'CONNECTION_FAILED' }); }
    const jidByName = new Map();
    for (const meta of Object.values(all)) {
      const subject = String(meta?.subject ?? '').trim();
      if (subject) jidByName.set(subject.toLowerCase(), meta.id);
    }
    const results = [];
    for (const video of videos) {
      const text = `${video.caption ? `${video.caption}\n\n` : ''}${video.postUrl}`;
      for (const name of groups) {
        const jid = jidByName.get(String(name).toLowerCase());
        if (!jid) { results.push({ videoId: video.id, group: name, ok: false, error: 'grupo-nao-encontrado-no-whatsapp' }); continue; }
        try {
          if (video.videoUrl) await sock.sendMessage(jid, { video: { url: video.videoUrl }, caption: text });
          else if (video.thumbnailUrl) await sock.sendMessage(jid, { image: { url: video.thumbnailUrl }, caption: text });
          else await sock.sendMessage(jid, { text });
          results.push({ videoId: video.id, group: name, ok: true });
        } catch (e) {
          console.error('[wa-service] falha ao enviar ao grupo', name, ':', e?.message ?? e);
          results.push({ videoId: video.id, group: name, ok: false, error: 'falha-envio' });
        }
      }
    }
    return send(res, 200, { results });
  }
  if (req.method === 'POST' && url.pathname === '/contacts/sync') {
    if (!sock?.authState?.creds?.registered) return send(res, 200, { connected: false, groups: [], contacts: [] });
    const open = await waitForOpen(25_000);
    if (!open) return send(res, 200, { connected: false, groups: [], contacts: [] });
    let all;
    try {
      all = await Promise.race([sock.groupFetchAllParticipating(), sleep(20_000).then(() => { throw new Error('TIMEOUT'); })]);
    } catch { return send(res, 502, { error: 'CONNECTION_FAILED' }); }
    const groups = [];
    const contacts = [];
    const seen = new Set();
    for (const meta of Object.values(all)) {
      const groupName = String(meta?.subject ?? '').trim();
      if (!groupName) continue;
      const participants = Array.isArray(meta?.participants) ? meta.participants : [];
      const members = participants.filter((p) => typeof p.id === 'string' && p.id.endsWith('@s.whatsapp.net'));
      groups.push({ name: groupName, memberCount: members.length });
      for (const p of members) {
        const phone = p.id.replace('@s.whatsapp.net', '').replace(/\D/g, '');
        const key = `${groupName}|${phone}`;
        if (!phone || seen.has(key)) continue;
        seen.add(key);
        contacts.push({ name: (p.notify ?? '').trim() || phone, phone, groupName });
      }
    }
    return send(res, 200, { connected: true, groups, contacts });
  }
  if (req.method === 'POST' && url.pathname === '/disconnect') {
    await cleanupDeadAuth('disconnect'); // disco + espelho no Blob
    sock = await openSocket();
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'not-found' });
});

(async () => {
  await restoreAuthOnBoot();
  await loadPairingState();
  // Busca a versão atual do protocolo no boot (a 7.1.1 já é a 7.x mais
  // recente); se a busca falhar, usa a versão padrão do pacote.
  await loadBaileysVersion();
  sock = await openSocket();
  // Keepalive: só recria o socket se o websocket estiver realmente morto.
  // Antes era `if (!socketOpen) recreateSocket()` — mas `socketOpen` só
  // vira true no `open`, que nunca acontece sem pareamento, então o
  // socket era recriado a cada 60 s e o código de pareamento podia ser
  // invalidado no lado do WhatsApp. `maybeRecreateSocket` acompanha o
  // estado real do websocket e nunca recria com código pendente válido.
  setInterval(() => { void maybeRecreateSocket('keepalive 60s'); }, 60_000);
  server.listen(PORT, () => console.log(`[wa-service] ouvindo na porta ${PORT}`));
})().catch((e) => { console.error('[wa-service] falha ao iniciar:', e); process.exit(1); });

void initAuthCreds;
