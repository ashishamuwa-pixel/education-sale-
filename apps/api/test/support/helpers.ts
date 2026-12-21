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
  new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'HS256' }).setSubject(userId).setAudience('authenticated').setExpirationTime('1h')
    .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET!));

export const api = async (userId: string, method: string, path: string, body?: unknown) =>
  app.request(`/api/v1${path}`, {
    method, headers: { Authorization: `Bearer ${await token(userId)}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });

export const leadsOf = (businessId: string) =>
  admin.query(`select * from public.leads where business_id = $1 order by created_at`, [businessId]).then((r) => r.rows);

// ── Automation journeys ──
import { MockEngine, type Clock } from '../../src/engine/mock/engine';
import { dispatchHandoffs } from '../../src/engine/dispatcher';
import { setEngineForTests } from '../../src/engine';
import type { ScenarioName } from '../../src/engine/mock/scenarios';
import type { Scenario } from '../../src/engine/mock/scenarios';

/** India time written the way people read it. */
export const ist = (s: string) => new Date(s + '+05:30');
export class FakeClock implements Clock {
  constructor(public t: Date) {}
  now() { return new Date(this.t); }
  set(d: Date) { this.t = d; }
}

let phoneSeq = 0;
export const nextPhone = () => `9${String(7000000 + ++phoneSeq + Math.floor(Math.random() * 1000) * 1000).padStart(9, '0')}`.slice(0, 10);

export interface Journey { w: World; clock: FakeClock; engine: MockEngine; leadId: string; phone: string; run: (until: Date) => Promise<void>; at: (s: string) => Date }

/** Starts the app's own flow: a lead is POSTed to the capture endpoint, handed to the mock engine, and the clock is moved by `run`. */
export async function startJourney(w: World, scenario: ScenarioName | Scenario, startIST: string, body: Record<string, unknown> = {}): Promise<Journey> {
  const clock = new FakeClock(ist(startIST));
  const engine = new MockEngine(clock);
  setEngineForTests(engine);
  // Other tests leave hand-offs waiting, and a worker claims the oldest first: park them so this journey's own goes straight through.
  await admin.query(`update public.engine_handoffs set status = 'sent', sent_at = now() where status in ('pending', 'sending')`);
  const phone = nextPhone();
  await engine.presetScenario('+91' + phone, scenario);
  const res = await post(w.source, { name: 'Journey Lead', phone, course: 'CA', language: 'English', ...body });
  if (res.status !== 202) throw new Error('capture failed ' + res.status);
  const leadId = (await admin.query<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2`, [w.businessId, '+91' + phone])).rows[0]!.id;
  await dispatchHandoffs(engine);
  const run = async (until: Date) => { clock.set(until); await dispatchHandoffs(engine); await engine.runDue(); };
  return { w, clock, engine, leadId, phone, run, at: ist };
}

export const q = <T = any>(sql: string, args: unknown[] = []) => admin.query(sql, args).then((r) => r.rows as T[]);
export const leadRow = (id: string) => q(`select * from public.leads where id = $1`, [id]).then((r) => r[0]);
export const msgs = (id: string) => q(`select direction, template, body, meta, at, sender, simulated from public.messages where lead_id = $1 order by at, created_at`, [id]);
export const calls = (id: string) => q(`select * from public.ai_calls where lead_id = $1 order by attempt`, [id]);
export const timeline = (id: string) => q(`select kind, title, actor_name, at from public.timeline_events where lead_id = $1 order by at, id`, [id]);
