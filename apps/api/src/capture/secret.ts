import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../env';

/** A new source secret: 32 random bytes as hex. Shown to the admin once; only its HMAC is stored. */
export const newSecret = () => randomBytes(32).toString('hex');

/** What the database stores for a secret. Needs CAPTURE_SECRET, so a copy of the database alone can't be replayed. */
export const hashSecret = (raw: string) => createHmac('sha256', env().CAPTURE_SECRET).update(raw).digest('hex');

/** Constant-time check of a presented secret against a stored hash. */
export function secretMatches(presented: string, storedHash: string): boolean {
  const a = Buffer.from(hashSecret(presented), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
