'use client';
import { useCallback, useEffect, useState } from 'react';

// Sessão própria de dublagem automática (pedido do Samuel em
// 2026-12-22): botão 🎙 Dublagem no painel abre esta tela, com menu
// lateral e todas as funções da dublagem. O painel original
// (Início/Conexões/Conteúdo, automação WhatsApp) fica intacto.
// Destino: só Instagram @historiasdabiblia46 por enquanto (Samuel
// decidiu não criar TikTok nem Facebook). Postagem automática ainda
// é stub (lib/publicacao.ts) — a interface mostra "em preparação"
// e a fila permite marcar como postado manualmente, com o link.

type Video = {
  id: number; sourceUsername: string; postUrl: string; caption: string;
  mediaType: string; videoUrl: string | null; thumbnailUrl: string | null;
  postCreatedAt: string | null; createdAt: string;
  dubStatus?: string; dubbedVideoUrl?: string | null; dubbedAt?: string | null;
  dubError?: string | null;
  dubInfo?: { speakers: number; segments: number } | null;
  publishedInstagramAt?: string | null; publishedInstagramUrl?: string | null;
};
type DubProfile = { id: number; username: string; enabled: boolean; note: string; createdAt: string };
type State = {
  config: { pronta: boolean; faltando: string[]; openaiConfigurada: boolean; elevenlabsConfigurada: boolean; blobConfigurado: boolean; postagemAutomaticaPronta: boolean };
  destino: string;
  perfis: DubProfile[];
  videos: Video[];
  filaIds: number[];
  postadosIds: number[];
  settings: { dubAutoDownload: boolean; dubAutoDub: boolean; dubAutoPost: boolean; dubPostsPerDay: number; dubDestination: string };
  counts: { perfis: number; perfisAtivos: number; videos: number; dublados: number; naFila: number; postados: number };
  activity: { id: number; message: string; createdAt: string }[];
};

type Secao = 'visao-geral' | 'perfis' | 'videos' | 'fila' | 'configuracoes';
const MENU: { id: Secao; label: string; icon: string }[] = [
  { id: 'visao-geral', label: 'Visão geral', icon: '🏠' },
  { id: 'perfis', label: 'Perfis monitorados', icon: '👀' },
  { id: 'videos', label: 'Vídeos', icon: '🎬' },
  { id: 'fila', label: 'Fila de postagem', icon: '📤' },
  { id: 'configuracoes', label: 'Configurações', icon: '⚙️' },
];

