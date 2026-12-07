# Painel de Automação Instagram → WhatsApp (uso exclusivo)

Painel pessoal do Samuel — **não é SaaS**: sem cadastro de outros usuários,
sem planos. Um único dono: Instagram `@magaobombado`.

## O que o painel faz

- Monitora quantos `@` do Instagram o dono quiser (Reels, stories e posts
  com vídeo), sem limite.
- Verificação automática a cada 30 minutos (Vercel Cron em `vercel.json` →
  `GET /api/check`) e botão **Verificar agora**.
- Baixa os vídeos novos e os salva na biblioteca.
- Posta nos grupos de WhatsApp onde o dono é admin: cada postagem leva
  **vídeo + legenda original + link do post original**.
- Pareamento do WhatsApp dentro do painel, por código de 8 caracteres
  (ideal só com o celular) ou por QR Code — sem chave, sem API paga,
  usando a sessão do WhatsApp Web.
- **Biblioteca de conteúdos por perfil:** ao adicionar um perfil (ex.:
  `@allefdosgemeos`, com Reels, Stories e Posts com vídeo ativos), o
  painel mostra todos os conteúdos dele, com download manual (PNG/MP4)
  e postagem manual nos grupos.
- **Seleção múltipla + agendamento:** marque vários itens (ex.: 5 Reels
  ou posts), escolha os grupos e os horários — na hora marcada o
  sistema posta no grupo com descrição e link. O usuário também pode
  colar o link de um post e o sistema já cria a postagem (PNG/MP4).

## Arquitetura

- **Front:** Next.js 14 (App Router), página única com 3 abas
  (Início, Conexões, Conteúdo), visual futurista 3D na paleta do
  WhatsApp (`#25D366`, `#128C7E`, `#075E54`) e gradiente do Instagram
  (roxo → rosa → laranja).
- **Back-end:** API Routes em `app/api/` — mesmo contrato do painel
  original (`getDashboard`, `addProfile`, `addGroup`, `savediscoveredvideos`,
  `checkfornewvideos`, `postpendingvideos`, `connectinstagram`,
  `requestwhatsapppairing`, `requestwhatsappphonepairing`,
  `savewhatsappphonecode`, `savewhatsappqr`, `updatesettings`…).
- **Banco de dados:** em produção, Vercel Blob
  (`painel-db-*.json`, URL com sufixo aleatório não-adivinhável) com as
  6 tabelas: `settings`, `profiles`, `wa_groups`, `videos`,
  `scheduled_posts`, `activity_log` (ver `lib/db.ts`). O DDL relacional
  equivalente está em `db/schema.sql`, pronto para aplicar quando um
  Postgres for provisionado — o Blob é o store criável pelas ferramentas
  da Vercel aqui; Postgres via Marketplace não tem ferramenta de
  provisionamento neste ambiente.
- **Variáveis de ambiente:**
  - `BLOB_READ_WRITE_TOKEN` — criada automaticamente ao conectar o
    Blob store ao projeto (não commitar o valor).
  - `CRON_SECRET` — opcional, segredo do cron (se definido, o
    `/api/check` manual exige `?manual=1`).
  - `INSTAGRAM_USERNAME` — padrão `magaobombado` (seed).
  - `WHATSAPP_PHONE` — padrão `88994093288` (seed).
  - `CHECK_INTERVAL_MINUTES` — padrão `30`.

## Limites honestos

- O download de vídeos do Instagram e o envio ao WhatsApp Web são
  feitos pelo **agente de verificação/postagem**, que alimenta este
  painel via `POST /api/videos` e `POST /api/whatsapp/code`. Este app
  sozinho não tem credencial da Meta nem sessão de navegador para
  baixar vídeos ou abrir o WhatsApp Web — sem essas credenciais, a
  verificação registra o check e devolve os vídeos já salvos.
- O pareamento por código/QR é registrado aqui; o código é gerado
  pela sessão do WhatsApp Web do agente de pareamento e expira rápido.

## Desenvolvimento

```bash
npm install
npm run dev
npm run build
```
