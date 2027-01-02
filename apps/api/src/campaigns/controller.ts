import type { Context } from 'hono';
import { z } from 'zod';
import { asCaller, asService } from '../db';
import { env } from '../env';
import { ApiError, UUID, fromDb, ok } from '../http';

/**
 * Campaigns. A campaign message is real only for a lead on the owner's test list, through the same two gates as the Timeline (decided in the database and again by
 * the worker); every other lead stays simulated. Reads run under the caller's own rights (a counsellor's counts cover their own leads); every change goes through an audited
 * security-definer function that checks the role again (manager or admin create, pause and cancel; only an admin starts and resumes). This file sends nothing itself:
 * the worker sends what the database queued.
 */
const uid = (c: Context) => { const id = c.req.param('id') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Campaign not found'); return id; };

const Audience = z.object({
  channel: z.enum(['whatsapp', 'email', 'rcs'], { message: 'Choose WhatsApp, email or RCS' }),
  templateId: z.string().regex(UUID, 'Choose a message'),
  kind: z.enum(['filters', 'upload'], { message: 'Choose filters or an uploaded list' }),
  filters: z.record(z.string(), z.unknown()).optional(),
  values: z.array(z.string()).max(5000, 'A list can hold at most 5,000 entries').optional(),
});
const Create = Audience.extend({ name: z.string({ message: 'Give the campaign a name' }).trim().min(1, 'Give the campaign a name').max(60, 'The name can be at most 60 characters') });
const Start = z.object({
  startAt: z.string().datetime({ offset: true, message: 'Choose a valid start time' }).nullable().optional(),
  pace: z.number({ message: 'Choose a pace from 1 to 1,000 an hour' }).int('Choose a whole number').min(1, 'Choose a pace from 1 to 1,000 an hour').max(1000, 'Choose a pace from 1 to 1,000 an hour'),
});

const parse = <T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> => {
  const r = schema.safeParse(body);
  if (!r.success) { const i = r.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '') || undefined); }
  return r.data;
};

const num = (v: unknown) => Number(v ?? 0);

/** Is the server itself set to really send on this channel? (RCS never is.) The database gate and the admin's switch still decide for each lead. */
const serverLive = (channel: string) => (channel === 'whatsapp' ? env().WHATSAPP_MODE === 'live' : channel === 'email' ? env().EMAIL_MODE === 'live' : false);

/** What became of the campaign's real messages, in five plain groups. A row the gate turned back into a simulation counts as simulated. */
export function realOutcome(rows: { status: string; delivery: string | null; simulated: boolean; n: string | number }[]) {
  const out = { queued: 0, sent: 0, delivered: 0, failed: 0, simulated: 0 };
  for (const r of rows) {
    const n = num(r.n);
    if (r.status === 'failed' || r.status === 'cancelled' || ['failed', 'bounced', 'complained'].includes(r.delivery ?? '')) out.failed += n;
    else if (r.simulated) out.simulated += n;
    else if (r.delivery === 'delivered' || r.delivery === 'read') out.delivered += n;
    else if (r.status === 'sent') out.sent += n;
    else out.queued += n;
  }
  return out;
}
interface CampaignHead {
  id: string; name: string; channel: string; status: string; paused_reason: string | null; pace_per_hour: number; start_at: Date | null; started_at: Date | null; finished_at: Date | null;
  created_at: Date; audience_kind: string; audience: Record<string, unknown>; template_id: string; template_version: number; is_sample: boolean;
  msg_name: string | null; msg_status: string | null; msg_version: number | null; msg_language: string | null;
  waiting: string; done: string; left_out: string; cancelled: string; real_n: string; last_done_at: Date | null;
}
const HEAD = `select c.id, c.name, c.channel, c.status, c.paused_reason, c.pace_per_hour, c.start_at, c.started_at, c.finished_at, c.created_at, c.audience_kind, c.audience,
       c.template_id, c.template_version, c.is_sample, m.name as msg_name, m.status as msg_status, m.version as msg_version, m.language as msg_language,
       count(r.*) filter (where r.status = 'waiting') as waiting, count(r.*) filter (where r.status = 'done') as done,
       count(r.*) filter (where r.status = 'left_out') as left_out, count(r.*) filter (where r.status = 'cancelled') as cancelled, count(r.*) filter (where r.real) as real_n, max(r.done_at) as last_done_at
  from public.campaigns c join public.message_templates m on m.id = c.template_id left join public.campaign_recipients r on r.campaign_id = c.id`;
const GROUP = ' group by c.id, m.id';

