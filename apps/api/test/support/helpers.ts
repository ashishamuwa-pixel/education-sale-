import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import pg from 'pg';
import { createApp } from '../../src/app';
import { hashSecret, newSecret } from '../../src/capture/secret';

export const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
export const app = createApp();

export type Role = 'admin' | 'manager' | 'counsellor';
export interface World {
  businessId: string;
  people: Record<string, { id: string; role: Role }>;
  courses: Record<string, string>;
  source: { id: string; secret: string };
}

/** A fresh business with people, courses and a website-form source. Every test file builds its own, so tests never share rows. */
export async function makeWorld(opts: { counsellors?: number; maxOpen?: number; rule?: 'round_robin' | 'manual' } = {}): Promise<World> {
  const business = await admin.query<{ id: string }>(
    `insert into public.businesses (name, max_open_leads, assignment_rule, is_sample) values ($1, $2, $3, true) returning id`,
    ['Test academy ' + randomUUID().slice(0, 6), opts.maxOpen ?? 50, opts.rule ?? 'round_robin']);
  const businessId = business.rows[0]!.id;
  const people: World['people'] = {};
  const mk = async (key: string, role: Role) => {
    const id = randomUUID();
    await admin.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${key}-${id.slice(0, 6)}@example.test`]);
    await admin.query(`insert into public.profiles (id, business_id, full_name, role, is_sample) values ($1, $2, $3, $4, true)`, [id, businessId, `Sample ${key}`, role]);
    people[key] = { id, role };
  };
  await mk('admin', 'admin');
  await mk('manager', 'manager');
  for (let i = 1; i <= (opts.counsellors ?? 3); i++) await mk(`c${i}`, 'counsellor');
  const courses: World['courses'] = {};
  for (const [code, name, aliases] of [['CA', 'CA', ['chartered accountancy']], ['CLAT', 'CLAT and AILET', ['clat', 'ailet']], ['ACCA', 'ACCA', []]] as const) {
    const r = await admin.query<{ id: string }>(
      `insert into public.courses (business_id, code, name, aliases, is_sample) values ($1, $2, $3, $4, true) returning id`, [businessId, code, name, aliases]);
    courses[code] = r.rows[0]!.id;
  }
  const secret = newSecret();
  const s = await admin.query<{ id: string }>(
    `insert into public.lead_sources (business_id, kind, label, secret_hash, is_sample) values ($1, 'website_form', 'Website form', $2, true) returning id`,
    [businessId, hashSecret(secret)]);
  return { businessId, people, courses, source: { id: s.rows[0]!.id, secret } };
}

export async function addSource(w: World, kind: string, label: string) {
  const secret = newSecret();
  const r = await admin.query<{ id: string }>(
    `insert into public.lead_sources (business_id, kind, label, secret_hash, is_sample) values ($1, $2, $3, $4, true) returning id`, [w.businessId, kind, label, hashSecret(secret)]);
  return { id: r.rows[0]!.id, secret };
}

export const post = (src: { id: string; secret: string }, body: unknown, secret = src.secret) =>
  app.request(`/api/v1/capture/${src.id}`, {
    method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

export const token = (userId: string) =>
  new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'HS256' }).setSubject(userId).setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET!));

export const api = async (userId: string, method: string, path: string, body?: unknown) =>
  app.request(`/api/v1${path}`, {
    method, headers: { Authorization: `Bearer ${await token(userId)}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });

export const leadsOf = (businessId: string) =>
  admin.query(`select * from public.leads where business_id = $1 order by created_at`, [businessId]).then((r) => r.rows);
