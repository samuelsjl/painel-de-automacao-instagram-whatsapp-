import { NextResponse } from 'next/server';
import { put } from '@vercel/blob';
import { loadDb, logActivity, nextId, saveDb, type Db, type Video, type WaGroup } from '@/lib/db';
import { getEvolutionMediaBase64, listEvolutionGroups } from '@/lib/evolution';
import { buildCaption, sendCaptureToGroups, type CaptureToSend } from '@/lib/whatsapp-channel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Captura automática WhatsApp → WhatsApp: o serviço de conexão
// chama este endpoint a cada mensagem recebida (webhook
// MESSAGES_UPSERT, ligado pelo botão "Ligar captura automática").
// Só age quando TODAS as condições batem:
//   - mensagem de grupo (@g.us), enviada por outra pessoa;
//   - grupo marcado no painel como origem ("Capturar daqui");
//   - conteúdo repassável: texto, foto, vídeo, áudio, documento
//     ou figurinha.
// Aí salva na biblioteca e posta sozinho nos grupos ativos
// (destino), com a descrição/link das configurações.
//
// LINKS DE TERCEIROS NÃO REPASSAM (decisão do dono): texto que
// contém link é ignorado e registrado; legenda de mídia com link
// perde só o link e a mídia segue. O link do dono
// (settings.postLink) continua sendo adicionado normalmente.
// Ignorados em silêncio: mensagem própria, status, reação,
// protocolo e mensagens do sistema. Tipo não suportado (local,
// contato, enquete...) é registrado com o motivo.
// Qualquer outra mensagem é ignorada com 200 rápido — o webhook
// recebe TODAS as mensagens da conta, a maioria não interessa.
// Sem cookie (middleware libera): a proteção é o segredo opcional
// EVOLUTION_WEBHOOK_SECRET (header x-webhook-secret ou ?secret=),
// configurado junto no botão de ligar a captura.

type Rec = Record<string, unknown>;

const asRec = (v: unknown): Rec => (v && typeof v === 'object' ? (v as Rec) : {});
const asStr = (v: unknown): string => (typeof v === 'string' ? v : '');

// Link em qualquer formato comum: http(s)://, www., wa.me,
// chat.whatsapp.com, t.me, encurtadores e domínio solto
// (exemplo.com, loja.com.br/pagina).
const LINK_RE =
  /(https?:\/\/\S+|www\.\S+|\b(?:wa\.me|chat\.whatsapp\.com|t\.me|bit\.ly|tinyurl\.com|encurtador\.dev)\/\S*|\b[\w-]+(?:\.[\w-]+)*\.(?:com\.br|com|net|org|io|me|link|online|site|store|shop|app|dev|br|xyz|top|click|live|info|biz)(?:\/\S*)?)/i;

const hasLink = (text: string): boolean => LINK_RE.test(text);

// Tira os links de uma legenda, limpando o espaço/pontuação que
// sobra. Legenda que era só link vira vazia.
function stripLinks(text: string): string {
  return text
    .replace(new RegExp(LINK_RE.source, 'gi'), ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[\s,;:\-–—|/\\]+|[\s,;:\-–—|/\\]+$/g, '')
    .trim();
}

// Desembrulha os formatos que escondem a mensagem de verdade
// (temporária, visualização única, documento com legenda).
function unwrapMessage(message: Rec): Rec {
  let current = message;
  for (let i = 0; i < 4; i++) {
    const inner =
      asRec(asRec(current.ephemeralMessage).message) ||
      asRec(asRec(current.viewOnceMessage).message) ||
      asRec(asRec(current.viewOnceMessageV2).message) ||
      asRec(asRec(current.documentWithCaptionMessage).message);
    if (!inner || Object.keys(inner).length === 0) break;
    current = inner;
  }
  return current;
}

type CaptureKind = CaptureToSend['kind'];

interface Parsed {
  kind: CaptureKind | 'unsupported';
  label: string; // nome amigável p/ registro ("vídeo", "texto"...)
  text: string; // texto puro ou legenda original
  mimetype: string;
  fileName?: string;
}

// Tipos que nunca repassam nem geram registro: reação, protocolo,
// distribuição de chave, edição/apagar, etc.
const IGNORED_KEYS = [
  'reactionMessage',
  'protocolMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'keepInChatMessage',
  'pinInChatMessage',
];

