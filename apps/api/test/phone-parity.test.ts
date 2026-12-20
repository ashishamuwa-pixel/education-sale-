import { afterAll, describe, expect, it } from 'vitest';
import { toE164 } from '@crm/shared';
import { admin } from './support/helpers';

afterAll(async () => { await admin.end(); });

// The SQL and TypeScript phone rules must agree on every one of these.
const samples = ['98765 43210', '+91 98765-43210', '09876543210', '919876543210', 'p:+919876543210', '(98765) 43210', '9876543210', '+971501234567',
  '00971501234567', '', '12345', '+911234567890', '5876543210', 'abc', '+0123456789', '+442071838750', '0044 20 7183 8750', '6000000000', '+91 5000000000',
  '98765432101', '+1 (415) 555-2671', '  9876543210  ', '+9198765', '00919876543210'];

describe('phone rules: SQL and TypeScript agree', () => {
  it.each(samples)('%j', async (raw) => {
    const sql = (await admin.query<{ p: string | null }>('select private.normalize_phone($1) as p', [raw])).rows[0]!.p;
    expect(sql).toBe(toE164(raw));
  });
});
