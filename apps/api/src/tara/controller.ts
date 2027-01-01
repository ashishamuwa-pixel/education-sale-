import type { Context } from 'hono';
import { z } from 'zod';
import { NOTE_MAX, TODO_MAX } from '@crm/shared/domain';
import { asCaller } from '../db';
import { ApiError, fromDb, ok, UUID } from '../http';
import { GUIDE, TaraError, getTara } from './model';
import { hide, hideKeepingLinks, liveData, listWhere, oneLead, stageName, type LeadLine } from './data';

const HAS_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const text = (max: number) => z.string().trim().min(1).max(max).refine((s) => !HAS_CONTROL.test(s), 'Text only');

/** What the AI may ask for. The page never sees this: the card's words are written below from the database's own data, and the database checks it all again. */
const Suggestion = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add_note'), lead_id: z.string().regex(UUID), text: text(NOTE_MAX) }).strict(),
  z.object({ action: z.literal('add_todo'), lead_id: z.string().regex(UUID), kind: z.enum(['call', 'whatsapp', 'other']), body: text(TODO_MAX), due_in_days: z.number().int().min(1).max(14) }).strict(),
  z.object({ action: z.literal('move_stage'), lead_id: z.string().regex(UUID), to: z.enum(['qualified', 'nurture']) }).strict(),
]);
type Suggestion = z.infer<typeof Suggestion>;

const Ask = z.union([
  z.object({ ready: z.enum(['stages', 'hot', 'unassigned', 'stopped']) }).strict(),
  z.object({ messages: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(8000) }).strict()).min(1).max(40) }).strict(),
]);
const Decision = z.object({ approve: z.boolean() }).strict();

export const READY = [
  { key: 'stages', label: 'Leads by stage' }, { key: 'hot', label: 'Which leads are hot?' },
  { key: 'unassigned', label: 'Leads with no owner' }, { key: 'stopped', label: 'Who asked not to be contacted?' },
] as const;

const ASKS = new Map<string, number[]>();   // the AI costs money: a few asks a minute for each person
function throttle(userId: string) {
  const now = Date.now(); const list = (ASKS.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= 20) throw new ApiError(429, 'RATE_LIMITED', 'Wait a minute before asking Tara more');
  ASKS.set(userId, [...list, now]);
}

/** Tests start each case with a fresh count. */
export const resetThrottleForTests = () => ASKS.clear();

const line = (l: LeadLine) => `- [${l.firstName}](#lead-${l.id}) · ${stageName(l.stage)}${l.temperature ? ` · ${l.temperature}` : ''}${l.sample ? ' · sample' : ''}`;
const list = (title: string, total: number, leads: LeadLine[], empty: string) =>
  total === 0 ? empty : `**${title}: ${total}**\n${leads.map(line).join('\n')}${total > leads.length ? `\n…and ${total - leads.length} more. Open [Leads](#leads) to see them all.` : ''}`;

/** The conversation as the AI gets it: the last 16 turns, starting and ending with the person, two turns in a row joined, and the live data put in front of the last question. */
export function conversation(raw: { role: 'user' | 'assistant'; text: string }[], data: unknown) {
  const m = raw.slice(-16).filter((x) => x.text.trim()).map((x) => ({ role: x.role, content: x.role === 'user' ? hide(x.text.slice(0, 2000)) : x.text.slice(0, 6000) }));
  while (m.length && m[0]!.role !== 'user') m.shift();
  const out: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const x of m) { const last = out[out.length - 1]; if (last && last.role === x.role) last.content += '\n\n' + x.content; else out.push({ ...x }); }
  if (!out.length || out[out.length - 1]!.role !== 'user') return null;
  const q = out[out.length - 1]!;
  q.content = `<live_data>\n${JSON.stringify(data)}\n</live_data>\n\nQuestion: ${q.content}`;
  return out;
}

/** The card's words, written from the lead's own first name and the checked values. */
function cardText(s: Suggestion, lead: LeadLine): string {
  const who = `${lead.firstName}'s lead`;
  if (s.action === 'add_note') return `Add this note to ${who}: “${s.text}”`;
  if (s.action === 'add_todo') return `Add a ${s.kind === 'call' ? 'Call' : s.kind === 'whatsapp' ? 'WhatsApp' : 'to-do'} reminder for you on ${who}, due in ${s.due_in_days} day${s.due_in_days === 1 ? '' : 's'}: “${s.body}”`;
  return `Move ${who} from ${stageName(lead.stage)} to ${stageName(s.to)}.${s.to === 'nurture' ? ' Automatic follow-ups for it stop while it is in Nurture.' : ''}`;
}
const params = (s: Suggestion) => s.action === 'add_note' ? { text: s.text } : s.action === 'add_todo' ? { kind: s.kind, body: s.body, due_in_days: s.due_in_days } : { to: s.to };

