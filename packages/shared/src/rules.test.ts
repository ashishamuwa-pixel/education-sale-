import { describe, expect, it } from 'vitest';
import { interpretReply, scoreCall } from './rules';

describe('scoreCall', () => {
  it.each([
    ['answered', 'interested_now', 'hot', 'qualified'],
    ['answered', 'interested_later', 'warm', 'qualified'],
    ['answered', 'callback', 'warm', 'qualified'],
    ['answered', 'not_interested', 'cool', 'nurture'],
    ['answered', 'unclear', 'cool', 'nurture'],
    ['answered', 'wrong_number', 'cool', 'lost'],
    ['answered', undefined, 'cool', 'nurture'],
  ] as const)('%s + %s -> %s, %s', (status, outcome, temperature, moveTo) => expect(scoreCall(status, outcome)).toEqual({ temperature, moveTo }));
  it.each(['not_answered', 'failed'] as const)('%s scores nothing', (status) => expect(scoreCall(status, 'interested_now')).toEqual({ temperature: null, moveTo: null }));
});

describe('interpretReply', () => {
  it.each(['1', ' 1 ', '1.', '1!', '(1)', '१', '１'])('%j confirms', (t) => expect(interpretReply(t)).toBe('confirm'));
  it.each(['2', ' 2 ', '2.', '२', '２'])('%j asks to change', (t) => expect(interpretReply(t)).toBe('change'));
  it.each(['', 'yes', '12', '1 please', '3', 'one', 'Can you tell me the fees?', '0'])('%j is a normal reply', (t) => expect(interpretReply(t)).toBe('other'));
});
