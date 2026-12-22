// Camada de dados do painel pessoal (uso exclusivo, sem SaaS).
// Tabelas (mesmo modelo do painel original):
//   settings | profiles | wa_groups | videos | activity_log
//
// Persistência em produção: Vercel Blob (store privado, token em
// BLOB_READ_WRITE_TOKEN, conectado ao projeto). Sem o token (dev local),
// usa um arquivo JSON em /tmp. O DDL relacional equivalente está em
// db/schema.sql, pronto para aplicar quando um Postgres for provisionado.
import { del, list, put } from '@vercel/blob';
import { promises as fs } from 'fs';
import path from 'path';

export type WhatsappStatus = 'desconectado' | 'aguardando_pareamento' | 'conectado';
// Como a descrição que vai aos grupos é montada:
// 'original' = texto do post; 'minha' = texto fixo do dono
// (customCaption); 'automatica' = texto gerado pelo painel a
// partir da descrição original, sem API externa.
export type CaptionMode = 'original' | 'minha' | 'automatica';
export type VideoStatus = 'baixado' | 'na_fila' | 'postado' | 'erro';
// Dublagem automática en → pt-BR (lib/dublagem.ts, DUBLAGEM.md).
// 'pendente' = ainda não dublou; DB antigo sem os campos conta como
// pendente (campos opcionais, normalize() não precisa preencher).
export type DubStatus = 'pendente' | 'dublando' | 'dublado' | 'erro';

export interface Settings {
  automationEnabled: boolean;
  // Posts futuros (depois do corte): true = verificação baixa sozinha;
  // false = ficam aguardando o botão Baixar manual de cada card.
  // DB antigo sem o campo: normalize() preenche com o padrão (true).
  autoDownloadNew: boolean;
  // Post futuro já baixado: true = verificação envia sozinha aos
  // grupos ativados; false = fica aguardando postagem manual/agendada.
  // DB antigo sem o campo: normalize() preenche com o padrão (true).
  autoPostNew: boolean;
  // Link do dono que vai junto da descrição em todo post pros
  // grupos (substitui o link original do post). Vazio = usa o
  // link original. DB antigo sem o campo: normalize() põe ''.
  postLink: string;
  // Modo da descrição dos posts pros grupos + texto fixo do modo
  // 'minha'. DB antigo sem os campos: normalize() põe
  // 'original' e ''.
  captionMode: CaptionMode;
  customCaption: string;
  checkIntervalMinutes: number;
  instagramConnected: boolean;
  instagramUsername: string | null;
  lastCheckAt: string | null;
  whatsappPairingMethod: 'qr' | 'phone';
  whatsappPhone: string | null;
  whatsappPhoneCode: string | null;
  whatsappPhoneCodeAt: string | null;
  whatsappPhoneCodeExpiresAt: string | null;
  whatsappQrAt: string | null;
  whatsappQrUrl: string | null;
  whatsappStatus: WhatsappStatus;
  // Sessão de dublagem automática (app/dublagem). Preferências do
  // ciclo baixar → dublar → postar; a postagem automática ainda é
  // stub (lib/publicacao.ts) e baixar/dublar automáticos dos perfis
  // de dublagem ainda não entram na verificação periódica — os
  // interruptores guardam a escolha para quando ligarem de verdade.
  // DB antigo sem os campos: normalize() põe os padrões.
  dubAutoDownload: boolean;
  dubAutoDub: boolean;
  dubAutoPost: boolean;
  /** Ritmo da fila de postagem (vídeos por dia). Padrão 1. */
  dubPostsPerDay: number;
  /** @ de destino dos vídeos dublados (só Instagram por enquanto). */
  dubDestination: string;
}

export interface Profile {
  id: number;
  username: string;
  enabled: boolean;
  includeReels: boolean;
  includeStories: boolean;
  includeVideoPosts: boolean;
  createdAt: string;
}

// Perfil gringo monitorado só para dublagem — lista separada dos
// perfis do WhatsApp (profiles), para não misturar as automações:
// adicionar um perfil aqui NÃO posta nada nos grupos.
export interface DubProfile {
  id: number;
  username: string;
  enabled: boolean;
  note: string;
  createdAt: string;
}

export interface WaGroup {
  id: number;
  name: string;
  enabled: boolean;
  // JID do grupo no WhatsApp (…@g.us), preenchido na sincronização.
  // É ele que casa a mensagem recebida com o grupo cadastrado —
  // o webhook não traz o nome do grupo. Null em cadastro manual
  // ainda não sincronizado.
  jid?: string | null;
  // true = grupo de origem da captura automática: vídeo/foto que
  // cair nele é postado sozinho nos grupos ativos (destino).
  // DB antigo sem o campo: normalize() põe false.
  captureFrom?: boolean;
  createdAt: string;
}

