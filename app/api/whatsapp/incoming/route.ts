import { NextResponse } from 'next/server';
import { put } from '@vercel/blob';
import { loadDb, logActivity, nextId, saveDb, type Db, type Video, type WaGroup } from '@/lib/db';
import { getEvolutionMediaBase64, listEvolutionGroups } from '@/lib/evolution';
import { sendVideosToGroups } from '@/lib/whatsapp-channel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Captura automática WhatsApp → WhatsApp: o serviço de conexão
// chama este endpoint a cada mensagem recebida (webhook
// MESSAGES_UPSERT, ligado pelo botão "Ligar captura automática").
// Só age quando TODAS as condições batem:
//   - mensagem de grupo (@g.us), enviada por outra pessoa;
//   - com vídeo ou foto;
//   - grupo marcado no painel como origem ("Capturar vídeos daqui").
// Aí salva o arquivo, entra na biblioteca e posta sozinho nos
// grupos ativos (destino), com a descrição/link das configurações.
// Qualquer outra mensagem é ignorada com 200 rápido — o webhook
// recebe TODAS as mensagens da conta, a maioria não interessa.
// Sem cookie (middleware libera): a proteção é o segredo opcional
// EVOLUTION_WEBHOOK_SECRET (header x-webhook-secret ou ?secret=),
// configurado junto no botão de ligar a captura.

type Rec = Record<string, unknown>;

const asRec = (v: unknown): Rec => (v && typeof v === 'object' ? (v as Rec) : {});
const asStr = (v: unknown): string => (typeof v === 'string' ? v : '');

// Desembrulha os formatos que escondem a mensagem de verdade
// (temporária, visualização única) até achar vídeo/foto.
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

function mediaOf(message: Rec): { kind: 'video' | 'image'; caption: string; mimetype: string } | null {
  const video = asRec(message.videoMessage);
  if (Object.keys(video).length > 0) {
    return { kind: 'video', caption: asStr(video.caption), mimetype: asStr(video.mimetype) || 'video/mp4' };
  }
  const image = asRec(message.imageMessage);
  if (Object.keys(image).length > 0) {
    return { kind: 'image', caption: asStr(image.caption), mimetype: asStr(image.mimetype) || 'image/jpeg' };
  }
  return null;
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

async function processMessage(db: Db, data: Rec): Promise<string> {
  const key = asRec(data.key);
  const remoteJid = asStr(key.remoteJid);
  const messageId = asStr(key.id);
  if (!remoteJid.endsWith('@g.us') || key.fromMe === true || !messageId) return 'ignorado';
  const message = unwrapMessage(asRec(data.message));
  const media = mediaOf(message);
  if (!media) return 'ignorado-sem-midia';

  const origin = await findCaptureGroup(db, remoteJid);
  if (!origin) return 'ignorado-grupo-nao-marcado';

  // Dedupe: webhook pode reentregar a mesma mensagem.
  const dedupeId = `wa:${messageId}`;
  if (db.videos.some((v) => v.instagramPostId === dedupeId)) return 'duplicado';

  let base64 = base64Of(data, message);
  let mimetype = media.mimetype;
  let fetchError = '';
  if (!base64) {
    // Webhook sem arquivo: busca na Evolution mandando a mensagem
    // completa (key + message com url/mediaKey), não só a key.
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
      `Captura: ${media.kind === 'video' ? 'vídeo' : 'foto'} do grupo "${origin.name}" sem arquivo para baixar — não postado.${fetchError ? ` Motivo: ${fetchError}` : ''}`,
    );
    return 'sem-arquivo';
  }
  // Teto de segurança (~60 MB de arquivo): vídeo maior que isso
  // não entra, para não estourar memória/armazenamento.
  if (base64.length > 84_000_000) {
    logActivity(db, 'whatsapp', `Captura: arquivo do grupo "${origin.name}" grande demais — não postado.`);
    return 'arquivo-grande';
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    logActivity(db, 'whatsapp', 'Captura: armazenamento de arquivos não configurado — vídeo não guardado.');
    return 'sem-armazenamento';
  }

  const ext = media.kind === 'video' ? 'mp4' : mimetype.includes('png') ? 'png' : 'jpg';
  const safeId = messageId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || String(Date.now());
  const { url } = await put(`whatsapp-media/${safeId}.${ext}`, Buffer.from(base64, 'base64'), {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: mimetype,
  });

  const now = new Date().toISOString();
  const video: Video = {
    id: nextId(db.videos),
    instagramPostId: dedupeId,
    sourceUsername: origin.name,
    postUrl: '',
    caption: media.caption,
    mediaType: media.kind,
    videoUrl: media.kind === 'video' ? url : null,
    thumbnailUrl: media.kind === 'image' ? url : null,
    profilePictureUrl: null,
    likes: null,
    comments: null,
    postCreatedAt: now,
    status: 'baixado',
    createdAt: now,
  };
  db.videos.unshift(video);

  const targets = db.groups.filter((g) => g.enabled && g.id !== origin.id);
  if (!db.settings.automationEnabled) {
    logActivity(db, 'whatsapp', `Capturado ${media.kind === 'video' ? 'vídeo' : 'foto'} do grupo "${origin.name}" — automação pausada, ficou na biblioteca.`);
    return 'capturado-pausado';
  }
  if (targets.length === 0) {
    logActivity(db, 'whatsapp', `Capturado ${media.kind === 'video' ? 'vídeo' : 'foto'} do grupo "${origin.name}" — nenhum grupo ativo para postar, ficou na biblioteca.`);
    return 'capturado-sem-destino';
  }

  const results = await sendVideosToGroups(
    [{ id: video.id, caption: video.caption, postUrl: video.postUrl, videoUrl: video.videoUrl, thumbnailUrl: video.thumbnailUrl }],
    targets.map((g) => g.name),
    db.settings,
  );
  const sent = results.filter((r) => r.ok);
  if (sent.length > 0) video.status = 'postado';
  logActivity(
    db,
    'whatsapp',
    sent.length > 0
      ? `Capturado do grupo "${origin.name}" e postado automaticamente em ${[...new Set(sent.map((r) => r.group))].join(', ')}.`
      : `Capturado do grupo "${origin.name}", mas a postagem falhou — ficou na biblioteca para tentar de novo.`,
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

  // Filtro barato antes de abrir o banco: a maioria das mensagens
  // da conta não é vídeo de grupo de outra pessoa.
  const candidates = messages.filter((data) => {
    const key = asRec(data.key);
    return asStr(key.remoteJid).endsWith('@g.us') && key.fromMe !== true && mediaOf(unwrapMessage(asRec(data.message)));
  });
  if (candidates.length === 0) return NextResponse.json({ ok: true, ignored: 'sem-midia-de-grupo' });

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
