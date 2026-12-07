import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE, accessKeyHash, isAuthenticatedCookie, keyMatches } from '@/lib/auth';

export const dynamic = 'force-dynamic';

// GET /api/auth — diz se a sessão atual já está autenticada.
export async function GET(req: NextRequest) {
  const authenticated = await isAuthenticatedCookie(
    req.cookies.get(AUTH_COOKIE)?.value,
  );
  return NextResponse.json({ authenticated });
}

// POST /api/auth { key } — valida a chave única e cria a sessão.
// Chave errada -> 401. Sem ACCESS_KEY configurado -> 503 (falha fechada).
export async function POST(req: NextRequest) {
  const hash = await accessKeyHash();
  if (!hash) {
    return NextResponse.json(
      { error: 'Chave de acesso não configurada no servidor.' },
      { status: 503 },
    );
  }
  const body = await req.json().catch(() => ({}));
  const key = typeof body?.key === 'string' ? body.key : '';
  if (!(await keyMatches(key))) {
    return NextResponse.json({ error: 'Chave incorreta.' }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(AUTH_COOKIE, hash, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
    secure: process.env.NODE_ENV === 'production',
  });
  return res;
}

// DELETE /api/auth — encerra a sessão (botão Sair).
export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(AUTH_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  return res;
}
