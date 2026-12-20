import { describe, expect, it } from 'vitest';
import { MAX_ROWS, parseCsv, readImport } from './csv';

describe('parseCsv', () => {
  it('reads plain rows, CRLF, and a missing final line break', () => {
    expect(parseCsv('a,b\r\n1,2\r\n3,4')).toEqual([['a', 'b'], ['1', '2'], ['3', '4']]);
    expect(parseCsv('a,b\n1,2\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('reads quoted cells with commas, doubled quotes and line breaks', () => {
    expect(parseCsv('a,b\n"x, y","say ""hi"""\n"line1\nline2",z')).toEqual([['a', 'b'], ['x, y', 'say "hi"'], ['line1\nline2', 'z']]);
  });
  it('drops a leading byte-order mark and finds semicolon or tab separators', () => {
    expect(parseCsv('\uFEFFname,phone\nA,1')[0]).toEqual(['name', 'phone']);
    expect(parseCsv('name;phone\nA;1')).toEqual([['name', 'phone'], ['A', '1']]);
    expect(parseCsv('name\tphone\nA\t1')).toEqual([['name', 'phone'], ['A', '1']]);
  });
  it('keeps empty cells and empty final cells', () => {
    expect(parseCsv('a,b,c\n1,,\n,,')).toEqual([['a', 'b', 'c'], ['1', '', ''], ['', '', '']]);
  });
});

describe('readImport', () => {
  it('maps common headings, ignores unknown ones and says which', () => {
    const r = readImport('Full Name,Mobile Number,Course Interested,Preferred Language,Source,E-mail\nAsha,98765 43210,CA,Hindi,Facebook,a@x.in');
    expect(r.rows).toEqual([{ name: 'Asha', phone: '98765 43210', email: 'a@x.in', course: 'CA', language: 'Hindi' }]);
    expect(r.ignored).toEqual(['Source']);
    expect(r.found).toEqual(['name', 'phone', 'email', 'course', 'language']);
  });
  it('skips blank rows but keeps the row numbers of the rest', () => {
    const r = readImport('name,phone\nA,1\n,\n\nB,2\n');
    expect(r.rows.map((x) => x.name)).toEqual(['A', 'B']);
    expect(r.fileRow).toEqual([1, 4]);
  });
  it('uses the first of two columns for the same field', () => {
    const r = readImport('phone,mobile\n111,222');
    expect(r.rows).toEqual([{ phone: '111' }]);
    expect(r.ignored).toEqual(['mobile']);
  });
  it('keeps a row that has only a phone, and a row with a missing phone for the server to report', () => {
    expect(readImport('name,phone\n,98765 43210\nNoPhone,').rows).toEqual([{ phone: '98765 43210' }, { name: 'NoPhone' }]);
  });
  it('explains an empty file, a missing phone column, no rows and too many rows', () => {
    expect(readImport('').error).toMatch(/empty/);
    expect(readImport('  \n ').error).toMatch(/empty/);
    expect(readImport('name,email\nA,a@x.in').error).toMatch(/Phone/);
    expect(readImport('name,phone\n').error).toMatch(/no rows/);
    const big = 'phone\n' + Array.from({ length: MAX_ROWS + 1 }, (_, i) => String(9000000000 + i)).join('\n');
    expect(readImport(big).error).toMatch(/at most 2000/);
    expect(readImport('phone\n' + Array.from({ length: MAX_ROWS }, (_, i) => String(9000000000 + i)).join('\n')).error).toBeUndefined();
  });
});
