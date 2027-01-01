import type { Context } from 'hono';
import { z } from 'zod';
import { STAGE_IDS, TEMPERATURES, SOURCE_IDS } from '@crm/shared';
import { asCaller, type Tx } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

const query = z.object({
  q: z.string().trim().max(80).optional(),
  stage: z.enum(STAGE_IDS).optional(),
  temperature: z.enum(TEMPERATURES).optional(),
  source: z.enum(SOURCE_IDS).optional(),
  courseId: z.string().regex(UUID).optional(),
  owner: z.union([z.literal('me'), z.literal('unassigned'), z.string().regex(UUID)]).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m);

/** The columns every lead row carries. The phone is whole only for the lead's owner: the view decides, not this code. */
const LEAD_COLUMNS = `ll.id, ll.customer_name, ll.phone, ll.phone_masked, ll.email, ll.language, ll.source, ll.stage, ll.temperature,
  ll.owner_id, ll.taken_over_by, ll.taken_over_at, ll.call_attempts, ll.last_call_at, ll.last_call_outcome, ll.last_call_duration_sec,
  ll.next_step, ll.enquiry, ll.last_activity_at, ll.is_sample, ll.created_at, ll.course_id, ll.opted_out_at, ll.email_opted_out_at,
  c.name as course_name, c.code as course_code, o.full_name as owner_name, t.full_name as taken_over_by_name`;
const LEAD_JOINS = `from public.lead_list ll
  left join public.courses c on c.id = ll.course_id
  left join public.profiles o on o.id = ll.owner_id
  left join public.profiles t on t.id = ll.taken_over_by`;

const shapeLead = (r: Record<string, any>) => ({
  id: r.id, name: r.customer_name, phone: r.phone, phoneMasked: r.phone_masked, email: r.email, language: r.language, source: r.source,
  stage: r.stage, temperature: r.temperature, ownerId: r.owner_id, ownerName: r.owner_name, takenOverBy: r.taken_over_by, takenOverByName: r.taken_over_by_name,
  takenOverAt: r.taken_over_at, callAttempts: r.call_attempts, lastCallAt: r.last_call_at, lastCallOutcome: r.last_call_outcome,
  lastCallDurationSec: r.last_call_duration_sec, nextStep: r.next_step, enquiry: r.enquiry, lastActivityAt: r.last_activity_at,
  isSample: r.is_sample, createdAt: r.created_at, courseId: r.course_id, courseName: r.course_name, courseCode: r.course_code, optedOutAt: r.opted_out_at, emailOptedOutAt: r.email_opted_out_at,
});

type Filter = z.infer<typeof query>;
/** The filters Leads and Pipeline share, as SQL over lead_list (alias ll). `args` fills the $n placeholders in order. */
function filterSql(f: Filter, userId: string): { where: string[]; args: unknown[] } {
  const args: unknown[] = []; const where: string[] = [];
  const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
  if (f.q) { args.push('%' + likeEscape(f.q) + '%'); where.push(`(ll.customer_name ilike $${args.length} or ll.email ilike $${args.length} or ll.phone ilike $${args.length})`); }
  if (f.temperature) add('ll.temperature = ?', f.temperature);
  if (f.source) add('ll.source = ?', f.source);
  if (f.courseId) add('ll.course_id = ?', f.courseId);
  if (f.owner === 'me') add('ll.owner_id = ?', userId);
  else if (f.owner === 'unassigned') where.push('ll.owner_id is null');
  else if (f.owner) add('ll.owner_id = ?', f.owner);
  return { where, args };
}
const parseQuery = (c: Context): Filter => {
  const p = query.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
  if (!p.success) { const i = p.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
  return p.data;
};
const PIPELINE_CARDS = 30;

/** Everything that belongs to one lead, read by whoever calls it (the caller's own rights, or the service role for a merged lead). */
async function profileRows(tx: Tx, id: string) {
  const [calls, messages, timeline, sessions, cycles, notes, todos, flow, flowOn, emails] = await Promise.all([
    tx.query(`select id, attempt, status, outcome, temperature, language, started_at, ended_at, duration_sec, transcript, summary, simulated from public.ai_calls where lead_id = $1 order by attempt`, [id]),
    tx.query(`select m.id, m.direction, m.template, m.body, m.sender, m.status, m.meta, m.simulated, m.at, p.full_name as sender_name from public.messages m left join public.profiles p on p.id = m.sent_by where m.lead_id = $1 order by m.at, m.created_at`, [id]),
    tx.query(`select id, kind, actor_name, title, body, at from public.timeline_events where lead_id = $1 order by at desc, id limit 200`, [id]),
    tx.query(`select s.id, s.kind, s.starts_at, s.duration_min, s.status, s.booked_via, s.simulated, s.note, s.counsellor_id, p.full_name as counsellor_name, c.name as course_name
              from public.counselling_sessions s left join public.profiles p on p.id = s.counsellor_id left join public.courses c on c.id = s.course_id
              where s.lead_id = $1 order by s.starts_at`, [id]),
    tx.query(`select started_at, closed_at, close_reason, last_day_sent, replied_at from public.follow_up_cycles where lead_id = $1 order by started_at desc limit 1`, [id]),
    tx.query(`select id, author_name, body, is_sample, created_at from public.lead_notes where lead_id = $1 order by created_at desc, id limit 200`, [id]),
    tx.query(`select id, kind, body, due_at, status, created_by_name, closed_by_name, closed_at, is_sample, created_at from public.lead_todos where lead_id = $1
              order by (status = 'open') desc, case when status = 'open' then due_at end asc nulls last, closed_at desc nulls last, id limit 100`, [id]),
    tx.query(`select id, plan_no, stage, day, channel, label, due_at, status, note, done_at, simulated from public.lead_flow_steps where lead_id = $1 order by plan_no desc, due_at, id limit 200`, [id]),
    tx.query<{ on: boolean }>(`select flow_enabled_at is not null as on from public.businesses limit 1`),
    tx.query(`select id, subject, body, language, simulated, status, delivery, sent_at, created_at from public.lead_emails where lead_id = $1 order by created_at desc, id limit 50`, [id]),
  ]);
  return { calls: calls.rows, messages: messages.rows, timeline: timeline.rows, sessions: sessions.rows, cycle: cycles.rows[0] ?? null, notes: notes.rows, todos: todos.rows,
    flow: flow.rows, flowOn: flowOn.rows[0]?.on ?? false, emails: emails.rows };
}

type Profile = Awaited<ReturnType<typeof profileRows>> & { lead: Record<string, any>; merged: unknown; mergedLeads: unknown };
const shapeProfile = (out: Profile) => {
  const cy = out.cycle;
  return {
    lead: shapeLead(out.lead),
    calls: out.calls.map((r) => ({ id: r.id, attempt: r.attempt, status: r.status, outcome: r.outcome, temperature: r.temperature, language: r.language, startedAt: r.started_at,
      endedAt: r.ended_at, durationSec: r.duration_sec, transcript: r.transcript, summary: r.summary, simulated: r.simulated })),
    messages: out.messages.map((r) => ({ id: r.id, direction: r.direction, template: r.template, body: r.body, sender: r.sender, senderName: r.sender_name, status: r.status, meta: r.meta, simulated: r.simulated, at: r.at })),
    timeline: out.timeline.map((r) => ({ id: r.id, kind: r.kind, actorName: r.actor_name, title: r.title, body: r.body, at: r.at })),
    sessions: out.sessions.map((r) => ({ id: r.id, kind: r.kind, startsAt: r.starts_at, durationMin: r.duration_min, status: r.status, bookedVia: r.booked_via,
      simulated: r.simulated, note: r.note, counsellorId: r.counsellor_id, counsellorName: r.counsellor_name, courseName: r.course_name })),
    todos: out.todos.map((r) => ({ id: r.id, kind: r.kind, body: r.body, dueAt: r.due_at, status: r.status, createdByName: r.created_by_name, closedByName: r.closed_by_name, closedAt: r.closed_at, isSample: r.is_sample })),
    notes: out.notes.map((r) => ({ id: r.id, authorName: r.author_name, body: r.body, isSample: r.is_sample, at: r.created_at })),
    flow: { on: out.flowOn, steps: out.flow.map((r) => ({ id: String(r.id), planNo: r.plan_no, stage: r.stage, day: r.day, channel: r.channel, label: r.label, dueAt: r.due_at, status: r.status, note: r.note, doneAt: r.done_at, simulated: r.simulated })) },
    emails: out.emails.map((r) => ({ id: r.id, subject: r.subject, body: r.body, language: r.language, simulated: r.simulated, status: r.status, delivery: r.delivery, sentAt: r.sent_at, at: r.created_at })),
    cycle: cy ? { startedAt: cy.started_at, closedAt: cy.closed_at, closeReason: cy.close_reason, lastDaySent: cy.last_day_sent, repliedAt: cy.replied_at } : null,
    merged: out.merged, mergedLeads: out.mergedLeads,
  };
};

export const leadsRead = {
  /** GET /leads: one page of leads the caller may see, newest activity first, with the count per stage for the tabs. */
  list: async (c: Context) => {
    const f = parseQuery(c);
    const { claims, userId } = c.get('caller');
    const { where, args } = filterSql(f, userId);
    const base = where.length ? 'where ' + where.join(' and ') : '';
    const withStage = f.stage ? (where.length ? base + ' and ' : 'where ') + `ll.stage = $${args.length + 1}` : base;

    const out = await asCaller(claims, async (tx) => {
      const rows = await tx.query(
        `select ${LEAD_COLUMNS}, count(*) over() as total ${LEAD_JOINS} ${withStage}
         order by ll.last_activity_at desc, ll.id limit $${args.length + (f.stage ? 2 : 1)} offset $${args.length + (f.stage ? 3 : 2)}`,
        [...args, ...(f.stage ? [f.stage] : []), f.pageSize, (f.page - 1) * f.pageSize]);
      const counts = await tx.query(`select ll.stage, count(*)::int as n ${LEAD_JOINS} ${base} group by ll.stage`, args);
      return { rows: rows.rows, counts: counts.rows };
    }).catch((e) => { throw fromDb(e, 'list leads'); });

    const stageCounts: Record<string, number> = Object.fromEntries(STAGE_IDS.map((s) => [s, 0]));
    for (const r of out.counts) stageCounts[r.stage] = r.n;
    return ok(c, { items: out.rows.map(shapeLead), total: Number(out.rows[0]?.total ?? 0), page: f.page, pageSize: f.pageSize, stageCounts });
  },

  /** GET /pipeline: for each stage, the newest cards (up to 30) and how many leads the stage holds under the same filters. */
  pipeline: async (c: Context) => {
    const f = parseQuery(c);
    const { claims, userId } = c.get('caller');
    const { where, args } = filterSql(f, userId);
    const base = where.length ? 'where ' + where.join(' and ') : '';
    const out = await asCaller(claims, async (tx) => {
      const cards = await tx.query(
        `select * from (select ${LEAD_COLUMNS}, row_number() over (partition by ll.stage order by ll.last_activity_at desc, ll.id) as rn ${LEAD_JOINS} ${base}) t
         where rn <= ${PIPELINE_CARDS} order by last_activity_at desc, id`, args);
      const counts = await tx.query(`select ll.stage, count(*)::int as n ${LEAD_JOINS} ${base} group by ll.stage`, args);
      return { cards: cards.rows, counts: counts.rows };
    }).catch((e) => { throw fromDb(e, 'pipeline'); });
    const columns = STAGE_IDS.map((stage) => ({
      stage, total: out.counts.find((r) => r.stage === stage)?.n ?? 0,
      cards: out.cards.filter((r) => r.stage === stage).map(shapeLead),
    }));
    return ok(c, { columns, cardsPerColumn: PIPELINE_CARDS });
  },

  /** POST /leads/:id/stage: a person moves a lead. The database checks who may, and stops automation for Booked, Admitted and Lost. */
  moveStage: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Lead not found');
    const b = z.object({ stage: z.enum(STAGE_IDS, { message: 'Pick a stage' }) }).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'stage');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.move_lead_stage($1, $2)', [id, b.data.stage])).catch((e) => { throw fromDb(e, 'move lead'); });
    return ok(c, { id, stage: b.data.stage });
  },

  /**
   * GET /leads/:id: the lead and everything automation and people did with it.
   * A merged lead is hidden from the caller's own rights like any other lookup; managers and admins can still read it here, read only,
   * with the number masked, and the answer says what it was merged into (`merged`). Everyone who can see a lead gets what was merged into it (`mergedLeads`).
   */
  get: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Lead not found');
    const out = await asCaller(c.get('caller').claims, async (tx) => {
      const lead = await tx.query(`select ${LEAD_COLUMNS} ${LEAD_JOINS} where ll.id = $1`, [id]);
      if (!lead.rows[0]) return null;
      const merged = await tx.query<{ r: unknown[] }>('select public.merged_leads_of($1) as r', [id]);
      return { lead: lead.rows[0], ...(await profileRows(tx, id)), merged: null, mergedLeads: merged.rows[0]!.r };
    }).catch((e) => { throw fromDb(e, 'read lead'); });
    if (out) return ok(c, shapeProfile(out));
    // Not visible as an ordinary lead: a merged one may still be read, read only, by a manager or admin of the same business.
    const head = await asCaller(c.get('caller').claims, (tx) => tx.query<{ h: Record<string, any> | null }>('select public.merged_lead_head($1) as h', [id]))
      .then((r) => r.rows[0]!.h).catch((e) => { throw fromDb(e, 'read lead'); });
    if (!head) throw new ApiError(404, 'NOT_FOUND', 'Lead not found');   // not there, or not yours to see: the same answer
    const { lead, calls, messages, timeline, sessions, cycle, notes, todos, ...merged } = head;
    const old = { lead, calls, messages, timeline, sessions, cycle, notes, todos, flow: [], flowOn: false, emails: [], merged, mergedLeads: [] } as Profile;
    return ok(c, shapeProfile(old));
  },

  /** POST /leads/:id/reveal-phone: the whole number. An owner needs no reveal; a manager's or admin's look is logged. */
  revealPhone: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Lead not found');
    const phone = await asCaller(c.get('caller').claims, (tx) => tx.query<{ p: string }>('select public.reveal_phone($1) as p', [id])).then((r) => r.rows[0]!.p)
      .catch((e) => { throw fromDb(e, 'show number'); });
    return ok(c, { phone });
  },

  /** GET /leads/filters: what the filter drop-downs offer. */
  filters: async (c: Context) => {
    const out = await asCaller(c.get('caller').claims, async (tx) => ({
      courses: (await tx.query(`select id, name, code from public.courses where active order by sort_order, name`)).rows,
      people: (await tx.query(`select id, full_name, role from public.profiles where status = 'active' order by full_name`)).rows,
    })).catch((e) => { throw fromDb(e, 'filters'); });
    return ok(c, { courses: out.courses, people: out.people.map((r) => ({ id: r.id, name: r.full_name, role: r.role })) });
  },
};
