// Canal único do WhatsApp para o painel: conexão por QR Code,
// sincronização de grupos e envio aos grupos.
//
// Por baixo, quando o serviço de conexão está configurado
// (EVOLUTION_API_URL/EVOLUTION_API_KEY), tudo passa por ele
// (lib/evolution.ts): estado real da conexão, lista de grupos e
// envio casando o nome do grupo cadastrado no painel com o grupo
// da conta. Sem essa configuração, cai silenciosamente no
// wa-service (lib/wa-service.ts) — a interface nunca mostra dois
// caminhos nem nome de fornecedor.
import type { CaptionMode, Db } from './db';
import { logActivity, nextId } from './db';
import {
  evolutionConfigured,
  evolutionErrorMessage,
  getEvolutionStatus,
  listEvolutionGroups,
  logoutEvolution,
  sendEvolutionAudioToGroup,
  sendEvolutionMediaToGroup,
  sendEvolutionStickerToGroup,
  sendEvolutionTextToGroup,
} from './evolution';
import {
  clearWhatsAppAuth,
  pairingErrorMessage,
  sendVideosToGroups as sendViaWaService,
  syncWhatsAppContacts,
  type SendResult,
  type VideoToSend,
} from './wa-service';

export type { SendResult, VideoToSend };

export function whatsappChannelConfigured(): boolean {
  return evolutionConfigured();
}

// Atualiza db.settings.whatsappStatus com o estado real da conexão
// (instância "open" = conectado). Sem o serviço configurado, mantém
// o status guardado (fallback). Falha de rede/estado desconhecido
// também mantém o status — nunca derruba uma conexão boa por um
// erro passageiro de consulta. Devolve se está conectado.
export async function refreshWhatsappStatus(db: Db): Promise<boolean> {
  if (!evolutionConfigured()) return db.settings.whatsappStatus === 'conectado';
  try {
    const status = await getEvolutionStatus();
    if (status.connected) {
      // Número conectado (ownerJid) guardado para a aba Conexões
      // mostrar qual número está pareado.
      if (status.connectedNumber) db.settings.whatsappPhone = status.connectedNumber;
      if (db.settings.whatsappStatus !== 'conectado') {
        db.settings.whatsappStatus = 'conectado';
        logActivity(db, 'whatsapp', 'WhatsApp conectado e pronto para postar nos grupos.');
      }
      return true;
    }
    if (status.instanceExists === false || status.state === 'close' || status.state === 'connecting') {
      db.settings.whatsappStatus =
        db.settings.whatsappStatus === 'conectado' ? 'aguardando_pareamento' : db.settings.whatsappStatus;
      if (status.instanceExists === false) db.settings.whatsappStatus = 'aguardando_pareamento';
    }
    return false;
  } catch {
    return db.settings.whatsappStatus === 'conectado';
  }
}

// Configurações que montam a legenda dos posts pros grupos.
// Os chamadores passam db.settings inteiro (ou só estes campos).
export interface CaptionSettings {
  postLink?: string;
  captionMode?: CaptionMode;
  customCaption?: string;
}

// Chamadas do modo automático, rotacionadas pelo id do vídeo para
// não sair sempre o mesmo texto em todo post.
const AUTO_CALLS = [
  '🔥 Confere aí!',
  '👀 Olha isso!',
  '🚀 Saiu vídeo novo, dá o play!',
  '💥 Esse tá bom demais, assiste aí!',
  '🎬 Vídeo novo na área, confere!',
  '😱 Você precisa ver isso!',
];

const AUTO_GENERIC = [
  '🔥 Saiu vídeo novo, confere aí!',
  '👀 Olha o vídeo novo que chegou!',
  '🚀 Vídeo novo na área, dá o play!',
  '💥 Chegou conteúdo novo, assiste aí!',
  '🎬 Post novo pra você conferir!',
  '😱 Saiu coisa nova, vem ver!',
];

function pick(list: string[], videoId: number): string {
  return list[Math.abs(Math.trunc(videoId) || 0) % list.length];
}

