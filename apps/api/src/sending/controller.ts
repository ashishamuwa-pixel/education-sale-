import { randomUUID } from 'node:crypto';
import type { Context } from 'hono';
import { z } from 'zod';
import { asCaller } from '../db';
import { env } from '../env';
import { ApiError, fromDb, ok } from '../http';
import { composeTestEmail } from '../email/compose';
import { getEmail } from '../email';
import { MockEmail } from '../email/mock';
import { getWhatsApp } from '../whatsapp';
import { MockWhatsApp } from '../whatsapp/mock';
import { loadOutgoingCarousel, loadOutgoingPicture } from '../carousels/send';

/**
 * The admin's controls for real WhatsApp sending. Every rule lives in the database (admin only, audited, numbers never shown in full or written to an audit line).
 * This file adds what the database cannot see: which mode the server runs in and which Meta settings are present. Never the values.
 */
async function read(c: Context) {
  const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: Record<string, unknown> }>('select public.sending_overview() as r'))
    .then((x) => x.rows[0]!.r).catch((e) => { throw fromDb(e, 'read the sending settings'); });
  const e = env();
  return {
    ...r,
    server: {
      mode: e.WHATSAPP_MODE,
      providerConfigured: Boolean(e.WHATSAPP_API_TOKEN && e.WHATSAPP_PHONE_NUMBER_ID),
      webhookConfigured: Boolean(e.WHATSAPP_APP_SECRET && e.WHATSAPP_VERIFY_TOKEN),
    },
    // Same idea for email: which mode the server runs in and which settings exist, never their values.
    emailServer: {
      mode: e.EMAIL_MODE,
      providerConfigured: Boolean(e.EMAIL_API_KEY && e.EMAIL_FROM),
      webhookConfigured: Boolean(e.EMAIL_WEBHOOK_SECRET),
      footerConfigured: Boolean(e.EMAIL_FOOTER_TEXT),
      unsubscribeConfigured: Boolean(e.UNSUBSCRIBE_SECRET),
    },
  };
}

const Switch = z.object({ on: z.boolean({ message: 'Choose on or off' }) });
const Cap = z.object({ cap: z.number({ message: 'Enter a number' }).int('Enter a whole number').min(1, 'At least 1').max(200, 'At most 200') });
const Recipient = z.object({ value: z.string({ message: 'Enter a phone number' }).trim().min(5, 'Enter a phone number').max(25, 'That number is too long'), label: z.string({ message: 'Give the number a name' }).trim().min(1, 'Give the number a name').max(40, 'At most 40 characters') });
const EmailRecipient = z.object({ value: z.string({ message: 'Enter an email address' }).trim().min(3, 'Enter an email address').max(254, 'That address is too long'), label: z.string({ message: 'Give the address a name' }).trim().min(1, 'Give the address a name').max(40, 'At most 40 characters') });
const Link = z.object({ name: z.string().trim().max(100), status: z.enum(['pending', 'approved', 'rejected']).default('pending') });
const Test = z.object({ recipientId: z.string().uuid('Choose a test number') });
const Id = z.string().uuid('Not a valid id');

