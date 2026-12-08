# Painel → Evolution API: mapeamento de endpoints

> Documento de referência para a integração futura. **Nada aqui está
> ligado ao painel ainda** — o painel continua usando o wa-service até
> a Evolution provar que conecta o número do Samuel. Quando for ligar,
> criar `lib/evolution.ts` no painel a partir do cliente de referência
> abaixo e trocar as rotas de `app/api/whatsapp/*` uma a uma.

Base: `EVOLUTION_API_URL` (ex.: `https://evolution-xxxx.up.railway.app`)
Instância: `EVOLUTION_INSTANCE=samuel`
Autenticação: header `apikey: <AUTHENTICATION_API_KEY>` (admin) ou o
token da instância (mensagens/grupos). Formato de número: DDI + DDD +
número, sem `+` (ex.: `5588994093255`). Grupo: JID
`120363XXXXXXXX@g.us`.

## Endpoints (Evolution API v2.3.8)

### Instância / conexão

```http
POST /instance/create
apikey: <GLOBAL_KEY>
Content-Type: application/json

{"instanceName": "samuel", "qrcode": true, "integration": "WHATSAPP-BAILEYS"}
```

```http
GET /instance/connect/samuel
apikey: <INSTANCE_TOKEN>
→ { "base64": "data:image/png;base64,...", "code": "<código de pareamento, se pedido>", ... }

GET /instance/connect/samuel?number=5588994093255
→ devolve o código de 8 caracteres em vez do QR
```

```http
GET /instance/connectionState/samuel
apikey: <INSTANCE_TOKEN>
→ { "instance": { "state": "open" | "connecting" | "close", ... } }

GET /instance/fetchInstances
apikey: <GLOBAL_KEY>
→ lista todas as instâncias e estados

POST /instance/logout/samuel
apikey: <INSTANCE_TOKEN>

DELETE /instance/delete/samuel
apikey: <GLOBAL_KEY>
```

### Envio (o que o painel usa para postar nos grupos)

```http
POST /message/sendText/samuel
apikey: <INSTANCE_TOKEN>
{"number": "120363XXXXXXXX@g.us", "text": "legenda + link do Instagram"}

POST /message/sendMedia/samuel
apikey: <INSTANCE_TOKEN>
{
  "number": "120363XXXXXXXX@g.us",
  "mediatype": "video",
  "mimetype": "video/mp4",
  "media": "https://.../video.mp4",   // URL pública OU base64
  "caption": "legenda + link do Instagram",
  "fileName": "reel.mp4"
}
```

Atenção: o `media` precisa ser uma URL pública que a Evolution consiga
baixar, ou o conteúdo em base64. Vídeo de terceiro do Instagram sem
arquivo MP4 continua caindo no limite conhecido: sem arquivo, só texto +
link (e capa, se houver URL de imagem).

### Grupos e contatos

```http
GET /group/fetchAllGroups/samuel?getParticipants=false
apikey: <INSTANCE_TOKEN>
→ [{ "id": "120363XXXXXXXX@g.us", "subject": "Nome do grupo", ... }]

GET /group/findGroupInfos/samuel?groupJid=120363XXXXXXXX@g.us
GET /group/participants/samuel
apikey: <INSTANCE_TOKEN>
{"groupJid": "120363XXXXXXXX@g.us"}
→ participantes do grupo

GET /chat/findContacts/samuel
apikey: <INSTANCE_TOKEN>
→ contatos do WhatsApp conectado
```

## Mapeamento wa-service → Evolution

| Função no painel hoje | wa-service | Evolution |
| --- | --- | --- |
| Status da conexão | `GET /status` | `GET /instance/connectionState/{inst}` (`state: "open"`) |
| Gerar código | `POST /pairing {phone}` | `GET /instance/connect/{inst}?number=5588994093255` |
| Gerar QR | `GET /qr` | `GET /instance/connect/{inst}` (campo `base64`) |
| Confirmar conexão | `POST /verify` | `GET /instance/connectionState/{inst}` até `open` |
| Enviar no grupo | `POST /send` | `POST /message/sendMedia/{inst}` / `sendText` |
| Listar grupos | (não havia) | `GET /group/fetchAllGroups/{inst}` |
| Sincronizar contatos | `POST /contacts/sync` | `GET /group/fetchAllGroups` + `GET /group/participants` + `GET /chat/findContacts` |
| Desconectar | `POST /disconnect` | `POST /instance/logout/{inst}` |

## Cliente de referência (TypeScript — copiar para `lib/evolution.ts` quando for ligar)

```ts
// lib/evolution.ts — referência, NÃO ligado ao painel ainda.
const EVO_URL = process.env.EVOLUTION_API_URL!;
const EVO_KEY = process.env.EVOLUTION_API_KEY!; // AUTHENTICATION_API_KEY
const EVO_INSTANCE = process.env.EVOLUTION_INSTANCE || 'samuel';

async function evo(path: string, init: RequestInit = {}) {
  const res = await fetch(`${EVO_URL}${path}`, {
    ...init,
    headers: { apikey: EVO_KEY, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || `Evolution ${res.status}`);
  return data;
}

export const evolution = {
  status: () => evo(`/instance/connectionState/${EVO_INSTANCE}`),
  // { instance: { state: 'open' } } = conectado
  qr: () => evo(`/instance/connect/${EVO_INSTANCE}`),
  // { base64 } — data URL PNG do QR
  pairingCode: (number = '5588994093255') =>
    evo(`/instance/connect/${EVO_INSTANCE}?number=${number}`),
  groups: () => evo(`/group/fetchAllGroups/${EVO_INSTANCE}?getParticipants=false`),
  sendVideoToGroup: (groupJid: string, mediaUrl: string, caption: string) =>
    evo(`/message/sendMedia/${EVO_INSTANCE}`, {
      method: 'POST',
      body: JSON.stringify({
        number: groupJid, mediatype: 'video', mimetype: 'video/mp4',
        media: mediaUrl, caption, fileName: 'reel.mp4',
      }),
    }),
  sendTextToGroup: (groupJid: string, text: string) =>
    evo(`/message/sendText/${EVO_INSTANCE}`, {
      method: 'POST',
      body: JSON.stringify({ number: groupJid, text }),
    }),
  logout: () => evo(`/instance/logout/${EVO_INSTANCE}`, { method: 'POST', body: '{}' }),
};
```

## Variáveis novas na Vercel (só quando for ligar)

| Variável | Valor |
| --- | --- |
| `EVOLUTION_API_URL` | URL pública da Evolution na Railway |
| `EVOLUTION_API_KEY` | `AUTHENTICATION_API_KEY` da Evolution (sensitive) |
| `EVOLUTION_INSTANCE` | `samuel` |

Manter `WA_SERVICE_URL`/`WA_SERVICE_TOKEN` até a Evolution estar
conectada e o primeiro envio em grupo confirmado — ela é o fallback.
