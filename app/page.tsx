'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatWhatsappNumber } from '@/lib/phone';

type Dash = {
  activity: { id: number; kind: string; message: string; createdAt: string }[];
  counts: { contacts: number; groups: number; groupsEnabled: number; pending: number; posted: number; profiles: number; profilesEnabled: number; scheduled: number; videos: number };
  contacts: { id: number; name: string; phone: string; source: 'grupo' | 'manual'; groupName: string | null; createdAt: string }[];
  groups: { id: number; name: string; enabled: boolean; captureFrom?: boolean }[];
  profiles: { id: number; username: string; enabled: boolean; includeReels: boolean; includeStories: boolean; includeVideoPosts: boolean }[];
  settings: {
    automationEnabled: boolean; autoDownloadNew?: boolean; autoPostNew?: boolean; postLink?: string;
    captionMode?: 'original' | 'minha' | 'automatica'; customCaption?: string; checkIntervalMinutes: number; instagramConnected: boolean;
    instagramUsername: string | null; lastCheckAt: string | null;
    whatsappPairingMethod: 'qr' | 'phone'; whatsappPhone: string | null;
    whatsappPhoneCode: string | null; whatsappPhoneCodeAt: string | null; whatsappPhoneCodeExpiresAt: string | null;
    whatsappQrAt: string | null; whatsappQrUrl: string | null; whatsappStatus: string;
  };
  setup: { automationOn: boolean; completed: number; hasGroup: boolean; hasProfile: boolean; instagramConnected: boolean; total: number; whatsappConnected: boolean };
  videos: { id: number; instagramPostId: string; sourceUsername: string; postUrl: string; caption: string; status: string; mediaType: string; videoUrl: string | null; thumbnailUrl: string | null; profilePictureUrl: string | null; likes: number | null; comments: number | null; postCreatedAt: string | null; dubStatus?: string; dubbedVideoUrl?: string | null; dubbedAt?: string | null; dubError?: string | null; dubInfo?: { speakers: number; segments: number } | null }[];
  scheduledPosts: { id: number; videoId: number; groupIds: number[]; scheduledAt: string; status: string }[];
};


// Prévia do conteúdo com player próprio (sem embed do Instagram, que
// aparecia quebrado nos cards): se o arquivo já foi baixado (videoUrl),
// o <video> roda sozinho, mudo, em loop, só enquanto o card está
// visível na tela (IntersectionObserver — a biblioteca tem dezenas de
// itens e tocar todos de uma vez travaria a página). O botão de som no
// card ativa/desativa o áudio só daquele vídeo. Sem videoUrl, mostra a
// capa (thumbnailUrl) ou um placeholder simples.
function isReelPost(postUrl: string): boolean {
  return /\/(?:reel|reels)\//.test(postUrl);
}

type VideoItem = Dash['videos'][number];

function MediaPreview({
  v,
  muted,
  onToggleSound,
  registerVideo,
}: {
  v: VideoItem;
  muted: boolean;
  onToggleSound: () => void;
  registerVideo: (id: number, el: HTMLVideoElement | null) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Toca só quando o card está visível; pausa ao sair da tela.
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !v.videoUrl) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            el.play().catch(() => { /* autoplay pode ser recusado; o poster fica */ });
          } else {
            el.pause();
          }
        }
      },
      { threshold: 0.35 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [v.videoUrl]);

  // React não aplica a prop `muted` de forma confiável depois do
  // primeiro render; força a propriedade no elemento.
  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted]);

  if (v.videoUrl && (v.mediaType === 'video' || !v.mediaType)) {
    return (
      <>
        <video
          ref={(el) => { videoRef.current = el; registerVideo(v.id, el); }}
          className="native"
          src={v.videoUrl}
          poster={v.thumbnailUrl ?? undefined}
          autoPlay
          muted={muted}
          loop
          playsInline
          preload="metadata"
          onClick={onToggleSound}
        />
        <button
          type="button"
          className="soundbtn"
          onClick={onToggleSound}
          aria-label={muted ? 'Ativar som deste vídeo' : 'Desativar som deste vídeo'}
          title={muted ? 'Ativar som' : 'Desativar som'}
        >
          {muted ? '🔇' : '🔊'}
        </button>
      </>
    );
  }
  if (v.thumbnailUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="cover" src={v.thumbnailUrl} alt={`Capa do conteúdo de @${v.sourceUsername}`} loading="lazy" />;
  }
  return (
    <div className="media-placeholder">
      <span style={{ fontSize: 28 }}>{{ image: '🖼', text: '💬', audio: '🎙', document: '📄', sticker: '🏷' }[v.mediaType] ?? '▶'}</span>
      <b>{v.postUrl ? `@${v.sourceUsername}` : v.sourceUsername}</b>
      <span>{isReelPost(v.postUrl) ? 'Reel' : { image: 'Foto', text: 'Texto capturado', audio: 'Áudio capturado', document: 'Documento capturado', sticker: 'Figurinha capturada' }[v.mediaType] ?? 'Vídeo aguardando download'}</span>
      {v.postUrl ? <a href={v.postUrl} target="_blank" rel="noreferrer">Ver no Instagram ↗</a> : null}
    </div>
  );
}

