# Serviço persistente do WhatsApp (Baileys) — sempre ligado

## Por que existe

No serverless da Vercel cada função morre aos 60 s. O socket do Baileys
morria junto, a identidade trocava e o WhatsApp rejeitava o código
mesmo dentro do prazo (caso MC33-ZTAH, 22:11 de 2026-12-07: código com
25 s restantes e erro "Não foi possível conectar o dispositivo").

Aqui o processo fica vivo: o socket abre uma vez, reconecta sozinho
quando cai, e o código de pareamento e a confirmação acontecem na
**mesma sessão**. O painel continua na Vercel; só o WhatsApp vive aqui.

## Como ligar

1. **Crie a conta** na Railway (https://railway.com) ou na Fly.io
   (https://fly.io) — é a única parte que precisa do Samuel, porque
   precisa de login/conta dele. Não existe conta Railway/Fly.io
   conectada a este projeto.
2. **Suba o serviço** a partir deste repositório, pasta `wa-service/`:
   - Railway: New Project → Deploy from GitHub repo → escolha este
     repositório → Root Directory `wa-service` → o `railway.json`
     já aponta o Dockerfile. Adicione um **Volume** montado em
     `/app/wa-auth` (é onde vivem as credenciais da identidade do
     WhatsApp — sem volume, um redeploy perde o pareamento).
   - Fly.io: `fly launch --dockerfile wa-service/Dockerfile`
     (o `fly.toml` já está pronto, região `gru`/São Paulo) →
     `fly volumes create wa_auth --size 1` → `fly deploy`.
3. **Variáveis de ambiente no serviço:**
   - `WA_SERVICE_TOKEN` — uma senha longa e aleatória que você inventa
     (ex.: gere com `openssl rand -hex 32`). **Nunca coloque o valor
     no código nem no README.**
   - `BLOB_READ_WRITE_TOKEN` — o mesmo token do Blob da Vercel
     (espelha as credenciais no Blob, para o fallback local continuar
     funcionando). Opcional, mas recomendado.
   - `PORT` — 3001 (a Railway define sozinha; o servidor respeita).
4. **Variáveis de ambiente na Vercel** (projeto
   `painel-de-automacao-instagram-whatsapp`):
   - `WA_SERVICE_URL` — a URL pública do serviço (ex.:
     `https://painel-whatsapp.up.railway.app` ou
     `https://painel-whatsapp.fly.dev`), sem barra no final.
   - `WA_SERVICE_TOKEN` — **o mesmo valor** do passo 3.
   - Sem `WA_SERVICE_URL`, o painel continua usando o Baileys local
     (serverless, instável) como antes — o fallback é automático.
5. **Pareie de novo no painel:** o pareamento antigo era de outra
   identidade (serverless); com o serviço novo, gere o código em
   Conexões, digite no celular em até 60 s e toque em
   **Verificar conexão**. Depois disso o serviço mantém a sessão
   viva sozinho.

## Custo (valores de referência, confirme no site)

- Railway: plano Hobby, cerca de US$ 5/mês de crédito incluído; um
  serviço pequeno como este costuma ficar dentro disso. Há crédito
  de teste para começar.
- Fly.io: 1 máquina shared-cpu pequena + 1 GB de volume, cerca de
  US$ 2–3/mês. Não há plano gratuito permanente garantido.

## API (todas menos /health exigem `x-wa-service-token`)

- `GET /health` — `{ ok, connected, registered, uptimeSeconds }`
- `POST /pairing { phone }` — `{ code, expiresAt, generatedInMs }`
- `POST /verify { timeoutMs }` — `{ connected, registered, loggedOut }`
- `POST /send { videos, groups }` — `{ results }`
- `POST /contacts/sync` — `{ connected, groups, contacts }`
- `POST /warm` — `{ ready, ms }`
- `POST /disconnect` — `{ ok }`
- `GET /status` — `{ connected, registered, pendingCode, phoneCodeExpiresAt }`

## Limites honestos

- O pareamento por código continua sendo do WhatsApp Web (Baileys):
  o código vale 60 s e o celular precisa digitar dentro desse tempo.
  A diferença é que agora a sessão que gerou o código **continua viva**
  para confirmar — era isso que faltava.
- Se o WhatsApp bloquear o número por tentativas demais, o serviço
  devolve `RATE_LIMITED` e é preciso aguardar alguns minutos.