export const sending = {
  get: async (c: Context) => ok(c, await read(c)),

  setEnabled: async (c: Context) => {
    const b = Switch.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'on');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_sending_enabled($1)', [b.data.on])).catch((e) => { throw fromDb(e, 'switch sending'); });
    return ok(c, await read(c));
  },

  setCap: async (c: Context) => {
    const b = Cap.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'cap');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_sending_cap($1)', [b.data.cap])).catch((e) => { throw fromDb(e, 'change the cap'); });
    return ok(c, await read(c));
  },

  addRecipient: async (c: Context) => {
    const b = Recipient.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, String(b.error.issues[0]!.path[0] ?? 'value'));
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.add_test_recipient($1, $2)', [b.data.value, b.data.label])).catch((e) => { throw fromDb(e, 'add the number'); });
    return ok(c, await read(c));
  },

  removeRecipient: async (c: Context) => {
    const id = Id.safeParse(c.req.param('id'));
    if (!id.success) throw new ApiError(404, 'NOT_FOUND', 'Test number not found');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.remove_test_recipient($1)', [id.data])).catch((e) => { throw fromDb(e, 'remove the number'); });
    return ok(c, await read(c));
  },

  linkTemplate: async (c: Context) => {
    const id = Id.safeParse(c.req.param('id'));
    if (!id.success) throw new ApiError(404, 'NOT_FOUND', 'Message not found');
    const b = Link.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'name');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_whatsapp_template_link($1, $2, $3)', [id.data, b.data.name, b.data.status])).catch((e) => { throw fromDb(e, 'link the template'); });
    return ok(c, await read(c));
  },

  /**
   * "Send a test message": Meta's own `hello_world` template to a listed test number, so it works outside the 24-hour window with no template of ours.
   * Only an admin, only while sending is on, counted against the daily cap. In mock mode nothing is sent and the screen says so.
   */
  test: async (c: Context) => {
    const b = Test.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'recipientId');
    // Only an admin gets any answer at all, also in mock mode.
    const role = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: string | null }>('select private.my_role() as r')).then((x) => x.rows[0]?.r ?? null).catch((e) => { throw fromDb(e, 'send the test message'); });
    if (role !== 'admin') throw new ApiError(403, 'FORBIDDEN', 'Only an admin can send a test message');
    const provider = getWhatsApp();
    if (provider instanceof MockWhatsApp) return ok(c, { sent: false, simulated: true, message: 'The server is in mock mode, so nothing was sent. Set WHATSAPP_MODE=live in Render to send for real.' });
    const to = await asCaller(c.get('caller').claims, (tx) => tx.query<{ p: string }>('select public.sending_test_target($1) as p', [b.data.recipientId]))
      .then((x) => x.rows[0]!.p).catch((e) => { throw fromDb(e, 'send the test message'); });
    try {
      const out = await provider.sendText({ idempotencyKey: randomUUID(), leadId: randomUUID(), to, body: 'Test message', allowed: true, template: { name: 'hello_world', lang: 'en_US', params: [] } });
      return ok(c, { sent: !out.simulated, simulated: out.simulated, message: out.simulated ? 'Simulated: nothing was sent.' : 'Sent. It should arrive on that phone in a few seconds.' });
    } catch (e) {
      // The provider's message holds a status and a code only (no number, no token).
      throw new ApiError(502, 'SEND_FAILED', e instanceof Error ? e.message.slice(0, 200) : 'Could not send the test message');
    }
  },
  /**
   * "Send a test carousel": one carousel message, through its linked and Meta-approved template, to a listed test number. Only an admin, only while sending is on, only for a
   * message whose template is linked for the CURRENT carousel, counted against the daily cap. In mock mode nothing is sent and the screen says so.
   */
  testCarousel: async (c: Context) => {
    const id = Id.safeParse(c.req.param('id'));
    if (!id.success) throw new ApiError(404, 'NOT_FOUND', 'Message not found');
    const b = Test.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'recipientId');
    const role = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: string | null }>('select private.my_role() as r')).then((x) => x.rows[0]?.r ?? null).catch((e) => { throw fromDb(e, 'send the test message'); });
    if (role !== 'admin') throw new ApiError(403, 'FORBIDDEN', 'Only an admin can send a test message with a picture or carousel');
    const provider = getWhatsApp();
    if (provider instanceof MockWhatsApp) return ok(c, { sent: false, simulated: true, message: 'The server is in mock mode, so nothing was sent. Set WHATSAPP_MODE=live in Render to send for real.' });
    // What the message carries decides which check and which payload: one picture, or a carousel.
    const kind = await asCaller(c.get('caller').claims, (tx) => tx.query<{ pic: boolean; car: boolean }>('select image_id is not null as pic, carousel_id is not null as car from public.message_templates where id = $1', [id.data]))
      .then((x) => x.rows[0] ?? null).catch((e) => { throw fromDb(e, 'send the test message'); });
    if (!kind) throw new ApiError(404, 'NOT_FOUND', 'Message not found');
    if (!kind.pic && !kind.car) throw new ApiError(422, 'INVALID', 'This message carries no picture or carousel');
    if (kind.pic) {
      const t = await asCaller(c.get('caller').claims, (tx) => tx.query<{ t: { phone: string; template: string; lang: string; image: string } }>('select public.sending_test_picture_target($1, $2) as t', [id.data, b.data.recipientId]))
        .then((x) => x.rows[0]!.t).catch((e) => { throw fromDb(e, 'send the test picture'); });
      try {
        const image = await loadOutgoingPicture(t.image);
        const out = await provider.sendText({ idempotencyKey: randomUUID(), leadId: randomUUID(), to: t.phone, body: 'Test picture', allowed: true, template: { name: t.template, lang: t.lang, params: ['Test', 'your course'] }, image });
        return ok(c, { sent: !out.simulated, simulated: out.simulated, message: out.simulated ? 'Simulated: nothing was sent.' : 'Sent. It should arrive on that phone in a few seconds.' });
      } catch (e) {
        throw new ApiError(502, 'SEND_FAILED', e instanceof Error ? e.message.slice(0, 200) : 'Could not send the test picture');
      }
    }
    const t = await asCaller(c.get('caller').claims, (tx) => tx.query<{ t: { phone: string; template: string; lang: string; carousel: string; version: number } }>('select public.sending_test_carousel_target($1, $2) as t', [id.data, b.data.recipientId]))
      .then((x) => x.rows[0]!.t).catch((e) => { throw fromDb(e, 'send the test carousel'); });
    try {
      const carousel = await loadOutgoingCarousel(t.carousel, t.version);
      const out = await provider.sendText({ idempotencyKey: randomUUID(), leadId: randomUUID(), to: t.phone, body: 'Test carousel', allowed: true, template: { name: t.template, lang: t.lang, params: ['Test', 'your course'] }, carousel });
      return ok(c, { sent: !out.simulated, simulated: out.simulated, message: out.simulated ? 'Simulated: nothing was sent.' : 'Sent. It should arrive on that phone in a few seconds.' });
    } catch (e) {
      throw new ApiError(502, 'SEND_FAILED', e instanceof Error ? e.message.slice(0, 200) : 'Could not send the test carousel');
    }
  },

  // ── Email: the same rules, with its own switch, cap and test addresses ──
  setEmailEnabled: async (c: Context) => {
    const b = Switch.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'on');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_email_sending_enabled($1)', [b.data.on])).catch((e) => { throw fromDb(e, 'switch email sending'); });
    return ok(c, await read(c));
  },

  setEmailCap: async (c: Context) => {
    const b = Cap.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'cap');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_email_sending_cap($1)', [b.data.cap])).catch((e) => { throw fromDb(e, 'change the email cap'); });
    return ok(c, await read(c));
  },

  addEmailRecipient: async (c: Context) => {
    const b = EmailRecipient.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, String(b.error.issues[0]!.path[0] ?? 'value'));
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.add_test_email($1, $2)', [b.data.value, b.data.label])).catch((e) => { throw fromDb(e, 'add the address'); });
    return ok(c, await read(c));
  },

  /**
   * "Send a test email": one short email, with your footer, to a listed test address. Only an admin, only while email sending is on, counted against the daily cap.
   * In mock mode nothing is sent and the screen says so.
   */
  emailTest: async (c: Context) => {
    const b = Test.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'recipientId');
    const role = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: string | null }>('select private.my_role() as r')).then((x) => x.rows[0]?.r ?? null).catch((e) => { throw fromDb(e, 'send the test email'); });
    if (role !== 'admin') throw new ApiError(403, 'FORBIDDEN', 'Only an admin can send a test email');
    const provider = getEmail();
    if (provider instanceof MockEmail) return ok(c, { sent: false, simulated: true, message: 'The server is in mock mode, so nothing was sent. Set EMAIL_MODE=live in Render to send for real.' });
    let mail: ReturnType<typeof composeTestEmail>;
    try { mail = composeTestEmail(); } catch (e) { throw new ApiError(422, 'NOT_CONFIGURED', e instanceof Error ? e.message : 'Email is not fully set up'); }
    const to = await asCaller(c.get('caller').claims, (tx) => tx.query<{ p: string }>('select public.email_sending_test_target($1) as p', [b.data.recipientId]))
      .then((x) => x.rows[0]!.p).catch((e) => { throw fromDb(e, 'send the test email'); });
    try {
      const out = await provider.send({ idempotencyKey: randomUUID(), to, allowed: true, ...mail });
      return ok(c, { sent: !out.simulated, simulated: out.simulated, message: out.simulated ? 'Simulated: nothing was sent.' : 'Sent. It should arrive in that inbox in a minute (check the spam folder too).' });
    } catch (e) {
      // The provider's message holds a status and a short error name only (no address, no key).
      throw new ApiError(502, 'SEND_FAILED', e instanceof Error ? e.message.slice(0, 200) : 'Could not send the test email');
    }
  },
};
