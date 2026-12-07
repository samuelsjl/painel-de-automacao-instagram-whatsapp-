// Chave única de acesso ao painel (uso exclusivo, sem login por e-mail/senha
// e sem cadastro de usuários).
//
// O valor da chave vive SOMENTE na variável de ambiente ACCESS_KEY (Vercel)
// — nunca em código, README, página ou logs. O cookie de sessão guarda
// apenas o SHA-256 da chave, nunca a chave em si.
export const AUTH_COOKIE = 'painel_auth';

async function sha256Hex(text: string): Promise<string> {
  const data = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(data)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function accessKeyHash(): Promise<string | null> {
  const key = process.env.ACCESS_KEY || '';
  if (!key) return null;
  return sha256Hex(key);
}

export async function isAuthenticatedCookie(
  value: string | undefined,
): Promise<boolean> {
  if (!value) return false;
  const expected = await accessKeyHash();
  return expected !== null && value === expected;
}

export async function keyMatches(candidate: string): Promise<boolean> {
  const key = process.env.ACCESS_KEY || '';
  if (!key || !candidate) return false;
  return (await sha256Hex(candidate)) === (await sha256Hex(key));
}