function parseMessage(message: Rec): Parsed | null {
  const keys = Object.keys(message).filter((k) => !IGNORED_KEYS.includes(k));
  if (keys.length === 0) return null;

  const text =
    asStr(message.conversation) || asStr(asRec(message.extendedTextMessage).text);
  if (text.trim()) {
    return { kind: 'text', label: 'texto', text: text.trim(), mimetype: '' };
  }
  const video = asRec(message.videoMessage);
  if (Object.keys(video).length > 0) {
    return { kind: 'video', label: 'vídeo', text: asStr(video.caption), mimetype: asStr(video.mimetype) || 'video/mp4' };
  }
  const image = asRec(message.imageMessage);
  if (Object.keys(image).length > 0) {
    return { kind: 'image', label: 'foto', text: asStr(image.caption), mimetype: asStr(image.mimetype) || 'image/jpeg' };
  }
  const audio = asRec(message.audioMessage);
  if (Object.keys(audio).length > 0) {
    return { kind: 'audio', label: 'áudio', text: '', mimetype: asStr(audio.mimetype) || 'audio/ogg' };
  }
  const doc = asRec(message.documentMessage);
  if (Object.keys(doc).length > 0) {
    return {
      kind: 'document',
      label: 'documento',
      text: asStr(doc.caption),
      mimetype: asStr(doc.mimetype) || 'application/octet-stream',
      fileName: asStr(doc.fileName) || 'arquivo',
    };
  }
  const sticker = asRec(message.stickerMessage);
  if (Object.keys(sticker).length > 0) {
    return { kind: 'sticker', label: 'figurinha', text: '', mimetype: asStr(sticker.mimetype) || 'image/webp' };
  }
  // Localização, contato, enquete, lista, botão etc.: não dá para
  // repassar — vira registro com o motivo (só no grupo de origem).
  const known: Record<string, string> = {
    locationMessage: 'localização',
    liveLocationMessage: 'localização ao vivo',
    contactMessage: 'contato',
    contactsArrayMessage: 'contatos',
    pollCreationMessage: 'enquete',
    pollCreationMessageV2: 'enquete',
    pollCreationMessageV3: 'enquete',
    listMessage: 'lista',
    buttonsMessage: 'botões',
    templateMessage: 'modelo',
    orderMessage: 'pedido',
    productMessage: 'produto',
    groupInviteMessage: 'convite de grupo',
  };
  const found = keys.find((k) => known[k]);
  return { kind: 'unsupported', label: found ? known[found] : keys[0], text: '', mimetype: '' };
}

// O base64 da mídia pode vir em lugares diferentes conforme a
// versão/configuração do webhook; aceita todos, sem o prefixo
// data: quando presente.
function base64Of(data: Rec, message: Rec): string {
  const candidates = [
    data.base64,
    asRec(data.media).base64,
    message.base64,
    asRec(message.videoMessage).base64,
    asRec(message.imageMessage).base64,
    asRec(message.audioMessage).base64,
    asRec(message.documentMessage).base64,
    asRec(message.stickerMessage).base64,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 100) {
      return c.replace(/^data:[^;]+;base64,/, '');
    }
  }
  return '';
}

// Grupo de origem pelo JID. Se o grupo marcado ainda não tem JID
// guardado (cadastro manual/sem sincronizar), resolve pelo nome
// na conta e guarda para as próximas.
async function findCaptureGroup(db: Db, remoteJid: string): Promise<WaGroup | null> {
  const marked = db.groups.filter((g) => g.captureFrom);
  const byJid = marked.find((g) => g.jid && g.jid === remoteJid);
  if (byJid) return byJid;
  if (!marked.some((g) => !g.jid)) return null;
  try {
    const account = await listEvolutionGroups();
    for (const g of marked) {
      if (g.jid) continue;
      const found = account.find((a) => a.subject.trim().toLowerCase() === g.name.trim().toLowerCase());
      if (found) g.jid = found.id;
    }
  } catch {
    return null;
  }
  return marked.find((g) => g.jid === remoteJid) ?? null;
}

// Acrescenta o link do dono no fim, sem duplicar se já estiver lá.
function appendOwnerLink(text: string, link: string): string {
  const clean = text.trim();
  if (!link) return clean;
  if (clean.includes(link)) return clean;
  return clean ? `${clean}\n\n${link}` : link;
}