// Limpa a descrição original para o modo automático: tira links,
// hashtags e menções (o excesso que vem do Instagram), colapsa
// espaços/linhas vazias e fica com a primeira linha com texto de
// verdade, cortada num tamanho legível no WhatsApp.
function cleanCaption(caption: string): string {
  const withoutNoise = caption
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/@[\p{L}\p{N}_.]+/gu, ' ');
  const lines = withoutNoise
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line));
  let first = lines[0] ?? '';
  // Remove pontuação/espaço sobrando no fim depois da limpeza.
  first = first.replace(/[\s,;:\-–—|/\\]+$/u, '').trim();
  if (first.length > 180) {
    const cut = first.slice(0, 180);
    const lastSpace = cut.lastIndexOf(' ');
    first = `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).trim()}…`;
  }
  return first;
}

// Descrição do post conforme o modo escolhido no painel (sem o
// link — ele é anexado no envio, sempre no fim):
// - 'original': texto do post, como veio;
// - 'minha': texto fixo do dono; vazio, cai para o original;
// - 'automatica': primeira linha limpa da descrição original +
//   chamada chamativa rotacionada; sem descrição aproveitável,
//   chamada genérica.
export function buildCaption(video: VideoToSend, settings: CaptionSettings = {}): string {
  const original = (video.caption ?? '').trim();
  if (settings.captionMode === 'minha') {
    return (settings.customCaption ?? '').trim() || original;
  }
  if (settings.captionMode === 'automatica') {
    const base = cleanCaption(original);
    return base ? `${base}\n\n${pick(AUTO_CALLS, video.id)}` : pick(AUTO_GENERIC, video.id);
  }
  return original;
}

// Envia vídeos (ou capa, ou só texto) aos grupos pelo nome
// cadastrado no painel. A legenda é a descrição no modo escolhido
// (original, minha ou automática) + o link do dono
// (settings.postLink) quando preenchido; vazio, mantém o link
// original do post. Vale para post manual, agendado e automático
// — todos passam por aqui. Resultado por vídeo×grupo, mesmo
// formato do envio antigo.
export async function sendVideosToGroups(
  videos: VideoToSend[],
  groupNames: string[],
  settings: CaptionSettings = {},
): Promise<SendResult[]> {
  const link = (settings.postLink ?? '').trim();
  if (!evolutionConfigured()) {
    // Fallback monta a legenda com caption + postUrl: entrega a
    // descrição já no modo escolhido e o link do dono no lugar do
    // original, para a legenda sair igual nos dois caminhos.
    return sendViaWaService(
      videos.map((v) => ({ ...v, caption: buildCaption(v, settings), postUrl: link || v.postUrl })),
      groupNames,
    );
  }
  const groups = await listEvolutionGroups();
  const jidByName = new Map<string, string>();
  for (const g of groups) {
    if (g.id && g.subject) jidByName.set(g.subject.trim().toLowerCase(), g.id);
  }
  const results: SendResult[] = [];
  for (const video of videos) {
    const description = buildCaption(video, settings);
    const finalLink = link || video.postUrl;
    const text = description ? (finalLink ? `${description}\n\n${finalLink}` : description) : finalLink;
    for (const name of groupNames) {
      const jid = jidByName.get(name.trim().toLowerCase());
      if (!jid) {
        results.push({ videoId: video.id, group: name, ok: false, error: 'grupo-nao-encontrado-no-whatsapp' });
        continue;
      }
      try {
        if (video.videoUrl) {
          await sendEvolutionMediaToGroup(jid, video.videoUrl, text, 'video');
        } else if (video.thumbnailUrl) {
          await sendEvolutionMediaToGroup(jid, video.thumbnailUrl, text, 'image');
        } else {
          await sendEvolutionTextToGroup(jid, text);
        }
        results.push({ videoId: video.id, group: name, ok: true });
      } catch (e) {
        console.error('[whatsapp] falha ao enviar ao grupo', name, ':', e instanceof Error ? e.message : String(e));
        results.push({ videoId: video.id, group: name, ok: false, error: 'falha-envio' });
      }
    }
  }
  return results;
}

