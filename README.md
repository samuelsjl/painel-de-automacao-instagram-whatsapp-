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
- **Feed do Instagram por perfil, em tempo real:** ao adicionar um
  perfil (ex.: `@allefdosgemeos`, com Reels, Stories e Posts com vídeo
  ativos), o feed dele aparece ali mesmo, na aba Conteúdo — vídeos,
  Reels e posts com miniatura, tipo (REEL/POST), legenda, data,
  curtidas e comentários, seleção múltipla e download ali mesmo. Não
  há botão “Ver conteúdos” separado: o feed é a própria biblioteca.
  A leitura é feita com os posts reais do Instagram
  (`instagram-cli posts --username <perfil> --post-types POST,REEL`,
  conta `@magaobombado`, filtrando só o autor do perfil) pelo agente
  de verificação, que salva os conteúdos via `POST /api/videos`; o
  painel exibe o feed a partir da biblioteca (`GET /api/feed`) e o
  botão **Atualizar feed** (`POST /api/feed`) pede uma nova leitura.
  A biblioteca inicial já vem com 14 conteúdos reais de
  `@allefdosgemeos` lidos em 2026-12-07 (10 Reels + 4 posts).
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
  - `ACCESS_KEY` — chave única de acesso ao painel (só o nome da
    variável vai aqui; o valor é definido nas variáveis de ambiente da
    Vercel e nunca é commitado). Sem ela, o painel mostra só a tela
    de acesso e nenhuma API de dados responde.
  - `CRON_SECRET` — opcional, segredo do cron (se definido, o
    `/api/check` manual exige `?manual=1`).
  - `INSTAGRAM_USERNAME` — padrão `magaobombado` (seed).
  - `INSTAGRAM_SESSION_COOKIE` — opcional, cookie completo de uma
    sessão logada do Instagram (`sessionid=...; csrftoken=...`), só
    nas variáveis da Vercel, nunca commitado. É o que destrava o
    download do MP4 de reels (ver "Limites honestos").
  - `INSTAGRAM_SESSIONID` — alternativa ao item acima: só o valor do
    cookie `sessionid`.
  - `COBALT_API_URL` — opcional, endpoint raiz de um Cobalt
    self-hosted (ex.: no Railway, `https://cobalt-xxx.up.railway.app/`).
    Quando definida, é o primeiro resolvedor de mídia (sem cookie).
  - `COBALT_API_KEY` — chave dessa instância do Cobalt, enviada como
    `Authorization: Api-Key <chave>`; só nas variáveis da Vercel.
  - `WHATSAPP_PHONE` — padrão `88994093255` (seed; número correto do Samuel, +55 88 99409-3255).
  - `CHECK_INTERVAL_MINUTES` — padrão `30`.

## Limites honestos

- **Envio ao WhatsApp é real:** "Postar agora" (`POST /api/post`) e os
  agendamentos na hora marcada (`/api/check`) conectam com a sessão
  pareada (Baileys) e enviam de verdade ao grupo — vídeo MP4 quando há
  `videoUrl`, imagem da capa quando há `thumbnailUrl`, senão o texto
  com legenda original + link do post. Só marca "postado" se ao menos
  um grupo recebeu; se o grupo não existe no WhatsApp ou o envio
  falhar, marca "erro" e mostra o motivo. Sem WhatsApp pareado, a
  postagem bloqueia com 409.
