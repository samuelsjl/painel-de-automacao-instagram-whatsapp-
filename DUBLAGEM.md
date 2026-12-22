# Dublagem automática inglês → português Brasil

Sistema pronto para plugar: pega um vídeo já baixado na biblioteca,
dubla com **voz própria para cada personagem** (separação de falantes —
não é uma voz só narrando tudo) e salva a versão dublada. A publicação
no Instagram/TikTok novos está preparada como stub documentado
(`lib/publicacao.ts`) e só entra quando as contas existirem.

## Como funciona

```
vídeo da biblioteca (db.videos, videoUrl no Blob)
  → ffmpeg extrai o áudio
  → transcrição COM separação de falantes (quem fala, quando)
  → tradução de cada trecho para pt-BR (mesma ordem, mesmo falante)
  → TTS com uma voz DISTINTA por personagem
  → trilha dublada sincronizada (cada fala no instante original,
    aceleração máx. 1.35x se a fala passar da janela)
  → ffmpeg troca o áudio, imagem intacta (-c:v copy)
  → MP4 dublado salvo no Blob (dublados/…), status no registro
```

Arquivos:

- `lib/dublagem.ts` — pipeline completo (transcrição/diarização,
  tradução, vozes por falante, montagem e troca de áudio).
- `app/api/dublar/route.ts` — `POST { videoId, publicar? }` dubla um
  vídeo da biblioteca; `GET` mostra o que falta configurar (sem expor
  valores). Protegida pela chave de acesso do painel (middleware).
- `lib/publicacao.ts` — stub de publicação Instagram/TikTok.
- `lib/db.ts` — campos novos opcionais em `Video`: `dubStatus`
  (`pendente|dublando|dublado|erro`), `dubbedVideoUrl`, `dubbedAt`,
  `dubError`, `dubInfo` (personagens, vozes, trechos),
  `publishedInstagramAt`, `publishedTiktokAt`. Registros antigos sem
  os campos contam como pendentes; nada do existente muda.

Sem as chaves configuradas, a rota responde **501 listando exatamente
o que falta** e nenhuma API externa é chamada (nada é cobrado).

## Sessão de dublagem no painel (`/dublagem`)

Botão **🎙 Dublagem automática** no painel abre a sessão própria em
`/dublagem` (menu lateral; o painel original fica intacto e o link
antigo `/?aba=dublagem` redireciona para lá):

- **Visão geral** — status (chave OpenAI ligada, sem valor), destino
  `@historiasdabiblia46` (só Instagram; Samuel decidiu não criar
  TikTok nem Facebook por enquanto), contadores e o ciclo em 4 passos.
- **Perfis monitorados** — lista própria da dublagem (`db.dubProfiles`,
  separada dos perfis do WhatsApp), com adicionar/pausar/remover.
  Padrão: @holyvlogsz, @apostolos_cantam (já posta em português),
  @yapayzekatasarliyor, @godbackedguy.
- **Vídeos** — biblioteca com status, filtro/busca, botão Dublar e
  player do dublado.
- **Fila de postagem** — dublados aguardando, ritmo de 1/dia
  (configurável), marcar como postado com o link do reel e lista de
  já postados. Postagem automática continua stub ("em preparação").
- **Configurações** — interruptores baixar/dublar/postar automático
  (preferências salvas em `settings.dubAuto*`; baixar/dublar automáticos
  dos perfis de dublagem ainda não entram na verificação periódica),
  ritmo por dia e @ de destino.

API da sessão: `app/api/dublagem/route.ts` (GET estado; POST ações
add/remove/toggle-profile, settings, mark/unmark-posted).

## Chaves que o Samuel precisa providenciar

Definir na Vercel → projeto → Settings → Environment Variables.
**Nunca** colar chave no chat nem commitar no GitHub.

| Variável | Para quê | Obrigatória? |
|---|---|---|
| `OPENAI_API_KEY` | Tradução pt-BR + (opção) transcrição com diarização e vozes TTS padrão | Sim (tradução) |
| `ELEVENLABS_API_KEY` | Transcrição Scribe com diarização e/ou vozes ElevenLabs | Opcional (melhor qualidade) |
| `DUB_VOICES_ELEVENLABS` | Ids de voz ElevenLabs separados por vírgula, um por personagem, na ordem de aparição | Só se usar vozes ElevenLabs |
| `DUB_VOICES_OPENAI` | Vozes OpenAI por personagem (padrão: `alloy,nova,onyx,shimmer,echo,fable`) | Opcional |
| `FFMPEG_PATH` | Override do caminho do ffmpeg (padrão: binário do `ffmpeg-static`) | Não |
| `DUB_SCRIBE_MODEL` / `DUB_TRANSCRIBE_MODEL` / `DUB_TRANSLATE_MODEL` / `DUB_TTS_MODEL` | Trocar modelos sem mexer no código | Opcional |