export interface SyncGroupsResult {
  connected: boolean;
  groupsFound: number;
  addedGroups: number;
  contactsFound: number;
  addedContacts: number;
  groups: string[];
}

// Sincroniza os grupos da conta com o painel: grupo novo entra como
// pausado (enabled: false) para o dono ativar só os que quer;
// grupo já cadastrado mantém o enabled atual. No caminho principal
// vêm só os grupos; contatos dos grupos só no fallback antigo.
export async function syncWhatsappGroups(db: Db): Promise<SyncGroupsResult> {
  if (!evolutionConfigured()) {
    const { connected, groups, contacts } = await syncWhatsAppContacts();
    if (!connected) {
      return { connected: false, groupsFound: 0, addedGroups: 0, contactsFound: 0, addedContacts: 0, groups: [] };
    }
    let addedGroups = 0;
    for (const g of groups) {
      if (!db.groups.some((x) => x.name.toLowerCase() === g.name.toLowerCase())) {
        db.groups.push({ id: nextId(db.groups), name: g.name, enabled: false, jid: null, captureFrom: false, createdAt: new Date().toISOString() });
        addedGroups++;
      }
    }
    let addedContacts = 0;
    for (const c of contacts) {
      if (db.contacts.some((x) => x.phone === c.phone && (x.groupName ?? null) === c.groupName)) continue;
      db.contacts.push({
        id: nextId(db.contacts),
        name: c.name,
        phone: c.phone,
        source: 'grupo',
        groupName: c.groupName,
        createdAt: new Date().toISOString(),
      });
      addedContacts++;
    }
    db.settings.whatsappStatus = 'conectado';
    logActivity(
      db,
      'group',
      `Grupos sincronizados do WhatsApp: ${groups.length} grupo(s) encontrado(s), ${addedGroups} novo(s) cadastrado(s) como pausado(s).`,
    );
    return {
      connected: true,
      groupsFound: groups.length,
      addedGroups,
      contactsFound: contacts.length,
      addedContacts,
      groups: groups.map((g) => g.name),
    };
  }

  const connected = await refreshWhatsappStatus(db);
  if (!connected) {
    return { connected: false, groupsFound: 0, addedGroups: 0, contactsFound: 0, addedContacts: 0, groups: [] };
  }
  const groups = (await listEvolutionGroups()).filter((g) => g.id && g.subject.trim());
  let addedGroups = 0;
  for (const g of groups) {
    const name = g.subject.trim();
    // Casa pelo JID primeiro (nome pode mudar) e pelo nome depois;
    // grupo existente ganha/atualiza o JID — é ele que a captura
    // automática usa para reconhecer de qual grupo veio o vídeo —
    // sem mexer no enabled/captureFrom escolhidos pelo dono.
    const existing =
      db.groups.find((x) => x.jid && x.jid === g.id) ??
      db.groups.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      existing.jid = g.id;
      existing.name = name;
    } else {
      db.groups.push({ id: nextId(db.groups), name, enabled: false, jid: g.id, captureFrom: false, createdAt: new Date().toISOString() });
      addedGroups++;
    }
  }
  logActivity(
    db,
    'group',
    `Grupos sincronizados do WhatsApp: ${groups.length} grupo(s) encontrado(s), ${addedGroups} novo(s) cadastrado(s) como pausado(s).`,
  );
  return {
    connected: true,
    groupsFound: groups.length,
    addedGroups,
    contactsFound: 0,
    addedContacts: 0,
    groups: groups.map((g) => g.subject.trim()),
  };
}

// Apaga os grupos cadastrados do painel. Pedido do dono: ao
// desconectar o WhatsApp, os grupos somem junto (eles voltam só
// com uma nova sincronização depois de reconectar). Conteúdos,
// perfis, contatos e agendamentos NÃO são apagados.
// Devolve quantos grupos foram removidos.
export function clearWhatsappGroups(db: Db): number {
  const removed = db.groups.length;
  db.groups = [];
  return removed;
}