// Contato salvo no painel (depois que o WhatsApp está conectado):
// - source 'grupo': participante de um grupo do WhatsApp (sincronizado
//   pelo Baileys — nome e número vindos do grupo);
// - source 'manual': cadastrado à mão no painel.
// O WhatsApp Web não expõe a agenda do celular: os contatos do
// WhatsApp que aparecem aqui são os participantes dos grupos e os
// cadastrados manualmente — não há como ler a agenda do telefone.
export interface Contact {
  id: number;
  name: string;
  phone: string;
  source: 'grupo' | 'manual';
  groupName: string | null;
  createdAt: string;
}

export interface Video {
  id: number;
  instagramPostId: string;
  sourceUsername: string;
  postUrl: string;
  caption: string;
  mediaType: string;
  videoUrl: string | null;
  thumbnailUrl: string | null;
  profilePictureUrl: string | null;
  likes: number | null;
  comments: number | null;
  postCreatedAt: string | null;
  status: VideoStatus;
  createdAt: string;
  // Dublagem (opcionais; ausentes em registros antigos):
  dubStatus?: DubStatus;
  /** URL do MP4 dublado salvo no Blob. */
  dubbedVideoUrl?: string | null;
  dubbedAt?: string | null;
  dubError?: string | null;
  /** Resumo da dublagem: falantes, vozes usadas, nº de trechos. */
  dubInfo?: {
    speakers: number;
    voices: Record<string, string>;
    segments: number;
    transcriber: string;
    tts: string;
  } | null;
  // Publicação do vídeo dublado nas contas novas (stub em
  // lib/publicacao.ts; preenchido quando as contas existirem).
  publishedInstagramAt?: string | null;
  /** Link do reel postado (preenchido ao marcar como postado). */
  publishedInstagramUrl?: string | null;
  publishedTiktokAt?: string | null;
}

export interface ScheduledPost {
  id: number;
  videoId: number;
  groupIds: number[];
  scheduledAt: string;
  status: 'agendado' | 'postado' | 'erro' | 'cancelado';
  createdAt: string;
}

export interface ActivityEntry {
  id: number;
  kind: string;
  message: string;
  createdAt: string;
}

export interface Db {
  settings: Settings;
  profiles: Profile[];
  dubProfiles: DubProfile[];
  groups: WaGroup[];
  contacts: Contact[];
  videos: Video[];
  scheduledPosts: ScheduledPost[];
  activity: ActivityEntry[];
}

const BLOB_KEY = 'painel-db-';
const LOCAL_FILE = path.join('/tmp', 'painel-db.json');

// Avatar do @allefdosgemeos, lido do Instagram em 2026-12-07 (URL do CDN do
// Instagram; pode expirar — a UI mostra a inicial do @ como fallback).
const ALLEF_AVATAR =
  'https://scontent-lax3-1.cdninstagram.com/v/t51.82787-19/948426856_18659913598015854_1050185598059643935_n.jpg?stp=dst-jpg_s150x150_tt6&_nc_cat=1&ccb=7-5&_nc_sid=669407&_nc_ohc=BWKXaDNxVtYQ7kNvwFpsaLj&_nc_oc=Ado0ZGpCH5SBO5dgzxGcKRgKB14gdONWS6E62nvAR_ITtehyh8XXu2LZYPdT6mg2uzoS-CcNDHF8wdw8I3sKGZi0&_nc_zt=24&_nc_ht=scontent-lax3-1.cdninstagram.com&oh=00_AQX6C0wQhxE_NuTucomLYm1e_UpmLY3UYpZItpgItLwEuQ&oe=6B1CE7A4';

const SEED_FETCHED_AT = '2026-12-07T20:26:34.835Z';

