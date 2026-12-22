// Módulo de dublagem automática inglês → português Brasil.
//
// Pipeline (cada personagem com a PRÓPRIA voz — separação de falantes,
// nunca uma voz só narrando tudo):
//   1. Extrai o áudio do vídeo (ffmpeg).
//   2. Transcreve COM separação de falantes (diarização):
//      - ElevenLabs Scribe (ELEVENLABS_API_KEY), ou
//      - OpenAI gpt-4o-transcribe-diarize (OPENAI_API_KEY).
//   3. Traduz cada trecho para pt-BR (OpenAI chat, OPENAI_API_KEY),
//      mantendo o mesmo número de trechos e o falante de cada um.
//   4. Sintetiza a fala dublada com uma voz DISTINTA por falante:
//      - ElevenLabs TTS (vozes em DUB_VOICES_ELEVENLABS, ids separados
//        por vírgula, na ordem falante 1, 2, 3…), ou
//      - OpenAI TTS (vozes em DUB_VOICES_OPENAI; padrão alloy, nova,
//        onyx, shimmer, echo, fable).
//   5. Monta a trilha dublada sincronizada: cada fala entra no instante
//      original (adelay), acelerada no máximo 1.35x se passar do trecho,
//      sobre silêncio do tamanho do vídeo (ffmpeg amix).
//   6. Troca o áudio do vídeo mantendo a imagem intacta (-c:v copy).
//
// Sem as chaves configuradas, dublarVideo() lança DublagemConfigError
// listando exatamente o que falta — nada é chamado nem cobrado.
// Veja DUBLAGEM.md para custos e como ativar.
//
// ffmpeg: FFMPEG_PATH (override) ou o binário empacotado do pacote
// ffmpeg-static (o runtime Node da Vercel não traz ffmpeg; o binário
// entra na função via outputFileTracingIncludes no next.config.js).
// Sem nenhum dos dois, cai para `ffmpeg` no PATH (dev local).
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

export class DublagemConfigError extends Error {
  readonly missing: string[];
  constructor(missing: string[]) {
    super(
      'Dublagem não configurada. Falta definir na Vercel (Environment Variables): ' +
        missing.join('; ') +
        '. Veja DUBLAGEM.md.',
    );
    this.name = 'DublagemConfigError';
    this.missing = missing;
  }
}

export interface TrechoFala {
  /** Identificador do falante vindo da diarização (ex.: "speaker_0"). */
  speaker: string;
  startSec: number;
  endSec: number;
  /** Texto original (inglês). */
  text: string;
  /** Texto traduzido pt-BR (preenchido na etapa 3). */
  textPt?: string;
  /** Voz atribuída a este falante (preenchida na etapa 4). */
  voice?: string;
}

export interface DublagemConfig {
  elevenLabsKey: string | null;
  openAiKey: string | null;
  /** 'elevenlabs' | 'openai' — quem transcreve com diarização. */
  transcriber: 'elevenlabs' | 'openai' | null;
  /** 'elevenlabs' | 'openai' — quem sintetiza as vozes. */
  tts: 'elevenlabs' | 'openai' | null;
  elevenLabsVoices: string[];
  openAiVoices: string[];
  ffmpegPath: string;
}

const OPENAI_VOICES_PADRAO = ['alloy', 'nova', 'onyx', 'shimmer', 'echo', 'fable'];

function resolverFfmpeg(): string {
  const override = process.env.FFMPEG_PATH?.trim();
  if (override) return override;
  try {
    // ffmpeg-static exporta o caminho absoluto do binário empacotado.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const caminho = require('ffmpeg-static') as string | null;
    if (caminho) return caminho;
  } catch {
    // pacote ausente (ex.: ambiente sem node_modules completo)
  }
  return 'ffmpeg';
}

