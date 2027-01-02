import { z } from 'zod';

/** Every secret and setting comes from the environment (see .env.example). Nothing is hard-coded. */
const schema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  /** Pepper for the per-source secrets: they are stored as HMAC-SHA256(CAPTURE_SECRET, secret). Change it and every source secret stops working. */
  CAPTURE_SECRET: z.string().min(32, 'CAPTURE_SECRET must be at least 32 characters'),
  /**
   * How the API checks a signed-in person's token. Older Supabase projects sign with a shared secret (SUPABASE_JWT_SECRET, HS256);
   * newer ones sign with a key pair, whose public keys the API fetches from SUPABASE_URL (https://YOUR-PROJECT.supabase.co). Set whichever your project uses (both is fine).
   * When SUPABASE_URL is set, a token must also have been issued by that project.
   */
  SUPABASE_JWT_SECRET: z.string().min(32, 'SUPABASE_JWT_SECRET must be at least 32 characters').optional().or(z.literal('').transform(() => undefined)),
  SUPABASE_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)).transform((v) => v?.replace(/\/+$/, '')),
  /**
   * Lets the Team screen invite people and send password links. SERVER ONLY: it can do anything to your sign-in accounts, so never put it in the browser build,
   * a log or a chat. Without it the Team screen still lists and changes people, and says to use `npm run add-person` for invites. Needs SUPABASE_URL too.
   */
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional().or(z.literal('').transform(() => undefined)),
  /** Where the admin app lives. Invite and password-link emails point at ADMIN_URL/reset-password, which must be an allowed redirect address in Supabase. */
  ADMIN_URL: z.string().url().default('http://localhost:3000'),
  PORT: z.coerce.number().int().default(8787),
  /** "mock" simulates the automation engine (nothing real is called or sent). "live" posts each hand-off to the real engine (ENGINE_BASE_URL). "pull" keeps hand-offs for the automation team to collect from /api/v1/engine/handoffs. */
  ENGINE_MODE: z.enum(['mock', 'live', 'pull', 'bolify']).default('mock'),
  /** Bolify AI calling (only used when ENGINE_MODE=bolify). SERVER ONLY: the key must never reach the browser, a log or a chat. */
  BOLIFY_API_KEY: z.string().min(1).optional().or(z.literal('').transform(() => undefined)),
  BOLIFY_BASE_URL: z.string().url().refine((u) => u.startsWith('https://'), 'BOLIFY_BASE_URL must start with https://').default('https://api.bolifyai.com').or(z.literal('').transform(() => 'https://api.bolifyai.com')),
  BOLIFY_ASSISTANT_ID: z.string().min(1).optional().or(z.literal('').transform(() => undefined)),
  BOLIFY_DIALER_ID: z.string().min(1).optional().or(z.literal('').transform(() => undefined)),
  /** Authenticates Bolify's result callback (POST /api/v1/hooks/bolify). 32+ characters. Without it the callback refuses everything. */
  BOLIFY_WEBHOOK_SECRET: z.string().min(32).optional().or(z.literal('').transform(() => undefined)),
  /** How the phone number is sent: "e164" (+919876543210) or "national" (9876543210, India numbers only). Confirm against your Bolify account. */
  BOLIFY_PHONE_FORMAT: z.enum(['e164', 'national']).default('e164'),
  /** How long to wait for Bolify to answer a call request. */
  BOLIFY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(15_000),
  /** The key the automation team uses to collect hand-offs when ENGINE_MODE=pull (Authorization: Bearer ...). 32+ characters. */
  ENGINE_PULL_KEY: z.string().min(32).optional(),
  /** Signs and checks result webhooks from the engine (HMAC-SHA256). 32+ characters. Without it the webhook refuses everything. */
  ENGINE_WEBHOOK_SECRET: z.string().min(32).optional(),
  /** "mock" pretends to send what a person writes (nothing real is sent). "live" uses the real WhatsApp provider once its adapter is wired. */
  WHATSAPP_MODE: z.enum(['mock', 'live']).default('mock'),
  /** Meta WhatsApp Cloud API. SERVER ONLY: none of these may reach the browser, a log or a chat. The token is a permanent System User token; the number id is the "Phone number ID" (not the phone number). */
  WHATSAPP_API_TOKEN: z.string().min(1).optional().or(z.literal('').transform(() => undefined)),
  WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^[0-9]{5,30}$/, 'WHATSAPP_PHONE_NUMBER_ID is the number id from Meta (digits only)').optional().or(z.literal('').transform(() => undefined)),
  /** The app secret of the Meta app: checks that a webhook call really comes from Meta (X-Hub-Signature-256). Without it the WhatsApp webhook refuses everything. */
  WHATSAPP_APP_SECRET: z.string().min(16).optional().or(z.literal('').transform(() => undefined)),
  /** A text you make up (16+ characters) and type into Meta when you set up the webhook, so Meta can prove to us it is the one asking. */
  WHATSAPP_VERIFY_TOKEN: z.string().min(16).optional().or(z.literal('').transform(() => undefined)),
  WHATSAPP_API_VERSION: z.string().regex(/^v[0-9]{1,2}\.[0-9]$/, 'For example v21.0').default('v21.0').or(z.literal('').transform(() => 'v21.0')),
  /** "mock" pretends to send emails (nothing real is sent). "live" uses Resend, but only for an email the database cleared (switch on, address on the admin's test list, cap not used up). */
  EMAIL_MODE: z.enum(['mock', 'live']).default('mock'),
  /** The Resend API key. SERVER ONLY: it must never reach the browser, a log or a chat. */
  EMAIL_API_KEY: z.string().min(1).optional().or(z.literal('').transform(() => undefined)),
  /** The sender, on a domain you verified at Resend: "Name <name@yourdomain.com>" or just "name@yourdomain.com". */
  EMAIL_FROM: z.string().trim().regex(/^(?:[^<>\r\n@"]{1,80} <[^<>\s@"]+@[^<>\s@"]+\.[A-Za-z]{2,}>|[^<>\s@"]+@[^<>\s@"]+\.[A-Za-z]{2,})$/, 'Use "Name <name@yourdomain.com>" or "name@yourdomain.com"').optional().or(z.literal('').transform(() => undefined)),
  /** Where replies go, if not to the sender address. Optional. */
  EMAIL_REPLY_TO: z.string().trim().email().optional().or(z.literal('').transform(() => undefined)),
  /** Checks that a webhook call really comes from Resend (the signing secret of the webhook, it starts with whsec_). Without it the email webhook refuses everything. */
  EMAIL_WEBHOOK_SECRET: z.string().regex(/^whsec_[A-Za-z0-9+/=]{16,}$/, 'EMAIL_WEBHOOK_SECRET is the signing secret Resend shows for the webhook (it starts with whsec_)').optional().or(z.literal('').transform(() => undefined)),
  /** Your business name and postal address, at the end of every real email. Write \n for a new line. You supply the wording: the app does not invent it. Without it no real email is sent. */
  EMAIL_FOOTER_TEXT: z.string().trim().max(500).optional().or(z.literal('').transform(() => undefined)),
  /** Signs the short-lived address WhatsApp fetches a video from (HMAC-SHA256). 32+ characters. SERVER ONLY. Needs PUBLIC_API_URL too. Without both, no real video message is sent. */
  MEDIA_LINK_SECRET: z.string().min(32, 'MEDIA_LINK_SECRET must be at least 32 characters').optional().or(z.literal('').transform(() => undefined)),
  ENGINE_BASE_URL: z.string().url().optional(),
  ENGINE_API_KEY: z.string().min(1).optional(),
  /** Signs the unsubscribe link in every email (HMAC-SHA256). 32+ characters. SERVER ONLY. Without it the unsubscribe page answers "not set up". Change it and every old link stops working. */
  UNSUBSCRIBE_SECRET: z.string().min(32, 'UNSUBSCRIBE_SECRET must be at least 32 characters').optional().or(z.literal('').transform(() => undefined)),
  /** How often the worker sends pending hand-offs (and runs the mock engine's due steps). 0 turns the worker off. */
  WORKER_INTERVAL_MS: z.coerce.number().int().min(0).default(5000),
  /** The line in the screens' footer when the business has not set its own. */
  FOOTER_TEXT: z.string().max(200).default('Powered by AI Studio by Amuwa Corporation'),
  /** "1" lets a developer sign in as a SAMPLE person. Ignored in production. Never set it on a real deployment. */
  DEV_LOGIN: z.enum(['0', '1', 'true', 'false']).default('0').transform((v) => v === '1' || v === 'true'),
  API_ALLOWED_ORIGINS: z.string().default(''),
  /** The public address of this API (for example https://api.example.com), used only to show the full capture address on the Lead sources screen. Optional. */
  PUBLIC_API_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  /** Captured-lead posts allowed per minute for one source and address. */
  CAPTURE_RATE_PER_MINUTE: z.coerce.number().int().min(1).default(120),
}).refine((e) => e.SUPABASE_JWT_SECRET || e.SUPABASE_URL, { message: 'Set SUPABASE_JWT_SECRET (shared-secret projects) or SUPABASE_URL (public-key projects), or both', path: ['SUPABASE_JWT_SECRET'] });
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