// Biblioteca inicial: conteúdos REAIS de @allefdosgemeos lidos do Instagram
// em 2026-12-07 via `instagram-cli posts --username allefdosgemeos
// --post-types POST,REEL` (conta @magaobombado). Filtrados para o autor
// @allefdosgemeos — o comando também devolve posts de contas relacionadas,
// que foram descartados. videoUrl/thumbnailUrl começam nulos e são
// preenchidos pelo download do painel (lib/instagram.ts) na verificação
// periódica ou ao tocar em Baixar; o postUrl é o link real do post.
function seedVideos(): Video[] {
  const rows: Array<[string, string, string, string, number, number]> = [
    // [instagramPostId, postUrl, caption, postCreatedAt, likes, comments] — Reels
    ['18455312569122265', 'https://www.instagram.com/reel/DgqRQn-u9q3/', 'Aqui é você quem manda 😎', '2026-12-07T12:19:32-03:00', 55, 0],
    ['18124766719980828', 'https://www.instagram.com/reel/DgqAlK7u7vY/', 'METADE DO CAMINHO JÁ !', '2026-12-07T09:54:55-03:00', 188, 9],
    ['17999957832109361', 'https://www.instagram.com/reel/Dgp36EkOuLW/', 'meus agradecimentos e parabéns @arielyoliveira7 obrigado pela as orações, obrigado pelo carinho! Deus abençoe imensamente ❤️🙌🏼 obrigado também por confiar em nosso trabalho ❤️', '2026-12-07T08:38:28-03:00', 1623, 75],
    ['18123783871973650', 'https://www.instagram.com/reel/DgpjeDsu0VZ/', 'Parabéns ao @geovane_st lá de Feira Grande/AL que foi o grande contemplado aqui da gêmeos Brasil! Aqui só ganha, quem participa.', '2026-12-07T05:39:55-03:00', 417, 17],
    ['18362616607170121', 'https://www.instagram.com/reel/DgpiV8CuTMx/', 'Vai fazer o que?', '2026-12-07T05:28:47-03:00', 413, 36],
    ['17934294246424666', 'https://www.instagram.com/reel/DgpdkWjO33L/', 'Dá pra sentir a emoção só de ouvir ele contando como foi receber a notícia. Agora imagina se o próximo nome que o eu vou chamar for o teu🚀✅\n\nE aí, tá preparado pra ser o mais novo meio milionário do Brasil?\n\nVeja como participar e concorra a R$ 500 mil com a Gêmeos Brasil. Enquanto isso, conta aqui nos comentários: qual seria a primeira coisa que tu faria com meio milhão? 👇', '2026-12-07T04:49:59-03:00', 585, 41],
    ['18135990994690310', 'https://www.instagram.com/reel/DgpZRzAuLDE/', 'CHEGOU SUA HORA', '2026-12-07T04:10:03-03:00', 203, 10],
    ['18098536436680109', 'https://www.instagram.com/reel/DgnXz8QupdV/', 'AGORA E MEIOII MILHOOOO', '2026-12-06T09:18:40-03:00', 355, 16],
    ['18018643550970704', 'https://www.instagram.com/reel/DgnWUg7uhxN/', 'Obrigado a todos pela confiança E credibilidade', '2026-12-06T09:05:19-03:00', 1117, 54],
    ['18130660306924211', 'https://www.instagram.com/reel/DglvAOgO883/', '@dondiegostyle @diegoteixeiradd obrigado meu amigo', '2026-12-05T18:03:00-03:00', 830, 3],
    // Posts (imagem/carrossel)
    ['18102139880439412', 'https://www.instagram.com/p/DgoMUeIuwid/', 'Amém 🙏🏻', '2026-12-06T16:57:15-03:00', 1432, 50],
    ['18113387060291560', 'https://www.instagram.com/p/Dglc4jLGHBj/', 'Expogirau com a gata 🫶🏻🩷', '2026-12-05T15:23:36-03:00', 11950, 47],
    ['17915792433581871', 'https://www.instagram.com/p/DglbfWVugrk/', 'Barba cabelo e bigode aqui no @expogirau @parque_jose_de_messias_barros', '2026-12-05T15:12:37-03:00', 1941, 21],
    ['18112227230195553', 'https://www.instagram.com/p/DglUIrrGLaz/', 'Vamo ali comemorar a taiba de 1º 🫶🏻', '2026-12-05T14:07:09-03:00', 769, 13],
  ];
  return rows.map(([instagramPostId, postUrl, caption, postCreatedAt, likes, comments], i) => ({
    id: i + 1,
    instagramPostId,
    sourceUsername: 'allefdosgemeos',
    postUrl,
    caption,
    mediaType: postUrl.includes('/reel/') ? 'video' : 'image',
    videoUrl: null,
    thumbnailUrl: null,
    profilePictureUrl: ALLEF_AVATAR,
    likes,
    comments,
    postCreatedAt,
    status: 'na_fila' as VideoStatus,
    createdAt: SEED_FETCHED_AT,
  }));
}

