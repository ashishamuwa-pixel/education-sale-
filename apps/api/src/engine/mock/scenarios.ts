import { createHash } from 'node:crypto';
import type { CallOutcome } from '@crm/shared';

export type ReplyScenario = 'confirm' | 'change_then_confirm' | 'engages' | 'replies_after_day_7' | 'silent';
/** What the mock engine will do with one lead. `answersOnAttempt: null` means it never picks up. */
export interface Scenario { answersOnAttempt: number | null; outcome: CallOutcome; reply: ReplyScenario }

export const SCENARIOS = {
  hot_confirms: { answersOnAttempt: 1, outcome: 'interested_now', reply: 'confirm' },
  warm_changes_slot: { answersOnAttempt: 1, outcome: 'interested_later', reply: 'change_then_confirm' },
  warm_engages: { answersOnAttempt: 1, outcome: 'callback', reply: 'engages' },
  answers_second_try: { answersOnAttempt: 2, outcome: 'interested_later', reply: 'confirm' },
  never_answers: { answersOnAttempt: null, outcome: 'unclear', reply: 'silent' },
  cool_silent: { answersOnAttempt: 1, outcome: 'not_interested', reply: 'silent' },
  silent_to_close: { answersOnAttempt: 1, outcome: 'unclear', reply: 'silent' },
  replies_midway: { answersOnAttempt: 1, outcome: 'interested_later', reply: 'replies_after_day_7' },
  wrong_number: { answersOnAttempt: 1, outcome: 'wrong_number', reply: 'silent' },
} as const satisfies Record<string, Scenario>;
export type ScenarioName = keyof typeof SCENARIOS;

const WEIGHTED: [ScenarioName, number][] = [['hot_confirms', 15], ['warm_changes_slot', 10], ['warm_engages', 15], ['answers_second_try', 10], ['never_answers', 15],
  ['cool_silent', 15], ['silent_to_close', 10], ['replies_midway', 5], ['wrong_number', 5]];

/** Reproducible "randomness": the same lead and salt always give the same number in [0, 1). */
export function seeded(leadId: string, salt: string): number {
  return createHash('sha1').update(leadId + ':' + salt).digest().readUInt32BE(0) / 2 ** 32;
}

export function defaultScenario(leadId: string): Scenario {
  const total = WEIGHTED.reduce((a, [, w]) => a + w, 0);
  let x = seeded(leadId, 'scenario') * total;
  for (const [name, w] of WEIGHTED) { if ((x -= w) < 0) return SCENARIOS[name]; }
  return SCENARIOS.hot_confirms;
}
