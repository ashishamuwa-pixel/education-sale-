import type { MiddlewareHandler } from 'hono';
import { ApiError } from './http';

/**
 * A small fixed-window limiter per key, in memory. Fine for one server; a shared limit across servers needs a shared store.
 * `keyOf` picks the key (for capture: the source id and the caller's address).
 */
export function rateLimit(limit: () => number, keyOf: (c: Parameters<MiddlewareHandler>[0]) => string): MiddlewareHandler {
  const hits = new Map<string, { n: number; resetAt: number }>();
  return async (c, next) => {
    const now = Date.now();
    const key = keyOf(c);
    const h = hits.get(key);
    if (!h || h.resetAt < now) hits.set(key, { n: 1, resetAt: now + 60_000 });
    else if (++h.n > limit()) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again in a minute');
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt < now) hits.delete(k);
    await next();
  };
}
