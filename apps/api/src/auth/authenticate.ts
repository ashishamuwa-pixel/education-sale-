import type { MiddlewareHandler } from 'hono';
import { jwtVerify } from 'jose';
import { env } from '../env';
import { ApiError } from '../http';

export type Caller = { claims: Record<string, unknown>; userId: string };
declare module 'hono' { interface ContextVariableMap { caller: Caller } }

/** Signed-in routes: the Supabase access token (HS256) is checked here; the database then applies the person's own permissions. */
export const authenticate: MiddlewareHandler = async (c, next) => {
  const token = c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!token) throw new ApiError(401, 'UNAUTHORIZED', 'Sign in first');
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(env().SUPABASE_JWT_SECRET), { algorithms: ['HS256'] });
    if (typeof payload.sub !== 'string') throw new Error('no subject');
    c.set('caller', { claims: payload as Record<string, unknown>, userId: payload.sub });
  } catch {
    throw new ApiError(401, 'UNAUTHORIZED', 'Sign in again');
  }
  await next();
};