export const tara = {
  /** GET /tara: is the AI on, and the ready-made questions (which need no AI). */
  status: async (c: Context) => ok(c, { aiAvailable: getTara() !== null, ready: READY }),

  /** POST /tara/ask: a ready-made question, or a chat turn for the AI. A card, if any, is only stored: it changes nothing until it is approved. */
  ask: async (c: Context) => {
    const b = Ask.safeParse(await c.req.json().catch(() => null));
    if (!b.success) throw new ApiError(422, 'INVALID', 'Type a question first', 'messages');
    const { claims, userId } = c.get('caller');

    if ('ready' in b.data) {
      const key = b.data.ready;
      const out = await asCaller(claims, async (tx) => {
        if (key === 'stages') { const d = await liveData(tx, userId); return { text: `**Your leads by stage** (${d.totals.leads} in all)\n${Object.entries(d.totals.byStage).map(([k, n]) => `- ${k}: ${n}`).join('\n')}\n\nSee them in [Pipeline](#pipeline) or [Leads](#leads).` }; }
        const open = `ll.stage in ('new_lead', 'ai_calling', 'qualified', 'counselling_booked', 'nurture')`;
        if (key === 'hot') { const r = await listWhere(tx, userId, `${open} and ll.temperature = 'hot'`); return { text: list('Hot leads still open', r.total, r.leads, 'No open lead is marked hot right now.') }; }
        if (key === 'unassigned') { const r = await listWhere(tx, userId, `${open} and ll.owner_id is null`); return { text: list('Open leads with no owner', r.total, r.leads, 'Every open lead has an owner.') }; }
        const r = await listWhere(tx, userId, `ll.opted_out_at is not null`);
        return { text: list('Leads who asked not to be contacted', r.total, r.leads, 'Nobody has asked not to be contacted.') };
      }).catch((e) => { throw fromDb(e, 'read your leads'); });
      return ok(c, { ...out, card: null, ai: false });
    }

    const model = getTara();
    if (!model) throw new ApiError(503, 'NOT_CONFIGURED', 'Tara\'s AI is not switched on yet. The ready-made questions still work. Ask whoever set up the server to add the AI key');
    throttle(userId);
    const data = await asCaller(claims, (tx) => liveData(tx, userId)).catch((e) => { throw fromDb(e, 'read your leads'); });
    const messages = conversation(b.data.messages, data);
    if (!messages) throw new ApiError(422, 'INVALID', 'Type a question first', 'messages');
    let reply;
    try { reply = await model.ask({ system: GUIDE, messages }); }
    catch (e) { if (e instanceof TaraError) throw new ApiError(e.kind === 'busy' ? 429 : 502, e.kind === 'busy' ? 'BUSY' : 'UNAVAILABLE', e.message); throw e; }
    let answer = hideKeepingLinks(reply.text) + (reply.cut ? '\n(The answer was cut short. Ask for a smaller part.)' : '');

    let card = null;
    if (reply.tool?.name === 'suggest_action') {
      const s = Suggestion.safeParse(reply.tool.input);
      if (!s.success) answer = (answer ? answer + '\n\n' : '') + 'I could not prepare a card for that. Tell me which lead and what to do.';
      else {
        try {
          card = await asCaller(claims, async (tx) => {
            const lead = await oneLead(tx, s.data.lead_id, userId);
            if (!lead) throw new ApiError(404, 'NOT_FOUND', 'I could not find that lead among yours');
            const words = cardText(s.data, lead);
            const id = (await tx.query<{ id: string }>('select public.tara_propose($1, $2, $3::jsonb, $4) as id', [lead.id, s.data.action, JSON.stringify(params(s.data)), words])).rows[0]!.id;
            const exp = (await tx.query<{ e: Date }>('select expires_at as e from public.tara_actions where id = $1', [id])).rows[0]!.e;
            return { id, action: s.data.action, leadId: lead.id, leadName: lead.firstName, text: words, expiresAt: new Date(exp).toISOString() };
          });
        } catch (e) {
          const err = e instanceof ApiError ? e : fromDb(e, 'prepare that card');
          answer = (answer ? answer + '\n\n' : '') + `I could not prepare that card: ${err.message}.`;
        }
        if (card && !answer) answer = 'Here is the card. Nothing changes until you tap Approve.';
      }
    }
    if (!answer) answer = 'I could not answer that one. Try asking it another way.';
    return ok(c, { text: answer, card, ai: true });
  },

  /** POST /tara/actions/:id/decision: the person taps Approve or Dismiss. Only this route does a change, and it does it with the person's own rights. */
  decide: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Card not found');
    const b = Decision.safeParse(await c.req.json().catch(() => null));
    if (!b.success) throw new ApiError(422, 'INVALID', 'Approve or dismiss the card', 'approve');
    const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: { result: string } }>('select public.tara_resolve($1, $2) as r', [id, b.data.approve]))
      .then((x) => x.rows[0]!.r.result).catch((e) => { throw fromDb(e, 'answer that card'); });
    const message = ({ approved: 'Done. It is in the lead\'s history as approved by you, via Tara.', dismissed: 'Dismissed. Nothing was changed.',
      expired: 'That card ran out after 10 minutes, so nothing was changed. Ask Tara again.', changed: 'The lead has changed since Tara made that card, so nothing was changed. Ask Tara again.',
      used: 'That card was already answered.' } as Record<string, string>)[r] ?? 'Done.';
    return ok(c, { result: r, message });
  },
};
