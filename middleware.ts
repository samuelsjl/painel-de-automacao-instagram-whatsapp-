import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE, isAuthenticatedCookie } from './lib/auth';

// Rotas públicas: tela de acesso e a API de autenticação.
const PUBLIC_PATHS = ['/acesso', '/api/auth'];

// Fora do bloqueio (não devolvem conteúdo do painel):
// - /api/check: chamado pelo Vercel Cron a cada 30 min, sem cookie —
//   devolve só contagens e registra a verificação.
// - POST /api/videos: alimentação do agente de verificação, que não tem
//   cookie de navegador — só recebe novos conteúdos, não devolve nada.
// - POST /api/whatsapp/incoming: webhook de mensagens recebidas
//   (captura automática entre grupos), sem cookie — o próprio
//   endpoint confere o segredo do webhook quando configurado e só
//   age em grupo marcado como origem de captura.
function isOpenApi(pathname: string, method: string): boolean {
  if (pathname === '/api/check') return true;
  if (pathname === '/api/videos' && method === 'POST') return true;
  if (pathname === '/api/whatsapp/incoming' && method === 'POST') return true;
  return false;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'))) {
    return NextResponse.next();
  }
  if (isOpenApi(pathname, req.method)) return NextResponse.next();
  if (pathname.startsWith('/_next/') || pathname === '/favicon.ico') {
    return NextResponse.next();
  }
  const authed = await isAuthenticatedCookie(
    req.cookies.get(AUTH_COOKIE)?.value,
  );
  if (authed) return NextResponse.next();
  if (pathname.startsWith('/api/')) {
    return NextResponse.json(
      { error: 'Acesso bloqueado. Informe a chave de acesso.' },
      { status: 401 },
    );
  }
  const url = req.nextUrl.clone();
  url.pathname = '/acesso';
  // Link direto da dublagem (/dublagem ou /?aba=dublagem) volta para
  // a sessão de dublagem depois do login, sem cair na tela inicial.
  if (pathname === '/dublagem' || req.nextUrl.searchParams.get('aba') === 'dublagem') {
    url.search = '?aba=dublagem';
  } else {
    url.search = '';
  }
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
