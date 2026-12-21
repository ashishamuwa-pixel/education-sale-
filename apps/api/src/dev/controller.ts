import type { Context } from 'hono';
import { SignJWT } from 'jose';
import { z } from 'zod';
import { getPool } from '../db';
import { env } from '../env';
import { ApiError, UUID, ok } from '../http';

/**
 * Development sign-in: pick a SAMPLE person and get a token for them. Only when DEV_LOGIN=1, never in production, and only for
 * people marked as sample data, so a real account can never be reached this way. It answers 404 otherwise, as if it did not exist.
 */
/** Reads with the plain connection (not a role): service_role has no rights on profiles, and this stays closed unless DEV_LOGIN is on. */
const enabled = () => env().DEV_LOGIN && process.env.NODE_ENV !== 'production';

export const dev = {
  people: async (c: Context) => {
    if (!enabled()) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    const rows = await getPool().query(
      `select p.id, p.full_name, p.role, b.name as business from public.profiles p join public.businesses b on b.id = p.business_id
       where p.is_sample and p.status = 'active' order by case p.role when 'admin' then 1 when 'manager' then 2 else 3 end, p.full_name`).then((r) => r.rows);
    return ok(c, rows.map((r) => ({ id: r.id, name: r.full_name, role: r.role, business: r.business })));
  },
  token: async (c: Context) => {
    if (!enabled()) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    const b = z.object({ userId: z.string().regex(UUID) }).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', 'Pick a person', 'userId');
    const found = await getPool().query(`select 1 from public.profiles where id = $1 and is_sample and status = 'active'`, [b.data.userId]).then((r) => r.rowCount);
    if (!found) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    const secret = env().SUPABASE_JWT_SECRET;
    if (!secret) throw new ApiError(404, 'NOT_FOUND', 'Not found');   // development tokens are shared-secret tokens
    const jwt = new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'HS256' }).setSubject(b.data.userId).setAudience('authenticated').setIssuedAt().setExpirationTime('8h');
    if (env().SUPABASE_URL) jwt.setIssuer(`${env().SUPABASE_URL}/auth/v1`);
    const token = await jwt.sign(new TextEncoder().encode(secret));
    return ok(c, { token });
  },
};