const CSS = `
.wrap{max-width:1020px;margin:0 auto;padding:20px 16px 64px}
.hero{border-radius:28px;padding:28px 24px;background:linear-gradient(120deg,#25D366,#128C7E 35%,#833AB4 65%,#E1306C 85%,#F77737);background-size:200% 200%;animation:hero 9s ease infinite;box-shadow:0 24px 60px rgba(0,0,0,.45);perspective:900px}
@keyframes hero{0%,100%{background-position:0% 50%}50%{background-position:100% 50%}}
.hero h1{margin:0;font-size:28px;line-height:1.15}
.hero p{margin:8px 0 0;opacity:.95}
.tabs{display:flex;gap:8px;margin:18px 0;flex-wrap:wrap}
.tab{border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.08);color:#fff;border-radius:999px;padding:10px 18px;font-weight:700}
.tab.on{background:linear-gradient(120deg,#25D366,#128C7E);border-color:transparent}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;margin:16px 0}
.card3d{background:linear-gradient(160deg,rgba(255,255,255,.14),rgba(255,255,255,.04));border:1px solid rgba(255,255,255,.18);border-radius:20px;padding:18px;transform:perspective(900px) rotateX(4deg) rotateY(-4deg);box-shadow:0 18px 40px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.25);transition:transform .25s}
.card3d:hover{transform:perspective(900px) rotateX(0) rotateY(0) translateY(-3px)}
.card3d b{font-size:30px;display:block}
.card3d span{opacity:.85;font-size:13px}
.panel{background:rgba(10,20,16,.72);border:1px solid rgba(255,255,255,.16);border-radius:20px;padding:20px;margin:14px 0;backdrop-filter:blur(6px)}
.panel h2{margin:0 0 6px;font-size:19px}
.panel p{margin:6px 0;color:#cfe0d8;line-height:1.5}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:10px 0}
input[type=text],input[type=number]{background:#0e241d;border:1px solid rgba(255,255,255,.25);color:#fff;border-radius:12px;padding:11px 12px;min-width:220px}
.btn{border:none;border-radius:999px;padding:12px 20px;font-weight:800;color:#fff;background:linear-gradient(120deg,#25D366,#128C7E);box-shadow:0 10px 24px rgba(37,211,102,.35)}
.btn.ig{background:linear-gradient(120deg,#833AB4,#E1306C,#F77737);box-shadow:0 10px 24px rgba(225,48,108,.35)}
.btn.ghost{background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.25);box-shadow:none}
.badge{display:inline-block;border-radius:999px;padding:5px 12px;font-size:12px;font-weight:800;background:rgba(255,255,255,.15)}
.badge.ok{background:#25D366;color:#052e16}
.badge.warn{background:#f5a623;color:#3a2500}
.list{list-style:none;margin:10px 0;padding:0;display:grid;gap:10px}
.item{display:flex;justify-content:space-between;gap:10px;align-items:center;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:12px 14px}
.item small{opacity:.8;display:block}
.code{font-size:34px;letter-spacing:2px;font-weight:900;text-align:center;border:2px solid #25D366;border-radius:18px;padding:16px;margin:14px 0;background:rgba(37,211,102,.08)}
.muted{opacity:.75;font-size:13px}
.check{line-height:1.9}
.feed{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px;margin-top:12px}
.feedcard{background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.16);border-radius:18px;overflow:hidden;box-shadow:0 14px 30px rgba(0,0,0,.35);transition:transform .2s}
.feedcard:hover{transform:translateY(-3px)}
.feedcard.sel{outline:3px solid #25D366}
.feedhead{display:flex;gap:10px;align-items:center;padding:12px 12px 0}
.avatar{position:relative;width:42px;height:42px;border-radius:50%;background:linear-gradient(120deg,#833AB4,#E1306C,#F77737);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:18px;color:#fff;flex:none;overflow:hidden}
.avatar img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.feedhead b{font-size:14px}
.feedhead small{opacity:.75;display:block;font-size:12px}
.media{position:relative;margin:12px 12px 0;border-radius:14px;background:#000;display:flex;align-items:center;justify-content:center;overflow:hidden;aspect-ratio:4/5}
.media.reel{aspect-ratio:9/16;max-height:520px;width:calc(100% - 24px);max-width:320px;margin-left:auto;margin-right:auto}
.media.post{aspect-ratio:4/5}
.media video.native{width:100%;height:100%;object-fit:cover;display:block;background:#000;cursor:pointer}
.media img.cover{width:100%;height:100%;object-fit:cover;display:block;background:#000}
.media .type{position:absolute;top:8px;right:8px;background:rgba(0,0,0,.65);border-radius:999px;padding:4px 10px;font-size:11px;font-weight:800;z-index:3}
.media .check{position:absolute;top:8px;left:8px;width:22px;height:22px;accent-color:#25D366;z-index:3}
.media .soundbtn{position:absolute;bottom:10px;right:10px;width:42px;height:42px;border:none;border-radius:50%;background:rgba(0,0,0,.65);color:#fff;font-size:19px;display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:3}
.media .soundbtn:hover{background:rgba(0,0,0,.85)}
.media .media-placeholder{position:absolute;inset:0;display:flex;flex-direction:column;gap:8px;align-items:center;justify-content:center;padding:16px;text-align:center;background:linear-gradient(135deg,#833AB4,#E1306C 55%,#F77737);z-index:2}
.media .media-placeholder a{color:#fff;font-weight:800}
.soundhint{font-size:12px;opacity:.75;margin:6px 0 0}
.feedbody{padding:12px}
.feedbody .cap{font-size:14px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;margin:0 0 6px}
.feedbody small{opacity:.8;display:block;line-height:1.5}
.feedactions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.feedactions .btn,.feedactions .btn.ghost{padding:9px 14px;font-size:13px}
`;

async function api(path: string, method = 'GET', body?: unknown) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Erro na operação.');
  return data;
}

