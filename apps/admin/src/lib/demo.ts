import { isInsideWindow } from '@crm/shared/schedule';
import { stageLabel, type StageId } from '@crm/shared/stages';
import { fmtDuration, OUTCOME_LABEL, sourceLabel } from './format';
import type { LeadProfile } from './types';

/** One row of the Live demo's step track. The track is worked out from what is on the lead (calls, messages, cycle, stage): nothing is stored for it. */
export type StepState = 'done' | 'active' | 'waiting' | 'skipped';
export interface TrackStep { id: string; label: string; state: StepState; detail: string; at: string | null }
export interface Track { steps: TrackStep[]; finished: boolean }

/** Once the flow has stopped, wait this long without any change before calling it over: the last message or reply can still be on its way. */
export const SETTLE_MS = 6_000;
export const isSettled = (finished: boolean, quietMs: number): boolean => finished && quietMs >= SETTLE_MS;

const FOLLOW_UP_DAYS = [1, 3, 7, 15, 21];
const TEMP_LABEL = { hot: 'Hot', warm: 'Warm', cool: 'Cool' } as const;
const CLOSE_LABEL: Record<string, string> = {
  silent: 'No reply, so the lead was closed', replied: 'The lead replied, so the follow-ups stopped',
  booked: 'Counselling was booked, so the follow-ups stopped', taken_over: 'A person took over, so the follow-ups stopped',
};
const list = (days: number[]) => (days.length === 1 ? `Day ${days[0]}` : `Days ${days.slice(0, -1).join(', ')} and ${days[days.length - 1]}`);

/** True once nothing more will happen on its own: the cycle has closed, or the lead has reached a stage that stops automation. */
export function isFinished(p: LeadProfile): boolean {
  const stage: StageId = p.lead.stage;
  return !!p.cycle?.closedAt || stage === 'lost' || stage === 'admitted' || stage === 'counselling_booked';
}