export function seedDb(): Db {
  return {
    settings: {
      automationEnabled: true,
      autoDownloadNew: true,
      autoPostNew: true,
      postLink: '',
      captionMode: 'original',
      customCaption: '',
      checkIntervalMinutes: 30,
      instagramConnected: true,
      instagramUsername: 'magaobombado',
      lastCheckAt: null,
      whatsappPairingMethod: 'qr',
      whatsappPhone: '88994093255',
      whatsappPhoneCode: null,
      whatsappPhoneCodeAt: null,
      whatsappPhoneCodeExpiresAt: null,
      whatsappQrAt: '2026-12-07T20:07:46.293Z',
      whatsappQrUrl: null,
      whatsappStatus: 'aguardando_pareamento',
      dubAutoDownload: true,
      dubAutoDub: true,
      dubAutoPost: false,
      dubPostsPerDay: 1,
      dubDestination: 'historiasdabiblia46',
    },
    profiles: [],
    dubProfiles: defaultDubProfiles(),
    groups: [],
    contacts: [],
    videos: seedVideos(),
    scheduledPosts: [],
    activity: [
      { id: 9, kind: 'video', message: 'Biblioteca inicial: 14 conteúdos reais de @allefdosgemeos lidos do Instagram (10 Reels + 4 posts, de 04 a 07/12/2026).', createdAt: '2026-12-07T20:26:34.835Z' },
      { id: 1, kind: 'whatsapp', message: 'Pareamento iniciado pelo painel — gerando o QR Code do WhatsApp Web.', createdAt: '2026-12-07T19:36:49.243Z' },
      { id: 2, kind: 'whatsapp', message: 'WhatsApp pareado e pronto para postar nos grupos.', createdAt: '2026-12-07T19:38:34.196Z' },
      { id: 3, kind: 'whatsapp', message: 'WhatsApp desconectado.', createdAt: '2026-12-07T19:38:37.006Z' },
      { id: 4, kind: 'whatsapp', message: 'Pareamento iniciado pelo painel — gerando o QR Code do WhatsApp Web.', createdAt: '2026-12-07T19:38:39.756Z' },
      { id: 5, kind: 'whatsapp', message: 'Pareamento por número iniciado pelo painel — gerando código de 8 caracteres.', createdAt: '2026-12-07T19:54:28.794Z' },
      { id: 6, kind: 'whatsapp', message: 'Código de pareamento por número disponível no painel.', createdAt: '2026-12-07T19:55:39.116Z' },
      { id: 7, kind: 'whatsapp', message: 'Pareamento iniciado pelo painel — gerando o QR Code do WhatsApp Web.', createdAt: '2026-12-07T20:00:21.962Z' },
      { id: 8, kind: 'whatsapp', message: 'QR Code do WhatsApp Web disponível no painel para leitura.', createdAt: '2026-12-07T20:07:46.342Z' },
    ],
  };
}

// Perfis de dublagem escolhidos pelo Samuel em 2026-12-22. Entram
// como padrão quando o DB ainda não tem a lista; depois disso, quem
// manda é a lista salva (adicionar/remover na sessão de dublagem).
export function defaultDubProfiles(): DubProfile[] {
  const at = '2026-12-22T11:00:00.000Z';
  return [
    { id: 1, username: 'holyvlogsz', enabled: true, note: 'histórias bíblicas em inglês', createdAt: at },
    { id: 2, username: 'apostolos_cantam', enabled: true, note: 'já posta em português — confirmar se entra mesmo', createdAt: at },
    { id: 3, username: 'yapayzekatasarliyor', enabled: true, note: 'criador de IA', createdAt: at },
    { id: 4, username: 'godbackedguy', enabled: true, note: 'pastor/autor em inglês', createdAt: at },
  ];
}

const token = () => process.env.BLOB_READ_WRITE_TOKEN || '';

