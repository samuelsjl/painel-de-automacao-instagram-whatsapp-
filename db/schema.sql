-- DDL relacional do painel pessoal (uso exclusivo).
-- Tabelas equivalentes ao modelo do painel original.
-- Aplicar quando um Postgres for provisionado (ex.: Vercel Postgres /
-- Neon via Marketplace). Em produção, até lá, os dados vivem no
-- Vercel Blob privado (ver lib/db.ts), com este mesmo modelo.
CREATE TABLE IF NOT EXISTS settings (
  id            SMALLINT PRIMARY KEY DEFAULT 1,
  automation_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  check_interval_minutes SMALLINT NOT NULL DEFAULT 30 CHECK (check_interval_minutes BETWEEN 15 AND 120),
  instagram_connected   BOOLEAN NOT NULL DEFAULT FALSE,
  instagram_username    VARCHAR(40),
  last_check_at         TIMESTAMPTZ,
  whatsapp_pairing_method VARCHAR(10) NOT NULL DEFAULT 'qr' CHECK (whatsapp_pairing_method IN ('qr','phone')),
  whatsapp_phone        VARCHAR(20),
  whatsapp_phone_code   VARCHAR(20),
  whatsapp_phone_code_at TIMESTAMPTZ,
  whatsapp_qr_at        TIMESTAMPTZ,
  whatsapp_qr_url       TEXT,
  whatsapp_status       VARCHAR(30) NOT NULL DEFAULT 'desconectado'
    CHECK (whatsapp_status IN ('desconectado','aguardando_pareamento','conectado')),
  CONSTRAINT settings_single_row CHECK (id = 1)
);

CREATE TABLE IF NOT EXISTS profiles (
  id                 BIGSERIAL PRIMARY KEY,
  username           VARCHAR(40) NOT NULL UNIQUE,
  enabled            BOOLEAN NOT NULL DEFAULT TRUE,
  include_reels      BOOLEAN NOT NULL DEFAULT TRUE,
  include_stories    BOOLEAN NOT NULL DEFAULT TRUE,
  include_video_posts BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wa_groups (
  id         BIGSERIAL PRIMARY KEY,
  name       VARCHAR(80) NOT NULL UNIQUE,
  enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS videos (
  id                BIGSERIAL PRIMARY KEY,
  instagram_post_id VARCHAR(80) NOT NULL UNIQUE,
  source_username   VARCHAR(40) NOT NULL,
  post_url          VARCHAR(500) NOT NULL,
  caption           TEXT NOT NULL DEFAULT '',
  media_type        VARCHAR(30) NOT NULL DEFAULT 'video',
  video_url         TEXT,
  thumbnail_url     TEXT,
  profile_picture_url TEXT,
  likes             INTEGER,
  comments          INTEGER,
  post_created_at   TIMESTAMPTZ,
  status            VARCHAR(20) NOT NULL DEFAULT 'baixado'
    CHECK (status IN ('baixado','na_fila','postado','erro')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS videos_source_idx ON videos (source_username);
CREATE INDEX IF NOT EXISTS videos_status_idx ON videos (status);

CREATE TABLE IF NOT EXISTS scheduled_posts (
  id           BIGSERIAL PRIMARY KEY,
  video_id     BIGINT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  group_ids    BIGINT[] NOT NULL DEFAULT '{}',
  scheduled_at TIMESTAMPTZ NOT NULL,
  status       VARCHAR(20) NOT NULL DEFAULT 'agendado'
    CHECK (status IN ('agendado','postado','erro','cancelado')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS scheduled_posts_due_idx ON scheduled_posts (status, scheduled_at);

CREATE TABLE IF NOT EXISTS activity_log (
  id         BIGSERIAL PRIMARY KEY,
  kind       VARCHAR(40) NOT NULL,
  message    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed inicial: estado real do painel em 2026-12-07.
INSERT INTO settings (id, automation_enabled, check_interval_minutes, instagram_connected, instagram_username, whatsapp_pairing_method, whatsapp_phone, whatsapp_qr_at, whatsapp_status)
VALUES (1, TRUE, 30, TRUE, 'magaobombado', 'qr', '88994093288', '2026-12-07T20:07:46.293Z', 'aguardando_pareamento')
ON CONFLICT (id) DO NOTHING;