export default function Page() {
  const [tab, setTab] = useState<'inicio' | 'conexoes' | 'conteudo' | 'dublagem'>('inicio');
  // Dublagem: estado da configuração (só presença da chave, sem valor)
  // e qual vídeo está dublando agora (botão travado durante o processo).
  const [dubConfig, setDubConfig] = useState<{ pronta: boolean; faltando: string[]; openaiConfigurada: boolean; elevenlabsConfigurada: boolean; blobConfigurado: boolean } | null>(null);
  const [dubbingId, setDubbingId] = useState<number | null>(null);
  const [dash, setDash] = useState<Dash | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [profile, setProfile] = useState('');
  const [group, setGroup] = useState('');
  const [igUser, setIgUser] = useState('');
  // Conexão do WhatsApp: um fluxo só, por QR Code. A imagem gira
  // a cada ~20-60 s, por isso o painel atualiza sozinho.
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrUpdatedAt, setQrUpdatedAt] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrError, setQrError] = useState('');
  const [waStatus, setWaStatus] = useState<{ configured: boolean; connected: boolean; connectedNumber?: string | null } | null>(null);
  const [contactSearch, setContactSearch] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [syncingContacts, setSyncingContacts] = useState(false);
  const [captureLoading, setCaptureLoading] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [schedGroups, setSchedGroups] = useState<number[]>([]);
  const [schedTimes, setSchedTimes] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkUser, setLinkUser] = useState('');
  const [linkCaption, setLinkCaption] = useState('');
  const [linkMedia, setLinkMedia] = useState('');
  const [linkType, setLinkType] = useState<'video' | 'image'>('video');
  // null = ainda não editado: mostra o valor salvo que veio do painel.
  const [postLink, setPostLink] = useState<string | null>(null);
  // null = ainda não editado: mostra o modo/texto salvos no painel.
  const [captionMode, setCaptionMode] = useState<'original' | 'minha' | 'automatica' | null>(null);
  const [customCaption, setCustomCaption] = useState<string | null>(null);
  // Som mudo por padrão em todos os cards (muted[id] !== false => mudo).
  const [muted, setMuted] = useState<Record<number, boolean>>({});
  const videoRefs = useRef(new Map<number, HTMLVideoElement | null>());

  const load = useCallback(async () => {
    try {
      const d = await api('/api/dashboard');
      setDash(d);
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não foi possível carregar o painel.');
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Link direto antigo /?aba=dublagem: a dublagem virou sessão
  // própria em /dublagem (menu lateral), então redireciona para lá.
  useEffect(() => {
    const aba = new URLSearchParams(window.location.search).get('aba');
    if (aba === 'dublagem') { window.location.replace('/dublagem'); return; }
    if (aba === 'conexoes' || aba === 'conteudo') setTab(aba);
  }, []);

  // Estado da configuração de dublagem ao abrir a aba.
  useEffect(() => {
    if (tab !== 'dublagem') return;
    void (async () => {
      try { setDubConfig(await api('/api/dublar')); } catch { setDubConfig(null); }
    })();
  }, [tab]);

  // Enquanto aguarda conexão, atualiza o painel a cada 5 s: o
  // servidor marca "conectado" sozinho quando o QR é escaneado.
  useEffect(() => {
    if (dash?.settings.whatsappStatus !== 'aguardando_pareamento') return;
    const t = setInterval(() => { void load(); }, 5000);
    return () => clearInterval(t);
  }, [dash?.settings.whatsappStatus, load]);

  // Estado real da conexão ao abrir a aba Conexões.
  useEffect(() => {
    if (tab !== 'conexoes') return;
    void (async () => {
      try {
        const r = await api('/api/evolution/status');
        setWaStatus({ configured: Boolean(r.configured), connected: Boolean(r.connected), connectedNumber: r.connected ? (r.connectedNumber ?? null) : null });
        if (r.connected) await load();
      } catch { setWaStatus(null); }
    })();
  }, [tab, load]);

  // Enquanto o QR estiver na tela e aguardando conexão, busca um
  // QR novo a cada 10 s (o QR expira em menos de 1 minuto).
  useEffect(() => {
    if (tab !== 'conexoes') return;
    if (dash?.settings.whatsappStatus === 'conectado') return;
    if (!qrUrl) return;
    const t = setInterval(async () => {
      try {
        const r = await api('/api/evolution/qr');
        if (r.status === 'conectado' || r.connected) {
          setWaStatus((s) => (s ? { ...s, connected: true, connectedNumber: s.connectedNumber ?? null } : s));
          setQrUrl(null);
          await load();
          return;
        }
        if (r.qrUrl && r.qrUrl !== qrUrl) {
          setQrUrl(r.qrUrl);
          setQrUpdatedAt(r.updatedAt ?? null);
        }
      } catch { /* sem QR novo ainda; tenta de novo no próximo ciclo */ }
    }, 10_000);
    return () => clearInterval(t);
  }, [tab, dash?.settings.whatsappStatus, qrUrl, load]);

  const run = async (fn: () => Promise<unknown>, okMsg: string) => {
    setErr(''); setMsg('');
    try { await fn(); setMsg(okMsg); await load(); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Erro.'); }
  };

  // Gera o QR Code de conexão do WhatsApp (a sessão é preparada
  // sozinha se ainda não existir).
  const generateQr = async () => {
    setQrLoading(true);
    setQrError('');
    setErr('');
    setMsg('');
    try {
      const ctrl = new AbortController();
      const abortTimer = setTimeout(() => ctrl.abort(), 55_000);
      let r: { status?: string; qrUrl?: string; updatedAt?: string; message?: string; connected?: boolean };
      try {
        const res = await fetch('/api/evolution/qr', { signal: ctrl.signal });
        r = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error((r as { error?: string }).error || 'Erro na operação.');
      } finally {
        clearTimeout(abortTimer);
      }
      if (r.status === 'conectado' || r.connected) {
        setMsg('WhatsApp já está conectado.');
        setWaStatus((s) => (s ? { ...s, connected: true } : s));
        setQrUrl(null);
      } else if (r.qrUrl) {
        setQrUrl(r.qrUrl);
        setQrUpdatedAt(r.updatedAt ?? null);
        setMsg(r.message || 'QR Code gerado — escaneie com o WhatsApp do celular.');
      } else {
        setMsg(r.message || 'Conexão iniciada.');
      }
      await load();
    } catch (e) {
      setQrError(e instanceof Error && e.name === 'AbortError'
        ? 'Demorou demais para gerar o QR. Toque em "Gerar QR Code" de novo.'
        : (e instanceof Error ? e.message : 'Não consegui gerar o QR. Tente de novo.'));
    } finally {
      setQrLoading(false);
    }
  };

  const syncContacts = async () => {
    setSyncingContacts(true);
    setErr('');
    setMsg('');
    try {
      const r = await api('/api/groups/sync', 'POST');
      setMsg(`Sincronizado: ${r.groupsFound} grupo(s) encontrado(s) — ${r.addedGroups} novo(s) cadastrado(s) como pausado(s). Ative os que quiser em Conteúdo.`);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não consegui sincronizar os grupos. Tente de novo.');
    } finally {
      setSyncingContacts(false);
    }
  };

  // Liga a captura automática: conteúdo que cair no grupo
  // marcado como origem posta sozinho nos grupos ativos.
  const setupCapture = async () => {
    setCaptureLoading(true);
    setErr('');
    setMsg('');
    try {
      const r = await api('/api/whatsapp/capture/setup', 'POST');
      setMsg(r.message || 'Captura automática ligada.');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não consegui ligar a captura automática. Tente de novo.');
    } finally {
      setCaptureLoading(false);
    }
  };

  const addContact = async () => {
    setErr('');
    setMsg('');
    try {
      await api('/api/contacts', 'POST', { name: contactName, phone: contactPhone });
      setMsg('Contato salvo no painel.');
      setContactName('');
      setContactPhone('');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não consegui salvar o contato.');
    }
  };

  const removeContact = async (id: number) => {
    setErr('');
    setMsg('');
    try {
      await api(`/api/contacts/${id}`, 'DELETE');
      setMsg('Contato removido.');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não consegui remover o contato.');
    }
  };

  // Histórico de atividades: apagar tudo ou uma atividade só, sempre
  // com confirmação. Não apaga perfis, grupos, vídeos, contatos nem
  // agendamentos — só o histórico.
  const clearActivity = async () => {
    if (!window.confirm('Apagar todo o histórico de atividades? Perfis, grupos, vídeos, contatos e agendamentos não serão apagados.')) return;
    await run(() => api('/api/activity', 'DELETE'), 'Histórico de atividades apagado.');
  };

  const removeActivity = async (id: number) => {
    if (!window.confirm('Remover esta atividade do histórico?')) return;
    await run(() => api(`/api/activity/${id}`, 'DELETE'), 'Atividade removida.');
  };

  const postNow = async (videoIds?: number[]) => {
    setErr('');
    setMsg('');
    try {
      const r = await api('/api/post', 'POST', videoIds ? { videoIds } : undefined);
      if (r.sent > 0) {
        setMsg(`Postado no WhatsApp: ${r.sent} envio(s) em ${r.groups.join(', ')}.${r.failed > 0 ? ` ${r.failed} falharam — veja o log.` : ''}`);
      } else {
        setErr(`Nada foi enviado: ${(r.failures ?? []).map((f: { group: string; error: string }) => `${f.group} (${f.error})`).join(', ') || 'falha no envio.'}`);
      }
      setSelected([]);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não consegui postar.');
    }
  };

  // Desconectar apaga também os grupos do painel (voltam só
  // sincronizando depois de reconectar). Limpa seleções locais de
  // grupo e recarrega os dados para a lista já aparecer vazia.
  const disconnectWhatsapp = async () => {
    setErr('');
    setMsg('');
    try {
      const r = await api('/api/whatsapp/disconnect', 'POST');
      setSchedGroups([]);
      setWaStatus((s) => (s ? { ...s, connected: false, connectedNumber: null } : s));
      setQrUrl(null);
      setMsg(r.message || 'WhatsApp desconectado. Os grupos foram removidos do painel.');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não consegui desconectar o WhatsApp. Tente de novo.');
    }
  };

  const verifyConnection = async () => {
    setErr('');
    setMsg('');
    try {
      const r = await api('/api/whatsapp/verify', 'POST');
      if (r.status === 'desconectado') setSchedGroups([]);
      setWaStatus((s) => ({
        configured: s?.configured ?? true,
        connected: Boolean(r.connected),
        connectedNumber: r.connected ? (r.connectedNumber ?? null) : null,
      }));
      setMsg(r.message || (r.connected ? 'WhatsApp conectado.' : 'Ainda não pareado.'));
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não consegui verificar a conexão. Tente de novo.');
    }
  };

  const refreshFeed = async (username: string) => {
    setErr(''); setMsg('');
    try {
      const r = await api('/api/feed', 'POST', { username });
      setMsg(r.message || 'Busca do feed solicitada.');
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : 'Erro.'); }
  };

  const downloadVideo = async (v: Dash['videos'][number]) => {
    setErr(''); setMsg('');
    if (v.videoUrl || v.thumbnailUrl) { window.open(`/api/videos/${v.id}/download`, '_blank'); return; }
    try {
      const res = await fetch(`/api/videos/${v.id}/download`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Arquivo ainda não baixado.');
    } catch (e) { setErr(e instanceof Error ? e.message : 'Arquivo ainda não baixado.'); }
  };

  const toggleSound = (v: Dash['videos'][number]) => {
    const isMuted = muted[v.id] !== false;
    const next = !isMuted;
    // Ativar o som de um vídeo mantém todos os outros mudos.
    setMuted((m) => {
      const all: Record<number, boolean> = {};
      for (const id of Object.keys(m)) all[Number(id)] = true;
      all[v.id] = next;
      return all;
    });
    for (const [id, el] of videoRefs.current) {
      if (el) el.muted = id === v.id ? next : true;
    }
    const el = videoRefs.current.get(v.id);
    if (el && !next) el.play().catch(() => { /* segue mudo se o navegador recusar */ });
  };

  const s = dash?.settings;
  return (
    <main className="wrap">
      <style>{CSS}</style>
      <section className="hero">
        <h1>Painel de Automação Instagram → WhatsApp</h1>
        <p>Uso exclusivo do Samuel. Monitore @ do Instagram, baixe os vídeos e poste automaticamente nos seus grupos.</p>
        <p>
          <span className="badge ok">Instagram {s?.instagramConnected ? `conectado como @${s.instagramUsername}` : 'desconectado'}</span>{' '}
          <span className={s?.whatsappStatus === 'conectado' ? 'badge ok' : 'badge warn'}>
            WhatsApp: {s?.whatsappStatus === 'conectado' ? 'conectado' : 'não conectado'}
          </span>{' '}
          <button
            className="btn ghost"
            style={{ padding: '6px 14px' }}
            onClick={async () => {
              await fetch('/api/auth', { method: 'DELETE' });
              window.location.href = '/acesso';
            }}
          >
            Sair
          </button>
        </p>
        <p style={{ marginTop: 16 }}>
          <a
            href="/dublagem"
            className="btn ig"
            style={{ fontSize: 17, padding: '14px 26px', textDecoration: 'none', display: 'inline-block' }}
          >
            🎙 Dublagem automática →
          </a>
        </p>
      </section>

      <nav className="tabs">
        <button className={tab === 'inicio' ? 'tab on' : 'tab'} onClick={() => setTab('inicio')}>Início</button>
        <button className={tab === 'conexoes' ? 'tab on' : 'tab'} onClick={() => setTab('conexoes')}>Conexões</button>
        <button className={tab === 'conteudo' ? 'tab on' : 'tab'} onClick={() => setTab('conteudo')}>Conteúdo</button>
        <a className="tab" href="/dublagem" style={{ textDecoration: 'none' }}>🎙 Dublagem</a>
      </nav>

      {err && <p style={{ color: '#ffb4b4' }}>{err}</p>}
      {msg && <p style={{ color: '#7ee2a8' }}>{msg}</p>}
      {!dash && <p>Carregando painel…</p>}

      {dash && tab === 'inicio' && (
        <>
          <div className="panel" style={{ borderColor: 'rgba(245,166,35,.55)' }}>
            <h2>🎙 Dublagem automática</h2>
            <p>Vídeos dos perfis gringos dublados para português, com voz por personagem, para o Instagram @historiasdabiblia46. Perfis, vídeos, fila de postagem e configurações ficam na sessão própria da dublagem.</p>
            <div className="row">
              <a href="/dublagem" className="btn ig" style={{ textDecoration: 'none' }}>Abrir a dublagem →</a>
            </div>
          </div>
          <div className="panel">
            <h2>Configuração — {dash.setup.completed} de {dash.setup.total} passos</h2>
            <div className="check">
              <div>{dash.setup.instagramConnected ? '✅' : '⬜'} Instagram conectado</div>
              <div>{dash.setup.whatsappConnected ? '✅' : '⬜'} WhatsApp pareado</div>
              <div>{dash.setup.hasProfile ? '✅' : '⬜'} Ao menos 1 perfil monitorado</div>
              <div>{dash.setup.hasGroup ? '✅' : '⬜'} Ao menos 1 grupo de destino</div>
            </div>
          </div>
          <div className="grid">
            <div className="card3d"><b>{dash.counts.profiles}</b><span>perfis monitorados</span></div>
            <div className="card3d"><b>{dash.counts.groups}</b><span>grupos de destino</span></div>
            <div className="card3d"><b>{dash.counts.videos}</b><span>vídeos salvos</span></div>
            <div className="card3d"><b>{dash.counts.pending}</b><span>na fila para postar</span></div>
            <div className="card3d"><b>{dash.counts.posted}</b><span>postados</span></div>
            <div className="card3d"><b>{dash.counts.scheduled}</b><span>agendados</span></div>
          </div>
          <div className="panel">
            <h2>Automação</h2>
            <p>Verificação automática a cada {s?.checkIntervalMinutes} minutos. Última verificação: {s?.lastCheckAt ? new Date(s.lastCheckAt).toLocaleString('pt-BR') : 'ainda não houve'}.</p>
            <div className="row">
              <button className="btn" onClick={() => run(() => api('/api/check?manual=1', 'POST'), 'Verificação concluída.')}>Verificar agora</button>
              <button className="btn ig" onClick={() => postNow()}>Postar vídeos pendentes</button>
              <button className="btn ghost" onClick={() => run(() => api('/api/settings', 'PATCH', { automationEnabled: !s?.automationEnabled }), 'Automação atualizada.')}>
                {s?.automationEnabled ? 'Pausar automação' : 'Ativar automação'}
              </button>
            </div>
            <div className="row" style={{ alignItems: 'center', marginTop: 8 }}>
              <b>Posts novos: {s?.autoDownloadNew !== false ? 'Automático' : 'Manual'}</b>
              <button className="btn ghost" onClick={() => run(() => api('/api/settings', 'PATCH', { autoDownloadNew: s?.autoDownloadNew === false }), 'Modo de download dos posts novos atualizado.')}>
                {s?.autoDownloadNew !== false ? 'Mudar para manual' : 'Mudar para automático'}
              </button>
            </div>
            <p className="muted">Automático: a verificação baixa sozinha os posts novos do perfil. Manual: os posts novos ficam aguardando você clicar em Baixar em cada card. Os conteúdos antigos são sempre manuais, pelo botão Baixar.</p>
            <div className="row" style={{ alignItems: 'center', marginTop: 8 }}>
              <b>Postar nos grupos automaticamente: {s?.autoPostNew !== false ? 'Ligado' : 'Desligado'}</b>
              <button className="btn ghost" onClick={() => run(() => api('/api/settings', 'PATCH', { autoPostNew: s?.autoPostNew === false }), 'Postagem automática nos grupos atualizada.')}>
                {s?.autoPostNew !== false ? 'Desligar' : 'Ligar'}
              </button>
            </div>
            <p className="muted">Ligado: post novo já baixado é enviado sozinho aos grupos ativados do WhatsApp, com a descrição e o seu link. Desligado: fica na biblioteca aguardando você postar ou agendar. Conteúdo antigo nunca posta sozinho.</p>
            <div className="row" style={{ alignItems: 'center', marginTop: 8 }}>
              <b>Meu link</b>
              <input
                type="url"
                placeholder="https://seu-link-aqui"
                value={postLink ?? s?.postLink ?? ''}
                onChange={(e) => setPostLink(e.target.value)}
                style={{ flex: 1, minWidth: 220 }}
              />
              <button
                className="btn"
                onClick={() => run(async () => {
                  await api('/api/settings', 'PATCH', { postLink: (postLink ?? s?.postLink ?? '').trim() });
                  setPostLink(null);
                }, 'Link salvo. Ele vai junto da descrição em todo post pros grupos.')}
              >
                Salvar
              </button>
            </div>
            <p className="muted">Esse link vai junto da descrição em todo post pros grupos (manual, agendado e automático). Deixe vazio para usar o link original do post.</p>
            <div className="row" style={{ alignItems: 'center', marginTop: 8 }}>
              <b>Descrição dos posts</b>
              {([
                ['original', 'Descrição original'],
                ['minha', 'Minha descrição'],
                ['automatica', 'Descrição automática'],
              ] as const).map(([mode, label]) => (
                <button
                  key={mode}
                  className={(captionMode ?? s?.captionMode ?? 'original') === mode ? 'btn' : 'btn ghost'}
                  onClick={() => setCaptionMode(mode)}
                >
                  {label}
                </button>
              ))}
              <button
                className="btn"
                onClick={() => run(async () => {
                  await api('/api/settings', 'PATCH', {
                    captionMode: captionMode ?? s?.captionMode ?? 'original',
                    customCaption: (customCaption ?? s?.customCaption ?? '').trim(),
                  });
                  setCaptionMode(null);
                  setCustomCaption(null);
                }, 'Descrição salva. Ela vale para todo post pros grupos.')}
              >
                Salvar
              </button>
            </div>
            {(captionMode ?? s?.captionMode ?? 'original') === 'minha' && (
              <div className="row" style={{ marginTop: 8 }}>
                <textarea
                  placeholder="Escreva aqui a sua descrição fixa…"
                  value={customCaption ?? s?.customCaption ?? ''}
                  onChange={(e) => setCustomCaption(e.target.value)}
                  maxLength={1000}
                  rows={3}
                  style={{ flex: 1, minWidth: 220 }}
                />
              </div>
            )}
            <p className="muted">Original: vai o texto do post do Instagram. Minha: vai sempre o texto que você escrever aqui (se deixar vazio, usa o original). Automática: o painel monta uma descrição chamativa a partir do post, sem hashtags. Em todos os modos, o seu link vai no fim.</p>
            <h2>Atividades recentes</h2>
            {dash.activity.length > 0 && (
              <div className="row">
                <button className="btn ghost" onClick={clearActivity}>Limpar histórico</button>
              </div>
            )}
            {dash.activity.length === 0 ? (
              <p className="muted">Nenhuma atividade registrada.</p>
            ) : (
              <ul className="list">
                {dash.activity.slice(0, 8).map((a) => (
                  <li key={a.id} className="item">
                    <span>{a.message}<small>{new Date(a.createdAt).toLocaleString('pt-BR')}</small></span>
                    <button className="btn ghost" onClick={() => removeActivity(a.id)} title="Remover esta atividade">✕</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      {dash && tab === 'conexoes' && (
        <>
          <div className="panel">
            <h2>Instagram</h2>
            <p>{s?.instagramConnected ? `Conectado como @${s?.instagramUsername}.` : 'Nenhum Instagram conectado.'}</p>
            <div className="row">
              <input type="text" placeholder="@ do Instagram" value={igUser} onChange={(e) => setIgUser(e.target.value)} />
              <button className="btn ig" onClick={() => run(() => api('/api/settings', 'POST', { action: 'connect-instagram', username: igUser }), 'Instagram conectado.')} disabled={!igUser.trim()}>Conectar Instagram</button>
              {s?.instagramConnected && <button className="btn ghost" onClick={() => run(() => api('/api/settings', 'POST', { action: 'disconnect-instagram' }), 'Instagram desconectado.')}>Desconectar</button>}
            </div>
          </div>
          <div className="panel">
            <h2>WhatsApp <span className={s?.whatsappStatus === 'conectado' ? 'badge ok' : 'badge warn'}>{s?.whatsappStatus === 'conectado' ? 'conectado' : 'não conectado'}</span></h2>
            {s?.whatsappStatus === 'conectado' ? (
              <>
                {(() => {
                  // Número real do estado consultado; antes da
                  // consulta, o guardado no painel. Desconectado,
                  // este bloco nem aparece.
                  const number = formatWhatsappNumber(
                    waStatus ? waStatus.connectedNumber : s?.whatsappPhone,
                  );
                  return number ? (
                    <p style={{ fontSize: 18 }}>
                      WhatsApp conectado: <strong>{number}</strong>
                    </p>
                  ) : null;
                })()}
                <p>WhatsApp conectado e pronto para postar nos grupos.</p>
              </>
            ) : (
              <>
                <p>Para conectar, gere o QR Code e escaneie com o WhatsApp do celular em <i>Aparelhos conectados → Conectar um aparelho</i>.</p>
                <p className="muted">O QR Code expira em menos de 1 minuto e atualiza sozinho enquanto você aguarda.</p>
                <div className="row">
                  <button className="btn" onClick={generateQr} disabled={qrLoading}>{qrLoading ? 'Gerando…' : 'Gerar QR Code'}</button>
                </div>
                {qrLoading && <p className="muted">Gerando o QR Code… Não feche o painel.</p>}
                {qrError && (
                  <div>
                    <p style={{ color: '#ffb4b4' }}>{qrError}</p>
                    <button className="btn" onClick={generateQr}>Tentar de novo</button>
                  </div>
                )}
                {qrUrl && (
                  <div style={{ textAlign: 'center', marginTop: 12 }}>
                    <img src={qrUrl} alt="QR Code do WhatsApp" style={{ width: 280, maxWidth: '100%', background: '#fff', padding: 12, borderRadius: 16 }} />
                    <p className="muted">QR gerado em {qrUpdatedAt ? new Date(qrUpdatedAt).toLocaleTimeString('pt-BR') : ''} — atualizando sozinho. Depois de escanear, toque em “Verificar conexão” abaixo.</p>
                  </div>
                )}
                {!qrUrl && !qrLoading && !qrError && <p className="muted">Clique em “Gerar QR Code” — a imagem aparece aqui mesmo, nesta tela, em alguns segundos.</p>}
              </>
            )}
            <div className="row">
              <button className="btn" onClick={verifyConnection}>Verificar conexão</button>
              <button className="btn ghost" onClick={disconnectWhatsapp}>Desconectar WhatsApp</button>
              <button className="btn" onClick={syncContacts} disabled={syncingContacts || s?.whatsappStatus !== 'conectado'}>
                {syncingContacts ? 'Sincronizando…' : '🔄 Sincronizar grupos'}
              </button>
            </div>
            {s?.whatsappStatus !== 'conectado'
              ? <p className="muted">Conecte o WhatsApp acima para sincronizar os grupos.</p>
              : <p className="muted">Grupos novos da sincronização entram como pausados em Conteúdo — ative só os que você quer usar como destino de postagem.</p>}
          </div>
          <div className="panel">
            <h2>Contatos do WhatsApp <span className="badge">{dash.counts.contacts} salvo(s)</span></h2>
            <p>Contatos salvos aqui no painel — nome e número, com busca e opção de remover. Contatos avulsos você cadastra à mão.</p>
            <div className="row">
              <input type="text" placeholder="Buscar por nome, número ou grupo" value={contactSearch} onChange={(e) => setContactSearch(e.target.value)} style={{ minWidth: 260 }} />
            </div>
            <div className="row">
              <input type="text" placeholder="Nome do contato" value={contactName} onChange={(e) => setContactName(e.target.value)} />
              <input type="text" placeholder="Número com DDD" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
              <button className="btn" onClick={addContact} disabled={!contactName.trim() || !contactPhone.trim()}>Salvar contato</button>
            </div>
            <ul className="list">
              {dash.contacts
                .filter((c) => {
                  const q = contactSearch.trim().toLowerCase();
                  if (!q) return true;
                  return c.name.toLowerCase().includes(q) || c.phone.includes(q.replace(/\D/g, '')) || (c.groupName ?? '').toLowerCase().includes(q);
                })
                .slice(0, 100)
                .map((c) => (
                  <li key={c.id} className="item">
                    <span>
                      <b>{c.name}</b> — {c.phone}
                      <small>{c.source === 'grupo' ? `Grupo: ${c.groupName ?? '—'}` : 'Cadastrado manualmente'}</small>
                    </span>
                    <button className="btn ghost" onClick={() => removeContact(c.id)}>Remover</button>
                  </li>
                ))}
              {dash.contacts.length === 0 && <li className="item">Nenhum contato salvo ainda. Cadastre um à mão.</li>}
              {dash.contacts.length > 0 && dash.contacts.filter((c) => {
                const q = contactSearch.trim().toLowerCase();
                if (!q) return true;
                return c.name.toLowerCase().includes(q) || c.phone.includes(q.replace(/\D/g, '')) || (c.groupName ?? '').toLowerCase().includes(q);
              }).length === 0 && <li className="item">Nenhum contato encontrado para essa busca.</li>}
            </ul>
          </div>
        </>
      )}

      {dash && tab === 'conteudo' && (
        <>
          <div className="panel">
            <h2>Perfis monitorados</h2>
            <p>Adicione quantos @ quiser — sem limite. Cada postagem leva vídeo + legenda original + link do post.</p>
            <div className="row">
              <input type="text" placeholder="@ do Instagram para monitorar" value={profile} onChange={(e) => setProfile(e.target.value)} />
              <button className="btn" onClick={() => run(() => api('/api/profiles', 'POST', { username: profile }).then(() => setProfile('')), 'Perfil adicionado.')} disabled={!profile.trim()}>Adicionar perfil</button>
            </div>
            <ul className="list">
              {dash.profiles.map((p) => (
                <li key={p.id} className="item">
                  <span>@{p.username}<small>Reels {p.includeReels ? '✅' : '—'} · Stories {p.includeStories ? '✅' : '—'} · Vídeos {p.includeVideoPosts ? '✅' : '—'}</small></span>
                  <span>
                    <button className="btn ghost" onClick={() => run(() => api(`/api/profiles/${p.id}`, 'PATCH', { enabled: !p.enabled }), 'Perfil atualizado.')}>{p.enabled ? 'Ativo' : 'Pausado'}</button>{' '}
                    <button className="btn ghost" onClick={() => run(() => api(`/api/profiles/${p.id}`, 'DELETE'), 'Perfil removido.')}>Remover</button>
                  </span>
                </li>
              ))}
              {dash.profiles.length === 0 && <li className="item">Nenhum perfil cadastrado ainda.</li>}
            </ul>
          </div>
          <div className="panel">
            <h2>Grupos de WhatsApp</h2>
            <p>Cadastre os grupos onde você é dono/admin. Só os grupos ativos recebem os vídeos.</p>
            <p>Quer pegar conteúdo de outro grupo? Toque em <b>Capturar daqui</b> no grupo de origem e depois em <b>Ligar captura automática</b>: texto, foto, vídeo, áudio, documento e figurinha que caírem lá postam sozinhos nos seus grupos ativos, com sua descrição e seu link. Texto com link de outra pessoa não repassa.</p>
            <div className="row">
              <input type="text" placeholder="Nome exato do grupo" value={group} onChange={(e) => setGroup(e.target.value)} />
              <button className="btn" onClick={() => run(() => api('/api/groups', 'POST', { name: group }).then(() => setGroup('')), 'Grupo adicionado.')} disabled={!group.trim()}>Adicionar grupo</button>{' '}
              <button className="btn" onClick={setupCapture} disabled={captureLoading}>{captureLoading ? 'Ligando…' : '▶ Ligar captura automática'}</button>
            </div>
            <ul className="list">
              {dash.groups.map((g) => (
                <li key={g.id} className="item">
                  <span>{g.name}<small>{g.enabled ? 'Ativo — recebe os posts' : 'Pausado'}{g.captureFrom ? ' · 📥 capturando daqui' : ''}</small></span>
                  <span>
                    <button className="btn ghost" onClick={() => run(() => api(`/api/groups/${g.id}`, 'PATCH', { enabled: !g.enabled }), 'Grupo atualizado.')}>{g.enabled ? 'Ativo' : 'Pausado'}</button>{' '}
                    <button className="btn ghost" onClick={() => run(() => api(`/api/groups/${g.id}`, 'PATCH', { captureFrom: !g.captureFrom }), g.captureFrom ? 'Captura desse grupo desligada.' : 'Esse grupo virou origem: agora toque em "Ligar captura automática".')}>{g.captureFrom ? '📥 Capturando daqui' : 'Capturar daqui'}</button>{' '}
                    <button className="btn ghost" onClick={() => run(() => api(`/api/groups/${g.id}`, 'DELETE'), 'Grupo removido.')}>Remover</button>
                  </span>
                </li>
              ))}
              {dash.groups.length === 0 && <li className="item">Nenhum grupo cadastrado ainda.</li>}
            </ul>
          </div>
          <div className="panel">
            <h2>Feed do Instagram por perfil</h2>
            <p>Assim que você adiciona um perfil, o feed dele aparece aqui mesmo, em tempo real: vídeos, Reels e posts, com miniatura, tipo, legenda e data — como um feed do Instagram dentro do painel. Selecione os que quiser e baixe ali mesmo, poste manualmente ou agende.</p>
            {dash.profiles.length === 0 && <p>Nenhum perfil monitorado ainda — adicione um @ acima. Exemplo: @allefdosgemeos, com Reels, Stories e Posts com vídeo ativos.</p>}
            {dash.profiles.map((p) => {
              const items = dash.videos
                .filter((v) => v.sourceUsername === p.username)
                .sort((a, b) => +new Date(b.postCreatedAt ?? '') - +new Date(a.postCreatedAt ?? ''));
              const first = items[0];
              return (
                <div key={p.id} style={{ marginTop: 18 }}>
                  <div className="row" style={{ margin: 0 }}>
                    <span className="avatar">
                      {p.username[0].toUpperCase()}
                      {first?.profilePictureUrl && <img src={first.profilePictureUrl} alt="" onError={(e) => e.currentTarget.remove()} />}
                    </span>
                    <span><b style={{ fontSize: 17 }}>@{p.username}</b><small style={{ display: 'block', opacity: .8 }}>{items.length} conteúdo(s) no feed · Reels {p.includeReels ? '✅' : '—'} · Stories {p.includeStories ? '✅' : '—'} · Vídeos {p.includeVideoPosts ? '✅' : '—'}</small></span>
                    <button className="btn ig" onClick={() => refreshFeed(p.username)}>🔄 Atualizar feed</button>
                  </div>
                  {items.length === 0 && <p className="muted">Feed ainda vazio — clique em “Atualizar feed” para buscar os conteúdos de @{p.username} agora (o agente lê o Instagram e traz os posts para cá).</p>}
                  <div className="feed">
                    {items.map((v) => (
                      <article key={v.id} className={selected.includes(v.id) ? 'feedcard sel' : 'feedcard'}>
                        <div className="feedhead">
                          <span className="avatar">
                            {v.sourceUsername[0].toUpperCase()}
                            {v.profilePictureUrl && <img src={v.profilePictureUrl} alt="" onError={(e) => e.currentTarget.remove()} />}
                          </span>
                          <span><b>@{v.sourceUsername}</b><small>{v.postCreatedAt ? new Date(v.postCreatedAt).toLocaleString('pt-BR') : 'data não informada'}</small></span>
                        </div>
                        <div className={isReelPost(v.postUrl) ? 'media reel' : 'media post'}>
                          <input
                            className="check"
                            type="checkbox"
                            checked={selected.includes(v.id)}
                            onChange={(e) => setSelected(e.target.checked ? [...selected, v.id] : selected.filter((id) => id !== v.id))}
                            aria-label="Selecionar conteúdo"
                          />
                          <MediaPreview
                            v={v}
                            muted={muted[v.id] !== false}
                            onToggleSound={() => toggleSound(v)}
                            registerVideo={(id, el) => { videoRefs.current.set(id, el); }}
                          />
                          <span className="type">{isReelPost(v.postUrl) ? 'REEL' : 'POST'} · {v.mediaType === 'image' ? 'PNG' : 'MP4'}</span>
                        </div>
                        <div className="feedbody">
                          <p className="cap">{v.caption || '(sem legenda)'}</p>
                          <small>❤️ {v.likes ?? '—'} · 💬 {v.comments ?? '—'} · status: {v.status}</small>
                          <small><a href={v.postUrl} target="_blank" rel="noreferrer">Abrir no Instagram ↗</a></small>
                          <div className="feedactions">
                            {v.videoUrl && <button className="btn ghost" onClick={() => toggleSound(v)}>{muted[v.id] !== false ? '🔇 Ativar som' : '🔊 Desativar som'}</button>}
                            <button className="btn" onClick={() => downloadVideo(v)}>⬇ Baixar</button>
                            <button className="btn ghost" onClick={() => postNow([v.id])}>Postar agora</button>
                          </div>
                          {v.videoUrl
                            ? <small className="soundhint">{muted[v.id] !== false ? 'Vídeo rodando mudo — toque no alto-falante do vídeo para ouvir.' : 'Som ativado neste vídeo.'}</small>
                            : <small className="soundhint">Ainda sem o arquivo baixado — mostrando {v.thumbnailUrl ? 'a capa' : 'a prévia'} do conteúdo.</small>}
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              );
            })}
            {selected.length > 0 && (
              <div className="row">
                <span><b>{selected.length} selecionado(s)</b></span>
                <button className="btn" onClick={() => postNow(selected)}>Postar selecionados agora</button>
                <button className="btn ghost" onClick={() => setSelected([])}>Limpar seleção</button>
              </div>
            )}
          </div>
          <div className="panel">
            <h2>Adicionar conteúdo por link</h2>
            <p>Cole o link do post e o sistema já cria a postagem com descrição e link — em PNG (imagem) ou MP4 (vídeo).</p>
            <div className="row">
              <input type="text" placeholder="Link do post do Instagram" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} />
              <input type="text" placeholder="@ do perfil" value={linkUser} onChange={(e) => setLinkUser(e.target.value)} />
            </div>
            <div className="row">
              <input type="text" placeholder="Descrição / legenda" value={linkCaption} onChange={(e) => setLinkCaption(e.target.value)} />
              <input type="text" placeholder="URL da mídia (MP4 ou PNG) — opcional" value={linkMedia} onChange={(e) => setLinkMedia(e.target.value)} />
              <select value={linkType} onChange={(e) => setLinkType(e.target.value as 'video' | 'image')}>
                <option value="video">Vídeo (MP4)</option>
                <option value="image">Imagem (PNG)</option>
              </select>
              <button className="btn" onClick={() => run(() => api('/api/content', 'POST', { postUrl: linkUrl, sourceUsername: linkUser, caption: linkCaption, mediaType: linkType, mediaUrl: linkMedia || undefined }).then(() => { setLinkUrl(''); setLinkCaption(''); setLinkMedia(''); }), 'Conteúdo criado na biblioteca.')} disabled={!linkUrl.trim() || !linkUser.trim()}>Criar postagem</button>
            </div>
          </div>
          <div className="panel">
            <h2>Agendar postagem automática</h2>
            <p>Marque os conteúdos na biblioteca, escolha os grupos e os horários. Na hora marcada, o sistema baixa (se ainda não baixado) e posta no grupo com descrição e link.</p>
            <div className="row">
              <span>Grupos:</span>
              {dash.groups.filter((g) => g.enabled).map((g) => (
                <label key={g.id}><input type="checkbox" checked={schedGroups.includes(g.id)} onChange={(e) => setSchedGroups(e.target.checked ? [...schedGroups, g.id] : schedGroups.filter((id) => id !== g.id))} /> {g.name}</label>
              ))}
              {dash.groups.filter((g) => g.enabled).length === 0 && <span className="muted">Cadastre e ative um grupo primeiro.</span>}
            </div>
            <div className="row">
              <input type="text" placeholder="Horários: ex. 2026-12-08 09:00, 2026-12-08 18:00" value={schedTimes} onChange={(e) => setSchedTimes(e.target.value)} style={{ minWidth: 320 }} />
              <button className="btn" onClick={() => run(() => api('/api/schedule', 'POST', { videoIds: selected, groupIds: schedGroups, times: schedTimes.split(',').map((t) => t.trim()).filter(Boolean) }).then(() => { setSelected([]); setSchedTimes(''); }), 'Agendamento criado.')} disabled={selected.length === 0 || schedGroups.length === 0 || !schedTimes.trim()}>Agendar selecionados</button>
            </div>
            <p className="muted">Exemplo: selecione 5 Reels de @allefdosgemeos, escolha o grupo e informe os horários — o sistema posta um em cada horário. Os agendamentos são processados na verificação automática (a cada {dash.settings.checkIntervalMinutes} min).</p>
            <ul className="list">
              {(dash.scheduledPosts ?? []).map((sp) => {
                const v = dash.videos.find((x) => x.id === sp.videoId);
                const names = sp.groupIds.map((id) => dash.groups.find((g) => g.id === id)?.name ?? `#${id}`).join(', ');
                return (
                  <li key={sp.id} className="item">
                    <span><b>#{sp.id}</b> — {v ? `@${v.sourceUsername} · ${v.caption || v.postUrl}` : `vídeo #${sp.videoId}`}<small>{new Date(sp.scheduledAt).toLocaleString('pt-BR')} · grupos: {names} · status: {sp.status}</small></span>
                    {sp.status === 'agendado' && <button className="btn ghost" onClick={() => run(() => api(`/api/schedule/${sp.id}`, 'PATCH', { status: 'cancelado' }), 'Agendamento cancelado.')}>Cancelar</button>}
                  </li>
                );
              })}
              {(dash.scheduledPosts ?? []).length === 0 && <li className="item">Nenhum agendamento ainda. Agendados: {dash.counts.scheduled}.</li>}
            </ul>
          </div>
          <div className="panel">
            <h2>Vídeos salvos</h2>
            {dash.videos.length === 0 && <p>Nenhum vídeo salvo ainda. Quando um perfil monitorado postar vídeo, ele aparece aqui com a prévia da postagem.</p>}
            <ul className="list">
              {dash.videos.map((v) => (
                <li key={v.id} className="item">
                  <span>
                    <b>Prévia da postagem — @{v.sourceUsername}</b>
                    <small>{v.caption || '(sem legenda)'}</small>
                    <small><a href={v.postUrl} target="_blank" rel="noreferrer">{v.postUrl}</a> · status: {v.status}</small>
                  </span>
                  <button className="btn ghost" onClick={() => run(() => api(`/api/videos/${v.id}`, 'PATCH', { status: 'postado' }), 'Vídeo marcado como postado.')}>Marcar postado</button>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}

      {dash && tab === 'dublagem' && (
        <>
          <div className="panel">
            <h2>🎙 Dublagem automática (inglês → português)</h2>
            <p>Os vídeos dos perfis gringos são dublados para português brasileiro, com uma voz diferente para cada personagem, e vão para a conta <b>@historiasdabiblia46</b>.</p>
            <div className="row">
              <span className={dubConfig?.openaiConfigurada ? 'badge ok' : 'badge warn'}>
                Chave OpenAI: {dubConfig ? (dubConfig.openaiConfigurada ? 'ligada ✅' : 'não ligada') : 'verificando…'}
              </span>
              <span className={dubConfig?.pronta ? 'badge ok' : 'badge warn'}>
                Sistema: {dubConfig ? (dubConfig.pronta ? 'pronto para dublar ✅' : 'faltando configuração') : 'verificando…'}
              </span>
              <span className="badge">Destino: @historiasdabiblia46 (Instagram)</span>
            </div>
            {dubConfig && !dubConfig.pronta && (
              <p className="muted">Faltando: {dubConfig.faltando.join('; ')}</p>
            )}
            <p className="muted">Só Instagram por enquanto (sem TikTok nem Facebook). A sessão completa da dublagem, com menu lateral, fica em /dublagem.</p>
          </div>

          <div className="panel">
            <h2>Perfis que vamos dublar</h2>
            <ul className="list">
              {[
                { u: 'holyvlogsz', nota: 'histórias bíblicas em inglês' },
                { u: 'apostolos_cantam', nota: 'já posta em português — confirmar se entra mesmo' },
                { u: 'yapayzekatasarliyor', nota: 'criador de IA' },
                { u: 'godbackedguy', nota: 'pastor/autor em inglês' },
              ].map((p) => (
                <li key={p.u} className="item">
                  <span><b>@{p.u}</b><small>{p.nota}</small></span>
                  <a className="btn ghost" href={`https://www.instagram.com/${p.u}/`} target="_blank" rel="noreferrer">Ver perfil ↗</a>
                </li>
              ))}
            </ul>
          </div>

          <div className="panel">
            <h2>Vídeos da biblioteca</h2>
            <p>Escolha um vídeo e toque em <b>Dublar</b>. A dublagem leva alguns minutos e usa centavos do saldo da OpenAI. Quando terminar, o vídeo dublado aparece aqui para assistir.</p>
            {dash.videos.filter((v) => v.mediaType !== 'image').length === 0 && (
              <p>Nenhum vídeo na biblioteca ainda. Quando um perfil monitorado postar, o vídeo aparece aqui.</p>
            )}
            <ul className="list">
              {dash.videos.filter((v) => v.mediaType !== 'image').map((v) => (
                <li key={v.id} className="item" style={{ alignItems: 'flex-start' }}>
                  <span style={{ flex: 1 }}>
                    <b>@{v.sourceUsername}</b>{' '}
                    {v.dubStatus === 'dublado' && <span className="badge ok">dublado ✅</span>}
                    {v.dubStatus === 'dublando' && <span className="badge warn">dublando…</span>}
                    {v.dubStatus === 'erro' && <span className="badge warn">erro na dublagem</span>}
                    {!v.dubStatus && <span className="badge">ainda não dublado</span>}
                    <small>{v.caption || '(sem legenda)'}</small>
                    {v.dubInfo && <small>{v.dubInfo.speakers} personagem(ns) · {v.dubInfo.segments} trecho(s){v.dubbedAt ? ` · ${new Date(v.dubbedAt).toLocaleString('pt-BR')}` : ''}</small>}
                    {v.dubError && <small style={{ color: '#ffb4b4' }}>{v.dubError}</small>}
                    {v.dubbedVideoUrl && (
                      <span style={{ display: 'block', marginTop: 10 }}>
                        <video src={v.dubbedVideoUrl} controls playsInline preload="metadata" style={{ width: '100%', maxWidth: 320, borderRadius: 14, background: '#000' }} />
                        <small><a href={v.dubbedVideoUrl} target="_blank" rel="noreferrer">Abrir vídeo dublado ↗</a></small>
                      </span>
                    )}
                  </span>
                  <button
                    className="btn ig"
                    disabled={dubbingId !== null || v.dubStatus === 'dublando'}
                    onClick={async () => {
                      if (!window.confirm(`Dublar o vídeo de @${v.sourceUsername} para português? Usa centavos do saldo da OpenAI e leva alguns minutos.`)) return;
                      setDubbingId(v.id);
                      await run(() => api('/api/dublar', 'POST', { videoId: v.id }), 'Vídeo dublado! Ele já aparece aqui embaixo para assistir.');
                      setDubbingId(null);
                    }}
                  >
                    {dubbingId === v.id ? 'Dublando…' : v.dubStatus === 'dublado' ? 'Dublar de novo' : '🎙 Dublar'}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </main>
  );
}