async function loadFromBlob(): Promise<Db | null> {
  try {
    const { blobs } = await list({ prefix: BLOB_KEY });
    const blob = blobs
      .filter((b) => b.pathname.startsWith(BLOB_KEY))
      .sort((a, b) => +new Date(b.uploadedAt) - +new Date(a.uploadedAt))[0];
    if (!blob) return null;
    const res = await fetch(blob.url, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as Db;
  } catch {
    return null;
  }
}

async function saveToBlob(db: Db): Promise<void> {
  // O SDK do Blob só aceita access 'public' no put; a URL leva sufixo
  // aleatório (não-adivinhável) e só quem conhece o prefixo a lista.
  // Para armazenamento realmente privado, aplicar db/schema.sql num Postgres.
  const { url } = await put(`${BLOB_KEY}${Date.now()}.json`, JSON.stringify(db), {
    access: 'public',
    addRandomSuffix: true,
    contentType: 'application/json',
  });
  void url;
  try {
    const { blobs } = await list({ prefix: BLOB_KEY });
    const old = blobs
      .sort((a, b) => +new Date(b.uploadedAt) - +new Date(a.uploadedAt))
      .slice(1)
      .map((b) => b.url);
    if (old.length > 0) await del(old);
  } catch {
    // Limpeza de versões antigas é best-effort.
  }
}

function normalize(db: Partial<Db>): Db {
  const seed = seedDb();
  return {
    ...seed,
    ...db,
    settings: {
      ...seed.settings,
      ...(db.settings ?? {}),
      postLink: typeof db.settings?.postLink === 'string' ? db.settings.postLink : '',
      captionMode:
        db.settings?.captionMode === 'minha' || db.settings?.captionMode === 'automatica'
          ? db.settings.captionMode
          : 'original',
      customCaption: typeof db.settings?.customCaption === 'string' ? db.settings.customCaption : '',
      dubAutoDownload: db.settings?.dubAutoDownload !== false,
      dubAutoDub: db.settings?.dubAutoDub !== false,
      dubAutoPost: db.settings?.dubAutoPost === true,
      dubPostsPerDay:
        typeof db.settings?.dubPostsPerDay === 'number' && db.settings.dubPostsPerDay >= 1
          ? Math.min(10, Math.round(db.settings.dubPostsPerDay))
          : 1,
      dubDestination:
        typeof db.settings?.dubDestination === 'string' && db.settings.dubDestination.trim()
          ? db.settings.dubDestination.trim().replace(/^@/, '').toLowerCase()
          : 'historiasdabiblia46',
    },
    profiles: db.profiles ?? [],
    dubProfiles: Array.isArray(db.dubProfiles) ? db.dubProfiles : defaultDubProfiles(),
    groups: (db.groups ?? []).map((g) => ({
      ...g,
      jid: typeof g.jid === 'string' && g.jid ? g.jid : null,
      captureFrom: g.captureFrom === true,
    })),
    contacts: (db as Db).contacts ?? [],
    videos: db.videos ?? [],
    scheduledPosts: (db as Db).scheduledPosts ?? [],
    activity: db.activity ?? [],
  };
}

export async function loadDb(): Promise<Db> {
  if (token()) {
    return normalize((await loadFromBlob()) ?? seedDb());
  }
  try {
    const raw = await fs.readFile(LOCAL_FILE, 'utf8');
    return normalize(JSON.parse(raw) as Db);
  } catch {
    return seedDb();
  }
}

export async function saveDb(db: Db): Promise<void> {
  if (token()) {
    await saveToBlob(db);
    return;
  }
  await fs.writeFile(LOCAL_FILE, JSON.stringify(db, null, 2), 'utf8');
}

export function nextId(items: { id: number }[]): number {
  return items.reduce((max, item) => Math.max(max, item.id), 0) + 1;
}

export function logActivity(db: Db, kind: string, message: string): void {
  db.activity.unshift({
    id: nextId(db.activity),
    kind,
    message,
    createdAt: new Date().toISOString(),
  });
  db.activity = db.activity.slice(0, 100);
}

export function dashboardView(db: Db) {
  const pending = db.videos.filter((v) => v.status === 'baixado' || v.status === 'na_fila').length;
  const posted = db.videos.filter((v) => v.status === 'postado').length;
  const scheduled = db.scheduledPosts.filter((s) => s.status === 'agendado').length;
  return {
    activity: db.activity,
    counts: {
      contacts: db.contacts.length,
      groups: db.groups.length,
      groupsEnabled: db.groups.filter((g) => g.enabled).length,
      pending,
      posted,
      profiles: db.profiles.length,
      profilesEnabled: db.profiles.filter((p) => p.enabled).length,
      scheduled,
      videos: db.videos.length,
    },
    groups: db.groups,
    contacts: db.contacts,
    profiles: db.profiles,
    dubProfiles: db.dubProfiles,
    settings: db.settings,
    setup: {
      automationOn: db.settings.automationEnabled,
      completed:
        (db.settings.instagramConnected ? 1 : 0) +
        (db.settings.whatsappStatus === 'conectado' ? 1 : 0) +
        (db.profiles.length > 0 ? 1 : 0) +
        (db.groups.length > 0 ? 1 : 0),
      hasGroup: db.groups.length > 0,
      hasProfile: db.profiles.length > 0,
      instagramConnected: db.settings.instagramConnected,
      total: 4,
      whatsappConnected: db.settings.whatsappStatus === 'conectado',
    },
    videos: db.videos,
    scheduledPosts: db.scheduledPosts,
  };
}