function listaEnv(nome: string): string[] {
  return (process.env[nome] ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

export function dublagemConfig(): DublagemConfig {
  const elevenLabsKey = process.env.ELEVENLABS_API_KEY?.trim() || null;
  const openAiKey = process.env.OPENAI_API_KEY?.trim() || null;
  const elevenLabsVoices = listaEnv('DUB_VOICES_ELEVENLABS');
  const openAiVoices = listaEnv('DUB_VOICES_OPENAI');
  return {
    elevenLabsKey,
    openAiKey,
    transcriber: elevenLabsKey ? 'elevenlabs' : openAiKey ? 'openai' : null,
    // ElevenLabs TTS só entra se houver vozes configuradas (ids são da
    // conta do dono; não chutamos ids). Senão, OpenAI TTS com vozes padrão.
    tts:
      elevenLabsKey && elevenLabsVoices.length > 0
        ? 'elevenlabs'
        : openAiKey
          ? 'openai'
          : null,
    elevenLabsVoices,
    openAiVoices: openAiVoices.length > 0 ? openAiVoices : OPENAI_VOICES_PADRAO,
    ffmpegPath: resolverFfmpeg(),
  };
}

/** O que falta para a dublagem rodar (vazio = pronta). */
export function dublagemMissing(cfg: DublagemConfig = dublagemConfig()): string[] {
  const missing: string[] = [];
  if (!cfg.transcriber) {
    missing.push('ELEVENLABS_API_KEY ou OPENAI_API_KEY (transcrição com separação de falantes)');
  }
  if (!cfg.openAiKey) {
    missing.push('OPENAI_API_KEY (tradução dos trechos para pt-BR)');
  }
  if (!cfg.tts) {
    missing.push(
      'ELEVENLABS_API_KEY + DUB_VOICES_ELEVENLABS (ids de voz, um por personagem) ou OPENAI_API_KEY (vozes padrão)',
    );
  }
  return missing;
}

export function dublagemPronta(): boolean {
  return dublagemMissing().length === 0;
}

// ---------------------------------------------------------------- ffmpeg

function runFfmpeg(cfg: DublagemConfig, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cfg.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += String(d);
    });
    proc.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') {
        reject(
          new Error(
            `ffmpeg não encontrado ("${cfg.ffmpegPath}"). Defina FFMPEG_PATH para um binário ` +
              'estático ou rode a dublagem num ambiente com ffmpeg. Veja DUBLAGEM.md.',
          ),
        );
      } else {
        reject(e);
      }
    });
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg falhou (código ${code}): ${stderr.slice(0, 500)}`));
    });
  });
}

/** Duração em segundos via `ffmpeg -i` (parse do stderr; sem ffprobe). */
function duracaoSegundos(cfg: DublagemConfig, arquivo: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cfg.ffmpegPath, ['-hide_banner', '-i', arquivo]);
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += String(d);
    });
    proc.on('error', reject);
    proc.on('close', () => {
      const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (!m) {
        reject(new Error('Não consegui ler a duração do arquivo com ffmpeg.'));
        return;
      }
      resolve(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
    });
  });
}

// ------------------------------------------------- transcrição + diarização

async function transcreverElevenLabs(
  cfg: DublagemConfig,
  audio: Buffer,
): Promise<TrechoFala[]> {
  const form = new FormData();
  form.append('model_id', process.env.DUB_SCRIBE_MODEL?.trim() || 'scribe_v2');
  form.append('diarize', 'true');
  form.append('timestamps_granularity', 'word');
  form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/mpeg' }), 'audio.mp3');
  const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
    method: 'POST',
    headers: { 'xi-api-key': cfg.elevenLabsKey as string },
    body: form,
  });
  if (!res.ok) {
    throw new Error(`ElevenLabs Scribe falhou (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    words?: Array<{ text: string; start: number; end: number; speaker_id?: string; type?: string }>;
  };
  return agruparPalavras(
    (data.words ?? [])
      .filter((w) => w.type !== 'spacing' && w.text.trim())
      .map((w) => ({
        text: w.text,
        startSec: w.start,
        endSec: w.end,
        speaker: w.speaker_id ?? 'speaker_0',
      })),
  );
}

async function transcreverOpenAi(cfg: DublagemConfig, audio: Buffer): Promise<TrechoFala[]> {
  const form = new FormData();
  form.append('model', process.env.DUB_TRANSCRIBE_MODEL?.trim() || 'gpt-4o-transcribe-diarize');
  form.append('response_format', 'diarized_json');
  form.append('chunking_strategy', 'auto');
  form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/mpeg' }), 'audio.mp3');
  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.openAiKey}` },
    body: form,
  });
  if (!res.ok) {
    throw new Error(`OpenAI transcrição falhou (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    segments?: Array<{ speaker?: string; start: number; end: number; text: string }>;
  };
  return (data.segments ?? [])
    .filter((s) => s.text.trim())
    .map((s) => ({
      speaker: s.speaker ?? 'speaker_0',
      startSec: s.start,
      endSec: s.end,
      text: s.text.trim(),
    }));
}

