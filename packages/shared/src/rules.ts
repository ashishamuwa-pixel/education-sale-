import type { StageId, Temperature } from './stages';

/** What the engine tells us about a finished call. Whatever a real engine or Bolify sends is mapped onto these by its adapter. */
export const CALL_OUTCOMES = ['interested_now', 'interested_later', 'callback', 'not_interested', 'wrong_number', 'unclear'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];
export const CALL_STATUSES = ['answered', 'not_answered', 'failed'] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

export interface CallScore { temperature: Temperature | null; moveTo: StageId | null }

/**
 * Scoring a call (one place, one table):
 *   interested_now  -> Hot,  moves to Qualified, counsellor is told at once
 *   interested_later, callback -> Warm, moves to Qualified
 *   not_interested, unclear    -> Cool, moves to Nurture
 *   wrong_number               -> Cool, moves to Lost (no one to follow up)
 * A call that was not answered (or failed) scores nothing and moves nothing.
 */
export function scoreCall(status: CallStatus, outcome: CallOutcome | undefined): CallScore {
  if (status !== 'answered') return { temperature: null, moveTo: null };
  switch (outcome) {
    case 'interested_now': return { temperature: 'hot', moveTo: 'qualified' };
    case 'interested_later':
    case 'callback': return { temperature: 'warm', moveTo: 'qualified' };
    case 'wrong_number': return { temperature: 'cool', moveTo: 'lost' };
    case 'not_interested':
    case 'unclear':
    default: return { temperature: 'cool', moveTo: 'nurture' };
  }
}

export type ReplyIntent = 'confirm' | 'change' | 'other';
const DIGITS: Record<string, string> = { '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' };

/** "1" confirms the offered slot, "2" asks to change it. Anything else is a normal reply. Devanagari and full-width digits count. */
export function interpretReply(text: string): ReplyIntent {
  const t = text.normalize('NFKC').trim().replace(/[०-९]/g, (d) => DIGITS[d]!).replace(/[.!)\s]+$/g, '').replace(/^[(\s]+/, '');
  if (t === '1') return 'confirm';
  if (t === '2') return 'change';
  return 'other';
}

/** Stages the automation may move a lead out of. It never touches Counselling booked, Admitted or Lost on its own. */
export const AUTOMATION_MAY_MOVE_FROM: StageId[] = ['new_lead', 'ai_calling', 'nurture', 'qualified'];
