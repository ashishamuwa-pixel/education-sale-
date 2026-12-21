import {
  engineEvent, followUpPlan, nextWindowStart, retryTimes,
  type EngineEvent, type Handoff, type HandoffPolicy, type HandoffReceipt, type Speed,
} from '@crm/shared';
import { asService } from '../../db';
import { env } from '../../env';
import { handleCanonicalWebhook } from '../results';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, sign } from '../signature';
import type { AutomationEngine, WebhookReply, WebhookRequest } from '../types';
import { SUMMARY, followUp, formatSlot, leadSays, nextSlot, slotConfirmed, slotOffer, slotOptions, thankYou, transcript, type Lang } from './content';
import { SCENARIOS, defaultScenario, seeded, type Scenario, type ScenarioName } from './scenarios';

export interface Clock { now(): Date }
export const systemClock: Clock = { now: () => new Date() };

interface State { lang: Lang; attemptTimes: string[]; cycleOpen: boolean; offeredSlot?: string }
interface MockLead { lead_id: string; business_id: string; name: string; phone: string; language: Lang | null; course_name: string | null; brochure_url: string | null;
  scenario: Scenario; policy: HandoffPolicy; control: 'automation' | 'human'; state: State }
interface Task { id: string; lead_id: string; kind: string; due_at: Date; payload: Record<string, unknown> }
interface NewTask { kind: string; due: Date; payload?: Record<string, unknown> }
interface Step { events: unknown[]; tasks: NewTask[]; state?: Partial<State>; cancel?: string[] }
const EMPTY: Step = { events: [], tasks: [] };

/**
 * A stand-in for the existing sales automation engine. It behaves like one: it takes a lead, schedules its own calls inside the
 * calling window, retries, sends WhatsApp messages, runs the Day 1/3/7/15/21 cycle, and reports back ONLY through the signed
 * result webhook (the same entry point the real engine will use). Everything it makes up is flagged simulated.
 *
 * Time comes from the Clock, so tests (and the Live demo) can jump ahead. At demo speed one follow-up cycle takes about a minute
 * and the calling window is not waited for (mock only: nothing real is called).
 */
export class MockEngine implements AutomationEngine {
  constructor(private clock: Clock = systemClock) {}