- **Download do Instagram (lib/instagram.ts):** o painel resolve e
  baixa a mídia a partir do link do post — ao colar um link
  (`POST /api/content`), ao tocar em **Baixar**
  (`GET /api/videos/[id]/download`) e na verificação periódica
  (`GET /api/check`, lote de 3 por vez). O arquivo é salvo no Vercel
  Blob com URL estável (`instagram-media/<shortcode>.mp4|.jpg`),
  porque URL do CDN do Instagram expira; sem Blob, guarda a URL do
  CDN como fallback. Status só vira `baixado` com o arquivo de
  verdade (capa sozinha não conta como vídeo baixado), e
  `POST /api/videos` é upsert: reenviar um post completa os campos
  vazios em vez de ignorar.
  - **Limite real, verificado em 2026-12-19** contra um reel público
    da biblioteca: sem login, o Instagram entrega só os metadados
    públicos (capa, legenda, autor — via tags `og:` da página) e a
    imagem de posts de foto; a API de mídia
    (`/api/v1/media/<id>/info/`) e o GraphQL respondem
    `401 require_login` / HTML de login para o MP4 de reels a partir
    da Vercel, mesmo com sessão configurada. Ou seja: **foto baixa
    sem sessão; reel precisa de outro caminho**. O caminho escolhido
    é o **Cobalt self-hosted** (ex.: Railway): com `COBALT_API_URL`
    (e `COBALT_API_KEY`) nas variáveis da Vercel, ele é tentado
    primeiro, sem cookie; a URL temporária (tunnel) que ele devolve é
    baixada na hora e salva no Blob — nunca guardada como URL final.
    Se o Cobalt falhar, o painel segue para API de mídia, página
    pública e GraphQL. O `/api/check` mostra `cobaltConfigured` e as
    tentativas (`attempts`, incluindo a do `cobalt`) sem expor a
    chave. Posts privados/removidos não baixam de nenhum jeito; se o
    download falhar, o erro aparece na resposta e no histórico, e a
    próxima verificação tenta de novo. Para testar o resolvedor:
    `node scripts/test-instagram-download.mjs [url-do-post]`.
- **Feed:** a descoberta de posts novos de um perfil continua sendo
  feita pelo agente com
  `instagram-cli posts --username <perfil> --post-types POST,REEL`
  (o comando devolve também posts de contas relacionadas — o painel
  só mostra os do autor do perfil), que salva os conteúdos via
  `POST /api/videos`. O que mudou: o arquivo de cada conteúdo não
  depende mais do agente — o painel baixa a mídia sozinho pelos
  caminhos acima, e o botão **Baixar** resolve na hora se o arquivo
  ainda não estiver salvo.
- **Pareamento do WhatsApp dentro do painel da Vercel:** o botão
  "Gerar código" chama `POST /api/whatsapp/pairing`, que gera o código
  real do WhatsApp Web por número de telefone usando Baileys
  (`@whiskeysockets/baileys` — protocolo do WhatsApp Web por
  websocket, sem navegador e sem API paga). O código aparece na tela
  com contagem regressiva de ~60 s; em segundo plano o socket fica
  aberto esperando o celular digitar o código e marca "conectado"
  sozinho, e o botão "Verificar conexão" (`POST /api/whatsapp/verify`)
  reconecta com as credenciais persistidas e confirma de verdade. As
  credenciais da sessão ficam em arquivos `wa-auth-*` no Vercel Blob
  (nunca são devolvidas por nenhuma API). Se o WhatsApp não responder,
  a tela mostra o erro e o botão "Tentar de novo" — nunca fica travada
  em "Gerando…". O QR Code continua dependendo da sessão do agente.
  **Atenção:** se um código antigo ficou pendente (gerado e nunca
  digitado), ele trava o handshake da identidade — ao gerar um código
  novo o painel descarta essa identidade e começa uma limpa.
- O código de pareamento vale cerca de 1 minuto: gere e digite na hora.
- **Contatos do WhatsApp:** depois de pareado, "Sincronizar contatos
  dos grupos" (`POST /api/whatsapp/contacts/sync`) lê os grupos da
  conta e salva os participantes (nome + número) e os próprios grupos
  (que entram como pausados — ative só os que quer usar). O WhatsApp
  Web não expõe a agenda do celular: contatos avulsos são cadastrados
  à mão no painel (`POST /api/contacts`, com busca e remoção).

## Desenvolvimento

```bash
npm install
npm run dev
npm run build
```

<!-- Evolution configurada em producao (2026-12-19) -->