const CSS = `
.dwrap{max-width:1180px;margin:0 auto;padding:20px 16px 64px}
.dhero{border-radius:28px;padding:26px 24px;background:linear-gradient(120deg,#833AB4,#E1306C 45%,#F77737 75%,#f5a623);background-size:200% 200%;animation:dhero 9s ease infinite;box-shadow:0 24px 60px rgba(0,0,0,.45)}
@keyframes dhero{0%,100%{background-position:0% 50%}50%{background-position:100% 50%}}
.dhero h1{margin:0;font-size:28px;line-height:1.15}
.dhero p{margin:8px 0 0;opacity:.96;line-height:1.5}
.dlayout{display:grid;grid-template-columns:230px 1fr;gap:18px;margin-top:18px;align-items:start}
.dside{position:sticky;top:16px;background:rgba(10,20,16,.72);border:1px solid rgba(255,255,255,.16);border-radius:20px;padding:14px;backdrop-filter:blur(6px)}
.dside h2{margin:2px 6px 10px;font-size:13px;text-transform:uppercase;letter-spacing:1px;opacity:.75}
.dmenu{display:grid;gap:6px}
.dmenu button{display:flex;gap:10px;align-items:center;text-align:left;border:1px solid transparent;background:transparent;color:#fff;border-radius:14px;padding:12px 14px;font-weight:700;font-size:15px}
.dmenu button:hover{background:rgba(255,255,255,.08)}
.dmenu button.on{background:linear-gradient(120deg,#833AB4,#E1306C);box-shadow:0 10px 24px rgba(225,48,108,.35)}
.dmenu .n{margin-left:auto;background:rgba(255,255,255,.18);border-radius:999px;padding:2px 9px;font-size:12px}
.dback{display:block;margin-top:14px;text-align:center;border:1px solid rgba(255,255,255,.25);border-radius:999px;padding:11px 14px;color:#fff;text-decoration:none;font-weight:800;background:rgba(255,255,255,.08)}
.dmain{min-width:0}
.panel{background:rgba(10,20,16,.72);border:1px solid rgba(255,255,255,.16);border-radius:20px;padding:20px;margin:0 0 14px;backdrop-filter:blur(6px)}
.panel h2{margin:0 0 6px;font-size:19px}
.panel p{margin:6px 0;color:#cfe0d8;line-height:1.5}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:10px 0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;margin:0 0 14px}
.card3d{background:linear-gradient(160deg,rgba(255,255,255,.14),rgba(255,255,255,.04));border:1px solid rgba(255,255,255,.18);border-radius:20px;padding:18px;box-shadow:0 18px 40px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.25)}
.card3d b{font-size:30px;display:block}
.card3d span{opacity:.85;font-size:13px}
input[type=text]{background:#0e241d;border:1px solid rgba(255,255,255,.25);color:#fff;border-radius:12px;padding:11px 12px;min-width:220px}
select{background:#0e241d;border:1px solid rgba(255,255,255,.25);color:#fff;border-radius:12px;padding:11px 12px}
.btn{border:none;border-radius:999px;padding:12px 20px;font-weight:800;color:#fff;background:linear-gradient(120deg,#25D366,#128C7E);box-shadow:0 10px 24px rgba(37,211,102,.35);text-decoration:none;display:inline-block}
.btn.ig{background:linear-gradient(120deg,#833AB4,#E1306C,#F77737);box-shadow:0 10px 24px rgba(225,48,108,.35)}
.btn.ghost{background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.25);box-shadow:none}
.btn:disabled{opacity:.55;cursor:default}
.badge{display:inline-block;border-radius:999px;padding:5px 12px;font-size:12px;font-weight:800;background:rgba(255,255,255,.15)}
.badge.ok{background:#25D366;color:#052e16}
.badge.warn{background:#f5a623;color:#3a2500}
.list{list-style:none;margin:10px 0;padding:0;display:grid;gap:10px}
.item{display:flex;justify-content:space-between;gap:10px;align-items:center;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:12px 14px}
.item small{opacity:.8;display:block;line-height:1.5}
.muted{opacity:.75;font-size:13px}
.flow{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin:12px 0}
.step{background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.14);border-radius:16px;padding:16px}
.step b{display:block;font-size:16px;margin-bottom:6px}
.step p{margin:0;font-size:13px}
.toggle{display:flex;justify-content:space-between;gap:14px;align-items:center;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:14px;margin:10px 0}
.toggle small{opacity:.8;display:block;line-height:1.5;margin-top:4px}
.switch{flex:none;width:64px;height:36px;border-radius:999px;border:1px solid rgba(255,255,255,.3);background:rgba(255,255,255,.12);position:relative}
.switch::after{content:'';position:absolute;top:3px;left:3px;width:28px;height:28px;border-radius:50%;background:#fff;transition:left .2s}
.switch.on{background:linear-gradient(120deg,#25D366,#128C7E)}
.switch.on::after{left:31px}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}
.chip{border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.08);color:#fff;border-radius:999px;padding:8px 16px;font-weight:700}
.chip.on{background:linear-gradient(120deg,#833AB4,#E1306C);border-color:transparent}
video.dub{width:100%;max-width:320px;border-radius:14px;background:#000;display:block;margin-top:10px}
@media (max-width:760px){
  .dlayout{grid-template-columns:1fr}
  .dside{position:static}
  .dmenu{display:flex;overflow-x:auto;padding-bottom:4px}
  .dmenu button{white-space:nowrap}
  .dmenu .n{display:none}
}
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

function statusBadge(v: Video) {
  if (v.publishedInstagramAt) return <span className="badge ok">postado ✅</span>;
  if (v.dubStatus === 'dublado') return <span className="badge ok">dublado ✅</span>;
  if (v.dubStatus === 'dublando') return <span className="badge warn">dublando…</span>;
  if (v.dubStatus === 'erro') return <span className="badge warn">erro na dublagem</span>;
  return <span className="badge">ainda não dublado</span>;
}

export default function Dublagem() {
  const [secao, setSecao] = useState<Secao>('visao-geral');
  const [st, setSt] = useState<State | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [novoPerfil, setNovoPerfil] = useState('');
  const [dubbingId, setDubbingId] = useState<number | null>(null);
  const [filtro, setFiltro] = useState<'todos' | 'pendentes' | 'dublados' | 'postados'>('todos');
  const [busca, setBusca] = useState('');
  const [destinoEdit, setDestinoEdit] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSt(await api('/api/dublagem'));
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não foi possível carregar a dublagem.');
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Link direto por seção: /dublagem?secao=fila
  useEffect(() => {
    const s = new URLSearchParams(window.location.search).get('secao');
    if (MENU.some((m) => m.id === s)) setSecao(s as Secao);
  }, []);

  const go = (s: Secao) => {
    setSecao(s);
    window.history.replaceState(null, '', s === 'visao-geral' ? '/dublagem' : `/dublagem?secao=${s}`);
  };

  const act = async (body: unknown, okMsg: string) => {
    setErr(''); setMsg('');
    try {
      setSt(await api('/api/dublagem', 'POST', body));
      setMsg(okMsg);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Erro.');
    }
  };

  const dublar = async (v: Video) => {
    if (!window.confirm(`Dublar o vídeo de @${v.sourceUsername} para português? Usa centavos do saldo da OpenAI e leva alguns minutos.`)) return;
    setErr(''); setMsg('');
    setDubbingId(v.id);
    try {
      await api('/api/dublar', 'POST', { videoId: v.id });
      setMsg('Vídeo dublado! Ele já aparece aqui e entra na fila de postagem.');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não consegui dublar.');
      await load();
    } finally {
      setDubbingId(null);
    }
  };

  const marcarPostado = async (v: Video) => {
    const url = window.prompt(
      `Postou o vídeo de @${v.sourceUsername} em @${st?.destino}? Cole o link do reel (ou deixe vazio e confirme):`,
      '',
    );
    if (url === null) return;
    await act({ action: 'mark-posted', videoId: v.id, url: url.trim() }, 'Marcado como postado. Saiu da fila.');
  };

  const cfg = st?.config;
  const set = st?.settings;
  const fila = (st?.filaIds ?? []).map((id) => st?.videos.find((v) => v.id === id)).filter(Boolean) as Video[];
  const postados = (st?.postadosIds ?? []).map((id) => st?.videos.find((v) => v.id === id)).filter(Boolean) as Video[];
  const videosFiltrados = (st?.videos ?? []).filter((v) => {
    if (filtro === 'pendentes' && (v.dubStatus === 'dublado' || v.publishedInstagramAt)) return false;
    if (filtro === 'dublados' && !(v.dubStatus === 'dublado' && !v.publishedInstagramAt)) return false;
    if (filtro === 'postados' && !v.publishedInstagramAt) return false;
    const q = busca.trim().toLowerCase();
    if (q && !v.sourceUsername.toLowerCase().includes(q) && !(v.caption || '').toLowerCase().includes(q)) return false;
    return true;
  });

  const videoItem = (v: Video, extra?: React.ReactNode) => (
    <li key={v.id} className="item" style={{ alignItems: 'flex-start' }}>
      <span style={{ flex: 1, minWidth: 0 }}>
        <b>@{v.sourceUsername}</b> {statusBadge(v)}
        <small>{v.caption || '(sem legenda)'}</small>
        {v.dubInfo && (
          <small>
            {v.dubInfo.speakers} personagem(ns) · {v.dubInfo.segments} trecho(s)
            {v.dubbedAt ? ` · dublado em ${new Date(v.dubbedAt).toLocaleString('pt-BR')}` : ''}
          </small>
        )}
        {v.dubError && <small style={{ color: '#ffb4b4' }}>{v.dubError}</small>}
        <small>
          {v.postUrl && <a href={v.postUrl} target="_blank" rel="noreferrer">Vídeo original ↗</a>}
          {v.publishedInstagramUrl && <> · <a href={v.publishedInstagramUrl} target="_blank" rel="noreferrer">Reel postado ↗</a></>}
          {v.publishedInstagramAt && <> · postado em {new Date(v.publishedInstagramAt).toLocaleString('pt-BR')}</>}
        </small>
        {v.dubbedVideoUrl && (
          <>
            <video className="dub" src={v.dubbedVideoUrl} controls playsInline preload="metadata" />
            <small><a href={v.dubbedVideoUrl} target="_blank" rel="noreferrer">Abrir / baixar vídeo dublado ↗</a></small>
          </>
        )}
        {extra}
      </span>
      <span style={{ display: 'grid', gap: 8 }}>
        <button
          className="btn ig"
          disabled={dubbingId !== null || v.dubStatus === 'dublando'}
          onClick={() => dublar(v)}
        >
          {dubbingId === v.id ? 'Dublando…' : v.dubStatus === 'dublado' ? 'Dublar de novo' : '🎙 Dublar'}
        </button>
        {v.dubStatus === 'dublado' && !v.publishedInstagramAt && (
          <button className="btn" onClick={() => marcarPostado(v)}>Marcar postado</button>
        )}
        {v.publishedInstagramAt && (
          <button className="btn ghost" onClick={() => act({ action: 'unmark-posted', videoId: v.id }, 'Vídeo voltou para a fila.')}>
            Voltar pra fila
          </button>
        )}
      </span>
    </li>
  );

  const toggle = (
    label: string,
    desc: string,
    value: boolean,
    onChange: (v: boolean) => void,
    badge?: string,
  ) => (
    <div className="toggle">
      <span>
        <b>{label}</b> {badge && <span className="badge warn">{badge}</span>}
        <small>{desc}</small>
      </span>
      <button
        type="button"
        aria-label={label}
        className={value ? 'switch on' : 'switch'}
        onClick={() => onChange(!value)}
      />
    </div>
  );

  return (
    <main className="dwrap">
      <style>{CSS}</style>
      <section className="dhero">
        <h1>🎙 Dublagem automática</h1>
        <p>
          Vídeos dos perfis gringos dublados para português brasileiro, com uma voz diferente
          para cada personagem, postados em <b>@{st?.destino ?? 'historiasdabiblia46'}</b> no Instagram.
        </p>
        <p>
          <span className={cfg?.openaiConfigurada ? 'badge ok' : 'badge warn'}>
            Chave OpenAI: {cfg ? (cfg.openaiConfigurada ? 'ligada ✅' : 'não ligada') : 'verificando…'}
          </span>{' '}
          <span className={cfg?.pronta ? 'badge ok' : 'badge warn'}>
            Sistema: {cfg ? (cfg.pronta ? 'pronto para dublar ✅' : 'faltando configuração') : 'verificando…'}
          </span>{' '}
          <span className="badge">Destino: @{st?.destino ?? 'historiasdabiblia46'} (Instagram)</span>
        </p>
      </section>

      <div className="dlayout">
        <aside className="dside">
          <h2>🎙 Dublagem</h2>
          <nav className="dmenu">
            {MENU.map((m) => (
              <button key={m.id} className={secao === m.id ? 'on' : ''} onClick={() => go(m.id)}>
                <span>{m.icon}</span> {m.label}
                {m.id === 'perfis' && st && <span className="n">{st.counts.perfisAtivos}</span>}
                {m.id === 'videos' && st && <span className="n">{st.counts.videos}</span>}
                {m.id === 'fila' && st && <span className="n">{st.counts.naFila}</span>}
              </button>
            ))}
          </nav>
          <a className="dback" href="/">← Voltar ao painel</a>
        </aside>

        <div className="dmain">
          {err && <p style={{ color: '#ffb4b4' }}>{err}</p>}
          {msg && <p style={{ color: '#7ee2a8' }}>{msg}</p>}
          {!st && <p>Carregando a dublagem…</p>}

          {st && secao === 'visao-geral' && (
            <>
              <div className="grid">
                <div className="card3d"><b>{st.counts.perfisAtivos}</b><span>perfis monitorados</span></div>
                <div className="card3d"><b>{st.counts.videos}</b><span>vídeos na biblioteca</span></div>
                <div className="card3d"><b>{st.counts.dublados}</b><span>vídeos dublados</span></div>
                <div className="card3d"><b>{st.counts.naFila}</b><span>na fila de postagem</span></div>
                <div className="card3d"><b>{st.counts.postados}</b><span>postados em @{st.destino}</span></div>
              </div>
              <div className="panel">
                <h2>Como funciona o ciclo</h2>
                <div className="flow">
                  <div className="step">
                    <b>1. 👀 Monitora</b>
                    <p>Os {st.counts.perfisAtivos} perfis da lista são acompanhados para pegar vídeo novo.</p>
                    <p style={{ marginTop: 8 }}><span className="badge warn">automático em preparação</span></p>
                  </div>
                  <div className="step">
                    <b>2. ⬇ Baixa</b>
                    <p>O vídeo novo entra na biblioteca, na aba Vídeos, pronto para dublar.</p>
                    <p style={{ marginTop: 8 }}><span className="badge warn">automático em preparação</span></p>
                  </div>
                  <div className="step">
                    <b>3. 🎙 Dubla</b>
                    <p>Transcreve separando cada personagem, traduz e gera uma voz para cada um, sincronizado. Centavos por vídeo.</p>
                    <p style={{ marginTop: 8 }}>
                      <span className={cfg?.pronta ? 'badge ok' : 'badge warn'}>
                        {cfg?.pronta ? 'funcionando ✅' : 'faltando configuração'}
                      </span>
                    </p>
                  </div>
                  <div className="step">
                    <b>4. 📤 Posta</b>
                    <p>Publica em @{st.destino} no ritmo de {set?.dubPostsPerDay} por dia, para não travar o alcance da conta nova.</p>
                    <p style={{ marginTop: 8 }}><span className="badge warn">automático em preparação</span></p>
                  </div>
                </div>
                <p className="muted">
                  Hoje a dublagem já funciona pelo botão <b>🎙 Dublar</b> na aba Vídeos. O baixar e o postar
                  automáticos estão em preparação — enquanto isso, o vídeo dublado fica na Fila de postagem
                  para você postar e marcar como postado com o link.
                </p>
                {cfg && !cfg.pronta && <p className="muted">Faltando: {cfg.faltando.join('; ')}</p>}
                <div className="row">
                  <button className="btn ig" onClick={() => go('videos')}>🎬 Ver vídeos e dublar</button>
                  <button className="btn ghost" onClick={() => go('fila')}>📤 Fila de postagem ({st.counts.naFila})</button>
                </div>
              </div>
              <div className="panel">
                <h2>Atividade da dublagem</h2>
                {st.activity.length === 0 ? (
                  <p className="muted">Nenhuma atividade ainda. Quando dublar ou postar, aparece aqui.</p>
                ) : (
                  <ul className="list">
                    {st.activity.map((a) => (
                      <li key={a.id} className="item">
                        <span>{a.message}<small>{new Date(a.createdAt).toLocaleString('pt-BR')}</small></span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}

          {st && secao === 'perfis' && (
            <div className="panel">
              <h2>👀 Perfis monitorados para dublagem</h2>
              <p>
                Vídeos novos desses perfis são os que vamos dublar para @{st.destino}.
                Esta lista é só da dublagem — não interfere na automação do WhatsApp.
              </p>
              <div className="row">
                <input
                  type="text"
                  placeholder="@ do Instagram para dublar"
                  value={novoPerfil}
                  onChange={(e) => setNovoPerfil(e.target.value)}
                />
                <button
                  className="btn ig"
                  disabled={!novoPerfil.trim()}
                  onClick={async () => {
                    await act({ action: 'add-profile', username: novoPerfil }, 'Perfil adicionado à dublagem.');
                    setNovoPerfil('');
                  }}
                >
                  Adicionar perfil
                </button>
              </div>
              <ul className="list">
                {st.perfis.map((p) => (
                  <li key={p.id} className="item">
                    <span>
                      <b>@{p.username}</b>{' '}
                      <span className={p.enabled ? 'badge ok' : 'badge'}>{p.enabled ? 'monitorando' : 'pausado'}</span>
                      {p.note && <small>{p.note}</small>}
                    </span>
                    <span>
                      <a className="btn ghost" href={`https://www.instagram.com/${p.username}/`} target="_blank" rel="noreferrer">Ver perfil ↗</a>{' '}
                      <button
                        className="btn ghost"
                        onClick={() => act({ action: 'toggle-profile', id: p.id, enabled: !p.enabled }, p.enabled ? 'Perfil pausado.' : 'Perfil ativado.')}
                      >
                        {p.enabled ? 'Pausar' : 'Ativar'}
                      </button>{' '}
                      <button
                        className="btn ghost"
                        onClick={() => {
                          if (window.confirm(`Remover @${p.username} da dublagem?`)) {
                            void act({ action: 'remove-profile', id: p.id }, 'Perfil removido.');
                          }
                        }}
                      >
                        Remover
                      </button>
                    </span>
                  </li>
                ))}
                {st.perfis.length === 0 && <li className="item">Nenhum perfil na lista. Adicione um @ acima.</li>}
              </ul>
            </div>
          )}

          {st && secao === 'videos' && (
            <div className="panel">
              <h2>🎬 Vídeos da biblioteca</h2>
              <p>Escolha um vídeo e toque em <b>🎙 Dublar</b>. Leva alguns minutos e usa centavos do saldo da OpenAI. O vídeo dublado aparece no próprio card e entra na fila de postagem.</p>
              <div className="chips">
                {([
                  ['todos', 'Todos'],
                  ['pendentes', 'Ainda não dublados'],
                  ['dublados', 'Dublados'],
                  ['postados', 'Postados'],
                ] as const).map(([id, label]) => (
                  <button key={id} className={filtro === id ? 'chip on' : 'chip'} onClick={() => setFiltro(id)}>{label}</button>
                ))}
                <input
                  type="text"
                  placeholder="Buscar por @ ou legenda"
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                  style={{ minWidth: 200 }}
                />
              </div>
              {videosFiltrados.length === 0 && (
                <p>Nenhum vídeo aqui ainda. Quando um perfil monitorado postar e o vídeo for baixado, ele aparece nesta lista.</p>
              )}
              <ul className="list">{videosFiltrados.map((v) => videoItem(v))}</ul>
            </div>
          )}

          {st && secao === 'fila' && (
            <>
              <div className="panel">
                <h2>📤 Fila de postagem — @{st.destino}</h2>
                <p>
                  Vídeos dublados aguardando postagem, no ritmo de <b>{set?.dubPostsPerDay} por dia</b> para
                  aquecer a conta sem travar o alcance.
                </p>
                <p className="muted">
                  <span className="badge warn">postagem automática em preparação</span>{' '}
                  Por enquanto: baixe o vídeo dublado, poste em @{st.destino} e toque em
                  <b> Marcar postado</b> colando o link do reel. Quando a postagem automática ligar,
                  esta fila posta sozinha no ritmo escolhido.
                </p>
                {fila.length === 0 && <p>Nenhum vídeo aguardando. Duble um vídeo na aba Vídeos e ele entra aqui.</p>}
                <ul className="list">
                  {fila.map((v, i) =>
                    videoItem(
                      v,
                      <small>
                        <b>{i + 1}º da fila</b> · previsão: {i < (set?.dubPostsPerDay ?? 1) ? 'hoje' : `em ${Math.floor(i / (set?.dubPostsPerDay ?? 1))} dia(s)`}
                      </small>,
                    ),
                  )}
                </ul>
              </div>
              <div className="panel">
                <h2>✅ Já postados</h2>
                {postados.length === 0 && <p className="muted">Nenhum vídeo postado ainda.</p>}
                <ul className="list">{postados.map((v) => videoItem(v))}</ul>
              </div>
            </>
          )}

          {st && secao === 'configuracoes' && set && (
            <div className="panel">
              <h2>⚙️ Configurações da dublagem automática</h2>
              <p>Ligue ou desligue cada etapa do ciclo. As escolhas ficam salvas.</p>
              {toggle(
                '⬇ Baixar vídeos novos automaticamente',
                'Vídeo novo dos perfis monitorados entra sozinho na biblioteca.',
                set.dubAutoDownload,
                (v) => act({ action: 'settings', dubAutoDownload: v }, 'Configuração salva.'),
                'em preparação',
              )}
              {toggle(
                '🎙 Dublar automaticamente',
                'Vídeo baixado já é dublado sozinho (centavos do saldo OpenAI por vídeo).',
                set.dubAutoDub,
                (v) => act({ action: 'settings', dubAutoDub: v }, 'Configuração salva.'),
                'em preparação',
              )}
              {toggle(
                '📤 Postar automaticamente',
                `Vídeo dublado posta sozinho em @${st.destino}, respeitando o ritmo abaixo.`,
                set.dubAutoPost,
                (v) => act({ action: 'settings', dubAutoPost: v }, 'Configuração salva.'),
                'em preparação',
              )}
              <div className="toggle">
                <span>
                  <b>Ritmo de postagem</b>
                  <small>Quantos vídeos por dia saem da fila. Conta nova: 1 por dia no começo.</small>
                </span>
                <select
                  value={set.dubPostsPerDay}
                  onChange={(e) => act({ action: 'settings', dubPostsPerDay: Number(e.target.value) }, 'Ritmo salvo.')}
                  aria-label="Vídeos por dia"
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>{n} por dia</option>
                  ))}
                </select>
              </div>
              <div className="toggle">
                <span>
                  <b>Conta de destino (Instagram)</b>
                  <small>Só Instagram por enquanto — sem TikTok nem Facebook.</small>
                </span>
                <span className="row" style={{ margin: 0 }}>
                  <input
                    type="text"
                    value={destinoEdit ?? st.destino}
                    onChange={(e) => setDestinoEdit(e.target.value)}
                    style={{ minWidth: 200 }}
                    aria-label="@ de destino"
                  />
                  <button
                    className="btn"
                    onClick={async () => {
                      await act({ action: 'settings', dubDestination: destinoEdit ?? st.destino }, 'Destino salvo.');
                      setDestinoEdit(null);
                    }}
                  >
                    Salvar
                  </button>
                </span>
              </div>
              <p className="muted" style={{ marginTop: 14 }}>
                Status: chave OpenAI {cfg?.openaiConfigurada ? 'ligada ✅' : 'não ligada'} ·
                sistema {cfg?.pronta ? 'pronto para dublar ✅' : 'faltando configuração'} ·
                postagem automática em preparação (ainda não posta sozinha).
              </p>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
