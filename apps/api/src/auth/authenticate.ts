import type { MiddlewareHandler } from 'hono';
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { env } from '../env';
import { ApiError } from '../http';

export type Caller = { claims: Record<string, unknown>; userId: string };
declare module 'hono' { interface ContextVariableMap { caller: Caller } }

/** Public keys of a public-key Supabase project, fetched from its own address and cached (with a pause between re-fetches). */
let keys: JWTVerifyGetKey | undefined;
const projectKeys = (): JWTVerifyGetKey => (keys ??= createRemoteJWKSet(new URL(`${env().SUPABASE_URL}/auth/v1/.well-known/jwks.json`), { timeoutDuration: 5000, cooldownDuration: 30_000 }));
export const setKeysForTests = (k: JWTVerifyGetKey | undefined) => { keys = k; };

/**
 * Checks a Supabase access token. The way it is checked is chosen by the algorithm the token itself names, but only these two ways are allowed,
 * and each uses only its own kind of key (a shared secret never checks a key-pair token, nor the reverse):
 *   HS256        -> the shared secret (SUPABASE_JWT_SECRET)
 *   ES256, RS256 -> the project's public keys (SUPABASE_URL)
 * The token must be for the "authenticated" audience, unexpired, have a subject, and (when SUPABASE_URL is set) come from that project.
 */
export async function verifyAccessToken(token: string): Promise<JWTPayload> {
  const e = env();
  const alg = decodeProtectedHeader(token).alg;
  const rules = { audience: 'authenticated', clockTolerance: 5, ...(e.SUPABASE_URL ? { issuer: `${e.SUPABASE_URL}/auth/v1` } : {}) };
  let payload: JWTPayload;
  if (alg === 'HS256') {
    if (!e.SUPABASE_JWT_SECRET) throw new Error('shared-secret tokens are not accepted here');
    ({ payload } = await jwtVerify(token, new TextEncoder().encode(e.SUPABASE_JWT_SECRET), { ...rules, algorithms: ['HS256'] }));
  } else if (alg === 'ES256' || alg === 'RS256') {
    if (!e.SUPABASE_URL && !keys) throw new Error('public-key tokens are not accepted here');
    ({ payload } = await jwtVerify(token, projectKeys(), { ...rules, algorithms: [alg] }));
  } else throw new Error('unsupported algorithm');
  if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('no subject');
  return payload;
}

/** Signed-in routes: the Supabase access token is checked here; the database then applies the person's own permissions. */
export const authenticate: MiddlewareHandler = async (c, next) => {
  const token = c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!token) throw new ApiError(401, 'UNAUTHORIZED', 'Sign in first');
  try {
    const payload = await verifyAccessToken(token);
    c.set('caller', { claims: payload as Record<string, unknown>, userId: payload.sub! });
  } catch {
    throw new ApiError(401, 'UNAUTHORIZED', 'Sign in again');
  }
  await next();
};