/** 'scheduled' is a running campaign whose start time has not come yet. */
function shape(h: CampaignHead) {
  const future = h.start_at ? new Date(h.start_at).getTime() > Date.now() : false;
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  return {
    id: h.id, name: h.name, channel: h.channel,
    status: h.status === 'running' && future ? 'scheduled' : h.status,
    pausedReason: h.paused_reason, pacePerHour: h.pace_per_hour,
    startAt: iso(h.start_at), startedAt: iso(h.started_at), finishedAt: iso(h.finished_at), createdAt: iso(h.created_at), lastSentAt: iso(h.last_done_at),
    audienceKind: h.audience_kind, audience: h.audience, isSample: h.is_sample,
    message: { id: h.template_id, name: h.msg_name, status: h.msg_status, language: h.msg_language, changed: h.msg_version !== null && h.msg_version !== h.template_version },
    counts: { waiting: num(h.waiting), done: num(h.done), real: num(h.real_n), leftOut: num(h.left_out), cancelled: num(h.cancelled), total: num(h.waiting) + num(h.done) + num(h.left_out) + num(h.cancelled) },
  };
}

export const campaigns = {
  list: async (c: Context) => {
    const r = await asCaller(c.get('caller').claims, async (tx) => ({
      rows: (await tx.query<CampaignHead>(`${HEAD}${GROUP} order by c.created_at desc limit 200`)).rows,
      role: (await tx.query<{ r: string | null }>('select private.my_role() as r')).rows[0]?.r ?? null,
    })).catch((e) => { throw fromDb(e, 'read the campaigns'); });
    return ok(c, {
      items: r.rows.map(shape),
      canCreate: r.role === 'admin' || r.role === 'manager', canStart: r.role === 'admin',
      /** A counsellor's counts cover their own leads only. */
      scope: r.role === 'counsellor' ? 'own' : 'all',
      limits: { audience: 5000, pacePerHour: { min: 1, max: 1000, default: 50 } },
    });
  },

  get: async (c: Context) => {
    const id = uid(c);
    const r = await asCaller(c.get('caller').claims, async (tx) => ({
      head: (await tx.query<CampaignHead>(`${HEAD} where c.id = $1${GROUP}`, [id])).rows[0] ?? null,
      why: (await tx.query<{ status: string; note: string | null; n: string }>(
        `select status, note, count(*) as n from public.campaign_recipients where campaign_id = $1 and status in ('left_out', 'cancelled', 'done') group by status, note order by count(*) desc, note`, [id])).rows,
      role: (await tx.query<{ r: string | null }>('select private.my_role() as r')).rows[0]?.r ?? null,
      outcome: (await tx.query<{ status: string; delivery: string | null; simulated: boolean; n: string }>(
        `select m.status, m.delivery, m.simulated, count(*) as n from public.campaign_recipients r join public.messages m on m.direction = 'out' and m.meta ->> 'campaign_recipient_id' = r.id::text
          where r.campaign_id = $1 and r.real group by 1, 2, 3
         union all
         select e.status, e.delivery, e.simulated, count(*) from public.campaign_recipients r join public.lead_emails e on e.campaign_recipient_id = r.id
          where r.campaign_id = $1 and r.real group by 1, 2, 3`, [id])).rows,
      courses: (await tx.query<{ id: string; name: string }>(
        `select co.id, co.name from public.courses co join public.campaigns ca on ca.id = $1 where co.id::text in (select jsonb_array_elements_text(case when jsonb_typeof(ca.audience -> 'courses') = 'array' then ca.audience -> 'courses' else '[]'::jsonb end))`, [id])).rows,
    })).catch((e) => { throw fromDb(e, 'read the campaign'); });
    if (!r.head) throw new ApiError(404, 'NOT_FOUND', 'Campaign not found');
    const canManage = r.role === 'admin' || r.role === 'manager';
    // For a manager or an admin: how many of the leads still waiting are on the test list (a count only), so the Start dialog can say what would really go.
    const outlook = canManage && ['draft', 'running', 'paused'].includes(r.head.status)
      ? (await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: Record<string, unknown> }>('select public.campaign_real_outlook($1::uuid) as r', [id])).catch((e) => { throw fromDb(e, 'read the campaign'); })).rows[0]?.r ?? null
      : null;
    return ok(c, {
      ...shape(r.head),
      /** Real messages and emails only: what became of them. Counts only. */
      realResults: realOutcome(r.outcome),
      realOutlook: outlook ? { ...outlook, serverLive: serverLive(r.head.channel) } : null,
      /** The names of the courses the audience was filtered by, for the words on the page. */
      courseNames: Object.fromEntries(r.courses.map((x) => [x.id, x.name])),
      reasons: r.why.filter((w) => w.status !== 'done' && w.note).map((w) => ({ status: w.status as 'left_out' | 'cancelled', note: w.note!, count: num(w.n) })),
      canStart: r.role === 'admin', canManage,
    });
  },

  /** The leads in a campaign: a name, a masked number (unless the caller owns the lead), the status and the note. Counsellors see their own leads only; a deleted or merged lead is gone from the list and the counts, like everywhere else in the CRM. */
  leads: async (c: Context) => {
    const id = uid(c);
    const status = c.req.query('status') ?? '';
    if (status && !['waiting', 'done', 'left_out', 'cancelled'].includes(status)) throw new ApiError(422, 'INVALID', 'Unknown status', 'status');
    const page = Math.max(0, Math.min(1000, Number.parseInt(c.req.query('page') ?? '0', 10) || 0));
    const r = await asCaller(c.get('caller').claims, async (tx) => ({
      exists: (await tx.query('select 1 from public.campaigns where id = $1', [id])).rowCount,
      rows: (await tx.query<{ lead_id: string; status: string; real: boolean; note: string | null; done_at: Date | null; customer_name: string; phone: string; phone_masked: boolean }>(
        `select r.lead_id, r.status, r.real, r.note, r.done_at, ll.customer_name, ll.phone, ll.phone_masked
           from public.campaign_recipients r join public.lead_list ll on ll.id = r.lead_id
          where r.campaign_id = $1 ${status ? 'and r.status = $2' : 'and $2::text is null'} order by r.id limit 51 offset $3`, [id, status || null, page * 50])).rows,
    })).catch((e) => { throw fromDb(e, 'read the campaign leads'); });
    if (!r.exists) throw new ApiError(404, 'NOT_FOUND', 'Campaign not found');
    return ok(c, {
      page, hasMore: r.rows.length > 50,
      items: r.rows.slice(0, 50).map((x) => ({
        leadId: x.lead_id, name: x.customer_name, phone: x.phone, phoneMasked: x.phone_masked,
        status: x.status, real: x.real, note: x.note, doneAt: x.done_at ? new Date(x.done_at).toISOString() : null,
      })),
    });
  },

  /** Counts only: how many would be messaged and why the others are left out. Never a name or a number. */
  preview: async (c: Context) => {
    const b = parse(Audience, await c.req.json().catch(() => ({})));
    const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: unknown }>(
      'select public.campaign_preview($1, $2::uuid, $3, $4::jsonb, $5::jsonb) as r',
      [b.channel, b.templateId, b.kind, JSON.stringify(b.filters ?? {}), JSON.stringify(b.values ?? [])])).catch((e) => { throw fromDb(e, 'preview the campaign'); });
    const out = r.rows[0]!.r as { real?: Record<string, unknown> };
    return ok(c, { ...out, real: { ...(out.real ?? {}), serverLive: serverLive(b.channel) } });
  },

  create: async (c: Context) => {
    const b = parse(Create, await c.req.json().catch(() => ({})));
    const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: { id: string; willSend: number } }>(
      'select public.create_campaign($1, $2, $3::uuid, $4, $5::jsonb, $6::jsonb) as r',
      [b.name, b.channel, b.templateId, b.kind, JSON.stringify(b.filters ?? {}), JSON.stringify(b.values ?? [])])).catch((e) => { throw fromDb(e, 'create the campaign'); });
    return ok(c, r.rows[0]!.r, 201);
  },

  start: async (c: Context) => {
    const id = uid(c);
    const b = parse(Start, await c.req.json().catch(() => ({})));
    const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: unknown }>('select public.start_campaign($1::uuid, $2::timestamptz, $3) as r', [id, b.startAt ?? null, b.pace]))
      .catch((e) => { throw fromDb(e, 'start the campaign'); });
    return ok(c, r.rows[0]!.r);
  },

  pause: async (c: Context) => act(c, 'pause_campaign', 'pause the campaign'),
  resume: async (c: Context) => act(c, 'resume_campaign', 'resume the campaign'),
  cancel: async (c: Context) => act(c, 'cancel_campaign', 'cancel the campaign'),
};

async function act(c: Context, fn: 'pause_campaign' | 'resume_campaign' | 'cancel_campaign', what: string) {
  const id = uid(c);
  const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: unknown }>(`select public.${fn}($1::uuid) as r`, [id])).catch((e) => { throw fromDb(e, what); });
  return ok(c, r.rows[0]!.r);
}

/** The worker's pass: queue the campaign messages that are due (real only for the test list, through the gates; every other one is written down as simulated). Counts only. */
export async function runCampaigns(limit = 100) {
  const r = await asService((tx) => tx.query<{ r: Record<string, number> | null }>('select public.campaign_tick($1) as r', [limit]));
  return r.rows[0]?.r ?? null;
}
