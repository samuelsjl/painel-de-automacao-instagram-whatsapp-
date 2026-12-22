'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

const CSS = `
.lockwrap{max-width:460px;margin:0 auto;padding:48px 16px 64px}
.lockhero{border-radius:28px;padding:28px 24px;background:linear-gradient(120deg,#25D366,#128C7E 35%,#833AB4 65%,#E1306C 85%,#F77737);background-size:200% 200%;animation:hero 9s ease infinite;box-shadow:0 24px 60px rgba(0,0,0,.45)}
@keyframes hero{0%,100%{background-position:0% 50%}50%{background-position:100% 50%}}
.lockhero h1{margin:0;font-size:26px;line-height:1.15}
.lockhero p{margin:8px 0 0;opacity:.95}
.lockpanel{background:rgba(10,20,16,.72);border:1px solid rgba(255,255,255,.16);border-radius:20px;padding:24px 20px;margin-top:18px;backdrop-filter:blur(6px)}
.lockpanel h2{margin:0 0 6px;font-size:19px}
.lockpanel p{margin:6px 0 14px;color:#cfe0d8;line-height:1.5}
.lockpanel input{width:100%;font-size:20px;text-align:center;letter-spacing:6px}
.lockpanel .btn{width:100%;margin-top:12px}
.err{color:#ffb4b4;margin:10px 0 0}
`;

export default function Acesso() {
  const router = useRouter();
  const [key, setKey] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);

  // Preserva a aba do link direto (ex.: /?aba=dublagem) após o login.
  const destino = () => {
    const aba = new URLSearchParams(window.location.search).get('aba');
    if (aba === 'dublagem') return '/dublagem';
    return aba ? `/?aba=${encodeURIComponent(aba)}` : '/';
  };

  useEffect(() => {
    fetch('/api/auth')
      .then((r) => r.json())
      .then((d) => {
        if (d.authenticated) router.replace(destino());
      })
      .catch(() => {});
  }, [router]);

  const entrar = async () => {
    setErr('');
    setLoading(true);
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Chave incorreta.');
      router.replace(destino());
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Chave incorreta.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="lockwrap">
      <style>{CSS}</style>
      <section className="lockhero">
        <h1>Painel de Automação Instagram → WhatsApp</h1>
        <p>Uso exclusivo. Acesso restrito por chave.</p>
      </section>
      <section className="lockpanel">
        <h2>Acesso ao painel</h2>
        <p>Digite a chave de acesso para entrar no sistema.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (key.trim()) entrar();
          }}
        >
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            placeholder="••••"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            aria-label="Chave de acesso"
            autoFocus
          />
          <button className="btn" type="submit" disabled={loading || !key.trim()}>
            {loading ? 'Verificando…' : 'Entrar'}
          </button>
        </form>
        {err && <p className="err">{err}</p>}
      </section>
    </main>
  );
}