// Desconecta o WhatsApp de verdade (logout da sessão pareada),
// marca o painel como desconectado e apaga os grupos cadastrados.
export async function disconnectWhatsapp(db: Db): Promise<void> {
  if (evolutionConfigured()) {
    await logoutEvolution().catch(() => undefined);
  } else {
    await clearWhatsAppAuth().catch(() => undefined);
  }
  db.settings.whatsappStatus = 'desconectado';
  db.settings.whatsappPhone = null;
  db.settings.whatsappQrUrl = null;
  db.settings.whatsappQrAt = null;
  db.settings.whatsappPhoneCode = null;
  db.settings.whatsappPhoneCodeAt = null;
  db.settings.whatsappPhoneCodeExpiresAt = null;
  const removedGroups = clearWhatsappGroups(db);
  logActivity(
    db,
    'whatsapp',
    removedGroups > 0
      ? `WhatsApp desconectado pelo painel. ${removedGroups} grupo(s) removido(s) do painel.`
      : 'WhatsApp desconectado pelo painel.',
  );
}

export function whatsappErrorMessage(e: unknown): string {
  return evolutionConfigured() ? evolutionErrorMessage(e) : pairingErrorMessage(e);
}

// Captura WhatsApp → WhatsApp: repassa o conteúdo capturado do
// grupo de origem aos grupos ativos, cada tipo pelo seu caminho
// (texto, foto/vídeo/documento com legenda, áudio e figurinha sem
// legenda — nesses dois, o texto/link vai em mensagem separada
// logo depois). Resultado por grupo.
export interface CaptureToSend {
  kind: 'text' | 'image' | 'video' | 'audio' | 'document' | 'sticker';
  text: string;
  mediaUrl?: string | null;
  mimetype?: string;
  fileName?: string;
}

export async function sendCaptureToGroups(
  capture: CaptureToSend,
  groupNames: string[],
): Promise<{ group: string; ok: boolean; error?: string }[]> {
  if (!evolutionConfigured()) {
    return groupNames.map((group) => ({ group, ok: false, error: 'whatsapp-nao-configurado' }));
  }
  const groups = await listEvolutionGroups();
  const jidByName = new Map<string, string>();
  for (const g of groups) {
    if (g.id && g.subject) jidByName.set(g.subject.trim().toLowerCase(), g.id);
  }
  const results: { group: string; ok: boolean; error?: string }[] = [];
  for (const name of groupNames) {
    const jid = jidByName.get(name.trim().toLowerCase());
    if (!jid) {
      results.push({ group: name, ok: false, error: 'grupo-nao-encontrado-no-whatsapp' });
      continue;
    }
    try {
      if (capture.kind === 'text') {
        await sendEvolutionTextToGroup(jid, capture.text);
      } else if (!capture.mediaUrl) {
        throw new Error('sem-arquivo');
      } else if (capture.kind === 'audio') {
        await sendEvolutionAudioToGroup(jid, capture.mediaUrl);
        if (capture.text) await sendEvolutionTextToGroup(jid, capture.text);
      } else if (capture.kind === 'sticker') {
        await sendEvolutionStickerToGroup(jid, capture.mediaUrl);
        if (capture.text) await sendEvolutionTextToGroup(jid, capture.text);
      } else {
        await sendEvolutionMediaToGroup(jid, capture.mediaUrl, capture.text, capture.kind, capture.mimetype, capture.fileName);
      }
      results.push({ group: name, ok: true });
    } catch (e) {
      console.error('[whatsapp] falha ao repassar captura ao grupo', name, ':', e instanceof Error ? e.message : String(e));
      results.push({ group: name, ok: false, error: e instanceof Error ? e.message.slice(0, 160) : 'falha-envio' });
    }
  }
  return results;
}
