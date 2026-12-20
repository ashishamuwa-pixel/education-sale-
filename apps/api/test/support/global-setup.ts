import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/** Rebuilds the test database from the migrations once per run. Needs a local Postgres (see docs/backend.md). */
export default function setup() {
  const root = join(import.meta.dirname, '../../../..');
  execFileSync('npx', ['tsx', join(root, 'scripts/db-reset.ts')], {
    cwd: root, stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: 'postgres://crm_test:crm_test@127.0.0.1:5432/crm_test' },
  });
}
