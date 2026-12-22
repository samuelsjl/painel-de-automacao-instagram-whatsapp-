// Saída dos vídeos dublados para Instagram/TikTok — STUB documentado.
//
// As contas novas (Instagram + TikTok que vão receber os vídeos
// dublados) ainda serão criadas pelo Samuel. Até lá, estas funções NÃO
// postam nada: devolvem { ok: false, pendente: true } com o motivo, e
// nenhum campo de publicação é marcado no banco.
//
// Para ativar de verdade (ver DUBLAGEM.md, "Próximos passos"):
// - Instagram: conta Business/Creator ligada a uma Página do Facebook,
//   app no Meta for Developers com instagram_content_publish, token de
//   longa duração em INSTAGRAM_ACCESS_TOKEN + INSTAGRAM_USER_ID.
//   Publicação de Reels via Graph API: POST /{ig-user-id}/media
//   (media_type=REELS, video_url público = dubbedVideoUrl do Blob,
//   caption), aguardar status FINISHED em /{container-id}?fields=status_code
//   e POST /{ig-user-id}/media_publish.
// - TikTok: app aprovado no TikTok for Developers com escopo
//   video.publish (Content Posting API), token em TIKTOK_ACCESS_TOKEN.
//   POST /v2/post/publish/video/init/ (FILE_UPLOAD ou PULL_FROM_URL —
//   PULL_FROM_URL exige domínio verificado; o Blob da Vercel serve
//   depois da verificação de propriedade do domínio).
// Enquanto as variáveis não existirem, o stub continua pendente.
import type { Video } from './db';

export interface ResultadoPublicacao {
  ok: boolean;
  pendente: boolean;
  destino: 'instagram' | 'tiktok';
  motivo: string;
}

function legendaDublado(video: Video): string {
  // Legenda do post dublado: texto original sem o link do post gringo.
  // Ajustar quando as contas existirem (hashtags, crédito etc.).
  return video.caption?.trim() || '';
}

export async function publicarDubladoInstagram(video: Video): Promise<ResultadoPublicacao> {
  void legendaDublado(video);
  if (!video.dubbedVideoUrl) {
    return {
      ok: false,
      pendente: true,
      destino: 'instagram',
      motivo: 'Vídeo ainda não foi dublado (sem dubbedVideoUrl).',
    };
  }
  if (!process.env.INSTAGRAM_ACCESS_TOKEN || !process.env.INSTAGRAM_USER_ID) {
    return {
      ok: false,
      pendente: true,
      destino: 'instagram',
      motivo:
        'Conta nova de Instagram ainda não conectada: faltam INSTAGRAM_ACCESS_TOKEN e ' +
        'INSTAGRAM_USER_ID (conta Business/Creator + app Meta com instagram_content_publish).',
    };
  }
  // TODO(ativação): implementar Graph API conforme o cabeçalho deste arquivo.
  return {
    ok: false,
    pendente: true,
    destino: 'instagram',
    motivo: 'Publicação no Instagram ainda não implementada (stub). Ver lib/publicacao.ts.',
  };
}

export async function publicarDubladoTiktok(video: Video): Promise<ResultadoPublicacao> {
  void legendaDublado(video);
  if (!video.dubbedVideoUrl) {
    return {
      ok: false,
      pendente: true,
      destino: 'tiktok',
      motivo: 'Vídeo ainda não foi dublado (sem dubbedVideoUrl).',
    };
  }
  if (!process.env.TIKTOK_ACCESS_TOKEN) {
    return {
      ok: false,
      pendente: true,
      destino: 'tiktok',
      motivo:
        'Conta nova de TikTok ainda não conectada: falta TIKTOK_ACCESS_TOKEN ' +
        '(app aprovado no TikTok for Developers, escopo video.publish).',
    };
  }
  // TODO(ativação): implementar Content Posting API conforme o cabeçalho.
  return {
    ok: false,
    pendente: true,
    destino: 'tiktok',
    motivo: 'Publicação no TikTok ainda não implementada (stub). Ver lib/publicacao.ts.',
  };
}
