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
import type { Db } from './db';
import { logActivity, nextId } from './db';
import {
  evolutionConfigured,
  evolutionErrorMessage,
  getEvolutionStatus,
  listEvolutionGroups,
  logoutEvolution,
  sendEvolutionMediaToGroup,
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

// Envia vídeos (ou capa, ou só texto) aos grupos pelo nome
// cadastrado no painel. A legenda é a descrição original + o link
// do dono (settings.postLink) quando preenchido; vazio, mantém o
// link original do post. Vale para post manual, agendado e
// automático — todos passam por aqui. Resultado por vídeo×grupo,
// mesmo formato do envio antigo.
export async function sendVideosToGroups(
  videos: VideoToSend[],
  groupNames: string[],
  postLink = '',
): Promise<SendResult[]> {
  const link = postLink.trim();
  if (!evolutionConfigured()) {
    // Fallback monta a legenda com postUrl: troca pelo link do dono.
    return sendViaWaService(link ? videos.map((v) => ({ ...v, postUrl: link })) : videos, groupNames);
  }
  const groups = await listEvolutionGroups();
  const jidByName = new Map<string, string>();
  for (const g of groups) {
    if (g.id && g.subject) jidByName.set(g.subject.trim().toLowerCase(), g.id);
  }
  const results: SendResult[] = [];
  for (const video of videos) {
    const text = `${video.caption ? `${video.caption}\n\n` : ''}${link || video.postUrl}`;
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
        db.groups.push({ id: nextId(db.groups), name: g.name, enabled: false, createdAt: new Date().toISOString() });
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
    if (!db.groups.some((x) => x.name.toLowerCase() === name.toLowerCase())) {
      db.groups.push({ id: nextId(db.groups), name, enabled: false, createdAt: new Date().toISOString() });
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

// Desconecta o WhatsApp de verdade (logout da sessão pareada) e
// marca o painel como desconectado.
export async function disconnectWhatsapp(db: Db): Promise<void> {
  if (evolutionConfigured()) {
    await logoutEvolution().catch(() => undefined);
  } else {
    await clearWhatsAppAuth().catch(() => undefined);
  }
  db.settings.whatsappStatus = 'desconectado';
  db.settings.whatsappQrUrl = null;
  db.settings.whatsappQrAt = null;
  db.settings.whatsappPhoneCode = null;
  db.settings.whatsappPhoneCodeAt = null;
  db.settings.whatsappPhoneCodeExpiresAt = null;
  logActivity(db, 'whatsapp', 'WhatsApp desconectado pelo painel.');
}

export function whatsappErrorMessage(e: unknown): string {
  return evolutionConfigured() ? evolutionErrorMessage(e) : pairingErrorMessage(e);
}
