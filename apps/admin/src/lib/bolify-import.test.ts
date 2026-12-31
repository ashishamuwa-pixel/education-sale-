import { describe, expect, it } from 'vitest';
import { batches, BATCH_ROWS, readBolifyExport } from './bolify-import';

const csv = (...lines: string[]) => lines.join('\r\n');
describe('reading the Bolify export', () => {
  it('keeps only the columns the CRM uses and never the names', () => {
    const r = readBolifyExport(csv('first_name,last_name,phone_number,call_duration_in_sec,call_cost,created_at,call_sentiment,status,call_transcribe,meeting_notes,outcome',
      'Asha,Patil,+91 98765 43210,01:50,₹ 6.42,2030-01-07T05:30:00.000Z,WARM,Completed,"[{""type"":""gpt"",""text"":""Hi, there""}]","Notes\nline two",Done'));
    expect(r.error).toBeUndefined();
    expect(r.rows).toEqual([{ phone_number: '+91 98765 43210', call_duration_in_sec: '01:50', created_at: '2030-01-07T05:30:00.000Z', call_sentiment: 'WARM', status: 'Completed',
      call_transcribe: '[{"type":"gpt","text":"Hi, there"}]', meeting_notes: 'Notes\nline two', outcome: 'Done' }]);
    expect(JSON.stringify(r.rows)).not.toContain('Asha');
  });
  it('refuses a file that is not the export, an empty file and a file with no calls', () => {
    expect(readBolifyExport('name,phone\r\nA,1').error).toMatch(/Call Logs export/);
    expect(readBolifyExport('').error).toMatch(/empty/);
    expect(readBolifyExport('phone_number,created_at,status\r\n').error).toMatch(/no calls/);
  });
  it('skips blank lines and accepts headings in any case', () => {
    const r = readBolifyExport(csv('Phone_Number,Created_At,Status', '', '9876543210,2030-01-07T05:30:00Z,Failed', ',,'));
    expect(r.rows).toHaveLength(1);
  });
  it('splits a long file into small requests, in order', () => {
    const rows = Array.from({ length: BATCH_ROWS * 2 + 5 }, (_, i) => ({ phone_number: String(i) }));
    const b = batches(rows);
    expect(b.map((x) => x.rows.length)).toEqual([BATCH_ROWS, BATCH_ROWS, 5]); expect(b.map((x) => x.start)).toEqual([0, BATCH_ROWS, BATCH_ROWS * 2]);
  });
  it('starts a new request when the text gets long, even with few rows', () => {
    const big = { call_transcribe: 'x'.repeat(250_000) };
    expect(batches([big, big, big, big]).map((x) => x.rows.length)).toEqual([2, 2]);
  });
});
