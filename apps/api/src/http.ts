import type { Context } from 'hono';

export class ApiError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503, public code: string, message: string, public field?: string) { super(message); }
}
export const ok = <T>(c: Context, data: T, status: 200 | 201 | 202 = 200) => c.json({ success: true as const, data }, status);
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A database error code from one of our functions -> a friendly API error. */
export function fromDb(e: unknown, what: string): Error {
  const err = e as { code?: string; message?: string };
  if (err.code === '42501') return new ApiError(403, 'FORBIDDEN', err.message ?? 'Not allowed');
  if (err.code === '54000') return new ApiError(429, 'RATE_LIMITED', err.message ?? 'Slow down');
  if (err.code === '40001') return new ApiError(409, 'CONFLICT', err.message ?? 'Changed by someone else');
  if (err.code === '22023') return new ApiError(422, 'INVALID', err.message ?? 'Invalid');
  return new Error(`${what} failed: ${err.code ?? err.message}`);
}