function extOf(parsed: Parsed, mimetype: string): string {
  if (parsed.kind === 'video') return 'mp4';
  if (parsed.kind === 'image') return mimetype.includes('png') ? 'png' : 'jpg';
  if (parsed.kind === 'sticker') return 'webp';
  if (parsed.kind === 'audio') return mimetype.includes('mpeg') || mimetype.includes('mp3') ? 'mp3' : 'ogg';
  const fromName = (parsed.fileName ?? '').match(/\.([A-Za-z0-9]{1,8})$/)?.[1];
  return fromName ? fromName.toLowerCase() : 'bin';
}

async function processMessage(db: Db, data: Rec): Promise<string> {
  const key = asRec(data.key);
  const remoteJid = asStr(key.remoteJid);
  const messageId = asStr(key.id);
  // Só grupo, de outra pessoa (própria mensagem ignorada — senão
  // o repasse cairia de volta e viraria loop). Status
  // (status@broadcast) e conversa individual caem fora aqui.
  if (!remoteJid.endsWith('@g.us') || key.fromMe === true || !messageId) return 'ignorado';
  const message = unwrapMessage(asRec(data.message));
  const parsed = parseMessage(message);
  if (!parsed) return 'ignorado-sistema';

  const origin = await findCaptureGroup(db, remoteJid);
  if (!origin) return 'ignorado-grupo-nao-marcado';

  // Dedupe: webhook pode reentregar a mesma mensagem.
  const dedupeId = `wa:${messageId}`;
  if (db.videos.some((v) => v.instagramPostId === dedupeId)) return 'duplicado';

  const now = new Date().toISOString();
  const record = (status: Video['status'], mediaUrl: string | null): Video => {
    const video: Video = {
      id: nextId(db.videos),
      instagramPostId: dedupeId,
      sourceUsername: origin.name,
      postUrl: '',
      caption: parsed.kind === 'text' ? parsed.text : stripLinks(parsed.text),
      mediaType: parsed.kind,
      videoUrl: parsed.kind === 'image' || parsed.kind === 'sticker' ? null : mediaUrl,
      thumbnailUrl: parsed.kind === 'image' || parsed.kind === 'sticker' ? mediaUrl : null,
      profilePictureUrl: null,
      likes: null,
      comments: null,
      postCreatedAt: now,
      status,
      createdAt: now,
    };
    db.videos.unshift(video);
    return video;
  };

  // Texto com link de terceiro: não captura nem repassa.
  if (parsed.kind === 'text' && hasLink(parsed.text)) {
    record('erro', null);
    logActivity(db, 'whatsapp', `Captura: texto do grupo "${origin.name}" ignorado por conter link — não postado.`);
    return 'ignorado-link';
  }
  if (parsed.kind === 'unsupported') {
    record('erro', null);
    logActivity(db, 'whatsapp', `Captura: ${parsed.label} do grupo "${origin.name}" não é repassável — não postado.`);
    return 'nao-suportado';
  }

  // Mídia: baixa o arquivo (webhook ou busca na Evolution).
  let mediaUrl: string | null = null;
  let mimetype = parsed.mimetype;
  if (parsed.kind !== 'text') {
    let base64 = base64Of(data, message);
    let fetchError = '';
    if (!base64) {
      try {
        const fetched = await getEvolutionMediaBase64(data);
        base64 = fetched.base64 ?? '';
        if (fetched.mimetype) mimetype = fetched.mimetype;
      } catch (e) {
        fetchError = (e instanceof Error ? e.message : String(e)).slice(0, 200);
        console.error('[whatsapp] captura: baixar mídia falhou:', fetchError);
      }
    }
    if (!base64) {
      logActivity(
        db,
        'whatsapp',
        `Captura: ${parsed.label} do grupo "${origin.name}" sem arquivo para baixar — não postado.${fetchError ? ` Motivo: ${fetchError}` : ''}`,
      );
      return 'sem-arquivo';
    }
    // Teto de segurança (~60 MB de arquivo).
    if (base64.length > 84_000_000) {
      logActivity(db, 'whatsapp', `Captura: arquivo do grupo "${origin.name}" grande demais — não postado.`);
      return 'arquivo-grande';
    }
    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      logActivity(db, 'whatsapp', 'Captura: armazenamento de arquivos não configurado — mídia não guardada.');
      return 'sem-armazenamento';
    }
    const safeId = messageId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || String(Date.now());
    const putResult = await put(`whatsapp-media/${safeId}.${extOf(parsed, mimetype)}`, Buffer.from(base64, 'base64'), {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: mimetype,
    });
    mediaUrl = putResult.url;
  }

  const video = record('baixado', mediaUrl);
  const ownerLink = (db.settings.postLink ?? '').trim();

  // Texto a repassar:
  // - texto puro: original + meu link (sem duplicar);
  // - foto/vídeo/documento: legenda sem links de terceiros, no
  //   modo de descrição escolhido (automática só p/ vídeo) + meu
  //   link;
  // - áudio/figurinha: sem legenda; meu link vai em texto depois.
  let outText: string;
  if (parsed.kind === 'text') {
    outText = appendOwnerLink(parsed.text, ownerLink);
  } else if (parsed.kind === 'audio' || parsed.kind === 'sticker') {
    outText = ownerLink;
  } else {
    const cleanCaption = stripLinks(parsed.text);
    const description =
      db.settings.captionMode === 'automatica' && parsed.kind !== 'video'
        ? cleanCaption
        : buildCaption({ id: video.id, caption: cleanCaption, postUrl: '', videoUrl: null, thumbnailUrl: null }, db.settings);
    outText = appendOwnerLink(description, ownerLink);
  }

  const targets = db.groups.filter((g) => g.enabled && g.id !== origin.id);
  if (!db.settings.automationEnabled) {
    logActivity(db, 'whatsapp', `Capturado ${parsed.label} do grupo "${origin.name}" — automação pausada, ficou na biblioteca.`);
    return 'capturado-pausado';
  }
  if (targets.length === 0) {
    logActivity(db, 'whatsapp', `Capturado ${parsed.label} do grupo "${origin.name}" — nenhum grupo ativo para postar, ficou na biblioteca.`);
    return 'capturado-sem-destino';
  }

  const results = await sendCaptureToGroups(
    { kind: parsed.kind, text: outText, mediaUrl, mimetype, fileName: parsed.fileName },
    targets.map((g) => g.name),
  );
  const sent = results.filter((r) => r.ok);
  if (sent.length > 0) video.status = 'postado';
  logActivity(
    db,
    'whatsapp',
    sent.length > 0
      ? `Capturado ${parsed.label} do grupo "${origin.name}" e postado automaticamente em ${[...new Set(sent.map((r) => r.group))].join(', ')}.`
      : `Capturado ${parsed.label} do grupo "${origin.name}", mas a postagem falhou — ficou na biblioteca. Motivo: ${results.find((r) => r.error)?.error ?? 'desconhecido'}`,
  );
  return sent.length > 0 ? 'postado' : 'capturado-falha-postagem';
}

