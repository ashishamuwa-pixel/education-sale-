/**
 * SAMPLE DATA for local development and demos. Every row is flagged is_sample = true and the screens label it "Sample data".
 * It makes: a sample business, people, the course list from the brief (names only: no fees, no batch dates, no counts),
 * and the five lead sources. It prints each source's secret once. Refuses a non-local database.
 * Run: DATABASE_URL=... CAPTURE_SECRET=... npm run db:seed
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { hashSecret, newSecret } from '../apps/api/src/capture/secret';
import { SOURCES } from '../packages/shared/src/domain';

const url = process.env.DATABASE_URL ?? 'postgres://crm_test:crm_test@127.0.0.1:5432/crm_dev';
if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('seed-sample only runs against a local database');
process.env.CAPTURE_SECRET ??= 'dev-only-capture-secret-dev-only-capture-secret';

const COURSES: [code: string, name: string, aliases: string[]][] = [
  ['CA', 'CA', ['chartered accountancy', 'ca foundation', 'ca inter', 'ca final']],
  ['CS', 'CS', ['company secretary']],
  ['CMA-IN', 'CMA India', ['cma', 'cost accountancy']],
  ['ACCA', 'ACCA', []],
  ['CFA', 'CFA', []],
  ['CPA', 'US CPA', ['cpa']],
  ['CMA-US', 'CMA USA', ['us cma']],
  ['CUET', 'CUET', []],
  ['CLAT', 'CLAT and AILET', ['clat', 'ailet']],
  ['IPMAT', 'IPMAT and JIPMAT', ['ipmat', 'jipmat']],
  ['COMM', '11th and 12th Commerce', ['11th commerce', '12th commerce', '11th', '12th', 'commerce']],
];

const db = new pg.Client({ connectionString: url });
await db.connect();
await db.query('begin');
const b = (await db.query<{ id: string }>(`insert into public.businesses (name, is_sample) values ('Sample business (sample data)', true) returning id`)).rows[0]!.id;
for (const [key, name, role] of [['admin', 'Sample admin', 'admin'], ['manager', 'Sample manager', 'manager'], ['c1', 'Sample counsellor 1', 'counsellor'],
  ['c2', 'Sample counsellor 2', 'counsellor'], ['c3', 'Sample counsellor 3', 'counsellor']] as const) {
  const id = randomUUID();
  await db.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${key}@sample.invalid`]);
  await db.query(`insert into public.profiles (id, business_id, full_name, role, is_sample) values ($1, $2, $3, $4, true)`, [id, b, name, role]);
}
let order = 0;
for (const [code, name, aliases] of COURSES) {
  await db.query(`insert into public.courses (business_id, code, name, aliases, sort_order, is_sample) values ($1, $2, $3, $4, $5, true)`, [b, code, name, aliases, order++]);
}
const base = `http://localhost:${process.env.PORT ?? 8787}`;
console.log('Sample business', b, '\n');
for (const s of SOURCES) {
  const secret = newSecret();
  const id = (await db.query<{ id: string }>(
    `insert into public.lead_sources (business_id, kind, label, secret_hash, is_sample) values ($1, $2, $3, $4, true) returning id`, [b, s.id, s.label, hashSecret(secret)])).rows[0]!.id;
  console.log(s.id === 'csv_import' ? `${s.label}: import through the app (no posting address)` : `${s.label}\n  POST ${base}/api/v1/capture/${id}\n  Authorization: Bearer ${secret}`);
}
await db.query('commit');
await db.end();
