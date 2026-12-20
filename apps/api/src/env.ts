import { z } from 'zod';

/** Every secret and setting comes from the environment (see .env.example). Nothing is hard-coded. */
const schema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  /** Pepper for the per-source secrets: they are stored as HMAC-SHA256(CAPTURE_SECRET, secret). Change it and every source secret stops working. */
  CAPTURE_SECRET: z.string().min(32, 'CAPTURE_SECRET must be at least 32 characters'),
  /** Supabase project JWT secret: how the API checks a signed-in person's token. */
  SUPABASE_JWT_SECRET: z.string().min(32, 'SUPABASE_JWT_SECRET must be at least 32 characters'),
  PORT: z.coerce.number().int().default(8787),
  API_ALLOWED_ORIGINS: z.string().default(''),
  /** Captured-lead posts allowed per minute for one source and address. */
  CAPTURE_RATE_PER_MINUTE: z.coerce.number().int().min(1).default(120),
});
export type Env = z.infer<typeof schema>;

let cached: Env | undefined;
export function env(): Env {
  if (!cached) {
    const r = schema.safeParse(process.env);
    if (!r.success) throw new Error('Bad environment: ' + r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    cached = r.data;
  }
  return cached;
}
export const resetEnvForTests = () => { cached = undefined; };