export async function POST(req: Request) {
  const secret = process.env.EVOLUTION_WEBHOOK_SECRET || '';
  if (secret) {
    const given =
      req.headers.get('x-webhook-secret') ||
      (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') ||
      new URL(req.url).searchParams.get('secret') ||
      '';
    if (given !== secret) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const body = asRec(await req.json().catch(() => ({})));
  const event = asStr(body.event).toLowerCase().replace(/_/g, '.');
  if (event && event !== 'messages.upsert') {
    return NextResponse.json({ ok: true, ignored: event });
  }
  const raw = body.data ?? body;
  const messages = (Array.isArray(raw) ? raw : [raw]).map(asRec);

  // Filtro barato antes de abrir o banco: só grupo, de outra
  // pessoa, com conteúdo (reação/protocolo/sistema fora).
  const candidates = messages.filter((data) => {
    const key = asRec(data.key);
    return (
      asStr(key.remoteJid).endsWith('@g.us') &&
      key.fromMe !== true &&
      parseMessage(unwrapMessage(asRec(data.message))) !== null
    );
  });
  if (candidates.length === 0) return NextResponse.json({ ok: true, ignored: 'sem-conteudo-de-grupo' });

  const db = await loadDb();
  if (!db.groups.some((g) => g.captureFrom)) {
    return NextResponse.json({ ok: true, ignored: 'nenhum-grupo-de-captura' });
  }
  const results: string[] = [];
  for (const data of candidates) {
    try {
      results.push(await processMessage(db, data));
    } catch (e) {
      console.error('[whatsapp] captura falhou:', e instanceof Error ? e.message : String(e));
      results.push('erro');
    }
  }
  await saveDb(db);
  return NextResponse.json({ ok: true, results });
}