/** Junta palavras consecutivas do mesmo falante em trechos (pausa > 0,8s quebra). */
function agruparPalavras(
  palavras: Array<{ text: string; startSec: number; endSec: number; speaker: string }>,
): TrechoFala[] {
  const trechos: TrechoFala[] = [];
  for (const p of palavras) {
    const ultimo = trechos[trechos.length - 1];
    if (ultimo && ultimo.speaker === p.speaker && p.startSec - ultimo.endSec <= 0.8) {
      ultimo.text += ` ${p.text}`;
      ultimo.endSec = p.endSec;
    } else {
      trechos.push({ speaker: p.speaker, startSec: p.startSec, endSec: p.endSec, text: p.text });
    }
  }
  return trechos.map((t) => ({ ...t, text: t.text.replace(/\s+([,.!?;:])/g, '$1').trim() }));
}

// ---------------------------------------------------------------- tradução

async function traduzirTrechos(cfg: DublagemConfig, trechos: TrechoFala[]): Promise<void> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${cfg.openAiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: process.env.DUB_TRANSLATE_MODEL?.trim() || 'gpt-4o-mini',
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'Você traduz falas de vídeo do inglês para português brasileiro natural, ' +
            'como dublagem: frases curtas, do tamanho aproximado do original, mantendo ' +
            'gíria e tom de cada personagem. Responda só JSON: {"traducoes": ["...", ...]} ' +
            'com exatamente uma tradução por trecho, na mesma ordem.',
        },
        {
          role: 'user',
          content: JSON.stringify(trechos.map((t) => ({ falante: t.speaker, texto: t.text }))),
        },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`OpenAI tradução falhou (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const parsed = JSON.parse(data.choices?.[0]?.message?.content ?? '{}') as {
    traducoes?: string[];
  };
  if (!Array.isArray(parsed.traducoes) || parsed.traducoes.length !== trechos.length) {
    throw new Error('Tradução devolveu número de trechos diferente do original; dublagem abortada.');
  }
  trechos.forEach((t, i) => {
    t.textPt = String(parsed.traducoes?.[i] ?? '').trim();
  });
}

// --------------------------------------------------------------------- TTS

/** Voz de cada falante: ordem de primeira aparição, uma voz por personagem. */
export function atribuirVozes(cfg: DublagemConfig, trechos: TrechoFala[]): Map<string, string> {
  const vozes = cfg.tts === 'elevenlabs' ? cfg.elevenLabsVoices : cfg.openAiVoices;
  const mapa = new Map<string, string>();
  for (const t of trechos) {
    if (!mapa.has(t.speaker)) {
      // Se houver mais personagens que vozes, reutiliza ciclando — o
      // ideal é configurar vozes suficientes em DUB_VOICES_*.
      mapa.set(t.speaker, vozes[mapa.size % vozes.length]);
    }
    t.voice = mapa.get(t.speaker);
  }
  return mapa;
}

async function sintetizar(cfg: DublagemConfig, texto: string, voz: string): Promise<Buffer> {
  if (cfg.tts === 'elevenlabs') {
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voz)}?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: { 'xi-api-key': cfg.elevenLabsKey as string, 'content-type': 'application/json' },
        body: JSON.stringify({
          text: texto,
          model_id: process.env.DUB_TTS_MODEL?.trim() || 'eleven_multilingual_v2',
        }),
      },
    );
    if (!res.ok) {
      throw new Error(`ElevenLabs TTS falhou (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.openAiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: process.env.DUB_TTS_MODEL?.trim() || 'gpt-4o-mini-tts',
      voice: voz,
      input: texto,
      response_format: 'mp3',
    }),
  });
  if (!res.ok) {
    throw new Error(`OpenAI TTS falhou (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

// ---------------------------------------------------------------- pipeline

export interface ResultadoDublagem {
  /** MP4 final com áudio dublado. */
  video: Buffer;
  trechos: TrechoFala[];
  /** falante → voz usada. */
  vozes: Record<string, string>;
  duracaoSec: number;
  transcriber: string;
  tts: string;
}

/**
 * Dubla um vídeo (Buffer MP4/MOV) de inglês para pt-BR, voz por personagem.
 * Lança DublagemConfigError se faltar chave — sem chamar API nenhuma.
 */
export async function dublarVideo(videoOriginal: Buffer): Promise<ResultadoDublagem> {
  const cfg = dublagemConfig();
  const missing = dublagemMissing(cfg);
  if (missing.length > 0) throw new DublagemConfigError(missing);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dublagem-'));
  try {
    const entrada = path.join(dir, 'original.mp4');
    const audioOriginal = path.join(dir, 'audio.mp3');
    await fs.writeFile(entrada, videoOriginal);
    const duracaoSec = await duracaoSegundos(cfg, entrada);
    await runFfmpeg(cfg, ['-i', entrada, '-vn', '-ac', '1', '-ar', '16000', audioOriginal]);
    const audio = await fs.readFile(audioOriginal);

    const trechos =
      cfg.transcriber === 'elevenlabs'
        ? await transcreverElevenLabs(cfg, audio)
        : await transcreverOpenAi(cfg, audio);
    if (trechos.length === 0) {
      throw new Error('Nenhuma fala detectada no vídeo; nada para dublar.');
    }

    await traduzirTrechos(cfg, trechos);
    const vozes = atribuirVozes(cfg, trechos);

    // Uma fala dublada por trecho, já posicionada no instante original.
    const arquivosFala: string[] = [];
    for (let i = 0; i < trechos.length; i++) {
      const t = trechos[i];
      const mp3 = await sintetizar(cfg, t.textPt as string, t.voice as string);
      const arquivo = path.join(dir, `fala-${i}.mp3`);
      await fs.writeFile(arquivo, mp3);
      arquivosFala.push(arquivo);
    }

    // Trilha dublada: silêncio do tamanho do vídeo + cada fala com
    // adelay no seu instante; atempo (máx. 1.35x) se a fala dublada
    // passar da janela original, para não atropelar o próximo personagem.
    const trilha = path.join(dir, 'trilha-dublada.m4a');
    const inputs: string[] = ['-f', 'lavfi', '-t', String(duracaoSec), '-i', 'anullsrc=r=44100:cl=stereo'];
    for (const arquivo of arquivosFala) inputs.push('-i', arquivo);
    const filtros: string[] = [];
    const rotulos = ['[0:a]'];
    for (let i = 0; i < trechos.length; i++) {
      const t = trechos[i];
      const janela = Math.max(t.endSec - t.startSec, 0.1);
      const durFala = await duracaoSegundos(cfg, arquivosFala[i]);
      const tempo = Math.min(Math.max(durFala / janela, 1), 1.35);
      const atrasoMs = Math.round(t.startSec * 1000);
      filtros.push(
        `[${i + 1}:a]aresample=44100,atempo=${tempo.toFixed(3)},adelay=${atrasoMs}|${atrasoMs}[f${i}]`,
      );
      rotulos.push(`[f${i}]`);
    }
    filtros.push(
      `${rotulos.join('')}amix=inputs=${rotulos.length}:duration=first:normalize=0,` +
        `alimiter=limit=0.95[aout]`,
    );
    await runFfmpeg(cfg, [
      ...inputs,
      '-filter_complex', filtros.join(';'),
      '-map', '[aout]',
      '-t', String(duracaoSec),
      '-c:a', 'aac', '-b:a', '128k',
      trilha,
    ]);

    // Troca o áudio mantendo a imagem intacta.
    const saida = path.join(dir, 'dublado.mp4');
    await runFfmpeg(cfg, [
      '-i', entrada,
      '-i', trilha,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest',
      '-movflags', '+faststart',
      saida,
    ]);

    return {
      video: await fs.readFile(saida),
      trechos,
      vozes: Object.fromEntries(vozes),
      duracaoSec,
      transcriber: cfg.transcriber as string,
      tts: cfg.tts as string,
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
