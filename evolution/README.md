# Evolution API — alternativa ao wa-service (Baileys próprio)

> **Leia isto primeiro — o aviso honesto:** a Evolution API v2, no modo
> padrão (`WHATSAPP-BAILEYS`), usa **a mesma biblioteca Baileys** que o
> nosso `wa-service`. Ela é um servidor pronto em cima do Baileys, com
> painel (Manager), API REST e banco de dados — não é um protocolo
> diferente. Se o servidor do WhatsApp está recusando o Baileys com 401
> instantâneo na conta Business do Samuel, **a Evolution pode ser recusada
> do mesmo jeito**. O que muda a favor: ela usa a identidade de navegador
> padrão do Baileys, tem reconexão e gerenciamento de sessão mais
> maduros, e roda o fluxo completo de QR/código que o nosso serviço
> caseiro não tinha. É uma tentativa válida, mas **não é garantia**.
>
> A outra integração da Evolution, `WHATSAPP-BUSINESS` (API oficial da
> Meta / Cloud API), usa outro protocolo e não sofre esse bloqueio — mas
> **não envia para grupos de WhatsApp**, só para conversas individuais.
> Ou seja: não resolve o painel, que posta nos grupos. Só serviria para
> atendimento individual.

## O que é

A Evolution API (Evolution Foundation, open-source, Apache 2.0) é um
servidor REST que conecta uma conta de WhatsApp e expõe endpoints para:

- criar instância, gerar QR Code e código de pareamento;
- ver status da conexão;
- enviar texto, imagem e vídeo (com legenda) para número ou grupo;
- listar grupos e participantes, e contatos/chats;
- receber eventos por webhook (mensagem recebida, QR atualizado, etc.).

Versão fixada aqui: **v2.3.8** (imagem `evoapicloud/evolution-api:v2.3.8`;
`latest` apontava para essa mesma versão em 2026-12-08). Porta: **8080**.
Manager (painel web): `<URL>/manager`. Documentação oficial:
https://doc.evolution-api.com — repositório:
https://github.com/EvolutionAPI/evolution-api

## Requisitos

| Item | Obrigatório? | Observação |
| --- | --- | --- |
| Servidor sempre ligado | Sim | A sessão do WhatsApp vive nele (igual ao wa-service). |
| **PostgreSQL** | **Sim** | A Evolution v2 **não sobe sem banco**: sem `DATABASE_PROVIDER` válido ela falha com `Error: Database provider invalid`. Postgres ou MySQL via Prisma. |
| Redis | **Não** | Opcional. Este deploy usa cache local (`CACHE_LOCAL_ENABLED=true`, `CACHE_REDIS_ENABLED=false`), como no template oficial da Railway. Para muitos envios, Redis é recomendado. |
| Volume persistente | Sim | `/evolution/instances` guarda os arquivos da sessão/instância. Sem volume, um redeploy desloga o WhatsApp e exige escanear o QR de novo. |
| Node/Docker no servidor | Só local/VPS | Na Railway não precisa: a imagem oficial já vem pronta. |

## Custo — o ponto decisivo (Samuel está sem dinheiro)

Preços da Railway conferidos em dezembro/2026 (fontes: página de preços
da Railway e guias de preço): **Hobby US$ 5/mês** (a taxa é um mínimo que
já inclui US$ 5 de uso; pagou-se o maior entre US$ 5 e o uso real).
Uso medido: CPU US$ 20/vCPU/mês, RAM US$ 10/GB/mês, volume US$ 0,15/GB/mês,
saída de rede US$ 0,05/GB. Não há taxa separada de Postgres: o banco é um
serviço comum, cobrado pelo CPU/RAM/volume que usar.

Estimativa para a Evolution **sem Redis** (valores aproximados, variam com
o uso real — o painel da Railway mostra o uso estimado depois de 1 semana):

| Serviço | Uso estimado | Custo/mês |
| --- | --- | --- |
| Evolution API | ~0,1 vCPU + ~0,5 GB RAM | ~US$ 7 |
| PostgreSQL | ~0,05 vCPU + ~0,25 GB RAM + 5 GB volume | ~US$ 4–5 |
| **Total Evolution + Postgres** | | **~US$ 10–13/mês** |
| wa-service (já existe) | | ~US$ 5/mês |
| **Total do workspace (wa-service + Evolution + Postgres)** | | **~US$ 15–18/mês** |

Ou seja: **subir a Evolution na Railway custa cerca de US$ 10–13 a mais
por mês, além do que já se paga hoje. Não é grátis.** O plano Free da
Railway (US$ 0, com US$ 1 de uso) não sustenta serviço sempre ligado — o
serviço dorme. O Trial dá US$ 5 uma única vez, por até 30 dias, e só vale
se ainda não tiver sido usado.

**Opção sem custo mensal: rodar em casa.** O computador do Samuel pode
rodar a Evolution com `docker compose` (arquivo `docker-compose.yml`
nesta pasta, com Postgres local). Custo: US$ 0 — mas o PC precisa ficar
ligado, e o painel na Vercel precisa alcançar a Evolution por uma URL
pública (expor a porta com cuidado ou usar túnel). É a única forma de
testar a Evolution **sem gastar nada**, e ainda testa o outro palpite
importante: IP residencial em vez de IP de datacenter da Railway.

