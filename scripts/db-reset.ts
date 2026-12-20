/** Drops and rebuilds the database from supabase/migrations. Local development and tests only: it refuses a non-local database. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

const url = process.env.DATABASE_URL ?? 'postgres://crm_test:crm_test@127.0.0.1:5432/crm_dev';
const target = new URL(url);
if (!['127.0.0.1', 'localhost'].includes(target.hostname)) throw new Error('db-reset only runs against a local database');
const dbName = target.pathname.slice(1);
const admin = new URL(url); admin.pathname = '/postgres';

const root = join(import.meta.dirname, '..');
const run = async () => {
  const a = new pg.Client({ connectionString: admin.toString() });
  await a.connect();
  await a.query(`drop database if exists "${dbName}" with (force)`);
  await a.query(`create database "${dbName}"`);
  await a.end();
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query(readFileSync(join(root, 'supabase/tests/shim.sql'), 'utf8'));
  for (const f of readdirSync(join(root, 'supabase/migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    await c.query(readFileSync(join(root, 'supabase/migrations', f), 'utf8'));
    console.log('applied', f);
  }
  await c.end();
};
run().catch((e) => { console.error(e); process.exit(1); });