  // ── CRM -> engine ──
  async captureLead(h: Handoff): Promise<HandoffReceipt> {
    const now = this.clock.now();
    const speed: Speed = h.policy.demoSpeed ? 'demo' : 'normal';
    await asService(async (tx) => {
      const existing = await tx.query('select 1 from mock_engine.leads where lead_id = $1 for update', [h.lead.id]);
      if (existing.rowCount) {
        // A repeat of a hand-off is a no-op, except that a person taking over stops everything.
        if (h.control === 'human') {
          await tx.query(`update mock_engine.leads set control = 'human' where lead_id = $1`, [h.lead.id]);
          await tx.query('update mock_engine.tasks set cancelled = true where lead_id = $1 and done_at is null', [h.lead.id]);
        }
        return;
      }
      const preset = await tx.query<{ scenario: Scenario }>('delete from mock_engine.presets where phone = $1 returning scenario', [h.lead.phone]);
      const scenario = preset.rows[0]?.scenario ?? defaultScenario(h.lead.id);
      const lang: Lang = h.lead.language ?? (['en', 'hi', 'mr'] as const)[Math.floor(seeded(h.lead.id, 'lang') * 3)]!;
      // First call: after the delay, and only inside the window. Retries are spread over the span, each inside the window.
      const first = speed === 'demo' ? new Date(now.getTime() + 5_000) : nextWindowStart(new Date(now.getTime() + h.policy.firstCallDelayMinutes * 60_000), h.policy.callWindow);
      const attemptTimes = [first, ...retryTimes(first, h.policy.retries.max, h.policy.retries.spanHours, speed, h.policy.callWindow)].map((d) => d.toISOString());
      const state: State = { lang, attemptTimes, cycleOpen: false };
      await tx.query(
        `insert into mock_engine.leads (lead_id, business_id, name, phone, language, course_name, brochure_url, scenario, policy, control, state) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [h.lead.id, h.lead.businessId, h.lead.name, h.lead.phone, h.lead.language, h.lead.courseName, h.lead.brochureUrl, scenario, h.policy, h.control, state]);
      if (h.control === 'automation') await tx.query(`insert into mock_engine.tasks (lead_id, kind, due_at, payload) values ($1, 'call_start', $2, '{"attempt":1}')`, [h.lead.id, first]);
    });
    return { engineRef: `mock-${h.lead.id}` };
  }

  // ── engine -> CRM ──
  handleResultWebhook(req: WebhookRequest): Promise<WebhookReply> { return handleCanonicalWebhook(req); }

  /** Demo and tests: the next lead to arrive with this phone number follows this scenario. */
  async presetScenario(phone: string, scenario: ScenarioName | Scenario) {
    const sc = typeof scenario === 'string' ? SCENARIOS[scenario] : scenario;
    await asService((tx) => tx.query(`insert into mock_engine.presets (phone, scenario) values ($1, $2) on conflict (phone) do update set scenario = excluded.scenario`, [phone, sc]));
  }

  // ── The simulated engine's own clock ──
  /** Runs every step that is due now, and every step those make due, until nothing is left. Returns how many ran. */
  async runDue(): Promise<number> {
    let total = 0;
    for (let i = 0; i < 500; i++) { const n = await this.tick(); if (n === 0) break; total += n; }
    return total;
  }

  async tick(): Promise<number> {
    const now = this.clock.now();
    const tasks = await asService((tx) => tx.query<Task>(
      `update mock_engine.tasks t set locked_until = clock_timestamp() + interval '2 minutes'
       where t.id in (select id from mock_engine.tasks where done_at is null and not cancelled and due_at <= $1
                        and (locked_until is null or locked_until < clock_timestamp()) order by due_at, id limit 50 for update skip locked)
       returning t.id::text, t.lead_id, t.kind, t.due_at, t.payload`, [now])).then((r) => r.rows.sort((a, b) => a.due_at.getTime() - b.due_at.getTime() || Number(a.id) - Number(b.id)));
    const stuck = new Set<string>();   // a failed step holds back the rest of that lead's steps for this pass
    let done = 0;
    for (const task of tasks) {
      if (stuck.has(task.lead_id)) { await this.release(task); continue; }
      try { await this.run(task); done++; } catch (e) { stuck.add(task.lead_id); await this.release(task); console.error(JSON.stringify({ level: 'error', message: 'mock engine step failed: ' + (e instanceof Error ? e.message : 'unknown') })); }
    }
    return done;
  }

  private release = (t: Task) => asService((tx) => tx.query('update mock_engine.tasks set locked_until = null where id = $1', [t.id]));

  private async run(task: Task) {
    // An earlier step in this same batch may have cancelled this one (a reply stops the follow-ups).
    const live = await asService((tx) => tx.query<{ cancelled: boolean }>('select cancelled from mock_engine.tasks where id = $1', [task.id])).then((r) => r.rows[0]);
    if (!live || live.cancelled) return;
    const lead = await asService((tx) => tx.query<MockLead>('select * from mock_engine.leads where lead_id = $1', [task.lead_id])).then((r) => r.rows[0]);
    const step = lead && !(lead.control === 'human' && task.kind !== 'lead_reply') ? this.step(task, lead) : EMPTY;
    if (!lead) { await asService((tx) => tx.query('update mock_engine.tasks set done_at = now() where id = $1', [task.id])); return; }
    if (step.events.length) await this.deliver(step.events.map((e, i) => engineEvent.parse({ ...(e as object), event_id: `mock:${task.lead_id}:${task.id}:${i}`, lead_id: task.lead_id, occurred_at: task.due_at.toISOString(), simulated: true })));
    await asService(async (tx) => {
      if (step.cancel?.length) await tx.query('update mock_engine.tasks set cancelled = true where lead_id = $1 and done_at is null and kind = any($2) and id <> $3', [task.lead_id, step.cancel, task.id]);
      for (const n of step.tasks) await tx.query('insert into mock_engine.tasks (lead_id, kind, due_at, payload) values ($1, $2, $3, $4)', [task.lead_id, n.kind, n.due, n.payload ?? {}]);
      if (step.state) await tx.query('update mock_engine.leads set state = state || $2::jsonb where lead_id = $1', [task.lead_id, JSON.stringify(step.state)]);
      await tx.query('update mock_engine.tasks set done_at = now(), locked_until = null where id = $1', [task.id]);
    });
  }

  /** Sends events to the CRM exactly as a real engine would: a signed POST body, through the result-webhook handler. */
  private async deliver(events: EngineEvent[]) {
    const secret = env().ENGINE_WEBHOOK_SECRET;
    if (!secret) throw new Error('ENGINE_WEBHOOK_SECRET is not set: the mock engine cannot report results');
    const rawBody = JSON.stringify({ events });
    const ts = String(Math.floor(Date.now() / 1000));   // transport time: real, whatever the simulated clock says
    const headers = new Headers({ [TIMESTAMP_HEADER]: ts, [SIGNATURE_HEADER]: sign(secret, ts, rawBody) });
    const reply = await this.handleResultWebhook({ headers, rawBody });
    if (reply.status !== 200) throw new Error(`result webhook answered ${reply.status}`);
  }

  // ── What each step does ──
  private step(task: Task, lead: MockLead): Step {
    const due = task.due_at;
    const p = task.payload as Record<string, any>;
    const st = lead.state; const sc = lead.scenario; const pol = lead.policy;
    const speed: Speed = pol.demoSpeed ? 'demo' : 'normal';
    const demo = speed === 'demo';
    const at = (t: Date) => (demo ? t : nextWindowStart(t, pol.callWindow));   // messages respect the window too
    const plus = (ms: number) => new Date(due.getTime() + ms);
    const tm = demo
      ? { ring: 3_000, talk: 12_000, noAnswer: 4_000, afterCall: 2_000, gap: 2_000, reply: 1_500, ack: 1_500 }
      : { ring: 25_000, talk: 70_000 + seeded(lead.lead_id, 'talk') * 140_000, noAnswer: 30_000, afterCall: 45_000, gap: 40_000, reply: (6 + seeded(lead.lead_id, 'reply') * 34) * 60_000, ack: 5_000 };
    const vars = { name: lead.name.split(' ')[0]!, course: lead.course_name, url: lead.brochure_url };

    switch (task.kind) {
      case 'call_start': {
        const answered = sc.answersOnAttempt === p.attempt;
        const ms = answered ? tm.ring + tm.talk : tm.noAnswer;
        return { events: [{ type: 'call.started', attempt: p.attempt }], tasks: [{ kind: 'call_end', due: plus(ms), payload: { attempt: p.attempt, answered, durationSec: answered ? Math.round(tm.talk / 1000) : 0 } }] };
      }
      case 'call_end': {
        const n: number = p.attempt;
        if (p.answered) {
          return {
            events: [{ type: 'call.completed', attempt: n, status: 'answered', outcome: sc.outcome, duration_sec: p.durationSec, language: st.lang,
              transcript: transcript(st.lang, sc.outcome, vars), summary: SUMMARY[sc.outcome] }],
            tasks: sc.outcome === 'wrong_number' ? [] : [{ kind: 'thank_you', due: at(plus(tm.afterCall)), payload: { unanswered: false } }],
          };
        }
        const more = n < st.attemptTimes.length;
        const nextAt = more ? new Date(Math.max(new Date(st.attemptTimes[n]!).getTime(), plus(demo ? 3_000 : 60_000).getTime())) : null;   // never sooner than a pause after the last try (a short one at demo speed)
        return {
          events: [{ type: 'call.completed', attempt: n, status: 'not_answered', duration_sec: 0 }],
          // After the last try the WhatsApp message goes out anyway.
          tasks: more ? [{ kind: 'call_start', due: nextAt!, payload: { attempt: n + 1 } }] : [{ kind: 'thank_you', due: at(plus(tm.afterCall)), payload: { unanswered: true } }],
        };
      }
      case 'thank_you':
        return {
          events: [{ type: 'message.sent', template: 'thank_you_brochure', message_id: `mock:${lead.lead_id}:thank_you`, body: thankYou(st.lang, vars, !!p.unanswered) }],
          tasks: [{ kind: 'slot_offer', due: at(plus(tm.gap)) }],
        };
      case 'slot_offer': {
        const slot = nextSlot(due);
        const plan = followUpPlan(due, speed, pol.callWindow);
        const tasks: NewTask[] = [...plan.days.map((d) => ({ kind: 'followup', due: d.at, payload: { day: d.day } })), { kind: 'close', due: plan.closeAt }];
        const reply = (text: string, extra: Record<string, unknown> = {}, when = plus(tm.reply)) => tasks.push({ kind: 'lead_reply', due: when, payload: { text, ...extra } });
        if (sc.reply === 'confirm') reply('1');
        if (sc.reply === 'change_then_confirm') reply('2', { then: 'confirm' });
        if (sc.reply === 'engages') reply(leadSays(st.lang, 'engages'));
        if (sc.reply === 'replies_after_day_7') reply(leadSays(st.lang, 'interested'), {}, new Date(plan.days[2]!.at.getTime() + (demo ? 1_500 : 2 * 3_600_000)));
        return {
          events: [
            { type: 'message.sent', template: 'slot_offer', message_id: `mock:${lead.lead_id}:slot_offer`, body: slotOffer(st.lang, { ...vars, slot: formatSlot(slot) }), offered_slot: slot.toISOString() },
            { type: 'cycle.started' },
          ],
          tasks, state: { cycleOpen: true, offeredSlot: slot.toISOString() },
        };
      }
      case 'followup':
        if (!st.cycleOpen) return EMPTY;
        return { events: [{ type: 'message.sent', template: `followup_day_${p.day}`, message_id: `mock:${lead.lead_id}:followup:${p.day}`, body: followUp(st.lang, p.day, vars) }], tasks: [] };
      case 'close':
        return st.cycleOpen ? { events: [{ type: 'cycle.closed', reason: 'silent' }], tasks: [], state: { cycleOpen: false } } : EMPTY;
      case 'lead_reply': {
        // Any reply ends the automatic follow-ups: from here a person (or the 1/2 flow) takes over.
        const out: Step = { events: [{ type: 'message.received', text: p.text, message_id: `mock:${lead.lead_id}:reply:${task.id}` }], tasks: [], state: { cycleOpen: false }, cancel: ['followup', 'close'] };
        if (lead.control === 'human') return out;
        if (p.text === '1' && st.offeredSlot) out.tasks.push({ kind: 'confirm_ack', due: plus(tm.ack) });
        if (p.text === '2') {
          out.tasks.push({ kind: 'slot_options', due: plus(tm.ack) });
          if (p.then === 'confirm') out.tasks.push({ kind: 'lead_reply', due: plus(tm.ack + tm.reply), payload: { text: '1' } });
        }
        return out;
      }
      case 'confirm_ack':
        return { events: [{ type: 'message.sent', template: 'slot_confirmed', message_id: `mock:${lead.lead_id}:ack`, body: slotConfirmed(st.lang, { ...vars, slot: formatSlot(new Date(st.offeredSlot!)) }) }], tasks: [] };
      case 'slot_options': {
        const slot = nextSlot(new Date(st.offeredSlot ?? due), 17);
        return {
          events: [{ type: 'message.sent', template: 'slot_options', message_id: `mock:${lead.lead_id}:options:${task.id}`, body: slotOptions(st.lang, { ...vars, slot: formatSlot(slot) }), offered_slot: slot.toISOString() }],
          tasks: [], state: { offeredSlot: slot.toISOString() },
        };
      }
      default: return EMPTY;
    }
  }
}
