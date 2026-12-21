import pg from 'pg';
import { env } from './env';

let pool: pg.Pool | undefined;
export const getPool = () => {
  if (!pool) {
    // A database that cannot be reached must fail within seconds with a readable error in the log, not leave every screen waiting forever.
    pool = new pg.Pool({ connectionString: env().DATABASE_URL, max: 10, connectionTimeoutMillis: 10_000 });
    // An idle connection the database closed must not crash the server: the pool replaces it on the next query.
    pool.on('error', (e) => console.error(JSON.stringify({ level: 'error', message: 'idle database connection lost: ' + e.message })));
  }
  return pool;
};
export const closePool = async () => { await pool?.end(); pool = undefined; };

export type Tx = pg.PoolClient;

/**
 * Runs `fn` in one transaction as a database role, the way PostgREST does, so row level security stays the boundary:
 *  - "service_role": the capture path, after the API has checked the source secret.
 *  - "authenticated": a signed-in person; their token's claims are set so auth.uid() works inside policies and functions.
 */
async function withRole<T>(role: 'service_role' | 'authenticated', claims: Record<string, unknown> | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await getPool().connect();
  try {
    await tx.query('begin');
    await tx.query(`set local role ${role}`);
    if (claims) await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    const out = await fn(tx);
    await tx.query('commit');
    return out;
  } catch (e) {
    await tx.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    tx.release();
  }
}
export const asService = <T>(fn: (tx: Tx) => Promise<T>) => withRole('service_role', null, fn);
export const asCaller = <T>(claims: Record<string, unknown>, fn: (tx: Tx) => Promise<T>) => withRole('authenticated', claims, fn);
