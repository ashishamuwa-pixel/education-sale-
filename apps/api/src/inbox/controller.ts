import type { Context } from 'hono';
import { z } from 'zod';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

const Query = z.object({
  tab: z.enum(['all', 'unread', 'needs_reply', 'with_person']).default('all'),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(30),
});
const SendBody = z.object({ body: z.string().max(1000, 'A message can be up to 1000 characters'), clientKey: z.string().min(1).max(64).optional() });

const leadId = (c: Context) => { const id = c.req.param('leadId') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Conversation not found'); return id; };
const REPLY_WINDOW_MS = 24 * 3_600_000;   // WhatsApp: free text only within 24 hours of the lead's last message (also enforced in send_human_message)

/** The inbox: one conversation per lead that has messages. Everything is read as the caller, so a person sees only the leads they may see. */
export const inbox = {
  /** GET /inbox: conversations, newest message first, with the count behind each tab. */
  list: async (c: Context) => {
    const p = Query.safeParse(c.req.query());
    if (!p.success) { const i = p.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
    const f = p.data;
    const args: unknown[] = [];
    const nameFilter = f.q ? (args.push(f.q.replace(/[\\%_]/g, '\\$&')), `and ll.customer_name ilike '%' || $${args.length} || '%' escape '\\'`) : '';
    const tabFilter = { all: '', unread: 'where unread > 0', needs_reply: `where last_direction = 'in'`, with_person: 'where taken_over_by is not null' }[f.tab];
    const convo = `with convo as (
      select ll.id as lead_id, ll.customer_name, ll.phone, ll.phone_masked, ll.stage, ll.temperature, ll.owner_id, ll.taken_over_by, ll.is_sample, ll.course_id,
             lm.direction as last_direction, lm.sender as last_sender, left(lm.body, 120) as last_preview, lm.template as last_template, lm.status as last_status, lm.at as last_at,
             (select count(*)::int from public.messages m where m.lead_id = ll.id and m.direction = 'in' and m.at > coalesce(cr.read_at, '-infinity'::timestamptz)) as unread
      from public.lead_list ll
      join lateral (select m.direction, m.sender, m.body, m.template, m.status, m.at from public.messages m where m.lead_id = ll.id order by m.at desc, m.created_at desc limit 1) lm on true
      left join public.conversation_reads cr on cr.lead_id = ll.id and cr.user_id = auth.uid()
      where true ${nameFilter})`;
    const out = await asCaller(c.get('caller').claims, async (tx) => {
      const rows = await tx.query(
        `${convo} select cv.*, co.name as course_name, o.full_name as owner_name, t.full_name as taken_over_by_name, count(*) over() as total
         from convo cv left join public.courses co on co.id = cv.course_id left join public.profiles o on o.id = cv.owner_id left join public.profiles t on t.id = cv.taken_over_by
         ${tabFilter.replace(/\b(unread|last_direction|taken_over_by)\b/g, 'cv.$1')}
         order by cv.last_at desc, cv.lead_id limit $${args.length + 1} offset $${args.length + 2}`, [...args, f.pageSize, (f.page - 1) * f.pageSize]);
      const counts = await tx.query(
        `${convo} select count(*)::int as all, count(*) filter (where unread > 0)::int as unread,
                count(*) filter (where last_direction = 'in')::int as needs_reply, count(*) filter (where taken_over_by is not null)::int as with_person from convo`, args);
      return { rows: rows.rows, counts: counts.rows[0] };
    }).catch((e) => { throw fromDb(e, 'list conversations'); });
    return ok(c, {
      items: out.rows.map((r) => ({
        leadId: r.lead_id, name: r.customer_name, phone: r.phone, phoneMasked: r.phone_masked, stage: r.stage, temperature: r.temperature, isSample: r.is_sample,
        courseName: r.course_name, ownerId: r.owner_id, ownerName: r.owner_name, takenOverBy: r.taken_over_by, takenOverByName: r.taken_over_by_name,
        unread: r.unread, last: { direction: r.last_direction, sender: r.last_sender, preview: r.last_preview, template: r.last_template, status: r.last_status, at: r.last_at },
      })),
      total: out.rows[0] ? Number(out.rows[0].total) : 0, page: f.page, pageSize: f.pageSize,
      counts: { all: out.counts.all, unread: out.counts.unread, needsReply: out.counts.needs_reply, withPerson: out.counts.with_person },
    });
  },

  /** GET /inbox/:leadId: the whole conversation, and whether (and why not) the caller can write in it. */
  thread: async (c: Context) => {
    const id = leadId(c);
    const { claims, userId } = c.get('caller');
    const out = await asCaller(claims, async (tx) => {
      const lead = await tx.query(
        `select ll.id, ll.customer_name, ll.phone, ll.phone_masked, ll.stage, ll.temperature, ll.owner_id, ll.taken_over_by, ll.opted_out_at, ll.is_sample, ll.language,
                co.name as course_name, o.full_name as owner_name, t.full_name as taken_over_by_name
         from public.lead_list ll left join public.courses co on co.id = ll.course_id left join public.profiles o on o.id = ll.owner_id left join public.profiles t on t.id = ll.taken_over_by
         where ll.id = $1`, [id]).then((r) => r.rows[0]);
      if (!lead) return null;
      const messages = await tx.query(
        `select m.id, m.direction, m.sender, m.template, m.body, m.status, m.meta, m.simulated, m.at, m.sent_by, p.full_name as sender_name,
                case when m.status = 'failed' then m.last_error end as error
         from public.messages m left join public.profiles p on p.id = m.sent_by where m.lead_id = $1 order by m.at, m.created_at`, [id]);
      const hours = await tx.query(
        `select ((now() at time zone 'Asia/Kolkata')::time not between b.call_window_start and b.call_window_end) as outside, to_char(b.call_window_start, 'HH24:MI') as start, to_char(b.call_window_end, 'HH24:MI') as "end"
         from public.businesses b where b.id = (select business_id from public.profiles where id = auth.uid())`).then((r) => r.rows[0]);
      const role = await tx.query(`select role from public.profiles where id = auth.uid()`).then((r) => r.rows[0]?.role as string);
      return { lead, messages: messages.rows, hours, role };
    }).catch((e) => { throw fromDb(e, 'read conversation'); });
    if (!out) throw new ApiError(404, 'NOT_FOUND', 'Conversation not found');
    const { lead, role } = out;
    const lastIn = out.messages.filter((m) => m.direction === 'in').map((m) => new Date(m.at).getTime()).sort((a, b) => b - a)[0];
    const windowClosesAt = lastIn !== undefined && lastIn + REPLY_WINDOW_MS > Date.now() ? new Date(lastIn + REPLY_WINDOW_MS).toISOString() : null;
    const manager = role === 'admin' || role === 'manager';
    const canTakeOver = lead.taken_over_by === null && (manager || lead.owner_id === userId);
    // Why the box is closed, in the order a person would fix it. Mirrors the rules inside send_human_message.
    const blocked = lead.opted_out_at ? 'opted_out' : lead.taken_over_by === null ? 'not_taken_over' : lead.taken_over_by !== userId && !manager ? 'someone_else' : windowClosesAt === null ? 'window_closed' : null;
    return ok(c, {
      lead: {
        id: lead.id, name: lead.customer_name, phone: lead.phone, phoneMasked: lead.phone_masked, stage: lead.stage, temperature: lead.temperature, isSample: lead.is_sample,
        courseName: lead.course_name, ownerName: lead.owner_name, takenOverBy: lead.taken_over_by, takenOverByName: lead.taken_over_by_name, optedOutAt: lead.opted_out_at,
      },
      messages: out.messages.map((m) => ({
        id: m.id, direction: m.direction, sender: m.sender, senderName: m.sender_name, template: m.template, body: m.body, status: m.status, error: m.error ?? null,
        canRetry: m.status === 'failed' && m.sender === 'human' && (m.sent_by === userId || manager), meta: m.meta, simulated: m.simulated, at: m.at,
      })),
      compose: { canSend: blocked === null, blockedBy: blocked, canTakeOver, windowClosesAt, outsideHours: !!out.hours?.outside, hours: out.hours ? { start: out.hours.start, end: out.hours.end } : null },
    });
  },

  /** POST /inbox/:leadId/messages: a person writes to a lead. Saved as queued; the worker sends it. */
  send: async (c: Context) => {
    const id = leadId(c);
    const b = SendBody.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, String(b.error.issues[0]!.path[0] ?? ''));
    const row = await asCaller(c.get('caller').claims, (tx) => tx.query<{ id: string }>('select public.send_human_message($1, $2, $3) as id', [id, b.data.body, b.data.clientKey ?? null]))
      .then((r) => r.rows[0]!).catch((e) => { throw fromDb(e, 'send message'); });
    return ok(c, { id: row.id, status: 'queued' }, 201);
  },

  /** POST /inbox/:leadId/read: the caller has read the conversation. Only their own unread count changes. */
  read: async (c: Context) => {
    const id = leadId(c);
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.mark_conversation_read($1)', [id])).catch((e) => { throw fromDb(e, 'mark read'); });
    return ok(c, { id, read: true });
  },

  /** POST /messages/:id/retry: try a failed message again. */
  retry: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Message not found');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.retry_message($1)', [id])).catch((e) => { throw fromDb(e, 'retry message'); });
    return ok(c, { id, status: 'queued' });
  },
};
