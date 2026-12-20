import { describe, expect, it } from 'vitest';
import { maskPhone, toE164 } from './phone';

describe('toE164', () => {
  it.each([
    ['98765 43210', '+919876543210'],
    ['+91 98765-43210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['p:+919876543210', '+919876543210'],
    ['(98765) 43210', '+919876543210'],
    [9876543210, '+919876543210'],
    ['+971501234567', '+971501234567'],
    ['00971501234567', '+971501234567'],
  ])('%s -> %s', (raw, want) => expect(toE164(raw)).toBe(want));

  it.each(['', '12345', '+911234567890', '5876543210', 'abc', null, undefined, '+0123456789'])('rejects %s', (raw) =>
    expect(toE164(raw)).toBeNull(),
  );
});

describe('maskPhone', () => {
  it('hides the middle of an Indian number', () => expect(maskPhone('+919876543210')).toBe('+91 98•• ••3210'));
  it('hides the middle of a foreign number', () => expect(maskPhone('+971501234567')).toBe('+97•• ••4567'));
});