/** `settled` says whether the story is really over (see isSettled). Until then the last row reads "Now in" rather than "Ended in". */
export function buildTrack(p: LeadProfile, settled: boolean = isFinished(p)): Track {
  const { lead, cycle } = p;
  const calls = [...p.calls].sort((a, b) => a.attempt - b.attempt);
  const out = p.messages.filter((m) => m.direction === 'out');
  const sent = (template: string) => out.find((m) => m.template === template);
  const answered = calls.find((c) => c.status === 'answered');
  const wrongNumber = answered?.outcome === 'wrong_number';
  const thankYou = sent('thank_you_brochure');
  const offer = sent('slot_offer');
  const finished = isFinished(p);
  const callsOver = !!thankYou || !!answered;      // after the last try the WhatsApp message goes out anyway, so a thank-you means the calling is over

  const steps: TrackStep[] = [];
  steps.push({ id: 'arrived', label: 'Lead arrived', state: 'done', at: lead.createdAt,
    detail: `${sourceLabel(lead.source)}${lead.courseName ? ' · ' + lead.courseName : ''}` });
  steps.push({ id: 'owner', label: 'Owner assigned', state: 'done', at: lead.createdAt,
    detail: lead.ownerName ? `Given to ${lead.ownerName}` : 'Left unassigned: no counsellor was free' });

  // The AI call
  const tries = calls.map((c) => `Try ${c.attempt}: ${c.status === 'answered' ? `answered, ${fmtDuration(c.durationSec) || 'no length'}` : c.status === 'not_answered' ? 'not answered' : c.status === 'failed' ? 'failed' : 'ringing'}`);
  const ringing = calls.some((c) => c.status === 'in_progress');
  steps.push({
    id: 'call', label: 'AI call',
    state: !calls.length ? 'waiting' : ringing ? 'active' : callsOver ? 'done' : 'active',
    detail: calls.length ? tries.join(' · ') + (!callsOver && !ringing ? ' · trying again soon' : '') : 'Waiting for the first call',
    at: calls.length ? (calls[calls.length - 1]!.startedAt ?? null) : null,
  });

  // The score
  steps.push({
    id: 'score', label: 'Scored',
    state: lead.temperature ? 'done' : callsOver && !answered ? 'skipped' : answered ? 'active' : 'waiting',
    detail: lead.temperature ? `${TEMP_LABEL[lead.temperature]}${answered?.outcome ? ' · ' + (OUTCOME_LABEL[answered.outcome] ?? answered.outcome) : ''}`
      : callsOver && !answered ? 'Nobody picked up, so there is no score' : answered ? 'Scoring the call…' : 'After the call',
    at: answered?.endedAt ?? null,
  });

  // The thank-you
  steps.push({
    id: 'thank_you', label: 'WhatsApp thank-you and brochure',
    state: thankYou ? 'done' : wrongNumber ? 'skipped' : 'waiting',
    detail: thankYou ? (answered ? 'Sent after the call' : 'Sent anyway, after the last try') : wrongNumber ? 'Nothing is sent to a wrong number' : 'After the call',
    at: thankYou?.at ?? null,
  });

  // The counselling slot
  const confirmed = sent('slot_confirmed'); const options = sent('slot_options');
  steps.push({
    id: 'slot', label: 'Counselling slot offered',
    state: offer ? 'done' : wrongNumber ? 'skipped' : 'waiting',
    detail: !offer ? (wrongNumber ? 'Not offered' : 'After the thank-you')
      : confirmed ? 'The lead replied 1: the slot is confirmed'
      : options ? 'The lead replied 2: other slots were offered'
      : 'Offered. Reply 1 confirms, 2 changes the slot',
    at: (confirmed ?? options ?? offer)?.at ?? null,
  });

  // The Day 1/3/7/15/21 cycle
  const days = FOLLOW_UP_DAYS.filter((d) => !!sent(`followup_day_${d}`));
  const started = !!cycle || days.length > 0;
  steps.push({
    id: 'cycle', label: 'Follow-up cycle (Day 1, 3, 7, 15, 21)',
    state: !started ? (wrongNumber ? 'skipped' : 'waiting') : cycle?.closedAt ? 'done' : 'active',
    detail: !started ? (wrongNumber ? 'Not started' : 'Starts after the slot offer')
      : cycle?.closedAt ? `${days.length ? list(days) + ' sent. ' : 'None sent. '}${CLOSE_LABEL[cycle.closeReason ?? ''] ?? 'Closed'}`
      : days.length ? `${list(days)} sent` : 'Started: Day 1 is next',
    at: cycle?.closedAt ?? cycle?.startedAt ?? null,
  });

  // Where it ends up
  steps.push({
    id: 'result', label: 'Where the lead ends up',
    state: settled ? 'done' : calls.length ? 'active' : 'waiting',
    detail: `${settled ? 'Ended in' : 'Now in'} ${stageLabel(lead.stage)}${lead.temperature ? ' · ' + TEMP_LABEL[lead.temperature] : ''}`,
    at: null,
  });
  return { steps, finished };
}

/** A short fingerprint of everything the track is built from: when it stops changing, nothing is moving. */
export const fingerprint = (p: LeadProfile): string =>
  [p.lead.stage, p.lead.temperature, p.calls.map((c) => c.status).join(), p.messages.length, p.timeline.length, p.cycle?.closedAt ?? '', p.cycle?.lastDaySent ?? ''].join('|');

export const QUIET_MS = 20_000;
/** What to tell the person when nothing has changed for a while. Null while things are moving or finished. */
export function stallHint(o: { finished: boolean; quietMs: number; workerRunning: boolean; speedAtSend: boolean; now: number }): string | null {
  if (o.finished || o.quietMs < QUIET_MS) return null;
  if (!o.workerRunning) return 'Nothing is moving because the background worker is switched off. Start the server with WORKER_INTERVAL_MS above 0.';
  if (!o.speedAtSend && !isInsideWindow(new Date(o.now), { start: '09:00', end: '20:00' })) {
    return 'It is outside calling hours (9 AM to 8 PM India time), so the first call waits until morning. Turn demo speed on, then send another lead.';
  }
  if (!o.speedAtSend) return 'Demo speed was off when this lead was sent, so the next step is on the real schedule and can take hours or days. Turn demo speed on, then send another lead.';
  return 'Nothing has changed for a little while. The next step may be a few seconds away.';
}

/** "0:42" or "1:05": how long the demo lead has been running. */
export function runningFor(createdAt: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(createdAt)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