## Como subir na Railway (quando houver dinheiro para o custo)

Nada aqui foi criado: nenhum serviço, projeto ou cobrança. Passos:

1. No projeto `strong-commitment` da Railway, **New Service → GitHub
   Repo → `samuelsjl/painel-de-automacao-instagram-whatsapp-`**,
   **Root Directory `evolution`**. (O `railway.json` desta pasta já diz
   para construir pelo Dockerfile.)
2. **Add Postgres**: no mesmo projeto, New → Database → PostgreSQL.
   A Railway cria a variável `DATABASE_URL` no serviço do Postgres.
3. No serviço da Evolution, **Variables**:
   - `SERVER_URL` = `https://${{RAILWAY_PUBLIC_DOMAIN}}`
   - `SERVER_PORT` = `8080`
   - `AUTHENTICATION_API_KEY` = uma chave longa inventada (nunca commitar;
     é a senha-mestra da API e do Manager)
   - `DATABASE_ENABLED` = `true`
   - `DATABASE_PROVIDER` = `postgresql`
   - `DATABASE_CONNECTION_URI` = `${{Postgres.DATABASE_URL}}`
   - `CACHE_LOCAL_ENABLED` = `true`
   - `CACHE_REDIS_ENABLED` = `false`
   - `DEL_INSTANCE` = `false`
   - As demais estão no `.env.example` (opcionais).
4. **Volume** no serviço da Evolution: 5 GB montado em
   `/evolution/instances`.
5. **Generate Domain** no serviço e aguarde o deploy ficar ACTIVE.
6. Confirme no navegador: a URL pública deve responder
   `{"status":200,"message":"Welcome to the Evolution API, it is working!",...}`.

## Como conectar o número do Samuel (88994093255, WhatsApp Business)

1. Abra `<URL-da-evolution>/manager` e entre com a
   `AUTHENTICATION_API_KEY` como **API Key Global**.
2. **Create Instance**: nome sugerido `samuel` (ou `main`), canal
   **Baileys**. A instância recebe uma chave própria (instance token).
3. Abra a instância → **Connect / QR Code** e escaneie com o celular:
   WhatsApp → Aparelhos conectados → Conectar um aparelho.
   - Alternativa por código: `GET /instance/connect/samuel?number=5588994093255`
     devolve o código de 8 caracteres (mesmo formato do Baileys).
4. Aguarde o status ficar **connected**. Se o QR nem aparecer ou o
   servidor derrubar a conexão com 401, é a mesma recusa do Baileys —
   registre o horário e avise: a Evolution não resolveu, e o próximo
   passo é testar com número pessoal ou rodar em casa.
5. Depois de conectado, a sessão fica salva no volume + Postgres.
   **Não apague o volume nem o banco**, senão precisa escanear de novo.

## Como o painel passaria a chamar a Evolution

Hoje o painel chama o wa-service (`WA_SERVICE_URL` + `WA_SERVICE_TOKEN`).
Com a Evolution, o painel chamaria a URL da Evolution com o header
`apikey: <AUTHENTICATION_API_KEY>` (chamadas de admin) ou o token da
instância. O detalhe endpoint a endpoint — incluindo o cliente de
referência em TypeScript — está em [`panel-integration.md`](panel-integration.md).

Resumo do mapeamento (instância `samuel`):

| Hoje (wa-service) | Com Evolution |
| --- | --- |
| `GET /status` | `GET /instance/connectionState/samuel` |
| `POST /pairing` (código) | `GET /instance/connect/samuel?number=5588994093255` |
| `GET /qr` | `GET /instance/connect/samuel` (QR em base64) |
| `POST /verify` | `GET /instance/connectionState/samuel` → `state: "open"` |
| `POST /send` (grupo) | `POST /message/sendMedia/samuel` (vídeo) ou `sendText` |
| `GET /contacts/sync` | `GET /group/fetchAllGroups/samuel` + `GET /group/participants/samuel` |
| `POST /disconnect` | `POST /instance/logout/samuel` |

Variáveis novas no painel (Vercel): `EVOLUTION_API_URL`,
`EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE=samuel`. O wa-service pode
continuar como fallback até a Evolution provar que conecta.

## Arquivos desta pasta

| Arquivo | Para quê |
| --- | --- |
| `Dockerfile` | Imagem oficial `evoapicloud/evolution-api:v2.3.8` (Railway). |
| `railway.json` | Build por Dockerfile, 1 réplica, reinício em falha. |
| `docker-compose.yml` | Evolution + Postgres local/VPS, sem Redis (custo zero em casa). |
| `.env.example` | Todas as variáveis, com placeholders — nunca commitar o `.env` real. |
| `panel-integration.md` | Mapeamento de endpoints e cliente TypeScript de referência. |
| `README.md` | Este documento. |
