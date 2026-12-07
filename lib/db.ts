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
export type VideoStatus = 'baixado' | 'na_fila' | 'postado' | 'erro';

export interface Settings {
  automationEnabled: boolean;
  checkIntervalMinutes: number;
  instagramConnected: boolean;
  instagramUsername: string | null;
  lastCheckAt: string | null;
  whatsappPairingMethod: 'qr' | 'phone';
  whatsappPhone: string | null;
  whatsappPhoneCode: string | null;
  whatsappPhoneCodeAt: string | null;
  whatsappQrAt: string | null;
  whatsappQrUrl: string | null;
  whatsappStatus: WhatsappStatus;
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

export interface WaGroup {
  id: number;
  name: string;
  enabled: boolean;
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
  postCreatedAt: string | null;
  status: VideoStatus;
  createdAt: string;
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
  groups: WaGroup[];
  videos: Video[];
  scheduledPosts: ScheduledPost[];
  activity: ActivityEntry[];
}

const BLOB_KEY = 'painel-db-';
const LOCAL_FILE = path.join('/tmp', 'painel-db.json');

export function seedDb(): Db {
  return {
    settings: {
      automationEnabled: true,
      checkIntervalMinutes: 30,
      instagramConnected: true,
      instagramUsername: 'magaobombado',
      lastCheckAt: null,
      whatsappPairingMethod: 'qr',
      whatsappPhone: '88994093288',
      whatsappPhoneCode: null,
      whatsappPhoneCodeAt: null,
      whatsappQrAt: '2026-12-07T20:07:46.293Z',
      whatsappQrUrl: null,
      whatsappStatus: 'aguardando_pareamento',
    },
    profiles: [],
    groups: [],
    videos: [],
    scheduledPosts: [],
    activity: [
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
    settings: { ...seed.settings, ...(db.settings ?? {}) },
    profiles: db.profiles ?? [],
    groups: db.groups ?? [],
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
    profiles: db.profiles,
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