Combinações que funcionam:

1. **Só OpenAI** (`OPENAI_API_KEY`): transcrição diarizada
   `gpt-4o-transcribe-diarize` + tradução `gpt-4o-mini` + vozes
   `gpt-4o-mini-tts` distintas por personagem. Mais simples/barato.
2. **ElevenLabs + OpenAI**: Scribe diariza, OpenAI traduz, ElevenLabs
   sintetiza com as vozes escolhidas em `DUB_VOICES_ELEVENLABS`
   (escolher vozes pt-BR no painel da ElevenLabs e copiar os ids).
   Melhor qualidade de voz.

### ffmpeg na Vercel (resolvido)

O runtime Node da Vercel **não traz ffmpeg**, então o projeto inclui o
pacote `ffmpeg-static`: `lib/dublagem.ts` usa o binário empacotado por
padrão e o `next.config.js` o inclui no pacote da função
`/api/dublar` (`outputFileTracingIncludes`). `FFMPEG_PATH` continua
existindo como override opcional. Localmente (dev) também funciona sem
configurar nada.

Outro limite: a rota pede `maxDuration = 300s` (teto do plano Pro da
Vercel). No Hobby o teto é menor e vídeo longo pode estourar o tempo;
reels curtos (até ~1 min) tendem a caber.

## Custo estimado por minuto de vídeo

Valores de API pesquisados em 2026-12-21 (fontes de terceiros que
reproduzem as páginas oficiais de preço; **confirmar no site oficial
antes de assinar/recarregar** — preço muda):

| Opção | Custo/min | Observação |
|---|---|---|
| **Pipeline montado (este módulo, só OpenAI)** | ~US$ 0,02–0,05 | Transcrição diarizada + tradução (centavos) + TTS por caractere. Estimativa; depende de quanto o vídeo fala |
| **Pipeline montado (ElevenLabs Scribe + TTS)** | ~US$ 0,05–0,10 | Scribe US$ 0,20/hora de áudio; TTS US$ 0,04–0,08 por 1.000 caracteres (~1 min de fala) |
| ElevenLabs Dubbing v1 (pronto, sem montar) | US$ 0,33 c/ marca d'água · US$ 0,50 sem | Mantém a voz original do personagem; sem sincronia labial |
| ElevenLabs Dubbing v2/v2.5 | US$ 2,20 | Qualidade máxima de voz/emoção |
| HeyGen Video Translate API (só áudio) | US$ 0,57 | Tradução + voz clonada, sem boca |
| HeyGen Speed (com sincronia labial) | US$ 0,81 | Boca acompanha a fala dublada |
| HeyGen Precision (sincronia labial) | US$ 1,50 | Melhor boca, vários personagens/ângulos |

Leitura prática: um reel de 30s custa centavos no pipeline montado,
~US$ 0,25 no ElevenLabs Dubbing v1 sem marca e ~US$ 0,40–0,75 no
HeyGen com boca. O pipeline montado é o caminho barato para volume;
HeyGen só compensa se a sincronia labial virar requisito. Este módulo
não implementa ElevenLabs Dubbing/HeyGen (são APIs separadas, de
chamada única) — se o Samuel escolher um deles, é uma troca contida
dentro de `lib/dublagem.ts`, mantendo rota e banco iguais.

## Próximos passos para ativar de verdade

1. Samuel criar as contas novas de Instagram e TikTok (mesmo @) e
   escolher os perfis gringos que serão monitorados/dublados.
2. Criar a(s) chave(s) de API (OpenAI e/ou ElevenLabs), colocar saldo
   pequeno de teste e cadastrar as variáveis na Vercel (tabela acima).
3. ~~Resolver o ffmpeg na Vercel~~ — feito com `ffmpeg-static`
   empacotado (ver acima).
4. Testar com 1 vídeo real de dois personagens:
   `POST /api/dublar { "videoId": <id> }` e ouvir o resultado
   (vozes distintas, sincronia, tradução). Ajustar vozes/modelos.
5. Ligar a publicação: Instagram Business/Creator + app Meta
   (`INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_USER_ID`) e TikTok for
   Developers (`TIKTOK_ACCESS_TOKEN`), implementando os TODOs de
   `lib/publicacao.ts` conforme o cabeçalho do arquivo.
6. Só então automatizar: no `app/api/check/route.ts`, depois do
   download de vídeo novo de perfil ativado, chamar a dublagem e a
   publicação no lugar do envio aos grupos de WhatsApp (decidir se o
   WhatsApp continua em paralelo ou sai).
